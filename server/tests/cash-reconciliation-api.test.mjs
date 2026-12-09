import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import { createCashReconciliationRouter } from '../src/api-gateway/cash-reconciliation.js';
import { PDV_API_CONFIG_RULE_PATTERN } from '../../src/utils/cashPdvApiHelper.mjs';
import { filterVisibleFormulaRules } from '../../src/utils/cashFilePasswordHelper.mjs';

const SAMPLE_TXT_PDV = `BURGUER PLUS
========================================
MOVIMENTO FECHADO: 
INICIO.: 08/12/2026 08:00:00
FIM ...: 08/12/2026 23:00:00
OPERADOR: MARCELA
========================================
VENDAS NO GERAL.......: 1.500,00
OUTROS TOTAIS
CONSUMO INTERNO.........: 50,00
ENTRADAS NO TOTAL
FUNDO DE CAIXA AUTO DIA ANTERIOR TURNO 1: 200,00
SAIDAS NO TOTAL                 VALOR R$
SANGRIA CX. RET                   300,00
----------------------------------------
TOTAL GERAL.........: 300,00
SALDO DINHEIRO... R$    100,00`;

const SAMPLE_SUMMARY_TXT = `BURGUER PLUS
FECHAMENTO DE CAIXA 08/12/2026
OPERADOR: MARCELA
FATURAMENTO LIQUIDO......: 1.500,00
CAIXA / DESCONTOS
Dinheiro..................: 400,00
PIX.......................: 500,00
Cartao....................: 600,00`;

function createFakeSupabase({
  companies = [],
  tenants = [],
  tenantUsers = [],
  authUsersByToken = {},
  onBeforeSessionUpdate = null,
  rules = [],
  sessions = [],
  files = [],
  items = []
} = {}) {
  let seq = 1;
  const db = {
    companies: [...companies],
    tenants: [...tenants],
    tenant_users: [...tenantUsers],
    cash_reconciliation_rules: [...rules],
    cash_reconciliation_sessions: [...sessions],
    cash_reconciliation_files: [...files],
    cash_reconciliation_items: [...items]
  };

  const matchFilters = (row, filters) =>
    filters.every((f) => {
      const val = row?.[f.col];
      if (f.op === 'eq') return val === f.val;
      if (f.op === 'neq') return val !== f.val;
      if (f.op === 'is') return val === f.val;
      if (f.op === 'in') return Array.isArray(f.val) && f.val.includes(val);
      return true;
    });

  const applyOrders = (rows, orders) => {
    if (!orders.length) return rows;
    return [...rows].sort((a, b) => {
      for (const ord of orders) {
        const av = a?.[ord.col] ?? '';
        const bv = b?.[ord.col] ?? '';
        if (av === bv) continue;
        const cmp = String(av).localeCompare(String(bv));
        return ord.ascending ? cmp : -cmp;
      }
      return 0;
    });
  };

  const makeBuilder = (tableName) => {
    const state = {
      op: 'select',
      filters: [],
      orders: [],
      limitVal: null,
      payload: null,
      singleMode: null
    };

    const exec = async () => {
      const rows = db[tableName] || [];
      if (state.op === 'select') {
        let out = applyOrders(rows.filter((r) => matchFilters(r, state.filters)), state.orders);
        if (state.limitVal !== null) out = out.slice(0, state.limitVal);
        if (state.singleMode === 'single' || state.singleMode === 'maybeSingle') {
          return { data: out[0] || null, error: null };
        }
        return { data: out, error: null };
      }

      if (state.op === 'insert') {
        const arr = Array.isArray(state.payload) ? state.payload : [state.payload];
        const inserted = arr.map((item) => {
          const rec = {
            id: item.id || `${tableName}-${seq++}`,
            created_at: item.created_at || new Date().toISOString(),
            updated_at: item.updated_at || new Date().toISOString(),
            ...item
          };
          rows.push(rec);
          return rec;
        });
        if (state.singleMode === 'single' || state.singleMode === 'maybeSingle') {
          return { data: inserted[0] || null, error: null };
        }
        return { data: inserted, error: null };
      }

      if (state.op === 'update') {
        if (tableName === 'cash_reconciliation_sessions' && typeof onBeforeSessionUpdate === 'function') {
          await onBeforeSessionUpdate(rows, state.filters);
        }
        const updated = [];
        for (let i = 0; i < rows.length; i++) {
          if (matchFilters(rows[i], state.filters)) {
            rows[i] = { ...rows[i], ...state.payload, updated_at: new Date().toISOString() };
            updated.push(rows[i]);
          }
        }
        if (state.singleMode === 'single' || state.singleMode === 'maybeSingle') {
          return { data: updated[0] || null, error: null };
        }
        return { data: updated, error: null };
      }

      if (state.op === 'delete') {
        const remaining = [];
        const deleted = [];
        for (const r of rows) {
          if (matchFilters(r, state.filters)) deleted.push(r);
          else remaining.push(r);
        }
        db[tableName] = remaining;
        return { data: deleted, error: null };
      }

      return { data: null, error: null };
    };

    const builder = {
      select() { return builder; },
      insert(payload) { state.op = 'insert'; state.payload = payload; return builder; },
      update(payload) { state.op = 'update'; state.payload = payload; return builder; },
      delete() { state.op = 'delete'; return builder; },
      eq(col, val) { state.filters.push({ op: 'eq', col, val }); return builder; },
      neq(col, val) { state.filters.push({ op: 'neq', col, val }); return builder; },
      is(col, val) { state.filters.push({ op: 'is', col, val }); return builder; },
      in(col, val) { state.filters.push({ op: 'in', col, val }); return builder; },
      or() { return builder; },
      order(col, opts = {}) { state.orders.push({ col, ascending: opts.ascending !== false }); return builder; },
      limit(n) { state.limitVal = n; return builder; },
      single() { state.singleMode = 'single'; return exec(); },
      maybeSingle() { state.singleMode = 'maybeSingle'; return exec(); },
      then(resolve, reject) { return exec().then(resolve, reject); }
    };
    return builder;
  };

  return {
    db,
    auth: {
      async getUser(jwt) {
        const user = authUsersByToken[jwt];
        return user ? { data: { user }, error: null } : { data: { user: null }, error: { message: 'Invalid JWT' } };
      }
    },
    from(tableName) {
      return makeBuilder(tableName);
    }
  };
}

async function listenApp(t, supabaseClient) {
  const app = express();
  app.use(express.json({ limit: '50mb' }));
  app.use('/api/v1/cash-reconciliation', createCashReconciliationRouter({ supabaseClient }));
  const server = http.createServer(app);
  server.keepAliveTimeout = 1;
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await new Promise((resolve) => setTimeout(resolve, 25));
  });
  return `http://127.0.0.1:${server.address().port}/api/v1/cash-reconciliation`;
}

test('API PDV /health, /ingest (JSON + Multipart híbrido), proteção caixa fechado, multi-tenant 403 e consulta por CNPJ', async (t) => {
  const tenantAId = '11111111-1111-1111-1111-111111111111';
  const tenantBId = '22222222-2222-2222-2222-222222222222';
  const keyA = 'xpt_cash_live_tenant_a_secret_key';
  const keyB = 'xpt_cash_live_tenant_b_secret_key';

  const fakeSb = createFakeSupabase({
    companies: [
      { id: tenantAId, name: 'Burguer Plus', settings: { cnpj: '39.768.487/0001-77' } },
      { id: tenantBId, name: 'Outra Loja', settings: { cnpj: '11.222.333/0001-81' } }
    ],
    rules: [
      {
        id: 'rule-api-a',
        tenant_id: tenantAId,
        rule_type: 'engine_setting',
        pattern: PDV_API_CONFIG_RULE_PATTERN,
        target_value: JSON.stringify({ enabled: true, key: keyA }),
        is_active: true
      },
      {
        id: 'rule-api-b',
        tenant_id: tenantBId,
        rule_type: 'engine_setting',
        pattern: PDV_API_CONFIG_RULE_PATTERN,
        target_value: JSON.stringify({ enabled: true, key: keyB }),
        is_active: true
      }
    ]
  });

  const baseUrl = await listenApp(t, fakeSb);

  // 1. Health check
  const healthRes = await fetch(`${baseUrl}/health`);
  assert.equal(healthRes.status, 200);
  const healthJson = await healthRes.json();
  assert.equal(healthJson.ok, true);

  // 2. Sem API Key -> 401
  const noAuthRes = await fetch(`${baseUrl}/ingest`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ cnpj: '39768487000177', files: [] })
  });
  assert.equal(noAuthRes.status, 401);

  // 3. CNPJ inválido -> 400 INVALID_CNPJ
  const badCnpjRes = await fetch(`${baseUrl}/ingest`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-api-key': keyA },
    body: JSON.stringify({ cnpj: '00000000000000', files: [{ fileName: 'a.txt', contentText: 'abc' }] })
  });
  assert.equal(badCnpjRes.status, 400);
  const badCnpjJson = await badCnpjRes.json();
  assert.equal(badCnpjJson.error_code, 'INVALID_CNPJ');

  // 4. Chave A tentando enviar/consultar CNPJ de Empresa B -> 403
  const crossTenantRes = await fetch(`${baseUrl}/ingest`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-api-key': keyA },
    body: JSON.stringify({
      cnpj: '11222333000181',
      files: [{ fileName: 'fechamento.txt', contentText: SAMPLE_TXT_PDV }]
    })
  });
  assert.equal(crossTenantRes.status, 403);

  const crossReadRes = await fetch(`${baseUrl}/by-cnpj/11222333000181`, {
    headers: { 'x-api-key': keyA }
  });
  assert.equal(crossReadRes.status, 403);

  // 5. Envio JSON (cria rascunho no CNPJ 39768487000177 -> 201)
  const createRes = await fetch(`${baseUrl}/ingest`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-api-key': keyA },
    body: JSON.stringify({
      cnpj: '39.768.487/0001-77',
      operator_name: 'MARCELA',
      files: [
        { fileName: 'MovimentoCaixa.txt', contentText: SAMPLE_TXT_PDV }
      ]
    })
  });
  assert.equal(createRes.status, 201);
  const createJson = await createRes.json();
  assert.equal(createJson.ok, true);
  assert.equal(createJson.action, 'created');
  assert.equal(createJson.cnpj, '39768487000177');
  assert.equal(createJson.reference_date, '2026-12-08');
  // Review Critical #2: checklist deve refletir métricas reais do assessCashReportCompleteness
  assert.ok(createJson.checklist.expectedCount > 0);
  assert.ok(createJson.checklist.completedCount >= 1);
  assert.ok(createJson.checklist.score > 0);
  assert.ok(Array.isArray(createJson.checklist.missingReports) && createJson.checklist.missingReports.length > 0);

  const createdSessId = createJson.session_id;
  // Simula operador anexando manualmente um OFX nesse rascunho antes do 2º envio do PDV
  const draftInDb = fakeSb.db.cash_reconciliation_sessions.find((s) => s.id === createdSessId);
  draftInDb.reconciled_summary.parsedFilesSnapshot.push({
    fileName: 'Extrato_C6_Manual.ofx',
    fileType: 'extrato_ofx',
    status: 'ok',
    periodStart: '2026-12-08',
    periodEnd: '2026-12-08',
    rows: [],
    summary: {}
  });

  // 6. Envio incremental via multipart/form-data mescla no rascunho e preserva OFX -> 200
  const form = new FormData();
  form.append('cnpj', '39768487000177');
  form.append('files', new Blob([SAMPLE_SUMMARY_TXT], { type: 'text/plain' }), 'FechamentoResumo.txt');

  const mergeRes = await fetch(`${baseUrl}/ingest`, {
    method: 'POST',
    headers: { 'x-api-key': keyA },
    body: form
  });
  assert.equal(mergeRes.status, 200);
  const mergeJson = await mergeRes.json();
  assert.equal(mergeJson.action, 'merged');
  assert.equal(mergeJson.session_id, createdSessId);

  const updatedDraftInDb = fakeSb.db.cash_reconciliation_sessions.find((s) => s.id === createdSessId);
  const mergedSnapshotTypes = updatedDraftInDb.reconciled_summary.parsedFilesSnapshot.map((f) => f.fileType);
  assert.ok(mergedSnapshotTypes.includes('fechamento_txt'));
  assert.ok(mergedSnapshotTypes.includes('fechamento_resumo_txt'));
  assert.ok(mergedSnapshotTypes.includes('extrato_ofx'), 'OFX manual deve ser preservado após merge');

  // 7. Fecha a sessão e envia novamente -> cria novo Rascunho separado sem alterar sessão fechada
  updatedDraftInDb.status = 'balanced';
  updatedDraftInDb.closed_at = '2026-12-08T23:55:00Z';

  const parallelRes = await fetch(`${baseUrl}/ingest`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-api-key': keyA },
    body: JSON.stringify({
      cnpj: '39768487000177',
      reference_date: '2026-12-08',
      files: [{ fileName: 'MovimentoCaixa_Turno2.txt', contentText: SAMPLE_TXT_PDV }]
    })
  });
  assert.equal(parallelRes.status, 201);
  const parallelJson = await parallelRes.json();
  assert.equal(parallelJson.action, 'created_new_draft_alongside_closed');
  assert.notEqual(parallelJson.session_id, createdSessId);
  assert.equal(
    fakeSb.db.cash_reconciliation_sessions.find((s) => s.id === createdSessId)?.closed_at,
    '2026-12-08T23:55:00Z'
  );

  // 8. Lote 100% ilegível / vazio -> 422
  const invalidBatchRes = await fetch(`${baseUrl}/ingest`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-api-key': keyA },
    body: JSON.stringify({
      cnpj: '39768487000177',
      files: [{ fileName: 'lixo.dat', contentBase64: Buffer.from('corrupt-bytes').toString('base64') }]
    })
  });
  assert.equal(invalidBatchRes.status, 422);

  // 9. Consulta pelo CNPJ (GET /by-cnpj/:cnpj e GET /checklist/:cnpj)
  const listRes = await fetch(`${baseUrl}/by-cnpj/39768487000177?include_files=true`, {
    headers: { 'x-api-key': keyA }
  });
  assert.equal(listRes.status, 200);
  const listJson = await listRes.json();
  assert.equal(listJson.ok, true);
  assert.equal(listJson.cnpj, '39768487000177');
  assert.equal(listJson.records.length, 2);
  assert.ok(Array.isArray(listJson.records[0].parsedFilesSnapshot));

  const checklistRes = await fetch(`${baseUrl}/checklist/39768487000177?date=2026-12-08`, {
    headers: { 'x-api-key': keyA }
  });
  assert.equal(checklistRes.status, 200);
  const checklistJson = await checklistRes.json();
  assert.equal(checklistJson.ok, true);
  assert.equal(checklistJson.cnpj, '39768487000177');
  assert.ok(checklistJson.expected_count > 0);
  assert.ok(checklistJson.completed_count >= 1);
  assert.ok(checklistJson.checklist_score > 0);
  assert.ok(Array.isArray(checklistJson.missing_reports) && checklistJson.missing_reports.length > 0);

  // 10. Regra pdv_api:config segue oculta em filterVisibleFormulaRules
  assert.equal(filterVisibleFormulaRules(fakeSb.db.cash_reconciliation_rules).length, 0);
});

test('Segurança crítica: VITE_EVOLUTION_GLOBAL_API_KEY NUNCA concede acesso, JWT autentica frontend mesmo com API pausada e mod-11/concorrência/falha parcial funcionam', async (t) => {
  const XLSX = await import('xlsx');
  const XLSXLib = XLSX.default || XLSX;
  const wb = XLSXLib.utils.book_new();
  const ws = XLSXLib.utils.aoa_to_sheet([
    ['Codigo', 'Produto', 'Qtd', 'Valor Unit.', 'Total', 'Pedido', 'Modulo', 'Hora', 'Garcom'],
    ['001', 'BURGUER TESTE', 1, '45,00', '45,00', '10', 'MESA', '19:10:00', 'CARLOS']
  ]);
  XLSXLib.utils.book_append_sheet(wb, ws, 'Itens');
  const xlsxBuf = XLSXLib.write(wb, { type: 'buffer', bookType: 'xlsx' });

  const prevViteGlobal = process.env.VITE_EVOLUTION_GLOBAL_API_KEY;
  process.env.VITE_EVOLUTION_GLOBAL_API_KEY = 'exposed_frontend_vite_key_abc';
  t.after(() => {
    if (prevViteGlobal === undefined) delete process.env.VITE_EVOLUTION_GLOBAL_API_KEY;
    else process.env.VITE_EVOLUTION_GLOBAL_API_KEY = prevViteGlobal;
  });

  const tenantId = '33333333-3333-3333-3333-333333333333';
  const apiKey = 'xpt_cash_live_paused_store_key';
  let simulateConcurrentClose = false;

  const fakeSb = createFakeSupabase({
    companies: [
      { id: tenantId, name: 'Burguer Mod11', email: 'dono@mod11.com', settings: { cnpj: '39.768.487/0001-92' } }
    ],
    authUsersByToken: {
      jwt_owner_token: { id: 'u1', email: 'dono@mod11.com' },
      jwt_intruder_token: { id: 'u2', email: 'intruso@outraloja.com' }
    },
    rules: [
      {
        id: 'rule-mod11',
        tenant_id: tenantId,
        rule_type: 'engine_setting',
        pattern: PDV_API_CONFIG_RULE_PATTERN,
        target_value: JSON.stringify({ enabled: true, key: apiKey }),
        is_active: true
      }
    ],
    onBeforeSessionUpdate: (rows) => {
      if (simulateConcurrentClose) {
        for (const r of rows) {
          if (r.tenant_id === tenantId && r.status === 'draft') {
            r.status = 'balanced';
            r.closed_at = '2026-12-08T23:59:00Z';
          }
        }
      }
    }
  });

  const baseUrl = await listenApp(t, fakeSb);

  // Critical #1: VITE_EVOLUTION_GLOBAL_API_KEY rejeitada no ingest e by-cnpj
  const viteBypassIngest = await fetch(`${baseUrl}/ingest`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-api-key': 'exposed_frontend_vite_key_abc' },
    body: JSON.stringify({ cnpj: '39768487000192', files: [{ fileName: 'a.txt', contentText: SAMPLE_TXT_PDV }] })
  });
  assert.equal(viteBypassIngest.status, 401);

  const viteBypassRead = await fetch(`${baseUrl}/by-cnpj/39768487000192`, {
    headers: { 'x-api-key': 'exposed_frontend_vite_key_abc' }
  });
  assert.equal(viteBypassRead.status, 401);

  // Critical #3: dígito verificador mod-11 inválido não cadastrado retorna 400 INVALID_CNPJ (nunca 404)
  const badDvRes = await fetch(`${baseUrl}/ingest`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-api-key': apiKey },
    body: JSON.stringify({ cnpj: '39768487000170', files: [{ fileName: 'a.txt', contentText: SAMPLE_TXT_PDV }] })
  });
  assert.equal(badDvRes.status, 400);
  const badDvJson = await badDvRes.json();
  assert.equal(badDvJson.error_code, 'INVALID_CNPJ');

  // Important #6: reference_date calendário inválido retorna 400 INVALID_REFERENCE_DATE
  const badDateRes = await fetch(`${baseUrl}/ingest`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-api-key': apiKey },
    body: JSON.stringify({
      cnpj: '39768487000192',
      reference_date: '2026-02-31',
      files: [{ fileName: 'a.txt', contentText: SAMPLE_TXT_PDV }]
    })
  });
  assert.equal(badDateRes.status, 400);
  assert.equal((await badDateRes.json()).error_code, 'INVALID_REFERENCE_DATE');

  // Important #5 + Partial failure + XLSX via Data URI parametrizada
  const partialRes = await fetch(`${baseUrl}/ingest`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-api-key': apiKey },
    body: JSON.stringify({
      cnpj: '39768487000192',
      reference_date: '2026-12-08',
      files: [
        {
          fileName: 'Itens.xlsx',
          contentBase64: `data:application/vnd.openxmlformats-officedocument.spreadsheetml.sheet;charset=utf-8;base64,${xlsxBuf.toString('base64')}`
        },
        {
          fileName: 'Quebrado.xlsx',
          contentBase64: 'bad!@#base64'
        }
      ]
    })
  });
  assert.equal(partialRes.status, 201);
  const partialJson = await partialRes.json();
  assert.equal(partialJson.files.length, 2);
  assert.equal(partialJson.files[0].status, 'ok');
  assert.equal(partialJson.files[1].status, 'error');

  // Important #3: Se operador fechar o caixa concorrentemente durante merge, não sobrescreve o fechado (cria paralelo!)
  simulateConcurrentClose = true;
  const raceRes = await fetch(`${baseUrl}/ingest`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-api-key': apiKey },
    body: JSON.stringify({
      cnpj: '39768487000192',
      reference_date: '2026-12-08',
      files: [{ fileName: 'Mov.txt', contentText: SAMPLE_TXT_PDV }]
    })
  });
  assert.equal(raceRes.status, 201);
  const raceJson = await raceRes.json();
  assert.equal(raceJson.action, 'created_new_draft_alongside_closed');
  assert.notEqual(raceJson.session_id, partialJson.session_id);

  // Important #2: Pausa API externa e valida que JWT do dono consulta GET /by-cnpj enquanto intruso toma 403
  fakeSb.db.cash_reconciliation_rules[0].target_value = JSON.stringify({ enabled: false, key: apiKey });

  const jwtOwnerRes = await fetch(`${baseUrl}/by-cnpj/39768487000192`, {
    headers: {
      Authorization: 'Bearer jwt_owner_token',
      'x-tenant-id': tenantId
    }
  });
  assert.equal(jwtOwnerRes.status, 200);

  const jwtIntruderRes = await fetch(`${baseUrl}/by-cnpj/39768487000192`, {
    headers: {
      Authorization: 'Bearer jwt_intruder_token',
      'x-tenant-id': tenantId
    }
  });
  assert.equal(jwtIntruderRes.status, 403);
});

test('API PDV suporta dry_run=true sem gravar no banco, serializa envios concorrentes, mescla rascunho aberto nao-draft e enriquece /checklist', async (t) => {
  const tenantId = 'tenant-hardening';
  const apiKey = 'xpt_cash_live_hardening_001';
  const fakeSb = createFakeSupabase({
    companies: [{ id: tenantId, name: 'Burguer Plus Hardening', settings: { cnpj: '39768487000192' } }],
    rules: [
      {
        id: 'r-api',
        tenant_id: tenantId,
        rule_type: 'engine_setting',
        pattern: PDV_API_CONFIG_RULE_PATTERN,
        target_value: JSON.stringify({ enabled: true, key: apiKey }),
        is_active: true
      }
    ],
    sessions: [
      {
        id: 'open-surplus-sess',
        tenant_id: tenantId,
        reference_date: '2026-12-08',
        shift_label: 'Diário',
        status: 'surplus',
        closed_at: null,
        health_score: 40,
        reconciled_summary: {
          parsedFilesSnapshot: [
            { fileName: 'Banco_C6.ofx', fileType: 'extrato_ofx', status: 'ok', rows: [{ id: 'ofx1', amountCents: 10000 }] }
          ]
        }
      }
    ]
  });

  const baseUrl = await listenApp(t, fakeSb);

  // 1. dry_run=true valida sem inserir nem alterar banco
  const dryRes = await fetch(`${baseUrl}/ingest?dry_run=true`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-api-key': apiKey },
    body: JSON.stringify({
      cnpj: '39.768.487/0001-92',
      reference_date: '09/12/2026',
      files: [{ fileName: 'fechamento_cego_T1.txt', contentText: SAMPLE_SUMMARY_TXT }]
    })
  });
  assert.equal(dryRes.status, 200);
  const dryJson = await dryRes.json();
  assert.equal(dryJson.ok, true);
  assert.equal(dryJson.dry_run, true);
  assert.equal(dryJson.reference_date, '2026-12-09');
  assert.equal(dryJson.session_id, null);
  assert.equal(fakeSb.db.cash_reconciliation_sessions.length, 1);

  // 2. Mescla em rascunho aberto status='surplus' (closed_at=null) e serializa burst paralelo de múltiplos POSTs
  const parallelPayloads = [
    { fileName: 'mov_fechamento_caixa.txt', contentText: SAMPLE_TXT_PDV },
    { fileName: 'fechamento_cego_T1.txt', contentText: SAMPLE_SUMMARY_TXT }
  ];
  const [p1, p2] = await Promise.all(
    parallelPayloads.map((f) =>
      fetch(`${baseUrl}/ingest`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-api-key': apiKey },
        body: JSON.stringify({
          cnpj: '39768487000192',
          reference_date: '08/12/2026',
          files: [f]
        })
      })
    )
  );
  assert.equal(p1.status, 200);
  assert.equal(p2.status, 200);
  assert.equal(fakeSb.db.cash_reconciliation_sessions.length, 1);
  const finalSnap = fakeSb.db.cash_reconciliation_sessions[0].reconciled_summary.parsedFilesSnapshot;
  assert.equal(finalSnap.length, 3, 'Deve preservar OFX + ambos arquivos enviados em paralelo sem lost update');

  // 3. GET /checklist com data brasileira DD/MM/YYYY e por query string ?cnpj= com máscara
  const chkRes = await fetch(`${baseUrl}/checklist?cnpj=${encodeURIComponent('39.768.487/0001-92')}&date=08/12/2026`, {
    headers: { 'x-api-key': apiKey }
  });
  assert.equal(chkRes.status, 200);
  const chkJson = await chkRes.json();
  assert.equal(chkJson.found, true);
  assert.equal(chkJson.reference_date, '2026-12-08');
  assert.ok(Array.isArray(chkJson.received_files) && chkJson.received_files.length === 3);
  assert.ok(chkJson.received_files.some((rf) => rf.fileName === 'mov_fechamento_caixa.txt'));

  // 4. Data inválida no GET /checklist retorna 400 em vez de silenciar
  const badChkDate = await fetch(`${baseUrl}/checklist/39768487000192?date=31/02/2026`, {
    headers: { 'x-api-key': apiKey }
  });
  assert.equal(badChkDate.status, 400);
  assert.equal((await badChkDate.json()).error_code, 'INVALID_REFERENCE_DATE');
});
