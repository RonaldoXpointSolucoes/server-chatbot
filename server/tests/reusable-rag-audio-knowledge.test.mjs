import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';

import {
  evaluateTechnicianAudioReusability,
  extractStructuredProblemSolutionKnowledge,
  persistReusableAudioToStorage,
  selectEligibleReusableRagAudioCandidates,
  resolveReusableRagAudioDirective,
  learnFromHumanTechnicianChatAudio
} from '../src/automation-worker/reusable-rag-media.js';
import {
  extractMultimodalMediaContext,
  executeCrmCopilotInteraction,
  createCrmCopilotRouter
} from '../src/api-gateway/crm-copilot.js';
import { hybridRetrieveKnowledge } from '../src/api-gateway/knowledge-curator.js';
import AutomationWorker from '../src/automation-worker/agent.js';
import EventProcessor from '../src/event-processor/index.js';

const SUPORTE_XPOINT_INSTANCE_ID = 'b00f4ecc-b9c5-488d-9b7c-90e2189a1f4d';
const XPOINT_TENANT_ID = '8b1e427b-2321-4ea7-9d7e-90e2189a1f4d';

const SUPPORT_BOT_SETTINGS = {
  id: '3b8ad6b3-6386-4703-bf52-76b87afd9e7b',
  name: 'Suporte Técnico X-Point (Autoatendimento & Triagem N1/N2)',
  description:
    'Agente oficial de Autoatendimento Técnico N1 (RAG-First) e Triagem N2 exclusivo da caixa Suporte X-Point.',
  enabled_endpoints: ['cep']
};

function createFakeEmbedder() {
  return async (text) => {
    const vec = new Float32Array(384);
    const str = String(text || '');
    for (let i = 0; i < str.length; i++) {
      vec[i % 384] += (str.charCodeAt(i) % 31) / 31;
    }
    let norm = 0;
    for (let i = 0; i < 384; i++) norm += vec[i] * vec[i];
    norm = Math.sqrt(norm) || 1;
    for (let i = 0; i < 384; i++) vec[i] = vec[i] / norm;
    return { data: vec };
  };
}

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
  const uploadedFiles = [];
  let seq = 1;

  function applyFilters(rows, filters) {
    return rows.filter((row) =>
      filters.every((f) => {
        if (f.type === 'eq') {
          if (f.col.includes('->>')) {
            const [jsonCol, key] = f.col.split('->>');
            return String(row?.[jsonCol]?.[key] ?? '') === String(f.val);
          }
          return row?.[f.col] === f.val;
        }
        if (f.type === 'neq') return row?.[f.col] !== f.val;
        if (f.type === 'is') return (row?.[f.col] ?? null) === f.val;
        if (f.type === 'in') return Array.isArray(f.val) && f.val.includes(row?.[f.col]);
        if (f.type === 'ilike') {
          const pattern = String(f.val || '').replace(/%/g, '').toLowerCase();
          return String(row?.[f.col] || '').toLowerCase().includes(pattern);
        }
        if (f.type === 'contains') {
          const target = row?.[f.col];
          if (!target || typeof target !== 'object') return false;
          return Object.entries(f.val || {}).every(([k, v]) => target[k] === v);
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
      ilike(col, val) {
        ctx.filters.push({ type: 'ilike', col, val });
        return builder;
      },
      contains(col, val) {
        ctx.filters.push({ type: 'contains', col, val });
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
    uploadedFiles,
    storage: {
      from(bucketName) {
        return {
          async upload(storagePath, buffer, options = {}) {
            uploadedFiles.push({
              bucketName,
              storagePath,
              buffer: Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer || ''),
              contentType: options.contentType || null,
              upsert: Boolean(options.upsert)
            });
            return { data: { path: storagePath }, error: null };
          },
          getPublicUrl(storagePath) {
            return {
              data: {
                publicUrl: `https://storage.chatboot.test/object/public/${bucketName}/${storagePath}`
              }
            };
          }
        };
      }
    },
    async rpc(fnName, params = {}) {
      if (fnName === 'match_knowledge_chunks_hybrid') {
        const rows = tables.knowledge_chunks
          .filter((c) => c.tenant_id === params.p_tenant_id)
          .filter((c) => !params.p_instance_id || !c.instance_id || c.instance_id === params.p_instance_id)
          .map((c) => ({
            id: c.id,
            document_id: c.document_id,
            instance_id: c.instance_id ?? null,
            document_name: c.metadata?.document_name || 'Base Técnica',
            content: c.content,
            metadata: c.metadata || {},
            vector_similarity: c._mockVectorSimilarity ?? 0.91,
            lexical_score: c._mockLexicalScore ?? 0.75,
            rrf_score: 0.08
          }));
        return { data: rows, error: null };
      }
      if (fnName === 'match_knowledge_chunks') {
        return { data: [], error: null };
      }
      return { data: [], error: null };
    },
    from(name) {
      return buildQuery(name);
    }
  };
}

test('Requirement 1 — extractMultimodalMediaContext and POST /api/v1/crm-copilot/interact process simultaneous attachments (Texto + Áudio + Imagem + Vídeo + PDF) while preserving backward compatibility', async () => {
  const seenMimeTypes = [];
  const fakeGenAI = {
    getGenerativeModel() {
      return {
        async generateContent(input) {
          if (Array.isArray(input) && input[0]?.inlineData) {
            const mime = input[0].inlineData.mimeType;
            seenMimeTypes.push(mime);
            if (mime.startsWith('audio/')) {
              return {
                response: {
                  text: () =>
                    'Quando a impressão sai pequena após trocar de computador, ajuste a escala do Windows para 100% em Configurações de Exibição e reabra o DataDivas.'
                }
              };
            }
            if (mime.startsWith('image/')) {
              return {
                response: {
                  text: () => 'OCR Print Windows: Escala e layout definida em 150% (Recomendado) no monitor Full HD.'
                }
              };
            }
            if (mime.startsWith('video/')) {
              return {
                response: {
                  text: () =>
                    'Passo a passo em vídeo mostrando clique direito na Área de Trabalho -> Configurações de Exibição -> Escala 100% -> Reinício do DataDivas.'
                }
              };
            }
            if (mime === 'application/pdf') {
              return {
                response: {
                  text: () => 'Manual técnico DataDivas: Impressoras térmicas 80mm exigem DPI/escala 100% no Windows 10/11.'
                }
              };
            }
          }
          return {
            response: {
              text: () =>
                JSON.stringify({
                  actions: ['NOTIFY_CUSTOMER', 'RESUME_PAUSED_CONVERSATION'],
                  ragRules: [],
                  operatorDirective: 'Orientar ajuste de escala do Windows para 100% e reabrir o DataDivas.',
                  customerOutreachDraft:
                    'Oi, Carlos! Para corrigir a impressão saindo pequena após a troca do computador, clique com o botão direito na área de trabalho, abra *Configurações de Exibição*, altere a escala para *100%* e reabra o DataDivas! 😊',
                  operatorReply: '✅ Orientação multimodal aplicada e enviada ao cliente.'
                })
            }
          };
        }
      };
    }
  };

  const attachments = [
    {
      mediaBase64: Buffer.from('fake-ogg-opus-audio').toString('base64'),
      mediaMimeType: 'audio/ogg; codecs=opus',
      mediaType: 'audio',
      fileName: 'explicacao_escala.ogg',
      durationSeconds: 18
    },
    {
      mediaBase64: Buffer.from('fake-png-screenshot').toString('base64'),
      mediaMimeType: 'image/png',
      mediaType: 'image',
      fileName: 'print_escala_150.png'
    },
    {
      mediaBase64: Buffer.from('fake-mp4-walkthrough').toString('base64'),
      mediaMimeType: 'video/mp4',
      mediaType: 'video',
      fileName: 'tutorial_datadivas.mp4'
    },
    {
      mediaBase64: Buffer.from('%PDF-1.4 fake manual').toString('base64'),
      mediaMimeType: 'application/pdf',
      mediaType: 'document',
      fileName: 'manual_impressao.pdf'
    }
  ];

  const multiOut = await extractMultimodalMediaContext({
    genAI: fakeGenAI,
    attachments
  });

  assert.ok(multiOut.transcript.includes('escala do Windows para 100%'));
  assert.ok(multiOut.visionSummary.includes('150%'));
  assert.ok(multiOut.videoSummary.includes('Configurações de Exibição'));
  assert.ok(multiOut.documentSummary.includes('80mm'));
  assert.equal(Array.isArray(multiOut.items), true);
  assert.equal(multiOut.items.length, 4);
  assert.deepEqual(seenMimeTypes, ['audio/ogg', 'image/png', 'video/mp4', 'application/pdf']);

  // Valida rota HTTP POST /api/v1/crm-copilot/interact com attachments simultâneos + aprendizado contínuo + storage permanente
  const contactId = '00000000-0000-4000-8000-00000000c101';
  const convId = '00000000-0000-4000-8000-00000000e101';
  const db = createInMemorySupabase({
    companies: [
      {
        id: XPOINT_TENANT_ID,
        name: 'X-Point Soluções',
        global_api_key: 'sk-xpoint-test',
        settings: { selectedCategory: 'software', nome_ia: 'X-Point Soluções' }
      }
    ],
    contacts: [
      {
        id: contactId,
        tenant_id: XPOINT_TENANT_ID,
        instance_id: SUPORTE_XPOINT_INSTANCE_ID,
        name: 'Carlos - Pizzaria Napoli',
        phone: '5511977776666',
        whatsapp_jid: '5511977776666@s.whatsapp.net'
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
        settings: { display_name: 'Suporte X-Point', isolate_inbox_rag: true }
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
        id: 'msg-client-scale',
        tenant_id: XPOINT_TENANT_ID,
        conversation_id: convId,
        instance_id: SUPORTE_XPOINT_INSTANCE_ID,
        sender_type: 'client',
        direction: 'inbound',
        message_type: 'text',
        text_content: 'Trocamos o computador do caixa e agora a impressão do cupom no DataDivas está saindo muito pequena!',
        timestamp: new Date(Date.now() - 45_000).toISOString()
      }
    ]
  });

  const app = express();
  app.use(express.json({ limit: '25mb' }));
  app.use(
    '/api/v1/crm-copilot',
    createCrmCopilotRouter({
      supabase: db,
      deps: {
        genAI: fakeGenAI,
        embedder: createFakeEmbedder(),
        skipGastrofoodScheduleFetch: true,
        notifyCustomer: async (params) => ({
          ok: true,
          unpaused: true,
          isOperatorOutreach: true,
          botId: SUPPORT_BOT_SETTINGS.id,
          botName: SUPPORT_BOT_SETTINGS.name,
          customerMessageSent: true,
          sentText: params.customerOutreachDraft
        })
      }
    })
  );

  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    const { port } = server.address();
    const res = await fetch(`http://127.0.0.1:${port}/api/v1/crm-copilot/interact`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-tenant-id': XPOINT_TENANT_ID,
        'x-api-key': 'sk-xpoint-test'
      },
      body: JSON.stringify({
        mode: 'conversation_steering',
        tenantId: XPOINT_TENANT_ID,
        contactId,
        conversationId: convId,
        operatorName: 'Ronaldo Técnico',
        text: 'Oriente o cliente sobre o ajuste de escala de exibição para 100% no Windows.',
        attachments
      })
    });

    const body = await res.json();
    assert.equal(res.status, 200, `Expected 200 OK, got ${res.status}: ${JSON.stringify(body)}`);
    assert.equal(body.ok, true);
    assert.ok(body.knowledgeLearningReport, 'Must return knowledgeLearningReport in JSON response');
    assert.equal(body.knowledgeLearningReport.learned, true);
    assert.ok(body.knowledgeLearningReport.problemSolutionScore >= 85);
    assert.ok(body.knowledgeLearningReport.audioQualityScore >= 85);
    assert.equal(body.knowledgeLearningReport.audioReusableApproved, true);
    assert.ok(body.knowledgeLearningReport.chunkId);
    assert.match(body.knowledgeLearningReport.stepByStepPreview, /Passo 1:/);

    // Verifica metadados ricos também em replyNote.media_metadata.knowledge_learning
    const klMeta = body.replyNote?.media_metadata?.knowledge_learning;
    assert.ok(klMeta, 'replyNote.media_metadata.knowledge_learning must be present');
    assert.equal(klMeta.learned, true);
    assert.equal(klMeta.audioReusableApproved, true);
    assert.equal(klMeta.chunkId, body.knowledgeLearningReport.chunkId);

    // Verifica persistência permanente do áudio no bucket chat_media em rag-reusable-media/<tenant>/<instance>/...
    assert.equal(db.uploadedFiles.length, 1);
    assert.equal(db.uploadedFiles[0].bucketName, 'chat_media');
    assert.match(
      db.uploadedFiles[0].storagePath,
      new RegExp(`^rag-reusable-media/${XPOINT_TENANT_ID}/${SUPORTE_XPOINT_INSTANCE_ID}/\\d+_[a-f0-9]+\\.ogg$`)
    );

    // Verifica chunk salvo em knowledge_chunks com escopo Suporte X-Point, Passo 1/2/3 anonimizado e metadados de áudio reutilizável
    const savedChunk = db.tables.knowledge_chunks.find((c) => c.id === klMeta.chunkId);
    assert.ok(savedChunk, 'Saved chunk must exist in knowledge_chunks');
    assert.equal(savedChunk.instance_id, SUPORTE_XPOINT_INSTANCE_ID);
    assert.doesNotMatch(savedChunk.content, /carlos|napoli/i);
    assert.match(savedChunk.content, /Passo 1/i);
    assert.match(savedChunk.content, /Passo 2/i);
    assert.equal(savedChunk.metadata.has_reusable_audio, true);
    assert.equal(
      savedChunk.metadata.reusable_audio_url,
      `https://storage.chatboot.test/object/public/chat_media/${db.uploadedFiles[0].storagePath}`
    );
    assert.ok(savedChunk.metadata.problem_title);
    assert.ok(savedChunk.metadata.problem_solution_score >= 85);
    assert.ok(savedChunk.metadata.audio_quality_score >= 85);
    assert.ok(savedChunk.metadata.reusable_audio_transcript.includes('100%'));
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('Requirement 2 & 3 — Internal AI-directed technician audio ("Ô Luna, explica pro Emanuel que hoje dia 31 a PayGo está lenta") blocks client audio reuse while saving 100% anonymized Passo-a-Passo text to RAG, and policies/PII/trivial chit-chat obey strict gates', async () => {
  // 1. Teste direto do Gate evaluateTechnicianAudioReusability: áudio interno direcionado à Luna com nome e data
  const internalEval = await evaluateTechnicianAudioReusability({
    transcript:
      'Ô Luna, explica pro Emanuel que hoje dia 31 a PayGo está lenta nos servidores deles e que já vamos abrir chamado técnico lá na PayGo para acompanhar.',
    durationSeconds: 14,
    problemSolutionScore: 88,
    contactName: 'Emanuel - Peixaria Mar Azul',
    storeName: 'Peixaria Mar Azul',
    audioReusePolicy: 'auto'
  });

  assert.equal(internalEval.approvedForClientAudioReuse, false);
  assert.match(internalEval.reason, /interno|contextualizad|luna|cliente|temporal|data/i);

  // 2. Teste direto do Gate evaluateTechnicianAudioReusability: áudio técnico desacoplado, didático e pronto para cliente
  const cleanEval = await evaluateTechnicianAudioReusability({
    transcript:
      'Quando a impressão sai pequena após trocar de computador, o ajuste é na escala do Windows: clique com o botão direito na área de trabalho, abra Configurações de Exibição, altere a escala para 100% e reabra o DataDivas para normalizar o layout.',
    durationSeconds: 20,
    problemSolutionScore: 92,
    contactName: 'Emanuel - Peixaria Mar Azul',
    storeName: 'Peixaria Mar Azul',
    audioReusePolicy: 'auto'
  });

  assert.equal(cleanEval.approvedForClientAudioReuse, true);
  assert.ok(cleanEval.audioQualityScore >= 85, `Expected audioQualityScore >= 85, got ${cleanEval.audioQualityScore}`);

  // 3. Mesmo com audioReusePolicy = 'force_approve', PII / CPF / senha NUNCA passa!
  const piiForceEval = await evaluateTechnicianAudioReusability({
    transcript:
      'Acesse o painel administrativo usando o CPF 123.456.789-00 e a senha do servidor Mudar@2026 para liberar o terminal.',
    durationSeconds: 15,
    problemSolutionScore: 90,
    audioReusePolicy: 'force_approve'
  });
  assert.equal(piiForceEval.approvedForClientAudioReuse, false);
  assert.equal(piiForceEval.blockedByPii, true);

  // 4. Duração fora de 5s..180s bloqueia reutilização automática
  const tooShortEval = await evaluateTechnicianAudioReusability({
    transcript: 'Reinicie o sistema DataDivas e teste a impressora.',
    durationSeconds: 3,
    problemSolutionScore: 90,
    audioReusePolicy: 'auto'
  });
  assert.equal(tooShortEval.approvedForClientAudioReuse, false);

  const tooLongEval = await evaluateTechnicianAudioReusability({
    transcript:
      'Quando a impressão sai pequena após trocar de computador, clique com o botão direito na área de trabalho, abra Configurações de Exibição, altere a escala para 100% e reabra o DataDivas.',
    durationSeconds: 195,
    problemSolutionScore: 92,
    audioReusePolicy: 'auto'
  });
  assert.equal(tooLongEval.approvedForClientAudioReuse, false);

  // 5. Execução ponta a ponta no Copiloto: áudio interno salva APENAS o texto Passo-a-Passo 100% anonimizado (sem Emanuel, sem Peixaria, sem Luna, sem "dia 31") e NÃO sobe áudio reutilizável
  const contactId = '00000000-0000-4000-8000-00000000c202';
  const convId = '00000000-0000-4000-8000-00000000e202';
  const db = createInMemorySupabase({
    companies: [
      {
        id: XPOINT_TENANT_ID,
        name: 'X-Point Soluções',
        settings: { selectedCategory: 'software', nome_ia: 'X-Point Soluções' }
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
        settings: { display_name: 'Suporte X-Point' }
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
        id: 'msg-tef-print',
        tenant_id: XPOINT_TENANT_ID,
        conversation_id: convId,
        instance_id: SUPORTE_XPOINT_INSTANCE_ID,
        sender_type: 'client',
        direction: 'inbound',
        message_type: 'image',
        text_content: '📸 Imagem',
        media_metadata: {
          image_analysis:
            'Tela Totem: "OPS! ALGO DEU ERRADO — Pagamento não realizado - (TEF) QUEDA DE CONEXÃO".'
        },
        timestamp: new Date(Date.now() - 30_000).toISOString()
      }
    ]
  });

  const internalGenAI = {
    getGenerativeModel() {
      return {
        async generateContent(input) {
          if (Array.isArray(input) && input[0]?.inlineData) {
            return {
              response: {
                text: () =>
                  'Ô Luna, explica pro Emanuel da peixaria que hoje dia 31 a PayGo está lenta e oscilando, pede pra aguardar alguns minutos e tentar passar novamente ou abrir chamado técnico na PayGo.'
              }
            };
          }
          return {
            response: {
              text: () =>
                JSON.stringify({
                  actions: ['NOTIFY_CUSTOMER', 'RESUME_PAUSED_CONVERSATION'],
                  ragRules: [],
                  operatorDirective: 'Explicar instabilidade na PayGo e orientar nova tentativa ou chamado técnico.',
                  customerOutreachDraft:
                    'Oi, Emanuel! A PayGo está passando por uma oscilação no servidor TEF. Aguarde alguns minutinhos para tentar novamente e já vamos abrir chamado técnico junto à PayGo para acompanhar! 😊',
                  operatorReply: '✅ Orientação enviada ao Emanuel!'
                })
            }
          };
        }
      };
    }
  };

  const internalRes = await executeCrmCopilotInteraction({
    supabase: db,
    tenantId: XPOINT_TENANT_ID,
    contactId,
    conversationId: convId,
    operatorName: 'Ronaldo',
    mode: 'conversation_steering',
    attachments: [
      {
        mediaBase64: Buffer.from('internal-voice-bytes').toString('base64'),
        mediaMimeType: 'audio/webm;codecs=opus',
        mediaType: 'audio',
        durationSeconds: 13
      }
    ],
    deps: {
      genAI: internalGenAI,
      embedder: createFakeEmbedder(),
      skipGastrofoodScheduleFetch: true,
      notifyCustomer: async (p) => ({
        ok: true,
        unpaused: true,
        isOperatorOutreach: true,
        customerMessageSent: true,
        sentText: p.customerOutreachDraft
      })
    }
  });

  assert.equal(internalRes.knowledgeLearningReport.learned, true);
  assert.equal(internalRes.knowledgeLearningReport.audioReusableApproved, false);
  assert.equal(db.uploadedFiles.length, 0, 'Internal audio must NEVER be persisted to reusable public storage');
  assert.equal(db.tables.knowledge_chunks.length, 1);

  const textOnlyChunk = db.tables.knowledge_chunks[0];
  assert.equal(textOnlyChunk.instance_id, SUPORTE_XPOINT_INSTANCE_ID);
  assert.equal(textOnlyChunk.metadata.has_reusable_audio, false);
  assert.equal(textOnlyChunk.metadata.reusable_audio_url, null);
  assert.doesNotMatch(textOnlyChunk.content, /emanuel|peixaria|\bô\s+luna\b|\bdia\s+31\b/i);
  assert.match(textOnlyChunk.content, /PayGo/i);
  assert.match(textOnlyChunk.content, /Passo 1/i);

  // 6. Chit-chat trivial ("diga bom dia" / "fale que já volto em 5 min") é ignorado para o RAG
  const trivialRes = await executeCrmCopilotInteraction({
    supabase: db,
    tenantId: XPOINT_TENANT_ID,
    contactId,
    conversationId: convId,
    operatorName: 'Ronaldo',
    mode: 'conversation_steering',
    instructionText: 'diga bom dia e fale que já volto em 5 min',
    deps: {
      genAI: null,
      embedder: createFakeEmbedder(),
      skipGastrofoodScheduleFetch: true,
      notifyCustomer: async () => ({ ok: true, customerMessageSent: true, sentText: 'Bom dia!' })
    }
  });
  assert.equal(trivialRes.knowledgeLearningReport.learned, false);
  assert.equal(db.tables.knowledge_chunks.length, 1, 'Trivial chit-chat must NOT add RAG chunks');

  // 7. autoLearnRag = false desativa indexação automática no modo conversation_steering
  const disabledAutoLearnRes = await executeCrmCopilotInteraction({
    supabase: db,
    tenantId: XPOINT_TENANT_ID,
    contactId,
    conversationId: convId,
    operatorName: 'Ronaldo',
    mode: 'conversation_steering',
    autoLearnRag: false,
    instructionText:
      'Quando a impressora Elgin i9 falhar no corte da guilhotina, abra o utilitário Elgin, ative Partial Cut e salve na EEPROM.',
    deps: {
      genAI: null,
      embedder: createFakeEmbedder(),
      skipGastrofoodScheduleFetch: true,
      notifyCustomer: async () => ({ ok: true, customerMessageSent: true, sentText: 'Segue ajuste Elgin!' })
    }
  });
  assert.equal(disabledAutoLearnRes.knowledgeLearningReport.learned, false);
  assert.equal(db.tables.knowledge_chunks.length, 1, 'autoLearnRag: false must skip automatic RAG indexing');

  // 8. audioReusePolicy = 'text_only' salva o texto estruturado, mas bloqueia persistência/reuso do áudio
  const textOnlyPolicyEval = await evaluateTechnicianAudioReusability({
    transcript:
      'Quando a impressão sai pequena após trocar de computador, clique com o botão direito na área de trabalho, abra Configurações de Exibição, altere a escala para 100% e reabra o DataDivas.',
    durationSeconds: 18,
    problemSolutionScore: 93,
    audioReusePolicy: 'text_only'
  });
  assert.equal(textOnlyPolicyEval.approvedForClientAudioReuse, false);
  assert.match(textOnlyPolicyEval.reason, /text_only/i);

  // 9. audioReusePolicy = 'force_approve' aprova áudio sem PII mesmo com referência temporal leve
  const forceApproveCleanEval = await evaluateTechnicianAudioReusability({
    transcript:
      'Pessoal, para ajustar o fuso horário do caixa hoje no Windows, ative Definir horário automaticamente em Data e Hora e sincronize o relógio.',
    durationSeconds: 14,
    problemSolutionScore: 80,
    audioReusePolicy: 'force_approve'
  });
  assert.equal(forceApproveCleanEval.approvedForClientAudioReuse, true);
});

test('Requirement 3 — EventProcessor hooks learnFromHumanTechnicianChatAudio on outbound human audioMessage: indexes Passo-a-Passo + permanent audio when decoupled (score >= 88), and text-only when personalized ("Oi João")', async () => {
  const contactId = '00000000-0000-4000-8000-00000000c303';
  const convId = '00000000-0000-4000-8000-00000000e303';
  const db = createInMemorySupabase({
    companies: [
      {
        id: XPOINT_TENANT_ID,
        name: 'X-Point Soluções',
        global_ai_enabled: true,
        settings: { selectedCategory: 'software', nome_ia: 'X-Point Soluções' }
      }
    ],
    contacts: [
      {
        id: contactId,
        tenant_id: XPOINT_TENANT_ID,
        instance_id: SUPORTE_XPOINT_INSTANCE_ID,
        name: 'João Silva',
        phone: '5511966665555',
        whatsapp_jid: '5511966665555@s.whatsapp.net'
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
        settings: { display_name: 'Suporte X-Point' }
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
        id: 'msg-joao-problem',
        tenant_id: XPOINT_TENANT_ID,
        conversation_id: convId,
        instance_id: SUPORTE_XPOINT_INSTANCE_ID,
        sender_type: 'client',
        direction: 'inbound',
        message_type: 'text',
        text_content: 'A impressora térmica parou de imprimir no Windows e a fila de impressão travou no Spooler.',
        timestamp: new Date(Date.now() - 60_000).toISOString()
      },
      {
        id: 'msg-tech-clean-audio',
        whatsapp_message_id: 'WA_TECH_AUDIO_1',
        tenant_id: XPOINT_TENANT_ID,
        conversation_id: convId,
        instance_id: SUPORTE_XPOINT_INSTANCE_ID,
        sender_type: 'human',
        direction: 'outbound',
        message_type: 'audio',
        text_content: '🎵 Áudio',
        transcription:
          'Quando a fila da impressora térmica trava no Windows, pressione Windows mais R, digite services.msc, localize o serviço Spooler de Impressão, clique com o botão direito em Reiniciar e envie um novo teste de impressão no DataDivas.',
        media_metadata: { mime_type: 'audio/ogg; codecs=opus', duration: 21 },
        timestamp: new Date().toISOString()
      }
    ]
  });

  // 1. Áudio humano direto no chat, genérico e didático -> aprova texto + áudio permanente!
  const cleanLearnOut = await learnFromHumanTechnicianChatAudio({
    supabase: db,
    tenantId: XPOINT_TENANT_ID,
    instanceId: SUPORTE_XPOINT_INSTANCE_ID,
    conversationId: convId,
    messageId: 'msg-tech-clean-audio',
    transcription:
      'Quando a fila da impressora térmica trava no Windows, pressione Windows mais R, digite services.msc, localize o serviço Spooler de Impressão, clique com o botão direito em Reiniciar e envie um novo teste de impressão no DataDivas.',
    audioBuffer: Buffer.from('clean-human-spooler-ogg'),
    mimeType: 'audio/ogg; codecs=opus',
    durationSeconds: 21,
    embedder: createFakeEmbedder()
  });

  assert.equal(cleanLearnOut.learned, true);
  assert.ok(cleanLearnOut.problemSolutionScore >= 82);
  assert.ok(cleanLearnOut.audioQualityScore >= 88);
  assert.equal(cleanLearnOut.audioReusableApproved, true);
  assert.equal(db.uploadedFiles.length, 1);
  assert.ok(cleanLearnOut.reusableAudioUrl.includes(`rag-reusable-media/${XPOINT_TENANT_ID}/${SUPORTE_XPOINT_INSTANCE_ID}/`));

  // 2. Áudio humano direto no chat começando com saudação nominal ("Oi João...") -> salva Passo-a-Passo sem nome no RAG, mas BLOQUEIA reutilização do áudio!
  const personalizedOut = await learnFromHumanTechnicianChatAudio({
    supabase: db,
    tenantId: XPOINT_TENANT_ID,
    instanceId: SUPORTE_XPOINT_INSTANCE_ID,
    conversationId: convId,
    messageId: 'msg-tech-personalized',
    transcription:
      'Oi João, tudo bem? Para destravar o PinPad USB no PDV, desconecte o cabo USB do PinPad, abra o Gerenciador de Dispositivos para confirmar a porta COM, reconecte na porta USB traseira e reinicie o serviço TEF.',
    audioBuffer: Buffer.from('personalized-joao-ogg'),
    mimeType: 'audio/ogg; codecs=opus',
    durationSeconds: 22,
    embedder: createFakeEmbedder()
  });

  assert.equal(personalizedOut.learned, true);
  assert.equal(personalizedOut.audioReusableApproved, false);
  assert.equal(db.uploadedFiles.length, 1, 'Personalized "Oi João" audio must NOT be uploaded to reusable audio bucket');
  const pinpadChunk = db.tables.knowledge_chunks.find((c) => c.id === personalizedOut.chunkId);
  assert.ok(pinpadChunk);
  assert.doesNotMatch(pinpadChunk.content, /\bjo[aã]o\b/i);
  assert.equal(pinpadChunk.metadata.has_reusable_audio, false);

  // 3. Verifica integração do hook assíncrono em EventProcessor._triggerMediaEnrichment
  let hookCalledWith = null;
  const origHook = EventProcessor._humanAudioRagLearnOverride;
  EventProcessor._humanAudioRagLearnOverride = async (payload) => {
    hookCalledWith = payload;
    return { learned: true };
  };
  const prevDb = EventProcessor.db;
  EventProcessor.db = db;
  try {
    await EventProcessor._triggerMediaEnrichment(
      db.tables.messages[1],
      {
        tenantId: XPOINT_TENANT_ID,
        instanceId: SUPORTE_XPOINT_INSTANCE_ID,
        conversationId: convId,
        msgType: 'audio',
        senderType: 'human',
        direction: 'outbound',
        textMessage: '🎵 Áudio',
        transcription: db.tables.messages[1].transcription,
        mediaMetadata: { mime_type: 'audio/ogg; codecs=opus', duration: 21 },
        _audioBuffer: Buffer.from('clean-human-spooler-ogg')
      }
    );
    await new Promise((r) => setTimeout(r, 30));
    assert.ok(hookCalledWith, 'EventProcessor._triggerMediaEnrichment must invoke learnFromHumanTechnicianChatAudio for outbound human audio');
    assert.equal(hookCalledWith.conversationId, convId);
    assert.ok(hookCalledWith.transcription.includes('services.msc'));
  } finally {
    EventProcessor._humanAudioRagLearnOverride = origHook;
    EventProcessor.db = prevDb;
  }
});

test('Requirement 3 — Ultra-Strict Audio Reuse Dispatch Gate: hybridRetrieveKnowledge preserves metadata & vector_similarity, rejects similarity < 0.82, dispatches text + Baileys audio when [ENVIAR_AUDIO_TECNICO_RAG:<chunk_id>] is emitted, and blocks duplicate audio in same conversation', async () => {
  const chunkId = '00000000-0000-4000-8000-00000000a999';
  const reusableAudioUrl = `https://storage.chatboot.test/object/public/chat_media/rag-reusable-media/${XPOINT_TENANT_ID}/${SUPORTE_XPOINT_INSTANCE_ID}/1700000000_abc123.ogg`;
  const contactId = '00000000-0000-4000-8000-00000000c404';
  const convId = '00000000-0000-4000-8000-00000000e404';

  const db = createInMemorySupabase({
    companies: [
      {
        id: XPOINT_TENANT_ID,
        name: 'X-Point Soluções',
        global_ai_enabled: true,
        settings: { selectedCategory: 'software', nome_ia: 'X-Point Soluções' }
      }
    ],
    contacts: [
      {
        id: contactId,
        tenant_id: XPOINT_TENANT_ID,
        instance_id: SUPORTE_XPOINT_INSTANCE_ID,
        name: 'Marcos Oliveira',
        phone: '5511944443333',
        whatsapp_jid: '5511944443333@s.whatsapp.net',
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
    knowledge_documents: [
      {
        id: '00000000-0000-4000-8000-00000000d999',
        tenant_id: XPOINT_TENANT_ID,
        instance_id: SUPORTE_XPOINT_INSTANCE_ID,
        name: 'Base Estruturada Problema ➔ Solução (RAG Multimodal)',
        status: 'ready',
        metadata: { source: 'reusable_rag_problem_solution' }
      }
    ],
    knowledge_chunks: [
      {
        id: chunkId,
        document_id: '00000000-0000-4000-8000-00000000d999',
        tenant_id: XPOINT_TENANT_ID,
        instance_id: SUPORTE_XPOINT_INSTANCE_ID,
        content:
          '## Problema: Impressão Saindo Pequena no DataDivas Após Troca de Computador\n- **Passo 1**: Clique com o botão direito na Área de Trabalho e abra Configurações de Exibição.\n- **Passo 2**: Altere a Escala do Windows para 100%.\n- **Passo 3**: Feche e reabra o DataDivas.',
        metadata: {
          problem_title: 'Impressão Saindo Pequena no DataDivas Após Troca de Computador',
          problem_solution_score: 94,
          audio_quality_score: 93,
          has_reusable_audio: true,
          reusable_audio_url: reusableAudioUrl,
          reusable_audio_mime: 'audio/ogg; codecs=opus',
          reusable_audio_transcript:
            'Quando a impressão sai pequena após trocar de computador, clique com o botão direito na área de trabalho, abra Configurações de Exibição, altere a escala para 100% e reabra o DataDivas.'
        },
        _mockVectorSimilarity: 0.91
      }
    ],
    messages: [
      {
        id: 'msg-marcos-1',
        tenant_id: XPOINT_TENANT_ID,
        conversation_id: convId,
        instance_id: SUPORTE_XPOINT_INSTANCE_ID,
        sender_type: 'client',
        direction: 'inbound',
        message_type: 'text',
        text_content: 'Troquei o computador do caixa e agora a impressão no DataDivas está saindo bem pequena!',
        timestamp: new Date().toISOString()
      }
    ]
  });

  // 1. Confirma que hybridRetrieveKnowledge preserva metadata e vector_similarity
  const retrieved = await hybridRetrieveKnowledge({
    supabase: db,
    queryEmbedding: Array.from({ length: 384 }, () => 0.05),
    queryText: 'impressão saindo pequena no DataDivas após trocar computador',
    tenantId: XPOINT_TENANT_ID,
    instanceId: SUPORTE_XPOINT_INSTANCE_ID,
    topK: 5
  });
  assert.equal(retrieved.length, 1);
  assert.equal(retrieved[0].metadata.has_reusable_audio, true);
  assert.equal(retrieved[0].metadata.reusable_audio_url, reusableAudioUrl);
  assert.equal(retrieved[0].vector_similarity, 0.91);

  // 2. Gate estrito: rejeita quando vector_similarity < 0.82 (ex.: 0.75) e sem match exato >= 0.88
  const lowSimCandidates = selectEligibleReusableRagAudioCandidates({
    semanticMatches: [
      {
        ...retrieved[0],
        vector_similarity: 0.75,
        similarity: 0.77
      }
    ],
    queryText: 'como configuro o certificado digital A1?',
    recentMessages: []
  });
  assert.equal(lowSimCandidates.length, 0, 'Must strictly reject candidate with vector_similarity < 0.82');

  // 2b. Gate alternativo: aceita overlap exato de palavras-chave do sintoma quando similarity >= 0.88 (ex.: vector_similarity = 0.79, similarity = 0.90)
  const symptomHighComposite = selectEligibleReusableRagAudioCandidates({
    semanticMatches: [
      {
        ...retrieved[0],
        vector_similarity: 0.79,
        similarity: 0.90
      }
    ],
    queryText: 'impressão saindo pequena no DataDivas após troca de computador',
    recentMessages: []
  });
  assert.equal(symptomHighComposite.length, 1, 'Exact symptom keyword + similarity >= 0.88 must pass strict gate');

  // 2c. Se o LLM alucinar um chunk_id não aprovado, a tag é limpa do texto e reusableRagAudio permanece null!
  const hallucinatedTagRes = resolveReusableRagAudioDirective(
    'Segue a orientação passo a passo!\n[ENVIAR_AUDIO_TECNICO_RAG:00000000-0000-4000-8000-unapproved99]',
    []
  );
  assert.equal(hallucinatedTagRes.cleanText, 'Segue a orientação passo a passo!');
  assert.equal(hallucinatedTagRes.reusableRagAudio, null);

  // 3. Gate estrito: aprova quando vector_similarity >= 0.82 e ainda não enviado na conversa
  const approvedCandidates = selectEligibleReusableRagAudioCandidates({
    semanticMatches: retrieved,
    queryText: 'Troquei o computador do caixa e agora a impressão no DataDivas está saindo bem pequena!',
    recentMessages: db.tables.messages
  });
  assert.equal(approvedCandidates.length, 1);
  assert.equal(approvedCandidates[0].chunkId, chunkId);

  // 4. Fluxo completo no AutomationWorker (generateResponse + sendFinalResponse):
  //    - Injeta instrução de áudio técnico no prompt do LLM;
  //    - LLM decide anexar [ENVIAR_AUDIO_TECNICO_RAG:<chunkId>];
  //    - Tag é limpa do texto, retorna reusableRagAudio, envia texto + áudio via Baileys e grava em messages com metadata.source = 'rag_reusable_technician_audio'!
  const origGetGenAI = AutomationWorker.getGenAI.bind(AutomationWorker);
  const origFetch = globalThis.fetch;
  let capturedLlmPrompt = '';

  globalThis.fetch = async (url, opts) => {
    if (String(url) === reusableAudioUrl) {
      return new Response(Buffer.from('stored-reusable-ogg-audio-bytes'), {
        status: 200,
        headers: { 'content-type': 'audio/ogg; codecs=opus' }
      });
    }
    return origFetch(url, opts);
  };

  AutomationWorker.getGenAI = () => ({
    getGenerativeModel(cfg) {
      return {
        async generateContent(contents) {
          capturedLlmPrompt = `${JSON.stringify(cfg?.systemInstruction || '')}\n${JSON.stringify(contents)}`;
          const llmText =
            'Oi, Marcos! Isso acontece por causa da escala de exibição do novo computador. 😊\n\n' +
            '1. Clique com o botão direito na Área de Trabalho e abra *Configurações de Exibição*.\n' +
            '2. Altere a *Escala* para *100%*.\n' +
            '3. Feche e reabra o *DataDivas*.\n\n' +
            'Vou te enviar logo abaixo também um áudio rápido gravado pelo nosso time técnico explicando esse procedimento na prática para facilitar aí para você:\n' +
            `[ENVIAR_AUDIO_TECNICO_RAG:${chunkId}]`;
          return {
            response: {
              text: () => llmText,
              functionCalls: () => [],
              candidates: [{ content: { parts: [{ text: llmText }] } }]
            }
          };
        }
      };
    }
  });

  const sentBaileysFrames = [];
  const fakeSock = {
    ws: { isOpen: true, readyState: 1 },
    user: { id: '5511947758860:1@s.whatsapp.net' },
    sendPresenceUpdate: async () => {},
    sendMessage: async (jid, payload, opts) => {
      const id = opts?.messageId || `WA_OUT_${sentBaileysFrames.length + 1}`;
      sentBaileysFrames.push({ jid, payload, opts, id });
      return { key: { id, fromMe: true, remoteJid: jid } };
    }
  };

  try {
    let capturedSessionCtx = null;
    const cleanReplyText = await AutomationWorker.generateResponse({
      tenantId: XPOINT_TENANT_ID,
      instanceId: SUPORTE_XPOINT_INSTANCE_ID,
      conversationId: convId,
      contactId,
      jid: '5511944443333@s.whatsapp.net',
      textMessage: 'Troquei o computador do caixa e agora a impressão no DataDivas está saindo bem pequena!',
      messageType: 'text',
      botId: SUPPORT_BOT_SETTINGS.id,
      botSettings: SUPPORT_BOT_SETTINGS,
      supabaseClient: db,
      injectedSemanticMatches: retrieved,
      onSessionContext: (ctx) => {
        capturedSessionCtx = ctx;
      }
    });

    assert.ok(
      capturedLlmPrompt.includes(`ENVIAR_AUDIO_TECNICO_RAG:${chunkId}`),
      'LLM turn must receive strict instruction block with [ENVIAR_AUDIO_TECNICO_RAG:<chunk_id>]'
    );
    assert.doesNotMatch(
      cleanReplyText,
      /ENVIAR_AUDIO_TECNICO_RAG/,
      'Outbound text MUST strip [ENVIAR_AUDIO_TECNICO_RAG:<chunk_id>] cleanly'
    );
    assert.ok(capturedSessionCtx?.reusableRagAudio, 'Session context must expose reusableRagAudio');
    assert.equal(capturedSessionCtx.reusableRagAudio.chunkId, chunkId);
    assert.equal(capturedSessionCtx.reusableRagAudio.audioUrl, reusableAudioUrl);

    const sendOutcome = await AutomationWorker.sendFinalResponse(
      {
        tenantId: XPOINT_TENANT_ID,
        instanceId: SUPORTE_XPOINT_INSTANCE_ID,
        conversationId: convId,
        contactId,
        jid: '5511944443333@s.whatsapp.net',
        botSettings: SUPPORT_BOT_SETTINGS,
        sock: fakeSock,
        botDelay: 0,
        supabaseClient: db
      },
      cleanReplyText,
      {
        allowShortDelay: true,
        skipLiveRealtime: true,
        sessionContext: capturedSessionCtx
      }
    );

    assert.equal(sendOutcome.sent, true);
    assert.ok(sendOutcome.reusableRagAudio, 'sendFinalResponse must return reusableRagAudio alongside cleanText');
    assert.equal(sendOutcome.reusableRagAudio.chunkId, chunkId);
    assert.equal(sendOutcome.reusableRagAudio.audioUrl, reusableAudioUrl);

    // Verifica que 2 frames foram enviados na ordem exata: 1º Texto explicativo, 2º Áudio PTT!
    assert.equal(sentBaileysFrames.length, 2, 'Expected 1st text frame and 2nd audio PTT frame');
    assert.ok(sentBaileysFrames[0].payload.text, 'First Baileys message must be the text explanation');
    assert.doesNotMatch(sentBaileysFrames[0].payload.text, /ENVIAR_AUDIO_TECNICO_RAG/);
    assert.ok(sentBaileysFrames[1].payload.audio, 'Second Baileys message must be the reusable technician audio');
    assert.equal(sentBaileysFrames[1].payload.ptt, true);

    // Verifica registro outbound de áudio na tabela messages com metadata: { source: 'rag_reusable_technician_audio', rag_audio_chunk_id: chunkId }
    const savedAudioRow = db.tables.messages.find(
      (m) => m.direction === 'outbound' && m.message_type === 'audio'
    );
    assert.ok(savedAudioRow, 'Outbound audio row must be persisted in messages');
    assert.equal(savedAudioRow.media_url, reusableAudioUrl);
    assert.equal(savedAudioRow.metadata?.source, 'rag_reusable_technician_audio');
    assert.equal(savedAudioRow.metadata?.rag_audio_chunk_id, chunkId);

    // 5. Anti-repetição na mesma conversa: no próximo turno dessa conversa, o mesmo áudio NÃO é mais elegível!
    const candidatesNextTurn = selectEligibleReusableRagAudioCandidates({
      semanticMatches: retrieved,
      queryText: 'Ainda sobre a impressão pequena no DataDivas, preciso reiniciar o Windows também?',
      recentMessages: db.tables.messages
    });
    assert.equal(
      candidatesNextTurn.length,
      0,
      'Must NEVER re-offer or re-send the same reusable audio chunk twice in the same conversation'
    );
  } finally {
    AutomationWorker.getGenAI = origGetGenAI;
    globalThis.fetch = origFetch;
  }
});
