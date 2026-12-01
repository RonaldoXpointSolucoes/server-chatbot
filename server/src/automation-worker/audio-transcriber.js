import { GoogleGenerativeAI } from '@google/generative-ai';
import { resolveServerOrTenantGeminiKey } from '../utils/geminiVault.js';

export const EMPTY_AUDIO_PLACEHOLDER = '[Áudio sem fala detectável]';

const DEFAULT_TRANSCRIPTION_PROMPT =
    'Você é um sistema especializado em transcrição de áudios em Português. ' +
    'Transcreva exatamente o que foi dito neste áudio com pontuação natural, ' +
    'corrigindo eventuais ruídos de fala para que o texto fique limpo e legível. ' +
    'Formate com quebras de linha e espaçamento organizado entre parágrafos. ' +
    'Retorne APENAS o texto transcrito formatado, sem introduções ou comentários. ' +
    `Se o áudio não tiver fala compreensível, retorne apenas: ${EMPTY_AUDIO_PLACEHOLDER}`;

const MAX_TRANSCRIPTION_AUDIO_BYTES = 12 * 1024 * 1024;
const AUDIO_FETCH_TIMEOUT_MS = 15000;
const GEMINI_TRANSCRIPTION_TIMEOUT_MS = 25000;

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

/**
 * Formata uma transcrição de áudio de forma inequívoca para o raciocínio da IA.
 */
export function formatAudioTranscriptForAi(transcription) {
    const clean = String(transcription || '').trim();
    if (!clean) return '🎵 Áudio';
    if (clean === EMPTY_AUDIO_PLACEHOLDER) {
        return '[Áudio do cliente sem fala detectável]';
    }
    return `[Áudio do cliente transcrito]: "${clean}"`;
}

/**
 * Resolve o texto efetivo de uma mensagem salva no banco para histórico, roteamento e resumo da IA.
 * Prioriza `transcription` quando a mensagem for um áudio transcrito.
 */
export function resolveMessageTextForAi(msgRow) {
    if (!msgRow || typeof msgRow !== 'object') return '';
    const transcription = String(msgRow.transcription || '').trim();
    const rawText = String(msgRow.text_content || '').trim();
    const isAudioRow = msgRow.message_type === 'audio' || rawText === '🎵 Áudio' || rawText === '🎧 Áudio';

    if (transcription) {
        const formatted = formatAudioTranscriptForAi(transcription);
        if (rawText && !isAudioRow && rawText !== transcription) {
            return `${rawText}\n${formatted}`;
        }
        return formatted;
    }

    return rawText;
}

function isAudioMessageNeedingTranscription({ messageType, textMessage, transcription }) {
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
    try {
        const response = await fetchFn(mediaUrl, { signal: controller.signal });
        if (!response.ok) {
            throw new Error(`HTTP ${response.status} ao baixar áudio para transcrição`);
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
 * Executa a transcrição de áudio via Gemini 2.5 Flash usando inlineData (buffer local ou mediaUrl).
 */
export async function transcribeAudioWithGemini({
    geminiKey,
    audioBuffer = null,
    mediaUrl = '',
    mimeType = '',
    fetchFn = fetch,
    generateContentFn = null,
    logger = console
}) {
    if (!geminiKey && !generateContentFn) return null;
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
            const genAI = new GoogleGenerativeAI(geminiKey);
            const model = genAI.getGenerativeModel({ model: 'gemini-2.5-flash' });
            let timeoutHandle;
            try {
                const result = await Promise.race([
                    model.generateContent(contents),
                    new Promise((_, reject) => {
                        timeoutHandle = setTimeout(() => reject(new Error('GEMINI_TRANSCRIPTION_TIMEOUT')), GEMINI_TRANSCRIPTION_TIMEOUT_MS);
                    })
                ]);
                rawText = result?.response?.text?.() || '';
            } finally {
                clearTimeout(timeoutHandle);
            }
        }

        const clean = String(rawText || '').trim();
        return clean || null;
    } catch (err) {
        logger?.warn?.(`[AudioTranscriber] Falha ao transcrever áudio (${mediaUrl ? 'mediaUrl' : 'buffer'}): ${err?.message || err}`);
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
            message: updatedMsg,
            conversation_id: updatedMsg.conversation_id || conversationId || null
        }).catch(() => {});
    }

    return updatedMsg;
}

/**
 * Transcreve automaticamente um áudio recebido (caso ainda não possua transcrição salva),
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
    fetchFn = fetch,
    generateContentFn = null,
    resolveKeyFn = resolveServerOrTenantGeminiKey,
    logger = console
}) {
    if (!isAudioMessageNeedingTranscription({ messageType, textMessage, transcription })) {
        const cleanExisting = String(transcription || '').trim();
        return {
            transcription: cleanExisting || null,
            aiText: cleanExisting ? formatAudioTranscriptForAi(cleanExisting) : String(textMessage || ''),
            reusedExisting: true
        };
    }

    let resolvedMediaUrl = mediaUrl;
    let resolvedMime = mimeType;

    if (supabase && (messageId || whatsappMessageId)) {
        const existingRow = await fetchExistingTranscription({ supabase, messageId, whatsappMessageId, instanceId });
        if (existingRow?.transcription && String(existingRow.transcription).trim()) {
            const existingText = String(existingRow.transcription).trim();
            return {
                transcription: existingText,
                aiText: formatAudioTranscriptForAi(existingText),
                reusedExisting: true
            };
        }
        if (!resolvedMediaUrl && existingRow?.media_url) {
            resolvedMediaUrl = existingRow.media_url;
        }
        if (!resolvedMime && existingRow?.media_metadata?.mime_type) {
            resolvedMime = existingRow.media_metadata.mime_type;
        }
    }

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
        return { transcription: null, aiText: String(textMessage || '🎵 Áudio'), reusedExisting: false };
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
        aiText: formatAudioTranscriptForAi(generatedTranscript),
        reusedExisting: false
    };
}
