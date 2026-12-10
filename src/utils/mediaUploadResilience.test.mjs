import assert from 'node:assert/strict';
import test from 'node:test';
import {
  classifyUploadFailure,
  isNetworkFetchError,
  isAuthTokenRefreshUrl,
  probeFileReadable,
  resolveSupabaseRetryPolicy,
  resolveSupabaseRequestTimeoutMs,
  resolveSupabaseCircuitPolicy,
  generateClientMessageId,
  createSupabaseCircuitBreaker,
  fetchWithTimeoutSignal,
  runFileUploadQueue,
  sendMultipartWithRetry,
  resolveMediaTypeFromFile,
  resolveSafeMediaMimeType,
  resolveSafeMediaFileName,
  shouldPreferResumableMediaUpload,
  uploadFileViaTusResumable
} from './mediaUploadResilience.mjs';

test('resolveSupabaseRetryPolicy corta retentativas quando offline ou sinal abortado', () => {
  const offlineRest = resolveSupabaseRetryPolicy({
    url: 'https://yzbxsxabzncdzuxvlppt.supabase.co/rest/v1/contacts',
    method: 'GET',
    requestedRetries: 5,
    isOffline: true,
    signalAborted: false
  });
  assert.deepEqual(offlineRest, {
    maxRetries: 0,
    isStorageObjectWrite: false,
    shouldBypassBreaker: true,
    shouldEmitCloudWarning: false
  });

  const abortedReq = resolveSupabaseRetryPolicy({
    url: 'https://yzbxsxabzncdzuxvlppt.supabase.co/rest/v1/contacts',
    method: 'POST',
    requestedRetries: 5,
    isOffline: false,
    signalAborted: true
  });
  assert.equal(abortedReq.maxRetries, 0);
  assert.equal(abortedReq.shouldBypassBreaker, true);
  assert.equal(abortedReq.shouldEmitCloudWarning, false);
});

test('resolveSupabaseRetryPolicy limita POST de upload no Storage a 1 tentativa e protege o circuit breaker', () => {
  const storageUpload = resolveSupabaseRetryPolicy({
    url: 'https://yzbxsxabzncdzuxvlppt.supabase.co/storage/v1/object/chat_media/tenant_1/file.png',
    method: 'POST',
    requestedRetries: 5,
    isOffline: false,
    signalAborted: false
  });
  assert.equal(storageUpload.isStorageObjectWrite, true);
  assert.equal(storageUpload.maxRetries, 1);
  assert.equal(storageUpload.shouldBypassBreaker, true);
  assert.equal(storageUpload.shouldEmitCloudWarning, false);

  const storageDownload = resolveSupabaseRetryPolicy({
    url: 'https://yzbxsxabzncdzuxvlppt.supabase.co/storage/v1/object/chat_media/tenant_1/file.png',
    method: 'GET',
    requestedRetries: 5,
    isOffline: false,
    signalAborted: false
  });
  assert.equal(storageDownload.isStorageObjectWrite, false);
  assert.equal(storageDownload.maxRetries, 5);
  assert.equal(storageDownload.shouldBypassBreaker, false);
  assert.equal(storageDownload.shouldEmitCloudWarning, true);
});

test('isNetworkFetchError identifica TypeError Failed to fetch e variações de rede do browser', () => {
  assert.equal(isNetworkFetchError(new TypeError('Failed to fetch')), true);
  assert.equal(isNetworkFetchError(new TypeError('NetworkError when attempting to fetch resource.')), true);
  assert.equal(isNetworkFetchError(new TypeError('Load failed')), true);
  assert.equal(isNetworkFetchError(new Error('HTTP 500 Internal Server Error')), false);
  const abortErr = new Error('The user aborted a request.');
  abortErr.name = 'AbortError';
  assert.equal(isNetworkFetchError(abortErr), false);
});

test('classifyUploadFailure classifica offline, arquivo ilegível, timeout, rede e erro de servidor corretamente', () => {
  const offline = classifyUploadFailure(new TypeError('Failed to fetch'), { isOffline: true });
  assert.equal(offline.kind, 'offline');
  assert.equal(offline.logLevel, 'warn');
  assert.match(offline.userMessage, /Sem conexão com a internet/i);

  const fileChanged = classifyUploadFailure(Object.assign(new Error('ERR_UPLOAD_FILE_CHANGED'), { name: 'NotReadableError' }), { isOffline: false });
  assert.equal(fileChanged.kind, 'file_unreadable');
  assert.equal(fileChanged.logLevel, 'warn');
  assert.match(fileChanged.userMessage, /Selecione-o novamente/i);

  const timeout = classifyUploadFailure(Object.assign(new Error('Timeout'), { name: 'AbortError' }), { isOffline: false });
  assert.equal(timeout.kind, 'timeout');
  assert.equal(timeout.logLevel, 'warn');

  const net = classifyUploadFailure(new TypeError('Failed to fetch'), { isOffline: false });
  assert.equal(net.kind, 'network');
  assert.equal(net.logLevel, 'warn');
  assert.match(net.userMessage, /conexão/i);

  const server = classifyUploadFailure(new Error('Unsupported MIME type'), { isOffline: false });
  assert.equal(server.kind, 'server');
  assert.equal(server.logLevel, 'error');
  assert.match(server.userMessage, /Unsupported MIME type/);
});

test('probeFileReadable valida leitura real e rejeita arquivo movido ou ilegível', async () => {
  const validBlob = new Blob(['ok'], { type: 'text/plain' });
  await probeFileReadable(validBlob);

  const emptyBlob = new Blob([], { type: 'text/plain' });
  await probeFileReadable(emptyBlob);

  const brokenFile = {
    size: 128,
    slice() {
      return {
        async arrayBuffer() {
          const e = new Error('The requested file could not be read');
          e.name = 'NotReadableError';
          throw e;
        }
      };
    }
  };
  await assert.rejects(() => probeFileReadable(brokenFile), (err) => err.name === 'NotReadableError' && err.code === 'FILE_UNREADABLE');
});

test('sendMultipartWithRetry aborta sem chamar fetch quando offline', async () => {
  let fetchCalled = 0;
  await assert.rejects(
    () => sendMultipartWithRetry({
      url: 'https://api.example.test/send-media',
      headers: { apikey: 'k' },
      buildFormData: () => ({ id: 1 }),
      fetchFn: async () => {
        fetchCalled += 1;
        return new Response('{}', { status: 200 });
      },
      isOfflineFn: () => true,
      waitFn: async () => {}
    }),
    (err) => err.code === 'OFFLINE'
  );
  assert.equal(fetchCalled, 0);
});

test('sendMultipartWithRetry reconstrói novo FormData na retentativa após Failed to fetch transitório', async () => {
  const builtBodies = [];
  let attempt = 0;

  const res = await sendMultipartWithRetry({
    url: 'https://api.example.test/send-media',
    headers: { apikey: 'k' },
    buildFormData: () => {
      const token = { attemptMarker: builtBodies.length + 1 };
      builtBodies.push(token);
      return token;
    },
    fetchFn: async (_url, init) => {
      attempt += 1;
      if (attempt === 1) {
        throw new TypeError('Failed to fetch');
      }
      assert.notEqual(init.body, builtBodies[0]);
      assert.equal(init.body, builtBodies[1]);
      return new Response('{"ok":true}', { status: 200 });
    },
    isOfflineFn: () => false,
    waitFn: async () => {}
  });

  assert.equal(res.status, 200);
  assert.equal(attempt, 2);
  assert.equal(builtBodies.length, 2);
});

test('runFileUploadQueue congela FileList, captura rejeições sem unhandledrejection e executa finally', async () => {
  const liveArray = [{ name: 'um.png' }, { name: 'dois.png' }];
  const processed = [];
  const caught = [];
  let finallyCalled = false;

  await runFileUploadQueue(liveArray, async (file, index) => {
    // Simula input sendo limpo no meio da fila
    if (index === 0) {
      liveArray.length = 0;
      throw new TypeError('Failed to fetch');
    }
    processed.push(file.name);
  }, {
    onError: (err, file) => caught.push({ msg: err.message, name: file.name }),
    onFinally: () => { finallyCalled = true; }
  });

  assert.deepEqual(caught, [{ msg: 'Failed to fetch', name: 'um.png' }]);
  assert.deepEqual(processed, ['dois.png']);
  assert.equal(finallyCalled, true);
});

test('resolveSupabaseCircuitPolicy limita Auth Refresh e queries REST com timeouts curtos sem travar Auth Lock', () => {
  assert.equal(isAuthTokenRefreshUrl('https://yzbxsxabzncdzuxvlppt.supabase.co/auth/v1/token?grant_type=refresh_token'), true);
  assert.equal(isAuthTokenRefreshUrl('https://yzbxsxabzncdzuxvlppt.supabase.co/rest/v1/contacts'), false);

  const authPolicy = resolveSupabaseCircuitPolicy({
    url: 'https://yzbxsxabzncdzuxvlppt.supabase.co/auth/v1/token?grant_type=refresh_token',
    method: 'POST',
    requestedRetries: 5,
    isOffline: false,
    signalAborted: false
  });
  assert.equal(authPolicy.isAuthRequest, true);
  assert.equal(authPolicy.maxRetries, 1);
  assert.equal(authPolicy.timeoutMs, 6000);
  assert.equal(authPolicy.shouldBypassBreaker, false);

  const restPolicy = resolveSupabaseCircuitPolicy({
    url: 'https://yzbxsxabzncdzuxvlppt.supabase.co/rest/v1/conversations?select=*',
    method: 'GET',
    requestedRetries: 5,
    isOffline: false,
    signalAborted: false
  });
  assert.equal(restPolicy.isAuthRequest, false);
  assert.equal(restPolicy.maxRetries, 2);
  assert.equal(restPolicy.timeoutMs, 8000);
  assert.equal(restPolicy.shouldBypassBreaker, false);
});

test('resolveSupabaseCircuitPolicy bloqueia retentativas cegas de POST nao-idempotente em wa_outgoing_messages e messages sem on_conflict', () => {
  const blindOutboxInsert = resolveSupabaseCircuitPolicy({
    url: 'https://yzbxsxabzncdzuxvlppt.supabase.co/rest/v1/wa_outgoing_messages?select=*',
    method: 'POST',
    requestedRetries: 5,
    isOffline: false,
    signalAborted: false
  });
  assert.equal(blindOutboxInsert.maxRetries, 0);

  const blindMessagesInsert = resolveSupabaseCircuitPolicy({
    url: 'https://yzbxsxabzncdzuxvlppt.supabase.co/rest/v1/messages?select=*',
    method: 'POST',
    requestedRetries: 5,
    isOffline: false,
    signalAborted: false
  });
  assert.equal(blindMessagesInsert.maxRetries, 0);

  const idempotentOutboxUpsert = resolveSupabaseCircuitPolicy({
    url: 'https://yzbxsxabzncdzuxvlppt.supabase.co/rest/v1/wa_outgoing_messages?on_conflict=id&select=*',
    method: 'POST',
    requestedRetries: 5,
    isOffline: false,
    signalAborted: false
  });
  assert.equal(idempotentOutboxUpsert.maxRetries, 2);

  const id1 = generateClientMessageId();
  const id2 = generateClientMessageId();
  assert.match(id1, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
  assert.notEqual(id1, id2);
});

test('createSupabaseCircuitBreaker abre após limiar, bloqueia rajadas (inclusive Auth) e libera 1 sonda HALF_OPEN após cooldown', () => {
  let now = 1000;
  const breaker = createSupabaseCircuitBreaker({
    failureThreshold: 4,
    cooldownMs: 15000,
    nowFn: () => now
  });

  assert.equal(breaker.canAttemptRequest(), true);
  breaker.recordFailure();
  breaker.recordFailure();
  breaker.recordFailure();
  assert.equal(breaker.isCircuitOpen(), false);
  breaker.recordFailure();
  assert.equal(breaker.isCircuitOpen(), true);
  assert.equal(breaker.getStatus().state, 'OPEN');

  // Enquanto OPEN, novas requisições devem falhar imediatamente (fail-fast)
  assert.equal(breaker.canAttemptRequest(), false);
  assert.equal(breaker.canAttemptRequest(), false);

  // Após cooldown de 15s, libera EXATAMENTE 1 sonda HALF_OPEN (evita efeito manada)
  now += 15001;
  assert.equal(breaker.canAttemptRequest(), true);
  assert.equal(breaker.getStatus().state, 'HALF_OPEN');
  assert.equal(breaker.canAttemptRequest(), false);

  // Se a sonda falhar, reabre circuito imediatamente
  breaker.recordFailure();
  assert.equal(breaker.getStatus().state, 'OPEN');
  assert.equal(breaker.canAttemptRequest(), false);

  // Reset manual (botão RECONECTAR) ou sucesso fecha o circuito
  breaker.recordSuccess();
  assert.equal(breaker.getStatus().state, 'CLOSED');
  assert.equal(breaker.canAttemptRequest(), true);
});

test('fetchWithTimeoutSignal aborta conexões IPv4 presas dentro do timeout sem matar abort externo', async () => {
  let seenSignal = null;
  await assert.rejects(
    () => fetchWithTimeoutSignal(
      'https://yzbxsxabzncdzuxvlppt.supabase.co/auth/v1/token?grant_type=refresh_token',
      {},
      25,
      (_url, init) => {
        seenSignal = init.signal;
        return new Promise((_resolve, reject) => {
          init.signal.addEventListener('abort', () => {
            const err = new Error('The operation was aborted due to timeout');
            err.name = 'AbortError';
            reject(err);
          });
        });
      }
    ),
    (err) => err?.isInternalFetchTimeout === true && err?.name === 'TimeoutError'
  );
  assert.ok(seenSignal?.aborted);
});

test('resolveMediaTypeFromFile, resolveSafeMediaMimeType e shouldPreferResumableMediaUpload tratam vídeos mobile sem MIME e .MOV do iPhone', () => {
  assert.equal(resolveMediaTypeFromFile({ name: 'IMG_4021.MOV', type: '' }), 'video');
  assert.equal(resolveMediaTypeFromFile({ name: 'VID_20261209.mp4', type: 'application/octet-stream' }), 'video');
  assert.equal(resolveMediaTypeFromFile({ name: 'clip.webm', type: '' }), 'video');
  assert.equal(resolveMediaTypeFromFile({ name: 'foto.HEIC', type: '' }), 'image');
  assert.equal(resolveMediaTypeFromFile({ name: 'nota.pdf', type: 'application/pdf' }), 'document');

  assert.equal(resolveSafeMediaMimeType({ name: 'IMG_4021.MOV', type: '' }, 'video'), 'video/mp4');
  assert.equal(resolveSafeMediaMimeType({ name: 'IMG_4021.MOV', type: 'video/quicktime' }, 'video'), 'video/quicktime');
  assert.equal(resolveSafeMediaFileName({ name: 'camera_video', type: 'video/mp4' }, 'video'), 'camera_video.mp4');
  assert.equal(resolveSafeMediaFileName({ name: 'IMG 10 (1).MOV', type: 'video/quicktime' }, 'video'), 'IMG_10__1_.MOV');

  assert.equal(shouldPreferResumableMediaUpload({ size: 900 * 1024 }, 'video'), true);
  assert.equal(shouldPreferResumableMediaUpload({ size: 6 * 1024 * 1024 }, 'image'), true);
  assert.equal(shouldPreferResumableMediaUpload({ size: 900 * 1024 }, 'image'), false);
  assert.equal(
    resolveSupabaseRequestTimeoutMs({
      url: 'https://yzbxsxabzncdzuxvlppt.supabase.co/storage/v1/object/chat_media/test.mp4',
      method: 'POST'
    }),
    120000
  );
});

test('uploadFileViaTusResumable envia em chunks de 6MB, reporta progresso e retoma do offset após falha de rede', async () => {
  const totalBytes = 14 * 1024 * 1024; // 14 MB -> 6 + 6 + 2 MB
  const fakePayload = new Uint8Array(totalBytes);
  const mockFile = {
    name: 'video_celular.mp4',
    type: 'video/mp4',
    size: totalBytes,
    slice(start, end) {
      const sub = fakePayload.subarray(start, end);
      return {
        size: sub.byteLength,
        async arrayBuffer() {
          return sub.buffer.slice(sub.byteOffset, sub.byteOffset + sub.byteLength);
        }
      };
    }
  };

  let serverOffset = 0;
  let patchCount = 0;
  let headCount = 0;
  const progressEvents = [];

  const mockFetch = async (url, init = {}) => {
    const method = String(init.method || 'GET').toUpperCase();
    if (method === 'POST') {
      assert.ok(url.endsWith('/storage/v1/upload/resumable'));
      assert.equal(init.headers['Tus-Resumable'], '1.0.0');
      assert.equal(init.headers['Upload-Length'], String(totalBytes));
      return new Response('', {
        status: 201,
        headers: { Location: '/storage/v1/upload/resumable/upload-session-1' }
      });
    }
    if (method === 'HEAD') {
      headCount += 1;
      return new Response('', {
        status: 200,
        headers: { 'Upload-Offset': String(serverOffset) }
      });
    }
    if (method === 'PATCH') {
      patchCount += 1;
      const offset = Number(init.headers['Upload-Offset']);
      assert.equal(offset, serverOffset);
      // Simula queda de 4G no 2º chunk antes de concluir
      if (patchCount === 2) {
        throw new TypeError('Failed to fetch');
      }
      const bytesLen = init.body?.byteLength || 0;
      serverOffset += bytesLen;
      return new Response(null, {
        status: 204,
        headers: { 'Upload-Offset': String(serverOffset) }
      });
    }
    throw new Error('Unexpected method ' + method);
  };

  const result = await uploadFileViaTusResumable({
    file: mockFile,
    storagePath: 'tenant_1/inst_1/jid/video_celular.mp4',
    supabaseUrl: 'https://proj.supabase.co',
    authToken: 'user-jwt',
    anonKey: 'anon-key',
    fetchFn: mockFetch,
    isOfflineFn: () => false,
    waitFn: async () => {},
    onProgress: (p) => progressEvents.push(p.percent)
  });

  assert.equal(serverOffset, totalBytes);
  assert.equal(headCount, 1);
  assert.equal(patchCount, 4); // 1º ok, 2º falhou, 3º retomou chunk 2, 4º chunk final
  assert.equal(progressEvents[progressEvents.length - 1], 100);
  assert.equal(
    result.publicUrl,
    'https://proj.supabase.co/storage/v1/object/public/chat_media/tenant_1/inst_1/jid/video_celular.mp4'
  );
});

test('Caso Samuel 13:06->13:07: wa_outgoing_messages ignora CircuitBreaker, preserva clientMessageId em texto restaurado e auto-limpa banner quando mensagem chega via Realtime', async () => {
  const mod = await import('./mediaUploadResilience.mjs');
  assert.equal(typeof mod.resolveOutboundAttemptIdentity, 'function');
  assert.equal(typeof mod.hasOutboundMessageArrivedAfterAttempt, 'function');

  // 1. Outbox idempotente (on_conflict=id) e consulta de confirmação NUNCA podem ser bloqueados pelo CircuitBreaker aberto durante oscilação de rede
  const outboxUpsertPolicy = resolveSupabaseCircuitPolicy({
    url: 'https://yzbxsxabzncdzuxvlppt.supabase.co/rest/v1/wa_outgoing_messages?on_conflict=id',
    method: 'POST',
    isOffline: false
  });
  assert.equal(outboxUpsertPolicy.shouldBypassBreaker, true, 'Fallback idempotente em wa_outgoing_messages deve furar CircuitBreaker aberto');

  const outboxSelectPolicy = resolveSupabaseCircuitPolicy({
    url: 'https://yzbxsxabzncdzuxvlppt.supabase.co/rest/v1/wa_outgoing_messages?select=id%2Cstatus%2Coptions&id=eq.77d30f79-9642-472b-b869-95f7286efd77',
    method: 'GET',
    isOffline: false
  });
  assert.equal(outboxSelectPolicy.shouldBypassBreaker, true, 'Leitura de confirmação do outbox deve furar CircuitBreaker aberto');

  // 2. Reuso estrito do clientMessageId quando o texto é restaurado após timeout (57s depois, mesmo texto e mesmo contato)
  const firstId = '77d30f79-9642-472b-b869-95f7286efd77';
  const t0 = new Date('2026-12-10T16:05:44.000Z').getTime();
  const failedAttempt = {
    contactId: 'contact-samuel',
    text: 'Combinado então Samuel obrigado.',
    clientMessageId: firstId,
    startedAtMs: t0
  };

  const retry57sLater = mod.resolveOutboundAttemptIdentity({
    previousFailedAttempt: failedAttempt,
    contactId: 'contact-samuel',
    text: '  Combinado então Samuel obrigado.  ',
    nowMs: t0 + 57_000
  });
  assert.equal(retry57sLater.clientMessageId, firstId, 'Retry do texto restaurado DEVE reutilizar o mesmo clientMessageId');
  assert.equal(retry57sLater.isRetry, true);

  // Se o operador alterou o texto para uma frase diferente, gera novo UUID e isRetry=false
  const editedTextAttempt = mod.resolveOutboundAttemptIdentity({
    previousFailedAttempt: failedAttempt,
    contactId: 'contact-samuel',
    text: 'Combinado Samuel, te ligo às 15h.',
    nowMs: t0 + 57_000
  });
  assert.notEqual(editedTextAttempt.clientMessageId, firstId);
  assert.equal(editedTextAttempt.isRetry, false);

  // 3. Reconciliação Realtime: quando a bolha "*Arthur de Sousa Santana:*\n\nCombinado então Samuel obrigado." chega no chat, reconhece entrega e limpa banner + campo!
  const arrivedCheck = mod.hasOutboundMessageArrivedAfterAttempt({
    messages: [
      {
        id: 'old-msg-0958',
        sender: 'human',
        status: 'read',
        text: '*Arthur de Sousa Santana:*\n\nOlá Samuel tudo bem? Bom dia.',
        timestamp: new Date('2026-12-10T12:58:00.000Z')
      },
      {
        id: '3EB0C86DBA3F996966D1E0',
        whatsapp_id: '3EB0C86DBA3F996966D1E0',
        sender: 'human',
        status: 'sent',
        text: '*Arthur de Sousa Santana:*\n\nCombinado então Samuel obrigado.',
        timestamp: new Date('2026-12-10T16:06:04.000Z')
      }
    ],
    targetText: 'Combinado então Samuel obrigado.',
    attemptStartedAtMs: t0
  });
  assert.equal(arrivedCheck.arrived, true);
  assert.equal(arrivedCheck.messageId, '3EB0C86DBA3F996966D1E0');
});
