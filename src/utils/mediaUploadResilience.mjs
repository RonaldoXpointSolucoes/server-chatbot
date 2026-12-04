/**
 * Retorna true quando o navegador reporta explicitamente que está sem conexão.
 */
export function isOfflineBrowser() {
  return typeof navigator !== 'undefined' && navigator.onLine === false;
}

/**
 * Identifica erros de cancelamento ou expiração de timeout em chamadas fetch.
 */
export function isAbortOrTimeoutError(err) {
  if (!err) return false;
  const msg = String(err.message || '');
  return err.name === 'AbortError' || err.name === 'TimeoutError' || msg.includes('aborted');
}

/**
 * Identifica falhas transitórias de transporte/rede do navegador (ex: TypeError: Failed to fetch).
 */
export function isNetworkFetchError(err) {
  if (!err || isAbortOrTimeoutError(err)) return false;
  const msg = String(err.message || '');
  return (
    err.name === 'TypeError' &&
    (msg === 'Failed to fetch' || msg.includes('fetch') || msg.includes('NetworkError') || msg.includes('Load failed'))
  );
}

/**
 * Define a política de retentativas e Circuit Breaker do customFetch Supabase por tipo de requisição.
 * Escritas no Storage e chamadas com navegador offline não devem gerar loops longos nem abrir o breaker do banco.
 */
export function resolveSupabaseRetryPolicy({
  url,
  method = 'GET',
  requestedRetries = 5,
  isOffline = isOfflineBrowser(),
  signalAborted = false
}) {
  const normalizedMethod = String(method || 'GET').toUpperCase();
  const isStorageObjectWrite =
    typeof url === 'string' &&
    url.includes('/storage/v1/object/') &&
    normalizedMethod !== 'GET' &&
    normalizedMethod !== 'HEAD';

  if (isOffline || signalAborted) {
    return {
      maxRetries: 0,
      isStorageObjectWrite,
      shouldBypassBreaker: true,
      shouldEmitCloudWarning: false
    };
  }

  if (isStorageObjectWrite) {
    return {
      maxRetries: Math.min(requestedRetries, 1),
      isStorageObjectWrite: true,
      shouldBypassBreaker: true,
      shouldEmitCloudWarning: false
    };
  }

  return {
    maxRetries: requestedRetries,
    isStorageObjectWrite: false,
    shouldBypassBreaker: false,
    shouldEmitCloudWarning: true
  };
}

/**
 * Identifica chamadas de autenticação/refresh de sessão do Supabase Auth.
 */
export function isAuthTokenRefreshUrl(url = '') {
  return typeof url === 'string' && (url.includes('/auth/v1/token') || url.includes('grant_type=refresh_token'));
}

/**
 * Define o timeout máximo por tentativa HTTP no customFetch do Supabase para impedir
 * que quedas silenciosas de rota IPv4 travem a interface e o Auth Lock por minutos.
 */
export function resolveSupabaseRequestTimeoutMs({ url = '', method = 'GET' } = {}) {
  const normalizedMethod = String(method || 'GET').toUpperCase();
  if (isAuthTokenRefreshUrl(url)) {
    return 6000;
  }
  if (typeof url === 'string' && url.includes('/storage/v1/object/') && normalizedMethod !== 'GET' && normalizedMethod !== 'HEAD') {
    return 30000;
  }
  return 8000;
}

/**
 * Política consolidada de retries, timeouts e proteção de Circuit Breaker para o cliente Supabase.
 */
export function resolveSupabaseCircuitPolicy({
  url = '',
  method = 'GET',
  requestedRetries = 5,
  isOffline = isOfflineBrowser(),
  signalAborted = false
} = {}) {
  const basePolicy = resolveSupabaseRetryPolicy({
    url,
    method,
    requestedRetries,
    isOffline,
    signalAborted
  });
  const isAuthRequest = isAuthTokenRefreshUrl(url);
  const timeoutMs = resolveSupabaseRequestTimeoutMs({ url, method });

  if (isOffline || signalAborted) {
    return {
      ...basePolicy,
      isAuthRequest,
      timeoutMs: 0
    };
  }

  if (basePolicy.isStorageObjectWrite) {
    return {
      ...basePolicy,
      isAuthRequest: false,
      timeoutMs
    };
  }

  if (isAuthRequest) {
    return {
      maxRetries: Math.min(requestedRetries, 1),
      isStorageObjectWrite: false,
      isAuthRequest: true,
      timeoutMs,
      shouldBypassBreaker: false,
      shouldEmitCloudWarning: true
    };
  }

  return {
    maxRetries: Math.min(requestedRetries, 2),
    isStorageObjectWrite: false,
    isAuthRequest: false,
    timeoutMs,
    shouldBypassBreaker: false,
    shouldEmitCloudWarning: basePolicy.shouldEmitCloudWarning
  };
}

/**
 * Disjuntor com sonda única em HALF_OPEN para impedir rajadas de retentativas simultâneas
 * e destravar o navegador durante quedas de rede ou indisponibilidade do Supabase.
 */
export function createSupabaseCircuitBreaker({
  failureThreshold = 4,
  cooldownMs = 15000,
  nowFn = () => Date.now(),
  logger = typeof console !== 'undefined' ? console : null
} = {}) {
  let state = 'CLOSED';
  let consecutiveFailures = 0;
  let lastStateChange = nowFn();
  let halfOpenProbeInFlight = false;

  const isCircuitOpen = () => state === 'OPEN' && (nowFn() - lastStateChange <= cooldownMs);

  const canAttemptRequest = () => {
    if (state === 'CLOSED') return true;
    const now = nowFn();
    if (state === 'OPEN') {
      if (now - lastStateChange > cooldownMs) {
        state = 'HALF_OPEN';
        lastStateChange = now;
        halfOpenProbeInFlight = true;
        logger?.info?.('[Supabase CircuitBreaker] Testando disponibilidade em HALF_OPEN (sonda única)...');
        return true;
      }
      return false;
    }
    if (state === 'HALF_OPEN') {
      if (halfOpenProbeInFlight) return false;
      halfOpenProbeInFlight = true;
      return true;
    }
    return true;
  };

  const recordSuccess = () => {
    if (state !== 'CLOSED') {
      logger?.info?.('[Supabase CircuitBreaker] Conexão normalizada com sucesso. Circuito FECHADO.');
    }
    state = 'CLOSED';
    consecutiveFailures = 0;
    halfOpenProbeInFlight = false;
    lastStateChange = nowFn();
  };

  const recordFailure = () => {
    halfOpenProbeInFlight = false;
    consecutiveFailures += 1;
    lastStateChange = nowFn();

    if (state === 'HALF_OPEN') {
      state = 'OPEN';
      logger?.warn?.(`[Supabase CircuitBreaker] Sonda HALF_OPEN falhou. Reabrindo circuito por ${Math.round(cooldownMs / 1000)}s.`);
      return;
    }

    if (consecutiveFailures >= failureThreshold && state !== 'OPEN') {
      state = 'OPEN';
      logger?.warn?.(`[Supabase CircuitBreaker] Disjuntor ABERTO após ${consecutiveFailures} falhas consecutivas. Pausando novas tentativas por ${Math.round(cooldownMs / 1000)}s para evitar travamento.`);
    }
  };

  const getStatus = () => ({
    state,
    consecutiveFailures,
    isOpen: isCircuitOpen()
  });

  return {
    canRequest: canAttemptRequest,
    canAttemptRequest,
    recordSuccess,
    recordFailure,
    isCircuitOpen,
    getStatus
  };
}

/**
 * Executa fetch com timeout explícito por tentativa sem confundir cancelamento externo com timeout interno.
 */
export async function fetchWithTimeoutSignal(input, init = {}, timeoutMs = 8000, fetchFn = fetch) {
  if (!timeoutMs || timeoutMs <= 0 || typeof AbortController === 'undefined') {
    return fetchFn(input, init);
  }

  const controller = new AbortController();
  let internalTimedOut = false;
  const externalSignal = init?.signal;

  const onExternalAbort = () => {
    controller.abort();
  };

  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort();
    } else if (typeof externalSignal.addEventListener === 'function') {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  const timer = setTimeout(() => {
    internalTimedOut = true;
    controller.abort();
  }, timeoutMs);

  try {
    return await fetchFn(input, {
      ...(init || {}),
      signal: controller.signal
    });
  } catch (err) {
    if (internalTimedOut && !externalSignal?.aborted) {
      const timeoutErr = new Error(`Tempo limite HTTP esgotado (${timeoutMs}ms)`);
      timeoutErr.name = 'TimeoutError';
      timeoutErr.isInternalFetchTimeout = true;
      timeoutErr.cause = err;
      throw timeoutErr;
    }
    throw err;
  } finally {
    clearTimeout(timer);
    if (externalSignal && typeof externalSignal.removeEventListener === 'function') {
      externalSignal.removeEventListener('abort', onExternalAbort);
    }
  }
}

/**
 * Classifica falhas finais de upload para escolher mensagem amigável ao usuário e severidade de log adequada.
 */
export function classifyUploadFailure(err, { isOffline = isOfflineBrowser() } = {}) {
  const msg = String(err?.message || '');

  if (isOffline || err?.code === 'OFFLINE') {
    return {
      kind: 'offline',
      logLevel: 'warn',
      userMessage: 'Sem conexão com a internet. Verifique seu Wi-Fi ou rede e tente enviar o arquivo novamente.'
    };
  }

  if (
    err?.name === 'NotReadableError' ||
    err?.code === 'FILE_UNREADABLE' ||
    msg.includes('UPLOAD_FILE_CHANGED')
  ) {
    return {
      kind: 'file_unreadable',
      logLevel: 'warn',
      userMessage: 'O arquivo selecionado foi alterado, movido ou não pôde ser lido pelo navegador. Selecione-o novamente.'
    };
  }

  if (isAbortOrTimeoutError(err)) {
    return {
      kind: 'timeout',
      logLevel: 'warn',
      userMessage: 'Tempo limite esgotado ao enviar o arquivo. Verifique sua conexão e tente novamente.'
    };
  }

  if (isNetworkFetchError(err)) {
    return {
      kind: 'network',
      logLevel: 'warn',
      userMessage: 'Falha temporária de conexão ao enviar o arquivo (rede instável ou arquivo excedeu o limite do servidor). Tente novamente em instantes.'
    };
  }

  return {
    kind: 'server',
    logLevel: 'error',
    userMessage: `Falha ao enviar arquivo para o WhatsApp: ${msg || 'Erro desconhecido'}`
  };
}

/**
 * Verifica rapidamente os primeiros bytes do arquivo para detectar arquivos movidos/removidos antes de subir para a rede.
 */
export async function probeFileReadable(file) {
  if (!file || typeof file.slice !== 'function' || typeof file.size !== 'number') {
    return;
  }
  if (file.size === 0) {
    return;
  }
  try {
    const chunk = file.slice(0, Math.min(file.size, 64));
    if (typeof chunk.arrayBuffer === 'function') {
      await chunk.arrayBuffer();
    }
  } catch (readErr) {
    const err = new Error('O arquivo não pôde ser lido pelo navegador (ERR_UPLOAD_FILE_CHANGED).');
    err.name = 'NotReadableError';
    err.code = 'FILE_UNREADABLE';
    err.cause = readErr;
    throw err;
  }
}

/**
 * Executa upload multipart reconstruindo um FormData novo em eventual retentativa de falha transitória de rede.
 */
export async function sendMultipartWithRetry({
  url,
  headers,
  buildFormData,
  timeoutMs = 45000,
  maxRetries = 1,
  retryDelayMs = 600,
  fetchFn = fetch,
  isOfflineFn = isOfflineBrowser,
  waitFn = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
}) {
  if (isOfflineFn()) {
    const offlineErr = new Error('Sem conexão com a internet.');
    offlineErr.name = 'NetworkOfflineError';
    offlineErr.code = 'OFFLINE';
    throw offlineErr;
  }

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : undefined;
    const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : undefined;

    try {
      return await fetchFn(url, {
        method: 'POST',
        headers,
        body: buildFormData(),
        ...(controller ? { signal: controller.signal } : {})
      });
    } catch (err) {
      const canRetry = attempt < maxRetries && !isOfflineFn() && isNetworkFetchError(err);
      if (!canRetry) {
        throw err;
      }
      await waitFn(retryDelayMs);
    } finally {
      if (timer !== undefined) {
        clearTimeout(timer);
      }
    }
  }
}

/**
 * Processa fila sequencial de arquivos com snapshot imutável e captura segura por item, evitando unhandledrejection.
 */
export async function runFileUploadQueue(files, handler, { onError, onFinally } = {}) {
  const snapshot = Array.from(files || []);
  try {
    for (let i = 0; i < snapshot.length; i++) {
      const file = snapshot[i];
      try {
        await handler(file, i);
      } catch (err) {
        if (typeof onError === 'function') {
          onError(err, file, i);
        }
      }
    }
  } finally {
    if (typeof onFinally === 'function') {
      onFinally();
    }
  }
}
