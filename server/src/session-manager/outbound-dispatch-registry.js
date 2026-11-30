import crypto from 'crypto';
import { generateMessageIDV2 } from '@whiskeysockets/baileys';
import { extractMessageContent } from '../event-processor/helpers.js';
import { classifyOutboxMessage } from './outbox-classifier.js';

export const DEFAULT_DISPATCH_CACHE_TTL_MS = 300_000;

const METADATA_ONLY_KEYS = new Set([
    'senderKeyDistributionMessage',
    'fastRatchetKeySenderKeyDistributionMessage',
    'messageContextInfo',
    'deviceListMetadata',
    'deviceListMetadataVersion'
]);

const SYSTEM_PROTOCOL_KEYS = [
    'keepInChatMessage',
    'encReactionMessage',
    'placeholderMessage',
    'messageHistoryBundle',
    'lidMigrationMappingMessage',
    'bcallMessage',
    'call',
    'requestPhoneNumberMessage',
    'botInvokeMessage'
];

/**
 * Generates a deterministic/valid Baileys WhatsApp message ID prior to socket transmission
 * so cache registration always precedes wire transmission and echo upserts.
 */
export function generateSafeMessageId(sock = null, fallbackUserId = null) {
    const userId = sock?.user?.id || sock?.authState?.creds?.me?.id || sock?.authState?.creds?.me?.jid || fallbackUserId || undefined;
    try {
        if (typeof generateMessageIDV2 === 'function') {
            return generateMessageIDV2(userId);
        }
    } catch {}
    return `3EB0${crypto.randomBytes(9).toString('hex').toUpperCase()}`;
}

/**
 * Normalizes outbound sender classification (bot vs automation vs human) from send options and payload.
 */
export function resolveOutboundClassification({ options = {}, content = {} } = {}) {
    const opts = options && typeof options === 'object' ? options : {};
    const body = content && typeof content === 'object' ? content : {};

    const isBot = Boolean(
        opts.isBot ||
        opts.senderType === 'bot' ||
        body.isBot
    );

    const isPinOrControl = Boolean(
        body.pin ||
        opts.isControl ||
        opts.control
    );

    const isAutomation = !isBot && Boolean(
        opts.isAutomation ||
        opts.senderType === 'automation' ||
        body.isAutomation ||
        isPinOrControl
    );

    const isHuman = !isBot && !isAutomation && Boolean(
        opts.isHuman ||
        opts.senderType === 'human' ||
        body.isHuman
    );

    const senderType = isBot
        ? 'bot'
        : (isAutomation ? 'automation' : (isHuman ? 'human' : null));

    return {
        isBot,
        isAutomation,
        isHuman,
        isPinOrControl,
        senderType,
        botName: opts.botName || body.botName || 'Luna IA',
        botId: opts.botId || body.botId || null,
        operatorName: opts.operatorName || null,
        operatorId: opts.operatorId || null
    };
}

function setExpiringMapEntry(map, key, value, ttlMs) {
    map.set(key, value);
    const timer = setTimeout(() => {
        if (map.get(key) === value) {
            map.delete(key);
        }
    }, ttlMs);
    timer?.unref?.();
}

/**
 * Registers an outbound messageId in EventProcessor caches with identity-safe expiration.
 */
export function registerDispatchCacheEntry({
    instanceId,
    whatsappMessageId,
    classification,
    EventProcessor,
    ttlMs = DEFAULT_DISPATCH_CACHE_TTL_MS
} = {}) {
    if (!instanceId || !whatsappMessageId || !EventProcessor || !classification) {
        return false;
    }

    const cacheKey = `${instanceId}_${whatsappMessageId}`;
    const opts = classification.options && typeof classification.options === 'object' ? classification.options : {};

    if (classification.isBot) {
        if (!EventProcessor.botMessagesCache) EventProcessor.botMessagesCache = new Map();
        const botMeta = {
            bot_name: classification.botName || opts.botName || 'Luna IA',
            bot_id: classification.botId ?? opts.botId ?? null
        };
        setExpiringMapEntry(EventProcessor.botMessagesCache, cacheKey, botMeta, ttlMs);
        return true;
    }

    if (classification.isAutomation) {
        if (!EventProcessor.automationMessagesCache) EventProcessor.automationMessagesCache = new Map();
        setExpiringMapEntry(EventProcessor.automationMessagesCache, cacheKey, true, ttlMs);
        return true;
    }

    if (classification.isHuman || classification.isOperator) {
        if (!EventProcessor.humanMessagesCache) EventProcessor.humanMessagesCache = new Map();
        const opName = classification.operatorName || opts.operatorName || null;
        const opId = classification.operatorId ?? opts.operatorId ?? null;
        const humanMeta = opName
            ? { operator_name: opName, operator_id: opId }
            : true;
        setExpiringMapEntry(EventProcessor.humanMessagesCache, cacheKey, humanMeta, ttlMs);
        return true;
    }

    return false;
}

/**
 * Pre-generates a messageId (when missing) and synchronizes EventProcessor dispatch caches BEFORE
 * sending on the Baileys socket, eliminating echo/append race conditions.
 */
export function preRegisterOutboundMessage({
    sock = null,
    instanceId,
    options = {},
    content = {},
    EventProcessor = null,
    classification: explicitClassification = null,
    ttlMs = DEFAULT_DISPATCH_CACHE_TTL_MS
} = {}) {
    const safeOptions = options && typeof options === 'object' ? { ...options } : {};
    const classification = explicitClassification || resolveOutboundClassification({ options: safeOptions, content });
    const messageId = safeOptions.messageId || generateSafeMessageId(sock);
    safeOptions.messageId = messageId;

    if (EventProcessor && instanceId && messageId) {
        registerDispatchCacheEntry({
            instanceId,
            whatsappMessageId: messageId,
            classification,
            EventProcessor,
            ttlMs
        });
    }

    return {
        options: safeOptions,
        messageId,
        classification
    };
}

/**
 * Ensures post-send Baileys result carries attribution metadata and refreshes cache under result.key.id.
 */
export function registerPostSendResult({
    instanceId,
    result,
    options = {},
    content = {},
    EventProcessor = null,
    classification: explicitClassification = null,
    ttlMs = DEFAULT_DISPATCH_CACHE_TTL_MS
} = {}) {
    if (!result?.key?.id) return null;
    const classification = explicitClassification || resolveOutboundClassification({ options, content });

    if (classification.isBot) {
        result.bot_name = classification.botName || 'Luna IA';
        if (classification.botId) result.bot_id = classification.botId;
    } else if (classification.isHuman && classification.operatorName) {
        result.operator_name = classification.operatorName;
        if (classification.operatorId) result.operator_id = classification.operatorId;
    }

    if (EventProcessor && instanceId) {
        registerDispatchCacheEntry({
            instanceId,
            whatsappMessageId: result.key.id,
            classification,
            EventProcessor,
            ttlMs
        });
    }

    return classification;
}

/**
 * Identifies non-chat WhatsApp frames (pins, protocol syncs, poll updates, key distribution packets)
 * so they never trigger human operator auto-pause when arriving with fromMe=true.
 */
export function classifyNonHumanOutboundPacket(msg, preExtractedContent = null) {
    if (!msg || !msg.message || typeof msg.message !== 'object') {
        return {
            skipHumanPause: true,
            shouldSkipQueue: true,
            controlKind: 'empty_message'
        };
    }

    const raw = msg.message;
    const content = preExtractedContent || extractMessageContent(msg) || raw;

    if (content?.pinInChatMessage || raw?.pinInChatMessage) {
        return {
            skipHumanPause: true,
            shouldSkipQueue: false,
            controlKind: 'pinInChatMessage'
        };
    }

    if (content?.protocolMessage || raw?.protocolMessage) {
        return {
            skipHumanPause: true,
            shouldSkipQueue: false,
            controlKind: 'protocolMessage'
        };
    }

    if (content?.pollUpdateMessage || raw?.pollUpdateMessage) {
        return {
            skipHumanPause: true,
            shouldSkipQueue: false,
            controlKind: 'pollUpdateMessage'
        };
    }

    for (const key of SYSTEM_PROTOCOL_KEYS) {
        if (content?.[key] || raw?.[key]) {
            return {
                skipHumanPause: true,
                shouldSkipQueue: true,
                controlKind: key
            };
        }
    }

    const contentKeys = Object.keys(content || {}).filter(k => content[k] !== undefined && content[k] !== null);
    const meaningfulKeys = contentKeys.filter(k => !METADATA_ONLY_KEYS.has(k));
    if (meaningfulKeys.length === 0) {
        return {
            skipHumanPause: true,
            shouldSkipQueue: true,
            controlKind: 'metadata_only_packet'
        };
    }

    return {
        skipHumanPause: false,
        shouldSkipQueue: false,
        controlKind: null
    };
}

/**
 * Multi-worker / restart safety net: when an outbound cache miss occurs on a live fromMe event,
 * checks persisted messages / outbox metadata before classifying it as a human operator intervention.
 */
export async function resolveAutomatedSenderFromDb({ supabase, instanceId, messageId } = {}) {
    const emptyResult = { senderType: null, botName: null, botId: null };
    if (!supabase || !instanceId || !messageId) return emptyResult;

    try {
        const { data: msgRow } = await supabase
            .from('messages')
            .select('sender_type, raw_payload')
            .eq('instance_id', instanceId)
            .eq('whatsapp_message_id', messageId)
            .maybeSingle();

        if (msgRow?.sender_type === 'bot') {
            return {
                senderType: 'bot',
                botName: msgRow.raw_payload?.bot_name || null,
                botId: msgRow.raw_payload?.bot_id || null
            };
        }
        if (msgRow?.sender_type === 'automation') {
            return { senderType: 'automation', botName: null, botId: null };
        }
        if (msgRow?.sender_type === 'human') {
            return { senderType: 'human', botName: null, botId: null };
        }
    } catch {}

    try {
        const { data: outRow } = await supabase
            .from('wa_outgoing_messages')
            .select('priority, options')
            .eq('instance_id', instanceId)
            .contains('options', { messageId })
            .limit(1)
            .maybeSingle();

        if (outRow) {
            const cls = classifyOutboxMessage(outRow);
            if (cls.isBot) {
                return {
                    senderType: 'bot',
                    botName: cls.options?.botName || null,
                    botId: cls.options?.botId || null
                };
            }
            if (cls.isAutomation) {
                return { senderType: 'automation', botName: null, botId: null };
            }
        }
    } catch {}

    return emptyResult;
}
