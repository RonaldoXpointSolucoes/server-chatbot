import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { createCashReconciliationRouter } from '../src/api-gateway/cash-reconciliation.js';
import { PDV_API_CONFIG_RULE_PATTERN } from '../../src/utils/cashPdvApiHelper.mjs';

const UPLOADED_FILES_DIR =
  'C:\\Users\\NOTE-(FORM)02JUL26\\.gemini\\antigravity\\brain\\b109946a-0314-47ce-9600-0e4cd24c2455\\.user_uploaded';

const REAL_XML_FILES = [
  'media_1797511381159_c6f390d8.xml',
  'media_1797511381180_967732a2.xml',
  'media_1797511381181_df794653.xml'
];

const REAL_EXCEL_FILES = [
  'media_1797511304167_f76ae9a5.xlsx',
  'media_1797511304167_eb02d561.xlsx',
  'media_1797511304167_f31c3c98.xlsx',
  'media_1797511304167_236cce0b.xlsx'
];

const REAL_PDF_FILES = [
  'media_1797511316591_201e30fa.pdf',
  'media_1797511316592_7d8e7d43.pdf',
  'media_1797511316593_fe32ce31.pdf',
  'media_1797511316595_87ddfce9.pdf',
  'media_1797511316596_e84a7b4e.pdf',
  'media_1797511316615_a79e405b.pdf',
  'media_1797511316616_a1ce14a0.pdf'
];

function createFakeSupabase({
  companies = [],
  tenants = [],
  tenantUsers = [],
  profiles = [],
  authUsersByToken = {},
  rules = [],
  sessions = []
} = {}) {
  let seq = 1;
  const db = {
    companies: [...companies],
    tenants: [...tenants],
    tenant_users: [...tenantUsers],
    profiles: [...profiles],
    cash_reconciliation_rules: [...rules],
    cash_reconciliation_sessions: [...sessions],
    cash_products_catalog: [],
    cash_supplier_product_mappings: [],
    cash_nfe_invoices: [],
    cash_nfe_items: [],
    cash_inventory_snapshots: [],
    cash_inventory_movements: [],
    hr_employees: [],
    hr_accounting_documents: [],
    hr_employee_movements: []
  };

  const uniqueKeysByTable = {
    cash_nfe_invoices: [(r) => `${r.tenant_id}|${r.access_key}`],
    cash_supplier_product_mappings: [(r) => `${r.tenant_id}|${r.supplier_cnpj}|${r.supplier_item_code}`],
    cash_inventory_snapshots: [(r) => `${r.tenant_id}|${r.file_hash}`],
    cash_inventory_movements: [(r) => `${r.tenant_id}|${r.source_type}|${r.source_ref_id}|${r.source_item_key}`],
    hr_accounting_documents: [(r) => `${r.tenant_id}|${r.content_hash}`]
  };

  const checkUniqueViolation = (tableName, candidateRow, existingRows) => {
    const keyFns = uniqueKeysByTable[tableName] || [];
    for (const fn of keyFns) {
      const candKey = fn(candidateRow);
      if (existingRows.some((r) => fn(r) === candKey)) {
        return { code: '23505', message: `duplicate key value violates unique constraint on ${tableName}` };
      }
    }
    return null;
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
        if (cmp !== 0) return ord.ascending ? cmp : -cmp;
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
      if (!db[tableName]) db[tableName] = [];
      const rows = db[tableName];

      if (state.op === 'select') {
        let out = applyOrders(rows.filter((r) => matchFilters(r, state.filters)), state.orders);
        if (state.limitVal !== null) out = out.slice(0, state.limitVal);
        if (state.singleMode === 'single') {
          return out[0]
            ? { data: out[0], error: null }
            : { data: null, error: { code: 'PGRST116', message: 'Row not found' } };
        }
        if (state.singleMode === 'maybeSingle') {
          return { data: out[0] || null, error: null };
        }
        return { data: out, error: null };
      }

      if (state.op === 'insert') {
        const arr = Array.isArray(state.payload) ? state.payload : [state.payload];
        const inserted = [];
        for (const item of arr) {
          const rec = {
            id: item.id || `${tableName}-${seq++}`,
            created_at: item.created_at || new Date().toISOString(),
            updated_at: item.updated_at || new Date().toISOString(),
            ...item
          };
          const uniqErr = checkUniqueViolation(tableName, rec, rows);
          if (uniqErr) {
            return { data: null, error: uniqErr };
          }
          rows.push(rec);
          inserted.push(rec);
        }
        if (state.singleMode === 'single' || state.singleMode === 'maybeSingle') {
          return { data: inserted[0] || null, error: null };
        }
        return { data: inserted, error: null };
      }

      if (state.op === 'update') {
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

function buildSyntheticAuroraXml({ accessKey, nfeNumber, qCom = 2, cProd = '340', xProd = 'BACON FATIADO - SUINOS - AURORA - 500G - FOOD', uTrib = 'KG', qTribFactor = 5 }) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<nfeProc xmlns="http://www.portalfiscal.inf.br/nfe" versao="4.00">
  <NFe>
    <infNFe Id="NFe${accessKey}" versao="4.00">
      <ide>
        <mod>55</mod>
        <serie>1</serie>
        <nNF>${nfeNumber}</nNF>
        <dhEmi>2026-12-14T10:15:00-03:00</dhEmi>
      </ide>
      <emit>
        <CNPJ>83310441010937</CNPJ>
        <xNome>COOPERATIVA CENTRAL AURORA ALIMENTOS</xNome>
      </emit>
      <dest>
        <CNPJ>39768487000192</CNPJ>
        <xNome>BURGUER PLUS HAMBURGUERIA LTDA</xNome>
      </dest>
      <det nItem="1">
        <prod>
          <cProd>${cProd}</cProd>
          <cEAN>SEM GTIN</cEAN>
          <xProd>${xProd}</xProd>
          <NCM>02101200</NCM>
          <CFOP>5101</CFOP>
          <uCom>CX</uCom>
          <qCom>${qCom}.0000</qCom>
          <vUnCom>150.0000</vUnCom>
          <vProd>${(qCom * 150).toFixed(2)}</vProd>
          <cEANTrib>SEM GTIN</cEANTrib>
          <uTrib>${uTrib}</uTrib>
          <qTrib>${(qCom * qTribFactor).toFixed(4)}</qTrib>
          <vUnTrib>${(150 / qTribFactor).toFixed(4)}</vUnTrib>
        </prod>
      </det>
      <total>
        <ICMSTot>
          <vProd>${(qCom * 150).toFixed(2)}</vProd>
          <vDesc>0.00</vDesc>
          <vNF>${(qCom * 150).toFixed(2)}</vNF>
        </ICMSTot>
      </total>
    </infNFe>
  </NFe>
</nfeProc>`;
}

test('Segurança ERP: pré-autenticação multipart (API key e JWT), bloqueio VITE_EVOLUTION_GLOBAL_API_KEY, isolamento cross-tenant e dry_run=true', async (t) => {
  const prevVite = process.env.VITE_EVOLUTION_GLOBAL_API_KEY;
  process.env.VITE_EVOLUTION_GLOBAL_API_KEY = 'exposed_vite_global_key_xyz';
  t.after(() => {
    if (prevVite === undefined) delete process.env.VITE_EVOLUTION_GLOBAL_API_KEY;
    else process.env.VITE_EVOLUTION_GLOBAL_API_KEY = prevVite;
  });

  const tenantA = 'aaaaaaaa-1111-1111-1111-111111111111';
  const tenantB = 'bbbbbbbb-2222-2222-2222-222222222222';
  const keyA = 'xpt_cash_live_erp_tenant_a';
  const keyB = 'xpt_cash_live_erp_tenant_b';

  const fakeSb = createFakeSupabase({
    companies: [
      { id: tenantA, name: 'Burguer Plus', email: 'owner@burguerplus.com', settings: { cnpj: '39.768.487/0001-92' } },
      { id: tenantB, name: 'Loja B', email: 'owner@lojab.com', settings: { cnpj: '11.222.333/0001-81' } }
    ],
    authUsersByToken: {
      jwt_owner_a: { id: 'u-a', email: 'owner@burguerplus.com' },
      jwt_intruder: { id: 'u-x', email: 'intruder@outro.com' }
    },
    rules: [
      {
        id: 'r-a',
        tenant_id: tenantA,
        rule_type: 'engine_setting',
        pattern: PDV_API_CONFIG_RULE_PATTERN,
        target_value: JSON.stringify({ enabled: true, key: keyA }),
        is_active: true
      },
      {
        id: 'r-b',
        tenant_id: tenantB,
        rule_type: 'engine_setting',
        pattern: PDV_API_CONFIG_RULE_PATTERN,
        target_value: JSON.stringify({ enabled: true, key: keyB }),
        is_active: true
      }
    ]
  });

  const baseUrl = await listenApp(t, fakeSb);
  const sampleXmlBuf = fs.readFileSync(path.join(UPLOADED_FILES_DIR, REAL_XML_FILES[1]));

  // 1. Multipart sem autenticação -> 401 antes do multer
  const noAuthForm = new FormData();
  noAuthForm.append('cnpj', '39768487000192');
  noAuthForm.append('files', new Blob([sampleXmlBuf], { type: 'text/xml' }), REAL_XML_FILES[1]);
  const noAuthRes = await fetch(`${baseUrl}/nfe/ingest`, { method: 'POST', body: noAuthForm });
  assert.equal(noAuthRes.status, 401);

  // 2. Multipart com JWT inválido -> 401
  const badJwtForm = new FormData();
  badJwtForm.append('cnpj', '39768487000192');
  badJwtForm.append('files', new Blob([sampleXmlBuf], { type: 'text/xml' }), REAL_XML_FILES[1]);
  const badJwtRes = await fetch(`${baseUrl}/nfe/ingest`, {
    method: 'POST',
    headers: { Authorization: 'Bearer jwt_invalido_123' },
    body: badJwtForm
  });
  assert.equal(badJwtRes.status, 401);

  // 3. VITE_EVOLUTION_GLOBAL_API_KEY rejeitada -> 401
  const viteRes = await fetch(`${baseUrl}/cmo/39768487000192`, {
    headers: { 'x-api-key': 'exposed_vite_global_key_xyz' }
  });
  assert.equal(viteRes.status, 401);

  // 4. Cross-tenant API key (keyA tentando ler/gravar CNPJ B) -> 403
  const crossGet = await fetch(`${baseUrl}/products/11222333000181`, {
    headers: { 'x-api-key': keyA }
  });
  assert.equal(crossGet.status, 403);

  const crossPost = await fetch(`${baseUrl}/products/11222333000181`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-api-key': keyA },
    body: JSON.stringify({ name: 'Invasor', base_unit: 'UN' })
  });
  assert.equal(crossPost.status, 403);

  // 5. dry_run=true via multipart não grava nada no banco
  const dryForm = new FormData();
  dryForm.append('cnpj', '39768487000192');
  dryForm.append('files', new Blob([sampleXmlBuf], { type: 'text/xml' }), REAL_XML_FILES[1]);
  const dryRes = await fetch(`${baseUrl}/nfe/ingest?dry_run=true`, {
    method: 'POST',
    headers: { 'x-api-key': keyA },
    body: dryForm
  });
  assert.equal(dryRes.status, 200);
  const dryJson = await dryRes.json();
  assert.equal(dryJson.ok, true);
  assert.equal(dryJson.dry_run, true);
  assert.equal(dryJson.created_count, 1);
  assert.equal(fakeSb.db.cash_nfe_invoices.length, 0);
  assert.equal(fakeSb.db.cash_nfe_items.length, 0);
  assert.equal(fakeSb.db.cash_inventory_movements.length, 0);

  // 6. Pausa API externa e valida JWT do dono (funciona em GET e POST) vs JWT intruso (403)
  fakeSb.db.cash_reconciliation_rules[0].target_value = JSON.stringify({ enabled: false, key: keyA });

  const jwtCreateProd = await fetch(`${baseUrl}/products/39768487000192`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: 'Bearer jwt_owner_a',
      'x-tenant-id': tenantA
    },
    body: JSON.stringify({ name: 'CHOPP BRAHMA 50L', item_type: 'M. PRIMA', base_unit: 'LT', allow_fractional: true })
  });
  assert.equal(jwtCreateProd.status, 201);

  const jwtMultipartForm = new FormData();
  jwtMultipartForm.append('cnpj', '39768487000192');
  jwtMultipartForm.append('files', new Blob([sampleXmlBuf], { type: 'text/xml' }), REAL_XML_FILES[1]);
  const jwtMultipartRes = await fetch(`${baseUrl}/nfe/ingest`, {
    method: 'POST',
    headers: {
      Authorization: 'Bearer jwt_owner_a',
      'x-api-key': keyA,
      'x-tenant-id': tenantA
    },
    body: jwtMultipartForm
  });
  assert.equal(jwtMultipartRes.status, 201);

  const intruderRes = await fetch(`${baseUrl}/nfe/39768487000192`, {
    headers: {
      Authorization: 'Bearer jwt_intruder',
      'x-tenant-id': tenantA
    }
  });
  assert.equal(intruderRes.status, 403);

  // 7. GFD FGTS sem holerites/eventos e sem sessões PDV não executa sync/update em hr_employees
  const gfdBuf = fs.readFileSync(path.join(UPLOADED_FILES_DIR, REAL_PDF_FILES[0]));
  const gfdForm = new FormData();
  gfdForm.append('cnpj', '39768487000192');
  gfdForm.append('files', new Blob([gfdBuf], { type: 'application/pdf' }), REAL_PDF_FILES[0]);
  const gfdRes = await fetch(`${baseUrl}/accounting/ingest`, {
    method: 'POST',
    headers: { Authorization: 'Bearer jwt_owner_a', 'x-tenant-id': tenantA },
    body: gfdForm
  });
  assert.equal(gfdRes.status, 201);
  const gfdJson = await gfdRes.json();
  assert.equal(gfdJson.employees_synced, 0);
  assert.equal(fakeSb.db.hr_employees.length, 0);
});

test('E2E Real HTTP com os 14 arquivos reais (3 XMLs NF-e + 4 Excels CMV/Compras + 7 PDFs Contábeis): anti-duplicidade, regras manuais, outliers e CMO/Prime Cost', async (t) => {
  const tenantId = '39768487-0001-9200-0000-000000000001';
  const apiKey = 'xpt_cash_live_burguer_plus_real_e2e';

  const fakeSb = createFakeSupabase({
    companies: [
      {
        id: tenantId,
        name: 'BURGUER PLUS HAMBURGUERIA LTDA',
        email: 'financeiro@burguerplus.com',
        settings: { cnpj: '39.768.487/0001-92' }
      }
    ],
    rules: [
      {
        id: 'rule-api',
        tenant_id: tenantId,
        rule_type: 'engine_setting',
        pattern: PDV_API_CONFIG_RULE_PATTERN,
        target_value: JSON.stringify({ enabled: true, key: apiKey }),
        is_active: true
      }
    ],
    sessions: [
      {
        id: 'sess-dec-08',
        tenant_id: tenantId,
        reference_date: '2026-12-08',
        shift_label: 'Diário',
        status: 'balanced',
        system_total_cents: 1850000,
        real_total_cents: 1850000,
        reconciled_summary: {
          parsedFilesSnapshot: [
            {
              fileName: 'ItensVendidos.xlsx',
              fileType: 'pdv_itens_vendidos',
              status: 'ok',
              rows: [
                {
                  code: '101',
                  product: 'GUARANA ANTARCTICA LATA 350ML',
                  unit: 'UN',
                  qty: 20,
                  unitCents: 700,
                  totalCents: 14000,
                  group: 'BEBIDAS',
                  isAggregateRow: false
                },
                {
                  code: '102',
                  product: 'GUARANA ANTARCTICA 2 LITROS',
                  unit: 'UN',
                  qty: 5,
                  unitCents: 1500,
                  totalCents: 7500,
                  group: 'BEBIDAS',
                  isAggregateRow: false
                },
                {
                  code: '103',
                  product: 'ORIGINAL 600ML',
                  unit: 'UN',
                  qty: 14,
                  unitCents: 1600,
                  totalCents: 22400,
                  group: 'CERVEJAS',
                  waiter: 'LUCAS',
                  isAggregateRow: false
                }
              ]
            },
            {
              fileName: 'MovimentoCaixa.txt',
              fileType: 'fechamento_txt',
              status: 'ok',
              summary: {
                vendasNoGeralCents: 1850000,
                saidasDetalhadas: [
                  {
                    label: 'VALE FUNC. - ISAAC',
                    amountCents: 5000,
                    isSangria: false,
                    outflowCategory: 'vale_funcionario'
                  }
                ],
                waiterSummary: [{ waiter: 'LUCAS', salesCents: 420000, discountCents: 0, commissionCents: 42000 }],
                pendingDebtors: [],
                soldProducts: []
              }
            }
          ]
        }
      },
      {
        id: 'sess-dec-12',
        tenant_id: tenantId,
        reference_date: '2026-12-12',
        shift_label: 'Diário',
        status: 'balanced',
        system_total_cents: 2020888,
        real_total_cents: 2020888,
        reconciled_summary: { parsedFilesSnapshot: [] }
      }
    ]
  });

  const baseUrl = await listenApp(t, fakeSb);

  // 1. Sincroniza catálogo do PDV + cria produto fracionado via POST /products/:cnpj
  const syncRes = await fetch(`${baseUrl}/products/sync-from-pdv`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-api-key': apiKey },
    body: JSON.stringify({ cnpj: '39768487000192' })
  });
  assert.equal(syncRes.status, 200);
  const syncJson = await syncRes.json();
  assert.equal(syncJson.ok, true);
  assert.equal(syncJson.created_count, 3);
  assert.equal(fakeSb.db.cash_products_catalog.length, 3);

  const createProdRes = await fetch(`${baseUrl}/products/39768487000192`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-api-key': apiKey },
    body: JSON.stringify({
      name: 'GAS GLP GRANEL COZINHA',
      item_type: 'M. PRIMA',
      category: 'Utilidades',
      base_unit: 'KG',
      allow_fractional: true,
      min_stock_qty: 20,
      max_stock_qty: 200
    })
  });
  const createProdJson = await createProdRes.json();
  assert.equal(createProdRes.status, 201);

  // Atualiza o produto recém-criado via POST /products/:cnpj com id
  const updProdRes = await fetch(`${baseUrl}/products/39768487000192`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-api-key': apiKey },
    body: JSON.stringify({
      id: createProdJson.product.id,
      min_stock_qty: 25,
      sale_price_cents: 12000
    })
  });
  assert.equal(updProdRes.status, 200);
  const updProdJson = await updProdRes.json();
  assert.equal(updProdJson.action, 'updated');
  assert.equal(updProdJson.product.min_stock_qty, 25);

  const listProdRes = await fetch(`${baseUrl}/products/39768487000192?search=GUARANA`, {
    headers: { 'x-api-key': apiKey }
  });
  assert.equal(listProdRes.status, 200);
  const listProdJson = await listProdRes.json();
  assert.equal(listProdJson.products.length, 2);

  // 2. Envia os 3 XMLs NF-e reais via multipart/form-data
  const nfeForm = new FormData();
  nfeForm.append('cnpj', '39768487000192');
  for (const xmlName of REAL_XML_FILES) {
    const buf = fs.readFileSync(path.join(UPLOADED_FILES_DIR, xmlName));
    nfeForm.append('files', new Blob([buf], { type: 'application/xml' }), xmlName);
  }

  const nfeRes = await fetch(`${baseUrl}/nfe/ingest`, {
    method: 'POST',
    headers: { 'x-api-key': apiKey },
    body: nfeForm
  });
  assert.equal(nfeRes.status, 201);
  const nfeJson = await nfeRes.json();
  assert.equal(nfeJson.ok, true);
  assert.equal(nfeJson.created_count, 3);
  assert.equal(nfeJson.duplicates_skipped, 0);
  assert.equal(fakeSb.db.cash_nfe_invoices.length, 3);
  assert.equal(fakeSb.db.cash_nfe_items.length, 14); // 10 Ambev + 1 Ultragaz + 3 Aurora

  const ambevInv = nfeJson.invoices.find((i) => i.nfe_number === '114816');
  assert.ok(ambevInv);
  assert.equal(ambevInv.total_cents, 158936);
  assert.equal(ambevInv.bonification_cents, 2427);

  // Valida que Guarana 350ML casou com 350ML (ou não confundiu com 2L)
  const guarana2LItem = ambevInv.items.find((it) => it.supplier_item_code === '0002349');
  const guarana2LProd = fakeSb.db.cash_products_catalog.find((p) => p.name.includes('2 LITROS'));
  const guarana350Prod = fakeSb.db.cash_products_catalog.find((p) => p.name.includes('350ML'));
  assert.notEqual(guarana2LItem.catalog_product_id, guarana350Prod.id);

  // Reenvia o mesmo XML Ambev -> 200 com duplicates_skipped=1 e ZERO duplicação de compra/estoque
  const movementsBeforeDup = fakeSb.db.cash_inventory_movements.length;
  const stockSnapshotBeforeDup = fakeSb.db.cash_products_catalog.map((p) => ({ id: p.id, qty: p.current_stock_qty }));

  const dupNfeForm = new FormData();
  dupNfeForm.append('cnpj', '39768487000192');
  const ambevBuf = fs.readFileSync(path.join(UPLOADED_FILES_DIR, REAL_XML_FILES[0]));
  dupNfeForm.append('files', new Blob([ambevBuf], { type: 'application/xml' }), REAL_XML_FILES[0]);

  const dupNfeRes = await fetch(`${baseUrl}/nfe/ingest`, {
    method: 'POST',
    headers: { 'x-api-key': apiKey },
    body: dupNfeForm
  });
  assert.equal(dupNfeRes.status, 200);
  const dupNfeJson = await dupNfeRes.json();
  assert.equal(dupNfeJson.created_count, 0);
  assert.equal(dupNfeJson.duplicates_skipped, 1);
  assert.equal(fakeSb.db.cash_nfe_invoices.length, 3);
  assert.equal(fakeSb.db.cash_inventory_movements.length, movementsBeforeDup);
  assert.deepEqual(
    fakeSb.db.cash_products_catalog.map((p) => ({ id: p.id, qty: p.current_stock_qty })),
    stockSnapshotBeforeDup
  );

  // 3. Fila manual + associação criando produto (1 CX = 5 KG Bacon) + auto-match em NF-e futura
  const getNfeRes = await fetch(`${baseUrl}/nfe/39768487000192?status=manual_pending`, {
    headers: { 'x-api-key': apiKey }
  });
  assert.equal(getNfeRes.status, 200);
  const getNfeJson = await getNfeRes.json();
  const baconPending = getNfeJson.pending_items.find((it) => it.supplier_item_code === '340');
  assert.ok(baconPending, 'Item Bacon da Aurora deve estar pendente na fila manual');

  const mapBaconRes = await fetch(`${baseUrl}/products/mappings`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-api-key': apiKey },
    body: JSON.stringify({
      cnpj: '39768487000192',
      nfe_item_id: baconPending.id,
      conversion_factor: 5,
      create_product: {
        name: 'BACON FATIADO AURORA KG',
        item_type: 'M. PRIMA',
        category: 'Frios e Carnes',
        base_unit: 'KG',
        allow_fractional: true,
        min_stock_qty: 5,
        max_stock_qty: 30
      }
    })
  });
  assert.equal(mapBaconRes.status, 200);
  const mapBaconJson = await mapBaconRes.json();
  assert.equal(mapBaconJson.resolved_items_count, 1);
  assert.equal(mapBaconJson.movements_created, 1);
  assert.equal(mapBaconJson.product.current_stock_qty, 5);
  assert.equal(mapBaconJson.rule.conversion_factor, 5);

  // Segunda NF-e da Aurora com o mesmo item 340 (qCom: 2 CX) deve casar automaticamente pela regra salva (+10 KG -> 15 KG)
  const secondAuroraXml = buildSyntheticAuroraXml({
    accessKey: '35261283310441010937550010001929991572036999',
    nfeNumber: '192999',
    qCom: 2
  });
  const secondNfeForm = new FormData();
  secondNfeForm.append('cnpj', '39768487000192');
  secondNfeForm.append('files', new Blob([secondAuroraXml], { type: 'application/xml' }), 'aurora_nfe_2.xml');

  const secondNfeRes = await fetch(`${baseUrl}/nfe/ingest`, {
    method: 'POST',
    headers: { 'x-api-key': apiKey },
    body: secondNfeForm
  });
  assert.equal(secondNfeRes.status, 201);
  const secondNfeJson = await secondNfeRes.json();
  assert.equal(secondNfeJson.auto_matched_count, 1);
  assert.equal(secondNfeJson.movements_created, 1);
  assert.equal(secondNfeJson.items[0].match_status, 'auto_matched');
  assert.equal(secondNfeJson.items[0].match_method, 'supplier_rule');
  assert.equal(secondNfeJson.items[0].stock_qty_delta, 10);

  const baconProdInDb = fakeSb.db.cash_products_catalog.find((p) => p.id === mapBaconJson.product.id);
  assert.equal(baconProdInDb.current_stock_qty, 15);

  // 3b. Resolução retroativa: outro item pendente ("1757" Sobrecoxa) aparece em uma segunda NF-e antes de ser mapeado
  const pendingSobrecoxaXml = buildSyntheticAuroraXml({
    accessKey: '35261283310441010937550010001930001572036000',
    nfeNumber: '193000',
    qCom: 1,
    cProd: '1757',
    xProd: 'CARNE TEMPERADA CONGELADA FRANGO - FILE DE SOBRECOXA - AURORA PREMIUM CHIMICHURRI',
    qTribFactor: 12
  });
  const pendingSobrecoxaRes = await fetch(`${baseUrl}/nfe/ingest`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-api-key': apiKey },
    body: JSON.stringify({
      cnpj: '39768487000192',
      files: [{ fileName: 'aurora_sobrecoxa_2.xml', contentText: pendingSobrecoxaXml }]
    })
  });
  assert.equal(pendingSobrecoxaRes.status, 201);
  const firstSobrecoxaPending = fakeSb.db.cash_nfe_items.find(
    (it) => it.supplier_item_code === '1757' && it.match_status === 'manual_pending'
  );
  assert.ok(firstSobrecoxaPending);

  const mapSobrecoxaRes = await fetch(`${baseUrl}/products/mappings`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-api-key': apiKey },
    body: JSON.stringify({
      cnpj: '39768487000192',
      nfe_item_id: firstSobrecoxaPending.id,
      conversion_factor: 12,
      create_product: {
        name: 'FILE DE SOBRECOXA AURORA KG',
        item_type: 'M. PRIMA',
        category: 'Carnes e Aves',
        base_unit: 'KG',
        allow_fractional: true
      }
    })
  });
  assert.equal(mapSobrecoxaRes.status, 200);
  const mapSobrecoxaJson = await mapSobrecoxaRes.json();
  assert.equal(mapSobrecoxaJson.resolved_items_count, 2, 'Deve resolver retroativamente os 2 itens 1757 pendentes');
  assert.equal(mapSobrecoxaJson.movements_created, 2);
  assert.equal(mapSobrecoxaJson.product.current_stock_qty, 24);

  // 3c. Associação a produto já existente (catalog_product_id) + ação ignore: true
  const calabresaPending = fakeSb.db.cash_nfe_items.find(
    (it) => it.supplier_item_code === '5030' && it.match_status === 'manual_pending'
  );
  assert.ok(calabresaPending);
  const existingCalabresaRes = await fetch(`${baseUrl}/products/39768487000192`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-api-key': apiKey },
    body: JSON.stringify({ name: 'LINGUICA CALABRESA KG', item_type: 'M. PRIMA', base_unit: 'KG', allow_fractional: true })
  });
  const existingCalabresa = (await existingCalabresaRes.json()).product;
  const mapExistingRes = await fetch(`${baseUrl}/products/mappings`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-api-key': apiKey },
    body: JSON.stringify({
      cnpj: '39768487000192',
      nfe_item_id: calabresaPending.id,
      catalog_product_id: existingCalabresa.id,
      conversion_factor: 5
    })
  });
  assert.equal(mapExistingRes.status, 200);
  const mapExistingJson = await mapExistingRes.json();
  assert.equal(mapExistingJson.product.current_stock_qty, 5);

  const otherPending = fakeSb.db.cash_nfe_items.find((it) => it.match_status === 'manual_pending');
  if (otherPending) {
    const ignRes = await fetch(`${baseUrl}/products/mappings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': apiKey },
      body: JSON.stringify({ cnpj: '39768487000192', nfe_item_id: otherPending.id, ignore: true })
    });
    assert.equal(ignRes.status, 200);
    assert.equal((await ignRes.json()).action, 'ignored');
  }

  // 4. Envia as 4 planilhas Excel reais de Estoque/CMV/Compras via multipart
  const invForm = new FormData();
  invForm.append('cnpj', '39768487000192');
  for (const xlsxName of REAL_EXCEL_FILES) {
    const buf = fs.readFileSync(path.join(UPLOADED_FILES_DIR, xlsxName));
    invForm.append('files', new Blob([buf]), xlsxName);
  }

  const invRes = await fetch(`${baseUrl}/inventory/ingest`, {
    method: 'POST',
    headers: { 'x-api-key': apiKey },
    body: invForm
  });
  assert.equal(invRes.status, 201);
  const invJson = await invRes.json();
  assert.equal(invJson.created_count, 4);
  assert.equal(invJson.duplicates_skipped, 0);
  assert.ok(invJson.anomalies.some((a) => a.code === 'PRICE_OUTLIER' && /BACON/i.test(a.itemName)));
  assert.ok(invJson.latest_cmv);
  assert.ok(invJson.latest_cmv.cmv_gross_cents < 0);
  assert.ok(invJson.latest_cmv.cmv_adjusted_cents > 0);
  assert.ok(invJson.latest_cmv.cmv_percent > 20 && invJson.latest_cmv.cmv_percent < 45);

  const getInvRes = await fetch(`${baseUrl}/inventory/39768487000192`, {
    headers: { 'x-api-key': apiKey }
  });
  assert.equal(getInvRes.status, 200);
  const getInvJson = await getInvRes.json();
  assert.equal(getInvJson.snapshots.length, 4);
  assert.ok(getInvJson.anomalies.length > 0);

  // Reenvia 1 planilha Excel idêntica -> 200 com duplicates_skipped=1
  const dupInvForm = new FormData();
  dupInvForm.append('cnpj', '39768487000192');
  dupInvForm.append('files', new Blob([fs.readFileSync(path.join(UPLOADED_FILES_DIR, REAL_EXCEL_FILES[0]))]), REAL_EXCEL_FILES[0]);
  const dupInvRes = await fetch(`${baseUrl}/inventory/ingest`, {
    method: 'POST',
    headers: { 'x-api-key': apiKey },
    body: dupInvForm
  });
  assert.equal(dupInvRes.status, 200);
  assert.equal((await dupInvRes.json()).duplicates_skipped, 1);

  // 5. Envia os 7 PDFs contábeis reais via multipart -> 6 novos + 1 duplicata idêntica (7d8e7d43 == 87ddfce9)
  const accForm = new FormData();
  accForm.append('cnpj', '39768487000192');
  for (const pdfName of REAL_PDF_FILES) {
    const buf = fs.readFileSync(path.join(UPLOADED_FILES_DIR, pdfName));
    accForm.append('files', new Blob([buf], { type: 'application/pdf' }), pdfName);
  }

  const accRes = await fetch(`${baseUrl}/accounting/ingest`, {
    method: 'POST',
    headers: { 'x-api-key': apiKey },
    body: accForm
  });
  assert.equal(accRes.status, 201);
  const accJson = await accRes.json();
  assert.equal(accJson.created_count, 6);
  assert.equal(accJson.duplicates_skipped, 1);
  assert.ok(accJson.employees_synced >= 5);
  assert.ok(accJson.movements_created >= 5);

  const getAccRes = await fetch(`${baseUrl}/accounting/39768487000192`, {
    headers: { 'x-api-key': apiKey }
  });
  assert.equal(getAccRes.status, 200);
  const getAccJson = await getAccRes.json();
  assert.equal(getAccJson.documents.length, 6);

  // 6. Consulta e edita colaborador (incluindo correlação com VALE FUNC. - ISAAC e ponto CSV)
  const pontoCsv = 'CODIGO;FUNCIONARIO;DATA;HORAS EXTRA;VALOR;DESCRICAO\n57;ISAAC DINIZ CARLOS PRUDENCIO;10/12/2026;8;240,00;HORA EXTRA 50%\n';
  const csvRes = await fetch(`${baseUrl}/accounting/ingest`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-api-key': apiKey },
    body: JSON.stringify({
      cnpj: '39768487000192',
      competence: '2026-12',
      files: [{ fileName: 'ponto_dezembro.csv', contentText: pontoCsv }]
    })
  });
  assert.equal(csvRes.status, 201);

  const empRes = await fetch(`${baseUrl}/employees/39768487000192`, {
    headers: { 'x-api-key': apiKey }
  });
  assert.equal(empRes.status, 200);
  const empJson = await empRes.json();
  assert.ok(empJson.employees.length >= 10);
  const isaacEmp = empJson.employees.find((e) => e.full_name.includes('ISAAC'));
  assert.ok(isaacEmp, 'Colaborador ISAAC deve estar no cadastro');
  assert.equal(isaacEmp.summary.vales_cents, 5000, 'VALE FUNC. - ISAAC do caixa PDV deve ser correlacionado ao colaborador');
  assert.ok(isaacEmp.summary.overtime_hours >= 8);
  assert.ok(isaacEmp.pdv_aliases.includes('ISAAC'));

  const firstEmp = empJson.employees[0];

  const patchEmpRes = await fetch(`${baseUrl}/employees/39768487000192/${firstEmp.id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', 'x-api-key': apiKey },
    body: JSON.stringify({
      department: 'COZINHA',
      pdv_aliases: ['ALIAS_TESTE_PDV']
    })
  });
  assert.equal(patchEmpRes.status, 200);
  const patchEmpJson = await patchEmpRes.json();
  assert.equal(patchEmpJson.employee.department, 'COZINHA');
  assert.deepEqual(patchEmpJson.employee.pdv_aliases, ['ALIAS_TESTE_PDV']);

  // PATCH com body vazio retorna 200 com o registro existente sem disparar update({})
  const emptyPatchRes = await fetch(`${baseUrl}/employees/39768487000192/${firstEmp.id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', 'x-api-key': apiKey },
    body: JSON.stringify({})
  });
  assert.equal(emptyPatchRes.status, 200);
  const emptyPatchJson = await emptyPatchRes.json();
  assert.equal(emptyPatchJson.employee.id, firstEmp.id);
  assert.equal(emptyPatchJson.employee.department, 'COZINHA');

  // 7. Cálculo final CMO % + Prime Cost (CMV + CMO) via GET /cmo/:cnpj
  const cmoRes = await fetch(`${baseUrl}/cmo/39768487000192?competence=2026-12&target_cmo_percent=28`, {
    headers: { 'x-api-key': apiKey }
  });
  assert.equal(cmoRes.status, 200);
  const cmoJson = await cmoRes.json();
  assert.equal(cmoJson.ok, true);
  assert.ok(cmoJson.cmo_overview);
  assert.equal(cmoJson.cmo_overview.competence, '2026-12');
  assert.equal(cmoJson.cmo_overview.revenueCents, 3870888);
  assert.ok(cmoJson.cmo_overview.totalCmoCents > 0);
  assert.ok(cmoJson.cmo_overview.cmoPercent > 0);
  assert.ok(cmoJson.cmo_overview.cmvPercent > 0);
  assert.ok(cmoJson.cmo_overview.primeCostPercent > cmoJson.cmo_overview.cmoPercent);
  assert.ok(cmoJson.cmo_overview.breakdown.thirteenthGrossCents > 0);
  assert.ok(cmoJson.cmo_overview.breakdown.effectiveFgtsCents > 0);
  assert.equal(cmoJson.cmo_overview.breakdown.pdvValesCents, 5000);
  assert.ok(cmoJson.cmo_overview.byEmployee.length >= 10);
});
