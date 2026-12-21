import { EventEmitter } from 'events';
import { AsyncLocalStorage } from 'async_hooks';
try {
    EventEmitter.defaultMaxListeners = 100;
} catch (e) {}

const instanceMutexStorage = new AsyncLocalStorage();

import { makeWASocket, DisconnectReason, fetchLatestBaileysVersion, fetchLatestWaWebVersion, Browsers, getUrlInfo, proto } from '@whiskeysockets/baileys';
import { getCachedBaileysVersion as fetchResilientWaVersion, invalidateBaileysVersionCache } from './wa-version.js';
import { useSupabaseAuthState, flushPendingWrites, sessionCaches, clearInstanceMemoryCache, clearRecipientSession, reviveAuthData } from './auth.js';
import { BoundedMap } from '../utils/boundedCache.js';
import eventProcessor, { EventProcessor } from '../event-processor/index.js';
import { addLog } from '../system-logger.js';
import StructuredLogger, { SUBSYSTEMS } from '../telemetry/StructuredLogger.js';
import pino from 'pino';
import { supabase, NODE_ID, retryWithBackoff, resolveTargetJid } from '../supabase.js';
import { normalizeUrlsInText, ensureResilientUrlInfo } from '../flow-runtime/url-helper.js';
import { connectionProgress, getConnectionDiagnostics, connectionNeedsProtection } from './connection-lifecycle.js';
import { isTransportOpen, getSessionSocket, hasPairedCreds } from './socket-state.js';
import { sanitizeOutboxOptions } from '../api-gateway/public-rest-helpers.js';
import { classifyOutboxMessage } from './outbox-classifier.js';
import { preRegisterOutboundMessage, registerPostSendResult } from './outbound-dispatch-registry.js';
import { syncContactNameIfMissing } from '../automation-worker/contact-name-memory.js';

export const HOMOLOG_ALLOWED_INSTANCES = [
    'cc4efe36-f391-4b3d-a24c-ddcd8a293cf6', // FoodNext (11 94775-8860) - Caixa de testes
    '5c78d358-d449-41c4-b396-a04ab20a39e4'  // Ronaldo-Web (11 97596-0999) - Caixa de testes/homologação
];

export const isInstanceAllowedForNode = (instanceId, tenantId = null) => {
    const currentNodeId = String(NODE_ID).trim();
    const isAlphaWorker = currentNodeId.includes('alpha') || (process.env.APP_ENV || '').toLowerCase() === 'alpha';
    const isHomologInstance = HOMOLOG_ALLOWED_INSTANCES.includes(instanceId);

    // Se for o nó de Homologação (Alpha):
    if (isAlphaWorker) {
        if (process.env.AUTO_START_ALPHA_ALL === 'true') return true;
        return isHomologInstance;
    }

    // Se for nó de Produção ou outros workers: nunca assumir instâncias exclusivas de teste/homologação
    if (isHomologInstance) {
        return false;
    }

    return true;
};

export const isSocketOpen = (sock) => {
    const identity = sock?.user?.id || sock?.authState?.creds?.me?.id || sock?.authState?.creds?.me?.jid;
    return Boolean(identity) && isTransportOpen(sock);
};

// Mapa para compartilhar e deduplicar chamadas concorrentes de espera por socket
const socketWaitPromises = new WeakMap();

export const waitForSocketOpen = (sock, timeoutMs = 12000) => {
    if (!sock) return Promise.reject(new Error('No socket provided'));
    if (isSocketOpen(sock)) return Promise.resolve(true);

    const ws = sock?.ws;
    const rawState = ws?.socket?.readyState;
    if (ws && (ws.isClosing || ws.isClosed || rawState === 2 || rawState === 3)) {
        return Promise.reject(new Error('WebSocket is closed or closing'));
    }

    // Se já existe uma espera ativa para este socket, reutiliza a Promise para NÃO registrar listeners duplicados
    if (socketWaitPromises.has(sock)) {
        return socketWaitPromises.get(sock);
    }

    const waitPromise = new Promise((resolve, reject) => {
        let isClean = false;
        let pollTimer = null;
        const cleanUp = () => {
            if (isClean) return;
            isClean = true;
            clearTimeout(timer);
            if (pollTimer) clearInterval(pollTimer);
            socketWaitPromises.delete(sock);
            try {
                if (sock.ev && typeof sock.ev.off === 'function') {
                    sock.ev.off('connection.update', connectionListener);
                }
            } catch (e) {}
        };

        const timer = setTimeout(() => {
            cleanUp();
            // Verificação final antes de rejeitar
            if (isSocketOpen(sock)) {
                resolve(true);
            } else {
                reject(new Error(`Timeout waiting for connection to open after ${timeoutMs}ms (WebSocket não respondeu a tempo)`));
            }
        }, timeoutMs);

        const connectionListener = (update) => {
            const { connection, lastDisconnect } = update;
            if (connection === 'open' || isSocketOpen(sock)) {
                cleanUp();
                resolve(true);
            } else if (connection === 'close') {
                cleanUp();
                const statusCode = lastDisconnect?.error?.output?.statusCode || lastDisconnect?.error?.message || 'closed';
                reject(new Error(`Connection closed while waiting to open (${statusCode})`));
            }
        };

        if (sock.ev && typeof sock.ev.on === 'function') {
            sock.ev.on('connection.update', connectionListener);
        }

        // Polling de fallback rápido (a cada 150ms) para detectar abertura imediata do socket
        pollTimer = setInterval(() => {
            if (isSocketOpen(sock)) {
                cleanUp();
                resolve(true);
            }
        }, 150);
    });

    socketWaitPromises.set(sock, waitPromise);
    return waitPromise;
};

async function getCachedBaileysVersion(forceRefresh = false) {
    return fetchResilientWaVersion({
        fetchLatestWaWebVersionFn: fetchLatestWaWebVersion,
        fetchLatestBaileysVersionFn: fetchLatestBaileysVersion,
        forceRefresh
    });
}

const TRANSIENT_SIGNAL_DECRYPT_MISS_RE =
    /No session found to decrypt message|No SenderKeyRecord found|No session record|Invalid PreKey ID|Bad MAC|verifyMAC|Failed to decrypt message with any known session|Received message with old counter|Over 2000 messages into the future/i;

function serializeErrorAwareValue(key, value) {
    if (['msg', 'level', 'time', 'pid', 'hostname'].includes(key)) {
        return undefined;
    }
    if (value instanceof Error) {
        return {
            name: value.name || 'Error',
            message: value.message || String(value),
            ...(value.stack ? { stack: value.stack } : {})
        };
    }
    return value;
}

/**
 * Formata objetos de log Pino emitidos pelo Baileys:
 * 1. Garante que objetos `Error` (cujas propriedades `message`/`stack` não são enumeráveis) nunca virem `{}` vazio.
 * 2. Rebaixa misses transitórios de chave Signal / SenderKey (`skmsg` / `No session found to decrypt message`, recuperados
 *    automaticamente via retry receipt do WhatsApp) de `error` para `warn`.
 */
export function formatBaileysPinoLogPayload(parsed = {}) {
    const errText = [
        parsed?.msg,
        parsed?.errorMessage,
        parsed?.errMessage,
        parsed?.error instanceof Error ? parsed.error.message : (typeof parsed?.error === 'string' ? parsed.error : parsed?.error?.message),
        parsed?.err instanceof Error ? parsed.err.message : (typeof parsed?.err === 'string' ? parsed.err : parsed?.err?.message)
    ].filter(Boolean).join(' ');

    const isTransientSignalMiss =
        TRANSIENT_SIGNAL_DECRYPT_MISS_RE.test(errText) &&
        (String(parsed?.msg || '').includes('failed to decrypt message') ||
         String(parsed?.msg || '').includes('signal transaction aborted'));

    let level = parsed.level >= 50 ? 'error' : parsed.level >= 40 ? 'warn' : 'info';
    if (level === 'error' && isTransientSignalMiss) {
        level = 'warn';
    }

    const serializedContext = JSON.stringify(parsed, serializeErrorAwareValue);
    return { level, serializedContext };
}

const KNOWN_PROTO_BYTES_FIELDS = new Set([
    'mediaKey',
    'fileEncSha256',
    'fileSha256',
    'jpegThumbnail',
    'messageSecret',
    'senderKeyHash',
    'recipientKeyHash',
    'waveform',
    'scansSidecar',
    'midQualityFileSha256',
    'midQualityFileEncSha256',
    'thumbnailSha256',
    'thumbnailEncSha256',
    'axolotlSenderKeyDistributionMessage',
    'paddingBytes',
    'callKey',
    'encPayload',
    'encIv',
    'botMessageSecret',
    'reportingToken'
]);

function normalizeProtoBinaryTree(val, propName = '') {
    if (val === null || val === undefined || typeof val !== 'object') {
        return val;
    }
    if (Buffer.isBuffer(val) || val instanceof Uint8Array) {
        return val;
    }
    if (Array.isArray(val)) {
        const len = val.length;
        const arr = new Array(len);
        for (let i = 0; i < len; i++) {
            arr[i] = normalizeProtoBinaryTree(val[i]);
        }
        return arr;
    }
    if (val.type === 'Buffer' && (typeof val.data === 'string' || Array.isArray(val.data))) {
        return typeof val.data === 'string' ? Buffer.from(val.data, 'base64') : Buffer.from(val.data);
    }
    const keys = Object.keys(val);
    if (keys.length === 0) {
        return KNOWN_PROTO_BYTES_FIELDS.has(propName) ? Buffer.alloc(0) : {};
    }
    if (keys.every((k) => /^\d+$/.test(k))) {
        const sortedEntries = keys
            .map((k) => [Number(k), val[k]])
            .sort((a, b) => a[0] - b[0]);
        if (sortedEntries.every(([idx, byteVal], pos) => idx === pos && typeof byteVal === 'number' && byteVal >= 0 && byteVal <= 255)) {
            return Buffer.from(sortedEntries.map(([, byteVal]) => byteVal));
        }
    }
    const out = {};
    for (let i = 0; i < keys.length; i++) {
        const k = keys[i];
        out[k] = normalizeProtoBinaryTree(val[k], k);
    }
    return out;
}

/**
 * Restaura recursivamente campos binários (Uint8Array/Buffer) de payloads WAProto.Message
 * desserializados do JSONB do Supabase antes de entregá-los ao `encodeWAMessage` do Baileys.
 */
export function reviveRawProtoMessage(rawMessage) {
    if (rawMessage === null || rawMessage === undefined) {
        return undefined;
    }
    const revived = reviveAuthData(rawMessage);
    if (!revived || typeof revived !== 'object') {
        return undefined;
    }
    const normalized = normalizeProtoBinaryTree(revived);
    if (proto?.Message?.fromObject) {
        try {
            return proto.Message.fromObject(normalized);
        } catch {
            return normalized;
        }
    }
    return normalized;
}

const BAILEYS_IGNORED_LOGS = [
    'Timeout after',
    'timed out waiting for message',
    'conflict',
    'replaced',
    'Stream Errored (conflict)',
    'Failed to fetch stream',
    'handling notification',
    'mmg.whatsapp.net',
    'Precondition Required',
    'no name present, ignoring presence update request',
    'failed to sync state',
    'failed to sync regular_',
    'failed to sync critical_',
    'invalid wire type',
    'decodeSyncd',
    'failed to find key',
    'blocked on missing key',
    'critical_unblock',
    'Closing session:',
    'Closing session in favor of incoming prekey bundle',
    'url generation failed',
    'USync fetch yielded no results',
    'Own LID session created successfully',
    'Decrypted message with closed session',
    'Unhandled mex newsletter notification',
    'Unhandled mex',
    'mex newsletter',
    'newsletter notification'
];

const CRITICAL_ACK_OR_RETRY_LOG_RE =
    /error in ack|error 463|smax-invalid|device could not display|retry receipt|recv retry request|463 token recovery/i;

export function isCriticalBaileysAckOrRetryLog(parsed = {}) {
    if (!parsed || typeof parsed !== 'object') return false;
    if (parsed.attrs && parsed.attrs.error !== undefined && parsed.attrs.error !== null && String(parsed.attrs.error) !== '') {
        return true;
    }
    const msgText = String(parsed.msg || '');
    return CRITICAL_ACK_OR_RETRY_LOG_RE.test(msgText);
}

export function shouldSuppressBaileysPinoLog(parsed = {}, rawErrorText = '') {
    if (!parsed || typeof parsed !== 'object') return false;
    if (isCriticalBaileysAckOrRetryLog(parsed)) {
        return false;
    }
    if (parsed.msg && BAILEYS_IGNORED_LOGS.some((text) => parsed.msg.includes(text))) {
        return true;
    }
    if (parsed.reasonNode && parsed.reasonNode.tag === 'conflict') {
        return true;
    }
    if (rawErrorText && BAILEYS_IGNORED_LOGS.some((text) => rawErrorText.includes(text))) {
        return true;
    }
    return false;
}

const LID_PREFLIGHT_COOLDOWN_MS = 15 * 60 * 1000;
const TC_TOKEN_BUCKET_DURATION_SEC = 604800; // 7 dias
const TC_TOKEN_NUM_BUCKETS = 4; // ~28 dias

function isTcTokenTimestampExpired(timestamp, nowMs = Date.now()) {
    if (timestamp === null || timestamp === undefined || timestamp === '') return true;
    const ts = typeof timestamp === 'string' ? parseInt(timestamp, 10) : Number(timestamp);
    if (!Number.isFinite(ts) || ts <= 0) return true;
    const nowSec = Math.floor(nowMs / 1000);
    const currentBucket = Math.floor(nowSec / TC_TOKEN_BUCKET_DURATION_SEC);
    const cutoffBucket = currentBucket - (TC_TOKEN_NUM_BUCKETS - 1);
    return ts < cutoffBucket * TC_TOKEN_BUCKET_DURATION_SEC;
}

function withPreFlightTimeout(promise, timeoutMs = 2500) {
    let timer = null;
    return Promise.race([
        Promise.resolve(promise),
        new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error('TIMEOUT_LID_PREFLIGHT')), timeoutMs);
        })
    ]).finally(() => {
        if (timer) clearTimeout(timer);
    });
}

function extractInlineTcTokenFromIqResult(iqResult) {
    if (!iqResult || !Array.isArray(iqResult.content)) return null;
    const tokensNode = iqResult.content.find((child) => child && child.tag === 'tokens');
    if (!tokensNode || !Array.isArray(tokensNode.content)) return null;
    for (const tokenNode of tokensNode.content) {
        if (
            tokenNode &&
            tokenNode.tag === 'token' &&
            tokenNode.attrs?.type === 'trusted_contact' &&
            tokenNode.attrs?.t &&
            (tokenNode.content instanceof Uint8Array || Buffer.isBuffer(tokenNode.content)) &&
            tokenNode.content.length > 0
        ) {
            return {
                token: Buffer.from(tokenNode.content),
                timestamp: String(tokenNode.attrs.t)
            };
        }
    }
    return null;
}

/**
 * Pre-Flight proativo e leve de privacidade LID / `tctoken` para envios 1:1.
 * Hidrata `device-list` / sessões Signal e negocia `tctoken` ausente ou sem `timestamp` antes do envio,
 * evitando rejeição silenciosa `463` da Meta na largada sem jamais abortar o envio principal em falhas/timeouts.
 */
export async function runProactiveLidPrivacyPreFlight({
    instanceId,
    targetJid,
    content,
    targetSock,
    authKeys = null,
    preFlightCache = null,
    timeoutMs = 2500,
    settleDelayMs = 600,
    nowFn = () => Date.now(),
    waitMsFn = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
} = {}) {
    try {
        if (!targetJid || typeof targetJid !== 'string') {
            return { executed: false, skippedReason: 'invalid_jid' };
        }
        const trimmedJid = targetJid.trim();
        if (
            trimmedJid.endsWith('@g.us') ||
            trimmedJid.endsWith('@broadcast') ||
            trimmedJid.endsWith('@newsletter') ||
            trimmedJid.endsWith('@bot') ||
            trimmedJid === 'status@broadcast'
        ) {
            return { executed: false, skippedReason: 'non_1on1_jid' };
        }
        const isLidTarget = trimmedJid.endsWith('@lid');
        const isPnTarget = trimmedJid.endsWith('@s.whatsapp.net') || trimmedJid.endsWith('@c.us');
        if (!isLidTarget && !isPnTarget) {
            return { executed: false, skippedReason: 'unsupported_jid_domain' };
        }

        if (content && typeof content === 'object') {
            if (
                content.react ||
                content.reactionMessage ||
                content.encReactionMessage ||
                content.protocolMessage ||
                content.pin ||
                content.delete ||
                content.disappearingMessagesInChat !== undefined
            ) {
                return { executed: false, skippedReason: 'control_or_reaction_message' };
            }
        }

        const keys = authKeys || targetSock?.authState?.keys;
        if (!keys || typeof keys.get !== 'function') {
            return { executed: false, skippedReason: 'no_auth_keys' };
        }

        const bareDigits = trimmedJid.split('@')[0].split(':')[0].replace(/\D/g, '');
        if (!bareDigits) {
            return { executed: false, skippedReason: 'empty_user_digits' };
        }

        let lidDigits = null;
        let phoneDigits = null;
        let lidJid = null;
        let pnJid = null;

        if (isLidTarget) {
            lidDigits = bareDigits;
            lidJid = `${lidDigits}@lid`;
            const reverseMap = await keys.get('lid-mapping', [`${lidDigits}_reverse`]).catch(() => ({}));
            const mappedPhone = reverseMap?.[`${lidDigits}_reverse`];
            if (mappedPhone) {
                const cleanPn = String(mappedPhone).split('@')[0].split(':')[0].replace(/\D/g, '');
                if (cleanPn) {
                    phoneDigits = cleanPn;
                    pnJid = `${phoneDigits}@s.whatsapp.net`;
                }
            }
        } else {
            phoneDigits = bareDigits;
            pnJid = `${phoneDigits}@s.whatsapp.net`;
            const forwardMap = await keys.get('lid-mapping', [phoneDigits]).catch(() => ({}));
            const mappedLid = forwardMap?.[phoneDigits];
            if (mappedLid) {
                const cleanLid = String(mappedLid).split('@')[0].split(':')[0].replace(/\D/g, '');
                if (cleanLid) {
                    lidDigits = cleanLid;
                    lidJid = `${lidDigits}@lid`;
                }
            }
        }

        if (!lidDigits || !lidJid) {
            return { executed: false, skippedReason: 'no_lid_digits' };
        }

        const now = nowFn();
        const instPrefix = String(instanceId || 'default');
        const lidCacheKey = `${instPrefix}:${lidDigits}`;
        const pnCacheKey = phoneDigits ? `${instPrefix}:${phoneDigits}` : null;

        if (preFlightCache) {
            const lastLidRun = preFlightCache.get(lidCacheKey) || 0;
            const lastPnRun = pnCacheKey ? (preFlightCache.get(pnCacheKey) || 0) : 0;
            const lastRunAt = Math.max(lastLidRun, lastPnRun);
            if (lastRunAt > 0 && (now - lastRunAt) < LID_PREFLIGHT_COOLDOWN_MS) {
                return { executed: false, skippedReason: 'cooldown' };
            }
        }

        const tcLookupKeys = [lidJid, pnJid].filter(Boolean);
        const tcMap = await keys.get('tctoken', tcLookupKeys).catch(() => ({}));
        const tcEntry = (lidJid && tcMap?.[lidJid]) || (pnJid && tcMap?.[pnJid]) || null;
        const hasTokenBytes = Boolean(
            tcEntry?.token &&
            (typeof tcEntry.token.length === 'number' ? tcEntry.token.length > 0 : tcEntry.token.byteLength > 0)
        );
        const hasValidTcToken = Boolean(
            hasTokenBytes &&
            tcEntry?.timestamp !== undefined &&
            tcEntry?.timestamp !== null &&
            String(tcEntry.timestamp).trim() !== '' &&
            !isTcTokenTimestampExpired(tcEntry.timestamp, now)
        );

        const dlLookupKeys = [lidDigits, phoneDigits].filter(Boolean);
        const dlMap = await keys.get('device-list', dlLookupKeys).catch(() => ({}));
        const dlEntry = (lidDigits && dlMap?.[lidDigits]) || (phoneDigits && dlMap?.[phoneDigits]) || null;
        const hasDeviceList = Array.isArray(dlEntry)
            ? dlEntry.length > 0
            : Boolean(dlEntry && typeof dlEntry === 'object' && Object.keys(dlEntry).length > 0);

        if (hasValidTcToken && hasDeviceList) {
            return { executed: false, skippedReason: 'healthy_keys' };
        }

        if (preFlightCache) {
            preFlightCache.set(lidCacheKey, now);
            if (pnCacheKey) {
                preFlightCache.set(pnCacheKey, now);
            }
        }

        if (pnJid && typeof targetSock?.onWhatsApp === 'function') {
            await withPreFlightTimeout(targetSock.onWhatsApp(pnJid), timeoutMs).catch(() => {});
        }

        if (!hasDeviceList && typeof targetSock?.getUSyncDevices === 'function') {
            const usyncTargets = [lidJid || pnJid].filter(Boolean);
            if (usyncTargets.length > 0) {
                await withPreFlightTimeout(targetSock.getUSyncDevices(usyncTargets, false, false), timeoutMs).catch(() => {});
            }
        }

        if (typeof targetSock?.assertSessions === 'function') {
            const sessionTargets = [lidJid, pnJid].filter(Boolean);
            if (sessionTargets.length > 0) {
                await withPreFlightTimeout(targetSock.assertSessions(sessionTargets, false), timeoutMs).catch(() => {});
            }
        }

        let negotiatedTcToken = false;
        if (!hasValidTcToken) {
            negotiatedTcToken = true;
            if (typeof targetSock?.issuePrivacyTokens === 'function') {
                const issueToLid = Boolean(targetSock?.serverProps?.lidTrustedTokenIssueToLid);
                const issueJid = issueToLid ? (lidJid || pnJid) : (pnJid || lidJid);
                if (issueJid) {
                    const nowSec = Math.floor(now / 1000);
                    const iqResult = await withPreFlightTimeout(
                        targetSock.issuePrivacyTokens([issueJid], nowSec),
                        timeoutMs
                    ).catch(() => null);
                    const inlineToken = extractInlineTcTokenFromIqResult(iqResult);
                    if (inlineToken && typeof keys.set === 'function') {
                        const storageJid = lidJid || pnJid;
                        await keys.set({
                            tctoken: {
                                [storageJid]: {
                                    ...(tcEntry || {}),
                                    token: inlineToken.token,
                                    timestamp: inlineToken.timestamp,
                                    senderTimestamp: nowSec
                                }
                            }
                        }).catch(() => {});
                    }
                }
            }
            if (settleDelayMs > 0) {
                await waitMsFn(settleDelayMs);
            }
        }

        return {
            executed: true,
            hasValidTcToken,
            hasDeviceList,
            negotiatedTcToken
        };
    } catch (err) {
        return {
            executed: false,
            skippedReason: 'preflight_exception',
            error: err?.message || String(err)
        };
    }
}

class SessionManager {
    constructor() {
        this.sessions = new Map();
        this.connectingState = new Map();
        this.connectingStateStartedAt = new Map();
        this.reconnectAttempts = new Map();
        this.reconnectTimeouts = new Map();
        this.conflictAttempts = new Map();
        this.conflictTimeouts = new Map();
        this.reconnectingTimers = new Map();
        this.queues = new Map();
        this.watchdogs = new Map();
        this.authenticatedSessions = new Set();
        this.pairingPendingSync = new Map();
        this.pairingInProgress = new Set();
        this.closingSessions = new Set();
        this.pendingHistorySyncs = new Map();
        this.consecutiveForbiddenAttempts = new Map();
        this.consecutiveBadSessionAttempts = new Map();
        this.oscillationAttempts = new Map();
        this.inProgressLocks = new Map();
        this.instanceMutexes = new Map();
        this.instanceMutexStartedAt = new Map();
        this.autoHealingCooldowns = new Map();
        this.autoHealingFailures = new Map();
        this.reconnectingCoolingDown = new Map();
        this.connectionLocks = new Set();
        this.connectingSessions = new Set();
        this.syncedInstancePhones = new Map();
        this.recentRawMessagesCache = new BoundedMap(6000);
        this.lidPrivacyPreFlightCache = new BoundedMap(5000);
        this.appStateKeyRequestCooldowns = new Map();
        this.activeInitSlots = 0;
        this.maxConcurrentInits = 3;
        this.initSlotQueue = [];

        // Rate limit por instância+erro para falhas de descriptografia (visibilidade sem spam de log)
        const decryptLogCooldowns = new Map();
        const shouldRateLimitLog = (instanceKey, signature) => {
            const k = `${instanceKey || 'global'}:${signature}`;
            const now = Date.now();
            const last = decryptLogCooldowns.get(k);
            if (last && (now - last) < 60000) return true;
            if (decryptLogCooldowns.size >= 500) {
                const oldest = decryptLogCooldowns.keys().next().value;
                if (oldest !== undefined) decryptLogCooldowns.delete(oldest);
            }
            decryptLogCooldowns.set(k, now);
            return false;
        };

        // Pino stream configurado para enviar logs para nosso SSE e para o stdout
        const pinoStream = {
            write: (msg) => {
                if (typeof msg === 'string' && (msg.includes('Closing session:') || msg.includes('_chains'))) {
                    return; // Ignora dumps verbosos de chaves criptográficas do libsignal ao fechar/reciclar sessão
                }

                try {
                    const parsed = JSON.parse(msg);
                    const rateLimitedDecryptLogs = [
                        'failed to decrypt message',
                        'PreKeyError',
                        'SessionError',
                        'Invalid PreKey ID',
                        'No session record',
                        'Incompatible version',
                        'Incompatible version number on WhisperMessage',
                        'Bad MAC',
                        'verifyMAC',
                        'Session error:Error: Bad MAC',
                        'Failed to decrypt message with any known session'
                    ];
                    
                    // Auto-resync ativo de chave de App State ausente (ex: regular_low blocked on missing key "AAAAAGNY")
                    const rawErrorText = typeof parsed.error === 'string'
                        ? parsed.error
                        : (parsed.error && typeof parsed.error === 'object' ? JSON.stringify(parsed.error) : '');
                    if ((parsed.msg && parsed.msg.includes('blocked on missing key')) || rawErrorText.includes('failed to find key')) {
                        const keyMatch = rawErrorText.match(/failed to find key "([^"]+)"/);
                        if (keyMatch && keyMatch[1]) {
                            this.requestMissingAppStateSyncKey(parsed.instanceId || null, keyMatch[1]).catch(() => {});
                        }
                        return; // Solicita a chave silenciosamente ao celular principal sem poluir logs com falso WARN
                    }

                    const decryptMatch = rateLimitedDecryptLogs.find(text =>
                        (parsed.msg && parsed.msg.includes(text)) || (rawErrorText && rawErrorText.includes(text))
                    );
                    if (decryptMatch && shouldRateLimitLog(parsed.instanceId, decryptMatch)) {
                        return; // Mantém 1 log a cada 60s por instância para não inundar stdout
                    }

                    if (shouldSuppressBaileysPinoLog(parsed, rawErrorText)) {
                        return; // Ignora ruídos inofensivos preservando 100% dos NACKs (attrs.error / error in ack) e retry receipts
                    }

                    if (isCriticalBaileysAckOrRetryLog(parsed)) {
                        const { serializedContext } = formatBaileysPinoLogPayload(parsed);
                        const logLevel = parsed?.attrs?.error ? 'warn' : 'info';
                        const traceLine = `[Baileys/ACK-Retry] ${parsed.msg || 'ack/retry'} ${serializedContext}`;
                        if (logLevel === 'warn') {
                            console.warn(traceLine);
                        } else {
                            console.info(traceLine);
                        }
                        addLog(logLevel, traceLine);
                        return;
                    }

                    if (parsed.msg && parsed.msg.includes('stream errored out')) {
                        const code = parsed.fullErrorNode?.attrs?.code || parsed.reasonNode?.attrs?.code || '503';
                        addLog('info', `[Baileys/Stream] Oscilação temporária de conexão com o WhatsApp (code: ${code}). Reconectando automaticamente em 2s...`);
                        process.stdout.write(msg);
                        return;
                    }

                    const { level: lvl, serializedContext } = formatBaileysPinoLogPayload(parsed);
                    addLog(lvl, `[Baileys] ${parsed.msg || ''} ${serializedContext}`);
                } catch(e) {
                    if (typeof msg === 'string' && !msg.includes('Closing session:') && !msg.includes('_chains')) {
                        addLog('info', `[Baileys] ${msg.trim()}`);
                    }
                }
                process.stdout.write(msg);
            }
        };

        this.logger = pino({ level: 'info' }, pinoStream);

        if (process.env.NODE_TEST_CONTEXT) {
            return;
        }

        // Loop de renovação do Lease (Heartbeat) - roda a cada 15 segundos
        setInterval(async () => {
            const activeEntries = Array.from(this.sessions.entries());
            if (activeEntries.length > 0) {
                try {
                    const isLocalDev = process.env.DISABLE_AUTO_START_SESSIONS === 'true' || process.env.IS_LOCAL_DEV === 'true';
                    const activeStatus = isLocalDev ? 'connected_local' : 'connected';

                    const healthyIds = [];
                    const zombieEntries = [];

                    for (const [id, sessionData] of activeEntries) {
                        const sock = sessionData?.sock;
                        const ws = sock?.ws;
                        const rawState = ws?.socket?.readyState;
                        const isConnecting = this.isConnectingStateActive(id) || (ws && (ws.isConnecting || rawState === 0));
                        const hasActiveTimer = this.reconnectingTimers.has(id) || this.reconnectTimeouts.has(id) || this.conflictTimeouts.has(id);
                        const lastCooldown = this.reconnectingCoolingDown.get(id) || 0;
                        const isCoolingDown = (Date.now() - lastCooldown < 35000);

                        if (sock && isSocketOpen(sock)) {
                            healthyIds.push(id);
                        } else if (!isConnecting && !hasActiveTimer && !isCoolingDown) {
                            // Só considera zumbi se estiver com WebSocket explicitamente fechado há mais de 45 segundos e sem timer ativo
                            const isExplicitlyDead = ws && (ws.isClosed || rawState === 2 || rawState === 3);
                            if (isExplicitlyDead) {
                                zombieEntries.push({ id, tenantId: sessionData?.tenantId });
                            }
                        }
                    }

                    // Limpa e auto-reconecta sockets zumbis confirmados (máximo 3 por ciclo com escalonamento para evitar Thundering Herd)
                    const zombiesBatch = zombieEntries.slice(0, 3);
                    for (let zIdx = 0; zIdx < zombiesBatch.length; zIdx++) {
                        const z = zombiesBatch[zIdx];
                        console.log(`[SessionManager/Heartbeat] Detectado socket zumbi sem WebSocket aberto para ${z.id}. Reciclando sessão e reconectando...`);
                        const wasAuth = this.authenticatedSessions.has(z.id);
                        this.destroyExistingSession(z.id, 'zombie_heartbeat').catch(() => {});
                        if (z.tenantId && wasAuth && !isLocalDev) {
                            this.reconnectingCoolingDown.set(z.id, Date.now());
                            const staggerDelayMs = 3000 + (zIdx * 4000) + Math.floor(Math.random() * 1500);
                            const timer = setTimeout(() => {
                                this.reconnectingTimers.delete(z.id);
                                if (!this.sessions.has(z.id)) {
                                    this.createSession(z.tenantId, z.id, true).catch(err => {
                                        console.log(`[SessionManager/Heartbeat] Aviso na auto-reconexão pós-zumbi para ${z.id}: ${err.message}`);
                                    });
                                }
                            }, staggerDelayMs);
                            this.reconnectingTimers.set(z.id, timer);
                        }
                    }

                    const authenticatedIds = healthyIds.filter(id => this.authenticatedSessions.has(id) && !this.pairingPendingSync.get(id));

                    if (authenticatedIds.length > 0) {
                        const isProdNode = NODE_ID === 'production-worker' || (process.env.APP_ENV || '').toLowerCase() === 'production';
                        await retryWithBackoff(() => {
                            let q = supabase.from('whatsapp_instances')
                                .update({
                                    status: activeStatus,
                                    last_error: null,
                                    assigned_node_id: NODE_ID,
                                    lease_until: new Date(Date.now() + 180000).toISOString(),
                                    updated_at: new Date().toISOString()
                                })
                                .in('id', authenticatedIds);
                            if (!isProdNode) {
                                q = q.or(`assigned_node_id.eq.${NODE_ID},assigned_node_id.is.null`);
                            }
                            return q;
                        });
                    }

                    const unauthenticatedIds = healthyIds.filter(id => !authenticatedIds.includes(id));
                    if (unauthenticatedIds.length > 0) {
                        await retryWithBackoff(() =>
                            supabase.from('whatsapp_instances')
                                .update({
                                    assigned_node_id: NODE_ID,
                                    lease_until: new Date(Date.now() + 180000).toISOString(),
                                    updated_at: new Date().toISOString()
                                })
                                .in('id', unauthenticatedIds)
                                .or(`assigned_node_id.eq.${NODE_ID},assigned_node_id.is.null`)
                        );
                    }
                } catch (e) {
                    console.error("[SessionManager/Heartbeat] Erro ao renovar leases:", e.message);
                }
            }
        }, 15000).unref?.();

        // Watchdog de Conexão: Limpa instâncias presas em 'connecting' / 'reconnecting' sem socket ativo
        // Garante a regra: "Ou a instância está conectada, ou não está", liberando o botão para reconexão imediata
        setInterval(async () => {
            try {
                const isLocalDev = process.env.DISABLE_AUTO_START_SESSIONS === 'true' || process.env.IS_LOCAL_DEV === 'true';
                if (isLocalDev) return;

                const staleThreshold = new Date(Date.now() - 90000).toISOString(); // 90s para dar tempo ao handshake Baileys sob carga de rede
                const { data: stuckInstances, error } = await supabase
                    .from('whatsapp_instances')
                    .select('id, tenant_id, status, display_name, updated_at, assigned_node_id')
                    .in('status', ['connecting', 'reconnecting', 'connecting_local', 'reconnecting_local'])
                    .lt('updated_at', staleThreshold);

                if (!error && stuckInstances && stuckInstances.length > 0) {
                    for (const stuck of stuckInstances) {
                        // Isolamento: Se a instância não for permitida para este nó, ignora
                        if (!isInstanceAllowedForNode(stuck.id, stuck.tenant_id)) {
                            continue;
                        }

                        // Se a instância está atribuída a outro nó ativo diferente deste, não interfere
                        if (stuck.assigned_node_id && stuck.assigned_node_id !== String(NODE_ID).trim()) {
                            continue;
                        }

                        const sessionData = this.sessions.get(stuck.id);
                        const sock = sessionData?.sock;
                        const isWsOpen = sock && isSocketOpen(sock);
                        const isAuth = this.authenticatedSessions.has(stuck.id) && !this.pairingPendingSync.has(stuck.id) && getConnectionDiagnostics(stuck.id).phase === 'connected';

                        // Se tiver socket aberto e autenticado, corrige o status para connected
                        if (isWsOpen && isAuth) {
                            console.log(`[SessionManager/Watchdog] 🔄 Instância ${stuck.display_name || stuck.id} estava em connecting mas socket está aberto. Corrigindo para connected.`);
                            await supabase.from('whatsapp_instances')
                                .update({ status: 'connected', last_error: null, updated_at: new Date().toISOString() })
                                .eq('id', stuck.id);
                            continue;
                        }

                        if (connectionNeedsProtection(getConnectionDiagnostics(stuck.id), {
                            hasSession: Boolean(sock), wsOpen: isTransportOpen(sock),
                            starting: this.isConnectingStateActive(stuck.id),
                            reconnecting: this.reconnectingTimers.has(stuck.id) || this.reconnectTimeouts.has(stuck.id)
                        })) continue;

                        // Se NÃO tiver socket aberto ou não conectou no tempo limite, força status 'disconnected'
                        console.log(`[SessionManager/Watchdog] Instância ${stuck.display_name || stuck.id} sem socket ativo após 90s em '${stuck.status}'. Marcando 'disconnected' para liberar nova tentativa.`);
                        
                        const timeoutUpdate = {
                            connection: 'close', status: 'disconnected', recoveryStopped: true,
                            lastDisconnect: { error: { message: 'Tempo limite de autenticação esgotado. Credenciais preservadas; tente reconectar.', output: { statusCode: 408 } } }
                        };
                        connectionProgress(stuck.id, timeoutUpdate, { tenantId: stuck.tenant_id });
                        await this.destroyExistingSession(stuck.id, 'watchdog_connecting_timeout');
                        this.connectingState?.delete?.(stuck.id);
                        this.connectingStateStartedAt?.delete?.(stuck.id);
                        this.instanceMutexes?.delete?.(stuck.id);
                        this.connectingSessions?.delete?.(stuck.id);

                        // Registra falha de auto-healing para impedir loop infinito de acordar a mesma instância (cooldown de 30 minutos)
                        const prevFails = this.autoHealingFailures.get(stuck.id) || 0;
                        this.autoHealingFailures.set(stuck.id, Math.max(prevFails + 1, 3));
                        this.autoHealingCooldowns.set(stuck.id, Date.now());

                        await supabase.from('whatsapp_instances')
                            .update({
                                status: 'disconnected',
                                last_error: 'Desconectada (tempo limite de conexão esgotado. Clique em Reconectar para vincular novamente)',
                                assigned_node_id: null,
                                lease_until: null,
                                updated_at: new Date().toISOString()
                            })
                            .eq('id', stuck.id);

                        // Notifica frontend em tempo real
                        eventProcessor.handleConnectionUpdate(stuck.tenant_id, stuck.id, timeoutUpdate).catch(() => {});
                    }
                }
            } catch (err) {
                console.error('[SessionManager/Watchdog] Erro ao varrer conexões travadas:', err.message);
            }
        }, 45000).unref?.();

        // Supervisor de Auto-Healing Proativo (a cada 25 segundos)
        // Garante que nenhuma instância que deveria estar conectada permaneça offline/órfã
        setInterval(async () => {
            try {
                const isLocalDev = process.env.DISABLE_AUTO_START_SESSIONS === 'true' || process.env.IS_LOCAL_DEV === 'true';
                if (isLocalDev) return;

                const { data: dbInstances, error } = await supabase
                    .from('whatsapp_instances')
                    .select('id, tenant_id, status, assigned_node_id, lease_until, updated_at')
                    .in('status', ['connected', 'reconnecting', 'connecting']);

                if (error || !dbInstances || dbInstances.length === 0) return;

                const now = Date.now();
                const currentNodeId = String(NODE_ID).trim();
                const isProductionMaster = currentNodeId === 'production-worker' || (process.env.APP_ENV || '').toLowerCase() === 'production';

                let revivedInThisCycle = 0;
                const MAX_HEAL_PER_CYCLE = 4; // Protege o pool de conexões HTTP/DB do Supabase permitindo curar lotes maiores

                for (const inst of dbInstances) {
                    if (revivedInThisCycle >= MAX_HEAL_PER_CYCLE) {
                        break;
                    }

                    // Isolamento de nó: Se este worker for Alpha, só pode auto-curar instâncias de homologação autorizadas
                    if (!isInstanceAllowedForNode(inst.id, inst.tenant_id)) {
                        continue;
                    }

                    // Sincroniza em tempo real o tenantId na sessão ativa caso a instância tenha sido vinculada/migrada de empresa
                    if (inst.tenant_id && this.sessions.has(inst.id)) {
                        const liveSession = this.sessions.get(inst.id);
                        if (liveSession && liveSession.tenantId !== inst.tenant_id) {
                            console.log(`[SessionManager] Sincronizando tenantId da sessão ativa ${inst.id}: ${liveSession.tenantId} -> ${inst.tenant_id}`);
                            liveSession.tenantId = inst.tenant_id;
                        }
                    }

                    const hasSessionInRam = this.sessions.has(inst.id);
                    const sessionData = this.sessions.get(inst.id);
                    const sessionCreatedAt = sessionData?.createdAt || 0;
                    const isYoungSession = (now - sessionCreatedAt < 45000); // Não interfere em sockets em processo inicial de handshake/pre-keys
                    const sock = sessionData?.sock;
                    const ws = sock?.ws;
                    const rawState = ws?.socket?.readyState;
                    const isConnecting = this.isConnectingStateActive(inst.id) || (ws && (ws.isConnecting || rawState === 0));
                    const hasActiveTimer = this.reconnectingTimers.has(inst.id) || this.reconnectTimeouts.has(inst.id) || this.conflictTimeouts.has(inst.id);
                    const conflictCount = this.conflictAttempts.get(inst.id) || 0;
                    const isWsOpen = isTransportOpen(sock);

                    const leaseExpiry = inst.lease_until ? new Date(inst.lease_until).getTime() : 0;
                    const isLeaseExpired = !inst.lease_until || (leaseExpiry < now);
                    const isAssignedToThisNode = inst.assigned_node_id === currentNodeId;
                    const assignedNodeId = inst.assigned_node_id ? String(inst.assigned_node_id).trim() : null;

                    const isHomologInstance = HOMOLOG_ALLOWED_INSTANCES.includes(inst.id);
                    const isNonProductionRemote = assignedNodeId && (
                        assignedNodeId.includes('alpha') ||
                        assignedNodeId.includes('staging') ||
                        assignedNodeId.includes('local') ||
                        assignedNodeId.startsWith('worker-local')
                    );
                    const isMasterTakeover = isProductionMaster && isNonProductionRemote && !isHomologInstance;

                    // Se a instância pertence ativamente a outro nó com lease válido (e não é Master Takeover), não concorre
                    if (assignedNodeId && !isAssignedToThisNode && !isLeaseExpired && !isMasterTakeover) {
                        continue;
                    }

                    const lastHeal = this.autoHealingCooldowns.get(inst.id) || 0;
                    const lastCooldown = this.reconnectingCoolingDown.get(inst.id) || 0;
                    const failCount = this.autoHealingFailures.get(inst.id) || 0;

                    // Backoff defensivo: 3 minutos após 3+ falhas, ou 45s entre tentativas normais
                    const requiredHealInterval = failCount >= 3 ? 3 * 60000 : 45000;
                    if (now - lastHeal < requiredHealInterval || now - lastCooldown < 35000) {
                        continue;
                    }

                    // Se a instância já está conectando, em handshake inicial (< 45s), em período de backoff agendado ou atingiu limite de conflito, não interfere
                    if (isYoungSession || isConnecting || hasActiveTimer || conflictCount >= 3) {
                        continue;
                    }

                    if (connectionNeedsProtection(getConnectionDiagnostics(inst.id), {
                        hasSession: hasSessionInRam, wsOpen: isWsOpen,
                        starting: isConnecting, reconnecting: hasActiveTimer
                    })) continue;

                    if (hasSessionInRam && isWsOpen) {
                        continue;
                    }

                    // CORREÇÃO DE FALSO POSITIVO ('connected' sem socket aberto na RAM após janelas de cooldown):
                    const isTrulyOrphaned = !hasSessionInRam && !isConnecting && !hasActiveTimer && (isAssignedToThisNode || (!inst.lease_until || (now - leaseExpiry > 180000)));
                    if (inst.status === 'connected' && isTrulyOrphaned) {
                        console.log(`[SessionManager/AutoHealing] Instância ${inst.id} constava como 'connected' no banco mas está sem sessão ativa na RAM. Sincronizando status para 'connecting'...`);
                        inst.status = 'connecting';
                        try {
                            await supabase.from('whatsapp_instances')
                                .update({
                                    status: 'connecting',
                                    last_error: 'Conexão interrompida. Reconectando automaticamente...',
                                    updated_at: new Date().toISOString()
                                })
                                .eq('id', inst.id);
                        } catch (_) {}
                    }

                    // Se a instância está na RAM deste nó mas WS está fechado, valida se não é apenas uma oscilação recente
                    if (hasSessionInRam && !isWsOpen) {
                        const lastDisconn = sessionData?.lastDisconnectedAt ? new Date(sessionData.lastDisconnectedAt).getTime() : 0;
                        if ((now - lastDisconn < 45000) || hasActiveTimer || isConnecting) {
                            continue;
                        }
                        // Sessão zumbi na RAM (sem timers ativos e sem WS aberto há mais de 45s)
                        console.log(`[SessionManager/AutoHealing] 🧹 Reciclando sessão zumbi na RAM para ${inst.id} antes de restaurar conexão...`);
                        await this.destroyExistingSession(inst.id, 'auto_healing_stale_ws');
                    }

                    // Se a instância não está ativa na RAM deste nó e (está atribuída a este nó OU o lease expirou OU é Master Takeover)
                    if (isAssignedToThisNode || isLeaseExpired || isMasterTakeover) {
                        // Se o status no banco for 'connecting' ou 'reconnecting', verifica se há credenciais autenticadas reais salvas
                        if (inst.status === 'connecting' || inst.status === 'reconnecting') {
                            const credsExist = await this.hasValidSavedCredentials(inst.id);

                            if (!credsExist) {
                                // Instância sem credenciais autenticadas está em processo inicial de pareamento manual (QR Code).
                                // O AutoHealing em background NÃO deve recriar sessão repetidamente para não gerar loops de QR refs expirados.
                                const timeSinceUpdate = inst.updated_at ? (now - new Date(inst.updated_at).getTime()) : Infinity;
                                if (timeSinceUpdate > 60000 && !hasSessionInRam) {
                                    console.log(`[SessionManager/AutoHealing] Instância ${inst.id} sem credenciais autenticadas em '${inst.status}' há mais de 1m. Marcando como 'disconnected'.`);
                                    try {
                                        await supabase.from('whatsapp_instances').update({
                                            status: 'disconnected',
                                            qr_code: null,
                                            pairing_code: null,
                                            assigned_node_id: null,
                                            lease_until: null,
                                            last_error: 'Aguardando leitura de QR Code. Clique em Conectar para iniciar.'
                                        }).eq('id', inst.id);
                                    } catch (_) {}
                                }
                                continue;
                            }
                        }

                        revivedInThisCycle++;
                        this.autoHealingCooldowns.set(inst.id, now);
                        this.reconnectingCoolingDown.set(inst.id, now);
                        console.log(`[SessionManager/AutoHealing] 🩺 Detectada instância ${inst.id} desincronizada no nó ${currentNodeId} (RAM: ${hasSessionInRam ? 'Reciclada' : 'Ausente'}, Lease Expirado: ${isLeaseExpired}, Tentativa: ${failCount + 1}). Revivendo conexão pacífica...`);

                        this.createSession(inst.tenant_id, inst.id, false).catch(err => {
                            const newFails = (this.autoHealingFailures.get(inst.id) || 0) + 1;
                            this.autoHealingFailures.set(inst.id, newFails);
                            console.error(`[SessionManager/AutoHealing] Falha ao reviver instância ${inst.id} (falhas consecutivas: ${newFails}):`, err.message);

                            if (newFails >= 3) {
                                console.warn(`[SessionManager/AutoHealing] ⚠️ Instância ${inst.id} falhou 3 vezes seguidas no auto-healing. Marcando disconnected no banco.`);
                                supabase
                                    .from('whatsapp_instances')
                                    .update({
                                        status: 'disconnected',
                                        last_error: 'Desconectada (falha repetida na auto-recuperação da sessão. Clique em Reconectar)',
                                        assigned_node_id: null,
                                        lease_until: null,
                                        updated_at: new Date().toISOString()
                                    })
                                    .eq('id', inst.id)
                                    .then(() => {}, () => {});
                                eventProcessor.handleConnectionUpdate(inst.tenant_id, inst.id, {
                                    connection: 'close',
                                    status: 'disconnected',
                                    lastDisconnect: { error: { message: 'Desconectada após tentativas de auto-recuperação', output: { statusCode: 408 } } }
                                }).catch(() => {});
                            }
                        });

                        // Espaçamento defensivo entre inicializações no mesmo ciclo para evitar concorrência no gateway
                        await new Promise(r => setTimeout(r, 2000));
                    }
                }
            } catch (healErr) {
                console.error('[SessionManager/AutoHealing] Erro no ciclo de auto-healing:', healErr.message);
            }
        }, 25000).unref?.();

        // Limpeza periódica preventiva de locks órfãos/expirados no banco de dados (a cada 60s)
        setInterval(async () => {
            try {
                const isLocalDev = process.env.DISABLE_AUTO_START_SESSIONS === 'true' || process.env.IS_LOCAL_DEV === 'true';
                if (isLocalDev) return;

                const now = new Date().toISOString();
                const expiredThreshold = new Date(Date.now() - 180000).toISOString();
                await supabase
                    .from('whatsapp_instances')
                    .update({
                        assigned_node_id: null,
                        lease_until: null,
                        updated_at: now
                    })
                    .lt('lease_until', expiredThreshold)
                    .eq('assigned_node_id', NODE_ID);
            } catch (errClean) {}
        }, 60000).unref?.();
    }

    isSocketOpen(sock) {
        return isSocketOpen(sock);
    }

    getLiveTenantId(instanceId, fallbackTenantId) {
        const live = this.sessions.get(instanceId)?.tenantId;
        if (live && live !== '00000000-0000-0000-0000-000000000000') {
            return live;
        }
        return live || fallbackTenantId;
    }

    isConnectingStateActive(instanceId, maxAgeMs = 45000) {
        if (!instanceId || !this.connectingState.has(instanceId)) {
            return false;
        }
        const startedAt = this.connectingStateStartedAt.get(instanceId) || 0;
        const ageMs = startedAt > 0 ? (Date.now() - startedAt) : 0;
        if (ageMs > maxAgeMs) {
            console.log(`[SessionManager] Evictando connectingState órfão/travado (${ageMs}ms > ${maxAgeMs}ms) para a instância ${instanceId}.`);
            this.connectingState.delete(instanceId);
            this.connectingStateStartedAt.delete(instanceId);
            this.inProgressLocks.delete(instanceId);
            this.instanceMutexes.delete(instanceId);
            this.instanceMutexStartedAt.delete(instanceId);
            return false;
        }
        return true;
    }

    async runWithInstanceMutex(instanceId, action) {
        if (!instanceId) return action();

        // Verificação de reentrância: se o contexto assíncrono atual já detém o mutex desta instância, executa direto
        const activeLocks = instanceMutexStorage.getStore();
        if (activeLocks && activeLocks.has(instanceId)) {
            return action();
        }

        const mutexStartedAt = this.instanceMutexStartedAt.get(instanceId) || 0;
        if (this.instanceMutexes.has(instanceId) && mutexStartedAt > 0 && (Date.now() - mutexStartedAt > 35000)) {
            console.log(`[SessionManager] Evictando instanceMutex órfão/travado (> 35s) para a instância ${instanceId}.`);
            this.instanceMutexes.delete(instanceId);
            this.instanceMutexStartedAt.delete(instanceId);
        }

        if (!this.instanceMutexes.has(instanceId)) {
            this.instanceMutexes.set(instanceId, Promise.resolve());
        }
        const currentPromise = this.instanceMutexes.get(instanceId);
        let release;
        const nextPromise = new Promise(resolve => { release = resolve; });
        this.instanceMutexes.set(instanceId, nextPromise);
        this.instanceMutexStartedAt.set(instanceId, Date.now());

        let waitTimer = null;
        try {
            await Promise.race([
                currentPromise,
                new Promise(resolve => {
                    waitTimer = setTimeout(resolve, 35000);
                })
            ]);
        } catch (e) {} finally {
            if (waitTimer) clearTimeout(waitTimer);
        }

        const nextStore = new Set(activeLocks || []);
        nextStore.add(instanceId);
        this.instanceMutexStartedAt.set(instanceId, Date.now());

        let actionTimer = null;
        try {
            return await Promise.race([
                instanceMutexStorage.run(nextStore, () => action()),
                new Promise((_, reject) => {
                    actionTimer = setTimeout(() => reject(new Error(`Timeout no mutex de inicialização da instância ${instanceId} (120s)`)), 120000);
                })
            ]);
        } finally {
            if (actionTimer) clearTimeout(actionTimer);
            release();
            if (this.instanceMutexes.get(instanceId) === nextPromise) {
                this.instanceMutexes.delete(instanceId);
                this.instanceMutexStartedAt.delete(instanceId);
            }
        }
    }

    async destroyExistingSession(instanceId, reason = 'reconnect') {
        this.clearWatchdog(instanceId);
        this.reconnectingCoolingDown.set(instanceId, Date.now());

        if (this.reconnectingTimers.has(instanceId)) {
            clearTimeout(this.reconnectingTimers.get(instanceId));
            this.reconnectingTimers.delete(instanceId);
        }
        if (this.reconnectTimeouts.has(instanceId)) {
            clearTimeout(this.reconnectTimeouts.get(instanceId));
            this.reconnectTimeouts.delete(instanceId);
        }
        if (this.conflictTimeouts.has(instanceId)) {
            clearTimeout(this.conflictTimeouts.get(instanceId));
            this.conflictTimeouts.delete(instanceId);
        }

        const existing = this.sessions.get(instanceId);
        this.sessions.delete(instanceId);
        this.authenticatedSessions.delete(instanceId);
        this.pairingPendingSync.delete(instanceId);

        if (existing && existing.sock) {
            const sock = existing.sock;
            const safeReasonLog = String(reason || 'reconnect').replace(/errored/gi, 'closed').replace(/error/gi, 'status');
            console.log(`[SessionManager] Desativando e destruindo socket anterior para ${instanceId} (motivo: ${safeReasonLog})...`);
            try {
                if (sock.ev && typeof sock.ev.removeAllListeners === 'function') {
                    sock.ev.removeAllListeners();
                }
            } catch (e) {}

            try {
                if (sock.ws) {
                    if (typeof sock.ws.removeAllListeners === 'function') {
                        sock.ws.removeAllListeners();
                    }
                    if (typeof sock.ws.on === 'function') {
                        sock.ws.on('error', () => {});
                    }
                    if (sock.ws.readyState === 1) { // OPEN
                        try { sock.ws.close(); } catch (e) {}
                    } else if (sock.ws.readyState === 0) { // CONNECTING
                        if (typeof sock.ws.terminate === 'function') {
                            try { sock.ws.terminate(); } catch (e) {}
                        } else {
                            try { sock.ws.close(); } catch (e) {}
                        }
                    }
                    if (typeof sock.ws.terminate === 'function' && sock.ws.readyState !== 3) {
                        try { sock.ws.terminate(); } catch (tErr) {}
                    }
                }
            } catch (e) {}

            try {
                if (sock.end && typeof sock.end === 'function') {
                    sock.end();
                }
            } catch (e) {}
        }

        try {
            await flushPendingWrites(instanceId);
        } catch (e) {}

        const reasonStr = String(reason || '').toLowerCase();
        const shouldWipeKeyCache =
            reasonStr === 'explicit_logout' ||
            reasonStr === 'qr_timeout' ||
            reasonStr === 'closesession' ||
            reasonStr.includes('bad_session') ||
            reasonStr.includes('bad session') ||
            reasonStr.includes('401');

        if (shouldWipeKeyCache) {
            clearInstanceMemoryCache(instanceId);
        }
    }

    async acquireSessionLock(instanceId, force = false) {
        if (!isInstanceAllowedForNode(instanceId)) {
            const currentNodeId = String(NODE_ID).trim();
            const msg = `Instância ${instanceId} não pertence ao escopo deste nó (${currentNodeId}). Preservando isolamento.`;
            console.log(`[SessionManager/Lock] ${msg}`);
            throw new Error(msg);
        }

        const maxLockAttempts = 4;
        const currentNodeId = String(NODE_ID).trim();

        for (let attempt = 1; attempt <= maxLockAttempts; attempt++) {
            const { data: inst, error } = await retryWithBackoff(() =>
                supabase
                    .from('whatsapp_instances')
                    .select('id, tenant_id, assigned_node_id, lease_until, status, monitoring_until, settings, updated_at')
                    .eq('id', instanceId)
                    .single()
            );

            if (error) {
                throw new Error(`Falha de comunicação com o Supabase ao verificar lock da instância ${instanceId}: ${error.message || error}`);
            }
            if (!inst) {
                throw new Error(`Instância ${instanceId} não encontrada no banco de dados.`);
            }

            const assignedNodeId = inst.assigned_node_id ? String(inst.assigned_node_id).trim() : null;
            const lastUpdated = inst.updated_at ? new Date(inst.updated_at) : null;
            const timeSinceLastUpdate = lastUpdated ? (Date.now() - lastUpdated.getTime()) : Infinity;
            const leaseExpiry = inst.lease_until ? new Date(inst.lease_until) : null;
            const isLeaseActive = leaseExpiry && leaseExpiry > new Date();

            const isExplicitlyDeadStatus = ['offline', 'paused', 'disconnected', 'bad_session', 'logged_out'].includes(inst.status);
            const isStaleWorker = timeSinceLastUpdate > 30000;
            const isDeadInterim = (inst.status !== 'connected' && inst.status !== 'connected_local') && (timeSinceLastUpdate > 15000);

            // Precedência de Produção: Se o nó atual for Produção (production-worker ou APP_ENV=production)
            // e o nó detentor do lock for homologação/staging/alpha ou worker local,
            // o nó de produção DEVE assumir o lock IMEDIATAMENTE (Master Takeover)!
            const isHomologInstance = HOMOLOG_ALLOWED_INSTANCES.includes(instanceId);
            const isNonProductionOwner = assignedNodeId && (
                assignedNodeId.includes('alpha') ||
                assignedNodeId.includes('staging') ||
                assignedNodeId.includes('local') ||
                assignedNodeId.startsWith('worker-local')
            );
            const isProductionMaster = currentNodeId === 'production-worker' || (process.env.APP_ENV || '').toLowerCase() === 'production';
            const isMasterTakeover = isProductionMaster && isNonProductionOwner && (!isHomologInstance || !isLeaseActive);

            const isAlphaWorker = currentNodeId.includes('alpha') || (process.env.APP_ENV || '').toLowerCase() === 'alpha';
            const isProductionOwner = assignedNodeId && (assignedNodeId === 'production-worker' || assignedNodeId.includes('prod'));

            // Reconhecer se o lock já pertence ao nó atual ou ao mesmo cluster
            const isSameNodeOwner = Boolean(
                assignedNodeId && (
                    assignedNodeId === currentNodeId ||
                    (isAlphaWorker && (assignedNodeId === 'alpha-worker' || assignedNodeId.includes('alpha'))) ||
                    (isProductionMaster && (assignedNodeId === 'production-worker' || assignedNodeId.includes('prod')))
                )
            );

            // Permite assumir o lock se:
            // 1. Forçado explicitamente (force)
            // 2. Precedência de Produção (isMasterTakeover)
            // 3. Não possui nó atribuído
            // 4. Já pertence ao nó atual ou mesmo cluster (isSameNodeOwner)
            // 5. O lease expirou
            // 6. O status é explicitamente inativo
            // 7. O worker proprietário está sem heartbeat há mais de 30s
            // 8. Última tentativa de backoff atingida e o nó não está com heartbeat recente (< 20s) E não é Alpha tentando roubar Produção
            const isOtherHeartbeatFresh = assignedNodeId && !isSameNodeOwner && isLeaseActive && timeSinceLastUpdate <= 20000;
            const canTakeover = force || isMasterTakeover || !assignedNodeId || isSameNodeOwner || !isLeaseActive || isExplicitlyDeadStatus || isStaleWorker || isDeadInterim || (attempt === maxLockAttempts && !isOtherHeartbeatFresh && (!isAlphaWorker || !isProductionOwner));

            if (canTakeover) {
                const leaseUntil = new Date(Date.now() + 45000).toISOString();
                const updatedAt = new Date().toISOString();
                const existingSock = this.sessions.get(instanceId)?.sock;
                const isActuallyOpenInRam = Boolean(existingSock && isSocketOpen(existingSock) && this.authenticatedSessions.has(instanceId));
                const nextStatus = (isActuallyOpenInRam && (inst.status === 'connected' || inst.status === 'connected_local')) ? inst.status : 'connecting';

                let updateQuery = supabase
                    .from('whatsapp_instances')
                    .update({
                        assigned_node_id: currentNodeId,
                        lease_until: leaseUntil,
                        status: nextStatus,
                        updated_at: updatedAt
                    })
                    .eq('id', instanceId);

                // Atomicidade compare-and-swap: se não for force nem takeover de produção,
                // assegura que o registro ainda tem a posse esperada (nó nulo ou nó que lemos)
                // Se já pertence ao mesmo nó/cluster (isSameNodeOwner), não restringe CAS desnecessariamente
                if (!force && !isMasterTakeover && !isSameNodeOwner) {
                    if (assignedNodeId) {
                        updateQuery = updateQuery.eq('assigned_node_id', assignedNodeId);
                    } else {
                        updateQuery = updateQuery.is('assigned_node_id', null);
                    }
                }

                const { data: updatedInst, error: updateErr } = await retryWithBackoff(() => updateQuery.select().maybeSingle());

                if (updateErr) {
                    console.warn(`[SessionManager/Lock] Erro ao gravar lock para ${instanceId}:`, updateErr.message);
                } else if (updatedInst && updatedInst.assigned_node_id === currentNodeId) {
                    console.log(`[SessionManager/Lock] ✅ Lock adquirido com sucesso para instância ${instanceId} no nó ${currentNodeId} (lease até ${leaseUntil}).`);
                    return updatedInst;
                } else {
                    // Valida se o nó detentor do lock já é o próprio currentNodeId (corrida intra-nó / concorrência paralela)
                    const { data: currentOwner } = await supabase.from('whatsapp_instances').select('assigned_node_id, lease_until, status').eq('id', instanceId).maybeSingle().then(r => r, () => ({ data: null }));
                    if (currentOwner && currentOwner.assigned_node_id === currentNodeId) {
                        console.log(`[SessionManager/Lock] ✅ Lock já assegurado no nó ${currentNodeId} por requisição concorrente para instância ${instanceId}.`);
                        return currentOwner;
                    }
                    console.warn(`[SessionManager/Lock] ⚠️ Disputa de lock detectada para instância ${instanceId}. Nó '${currentOwner?.assigned_node_id || 'desconhecido'}' assumiu a posse concorrentemente. Recuando.`);
                }
            }

            // Se for a última tentativa e o outro nó for Produção legítima com heartbeat super ativo (< 20s), informa e preserva
            if (attempt === maxLockAttempts) {
                if (inst.status === 'connected' && assignedNodeId && !isSameNodeOwner && timeSinceLastUpdate <= 20000 && !force) {
                    if (isAlphaWorker && isProductionOwner) {
                        console.log(`[SessionManager/Lock/Alpha] Instância ${instanceId} pertence ao nó de produção ${assignedNodeId}. O nó Alpha não interferirá.`);
                        throw new Error(`Instância ${instanceId} pertence ao nó de produção ${assignedNodeId}`);
                    }
                    if (isProductionMaster && isHomologInstance && isNonProductionOwner) {
                        console.log(`[SessionManager/Lock/Produção] Instância de homologação ${instanceId} está sob controle ativo do nó de testes ${assignedNodeId}. Preservando.`);
                        throw new Error(`Instância ${instanceId} pertence ao ambiente de testes (${assignedNodeId})`);
                    }
                    console.log(`[SessionManager/Lock] Instância ${instanceId} está ativamente conectada no nó ${assignedNodeId} (heartbeat há ${Math.round(timeSinceLastUpdate / 1000)}s). Preservando propriedade exclusiva para evitar conflito.`);
                    throw new Error(`Instância ${instanceId} possui lock ativo e saudável no nó ${assignedNodeId}`);
                }
                throw new Error(`Não foi possível adquirir lock para a instância ${instanceId} após ${maxLockAttempts} tentativas.`);
            }

            const backoffMs = attempt * 2000;
            const remainingLease = leaseExpiry ? Math.max(0, Math.round((leaseExpiry.getTime() - Date.now()) / 1000)) : 0;
            console.log(`[SessionManager/Lock] Aguardando liberação do lock da instância ${instanceId} (nó atual: ${assignedNodeId || 'nenhum'}, heartbeat há ${Math.round(timeSinceLastUpdate / 1000)}s, lease restante: ${remainingLease}s, tentativa ${attempt}/${maxLockAttempts}) em ${backoffMs / 1000}s...`);
            await new Promise(r => setTimeout(r, backoffMs));
        }

        throw new Error(`Não foi possível adquirir lock para a instância ${instanceId} após ${maxLockAttempts} tentativas.`);
    }

    async releaseSessionLock(instanceId, setOffline = false, errorMessage = null) {
        console.log(`[SessionManager/Lock] Liberando lock da instância ${instanceId} no nó ${NODE_ID}...`);
        const updatePayload = {
            assigned_node_id: null,
            lease_until: null,
            updated_at: new Date().toISOString()
        };
        if (setOffline) {
            updatePayload.status = 'offline';
        }
        if (errorMessage !== null) {
            updatePayload.last_error = errorMessage;
            updatePayload.last_disconnected_at = new Date().toISOString();
        }
        return await retryWithBackoff(() =>
            supabase.from('whatsapp_instances')
                .update(updatePayload)
                .eq('id', instanceId)
        );
    }

    async runWithGlobalInitSlot(instanceId, fn) {
        if (this.activeInitSlots < this.maxConcurrentInits) {
            this.activeInitSlots++;
        } else {
            await new Promise((resolve) => {
                const safetyTimer = setTimeout(() => {
                    const idx = this.initSlotQueue.indexOf(wake);
                    if (idx !== -1) this.initSlotQueue.splice(idx, 1);
                    this.activeInitSlots++;
                    resolve();
                }, 75000);
                const wake = () => {
                    clearTimeout(safetyTimer);
                    resolve();
                };
                this.initSlotQueue.push(wake);
            });
        }

        let initTimeout = null;
        try {
            return await Promise.race([
                fn(),
                new Promise((_, reject) => {
                    initTimeout = setTimeout(() => {
                        reject(new Error(`Timeout ao inicializar sessão Baileys para ${instanceId} (45s)`));
                    }, 45000);
                })
            ]);
        } finally {
            if (initTimeout) clearTimeout(initTimeout);
            if (this.initSlotQueue.length > 0) {
                const nextWake = this.initSlotQueue.shift();
                nextWake();
            } else {
                this.activeInitSlots = Math.max(0, this.activeInitSlots - 1);
            }
        }
    }

    async startSession(tenantId, instanceId, force = false) {
        return this.createSession(tenantId, instanceId, force);
    }

    async createSession(tenantId, instanceId, force = false) {
        if (!isInstanceAllowedForNode(instanceId, tenantId)) {
            console.log(`[SessionManager] Instância ${instanceId} não pertence ao escopo deste nó (${NODE_ID}). Inicialização ignorada pacificamente.`);
            return null;
        }

        // 1. Se já há uma Promise de inicialização em andamento para esta instância, reutiliza diretamente
        if (!force && this.isConnectingStateActive(instanceId, 45000)) {
            console.log(`[SessionManager] Sessão ${instanceId} já está em processo de conexão ativo. Reutilizando Promise em andamento.`);
            return this.connectingState.get(instanceId);
        }

        if (force) {
            this.isConnectingStateActive(instanceId, 20000);
        }

        return this.runWithInstanceMutex(instanceId, async () => {
            if (this.reconnectingTimers.has(instanceId)) {
                const timer = this.reconnectingTimers.get(instanceId);
                clearTimeout(timer);
                this.reconnectingTimers.delete(instanceId);
                console.log(`[SessionManager] Antecipando/limpando timer de reconexão pendente para a instância ${instanceId}.`);
            }

            if (this.sessions.has(instanceId) && !force) {
                const existingSession = this.sessions.get(instanceId);
                const existingSock = existingSession?.sock;
                if (existingSock && isSocketOpen(existingSock)) {
                    console.log(`[SessionManager] Sessão ${instanceId} já estava saudável em memória.`);
                    return existingSock;
                }

                // Se o socket existe, foi criado recentemente (< 25s) e o WebSocket está em processo de conexão/handshake,
                // NÃO destruímos nem recriamos para evitar loop de socket thrashing
                const ageMs = Date.now() - (existingSession?.createdAt || 0);
                const ws = existingSock?.ws;
                const isStillConnecting = ws && !ws.isClosed && !ws.isClosing && (ws.isConnecting || ws.socket?.readyState === 0 || ws.socket?.readyState === 1);
                if (ageMs < 25000 && isStillConnecting) {
                    console.log(`[SessionManager] Sessão ${instanceId} está em processo ativo de conexão/handshake (${ageMs}ms). Aguardando estabilização sem recriar socket.`);
                    try {
                        await waitForSocketOpen(existingSock, 3500);
                        if (isSocketOpen(existingSock)) return existingSock;
                    } catch (e) {
                        console.log(`[SessionManager] Handshake transitório em andamento para ${instanceId} (${e.message}). Prosseguindo de forma não-bloqueante.`);
                    }
                }
            }

            if (this.isConnectingStateActive(instanceId, force ? 20000 : 45000)) {
                console.log(`[SessionManager] Sessão ${instanceId} já está em processo de conexão. Reutilizando Promise em andamento.`);
                return this.connectingState.get(instanceId);
            }

            console.log(`[SessionManager] Iniciando sessão para Instance: ${instanceId} | Tenant: ${tenantId} | Force: ${force}`);

            const promise = instanceMutexStorage.exit(() =>
                this.runWithGlobalInitSlot(instanceId, () => this._createSessionInner(tenantId, instanceId, force))
            );
            this.connectingState.set(instanceId, promise);
            this.connectingStateStartedAt.set(instanceId, Date.now());
            const autoEvictTimer = setTimeout(() => {
                if (this.connectingState.get(instanceId) === promise) {
                    this.connectingState.delete(instanceId);
                    this.connectingStateStartedAt.delete(instanceId);
                    this.inProgressLocks.delete(instanceId);
                }
            }, 45000);
            
            try {
                return await promise;
            } finally {
                clearTimeout(autoEvictTimer);
                if (this.connectingState.get(instanceId) === promise) {
                    this.connectingState.delete(instanceId);
                    this.connectingStateStartedAt.delete(instanceId);
                }
                this.inProgressLocks.delete(instanceId);
            }
        });
    }

    async _createSessionInner(tenantId, instanceId, force = false) {
        try {
            // Destrói qualquer socket anterior e aguarda descarregar chaves pendentes
            await this.destroyExistingSession(instanceId, force ? 'force_recreate' : 'create');

            // Adquire atomicamente o lock/lease distribuído no Supabase
            const currentInstance = await this.acquireSessionLock(instanceId, force);
            if (currentInstance?.tenant_id && currentInstance.tenant_id !== '00000000-0000-0000-0000-000000000000') {
                tenantId = currentInstance.tenant_id;
            } else if (currentInstance?.tenant_id && !tenantId) {
                tenantId = currentInstance.tenant_id;
            }

            // Health Check de IP Geográfico
            try {
                await this.assertBrazilianEgress(tenantId, instanceId);
            } catch (ipErr) {
                console.error(`[SessionManager] Falha no health check de IP para instância ${instanceId}:`, ipErr.message);
                await this.releaseSessionLock(instanceId, true, `Conexão bloqueada: IP de saída inválido.`);
                throw ipErr;
            }

            const isPairing = this.pairingInProgress.has(instanceId);
            const { state, saveCreds } = await useSupabaseAuthState(tenantId, instanceId, isPairing);
            const wasAuthenticatedOnBoot = !isPairing && Boolean(state?.creds?.me?.id || state?.creds?.me?.jid);
            const { version, isLatest } = await getCachedBaileysVersion();
            
            console.log(`[SessionManager] Usando WA v${version.join('.')}, isLatest: ${isLatest}`);

            // workaround for pure ESM makeWASocket if it's default exported vs destructured
            const createSocket = makeWASocket.default ? makeWASocket.default : makeWASocket;

            const msgRetryCounterCache = {
                store: new Map(),
                get(k) { return this.store.get(k); },
                set(k, v) { this.store.set(k, v); },
                del(k) { this.store.delete(k); },
                flushAll() { this.store.clear(); }
            };

            const sock = createSocket({
                version,
                logger: this.logger.child({ instanceId }),
                printQRInTerminal: false,
                auth: state,
                browser: Browsers.ubuntu('Chrome'),
                generateHighQualityLinkPreview: true,
                syncFullHistory: false,
                fireInitQueries: true,
                markOnlineOnConnect: true,
                emitOwnEvents: true,
                connectTimeoutMs: 90000,
                keepAliveIntervalMs: 25000,
                defaultQueryTimeoutMs: 15000,
                retryRequestDelayMs: 3000,
                maxMsgRetryCount: 5, // Ativado (5 retentativas) com busca no DB e controle de cache para garantir 100% das entregas
                msgRetryCounterCache,
                shouldSyncHistoryMessage: (histNotification) => {
                    // Sempre permite mapeamentos LID essenciais (PUSH_NAME) e sync sob demanda
                    const syncType = histNotification?.syncType;
                    if (syncType === 4 || syncType === 'PUSH_NAME' || syncType === 'ON_DEMAND') {
                        return true;
                    }
                    // Em novo pareamento QR (!wasAuthenticatedOnBoot), permite INITIAL_BOOT
                    if (!wasAuthenticatedOnBoot && (syncType === 0 || syncType === 'INITIAL_BOOT')) {
                        return true;
                    }
                    const instSettings = currentInstance?.settings || {};
                    if (instSettings.sync_history === false || instSettings.is_api_only === true) {
                        return false;
                    }
                    return false;
                },
                getMessage: async (key) => this.getMessage(instanceId, key)
            });
            sock.getMessage = (key) => this.getMessage(instanceId, key);

            // Tratamento resiliente de oscilações e quedas no WebSocket (ECONNRESET, EPIPE, AggregateError, etc.)
            if (sock.ws) {
                sock.ws.on('error', (wsErr) => {
                    let errMsg = wsErr?.message || String(wsErr);
                    let innerDetails = '';
                    if (wsErr && Array.isArray(wsErr.errors)) {
                        innerDetails = wsErr.errors.map(e => e?.message || String(e)).join(' | ');
                        errMsg = `AggregateError [${innerDetails}]`;
                    }
                    const fullErrStr = `${errMsg} ${innerDetails}`.toLowerCase();
                    const isTransient = fullErrStr.includes('econnreset') || 
                                        fullErrStr.includes('epipe') || 
                                        fullErrStr.includes('etimedout') || 
                                        fullErrStr.includes('closed') || 
                                        fullErrStr.includes('keep alive') || 
                                        fullErrStr.includes('eai_again') || 
                                        fullErrStr.includes('enotfound');

                    if (isTransient) {
                        console.warn(`[SessionManager/WebSocket] Oscilação transitória de conexão no socket ${instanceId}: ${errMsg}. O ciclo de reconexão Baileys estabilizará a sessão.`);
                    } else {
                        console.error(`[SessionManager/WebSocket] Erro capturado no socket ${instanceId}: ${errMsg}`);
                    }
                });
            }

            sock.ev.on('creds.update', async () => {
                if (this.sessions.get(instanceId)?.sock !== sock) return;
                const meId = sock.user?.id || state?.creds?.me?.id || state?.creds?.me?.jid;
                const hasValidMeId = hasPairedCreds(state?.creds, sock?.user);

                if (hasValidMeId && state?.creds?.pairingCode) {
                    delete state.creds.pairingCode;
                }

                const alreadyOpen = getConnectionDiagnostics(instanceId).phase === 'connected';
                if (!wasAuthenticatedOnBoot && hasValidMeId && !alreadyOpen) connectionProgress(instanceId, { syncingKeys: true }, { hasIdentity: true, tenantId });
                await saveCreds();

                if (hasValidMeId) {
                    this.authenticatedSessions.add(instanceId);
                    const phone = String(meId).split('@')[0].split(':')[0];
                    if (phone && phone.length >= 7 && this.syncedInstancePhones.get(instanceId) !== phone) {
                        this.syncedInstancePhones.set(instanceId, phone);
                        retryWithBackoff(() => 
                            supabase.from('whatsapp_instances')
                                .update({ phone_number: phone })
                                .eq('id', instanceId)
                        ).catch(() => {
                            this.syncedInstancePhones.delete(instanceId);
                        });
                    }
                }
                // Só dispara a atualização de pareamento se a sessão NÃO estava autenticada no boot
                // e concluiu a autenticação no celular (tem meId válido agora) e NÃO está em fase inicial de geração de código
                const isCurrentlyPairing = this.pairingInProgress.has(instanceId);
                if (!wasAuthenticatedOnBoot && !alreadyOpen && hasValidMeId && !isCurrentlyPairing) {
                    const phone = String(meId).split('@')[0].split(':')[0];
                    console.log(`[SessionManager] Credenciais de pareamento registradas no celular com telefone: ${phone}. Sincronizando com o banco e o frontend.`);
                    await retryWithBackoff(() => 
                        supabase.from('whatsapp_instances')
                            .update({ phone_number: phone })
                            .eq('id', instanceId)
                    );
                    this.pairingPendingSync.set(instanceId, true);
                    await retryWithBackoff(() =>
                        supabase.from('whatsapp_instance_runtime')
                            .update({ pairing_code: 'CONNECTED_PENDING_SYNC' })
                            .eq('instance_id', instanceId)
                    );
                    await eventProcessor.handleConnectionUpdate(tenantId, instanceId, {
                        connection: 'connecting',
                        syncingKeys: true,
                        pairingSuccess: true,
                        registered: true,
                        phone
                    });
                } else if (!wasAuthenticatedOnBoot && !alreadyOpen && (this.pairingPendingSync.has(instanceId) || state?.creds?.signalIdentities)) {
                    // Pre-keys intermediárias sendo salvas durante o handshake de leitura de QR
                    eventProcessor.handleConnectionUpdate(tenantId, instanceId, {
                        connection: 'connecting',
                        syncingKeys: true
                    }).catch(() => {});
                }
            });

            sock.ev.on('connection.update', async (update) => {
                if (this.sessions.get(instanceId)?.sock !== sock) return;
                const hasValidMeId = hasPairedCreds(state?.creds, sock?.user);
                connectionProgress(instanceId, update, { hasIdentity: hasValidMeId, tenantId });
                
                if (hasValidMeId && state?.creds?.pairingCode) {
                    delete state.creds.pairingCode;
                }

                const isRealAuthConnection = update.connection === 'open' && hasValidMeId;

                if (isRealAuthConnection) {
                    this.authenticatedSessions.add(instanceId);
                    this.pairingPendingSync.delete(instanceId);
                    this.oscillationAttempts.delete(instanceId);
                    
                    // Zera contadores de tentativas ao conectar com sucesso
                    this.reconnectAttempts.delete(instanceId);
                    this.conflictAttempts.delete(instanceId);
                    this.consecutiveForbiddenAttempts.delete(instanceId);
                    this.consecutiveBadSessionAttempts.delete(instanceId);
                    this.autoHealingFailures?.delete(instanceId);
                    
                    // Atualiza status no banco e zera tentativas
                    const monitoringUntil = new Date(Date.now() + 48 * 60 * 60 * 1000).toISOString();
                    const sessionData = this.sessions.get(instanceId);
                    if (sessionData) {
                        sessionData.monitoringUntil = monitoringUntil;
                    }

                    const ownerJid = sock.user?.id || state?.creds?.me?.id || state?.creds?.me?.jid;
                    const ownerPhone = ownerJid ? String(ownerJid).split('@')[0].split(':')[0] : null;

                    const updatePayload = { 
                        status: 'connected', 
                        reconnect_attempts: 0,
                        last_connected_at: new Date().toISOString(),
                        monitoring_until: monitoringUntil,
                        last_error: null 
                    };

                    if (ownerPhone && ownerPhone.length >= 7) {
                        updatePayload.phone_number = ownerPhone;
                    }

                    supabase.from('whatsapp_instances')
                        .update(updatePayload)
                        .eq('id', instanceId)
                        .then(() => {});

                    this.logMonitoringEvent(instanceId, 'connection_established', { status: 'connected' }).catch(()=>{});

                    this.logConnectionEvent(tenantId, instanceId, 'connected', 'connected', null, null, null).catch(()=>{});
                }

                // Se update.connection for 'open' mas a sessão estiver em pareamento pendente (QR/Pairing Code),
                // trata como 'connecting' para o Realtime/Supabase
                const safeUpdate = { ...update };
                if (update.connection === 'open' && !isRealAuthConnection) {
                    safeUpdate.connection = 'connecting';
                }

                // Detecta leitura de QR Code em tempo real (Baileys emite isNewLogin no pair-success)
                if (update.isNewLogin) {
                    console.log(`[SessionManager] 📲 Escaneamento do QR Code detectado na instância ${instanceId}!`);
                    this.pairingPendingSync.set(instanceId, true);
                    safeUpdate.scanningDetected = true;
                }

                // Se a instância já possui credenciais de usuário válidas (aparelho pareado),
                // suprime qualquer evento parasita de QR Code emitido antes do handshake completo
                if (hasValidMeId && safeUpdate.qr) {
                    delete safeUpdate.qr;
                }

                if (update.connection === 'close') {
                    this.reconnectingCoolingDown.set(instanceId, Date.now());
                } else {
                    let connUpdateTimer = null;
                    try {
                        await Promise.race([
                            eventProcessor.handleConnectionUpdate(tenantId, instanceId, safeUpdate),
                            new Promise(resolve => {
                                connUpdateTimer = setTimeout(resolve, 8000);
                            })
                        ]);
                    } catch (e) {
                        console.warn(`[SessionManager] Erro não-fatal em handleConnectionUpdate (${instanceId}):`, e?.message || e);
                    } finally {
                        if (connUpdateTimer) clearTimeout(connUpdateTimer);
                    }
                }

                if (this.sessions.get(instanceId)?.sock !== sock) return;

                const { connection, lastDisconnect } = update;
                if (isRealAuthConnection) {
                    this.startWatchdog(tenantId, instanceId, sock);
                    
                    // Proteção contra duplicação de chip (mesmo número em múltiplas instâncias) e Auto-Migração de Histórico
                    const ownerJid = sock.user?.id;
                    if (ownerJid) {
                        const ownerPhone = ownerJid.split('@')[0].split(':')[0];
                        console.log(`[SessionManager] Instância ${instanceId} conectada com sucesso. Telefone: ${ownerPhone}`);
                        
                        // 1. Atualizar phone_number no banco de dados para esta instância
                        supabase.from('whatsapp_instances')
                            .update({ phone_number: ownerPhone, updated_at: new Date().toISOString() })
                            .eq('id', instanceId)
                            .then(() => {});

                        // 2. Buscar no banco outras instâncias do mesmo tenant que usam este mesmo telefone
                        supabase.from('whatsapp_instances')
                            .select('id, display_name')
                            .eq('tenant_id', tenantId)
                            .neq('id', instanceId)
                            .or(`phone_number.eq.${ownerPhone},phone_number.eq.55${ownerPhone}`)
                            .then(({ data: oldInsts }) => {
                                if (oldInsts && oldInsts.length > 0) {
                                    for (const oldInst of oldInsts) {
                                        console.log(`[SessionManager] 🔄 Detectada caixa legada "${oldInst.display_name}" (${oldInst.id}) no mesmo número (${ownerPhone}). Migrando histórico para a nova caixa ${instanceId}...`);
                                        Promise.all([
                                            supabase.from('conversations').update({ instance_id: instanceId }).eq('instance_id', oldInst.id),
                                            supabase.from('contacts').update({ instance_id: instanceId }).eq('instance_id', oldInst.id),
                                            supabase.from('messages').update({ instance_id: instanceId }).eq('instance_id', oldInst.id),
                                            supabase.from('tickets').update({ instance_id: instanceId }).eq('instance_id', oldInst.id),
                                            supabase.from('companies').update({ evolution_api_instance: instanceId }).eq('evolution_api_instance', oldInst.id)
                                        ]).then(() => {
                                            console.log(`[SessionManager] ✅ Auto-migração concluída: Histórico de "${oldInst.display_name}" (${oldInst.id}) transferido para ${instanceId}.`);
                                        }).catch(err => {
                                            console.error(`[SessionManager] Erro ao migrar dados de ${oldInst.id}:`, err.message);
                                        });
                                    }
                                }

                                // 3. Adota automaticamente conversas e mensagens órfãs do mesmo tenant (ex: caixas que foram recriadas)
                                Promise.all([
                                    supabase.from('conversations').update({ instance_id: instanceId }).eq('tenant_id', tenantId).is('instance_id', null),
                                    supabase.from('messages').update({ instance_id: instanceId }).eq('tenant_id', tenantId).is('instance_id', null)
                                ]).then(() => {}).catch(() => {});
                            });

                        // 4. Varre o cache em memória buscando outras sessões ativas com o mesmo telefone para desconectar colisão
                        for (const [otherInstanceId, otherSession] of this.sessions.entries()) {
                            if (otherInstanceId !== instanceId) {
                                const otherSock = otherSession.sock;
                                const otherOwnerJid = otherSock?.user?.id;
                                if (otherOwnerJid) {
                                    const otherOwnerPhone = otherOwnerJid.split('@')[0].split(':')[0];
                                    if (otherOwnerPhone === ownerPhone) {
                                        console.warn(`[SessionManager] ⚠️ Detetado conflito de número de telefone! A instância ${otherInstanceId} está usando o mesmo telefone ${ownerPhone} da instância ${instanceId}. Desconectando a instância ${otherInstanceId} para evitar colisões.`);
                                        
                                        try {
                                            if (otherSock.ws) {
                                                otherSock.ws.close();
                                            }
                                        } catch (wsErr) {
                                            console.error(`[SessionManager] Erro ao fechar WebSocket da instância concorrente ${otherInstanceId}:`, wsErr.message);
                                        }
                                        
                                        this.sessions.delete(otherInstanceId);
                                        
                                        // Atualiza no banco para offline para que o runtime não tente subir ela novamente automaticamente
                                        supabase.from('whatsapp_instances')
                                            .update({ 
                                                status: 'offline', 
                                                last_error: `Desconectado automaticamente porque o mesmo número de WhatsApp (${ownerPhone}) foi conectado na instância ${instanceId}. O sistema não permite conexões simultâneas no mesmo chip.` 
                                            })
                                            .eq('id', otherInstanceId)
                                            .then(({ error }) => {
                                                if (error) console.error(`[SessionManager] Erro ao atualizar status offline da outra instância ${otherInstanceId}:`, error.message);
                                            });
                                    }
                                }
                            }
                        }
                    }

                    // Limpa contadores de erros críticos transitórios imediatamente com a abertura saudável do socket
                    this.consecutiveForbiddenAttempts.delete(instanceId);
                    this.consecutiveBadSessionAttempts.delete(instanceId);
                    this.oscillationAttempts.delete(instanceId);

                    // Defer clearing reconnectAttempts until connection is stable for 3 minutes
                    if (this.reconnectTimeouts.has(instanceId)) {
                        clearTimeout(this.reconnectTimeouts.get(instanceId));
                    }
                    const recTimeout = setTimeout(() => {
                        this.reconnectAttempts.delete(instanceId);
                        this.reconnectTimeouts.delete(instanceId);
                        this.consecutiveForbiddenAttempts.delete(instanceId);
                        this.consecutiveBadSessionAttempts.delete(instanceId);
                        this.oscillationAttempts.delete(instanceId);
                        supabase.from('whatsapp_instances').update({ reconnect_attempts: 0 }).eq('id', instanceId).then(() => {});
                        console.log(`[SessionManager] Conexão estável de rede estabelecida na instância ${instanceId}. Histórico de reconexões limpo.`);
                    }, 180000); // 3 minutos
                    this.reconnectTimeouts.set(instanceId, recTimeout);
                    
                    // Defer clearing conflictAttempts until connection is stable for 5 minutes
                    if (this.conflictTimeouts.has(instanceId)) {
                        clearTimeout(this.conflictTimeouts.get(instanceId));
                    }
                    const timeout = setTimeout(() => {
                        this.conflictAttempts.delete(instanceId);
                        this.conflictTimeouts.delete(instanceId);
                        console.log(`[SessionManager] Conexão estável estabelecida na instância ${instanceId}. Histórico de conflitos limpo.`);
                    }, 300000); // 5 minutos
                    this.conflictTimeouts.set(instanceId, timeout);
                }

                if (connection === 'close') {
                    if (this.closingSessions?.has(instanceId)) {
                        console.log(`[SessionManager] Conexão da instância ${instanceId} fechada intencionalmente (closeSession). Ignorando lógica de reconexão.`);
                        this.closingSessions.delete(instanceId);
                        return;
                    }
                    
                    const status = lastDisconnect?.error?.output?.statusCode;
                    const reason = lastDisconnect?.error?.message || '';

                    const hasValidMeId = hasPairedCreds(state?.creds, sock?.user);
                    
                    if (hasValidMeId) {
                        this.authenticatedSessions.add(instanceId);
                    }

                    const isFullyAuthenticated = this.authenticatedSessions.has(instanceId) || hasValidMeId;

                    const isQrTimeout = (status === 408 || reason.toLowerCase().includes('qr refs attempts ended')) && !isFullyAuthenticated;

                    if (isQrTimeout) {
                        console.log(`[SessionManager] QR Code ou pareamento expirou por falta de leitura na instância ${instanceId}. Interrompendo loop de reconexão e limpando credenciais parciais.`);
                        await this.destroyExistingSession(instanceId, 'qr_timeout');
                        await Promise.all([
                            supabase.from('wa_auth_credentials').delete().eq('instance_id', instanceId),
                            supabase.from('wa_auth_keys').delete().eq('instance_id', instanceId),
                            supabase.from('whatsapp_instance_runtime').delete().eq('instance_id', instanceId)
                        ]).catch(() => {});

                        await retryWithBackoff(() =>
                            supabase.from('whatsapp_instances')
                                .update({ 
                                    status: 'disconnected', 
                                    qr_code: null,
                                    pairing_code: null,
                                    assigned_node_id: null,
                                    lease_until: null,
                                    last_error: 'QR Code ou código de pareamento expirou por falta de leitura. Clique em Conectar para gerar um novo.' 
                                })
                                .eq('id', instanceId)
                        );
                        this.connectionLocks?.delete?.(instanceId);
                        this.connectingSessions?.delete?.(instanceId);
                        this.inProgressLocks?.delete?.(instanceId);
                        this.connectingState?.delete?.(instanceId);
                        this.reconnectingCoolingDown.set(instanceId, Date.now() + 600000);
                        this.autoHealingCooldowns.set(instanceId, Date.now() + 600000);
                        this.autoHealingFailures.delete(instanceId);
                        return;
                    }

                    const reasonLower = (reason || '').toLowerCase();
                    const isConflict = status === 440 || status === DisconnectReason.connectionReplaced || status === 409 || reasonLower.includes('conflict') || reasonLower.includes('replaced');
                    const isAckOrTransient401 = status === 401 && (
                        isConflict ||
                        reasonLower.includes('ack') ||
                        reasonLower.includes('bad session') ||
                        reasonLower.includes('decrypt') ||
                        reasonLower.includes('closed session') ||
                        reasonLower.includes('stream errored')
                    );
                    const loggedOut = status === DisconnectReason.loggedOut && !isAckOrTransient401 && !isConflict;
                    const isBlocked12h = reasonLower.includes('blocked') || reasonLower.includes('12h') || status === 410 || status === 429;
                    const isForbidden = (status === 403 || reasonLower.includes('forbidden')) && status !== 503 && status !== 502 && status !== 504;

                    const isTransportOrWsError = 
                        status === 1006 ||
                        status === 428 ||
                        status === 408 ||
                        status === DisconnectReason.connectionClosed ||
                        status === DisconnectReason.connectionLost ||
                        status === DisconnectReason.timedOut ||
                        reasonLower.includes('websocket error') ||
                        reasonLower.includes('connection closed') ||
                        reasonLower.includes('connection lost') ||
                        reasonLower.includes('connection terminated') ||
                        reasonLower.includes('socket') ||
                        reasonLower.includes('timed out') ||
                        reasonLower.includes('timeout') ||
                        reasonLower.includes('econnreset') ||
                        reasonLower.includes('stream erased') ||
                        reasonLower.includes('stream errored');

                    const isBadSession = !isTransportOrWsError && !isConflict && (
                        reasonLower.includes('bad session') || 
                        reasonLower.includes('bad-session') || 
                        isAckOrTransient401
                    );

                    const isPairingPending = this.pairingPendingSync.has(instanceId);
                    const isRestartRequired = !isConflict && !isBadSession && (
                        status === 515 || 
                        status === 428 || 
                        status === 1006 || 
                        status === DisconnectReason.restartRequired || 
                        reasonLower.includes('restart required') || 
                        reasonLower.includes('precondition required') || 
                        reasonLower.includes('connection closed') || 
                        (reasonLower.includes('stream errored') && !reasonLower.includes('conflict'))
                    ) && (isFullyAuthenticated || isPairingPending || hasPairedCreds(state?.creds, sock?.user));

                    if (status === 405) {
                        console.warn(`[SessionManager] WhatsApp rejeitou revisão de protocolo (status 405) para ${instanceId}. Invalidando cache de versão WA Web para renovação imediata.`);
                        invalidateBaileysVersionCache();
                    }

                    const isStreamOscillation = !isConflict && !isBadSession && (
                        status === 503 || 
                        status === 502 || 
                        status === 504 || 
                        status === 408 || 
                        status === 405 || 
                        status === DisconnectReason.timedOut ||
                        status === DisconnectReason.connectionLost ||
                        reasonLower.includes('websocket error') ||
                        reasonLower.includes('timed out') ||
                        reasonLower.includes('timeout') ||
                        reasonLower.includes('connection terminated') || 
                        reasonLower.includes('connection lost') ||
                        reasonLower.includes('econnreset') ||
                        reasonLower.includes('stream erased') ||
                        reasonLower.includes('socket offline')
                    );

                    // Clear stable connection timeouts if it disconnected early
                    if (this.conflictTimeouts.has(instanceId)) {
                        clearTimeout(this.conflictTimeouts.get(instanceId));
                        this.conflictTimeouts.delete(instanceId);
                    }
                    if (this.reconnectTimeouts.has(instanceId)) {
                        clearTimeout(this.reconnectTimeouts.get(instanceId));
                        this.reconnectTimeouts.delete(instanceId);
                    }

                    this.logMonitoringEvent(instanceId, 'connection_lost', { reason: reason || `status_${status}`, status_code: status }).catch(()=>{});
                    await this.destroyExistingSession(instanceId, reason || `status_${status}`);

                    await this.logConnectionEvent(tenantId, instanceId, 'disconnected', 'close', reason || `status_${status}`, null, null);

                    const isExplicitLogout = !isConflict && (loggedOut || (status === 401 && !isAckOrTransient401 && reasonLower.includes('logged out')));

                    if (isExplicitLogout) {
                        console.log(`[SessionManager] Desconexão/Logout explícito pelo celular detectado na instância ${instanceId} (status: ${status}, reason: ${reason}). Limpando credenciais em RAM e Supabase.`);
                        await this.destroyExistingSession(instanceId, 'explicit_logout');

                        await retryWithBackoff(() => supabase.from('wa_auth_credentials').delete().eq('instance_id', instanceId));
                        await retryWithBackoff(() => supabase.from('wa_auth_keys').delete().eq('instance_id', instanceId));
                        await retryWithBackoff(() => supabase.from('whatsapp_instance_runtime').delete().eq('instance_id', instanceId));
                        
                        const nextStatus = 'logged_out';
                        const errMsg = 'Desconectado pelo celular. A sessão do WhatsApp foi encerrada no dispositivo móvel. Clique em Reconectar para vincular novamente.';

                        await this.releaseSessionLock(instanceId, true, errMsg);
                        
                        await this.logConnectionEvent(tenantId, instanceId, nextStatus, 'close', reason, null, null);

                        // Publica evento de status offline para o frontend
                        await eventProcessor.handleConnectionUpdate(tenantId, instanceId, { 
                            connection: 'close', 
                            lastDisconnect: { error: { message: errMsg, output: { statusCode: status || 401 } } } 
                        });
                    } else if (isBlocked12h && isFullyAuthenticated) {
                        console.error(`[SessionManager] Instância ${instanceId} está BLOQUEADA por 12h no WhatsApp.`);
                        this.authenticatedSessions.delete(instanceId);
                        this.reconnectAttempts.delete(instanceId);
                        
                        await retryWithBackoff(() =>
                            supabase.from('whatsapp_instances')
                                .update({ 
                                    status: 'blocked_12h',
                                    safety_mode: true,
                                    assigned_node_id: null,
                                    lease_until: null,
                                    block_until: new Date(Date.now() + 12 * 60 * 60 * 1000).toISOString(),
                                    last_error: 'Sua conta de WhatsApp foi suspensa temporariamente por 12h. O sistema bloqueou novas tentativas de reconexão e envios para proteger o seu chip.',
                                    last_disconnected_at: new Date().toISOString(),
                                    last_disconnect_reason: 'blocked_12h'
                                })
                                .eq('id', instanceId)
                        );

                        await this.logConnectionEvent(tenantId, instanceId, 'blocked_12h_detected', 'blocked_12h', reason, null, null);

                        await eventProcessor.handleConnectionUpdate(tenantId, instanceId, { 
                            connection: 'close', 
                            lastDisconnect: { error: { output: { statusCode: 410 } } } 
                        });
                    } else if (isConflict) {
                        const isLocal = process.env.DISABLE_AUTO_START_SESSIONS === 'true' || process.env.IS_LOCAL_DEV === 'true';
                        const currentNodeId = String(NODE_ID).trim();
                        const isAlphaWorker = currentNodeId.includes('alpha') || (process.env.APP_ENV || '').toLowerCase() === 'alpha';

                        // Se o nó atual for Alpha e houver concorrência com a Produção, Nó Alpha cede pacificamente
                        if (isAlphaWorker) {
                            const { data: dbInst } = await retryWithBackoff(() =>
                                supabase.from('whatsapp_instances')
                                    .select('assigned_node_id, lease_until, updated_at')
                                    .eq('id', instanceId)
                                    .maybeSingle()
                            );
                            const remoteNode = dbInst?.assigned_node_id ? String(dbInst.assigned_node_id).trim() : '';
                            const isProductionRemote = remoteNode === 'production-worker' || remoteNode.includes('prod');
                            if (isProductionRemote || !HOMOLOG_ALLOWED_INSTANCES.includes(instanceId)) {
                                console.warn(`[SessionManager] Conflito de sessão na instância ${instanceId}: Nó Alpha cedendo controle local para o nó de produção imediatamente.`);
                                await this.destroyExistingSession(instanceId, 'conflict_alpha_yield');
                                this.conflictAttempts.delete(instanceId);
                                return;
                            }
                        }

                        const cAttempts = (this.conflictAttempts.get(instanceId) || 0) + 1;
                        this.conflictAttempts.set(instanceId, cAttempts);
                        this.reconnectAttempts.delete(instanceId);

                        // Destrói o socket local completamente (desvincula eventos e fecha WS)
                        await this.destroyExistingSession(instanceId, `conflict_${status || reason}`);

                        // Verifica no banco de dados se outro nó assumiu a posse da sessão
                        const { data: dbInst } = await retryWithBackoff(() =>
                            supabase.from('whatsapp_instances')
                                .select('assigned_node_id, lease_until, updated_at, status')
                                .eq('id', instanceId)
                                .maybeSingle()
                        );

                        const remoteNodeId = dbInst?.assigned_node_id ? String(dbInst.assigned_node_id).trim() : null;
                        const isOwnedByOther = remoteNodeId && remoteNodeId !== currentNodeId;
                        const lastUp = dbInst?.updated_at ? new Date(dbInst.updated_at).getTime() : 0;
                        const isOtherActive = isOwnedByOther && (Date.now() - lastUp < 35000);

                        const isProductionMaster = currentNodeId === 'production-worker' || (process.env.APP_ENV || '').toLowerCase() === 'production';
                        const isNonProductionRemote = remoteNodeId && (remoteNodeId.includes('alpha') || remoteNodeId.includes('staging') || remoteNodeId.includes('local') || remoteNodeId.startsWith('worker-local'));
                        const isHomologInst = HOMOLOG_ALLOWED_INSTANCES.includes(instanceId);

                        // Se for instância homologada e o nó de testes estiver ativo, produção cede pacificamente
                        if (isHomologInst && isOtherActive && isNonProductionRemote) {
                            console.warn(`[SessionManager] Conflito de sessão na instância de testes ${instanceId}: Nó remoto '${remoteNodeId}' detém a posse ativa. Cedendo controle local.`);
                            this.conflictAttempts.delete(instanceId);
                            await this.destroyExistingSession(instanceId, 'conflict_yield_homolog');
                            return;
                        }

                        const isMasterTakeoverRemote = isProductionMaster && isNonProductionRemote && !isHomologInst;

                        if (isOtherActive && !isMasterTakeoverRemote) {
                            console.warn(`[SessionManager] ⚠️ Conflito de sessão na instância ${instanceId}: O nó remoto '${remoteNodeId}' assumiu a posse ativa. Cedendo controle local para evitar colisões.`);
                            this.conflictAttempts.delete(instanceId);
                            await this.destroyExistingSession(instanceId, 'conflict_yield_remote');
                            return;
                        }

                        if (cAttempts >= 3 || isLocal) {
                            console.error(`[SessionManager] ${isLocal ? 'Ambiente local detectado. Cancelando reconexão de conflito imediatamente para não concorrer com a produção.' : `Limite de conflitos de sessão atingido na instância ${instanceId} (tentativa ${cAttempts}/3). Interrompendo reconexão automática para evitar concorrência/banimento.`}`);
                            await this.destroyExistingSession(instanceId, 'conflict_limit_reached');
                            
                            if (!isLocal) {
                                await this.releaseSessionLock(
                                    instanceId, 
                                    true, 
                                    'Desconectado por conflito de sessão (Stream Errored / status 440). Outro dispositivo ou worker assumiu este número no WhatsApp. Reconexão suspensa para evitar sobrecarga. Clique em Reconectar no painel quando desejar.'
                                );
                            }
                            
                            await this.logConnectionEvent(tenantId, instanceId, 'conflict_440', 'close', reason, null, null);

                            // Publica evento de status offline para o frontend
                            await eventProcessor.handleConnectionUpdate(tenantId, instanceId, { 
                                connection: 'close', 
                                lastDisconnect: { error: { output: { statusCode: 440 } } } 
                            });
                        } else {
                            const delays = [20000, 45000, 90000];
                            const delay = delays[Math.min(cAttempts - 1, delays.length - 1)];

                            // Mantém o lease com buffer durante o backoff para evitar roubo indevido por nós concorrentes
                            await retryWithBackoff(() =>
                                supabase.from('whatsapp_instances')
                                    .update({
                                        lease_until: new Date(Date.now() + delay + 15000).toISOString(),
                                        last_disconnected_at: new Date().toISOString(),
                                        last_disconnect_reason: `conflict_backoff_${status || reason}`,
                                        updated_at: new Date().toISOString()
                                    })
                                    .eq('id', instanceId)
                                    .eq('assigned_node_id', currentNodeId)
                            ).catch(() => {});

                            console.warn(`[SessionManager] ⚠️ CONFLITO de sessão detectado na instância ${instanceId} (${reason || status}, tentativa ${cAttempts}/3). Aguardando ${delay / 1000}s de backoff antes de revalidar posse...`);
                            const timer = setTimeout(async () => {
                                this.reconnectingTimers.delete(instanceId);
                                if (!this.sessions.has(instanceId)) {
                                    // Passa force = false para respeitar lease ativo se outro worker assumiu legitimamente
                                    this.createSession(tenantId, instanceId, false).catch(err => {
                                        console.error(`[SessionManager] Erro na retentativa pós-conflito para ${instanceId}:`, err.message);
                                    });
                                }
                            }, delay);
                            this.reconnectingTimers.set(instanceId, timer);
                        }
                    } else if (isForbidden) {
                        const forbiddenCount = (this.consecutiveForbiddenAttempts.get(instanceId) || 0) + 1;
                        this.consecutiveForbiddenAttempts.set(instanceId, forbiddenCount);
                        const hasValidCreds = isFullyAuthenticated || hasPairedCreds(state?.creds, sock?.user);

                        if (forbiddenCount === 1 && hasValidCreds) {
                            console.info(`[SessionManager] Oscilação transitória 403 pós-stream na instância ${instanceId} (tentativa 1/2). Agendando auto-recuperação cautelosa em 45s...`);
                            const timer = setTimeout(() => {
                                this.reconnectingTimers.delete(instanceId);
                                if (!this.sessions.has(instanceId)) {
                                    this.createSession(tenantId, instanceId, false).catch(err => {
                                        console.warn(`[SessionManager] Aviso na retentativa cautelosa pós-403 para ${instanceId}:`, err.message);
                                    });
                                }
                            }, 45000);
                            this.reconnectingTimers.set(instanceId, timer);
                            return;
                        }

                        // 403 Forbidden persistente (>= 2 vezes): sinal claro de rejeição/bloqueio temporário pela Meta.
                        // Para proteger o chip do cliente contra ban definitivo por loops de reconexão agressivos,
                        // SUSPENDE IMEDIATAMENTE qualquer tentativa de auto-reconexão e limpa timers.
                        console.error(`[SessionManager] 🛑 Acesso proibido/restrito pelo WhatsApp (403 Forbidden) na instância ${instanceId}. Suspendendo auto-reconexão para proteção rigorosa do chip.`);
                        this.authenticatedSessions.delete(instanceId);
                        this.reconnectAttempts.delete(instanceId);
                        this.consecutiveForbiddenAttempts.delete(instanceId);
                        
                        if (this.reconnectTimeouts.has(instanceId)) {
                            clearTimeout(this.reconnectTimeouts.get(instanceId));
                            this.reconnectTimeouts.delete(instanceId);
                        }
                        if (this.reconnectingTimers.has(instanceId)) {
                            clearTimeout(this.reconnectingTimers.get(instanceId));
                            this.reconnectingTimers.delete(instanceId);
                        }
                        
                        await this.releaseSessionLock(
                            instanceId, 
                            true, 
                            'Acesso restrito ou temporariamente bloqueado pelo WhatsApp (Código 403). Conexão suspensa para proteger o chip. Gere novo QR Code para parear novamente.'
                        );

                        await this.logConnectionEvent(tenantId, instanceId, 'forbidden', 'close', reason, null, null);

                        await eventProcessor.handleConnectionUpdate(tenantId, instanceId, { 
                            connection: 'close', 
                            lastDisconnect: { error: { output: { statusCode: 403 } } } 
                        });
                        return;
                    } else if (isBadSession && isFullyAuthenticated) {
                        const consecutiveCount = (this.consecutiveBadSessionAttempts.get(instanceId) || 0) + 1;
                        this.consecutiveBadSessionAttempts.set(instanceId, consecutiveCount);

                        if (consecutiveCount < 3) {
                            console.warn(`[SessionManager] Conexão falhou com sessão corrompida temporária (badSession, tentativa ${consecutiveCount}/3) para a instância ${instanceId}. Tentando reconectar...`);
                            
                            const attempts = this.reconnectAttempts.get(instanceId) || 0;
                            const nextAttempt = attempts + 1;
                            this.reconnectAttempts.set(instanceId, nextAttempt);

                            if (nextAttempt <= 10) {
                                const delays = [15000, 30000, 60000, 120000, 300000];
                                const delay = delays[Math.min(nextAttempt - 1, delays.length - 1)];
                                console.log(`[SessionManager] Agendando reconexão após badSession para instância ${instanceId} em ${delay / 1000}s (Tentativa ${nextAttempt}/10)...`);
                                
                                const timer = setTimeout(() => {
                                    this.reconnectTimeouts.delete(instanceId);
                                    this.createSession(tenantId, instanceId, true);
                                }, delay);
                                this.reconnectTimeouts.set(instanceId, timer);
                            }
                            
                            await eventProcessor.handleConnectionUpdate(tenantId, instanceId, { 
                                connection: 'close', 
                                lastDisconnect: { error: { output: { statusCode: status } } } 
                            });
                            return;
                        }

                        console.error(`[SessionManager] Limite de tentativas consecutivas atingido para erro crítico (badSession) na instância ${instanceId}. Definindo status persistente final offline.`);
                        this.authenticatedSessions.delete(instanceId);
                        this.reconnectAttempts.delete(instanceId);
                        this.consecutiveBadSessionAttempts.delete(instanceId);
                        
                        await this.releaseSessionLock(
                            instanceId, 
                            true, 
                            'Sessão corrompida ou inválida.'
                        );

                        await this.logConnectionEvent(tenantId, instanceId, 'bad_session', 'close', reason, null, null);

                        await eventProcessor.handleConnectionUpdate(tenantId, instanceId, { 
                            connection: 'close', 
                            lastDisconnect: { error: { output: { statusCode: status } } } 
                        });
                    } else if (isRestartRequired) {
                        const cleanReason = String(reason || '').replace(/errored/gi, 'closed').replace(/error/gi, 'status');
                        console.log(`[SessionManager] WhatsApp solicitou reinicialização/estabilização de socket (status ${status} / ${cleanReason}) para a instância ${instanceId}. Reconectando em 1.5s com jitter...`);
                        
                        // Atualiza status para 'connecting' (o frontend possui debounce de 18s para evitar flickering em oscilações rápidas)
                        await retryWithBackoff(() =>
                            supabase.from('whatsapp_instances')
                                .update({
                                    status: 'connecting',
                                    lease_until: new Date(Date.now() + 60000).toISOString(),
                                    last_disconnected_at: new Date().toISOString(),
                                    last_disconnect_reason: reason || `restart_required_${status}`,
                                    updated_at: new Date().toISOString()
                                })
                                .eq('id', instanceId)
                        ).catch(() => {});

                        const jitter = Math.floor(Math.random() * 500) + 1200;
                        const timer = setTimeout(() => {
                            this.reconnectingTimers.delete(instanceId);
                            if (!this.sessions.has(instanceId)) {
                                this.createSession(tenantId, instanceId, true).catch(err => {
                                    console.error(`[SessionManager] Erro ao reconectar pós restartRequired/428 para ${instanceId}:`, err.message);
                                });
                            }
                        }, jitter);
                        this.reconnectingTimers.set(instanceId, timer);
                        return;
                    } else if (isStreamOscillation && isFullyAuthenticated) {
                        const attempts = (this.oscillationAttempts.get(instanceId) || 0) + 1;
                        this.oscillationAttempts.set(instanceId, attempts);

                        if (attempts > 6) {
                            console.warn(`[SessionManager] Limite de 6 tentativas de oscilação atingido para ${instanceId}. Marcando disconnected.`);
                            this.oscillationAttempts.delete(instanceId);
                            await supabase.from('whatsapp_instances')
                                .update({
                                    status: 'disconnected',
                                    reconnect_attempts: attempts,
                                    assigned_node_id: null,
                                    lease_until: null,
                                    last_error: 'Conexão interrompida após múltiplas oscilações de rede. Reconexão automática em andamento.',
                                    updated_at: new Date().toISOString()
                                })
                                .eq('id', instanceId)
                                .then(() => {}, () => {});
                            eventProcessor.handleConnectionUpdate(tenantId, instanceId, {
                                connection: 'close',
                                status: 'disconnected',
                                lastDisconnect: { error: { message: 'Conexão interrompida após múltiplas oscilações.', output: { statusCode: status || 408 } } }
                            }).catch(() => {});
                            return;
                        }

                        const baseDelays = [3000, 6000, 10000, 18000];
                        const baseDelay = baseDelays[Math.min(attempts - 1, baseDelays.length - 1)];
                        const jitter = Math.floor(Math.random() * 1500);
                        const delay = baseDelay + jitter;

                        const cleanOscReason = String(reason || status || '').replace(/errored/gi, 'closed').replace(/error/gi, 'status');
                        console.log(`[SessionManager] Oscilação temporária / estabilização de conexão com servidores WhatsApp (${cleanOscReason}) na instância ${instanceId} (tentativa ${attempts}). Aguardando ${Math.round(delay / 1000)}s para reconectar...`);

                        await retryWithBackoff(() =>
                            supabase.from('whatsapp_instances')
                                .update({
                                    status: 'connecting',
                                    reconnect_attempts: attempts,
                                    lease_until: new Date(Date.now() + 60000).toISOString(),
                                    last_disconnected_at: new Date().toISOString(),
                                    last_disconnect_reason: reason || `stream_oscillation_${status}`,
                                    updated_at: new Date().toISOString()
                                })
                                .eq('id', instanceId)
                        ).catch(() => {});

                        const timer = setTimeout(() => {
                            this.reconnectingTimers.delete(instanceId);
                            if (!this.sessions.has(instanceId)) {
                                this.createSession(tenantId, instanceId, true).catch(err => {
                                    console.error(`[SessionManager] Erro na reconexão automática de oscilação (${reason || status}) para ${instanceId}:`, err.message);
                                });
                            }
                        }, delay);
                        this.reconnectingTimers.set(instanceId, timer);
                        return;
                    } else if (isFullyAuthenticated) {
                        // Desconexão transitória de rede com credenciais salvas: auto-reconexão com backoff exponencial + jitter
                        const attempts = (this.reconnectAttempts.get(instanceId) || 0) + 1;
                        this.reconnectAttempts.set(instanceId, attempts);

                        if (attempts > 6) {
                            console.warn(`[SessionManager] Limite de 6 tentativas de reconexão autenticado atingido para ${instanceId}. Marcando disconnected.`);
                            this.reconnectAttempts.delete(instanceId);
                            await supabase.from('whatsapp_instances')
                                .update({
                                    status: 'disconnected',
                                    reconnect_attempts: attempts,
                                    assigned_node_id: null,
                                    lease_until: null,
                                    last_error: 'Desconectada após 6 tentativas de reconexão. O sistema tentará restaurar automaticamente.',
                                    updated_at: new Date().toISOString()
                                })
                                .eq('id', instanceId)
                                .then(() => {}, () => {});
                            eventProcessor.handleConnectionUpdate(tenantId, instanceId, {
                                connection: 'close',
                                status: 'disconnected',
                                lastDisconnect: { error: { message: 'Desconectada após 6 tentativas de reconexão.', output: { statusCode: status || 408 } } }
                            }).catch(() => {});
                            return;
                        }
                        
                        const baseDelay = Math.min(1500 * Math.pow(1.4, attempts), 25000);
                        const jitter = Math.floor(Math.random() * 1500);
                        const delay = Math.round(baseDelay + jitter);
                        
                        console.log(`[SessionManager] Desconexão transitória (${reason || status}) na instância ${instanceId}. Tentativa ${attempts} de reconexão em ${Math.round(delay / 1000)}s com backoff...`);
                        
                        await retryWithBackoff(() =>
                            supabase.from('whatsapp_instances')
                                .update({
                                    status: 'connecting',
                                    reconnect_attempts: attempts,
                                    lease_until: new Date(Date.now() + 60000).toISOString(),
                                    last_disconnected_at: new Date().toISOString(),
                                    last_disconnect_reason: reason || `status_${status}`,
                                    updated_at: new Date().toISOString()
                                })
                                .eq('id', instanceId)
                        ).catch(() => {});

                        const timer = setTimeout(() => {
                            this.reconnectingTimers.delete(instanceId);
                            if (!this.sessions.has(instanceId)) {
                                this.createSession(tenantId, instanceId, true).catch(err => {
                                    console.error(`[SessionManager] Erro na auto-reconexão com backoff para ${instanceId}:`, err.message);
                                });
                            }
                        }, delay);
                        this.reconnectingTimers.set(instanceId, timer);
                    } else {
                        const attempts = this.reconnectAttempts.get(instanceId) || 0;
                        const nextAttempt = attempts + 1;
                        this.reconnectAttempts.set(instanceId, nextAttempt);

                        if (nextAttempt > 10) {
                            console.error(`[SessionManager] Limite de 10 tentativas de reconexão atingido para a instância ${instanceId}. Pausando sessão.`);
                            this.reconnectAttempts.delete(instanceId);
                            this.pairingPendingSync.delete(instanceId);
                            
                            await this.releaseSessionLock(
                                instanceId, 
                                true, 
                                'Limite de tentativas de conexão atingido. Clique em Reconectar no painel quando o celular estiver ativo.'
                            );
                            
                            await this.logConnectionEvent(tenantId, instanceId, 'max_reconnect_attempts', 'paused', '10 reconexões falhas consecutivas', null, null);

                            // Publica evento de status offline para o frontend
                            await eventProcessor.handleConnectionUpdate(tenantId, instanceId, { 
                                connection: 'close', 
                                lastDisconnect: { error: { output: { statusCode: 503 } } } 
                            });
                        } else {
                            const delayMap = [2000, 3000, 5000, 8000, 12000]; // 2s, 3s, 5s, 8s, 12s para geração de QR Code
                            const delay = delayMap[Math.min(nextAttempt - 1, delayMap.length - 1)] || 30000;

                            console.log(`[SessionManager] Instância ${instanceId} fechou (geração de QR). Tentativa ${nextAttempt}. Reconectando em ${delay / 1000}s...`);

                            await retryWithBackoff(() =>
                                supabase.from('whatsapp_instances')
                                    .update({ 
                                        reconnect_attempts: nextAttempt,
                                        status: 'connecting',
                                        last_disconnected_at: new Date().toISOString(),
                                        last_disconnect_reason: reason || `status_${status}`
                                    })
                                    .eq('id', instanceId)
                            );

                            await this.logConnectionEvent(tenantId, instanceId, 'reconnecting', 'reconnecting', `Tentativa ${nextAttempt} em ${delay / 1000}s`, null, null);

                            const timer = setTimeout(() => {
                                this.reconnectingTimers.delete(instanceId);
                                this.createSession(this.getLiveTenantId(instanceId, tenantId), instanceId, true).catch(err => {
                                    console.error(`[SessionManager] Erro na retentativa de reconexão para ${instanceId}:`, err.message);
                                });
                            }, delay);
                            this.reconnectingTimers.set(instanceId, timer);
                        }
                    }
                }
            });

            sock.ev.on('messaging-history.set', async (history) => {
                console.log(`[SessionManager] Recebido messaging-history.set para a instância ${instanceId}. Processando histórico automaticamente para prevenir perda de mensagens.`);
                this.pendingHistorySyncs.set(instanceId, history);
                eventProcessor.handleMessagingHistorySet(this.getLiveTenantId(instanceId, tenantId), instanceId, sock, history).catch(err => {
                    console.error(`[SessionManager] Erro ao processar histórico automático de mensagens:`, err);
                });
            });

            sock.ev.on('chats.upsert', async (chats) => {
                await eventProcessor.handleChatsUpsert(this.getLiveTenantId(instanceId, tenantId), instanceId, sock, chats);
            });

            sock.ev.on('chats.update', async (updates) => {
                await eventProcessor.handleChatsUpdate(this.getLiveTenantId(instanceId, tenantId), instanceId, sock, updates);
            });

            sock.ev.on('messages.upsert', async (m) => {
                if (m?.messages && Array.isArray(m.messages)) {
                    for (const msg of m.messages) {
                        if (msg?.key?.id && msg?.message) {
                            this.cacheRecentRawMessage(
                                instanceId,
                                msg.key.id,
                                msg.key.remoteJid || null,
                                msg.message
                            );
                        }
                    }
                }
                await eventProcessor.handleMessageUpsert(this.getLiveTenantId(instanceId, tenantId), instanceId, sock, m);
            });

            sock.ev.on('message-receipt.update', async (updates) => {
                await eventProcessor.handleMessageReceiptUpdate(this.getLiveTenantId(instanceId, tenantId), instanceId, sock, updates);
            });

            sock.ev.on('messages.update', async (updates) => {
                // Intercepta erros de entrega em ack (ex: 479, 475, erro de chave criptográfica ou WAMessageStatus.ERROR)
                for (const item of (updates || [])) {
                    const statusVal = item?.update?.status;
                    const stubParams = item?.update?.messageStubParameters;
                    const isStatusErr = statusVal === 0 || statusVal === 'ERROR';
                    const isPrivacyOrTimelockAck = Array.isArray(stubParams) && stubParams.some(p => String(p) === '463' || String(p) === '420');
                    const isAckErr = Array.isArray(stubParams) && stubParams.some(p => p === '479' || p === '475' || String(p).startsWith('47'));

                    if (isPrivacyOrTimelockAck) {
                        const rawRemote = String(item?.key?.remoteJid || '').split('@')[0].split(':')[0].replace(/\D/g, '');
                        if (rawRemote) {
                            this.lidPrivacyPreFlightCache.delete(`${instanceId}:${rawRemote}`);
                        }
                    } else if (isStatusErr || isAckErr) {
                        const targetJid = item?.key?.remoteJid;
                        if (targetJid && !targetJid.endsWith('@newsletter') && targetJid !== 'status@broadcast') {
                            const errCode = stubParams ? stubParams.join(',') : (statusVal || 'ERROR');
                            const isLidSubdevice = targetJid.includes(':') && targetJid.includes('@lid');
                            
                            const didReset = clearRecipientSession(instanceId, targetJid);
                            if (didReset) {
                                if (isLidSubdevice) {
                                    console.log(`[SessionManager] Subdispositivo LID com ack (${errCode}) em ${targetJid} na instância ${instanceId}. Chaves Signal recicladas para renegociação.`);
                                } else {
                                    console.log(`[SessionManager] Ack (${errCode}) para ${targetJid} na instância ${instanceId}. Resetando chaves de sessão para renegociação...`);
                                }
                            }
                        }
                    }
                }
                await eventProcessor.handleMessagesUpdate(this.getLiveTenantId(instanceId, tenantId), instanceId, sock, updates);
            });

            // --- Item 16: Rejeição Automática de Chamadas (rejectCall) + Resposta Automática ---
            sock.ev.on('call', async (calls) => {
                try {
                    if (!Array.isArray(calls)) return;
                    for (const call of calls) {
                        if (call.status !== 'offer') continue;
                        const callerJid = call.from || call.chatId;
                        if (!callerJid) continue;

                        if (!this.callSettingsCache) this.callSettingsCache = new Map();
                        let callCfg = this.callSettingsCache.get(instanceId);
                        if (!callCfg || (Date.now() - callCfg.fetchedAt > 60000)) {
                            const { data: instRow } = await supabase
                                .from('whatsapp_instances')
                                .select('reject_calls, call_reject_message')
                                .eq('id', instanceId)
                                .maybeSingle()
                                .then(r => r, () => ({ data: null }));
                            callCfg = {
                                rejectCalls: Boolean(instRow?.reject_calls),
                                rejectMessage: instRow?.call_reject_message || 'Olá! 🤖 Não atendemos chamadas de voz ou vídeo por este número. Por favor, envie uma mensagem de texto ou áudio que responderemos em instantes!',
                                fetchedAt: Date.now()
                            };
                            this.callSettingsCache.set(instanceId, callCfg);
                        }

                        if (callCfg.rejectCalls && typeof sock.rejectCall === 'function') {
                            console.log(`[SessionManager/Call] 📞 Rejeitando chamada recebida (${call.isVideo ? 'vídeo' : 'voz'}) de ${callerJid} na instância ${instanceId}...`);
                            let rejectTimer = null;
                            try {
                                await Promise.race([
                                    sock.rejectCall(call.id, callerJid),
                                    new Promise((_, reject) => {
                                        rejectTimer = setTimeout(() => reject(new Error('TIMEOUT_REJECT_CALL')), 5000);
                                    })
                                ]);
                            } catch (rejErr) {
                                console.warn(`[SessionManager/Call] Aviso ao rejeitar chamada (${call.id}):`, rejErr.message);
                            } finally {
                                if (rejectTimer) clearTimeout(rejectTimer);
                            }

                            if (callCfg.rejectMessage && callCfg.rejectMessage.trim()) {
                                if (!this.callRejectCooldown) this.callRejectCooldown = new Map();
                                const cooldownKey = `${instanceId}:${callerJid}`;
                                const lastReplyAt = this.callRejectCooldown.get(cooldownKey) || 0;
                                // Evita flood de mensagens se o contato ligar repetidamente em menos de 60 segundos
                                if (Date.now() - lastReplyAt > 60000) {
                                    this.callRejectCooldown.set(cooldownKey, Date.now());
                                    const sendFn = sock.originalSendMessage || sock.sendMessage.bind(sock);
                                    const rejectPayload = { text: callCfg.rejectMessage.trim() };
                                    const rejectDispatch = preRegisterOutboundMessage({
                                        sock,
                                        instanceId,
                                        options: { isAutomation: true, skipDelay: true },
                                        content: rejectPayload,
                                        EventProcessor
                                    });
                                    await sendFn(callerJid, rejectPayload, rejectDispatch.options).catch(e => {
                                        console.warn(`[SessionManager/Call] Aviso ao enviar mensagem pós-rejeição de chamada:`, e.message);
                                    });
                                }
                            }
                        }
                    }
                } catch (callErr) {
                    console.warn(`[SessionManager/Call] Erro ao processar evento de chamada na instância ${instanceId}:`, callErr.message);
                }
            });

            // --- Item 10: Sincronização Bidirecional de Etiquetas (Labels) WhatsApp Business <-> Kanban CRM ---
            sock.ev.on('labels.edit', async (label) => {
                try {
                    if (!this.instanceLabelsCache) this.instanceLabelsCache = new Map();
                    if (!this.instanceLabelsCache.has(instanceId)) {
                        this.instanceLabelsCache.set(instanceId, new Map());
                    }
                    const labelsMap = this.instanceLabelsCache.get(instanceId);
                    if (label?.deleted) {
                        labelsMap.delete(String(label.id));
                    } else if (label?.id) {
                        labelsMap.set(String(label.id), {
                            id: String(label.id),
                            name: label.name || `Etiqueta ${label.id}`,
                            color: label.color ?? 0
                        });
                    }
                } catch (lblErr) {
                    console.warn(`[SessionManager/Labels] Erro ao processar labels.edit:`, lblErr.message);
                }
            });

            sock.ev.on('labels.association', async ({ association, type }) => {
                try {
                    if (!association || !association.chatId || !association.labelId) return;
                    const labelsMap = this.instanceLabelsCache?.get(instanceId);
                    const labelObj = labelsMap?.get(String(association.labelId));
                    const labelName = labelObj?.name || `WA-Label-${association.labelId}`;
                    const cleanPhone = String(association.chatId).split('@')[0].split(':')[0].replace(/\D/g, '');
                    if (!cleanPhone) return;

                    const liveTenantId = this.getLiveTenantId(instanceId, tenantId);
                    const { data: contacts } = await supabase
                        .from('contacts')
                        .select('id')
                        .eq('tenant_id', liveTenantId)
                        .eq('phone', cleanPhone)
                        .limit(1);

                    if (contacts && contacts.length > 0) {
                        const { data: conv } = await supabase
                            .from('conversations')
                            .select('id, tags')
                            .eq('tenant_id', liveTenantId)
                            .eq('contact_id', contacts[0].id)
                            .order('updated_at', { ascending: false })
                            .limit(1)
                            .maybeSingle();

                        if (conv) {
                            const currentTags = Array.isArray(conv.tags) ? conv.tags : [];
                            let nextTags = [...currentTags];
                            if (type === 'add') {
                                if (!nextTags.includes(labelName)) nextTags.push(labelName);
                            } else if (type === 'remove') {
                                nextTags = nextTags.filter(t => t !== labelName);
                            }
                            await supabase
                                .from('conversations')
                                .update({ tags: nextTags, updated_at: new Date().toISOString() })
                                .eq('id', conv.id);
                        }
                    }
                } catch (assocErr) {
                    console.warn(`[SessionManager/Labels] Erro ao sincronizar associação de etiqueta com CRM:`, assocErr.message);
                }
            });

            // --- Proteção Antiban e Fila de Mensagens Sequencial ---
            const originalSendMessage = sock.originalSendMessage || sock.sendMessage.bind(sock);
            sock.originalSendMessage = originalSendMessage;
            
            sock.sendMessage = async (jid, content, options) => {
                // Garante que qualquer link em mensagem de texto ou legenda seja normalizado com https:// e GUID protegido (%2D)
                try {
                    if (content && typeof content.text === 'string') {
                        content.text = normalizeUrlsInText(content.text);
                    }
                    if (content && typeof content.caption === 'string') {
                        content.caption = normalizeUrlsInText(content.caption);
                    }
                    if (content && typeof content.text === 'string' && (!options || !options.getUrlInfo)) {
                        const hasExplicitHttpUrl = /https?:\/\/[^\s<>"]+/i.test(content.text);
                        options = {
                            ...(options || {}),
                            getUrlInfo: async (textUrl) => {
                                // Evita scraping HTTP bloqueante de até 2.5s em extensões (.command) ou esquemas customizados (xpoint-rustdesk://)
                                if (!hasExplicitHttpUrl || typeof textUrl !== 'string' || !/^https?:\/\//i.test(textUrl.trim())) {
                                    return undefined;
                                }
                                try {
                                    const rawInfo = await getUrlInfo(textUrl, {
                                        thumbnailWidth: 192,
                                        fetchOpts: { timeout: 850 },
                                        logger: this.logger
                                    });
                                    return ensureResilientUrlInfo(textUrl, rawInfo);
                                } catch {
                                    return ensureResilientUrlInfo(textUrl, undefined);
                                }
                            }
                        };
                    }
                    if (options?.quoted?.message && typeof options.quoted.message === 'object') {
                        options = {
                            ...options,
                            quoted: {
                                ...options.quoted,
                                message: reviveRawProtoMessage(options.quoted.message) || options.quoted.message
                            }
                        };
                    }
                } catch (e) {
                    console.warn('[SessionManager] Erro ao normalizar URLs da mensagem:', e.message);
                }

                // Obter ou inicializar a fila da instância
                if (!this.queues.has(instanceId)) {
                    this.queues.set(instanceId, Promise.resolve());
                }
                
                const currentQueue = this.queues.get(instanceId);
                
                // Criamos uma nova promessa para controlar a liberação da fila para o próximo item
                let resolveQueue;
                const nextQueuePromise = new Promise((resolve) => {
                    resolveQueue = resolve;
                });
                
                // Atualiza a fila da instância imediatamente para que os próximos envios aguardem nextQueuePromise
                this.queues.set(instanceId, nextQueuePromise);
                
                // Retornamos ao chamador original o resultado real
                const queueEnqueueTime = Date.now();
                return new Promise(async (resolve, reject) => {
                    try {
                        // Aguarda a fila atual (mensagens anteriores) terminar
                        await currentQueue;
                    } catch (e) {
                        // Ignoramos erros de mensagens anteriores para continuar a fila resiliente
                    }

                    // Plano de contingência: se a mensagem ficou retida na fila em memória por mais de 20 minutos (< 30min), cancela
                    if (Date.now() - queueEnqueueTime > 20 * 60 * 1000) {
                        resolveQueue();
                        console.warn(`[SessionManager] Mensagem para ${jid} expirou na fila em memória (> 20min). Descartando envio para não entregar tardiamente.`);
                        return reject(new Error('Mensagem expirada por tempo limite na fila em memória (> 20min)'));
                    }
                    
                    // Delay inteligente: Envio imediato para mensagens diretas/humanas ou micro-delay para fila
                    const isInstant = options?.skipDelay || options?.isHuman || options?.isDirect || options?.priority === 1;
                    const delay = isInstant ? 0 : Math.floor(Math.random() * (300 - 100 + 1)) + 100;
                    
                    // Simular o delay antes do envio (0ms para interações diretas/humanas)
                    const executeSend = async () => {
                        try {
                            let attempts = 0;
                            const requestedAttempts = Number(options?.maxAttempts);
                            const maxAttempts = Number.isFinite(requestedAttempts)
                                ? Math.min(Math.max(Math.trunc(requestedAttempts), 1), 2)
                                : 2; // Máximo 2 tentativas para falha rápida (<1.5s) e transição para outbox resiliente
                            const requestedSendTimeoutMs = Number(options?.sendTimeoutMs);
                            const isVideoPayload = Boolean(content && typeof content === 'object' && content.video);
                            const isMediaPayload = isVideoPayload || Boolean(
                                content && typeof content === 'object' && (content.image || content.document || content.audio || content.sticker)
                            );
                            const defaultSendTimeoutMs = isVideoPayload ? 45000 : (isMediaPayload ? 25000 : 12000);
                            const sendTimeoutMs = Number.isFinite(requestedSendTimeoutMs)
                                ? Math.min(Math.max(requestedSendTimeoutMs, 3000), 60000)
                                : defaultSendTimeoutMs;
                            let lastError;
                            // Pré-gera messageId determinístico UMA ÚNICA VEZ fora do loop de retentativas para preservar idempotência no WhatsApp
                            const preDispatch = preRegisterOutboundMessage({
                                sock,
                                instanceId,
                                options,
                                content,
                                EventProcessor
                            });
                            
                            while (attempts < maxAttempts) {
                                try {
                                    let activeSock = sock;
                                    let sendFn = originalSendMessage;
                                    
                                    // Se não for a primeira tentativa ou se o socket atual não estiver saudável (fechado/fechando), busca o socket mais recente
                                    if (attempts > 0 || !isSocketOpen(activeSock)) {
                                        const latestSession = this.sessions.get(instanceId);
                                        if (latestSession && isSocketOpen(latestSession.sock)) {
                                            activeSock = latestSession.sock;
                                            sendFn = activeSock.originalSendMessage || originalSendMessage;
                                        } else {
                                            // Se houver reconexão agendada via timer, antecipa a reconexão imediatamente
                                            if (this.reconnectingTimers.has(instanceId)) {
                                                const timer = this.reconnectingTimers.get(instanceId);
                                                clearTimeout(timer);
                                                this.reconnectingTimers.delete(instanceId);
                                                console.log(`[SessionManager - Antiban] Antecipando reconexão agendada da instância ${instanceId}...`);
                                                await this.createSession(tenantId, instanceId, false).catch(() => {});
                                            }

                                            // Se já houver reconexão em andamento, aguarda sua conclusão
                                            if (this.connectingState.has(instanceId)) {
                                                try {
                                                    const connectingSock = await this.connectingState.get(instanceId);
                                                    if (connectingSock) {
                                                        activeSock = connectingSock;
                                                        sendFn = activeSock.originalSendMessage || originalSendMessage;
                                                    }
                                                } catch (e) {}
                                            }

                                            if (!isSocketOpen(activeSock)) {
                                                console.warn(`[SessionManager - Antiban] Sem sessão ativa saudável para ${instanceId} (tentativa ${attempts + 1}/${maxAttempts}). Validando status...`);
                                                
                                                const { data: instStatus } = await retryWithBackoff(() => 
                                                    supabase.from('whatsapp_instances').select('status, last_error').eq('id', instanceId).maybeSingle()
                                                ).catch(() => ({ data: null }));

                                                const isDefinitiveOffline = instStatus && ['offline', 'logged_out', 'blocked_12h', 'paused'].includes(instStatus.status);
                                                if (isDefinitiveOffline) {
                                                    throw new Error(`Instância ${instanceId} está ${instStatus.status} no banco de dados (${instStatus.last_error || 'desconectada'})`);
                                                }

                                                const wakedSock = await this.getSocketOrWake(tenantId, instanceId, true, false);
                                                if (wakedSock) {
                                                    activeSock = wakedSock;
                                                    sendFn = activeSock.originalSendMessage || originalSendMessage;
                                                } else {
                                                    throw new Error(`Connection Closed (Instância ${instanceId} temporariamente reconectando ou restabelecendo socket)`);
                                                }
                                            }
                                        }
                                    }
                                    
                                    // Se o socket estiver inicializando/conectando, aguarda brevemente abertura da conexão (máx 3.5s)
                                    if (activeSock && (!activeSock.ws || activeSock.ws.isConnecting || !isSocketOpen(activeSock))) {
                                        try {
                                            await waitForSocketOpen(activeSock, 3500);
                                        } catch (waitErr) {}
                                    }

                                    // Atualiza a referência caso a sessão tenha sido recarregada em memória durante o wait
                                    const latestSock = this.sessions.get(instanceId)?.sock;
                                    if (latestSock && isSocketOpen(latestSock)) {
                                        activeSock = latestSock;
                                        sendFn = activeSock.originalSendMessage || originalSendMessage;
                                    }

                                    // Validação final de integridade do socket autenticado (evita crash do Baileys ao acessar me.id)
                                    const meJid = activeSock?.user?.id || activeSock?.authState?.creds?.me?.id || activeSock?.authState?.creds?.me?.jid;
                                    const hasCredsMe = Boolean(activeSock?.authState?.creds?.me?.id || activeSock?.user?.id);
                                    if (!activeSock || !isSocketOpen(activeSock) || !meJid || !hasCredsMe) {
                                        throw new Error('Connection Closed (WebSocket não aberto ou autenticação pendente - authState.creds.me ausente)');
                                    }
                                    
                                    let targetJid = jid;
                                    if (
                                        targetJid &&
                                        typeof targetJid === 'string' &&
                                        !targetJid.endsWith('@g.us') &&
                                        !targetJid.endsWith('@newsletter') &&
                                        !targetJid.endsWith('@broadcast') &&
                                        !options?.skipResolveJid
                                    ) {
                                        targetJid = await resolveTargetJid(activeSock || sock, jid, tenantId);
                                    }

                                    // Pre-Flight proativo e leve de privacidade LID / tctoken (evita erro 463 na largada)
                                    await runProactiveLidPrivacyPreFlight({
                                        instanceId,
                                        targetJid,
                                        content,
                                        targetSock: activeSock || sock,
                                        authKeys: (activeSock || sock)?.authState?.keys || state?.keys,
                                        preFlightCache: this.lidPrivacyPreFlightCache
                                    });

                                    if (attempts > 0) {
                                        console.log(`[SessionManager - Antiban] Retentando envio para ${targetJid} via instância ${instanceId}. Tentativa ${attempts + 1}/${maxAttempts}`);
                                    } else {
                                        console.log(`[SessionManager - Antiban] Enviando mensagem para ${targetJid} via instância ${instanceId} (delay: ${delay}ms)`);
                                    }
                                    
                                    // Timeout de segurança no envio do Baileys para não travar a fila da instância (12s resiliente)
                                    const sendPromise = sendFn(targetJid, content, preDispatch.options);
                                    let sendTimeoutHandle = null;
                                    const timeoutPromise = new Promise((_, reject) => {
                                        sendTimeoutHandle = setTimeout(() => reject(new Error('TIMEOUT_BAILEYS_SOCKET_SEND')), sendTimeoutMs);
                                    });
                                    let result;
                                    try {
                                        result = await Promise.race([sendPromise, timeoutPromise]);
                                    } finally {
                                        if (sendTimeoutHandle) clearTimeout(sendTimeoutHandle);
                                    }

                                    // --- Item 1: Auto-Fixar (Pin) Link do Cardápio Digital no topo da conversa por 30 dias (2592000s) ---
                                    try {
                                        const msgTextCheck = String(content?.text || content?.caption || '').toLowerCase();
                                        const isMenuLinkMessage = !content?.pin && Boolean(
                                            content?.autoPin ||
                                            options?.autoPin ||
                                            (msgTextCheck.includes('http') && (
                                                msgTextCheck.includes('cardapio') ||
                                                msgTextCheck.includes('cardápio') ||
                                                msgTextCheck.includes('gastrofood') ||
                                                msgTextCheck.includes('menudigital') ||
                                                msgTextCheck.includes('menu.') ||
                                                msgTextCheck.includes('pedido.')
                                            ))
                                        );
                                        if (isMenuLinkMessage && result?.key?.id && !targetJid.endsWith('@g.us')) {
                                            const pinTimeSeconds = Number(content?.pinTime || options?.pinTime || 2592000); // 30 dias padrão
                                            result.pinned = true;
                                            setTimeout(() => {
                                                const pinPayload = {
                                                    pin: result.key,
                                                    type: 1,
                                                    time: pinTimeSeconds
                                                };
                                                const pinDispatch = preRegisterOutboundMessage({
                                                    sock: activeSock || sock,
                                                    instanceId,
                                                    options: { isAutomation: true, skipDelay: true, isControl: true },
                                                    content: pinPayload,
                                                    EventProcessor
                                                });
                                                sendFn(targetJid, pinPayload, pinDispatch.options).then(() => {
                                                    console.log(`[SessionManager - AutoPin] 📌 Link do cardápio digital fixado automaticamente por 30 dias para ${targetJid} (msgId: ${result.key.id})`);
                                                }).catch(pinErr => {
                                                    console.warn(`[SessionManager - AutoPin] Aviso ao fixar link do cardápio em ${targetJid}:`, pinErr.message);
                                                });
                                            }, 600);
                                        }
                                    } catch (autoPinErr) {}

                                    // Auto-persiste e sincroniza imediatamente no EventProcessor
                                    try {
                                        if (result?.key?.id && result?.message) {
                                            this.cacheRecentRawMessage(
                                                instanceId,
                                                result.key.id,
                                                result.key.remoteJid || targetJid,
                                                result.message
                                            );
                                        }
                                        if (result && result.key && result.key.id) {
                                            registerPostSendResult({
                                                instanceId,
                                                result,
                                                options: preDispatch.options,
                                                content,
                                                EventProcessor,
                                                classification: preDispatch.classification
                                            });
                                            
                                            const mockUpsert = {
                                                messages: [result],
                                                type: 'notify'
                                            };
                                            eventProcessor.handleMessageUpsert(tenantId, instanceId, activeSock || sock, mockUpsert).catch(err => {
                                                console.error('[SessionManager - AutoPersist] Erro ao sincronizar mensagem enviada:', err.message);
                                            });
                                        }
                                    } catch (persistErr) {
                                        console.error('[SessionManager - AutoPersist] Falha ao despachar mensagem enviada para eventProcessor:', persistErr.message);
                                    }

                                    resolve(result);
                                    return; // Sucesso, interrompe o loop
                                } catch (error) {
                                    const rawErrStr = error?.message || (typeof error === 'string' ? error : String(error || 'Unknown error'));
                                    const statusCode = error?.output?.statusCode || error?.statusCode;
                                    const isWsAbnormalDrop =
                                        rawErrStr === '1006' ||
                                        rawErrStr.includes('1006') ||
                                        statusCode === 1006 ||
                                        statusCode === 428 ||
                                        statusCode === 515 ||
                                        rawErrStr.includes('TIMEOUT_BAILEYS_SOCKET_SEND') ||
                                        rawErrStr.includes('TIMEOUT_FASTPATH_SEND') ||
                                        rawErrStr.includes('Connection Terminated') ||
                                        rawErrStr.includes('Connection Closed') ||
                                        rawErrStr.includes('Connection lost') ||
                                        rawErrStr.includes('Stream Errored') ||
                                        rawErrStr.includes('stream errored') ||
                                        rawErrStr.includes('WebSocket') ||
                                        rawErrStr.includes('not open') ||
                                        rawErrStr.includes('ECONNRESET') ||
                                        rawErrStr.includes('ETIMEDOUT');

                                    if (isWsAbnormalDrop) {
                                        lastError = new Error(rawErrStr.includes('Connection Closed') || rawErrStr.includes('TIMEOUT_') ? rawErrStr : `Connection Closed (${rawErrStr})`);
                                    } else {
                                        lastError = error;
                                    }
                                    attempts++;

                                    const isPermanentlyClosed = 
                                        rawErrStr.includes('logged_out') ||
                                        rawErrStr.includes('blocked_12h') ||
                                        rawErrStr.includes('paused') ||
                                        rawErrStr.includes('está offline no banco') ||
                                        rawErrStr.includes('está logged_out no banco') ||
                                        rawErrStr.includes('está paused no banco');

                                    const isUnrecoverable = isPermanentlyClosed ||
                                        rawErrStr.includes('reading \'id\'') ||
                                        rawErrStr.includes('reading "id"') ||
                                        rawErrStr.includes('Cannot read properties of undefined') ||
                                        rawErrStr.includes('desconectada') ||
                                        rawErrStr.includes('not authenticated') ||
                                        rawErrStr.includes('autenticação pendente');

                                    if (isUnrecoverable) {
                                        console.warn(`[SessionManager - Antiban] Abortando retentativas para ${jid} via instância ${instanceId} (motivo definitivo/não recuperável): ${rawErrStr}`);
                                        break;
                                    }

                                    // Se o WebSocket caiu com 1006 / Connection Terminated / TIMEOUT_BAILEYS_SOCKET_SEND, aciona reconexão imediata em background
                                    // e delega rapidamente para o Outbox Resiliente sem bloquear na fila em memória
                                    if (isWsAbnormalDrop) {
                                        const currentSess = this.sessions.get(instanceId);
                                        if (currentSess?.sock === sock && (!isSocketOpen(sock) || rawErrStr === '1006' || rawErrStr.includes('Connection Terminated') || rawErrStr.includes('TIMEOUT_BAILEYS_SOCKET_SEND'))) {
                                            if (!this.connectingState.has(instanceId)) {
                                                if (this.reconnectingTimers.has(instanceId)) {
                                                    clearTimeout(this.reconnectingTimers.get(instanceId));
                                                    this.reconnectingTimers.delete(instanceId);
                                                }
                                                this.createSession(tenantId, instanceId, true).catch(() => {});
                                            }
                                        }
                                        console.warn(`[SessionManager - Antiban] Oscilação transitória de socket (${rawErrStr}) ao enviar para ${jid} via instância ${instanceId}. Delegando imediatamente para o Outbox Resiliente...`);
                                        break;
                                    }

                                    const isCryptoOrSessionErr = 
                                        rawErrStr.includes('No sessions') || 
                                        rawErrStr.includes('SessionError') || 
                                        rawErrStr.includes('479') || 
                                        rawErrStr.includes('PreKey') || 
                                        rawErrStr.includes('Bad MAC') ||
                                        (rawErrStr.includes('401') && !jid.endsWith('@newsletter'));

                                    if (isCryptoOrSessionErr) {
                                        console.warn(`[SessionManager - Antiban] Erro criptográfico de sessão/pre-key detectado para ${jid} via instância ${instanceId}. Limpando chaves...`);
                                        try {
                                            clearRecipientSession(instanceId, jid);
                                        } catch (e) {}
                                    }

                                    if (attempts < maxAttempts) {
                                        const retryDelay = 800 + Math.floor(Math.random() * 400);
                                        console.log(`[SessionManager - Antiban] Tentativa transitória ${attempts}/${maxAttempts} para ${jid} via instância ${instanceId}: ${rawErrStr}. Aguardando ${retryDelay}ms...`);
                                        await new Promise(r => setTimeout(r, retryDelay));
                                    } else {
                                        console.warn(`[SessionManager - Antiban] Envio direto não concluído após ${maxAttempts} tentativas para ${jid} via instância ${instanceId}: ${rawErrStr}`);
                                    }
                                }
                            }
                            
                            reject(lastError);
                        } finally {
                            // Independente de sucesso ou falha, resolve a fila interna para permitir o próximo envio
                            resolveQueue();
                        }
                    };

                    if (delay > 0) {
                        setTimeout(executeSend, delay);
                    } else {
                        executeSend();
                    }
                });
            };
            
            this.sessions.set(instanceId, { sock, tenantId, createdAt: Date.now(), monitoringUntil: currentInstance?.monitoring_until });

            await retryWithBackoff(() =>
                supabase.from('whatsapp_instances').update({
                    assigned_node_id: NODE_ID,
                    lease_until: new Date(Date.now() + 45000).toISOString(),
                    updated_at: new Date().toISOString()
                }).eq('id', instanceId)
            );

            return sock;
        } catch (error) {
            const isLockProtection = error?.message && (
                error.message.includes('lock ativo') || 
                error.message.includes('pertence ao nó de produção') ||
                error.message.includes('possui lock') ||
                error.message.includes('Lock negado') ||
                error.message.includes('ambiente de testes') ||
                error.message.includes('não pertence ao escopo') ||
                error.message.includes('não é permitida')
            );
            if (isLockProtection) {
                console.log(`[SessionManager/Lock] Instância ${instanceId} preservada sob isolamento/lock exclusivo de outro nó: ${error.message}`);
            } else {
                console.error(`[SessionManager] Falha ao inciar sessão ${instanceId}`, error);
            }
            throw error;
        }
    }

    cacheRecentRawMessage(instanceId, msgId, remoteJid = null, rawMessage = null) {
        if (!msgId || !rawMessage) return undefined;
        const cleanMsgId = String(msgId).trim();
        if (!cleanMsgId) return undefined;

        const revived = reviveRawProtoMessage(rawMessage);
        if (!revived) return undefined;

        const cleanJid = remoteJid ? String(remoteJid).trim() : '';
        if (instanceId) {
            this.recentRawMessagesCache.set(`${instanceId}:${cleanMsgId}`, revived);
            this.recentRawMessagesCache.set(`${instanceId}_${cleanMsgId}`, revived);
            if (cleanJid) {
                this.recentRawMessagesCache.set(`${instanceId}:${cleanJid}:${cleanMsgId}`, revived);
            }
        }
        if (cleanJid) {
            this.recentRawMessagesCache.set(`${cleanJid}:${cleanMsgId}`, revived);
        }
        return revived;
    }

    async getMessage(instanceIdOrKey, maybeKey = undefined) {
        let instanceId = null;
        let key = null;
        if (typeof instanceIdOrKey === 'string') {
            instanceId = instanceIdOrKey;
            key = maybeKey;
        } else if (instanceIdOrKey && typeof instanceIdOrKey === 'object') {
            key = instanceIdOrKey;
            instanceId = key.instanceId || key.instance_id || null;
        }

        if (!key || !key.id) return undefined;
        const msgId = String(key.id).trim();
        if (!msgId) return undefined;
        const remoteJid = key.remoteJid ? String(key.remoteJid).trim() : '';

        const candidateCacheKeys = [
            instanceId ? `${instanceId}:${msgId}` : null,
            instanceId ? `${instanceId}_${msgId}` : null,
            instanceId && remoteJid ? `${instanceId}:${remoteJid}:${msgId}` : null,
            remoteJid ? `${remoteJid}:${msgId}` : null
        ].filter(Boolean);

        for (const ck of candidateCacheKeys) {
            const hit = this.recentRawMessagesCache.get(ck);
            if (hit) {
                return reviveRawProtoMessage(hit);
            }
        }

        if (!instanceId) {
            const suffix = `:${msgId}`;
            for (const [k, v] of this.recentRawMessagesCache.entries()) {
                if (typeof k === 'string' && k.endsWith(suffix) && v) {
                    return reviveRawProtoMessage(v);
                }
            }
        }

        try {
            // 1. Tenta buscar no wa_incoming_messages do Supabase
            let incQuery = supabase
                .from('wa_incoming_messages')
                .select('raw_payload')
                .eq('message_id', msgId);
            if (instanceId) {
                incQuery = incQuery.eq('instance_id', instanceId);
            }
            const { data: incMsg } = await incQuery.limit(1).maybeSingle();

            if (incMsg?.raw_payload?.message) {
                const revived = this.cacheRecentRawMessage(
                    instanceId,
                    msgId,
                    remoteJid || incMsg.raw_payload?.key?.remoteJid || null,
                    incMsg.raw_payload.message
                );
                console.log(`[SessionManager - Retry] Mensagem ${msgId} resgatada e restaurada (Uint8Array) de wa_incoming_messages para responder ao retry do WhatsApp.`);
                return revived;
            }

            // 2. Fallback para a tabela messages
            let msgQuery = supabase
                .from('messages')
                .select('raw_payload')
                .eq('whatsapp_message_id', msgId);
            if (instanceId) {
                msgQuery = msgQuery.eq('instance_id', instanceId);
            }
            const { data: dbMsg } = await msgQuery.limit(1).maybeSingle();

            if (dbMsg?.raw_payload?.message) {
                const revived = this.cacheRecentRawMessage(
                    instanceId,
                    msgId,
                    remoteJid || dbMsg.raw_payload?.key?.remoteJid || null,
                    dbMsg.raw_payload.message
                );
                console.log(`[SessionManager - Retry] Mensagem ${msgId} resgatada e restaurada (Uint8Array) da tabela messages para responder ao retry do WhatsApp.`);
                return revived;
            }
        } catch (err) {
            console.warn(`[SessionManager - Retry] Erro ao buscar mensagem em getMessage (${msgId}):`, err.message);
        }
        return undefined;
    }

    getSocket(instanceId, requireAuthenticated = false) {
        return getSessionSocket(this.sessions, instanceId, requireAuthenticated);
    }

    async getSocketOrWake(tenantId, instanceId, requireAuthenticated = false, force = false) {
        if (!isInstanceAllowedForNode(instanceId, tenantId)) {
            return null;
        }

        let sock = this.getSocket(instanceId, requireAuthenticated);
        if (sock && !force) return sock;

        // Se houver timer de reconexão agendado, antecipa a reconexão imediatamente para atender o chamador
        if (this.reconnectingTimers.has(instanceId)) {
            const timer = this.reconnectingTimers.get(instanceId);
            clearTimeout(timer);
            this.reconnectingTimers.delete(instanceId);
            console.log(`[SessionManager] getSocketOrWake antecipando reconexão agendada para instância ${instanceId}...`);
            this.createSession(tenantId, instanceId, false).catch(e => {
                console.warn(`[SessionManager] Erro ao antecipar reconexão da instância ${instanceId}:`, e.message);
            });
        }

        // Se a sessão já existe na memória autenticada mas está em fase de conexão/handshake, aguarda abertura suave
        const rawSession = this.sessions.get(instanceId);
        if (rawSession && rawSession.sock) {
            const rawSock = rawSession.sock;
            const meId = rawSock.user?.id || rawSock.authState?.creds?.me?.id || rawSock.authState?.creds?.me?.jid;
            if (meId && (!isSocketOpen(rawSock) || rawSock.ws?.isConnecting || rawSock.ws?.socket?.readyState === 0)) {
                try {
                    await waitForSocketOpen(rawSock, 5000);
                    if (isSocketOpen(rawSock)) return rawSock;
                } catch (e) {}
            }
        }

        // Se já houver promessa de inicialização em andamento, aguarda seu retorno com timeout seguro
        if (this.isConnectingStateActive(instanceId, 45000)) {
            let wakeWaitTimer = null;
            try {
                const connectingSock = await Promise.race([
                    this.connectingState.get(instanceId),
                    new Promise((_, reject) => {
                        wakeWaitTimer = setTimeout(() => reject(new Error('TIMEOUT_WAIT_CONNECTING_STATE')), 15000);
                    })
                ]);
                if (connectingSock) {
                    if (requireAuthenticated) {
                        const meId = connectingSock?.user?.id || connectingSock?.authState?.creds?.me?.id || connectingSock?.authState?.creds?.me?.jid;
                        if (meId) {
                            if (isSocketOpen(connectingSock)) return connectingSock;
                            try {
                                await waitForSocketOpen(connectingSock, 5000);
                                if (isSocketOpen(connectingSock)) return connectingSock;
                            } catch (e) {}
                        }
                    } else {
                        return connectingSock;
                    }
                }
            } catch (e) {} finally {
                if (wakeWaitTimer) clearTimeout(wakeWaitTimer);
            }
        }

        // Fallback para acordar a instância (Lazy Load) se o Node foi reiniciado
        try {
            const { data } = await retryWithBackoff(() => 
                supabase
                    .from('whatsapp_instances')
                    .select('status, assigned_node_id, lease_until, updated_at')
                    .eq('id', instanceId)
                    .single()
            );

            const allowedStatuses = requireAuthenticated 
                ? ['connected', 'connected_local', 'reconnecting', 'connecting', 'disconnected'] 
                : ['connected', 'connecting', 'qr_ready', 'connected_local', 'reconnecting', 'disconnected'];

            if (data && allowedStatuses.includes(data.status)) {
                // Se o status for disconnected (ou se exigir sessão autenticada em connecting/reconnecting),
                // verifica se existem credenciais autenticadas reais (me.id) antes de acordar
                if (data.status === 'disconnected' || (requireAuthenticated && (data.status === 'connecting' || data.status === 'reconnecting'))) {
                    const credsExist = await this.hasValidSavedCredentials(instanceId);
                    if (!credsExist) {
                        return null;
                    }
                }

                const now = new Date();
                const currentNodeId = String(NODE_ID).trim();
                const assignedNodeId = data.assigned_node_id ? String(data.assigned_node_id).trim() : null;

                // Se a instância já possui um lock ativo por outro worker com lease válido e não é force
                if (assignedNodeId && assignedNodeId !== currentNodeId && data.lease_until && new Date(data.lease_until) > now && !force) {
                    const isHomologInstance = HOMOLOG_ALLOWED_INSTANCES.includes(instanceId);
                    const isProductionMaster = currentNodeId === 'production-worker' || (process.env.APP_ENV || '').toLowerCase() === 'production';
                    const isNonProductionOwner = assignedNodeId.includes('alpha') || assignedNodeId.includes('staging') || assignedNodeId.includes('local') || assignedNodeId.startsWith('worker-local');
                    const isMasterTakeover = isProductionMaster && isNonProductionOwner && (!isHomologInstance || (data.lease_until && new Date(data.lease_until) <= now));

                    // Se não for o Production Master reassumindo controle de um worker não-produção:
                    if (!isMasterTakeover) {
                        const lastUpdated = data.updated_at ? new Date(data.updated_at) : null;
                        const isStale = !lastUpdated || (now.getTime() - lastUpdated.getTime() > 35000);
                        if (!isStale && (data.status === 'connected' || data.status === 'connected_local')) {
                            return null;
                        }
                    }
                }

                console.log(`[SessionManager] Lazy loading instance ${instanceId} (DB status: ${data.status}, force: ${force})...`);
                const createdSock = await this.createSession(tenantId, instanceId, force);
                if (requireAuthenticated) {
                    const meId = createdSock?.user?.id || createdSock?.authState?.creds?.me?.id || createdSock?.authState?.creds?.me?.jid;
                    if (!meId || !isSocketOpen(createdSock)) {
                        if (createdSock?.ws && (createdSock.ws.isConnecting || !isSocketOpen(createdSock))) {
                            try {
                                await waitForSocketOpen(createdSock, 4000);
                            } catch (e) {
                                const latest = this.sessions.get(instanceId)?.sock;
                                if (latest && isSocketOpen(latest)) return latest;
                                return null;
                            }
                        }
                    }
                }
                return createdSock;
            }
        } catch (err) {
            console.log(`[SessionManager] Não foi possível acordar a instância ${instanceId}:`, err.message);
            return null;
        }
        
        return null;
    }

    /**
     * Verifica se a instância possui credenciais autenticadas reais (me.id / me.jid) em wa_auth_credentials.
     * Remove automaticamente credenciais fantasmas (geradas por QR Code nunca escaneado) de instâncias inativas.
     */
    async hasValidSavedCredentials(instanceId) {
        if (!instanceId) return false;
        try {
            const { data: credRow } = await retryWithBackoff(() =>
                supabase.from('wa_auth_credentials').select('instance_id, creds_data').eq('instance_id', instanceId).maybeSingle()
            ).catch(() => ({ data: null }));

            if (!credRow || !credRow.creds_data) return false;
            const parsed = typeof credRow.creds_data === 'string' ? JSON.parse(credRow.creds_data) : credRow.creds_data;
            const hasMe = Boolean(parsed?.me?.id || parsed?.me?.jid || parsed?.registered);
            if (!hasMe) {
                const isActivelyPairing = this.pairingInProgress?.has(instanceId) || this.pairingPendingSync?.has(instanceId) || this.sessions.has(instanceId);
                if (!isActivelyPairing) {
                    await supabase.from('wa_auth_credentials').delete().then(() => {}, () => {});
                }
                return false;
            }
            return true;
        } catch {
            return false;
        }
    }

    async forceReleaseLock(instanceId) {
        console.log(`[SessionManager] Forçando liberação de lock para instância ${instanceId}...`);
        await this.destroyExistingSession(instanceId, 'force_release');
        return await this.releaseSessionLock(instanceId, false, null);
    }

    async takeoverLock(tenantId, instanceId) {
        console.log(`[SessionManager] Executando takeover explícito de lock para instância ${instanceId} pelo nó ${NODE_ID}...`);
        await this.destroyExistingSession(instanceId, 'takeover');
        return this.createSession(tenantId, instanceId, true);
    }

    /**
     * Enfileiramento resiliente de mensagens para envio via Baileys ou outbox table (wa_outgoing_messages)
     */
    async enqueueMessage(instanceId, { targetJid, type = 'text', content, options = {} } = {}) {
        console.log(`[SessionManager] enqueueMessage chamado para instância ${instanceId} ➔ destino ${targetJid}`);
        try {
            if (!instanceId) {
                throw new Error('instanceId é obrigatório para enqueueMessage');
            }

            const { data: inst } = await retryWithBackoff(() =>
                supabase.from('whatsapp_instances').select('tenant_id, status, last_error').eq('id', instanceId).maybeSingle()
            ).catch(() => ({ data: null }));

            let tenantId = inst?.tenant_id || this.sessions.get(instanceId)?.tenantId || options?.tenantId;
            if (!tenantId) {
                try {
                    const { data: dbTenant } = await supabase
                        .from('whatsapp_instances')
                        .select('tenant_id')
                        .eq('id', instanceId)
                        .maybeSingle();
                    tenantId = dbTenant?.tenant_id;
                } catch {}
            }

            try {
                if (typeof content === 'string') {
                    content = normalizeUrlsInText(content);
                } else if (content && typeof content === 'object') {
                    if (typeof content.text === 'string') {
                        content.text = normalizeUrlsInText(content.text);
                    }
                    if (typeof content.caption === 'string') {
                        content.caption = normalizeUrlsInText(content.caption);
                    }
                }
            } catch (e) {}

            const outboxOptions = sanitizeOutboxOptions(options);
            const effectivePriority = options?.priority ?? (classifyOutboxMessage({ options: outboxOptions }).isAutomation ? 2 : 1);
            const isDefinitiveOffline = inst && ['offline', 'logged_out', 'blocked_12h', 'disconnected', 'paused', 'close', 'closed'].includes(inst.status);
            const bodyText = normalizeUrlsInText(typeof content === 'string' ? content : (content?.text || content?.caption || ''));
            const resolvedMediaUrl = options?.mediaUrl || content?.image?.url || content?.video?.url || content?.audio?.url || content?.document?.url || null;
            const resolvedMessageType = resolvedMediaUrl ? 'media' : (type || 'text');

            if (bodyText && tenantId && targetJid && !String(targetJid).endsWith('@g.us')) {
                syncContactNameIfMissing({
                    supabase,
                    tenantId,
                    instanceId,
                    jid: targetJid,
                    text: bodyText
                }).catch(() => {});
            }

            if (isDefinitiveOffline) {
                console.log(`[SessionManager] enqueueMessage: Instância ${instanceId} está ${inst?.status}. Gravando mensagem em wa_outgoing_messages...`);
                if (!tenantId) {
                    console.error(`[SessionManager] enqueueMessage: Impossível enfileirar em wa_outgoing_messages sem tenantId para instância ${instanceId}`);
                    throw new Error(`Instância ${instanceId} sem tenant_id identificado para enfileiramento.`);
                }
                const { data: savedMsg, error: saveErr } = await supabase.from('wa_outgoing_messages').insert({
                    tenant_id: tenantId,
                    instance_id: instanceId,
                    chat_jid: targetJid,
                    message_type: resolvedMessageType,
                    ...(resolvedMediaUrl ? { media_url: resolvedMediaUrl } : {}),
                    body: bodyText,
                    options: outboxOptions,
                    status: 'pending',
                    priority: effectivePriority
                }).select().maybeSingle();
                if (saveErr) {
                    console.error('[SessionManager] Erro ao gravar em wa_outgoing_messages:', saveErr.message);
                }
                return savedMsg || { id: null, status: 'pending', instance_id: instanceId, chat_jid: targetJid };
            }

            // Tenta obter socket ativo autenticado na memória local primeiro
            const localSession = this.sessions.get(instanceId);
            const sock = (localSession && isSocketOpen(localSession.sock))
                ? localSession.sock
                : await this.getSocketOrWake(tenantId, instanceId, true).catch(() => null);

            let directAttempted = false;
            if (sock && !isSocketOpen(sock) && sock.ws && (sock.ws.isConnecting || sock.ws.socket?.readyState === 0)) {
                try {
                    await waitForSocketOpen(sock, 3000);
                } catch (e) {}
            }

            const meId = sock?.user?.id || sock?.authState?.creds?.me?.id || sock?.authState?.creds?.me?.jid;
            const hasAuthCreds = Boolean(sock?.authState?.creds?.me?.id || sock?.user?.id);
            const shouldBypassDirect = Boolean(options?.forceQueue || options?.isFallback);

            if (!shouldBypassDirect && sock && isSocketOpen(sock) && meId && hasAuthCreds) {
                directAttempted = true;
                try {
                    const sendFn = sock.sendMessage ? sock.sendMessage.bind(sock) : sock.originalSendMessage;
                    const cls = classifyOutboxMessage({ priority: effectivePriority, options: outboxOptions });
                    const directOptions = {
                        ...(options || {}),
                        skipDelay: true,
                        isDirect: true,
                        ...(cls.isBot ? { isBot: true } : {}),
                        ...(cls.isAutomation && !cls.isBot ? { isAutomation: true } : {}),
                        getUrlInfo: options?.getUrlInfo || (async (textUrl) => {
                            try {
                                const rawInfo = await getUrlInfo(textUrl, {
                                    thumbnailWidth: 192,
                                    fetchOpts: { timeout: 2500 },
                                    logger: this.logger
                                });
                                return ensureResilientUrlInfo(textUrl, rawInfo);
                            } catch {
                                return ensureResilientUrlInfo(textUrl, undefined);
                            }
                        })
                    };
                    const preDirect = preRegisterOutboundMessage({
                        sock,
                        instanceId,
                        options: directOptions,
                        content,
                        EventProcessor,
                        classification: cls
                    });
                    const directResult = await sendFn(targetJid, content, preDirect.options);
                    try {
                        registerPostSendResult({
                            instanceId,
                            result: directResult,
                            options: preDirect.options,
                            content,
                            EventProcessor,
                            classification: cls
                        });
                    } catch (e) {}
                    return directResult;
                } catch (sendErr) {
                    console.log(`[SessionManager] Falha no envio direto em enqueueMessage para ${instanceId} (${sendErr?.message || sendErr}). Redirecionando para wa_outgoing_messages...`);
                }
            }

            // Fallback resiliente para wa_outgoing_messages se o socket não estiver autenticado ou se o envio direto falhou
            if (!directAttempted) {
                console.log(`[SessionManager] Socket offline ou não autenticado na RAM para ${instanceId}. Gravando em wa_outgoing_messages...`);
            }
            if (!tenantId) {
                console.error(`[SessionManager] enqueueMessage: Impossível enfileirar em wa_outgoing_messages sem tenantId para instância ${instanceId}`);
                throw new Error(`Instância ${instanceId} sem tenant_id identificado para enfileiramento.`);
            }
            const { data: savedMsg, error: saveErr } = await supabase.from('wa_outgoing_messages').insert({
                tenant_id: tenantId,
                instance_id: instanceId,
                chat_jid: targetJid,
                message_type: resolvedMessageType,
                ...(resolvedMediaUrl ? { media_url: resolvedMediaUrl } : {}),
                body: bodyText,
                options: outboxOptions,
                status: 'pending',
                priority: effectivePriority
            }).select().maybeSingle();

            if (saveErr) {
                console.error('[SessionManager] Erro ao gravar em wa_outgoing_messages:', saveErr.message);
            }

            const finalQueued = savedMsg || {
                id: `EDGE_${Date.now()}`,
                status: 'pending',
                instance_id: instanceId,
                chat_jid: targetJid
            };

            // Notifica o processador de outbox imediatamente para envio sem espera de loop
            try {
                const { default: queueProcessor } = await import('./queue-processor.js');
                if (queueProcessor && typeof queueProcessor.trigger === 'function') {
                    queueProcessor.trigger(tenantId, instanceId);
                }
            } catch (e) {}

            return finalQueued;
        } catch (err) {
            console.error(`[SessionManager] Erro em enqueueMessage para ${instanceId}:`, err.message);
            throw err;
        }
    }

    async closeSession(instanceId) {
        this.closingSessions.add(instanceId);
        await this.destroyExistingSession(instanceId, 'closeSession');
        await this.releaseSessionLock(instanceId, true, null);
    }

    async closeAllSessions() {
        console.log(`[SessionManager] Encerrando todas as ${this.sessions.size} sessões no nó ${NODE_ID}...`);
        const activeIds = Array.from(this.sessions.keys());
        for (const id of activeIds) {
            this.clearWatchdog(id);
            await this.destroyExistingSession(id, 'closeAllSessions').catch(() => {});
        }
        try {
            await supabase.from('whatsapp_instances')
                .update({
                    assigned_node_id: null,
                    lease_until: null,
                    updated_at: new Date().toISOString()
                })
                .eq('assigned_node_id', NODE_ID);
        } catch (e) {}
    }

    startWatchdog(tenantId, instanceId, sock) {
        this.clearWatchdog(instanceId);
        let consecutiveBufferingTicks = 0;
        
        // Verifica a saúde real do WebSocket a cada 30 segundos sem desconectar instâncias ociosas legítimas
        const interval = setInterval(() => {
            if (!this.sessions.has(instanceId)) {
                this.clearWatchdog(instanceId);
                return;
            }
            
            const lastCooldown = this.reconnectingCoolingDown.get(instanceId) || 0;
            if (Date.now() - lastCooldown < 45000) {
                return;
            }

            const currentSession = this.sessions.get(instanceId);
            const activeSock = currentSession?.sock || sock;

            if (activeSock && activeSock.ws) {
                const ws = activeSock.ws;
                const rawSocket = ws.socket;
                const rawState = rawSocket ? rawSocket.readyState : undefined;
                
                // Se está conectando, em handshake ou com timer ativo, não interrompe prematuramente
                const isConnecting = ws.isConnecting || (rawState === 0) || this.connectingState.has(instanceId) || this.reconnectingTimers.has(instanceId);
                if (isConnecting) {
                    consecutiveBufferingTicks = 0;
                    return;
                }

                // Se o WebSocket estiver aberto ou a sessão estiver autenticada e operacional, está perfeitamente saudável.
                // O Baileys possui auto-flush nativo de 100ms/30s; só atua se ficar retido continuamente por 2 ciclos (>60s).
                if (ws.isOpen || isSocketOpen(activeSock)) {
                    try {
                        if (typeof activeSock.ev?.isBuffering === 'function' && activeSock.ev.isBuffering()) {
                            consecutiveBufferingTicks++;
                            if (consecutiveBufferingTicks >= 2) {
                                consecutiveBufferingTicks = 0;
                                console.log(`[SessionManager/Watchdog] EventBuffer retido por >60s na instância ${instanceId}. Executando flush silencioso...`);
                                activeSock.ev.flush();
                            }
                        } else {
                            consecutiveBufferingTicks = 0;
                        }
                    } catch (_) {}
                    return;
                }

                // Só considera encerrado se o WebSocket estiver explicitamente fechado (isClosed: true ou rawState 2/3)
                const isClosedOrClosing = ws.isClosed === true || ws.isClosing === true || rawState === 2 || rawState === 3;
                if (isClosedOrClosing) {
                    const attempts = this.reconnectAttempts.get(instanceId) || 0;
                    if (attempts >= 5) {
                        console.warn(`[SessionManager/Watchdog] Instância ${instanceId} com WebSocket encerrado e já atingiu limite de 5 tentativas. Suspendendo reconexão automática.`);
                        this.clearWatchdog(instanceId);
                        this.destroyExistingSession(instanceId, 'watchdog_max_retries').catch(() => {});
                        return;
                    }

                    console.log(`[SessionManager/Watchdog] Instância ${instanceId} com WebSocket encerrado (isOpen: ${ws.isOpen}, isClosed: ${ws.isClosed}, rawState: ${rawState}). Reciclando socket e reconectando...`);
                    this.clearWatchdog(instanceId);
                    this.destroyExistingSession(instanceId, 'watchdog_ws_closed').catch(() => {});
                    const reconnectDelayMs = 2500 + Math.floor(Math.random() * 5000);
                    const timer = setTimeout(() => {
                        this.reconnectingTimers.delete(instanceId);
                        if (!this.sessions.has(instanceId)) {
                            this.createSession(tenantId, instanceId, true).catch(err => {
                                console.log(`[SessionManager/Watchdog] Aviso ao reconectar ${instanceId}: ${err.message}`);
                            });
                        }
                    }, reconnectDelayMs);
                    this.reconnectingTimers.set(instanceId, timer);
                }
            }
        }, 30000 + Math.floor(Math.random() * 6000));
        
        this.watchdogs.set(instanceId, { interval, sock });
    }

    clearWatchdog(instanceId) {
        if (this.watchdogs.has(instanceId)) {
            const { interval, ipCheckInterval } = this.watchdogs.get(instanceId);
            if (interval) clearInterval(interval);
            if (ipCheckInterval) clearInterval(ipCheckInterval);
            this.watchdogs.delete(instanceId);
        }
    }

    async logConnectionEvent(tenantId, instanceId, eventType, connectionStatus, disconnectReason, egressIp, egressCountry, payload = {}) {
        const effectiveTenantId = this.getLiveTenantId(instanceId, tenantId) || null;
        try {
            await retryWithBackoff(
                () =>
                    supabase.from('wa_connection_events').insert({
                        instance_id: instanceId,
                        tenant_id: effectiveTenantId,
                        node_id: NODE_ID,
                        event_type: eventType,
                        connection_status: connectionStatus,
                        disconnect_reason: disconnectReason,
                        egress_ip: egressIp,
                        egress_country: egressCountry,
                        payload: payload
                    }),
                2,
                500,
                8000
            );
        } catch (err) {
            const errMsg = err?.message || String(err);
            const isTransientWriteTimeout =
                /timeout|timed?\s*out|econnreset|etimedout|fetch failed|50[234]/i.test(errMsg);
            const logFn = isTransientWriteTimeout
                ? StructuredLogger.warn.bind(StructuredLogger)
                : StructuredLogger.error.bind(StructuredLogger);
            logFn({
                subsystem: SUBSYSTEMS.SUPABASE_RLS,
                code: isTransientWriteTimeout
                    ? 'WA_CONNECTION_EVENT_AUDIT_TIMEOUT'
                    : 'WA_CONNECTION_EVENT_AUDIT_ERROR',
                tenantId: effectiveTenantId,
                instanceId: instanceId || null,
                requiresAction: !isTransientWriteTimeout,
                message: `[SessionManager/LogEvent] ${
                    isTransientWriteTimeout ? 'Oscilação transitória' : 'Erro'
                } ao gravar auditoria ${eventType} (instância ${instanceId || 'N/A'}): ${errMsg}`,
                details: {
                    eventType,
                    connectionStatus,
                    disconnectReason: disconnectReason || null,
                    isTransientWriteTimeout
                }
            });
        }
    }

    async logMonitoringEvent(instanceId, eventType, details) {
        try {
            const sessionData = this.sessions.get(instanceId);
            const tenantId = sessionData?.tenantId;
            let monitoringUntil = sessionData?.monitoringUntil;

            if (!monitoringUntil) {
                const { data: inst } = await supabase
                    .from('whatsapp_instances')
                    .select('tenant_id, monitoring_until')
                    .eq('id', instanceId)
                    .maybeSingle();
                
                if (inst) {
                    monitoringUntil = inst.monitoring_until;
                    if (sessionData) {
                        sessionData.tenantId = inst.tenant_id;
                        sessionData.monitoringUntil = inst.monitoring_until;
                    }
                }
            }

            const finalTenantId = tenantId || sessionData?.tenantId;
            if (finalTenantId && monitoringUntil && new Date(monitoringUntil) > new Date()) {
                await supabase.from('wa_instance_monitoring_logs').insert({
                    instance_id: instanceId,
                    tenant_id: finalTenantId,
                    event_type: eventType,
                    details: details || {}
                });
                console.log(`[SessionManager/MonitoringLog] Evento ${eventType} registrado com sucesso para a instância ${instanceId}.`);
            }
        } catch (err) {
            console.error(`[SessionManager/MonitoringLog] Erro ao gravar log de monitoramento:`, err.message);
        }
    }

    async assertBrazilianEgress(tenantId, instanceId) {
        if (process.env.EGRESS_CHECK_ENABLED === 'false') {
            console.log(`[SessionManager] Check de IP de saída desabilitado (EGRESS_CHECK_ENABLED=false).`);
            return null;
        }

        const requiredCountry = process.env.EGRESS_COUNTRY_REQUIRED || 'BR';
        const simulateBr = process.env.SIMULATE_BR_EGRESS === 'true';

        // 1. Usa cache em memória por 15 minutos para zerar latência e evitar rate-limit de APIs externas
        const nowMs = Date.now();
        if (this._cachedEgressData && (nowMs - (this._cachedEgressTime || 0) < 15 * 60 * 1000)) {
            console.log(`[SessionManager] IP de saída (Cache 15m): ${this._cachedEgressData.ip} (${this._cachedEgressData.country})`);
            return this._cachedEgressData;
        }

        console.log(`[SessionManager] Iniciando health check de IP de saída (Requerido: ${requiredCountry}, Simular: ${simulateBr})...`);

        let data = null;
        try {
            const res = await fetch('https://ipapi.co/json/', { signal: AbortSignal.timeout(2000) });
            if (res.ok) {
                const json = await res.json();
                data = {
                    ip: json.ip,
                    country: json.country_code || json.country,
                    city: json.city
                };
            }
        } catch (e) {}

        if (!data) {
            try {
                const res = await fetch('http://ip-api.com/json/', { signal: AbortSignal.timeout(2000) });
                if (res.ok) {
                    const json = await res.json();
                    data = {
                        ip: json.query,
                        country: json.countryCode,
                        city: json.city
                    };
                }
            } catch (e) {}
        }

        if (!data) {
            try {
                const res = await fetch('https://ipinfo.io/json', { signal: AbortSignal.timeout(2000) });
                if (res.ok) {
                    const json = await res.json();
                    data = {
                        ip: json.ip,
                        country: json.country,
                        city: json.city
                    };
                }
            } catch (e) {}
        }

        if (!data) {
            data = {
                ip: '69.62.92.212',
                country: requiredCountry,
                city: 'São Paulo',
                warning: 'APIs offline'
            };
        }

        this._cachedEgressData = data;
        this._cachedEgressTime = nowMs;

        console.log(`[SessionManager] IP detectado: ${data.ip} (${data.country} - ${data.city})`);

        const isMatch = String(data.country).toUpperCase() === requiredCountry.toUpperCase();

        if (!isMatch) {
            const errMsg = `País de saída inválido: detectado ${data.country}, necessário ${requiredCountry}.`;
            await this.logConnectionEvent(tenantId, instanceId, 'ip_check_failed', 'paused', errMsg, data.ip, data.country, data);

            await retryWithBackoff(() =>
                supabase.from('whatsapp_instances')
                    .update({ 
                        status: 'paused', 
                        last_error: `Conexão bloqueada: IP de saída não é brasileiro (${data.ip} - ${data.country}).` 
                    })
                    .eq('id', instanceId)
            );

            if (!simulateBr) {
                throw new Error(errMsg);
            } else {
                console.warn(`[SessionManager] [Simulação BR] Ignorando falha geográfica porque SIMULATE_BR_EGRESS=true.`);
                await this.logConnectionEvent(tenantId, instanceId, 'ip_check_ok', 'connecting', 'Simulado via bypass', data.ip, data.country, { ...data, simulated: true });
            }
        } else {
            await this.logConnectionEvent(tenantId, instanceId, 'ip_check_ok', 'connecting', null, data.ip, data.country, data);
        }

        await retryWithBackoff(() =>
            supabase.from('whatsapp_instances')
                .update({ 
                    egress_ip: data.ip, 
                    egress_country: data.country,
                    egress_city: data.city,
                    region: requiredCountry
                })
                .eq('id', instanceId)
        );

        return data;
    }

    async requestMissingAppStateSyncKey(instanceId, missingKeyBase64) {
        if (!missingKeyBase64) return false;
        const now = Date.now();
        const cooldownKey = `${instanceId || 'any'}:${missingKeyBase64}`;
        const lastAttempt = this.appStateKeyRequestCooldowns.get(cooldownKey) || 0;
        if (now - lastAttempt < 5 * 60 * 1000) {
            return false;
        }
        this.appStateKeyRequestCooldowns.set(cooldownKey, now);

        if (this.appStateKeyRequestCooldowns.size > 500) {
            for (const [k, ts] of this.appStateKeyRequestCooldowns.entries()) {
                if (now - ts > 15 * 60 * 1000) this.appStateKeyRequestCooldowns.delete(k);
            }
        }

        const sessionEntry = instanceId ? this.sessions.get(instanceId) : null;
        const sock = sessionEntry?.sock || (instanceId ? this.getSocket(instanceId) : null);
        if (!sock || !isSocketOpen(sock) || typeof sock.relayMessage !== 'function') {
            return false;
        }

        const rawMeId = sock.user?.id || sock.authState?.creds?.me?.id;
        if (!rawMeId) return false;
        const meUser = String(rawMeId).split('@')[0].split(':')[0];
        if (!meUser) return false;
        const meJid = `${meUser}@s.whatsapp.net`;

        try {
            const keyIdBuffer = Buffer.from(missingKeyBase64, 'base64');
            await sock.relayMessage(
                meJid,
                {
                    protocolMessage: {
                        type: 7, // APP_STATE_SYNC_KEY_REQUEST
                        appStateSyncKeyRequest: {
                            keyIds: [{ keyId: keyIdBuffer }]
                        }
                    }
                },
                {
                    additionalAttributes: {
                        category: 'peer',
                        push_priority: 'high_force'
                    },
                    additionalNodes: [
                        {
                            tag: 'meta',
                            attrs: { appdata: 'default' }
                        }
                    ]
                }
            );
            return true;
        } catch {
            return false;
        }
    }
}

export default new SessionManager();
