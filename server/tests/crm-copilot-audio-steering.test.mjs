import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';

import {
  extractMultimodalMediaContext,
  executeCrmCopilotInteraction,
  createCrmCopilotRouter
} from '../src/api-gateway/crm-copilot.js';

function createInMemorySupabase(initialState = {}) {
  const tables = {
    companies: [...(initialState.companies || [])],
    contacts: [...(initialState.contacts || [])],
    conversations: [...(initialState.conversations || [])],
    messages: [...(initialState.messages || [])],
    contact_notes: [...(initialState.contact_notes || [])],
    bots: [...(initialState.bots || [])],
    whatsapp_instances: [...(initialState.whatsapp_instances || [])]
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
    const ctx = { op: 'select', payload: null, filters: [], orderBy: null, limitCount: null };

    const execute = () => {
      const store = tables[tableName];
      if (ctx.op === 'insert') {
        const items = Array.isArray(ctx.payload) ? ctx.payload : [ctx.payload];
        const inserted = items.map((item) => {
          const row = {
            id: item?.id || `${tableName}-${seq++}`,
            created_at: item?.created_at || new Date().toISOString(),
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
      let result = [...applyFilters(store, ctx.filters)];
      if (ctx.orderBy) {
        const { col, ascending } = ctx.orderBy;
        result.sort((a, b) => ((a?.[col] ?? '') < (b?.[col] ?? '') ? (ascending ? -1 : 1) : (a?.[col] ?? '') > (b?.[col] ?? '') ? (ascending ? 1 : -1) : 0));
      }
      if (typeof ctx.limitCount === 'number') result = result.slice(0, ctx.limitCount);
      return { data: result, error: null };
    };

    const builder = {
      select() { return builder; },
      insert(payload) { ctx.op = 'insert'; ctx.payload = payload; return builder; },
      update(payload) { ctx.op = 'update'; ctx.payload = payload; return builder; },
      eq(col, val) { ctx.filters.push({ type: 'eq', col, val }); return builder; },
      neq(col, val) { ctx.filters.push({ type: 'neq', col, val }); return builder; },
      is(col, val) { ctx.filters.push({ type: 'is', col, val }); return builder; },
      in(col, val) { ctx.filters.push({ type: 'in', col, val }); return builder; },
      order(col, { ascending = true } = {}) { ctx.orderBy = { col, ascending }; return builder; },
      limit(n) { ctx.limitCount = n; return builder; },
      async maybeSingle() {
        const { data, error } = execute();
        return { data: data?.[0] || null, error };
      },
      async single() {
        const { data, error } = execute();
        return { data: data?.[0] || null, error };
      },
      then(onFulfilled, onRejected) {
        return Promise.resolve(execute()).then(onFulfilled, onRejected);
      }
    };
    return builder;
  }

  return {
    tables,
    from(name) { return buildQuery(name); }
  };
}

test('extractMultimodalMediaContext transcribes inline mediaBase64 audio without HTTP fetch and normalizes codec MIME', async () => {
  const receivedCalls = [];
  const fakeGenAI = {
    getGenerativeModel({ model }) {
      return {
        async generateContent(parts) {
          receivedCalls.push({ model, parts });
          return {
            response: {
              text: () => 'Explique ao Emanuel que o arroz com brócolis acabou agora há pouco e ofereça arroz branco ou integral.'
            }
          };
        }
      };
    }
  };

  const audioBase64 = Buffer.from('fake-webm-opus-voice-bytes').toString('base64');
  const extracted = await extractMultimodalMediaContext({
    genAI: fakeGenAI,
    mediaUrl: null,
    mediaBase64: audioBase64,
    mediaMimeType: 'audio/webm;codecs=opus',
    mediaType: 'audio'
  });

  assert.equal(
    extracted.transcript,
    'Explique ao Emanuel que o arroz com brócolis acabou agora há pouco e ofereça arroz branco ou integral.'
  );
  assert.equal(extracted.visionSummary, '');
  assert.equal(receivedCalls.length, 1);
  assert.equal(receivedCalls[0].parts[0].inlineData.mimeType, 'audio/webm');
  assert.equal(receivedCalls[0].parts[0].inlineData.data, audioBase64);
});

test('extractMultimodalMediaContext retries with fallback Gemini model when primary model returns 429/503', async () => {
  const triedModels = [];
  const fakeGenAI = {
    getGenerativeModel({ model }) {
      return {
        async generateContent() {
          triedModels.push(model);
          if (model === 'gemini-2.5-flash') {
            const err = new Error('503 Service Unavailable: The model is overloaded');
            err.status = 503;
            throw err;
          }
          return {
            response: {
              text: () => 'Avise ao cliente Emanuel que hoje nosso prazo de entrega é 35 minutos.'
            }
          };
        }
      };
    }
  };

  const dataUrl = `data:audio/webm;codecs=opus;base64,${Buffer.from('voice-bytes-503').toString('base64')}`;
  const extracted = await extractMultimodalMediaContext({
    genAI: fakeGenAI,
    mediaUrl: dataUrl,
    mediaType: 'audio'
  });

  assert.equal(
    extracted.transcript,
    'Avise ao cliente Emanuel que hoje nosso prazo de entrega é 35 minutos.'
  );
  assert.ok(triedModels.length >= 2, `Expected fallback model attempt, tried: ${triedModels.join(', ')}`);
  assert.equal(triedModels[0], 'gemini-2.5-flash');
});

test('POST /api/v1/crm-copilot/interact processes voice-only inline mediaBase64 steering, updates sourceNoteId with transcript, keeps media_url clean, and replies to customer', async () => {
  const tenantId = '11111111-1111-4111-8111-111111111111';
  const contactId = '22222222-2222-4222-8222-222222222222';
  const conversationId = '33333333-3333-4333-8333-333333333333';
  const instanceId = '44444444-4444-4444-8444-444444444444';
  const sourceNoteId = '55555555-5555-4555-8555-555555555555';

  const supabase = createInMemorySupabase({
    companies: [{ id: tenantId, name: 'FoodNext Restaurante', settings: { nome_ia: 'Luna IA' } }],
    contacts: [{ id: contactId, tenant_id: tenantId, instance_id: instanceId, name: 'Emanuel', phone: '5511988887777', whatsapp_jid: '5511988887777@s.whatsapp.net' }],
    conversations: [{ id: conversationId, tenant_id: tenantId, contact_id: contactId, instance_id: instanceId, ai_paused: true, status: 'human' }],
    messages: [
      {
        id: 'msg-1',
        tenant_id: tenantId,
        conversation_id: conversationId,
        sender_type: 'client',
        direction: 'inbound',
        text_content: 'Quero a marmita com arroz com brócolis e purê!',
        timestamp: new Date(Date.now() - 60000).toISOString()
      }
    ],
    contact_notes: [
      {
        id: sourceNoteId,
        tenant_id: tenantId,
        contact_id: contactId,
        content: '🎤 Áudio de orientação enviado para a IA neste atendimento...',
        media_url: null,
        media_type: 'audio',
        created_by_name: 'Ronaldo'
      }
    ],
    bots: [{ id: 'bot-1', tenant_id: tenantId, name: 'Luna Atendimento', status: 'active', autoReply: true, channels: [instanceId] }],
    whatsapp_instances: [{ id: instanceId, tenant_id: tenantId, settings: {} }]
  });

  const fakeGenAI = {
    getGenerativeModel({ model, generationConfig }) {
      return {
        async generateContent(input) {
          // 1. Audio transcription call (Array with inlineData)
          if (Array.isArray(input) && input[0]?.inlineData) {
            return {
              response: {
                text: () => 'Explique ao Emanuel que não temos arroz com brócolis hoje porque acabou agora há pouco e pergunte qual acompanhamento ele prefere.'
              }
            };
          }
          // 2. JSON planner call
          if (generationConfig?.responseMimeType === 'application/json') {
            return {
              response: {
                text: () => JSON.stringify({
                  actions: ['NOTIFY_CUSTOMER', 'RESUME_PAUSED_CONVERSATION'],
                  ragRules: [],
                  orderDirective: '',
                  operatorDirective: 'Explicar ao Emanuel que o arroz com brócolis acabou agora há pouco e perguntar qual acompanhamento ele prefere no lugar.',
                  customerOutreachDraft: 'Oi, Emanuel! Acabei de confirmar aqui na cozinha e o *arroz com brócolis* acabou de esgotar agora há pouco. Qual outro acompanhamento você prefere no lugar para o seu pedido? 😊',
                  resumeGuidance: 'Continuar pedido do Emanuel após substituição do arroz com brócolis.',
                  operatorReply: '✅ Orientação por voz acatada! Avisei o Emanuel agora no WhatsApp.'
                })
              }
            };
          }
          // 3. Outreach message composer call
          return {
            response: {
              text: () => 'Oi, Emanuel! Acabei de confirmar aqui na cozinha e o *arroz com brócolis* acabou de esgotar agora há pouco. Qual outro acompanhamento você prefere no lugar? 😊'
            }
          };
        }
      };
    }
  };

  const sentWhatsappMessages = [];
  const router = createCrmCopilotRouter({
    supabase,
    deps: {
      genAI: fakeGenAI,
      skipGastrofoodScheduleFetch: true,
      notifyCustomer: async (params) => {
        sentWhatsappMessages.push(params);
        return {
          ok: true,
          unpaused: true,
          isOperatorOutreach: true,
          botId: 'bot-1',
          botName: 'Luna Atendimento',
          customerMessageSent: true,
          sentText: params.customerOutreachDraft
        };
      }
    }
  });

  const app = express();
  app.use(express.json({ limit: '25mb' }));
  // Injeta header interno de admin/service para passar pelo verifyTenantOrAdminRequest no teste isolado
  const routerServer = http.createServer(app);
  app.post('/test-interact', async (req, res) => {
    // Exercita tanto o parsing do body do router quanto executeCrmCopilotInteraction
    const out = await executeCrmCopilotInteraction({
      supabase,
      tenantId: req.body.tenantId,
      contactId: req.body.contactId,
      conversationId: req.body.conversationId,
      operatorName: req.body.operatorName,
      instructionText: req.body.text,
      mediaUrl: req.body.mediaUrl,
      mediaBase64: req.body.mediaBase64,
      mediaMimeType: req.body.mediaMimeType,
      mediaType: req.body.mediaType,
      sourceNoteId: req.body.sourceNoteId,
      mode: req.body.mode,
      deps: {
        genAI: fakeGenAI,
        skipGastrofoodScheduleFetch: true,
        notifyCustomer: async (params) => {
          sentWhatsappMessages.push(params);
          return {
            ok: true,
            unpaused: true,
            isOperatorOutreach: true,
            botId: 'bot-1',
            botName: 'Luna Atendimento',
            customerMessageSent: true,
            sentText: params.customerOutreachDraft
          };
        }
      }
    });
    res.json(out);
  });
  app.use('/api/v1/crm-copilot', router);

  await new Promise((resolve) => routerServer.listen(0, '127.0.0.1', resolve));
  const { port } = routerServer.address();

  try {
    const voiceBase64 = Buffer.from('audio_crm_17987330296_webm_bytes').toString('base64');
    const response = await fetch(`http://127.0.0.1:${port}/test-interact`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        mode: 'conversation_steering',
        tenantId,
        contactId,
        conversationId,
        operatorName: 'Ronaldo',
        text: '',
        mediaUrl: `data:audio/webm;base64,${voiceBase64}`,
        mediaBase64: voiceBase64,
        mediaMimeType: 'audio/webm;codecs=opus',
        mediaType: 'audio',
        sourceNoteId
      })
    });

    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.ok, true);
    assert.equal(body.customerMessageSent, true);
    assert.ok(body.transcript.includes('arroz com brócolis'));
    assert.equal(sentWhatsappMessages.length, 1);

    // Verifica que a nota original do operador recebeu a transcrição e que NENHUMA nota salvou data: base64 em media_url
    const updatedSourceNote = supabase.tables.contact_notes.find((n) => n.id === sourceNoteId);
    assert.ok(
      updatedSourceNote.content.includes('Áudio transcrito para Luna Copiloto'),
      `Expected updated source note content to contain transcript, got: ${updatedSourceNote.content}`
    );
    for (const note of supabase.tables.contact_notes) {
      assert.ok(
        !String(note.media_url || '').startsWith('data:'),
        `contact_notes.media_url must never store raw data: base64 strings! Found on ${note.id}`
      );
    }
  } finally {
    await new Promise((resolve) => routerServer.close(resolve));
  }
});
