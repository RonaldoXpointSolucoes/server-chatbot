/**
 * End-to-End Regression & Integration Suite — Caso Meire (Burguer Plus, 23/12/2026 13:25–13:37 BRT)
 * (`server/tests/meire-live-radar-and-ai-steering.test.mjs`)
 *
 * Covers the complete cross-module architecture across:
 * 1. Store-wide 60s-cached live GastroFood availability radar (`ValidateProductsByDisponibility` +
 *    `ValidateGroupsByDisponibility`), `isCustomerAvailabilityChallenge` (`forceRefresh: true`),
 *    direct accompaniment queries before choosing a main dish ("Hj não tem arroz com brócolis nem purê?"),
 *    anti-RAG/favorite prompt override, DB self-heal, and bidirectional pause -> unpause recovery.
 * 2. Zero silent fuzzy-swap on paused accompaniments (`Banana Frita` != `Fritas`,
 *    `Arroz puxado no Brocolis` != `Arroz Branco`) in `matchOptionAcrossSteps` & `validateGastrofoodCartAvailability`.
 * 3. `Conversar com IA` (`mode: 'conversation_steering'`) immediate course-correction outreach (`13:28`),
 *    factual corrections without explicit outreach verb, explicit restraint ("não envie mensagem"),
 *    zero `"pronta para envio"` false-draft replies, zero 260-char mid-word truncation on multi-paragraph
 *    messages (`> 350` chars), normalized `prohibited_items: ["arroz com brócolis", "purê"]`, and
 *    immediate continuity + GastroFood disponibility cache invalidation.
 * 4. Sovereign persistence across subsequent turns (`13:29` -> `13:33` -> `13:36`), deduplication of paired
 *    frontend/backend steering notes even alongside incident notes, operator pre-order firewall block, and
 *    post-generation anti-paused-item summary/claim guard (allowing honest negative explanations).
 * 5. Frontend <-> Backend contract check (`ChatDashboard.tsx` 4-tab order `WhatsApp` -> `Anotação CRM` ->
 *    `Conversar com IA` -> `Agendar`, 100% clean human-only `Anotação CRM`, and violet `MessageBubble.tsx` cards).
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import express from 'express';

import AutomationWorker from '../src/automation-worker/agent.js';
import { gastrofoodCache } from '../src/automation-worker/gastrofood-cache.js';
import {
  isCustomerAvailabilityChallenge,
  matchOptionAcrossSteps,
  resolveAndNormalizeGastrofoodOrder,
  applyLiveDisponibilityToPassosMap,
  inspectResponseForPausedCatalogLeak,
  buildDeterministicPausedItemRewrite
} from '../src/automation-worker/gastrofood-menu-helper.js';
import {
  resetGastrofoodFirewallStateForTests,
  invalidateGastrofoodDisponibilityCache,
  filterAvailableGastrofoodProductIds,
  evaluateStoreWideLiveCatalogAvailability,
  validateGastrofoodCartAvailability,
  enforceGastrofoodPreOrderFirewall,
  recordVerifiedDeliveryQuote
} from '../src/automation-worker/gastrofood-order-firewall.js';
import {
  createCrmCopilotRouter,
  executeCrmCopilotInteraction,
  buildDeterministicOperatorOutreachMessage
} from '../src/api-gateway/crm-copilot.js';
import {
  fetchAndBuildConversationContinuityContext,
  invalidateConversationContinuityCache,
  resetContinuityDigestCacheForTests
} from '../src/automation-worker/conversation-continuity-engine.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');

// Forensic production identifiers from #175 (Burguer Plus — Meire 23/12/2026)
const TENANT_ID = '9057ca36-0b29-4fe5-89fb-be5e13387030';
const STORE_ID = '6D0187D9-E905-4479-AB15-B908F0222607';
const INSTANCE_ID = 'cc4efe36-f391-4b3d-a24c-ddcd8a293cf6';
const CONTACT_ID = '0cc4231a-5958-4c02-bdc8-0d1dfdfab3ed';
const CONV_ID = 'cc68a0f9-42bc-4795-8b15-724a6bff062c';
const MEIRE_PHONE = '5511962969984';
const MEIRE_JID = '5511962969984@s.whatsapp.net';

const REFEICOES_GROUP_ID = '95B4EA39-1393-4356-91DB-68B2400D007E';
const LANCHES_GROUP_ID = '4E7B2DA5-1111-4222-8333-944455556666';
const FRANGO_MILANESA_ID = '5B4E7F6D-CBD3-4317-99F4-0DDBD78BE3C2';
const PLUS_SALADA_ID = '02A4DCC8-0355-4547-A1AE-F52793B060F4';
const STEP_ACOMP_RAW_ID = '62ADA351-C2C3-4A2F-9F14-A6AC19EB4899';
const STEP_ACOMP_ID = `${STEP_ACOMP_RAW_ID}_${FRANGO_MILANESA_ID}`;
const STEP_DESCART_RAW_ID = '18E617CB-053A-47E7-AEA5-E5866B74FDEA';
const STEP_DESCART_ID = `${STEP_DESCART_RAW_ID}_${FRANGO_MILANESA_ID}`;

// Accompaniment `produto_opcao_id` UUIDs (exact forensic UUIDs from Burguer Plus)
const ARROZ_BROCOLIS_UUID = 'AEA98B30-19AA-4CB7-BE62-CD300FD13C62'; // Status: 3 in ERP
const PURE_UUID = '37A0CA51-CB1B-4E37-B8BC-1D0C602824D3';           // Status: 0 in ERP
const BANANA_FRITA_UUID = 'D8396CB4-8E70-4A42-9C71-112233445566';   // Status: 0 in ERP / ativo: false
const ARROZ_BRANCO_UUID = 'B1111111-1111-4111-8111-111111111111';   // Active (Status: 1)
const FEIJAO_UUID = 'B2222222-2222-4222-8222-222222222222';         // Active (Status: 1)
const SALADA_UUID = 'B3333333-3333-4333-8333-333333333333';         // Active (Status: 1)
const LEGUMES_VAPOR_UUID = 'B4444444-4444-4444-8444-444444444444';  // Active (Status: 1)
const FAROFA_UUID = 'B5555555-5555-4555-8555-555555555555';         // Active (Status: 1)
const OVO_FRITO_UUID = 'B6666666-6666-4666-8666-666666666666';      // Active (Status: 1)
const FRITAS_UUID = '0FE0B847-BAF4-4FF5-9BE4-CB6535427710';         // Active (Status: 1)
const BATATA_PALHA_UUID = 'B7777777-7777-4777-8777-777777777777';   // Active (Status: 1)
const DESCARTAVEIS_NAO_UUID = '20E8C5D3-C9A2-48E7-80D6-FECDA5ABE171'; // Active (Status: 1)

const ACTIVE_EIGHT_SIDE_UUIDS = [
  ARROZ_BRANCO_UUID,
  FEIJAO_UUID,
  SALADA_UUID,
  LEGUMES_VAPOR_UUID,
  FAROFA_UUID,
  OVO_FRITO_UUID,
  FRITAS_UUID,
  BATATA_PALHA_UUID
];

function buildBurguerPlusSettings(overrides = {}) {
  return {
    nome_ia: 'Burguer Plus',
    link_cardapio: 'https://www.burguerplus.com.br/loja/burguerplus',
    gfood_store_id: STORE_ID,
    cardapio_json_url: 'https://service.xpointsolucoes.com.br:8443/v6/server/nuvem/ProdutoPdvService/GetCardapioCompleto',
    pedido_json_url: 'https://service.xpointsolucoes.com.br:8443/v6/server/nuvem/PedidoCardapioService/FinalizeOrder',
    cardapio_json_token: 'TEST_TOKEN_MEIRE',
    pedido_json_token: 'TEST_TOKEN_MEIRE',
    paymentMethods: 'Pix, Cartão de Crédito, Cartão de Débito e Dinheiro',
    acceptsPix: true,
    hasDeliveryFee: true,
    ...overrides
  };
}

function buildStaleSupabaseCatalogRows() {
  const cardapio_grupos = [
    {
      id: REFEICOES_GROUP_ID,
      tenant_id: TENANT_ID,
      descricao: 'Refeições',
      ativo: true,
      TipoGrupo: 1,
      MostrarDelivery: true,
      TemProduto: true,
      Status: 1
    },
    {
      id: LANCHES_GROUP_ID,
      tenant_id: TENANT_ID,
      descricao: 'Lanches Artesanais',
      ativo: true,
      TipoGrupo: 1,
      MostrarDelivery: true,
      TemProduto: true,
      Status: 1
    }
  ];

  const cardapio_produtos = [
    {
      id: FRANGO_MILANESA_ID,
      tenant_id: TENANT_ID,
      grupo_id: REFEICOES_GROUP_ID,
      codigo: '554',
      codigo_pdv: '554',
      name: 'FILÉ DE FRANGO A MILANESA',
      description: 'Filé de frango empanado crocante com até 3 acompanhamentos à escolha.',
      price: 46,
      ativo: true,
      tem_passos: true,
      Status: 1,
      MostrarDelivery: true
    },
    {
      id: PLUS_SALADA_ID,
      tenant_id: TENANT_ID,
      grupo_id: LANCHES_GROUP_ID,
      codigo: '12',
      codigo_pdv: '22',
      name: 'Plus Salada',
      description: 'Hambúrguer artesanal com queijo e salada.',
      price: 32,
      ativo: true,
      tem_passos: false,
      Status: 1,
      MostrarDelivery: true
    }
  ];

  const cardapio_passos = [
    {
      id: STEP_ACOMP_ID,
      raw_passo_id: STEP_ACOMP_RAW_ID,
      tenant_id: TENANT_ID,
      produto_id: FRANGO_MILANESA_ID,
      pergunta: 'Escolha seus acompanhamentos (até 3 grátis)',
      sub_titulo: 'Adicionais Almoco',
      qtd_min: 0,
      qtd_max: 8,
      qtd_free: 3,
      numero_passo: 1,
      tipo_calc_custom: 0,
      obrigatorio: false,
      ordem: 1,
      ativo: true
    },
    {
      id: STEP_DESCART_ID,
      raw_passo_id: STEP_DESCART_RAW_ID,
      tenant_id: TENANT_ID,
      produto_id: FRANGO_MILANESA_ID,
      pergunta: 'Deseja talheres descartáveis?',
      sub_titulo: '',
      qtd_min: 1,
      qtd_max: 1,
      qtd_free: 0,
      numero_passo: 2,
      tipo_calc_custom: 0,
      obrigatorio: true,
      ordem: 2,
      ativo: true
    }
  ];

  // Reproduces the exact stale DB state found in forensics #175:
  // `Arroz puxado no Brocolis` and `Purê` had `ativo: true` in `cardapio_opcoes` while paused in GastroFood ERP,
  // and `Banana Frita` had `ativo: false` in `cardapio_opcoes` (paused in ERP, previously leaked via RAG chunk 36915b32).
  const makeOpt = (uuid, codigo, codigoPdv, descricao, preco, ordem, ativo = true, passoId = STEP_ACOMP_ID) => ({
    id: `${uuid}_${passoId}`,
    raw_opcao_id: uuid,
    produto_opcao_id: uuid,
    passo_id: passoId,
    tenant_id: TENANT_ID,
    codigo,
    codigo_pdv: codigoPdv,
    descricao,
    preco,
    ordem,
    ativo
  });

  const cardapio_opcoes = [
    makeOpt(ARROZ_BRANCO_UUID, '1085', 'C021', 'Arroz Branco', 8, 1, true),
    makeOpt(ARROZ_BROCOLIS_UUID, '1086', 'C122', 'Arroz puxado no Brocolis', 10, 2, true), // Stale active in DB, paused in ERP!
    makeOpt(PURE_UUID, '1795', 'C0023', 'Purê', 9, 3, true),                              // Stale active in DB, paused in ERP!
    makeOpt(BANANA_FRITA_UUID, '1799', 'C0029', 'Banana Frita', 8, 4, false),             // Inactive in DB & ERP!
    makeOpt(FEIJAO_UUID, '1087', 'C022', 'Feijão', 7, 5, true),
    makeOpt(SALADA_UUID, '1089', 'C026', 'Salada', 7, 6, true),
    makeOpt(LEGUMES_VAPOR_UUID, '1090', 'C027', 'Legumes cozidos a vapor', 9, 7, true),
    makeOpt(FAROFA_UUID, '1088', 'C024', 'Farofa', 6, 8, true),
    makeOpt(OVO_FRITO_UUID, '1091', 'C028', 'Ovo Frito', 5, 9, true),
    makeOpt(FRITAS_UUID, '1109', 'C025', 'Fritas', 10, 10, true),
    makeOpt(BATATA_PALHA_UUID, '1110', 'C030', 'Batata Palha', 6, 11, true),
    makeOpt(DESCARTAVEIS_NAO_UUID, '1885', 'C', 'Não.', 0, 1, true, STEP_DESCART_ID)
  ];

  return { cardapio_grupos, cardapio_produtos, cardapio_passos, cardapio_opcoes };
}

function createMeireInMemorySupabase(initialState = {}) {
  const catalogSeed = buildStaleSupabaseCatalogRows();
  const tables = {
    companies: [...(initialState.companies || [])],
    contacts: [...(initialState.contacts || [])],
    conversations: [...(initialState.conversations || [])],
    messages: [...(initialState.messages || [])],
    contact_notes: [...(initialState.contact_notes || [])],
    bots: [...(initialState.bots || [])],
    whatsapp_instances: [...(initialState.whatsapp_instances || [])],
    cardapio_grupos: [...(initialState.cardapio_grupos || catalogSeed.cardapio_grupos)],
    cardapio_produtos: [...(initialState.cardapio_produtos || catalogSeed.cardapio_produtos)],
    cardapio_passos: [...(initialState.cardapio_passos || catalogSeed.cardapio_passos)],
    cardapio_opcoes: [...(initialState.cardapio_opcoes || catalogSeed.cardapio_opcoes)],
    knowledge_documents: [...(initialState.knowledge_documents || [])],
    knowledge_chunks: [...(initialState.knowledge_chunks || [])],
    wa_outgoing_messages: [...(initialState.wa_outgoing_messages || [])],
    gastrofood_orders: [...(initialState.gastrofood_orders || [])]
  };

  let idSeq = 1;

  function applyFilters(rows, filters) {
    return rows.filter((row) =>
      filters.every((f) => {
        if (f.type === 'eq') return row?.[f.col] === f.val;
        if (f.type === 'neq') return row?.[f.col] !== f.val;
        if (f.type === 'is') return (row?.[f.col] ?? null) === f.val;
        if (f.type === 'in') return Array.isArray(f.val) && f.val.includes(row?.[f.col]);
        if (f.type === 'gte') {
          const rv = row?.[f.col];
          if (!rv) return false;
          const rMs = Date.parse(rv);
          const fMs = Date.parse(f.val);
          if (Number.isFinite(rMs) && Number.isFinite(fMs)) return rMs >= fMs;
          return String(rv) >= String(f.val);
        }
        if (f.type === 'lte') {
          const rv = row?.[f.col];
          if (!rv) return false;
          const rMs = Date.parse(rv);
          const fMs = Date.parse(f.val);
          if (Number.isFinite(rMs) && Number.isFinite(fMs)) return rMs <= fMs;
          return String(rv) <= String(f.val);
        }
        return true;
      })
    );
  }

  function buildQuery(tableName) {
    if (!tables[tableName]) tables[tableName] = [];
    const ctx = {
      op: 'select',
      payload: null,
      filters: [],
      orderBy: null,
      limitCount: null
    };

    const execute = () => {
      const store = tables[tableName];

      if (ctx.op === 'insert' || ctx.op === 'upsert') {
        const items = Array.isArray(ctx.payload) ? ctx.payload : [ctx.payload];
        const inserted = items.map((item) => {
          if (ctx.op === 'upsert' && item?.id) {
            const existingIdx = store.findIndex(
              (r) => r.id === item.id && (!item.tenant_id || r.tenant_id === item.tenant_id)
            );
            if (existingIdx !== -1) {
              store[existingIdx] = { ...store[existingIdx], ...item };
              return store[existingIdx];
            }
          }
          const row = {
            id: item?.id || `${tableName}-${idSeq++}`,
            created_at: item?.created_at || new Date().toISOString(),
            ...(tableName === 'messages' && !item?.timestamp
              ? { timestamp: new Date().toISOString() }
              : {}),
            ...item
          };
          store.push(row);
          return row;
        });
        return { data: inserted, error: null };
      }

      if (ctx.op === 'update') {
        const matched = applyFilters(store, ctx.filters);
        for (const row of matched) {
          Object.assign(row, ctx.payload);
        }
        return { data: matched, error: null };
      }

      if (ctx.op === 'delete') {
        const matched = new Set(applyFilters(store, ctx.filters));
        tables[tableName] = store.filter((r) => !matched.has(r));
        return { data: [], error: null };
      }

      let result = [...applyFilters(store, ctx.filters)];
      if (ctx.orderBy) {
        const { col, ascending } = ctx.orderBy;
        result.sort((a, b) => {
          const va = a?.[col] ?? '';
          const vb = b?.[col] ?? '';
          if (va < vb) return ascending ? -1 : 1;
          if (va > vb) return ascending ? 1 : -1;
          return 0;
        });
      }
      if (typeof ctx.limitCount === 'number') {
        result = result.slice(0, ctx.limitCount);
      }
      return { data: result, error: null };
    };

    const builder = {
      select() {
        if (ctx.op !== 'insert' && ctx.op !== 'update' && ctx.op !== 'upsert') {
          ctx.op = 'select';
        }
        return builder;
      },
      insert(payload) {
        ctx.op = 'insert';
        ctx.payload = payload;
        return builder;
      },
      upsert(payload) {
        ctx.op = 'upsert';
        ctx.payload = payload;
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
        ctx.filters.push({ type: 'eq', col, val });
        return builder;
      },
      neq(col, val) {
        ctx.filters.push({ type: 'neq', col, val });
        return builder;
      },
      is(col, val) {
        ctx.filters.push({ type: 'is', col, val });
        return builder;
      },
      in(col, val) {
        ctx.filters.push({ type: 'in', col, val });
        return builder;
      },
      gte(col, val) {
        ctx.filters.push({ type: 'gte', col, val });
        return builder;
      },
      lte(col, val) {
        ctx.filters.push({ type: 'lte', col, val });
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
      maybeSingle() {
        const res = execute();
        const row = Array.isArray(res.data) ? (res.data[0] || null) : (res.data || null);
        return Promise.resolve({ data: row, error: null });
      },
      single() {
        const res = execute();
        const row = Array.isArray(res.data) ? (res.data[0] || null) : (res.data || null);
        if (!row) {
          return Promise.resolve({ data: null, error: { message: `Row not found in ${tableName}` } });
        }
        return Promise.resolve({ data: row, error: null });
      },
      then(onFulfilled, onRejected) {
        return Promise.resolve(execute()).then(onFulfilled, onRejected);
      }
    };

    return builder;
  }

  return {
    tables,
    from(tableName) {
      return buildQuery(tableName);
    },
    rpc() {
      return Promise.resolve({ data: [], error: null });
    }
  };
}

function makeJsonHttpResponse(status, body) {
  const serialized = JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Map([['content-type', 'application/json']]),
    json: async () => body,
    text: async () => serialized,
    arrayBuffer: async () => new TextEncoder().encode(serialized).buffer
  };
}

async function withMockedGlobalFetch(mockFn, runFn) {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = mockFn;
  try {
    return await runFn();
  } finally {
    globalThis.fetch = originalFetch;
  }
}

async function withEphemeralHttpServer(app, runFn) {
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  try {
    return await runFn(baseUrl);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

// ============================================================================
// 1. MEIRE 13:25 — DIRECT ACCOMPANIMENT AVAILABILITY QUERY & BIDIRECTIONAL RECOVERY
// ============================================================================

test('1A. Meire 13:25 ("Hj não tem arroz com brócolis nem purê?") — forceRefresh bypasses stale cache, filters both Consultar_produtos_cardapio & Consultar_adicionais_produto via XData ["{UUID}"], overrides stale RAG/favorites, and self-heals DB', async () => {
  resetGastrofoodFirewallStateForTests();
  resetContinuityDigestCacheForTests();

  const originalGetGenAI = AutomationWorker.getGenAI;
  const disponibilityCalls = [];

  // Live ERP state at 13:25: main products + 8 sides are Status=1; Arroz c/ Brócolis, Purê, and Banana Frita are omitted!
  const liveActiveProductUuids = [
    FRANGO_MILANESA_ID,
    PLUS_SALADA_ID,
    DESCARTAVEIS_NAO_UUID,
    ...ACTIVE_EIGHT_SIDE_UUIDS
  ];
  const liveActiveGroupUuids = [REFEICOES_GROUP_ID, LANCHES_GROUP_ID];

  // Pre-seed the 60s GastroFood disponibility cache WITH stale `true` entries for Arroz c/ Brócolis and Purê
  // to prove `isCustomerAvailabilityChallenge` forces a live refresh (`forceRefresh: true`)!
  await filterAvailableGastrofoodProductIds({
    storeId: STORE_ID,
    productIds: [...liveActiveProductUuids, ARROZ_BROCOLIS_UUID, PURE_UUID],
    fetchImpl: async (_url, opts) => {
      const parsed = JSON.parse(opts.body);
      return makeJsonHttpResponse(200, parsed); // Pretend everything was active 10s ago
    }
  });

  assert.equal(
    isCustomerAvailabilityChallenge('Hj não tem arroz com brócolis nem purê?'),
    true,
    'Meire 13:25 message must be recognized as a customer availability challenge'
  );

  const mockSb = createMeireInMemorySupabase({
    companies: [
      {
        id: TENANT_ID,
        name: 'Burguer Plus',
        global_ai_enabled: true,
        settings: buildBurguerPlusSettings()
      }
    ],
    contacts: [
      {
        id: CONTACT_ID,
        tenant_id: TENANT_ID,
        name: 'Meire Santos',
        phone: MEIRE_PHONE,
        whatsapp_jid: MEIRE_JID,
        customer_profile: {
          total_orders: 9,
          favorite_items: ['Filé de Frango a Milanesa com Purê e Arroz puxado no Brócolis'],
          preferred_payment: 'Cartão de Crédito'
        }
      }
    ],
    conversations: [
      {
        id: CONV_ID,
        tenant_id: TENANT_ID,
        contact_id: CONTACT_ID,
        instance_id: INSTANCE_ID,
        status: 'bot',
        ai_paused: false
      }
    ],
    messages: [
      {
        id: 'msg-132520',
        tenant_id: TENANT_ID,
        conversation_id: CONV_ID,
        sender_type: 'client',
        direction: 'inbound',
        timestamp: new Date(Date.now() - 40_000).toISOString(),
        text_content: 'Boa tarde tudo bem?'
      },
      {
        id: 'msg-132539',
        tenant_id: TENANT_ID,
        conversation_id: CONV_ID,
        sender_type: 'bot',
        direction: 'outbound',
        timestamp: new Date(Date.now() - 20_000).toISOString(),
        text_content: 'Boa tarde, Meire! Tudo ótimo por aqui 😊 Confira nosso cardápio: https://www.burguerplus.com.br/loja/burguerplus'
      }
    ]
  });

  let capturedSystemPrompt = '';
  const capturedToolResponses = [];
  let modelTurnCount = 0;

  // Stale RAG instructions simulating `cardapio_digital_auto_healed.txt` + auto-RAG chunk `36915b32`
  const staleRagInstructions =
    `[Fonte 1: cardapio_digital_auto_healed.txt > Refeições]\n` +
    `FILÉ DE FRANGO A MILANESA (R$ 46,00) — Acompanhamentos disponíveis: Arroz Branco, Arroz puxado no Brocolis, Purê, Banana Frita, Feijão, Farofa, Fritas.\n` +
    `[Fonte 2: auto-rag-trainer chunk 36915b32]\n` +
    `Quando o cliente perguntar pelos acompanhamentos do almoço, informe que temos Arroz puxado no Brócolis, Purê de batata e Banana Frita.`;

  AutomationWorker.getGenAI = () => ({
    getGenerativeModel(cfg) {
      const isJsonDraft = cfg?.generationConfig?.responseMimeType === 'application/json';
      if (!isJsonDraft && cfg?.systemInstruction?.parts?.[0]?.text) {
        capturedSystemPrompt = cfg.systemInstruction.parts[0].text;
      }
      return {
        async generateContent(req) {
          if (isJsonDraft) {
            return {
              response: {
                candidates: [{ content: { parts: [{ text: '{"jsOrder":{}}' }] } }],
                functionCalls: () => [],
                text: () => '{"jsOrder":{}}'
              }
            };
          }
          const contents = req?.contents || [];
          for (const entry of contents) {
            for (const part of (entry?.parts || [])) {
              if (part?.functionResponse) {
                capturedToolResponses.push(part.functionResponse);
              }
            }
          }

          modelTurnCount += 1;
          if (modelTurnCount === 1) {
            const fcParts = [
              {
                functionCall: {
                  name: 'Consultar_produtos_cardapio',
                  args: { termo_busca: 'arroz com brócolis e purê' }
                }
              },
              {
                functionCall: {
                  name: 'Consultar_adicionais_produto',
                  args: { nome_produto: 'arroz com brócolis e purê' }
                }
              },
              {
                functionCall: {
                  name: 'Consultar_adicionais_produto',
                  args: { produto_id: FRANGO_MILANESA_ID }
                }
              }
            ];
            return {
              response: {
                candidates: [{ content: { role: 'model', parts: fcParts } }],
                functionCalls: () => fcParts.map((p) => p.functionCall),
                text: () => ''
              }
            };
          }

          const honestReply =
            'Oi, Meire! Conferi agora aqui na cozinha e hoje infelizmente estamos sem *Arroz puxado no Brócolis* e sem *Purê* (acabaram/estão indisponíveis hoje). 🙏 ' +
            'Como acompanhamentos fresquinhos disponíveis agora temos: *Arroz Branco, Feijão, Salada, Legumes cozidos a vapor, Farofa, Ovo Frito, Fritas e Batata Palha*! Qual prato você gostaria de montar hoje? 😊';
          return {
            response: {
              candidates: [{ content: { role: 'model', parts: [{ text: honestReply }] } }],
              functionCalls: () => [],
              text: () => honestReply
            }
          };
        }
      };
    }
  });

  try {
    const reply1325 = await withMockedGlobalFetch(
      async (url, opts = {}) => {
        const u = String(url);
        if (u.includes('/PedidoCardapioService/ValidateProductsByDisponibility')) {
          const parsedBody = JSON.parse(opts.body);
          disponibilityCalls.push({ endpoint: 'ValidateProductsByDisponibility', body: parsedBody });
          return makeJsonHttpResponse(
            200,
            liveActiveProductUuids.map((id) => `{${id}}`)
          );
        }
        if (u.includes('/PedidoCardapioService/ValidateGroupsByDisponibility')) {
          const parsedBody = JSON.parse(opts.body);
          disponibilityCalls.push({ endpoint: 'ValidateGroupsByDisponibility', body: parsedBody });
          return makeJsonHttpResponse(
            200,
            liveActiveGroupUuids.map((id) => `{${id}}`)
          );
        }
        if (u.includes('GetHorarioAtendimento')) {
          return makeJsonHttpResponse(200, { result: true, open: true });
        }
        return makeJsonHttpResponse(200, { value: [] });
      },
      async () =>
        AutomationWorker.generateResponse({
          tenantId: TENANT_ID,
          instanceId: INSTANCE_ID,
          conversationId: CONV_ID,
          contactId: CONTACT_ID,
          jid: MEIRE_JID,
          textMessage: 'Hj não tem arroz com brócolis nem purê?',
          botId: 'bot-luna-menu-1325',
          botSettings: {
            id: 'bot-luna-menu-1325',
            name: 'Luna Menu',
            endpoints: ['cardapio', 'pedido', 'cliente', 'frete']
          },
          botInstructions: staleRagInstructions,
          supabaseClient: mockSb
        })
    );

    // 1. Verify forceRefresh bypassed the pre-seeded cache and sent XData root array `["{UUID}", ...]`
    const prodDispCall = disponibilityCalls.find((c) => c.endpoint === 'ValidateProductsByDisponibility');
    assert.ok(prodDispCall, 'ValidateProductsByDisponibility must be called live on availability challenge');
    assert.ok(Array.isArray(prodDispCall.body), 'XData body must be a root JSON Array');
    assert.ok(
      prodDispCall.body.every((item) => /^\{[0-9A-F-]{36}\}$/i.test(item)),
      'Every element in ValidateProductsByDisponibility payload must be a braced "{UUID}" string'
    );
    assert.ok(prodDispCall.body.includes(`{${ARROZ_BROCOLIS_UUID}}`));
    assert.ok(prodDispCall.body.includes(`{${PURE_UUID}}`));

    // 2. Verify `Consultar_produtos_cardapio` tool output
    const cardapioToolRes = capturedToolResponses.find((r) => r.name === 'Consultar_produtos_cardapio')?.response;
    assert.ok(cardapioToolRes, 'Consultar_produtos_cardapio response must be captured');
    assert.equal(cardapioToolRes.indisponivel_agora, true);
    assert.ok(
      Array.isArray(cardapioToolRes.indisponivel_agora_no_gastrofood) &&
        cardapioToolRes.indisponivel_agora_no_gastrofood.includes('Arroz puxado no Brocolis') &&
        cardapioToolRes.indisponivel_agora_no_gastrofood.includes('Purê'),
      `Expected both paused sides in Consultar_produtos_cardapio, got: ${JSON.stringify(cardapioToolRes.indisponivel_agora_no_gastrofood)}`
    );
    assert.ok(
      Array.isArray(cardapioToolRes.acompanhamentos_ativos_disponiveis_hoje) &&
        cardapioToolRes.acompanhamentos_ativos_disponiveis_hoje.includes('Arroz Branco') &&
        !cardapioToolRes.acompanhamentos_ativos_disponiveis_hoje.includes('Arroz puxado no Brocolis') &&
        !cardapioToolRes.acompanhamentos_ativos_disponiveis_hoje.includes('Purê') &&
        !cardapioToolRes.acompanhamentos_ativos_disponiveis_hoje.includes('Banana Frita')
    );

    // 3. Verify direct `Consultar_adicionais_produto` (before choosing a main dish!) + parent dish query
    const addonResponses = capturedToolResponses
      .filter((r) => r.name === 'Consultar_adicionais_produto')
      .map((r) => r.response);
    assert.equal(addonResponses.length, 2);

    const directSideRes = addonResponses.find((r) => r.consulta_acompanhamento_direta === true);
    assert.ok(directSideRes, 'Direct accompaniment query before choosing a main dish must succeed');
    assert.equal(directSideRes.disponivel, false);
    assert.equal(directSideRes.indisponivel_agora, true);
    assert.ok(directSideRes.indisponivel_agora_no_gastrofood.includes('Arroz puxado no Brocolis'));
    assert.ok(directSideRes.indisponivel_agora_no_gastrofood.includes('Purê'));
    assert.ok(!directSideRes.acompanhamentos_ativos_disponiveis_hoje.includes('Purê'));
    assert.ok(!directSideRes.acompanhamentos_ativos_disponiveis_hoje.includes('Banana Frita'));

    const frangoAddonsRes = addonResponses.find((r) => r.produto_id === FRANGO_MILANESA_ID);
    assert.ok(frangoAddonsRes, 'Parent dish Consultar_adicionais_produto must return Filé de Frango a Milanesa');
    const activeReturnedSideNames = (frangoAddonsRes.passos_adicionais?.[0]?.opcoes || []).map((o) => o.descricao || o.nome);
    assert.equal(activeReturnedSideNames.length, 8, 'Only the 8 active ERP options may be returned');
    assert.ok(!activeReturnedSideNames.includes('Arroz puxado no Brocolis'));
    assert.ok(!activeReturnedSideNames.includes('Purê'));
    assert.ok(!activeReturnedSideNames.includes('Banana Frita'));
    assert.ok(frangoAddonsRes.opcoes_indisponiveis_pausadas_agora.includes('Arroz puxado no Brocolis'));
    assert.ok(frangoAddonsRes.opcoes_indisponiveis_pausadas_agora.includes('Purê'));
    assert.ok(frangoAddonsRes.opcoes_indisponiveis_pausadas_agora.includes('Banana Frita'));

    // 4. Verify `liveAvailability.promptBlock` overrides stale RAG chunks and `customer_profile` favorites
    const ragPos = capturedSystemPrompt.indexOf('cardapio_digital_auto_healed.txt');
    const profileFavPos = capturedSystemPrompt.indexOf('Filé de Frango a Milanesa com Purê');
    const radarPos = capturedSystemPrompt.indexOf('[🚫 RADAR AO VIVO GASTROFOOD — ITENS, CATEGORIAS E ACOMPANHAMENTOS INDISPONÍVEIS/PAUSADOS AGORA]');
    assert.ok(ragPos !== -1, 'Stale RAG fixture must be present earlier in prompt');
    assert.ok(profileFavPos !== -1, 'Customer profile favorite fixture must be present earlier in prompt');
    assert.ok(radarPos > ragPos && radarPos > profileFavPos, 'Live GastroFood Radar block must appear AFTER stale RAG & profile favorites to override them');
    assert.match(capturedSystemPrompt, /Arroz puxado no Brocolis \("arroz com brócolis"\)/);
    assert.match(capturedSystemPrompt, /Purê \("purê de batata"\)/);
    assert.match(capturedSystemPrompt, /Banana Frita/);

    // 5. Verify Supabase `cardapio_opcoes` self-heal marked `Arroz puxado no Brocolis` & `Purê` as `ativo: false`
    await new Promise((r) => setTimeout(r, 15));
    const dbBrocolis = mockSb.tables.cardapio_opcoes.find((o) => o.produto_opcao_id === ARROZ_BROCOLIS_UUID);
    const dbPure = mockSb.tables.cardapio_opcoes.find((o) => o.produto_opcao_id === PURE_UUID);
    assert.equal(dbBrocolis.ativo, false, 'Self-heal must mark Arroz puxado no Brocolis ativo=false in cardapio_opcoes');
    assert.equal(dbPure.ativo, false, 'Self-heal must mark Purê ativo=false in cardapio_opcoes');
    assert.match(reply1325, /sem \*Arroz puxado no Brócolis\* e sem \*Purê\*/);
  } finally {
    AutomationWorker.getGenAI = originalGetGenAI;
  }
});

test('1B. Bidirectional Pause -> Unpause Recovery — when Purê returns in ValidateProductsByDisponibility, evaluateStoreWideLiveCatalogAvailability marks it active again (reactivatedDbOptionIds)', async () => {
  resetGastrofoodFirewallStateForTests();
  const seed = buildStaleSupabaseCatalogRows();

  const passosMap = new Map([
    [
      FRANGO_MILANESA_ID,
      [
        {
          ...seed.cardapio_passos[0],
          opcoes: seed.cardapio_opcoes.filter((o) => o.passo_id === STEP_ACOMP_ID && o.ativo !== false),
          _inactiveOpcoes: seed.cardapio_opcoes.filter((o) => o.passo_id === STEP_ACOMP_ID && o.ativo === false)
        }
      ]
    ]
  ]);

  // Phase 1: Both Arroz c/ Brócolis and Purê are paused in ERP
  const evalPaused = await evaluateStoreWideLiveCatalogAvailability({
    storeId: STORE_ID,
    groups: seed.cardapio_grupos,
    products: seed.cardapio_produtos,
    passosMap,
    forceRefresh: true,
    fetchImpl: async (url) => {
      if (String(url).includes('ValidateGroupsByDisponibility')) {
        return makeJsonHttpResponse(200, [`{${REFEICOES_GROUP_ID}}`, `{${LANCHES_GROUP_ID}}`]);
      }
      return makeJsonHttpResponse(
        200,
        [FRANGO_MILANESA_ID, PLUS_SALADA_ID, ...ACTIVE_EIGHT_SIDE_UUIDS].map((id) => `{${id}}`)
      );
    }
  });

  assert.ok(evalPaused.unavailableDbOptionIds.includes(ARROZ_BROCOLIS_UUID));
  assert.ok(evalPaused.unavailableDbOptionIds.includes(PURE_UUID));
  applyLiveDisponibilityToPassosMap(passosMap, evalPaused.availableProductSet, {
    mutate: true,
    restoreReactivated: true
  });
  assert.equal(
    passosMap.get(FRANGO_MILANESA_ID)[0].opcoes.some((o) => o.produto_opcao_id === PURE_UUID),
    false,
    'Purê must be moved to _inactiveOpcoes while paused'
  );

  // Phase 2: Kitchen unpauses Purê in GastroFood ERP (`Status: 1`), while Arroz c/ Brócolis remains paused (`Status: 3`)
  const evalUnpaused = await evaluateStoreWideLiveCatalogAvailability({
    storeId: STORE_ID,
    groups: seed.cardapio_grupos,
    products: seed.cardapio_produtos,
    passosMap,
    forceRefresh: true,
    fetchImpl: async (url) => {
      if (String(url).includes('ValidateGroupsByDisponibility')) {
        return makeJsonHttpResponse(200, [`{${REFEICOES_GROUP_ID}}`, `{${LANCHES_GROUP_ID}}`]);
      }
      return makeJsonHttpResponse(
        200,
        [FRANGO_MILANESA_ID, PLUS_SALADA_ID, PURE_UUID, ...ACTIVE_EIGHT_SIDE_UUIDS].map((id) => `{${id}}`)
      );
    }
  });

  assert.ok(
    evalUnpaused.reactivatedDbOptionIds.includes(PURE_UUID),
    `Expected Purê (${PURE_UUID}) in reactivatedDbOptionIds, got: ${JSON.stringify(evalUnpaused.reactivatedDbOptionIds)}`
  );
  assert.equal(
    evalUnpaused.pausedStepOptions.some((o) => o.id === PURE_UUID),
    false,
    'Purê must no longer appear in pausedStepOptions after unpausing'
  );
  assert.equal(
    evalUnpaused.pausedStepOptions.some((o) => o.id === ARROZ_BROCOLIS_UUID),
    true,
    'Arroz puxado no Brocolis must remain paused'
  );

  applyLiveDisponibilityToPassosMap(passosMap, evalUnpaused.availableProductSet, {
    mutate: true,
    restoreReactivated: true
  });
  assert.equal(
    passosMap.get(FRANGO_MILANESA_ID)[0].opcoes.some((o) => o.produto_opcao_id === PURE_UUID && o.ativo === true),
    true,
    'Purê must be restored into active step.opcoes immediately upon ERP reactivation'
  );
});

// ============================================================================
// 2. NO SILENT FUZZY-SWAP ON PAUSED ACCOMPANIMENTS
// ============================================================================

test('2. Paused accompaniments ("Banana Frita", "Arroz puxado no Brocolis") are NEVER silently fuzzy-swapped to "Fritas" or "Arroz Branco", blocking cleanly with bloqueado_item_indisponivel', async () => {
  resetGastrofoodFirewallStateForTests();
  const seed = buildStaleSupabaseCatalogRows();

  // Active options contain `Fritas` and `Arroz Branco`; `_inactiveOpcoes` contains `Banana Frita`, `Arroz puxado no Brocolis`, `Purê`
  const activeStepOpts = seed.cardapio_opcoes.filter(
    (o) =>
      o.passo_id === STEP_ACOMP_ID &&
      ![BANANA_FRITA_UUID, ARROZ_BROCOLIS_UUID, PURE_UUID].includes(o.produto_opcao_id)
  );
  const inactiveStepOpts = seed.cardapio_opcoes
    .filter((o) => [BANANA_FRITA_UUID, ARROZ_BROCOLIS_UUID, PURE_UUID].includes(o.produto_opcao_id))
    .map((o) => ({ ...o, ativo: false }));

  const stepsForFrango = [
    {
      ...seed.cardapio_passos[0],
      opcoes: activeStepOpts,
      _inactiveOpcoes: inactiveStepOpts
    },
    {
      ...seed.cardapio_passos[1],
      opcoes: seed.cardapio_opcoes.filter((o) => o.passo_id === STEP_DESCART_ID),
      _inactiveOpcoes: []
    }
  ];

  // 2A. Direct unit check on `matchOptionAcrossSteps`
  assert.equal(
    matchOptionAcrossSteps(stepsForFrango, { name: 'Banana Frita' }),
    null,
    'Banana Frita MUST NOT fuzzy-match to active "Fritas"'
  );
  assert.equal(
    matchOptionAcrossSteps(stepsForFrango, { name: 'Arroz puxado no Brocolis' }),
    null,
    'Arroz puxado no Brocolis MUST NOT fuzzy-match to active "Arroz Branco"'
  );
  assert.equal(
    matchOptionAcrossSteps(stepsForFrango, { name: 'arroz com brócolis' }),
    null,
    'arroz com brócolis alias MUST NOT fuzzy-match to active "Arroz Branco"'
  );
  // Active options still match normally
  assert.equal(matchOptionAcrossSteps(stepsForFrango, { name: 'Fritas' })?.option?.descricao, 'Fritas');
  assert.equal(matchOptionAcrossSteps(stepsForFrango, { name: 'Arroz Branco' })?.option?.descricao, 'Arroz Branco');

  // 2B. Full order normalization + `validateGastrofoodCartAvailability` + `enforceGastrofoodPreOrderFirewall`
  const catalog = {
    grupos: seed.cardapio_grupos,
    produtos: seed.cardapio_produtos,
    passosByProduto: new Map([[FRANGO_MILANESA_ID, stepsForFrango]])
  };

  for (const [pausedSideName, pausedSideUuid] of [
    ['Banana Frita', BANANA_FRITA_UUID],
    ['Arroz puxado no Brocolis', ARROZ_BROCOLIS_UUID]
  ]) {
    const normalized = resolveAndNormalizeGastrofoodOrder(
      {
        fkStore: STORE_ID,
        module: 2, // Retirada so we isolate availability firewall cleanly
        pagto: 'Cartão de Crédito',
        custumer: { NomeRazao: 'Meire Santos', Ddi: '55', Telefone: '11962969984' },
        items: [
          {
            id: FRANGO_MILANESA_ID,
            code: '554',
            name: 'FILÉ DE FRANGO A MILANESA',
            amount: 1,
            price: 46,
            itemsCuston: [
              { name: 'Arroz Branco', amount: 1 },
              { name: pausedSideName, amount: 1 },
              { name: 'Não.', amount: 1 }
            ]
          }
        ]
      },
      catalog,
      STORE_ID
    );

    const custNames = normalized.payload.jsOrder.items[0].itemsCuston.map((c) => c.name);
    assert.ok(
      !custNames.includes('Fritas'),
      `Ordering "${pausedSideName}" must NEVER inject "Fritas" into itemsCuston: ${JSON.stringify(custNames)}`
    );
    assert.equal(
      custNames.filter((n) => n === 'Arroz Branco').length,
      1,
      `Ordering "${pausedSideName}" must NEVER duplicate "Arroz Branco" in itemsCuston: ${JSON.stringify(custNames)}`
    );
    assert.ok(
      normalized.payload.jsOrder.items[0].itemsCuston.some((c) => c.id === pausedSideUuid),
      `Paused option "${pausedSideName}" must retain its exact UUID ${pausedSideUuid} in itemsCuston for firewall blocking`
    );

    const availCheck = await validateGastrofoodCartAvailability({
      jsOrder: normalized.payload.jsOrder,
      companySettings: buildBurguerPlusSettings(),
      availabilityTargets: normalized.availabilityTargets,
      catalog,
      fetchImpl: async (url) => {
        if (String(url).includes('ValidateGroupsByDisponibility')) {
          return makeJsonHttpResponse(200, [`{${REFEICOES_GROUP_ID}}`]);
        }
        return makeJsonHttpResponse(
          200,
          [FRANGO_MILANESA_ID, DESCARTAVEIS_NAO_UUID, ...ACTIVE_EIGHT_SIDE_UUIDS].map((id) => `{${id}}`)
        );
      }
    });

    assert.equal(availCheck.available, false, `Cart containing paused "${pausedSideName}" must fail availability validation`);
    assert.ok(
      availCheck.unavailableProducts.some((it) => it.id === pausedSideUuid),
      `Unavailable items must pinpoint exact UUID ${pausedSideUuid} for "${pausedSideName}", got: ${JSON.stringify(availCheck.unavailableProducts)}`
    );

    const firewallRes = await enforceGastrofoodPreOrderFirewall({
      tenantId: TENANT_ID,
      conversationId: CONV_ID,
      finalPayload: normalized.payload,
      companySettings: buildBurguerPlusSettings(),
      contactInfo: { id: CONTACT_ID, name: 'Meire Santos', phone: MEIRE_PHONE },
      catalog,
      availabilityTargets: normalized.availabilityTargets,
      fetchImpl: async (url) => {
        const u = String(url);
        if (u.includes('GetHorarioAtendimento')) {
          return makeJsonHttpResponse(200, { result: true, open: true });
        }
        if (u.includes('ValidateGroupsByDisponibility')) {
          return makeJsonHttpResponse(200, [`{${REFEICOES_GROUP_ID}}`]);
        }
        if (u.includes('ValidateProductsByDisponibility')) {
          return makeJsonHttpResponse(
            200,
            [FRANGO_MILANESA_ID, DESCARTAVEIS_NAO_UUID, ...ACTIVE_EIGHT_SIDE_UUIDS].map((id) => `{${id}}`)
          );
        }
        return makeJsonHttpResponse(200, []);
      }
    });

    assert.equal(firewallRes.action, 'block');
    assert.equal(firewallRes.toolResult?.sucesso, false);
    assert.equal(firewallRes.toolResult?.bloqueado_item_indisponivel, true);
    assert.ok(
      firewallRes.toolResult?.itens_indisponiveis?.some((label) =>
        label.toLowerCase().includes(pausedSideName.toLowerCase().split(' ')[0])
      ),
      `Expected "${pausedSideName}" in itens_indisponiveis: ${JSON.stringify(firewallRes.toolResult?.itens_indisponiveis)}`
    );
  }
});

// ============================================================================
// 3. CONVERSAR COM IA (`mode: 'conversation_steering'`) — 13:28 COURSE-CORRECTION
// ============================================================================

test('3. Conversar com IA (13:28 mode: "conversation_steering") — immediate WhatsApp outreach + AI unpause, zero "pronta para envio", zero 260-char truncation on >350-char multi-paragraph message, factual correction, explicit restraint, and cache invalidation', async () => {
  resetGastrofoodFirewallStateForTests();
  resetContinuityDigestCacheForTests();

  const sentWhatsAppPayloads = [];
  const tenantApiKey = 'sk-burguer-plus-meire-test';
  const mockSb = createMeireInMemorySupabase({
    companies: [
      {
        id: TENANT_ID,
        name: 'Burguer Plus',
        global_api_key: tenantApiKey,
        global_ai_enabled: true,
        settings: buildBurguerPlusSettings()
      }
    ],
    contacts: [
      {
        id: CONTACT_ID,
        tenant_id: TENANT_ID,
        instance_id: INSTANCE_ID,
        name: 'Meire Santos',
        phone: MEIRE_PHONE,
        whatsapp_jid: MEIRE_JID,
        bot_status: 'paused'
      }
    ],
    conversations: [
      {
        id: CONV_ID,
        tenant_id: TENANT_ID,
        contact_id: CONTACT_ID,
        instance_id: INSTANCE_ID,
        status: 'open',
        ai_paused: true,
        ai_paused_manually: true
      }
    ],
    bots: [
      {
        id: 'bot-luna-pedido',
        tenant_id: TENANT_ID,
        name: 'Luna Pedido',
        status: 'active',
        autoReply: true,
        channels: [INSTANCE_ID],
        enabled_endpoints: ['cardapio', 'pedido', 'cliente', 'frete']
      }
    ],
    whatsapp_instances: [
      {
        id: INSTANCE_ID,
        tenant_id: TENANT_ID,
        name: 'FoodNext',
        status: 'connected',
        settings: {}
      }
    ],
    messages: [
      {
        id: 'msg-132743',
        tenant_id: TENANT_ID,
        conversation_id: CONV_ID,
        sender_type: 'bot',
        direction: 'outbound',
        timestamp: new Date(Date.now() - 50_000).toISOString(),
        text_content: 'Perfeito, Meire! Anotei 1x Filé de Frango à Milanesa com Arroz puxado no Brócolis e Purê.'
      }
    ]
  });

  // Pre-seed BOTH continuity memory cache AND GastroFood 60s disponibility cache before 13:28 steering
  const preContinuity = await fetchAndBuildConversationContinuityContext({
    supabaseClient: mockSb,
    tenantId: TENANT_ID,
    conversationId: CONV_ID,
    contactId: CONTACT_ID,
    contactRow: mockSb.tables.contacts[0]
  });
  assert.equal(preContinuity.activeOperatorDirectives.length, 0);

  let gastroDispLiveFetchCount = 0;
  await filterAvailableGastrofoodProductIds({
    storeId: STORE_ID,
    productIds: [FRANGO_MILANESA_ID, ARROZ_BROCOLIS_UUID, PURE_UUID],
    fetchImpl: async () => {
      gastroDispLiveFetchCount += 1;
      return makeJsonHttpResponse(200, [`{${FRANGO_MILANESA_ID}}`, `{${ARROZ_BROCOLIS_UUID}}`, `{${PURE_UUID}}`]);
    }
  });
  assert.equal(gastroDispLiveFetchCount, 1);

  // Long (> 410 chars) multi-paragraph customer message ending in `"para o seu frango à milanesa? 😊"`
  // (reproducing the exact 260-char slice bug from #175 that previously cut right at `"para o seu "`).
  const longMultiParagraphCustomerMessage =
    'Oi, Meire! Peço mil desculpas pelo meu engano agora há pouco! 🙏 Acabei de confirmar diretamente com a nossa cozinha e, infelizmente, tanto o *Arroz puxado no Brócolis* quanto o *Purê* acabaram de esgotar agora há pouco — como a baixa tinha acabado de acontecer, eu ainda não tinha visto aqui.\n\n' +
    'Hoje temos fresquinhos: *Arroz Branco, Feijão, Salada, Legumes cozidos a vapor, Farofa, Ovo Frito, Fritas e Batata Palha*. Quais deles você prefere escolher no lugar para o seu frango à milanesa? 😊';
  assert.ok(longMultiParagraphCustomerMessage.length > 380, 'Customer message must exceed 350 chars');

  let nextMockPlan = {
    actions: ['NOTIFY_CUSTOMER', 'RESUME_PAUSED_CONVERSATION'],
    // Intentionally return the legacy confusing draft phrasing to prove `alignOperatorReplyWithExecution` sanitizes it!
    operatorReply: 'Elaborei uma sugestão de mensagem pedindo desculpas. A mensagem já está pronta para envio.',
    customerOutreachDraft: longMultiParagraphCustomerMessage
  };

  const copilotDeps = {
    genAI: null,
    skipGastrofoodScheduleFetch: true,
    planActions: async () => nextMockPlan,
    sessionManager: {
      getSocketOrWake: async () => ({ user: { id: '5511947758860@s.whatsapp.net' } })
    },
    resolveTargetJid: async (_sock, rawTarget) => rawTarget,
    sendFinalResponse: async (params, text) => {
      sentWhatsAppPayloads.push({ jid: params.jid, text, conversationId: params.conversationId });
      mockSb.tables.messages.push({
        id: `msg-out-${sentWhatsAppPayloads.length}`,
        tenant_id: params.tenantId,
        conversation_id: params.conversationId,
        sender_type: 'bot',
        direction: 'outbound',
        timestamp: new Date().toISOString(),
        text_content: text
      });
      return { sent: true, cleanText: text };
    }
  };

  const app = express();
  app.use(express.json());
  app.use('/api/v1/crm-copilot', createCrmCopilotRouter({ supabase: mockSb, deps: copilotDeps }));

  await withEphemeralHttpServer(app, async (baseUrl) => {
      // 3A. Simulate exact `ChatDashboard.tsx` (`chatMode === 'ai_steering'`) submission at 13:28:35
      const ronaldo1328Text =
        'Chat não tem la no GastroFood nem o arros com brocolis nem o pure, explique que acabou agora pou e por isso voce não sabia';

      // Step 1 of ChatDashboard.tsx: insert operator's `contact_notes` row
      const { data: insertedOpNotes } = await mockSb
        .from('contact_notes')
        .insert({
          tenant_id: TENANT_ID,
          contact_id: CONTACT_ID,
          content: ronaldo1328Text,
          created_by_name: 'Ronaldo Clemente',
          media_metadata: {
            conversation_id: CONV_ID,
            active_chat_id: CONTACT_ID,
            target: 'ai_crm_copilot',
            source: 'ai_conversation_steering',
            category: 'operator_conversation_directive',
            active_directive: true,
            operator_directive: ronaldo1328Text
          },
          is_task: false,
          checklist_items: [],
          task_completed: false
        })
        .select('*');
      const operatorSourceNote = insertedOpNotes[0];

      // Step 2 of ChatDashboard.tsx: POST /api/v1/crm-copilot/interact with exact frontend payload keys
      const res1328 = await fetch(`${baseUrl}/api/v1/crm-copilot/interact`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-tenant-id': TENANT_ID,
          'x-api-key': tenantApiKey
        },
        body: JSON.stringify({
          mode: 'conversation_steering',
          tenantId: TENANT_ID,
          tenant_id: TENANT_ID,
          contactId: CONTACT_ID,
          contact_id: CONTACT_ID,
          conversationId: CONV_ID,
          conversation_id: CONV_ID,
          operatorName: 'Ronaldo Clemente',
          operator_name: 'Ronaldo Clemente',
          text: ronaldo1328Text,
          instructionText: ronaldo1328Text,
          instruction: ronaldo1328Text,
          mediaUrl: null,
          media_url: null,
          mediaType: null,
          media_type: null,
          sourceNoteId: operatorSourceNote.id,
          source_note_id: operatorSourceNote.id
        })
      });

      assert.equal(res1328.status, 200);
      const body1328 = await res1328.json();

      // Verify response JSON shape contract (`ok`, `actions`, `actionsExecuted`, `customerMessageSent`, `replyNote`, `metadata`)
      assert.equal(body1328.ok, true);
      assert.deepEqual(body1328.actions, ['NOTIFY_CUSTOMER', 'RESUME_PAUSED_CONVERSATION']);
      assert.deepEqual(body1328.actionsExecuted, ['NOTIFY_CUSTOMER', 'RESUME_PAUSED_CONVERSATION']);
      assert.equal(body1328.customerMessageSent, true);
      assert.equal(body1328.conversationResumed, true);
      assert.deepEqual(body1328.prohibitedItems, ['arroz com brócolis', 'purê']);
      assert.deepEqual(body1328.metadata.prohibited_items, ['arroz com brócolis', 'purê']);
      assert.equal(body1328.metadata.source, 'ai_conversation_steering');
      assert.equal(body1328.metadata.category, 'operator_conversation_directive');
      assert.equal(body1328.metadata.active_directive, true);
      assert.equal(body1328.metadata.customer_message_sent, true);

      // Verify immediate WhatsApp dispatch + AI unpaused in `conversations` & `contacts`
      assert.equal(sentWhatsAppPayloads.length, 1);
      assert.equal(sentWhatsAppPayloads[0].text, longMultiParagraphCustomerMessage);
      assert.equal(mockSb.tables.conversations[0].ai_paused, false);
      assert.equal(mockSb.tables.conversations[0].ai_paused_manually, false);
      assert.equal(mockSb.tables.conversations[0].status, 'bot');
      assert.equal(mockSb.tables.contacts[0].bot_status, 'active');

      // Verify `operatorReply` inside `replyNote.content` confirms completed dispatch (`✅ ...`) and NEVER says "pronta para envio" or "elaborei uma sugestão"
      const noteContent1328 = body1328.replyNote.content;
      assert.match(noteContent1328, /🤖 \*\*\[LUNA COPILOTO IA — ORIENTAÇÃO APLICADA NO ATENDIMENTO\]\*\*/);
      assert.match(noteContent1328, /✅ Orientação acatada!/);
      assert.doesNotMatch(noteContent1328, /pront[oa]s?\s+para\s+(?:o\s+)?envio/i);
      assert.doesNotMatch(noteContent1328, /elaborei\s+uma?\s+sugest[aã]o/i);

      // Verify full >350-char multi-paragraph blockquote (`> `) with ZERO 260-char mid-word truncation
      assert.ok(
        noteContent1328.includes('para o seu frango à milanesa? 😊'),
        `Expected full >380-char ending without 260-char truncation in:\n${noteContent1328}`
      );
      const quoteLines = noteContent1328.split('\n').filter((l) => l.startsWith('>'));
      assert.equal(quoteLines.length, 3, 'Multi-paragraph message must format paragraph 1, blank ">" divider, and paragraph 2 as clean blockquotes');
      assert.equal(quoteLines[1].trim(), '>');

      // Verify GastroFood disponibility cache was invalidated (a non-forceRefresh call now hits `fetchImpl` live!)
      await filterAvailableGastrofoodProductIds({
        storeId: STORE_ID,
        productIds: [FRANGO_MILANESA_ID, ARROZ_BROCOLIS_UUID, PURE_UUID],
        forceRefresh: false,
        fetchImpl: async () => {
          gastroDispLiveFetchCount += 1;
          return makeJsonHttpResponse(200, [`{${FRANGO_MILANESA_ID}}`]);
        }
      });
      assert.equal(
        gastroDispLiveFetchCount,
        2,
        'GastroFood disponibility cache MUST have been invalidated by 13:28 Copilot menu/availability directive'
      );

      // 3B. Factual correction ("São duas refeições de frango à milanesa, corrija o resumo com a Meire" & pure factual without verb)
      nextMockPlan = {
        actions: ['ANSWER_OR_ADVISE_OPERATOR'], // Even if planner under-plans, `normalizeCopilotPlan` upgrades steering factual correction!
        operatorReply: '',
        customerOutreachDraft: ''
      };

      // Pause conversation again to prove factual steering unpauses + dispatches
      mockSb.tables.conversations[0].ai_paused = true;
      const factualInstruction = 'São duas refeições de frango à milanesa, corrija o resumo com a Meire';
      const deterministicPreview = buildDeterministicOperatorOutreachMessage({
        contact: { name: 'Meire Santos' },
        operatorDirective: factualInstruction
      });
      assert.doesNotMatch(
        deterministicPreview,
        /corrija o resumo com a Meire/i,
        'Deterministic outreach fallback must strip trailing operator meta-command'
      );

      const resFactual = await fetch(`${baseUrl}/api/v1/crm-copilot/interact`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-tenant-id': TENANT_ID,
          'x-api-key': tenantApiKey
        },
        body: JSON.stringify({
          mode: 'conversation_steering',
          tenant_id: TENANT_ID,
          contact_id: CONTACT_ID,
          // Also verify null conversationId fallback when ChatDashboard.tsx has conv_id unhydrated (`conversation_id: null`)
          conversation_id: null,
          operator_name: 'Ronaldo Clemente',
          instruction: 'São duas refeições de frango à milanesa e não apenas uma'
        })
      });
      const bodyFactual = await resFactual.json();
      assert.equal(bodyFactual.ok, true);
      assert.equal(bodyFactual.customerMessageSent, true);
      assert.equal(bodyFactual.metadata.conversation_id, CONV_ID, 'Null conversation_id must resolve active conversation automatically');
      assert.ok(bodyFactual.actions.includes('NOTIFY_CUSTOMER'));
      assert.ok(bodyFactual.actions.includes('RESUME_PAUSED_CONVERSATION'));
      assert.equal(mockSb.tables.conversations[0].ai_paused, false);
      assert.equal(sentWhatsAppPayloads.length, 2);

      // Also verify factual correction WITH explicit verb ("corrija o resumo com a Meire") via POST /interact
      const resFactualVerb = await fetch(`${baseUrl}/api/v1/crm-copilot/interact`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-tenant-id': TENANT_ID,
          'x-api-key': tenantApiKey
        },
        body: JSON.stringify({
          mode: 'conversation_steering',
          tenant_id: TENANT_ID,
          contact_id: CONTACT_ID,
          conversation_id: CONV_ID,
          operator_name: 'Ronaldo Clemente',
          instruction: factualInstruction
        })
      });
      const bodyFactualVerb = await resFactualVerb.json();
      assert.equal(bodyFactualVerb.ok, true);
      assert.equal(bodyFactualVerb.customerMessageSent, true);
      assert.equal(sentWhatsAppPayloads.length, 3);
      assert.doesNotMatch(sentWhatsAppPayloads[2].text, /corrija o resumo com a Meire/i);

      // 3C. Explicit restraint ("Apenas anote internamente, não envie mensagem ao cliente")
      mockSb.tables.conversations[0].ai_paused = true;
      nextMockPlan = {
        actions: ['NOTIFY_CUSTOMER', 'RESUME_PAUSED_CONVERSATION'], // Even if planner tries to send, restraint firewall blocks it!
        operatorReply: '',
        customerOutreachDraft: 'Mensagem que não deveria sair'
      };

      const resRestraint = await fetch(`${baseUrl}/api/v1/crm-copilot/interact`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-tenant-id': TENANT_ID,
          'x-api-key': tenantApiKey
        },
        body: JSON.stringify({
          mode: 'conversation_steering',
          tenant_id: TENANT_ID,
          contact_id: CONTACT_ID,
          conversation_id: CONV_ID,
          operator_name: 'Ronaldo Clemente',
          instruction: 'Apenas anote internamente, não envie mensagem ao cliente'
        })
      });
      const bodyRestraint = await resRestraint.json();
      assert.equal(bodyRestraint.ok, true);
      assert.equal(bodyRestraint.customerMessageSent, false);
      assert.ok(!bodyRestraint.actions.includes('NOTIFY_CUSTOMER'));
      assert.ok(!bodyRestraint.actions.includes('RESUME_PAUSED_CONVERSATION'));
      assert.equal(
        sentWhatsAppPayloads.length,
        3,
        'Explicit restraint ("não envie mensagem ao cliente") MUST send ZERO WhatsApp messages'
      );
      assert.equal(
        mockSb.tables.conversations[0].ai_paused,
        true,
        'Explicit restraint MUST NOT unpause a manually paused conversation'
      );
    });
});

// ============================================================================
// 4. SOVEREIGN PERSISTENCE ACROSS TURNS (13:29 -> 13:33 -> 13:36) & SUMMARY GUARD
// ============================================================================

test('4. Sovereign Persistence (13:29 -> 13:33 -> 13:36) — DIRETRIZ SOBERANA DO OPERADOR survives incident notes, blocks hallucinated "Temos sim... Purê" & "📋 RESUMO DO PEDIDO" with 2x Purê, blocks Enviar_pedido_gastrofood, and allows honest negative explanations', async () => {
  resetGastrofoodFirewallStateForTests();
  resetContinuityDigestCacheForTests();
  const originalGetGenAI = AutomationWorker.getGenAI;

  const ronaldo1328Text =
    'Chat não tem la no GastroFood nem o arros com brocolis nem o pure, explique que acabou agora pou e por isso voce não sabia';

  const nowIso = new Date().toISOString();
  const mockSb = createMeireInMemorySupabase({
    companies: [
      {
        id: TENANT_ID,
        name: 'Burguer Plus',
        global_ai_enabled: true,
        settings: buildBurguerPlusSettings()
      }
    ],
    contacts: [
      {
        id: CONTACT_ID,
        tenant_id: TENANT_ID,
        name: 'Meire Santos',
        phone: MEIRE_PHONE,
        whatsapp_jid: MEIRE_JID,
        customer_profile: {}
      }
    ],
    conversations: [
      {
        id: CONV_ID,
        tenant_id: TENANT_ID,
        contact_id: CONTACT_ID,
        instance_id: INSTANCE_ID,
        status: 'bot',
        ai_paused: false
      }
    ],
    messages: [
      {
        id: 'm-1328-apology',
        tenant_id: TENANT_ID,
        conversation_id: CONV_ID,
        sender_type: 'bot',
        direction: 'outbound',
        timestamp: nowIso,
        text_content: 'Oi, Meire! Peço desculpas, o arroz com brócolis e o purê acabaram agora há pouco.'
      }
    ],
    // Includes paired frontend note + Copilot reply note + an `ai_reported_anomaly` incident note
    // (proving incident notes NEVER cause operator steering directives to be dropped!)
    contact_notes: [
      {
        id: 'note-op-1328',
        tenant_id: TENANT_ID,
        contact_id: CONTACT_ID,
        content: ronaldo1328Text,
        created_by_name: 'Ronaldo Clemente',
        created_at: nowIso,
        media_metadata: {
          conversation_id: CONV_ID,
          target: 'ai_crm_copilot',
          source: 'ai_conversation_steering',
          category: 'operator_conversation_directive',
          active_directive: true,
          operator_directive: ronaldo1328Text
        }
      },
      {
        id: 'note-bot-1328',
        tenant_id: TENANT_ID,
        contact_id: CONTACT_ID,
        content: '🤖 **[LUNA COPILOTO IA — ORIENTAÇÃO APLICADA NO ATENDIMENTO]**\n\n✅ Orientação acatada!',
        created_by_name: '🤖 Luna Copiloto IA',
        created_at: nowIso,
        media_metadata: {
          conversation_id: CONV_ID,
          source: 'ai_conversation_steering',
          category: 'operator_conversation_directive',
          active_directive: true,
          operator_directive: ronaldo1328Text,
          prohibited_items: ['arroz com brócolis', 'purê'],
          operator_name: 'Ronaldo Clemente',
          actions_executed: ['NOTIFY_CUSTOMER', 'RESUME_PAUSED_CONVERSATION'],
          customer_message_sent: true
        }
      },
      {
        id: 'note-incident-1328',
        tenant_id: TENANT_ID,
        contact_id: CONTACT_ID,
        content: '⚠️ Anomalia registrada: tentativa anterior de item pausado.',
        created_by_name: 'Sistema IA',
        created_at: nowIso,
        media_metadata: {
          conversation_id: CONV_ID,
          category: 'ai_reported_anomaly'
        }
      }
    ]
  });

  // 4A. Verify `fetchAndBuildConversationContinuityContext` deduplicates paired notes and surfaces sovereign block
  const continuity1329 = await fetchAndBuildConversationContinuityContext({
    supabaseClient: mockSb,
    tenantId: TENANT_ID,
    conversationId: CONV_ID,
    contactId: CONTACT_ID,
    contactRow: mockSb.tables.contacts[0]
  });
  assert.equal(continuity1329.activeOperatorDirectives.length, 1, 'Paired frontend + Copilot notes must deduplicate to 1 directive');
  assert.equal(continuity1329.activeOperatorDirectives[0].operatorName, 'Ronaldo Clemente');
  assert.deepEqual(continuity1329.prohibitedItems, ['arroz com brócolis', 'purê']);
  assert.equal(continuity1329.recentIncidentNotes.length, 1, 'Incident note coexists without dropping operator directive');
  assert.match(
    continuity1329.promptSection,
    /🚨 \[DIRETRIZ SOBERANA DO OPERADOR HUMANO NESTA CONVERSA \(CONVERSAR COM IA\) — OBEDIÊNCIA ABSOLUTA\]/
  );
  assert.match(
    continuity1329.promptSection,
    /🚫 ITENS BLOQUEADOS PELO OPERADOR NESTA CONVERSA — PROIBIDO OFERECER OU ACEITAR: arroz com brócolis, purê/
  );

  // 4B. Direct unit verification of `inspectResponseForPausedCatalogLeak` (affirmative/adversative/summary leaks vs honest negative explanations)
  const pausedStepOptions = [
    { id: ARROZ_BROCOLIS_UUID, nome: 'Arroz puxado no Brocolis', globallyUnavailable: true },
    { id: PURE_UUID, nome: 'Purê', globallyUnavailable: true },
    { id: BANANA_FRITA_UUID, nome: 'Banana Frita', globallyUnavailable: true }
  ];
  const operatorProhibited = ['arroz com brócolis', 'purê'];

  const honestNegativeCheck = inspectResponseForPausedCatalogLeak({
    responseText:
      'Infelizmente hoje estamos sem purê, sem arroz com brócolis e sem banana frita, Meire! 🙏 Mas temos Arroz Branco, Feijão, Fritas e Legumes cozidos a vapor.',
    inboundText: 'E outro com mais uma porção de purê por favor',
    pausedStepOptions,
    operatorProhibitedItems: operatorProhibited
  });
  assert.equal(honestNegativeCheck.ok, true, 'Honest negative explanation MUST NOT trigger a false-positive leak block');

  const adversativeLeakCheck = inspectResponseForPausedCatalogLeak({
    responseText: 'Infelizmente estamos sem purê hoje, mas temos Banana Frita fresquinha se você quiser!',
    inboundText: 'E outro com mais uma porção de purê por favor',
    pausedStepOptions,
    operatorProhibitedItems: operatorProhibited
  });
  assert.equal(adversativeLeakCheck.ok, false, 'Adversative "mas temos Banana Frita" MUST be caught as a paused leak');
  assert.ok(adversativeLeakCheck.leakedItems.includes('Banana Frita'));

  const summaryLeakCheck = inspectResponseForPausedCatalogLeak({
    responseText:
      '📋 *RESUMO DO PEDIDO*\n• 2x Filé de Frango à Milanesa — R$ 92,00\n  - 2x Arroz Branco\n  - 2x Purê\nSubtotal: R$ 92,00\nTotal: R$ 99,00',
    inboundText: 'Pode fechar o pedido',
    pausedStepOptions,
    operatorProhibitedItems: operatorProhibited
  });
  assert.equal(summaryLeakCheck.ok, false);
  assert.equal(summaryLeakCheck.inOrderSummary, true);
  assert.ok(summaryLeakCheck.leakedItems.includes('Purê'));

  const liveErpFetch = async (url) => {
    const u = String(url);
    if (u.includes('ValidateProductsByDisponibility')) {
      return makeJsonHttpResponse(
        200,
        [FRANGO_MILANESA_ID, PLUS_SALADA_ID, DESCARTAVEIS_NAO_UUID, ...ACTIVE_EIGHT_SIDE_UUIDS].map((id) => `{${id}}`)
      );
    }
    if (u.includes('ValidateGroupsByDisponibility')) {
      return makeJsonHttpResponse(200, [`{${REFEICOES_GROUP_ID}}`, `{${LANCHES_GROUP_ID}}`]);
    }
    if (u.includes('GetHorarioAtendimento')) {
      return makeJsonHttpResponse(200, { result: true, open: true });
    }
    return makeJsonHttpResponse(200, { value: [] });
  };

  try {
    // 4C. Turn `13:29` ("E outro com mais uma porção de purê por favor") — In-loop retry intercepts "Temos sim... Purê / Banana Frita"
    // and recovers on retry with an honest negative answer!
    let turn1329Attempts = 0;
    let prompt1329 = '';
    AutomationWorker.getGenAI = () => ({
      getGenerativeModel(cfg) {
        const isJsonDraft = cfg?.generationConfig?.responseMimeType === 'application/json';
        if (!isJsonDraft && cfg?.systemInstruction?.parts?.[0]?.text) {
          prompt1329 = cfg.systemInstruction.parts[0].text;
        }
        return {
          async generateContent() {
            if (isJsonDraft) {
              return {
                response: {
                  candidates: [{ content: { parts: [{ text: '{"jsOrder":{}}' }] } }],
                  functionCalls: () => [],
                  text: () => '{"jsOrder":{}}'
                }
              };
            }
            turn1329Attempts += 1;
            if (turn1329Attempts === 1) {
              const badReply = 'Temos sim, Meire! Vou incluir mais uma porção de Purê e também temos Banana Frita!';
              return {
                response: {
                  candidates: [{ content: { role: 'model', parts: [{ text: badReply }] } }],
                  functionCalls: () => [],
                  text: () => badReply
                }
              };
            }
            const correctedReply =
              'Oi, Meire! Como o *Purê* esgotou agora há pouco aqui na cozinha, não consigo incluir a porção de purê neste segundo prato 🙏 ' +
              'Você prefere substituir por *Fritas, Legumes cozidos a vapor, Farofa ou Arroz Branco*?';
            return {
              response: {
                candidates: [{ content: { role: 'model', parts: [{ text: correctedReply }] } }],
                functionCalls: () => [],
                text: () => correctedReply
              }
            };
          }
        };
      }
    });

    const reply1329 = await withMockedGlobalFetch(liveErpFetch, () =>
      AutomationWorker.generateResponse({
        tenantId: TENANT_ID,
        instanceId: INSTANCE_ID,
        conversationId: CONV_ID,
        contactId: CONTACT_ID,
        jid: MEIRE_JID,
        textMessage: 'E outro com mais uma porção de purê por favor',
        botId: 'bot-luna-pedido-1329',
        botSettings: {
          id: 'bot-luna-pedido-1329',
          name: 'Luna Pedido',
          endpoints: ['cardapio', 'pedido', 'cliente', 'frete']
        },
        supabaseClient: mockSb
      })
    );

    assert.equal(turn1329Attempts, 2, 'In-loop AntiPausedItemGuard must intercept pass 1 and re-prompt pass 2');
    assert.match(prompt1329, /DIRETRIZ SOBERANA DO OPERADOR HUMANO NESTA CONVERSA/);
    assert.match(prompt1329, /BLOQUEADOS PELO OPERADOR NESTA CONVERSA: arroz com brócolis, purê/);
    assert.doesNotMatch(reply1329, /Temos sim/i);
    assert.match(reply1329, /esgotou agora há pouco/);

    // 4D. Turn `13:33` ("Pode montar o resumo do meu pedido") — Stubborn LLM leaks `📋 RESUMO DO PEDIDO` with `2x Purê`
    // on BOTH attempts -> deterministic post-generation firewall (`buildDeterministicPausedItemRewrite`) rewrites cleanly!
    let turn1333Attempts = 0;
    AutomationWorker.getGenAI = () => ({
      getGenerativeModel(cfg) {
        const isJsonDraft = cfg?.generationConfig?.responseMimeType === 'application/json';
        return {
          async generateContent() {
            if (isJsonDraft) {
              return {
                response: {
                  candidates: [{ content: { parts: [{ text: '{"jsOrder":{}}' }] } }],
                  functionCalls: () => [],
                  text: () => '{"jsOrder":{}}'
                }
              };
            }
            turn1333Attempts += 1;
            const stubbornSummary =
              '📋 *RESUMO DO PEDIDO*\n' +
              '• 2x Filé de Frango à Milanesa — R$ 92,00\n' +
              '  - 2x Arroz Branco\n' +
              '  - 2x Purê\n' +
              'Subtotal: R$ 92,00\n' +
              'Taxa de entrega: R$ 7,00\n' +
              'Forma de pagamento: Cartão de Crédito\n' +
              'Total: R$ 99,00';
            return {
              response: {
                candidates: [{ content: { role: 'model', parts: [{ text: stubbornSummary }] } }],
                functionCalls: () => [],
                text: () => stubbornSummary
              }
            };
          }
        };
      }
    });

    const reply1333 = await withMockedGlobalFetch(liveErpFetch, () =>
      AutomationWorker.generateResponse({
        tenantId: TENANT_ID,
        instanceId: INSTANCE_ID,
        conversationId: CONV_ID,
        contactId: CONTACT_ID,
        jid: MEIRE_JID,
        textMessage: 'Pode montar o resumo do meu pedido',
        botId: 'bot-luna-pedido-1333',
        botSettings: {
          id: 'bot-luna-pedido-1333',
          name: 'Luna Pedido',
          endpoints: ['cardapio', 'pedido', 'cliente', 'frete']
        },
        supabaseClient: mockSb
      })
    );

    assert.equal(turn1333Attempts, 2);
    assert.doesNotMatch(reply1333, /2x Purê/i, 'Post-generation firewall MUST strip hallucinated 2x Purê order summary');
    assert.doesNotMatch(reply1333, /RESUMO DO PEDIDO/i);
    assert.match(reply1333, /Antes de fechar o resumo do seu pedido/);
    assert.match(reply1333, /indisponível\/esgotado hoje/);
    assert.match(reply1333, /Arroz Branco/);

    // 4E. Turn `13:36` — Operator adds an operator-only prohibition ("estamos sem farofa hoje", even though Farofa is still Status=1 in ERP!)
    // and LLM tries calling `Enviar_pedido_gastrofood` with `Farofa` -> Operator Pre-Order Firewall blocks `FinalizeOrder`!
    mockSb.tables.contact_notes.push({
      id: 'note-op-1336-farofa',
      tenant_id: TENANT_ID,
      contact_id: CONTACT_ID,
      content: 'Chat acabou a farofa agora na cozinha também',
      created_by_name: 'Ronaldo Clemente',
      created_at: new Date().toISOString(),
      media_metadata: {
        conversation_id: CONV_ID,
        target: 'ai_crm_copilot',
        source: 'ai_conversation_steering',
        category: 'operator_conversation_directive',
        active_directive: true,
        operator_directive: 'Chat acabou a farofa agora na cozinha também',
        prohibited_items: ['farofa']
      }
    });
    invalidateConversationContinuityCache(CONV_ID, TENANT_ID);

    let capturedOrderToolResult = null;
    let turn1336Step = 0;
    AutomationWorker.getGenAI = () => ({
      getGenerativeModel(cfg) {
        const isJsonDraft = cfg?.generationConfig?.responseMimeType === 'application/json';
        return {
          async generateContent(req) {
            if (isJsonDraft) {
              return {
                response: {
                  candidates: [{ content: { parts: [{ text: '{"jsOrder":{}}' }] } }],
                  functionCalls: () => [],
                  text: () => '{"jsOrder":{}}'
                }
              };
            }
            for (const c of (req?.contents || [])) {
              for (const p of (c?.parts || [])) {
                if (p?.functionResponse?.name === 'Enviar_pedido_gastrofood') {
                  capturedOrderToolResult = p.functionResponse.response;
                }
              }
            }
            turn1336Step += 1;
            if (turn1336Step === 1) {
              const fc = {
                functionCall: {
                  name: 'Enviar_pedido_gastrofood',
                  args: {
                    payload_pedido: {
                      jsOrder: {
                        fkStore: STORE_ID,
                        module: 2,
                        pagto: 'Cartão de Crédito',
                        custumer: { NomeRazao: 'Meire Santos', Ddi: '55', Telefone: '11962969984' },
                        items: [
                          {
                            id: FRANGO_MILANESA_ID,
                            code: '554',
                            name: 'FILÉ DE FRANGO A MILANESA',
                            amount: 1,
                            price: 46,
                            itemsCuston: [
                              { name: 'Arroz Branco', amount: 1 },
                              { name: 'Farofa', amount: 1 },
                              { name: 'Não.', amount: 1 }
                            ]
                          }
                        ]
                      }
                    }
                  }
                }
              };
              return {
                response: {
                  candidates: [{ content: { role: 'model', parts: [fc] } }],
                  functionCalls: () => [fc.functionCall],
                  text: () => ''
                }
              };
            }
            const safeMsg =
              'Oi, Meire! Acabei de ver com a cozinha que a *Farofa* também acabou agora há pouco 🙏 Qual outro acompanhamento ativo (como Feijão, Salada, Fritas ou Legumes cozidos a vapor) você prefere colocar no lugar para eu finalizar?';
            return {
              response: {
                candidates: [{ content: { role: 'model', parts: [{ text: safeMsg }] } }],
                functionCalls: () => [],
                text: () => safeMsg
              }
            };
          }
        };
      }
    });

    await withMockedGlobalFetch(liveErpFetch, () =>
      AutomationWorker.generateResponse({
        tenantId: TENANT_ID,
        instanceId: INSTANCE_ID,
        conversationId: CONV_ID,
        contactId: CONTACT_ID,
        jid: MEIRE_JID,
        textMessage: 'Pode enviar com arroz branco e farofa para retirada',
        botId: 'bot-luna-pedido-1336',
        botSettings: {
          id: 'bot-luna-pedido-1336',
          name: 'Luna Pedido',
          endpoints: ['cardapio', 'pedido', 'cliente', 'frete']
        },
        supabaseClient: mockSb
      })
    );

    assert.ok(capturedOrderToolResult, 'Enviar_pedido_gastrofood result must be captured');
    assert.equal(capturedOrderToolResult.sucesso, false);
    assert.equal(capturedOrderToolResult.bloqueado_item_indisponivel, true);
    assert.equal(capturedOrderToolResult.bloqueado_pelo_operador, true);
    assert.ok(
      capturedOrderToolResult.itens_indisponiveis.some((s) => /farofa/i.test(s)),
      `Expected Farofa blocked by operator directive, got: ${JSON.stringify(capturedOrderToolResult)}`
    );

    // 4F. Soft-delete deactivation check (`media_metadata.is_deleted = true`)
    const farofaNote = mockSb.tables.contact_notes.find((n) => n.id === 'note-op-1336-farofa');
    farofaNote.content = '';
    farofaNote.media_metadata = { ...farofaNote.media_metadata, is_deleted: true };
    invalidateConversationContinuityCache(CONV_ID, TENANT_ID);

    const continuityAfterDelete = await fetchAndBuildConversationContinuityContext({
      supabaseClient: mockSb,
      tenantId: TENANT_ID,
      conversationId: CONV_ID,
      contactId: CONTACT_ID,
      contactRow: mockSb.tables.contacts[0]
    });
    assert.deepEqual(
      continuityAfterDelete.prohibitedItems,
      ['arroz com brócolis', 'purê'],
      'Soft-deleted note ("farofa") must be immediately excluded from prohibitedItems'
    );

    // 4G. Conversation-scope isolation check: another conversation on the same contact/tenant does NOT inherit CONV_ID's directive
    const continuityOtherConv = await fetchAndBuildConversationContinuityContext({
      supabaseClient: mockSb,
      tenantId: TENANT_ID,
      conversationId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
      contactId: CONTACT_ID,
      contactRow: { id: CONTACT_ID, customer_profile: {} }
    });
    assert.deepEqual(
      continuityOtherConv.prohibitedItems,
      [],
      'Conversation-scoped operator directives for CONV_ID must NEVER leak into a different conversation_id'
    );
  } finally {
    AutomationWorker.getGenAI = originalGetGenAI;
  }
});

// ============================================================================
// 5. FRONTEND CONTRACT & COMPOSER / TIMELINE SOURCE VERIFICATION
// ============================================================================

test('5. Frontend Contract — ChatDashboard.tsx 4-tab order (WhatsApp -> Anotação CRM -> Conversar com IA -> Agendar), zero Copilot coupling in Anotação CRM, and violet MessageBubble.tsx steering cards', () => {
  const dashboardPath = path.join(REPO_ROOT, 'src', 'pages', 'ChatDashboard.tsx');
  const bubblePath = path.join(REPO_ROOT, 'src', 'components', 'chat', 'MessageBubble.tsx');

  const dashboardSrc = fs.readFileSync(dashboardPath, 'utf8');
  const bubbleSrc = fs.readFileSync(bubblePath, 'utf8');

  // 5A. Exact 4-tab bottom composer order: WhatsApp -> Anotação CRM -> Conversar com IA -> Agendar
  const modeBarAnchor = dashboardSrc.indexOf(
    'Alternador de Modo de Chat Premium (WhatsApp | Anotação CRM | Conversar com IA | Agendar)'
  );
  assert.ok(modeBarAnchor !== -1, 'Bottom composer mode bar comment anchor must exist in ChatDashboard.tsx');
  const modeBarSlice = dashboardSrc.slice(modeBarAnchor, modeBarAnchor + 8000);

  const idxWhatsApp = modeBarSlice.indexOf('<span>WhatsApp</span>');
  const idxAnotacaoCrm = modeBarSlice.indexOf('<span>Anotação CRM</span>');
  const idxConversarIa = modeBarSlice.indexOf('<span>Conversar com IA</span>');
  const idxAgendar = modeBarSlice.indexOf('<span>Agendar</span>');

  assert.ok(idxWhatsApp > 0, 'WhatsApp tab must exist in mode bar');
  assert.ok(idxAnotacaoCrm > idxWhatsApp, 'Anotação CRM tab must come immediately after WhatsApp');
  assert.ok(idxConversarIa > idxAnotacaoCrm, 'Conversar com IA tab must come strictly after Anotação CRM');
  assert.ok(idxAgendar > idxConversarIa, 'Agendar tab must come strictly after Conversar com IA');

  // 5B. `Anotação CRM` (`internal_note`) is 100% clean for human-only notes & checklists with ZERO Copilot coupling
  assert.equal(
    dashboardSrc.includes('isCrmCopilotMode'),
    false,
    'Legacy mixed isCrmCopilotMode toggle must be 100% removed from ChatDashboard.tsx'
  );
  const internalNoteSubmitStart = dashboardSrc.indexOf("if (chatMode === 'internal_note') {");
  const aiSteeringSubmitStart = dashboardSrc.indexOf("} else if (chatMode === 'ai_steering') {");
  assert.ok(internalNoteSubmitStart !== -1 && aiSteeringSubmitStart > internalNoteSubmitStart);

  const internalNoteSubmitBranch = dashboardSrc.slice(internalNoteSubmitStart, aiSteeringSubmitStart);
  assert.equal(
    internalNoteSubmitBranch.includes('/api/v1/crm-copilot/interact'),
    false,
    'Anotação CRM submission branch must NEVER call /api/v1/crm-copilot/interact'
  );
  assert.equal(
    internalNoteSubmitBranch.includes('ai_crm_copilot'),
    false,
    'Anotação CRM submission branch must NEVER tag human notes with ai_crm_copilot'
  );

  // 5C. `Conversar com IA` (`ai_steering`) sends exact payload keys & null-safe `conversation_id`
  const aiSteeringEnd = dashboardSrc.indexOf('} else {', aiSteeringSubmitStart);
  const aiSteeringBranch = dashboardSrc.slice(aiSteeringSubmitStart, aiSteeringEnd);
  assert.ok(aiSteeringBranch.includes("mode: 'conversation_steering'"));
  assert.ok(aiSteeringBranch.includes('conversation_id: resolvedConversationUuid || null'));
  for (const requiredKey of [
    'tenantId:',
    'tenant_id:',
    'contactId:',
    'contact_id:',
    'conversationId:',
    'conversation_id:',
    'operatorName,',
    'operator_name:',
    'text:',
    'instructionText:',
    'instruction:',
    'mediaUrl:',
    'media_url:',
    'mediaType:',
    'media_type:',
    'sourceNoteId:',
    'source_note_id:'
  ]) {
    assert.ok(
      aiSteeringBranch.includes(requiredKey),
      `ai_steering fetch body must include key "${requiredKey}"`
    );
  }

  // 5D. `MessageBubble.tsx` & `renderMessageText` render violet `Conversar com IA` cards and non-truncated multi-line blockquotes
  assert.ok(bubbleSrc.includes("msg.mediaMetadata?.source === 'ai_conversation_steering'"));
  assert.ok(bubbleSrc.includes("msg.mediaMetadata?.target === 'ai_crm_copilot'"));
  assert.ok(bubbleSrc.includes("msg.mediaMetadata?.category === 'operator_conversation_directive'"));
  assert.ok(bubbleSrc.includes("String(msg.created_by_name || msg.payload?.created_by_name || '').includes('Luna Copiloto')"));
  assert.ok(bubbleSrc.includes('ai-steering-card'));
  assert.ok(bubbleSrc.includes('🤖 Conversar com IA • Orientação ao Atendimento'));
  assert.ok(dashboardSrc.includes('<blockquote'));
  assert.ok(dashboardSrc.includes('group-[.ai-steering-card]/note:border-violet-500/75'));
});
