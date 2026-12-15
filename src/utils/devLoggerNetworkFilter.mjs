const TRANSIENT_NETWORK_FETCH_PATTERNS = [
    'failed to fetch',
    'networkerror when attempting to fetch resource',
    'load failed',
    'the internet connection appears to be offline',
    'err_internet_disconnected',
    'err_network_changed',
    'err_connection_reset',
    'network request failed'
];

/**
 * Identifica mensagens padronizadas de falha transitória de rede emitidas pelos navegadores
 * durante oscilações de internet ou timeouts do SDK (evitando alarmes falsos de código).
 */
export function isTransientNetworkFetchMessage(message = '') {
    const clean = String(message || '').toLowerCase().trim();
    if (!clean) return false;
    return TRANSIENT_NETWORK_FETCH_PATTERNS.some((pattern) => clean.includes(pattern));
}

/**
 * Evita duplicar erro vermelho em `Console (Frontend)` / `Promise Rejection` quando a captura
 * de rede (`window.fetch` -> `Rede Instável`) já tratou a oscilação ou quando o navegador está offline.
 */
export function shouldSuppressConsoleNetworkError({
    message = '',
    rawDetails = '',
    navigatorOnline = true,
    lastNetworkLogAt = 0,
    nowMs = Date.now(),
    windowMs = 10000
} = {}) {
    if (!isTransientNetworkFetchMessage(message) && !isTransientNetworkFetchMessage(rawDetails)) {
        return false;
    }
    if (navigatorOnline === false) {
        return true;
    }
    if (lastNetworkLogAt > 0 && (nowMs - lastNetworkLogAt) <= windowMs) {
        return true;
    }
    return false;
}

const activeRetryableSupabaseRequests = new Map();

function buildRetryScopeKey(method = 'GET', url = '') {
    return `${String(method || 'GET').toUpperCase()}:${String(url || '')}`;
}

/**
 * Registra em memória que o customFetch Supabase possui orçamento ativo de retry para esta URL.
 * Permite que o DevLogger ignore HTTP 5xx transitórios durante tentativas intermediárias sem enviar headers CORS extras.
 */
export function enterSupabaseRetryScope(method = 'GET', url = '') {
    const key = buildRetryScopeKey(method, url);
    activeRetryableSupabaseRequests.set(key, (activeRetryableSupabaseRequests.get(key) || 0) + 1);
}

/**
 * Libera o escopo ativo de retry após conclusão ou falha da chamada `fetch` intermediária.
 */
export function exitSupabaseRetryScope(method = 'GET', url = '') {
    const key = buildRetryScopeKey(method, url);
    const current = activeRetryableSupabaseRequests.get(key) || 0;
    if (current <= 1) {
        activeRetryableSupabaseRequests.delete(key);
    } else {
        activeRetryableSupabaseRequests.set(key, current - 1);
    }
}

/**
 * Indica se há tentativa intermediária com retry pendente em andamento no `customFetch` para o par método/URL.
 */
export function isSupabaseRetryScopeActive(method = 'GET', url = '') {
    return (activeRetryableSupabaseRequests.get(buildRetryScopeKey(method, url)) || 0) > 0;
}

const EXTERNAL_CLIENT_POLLING_FAULT_TAGS = [
    '[instance_not_found]',
    '[route_not_found]',
    '[apikey_stripped_or_missing]',
    '[invalid_apikey]',
    '[instance_disconnected]'
];

/**
 * Filtra falhas de polling de clientes externos (ERPs legados/zumbis batendo com slug inexistente,
 * chave incorreta ou caixa desconectada), preservando 100% dos erros reais do servidor (ex: 500).
 */
export function isExternalClientPollingFaultNoise(message = '') {
    const lower = String(message || '').toLowerCase();
    if (!lower.includes('[api gateway]') || !lower.includes('[clientfault]')) {
        return false;
    }
    return EXTERNAL_CLIENT_POLLING_FAULT_TAGS.some((tag) => lower.includes(tag));
}

/**
 * Extrai o ID único de entrada de log gerado pelo Servidor Node.js (`logEntry.id`).
 */
export function extractServerLogEntryId(entryOrDetails = null) {
    if (!entryOrDetails || typeof entryOrDetails !== 'object') return null;
    const directId =
        typeof entryOrDetails.id === 'string' || typeof entryOrDetails.id === 'number'
            ? String(entryOrDetails.id).trim()
            : '';
    if (directId) return directId;

    const nested = entryOrDetails.details;
    if (nested && typeof nested === 'object') {
        const nestedId =
            typeof nested.id === 'string' || typeof nested.id === 'number'
                ? String(nested.id).trim()
                : '';
        if (nestedId) return nestedId;
    }
    return null;
}

/**
 * Deduplica eventos vindos do Servidor Node.js pelo `id` único do backend, impedindo que
 * reconexões do SSE (`type: 'init'`) somadas ao polling `/recent-errors` multipliquem 1 log em N ocorrências.
 */
export function shouldSkipDuplicateServerLog({
    existingLogs = [],
    seenIds = null,
    source = '',
    details = null,
    candidateId = null,
    maxSeenIds = 1000
} = {}) {
    const lowerSource = String(source || '').toLowerCase();
    const isServerSource =
        Boolean(candidateId) ||
        lowerSource.includes('servidor node') ||
        lowerSource.includes('server') ||
        lowerSource.includes('backend');
    if (!isServerSource) return false;

    const resolvedId = String(candidateId || extractServerLogEntryId(details) || '').trim();
    if (!resolvedId) return false;

    if (seenIds && typeof seenIds.has === 'function' && seenIds.has(resolvedId)) {
        return true;
    }

    if (
        Array.isArray(existingLogs) &&
        existingLogs.some((item) => {
            const itemSource = String(item?.source || '').toLowerCase();
            if (!itemSource.includes('servidor node') && !itemSource.includes('server') && !itemSource.includes('backend')) {
                return false;
            }
            return extractServerLogEntryId(item?.details) === resolvedId;
        })
    ) {
        if (seenIds && typeof seenIds.add === 'function') {
            seenIds.add(resolvedId);
        }
        return true;
    }

    if (seenIds && typeof seenIds.add === 'function') {
        if (
            typeof seenIds.size === 'number' &&
            seenIds.size >= maxSeenIds &&
            typeof seenIds.values === 'function' &&
            typeof seenIds.delete === 'function'
        ) {
            const oldest = seenIds.values().next().value;
            if (oldest !== undefined) {
                seenIds.delete(oldest);
            }
        }
        seenIds.add(resolvedId);
    }
    return false;
}
