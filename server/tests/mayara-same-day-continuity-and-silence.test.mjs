/**
 * Caso Mayara Rodrigues (Burguer Plus — 19/12/2026, 15:27h–16:19h BRT) — laudo forense #18.
 *
 * FALHA 1 (16:17): após "✅ Resolvido por..." (15:49) a cliente respondeu CITANDO a pergunta da IA
 *   ("...deixe o pedido adiantado...?") com "Pode deixar o pedido adiantado pfv, vamos chegar em uns 15 min"
 *   e a IA esqueceu a Feijoada Média para consumo no salão ("Quais itens ou lanches vocês vão querer?").
 * FALHA 2 (16:19): "Uma feijoada média" ficou sem resposta porque o SELECT de `conversations` em
 *   checkCanSendAiResponse estourou `SUPABASE_FETCH_TIMEOUT_15000MS` (sem retry por classificador
 *   case-sensitive) e triggerGeneration descartou o job para sempre.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  extractQuotedMessageContext,
  formatQuotedReplyForAi,
  resolveMessageTextForAi
} from '../src/automation-worker/audio-transcriber.js';
import {
  computeActiveSessionStart,
  selectActiveSessionMessages,
  buildSameDayResolvedContinuityPromptSection,
  detectDineInIntent,
  detectAdvanceOrderIntent
} from '../src/automation-worker/same-day-order-context.js';
import { supabase, isRetryableSupabaseFetchError, isIdempotentSupabaseRequest, isPostSendTimeoutError } from '../src/supabase.js';
import { AutomationWorker } from '../src/automation-worker/agent.js';

const AI_QUESTION_1529 =
  'Hoje ficamos abertos até as 22h45, Mayara! As refeições são servidas até as 22h00. 😉 ' +
  'Nosso endereço é: 📍 Rua Miguel Ortega, 380 - Parque Assunção, Taboão da Serra. ' +
  'A Feijoada Média (R$ 78,00) é maravilhosa e serve muito bem! ' +
  'Vocês preferem que eu já deixe o pedido adiantado por aqui para quando chegarem, ou preferem pedir diretamente na mesa no local?';

const MAYARA_QUOTED_RAW_PAYLOAD = {
  key: { remoteJid: '5511951227528@s.whatsapp.net', fromMe: false, id: '3A0E10D23AQUOTED' },
  message: {
    extendedTextMessage: {
      text: 'Pode deixar o pedido adiantado pfv, vamos chegar em uns 15 min',
      contextInfo: {
        stanzaId: '3EB077250F8B5FE0C05C8E',
        participant: '5511947758860@s.whatsapp.net',
        quotedType: 'EXPLICIT',
        quotedMessage: { conversation: AI_QUESTION_1529 }
      }
    }
  }
};

// Linha do tempo real (UTC) extraída do banco pelo laudo #18
function buildMayaraTimeline() {
  return [
    { id: 'm1', sender_type: 'client', direction: 'inbound', timestamp: '2026-12-19T18:27:10Z', text_content: 'Teriam feijoada ?' },
    { id: 'm2', sender_type: 'bot', direction: 'outbound', timestamp: '2026-12-19T18:27:40Z', text_content: 'Temos sim! Feijoada Individual (R$ 38,00), Feijoada Média (R$ 78,00) e Feijoada Grande (R$ 119,00).', raw_payload: { bot_name: 'LUNA PEDIDO' } },
    { id: 'm3', sender_type: 'client', direction: 'inbound', timestamp: '2026-12-19T18:29:00Z', text_content: 'Obrigada, até que horas ?' },
    { id: 'm4', sender_type: 'client', direction: 'inbound', timestamp: '2026-12-19T18:29:10Z', text_content: 'Gostaria da médias, mas iremos até o local' },
    { id: 'f12e803e', sender_type: 'bot', direction: 'outbound', timestamp: '2026-12-19T18:29:40Z', text_content: AI_QUESTION_1529, raw_payload: { bot_name: 'LUNA PEDIDO' } },
    { id: '24856068', sender_type: 'system', direction: 'outgoing', timestamp: '2026-12-19T18:49:08Z', text_content: '✅ Resolvido por Ronaldo Clemente dia 19/12/2026, 15:49:06' },
    { id: '0e10d23a', sender_type: 'client', direction: 'inbound', timestamp: '2026-12-19T19:17:22Z', text_content: 'Pode deixar o pedido adiantado pfv, vamos chegar em uns 15 min', raw_payload: MAYARA_QUOTED_RAW_PAYLOAD }
  ];
}

const NOW_1617 = new Date('2026-12-19T19:17:30Z');

// ---------------------------------------------------------------------------
// FALHA 1 — Quoted reply (WhatsApp) + continuidade pós-Resolvido no mesmo dia
// ---------------------------------------------------------------------------

test('Mayara: extractQuotedMessageContext lê extendedTextMessage.contextInfo.quotedMessage do raw_payload', () => {
  const ctx = extractQuotedMessageContext(MAYARA_QUOTED_RAW_PAYLOAD);
  assert.ok(ctx, 'deve detectar a mensagem citada');
  assert.equal(ctx.stanzaId, '3EB077250F8B5FE0C05C8E');
  assert.match(ctx.text, /Feijoada Média \(R\$ 78,00\)/);
  assert.match(ctx.text, /deixe o pedido adiantado/);

  // Também aceita o objeto `message` puro e wrappers (ephemeral) e legendas de mídia citada
  assert.match(extractQuotedMessageContext(MAYARA_QUOTED_RAW_PAYLOAD.message).text, /Feijoada Média/);
  const ephemeral = { message: { ephemeralMessage: { message: MAYARA_QUOTED_RAW_PAYLOAD.message } } };
  assert.match(extractQuotedMessageContext(ephemeral).text, /Feijoada Média/);
  const imageQuoted = {
    message: {
      conversation: undefined,
      extendedTextMessage: {
        text: 'Quero esse',
        contextInfo: { quotedMessage: { imageMessage: { caption: 'Combo Plus Burguer R$ 67' } } }
      }
    }
  };
  assert.equal(extractQuotedMessageContext(imageQuoted).text, '[Imagem] Combo Plus Burguer R$ 67');

  // Mensagens sem citação não geram contexto
  assert.equal(extractQuotedMessageContext({ message: { conversation: 'Oi' } }), null);
  assert.equal(extractQuotedMessageContext(null), null);
});

test('Mayara: resolveMessageTextForAi prefixa o trecho citado ("[Respondendo à mensagem: ...]") sem duplicar', () => {
  const row = buildMayaraTimeline().at(-1);
  const resolved = resolveMessageTextForAi(row);
  assert.ok(resolved.startsWith('[Respondendo à mensagem: "'), resolved);
  assert.match(resolved, /Feijoada Média/);
  assert.ok(resolved.endsWith('Pode deixar o pedido adiantado pfv, vamos chegar em uns 15 min'));

  // Idempotente: texto já prefixado não recebe segundo prefixo
  assert.equal(formatQuotedReplyForAi('x', resolved), resolved);

  // Linhas sem citação seguem idênticas ao comportamento anterior
  assert.equal(resolveMessageTextForAi({ sender_type: 'client', text_content: 'Uma feijoada média' }), 'Uma feijoada média');
});

test('Mayara: sessão ativa preserva o fio do MESMO DIA através do marcador "Resolvido por"', () => {
  const timeline = buildMayaraTimeline();
  const { startIndex, preservedAcrossResolvedMarker } = computeActiveSessionStart(timeline);
  assert.equal(startIndex, 0);
  assert.equal(preservedAcrossResolvedMarker, true);

  const session = selectActiveSessionMessages(timeline);
  assert.equal(session.length, 6, 'todas as mensagens não-system do dia devem permanecer na sessão');
  assert.ok(session.some((m) => /iremos até o local/.test(m.text_content)));
  assert.ok(session.some((m) => m.id === 'f12e803e'));
  assert.ok(session.every((m) => m.sender_type !== 'system'));
});

test('Sessão ativa: Resolvido de DIA ANTERIOR ou retomada após > 6h continua cortando a sessão (sem reabrir pedidos finalizados)', () => {
  const previousDay = [
    { id: 'p1', sender_type: 'client', direction: 'inbound', timestamp: '2026-12-18T23:30:00Z', text_content: 'Quero 1 Combo Plus' },
    { id: 'p2', sender_type: 'bot', direction: 'outbound', timestamp: '2026-12-18T23:31:00Z', text_content: 'Pedido confirmado!' },
    { id: 'p3', sender_type: 'system', direction: 'outgoing', timestamp: '2026-12-19T00:10:00Z', text_content: '✅ Resolvido por Ana' },
    // 22:10 BRT do dia 18 -> 07:00 BRT do dia 19 (outro dia em São Paulo)
    { id: 'p4', sender_type: 'client', direction: 'inbound', timestamp: '2026-12-19T10:00:00Z', text_content: 'Bom dia, estão abertos?' }
  ];
  const s1 = selectActiveSessionMessages(previousDay);
  assert.deepEqual(s1.map((m) => m.id), ['p4']);

  const sameDayLongGap = [
    { id: 'l1', sender_type: 'client', direction: 'inbound', timestamp: '2026-12-19T13:00:00Z', text_content: 'Almoço: 1 feijoada' },
    { id: 'l2', sender_type: 'system', direction: 'outgoing', timestamp: '2026-12-19T13:30:00Z', text_content: '✅ Resolvido por Ana' },
    // 6h30 depois, mesmo dia
    { id: 'l3', sender_type: 'client', direction: 'inbound', timestamp: '2026-12-19T19:30:00Z', text_content: 'Boa noite' }
  ];
  assert.deepEqual(selectActiveSessionMessages(sameDayLongGap).map((m) => m.id), ['l3']);

  // Hiato > 8h sem marcador também inicia nova sessão (comportamento preservado)
  const gap = [
    { id: 'g1', sender_type: 'client', timestamp: '2026-12-19T10:00:00Z', text_content: 'a' },
    { id: 'g2', sender_type: 'client', timestamp: '2026-12-19T19:00:00Z', text_content: 'b' }
  ];
  assert.deepEqual(selectActiveSessionMessages(gap).map((m) => m.id), ['g2']);
});

test('Mayara: prompt de continuidade do dia traz Feijoada Média + regras de pedido adiantado para CONSUMO NO SALÃO', () => {
  const timeline = buildMayaraTimeline();
  const currentText = resolveMessageTextForAi(timeline.at(-1));
  const section = buildSameDayResolvedContinuityPromptSection(timeline, {
    now: NOW_1617,
    currentText,
    resolveText: resolveMessageTextForAi
  });

  assert.match(section, /CONTINUIDADE DO ATENDIMENTO DE HOJE/);
  assert.match(section, /RESOLVIDO ÀS 15:49/);
  assert.match(section, /Gostaria da médias, mas iremos até o local/);
  assert.match(section, /Feijoada Média \(R\$ 78,00\)/);
  assert.match(section, /Quais itens ou lanches/); // citado como proibição explícita
  assert.match(section, /\[Respondendo à mensagem: \.\.\.\]/);
  assert.match(section, /CONSUMO NO SALÃO/);
  assert.match(section, /NUNCA peça endereço, CEP, nem cobre\/cite taxa de entrega/);
  assert.match(section, /DEIXAR O PEDIDO ADIANTADO/);
  assert.match(section, /bebida\/suco/);

  // Sem marcador Resolvido e sem intenção presencial: nenhuma seção extra é injetada
  const plain = [
    { id: 'x1', sender_type: 'client', direction: 'inbound', timestamp: '2026-12-19T19:00:00Z', text_content: 'Quero um X-Burguer para entrega' }
  ];
  assert.equal(buildSameDayResolvedContinuityPromptSection(plain, { now: NOW_1617, currentText: 'Quero um X-Burguer para entrega' }), '');
});

test('Continuidade NÃO reoferece itens quando já existe PEDIDO REALIZADO HOJE (pedido finalizado → Resolvido → dúvida no mesmo dia)', () => {
  const timeline = [
    { id: 'b1', sender_type: 'client', direction: 'inbound', timestamp: '2026-12-19T15:30:00Z', text_content: 'Quero uma feijoada média, vamos comer aí' },
    {
      id: 'b2', sender_type: 'automation', direction: 'outbound', timestamp: '2026-12-19T15:41:00Z',
      text_content: '⭐ Segue seu pedido ⭐\n*Pedido Nº:* 14440\n1 Feijoada Media R$ 78,00\n*Total:* R$ 78,00\nRETIRADA NO BALCÃO'
    },
    { id: 'b3', sender_type: 'system', direction: 'outgoing', timestamp: '2026-12-19T15:42:22Z', text_content: '✅ Resolvido por Ronaldo Clemente dia 19/12/2026, 12:42:22' },
    { id: 'b4', sender_type: 'client', direction: 'inbound', timestamp: '2026-12-19T15:42:48Z', text_content: 'A média serve bem duas pessoas?' }
  ];
  const section = buildSameDayResolvedContinuityPromptSection(timeline, {
    now: new Date('2026-12-19T15:43:00Z'),
    currentText: 'A média serve bem duas pessoas?'
  });

  assert.match(section, /CONTINUIDADE DO ATENDIMENTO DE HOJE/);
  assert.match(section, /PEDIDO JÁ REALIZADO HOJE \(seção 🚨 acima\)/);
  assert.match(section, /NÃO reconfirme nem reofereça itens já pedidos/);
  assert.doesNotMatch(section, /Vai ser 1 Feijoada Média mesmo/);
  assert.doesNotMatch(section, /ofereça UMA vez bebida\/suco/);
  assert.doesNotMatch(section, /CONTINUAÇÃO direta deste assunto/);
  // Regra de não-delivery do salão continua válida
  assert.match(section, /NUNCA peça endereço, CEP/);

  // Caso Mayara (sem pedido registrado) mantém a confirmação contextualizada
  const mayara = buildMayaraTimeline();
  const mayaraSection = buildSameDayResolvedContinuityPromptSection(mayara, {
    now: NOW_1617,
    currentText: resolveMessageTextForAi(mayara.at(-1)),
    resolveText: resolveMessageTextForAi
  });
  assert.match(mayaraSection, /Vai ser 1 Feijoada Média mesmo/);
  assert.doesNotMatch(mayaraSection, /PEDIDO JÁ REALIZADO HOJE/);
});

test('detectDineInIntent / detectAdvanceOrderIntent: positivos reais e sem falsos positivos comuns de delivery', () => {
  for (const t of ['Gostaria da médias, mas iremos até o local', 'vamos comer aí', 'vou na loja', 'consumo no salão', 'vamos ao restaurante', 'vou aí agora']) {
    assert.equal(detectDineInIntent(t), true, t);
  }
  for (const t of ['vamos lá, quero pedir', 'vou chegar em casa em 20 min', 'entrega no meu endereço', 'local de entrega é o mesmo']) {
    assert.equal(detectDineInIntent(t), false, t);
  }
  assert.equal(detectAdvanceOrderIntent('Pode deixar o pedido adiantado pfv, vamos chegar em uns 15 min'), true);
  assert.equal(detectAdvanceOrderIntent('Uma feijoada média'), false);
});

test('Mayara: getConversationHistory/getRecentMessagesForRouting do AutomationWorker incluem a Feijoada pré-Resolvido e o quote', async (t) => {
  const timeline = buildMayaraTimeline();
  t.mock.method(supabase, 'from', () => {
    const chain = {
      select: () => chain,
      eq: () => chain,
      gte: () => chain,
      order: () => chain,
      limit: () => chain,
      then: (resolve) => resolve({ data: [...timeline].reverse(), error: null })
    };
    return chain;
  });

  const worker = new AutomationWorker();
  const history = await worker.getConversationHistory('tenant-bp', 'conv-mayara', 12);
  const joined = history.map((h) => `${h.role}: ${h.parts[0].text}`).join('\n');
  assert.equal(history[0].role, 'user');
  assert.match(joined, /Gostaria da médias, mas iremos até o local/);
  assert.match(joined, /deixe o pedido adiantado por aqui para quando chegarem/);
  assert.match(joined, /user: \[Respondendo à mensagem: ".*Feijoada Média.*"\] Pode deixar o pedido adiantado pfv/);

  const routing = await worker.getRecentMessagesForRouting('tenant-bp', 'conv-mayara', 10);
  assert.match(routing, /Cliente: Gostaria da médias, mas iremos até o local/);
  assert.match(routing, /Cliente: \[Respondendo à mensagem:/);
});

// ---------------------------------------------------------------------------
// FALHA 2 — Silêncio às 16:19 ("Uma feijoada média") por timeout transitório do Supabase
// ---------------------------------------------------------------------------

test('Mayara 16:19: isRetryableSupabaseFetchError reconhece os aborts internos MAIÚSCULOS (antes: zero retries)', () => {
  assert.equal(isRetryableSupabaseFetchError(new Error('SUPABASE_FETCH_TIMEOUT_15000MS')), true);
  assert.equal(isRetryableSupabaseFetchError(new Error('SUPABASE_WALL_TIMEOUT')), true);
  assert.equal(isRetryableSupabaseFetchError(new Error('SUPABASE_BODY_TIMEOUT')), true);
  assert.equal(isRetryableSupabaseFetchError(new Error('Timeout ao conectar ao Supabase (15000ms)')), true);
  assert.equal(isRetryableSupabaseFetchError(Object.assign(new Error('x'), { code: 'UND_ERR_SOCKET' })), true);
  assert.equal(isRetryableSupabaseFetchError(new TypeError('fetch failed')), true);
  assert.equal(isRetryableSupabaseFetchError(new Error('Supabase Node CircuitBreaker: Requisição pausada')), false);
  assert.equal(isRetryableSupabaseFetchError(new Error('duplicate key value violates unique constraint')), false);
  assert.equal(isRetryableSupabaseFetchError(null), false);
});

test('Mayara 16:19: resilientFetch (cliente supabase) RETENTA após SUPABASE_FETCH_TIMEOUT_15000MS e devolve o estado da conversa', async (t) => {
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    calls++;
    if (calls === 1) throw new Error('SUPABASE_FETCH_TIMEOUT_15000MS');
    return new Response(JSON.stringify([{ id: 'conv-mayara', status: 'bot', ai_paused: false }]), {
      status: 200,
      headers: { 'content-type': 'application/json' }
    });
  });

  const { data, error } = await supabase
    .from('conversations')
    .select('id, status, ai_paused')
    .eq('id', 'conv-mayara')
    .maybeSingle();

  assert.equal(calls, 2, 'o timeout transitório deve ser retentado automaticamente');
  assert.equal(error, null);
  assert.equal(data?.status, 'bot');
});

test('resilientFetch NÃO repete INSERT/PATCH não-idempotente após timeout pós-envio (evita duplicidade), mas repete falha de conexão', async (t) => {
  assert.equal(isIdempotentSupabaseRequest('https://x/rest/v1/contacts', { method: 'GET' }), true);
  assert.equal(isIdempotentSupabaseRequest('https://x/rest/v1/rpc/match_documents', { method: 'POST' }), true);
  assert.equal(isIdempotentSupabaseRequest('https://x/rest/v1/contacts', { method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=representation' } }), true);
  assert.equal(isIdempotentSupabaseRequest('https://x/rest/v1/contact_notes', { method: 'POST', headers: new Headers({ Prefer: 'return=representation' }) }), false);
  assert.equal(isIdempotentSupabaseRequest('https://x/rest/v1/conversations?id=eq.1', { method: 'PATCH' }), false);
  assert.equal(isPostSendTimeoutError(new Error('SUPABASE_FETCH_TIMEOUT_15000MS')), true);
  assert.equal(isPostSendTimeoutError(Object.assign(new Error('Connect Timeout Error'), { code: 'UND_ERR_CONNECT_TIMEOUT' })), false);
  assert.equal(isPostSendTimeoutError(new TypeError('fetch failed')), false);

  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    calls++;
    throw new Error('SUPABASE_FETCH_TIMEOUT_15000MS');
  });
  const { error } = await supabase.from('contact_notes').insert({ note: 'x' });
  assert.ok(error, 'o erro deve ser propagado ao chamador');
  assert.equal(calls, 1, 'insert não-idempotente não pode ser reenviado após timeout');

  let connCalls = 0;
  globalThis.fetch.mock.mockImplementation(async () => {
    connCalls++;
    if (connCalls === 1) throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
    return new Response(null, { status: 201 });
  });
  const { error: err2 } = await supabase.from('contact_notes').insert({ note: 'y' });
  assert.equal(err2, null);
  assert.equal(connCalls, 2, 'falha de conexão (requisição não enviada) continua retentável');
});

function createConversationsErrorSupabase(errorMessage) {
  return {
    from(table) {
      const chain = {
        select: () => chain,
        eq: () => chain,
        gte: () => chain,
        in: () => chain,
        order: () => chain,
        limit: () => chain,
        maybeSingle: async () => {
          if (table === 'conversations') return { data: null, error: { message: errorMessage } };
          if (table === 'contacts') return { data: { id: 'contact-mayara', bot_status: 'active', bot_paused_until: null }, error: null };
          return { data: null, error: null };
        },
        then: (resolve) => resolve({ data: [], error: null })
      };
      return chain;
    }
  };
}

test('Mayara 16:19: checkCanSendAiResponse marca timeout do Supabase como transitório (fail-closed, mas reagendável)', async () => {
  const worker = new AutomationWorker();
  const transientRes = await worker.checkCanSendAiResponse(
    'conv-mayara', 'contact-mayara', '5511951227528@s.whatsapp.net',
    createConversationsErrorSupabase('Error: SUPABASE_FETCH_TIMEOUT_15000MS'), 'inst-bp'
  );
  assert.equal(transientRes.allowed, false);
  assert.equal(transientRes.transient, true);

  const permanentRes = await worker.checkCanSendAiResponse(
    'conv-mayara', 'contact-mayara', '5511951227528@s.whatsapp.net',
    createConversationsErrorSupabase('permission denied for table conversations'), 'inst-bp'
  );
  assert.equal(permanentRes.allowed, false);
  assert.equal(permanentRes.transient, false);
});

function buildMayaraJob(key) {
  return {
    key,
    seq: 1,
    textMessages: ['Uma feijoada média'],
    inboundItems: [{ rawText: 'Uma feijoada média', resolvedText: 'Uma feijoada média', messageType: 'text' }],
    params: {
      tenantId: 'tenant-bp',
      instanceId: 'inst-bp',
      conversationId: key,
      contactId: 'contact-mayara',
      jid: '5511951227528@s.whatsapp.net',
      textMessage: 'Uma feijoada média'
    },
    generationTimeout: null,
    sendTimeout: null,
    typingTimeout: null,
    generating: false,
    composing: false,
    dispatched: false,
    obsolete: false,
    cancelled: false,
    responseText: null
  };
}

function waitFor(predicate, timeoutMs = 3000) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const tick = () => {
      if (predicate()) return resolve(true);
      if (Date.now() - started > timeoutMs) return reject(new Error('waitFor timeout'));
      setTimeout(tick, 5);
    };
    tick();
  });
}

test('Mayara 16:19 (regressão): falha transitória no pre-check NÃO descarta "Uma feijoada média" — o mesmo lote é reagendado e respondido', async (t) => {
  const worker = new AutomationWorker();
  const key = 'conv-mayara-pre';
  worker.pendingJobs = new Map();
  worker.transientGuardRetryDelaysMs = [5, 5, 5];

  const checks = [
    { allowed: false, transient: true, reason: 'Falha ao validar estado da conversa (Error: SUPABASE_FETCH_TIMEOUT_15000MS)' },
    { allowed: true },
    { allowed: true }
  ];
  let checkCalls = 0;
  t.mock.method(worker, 'checkCanSendAiResponse', async () => checks[Math.min(checkCalls++, checks.length - 1)]);
  t.mock.method(worker, '_resolvePendingAudioItems', async () => {});
  t.mock.method(worker, 'getConversationHistory', async () => []);
  const generated = [];
  t.mock.method(worker, 'generateResponse', async (p) => {
    generated.push(p.textMessage);
    return 'Perfeito, Mayara! 1 Feijoada Média adiantada para consumo no salão. Deseja adiantar alguma bebida ou suco?';
  });
  const sent = [];
  t.mock.method(worker, 'sendFinalResponse', async (_params, text) => { sent.push(text); return { sent: true }; });

  const job = buildMayaraJob(key);
  worker.pendingJobs.set(key, job);
  await worker.triggerGeneration(key, job);

  assert.equal(job.cancelled, false, 'falha transitória não pode cancelar o job');
  assert.equal(worker.pendingJobs.get(key), job, 'o job deve continuar pendente aguardando a nova tentativa');
  assert.equal(job.transientGuardRetries, 1);

  await waitFor(() => sent.length === 1);
  assert.deepEqual(generated, ['Uma feijoada média']);
  assert.match(sent[0], /Feijoada Média/);
  await waitFor(() => !worker.pendingJobs.has(key));
});

test('Mayara 16:19 (regressão): falha transitória no post-check regera e entrega em vez de descartar a resposta', async (t) => {
  const worker = new AutomationWorker();
  const key = 'conv-mayara-post';
  worker.pendingJobs = new Map();
  worker.transientGuardRetryDelaysMs = [5, 5, 5];

  const checks = [
    { allowed: true },
    { allowed: false, transient: true, reason: 'Falha ao validar estado da conversa (Error: SUPABASE_FETCH_TIMEOUT_15000MS)' },
    { allowed: true },
    { allowed: true }
  ];
  let checkCalls = 0;
  t.mock.method(worker, 'checkCanSendAiResponse', async () => checks[Math.min(checkCalls++, checks.length - 1)]);
  t.mock.method(worker, '_resolvePendingAudioItems', async () => {});
  t.mock.method(worker, 'getConversationHistory', async () => []);
  let genCalls = 0;
  t.mock.method(worker, 'generateResponse', async () => { genCalls++; return 'Resposta sobre a Feijoada Média'; });
  const sent = [];
  t.mock.method(worker, 'sendFinalResponse', async (_p, text) => { sent.push(text); return { sent: true }; });

  const job = buildMayaraJob(key);
  worker.pendingJobs.set(key, job);
  await worker.triggerGeneration(key, job);
  await waitFor(() => sent.length === 1);
  assert.equal(genCalls, 2);
  assert.equal(job.cancelled, false);
});

test('Falha transitória persistente esgota o backoff e libera o job; pausa humana confirmada continua descartando de imediato', async (t) => {
  const worker = new AutomationWorker();
  worker.pendingJobs = new Map();
  worker.transientGuardRetryDelaysMs = [5, 5];
  t.mock.method(worker, '_resolvePendingAudioItems', async () => {});
  t.mock.method(worker, 'getConversationHistory', async () => []);
  let genCalls = 0;
  t.mock.method(worker, 'generateResponse', async () => { genCalls++; return 'x'; });
  t.mock.method(worker, 'sendFinalResponse', async () => ({ sent: true }));

  // 1) Instabilidade persistente: 1 tentativa + 2 reagendamentos e então desiste sem gerar
  let checkCalls = 0;
  t.mock.method(worker, 'checkCanSendAiResponse', async () => {
    checkCalls++;
    return { allowed: false, transient: true, reason: 'SUPABASE_FETCH_TIMEOUT_15000MS' };
  });
  const keyA = 'conv-persistent';
  const jobA = buildMayaraJob(keyA);
  worker.pendingJobs.set(keyA, jobA);
  await worker.triggerGeneration(keyA, jobA);
  await waitFor(() => !worker.pendingJobs.has(keyA));
  assert.equal(checkCalls, 3);
  assert.equal(genCalls, 0);
  assert.equal(jobA.cancelled, true);

  // 2) Pausa humana / estado restritivo real (não transitório): descarta imediatamente, sem reagendar
  worker.checkCanSendAiResponse.mock.mockImplementation(async () => ({ allowed: false, reason: 'Conversa em estado restritivo (status: open, ai_paused: true, snoozed: false)' }));
  const keyB = 'conv-human';
  const jobB = buildMayaraJob(keyB);
  worker.pendingJobs.set(keyB, jobB);
  await worker.triggerGeneration(keyB, jobB);
  assert.equal(worker.pendingJobs.has(keyB), false);
  assert.equal(jobB.cancelled, true);
  assert.equal(jobB.transientGuardRetries, undefined);
  assert.equal(genCalls, 0);
});
