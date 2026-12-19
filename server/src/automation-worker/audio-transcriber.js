import { GoogleGenerativeAI } from '@google/generative-ai';
import { resolveServerOrTenantGeminiKey } from '../utils/geminiVault.js';
import { formatImageAnalysisForAi, isImagePlaceholderText } from './image-analyzer.js';

export const EMPTY_AUDIO_PLACEHOLDER = '[Áudio sem fala detectável]';

export const DEFAULT_TRANSCRIPTION_MODEL_CANDIDATES = [
    'gemini-3.8-flash',
    'gemini-3.5-flash-lite',
    'gemini-2.5-flash',
    'gemini-2.5-flash-lite',
    'gemini-2.0-flash'
];

const DEFAULT_TRANSCRIPTION_PROMPT =
    'Você é um sistema especializado em transcrição de áudios em Português. ' +
    'Transcreva exatamente o que foi dito neste áudio com pontuação natural, ' +
    'corrigindo eventuais ruídos de fala para que o texto fique limpo e legível. ' +
    'Formate com quebras de linha e espaçamento organizado entre parágrafos. ' +
    'Retorne APENAS o texto transcrito formatado, sem introduções ou comentários. ' +
    `Se o áudio não tiver fala compreensível, retorne apenas: ${EMPTY_AUDIO_PLACEHOLDER}`;

const MAX_TRANSCRIPTION_AUDIO_BYTES = 12 * 1024 * 1024;
const AUDIO_FETCH_TIMEOUT_MS = 15000;
const GEMINI_TRANSCRIPTION_TIMEOUT_MS = 28000;
const MODEL_NOT_FOUND_COOLDOWN_MS = 12 * 60 * 60 * 1000;
const MODEL_DEGRADED_COOLDOWN_MS = 45 * 1000;
const TRANSCRIPTION_WARN_THROTTLE_MS = 30 * 1000;
const PERMANENT_MEDIA_HTTP_STATUSES = new Set([400, 404, 410]);
const MAX_UNAVAILABLE_URL_CACHE = 2000;
const permanentlyUnavailableMediaUrls = new Map();
const pendingPermanentStatusByUrl = new Map();
const modelNotFoundCooldownUntil = new Map();
const modelDegradedCooldownUntil = new Map();
const inFlightAudioTranscriptions = new Map();
let lastTranscriptionOutageWarnAt = 0;
let suppressedOutageWarnCount = 0;

export function resetAudioTranscriberModelState() {
    modelNotFoundCooldownUntil.clear();
    modelDegradedCooldownUntil.clear();
    inFlightAudioTranscriptions.clear();
    lastTranscriptionOutageWarnAt = 0;
    suppressedOutageWarnCount = 0;
}

function resolveOrderedTranscriptionModels(candidates = DEFAULT_TRANSCRIPTION_MODEL_CANDIDATES) {
    const now = Date.now();
    const available = candidates.filter((m) => (modelNotFoundCooldownUntil.get(m) || 0) <= now);
    const pool = available.length > 0 ? available : [...candidates];
    const healthy = [];
    const degraded = [];
    for (const modelName of pool) {
        if ((modelDegradedCooldownUntil.get(modelName) || 0) > now) {
            degraded.push(modelName);
        } else {
            healthy.push(modelName);
        }
    }
    return [...healthy, ...degraded];
}

function markMediaUrlPermanentlyUnavailable(url, status) {
    if (!url) return;
    if (permanentlyUnavailableMediaUrls.size >= MAX_UNAVAILABLE_URL_CACHE) {
        const oldestKey = permanentlyUnavailableMediaUrls.keys().next().value;
        if (oldestKey) permanentlyUnavailableMediaUrls.delete(oldestKey);
    }
    permanentlyUnavailableMediaUrls.set(url, { status, at: Date.now() });
}

function recordPendingPermanentStatus(url, status) {
    if (!url) return;
    if (pendingPermanentStatusByUrl.size >= 500) {
        const oldestKey = pendingPermanentStatusByUrl.keys().next().value;
        if (oldestKey) pendingPermanentStatusByUrl.delete(oldestKey);
    }
    pendingPermanentStatusByUrl.set(url, status);
}

/**
 * Normaliza o MIME type de um áudio para um formato aceito pela Gemini InlineData API.
 */
export function resolveAudioMimeType(mimeType = '', mediaUrl = '') {
    const baseMime = String(mimeType || '').split(';')[0].trim().toLowerCase();
    if (baseMime.startsWith('audio/')) {
        if (baseMime === 'audio/opus') return 'audio/ogg';
        return baseMime;
    }

    const lowerUrl = String(mediaUrl || '').toLowerCase();
    if (lowerUrl.includes('.webm')) return 'audio/webm';
    if (lowerUrl.includes('.mp3') || lowerUrl.includes('.mpeg')) return 'audio/mp3';
    if (lowerUrl.includes('.m4a') || lowerUrl.includes('.mp4') || lowerUrl.includes('.aac')) return 'audio/mp4';
    if (lowerUrl.includes('.wav')) return 'audio/wav';
    return 'audio/ogg';
}

export function resolveSpeakerRoleFromMessageRow(msgRow = {}) {
    const senderType = String(msgRow?.sender_type || '').toLowerCase().trim();
    if (senderType === 'bot') return 'bot';
    if (senderType === 'human' || senderType === 'agent' || senderType === 'attendant') return 'human';
    if (msgRow?.direction === 'outbound' && senderType !== 'automation' && senderType !== 'system') {
        return 'human';
    }
    return 'client';
}

/**
 * Formata uma transcrição de áudio de forma inequívoca para o raciocínio e memória da IA.
 */
export function formatAudioTranscriptForAi(transcription, speakerRole = 'client') {
    const clean = String(transcription || '').trim();
    const role = String(speakerRole || 'client').toLowerCase().trim();
    const isHuman = role === 'human' || role === 'agent' || role === 'attendant';
    const isBot = role === 'bot' || role === 'ia';

    if (!clean) return '🎵 Áudio';
    if (clean === EMPTY_AUDIO_PLACEHOLDER) {
        if (isHuman) return '[Áudio do atendente sem fala detectável]';
        if (isBot) return '[Áudio da IA sem fala detectável]';
        return '[Áudio do cliente sem fala detectável]';
    }
    if (isHuman) return `[Áudio do atendente transcrito]: "${clean}"`;
    if (isBot) return `[Áudio enviado por Luna transcrito]: "${clean}"`;
    return `[Áudio do cliente transcrito]: "${clean}"`;
}

export const QUOTED_REPLY_PREFIX = '[Respondendo à mensagem:';
const MAX_QUOTED_TEXT_CHARS = 600;
const MESSAGE_WRAPPER_KEYS = [
    'ephemeralMessage',
    'viewOnceMessage',
    'viewOnceMessageV2',
    'viewOnceMessageV2Extension',
    'documentWithCaptionMessage',
    'editedMessage'
];

function unwrapProtoMessage(message) {
    let current = message;
    for (let depth = 0; depth < 4 && current && typeof current === 'object'; depth++) {
        const wrapperKey = MESSAGE_WRAPPER_KEYS.find((k) => current[k]?.message && typeof current[k].message === 'object');
        if (!wrapperKey) break;
        current = current[wrapperKey].message;
    }
    return current && typeof current === 'object' ? current : null;
}

/**
 * Extrai o texto legível de uma mensagem citada (`contextInfo.quotedMessage`) do WhatsApp.
 */
export function extractTextFromQuotedProto(quotedMessage) {
    const q = unwrapProtoMessage(quotedMessage);
    if (!q) return '';
    const candidates = [
        q.conversation,
        q.extendedTextMessage?.text,
        q.imageMessage?.caption ? `[Imagem] ${q.imageMessage.caption}` : (q.imageMessage ? '[Imagem]' : ''),
        q.videoMessage?.caption ? `[Vídeo] ${q.videoMessage.caption}` : (q.videoMessage ? '[Vídeo]' : ''),
        q.documentMessage ? `[Documento] ${q.documentMessage.caption || q.documentMessage.fileName || ''}`.trim() : '',
        q.audioMessage ? '🎵 Áudio' : '',
        q.stickerMessage ? '[Figurinha]' : '',
        q.buttonsMessage?.contentText,
        q.listMessage?.description || q.listMessage?.title,
        q.templateMessage?.hydratedTemplate?.hydratedContentText,
        q.interactiveMessage?.body?.text,
        q.pollCreationMessage?.name || q.pollCreationMessageV3?.name,
        q.locationMessage ? '[Localização]' : ''
    ];
    const found = candidates.find((c) => typeof c === 'string' && c.trim() !== '');
    if (!found) return '';
    const clean = found.replace(/\s+/g, ' ').trim();
    return clean.length > MAX_QUOTED_TEXT_CHARS ? `${clean.slice(0, MAX_QUOTED_TEXT_CHARS)}…` : clean;
}

/**
 * Localiza `contextInfo.quotedMessage` em qualquer tipo de mensagem Baileys (texto estendido, imagem, áudio, documento...)
 * aceitando tanto o WAMessage completo (`{ key, message }`) quanto o objeto `message` puro salvo em `raw_payload`.
 */
export function extractQuotedMessageContext(rawPayload) {
    if (!rawPayload || typeof rawPayload !== 'object') return null;
    const message = unwrapProtoMessage(rawPayload.message && typeof rawPayload.message === 'object' ? rawPayload.message : rawPayload);
    if (!message) return null;
    for (const value of Object.values(message)) {
        const ctx = value && typeof value === 'object' ? value.contextInfo : null;
        if (!ctx?.quotedMessage) continue;
        const text = extractTextFromQuotedProto(ctx.quotedMessage);
        if (!text) continue;
        return {
            text,
            stanzaId: ctx.stanzaId || null,
            participant: ctx.participant || null
        };
    }
    return null;
}

/**
 * Formata a resposta citada para a IA: `[Respondendo à mensagem: "..."] Texto do cliente`.
 */
export function formatQuotedReplyForAi(quotedText, ownText = '') {
    const quote = String(quotedText || '').trim();
    const own = String(ownText || '').trim();
    if (!quote) return own;
    if (own.startsWith(QUOTED_REPLY_PREFIX)) return own;
    const header = `${QUOTED_REPLY_PREFIX} "${quote.replace(/"/g, "'")}"]`;
    return own ? `${header} ${own}` : header;
}

/**
 * Resolve o texto efetivo de uma mensagem salva no banco para histórico, roteamento, RAG e memória da IA.
 * Prioriza `transcription` para áudios (com identificação de quem falou) e `media_metadata.image_analysis` para imagens.
 * Quando a mensagem é uma resposta citando outra (quoted reply do WhatsApp), prefixa o trecho citado.
 */
export function resolveMessageTextForAi(msgRow) {
    if (!msgRow || typeof msgRow !== 'object') return '';
    const baseText = resolveMessageBodyTextForAi(msgRow);
    const quoted = extractQuotedMessageContext(msgRow.raw_payload);
    if (!quoted?.text) return baseText;
    return formatQuotedReplyForAi(quoted.text, baseText);
}

function resolveMessageBodyTextForAi(msgRow) {
    const speakerRole = resolveSpeakerRoleFromMessageRow(msgRow);
    const transcription = String(msgRow.transcription || '').trim();
    const rawText = String(msgRow.text_content || '').trim();
    const isAudioRow = msgRow.message_type === 'audio' || rawText === '🎵 Áudio' || rawText === '🎧 Áudio';

    if (transcription) {
        const formatted = formatAudioTranscriptForAi(transcription, speakerRole);
        if (rawText && !isAudioRow && rawText !== transcription) {
            return `${rawText}\n${formatted}`;
        }
        return formatted;
    }

    const imageAnalysis = String(msgRow.media_metadata?.image_analysis || msgRow.raw_payload?.image_analysis || '').trim();
    const isImageRow = msgRow.message_type === 'image' || isImagePlaceholderText(rawText);
    if (imageAnalysis) {
        return formatImageAnalysisForAi(imageAnalysis, {
            caption: isImageRow && isImagePlaceholderText(rawText) ? '' : rawText,
            speakerRole
        });
    }

    const documentAnalysis = String(msgRow.media_metadata?.document_analysis || msgRow.raw_payload?.document_analysis || '').trim();
    const docFileName = String(msgRow.media_metadata?.file_name || msgRow.raw_payload?.file_name || '').trim();
    const isDocRow = msgRow.message_type === 'document' || /^(?:📄|📎|🗂️)?\s*(?:documento|arquivo|pdf)$/i.test(rawText);
    if (documentAnalysis) {
        const speakerLabel = speakerRole === 'human'
            ? 'pelo Atendente Humano'
            : speakerRole === 'bot'
            ? 'por Luna IA'
            : 'pelo Cliente';
        const fileTag = docFileName ? ` "${docFileName}"` : '';
        const header = `[Documento${fileTag} enviado ${speakerLabel} — Análise de Conteúdo]: ${documentAnalysis}`;
        const hasUsefulCaption = rawText && !(isDocRow && (/^(?:📄|📎|🗂️)?\s*(?:documento|arquivo|pdf)$/i.test(rawText) || (docFileName && rawText.toLowerCase() === docFileName.toLowerCase())));
        return hasUsefulCaption ? `[Legenda do documento]: "${rawText}"\n${header}` : header;
    }

    return rawText;
}

export function isAudioMessageNeedingTranscription({ messageType, textMessage, transcription }) {
    if (String(transcription || '').trim()) return false;
    if (messageType === 'audio') return true;
    const trimmed = String(textMessage || '').trim();
    return trimmed === '🎵 Áudio' || trimmed === '🎧 Áudio';
}

async function loadAudioBase64({ audioBuffer = null, mediaUrl = '', fetchFn = fetch }) {
    if (Buffer.isBuffer(audioBuffer) && audioBuffer.length > 0) {
        if (audioBuffer.length > MAX_TRANSCRIPTION_AUDIO_BYTES) {
            throw new Error(`AUDIO_TOO_LARGE:${audioBuffer.length}`);
        }
        return audioBuffer.toString('base64');
    }

    if (!mediaUrl) return null;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), AUDIO_FETCH_TIMEOUT_MS);
    if (fetchFn === fetch && mediaUrl && permanentlyUnavailableMediaUrls.has(mediaUrl)) {
        const cached = permanentlyUnavailableMediaUrls.get(mediaUrl);
        const cachedErr = new Error(`HTTP ${cached?.status || 400} mídia de áudio indisponível permanentemente (cache)`);
        cachedErr.isPermanentMediaUnavailable = true;
        cachedErr.httpStatus = cached?.status || 400;
        throw cachedErr;
    }
    try {
        const response = await fetchFn(mediaUrl, { signal: controller.signal });
        if (!response.ok) {
            const err = new Error(`HTTP ${response.status} ao baixar áudio para transcrição`);
            if (PERMANENT_MEDIA_HTTP_STATUSES.has(response.status)) {
                err.isPermanentMediaUnavailable = true;
                err.httpStatus = response.status;
                if (fetchFn === fetch && mediaUrl) {
                    markMediaUrlPermanentlyUnavailable(mediaUrl, response.status);
                }
            }
            throw err;
        }
        const arrayBuf = await response.arrayBuffer();
        if (arrayBuf.byteLength > MAX_TRANSCRIPTION_AUDIO_BYTES) {
            throw new Error(`AUDIO_TOO_LARGE:${arrayBuf.byteLength}`);
        }
        return Buffer.from(arrayBuf).toString('base64');
    } finally {
        clearTimeout(timer);
    }
}

/**
 * Executa a transcrição de áudio via Gemini com cadeia multi-modelo resiliente (flash + flash-lite),
 * AbortSignal real para evitar conexões HTTP órfãs e cooldown dinâmico em modelos com 404/503/timeout.
 */
export async function transcribeAudioWithGemini({
    geminiKey,
    audioBuffer = null,
    mediaUrl = '',
    mimeType = '',
    fetchFn = fetch,
    generateContentFn = null,
    genAiFactory = null,
    modelCandidates = DEFAULT_TRANSCRIPTION_MODEL_CANDIDATES,
    timeoutMs = GEMINI_TRANSCRIPTION_TIMEOUT_MS,
    retryDelayMs = 350,
    logger = console
}) {
    if (!geminiKey && !generateContentFn && !genAiFactory) return null;
    if (!audioBuffer && !mediaUrl) return null;

    try {
        const base64Audio = await loadAudioBase64({ audioBuffer, mediaUrl, fetchFn });
        if (!base64Audio) return null;

        const resolvedMime = resolveAudioMimeType(mimeType, mediaUrl);
        const contents = [
            { text: DEFAULT_TRANSCRIPTION_PROMPT },
            { inlineData: { mimeType: resolvedMime, data: base64Audio } }
        ];

        let rawText = '';
        if (typeof generateContentFn === 'function') {
            const res = await generateContentFn({ contents, mimeType: resolvedMime, base64Audio });
            rawText = typeof res === 'string' ? res : (res?.response?.text?.() || res?.text || '');
        } else {
            const genAI = typeof genAiFactory === 'function'
                ? genAiFactory(geminiKey)
                : new GoogleGenerativeAI(geminiKey);
            const orderedCandidates = resolveOrderedTranscriptionModels(modelCandidates);
            let lastErr = null;

            for (const modelName of orderedCandidates) {
                const maxAttemptsForModel = 1;
                for (let attempt = 1; attempt <= maxAttemptsForModel; attempt++) {
                    const abortController = new AbortController();
                    let timeoutHandle;
                    let didTimeout = false;
                    try {
                        const model = genAI.getGenerativeModel({ model: modelName });
                        const result = await Promise.race([
                            model.generateContent(contents, { signal: abortController.signal }),
                            new Promise((_, reject) => {
                                timeoutHandle = setTimeout(() => {
                                    didTimeout = true;
                                    try { abortController.abort(); } catch (_) {}
                                    reject(new Error('GEMINI_TRANSCRIPTION_TIMEOUT'));
                                }, timeoutMs);
                            })
                        ]);
                        rawText = result?.response?.text?.() || '';
                        if (String(rawText || '').trim()) {
                            modelDegradedCooldownUntil.delete(modelName);
                            break;
                        }
                    } catch (err) {
                        const normalizedErr = (didTimeout || err?.name === 'AbortError' || /AbortError|aborted/i.test(String(err?.message || '')))
                            ? new Error('GEMINI_TRANSCRIPTION_TIMEOUT')
                            : err;
                        lastErr = normalizedErr;
                        const msg = String(normalizedErr?.message || normalizedErr || '');

                        if (/401|403|API_KEY_INVALID|PERMISSION_DENIED|UNAUTHENTICATED/i.test(msg)) {
                            throw normalizedErr;
                        }
                        if (/404|NOT_FOUND|is not found/i.test(msg)) {
                            modelNotFoundCooldownUntil.set(modelName, Date.now() + MODEL_NOT_FOUND_COOLDOWN_MS);
                            break;
                        }
                        if (/503|429|500|502|504|UNAVAILABLE|high demand|RESOURCE_EXHAUSTED|GEMINI_TRANSCRIPTION_TIMEOUT|fetch failed|ETIMEDOUT|ECONNRESET/i.test(msg)) {
                            modelDegradedCooldownUntil.set(modelName, Date.now() + MODEL_DEGRADED_COOLDOWN_MS);
                            if (attempt < maxAttemptsForModel && retryDelayMs > 0) {
                                await new Promise((r) => setTimeout(r, retryDelayMs));
                                continue;
                            }
                        }
                    } finally {
                        clearTimeout(timeoutHandle);
                    }
                }
                if (String(rawText || '').trim()) break;
            }
            if (!rawText && lastErr) throw lastErr;
        }

        const clean = String(rawText || '').trim();
        return clean || null;
    } catch (err) {
        if (err?.isPermanentMediaUnavailable) {
            if (mediaUrl) {
                recordPendingPermanentStatus(mediaUrl, err.httpStatus || 400);
            }
            logger?.info?.(`[AudioTranscriber] Áudio indisponível (${err.httpStatus || 400}) ignorado para evitar retentativas em mídia expirada (${mediaUrl || 'mediaUrl'}).`);
            return null;
        }
        const errText = err?.message || String(err);
        const isTransientApiOutage = /503|429|UNAVAILABLE|high demand|GEMINI_TRANSCRIPTION_TIMEOUT/i.test(errText);
        const now = Date.now();
        if (!isTransientApiOutage || (now - lastTranscriptionOutageWarnAt >= TRANSCRIPTION_WARN_THROTTLE_MS)) {
            const extra = suppressedOutageWarnCount > 0 ? ` (+${suppressedOutageWarnCount} falhas transitórias suprimidas nos últimos 30s)` : '';
            suppressedOutageWarnCount = 0;
            if (isTransientApiOutage) lastTranscriptionOutageWarnAt = now;
            logger?.warn?.(`[AudioTranscriber] Falha ao transcrever áudio (${mediaUrl ? 'mediaUrl' : 'buffer'}): ${errText}${extra}`);
        } else {
            suppressedOutageWarnCount++;
        }
        return null;
    }
}

async function fetchExistingTranscription({ supabase, messageId, whatsappMessageId, instanceId }) {
    if (!supabase || (!messageId && !whatsappMessageId)) return null;
    try {
        let query = supabase.from('messages').select('id, transcription, media_url, media_metadata');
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

async function persistAudioTranscription({ supabase, realtime, tenantId, conversationId, messageId, whatsappMessageId, instanceId, transcription }) {
    if (!supabase || !transcription) return null;
    if (!messageId && !whatsappMessageId) return null;

    let query = supabase.from('messages').update({ transcription });
    if (messageId) {
        query = query.eq('id', messageId);
    } else {
        query = query.eq('whatsapp_message_id', whatsappMessageId);
        if (instanceId) query = query.eq('instance_id', instanceId);
    }

    const { data: updatedMsg, error } = await query.select('*').maybeSingle();
    if (error) {
        console.warn(`[AudioTranscriber] Erro ao persistir transcrição em messages: ${error.message}`);
        return null;
    }

    if (updatedMsg && realtime?.publishInboxEvent && tenantId) {
        realtime.publishInboxEvent(tenantId, 'message.update', {
            id: updatedMsg.id,
            whatsapp_message_id: updatedMsg.whatsapp_message_id,
            conversation_id: updatedMsg.conversation_id || conversationId || null,
            transcription: updatedMsg.transcription,
            message: updatedMsg
        }).catch(() => {});
    }

    return updatedMsg;
}

/**
 * Transcreve automaticamente qualquer áudio do chat (recebido do cliente ou enviado pelo atendente humano),
 * persiste no campo `messages.transcription` e notifica o inbox em tempo real.
 */
export async function transcribeAndPersistAudioMessage({
    supabase = null,
    realtime = null,
    tenantId,
    instanceId = null,
    conversationId = null,
    messageId = null,
    whatsappMessageId = null,
    mediaUrl = '',
    audioBuffer = null,
    mimeType = '',
    messageType = 'audio',
    textMessage = '',
    transcription = '',
    speakerRole = 'client',
    fetchFn = fetch,
    generateContentFn = null,
    resolveKeyFn = resolveServerOrTenantGeminiKey,
    logger = console
}) {
    if (!isAudioMessageNeedingTranscription({ messageType, textMessage, transcription })) {
        const cleanExisting = String(transcription || '').trim();
        return {
            transcription: cleanExisting || null,
            aiText: cleanExisting ? formatAudioTranscriptForAi(cleanExisting, speakerRole) : String(textMessage || ''),
            reusedExisting: true
        };
    }

    let resolvedMediaUrl = mediaUrl;
    let resolvedMime = mimeType;
    let existingMediaMetadata = null;

    if (supabase && (messageId || whatsappMessageId)) {
        const existingRow = await fetchExistingTranscription({ supabase, messageId, whatsappMessageId, instanceId });
        if (existingRow?.transcription && String(existingRow.transcription).trim()) {
            const existingText = String(existingRow.transcription).trim();
            return {
                transcription: existingText,
                aiText: formatAudioTranscriptForAi(existingText, speakerRole),
                reusedExisting: true
            };
        }
        if (existingRow?.media_metadata && typeof existingRow.media_metadata === 'object') {
            existingMediaMetadata = existingRow.media_metadata;
        }
        if (!resolvedMediaUrl && existingRow?.media_url) {
            resolvedMediaUrl = existingRow.media_url;
        }
        if (!resolvedMime && existingRow?.media_metadata?.mime_type) {
            resolvedMime = existingRow.media_metadata.mime_type;
        }
        if (
            !audioBuffer &&
            resolvedMediaUrl &&
            existingMediaMetadata?.transcription_unavailable_url === resolvedMediaUrl
        ) {
            return {
                transcription: null,
                aiText: String(textMessage || '🎵 Áudio'),
                reusedExisting: false,
                skippedUnavailable: true
            };
        }
    }

    const dedupTarget = messageId || whatsappMessageId || resolvedMediaUrl || '';
    const inFlightKey = dedupTarget ? `${tenantId || 'global'}:${dedupTarget}` : '';
    if (inFlightKey && inFlightAudioTranscriptions.has(inFlightKey)) {
        return await inFlightAudioTranscriptions.get(inFlightKey);
    }

    const runTranscriptionFlow = async () => {
        const geminiKey = await resolveKeyFn(supabase, tenantId);
        if (!geminiKey && !generateContentFn) {
            logger?.info?.(`[AudioTranscriber] Nenhuma chave Gemini disponível para transcrever áudio do tenant ${tenantId}.`);
            return { transcription: null, aiText: String(textMessage || '🎵 Áudio'), reusedExisting: false };
        }

        const generatedTranscript = await transcribeAudioWithGemini({
            geminiKey,
            audioBuffer,
            mediaUrl: resolvedMediaUrl,
            mimeType: resolvedMime,
            fetchFn,
            generateContentFn,
            logger
        });

        if (!generatedTranscript) {
            const permStatus = resolvedMediaUrl ? pendingPermanentStatusByUrl.get(resolvedMediaUrl) : null;
            if (resolvedMediaUrl) pendingPermanentStatusByUrl.delete(resolvedMediaUrl);
            if (permStatus && supabase && (messageId || whatsappMessageId)) {
                try {
                    const nextMeta = {
                        ...(existingMediaMetadata || {}),
                        ...(resolvedMime && !existingMediaMetadata?.mime_type ? { mime_type: resolvedMime } : {}),
                        transcription_unavailable_url: resolvedMediaUrl,
                        transcription_error_status: permStatus,
                        transcription_unavailable_at: new Date().toISOString()
                    };
                    let updQuery = supabase.from('messages').update({ media_metadata: nextMeta });
                    if (messageId) updQuery = updQuery.eq('id', messageId);
                    else {
                        updQuery = updQuery.eq('whatsapp_message_id', whatsappMessageId);
                        if (instanceId) updQuery = updQuery.eq('instance_id', instanceId);
                    }
                    await updQuery;
                } catch (_) {}
            }
            return {
                transcription: null,
                aiText: String(textMessage || '🎵 Áudio'),
                reusedExisting: false,
                ...(permStatus ? { skippedUnavailable: true, permanentHttpStatus: permStatus } : {})
            };
        }

        await persistAudioTranscription({
            supabase,
            realtime,
            tenantId,
            conversationId,
            messageId,
            whatsappMessageId,
            instanceId,
            transcription: generatedTranscript
        });

        return {
            transcription: generatedTranscript,
            aiText: formatAudioTranscriptForAi(generatedTranscript, speakerRole),
            reusedExisting: false
        };
    };

    if (!inFlightKey) {
        return await runTranscriptionFlow();
    }

    const promise = runTranscriptionFlow().finally(() => {
        if (inFlightAudioTranscriptions.get(inFlightKey) === promise) {
            inFlightAudioTranscriptions.delete(inFlightKey);
        }
    });
    inFlightAudioTranscriptions.set(inFlightKey, promise);
    return await promise;
}
