/**
 * Permanent End-to-End Automated Verification Suite — Casos Forenses Vanessa (D-1+D0) & Bruno Lins (3m+3m + Banana Frita)
 * (`server/tests/d1-continuity-and-3m-autolaunch.test.mjs`)
 *
 * Proves all 3 cross-module architectural pillars end-to-end with deterministic in-memory Supabase,
 * deterministic Gemini mocks, and deterministic GastroFood HTTP mocks (ZERO external ERP or live DB mutations):
 *
 *  1. Vanessa `D-1 + D0` Continuity & Post-Apology Routing Across `Resolvido por` Markers:
 *     - Replays Vanessa's exact 22/12 (`#14486` unpaid Pix + 4 escalation notes + `22:14`/`22:33` unanswered messages)
 *       + 23/12 `07:20:51` `✅ Resolvido por Marcela` + `08:38` Ronaldo Clemente apology + `08:56` Vanessa reply
 *       + `09:09` Marcela apology + `09:09:15` `✅ Resolvido por Marcela`.
 *     - Verifies `selectActiveSessionMessages`, `[ATENDENTE HUMANO DA LOJA]:` LLM history prefixing,
 *       `fetchAndBuildConversationContinuityContext` (`<1ms` incremental cache hit), `contact-profile-memory`
 *       preservation of `continuity_state`, Anti-`Luna Recepção` deterministic routing (`isFirstMessage === false`
 *       even `>6h` after `Resolvido` at `16:00` BRT for `"Ok, imagina"`, `"Ok, obrigado"`, and `"Olha, foi decepcionante"`),
 *       and `fetchSameDayOrderContextForConversation` `[CONTEXTO HISTÓRICO DE ONTEM (D-1) — NÃO É PEDIDO EM PREPARO HOJE]`.
 *
 *  2. Bruno `3m + 3m` Pending Order Summary Confirmation & Auto-Launch (`OrderConfirmationFollowUpManager`):
 *     - Replays Bruno's exact `11:34` summary (`2x Costela Prime 12h`, `1x Coca-Cola 2L`, `CEP: 06766-130`,
 *       `Taxa de Entrega: R$ 8,00`, `Valor Total: R$ 101,00`, `Cartão de Crédito na entrega`) -> `ready: true, paymentKind: 'credit_card'`.
 *     - Rejects incomplete summaries (open doneness/sauce question, ambiguous `"Cartão"`, assumed `"Pix (ou me avise...)"`,
 *       missing street number, closed store, or already-launched order).
 *     - `<3m`: zero nudge + `TicketAutoResolveManager` Gate 6 holds ticket open; `+3m`: sends `reminder_3m`;
 *       inbound reply at `+4m` cancels candidate immediately (zero auto-launch at `+6m`).
 *     - Full silence at `+6m`:
 *       • Offline (Card/Cash) success: runs silent `generateResponse` (`Enviar_pedido_gastrofood`), verifies `#14491`,
 *         sends `"Como você já havia confirmado todos os detalhes..."` with `#14491` (strictly one-shot, never repeats!).
 *       • Pix success: sends honest `#orderNumber` + `/pix/:shortCode` link without claiming kitchen prep before payment.
 *       • Paused item mid-flight (`Banana Frita` `bloqueado_item_indisponivel`): NEVER claims order was launched —
 *         sends item-substitution prompt on WhatsApp + internal CRM note, AND when Bruno replies `"Sim, manda mais 1 vinagrete"`,
 *         `Registrar_anotacao_crm_interna` blocks fake note-only handling (`bloqueado_lancar_pedido_substituido: true`)
 *         forcing real `Enviar_pedido_gastrofood`!
 *
 *  3. Real-Time Complement Availability (`ValidateProductsByDisponibility`) & CRM Copilot Honest Launch Gate:
 *     - `filterAvailableGastrofoodProductIds` posts root JSON array `["{UUID}", ...]` to `ValidateProductsByDisponibility`
 *       and strips paused `Banana Frita` from `Consultar_adicionais_produto` while keeping available sides & self-healing `cardapio_opcoes`.
 *     - `crm-copilot.js` on `"Ia lance este pedido do cliente"`: when `orderOutcome.ok === false` (`Banana Frita` paused),
 *       discards pre-baked optimistic `"seu pedido já foi lançado!"` draft, reports the block accurately to the operator,
 *       and sends an honest substitution question to the customer instead of a fake confirmation!
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  fetchAndBuildConversationContinuityContext,
  buildConversationContinuityFromRecords,
  classifyPostContinuityInboundIntent,
  resetContinuityDigestCacheForTests
} from '../src/automation-worker/conversation-continuity-engine.js';

import {
  selectActiveSessionMessages,
  selectTodayCartBoundaryMessages,
  fetchSameDayOrderContextForConversation,
  extractSameDayOrdersFromMessages
} from '../src/automation-worker/same-day-order-context.js';

import {
  buildBotRoutingPrompt
} from '../src/automation-worker/domain-capabilities.js';

import {
  buildCustomerProfileFromSources,
  syncAndPersistContactProfile,
  recordOrderInCustomerProfile,
  updateOrderPaymentInCustomerProfile
} from '../src/automation-worker/contact-profile-memory.js';

import {
  OrderConfirmationFollowUpManager,
  orderConfirmationFollowUpManager,
  detectLaunchReadyOrderSummary
} from '../src/automation-worker/order-confirmation-followup-manager.js';

import {
  ALLOWED_CONVERSATION_COLUMNS,
  evaluateAutoResolveEligibility
} from '../src/automation-worker/ticket-auto-resolve-manager.js';

import {
  filterAvailableGastrofoodProductIds,
  recordVerifiedGastrofoodCustomer,
  recordVerifiedDeliveryQuote,
  resetGastrofoodFirewallStateForTests
} from '../src/automation-worker/gastrofood-order-firewall.js';

import {
  normalizeCopilotPlan,
  executeCrmCopilotInteraction
} from '../src/api-gateway/crm-copilot.js';

import {
  clearPixPaymentLinkCache
} from '../src/pix/pix-link-service.js';

import {
  resetCrmNoteDedupCacheForTests
} from '../src/automation-worker/crm-internal-note-helper.js';

import { AutomationWorker } from '../src/automation-worker/agent.js';

// ---------------------------------------------------------------------------
// Isolated Forensic Ground-Truth Constants (Mock Tenant Scope)
// ---------------------------------------------------------------------------
const STORE_GUID = '00000000-0000-4000-8000-000000005701';
const INSTANCE_ID = '00000000-0000-4000-8000-000000009999';
const NUVEM_BASE = 'https://service.xpointsolucoes.com.br:8443/v6/server/nuvem';

// Vanessa (D-1 = 2026-12-22, D0 = 2026-12-23 — strictly isolated synthetic IDs/phones)
const VANESSA_TENANT_ID = '00000000-0000-4000-8000-00000000d101';
const VANESSA_CONV_ID = '00000000-0000-4000-8000-00000000c101';
const VANESSA_CONTACT_ID = '00000000-0000-4000-8000-00000000f101';
const VANESSA_PHONE = '5511900001111';
const VANESSA_JID = '5511900001111@s.whatsapp.net';
const ORDER_14486_ID = '8464ACBC-CBAC-490F-A600-D6F6D96226C5';

// Bruno Lins (D0 = 2026-12-23 11:34 BRT — strictly isolated synthetic IDs/phones)
const BRUNO_TENANT_ID = '00000000-0000-4000-8000-00000000b202';
const BRUNO_CONV_ID = '00000000-0000-4000-8000-00000000c202';
const BRUNO_CONTACT_ID = '00000000-0000-4000-8000-00000000f202';
const BRUNO_CLIENT_GUID = 'A1B2C3D4-1111-4222-8333-444455556666';
const BRUNO_ADDRESS_GUID = 'B2C3D4E5-2222-4333-8444-555566667777';
const BRUNO_PHONE = '5511900002222';
const BRUNO_JID = '5511900002222@s.whatsapp.net';

// Real GastroFood Catalog UUIDs from Burguer Plus forensic trace
const COSTELA_PRIME_ID = 'C808BECE-0FC9-42F6-8E16-896C0F9197AA';
const COCA_2L_ID = 'E1122334-5566-4778-8899-AABBCCDDEE01';
const STEP_ACOMP_ID = 'F1000000-1111-4222-8333-000000000001';
const STEP_TALHER_ID = 'F2000000-1111-4222-8333-000000000002';
const BANANA_FRITA_UUID = 'D8396CB4-5E38-40D9-BD85-5CA6AA2B6FBD';
const VINAGRETE_UUID = 'A1010101-1111-4222-8333-111111111101';
const BATATA_PALHA_UUID = 'A1010101-1111-4222-8333-111111111102';
const FRITAS_UUID = 'A1010101-1111-4222-8333-111111111103';
const MACARRAO_UUID = 'A1010101-1111-4222-8333-111111111104';
const SEM_TALHER_UUID = 'A2020202-1111-4222-8333-222222222201';

const BRUNO_EXACT_1134_SUMMARY = `Perfeito, Bruno!

Anotei aqui que o pagamento será no **Cartão de Crédito na entrega**. 💳🛵

Confira o resumo completo do seu pedido:

---

📋 **RESUMO DO SEU PEDIDO**

👤 **Cliente:** Bruno  
📍 **Entrega:** Rua Doutor Manoel Octaviano Diniz Junqueira Filho, 75 - Parque Pinheiros, Taboão da Serra/SP (CEP: 06766-130)  
💳 **Forma de Pagamento:** Cartão de Crédito na entrega  

🍽️ **Itens:**
• **2x Refeições Costela Prime 12h** — R$ 78,00 (De R$ 59,00 por R$ 39,00 cada)  
  - *Acompanhamentos:* 1 Banana Frita, 1 Vinagrete, 1 Batata Palha, 1 Fritas e 2 Macarrão alho e óleo (todos inclusos na cota grátis)  
  - *Talheres descartáveis:* Não  
• **1x Refrigerante Coca-Cola 2L** — R$ 15,00  

💵 **Subtotal:** R$ 93,00  
🛵 **Taxa de Entrega:** R$ 8,00  
💰 **Valor Total:** R$ 101,00  

---

Ficou tudo certinho no resumo acima?

Posso confirmar o envio do seu pedido para a cozinha? 😊`;

const SAMPLE_C6_PIX_EMV =
  '00020101021226990014br.gov.bcb.pix2577qrcode.c6pix.com/qrs1/v2/01dZ4H2oOFm2qWXbSkoZV4rOHNeHS3A80pfTdNBQ7xnEjaTDNaLL520400005303986540586.005802BR5925LOCASERV MARKETING E SERV6015Taboao da Serra62070503***630403CB';

function buildStoreSettings(overrides = {}) {
  return {
    gfood_store_id: STORE_GUID,
    link_cardapio: 'https://www.burguerplus.com.br',
    cardapio_json_url: `${NUVEM_BASE}/CardapioDigitalService/GetCardapioCompleto`,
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

function buildBurguerPlusBots(instanceId = INSTANCE_ID) {
  return [
    {
      id: 'ce77a2b9-0000-4000-8000-000000000001',
      name: 'Luna Recepção',
      role: 'recepcao',
      status: 'active',
      autoReply: true,
      channels: [instanceId],
      endpoints: [],
      enabled_endpoints: [],
      description: 'Saudação inicial de boas-vindas e envio do link do cardápio digital.',
      systemPrompt: 'Dê boas-vindas calorosas e envie o link do cardápio https://www.burguerplus.com.br.'
    },
    {
      id: 'f29e8cef-0000-4000-8000-000000000002',
      name: 'Luna Menu',
      role: 'menu',
      status: 'active',
      autoReply: true,
      channels: [instanceId],
      endpoints: ['cardapio'],
      enabled_endpoints: ['cardapio'],
      description: 'Especialista em dúvidas sobre opções, sabores, ingredientes e preços do cardápio.'
    },
    {
      id: 'd233db28-0000-4000-8000-000000000003',
      name: 'Luna Pedido',
      role: 'pedido',
      status: 'active',
      autoReply: true,
      channels: [instanceId],
      endpoints: ['cardapio', 'pedido', 'pix', 'cliente', 'frete', 'cep'],
      enabled_endpoints: ['cardapio', 'pedido', 'pix', 'cliente', 'frete', 'cep'],
      description: 'Especialista principal de atendimento contextual, montagem, fechamento e suporte de pedidos.'
    }
  ];
}

function seedBrunoCatalogTables() {
  return {
    cardapio_grupos: [
      { id: 'GRP-REFEICOES', tenant_id: BRUNO_TENANT_ID, name: 'Refeições', ativo: true, ordem: 1 },
      { id: 'GRP-BEBIDAS', tenant_id: BRUNO_TENANT_ID, name: 'Bebidas', ativo: true, ordem: 2 }
    ],
    cardapio_produtos: [
      {
        id: COSTELA_PRIME_ID,
        tenant_id: BRUNO_TENANT_ID,
        grupo_id: 'GRP-REFEICOES',
        codigo: '205',
        codigo_pdv: '205',
        name: 'Refeição Costela Prime 12h',
        description: 'Costela bovina assada lentamente por 12 horas.',
        price: 39,
        preco_original: 39,
        ativo: true,
        tem_passos: true
      },
      {
        id: COCA_2L_ID,
        tenant_id: BRUNO_TENANT_ID,
        grupo_id: 'GRP-BEBIDAS',
        codigo: '501',
        codigo_pdv: '501',
        name: 'Refrigerante Coca-Cola 2L',
        description: 'Garrafa 2 Litros gelada.',
        price: 15,
        preco_original: 15,
        ativo: true,
        tem_passos: false
      }
    ],
    cardapio_passos: [
      {
        id: STEP_ACOMP_ID,
        tenant_id: BRUNO_TENANT_ID,
        produto_id: COSTELA_PRIME_ID,
        pergunta: 'Escolha seus acompanhamentos',
        qtd_min: 1,
        qtd_max: 3,
        qtd_free: 3,
        numero_passo: 1,
        tipo_calc_custom: 0,
        obrigatorio: true,
        ativo: true,
        ordem: 1
      },
      {
        id: STEP_TALHER_ID,
        tenant_id: BRUNO_TENANT_ID,
        produto_id: COSTELA_PRIME_ID,
        pergunta: 'Precisa de talheres descartáveis?',
        qtd_min: 1,
        qtd_max: 1,
        qtd_free: 1,
        numero_passo: 2,
        tipo_calc_custom: 0,
        obrigatorio: true,
        ativo: true,
        ordem: 2
      }
    ],
    cardapio_opcoes: [
      {
        id: `${STEP_ACOMP_ID}_1104`,
        tenant_id: BRUNO_TENANT_ID,
        passo_id: STEP_ACOMP_ID,
        produto_opcao_id: BANANA_FRITA_UUID,
        codigo: '1104',
        codigo_pdv: '1104',
        descricao: 'Banana Frita',
        preco: 0,
        ordem: 1,
        ativo: true // Stale DB row before live ValidateProductsByDisponibility check!
      },
      {
        id: `${STEP_ACOMP_ID}_1105`,
        tenant_id: BRUNO_TENANT_ID,
        passo_id: STEP_ACOMP_ID,
        produto_opcao_id: VINAGRETE_UUID,
        codigo: '1105',
        codigo_pdv: '1105',
        descricao: 'Vinagrete',
        preco: 0,
        ordem: 2,
        ativo: true
      },
      {
        id: `${STEP_ACOMP_ID}_1106`,
        tenant_id: BRUNO_TENANT_ID,
        passo_id: STEP_ACOMP_ID,
        produto_opcao_id: BATATA_PALHA_UUID,
        codigo: '1106',
        codigo_pdv: '1106',
        descricao: 'Batata Palha',
        preco: 0,
        ordem: 3,
        ativo: true
      },
      {
        id: `${STEP_ACOMP_ID}_1107`,
        tenant_id: BRUNO_TENANT_ID,
        passo_id: STEP_ACOMP_ID,
        produto_opcao_id: FRITAS_UUID,
        codigo: '1107',
        codigo_pdv: '1107',
        descricao: 'Fritas',
        preco: 0,
        ordem: 4,
        ativo: true
      },
      {
        id: `${STEP_ACOMP_ID}_1108`,
        tenant_id: BRUNO_TENANT_ID,
        passo_id: STEP_ACOMP_ID,
        produto_opcao_id: MACARRAO_UUID,
        codigo: '1108',
        codigo_pdv: '1108',
        descricao: 'Macarrão alho e óleo',
        preco: 0,
        ordem: 5,
        ativo: true
      },
      {
        id: `${STEP_TALHER_ID}_1201`,
        tenant_id: BRUNO_TENANT_ID,
        passo_id: STEP_TALHER_ID,
        produto_opcao_id: SEM_TALHER_UUID,
        codigo: '1201',
        codigo_pdv: '1201',
        descricao: 'Não',
        preco: 0,
        ordem: 1,
        ativo: true
      }
    ]
  };
}

function buildBrunoEnviarPedidoToolArgs({
  includeBananaFrita = false,
  formaPagamento = 'Cartão de Crédito'
} = {}) {
  const pagtoNormalized = /^pix$/i.test(formaPagamento) ? 'Pix Online' : formaPagamento;
  const itemsCuston = includeBananaFrita
    ? [
        {
          id: BANANA_FRITA_UUID,
          idBag: '30000000-0000-4000-8000-000000001104',
          code: '1104',
          codePdv: '1104',
          name: 'Banana Frita',
          amount: 1,
          price: 0,
          numberPasso: 1,
          typeCalc: 0,
          fkPasso: STEP_ACOMP_ID
        },
        {
          id: VINAGRETE_UUID,
          idBag: '30000000-0000-4000-8000-000000001105',
          code: '1105',
          codePdv: '1105',
          name: 'Vinagrete',
          amount: 1,
          price: 0,
          numberPasso: 1,
          typeCalc: 0,
          fkPasso: STEP_ACOMP_ID
        },
        {
          id: FRITAS_UUID,
          idBag: '30000000-0000-4000-8000-000000001107',
          code: '1107',
          codePdv: '1107',
          name: 'Fritas',
          amount: 1,
          price: 0,
          numberPasso: 1,
          typeCalc: 0,
          fkPasso: STEP_ACOMP_ID
        },
        {
          id: SEM_TALHER_UUID,
          idBag: '30000000-0000-4000-8000-000000001201',
          code: '1201',
          codePdv: '1201',
          name: 'Não',
          amount: 1,
          price: 0,
          numberPasso: 2,
          typeCalc: 0,
          fkPasso: STEP_TALHER_ID
        }
      ]
    : [
        {
          id: VINAGRETE_UUID,
          idBag: '30000000-0000-4000-8000-000000001105',
          code: '1105',
          codePdv: '1105',
          name: 'Vinagrete',
          amount: 2,
          price: 0,
          numberPasso: 1,
          typeCalc: 0,
          fkPasso: STEP_ACOMP_ID
        },
        {
          id: FRITAS_UUID,
          idBag: '30000000-0000-4000-8000-000000001107',
          code: '1107',
          codePdv: '1107',
          name: 'Fritas',
          amount: 1,
          price: 0,
          numberPasso: 1,
          typeCalc: 0,
          fkPasso: STEP_ACOMP_ID
        },
        {
          id: SEM_TALHER_UUID,
          idBag: '30000000-0000-4000-8000-000000001201',
          code: '1201',
          codePdv: '1201',
          name: 'Não',
          amount: 1,
          price: 0,
          numberPasso: 2,
          typeCalc: 0,
          fkPasso: STEP_TALHER_ID
        }
      ];

  return {
    payload_pedido: JSON.stringify({
      jsOrder: {
        idBag: '10000000-0000-4000-8000-000000014491',
        fkStore: STORE_GUID,
        fkCustomer: BRUNO_CLIENT_GUID,
        origin: 13,
        module: 1,
        subTotal: 93,
        txDelivery: 8,
        discount: 0,
        pagto: pagtoNormalized,
        received: 101,
        cpf: '',
        estimatedDeliveryInMinutes: '40 mins',
        custumer: {
          IdUsuario: BRUNO_CLIENT_GUID,
          Codigo: '8812',
          NomeRazao: 'Bruno Lins',
          Fantasia: '',
          CpfCnpj: '',
          Ddi: '55',
          Telefone: '11900002222'
        },
        address: {
          IdEndereco: BRUNO_ADDRESS_GUID,
          Cep: '06766130',
          Logradouro: 'Rua Doutor Manoel Octaviano Diniz Junqueira Filho',
          Numero: '75',
          Bairro: 'Parque Pinheiros',
          Cidade: 'Taboão da Serra',
          Uf: 'SP',
          Complemento: '',
          Referencia: '',
          Bloco: '',
          Ap: '',
          Distancia: '4,82',
          Tempo: '40 mins',
          Latitude: '-23.6211',
          Longitude: '-46.7745'
        },
        items: [
          {
            id: COSTELA_PRIME_ID,
            idBag: '20000000-0000-4000-8000-000000000205',
            code: '205',
            codePdv: '205',
            name: 'Refeição Costela Prime 12h',
            amount: 2,
            unitary: 'UN',
            price: 39,
            complement: '',
            generatesPoints: false,
            imgProd: '',
            itemsCuston
          },
          {
            id: COCA_2L_ID,
            idBag: '20000000-0000-4000-8000-000000000501',
            code: '501',
            codePdv: '501',
            name: 'Refrigerante Coca-Cola 2L',
            amount: 1,
            unitary: 'UN',
            price: 15,
            complement: '',
            generatesPoints: false,
            imgProd: '',
            itemsCuston: []
          }
        ]
      }
    })
  };
}

function seedBrunoVerifiedFirewallSession({ tenantId = BRUNO_TENANT_ID, conversationId = BRUNO_CONV_ID } = {}) {
  const normalizedAddr = {
    IdEndereco: BRUNO_ADDRESS_GUID,
    Cep: '06766130',
    Logradouro: 'Rua Doutor Manoel Octaviano Diniz Junqueira Filho',
    Numero: '75',
    Bairro: 'Parque Pinheiros',
    Cidade: 'Taboão da Serra',
    Uf: 'SP',
    Distancia: '4,82',
    Tempo: '40 mins',
    Latitude: '-23.6211',
    Longitude: '-46.7745'
  };

  recordVerifiedGastrofoodCustomer({
    tenantId,
    conversationId,
    customer: {
      IdUsuario: BRUNO_CLIENT_GUID,
      Codigo: '8812',
      NomeRazao: 'Bruno Lins',
      Telefone: '11900002222',
      ListaEndereco: [normalizedAddr]
    }
  });

  recordVerifiedDeliveryQuote({
    tenantId,
    conversationId,
    quote: {
      ok: true,
      dentroDoRaio: true,
      withinRadius: true,
      taxaEntrega: 8,
      fee: 8,
      distanciaKm: 4.82,
      distanciaFormatada: '4,82',
      tempoEstimado: '40 mins',
      enderecoNormalizado: normalizedAddr
    }
  });
}

function createDeterministicMockSupabase(initial = {}) {
  const db = {
    companies: [...(initial.companies || [])],
    whatsapp_instances: [...(initial.whatsapp_instances || [])],
    bots: [...(initial.bots || [])],
    contacts: [...(initial.contacts || [])],
    conversations: [...(initial.conversations || [])],
    messages: [...(initial.messages || [])],
    pix_payment_links: [...(initial.pix_payment_links || [])],
    contact_notes: [...(initial.contact_notes || [])],
    chat_tickets: [...(initial.chat_tickets || [])],
    wa_outgoing_messages: [...(initial.wa_outgoing_messages || [])],
    cardapio_grupos: [...(initial.cardapio_grupos || [])],
    cardapio_produtos: [...(initial.cardapio_produtos || [])],
    cardapio_passos: [...(initial.cardapio_passos || [])],
    cardapio_opcoes: [...(initial.cardapio_opcoes || [])],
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
    let rangeBounds = null;

    const matchRows = (rows) => rows.filter((r) => filters.every((fn) => fn(r)));

    const execute = async () => {
      const table = db[tableName] || (db[tableName] = []);

      if (op === 'insert' || op === 'upsert') {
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
          const clone = JSON.parse(JSON.stringify(it));
          if (op === 'upsert' && clone.id) {
            const existingIdx = table.findIndex(
              (r) => r.id === clone.id && (!clone.tenant_id || r.tenant_id === clone.tenant_id)
            );
            if (existingIdx >= 0) {
              table[existingIdx] = { ...table[existingIdx], ...clone };
              return table[existingIdx];
            }
          }
          const row = {
            ...(tableName !== 'pix_payment_links' ? { id: clone.id || `${tableName}-${seq++}` } : {}),
            ...(tableName === 'messages' && !clone.timestamp ? { timestamp: new Date().toISOString() } : {}),
            ...(tableName === 'contact_notes' && !clone.created_at ? { created_at: new Date().toISOString() } : {}),
            ...clone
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
      if (rangeBounds) {
        rows = rows.slice(rangeBounds[0], rangeBounds[1] + 1);
      } else if (typeof limitNum === 'number') {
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
      upsert(rows) {
        op = 'upsert';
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
      or(expr = '') {
        if (String(expr).includes('ativo.eq.true')) {
          filters.push((r) => r?.ativo !== false);
        }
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
      range(from, to) {
        rangeBounds = [from, to];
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

async function withMockedGlobalFetch(mockFn, runFn) {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = mockFn;
  try {
    return await runFn();
  } finally {
    globalThis.fetch = originalFetch;
  }
}

function buildVanessaD1D0ForensicDataset() {
  const customerProfile = {
    version: 1,
    customer_tier: 'super_cliente',
    customer_tier_label: 'Super Cliente',
    total_orders_count: 4,
    total_spent: 342,
    trusted_pix_receipt: true,
    preferred_payment: 'Cartão de Crédito',
    recent_orders: [
      {
        order_id: ORDER_14486_ID,
        order_number: '14486',
        date: '2026-12-22T22:58:51.854Z',
        total: 86,
        payment_method: 'Pix',
        payment_pending_pix: true,
        items_summary: '1x Plus Mega (Ao ponto) + 1x Coxinha de frango com requeijão + 1x H2O LIMONETO 500 ml'
      }
    ]
  };

  const messages = [
    // D-1 (22/12 BRT)
    {
      id: 'msg-d1-order-14486',
      tenant_id: VANESSA_TENANT_ID,
      conversation_id: VANESSA_CONV_ID,
      sender_type: 'bot',
      direction: 'outbound',
      message_type: 'text',
      timestamp: '2026-12-22T22:59:06.000Z', // 19:59 BRT
      text_content:
        'Prontinho, Vanessa! Seu *Pedido #14486* (Total: R$ 86,00) foi gerado via Pix Online e aguarda a confirmação do pagamento Pix pelo link https://chat-boot-theta.vercel.app/pix/PiUH3V3PQT para entrar em preparo!'
    },
    {
      id: 'msg-d1-switch-ask',
      tenant_id: VANESSA_TENANT_ID,
      conversation_id: VANESSA_CONV_ID,
      sender_type: 'client',
      direction: 'inbound',
      message_type: 'text',
      timestamp: '2026-12-22T23:35:56.000Z', // 20:35 BRT
      text_content: 'Tem como mudar o pagamento pro cartão na entrega?'
    },
    {
      id: 'msg-d1-switch-credit',
      tenant_id: VANESSA_TENANT_ID,
      conversation_id: VANESSA_CONV_ID,
      sender_type: 'client',
      direction: 'inbound',
      message_type: 'text',
      timestamp: '2026-12-22T23:36:25.000Z', // 20:36 BRT
      text_content: 'Crédito'
    },
    {
      id: 'msg-d1-complaint-1',
      tenant_id: VANESSA_TENANT_ID,
      conversation_id: VANESSA_CONV_ID,
      sender_type: 'client',
      direction: 'inbound',
      message_type: 'text',
      timestamp: '2026-12-23T01:13:05.000Z', // 22:13 BRT (still 22/12 in America/Sao_Paulo!)
      text_content: 'Disculpa mais eu acho q vocês esqueceram de fazer a entrega,já tem mais de uma hora'
    },
    {
      id: 'msg-d1-complaint-2',
      tenant_id: VANESSA_TENANT_ID,
      conversation_id: VANESSA_CONV_ID,
      sender_type: 'client',
      direction: 'inbound',
      message_type: 'text',
      timestamp: '2026-12-23T01:13:15.000Z', // 22:13 BRT
      text_content: 'Meu Deus'
    },
    {
      id: 'c92b32f9-handoff',
      tenant_id: VANESSA_TENANT_ID,
      conversation_id: VANESSA_CONV_ID,
      sender_type: 'bot',
      direction: 'outbound',
      message_type: 'text',
      timestamp: '2026-12-23T01:13:28.000Z', // 22:13 BRT
      text_content: 'Peço muita desculpa pela demora, Vanessa! Vou transferir seu atendimento agora para um atendente humano verificar imediatamente.'
    },
    {
      id: 'msg-d1-unanswered-2214',
      tenant_id: VANESSA_TENANT_ID,
      conversation_id: VANESSA_CONV_ID,
      sender_type: 'client',
      direction: 'inbound',
      message_type: 'text',
      timestamp: '2026-12-23T01:14:28.000Z', // 22:14 BRT
      text_content: 'Se vocês não conseguirem me atender é só avisar'
    },
    {
      id: 'msg-d1-unanswered-2233',
      tenant_id: VANESSA_TENANT_ID,
      conversation_id: VANESSA_CONV_ID,
      sender_type: 'client',
      direction: 'inbound',
      message_type: 'text',
      timestamp: '2026-12-23T01:33:37.000Z', // 22:33 BRT
      text_content: 'Aguardando um posicionamento da parte de vocês 👍'
    },
    // D0 (23/12 BRT)
    {
      id: '7495bd05-resolve-0720',
      tenant_id: VANESSA_TENANT_ID,
      conversation_id: VANESSA_CONV_ID,
      sender_type: 'system',
      direction: 'outgoing',
      message_type: 'text',
      timestamp: '2026-12-23T10:20:51.000Z', // 07:20:51 BRT
      text_content: '✅ Resolvido por Marcela dia 23/12/2026, 07:20:51'
    },
    {
      id: '5d268a7d-pause-ronaldo',
      tenant_id: VANESSA_TENANT_ID,
      conversation_id: VANESSA_CONV_ID,
      sender_type: 'system',
      direction: 'outgoing',
      message_type: 'text',
      timestamp: '2026-12-23T11:38:17.000Z', // 08:38:17 BRT
      text_content: '⏸️ IA Luna Pausada (30m) por Ronaldo Clemente'
    },
    {
      id: 'c8af9bc8-ronaldo-apology',
      tenant_id: VANESSA_TENANT_ID,
      conversation_id: VANESSA_CONV_ID,
      sender_type: 'human',
      direction: 'outbound',
      message_type: 'text',
      timestamp: '2026-12-23T11:38:22.000Z', // 08:38:22 BRT
      text_content:
        '*Ronaldo Clemente:*\n\nBom dia Vanessa, vi agora suas menssagens.\nNosso whatsapp travou ontem e suas menssagens não chegaram aqui para nos. Peço desculpas foi uma falhas da IA. Desculpa mesmo saiba que não somos de deixar os clientes sem resposta!'
    },
    {
      id: '5e7963e7-vanessa-0856',
      tenant_id: VANESSA_TENANT_ID,
      conversation_id: VANESSA_CONV_ID,
      sender_type: 'client',
      direction: 'inbound',
      message_type: 'text',
      timestamp: '2026-12-23T11:56:38.000Z', // 08:56:38 BRT
      text_content: 'Bom dia \nTudo bem \nEu não sabia q era IA\nPensei q era funcionário mesmo q tava atendendo!\nMais tudo bem'
    },
    {
      id: '0e38a99c-pause-marcela',
      tenant_id: VANESSA_TENANT_ID,
      conversation_id: VANESSA_CONV_ID,
      sender_type: 'system',
      direction: 'outgoing',
      message_type: 'text',
      timestamp: '2026-12-23T12:09:09.000Z', // 09:09:09 BRT
      text_content: '⏸️ IA Luna Pausada (30m) por Marcela'
    },
    {
      id: 'fd201995-marcela-apology',
      tenant_id: VANESSA_TENANT_ID,
      conversation_id: VANESSA_CONV_ID,
      sender_type: 'human',
      direction: 'outbound',
      message_type: 'text',
      timestamp: '2026-12-23T12:09:10.000Z', // 09:09:10 BRT
      text_content:
        'Agradecemos muito pela compreensão e pedimos desculpas novamente pelo transtorno. Estamos à disposição sempre que precisar! 💚'
    },
    {
      id: '06b0f592-resolve-0909',
      tenant_id: VANESSA_TENANT_ID,
      conversation_id: VANESSA_CONV_ID,
      sender_type: 'system',
      direction: 'outgoing',
      message_type: 'text',
      timestamp: '2026-12-23T12:09:15.000Z', // 09:09:15 BRT
      text_content: '✅ Resolvido por Marcela dia 23/12/2026, 09:09:15'
    }
  ];

  const contactNotes = [
    {
      id: 'bdb8bb4a-note-1',
      tenant_id: VANESSA_TENANT_ID,
      contact_id: VANESSA_CONTACT_ID,
      created_by_name: 'Luna IA',
      created_at: '2026-12-23T01:13:20.000Z',
      media_metadata: { category: 'human_handoff', conversation_id: VANESSA_CONV_ID },
      content: '⚠️ Atendimento escalado para operador humano (atraso na entrega #14486 superior a 1 hora)'
    },
    {
      id: '8107014f-note-2',
      tenant_id: VANESSA_TENANT_ID,
      contact_id: VANESSA_CONTACT_ID,
      created_by_name: 'Luna IA',
      created_at: '2026-12-23T01:13:22.000Z',
      media_metadata: { category: 'ai_reported_anomaly', conversation_id: VANESSA_CONV_ID },
      content: '⚠️ Reclamação de atraso na entrega (+1h) — Pedido #14486 retido em Pix Status=1 após pedido de troca para Cartão de Crédito'
    },
    {
      id: 'f734be96-note-3',
      tenant_id: VANESSA_TENANT_ID,
      contact_id: VANESSA_CONTACT_ID,
      created_by_name: 'Luna IA',
      created_at: '2026-12-23T01:13:25.000Z',
      media_metadata: { category: 'human_handoff', conversation_id: VANESSA_CONV_ID },
      content: '⚠️ Transferência para atendimento humano acionada após cliente relatar esquecimento da entrega'
    },
    {
      id: '40a9c028-note-4',
      tenant_id: VANESSA_TENANT_ID,
      contact_id: VANESSA_CONTACT_ID,
      created_by_name: 'Luna IA',
      created_at: '2026-12-23T01:13:29.000Z',
      media_metadata: { category: 'human_handoff', conversation_id: VANESSA_CONV_ID },
      content: '⚠️ Atendimento escalado para operador humano (Atraso na entrega superior a 1 hora — cliente Vanessa)'
    }
  ];

  return { customerProfile, messages, contactNotes };
}

// ===========================================================================
// PILLAR 1 — VANESSA `D-1 + D0` CONTINUITY & POST-APOLOGY ROUTING
// ===========================================================================

test('1. Vanessa D-1 + D0 Continuity & Post-Apology Routing Across Resolvido por Markers (even >6h later at 16:00 BRT)', async (t) => {
  resetContinuityDigestCacheForTests();
  resetGastrofoodFirewallStateForTests();
  clearPixPaymentLinkCache();

  const { customerProfile, messages, contactNotes } = buildVanessaD1D0ForensicDataset();
  // 16:00 BRT on 23/12/2026 (>6h50m after Marcela's 09:09:15 Resolvido marker!)
  const d0AfternoonNow = new Date('2026-12-23T19:00:00.000Z');
  t.mock.timers.enable({ apis: ['Date'], now: d0AfternoonNow });
  t.after(() => {
    t.mock.timers.reset();
  });

  const mockSb = createDeterministicMockSupabase({
    companies: [
      {
        id: VANESSA_TENANT_ID,
        name: 'Burguer Plus',
        global_ai_enabled: true,
        settings: buildStoreSettings()
      }
    ],
    bots: buildBurguerPlusBots(),
    contacts: [
      {
        id: VANESSA_CONTACT_ID,
        tenant_id: VANESSA_TENANT_ID,
        name: 'Vanessa 🪬🙏',
        phone: VANESSA_PHONE,
        whatsapp_jid: VANESSA_JID,
        bot_status: 'active',
        customer_profile: customerProfile
      }
    ],
    conversations: [
      {
        id: VANESSA_CONV_ID,
        tenant_id: VANESSA_TENANT_ID,
        contact_id: VANESSA_CONTACT_ID,
        instance_id: INSTANCE_ID,
        status: 'bot',
        ai_paused: false,
        ai_paused_manually: false
      }
    ],
    messages,
    contact_notes: contactNotes,
    pix_payment_links: [
      {
        short_code: 'PiUH3V3PQT',
        tenant_id: VANESSA_TENANT_ID,
        conversation_id: VANESSA_CONV_ID,
        order_id: ORDER_14486_ID,
        order_number: '14486',
        amount: 86,
        status: 'EXPIRED',
        created_at: '2026-12-22T22:59:00.000Z'
      }
    ]
  });

  // 1A. `selectActiveSessionMessages` preserves D-1 + D0 continuity across BOTH 07:20:51 and 09:09:15 `Resolvido por` markers even at 16:00 BRT (>6h!)
  const activeBeforeInbound = selectActiveSessionMessages(mockSb.db.messages, { now: d0AfternoonNow });
  assert.ok(
    activeBeforeInbound.some((m) => m.id === 'msg-d1-unanswered-2233'),
    'selectActiveSessionMessages must preserve D-1 unanswered escalation across 07:20:51 Resolvido marker'
  );
  assert.ok(
    activeBeforeInbound.some((m) => m.id === 'c8af9bc8-ronaldo-apology'),
    'selectActiveSessionMessages must preserve Ronaldo Clemente 08:38 apology across 09:09:15 Resolvido marker even at 16:00 BRT (>6h)'
  );
  assert.ok(
    activeBeforeInbound.some((m) => m.id === 'fd201995-marcela-apology'),
    'selectActiveSessionMessages must preserve Marcela 09:09 apology across 09:09:15 Resolvido marker even at 16:00 BRT (>6h)'
  );

  // Append a 16:00 BRT inbound reply and confirm preservation holds with explicit trailing inbound row
  const messagesWith1600Inbound = [
    ...mockSb.db.messages,
    {
      id: 'msg-d0-1600-reply',
      tenant_id: VANESSA_TENANT_ID,
      conversation_id: VANESSA_CONV_ID,
      sender_type: 'client',
      direction: 'inbound',
      message_type: 'text',
      timestamp: '2026-12-23T19:00:00.000Z',
      text_content: 'Ok, imagina'
    }
  ];
  const activeAt1600 = selectActiveSessionMessages(messagesWith1600Inbound, { now: d0AfternoonNow });
  assert.ok(activeAt1600.some((m) => m.id === 'msg-d1-complaint-1'));
  assert.ok(activeAt1600.some((m) => m.id === 'c8af9bc8-ronaldo-apology'));
  assert.ok(activeAt1600.some((m) => m.id === 'msg-d0-1600-reply'));

  // 1B. `[ATENDENTE HUMANO DA LOJA]:` prefixes human operator messages in LLM `getConversationHistory`
  const worker = new AutomationWorker();
  worker.init = () => {};
  const llmHistory = await worker.getConversationHistory(VANESSA_TENANT_ID, VANESSA_CONV_ID, 24, mockSb);
  const humanPrefixedTurns = llmHistory.filter(
    (h) => h.role === 'model' && String(h.parts?.[0]?.text || '').startsWith('[ATENDENTE HUMANO DA LOJA]: ')
  );
  assert.ok(
    humanPrefixedTurns.length >= 1 &&
      llmHistory.some((h) => String(h.parts?.[0]?.text || '').includes('[ATENDENTE HUMANO DA LOJA]: *Ronaldo Clemente:*')),
    'Human operator messages must be prefixed with [ATENDENTE HUMANO DA LOJA]: in LLM history'
  );

  // 1C. `fetchAndBuildConversationContinuityContext` surfaces D-1 `#14486` + `contact_notes` + Ronaldo/Marcela apologies
  //     AND hits incremental cache in `<1ms` on unchanged state!
  const continuity1 = await fetchAndBuildConversationContinuityContext({
    supabaseClient: mockSb,
    tenantId: VANESSA_TENANT_ID,
    conversationId: VANESSA_CONV_ID,
    contactId: VANESSA_CONTACT_ID,
    contactRow: mockSb.db.contacts[0],
    now: d0AfternoonNow,
    awaitPersistence: true
  });

  assert.equal(continuity1.ok, true);
  assert.equal(continuity1.hasContinuity, true);
  assert.equal(continuity1.suppressReceptionColdGreeting, true);
  assert.equal(continuity1.hasRecentHumanOperatorIntervention, true);
  assert.equal(continuity1.isHumanApologyOrRecovery, true);
  assert.equal(continuity1.hasRecentServiceIncident, true);
  assert.equal(continuity1.relationshipSituation, 'post_incident_apology_recovery');
  assert.match(continuity1.promptSection, /Pedido #14486 ontem \(2026-12-22\)/);
  assert.match(continuity1.promptSection, /Ronaldo Clemente/);
  assert.match(continuity1.promptSection, /Marcela/);
  assert.match(continuity1.promptSection, /human_handoff|ai_reported_anomaly/);
  assert.ok(
    mockSb.db.contacts[0].customer_profile?.continuity_state?.fingerprint,
    'continuity_state must be persisted into contacts.customer_profile'
  );

  // Warm incremental cache check (<1ms)
  const tCacheStart = performance.now();
  const continuityCached = buildConversationContinuityFromRecords({
    messages: mockSb.db.messages,
    contactNotes: mockSb.db.contact_notes,
    customerProfile: mockSb.db.contacts[0].customer_profile,
    existingContinuityState: mockSb.db.contacts[0].customer_profile.continuity_state,
    now: d0AfternoonNow
  });
  const pureCacheMs = performance.now() - tCacheStart;
  assert.ok(pureCacheMs < 1, `Incremental fingerprint cache hit must complete in <1ms (actual: ${pureCacheMs.toFixed(3)}ms)`);
  assert.equal(continuityCached.continuityState.fingerprint, continuity1.continuityState.fingerprint);

  const tFetchCacheStart = performance.now();
  const continuityFetchCached = await fetchAndBuildConversationContinuityContext({
    supabaseClient: mockSb,
    tenantId: VANESSA_TENANT_ID,
    conversationId: VANESSA_CONV_ID,
    contactId: VANESSA_CONTACT_ID,
    contactRow: mockSb.db.contacts[0],
    now: d0AfternoonNow
  });
  const fetchCacheMs = performance.now() - tFetchCacheStart;
  assert.ok(fetchCacheMs < 1.5, `In-memory fetchAndBuildConversationContinuityContext cache hit must be fast (<1.5ms, actual: ${fetchCacheMs.toFixed(3)}ms)`);
  assert.equal(continuityFetchCached.promptSection, continuity1.promptSection);

  // 1D. `contact-profile-memory` preserves `continuity_state` across all 4 profile refresh/mutation pathways
  const savedFingerprint = continuity1.continuityState.fingerprint;
  const rebuiltProfile = buildCustomerProfileFromSources({
    existingProfile: mockSb.db.contacts[0].customer_profile,
    gastrofoodUser: { IdUsuario: 'E2146FA6-DCAF-4DD5-8DDA-7ADF2814F60D', Codigo: '4821', NomeRazao: 'Vanessa Silva' },
    gastrofoodOrders: [],
    chatMessages: mockSb.db.messages
  });
  assert.equal(rebuiltProfile.continuity_state?.fingerprint, savedFingerprint);

  const syncedContact = await syncAndPersistContactProfile({
    supabase: mockSb,
    tenantId: VANESSA_TENANT_ID,
    contactInfo: { ...mockSb.db.contacts[0] },
    companySettings: {},
    forceSync: true
  });
  assert.equal(syncedContact.customer_profile?.continuity_state?.fingerprint, savedFingerprint);

  const afterPaymentUpdate = await updateOrderPaymentInCustomerProfile({
    supabase: mockSb,
    tenantId: VANESSA_TENANT_ID,
    contactInfo: syncedContact,
    oldOrderId: ORDER_14486_ID,
    oldOrderNumber: '14486',
    newPaymentMethod: 'Cartão de Crédito'
  });
  assert.equal(afterPaymentUpdate?.customerProfile?.continuity_state?.fingerprint, savedFingerprint);

  const afterRecordOrder = await recordOrderInCustomerProfile({
    supabase: mockSb,
    contactInfo: mockSb.db.contacts[0],
    finalPayload: { jsOrder: { pagto: 'Cartão de Crédito', subTotal: 45, txDelivery: 8, items: [{ name: 'Plus Bacon', amount: 1, price: 45 }] } },
    resData: { ACdPedido: '14510', ARetorno: '{11111111-2222-4333-8444-999999999999}' },
    computedTotal: 53,
    companySettings: buildStoreSettings(),
    isPendingUnpaidPix: false,
    orderStatus: 2,
    fetchImpl: async () => makeJsonHttpResponse(404, {})
  });
  assert.equal(afterRecordOrder?.continuity_state?.fingerprint, savedFingerprint);

  // 1E. Post-apology intent classification, `buildBotRoutingPrompt` REGRA 0, deterministic Anti-`Luna Recepção` routing,
  //     and `generateResponse` (`isFirstMessage === false`) for `"Ok, imagina"`, `"Ok, obrigado"`, and `"Olha, foi decepcionante"`!
  assert.equal(classifyPostContinuityInboundIntent('Ok, imagina', continuity1).kind, 'courtesy_acknowledgment');
  assert.equal(classifyPostContinuityInboundIntent('Ok, obrigado', continuity1).kind, 'courtesy_acknowledgment');
  assert.equal(classifyPostContinuityInboundIntent('Olha, foi decepcionante', continuity1).kind, 'lingering_complaint_or_frustration');

  const candidates = buildBurguerPlusBots();
  for (const replySample of ['Ok, imagina', 'Ok, obrigado', 'Olha, foi decepcionante']) {
    const routingPrompt = buildBotRoutingPrompt({
      candidates,
      historyText: 'Atendente Humano (Ronaldo Clemente): Peço desculpas...',
      textMessage: replySample,
      companySettings: buildStoreSettings(),
      continuityContext: continuity1
    });
    assert.match(routingPrompt, /REGRA 0 DE CONTINUIDADE PÓS-HUMANO/);
    assert.match(routingPrompt, /TERMINANTEMENTE PROIBIDO escolher robô de Recepção/);

    // Even if a rogue LLM tries to pick `Luna Recepção` (`ce77a2b9-...`), `routeMessageToBot` deterministically overrides to `Luna Pedido`!
    const rogueRouterGenAI = {
      getGenerativeModel() {
        return {
          async generateContent() {
            return {
              response: {
                text: () => 'ce77a2b9-0000-4000-8000-000000000001' // Tries to pick Luna Recepção!
              }
            };
          }
        };
      }
    };

    const routedBot = await worker.routeMessageToBot(
      candidates,
      replySample,
      VANESSA_TENANT_ID,
      VANESSA_CONV_ID,
      '',
      {
        supabaseClient: mockSb,
        companySettings: buildStoreSettings(),
        contactInfo: mockSb.db.contacts[0],
        continuityContext: continuity1,
        genAI: rogueRouterGenAI
      }
    );
    assert.equal(
      routedBot.name,
      'Luna Pedido',
      `Reply "${replySample}" at 16:00 BRT (>6h post-Resolvido) must NEVER route to Luna Recepção`
    );

    // Run `generateResponse` with `Luna Pedido` and inspect systemInstruction to prove `isFirstMessage === false`
    let capturedSysPrompt = '';
    worker.getGenAI = () => ({
      getGenerativeModel(cfg) {
        if (cfg?.systemInstruction?.parts?.[0]?.text) {
          capturedSysPrompt = cfg.systemInstruction.parts[0].text;
        }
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
            const reply =
              replySample === 'Olha, foi decepcionante'
                ? 'Vanessa, compreendemos totalmente a sua frustração com o que ocorreu ontem e reforço nossas sinceras desculpas em nome do Ronaldo e de toda a equipe.'
                : 'Muito obrigada pelo carinho e pela compreensão, Vanessa! Ficamos inteiramente à sua disposição com atenção especial sempre que precisar. 💚';
            return {
              response: {
                candidates: [{ content: { parts: [{ text: reply }] } }],
                functionCalls: () => [],
                text: () => reply
              }
            };
          }
        };
      }
    });

    await withMockedGlobalFetch(
      async () => makeJsonHttpResponse(200, { result: true, open: true, value: [] }),
      async () => {
        await worker.generateResponse({
          tenantId: VANESSA_TENANT_ID,
          instanceId: INSTANCE_ID,
          conversationId: VANESSA_CONV_ID,
          contactId: VANESSA_CONTACT_ID,
          jid: VANESSA_JID,
          textMessage: replySample,
          botId: routedBot.id,
          botSettings: routedBot,
          supabaseClient: mockSb
        });
      }
    );

    assert.match(
      capturedSysPrompt,
      /DIRETRIZES DE CONVERSA JÁ EM ANDAMENTO NESTA SESSÃO/,
      `isFirstMessage must be false for "${replySample}" so no cold welcome/menu pitch is injected`
    );
    assert.doesNotMatch(
      capturedSysPrompt,
      /CONTEXTO DE ABERTURA DESTA SESSÃO \(PRIMEIRA RESPOSTA AO CLIENTE\)/
    );
    assert.match(
      capturedSysPrompt,
      /MEMÓRIA VIVA DE ESTADO DA CONVERSA — CONTEXTO DE ONTEM \(D-1\) E HOJE \(D0\)/
    );
  }

  // 1F. `fetchSameDayOrderContextForConversation` classifies `#14486` strictly as historical D-1 incident, NOT today's active order cart!
  const sameDayCtx = await fetchSameDayOrderContextForConversation({
    supabase: mockSb,
    tenantId: VANESSA_TENANT_ID,
    conversationId: VANESSA_CONV_ID,
    now: d0AfternoonNow
  });
  assert.equal(sameDayCtx.orders.length, 0, 'D-1 #14486 must NEVER pollute today D0 active orders array');
  assert.equal(sameDayCtx.yesterdayOrders.length, 1);
  assert.equal(sameDayCtx.yesterdayOrders[0].orderNumber, '14486');
  assert.match(
    sameDayCtx.promptSection,
    /\[CONTEXTO HISTÓRICO DE ONTEM \(D-1\) — NÃO É PEDIDO EM PREPARO HOJE\]/
  );
  assert.equal(
    selectTodayCartBoundaryMessages(mockSb.db.messages, { now: d0AfternoonNow }).length,
    0,
    'selectTodayCartBoundaryMessages must leave today cart 100% clean after 09:09:15 Resolvido marker'
  );
});

// ===========================================================================
// PILLAR 2A — `detectLaunchReadyOrderSummary` 6-GATE VALIDATION
// ===========================================================================

test('2A. detectLaunchReadyOrderSummary accepts Bruno exact 11:34 summary and rejects all incomplete/ambiguous/closed/already-launched summaries', () => {
  const baseArgs = {
    domainCaps: { allowOrderStateMachine: true },
    isStoreClosed: false,
    hasVerifiedCustomer: true,
    hasVerifiedDeliveryQuote: true,
    hasRecentOrder: false,
    sessionOrderContext: null
  };

  // Bruno's exact 11:34:39 production summary -> ready: true, paymentKind: 'credit_card'
  const brunoReady = detectLaunchReadyOrderSummary({
    ...baseArgs,
    responseText: BRUNO_EXACT_1134_SUMMARY
  });
  assert.equal(brunoReady.ready, true);
  assert.equal(brunoReady.paymentKind, 'credit_card');
  assert.equal(brunoReady.totalFormatted, 'R$ 101,00');

  // Reject 1: Open doneness / sauce question
  const withOpenSauceQuestion = detectLaunchReadyOrderSummary({
    ...baseArgs,
    responseText: `${BRUNO_EXACT_1134_SUMMARY}\n\nGostaria de adicionar sachês de molho ou trocar o ponto da carne?`
  });
  assert.equal(withOpenSauceQuestion.ready, false);

  // Reject 2: Ambiguous "Cartão" without Crédito vs Débito
  const ambiguousCard = detectLaunchReadyOrderSummary({
    ...baseArgs,
    responseText: BRUNO_EXACT_1134_SUMMARY.replaceAll('Cartão de Crédito na entrega', 'Cartão na entrega')
  });
  assert.equal(ambiguousCard.ready, false);

  // Reject 3: Assumed "Pix (ou me avise se preferir...)"
  const assumedPix = detectLaunchReadyOrderSummary({
    ...baseArgs,
    responseText: BRUNO_EXACT_1134_SUMMARY.replaceAll(
      'Cartão de Crédito na entrega',
      'Pix (ou me avise se preferir outra forma)'
    )
  });
  assert.equal(assumedPix.ready, false);

  // Reject 4: Missing street number in delivery address
  const missingStreetNumber = detectLaunchReadyOrderSummary({
    ...baseArgs,
    responseText: BRUNO_EXACT_1134_SUMMARY.replace(
      'Rua Doutor Manoel Octaviano Diniz Junqueira Filho, 75 - Parque Pinheiros, Taboão da Serra/SP (CEP: 06766-130)',
      'Rua Doutor Manoel Octaviano Diniz Junqueira Filho - Parque Pinheiros, Taboão da Serra/SP'
    )
  });
  assert.equal(missingStreetNumber.ready, false);

  // Reject 5: Closed store
  const closedStore = detectLaunchReadyOrderSummary({
    ...baseArgs,
    isStoreClosed: true,
    responseText: BRUNO_EXACT_1134_SUMMARY
  });
  assert.equal(closedStore.ready, false);
  assert.equal(closedStore.reason, 'store_closed');

  // Reject 6: Already-launched order in session or recent firewall state
  const alreadyLaunchedInSession = detectLaunchReadyOrderSummary({
    ...baseArgs,
    sessionOrderContext: { lastCreatedOrderNumber: '14491' },
    responseText: BRUNO_EXACT_1134_SUMMARY
  });
  assert.equal(alreadyLaunchedInSession.ready, false);

  const alreadyLaunchedRecent = detectLaunchReadyOrderSummary({
    ...baseArgs,
    hasRecentOrder: true,
    responseText: BRUNO_EXACT_1134_SUMMARY
  });
  assert.equal(alreadyLaunchedRecent.ready, false);
});

// ===========================================================================
// PILLAR 2B — BRUNO `3m + 3m` LIFECYCLE: `<3m`, `+3m`, `+4m` CANCEL, `+6m` CARD & PIX
// ===========================================================================

test('2B. OrderConfirmationFollowUpManager 3m+3m E2E: <3m silent + TicketAutoResolve Gate 6 hold, +3m reminder, +4m inbound cancel, +6m Card (#14491 one-shot) & +6m Pix honest Status=1 link', async () => {
  resetGastrofoodFirewallStateForTests();
  clearPixPaymentLinkCache();
  resetCrmNoteDedupCacheForTests();
  orderConfirmationFollowUpManager.resetForTests();

  const tSummaryMs = Date.parse('2026-12-23T14:34:39.000Z'); // 11:34:39 BRT

  function buildBrunoMockEnv({ paymentLabel = 'Cartão de Crédito na entrega', convId = BRUNO_CONV_ID } = {}) {
    const summaryText =
      paymentLabel === 'Cartão de Crédito na entrega'
        ? BRUNO_EXACT_1134_SUMMARY
        : BRUNO_EXACT_1134_SUMMARY.replaceAll('Cartão de Crédito na entrega', paymentLabel);

    const mockSb = createDeterministicMockSupabase({
      ...seedBrunoCatalogTables(),
      companies: [
        {
          id: BRUNO_TENANT_ID,
          name: 'Burguer Plus',
          global_ai_enabled: true,
          settings: buildStoreSettings()
        }
      ],
      bots: buildBurguerPlusBots(),
      contacts: [
        {
          id: BRUNO_CONTACT_ID,
          tenant_id: BRUNO_TENANT_ID,
          name: 'Bruno Lins',
          phone: BRUNO_PHONE,
          whatsapp_jid: BRUNO_JID,
          id_gastro_food: BRUNO_CLIENT_GUID,
          is_blocked: false,
          bot_status: 'active',
          customer_profile: {}
        }
      ],
      conversations: [
        {
          id: convId,
          tenant_id: BRUNO_TENANT_ID,
          contact_id: BRUNO_CONTACT_ID,
          instance_id: INSTANCE_ID,
          status: 'bot',
          ai_paused: false,
          ai_paused_manually: false,
          last_message_at: new Date(tSummaryMs).toISOString()
        }
      ],
      messages: [
        {
          id: 'msg-bruno-credit',
          tenant_id: BRUNO_TENANT_ID,
          conversation_id: convId,
          sender_type: 'client',
          direction: 'inbound',
          message_type: 'text',
          timestamp: new Date(tSummaryMs - 40_000).toISOString(),
          text_content: paymentLabel.includes('Pix') ? 'Vai ser no Pix' : 'Vai ser no cartão de crédito'
        },
        {
          id: '000d64d7-bruno-summary',
          tenant_id: BRUNO_TENANT_ID,
          conversation_id: convId,
          sender_type: 'bot',
          direction: 'outbound',
          message_type: 'text',
          timestamp: new Date(tSummaryMs).toISOString(),
          text_content: summaryText
        }
      ]
    });

    return { mockSb, summaryText };
  }

  // --- SUB-CASE 1: `+4m` customer reply cancels immediately (zero auto-launch at `+6m`) ---
  {
    const convCancelId = 'conv-bruno-cancel-4m';
    const { mockSb, summaryText } = buildBrunoMockEnv({ convId: convCancelId });
    const sentMessages = [];
    let autoLaunchCalls = 0;

    const worker = new AutomationWorker();
    worker.init = () => {};
    worker.generateResponse = async () => {
      autoLaunchCalls += 1;
      return 'should not run';
    };

    const mgr = new OrderConfirmationFollowUpManager({
      supabase: mockSb,
      nodeId: 'PROD-A',
      env: { APP_ENV: 'production' },
      isInstanceAllowedForNodeFn: () => true,
      hasActiveSessionLeaseFn: async () => true,
      checkStoreOpenFn: async () => ({ ok: true, open: true }),
      automationWorker: worker,
      sendWhatsAppTextFn: async (payload) => {
        sentMessages.push(payload);
        return { sent: true, messageId: `WA_REM_${sentMessages.length}` };
      }
    });

    mgr.registerCandidate({
      tenantId: BRUNO_TENANT_ID,
      conversationId: convCancelId,
      contactId: BRUNO_CONTACT_ID,
      instanceId: INSTANCE_ID,
      jid: BRUNO_JID,
      phone: BRUNO_PHONE,
      customerName: 'Bruno Lins',
      summaryMessageId: '000d64d7-bruno-summary',
      summaryText,
      summaryTimestampMs: tSummaryMs,
      paymentKind: 'credit_card'
    });

    // At +2m (<3m): zero nudge, and TicketAutoResolveManager Gate 6 holds ticket open!
    const sweep2m = await mgr.runSweepOnce({ nowMs: tSummaryMs + 2 * 60 * 1000, forceRun: true });
    assert.equal(sweep2m.remindersSent, 0);
    assert.equal(sentMessages.length, 0);

    const autoResolveAt2m = evaluateAutoResolveEligibility({
      conversation: mockSb.db.conversations[0],
      contact: mockSb.db.contacts[0],
      recentMessages: mockSb.db.messages,
      rule: 'topic_completion',
      companySettings: {
        ticket_auto_resolve: {
          enabled: true,
          inactivity_minutes: 5,
          topic_completion_enabled: true
        }
      },
      now: new Date(tSummaryMs + 2 * 60 * 1000),
      orderConfirmationCandidateChecker: ({ tenantId, conversationId, nowMs }) =>
        mgr.hasActiveCandidate({ tenantId, conversationId, nowMs })
    });
    assert.equal(autoResolveAt2m.eligible, false);
    assert.equal(autoResolveAt2m.gate, 6);
    assert.equal(autoResolveAt2m.reason, 'pending_order_confirmation_followup');

    // At +3m: sends friendly confirmation reminder (`reminder_3m`)
    const sweep3m = await mgr.runSweepOnce({ nowMs: tSummaryMs + 3 * 60 * 1000, forceRun: true });
    assert.equal(sweep3m.remindersSent, 1);
    assert.equal(sentMessages.length, 1);
    assert.equal(sentMessages[0].metadata?.order_confirmation_followup_stage, 'reminder_3m');
    assert.match(sentMessages[0].text, /Oi, Bruno! 😊 Ficou tudo certinho no resumo do seu pedido acima\?/);

    // At +4m: customer replies -> cancels candidate immediately -> zero auto-launch at +6m!
    mockSb.db.messages.push({
      id: 'msg-bruno-reply-4m',
      tenant_id: BRUNO_TENANT_ID,
      conversation_id: convCancelId,
      sender_type: 'client',
      direction: 'inbound',
      message_type: 'text',
      timestamp: new Date(tSummaryMs + 4 * 60 * 1000).toISOString(),
      text_content: 'Espera um pouquinho que vou ver se minha esposa quer sobremesa'
    });
    mgr.clearCandidate({ tenantId: BRUNO_TENANT_ID, conversationId: convCancelId, reason: 'customer_inbound_message' });
    assert.equal(mgr.hasActiveCandidate({ tenantId: BRUNO_TENANT_ID, conversationId: convCancelId }), false);

    const sweep6mAfterReply = await mgr.runSweepOnce({ nowMs: tSummaryMs + 6 * 60 * 1000, forceRun: true });
    assert.equal(sweep6mAfterReply.autoLaunched, 0);
    assert.equal(autoLaunchCalls, 0, 'Inbound reply at +4m must prevent any +6m auto-launch');
  }

  // --- SUB-CASE 2: Full silence at `+6m` -> Offline (Credit Card) REAL `Enviar_pedido_gastrofood` -> `#14491` one-shot! ---
  {
    resetGastrofoodFirewallStateForTests();
    const { mockSb, summaryText } = buildBrunoMockEnv({ convId: BRUNO_CONV_ID });
    seedBrunoVerifiedFirewallSession({ tenantId: BRUNO_TENANT_ID, conversationId: BRUNO_CONV_ID });

    const sentWhatsApp = [];
    let finalizeCalls = 0;

    const worker = new AutomationWorker();
    worker.init = () => {};
    worker.triggerAvisoImpressaoPedidoIA = () => false;

    let toolTurnStep = 0;
    worker.getGenAI = () => ({
      getGenerativeModel(cfg) {
        const isJsonDraft = cfg?.generationConfig?.responseMimeType === 'application/json';
        if (isJsonDraft) {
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
            toolTurnStep += 1;
            if (toolTurnStep === 1) {
              const call = {
                name: 'Enviar_pedido_gastrofood',
                args: buildBrunoEnviarPedidoToolArgs({
                  includeBananaFrita: false,
                  formaPagamento: 'Cartão de Crédito'
                })
              };
              return {
                response: {
                  candidates: [{ content: { parts: [{ functionCall: call }] } }],
                  functionCalls: () => [call],
                  text: () => ''
                }
              };
            }
            const txt = 'Pedido #14491 lançado com sucesso no GastroFood!';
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

    const mgr = new OrderConfirmationFollowUpManager({
      supabase: mockSb,
      nodeId: 'PROD-A',
      env: { APP_ENV: 'production' },
      isInstanceAllowedForNodeFn: () => true,
      hasActiveSessionLeaseFn: async () => true,
      checkStoreOpenFn: async () => ({ ok: true, open: true }),
      automationWorker: worker,
      sendWhatsAppTextFn: async (payload) => {
        sentWhatsApp.push(payload);
        return { sent: true, messageId: `WA_CARD_${sentWhatsApp.length}` };
      }
    });

    // Also prove `sendFinalResponse` registers the candidate automatically when delivering Bruno's 11:34 summary!
    const prevOverrides = AutomationWorker._testOrderConfirmationOverrides;
    AutomationWorker._testOrderConfirmationOverrides = {
      detectLaunchReadyOrderSummary,
      orderConfirmationFollowUpManager: mgr
    };
    try {
      await worker.sendFinalResponse(
        {
          tenantId: BRUNO_TENANT_ID,
          instanceId: INSTANCE_ID,
          conversationId: BRUNO_CONV_ID,
          contactId: BRUNO_CONTACT_ID,
          jid: BRUNO_JID,
          botSettings: buildBurguerPlusBots()[2],
          sock: {
            user: { id: '5511900009999:1@s.whatsapp.net' },
            ws: { isClosed: false, readyState: 1 },
            async sendPresenceUpdate() {},
            async sendMessage() {
              return { key: { id: 'WA_SUMMARY_1134' } };
            }
          },
          botDelay: 0,
          supabaseClient: mockSb,
          contactInfo: mockSb.db.contacts[0],
          companySettings: buildStoreSettings()
        },
        summaryText,
        { supabaseClient: mockSb, allowShortDelay: true }
      );
    } finally {
      AutomationWorker._testOrderConfirmationOverrides = prevOverrides;
    }

    const autoRegistered = mgr.getCandidate(BRUNO_CONV_ID);
    assert.ok(autoRegistered, 'sendFinalResponse must auto-register launch-ready summary candidate');
    assert.equal(autoRegistered.paymentKind, 'credit_card');
    // Pin exact anchor timestamp to tSummaryMs for deterministic +3m / +6m simulation
    autoRegistered.summaryTimestampMs = tSummaryMs;
    mockSb.db.messages = mockSb.db.messages.filter((m) => m.id === 'msg-bruno-credit' || m.id === '000d64d7-bruno-summary');

    // Stage 1 (+3m): reminder_3m
    const stage1 = await mgr.runSweepOnce({ nowMs: tSummaryMs + 3 * 60 * 1000, forceRun: true });
    assert.equal(stage1.remindersSent, 1);

    // Stage 2 (+6m): silent `generateResponse` -> `Enviar_pedido_gastrofood` -> `#14491`!
    const stage2 = await withMockedGlobalFetch(
      async (url, init = {}) => {
        const u = String(url);
        if (u.includes('GetHorarioAtendimento')) return makeJsonHttpResponse(200, { result: true, open: true });
        if (u.includes('ValidateProductsByDisponibility')) {
          const parsed = JSON.parse(String(init.body || '[]'));
          return makeJsonHttpResponse(200, { value: parsed });
        }
        if (u.includes('FinalizeOrder')) {
          finalizeCalls += 1;
          return makeJsonHttpResponse(200, {
            ACdPedido: '14491',
            ARetorno: '{14491000-AAAA-4BBB-8CCC-000000014491}'
          });
        }
        if (u.includes('Taxa') || u.includes('Frete') || u.includes('Distancia') || u.includes('Calcular')) {
          return makeJsonHttpResponse(200, {
            DentroRaio: true,
            dentro_do_raio: true,
            ValorTaxa: 8,
            TaxaEntrega: 8,
            Distancia: '4,82',
            Tempo: '40 mins'
          });
        }
        return makeJsonHttpResponse(200, { value: [] });
      },
      async () => mgr.runSweepOnce({ nowMs: tSummaryMs + 6 * 60 * 1000, forceRun: true })
    );

    assert.equal(finalizeCalls, 1, 'Enviar_pedido_gastrofood must hit FinalizeOrder exactly once');
    assert.equal(stage2.autoLaunched, 1);
    assert.equal(stage2.results[0].orderNumber, '14491');
    assert.equal(sentWhatsApp.length, 2);
    assert.match(sentWhatsApp[1].text, /Como você já havia confirmado todos os detalhes/);
    assert.match(sentWhatsApp[1].text, /#14491/);

    // Strictly one-shot: subsequent sweeps at +7m and +9m NEVER repeat!
    const stage2Repeat = await mgr.runSweepOnce({ nowMs: tSummaryMs + 7 * 60 * 1000, forceRun: true });
    assert.equal(stage2Repeat.autoLaunched, 0);
    assert.equal(sentWhatsApp.length, 2);

    // Cross-module check: `extractSameDayOrdersFromMessages` recognizes the +6m auto-launched `#14491` message!
    const extractedToday = extractSameDayOrdersFromMessages(mockSb.db.messages, {
      now: new Date(tSummaryMs + 7 * 60 * 1000)
    });
    assert.ok(
      extractedToday.some((o) => o.orderNumber === '14491' && o.isPendingPix === false),
      'extractSameDayOrdersFromMessages must recognize auto-launched #14491 as active today order'
    );
  }

  // --- SUB-CASE 3: Full silence at `+6m` -> Pix Online (`Status=1`) sends honest `#orderNumber` + `/pix/:shortCode` link without claiming kitchen prep! ---
  {
    resetGastrofoodFirewallStateForTests();
    clearPixPaymentLinkCache();
    const pixConvId = 'conv-bruno-pix-6m';
    const { mockSb, summaryText } = buildBrunoMockEnv({
      paymentLabel: 'Pix',
      convId: pixConvId
    });
    seedBrunoVerifiedFirewallSession({ tenantId: BRUNO_TENANT_ID, conversationId: pixConvId });

    const sentPixWhatsApp = [];
    const worker = new AutomationWorker();
    worker.init = () => {};
    worker.triggerAvisoImpressaoPedidoIA = () => false;

    let pixStep = 0;
    worker.getGenAI = () => ({
      getGenerativeModel(cfg) {
        const isJsonDraft = cfg?.generationConfig?.responseMimeType === 'application/json';
        if (isJsonDraft) {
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
            pixStep += 1;
            if (pixStep === 1) {
              const call = {
                name: 'Enviar_pedido_gastrofood',
                args: buildBrunoEnviarPedidoToolArgs({
                  includeBananaFrita: false,
                  formaPagamento: 'Pix'
                })
              };
              return {
                response: {
                  candidates: [{ content: { parts: [{ functionCall: call }] } }],
                  functionCalls: () => [call],
                  text: () => ''
                }
              };
            }
            if (pixStep === 2) {
              const pixCall = {
                name: 'Iniciar_transacao_pix',
                args: {
                  id_pedido: '14492000-AAAA-4BBB-8CCC-000000014492',
                  nome_pagador: 'Bruno Lins'
                }
              };
              return {
                response: {
                  candidates: [{ content: { parts: [{ functionCall: pixCall }] } }],
                  functionCalls: () => [pixCall],
                  text: () => ''
                }
              };
            }
            const txt = 'Pedido #14492 gerado via Pix aguardando pagamento.';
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

    const pixMgr = new OrderConfirmationFollowUpManager({
      supabase: mockSb,
      nodeId: 'PROD-A',
      env: { APP_ENV: 'production', APP_PUBLIC_URL: 'https://chat-boot-theta.vercel.app' },
      isInstanceAllowedForNodeFn: () => true,
      hasActiveSessionLeaseFn: async () => true,
      checkStoreOpenFn: async () => ({ ok: true, open: true }),
      automationWorker: worker,
      sendWhatsAppTextFn: async (payload) => {
        sentPixWhatsApp.push(payload);
        return { sent: true, messageId: `WA_PIX_${sentPixWhatsApp.length}` };
      }
    });

    const pixCheck = detectLaunchReadyOrderSummary({
      responseText: summaryText,
      domainCaps: { allowOrderStateMachine: true },
      isStoreClosed: false,
      hasVerifiedCustomer: true,
      hasVerifiedDeliveryQuote: true,
      hasRecentOrder: false
    });
    assert.equal(pixCheck.ready, true);
    assert.equal(pixCheck.paymentKind, 'pix');

    pixMgr.registerCandidate({
      tenantId: BRUNO_TENANT_ID,
      conversationId: pixConvId,
      contactId: BRUNO_CONTACT_ID,
      instanceId: INSTANCE_ID,
      jid: BRUNO_JID,
      phone: BRUNO_PHONE,
      customerName: 'Bruno Lins',
      summaryMessageId: '000d64d7-bruno-summary',
      summaryText,
      summaryTimestampMs: tSummaryMs,
      paymentKind: 'pix'
    });

    await pixMgr.runSweepOnce({ nowMs: tSummaryMs + 3 * 60 * 1000, forceRun: true });

    const pixStage2 = await withMockedGlobalFetch(
      async (url, init = {}) => {
        const u = String(url);
        if (u.includes('GetHorarioAtendimento')) return makeJsonHttpResponse(200, { result: true, open: true });
        if (u.includes('ValidateProductsByDisponibility')) {
          const parsed = JSON.parse(String(init.body || '[]'));
          return makeJsonHttpResponse(200, { value: parsed });
        }
        if (u.includes('FinalizeOrder')) {
          return makeJsonHttpResponse(200, {
            ACdPedido: '14492',
            ARetorno: '{14492000-AAAA-4BBB-8CCC-000000014492}'
          });
        }
        if (u.includes('IniciarTransacao')) {
          return makeJsonHttpResponse(200, {
            qr_code: SAMPLE_C6_PIX_EMV,
            transaction_id: 'TX_PIX_14492'
          });
        }
        if (u.includes('Taxa') || u.includes('Frete') || u.includes('Distancia') || u.includes('Calcular')) {
          return makeJsonHttpResponse(200, {
            DentroRaio: true,
            dentro_do_raio: true,
            ValorTaxa: 8,
            TaxaEntrega: 8,
            Distancia: '4,82',
            Tempo: '40 mins'
          });
        }
        return makeJsonHttpResponse(200, { value: [] });
      },
      async () => pixMgr.runSweepOnce({ nowMs: tSummaryMs + 6 * 60 * 1000, forceRun: true })
    );

    assert.equal(pixStage2.autoLaunched, 1);
    assert.equal(sentPixWhatsApp.length, 2);
    const pixConfirmMsg = sentPixWhatsApp[1].text;
    assert.match(pixConfirmMsg, /\*Pedido #14492\*/);
    assert.match(pixConfirmMsg, /\/pix\/[A-Za-z0-9]{6,24}/, 'Must include /pix/:shortCode payment link');
    assert.match(
      pixConfirmMsg,
      /Assim que concluir o pagamento Pix.*entra imediatamente em preparo na cozinha/i,
      'Must honestly explain kitchen prep starts AFTER Pix payment/receipt'
    );
    assert.doesNotMatch(
      pixConfirmMsg,
      /já lancei.*para não atrasar o seu preparo na cozinha/i,
      'Pix Status=1 must NEVER falsely claim kitchen prep has already started before payment'
    );
  }
});

// ===========================================================================
// PILLAR 2C — PAUSED ITEM MID-FLIGHT (`Banana Frita`) AT `+6m` & SUBSTITUTION GUARDRAIL
// ===========================================================================

test('2C. Paused item mid-flight (Banana Frita bloqueado_item_indisponivel at +6m): asks substitution + logs CRM note, AND blocks fake Registrar_anotacao_crm_interna on "Sim, manda mais 1 vinagrete" forcing real Enviar_pedido_gastrofood', async () => {
  resetGastrofoodFirewallStateForTests();
  clearPixPaymentLinkCache();
  resetCrmNoteDedupCacheForTests();

  const convBlockedId = 'conv-bruno-banana-blocked';
  const tSummaryMs = Date.parse('2026-12-23T14:34:39.000Z');

  const mockSb = createDeterministicMockSupabase({
    ...seedBrunoCatalogTables(),
    companies: [
      {
        id: BRUNO_TENANT_ID,
        name: 'Burguer Plus',
        global_ai_enabled: true,
        settings: buildStoreSettings()
      }
    ],
    bots: buildBurguerPlusBots(),
    contacts: [
      {
        id: BRUNO_CONTACT_ID,
        tenant_id: BRUNO_TENANT_ID,
        name: 'Bruno Lins',
        phone: BRUNO_PHONE,
        whatsapp_jid: BRUNO_JID,
        id_gastro_food: BRUNO_CLIENT_GUID,
        is_blocked: false,
        bot_status: 'active',
        customer_profile: {}
      }
    ],
    conversations: [
      {
        id: convBlockedId,
        tenant_id: BRUNO_TENANT_ID,
        contact_id: BRUNO_CONTACT_ID,
        instance_id: INSTANCE_ID,
        status: 'bot',
        ai_paused: false,
        ai_paused_manually: false,
        last_message_at: new Date(tSummaryMs).toISOString()
      }
    ],
    messages: [
      {
        id: '000d64d7-bruno-summary-banana',
        tenant_id: BRUNO_TENANT_ID,
        conversation_id: convBlockedId,
        sender_type: 'bot',
        direction: 'outbound',
        message_type: 'text',
        timestamp: new Date(tSummaryMs).toISOString(),
        text_content: BRUNO_EXACT_1134_SUMMARY
      }
    ]
  });

  seedBrunoVerifiedFirewallSession({ tenantId: BRUNO_TENANT_ID, conversationId: convBlockedId });

  const sentWhatsApp = [];
  const worker = new AutomationWorker();
  worker.init = () => {};
  worker.triggerAvisoImpressaoPedidoIA = () => false;

  // Phase 1 (`+6m` auto-launch): LLM calls `Enviar_pedido_gastrofood` WITH `Banana Frita`, which hits live firewall `ValidateProductsByDisponibility`!
  let autoLaunchStep = 0;
  worker.getGenAI = () => ({
    getGenerativeModel(cfg) {
      const isJsonDraft = cfg?.generationConfig?.responseMimeType === 'application/json';
      if (isJsonDraft) {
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
          autoLaunchStep += 1;
          if (autoLaunchStep === 1) {
            const call = {
              name: 'Enviar_pedido_gastrofood',
              args: buildBrunoEnviarPedidoToolArgs({
                includeBananaFrita: true,
                formaPagamento: 'Cartão de Crédito'
              })
            };
            return {
              response: {
                candidates: [{ content: { parts: [{ functionCall: call }] } }],
                functionCalls: () => [call],
                text: () => ''
              }
            };
          }
          const txt = 'O item Banana Frita acabou de pausar no GastroFood.';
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

  const mgr = new OrderConfirmationFollowUpManager({
    supabase: mockSb,
    nodeId: 'PROD-A',
    env: { APP_ENV: 'production' },
    isInstanceAllowedForNodeFn: () => true,
    hasActiveSessionLeaseFn: async () => true,
    checkStoreOpenFn: async () => ({ ok: true, open: true }),
    automationWorker: worker,
    sendWhatsAppTextFn: async (payload) => {
      sentWhatsApp.push(payload);
      return { sent: true, messageId: `WA_BLK_${sentWhatsApp.length}` };
    }
  });

  mgr.registerCandidate({
    tenantId: BRUNO_TENANT_ID,
    conversationId: convBlockedId,
    contactId: BRUNO_CONTACT_ID,
    instanceId: INSTANCE_ID,
    jid: BRUNO_JID,
    phone: BRUNO_PHONE,
    customerName: 'Bruno Lins',
    summaryMessageId: '000d64d7-bruno-summary-banana',
    summaryText: BRUNO_EXACT_1134_SUMMARY,
    summaryTimestampMs: tSummaryMs,
    paymentKind: 'credit_card'
  });

  await mgr.runSweepOnce({ nowMs: tSummaryMs + 3 * 60 * 1000, forceRun: true });

  let finalizeCalledOnBlockedTurn = false;
  const blockedStage2 = await withMockedGlobalFetch(
    async (url, init = {}) => {
      const u = String(url);
      if (u.includes('GetHorarioAtendimento')) return makeJsonHttpResponse(200, { result: true, open: true });
      if (u.includes('ValidateProductsByDisponibility')) {
        // Omit BANANA_FRITA_UUID -> GastroFood marks Banana Frita as paused!
        const requested = JSON.parse(String(init.body || '[]'));
        const available = requested.filter((id) => !String(id).toUpperCase().includes(BANANA_FRITA_UUID));
        return makeJsonHttpResponse(200, { value: available });
      }
      if (u.includes('FinalizeOrder')) {
        finalizeCalledOnBlockedTurn = true;
        return makeJsonHttpResponse(500, {});
      }
      return makeJsonHttpResponse(200, { value: [] });
    },
    async () => mgr.runSweepOnce({ nowMs: tSummaryMs + 6 * 60 * 1000, forceRun: true })
  );

  assert.equal(finalizeCalledOnBlockedTurn, false, 'Firewall must block FinalizeOrder when Banana Frita is paused');
  assert.equal(blockedStage2.autoLaunched, 0);
  assert.equal(blockedStage2.blockedItemsNotified, 1);
  assert.equal(sentWhatsApp.length, 2);
  assert.match(sentWhatsApp[1].text, /Banana Frita/i);
  assert.match(sentWhatsApp[1].text, /substituir/i);
  assert.doesNotMatch(sentWhatsApp[1].text, /já lancei/i, 'NEVER claim order was launched when item is paused');
  assert.ok(
    mockSb.db.contact_notes.some((n) => /Banana Frita/i.test(String(n.content || ''))),
    'Must record internal CRM anomaly note documenting Banana Frita unavailability'
  );

  // Phase 2: Bruno replies `"Sim, manda mais 1 vinagrete"`!
  // Simulate an LLM that mistakenly tries `Registrar_anotacao_crm_interna` first (thinking the order is already in the kitchen):
  // `agent.js` MUST block it with `bloqueado_lancar_pedido_substituido: true` and force real `Enviar_pedido_gastrofood` (`#14491`)!
  let subTurnStep = 0;
  let capturedSubToolOutputs = [];
  let finalizeOrderAfterSub = 0;

  worker.getGenAI = () => ({
    getGenerativeModel(cfg) {
      const isJsonDraft = cfg?.generationConfig?.responseMimeType === 'application/json';
      if (isJsonDraft) {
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
        async generateContent(reqPayload) {
          subTurnStep += 1;
          const contents = reqPayload?.contents || [];
          const lastContent = contents[contents.length - 1];
          if (Array.isArray(lastContent?.parts)) {
            for (const part of lastContent.parts) {
              if (part?.functionResponse) {
                capturedSubToolOutputs.push(part.functionResponse);
              }
            }
          }
          if (subTurnStep === 1) {
            // Mistaken note-only attempt!
            const badNoteCall = {
              name: 'Registrar_anotacao_crm_interna',
              args: {
                categoria: 'order_observation',
                titulo: 'Substituição de Banana Frita por Vinagrete',
                dificuldade_encontrada: 'Cliente pediu para trocar Banana Frita por mais 1 Vinagrete no pedido da cozinha.'
              }
            };
            return {
              response: {
                candidates: [{ content: { parts: [{ functionCall: badNoteCall }] } }],
                functionCalls: () => [badNoteCall],
                text: () => ''
              }
            };
          }
          if (subTurnStep === 2) {
            // Forced by `bloqueado_lancar_pedido_substituido: true` to execute real `Enviar_pedido_gastrofood`!
            const realSendCall = {
              name: 'Enviar_pedido_gastrofood',
              args: buildBrunoEnviarPedidoToolArgs({
                includeBananaFrita: false, // Substituted with 2x Vinagrete!
                formaPagamento: 'Cartão de Crédito'
              })
            };
            return {
              response: {
                candidates: [{ content: { parts: [{ functionCall: realSendCall }] } }],
                functionCalls: () => [realSendCall],
                text: () => ''
              }
            };
          }
          const finalReply =
            'Perfeito, Bruno! Já substituí a Banana Frita por mais 1 Vinagrete e confirmei seu *Pedido #14491* na cozinha! 🚀🍔';
          return {
            response: {
              candidates: [{ content: { parts: [{ text: finalReply }] } }],
              functionCalls: () => [],
              text: () => finalReply
            }
          };
        }
      };
    }
  });

  let subSessionCtx = null;
  const subReplyText = await withMockedGlobalFetch(
    async (url, init = {}) => {
      const u = String(url);
      if (u.includes('GetHorarioAtendimento')) return makeJsonHttpResponse(200, { result: true, open: true });
      if (u.includes('ValidateProductsByDisponibility')) {
        const requested = JSON.parse(String(init.body || '[]'));
        const available = requested.filter((id) => !String(id).toUpperCase().includes(BANANA_FRITA_UUID));
        return makeJsonHttpResponse(200, { value: available });
      }
      if (u.includes('FinalizeOrder')) {
        finalizeOrderAfterSub += 1;
        return makeJsonHttpResponse(200, {
          ACdPedido: '14491',
          ARetorno: '{14491000-AAAA-4BBB-8CCC-000000014491}'
        });
      }
      if (u.includes('Taxa') || u.includes('Frete') || u.includes('Distancia') || u.includes('Calcular')) {
        return makeJsonHttpResponse(200, {
          DentroRaio: true,
          dentro_do_raio: true,
          ValorTaxa: 8,
          TaxaEntrega: 8,
          Distancia: '4,82',
          Tempo: '40 mins'
        });
      }
      return makeJsonHttpResponse(200, { value: [] });
    },
    async () =>
      worker.generateResponse({
        tenantId: BRUNO_TENANT_ID,
        instanceId: INSTANCE_ID,
        conversationId: convBlockedId,
        contactId: BRUNO_CONTACT_ID,
        jid: BRUNO_JID,
        textMessage: 'Sim, manda mais 1 vinagrete',
        botId: buildBurguerPlusBots()[2].id,
        botSettings: buildBurguerPlusBots()[2],
        supabaseClient: mockSb,
        onSessionContext: (ctx) => {
          subSessionCtx = ctx;
        }
      })
  );

  const blockedNoteResponse = capturedSubToolOutputs.find(
    (fr) => fr.name === 'Registrar_anotacao_crm_interna'
  )?.response;
  assert.ok(blockedNoteResponse, 'Registrar_anotacao_crm_interna must be intercepted');
  assert.equal(blockedNoteResponse.sucesso, false);
  assert.equal(blockedNoteResponse.bloqueado_lancar_pedido_substituido, true);
  assert.equal(finalizeOrderAfterSub, 1, 'Must proceed to call real FinalizeOrder with substituted Vinagrete');
  assert.equal(subSessionCtx?.lastCreatedOrderNumber, '14491');
  assert.match(subReplyText, /#14491/);
});

// ===========================================================================
// PILLAR 3 — REAL-TIME STEP AVAILABILITY & CRM COPILOT HONEST LAUNCH GATE
// ===========================================================================

test('3A. filterAvailableGastrofoodProductIds sends root JSON array ["{UUID}", ...] and Consultar_adicionais_produto strips paused Banana Frita in real time while keeping available sides', async () => {
  resetGastrofoodFirewallStateForTests();

  const capturedBodies = [];
  const stepDisponibilityFetch = async (url, init = {}) => {
    const u = String(url);
    if (u.includes('/PedidoCardapioService/ValidateProductsByDisponibility')) {
      const parsedBody = JSON.parse(String(init.body || 'null'));
      capturedBodies.push(parsedBody);
      // Verify Delphi XData contract: root JSON array of braced "{UUID}" strings!
      assert.ok(Array.isArray(parsedBody), 'ValidateProductsByDisponibility body MUST be a root JSON array, never { IdProducts }');
      const available = parsedBody.filter((item) => !String(item).toUpperCase().includes(BANANA_FRITA_UUID));
      return makeJsonHttpResponse(200, { value: available });
    }
    return makeJsonHttpResponse(200, { result: true, open: true, value: [] });
  };

  // Direct unit check on `filterAvailableGastrofoodProductIds`
  const directFilter = await filterAvailableGastrofoodProductIds({
    storeId: STORE_GUID,
    companySettings: buildStoreSettings(),
    productIds: [COSTELA_PRIME_ID, BANANA_FRITA_UUID, VINAGRETE_UUID, FRITAS_UUID],
    forceRefresh: true,
    fetchImpl: stepDisponibilityFetch
  });

  assert.equal(directFilter.ok, true);
  assert.equal(capturedBodies.length, 1);
  assert.ok(
    capturedBodies[0].every((x) => typeof x === 'string' && /^\{[0-9A-F-]{36}\}$/.test(x)),
    'Every element sent to ValidateProductsByDisponibility must be formatted as "{UUID}"'
  );
  assert.equal(directFilter.availableSet.has(BANANA_FRITA_UUID), false, 'Paused Banana Frita must be excluded');
  assert.equal(directFilter.availableSet.has(VINAGRETE_UUID), true, 'Available Vinagrete must be kept');
  assert.equal(directFilter.availableSet.has(FRITAS_UUID), true, 'Available Fritas must be kept');

  // End-to-end check inside `AutomationWorker.generateResponse` -> `Consultar_adicionais_produto`!
  resetGastrofoodFirewallStateForTests();
  const stepTenantId = '00000000-0000-4000-8000-00000000c303';
  const catalogTables = seedBrunoCatalogTables();
  for (const tbl of Object.values(catalogTables)) {
    for (const row of tbl) row.tenant_id = stepTenantId;
  }

  const mockSb = createDeterministicMockSupabase({
    ...catalogTables,
    companies: [
      {
        id: stepTenantId,
        name: 'Burguer Plus',
        global_ai_enabled: true,
        settings: buildStoreSettings({ _stepDisponibilityFetchImpl: stepDisponibilityFetch })
      }
    ],
    contacts: [
      {
        id: BRUNO_CONTACT_ID,
        tenant_id: stepTenantId,
        name: 'Bruno Lins',
        phone: BRUNO_PHONE,
        whatsapp_jid: BRUNO_JID
      }
    ],
    conversations: [
      {
        id: 'conv-step-check',
        tenant_id: stepTenantId,
        contact_id: BRUNO_CONTACT_ID,
        instance_id: INSTANCE_ID,
        status: 'bot',
        ai_paused: false
      }
    ]
  });

  const worker = new AutomationWorker();
  worker.init = () => {};

  let stepCallTurn = 0;
  let adicionaisToolResult = null;
  worker.getGenAI = () => ({
    getGenerativeModel(cfg) {
      const isJsonDraft = cfg?.generationConfig?.responseMimeType === 'application/json';
      if (isJsonDraft) {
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
        async generateContent(reqPayload) {
          stepCallTurn += 1;
          const contents = reqPayload?.contents || [];
          const lastContent = contents[contents.length - 1];
          if (Array.isArray(lastContent?.parts)) {
            for (const p of lastContent.parts) {
              if (p?.functionResponse?.name === 'Consultar_adicionais_produto') {
                adicionaisToolResult = p.functionResponse.response;
              }
            }
          }
          if (stepCallTurn === 1) {
            const call = {
              name: 'Consultar_adicionais_produto',
              args: { produto_id: COSTELA_PRIME_ID, nome_produto: 'Refeição Costela Prime 12h' }
            };
            return {
              response: {
                candidates: [{ content: { parts: [{ functionCall: call }] } }],
                functionCalls: () => [call],
                text: () => ''
              }
            };
          }
          const txt = 'Temos Vinagrete, Batata Palha, Fritas e Macarrão alho e óleo disponíveis!';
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

  await withMockedGlobalFetch(stepDisponibilityFetch, async () => {
    await worker.generateResponse({
      tenantId: stepTenantId,
      instanceId: INSTANCE_ID,
      conversationId: 'conv-step-check',
      contactId: BRUNO_CONTACT_ID,
      jid: BRUNO_JID,
      textMessage: 'Quais acompanhamentos vêm na Costela Prime 12h?',
      botId: 'bot-step-check',
      botSettings: {
        id: 'bot-step-check',
        name: 'Luna Pedido',
        role: 'pedido',
        cardapio_origem: 'supabase',
        endpoints: ['cardapio', 'pedido']
      },
      supabaseClient: mockSb
    });
  });

  assert.ok(adicionaisToolResult, 'Consultar_adicionais_produto must return structured tool response');
  const step1Options = adicionaisToolResult.passos?.[0]?.opcoes || [];
  const optionNames = step1Options.map((o) => o.nome || o.descricao);
  assert.ok(
    !optionNames.some((n) => /Banana Frita/i.test(String(n))),
    `Paused Banana Frita MUST be stripped from Consultar_adicionais_produto (got: ${optionNames.join(', ')})`
  );
  assert.ok(optionNames.some((n) => /Vinagrete/i.test(String(n))), 'Available Vinagrete must remain');
  assert.ok(optionNames.some((n) => /Fritas/i.test(String(n))), 'Available Fritas must remain');
  assert.ok(optionNames.some((n) => /Batata Palha/i.test(String(n))), 'Available Batata Palha must remain');
  assert.ok(optionNames.some((n) => /Macarrão/i.test(String(n))), 'Available Macarrão must remain');

  // Verify self-healing updated `cardapio_opcoes` row for Banana Frita to `ativo: false` in mockSb!
  await new Promise((r) => setTimeout(r, 15));
  const bananaDbRow = mockSb.db.cardapio_opcoes.find((o) => o.produto_opcao_id === BANANA_FRITA_UUID);
  assert.equal(bananaDbRow?.ativo, false, 'cardapio_opcoes row for paused Banana Frita must self-heal to ativo: false');
});

test('3B. CRM Copilot Honest Launch Gate ("Ia lance este pedido do cliente"): discards optimistic pre-baked "seu pedido já foi lançado!" draft when Banana Frita is paused, reports block to operator, and asks customer for substitution', async () => {
  resetGastrofoodFirewallStateForTests();
  resetCrmNoteDedupCacheForTests();

  const copilotConvId = 'conv-copilot-bruno-1158';
  const mockSb = createDeterministicMockSupabase({
    ...seedBrunoCatalogTables(),
    companies: [
      {
        id: BRUNO_TENANT_ID,
        name: 'Burguer Plus',
        global_ai_enabled: true,
        settings: buildStoreSettings()
      }
    ],
    whatsapp_instances: [
      {
        id: INSTANCE_ID,
        tenant_id: BRUNO_TENANT_ID,
        status: 'connected',
        settings: {}
      }
    ],
    bots: buildBurguerPlusBots(),
    contacts: [
      {
        id: BRUNO_CONTACT_ID,
        tenant_id: BRUNO_TENANT_ID,
        name: 'Bruno Lins',
        phone: BRUNO_PHONE,
        whatsapp_jid: BRUNO_JID,
        id_gastro_food: BRUNO_CLIENT_GUID,
        bot_status: 'active',
        customer_profile: {}
      }
    ],
    conversations: [
      {
        id: copilotConvId,
        tenant_id: BRUNO_TENANT_ID,
        contact_id: BRUNO_CONTACT_ID,
        instance_id: INSTANCE_ID,
        status: 'open',
        ai_paused: true,
        ai_paused_manually: true
      }
    ],
    messages: [
      {
        id: 'msg-bruno-1134',
        tenant_id: BRUNO_TENANT_ID,
        conversation_id: copilotConvId,
        sender_type: 'bot',
        direction: 'outbound',
        message_type: 'text',
        timestamp: '2026-12-23T14:34:39.000Z',
        text_content: BRUNO_EXACT_1134_SUMMARY
      }
    ]
  });

  seedBrunoVerifiedFirewallSession({ tenantId: BRUNO_TENANT_ID, conversationId: copilotConvId });

  const optimisticPreBakedDraft =
    'Oi, Bruno! Passando para te avisar que o seu pedido já foi lançado e confirmado aqui no sistema com sucesso! Logo mais sai para entrega!';

  // 1. Verify `normalizeCopilotPlan` strips unrequested `NOTIFY_CUSTOMER` and clears pre-baked optimistic `customerOutreachDraft`
  const normalized = normalizeCopilotPlan(
    {
      actions: ['LAUNCH_ORDER_FROM_HISTORY', 'NOTIFY_CUSTOMER'],
      customerOutreachDraft: optimisticPreBakedDraft,
      operatorReply: 'Pedido enviado para lançamento no GastroFood com sucesso!'
    },
    'Ia lance este pedido do cliente'
  );
  assert.deepEqual(normalized.actions, ['LAUNCH_ORDER_FROM_HISTORY']);
  assert.equal(normalized.customerOutreachDraft, '');

  // 2. Full `executeCrmCopilotInteraction` with real `defaultLaunchOrderFromHistory` -> real `AutomationWorker.generateResponse`
  //    hitting `Banana Frita` paused in `Enviar_pedido_gastrofood`!
  const worker = new AutomationWorker();
  worker.init = () => {};
  worker.triggerAvisoImpressaoPedidoIA = () => false;

  let copilotGenStep = 0;
  worker.getGenAI = () => ({
    getGenerativeModel(cfg) {
      const isJsonDraft = cfg?.generationConfig?.responseMimeType === 'application/json';
      if (isJsonDraft) {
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
          copilotGenStep += 1;
          if (copilotGenStep === 1) {
            const call = {
              name: 'Enviar_pedido_gastrofood',
              args: buildBrunoEnviarPedidoToolArgs({
                includeBananaFrita: true,
                formaPagamento: 'Cartão de Crédito'
              })
            };
            return {
              response: {
                candidates: [{ content: { parts: [{ functionCall: call }] } }],
                functionCalls: () => [call],
                text: () => ''
              }
            };
          }
          const txt = 'Bloqueado: o complemento Banana Frita está pausado/indisponível no GastroFood neste momento.';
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

  const sentCustomerWhatsAppTexts = [];
  worker.sendFinalResponse = async (_params, finalTxt) => {
    sentCustomerWhatsAppTexts.push(finalTxt);
    return { sent: true, cleanText: finalTxt };
  };

  const copilotOutcome = await withMockedGlobalFetch(
    async (url, init = {}) => {
      const u = String(url);
      if (u.includes('GetHorarioAtendimento')) return makeJsonHttpResponse(200, { result: true, open: true });
      if (u.includes('ValidateProductsByDisponibility')) {
        const requested = JSON.parse(String(init.body || '[]'));
        const available = requested.filter((id) => !String(id).toUpperCase().includes(BANANA_FRITA_UUID));
        return makeJsonHttpResponse(200, { value: available });
      }
      return makeJsonHttpResponse(200, { value: [] });
    },
    async () =>
      executeCrmCopilotInteraction({
        supabase: mockSb,
        tenantId: BRUNO_TENANT_ID,
        contactId: BRUNO_CONTACT_ID,
        conversationId: copilotConvId,
        instructionText: 'Ia lance este pedido do cliente',
        operatorName: 'Ronaldo Clemente',
        deps: {
          automationWorker: worker,
          sessionManager: {
            getSocketOrWake: async () => ({ ws: { isClosed: false } })
          },
          planActions: async () => ({
            // Exact optimistic hallucinated plan from the 11:58 forensic trace!
            actions: ['LAUNCH_ORDER_FROM_HISTORY', 'NOTIFY_CUSTOMER'],
            customerOutreachDraft: optimisticPreBakedDraft,
            operatorReply: 'Pedido enviado para lançamento no GastroFood com sucesso!'
          }),
          resolveTargetJid: async (_sock, jid) => jid
        }
      })
  );

  assert.equal(copilotOutcome.ok, true);
  assert.equal(copilotOutcome.metadata?.order_launched, false);
  assert.match(
    copilotOutcome.replyNote?.content || '',
    /⚠️ O lançamento no GastroFood foi bloqueado:.*Banana Frita/is,
    'Operator CRM note must report the exact Banana Frita block, NEVER false launch success'
  );
  assert.doesNotMatch(
    copilotOutcome.replyNote?.content || '',
    /Pedido enviado para lançamento no GastroFood com sucesso/i
  );

  assert.equal(sentCustomerWhatsAppTexts.length, 1, 'Must send honest substitution outreach to Bruno on WhatsApp');
  assert.match(sentCustomerWhatsAppTexts[0], /Banana Frita/i);
  assert.match(sentCustomerWhatsAppTexts[0], /substituir/i);
  assert.doesNotMatch(
    sentCustomerWhatsAppTexts[0],
    /seu pedido já foi lançado/i,
    'Optimistic pre-baked "seu pedido já foi lançado!" draft MUST be discarded when orderOutcome.ok === false'
  );

  // Also verify conversation AI was unpaused so Bruno's substitution reply is handled immediately
  assert.equal(mockSb.db.conversations[0].ai_paused, false);
});
