/**
 * Suíte Automatizada de Testes Unitários e de Integração — Recado / Pausa Programada por Período da IA
 * (`companies.settings.ai_period_notice` -> `server/tests/ai-period-notice.test.mjs`)
 *
 * Cobre ponta a ponta:
 * 1. Normalização defensiva e formatação em `America/Sao_Paulo` (`-03:00`).
 * 2. Máquina de estados temporal (`disabled` -> `scheduled` -> `active` -> `expired` no exato milissegundo de `end_at`).
 * 3. Override soberano de prompt em `AutomationWorker.generateResponse`:
 *    - Suprime `ANextOpening: "Abre segunda-feira"` do GastroFood e `is24x7SelfServiceAi`;
 *    - 1ª interação na sessão vs interações seguintes na mesma sessão (anti-repetição + Q&A contextual de cardápio).
 * 4. Bloqueio determinístico de ferramentas de criação/conversão de pedido e PIX (`enforceGastrofoodPreOrderFirewall`,
 *    `Enviar_pedido_gastrofood`, `Verificar_horario_loja_gastrofood`, `Iniciar_transacao_pix`,
 *    `Alterar_pagamento_pedido_pendente`, `Criar_pedido_totem`).
 * 5. Guarda de Visão Computacional para print de checkout bloqueado no site/cardápio digital (caso Marco Antonio:
 *    `error.message catch` / `loja fechada`) sem escalar falso bug para humano, mantendo escalonamento quando pedido explicitamente.
 * 6. Exclusão automática de `resolveTenantShiftClosingStatus` / `ClosingSoonNudgeManager`, aborto de
 *    `OrderConfirmationFollowUpManager` e modo `generateContingencyResponse`.
 * 7. Despausa automática no banco via `SnoozeManager.checkExpiredCompanyPeriodNotices` (<= 30s) + lazy cleanup +
 *    invalidação imediata de caches em `PUT /api/v1/companies/:id/settings`.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';

import {
  normalizeAiPeriodNoticeConfig,
  parseSaoPauloDateTimeToMs,
  formatSaoPauloDateTimePtBr,
  evaluateAiPeriodNotice,
  hasPeriodNoticeAlreadyBeenAnnouncedInSession,
  buildAiPeriodNoticeSovereignPrompt,
  isClosedCheckoutOrSiteErrorDuringPeriodNotice,
  autoExpireCompanyPeriodNoticeInDb
} from '../src/automation-worker/ai-period-notice.js';
import AutomationWorker from '../src/automation-worker/agent.js';
import {
  enforceGastrofoodPreOrderFirewall,
  resetGastrofoodFirewallStateForTests
} from '../src/automation-worker/gastrofood-order-firewall.js';
import {
  resolveTenantShiftClosingStatus,
  ClosingSoonNudgeManager
} from '../src/automation-worker/store-closing-guard.js';
import {
  detectLaunchReadyOrderSummary
} from '../src/automation-worker/order-confirmation-followup-manager.js';
import * as orderFollowUpModule from '../src/automation-worker/order-confirmation-followup-manager.js';
import { SnoozeManager } from '../src/snooze-manager.js';
import { createCompanyAndCardapioRouter } from '../src/api-gateway/company-and-cardapio-routes.js';

const TENANT_ID = '9057ca36-0b29-4fe5-89fb-be5e13387030';
const STORE_ID = '6D0187D9-E905-4479-AB15-B908F0222607';
const INSTANCE_ID = 'cc4efe36-f391-4b3d-a24c-ddcd8a293cf6';
const CONTACT_ID = '11111111-2222-4333-8444-555555555555';
const CONV_ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const CLIENT_JID = '5511975960999@s.whatsapp.net';

function buildRecessNotice(overrides = {}) {
  return {
    enabled: true,
    preset: 'recesso',
    title: 'Recesso de Fim de Ano',
    start_at: '2026-12-28T21:00:00-03:00',
    end_at: '2027-01-04T11:00:00-03:00',
    message:
      'Olá! Estamos em recesso de fim de ano e retornaremos nossas atividades normais no dia 04/01 às 11:00. Boas festas! ✨',
    block_orders: true,
    keep_contextual_ai: true,
    ...overrides
  };
}

function createFakeTenantDb({
  companySettings = {},
  companyName = 'Burguer Plus',
  activeMessages = [],
  onCompanyUpdate = null
} = {}) {
  const state = {
    company: {
      id: TENANT_ID,
      name: companyName,
      global_ai_enabled: true,
      settings: structuredClone(companySettings)
    },
    crmNotes: [],
    conversationUpdates: []
  };

  const buildChain = (tableName) => {
    let pendingUpdate = null;
    const filters = {};

    const resolveSingle = async () => {
      if (tableName === 'companies') {
        if (pendingUpdate) {
          state.company = {
            ...state.company,
            ...pendingUpdate
          };
          onCompanyUpdate?.(structuredClone(state.company));
        }
        return { data: structuredClone(state.company), error: null };
      }
      if (tableName === 'contacts') {
        return {
          data: {
            id: CONTACT_ID,
            tenant_id: TENANT_ID,
            name: 'Marco Antonio',
            phone: '5511975960999',
            customer_profile: {}
          },
          error: null
        };
      }
      if (tableName === 'conversations') {
        if (pendingUpdate) {
          state.conversationUpdates.push(pendingUpdate);
        }
        return {
          data: {
            id: CONV_ID,
            tenant_id: TENANT_ID,
            instance_id: INSTANCE_ID,
            contact_id: CONTACT_ID,
            status: 'bot',
            ai_paused: false,
            metadata: {}
          },
          error: null
        };
      }
      return { data: null, error: null };
    };

    const resolveList = async () => {
      if (tableName === 'messages') {
        return { data: structuredClone(activeMessages), error: null };
      }
      if (tableName === 'companies') {
        return { data: [structuredClone(state.company)], error: null };
      }
      if (tableName === 'cardapio_grupos') {
        return {
          data: [
            {
              id: '4E7B2DA5-1111-4222-8333-944455556666',
              tenant_id: TENANT_ID,
              descricao: 'Lanches Artesanais',
              ativo: true,
              TipoGrupo: 1,
              MostrarDelivery: true,
              TemProduto: true,
              Status: 1
            }
          ],
          error: null
        };
      }
      if (tableName === 'cardapio_produtos') {
        return {
          data: [
            {
              id: '02A4DCC8-0355-4547-A1AE-F52793B060F4',
              tenant_id: TENANT_ID,
              grupo_id: '4E7B2DA5-1111-4222-8333-944455556666',
              codigo: '101',
              codigo_pdv: '101',
              name: 'Plus Salada Especial',
              description: 'Hambúrguer artesanal 180g, queijo prato, alface, tomate e maionese da casa.',
              price: 34.9,
              ativo: true,
              tem_passos: false,
              Status: 1
            }
          ],
          error: null
        };
      }
      if (tableName === 'cardapio_passos' || tableName === 'cardapio_opcoes') {
        return { data: [], error: null };
      }
      return { data: [], error: null };
    };

    const chain = {
      select() {
        return chain;
      },
      update(payload) {
        pendingUpdate = payload;
        if (tableName === 'companies') {
          state.company = { ...state.company, ...payload };
          onCompanyUpdate?.(structuredClone(state.company));
        } else if (tableName === 'conversations') {
          state.conversationUpdates.push(payload);
        }
        return chain;
      },
      insert(payload) {
        if (tableName === 'crm_notes' || tableName === 'contact_notes' || tableName === 'messages') {
          const rows = Array.isArray(payload) ? payload : [payload];
          state.crmNotes.push(...rows);
        }
        return chain;
      },
      upsert() {
        return chain;
      },
      eq(col, val) {
        filters[col] = val;
        return chain;
      },
      neq() {
        return chain;
      },
      in() {
        return chain;
      },
      not() {
        return chain;
      },
      gte() {
        return chain;
      },
      lte() {
        return chain;
      },
      contains() {
        return chain;
      },
      order() {
        return chain;
      },
      limit() {
        return chain;
      },
      single: resolveSingle,
      maybeSingle: resolveSingle,
      then(onFulfilled, onRejected) {
        return resolveList().then(onFulfilled, onRejected);
      }
    };

    return chain;
  };

  return {
    state,
    db: {
      from(table) {
        return buildChain(table);
      },
      rpc: async () => ({ data: [], error: null })
    }
  };
}

test('1. normalizeAiPeriodNoticeConfig & formatSaoPauloDateTimePtBr: segurança defensiva e fuso America/Sao_Paulo (-03:00)', () => {
  const emptyNorm = normalizeAiPeriodNoticeConfig(null);
  assert.equal(emptyNorm.enabled, false);
  assert.equal(emptyNorm.block_orders, true);
  assert.equal(emptyNorm.keep_contextual_ai, true);

  // Campos malformados / não-string jamais lançam TypeError em .trim()
  const malformedNorm = normalizeAiPeriodNoticeConfig({
    enabled: 'true',
    preset: 999,
    title: { bad: true },
    start_at: 12345,
    end_at: ['2027-01-04'],
    message: null,
    block_orders: false,
    keep_contextual_ai: false
  });
  assert.equal(malformedNorm.enabled, false);
  assert.equal(malformedNorm.preset, 'personalizado');
  assert.equal(malformedNorm.title, '');
  assert.equal(malformedNorm.message, '');
  assert.equal(malformedNorm.block_orders, false);
  assert.equal(malformedNorm.keep_contextual_ai, false);

  // Formatação America/Sao_Paulo independente do fuso do servidor (mesmo passando em UTC Z)
  assert.equal(
    formatSaoPauloDateTimePtBr('2027-01-04T14:00:00.000Z'), // 11:00 em São Paulo (-03:00)
    '04/01/2027 às 11:00'
  );
  assert.equal(
    formatSaoPauloDateTimePtBr('2027-01-04T11:00:00-03:00', { short: true }),
    '04/01 às 11:00'
  );
  assert.equal(
    formatSaoPauloDateTimePtBr('2027-01-04T00:00:00-03:00'),
    '04/01/2027'
  );
  assert.equal(
    formatSaoPauloDateTimePtBr('2027-01-04T00:00:00-03:00', { short: true }),
    '04/01'
  );

  // Date-only "YYYY-MM-DD" interpretado como 00:00:00-03:00 no início e 23:59:59.999-03:00 no fim
  const startDayMs = parseSaoPauloDateTimeToMs('2027-01-04', { isEndOfDayIfDateOnly: false });
  const endDayMs = parseSaoPauloDateTimeToMs('2027-01-04', { isEndOfDayIfDateOnly: true });
  assert.equal(startDayMs, Date.parse('2027-01-04T00:00:00.000-03:00'));
  assert.equal(endDayMs, Date.parse('2027-01-04T23:59:59.999-03:00'));
});

test('2. evaluateAiPeriodNotice: transições determinísticas scheduled -> active -> expired no milissegundo exato de end_at', () => {
  const cfg = buildRecessNotice();
  const startMs = Date.parse('2026-12-28T21:00:00-03:00');
  const endMs = Date.parse('2027-01-04T11:00:00-03:00');

  // 1ms antes de start_at -> scheduled (inativo)
  const scheduled = evaluateAiPeriodNotice(cfg, startMs - 1);
  assert.equal(scheduled.status, 'scheduled');
  assert.equal(scheduled.isScheduled, true);
  assert.equal(scheduled.isActive, false);
  assert.equal(scheduled.isExpired, false);

  // Exatamente em start_at -> active
  const activeStart = evaluateAiPeriodNotice(cfg, startMs);
  assert.equal(activeStart.status, 'active');
  assert.equal(activeStart.isActive, true);
  assert.equal(activeStart.formattedStartBr, '28/12/2026 às 21:00');
  assert.equal(activeStart.formattedEndBr, '04/01/2027 às 11:00');
  assert.equal(activeStart.shortEndBr, '04/01 às 11:00');

  // 1ms antes de end_at -> ainda active
  const activeLastMs = evaluateAiPeriodNotice(cfg, endMs - 1);
  assert.equal(activeLastMs.status, 'active');
  assert.equal(activeLastMs.isActive, true);

  // Exatamente no milissegundo de end_at -> expired (isActive: false instantaneamente, zero lag!)
  const expiredExact = evaluateAiPeriodNotice(cfg, endMs);
  assert.equal(expiredExact.status, 'expired');
  assert.equal(expiredExact.isActive, false);
  assert.equal(expiredExact.isExpired, true);

  // start_at >= end_at ou mensagem vazia -> disabled
  assert.equal(
    evaluateAiPeriodNotice(buildRecessNotice({ start_at: '2027-01-05T00:00:00-03:00' }), startMs).status,
    'disabled'
  );
  assert.equal(
    evaluateAiPeriodNotice(buildRecessNotice({ message: '   ' }), startMs).status,
    'disabled'
  );
});

test('3. AutomationWorker.generateResponse: override soberano sobre ANextOpening ("Abre segunda-feira"), 1º turno vs follow-up anti-repetição e Q&A de cardápio', async (t) => {
  const origGetGenAI = AutomationWorker.getGenAI;
  const origFetch = globalThis.fetch;

  // Mock GastroFood GetHorarioAtendimento devolvendo o enganoso "Abre segunda-feira às 18:00"
  globalThis.fetch = async (url) => {
    const urlStr = String(url);
    if (urlStr.includes('GetHorarioAtendimento')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          result: false,
          AMsg: 'Encerramos o expediente de domingo!',
          ANextOpening: 'Abre segunda-feira às 18:00'
        })
      };
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({ value: [] })
    };
  };

  const capturedSystemInstructions = [];
  const executedTools = [];

  t.after(() => {
    AutomationWorker.getGenAI = origGetGenAI;
    globalThis.fetch = origFetch;
    resetGastrofoodFirewallStateForTests();
  });

  // Período ATIVO agora (start_at no passado, end_at no futuro: 04/01/2099 às 11:00)
  const activePeriodCfg = buildRecessNotice({
    start_at: '2026-01-01T00:00:00-03:00',
    end_at: '2099-01-04T11:00:00-03:00',
    message:
      'Olá! Estamos em recesso de fim de ano e retornaremos nossas atividades normais no dia 04/01 às 11:00. Boas festas! ✨'
  });

  // --- TURNO 1: Cliente manda primeira mensagem na sessão ---
  let roundTurn1 = 0;
  AutomationWorker.getGenAI = () => ({
    getGenerativeModel(cfg) {
      const isJsonDraft = cfg?.generationConfig?.responseMimeType === 'application/json';
      if (!isJsonDraft) {
        const sysTxt = typeof cfg?.systemInstruction === 'string'
          ? cfg.systemInstruction
          : (cfg?.systemInstruction?.parts?.[0]?.text || '');
        capturedSystemInstructions.push(sysTxt);
      }
      return {
        async generateContent() {
          if (isJsonDraft) {
            return { response: { functionCalls: () => [], text: () => '{}' } };
          }
          roundTurn1 += 1;
          return {
            response: {
              functionCalls: () => [],
              text: () =>
                'Olá, Marco! Estamos em recesso de fim de ano e retornaremos nossas atividades normais no dia 04/01 às 11:00. Boas festas! ✨ Se tiver qualquer dúvida sobre nosso cardápio, estou por aqui!'
            }
          };
        }
      };
    }
  });

  const { db: dbTurn1 } = createFakeTenantDb({
    companySettings: {
      nome_ia: 'Burguer Plus',
      gfood_store_id: STORE_ID,
      horario_funcionamento: 'Terça a Domingo das 18h às 23h',
      ai_period_notice: activePeriodCfg
    },
    activeMessages: [
      {
        id: 'm1',
        sender_type: 'client',
        direction: 'inbound',
        text_content: 'Oi boa noite, tão abertos hoje?',
        timestamp: new Date().toISOString()
      }
    ]
  });

  let capturedSessionCtx1 = null;
  const reply1 = await AutomationWorker.generateResponse({
    tenantId: TENANT_ID,
    instanceId: 'simulador',
    conversationId: CONV_ID,
    contactId: CONTACT_ID,
    jid: CLIENT_JID,
    textMessage: 'Oi boa noite, tão abertos hoje?',
    botSettings: {
      id: 'bot-recepcao',
      name: 'Luna Recepção',
      is_simulation: true,
      system_prompt: 'Você é a Luna Recepção da Burguer Plus. Horário normal: Terça a Domingo.',
      endpoints: ['cardapio']
    },
    supabaseClient: dbTurn1,
    onSessionContext: (ctx) => {
      capturedSessionCtx1 = ctx;
    }
  });

  assert.match(reply1, /04\/01/);
  assert.equal(capturedSessionCtx1?.isStoreClosed, true);
  assert.equal(capturedSystemInstructions.length, 1);

  const sysPromptTurn1 = capturedSystemInstructions[0];
  // Suprimiu completamente o ANextOpening enganoso do GastroFood!
  assert.equal(sysPromptTurn1.includes('Abre segunda-feira às 18:00'), false);
  // Injetou a diretriz soberana de 1ª resposta com a data real 04/01/2099 às 11:00
  assert.match(sysPromptTurn1, /RECADO \/ PAUSA PROGRAMADA POR PERÍODO DA EMPRESA — DIRETRIZ SOBERANA/);
  assert.match(sysPromptTurn1, /04\/01\/2099 às 11:00/);
  assert.match(sysPromptTurn1, /1ª RESPOSTA NESTA SESSÃO/);

  // --- TURNO 2: Cliente continua conversando na mesma sessão ("Feliz ano novo! Quanto custa o Plus Salada?") ---
  let roundTurn2 = 0;
  AutomationWorker.getGenAI = () => ({
    getGenerativeModel(cfg) {
      const isJsonDraft = cfg?.generationConfig?.responseMimeType === 'application/json';
      if (!isJsonDraft) {
        const sysTxt = typeof cfg?.systemInstruction === 'string'
          ? cfg.systemInstruction
          : (cfg?.systemInstruction?.parts?.[0]?.text || '');
        capturedSystemInstructions.push(sysTxt);
      }
      return {
        async generateContent() {
          if (isJsonDraft) {
            return { response: { functionCalls: () => [], text: () => '{}' } };
          }
          roundTurn2 += 1;
          if (roundTurn2 === 1) {
            return {
              response: {
                functionCalls: () => [
                  {
                    name: 'Consultar_produtos_cardapio',
                    args: { termo_busca: 'Plus Salada' }
                  }
                ],
                text: () => ''
              }
            };
          }
          return {
            response: {
              functionCalls: () => [],
              text: () =>
                'Feliz Ano Novo para você também, Marco! 🥂 O nosso *Plus Salada Especial* (hambúrguer artesanal 180g, queijo prato, alface, tomate e maionese da casa) custa *R$ 34,90*. Esperamos você na volta!'
            }
          };
        }
      };
    }
  });

  const { db: dbTurn2 } = createFakeTenantDb({
    companySettings: {
      nome_ia: 'Burguer Plus',
      gfood_store_id: STORE_ID,
      ai_period_notice: activePeriodCfg
    },
    activeMessages: [
      {
        id: 'm1',
        sender_type: 'client',
        direction: 'inbound',
        text_content: 'Oi boa noite, tão abertos hoje?',
        timestamp: new Date(Date.now() - 60_000).toISOString()
      },
      {
        id: 'm2',
        sender_type: 'bot',
        direction: 'outgoing',
        text_content: reply1,
        timestamp: new Date(Date.now() - 45_000).toISOString()
      },
      {
        id: 'm3',
        sender_type: 'client',
        direction: 'inbound',
        text_content: 'Feliz ano novo! Quanto tá o Plus Salada no cardápio?',
        timestamp: new Date().toISOString()
      }
    ]
  });

  let capturedSessionCtx2 = null;
  const reply2 = await AutomationWorker.generateResponse({
    tenantId: TENANT_ID,
    instanceId: 'simulador',
    conversationId: CONV_ID,
    contactId: CONTACT_ID,
    jid: CLIENT_JID,
    textMessage: 'Feliz ano novo! Quanto tá o Plus Salada no cardápio?',
    botSettings: {
      id: 'bot-menu',
      name: 'Luna Menu',
      is_simulation: true,
      endpoints: ['cardapio']
    },
    supabaseClient: dbTurn2,
    onSessionContext: (ctx) => {
      capturedSessionCtx2 = ctx;
      for (const h of ctx.toolExecutionHistory || []) {
        executedTools.push(h);
      }
    }
  });

  const sysPromptTurn2 = capturedSystemInstructions[1];
  assert.match(sysPromptTurn2, /INTELIGÊNCIA CONVERSACIONAL ANTI-REPETIÇÃO/);
  assert.match(sysPromptTurn2, /PROIBIDO REPETIR O COMUNICADO COMPLETO COMO DISCO ARRANHADO/);
  assert.match(reply2, /34,90/);
  assert.equal(
    executedTools.some((entry) => entry.toolName === 'Consultar_produtos_cardapio'),
    true,
    'Ferramentas de leitura de cardápio continuam ativas durante o recesso para tirar dúvidas contextuais'
  );

  // --- TURNO 3 (SCHEDULED): start_at no futuro -> período INATIVO, mantém horário habitual / ANextOpening ---
  const scheduledPeriodCfg = buildRecessNotice({
    start_at: '2098-12-28T21:00:00-03:00',
    end_at: '2099-01-04T11:00:00-03:00'
  });
  const { db: dbScheduled } = createFakeTenantDb({
    companySettings: {
      nome_ia: 'Burguer Plus',
      gfood_store_id: STORE_ID,
      ai_period_notice: scheduledPeriodCfg
    }
  });
  await AutomationWorker.generateResponse({
    tenantId: TENANT_ID,
    instanceId: 'simulador',
    conversationId: 'conv-scheduled-only',
    contactId: CONTACT_ID,
    jid: CLIENT_JID,
    textMessage: 'Oi boa noite!',
    botSettings: {
      id: 'bot-recepcao',
      name: 'Luna Recepção',
      is_simulation: true,
      endpoints: []
    },
    supabaseClient: dbScheduled
  });
  const sysPromptScheduled = capturedSystemInstructions[capturedSystemInstructions.length - 1];
  assert.equal(
    sysPromptScheduled.includes('RECADO / PAUSA PROGRAMADA POR PERÍODO DA EMPRESA — DIRETRIZ SOBERANA'),
    false,
    'Período apenas agendado (now < start_at) não deve injetar diretriz de recesso antes da hora'
  );
  assert.equal(
    sysPromptScheduled.includes('Abre segunda-feira às 18:00'),
    true,
    'Enquanto agendado no futuro, mantém o comportamento normal da loja'
  );
});

test('4. Firewall & Ferramentas de Pedido/PIX: bloqueia Enviar_pedido_gastrofood, Iniciar_transacao_pix, Alterar_pagamento_pedido_pendente, Criar_pedido_totem e Verificar_horario_loja_gastrofood', async (t) => {
  resetGastrofoodFirewallStateForTests();
  const origGetGenAI = AutomationWorker.getGenAI;
  const origFetch = globalThis.fetch;

  let externalOrderEndpointHit = false;
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes('FinalizeOrder') || u.includes('PagamentoPix') || u.includes('/orders')) {
      externalOrderEndpointHit = true;
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({ result: true, AMsg: 'Loja aberta!' })
    };
  };

  t.after(() => {
    AutomationWorker.getGenAI = origGetGenAI;
    globalThis.fetch = origFetch;
    resetGastrofoodFirewallStateForTests();
  });

  const activePeriodCfg = buildRecessNotice({
    start_at: '2026-01-01T00:00:00-03:00',
    end_at: '2099-01-04T11:00:00-03:00'
  });

  // 4A. enforceGastrofoodPreOrderFirewall bloqueia mesmo com skipStoreOpenCheck: true
  const fwBlock = await enforceGastrofoodPreOrderFirewall({
    tenantId: TENANT_ID,
    conversationId: CONV_ID,
    companySettings: {
      gfood_store_id: STORE_ID,
      ai_period_notice: activePeriodCfg
    },
    contactInfo: { phone: '5511975960999' },
    finalPayload: { jsOrder: { fkStore: STORE_ID, items: [{ code: '101', amount: 1, price: 34.9 }] } },
    skipStoreOpenCheck: true,
    skipAvailabilityCheck: true
  });

  assert.equal(fwBlock.action, 'block');
  assert.equal(fwBlock.reason, 'period_notice_active');
  assert.equal(fwBlock.toolResult.bloqueado_loja_fechada, true);
  assert.equal(fwBlock.toolResult.bloqueado_recesso_programado, true);
  assert.equal(fwBlock.toolResult.proxima_abertura, '04/01/2099 às 11:00');

  // 4B. Verifica todas as tools dentro de generateResponse
  let round = 0;
  AutomationWorker.getGenAI = () => ({
    getGenerativeModel(cfg) {
      const isJsonDraft = cfg?.generationConfig?.responseMimeType === 'application/json';
      return {
        async generateContent() {
          if (isJsonDraft) {
            return { response: { functionCalls: () => [], text: () => '{}' } };
          }
          round += 1;
          if (round === 1) {
            return {
              response: {
                functionCalls: () => [
                  { name: 'Verificar_horario_loja_gastrofood', args: {} },
                  {
                    name: 'Enviar_pedido_gastrofood',
                    args: {
                      payload_pedido: {
                        jsOrder: { fkStore: STORE_ID, items: [{ code: '101', amount: 1, price: 34.9 }] }
                      }
                    }
                  },
                  {
                    name: 'Iniciar_transacao_pix',
                    args: { id_pedido: 'B7D7ADDD-AC17-4F63-994B-072BE6CE48D4' }
                  },
                  {
                    name: 'Alterar_pagamento_pedido_pendente',
                    args: { nova_forma_pagamento: 'Dinheiro' }
                  }
                ],
                text: () => ''
              }
            };
          }
          return {
            response: {
              functionCalls: () => [],
              text: () => 'No momento estamos em recesso e os pedidos reabrem em 04/01/2099 às 11:00!'
            }
          };
        }
      };
    }
  });

  const { db } = createFakeTenantDb({
    companySettings: {
      nome_ia: 'Burguer Plus',
      gfood_store_id: STORE_ID,
      ai_period_notice: activePeriodCfg
    }
  });

  let toolHist = [];
  await AutomationWorker.generateResponse({
    tenantId: TENANT_ID,
    instanceId: 'simulador',
    conversationId: CONV_ID,
    contactId: CONTACT_ID,
    jid: CLIENT_JID,
    textMessage: 'Lança um Plus Salada no Pix pra mim agora',
    botSettings: {
      id: 'bot-pedido',
      name: 'Luna Pedido',
      is_simulation: true,
      endpoints: ['cardapio', 'pedido', 'pix']
    },
    supabaseClient: db,
    onSessionContext: (ctx) => {
      toolHist = ctx.toolExecutionHistory || [];
    }
  });

  assert.equal(externalOrderEndpointHit, false, 'Nenhuma API externa de pedido/PIX deve ser acionada durante recesso');

  const horarioTool = toolHist.find((h) => h.toolName === 'Verificar_horario_loja_gastrofood');
  assert.equal(horarioTool?.result?.aberta, false);
  assert.equal(horarioTool?.result?.em_recesso_programado, true);
  assert.equal(horarioTool?.result?.proxima_abertura, '04/01/2099 às 11:00');

  for (const blockedToolName of [
    'Enviar_pedido_gastrofood',
    'Iniciar_transacao_pix',
    'Alterar_pagamento_pedido_pendente'
  ]) {
    const entry = toolHist.find((h) => h.toolName === blockedToolName);
    assert.ok(entry, `Esperava registro da tool ${blockedToolName}`);
    assert.equal(entry.result.bloqueado_recesso_programado, true, `${blockedToolName} deve bloquear por recesso`);
    assert.equal(entry.result.proxima_abertura, '04/01/2099 às 11:00');
  }

  // 4C. Criar_pedido_totem também é bloqueado e suprime autoatendimento 24/7 quando recesso está ativo
  let totemRound = 0;
  let totemSysPrompt = '';
  AutomationWorker.getGenAI = () => ({
    getGenerativeModel(cfg) {
      const isJsonDraft = cfg?.generationConfig?.responseMimeType === 'application/json';
      if (!isJsonDraft) {
        totemSysPrompt = typeof cfg?.systemInstruction === 'string'
          ? cfg.systemInstruction
          : (cfg?.systemInstruction?.parts?.[0]?.text || '');
      }
      return {
        async generateContent() {
          if (isJsonDraft) return { response: { functionCalls: () => [], text: () => '{}' } };
          totemRound += 1;
          if (totemRound === 1) {
            return {
              response: {
                functionCalls: () => [
                  {
                    name: 'Criar_pedido_totem',
                    args: {
                      nome: 'Empresa Teste',
                      email: 'teste@empresa.com',
                      whatsapp: '11975960999',
                      cep: '06754160',
                      rua: 'Rua Teste',
                      numero: '100',
                      bairro: 'Centro',
                      cidade: 'Taboão da Serra',
                      estado: 'SP',
                      modelo: 'piso',
                      metodo_pagamento: 'pix'
                    }
                  }
                ],
                text: () => ''
              }
            };
          }
          return {
            response: {
              functionCalls: () => [],
              text: () => 'Nosso faturamento de pedidos retorna em 04/01/2099 às 11:00!'
            }
          };
        }
      };
    }
  });

  const { db: totemDb } = createFakeTenantDb({
    companyName: 'X-Point Soluções',
    companySettings: {
      nome_ia: 'X-Point Totem Pro',
      businessCategory: 'technology_b2b',
      totem_site_url: 'https://totem.xpointsolucoes.com.br',
      ai_period_notice: activePeriodCfg
    }
  });

  let totemTools = [];
  await AutomationWorker.generateResponse({
    tenantId: TENANT_ID,
    instanceId: 'simulador',
    conversationId: 'conv-totem-recess',
    contactId: CONTACT_ID,
    jid: CLIENT_JID,
    textMessage: 'Quero fechar o pedido do Totem Piso no PIX agora',
    botSettings: {
      id: 'bot-totem',
      name: 'SDR Totem Pro',
      is_simulation: true,
      endpoints: ['totem_pro']
    },
    supabaseClient: totemDb,
    onSessionContext: (ctx) => {
      totemTools = ctx.toolExecutionHistory || [];
    }
  });

  assert.equal(totemSysPrompt.includes('NUNCA diga que a empresa está fechada'), false);
  const totemOrderEntry = totemTools.find((h) => h.toolName === 'Criar_pedido_totem');
  assert.equal(totemOrderEntry?.result?.bloqueado_recesso_programado, true);
});

test('5. Caso Marco Antonio (Vision Screenshot de Checkout Fechado / error.message catch): não escala falso bug para humano, mas permite escalonamento se cliente pedir atendente', async (t) => {
  const origGetGenAI = AutomationWorker.getGenAI;
  t.after(() => {
    AutomationWorker.getGenAI = origGetGenAI;
  });

  const marcoVisionText =
    '[Legenda da imagem]: "Tentei pedir no link e apareceu isso"\n' +
    '[Imagem enviada pelo Cliente — Análise Visual (Gemini Vision)]: Captura de tela do cardápio digital da Burguer Plus no celular mostrando o carrinho com 2 hambúrgueres e um alerta popup vermelho escrito "error.message catch / Estabelecimento fechado no momento" ao clicar em Finalizar Pedido.';

  assert.equal(
    isClosedCheckoutOrSiteErrorDuringPeriodNotice({
      textMessage: marcoVisionText,
      motivo: 'Erro técnico error.message catch no site'
    }),
    true
  );

  // Se o cliente pedir explicitamente para falar com atendente humano, NÃO bloqueia o escalonamento!
  assert.equal(
    isClosedCheckoutOrSiteErrorDuringPeriodNotice({
      textMessage: 'Deu erro no site, quero falar com um atendente humano por favor',
      motivo: 'cliente solicitou atendente'
    }),
    false
  );

  // Mesmo que o LLM tente chamar Escalar_humano por engano ao ver "error.message catch" no print do Marco Antonio,
  // o guard determinístico intercepta sem pausar a IA e orienta a explicar o recesso até 04/01!
  let round = 0;
  AutomationWorker.getGenAI = () => ({
    getGenerativeModel(cfg) {
      const isJsonDraft = cfg?.generationConfig?.responseMimeType === 'application/json';
      return {
        async generateContent() {
          if (isJsonDraft) {
            return { response: { functionCalls: () => [], text: () => '{}' } };
          }
          round += 1;
          if (round === 1) {
            return {
              response: {
                functionCalls: () => [
                  {
                    name: 'Escalar_humano',
                    args: {
                      motivo: 'Erro técnico error.message catch ao finalizar pedido no cardápio digital'
                    }
                  }
                ],
                text: () => ''
              }
            };
          }
          return {
            response: {
              functionCalls: () => [],
              text: () =>
                'Oi, Marco! Vi o print que você enviou do nosso cardápio digital 😊 Fique tranquilo, não é um defeito técnico na sua conta: o site está bloqueando novos pedidos porque estamos em *Recesso de Fim de Ano* e retornaremos no dia *04/01/2099 às 11:00*!'
            }
          };
        }
      };
    }
  });

  const activePeriodCfg = buildRecessNotice({
    start_at: '2026-01-01T00:00:00-03:00',
    end_at: '2099-01-04T11:00:00-03:00'
  });

  const { db, state } = createFakeTenantDb({
    companySettings: {
      nome_ia: 'Burguer Plus',
      gfood_store_id: STORE_ID,
      ai_period_notice: activePeriodCfg
    }
  });

  AutomationWorker.pendingHandoffConvs?.delete?.(CONV_ID);
  let toolHist = [];

  const reply = await AutomationWorker.generateResponse({
    tenantId: TENANT_ID,
    instanceId: 'simulador',
    conversationId: CONV_ID,
    contactId: CONTACT_ID,
    jid: CLIENT_JID,
    textMessage: marcoVisionText,
    botSettings: {
      id: 'bot-pedido',
      name: 'Luna Pedido',
      is_simulation: true,
      endpoints: ['cardapio', 'pedido']
    },
    supabaseClient: db,
    onSessionContext: (ctx) => {
      toolHist = ctx.toolExecutionHistory || [];
    }
  });

  const escalarCall = toolHist.find((h) => h.toolName === 'Escalar_humano');
  assert.equal(escalarCall?.result?.escalonamento_bloqueado_recesso_ativo, true);
  assert.equal(escalarCall?.result?.atendimento_mantido_ativo, true);
  assert.equal(Boolean(AutomationWorker.pendingHandoffConvs?.has?.(CONV_ID)), false);
  assert.equal(state.crmNotes.length, 0, 'Não deve criar nota CRM de falso bug/handoff');
  assert.match(reply, /04\/01\/2099 às 11:00/);
});

test('6. Supressão de ClosingSoonNudgeManager, OrderConfirmationFollowUpManager e suporte a generateContingencyResponse', async () => {
  const activePeriodCfg = buildRecessNotice({
    start_at: '2026-12-28T18:00:00-03:00',
    end_at: '2027-01-04T11:00:00-03:00'
  });
  const nowDuringRecess = new Date('2026-12-29T22:50:00-03:00'); // 10 min antes das 23:00 habituais

  const companySettings = {
    nome_ia: 'Burguer Plus',
    link_cardapio: 'https://www.burguerplus.com.br/loja/burguerplus',
    horarios_estrutura: {
      terca: { aberto: true, periodos: [{ inicio: '18:00', fim: '23:00' }] }
    },
    ai_period_notice: activePeriodCfg
  };

  // 6A. resolveTenantShiftClosingStatus retorna excluded ('period_notice_active')
  const closingStatus = await resolveTenantShiftClosingStatus({
    tenantId: TENANT_ID,
    companySettings,
    now: nowDuringRecess
  });
  assert.equal(closingStatus.applicable, false);
  assert.equal(closingStatus.source, 'period_notice_active');

  // 6B. ClosingSoonNudgeManager descarta candidato pré-registrado sem enviar mensagem de "última chamada"
  let nudgeSent = false;
  const { db: nudgeDb } = createFakeTenantDb({ companySettings });
  const nudgeMgr = new ClosingSoonNudgeManager({
    env: { IS_LOCAL_DEV: 'false', DISABLE_AUTO_START_SESSIONS: 'false' },
    supabase: nudgeDb,
    isInstanceAllowedForNodeFn: () => true,
    hasActiveSessionLeaseFn: async () => true,
    sendNudgeFn: async () => {
      nudgeSent = true;
      return { sent: true };
    }
  });
  const fakeCandidate = {
    tenantId: TENANT_ID,
    instanceId: INSTANCE_ID,
    conversationId: CONV_ID,
    contactId: CONTACT_ID,
    jid: CLIENT_JID,
    companySettings,
    lastClientAtMs: nowDuringRecess.getTime() - 5 * 60 * 1000
  };
  nudgeMgr.candidates.set(`${TENANT_ID}:${CONV_ID}`, fakeCandidate);
  const nudgeRes = await nudgeMgr.evaluateAndDispatchCandidate(fakeCandidate, { now: nowDuringRecess });
  assert.equal(nudgeRes.sent, false);
  assert.equal(nudgeSent, false);
  assert.equal(nudgeMgr.candidates.size, 0);

  // 6C. detectLaunchReadyOrderSummary & OrderConfirmationFollowUpManager abortam com 'period_notice_active'
  const summaryDetect = detectLaunchReadyOrderSummary({
    responseText:
      '📋 *Resumo do seu Pedido*\n• 1x Plus Salada — R$ 34,90\n📍 Endereço de entrega: Rua das Flores, 123\n🛵 Taxa de entrega: R$ 6,00\n💳 Forma de pagamento: Pix\n💰 Total: R$ 40,90\n\nPosso confirmar o envio do seu pedido?',
    companySettings,
    isStoreClosed: false,
    hasVerifiedCustomer: true,
    hasVerifiedDeliveryQuote: true
  });
  assert.equal(summaryDetect.ready, false);
  assert.equal(summaryDetect.reason, 'period_notice_active');

  const FollowUpManagerClass =
    orderFollowUpModule.OrderConfirmationFollowUpManager ||
    orderFollowUpModule.default?.constructor;
  if (typeof FollowUpManagerClass === 'function') {
    const { db } = createFakeTenantDb({ companySettings });
    const followMgr = new FollowUpManagerClass({
      supabase: db,
      automationWorker: { turnCoordinator: { runSerialized: (_id, fn) => fn() } }
    });
    followMgr.registerCandidate({
      tenantId: TENANT_ID,
      conversationId: CONV_ID,
      contactId: CONTACT_ID,
      instanceId: INSTANCE_ID,
      jid: CLIENT_JID,
      phone: '5511975960999',
      customerName: 'Marco Antonio',
      summaryText: 'Resumo do Pedido',
      summaryTimestampMs: nowDuringRecess.getTime() - 4 * 60 * 1000,
      paymentKind: 'pix'
    });
    const sweepOutcome = await followMgr.runSweepOnce({
      nowMs: nowDuringRecess.getTime(),
      forceRun: true
    });
    assert.equal(sweepOutcome.remindersSent, 0);
    assert.equal(sweepOutcome.results[0]?.reason, 'period_notice_active');
    assert.equal(followMgr.candidates.size, 0);
  }

  // 6D. generateContingencyResponse respeita o recesso ativo (sem convidar pedido imediato)
  const activeRuntimeRecess = buildRecessNotice({
    start_at: '2026-01-01T00:00:00-03:00',
    end_at: '2099-01-04T11:00:00-03:00'
  });
  const { db: contingencyDb } = createFakeTenantDb({
    companySettings: {
      ...companySettings,
      ai_period_notice: activeRuntimeRecess
    },
    activeMessages: []
  });

  const contingencyReply1 = await AutomationWorker.generateContingencyResponse({
    textMessage: 'Quero fazer um pedido agora',
    companySettings: {
      ...companySettings,
      ai_period_notice: activeRuntimeRecess
    },
    companyName: 'Burguer Plus',
    conversationId: 'conv-contingency-recess-1',
    tenantId: TENANT_ID,
    supabaseClient: contingencyDb
  });
  assert.match(contingencyReply1, /recesso/i);
  assert.match(contingencyReply1, /04\/01/);
});

test('7. SnoozeManager auto-unpause em <= 30s após end_at + invalidação de caches em PUT /api/v1/companies/:id/settings', async (t) => {
  const companiesTable = new Map([
    [
      'tenant-expired',
      {
        id: 'tenant-expired',
        name: 'Loja Retornando do Recesso',
        settings: {
          gfood_store_id: STORE_ID,
          inbox_ai_overrides: { 'inst-1': true },
          ai_period_notice: buildRecessNotice({
            enabled: true,
            start_at: '2026-12-28T21:00:00-03:00',
            end_at: '2027-01-04T11:00:00-03:00'
          })
        }
      }
    ],
    [
      'tenant-still-active',
      {
        id: 'tenant-still-active',
        name: 'Loja Ainda em Férias',
        settings: {
          ai_period_notice: buildRecessNotice({
            enabled: true,
            preset: 'ferias',
            title: 'Férias de Janeiro',
            start_at: '2026-12-28T21:00:00-03:00',
            end_at: '2027-01-15T18:00:00-03:00'
          })
        }
      }
    ]
  ]);

  let containsCalledWith = null;
  const mockSnoozeDb = {
    from(table) {
      assert.equal(table, 'companies');
      let targetId = null;
      let pendingPatch = null;
      const chain = {
        select() {
          return chain;
        },
        contains(col, filterObj) {
          containsCalledWith = { col, filterObj };
          const enabledRows = [...companiesTable.values()]
            .filter((r) => r.settings?.ai_period_notice?.enabled === true)
            .map((r) => structuredClone(r));
          return Promise.resolve({ data: enabledRows, error: null });
        },
        update(patch) {
          pendingPatch = patch;
          return chain;
        },
        eq(col, val) {
          if (col === 'id') targetId = val;
          if (pendingPatch && targetId && companiesTable.has(targetId)) {
            const prev = companiesTable.get(targetId);
            companiesTable.set(targetId, {
              ...prev,
              ...structuredClone(pendingPatch)
            });
          }
          return chain;
        },
        maybeSingle() {
          const row = targetId ? companiesTable.get(targetId) : null;
          return Promise.resolve({ data: row ? structuredClone(row) : null, error: null });
        }
      };
      return chain;
    }
  };

  const snoozeMgr = new SnoozeManager({ supabase: mockSnoozeDb });
  const nowAfterJan4 = '2027-01-04T11:00:05-03:00'; // 5s após end_at de tenant-expired
  const sweepResult = await snoozeMgr.checkExpiredCompanyPeriodNotices(nowAfterJan4);

  assert.deepEqual(containsCalledWith, {
    col: 'settings',
    filterObj: { ai_period_notice: { enabled: true } }
  });
  assert.equal(sweepResult.checked, 2);
  assert.equal(sweepResult.expired, 1);

  const expiredTenantRow = companiesTable.get('tenant-expired');
  assert.equal(expiredTenantRow.settings.ai_period_notice.enabled, false);
  assert.equal(
    expiredTenantRow.settings.ai_period_notice.auto_unpaused_at,
    new Date(nowAfterJan4).toISOString()
  );
  // Preservou intactas todas as demais chaves de companies.settings!
  assert.equal(expiredTenantRow.settings.gfood_store_id, STORE_ID);
  assert.deepEqual(expiredTenantRow.settings.inbox_ai_overrides, { 'inst-1': true });

  // Tenant ainda dentro da janela permanece ativo!
  const stillActiveRow = companiesTable.get('tenant-still-active');
  assert.equal(stillActiveRow.settings.ai_period_notice.enabled, true);
  assert.equal(stillActiveRow.settings.ai_period_notice.auto_unpaused_at ?? null, null);

  // Idempotência: rodar o sweep novamente não re-atualiza o que já foi despausado
  const secondSweep = await snoozeMgr.checkExpiredCompanyPeriodNotices(nowAfterJan4);
  assert.equal(secondSweep.expired, 0);

  // Teste da rota PUT /api/v1/companies/:id/settings invalidando ticketAutoResolveMgr + EventProcessor.tenantAiConfigCache
  let invalidatedTicketTenant = null;
  const fakeEventProcessorClass = {
    tenantAiConfigCache: new Map([['tenant-expired', { timestamp: Date.now() }]])
  };

  const prevMasterSecret = process.env.INTERNAL_MASTER_API_KEY;
  process.env.INTERNAL_MASTER_API_KEY = 'test-master-secret-period-notice';
  t.after(() => {
    if (prevMasterSecret === undefined) delete process.env.INTERNAL_MASTER_API_KEY;
    else process.env.INTERNAL_MASTER_API_KEY = prevMasterSecret;
  });

  const routeDb = {
    from(table) {
      if (table === 'tenants') {
        return {
          upsert: async () => ({ data: null, error: null }),
          select() {
            return this;
          },
          eq() {
            return this;
          },
          maybeSingle: async () => ({ data: { id: 'tenant-expired' }, error: null })
        };
      }
      let pendingUpdate = null;
      const chain = {
        select() {
          return chain;
        },
        update(patch) {
          pendingUpdate = patch;
          return chain;
        },
        eq(_, idVal) {
          if (pendingUpdate && companiesTable.has(idVal)) {
            const cur = companiesTable.get(idVal);
            companiesTable.set(idVal, { ...cur, ...structuredClone(pendingUpdate) });
          }
          return chain;
        },
        maybeSingle: async () => ({
          data: structuredClone(companiesTable.get('tenant-expired')),
          error: null
        })
      };
      return chain;
    }
  };

  const app = express();
  app.use(express.json());
  app.use(
    '/api',
    createCompanyAndCardapioRouter({
      supabaseClient: routeDb,
      ticketAutoResolveMgr: {
        invalidateTenantCache(id) {
          invalidatedTicketTenant = id;
        }
      },
      eventProcessorClass: fakeEventProcessorClass
    })
  );

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    server.closeAllConnections();
    return new Promise((resolve) => server.close(resolve));
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  const putRes = await fetch(`${baseUrl}/api/v1/companies/tenant-expired/settings`, {
    method: 'PUT',
    headers: {
      'content-type': 'application/json',
      'x-api-key': 'test-master-secret-period-notice'
    },
    body: JSON.stringify({
      settings: {
        ai_period_notice: buildRecessNotice({
          enabled: true,
          title: 'Feriado Municipal'
        })
      }
    })
  });

  assert.equal(putRes.status, 200);
  const putBody = await putRes.json();
  assert.equal(putBody.ok, true);
  assert.equal(putBody.settings.ai_period_notice.enabled, true);
  assert.equal(putBody.settings.ai_period_notice.title, 'Feriado Municipal');
  assert.equal(invalidatedTicketTenant, 'tenant-expired');
  assert.equal(fakeEventProcessorClass.tenantAiConfigCache.has('tenant-expired'), false);
});

test('8. Cross-Stack E2E Contract Parity: Frontend aiPeriodNotice.ts (recesso 04/01/2027) -> PUT /settings & DB -> Backend Evaluator + Order Firewall + Sovereign Prompt -> SnoozeManager Auto-Unpause -> Frontend Re-Hydration', async (t) => {
  resetGastrofoodFirewallStateForTests();
  const frontendMod = await import('../../src/utils/aiPeriodNotice.ts');

  // 8A. Gera rascunho oficial do Frontend ("Recesso" com retorno em 04/01/2027 às 11:00 -03:00)
  const operatorOpenModalNowMs = Date.parse('2026-12-28T21:15:00-03:00');
  const frontendDraft = frontendMod.buildPresetPeriodNoticeDraft('recesso', null, operatorOpenModalNowMs);

  // Simula operador agendando início em 31/12/2026 18:00 e retorno em 04/01/2027 11:00 no <input type="datetime-local" />
  const modalPayload = {
    enabled: Boolean(frontendDraft.enabled),
    preset: frontendDraft.preset,
    title: frontendDraft.title.trim(),
    start_at: frontendMod.saoPauloDatetimeLocalInputToIso('2026-12-31T18:00'),
    end_at: frontendMod.saoPauloDatetimeLocalInputToIso(
      frontendMod.isoToSaoPauloDatetimeLocalInput(frontendDraft.end_at)
    ),
    message: frontendDraft.message.trim(),
    block_orders: Boolean(frontendDraft.block_orders),
    keep_contextual_ai: Boolean(frontendDraft.keep_contextual_ai),
    updated_by: 'Ronaldo Clemente',
    updated_at: new Date(operatorOpenModalNowMs).toISOString(),
    auto_unpaused_at: null
  };

  assert.deepEqual(
    Object.keys(modalPayload).sort(),
    [
      'auto_unpaused_at',
      'block_orders',
      'enabled',
      'end_at',
      'keep_contextual_ai',
      'message',
      'preset',
      'start_at',
      'title',
      'updated_at',
      'updated_by'
    ]
  );
  assert.equal(modalPayload.start_at, '2026-12-31T18:00:00-03:00');
  assert.equal(modalPayload.end_at, '2027-01-04T11:00:00-03:00');
  assert.equal(frontendMod.validateAiPeriodNoticeConfig(modalPayload, operatorOpenModalNowMs).valid, true);

  // 8B. Persiste via PUT /api/v1/companies/:id/settings (mesmo fallback de persistCompanySettingsPatch)
  // preservando chaves concorrentes em companies.settings
  const prevMasterSecret = process.env.INTERNAL_MASTER_API_KEY;
  process.env.INTERNAL_MASTER_API_KEY = 'test-cross-stack-period-notice';
  t.after(() => {
    if (prevMasterSecret === undefined) delete process.env.INTERNAL_MASTER_API_KEY;
    else process.env.INTERNAL_MASTER_API_KEY = prevMasterSecret;
    resetGastrofoodFirewallStateForTests();
  });

  const sharedCompaniesDb = new Map([
    [
      TENANT_ID,
      {
        id: TENANT_ID,
        name: 'Burguer Plus',
        settings: {
          gfood_store_id: STORE_ID,
          inbox_ai_overrides: { [INSTANCE_ID]: true },
          ticket_auto_resolve: { enabled: true, timeout_minutes: 15 }
        }
      }
    ]
  ]);

  const sharedSupabase = {
    from(table) {
      if (table === 'tenants') {
        return {
          upsert: async () => ({ data: null, error: null }),
          select() {
            return this;
          },
          eq() {
            return this;
          },
          maybeSingle: async () => ({ data: { id: TENANT_ID }, error: null })
        };
      }
      assert.equal(table, 'companies');
      let targetId = null;
      let pendingUpdate = null;
      const chain = {
        select() {
          return chain;
        },
        contains() {
          const rows = [...sharedCompaniesDb.values()]
            .filter((r) => r.settings?.ai_period_notice?.enabled === true)
            .map((r) => structuredClone(r));
          return Promise.resolve({ data: rows, error: null });
        },
        update(patch) {
          pendingUpdate = patch;
          return chain;
        },
        eq(col, val) {
          if (col === 'id') targetId = val;
          if (pendingUpdate && targetId && sharedCompaniesDb.has(targetId)) {
            const cur = sharedCompaniesDb.get(targetId);
            sharedCompaniesDb.set(targetId, { ...cur, ...structuredClone(pendingUpdate) });
          }
          return chain;
        },
        maybeSingle: async () => {
          const row = targetId ? sharedCompaniesDb.get(targetId) : null;
          return { data: row ? structuredClone(row) : null, error: null };
        }
      };
      return chain;
    }
  };

  const app = express();
  app.use(express.json());
  app.use('/api', createCompanyAndCardapioRouter({ supabaseClient: sharedSupabase }));
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    server.closeAllConnections();
    return new Promise((resolve) => server.close(resolve));
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  const saveResp = await fetch(`${baseUrl}/api/v1/companies/${TENANT_ID}/settings`, {
    method: 'PUT',
    headers: {
      'content-type': 'application/json',
      'x-api-key': 'test-cross-stack-period-notice'
    },
    body: JSON.stringify({ settings: { ai_period_notice: modalPayload } })
  });
  assert.equal(saveResp.status, 200);
  const saveBody = await saveResp.json();
  assert.equal(saveBody.ok, true);
  assert.deepEqual(saveBody.settings.ticket_auto_resolve, { enabled: true, timeout_minutes: 15 });
  assert.deepEqual(saveBody.settings.inbox_ai_overrides, { [INSTANCE_ID]: true });

  const persistedNotice = sharedCompaniesDb.get(TENANT_ID).settings.ai_period_notice;
  assert.deepEqual(persistedNotice, modalPayload);

  // 8C. Matriz 100% de Paridade Frontend <-> Backend em scheduled, active, expired e disabled
  const timelineProbes = [
    { label: 'scheduled (before start)', ms: Date.parse('2026-12-31T17:59:59.999-03:00'), expected: 'scheduled' },
    { label: 'active (exact start)', ms: Date.parse('2026-12-31T18:00:00-03:00'), expected: 'active' },
    { label: 'active (New Year mid-recess)', ms: Date.parse('2027-01-02T20:00:00-03:00'), expected: 'active' },
    { label: 'active (1ms before end)', ms: Date.parse('2027-01-04T10:59:59.999-03:00'), expected: 'active' },
    { label: 'expired (exact end_at 04/01/2027 11:00)', ms: Date.parse('2027-01-04T11:00:00-03:00'), expected: 'expired' }
  ];

  for (const probe of timelineProbes) {
    const feEval = frontendMod.evaluateAiPeriodNotice(persistedNotice, probe.ms);
    const beEval = evaluateAiPeriodNotice(persistedNotice, probe.ms);

    assert.equal(feEval.status, probe.expected, `FE status mismatch on ${probe.label}`);
    assert.equal(beEval.status, probe.expected, `BE status mismatch on ${probe.label}`);
    assert.equal(feEval.isActive, beEval.isActive, `isActive parity mismatch on ${probe.label}`);
    assert.equal(feEval.isScheduled, beEval.isScheduled, `isScheduled parity mismatch on ${probe.label}`);
    assert.equal(feEval.isExpired, beEval.isExpired, `isExpired parity mismatch on ${probe.label}`);
    assert.equal(feEval.startMs, beEval.startMs, `startMs parity mismatch on ${probe.label}`);
    assert.equal(feEval.endMs, beEval.endMs, `endMs parity mismatch on ${probe.label}`);
    assert.equal(feEval.returnLabel, '04/01/2027 às 11:00');
    assert.equal(beEval.formattedEndBr, '04/01/2027 às 11:00');
    assert.equal(feEval.endShortLabel, beEval.shortEndBr);
  }

  // Casos de borda / disabled devem concordar 100% entre Frontend e Backend
  const disabledEdgePayloads = [
    { ...persistedNotice, enabled: false },
    { ...persistedNotice, enabled: 'false' },
    { ...persistedNotice, message: '   ' },
    { ...persistedNotice, start_at: '' },
    { ...persistedNotice, start_at: '2027-01-05T12:00:00-03:00' },
    { ...persistedNotice, end_at: '2027-02-29T11:00:00-03:00' } // 2027 não é bissexto
  ];
  const midRecessMs = Date.parse('2027-01-02T20:00:00-03:00');
  for (const edgeCfg of disabledEdgePayloads) {
    const feEdge = frontendMod.evaluateAiPeriodNotice(edgeCfg, midRecessMs);
    const beEdge = evaluateAiPeriodNotice(edgeCfg, midRecessMs);
    assert.equal(feEdge.status, 'disabled');
    assert.equal(beEdge.status, 'disabled');
    assert.equal(feEdge.isActive, false);
    assert.equal(beEdge.isActive, false);
  }

  // Date-only "YYYY-MM-DD" também concorda entre Frontend e Backend em America/Sao_Paulo (-03:00)
  const dateOnlyCfg = {
    ...persistedNotice,
    start_at: '2026-12-31',
    end_at: '2027-01-04'
  };
  const feDateOnly = frontendMod.evaluateAiPeriodNotice(dateOnlyCfg, midRecessMs);
  const beDateOnly = evaluateAiPeriodNotice(dateOnlyCfg, midRecessMs);
  assert.equal(feDateOnly.status, 'active');
  assert.equal(beDateOnly.status, 'active');
  assert.equal(feDateOnly.startMs, beDateOnly.startMs);
  assert.equal(feDateOnly.endMs, beDateOnly.endMs);

  // 8D. Backend Firewall + Sovereign Prompt consumindo exatamente o payload gravado pelo Frontend
  const activeRuntimePayload = {
    ...persistedNotice,
    start_at: '2026-01-01T00:00:00-03:00',
    end_at: '2099-01-04T11:00:00-03:00'
  };
  const fwOutcome = await enforceGastrofoodPreOrderFirewall({
    tenantId: TENANT_ID,
    conversationId: CONV_ID,
    companySettings: {
      ...sharedCompaniesDb.get(TENANT_ID).settings,
      ai_period_notice: activeRuntimePayload
    },
    contactInfo: { phone: '5511975960999' },
    finalPayload: { jsOrder: { fkStore: STORE_ID, items: [{ code: '101', amount: 1, price: 34.9 }] } },
    skipStoreOpenCheck: true,
    skipAvailabilityCheck: true
  });
  assert.equal(fwOutcome.action, 'block');
  assert.equal(fwOutcome.reason, 'period_notice_active');
  assert.equal(fwOutcome.toolResult.proxima_abertura, '04/01/2099 às 11:00');
  assert.equal(fwOutcome.toolResult.mensagem_loja, modalPayload.message);

  const beActiveEval = evaluateAiPeriodNotice(persistedNotice, midRecessMs);
  const sovereignPrompt = buildAiPeriodNoticeSovereignPrompt({
    periodNotice: beActiveEval,
    alreadyAnnouncedInSession: false
  });
  assert.match(sovereignPrompt, /04\/01\/2027 às 11:00/);
  assert.ok(sovereignPrompt.includes(modalPayload.message));

  // 8E. SnoozeManager auto-unpause em 04/01/2027 11:00:05-03:00 -> re-hidratação no Frontend
  const snoozeMgr = new SnoozeManager({ supabase: sharedSupabase });
  const autoUnpauseWallClock = '2027-01-04T11:00:05-03:00';
  const sweepOutcome = await snoozeMgr.checkExpiredCompanyPeriodNotices(autoUnpauseWallClock);
  assert.equal(sweepOutcome.checked, 1);
  assert.equal(sweepOutcome.expired, 1);

  const dbAfterAutoUnpause = sharedCompaniesDb.get(TENANT_ID).settings.ai_period_notice;
  assert.equal(dbAfterAutoUnpause.enabled, false);
  assert.equal(dbAfterAutoUnpause.auto_unpaused_at, new Date(autoUnpauseWallClock).toISOString());
  assert.equal(dbAfterAutoUnpause.updated_by, 'Ronaldo Clemente');

  const feAfterAutoUnpause = frontendMod.evaluateAiPeriodNotice(
    dbAfterAutoUnpause,
    Date.parse(autoUnpauseWallClock)
  );
  const beAfterAutoUnpause = evaluateAiPeriodNotice(
    dbAfterAutoUnpause,
    Date.parse(autoUnpauseWallClock)
  );
  assert.equal(feAfterAutoUnpause.status, 'disabled');
  assert.equal(beAfterAutoUnpause.status, 'disabled');
  assert.equal(feAfterAutoUnpause.isActive, false);
  assert.equal(beAfterAutoUnpause.isActive, false);
  assert.equal(
    frontendMod.formatPeriodNoticeReturnLabel(feAfterAutoUnpause.config.auto_unpaused_at),
    '04/01/2027 às 11:00'
  );
});
