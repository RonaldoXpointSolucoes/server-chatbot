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
 * Gera um UUID v4 determinístico por operação de envio no cliente (Idempotency Key),
 * usado simultaneamente no header/meta do motor HTTP e como chave primária `id` no fallback
 * `wa_outgoing_messages`, impedindo duplicação de linhas em retentativas ou timeouts.
 */
export function generateClientMessageId() {
  if (typeof globalThis !== 'undefined' && globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (ch) => {
    const rnd = (Math.random() * 16) | 0;
    const val = ch === 'x' ? rnd : (rnd & 0x3) | 0x8;
    return val.toString(16);
  });
}

/**
 * Identifica chamadas REST POST não-idempotentes para tabelas de mensagens/outbox
 * que NÃO possuem cláusula `on_conflict=`. Retentar um POST cego após timeout ou 5xx
 * insere linhas duplicadas no Postgres e provoca disparos repetidos no WhatsApp.
 */
export function isNonIdempotentMessageRestInsert(url = '', method = 'GET') {
  const normalizedMethod = String(method || 'GET').toUpperCase();
  if (normalizedMethod !== 'POST') return false;
  if (typeof url !== 'string') return false;
  const isTargetTable =
    url.includes('/rest/v1/wa_outgoing_messages') ||
    url.includes('/rest/v1/messages');
  if (!isTargetTable) return false;
  return !/[?&]on_conflict=/i.test(url);
}

/**
 * Identifica chamadas idempotentes críticas da fila Outbox (`wa_outgoing_messages`) que
 * NUNCA devem ser bloqueadas pelo CircuitBreaker local durante oscilações de rede,
 * garantindo que o fallback pós-timeout consiga confirmar ou enfileirar a mensagem.
 */
export function isCriticalIdempotentOutboxUrl(url = '', method = 'GET') {
  if (typeof url !== 'string' || !url.includes('/rest/v1/wa_outgoing_messages')) {
    return false;
  }
  const normalizedMethod = String(method || 'GET').toUpperCase();
  if (normalizedMethod === 'GET' || normalizedMethod === 'HEAD' || normalizedMethod === 'PATCH') {
    return true;
  }
  if (normalizedMethod === 'POST' && /[?&]on_conflict=/i.test(url)) {
    return true;
  }
  return false;
}

/**
 * Remove prefixo de assinatura de atendente (`*Nome do Atendente:*\n\n`) para comparação canônica de conteúdo.
 */
export function stripOperatorSignaturePrefix(text = '') {
  const raw = String(text ?? '').trim();
  if (!raw.startsWith('*')) return raw;
  return raw.replace(/^\*[^*\n]{1,90}:\*\s*\n+/u, '').trim();
}

/**
 * Preserva o MESMO `clientMessageId` quando o operador reenvia uma mensagem cujo texto foi
 * restaurado após timeout/oscilação para o mesmo contato, gerando novo UUID apenas para mensagens distintas.
 */
export function resolveOutboundAttemptIdentity({
  previousFailedAttempt = null,
  contactId = '',
  text = '',
  nowMs = Date.now(),
  ttlMs = 10 * 60 * 1000
} = {}) {
  const cleanContact = String(contactId || '').trim();
  const cleanText = stripOperatorSignaturePrefix(text);

  if (
    previousFailedAttempt &&
    typeof previousFailedAttempt.clientMessageId === 'string' &&
    previousFailedAttempt.clientMessageId.trim().length > 0 &&
    String(previousFailedAttempt.contactId || '').trim() === cleanContact &&
    stripOperatorSignaturePrefix(previousFailedAttempt.text || '') === cleanText &&
    cleanText.length > 0
  ) {
    const startedAt = Number(previousFailedAttempt.startedAtMs || 0);
    if (!startedAt || (nowMs - startedAt) <= ttlMs) {
      return {
        clientMessageId: previousFailedAttempt.clientMessageId.trim(),
        isRetry: true,
        startedAtMs: startedAt || nowMs
      };
    }
  }

  return {
    clientMessageId: generateClientMessageId(),
    isRetry: false,
    startedAtMs: nowMs
  };
}

/**
 * Verifica se a mensagem enviada em voo já chegou confirmada na lista de mensagens da conversa
 * (ex: via Realtime/poll logo após um timeout HTTP do cliente), permitindo limpar automaticamente
 * o banner de erro e o texto restaurado sem induzir o operador a reenviar duplicado.
 */
export function hasOutboundMessageArrivedAfterAttempt({
  messages = [],
  targetText = '',
  attemptStartedAtMs = 0,
  clientMessageId = ''
} = {}) {
  if (!Array.isArray(messages) || messages.length === 0) {
    return { arrived: false, messageId: null };
  }
  const cleanTarget = stripOperatorSignaturePrefix(targetText);
  const cleanClientId = String(clientMessageId || '').trim().toLowerCase();
  const expectedEdgeId = cleanClientId ? `edge_${cleanClientId.replace(/-/g, '')}` : '';

  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (!m) continue;
    const rawId = String(m.whatsapp_id || m.whatsapp_message_id || m.id || '');
    if (!rawId || rawId.startsWith('optimistic-')) continue;
    if (m.status === 'failed' || m.status === 'deleted') continue;

    const isOutboundHuman =
      m.sender === 'human' ||
      m.direction === 'outbound' ||
      m.sender_type === 'human';
    if (!isOutboundHuman) continue;

    const payloadClientId = String(
      m.payload?.client_message_id ||
      m.payload?.outbox_id ||
      m.raw_payload?.client_message_id ||
      m.raw_payload?.outbox_id ||
      ''
    ).trim().toLowerCase();

    if (cleanClientId && (payloadClientId === cleanClientId || rawId.toLowerCase() === expectedEdgeId)) {
      return { arrived: true, messageId: rawId };
    }

    if (!cleanTarget) continue;
    const msgClean = stripOperatorSignaturePrefix(m.text ?? m.text_content ?? '');
    if (msgClean !== cleanTarget) continue;

    if (attemptStartedAtMs > 0) {
      const tsRaw = m.timestamp;
      const tsMs = tsRaw instanceof Date ? tsRaw.getTime() : Date.parse(String(tsRaw || ''));
      if (Number.isFinite(tsMs) && tsMs < (attemptStartedAtMs - 3000)) {
        continue;
      }
    }

    return { arrived: true, messageId: rawId };
  }

  return { arrived: false, messageId: null };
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

  if (isNonIdempotentMessageRestInsert(url, normalizedMethod)) {
    return {
      maxRetries: 0,
      isStorageObjectWrite: false,
      shouldBypassBreaker: false,
      shouldEmitCloudWarning: true
    };
  }

  if (isCriticalIdempotentOutboxUrl(url, normalizedMethod)) {
    return {
      maxRetries: requestedRetries,
      isStorageObjectWrite: false,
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
    return 120000;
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
    maxRetries: Math.min(basePolicy.maxRetries, 2),
    isStorageObjectWrite: false,
    isAuthRequest: false,
    timeoutMs,
    shouldBypassBreaker: Boolean(basePolicy.shouldBypassBreaker),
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

const VIDEO_EXT_RE = /\.(mp4|mov|m4v|3gp|webm|avi|mkv)$/i;
const IMAGE_EXT_RE = /\.(jpe?g|png|gif|webp|avif|heic|heif)$/i;
const AUDIO_EXT_RE = /\.(mp3|ogg|opus|wav|m4a|aac)$/i;
const RESUMABLE_SIZE_THRESHOLD_BYTES = 4 * 1024 * 1024;
const DEFAULT_TUS_CHUNK_SIZE_BYTES = 6 * 1024 * 1024;

/**
 * Infere o tipo de mídia (image/video/audio/document) usando MIME e fallback por extensão
 * para suportar seletores móveis Android/iOS que entregam file.type vazio ou genérico.
 */
export function resolveMediaTypeFromFile(file) {
  const mime = String(file?.type || '').trim().toLowerCase();
  if (mime.startsWith('video/')) return 'video';
  if (mime.startsWith('image/')) return 'image';
  if (mime.startsWith('audio/')) return 'audio';

  const fileName = String(file?.name || '').trim();
  if (VIDEO_EXT_RE.test(fileName)) return 'video';
  if (IMAGE_EXT_RE.test(fileName)) return 'image';
  if (AUDIO_EXT_RE.test(fileName)) return 'audio';
  return 'document';
}

/**
 * Garante um Content-Type válido quando o seletor móvel omite file.type.
 */
export function resolveSafeMediaMimeType(file, mediaType = resolveMediaTypeFromFile(file)) {
  const mime = String(file?.type || '').trim();
  if (mime && mime.toLowerCase() !== 'application/octet-stream') {
    return mime;
  }
  if (mediaType === 'video') {
    const lowerName = String(file?.name || '').toLowerCase();
    if (lowerName.endsWith('.webm')) return 'video/webm';
    if (lowerName.endsWith('.3gp')) return 'video/3gpp';
    return 'video/mp4';
  }
  if (mediaType === 'image') return 'image/jpeg';
  if (mediaType === 'audio') return 'audio/ogg';
  return 'application/octet-stream';
}

/**
 * Higieniza nome de arquivo e garante extensão .mp4 quando um vídeo móvel vier sem extensão.
 */
export function resolveSafeMediaFileName(file, mediaType = resolveMediaTypeFromFile(file)) {
  const rawName = String(file?.name || '').trim() || `media_${mediaType || 'bin'}`;
  const safeName = rawName.replace(/[^a-zA-Z0-9.\-]/g, '_');
  if (mediaType === 'video' && !/\.[a-z0-9]{2,5}$/i.test(safeName)) {
    return `${safeName}.mp4`;
  }
  return safeName;
}

/**
 * Todo vídeo e qualquer arquivo acima de 4MB devem subir em chunks TUS resumáveis para o Storage
 * antes de acionar /send-media-url, evitando aborts e timeouts em redes móveis e PWAs Android/iOS.
 */
export function shouldPreferResumableMediaUpload(file, mediaType = resolveMediaTypeFromFile(file)) {
  if (mediaType === 'video') return true;
  return Number(file?.size || 0) > RESUMABLE_SIZE_THRESHOLD_BYTES;
}

function encodeBase64Utf8(value) {
  const str = String(value ?? '');
  if (typeof TextEncoder !== 'undefined' && typeof btoa === 'function') {
    const bytes = new TextEncoder().encode(str);
    let binary = '';
    for (let i = 0; i < bytes.length; i++) {
      binary += String.fromCharCode(bytes[i]);
    }
    return btoa(binary);
  }
  return Buffer.from(str, 'utf8').toString('base64');
}

function buildTusUploadMetadata(entries) {
  return Object.entries(entries)
    .filter(([, val]) => val !== undefined && val !== null && String(val) !== '')
    .map(([key, val]) => `${key} ${encodeBase64Utf8(val)}`)
    .join(',');
}

/**
 * Realiza upload resumável em chunks (padrão TUS 1.0.0 / Supabase 6MB) diretamente para o bucket Storage.
 * Consome no máximo 1 chunk (6MB) em RAM por vez, protege contra quedas temporárias de 4G/Wi-Fi e retorna progresso.
 */
export async function uploadFileViaTusResumable({
  file,
  storagePath,
  bucketName = 'chat_media',
  supabaseUrl,
  authToken,
  anonKey,
  contentType,
  chunkSize = DEFAULT_TUS_CHUNK_SIZE_BYTES,
  chunkTimeoutMs = 60000,
  maxChunkRetries = 3,
  fetchFn = fetch,
  isOfflineFn = isOfflineBrowser,
  waitFn = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  onProgress
}) {
  if (isOfflineFn()) {
    const offlineErr = new Error('Sem conexão com a internet.');
    offlineErr.name = 'NetworkOfflineError';
    offlineErr.code = 'OFFLINE';
    throw offlineErr;
  }

  const totalBytes = Number(file?.size || 0);
  if (!Number.isFinite(totalBytes) || totalBytes <= 0) {
    throw new Error('O arquivo selecionado está vazio (0 bytes). Selecione um arquivo válido.');
  }

  const cleanUrl = String(supabaseUrl || '').replace(/\/+$/, '');
  if (!cleanUrl) {
    throw new Error('URL do Storage ausente para upload resumável.');
  }

  const resolvedMediaType = resolveMediaTypeFromFile(file);
  const resolvedContentType = contentType || resolveSafeMediaMimeType(file, resolvedMediaType);
  const cleanObjectPath = String(storagePath || '').replace(/^\/+/, '');
  const token = authToken || anonKey || '';
  const baseAuthHeaders = {
    ...(anonKey ? { apikey: anonKey } : {}),
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    'Tus-Resumable': '1.0.0'
  };

  const tusEndpoint = `${cleanUrl}/storage/v1/upload/resumable`;
  const metadata = buildTusUploadMetadata({
    bucketName,
    objectName: cleanObjectPath,
    contentType: resolvedContentType,
    cacheControl: '3600'
  });

  onProgress?.({ uploadedBytes: 0, totalBytes, percent: 0 });

  const createRes = await fetchWithTimeoutSignal(
    tusEndpoint,
    {
      method: 'POST',
      headers: {
        ...baseAuthHeaders,
        'Upload-Length': String(totalBytes),
        'Upload-Metadata': metadata,
        'x-upsert': 'true'
      }
    },
    20000,
    fetchFn
  );

  if (!createRes.ok) {
    const errText = await createRes.text().catch(() => '');
    throw new Error(`Falha ao iniciar upload TUS (HTTP ${createRes.status}${errText ? `: ${errText.slice(0, 140)}` : ''})`);
  }

  const locationHeader = createRes.headers?.get?.('location') || createRes.headers?.get?.('Location');
  if (!locationHeader) {
    throw new Error('Servidor Storage não retornou Location para upload TUS.');
  }
  const uploadUrl = new URL(locationHeader, cleanUrl).toString();

  let offset = 0;
  let consecutiveFailures = 0;

  while (offset < totalBytes) {
    const end = Math.min(offset + chunkSize, totalBytes);
    let chunkBuffer;
    try {
      const slice = typeof file.slice === 'function' ? file.slice(offset, end) : file;
      chunkBuffer = await slice.arrayBuffer();
    } catch (readErr) {
      const err = new Error('O arquivo não pôde ser lido pelo navegador durante o envio (ERR_UPLOAD_FILE_CHANGED).');
      err.name = 'NotReadableError';
      err.code = 'FILE_UNREADABLE';
      err.cause = readErr;
      throw err;
    }

    try {
      const patchRes = await fetchWithTimeoutSignal(
        uploadUrl,
        {
          method: 'PATCH',
          headers: {
            ...baseAuthHeaders,
            'Upload-Offset': String(offset),
            'Content-Type': 'application/offset+octet-stream'
          },
          body: chunkBuffer
        },
        chunkTimeoutMs,
        fetchFn
      );

      if (!patchRes.ok) {
        const patchErrTxt = await patchRes.text().catch(() => '');
        const httpErr = new Error(`Falha no envio de parte do vídeo (HTTP ${patchRes.status}${patchErrTxt ? `: ${patchErrTxt.slice(0, 120)}` : ''})`);
        httpErr.httpStatus = patchRes.status;
        throw httpErr;
      }

      const rawNextOffset = patchRes.headers?.get?.('upload-offset') ?? patchRes.headers?.get?.('Upload-Offset');
      const parsedNextOffset = rawNextOffset !== null && rawNextOffset !== undefined ? Number(rawNextOffset) : NaN;
      offset = Number.isFinite(parsedNextOffset) && parsedNextOffset > offset
        ? parsedNextOffset
        : (offset + chunkBuffer.byteLength);

      consecutiveFailures = 0;
      const clampedUploaded = Math.min(offset, totalBytes);
      onProgress?.({
        uploadedBytes: clampedUploaded,
        totalBytes,
        percent: Math.min(100, Math.round((clampedUploaded / totalBytes) * 100))
      });
    } catch (err) {
      const status = Number(err?.httpStatus || 0);
      const isRetryableHttp = status === 409 || status === 423 || status === 429 || status >= 500;
      const isRetryableErr = isRetryableHttp || isNetworkFetchError(err) || isAbortOrTimeoutError(err);

      if (!isRetryableErr || isOfflineFn() || consecutiveFailures >= maxChunkRetries) {
        throw err;
      }

      consecutiveFailures += 1;

      // Consulta o offset real já salvo no Storage antes de reenviar o chunk
      try {
        const headRes = await fetchWithTimeoutSignal(
          uploadUrl,
          { method: 'HEAD', headers: baseAuthHeaders },
          10000,
          fetchFn
        );
        if (headRes.ok) {
          const headOffset = Number(headRes.headers?.get?.('upload-offset') ?? headRes.headers?.get?.('Upload-Offset'));
          if (Number.isFinite(headOffset) && headOffset >= 0 && headOffset <= totalBytes) {
            offset = headOffset;
          }
        }
      } catch {
        // Mantém offset local para retry controlado
      }

      await waitFn(Math.min(1000 * Math.pow(2, consecutiveFailures - 1), 5000));
    }
  }

  const publicUrl = encodeURI(`${cleanUrl}/storage/v1/object/public/${bucketName}/${cleanObjectPath}`);
  return { publicUrl, storagePath: cleanObjectPath };
}
