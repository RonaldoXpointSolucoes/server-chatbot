/**
 * Classifica itens do outbox (wa_outgoing_messages) para evitar falso auto-pause da IA
 * em disparos de automação/API externa e garantir compatibilidade de tipos de mídia.
 */
export function classifyOutboxMessage(msg = {}) {
    const priority = Number(msg?.priority ?? 1);
    const options = msg?.options && typeof msg.options === 'object' ? msg.options : {};
    const isBot = Boolean(options.isBot === true || options.senderType === 'bot');
    const isAutomation = isBot || Boolean(
        options.isAutomation === true ||
        options.senderType === 'automation' ||
        priority >= 5
    );
    const isOperator = !isAutomation;
    const shouldApplyAntiBanDelay = priority >= 5 && options.skipDelay !== true;
    const shouldPauseAi = isOperator;
    const senderType = isBot ? 'bot' : (isAutomation ? 'automation' : 'human');

    return {
        priority,
        options,
        isBot,
        isAutomation,
        isOperator,
        shouldApplyAntiBanDelay,
        shouldPauseAi,
        senderType
    };
}

const SUPPORTED_MEDIA_MESSAGE_TYPES = new Set(['media', 'image', 'video', 'audio', 'document']);

/**
 * Normaliza a especificação de mídia aceita pelo QueueProcessor tanto para registros
 * padrão (`message_type: 'media'`) quanto legados (`image`, `video`, `audio`, `document`).
 */
export function resolveOutboxMediaSpec(msg = {}) {
    const rawType = String(msg?.message_type || 'text').toLowerCase();
    const isMedia = Boolean(msg?.media_url) && SUPPORTED_MEDIA_MESSAGE_TYPES.has(rawType);
    const explicitMessageType = msg?.options?.messageType || (rawType !== 'media' && SUPPORTED_MEDIA_MESSAGE_TYPES.has(rawType) ? rawType : null);
    return {
        isMedia,
        explicitMessageType
    };
}

/**
 * Converte um registro de `scheduled_messages` no payload canônico da tabela `wa_outgoing_messages`.
 */
export function buildOutboxRowFromScheduled(claimed = {}, targetInstanceId, nowIso = new Date().toISOString()) {
    const hasMedia = Boolean(claimed?.media_url);
    const normalizedMediaType = claimed?.media_type ? String(claimed.media_type).trim().toLowerCase() : null;
    const rawPhoneDigits = String(claimed?.contact_phone || '').replace(/\D/g, '');
    const chatJid = claimed?.chat_jid || (rawPhoneDigits ? `${rawPhoneDigits}@s.whatsapp.net` : null);

    return {
        tenant_id: claimed?.tenant_id,
        instance_id: targetInstanceId,
        chat_jid: chatJid,
        message_type: hasMedia ? 'media' : 'text',
        body: claimed?.message_text ?? '',
        media_url: claimed?.media_url || null,
        response_type: 'STANDARD',
        options: {
            ...(claimed?.id ? { scheduledMessageId: claimed.id } : {}),
            ...(hasMedia && normalizedMediaType ? { messageType: normalizedMediaType } : {}),
            ...(hasMedia && claimed?.media_name ? { fileName: claimed.media_name } : {})
        },
        status: 'pending',
        priority: 5,
        attempts: 0,
        scheduled_at: nowIso,
        created_at: nowIso
    };
}
