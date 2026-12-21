import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';

import {
  SUBSYSTEMS,
  shouldSuppressLogNoise,
  inferSubsystem
} from '../src/telemetry/noisePolicy.js';
import StructuredLogger from '../src/telemetry/StructuredLogger.js';
import {
  errorBuffer,
  formatDbSystemLogRow,
  createSystemLoggerRouter,
  resetSystemLoggerForTests
} from '../src/system-logger.js';
import {
  detectInstanceWaPlatform,
  handleGetBusinessProfileInvoke,
  handleUpdateBusinessProfileInvoke,
  handleWabizCatalogInvoke,
  handleBaileysSocketMethodInvoke
} from '../src/api-gateway/business-profile-helper.js';
import {
  createCashErpRouter,
  MAX_UPLOAD_FILES,
  MAX_FILE_SIZE_BYTES
} from '../src/api-gateway/cash-erp-routes.js';
import {
  PDV_API_CONFIG_RULE_PATTERN
} from '../../src/utils/cashPdvApiHelper.mjs';
import {
  createCompanyAndCardapioRouter
} from '../src/api-gateway/company-and-cardapio-routes.js';
import {
  XPOINT_MASTER_TENANT_ID,
  createRequireTenantMiddleware
} from '../src/api-gateway/auth-guard.js';
import {
  executeCrmCopilotInteraction,
  createCrmCopilotRouter
} from '../src/api-gateway/crm-copilot.js';
import {
  resolveConversationAutomatically
} from '../src/automation-worker/ticket-auto-resolve-manager.js';
import {
  evaluateGroupScheduledWindow,
  evaluateGastrofoodGroupAvailability,
  resolveGastrofoodNuvemBaseUrl,
  fetchTenantGastrofoodGroupAvailability
} from '../src/automation-worker/gastrofood-group-schedule.js';
import {
  buildWhatsAppMessage
} from '../src/session-manager/message-builder.js';
import {
  classifyGastrofoodPixError
} from '../src/automation-worker/pix-payment-helper.js';
import instancesRouter from '../src/api-gateway/instances.js';
import sessionManager from '../src/session-manager/index.js';
import { supabase as sharedSupabase } from '../src/supabase.js';

async function startTestApp(t, app) {
  const server = http.createServer(app);
  server.keepAliveTimeout = 1;
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  return `http://127.0.0.1:${server.address().port}`;
}

function createMockSupabase(initial = {}) {
  const state = {
    companies: [...(initial.companies || [])],
    tenants: [...(initial.tenants || [])],
    tenant_users: [...(initial.tenant_users || [])],
    agents: [...(initial.agents || [])],
    whatsapp_instances: [...(initial.whatsapp_instances || [])],
    wa_auth_credentials: [...(initial.wa_auth_credentials || [])],
    contacts: [...(initial.contacts || [])],
    conversations: [...(initial.conversations || [])],
    messages: [...(initial.messages || [])],
    contact_notes: [...(initial.contact_notes || [])],
    chat_tickets: [...(initial.chat_tickets || [])],
    system_logs: [...(initial.system_logs || [])],
    plans: [...(initial.plans || [])],
    economic_groups: [...(initial.economic_groups || [])],
    cardapio_passos: [...(initial.cardapio_passos || [])],
    cardapio_opcoes: [...(initial.cardapio_opcoes || [])]
  };
  const jwtUsers = new Map(Object.entries(initial.jwtUsers || {}));
  const queriedColumnsByTable = new Map();
  let seq = 1;

  function matchesFilters(row, filters) {
    return filters.every((fn) => fn(row));
  }

  return {
    state,
    queriedColumnsByTable,
    auth: {
      async getUser(token) {
        const user = jwtUsers.get(token);
        if (!user) return { data: { user: null }, error: { message: 'Invalid JWT' } };
        return { data: { user }, error: null };
      }
    },
    from(table) {
      if (!state[table]) state[table] = [];
      const ctx = {
        op: 'select',
        cols: '*',
        payload: null,
        filters: [],
        orderBy: null,
        limitCount: null
      };

      const run = () => {
        const rows = state[table];

        if (table === 'messages' && ctx.op === 'select' && ctx.cols.includes('media_type')) {
          return {
            data: null,
            error: { code: '42703', message: 'column messages.media_type does not exist' }
          };
        }

        if (ctx.op === 'insert') {
          const inputList = Array.isArray(ctx.payload) ? ctx.payload : [ctx.payload];
          const created = inputList.map((item) => {
            const row = {
              id: item?.id || `${table}-${seq++}`,
              created_at: item?.created_at || new Date().toISOString(),
              ...item
            };
            rows.push(row);
            return row;
          });
          return { data: Array.isArray(ctx.payload) ? created : created, error: null };
        }

        if (ctx.op === 'upsert') {
          const inputList = Array.isArray(ctx.payload) ? ctx.payload : [ctx.payload];
          const upserted = [];
          for (const item of inputList) {
            const existing = rows.find((r) => r.id && item?.id && r.id === item.id);
            if (existing) {
              if (!ctx.ignoreDuplicates) Object.assign(existing, item);
              upserted.push(existing);
            } else {
              const row = {
                id: item?.id || `${table}-${seq++}`,
                created_at: item?.created_at || new Date().toISOString(),
                ...item
              };
              rows.push(row);
              upserted.push(row);
            }
          }
          return { data: upserted, error: null };
        }

        if (ctx.op === 'update') {
          const matched = rows.filter((r) => matchesFilters(r, ctx.filters));
          for (const row of matched) {
            Object.assign(row, ctx.payload);
          }
          return { data: matched, error: null };
        }

        if (ctx.op === 'delete') {
          const matched = new Set(rows.filter((r) => matchesFilters(r, ctx.filters)));
          state[table] = rows.filter((r) => !matched.has(r));
          return { data: [], error: null };
        }

        let out = rows.filter((r) => matchesFilters(r, ctx.filters));
        if (ctx.orderBy) {
          const { col, ascending } = ctx.orderBy;
          out = [...out].sort((a, b) => {
            const va = a?.[col] ?? '';
            const vb = b?.[col] ?? '';
            if (va < vb) return ascending ? -1 : 1;
            if (va > vb) return ascending ? 1 : -1;
            return 0;
          });
        }
        if (typeof ctx.limitCount === 'number') {
          out = out.slice(0, ctx.limitCount);
        }
        return { data: out, error: null };
      };

      const builder = {
        select(cols = '*') {
          if (ctx.op !== 'insert' && ctx.op !== 'update' && ctx.op !== 'upsert') {
            ctx.op = 'select';
          }
          ctx.cols = String(cols);
          const list = queriedColumnsByTable.get(table) || [];
          list.push(ctx.cols);
          queriedColumnsByTable.set(table, list);
          return builder;
        },
        insert(payload) {
          ctx.op = 'insert';
          ctx.payload = payload;
          return builder;
        },
        upsert(payload, opts = {}) {
          ctx.op = 'upsert';
          ctx.payload = payload;
          ctx.ignoreDuplicates = Boolean(opts.ignoreDuplicates);
          return builder;
        },
        update(payload) {
          ctx.op = 'update';
          ctx.payload = payload;
          return builder;
        },
        delete() {
          ctx.op = 'delete';
          return builder;
        },
        eq(col, val) {
          ctx.filters.push((r) => r?.[col] === val);
          return builder;
        },
        neq(col, val) {
          ctx.filters.push((r) => r?.[col] !== val);
          return builder;
        },
        in(col, vals) {
          ctx.filters.push((r) => Array.isArray(vals) && vals.includes(r?.[col]));
          return builder;
        },
        is(col, val) {
          ctx.filters.push((r) => (r?.[col] ?? null) === val);
          return builder;
        },
        or(expr) {
          const parts = String(expr).split(',').map((s) => s.trim());
          ctx.filters.push((r) =>
            parts.some((p) => {
              if (p.endsWith('.is.null')) {
                const col = p.slice(0, -8);
                return r?.[col] === null || r?.[col] === undefined;
              }
              const idx = p.indexOf('.eq.');
              if (idx > 0) {
                const col = p.slice(0, idx);
                const val = p.slice(idx + 4);
                if (col.includes('->>')) {
                  const [jsonCol, jsonKey] = col.split('->>');
                  return String(r?.[jsonCol]?.[jsonKey] ?? '') === val;
                }
                return String(r?.[col] ?? '') === val;
              }
              return false;
            })
          );
          return builder;
        },
        order(col, { ascending = true } = {}) {
          ctx.orderBy = { col, ascending };
          return builder;
        },
        limit(n) {
          ctx.limitCount = n;
          return builder;
        },
        async maybeSingle() {
          const res = run();
          if (res.error) return res;
          const row = Array.isArray(res.data) ? res.data[0] || null : res.data || null;
          return { data: row, error: null };
        },
        async single() {
          const res = run();
          if (res.error) return res;
          const row = Array.isArray(res.data) ? res.data[0] || null : res.data || null;
          if (!row) return { data: null, error: { message: 'Row not found' } };
          return { data: row, error: null };
        },
        then(onFulfilled, onRejected) {
          return Promise.resolve(run()).then(onFulfilled, onRejected);
        }
      };

      return builder;
    }
  };
}

test('1. noisePolicy.js NEVER suppresses bare 479/475, TypeError, GastroFood, Outbox, PostgREST schema cache, or WABIZ_FORBIDDEN_NON_BUSINESS, while filtering genuine ACK 475/479 & Signal dumps', () => {
  const mustNeverSuppress = [
    { level: 'error', message: '479' },
    { level: 'error', message: 'Request timed out after 479ms on +5511947958860' },
    { level: 'error', message: 'Order #475 payment failed' },
    { level: 'error', message: 'TypeError: promise.catch is not a function' },
    { level: 'error', message: '[Gastrofood] FinalizeOrder HTTP 500 internal error' },
    { level: 'error', message: 'Failed to insert into wa_outgoing_messages: 23503 FK error' },
    { level: 'warn', message: '[QueueProcessor] Expiradas 3 mensagens por TTL na fila' },
    { level: 'error', message: 'Fast-Path send failed on instance Ronaldo-Web' },
    { level: 'error', message: "PGRST204: Could not find the 'media_type' column in the schema cache" },
    { level: 'error', message: 'Could not query the database for the schema cache' },
    { level: 'error', message: 'Tenant not found in database' },
    { level: 'error', message: "ENOENT: no such file or directory, open '/tmp/upload-123.ogg'" },
    { level: 'warn', message: '[RealtimePublisher/Supabase] Falha ao publicar evento no canal' },
    {
      level: 'error',
      code: 'WABIZ_FORBIDDEN_NON_BUSINESS',
      subsystem: SUBSYSTEMS.BAILEYS_XMPP,
      message: 'forbidden'
    }
  ];

  for (const sample of mustNeverSuppress) {
    assert.equal(
      shouldSuppressLogNoise(sample),
      false,
      `Expected NOT suppressed for actionable log: ${sample.message}`
    );
  }

  const genuineHarmlessChatter = [
    { level: 'warn', message: '[PROD][PROD-C] received error in ack {"tag":"ack","attrs":{"error":"479"}}' },
    { level: 'warn', message: 'error in ack from server: code 475' },
    { level: 'log', message: 'Closing session: SessionEntry {"_chains":{},"currentRatchet":{},"pendingPreKey":{}}' },
    { level: 'warn', message: 'Closing open session in favor of incoming prekey bundle' },
    { level: 'warn', message: 'Session error: Error: Bad MAC' },
    { level: 'warn', message: 'keep alive called when WS not open' },
    { level: 'warn', message: '[API Gateway] [ClientFault] [INSTANCE_DISCONNECTED] Instância offline' }
  ];

  for (const noise of genuineHarmlessChatter) {
    assert.equal(
      shouldSuppressLogNoise(noise),
      true,
      `Expected suppressed for harmless protocol chatter: ${noise.message}`
    );
  }

  assert.equal(inferSubsystem('Gastrofood FinalizeOrder failed'), SUBSYSTEMS.GASTROFOOD);
  assert.equal(inferSubsystem('PixCardapioService/IniciarTransacao 500'), SUBSYSTEMS.PIX);
  assert.equal(inferSubsystem('wa_outgoing_messages insert error'), SUBSYSTEMS.OUTBOX_QUEUE);
});

test('2. updateBusinessProfile & getBusinessProfile on Personal (android/iphone) vs Business (smba/smbi) save locally, isolate cover photo, log WABIZ_FORBIDDEN_NON_BUSINESS, and return actionable Portuguese error', async () => {
  resetSystemLoggerForTests();

  const tenantBp = '9057ca36-0b29-4fe5-89fb-be5e13387030';
  const instIphone = 'bbf0e8d4-d9e5-4eb9-934a-dd76f09e29aa';
  const instSmba = 'cc4efe36-f391-4b3d-a24c-ddcd8a293cf6';

  const db = createMockSupabase({
    whatsapp_instances: [
      { id: instIphone, tenant_id: tenantBp, settings: { chat_enabled: true } },
      { id: instSmba, tenant_id: XPOINT_MASTER_TENANT_ID, settings: { chat_enabled: true } }
    ],
    wa_auth_credentials: [
      { instance_id: instIphone, creds_data: { platform: 'iphone', me: { id: '5511943216659:1@s.whatsapp.net' } } },
      { instance_id: instSmba, creds_data: { platform: 'smba', me: { id: '5511947758860:1@s.whatsapp.net' } } }
    ]
  });

  // A) Personal account (`iphone`) throws XMPP 403 `forbidden` on `updateBussinesProfile`
  const personalSock = {
    user: { id: '5511943216659:1@s.whatsapp.net' },
    async getBusinessProfile() {
      return null;
    },
    async updateBussinesProfile() {
      const err = new Error('forbidden');
      err.data = 403;
      throw err;
    },
    async updateCoverPhoto() {
      const err = new Error('forbidden');
      err.data = 403;
      throw err;
    }
  };

  const personalUpdate = await handleUpdateBusinessProfileInvoke({
    instanceId: instIphone,
    tenantId: tenantBp,
    sock: personalSock,
    macroArg: {
      description: 'Hambúrgueres artesanais grelhados no fogo',
      address: 'Av. Taboão, 1200 - Taboão da Serra',
      email: 'contato@burguerplus.com.br',
      websites: ['https://burguerplus.gastrofood.com.br'],
      coverPhotoUrl: 'https://cdn.example.com/capa-bp.jpg'
    },
    supabaseClient: db
  });

  assert.equal(personalUpdate.ok, false);
  assert.equal(personalUpdate.savedLocally, true);
  assert.equal(personalUpdate.code, 'WABIZ_FORBIDDEN_NON_BUSINESS');
  assert.equal(personalUpdate.subsystem, 'BAILEYS_XMPP');
  assert.equal(personalUpdate.waPlatform, 'iphone');
  assert.equal(personalUpdate.isBusinessAccount, false);
  assert.match(personalUpdate.error, /WhatsApp Pessoal \(Messenger\)/);

  // Verify local persistence in `whatsapp_instances.settings.business_profile` without clobbering `chat_enabled`
  const savedInstRow = db.state.whatsapp_instances.find((i) => i.id === instIphone);
  assert.equal(savedInstRow.settings.chat_enabled, true);
  assert.equal(
    savedInstRow.settings.business_profile.description,
    'Hambúrgueres artesanais grelhados no fogo'
  );
  assert.equal(
    savedInstRow.settings.business_profile.website,
    'https://burguerplus.gastrofood.com.br'
  );
  assert.equal(
    savedInstRow.settings.business_profile.coverUrl,
    'https://cdn.example.com/capa-bp.jpg'
  );

  // Verify `getBusinessProfile` hydrates `savedProfile` and reports `isBusinessAccount: false`
  const personalGet = await handleGetBusinessProfileInvoke({
    instanceId: instIphone,
    tenantId: tenantBp,
    sock: personalSock,
    supabaseClient: db
  });
  assert.equal(personalGet.ok, true);
  assert.equal(personalGet.result, null);
  assert.equal(personalGet.waPlatform, 'iphone');
  assert.equal(personalGet.isBusinessAccount, false);
  assert.equal(
    personalGet.savedProfile.address,
    'Av. Taboão, 1200 - Taboão da Serra'
  );

  // Verify `StructuredLogger` pushed `WABIZ_FORBIDDEN_NON_BUSINESS` into `errorBuffer`
  const loggedEntry = errorBuffer.find((e) => e.code === 'WABIZ_FORBIDDEN_NON_BUSINESS');
  assert.ok(loggedEntry, 'WABIZ_FORBIDDEN_NON_BUSINESS must be present in errorBuffer');
  assert.equal(loggedEntry.subsystem, 'BAILEYS_XMPP');
  assert.equal(loggedEntry.tenantId, tenantBp);
  assert.equal(loggedEntry.instanceId, instIphone);
  assert.equal(loggedEntry.details.waPlatform, 'iphone');

  // B) Business account (`smba`) succeeds on text profile, but companion-device cover photo throws `forbidden`
  let textProfileSavedOnMeta = false;
  const businessCompanionSock = {
    user: { id: '5511947758860:1@s.whatsapp.net' },
    async updateBussinesProfile() {
      textProfileSavedOnMeta = true;
      return { ok: true };
    },
    async updateCoverPhoto() {
      const err = new Error('forbidden');
      err.data = 403;
      throw err;
    }
  };

  const bizUpdate = await handleUpdateBusinessProfileInvoke({
    instanceId: instSmba,
    tenantId: XPOINT_MASTER_TENANT_ID,
    sock: businessCompanionSock,
    macroArg: {
      description: 'Automação Comercial & Food Service',
      address: 'São Paulo - SP',
      email: 'comercial@xpointsolucoes.com.br',
      websites: ['https://xpointsolucoes.com.br'],
      coverPhotoUrl: 'https://cdn.example.com/capa-xp.jpg'
    },
    supabaseClient: db
  });

  assert.equal(textProfileSavedOnMeta, true, 'Text profile mutation must execute and not roll back');
  assert.equal(bizUpdate.ok, false);
  assert.equal(bizUpdate.savedLocally, true);
  assert.equal(bizUpdate.waPlatform, 'smba');
  assert.equal(bizUpdate.isBusinessAccount, true);
  assert.equal(bizUpdate.profileUpdatedOnMeta, true);
  assert.equal(bizUpdate.coverUpdatedOnMeta, false);
  assert.match(bizUpdate.error, /aparelho conectado/);
});

test('3. StructuredLogger 15s deduplication + GET /api/v1/system/logs/recent auth & service-role merge', async (t) => {
  resetSystemLoggerForTests();

  const tenantA = '9057ca36-0b29-4fe5-89fb-be5e13387030';
  const tenantB = '11111111-2222-4333-8444-555555555555';

  const db = createMockSupabase({
    companies: [
      { id: tenantA, name: 'Burguer Plus', email: 'bp@cliente.com', global_api_key: 'key-bp-123' },
      { id: tenantB, name: 'Outra Loja', email: 'outra@cliente.com', global_api_key: 'key-other-456' }
    ],
    jwtUsers: {
      'jwt-ronaldo': { id: 'u-ronaldo', email: 'ronaldo.xpointsolucoes@gmail.com' }
    },
    system_logs: [
      {
        id: 'db-log-1',
        type: 'Backend Error',
        level: 'error',
        message: '[PROD][PROD-C] Falha histórica persistida no banco para Burguer Plus',
        tenant_id: tenantA,
        company_id: tenantA,
        payload: { subsystem: 'GASTROFOOD', code: 'GASTROFOOD_TIMEOUT', count: 1 },
        created_at: new Date(Date.now() - 60000).toISOString()
      },
      {
        id: 'db-log-other',
        type: 'Backend Error',
        level: 'error',
        message: '[PROD][PROD-C] Erro privado de outro tenant',
        tenant_id: tenantB,
        company_id: tenantB,
        payload: { subsystem: 'PIX', code: 'PIX_OTHER' },
        created_at: new Date(Date.now() - 50000).toISOString()
      }
    ]
  });

  // Trigger two identical PIX errors within 15s -> must deduplicate with count = 2
  classifyGastrofoodPixError(502, '{"message":"Gateway timeout on IniciarTransacao"}', { tenantId: tenantA });
  classifyGastrofoodPixError(502, '{"message":"Gateway timeout on IniciarTransacao"}', { tenantId: tenantA });

  const pixEntries = errorBuffer.filter((e) => e.code === 'GASTROFOOD_PIX_TRANSACTION_FAILED');
  assert.equal(pixEntries.length, 1);
  assert.equal(pixEntries[0].count, 2);
  assert.equal(pixEntries[0].subsystem, SUBSYSTEMS.PIX);

  const app = express();
  app.use('/api/v1/system/logs', createSystemLoggerRouter({ supabaseClient: db }));
  const baseUrl = await startTestApp(t, app);

  // Unauthenticated -> 401
  const unauthRes = await fetch(`${baseUrl}/api/v1/system/logs/recent?tenantId=${tenantA}`);
  assert.equal(unauthRes.status, 401);

  // Wrong tenant API key -> 403
  const forbiddenRes = await fetch(`${baseUrl}/api/v1/system/logs/recent?tenantId=${tenantA}`, {
    headers: { 'x-api-key': 'key-other-456' }
  });
  assert.equal(forbiddenRes.status, 403);

  // Valid tenant API key -> 200 with merged in-memory + DB logs strictly scoped to tenantA
  const okRes = await fetch(`${baseUrl}/api/v1/system/logs/recent?tenantId=${tenantA}&limit=50`, {
    headers: { 'x-api-key': 'key-bp-123' }
  });
  assert.equal(okRes.status, 200);
  const body = await okRes.json();
  assert.equal(body.ok, true);
  assert.ok(body.logs.some((l) => l.code === 'GASTROFOOD_PIX_TRANSACTION_FAILED' && l.count === 2));
  assert.ok(body.logs.some((l) => l.id === 'db-log-1'));
  assert.equal(
    body.logs.some((l) => l.id === 'db-log-other'),
    false,
    'Must never leak logs from another tenant'
  );
});

test('4. GET /api/v1/companies/:id redaction, PUT /api/v1/companies/:id/settings atomic merge, /v1/utils/test-cardapio SSRF block, and POST /v1/admin/companies tenants FK sync', async (t) => {
  const tenantId = '9057ca36-0b29-4fe5-89fb-be5e13387030';
  const invalidatedTenants = [];
  const externalFetchCalls = [];

  const db = createMockSupabase({
    companies: [
      {
        id: XPOINT_MASTER_TENANT_ID,
        name: 'X-Point Soluções',
        email: 'ronaldo.xpointsolucoes@gmail.com',
        password: 'super_secret_master_password',
        global_api_key: 'xpoint-master-api-key',
        settings: {}
      },
      {
        id: tenantId,
        name: 'Burguer Plus',
        email: 'contato@burguerplus.com.br',
        password: 'plaintext_client_password_123',
        global_api_key: 'bp-global-key',
        evolution_api_key: 'bp-evo-key',
        settings: {
          ticket_auto_resolve: { enabled: true, idleMinutes: 45 },
          inbox_ai_overrides: { 'inst-1': true },
          nome_ia: 'Luna Antiga'
        }
      }
    ],
    tenant_users: [
      {
        id: 'tu-google-op',
        tenant_id: tenantId,
        user_id: 'legacy-non-auth-uuid',
        email: 'operador@burguerplus.com.br',
        settings: { google_email: 'operador.google@gmail.com' },
        allowed_companies: [tenantId]
      }
    ],
    jwtUsers: {
      'jwt-google-operator': { id: 'auth-uid-999', email: 'operador.google@gmail.com' },
      'jwt-superadmin': { id: 'auth-ronaldo', email: 'ronaldo.xpointsolucoes@gmail.com' },
      'jwt-outsider': { id: 'auth-outsider', email: 'hacker@evil.com' }
    }
  });

  const mockFetch = async (url) => {
    externalFetchCalls.push(url);
    if (String(url).includes('evil-redirect.example.com')) {
      return {
        status: 302,
        headers: new Map([['location', 'http://169.254.169.254/latest/meta-data/']])
      };
    }
    return {
      status: 200,
      headers: new Map([['content-type', 'application/json']]),
      async json() {
        return { grupos: [{ id: 'g1' }], produtos: [{ id: 'p1', name: 'Plus Bacon' }] };
      }
    };
  };

  const app = express();
  app.use(express.json());
  app.use(
    '/api',
    createCompanyAndCardapioRouter({
      supabaseClient: db,
      fetchImpl: mockFetch,
      ticketAutoResolveMgr: {
        invalidateTenantCache: (id) => invalidatedTenants.push(id)
      }
    })
  );

  const baseUrl = await startTestApp(t, app);

  // 4A) GET /api/v1/companies/:id — auth + password redaction
  const getUnauth = await fetch(`${baseUrl}/api/v1/companies/${tenantId}`);
  assert.equal(getUnauth.status, 401);

  const getForbidden = await fetch(`${baseUrl}/api/v1/companies/${tenantId}`, {
    headers: { Authorization: 'Bearer jwt-outsider' }
  });
  assert.equal(getForbidden.status, 403);

  // Authorized via 1-Click Google OAuth operator email in `tenant_users.settings.google_email`
  const getOk = await fetch(`${baseUrl}/api/v1/companies/${tenantId}`, {
    headers: { Authorization: 'Bearer jwt-google-operator' }
  });
  assert.equal(getOk.status, 200);
  const compJson = await getOk.json();
  assert.equal(compJson.id, tenantId);
  assert.equal('password' in compJson, false, 'Raw password MUST be redacted from GET /v1/companies/:id');

  // 4B) PUT /api/v1/companies/:id/settings — atomic shallow merge preserving concurrent keys
  const putRes = await fetch(`${baseUrl}/api/v1/companies/${tenantId}/settings`, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': 'bp-evo-key'
    },
    body: JSON.stringify({
      settings: {
        nome_ia: 'Luna Burguer Plus',
        link_cardapio: 'https://burguerplus.gastrofood.com.br'
      }
    })
  });
  assert.equal(putRes.status, 200);
  const putBody = await putRes.json();
  assert.equal(putBody.ok, true);
  assert.equal(putBody.settings.nome_ia, 'Luna Burguer Plus');
  assert.equal(putBody.settings.link_cardapio, 'https://burguerplus.gastrofood.com.br');
  assert.deepEqual(
    putBody.settings.ticket_auto_resolve,
    { enabled: true, idleMinutes: 45 },
    'Concurrent ticket_auto_resolve settings must never be lost'
  );
  assert.ok(invalidatedTenants.includes(tenantId), 'ticketAutoResolveManager cache must be invalidated');

  // 4C) POST /api/v1/utils/test-cardapio — auth & SSRF guard
  const ssrfUnauth = await fetch(`${baseUrl}/api/v1/utils/test-cardapio`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: 'https://api.gastrofood.com.br/v6/test' })
  });
  assert.equal(ssrfUnauth.status, 401);

  const ssrfTargets = [
    'http://127.0.0.1:9000/debug/healthz',
    'http://localhost:5432/',
    'http://169.254.169.254/latest/meta-data/iam/security-credentials/',
    'http://10.0.0.12:8080/internal',
    'http://192.168.1.1/admin',
    'file:///etc/passwd',
    'https://evil-redirect.example.com/hop'
  ];

  for (const unsafeUrl of ssrfTargets) {
    const ssrfRes = await fetch(`${baseUrl}/api/v1/utils/test-cardapio`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-tenant-id': tenantId,
        'x-api-key': 'bp-global-key'
      },
      body: JSON.stringify({ url: unsafeUrl })
    });
    assert.ok(
      ssrfRes.status === 400 || ssrfRes.status === 403,
      `SSRF target ${unsafeUrl} must be rejected with 400/403, got ${ssrfRes.status}`
    );
  }
  assert.equal(
    externalFetchCalls.some((u) => u.includes('127.0.0.1') || u.includes('169.254.169.254')),
    false,
    'Internal/metadata IPs must NEVER be fetched'
  );

  const safeProxyRes = await fetch(`${baseUrl}/api/v1/utils/test-cardapio`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-tenant-id': tenantId,
      'x-api-key': 'bp-global-key'
    },
    body: JSON.stringify({
      url: 'https://service.xpointsolucoes.com.br:8443/v6/server/nuvem/GetCardapioCompleto'
    })
  });
  assert.equal(safeProxyRes.status, 200);

  // 4D) POST /api/v1/admin/companies — rejects non-admin, authorizes superadmin, mirrors into `tenants`
  const adminUnauth = await fetch(`${baseUrl}/api/v1/admin/companies`);
  assert.equal(adminUnauth.status, 401);

  const adminTenantForbidden = await fetch(`${baseUrl}/api/v1/admin/companies`, {
    headers: { 'x-api-key': 'bp-global-key' }
  });
  assert.equal(adminTenantForbidden.status, 403);

  const newCompId = '33333333-4444-4555-8666-777777777777';
  const createCompRes = await fetch(`${baseUrl}/api/v1/admin/companies`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: 'Bearer jwt-superadmin'
    },
    body: JSON.stringify({
      id: newCompId,
      name: 'Pizzaria Nova Era',
      email: 'contato@novaera.com.br'
    })
  });
  assert.equal(createCompRes.status, 200);
  const mirroredTenant = db.state.tenants.find((row) => row.id === newCompId);
  assert.ok(mirroredTenant, 'Creating a company must mirror { id, name, slug } into public.tenants');
  assert.equal(mirroredTenant.name, 'Pizzaria Nova Era');
  assert.match(mirroredTenant.slug, /^pizzaria-nova-era-/);
});

test('5. crm-copilot.js selects real message_type/transcription columns (never non-existent media_type) and enforces auth on POST /interact', async (t) => {
  const tenantId = '9057ca36-0b29-4fe5-89fb-be5e13387030';
  const contactId = 'c-copilot-1';
  const conversationId = 'conv-copilot-1';

  const db = createMockSupabase({
    companies: [{ id: tenantId, name: 'Burguer Plus', global_api_key: 'bp-key-copilot', settings: {} }],
    contacts: [{ id: contactId, tenant_id: tenantId, name: 'Marina Silva', phone: '5511999991111' }],
    conversations: [{ id: conversationId, tenant_id: tenantId, contact_id: contactId, status: 'open' }],
    messages: [
      {
        id: 'm1',
        tenant_id: tenantId,
        conversation_id: conversationId,
        sender_type: 'client',
        direction: 'inbound',
        text_content: '',
        transcription: 'Quero dois Plus Bacon sem cebola para Rua das Flores 120',
        message_type: 'audio',
        media_url: 'https://cdn.example.com/audio1.ogg',
        timestamp: '2026-12-20T21:00:00.000Z'
      },
      {
        id: 'm2',
        tenant_id: tenantId,
        conversation_id: conversationId,
        sender_type: 'client',
        direction: 'inbound',
        text_content: '',
        transcription: null,
        message_type: 'image',
        media_url: 'https://cdn.example.com/comprovante.jpg',
        timestamp: '2026-12-20T21:01:00.000Z'
      }
    ]
  });

  let capturedCtxMessages = null;
  let capturedGeminiPrompt = '';
  const result = await executeCrmCopilotInteraction({
    supabase: db,
    tenantId,
    contactId,
    conversationId,
    operatorName: 'Operador Teste',
    instructionText: 'me diga o resumo do pedido desta conversa',
    plannerFn: async ({ ctx }) => {
      capturedCtxMessages = ctx.recentMessages;
      return {
        actions: ['ANSWER_OR_ADVISE_OPERATOR'],
        operatorReply: `Resumo carregado com ${ctx.recentMessages.length} mensagens.`
      };
    },
    deps: {
      skipGastrofoodScheduleFetch: true
    }
  });

  assert.equal(result.ok, true);
  assert.equal(capturedCtxMessages.length, 2, 'Conversation history must NOT be empty []');
  assert.equal(
    capturedCtxMessages[0].transcription,
    'Quero dois Plus Bacon sem cebola para Rua das Flores 120'
  );
  assert.equal(capturedCtxMessages[1].message_type, 'image');

  // Also verify Gemini planner prompt formatter renders transcription & `[image]` fallback
  await executeCrmCopilotInteraction({
    supabase: db,
    tenantId,
    contactId,
    conversationId,
    operatorName: 'Operador Teste',
    instructionText: 'qual o resumo da conversa?',
    deps: {
      skipGastrofoodScheduleFetch: true,
      genAI: {
        getGenerativeModel() {
          return {
            async generateContent(prompt) {
              capturedGeminiPrompt = String(prompt);
              return {
                response: {
                  text: () =>
                    JSON.stringify({
                      actions: ['ANSWER_OR_ADVISE_OPERATOR'],
                      operatorReply: 'Resumo ok.'
                    })
                }
              };
            }
          };
        }
      }
    }
  });
  assert.match(capturedGeminiPrompt, /Quero dois Plus Bacon sem cebola/);
  assert.match(capturedGeminiPrompt, /\[image\]/);

  // Verify HTTP POST /interact rejects unauthenticated requests with 401
  const app = express();
  app.use(express.json());
  app.use('/api/v1/crm-copilot', createCrmCopilotRouter({ supabase: db }));
  const baseUrl = await startTestApp(t, app);

  const unauthInteract = await fetch(`${baseUrl}/api/v1/crm-copilot/interact`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-tenant-id': tenantId },
    body: JSON.stringify({ tenantId, contactId, text: 'resumo' })
  });
  assert.equal(unauthInteract.status, 401);
});

test('6. TicketAutoResolveManager writes chat_tickets status = "resolved" (never "closed")', async () => {
  const tenantId = '9057ca36-0b29-4fe5-89fb-be5e13387030';
  const contactId = 'c-ticket-1';
  const convId = 'conv-ticket-1';

  const db = createMockSupabase({
    conversations: [
      {
        id: convId,
        tenant_id: tenantId,
        contact_id: contactId,
        instance_id: 'inst-1',
        status: 'bot',
        unread_count: 1
      }
    ],
    chat_tickets: [
      { id: 5001, tenant_id: tenantId, contact_id: contactId, status: 'open', closed_at: null }
    ]
  });

  const res = await resolveConversationAutomatically({
    supabase: db,
    realtime: { publishInboxEvent: () => {} },
    conversation: db.state.conversations[0],
    contact: { id: contactId, name: 'Cliente' },
    config: { enabled: true, writeSystemMessage: true },
    rule: 'pdv_conclusion',
    reasonLabel: 'Pedido concluído no PDV',
    now: new Date('2026-12-20T22:00:00.000Z')
  });

  assert.equal(res.resolved, true);
  assert.equal(db.state.chat_tickets[0].status, 'resolved');
  assert.equal(db.state.chat_tickets[0].closed_at, '2026-12-20T22:00:00.000Z');
});

test('7. gastrofood-group-schedule.js supports cross-midnight 18:00-02:00 spillover at 00:30 and derives custom Nuvem URL from companySettings', async () => {
  const nightBurgerGroup = {
    IdGrupo: '4E7B2DA5-14D8-4378-AD88-A4962D36DD86',
    Descricao: 'Burgers da Madrugada',
    SempreDisponivel: false,
    TipoGrupo: 1,
    Status: 1,
    MostrarDelivery: true,
    ListaDisponibilidade: [
      // Sábado (IdDiaSemana = 6): 18:00 às 02:00 (vira para Domingo de madrugada!)
      {
        Inicio: '18:00',
        Fim: '02:00',
        Turno: 1,
        FkDiaSemana: { IdDiaSemana: 6, Dia: 'SÁBADO' }
      }
    ]
  };

  // Domingo 2026-12-20 às 00:30 BRT (03:30 UTC) -> DEVE estar ABERTO pelo spillover de Sábado!
  const sunday0030Brt = new Date('2026-12-20T03:30:00.000Z');
  const winOpen = evaluateGroupScheduledWindow(nightBurgerGroup, sunday0030Brt);
  assert.equal(winOpen.withinSchedule, true);
  assert.equal(winOpen.todayClosingTime, '02:00');

  const availAt0030 = evaluateGastrofoodGroupAvailability({
    groups: [nightBurgerGroup],
    liveAvailableGroupIds: new Set(['4e7b2da5-14d8-4378-ad88-a4962d36dd86']),
    nowDate: sunday0030Brt
  });
  assert.equal(availAt0030.availableNow.length, 1);
  assert.equal(availAt0030.unavailableNow.length, 0);

  // Domingo 2026-12-20 às 02:30 BRT (05:30 UTC) -> DEVE estar ENCERRADO!
  const sunday0230Brt = new Date('2026-12-20T05:30:00.000Z');
  const winClosed = evaluateGroupScheduledWindow(nightBurgerGroup, sunday0230Brt);
  assert.equal(winClosed.withinSchedule, false);

  // Segunda-feira 2026-12-21 às 00:30 BRT (03:30 UTC) -> Domingo não teve turno, então Segunda 00:30 DEVE estar FECHADO!
  const monday0030Brt = new Date('2026-12-21T03:30:00.000Z');
  const winMonClosed = evaluateGroupScheduledWindow(nightBurgerGroup, monday0030Brt);
  assert.equal(winMonClosed.withinSchedule, false);

  // Custom Nuvem base URL derived from companySettings
  const customSettings = {
    cardapio_json_url: 'https://xdata-custom.restaurante.com.br:9443/v6/server/nuvem/GetCardapioCompleto'
  };
  assert.equal(
    resolveGastrofoodNuvemBaseUrl(customSettings),
    'https://xdata-custom.restaurante.com.br:9443/v6/server/nuvem'
  );

  const fetchedUrls = [];
  await fetchTenantGastrofoodGroupAvailability({
    storeId: '6D0187D9-E905-4479-AB15-B908F0222607',
    companySettings: customSettings,
    forceRefresh: true,
    nowDate: sunday0030Brt,
    fetchImpl: async (url) => {
      fetchedUrls.push(url);
      if (String(url).includes('/BnGrupo')) {
        return {
          ok: true,
          async json() {
            return { value: [nightBurgerGroup] };
          }
        };
      }
      return {
        ok: true,
        async json() {
          return { value: ['{4E7B2DA5-14D8-4378-AD88-A4962D36DD86}'] };
        }
      };
    }
  });
  assert.ok(
    fetchedUrls.every((u) => u.startsWith('https://xdata-custom.restaurante.com.br:9443/v6/server/nuvem/')),
    `Expected derived custom Nuvem URL, got: ${fetchedUrls.join(', ')}`
  );
});

test('8. message-builder.js unwraps <img src="..."> and decodes data:*;base64 URIs into Buffers so Baileys never throws ENAMETOOLONG', () => {
  const sampleBytes = Buffer.from('fake-webp-binary-payload-123456', 'utf8');
  const b64 = sampleBytes.toString('base64');

  // A) Raw `<img src="data:image/webp;base64,...">` with generic messageType: 'media'
  const imgTagMsg = buildWhatsAppMessage({
    messageType: 'media',
    caption: 'Promoção do dia!',
    mediaUrl: `<img class="preview" src="data:image/webp;base64,${b64}" alt="cardapio" />`
  });

  assert.ok(Buffer.isBuffer(imgTagMsg.image), 'Must decode data:image/webp;base64 into Buffer');
  assert.deepEqual(imgTagMsg.image, sampleBytes);
  assert.equal(imgTagMsg.mimetype, 'image/webp');
  assert.equal(imgTagMsg.caption, 'Promoção do dia!');
  assert.equal(imgTagMsg.document, undefined);

  // B) Direct `data:image/png;base64,...`
  const directDataImg = buildWhatsAppMessage({
    messageType: 'media',
    mediaUrl: `data:image/png;base64,${b64}`
  });
  assert.ok(Buffer.isBuffer(directDataImg.image));
  assert.equal(directDataImg.mimetype, 'image/png');

  // C) `data:application/pdf;base64,...` inferred as document Buffer
  const pdfDataMsg = buildWhatsAppMessage({
    messageType: 'media',
    mediaUrl: `data:application/pdf;base64,${b64}`
  });
  assert.ok(Buffer.isBuffer(pdfDataMsg.document));
  assert.equal(pdfDataMsg.mimetype, 'application/pdf');
  assert.equal(pdfDataMsg.fileName, 'documento.pdf');
});

test('9. Adversarial Seam 2, Seam 3 & Seam 4 Regression Guards: VITE_EVOLUTION_GLOBAL_API_KEY & x-admin-token spoofing rejected, global_api_key auto-populated, SSE ?tenantId= isolated with requiresAction/occurrences, and offline getBusinessProfile returns ok:true + socketOffline:true', async (t) => {
  resetSystemLoggerForTests();

  const prevViteEvoKey = process.env.VITE_EVOLUTION_GLOBAL_API_KEY;
  process.env.VITE_EVOLUTION_GLOBAL_API_KEY = 'public-vite-bundle-evo-key';

  const tenantA = '9057ca36-0b29-4fe5-89fb-be5e13387030';
  const tenantB = '22222222-3333-4444-8555-666666666666';
  const instDisconnected = '70be6e2e-a87a-4545-8d7d-46907c1cf327';

  const db = createMockSupabase({
    companies: [
      {
        id: XPOINT_MASTER_TENANT_ID,
        name: 'X-Point Soluções',
        email: 'ronaldo.xpointsolucoes@gmail.com',
        global_api_key: 'xpoint-secret-admin-key',
        settings: {}
      },
      {
        id: tenantA,
        name: 'Burguer Plus',
        email: 'contato@burguerplus.com.br',
        global_api_key: 'bp-tenant-only-key',
        settings: {}
      },
      {
        id: tenantB,
        name: 'Restaurante B',
        email: 'contato@restauranteb.com.br',
        global_api_key: 'rb-tenant-only-key',
        settings: {}
      }
    ],
    whatsapp_instances: [
      { id: instDisconnected, tenant_id: tenantA, settings: { chat_enabled: true } }
    ],
    wa_auth_credentials: [
      { instance_id: instDisconnected, creds_data: { platform: 'android' } }
    ],
    jwtUsers: {
      'jwt-regular-tenant-a': { id: 'u-bp', email: 'contato@burguerplus.com.br' }
    }
  });

  t.after(() => {
    if (prevViteEvoKey === undefined) {
      delete process.env.VITE_EVOLUTION_GLOBAL_API_KEY;
    } else {
      process.env.VITE_EVOLUTION_GLOBAL_API_KEY = prevViteEvoKey;
    }
  });

  const app = express();
  app.use(express.json());
  app.use('/api/v1/system/logs', createSystemLoggerRouter({ supabaseClient: db }));
  app.use('/api', createCompanyAndCardapioRouter({ supabaseClient: db }));
  const baseUrl = await startTestApp(t, app);

  // Seam 2A: Public `VITE_EVOLUTION_GLOBAL_API_KEY` MUST NOT authenticate as master key
  const viteKeyAdminAttempt = await fetch(`${baseUrl}/api/v1/admin/companies`, {
    headers: { 'x-api-key': 'public-vite-bundle-evo-key' }
  });
  assert.equal(viteKeyAdminAttempt.status, 401);

  // Even paired with a valid Tenant A JWT, `VITE_EVOLUTION_GLOBAL_API_KEY` must NOT grant access to Tenant B
  const viteKeyCrossTenantAttempt = await fetch(`${baseUrl}/api/v1/companies/${tenantB}`, {
    headers: {
      Authorization: 'Bearer jwt-regular-tenant-a',
      'x-api-key': 'public-vite-bundle-evo-key'
    }
  });
  assert.equal(viteKeyCrossTenantAttempt.status, 403);

  // Seam 2B: Spoofed `x-admin-token: true` / `x-saas-admin: true` with a non-admin tenant API key MUST get 403 on `/v1/admin/*`
  const spoofedAdminHeaderAttempt = await fetch(`${baseUrl}/api/v1/admin/companies`, {
    headers: {
      'x-api-key': 'bp-tenant-only-key',
      'x-admin-token': 'true',
      'x-saas-admin': 'true'
    }
  });
  assert.equal(spoofedAdminHeaderAttempt.status, 403);

  // Seam 2C: Legitimate X-Point admin key creating a company auto-populates `global_api_key`
  const createdRes = await fetch(`${baseUrl}/api/v1/admin/companies`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': 'xpoint-secret-admin-key'
    },
    body: JSON.stringify({
      id: '88888888-7777-4666-8555-444444444444',
      name: 'Churrascaria Fogo Vivo',
      email: 'contato@fogovivo.com.br'
    })
  });
  assert.equal(createdRes.status, 200);
  const createdCompany = await createdRes.json();
  assert.match(
    String(createdCompany.global_api_key || ''),
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    'POST /v1/admin/companies must auto-generate a UUID global_api_key when omitted'
  );

  // Seam 3: SSE `/api/v1/system/logs/stream?tenantId=<tenantA>` isolates initial & live broadcasts and emits `requiresAction` + `occurrences`
  StructuredLogger.error({
    subsystem: SUBSYSTEMS.GASTROFOOD,
    code: 'TENANT_B_SECRET_ORDER_ERR',
    message: 'Erro privado do Restaurante B antes do SSE abrir',
    tenantId: tenantB
  });
  StructuredLogger.error({
    subsystem: SUBSYSTEMS.GASTROFOOD,
    code: 'TENANT_A_INIT_ERR',
    message: 'Erro inicial da Burguer Plus',
    tenantId: tenantA,
    requiresAction: true
  });

  const receivedSsePayloads = [];
  const abortCtrl = new AbortController();
  const sseRes = await fetch(`${baseUrl}/api/v1/system/logs/stream?tenantId=${tenantA}`, {
    signal: abortCtrl.signal
  });
  assert.equal(sseRes.status, 200);

  const reader = sseRes.body.getReader();
  const decoder = new TextDecoder();
  let sseRawBuf = '';

  const drainAvailableFrames = async () => {
    const { value, done } = await reader.read();
    if (done || !value) return;
    sseRawBuf += decoder.decode(value, { stream: true });
    const frames = sseRawBuf.split('\n\n');
    sseRawBuf = frames.pop() || '';
    for (const frame of frames) {
      const line = frame.trim();
      if (line.startsWith('data: ')) {
        receivedSsePayloads.push(JSON.parse(line.slice(6)));
      }
    }
  };

  // Read `init` frame
  await drainAvailableFrames();
  assert.equal(receivedSsePayloads.length >= 1, true);
  const initFrame = receivedSsePayloads[0];
  assert.equal(initFrame.type, 'init');
  assert.equal(
    initFrame.logs.some((l) => l.code === 'TENANT_B_SECRET_ORDER_ERR'),
    false,
    'SSE init must never leak another tenant logs'
  );
  const initTenantA = initFrame.logs.find((l) => l.code === 'TENANT_A_INIT_ERR');
  assert.ok(initTenantA);
  assert.equal(initTenantA.requiresAction, true);
  assert.equal(initTenantA.occurrences, 1);

  // Emit live Tenant B event (must be filtered out) followed by duplicated Tenant A event (occurrences: 2)
  StructuredLogger.error({
    subsystem: SUBSYSTEMS.PIX,
    code: 'TENANT_B_LIVE_SECRET',
    message: 'Evento ao vivo privado do Restaurante B',
    tenantId: tenantB
  });
  StructuredLogger.error({
    subsystem: SUBSYSTEMS.GASTROFOOD,
    code: 'TENANT_A_INIT_ERR',
    message: 'Erro inicial da Burguer Plus',
    tenantId: tenantA,
    requiresAction: true
  });

  await drainAvailableFrames();
  abortCtrl.abort();

  assert.equal(
    receivedSsePayloads.some((p) => p.code === 'TENANT_B_LIVE_SECRET'),
    false,
    'SSE live broadcast must never leak another tenant logs'
  );
  const liveTenantADedup = receivedSsePayloads.find((p) => p.code === 'TENANT_A_INIT_ERR');
  assert.ok(liveTenantADedup);
  assert.equal(liveTenantADedup.requiresAction, true);
  assert.equal(liveTenantADedup.occurrences, 2);
  assert.equal(liveTenantADedup.count, 2);

  // Seam 4: Passive `getBusinessProfile` on an offline socket with `savedProfile: null` returns `ok: true, socketOffline: true` without false-alarm error
  const offlineRead = await handleGetBusinessProfileInvoke({
    instanceId: instDisconnected,
    tenantId: tenantA,
    sock: null,
    supabaseClient: db
  });
  assert.equal(offlineRead.ok, true);
  assert.equal(offlineRead.socketOffline, true);
  assert.equal(offlineRead.result, null);
  assert.equal(offlineRead.savedProfile, null);
  assert.equal(offlineRead.waPlatform, 'android');
  assert.equal(offlineRead.isBusinessAccount, false);
  assert.equal('error' in offlineRead, false);
});

test('10. requireTenant on /api/v1/instances/:instanceId/* accepts per-instance api_key AND own-company global_api_key in apikey/x-api-key while rejecting cross-tenant or invalid apikey with 401', async (t) => {
  const tenantA = '9057ca36-0b29-4fe5-89fb-be5e13387030';
  const tenantB = '22222222-3333-4444-8555-666666666666';
  const instA = 'bbf0e8d4-d9e5-4eb9-934a-dd76f09e29aa';

  const db = createMockSupabase({
    companies: [
      { id: tenantA, name: 'Burguer Plus', global_api_key: 'company-global-key-a', settings: {} },
      { id: tenantB, name: 'Outra Empresa', global_api_key: 'company-global-key-b', settings: {} }
    ],
    whatsapp_instances: [
      {
        id: instA,
        tenant_id: tenantA,
        display_name: 'iPhone',
        api_key: 'per-instance-unique-key-a'
      }
    ]
  });

  const app = express();
  app.use(express.json());
  const requireTenant = createRequireTenantMiddleware({ supabaseClient: db, cache: new Map() });
  app.post('/api/v1/instances/:instanceId/invoke', requireTenant, (req, res) => {
    res.json({ ok: true, instanceId: req.params.instanceId, tenantId: req.tenantId });
  });

  const baseUrl = await startTestApp(t, app);

  // A) Per-instance `whatsapp_instances.api_key` in `apikey` -> 200 OK
  const resInstKey = await fetch(`${baseUrl}/api/v1/instances/${instA}/invoke`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', apikey: 'per-instance-unique-key-a' },
    body: JSON.stringify({ method: 'getBusinessProfile' })
  });
  assert.equal(resInstKey.status, 200);

  // B) Own-company `companies.global_api_key` sent in BOTH `apikey` and `x-api-key` (different from `inst.api_key`!) -> 200 OK
  const resCompanyKeyInApikey = await fetch(`${baseUrl}/api/v1/instances/${instA}/invoke`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-tenant-id': tenantA,
      'x-api-key': 'company-global-key-a',
      apikey: 'company-global-key-a'
    },
    body: JSON.stringify({ method: 'getBusinessProfile' })
  });
  assert.equal(resCompanyKeyInApikey.status, 200);

  // C) External integrator sending own-company `companies.global_api_key` in `apikey` even without `x-tenant-id` -> 200 OK
  const resExternalCompanyKey = await fetch(`${baseUrl}/api/v1/instances/${instA}/invoke`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      apikey: 'company-global-key-a'
    },
    body: JSON.stringify({ method: 'getBusinessProfile' })
  });
  assert.equal(resExternalCompanyKey.status, 200);

  // D) Cross-tenant `companies.global_api_key` (Tenant B key against Tenant A instance, even with spoofed `x-tenant-id: tenantA`) -> 401
  const resCrossTenantKey = await fetch(`${baseUrl}/api/v1/instances/${instA}/invoke`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-tenant-id': tenantA,
      apikey: 'company-global-key-b',
      'x-api-key': 'company-global-key-b'
    },
    body: JSON.stringify({ method: 'getBusinessProfile' })
  });
  assert.equal(resCrossTenantKey.status, 401);

  // E) Invalid/random `apikey` with `x-tenant-id: tenantA` -> 401
  const resInvalidKey = await fetch(`${baseUrl}/api/v1/instances/${instA}/invoke`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-tenant-id': tenantA,
      apikey: 'completely-wrong-key'
    },
    body: JSON.stringify({ method: 'getBusinessProfile' })
  });
  assert.equal(resInvalidKey.status, 401);
});

test('11. DevLogger 360° telemetry attribution, strict workspace isolation, POST /ack permanent archival, and formatDbSystemLogRow lifting', async (t) => {
  resetSystemLoggerForTests();

  const tenantBp = '9057ca36-0b29-4fe5-89fb-be5e13387030';
  const tenantOther = '22222222-3333-4444-8555-666666666666';

  const db = createMockSupabase({
    companies: [
      {
        id: XPOINT_MASTER_TENANT_ID,
        name: 'X-Point Soluções',
        email: 'ronaldo.xpointsolucoes@gmail.com',
        global_api_key: 'xpoint-master-key'
      },
      {
        id: tenantBp,
        name: 'Burguer Plus',
        email: 'bp@cliente.com',
        global_api_key: 'bp-key-999'
      }
    ],
    jwtUsers: {
      'jwt-ronaldo': { id: 'u-ronaldo', email: 'ronaldo.xpointsolucoes@gmail.com' }
    },
    system_logs: [
      {
        id: 'global-unscoped-log',
        type: 'Action Required Error',
        level: 'error',
        message: '[SessionManager/LogEvent] Erro ao gravar evento disconnected: Timeout em operação retryWithBackoff (20000ms)',
        tenant_id: null,
        company_id: null,
        payload: {
          subsystem: 'BAILEYS_XMPP',
          node: 'PROD-C',
          requires_action: true
        },
        created_at: new Date(Date.now() - 12 * 60 * 1000).toISOString()
      },
      {
        id: 'frontend-fetch-500',
        type: 'Fetch (Node Server)',
        level: 'error',
        message: 'HTTP Error 500 em POST',
        tenant_id: tenantBp,
        company_id: tenantBp,
        payload: {
          source: 'frontend',
          log_source: 'Fetch (Node Server)',
          url: 'https://owckk0k8w8soo40w40owc4ss.69.62.92.212.sslip.io/api/v1/crm-copilot/interact',
          response: '{"ok":false,"error":"(eligibleBots || []).filter is not a function"}',
          requires_action: false
        },
        created_at: new Date(Date.now() - 8 * 60 * 1000).toISOString()
      },
      {
        id: 'already-resolved-log',
        type: 'Backend Error',
        level: 'error',
        message: '[CrmCopilot API] Erro antigo já arquivado',
        tenant_id: tenantBp,
        company_id: tenantBp,
        payload: {
          subsystem: 'AUTOMATION_AI',
          node: 'PROD-C',
          resolved: true,
          requires_action: false
        },
        created_at: new Date(Date.now() - 9 * 60 * 1000).toISOString()
      },
      {
        id: 'other-tenant-log',
        type: 'Backend Error',
        level: 'error',
        message: '[Gastrofood] Erro de outro restaurante',
        tenant_id: tenantOther,
        company_id: tenantOther,
        payload: { subsystem: 'GASTROFOOD', node: 'PROD-C', requires_action: true },
        created_at: new Date(Date.now() - 5 * 60 * 1000).toISOString()
      }
    ]
  });

  // A) formatDbSystemLogRow preserves Frontend source, extracts PROD-C from URL, and lifts endpoint + httpStatus=500
  const formattedFrontend = formatDbSystemLogRow(db.state.system_logs[1]);
  assert.equal(formattedFrontend.isFrontend, true);
  assert.equal(formattedFrontend.originSource, 'Fetch (Node Server)');
  assert.equal(formattedFrontend.nodeId, 'PROD-C');
  assert.equal(
    formattedFrontend.endpoint,
    'https://owckk0k8w8soo40w40owc4ss.69.62.92.212.sslip.io/api/v1/crm-copilot/interact'
  );
  assert.equal(formattedFrontend.method, 'POST');
  assert.equal(formattedFrontend.httpStatus, 500);
  assert.equal(formattedFrontend.subsystem, 'AUTOMATION_AI');

  const app = express();
  app.use('/api/v1/system/logs', createSystemLoggerRouter({ supabaseClient: db }));
  const baseUrl = await startTestApp(t, app);

  // B) SuperAdmin viewing Burguer Plus workspace (`?tenantId=tenantBp` WITHOUT `includeGlobal=true`)
  //    MUST NOT receive `tenant_id: null` global logs or `resolved: true` logs!
  const scopedRes = await fetch(`${baseUrl}/api/v1/system/logs/recent?tenantId=${tenantBp}`, {
    headers: { Authorization: 'Bearer jwt-ronaldo' }
  });
  assert.equal(scopedRes.status, 200);
  const scopedBody = await scopedRes.json();
  assert.equal(scopedBody.logs.length, 1);
  assert.equal(scopedBody.logs[0].id, 'frontend-fetch-500');
  assert.equal(
    scopedBody.logs.some((l) => l.id === 'global-unscoped-log'),
    false,
    'Unscoped tenant_id: null logs must NOT pollute a specific tenant workspace view by default'
  );
  assert.equal(
    scopedBody.logs.some((l) => l.id === 'already-resolved-log'),
    false,
    'Already resolved logs must be excluded by default'
  );

  // C) SuperAdmin with `?includeGlobal=true` DOES receive `global-unscoped-log` with `tenantId: null` preserved
  const globalRes = await fetch(
    `${baseUrl}/api/v1/system/logs/recent?tenantId=${tenantBp}&includeGlobal=true`,
    { headers: { Authorization: 'Bearer jwt-ronaldo' } }
  );
  const globalBody = await globalRes.json();
  const unscopedEntry = globalBody.logs.find((l) => l.id === 'global-unscoped-log');
  assert.ok(unscopedEntry);
  assert.equal(unscopedEntry.tenantId, null, 'Global log must keep tenantId === null');
  assert.equal(unscopedEntry.nodeId, 'PROD-C');

  // D) POST /api/v1/system/logs/ack permanently archives active logs for `tenantBp` in DB & RAM
  const ackRes = await fetch(`${baseUrl}/api/v1/system/logs/ack`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': 'bp-key-999'
    },
    body: JSON.stringify({ tenantId: tenantBp, clearAllForScope: true })
  });
  assert.equal(ackRes.status, 200);
  const ackBody = await ackRes.json();
  assert.equal(ackBody.ok, true);
  assert.equal(ackBody.archivedDb, 1);

  // Subsequent GET /recent for `tenantBp` returns 0 zombie errors!
  const afterAckRes = await fetch(`${baseUrl}/api/v1/system/logs/recent?tenantId=${tenantBp}`, {
    headers: { 'x-api-key': 'bp-key-999' }
  });
  const afterAckBody = await afterAckRes.json();
  assert.equal(afterAckBody.logs.length, 0, 'Cleared logs must NEVER return as zombies on reload');
});

test('12. WABiz catalog invoke guard: fast-returns (<10ms) on WhatsApp Personal (iphone/android) without 12s XMPP hang, blocks product mutations with WABIZ_FORBIDDEN_NON_BUSINESS, and gracefully handles 403/forbidden/item-not-found on Business chips', async () => {
  const tenantId = '9057ca36-0b29-4fe5-89fb-be5e13387030';
  const instIphone = 'bbf0e8d4-d9e5-4eb9-934a-dd76f09e29aa';
  const instAndroid = '70be6e2e-a87a-4545-8d7d-46907c1cf327';
  const instSmba = 'cc4efe36-f391-4b3d-a24c-ddcd8a293cf6';

  const db = createMockSupabase({
    wa_auth_credentials: [
      { instance_id: instIphone, creds_data: { platform: 'iphone' } },
      { instance_id: instAndroid, creds_data: JSON.stringify({ platform: 'android' }) },
      { instance_id: instSmba, creds_data: { platform: 'smba' } }
    ]
  });

  // A) detectInstanceWaPlatform identifies iphone/android as Personal and smba as Business
  assert.deepEqual(
    await detectInstanceWaPlatform({ instanceId: instIphone, supabaseClient: db }),
    { waPlatform: 'iphone', isBusinessAccount: false }
  );
  assert.deepEqual(
    await detectInstanceWaPlatform({ instanceId: instAndroid, supabaseClient: db }),
    { waPlatform: 'android', isBusinessAccount: false }
  );
  assert.deepEqual(
    await detectInstanceWaPlatform({ instanceId: instSmba, supabaseClient: db }),
    { waPlatform: 'smba', isBusinessAccount: true }
  );

  // B) Personal chip (`iphone` & `android`) socket whose catalog XMPP queries would hang forever if invoked
  let xmppStanzasSent = 0;
  const hangingPersonalSock = {
    user: { id: '5511943216659:1@s.whatsapp.net' },
    getCatalog() {
      xmppStanzasSent++;
      return new Promise(() => {}); // Simulates Meta dropping w:biz:catalog on Personal chip
    },
    getCollections() {
      xmppStanzasSent++;
      return new Promise(() => {});
    },
    productCreate() {
      xmppStanzasSent++;
      return new Promise(() => {});
    },
    productUpdate() {
      xmppStanzasSent++;
      return new Promise(() => {});
    },
    productDelete() {
      xmppStanzasSent++;
      return new Promise(() => {});
    }
  };

  for (const [instId, expectedPlatform] of [
    [instIphone, 'iphone'],
    [instAndroid, 'android']
  ]) {
    for (const readMethod of ['getCatalog', 'getCollections']) {
      const t0 = performance.now();
      const res = await handleWabizCatalogInvoke({
        instanceId: instId,
        tenantId,
        method: readMethod,
        macroArg: { limit: 40 },
        sock: hangingPersonalSock,
        supabaseClient: db
      });
      const elapsedMs = performance.now() - t0;

      assert.ok(elapsedMs < 50, `Expected fast-return (<50ms) on ${expectedPlatform} ${readMethod}, took ${elapsedMs}ms`);
      assert.deepEqual(res, {
        ok: true,
        skipped: true,
        isBusinessAccount: false,
        waPlatform: expectedPlatform,
        result: { products: [], collections: [] },
        notice: 'Chip conectado no WhatsApp Pessoal (sem catálogo nativo na Meta).'
      });
    }

    for (const mutMethod of ['productCreate', 'productUpdate', 'productDelete']) {
      const t0 = performance.now();
      const res = await handleWabizCatalogInvoke({
        instanceId: instId,
        tenantId,
        method: mutMethod,
        args: [{ name: 'Plus Bacon', price: 35000 }],
        sock: hangingPersonalSock,
        supabaseClient: db
      });
      const elapsedMs = performance.now() - t0;

      assert.ok(elapsedMs < 50, `Expected fast-fail (<50ms) on ${expectedPlatform} ${mutMethod}, took ${elapsedMs}ms`);
      assert.deepEqual(res, {
        ok: false,
        skipped: false,
        code: 'WABIZ_FORBIDDEN_NON_BUSINESS',
        subsystem: 'BAILEYS_XMPP',
        waPlatform: expectedPlatform,
        isBusinessAccount: false,
        error: 'Catálogo nativo exclusivo do aplicativo WhatsApp Business. Este chip usa WhatsApp Pessoal.'
      });
    }
  }

  assert.equal(
    xmppStanzasSent,
    0,
    'Personal chips MUST NEVER send w:biz:catalog XMPP stanzas to Meta'
  );

  // C) Business chip (`smba`): `getCatalog` throwing `403` / `forbidden` / `item-not-found` degrades gracefully to `{ ok: true, result: { products: [] } }`
  for (const simulatedErr of [
    Object.assign(new Error('forbidden'), { data: 403 }),
    new Error('item-not-found'),
    Object.assign(new Error('Request failed with 403'), { statusCode: 403 })
  ]) {
    const emptyBizSock = {
      user: { id: '5511947758860:1@s.whatsapp.net' },
      async getCatalog() {
        throw simulatedErr;
      }
    };

    const gracefulRes = await handleWabizCatalogInvoke({
      instanceId: instSmba,
      tenantId,
      method: 'getCatalog',
      macroArg: { limit: 40 },
      sock: emptyBizSock,
      supabaseClient: db
    });
    assert.equal(gracefulRes.ok, true);
    assert.equal(gracefulRes.isBusinessAccount, true);
    assert.equal(gracefulRes.waPlatform, 'smba');
    assert.deepEqual(gracefulRes.result, { products: [] });
  }

  // D) Business chip (`smba`): active catalog & product mutations execute normally
  let createdPayload = null;
  const activeBizSock = {
    user: { id: '5511947758860:1@s.whatsapp.net' },
    async getCatalog({ limit }) {
      return { products: [{ id: 'prod-1', name: 'Combo Smash', limitUsed: limit }] };
    },
    async getCollections(_jid, limit) {
      return { collections: [{ id: 'col-1', name: 'Hambúrgueres', limitUsed: limit }] };
    },
    async productCreate(payload) {
      createdPayload = payload;
      return { id: 'prod-created-99', ...payload };
    }
  };

  const bizCat = await handleWabizCatalogInvoke({
    instanceId: instSmba,
    tenantId,
    method: 'getCatalog',
    macroArg: { limit: 25 },
    sock: activeBizSock,
    supabaseClient: db
  });
  assert.equal(bizCat.ok, true);
  assert.equal(bizCat.result.products.length, 1);
  assert.equal(bizCat.result.products[0].limitUsed, 25);

  const bizCols = await handleWabizCatalogInvoke({
    instanceId: instSmba,
    tenantId,
    method: 'getCollections',
    macroArg: { limit: 20 },
    sock: activeBizSock,
    supabaseClient: db
  });
  assert.equal(bizCols.ok, true);
  assert.equal(bizCols.result.collections.length, 1);

  const bizCreate = await handleWabizCatalogInvoke({
    instanceId: instSmba,
    tenantId,
    method: 'productCreate',
    args: [{ name: 'Combo Duplo', price: 42000 }],
    sock: activeBizSock,
    supabaseClient: db
  });
  assert.equal(bizCreate.ok, true);
  assert.equal(createdPayload.name, 'Combo Duplo');
  assert.equal(bizCreate.result.id, 'prod-created-99');
});

test('13. POST /api/v1/cash-reconciliation/nfe/ingest accepts large monthly multipart batches (up to 300 files, 25MB/file) without HTTP 400 INVALID_MULTIPART_UPLOAD: Too many files', async (t) => {
  assert.equal(MAX_UPLOAD_FILES, 300);
  assert.equal(MAX_FILE_SIZE_BYTES, 25 * 1024 * 1024);

  const tenantId = '9057ca36-0b29-4fe5-89fb-be5e13387030';
  const cnpj = '39768487000192';
  const pdvKey = 'xpt_cash_live_batch_300_test';

  const db = createMockSupabase({
    companies: [
      {
        id: tenantId,
        name: 'Burguer Plus',
        email: 'contato@burguerplus.com.br',
        settings: { cnpj }
      }
    ]
  });
  db.state.cash_reconciliation_rules = [
    {
      id: 'rule-pdv-1',
      tenant_id: tenantId,
      pattern: PDV_API_CONFIG_RULE_PATTERN,
      target_value: JSON.stringify({ enabled: true, key: pdvKey }),
      is_active: true
    }
  ];
  db.state.cash_nfe_invoices = [];
  db.state.cash_products_catalog = [];
  db.state.cash_supplier_product_mappings = [];

  const app = express();
  app.use('/api/v1/cash-reconciliation', createCashErpRouter({ dbClient: db }));
  const baseUrl = await startTestApp(t, app);

  const buildSampleNfeXml = (idx) => {
    const nNF = String(1000 + idx);
    const accessKey = `352612112223330001815500100000${nNF.padStart(9, '0')}10000${String(idx % 10)}`;
    return `<?xml version="1.0" encoding="UTF-8"?>
<nfeProc xmlns="http://www.portalfiscal.inf.br/nfe" versao="4.00">
  <NFe>
    <infNFe Id="NFe${accessKey}" versao="4.00">
      <ide>
        <nNF>${nNF}</nNF>
        <serie>1</serie>
        <mod>55</mod>
        <dhEmi>2026-12-20T10:00:00-03:00</dhEmi>
      </ide>
      <emit>
        <CNPJ>11222333000181</CNPJ>
        <xNome>Distribuidora Alimentos Paulista LTDA</xNome>
      </emit>
      <dest>
        <CNPJ>${cnpj}</CNPJ>
        <xNome>Burguer Plus</xNome>
      </dest>
      <det nItem="1">
        <prod>
          <cProd>INS-${idx}</cProd>
          <xProd>Pao Brioche Lote ${idx}</xProd>
          <NCM>19059090</NCM>
          <CFOP>5102</CFOP>
          <uCom>UN</uCom>
          <qCom>50.0000</qCom>
          <vUnCom>2.0000</vUnCom>
          <vProd>100.00</vProd>
        </prod>
      </det>
      <total>
        <ICMSTot>
          <vProd>100.00</vProd>
          <vNF>100.00</vNF>
        </ICMSTot>
      </total>
    </infNFe>
  </NFe>
</nfeProc>`;
  };

  // Upload 45 NF-e XML files in one single multipart/form-data request (3x the previous 15-file limit!)
  const form = new FormData();
  form.append('cnpj', cnpj);
  for (let i = 1; i <= 45; i++) {
    const xmlBytes = Buffer.from(buildSampleNfeXml(i), 'utf8');
    form.append('files', new Blob([xmlBytes], { type: 'application/xml' }), `nfe_lote_${i}.xml`);
  }

  const res = await fetch(`${baseUrl}/api/v1/cash-reconciliation/nfe/ingest?dry_run=true`, {
    method: 'POST',
    headers: { 'x-api-key': pdvKey },
    body: form
  });

  assert.equal(res.status, 200, '45-file NF-e multipart upload must succeed without HTTP 400 Too many files');
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.created_count, 45);
  assert.equal(body.files.length, 45);

  // Exceeding 300 files (301 files) still cleanly enforces the 300-file Multer ceiling with HTTP 400 INVALID_MULTIPART_UPLOAD
  const overLimitForm = new FormData();
  overLimitForm.append('cnpj', cnpj);
  const tinyXml = Buffer.from(buildSampleNfeXml(1), 'utf8');
  for (let i = 1; i <= 301; i++) {
    overLimitForm.append('files', new Blob([tinyXml], { type: 'application/xml' }), `nfe_over_${i}.xml`);
  }
  const overRes = await fetch(`${baseUrl}/api/v1/cash-reconciliation/nfe/ingest?dry_run=true`, {
    method: 'POST',
    headers: { 'x-api-key': pdvKey },
    body: overLimitForm
  });
  assert.equal(overRes.status, 400);
  const overBody = await overRes.json();
  assert.equal(overBody.error_code, 'INVALID_MULTIPART_UPLOAD');
});

test('14. GET /api/v1/system/logs/recent enforces 60m default lookback window (with .gte pushdown + JS fallback, lookbackMinutes clamping, and allHistory=true override) and formatDbSystemLogRow maps generic frontend rows to REACT_UI', async (t) => {
  resetSystemLoggerForTests();

  const tenantId = '9057ca36-0b29-4fe5-89fb-be5e13387030';
  const now = Date.now();
  const ts10mAgo = new Date(now - 10 * 60 * 1000).toISOString();
  const ts3hAgo = new Date(now - 180 * 60 * 1000).toISOString();
  const ts7dAgo = new Date(now - 6.5 * 24 * 60 * 60 * 1000).toISOString();

  // A) formatDbSystemLogRow maps generic frontend logs (`inferSubsystem === 'BACKEND_CORE'`) to `'REACT_UI'`
  const frontendGenericRow = formatDbSystemLogRow({
    id: 'fe-generic-1',
    type: 'Frontend Error',
    level: 'error',
    message: 'Uncaught ReferenceError: activeModalRef is not defined',
    tenant_id: tenantId,
    payload: { source: 'frontend', subsystem: 'BACKEND_CORE' },
    created_at: ts10mAgo
  });
  assert.equal(frontendGenericRow.isFrontend, true);
  assert.equal(frontendGenericRow.subsystem, SUBSYSTEMS.REACT_UI);

  const backendGenericRow = formatDbSystemLogRow({
    id: 'be-generic-1',
    type: 'Backend Error',
    level: 'error',
    message: 'Unexpected worker heap warning',
    tenant_id: tenantId,
    payload: { source: 'backend' },
    created_at: ts10mAgo
  });
  assert.equal(backendGenericRow.isFrontend, false);
  assert.equal(backendGenericRow.subsystem, SUBSYSTEMS.BACKEND_CORE);

  // B) Seed both in-memory `errorBuffer` and mock DB `system_logs` (WITHOUT `.gte` on builder, verifying JS fallback!)
  errorBuffer.push(
    {
      id: 'mem-fresh-10m',
      timestamp: ts10mAgo,
      level: 'error',
      subsystem: SUBSYSTEMS.PIX,
      code: 'MEM_FRESH_10M',
      message: 'Erro recente em RAM (10m)',
      tenantId,
      resolved: false
    },
    {
      id: 'mem-stale-3h',
      timestamp: ts3hAgo,
      level: 'error',
      subsystem: SUBSYSTEMS.PIX,
      code: 'MEM_STALE_3H',
      message: 'Erro antigo em RAM (3h)',
      tenantId,
      resolved: false
    }
  );

  const dbNoGte = createMockSupabase({
    companies: [{ id: tenantId, name: 'Burguer Plus', global_api_key: 'bp-lookback-key' }],
    system_logs: [
      {
        id: 'db-fresh-10m',
        type: 'Backend Error',
        level: 'error',
        message: '[Gastrofood] Falha recente 10m no banco',
        tenant_id: tenantId,
        payload: { subsystem: 'GASTROFOOD', code: 'DB_FRESH_10M' },
        created_at: ts10mAgo
      },
      {
        id: 'db-medium-3h',
        type: 'Backend Error',
        level: 'warn',
        message: '[Gastrofood] Aviso de 3 horas atrás no banco',
        tenant_id: tenantId,
        payload: { subsystem: 'GASTROFOOD', code: 'DB_MEDIUM_3H' },
        created_at: ts3hAgo
      },
      {
        id: 'db-ancient-7d',
        type: 'Backend Warning',
        level: 'warn',
        message: '[Gastrofood] Aviso histórico de 14 de Dezembro (6.5 dias atrás)',
        tenant_id: tenantId,
        payload: { subsystem: 'GASTROFOOD', code: 'DB_ANCIENT_7D' },
        created_at: ts7dAgo
      }
    ]
  });

  const app = express();
  app.use('/api/v1/system/logs', createSystemLoggerRouter({ supabaseClient: dbNoGte }));
  const baseUrl = await startTestApp(t, app);

  // 1) Default call (60-minute lookback): ONLY 10m entries from RAM + DB are returned
  const defaultRes = await fetch(`${baseUrl}/api/v1/system/logs/recent?tenantId=${tenantId}`, {
    headers: { 'x-api-key': 'bp-lookback-key' }
  });
  assert.equal(defaultRes.status, 200);
  const defaultBody = await defaultRes.json();
  const defaultCodes = defaultBody.logs.map((l) => l.code);
  assert.ok(defaultCodes.includes('MEM_FRESH_10M'));
  assert.ok(defaultCodes.includes('DB_FRESH_10M'));
  assert.equal(defaultCodes.includes('MEM_STALE_3H'), false, '3h RAM error must be excluded by default 60m lookback');
  assert.equal(defaultCodes.includes('DB_MEDIUM_3H'), false, '3h DB log must be excluded by default 60m lookback');
  assert.equal(defaultCodes.includes('DB_ANCIENT_7D'), false, '7d DB log must be excluded by default 60m lookback');

  // 2) Explicit `lookbackMinutes=240` (4h): includes 10m + 3h entries, still excludes 6.5d entry
  const fourHourRes = await fetch(
    `${baseUrl}/api/v1/system/logs/recent?tenantId=${tenantId}&lookbackMinutes=240`,
    { headers: { 'x-api-key': 'bp-lookback-key' } }
  );
  const fourHourBody = await fourHourRes.json();
  const fourHourCodes = fourHourBody.logs.map((l) => l.code);
  assert.ok(fourHourCodes.includes('MEM_FRESH_10M'));
  assert.ok(fourHourCodes.includes('DB_FRESH_10M'));
  assert.ok(fourHourCodes.includes('MEM_STALE_3H'));
  assert.ok(fourHourCodes.includes('DB_MEDIUM_3H'));
  assert.equal(fourHourCodes.includes('DB_ANCIENT_7D'), false);

  // 3) `allHistory=true`: bypasses lookback cutoff and includes 6.5d historical row
  const allHistRes = await fetch(
    `${baseUrl}/api/v1/system/logs/recent?tenantId=${tenantId}&allHistory=true`,
    { headers: { 'x-api-key': 'bp-lookback-key' } }
  );
  const allHistBody = await allHistRes.json();
  const allHistCodes = allHistBody.logs.map((l) => l.code);
  assert.ok(allHistCodes.includes('DB_ANCIENT_7D'));

  // 4) Verify `.gte('created_at', cutoffIso)` pushdown & `[5, 10080]` clamping when builder supports `.gte`
  const capturedGteCalls = [];
  const baseFrom = dbNoGte.from.bind(dbNoGte);
  const dbWithGte = {
    ...dbNoGte,
    from(table) {
      const b = baseFrom(table);
      if (table === 'system_logs') {
        b.gte = (col, isoVal) => {
          capturedGteCalls.push({ col, isoVal });
          return b;
        };
      }
      return b;
    }
  };

  const appGte = express();
  appGte.use('/api/v1/system/logs', createSystemLoggerRouter({ supabaseClient: dbWithGte }));
  const gteUrl = await startTestApp(t, appGte);

  // Clamp min (`lookbackMinutes=1` -> `5` minutes)
  const beforeMinCall = Date.now();
  await fetch(`${gteUrl}/api/v1/system/logs/recent?tenantId=${tenantId}&lookbackMinutes=1`, {
    headers: { 'x-api-key': 'bp-lookback-key' }
  });
  assert.equal(capturedGteCalls.length, 1);
  assert.equal(capturedGteCalls[0].col, 'created_at');
  const minDeltaMin = (beforeMinCall - Date.parse(capturedGteCalls[0].isoVal)) / 60000;
  assert.ok(minDeltaMin >= 4.9 && minDeltaMin <= 5.2, `Expected clamp to 5m, got ${minDeltaMin}m`);

  // Clamp max (`lookbackMinutes=999999` -> `10080` minutes = 7 days)
  const beforeMaxCall = Date.now();
  await fetch(`${gteUrl}/api/v1/system/logs/recent?tenantId=${tenantId}&lookbackMinutes=999999`, {
    headers: { 'x-api-key': 'bp-lookback-key' }
  });
  assert.equal(capturedGteCalls.length, 2);
  const maxDeltaMin = (beforeMaxCall - Date.parse(capturedGteCalls[1].isoVal)) / 60000;
  assert.ok(maxDeltaMin >= 10079.5 && maxDeltaMin <= 10080.5, `Expected clamp to 10080m, got ${maxDeltaMin}m`);
});

test('15. noisePolicy.js suppresses routine frontend workspace-switch & self-healed auth/aux logs persisted by old clients while preserving real Realtime/Supabase errors', async (t) => {
  resetSystemLoggerForTests();

  const routineSelfHealingLogs = [
    '[ChatDashboard] activeChannelFilter órfão de outra empresa detectado no carregamento. Resetando filtros...',
    '[ChatDashboard] selectedChannelFilters com canais órfãos detectado no carregamento. Resetando filtros...',
    '[chatStore] Filtro de canal órfão de outro tenant detectado. Higienizando para Todas as Caixas...',
    '[Supabase Cloud] Oscilação de rede detectada no servidor Supabase (Auth Refresh). Auto-recuperando em 3s...',
    '[Realtime Aux Channel] Canal secundário (contact_notes/appointments) indisponível; canal principal de mensagens permanece 100% ativo.'
  ];

  for (const msg of routineSelfHealingLogs) {
    assert.equal(
      shouldSuppressLogNoise({ level: 'warn', message: msg }),
      true,
      `Routine self-healing log must be suppressed: ${msg}`
    );
  }

  const actionableErrorsMustRemain = [
    '[RealtimePublisher/Supabase] Falha ao publicar evento no canal',
    '[Realtime] Canal realtime_labels retornou CHANNEL_ERROR',
    '[ChatDashboard] Uncaught TypeError: Cannot read properties of undefined',
    '[Supabase Cloud] HTTP 500 Internal Server Error querying messages'
  ];

  for (const msg of actionableErrorsMustRemain) {
    assert.equal(
      shouldSuppressLogNoise({ level: 'error', message: msg }),
      false,
      `Actionable error MUST NOT be suppressed: ${msg}`
    );
  }

  // Also verify GET /api/v1/system/logs/recent filters out legacy persisted self-healing rows from system_logs
  const tenantId = '9057ca36-0b29-4fe5-89fb-be5e13387030';
  const nowIso = new Date().toISOString();
  const db = createMockSupabase({
    companies: [{ id: tenantId, name: 'Burguer Plus', global_api_key: 'bp-noise-key' }],
    system_logs: [
      ...routineSelfHealingLogs.map((msg, idx) => ({
        id: `legacy-noise-${idx}`,
        type: 'Frontend Warning',
        level: 'warn',
        message: msg,
        tenant_id: tenantId,
        payload: { source: 'frontend', log_source: 'Console (Frontend)' },
        created_at: nowIso
      })),
      {
        id: 'real-fe-err',
        type: 'Frontend Error',
        level: 'error',
        message: '[Realtime] Canal realtime_labels retornou CHANNEL_ERROR',
        tenant_id: tenantId,
        payload: { source: 'frontend', log_source: 'Console (Frontend)' },
        created_at: nowIso
      }
    ]
  });

  const app = express();
  app.use('/api/v1/system/logs', createSystemLoggerRouter({ supabaseClient: db }));
  const baseUrl = await startTestApp(t, app);

  const res = await fetch(`${baseUrl}/api/v1/system/logs/recent?tenantId=${tenantId}`, {
    headers: { 'x-api-key': 'bp-noise-key' }
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.logs.length, 1);
  assert.equal(body.logs[0].id, 'real-fe-err');
});

test('16. /api/v1/instances/:instanceId/invoke degrades profilePictureUrl/fetchStatus privacy & missing-photo errors (not-authorized 401/403, item-not-found 404, forbidden, bad-request, timeout) to HTTP 200 { ok: true, result: null, skipped: true, reason: "privacy_or_no_photo" } with 0 errorBuffer entries, suppresses legacy profilePictureUrl WABIZ_XMPP_FORBIDDEN rows, and still logs real WABIZ_FORBIDDEN_NON_BUSINESS & non-profilePictureUrl WABIZ_XMPP_FORBIDDEN', async (t) => {
  resetSystemLoggerForTests();

  const tenantId = '9057ca36-0b29-4fe5-89fb-be5e13387030';
  const instProdId = '9ab9d8fa-d8d8-4d2f-9ad6-a56a21f311b8';
  const instApiKey = 'prod-c-inst-secret-key';

  const db = createMockSupabase({
    companies: [{ id: tenantId, name: 'Burguer Plus', global_api_key: 'bp-global-key-16', settings: {} }],
    whatsapp_instances: [
      {
        id: instProdId,
        tenant_id: tenantId,
        api_key: instApiKey,
        status: 'connected',
        display_name: 'Burguer Plus Principal',
        settings: { chat_enabled: true }
      }
    ],
    wa_auth_credentials: [
      {
        instance_id: instProdId,
        creds_data: { platform: 'iphone', me: { id: '5511943216659:1@s.whatsapp.net' } }
      }
    ]
  });

  let nextProfilePicError = null;
  let nextFetchStatusError = null;
  let nextOnWhatsAppError = null;

  const mockSock = {
    user: { id: '5511943216659:1@s.whatsapp.net' },
    authState: { creds: { platform: 'iphone', me: { id: '5511943216659:1@s.whatsapp.net' } } },
    ws: { isOpen: true, readyState: 1 },
    async profilePictureUrl(jid) {
      if (nextProfilePicError) {
        const err = nextProfilePicError;
        nextProfilePicError = null;
        throw err;
      }
      return `https://pps.whatsapp.net/v/${encodeURIComponent(jid)}.jpg`;
    },
    async fetchStatus(jid) {
      if (nextFetchStatusError) {
        const err = nextFetchStatusError;
        nextFetchStatusError = null;
        throw err;
      }
      return [{ id: jid, status: 'Disponível' }];
    },
    async onWhatsApp(jid) {
      if (nextOnWhatsAppError) {
        const err = nextOnWhatsAppError;
        nextOnWhatsAppError = null;
        throw err;
      }
      return [{ jid, exists: true }];
    },
    async updateBussinesProfile() {
      const err = new Error('forbidden');
      err.data = 403;
      throw err;
    },
    async groupParticipantsUpdate() {
      const err = new Error('not-authorized');
      err.data = 403;
      throw err;
    }
  };

  const origFrom = sharedSupabase.from;
  sharedSupabase.from = db.from.bind(db);
  sessionManager.sessions.set(instProdId, { sock: mockSock, tenantId });

  t.after(() => {
    sessionManager.sessions.delete(instProdId);
    sharedSupabase.from = origFrom;
  });

  const app = express();
  app.use(express.json());
  app.use('/api/v1', instancesRouter);
  app.use('/api/v1/system/logs', createSystemLoggerRouter({ supabaseClient: db }));
  const baseUrl = await startTestApp(t, app);

  const invoke = async (method, args = []) => {
    const res = await fetch(`${baseUrl}/api/v1/instances/${instProdId}/invoke`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-tenant-id': tenantId,
        apikey: instApiKey
      },
      body: JSON.stringify({ method, args })
    });
    return { status: res.status, body: await res.json() };
  };

  // A) All normal WhatsApp contact privacy / missing-avatar rejections on `profilePictureUrl` -> HTTP 200 `{ ok: true, result: null, skipped: true, reason: 'privacy_or_no_photo' }` + 0 errorBuffer entries
  const privacyErrors = [
    Object.assign(new Error('not-authorized'), { data: 401 }),
    Object.assign(new Error('not-authorized'), { data: 403 }),
    Object.assign(new Error('item-not-found'), { data: 404 }),
    Object.assign(new Error('forbidden'), { output: { statusCode: 403 } }),
    Object.assign(new Error('bad-request'), { data: 400 }),
    new Error('no-profile-picture'),
    Object.assign(new Error('Timed Out'), { output: { statusCode: 408 } })
  ];

  for (const simulatedErr of privacyErrors) {
    nextProfilePicError = simulatedErr;
    const outcome = await invoke('profilePictureUrl', ['5511988887777@s.whatsapp.net', 'image']);
    assert.equal(outcome.status, 200);
    assert.equal(outcome.body.ok, true);
    assert.equal(outcome.body.result, null);
    assert.equal(outcome.body.skipped, true);
    assert.equal(outcome.body.reason, 'privacy_or_no_photo');
  }

  // B) `fetchStatus` throwing `not-authorized` (403) and `item-not-found` (404) -> HTTP 200 `{ ok: true, result: null, skipped: true, reason: 'privacy_or_no_photo' }`
  for (const statusErr of [
    Object.assign(new Error('not-authorized'), { data: 403 }),
    Object.assign(new Error('item-not-found'), { data: 404 })
  ]) {
    nextFetchStatusError = statusErr;
    const outcome = await invoke('fetchStatus', ['5511988887777@s.whatsapp.net']);
    assert.equal(outcome.status, 200);
    assert.equal(outcome.body.ok, true);
    assert.equal(outcome.body.result, null);
    assert.equal(outcome.body.skipped, true);
    assert.equal(outcome.body.reason, 'privacy_or_no_photo');
  }

  // C) `onWhatsApp` throwing `bad-request` (400) -> HTTP 200 `{ ok: true, result: [], skipped: true }`
  nextOnWhatsAppError = Object.assign(new Error('bad-request'), { data: 400 });
  const onWaGraceful = await invoke('onWhatsApp', ['invalid-lid@lid']);
  assert.equal(onWaGraceful.status, 200);
  assert.equal(onWaGraceful.body.ok, true);
  assert.deepEqual(onWaGraceful.body.result, []);
  assert.equal(onWaGraceful.body.skipped, true);

  // D) Normal `profilePictureUrl` when contact HAS a public photo still returns `{ ok: true, result: <url> }`
  const okPic = await invoke('profilePictureUrl', ['5511977776666@s.whatsapp.net', 'image']);
  assert.equal(okPic.status, 200);
  assert.equal(okPic.body.ok, true);
  assert.match(String(okPic.body.result), /^https:\/\/pps\.whatsapp\.net\/v\//);

  // D2) Remote avatar IQ timeout (`TIMEOUT_RAW_profilePictureUrl`) & offline socket also degrade cleanly to `{ ok: true, result: null, skipped: true, reason: 'privacy_or_no_photo' }` with 0 errors
  const timeoutPicOutcome = await handleBaileysSocketMethodInvoke({
    instanceId: instProdId,
    tenantId,
    method: 'profilePictureUrl',
    args: ['12345678901234@lid', 'image'],
    sock: {
      profilePictureUrl() {
        return new Promise(() => {});
      }
    },
    logger: StructuredLogger,
    withTimeoutFn: (_promise, _ms, label) =>
      Promise.reject(new Error(`TIMEOUT_${label} (6000ms)`))
  });
  assert.equal(timeoutPicOutcome.httpStatus, 200);
  assert.deepEqual(timeoutPicOutcome.body, {
    ok: true,
    result: null,
    skipped: true,
    reason: 'privacy_or_no_photo'
  });

  sessionManager.sessions.delete(instProdId);
  const offlinePic = await invoke('profilePictureUrl', ['5511977776666@s.whatsapp.net', 'image']);
  assert.equal(offlinePic.status, 200);
  assert.equal(offlinePic.body.ok, true);
  assert.equal(offlinePic.body.result, null);
  assert.equal(offlinePic.body.skipped, true);
  assert.equal(offlinePic.body.reason, 'privacy_or_no_photo');
  sessionManager.sessions.set(instProdId, { sock: mockSock, tenantId });

  // Verify ZERO errors/warnings were emitted into `errorBuffer` or `system_logs` across all contact lookups!
  assert.equal(
    errorBuffer.length,
    0,
    `Expected 0 errorBuffer entries after privacy/no-photo profilePictureUrl & fetchStatus calls, got ${errorBuffer.length}`
  );
  assert.equal(db.state.system_logs.length, 0);

  // D3) Genuine JS programming bug (`TypeError`) inside `profilePictureUrl` MUST NOT be masked as privacy_or_no_photo
  nextProfilePicError = new TypeError('sock.query is not a function');
  const bugPic = await invoke('profilePictureUrl', ['5511988887777@s.whatsapp.net', 'image']);
  assert.equal(bugPic.body.ok, false);
  assert.equal(bugPic.body.code, 'BAILEYS_SOCKET_INVOKE_ERROR');
  assert.ok(
    errorBuffer.some((e) => e.code === 'BAILEYS_SOCKET_INVOKE_ERROR' && e.message.includes('sock.query is not a function'))
  );

  // E) Real `WABIZ_FORBIDDEN_NON_BUSINESS` on `updateBusinessProfile` IS STILL logged into `errorBuffer`!
  const bizForbidden = await invoke('updateBusinessProfile', [
    { description: 'Tentativa em chip pessoal', address: 'Rua Teste, 100' }
  ]);
  assert.equal(bizForbidden.status, 200);
  assert.equal(bizForbidden.body.ok, false);
  assert.equal(bizForbidden.body.code, 'WABIZ_FORBIDDEN_NON_BUSINESS');
  assert.ok(
    errorBuffer.some((e) => e.code === 'WABIZ_FORBIDDEN_NON_BUSINESS'),
    'Real WABIZ_FORBIDDEN_NON_BUSINESS on updateBusinessProfile MUST still be logged'
  );

  // F) Non-`profilePictureUrl` raw socket error (`groupParticipantsUpdate` throwing `not-authorized` 403) IS STILL logged as `WABIZ_XMPP_FORBIDDEN`!
  const groupForbidden = await invoke('groupParticipantsUpdate', [
    '120363000000000000@g.us',
    ['5511988887777@s.whatsapp.net'],
    'promote'
  ]);
  assert.equal(groupForbidden.status, 200);
  assert.equal(groupForbidden.body.ok, false);
  assert.equal(groupForbidden.body.code, 'WABIZ_XMPP_FORBIDDEN');
  assert.ok(
    errorBuffer.some(
      (e) => e.code === 'WABIZ_XMPP_FORBIDDEN' && e.message.includes('"groupParticipantsUpdate"')
    ),
    'Non-profilePictureUrl WABIZ_XMPP_FORBIDDEN MUST still be logged'
  );

  // G) `noisePolicy.shouldSuppressLogNoise` & `/api/v1/system/logs/recent` suppress legacy persisted `profilePictureUrl` privacy rows (even with `code: "WABIZ_XMPP_FORBIDDEN"`), while NEVER suppressing `WABIZ_FORBIDDEN_NON_BUSINESS` or non-`profilePictureUrl` `WABIZ_XMPP_FORBIDDEN`
  assert.equal(
    shouldSuppressLogNoise({
      level: 'error',
      code: 'WABIZ_XMPP_FORBIDDEN',
      subsystem: SUBSYSTEMS.BAILEYS_XMPP,
      message:
        '[API Gateway / Invoke] Erro no método socket "profilePictureUrl" para instância 9ab9d8fa-d8d8-4d2f-9ad6-a56a21f311b8: not-authorized'
    }),
    true
  );
  assert.equal(
    shouldSuppressLogNoise({
      level: 'error',
      code: 'BAILEYS_SOCKET_INVOKE_ERROR',
      subsystem: SUBSYSTEMS.BAILEYS_XMPP,
      message:
        '[PRODUCTION][PROD-C][BAILEYS_XMPP] [API Gateway / Invoke] Erro no método socket "profilePictureUrl" para instância 9ab9d8fa-d8d8-4d2f-9ad6-a56a21f311b8: item-not-found'
    }),
    true
  );
  assert.equal(
    shouldSuppressLogNoise({
      level: 'error',
      code: 'WABIZ_XMPP_FORBIDDEN',
      subsystem: SUBSYSTEMS.BAILEYS_XMPP,
      message:
        '[API Gateway / Invoke] Erro no método socket "profilePictureUrl" para instância 9ab9d8fa-d8d8-4d2f-9ad6-a56a21f311b8: forbidden'
    }),
    true
  );
  assert.equal(
    shouldSuppressLogNoise({
      level: 'error',
      code: '',
      subsystem: SUBSYSTEMS.BAILEYS_XMPP,
      message:
        '[API Gateway / Invoke] Erro no método socket "profilePictureUrl" para instância 9ab9d8fa-d8d8-4d2f-9ad6-a56a21f311b8: not-authorized'
    }),
    true
  );
  assert.equal(
    shouldSuppressLogNoise({
      level: 'error',
      code: 'BAILEYS_SOCKET_INVOKE_ERROR',
      subsystem: SUBSYSTEMS.BAILEYS_XMPP,
      message:
        '[API Gateway / Invoke] Erro no método socket "profilePictureUrl" para instância 9ab9d8fa-d8d8-4d2f-9ad6-a56a21f311b8: sock.query is not a function'
    }),
    false
  );

  // Must NEVER suppress `WABIZ_FORBIDDEN_NON_BUSINESS` or non-`profilePictureUrl` `WABIZ_XMPP_FORBIDDEN`
  assert.equal(
    shouldSuppressLogNoise({
      level: 'error',
      code: 'WABIZ_FORBIDDEN_NON_BUSINESS',
      subsystem: SUBSYSTEMS.BAILEYS_XMPP,
      message:
        '[Baileys/w:biz] Dados salvos no ChatBoot, porém o WhatsApp recusou atualizar o Perfil Comercial na Meta (forbidden)'
    }),
    false
  );
  assert.equal(
    shouldSuppressLogNoise({
      level: 'error',
      code: 'WABIZ_FORBIDDEN_NON_BUSINESS',
      subsystem: SUBSYSTEMS.BAILEYS_XMPP,
      message:
        '[API Gateway / Invoke] Erro no método socket "profilePictureUrl" para instância 9ab9d8fa-d8d8-4d2f-9ad6-a56a21f311b8: forbidden'
    }),
    false
  );
  assert.equal(
    shouldSuppressLogNoise({
      level: 'error',
      code: 'WABIZ_XMPP_FORBIDDEN',
      subsystem: SUBSYSTEMS.BAILEYS_XMPP,
      message:
        '[API Gateway / Invoke] Erro no método socket "groupParticipantsUpdate" para instância 9ab9d8fa-d8d8-4d2f-9ad6-a56a21f311b8: not-authorized'
    }),
    false
  );
  assert.equal(
    shouldSuppressLogNoise({
      level: 'error',
      code: 'WABIZ_XMPP_FORBIDDEN',
      subsystem: SUBSYSTEMS.BAILEYS_XMPP,
      message:
        '[API Gateway / Invoke] Erro no método socket "productCreate" para instância 9ab9d8fa-d8d8-4d2f-9ad6-a56a21f311b8: forbidden'
    }),
    false
  );

  // Legacy persisted DB row in `system_logs` for `profilePictureUrl` `WABIZ_XMPP_FORBIDDEN` is filtered out by GET /api/v1/system/logs/recent
  resetSystemLoggerForTests();
  const nowIso = new Date().toISOString();
  db.state.system_logs = [
    {
      id: 'legacy-prod-c-ppu-8x',
      type: 'Backend Error',
      level: 'error',
      message:
        '[API Gateway / Invoke] Erro no método socket "profilePictureUrl" para instância 9ab9d8fa-d8d8-4d2f-9ad6-a56a21f311b8: not-authorized',
      tenant_id: tenantId,
      company_id: tenantId,
      payload: {
        subsystem: 'BAILEYS_XMPP',
        code: 'WABIZ_XMPP_FORBIDDEN',
        httpStatus: 403,
        count: 8,
        occurrences: 8,
        details: { method: 'profilePictureUrl', rawError: 'not-authorized' }
      },
      created_at: nowIso
    },
    {
      id: 'legacy-fe-echo-ppu',
      type: 'Frontend Error',
      level: 'error',
      message:
        '[WABIZ_XMPP_FORBIDDEN] POST /api/v1/instances/9ab9d8fa-d8d8-4d2f-9ad6-a56a21f311b8/invoke: not-authorized',
      tenant_id: tenantId,
      company_id: tenantId,
      payload: {
        source: 'frontend',
        subsystem: 'BAILEYS_XMPP',
        code: 'WABIZ_XMPP_FORBIDDEN',
        httpStatus: 200,
        method: 'POST',
        details: {
          method: 'POST',
          payload: { method: 'profilePictureUrl', args: ['5511988887777@s.whatsapp.net', 'image'] },
          response: { ok: false, code: 'WABIZ_XMPP_FORBIDDEN', error: 'not-authorized', method: 'profilePictureUrl' }
        }
      },
      created_at: nowIso
    },
    {
      id: 'real-wabiz-non-business-row',
      type: 'Action Required Error',
      level: 'error',
      message:
        '[Baileys/w:biz] Dados salvos no ChatBoot, porém o WhatsApp recusou atualizar o Perfil Comercial na Meta (forbidden)',
      tenant_id: tenantId,
      company_id: tenantId,
      payload: {
        subsystem: 'BAILEYS_XMPP',
        code: 'WABIZ_FORBIDDEN_NON_BUSINESS',
        httpStatus: 403,
        requiresAction: true
      },
      created_at: nowIso
    }
  ];

  const recentRes = await fetch(`${baseUrl}/api/v1/system/logs/recent?tenantId=${tenantId}`, {
    headers: { 'x-api-key': 'bp-global-key-16' }
  });
  assert.equal(recentRes.status, 200);
  const recentBody = await recentRes.json();
  assert.equal(recentBody.logs.length, 1);
  assert.equal(recentBody.logs[0].id, 'real-wabiz-non-business-row');
  assert.equal(recentBody.logs[0].code, 'WABIZ_FORBIDDEN_NON_BUSINESS');
});
