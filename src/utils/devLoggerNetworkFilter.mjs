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
