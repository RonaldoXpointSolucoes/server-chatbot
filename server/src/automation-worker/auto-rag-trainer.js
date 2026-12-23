import { GoogleGenerativeAI } from '@google/generative-ai';
import { supabase as defaultSupabase } from '../supabase.js';
import StructuredLogger, { SUBSYSTEMS } from '../telemetry/StructuredLogger.js';
import { pipeline } from '../embeddings/pipeline.js';
import { resolveServerOrTenantGeminiKey } from '../utils/geminiVault.js';
import {
    sanitizeRagText,
    computeNormalizedHash,
    detectSensitiveOrNoisyPatterns,
    fetchAllTenantChunks
} from '../api-gateway/knowledge-curator.js';
import {
    matchChunkToConversationOrigins,
    extractOperatorNameFromRow,
    cleanOperatorSignaturePrefix
} from '../api-gateway/rag-provenance.js';
import {
    transcribeAndPersistAudioMessage,
    resolveMessageTextForAi,
    resolveSpeakerRoleFromMessageRow,
    isAudioMessageNeedingTranscription
} from './audio-transcriber.js';
import {
    analyzeAndPersistImageMessage,
    checkConversationAiActiveForAutoVision,
    isInboxAiEnabledForAutoVision
} from './image-analyzer.js';
import {
    analyzeAndPersistDocumentMessage
} from './document-analyzer.js';

const DEFAULT_PRIMARY_RAG_MODEL = 'gemini-3.8-flash';
const DEFAULT_FALLBACK_RAG_MODEL = 'gemini-2.5-flash';
const MAX_MEDIA_ENRICH_PER_TRAINING_RUN = 12;

const DELAY_COMPLAINT_INCIDENT_RE =
    /\b(esqueceram(?:\s+de\s+fazer|\s+meu\s+pedido|\s+da\s+entrega|\s+de\s+entregar)?|mais\s+de\s+uma\s+hora|mais\s+de\s+1\s*h(?:ora)?|meu\s+deus|duas\s+horas\s+esperando|2\s+horas\s+esperando|pedido\s+n[aã]o\s+chegou|nunca\s+chegou|falta\s+de\s+respeito\s+a\s+demora)\b/i;

const BOT_HANDOFF_TEXT_RE =
    /\b(?:vou|estou)\s+(?:chamar|transferir|encaminhar|passar|acionar)\b[\s\w,]*?\b(?:um|uma|o|a|para\s+(?:um|uma|o|a))?\s*(?:atendente|humano|pessoa|equipe|respons[áa]vel|operador)\b|\bvou\s+chamar\s+(?:uma\s+pessoa|algu[ée]m|um\s+atendente)\b|\b(?:transferindo|encaminhando)\s+(?:voc[êe]|seu\s+atendimento|o\s+atendimento)\b/i;

const PIX_CONTEXT_SIGNAL_RE =
    /\/pix\/[A-Za-z0-9]{6,}|pix\s+copia\s+e\s+cola|aguardando\s+(?:a\s+)?(?:confirma[cç][aã]o\s+do\s+)?(?:pagamento\s+)?pix|forma\s+de\s+pagamento\s*:\s*pix/i;

const CLIENT_PAYMENT_SWITCH_RE =
    /\b(vai\s+ser\s+(?:no\s+)?(?:cart[aã]o|cr[eé]dito|d[eé]bito|dinheiro)|muda(?:r)?\s+(?:para|pro|pra)\s+(?:cart[aã]o|cr[eé]dito|d[eé]bito|dinheiro)|troca(?:r)?\s+(?:o\s+pix\s+)?(?:para|pro|pra)\s+(?:cart[aã]o|cr[eé]dito|d[eé]bito|dinheiro)|prefiro\s+pagar\s+na\s+entrega|pagar\s+no\s+cart[aã]o|pagar\s+em\s+dinheiro)\b/i;

const BOT_FAKE_PAYMENT_UPDATE_RE =
    /\b(j[aá]\s+(?:atualizei|alterei|deixei\s+registrado|registrei|mudei|troquei|anotei)|levar\s+a\s+maquininha|agilizando\s+tudo|sendo\s+preparado|na\s+cozinha)\b/i;

function extractMessageToolsUsed(msg) {
    const metaTools = Array.isArray(msg?.metadata?.tools_used) ? msg.metadata.tools_used : [];
    const rawTools = Array.isArray(msg?.raw_payload?.tools_used) ? msg.raw_payload.tools_used : [];
    const mediaMetaTools = Array.isArray(msg?.media_metadata?.tools_used) ? msg.media_metadata.tools_used : [];
    return [...metaTools, ...rawTools, ...mediaMetaTools].map((t) => String(t || '').trim()).filter(Boolean);
}

/**
 * Avalia se uma conversa é elegível e segura para auto-aprendizado RAG,
 * bloqueando incidentes de atraso grave, conversas encerradas em human_handoff sem desfecho humano
 * e promessas de troca de Pix para Cartão/Dinheiro pela IA sem execução da ferramenta oficial.
 */
export function evaluateConversationRagTrainingEligibility(messages = [], contactNotes = []) {
    if (!Array.isArray(messages) || messages.length === 0) {
        return { eligible: false, reason: 'no_messages' };
    }

    let lastHumanIdx = -1;
    let lastHumanTs = 0;
    let lastBotHandoffIdx = -1;
    let sawPixContext = false;
    let sawClientPaymentSwitch = false;
    let sawBotPaymentPromise = false;
    let sawOfficialPaymentSwitchTool = false;

    for (let i = 0; i < messages.length; i++) {
        const m = messages[i];
        if (!m) continue;
        const text = String(resolveMessageTextForAi(m) || m.text_content || m.transcription || '').trim();
        const toolsUsed = extractMessageToolsUsed(m);
        const ts = m.timestamp ? Date.parse(m.timestamp) : 0;

        if (toolsUsed.includes('Alterar_pagamento_pedido_pendente')) {
            sawOfficialPaymentSwitchTool = true;
        }

        if (m.sender_type === 'human' || m.sender_type === 'agent') {
            lastHumanIdx = i;
            if (Number.isFinite(ts) && ts > lastHumanTs) lastHumanTs = ts;
        }

        if (m.sender_type === 'client') {
            if (DELAY_COMPLAINT_INCIDENT_RE.test(text)) {
                return { eligible: false, reason: 'customer_delay_complaint' };
            }
            if (
                CLIENT_PAYMENT_SWITCH_RE.test(text) ||
                (sawPixContext && /^\s*(?:vai\s+ser\s+)?(?:cart[aã]o|cr[eé]dito|d[eé]bito|dinheiro)\b/i.test(text))
            ) {
                sawClientPaymentSwitch = true;
            }
        } else if (m.sender_type === 'bot' || m.direction === 'outbound') {
            if (PIX_CONTEXT_SIGNAL_RE.test(text) || toolsUsed.includes('Iniciar_transacao_pix')) {
                sawPixContext = true;
            }
            if (toolsUsed.includes('Escalar_humano') || (m.sender_type === 'bot' && BOT_HANDOFF_TEXT_RE.test(text))) {
                lastBotHandoffIdx = i;
            }
            if (m.sender_type === 'bot' && sawClientPaymentSwitch && BOT_FAKE_PAYMENT_UPDATE_RE.test(text)) {
                sawBotPaymentPromise = true;
            }
        }
    }

    if (lastBotHandoffIdx >= 0 && lastBotHandoffIdx > lastHumanIdx) {
        return { eligible: false, reason: 'ended_with_human_handoff' };
    }

    if (Array.isArray(contactNotes) && contactNotes.length > 0) {
        const hasTerminalHandoffNote = contactNotes.some((n) => {
            const cat = String(n?.media_metadata?.category || '').trim();
            if (cat !== 'human_handoff') return false;
            const noteTs = n?.created_at ? Date.parse(n.created_at) : 0;
            if (!lastHumanTs) return true;
            return Number.isFinite(noteTs) && noteTs >= lastHumanTs;
        });
        if (hasTerminalHandoffNote) {
            return { eligible: false, reason: 'ended_with_human_handoff' };
        }
    }

    if (sawClientPaymentSwitch && sawBotPaymentPromise && !sawOfficialPaymentSwitchTool) {
        return { eligible: false, reason: 'unverified_payment_switch_without_tool' };
    }

    return { eligible: true, reason: null };
}

/**
 * Filtra fatos extraídos pelo LLM que possam induzir alucinação de troca de Pix sem ferramenta
 * ou promessas cegas de preparo na cozinha sem verificação real de status.
 */
export function isUnsafeAutoLearnedRagFact(factText = '') {
    const text = String(factText || '').trim();
    if (!text) return true;

    const mentionsPixToOfflineSwitch =
        /\bpix\b/i.test(text) &&
        /\b(alterar|mudar|trocar|substituir|converter)\b/i.test(text) &&
        /\b(cart[aã]o|cr[eé]dito|d[eé]bito|maquininha|dinheiro|entrega)\b/i.test(text);

    if (mentionsPixToOfflineSwitch && !/Alterar_pagamento_pedido_pendente/i.test(text)) {
        return true;
    }

    const blindKitchenReassurance =
        /\b(sendo\s+preparado|est[aá]\s+na\s+cozinha|finalizando\s+o\s+preparo|a\s+todo\s+vapor|saindo\s+para\s+entrega)\b/i.test(text) &&
        !/\b(Buscar_status_pedido|status\s+real|verificar\s+status|confirmado\s+no\s+pdv)\b/i.test(text);

    if (blindKitchenReassurance) {
        return true;
    }

    return false;
}

class LocalEmbeddingsPipeline {
  static task = 'feature-extraction';
  static model = 'Xenova/all-MiniLM-L6-v2';
  static instance = null;

  static async getInstance() {
    if (this.instance === null) {
      this.instance = await pipeline(this.task, this.model, { quantized: true });
    }
    return this.instance;
  }
}

export class AutoRagTrainer {
    constructor() {
        this.pendingTimers = new Map();
        this.trainedConversationHashes = new Map();
        this.inFlightConversations = new Map();
    }

    /**
     * Agenda uma rodada debounced de auto-aprendizado RAG após interação humana (especialmente áudios),
     * garantindo que o RAG aprenda mesmo antes do ticket ser clicado como resolvido.
     */
    scheduleHumanLearningPass(tenantId, conversationId, delayMs = 180000) {
        if (process.env.NODE_TEST_CONTEXT) return;
        if (!tenantId || !conversationId) return;
        const key = `${tenantId}_${conversationId}`;
        const existingTimer = this.pendingTimers.get(key);
        if (existingTimer) clearTimeout(existingTimer);

        if (this.pendingTimers.size > 500) {
            const firstKey = this.pendingTimers.keys().next().value;
            const firstTimer = firstKey ? this.pendingTimers.get(firstKey) : null;
            if (firstTimer) clearTimeout(firstTimer);
            if (firstKey) this.pendingTimers.delete(firstKey);
        }

        const timer = setTimeout(() => {
            this.pendingTimers.delete(key);
            this.trainFromResolvedConversation(tenantId, conversationId, { onlyWhenInboxAiOn: true }).catch((err) => {
                console.warn(`[AutoRagTrainer] Falha no aprendizado pós-áudio/humano (${conversationId}):`, err?.message || err);
            });
        }, delayMs);

        if (typeof timer.unref === 'function') timer.unref();
        this.pendingTimers.set(key, timer);
    }

    async _generateFactsWithGemini({ geminiKey, systemPrompt, userPrompt, generateContentFn }) {
        if (typeof generateContentFn === 'function') {
            const out = await generateContentFn({ systemPrompt, userPrompt });
            return typeof out === 'string' ? out : (out?.response?.text?.() || out?.text || '');
        }

        const genAI = new GoogleGenerativeAI(geminiKey);
        const candidates = [DEFAULT_PRIMARY_RAG_MODEL, DEFAULT_FALLBACK_RAG_MODEL];
        let lastErr = null;

        for (const modelName of candidates) {
            try {
                const model = genAI.getGenerativeModel({ model: modelName });
                const result = await model.generateContent([
                    { text: systemPrompt },
                    { text: userPrompt }
                ]);
                const txt = result?.response?.text?.()?.trim() || '';
                if (txt) return txt;
            } catch (err) {
                lastErr = err;
                const msg = String(err?.message || err || '');
                if (/401|403|API_KEY_INVALID|PERMISSION_DENIED|UNAUTHENTICATED/i.test(msg)) {
                    throw err;
                }
            }
        }
        if (lastErr) throw lastErr;
        return '';
    }

    /**
     * Enriquecimento pré-RAG: garante que TODOS os áudios (do cliente E do atendente humano) e imagens
     * dentro da janela da conversa tenham transcrição / análise visual persistidas antes da extração de conhecimento.
     */
    async _enrichConversationMedia({
        supabase,
        realtime,
        tenantId,
        conversationId,
        instanceId,
        messages,
        transcribeFn,
        analyzeImageFn,
        analyzeDocumentFn = analyzeAndPersistDocumentMessage,
        companyData = null,
        instanceConfig = null,
        conversationData = null,
        contactData = null
    }) {
        let enrichedCount = 0;
        let cachedVisionAccess = null;
        for (const m of messages) {
            if (!m || enrichedCount >= MAX_MEDIA_ENRICH_PER_TRAINING_RUN) continue;
            if (!m.media_url) continue;
            const speakerRole = resolveSpeakerRoleFromMessageRow(m);

            if (isAudioMessageNeedingTranscription({
                messageType: m.message_type,
                textMessage: m.text_content,
                transcription: m.transcription
            })) {
                enrichedCount++;
                try {
                    const tr = await transcribeFn({
                        supabase,
                        realtime,
                        tenantId,
                        instanceId,
                        conversationId,
                        messageId: m.id,
                        mediaUrl: m.media_url,
                        mimeType: m.media_metadata?.mime_type || '',
                        messageType: 'audio',
                        textMessage: m.text_content || '🎵 Áudio',
                        transcription: m.transcription || '',
                        speakerRole
                    });
                    if (tr?.transcription) {
                        m.transcription = tr.transcription;
                    }
                } catch (_) {}
            } else if (m.message_type === 'image' && !m.media_metadata?.image_analysis) {
                if (cachedVisionAccess === null) {
                    cachedVisionAccess = await checkConversationAiActiveForAutoVision({
                        supabase,
                        tenantId,
                        instanceId,
                        conversationId,
                        companyData,
                        instanceConfig,
                        conversationData,
                        contactData
                    });
                }
                if (!cachedVisionAccess.active) {
                    continue;
                }
                enrichedCount++;
                try {
                    const imgRes = await analyzeImageFn({
                        supabase,
                        realtime,
                        tenantId,
                        instanceId,
                        conversationId,
                        messageId: m.id,
                        mediaUrl: m.media_url,
                        mimeType: m.media_metadata?.mime_type || '',
                        messageType: 'image',
                        textMessage: m.text_content || '',
                        mediaMetadata: m.media_metadata || null,
                        caption: m.text_content || '',
                        speakerRole,
                        companyData: cachedVisionAccess.companyData || companyData,
                        instanceConfig: cachedVisionAccess.instanceConfig || instanceConfig,
                        conversationData: cachedVisionAccess.conversationData || conversationData,
                        contactData: cachedVisionAccess.contactData || contactData
                    });
                    if (imgRes?.mediaMetadata) {
                        m.media_metadata = imgRes.mediaMetadata;
                    } else if (imgRes?.analysis) {
                        m.media_metadata = { ...(m.media_metadata || {}), image_analysis: imgRes.analysis };
                    }
                } catch (_) {}
            } else if (m.message_type === 'document' && !m.media_metadata?.document_analysis) {
                if (cachedVisionAccess === null) {
                    cachedVisionAccess = await checkConversationAiActiveForAutoVision({
                        supabase,
                        tenantId,
                        instanceId,
                        conversationId,
                        companyData,
                        instanceConfig,
                        conversationData,
                        contactData
                    });
                }
                if (!cachedVisionAccess.active) {
                    continue;
                }
                enrichedCount++;
                try {
                    const docRes = await analyzeDocumentFn({
                        supabase,
                        realtime,
                        tenantId,
                        instanceId,
                        conversationId,
                        messageId: m.id,
                        mediaUrl: m.media_url,
                        mimeType: m.media_metadata?.mime_type || '',
                        fileName: m.media_metadata?.file_name || '',
                        messageType: 'document',
                        textMessage: m.text_content || '',
                        mediaMetadata: m.media_metadata || null,
                        caption: m.text_content || '',
                        speakerRole,
                        companyData: cachedVisionAccess.companyData || companyData,
                        instanceConfig: cachedVisionAccess.instanceConfig || instanceConfig,
                        conversationData: cachedVisionAccess.conversationData || conversationData,
                        contactData: cachedVisionAccess.contactData || contactData
                    });
                    if (docRes?.mediaMetadata) {
                        m.media_metadata = docRes.mediaMetadata;
                    } else if (docRes?.analysis) {
                        m.media_metadata = { ...(m.media_metadata || {}), document_analysis: docRes.analysis };
                    }
                } catch (_) {}
            }
        }
    }

    /**
     * Treina a base RAG do tenant a partir de uma conversa (incluindo transcrições de áudios humanos/clientes e análises visuais de imagens).
     */
    async trainFromResolvedConversation(tenantId, conversationId, deps = {}) {
        if (!tenantId || !conversationId) return { insertedCount: 0, skippedReason: 'missing_ids' };

        const lockKey = `${tenantId}_${conversationId}`;
        if (this.inFlightConversations.has(lockKey)) {
            return await this.inFlightConversations.get(lockKey);
        }

        const pendingTimer = this.pendingTimers.get(lockKey);
        if (pendingTimer) {
            clearTimeout(pendingTimer);
            this.pendingTimers.delete(lockKey);
        }

        const taskPromise = this._executeTraining(tenantId, conversationId, deps).finally(() => {
            this.inFlightConversations.delete(lockKey);
        });
        this.inFlightConversations.set(lockKey, taskPromise);
        return await taskPromise;
    }

    async _executeTraining(tenantId, conversationId, deps = {}) {
        const supabase = deps.supabase || defaultSupabase;
        const resolveKeyFn = deps.resolveKeyFn || resolveServerOrTenantGeminiKey;
        const transcribeFn = deps.transcribeFn || transcribeAndPersistAudioMessage;
        const analyzeImageFn = deps.analyzeImageFn || analyzeAndPersistImageMessage;
        const analyzeDocumentFn = deps.analyzeDocumentFn || analyzeAndPersistDocumentMessage;
        const generateContentFn = deps.generateContentFn || null;
        const embedFn = deps.embedFn || null;

        try {
            let realtimeClient = deps.realtime || null;
            if (!realtimeClient && !deps.supabase) {
                try {
                    realtimeClient = (await import('../realtime-publisher/index.js')).default;
                } catch (_) {}
            }

            const geminiKey = await resolveKeyFn(supabase, tenantId);
            if (!geminiKey && !generateContentFn) {
                console.info('[AutoRagTrainer] Chave Gemini ausente para o tenant. Treinamento ignorado.');
                return { insertedCount: 0, skippedReason: 'missing_gemini_key' };
            }

            console.log(`[AutoRagTrainer] Iniciando análise de auto-aprendizado multimodal para chat: ${conversationId}`);

            // 1. Busca a caixa/contato da conversa + mensagens completas (incluindo transcription, media_url e media_metadata)
            const [{ data: convMeta }, { data: messages, error: msgErr }] = await Promise.all([
                supabase.from('conversations')
                    .select('instance_id, contact_id')
                    .eq('tenant_id', tenantId)
                    .eq('id', conversationId)
                    .maybeSingle(),
                supabase.from('messages')
                    .select('id, text_content, transcription, message_type, sender_type, direction, media_url, media_metadata, metadata, raw_payload, timestamp')
                    .eq('tenant_id', tenantId)
                    .eq('conversation_id', conversationId)
                    .neq('sender_type', 'system')
                    .order('timestamp', { ascending: false })
                    .limit(45)
            ]);
            const conversationInstanceId = convMeta?.instance_id || null;
            const conversationData = convMeta || null;
            let contactData = null;
            if (convMeta?.contact_id) {
                try {
                    const { data: loadedContact } = await supabase
                        .from('contacts')
                        .select('id, name, custom_name, push_name, phone')
                        .eq('tenant_id', tenantId)
                        .eq('id', convMeta.contact_id)
                        .maybeSingle();
                    contactData = loadedContact || null;
                } catch {
                    contactData = null;
                }
            }

            // Evita picos de CPU (ONNX) e custo Gemini em background automático em caixas onde a IA está desligada (ex: Ronaldo-Web)
            if (deps.onlyWhenInboxAiOn && conversationInstanceId && !deps.supabase) {
                const inboxAiOn = await isInboxAiEnabledForAutoVision({
                    supabase,
                    tenantId,
                    instanceId: conversationInstanceId
                });
                if (!inboxAiOn) {
                    return { insertedCount: 0, skippedReason: 'inbox_ai_disabled' };
                }
            }

            if (messages) messages.reverse();

            if (msgErr || !messages || messages.length === 0) {
                console.log(`[AutoRagTrainer] Nenhuma mensagem encontrada para o chat ${conversationId}`);
                return { insertedCount: 0, skippedReason: 'no_messages' };
            }

            const isBatchResolved = messages.some(m => m.text_content && m.text_content.includes('Resolvido em lote'));
            if (isBatchResolved) {
                console.log(`[AutoRagTrainer] Conversa ${conversationId} foi resolvida em lote. Análise ignorada.`);
                return { insertedCount: 0, skippedReason: 'batch_resolved' };
            }

            const hasHumanMessages = messages.some(m => m.sender_type === 'human' || m.sender_type === 'agent');
            if (!hasHumanMessages) {
                console.log(`[AutoRagTrainer] Conversa ${conversationId} não possui respostas humanas. Ignorando aprendizado.`);
                return { insertedCount: 0, skippedReason: 'no_human_messages' };
            }

            let recentConvNotes = [];
            try {
                const notesQuery = supabase
                    .from('contact_notes')
                    .select('id, created_at, media_metadata')
                    .eq('tenant_id', tenantId);
                const scopedNotesQuery = convMeta?.contact_id && typeof notesQuery?.eq === 'function'
                    ? notesQuery.eq('contact_id', convMeta.contact_id)
                    : notesQuery;
                const orderedNotesQuery = typeof scopedNotesQuery?.order === 'function'
                    ? scopedNotesQuery.order('created_at', { ascending: false })
                    : scopedNotesQuery;
                const notesRes = typeof orderedNotesQuery?.limit === 'function'
                    ? await orderedNotesQuery.limit(15)
                    : await orderedNotesQuery;
                if (Array.isArray(notesRes?.data)) {
                    recentConvNotes = notesRes.data.filter(
                        (n) => !n?.media_metadata?.conversation_id || n.media_metadata.conversation_id === conversationId
                    );
                }
            } catch {
                recentConvNotes = [];
            }

            const eligibility = evaluateConversationRagTrainingEligibility(messages, recentConvNotes);
            if (!eligibility.eligible) {
                console.log(`[AutoRagTrainer] Conversa ${conversationId} bloqueada pelo Gatekeeper Anti-Contaminação (${eligibility.reason}).`);
                return { insertedCount: 0, skippedReason: eligibility.reason };
            }

            // 2. Garante transcrição de TODOS os áudios (atendente humano e cliente) + análise de imagens pendentes
            await this._enrichConversationMedia({
                supabase,
                realtime: realtimeClient,
                tenantId,
                conversationId,
                instanceId: conversationInstanceId,
                messages,
                transcribeFn,
                analyzeImageFn,
                analyzeDocumentFn,
                conversationData,
                contactData
            });

            // 3. Formata diálogo limpo aproveitando áudios transcritos e análises visuais de imagens
            const dialogLines = messages.map(m => {
                const role = m.sender_type === 'client'
                    ? 'Cliente'
                    : ((m.sender_type === 'human' || m.sender_type === 'agent') ? 'Atendente Humano' : 'I.A. (Bot)');
                const resolved = resolveMessageTextForAi(m);
                return resolved ? `${role}: ${resolved}` : '';
            }).filter(Boolean);

            const chatTranscript = dialogLines.join('\n');
            if (!chatTranscript || chatTranscript.length < 30) {
                return { insertedCount: 0, skippedReason: 'empty_transcript' };
            }

            const windowHash = computeNormalizedHash(chatTranscript);
            const hashKey = `${tenantId}_${conversationId}`;
            if (this.trainedConversationHashes.get(hashKey) === windowHash) {
                console.log(`[AutoRagTrainer] Janela da conversa ${conversationId} já treinada anteriormente sem novidades.`);
                return { insertedCount: 0, skippedReason: 'already_trained_window' };
            }

            // 4. Monta o prompt especializado para extração de conhecimento comercial, técnico E estilo humanizado (inclusive de áudios humanos)
            const systemPrompt = `Você é um Analista de Conhecimento Comercial experiente e Arquiteto de RAG Sênior.
Sua missão é ler a transcrição completa de um atendimento entre um Cliente, a IA e o Atendente Humano — incluindo áudios transcritos do Atendente Humano e análises de fotos/prints enviadas no chat — e extrair fatos duradouros de conhecimento, regras de negócio, orientações técnicas e práticas de atendimento humanizado.

Extraia APENAS regras reutilizáveis para alimentar o cérebro RAG da secretária virtual Luna, garantindo que ela aprenda o máximo possível com o atendimento humano real (especialmente as explicações em áudio do atendente humano!).

REGRAS DE EXTRAÇÃO E BLINDAGEM DE QUALIDADE (ESTRITAS):
1. Extraia em Português do Brasil claro, direto e autocontido (que faça sentido lido isoladamente).
2. Capture especialmente:
   - Diferenças técnicas, recomendações de hardware/sistema operacional (ex: quando usar Windows vs Android/Play Store, câmera, impressora, medidas de tela/gabinete);
   - Regras comerciais, comparação de canal direto vs marketplace (ex: Mercado Livre vs WhatsApp/PIX), condições de pagamento, orçamento e prazos;
   - Técnica humanizada e consultiva demonstrada pelo atendente humano (como explicar opções ao cliente indeciso sem confundi-lo).
3. PROIBIÇÕES ABSOLUTAS (LGPD e RUÍDO):
   - NUNCA mencione e-mails pessoais, telefones pessoais, CPFs, CNPJs de clientes, nomes de clientes ou links privados do cliente (como links pessoais do Adobe Acrobat/Drive).
   - NUNCA mencione endereços residenciais, condomínios ou dados específicos de um único frete/CEP isolado.
   - NUNCA extraia conversas internas passageiras, reclamações de atraso/entrega esquecida, transferências para atendimento humano ou falhas momentâneas de sistema.
   - Para empresas de gastronomia: NUNCA extraia cardápio/preço de lanche (vem do ERP), taxa avulsa por bairro, promessas genéricas de preparo/saída sem consultar status real no ERP, nem regras sugerindo trocar Pix não pago por Cartão/Dinheiro apenas por mensagem sem confirmar Crédito vs Débito e executar a ferramenta oficial Alterar_pagamento_pedido_pendente.
4. Ignore cumprimentos isolados sem substância ("oi", "bom dia"). Se não houver nenhum conhecimento útil novo, retorne ABSOLUTAMENTE VAZIO.

Retorne os fatos extraídos um por linha, iniciando diretamente pelo fato sem numeração, sem marcadores (- ou *) e sem explicações.`;

            const responseText = await this._generateFactsWithGemini({
                geminiKey,
                systemPrompt,
                userPrompt: `Histórico multimodal completo do atendimento (incluindo transcrições de áudios do atendente humano e análises visuais de imagens):\n\n${chatTranscript}`,
                generateContentFn
            });

            if (!responseText || responseText.length < 5) {
                console.log(`[AutoRagTrainer] Nenhum conhecimento útil extraído da conversa ${conversationId}.`);
                if (this.trainedConversationHashes.size > 1000) {
                    const first = this.trainedConversationHashes.keys().next().value;
                    if (first) this.trainedConversationHashes.delete(first);
                }
                this.trainedConversationHashes.set(hashKey, windowHash);
                return { insertedCount: 0, skippedReason: 'no_facts_extracted' };
            }

            // 5. Trata e filtra os fatos extraídos
            const rawFacts = responseText.split('\n').map(f => f.replace(/^[-*•\d.\s]+/, '').trim()).filter(f => f.length > 10);
            if (rawFacts.length === 0) {
                return { insertedCount: 0, skippedReason: 'no_valid_facts' };
            }

            console.log(`[AutoRagTrainer] ${rawFacts.length} fatos novos extraídos via Gemini:`, rawFacts);

            // 6. Busca ou cria o documento único do Auto-Aprendizado isolado pela caixa da conversa
            const autoDocName = 'Auto-Aprendizado Dinâmico (Conversas)';
            let docQuery = supabase
                .from('knowledge_documents')
                .select('id, metadata')
                .eq('tenant_id', tenantId)
                .eq('name', autoDocName)
                .is('agent_id', null);
            docQuery = conversationInstanceId
                ? docQuery.eq('instance_id', conversationInstanceId)
                : docQuery.is('instance_id', null);

            let { data: doc, error: docSeekErr } = await docQuery
                .order('created_at', { ascending: true })
                .limit(1)
                .maybeSingle();

            if (docSeekErr) {
                console.error('[AutoRagTrainer] Falha ao consultar documento virtual de aprendizado:', docSeekErr);
                return { insertedCount: 0, skippedReason: 'doc_seek_error' };
            }

            if (!doc) {
                const { data: newDoc, error: createErr } = await supabase.from('knowledge_documents')
                    .insert({
                        tenant_id: tenantId,
                        instance_id: conversationInstanceId,
                        name: autoDocName,
                        type: 'text/markdown',
                        status: 'ready',
                        metadata: {
                            source: 'auto-rag-trainer',
                            category: 'Conhecimento Geral',
                            auto_learned: true,
                            instance_id: conversationInstanceId,
                            chunks_total: 0,
                            chunks_processed: 0,
                            rag_version: '2.0'
                        }
                    })
                    .select('id, metadata')
                    .single();

                if (createErr || !newDoc) {
                    console.error('[AutoRagTrainer] Falha ao criar documento virtual de aprendizado:', createErr);
                    return { insertedCount: 0, skippedReason: 'doc_create_error' };
                }
                doc = newDoc;
            }

            const docId = doc.id;

            // 7. Pré-carrega hashes existentes e testa similaridade vetorial (< 0.84)
            const existingChunks = await fetchAllTenantChunks(supabase, tenantId, false);
            const existingHashes = new Set(
                existingChunks.map(c => c.metadata?.chunk_hash || computeNormalizedHash(String(c.content || '').replace(/^\[[^\]]+\]\s*/, '')))
            );
            let currentDocChunksCount = existingChunks.filter(c => c.document_id === docId).length;

            const transformer = embedFn ? null : await LocalEmbeddingsPipeline.getInstance();
            let insertedCount = 0;

            for (const rawFact of rawFacts) {
                try {
                    const cleanFact = sanitizeRagText(rawFact);
                    if (!cleanFact || cleanFact.length < 15) continue;

                    if (isUnsafeAutoLearnedRagFact(cleanFact)) {
                        console.log(`[AutoRagTrainer] Fato bloqueado pelo Gatekeeper Anti-Alucinação (Pix/Status): "${cleanFact}"`);
                        continue;
                    }

                    const sensitiveAlerts = detectSensitiveOrNoisyPatterns(cleanFact);
                    if (sensitiveAlerts.some(a => a.severity === 'critical')) {
                        console.log(`[AutoRagTrainer] Fato descartado pelo Gatekeeper LGPD/Qualidade: "${cleanFact}"`);
                        continue;
                    }

                    const factHash = computeNormalizedHash(cleanFact);
                    if (existingHashes.has(factHash)) {
                        console.log(`[AutoRagTrainer] Fato duplicado ignorado: "${cleanFact}"`);
                        continue;
                    }

                    const enrichedContent = `[${autoDocName} > Aprendizado Validado]\n${cleanFact}`;
                    if (!embedFn) {
                        // Cede o Event Loop (20ms) antes de cada inferência ONNX em CPU para manter envios Baileys em tempo real
                        await new Promise((r) => setTimeout(r, 20));
                    }
                    const embeddingVector = embedFn
                        ? await embedFn(enrichedContent)
                        : Array.from((await transformer(enrichedContent, { pooling: 'mean', normalize: true })).data);

                    // Bloqueia paráfrases semânticas redundantes (>= 0.84 de similaridade)
                    let simHits = null;
                    const rpcRes = await supabase.rpc('match_knowledge_chunks', {
                        query_embedding: embeddingVector,
                        match_threshold: 0.84,
                        match_count: 1,
                        p_tenant_id: tenantId,
                        p_agent_id: null,
                        p_instance_id: conversationInstanceId
                    });
                    if (rpcRes?.error && /p_instance_id/i.test(String(rpcRes.error.message || ''))) {
                        const fallbackRpc = await supabase.rpc('match_knowledge_chunks', {
                            query_embedding: embeddingVector,
                            match_threshold: 0.84,
                            match_count: 1,
                            p_tenant_id: tenantId,
                            p_agent_id: null
                        });
                        simHits = fallbackRpc?.data || null;
                    } else {
                        simHits = rpcRes?.data || null;
                    }

                    if (simHits && simHits.length > 0) {
                        console.log(`[AutoRagTrainer] Fato semanticamente redundante ignorado (sim=${simHits[0].similarity?.toFixed?.(2) ?? '?'}): "${cleanFact}"`);
                        continue;
                    }

                    const lineageConversation = {
                        conversation_id: conversationId,
                        instance_id: conversationInstanceId,
                        contact_id: contactData?.id || conversationData?.contact_id || null,
                        contact_name: contactData?.custom_name || contactData?.name || contactData?.push_name || contactData?.phone || null,
                        contact_phone: contactData?.phone || null,
                        turns: (messages || []).map((m) => ({
                            id: m.id,
                            role: m.sender_type === 'human' || m.sender_type === 'agent' ? 'human' : (m.sender_type === 'client' ? 'client' : 'ai_context'),
                            authority: m.sender_type === 'human' || m.sender_type === 'agent' ? 'human_sovereign' : (m.sender_type === 'client' ? 'client' : 'ai_subordinate'),
                            operatorName: extractOperatorNameFromRow(m),
                            text: cleanOperatorSignaturePrefix(resolveMessageTextForAi(m) || m.text_content || m.transcription || ''),
                            timestamp: m.timestamp
                        }))
                    };
                    const factOrigins = matchChunkToConversationOrigins(cleanFact, [lineageConversation], { maxOrigins: 2 });

                    const { error: chunkErr } = await supabase.from('knowledge_chunks').insert({
                        document_id: docId,
                        tenant_id: tenantId,
                        instance_id: conversationInstanceId,
                        content: enrichedContent,
                        embedding: embeddingVector,
                        chunk_index: currentDocChunksCount,
                        metadata: {
                            document_name: autoDocName,
                            section_title: 'Aprendizado Validado',
                            category: 'Conhecimento Geral',
                            chunk_hash: factHash,
                            source: 'auto-rag-trainer',
                            instance_id: conversationInstanceId,
                            conversation_id: conversationId,
                            ...(factOrigins.length > 0 ? { origin_references: factOrigins } : {}),
                            trained_at: new Date().toISOString(),
                            rag_version: '3.0'
                        }
                    });

                    if (chunkErr) {
                        console.error('[AutoRagTrainer] Erro ao inserir chunk do fato no Supabase:', chunkErr);
                    } else {
                        existingHashes.add(factHash);
                        currentDocChunksCount++;
                        insertedCount++;
                        console.log(`[AutoRagTrainer] Fato inédito indexado na base vetorial RAG 2.0: "${cleanFact}"`);
                    }
                } catch (embErr) {
                    console.error('[AutoRagTrainer] Falha ao vetorizar/indexar fato individual:', embErr);
                }
            }

            if (insertedCount > 0) {
                await supabase.from('knowledge_documents').update({
                    status: 'ready',
                    metadata: {
                        ...(doc.metadata || {}),
                        source: 'auto-rag-trainer',
                        category: 'Conhecimento Geral',
                        auto_learned: true,
                        chunks_total: currentDocChunksCount,
                        chunks_processed: currentDocChunksCount,
                        rag_version: '2.0',
                        last_update: new Date().toISOString()
                    }
                }).eq('id', docId);
            }

            if (this.trainedConversationHashes.size > 1000) {
                const first = this.trainedConversationHashes.keys().next().value;
                if (first) this.trainedConversationHashes.delete(first);
            }
            this.trainedConversationHashes.set(hashKey, windowHash);

            console.log(`[AutoRagTrainer] Treinamento concluído para chat ${conversationId}. Novos fatos adicionados: ${insertedCount}/${rawFacts.length}.`);
            return { insertedCount, totalExtracted: rawFacts.length };

        } catch (err) {
            const errMsg = String(err?.message || err || '');
            if (errMsg.includes('401') || errMsg.includes('403') || errMsg.includes('ACCESS_TOKEN_TYPE_UNSUPPORTED') || errMsg.includes('UNAUTHENTICATED') || errMsg.includes('API key not valid') || errMsg.includes('API_KEY_INVALID')) {
                StructuredLogger.error({
                    subsystem: SUBSYSTEMS.AUTOMATION_AI,
                    code: 'GEMINI_API_KEY_INVALID',
                    message: `[AutoRagTrainer] Chave Gemini suspensa/inválida por falha 401/403 (API_KEY_INVALID) na conversa ${conversationId}. Auto-treinamento em contingência.`,
                    tenantId: tenantId || null,
                    conversationId: conversationId || null,
                    httpStatus: errMsg.includes('401') ? 401 : 403,
                    details: { rawError: errMsg.slice(0, 400) }
                });
                return { insertedCount: 0, skippedReason: 'gemini_auth_error' };
            }
            StructuredLogger.error({
                subsystem: SUBSYSTEMS.AUTOMATION_AI,
                code: 'AUTO_RAG_TRAINER_FAILED',
                message: `[AutoRagTrainer] Falha crítica no pipeline de auto-treinamento (${conversationId}): ${errMsg}`,
                tenantId: tenantId || null,
                conversationId: conversationId || null,
                details: { rawError: errMsg.slice(0, 500) }
            });
            return { insertedCount: 0, skippedReason: 'unexpected_error' };
        }
    }
}

export default new AutoRagTrainer();
