import { BoundedMap } from '../utils/boundedCache.js';

const UUID_V4_LIKE_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const DEFAULT_CLIENT_ID_TTL_MS = 10 * 60 * 1000;
export const DEFAULT_UNKEYED_DEDUP_WINDOW_MS = 60 * 1000;
export const DEFAULT_RETRY_DEDUP_WINDOW_MS = 3 * 60 * 1000;

/**
 * Calcula o orçamento máximo de espera do Fast-Path Baileys dentro do `/invoke`,
 * descontando o tempo já gasto em pre-flight (auth, JID resolution, dedup DB) para que o
 * servidor SEMPRE responda antes do timeout HTTP do navegador (25s).
 */
export function resolveFastPathSendBudgetMs({
    elapsedPreFlightMs = 0,
    totalCeilingMs = 14000,
    minBudgetMs = 3500,
    maxBudgetMs = 9500
} = {}) {
    const elapsed = Math.max(0, Number(elapsedPreFlightMs) || 0);
    const remaining = totalCeilingMs - elapsed;
    return Math.max(minBudgetMs, Math.min(maxBudgetMs, remaining));
}

/**
 * Normaliza e valida um identificador determinístico de mensagem do cliente (UUID).
 */
export function normalizeClientMessageId(raw) {
    if (!raw || typeof raw !== 'string') return null;
    const trimmed = raw.trim().toLowerCase();
    return UUID_V4_LIKE_RE.test(trimmed) ? trimmed : null;
}

/**
 * Normaliza destinatários WhatsApp para comparação canônica anti-duplicação,
 * unificando variações brasileiras de 8 e 9 dígitos (ex: 554198058070 vs 5541998058070)
 * e preservando IDs exatos de grupos (@g.us) e newsletters (@newsletter).
 */
export function normalizeDedupRecipient(jidOrPhone) {
    if (!jidOrPhone || typeof jidOrPhone !== 'string') return '';
    const trimmed = jidOrPhone.trim().toLowerCase();
    if (trimmed.endsWith('@g.us') || trimmed.endsWith('@newsletter') || trimmed.endsWith('@broadcast')) {
        return trimmed;
    }
    const bare = trimmed.split('@')[0].split(':')[0].replace(/\D/g, '');
    if (!bare) return trimmed;

    // Telefones móveis brasileiros (+55 + DDD 2 dígitos + 8 ou 9 dígitos móveis)
    if (bare.startsWith('55') && bare.length === 13 && bare[4] === '9') {
        const firstSubscriberDigit = bare[5];
        if (['6', '7', '8', '9'].includes(firstSubscriberDigit)) {
            return `${bare.slice(0, 4)}${bare.slice(5)}`;
        }
    }
    return bare;
}

/**
 * Identifica chamadas REST POST não-idempotentes para tabelas de mensagens/outbox
 * que NÃO possuem cláusula `on_conflict=`. Retentar um POST cego após timeout de leitura
 * duplica linhas no Postgres e causa disparos repetidos no WhatsApp.
 */
export function isNonIdempotentMessageRestInsert(url = '', method = 'GET') {
    const normalizedMethod = String(method || 'GET').toUpperCase();
    if (normalizedMethod !== 'POST') return false;
    const urlStr = typeof url === 'string' ? url : String(url || '');
    const isTargetTable =
        urlStr.includes('/rest/v1/wa_outgoing_messages') ||
        urlStr.includes('/rest/v1/messages');
    if (!isTargetTable) return false;
    return !/[?&]on_conflict=/i.test(urlStr);
}

function buildContentFingerprint({ instanceId, chatJid, messageType, body, mediaUrl }) {
    const inst = String(instanceId || '').trim().toLowerCase();
    const rcpt = normalizeDedupRecipient(chatJid);
    const type = String(messageType || 'text').trim().toLowerCase();
    const normBody = String(body ?? '').trim();
    const normMedia = String(mediaUrl ?? '').trim();
    return `${inst}|${rcpt}|${type}|${normMedia}|${normBody}`;
}

/**
 * Cria um guardião em memória RAM (BoundedMap) para:
 * 1. Coalescer requisições concorrentes com o mesmo `clientMessageId` (single-flight);
 * 2. Bloquear reenvios duplicados por `clientMessageId` (TTL 10min);
 * 3. Suprimir fallbacks sem `clientMessageId` idênticos dentro de 60s quando não houve
 *    mensagem inbound do cliente no intervalo, permitindo cliques humanos distintos (`UUID_A !== UUID_B`).
 */
export function createOutboundDedupGuard({
    nowFn = () => Date.now(),
    clientIdTtlMs = DEFAULT_CLIENT_ID_TTL_MS,
    unkeyedWindowMs = DEFAULT_UNKEYED_DEDUP_WINDOW_MS,
    maxEntries = 5000
} = {}) {
    const inFlightByClientId = new Map();
    const sentByClientId = new BoundedMap(maxEntries);
    const recentFingerprints = new BoundedMap(maxEntries);
    const lastInboundByRecipient = new BoundedMap(maxEntries);
    const sentKeysByInstanceMessageId = new BoundedMap(maxEntries);
    const sentKeysByBareMessageId = new BoundedMap(maxEntries);

    function checkDuplicate({
        instanceId,
        chatJid,
        messageType = 'text',
        body = '',
        mediaUrl = null,
        clientMessageId = null,
        isRetry = false
    } = {}) {
        const now = nowFn();
        const normClientId = normalizeClientMessageId(clientMessageId);

        if (normClientId) {
            const byId = sentByClientId.get(normClientId);
            if (byId && (now - byId.sentAt) <= clientIdTtlMs) {
                return {
                    duplicate: true,
                    reason: 'duplicate_client_message_id_ram',
                    whatsappMessageId: byId.whatsappMessageId || null,
                    result: byId.result || null
                };
            }
        }

        const normBody = String(body ?? '').trim();
        const normMedia = String(mediaUrl ?? '').trim();
        if (!instanceId || !chatJid || (!normBody && !normMedia)) {
            return { duplicate: false, reason: null, whatsappMessageId: null, result: null };
        }

        const effectiveWindowMs = isRetry
            ? Math.max(unkeyedWindowMs, DEFAULT_RETRY_DEDUP_WINDOW_MS)
            : unkeyedWindowMs;
        const fpKey = buildContentFingerprint({ instanceId, chatJid, messageType, body: normBody, mediaUrl: normMedia });
        const prev = recentFingerprints.get(fpKey);
        if (!prev || (now - prev.sentAt) > effectiveWindowMs) {
            return { duplicate: false, reason: null, whatsappMessageId: null, result: null };
        }

        // Se o cliente respondeu após o envio anterior, zera bloqueio por conteúdo
        const rcptKey = `${String(instanceId).trim().toLowerCase()}|${normalizeDedupRecipient(chatJid)}`;
        const lastInboundAt = lastInboundByRecipient.get(rcptKey) || 0;
        if (lastInboundAt >= prev.sentAt) {
            return { duplicate: false, reason: null, whatsappMessageId: null, result: null };
        }

        // Se AMBOS possuem clientMessageId explícitos e DIFERENTES (e NÃO é retry pós-erro/timeout), são 2 cliques humanos distintos -> permitido
        if (!isRetry && normClientId && prev.clientMessageId && normClientId !== prev.clientMessageId) {
            return { duplicate: false, reason: null, whatsappMessageId: null, result: null };
        }

        return {
            duplicate: true,
            reason: isRetry ? 'duplicate_explicit_retry_ram' : 'duplicate_fingerprint_window_ram',
            whatsappMessageId: prev.whatsappMessageId || null,
            result: prev.result || null
        };
    }

    function markSent({
        instanceId,
        chatJid,
        messageType = 'text',
        body = '',
        mediaUrl = null,
        clientMessageId = null,
        whatsappMessageId = null,
        result = null
    } = {}) {
        const now = nowFn();
        const normClientId = normalizeClientMessageId(clientMessageId);
        const normInstance = instanceId ? String(instanceId).trim().toLowerCase() : '';
        const resolvedWaIdRaw = whatsappMessageId || result?.key?.id || result?.messageId || null;
        const resolvedWaMsgId = resolvedWaIdRaw ? String(resolvedWaIdRaw).trim() : null;
        const normBody = String(body ?? '').trim();
        const normMedia = String(mediaUrl ?? '').trim();
        const fpKey = (instanceId && chatJid && (normBody || normMedia))
            ? buildContentFingerprint({ instanceId, chatJid, messageType, body: normBody, mediaUrl: normMedia })
            : null;

        const entry = {
            sentAt: now,
            instanceId: normInstance || null,
            whatsappMessageId: resolvedWaMsgId,
            clientMessageId: normClientId,
            idempotencyKey: normClientId,
            contentKey: fpKey,
            result: result || null
        };

        if (normClientId) {
            sentByClientId.set(normClientId, entry);
        }

        if (fpKey) {
            recentFingerprints.set(fpKey, entry);
        }

        if (resolvedWaMsgId) {
            const indexRecord = {
                instanceId: normInstance || null,
                messageId: resolvedWaMsgId,
                idempotencyKey: normClientId || null,
                contentKey: fpKey || null
            };
            if (normInstance) {
                sentKeysByInstanceMessageId.set(`${normInstance}|${resolvedWaMsgId}`, indexRecord);
            }
            sentKeysByBareMessageId.set(resolvedWaMsgId, indexRecord);
        }
    }

    function invalidate({
        instanceId = null,
        messageId = null,
        clientMessageId = null
    } = {}) {
        const normInstance = instanceId ? String(instanceId).trim().toLowerCase() : '';
        const normMsgId = messageId ? String(messageId).trim() : '';
        const normClientId = normalizeClientMessageId(clientMessageId);
        let removedCount = 0;

        const removeIndexedRecord = (rec) => {
            if (!rec) return;
            if (rec.idempotencyKey) {
                if (sentByClientId.delete(rec.idempotencyKey)) removedCount++;
                inFlightByClientId.delete(rec.idempotencyKey);
            }
            if (rec.contentKey) {
                if (recentFingerprints.delete(rec.contentKey)) removedCount++;
            }
            if (rec.messageId) {
                if (rec.instanceId) {
                    sentKeysByInstanceMessageId.delete(`${rec.instanceId}|${rec.messageId}`);
                }
                const bareRec = sentKeysByBareMessageId.get(rec.messageId);
                if (bareRec && (!rec.instanceId || !bareRec.instanceId || bareRec.instanceId === rec.instanceId)) {
                    sentKeysByBareMessageId.delete(rec.messageId);
                }
            }
        };

        if (normClientId) {
            const existing = sentByClientId.get(normClientId);
            if (sentByClientId.delete(normClientId)) removedCount++;
            inFlightByClientId.delete(normClientId);
            if (existing?.contentKey && recentFingerprints.delete(existing.contentKey)) {
                removedCount++;
            }
            if (existing?.whatsappMessageId) {
                if (existing.instanceId) {
                    sentKeysByInstanceMessageId.delete(`${existing.instanceId}|${existing.whatsappMessageId}`);
                }
                if (normInstance) {
                    sentKeysByInstanceMessageId.delete(`${normInstance}|${existing.whatsappMessageId}`);
                }
                const bareRec = sentKeysByBareMessageId.get(existing.whatsappMessageId);
                if (bareRec && bareRec.idempotencyKey === normClientId) {
                    sentKeysByBareMessageId.delete(existing.whatsappMessageId);
                }
            }
        }

        if (normMsgId) {
            if (normInstance) {
                const scopedKey = `${normInstance}|${normMsgId}`;
                const scopedRec = sentKeysByInstanceMessageId.get(scopedKey);
                if (scopedRec) {
                    removeIndexedRecord(scopedRec);
                    sentKeysByInstanceMessageId.delete(scopedKey);
                }
            }

            const bareRec = sentKeysByBareMessageId.get(normMsgId);
            if (bareRec && (!normInstance || !bareRec.instanceId || bareRec.instanceId === normInstance)) {
                removeIndexedRecord(bareRec);
                sentKeysByBareMessageId.delete(normMsgId);
            }

            for (const [k, v] of Array.from(sentByClientId.entries())) {
                if (v?.whatsappMessageId === normMsgId && (!normInstance || !v.instanceId || v.instanceId === normInstance)) {
                    if (sentByClientId.delete(k)) removedCount++;
                    inFlightByClientId.delete(k);
                }
            }
            for (const [k, v] of Array.from(recentFingerprints.entries())) {
                if (v?.whatsappMessageId === normMsgId && (!normInstance || !v.instanceId || v.instanceId === normInstance)) {
                    if (recentFingerprints.delete(k)) removedCount++;
                }
            }
        }

        return { invalidated: removedCount > 0, removedCount };
    }

    function recordInboundActivity(instanceId, chatJid) {
        if (!instanceId || !chatJid) return;
        const rcptKey = `${String(instanceId).trim().toLowerCase()}|${normalizeDedupRecipient(chatJid)}`;
        lastInboundByRecipient.set(rcptKey, nowFn());
    }

    async function runWithClientIdempotency(rawClientMessageId, fn) {
        const normClientId = normalizeClientMessageId(rawClientMessageId);
        if (!normClientId) {
            const result = await fn();
            return { result, deduplicated: false };
        }

        const now = nowFn();
        const alreadySent = sentByClientId.get(normClientId);
        if (alreadySent && (now - alreadySent.sentAt) <= clientIdTtlMs && alreadySent.result) {
            return { result: alreadySent.result, deduplicated: true };
        }

        if (inFlightByClientId.has(normClientId)) {
            const sharedResult = await inFlightByClientId.get(normClientId);
            return { result: sharedResult, deduplicated: true };
        }

        const promise = (async () => {
            try {
                return await fn();
            } finally {
                inFlightByClientId.delete(normClientId);
            }
        })();

        inFlightByClientId.set(normClientId, promise);
        const result = await promise;
        return { result, deduplicated: false };
    }

    return {
        checkDuplicate,
        markSent,
        recordInboundActivity,
        runWithClientIdempotency,
        invalidate
    };
}

export const outboundDedupGuard = createOutboundDedupGuard();

/**
 * Remove imediatamente do cache de deduplicação em RAM uma mensagem que sofreu NACK/erro,
 * liberando o reenvio automático (ex: retry 463) ou manual pelo operador.
 */
export function invalidateOutboundDedup({ instanceId, messageId, clientMessageId } = {}) {
    return outboundDedupGuard.invalidate({ instanceId, messageId, clientMessageId });
}

/**
 * Verifica no banco `wa_outgoing_messages` se esta mensagem já foi enviada recentemente,
 * atuando como rede de segurança multi-worker e pós-restart no QueueProcessor e no /invoke.
 */
export async function checkDatabaseOutboundDuplicate({
    supabase,
    instanceId,
    chatJid,
    messageType = 'text',
    body = '',
    mediaUrl = null,
    clientMessageId = null,
    currentOutboxId = null,
    isRetry = false,
    windowMs = DEFAULT_UNKEYED_DEDUP_WINDOW_MS,
    nowMs = Date.now()
} = {}) {
    const noDup = { duplicate: false, reason: null, whatsappMessageId: null };
    if (!supabase || !instanceId) return noDup;

    const normClientId = normalizeClientMessageId(clientMessageId);

    // 1. Checagem exata por ID determinístico se clientMessageId existir
    if (normClientId) {
        try {
            const { data: exactRows } = await supabase
                .from('wa_outgoing_messages')
                .select('id, status, options, sent_at')
                .eq('instance_id', instanceId)
                .eq('id', normClientId)
                .eq('status', 'sent')
                .limit(1);

            if (Array.isArray(exactRows) && exactRows.length > 0) {
                return {
                    duplicate: true,
                    reason: 'duplicate_client_message_id_db',
                    whatsappMessageId: exactRows[0]?.options?.messageId || null
                };
            }
        } catch {}
    }

    // 2. Janela recente na tabela wa_outgoing_messages para suprimir linhas duplicadas de fallback / retry pós-timeout
    const normBody = String(body ?? '');
    const normMedia = mediaUrl || null;
    if (!chatJid || (!normBody.trim() && !normMedia)) return noDup;

    const effectiveWindowMs = isRetry
        ? Math.max(windowMs, DEFAULT_RETRY_DEDUP_WINDOW_MS)
        : windowMs;

    try {
        const sinceIso = new Date(nowMs - effectiveWindowMs).toISOString();
        const { data: recentSent } = await supabase
            .from('wa_outgoing_messages')
            .select('id, chat_jid, message_type, body, media_url, status, sent_at, options')
            .eq('instance_id', instanceId)
            .eq('status', 'sent')
            .eq('message_type', messageType || 'text')
            .eq('body', normBody)
            .gte('sent_at', sinceIso)
            .order('sent_at', { ascending: false })
            .limit(10);

        if (!Array.isArray(recentSent) || recentSent.length === 0) {
            return noDup;
        }

        const targetCanonical = normalizeDedupRecipient(chatJid);
        for (const row of recentSent) {
            if (currentOutboxId && row.id === currentOutboxId && row.status !== 'sent') continue;
            if (normalizeDedupRecipient(row.chat_jid) !== targetCanonical) continue;
            if ((row.media_url || null) !== normMedia) continue;

            const rowClientId = normalizeClientMessageId(row.options?.clientMessageId);
            if (normClientId && rowClientId && normClientId === rowClientId) {
                return {
                    duplicate: true,
                    reason: 'duplicate_client_message_id_options_db',
                    whatsappMessageId: row.options?.messageId || null
                };
            }

            // Se ambos possuem clientMessageId explícitos e diferentes (e NÃO é retry pós-timeout), são 2 envios intencionais distintos
            if (!isRetry && normClientId && rowClientId && normClientId !== rowClientId) {
                continue;
            }

            // Retry explícito pós-timeout ou ao menos um dos dois sem clientMessageId
            return {
                duplicate: true,
                reason: isRetry ? 'duplicate_explicit_retry_db' : 'duplicate_recent_sent_db',
                whatsappMessageId: row.options?.messageId || null
            };
        }
    } catch {}

    return noDup;
}

export default outboundDedupGuard;
