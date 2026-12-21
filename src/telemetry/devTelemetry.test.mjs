import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  shouldSuppressTelemetryNoise,
  inferSubsystem,
  buildTelemetryFingerprint,
  matchesSubsystemGroup,
  SUBSYSTEM_FILTER_PILLS
} from './noisePolicy.ts';
import {
  createInstrumentedFetch,
  classifyFetchAbort,
  inspectLogicalApiJsonBody,
  upsertFingerprintedEvent,
  runBackendErrorSync,
  resetBackendSyncCursors,
  setBackendClearedWatermark,
  formatConsoleTelemetryArgs,
  isLogItemAllowedForTenant,
  resolveEngineApiKeyHeaderPair,
  isActiveBeaconErrorLog,
  DEFAULT_LIVE_LOOKBACK_MINUTES,
  createWakeAndNetworkTransitionTracker,
  createRealtimeChannelErrorTracker,
  createProfilePictureNegativeCache,
  DEFAULT_PROFILE_PICTURE_NEGATIVE_TTL_MS
} from './fetchInterceptorCore.ts';
import {
  enterSupabaseRetryScope,
  exitSupabaseRetryScope
} from '../utils/devLoggerNetworkFilter.mjs';
import {
  formatSingleDiagnosticBlock,
  formatBulkDiagnosticReport,
  redactDiagnosticValue
} from './diagnosticFormatter.ts';
import {
  PIX_EMV_REGEX,
  containsPixEmvPayload,
  normalizeUrlsInText,
  extractUrlsFromText,
  parseTextToSegments
} from '../utils/urlHelper.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '../..');

test('noisePolicy: NEVER suppresses real production bugs previously hidden by substring blacklists', () => {
  const realErrorsThatMustBeCaptured = [
    'forbidden',
    '[WABIZ_FORBIDDEN_NON_BUSINESS] updateBusinessProfile failed: forbidden',
    'Query to Supabase took 479ms and failed with status 500',
    'Falha ao enviar para telefone +55 11 94775-8860 (timeout)',
    'TypeError: promise.catch is not a function',
    'TypeError: nodeSupabaseCircuitBreaker.canExecute is not a function',
    '[Gastrofood] Falha ao sincronizar GetCardapioCompleto: HTTP 502',
    'Gastrofood order firewall rejected malformed items payload',
    'Erro ao gravar em wa_outgoing_messages: 23503 foreign key violation',
    '[QueueProcessor] Falha permanente após 5 tentativas na caixa FoodNext',
    'PGRST204: Could not find the media_type column of messages in the schema cache',
    'could not query the database for the schema cache',
    'HTTP Error 404 em POST /api/v1/companies/settings',
    '[RealtimePublisher/Supabase] Falha ao publicar evento conversation.resolved',
    'Tenant not found in database: 6685f96a-1d2f-43d3-b94c-b42e0880279e',
    "ENOENT: no such file or directory, open '/tmp/upload_99812.ogg'",
    'Erro detalhado Supabase: new row violates row-level security policy for table "companies"'
  ];

  for (const msg of realErrorsThatMustBeCaptured) {
    assert.equal(
      shouldSuppressTelemetryNoise({ message: msg, level: 'error' }),
      false,
      `Expected real error NOT to be suppressed: "${msg}"`
    );
  }
});

test('noisePolicy: suppresses ONLY genuine anchored protocol & dev-server chatter (ack 475/479, libsignal, Vite HMR, external ClientFault)', () => {
  const genuineHarmlessChatter = [
    '[Baileys] received error in ack {"tag":"ack","attrs":{"error":"479"}}',
    'received error in ack from s.whatsapp.net code 475',
    'Closing session: SessionEntry {_chains:{}}',
    'Closing open session in favor of incoming prekey bundle',
    'History sync is disabled',
    'USync fetch yielded no results',
    '[vite] failed to connect to websocket',
    '[API Gateway] [ClientFault] [INVALID_APIKEY] External legacy client jmrfood rejected',
    '[API Gateway] [ClientFault] [INSTANCE_DISCONNECTED] Polling on logged-out instance'
  ];

  for (const chatter of genuineHarmlessChatter) {
    assert.equal(
      shouldSuppressTelemetryNoise({ message: chatter, level: 'warn' }),
      true,
      `Expected genuine chatter to be suppressed: "${chatter}"`
    );
  }

  // API Gateway 500 without ClientFault tag must NOT be suppressed
  assert.equal(
    shouldSuppressTelemetryNoise({
      message: '[API Gateway] Unhandled error 500 in /api/v1/instances/invoke',
      level: 'error'
    }),
    false
  );
});

test('inferSubsystem & SUBSYSTEM_FILTER_PILLS classify all 360° ecosystem layers accurately', () => {
  assert.equal(SUBSYSTEM_FILTER_PILLS.length, 7);
  assert.equal(
    inferSubsystem({
      code: 'WABIZ_FORBIDDEN_NON_BUSINESS',
      message: 'forbidden',
      url: 'https://wh1ss8sy848ufj6zh8t492y7.69.62.92.212.sslip.io/api/v1/instances/5c78d358/invoke'
    }),
    'BAILEYS_XMPP'
  );
  assert.equal(
    inferSubsystem({
      message: 'PGRST204: Could not find media_type in schema cache',
      url: 'https://yzbxsxabzncdzuxvlppt.supabase.co/rest/v1/messages'
    }),
    'SUPABASE_RLS'
  );
  assert.equal(
    inferSubsystem({
      message: 'Falha ao consultar GetCardapioCompleto no GastroFood',
      url: '/api/v1/utils/test-cardapio'
    }),
    'GASTROFOOD'
  );
  assert.equal(
    inferSubsystem({
      message: 'Erro ao gerar cobrança em pix_payment_links',
      url: '/api/v1/pix/public/abc'
    }),
    'PIX'
  );
  assert.equal(
    inferSubsystem({
      message: 'Falha ao notificar entregador na ponte PDV/KDS'
    }),
    'PDV_BRIDGE'
  );
  assert.equal(
    inferSubsystem({
      message: 'Erro na Luna Copiloto',
      url: '/api/v1/crm-copilot/interact'
    }),
    'AUTOMATION_AI'
  );
  assert.equal(
    inferSubsystem({
      message: 'Canal realtime_labels retornou CHANNEL_ERROR'
    }),
    'REALTIME'
  );

  assert.equal(matchesSubsystemGroup('BAILEYS_XMPP', 'whatsapp_baileys'), true);
  assert.equal(matchesSubsystemGroup('OUTBOX_QUEUE', 'whatsapp_baileys'), true);
  assert.equal(matchesSubsystemGroup('GASTROFOOD', 'gastrofood_pix'), true);
  assert.equal(matchesSubsystemGroup('PIX', 'gastrofood_pix'), true);
  assert.equal(matchesSubsystemGroup('SUPABASE_RLS', 'supabase_db'), true);
  assert.equal(matchesSubsystemGroup('BAILEYS_XMPP', 'supabase_db'), false);
});

test('createInstrumentedFetch captures HTTP 200 { ok: false, error: "forbidden" }, 4xx/5xx on /invoke & relative /api/*, and real AbortController timeouts while skipping x-devlogger-probe and { skipped: true }', async () => {
  const captured = [];
  let simulatedClock = 1_000_000;

  const mockFetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input.url;

    // 1. HTTP 200 logical failure from /invoke (`{ ok: false, error: 'forbidden' }`)
    if (url.includes('/invoke') && String(init?.body || '').includes('updateBusinessProfile')) {
      return new Response(
        JSON.stringify({
          ok: false,
          code: 'WABIZ_FORBIDDEN_NON_BUSINESS',
          waPlatform: 'android',
          error: 'forbidden',
          method: 'updateBusinessProfile'
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }

    // 2. HTTP 200 benign presence no-op (`{ ok: false, skipped: true }`) -> MUST BE SKIPPED
    if (url.includes('/invoke') && String(init?.body || '').includes('sendPresenceUpdate')) {
      return new Response(JSON.stringify({ ok: false, skipped: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }

    // 3. HTTP 404 on /invoke (previously swallowed by isExpectedOfflineError!)
    if (url.includes('/invoke-404')) {
      return new Response(JSON.stringify({ error: 'Instance not found or unauthorized' }), {
        status: 404,
        headers: { 'content-type': 'application/json' }
      });
    }

    // 4. Relative same-origin `/api/v1/utils/test-cardapio` returning HTTP 200 with proxy `{ status: 502 }`
    if (url === '/api/v1/utils/test-cardapio') {
      return new Response(
        JSON.stringify({ status: 502, error: 'Bad Gateway upstream GastroFood' }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }

    // 5. Supabase PostgREST PGRST204 400 error
    if (url.includes('supabase.co/rest/v1/messages')) {
      return new Response(
        JSON.stringify({
          code: 'PGRST204',
          message: "Could not find the 'media_type' column of 'messages' in the schema cache"
        }),
        { status: 400, headers: { 'content-type': 'application/json' } }
      );
    }

    // 6. Real AbortController timeout (elapsed 25,000ms)
    if (url.includes('/slow-timeout')) {
      simulatedClock += 25000;
      const abortErr = new DOMException('The operation was aborted.', 'AbortError');
      throw abortErr;
    }

    // 7. Instant navigation unmount abort (<100ms with unmount reason)
    if (url.includes('/quick-unmount')) {
      simulatedClock += 30;
      const abortErr = new DOMException('signal is aborted without reason', 'AbortError');
      throw abortErr;
    }

    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { 'content-type': 'application/json' }
    });
  };

  const instrumentedFetch = createInstrumentedFetch(mockFetch, (ev) => captured.push(ev), {
    now: () => simulatedClock
  });

  // Case 1: HTTP 200 `{ ok: false, error: 'forbidden' }`
  const bizRes = await instrumentedFetch(
    'https://wh1ss8sy848ufj6zh8t492y7.69.62.92.212.sslip.io/api/v1/instances/5c78d358-d449-41c4-b396-a04ab20a39e4/invoke',
    {
      method: 'POST',
      body: JSON.stringify({ method: 'updateBusinessProfile', args: [{}] })
    }
  );
  assert.equal(bizRes.status, 200);
  // Confirm body is still readable by caller after clone()
  const bizBody = await bizRes.json();
  assert.equal(bizBody.ok, false);
  assert.equal(captured.length, 1);
  assert.equal(captured[0].subsystem, 'BAILEYS_XMPP');
  assert.equal(captured[0].code, 'WABIZ_FORBIDDEN_NON_BUSINESS');
  assert.equal(captured[0].waPlatform, 'android');
  assert.match(captured[0].message, /forbidden/i);

  // Case 2: `{ skipped: true }` presence no-op is NOT logged as an error
  await instrumentedFetch('https://prod.engine/api/v1/instances/5c78d358/invoke', {
    method: 'POST',
    body: JSON.stringify({ method: 'sendPresenceUpdate', args: ['composing'] })
  });
  assert.equal(captured.length, 1);

  // Case 3: `x-devlogger-probe: 1` probe failure is skipped so probes never self-loop
  await instrumentedFetch('https://prod.engine/api/v1/instances/5c78d358/invoke-404', {
    method: 'POST',
    headers: { 'x-devlogger-probe': '1' }
  });
  assert.equal(captured.length, 1);

  // Case 4: Real `/invoke-404` without probe header IS captured
  await instrumentedFetch('https://prod.engine/api/v1/instances/5c78d358/invoke-404', {
    method: 'POST'
  });
  assert.equal(captured.length, 2);
  assert.equal(captured[1].httpStatus, 404);

  // Case 5: Relative `/api/v1/utils/test-cardapio` HTTP 200 proxy `{ status: 502 }` IS captured as GASTROFOOD
  await instrumentedFetch('/api/v1/utils/test-cardapio', { method: 'POST' });
  assert.equal(captured.length, 3);
  assert.equal(captured[2].subsystem, 'GASTROFOOD');
  assert.equal(captured[2].httpStatus, 502);

  // Case 6: Supabase PGRST204 IS captured as SUPABASE_RLS
  await instrumentedFetch('https://yzbxsxabzncdzuxvlppt.supabase.co/rest/v1/messages?select=media_type', {
    method: 'GET'
  });
  assert.equal(captured.length, 4);
  assert.equal(captured[3].subsystem, 'SUPABASE_RLS');
  assert.equal(captured[3].code, 'PGRST204');

  // Case 7: Real AbortController HTTP timeout (25s) IS captured as HTTP_TIMEOUT (NOT swallowed!)
  const timeoutCtrl = new AbortController();
  timeoutCtrl.abort();
  await assert.rejects(
    () =>
      instrumentedFetch('https://prod.engine/api/v1/instances/5c78d358/slow-timeout', {
        method: 'POST',
        signal: timeoutCtrl.signal
      }),
    /aborted/i
  );
  assert.equal(captured.length, 5);
  assert.equal(captured[4].code, 'HTTP_TIMEOUT');
  assert.equal(captured[4].severity, 'high');
  assert.equal(captured[4].requiresAction, true);

  // Case 8: Instant GET navigation unmount abort (30ms) is NOT logged as a timeout
  const navCtrl = new AbortController();
  navCtrl.abort('navigation');
  await assert.rejects(() =>
    instrumentedFetch('https://prod.engine/api/v1/quick-unmount', {
      method: 'GET',
      signal: navCtrl.signal
    })
  );
  assert.equal(captured.length, 5);

  // Direct unit checks on classifyFetchAbort & inspectLogicalApiJsonBody
  assert.deepEqual(
    classifyFetchAbort({
      error: new DOMException('Timed out', 'TimeoutError'),
      elapsedMs: 100
    }),
    { isAbort: true, isTimeout: true }
  );
  assert.equal(
    inspectLogicalApiJsonBody('/api/v1/instances/abc/invoke', {
      ok: false,
      error: 'forbidden',
      code: 'WABIZ_FORBIDDEN_NON_BUSINESS'
    }).isLogicalError,
    true
  );
  assert.equal(
    inspectLogicalApiJsonBody('/api/v1/instances/abc/invoke', {
      ok: false,
      skipped: true
    }).isLogicalError,
    false
  );
});

test('per-fingerprint deduplication increments occurrences + preserves firstSeen/lastSeen while keeping distinct Supabase errors separate', () => {
  let records = [];

  // Same error fired 3 times across different timestamps -> 1 record with occurrences = 3
  records = upsertFingerprintedEvent(records, {
    level: 'error',
    subsystem: 'BAILEYS_XMPP',
    code: 'WABIZ_FORBIDDEN_NON_BUSINESS',
    method: 'POST',
    endpoint: 'https://alpha/api/v1/instances/5c78d358/invoke',
    httpStatus: 200,
    message: '[WABIZ_FORBIDDEN_NON_BUSINESS] POST /invoke: forbidden',
    timestamp: '2026-12-20T22:00:01.000Z'
  });
  records = upsertFingerprintedEvent(records, {
    level: 'error',
    subsystem: 'BAILEYS_XMPP',
    code: 'WABIZ_FORBIDDEN_NON_BUSINESS',
    method: 'POST',
    endpoint: 'https://alpha/api/v1/instances/5c78d358/invoke?ts=999',
    httpStatus: 200,
    message: '[WABIZ_FORBIDDEN_NON_BUSINESS] POST /invoke: forbidden',
    timestamp: '2026-12-20T22:00:05.000Z'
  });
  records = upsertFingerprintedEvent(records, {
    level: 'error',
    subsystem: 'BAILEYS_XMPP',
    code: 'WABIZ_FORBIDDEN_NON_BUSINESS',
    method: 'POST',
    endpoint: 'https://alpha/api/v1/instances/5c78d358/invoke',
    httpStatus: 200,
    message: '[WABIZ_FORBIDDEN_NON_BUSINESS] POST /invoke: forbidden',
    timestamp: '2026-12-20T22:00:12.000Z'
  });

  assert.equal(records.length, 1);
  assert.equal(records[0].occurrences, 3);
  assert.equal(records[0].firstSeen, '2026-12-20T22:00:01.000Z');
  assert.equal(records[0].lastSeen, '2026-12-20T22:00:12.000Z');

  // Two DIFFERENT Supabase errors 50ms apart (previously muted by 5s global cooldown!) are BOTH kept
  records = upsertFingerprintedEvent(records, {
    level: 'error',
    subsystem: 'SUPABASE_RLS',
    code: 'PGRST204',
    method: 'GET',
    endpoint: 'https://yzbxsxabzncdzuxvlppt.supabase.co/rest/v1/messages',
    httpStatus: 400,
    message: 'Could not find media_type in schema cache',
    timestamp: '2026-12-20T22:00:12.050Z'
  });
  records = upsertFingerprintedEvent(records, {
    level: 'error',
    subsystem: 'SUPABASE_RLS',
    code: '42501',
    method: 'PATCH',
    endpoint: 'https://yzbxsxabzncdzuxvlppt.supabase.co/rest/v1/companies',
    httpStatus: 403,
    message: 'new row violates row-level security policy for table companies',
    timestamp: '2026-12-20T22:00:12.100Z'
  });

  assert.equal(records.length, 3);

  // Cross-layer report (fetch_interceptor + ui_handler within 200ms for the exact same click) coalesces without double-counting
  let crossLayer = [];
  crossLayer = upsertFingerprintedEvent(crossLayer, {
    level: 'error',
    subsystem: 'BAILEYS_XMPP',
    code: 'WABIZ_FORBIDDEN_NON_BUSINESS',
    method: 'POST',
    endpoint: '/api/v1/instances/123/invoke',
    message: 'forbidden',
    origin: 'fetch_interceptor',
    timestamp: '2026-12-20T22:01:00.000Z'
  });
  crossLayer = upsertFingerprintedEvent(crossLayer, {
    level: 'error',
    subsystem: 'BAILEYS_XMPP',
    code: 'WABIZ_FORBIDDEN_NON_BUSINESS',
    method: 'POST',
    endpoint: '/api/v1/instances/123/invoke',
    message: 'forbidden',
    origin: 'ui_handler',
    timestamp: '2026-12-20T22:01:00.120Z'
  });
  assert.equal(crossLayer.length, 1);
  assert.equal(crossLayer[0].occurrences, 1);

  // Fingerprint strips volatile timestamps and ms latencies
  const fp1 = buildTelemetryFingerprint({
    subsystem: 'API_GATEWAY',
    level: 'error',
    method: 'POST',
    url: 'https://prod/api/v1/test?ts=1',
    message: 'Timeout at 2026-12-20T22:00:01.123Z after 479ms'
  });
  const fp2 = buildTelemetryFingerprint({
    subsystem: 'API_GATEWAY',
    level: 'error',
    method: 'POST',
    url: 'https://prod/api/v1/test?ts=2',
    message: 'Timeout at 2026-12-20T22:05:59.999Z after 512ms'
  });
  assert.equal(fp1, fp2);
});

test('diagnosticFormatter redacts secrets/JWTs and formats 1-click diagnostic blocks with occurrences & context', () => {
  const redacted = redactDiagnosticValue({
    authorization: 'Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.secretpayload',
    'x-api-key': '356c087d9-secret',
    note: 'Header Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.inlineToken failed',
    safeField: 'burguer-plus'
  });
  assert.equal(redacted.authorization, '[REDACTED]');
  assert.equal(redacted['x-api-key'], '[REDACTED]');
  assert.match(redacted.note, /Bearer \[REDACTED_JWT\]/);
  assert.equal(redacted.safeField, 'burguer-plus');

  const report = formatBulkDiagnosticReport(
    [
      {
        id: '1',
        type: 'error',
        subsystem: 'BAILEYS_XMPP',
        code: 'WABIZ_FORBIDDEN_NON_BUSINESS',
        message: 'WhatsApp Pessoal não suporta Perfil Comercial na Meta',
        source: 'BaileysInstanceHubModal',
        timestamp: '2026-12-20T22:10:00.000Z',
        firstSeen: '2026-12-20T22:09:00.000Z',
        lastSeen: '2026-12-20T22:10:00.000Z',
        occurrences: 4,
        severity: 'high',
        nodeId: 'ALFA-A',
        waPlatform: 'android',
        tenantId: '8b1e427b-2321-4ea7-9d7e-90f7d5cbad21',
        instanceId: '5c78d358-d449-41c4-b396-a04ab20a39e4',
        httpStatus: 200,
        endpoint: '/api/v1/instances/5c78d358/invoke',
        method: 'POST'
      }
    ],
    {
      appVersion: '9.0.0',
      serverVersion: '8.7.2',
      nodeId: 'PROD-C',
      route: '/chat',
      tenantId: '8b1e427b-2321-4ea7-9d7e-90f7d5cbad21',
      companyName: 'X-Point Soluções'
    }
  );

  assert.match(report, /x4/);
  assert.match(report, /WABIZ_FORBIDDEN_NON_BUSINESS/);
  assert.match(report, /ALFA-A/);
  assert.match(report, /"waPlatform": "android"/);
  assert.match(report, /App `v9\.0\.0`/);

  const single = formatSingleDiagnosticBlock(
    {
      id: '2',
      type: 'error',
      subsystem: 'SUPABASE_RLS',
      code: 'COMPANY_SETTINGS_RLS_ZERO_ROWS',
      message: '0 rows updated',
      source: 'Supabase RLS Guard',
      timestamp: '2026-12-20T22:10:00.000Z'
    },
    { appVersion: '9.0.0' }
  );
  assert.match(single, /SUPABASE_RLS/);
});

test('urlHelper lazy PIX_EMV_REGEX parses multiple Pix EMV codes on the same line without greedy over-matching', () => {
  const emv1 =
    '00020126580014br.gov.bcb.pix0136123e4567-e89b-12d3-a456-4266141740005204000053039865802BR5913BURGUER PLUS6009SAO PAULO62070503***6304A1B2';
  const emv2 =
    '00020126580014br.gov.bcb.pix0136987e6543-e21b-12d3-a456-4266141749995204000053039865802BR5913XPOINT TESTE6009SAO PAULO62070503***6304C3D4';

  const combinedLine = `Pague o pedido 1: ${emv1} ou veja https://menu.burguerplus.com.br/pedido e o pedido 2: ${emv2} ref 6304FFFFFim`;

  assert.equal(containsPixEmvPayload(combinedLine), true);

  const matches = combinedLine.match(PIX_EMV_REGEX) || [];
  assert.equal(
    matches.length,
    2,
    'Lazy PIX_EMV_REGEX must match each EMV code individually instead of greedily merging them'
  );
  assert.equal(matches[0], emv1);
  assert.equal(matches[1], emv2);

  // URL between the two EMV codes MUST be preserved and extracted!
  const extractedUrls = extractUrlsFromText(combinedLine);
  assert.equal(extractedUrls.length, 1);
  assert.equal(extractedUrls[0].normalized, 'https://menu.burguerplus.com.br/pedido');

  const segments = parseTextToSegments(combinedLine);
  const urlSegments = segments.filter((s) => s.type === 'url');
  assert.equal(urlSegments.length, 1);
  assert.equal(urlSegments[0].href, 'https://menu.burguerplus.com.br/pedido');

  // Accidental https:// prefix on two EMV codes on same line are both stripped cleanly
  const normalized = normalizeUrlsInText(`Pix A: https://${emv1} Link: menu.burguerplus.com.br/ok Pix B: http://${emv2}`);
  assert.ok(normalized.includes(`Pix A: ${emv1}`));
  assert.ok(normalized.includes('https://menu.burguerplus.com.br/ok'));
  assert.ok(normalized.includes(`Pix B: ${emv2}`));
});

test('codebase structural guards: Monkey QA removed, top-level ErrorBoundary active, tenant_labels Realtime isolated, and batch resolve clears snooze', () => {
  const devLoggerSrc = fs.readFileSync(path.join(repoRoot, 'src/components/DevLogger.tsx'), 'utf8');
  assert.equal(
    devLoggerSrc.includes('executeMonkeyAction'),
    false,
    'Monkey QA DOM clicker must be completely removed from DevLogger.tsx'
  );
  assert.equal(
    devLoggerSrc.includes('ASTS Diagnóstico Temporário'),
    false,
    'Live production dummy contact insert must be completely removed from DevLogger.tsx'
  );
  assert.ok(
    devLoggerSrc.includes('Copiar Diagnóstico'),
    'DevLogger.tsx must expose 1-click Copiar Diagnóstico action'
  );

  const appSrc = fs.readFileSync(path.join(repoRoot, 'src/App.tsx'), 'utf8');
  const devLoggerIdx = appSrc.indexOf('<DevLogger />');
  const boundaryIdx = appSrc.indexOf('<ErrorBoundary>\n      <Suspense') !== -1
    ? appSrc.indexOf('<ErrorBoundary>\n      <Suspense')
    : appSrc.indexOf('<ErrorBoundary>\r\n      <Suspense');
  const routesIdx = appSrc.indexOf('<Routes>');
  assert.ok(devLoggerIdx !== -1 && boundaryIdx !== -1 && routesIdx !== -1);
  assert.ok(
    devLoggerIdx < boundaryIdx && boundaryIdx < routesIdx,
    '<DevLogger /> must remain outside top-level <ErrorBoundary> wrapping <Routes>'
  );

  const chatStoreSrc = fs.readFileSync(path.join(repoRoot, 'src/store/chatStore.ts'), 'utf8');
  assert.ok(
    chatStoreSrc.includes('realtime_labels_${tenantId}'),
    'chatStore.ts must isolate tenant_labels into its own Realtime channel'
  );
  assert.ok(
    chatStoreSrc.includes('persistCompanySettingsPatch('),
    'chatStore.ts updateTenantSettings must use persistCompanySettingsPatch with 1-row verification'
  );
  assert.ok(
    chatStoreSrc.includes("snoozed_until: null,\n            snoozed_at: null,\n            snoozed_by: null,\n            unread_count: 0") ||
      chatStoreSrc.includes("snoozed_until: null,\r\n            snoozed_at: null,\r\n            snoozed_by: null,\r\n            unread_count: 0"),
    'chatStore.ts batch resolve must clear snoozed_until, snoozed_at, snoozed_by, and unread_count'
  );
});

test('backend sync cursor contract: full /recent hydration runs WITHOUT since after an earlier includeFullRecent=false poll, then incremental on subsequent open polls', async () => {
  resetBackendSyncCursors();

  const requestedUrls = [];
  const capturedEvents = [];
  const tenantA = '6685f96a-1d2f-43d3-b94c-b42e0880279e';
  const tenantB = '11111111-2222-3333-4444-555555555555';
  const nodes = [{ nodeId: 'PROD-C', label: 'Produção (PROD-C)', baseUrl: 'https://prod.example.com' }];
  const headers = { 'x-devlogger-probe': '1', 'x-tenant-id': tenantA };

  const fakeFetch = async (url) => {
    const urlStr = String(url);
    requestedUrls.push(urlStr);

    if (urlStr.includes('/api/v1/system/logs/recent-errors')) {
      // Simulate empty in-memory errorBuffer at boot (advances nodeLastSyncCursor to Date.now())
      return new Response(JSON.stringify({ ok: true, errors: [] }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }

    if (urlStr.includes('/api/v1/system/logs/recent?')) {
      const parsedUrl = new URL(urlStr);
      const sinceParam = parsedUrl.searchParams.get('since');
      const recentTs1 = new Date(Date.now() - 25 * 60 * 1000).toISOString();
      const recentTs2 = new Date(Date.now() - 20 * 60 * 1000).toISOString();
      const recentTs3 = new Date(Date.now() - 18 * 60 * 1000).toISOString();
      if (!sinceParam) {
        // Recent (<60m) DB system_logs older than boot timestamp MUST be returned and ingested!
        return new Response(
          JSON.stringify({
            ok: true,
            logs: [
              {
                id: 'hist-1',
                level: 'warn',
                subsystem: 'BAILEYS_XMPP',
                code: 'WABIZ_FORBIDDEN_NON_BUSINESS',
                message: '[WABIZ_FORBIDDEN_NON_BUSINESS] Meta bloqueou catálogo nativo em chip pessoal',
                tenant_id: tenantA,
                requires_action: true,
                count: 4,
                waPlatform: 'iphone',
                created_at: recentTs1
              },
              {
                id: 'hist-2',
                level: 'error',
                subsystem: 'API_GATEWAY',
                message: 'Non-actionable historical error with requires_action=false',
                tenant_id: tenantA,
                requires_action: false,
                created_at: recentTs2
              },
              {
                id: 'cross-tenant-leak',
                level: 'error',
                subsystem: 'GASTROFOOD',
                message: '[Gastrofood API] Falha de outro cliente',
                tenant_id: tenantB,
                requires_action: true,
                created_at: recentTs3
              }
            ]
          }),
          {
            status: 200,
            headers: { 'content-type': 'application/json' }
          }
        );
      }

      // Subsequent incremental poll WITH since
      return new Response(
        JSON.stringify({
          ok: true,
          logs: [
            {
              id: 'inc-1',
              level: 'error',
              subsystem: 'SUPABASE_RLS',
              code: 'COMPANY_SETTINGS_RLS_ZERO_ROWS',
              message: 'Incremental RLS error after boot',
              tenantId: tenantA,
              requiresAction: true,
              occurrences: 2,
              timestamp: new Date(Date.now() + 1000).toISOString()
            }
          ]
        }),
        {
          status: 200,
          headers: { 'content-type': 'application/json' }
        }
      );
    }

    return new Response('Not Found', { status: 404 });
  };

  // 1. Boot background poll with drawer closed (includeFullRecent: false)
  const bootIngested = await runBackendErrorSync({
    activeTenantId: tenantA,
    includeFullRecent: false,
    nodes,
    headers,
    isPlatformAdmin: false,
    fetchImpl: fakeFetch,
    onEvent: (ev) => capturedEvents.push(ev)
  });

  assert.equal(bootIngested, 0);
  assert.equal(requestedUrls.length, 1);
  assert.match(requestedUrls[0], /\/api\/v1\/system\/logs\/recent-errors\?since=0&tenantId=/);

  // 2. User opens DevLogger drawer (includeFullRecent: true) -> MUST fetch /recent WITHOUT `since`!
  const firstOpenIngested = await runBackendErrorSync({
    activeTenantId: tenantA,
    includeFullRecent: true,
    nodes,
    headers,
    isPlatformAdmin: false,
    fetchImpl: fakeFetch,
    onEvent: (ev) => capturedEvents.push(ev)
  });

  assert.equal(requestedUrls.length, 2);
  const firstRecentUrl = new URL(requestedUrls[1]);
  assert.equal(firstRecentUrl.pathname, '/api/v1/system/logs/recent');
  assert.equal(
    firstRecentUrl.searchParams.get('lookbackMinutes'),
    '60',
    'Automatic drawer-open hydration MUST pass lookbackMinutes=60 by default'
  );
  assert.equal(
    firstRecentUrl.searchParams.get('since'),
    null,
    'First includeFullRecent=true hydration MUST NOT pass boot `since` cursor so historical system_logs are loaded'
  );
  assert.equal(firstRecentUrl.searchParams.get('tenantId'), tenantA);

  // Cross-tenant row (`tenantB`) filtered out; 2 rows for `tenantA` ingested!
  assert.equal(firstOpenIngested, 2);
  assert.equal(capturedEvents.length, 2);
  assert.equal(capturedEvents[0].code, 'WABIZ_FORBIDDEN_NON_BUSINESS');
  assert.equal(capturedEvents[0].requiresAction, true, 'snake_case requires_action=true on warn must map to requiresAction=true');
  assert.equal(capturedEvents[0].occurrences, 4, 'count=4 must map to occurrences=4');
  assert.equal(capturedEvents[0].waPlatform, 'iphone');
  assert.equal(capturedEvents[1].requiresAction, false, 'explicit requires_action=false on error must be preserved');

  // 3. Second poll with drawer open (includeFullRecent: true) -> MUST NOW pass `since=<cursor>`!
  const secondOpenIngested = await runBackendErrorSync({
    activeTenantId: tenantA,
    includeFullRecent: true,
    nodes,
    headers,
    isPlatformAdmin: false,
    fetchImpl: fakeFetch,
    onEvent: (ev) => capturedEvents.push(ev)
  });

  assert.equal(requestedUrls.length, 3);
  const secondRecentUrl = new URL(requestedUrls[2]);
  assert.equal(secondRecentUrl.pathname, '/api/v1/system/logs/recent');
  assert.ok(
    Number(secondRecentUrl.searchParams.get('since')) > 0,
    'Subsequent includeFullRecent=true polls MUST pass `since` cursor for incremental fetching'
  );
  assert.equal(secondOpenIngested, 1);
  assert.equal(capturedEvents[2].occurrences, 2);

  resetBackendSyncCursors();
});

test('multi-tenant SSE filter & Seam 2 global_api_key security guards (no public VITE_EVOLUTION_GLOBAL_API_KEY fallback)', () => {
  const tenantA = '6685f96a-1d2f-43d3-b94c-b42e0880279e';
  const tenantB = '99999999-8888-7777-6666-555555555555';

  assert.equal(isLogItemAllowedForTenant({ tenantId: tenantA }, tenantA, false), true);
  assert.equal(isLogItemAllowedForTenant({ tenant_id: tenantB }, tenantA, false), false);
  assert.equal(isLogItemAllowedForTenant({ details: { company_id: tenantB } }, tenantA, false), false);
  assert.equal(
    isLogItemAllowedForTenant({ tenant_id: tenantB }, tenantA, true, false),
    false,
    'Scoped tenant view must NOT mix cross-tenant logs unless global scope is toggled on'
  );
  assert.equal(
    isLogItemAllowedForTenant({ tenant_id: tenantB }, tenantA, true, true),
    true,
    'Platform admin with global scope enabled receives cross-tenant & global logs'
  );
  assert.equal(
    isLogItemAllowedForTenant({ message: 'global server boot event' }, tenantA, false),
    false,
    'Unscoped tenant_id: null backend events must NOT leak into non-admin customer workspaces'
  );
  assert.equal(
    isLogItemAllowedForTenant({ message: 'global server boot event' }, null, true),
    true
  );

  const engineAuthSrc = fs.readFileSync(path.join(repoRoot, 'src/utils/engineAuthHeaders.ts'), 'utf8');
  assert.equal(
    engineAuthSrc.includes('return fallbackEnvKey || null'),
    false,
    'resolveTenantGlobalApiKey must NEVER fall back to public VITE_EVOLUTION_GLOBAL_API_KEY'
  );
  assert.ok(
    engineAuthSrc.includes('.update({ global_api_key: generatedKey })') &&
      engineAuthSrc.includes(".is('global_api_key', null)"),
    'resolveTenantGlobalApiKey must self-heal missing per-tenant global_api_key via masterSupabase'
  );

  const adminDashSrc = fs.readFileSync(path.join(repoRoot, 'src/pages/AdminDashboard.tsx'), 'utf8');
  assert.ok(
    adminDashSrc.includes('global_api_key: crypto.randomUUID()') &&
      adminDashSrc.includes('import.meta.env.VITE_API_URL || resolveEngineBaseUrl()'),
    'AdminDashboard.tsx must generate global_api_key on new companies and use resolveEngineBaseUrl()'
  );

  const clientLoginSrc = fs.readFileSync(path.join(repoRoot, 'src/pages/ClientLogin.tsx'), 'utf8');
  assert.ok(
    clientLoginSrc.includes('global_api_key: crypto.randomUUID()'),
    'ClientLogin.tsx must generate global_api_key on newly created Google companies'
  );

  const devLoggerSrc = fs.readFileSync(path.join(repoRoot, 'src/components/DevLogger.tsx'), 'utf8');
  assert.ok(
    devLoggerSrc.includes('/api/v1/system/logs/stream${streamTenantQuery}') &&
      devLoggerSrc.includes('isLogItemAllowedForTenant(') &&
      devLoggerSrc.includes('acknowledgeBackendLogs(') &&
      devLoggerSrc.includes('logItem?.requiresAction ??'),
    'DevLogger.tsx must scope SSE /stream by tenantId, support permanent DB ack, and read requiresAction ?? requires_action'
  );
});

test('engineAuthHeaders x-api-key vs apikey separation: never copies companies.global_api_key into instance-scoped apikey header', () => {
  const companyGlobalKey = 'comp-global-uuid-key-1111';
  const instanceSecretKey = 'inst-baileys-key-2222';
  const publicBundleKey = '356c087d9-4073-4ceb-986a-09083992518c';

  // 1. invokeBaileysAction / BaileysInstanceHubModal default placeholder key -> x-api-key set, apikey OMITTED!
  const hubDefaultPair = resolveEngineApiKeyHeaderPair({
    tenantGlobalApiKey: companyGlobalKey,
    explicitApiKey: publicBundleKey,
    publicBundleKey
  });
  assert.equal(hubDefaultPair.xApiKey, companyGlobalKey);
  assert.equal(
    hubDefaultPair.instanceApiKey,
    null,
    'Placeholder/public key must NOT set instanceApiKey (`apikey` header)'
  );

  // 2. Company-scoped call without explicitApiKey -> x-api-key set, apikey OMITTED!
  const companyCallPair = resolveEngineApiKeyHeaderPair({
    tenantGlobalApiKey: companyGlobalKey,
    explicitApiKey: null,
    publicBundleKey
  });
  assert.equal(companyCallPair.xApiKey, companyGlobalKey);
  assert.equal(
    companyCallPair.instanceApiKey,
    null,
    'Omitted explicitApiKey must NEVER copy companies.global_api_key into `apikey` header'
  );

  // 3. INTERNAL_KEY placeholder -> x-api-key set, apikey OMITTED!
  const internalKeyPair = resolveEngineApiKeyHeaderPair({
    tenantGlobalApiKey: companyGlobalKey,
    explicitApiKey: 'INTERNAL_KEY',
    publicBundleKey
  });
  assert.equal(internalKeyPair.xApiKey, companyGlobalKey);
  assert.equal(internalKeyPair.instanceApiKey, null);

  // 4. Real per-instance whatsapp_instances.api_key supplied -> x-api-key gets company key AND apikey gets instance key!
  const explicitInstancePair = resolveEngineApiKeyHeaderPair({
    tenantGlobalApiKey: companyGlobalKey,
    explicitApiKey: instanceSecretKey,
    publicBundleKey
  });
  assert.equal(explicitInstancePair.xApiKey, companyGlobalKey);
  assert.equal(explicitInstancePair.instanceApiKey, instanceSecretKey);

  // 5. Structural check on src/utils/engineAuthHeaders.ts
  const engineAuthSrc = fs.readFileSync(path.join(repoRoot, 'src/utils/engineAuthHeaders.ts'), 'utf8');
  assert.equal(
    engineAuthSrc.includes("headers['apikey'] = resolvedApiKey"),
    false,
    "engineAuthHeaders.ts must NEVER assign resolvedApiKey to headers['apikey']"
  );
  assert.ok(
    engineAuthSrc.includes("if (resolvedApiKey) {\n    headers['x-api-key'] = resolvedApiKey;\n  }\n  if (cleanExplicitKey) {\n    headers['apikey'] = cleanExplicitKey;\n  }") ||
      engineAuthSrc.includes("if (resolvedApiKey) {\r\n    headers['x-api-key'] = resolvedApiKey;\r\n  }\r\n  if (cleanExplicitKey) {\r\n    headers['apikey'] = cleanExplicitKey;\r\n  }"),
    "engineAuthHeaders.ts must strictly guard headers['apikey'] behind if (cleanExplicitKey)"
  );
});

test('multi-node PROD-C + ALFA-A sync: never polls shared /recent DB on ALFA-A, preserves Frontend/PROD-C source, honors cleared watermark, and formats Error args without [object Object]', async () => {
  resetBackendSyncCursors();

  const tenantBp = '9057ca36-0b29-4fe5-89fb-be5e13387030';
  const nodes = [
    { nodeId: 'PROD-C', label: 'Produção (PROD-C)', baseUrl: 'https://prod.engine' },
    { nodeId: 'ALFA-A', label: 'Homologação (ALFA-A)', baseUrl: 'https://alpha.engine' }
  ];

  const calledUrls = [];
  const emitted = [];

  const mockFetch = async (url) => {
    const u = String(url);
    calledUrls.push(u);

    if (u.startsWith('https://prod.engine/api/v1/system/logs/recent?')) {
      return new Response(
        JSON.stringify({
          ok: true,
          logs: [
            {
              id: 'prod-db-1',
              level: 'error',
              subsystem: 'AUTOMATION_AI',
              code: 'JS_TYPE_ERROR',
              message: '[CrmCopilot API] Erro no PROD-C',
              tenantId: tenantBp,
              nodeId: 'PROD-C',
              originSource: 'Servidor Node.js (PROD-C)',
              timestamp: '2026-12-20T10:00:00.000Z'
            },
            {
              id: 'fe-db-1',
              level: 'error',
              subsystem: 'AUTOMATION_AI',
              message: 'HTTP Error 500 em POST',
              tenantId: tenantBp,
              isFrontend: true,
              originSource: 'Fetch (Node Server)',
              nodeId: 'PROD-C',
              endpoint: 'https://owckk0k8w8soo40w40owc4ss.69.62.92.212.sslip.io/api/v1/crm-copilot/interact',
              method: 'POST',
              httpStatus: 500,
              timestamp: '2026-12-20T10:00:01.000Z'
            },
            {
              id: 'resolved-db-1',
              level: 'error',
              subsystem: 'API_GATEWAY',
              message: 'Já resolvido anteriormente',
              tenantId: tenantBp,
              resolved: true,
              timestamp: '2026-12-20T10:00:02.000Z'
            }
          ]
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }

    // ALFA-A should ONLY receive `/recent-errors` (RAM buffer), NEVER `/recent`!
    if (u.startsWith('https://alpha.engine/api/v1/system/logs/recent-errors')) {
      return new Response(JSON.stringify({ ok: true, errors: [] }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }

    throw new Error(`Unexpected URL fetched: ${u}`);
  };

  const fixedNowMs = new Date('2026-12-20T10:30:00.000Z').getTime();

  await runBackendErrorSync({
    activeTenantId: tenantBp,
    includeFullRecent: true,
    nowMs: fixedNowMs,
    nodes,
    headers: { 'x-devlogger-probe': '1' },
    isPlatformAdmin: true,
    fetchImpl: mockFetch,
    onEvent: (ev) => emitted.push(ev)
  });

  // Verify ALFA-A was NEVER queried on `/recent` (shared DB)
  assert.equal(
    calledUrls.some((u) => u.startsWith('https://alpha.engine/api/v1/system/logs/recent?')),
    false,
    'ALFA-A must NEVER be queried for shared DB `/recent` rows'
  );
  assert.equal(emitted.length, 2, 'Resolved row must be skipped; 2 active rows emitted');
  assert.equal(emitted[0].source, 'Servidor Node.js (PROD-C)');
  assert.equal(emitted[0].nodeId, 'PROD-C');
  assert.equal(emitted[1].source, 'Fetch (Node Server)');
  assert.equal(emitted[1].httpStatus, 500);
  assert.match(emitted[1].endpoint, /\/api\/v1\/crm-copilot\/interact/);

  // Verify cleared watermark blocks older historical logs on fresh hydration
  resetBackendSyncCursors();
  setBackendClearedWatermark(tenantBp, new Date('2026-12-20T12:00:00.000Z').getTime());
  const emittedAfterClear = [];
  await runBackendErrorSync({
    activeTenantId: tenantBp,
    includeFullRecent: true,
    nowMs: fixedNowMs,
    nodes,
    headers: { 'x-devlogger-probe': '1' },
    isPlatformAdmin: true,
    fetchImpl: mockFetch,
    onEvent: (ev) => emittedAfterClear.push(ev)
  });
  assert.equal(
    emittedAfterClear.length,
    0,
    'Historical logs older than cleared watermark must never resurrect'
  );

  // Verify formatConsoleTelemetryArgs appends Error.message and never produces `[object Object]`
  const formattedConsole = formatConsoleTelemetryArgs([
    '[CrmCopilot] Erro na interação:',
    new TypeError('(eligibleBots || []).filter is not a function')
  ]);
  assert.equal(
    formattedConsole.message,
    '[CrmCopilot] Erro na interação: (eligibleBots || []).filter is not a function'
  );
  assert.equal(formattedConsole.message.includes('[object Object]'), false);
  assert.equal(formattedConsole.serializedArgs[1].name, 'TypeError');
  assert.ok(formattedConsole.serializedArgs[1].stack);

  // Verify diagnosticFormatter labels unscoped backend logs as 'Global / Infraestrutura' instead of active companyName
  const globalBlock = formatSingleDiagnosticBlock(
    {
      id: 'g-1',
      type: 'warn',
      subsystem: 'SUPABASE_RLS',
      code: 'WA_CONNECTION_EVENT_AUDIT_TIMEOUT',
      message: '[SessionManager/LogEvent] Oscilação transitória',
      source: 'Servidor Node.js (PROD-C)',
      origin: 'backend_sync',
      timestamp: '2026-12-20T23:00:00.000Z'
    },
    {
      appVersion: '9.0.1',
      serverVersion: '8.7.3',
      nodeId: 'PROD-C',
      route: '/chat',
      tenantId: tenantBp,
      companyName: 'Burguer Plus'
    }
  );
  assert.match(globalBlock, /"tenantId": null/);
  assert.match(globalBlock, /"companyName": "Global \/ Infraestrutura"/);
  assert.equal(globalBlock.includes('"companyName": "Burguer Plus"'), false);

  resetBackendSyncCursors();
});

test('lookbackMinutes=60 default cutoff stops 2-day-old and 6-day-old historical system_logs from lighting up beacon while allowing on-demand 1440m (24h) sync', async () => {
  resetBackendSyncCursors();
  assert.equal(DEFAULT_LIVE_LOOKBACK_MINUTES, 60);

  const tenantId = '8b1e427b-2321-4ea7-9d7e-90f7d5cbad21';
  const nowMs = new Date('2026-12-20T20:00:00.000Z').getTime();
  const sixDaysOldIso = new Date(nowMs - 6 * 24 * 60 * 60 * 1000).toISOString(); // Dec 14
  const twoDaysOldIso = new Date(nowMs - 2 * 24 * 60 * 60 * 1000).toISOString(); // Dec 18
  const fiveHoursOldIso = new Date(nowMs - 5 * 60 * 60 * 1000).toISOString(); // Earlier today (15:00)
  const twelveMinOldIso = new Date(nowMs - 12 * 60 * 1000).toISOString(); // Fresh (<60m)

  const nodes = [{ nodeId: 'PROD-C', label: 'Produção (PROD-C)', baseUrl: 'https://prod.engine' }];
  const requestedUrls = [];
  const hydratedEvents = [];

  const mockFetch = async (url) => {
    const u = String(url);
    requestedUrls.push(u);
    // Simulate unpatched/legacy `/recent` endpoint returning ancient Dec 14 - Dec 18 DB rows alongside today's rows
    return new Response(
      JSON.stringify({
        ok: true,
        logs: [
          {
            id: 'fresh-12m',
            level: 'error',
            subsystem: 'API_GATEWAY',
            message: 'HTTP 502 Bad Gateway fresh error',
            tenant_id: tenantId,
            created_at: twelveMinOldIso
          },
          {
            id: 'today-5h',
            level: 'error',
            subsystem: 'GASTROFOOD',
            message: '[Gastrofood] Timeout 5 hours ago earlier today',
            tenant_id: tenantId,
            created_at: fiveHoursOldIso
          },
          {
            id: 'ancient-2d',
            level: 'error',
            subsystem: 'SUPABASE_RLS',
            message: '2-day-old historical DB error from Dec 18',
            tenant_id: tenantId,
            created_at: twoDaysOldIso
          },
          {
            id: 'ancient-6d',
            level: 'error',
            subsystem: 'BAILEYS_XMPP',
            message: '6-day-old historical DB error from Dec 14',
            tenant_id: tenantId,
            created_at: sixDaysOldIso
          }
        ]
      }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    );
  };

  // 1. Automatic drawer-open hydration (defaults to lookbackMinutes: 60)
  const autoCount = await runBackendErrorSync({
    activeTenantId: tenantId,
    includeFullRecent: true,
    nowMs,
    nodes,
    headers: { 'x-devlogger-probe': '1' },
    isPlatformAdmin: false,
    fetchImpl: mockFetch,
    onEvent: (ev) => hydratedEvents.push(ev)
  });

  const autoUrl = new URL(requestedUrls[0]);
  assert.equal(autoUrl.searchParams.get('lookbackMinutes'), '60');
  assert.equal(autoCount, 1, 'Automatic 60m hydration must ingest ONLY the fresh <60m row');
  assert.equal(hydratedEvents.length, 1);
  assert.equal(hydratedEvents[0].message, 'HTTP 502 Bad Gateway fresh error');

  // 2. User explicitly clicks "Hoje" or "Sincronizar Nós" (lookbackMinutes: 1440 / 24h)
  const onDemandEvents = [];
  const onDemandCount = await runBackendErrorSync({
    activeTenantId: tenantId,
    includeFullRecent: true,
    lookbackMinutes: 1440,
    nowMs,
    nodes,
    headers: { 'x-devlogger-probe': '1' },
    isPlatformAdmin: false,
    fetchImpl: mockFetch,
    onEvent: (ev) => onDemandEvents.push(ev)
  });

  const onDemandUrl = new URL(requestedUrls[1]);
  assert.equal(onDemandUrl.searchParams.get('lookbackMinutes'), '1440');
  assert.equal(
    onDemandUrl.searchParams.get('since'),
    null,
    'Expanding lookback from 60m to 1440m must fetch full 24h window without 60m since cursor'
  );
  assert.equal(
    onDemandCount,
    1,
    '1440m (24h) sync ingests ONLY the newly uncovered earlier-today row without duplicating the <60m row or ingesting 2d/6d rows'
  );
  assert.equal(onDemandEvents.length, 1);
  assert.equal(onDemandEvents[0].message, '[Gastrofood] Timeout 5 hours ago earlier today');
  assert.equal(
    onDemandEvents.some((e) => e.message.includes('Dec 18') || e.message.includes('Dec 14')),
    false
  );

  resetBackendSyncCursors();
});

test('noisePolicy suppresses the 4 routine self-healing console/Realtime Aux patterns while keeping real Realtime & Supabase errors active', () => {
  const routineSelfHealingMessages = [
    {
      message:
        '[ChatDashboard] activeChannelFilter órfão de outra empresa detectado no carregamento. Resetando filtros...',
      level: 'warn'
    },
    {
      message:
        '[ChatDashboard] selectedChannelFilters com canais órfãos detectado no carregamento. Resetando filtros...',
      level: 'warn'
    },
    {
      message:
        '[chatStore] Filtro de canal órfão de outro tenant detectado. Higienizando para Todas as Caixas...',
      level: 'warn'
    },
    {
      message:
        '[Supabase Cloud] Oscilação de rede detectada no servidor Supabase (Auth Refresh). Auto-recuperando em 1210ms...',
      level: 'warn'
    },
    {
      message:
        '[Realtime Aux Channel] Canal secundário (contact_notes/appointments) retornou CHANNEL_ERROR; canal principal de mensagens permanece 100% ativo.',
      level: 'warn',
      code: 'REALTIME_AUX_CHANNEL_ERROR',
      subsystem: 'REALTIME'
    },
    {
      message:
        '[Realtime Aux Channel] Canal secundário (contact_notes/appointments) retornou TIMED_OUT; canal principal de mensagens permanece 100% ativo.',
      level: 'warn',
      code: 'REALTIME_AUX_TIMED_OUT',
      subsystem: 'REALTIME'
    }
  ];

  for (const item of routineSelfHealingMessages) {
    assert.equal(
      shouldSuppressTelemetryNoise(item),
      true,
      `Expected routine self-healing chatter to be suppressed: "${item.message}"`
    );
  }

  const realRealtimeAndSupabaseErrors = [
    {
      message: '[RealtimePublisher/Supabase] Falha ao publicar evento conversation.resolved',
      level: 'error',
      subsystem: 'REALTIME'
    },
    {
      message: 'Canal realtime_labels retornou CHANNEL_ERROR',
      level: 'warn',
      code: 'REALTIME_LABELS_CHANNEL_ERROR',
      subsystem: 'REALTIME'
    },
    {
      message:
        '[Supabase Cloud Network] Falha transitória de conexão com a API do Supabase após retentativas com backoff.',
      level: 'warn',
      subsystem: 'SUPABASE_RLS'
    }
  ];

  for (const realErr of realRealtimeAndSupabaseErrors) {
    assert.equal(
      shouldSuppressTelemetryNoise(realErr),
      false,
      `Expected real Realtime/Supabase anomaly NOT to be suppressed: "${realErr.message}"`
    );
  }
});

test('floating red beacon & Personal WhatsApp catalog responses: { skipped: true } is skipped and WABIZ_FORBIDDEN_NON_BUSINESS with savedLocally=true is warn/non-beacon', async () => {
  // Both `{ ok: true, skipped: true }` and `{ ok: false, skipped: true }` must be skipped cleanly
  assert.equal(
    inspectLogicalApiJsonBody('/api/v1/instances/5c78d358/invoke', {
      ok: true,
      skipped: true,
      products: []
    }).isLogicalError,
    false
  );
  assert.equal(
    inspectLogicalApiJsonBody('/api/v1/instances/5c78d358/invoke', {
      ok: false,
      skipped: true
    }).isLogicalError,
    false
  );

  // `WABIZ_FORBIDDEN_NON_BUSINESS` with `savedLocally: true` emits `warn` with `requiresAction: false`
  const emitted = [];
  const instrumented = createInstrumentedFetch(
    async () =>
      new Response(
        JSON.stringify({
          ok: false,
          code: 'WABIZ_FORBIDDEN_NON_BUSINESS',
          savedLocally: true,
          waPlatform: 'iphone',
          error: 'Personal WhatsApp does not support Meta Business Profile; saved locally'
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      ),
    (ev) => emitted.push(ev)
  );

  await instrumented('https://prod.engine/api/v1/instances/5c78d358/invoke', {
    method: 'POST',
    body: JSON.stringify({ method: 'updateBusinessProfile' })
  });

  assert.equal(emitted.length, 1);
  assert.equal(emitted[0].level, 'warn');
  assert.equal(emitted[0].requiresAction, false);

  // Red floating beacon predicate (`isActiveBeaconErrorLog`) must ONLY count active unresolved errors
  assert.equal(
    isActiveBeaconErrorLog({
      type: 'warn',
      code: 'WABIZ_FORBIDDEN_NON_BUSINESS',
      message: 'Saved locally on personal chip',
      details: { savedLocally: true }
    }),
    false
  );
  assert.equal(
    isActiveBeaconErrorLog({
      type: 'error',
      code: 'WABIZ_FORBIDDEN_NON_BUSINESS',
      message: 'Legacy persisted DB row with savedLocally=true',
      details: { savedLocally: true }
    }),
    false
  );
  assert.equal(
    isActiveBeaconErrorLog({
      type: 'error',
      message: 'Skipped catalog call',
      details: { skipped: true }
    }),
    false
  );
  assert.equal(
    isActiveBeaconErrorLog({
      type: 'error',
      message: 'Archived error',
      details: { resolved: true }
    }),
    false
  );
  assert.equal(
    isActiveBeaconErrorLog({
      type: 'error',
      code: 'HTTP_500',
      message: 'HTTP 500 (POST /api/v1/crm-copilot/interact): Internal Server Error',
      timestamp: new Date().toISOString()
    }),
    true
  );
});

test('RealtimeChannelErrorTracker: tolerates 1st & 2nd transient CHANNEL_ERROR/TIMED_OUT blips, resets on SUBSCRIBED, suppresses during offline/hidden/wake-grace, and emits REALTIME_PERSISTENT_CHANNEL_ERROR on >=3 active failures', () => {
  const tracker = createRealtimeChannelErrorTracker(3);
  const tenantId = '8b1e427b-2321-4ea7-9d7e-90f7d5cbad21';

  // Simulate simultaneous 13ms wake burst across all 3 channels (1st blip) -> 0 warnings emitted
  for (const [key, label, topic] of [
    [`inbox:${tenantId}`, 'Realtime Inbox Broadcast', `tenant:${tenantId}:inbox`],
    [`main:${tenantId}`, 'Realtime Main Channel', `realtime_chat_${tenantId}`],
    [`labels:${tenantId}`, 'Realtime Labels Channel', `realtime_labels_${tenantId}`]
  ]) {
    const firstBlip = tracker.recordFailure({
      channelKey: key,
      channelLabel: label,
      topicName: topic,
      status: 'CHANNEL_ERROR',
      tenantId,
      isOnline: true,
      visibilityState: 'visible',
      isInWakeGrace: false
    });
    assert.equal(firstBlip.consecutiveErrors, 1);
    assert.equal(firstBlip.shouldEmit, false);
  }

  // 2nd transient blip on main channel -> still silent (console.debug only)
  const secondMain = tracker.recordFailure({
    channelKey: `main:${tenantId}`,
    channelLabel: 'Realtime Main Channel',
    topicName: `realtime_chat_${tenantId}`,
    status: 'TIMED_OUT',
    tenantId,
    isOnline: true,
    visibilityState: 'visible',
    isInWakeGrace: false
  });
  assert.equal(secondMain.consecutiveErrors, 2);
  assert.equal(secondMain.shouldEmit, false);

  // Auto-reconnect succeeds (SUBSCRIBED) 4-5s later -> resets consecutiveErrors to 0!
  tracker.recordSubscribed(`main:${tenantId}`);
  assert.equal(tracker.getConsecutiveErrors(`main:${tenantId}`), 0);

  const afterResetBlip = tracker.recordFailure({
    channelKey: `main:${tenantId}`,
    channelLabel: 'Realtime Main Channel',
    topicName: `realtime_chat_${tenantId}`,
    status: 'CHANNEL_ERROR',
    tenantId,
    isOnline: true,
    visibilityState: 'visible',
    isInWakeGrace: false
  });
  assert.equal(afterResetBlip.consecutiveErrors, 1);
  assert.equal(afterResetBlip.shouldEmit, false);

  // Now simulate 2nd & 3rd consecutive failures while inside wake/network grace, hidden, or offline -> suppressed!
  tracker.recordFailure({
    channelKey: `main:${tenantId}`,
    channelLabel: 'Realtime Main Channel',
    topicName: `realtime_chat_${tenantId}`,
    status: 'CHANNEL_ERROR',
    tenantId,
    isOnline: true,
    visibilityState: 'visible',
    isInWakeGrace: false
  }); // count = 2

  const thirdInWakeGrace = tracker.recordFailure({
    channelKey: `main:${tenantId}`,
    channelLabel: 'Realtime Main Channel',
    topicName: `realtime_chat_${tenantId}`,
    status: 'CHANNEL_ERROR',
    tenantId,
    isOnline: true,
    visibilityState: 'visible',
    isInWakeGrace: true
  });
  assert.equal(thirdInWakeGrace.consecutiveErrors, 3);
  assert.equal(thirdInWakeGrace.shouldEmit, false, 'Must NOT emit during wake/network transition grace');

  const fourthWhileHidden = tracker.recordFailure({
    channelKey: `main:${tenantId}`,
    channelLabel: 'Realtime Main Channel',
    topicName: `realtime_chat_${tenantId}`,
    status: 'CHANNEL_ERROR',
    tenantId,
    isOnline: true,
    visibilityState: 'hidden',
    isInWakeGrace: false
  });
  assert.equal(fourthWhileHidden.shouldEmit, false, 'Must NOT emit while tab is hidden');

  const whileOffline = tracker.recordFailure({
    channelKey: `main:${tenantId}`,
    channelLabel: 'Realtime Main Channel',
    topicName: `realtime_chat_${tenantId}`,
    status: 'CHANNEL_ERROR',
    tenantId,
    isOnline: false,
    visibilityState: 'visible',
    isInWakeGrace: false
  });
  assert.equal(whileOffline.shouldEmit, false, 'Must NOT emit while navigator.onLine is false');

  // Genuine persistent failure (>=3) while online, tab visible, and outside wake grace -> MUST emit REALTIME_PERSISTENT_CHANNEL_ERROR!
  const persistentActive = tracker.recordFailure({
    channelKey: `main:${tenantId}`,
    channelLabel: 'Realtime Main Channel',
    topicName: `realtime_chat_${tenantId}`,
    status: 'CHANNEL_ERROR',
    tenantId,
    isOnline: true,
    visibilityState: 'visible',
    isInWakeGrace: false
  });
  assert.equal(persistentActive.shouldEmit, true);
  assert.equal(persistentActive.telemetryEvent.level, 'warn');
  assert.equal(persistentActive.telemetryEvent.code, 'REALTIME_PERSISTENT_CHANNEL_ERROR');
  assert.equal(persistentActive.telemetryEvent.subsystem, 'REALTIME');
  assert.equal(
    shouldSuppressTelemetryNoise({
      message: persistentActive.telemetryEvent.message,
      code: persistentActive.telemetryEvent.code,
      level: 'warn',
      subsystem: 'REALTIME'
    }),
    false,
    'REALTIME_PERSISTENT_CHANNEL_ERROR must NEVER be suppressed by noisePolicy'
  );
});

test('Supabase retry scope + WakeAndNetworkTransitionTracker: suppresses intermediate 8002ms scheduled_messages abort & laptop sleep clock-jump aborts while alerting on genuine active-session HTTP_TIMEOUT', async () => {
  let clock = 50_000;
  const wakeTracker = createWakeAndNetworkTransitionTracker({
    now: () => clock,
    heartbeatIntervalMs: 2000,
    clockJumpThresholdMs: 5000,
    graceWindowMs: 10000
  });
  wakeTracker.start({}, {});
  try {
    const captured = [];
    const scheduledUrl =
      'https://yzbxsxabzncdzuxvlppt.supabase.co/rest/v1/scheduled_messages?select=id%2Cstatus&tenant_id=eq.8b1e427b&status=eq.pending&scheduled_at=lte.2026-12-21T12%3A16%3A19.000Z';

    let attemptCounter = 0;
    const baseFetch = async (input) => {
      const url = typeof input === 'string' ? input : input.url;
      if (url === scheduledUrl) {
        attemptCounter++;
        if (attemptCounter === 1) {
          // Normal 2s ticks during active 8002ms intermediate attempt 1
          clock += 2000;
          wakeTracker.tick(clock);
          clock += 2000;
          wakeTracker.tick(clock);
          clock += 2000;
          wakeTracker.tick(clock);
          clock += 2002;
          wakeTracker.tick(clock);
          throw new DOMException('signal is aborted without reason', 'AbortError');
        }
        if (attemptCounter === 2) {
          clock += 120;
          return new Response(JSON.stringify([]), {
            status: 200,
            headers: { 'content-type': 'application/json' }
          });
        }
      }

      if (url.includes('/sleep-inflight-get')) {
        // Laptop goes to sleep for 4 minutes WITHOUT 2s heartbeat firing!
        clock += 240_000;
        throw new DOMException('signal is aborted without reason', 'AbortError');
      }

      if (url.includes('/genuine-final-timeout')) {
        // Active session: 2s heartbeat ticks normally every 2000ms (NO clock jump!)
        for (let i = 0; i < 4; i++) {
          clock += 2000;
          wakeTracker.tick(clock);
        }
        clock += 2;
        throw new DOMException('signal is aborted without reason', 'AbortError');
      }

      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    };

    const instrumented = createInstrumentedFetch(baseFetch, (ev) => captured.push(ev), {
      now: () => clock,
      wakeTracker
    });

    // 1. Intermediate attempt 1 inside enterSupabaseRetryScope aborts at 8002ms, attempt 2 succeeds -> 0 alerts!
    enterSupabaseRetryScope('GET', scheduledUrl);
    try {
      await assert.rejects(() => instrumented(scheduledUrl, { method: 'GET' }), /aborted/i);
    } finally {
      exitSupabaseRetryScope('GET', scheduledUrl);
    }
    assert.equal(
      captured.length,
      0,
      'Intermediate 8002ms timeout inside active Supabase retry scope must NOT emit premature HTTP_TIMEOUT'
    );

    const retryRes = await instrumented(scheduledUrl, { method: 'GET' });
    assert.equal(retryRes.status, 200);
    assert.equal(captured.length, 0);

    // 2. Pre-sleep in-flight GET aborts upon laptop wake-up (240s wall-clock jump > 5000ms) -> 0 alerts!
    // Notice baseFetch throws BEFORE any manual wakeTracker.tick(), testing synchronous clock-jump detection!
    await assert.rejects(
      () =>
        instrumented('https://yzbxsxabzncdzuxvlppt.supabase.co/rest/v1/sleep-inflight-get', {
          method: 'GET'
        }),
      /aborted/i
    );
    assert.equal(
      captured.length,
      0,
      'Pre-sleep in-flight GET aborting on laptop wake-up clock jump must NOT fire false HIGH HTTP_TIMEOUT'
    );
    assert.equal(wakeTracker.isInGraceWindow(clock), true);
    for (const offset of [2000, 4000, 6000, 8000]) {
      wakeTracker.tick(clock + offset);
    }
    assert.equal(wakeTracker.isInGraceWindow(clock + 9999), true);
    wakeTracker.tick(clock + 10000);
    assert.equal(wakeTracker.isInGraceWindow(clock + 10001), false);

    // Advance past 10s wake grace window with normal 2s ticks
    clock += 12000;
    wakeTracker.tick(clock);

    // 3. visibilitychange -> visible / online grants 10s grace window
    wakeTracker.recordTransition('visibility_visible', clock);
    wakeTracker.tick(clock + 2000);
    wakeTracker.tick(clock + 4000);
    assert.equal(wakeTracker.isInGraceWindow(clock + 5000), true);
    wakeTracker.tick(clock + 6000);
    wakeTracker.tick(clock + 8000);
    wakeTracker.tick(clock + 10000);
    assert.equal(wakeTracker.isInGraceWindow(clock + 10001), false);

    // Advance past grace window with normal 2s ticks for active-session test
    for (let step = 1; step <= 6; step++) {
      clock += 2000;
      wakeTracker.tick(clock);
    }

    // 4. Genuine active-session final GET timeout (outside retry scope & outside wake grace) MUST still alert!
    await assert.rejects(
      () =>
        instrumented('https://yzbxsxabzncdzuxvlppt.supabase.co/rest/v1/genuine-final-timeout', {
          method: 'GET'
        }),
      /aborted/i
    );
    assert.equal(captured.length, 1, 'Genuine active-session final HTTP_TIMEOUT must STILL alert');
    assert.equal(captured[0].code, 'HTTP_TIMEOUT');
    assert.equal(captured[0].severity, 'high');
    assert.equal(captured[0].requiresAction, true);
  } finally {
    wakeTracker.stop();
  }
});

test('ProfilePictureNegativeCache: caches null/empty profilePictureUrl results per instanceId:jid for 30 minutes and poller guards visibility/online', () => {
  assert.equal(DEFAULT_PROFILE_PICTURE_NEGATIVE_TTL_MS, 30 * 60 * 1000);

  let nowMs = 1_000_000;
  const cache = createProfilePictureNegativeCache({
    now: () => nowMs
  });
  const instA = '9ab9d8fa-d8d8-4d2f-9ad6-a56a21f311b8';
  const instB = 'cc4efe36-f391-4b3d-a24c-ddcd8a293cf6';
  const jidNoPhoto = '5511988887777@s.whatsapp.net';

  assert.equal(cache.isCachedEmpty(instA, jidNoPhoto), false);
  cache.markEmpty(instA, jidNoPhoto);

  // 8 repeat lookups across 9 minutes hit in-memory negative cache without re-querying /invoke
  for (let minute = 1; minute <= 9; minute++) {
    nowMs = 1_000_000 + minute * 60 * 1000;
    assert.equal(cache.isCachedEmpty(instA, jidNoPhoto), true);
    assert.equal(cache.isCachedEmpty(instA, '  5511988887777@S.WHATSAPP.NET '), true);
  }

  // Different instance is isolated
  assert.equal(cache.isCachedEmpty(instB, jidNoPhoto), false);

  // Still cached at 29m59s, expires cleanly at 30m00s
  nowMs = 1_000_000 + 30 * 60 * 1000 - 1;
  assert.equal(cache.isCachedEmpty(instA, jidNoPhoto), true);
  nowMs = 1_000_000 + 30 * 60 * 1000;
  assert.equal(cache.isCachedEmpty(instA, jidNoPhoto), false);

  // Structural checks on useScheduleMonitor.ts and chatStore.ts
  const scheduleMonitorSrc = fs.readFileSync(
    path.join(repoRoot, 'src/hooks/useScheduleMonitor.ts'),
    'utf8'
  );
  assert.ok(
    scheduleMonitorSrc.includes("document.visibilityState === 'hidden'") &&
      scheduleMonitorSrc.includes('navigator.onLine === false') &&
      scheduleMonitorSrc.includes('isPollingRef') &&
      scheduleMonitorSrc.includes('SCHEDULED_MESSAGES_POLL_SELECT') &&
      !scheduleMonitorSrc.includes(".select('*')"),
    'useScheduleMonitor.ts must skip hidden/offline polls, guard overlapping polls with isPollingRef, and select explicit columns'
  );

  const chatStoreSrc = fs.readFileSync(path.join(repoRoot, 'src/store/chatStore.ts'), 'utf8');
  assert.ok(
    chatStoreSrc.includes('globalProfilePictureNegativeCache.isCachedEmpty') &&
      chatStoreSrc.includes('globalProfilePictureNegativeCache.markEmpty') &&
      chatStoreSrc.includes('globalRealtimeChannelErrorTracker.recordFailure') &&
      chatStoreSrc.includes('globalRealtimeChannelErrorTracker.recordSubscribed'),
    'chatStore.ts must wire globalProfilePictureNegativeCache and globalRealtimeChannelErrorTracker'
  );
});

test('noisePolicy: suppresses legacy persisted profilePictureUrl privacy rows and single-blip auto-healing Realtime notices without hiding real WABIZ or persistent Realtime errors', () => {
  const legacyPersistedNoise = [
    {
      message:
        '[API Gateway / Invoke] Erro no método socket "profilePictureUrl" para instância 9ab9d8fa-d8d8-4d2f-9ad6-a56a21f311b8: not-authorized',
      code: 'WABIZ_XMPP_FORBIDDEN',
      level: 'error',
      subsystem: 'BAILEYS_XMPP'
    },
    {
      message:
        '[WABIZ_XMPP_FORBIDDEN] POST /api/v1/instances/9ab9d8fa/invoke: Erro no método socket "profilePictureUrl" para instância 9ab9d8fa: item-not-found',
      code: 'WABIZ_XMPP_FORBIDDEN',
      level: 'error',
      subsystem: 'BAILEYS_XMPP'
    },
    {
      message: 'Erro no método socket "profilePictureUrl": forbidden',
      level: 'error',
      subsystem: 'BAILEYS_XMPP'
    },
    {
      message:
        '[Realtime Labels Channel] Canal isolado tenant_labels retornou CHANNEL_ERROR (notas CRM, agendamentos e mensagens permanecem 100% ativos).',
      code: 'REALTIME_LABELS_CHANNEL_ERROR',
      level: 'warn',
      subsystem: 'REALTIME'
    },
    {
      message:
        '[Realtime Inbox Broadcast] Canal tenant:8b1e427b:inbox retornou CHANNEL_ERROR. Reconectando em 4s...',
      code: 'REALTIME_INBOX_CHANNEL_ERROR',
      level: 'warn',
      subsystem: 'REALTIME'
    },
    {
      message:
        '[Realtime Main Channel] Canal realtime_chat_8b1e427b em estado CHANNEL_ERROR. Auto-reparo iniciado em 5s...',
      code: 'REALTIME_MAIN_CHANNEL_ERROR',
      level: 'warn',
      subsystem: 'REALTIME'
    }
  ];

  for (const row of legacyPersistedNoise) {
    assert.equal(
      shouldSuppressTelemetryNoise(row),
      true,
      `Expected legacy noise row to be suppressed: "${row.message}"`
    );
    assert.equal(
      isActiveBeaconErrorLog({
        type: row.level,
        code: row.code,
        subsystem: row.subsystem,
        message: row.message,
        timestamp: new Date().toISOString()
      }),
      false,
      `Expected legacy noise row NOT to light up red beacon: "${row.message}"`
    );
  }

  // Must NEVER suppress non-profilePictureUrl WABIZ_XMPP_FORBIDDEN, WABIZ_FORBIDDEN_NON_BUSINESS,
  // REALTIME_PERSISTENT_CHANNEL_ERROR, or bare CHANNEL_ERROR without auto-repair suffix!
  const realErrorsMustRemainVisible = [
    {
      message:
        '[API Gateway / Invoke] Erro no método socket "updateBusinessProfile" para instância 9ab9d8fa: forbidden',
      code: 'WABIZ_XMPP_FORBIDDEN',
      level: 'error',
      subsystem: 'BAILEYS_XMPP'
    },
    {
      message: '[WABIZ_FORBIDDEN_NON_BUSINESS] updateBusinessProfile failed: forbidden',
      code: 'WABIZ_FORBIDDEN_NON_BUSINESS',
      level: 'error',
      subsystem: 'BAILEYS_XMPP'
    },
    {
      message:
        '[Realtime Main Channel] Canal realtime_chat_8b1e427b acumulou 3 falhas consecutivas (CHANNEL_ERROR). Auto-reparo em execução...',
      code: 'REALTIME_PERSISTENT_CHANNEL_ERROR',
      level: 'warn',
      subsystem: 'REALTIME'
    },
    {
      message: 'Canal realtime_labels retornou CHANNEL_ERROR',
      code: 'REALTIME_LABELS_CHANNEL_ERROR',
      level: 'warn',
      subsystem: 'REALTIME'
    }
  ];

  for (const realRow of realErrorsMustRemainVisible) {
    assert.equal(
      shouldSuppressTelemetryNoise(realRow),
      false,
      `Expected genuine error/warning NOT to be suppressed: "${realRow.message}"`
    );
  }
});
