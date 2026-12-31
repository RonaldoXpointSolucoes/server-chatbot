import test from 'node:test';
import assert from 'node:assert/strict';

import * as domainCapabilities from '../src/automation-worker/domain-capabilities.js';
import AutomationWorker from '../src/automation-worker/agent.js';
import EventProcessor from '../src/event-processor/index.js';
import * as crmCopilot from '../src/api-gateway/crm-copilot.js';

const SUPORTE_XPOINT_INSTANCE_ID = 'b00f4ecc-b9c5-488d-9b7c-90e2189a1f4d';
const XPOINT_TENANT_ID = '8b1e427b-2321-4ea7-9d7e-90e2189a1f4d';

const XPOINT_COMPANY_SETTINGS = {
  selectedCategory: 'software',
  nome_ia: 'X-Point Soluções',
  siteUrl: 'https://xpointsolucoes.com.br',
  totem_site_url: 'https://totem.xpointsolucoes.com.br',
  totem_pro_enabled: true,
  ai_24_7_self_service: true
};

const SUPPORT_BOT_SETTINGS = {
  id: '3b8ad6b3-6386-4703-bf52-76b87afd9e7b',
  name: 'Suporte Técnico X-Point (Autoatendimento & Triagem N1/N2)',
  description:
    'Agente oficial de Autoatendimento Técnico N1 (RAG-First) e Triagem N2 (RustDesk, Áudio & Visão IA) exclusivo da caixa Suporte X-Point.',
  enabled_endpoints: ['cep']
};

const LUNA_EMANUEL_OUTBOUND_1313 =
  'Oi, Emanuel! Só para te atualizar: já abrimos o chamado técnico lá na Pay-Go sobre aquela queda de conexão do TEF. Como o atendimento deles é por e-mail e costuma demorar um pouco, assim que nos derem um retorno, eu te aviso imediatamente por aqui, tá bom? Qualquer dúvida, estou à disposição! 😊👍';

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
    knowledge_chunks: [...(initialState.knowledge_chunks || [])]
  };
  let seq = 1;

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
      limitCount: null,
      rangeBounds: null
    };

    const execute = () => {
      const store = tables[tableName];
      if (ctx.op === 'insert') {
        const items = Array.isArray(ctx.payload) ? ctx.payload : [ctx.payload];
        const inserted = items.map((item) => {
          const row = {
            id: item?.id || `00000000-0000-4000-8000-${String(seq++).padStart(12, '0')}`,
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
        for (const row of matched) Object.assign(row, ctx.payload);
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
        result.sort((a, b) =>
          (a?.[col] ?? '') < (b?.[col] ?? '')
            ? ascending
              ? -1
              : 1
            : (a?.[col] ?? '') > (b?.[col] ?? '')
              ? ascending
                ? 1
                : -1
              : 0
        );
      }
      if (ctx.rangeBounds) {
        result = result.slice(ctx.rangeBounds.from, ctx.rangeBounds.to + 1);
      } else if (typeof ctx.limitCount === 'number') {
        result = result.slice(0, ctx.limitCount);
      }
      return { data: result, error: null };
    };

    const builder = {
      select() {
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
      or() {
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
      range(from, to) {
        ctx.rangeBounds = { from, to };
        return Promise.resolve(execute());
      },
      async maybeSingle() {
        const { data, error } = execute();
        return { data: data?.[0] || null, error };
      },
      async single() {
        const { data, error } = execute();
        if (!data?.[0]) {
          return { data: null, error: { message: `Row not found in ${tableName}` } };
        }
        return { data: data[0], error };
      },
      then(onFulfilled, onRejected) {
        return Promise.resolve(execute()).then(onFulfilled, onRejected);
      }
    };
    return builder;
  }

  return {
    tables,
    from(name) {
      return buildQuery(name);
    }
  };
}

test('Layer 1 — shouldSuppressTechnicalSupportClosingAck suppresses Emanuel exact "Ok" and closing acknowledgments after rhetorical status closure', () => {
  const { shouldSuppressTechnicalSupportClosingAck } = domainCapabilities;
  assert.equal(
    typeof shouldSuppressTechnicalSupportClosingAck,
    'function',
    'shouldSuppressTechnicalSupportClosingAck must be exported from domain-capabilities.js'
  );

  // 1. Emanuel's exact "Ok" after Copilot Luna's 13:13h message with rhetorical ", tá bom?"
  assert.equal(
    shouldSuppressTechnicalSupportClosingAck({
      isTechnicalSupport: true,
      inboundText: 'Ok',
      hasMedia: false,
      lastOutboundText: LUNA_EMANUEL_OUTBOUND_1313
    }),
    true
  );

  // Variations of short closing acknowledgments / thumbs-up on the same rhetorical closure
  for (const ackVariant of [
    'ok',
    'Okay',
    'Beleza',
    'blz',
    'Certo',
    'Certinho!',
    'Tá bom',
    'ta bom',
    'Tá certo',
    'Combinado',
    'Entendi',
    'Perfeito',
    'Show',
    'Obrigado',
    'Valeu',
    'Certo, obrigado',
    'Tá bom obrigado',
    'Ok combinado',
    '👍',
    '👍🏻',
    '👌',
    '🙏',
    '🤝'
  ]) {
    assert.equal(
      shouldSuppressTechnicalSupportClosingAck({
        isTechnicalSupport: true,
        inboundText: ackVariant,
        hasMedia: false,
        lastOutboundText: LUNA_EMANUEL_OUTBOUND_1313
      }),
      true,
      `Expected closing ack "${ackVariant}" to be suppressed`
    );
  }

  // 2. "Ok" after "Perfeito! Assim que tivermos novidades te avisamos."
  assert.equal(
    shouldSuppressTechnicalSupportClosingAck({
      isTechnicalSupport: true,
      inboundText: 'Ok',
      hasMedia: false,
      lastOutboundText: 'Perfeito! Assim que tivermos novidades te avisamos.'
    }),
    true
  );

  // 3. "Ok, obrigado 👍" after step-by-step instructions
  assert.equal(
    shouldSuppressTechnicalSupportClosingAck({
      isTechnicalSupport: true,
      inboundText: 'Ok, obrigado 👍',
      hasMedia: false,
      lastOutboundText:
        'Segue o passo a passo para reiniciar o spooler da impressora:\n1. Abra services.msc\n2. Reinicie o Spooler de Impressão\n3. Imprima a página de teste.'
    }),
    true
  );
});

test('Layer 1 — shouldSuppressTechnicalSupportClosingAck NEVER suppresses actionable questions, ongoing problems, media, openers, or commercial bots', () => {
  const { shouldSuppressTechnicalSupportClosingAck } = domainCapabilities;
  assert.equal(typeof shouldSuppressTechnicalSupportClosingAck, 'function');

  // 4. "Ok" after "Posso acessar o seu servidor via RustDesk agora?" -> NOT suppressed
  assert.equal(
    shouldSuppressTechnicalSupportClosingAck({
      isTechnicalSupport: true,
      inboundText: 'Ok',
      hasMedia: false,
      lastOutboundText: 'Posso acessar o seu servidor via RustDesk agora?'
    }),
    false
  );

  // Imperative data/confirmation requests even if ending with ", tá bom?" or ", ok?"
  for (const actionablePrompt of [
    'Para abrir o chamado na PayGo, me informe o CNPJ da loja, tá bom?',
    'Me passe o ID do RustDesk dessa máquina, ok?',
    'Podemos reiniciar o servidor principal agora, combinado?',
    'Consegue testar uma venda no TEF agora?',
    'Deu certo aí? Funcionou?',
    'Qual loja você está falando?'
  ]) {
    assert.equal(
      shouldSuppressTechnicalSupportClosingAck({
        isTechnicalSupport: true,
        inboundText: 'Ok',
        hasMedia: false,
        lastOutboundText: actionablePrompt
      }),
      false,
      `Must NOT suppress when outbound asked actionable question: "${actionablePrompt}"`
    );
  }

  // 5. "Ok, mas o caixa 2 ainda está travado" -> NOT suppressed
  assert.equal(
    shouldSuppressTechnicalSupportClosingAck({
      isTechnicalSupport: true,
      inboundText: 'Ok, mas o caixa 2 ainda está travado',
      hasMedia: false,
      lastOutboundText: 'Perfeito! Assim que tivermos novidades te avisamos.'
    }),
    false
  );

  // Guard conditions: empty lastOutboundText (new opener), hasMedia, commercial bot, expired 12h window
  assert.equal(
    shouldSuppressTechnicalSupportClosingAck({
      isTechnicalSupport: true,
      inboundText: 'Ok',
      hasMedia: false,
      lastOutboundText: ''
    }),
    false
  );
  assert.equal(
    shouldSuppressTechnicalSupportClosingAck({
      isTechnicalSupport: true,
      inboundText: 'Ok',
      hasMedia: true,
      lastOutboundText: LUNA_EMANUEL_OUTBOUND_1313
    }),
    false
  );
  assert.equal(
    shouldSuppressTechnicalSupportClosingAck({
      isTechnicalSupport: false,
      inboundText: 'Ok',
      hasMedia: false,
      lastOutboundText: LUNA_EMANUEL_OUTBOUND_1313
    }),
    false
  );
  const nowMs = Date.now();
  assert.equal(
    shouldSuppressTechnicalSupportClosingAck({
      isTechnicalSupport: true,
      inboundText: 'Ok',
      hasMedia: false,
      lastOutboundText: 'Perfeito! Assim que tivermos novidades te avisamos.',
      lastOutboundTimestamp: new Date(nowMs - 13 * 60 * 60 * 1000).toISOString(),
      nowMs
    }),
    false
  );
});

test('Layer 1 & Layer 2 in AutomationWorker — pre-LLM silent ack and post-LLM [SILENCIO_ENCERRAMENTO] / [NO_REPLY] return { silentAck: true, text: "" } without triggering contingency fallback or sending WhatsApp bubble', async () => {
  const convId = '00000000-0000-4000-8000-00000000e131';
  const contactId = '00000000-0000-4000-8000-00000000c131';
  const nowIso = new Date().toISOString();

  const db = createInMemorySupabase({
    companies: [
      {
        id: XPOINT_TENANT_ID,
        name: 'X-Point Soluções',
        global_ai_enabled: true,
        settings: XPOINT_COMPANY_SETTINGS
      }
    ],
    contacts: [
      {
        id: contactId,
        tenant_id: XPOINT_TENANT_ID,
        name: 'Emanuel',
        phone: '5511954649519',
        whatsapp_jid: '5511954649519@s.whatsapp.net',
        bot_status: 'active'
      }
    ],
    conversations: [
      {
        id: convId,
        tenant_id: XPOINT_TENANT_ID,
        contact_id: contactId,
        instance_id: SUPORTE_XPOINT_INSTANCE_ID,
        status: 'bot',
        ai_paused: false
      }
    ],
    messages: [
      {
        id: 'msg-luna-1313',
        tenant_id: XPOINT_TENANT_ID,
        conversation_id: convId,
        instance_id: SUPORTE_XPOINT_INSTANCE_ID,
        sender_type: 'bot',
        direction: 'outbound',
        message_type: 'text',
        text_content: LUNA_EMANUEL_OUTBOUND_1313,
        timestamp: new Date(Date.now() - 30_000).toISOString()
      },
      {
        id: 'msg-emanuel-ok',
        tenant_id: XPOINT_TENANT_ID,
        conversation_id: convId,
        instance_id: SUPORTE_XPOINT_INSTANCE_ID,
        sender_type: 'client',
        direction: 'inbound',
        message_type: 'text',
        text_content: 'Ok',
        timestamp: nowIso
      }
    ]
  });

  const origGetGenAI = AutomationWorker.getGenAI.bind(AutomationWorker);
  const origContingency = AutomationWorker.generateContingencyResponse.bind(AutomationWorker);
  let llmCallCount = 0;
  let contingencyCallCount = 0;
  let nextLlmOutput = '[SILENCIO_ENCERRAMENTO]';

  AutomationWorker.generateContingencyResponse = async (...args) => {
    contingencyCallCount += 1;
    return origContingency(...args);
  };
  AutomationWorker.getGenAI = () => ({
    getGenerativeModel() {
      return {
        async generateContent() {
          llmCallCount += 1;
          return {
            response: {
              text: () => nextLlmOutput,
              functionCalls: () => [],
              candidates: [{ content: { parts: [{ text: nextLlmOutput }] } }]
            }
          };
        }
      };
    }
  });

  try {
    // A. Pre-LLM Layer 1 inside generateResponse: Emanuel sends "Ok" -> suppressed before Gemini is called!
    const layer1Res = await AutomationWorker.generateResponse({
      tenantId: XPOINT_TENANT_ID,
      instanceId: SUPORTE_XPOINT_INSTANCE_ID,
      conversationId: convId,
      contactId,
      jid: '5511954649519@s.whatsapp.net',
      textMessage: 'Ok',
      messageType: 'text',
      botId: SUPPORT_BOT_SETTINGS.id,
      botSettings: SUPPORT_BOT_SETTINGS,
      supabaseClient: db
    });

    assert.deepEqual(
      { silentAck: layer1Res?.silentAck, text: layer1Res?.text },
      { silentAck: true, text: '' }
    );
    assert.equal(llmCallCount, 0, 'Layer 1 must short-circuit before calling Gemini');
    assert.equal(contingencyCallCount, 0, 'Layer 1 must NEVER trigger contingency fallback');

    // B. Post-LLM Layer 2: Client sends a non-lexical closure ("Fechado então, fico no aguardo de vocês") and LLM outputs [SILENCIO_ENCERRAMENTO]
    nextLlmOutput = '[SILENCIO_ENCERRAMENTO]';
    const layer2Res = await AutomationWorker.generateResponse({
      tenantId: XPOINT_TENANT_ID,
      instanceId: SUPORTE_XPOINT_INSTANCE_ID,
      conversationId: convId,
      contactId,
      jid: '5511954649519@s.whatsapp.net',
      textMessage: 'Fechado então, fico no aguardo do retorno de vocês',
      messageType: 'text',
      botId: SUPPORT_BOT_SETTINGS.id,
      botSettings: SUPPORT_BOT_SETTINGS,
      supabaseClient: db
    });

    assert.equal(llmCallCount, 1, 'Non-lexical phrase reaches Gemini');
    assert.deepEqual(
      { silentAck: layer2Res?.silentAck, text: layer2Res?.text },
      { silentAck: true, text: '' }
    );
    assert.equal(
      contingencyCallCount,
      0,
      '[SILENCIO_ENCERRAMENTO] must NEVER trigger empty-response contingency fallback'
    );

    // C. Also test [NO_REPLY] token equivalence and triggerGeneration / sendFinalResponse silence
    nextLlmOutput = '[NO_REPLY]';
    const sentPayloads = [];
    const fakeSock = {
      ws: { isOpen: true, readyState: 1 },
      user: { id: '5511947758860:1@s.whatsapp.net' },
      sendPresenceUpdate: async () => {},
      sendMessage: async (...args) => {
        sentPayloads.push(args);
        return { key: { id: 'SHOULD_NEVER_SEND' } };
      }
    };

    const jobKey = convId;
    const job = {
      key: jobKey,
      seq: AutomationWorker.turnCoordinator?.bumpInboundSeq(jobKey) || 1,
      textMessages: ['Fico aguardando então'],
      inboundItems: [{ messageType: 'text', resolvedText: 'Fico aguardando então' }],
      params: {
        tenantId: XPOINT_TENANT_ID,
        instanceId: SUPORTE_XPOINT_INSTANCE_ID,
        conversationId: convId,
        contactId,
        jid: '5511954649519@s.whatsapp.net',
        textMessage: 'Fico aguardando então',
        messageType: 'text',
        botId: SUPPORT_BOT_SETTINGS.id,
        botSettings: SUPPORT_BOT_SETTINGS,
        sock: fakeSock,
        botDelay: 0,
        supabaseClient: db
      },
      generating: false,
      composing: false,
      dispatched: false,
      obsolete: false,
      cancelled: false
    };
    if (!AutomationWorker.pendingJobs) AutomationWorker.pendingJobs = new Map();
    AutomationWorker.pendingJobs.set(jobKey, job);

    await AutomationWorker.triggerGeneration(jobKey, job);
    assert.equal(sentPayloads.length, 0, 'Zero WhatsApp bubbles sent when [NO_REPLY] / silentAck is returned');
    assert.equal(contingencyCallCount, 0, 'triggerGeneration must NEVER call generateContingencyResponse on silentAck');
  } finally {
    AutomationWorker.getGenAI = origGetGenAI;
    AutomationWorker.generateContingencyResponse = origContingency;
  }
});

test('Deliverable 2 — sanitizeLearnedRagRuleForPrivacy strips client name "Emanuel", store name, phone, and cross-client mentions while preserving PayGo TEF QUEDA DE CONEXÃO signature', () => {
  const { sanitizeLearnedRagRuleForPrivacy } = crmCopilot;
  assert.equal(
    typeof sanitizeLearnedRagRuleForPrivacy,
    'function',
    'sanitizeLearnedRagRuleForPrivacy must be exported from crm-copilot.js'
  );

  const rawRuleWithLeak =
    'Quando o cliente Emanuel (Peixaria do Emanuel, tel (11) 95464-9519 / 5511954649519@s.whatsapp.net) enviar foto da tela com "OPS! ALGO DEU ERRADO — Pagamento não realizado - (TEF) QUEDA DE CONEXÃO" e botão "VOLTAR E TENTAR NOVAMENTE", explique ao Emanuel da peixaria que outro cliente também teve esse problema hoje e que já abrimos chamado na PayGo.';

  const sanitized = sanitizeLearnedRagRuleForPrivacy(rawRuleWithLeak, {
    contactName: 'Emanuel',
    storeName: 'Peixaria do Emanuel',
    contactPhone: '(11) 95464-9519',
    isTechnicalSupport: true
  });

  assert.equal(typeof sanitized, 'string');
  // Must strip all personal/store/phone leaks
  assert.equal(/emanuel/i.test(sanitized), false, `Must strip client name Emanuel: ${sanitized}`);
  assert.equal(/peixaria/i.test(sanitized), false, `Must strip store reference peixaria: ${sanitized}`);
  assert.equal(/95464/i.test(sanitized), false, `Must strip phone digits: ${sanitized}`);
  assert.equal(
    /outro\s+cliente\s+tamb[eé]m\s+teve/i.test(sanitized),
    false,
    `Must strip cross-client leak phrase: ${sanitized}`
  );

  // Must preserve exact PayGo technical signature
  assert.ok(sanitized.includes('OPS! ALGO DEU ERRADO'), 'Must preserve OPS! ALGO DEU ERRADO');
  assert.ok(
    sanitized.includes('Pagamento não realizado - (TEF) QUEDA DE CONEXÃO'),
    'Must preserve Pagamento não realizado - (TEF) QUEDA DE CONEXÃO'
  );
  assert.ok(sanitized.includes('PayGo'), 'Must preserve PayGo');

  // Must include neutral references & cross-client privacy guardrail
  assert.ok(/\bo cliente\b|\ba loja\b/i.test(sanitized), 'Must use neutral terms ("o cliente" / "a loja")');
  assert.ok(
    /abrir[aá]?\s+chamado|abrir\s+(?:um\s+)?chamado/i.test(sanitized) &&
      /sem\s+(?:jamais\s+|nunca\s+)?mencionar\s+outros\s+clientes/i.test(sanitized),
    `Must append cross-client privacy guardrail: ${sanitized}`
  );
});

test('Deliverable 2 — executeCrmCopilotInteraction feeds [Visão IA] OCR summaries to rule-extractor, anonymizes learned rules, and scopes instance_id to Suporte X-Point without polluting commercial inboxes', async () => {
  const contactId = '00000000-0000-4000-8000-00000000c999';
  const convId = '00000000-0000-4000-8000-00000000e999';

  const db = createInMemorySupabase({
    companies: [
      {
        id: XPOINT_TENANT_ID,
        name: 'X-Point Soluções',
        settings: XPOINT_COMPANY_SETTINGS
      }
    ],
    contacts: [
      {
        id: contactId,
        tenant_id: XPOINT_TENANT_ID,
        instance_id: SUPORTE_XPOINT_INSTANCE_ID,
        name: 'Emanuel',
        custom_name: 'Emanuel - Peixaria',
        phone: '5511954649519',
        whatsapp_jid: '5511954649519@s.whatsapp.net'
      }
    ],
    conversations: [
      {
        id: convId,
        tenant_id: XPOINT_TENANT_ID,
        contact_id: contactId,
        instance_id: SUPORTE_XPOINT_INSTANCE_ID,
        status: 'open',
        ai_paused: true
      }
    ],
    whatsapp_instances: [
      {
        id: SUPORTE_XPOINT_INSTANCE_ID,
        tenant_id: XPOINT_TENANT_ID,
        display_name: 'Suporte X-Point',
        settings: { display_name: 'Suporte X-Point', bot_active: true, chat_enabled: true }
      }
    ],
    bots: [
      {
        ...SUPPORT_BOT_SETTINGS,
        tenant_id: XPOINT_TENANT_ID,
        status: 'active',
        autoReply: true,
        channels: [SUPORTE_XPOINT_INSTANCE_ID]
      }
    ],
    messages: [
      {
        id: 'msg-totem-photo',
        tenant_id: XPOINT_TENANT_ID,
        conversation_id: convId,
        instance_id: SUPORTE_XPOINT_INSTANCE_ID,
        sender_type: 'client',
        direction: 'inbound',
        message_type: 'image',
        text_content: '📸 Imagem / Foto',
        media_url: 'https://example.supabase.co/storage/v1/object/public/chat_media/totem_tef.jpg',
        media_metadata: {
          mime_type: 'image/jpeg',
          image_analysis:
            '1. TIPO: Foto da tela do Totem de Autoatendimento.\n2. OCR: Título "OPS! ALGO DEU ERRADO", subtítulo "Pagamento não realizado - (TEF) QUEDA DE CONEXÃO", botão "VOLTAR E TENTAR NOVAMENTE".'
        },
        timestamp: new Date(Date.now() - 120_000).toISOString()
      }
    ],
    contact_notes: []
  });

  const capturedPlannerPrompts = [];
  const fakeGenAI = {
    getGenerativeModel() {
      return {
        async generateContent(promptInput) {
          const promptStr = typeof promptInput === 'string' ? promptInput : JSON.stringify(promptInput);
          capturedPlannerPrompts.push(promptStr);
          return {
            response: {
              text: () =>
                JSON.stringify({
                  actions: ['LEARN_RAG_RULE'],
                  ragRules: [
                    {
                      title: 'Falha TEF PayGo Queda de Conexão (Caso Emanuel)',
                      ruleMarkdown:
                        'Quando o cliente Emanuel (11 95464-9519) da peixaria enviar print com "OPS! ALGO DEU ERRADO" e "Pagamento não realizado - (TEF) QUEDA DE CONEXÃO" ("VOLTAR E TENTAR NOVAMENTE"), informar que vamos abrir chamado técnico na PayGo e avisar assim que responderem por e-mail.'
                    }
                  ],
                  operatorReply: 'Regra técnica aprendida e salva na Base RAG do Suporte X-Point!'
                })
            }
          };
        }
      };
    }
  };

  const result = await crmCopilot.executeCrmCopilotInteraction({
    supabase: db,
    tenantId: XPOINT_TENANT_ID,
    contactId,
    conversationId: convId,
    operatorName: 'Ronaldo',
    instructionText:
      'Grave na base de conhecimento: quando aparecer esse erro da foto do TEF, informe que vamos abrir chamado técnico na PayGo e avisaremos assim que retornarem por e-mail.',
    deps: {
      genAI: fakeGenAI,
      skipGastrofoodScheduleFetch: true
    }
  });

  assert.equal(result.ok, true);
  assert.deepEqual(result.actions, ['LEARN_RAG_RULE']);

  // 1. Planner prompt MUST have received the [Visão IA] OCR summary from media_metadata.image_analysis!
  assert.ok(capturedPlannerPrompts.length >= 1, 'Planner Gemini must be called');
  assert.ok(
    capturedPlannerPrompts[0].includes('OPS! ALGO DEU ERRADO') &&
      capturedPlannerPrompts[0].includes('Pagamento não realizado - (TEF) QUEDA DE CONEXÃO'),
    `Planner prompt did not include recent [Visão IA] OCR analysis! Prompt was:\n${capturedPlannerPrompts[0]}`
  );

  // 2. Saved document & chunks MUST be scoped to Suporte X-Point (b00f4ecc-b9c5-488d-9b7c-90e2189a1f4d), NOT global null!
  assert.equal(db.tables.knowledge_documents.length, 1);
  const savedDoc = db.tables.knowledge_documents[0];
  assert.equal(
    savedDoc.instance_id,
    SUPORTE_XPOINT_INSTANCE_ID,
    'Learned support rule document must be scoped to Suporte X-Point instance_id so commercial inboxes are not polluted'
  );
  assert.ok(db.tables.knowledge_chunks.length >= 1, 'At least one RAG chunk must be persisted');
  for (const ch of db.tables.knowledge_chunks) {
    assert.equal(
      ch.instance_id,
      SUPORTE_XPOINT_INSTANCE_ID,
      'Every chunk must carry Suporte X-Point instance_id'
    );
    assert.equal(/emanuel/i.test(ch.content), false, `Chunk leaked client name Emanuel: ${ch.content}`);
    assert.equal(/peixaria/i.test(ch.content), false, `Chunk leaked store peixaria: ${ch.content}`);
    assert.equal(/95464/i.test(ch.content), false, `Chunk leaked phone digits: ${ch.content}`);
    assert.ok(ch.content.includes('OPS! ALGO DEU ERRADO'), 'Chunk must preserve OPS! ALGO DEU ERRADO');
    assert.ok(
      ch.content.includes('Pagamento não realizado - (TEF) QUEDA DE CONEXÃO'),
      'Chunk must preserve Pagamento não realizado - (TEF) QUEDA DE CONEXÃO'
    );
  }
});

test('EventProcessor Layer 1 & Restaurant RAG Scope Non-Regression — EventProcessor silences support "Ok" before AutomationWorker and non-support restaurant keeps global instance_id: null', async () => {
  const convId = '00000000-0000-4000-8000-00000000e777';
  const db = createInMemorySupabase({
    messages: [
      {
        id: 'msg-out-1',
        tenant_id: XPOINT_TENANT_ID,
        conversation_id: convId,
        instance_id: SUPORTE_XPOINT_INSTANCE_ID,
        sender_type: 'bot',
        direction: 'outbound',
        message_type: 'text',
        text_content: LUNA_EMANUEL_OUTBOUND_1313,
        timestamp: new Date(Date.now() - 20_000).toISOString()
      },
      {
        id: 'msg-in-1',
        whatsapp_message_id: 'WA_OK_1',
        tenant_id: XPOINT_TENANT_ID,
        conversation_id: convId,
        instance_id: SUPORTE_XPOINT_INSTANCE_ID,
        sender_type: 'client',
        direction: 'inbound',
        message_type: 'text',
        text_content: 'Ok',
        timestamp: new Date().toISOString()
      }
    ]
  });

  const prevDb = EventProcessor.db;
  EventProcessor.db = db;
  try {
    const suppressedOk = await EventProcessor._shouldSuppressTechnicalSupportSilentAck({
      tenantId: XPOINT_TENANT_ID,
      instanceId: SUPORTE_XPOINT_INSTANCE_ID,
      conversationId: convId,
      instanceConfig: { display_name: 'Suporte X-Point' },
      botSettings: SUPPORT_BOT_SETTINGS,
      inboundText: 'Ok',
      msgType: 'text',
      currentMessageId: 'msg-in-1',
      currentWhatsappMessageId: 'WA_OK_1'
    });
    assert.equal(suppressedOk, true, 'EventProcessor must silence "Ok" on Suporte X-Point');

    const suppressedOngoingIssue = await EventProcessor._shouldSuppressTechnicalSupportSilentAck({
      tenantId: XPOINT_TENANT_ID,
      instanceId: SUPORTE_XPOINT_INSTANCE_ID,
      conversationId: convId,
      instanceConfig: { display_name: 'Suporte X-Point' },
      botSettings: SUPPORT_BOT_SETTINGS,
      inboundText: 'Ok, mas o caixa 2 ainda está travado',
      msgType: 'text'
    });
    assert.equal(suppressedOngoingIssue, false, 'EventProcessor must NOT silence ongoing problem');
  } finally {
    EventProcessor.db = prevDb;
  }

  // Non-regression: commercial restaurant inbox keeps instance_id = null so all restaurant channels & Simulator share house rules
  const restScope = crmCopilot.resolveCopilotRagTargetInstanceId({
    conversation: { instance_id: '11111111-2222-4333-8444-555555555555' },
    instanceConfig: { display_name: 'Burguer Plus Delivery' },
    botsData: [
      {
        id: 'bot-pedidos',
        name: 'Luna Pedidos',
        role: 'luna pedido',
        status: 'active',
        channels: ['11111111-2222-4333-8444-555555555555'],
        enabled_endpoints: ['cardapio', 'pedido']
      }
    ]
  });
  assert.equal(restScope.isTechnicalSupport, false);
  assert.equal(restScope.targetInstanceId, null);

  // Heuristic fallback (genAI: null) ALSO enriches rule with recent [Visão IA] OCR when operator references "esse erro da foto"
  const fbContactId = '00000000-0000-4000-8000-00000000c888';
  const fbConvId = '00000000-0000-4000-8000-00000000e888';
  const fbDb = createInMemorySupabase({
    companies: [{ id: XPOINT_TENANT_ID, name: 'X-Point Soluções', settings: XPOINT_COMPANY_SETTINGS }],
    contacts: [
      {
        id: fbContactId,
        tenant_id: XPOINT_TENANT_ID,
        instance_id: SUPORTE_XPOINT_INSTANCE_ID,
        name: 'Emanuel',
        phone: '5511954649519'
      }
    ],
    conversations: [
      {
        id: fbConvId,
        tenant_id: XPOINT_TENANT_ID,
        contact_id: fbContactId,
        instance_id: SUPORTE_XPOINT_INSTANCE_ID,
        status: 'open',
        ai_paused: true
      }
    ],
    messages: [
      {
        id: 'msg-img-fb',
        tenant_id: XPOINT_TENANT_ID,
        conversation_id: fbConvId,
        sender_type: 'client',
        direction: 'inbound',
        message_type: 'image',
        text_content: '📸 Imagem / Foto',
        media_metadata: {
          image_analysis:
            'OPS! ALGO DEU ERRADO — Pagamento não realizado - (TEF) QUEDA DE CONEXÃO — VOLTAR E TENTAR NOVAMENTE'
        }
      }
    ]
  });

  const fbRes = await crmCopilot.executeCrmCopilotInteraction({
    supabase: fbDb,
    tenantId: XPOINT_TENANT_ID,
    contactId: fbContactId,
    conversationId: fbConvId,
    operatorName: 'Ronaldo',
    instructionText:
      'Anote na base: quando aparecer esse erro da foto do TEF no cliente Emanuel, informe que vamos abrir chamado na PayGo.',
    deps: {
      genAI: null,
      skipGastrofoodScheduleFetch: true
    }
  });

  assert.equal(fbRes.ok, true);
  assert.equal(fbDb.tables.knowledge_documents[0].instance_id, SUPORTE_XPOINT_INSTANCE_ID);
  const allChunkText = fbDb.tables.knowledge_chunks.map((c) => c.content).join('\n');
  assert.ok(allChunkText.includes('OPS! ALGO DEU ERRADO'));
  assert.ok(allChunkText.includes('Pagamento não realizado - (TEF) QUEDA DE CONEXÃO'));
  assert.equal(/emanuel/i.test(allChunkText), false);
});

test('2-Stage Support Closure Protocol — Stage 1 (resolution confirmation / cordial wishes before final farewell) NEVER suppresses and overrides mistaken [SILENCIO_ENCERRAMENTO]; Stage 2 (post-farewell "Ok"/"Obrigado"/"Igualmente"/"Amém"/"👍") stays 100% silent', async () => {
  const {
    classifyTechnicalSupportClosureStage,
    isAlreadyFinalFarewellMessage,
    shouldSuppressTechnicalSupportClosingAck,
    interceptSilentClosureToken
  } = domainCapabilities;

  assert.equal(typeof classifyTechnicalSupportClosureStage, 'function');
  assert.equal(typeof isAlreadyFinalFarewellMessage, 'function');

  const lmTestPromptOutbound =
    'O nosso técnico acabou de atualizar o sistema por aqui!\n\nPoderia testar a emissão do cupom fiscal agora para ver se deu certo?';
  const declarativeStepsOutbound =
    'O nosso técnico acabou de atualizar o certificado no servidor. Pode testar a emissão do cupom fiscal.';

  assert.equal(isAlreadyFinalFarewellMessage(lmTestPromptOutbound), false);
  assert.equal(isAlreadyFinalFarewellMessage(declarativeStepsOutbound), false);
  assert.equal(isAlreadyFinalFarewellMessage(LUNA_EMANUEL_OUTBOUND_1313), false);

  // Stage 1A: Exact L&M consolidated turn ("Sim deu certo\nObrigada e Feliz 2027")
  const lmStage1 = classifyTechnicalSupportClosureStage({
    inboundText: 'Sim deu certo\nObrigada e Feliz 2027',
    lastOutboundText: lmTestPromptOutbound
  });
  assert.equal(lmStage1.stage, 'stage1_needs_polite_closure');
  assert.equal(lmStage1.hasResolutionConfirmation, true);
  assert.equal(lmStage1.hasCordialWishes, true);

  assert.equal(
    shouldSuppressTechnicalSupportClosingAck({
      isTechnicalSupport: true,
      inboundText: 'Sim deu certo\nObrigada e Feliz 2027',
      hasMedia: false,
      lastOutboundText: lmTestPromptOutbound
    }),
    false
  );

  // Stage 1B: Resolution confirmations & cordial wishes even after declarative outbound without "?"
  for (const stage1Inbound of [
    'Sim, deu certo!',
    'Tudo certo',
    'Funcionou',
    'Funcionou, obrigada!',
    'Resolveu',
    'Já voltou ao normal',
    'Já emitiu o cupom',
    'Imprimiu certinho',
    'Obrigada e Feliz 2027',
    'Obrigado, feliz ano novo!',
    'Valeu, boas festas!',
    'Obrigado, bom fim de semana!'
  ]) {
    const st = classifyTechnicalSupportClosureStage({
      inboundText: stage1Inbound,
      lastOutboundText: declarativeStepsOutbound
    });
    assert.equal(
      st.stage,
      'stage1_needs_polite_closure',
      `Expected Stage 1 for "${stage1Inbound}", got ${st.stage}`
    );
    assert.equal(
      shouldSuppressTechnicalSupportClosingAck({
        isTechnicalSupport: true,
        inboundText: stage1Inbound,
        hasMedia: false,
        lastOutboundText: declarativeStepsOutbound
      }),
      false,
      `Must NEVER suppress Stage 1 message "${stage1Inbound}"`
    );
  }

  // Negated resolution or new problem/question must NOT be classified as Stage 1 closure
  for (const activeProblemInbound of [
    'Não deu certo',
    'Ainda não funcionou',
    'Deu certo no caixa 1, mas o caixa 2 ainda está com erro',
    'Deu certo! Como faço para tirar o relatório mensal?'
  ]) {
    const st = classifyTechnicalSupportClosureStage({
      inboundText: activeProblemInbound,
      lastOutboundText: lmTestPromptOutbound
    });
    assert.notEqual(
      st.stage,
      'stage1_needs_polite_closure',
      `Active support turn "${activeProblemInbound}" must not be Stage 1 closure`
    );
  }

  // Stage 1 Override when LLM mistakenly emits [SILENCIO_ENCERRAMENTO]
  const overridden = interceptSilentClosureToken('[SILENCIO_ENCERRAMENTO]', {
    isTechnicalSupport: true,
    inboundText: 'Sim deu certo\nObrigada e Feliz 2027',
    lastOutboundText: lmTestPromptOutbound
  });
  assert.equal(overridden.silentAck, false);
  assert.ok(overridden.text.length > 20);
  assert.match(overridden.text, /Feliz 2027/i);
  assert.equal(overridden.text.includes('?'), false, 'Stage 1 closure must contain ZERO questions');
  assert.equal(
    overridden.text.trim().split('\n').filter(Boolean).length <= 2,
    true,
    'Stage 1 closure fallback must be at most 2 short lines'
  );

  // Stage 2: Once we sent our final farewell (including messages containing "funcionou" / "voltou ao normal" / "Feliz 2027"),
  // subsequent "Ok", "Obrigado", "Obrigada 👍", "Valeu, igualmente", "Igualmente", "Amém", "👍" MUST be 100% suppressed!
  const finalFarewellVariants = [
    overridden.text,
    'Que ótimo que funcionou e voltou ao normal! 😊 Muito obrigada pelo retorno e um excelente e Feliz 2027 para vocês também! Precisando, estamos à disposição.',
    'Maravilha que resolveu! Agradecemos o retorno e seguimos à disposição sempre que precisar. Bom trabalho!'
  ];

  for (const farewellMsg of finalFarewellVariants) {
    assert.equal(
      isAlreadyFinalFarewellMessage(farewellMsg),
      true,
      `Expected farewell to be recognized: "${farewellMsg}"`
    );

    for (const stage2Inbound of [
      'Ok',
      'Obrigado',
      'Obrigada',
      'Obrigada 👍',
      'Valeu',
      'Valeu, igualmente',
      'Igualmente',
      'Amém',
      '👍',
      'Obrigada, feliz 2027 pra vocês também!'
    ]) {
      assert.equal(
        shouldSuppressTechnicalSupportClosingAck({
          isTechnicalSupport: true,
          inboundText: stage2Inbound,
          hasMedia: false,
          lastOutboundText: farewellMsg
        }),
        true,
        `Expected Stage 2 "${stage2Inbound}" after farewell "${farewellMsg}" to be 100% suppressed`
      );
    }
  }

  // End-to-End 2-turn cycle inside AutomationWorker + EventProcessor (simulating L&M Turn 1 + Turn 2)
  const convId = '00000000-0000-4000-8000-000000002027';
  const contactId = '00000000-0000-4000-8000-0000000c2027';
  const t0 = Date.now();
  const db = createInMemorySupabase({
    companies: [
      {
        id: XPOINT_TENANT_ID,
        name: 'X-Point Soluções',
        global_ai_enabled: true,
        settings: XPOINT_COMPANY_SETTINGS
      }
    ],
    contacts: [
      {
        id: contactId,
        tenant_id: XPOINT_TENANT_ID,
        name: 'L&M',
        phone: '5511950357303',
        whatsapp_jid: '5511950357303@s.whatsapp.net',
        bot_status: 'active'
      }
    ],
    conversations: [
      {
        id: convId,
        tenant_id: XPOINT_TENANT_ID,
        contact_id: contactId,
        instance_id: SUPORTE_XPOINT_INSTANCE_ID,
        status: 'bot',
        ai_paused: false
      }
    ],
    messages: [
      {
        id: 'msg-copilot-1703',
        tenant_id: XPOINT_TENANT_ID,
        conversation_id: convId,
        instance_id: SUPORTE_XPOINT_INSTANCE_ID,
        sender_type: 'bot',
        direction: 'outbound',
        message_type: 'text',
        text_content: lmTestPromptOutbound,
        timestamp: new Date(t0 - 120_000).toISOString()
      },
      {
        id: 'msg-lm-1706-1',
        tenant_id: XPOINT_TENANT_ID,
        conversation_id: convId,
        instance_id: SUPORTE_XPOINT_INSTANCE_ID,
        sender_type: 'client',
        direction: 'inbound',
        message_type: 'text',
        text_content: 'Sim deu certo',
        timestamp: new Date(t0 - 8_000).toISOString()
      },
      {
        id: 'msg-lm-1706-2',
        whatsapp_message_id: 'WA_LM_2027',
        tenant_id: XPOINT_TENANT_ID,
        conversation_id: convId,
        instance_id: SUPORTE_XPOINT_INSTANCE_ID,
        sender_type: 'client',
        direction: 'inbound',
        message_type: 'text',
        text_content: 'Obrigada e Feliz 2027',
        timestamp: new Date(t0 - 2_000).toISOString()
      }
    ]
  });

  const origGetGenAI = AutomationWorker.getGenAI.bind(AutomationWorker);
  const prevEpDb = EventProcessor.db;
  EventProcessor.db = db;
  let llmCalls = 0;

  // Even if LLM mistakenly returned [SILENCIO_ENCERRAMENTO] on Turn 1, AutomationWorker MUST override and reply warmly!
  AutomationWorker.getGenAI = () => ({
    getGenerativeModel() {
      return {
        async generateContent() {
          llmCalls += 1;
          return {
            response: {
              text: () => '[SILENCIO_ENCERRAMENTO]',
              functionCalls: () => [],
              candidates: [{ content: { parts: [{ text: '[SILENCIO_ENCERRAMENTO]' }] } }]
            }
          };
        }
      };
    }
  });

  try {
    const epSuppressedTurn1 = await EventProcessor._shouldSuppressTechnicalSupportSilentAck({
      tenantId: XPOINT_TENANT_ID,
      instanceId: SUPORTE_XPOINT_INSTANCE_ID,
      conversationId: convId,
      instanceConfig: { display_name: 'Suporte X-Point' },
      botSettings: SUPPORT_BOT_SETTINGS,
      inboundText: 'Obrigada e Feliz 2027',
      msgType: 'text',
      currentMessageId: 'msg-lm-1706-2',
      currentWhatsappMessageId: 'WA_LM_2027'
    });
    assert.equal(epSuppressedTurn1, false, 'EventProcessor must NEVER suppress Stage 1');

    const turn1Reply = await AutomationWorker.generateResponse({
      tenantId: XPOINT_TENANT_ID,
      instanceId: SUPORTE_XPOINT_INSTANCE_ID,
      conversationId: convId,
      contactId,
      jid: '5511950357303@s.whatsapp.net',
      textMessage: 'Sim deu certo\nObrigada e Feliz 2027',
      messageType: 'text',
      botId: SUPPORT_BOT_SETTINGS.id,
      botSettings: SUPPORT_BOT_SETTINGS,
      supabaseClient: db
    });

    assert.equal(typeof turn1Reply, 'string');
    assert.match(turn1Reply, /Feliz 2027/i);
    assert.equal(turn1Reply.includes('?'), false);
    assert.equal(llmCalls, 1);

    // Persist bot's Stage 1 closing farewell, then client sends Turn 2 ("Valeu, igualmente")
    db.tables.messages.push({
      id: 'msg-bot-farewell',
      tenant_id: XPOINT_TENANT_ID,
      conversation_id: convId,
      instance_id: SUPORTE_XPOINT_INSTANCE_ID,
      sender_type: 'bot',
      direction: 'outbound',
      message_type: 'text',
      text_content: turn1Reply,
      timestamp: new Date(t0 + 1_000).toISOString()
    });
    db.tables.messages.push({
      id: 'msg-lm-turn2',
      whatsapp_message_id: 'WA_LM_TURN2',
      tenant_id: XPOINT_TENANT_ID,
      conversation_id: convId,
      instance_id: SUPORTE_XPOINT_INSTANCE_ID,
      sender_type: 'client',
      direction: 'inbound',
      message_type: 'text',
      text_content: 'Valeu, igualmente',
      timestamp: new Date(t0 + 10_000).toISOString()
    });

    const epSuppressedTurn2 = await EventProcessor._shouldSuppressTechnicalSupportSilentAck({
      tenantId: XPOINT_TENANT_ID,
      instanceId: SUPORTE_XPOINT_INSTANCE_ID,
      conversationId: convId,
      instanceConfig: { display_name: 'Suporte X-Point' },
      botSettings: SUPPORT_BOT_SETTINGS,
      inboundText: 'Valeu, igualmente',
      msgType: 'text',
      currentMessageId: 'msg-lm-turn2',
      currentWhatsappMessageId: 'WA_LM_TURN2'
    });
    assert.equal(epSuppressedTurn2, true, 'EventProcessor must suppress Stage 2 post-farewell ack');

    const turn2Res = await AutomationWorker.generateResponse({
      tenantId: XPOINT_TENANT_ID,
      instanceId: SUPORTE_XPOINT_INSTANCE_ID,
      conversationId: convId,
      contactId,
      jid: '5511950357303@s.whatsapp.net',
      textMessage: 'Valeu, igualmente',
      messageType: 'text',
      botId: SUPPORT_BOT_SETTINGS.id,
      botSettings: SUPPORT_BOT_SETTINGS,
      supabaseClient: db
    });
    assert.deepEqual({ silentAck: turn2Res?.silentAck, text: turn2Res?.text }, { silentAck: true, text: '' });
    assert.equal(llmCalls, 1, 'Stage 2 must short-circuit pre-LLM with 0 extra Gemini calls');
  } finally {
    AutomationWorker.getGenAI = origGetGenAI;
    EventProcessor.db = prevEpDb;
  }
});

test('CrmCopilot conversation_steering — "peça para o cliente testar agora" (even combined with RAG teaching) unpauses AI and avoids stamping stale Escalar_humano attribution', async () => {
  const signalsCombined = crmCopilot.analyzeOperatorIntentSignals(
    'Salve na base essa solução do HTTP 403 e peça para o cliente testar agora',
    { mode: 'conversation_steering', hasActiveConversation: true }
  );
  assert.equal(signalsCombined.hasExplicitRagTeach, true);
  assert.equal(signalsCombined.hasCustomerOutreach, true);

  const normalizedPlan = crmCopilot.normalizeCopilotPlan(
    { actions: ['LEARN_RAG_RULE'] },
    'Salve na base essa solução do HTTP 403 e peça para o cliente testar agora',
    { mode: 'conversation_steering', hasActiveConversation: true }
  );
  assert.ok(normalizedPlan.actions.includes('NOTIFY_CUSTOMER'));
  assert.ok(normalizedPlan.actions.includes('RESUME_PAUSED_CONVERSATION'));
});
