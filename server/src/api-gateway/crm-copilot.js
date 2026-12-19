import express from 'express';
import { GoogleGenerativeAI } from '@google/generative-ai';
import { supabase as defaultSupabase, resolveTargetJid } from '../supabase.js';
import { pipeline } from '../embeddings/pipeline.js';
import sessionManager from '../session-manager/index.js';
import AutomationWorker from '../automation-worker/agent.js';
import {
  commitCuratedDocument,
  sanitizeRagText
} from './knowledge-curator.js';
import {
  invalidateInboxBehaviorCache
} from '../automation-worker/inbox-behavior-cache.js';
import {
  resolveServerOrTenantGeminiKey
} from '../utils/geminiVault.js';
import {
  fetchTenantGastrofoodGroupAvailability
} from '../automation-worker/gastrofood-group-schedule.js';

const COPILOT_DOC_TITLE = 'Regras Operacionais da Casa (Copiloto CRM)';
const COPILOT_BOT_AUTHOR = '🤖 Luna Copiloto IA';

class CopilotEmbeddingsPipeline {
  static task = 'feature-extraction';
  static model = 'Xenova/all-MiniLM-L6-v2';
  static instance = null;

  static async getInstance() {
    if (this.instance === null) {
      this.instance = await pipeline(this.task, this.model, { quantized: true });
    }
    return this.instance;
  }
}

async function resolveTenantGeminiClient(supabase, tenantId, companySettings = {}) {
  const resolved = await resolveServerOrTenantGeminiKey({
    supabase,
    tenantId,
    companySettings
  }).catch(() => null);

  const apiKey =
    resolved?.apiKey ||
    (typeof companySettings?.gemini_api_key === 'string' && companySettings.gemini_api_key.startsWith('AIza')
      ? companySettings.gemini_api_key
      : null) ||
    process.env.GEMINI_API_KEY ||
    process.env.VITE_GEMINI_API_KEY ||
    null;

  if (!apiKey) return null;
  return new GoogleGenerativeAI(apiKey);
}

/**
 * Baixa mídia anexada na Anotação CRM (áudio, imagem ou PDF) e extrai transcrição/visão via Gemini.
 */
async function extractMultimodalMediaContext({ genAI, mediaUrl, mediaType }) {
  if (!genAI || !mediaUrl) return { transcript: '', visionSummary: '' };

  try {
    const res = await fetch(mediaUrl, { signal: AbortSignal.timeout(15000) });
    if (!res.ok) return { transcript: '', visionSummary: '' };

    const contentType = res.headers.get('content-type') || '';
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length === 0 || buf.length > 20 * 1024 * 1024) {
      return { transcript: '', visionSummary: '' };
    }

    const base64Data = buf.toString('base64');
    const normalizedType = String(mediaType || '').toLowerCase();
    const isAudio = normalizedType === 'audio' || contentType.startsWith('audio/');
    const isImage = normalizedType === 'image' || contentType.startsWith('image/');
    const isPdf = contentType.includes('pdf') || String(mediaUrl).toLowerCase().endsWith('.pdf');

    if (!isAudio && !isImage && !isPdf) {
      return { transcript: '', visionSummary: '' };
    }

    const mimeType = contentType.split(';')[0].trim() ||
      (isAudio ? 'audio/webm' : isImage ? 'image/jpeg' : 'application/pdf');

    const model = genAI.getGenerativeModel({ model: 'gemini-2.5-flash' });

    if (isAudio) {
      const audioRes = await model.generateContent([
        {
          inlineData: {
            mimeType,
            data: base64Data
          }
        },
        {
          text: 'Transcreva fielmente em Português do Brasil tudo o que o operador/atendente falou neste áudio interno do restaurante. Retorne APENAS o texto transcrito, sem comentários extras.'
        }
      ]);
      const transcript = String(audioRes?.response?.text?.() || '').trim();
      return { transcript, visionSummary: '' };
    }

    const visionRes = await model.generateContent([
      {
        inlineData: {
          mimeType,
          data: base64Data
        }
      },
      {
        text: 'Extraia todos os dados, regras comerciais, horários, tabelas de preços, taxas, itens de cardápio ou informações de pedido presentes nesta imagem/documento enviado pelo operador do restaurante no CRM interno, em Português do Brasil.'
      }
    ]);
    const visionSummary = String(visionRes?.response?.text?.() || '').trim();
    return { transcript: '', visionSummary };
  } catch (err) {
    console.warn('[CrmCopilot] Aviso ao extrair mídia multimodal da anotação:', err?.message || err);
    return { transcript: '', visionSummary: '' };
  }
}

function buildFallbackPlanFromHeuristics(combinedInput = '') {
  const norm = String(combinedInput || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();

  const actions = [];
  const wantsRag = /\b(rag|base de conhecimento|regra|regras|aprenda|memorize|salve na base|atualize sua base|encerram? as|horario d[aeo]|a partir de hoje|nao temos mais|nao trabalhamos)\b/.test(norm);
  const wantsOrder = /\b(lanc[ea]r?\s+o?\s*pedido|crie?\s+o?\s*pedido|envie?\s+o?\s*pedido|finaliz[ea]r?\s+o?\s*pedido)\b/.test(norm);
  const wantsResume = /\b(continu[ea]r?\s+o?\s*atendimento|retom[ea]r?\s+o?\s*atendimento|despaus[ea]|assum[ai]\s+a\s+conversa|responda\s+o\s+cliente|volte\s+a\s+atender)\b/.test(norm);

  if (wantsRag) actions.push('LEARN_RAG_RULE');
  if (wantsOrder) actions.push('LAUNCH_ORDER_FROM_HISTORY');
  if (wantsResume) actions.push('RESUME_PAUSED_CONVERSATION');
  if (actions.length === 0) actions.push('ANSWER_OR_ADVISE_OPERATOR');

  return {
    actions,
    ragRules: wantsRag
      ? [{ title: 'Regra Operacional Informada pela Equipe', ruleMarkdown: String(combinedInput || '').trim() }]
      : [],
    orderDirective: wantsOrder ? String(combinedInput || '').trim() : '',
    resumeGuidance: wantsResume ? String(combinedInput || '').trim() : '',
    operatorReply: 'Solicitação processada pelo Copiloto CRM.'
  };
}

async function planCrmCopilotActionsWithGemini({
  genAI,
  companyName,
  combinedOperatorInput,
  recentMessages = [],
  recentNotes = [],
  groupScheduleSummary = ''
}) {
  if (!genAI) {
    return buildFallbackPlanFromHeuristics(combinedOperatorInput);
  }

  try {
    const model = genAI.getGenerativeModel({
      model: 'gemini-2.5-flash',
      generationConfig: {
        temperature: 0.1,
        responseMimeType: 'application/json'
      }
    });

    const formattedChat = (recentMessages || [])
      .slice(-20)
      .map((m) => `[${m.sender_type || 'msg'}]: ${String(m.text_content || '').slice(0, 350)}`)
      .join('\n');

    const formattedNotes = (recentNotes || [])
      .slice(-6)
      .map((n) => `[${n.created_by_name || 'Nota'}]: ${String(n.content || '').slice(0, 300)}`)
      .join('\n');

    const prompt = `Você é a **Luna Copiloto IA**, assistente executiva interna de operações do estabelecimento "${companyName || 'Restaurante'}", conversando em privado com um atendente humano dentro da aba "Anotação CRM" (100% invisível ao cliente final).

Analise a mensagem/instrução do atendente (que pode vir de texto, transcrição de áudio ou análise de imagem) e retorne ESTRITAMENTE um JSON válido com o seguinte formato:
{
  "actions": ["LEARN_RAG_RULE" | "LAUNCH_ORDER_FROM_HISTORY" | "RESUME_PAUSED_CONVERSATION" | "ANSWER_OR_ADVISE_OPERATOR"],
  "ragRules": [
    {
      "title": "Título curto e claro da regra da casa",
      "ruleMarkdown": "Texto completo, autoexplicativo, objetivo e permanente da regra operacional para ser indexado na Base RAG exclusiva deste restaurante (sem gírias nem nomes de clientes específicos)."
    }
  ],
  "orderDirective": "Se o atendente pediu para lançar/finalizar o pedido do histórico desta conversa no sistema/GastroFood, descreva exatamente os itens, quantidades, ponto/acompanhamentos, modalidade (entrega/retirada), endereço e forma de pagamento extraídos do histórico + eventuais ajustes pedidos pelo atendente.",
  "resumeGuidance": "Se o atendente pediu para despausar/continuar/retomar o atendimento com o cliente no WhatsApp, descreva a orientação exata do que a IA deve dizer ao cliente agora.",
  "operatorReply": "Sua resposta clara, cordial e executiva em Português do Brasil para o atendente aqui na Anotação CRM."
}

REGRAS DE DECISÃO:
1. Inclua "LEARN_RAG_RULE" sempre que o atendente estiver ensinando, corrigindo ou atualizando uma regra da casa, horário de categoria (ex: refeições encerram às 22h), política de entrega, taxa, cardápio ou procedimento do restaurante. Você pode extrair múltiplas regras se houver mais de uma.
2. Inclua "LAUNCH_ORDER_FROM_HISTORY" somente quando o atendente pedir explicitamente para lançar/enviar/criar o pedido do cliente com base no histórico da conversa.
3. Inclua "RESUME_PAUSED_CONVERSATION" somente quando o atendente pedir explicitamente para continuar, retomar, despausar ou responder o atendimento do cliente no WhatsApp.
4. Se o atendente apenas fizer uma pergunta interna, pedir diagnóstico ou conversar sem pedir RAG/pedido/retomada, use ["ANSWER_OR_ADVISE_OPERATOR"] e responda de forma completa em "operatorReply".
5. Múltiplas ações podem ser combinadas no array "actions" se o atendente pedir duas coisas juntas (ex: "Salve na base que refeições vão até 22h e continue o atendimento oferecendo nossos lanches").

${groupScheduleSummary ? `=== HORÁRIOS DE CATEGORIAS DETECTADOS NO GASTROFOOD ===\n${groupScheduleSummary}\n` : ''}
=== ÚLTIMAS ANOTAÇÕES CRM INTERNAS ===
${formattedNotes || '(Nenhuma anotação anterior)'}

=== HISTÓRICO RECENTE DO WHATSAPP COM O CLIENTE ===
${formattedChat || '(Sem mensagens recentes)'}

=== INSTRUÇÃO ATUAL DO ATENDENTE NA ANOTAÇÃO CRM ===
${combinedOperatorInput}`;

    const result = await model.generateContent(prompt);
    const rawJson = String(result?.response?.text?.() || '').trim();
    const parsed = JSON.parse(rawJson);
    if (!parsed || !Array.isArray(parsed.actions) || parsed.actions.length === 0) {
      return buildFallbackPlanFromHeuristics(combinedOperatorInput);
    }
    return parsed;
  } catch (err) {
    console.warn('[CrmCopilot] Fallback heurístico acionado no planejador:', err?.message || err);
    return buildFallbackPlanFromHeuristics(combinedOperatorInput);
  }
}

/**
 * Persiste regras ensinadas pelo operador diretamente na Base RAG exclusiva do `tenantId`.
 */
async function defaultCommitTenantRagRule({ supabase, tenantId, operatorName, rules = [] }) {
  const validRules = (Array.isArray(rules) ? rules : []).filter(
    (r) => r && String(r.ruleMarkdown || '').trim().length >= 10
  );
  if (validRules.length === 0) {
    return { committed: false, reason: 'empty_rules' };
  }

  const nowBr = new Date().toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' });
  const blockMarkdown = validRules
    .map((r) => {
      const title = sanitizeRagText(r.title || 'Regra Operacional da Casa');
      const body = sanitizeRagText(r.ruleMarkdown || '');
      return `## ${title}\n- **Atualizado por**: ${operatorName || 'Operador'} em ${nowBr}\n- **Regra Oficial**: ${body}`;
    })
    .join('\n\n');

  const { data: existingDoc } = await supabase
    .from('knowledge_documents')
    .select('id, name')
    .eq('tenant_id', tenantId)
    .eq('name', COPILOT_DOC_TITLE)
    .is('instance_id', null)
    .order('created_at', { ascending: true })
    .limit(1)
    .maybeSingle();

  const transformer = await CopilotEmbeddingsPipeline.getInstance();
  const commitRes = await commitCuratedDocument({
    supabase,
    transformer,
    tenantId,
    instanceId: null,
    mode: existingDoc?.id ? 'merge' : 'create',
    targetDocumentId: existingDoc?.id || null,
    title: COPILOT_DOC_TITLE,
    type: 'text/markdown',
    category: 'Regras Operacionais da Casa',
    content: existingDoc?.id
      ? blockMarkdown
      : `# ${COPILOT_DOC_TITLE}\n\nRegras oficiais ensinadas pela equipe do estabelecimento via Copiloto CRM.\n\n${blockMarkdown}`,
    qualityScore: 98,
    source: 'crm_copilot_operator_training'
  });

  try {
    invalidateInboxBehaviorCache(tenantId);
  } catch {}

  return {
    committed: true,
    documentId: commitRes?.documentId || existingDoc?.id || null,
    chunksInserted: commitRes?.chunksInserted ?? validRules.length,
    rulesCount: validRules.length
  };
}

/**
 * Executa silenciosamente o pipeline oficial do AutomationWorker + GastroFood para lançar o pedido
 * a partir do histórico da conversa + orientação do operador, SEM enviar mensagem ao WhatsApp do cliente.
 */
async function defaultLaunchOrderFromHistory({
  supabase,
  tenantId,
  contact,
  conversation,
  company,
  recentMessages = [],
  orderDirective = ''
}) {
  const instanceId = conversation?.instance_id || contact?.instance_id || 'simulador';
  const rawJid = contact?.whatsapp_jid || (contact?.phone ? `${String(contact.phone).replace(/\D/g, '')}@s.whatsapp.net` : '');

  const { data: botsData } = await supabase.from('bots').select('*').eq('tenant_id', tenantId);
  const { data: instData } = instanceId && instanceId !== 'simulador'
    ? await supabase.from('whatsapp_instances').select('settings').eq('id', instanceId).maybeSingle()
    : { data: null };

  const routedBot = await AutomationWorker.routeMessageToBot(
    tenantId,
    orderDirective || 'Confirmar e lançar pedido do cliente',
    botsData || [],
    company?.settings || {},
    instData?.settings || {},
    conversation?.id
  );

  const botSettings = {
    ...(routedBot?.settings || {}),
    is_simulation: true // Garante execução mesmo se caixa estiver pausada e sem envio externo
  };

  let capturedOrderCtx = null;
  const syntheticCommand =
    `[COMANDO INTERNO DO OPERADOR NO COPILOTO CRM — EXECUÇÃO SILENCIOSA DE PEDIDO]: ` +
    `Com base no histórico confirmado desta conversa e na diretriz do operador ("${orderDirective || 'Lançar o pedido confirmado no histórico'}"), ` +
    `valide o cadastro/taxa de entrega se necessário e chame IMEDIATAMENTE a ferramenta oficial de lançamento de pedido (Enviar_pedido_gastrofood / Criar_pedido_totem) para registrar o pedido agora. ` +
    `Se a API bloquear por categoria pausada ou erro de validação, reporte o motivo exato.`;

  const aiSummary = await AutomationWorker.generateResponse({
    tenantId,
    instanceId,
    conversationId: conversation?.id,
    contactId: contact?.id,
    jid: rawJid,
    textMessage: syntheticCommand,
    messageType: 'text',
    botId: routedBot?.id || null,
    botSettings,
    sock: null,
    botDelay: 0,
    botInstructions: routedBot?.prompt || company?.settings?.bot_instructions || '',
    onSessionContext: (ctx) => {
      capturedOrderCtx = ctx;
    }
  });

  if (capturedOrderCtx?.lastCreatedOrderId || capturedOrderCtx?.lastCreatedOrderNumber) {
    return {
      ok: true,
      orderNumber: capturedOrderCtx.lastCreatedOrderNumber || '',
      orderId: capturedOrderCtx.lastCreatedOrderId || '',
      total: capturedOrderCtx.lastCreatedOrderTotal || null,
      payment: capturedOrderCtx.lastCreatedOrderPagto || '',
      summary: String(aiSummary || '').trim()
    };
  }

  return {
    ok: false,
    reason: String(aiSummary || 'O pedido não pôde ser finalizado na API (verifique se a categoria ou loja continua pausada no ERP).').trim(),
    toolHistory: capturedOrderCtx?.toolExecutionHistory || []
  };
}

/**
 * Despausa a conversa, grava o marcador oficial de retomada e envia a próxima resposta da IA ao cliente no WhatsApp.
 */
async function defaultResumePausedAttendance({
  supabase,
  tenantId,
  contact,
  conversation,
  company,
  operatorName,
  guidance = ''
}) {
  if (!conversation?.id || !conversation?.instance_id) {
    return { ok: false, reason: 'Conversa ou instância WhatsApp não localizada para retomada.' };
  }

  const instanceId = conversation.instance_id;
  const rawTarget = contact?.whatsapp_jid || (contact?.phone ? `${String(contact.phone).replace(/\D/g, '')}@s.whatsapp.net` : '');

  // 1. Limpa locks em RAM e reativa conversa/contato no banco
  AutomationWorker.clearHumanPauseOverride?.(conversation.id, rawTarget || null, contact?.id, instanceId);

  await Promise.all([
    supabase
      .from('conversations')
      .update({
        ai_paused: false,
        ai_paused_manually: false,
        status: 'bot',
        updated_at: new Date().toISOString()
      })
      .eq('id', conversation.id)
      .eq('tenant_id', tenantId),
    contact?.id
      ? supabase
          .from('contacts')
          .update({ bot_status: 'active', bot_paused_until: null })
          .eq('id', contact.id)
          .eq('tenant_id', tenantId)
      : Promise.resolve(),
    supabase.from('messages').insert({
      conversation_id: conversation.id,
      tenant_id: tenantId,
      instance_id: instanceId,
      sender_type: 'system',
      direction: 'outgoing',
      text_content: `▶️ IA Luna Retomada via Copiloto CRM por ${operatorName || 'Operador'}`,
      raw_payload: { ai_resumed: true, source: 'crm_copilot' }
    })
  ]);

  // 2. Obtém socket ativo da caixa para enviar a mensagem de retomada ao cliente
  const sock = await sessionManager.getSocketOrWake(tenantId, instanceId, true).catch(() => null);
  if (!sock || !rawTarget) {
    return {
      ok: true,
      unpaused: true,
      customerMessageSent: false,
      reason: 'IA despausada com sucesso (responderá automaticamente assim que o socket estiver online ou o cliente enviar nova mensagem).'
    };
  }

  const targetJid = await resolveTargetJid(sock, rawTarget, tenantId);
  const [{ data: botsData }, { data: instData }, { data: lastMsgs }] = await Promise.all([
    supabase.from('bots').select('*').eq('tenant_id', tenantId),
    supabase.from('whatsapp_instances').select('settings').eq('id', instanceId).maybeSingle(),
    supabase
      .from('messages')
      .select('text_content, sender_type, direction')
      .eq('tenant_id', tenantId)
      .eq('conversation_id', conversation.id)
      .neq('sender_type', 'system')
      .order('timestamp', { ascending: false })
      .limit(5)
  ]);

  const lastClientMsg = (lastMsgs || []).find((m) => m.sender_type === 'client' || m.direction === 'inbound');
  const triggerText = lastClientMsg?.text_content || 'Continuar atendimento';

  const routedBot = await AutomationWorker.routeMessageToBot(
    tenantId,
    triggerText,
    botsData || [],
    company?.settings || {},
    instData?.settings || {},
    conversation.id
  );

  const baseInstructions = routedBot?.prompt || company?.settings?.bot_instructions || '';
  const supervisorDirective = guidance
    ? `\n\n### DIRETRIZ INTERNA IMEDIATA DO SUPERVISOR/ATENDENTE (NÃO MENCIONE QUE RECEBEU INSTRUÇÃO INTERNA) ###\n- Continue o atendimento do cliente agora seguindo esta orientação da equipe: ${guidance}\n`
    : `\n\n### DIRETRIZ DE RETOMADA ###\n- Retome gentilmente o atendimento deste cliente a partir da última mensagem dele, ajudando-o a concluir sua solicitação.\n`;

  let attribution = null;
  const replyText = await AutomationWorker.generateResponse({
    tenantId,
    instanceId,
    conversationId: conversation.id,
    contactId: contact?.id,
    jid: targetJid,
    textMessage: triggerText,
    messageType: 'text',
    botId: routedBot?.id || null,
    botSettings: routedBot?.settings || {},
    sock,
    botDelay: 2,
    botInstructions: `${baseInstructions}${supervisorDirective}`,
    onAttribution: (attr) => {
      attribution = attr;
    }
  });

  if (replyText) {
    const sent = await AutomationWorker.sendFinalResponse(
      {
        tenantId,
        instanceId,
        conversationId: conversation.id,
        contactId: contact?.id,
        jid: targetJid,
        botSettings: routedBot?.settings || {},
        sock,
        botDelay: 1
      },
      replyText,
      { attribution, forceDeliverIfNotCancelled: true }
    );
    return {
      ok: true,
      unpaused: true,
      customerMessageSent: Boolean(sent?.sent !== false),
      sentPreview: String(replyText).slice(0, 220)
    };
  }

  return {
    ok: true,
    unpaused: true,
    customerMessageSent: false
  };
}

/**
 * Orquestrador principal do Copiloto Multimodal IA dentro da aba "Anotação CRM".
 */
export async function executeCrmCopilotInteraction({
  supabase = defaultSupabase,
  tenantId,
  contactId,
  conversationId = null,
  operatorName = 'Operador',
  instructionText = '',
  mediaUrl = null,
  mediaType = null,
  sourceNoteId = null,
  plannerFn = null,
  deps = {}
} = {}) {
  if (!tenantId || !contactId) {
    throw new Error('tenantId e contactId são obrigatórios para o Copiloto CRM.');
  }

  const fetchContext = deps.fetchContext || (async () => {
    const [contactRes, companyRes, convRes, notesRes] = await Promise.all([
      supabase.from('contacts').select('*').eq('id', contactId).eq('tenant_id', tenantId).maybeSingle(),
      supabase.from('companies').select('id, name, settings').eq('id', tenantId).maybeSingle(),
      conversationId
        ? supabase.from('conversations').select('*').eq('id', conversationId).eq('tenant_id', tenantId).maybeSingle()
        : supabase
            .from('conversations')
            .select('*')
            .eq('contact_id', contactId)
            .eq('tenant_id', tenantId)
            .order('last_message_at', { ascending: false })
            .limit(1)
            .maybeSingle(),
      supabase
        .from('contact_notes')
        .select('id, content, created_by_name, created_at')
        .eq('tenant_id', tenantId)
        .eq('contact_id', contactId)
        .order('created_at', { ascending: false })
        .limit(8)
    ]);

    const conversation = convRes?.data || null;
    let recentMessages = [];
    if (conversation?.id) {
      const { data: msgs } = await supabase
        .from('messages')
        .select('id, sender_type, direction, text_content, timestamp, media_type')
        .eq('tenant_id', tenantId)
        .eq('conversation_id', conversation.id)
        .order('timestamp', { ascending: false })
        .limit(25);
      recentMessages = (msgs || []).reverse();
    }

    return {
      contact: contactRes?.data || null,
      company: companyRes?.data || null,
      conversation,
      recentMessages,
      recentNotes: (notesRes?.data || []).reverse()
    };
  });

  const ctx = await fetchContext();
  if (!ctx.contact) {
    throw new Error('Contato não encontrado para este tenant.');
  }

  const genAI = plannerFn
    ? null
    : await resolveTenantGeminiClient(supabase, tenantId, ctx.company?.settings || {});

  // 1. Extração multimodal (Áudio ou Imagem anexada na Anotação CRM)
  const mediaExtracted = (mediaUrl && genAI)
    ? await extractMultimodalMediaContext({ genAI, mediaUrl, mediaType })
    : { transcript: '', visionSummary: '' };

  // Se o operador enviou áudio na Anotação CRM sem texto digitado, atualiza a nota original com a transcrição
  if (sourceNoteId && mediaExtracted.transcript && !String(instructionText || '').trim()) {
    try {
      await supabase
        .from('contact_notes')
        .update({ content: `🎤 *Áudio transcrito para Luna Copiloto:* "${mediaExtracted.transcript}"` })
        .eq('id', sourceNoteId)
        .eq('tenant_id', tenantId);
    } catch {}
  }

  const combinedParts = [
    String(instructionText || '').trim(),
    mediaExtracted.transcript ? `[Transcrição do Áudio do Operador]: ${mediaExtracted.transcript}` : '',
    mediaExtracted.visionSummary ? `[Conteúdo Extraído da Imagem/Arquivo Anexado]: ${mediaExtracted.visionSummary}` : ''
  ].filter(Boolean);

  const combinedOperatorInput = combinedParts.join('\n\n').trim();
  if (!combinedOperatorInput) {
    throw new Error('Envie um texto, áudio ou imagem com a instrução para o Copiloto IA.');
  }

  // Consulta rápida de horários de categorias GastroFood se o tenant tiver integração
  let groupScheduleSummary = '';
  if (!plannerFn && ctx.company?.settings?.gfood_store_id) {
    const grpEval = await fetchTenantGastrofoodGroupAvailability({
      storeId: ctx.company.settings.gfood_store_id,
      companySettings: ctx.company.settings
    }).catch(() => null);
    if (grpEval) {
      const openStr = grpEval.availableNow.map((g) => `${g.name} (${g.scheduleSummary})`).join(', ');
      const closedStr = grpEval.unavailableNow.map((g) => `${g.name}: ${g.reason}`).join(' | ');
      groupScheduleSummary = `Abertas agora: ${openStr || 'nenhuma'}\nEncerradas/Pausadas agora: ${closedStr || 'nenhuma'}`;
    }
  }

  // 2. Planejamento estruturado de ações
  const plan = plannerFn
    ? await plannerFn({ combinedOperatorInput, ctx })
    : await planCrmCopilotActionsWithGemini({
        genAI,
        companyName: ctx.company?.name || '',
        combinedOperatorInput,
        recentMessages: ctx.recentMessages,
        recentNotes: ctx.recentNotes,
        groupScheduleSummary
      });

  const actions = Array.isArray(plan?.actions) ? plan.actions : ['ANSWER_OR_ADVISE_OPERATOR'];
  const executionReportLines = [];
  const metadataSummary = {
    source: 'ai_crm_copilot',
    actions_executed: actions,
    conversation_id: ctx.conversation?.id || conversationId || null
  };

  if (mediaExtracted.transcript) {
    executionReportLines.push(`🎤 **Áudio compreendido:** _"${mediaExtracted.transcript}"_`);
  }

  // Ação 1: Alimentar Base RAG Exclusiva do Restaurante
  if (actions.includes('LEARN_RAG_RULE')) {
    const commitFn = deps.commitTenantRagRule || ((p) => defaultCommitTenantRagRule({ supabase, ...p }));
    const rulesToSave = Array.isArray(plan.ragRules) && plan.ragRules.length > 0
      ? plan.ragRules
      : [{ title: 'Regra Operacional da Casa', ruleMarkdown: combinedOperatorInput }];
    const ragOutcome = await commitFn({
      tenantId,
      operatorName,
      rules: rulesToSave
    });
    metadataSummary.rag_document_id = ragOutcome?.documentId || null;
    metadataSummary.rag_chunks_inserted = ragOutcome?.chunksInserted || 0;
    const rulesBullets = rulesToSave
      .map((r) => `  • **${r.title || 'Regra'}**: ${r.ruleMarkdown}`)
      .join('\n');
    executionReportLines.push(
      `🧠 **Base RAG Exclusiva Atualizada (${ctx.company?.name || 'Empresa'}):**\n${rulesBullets}`
    );
  }

  // Ação 2: Lançar Pedido a partir do Histórico da Conversa
  if (actions.includes('LAUNCH_ORDER_FROM_HISTORY')) {
    const launchFn = deps.launchOrderFromHistory || ((p) => defaultLaunchOrderFromHistory({ supabase, ...p }));
    const orderOutcome = await launchFn({
      tenantId,
      contact: ctx.contact,
      conversation: ctx.conversation,
      company: ctx.company,
      recentMessages: ctx.recentMessages,
      orderDirective: plan.orderDirective || combinedOperatorInput
    });
    metadataSummary.order_launched = Boolean(orderOutcome?.ok);
    metadataSummary.order_number = orderOutcome?.orderNumber || null;

    if (orderOutcome?.ok) {
      executionReportLines.push(
        `🧾 **Pedido Lançado com Sucesso no Sistema:** **#${orderOutcome.orderNumber || orderOutcome.orderId}**` +
        `${orderOutcome.summary ? `\n${orderOutcome.summary}` : ''}`
      );
    } else {
      executionReportLines.push(
        `⚠️ **Não foi possível concluir o lançamento automático do pedido:**\n${orderOutcome?.reason || 'Verifique a disponibilidade no ERP.'}`
      );
    }
  }

  // Ação 3: Retomar / Continuar Atendimento Pausado
  if (actions.includes('RESUME_PAUSED_CONVERSATION')) {
    const resumeFn = deps.resumePausedAttendance || ((p) => defaultResumePausedAttendance({ supabase, ...p }));
    const resumeOutcome = await resumeFn({
      tenantId,
      contact: ctx.contact,
      conversation: ctx.conversation,
      company: ctx.company,
      operatorName,
      guidance: plan.resumeGuidance || combinedOperatorInput
    });
    metadataSummary.conversation_resumed = Boolean(resumeOutcome?.ok);
    if (resumeOutcome?.ok) {
      executionReportLines.push(
        resumeOutcome.customerMessageSent
          ? `▶️ **Atendimento Retomado no WhatsApp:** IA despausada e resposta enviada ao cliente.`
          : `▶️ **IA Reativada na Conversa:** ${resumeOutcome.reason || 'Pronta para responder às próximas mensagens.'}`
      );
    } else {
      executionReportLines.push(
        `⚠️ **Falha ao retomar atendimento:** ${resumeOutcome?.reason || 'Verifique a conexão da instância.'}`
      );
    }
  }

  const headerLine = `🤖 **[LUNA COPILOTO IA — RESPOSTA INTERNA CRM]**`;
  const replyBody = String(plan?.operatorReply || '').trim();
  const finalNoteContent = [
    headerLine,
    replyBody,
    ...executionReportLines
  ].filter(Boolean).join('\n\n');

  const persistReply = deps.persistCopilotReplyNote || (async (noteInput) => {
    const { data, error } = await supabase
      .from('contact_notes')
      .insert({
        tenant_id: tenantId,
        contact_id: contactId,
        content: noteInput.content,
        created_by_name: noteInput.createdByName,
        media_metadata: noteInput.mediaMetadata,
        is_task: false,
        checklist_items: [],
        task_completed: false
      })
      .select('*')
      .single();
    if (error) throw error;
    return data;
  });

  const savedReplyNote = await persistReply({
    content: finalNoteContent,
    createdByName: COPILOT_BOT_AUTHOR,
    mediaMetadata: metadataSummary
  });

  return {
    ok: true,
    actions,
    replyNote: savedReplyNote,
    transcript: mediaExtracted.transcript || null,
    visionSummary: mediaExtracted.visionSummary || null,
    metadata: metadataSummary
  };
}

export function createCrmCopilotRouter({ supabase = defaultSupabase } = {}) {
  const router = express.Router();

  router.post('/interact', async (req, res) => {
    try {
      const tenantId = String(req.headers['x-tenant-id'] || req.body?.tenantId || '').trim();
      const contactId = String(req.body?.contactId || '').trim();
      const conversationId = req.body?.conversationId ? String(req.body.conversationId).trim() : null;
      const operatorName = String(req.body?.operatorName || 'Operador').trim();
      const instructionText = String(req.body?.text || req.body?.instructionText || '').trim();
      const mediaUrl = req.body?.mediaUrl ? String(req.body.mediaUrl).trim() : null;
      const mediaType = req.body?.mediaType ? String(req.body.mediaType).trim() : null;
      const sourceNoteId = req.body?.sourceNoteId ? String(req.body.sourceNoteId).trim() : null;

      if (!tenantId || !contactId) {
        return res.status(400).json({ ok: false, error: 'tenantId e contactId são obrigatórios.' });
      }

      const result = await executeCrmCopilotInteraction({
        supabase,
        tenantId,
        contactId,
        conversationId,
        operatorName,
        instructionText,
        mediaUrl,
        mediaType,
        sourceNoteId
      });

      return res.json(result);
    } catch (err) {
      console.error('[CrmCopilot API] Erro em /interact:', err?.message || err);
      return res.status(500).json({
        ok: false,
        error: err?.message || 'Erro interno ao processar comando no Copiloto CRM.'
      });
    }
  });

  return router;
}

export default createCrmCopilotRouter();
