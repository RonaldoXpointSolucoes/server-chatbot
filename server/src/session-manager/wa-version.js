/**
 * Resolução resiliente da revisão atual do WhatsApp Web diretamente via sw.js oficial,
 * rejeitando revisões obsoletas (ex: 1043857760 que retorna HTTP/CB:failure 405),
 * além de critério seguro para auto-recuperação de instâncias desconectadas por oscilação.
 */

export const FALLBACK_WA_VERSION = [2, 3000, 1056616254];
export const MIN_VALID_WA_REVISION = 1053614044;
export const WA_VERSION_CACHE_TTL_MS = 30 * 60 * 1000;
const FALLBACK_RETRY_TTL_MS = 5 * 60 * 1000;

let cachedBaileysVersion = null;
let lastVersionFetchTime = 0;
let lastVersionCacheTtlMs = WA_VERSION_CACHE_TTL_MS;
let inFlightVersionFetch = null;

function isAcceptedWaVersion(res) {
    return Boolean(
        res &&
        res.isLatest !== false &&
        Array.isArray(res.version) &&
        res.version.length === 3 &&
        Number(res.version[2]) >= MIN_VALID_WA_REVISION
    );
}

async function fetchWithTimeout(fn, timeoutMs = 8000) {
    if (typeof fn !== 'function') return null;
    let timer;
    try {
        const result = await Promise.race([
            Promise.resolve().then(() => fn()),
            new Promise((_, reject) => {
                timer = setTimeout(() => reject(new Error('Timeout')), timeoutMs);
            })
        ]);
        return result;
    } finally {
        if (timer) clearTimeout(timer);
    }
}

/**
 * Invalida o cache em memória da revisão do WhatsApp Web (chamado automaticamente em status 405).
 */
export function invalidateBaileysVersionCache() {
    cachedBaileysVersion = null;
    lastVersionFetchTime = 0;
    lastVersionCacheTtlMs = WA_VERSION_CACHE_TTL_MS;
}

/**
 * Obtém a revisão mais recente do WhatsApp Web priorizando https://web.whatsapp.com/sw.js.
 */
export async function getCachedBaileysVersion({
    fetchLatestWaWebVersionFn,
    fetchLatestBaileysVersionFn,
    forceRefresh = false,
    timeoutMs = 8000
} = {}) {
    const now = Date.now();
    if (!forceRefresh && cachedBaileysVersion && (now - lastVersionFetchTime < lastVersionCacheTtlMs)) {
        return cachedBaileysVersion;
    }

    if (!forceRefresh && inFlightVersionFetch) {
        return inFlightVersionFetch;
    }

    const load = async () => {
        // 1. Fonte autoritativa ao vivo: client_revision em web.whatsapp.com/sw.js
        try {
            const waWeb = await fetchWithTimeout(fetchLatestWaWebVersionFn, timeoutMs);
            if (isAcceptedWaVersion(waWeb)) {
                cachedBaileysVersion = { version: waWeb.version, isLatest: true };
                lastVersionFetchTime = Date.now();
                lastVersionCacheTtlMs = WA_VERSION_CACHE_TTL_MS;
                return cachedBaileysVersion;
            }
        } catch (e) {
            // Segue para fallback
        }

        // 2. Fallback secundário (somente se revisão for igual ou superior ao piso válido)
        try {
            const ghRes = await fetchWithTimeout(fetchLatestBaileysVersionFn, timeoutMs);
            if (isAcceptedWaVersion(ghRes)) {
                cachedBaileysVersion = { version: ghRes.version, isLatest: true };
                lastVersionFetchTime = Date.now();
                lastVersionCacheTtlMs = WA_VERSION_CACHE_TTL_MS;
                return cachedBaileysVersion;
            }
        } catch (e) {
            // Segue para fallback estático validado
        }

        cachedBaileysVersion = { version: [...FALLBACK_WA_VERSION], isLatest: true };
        lastVersionFetchTime = Date.now();
        lastVersionCacheTtlMs = FALLBACK_RETRY_TTL_MS;
        return cachedBaileysVersion;
    };

    const promise = load().finally(() => {
        if (inFlightVersionFetch === promise) {
            inFlightVersionFetch = null;
        }
    });
    inFlightVersionFetch = promise;
    return promise;
}

const BOOT_ACTIVE_STATUSES = new Set([
    'connected',
    'connecting',
    'qr_ready',
    'reconnecting',
    'reconnecting_local'
]);

/**
 * Decide com segurança quais instâncias devem ser retomadas no boot do worker:
 * inclui desconexões involuntárias por oscilação/erro 405, preservando desconexões manuais (offline),
 * logouts no aparelho (logged_out), bloqueios 12h e QRs expirados.
 */
export function shouldRecoverInstanceOnBoot(instance) {
    if (!instance || !instance.status) return false;
    if (BOOT_ACTIVE_STATUSES.has(instance.status)) return true;
    if (instance.status !== 'disconnected') return false;

    const lastError = String(instance.last_error || '').trim();
    return (
        lastError.startsWith('Conexão interrompida') ||
        lastError.startsWith('Desconectada após 6 tentativas')
    );
}
