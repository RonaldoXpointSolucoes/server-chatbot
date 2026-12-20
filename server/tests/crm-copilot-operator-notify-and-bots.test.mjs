import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';

import AutomationWorker from '../src/automation-worker/agent.js';
import { encryptGeminiKey, invalidateTenantGeminiKeyCache } from '../src/utils/geminiVault.js';
import {
  executeCrmCopilotInteraction,
  createCrmCopilotRouter,
  analyzeOperatorIntentSignals,
  normalizeCopilotPlan,
  resolveEligibleBotForConversation,
  buildDeterministicOperatorOutreachMessage
} from '../src/api-gateway/crm-copilot.js';

/**
 * Cria um cliente Supabase em memória fiel às cadeias `.from().select/insert/update().eq().neq().is().order().limit().maybeSingle()/single()`,
 * permitindo exercitar `defaultResumePausedAttendance`, `defaultLaunchOrderFromHistory`, `AutomationWorker.routeMessageToBot`,
 * `AutomationWorker.checkCanSendAiResponse` e `AutomationWorker.sendFinalResponse` ponta a ponta sem tocar na rede externa.
 */
function createInMemorySupabase(initialState = {}) {
  const tables = {
    companies: [...(initialState.companies || [])],
    contacts: [...(initialState.contacts || [])],
    conversations: [...(initialState.conversations || [])],
    messages: [...(initialState.messages || [])],
    contact_notes: [...(initialState.contact_notes || [])],
    bots: [...(initialState.bots || [])],
    whatsapp_instances: [...(initialState.whatsapp_instances || [])],
    knowledge_documents: [...(initialState.knowledge_documents || [])],
    knowledge_chunks: [...(initialState.knowledge_chunks || [])],
    wa_outgoing_messages: [...(initialState.wa_outgoing_messages || [])]
  };

  let idSeq = 1;

  function applyFilters(rows, filters) {
    return rows.filter((row) =>
      filters.every((f) => {
        if (f.type === 'eq') return row?.[f.col] === f.val;
        if (f.type === 'neq') return row?.[f.col] !== f.val;
        if (f.type === 'is') return (row?.[f.col] ?? null) === f.val;
        if (f.type === 'in') return Array.isArray(f.val) && f.val.includes(row?.[f.col]);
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

      if (ctx.op === 'insert') {
        const items = Array.isArray(ctx.payload) ? ctx.payload : [ctx.payload];
        const inserted = items.map((item) => {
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
        return { data: Array.isArray(ctx.payload) ? inserted : inserted, error: null };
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
        if (ctx.op !== 'insert' && ctx.op !== 'update') {
          ctx.op = 'select';
        }
        return builder;
      },
      insert(payload) {
        ctx.op = 'insert';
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
    }
  };
}

function createTrueBurguerMultiBotRoster(tenantId, instanceId) {
  return [
    {
      id: 'bot-orquestrador',
      tenant_id: tenantId,
      name: 'Luna Maestro (Orquestrador)',
      role: 'orquestrador',
      category: 'orquestrador',
      status: 'active',
      autoReply: true,
      channels: [instanceId],
      systemPrompt: 'Roteie saudações para Recepção, dúvidas de itens para Cardápio e fechamento para Pedidos.'
    },
    {
      id: 'bot-recepcao',
      tenant_id: tenantId,
      name: 'Luna Recepção',
      role: 'recepcao',
      category: 'food_service',
      status: 'active',
      autoReply: true,
      channels: [instanceId],
      enabled_endpoints: ['cardapio'],
      systemPrompt: 'Você é a Luna Recepção da True Burguer.'
    },
    {
      id: 'bot-cardapio',
      tenant_id: tenantId,
      name: 'Luna Cardápio',
      role: 'especialista em cardápio',
      category: 'food_service',
      status: 'active',
      autoReply: true,
      channels: [instanceId],
      enabled_endpoints: ['cardapio', 'adicionais'],
      systemPrompt: 'Você é a Luna Cardápio da True Burguer.'
    },
    {
      id: 'bot-pedidos',
      tenant_id: tenantId,
      name: 'Luna Pedidos',
      role: 'luna pedido',
      category: 'food_service',
      status: 'active',
      autoReply: true,
      channels: [instanceId],
      enabled_endpoints: ['cardapio', 'adicionais', 'cliente', 'cadastro', 'cep', 'pedido', 'pix'],
      systemPrompt: 'Você é a Luna Pedidos da True Burguer.'
    }
  ];
}

test('Defensive Guard — real AutomationWorker.routeMessageToBot never throws "(eligibleBots || []).filter is not a function" even if passed a UUID string, object, or null', async () => {
  assert.equal(
    await AutomationWorker.routeMessageToBot('9057ca36-0b29-4fe5-89fb-be5e13387030', 'avise que encerramos as 22:45'),
    null
  );
  assert.equal(
    await AutomationWorker.routeMessageToBot({ eligibleBots: [] }, 'teste'),
    null
  );
  assert.equal(
    await AutomationWorker.routeMessageToBot(null, 'teste'),
    null
  );
});

test('Scenario 1 (Ettore Production Incident via HTTP POST /interact) — "avise que encerramos as 22:45" when last message was already from Luna Recepção sends warm WhatsApp message, persists in messages & contact_notes, and returns 200 OK', async () => {
  const tenantId = 'tenant-true-burguer';
  const instanceId = 'inst-true-burguer';
  const contactId = 'contact-ettore';
  const conversationId = 'conv-ettore';

  const db = createInMemorySupabase({
    companies: [
      {
        id: tenantId,
        name: 'True Burguer',
        global_api_key: 'sk-true-burguer-test',
        global_ai_enabled: true,
        settings: {
          nome_ia: 'True Burguer',
          link_cardapio: 'https://trueburguer.gastrofood.com.br'
        }
      }
    ],
    whatsapp_instances: [
      {
        id: instanceId,
        tenant_id: tenantId,
        settings: { bot_delay: 0, bot_instructions: 'Seja sempre cordial.' }
      }
    ],
    bots: createTrueBurguerMultiBotRoster(tenantId, instanceId),
    contacts: [
      {
        id: contactId,
        tenant_id: tenantId,
        instance_id: instanceId,
        name: 'Ettore Santana',
        phone: '5511988887777',
        whatsapp_jid: '5511988887777@s.whatsapp.net',
        bot_status: 'active',
        bot_paused_until: null
      }
    ],
    conversations: [
      {
        id: conversationId,
        tenant_id: tenantId,
        instance_id: instanceId,
        contact_id: contactId,
        status: 'open',
        ai_paused: true,
        ai_paused_manually: true,
        last_message_at: '2026-12-19T22:29:18.000Z'
      }
    ],
    messages: [
      {
        id: 'msg-ettore-1',
        tenant_id: tenantId,
        instance_id: instanceId,
        conversation_id: conversationId,
        sender_type: 'client',
        direction: 'inbound',
        text_content: 'É da true burguer?',
        timestamp: '2026-12-19T22:29:10.000Z'
      },
      {
        id: 'msg-luna-1',
        tenant_id: tenantId,
        instance_id: instanceId,
        conversation_id: conversationId,
        sender_type: 'bot',
        direction: 'outbound',
        text_content: 'Boa noite, Ettore! Sim, aqui é da True Burguer! 😊🍔\n\nConfira nosso cardápio digital:\nhttps://trueburguer.gastrofood.com.br',
        timestamp: '2026-12-19T22:29:18.000Z',
        raw_payload: { bot_name: 'Luna Recepção', bot_id: 'bot-recepcao' }
      }
    ]
  });

  const sentWirePayloads = [];
  const mockSock = {
    ws: { isOpen: true, readyState: 1 },
    user: { id: '5511940001111:1@s.whatsapp.net' },
    sendPresenceUpdate: async () => {},
    sendMessage: async (jid, content, opts) => {
      const msgId = opts?.messageId || `BAE5ETTORE${sentWirePayloads.length + 1}`;
      sentWirePayloads.push({ jid, content, opts, msgId });
      return { key: { id: msgId, fromMe: true, remoteJid: jid } };
    }
  };

  // Usa o roteador HTTP real (`/interact`) + `AutomationWorker` real (sem mockar `resumePausedAttendance`!)
  const app = express();
  app.use(express.json());
  app.use(
    '/api/v1/crm-copilot',
    createCrmCopilotRouter({
      supabase: db,
      deps: {
        genAI: null, // Valida também o planejador/compositor determinístico sem depender de chave externa
        botDelay: 0,
        skipGastrofoodScheduleFetch: true,
        sessionManager: {
          getSocketOrWake: async () => mockSock
        },
        resolveTargetJid: async (_sock, rawJid) => rawJid
      }
    })
  );

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));

  try {
    const { port } = server.address();
    const res = await fetch(`http://127.0.0.1:${port}/api/v1/crm-copilot/interact`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-tenant-id': tenantId,
        'x-api-key': 'sk-true-burguer-test'
      },
      body: JSON.stringify({
        tenantId,
        contactId,
        conversationId,
        operatorName: 'Ronaldo Clemente',
        text: 'avise que encerramos as 22:45'
      })
    });

    const body = await res.json();
    assert.equal(res.status, 200, `Expected HTTP 200 but got ${res.status}: ${JSON.stringify(body)}`);
    assert.equal(body.ok, true);
    assert.ok(body.actions.includes('NOTIFY_CUSTOMER'), 'classifies as NOTIFY_CUSTOMER');
    assert.ok(!body.actions.includes('LEARN_RAG_RULE'), 'does not pollute permanent RAG with daily closing notice');

    // 1. Mensagem enviada no WhatsApp do Ettore via SessionManager + sendFinalResponse real!
    assert.equal(sentWirePayloads.length, 1);
    assert.equal(sentWirePayloads[0].jid, '5511988887777@s.whatsapp.net');
    const sentText = sentWirePayloads[0].content.text;
    assert.match(sentText, /\bEttore\b/, 'addresses customer by first name Ettore');
    assert.doesNotMatch(sentText, /\bSantana\b/, 'never uses customer surname');
    assert.match(sentText, /22[:h]45/, 'communicates exact 22:45 closing time');
    assert.doesNotMatch(
      sentText,
      /(anota[çc][ãa]o|crm|copiloto|meu chefe|operador|ronaldo)/i,
      'never exposes internal CRM note jargon or operator name'
    );

    // 2. Persistida na tabela `messages` como outbound do robô + marcador de retomada
    const convMessages = db.tables.messages.filter((m) => m.conversation_id === conversationId);
    const systemResumeMsg = convMessages.find((m) => m.sender_type === 'system' && m.raw_payload?.ai_resumed === true);
    assert.ok(systemResumeMsg, 'persists system AI resumed audit marker');
    assert.match(systemResumeMsg.text_content, /Ronaldo Clemente/);

    const outboundBotMsgs = convMessages.filter((m) => m.sender_type === 'bot' && m.direction === 'outbound');
    assert.equal(outboundBotMsgs.length, 2, 'original Luna Recepção greeting + new 22:45 closing notice');
    const latestSavedBotMsg = outboundBotMsgs[outboundBotMsgs.length - 1];
    assert.equal(latestSavedBotMsg.status, 'sent');
    assert.match(latestSavedBotMsg.text_content, /22[:h]45/);
    assert.equal(latestSavedBotMsg.raw_payload?.bot_name, 'Luna Recepção');

    // 3. Conversa reativada (não ficou pausada)
    const updatedConv = db.tables.conversations.find((c) => c.id === conversationId);
    assert.equal(updatedConv.ai_paused, false);
    assert.equal(updatedConv.ai_paused_manually, false);
    assert.equal(updatedConv.status, 'bot');

    // 4. Confirmação privada gravada em `contact_notes` e zero escrita em `knowledge_documents`
    assert.equal(db.tables.contact_notes.length, 1);
    assert.equal(db.tables.contact_notes[0].created_by_name, '🤖 Luna Copiloto IA');
    assert.match(db.tables.contact_notes[0].content, /Copiloto Luna:\*\* Mensagem enviada ao cliente/);
    assert.match(db.tables.contact_notes[0].content, /22[:h]45/);
    assert.equal(db.tables.knowledge_documents.length, 0);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('Scenario 2 — Resuming an unanswered client message ("continue o atendimento") runs real AutomationWorker.routeMessageToBot across multi-bot roster with 0 eligibleBots.filter errors and preserves full botSettings', async () => {
  const tenantId = 'tenant-burguer-plus';
  const instanceId = 'inst-burguer-plus';
  const contactId = 'contact-carlos';
  const conversationId = 'conv-carlos-resume';

  const nowMs = Date.now();
  const twoMinAgoIso = new Date(nowMs - 120000).toISOString();
  const oneMinAgoIso = new Date(nowMs - 60000).toISOString();
  const futureSnoozeIso = new Date(nowMs + 3600000).toISOString();

  const db = createInMemorySupabase({
    companies: [
      {
        id: tenantId,
        name: 'Burguer Plus',
        global_ai_enabled: true,
        settings: { nome_ia: 'Burguer Plus' }
      }
    ],
    whatsapp_instances: [
      {
        id: instanceId,
        tenant_id: tenantId,
        settings: { bot_delay: 0, bot_instructions: 'Destaque o pão brioche artesanal.' }
      }
    ],
    bots: createTrueBurguerMultiBotRoster(tenantId, instanceId),
    contacts: [
      {
        id: contactId,
        tenant_id: tenantId,
        instance_id: instanceId,
        name: 'Carlos Eduardo',
        phone: '5511977776666',
        whatsapp_jid: '5511977776666@s.whatsapp.net',
        bot_status: 'paused',
        bot_paused_until: futureSnoozeIso
      }
    ],
    conversations: [
      {
        id: conversationId,
        tenant_id: tenantId,
        instance_id: instanceId,
        contact_id: contactId,
        status: 'snoozed',
        ai_paused: true,
        ai_paused_manually: true,
        snoozed_until: futureSnoozeIso,
        last_message_at: oneMinAgoIso
      }
    ],
    messages: [
      {
        id: 'msg-human-prior',
        tenant_id: tenantId,
        instance_id: instanceId,
        conversation_id: conversationId,
        sender_type: 'human',
        direction: 'outbound',
        text_content: 'Oi Carlos, já vou pedir pra nossa assistente te mostrar as opções!',
        timestamp: twoMinAgoIso
      },
      {
        id: 'msg-client-pending',
        tenant_id: tenantId,
        instance_id: instanceId,
        conversation_id: conversationId,
        sender_type: 'client',
        direction: 'inbound',
        text_content: 'Quais hambúrgueres artesanais com bacon vocês têm no cardápio?',
        timestamp: oneMinAgoIso
      }
    ]
  });

  // Ativa trava humana em RAM para garantir que o Copiloto limpe RAM + banco antes do Double-Check de `sendFinalResponse`
  AutomationWorker.markHumanPause?.({
    conversationId,
    instanceId,
    contactId,
    jid: '5511977776666@s.whatsapp.net',
    phone: '5511977776666',
    reason: 'teste_pausa_humana_ram'
  });

  // Mock do Gemini que roteia para `bot-cardapio` dentro do `AutomationWorker.routeMessageToBot` REAL!
  const mockGenAI = {
    getGenerativeModel({ model }) {
      return {
        async generateContent(prompt) {
          const promptStr = typeof prompt === 'string' ? prompt : JSON.stringify(prompt);
          if (model === 'gemini-3.8-flash' || promptStr.includes('bot-cardapio')) {
            return {
              response: {
                text: () => 'bot-cardapio'
              }
            };
          }
          return {
            response: {
              text: () =>
                JSON.stringify({
                  actions: ['RESUME_PAUSED_CONVERSATION'],
                  resumeGuidance: 'Responder a dúvida do cliente sobre os hambúrgueres artesanais com bacon.',
                  operatorReply: 'Atendimento despausado e resposta enviada ao Carlos!'
                })
            }
          };
        }
      };
    }
  };

  let capturedGenerateParams = null;
  const sentWirePayloads = [];
  const mockSock = {
    ws: { isOpen: true, readyState: 1 },
    user: { id: '5511940001111:1@s.whatsapp.net' },
    sendPresenceUpdate: async () => {},
    sendMessage: async (jid, content, opts) => {
      const msgId = opts?.messageId || `BAE5CARLOS${sentWirePayloads.length + 1}`;
      sentWirePayloads.push({ jid, content, opts, msgId });
      return { key: { id: msgId, fromMe: true, remoteJid: jid } };
    }
  };

  const result = await executeCrmCopilotInteraction({
    supabase: db,
    tenantId,
    contactId,
    conversationId,
    operatorName: 'Ronaldo Clemente',
    instructionText: 'continue o atendimento',
    deps: {
      genAI: mockGenAI,
      botDelay: 0,
      skipGastrofoodScheduleFetch: true,
      sessionManager: {
        getSocketOrWake: async () => mockSock
      },
      resolveTargetJid: async (_sock, rawJid) => rawJid,
      generateResponse: async (params) => {
        capturedGenerateParams = params;
        return 'Oi, Carlos! Temos o *Plus Bacon Artesanal* no pão brioche com bacon crocante e cheddar cremoso! 🍔🥓 Quer que eu te mostre os valores e combos?';
      }
    }
  });

  assert.equal(result.ok, true);
  assert.deepEqual(result.actions, ['RESUME_PAUSED_CONVERSATION']);
  assert.equal(result.metadata.routed_bot_id, 'bot-cardapio');
  assert.equal(result.metadata.routed_bot_name, 'Luna Cardápio');
  assert.equal(result.metadata.customer_message_sent, true);

  // Confirma que `botSettings` preservou o objeto real do especialista (não foi esvaziado para `{}`)
  assert.ok(capturedGenerateParams, 'invoked generateResponse for pending client question');
  assert.equal(capturedGenerateParams.textMessage, 'Quais hambúrgueres artesanais com bacon vocês têm no cardápio?');
  assert.equal(capturedGenerateParams.botId, 'bot-cardapio');
  assert.equal(capturedGenerateParams.botSettings.name, 'Luna Cardápio');
  assert.deepEqual(capturedGenerateParams.botSettings.enabled_endpoints, ['cardapio', 'adicionais']);
  assert.match(capturedGenerateParams.botInstructions, /Destaque o pão brioche artesanal/);

  // Mensagem despachada pelo `AutomationWorker.sendFinalResponse` real (passou pelos 2 Double-Checks de pausa humana!)
  assert.equal(sentWirePayloads.length, 1);
  assert.equal(sentWirePayloads[0].opts.botName, 'Luna Cardápio');
  assert.equal(sentWirePayloads[0].opts.botId, 'bot-cardapio');

  const updatedConv = db.tables.conversations.find((c) => c.id === conversationId);
  assert.equal(updatedConv.ai_paused, false);
  assert.equal(updatedConv.snoozed_until, null);
  assert.equal(updatedConv.status, 'bot');

  const updatedContact = db.tables.contacts.find((c) => c.id === contactId);
  assert.equal(updatedContact.bot_status, 'active');
  assert.equal(updatedContact.bot_paused_until, null);
});

test('Scenario 3 — Teaching a pure RAG rule ("Anote na base que refeições encerram às 22h" & conditional rules) stays 100% internal in RAG + contact_notes without sending any WhatsApp message to the customer', async () => {
  const tenantId = 'tenant-burguer-plus';
  const instanceId = 'inst-burguer-plus';
  const contactId = 'contact-ana';
  const conversationId = 'conv-ana';

  const db = createInMemorySupabase({
    companies: [{ id: tenantId, name: 'Burguer Plus', settings: {} }],
    contacts: [{ id: contactId, tenant_id: tenantId, name: 'Ana Paula', phone: '5511966665555' }],
    conversations: [{ id: conversationId, tenant_id: tenantId, instance_id: instanceId, contact_id: contactId, status: 'open', ai_paused: true }],
    messages: [
      {
        id: 'm-ana-1',
        tenant_id: tenantId,
        instance_id: instanceId,
        conversation_id: conversationId,
        sender_type: 'client',
        direction: 'inbound',
        text_content: 'Vocês ainda têm prato executivo?',
        timestamp: '2026-12-19T22:20:00.000Z'
      }
    ]
  });

  const sentWirePayloads = [];
  const committedRagPayloads = [];

  // Mesmo se o LLM tentasse incluir indevidamente NOTIFY_CUSTOMER em um comando puro de treino RAG,
  // `normalizeCopilotPlan` protege e bloqueia disparo ao cliente!
  const mockGenAI = {
    getGenerativeModel() {
      return {
        async generateContent() {
          return {
            response: {
              text: () =>
                JSON.stringify({
                  actions: ['LEARN_RAG_RULE', 'NOTIFY_CUSTOMER'],
                  ragRules: [
                    {
                      title: 'Encerramento da Categoria Refeições às 22h',
                      ruleMarkdown: 'As refeições executivas encerram-se pontualmente às 22h00.'
                    }
                  ],
                  operatorReply: 'Regra indexada com sucesso na Base RAG da Burguer Plus!'
                })
            }
          };
        }
      };
    }
  };

  const ragRes = await executeCrmCopilotInteraction({
    supabase: db,
    tenantId,
    contactId,
    conversationId,
    operatorName: 'Ronaldo Clemente',
    instructionText: 'Anote na base que refeições encerram às 22h',
    deps: {
      genAI: mockGenAI,
      skipGastrofoodScheduleFetch: true,
      sessionManager: {
        getSocketOrWake: async () => ({
          ws: { isOpen: true, readyState: 1 },
          sendMessage: async (...args) => {
            sentWirePayloads.push(args);
            return { key: { id: 'SHOULD_NOT_SEND' } };
          }
        })
      },
      commitTenantRagRule: async (payload) => {
        committedRagPayloads.push(payload);
        return { committed: true, documentId: 'doc-rag-22h', chunksInserted: 1 };
      }
    }
  });

  assert.equal(ragRes.ok, true);
  assert.deepEqual(ragRes.actions, ['LEARN_RAG_RULE']);
  assert.equal(committedRagPayloads.length, 1);
  assert.equal(sentWirePayloads.length, 0, 'ZERO WhatsApp messages sent to customer on pure RAG training');
  assert.equal(db.tables.messages.length, 1, 'no bot/system messages added to customer chat');
  assert.equal(db.tables.conversations[0].ai_paused, true, 'conversation pause state untouched');
  assert.equal(db.tables.contact_notes.length, 1);
  assert.match(db.tables.contact_notes[0].content, /Base RAG Exclusiva Atualizada/);

  // Também valida regra condicional com verbo "avise" ("Grave na base de conhecimento: quando o cliente perguntar X, avise que Y")
  const condSignals = analyzeOperatorIntentSignals(
    'Grave na base de conhecimento: quando o cliente perguntar sobre estacionamento, avise que temos convênio gratuito.'
  );
  assert.equal(condSignals.hasExplicitRagTeach, true);
  assert.equal(condSignals.hasCustomerOutreach, false, 'conditional RAG rule must not trigger immediate outreach to current customer');
});

test('Scenario 4 — Launching order from history prefers Order-Capable Specialist ("Luna Pedidos") via real AutomationWorker.routeMessageToBot and encrypted ENCv1 Gemini Vault keys resolve cleanly', async () => {
  const tenantId = 'tenant-order-launch';
  const instanceId = 'inst-order-launch';
  const contactId = 'contact-jose';
  const conversationId = 'conv-jose-order';

  const encryptedKey = encryptGeminiKey('AIzaSyFakeValidFormatKeyForCopilotVaultTest12345');
  invalidateTenantGeminiKeyCache(tenantId);

  const db = createInMemorySupabase({
    companies: [
      {
        id: tenantId,
        name: 'True Burguer',
        settings: {
          gemini_api_key: encryptedKey
        }
      }
    ],
    whatsapp_instances: [{ id: instanceId, tenant_id: tenantId, settings: {} }],
    bots: createTrueBurguerMultiBotRoster(tenantId, instanceId),
    contacts: [{ id: contactId, tenant_id: tenantId, instance_id: instanceId, name: 'José Fernandes', phone: '5511955554444' }],
    conversations: [{ id: conversationId, tenant_id: tenantId, instance_id: instanceId, contact_id: contactId, status: 'open', ai_paused: true }],
    messages: [
      {
        id: 'm-jose-1',
        tenant_id: tenantId,
        instance_id: instanceId,
        conversation_id: conversationId,
        sender_type: 'client',
        direction: 'inbound',
        text_content: 'Pode confirmar 2 Plus Bacon no Pix para entrega',
        timestamp: '2026-12-19T22:15:00.000Z'
      }
    ]
  });

  // Verifica roteamento preferencial para especialista de pedidos
  const chosenOrderBot = await resolveEligibleBotForConversation({
    automationWorker: AutomationWorker,
    botsData: db.tables.bots,
    instanceId,
    textForRouting: 'Confirmar e lançar pedido do cliente',
    tenantId,
    conversationId,
    preferOrderSpecialist: true,
    supabase: db,
    genAI: null
  });
  assert.equal(chosenOrderBot.id, 'bot-pedidos');
  assert.equal(chosenOrderBot.name, 'Luna Pedidos');

  let capturedOrderGenParams = null;
  const orderRes = await executeCrmCopilotInteraction({
    supabase: db,
    tenantId,
    contactId,
    conversationId,
    operatorName: 'Marcela',
    instructionText: 'Lance o pedido do histórico da conversa no sistema',
    deps: {
      genAI: null,
      skipGastrofoodScheduleFetch: true,
      generateResponse: async (params) => {
        capturedOrderGenParams = params;
        params.onSessionContext?.({
          lastCreatedOrderNumber: '14499',
          lastCreatedOrderId: 'ORDER-UUID-14499',
          lastCreatedOrderTotal: 94.0,
          lastCreatedOrderPagto: 'Pix Online',
          toolExecutionHistory: [{ toolName: 'Enviar_pedido_gastrofood' }]
        });
        return '2x Plus Bacon — Total R$ 94,00 (Pix Online)';
      }
    }
  });

  assert.equal(orderRes.ok, true);
  assert.deepEqual(orderRes.actions, ['LAUNCH_ORDER_FROM_HISTORY']);
  assert.equal(capturedOrderGenParams.botId, 'bot-pedidos');
  assert.equal(capturedOrderGenParams.botSettings.is_simulation, true);
  assert.ok(capturedOrderGenParams.botSettings.enabled_endpoints.includes('pedido'));
  assert.match(orderRes.replyNote.content, /#14499/);

  // Valida matriz de sinais de intenção (perguntas internas vs recados ao cliente vs combinado RAG + recado)
  const internalQuestion = analyzeOperatorIntentSignals('me diga qual foi o último pedido dele');
  assert.equal(internalQuestion.hasCustomerOutreach, false);
  assert.equal(internalQuestion.isAskingCopilotInternally, true);

  const combinedRagAndNotify = normalizeCopilotPlan(
    { actions: ['ANSWER_OR_ADVISE_OPERATOR'] },
    'Salve na base que refeições encerram às 22h e avise o cliente que temos lanches artesanais'
  );
  assert.ok(combinedRagAndNotify.actions.includes('LEARN_RAG_RULE'));
  assert.ok(combinedRagAndNotify.actions.includes('NOTIFY_CUSTOMER'));

  const askPreview = buildDeterministicOperatorOutreachMessage({
    contact: { name: 'Ettore Santana' },
    operatorDirective: 'pergunte a ele se ele vai querer pedir algum lanche'
  });
  assert.match(askPreview, /Oi, Ettore!/);
  assert.match(askPreview, /você vai querer pedir algum lanche\?/i);
});

test('Scenario 5 (Adversarial Conditional RAG Rules via Live Express POST /interact) — prefixless, compound-verb, "se o cliente..." & subjectless plural conditional rules teach RAG ONLY and send ZERO WhatsApp messages', async () => {
  const tenantId = 'tenant-adversarial-rag';
  const instanceId = 'inst-adversarial-rag';
  const contactId = 'contact-ettore-rag';
  const conversationId = 'conv-ettore-rag';

  const db = createInMemorySupabase({
    companies: [{ id: tenantId, name: 'True Burguer', global_api_key: 'sk-true-burguer-test', settings: {} }],
    whatsapp_instances: [{ id: instanceId, tenant_id: tenantId, settings: {} }],
    bots: createTrueBurguerMultiBotRoster(tenantId, instanceId),
    contacts: [{ id: contactId, tenant_id: tenantId, instance_id: instanceId, name: 'Ettore Santana', phone: '5511988887777', whatsapp_jid: '5511988887777@s.whatsapp.net' }],
    conversations: [{ id: conversationId, tenant_id: tenantId, instance_id: instanceId, contact_id: contactId, status: 'open', ai_paused: true }],
    messages: [
      {
        id: 'm-ettore-rag-1',
        tenant_id: tenantId,
        instance_id: instanceId,
        conversation_id: conversationId,
        sender_type: 'bot',
        direction: 'outbound',
        text_content: 'Boa noite, Ettore! Segue nosso cardápio digital.',
        timestamp: '2026-12-19T22:29:18.000Z'
      }
    ]
  });

  const sentWirePayloads = [];
  const committedRagPayloads = [];

  const app = express();
  app.use(express.json());
  app.use(
    '/api/v1/crm-copilot',
    createCrmCopilotRouter({
      supabase: db,
      deps: {
        genAI: null,
        botDelay: 0,
        skipGastrofoodScheduleFetch: true,
        sessionManager: {
          getSocketOrWake: async () => ({
            ws: { isOpen: true, readyState: 1 },
            user: { id: '5511940001111:1@s.whatsapp.net' },
            sendMessage: async (jid, content, opts) => {
              sentWirePayloads.push({ jid, content, opts });
              return { key: { id: `MSG_${sentWirePayloads.length}`, fromMe: true, remoteJid: jid } };
            }
          })
        },
        resolveTargetJid: async (_sock, rawJid) => rawJid,
        commitTenantRagRule: async (payload) => {
          committedRagPayloads.push(payload);
          return { committed: true, documentId: `doc-rag-${committedRagPayloads.length}`, chunksInserted: 1 };
        }
      }
    })
  );

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));

  const conditionalPureRagPrompts = [
    'quando o cliente perguntar sobre estacionamento, responda que temos convênio gratuito',
    'quando o cliente perguntar sobre taxa mínima, avise que pedidos a partir de R$ 50 têm entrega reduzida',
    'quando o cliente perguntar sobre maionese verde, informe que vai 1 potinho cortesia por lanche',
    'quando o cliente perguntar sobre reserva, diga que atendemos por ordem de chegada',
    'sempre que o cliente pedir desconto, informe que os preços do cardápio já são promocionais',
    'se o cliente perguntar se aceitamos VR, responda ao cliente que aceitamos apenas cartão e Pix',
    'Anote na base: quando o cliente perguntar sobre entrega, envie o cardápio e informe a taxa',
    'quando perguntarem sobre estacionamento, responda que temos convênio'
  ];

  try {
    const { port } = server.address();

    for (const promptText of conditionalPureRagPrompts) {
      // Verifica também que normalizeCopilotPlan preserva ['LEARN_RAG_RULE'] mesmo quando o Gemini retorna ['LEARN_RAG_RULE'] ou tenta vazar ['NOTIFY_CUSTOMER']
      const normalizedFromGeminiRag = normalizeCopilotPlan({ actions: ['LEARN_RAG_RULE'] }, promptText);
      assert.deepEqual(normalizedFromGeminiRag.actions, ['LEARN_RAG_RULE'], `Gemini LEARN_RAG_RULE preserved for: ${promptText}`);

      const normalizedFromHallucinatedNotify = normalizeCopilotPlan({ actions: ['NOTIFY_CUSTOMER', 'RESUME_PAUSED_CONVERSATION'] }, promptText);
      assert.deepEqual(normalizedFromHallucinatedNotify.actions, ['LEARN_RAG_RULE'], `Hallucinated NOTIFY_CUSTOMER stripped for: ${promptText}`);

      const res = await fetch(`http://127.0.0.1:${port}/api/v1/crm-copilot/interact`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-tenant-id': tenantId, 'x-api-key': 'sk-true-burguer-test' },
        body: JSON.stringify({
          tenantId,
          contactId,
          conversationId,
          operatorName: 'Ronaldo Clemente',
          text: promptText
        })
      });
      const body = await res.json();
      assert.equal(res.status, 200);
      assert.equal(body.ok, true);
      assert.deepEqual(body.actions, ['LEARN_RAG_RULE'], `Expected pure LEARN_RAG_RULE for: "${promptText}"`);
    }

    assert.equal(committedRagPayloads.length, conditionalPureRagPrompts.length, 'Every conditional rule committed to RAG');
    assert.equal(sentWirePayloads.length, 0, 'ZERO WhatsApp messages leaked across all 8 conditional RAG rules');
    assert.equal(db.tables.messages.length, 1, 'Customer chat messages untouched');

    // Agora testa ponte explícita de turno atual ("este cliente agora"): deve gravar RAG E avisar o cliente atual
    const explicitBridgePrompt =
      'Quando o cliente perguntar sobre entrega, informe a taxa pelo CEP; e avise este cliente agora que encerramos as 22:45';
    const bridgeSignals = analyzeOperatorIntentSignals(explicitBridgePrompt);
    assert.equal(bridgeSignals.isConditionalRule, true);
    assert.equal(bridgeSignals.hasExplicitCurrentChatBridge, true);
    assert.equal(bridgeSignals.hasExplicitRagTeach, true);
    assert.equal(bridgeSignals.hasCustomerOutreach, true);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
