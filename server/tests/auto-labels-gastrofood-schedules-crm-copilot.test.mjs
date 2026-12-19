import test from 'node:test';
import assert from 'node:assert/strict';

import {
  computeDesiredContactAutoLabels,
  isManagedAutoLabelName,
  mergeContactTagsPreservingManual,
  syncCustomerAutoLabels,
  extractPdvOrderStatsFromMessages
} from '../src/automation-worker/contact-auto-labels.js';

import {
  formatGroupScheduleHumanSummary,
  evaluateGastrofoodGroupAvailability,
  buildGastrofoodCategorySchedulePromptSection
} from '../src/automation-worker/gastrofood-group-schedule.js';

import {
  executeCrmCopilotInteraction
} from '../src/api-gateway/crm-copilot.js';

test('Pillar 1 — computeDesiredContactAutoLabels & mergeContactTagsPreservingManual generate Super Cliente, order count, VIP, Alto Ticket and preserve manual tags', () => {
  // 0 pedidos -> nenhuma etiqueta automática de pedido
  assert.deepEqual(computeDesiredContactAutoLabels({ total_orders_count: 0 }), []);

  // 1 pedido -> "1 Pedido"
  const oneOrder = computeDesiredContactAutoLabels({ total_orders_count: 1, total_spent: 45 });
  assert.deepEqual(oneOrder.map(l => l.name), ['1 Pedido']);

  // 2 pedidos -> "Cliente Recorrente" + "2 Pedidos" + "Delivery"
  const twoOrders = computeDesiredContactAutoLabels({
    total_orders_count: 2,
    total_spent: 120,
    preferred_fulfillment: 'delivery'
  });
  assert.deepEqual(twoOrders.map(l => l.name), ['Cliente Recorrente', '2 Pedidos', 'Delivery']);

  // 5 pedidos + R$ 522 (caso real Cris da Burguer Plus) -> "Super Cliente" + "5 Pedidos" + "Alto Ticket" + "Delivery"
  const crisLabels = computeDesiredContactAutoLabels({
    total_orders_count: 5,
    total_spent: 522,
    preferred_fulfillment: 'delivery'
  });
  assert.deepEqual(
    crisLabels.map(l => l.name),
    ['Super Cliente', '5 Pedidos', 'Alto Ticket', 'Delivery']
  );

  // 12 pedidos -> inclui também "Cliente VIP"
  const vipLabels = computeDesiredContactAutoLabels({
    total_orders_count: 12,
    total_spent: 980,
    preferred_fulfillment: 'pickup'
  });
  assert.deepEqual(
    vipLabels.map(l => l.name),
    ['Super Cliente', 'Cliente VIP', '12 Pedidos', 'Alto Ticket', 'Retirada']
  );

  // Reconhecimento de etiquetas automáticas (com ou sem emoji) vs etiquetas manuais
  assert.equal(isManagedAutoLabelName('Super Cliente'), true);
});

test('Pillar 1b — extractPdvOrderStatsFromMessages parses real DataDivas/GastroFood PDV coupons, deduplicates resends, and classifies Delivery vs Retirada', () => {
  const sampleMsgs = [
    {
      id: 'm1',
      timestamp: '2026-12-19T00:42:29+00:00',
      text_content: '⭐*Segue seu pedido*⭐\r\n*Pedido N°*: 14436\r\n*Nome*: Cristina Barreto\r\n*End*: Rua Major Luís Da Fonseca, 211\r\n*Subtotal: R$ 123,00\r\n*Taxa de entrega: R$ 8,00\r\n*Total: R$ 131,00'
    },
    // Reenvio do mesmo pedido 14436 no mesmo dia não deve duplicar
    {
      id: 'm1-dup',
      timestamp: '2026-12-19T00:43:10+00:00',
      text_content: '⭐*Segue seu pedido*⭐\r\n*Pedido N°*: 14436\r\n*End*: Rua Major Luís Da Fonseca, 211\r\n*Total: R$ 131,00'
    },
    {
      id: 'm2',
      timestamp: '2026-12-19T00:16:37+00:00',
      text_content: '⭐ *Segue seu pedido* ⭐\r\n*Senha N°*: 3\r\n*RETIRADA NO BALCAO*\r\n*Total:* 60,00'
    },
    {
      id: 'm3',
      timestamp: '2026-12-18T23:15:08+00:00',
      text_content: '⭐*Segue seu pedido*⭐\r\n*Pedido N°*: 14434\r\n*End*: R. Jorge Jubran, 68\r\n*Subtotal: R$ 309,00\r\n*Taxa de entrega: R$ 12,00\r\n*Total: R$ 321,00'
    }
  ];

  const stats = extractPdvOrderStatsFromMessages(sampleMsgs);
  assert.equal(stats.ordersCount, 3);
  assert.equal(stats.totalSpent, 512);
  assert.equal(stats.deliveryCount, 2);
  assert.equal(stats.pickupCount, 1);
  assert.equal(stats.preferredFulfillment, 'delivery');
  assert.equal(stats.lastOrderAt, '2026-12-19T00:42:29+00:00');
});

test('Pillar 1c — tag preservation invariants', () => {
  assert.equal(isManagedAutoLabelName('Super Cliente'), true);
  assert.equal(isManagedAutoLabelName('⭐ Super Cliente'), true);
  assert.equal(isManagedAutoLabelName('1 Pedido'), true);
  assert.equal(isManagedAutoLabelName('14 Pedidos'), true);
  assert.equal(isManagedAutoLabelName('Falhamos!!!'), false);
  assert.equal(isManagedAutoLabelName('Atenção Problema'), false);

  // Evolução de 2 Pedidos -> 3 Pedidos: remove "2 Pedidos" e "Cliente Recorrente", mantém "Falhamos!!!" manual e aplica "Super Cliente" + "3 Pedidos"
  const tenantLabels = [
    { id: 'lbl-manual-falhamos', name: 'Falhamos!!!' },
    { id: 'lbl-auto-2p', name: '2 Pedidos' },
    { id: 'lbl-auto-rec', name: 'Cliente Recorrente' },
    { id: 'lbl-auto-super', name: 'Super Cliente' },
    { id: 'lbl-auto-3p', name: '3 Pedidos' }
  ];

  const mergedIds = mergeContactTagsPreservingManual({
    existingTagIds: ['lbl-manual-falhamos', 'lbl-auto-2p', 'lbl-auto-rec'],
    desiredLabelIds: ['lbl-auto-super', 'lbl-auto-3p'],
    tenantLabels
  });

  assert.deepEqual(mergedIds, ['lbl-manual-falhamos', 'lbl-auto-super', 'lbl-auto-3p']);
});

test('Pillar 1 — syncCustomerAutoLabels reuses existing tenant_labels (e.g. Super Cliente) and syncs contacts.tags + conversation_labels', async () => {
  const state = {
    tenantLabels: [
      { id: 'f94062c5-a378-48b9-b4f5-244a63ddd0f2', tenant_id: 't1', name: 'Super Cliente', color: 'bg-amber-500' },
      { id: 'aa4e7e4f-c524-4c8f-84ec-4130af8272e4', tenant_id: 't1', name: 'Falhamos!!!', color: 'bg-amber-500' },
      { id: 'old-3p-uuid', tenant_id: 't1', name: '3 Pedidos', color: 'bg-teal-500' }
    ],
    contactTags: ['aa4e7e4f-c524-4c8f-84ec-4130af8272e4', 'old-3p-uuid'],
    conversations: [{ id: 'conv-1', contact_id: 'c-1', tenant_id: 't1' }],
    convLabels: [{ conversation_id: 'conv-1', label_id: 'old-3p-uuid' }]
  };

  const mockSupabase = {
    from(table) {
      if (table === 'tenant_labels') {
        return {
          select() {
            return {
              eq() {
                return Promise.resolve({ data: [...state.tenantLabels], error: null });
              }
            };
          },
          insert(rows) {
            const created = rows.map((r, i) => ({
              id: `created-lbl-${i + 1}`,
              ...r
            }));
            state.tenantLabels.push(...created);
            return {
              select() {
                return Promise.resolve({ data: created, error: null });
              }
            };
          }
        };
      }
      if (table === 'contacts') {
        return {
          select() {
            return {
              eq() {
                return {
                  maybeSingle() {
                    return Promise.resolve({ data: { id: 'c-1', tags: [...state.contactTags] }, error: null });
                  }
                };
              }
            };
          },
          update(payload) {
            if (Array.isArray(payload.tags)) state.contactTags = [...payload.tags];
            return {
              eq() {
                return Promise.resolve({ error: null });
              }
            };
          }
        };
      }
      if (table === 'conversations') {
        return {
          select() {
            return {
              eq() {
                return {
                  eq() {
                    return Promise.resolve({ data: [...state.conversations], error: null });
                  }
                };
              }
            };
          }
        };
      }
      if (table === 'conversation_labels') {
        return {
          delete() {
            return {
              in(_col, ids) {
                state.convLabels = state.convLabels.filter(r => !ids.includes(r.conversation_id));
                return Promise.resolve({ error: null });
              }
            };
          },
          insert(rows) {
            state.convLabels.push(...rows);
            return Promise.resolve({ error: null });
          }
        };
      }
      throw new Error(`Unexpected table ${table}`);
    }
  };

  const res = await syncCustomerAutoLabels({
    supabase: mockSupabase,
    tenantId: 't1',
    contactId: 'c-1',
    existingTags: state.contactTags,
    customerProfile: {
      total_orders_count: 4,
      total_spent: 260,
      preferred_fulfillment: 'delivery'
    }
  });

  assert.equal(res.updated, true);
  // Reutilizou o UUID oficial já existente de "Super Cliente", removeu "3 Pedidos", manteve "Falhamos!!!" e criou "4 Pedidos" + "Delivery"
  assert.ok(state.contactTags.includes('aa4e7e4f-c524-4c8f-84ec-4130af8272e4'), 'preserves manual tag');
  assert.ok(state.contactTags.includes('f94062c5-a378-48b9-b4f5-244a63ddd0f2'), 'reuses existing Super Cliente');
  assert.ok(!state.contactTags.includes('old-3p-uuid'), 'replaces outdated 3 Pedidos');
  const assignedNames = state.contactTags.map(id => state.tenantLabels.find(l => l.id === id)?.name);
  assert.deepEqual(assignedNames, ['Falhamos!!!', 'Super Cliente', '4 Pedidos', 'Delivery']);
  assert.equal(state.convLabels.length, 4);
});

test('Pillar 2 — evaluateGastrofoodGroupAvailability detects BurguerPlus Refeições 22:00 cutoff at 22:28h and formats exact multi-tenant schedules', () => {
  const burguerPlusGroups = [
    {
      IdGrupo: '4E7B2DA5-14D8-4378-AD88-A4962D36DD86',
      Descricao: 'Lanches',
      SempreDisponivel: true,
      ListaDisponibilidade: []
    },
    {
      IdGrupo: '60466601-DFA7-495A-A08F-653AC38AF122',
      Descricao: 'Porções',
      SempreDisponivel: true,
      ListaDisponibilidade: []
    },
    {
      IdGrupo: '95B4EA39-1393-4356-91DB-68B2400D007E',
      Descricao: 'Refeições',
      SempreDisponivel: false,
      ListaDisponibilidade: [
        { Inicio: '08:00', Fim: '22:00', Turno: 1, FkDiaSemana: { IdDiaSemana: 1, Dia: 'SEGUNDA-FEIRA' } },
        { Inicio: '08:00', Fim: '22:00', Turno: 1, FkDiaSemana: { IdDiaSemana: 2, Dia: 'TERÇA-FEIRA' } },
        { Inicio: '08:00', Fim: '22:00', Turno: 1, FkDiaSemana: { IdDiaSemana: 3, Dia: 'QUARTA-FEIRA' } },
        { Inicio: '08:00', Fim: '22:00', Turno: 1, FkDiaSemana: { IdDiaSemana: 4, Dia: 'QUINTA-FEIRA' } },
        { Inicio: '08:00', Fim: '22:00', Turno: 1, FkDiaSemana: { IdDiaSemana: 5, Dia: 'SEXTA-FEIRA' } },
        { Inicio: '08:00', Fim: '22:00', Turno: 1, FkDiaSemana: { IdDiaSemana: 6, Dia: 'SÁBADO' } }
      ]
    },
    {
      IdGrupo: '50145DAD-6456-4D60-9E09-E3E6FF83A14B',
      Descricao: 'Café da Manha ',
      SempreDisponivel: false,
      ListaDisponibilidade: [
        { Inicio: '08:00', Fim: '16:00', Turno: 1, FkDiaSemana: { IdDiaSemana: 1, Dia: 'SEGUNDA-FEIRA' } },
        { Inicio: '08:00', Fim: '16:00', Turno: 1, FkDiaSemana: { IdDiaSemana: 2, Dia: 'TERÇA-FEIRA' } },
        { Inicio: '08:00', Fim: '16:00', Turno: 1, FkDiaSemana: { IdDiaSemana: 3, Dia: 'QUARTA-FEIRA' } },
        { Inicio: '08:00', Fim: '16:00', Turno: 1, FkDiaSemana: { IdDiaSemana: 4, Dia: 'QUINTA-FEIRA' } },
        { Inicio: '08:00', Fim: '16:00', Turno: 1, FkDiaSemana: { IdDiaSemana: 5, Dia: 'SEXTA-FEIRA' } }
      ]
    }
  ];

  assert.equal(
    formatGroupScheduleHumanSummary(burguerPlusGroups[2]),
    'Seg a Sáb das 08:00 às 22:00'
  );
  assert.equal(
    formatGroupScheduleHumanSummary(burguerPlusGroups[3]),
    'Seg a Sex das 08:00 às 16:00'
  );

  // Sexta-feira 18/12/2026 às 22:28 BRT (01:28 UTC de 19/12/2026) — exato horário do atendimento do José Fernandes!
  const friday2228Brt = new Date('2026-12-19T01:28:00.000Z');
  const evaluation = evaluateGastrofoodGroupAvailability({
    groups: burguerPlusGroups,
    liveAvailableGroupIds: new Set([
      '4e7b2da5-14d8-4378-ad88-a4962d36dd86',
      '60466601-dfa7-495a-a08f-653ac38af122'
    ]),
    nowDate: friday2228Brt
  });

  assert.deepEqual(
    evaluation.availableNow.map(g => g.name),
    ['Lanches', 'Porções']
  );
  assert.deepEqual(
    evaluation.unavailableNow.map(g => g.name),
    ['Refeições', 'Café da Manha']
  );

  const refeicoesEval = evaluation.byGroupId.get('95b4ea39-1393-4356-91db-68b2400d007e');
  assert.equal(refeicoesEval.availableNow, false);
  assert.match(refeicoesEval.reason, /22:00/);
  assert.match(refeicoesEval.scheduleSummary, /Seg a Sáb das 08:00 às 22:00/);

  const promptSection = buildGastrofoodCategorySchedulePromptSection(evaluation);
  assert.match(promptSection, /Refeições/);
  assert.match(promptSection, /08:00 às 22:00/);
  assert.match(promptSection, /Lanches, Porções/);
});

test('Pillar 3 — executeCrmCopilotInteraction teaches exclusive tenant RAG rules, launches order from history, and resumes paused attendance solely via contact_notes', async () => {
  const insertedNotes = [];
  const committedRagDocs = [];
  const launchedOrders = [];
  const resumedConvs = [];

  const mockDeps = {
    fetchContext: async () => ({
      contact: { id: 'c-jose', name: 'José Fernandes', phone: '5511989705274' },
      conversation: { id: 'conv-jose', instance_id: 'inst-iphone', status: 'open', ai_paused: true },
      company: { id: 't-burguer', name: 'Burguer Plus', settings: { gfood_store_id: '6D0187D9-E905-4479-AB15-B908F0222607' } },
      recentMessages: [
        { sender_type: 'client', text_content: 'Vê então 2 contra filé premium bem passada com arroz, feijão e fritas no pix' },
        { sender_type: 'client', text_content: 'Pode confirmar' }
      ],
      recentNotes: []
    }),
    persistCopilotReplyNote: async (note) => {
      insertedNotes.push(note);
      return { id: `note-${insertedNotes.length}`, ...note };
    },
    commitTenantRagRule: async (payload) => {
      committedRagDocs.push(payload);
      return { documentId: 'doc-rag-rules-1', chunksInserted: 2 };
    },
    launchOrderFromHistory: async (payload) => {
      launchedOrders.push(payload);
      return {
        ok: true,
        orderNumber: '14450',
        orderId: 'AABBCCDD-1111-2222-3333-444455556666',
        summary: '2x Contra Filé Premium (Bem passada, Arroz Branco, Feijão, Fritas) — Total R$ 81,00 (Pix)'
      };
    },
    resumePausedAttendance: async (payload) => {
      resumedConvs.push(payload);
      return { ok: true, customerMessageSent: true };
    }
  };

  // 1) Ensinar regra da casa para o RAG exclusivo do restaurante (via áudio transcrito + texto)
  const ragRes = await executeCrmCopilotInteraction({
    tenantId: 't-burguer',
    contactId: 'c-jose',
    conversationId: 'conv-jose',
    operatorName: 'Marcela',
    instructionText: 'Luna, grave na base de conhecimento que nossas refeições de jantar se encerram às 22h de segunda a sábado.',
    plannerFn: async () => ({
      actions: ['LEARN_RAG_RULE'],
      ragRules: [
        {
          title: 'Horário de Encerramento da Categoria Refeições (Jantar)',
          ruleMarkdown: 'As refeições e pratos executivos de jantar encerram-se pontualmente às 22h00 (atendimento de segunda a sábado das 08h00 às 22h00). Após as 22h00, oferecer hambúrgueres artesanais, combos, porções, sobremesas e bebidas.'
        }
      ],
      operatorReply: 'Regra salva com sucesso na Base RAG exclusiva da Burguer Plus!'
    }),
    deps: mockDeps
  });

  assert.equal(ragRes.ok, true);
  assert.equal(committedRagDocs.length, 1);
  assert.equal(committedRagDocs[0].tenantId, 't-burguer');
  assert.match(committedRagDocs[0].rules[0].ruleMarkdown, /22h00/);
  assert.equal(insertedNotes.length, 1);
  assert.equal(insertedNotes[0].createdByName, '🤖 Luna Copiloto IA');

  // 2) Pedir na Anotação CRM para lançar o pedido do histórico da conversa
  const orderRes = await executeCrmCopilotInteraction({
    tenantId: 't-burguer',
    contactId: 'c-jose',
    conversationId: 'conv-jose',
    operatorName: 'Marcela',
    instructionText: 'Lance o pedido do histórico da conversa do José no GastroFood.',
    plannerFn: async () => ({
      actions: ['LAUNCH_ORDER_FROM_HISTORY'],
      orderDirective: 'Lançar 2x Contra Filé Premium bem passada com arroz, feijão e fritas no Pix conforme confirmado pelo cliente.',
      operatorReply: 'Vou processar o lançamento do pedido a partir do histórico.'
    }),
    deps: mockDeps
  });

  assert.equal(orderRes.ok, true);
  assert.equal(launchedOrders.length, 1);
  assert.match(insertedNotes[1].content, /#14450/);

  // 3) Pedir na Anotação CRM para retomar atendimento pausado
  const resumeRes = await executeCrmCopilotInteraction({
    tenantId: 't-burguer',
    contactId: 'c-jose',
    conversationId: 'conv-jose',
    operatorName: 'Marcela',
    instructionText: 'Continue o atendimento que estava pausado e pergunte se ele quer ver os lanches artesanais.',
    plannerFn: async () => ({
      actions: ['RESUME_PAUSED_CONVERSATION'],
      resumeGuidance: 'Oferecer gentilmente a linha de hambúrgueres artesanais e combos disponíveis agora.',
      operatorReply: 'Atendimento despausado e retomado com o cliente!'
    }),
    deps: mockDeps
  });

  assert.equal(resumeRes.ok, true);
  assert.equal(resumedConvs.length, 1);
  assert.match(resumedConvs[0].guidance, /hambúrgueres artesanais/);
  assert.equal(insertedNotes.length, 3);
});
