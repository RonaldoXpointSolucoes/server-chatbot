import test from 'node:test';
import assert from 'node:assert/strict';

import {
  hasSessionGreetingAlreadySent,
  hasRecentConversationGreeting,
  stripRedundantSessionGreeting,
  shouldSuppressRedundantWelcomeTurn,
  detectDuplicateBotReply
} from '../src/automation-worker/turn-coordinator.js';
import { FlowEngine } from '../src/flow-runtime/index.js';
import { SnoozeManager } from '../src/snooze-manager.js';
import { AutomationWorker } from '../src/automation-worker/agent.js';

test('stripRedundantSessionGreeting removes multi-line greetings, pleasantries, welcomes, and bot re-introductions while keeping the real answer', () => {
  // Caso real Matheus (Burguer Plus): Luna Recepção já saudou e Luna Menu repetiu 3 parágrafos de saudação
  const matheusReply =
    'Boa noite, Matheus!\n\n' +
    'Tudo ótimo por aqui, e com você?\n\n' +
    'Seja muito bem-vindo à BURGUER PLUS! 😊🍔\n\n' +
    'Sim! Os preços do nosso cardápio digital são exatamente os mesmos praticados presencialmente aqui na loja.';

  const cleanedMatheus = stripRedundantSessionGreeting(matheusReply, {
    hasGreetingInCurrentSession: true
  });
  assert.equal(
    cleanedMatheus,
    'Sim! Os preços do nosso cardápio digital são exatamente os mesmos praticados presencialmente aqui na loja.'
  );

  // Caso real Renzo (Burguer Plus): re-apresentação redundante da Luna no turno 2
  const renzoReply =
    'Sou a Luna, do atendimento da BURGUER PLUS!\n\n' +
    'Pode mandar o seu pedido por aqui que já monto tudo certinho para você! 🍔';
  const cleanedRenzo = stripRedundantSessionGreeting(renzoReply, {
    hasGreetingInCurrentSession: true
  });
  assert.equal(
    cleanedRenzo,
    'Pode mandar o seu pedido por aqui que já monto tudo certinho para você! 🍔'
  );

  // Saudação inline no mesmo parágrafo com nome composto longo (> 90 chars)
  const inlineReply =
    'Boa tarde, Cleber Sousa Fernandes! Tudo bem por aí? Seja muito bem-vindo(a) à Burguer Plus! 🍔 Claro, o Combo Plus Burguer custa R$ 67,00.';
  const cleanedInline = stripRedundantSessionGreeting(inlineReply, {
    hasGreetingInCurrentSession: true
  });
  assert.equal(cleanedInline, 'Claro, o Combo Plus Burguer custa R$ 67,00.');
});

test('hasRecentConversationGreeting preserves greeting memory across quick Resolve clicks within 2 hours (Matheus bug)', () => {
  const nowMs = Date.parse('2026-12-04T21:11:06.000Z');
  const rawConversationMsgs = [
    {
      sender_type: 'client',
      direction: 'inbound',
      timestamp: '2026-12-04T21:09:41.000Z',
      text_content: 'Boa noite\nTudo bem ?'
    },
    {
      sender_type: 'bot',
      direction: 'outbound',
      timestamp: '2026-12-04T21:10:04.483Z',
      text_content: 'Boa noite, Matheus! Tudo ótimo por aqui, e com você? Seja muito bem-vindo à BURGUER PLUS! 🍔'
    },
    {
      sender_type: 'system',
      direction: 'outgoing',
      timestamp: '2026-12-04T21:10:10.605Z',
      text_content: '✅ Resolvido por Marcela dia 04/12/2026, 18:10:08'
    },
    {
      sender_type: 'client',
      direction: 'inbound',
      timestamp: '2026-12-04T21:11:05.000Z',
      text_content: 'Gostaria de saber se os preços do link são os mesmos de presencialmente'
    }
  ];

  assert.equal(hasRecentConversationGreeting(rawConversationMsgs, { nowMs }), true);
});

test('shouldSuppressRedundantWelcomeTurn suppresses duplicate welcome when customer only sent "Olá" and WhatsApp Business / Flow already greeted', () => {
  const nowMs = Date.parse('2026-12-10T22:09:28.000Z');
  const msgsWithPhoneAutoGreeting = [
    {
      sender_type: 'client',
      direction: 'inbound',
      timestamp: '2026-12-10T22:09:01.000Z',
      text_content: 'Olá'
    },
    {
      sender_type: 'human',
      direction: 'outbound',
      timestamp: '2026-12-10T22:09:03.000Z',
      text_content:
        'Olá, seja muito bem-vindo(a) à Burguer Plus! 😊\n\nAgradecemos pelo seu contato. Segue o link do nosso cardápio:\n\n🍔 https://burguerplus.com.br'
    }
  ];

  const sup1 = shouldSuppressRedundantWelcomeTurn({
    inboundText: 'Olá',
    candidateReplyText:
      'Boa noite! Seja muito bem-vindo(a) à Burguer Plus! 🍔 Confira nosso cardápio em https://www.burguerplus.com.br. Como posso te ajudar?',
    recentConversationMsgs: msgsWithPhoneAutoGreeting,
    nowMs
  });
  assert.equal(sup1.suppress, true);

  // Mas NUNCA suprime quando o cliente fez uma pergunta real junto com a saudação!
  const sup2 = shouldSuppressRedundantWelcomeTurn({
    inboundText: 'Olá, vocês entregam no Parque Assunção?',
    candidateReplyText: 'Sim! Entregamos no Parque Assunção com taxa a partir de R$ 5,00.',
    recentConversationMsgs: msgsWithPhoneAutoGreeting,
    nowMs
  });
  assert.equal(sup2.suppress, false);
});

test('detectDuplicateBotReply checks ALL recent outbound messages in window even when followed by a menu message', () => {
  const nowMs = Date.parse('2026-12-10T15:52:53.000Z');
  const recentMsgs = [
    {
      sender_type: 'bot',
      direction: 'outbound',
      timestamp: '2026-12-10T15:52:42.450Z',
      text_content: '🔥 OLÁ! SEJA BEM-VINDO AO CHURRAS JUAREZ! 🥩❤️'
    },
    {
      sender_type: 'bot',
      direction: 'outbound',
      timestamp: '2026-12-10T15:52:44.356Z',
      text_content: 'Como posso te ajudar hoje?\n*1* - Informações\n*2* - Falar com Atendente'
    }
  ];

  const dup = detectDuplicateBotReply({
    candidateText: '🔥 OLÁ! SEJA BEM-VINDO AO CHURRAS JUAREZ! 🥩❤️',
    activeSessionMsgs: recentMsgs,
    nowMs
  });
  assert.equal(dup.duplicate, true);
});

test('FlowEngine never re-triggers ALL welcome flow twice in active session, serializes concurrent inbound messages, and hands off terminal menu option "2 - Falar com Atendente"', async () => {
  const TENANT_ID = 'd09bf3c2-092f-4b55-895b-e674995a9267';
  const INST_ID = '831846e6-08f8-424c-9d9f-2a869f7be919';
  const CONV_ID = '42f340fa-ed77-4e90-9b89-462d6f0d6f86';
  const JID = '5511951492223@s.whatsapp.net';

  const dbState = {
    companies: [{ id: TENANT_ID, name: 'Churras Juarez', settings: {} }],
    tenants: [],
    contacts: [{ id: 'c-1', tenant_id: TENANT_ID, whatsapp_jid: JID, name: 'Cliente Juarez', phone: '5511951492223' }],
    conversations: [{ id: CONV_ID, tenant_id: TENANT_ID, status: 'bot', ai_paused: false }],
    flows: [
      {
        id: 'flow-juarez',
        tenant_id: TENANT_ID,
        name: 'Atendimento',
        trigger_rules: [{ type: 'ALL', value: '' }],
        active_version_id: 'ver-1',
        flow_versions: {
          edges: [{ id: 'e1', source: 'start-1', target: 'welcome-group-1' }],
          nodes: [
            { id: 'start-1', type: 'start', data: { label: 'Início' } },
            {
              id: 'welcome-group-1',
              type: 'typebot_group',
              data: {
                id: 'welcome-group-1',
                label: 'Boas-Vindas',
                blocks: [
                  {
                    id: 'b-1',
                    flowType: 'send_message',
                    text: '🔥 OLÁ! SEJA BEM-VINDO AO CHURRAS JUAREZ!'
                  },
                  {
                    id: 'b-2',
                    flowType: 'buttons',
                    text: 'Como posso te ajudar hoje?',
                    options: ['1 - Informações', '2 - Falar com Atendente', '3 - Outros']
                  }
                ]
              }
            }
          ]
        }
      }
    ],
    flow_versions: [],
    conversation_states: [],
    messages: [],
    execution_logs: []
  };
  dbState.flow_versions.push({
    id: 'ver-1',
    nodes: dbState.flows[0].flow_versions.nodes,
    edges: dbState.flows[0].flow_versions.edges
  });

  let idSeq = 1;
  const mockDb = {
    from(table) {
      const q = { op: 'select', filters: [], payload: null };
      const match = (rows) =>
        rows.filter((r) =>
          q.filters.every(([kind, col, val]) => {
            if (kind === 'eq') return r[col] === val;
            if (kind === 'in') return Array.isArray(val) && val.includes(r[col]);
            if (kind === 'not_null') return r[col] !== null && r[col] !== undefined;
            if (kind === 'gte') return String(r[col] || '') >= String(val);
            return true;
          })
        );
      const builder = {
        select: () => builder,
        insert: (p) => {
          q.op = 'insert';
          q.payload = Array.isArray(p) ? p : [p];
          return builder;
        },
        update: (p) => {
          q.op = 'update';
          q.payload = p;
          return builder;
        },
        eq: (c, v) => {
          q.filters.push(['eq', c, v]);
          return builder;
        },
        in: (c, v) => {
          q.filters.push(['in', c, v]);
          return builder;
        },
        gte: (c, v) => {
          q.filters.push(['gte', c, v]);
          return builder;
        },
        not: (c, op, v) => {
          if (op === 'is' && v === null) q.filters.push(['not_null', c, v]);
          return builder;
        },
        order: () => builder,
        limit: () => builder,
        maybeSingle: async () => {
          const res = await builder;
          return { data: Array.isArray(res.data) ? res.data[0] || null : res.data, error: null };
        },
        single: async () => {
          const res = await builder;
          return { data: Array.isArray(res.data) ? res.data[0] || null : res.data, error: null };
        },
        then(resolve, reject) {
          if (q.op === 'insert') {
            const now = new Date().toISOString();
            const created = q.payload.map((item) => ({
              id: item.id || `id-${idSeq++}`,
              created_at: item.created_at || now,
              updated_at: item.updated_at || now,
              ...item
            }));
            dbState[table].push(...created);
            return Promise.resolve({ data: created, error: null }).then(resolve, reject);
          }
          if (q.op === 'update') {
            const matched = match(dbState[table] || []);
            const now = new Date().toISOString();
            for (const row of matched) {
              Object.assign(row, { updated_at: now, ...q.payload });
            }
            return Promise.resolve({ data: matched, error: null }).then(resolve, reject);
          }
          return Promise.resolve({ data: match(dbState[table] || []), error: null }).then(resolve, reject);
        }
      };
      return builder;
    }
  };

  const sentTexts = [];
  const fakeSock = {
    ws: { isOpen: true, readyState: 1 },
    async sendMessage(_jid, payload) {
      sentTexts.push(payload.text);
      return { key: { id: `3EB0FLOW${sentTexts.length}`, fromMe: true, remoteJid: JID } };
    },
    async sendPresenceUpdate() {}
  };

  const engine = new FlowEngine({ supabase: mockDb, sleep: async () => {} });

  // 1. Disparo concorrente ("Oi" + "Tudo bem?" no mesmo instante): só pode disparar as boas-vindas UMA única vez!
  const [r1, r2] = await Promise.all([
    engine.processIncomingMessage({
      tenantId: TENANT_ID,
      instanceId: INST_ID,
      conversationId: CONV_ID,
      jid: JID,
      textMessage: 'Oii, tudo bem??',
      sock: fakeSock
    }),
    engine.processIncomingMessage({
      tenantId: TENANT_ID,
      instanceId: INST_ID,
      conversationId: CONV_ID,
      jid: JID,
      textMessage: 'Preciso falar sobre meu pedido',
      sock: fakeSock
    })
  ]);

  const welcomeCountAfterBurst = sentTexts.filter((t) => t.includes('SEJA BEM-VINDO AO CHURRAS JUAREZ')).length;
  assert.equal(welcomeCountAfterBurst, 1, 'Boas-vindas do FlowEngine nunca pode disparar 2x em rajada concorrente');
  assert.equal(r1 || r2, true);

  // 2. Cliente digita "2" ("2 - Falar com Atendente"): NÃO pode repetir "SEJA BEM-VINDO" e deve transferir para atendente humano!
  const rOption2 = await engine.processIncomingMessage({
    tenantId: TENANT_ID,
    instanceId: INST_ID,
    conversationId: CONV_ID,
    jid: JID,
    textMessage: '2',
    sock: fakeSock
  });

  const welcomeCountAfterOpt2 = sentTexts.filter((t) => t.includes('SEJA BEM-VINDO AO CHURRAS JUAREZ')).length;
  assert.equal(welcomeCountAfterOpt2, 1, 'Digitar "2" no menu nunca pode reenviar boas-vindas');
  assert.equal(dbState.conversations[0].status, 'open');
  assert.equal(dbState.conversations[0].ai_paused, true);
  assert.equal(rOption2, true);
});

test('AutomationWorker.sendFinalResponse does NOT perform blind retry on TIMEOUT_BAILEYS_SOCKET_SEND (prevents LUNA IA + VOCÊ ATENDENTE duplicate)', async (t) => {
  const worker = new AutomationWorker();
  t.mock.method(worker, 'checkCanSendAiResponse', async () => ({ allowed: true }));
  t.mock.method(worker, 'getActiveSessionMessages', async () => []);

  let socketSendCount = 0;
  const fakeSock = {
    ws: { isOpen: true, readyState: 1 },
    user: { id: '5511943216659:1@s.whatsapp.net' },
    async sendPresenceUpdate() {},
    async sendMessage() {
      socketSendCount++;
      throw new Error('TIMEOUT_BAILEYS_SOCKET_SEND');
    }
  };

  await worker.sendFinalResponse(
    {
      tenantId: '9057ca36-0b29-4fe5-89fb-be5e13387030',
      instanceId: 'bbf0e8d4-d9e5-4eb9-934a-dd76f09e29aa',
      conversationId: null,
      contactId: null,
      jid: '554291266074@s.whatsapp.net',
      botSettings: { id: 'bot-1', name: 'Luna Recepção' },
      sock: fakeSock,
      botDelay: 0
    },
    'Olá, seja muito bem-vindo(a) à Burguer Plus!',
    { key: 'conv-osiel', expectedSeq: 0 }
  );

  assert.equal(
    socketSendCount,
    1,
    'sendFinalResponse must NEVER invoke sock.sendMessage a second time after TIMEOUT_BAILEYS_SOCKET_SEND'
  );
});

test('SnoozeManager.checkExpiredTemporaryAiPauses never resurrects historical or resolved conversations like Osiel Especialista (14/10/2026)', async () => {
  const nowIso = '2026-12-10T21:57:44.520Z';
  const state = {
    contacts: [
      {
        id: 'contact-osiel',
        tenant_id: 'tenant-bp',
        bot_status: 'active',
        bot_paused_until: '2026-10-14T22:39:31.000Z'
      },
      {
        id: 'contact-today',
        tenant_id: 'tenant-bp',
        bot_status: 'active',
        bot_paused_until: '2026-12-10T21:55:00.000Z'
      }
    ],
    conversations: [
      {
        id: 'conv-osiel-october',
        tenant_id: 'tenant-bp',
        instance_id: 'inst-bp',
        contact_id: 'contact-osiel',
        status: 'open',
        ai_paused: true,
        ai_paused_manually: true,
        last_message_at: '2026-10-14T22:09:31.000Z',
        updated_at: '2026-10-14T22:11:37.000Z'
      },
      {
        id: 'conv-active-today',
        tenant_id: 'tenant-bp',
        instance_id: 'inst-bp',
        contact_id: 'contact-today',
        status: 'open',
        ai_paused: true,
        ai_paused_manually: true,
        last_message_at: '2026-12-10T21:20:00.000Z',
        updated_at: '2026-12-10T21:20:00.000Z'
      }
    ],
    messages: [
      {
        conversation_id: 'conv-osiel-october',
        sender_type: 'system',
        direction: 'outgoing',
        text_content: '✅ Resolvido por Marcela dia 14/10/2026, 19:11:36',
        timestamp: '2026-10-14T22:11:37.000Z'
      },
      {
        conversation_id: 'conv-active-today',
        sender_type: 'human',
        direction: 'outbound',
        text_content: 'Já confirmei com a cozinha!',
        timestamp: '2026-12-10T21:20:00.000Z'
      }
    ]
  };

  const mockSb = {
    from(table) {
      const q = { op: 'select', filters: [], payload: null };
      const match = (rows) =>
        rows.filter((r) =>
          q.filters.every(([kind, col, val]) => {
            if (kind === 'eq') return r[col] === val;
            if (kind === 'neq') return r[col] !== val;
            if (kind === 'in') return Array.isArray(val) && val.includes(r[col]);
            if (kind === 'not_null') return r[col] !== null && r[col] !== undefined;
            if (kind === 'not_in') return !val.includes(r[col]);
            if (kind === 'lte') return String(r[col] || '') <= String(val);
            if (kind === 'gte') return String(r[col] || '') >= String(val);
            return true;
          })
        );
      const builder = {
        select: () => builder,
        update: (p) => {
          q.op = 'update';
          q.payload = p;
          return builder;
        },
        eq: (c, v) => {
          q.filters.push(['eq', c, v]);
          return builder;
        },
        neq: (c, v) => {
          q.filters.push(['neq', c, v]);
          return builder;
        },
        in: (c, v) => {
          q.filters.push(['in', c, v]);
          return builder;
        },
        lte: (c, v) => {
          q.filters.push(['lte', c, v]);
          return builder;
        },
        gte: (c, v) => {
          q.filters.push(['gte', c, v]);
          return builder;
        },
        not: (c, op, v) => {
          if (op === 'is' && v === null) q.filters.push(['not_null', c, null]);
          else if (op === 'in') {
            const parsed = String(v)
              .replace(/^\(|\)$/g, '')
              .split(',')
              .map((s) => s.replace(/^["']|["']$/g, '').trim());
            q.filters.push(['not_in', c, parsed]);
          }
          return builder;
        },
        order: () => builder,
        limit: () => builder,
        then(resolve, reject) {
          if (q.op === 'update') {
            const matched = match(state[table] || []);
            for (const row of matched) Object.assign(row, q.payload);
            return Promise.resolve({ data: matched, error: null }).then(resolve, reject);
          }
          return Promise.resolve({ data: match(state[table] || []), error: null }).then(resolve, reject);
        }
      };
      return builder;
    }
  };

  const mgr = new SnoozeManager({ supabase: mockSb });
  await mgr.checkExpiredTemporaryAiPauses(nowIso);

  // 1. Conversa histórica de Outubro (Osiel) NÃO pode virar 'bot' nem ter updated_at alterado para hoje!
  const osielConv = state.conversations.find((c) => c.id === 'conv-osiel-october');
  assert.notEqual(osielConv.status, 'bot', 'Conversa antiga de Outubro jamais pode ser reaberta para bot');
  assert.equal(osielConv.updated_at, '2026-10-14T22:11:37.000Z', 'updated_at de conversa antiga jamais pode ser tocado');

  // 2. Mas o bot_paused_until órfão no contato antigo deve ser limpo silenciosamente para não reprocessar a cada 30s
  const osielContact = state.contacts.find((c) => c.id === 'contact-osiel');
  assert.equal(osielContact.bot_paused_until, null);

  // 3. Conversa ativa de hoje (37 min atrás, fora da janela humana de 30m) É retomada normalmente para 'bot'
  const todayConv = state.conversations.find((c) => c.id === 'conv-active-today');
  assert.equal(todayConv.status, 'bot');
  assert.equal(todayConv.ai_paused, false);
  const todayContact = state.contacts.find((c) => c.id === 'contact-today');
  assert.equal(todayContact.bot_paused_until, null);
});
