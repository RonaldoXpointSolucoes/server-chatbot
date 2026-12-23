/**
 * End-to-End Automated Verification Suite — Caso Forense Vanessa (Pedido #14486 / Pix PiUH3V3PQT)
 * (`server/tests/vanessa-pix-switch-and-followup.test.mjs`)
 *
 * Proves all 6 architectural & operational safeguards end-to-end with deterministic mock Supabase
 * and mock `fetchImpl` (ZERO live GastroFood ERP or live Supabase mutations):
 *  1. Unbiased Payment Profile & No Pre-Assumed Pix
 *  2. 15-Minute Proactive Unpaid-Pix Follow-Up (`PixFollowUpManager`) + C6 Self-Healing + 90m Cutoff
 *  3. Two-Tier Payment Conversion (`Pix Status=1` -> `Cartão / Dinheiro na Entrega`: Ambiguous Card Guard,
 *     Tier 1 In-Place PATCH + Socket + Verify, Tier 2 Replacement `FinalizeOrder` from BOTH stored `orderPayload`
 *     AND live UTF-16LE `ClienteJson`/`EnderecoJson` stream reconstruction, and Cash `troco_para` validation)
 *  4. Gate 6 Coordination in `TicketAutoResolveManager` (15m follow-up + 30m post-follow-up grace + EXPIRED note)
 *  5. Live Status Verification & Anti-Hallucination Output Firewall on `"?"` / `"Vai demorar?"`
 *  6. CRM Note Deduplication on `"Disculpa..."` + `"Meu Deus"` Burst, Tri-State Printer Status & `AutoRagTrainer` Anti-Poisoning
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildCustomerProfileFromSources,
  buildCustomerProfilePromptSection,
  formatCustomerProfileForPrompt,
  recordOrderInCustomerProfile,
  updateOrderPaymentInCustomerProfile
} from '../src/automation-worker/contact-profile-memory.js';

import {
  PixFollowUpManager,
  buildPendingPixFollowUpMessage
} from '../src/automation-worker/pix-followup-manager.js';

import {
  createPixPaymentLink,
  getPublicPixChargeByCode,
  findPendingPixLinksForConversation,
  markPixPaymentLinksStatus,
  clearPixPaymentLinkCache
} from '../src/pix/pix-link-service.js';

import {
  recordPendingGastrofoodPixOrder,
  getPendingGastrofoodPixOrder,
  recordSubmittedGastrofoodOrder,
  resetGastrofoodFirewallStateForTests
} from '../src/automation-worker/gastrofood-order-firewall.js';

import {
  decodeGastrofoodStreamJson,
  reconstructJsOrderFromLiveGastrofood,
  inspectLiveGastrofoodOrderStatus,
  convertUnpaidPixOrderPayment
} from '../src/automation-worker/gastrofood-payment-switch.js';

import {
  ALLOWED_CONVERSATION_COLUMNS,
  evaluateAutoResolveEligibility,
  resolveConversationAutomatically
} from '../src/automation-worker/ticket-auto-resolve-manager.js';

import {
  extractSameDayOrdersFromMessages,
  buildSameDayOrderContextPromptSection,
  fetchSameDayOrderContextForConversation
} from '../src/automation-worker/same-day-order-context.js';

import {
  createInternalCrmNote,
  formatAiCrmDiagnosticNote,
  resetCrmNoteDedupCacheForTests
} from '../src/automation-worker/crm-internal-note-helper.js';

import {
  evaluateConversationRagTrainingEligibility,
  isUnsafeAutoLearnedRagFact
} from '../src/automation-worker/auto-rag-trainer.js';

import { AutomationWorker } from '../src/automation-worker/agent.js';

// ---------------------------------------------------------------------------
// Constants reproducing Vanessa's forensic ground truth (strictly isolated)
// ---------------------------------------------------------------------------
const TENANT_ID = '9057ca36-0b29-4fe5-89fb-be5e13387030';
const STORE_GUID = '6D0187D9-E905-4479-AB15-B908F0222607';
const INSTANCE_ID = 'bbf0e8d4-d9e5-4eb9-934a-dd76f09e29aa';
const CONV_ID = 'c226306d-295b-403c-af03-0b356ff1145a';
const CONTACT_ID = 'f2c1e688-09fc-440c-8d60-3bf3a896d9e0';
const CLIENT_GUID = 'E2146FA6-DCAF-4DD5-8DDA-7ADF2814F60D';
const ADDRESS_GUID = '7A112233-4455-4667-8899-AABBCCDDEEFF';
const ORDER_14486_ID = '8464ACBC-CBAC-490F-A600-D6F6D96226C5';
const ORDER_14486_NUM = '14486';
const PAYMENT_ROW_ID = '11223344-5566-4778-8899-001122334455';
const REPLACEMENT_14499_ID = '99887766-5544-4332-8110-FFEEDDCCBBAA';
const REPLACEMENT_14499_NUM = '14499';
const PIX_SHORT_CODE = 'PiUH3V3PQT';
const VANESSA_PHONE = '5511942823056';
const VANESSA_JID = '5511942823056@s.whatsapp.net';
const NUVEM_BASE = 'https://service.xpointsolucoes.com.br:8443/v6/server/nuvem';

const SAMPLE_C6_EMV =
  '00020101021226990014br.gov.bcb.pix2577qrcode.c6pix.com/qrs1/v2/01dZ4H2oOFm2qWXbSkoZV4rOHNeHS3A80pfTdNBQ7xnEjaTDNaLL520400005303986540586.005802BR5925LOCASERV MARKETING E SERV6015Taboao da Serra62070503***630403CB';

function buildBurguerPlusSettings(overrides = {}) {
  return {
    gfood_store_id: STORE_GUID,
    pedido_json_url: `${NUVEM_BASE}/PedidoCardapioService/FinalizeOrder`,
    status_pedido_json_url: `${NUVEM_BASE}/BnPedido`,
    pagamento_pix_json_url: `${NUVEM_BASE}/PixCardapioService/IniciarTransacao`,
    aviso_impressao_estabelecimento: 'burguerplus',
    aviso_impressao_impressora: 'CAIXA',
    aviso_impressao_url: `${NUVEM_BASE}/GestorPedidosService/EnviarMensagemAtendente`,
    ticket_auto_resolve: {
      enabled: true,
      inactivity_minutes: 30,
      pix_grace_minutes: 60,
      topic_completion_enabled: true
    },
    ...overrides
  };
}

function buildVanessaJsOrderPayload(pagto = 'Pix Online') {
  return {
    jsOrder: {
      idBag: '10000000-0000-4000-8000-000000000001',
      fkStore: STORE_GUID,
      fkCustomer: CLIENT_GUID,
      origin: 13,
      module: 1,
      subTotal: 78,
      txDelivery: 8,
      discount: 0,
      pagto,
      received: 86,
      cpf: '',
      estimatedDeliveryInMinutes: '35 mins',
      custumer: {
        IdUsuario: CLIENT_GUID,
        Codigo: '4821',
        NomeRazao: 'Vanessa Silva',
        Fantasia: '',
        CpfCnpj: '',
        Ddi: '55',
        Telefone: '11942823056'
      },
      address: {
        IdEndereco: ADDRESS_GUID,
        Cep: '06754000',
        Logradouro: 'Rua das Camelias',
        Numero: '142',
        Bairro: 'Parque Assuncao',
        Cidade: 'Taboao da Serra',
        Uf: 'SP',
        Complemento: 'Casa 2',
        Referencia: 'Portao branco',
        Bloco: '',
        Ap: '',
        Distancia: '2,10',
        Tempo: '10 mins',
        Latitude: '-23.6091',
        Longitude: '-46.7582'
      },
      items: [
        {
          id: 'AA111111-1111-4111-8111-111111111111',
          idBag: '20000000-0000-4000-8000-000000000001',
          code: '301',
          codePdv: '301',
          name: 'Plus Mega',
          amount: 1,
          unitary: 'UN',
          price: 46,
          complement: '',
          generatesPoints: false,
          imgProd: '',
          itemsCuston: [
            {
              id: 'BB111111-1111-4111-8111-111111111111',
              idBag: '30000000-0000-4000-8000-000000000001',
              code: '1065',
              codePdv: 'C31',
              name: 'Ao ponto',
              amount: 1,
              price: 0,
              numberPasso: 1,
              typeCalc: 0,
              fkPasso: 'CC111111-1111-4111-8111-111111111111'
            }
          ]
        },
        {
          id: 'AA222222-2222-4222-8222-222222222222',
          idBag: '20000000-0000-4000-8000-000000000002',
          code: '412',
          codePdv: '412',
          name: 'Coxinha de frango com requeijão',
          amount: 1,
          unitary: 'UN',
          price: 22,
          complement: '',
          generatesPoints: false,
          imgProd: '',
          itemsCuston: []
        },
        {
          id: 'AA333333-3333-4333-8333-333333333333',
          idBag: '20000000-0000-4000-8000-000000000003',
          code: '519',
          codePdv: '519',
          name: 'H2O LIMONETO 500 ml',
          amount: 1,
          unitary: 'UN',
          price: 10,
          complement: '',
          generatesPoints: false,
          imgProd: '',
          itemsCuston: []
        }
      ]
    }
  };
}

/**
 * Deterministic in-memory Supabase mock supporting all tables used across
 * `pix-link-service`, `pix-followup-manager`, `gastrofood-payment-switch`,
 * `ticket-auto-resolve-manager`, `same-day-order-context`, `crm-internal-note-helper`, and `agent.js`.
 */
function createDeterministicMockSupabase(initial = {}) {
  const db = {
    companies: [...(initial.companies || [])],
    contacts: [...(initial.contacts || [])],
    conversations: [...(initial.conversations || [])],
    messages: [...(initial.messages || [])],
    pix_payment_links: [...(initial.pix_payment_links || [])],
    contact_notes: [...(initial.contact_notes || [])],
    chat_tickets: [...(initial.chat_tickets || [])],
    wa_outgoing_messages: [...(initial.wa_outgoing_messages || [])],
    knowledge_documents: [...(initial.knowledge_documents || [])],
    knowledge_chunks: [...(initial.knowledge_chunks || [])],
    ai_reasoning_adjustments: [...(initial.ai_reasoning_adjustments || [])]
  };

  let seq = 1;

  function makeBuilder(tableName) {
    let op = 'select';
    let payload = null;
    const filters = [];
    let orderCol = null;
    let orderAsc = true;
    let limitNum = null;

    const matchRows = (rows) => rows.filter((r) => filters.every((fn) => fn(r)));

    const execute = async () => {
      const table = db[tableName] || (db[tableName] = []);

      if (op === 'insert') {
        const items = Array.isArray(payload) ? payload : [payload];
        const inserted = items.map((it) => {
          if (tableName === 'conversations') {
            for (const col of Object.keys(it || {})) {
              if (!ALLOWED_CONVERSATION_COLUMNS.has(col)) {
                return {
                  __err: {
                    code: 'PGRST204',
                    message: `Could not find the '${col}' column of 'conversations'`
                  }
                };
              }
            }
          }
          const row = {
            ...(tableName !== 'pix_payment_links' ? { id: it.id || `${tableName}-${seq++}` } : {}),
            ...(tableName === 'messages' && !it.timestamp ? { timestamp: new Date().toISOString() } : {}),
            ...(tableName === 'contact_notes' && !it.created_at ? { created_at: new Date().toISOString() } : {}),
            ...JSON.parse(JSON.stringify(it))
          };
          table.push(row);
          return row;
        });
        const errItem = inserted.find((x) => x?.__err);
        if (errItem) return { data: null, error: errItem.__err };
        return { data: inserted, error: null };
      }

      if (op === 'update') {
        if (tableName === 'conversations') {
          for (const col of Object.keys(payload || {})) {
            if (!ALLOWED_CONVERSATION_COLUMNS.has(col)) {
              return {
                data: null,
                error: {
                  code: 'PGRST204',
                  message: `Could not find the '${col}' column of 'conversations'`
                }
              };
            }
          }
        }
        const matched = matchRows(table);
        for (const row of matched) {
          Object.assign(row, JSON.parse(JSON.stringify(payload)));
        }
        return { data: matched, error: null };
      }

      if (op === 'delete') {
        const matched = new Set(matchRows(table));
        db[tableName] = table.filter((r) => !matched.has(r));
        return { data: [...matched], error: null };
      }

      let rows = [...matchRows(table)];
      if (orderCol) {
        rows.sort((a, b) => {
          const va = String(a?.[orderCol] ?? '');
          const vb = String(b?.[orderCol] ?? '');
          return orderAsc ? va.localeCompare(vb) : vb.localeCompare(va);
        });
      }
      if (typeof limitNum === 'number') {
        rows = rows.slice(0, limitNum);
      }
      return { data: rows, error: null };
    };

    const builder = {
      select() {
        return builder;
      },
      insert(rows) {
        op = 'insert';
        payload = rows;
        return builder;
      },
      update(patch) {
        op = 'update';
        payload = patch;
        return builder;
      },
      delete() {
        op = 'delete';
        return builder;
      },
      eq(col, val) {
        filters.push((r) => r?.[col] === val);
        return builder;
      },
      neq(col, val) {
        filters.push((r) => r?.[col] !== val);
        return builder;
      },
      in(col, vals) {
        const set = new Set(Array.isArray(vals) ? vals : []);
        filters.push((r) => set.has(r?.[col]));
        return builder;
      },
      is(col, val) {
        filters.push((r) => (r?.[col] ?? null) === val);
        return builder;
      },
      or() {
        return builder;
      },
      gte(col, val) {
        filters.push((r) => String(r?.[col] ?? '') >= String(val));
        return builder;
      },
      lte(col, val) {
        filters.push((r) => String(r?.[col] ?? '') <= String(val));
        return builder;
      },
      gt(col, val) {
        filters.push((r) => String(r?.[col] ?? '') > String(val));
        return builder;
      },
      lt(col, val) {
        filters.push((r) => String(r?.[col] ?? '') < String(val));
        return builder;
      },
      order(col, { ascending = true } = {}) {
        orderCol = col;
        orderAsc = ascending;
        return builder;
      },
      limit(n) {
        limitNum = n;
        return builder;
      },
      async single() {
        const res = await execute();
        if (res.error) return res;
        const first = Array.isArray(res.data) ? res.data[0] || null : res.data;
        if (!first) return { data: null, error: { message: 'No rows found' } };
        return { data: first, error: null };
      },
      async maybeSingle() {
        const res = await execute();
        if (res.error) return res;
        const first = Array.isArray(res.data) ? res.data[0] || null : res.data;
        return { data: first || null, error: null };
      },
      then(onFulfilled, onRejected) {
        return execute().then(onFulfilled, onRejected);
      }
    };

    return builder;
  }

  return {
    db,
    from(tableName) {
      return makeBuilder(tableName);
    },
    async rpc() {
      return { data: [], error: null };
    }
  };
}

function makeJsonHttpResponse(status, bodyObj) {
  const textBody = typeof bodyObj === 'string' ? bodyObj : JSON.stringify(bodyObj ?? {});
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Map([['content-type', 'application/json']]),
    async json() {
      return typeof bodyObj === 'string' ? JSON.parse(bodyObj) : bodyObj;
    },
    async text() {
      return textBody;
    },
    async arrayBuffer() {
      const b = Buffer.from(textBody, 'utf8');
      return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
    }
  };
}

function makeUtf16StreamHttpResponse(obj, { withBom = false } = {}) {
  const payloadBuf = Buffer.from(JSON.stringify(obj), 'utf16le');
  const finalBuf = withBom ? Buffer.concat([Buffer.from([0xff, 0xfe]), payloadBuf]) : payloadBuf;
  return {
    ok: true,
    status: 200,
    headers: new Map([['content-type', 'application/octet-stream']]),
    async arrayBuffer() {
      return finalBuf.buffer.slice(finalBuf.byteOffset, finalBuf.byteOffset + finalBuf.byteLength);
    },
    async text() {
      return finalBuf.toString('latin1');
    }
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

// ===========================================================================
// 1. UNBIASED PAYMENT PROFILE & NO PRE-ASSUMED PIX
// ===========================================================================

test('1. Unbiased Payment Profile & No Pre-Assumed Pix: 2 Card + 1 Pix resolves Card, unpaid Status=1 Pix does NOT promote Pix, and prompt forbids pre-selecting payment', async () => {
  clearPixPaymentLinkCache();
  resetGastrofoodFirewallStateForTests();

  // 1a. Chat history with 2 Credit Card orders + 1 Pix order + 1 negated Pix switch ("trocar de pix")
  //     plus an ERP order with empty ListaPedidoPagamento (must NOT default to Pix!)
  const profile = buildCustomerProfileFromSources({
    contact: {
      id: CONTACT_ID,
      name: 'Vanessa Silva',
      phone: VANESSA_PHONE,
      customer_profile: {}
    },
    gastrofoodUser: {
      cadastrado: true,
      idUsuario: CLIENT_GUID,
      nome: 'Vanessa Silva',
      enderecos: []
    },
    gastrofoodOrders: [
      {
        IdPedido: '11111111-2222-4333-8444-555555555555',
        CdPedido: 14100,
        Status: 13,
        DataHora: '2026-08-25T20:10:00Z',
        Modulo: 1,
        SubTotal: 74,
        Total: 82,
        ListaPedidoItem: [{ Quantidade: 1, Descricao: 'Plus Mega' }],
        ListaPedidoPagamento: [] // Empty payment rows must NOT default to 'Pix'!
      }
    ],
    chatMessages: [
      { sender_type: 'client', text_content: 'Boa noite! O pagamento vai ser no cartão de crédito' },
      { sender_type: 'client', text_content: 'Pode mandar no crédito por favor' },
      { sender_type: 'client', text_content: 'Hoje vou pagar no pix' },
      { sender_type: 'client', text_content: 'Não consigo fazer pix agora, quero trocar de pix' }
    ]
  });

  assert.equal(
    profile.preferred_payment,
    'Cartão de Crédito',
    '2 Card orders vs 1 Pix order must resolve preferred_payment to Cartão de Crédito, never Pix'
  );
  assert.equal(
    profile.recent_orders[0].payment_method,
    '',
    'Empty BnPedido ListaPedidoPagamento must NOT default payment_method to Pix'
  );

  // 1b. Recording an unpaid Status=1 Pix Online order must tag `payment_pending_pix: true`
  //     and MUST NOT overwrite `preferred_payment: "Cartão de Crédito"` with `"Pix"`!
  const mockSb = createDeterministicMockSupabase({
    contacts: [
      {
        id: CONTACT_ID,
        tenant_id: TENANT_ID,
        name: 'Vanessa Silva',
        phone: VANESSA_PHONE,
        customer_profile: profile
      }
    ]
  });

  const contactInfo = { ...mockSb.db.contacts[0] };
  const afterUnpaidPixProfile = await recordOrderInCustomerProfile({
    supabase: mockSb,
    contactInfo,
    finalPayload: buildVanessaJsOrderPayload('Pix Online'),
    resData: { ACdPedido: ORDER_14486_NUM, ARetorno: `{${ORDER_14486_ID}}` },
    computedTotal: 86,
    companySettings: buildBurguerPlusSettings(),
    isPendingUnpaidPix: true,
    orderStatus: 1,
    fetchImpl: async () => makeJsonHttpResponse(404, {})
  });

  assert.equal(
    afterUnpaidPixProfile.preferred_payment,
    'Cartão de Crédito',
    'Unpaid Status=1 Pix Online order MUST NOT promote Pix into preferred_payment'
  );
  assert.equal(afterUnpaidPixProfile.recent_orders[0].order_number, ORDER_14486_NUM);
  assert.equal(afterUnpaidPixProfile.recent_orders[0].payment_pending_pix, true);

  // 1c. Prompt section explicitly forbids pre-selecting habitual payment and marks [PIX PENDENTE NÃO PAGO]
  const promptSection = buildCustomerProfilePromptSection({ customer_profile: afterUnpaidPixProfile });
  assert.equal(promptSection, formatCustomerProfileForPrompt({ customer_profile: afterUnpaidPixProfile }));
  assert.match(promptSection, /PROIBIDO pré-selecionar ou assumir no resumo sem perguntar a forma de pagamento no atendimento atual/);
  assert.match(promptSection, /#14486 \([^)]+\) \[PIX PENDENTE NÃO PAGO\]/);

  // 1d. AutomationWorker Etapa 3 systemPrompt explicitly forbids assuming Pix
  let capturedSystemPrompt = '';
  const worker = new AutomationWorker();
  worker.init = () => {};
  worker.getGenAI = () => ({
    getGenerativeModel(cfg) {
      if (cfg?.systemInstruction?.parts?.[0]?.text) {
        capturedSystemPrompt = cfg.systemInstruction.parts[0].text;
      }
      const isJsonDraft = cfg?.generationConfig?.responseMimeType === 'application/json';
      return {
        async generateContent() {
          const txt = isJsonDraft
            ? '{"jsOrder":{}}'
            : 'Qual será a forma de pagamento hoje: Pix, Cartão de Crédito, Débito ou Dinheiro?';
          return {
            response: {
              candidates: [{ content: { parts: [{ text: txt }] } }],
              functionCalls: () => [],
              text: () => txt
            }
          };
        }
      };
    }
  });

  const mockSbForPrompt = createDeterministicMockSupabase({
    companies: [{ id: TENANT_ID, name: 'Burguer Plus', global_ai_enabled: true, settings: buildBurguerPlusSettings() }],
    contacts: [{ id: CONTACT_ID, tenant_id: TENANT_ID, name: 'Vanessa Silva', phone: VANESSA_PHONE, customer_profile: { preferred_payment: 'Pix' } }],
    conversations: [{ id: CONV_ID, tenant_id: TENANT_ID, contact_id: CONTACT_ID, instance_id: INSTANCE_ID, status: 'bot', ai_paused: false }]
  });

  await withMockedGlobalFetch(
    async (url) => {
      const u = String(url);
      if (u.includes('GetHorarioAtendimento')) return makeJsonHttpResponse(200, { result: true, open: true });
      if (u.includes('BnGrupo')) return makeJsonHttpResponse(200, { value: [] });
      return makeJsonHttpResponse(200, { value: [] });
    },
    async () => {
      await worker.generateResponse({
        tenantId: TENANT_ID,
        instanceId: INSTANCE_ID,
        conversationId: CONV_ID,
        contactId: CONTACT_ID,
        jid: VANESSA_JID,
        textMessage: 'Quero fechar meu pedido',
        botSettings: { name: 'Luna Pedido', endpoints: ['cardapio', 'pedido', 'pix', 'cliente', 'frete'] },
        supabaseClient: mockSbForPrompt
      });
    }
  );

  assert.match(capturedSystemPrompt, /PROIBIDO ASSUMIR PIX/);
  assert.match(capturedSystemPrompt, /NUNCA pré-preencha "Forma de Pagamento: Pix/);
});

// ===========================================================================
// 2. 15-MINUTE PROACTIVE UNPAID-PIX FOLLOW-UP (`PixFollowUpManager`)
// ===========================================================================

test('2. PixFollowUpManager: <15m silent, >=15m Status=1 sends consultative nudge & persists idempotently, Status=11/13 self-heals to PAID with 0 nudges, >90m untouched', async () => {
  clearPixPaymentLinkCache();
  resetGastrofoodFirewallStateForTests();

  const t0Ms = Date.parse('2026-12-22T22:58:55.000Z'); // 19:58:55 BRT

  const mockSb = createDeterministicMockSupabase({
    companies: [
      {
        id: TENANT_ID,
        name: 'Burguer Plus',
        settings: buildBurguerPlusSettings()
      }
    ],
    contacts: [
      {
        id: CONTACT_ID,
        tenant_id: TENANT_ID,
        name: 'Vanessa Silva',
        phone: VANESSA_PHONE,
        whatsapp_jid: VANESSA_JID,
        id_gastro_food: CLIENT_GUID,
        is_blocked: false,
        bot_status: 'active'
      }
    ],
    conversations: [
      {
        id: CONV_ID,
        tenant_id: TENANT_ID,
        contact_id: CONTACT_ID,
        instance_id: INSTANCE_ID,
        status: 'bot',
        ai_paused: false,
        ai_paused_manually: false
      },
      {
        id: 'conv-paid-11',
        tenant_id: TENANT_ID,
        contact_id: CONTACT_ID,
        instance_id: INSTANCE_ID,
        status: 'bot',
        ai_paused: false,
        ai_paused_manually: false
      },
      {
        id: 'conv-paid-13',
        tenant_id: TENANT_ID,
        contact_id: CONTACT_ID,
        instance_id: INSTANCE_ID,
        status: 'bot',
        ai_paused: false,
        ai_paused_manually: false
      },
      {
        id: 'conv-old-120m',
        tenant_id: TENANT_ID,
        contact_id: CONTACT_ID,
        instance_id: INSTANCE_ID,
        status: 'bot',
        ai_paused: false,
        ai_paused_manually: false
      }
    ],
    pix_payment_links: [
      {
        short_code: PIX_SHORT_CODE,
        tenant_id: TENANT_ID,
        conversation_id: CONV_ID,
        order_id: ORDER_14486_ID,
        order_number: ORDER_14486_NUM,
        amount: 86,
        status: 'PENDING',
        created_at: new Date(t0Ms).toISOString(),
        followup_sent_at: null
      },
      {
        short_code: 'PaidC6St11',
        tenant_id: TENANT_ID,
        conversation_id: 'conv-paid-11',
        order_id: '11111111-AAAA-4BBB-8CCC-111111111111',
        order_number: '14478',
        amount: 75,
        status: 'PENDING',
        created_at: new Date(t0Ms).toISOString(),
        followup_sent_at: null
      },
      {
        short_code: 'PaidC6St13',
        tenant_id: TENANT_ID,
        conversation_id: 'conv-paid-13',
        order_id: '13131313-AAAA-4BBB-8CCC-131313131313',
        order_number: '14479',
        amount: 41,
        status: 'PENDING',
        created_at: new Date(t0Ms).toISOString(),
        followup_sent_at: null
      },
      {
        short_code: 'HistOld120',
        tenant_id: TENANT_ID,
        conversation_id: 'conv-old-120m',
        order_id: '90909090-AAAA-4BBB-8CCC-909090909090',
        order_number: '14410',
        amount: 64,
        status: 'PENDING',
        created_at: new Date(t0Ms - 105 * 60 * 1000).toISOString(), // 121m old at t+16m -> > 90m!
        followup_sent_at: null
      }
    ]
  });

  const sentWhatsappPayloads = [];
  const liveStatusByOrderId = new Map([
    [ORDER_14486_ID, { CdPedido: 14486, Status: 1, Valor: 86 }],
    ['11111111-AAAA-4BBB-8CCC-111111111111', { CdPedido: 14478, Status: 11, Valor: 75 }],
    ['13131313-AAAA-4BBB-8CCC-131313131313', { CdPedido: 14479, Status: 13, Valor: 41 }],
    ['90909090-AAAA-4BBB-8CCC-909090909090', { CdPedido: 14410, Status: 1, Valor: 64 }]
  ]);

  const mockFetch = async (url) => {
    const u = String(url);
    const matchOrder = u.match(/\/BnPedido\(([0-9A-Fa-f-]+)\)$/);
    if (matchOrder) {
      const id = matchOrder[1].toUpperCase();
      const row = liveStatusByOrderId.get(id);
      if (!row) return makeJsonHttpResponse(404, {});
      return makeJsonHttpResponse(200, {
        IdPedido: id,
        CdPedido: row.CdPedido,
        Status: row.Status,
        SubTotal: row.Valor,
        TxServico: 0
      });
    }
    if (u.includes('/ListaPedidoPagamento')) {
      return makeJsonHttpResponse(200, {
        value: [{ IdPedidoPagamento: PAYMENT_ROW_ID, FormaPagto: 'Pix Online', Valor: 86, Recebido: 86 }]
      });
    }
    return makeJsonHttpResponse(200, { result: true, open: true });
  };

  // Verify suspension guard in alpha / local dev
  const alphaMgr = new PixFollowUpManager({ env: { APP_ENV: 'alpha' } });
  assert.equal(alphaMgr.start(), false, 'PixFollowUpManager.start() must be strictly no-op in APP_ENV=alpha');

  const manager = new PixFollowUpManager({
    supabase: mockSb,
    nodeId: 'PROD-C',
    env: { APP_ENV: 'production', APP_PUBLIC_URL: 'https://chat-boot-theta.vercel.app' },
    isInstanceAllowedForNodeFn: () => true,
    hasActiveSessionLeaseFn: async () => true,
    checkGastrofoodStoreOpenFn: async () => ({ ok: true, open: true }),
    fetchImpl: mockFetch,
    sendWhatsAppTextFn: async (payload) => {
      sentWhatsappPayloads.push(payload);
      return { sent: true, messageId: `WA_FUP_${payload.row.short_code}` };
    }
  });

  // 2a. At +10 minutes (< 15m): NO nudge sent
  const sweepAt10m = await manager.runSweepOnce({
    nowMs: t0Ms + 10 * 60 * 1000,
    forceRun: true
  });
  assert.equal(sweepAt10m.sent, 0);
  assert.equal(sentWhatsappPayloads.length, 0);

  // 2b. At +16 minutes (>= 15m):
  //     - PiUH3V3PQT (Status=1) -> sends 1 consultative nudge, persists followup_sent_at & outbound message metadata
  //     - PaidC6St11 (Status=11) -> self-heals to PAID, sends 0 nudges
  //     - PaidC6St13 (Status=13) -> self-heals to PAID, sends 0 nudges
  //     - HistOld120 (121m old > 90m) -> untouched!
  const t16m = t0Ms + 16 * 60 * 1000;
  const sweepAt16m = await manager.runSweepOnce({
    nowMs: t16m,
    forceRun: true
  });

  assert.equal(sweepAt16m.sent, 1, 'Only the active Status=1 order within 15m..90m must receive a nudge');
  assert.equal(sentWhatsappPayloads.length, 1);

  const sentMsg = sentWhatsappPayloads[0];
  assert.equal(sentMsg.conversationId, CONV_ID);
  assert.match(sentMsg.text, /Oi, Vanessa!/);
  assert.match(sentMsg.text, /Pedido \*#14486\* \(R\$ 86,00\)/);
  assert.match(sentMsg.text, /aguardando a confirmação do pagamento Pix \(ou o envio do comprovante\) para liberar o preparo na cozinha/);
  assert.match(sentMsg.text, /Pix Copia e Cola/);
  assert.match(sentMsg.text, /https:\/\/chat-boot-theta\.vercel\.app\/pix\/PiUH3V3PQT/);
  assert.match(sentMsg.text, /"Cartão de Crédito".*"Cartão de Débito".*"Dinheiro"/);

  // Verify DB persistence on `pix_payment_links` and `messages`
  const vanessaLinkRow = mockSb.db.pix_payment_links.find((r) => r.short_code === PIX_SHORT_CODE);
  assert.equal(vanessaLinkRow.followup_sent_at, new Date(t16m).toISOString());
  assert.equal(vanessaLinkRow.status, 'PENDING');

  const persistedOutbound = mockSb.db.messages.find((m) => m.conversation_id === CONV_ID);
  assert.ok(persistedOutbound, 'Outbound follow-up message must be persisted in messages table');
  assert.equal(persistedOutbound.metadata?.pix_followup_15m, true);
  assert.equal(persistedOutbound.raw_payload?.pix_followup_15m, true);

  // Verify C6 self-healing on Status=11 and Status=13
  const link11 = mockSb.db.pix_payment_links.find((r) => r.short_code === 'PaidC6St11');
  const link13 = mockSb.db.pix_payment_links.find((r) => r.short_code === 'PaidC6St13');
  assert.equal(link11.status, 'PAID', 'Live BnPedido.Status === 11 must self-heal pix_payment_links.status to PAID');
  assert.equal(link13.status, 'PAID', 'Live BnPedido.Status === 13 must self-heal pix_payment_links.status to PAID');

  // Verify >90m historical row untouched
  const oldRow = mockSb.db.pix_payment_links.find((r) => r.short_code === 'HistOld120');
  assert.equal(oldRow.status, 'PENDING');
  assert.equal(oldRow.followup_sent_at, null);

  // 2c. 100% Idempotency on subsequent sweeps (both same manager AND fresh restarted manager)
  const sweepAt18m = await manager.runSweepOnce({
    nowMs: t0Ms + 18 * 60 * 1000,
    forceRun: true
  });
  assert.equal(sweepAt18m.sent, 0);
  assert.equal(sentWhatsappPayloads.length, 1);

  const restartedManager = new PixFollowUpManager({
    supabase: mockSb,
    nodeId: 'PROD-C',
    env: { APP_ENV: 'production' },
    isInstanceAllowedForNodeFn: () => true,
    hasActiveSessionLeaseFn: async () => true,
    checkGastrofoodStoreOpenFn: async () => ({ ok: true, open: true }),
    fetchImpl: mockFetch,
    sendWhatsAppTextFn: async (payload) => {
      sentWhatsappPayloads.push(payload);
      return { sent: true };
    }
  });
  const sweepAfterRestart = await restartedManager.runSweepOnce({
    nowMs: t0Ms + 22 * 60 * 1000,
    forceRun: true
  });
  assert.equal(sweepAfterRestart.sent, 0, 'Fresh worker after restart must NOT re-send 15m follow-up');
  assert.equal(sentWhatsappPayloads.length, 1);
});

// ===========================================================================
// 3. TWO-TIER PAYMENT CONVERSION (`Pix Status=1` -> `Cartão / Dinheiro`)
// ===========================================================================

test('3A. Ambiguous "Vai ser cartão": returns AMBIGUOUS_CARD_TYPE without ERP mutation, and agent.js blocks fake CRM note & strips premature "Já atualizei" claim', async () => {
  clearPixPaymentLinkCache();
  resetGastrofoodFirewallStateForTests();
  resetCrmNoteDedupCacheForTests();

  let erpCalls = 0;
  const directAmbRes = await convertUnpaidPixOrderPayment({
    tenantId: TENANT_ID,
    conversationId: CONV_ID,
    newPaymentMethod: 'Vai ser cartão',
    fetchImpl: async () => {
      erpCalls++;
      return makeJsonHttpResponse(500, {});
    }
  });

  assert.equal(directAmbRes.ok, false);
  assert.equal(directAmbRes.errorCode, 'AMBIGUOUS_CARD_TYPE');
  assert.equal(directAmbRes.requiresClarification, true);
  assert.equal(erpCalls, 0, 'Ambiguous card request must NEVER touch GastroFood ERP');

  // Test through full `agent.js` turn where LLM attempts fake CRM note + premature "Já atualizei..."
  const mockSb = createDeterministicMockSupabase({
    companies: [{ id: TENANT_ID, name: 'Burguer Plus', global_ai_enabled: true, settings: buildBurguerPlusSettings() }],
    contacts: [
      {
        id: CONTACT_ID,
        tenant_id: TENANT_ID,
        name: 'Vanessa Silva',
        phone: VANESSA_PHONE,
        id_gastro_food: CLIENT_GUID,
        customer_profile: {
          recent_orders: [
            {
              order_number: ORDER_14486_NUM,
              order_id: ORDER_14486_ID,
              date: new Date().toISOString(),
              total: 86,
              payment_method: 'Pix',
              payment_pending_pix: true,
              items_summary: '1x Plus Mega'
            }
          ]
        }
      }
    ],
    conversations: [{ id: CONV_ID, tenant_id: TENANT_ID, contact_id: CONTACT_ID, instance_id: INSTANCE_ID, status: 'bot', ai_paused: false }]
  });

  await createPixPaymentLink({
    tenantId: TENANT_ID,
    conversationId: CONV_ID,
    orderId: ORDER_14486_ID,
    orderNumber: ORDER_14486_NUM,
    amount: 86,
    dynamicEmvPayload: SAMPLE_C6_EMV,
    companyName: 'Burguer Plus',
    companySettings: buildBurguerPlusSettings(),
    orderPayload: buildVanessaJsOrderPayload('Pix Online'),
    shortCode: PIX_SHORT_CODE,
    supabaseClient: mockSb
  });

  recordPendingGastrofoodPixOrder({
    tenantId: TENANT_ID,
    conversationId: CONV_ID,
    storeId: STORE_GUID,
    phone: VANESSA_PHONE,
    pagto: 'Pix Online',
    cdPedido: ORDER_14486_NUM,
    pedidoId: ORDER_14486_ID,
    status: 1,
    total: 86,
    orderPayload: buildVanessaJsOrderPayload('Pix Online')
  });

  const worker = new AutomationWorker();
  worker.init = () => {};
  let llmStep = 0;
  worker.getGenAI = () => ({
    getGenerativeModel(cfg) {
      if (cfg?.generationConfig?.responseMimeType === 'application/json') {
        return {
          async generateContent() {
            return {
              response: {
                candidates: [{ content: { parts: [{ text: '{"jsOrder":{}}' }] } }],
                functionCalls: () => [],
                text: () => '{"jsOrder":{}}'
              }
            };
          }
        };
      }
      return {
        async generateContent() {
          llmStep++;
          if (llmStep === 1) {
            return {
              response: {
                candidates: [
                  {
                    content: {
                      parts: [
                        {
                          functionCall: {
                            name: 'Registrar_anotacao_crm_interna',
                            args: {
                              titulo: 'Alteração de Forma de Pagamento (PIX para Cartão)',
                              dificuldade_encontrada: 'Cliente pediu para trocar pagamento Pix para cartão na entrega'
                            }
                          }
                        }
                      ]
                    }
                  }
                ],
                functionCalls: () => [
                  {
                    name: 'Registrar_anotacao_crm_interna',
                    args: {
                      titulo: 'Alteração de Forma de Pagamento (PIX para Cartão)',
                      dificuldade_encontrada: 'Cliente pediu para trocar pagamento Pix para cartão na entrega'
                    }
                  }
                ],
                text: () => ''
              }
            };
          }
          return {
            response: {
              candidates: [
                {
                  content: {
                    parts: [{ text: 'Já atualizei aqui para o entregador levar a maquininha! Será Crédito ou Débito?' }]
                  }
                }
              ],
              functionCalls: () => [],
              text: () => 'Já atualizei aqui para o entregador levar a maquininha! Será Crédito ou Débito?'
            }
          };
        }
      };
    }
  });

  const reply = await withMockedGlobalFetch(
    async (url) => {
      const u = String(url);
      if (u.includes('GetHorarioAtendimento')) return makeJsonHttpResponse(200, { result: true, open: true });
      if (u.includes('BnGrupo')) return makeJsonHttpResponse(200, { value: [] });
      return makeJsonHttpResponse(200, { value: [] });
    },
    async () =>
      worker.generateResponse({
        tenantId: TENANT_ID,
        instanceId: INSTANCE_ID,
        conversationId: CONV_ID,
        contactId: CONTACT_ID,
        jid: VANESSA_JID,
        textMessage: 'Vai ser cartão',
        botSettings: { name: 'Luna Pedido', endpoints: ['cardapio', 'pedido', 'pix', 'cliente', 'frete'] },
        supabaseClient: mockSb
      })
  );

  assert.equal(mockSb.db.contact_notes.length, 0, 'Fake CRM note for payment switch must be blocked');
  assert.doesNotMatch(reply, /já\s+atualizei/i, 'Safety net must strip premature "Já atualizei" claim');
  assert.doesNotMatch(reply, /levar\s+a\s+maquininha/i);
  assert.match(reply, /Cartão de Crédito/i);
  assert.match(reply, /Cartão de Débito/i);
});

test('3B. Attempt 1 (Primary In-Place Update): "Crédito" PATCHes BnPedidoPagamento + BnPedido(Status=2) + EnviarPedidoParaSocket, verifies Status>=2, marks Pix CONVERTED (/pix/:code -> EXPIRED), clears firewall, and updates customer_profile', async () => {
  clearPixPaymentLinkCache();
  resetGastrofoodFirewallStateForTests();

  const mockSb = createDeterministicMockSupabase({
    contacts: [
      {
        id: CONTACT_ID,
        tenant_id: TENANT_ID,
        name: 'Vanessa Silva',
        phone: VANESSA_PHONE,
        id_gastro_food: CLIENT_GUID,
        customer_profile: {
          preferred_payment: '',
          preferred_payment_source: 'auto',
          recent_orders: [
            {
              order_number: ORDER_14486_NUM,
              order_id: ORDER_14486_ID,
              date: new Date().toISOString(),
              total: 86,
              payment_method: 'Pix',
              payment_pending_pix: true,
              items_summary: '1x Plus Mega + 1x Coxinha + 1x H2O'
            }
          ]
        }
      }
    ]
  });

  await createPixPaymentLink({
    tenantId: TENANT_ID,
    conversationId: CONV_ID,
    orderId: ORDER_14486_ID,
    orderNumber: ORDER_14486_NUM,
    amount: 86,
    dynamicEmvPayload: SAMPLE_C6_EMV,
    companyName: 'Burguer Plus',
    companySettings: buildBurguerPlusSettings(),
    orderPayload: buildVanessaJsOrderPayload('Pix Online'),
    shortCode: PIX_SHORT_CODE,
    supabaseClient: mockSb
  });

  recordPendingGastrofoodPixOrder({
    tenantId: TENANT_ID,
    conversationId: CONV_ID,
    storeId: STORE_GUID,
    phone: VANESSA_PHONE,
    pagto: 'Pix Online',
    cdPedido: ORDER_14486_NUM,
    pedidoId: ORDER_14486_ID,
    status: 1,
    total: 86,
    orderPayload: buildVanessaJsOrderPayload('Pix Online')
  });

  // Live ERP state machine
  const erpState = {
    status: 1,
    formaPagto: 'Pix Online',
    valor: 86,
    recebido: 86,
    socketPushedGuid: null
  };
  const erpLog = [];

  const mockFetch = async (url, opts = {}) => {
    const method = (opts.method || 'GET').toUpperCase();
    const u = String(url);
    const body = opts.body ? JSON.parse(opts.body) : null;
    erpLog.push({ method, url: u, body });

    if (method === 'GET' && u.endsWith(`/BnPedido(${ORDER_14486_ID})`)) {
      return makeJsonHttpResponse(200, {
        IdPedido: ORDER_14486_ID,
        CdPedido: 14486,
        Status: erpState.status,
        SubTotal: 78,
        TxServico: 8
      });
    }
    if (method === 'GET' && u.endsWith(`/BnPedido(${ORDER_14486_ID})/ListaPedidoPagamento`)) {
      return makeJsonHttpResponse(200, {
        value: [
          {
            IdPedidoPagamento: PAYMENT_ROW_ID,
            FormaPagto: erpState.formaPagto,
            Valor: erpState.valor,
            Recebido: erpState.recebido
          }
        ]
      });
    }
    if (method === 'PATCH' && u.endsWith(`/BnPedidoPagamento(${PAYMENT_ROW_ID})`)) {
      erpState.formaPagto = body.FormaPagto;
      erpState.valor = body.Valor;
      erpState.recebido = body.Recebido;
      return makeJsonHttpResponse(200, { ok: true });
    }
    if (method === 'PATCH' && u.endsWith(`/BnPedido(${ORDER_14486_ID})`)) {
      erpState.status = body.Status;
      return makeJsonHttpResponse(200, { ok: true });
    }
    if (method === 'POST' && u.endsWith('/PedidoService/EnviarPedidoParaSocket')) {
      erpState.socketPushedGuid = body.AIdPedido;
      return { ok: true, status: 204, async text() { return ''; }, async json() { return {}; } };
    }
    return makeJsonHttpResponse(404, {});
  };

  let printerPayloadCaptured = null;
  const contactRef = mockSb.db.contacts[0];

  const convRes = await convertUnpaidPixOrderPayment({
    tenantId: TENANT_ID,
    conversationId: CONV_ID,
    contactId: CONTACT_ID,
    phone: VANESSA_PHONE,
    companySettings: buildBurguerPlusSettings(),
    contactInfo: contactRef,
    newPaymentMethod: 'Crédito',
    supabaseClient: mockSb,
    fetchImpl: mockFetch,
    dispatchPrinterAlertFn: async (p) => {
      printerPayloadCaptured = p;
    }
  });

  assert.equal(convRes.ok, true);
  assert.equal(convRes.mode, 'in_place_update');
  assert.equal(convRes.orderNumber, ORDER_14486_NUM);
  assert.equal(convRes.status, 2);
  assert.equal(convRes.normalizedPaymentMethod, 'Cartao Credito');
  assert.equal(convRes.orderTotal, 86);
  assert.equal(convRes.receivedAmount, 86);

  // Verify exact ERP sequence & payloads
  const patchPayCall = erpLog.find((c) => c.method === 'PATCH' && c.url.includes('/BnPedidoPagamento('));
  assert.deepEqual(patchPayCall.body, { FormaPagto: 'Cartao Credito', Valor: 86, Recebido: 86 });

  const patchOrdCall = erpLog.find((c) => c.method === 'PATCH' && c.url.includes(`/BnPedido(${ORDER_14486_ID})`));
  assert.deepEqual(patchOrdCall.body, { Status: 2 });

  const socketCall = erpLog.find((c) => c.method === 'POST' && c.url.includes('/EnviarPedidoParaSocket'));
  assert.deepEqual(socketCall.body, { AIdPedido: `{${ORDER_14486_ID}}` });

  // Verify printer payload includes crisp ASCII message (never [object Object])
  assert.ok(printerPayloadCaptured?.message && !printerPayloadCaptured.message.includes('[object Object]'));
  assert.match(printerPayloadCaptured.message, /PEDIDO #14486.*CARTAO CREDITO/);

  // Verify pix_payment_links marked CONVERTED and public /pix/:code returns EXPIRED (blocking double payment!)
  const linkInDb = mockSb.db.pix_payment_links.find((r) => r.short_code === PIX_SHORT_CODE);
  assert.equal(linkInDb.status, 'CONVERTED');
  assert.equal(linkInDb.converted_order_number, ORDER_14486_NUM);

  const publicCharge = await getPublicPixChargeByCode(PIX_SHORT_CODE, { supabaseClient: mockSb });
  assert.equal(publicCharge.status, 'EXPIRED', 'CONVERTED Pix link must render as EXPIRED on /pix/:code to block late C6 payment');
  assert.equal(publicCharge.rawStatus, 'CONVERTED');

  const remainingPending = await findPendingPixLinksForConversation({
    tenantId: TENANT_ID,
    conversationId: CONV_ID,
    supabaseClient: mockSb
  });
  assert.equal(remainingPending.length, 0);

  // Verify pendingPixOrdersStore cleared & customer_profile updated
  assert.equal(
    getPendingGastrofoodPixOrder({ tenantId: TENANT_ID, conversationId: CONV_ID, storeId: STORE_GUID, phone: VANESSA_PHONE }),
    null
  );
  const updatedProfile = mockSb.db.contacts[0].customer_profile;
  assert.equal(updatedProfile.preferred_payment, 'Cartao Credito');
  assert.equal(updatedProfile.recent_orders[0].payment_method, 'Cartao Credito');
  assert.equal(updatedProfile.recent_orders[0].payment_pending_pix, undefined);
});

test('3C. Attempt 2 Fallback (Part 1: Stored orderPayload when PATCH returns 403/500; Part 2: Live UTF-16LE stream reconstruction when verify still shows Status=1)', async () => {
  // -------------------------------------------------------------------------
  // PART 1: Stored `orderPayload` fallback when PATCH BnPedido returns 403
  // -------------------------------------------------------------------------
  clearPixPaymentLinkCache();
  resetGastrofoodFirewallStateForTests();

  const storedPayload = buildVanessaJsOrderPayload('Pix Online');
  const mockSb1 = createDeterministicMockSupabase({
    contacts: [
      {
        id: CONTACT_ID,
        tenant_id: TENANT_ID,
        name: 'Vanessa Silva',
        phone: VANESSA_PHONE,
        id_gastro_food: CLIENT_GUID,
        customer_profile: {
          recent_orders: [
            {
              order_number: ORDER_14486_NUM,
              order_id: ORDER_14486_ID,
              date: new Date().toISOString(),
              total: 86,
              payment_method: 'Pix',
              payment_pending_pix: true,
              items_summary: '1x Plus Mega + 1x Coxinha + 1x H2O'
            }
          ]
        }
      }
    ]
  });

  await createPixPaymentLink({
    tenantId: TENANT_ID,
    conversationId: CONV_ID,
    orderId: ORDER_14486_ID,
    orderNumber: ORDER_14486_NUM,
    amount: 86,
    dynamicEmvPayload: SAMPLE_C6_EMV,
    companyName: 'Burguer Plus',
    companySettings: buildBurguerPlusSettings(),
    orderPayload: storedPayload,
    shortCode: PIX_SHORT_CODE,
    supabaseClient: mockSb1
  });

  // Also engage anti-dup firewall (`submittedOrdersStore` + `pendingPixOrdersStore`) to prove `allowReplaceUnpaidPixOrderId` bypasses it!
  recordSubmittedGastrofoodOrder({
    tenantId: TENANT_ID,
    conversationId: CONV_ID,
    storeId: STORE_GUID,
    phone: VANESSA_PHONE,
    fingerprint: 'fp-vanessa-14486',
    pagto: 'Pix Online',
    status: 1,
    total: 86,
    orderPayload: storedPayload,
    response: { ACdPedido: ORDER_14486_NUM, ARetorno: `{${ORDER_14486_ID}}` }
  });

  let finalizedBody1 = null;
  let oldCancelledStatus1 = null;

  const mockFetchStored = async (url, opts = {}) => {
    const method = (opts.method || 'GET').toUpperCase();
    const u = String(url);
    const body = opts.body ? JSON.parse(opts.body) : null;

    if (method === 'GET' && u.endsWith(`/BnPedido(${ORDER_14486_ID})`)) {
      return makeJsonHttpResponse(200, { IdPedido: ORDER_14486_ID, CdPedido: 14486, Status: 1, SubTotal: 78, TxServico: 8 });
    }
    if (method === 'GET' && u.endsWith(`/BnPedido(${ORDER_14486_ID})/ListaPedidoPagamento`)) {
      return makeJsonHttpResponse(200, { value: [{ IdPedidoPagamento: PAYMENT_ROW_ID, FormaPagto: 'Pix Online', Valor: 86, Recebido: 86 }] });
    }
    if (method === 'PATCH' && u.endsWith(`/BnPedidoPagamento(${PAYMENT_ROW_ID})`)) {
      return makeJsonHttpResponse(200, { ok: true });
    }
    if (method === 'PATCH' && u.endsWith(`/BnPedido(${ORDER_14486_ID})`)) {
      if (body?.Status === 2) {
        return makeJsonHttpResponse(403, { error: 'Forbidden Status transition on cloud gateway order' });
      }
      if (body?.Status === 9) {
        oldCancelledStatus1 = 9;
        return makeJsonHttpResponse(200, { ok: true });
      }
    }
    if (method === 'POST' && u.endsWith('/PedidoCardapioService/FinalizeOrder')) {
      finalizedBody1 = body;
      // Exact Delphi XData FinalizeOrder response shape: UUID inside ACdPedido, ARetorno: "OK"
      return makeJsonHttpResponse(200, {
        result: true,
        ACdPedido: `{${REPLACEMENT_14499_ID}}`,
        ARetorno: 'OK'
      });
    }
    if (method === 'GET' && u.includes(`/BnPedido(${REPLACEMENT_14499_ID})`) && !u.includes('/ListaPedidoPagamento')) {
      return makeJsonHttpResponse(200, { IdPedido: REPLACEMENT_14499_ID, CdPedido: 14499, Status: 2, SubTotal: 78, TxServico: 8 });
    }
    if (method === 'GET' && u.endsWith(`/BnPedido(${REPLACEMENT_14499_ID})/ListaPedidoPagamento`)) {
      return makeJsonHttpResponse(200, { value: [{ IdPedidoPagamento: '77777777-7777-4777-8777-777777777777', FormaPagto: 'Cartao Credito', Valor: 86, Recebido: 86 }] });
    }
    return makeJsonHttpResponse(404, {});
  };

  const res2A = await convertUnpaidPixOrderPayment({
    tenantId: TENANT_ID,
    conversationId: CONV_ID,
    contactId: CONTACT_ID,
    phone: VANESSA_PHONE,
    companySettings: buildBurguerPlusSettings(),
    contactInfo: mockSb1.db.contacts[0],
    newPaymentMethod: 'Cartão de Crédito',
    supabaseClient: mockSb1,
    fetchImpl: mockFetchStored
  });

  assert.equal(res2A.ok, true);
  assert.equal(res2A.mode, 'replacement_order');
  assert.equal(res2A.oldOrderNumber, ORDER_14486_NUM);
  assert.equal(res2A.newOrderNumber, REPLACEMENT_14499_NUM);
  assert.equal(res2A.newOrderId, REPLACEMENT_14499_ID);
  assert.equal(res2A.status, 2);
  assert.ok(finalizedBody1?.jsOrder);
  assert.equal(finalizedBody1.jsOrder.pagto, 'Cartao Credito');
  assert.equal(finalizedBody1.jsOrder.received, 86);
  assert.notEqual(finalizedBody1.jsOrder.idBag, storedPayload.jsOrder.idBag, 'Replacement FinalizeOrder must generate fresh idBag');
  assert.equal(oldCancelledStatus1, 9, 'Old Status=1 order must receive best-effort PATCH { Status: 9 }');

  const linkRow1 = mockSb1.db.pix_payment_links.find((r) => r.short_code === PIX_SHORT_CODE);
  assert.equal(linkRow1.status, 'SUPERSEDED');
  assert.equal(linkRow1.converted_order_number, REPLACEMENT_14499_NUM);

  const pub1 = await getPublicPixChargeByCode(PIX_SHORT_CODE, { supabaseClient: mockSb1 });
  assert.equal(pub1.status, 'EXPIRED');
  assert.equal(pub1.rawStatus, 'SUPERSEDED');
  assert.equal(pub1.convertedOrderNumber, REPLACEMENT_14499_NUM);

  const prof1 = mockSb1.db.contacts[0].customer_profile;
  assert.equal(prof1.recent_orders[0].order_number, REPLACEMENT_14499_NUM);
  assert.equal(prof1.recent_orders[0].converted_from_order_number, ORDER_14486_NUM);
  assert.equal(prof1.recent_orders[0].payment_method, 'Cartao Credito');

  // -------------------------------------------------------------------------
  // PART 2: Live UTF-16LE `ClienteJson`/`EnderecoJson` + `ListaPedidoItem`
  //         stream reconstruction when NO `orderPayload` exists AND Tier 1
  //         re-read verification still shows `Status === 1`!
  // -------------------------------------------------------------------------
  clearPixPaymentLinkCache();
  resetGastrofoodFirewallStateForTests();

  const mockSb2 = createDeterministicMockSupabase({
    pix_payment_links: [
      {
        short_code: PIX_SHORT_CODE,
        tenant_id: TENANT_ID,
        conversation_id: CONV_ID,
        order_id: ORDER_14486_ID,
        order_number: ORDER_14486_NUM,
        amount: 86,
        status: 'PENDING',
        order_payload: null, // Legacy / pre-migration row with NO stored order_payload!
        created_at: new Date().toISOString()
      }
    ],
    contacts: [
      {
        id: CONTACT_ID,
        tenant_id: TENANT_ID,
        name: 'Vanessa Silva',
        phone: VANESSA_PHONE,
        id_gastro_food: CLIENT_GUID,
        customer_profile: {
          recent_orders: [
            {
              order_number: ORDER_14486_NUM,
              order_id: ORDER_14486_ID,
              date: new Date().toISOString(),
              total: 86,
              payment_method: 'Pix',
              payment_pending_pix: true,
              items_summary: '1x Plus Mega + 1x Coxinha + 1x H2O'
            }
          ]
        }
      }
    ]
  });

  const item1Uuid = 'D1111111-1111-4111-8111-111111111111';
  const item2Uuid = 'D2222222-2222-4222-8222-222222222222';
  const item3Uuid = 'D3333333-3333-4333-8333-333333333333';

  let finalizedBody2 = null;
  let oldCancelledStatus2 = null;

  const mockFetchLiveStream = async (url, opts = {}) => {
    const method = (opts.method || 'GET').toUpperCase();
    const u = String(url);
    const body = opts.body ? JSON.parse(opts.body) : null;

    if (method === 'GET' && u.endsWith(`/BnPedido(${ORDER_14486_ID})`)) {
      // Simulates Delphi XData ignoring PATCH Status=2 so verification STILL sees Status=1!
      return makeJsonHttpResponse(200, {
        IdPedido: ORDER_14486_ID,
        CdPedido: 14486,
        FkUsuarioEstab: STORE_GUID,
        FkUsuarioCliente: CLIENT_GUID,
        Modulo: 1,
        Status: 1,
        SubTotal: 78,
        TxServico: 8,
        Desconto: 0,
        PrevisaoEntrega: 35
      });
    }
    if (method === 'GET' && u.endsWith(`/BnPedido(${ORDER_14486_ID})/ListaPedidoPagamento`)) {
      return makeJsonHttpResponse(200, {
        value: [{ IdPedidoPagamento: PAYMENT_ROW_ID, FormaPagto: 'Pix Online', Valor: 86, Recebido: 86 }]
      });
    }
    if (method === 'PATCH' && u.endsWith(`/BnPedidoPagamento(${PAYMENT_ROW_ID})`)) {
      return makeJsonHttpResponse(200, { ok: true });
    }
    if (method === 'PATCH' && u.endsWith(`/BnPedido(${ORDER_14486_ID})`)) {
      if (body?.Status === 9) oldCancelledStatus2 = 9;
      return makeJsonHttpResponse(200, { ok: true });
    }
    if (method === 'POST' && u.endsWith('/PedidoService/EnviarPedidoParaSocket')) {
      return { ok: true, status: 204, async text() { return ''; }, async json() { return {}; } };
    }
    // Live UTF-16LE streams: ClienteJson WITHOUT BOM (raw alternating \x00 bytes), EnderecoJson WITH FF FE BOM!
    if (method === 'GET' && u.endsWith(`/BnPedido(${ORDER_14486_ID})/ClienteJson`)) {
      return makeUtf16StreamHttpResponse(
        {
          IdUsuario: CLIENT_GUID,
          Codigo: '4821',
          NomeRazao: 'Vanessa Silva',
          Ddi: '55',
          Telefone: '11942823056',
          CpfCnpj: ''
        },
        { withBom: false }
      );
    }
    if (method === 'GET' && u.endsWith(`/BnPedido(${ORDER_14486_ID})/EnderecoJson`)) {
      return makeUtf16StreamHttpResponse(
        {
          IdEndereco: ADDRESS_GUID,
          Cep: '06754000',
          Logradouro: 'Rua das Camelias',
          Numero: '142',
          Bairro: 'Parque Assuncao',
          Cidade: 'Taboao da Serra',
          Uf: 'SP',
          Complemento: 'Casa 2',
          Distancia: '2,10',
          Tempo: '10 mins'
        },
        { withBom: true }
      );
    }
    if (method === 'GET' && u.endsWith(`/BnPedido(${ORDER_14486_ID})/ListaPedidoItem`)) {
      return makeJsonHttpResponse(200, {
        value: [
          {
            IdPedidoItem: item1Uuid,
            FkProduto: 'AA111111-1111-4111-8111-111111111111',
            Codigo: '301',
            CodigoPdv: '301',
            Descricao: 'Plus Mega',
            Quantidade: 1,
            Valor: 46,
            TipoUnitario: 'UN'
          },
          {
            IdPedidoItem: item2Uuid,
            FkProduto: 'AA222222-2222-4222-8222-222222222222',
            Codigo: '412',
            CodigoPdv: '412',
            Descricao: 'Coxinha de frango com requeijão',
            Quantidade: 1,
            Valor: 22,
            TipoUnitario: 'UN'
          },
          {
            IdPedidoItem: item3Uuid,
            FkProduto: 'AA333333-3333-4333-8333-333333333333',
            Codigo: '519',
            CodigoPdv: '519',
            Descricao: 'H2O LIMONETO 500 ml',
            Quantidade: 1,
            Valor: 10,
            TipoUnitario: 'UN'
          }
        ]
      });
    }
    if (method === 'GET' && u.endsWith(`/BnPedidoItem(${item1Uuid})/ListaItemCustomizado`)) {
      return makeJsonHttpResponse(200, {
        value: [
          {
            FkProduto: 'BB111111-1111-4111-8111-111111111111',
            FkPasso: 'CC111111-1111-4111-8111-111111111111',
            Codigo: '1065',
            CodigoPdv: 'C31',
            Descricao: 'Ao ponto',
            Quantidade: 1,
            Valor: 0,
            NumeroPasso: 1,
            TipoCalcCustom: 0
          }
        ]
      });
    }
    if (method === 'GET' && u.includes('/ListaItemCustomizado')) {
      return makeJsonHttpResponse(200, { value: [] });
    }
    if (method === 'POST' && u.endsWith('/PedidoCardapioService/FinalizeOrder')) {
      finalizedBody2 = body;
      return makeJsonHttpResponse(200, {
        result: true,
        ACdPedido: 14499,
        ARetorno: `{${REPLACEMENT_14499_ID}}`
      });
    }
    if (method === 'GET' && u.endsWith(`/BnPedido(${REPLACEMENT_14499_ID})`)) {
      return makeJsonHttpResponse(200, { IdPedido: REPLACEMENT_14499_ID, CdPedido: 14499, Status: 11, SubTotal: 78, TxServico: 8 });
    }
    if (method === 'GET' && u.endsWith(`/BnPedido(${REPLACEMENT_14499_ID})/ListaPedidoPagamento`)) {
      return makeJsonHttpResponse(200, { value: [{ IdPedidoPagamento: '77777777-7777-4777-8777-777777777777', FormaPagto: 'Cartao Credito', Valor: 86, Recebido: 86 }] });
    }
    return makeJsonHttpResponse(404, {});
  };

  // Also unit-verify `decodeGastrofoodStreamJson` directly on raw UTF-16LE Buffer
  const rawUtf16Buf = Buffer.from(JSON.stringify({ NomeRazao: 'Vanessa Silva', Cidade: 'Taboão da Serra' }), 'utf16le');
  assert.deepEqual(decodeGastrofoodStreamJson(rawUtf16Buf), { NomeRazao: 'Vanessa Silva', Cidade: 'Taboão da Serra' });

  const res2B = await convertUnpaidPixOrderPayment({
    tenantId: TENANT_ID,
    conversationId: CONV_ID,
    contactId: CONTACT_ID,
    phone: VANESSA_PHONE,
    companySettings: buildBurguerPlusSettings(),
    contactInfo: mockSb2.db.contacts[0],
    newPaymentMethod: 'Crédito',
    supabaseClient: mockSb2,
    fetchImpl: mockFetchLiveStream
  });

  assert.equal(res2B.ok, true);
  assert.equal(res2B.mode, 'replacement_order');
  assert.match(String(res2B.attempt1Error), /STRICT_VERIFY_STATUS_STILL_1/);
  assert.equal(res2B.newOrderNumber, REPLACEMENT_14499_NUM);
  assert.equal(res2B.status, 11);
  assert.equal(oldCancelledStatus2, 9);

  assert.ok(finalizedBody2?.jsOrder);
  assert.equal(finalizedBody2.jsOrder.pagto, 'Cartao Credito');
  assert.equal(finalizedBody2.jsOrder.subTotal, 78);
  assert.equal(finalizedBody2.jsOrder.txDelivery, 8);
  assert.equal(finalizedBody2.jsOrder.received, 86);
  assert.equal(finalizedBody2.jsOrder.custumer.NomeRazao, 'Vanessa Silva');
  assert.equal(finalizedBody2.jsOrder.address.Logradouro, 'Rua das Camelias');
  assert.equal(finalizedBody2.jsOrder.items.length, 3);
  assert.equal(finalizedBody2.jsOrder.items[0].itemsCuston[0].name, 'Ao ponto');
  assert.equal(mockSb2.db.pix_payment_links[0].status, 'SUPERSEDED');
});

test('3D. Cash with change ("Dinheiro"): rejects changeForAmount=50 (< R$ 86,00) with INVALID_CHANGE_AMOUNT, and applies Recebido=100 on changeForAmount=100', async () => {
  clearPixPaymentLinkCache();
  resetGastrofoodFirewallStateForTests();

  const mockSb = createDeterministicMockSupabase({
    pix_payment_links: [
      {
        short_code: PIX_SHORT_CODE,
        tenant_id: TENANT_ID,
        conversation_id: CONV_ID,
        order_id: ORDER_14486_ID,
        order_number: ORDER_14486_NUM,
        amount: 86,
        status: 'PENDING',
        created_at: new Date().toISOString()
      }
    ],
    contacts: [{ id: CONTACT_ID, tenant_id: TENANT_ID, name: 'Vanessa Silva', phone: VANESSA_PHONE, customer_profile: {} }]
  });

  const erpState = { status: 1, formaPagto: 'Pix Online', valor: 86, recebido: 86 };
  let patchCount = 0;

  const mockFetch = async (url, opts = {}) => {
    const method = (opts.method || 'GET').toUpperCase();
    const u = String(url);
    const body = opts.body ? JSON.parse(opts.body) : null;

    if (method === 'GET' && u.endsWith(`/BnPedido(${ORDER_14486_ID})`)) {
      return makeJsonHttpResponse(200, { IdPedido: ORDER_14486_ID, CdPedido: 14486, Status: erpState.status, SubTotal: 78, TxServico: 8 });
    }
    if (method === 'GET' && u.endsWith(`/BnPedido(${ORDER_14486_ID})/ListaPedidoPagamento`)) {
      return makeJsonHttpResponse(200, {
        value: [{ IdPedidoPagamento: PAYMENT_ROW_ID, FormaPagto: erpState.formaPagto, Valor: erpState.valor, Recebido: erpState.recebido }]
      });
    }
    if (method === 'PATCH' && u.endsWith(`/BnPedidoPagamento(${PAYMENT_ROW_ID})`)) {
      patchCount++;
      erpState.formaPagto = body.FormaPagto;
      erpState.valor = body.Valor;
      erpState.recebido = body.Recebido;
      return makeJsonHttpResponse(200, { ok: true });
    }
    if (method === 'PATCH' && u.endsWith(`/BnPedido(${ORDER_14486_ID})`)) {
      patchCount++;
      erpState.status = body.Status;
      return makeJsonHttpResponse(200, { ok: true });
    }
    if (method === 'POST' && u.endsWith('/PedidoService/EnviarPedidoParaSocket')) {
      return { ok: true, status: 204, async text() { return ''; }, async json() { return {}; } };
    }
    return makeJsonHttpResponse(404, {});
  };

  // Invalid change (< 86) -> rejected before any PATCH!
  const badChangeRes = await convertUnpaidPixOrderPayment({
    tenantId: TENANT_ID,
    conversationId: CONV_ID,
    contactId: CONTACT_ID,
    phone: VANESSA_PHONE,
    companySettings: buildBurguerPlusSettings(),
    newPaymentMethod: 'Dinheiro',
    changeForAmount: 50,
    supabaseClient: mockSb,
    fetchImpl: mockFetch
  });

  assert.equal(badChangeRes.ok, false);
  assert.equal(badChangeRes.errorCode, 'INVALID_CHANGE_AMOUNT');
  assert.equal(badChangeRes.orderTotal, 86);
  assert.equal(patchCount, 0, 'INVALID_CHANGE_AMOUNT must perform zero ERP PATCH calls');

  // Valid change (100 >= 86) -> succeeds with Recebido: 100!
  const goodChangeRes = await convertUnpaidPixOrderPayment({
    tenantId: TENANT_ID,
    conversationId: CONV_ID,
    contactId: CONTACT_ID,
    phone: VANESSA_PHONE,
    companySettings: buildBurguerPlusSettings(),
    newPaymentMethod: 'Dinheiro',
    changeForAmount: 100,
    supabaseClient: mockSb,
    fetchImpl: mockFetch
  });

  assert.equal(goodChangeRes.ok, true);
  assert.equal(goodChangeRes.mode, 'in_place_update');
  assert.equal(goodChangeRes.normalizedPaymentMethod, 'Dinheiro');
  assert.equal(goodChangeRes.orderTotal, 86);
  assert.equal(goodChangeRes.receivedAmount, 100);
  assert.equal(erpState.formaPagto, 'Dinheiro');
  assert.equal(erpState.recebido, 100);
});

test('3E. agent.js Post-Generation PixSwitchSafetyNet: executes convertUnpaidPixOrderPayment deterministically + onIrreversibleSideEffect when LLM calls zero tools on "Crédito"', async () => {
  clearPixPaymentLinkCache();
  resetGastrofoodFirewallStateForTests();

  const mockSb = createDeterministicMockSupabase({
    companies: [{ id: TENANT_ID, name: 'Burguer Plus', global_ai_enabled: true, settings: buildBurguerPlusSettings() }],
    contacts: [
      {
        id: CONTACT_ID,
        tenant_id: TENANT_ID,
        name: 'Vanessa Silva',
        phone: VANESSA_PHONE,
        id_gastro_food: CLIENT_GUID,
        customer_profile: {
          recent_orders: [
            {
              order_number: ORDER_14486_NUM,
              order_id: ORDER_14486_ID,
              date: new Date().toISOString(),
              total: 86,
              payment_method: 'Pix',
              payment_pending_pix: true,
              items_summary: '1x Plus Mega'
            }
          ]
        }
      }
    ],
    conversations: [{ id: CONV_ID, tenant_id: TENANT_ID, contact_id: CONTACT_ID, instance_id: INSTANCE_ID, status: 'bot', ai_paused: false }]
  });

  await createPixPaymentLink({
    tenantId: TENANT_ID,
    conversationId: CONV_ID,
    orderId: ORDER_14486_ID,
    orderNumber: ORDER_14486_NUM,
    amount: 86,
    dynamicEmvPayload: SAMPLE_C6_EMV,
    companyName: 'Burguer Plus',
    companySettings: buildBurguerPlusSettings(),
    shortCode: PIX_SHORT_CODE,
    supabaseClient: mockSb
  });

  recordPendingGastrofoodPixOrder({
    tenantId: TENANT_ID,
    conversationId: CONV_ID,
    storeId: STORE_GUID,
    phone: VANESSA_PHONE,
    pagto: 'Pix Online',
    cdPedido: ORDER_14486_NUM,
    pedidoId: ORDER_14486_ID,
    status: 1,
    total: 86
  });

  const erpState = { status: 1, formaPagto: 'Pix Online', socketPushed: false };
  let sideEffectMarked = false;

  const worker = new AutomationWorker();
  worker.init = () => {};
  worker.getGenAI = () => ({
    getGenerativeModel(cfg) {
      if (cfg?.generationConfig?.responseMimeType === 'application/json') {
        return {
          async generateContent() {
            return {
              response: {
                candidates: [{ content: { parts: [{ text: '{"jsOrder":{}}' }] } }],
                functionCalls: () => [],
                text: () => '{"jsOrder":{}}'
              }
            };
          }
        };
      }
      // LLM calls ZERO tools (RAG bypass) and tries to answer in text alone!
      return {
        async generateContent() {
          return {
            response: {
              candidates: [{ content: { parts: [{ text: 'Anotado no crédito!' }] } }],
              functionCalls: () => [],
              text: () => 'Anotado no crédito!'
            }
          };
        }
      };
    }
  });

  const reply = await withMockedGlobalFetch(
    async (url, opts = {}) => {
      const method = (opts.method || 'GET').toUpperCase();
      const u = String(url);
      const body = opts.body ? JSON.parse(opts.body) : null;
      if (method === 'GET' && u.endsWith(`/BnPedido(${ORDER_14486_ID})`)) {
        return makeJsonHttpResponse(200, { IdPedido: ORDER_14486_ID, CdPedido: 14486, Status: erpState.status, SubTotal: 78, TxServico: 8 });
      }
      if (method === 'GET' && u.endsWith(`/BnPedido(${ORDER_14486_ID})/ListaPedidoPagamento`)) {
        return makeJsonHttpResponse(200, { value: [{ IdPedidoPagamento: PAYMENT_ROW_ID, FormaPagto: erpState.formaPagto, Valor: 86, Recebido: 86 }] });
      }
      if (method === 'PATCH' && u.endsWith(`/BnPedidoPagamento(${PAYMENT_ROW_ID})`)) {
        erpState.formaPagto = body.FormaPagto;
        return makeJsonHttpResponse(200, { ok: true });
      }
      if (method === 'PATCH' && u.endsWith(`/BnPedido(${ORDER_14486_ID})`)) {
        erpState.status = body.Status;
        return makeJsonHttpResponse(200, { ok: true });
      }
      if (method === 'POST' && u.endsWith('/PedidoService/EnviarPedidoParaSocket')) {
        erpState.socketPushed = true;
        return { ok: true, status: 204, async text() { return ''; }, async json() { return {}; } };
      }
      if (u.includes('GetHorarioAtendimento')) return makeJsonHttpResponse(200, { result: true, open: true });
      if (u.includes('BnGrupo')) return makeJsonHttpResponse(200, { value: [] });
      return makeJsonHttpResponse(200, { ok: true });
    },
    async () =>
      worker.generateResponse({
        tenantId: TENANT_ID,
        instanceId: INSTANCE_ID,
        conversationId: CONV_ID,
        contactId: CONTACT_ID,
        jid: VANESSA_JID,
        textMessage: 'Crédito',
        botSettings: { name: 'Luna Pedido', endpoints: ['cardapio', 'pedido', 'pix', 'status'] },
        supabaseClient: mockSb,
        onIrreversibleSideEffect: () => {
          sideEffectMarked = true;
        }
      })
  );

  assert.equal(sideEffectMarked, true, 'PixSwitchSafetyNet must trigger onIrreversibleSideEffect');
  assert.equal(erpState.status, 2);
  assert.equal(erpState.formaPagto, 'Cartao Credito');
  assert.equal(erpState.socketPushed, true);
  assert.equal(mockSb.db.pix_payment_links[0].status, 'CONVERTED');
  assert.match(reply, /#14486/);
  assert.match(reply, /Cartão de Crédito/);
});

// ===========================================================================
// 4. GATE 6 COORDINATION IN `TicketAutoResolveManager`
// ===========================================================================

test('4. Gate 6 in TicketAutoResolveManager: blocks before 15m follow-up & during 30m post-follow-up grace, then marks EXPIRED + logs CRM note on full abandonment', async () => {
  clearPixPaymentLinkCache();
  resetGastrofoodFirewallStateForTests();
  resetCrmNoteDedupCacheForTests();

  const createdMs = Date.parse('2026-12-22T22:58:55.000Z');
  const createdIso = new Date(createdMs).toISOString();

  const mockSb = createDeterministicMockSupabase({
    companies: [{ id: TENANT_ID, name: 'Burguer Plus', settings: buildBurguerPlusSettings() }],
    contacts: [{ id: CONTACT_ID, tenant_id: TENANT_ID, name: 'Vanessa Silva', phone: VANESSA_PHONE, whatsapp_jid: VANESSA_JID }],
    conversations: [
      {
        id: CONV_ID,
        tenant_id: TENANT_ID,
        contact_id: CONTACT_ID,
        instance_id: INSTANCE_ID,
        status: 'bot',
        ai_paused: false,
        ai_paused_manually: false,
        last_message_at: createdIso,
        updated_at: createdIso
      }
    ]
  });

  await createPixPaymentLink({
    tenantId: TENANT_ID,
    conversationId: CONV_ID,
    orderId: ORDER_14486_ID,
    orderNumber: ORDER_14486_NUM,
    amount: 86,
    dynamicEmvPayload: SAMPLE_C6_EMV,
    companyName: 'Burguer Plus',
    companySettings: buildBurguerPlusSettings(),
    shortCode: PIX_SHORT_CODE,
    supabaseClient: mockSb
  });
  mockSb.db.pix_payment_links[0].created_at = createdIso;

  recordPendingGastrofoodPixOrder({
    tenantId: TENANT_ID,
    conversationId: CONV_ID,
    storeId: STORE_GUID,
    phone: VANESSA_PHONE,
    pagto: 'Pix Online',
    cdPedido: ORDER_14486_NUM,
    pedidoId: ORDER_14486_ID,
    status: 1,
    total: 86
  });

  const baseMessages = [
    {
      id: 'm-client-sim',
      sender_type: 'client',
      direction: 'inbound',
      timestamp: new Date(createdMs - 10_000).toISOString(),
      text_content: 'Sim'
    },
    {
      id: 'm-bot-pix',
      sender_type: 'bot',
      direction: 'outbound',
      timestamp: createdIso,
      text_content: `Seu pedido foi gerado com sucesso! 📋 Pedido Nº 14486\nhttps://chat-boot-theta.vercel.app/pix/${PIX_SHORT_CODE}`
    }
  ];

  // 4a. At +40m (> 30m inactivity_minutes) WITHOUT 15m follow-up sent yet -> MUST HOLD!
  const evalNoFollowup = evaluateAutoResolveEligibility({
    rule: 'inactivity',
    companySettings: buildBurguerPlusSettings(),
    instanceId: INSTANCE_ID,
    conversation: mockSb.db.conversations[0],
    contact: mockSb.db.contacts[0],
    recentMessages: baseMessages,
    pendingPixLinks: mockSb.db.pix_payment_links,
    tenantId: TENANT_ID,
    now: new Date(createdMs + 40 * 60 * 1000)
  });
  assert.equal(evalNoFollowup.eligible, false);
  assert.equal(evalNoFollowup.gate, 6);
  assert.equal(evalNoFollowup.reason, 'pending_pix_awaiting_15m_followup');

  // 4b. Follow-up sent at +16m; evaluate at +42m with inactivity_minutes: 15 (so Gate 4 passes: 26m >= 15m idle,
  //     while Gate 6 blocks because only 26m < 30m post-follow-up grace have elapsed!)
  const followupIso = new Date(createdMs + 16 * 60 * 1000).toISOString();
  mockSb.db.pix_payment_links[0].followup_sent_at = followupIso;
  const msgsWithFollowup = [
    ...baseMessages,
    {
      id: 'm-bot-fup',
      sender_type: 'bot',
      direction: 'outbound',
      timestamp: followupIso,
      metadata: { pix_followup_15m: true },
      text_content: buildPendingPixFollowUpMessage({
        customerFirstName: 'Vanessa',
        orderNumber: ORDER_14486_NUM,
        amountFormatted: 'R$ 86,00',
        shortUrl: `https://chat-boot-theta.vercel.app/pix/${PIX_SHORT_CODE}`
      })
    }
  ];
  mockSb.db.conversations[0].last_message_at = followupIso;

  const evalPostFupGrace = evaluateAutoResolveEligibility({
    rule: 'inactivity',
    companySettings: buildBurguerPlusSettings({
      ticket_auto_resolve: {
        enabled: true,
        inactivity_minutes: 15,
        pix_grace_minutes: 60,
        topic_completion_enabled: true
      }
    }),
    instanceId: INSTANCE_ID,
    conversation: mockSb.db.conversations[0],
    contact: mockSb.db.contacts[0],
    recentMessages: msgsWithFollowup,
    pendingPixLinks: mockSb.db.pix_payment_links,
    tenantId: TENANT_ID,
    now: new Date(createdMs + 42 * 60 * 1000)
  });
  assert.equal(evalPostFupGrace.eligible, false);
  assert.equal(evalPostFupGrace.gate, 6);
  assert.equal(evalPostFupGrace.reason, 'pending_pix_post_followup_grace_window');

  // 4b-2. At +48m (32m >= 30m post-follow-up, >= 15m idle, BUT 48m < 60m total pix_grace_minutes) -> Gate 6 STILL blocks!
  const evalTotalGrace = evaluateAutoResolveEligibility({
    rule: 'inactivity',
    companySettings: buildBurguerPlusSettings({
      ticket_auto_resolve: {
        enabled: true,
        inactivity_minutes: 15,
        pix_grace_minutes: 60,
        topic_completion_enabled: true
      }
    }),
    instanceId: INSTANCE_ID,
    conversation: mockSb.db.conversations[0],
    contact: mockSb.db.contacts[0],
    recentMessages: msgsWithFollowup,
    pendingPixLinks: mockSb.db.pix_payment_links,
    tenantId: TENANT_ID,
    now: new Date(createdMs + 48 * 60 * 1000)
  });
  assert.equal(evalTotalGrace.eligible, false);
  assert.equal(evalTotalGrace.gate, 6);
  assert.equal(evalTotalGrace.reason, 'pending_pix_link_within_grace_window');

  // 4c. At +65m (>= 60m total pix_grace_minutes AND 49m >= 30m post-follow-up + >= 30m idle) -> ELIGIBLE!
  //     (Also advance in-memory firewall timestamp to createdMs so its 60m grace check matches)
  const fwEntry = getPendingGastrofoodPixOrder({
    tenantId: TENANT_ID,
    conversationId: CONV_ID,
    storeId: STORE_GUID,
    phone: VANESSA_PHONE
  });
  if (fwEntry) fwEntry.timestamp = createdMs;

  const abandonNow = new Date(createdMs + 65 * 60 * 1000);
  const evalAbandoned = evaluateAutoResolveEligibility({
    rule: 'inactivity',
    companySettings: buildBurguerPlusSettings(),
    instanceId: INSTANCE_ID,
    conversation: mockSb.db.conversations[0],
    contact: mockSb.db.contacts[0],
    recentMessages: msgsWithFollowup,
    pendingPixLinks: mockSb.db.pix_payment_links,
    tenantId: TENANT_ID,
    now: abandonNow
  });
  assert.equal(evalAbandoned.eligible, true);
  assert.equal(evalAbandoned.abandonedPendingPixLinks.length, 1);

  const resolvedRes = await resolveConversationAutomatically({
    supabase: mockSb,
    realtime: { publishInboxEvent: async () => {} },
    conversation: mockSb.db.conversations[0],
    contact: mockSb.db.contacts[0],
    rule: 'inactivity',
    reasonLabel: '49m sem retorno',
    idleMinutes: 49,
    abandonedPendingPixLinks: evalAbandoned.abandonedPendingPixLinks,
    now: abandonNow
  });

  assert.equal(resolvedRes.resolved, true);
  assert.deepEqual(resolvedRes.expiredPixShortCodes, [PIX_SHORT_CODE]);
  assert.equal(mockSb.db.pix_payment_links[0].status, 'EXPIRED');

  // Also ensure LRU cache was updated so `findPendingPixLinksForConversation` returns empty!
  const pendingAfterExpire = await findPendingPixLinksForConversation({
    tenantId: TENANT_ID,
    conversationId: CONV_ID,
    supabaseClient: mockSb
  });
  assert.equal(pendingAfterExpire.length, 0, 'Expired link must be purged from pending links in both DB and LRU cache');

  assert.equal(mockSb.db.contact_notes.length, 1);
  assert.match(mockSb.db.contact_notes[0].content, /Pedido #14486 encerrado por inatividade com Pix não pago \(Status=1\)/);
});

// ===========================================================================
// 5. LIVE STATUS VERIFICATION & ANTI-HALLUCINATION FIREWALL ON "?" / "Vai demorar?"
// ===========================================================================

test('5. Live Status Verification & Anti-Hallucination Firewall: same-day-order-context emits ALERTA CRÍTICO and agent.js rewrites kitchen-prep hallucinations when BnPedido.Status === 1', async () => {
  clearPixPaymentLinkCache();
  resetGastrofoodFirewallStateForTests();

  const nowDate = new Date('2026-12-22T23:30:00.000Z'); // 20:30 BRT same day
  const createdIso = '2026-12-22T22:59:06.000Z'; // 19:59 BRT same day

  const messages = [
    {
      id: 'm1',
      sender_type: 'bot',
      direction: 'outbound',
      timestamp: createdIso,
      text_content:
        `Seu pedido foi gerado com sucesso! 📋 *Pedido Nº 14486*\n` +
        `💰 *Total*: R$ 86,00\n` +
        `🔗 Pague com 1 toque aqui: https://chat-boot-theta.vercel.app/pix/${PIX_SHORT_CODE}`
    }
  ];

  // 5a. `same-day-order-context.js` emits ALERTA CRÍTICO when unpaid Pix has no DataDivas PDV coupon
  const pendingSection = buildSameDayOrderContextPromptSection(messages, {
    now: nowDate,
    pendingPixLinks: [
      {
        short_code: PIX_SHORT_CODE,
        order_number: ORDER_14486_NUM,
        amount: 86,
        status: 'PENDING',
        created_at: createdIso
      }
    ]
  });

  assert.match(pendingSection, /🚨 \[ALERTA CRÍTICO — PEDIDO #14486 COM PIX PENDENTE \(STATUS=1 NO GASTROFOOD\)\]/);
  assert.match(pendingSection, /AINDA NÃO FOI PAGO NEM INTEGRADO AO PDV\/COZINHA/);

  // Once DataDivas PDV coupon arrives, it upgrades cleanly to EM_PREPARO and drops ALERTA CRÍTICO!
  const withPdvCoupon = [
    ...messages,
    {
      id: 'm2',
      sender_type: 'automation',
      direction: 'outbound',
      timestamp: '2026-12-22T23:10:00.000Z',
      text_content: '⭐ *Segue seu pedido* ⭐\nPedido: 14486\nTotal: R$ 86,00'
    }
  ];
  const upgradedOrders = extractSameDayOrdersFromMessages(withPdvCoupon, { now: nowDate });
  assert.equal(upgradedOrders[0].stage, 'EM_PREPARO');
  assert.equal(upgradedOrders[0].isPendingPix, false);

  // 5b. `agent.js` live pre-turn verification + output firewall intercepts `"sendo preparado na cozinha"` / `"finalizando o preparo"`
  const mockSb = createDeterministicMockSupabase({
    companies: [
      {
        id: TENANT_ID,
        name: 'Burguer Plus',
        global_ai_enabled: true,
        settings: buildBurguerPlusSettings({ _enableLiveGastrofoodStatusCheckInTests: true })
      }
    ],
    contacts: [
      {
        id: CONTACT_ID,
        tenant_id: TENANT_ID,
        name: 'Vanessa Silva',
        phone: VANESSA_PHONE,
        id_gastro_food: CLIENT_GUID,
        customer_profile: {
          recent_orders: [
            {
              order_number: ORDER_14486_NUM,
              order_id: ORDER_14486_ID,
              date: new Date().toISOString(),
              total: 86,
              payment_method: 'Pix',
              payment_pending_pix: true,
              items_summary: '1x Plus Mega'
            }
          ]
        }
      }
    ],
    conversations: [{ id: CONV_ID, tenant_id: TENANT_ID, contact_id: CONTACT_ID, instance_id: INSTANCE_ID, status: 'bot', ai_paused: false }],
    messages,
    pix_payment_links: [
      {
        short_code: PIX_SHORT_CODE,
        tenant_id: TENANT_ID,
        conversation_id: CONV_ID,
        order_id: ORDER_14486_ID,
        order_number: ORDER_14486_NUM,
        amount: 86,
        status: 'PENDING',
        created_at: new Date().toISOString()
      }
    ]
  });

  let capturedPromptOnStatus = '';
  const worker = new AutomationWorker();
  worker.init = () => {};
  worker.getGenAI = () => ({
    getGenerativeModel(cfg) {
      if (cfg?.generationConfig?.responseMimeType === 'application/json') {
        return {
          async generateContent() {
            return {
              response: {
                candidates: [{ content: { parts: [{ text: '{"jsOrder":{}}' }] } }],
                functionCalls: () => [],
                text: () => '{"jsOrder":{}}'
              }
            };
          }
        };
      }
      if (cfg?.systemInstruction?.parts?.[0]?.text) {
        capturedPromptOnStatus = cfg.systemInstruction.parts[0].text;
      }
      return {
        async generateContent() {
          // Simulate poisoned RAG zero-tool kitchen hallucination from forensic incident d1/d2!
          return {
            response: {
              candidates: [
                {
                  content: {
                    parts: [
                      {
                        text: 'Oi, Vanessa! Seu pedido já está confirmado e sendo preparado na cozinha! Já estão finalizando o preparo para embalar! 👨‍🍳🍔'
                      }
                    ]
                  }
                }
              ],
              functionCalls: () => [],
              text: () =>
                'Oi, Vanessa! Seu pedido já está confirmado e sendo preparado na cozinha! Já estão finalizando o preparo para embalar! 👨‍🍳🍔'
            }
          };
        }
      };
    }
  });

  for (const customerProbe of ['?', 'Vai demorar?']) {
    const safeReply = await withMockedGlobalFetch(
      async (url) => {
        const u = String(url);
        if (u.includes(`/BnPedido(${ORDER_14486_ID})`) && !u.includes('ListaPedidoPagamento')) {
          return makeJsonHttpResponse(200, {
            IdPedido: ORDER_14486_ID,
            CdPedido: 14486,
            Status: 1,
            SubTotal: 78,
            TxServico: 8
          });
        }
        if (u.includes('/ListaPedidoPagamento')) {
          return makeJsonHttpResponse(200, {
            value: [{ IdPedidoPagamento: PAYMENT_ROW_ID, FormaPagto: 'Pix Online', Valor: 86, Recebido: 86 }]
          });
        }
        if (u.includes('GetHorarioAtendimento')) return makeJsonHttpResponse(200, { result: true, open: true });
        if (u.includes('BnGrupo')) return makeJsonHttpResponse(200, { value: [] });
        return makeJsonHttpResponse(200, { value: [] });
      },
      async () =>
        worker.generateResponse({
          tenantId: TENANT_ID,
          instanceId: INSTANCE_ID,
          conversationId: CONV_ID,
          contactId: CONTACT_ID,
          jid: VANESSA_JID,
          textMessage: customerProbe,
          botSettings: { name: 'Luna Pedido', endpoints: ['cardapio', 'pedido', 'pix', 'status'] },
          supabaseClient: mockSb
        })
    );

    assert.match(capturedPromptOnStatus, /VERIFICAÇÃO AO VIVO GASTROFOOD — STATUS=1 PIX NÃO PAGO/);
    assert.doesNotMatch(safeReply, /sendo preparado/i, `Hallucination must be rewritten on "${customerProbe}"`);
    assert.doesNotMatch(safeReply, /finalizando o preparo/i, `Hallucination must be rewritten on "${customerProbe}"`);
    assert.match(safeReply, /#14486/);
    assert.match(safeReply, /aguardando a confirmação do pagamento Pix/i);
    assert.match(safeReply, /Cartão de Crédito.*Cartão de Débito.*Dinheiro/i);
  }
});

// ===========================================================================
// 6. CRM NOTE DEDUPLICATION, TRI-STATE PRINTER STATUS & AUTORAGTRAINER ANTI-POISONING
// ===========================================================================

test('6. CRM Note Deduplication on "Disculpa..." + "Meu Deus" burst (1 note instead of 4), Tri-State 30m printer throttle status, and AutoRagTrainer anti-poisoning', async () => {
  clearPixPaymentLinkCache();
  resetGastrofoodFirewallStateForTests();
  resetCrmNoteDedupCacheForTests();
  AutomationWorker.avisoImpressaoSentTracker?.clear();

  const mockSb = createDeterministicMockSupabase({
    companies: [{ id: TENANT_ID, name: 'Burguer Plus', global_ai_enabled: true, settings: buildBurguerPlusSettings() }],
    contacts: [
      {
        id: CONTACT_ID,
        tenant_id: TENANT_ID,
        name: 'Vanessa Silva',
        phone: VANESSA_PHONE,
        whatsapp_jid: VANESSA_JID,
        bot_status: 'active'
      }
    ],
    conversations: [
      {
        id: CONV_ID,
        tenant_id: TENANT_ID,
        contact_id: CONTACT_ID,
        instance_id: INSTANCE_ID,
        status: 'bot',
        ai_paused: false,
        ai_paused_manually: false
      }
    ]
  });

  const sentToWhatsApp = [];
  const mockSock = {
    user: { id: '5511943216659:1@s.whatsapp.net' },
    ws: { isOpen: true, readyState: 1 },
    async sendPresenceUpdate() {},
    async sendMessage(jid, content) {
      sentToWhatsApp.push({ jid, text: content?.text || '' });
      return { key: { id: `WA_OUT_${sentToWhatsApp.length}`, fromMe: true, remoteJid: jid } };
    }
  };

  const worker = new AutomationWorker();
  worker.init = () => {};
  if (!worker.pendingJobs) worker.pendingJobs = new Map();
  worker.getConversationHistory = async () => [];

  const convKey = CONV_ID;
  let geminiInvocationCount = 0;
  let llmLoopTurn = 0;

  const job = {
    textMessages: ['Disculpa mais eu acho q vocês esqueceram de fazer a entrega,já tem mais de uma hora'],
    inboundItems: [{ messageType: 'text', text: 'Disculpa mais eu acho q vocês esqueceram de fazer a entrega,já tem mais de uma hora' }],
    params: {
      tenantId: TENANT_ID,
      instanceId: INSTANCE_ID,
      conversationId: CONV_ID,
      contactId: CONTACT_ID,
      jid: VANESSA_JID,
      botSettings: { name: 'Luna Pedido', endpoints: ['cardapio', 'pedido', 'pix', 'status'] },
      botDelay: 0.01,
      sock: mockSock,
      supabaseClient: mockSb
    },
    generationTimeout: null,
    sendTimeout: null,
    typingTimeout: null,
    generating: false,
    composing: false,
    dispatched: false,
    obsolete: false,
    cancelled: false,
    responseText: null,
    lastGeneratedUserText: null
  };

  worker.pendingJobs.set(convKey, job);

  worker.getGenAI = () => ({
    getGenerativeModel(cfg) {
      if (cfg?.generationConfig?.responseMimeType === 'application/json') {
        return {
          async generateContent() {
            return {
              response: {
                candidates: [{ content: { parts: [{ text: '{"jsOrder":{}}' }] } }],
                functionCalls: () => [],
                text: () => '{"jsOrder":{}}'
              }
            };
          }
        };
      }
      return {
        async generateContent() {
          geminiInvocationCount++;
          llmLoopTurn++;

          if (llmLoopTurn === 1) {
            // Fast-forward typing simulation sleep in unit test while keeping shouldAbortFn check intact
            worker.turnCoordinator.interruptibleSleep = async (_k, _ms, shouldAbortFn) => ({
              superseded: Boolean(shouldAbortFn?.()),
              reason: null
            });
            // Simulate "Meu Deus" arriving 4s later WHILE Run 1 is in flight (bumping inboundSeq)!
            worker.turnCoordinator.bumpInboundSeq(convKey);
            job.textMessages.push('Meu Deus');
            job.inboundItems.push({ messageType: 'text', text: 'Meu Deus' });
            job.obsolete = true;

            // Exact forensic 22:13 BRT batch: Gemini calls Escalar_humano AND Registrar_anotacao_crm_interna in parallel!
            const parallelCalls = [
              {
                name: 'Escalar_humano',
                args: {
                  motivo: 'Atraso crítico superior a 1 hora no Pedido #14486',
                  dificuldade_detalhada: 'Cliente relatou espera de mais de 1 hora pela entrega'
                }
              },
              {
                name: 'Registrar_anotacao_crm_interna',
                args: {
                  titulo: 'Atraso Crítico na Entrega - Pedido 14486 (> 1 hora)',
                  dificuldade_encontrada: 'Cliente informou que o pedido ainda não chegou após 1h'
                }
              }
            ];
            return {
              response: {
                candidates: [
                  {
                    content: {
                      parts: parallelCalls.map((c) => ({ functionCall: c }))
                    }
                  }
                ],
                functionCalls: () => parallelCalls,
                text: () => ''
              }
            };
          }

          // Then LLM returns handoff text matching `isHandoffResponse`!
          return {
            response: {
              candidates: [
                {
                  content: {
                    parts: [{ text: 'Sinto muito pela espera, Vanessa! Vou chamar uma pessoa responsável da nossa equipe para te atender agora mesmo.' }]
                  }
                }
              ],
              functionCalls: () => [],
              text: () => 'Sinto muito pela espera, Vanessa! Vou chamar uma pessoa responsável da nossa equipe para te atender agora mesmo.'
            }
          };
        }
      };
    }
  });

  await withMockedGlobalFetch(
    async (url) => {
      const u = String(url);
      if (u.includes('EnviarMensagemAtendente')) {
        return makeJsonHttpResponse(200, { ok: true });
      }
      if (u.includes('GetHorarioAtendimento')) return makeJsonHttpResponse(200, { result: true, open: true });
      if (u.includes('BnGrupo')) return makeJsonHttpResponse(200, { value: [] });
      return makeJsonHttpResponse(200, { value: [] });
    },
    async () => {
      await worker.triggerGeneration(convKey, job);
    }
  );

  // 6a. Exact assertion: 1 consolidated CRM note (NOT 4!), Run 1 delivered without re-running Run 2, and AI paused!
  assert.equal(
    geminiInvocationCount,
    2,
    'Run 1 (tool call + final text = 2 model calls) must complete once without discarding & re-running Run 2 on "Meu Deus"'
  );
  assert.equal(sentToWhatsApp.length, 1);
  assert.equal(mockSb.db.conversations[0].ai_paused, true);
  assert.equal(
    mockSb.db.contact_notes.length,
    1,
    `Expected strictly 1 consolidated CRM note on burst, got ${mockSb.db.contact_notes.length}`
  );
  assert.equal(mockSb.db.contact_notes[0].media_metadata?.printer_alert_status, 'dispatched');
  assert.match(mockSb.db.contact_notes[0].content, /🖨️ Aviso impresso no caixa\/cozinha automaticamente\./);

  // 6b. Throttled 2nd printer check within 30m returns `'throttled_already_sent'` -> formats "proteção anti-duplicidade 30m", NEVER "não configurado"!
  const secondPrinterCheck = await worker.triggerAvisoImpressaoDetalhado({
    tenantId: TENANT_ID,
    conversationId: CONV_ID,
    contactInfo: mockSb.db.contacts[0],
    jid: VANESSA_JID,
    companySettings: buildBurguerPlusSettings(),
    motivo: 'segunda tentativa dentro de 30m',
    textMessage: 'Meu Deus'
  });

  assert.equal(secondPrinterCheck.dispatched, false);
  assert.equal(secondPrinterCheck.printerAlertStatus, 'throttled_already_sent');

  const throttledNoteText = formatAiCrmDiagnosticNote({
    title: 'Teste de nota com impressora em janela anti-loop',
    difficulty: 'Segundo disparo na mesma conversa em menos de 30m',
    printerAlertDispatched: secondPrinterCheck.dispatched,
    printerAlertStatus: secondPrinterCheck.printerAlertStatus
  });
  assert.match(throttledNoteText, /proteção anti-duplicidade 30m/);
  assert.doesNotMatch(throttledNoteText, /não configurado/i);

  // Unconfigured store still accurately reports "não configurado ou indisponível"
  const unconfiguredCheck = await worker.triggerAvisoImpressaoDetalhado({
    tenantId: TENANT_ID,
    conversationId: 'conv-unconfigured',
    contactInfo: mockSb.db.contacts[0],
    jid: VANESSA_JID,
    companySettings: { aviso_impressao_estabelecimento: '', aviso_impressao_impressora: '' },
    motivo: 'teste',
    textMessage: 'Oi'
  });
  assert.equal(unconfiguredCheck.printerAlertStatus, 'unavailable');
  const unconfiguredNoteText = formatAiCrmDiagnosticNote({
    title: 'Sem impressora',
    printerAlertStatus: unconfiguredCheck.printerAlertStatus
  });
  assert.match(unconfiguredNoteText, /não configurado ou indisponível/);

  // 6c. `AutoRagTrainer` anti-poisoning guards reject delay complaints, terminal handoffs, and unverified payment-switch conversations
  const delayConvElig = evaluateConversationRagTrainingEligibility([
    { sender_type: 'client', text_content: 'Disculpa mais eu acho q vocês esqueceram de fazer a entrega,já tem mais de uma hora' },
    { sender_type: 'client', text_content: 'Meu Deus' },
    { sender_type: 'human', text_content: 'Olá Vanessa, mil desculpas, já estamos resolvendo!' }
  ]);
  assert.equal(delayConvElig.eligible, false);
  assert.equal(delayConvElig.reason, 'customer_delay_complaint');

  const terminalHandoffElig = evaluateConversationRagTrainingEligibility(
    [
      { sender_type: 'client', text_content: 'Preciso falar com o gerente sobre uma dúvida' },
      { sender_type: 'bot', direction: 'outbound', text_content: 'Vou chamar uma pessoa responsável para te atender agora.', metadata: { tools_used: ['Escalar_humano'] } }
    ],
    [{ created_at: '2026-12-23T01:13:16Z', media_metadata: { category: 'human_handoff' } }]
  );
  assert.equal(terminalHandoffElig.eligible, false);
  assert.equal(terminalHandoffElig.reason, 'ended_with_human_handoff');

  const poisonedSwitchElig = evaluateConversationRagTrainingEligibility([
    { sender_type: 'bot', direction: 'outbound', text_content: 'Pague aqui: https://chat-boot-theta.vercel.app/pix/PiUH3V3PQT', metadata: { tools_used: ['Iniciar_transacao_pix'] } },
    { sender_type: 'client', text_content: 'Vai ser cartão' },
    { sender_type: 'bot', direction: 'outbound', text_content: 'Já atualizei aqui para o entregador levar a maquininha! Será Crédito ou Débito?', metadata: { tools_used: ['Registrar_anotacao_crm_interna'] } },
    { sender_type: 'human', text_content: 'Tudo certo por aqui!' }
  ]);
  assert.equal(poisonedSwitchElig.eligible, false);
  assert.equal(poisonedSwitchElig.reason, 'unverified_payment_switch_without_tool');

  const verifiedSwitchElig = evaluateConversationRagTrainingEligibility([
    { sender_type: 'bot', direction: 'outbound', text_content: 'Pague aqui: https://chat-boot-theta.vercel.app/pix/PiUH3V3PQT', metadata: { tools_used: ['Iniciar_transacao_pix'] } },
    { sender_type: 'client', text_content: 'Muda pra cartão de crédito' },
    {
      sender_type: 'bot',
      direction: 'outbound',
      text_content: 'Já atualizei o Pedido #14486 no sistema para Cartão de Crédito e liberei para a cozinha!',
      metadata: { tools_used: ['Alterar_pagamento_pedido_pendente'] }
    },
    { sender_type: 'human', text_content: 'Boa noite! Seu pedido já saiu com a maquininha!' }
  ]);
  assert.equal(verifiedSwitchElig.eligible, true);

  assert.equal(
    isUnsafeAutoLearnedRagFact('Quando o cliente pedir para trocar o Pix por cartão na entrega, basta confirmar no chat que o entregador levará a maquininha.'),
    true
  );
  assert.equal(
    isUnsafeAutoLearnedRagFact('Se o cliente perguntar se vai demorar, diga sempre que o pedido está sendo preparado na cozinha a todo vapor.'),
    true
  );
  assert.equal(
    isUnsafeAutoLearnedRagFact('O horário de funcionamento da hamburgueria de terça a domingo é das 18h00 às 22h45.'),
    false
  );
});
