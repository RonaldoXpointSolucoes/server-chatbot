import { GoogleGenerativeAI } from '@google/generative-ai';
import { resolveServerOrTenantGeminiKey } from '../utils/geminiVault.js';
import {
    STANDALONE_TENANT_ID,
    resolveEffectiveInboxAiEnabled,
    resolveEffectiveConversationAiActive
} from './domain-capabilities.js';

export const EMPTY_IMAGE_PLACEHOLDER_PATTERNS = new Set([
    '📸 imagem / foto',
    'imagem / foto',
    'imagem',
    'foto',
    '[imagem]',
    '[foto]',
    '[foto/imagem]',
    '[image]',
    '📷 imagem',
    '📷 foto'
]);

const DEFAULT_PRIMARY_VISION_MODEL = 'gemini-3.8-flash';
const DEFAULT_FALLBACK_VISION_MODEL = 'gemini-2.5-flash';
const MAX_VISION_IMAGE_BYTES = 12 * 1024 * 1024;
const IMAGE_FETCH_TIMEOUT_MS = 15000;
const GEMINI_VISION_TIMEOUT_MS = 25000;
const VISION_MODEL_NOT_FOUND_COOLDOWN_MS = 12 * 60 * 60 * 1000;
const VISION_MODEL_DEGRADED_COOLDOWN_MS = 45 * 1000;
const PERMANENT_MEDIA_HTTP_STATUSES = new Set([400, 404, 410]);
const MAX_UNAVAILABLE_IMAGE_URL_CACHE = 2000;
const permanentlyUnavailableImageUrls = new Map();
const pendingPermanentImageStatusByUrl = new Map();
const visionModelNotFoundUntil = new Map();
const visionModelDegradedUntil = new Map();

export function resetVisionAnalyzerModelState() {
    visionModelNotFoundUntil.clear();
    visionModelDegradedUntil.clear();
}

function resolveOrderedVisionModels(candidates = []) {
    const now = Date.now();
    const available = candidates.filter((m) => (visionModelNotFoundUntil.get(m) || 0) <= now);
    const pool = available.length > 0 ? available : [...candidates];
    const healthy = [];
    const degraded = [];
    for (const modelName of pool) {
        if ((visionModelDegradedUntil.get(modelName) || 0) > now) {
            degraded.push(modelName);
        } else {
            healthy.push(modelName);
        }
    }
    return [...healthy, ...degraded];
}

function markImageUrlUnavailable(url, status) {
    if (!url) return;
    if (permanentlyUnavailableImageUrls.size >= MAX_UNAVAILABLE_IMAGE_URL_CACHE) {
        const oldestKey = permanentlyUnavailableImageUrls.keys().next().value;
        if (oldestKey) permanentlyUnavailableImageUrls.delete(oldestKey);
    }
    permanentlyUnavailableImageUrls.set(url, { status, at: Date.now() });
}

function recordPendingPermanentImageStatus(url, status) {
    if (!url) return;
    if (pendingPermanentImageStatusByUrl.size >= 500) {
        const oldestKey = pendingPermanentImageStatusByUrl.keys().next().value;
        if (oldestKey) pendingPermanentImageStatusByUrl.delete(oldestKey);
    }
    pendingPermanentImageStatusByUrl.set(url, status);
}

const DEFAULT_IMAGE_ANALYSIS_PROMPT =
    'Você é um especialista sênior em análise visual e OCR para atendimento comercial e técnico no WhatsApp.\n' +
    'Analise a imagem enviada em Português do Brasil com foco em extrair todo o contexto útil para o consultor Closer responder ao cliente com precisão.\n\n' +
    'REGRA ESPECIAL DE RECONHECIMENTO DE SITE PRÓPRIO (TOTEM PRO / X-POINT SOLUÇÕES — totem.xpointsolucoes.com.br):\n' +
    '- Se a imagem mostrar interface com frases/elementos como "Você adicionou o Kit de Montagem junto com o Gabinete", "Kit de Montagem (11 peças)", "Editar Peças do Kit", "Remover Kit (Só Gabinete)", "Adicionar ao Carrinho", "Total Atual", "no PIX", "Cartão: 1x", "All-in-One Grasep", "IMPRESSORA PDV - VT-8360" ou valores oficiais de Gabinete (Parede R$ 990 / Balcão R$ 1.100 / Piso R$ 1.790), IDENTIFIQUE EXPLICITAMENTE no item 1 que é um PRINT DO CONFIGURADOR OFICIAL / CARRINHO DO NOSSO SITE (totem.xpointsolucoes.com.br) com ALTA INTENÇÃO DE COMPRA (pedido já configurado).\n' +
    '- Nesse caso, identifique o modelo correspondente pelo valor do gabinete se visível (R$ 1.790 = Gabinete de Piso; R$ 1.100 = Gabinete de Balcão; R$ 990 = Gabinete de Parede).\n\n' +
    'Inclua de forma objetiva e organizada:\n' +
    '1. TIPO E CONTEXTO: Diga exatamente o que é a imagem (ex: Print do Configurador Oficial 3D / Carrinho da X-Point Soluções totem.xpointsolucoes.com.br, print de anúncio no Mercado Livre/e-commerce, foto de loja/parede/balcão, equipamento/tela/impressora, comprovante, documento/CNPJ).\n' +
    '2. TEXTOS E DADOS VISÍVEIS (OCR): Transcreva fielmente títulos, modelo do gabinete, itens do kit, preços à vista no PIX e no cartão, totais, condições de frete, botões de ação ("Adicionar ao Carrinho", etc.), nomes de loja/vendedor, cidade/estado, medidas, polegadas ou links.\n' +
    '3. DETALHES VISUAIS E INTENÇÃO COMERCIAL: Descreva o produto/carrinho montado (itens selecionados/marcas) e o estágio de compra do cliente (ex: carrinho pronto para fechamento, pagamento PIX vs Cartão, prazo/urgência de entrega, validação técnica pré-compra).\n\n' +
    'Seja fiel apenas ao que está visível na imagem, sem inventar dados. Limite a resposta a no máximo 1100 caracteres, em formato limpo e direto (sem saudações).';

export function isImagePlaceholderText(text = '') {
    const clean = String(text || '').trim().toLowerCase();
    return !clean || EMPTY_IMAGE_PLACEHOLDER_PATTERNS.has(clean);
}

/**
 * Normaliza o MIME type de uma imagem para o formato esperado pela Gemini InlineData API.
 */
export function resolveImageMimeType(mimeType = '', mediaUrl = '') {
    const baseMime = String(mimeType || '').split(';')[0].trim().toLowerCase();
    if (baseMime.startsWith('image/')) {
        if (baseMime === 'image/jpg') return 'image/jpeg';
        return baseMime;
    }

    const lowerUrl = String(mediaUrl || '').toLowerCase();
    if (lowerUrl.includes('.png')) return 'image/png';
    if (lowerUrl.includes('.webp')) return 'image/webp';
    if (lowerUrl.includes('.gif')) return 'image/gif';
    return 'image/jpeg';
}

function resolveSpeakerLabel(speakerRole = 'client') {
    const role = String(speakerRole || '').toLowerCase().trim();
    if (role === 'human' || role === 'agent' || role === 'attendant') return 'pelo Atendente';
    if (role === 'bot' || role === 'ia') return 'por Luna';
    return 'pelo Cliente';
}

/**
 * Formata o contexto visual extraído da imagem de forma inequívoca para RAG, roteamento e memória da IA.
 */
export function formatImageAnalysisForAi(analysis, { caption = '', speakerRole = 'client' } = {}) {
    const cleanAnalysis = String(analysis || '').trim();
    const cleanCaption = isImagePlaceholderText(caption) ? '' : String(caption || '').trim();
    const speakerLabel = resolveSpeakerLabel(speakerRole);

    if (!cleanAnalysis) {
        return cleanCaption ? `[Imagem enviada ${speakerLabel} com legenda]: "${cleanCaption}"` : '📸 Imagem / Foto';
    }

    const header = `[Imagem enviada ${speakerLabel} — Análise Visual (Gemini Vision)]: ${cleanAnalysis}`;
    return cleanCaption ? `[Legenda da imagem]: "${cleanCaption}"\n${header}` : header;
}

export function buildImageUnderstandingPrompt() {
    return `\n### COMPREENSÃO VISUAL DE IMAGENS, CARRINHOS DO SITE E ANÚNCIOS ENVIADOS NO CHAT ###\n` +
        `- Quando o cliente enviar uma foto ou print, o sistema entrega a análise visual detalhada em \`[Imagem enviada pelo Cliente — Análise Visual (Gemini Vision)]: ...\` (e/ou a própria imagem anexada).\n` +
        `- USE EXPLICITAMENTE o que está visível na imagem para responder de forma inteligente, comercial e consultiva.\n` +
        `- PROIBIÇÃO: Se a análise visual descreve o conteúdo da foto, NUNCA responda mensagens genéricas ignorando a foto (nem devolva apenas o link padrão dizendo "Você pode montar seu Totem no configurador" se o cliente já mandou o print do que ele montou!). Mostre imediatamente que você viu e entendeu exatamente o que está na imagem!\n` +
        `- CENÁRIO A — PRINT DO NOSSO PRÓPRIO SITE / CONFIGURADOR 3D (totem.xpointsolucoes.com.br) COM CARRINHO OU KIT MONTADO (ex: "Kit de Montagem", "Total Atual", "Adicionar ao Carrinho", valores R$ 990 / R$ 1.100 / R$ 1.790 / R$ 6.702,00):\n` +
        `  1. MESMO que a mensagem acompanhando o print seja uma frase automática/padrão do botão do site (ex: "Vi os gabinetes para totem no site. Poderia me enviar o catálogo completo?"), o PRINT DO CARRINHO MONTADO indica que ele JÁ escolheu o produto e está em ETAPA FINAL DE FECHAMENTO (Closer).\n` +
        `  2. Valide de forma direta e consultiva a configuração exata vista no print (modelo do gabinete + itens principais do kit, garantindo encaixe CNC e peças homologadas), sem despejar tabelas de outros gabinetes nem mandar o link do configurador para ele montar tudo de novo.\n` +
        `  3. Conduza objetivamente para o FECHAMENTO DE VENDA em até 3 pontos claros:\n` +
        `     - Confirme as opções de pagamento do pedido dele (**PIX à vista** com o desconto exibido na tela — lembrando que PIX confirmado até 09h30 pode sair no mesmo dia útil — ou **parcelado em até 10x no Cartão**), oferecendo gerar o pagamento/pedido por aqui mesmo (ou ajustar alguma peça se quiser).\n` +
        `     - Pergunte **OBRIGATORIAMENTE se ele tem urgência ou data prevista para receber** (ex: inauguração ou evento) e peça o **CEP** para calcularmos o frete mais rápido e despacharmos.\n` +
        `- CENÁRIO B — PRINT DE ANÚNCIO EXTERNO / MARKETPLACE (ex: Mercado Livre / loja "X-Design Techwood" ou concorrente):\n` +
        `  - Reconheça imediatamente o anúncio, cite os detalhes vistos e compare naturalmente o preço com taxas de marketplace versus compra direta no WhatsApp/PIX, mantendo o dado na memória da conversa.\n`;
}

export async function loadImageBase64({ imageBuffer = null, mediaUrl = '', fetchFn = fetch }) {
    if (Buffer.isBuffer(imageBuffer) && imageBuffer.length > 0) {
        if (imageBuffer.length > MAX_VISION_IMAGE_BYTES) {
            throw new Error(`IMAGE_TOO_LARGE:${imageBuffer.length}`);
        }
        return imageBuffer.toString('base64');
    }

    if (!mediaUrl) return null;

    if (fetchFn === fetch && permanentlyUnavailableImageUrls.has(mediaUrl)) {
        const cached = permanentlyUnavailableImageUrls.get(mediaUrl);
        const cachedErr = new Error(`HTTP ${cached?.status || 400} imagem indisponível permanentemente (cache)`);
        cachedErr.isPermanentMediaUnavailable = true;
        cachedErr.httpStatus = cached?.status || 400;
        throw cachedErr;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), IMAGE_FETCH_TIMEOUT_MS);
    try {
        const response = await fetchFn(mediaUrl, { signal: controller.signal });
        if (!response.ok) {
            const err = new Error(`HTTP ${response.status} ao baixar imagem para análise visual`);
            if (PERMANENT_MEDIA_HTTP_STATUSES.has(response.status)) {
                err.isPermanentMediaUnavailable = true;
                err.httpStatus = response.status;
                if (fetchFn === fetch && mediaUrl) {
                    markImageUrlUnavailable(mediaUrl, response.status);
                }
            }
            throw err;
        }
        const arrayBuf = await response.arrayBuffer();
        if (arrayBuf.byteLength > MAX_VISION_IMAGE_BYTES) {
            throw new Error(`IMAGE_TOO_LARGE:${arrayBuf.byteLength}`);
        }
        return Buffer.from(arrayBuf).toString('base64');
    } finally {
        clearTimeout(timer);
    }
}

async function generateVisionTextWithFallback({ geminiKey, modelCandidates, contents, mimeType, base64Image, generateContentFn }) {
    const isMockFn = typeof generateContentFn === 'function';
    const genAI = isMockFn ? null : new GoogleGenerativeAI(geminiKey);
    const rawCandidates = isMockFn
        ? modelCandidates
        : Array.from(new Set([...modelCandidates, 'gemini-3.5-flash-lite', 'gemini-2.5-flash-lite', 'gemini-2.0-flash']));
    const effectiveCandidates = isMockFn ? rawCandidates : resolveOrderedVisionModels(rawCandidates);
    const sdkRequest = Array.isArray(contents) && contents.some((item) => item && ('role' in item || Array.isArray(item.parts)))
        ? { contents }
        : contents;
    let lastErr = null;

    for (const modelName of effectiveCandidates) {
        const abortController = new AbortController();
        let timeoutHandle;
        try {
            const rawResult = await Promise.race([
                isMockFn
                    ? generateContentFn({ contents, mimeType, base64Image, model: modelName, modelName })
                    : genAI.getGenerativeModel({ model: modelName }).generateContent(sdkRequest, { signal: abortController.signal }),
                new Promise((_, reject) => {
                    timeoutHandle = setTimeout(() => {
                        try { abortController.abort(); } catch (_) {}
                        reject(new Error('GEMINI_VISION_TIMEOUT'));
                    }, GEMINI_VISION_TIMEOUT_MS);
                })
            ]);
            const rawText = String(
                typeof rawResult === 'string'
                    ? rawResult
                    : (rawResult?.response?.text?.() || rawResult?.text || '')
            ).trim();
            if (rawText) {
                visionModelDegradedUntil.delete(modelName);
                return { text: rawText, modelUsed: modelName };
            }
        } catch (err) {
            lastErr = err;
            const msg = String(err?.message || err || '');
            const isAuth = /401|403|API_KEY_INVALID|PERMISSION_DENIED|UNAUTHENTICATED/i.test(msg);
            if (isAuth) throw err;
            if (/Invalid JSON payload received|Unknown name/i.test(msg)) throw err;
            if (!isMockFn && /404|NOT_FOUND|is not found/i.test(msg)) {
                visionModelNotFoundUntil.set(modelName, Date.now() + VISION_MODEL_NOT_FOUND_COOLDOWN_MS);
                continue;
            }
            if (!isMockFn && /503|429|500|502|504|UNAVAILABLE|high demand|RESOURCE_EXHAUSTED|GEMINI_VISION_TIMEOUT|fetch failed|ETIMEDOUT|ECONNRESET/i.test(msg)) {
                visionModelDegradedUntil.set(modelName, Date.now() + VISION_MODEL_DEGRADED_COOLDOWN_MS);
            }
        } finally {
            clearTimeout(timeoutHandle);
        }
    }

    if (lastErr) throw lastErr;
    return { text: '', modelUsed: null };
}

/**
 * Executa análise visual multimodal via Google Gemini (gemini-3.8-flash com fallback para gemini-2.5-flash).
 */
export async function analyzeImageWithGemini({
    geminiKey,
    imageBuffer = null,
    mediaUrl = '',
    mimeType = '',
    caption = '',
    fetchFn = fetch,
    generateContentFn = null,
    logger = console
}) {
    if (!geminiKey && !generateContentFn) return null;
    if (!imageBuffer && !mediaUrl) return null;

    try {
        const base64Image = await loadImageBase64({ imageBuffer, mediaUrl, fetchFn });
        if (!base64Image) return null;

        const resolvedMime = resolveImageMimeType(mimeType, mediaUrl);
        const cleanCaption = isImagePlaceholderText(caption) ? '' : String(caption || '').trim();
        const promptText = cleanCaption
            ? `${DEFAULT_IMAGE_ANALYSIS_PROMPT}\n\nLegenda informada junto da imagem pelo remetente: "${cleanCaption}"`
            : DEFAULT_IMAGE_ANALYSIS_PROMPT;

        const contents = [
            { text: promptText },
            { inlineData: { mimeType: resolvedMime, data: base64Image } }
        ];

        const { text, modelUsed } = await generateVisionTextWithFallback({
            geminiKey,
            modelCandidates: [DEFAULT_PRIMARY_VISION_MODEL, DEFAULT_FALLBACK_VISION_MODEL],
            contents,
            mimeType: resolvedMime,
            base64Image,
            generateContentFn
        });

        if (!text) return null;
        return { analysis: text, modelUsed, base64Image, mimeType: resolvedMime };
    } catch (err) {
        if (err?.isPermanentMediaUnavailable) {
            if (mediaUrl) {
                recordPendingPermanentImageStatus(mediaUrl, err.httpStatus || 400);
            }
            logger?.info?.(`[ImageAnalyzer] Imagem indisponível (${err.httpStatus || 400}) ignorada para evitar retentativas em mídia expirada (${mediaUrl || 'mediaUrl'}).`);
            return null;
        }
        logger?.warn?.(`[ImageAnalyzer] Falha ao analisar imagem (${mediaUrl ? 'mediaUrl' : 'buffer'}): ${err?.message || err}`);
        return null;
    }
}

async function fetchExistingImageMetadata({ supabase, messageId, whatsappMessageId, instanceId }) {
    if (!supabase || (!messageId && !whatsappMessageId)) return null;
    try {
        let query = supabase.from('messages').select('id, text_content, media_url, media_metadata, conversation_id, sender_type');
        if (messageId) {
            query = query.eq('id', messageId);
        } else {
            query = query.eq('whatsapp_message_id', whatsappMessageId);
            if (instanceId) query = query.eq('instance_id', instanceId);
        }
        const { data } = await query.maybeSingle();
        return data || null;
    } catch {
        return null;
    }
}

async function persistImageAnalysisMetadata({
    supabase,
    realtime,
    tenantId,
    conversationId,
    messageId,
    whatsappMessageId,
    instanceId,
    mergedMetadata
}) {
    if (!supabase || !mergedMetadata) return null;
    if (!messageId && !whatsappMessageId) return null;

    let query = supabase.from('messages').update({ media_metadata: mergedMetadata });
    if (messageId) {
        query = query.eq('id', messageId);
    } else {
        query = query.eq('whatsapp_message_id', whatsappMessageId);
        if (instanceId) query = query.eq('instance_id', instanceId);
    }

    const { data: updatedMsg, error } = await query.select('*').maybeSingle();
    if (error) {
        console.warn(`[ImageAnalyzer] Erro ao persistir media_metadata.image_analysis em messages: ${error.message}`);
        return null;
    }

    if (updatedMsg && realtime?.publishInboxEvent && tenantId) {
        realtime.publishInboxEvent(tenantId, 'message.update', {
            id: updatedMsg.id,
            whatsapp_message_id: updatedMsg.whatsapp_message_id,
            conversation_id: updatedMsg.conversation_id || conversationId || null,
            media_metadata: updatedMsg.media_metadata,
            message: updatedMsg
        }).catch(() => {});
    }

    return updatedMsg;
}

async function _loadAutoVisionCompanyAndInstance({
    supabase = null,
    tenantId = null,
    instanceId = null,
    companyData = null,
    instanceConfig = null,
    logger = console
} = {}) {
    let resolvedCompany = companyData;
    let resolvedInstance = instanceConfig;

    if (supabase && typeof supabase.from === 'function') {
        if (!resolvedCompany) {
            try {
                const { data, error } = await supabase
                    .from('companies')
                    .select('global_ai_enabled, settings')
                    .eq('id', tenantId)
                    .maybeSingle();
                if (error) {
                    logger?.warn?.(`[ImageAnalyzer] Erro ao verificar IA ON da empresa ${tenantId} (fail-closed): ${error.message}`);
                    return { failed: true, resolvedCompany: null, resolvedInstance: null };
                }
                resolvedCompany = data || null;
            } catch (err) {
                logger?.warn?.(`[ImageAnalyzer] Exceção ao verificar IA ON da empresa ${tenantId} (fail-closed): ${err?.message || err}`);
                return { failed: true, resolvedCompany: null, resolvedInstance: null };
            }
        }

        if (!resolvedInstance) {
            try {
                const { data } = await supabase
                    .from('whatsapp_instances')
                    .select('settings')
                    .eq('id', instanceId)
                    .maybeSingle();
                resolvedInstance = data || null;
            } catch (_) {
                resolvedInstance = null;
            }
        }
    }

    return { failed: false, resolvedCompany, resolvedInstance };
}

/**
 * Verifica com segurança (fail-closed) se a caixa (`instanceId`) do tenant está com IA ON.
 */
export async function isInboxAiEnabledForAutoVision({
    supabase = null,
    tenantId = null,
    instanceId = null,
    companyData = null,
    instanceConfig = null,
    logger = console
} = {}) {
    if (!tenantId || tenantId === STANDALONE_TENANT_ID || !instanceId) {
        return false;
    }

    const { failed, resolvedCompany, resolvedInstance } = await _loadAutoVisionCompanyAndInstance({
        supabase,
        tenantId,
        instanceId,
        companyData,
        instanceConfig,
        logger
    });
    if (failed) return false;

    return resolveEffectiveInboxAiEnabled({
        tenantId,
        instanceId,
        companyData: resolvedCompany,
        instanceConfig: resolvedInstance,
        requireExplicitCompanyGlobal: true
    });
}

/**
 * Verifica com segurança (fail-closed) se a I.A. está ATIVA tanto na caixa (`IA ON`)
 * quanto na conversa específica (não pausada temporariamente/definitivamente, não em atendimento humano,
 * não adiada/encerrada e dentro do Sandbox caso ativo).
 */
export async function checkConversationAiActiveForAutoVision({
    supabase = null,
    tenantId = null,
    instanceId = null,
    conversationId = null,
    contactId = null,
    phone = null,
    jid = null,
    companyData = null,
    instanceConfig = null,
    conversationData = null,
    contactData = null,
    isMemHumanPaused = false,
    isDbHumanGuarded = false,
    hasHumanOutboundInBatch = false,
    requireConversationRecord = true,
    logger = console
} = {}) {
    if (!tenantId || tenantId === STANDALONE_TENANT_ID || !instanceId) {
        return { active: false, reason: 'inbox_ai_disabled' };
    }

    const { failed, resolvedCompany, resolvedInstance } = await _loadAutoVisionCompanyAndInstance({
        supabase,
        tenantId,
        instanceId,
        companyData,
        instanceConfig,
        logger
    });
    if (failed) {
        return { active: false, reason: 'company_lookup_failed' };
    }

    const inboxEnabled = resolveEffectiveInboxAiEnabled({
        tenantId,
        instanceId,
        companyData: resolvedCompany,
        instanceConfig: resolvedInstance,
        requireExplicitCompanyGlobal: true
    });
    if (!inboxEnabled) {
        return {
            active: false,
            reason: 'inbox_ai_disabled',
            companyData: resolvedCompany,
            instanceConfig: resolvedInstance
        };
    }

    let resolvedConversation = conversationData;
    let resolvedContact = contactData;

    if (supabase && typeof supabase.from === 'function') {
        if (!resolvedConversation && conversationId) {
            try {
                const { data, error } = await supabase
                    .from('conversations')
                    .select('id, contact_id, status, ai_paused, ai_paused_manually, snoozed_until')
                    .eq('id', conversationId)
                    .maybeSingle();
                if (error) {
                    logger?.warn?.(`[ImageAnalyzer] Erro ao verificar status da conversa ${conversationId} (fail-closed): ${error.message}`);
                    return { active: false, reason: 'conversation_lookup_failed' };
                }
                resolvedConversation = data || null;
            } catch (err) {
                logger?.warn?.(`[ImageAnalyzer] Exceção ao verificar conversa ${conversationId} (fail-closed): ${err?.message || err}`);
                return { active: false, reason: 'conversation_lookup_failed' };
            }
        }

        const effectiveContactId = contactId || resolvedConversation?.contact_id || null;
        if (!resolvedContact && effectiveContactId) {
            try {
                const { data } = await supabase
                    .from('contacts')
                    .select('id, phone, whatsapp_jid, bot_status, bot_paused_until')
                    .eq('id', effectiveContactId)
                    .maybeSingle();
                resolvedContact = data || null;
            } catch (_) {
                resolvedContact = null;
            }
        }
    }

    const checkResult = resolveEffectiveConversationAiActive({
        tenantId,
        instanceId,
        companyData: resolvedCompany,
        instanceConfig: resolvedInstance,
        conversationId,
        conversationData: resolvedConversation,
        contactData: resolvedContact,
        phone,
        jid,
        isMemHumanPaused,
        isDbHumanGuarded,
        hasHumanOutboundInBatch,
        requireConversationRecord
    });

    return {
        ...checkResult,
        companyData: resolvedCompany,
        instanceConfig: resolvedInstance,
        conversationData: resolvedConversation,
        contactData: resolvedContact
    };
}

export async function isConversationAiActiveForAutoVision(params = {}) {
    const res = await checkConversationAiActiveForAutoVision(params);
    return res.active === true;
}

/**
 * Analisa automaticamente uma imagem enviada no chat (caso ainda não possua `media_metadata.image_analysis`),
 * persiste em `messages.media_metadata` e notifica o inbox em tempo real.
 * Por padrão exige que a caixa (`instanceId`) esteja com IA ON E a conversa ativa (fail-closed), salvo `manualOverride: true`.
 */
export async function analyzeAndPersistImageMessage({
    supabase = null,
    realtime = null,
    tenantId,
    instanceId = null,
    conversationId = null,
    contactId = null,
    phone = null,
    jid = null,
    messageId = null,
    whatsappMessageId = null,
    mediaUrl = '',
    imageBuffer = null,
    mimeType = '',
    messageType = 'image',
    textMessage = '',
    mediaMetadata = null,
    caption = '',
    speakerRole = 'client',
    manualOverride = false,
    companyData = null,
    instanceConfig = null,
    conversationData = null,
    contactData = null,
    isMemHumanPaused = false,
    isDbHumanGuarded = false,
    hasHumanOutboundInBatch = false,
    fetchFn = fetch,
    generateContentFn = null,
    resolveKeyFn = resolveServerOrTenantGeminiKey,
    logger = console
}) {
    if (messageType !== 'image' && !imageBuffer) {
        return {
            analysis: null,
            aiText: String(textMessage || ''),
            reusedExisting: false
        };
    }

    const effectiveCaption = caption || (isImagePlaceholderText(textMessage) ? '' : textMessage);
    const cachedAnalysis = String(mediaMetadata?.image_analysis || '').trim();
    if (cachedAnalysis) {
        return {
            analysis: cachedAnalysis,
            modelUsed: mediaMetadata?.image_analysis_model || null,
            aiText: formatImageAnalysisForAi(cachedAnalysis, { caption: effectiveCaption, speakerRole }),
            reusedExisting: true
        };
    }

    if (!manualOverride) {
        const visionAccess = await checkConversationAiActiveForAutoVision({
            supabase,
            tenantId,
            instanceId,
            conversationId,
            contactId,
            phone,
            jid,
            companyData,
            instanceConfig,
            conversationData,
            contactData,
            isMemHumanPaused,
            isDbHumanGuarded,
            hasHumanOutboundInBatch,
            requireConversationRecord: true,
            logger
        });
        if (!visionAccess.active) {
            const skippedReason = visionAccess.reason || 'conversation_ai_paused';
            logger?.info?.(`[ImageAnalyzer] Leitura visual automática ignorada (${skippedReason}) — caixa ${instanceId || 'desconhecida'} / conversa ${conversationId || 'desconhecida'}.`);
            return {
                analysis: null,
                aiText: formatImageAnalysisForAi('', { caption: effectiveCaption, speakerRole }),
                reusedExisting: false,
                skippedReason
            };
        }
    }

    let resolvedMediaUrl = mediaUrl;
    let resolvedMime = mimeType || mediaMetadata?.mime_type || '';
    let existingMetaObj = (mediaMetadata && typeof mediaMetadata === 'object') ? { ...mediaMetadata } : {};

    if (supabase && (messageId || whatsappMessageId)) {
        const existingRow = await fetchExistingImageMetadata({ supabase, messageId, whatsappMessageId, instanceId });
        if (existingRow?.media_metadata && typeof existingRow.media_metadata === 'object') {
            existingMetaObj = { ...existingRow.media_metadata, ...existingMetaObj };
            const existingAnalysis = String(existingRow.media_metadata.image_analysis || '').trim();
            if (existingAnalysis) {
                return {
                    analysis: existingAnalysis,
                    modelUsed: existingRow.media_metadata.image_analysis_model || null,
                    aiText: formatImageAnalysisForAi(existingAnalysis, { caption: effectiveCaption, speakerRole }),
                    reusedExisting: true
                };
            }
        }
        if (!resolvedMediaUrl && existingRow?.media_url) {
            resolvedMediaUrl = existingRow.media_url;
        }
        if (!resolvedMime && existingRow?.media_metadata?.mime_type) {
            resolvedMime = existingRow.media_metadata.mime_type;
        }
    }

    if (
        !imageBuffer &&
        resolvedMediaUrl &&
        existingMetaObj?.image_unavailable_url === resolvedMediaUrl
    ) {
        return {
            analysis: null,
            aiText: formatImageAnalysisForAi('', { caption: effectiveCaption, speakerRole }),
            reusedExisting: false,
            skippedUnavailable: true
        };
    }

    const geminiKey = await resolveKeyFn(supabase, tenantId);
    if (!geminiKey && !generateContentFn) {
        logger?.info?.(`[ImageAnalyzer] Nenhuma chave Gemini disponível para analisar imagem do tenant ${tenantId}.`);
        return { analysis: null, aiText: formatImageAnalysisForAi('', { caption: effectiveCaption, speakerRole }), reusedExisting: false };
    }

    const result = await analyzeImageWithGemini({
        geminiKey,
        imageBuffer,
        mediaUrl: resolvedMediaUrl,
        mimeType: resolvedMime,
        caption: effectiveCaption,
        fetchFn,
        generateContentFn,
        logger
    });

    if (!result?.analysis) {
        const permStatus = resolvedMediaUrl ? pendingPermanentImageStatusByUrl.get(resolvedMediaUrl) : null;
        if (resolvedMediaUrl) pendingPermanentImageStatusByUrl.delete(resolvedMediaUrl);
        if (permStatus && supabase && (messageId || whatsappMessageId)) {
            await persistImageAnalysisMetadata({
                supabase,
                realtime,
                tenantId,
                conversationId,
                messageId,
                whatsappMessageId,
                instanceId,
                mergedMetadata: {
                    ...existingMetaObj,
                    ...(resolvedMime && !existingMetaObj.mime_type ? { mime_type: resolvedMime } : {}),
                    image_unavailable_url: resolvedMediaUrl,
                    image_error_status: permStatus,
                    image_unavailable_at: new Date().toISOString()
                }
            });
        }
        return {
            analysis: null,
            aiText: formatImageAnalysisForAi('', { caption: effectiveCaption, speakerRole }),
            reusedExisting: false,
            ...(permStatus ? { skippedUnavailable: true, permanentHttpStatus: permStatus } : {})
        };
    }

    const mergedMetadata = {
        ...existingMetaObj,
        ...(resolvedMime && !existingMetaObj.mime_type ? { mime_type: resolvedMime } : {}),
        image_analysis: result.analysis,
        image_analysis_model: result.modelUsed || DEFAULT_PRIMARY_VISION_MODEL,
        image_analyzed_at: new Date().toISOString()
    };

    await persistImageAnalysisMetadata({
        supabase,
        realtime,
        tenantId,
        conversationId,
        messageId,
        whatsappMessageId,
        instanceId,
        mergedMetadata
    });

    return {
        analysis: result.analysis,
        modelUsed: result.modelUsed,
        mediaMetadata: mergedMetadata,
        base64Image: result.base64Image,
        mimeType: result.mimeType,
        aiText: formatImageAnalysisForAi(result.analysis, { caption: effectiveCaption, speakerRole }),
        reusedExisting: false
    };
}
