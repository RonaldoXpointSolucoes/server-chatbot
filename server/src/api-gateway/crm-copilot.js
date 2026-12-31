import express from 'express';
import { GoogleGenerativeAI } from '@google/generative-ai';
import { supabase as defaultSupabase, resolveTargetJid } from '../supabase.js';
import { verifyTenantOrAdminRequest } from './auth-guard.js';
import StructuredLogger, { SUBSYSTEMS } from '../telemetry/StructuredLogger.js';
import { pipeline } from '../embeddings/pipeline.js';
import sessionManager from '../session-manager/index.js';
import AutomationWorker from '../automation-worker/agent.js';
import {
  commitCuratedDocument,
  sanitizeRagText,
  isValidUuid
} from './knowledge-curator.js';
import {
  isTechnicalSupportContext,
  interceptSilentClosureToken
} from '../automation-worker/domain-capabilities.js';
import {
  isImagePlaceholderText
} from '../automation-worker/image-analyzer.js';
import {
  invalidateInboxBehaviorCache
} from '../automation-worker/inbox-behavior-cache.js';
import {
  resolveServerOrTenantGeminiKey,
  decryptGeminiKey
} from '../utils/geminiVault.js';
import {
  fetchTenantGastrofoodGroupAvailability
} from '../automation-worker/gastrofood-group-schedule.js';
import {
  stripAiTopicCompletedTag
} from '../automation-worker/ticket-auto-resolve-manager.js';
import {
  extractUnavailableItemsFromExecution,
  buildOrderAutoLaunchBlockedItemMessage,
  buildOrderAutoLaunched6mMessage,
  orderConfirmationFollowUpManager
} from '../automation-worker/order-confirmation-followup-manager.js';
import {
  findPendingPixLinksForConversation,
  resolvePixPublicBaseUrl
} from '../pix/pix-link-service.js';
import {
  invalidateConversationContinuityCache,
  extractOperatorProhibitedItems,
  fetchAndBuildConversationContinuityContext
} from '../automation-worker/conversation-continuity-engine.js';
import {
  invalidateGastrofoodDisponibilityCache
} from '../automation-worker/gastrofood-order-firewall.js';
import {
  processTechnicianKnowledgeAndAudioForRag
} from '../automation-worker/reusable-rag-media.js';

export { extractOperatorProhibitedItems };

const COPILOT_DOC_TITLE = 'Regras Operacionais da Casa (Copiloto CRM)';
const COPILOT_BOT_AUTHOR = '🤖 Luna Copiloto IA';

const PROTECTED_TECHNICAL_TERMS = new Set([
  'paygo',
  'pay',
  'destaxa',
  'datadivas',
  'data',
  'divas',
  'gastrofood',
  'gastro',
  'food',
  'xpoint',
  'point',
  'totem',
  'totens',
  'rustdesk',
  'anydesk',
  'stone',
  'rede',
  'cielo',
  'getnet',
  'pagseguro',
  'sitef',
  'tef',
  'pdv',
  'kds',
  'erp',
  'crm',
  'rag',
  'sefaz',
  'nfce',
  'nfe',
  'sat',
  'windows',
  'android',
  'spooler',
  'ifood',
  'rappi',
  'pix',
  'lalamove',
  'luna',
  'whatsapp',
  'suporte',
  'tecnico',
  'chamado',
  'conexao',
  'queda',
  'pagamento',
  'erro',
  'falha',
  'sistema',
  'cliente',
  'clientes',
  'loja',
  'lojas',
  'caixa',
  'servidor',
  'impressora',
  'cabo',
  'internet',
  'email',
  'retorno',
  'novamente',
  'voltar',
  'tentar',
  'realizado',
  'algo',
  'errado'
]);

const PRIVACY_STOPWORDS_PT = new Set([
  'para',
  'como',
  'pelo',
  'pela',
  'este',
  'esta',
  'esse',
  'essa',
  'mais',
  'menos',
  'hoje',
  'agora',
  'quando',
  'sempre',
  'sobre',
  'entre',
  'apos',
  'antes',
  'fazer',
  'abrir',
  'avisar',
  'contato',
  'usuario',
  'atendimento',
  'comercial',
  'empresa',
  'peixaria',
  'pizzaria',
  'hamburgueria',
  'churrascaria',
  'lanchonete',
  'padaria',
  'cafeteria',
  'acaiteria',
  'restaurante',
  'mercado'
]);

function escapeRegexLiteral(str = '') {
  return String(str || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Extrai eventual resumo de análise visual / OCR (`[Visão IA]` / `image_analysis` / `vision_analysis`)
 * presente em uma linha da tabela `messages`.
 */
export function extractMessageVisionSummary(msg = {}) {
  if (!msg || typeof msg !== 'object') return '';
  const candidates = [
    msg.vision_analysis,
    msg.media_metadata?.image_analysis,
    msg.media_metadata?.vision_analysis,
    msg.media_metadata?.document_analysis,
    msg.raw_payload?.vision_analysis,
    msg.raw_payload?.media_metadata?.image_analysis,
    msg.raw_payload?.media_metadata?.vision_analysis,
    msg.raw_payload?.media_metadata?.document_analysis
  ];
  for (const cand of candidates) {
    const clean = String(cand || '').trim();
    if (clean) return clean;
  }
  return '';
}

/**
 * Formata uma mensagem do histórico recente da conversa para o planejador/extrator de regras do Copiloto CRM,
 * preservando análises `[Visão IA]` / OCR de prints de erro (ex.: TEF PayGo `QUEDA DE CONEXÃO`) e transcrições de áudio.
 */
export function formatRecentMessageForCopilotContext(msg = {}, { maxTextChars = 420, maxVisionChars = 950 } = {}) {
  if (!msg || typeof msg !== 'object') return '';
  const roleLabel = msg.sender_type || msg.direction || 'msg';
  const rawText = String(msg.text_content || '').trim();
  const isPlaceholder = isImagePlaceholderText(rawText);
  const visionSummary = extractMessageVisionSummary(msg);
  const transcript = String(msg.transcription || '').trim();

  const segments = [];
  if (rawText && (!isPlaceholder || !visionSummary)) {
    const hasEmbeddedVision = /An[áa]lise Visual \(Gemini Vision\)|\[Vis[ãa]o IA/i.test(rawText);
    segments.push(rawText.slice(0, hasEmbeddedVision ? maxVisionChars : maxTextChars));
  }

  if (visionSummary && !rawText.includes(visionSummary.slice(0, 40))) {
    segments.push(`[Visão IA / Imagem enviada pelo Cliente]: ${visionSummary.slice(0, maxVisionChars)}`);
  }

  if (transcript && transcript !== rawText) {
    segments.push(`[Áudio transcrito]: ${transcript.slice(0, maxTextChars)}`);
  }

  if (segments.length === 0) {
    segments.push(`[${msg.message_type || 'mídia'}]`);
  }

  return `[${roleLabel}]: ${segments.join(' | ')}`;
}

/**
 * Anonimiza deterministicamente uma regra aprendida para a Base RAG, removendo nome do cliente,
 * nome da loja/estabelecimento do contato, números de telefone/JID/CPF, e referências a outros clientes
 * ou chamados anteriores, preservando 100% das assinaturas técnicas (ex.: PayGo `OPS! ALGO DEU ERRADO — Pagamento não realizado - (TEF) QUEDA DE CONEXÃO`)
 * e anexando o guardrail explícito de sigilo entre clientes.
 */
export function sanitizeLearnedRagRuleForPrivacy(
  ruleInput,
  {
    contact = null,
    contactName = '',
    storeName = '',
    contactPhone = '',
    contactJid = '',
    isTechnicalSupport = false,
    appendCrossClientGuardrail = true
  } = {}
) {
  const contactObj = contact && typeof contact === 'object' ? contact : {};

  if (ruleInput && typeof ruleInput === 'object' && 'ruleMarkdown' in ruleInput) {
    return {
      ...ruleInput,
      title: sanitizeLearnedRagRuleForPrivacy(String(ruleInput.title || ''), {
        contact: contactObj,
        contactName,
        storeName,
        contactPhone,
        contactJid,
        isTechnicalSupport,
        appendCrossClientGuardrail: false
      }),
      ruleMarkdown: sanitizeLearnedRagRuleForPrivacy(String(ruleInput.ruleMarkdown || ''), {
        contact: contactObj,
        contactName,
        storeName,
        contactPhone,
        contactJid,
        isTechnicalSupport,
        appendCrossClientGuardrail
      })
    };
  }

  let text = String(ruleInput || '').trim();
  if (!text) return '';

  // 1. Remove JIDs do WhatsApp e CPFs
  text = text.replace(/\b\d{8,16}@(?:s\.whatsapp\.net|lid|c\.us|g\.us)\b/gi, '');
  text = text.replace(/\b\d{3}\.\d{3}\.\d{3}-\d{2}\b/g, '[documento omitido]');

  // 2. Remove telefones específicos do contato e padrões de telefone celular/fixo BR
  const rawPhones = [
    contactPhone,
    contactJid,
    contactObj.phone,
    contactObj.whatsapp_jid
  ]
    .map((p) => String(p || '').split('@')[0].replace(/\D/g, ''))
    .filter((d) => d.length >= 8);

  for (const digits of rawPhones) {
    const last8 = digits.slice(-8);
    if (last8.length === 8) {
      const pPart1 = escapeRegexLiteral(last8.slice(0, 4));
      const pPart2 = escapeRegexLiteral(last8.slice(4));
      const phoneVariantRe = new RegExp(
        `(?:\\+?55[\\s.-]*)?(?:\\(?\\d{2}\\)?[\\s.-]*)?9?${pPart1}[\\s.-]?${pPart2}`,
        'g'
      );
      text = text.replace(phoneVariantRe, '');
    }
  }

  text = text.replace(
    /\b(?:tel(?:efone)?|cel(?:ular)?|whats(?:app)?|fone)\s*:?\s*(?:\+?55[\s.-]*)?(?:\(?\d{2}\)?[\s.-]*)?9?\d{4}[\s.-]?\d{4}\b/gi,
    ''
  );
  text = text.replace(/(?:\+55[\s.-]*)?\(\d{2}\)\s*9?\d{4}[-\s]\d{4}/g, '');
  text = text.replace(/\b(?:55)?\d{2}\s+9\d{4}[-\s]\d{4}\b/g, '');

  // 3. Coleta nomes explícitos de loja e tokens seguros do nome do contato
  const rawStoreCandidates = [
    storeName,
    contactObj.store_name,
    contactObj.company_name,
    contactObj.customer_profile?.store_name
  ]
    .map((s) => String(s || '').trim())
    .filter((s) => s.length >= 3);

  const rawNameCandidates = [
    contactName,
    contactObj.name,
    contactObj.custom_name
  ]
    .map((n) => String(n || '').trim())
    .filter(Boolean);

  for (const fullCandidate of rawNameCandidates) {
    const partsBySep = fullCandidate
      .split(/\s*[-|/()]\s*/)
      .map((p) => p.trim())
      .filter((p) => p.length >= 3);
    if (partsBySep.length > 1) {
      for (const seg of partsBySep.slice(1)) {
        rawStoreCandidates.push(seg);
      }
    }
  }

  const uniqueStores = Array.from(new Set(rawStoreCandidates)).sort((a, b) => b.length - a.length);
  for (const st of uniqueStores) {
    const normSt = st
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase();
    if (PROTECTED_TECHNICAL_TERMS.has(normSt)) continue;
    const storeRe = new RegExp(`\\b${escapeRegexLiteral(st)}\\b`, 'gi');
    text = text.replace(storeRe, 'a loja');
  }

  const safePersonTokens = new Set();
  const fullPersonNames = new Set();
  for (const rawName of rawNameCandidates) {
    const primaryPersonSegment = rawName.split(/\s*[-|/()]\s*/)[0].trim();
    if (primaryPersonSegment.length >= 3) {
      const normFull = primaryPersonSegment
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase();
      if (!PROTECTED_TECHNICAL_TERMS.has(normFull) && !PRIVACY_STOPWORDS_PT.has(normFull)) {
        fullPersonNames.add(primaryPersonSegment);
      }
    }
    const tokens = rawName
      .replace(/[^\p{L}\s-]/gu, ' ')
      .split(/\s+/)
      .map((t) => t.trim())
      .filter((t) => t.length >= 3);
    for (const tk of tokens) {
      const normTk = tk
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase();
      if (
        normTk.length >= 3 &&
        !PROTECTED_TECHNICAL_TERMS.has(normTk) &&
        !PRIVACY_STOPWORDS_PT.has(normTk)
      ) {
        safePersonTokens.add(tk);
      }
    }
  }

  const orderedNameTargets = [
    ...Array.from(fullPersonNames).sort((a, b) => b.length - a.length),
    ...Array.from(safePersonTokens).sort((a, b) => b.length - a.length)
  ];

  const storeTypePattern =
    '(?:loja|estabelecimento|empresa|restaurante|peixaria|pizzaria|hamburgueria|churrascaria|lanchonete|mercado|padaria|cafeteria|a[cç]aiteria|bar)';

  for (const targetName of orderedNameTargets) {
    const esc = escapeRegexLiteral(targetName);
    text = text.replace(
      new RegExp(`\\b${storeTypePattern}\\s+(?:do|da|de)\\s+${esc}\\b`, 'gi'),
      'a loja'
    );
    text = text.replace(
      new RegExp(`\\b(?:caso|chamado|ticket|atendimento)\\s+(?:do\\s+|da\\s+|de\\s+)?${esc}\\b`, 'gi'),
      'atendimento técnico'
    );
    text = text.replace(new RegExp(`\\b(?:o|a)\\s+cliente\\s+${esc}\\b`, 'gi'), 'o cliente');
    text = text.replace(new RegExp(`\\b(?:do|da)\\s+cliente\\s+${esc}\\b`, 'gi'), 'do cliente');
    text = text.replace(new RegExp(`\\b(?:ao|à)\\s+(?:cliente\\s+)?${esc}\\b`, 'gi'), 'ao cliente');
    text = text.replace(
      new RegExp(`\\bpara\\s+(?:o\\s+|a\\s+)?(?:cliente\\s+)?${esc}\\b`, 'gi'),
      'para o cliente'
    );
    text = text.replace(new RegExp(`\\b(?:com\\s+o|com\\s+a)\\s+(?:cliente\\s+)?${esc}\\b`, 'gi'), 'com o cliente');
    text = text.replace(new RegExp(`\\b(?:do|da)\\s+${esc}\\b`, 'gi'), 'do cliente');
    text = text.replace(new RegExp(`\\b${esc}\\b`, 'gi'), 'o cliente');
  }

  // Em contexto de suporte técnico / software / TEF, neutraliza referências residuais ao segmento da loja do contato (ex.: "da peixaria" -> "da loja")
  const hasTechSupportDomainMarkers =
    Boolean(isTechnicalSupport) ||
    /\b(pay-?go|destaxa|tef|totem|datadivas|pdv|sefaz|nfc-?e|nf-?e|rustdesk|queda\s+de\s+conex[aã]o)\b/i.test(
      text
    );
  if (hasTechSupportDomainMarkers) {
    text = text
      .replace(/\bda\s+peixaria\b/gi, 'da loja')
      .replace(/\bna\s+peixaria\b/gi, 'na loja')
      .replace(/\bpela\s+peixaria\b/gi, 'pela loja')
      .replace(/\b(?:a|o)\s+peixaria\b/gi, 'a loja')
      .replace(/\bpeixaria\b/gi, 'loja');
  }

  // 4. Neutraliza menções a outros clientes ou chamados prévios de terceiros
  text = text.replace(
    /\bque\s+outro(?:s)?\s+cliente(?:s)?\s+tamb[eé]m\s+(?:teve|tiveram|est[aá](?:o)?\s+com|relatou|relataram|passou\s+por|chamou\s+com)[^.,;\n]*?\s+e\s+que\b/gi,
    'que'
  );
  text = text.replace(
    /[,;]?\s*(?:e\s+)?(?:que\s+)?outro(?:s)?\s+cliente(?:s)?\s+tamb[eé]m\s+(?:teve|tiveram|est[aá](?:o)?\s+com|relatou|relataram|passou\s+por|chamou\s+com)[^.,;\n]*/gi,
    ''
  );
  text = text.replace(
    /\bj[aá]\s+(?:temos|existe|h[aá]|abrimos)\s+(?:um\s+|o\s+)?chamado(?:\s+t[eé]cnico)?(?:\s+aberto)?(?:\s+(?:de|para)\s+outr[oa]\s+(?:cliente|loja))?\s+(?:l[aá]\s+)?(?:na|junto\s+[àa])\s+(pay-?go)\b/gi,
    'será aberto um chamado técnico junto à $1 para a loja'
  );

  // 4b. Remove datas efêmeras explícitas ("hoje dia 31", "no dia 31/12/2026", "31/12/2026") preservando versões e métricas técnicas (Windows 10/11, 100%, 80mm)
  text = text
    .replace(
      /\b(?:hoje|ontem|amanh[aã])\s*,?\s*dia\s+\d{1,2}(?:\s*\/\s*\d{1,2}(?:\s*\/\s*\d{2,4})?|\s+de\s+[a-zç]+)?\b/gi,
      ''
    )
    .replace(
      /\b(?:no\s+|neste\s+|nesse\s+)?dia\s+\d{1,2}(?:\s*\/\s*\d{1,2}(?:\s*\/\s*\d{2,4})?|\s+de\s+(?:janeiro|fevereiro|mar[cç]o|abril|maio|junho|julho|agosto|setembro|outubro|novembro|dezembro))\b/gi,
      ''
    )
    .replace(/\b\d{1,2}\/\d{1,2}\/\d{2,4}\b/g, '');

  // 5. Higieniza parênteses residuais de contato/telefone e contrações duplicadas
  text = text
    .replace(/\(\s*(?:a\s+loja|o\s+cliente)?[\s,;/:-]*(?:tel(?:efone)?|cel(?:ular)?|fone|whats(?:app)?)?[\s,;/:-]*\)/gi, '')
    .replace(/\b(?:tel(?:efone)?|cel(?:ular)?|fone)\s*(?:[/,;-]+\s*)*(?=[),.!\n]|$)/gi, '')
    .replace(/\(\s*[,;/:-]+\s*([^)]+)\)/g, '($1)')
    .replace(/\(\s*([^)]+?)\s*[,;/:-]+\s*\)/g, '($1)')
    .replace(/\(\s*\)/g, '')
    .replace(/\bda\s+a\s+loja\b/gi, 'da loja')
    .replace(/\bna\s+a\s+loja\b/gi, 'na loja')
    .replace(/\bpela\s+a\s+loja\b/gi, 'pela loja')
    .replace(/\ba\s+a\s+loja\b/gi, 'a loja')
    .replace(/\bdo\s+o\s+cliente\b/gi, 'do cliente')
    .replace(/\bao\s+o\s+cliente\b/gi, 'ao cliente')
    .replace(/\bpara\s+o\s+o\s+cliente\b/gi, 'para o cliente')
    .replace(/\bo\s+cliente\s+o\s+cliente\b/gi, 'o cliente')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\s+([,.;:!?])/g, '$1')
    .trim();

  // 6. Anexa guardrail explícito de sigilo entre clientes ao chunk RAG
  if (
    appendCrossClientGuardrail &&
    !/sem\s+(?:jamais|nunca)\s+mencionar\s+outros\s+clientes/i.test(text)
  ) {
    const mentionsPayGo = /\bpay-?go\b/i.test(text);
    const guardrailLine = mentionsPayGo
      ? '\n- **Diretriz Obrigatória de Sigilo Entre Clientes**: Aplique sempre este procedimento de forma individualizada para a loja em atendimento (informar que abrirá chamado técnico junto à PayGo para tratar a demanda da loja e avisará assim que houver retorno), sem jamais mencionar outros clientes, outras lojas ou chamados anteriores.'
      : '\n- **Diretriz Obrigatória de Sigilo Entre Clientes**: Aplique sempre este procedimento de forma individualizada para o cliente e a loja em atendimento, sem jamais mencionar outros clientes, outras lojas ou chamados/atendimentos anteriores.';
    text = `${text}${guardrailLine}`;
  }

  return text;
}

/**
 * Resolve o `instance_id` de destino ao gravar regras aprendidas via Copiloto CRM.
 * Conversas em caixas de Suporte Técnico (como `Suporte X-Point` `b00f4ecc-b9c5-488d-9b7c-90e2189a1f4d`)
 * são estritamente escopadas ao `instance_id` daquela caixa para ficarem visíveis no Top-K do Suporte
 * sem poluir caixas comerciais; caixas comerciais padrão de restaurante mantêm `null` (global do tenant).
 */
export function resolveCopilotRagTargetInstanceId({
  conversation = null,
  contact = null,
  instanceConfig = null,
  botsData = [],
  explicitInstanceId = undefined
} = {}) {
  if (explicitInstanceId !== undefined) {
    const safeExplicit = isValidUuid(explicitInstanceId) ? explicitInstanceId.trim() : null;
    return {
      targetInstanceId: safeExplicit,
      isTechnicalSupport: isTechnicalSupportContext({
        instanceConfig,
        instanceId: safeExplicit || '',
        instanceName: instanceConfig?.display_name || instanceConfig?.name || ''
      })
    };
  }

  const rawInstanceId = String(
    conversation?.instance_id || contact?.instance_id || instanceConfig?.id || ''
  ).trim();
  if (!isValidUuid(rawInstanceId)) {
    return { targetInstanceId: null, isTechnicalSupport: false };
  }

  const boundBots = (Array.isArray(botsData) ? botsData : []).filter(
    (b) =>
      b &&
      b.status !== 'inactive' &&
      Array.isArray(b.channels) &&
      b.channels.includes(rawInstanceId)
  );

  const isTechSupport = isTechnicalSupportContext({
    botSettings: boundBots[0] || null,
    instanceConfig,
    instanceId: rawInstanceId,
    instanceName:
      instanceConfig?.display_name ||
      instanceConfig?.name ||
      instanceConfig?.settings?.display_name ||
      ''
  });

  const isolateInboxRag = Boolean(
    isTechSupport || instanceConfig?.settings?.isolate_inbox_rag === true
  );

  return {
    targetInstanceId: isolateInboxRag ? rawInstanceId : null,
    isTechnicalSupport: isTechSupport
  };
}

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

function isValidResolvedGeminiApiKey(rawKey) {
  if (!rawKey || typeof rawKey !== 'string') return false;
  const clean = rawKey.replace(/^['"]|['"]$/g, '').trim();
  return (
    clean.length >= 25 &&
    (clean.startsWith('AIza') || clean.startsWith('AQ.')) &&
    !clean.includes('SERVER_MANAGED')
  );
}

async function resolveTenantGeminiClient(supabase, tenantId, companySettings = {}) {
  const customKeyCandidate =
    typeof companySettings?.gemini_api_key === 'string' && companySettings.gemini_api_key.trim()
      ? companySettings.gemini_api_key.trim()
      : null;

  const resolved = await resolveServerOrTenantGeminiKey(
    supabase,
    tenantId,
    customKeyCandidate
  ).catch(() => '');

  const resolvedStr =
    typeof resolved === 'string'
      ? resolved.trim()
      : typeof resolved?.apiKey === 'string'
      ? resolved.apiKey.trim()
      : '';

  const fallbackCandidates = [
    resolvedStr,
    customKeyCandidate ? decryptGeminiKey(customKeyCandidate) : '',
    decryptGeminiKey(process.env.GEMINI_API_KEY || process.env.VITE_GEMINI_API_KEY || '')
  ];

  const apiKey = fallbackCandidates.find((k) => isValidResolvedGeminiApiKey(k)) || null;
  if (!apiKey) return null;
  return new GoogleGenerativeAI(apiKey.replace(/^['"]|['"]$/g, '').trim());
}

function parseJsonFromGeminiResponse(rawText = '') {
  const trimmed = String(rawText || '').trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    let cleaned = trimmed;
    if (cleaned.includes('```json')) {
      cleaned = cleaned.split('```json')[1].split('```')[0].trim();
    } else if (cleaned.includes('```')) {
      cleaned = cleaned.split('```')[1].split('```')[0].trim();
    }
    return JSON.parse(cleaned);
  }
}

function isOrchestratorBot(bot) {
  if (!bot || typeof bot !== 'object') return false;
  const name = String(bot.name || '').toLowerCase();
  const role = String(bot.role || '').toLowerCase();
  const cat = String(bot.category || '').toLowerCase();
  return (
    name.includes('(orquestrador)') ||
    name.includes('orquestrador') ||
    role === 'orquestrador' ||
    cat === 'orquestrador'
  );
}

function isOrderCapableBot(bot, worker = AutomationWorker) {
  if (!bot || typeof bot !== 'object') return false;
  const detectedRole = typeof worker?.detectSpecialistRole === 'function'
    ? worker.detectSpecialistRole(bot)
    : 'unified';
  if (detectedRole === 'order' || detectedRole === 'unified') return true;
  const endpoints = Array.isArray(bot.enabled_endpoints) ? bot.enabled_endpoints : [];
  return endpoints.includes('pedido') || endpoints.includes('totem_pro');
}

/**
 * Resolve com segurança o especialista elegível para a conversa/instância usando a assinatura oficial
 * `AutomationWorker.routeMessageToBot(eligibleBots, textMessage, tenantId, conversationId, orchestratorInstructions, options)`.
 */
export async function resolveEligibleBotForConversation({
  automationWorker = AutomationWorker,
  botsData = [],
  instanceId = null,
  textForRouting = '',
  tenantId = null,
  conversationId = null,
  companySettings = {},
  preferOrderSpecialist = false,
  supabase = null,
  genAI = undefined
} = {}) {
  const worker = automationWorker || AutomationWorker;
  const allBots = Array.isArray(botsData)
    ? botsData.filter((b) => b && typeof b === 'object')
    : [];

  const fallbackBot = {
    id: null,
    name: companySettings?.nome_ia || 'Luna IA'
  };

  if (allBots.length === 0) {
    return fallbackBot;
  }

  const orchestratorBot = allBots.find((b) => isOrchestratorBot(b) && b.status === 'active') || null;
  const orchestratorInstructions =
    orchestratorBot?.systemPrompt || orchestratorBot?.system_prompt || '';

  const isBoundToInstance = (bot) => {
    if (!instanceId || instanceId === 'simulador') return true;
    return Array.isArray(bot.channels) && bot.channels.includes(instanceId);
  };

  let eligibleSpecialists = allBots.filter(
    (bot) =>
      !isOrchestratorBot(bot) &&
      bot.status === 'active' &&
      bot.autoReply !== false &&
      isBoundToInstance(bot)
  );

  if (eligibleSpecialists.length === 0) {
    eligibleSpecialists = allBots.filter(
      (bot) => !isOrchestratorBot(bot) && bot.status === 'active' && bot.autoReply !== false
    );
  }

  if (preferOrderSpecialist && eligibleSpecialists.length > 1) {
    const orderSpecialists = eligibleSpecialists.filter((b) => isOrderCapableBot(b, worker));
    if (orderSpecialists.length > 0) {
      eligibleSpecialists = orderSpecialists;
    }
  }

  if (Array.isArray(eligibleSpecialists) && eligibleSpecialists.length > 0) {
    const routed = typeof worker?.routeMessageToBot === 'function'
      ? await worker.routeMessageToBot(
          eligibleSpecialists,
          String(textForRouting || 'Atendimento ao cliente'),
          tenantId,
          conversationId,
          orchestratorInstructions,
          {
            supabaseClient: supabase || undefined,
            companySettings,
            ...(genAI !== undefined ? { genAI } : {})
          }
        )
      : eligibleSpecialists[0];

    if (routed && typeof routed === 'object') {
      return routed;
    }
    return eligibleSpecialists[0];
  }

  if (orchestratorBot && isBoundToInstance(orchestratorBot) && orchestratorBot.autoReply !== false) {
    return orchestratorBot;
  }

  return (
    allBots.find((b) => b.status === 'active' && isBoundToInstance(b)) ||
    allBots.find((b) => b.status === 'active') ||
    allBots[0] ||
    fallbackBot
  );
}

const COPILOT_GEMINI_FALLBACK_MODELS = [
  'gemini-2.5-flash',
  'gemini-2.5-flash-lite',
  'gemini-2.0-flash'
];

function isRetryableGeminiModelError(err) {
  const status = Number(err?.status || err?.statusCode || err?.httpStatus || 0);
  if ([404, 429, 500, 502, 503, 504].includes(status)) return true;
  const msg = String(err?.message || err || '').toLowerCase();
  return (
    msg.includes('429') ||
    msg.includes('503') ||
    msg.includes('500') ||
    msg.includes('404') ||
    msg.includes('overloaded') ||
    msg.includes('unavailable') ||
    msg.includes('resource_exhausted') ||
    msg.includes('quota') ||
    msg.includes('rate limit') ||
    msg.includes('not found')
  );
}

async function generateContentWithModelFallback(
  genAI,
  requestInput,
  { models = COPILOT_GEMINI_FALLBACK_MODELS, generationConfig = undefined } = {}
) {
  const candidateModels = Array.isArray(models) && models.length > 0
    ? models
    : COPILOT_GEMINI_FALLBACK_MODELS;
  let lastError = null;

  for (let i = 0; i < candidateModels.length; i++) {
    const modelName = candidateModels[i];
    try {
      const modelOpts = generationConfig
        ? { model: modelName, generationConfig }
        : { model: modelName };
      const model = genAI.getGenerativeModel(modelOpts);
      return await model.generateContent(requestInput);
    } catch (err) {
      lastError = err;
      if (i < candidateModels.length - 1 && isRetryableGeminiModelError(err)) {
        console.warn(
          `[CrmCopilot] Modelo Gemini ${modelName} indisponível (${err?.message || err}). Acionando fallback para ${candidateModels[i + 1]}...`
        );
        continue;
      }
      throw err;
    }
  }

  throw lastError || new Error('Nenhum modelo Gemini disponível para processar a solicitação.');
}

function parseInlineBase64OrDataUrl(rawInput = '', fallbackMime = '') {
  const str = String(rawInput || '').trim();
  if (!str) return null;

  if (str.startsWith('data:')) {
    const commaIdx = str.indexOf(',');
    if (commaIdx === -1) return null;
    const header = str.slice(5, commaIdx);
    const dataPart = str.slice(commaIdx + 1).replace(/\s+/g, '');
    const mimeFromHeader = header.split(';')[0].trim().toLowerCase();
    if (!dataPart) return null;
    return {
      base64Data: dataPart,
      mimeType: mimeFromHeader || String(fallbackMime || '').split(';')[0].trim().toLowerCase()
    };
  }

  const compactBase64 = str.replace(/\s+/g, '');
  if (!compactBase64) return null;
  return {
    base64Data: compactBase64,
    mimeType: String(fallbackMime || '').split(';')[0].trim().toLowerCase()
  };
}

function sanitizeHttpMediaUrl(rawUrl) {
  const trimmed = typeof rawUrl === 'string' ? rawUrl.trim() : '';
  if (!trimmed) return null;
  return /^https?:\/\//i.test(trimmed) ? trimmed : null;
}

function normalizeCopilotAttachmentsInput({
  attachments = null,
  mediaUrl = null,
  mediaBase64 = null,
  mediaMimeType = null,
  mediaType = null,
  fileName = null,
  durationSeconds = null
} = {}) {
  const list = [];
  const seenB64 = new Set();
  const seenUrls = new Set();

  const pushItem = (raw = {}) => {
    if (!raw || typeof raw !== 'object') return;
    const itemUrl = raw.mediaUrl ?? raw.media_url ?? null;
    const itemBase64 = raw.mediaBase64 ?? raw.media_base64 ?? null;
    if (!itemUrl && !itemBase64) return;

    const cleanUrl = typeof itemUrl === 'string' ? itemUrl.trim() : null;
    const cleanBase64 = typeof itemBase64 === 'string' ? itemBase64.trim() : null;
    if (!cleanUrl && !cleanBase64) return;

    const b64Key = cleanBase64 ? `${cleanBase64.slice(0, 64)}:${cleanBase64.length}` : null;
    const urlKey = cleanUrl && !cleanUrl.startsWith('data:') ? cleanUrl : null;

    if ((b64Key && seenB64.has(b64Key)) || (urlKey && seenUrls.has(urlKey))) {
      return;
    }
    if (b64Key) seenB64.add(b64Key);
    if (urlKey) seenUrls.add(urlKey);

    const rawDur = raw.durationSeconds ?? raw.duration_seconds ?? null;
    const parsedDur = rawDur !== null && rawDur !== undefined && rawDur !== '' ? Number(rawDur) : null;

    list.push({
      mediaUrl: cleanUrl,
      mediaBase64: cleanBase64,
      mediaMimeType: String(raw.mediaMimeType ?? raw.media_mime_type ?? '').trim() || null,
      mediaType: String(raw.mediaType ?? raw.media_type ?? '').trim() || null,
      fileName: String(raw.fileName ?? raw.file_name ?? '').trim() || null,
      durationSeconds: Number.isFinite(parsedDur) && parsedDur > 0 ? parsedDur : null
    });
  };

  if (Array.isArray(attachments)) {
    for (const att of attachments) {
      pushItem(att);
    }
  }

  if (mediaUrl || mediaBase64) {
    pushItem({
      mediaUrl,
      mediaBase64,
      mediaMimeType,
      mediaType,
      fileName,
      durationSeconds
    });
  }

  return list;
}

async function extractSingleMediaAttachment({
  genAI,
  item,
  models = COPILOT_GEMINI_FALLBACK_MODELS
}) {
  const {
    mediaUrl = null,
    mediaBase64 = null,
    mediaMimeType = null,
    mediaType = null,
    fileName = null,
    durationSeconds = null
  } = item || {};

  if (!genAI || (!mediaUrl && !mediaBase64)) {
    return null;
  }

  let base64Data = '';
  let rawBuffer = null;
  let contentType = String(mediaMimeType || '').split(';')[0].trim().toLowerCase();

  if (mediaBase64) {
    const parsed = parseInlineBase64OrDataUrl(mediaBase64, contentType);
    if (parsed?.base64Data) {
      base64Data = parsed.base64Data;
      contentType = parsed.mimeType || contentType;
      rawBuffer = Buffer.from(base64Data, 'base64');
    }
  } else if (typeof mediaUrl === 'string' && mediaUrl.trim().startsWith('data:')) {
    const parsed = parseInlineBase64OrDataUrl(mediaUrl, contentType);
    if (parsed?.base64Data) {
      base64Data = parsed.base64Data;
      contentType = parsed.mimeType || contentType;
      rawBuffer = Buffer.from(base64Data, 'base64');
    }
  } else if (mediaUrl && /^https?:\/\//i.test(String(mediaUrl).trim())) {
    const res = await fetch(String(mediaUrl).trim(), { signal: AbortSignal.timeout(15000) });
    if (!res.ok) return null;

    const headerContentType = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length === 0 || buf.length > 20 * 1024 * 1024) {
      return null;
    }
    rawBuffer = buf;
    base64Data = buf.toString('base64');
    contentType = headerContentType || contentType;
  }

  if (!base64Data || base64Data.length > 28 * 1024 * 1024) {
    return null;
  }

  const normalizedType = String(mediaType || '').toLowerCase();
  const safeUrlLower =
    typeof mediaUrl === 'string' && !mediaUrl.startsWith('data:') ? mediaUrl.toLowerCase() : '';
  const safeNameLower = String(fileName || '').toLowerCase();
  const hintPath = `${safeNameLower} ${safeUrlLower}`;

  const isExplicitVideo =
    normalizedType === 'video' ||
    contentType === 'video/mp4' ||
    contentType === 'video/quicktime' ||
    (contentType === 'video/webm' && normalizedType !== 'audio') ||
    (!normalizedType && /\.(mp4|mov)(?:\?|\b|$)/.test(hintPath));

  const isAudio =
    !isExplicitVideo &&
    (normalizedType === 'audio' ||
      contentType.startsWith('audio/') ||
      (contentType === 'video/webm' && normalizedType === 'audio') ||
      /\.(ogg|opus|mp3|m4a|aac|wav)(?:\?|\b|$)/.test(hintPath) ||
      (/\.webm(?:\?|\b|$)/.test(hintPath) && normalizedType !== 'video'));

  const isImage =
    !isAudio &&
    !isExplicitVideo &&
    (normalizedType === 'image' ||
      contentType.startsWith('image/') ||
      /\.(png|jpe?g|webp|gif)(?:\?|\b|$)/.test(hintPath));

  const isTextDoc =
    !isAudio &&
    !isExplicitVideo &&
    !isImage &&
    (contentType.startsWith('text/') || /\.(txt|md|csv)(?:\?|\b|$)/.test(hintPath));

  const isPdfOrDocument =
    !isAudio &&
    !isExplicitVideo &&
    !isImage &&
    (normalizedType === 'document' ||
      contentType.includes('pdf') ||
      /\.pdf(?:\?|\b|$)/.test(hintPath) ||
      isTextDoc);

  if (!isAudio && !isImage && !isExplicitVideo && !isPdfOrDocument) {
    return null;
  }

  if (isAudio) {
    const cleanAudioMime =
      contentType && contentType !== 'application/octet-stream'
        ? (contentType === 'video/webm' ? 'audio/webm' : contentType === 'audio/opus' ? 'audio/ogg' : contentType)
        : 'audio/webm';

    const audioRes = await generateContentWithModelFallback(
      genAI,
      [
        {
          inlineData: {
            mimeType: cleanAudioMime,
            data: base64Data
          }
        },
        {
          text: 'Transcreva fielmente em Português do Brasil tudo o que o técnico/operador falou neste áudio enviado no CRM interno. Retorne APENAS o texto transcrito na íntegra, sem comentários extras.'
        }
      ],
      { models }
    );
    const transcript = String(audioRes?.response?.text?.() || '').trim();
    return {
      kind: 'audio',
      fileName,
      mimeType: cleanAudioMime,
      durationSeconds,
      transcript,
      summary: transcript,
      audioBuffer: rawBuffer,
      mediaBase64: base64Data,
      mediaUrl: sanitizeHttpMediaUrl(mediaUrl)
    };
  }

  if (isImage) {
    const cleanImageMime =
      contentType && contentType.startsWith('image/') ? contentType : 'image/jpeg';
    const imgRes = await generateContentWithModelFallback(
      genAI,
      [
        {
          inlineData: {
            mimeType: cleanImageMime,
            data: base64Data
          }
        },
        {
          text: 'Extraia via OCR técnico e análise visual todos os textos de erro, telas, configurações, regras comerciais, horários, tabelas ou dados presentes nesta imagem/print enviado pelo operador no CRM interno, em Português do Brasil.'
        }
      ],
      { models }
    );
    const visionSummary = String(imgRes?.response?.text?.() || '').trim();
    return {
      kind: 'image',
      fileName,
      mimeType: cleanImageMime,
      summary: visionSummary
    };
  }

  if (isExplicitVideo) {
    const cleanVideoMime =
      contentType === 'video/webm'
        ? 'video/webm'
        : contentType === 'video/quicktime'
        ? 'video/quicktime'
        : 'video/mp4';
    const vidRes = await generateContentWithModelFallback(
      genAI,
      [
        {
          inlineData: {
            mimeType: cleanVideoMime,
            data: base64Data
          }
        },
        {
          text: 'Analise este vídeo técnico/operacional (visual das telas + fala narrada) em Português do Brasil. Extraia o problema demonstrado e descreva o passo a passo técnico exato executado na tela e explicado na narração.'
        }
      ],
      { models }
    );
    const videoSummary = String(vidRes?.response?.text?.() || '').trim();
    return {
      kind: 'video',
      fileName,
      mimeType: cleanVideoMime,
      summary: videoSummary
    };
  }

  // PDF ou Documento Técnico
  if (isTextDoc && rawBuffer) {
    const utf8Text = rawBuffer.toString('utf-8').trim().slice(0, 12000);
    return {
      kind: 'document',
      fileName,
      mimeType: contentType || 'text/plain',
      summary: utf8Text
    };
  }

  const isActualPdf =
    contentType.includes('pdf') || /\.pdf(?:\?|\b|$)/.test(hintPath) || !contentType;
  const docInlineMime = isActualPdf ? 'application/pdf' : contentType;

  try {
    const docRes = await generateContentWithModelFallback(
      genAI,
      [
        {
          inlineData: {
            mimeType: docInlineMime,
            data: base64Data
          }
        },
        {
          text: 'Resuma com precisão técnica em Português do Brasil todos os procedimentos, parâmetros, códigos de erro, regras operacionais ou instruções presentes neste documento anexado pelo operador.'
        }
      ],
      { models }
    );
    const documentSummary = String(docRes?.response?.text?.() || '').trim();
    return {
      kind: 'document',
      fileName,
      mimeType: docInlineMime,
      summary: documentSummary
    };
  } catch (docErr) {
    console.warn('[CrmCopilot] Fallback textual para documento binário não-PDF:', docErr?.message || docErr);
    return {
      kind: 'document',
      fileName,
      mimeType: docInlineMime,
      summary: fileName ? `Documento técnico anexado pelo operador: ${fileName}` : ''
    };
  }
}

/**
 * Extrai inteligência multimodal via Gemini a partir de múltiplos anexos simultâneos (`attachments`:
 * Áudio + Imagens/Prints + Vídeos + PDFs/Documentos) E/OU campos singulares legados (`mediaUrl` / `mediaBase64`),
 * mantendo 100% de retrocompatibilidade e fallback resiliente de modelos Gemini em caso de 429/503.
 */
export async function extractMultimodalMediaContext({
  genAI,
  mediaUrl = null,
  mediaBase64 = null,
  mediaMimeType = null,
  mediaType = null,
  fileName = null,
  durationSeconds = null,
  attachments = null,
  models = COPILOT_GEMINI_FALLBACK_MODELS
} = {}) {
  const normalizedItems = normalizeCopilotAttachmentsInput({
    attachments,
    mediaUrl,
    mediaBase64,
    mediaMimeType,
    mediaType,
    fileName,
    durationSeconds
  });

  if (!genAI || normalizedItems.length === 0) {
    return {
      transcript: '',
      visionSummary: '',
      videoSummary: '',
      documentSummary: '',
      items: [],
      primaryAudioItem: null
    };
  }

  try {
    const transcripts = [];
    const visionSummaries = [];
    const videoSummaries = [];
    const documentSummaries = [];
    const processedItems = [];
    let primaryAudioItem = null;

    for (const item of normalizedItems) {
      try {
        const extracted = await extractSingleMediaAttachment({ genAI, item, models });
        if (!extracted) continue;
        processedItems.push(extracted);

        if (extracted.kind === 'audio' && extracted.transcript) {
          transcripts.push(extracted.transcript);
          if (!primaryAudioItem) {
            primaryAudioItem = {
              ...item,
              mediaMimeType: extracted.mimeType,
              transcript: extracted.transcript,
              audioBuffer: extracted.audioBuffer || null,
              mediaBase64: extracted.mediaBase64 || item.mediaBase64 || null,
              mediaUrl: extracted.mediaUrl || item.mediaUrl || null
            };
          }
        } else if (extracted.kind === 'image' && extracted.summary) {
          visionSummaries.push(extracted.summary);
        } else if (extracted.kind === 'video' && extracted.summary) {
          videoSummaries.push(extracted.summary);
        } else if (extracted.kind === 'document' && extracted.summary) {
          documentSummaries.push(extracted.summary);
        }
      } catch (itemErr) {
        console.warn('[CrmCopilot] Aviso ao extrair item individual multimodal:', itemErr?.message || itemErr);
      }
    }

    // Para retrocompatibilidade com chamadas legadas que liam `visionSummary` em PDF único sem `attachments`
    const legacySinglePdfOnly =
      !Array.isArray(attachments) &&
      visionSummaries.length === 0 &&
      videoSummaries.length === 0 &&
      documentSummaries.length > 0;

    return {
      transcript: transcripts.join('\n\n').trim(),
      visionSummary: legacySinglePdfOnly
        ? documentSummaries.join('\n\n').trim()
        : visionSummaries.join('\n\n').trim(),
      videoSummary: videoSummaries.join('\n\n').trim(),
      documentSummary: documentSummaries.join('\n\n').trim(),
      items: processedItems,
      primaryAudioItem
    };
  } catch (err) {
    console.warn('[CrmCopilot] Aviso ao extrair mídia multimodal da anotação:', err?.message || err);
    return {
      transcript: '',
      visionSummary: '',
      videoSummary: '',
      documentSummary: '',
      items: [],
      primaryAudioItem: null
    };
  }
}

/**
 * Detecta deterministicamente sinais de intenção do operador em "Conversar com IA" e "Anotação CRM":
 * - Comunicação ativa guiada e correção de rota com o cliente no WhatsApp ("explique que acabou...", "corrija...", "avise que encerramos as 22:45")
 * - Retomada de atendimento pausado ("continue o atendimento", "despause", "retome o atendimento")
 * - Restrição explícita de silêncio interno ("não envie mensagem", "apenas anote", ou pergunta interna pura "qual o endereço dele?")
 * - Ensino explícito de regra permanente na Base RAG ("anote na base", "grave no RAG", "aprenda essa regra")
 * - Lançamento de pedido a partir do histórico ("lance o pedido", "envie o pedido no GastroFood")
 */
export function analyzeOperatorIntentSignals(combinedInput = '', { mode = '', hasActiveConversation = false } = {}) {
  const rawInput = String(combinedInput || '').trim();
  const norm = rawInput
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();

  const isSteeringMode = String(mode || '').trim().toLowerCase() === 'conversation_steering';

  const hasExplicitRestraint =
    /\b(nao\s+(?:envi[ea](?:r)?|mand[ea](?:r)?|fal[ea](?:r)?\s+com\s+o\s+cliente|respond[aa](?:r)?|cham[ea](?:r)?\s+o\s+cliente|avis[ea](?:r)?)|apenas\s+(?:anot[ea](?:r)?|salv[ea](?:r)?|grav[ea](?:r)?|registr[ea](?:r)?)|so\s+(?:anot[ea](?:r)?|salv[ea](?:r)?(?:\s+no\s+rag)?|grav[ea](?:r)?|registr[ea](?:r)?)|nao\s+chame\s+o\s+cliente|sem\s+(?:enviar|mandar)\s+(?:mensagem|msg))\b/.test(
      norm
    );

  const isConditionalRule =
    /\b(?:sempre\s+que|toda\s+vez\s+que|toda\s+hora\s+que)\b/.test(norm) ||
    /\bquando\s+(?:(?:o|os|um|uns|algum|alguns)\s+clientes?|alguem)\b/.test(norm) ||
    /\bquando\s+(?:alguem\s+)?(?:perguntarem|pedirem|questionarem|solicitarem|falarem|quiserem|reclamarem|mandarem|enviarem|disserem|chamarem|entrarem\s+em\s+contato)\b/.test(norm) ||
    /\b(?:se|caso)\s+(?:(?:o|os|um|uns|algum|alguns)\s+clientes?|alguem)\s+(?:perguntar(?:em)?|pergunte(?:m)?|pedir(?:em)?|peca(?:m)?|questionar(?:em)?|questione(?:m)?|solicitar(?:em)?|solicite(?:m)?|falar(?:em)?|fale(?:m)?|quiser(?:em)?|queira(?:m)?|reclamar(?:em)?|reclame(?:m)?|mandar(?:em)?|mande(?:m)?|enviar(?:em)?|envie(?:m)?|disser(?:em)?|diga(?:m)?|tiver(?:em)?|tenha(?:m)?)\b/.test(norm) ||
    /\b(?:se|caso)\s+(?:perguntarem|perguntem|pedirem|pecam|questionarem|questionem|solicitarem|solicitem|falarem|falem|quiserem|queiram|reclamarem|reclamem)\b/.test(norm) ||
    /\b(?:quando|se|caso)\s+(?:aparec(?:er|a|erem|am)|ocorr(?:er|a|erem|am)|acontec(?:er|a|erem|am)|houver|der(?:\s+(?:esse|este|algum|o|a))?\s+(?:erro|problema|falha|aviso|mensagem)|surgir(?:em)?|apresentar(?:em)?|exibir(?:em)?|mostrar(?:em)?)\b/.test(norm);

  const hasExplicitCustomerOutreachVerbAnywhere =
    /\b(expliqu[ea](?:r)?|corrij[aa](?:r)?|retifiqu[ea](?:r)?|esclarec[aa](?:r)?|orient[ea](?:r)?|peca\s+desculp\w*|peca\s+(?:para\s+(?:(?:o|a|est[ea]|ess[ea])\s+cliente|el[ea])|pra\s+(?:(?:o|a|est[ea]|ess[ea])\s+cliente|el[ea])|ao\s+cliente|a\s+cliente)|desculp[ea](?:r|-se)?|oferec[aa](?:r)?|sugir[aa](?:r)?|avis[ea](?:r)?\s+(?:(?:a\s+|ao\s+|para\s+|pra\s+|pro\s+|o\s+)?(?:est[ea]\s+|ess[ea]\s+)?cliente|a\s+el[ea]|para\s+el[ea]|pra\s+el[ea]|agora\b|que\b)|dig[aa](?:r)?\s+(?:(?:ao\s+|para\s+o\s+|pro\s+)?(?:est[ea]\s+|ess[ea]\s+)?cliente|para\s+el[ea]|pra\s+el[ea]|agora\b|que\b)|fal[ea](?:r)?\s+(?:(?:ao\s+|com\s+o\s+)?(?:est[ea]\s+|ess[ea]\s+)?cliente|com\s+el[ea]|para\s+el[ea]|que\b)|inform[ea](?:r)?\s+(?:(?:ao\s+|o\s+)?(?:est[ea]\s+|ess[ea]\s+)?cliente|a\s+el[ea]|que\b)|respond[aa](?:r)?\s+(?:(?:ao\s+|o\s+)?(?:est[ea]\s+|ess[ea]\s+)?cliente|que\b)|atend[aa](?:r)?\s+(?:o\s+cliente|a\s+cliente|el[ea]))\b/.test(
      norm
    );

  const isMeDirectedInternalQuery =
    /\bme\s+(?:dig[aa]|fal[ea]|inform[ea]|avis[ea]|expliqu[ea]|mostr[ea]|resum[aa])\b/.test(norm) &&
    !/\b(?:ao\s+cliente|para\s+o\s+cliente|pro\s+cliente|para\s+el[ea]|pra\s+el[ea])\b/.test(norm);

  const isQuestionWordInternalQuery =
    !isConditionalRule &&
    /^(?:(?:chat|luna|copiloto|ia)[\s,:-]+)?(?:qual|quais|quem|quando|quanto|resum[aa]|mostr[ea])\b/.test(norm) &&
    !hasExplicitCustomerOutreachVerbAnywhere;

  const isAskingCopilotInternally = isMeDirectedInternalQuery || isQuestionWordInternalQuery;
  const hasExplicitNoCustomerSend = hasExplicitRestraint || isAskingCopilotInternally;

  // Dentro de uma regra condicional, só permite disparo na conversa atual se houver marcador explícito de turno/conversa atual
  const hasExplicitCurrentChatBridge =
    /\b(?:(?:expliqu[ea](?:r)?|corrij[aa](?:r)?|retifiqu[ea](?:r)?|esclarec[aa](?:r)?|orient[ea](?:r)?|avis[ea](?:r)?|inform[ea](?:r)?|fal[ea](?:r)?|dig[aa](?:r)?|respond[aa](?:r)?|pergunt[ea](?:r)?|continu[ea](?:r)?|retom[ea](?:r)?|mand[ea](?:r)?|envi[ea](?:r)?)\s+(?:agora\b|(?:a\s+|ao\s+|para\s+|pra\s+|pro\s+|o\s+)?(?:est[ea]|ess[ea])\s+cliente\b|(?:ao\s+|para\s+o\s+|pro\s+|o\s+)?cliente\s+atual\b|(?:para\s+|pra\s+)?el[ea]\s+agora\b)|agora\s+(?:expliqu[ea](?:r)?|corrij[aa](?:r)?|avis[ea](?:r)?|inform[ea](?:r)?|fal[ea](?:r)?|dig[aa](?:r)?|respond[aa](?:r)?|pergunt[ea](?:r)?|continu[ea](?:r)?|retom[ea](?:r)?)\b|(?:nest[ea]|ness[ea])\s+(?:conversa|chat|atendimento)\b)/.test(norm);

  const isBlockedByConditionalRuleOnly = isConditionalRule && !hasExplicitCurrentChatBridge;

  const rawOrderLaunch =
    /\b((?:lanc[ea]r?|cri[ea]r?|(?:envi[ea]r?|mand[ea]r?)|finaliz[ea]r?|registr[ea]r?)\s+(?:j[aa]\s+|agora\s+)?(?:(?:o|os|est[ea]|ess[ea]|aquel[ea])\s+)?pedidos?(?:\s+(?:no|para\s+o|pro)\s+(?:sistema|gastrofood|erp|pdv))?)\b/.test(norm);
  const hasOrderLaunch = rawOrderLaunch && !isBlockedByConditionalRuleOnly;

  const isPureResumeCommand =
    /^(?:(?:chat|luna|copiloto|ia)[\s,:-]+)?(?:por\s+favor[\s,]+|pfv[\s,]+|gentileza[\s,]+)?(?:continu[ea](?:r)?\s+(?:o\s+)?atendimento|retom[ea](?:r)?\s+(?:o\s+)?atendimento|despaus[ea](?:r)?(?:\s+a\s+ia|\s+o\s+atendimento)?|assum[ai](?:r)?\s+(?:a\s+conversa|o\s+atendimento)|volt[ea](?:r)?\s+a\s+atender|respond[aa](?:r)?\s+(?:o\s+cliente|ao\s+cliente|ele|ela|a\s+mensagem))[.!\s]*$/.test(
      norm
    );

  const startsWithOutreachVerb =
    !isPureResumeCommand &&
    /^(?:(?:oi\s+)?(?:chat|luna|copiloto|ia|robo)[\s,:-]+)?(?:por\s+favor[\s,]+|pfv[\s,]+|gentileza[\s,]+)?(?:expliqu[ea](?:r)?|corrij[aa](?:r)?|retifiqu[ea](?:r)?|esclarec[aa](?:r)?|orient[ea](?:r)?|inform[ea](?:r)?|fal[ea](?:r)?|dig[aa](?:r)?|respond[aa](?:r)?|atend[aa](?:r)?|peca\s+desculp\w*|desculp[ea](?:r|-se)?|oferec[aa](?:r)?|sugir[aa](?:r)?|avis[ea](?:r)?|pergunt[ea](?:r)?|lembr[ea](?:r)?|comuniqu[ea](?:r)?|peca\s+(?:para\s+(?:(?:o|a|est[ea]|ess[ea])\s+cliente|el[ea])|pra\s+(?:(?:o|a|est[ea]|ess[ea])\s+cliente|el[ea])|ao\s+cliente|a\s+cliente))\b/.test(
      norm
    );

  // Impede falso positivo onde "cliente/alguém perguntar sobre/se..." tem o cliente como sujeito do subjuntivo, não comando do operador
  const containsTargetedOutreachClause =
    !isPureResumeCommand &&
    (/(?:^|\b(?:e|ou|mas|entao|por\s+favor|pfv|chat|luna|copiloto|ia)\s+|[,;:]\s*)(?:expliqu[ea](?:r)?|corrij[aa](?:r)?|retifiqu[ea](?:r)?|esclarec[aa](?:r)?|orient[ea](?:r)?|peca\s+desculp\w*|peca\s+(?:para\s+(?:(?:o|a|est[ea]|ess[ea])\s+cliente|el[ea])|pra\s+(?:(?:o|a|est[ea]|ess[ea])\s+cliente|el[ea])|ao\s+cliente|a\s+cliente)|desculp[ea](?:r|-se)?|oferec[aa](?:r)?|sugir[aa](?:r)?|atend[aa](?:r)?)\b/.test(
      norm
    ) ||
      /(?:^|\b(?:e|ou|mas|entao|por\s+favor|pfv|chat|luna|copiloto|ia)\s+|[,;:]\s*)(?:avis[ea](?:r)?|inform[ea](?:r)?|fal[ea](?:r)?|dig[aa](?:r)?|respond[aa](?:r)?|pergunt[ea]|lembr[ea](?:r)?|comuniqu[ea](?:r)?)\s+(?:a\s+el[ea]|ao\s+cliente|para\s+el[ea]|pra\s+el[ea]|para\s+o\s+cliente|pro\s+cliente|o\s+cliente|a\s+cliente|(?:(?:a|ao|para|pra|pro|o)\s+)?(?:est[ea]|ess[ea])\s+cliente|cliente\s+atual|agora\b|ele\b|ela\b|que\b|se\b|sobre\b)/.test(
        norm
      ) ||
      /\b(?:mand[ea](?:r)?|envi[ea](?:r)?)\s+(?:uma?\s+)?(?:mensagem|msg|recado|aviso|whats(?:app)?)\b/.test(norm) ||
      /\b(?:mand[ea](?:r)?|envi[ea](?:r)?)\s+(?:para\s+el[ea]|pra\s+el[ea]|ao\s+cliente|para\s+o\s+cliente|pro\s+cliente|(?:para\s+|pra\s+|a\s+)?(?:est[ea]|ess[ea])\s+cliente)\s+(?:avisando|dizendo|informando|perguntando|falando|explicando|que\b)/.test(
        norm
      ));

  const rawDirectOutreach =
    (startsWithOutreachVerb || containsTargetedOutreachClause) && !hasExplicitNoCustomerSend;

  const hasDirectVerbOutreach = rawDirectOutreach && !isBlockedByConditionalRuleOnly;

  const rawResume =
    /\b(continu[ea](?:r)?\s+(?:o\s+)?atendimento|retom[ea](?:r)?\s+(?:o\s+)?atendimento|despaus[ea](?:r)?|assum[ai](?:r)?\s+(?:a\s+conversa|o\s+atendimento)|respond[aa](?:r)?\s+(?:o\s+cliente|ao\s+cliente|ele\b|ela\b|a\s+mensagem)|volt[ea](?:r)?\s+a\s+atender)\b/.test(
      norm
    );
  const hasResume = rawResume && !isBlockedByConditionalRuleOnly && !hasExplicitNoCustomerSend;

  const hasExplicitRagKeyword =
    /\b(rag|base\s+de\s+conhecimento|(?:salve|grave|anote|adicione|registre|inclua|insira|cadastre|atualize)\s+(?:isso\s+|essa\s+regra\s+)?na\s+base|atualize\s+(?:a\s+|sua\s+)?base|aprenda|memorize|nova\s+regra|regra\s+da\s+casa|regras?\s+operaciona(?:l|is)|treine)\b/.test(
      norm
    ) ||
    (/\b(regra|regras)\b/.test(norm) && !hasDirectVerbOutreach && !hasOrderLaunch);

  const prohibitedItems = extractOperatorProhibitedItems(rawInput);

  // Correção de rota factual no atendimento em andamento (ex: "Chat não tem arroz com brócolis nem purê", "O cliente pediu 2 refeições", "Nosso prazo hoje é 40 min")
  const hasFactualChatCorrection =
    !hasExplicitNoCustomerSend &&
    !isBlockedByConditionalRuleOnly &&
    !hasExplicitRagKeyword &&
    !hasOrderLaunch &&
    !isPureResumeCommand &&
    (prohibitedItems.length > 0 ||
      /\b(nao\s+tem(?:os)?\b|acab(?:ou|aram)(?!\s+de\b)|esgot(?:ou|aram)\b|estamos\s+sem\b|em\s+falta\b|(?:esta|estao)\s+pausad[oa]s?\b|voce\s+(?:errou|se\s+enganou|confundiu|falou\s+errado|ofereceu\s+errado)|(?:o\s+cliente|a\s+cliente|el[ea])\s+(?:pediu|escolheu|quer|disse|falou)\b|na\s+verdade\b|nosso\s+prazo\s+(?:hoje|agora)\b)\b/.test(
        norm
      ));

  const hasImplicitPermanentPolicyOnly =
    !hasDirectVerbOutreach &&
    !hasFactualChatCorrection &&
    !hasOrderLaunch &&
    !isSteeringMode &&
    /\b(a\s+partir\s+de\s+hoje|nao\s+trabalhamos\s+mais|de\s+segunda\s+a\s+(?:sexta|sabado|domingo))\b/.test(norm);

  const hasExplicitRagTeach =
    hasExplicitRagKeyword ||
    (isConditionalRule && !isAskingCopilotInternally) ||
    hasImplicitPermanentPolicyOnly;

  const hasCourseCorrection = Boolean(
    !hasExplicitNoCustomerSend &&
      !isBlockedByConditionalRuleOnly &&
      (hasFactualChatCorrection ||
        /\b(expliqu[ea](?:r)?|corrij[aa](?:r)?|retifiqu[ea](?:r)?|esclarec[aa](?:r)?|orient[ea](?:r)?|peca\s+desculp\w*|desculp[ea](?:r|-se)?|oferec[aa](?:r)?|sugir[aa](?:r)?)\b/.test(
          norm
        ))
  );

  // Novo padrão para `Conversar com IA` (`mode === 'conversation_steering'`) ou correções de rota em conversa ativa:
  // salvo restrição explícita de silêncio (`hasExplicitNoCustomerSend`), treino puro de RAG, retomada pura ou lançamento exclusivo de pedido,
  // executa imediatamente a correção de rota com o cliente no WhatsApp (`NOTIFY_CUSTOMER` + `RESUME_PAUSED_CONVERSATION`).
  const shouldDefaultSteeringOutreach =
    !hasExplicitNoCustomerSend &&
    !isBlockedByConditionalRuleOnly &&
    !isPureResumeCommand &&
    !hasExplicitRagTeach &&
    !hasOrderLaunch &&
    Boolean(
      isSteeringMode ||
        hasFactualChatCorrection ||
        (hasActiveConversation && hasCourseCorrection)
    );

  const hasCustomerOutreach = Boolean(
    !hasExplicitNoCustomerSend && (hasDirectVerbOutreach || shouldDefaultSteeringOutreach)
  );

  return {
    norm,
    isSteeringMode,
    hasExplicitRagTeach,
    isConditionalRule,
    hasExplicitCurrentChatBridge,
    hasOrderLaunch,
    hasCustomerOutreach,
    hasCourseCorrection,
    hasExplicitNoCustomerSend,
    hasResume,
    isPureResumeCommand,
    isAskingCopilotInternally,
    prohibitedItems
  };
}

export function buildFallbackPlanFromHeuristics(
  combinedInput = '',
  { mode = '', hasActiveConversation = false } = {}
) {
  const cleanInput = String(combinedInput || '').trim();
  const signals = analyzeOperatorIntentSignals(cleanInput, { mode, hasActiveConversation });

  const actions = [];
  if (signals.hasExplicitRagTeach) actions.push('LEARN_RAG_RULE');
  if (signals.hasOrderLaunch) actions.push('LAUNCH_ORDER_FROM_HISTORY');
  if (signals.hasCustomerOutreach) {
    actions.push('NOTIFY_CUSTOMER');
    actions.push('RESUME_PAUSED_CONVERSATION');
  } else if (signals.hasResume) {
    actions.push('RESUME_PAUSED_CONVERSATION');
  }
  if (actions.length === 0) actions.push('ANSWER_OR_ADVISE_OPERATOR');

  return {
    actions,
    ragRules: signals.hasExplicitRagTeach
      ? [{ title: 'Regra Operacional Informada pela Equipe', ruleMarkdown: cleanInput }]
      : [],
    orderDirective: signals.hasOrderLaunch ? cleanInput : '',
    operatorDirective: signals.hasCustomerOutreach ? cleanInput : '',
    resumeGuidance: (signals.hasCustomerOutreach || signals.hasResume) ? cleanInput : '',
    customerOutreachDraft: '',
    operatorReply: signals.hasCustomerOutreach
      ? (signals.isSteeringMode || signals.hasCourseCorrection
          ? '✅ Orientação acatada! Rota corrigida no atendimento e mensagem enviada agora no WhatsApp do cliente.'
          : 'Perfeito! Enviei o aviso de forma cordial e natural diretamente ao cliente no WhatsApp.')
      : signals.hasResume
      ? 'Atendimento retomado com o cliente no WhatsApp.'
      : signals.hasExplicitRagTeach
      ? 'Regra operacional registrada com sucesso na Base RAG exclusiva do estabelecimento.'
      : signals.hasExplicitNoCustomerSend && !signals.isAskingCopilotInternally
      ? '✅ Orientação registrada internamente nesta conversa (nenhuma mensagem foi enviada agora ao cliente, conforme solicitado).'
      : 'Solicitação processada pelo Copiloto CRM.'
  };
}

/**
 * Aplica guardrails determinísticos pós-planejamento para garantir que:
 * 1) Instruções de correção de rota / `Conversar com IA` SEMPRE disparem envio imediato ao cliente (salvo `hasExplicitNoCustomerSend` ou `hasOrderLaunch` isolado).
 * 2) Ensino puro de regra ("Anote na base que refeições encerram às 22h") ou restrição explícita ("não envie mensagem") NUNCA enviem mensagem ao WhatsApp do cliente.
 */
export function normalizeCopilotPlan(
  plan,
  combinedOperatorInput = '',
  { isCustomPlanner = false, mode = '', hasActiveConversation = false } = {}
) {
  const safePlan = plan && typeof plan === 'object' ? { ...plan } : {};
  const rawActions = Array.isArray(safePlan.actions)
    ? safePlan.actions.filter((a) => typeof a === 'string' && a.trim())
    : [];

  if (isCustomPlanner) {
    return {
      ...safePlan,
      actions: rawActions.length > 0 ? rawActions : ['ANSWER_OR_ADVISE_OPERATOR']
    };
  }

  const cleanInput = String(combinedOperatorInput || '').trim();
  const signals = analyzeOperatorIntentSignals(cleanInput, { mode, hasActiveConversation });
  const actionSet = new Set(rawActions);

  if (signals.hasExplicitNoCustomerSend) {
    actionSet.delete('NOTIFY_CUSTOMER');
    actionSet.delete('RESUME_PAUSED_CONVERSATION');
    safePlan.customerOutreachDraft = '';
  } else if (signals.hasCustomerOutreach) {
    actionSet.add('NOTIFY_CUSTOMER');
    actionSet.add('RESUME_PAUSED_CONVERSATION');
    actionSet.delete('ANSWER_OR_ADVISE_OPERATOR');
    if (!signals.hasExplicitRagTeach) {
      actionSet.delete('LEARN_RAG_RULE');
    }
    if (!String(safePlan.operatorDirective || '').trim()) {
      safePlan.operatorDirective = String(safePlan.resumeGuidance || cleanInput).trim();
    }
    if (!String(safePlan.resumeGuidance || '').trim()) {
      safePlan.resumeGuidance = safePlan.operatorDirective;
    }
  } else if (signals.hasResume) {
    actionSet.add('RESUME_PAUSED_CONVERSATION');
    actionSet.delete('ANSWER_OR_ADVISE_OPERATOR');
    if (signals.isPureResumeCommand) {
      actionSet.delete('NOTIFY_CUSTOMER');
    }
    if (!String(safePlan.resumeGuidance || '').trim()) {
      safePlan.resumeGuidance = cleanInput;
    }
  }

  if (signals.hasExplicitRagTeach) {
    actionSet.add('LEARN_RAG_RULE');
    actionSet.delete('ANSWER_OR_ADVISE_OPERATOR');
    if (!signals.hasCustomerOutreach && !signals.hasResume) {
      actionSet.delete('NOTIFY_CUSTOMER');
      actionSet.delete('RESUME_PAUSED_CONVERSATION');
    }
  }

  if (signals.hasOrderLaunch) {
    actionSet.add('LAUNCH_ORDER_FROM_HISTORY');
    actionSet.delete('ANSWER_OR_ADVISE_OPERATOR');
    if (!signals.hasExplicitRagTeach) {
      actionSet.delete('LEARN_RAG_RULE');
    }
    if (!signals.hasCustomerOutreach) {
      actionSet.delete('NOTIFY_CUSTOMER');
      safePlan.customerOutreachDraft = '';
      if (!signals.hasResume) {
        actionSet.delete('RESUME_PAUSED_CONVERSATION');
      }
    }
    if (!String(safePlan.orderDirective || '').trim()) {
      safePlan.orderDirective = cleanInput;
    }
  }

  if (actionSet.has('NOTIFY_CUSTOMER') && !actionSet.has('RESUME_PAUSED_CONVERSATION')) {
    actionSet.add('RESUME_PAUSED_CONVERSATION');
  }

  const finalActions = Array.from(actionSet);
  return {
    ...safePlan,
    actions: finalActions.length > 0 ? finalActions : ['ANSWER_OR_ADVISE_OPERATOR']
  };
}

function resolveClientFirstName(contact = {}) {
  const rawName = String(contact?.name || '').trim();
  if (!rawName) return '';
  const firstToken = rawName.split(/\s+/)[0].replace(/[^\p{L}\p{N}-]/gu, '').trim();
  if (!firstToken) return '';
  const lower = firstToken.toLowerCase();
  if (['cliente', 'contato', 'whatsapp', 'usuario', 'usuário', 'desconhecido'].includes(lower)) {
    return '';
  }
  if (/^\d+$/.test(firstToken)) return '';
  return firstToken;
}

function convertThirdPersonClauseToSecondPerson(clause = '') {
  return String(clause || '')
    .replace(/\b(?:se\s+)?el[ea]\s+vai\b/gi, (m) => (/^se\b/i.test(m) ? 'se você vai' : 'você vai'))
    .replace(/\bel[ea]\s+quer\b/gi, 'você quer')
    .replace(/\bel[ea]\s+gostaria\b/gi, 'você gostaria')
    .replace(/\bel[ea]\s+prefere\b/gi, 'você prefere')
    .replace(/\bel[ea]\s+precisa\b/gi, 'você precisa')
    .replace(/\bel[ea]\s+conseguiu\b/gi, 'você conseguiu')
    .replace(/\bel[ea]\s+deseja\b/gi, 'você deseja')
    .replace(/\bel[ea]\s+pode\b/gi, 'você pode')
    .replace(/\bpara\s+el[ea]\b/gi, 'para você')
    .replace(/\bpra\s+el[ea]\b/gi, 'pra você')
    .replace(/\bdel[ea]\b/gi, 'seu');
}

/**
 * Higieniza qualquer rascunho de mensagem ao cliente para garantir 0% de vazamento de jargão interno do CRM.
 */
export function sanitizeCustomerOutreachReply(rawReply = '') {
  let text = stripAiTopicCompletedTag(String(rawReply || '')).cleanText.trim();
  if (!text) return '';

  text = text
    .replace(/^["'“”]+|["'“”]+$/g, '')
    .replace(/\[(?:ANOTA[ÇC][ÃA]O\s*CRM|COPILOTO[^\]]*|DIRETRIZ[^\]]*|CONVERSAR\s+COM\s+IA[^\]]*)\]\s*:?\s*/gi, '')
    .replace(/\b(?:meu\s+chefe|o\s+operador|o\s+atendente|a\s+equipe\s+interna|o\s+supervisor|a\s+ger[êe]ncia)\s+(?:mandou|pediu\s+para|solicitou\s+para)\s+(?:eu\s+)?(?:te\s+)?(?:avisar|informar|dizer|falar|explicar)\s+que\s+/gi, '')
    .replace(/\bconforme\s+(?:instru[çc][ãa]o|orienta[çc][ãa]o|solicita[çc][ãa]o)\s+interna[,:\s]*/gi, '')
    .replace(/\b(?:l[aá]\s+)?no\s+(?:sistema\s+)?gastrofood\b/gi, 'aqui na cozinha')
    .trim();

  return stripAiTopicCompletedTag(text).cleanText.trim();
}

function formatPortugueseItemListBold(items = []) {
  const bolded = items.map((it) => `*${it}*`);
  if (bolded.length === 0) return '';
  if (bolded.length === 1) return bolded[0];
  if (bolded.length === 2) return `${bolded[0]} e ${bolded[1]}`;
  return `${bolded.slice(0, -1).join(', ')} e ${bolded[bolded.length - 1]}`;
}

/**
 * Trunca mensagens muito longas (> 2000 caracteres) respeitando limite de palavra,
 * eliminando o corte abrupto de 260 caracteres no meio de frases.
 */
export function truncateSentPreviewSafely(rawText = '', maxChars = 2000) {
  const clean = String(rawText || '').trim();
  if (!clean || clean.length <= maxChars) return clean;
  const slice = clean.slice(0, maxChars);
  const lastWs = slice.search(/\s+\S*$/);
  const safeBody = lastWs >= Math.floor(maxChars * 0.8) ? slice.slice(0, lastWs).trim() : slice.trim();
  return `${safeBody}…`;
}

/**
 * Formata a mensagem enviada ao WhatsApp em blockquote Markdown multi-parágrafo limpo (`> ` em cada linha),
 * evitando quebrar itálico/citação quando o texto enviado contém `\n\n`.
 */
export function formatSentMessageMarkdownBlockquote(rawText = '', maxChars = 2000) {
  const safeText = truncateSentPreviewSafely(rawText, maxChars);
  if (!safeText) return '';
  return safeText
    .split(/\r?\n/)
    .map((line) => (line.trim() ? `> ${line}` : '>'))
    .join('\n');
}

const DRAFT_STYLE_OPERATOR_REPLY_REGEX =
  /\b(?:pront[oa]s?\s+para\s+(?:o\s+)?envio|elaborei\s+uma?\s+(?:sugest[aã]o|mensagem|rascunho)|sugest[aã]o\s+de\s+(?:mensagem|resposta)|rascunho\s+(?:de\s+mensagem|pronto|para\s+envio)|voc[êe]\s+(?:j[aá]\s+)?pode\s+(?:enviar|copiar|encaminhar)|para\s+voc[êe]\s+(?:enviar|encaminhar))\b/i;

/**
 * Garante que `operatorReply` confirme a execução concluída quando `customerMessageSent === true`,
 * eliminando frases ambíguas de rascunho ("A mensagem já está pronta para envio" / "Elaborei uma sugestão").
 */
export function alignOperatorReplyWithExecution({
  operatorReply = '',
  customerMessageSent = false,
  isSteeringMode = false,
  hasCourseCorrection = false,
  isOrderAction = false
} = {}) {
  const trimmed = String(operatorReply || '').trim();
  if (!customerMessageSent) {
    return trimmed;
  }
  if (isOrderAction && (trimmed.startsWith('⚠️') || trimmed.startsWith('✅ Pedido'))) {
    return trimmed.replace(DRAFT_STYLE_OPERATOR_REPLY_REGEX, 'enviada agora ao WhatsApp do cliente');
  }
  if (!trimmed || DRAFT_STYLE_OPERATOR_REPLY_REGEX.test(trimmed)) {
    return isSteeringMode || hasCourseCorrection
      ? '✅ Orientação acatada! Rota corrigida no atendimento e mensagem enviada agora no WhatsApp do cliente.'
      : '✅ Orientação acatada! Mensagem enviada agora diretamente no WhatsApp do cliente.';
  }
  if (
    (isSteeringMode || hasCourseCorrection) &&
    /^solicita[cç][aã]o\s+processada/i.test(trimmed)
  ) {
    return '✅ Orientação acatada! Rota corrigida no atendimento e mensagem enviada agora no WhatsApp do cliente.';
  }
  return trimmed;
}

/**
 * Compositor determinístico natural em Português do Brasil para mensagens guiadas pelo operador ao cliente,
 * usado quando Gemini não está disponível ou como fallback resiliente (ex.: "avise que encerramos as 22:45"
 * ou correções de rota como "Chat não tem la no GastroFood nem o arros com brocolis nem o pure, explique que acabou agora pou").
 */
export function buildDeterministicOperatorOutreachMessage({
  contact = {},
  company = {},
  operatorDirective = '',
  hasRecentGreeting = false
} = {}) {
  const firstName = resolveClientFirstName(contact);
  const rawDirective = String(operatorDirective || '').trim();
  const greetingPrefix = firstName ? `Oi, ${firstName}!` : 'Oi!';

  if (!rawDirective) {
    return `${greetingPrefix} Estou por aqui para dar sequência ao seu atendimento 😊 Como posso te ajudar agora?`;
  }

  // Caso 0: Correção de indisponibilidade/esgotamento de itens ("Chat não tem arroz com brócolis nem purê, explique que acabou agora pouco...")
  const prohibitedItems = extractOperatorProhibitedItems(rawDirective);
  if (prohibitedItems.length > 0) {
    const itemsLabel = formatPortugueseItemListBold(prohibitedItems);
    const verbEnded = prohibitedItems.length > 1 ? 'acabaram' : 'acabou';
    const mentionsJustRanOutOrApology =
      /\b(acab(?:ou|aram)\s+agora|esgot(?:ou|aram)\s+agora|n[aã]o\s+sabia|desculp|expliqu[ea]|corrij[aa])\b/i.test(
        rawDirective
      );
    if (mentionsJustRanOutOrApology) {
      return `${greetingPrefix} Peço mil desculpas pelo engano agora há pouco! 🙏 Acabei de confirmar aqui na cozinha e infelizmente ${itemsLabel} ${verbEnded} de esgotar agora há pouco, por isso eu ainda não tinha visto a baixa. Qual outra opção disponível você prefere escolher no lugar para seguirmos com o seu pedido? 😊`;
    }
    return `${greetingPrefix} Passando rapidinho para te avisar que hoje infelizmente estamos sem ${itemsLabel} aqui na cozinha, tá bom? Qual outra opção você prefere escolher no lugar? 😊`;
  }

  // Strip prefixos como "Chat, ", "Luna, por favor, "
  let cleaned = rawDirective
    .replace(/^(?:(?:oi\s+)?(?:chat|luna|copiloto|ia|rob[oô])[\s,:-]+)?(?:por\s+favor[\s,]+|pfv[\s,]+|gentileza[\s,]+)?/i, '')
    .trim();

  // Caso 1: Pergunta guiada ("pergunte a ele se...", "mande mensagem perguntando se...")
  const askMatch = cleaned.match(
    /^(?:(?:mand[ea](?:r)?|envi[ea](?:r)?)\s+(?:uma?\s+)?(?:mensagem|msg|recado)?\s*(?:para\s+el[ea]|pra\s+el[ea]|ao\s+cliente|para\s+o\s+cliente|pro\s+cliente)?\s*perguntando|pergunt[ea](?:r)?(?:\s+(?:a\s+el[ea]|ao\s+cliente|para\s+el[ea]|pra\s+el[ea]|para\s+o\s+cliente|pro\s+cliente|o\s+cliente))?)\s+(?:se\s+)?(.+)$/i
  );
  if (askMatch && askMatch[1]) {
    let questionClause = convertThirdPersonClauseToSecondPerson(askMatch[1].trim())
      .replace(/[.!?\s]+$/g, '')
      .trim();
    if (/^(?:se\s+)/i.test(questionClause)) {
      questionClause = questionClause.replace(/^se\s+/i, '');
    }
    if (!/^(?:voc[êe]|qual|quais|como|quando|onde|quanto|prefere|gostaria|vai|quer|pode|deseja|conseguiu)\b/i.test(questionClause)) {
      questionClause = `você ${questionClause}`;
    }
    return `${greetingPrefix} Passando rapidinho para saber: ${questionClause}? Se precisar de qualquer ajuda, é só me chamar! 😊`;
  }

  // Caso 2: Aviso / Informação / Correção ("explique que...", "corrija dizendo que...", "avise que encerramos as 22:45", "diga que...")
  const tellMatch = cleaned.match(
    /^(?:(?:continu[ea](?:r)?\s+(?:o\s+)?atendimento\s+e\s+)?(?:(?:mand[ea](?:r)?|envi[ea](?:r)?)\s+(?:uma?\s+)?(?:mensagem|msg|recado|aviso)?\s*(?:para\s+el[ea]|pra\s+el[ea]|ao\s+cliente|para\s+o\s+cliente|pro\s+cliente)?\s*(?:avisando|informando|dizendo|falando|explicando)|(?:expliqu[ea](?:r)?|corrij[aa](?:r)?(?:\s+dizendo)?|retifiqu[ea](?:r)?|esclare[cç][aa](?:r)?|avis[ea](?:r)?|inform[ea](?:r)?|fal[ea](?:r)?|dig[aa](?:r)?|respond[aa](?:r)?|lembr[ea](?:r)?|comuniqu[ea](?:r)?|ofere[cç][aa](?:r)?|sugir[aa](?:r)?)(?:\s+(?:a\s+el[ea]|ao\s+cliente|para\s+el[ea]|pra\s+el[ea]|para\s+o\s+cliente|pro\s+cliente|o\s+cliente|a\s+cliente|ele|ela))?))\s*(?:que\s+)?(.+)$/i
  );

  let coreStatement = (tellMatch && tellMatch[1] ? tellMatch[1] : cleaned)
    .replace(
      /[,;.]\s*(?:e\s+)?(?:por\s+favor\s+)?(?:corrij[aa](?:r)?|retifiqu[ea](?:r)?|atualiz[ea](?:r)?|ajust[ea](?:r)?|arrum[ea](?:r)?|avis[ea](?:r)?|expliqu[ea](?:r)?|dig[aa](?:r)?|fal[ea](?:r)?|inform[ea](?:r)?)\s+(?:(?:o|no)\s+resumo|(?:o|no)\s+pedido|(?:o|no)\s+atendimento|(?:a|na)\s+conversa|para\s+el[ea]|pra\s+el[ea]|a\s+el[ea]|com\s+el[ea]|com\s+(?:a|o)\s+[^\s,;.!?]+|ao\s+cliente|(?:a|para\s+a)\s+cliente)\b.*$/i,
      ''
    )
    .replace(/\b(?:l[aá]\s+)?no\s+(?:sistema\s+)?gastrofood\b/gi, 'aqui na cozinha')
    .replace(/[.!\s]+$/g, '')
    .trim();

  coreStatement = convertThirdPersonClauseToSecondPerson(coreStatement)
    // Normaliza "as 22:45" / "às 22:45" / "as 22h45" para "às *22:45*" mantendo legibilidade e destaque no WhatsApp
    .replace(/\b[aà]s\s+(\d{1,2}(?::\d{2}|h\d{0,2}))\b/gi, 'às *$1*');

  const normCore = coreStatement
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();

  const isClosingNotice = /\b(encerr\w*|fech\w*|ultimos?\s+pedidos?|cozinha)\b/.test(normCore);
  if (isClosingNotice) {
    const startsWithEncerramos = /^encerramos\b/i.test(coreStatement);
    const naturalClosingClause = startsWithEncerramos
      ? `hoje ${coreStatement.charAt(0).toLowerCase()}${coreStatement.slice(1)}`
      : coreStatement;
    return `${greetingPrefix} Passando rapidinho só para te avisar que ${naturalClosingClause}, tá bom? Se quiser fazer seu pedido por aqui ou precisar de ajuda para escolher no cardápio, é só me chamar! 😊🍔`;
  }

  const lowerFirstCore = coreStatement
    ? `${coreStatement.charAt(0).toLowerCase()}${coreStatement.slice(1)}`
    : coreStatement;

  return `${greetingPrefix} Passando rapidinho para te avisar que ${lowerFirstCore}, tudo bem? Qualquer dúvida ou se precisar de ajuda por aqui, é só me chamar! 😊`;
}

/**
 * Gera mensagem natural e acolhedora para o cliente no WhatsApp seguindo a diretriz do operador
 * (mesmo quando a última mensagem do chat já foi enviada pelo próprio bot/loja, como no caso do Ettore).
 */
async function composeOperatorGuidedCustomerMessage({
  genAI = null,
  company = {},
  contact = {},
  routedBot = {},
  recentMessages = [],
  operatorDirective = '',
  customerOutreachDraft = '',
  isLatestFromStore = false
} = {}) {
  const sanitizedDraft = sanitizeCustomerOutreachReply(customerOutreachDraft);
  if (sanitizedDraft.length >= 12) {
    return sanitizedDraft;
  }

  const hasRecentGreeting = (Array.isArray(recentMessages) ? recentMessages : []).some(
    (m) =>
      (m?.sender_type === 'bot' || m?.sender_type === 'human' || m?.direction === 'outbound') &&
      /\b(bom dia|boa tarde|boa noite|seja bem[- ]vind|ol[áa])\b/i.test(String(m?.text_content || ''))
  );

  if (!genAI) {
    return buildDeterministicOperatorOutreachMessage({
      contact,
      company,
      operatorDirective,
      hasRecentGreeting
    });
  }

  try {
    const firstName = resolveClientFirstName(contact);
    const companyName = company?.name || company?.settings?.nome_ia || 'Restaurante';
    const formattedChat = (Array.isArray(recentMessages) ? recentMessages : [])
      .slice(-10)
      .map((m) => formatRecentMessageForCopilotContext(m, { maxTextChars: 320, maxVisionChars: 750 }))
      .join('\n');

    const prompt = `Você é a **Luna**, assistente virtual oficial de atendimento via WhatsApp do estabelecimento "${companyName}"${routedBot?.name ? ` (${routedBot.name})` : ''}.
Escreva AGORA a mensagem que será enviada DIRETAMENTE ao WhatsApp do cliente${firstName ? ` (primeiro nome: "${firstName}")` : ''}, cumprindo com total naturalidade, empatia e simpatia a orientação/correção de rota da equipe de operação abaixo.

REGRAS INVIOLÁVEIS:
1. Retorne APENAS o texto final da mensagem de WhatsApp para o cliente, sem aspas externas e sem explicações extras.
2. PROIBIÇÃO ABSOLUTA DE VAZAR BASTIDORES OU NOMES DE SISTEMA: JAMAIS diga "meu chefe mandou avisar", "o operador pediu para informar", "recebi uma anotação interna", nem mencione "GastroFood", "ERP", "PDV" ou "CRM". Fale naturalmente em 1ª pessoa pela loja/cozinha (ex.: se um item ou acompanhamento acabou agora há pouco, peça desculpas com simpatia dizendo que acabou de confirmar com a cozinha que o item esgotou agora há pouco e pergunte qual outra opção disponível o cliente prefere no lugar!).
3. Use APENAS o PRIMEIRO NOME do cliente (${firstName || 'sem sobrenome'}), nunca use sobrenome.
4. ${isLatestFromStore || hasRecentGreeting ? 'A conversa JÁ está em andamento (a loja já cumprimentou o cliente agora há pouco): NÃO repita boas-vindas longas, NÃO reenvie o link do cardápio se já foi enviado acima e NÃO responda de novo perguntas já respondidas; vá direto à correção/recado de forma calorosa e dê continuidade imediata ao pedido/atendimento!' : 'Cumprimente brevemente com simpatia, transmita a informação com clareza e coloque-se à disposição.'}
5. Use formatação leve de WhatsApp (1 a 2 emojis amigáveis, itens/horários/valores importantes em *negrito*). NUNCA solicite CPF.

=== HISTÓRICO RECENTE DA CONVERSA NO WHATSAPP ===
${formattedChat || '(Conversa iniciando agora)'}

=== ORIENTAÇÃO SOBERANA DA OPERAÇÃO DO RESTAURANTE ===
${operatorDirective}`;

    const res = await generateContentWithModelFallback(genAI, prompt, {
      generationConfig: {
        temperature: 0.35
      }
    });
    const candidate = sanitizeCustomerOutreachReply(res?.response?.text?.() || '');
    if (candidate.length >= 8) {
      return candidate;
    }
  } catch (err) {
    console.warn('[CrmCopilot] Fallback determinístico acionado na composição da mensagem ao cliente:', err?.message || err);
  }

  return buildDeterministicOperatorOutreachMessage({
    contact,
    company,
    operatorDirective,
    hasRecentGreeting
  });
}

async function planCrmCopilotActionsWithGemini({
  genAI,
  companyName,
  contactName = '',
  combinedOperatorInput,
  recentMessages = [],
  recentNotes = [],
  groupScheduleSummary = '',
  mode = '',
  hasActiveConversation = false
}) {
  if (!genAI) {
    return buildFallbackPlanFromHeuristics(combinedOperatorInput, { mode, hasActiveConversation });
  }

  const isSteeringMode = String(mode || '').trim().toLowerCase() === 'conversation_steering';

  try {
    const model = genAI.getGenerativeModel({
      model: 'gemini-2.5-flash',
      generationConfig: {
        temperature: 0.1,
        responseMimeType: 'application/json'
      }
    });

    const formattedChat = (Array.isArray(recentMessages) ? recentMessages : [])
      .slice(-20)
      .map((m) => formatRecentMessageForCopilotContext(m, { maxTextChars: 420, maxVisionChars: 950 }))
      .join('\n');

    const formattedNotes = (Array.isArray(recentNotes) ? recentNotes : [])
      .slice(-6)
      .map((n) => `[${n.created_by_name || 'Nota'}]: ${String(n.content || '').slice(0, 300)}`)
      .join('\n');

    const firstName = resolveClientFirstName({ name: contactName });
    const channelContextLabel = isSteeringMode
      ? 'aba "Conversar com IA" (canal de orientação soberana e correção imediata de rota para este atendimento)'
      : 'aba "Anotação CRM / Copiloto IA" (100% invisível ao cliente final)';

    const prompt = `Você é a **Luna Copiloto IA**, assistente executiva interna de operações do estabelecimento "${companyName || 'Restaurante'}", conversando em privado com um operador humano dentro da ${channelContextLabel}.

Analise a orientação/instrução do operador (que pode vir de texto, transcrição de áudio ou análise de imagem) e retorne ESTRITAMENTE um JSON válido com o seguinte formato:
{
  "actions": ["LEARN_RAG_RULE" | "LAUNCH_ORDER_FROM_HISTORY" | "NOTIFY_CUSTOMER" | "RESUME_PAUSED_CONVERSATION" | "ANSWER_OR_ADVISE_OPERATOR"],
  "ragRules": [
    {
      "title": "Título técnico/operacional curto, claro e 100% ANÔNIMO (PROIBIDO conter nome de cliente, loja específica ou telefone)",
      "ruleMarkdown": "Texto completo, autoexplicativo, objetivo e permanente da regra operacional/técnica para ser indexado na Base RAG. Se o histórico recente tiver [Visão IA / Imagem enviada pelo Cliente] com print/erro de tela (ex.: 'OPS! ALGO DEU ERRADO — Pagamento não realizado - (TEF) QUEDA DE CONEXÃO'), INCLUA OBRIGATORIAMENTE o nome exato do erro e os sintomas visuais da tela junto ao procedimento oficial! ANONIMIZAÇÃO ESTRITA: JAMAIS cite nome de cliente, nome da loja do cliente, telefone ou casos de outros clientes ('outro cliente teve isso', 'já abrimos chamado para fulano'); use sempre termos neutros ('o cliente', 'a loja') e descreva o procedimento padrão a ser executado para a loja em atendimento (ex.: informar que abrirá chamado técnico junto à PayGo e avisará assim que houver retorno)."
    }
  ],
  "orderDirective": "Se o operador pediu para lançar/finalizar o pedido do histórico desta conversa no sistema/GastroFood, descreva exatamente os itens, quantidades, ponto/acompanhamentos, modalidade (entrega/retirada), endereço e forma de pagamento extraídos do histórico + eventuais ajustes pedidos pelo operador.",
  "operatorDirective": "Se o operador deu uma correção de rota para este atendimento ou pediu para EXPLICAR, CORRIGIR, AVISAR, INFORMAR, DIZER, OFERECER ou ENVIAR MENSAGEM ao cliente atual no WhatsApp (ex: 'Chat não tem arroz com brócolis nem purê, explique que acabou agora pouco', 'avise que encerramos as 22:45'), descreva a diretriz completa.",
  "customerOutreachDraft": "Se incluiu NOTIFY_CUSTOMER, escreva aqui o texto completo, caloroso e natural que o sistema ENVIARÁ AUTOMATICAMENTE AGORA ao WhatsApp do cliente${firstName ? ` (chamando-o apenas pelo primeiro nome "${firstName}")` : ''}, SEM citar CRM, GastroFood, operador ou instrução interna.",
  "resumeGuidance": "Se o operador pediu para despausar/continuar/retomar o atendimento com o cliente no WhatsApp, descreva a orientação exata do que a IA deve dizer ao cliente agora.",
  "operatorReply": "Sua confirmação executiva em Português do Brasil para o operador. ATENÇÃO CRÍTICA: Quando incluir NOTIFY_CUSTOMER ou RESUME_PAUSED_CONVERSATION, o sistema ENVIA A MENSAGEM AUTOMATICAMENTE AGORA no WhatsApp do cliente! Portanto confirme a ação JÁ EXECUTADA (ex: '✅ Orientação acatada! Rota corrigida no atendimento e mensagem enviada agora no WhatsApp do cliente.') — JAMAIS diga 'a mensagem está pronta para envio', 'elaborei uma sugestão' ou 'você pode enviar'!"
}

REGRAS DE DECISÃO:
1. CORREÇÃO DE ROTA IMEDIATA ("Conversar com IA"): Sempre que o operador corrigir uma informação deste atendimento (ex: "Chat não tem arroz com brócolis nem purê, explique que acabou agora pouco", "acabou a banana frita", "ela pediu 2 refeições, corrija", "ofereça outro acompanhamento", "diga que nosso prazo hoje é 40 min", "avise que encerramos as 22:45"), inclua ["NOTIFY_CUSTOMER", "RESUME_PAUSED_CONVERSATION"] para atuar imediatamente no WhatsApp do cliente — A MENOS que o operador peça explicitamente para NÃO enviar mensagem ao cliente (ex: "não envie agora, apenas anote"). NÃO inclua "LEARN_RAG_RULE" para faltas temporárias de itens de hoje.
2. Inclua "LEARN_RAG_RULE" (e NUNCA "NOTIFY_CUSTOMER" nem "RESUME_PAUSED_CONVERSATION") sempre que o operador ensinar uma regra permanente ou condicional para atendimentos futuros — COM OU SEM prefixo "Anote na base" (ex: "Anote na base que refeições encerram às 22h", "quando o cliente perguntar sobre estacionamento, responda que temos convênio gratuito", "sempre que pedirem X, informe Y"). Regras condicionais ("quando o cliente...", "sempre que...", "se o cliente perguntar...") são 100% internas de treinamento RAG e JAMAIS devem enviar mensagem ao cliente atual!
3. Inclua "LAUNCH_ORDER_FROM_HISTORY" somente quando o operador pedir explicitamente para lançar/enviar/criar o pedido do cliente no sistema/GastroFood com base no histórico da conversa. NÃO inclua "NOTIFY_CUSTOMER" junto com "LAUNCH_ORDER_FROM_HISTORY" a menos que o operador também tenha pedido explicitamente para avisar/enviar mensagem ao cliente no WhatsApp, e JAMAIS invente número de pedido antes da execução da ferramenta.
4. Inclua "RESUME_PAUSED_CONVERSATION" quando o operador pedir para continuar, retomar, despausar ou responder o atendimento do cliente no WhatsApp.
5. Se o operador apenas fizer uma pergunta interna para você (ex: "me diga o resumo", "qual o endereço dele?") ou pedir explicitamente para não enviar mensagem ao cliente, use ["ANSWER_OR_ADVISE_OPERATOR"] e responda em "operatorReply".
6. Múltiplas ações podem ser combinadas quando o operador pedir duas coisas juntas (ex: "Salve na base que refeições vão até 22h e avise o cliente que temos lanches artesanais" -> ["LEARN_RAG_RULE", "NOTIFY_CUSTOMER", "RESUME_PAUSED_CONVERSATION"]).

${groupScheduleSummary ? `=== HORÁRIOS DE CATEGORIAS DETECTADOS NO GASTROFOOD ===\n${groupScheduleSummary}\n` : ''}
=== ÚLTIMAS ANOTAÇÕES CRM INTERNAS ===
${formattedNotes || '(Nenhuma anotação anterior)'}

=== HISTÓRICO RECENTE DO WHATSAPP COM O CLIENTE ===
${formattedChat || '(Sem mensagens recentes)'}

=== INSTRUÇÃO ATUAL DO OPERADOR (${isSteeringMode ? 'CONVERSAR COM IA' : 'COPILOTO CRM'}) ===
${combinedOperatorInput}`;

    const result = await generateContentWithModelFallback(genAI, prompt, {
      generationConfig: {
        temperature: 0.1,
        responseMimeType: 'application/json'
      }
    });
    const rawJson = String(result?.response?.text?.() || '').trim();
    const parsed = parseJsonFromGeminiResponse(rawJson);
    if (!parsed || !Array.isArray(parsed.actions) || parsed.actions.length === 0) {
      return buildFallbackPlanFromHeuristics(combinedOperatorInput, { mode, hasActiveConversation });
    }
    return parsed;
  } catch (err) {
    console.warn('[CrmCopilot] Fallback heurístico acionado no planejador:', err?.message || err);
    return buildFallbackPlanFromHeuristics(combinedOperatorInput, { mode, hasActiveConversation });
  }
}

/**
 * Persiste regras ensinadas pelo operador diretamente na Base RAG exclusiva do `tenantId`
 * (e escopada ao `instanceId` quando ensinada em caixa isolada como `Suporte X-Point`),
 * aplicando sanitização determinística de privacidade entre clientes.
 */
async function defaultCommitTenantRagRule({
  supabase,
  tenantId,
  instanceId = null,
  isTechnicalSupport = false,
  contact = null,
  operatorName,
  rules = []
}) {
  const sanitizedRules = (Array.isArray(rules) ? rules : [])
    .filter((r) => r && String(r.ruleMarkdown || '').trim().length >= 10)
    .map((r) =>
      sanitizeLearnedRagRuleForPrivacy(
        {
          title: r.title || 'Regra Operacional da Casa',
          ruleMarkdown: r.ruleMarkdown || ''
        },
        {
          contact,
          isTechnicalSupport,
          appendCrossClientGuardrail: true
        }
      )
    );

  if (sanitizedRules.length === 0) {
    return { committed: false, reason: 'empty_rules' };
  }

  const safeInstanceId = isValidUuid(instanceId) ? instanceId.trim() : null;
  const nowBr = new Date().toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' });
  const blockMarkdown = sanitizedRules
    .map((r) => {
      const title = sanitizeRagText(r.title || 'Regra Operacional da Casa');
      const body = sanitizeRagText(r.ruleMarkdown || '');
      return `## ${title}\n- **Atualizado por**: ${operatorName || 'Operador'} em ${nowBr}\n- **Regra Oficial**: ${body}`;
    })
    .join('\n\n');

  let existingDocQuery = supabase
    .from('knowledge_documents')
    .select('id, name, instance_id')
    .eq('tenant_id', tenantId)
    .eq('name', COPILOT_DOC_TITLE);

  existingDocQuery = safeInstanceId
    ? existingDocQuery.eq('instance_id', safeInstanceId)
    : existingDocQuery.is('instance_id', null);

  const { data: existingDoc } = await existingDocQuery
    .order('created_at', { ascending: true })
    .limit(1)
    .maybeSingle();

  const transformer = await CopilotEmbeddingsPipeline.getInstance();
  const commitRes = await commitCuratedDocument({
    supabase,
    transformer,
    tenantId,
    instanceId: safeInstanceId,
    mode: existingDoc?.id ? 'merge' : 'create',
    targetDocumentId: existingDoc?.id || null,
    title: COPILOT_DOC_TITLE,
    type: 'text/markdown',
    category: isTechnicalSupport ? 'Suporte Técnico & Procedimentos' : 'Regras Operacionais da Casa',
    content: blockMarkdown,
    qualityScore: 98,
    source: 'crm_copilot_operator_training'
  });

  try {
    invalidateInboxBehaviorCache(tenantId);
  } catch {}

  return {
    committed: true,
    instanceId: safeInstanceId,
    documentId: commitRes?.document?.id || commitRes?.documentId || existingDoc?.id || null,
    chunksInserted: commitRes?.insertedChunks ?? commitRes?.chunksInserted ?? sanitizedRules.length,
    rulesCount: sanitizedRules.length,
    sanitizedRules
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
  orderDirective = '',
  genAI = undefined,
  deps = {}
}) {
  const worker = deps.automationWorker || AutomationWorker;
  const instanceId = conversation?.instance_id || contact?.instance_id || 'simulador';
  const rawJid = contact?.whatsapp_jid || (contact?.phone ? `${String(contact.phone).replace(/\D/g, '')}@s.whatsapp.net` : '');

  const [{ data: botsData }, { data: instData }] = await Promise.all([
    supabase.from('bots').select('*').eq('tenant_id', tenantId),
    instanceId && instanceId !== 'simulador'
      ? supabase.from('whatsapp_instances').select('settings').eq('id', instanceId).maybeSingle()
      : Promise.resolve({ data: null })
  ]);

  const routedBot = await resolveEligibleBotForConversation({
    automationWorker: worker,
    botsData: Array.isArray(botsData) ? botsData : [],
    instanceId,
    textForRouting: orderDirective || 'Confirmar e lançar pedido do cliente',
    tenantId,
    conversationId: conversation?.id || null,
    companySettings: company?.settings || {},
    preferOrderSpecialist: true,
    supabase,
    genAI
  });

  const botSettings = {
    ...(routedBot && typeof routedBot === 'object' ? routedBot : {}),
    is_simulation: true, // Garante execução mesmo se caixa estiver pausada e sem envio externo
    copilot_authorized: true
  };

  const instanceSettings =
    instData?.settings && typeof instData.settings === 'object' ? instData.settings : {};
  const baseInstructions =
    instanceSettings.bot_instructions || company?.settings?.bot_instructions || '';

  let capturedOrderCtx = null;
  const syntheticCommand =
    `[COMANDO INTERNO DO OPERADOR NO COPILOTO CRM — EXECUÇÃO SILENCIOSA DE PEDIDO]: ` +
    `Com base no histórico confirmado desta conversa e na diretriz do operador ("${orderDirective || 'Lançar o pedido confirmado no histórico'}"), ` +
    `valide o cadastro/taxa de entrega se necessário e chame IMEDIATAMENTE a ferramenta oficial de lançamento de pedido (Enviar_pedido_gastrofood / Criar_pedido_totem) para registrar o pedido agora. ` +
    `Se a API bloquear por categoria pausada ou erro de validação, reporte o motivo exato.`;

  const generateFn = deps.generateResponse || ((p) => worker.generateResponse(p));
  const aiSummary = await generateFn({
    tenantId,
    instanceId,
    conversationId: conversation?.id,
    contactId: contact?.id,
    jid: rawJid,
    textMessage: syntheticCommand,
    messageType: 'text',
    botId: botSettings.id || null,
    botSettings,
    sock: null,
    botDelay: 0,
    botInstructions: baseInstructions,
    supabaseClient: supabase,
    onSessionContext: (ctx) => {
      capturedOrderCtx = ctx;
    }
  });

  if (capturedOrderCtx?.lastCreatedOrderId || capturedOrderCtx?.lastCreatedOrderNumber) {
    const rawPagto = String(capturedOrderCtx.lastCreatedOrderPagto || '').trim();
    const isPendingUnpaidPix =
      /pix\s*online/i.test(rawPagto) ||
      Boolean(capturedOrderCtx.lastPixPublicUrl);

    return {
      ok: true,
      orderNumber: capturedOrderCtx.lastCreatedOrderNumber || '',
      orderId: capturedOrderCtx.lastCreatedOrderId || '',
      total: capturedOrderCtx.lastCreatedOrderTotal || null,
      payment: rawPagto,
      pixPublicUrl: capturedOrderCtx.lastPixPublicUrl || null,
      isPendingUnpaidPix,
      summary: String(aiSummary || '').trim()
    };
  }

  const toolHistory = Array.isArray(capturedOrderCtx?.toolExecutionHistory)
    ? capturedOrderCtx.toolExecutionHistory
    : [];
  const unavailableInfo = extractUnavailableItemsFromExecution({
    toolExecutionHistory: toolHistory,
    lastBlockedUnavailableItems: capturedOrderCtx?.lastBlockedUnavailableItems || [],
    aiText: String(aiSummary || '')
  });

  const failedOrderTool = [...toolHistory]
    .reverse()
    .find(
      (t) =>
        (t?.toolName === 'Enviar_pedido_gastrofood' || t?.toolName === 'Criar_pedido_totem') &&
        t?.result &&
        t.result.sucesso === false
    );

  let resolvedFailureReason = '';
  if (unavailableInfo.isItemUnavailableBlock && unavailableInfo.unavailableItems.length > 0) {
    resolvedFailureReason = `Item/complemento pausado ou indisponível no GastroFood: ${unavailableInfo.unavailableItems.join(', ')}.`;
  } else if (typeof failedOrderTool?.result?.orientacao === 'string' && failedOrderTool.result.orientacao.trim()) {
    resolvedFailureReason = failedOrderTool.result.orientacao.trim();
  } else {
    const trimmedSummary = String(aiSummary || '').trim();
    const looksOptimisticFalsePositive =
      trimmedSummary &&
      /\bpedido\s+(?:j[aá]\s+)?(?:foi\s+)?(?:lan[çc]ado|registrado|confirmado|enviado)\s+com\s+sucesso\b/i.test(
        trimmedSummary
      );
    resolvedFailureReason =
      !looksOptimisticFalsePositive && trimmedSummary
        ? trimmedSummary
        : 'O pedido não pôde ser finalizado na API (verifique se o item, categoria ou loja encontra-se pausado no ERP).';
  }

  return {
    ok: false,
    reason: resolvedFailureReason,
    blockedByUnavailableItem: unavailableInfo.isItemUnavailableBlock,
    unavailableItems: unavailableInfo.unavailableItems,
    toolHistory
  };
}

/**
 * Classifica o motivo de bloqueio de `LAUNCH_ORDER_FROM_HISTORY` para distinguir indisponibilidade
 * de item/complemento/categoria (ex.: `Banana Frita` pausada -> solicitar substituição ao cliente)
 * de falhas técnicas de rede/timeout/loja fechada.
 */
export function classifyCopilotOrderBlockOutcome(orderOutcome = null) {
  if (!orderOutcome || orderOutcome.ok === true) {
    return { isItemUnavailableBlock: false, unavailableItems: [] };
  }

  const extracted = extractUnavailableItemsFromExecution({
    toolExecutionHistory: orderOutcome.toolHistory || orderOutcome.toolExecutionHistory || [],
    lastBlockedUnavailableItems: orderOutcome.unavailableItems || [],
    aiText: String(orderOutcome.reason || '')
  });

  const explicitFlag = Boolean(orderOutcome.blockedByUnavailableItem);
  const isStoreClosedOnly =
    /\b(?:bloqueado_loja_fechada|loja\s+encontra-se\s+fechada|fora\s+do\s+hor[aá]rio\s+de\s+atendimento)\b/i.test(
      String(orderOutcome.reason || '')
    ) && extracted.unavailableItems.length === 0;

  return {
    isItemUnavailableBlock: (explicitFlag || extracted.isItemUnavailableBlock) && !isStoreClosedOnly,
    unavailableItems: extracted.unavailableItems
  };
}

/**
 * Despausa/mantém ativa a conversa, grava o marcador oficial de retomada e envia a resposta/aviso da Luna ao cliente no WhatsApp
 * — funcionando tanto para mensagens pendentes do cliente ("continue o atendimento") quanto para avisos proativos guiados pelo
 * operador quando a última mensagem do chat já foi da própria loja/IA (ex.: caso Ettore "avise que encerramos as 22:45").
 */
async function defaultResumePausedAttendance({
  supabase,
  tenantId,
  contact,
  conversation,
  company,
  operatorName,
  guidance = '',
  operatorDirective = '',
  customerOutreachDraft = '',
  isOperatorOutreach = false,
  genAI = null,
  deps = {}
}) {
  const worker = deps.automationWorker || AutomationWorker;
  const sManager = deps.sessionManager || sessionManager;
  const resolveJidFn = deps.resolveTargetJid || resolveTargetJid;

  const instanceId = conversation?.instance_id || contact?.instance_id || null;
  if (!conversation?.id || !instanceId) {
    return { ok: false, reason: 'Conversa ou instância WhatsApp não localizada para envio/retomada.' };
  }

  const rawTarget =
    contact?.whatsapp_jid ||
    (contact?.phone ? `${String(contact.phone).replace(/\D/g, '')}@s.whatsapp.net` : '');

  // 1. Limpa locks em RAM (incluindo variações por JID/LID, telefone e handoff pendente)
  worker.clearHumanPauseOverrideBulk?.({
    targets: [{
      conversationId: conversation.id,
      contactId: contact?.id || null,
      instanceId,
      jid: rawTarget || null,
      phone: contact?.phone || null
    }]
  });
  worker.clearHumanPauseOverride?.(conversation.id, rawTarget || contact?.phone || null, contact?.id || null, instanceId);

  // Carrega bots, config da instância e últimas mensagens antes de gravar o marcador de retomada (garantindo timestamp monotônico)
  const [botsRes, instRes, msgsRes] = await Promise.all([
    supabase.from('bots').select('*').eq('tenant_id', tenantId),
    supabase.from('whatsapp_instances').select('settings').eq('id', instanceId).maybeSingle(),
    supabase
      .from('messages')
      .select('id, text_content, sender_type, direction, timestamp, message_type, media_url, transcription, media_metadata, raw_payload')
      .eq('tenant_id', tenantId)
      .eq('conversation_id', conversation.id)
      .neq('sender_type', 'system')
      .order('timestamp', { ascending: false })
      .limit(10)
  ]);

  const recentNonSystemDesc = Array.isArray(msgsRes?.data) ? msgsRes.data : [];
  const latestExistingTs = recentNonSystemDesc.reduce((maxTs, m) => {
    const ts = m?.timestamp ? new Date(m.timestamp).getTime() : 0;
    return Number.isFinite(ts) && ts > maxTs ? ts : maxTs;
  }, 0);
  const resumeMarkerIso = new Date(Math.max(Date.now(), latestExistingTs + 1)).toISOString();

  await Promise.all([
    supabase
      .from('conversations')
      .update({
        ai_paused: false,
        ai_paused_manually: false,
        snoozed_until: null,
        status: 'bot',
        updated_at: resumeMarkerIso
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
      direction: 'outbound',
      timestamp: resumeMarkerIso,
      text_content: `▶️ IA Luna Retomada via Copiloto CRM por ${operatorName || 'Operador'}`,
      raw_payload: {
        ai_resumed: true,
        source: 'crm_copilot',
        operator_outreach: Boolean(isOperatorOutreach)
      }
    })
  ]);

  // 2. Obtém socket ativo da caixa para enviar a mensagem ao cliente
  let sock = await sManager.getSocketOrWake(tenantId, instanceId, true).catch(() => null);
  if (!sock && typeof sManager?.getSocketOrWake === 'function') {
    sock = await sManager.getSocketOrWake(tenantId, instanceId, false).catch(() => null);
  }
  if (!sock || !rawTarget) {
    return {
      ok: true,
      unpaused: true,
      isOperatorOutreach: Boolean(isOperatorOutreach),
      customerMessageSent: false,
      reason: 'IA despausada com sucesso (responderá automaticamente assim que o socket estiver online ou o cliente enviar nova mensagem).'
    };
  }

  const targetJid = await resolveJidFn(sock, rawTarget, tenantId);

  const latestNonSystemMsg = recentNonSystemDesc[0] || null;
  const isLatestFromStore = Boolean(
    latestNonSystemMsg && (
      latestNonSystemMsg.sender_type === 'bot' ||
      latestNonSystemMsg.sender_type === 'human' ||
      latestNonSystemMsg.sender_type === 'agent' ||
      latestNonSystemMsg.sender_type === 'automation' ||
      latestNonSystemMsg.direction === 'outbound' ||
      latestNonSystemMsg.direction === 'outgoing'
    )
  );

  const lastClientMsg = recentNonSystemDesc.find(
    (m) => m && (m.sender_type === 'client' || m.direction === 'inbound')
  ) || null;

  const effectiveDirective = String(operatorDirective || guidance || '').trim();
  const textForRouting = isOperatorOutreach
    ? (effectiveDirective || lastClientMsg?.text_content || 'Atendimento ao cliente')
    : (lastClientMsg?.text_content || effectiveDirective || 'Continuar atendimento');

  const routedBot = await resolveEligibleBotForConversation({
    automationWorker: worker,
    botsData: Array.isArray(botsRes?.data) ? botsRes.data : [],
    instanceId,
    textForRouting,
    tenantId,
    conversationId: conversation.id,
    companySettings: company?.settings || {},
    preferOrderSpecialist: false,
    supabase,
    genAI: 'genAI' in deps ? deps.genAI : (genAI || undefined)
  });

  const effectiveBotSettings = {
    ...(routedBot && typeof routedBot === 'object' ? routedBot : { name: company?.settings?.nome_ia || 'Luna IA' }),
    copilot_authorized: true
  };

  const instanceSettings =
    instRes?.data?.settings && typeof instRes.data.settings === 'object'
      ? instRes.data.settings
      : {};
  const baseInstructions =
    instanceSettings.bot_instructions || company?.settings?.bot_instructions || '';

  let attribution = null;
  let replyText = '';

  if (isOperatorOutreach || isLatestFromStore) {
    // Última mensagem já foi do bot/loja (ex: Ettore 22:29h Luna Recepção) OU o operador deu uma diretriz ativa de recado/pergunta ao cliente
    const outreachComposer = deps.generateCustomerOutreachReply || composeOperatorGuidedCustomerMessage;
    replyText = await outreachComposer({
      genAI,
      company,
      contact,
      routedBot: effectiveBotSettings,
      recentMessages: [...recentNonSystemDesc].reverse(),
      operatorDirective: effectiveDirective,
      customerOutreachDraft,
      isLatestFromStore
    });
  } else {
    // Há uma mensagem pendente do cliente aguardando resposta da IA ("continue o atendimento")
    const triggerText = lastClientMsg?.text_content || 'Continuar atendimento';
    const supervisorDirective = effectiveDirective
      ? `\n\n### DIRETRIZ INTERNA IMEDIATA DO SUPERVISOR/ATENDENTE (NÃO MENCIONE QUE RECEBEU INSTRUÇÃO INTERNA) ###\n- Continue o atendimento do cliente agora seguindo esta orientação da equipe: ${effectiveDirective}\n`
      : `\n\n### DIRETRIZ DE RETOMADA ###\n- Retome gentilmente o atendimento deste cliente a partir da última mensagem dele, ajudando-o a concluir sua solicitação.\n`;

    const generateFn = deps.generateResponse || ((p) => worker.generateResponse(p));
    const generatedRes = await generateFn({
      tenantId,
      instanceId,
      conversationId: conversation.id,
      contactId: contact?.id,
      jid: targetJid,
      textMessage: triggerText,
      messageType: 'text',
      botId: effectiveBotSettings.id || null,
      botSettings: effectiveBotSettings,
      sock,
      botDelay: deps.botDelay ?? 1,
      botInstructions: `${baseInstructions}${supervisorDirective}`,
      onAttribution: (attr) => {
        attribution = attr;
      }
    });

    if (interceptSilentClosureToken(generatedRes).silentAck && !effectiveDirective) {
      replyText = '';
    } else {
      replyText = typeof generatedRes === 'string' ? generatedRes : '';
      if (!replyText || !String(replyText).trim()) {
        replyText = await composeOperatorGuidedCustomerMessage({
          genAI,
          company,
          contact,
          routedBot: effectiveBotSettings,
          recentMessages: [...recentNonSystemDesc].reverse(),
          operatorDirective: effectiveDirective || `Responder gentilmente à mensagem do cliente: "${triggerText}"`,
          isLatestFromStore: false
        });
      }
    }
  }

  const strippedOutreachReply = stripAiTopicCompletedTag(String(replyText || '')).cleanText.trim();
  if (strippedOutreachReply) {
    const sendFinalFn =
      deps.sendFinalResponse || ((params, text, opts) => worker.sendFinalResponse(params, text, opts));

    const sent = await sendFinalFn(
      {
        tenantId,
        instanceId,
        conversationId: conversation.id,
        contactId: contact?.id,
        jid: targetJid,
        textMessage: isOperatorOutreach
          ? `[COPILOTO_OUTREACH] ${effectiveDirective || 'Recado ao cliente'}`
          : (lastClientMsg?.text_content || effectiveDirective || 'Continuar atendimento'),
        botSettings: effectiveBotSettings,
        sock,
        botDelay: deps.botDelay ?? 1,
        supabaseClient: supabase
      },
      strippedOutreachReply,
      {
        attribution,
        forceDeliverIfNotCancelled: true,
        allowShortDelay: true,
        supabaseClient: supabase,
        extraRawPayload: {
          source: 'crm_copilot',
          copilot_operator_outreach: Boolean(isOperatorOutreach),
          copilot_operator_name: operatorName || 'Operador'
        }
      }
    );

    const cleanSentText = String(
      sent?.cleanText ?? stripAiTopicCompletedTag(strippedOutreachReply).cleanText
    ).trim();
    return {
      ok: true,
      unpaused: true,
      isOperatorOutreach: Boolean(isOperatorOutreach),
      botId: effectiveBotSettings.id || null,
      botName: effectiveBotSettings.name || 'Luna IA',
      customerMessageSent: Boolean(sent?.sent !== false),
      reason: sent?.sent === false ? (sent?.reason || null) : null,
      sentText: cleanSentText,
      sentPreview: truncateSentPreviewSafely(cleanSentText, 2000)
    };
  }

  return {
    ok: true,
    unpaused: true,
    isOperatorOutreach: Boolean(isOperatorOutreach),
    botId: effectiveBotSettings.id || null,
    botName: effectiveBotSettings.name || 'Luna IA',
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
  mediaBase64 = null,
  mediaMimeType = null,
  mediaType = null,
  fileName = null,
  durationSeconds = null,
  attachments = null,
  autoLearnRag = true,
  audioReusePolicy = 'auto',
  sourceNoteId = null,
  mode = '',
  plannerFn = null,
  deps = {}
} = {}) {
  if (!tenantId || !contactId) {
    throw new Error('tenantId e contactId são obrigatórios para o Copiloto CRM.');
  }

  const isSteeringMode = String(mode || '').trim().toLowerCase() === 'conversation_steering';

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
        .select('id, content, created_by_name, created_at, media_metadata')
        .eq('tenant_id', tenantId)
        .eq('contact_id', contactId)
        .order('created_at', { ascending: false })
        .limit(8)
    ]);

    const conversation = convRes?.data || null;
    const activeInstanceId = conversation?.instance_id || contactRes?.data?.instance_id || null;
    let recentMessages = [];
    const [msgsOut, instOut, botsOut] = await Promise.all([
      conversation?.id
        ? supabase
            .from('messages')
            .select('id, sender_type, direction, text_content, timestamp, message_type, media_url, transcription, media_metadata, raw_payload')
            .eq('tenant_id', tenantId)
            .eq('conversation_id', conversation.id)
            .order('timestamp', { ascending: false })
            .limit(25)
        : Promise.resolve({ data: [], error: null }),
      activeInstanceId && isValidUuid(activeInstanceId)
        ? Promise.resolve(
            supabase
              .from('whatsapp_instances')
              .select('id, name, display_name, settings')
              .eq('id', activeInstanceId)
              .maybeSingle()
          ).catch(() => ({ data: null }))
        : Promise.resolve({ data: null }),
      Promise.resolve(
        supabase
          .from('bots')
          .select('id, name, role, category, description, status, channels, enabled_endpoints, settings')
          .eq('tenant_id', tenantId)
      ).catch(() => ({ data: [] }))
    ]);

    if (conversation?.id) {
      const { data: msgs, error: msgErr } = msgsOut || {};
      if (msgErr) {
        StructuredLogger.error({
          subsystem: SUBSYSTEMS.AUTOMATION_AI,
          code: 'CRM_COPILOT_MESSAGES_QUERY_ERROR',
          message: `[CrmCopilot] Falha ao carregar histórico de mensagens da conversa ${conversation.id}: ${msgErr.message || msgErr}`,
          tenantId,
          conversationId: conversation.id,
          details: { error: msgErr.message || String(msgErr), pgCode: msgErr.code || null }
        });
      }
      recentMessages = (Array.isArray(msgs) ? msgs : []).reverse();
    }

    return {
      contact: contactRes?.data || null,
      company: companyRes?.data || null,
      conversation,
      instanceConfig: instOut?.data || null,
      botsData: Array.isArray(botsOut?.data) ? botsOut.data : [],
      recentMessages,
      recentNotes: (Array.isArray(notesRes?.data) ? notesRes.data : []).reverse()
    };
  });

  const ctx = await fetchContext();
  if (!ctx.contact) {
    throw new Error('Contato não encontrado para este tenant.');
  }

  const genAI = deps.genAI !== undefined
    ? deps.genAI
    : plannerFn
    ? null
    : await resolveTenantGeminiClient(supabase, tenantId, ctx.company?.settings || {});

  // 1. Extração multimodal desacoplada (Texto + Áudio + Imagens + Vídeos + Documentos simultaneamente ou campos singulares legados)
  const cleanHttpMediaUrl = sanitizeHttpMediaUrl(mediaUrl);
  const inlineMediaFromUrl =
    !mediaBase64 && typeof mediaUrl === 'string' && mediaUrl.trim().startsWith('data:')
      ? mediaUrl.trim()
      : null;
  const hasAnyAttachment =
    Boolean(cleanHttpMediaUrl || mediaBase64 || inlineMediaFromUrl) ||
    (Array.isArray(attachments) && attachments.length > 0);

  const mediaExtracted = (hasAnyAttachment && genAI)
    ? await extractMultimodalMediaContext({
        genAI,
        mediaUrl: cleanHttpMediaUrl || inlineMediaFromUrl,
        mediaBase64,
        mediaMimeType,
        mediaType,
        fileName,
        durationSeconds,
        attachments
      })
    : {
        transcript: '',
        visionSummary: '',
        videoSummary: '',
        documentSummary: '',
        items: [],
        primaryAudioItem: null
      };

  // Se o operador enviou áudio, atualiza a nota original com a transcrição (e higieniza media_url caso não seja https://)
  if (sourceNoteId && mediaExtracted.transcript) {
    try {
      const trimmedText = String(instructionText || '').trim();
      const nextNoteContent = trimmedText
        ? `${trimmedText}\n\n🎤 *Áudio transcrito para Luna Copiloto:* "${mediaExtracted.transcript}"`
        : `🎤 *Áudio transcrito para Luna Copiloto:* "${mediaExtracted.transcript}"`;
      const noteUpdatePayload = {
        content: nextNoteContent,
        ...(mediaUrl && !cleanHttpMediaUrl ? { media_url: null } : {})
      };
      await supabase
        .from('contact_notes')
        .update(noteUpdatePayload)
        .eq('id', sourceNoteId)
        .eq('tenant_id', tenantId);
    } catch {}
  }

  const combinedParts = [
    String(instructionText || '').trim(),
    mediaExtracted.transcript ? `[Transcrição do Áudio do Operador]: ${mediaExtracted.transcript}` : '',
    mediaExtracted.visionSummary ? `[Conteúdo Extraído da Imagem/Arquivo Anexado]: ${mediaExtracted.visionSummary}` : '',
    mediaExtracted.videoSummary ? `[Análise Multimodal do Vídeo Técnico Anexado]: ${mediaExtracted.videoSummary}` : '',
    mediaExtracted.documentSummary && mediaExtracted.documentSummary !== mediaExtracted.visionSummary
      ? `[Resumo Técnico do Documento Anexado]: ${mediaExtracted.documentSummary}`
      : ''
  ].filter(Boolean);

  const combinedOperatorInput = combinedParts.join('\n\n').trim();
  if (!combinedOperatorInput) {
    throw new Error('Envie um texto, áudio, imagem, vídeo ou documento com a instrução para o Copiloto IA.');
  }

  // Consulta rápida de horários de categorias GastroFood se o tenant tiver integração
  let groupScheduleSummary = '';
  if (!plannerFn && ctx.company?.settings?.gfood_store_id && !deps.skipGastrofoodScheduleFetch) {
    const fetchGroupAvailFn = deps.fetchTenantGastrofoodGroupAvailability || fetchTenantGastrofoodGroupAvailability;
    const grpEval = await fetchGroupAvailFn({
      storeId: ctx.company.settings.gfood_store_id,
      companySettings: ctx.company.settings
    }).catch(() => null);
    if (grpEval) {
      const availableList = Array.isArray(grpEval.availableNow) ? grpEval.availableNow : [];
      const unavailableList = Array.isArray(grpEval.unavailableNow) ? grpEval.unavailableNow : [];
      const openStr = availableList.map((g) => `${g.name} (${g.scheduleSummary})`).join(', ');
      const closedStr = unavailableList.map((g) => `${g.name}: ${g.reason}`).join(' | ');
      groupScheduleSummary = `Abertas agora: ${openStr || 'nenhuma'}\nEncerradas/Pausadas agora: ${closedStr || 'nenhuma'}`;
    }
  }

  const resolvedConversationId = ctx.conversation?.id || conversationId || null;
  const hasActiveConversation = Boolean(resolvedConversationId);

  const cleanOperatorInstruction = [
    String(instructionText || '').trim(),
    mediaExtracted.transcript ? mediaExtracted.transcript.trim() : '',
    mediaExtracted.visionSummary ? mediaExtracted.visionSummary.trim() : '',
    mediaExtracted.videoSummary ? mediaExtracted.videoSummary.trim() : '',
    mediaExtracted.documentSummary && mediaExtracted.documentSummary !== mediaExtracted.visionSummary
      ? mediaExtracted.documentSummary.trim()
      : ''
  ]
    .filter(Boolean)
    .join('\n')
    .trim();

  const extractedProhibitedItems = extractOperatorProhibitedItems(cleanOperatorInstruction);
  const mentionsMenuOrAvailabilityChange =
    extractedProhibitedItems.length > 0 ||
    /\b(gastrofood|card[aá]pio|n[aã]o\s+tem|acab(?:ou|aram)|esgot(?:ou|aram)|em\s+falta|pausad[oa]|indispon[ií]ve(?:l|is)|sem\s+\w+)\b/i.test(
      cleanOperatorInstruction
    );

  // Invalida caches de continuidade e disponibilidade ao vivo antes de executar ações
  if (resolvedConversationId) {
    invalidateConversationContinuityCache(resolvedConversationId, tenantId);
  } else {
    invalidateConversationContinuityCache('', tenantId);
  }
  if (mentionsMenuOrAvailabilityChange) {
    try {
      invalidateGastrofoodDisponibilityCache(ctx.company?.settings?.gfood_store_id || '');
      if (ctx.company?.settings?.gfood_store_id) {
        invalidateGastrofoodDisponibilityCache('default');
      }
    } catch {}
  }

  // 2. Planejamento estruturado de ações + normalização determinística de intenções
  const rawPlan = plannerFn
    ? await plannerFn({ combinedOperatorInput, ctx })
    : typeof deps.planActions === 'function'
    ? await deps.planActions({ combinedOperatorInput, ctx })
    : await planCrmCopilotActionsWithGemini({
        genAI,
        companyName: ctx.company?.name || '',
        contactName: ctx.contact?.name || '',
        combinedOperatorInput,
        recentMessages: ctx.recentMessages,
        recentNotes: ctx.recentNotes,
        groupScheduleSummary,
        mode,
        hasActiveConversation
      });

  const plan = normalizeCopilotPlan(rawPlan, combinedOperatorInput, {
    isCustomPlanner: Boolean(plannerFn),
    mode,
    hasActiveConversation
  });

  const intentSignals = analyzeOperatorIntentSignals(combinedOperatorInput, {
    mode,
    hasActiveConversation
  });
  const actions = Array.isArray(plan?.actions) ? [...plan.actions] : ['ANSWER_OR_ADVISE_OPERATOR'];
  const executionReportLines = [];

  const isPureRagOnlyAction =
    actions.length === 1 &&
    actions[0] === 'LEARN_RAG_RULE' &&
    extractedProhibitedItems.length === 0 &&
    !isSteeringMode;

  const isActiveConversationDirective = Boolean(
    !intentSignals.isAskingCopilotInternally &&
      !isPureRagOnlyAction &&
      (isSteeringMode ||
        intentSignals.hasCourseCorrection ||
        intentSignals.hasCustomerOutreach ||
        intentSignals.hasResume ||
        extractedProhibitedItems.length > 0 ||
        actions.includes('NOTIFY_CUSTOMER') ||
        actions.includes('RESUME_PAUSED_CONVERSATION'))
  );

  const metadataSummary = {
    source: isSteeringMode ? 'ai_conversation_steering' : 'ai_crm_copilot',
    category: 'operator_conversation_directive',
    conversation_id: resolvedConversationId,
    active_directive: isActiveConversationDirective,
    operator_directive: cleanOperatorInstruction,
    prohibited_items: extractedProhibitedItems,
    operator_name: operatorName,
    actions_executed: actions,
    customer_message_sent: false
  };

  let effectiveOperatorReply = String(plan?.operatorReply || '').trim();
  let wantsNotifyCustomer = actions.includes('NOTIFY_CUSTOMER');
  let wantsResumeConversation = actions.includes('RESUME_PAUSED_CONVERSATION');
  let effectiveOutreachDirective = String(
    plan?.operatorDirective || plan?.resumeGuidance || combinedOperatorInput
  ).trim();
  let effectiveOutreachDraft = String(plan?.customerOutreachDraft || '').trim();
  let forceOperatorOutreachMode = false;

  if (mediaExtracted.transcript) {
    executionReportLines.push(`🎤 **Áudio compreendido:** _"${mediaExtracted.transcript}"_`);
  }
  if (mediaExtracted.videoSummary) {
    executionReportLines.push(`🎬 **Vídeo técnico analisado:** _"${truncateSentPreviewSafely(mediaExtracted.videoSummary, 380)}"_`);
  }
  if (mediaExtracted.documentSummary && mediaExtracted.documentSummary !== mediaExtracted.visionSummary) {
    executionReportLines.push(`📄 **Documento técnico analisado:** _"${truncateSentPreviewSafely(mediaExtracted.documentSummary, 380)}"_`);
  }

  const ragScope = resolveCopilotRagTargetInstanceId({
    conversation: ctx.conversation,
    contact: ctx.contact,
    instanceConfig: ctx.instanceConfig || null,
    botsData: ctx.botsData || []
  });

  let knowledgeLearningReport = {
    learned: false,
    problemTitle: null,
    stepByStepPreview: null,
    problemSolutionScore: 0,
    audioQualityScore: null,
    audioReusableApproved: false,
    audioStatusReason: null,
    chunkId: null
  };

  const shouldRunContinuousRagLearning = Boolean(
    isSteeringMode ||
      mediaExtracted.primaryAudioItem ||
      audioReusePolicy === 'force_approve'
  );

  const handledRagViaStructuredEngine = Boolean(
    shouldRunContinuousRagLearning && !deps.commitTenantRagRule
  );

  if (shouldRunContinuousRagLearning) {
    const learnOutcome = await processTechnicianKnowledgeAndAudioForRag({
      supabase,
      genAI,
      tenantId,
      instanceId: ragScope.targetInstanceId,
      isTechnicalSupport: ragScope.isTechnicalSupport,
      conversationId: resolvedConversationId,
      contact: ctx.contact,
      operatorName,
      instructionText,
      multimodalExtracted: mediaExtracted,
      primaryAudioAttachment: mediaExtracted.primaryAudioItem,
      recentMessages: ctx.recentMessages,
      autoLearnRag: autoLearnRag !== false,
      audioReusePolicy,
      hasExplicitRagIntent: actions.includes('LEARN_RAG_RULE'),
      sanitizeFn: sanitizeLearnedRagRuleForPrivacy,
      embedder: deps.embedder || null,
      fetchFn: deps.fetchFn || globalThis.fetch
    });

    knowledgeLearningReport = {
      learned: Boolean(learnOutcome.learned),
      problemTitle: learnOutcome.problemTitle || null,
      stepByStepPreview: learnOutcome.stepByStepPreview || null,
      problemSolutionScore: Number(learnOutcome.problemSolutionScore || 0),
      audioQualityScore:
        typeof learnOutcome.audioQualityScore === 'number' ? learnOutcome.audioQualityScore : null,
      audioReusableApproved: Boolean(learnOutcome.audioReusableApproved),
      audioStatusReason: learnOutcome.audioStatusReason || null,
      chunkId: learnOutcome.chunkId || null
    };

    if (learnOutcome.learned) {
      metadataSummary.rag_document_id = learnOutcome.documentId || null;
      metadataSummary.rag_instance_id = ragScope.targetInstanceId;
      metadataSummary.rag_chunks_inserted = 1;
      executionReportLines.push(
        `🧠 **Conhecimento Estruturado Indexado no RAG (Score ${knowledgeLearningReport.problemSolutionScore}/100):** **${knowledgeLearningReport.problemTitle}**\n` +
          `  • ${knowledgeLearningReport.stepByStepPreview}` +
          (knowledgeLearningReport.audioQualityScore !== null
            ? `\n  • 🎧 **Áudio para Clientes:** ${
                knowledgeLearningReport.audioReusableApproved
                  ? `✅ Aprovado e salvo permanentemente (Qualidade ${knowledgeLearningReport.audioQualityScore}/100)`
                  : `🔒 Mantido apenas uso interno (${knowledgeLearningReport.audioStatusReason})`
              }`
            : '')
      );
    }
  }

  // Ação 1: Alimentar Base RAG Exclusiva (com contexto [Visão IA], anonimização estrita entre clientes e escopo por caixa no Suporte Técnico)
  if (actions.includes('LEARN_RAG_RULE') && !handledRagViaStructuredEngine) {

    const latestVisionSummaryInChat = [...(Array.isArray(ctx.recentMessages) ? ctx.recentMessages : [])]
      .reverse()
      .map((m) => extractMessageVisionSummary(m))
      .find((v) => v && v.length >= 10) || '';

    const rawRulesToSave = Array.isArray(plan.ragRules) && plan.ragRules.length > 0
      ? plan.ragRules
      : [{ title: 'Regra Operacional da Casa', ruleMarkdown: combinedOperatorInput }];

    const visionSignatureMatches =
      latestVisionSummaryInChat.match(/"([^"]{4,80})"|\b[A-ZÀ-Ú]{3,}(?:[\s()-]+[A-ZÀ-Ú]{2,})+\b/g) || [];
    const normalizedVisionSignatures = visionSignatureMatches
      .map((s) => s.replace(/^"+|"+$/g, '').trim().toLowerCase())
      .filter((s) => s.length >= 5 && !['1. tipo', '2. ocr', '3. detalhes'].includes(s));

    const rulesToSave = rawRulesToSave.map((r) => {
      let markdownBody = String(r?.ruleMarkdown || '').trim();
      const lowerBody = markdownBody.toLowerCase();
      const alreadyContainsVisionSignature =
        lowerBody.includes(latestVisionSummaryInChat.slice(0, 32).toLowerCase()) ||
        (normalizedVisionSignatures.length > 0 &&
          normalizedVisionSignatures.some((sig) => lowerBody.includes(sig)));

      if (
        latestVisionSummaryInChat &&
        /\b(foto|imagem|print|tela|esse\s+erro|este\s+erro)\b/i.test(markdownBody) &&
        !alreadyContainsVisionSignature
      ) {
        markdownBody = `**Sintoma Visual / Erro Exibido na Tela**: ${latestVisionSummaryInChat}\n- **Procedimento Oficial**: ${markdownBody}`;
      }
      return sanitizeLearnedRagRuleForPrivacy(
        {
          title: r?.title || 'Regra Operacional da Casa',
          ruleMarkdown: markdownBody
        },
        {
          contact: ctx.contact,
          isTechnicalSupport: ragScope.isTechnicalSupport,
          appendCrossClientGuardrail: true
        }
      );
    });

    const commitFn = deps.commitTenantRagRule || ((p) => defaultCommitTenantRagRule({ supabase, ...p }));
    const ragOutcome = await commitFn({
      tenantId,
      instanceId: ragScope.targetInstanceId,
      isTechnicalSupport: ragScope.isTechnicalSupport,
      contact: ctx.contact,
      operatorName,
      rules: rulesToSave
    });
    metadataSummary.rag_document_id = ragOutcome?.documentId || null;
    metadataSummary.rag_instance_id = ragScope.targetInstanceId;
    metadataSummary.rag_chunks_inserted = ragOutcome?.chunksInserted || 0;
    const rulesBullets = rulesToSave
      .map((r) => `  • **${r.title || 'Regra'}**: ${r.ruleMarkdown}`)
      .join('\n');
    executionReportLines.push(
      `🧠 **Base RAG Exclusiva Atualizada (${ctx.company?.name || 'Empresa'}):**\n${rulesBullets}`
    );
  }

  // Ação 2: Lançar Pedido a partir do Histórico da Conversa (SEMPRE executada ANTES de qualquer decisão/envio ao WhatsApp do cliente!)
  if (actions.includes('LAUNCH_ORDER_FROM_HISTORY')) {
    orderConfirmationFollowUpManager.clearCandidate({
      tenantId,
      conversationId: ctx.conversation?.id || conversationId || null,
      reason: 'crm_copilot_launch_order'
    });

    const launchFn =
      deps.launchOrderFromHistory || ((p) => defaultLaunchOrderFromHistory({ supabase, genAI, deps, ...p }));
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
      const verifiedOrderRef = String(orderOutcome.orderNumber || orderOutcome.orderId || '')
        .replace(/^#/, '')
        .trim();
      const isPixStatus1 =
        Boolean(orderOutcome.isPendingUnpaidPix) ||
        /\bpix\b/i.test(String(orderOutcome.payment || '')) ||
        /\bpix\s*online\b/i.test(String(orderOutcome.summary || ''));

      let pixPublicUrl = String(orderOutcome.pixPublicUrl || '').trim();
      if (!pixPublicUrl && isPixStatus1 && (ctx.conversation?.id || verifiedOrderRef)) {
        const pendingLinks = await findPendingPixLinksForConversation({
          tenantId,
          conversationId: ctx.conversation?.id || null,
          orderId: orderOutcome.orderId || null,
          orderNumber: orderOutcome.orderNumber || null,
          supabaseClient: supabase
        }).catch(() => []);
        if (Array.isArray(pendingLinks) && pendingLinks[0]?.shortCode) {
          pixPublicUrl = `${resolvePixPublicBaseUrl()}/pix/${pendingLinks[0].shortCode}`;
        }
      }

      if (isPixStatus1) {
        effectiveOperatorReply =
          `✅ Pedido *#${verifiedOrderRef}* gerado no GastroFood (Pix Status=1 — aguardando pagamento/comprovante Pix para liberar o preparo na cozinha).` +
          `${pixPublicUrl ? ` Link Pix: ${pixPublicUrl}` : ''}`;
      } else if (!effectiveOperatorReply) {
        effectiveOperatorReply = `✅ Pedido *#${verifiedOrderRef}* lançado com sucesso no GastroFood!`;
      } else if (verifiedOrderRef && !effectiveOperatorReply.includes(verifiedOrderRef)) {
        effectiveOperatorReply = `${effectiveOperatorReply} (Pedido *#${verifiedOrderRef}*)`;
      }

      if (wantsNotifyCustomer || wantsResumeConversation) {
        if (isPixStatus1) {
          effectiveOutreachDraft = buildOrderAutoLaunched6mMessage({
            customerFirstName: ctx.contact?.custom_name || ctx.contact?.name || '',
            orderNumber: verifiedOrderRef,
            paymentKind: 'pix',
            pixPublicUrl
          });
          effectiveOutreachDirective =
            `Confirmar ao cliente que o Pedido #${verifiedOrderRef} foi gerado e aguarda a confirmação do pagamento/comprovante Pix` +
            `${pixPublicUrl ? ` pelo link ${pixPublicUrl}` : ''} para entrar em preparo na cozinha (NUNCA afirmar que já está em preparo sem o pagamento Pix).`;
        } else {
          const firstName = resolveClientFirstName(ctx.contact);
          if (!effectiveOutreachDraft || (verifiedOrderRef && !effectiveOutreachDraft.includes(verifiedOrderRef))) {
            effectiveOutreachDraft =
              `Oi${firstName ? `, ${firstName}` : ''}! Passando para te confirmar que o seu *Pedido #${verifiedOrderRef}* já foi lançado com sucesso aqui no sistema e enviado para o preparo na cozinha! 🚀🍔`;
          }
          effectiveOutreachDirective =
            `Confirmar cordialmente ao cliente que o Pedido #${verifiedOrderRef} já foi lançado com sucesso e enviado para a cozinha.`;
        }
      }

      executionReportLines.push(
        `🧾 **Pedido Lançado com Sucesso no Sistema:** **#${verifiedOrderRef}**` +
        `${orderOutcome.summary ? `\n${orderOutcome.summary}` : ''}`
      );
    } else {
      const realReason = String(
        orderOutcome?.reason || 'Verifique a disponibilidade no ERP.'
      ).trim();

      // JAMAIS reutiliza rascunho ou resposta otimista pré-planejada quando o lançamento no GastroFood falhou/bloqueou!
      effectiveOperatorReply = `⚠️ O lançamento no GastroFood foi bloqueado: ${realReason}`;
      effectiveOutreachDraft = '';

      const blockInfo = classifyCopilotOrderBlockOutcome(orderOutcome);
      metadataSummary.order_block_reason = realReason;
      metadataSummary.blocked_unavailable_items = blockInfo.unavailableItems;

      executionReportLines.push(
        `⚠️ **Não foi possível concluir o lançamento automático do pedido:**\n${realReason}`
      );

      if (
        blockInfo.isItemUnavailableBlock &&
        (wantsNotifyCustomer ||
          wantsResumeConversation ||
          intentSignals.hasOrderLaunch ||
          actions.includes('LAUNCH_ORDER_FROM_HISTORY'))
      ) {
        // Item/complemento pausado (ex.: Banana Frita): envia mensagem honesta pedindo substituição e reativa IA para concluir assim que o cliente responder!
        wantsNotifyCustomer = true;
        wantsResumeConversation = true;
        forceOperatorOutreachMode = true;
        if (!actions.includes('NOTIFY_CUSTOMER')) actions.push('NOTIFY_CUSTOMER');
        if (!actions.includes('RESUME_PAUSED_CONVERSATION')) {
          actions.push('RESUME_PAUSED_CONVERSATION');
        }

        effectiveOutreachDraft = buildOrderAutoLaunchBlockedItemMessage({
          customerFirstName: ctx.contact?.custom_name || ctx.contact?.name || '',
          unavailableItems: blockInfo.unavailableItems,
          fallbackReason: realReason
        });
        effectiveOutreachDirective =
          `Avisar com total transparência ao cliente que ao tentar lançar o pedido agora na cozinha o sistema acusou que ${
            blockInfo.unavailableItems.join(', ') || 'um item selecionado'
          } acabou de esgotar/pausar (${realReason}). ` +
          `JAMAIS dizer que o pedido já foi lançado! Perguntar por qual outra opção disponível ele prefere substituir para liberar o pedido imediatamente.`;
        metadataSummary.substitution_outreach_triggered = true;
      } else if (!intentSignals.hasCustomerOutreach && !intentSignals.hasResume) {
        // Falha técnica/não-disponibilidade sem pedido explícito de contato ao cliente: reporta APENAS na nota interna CRM!
        wantsNotifyCustomer = false;
        wantsResumeConversation = false;
        const filtered = actions.filter(
          (a) => a !== 'NOTIFY_CUSTOMER' && a !== 'RESUME_PAUSED_CONVERSATION'
        );
        actions.length = 0;
        actions.push(
          ...(filtered.length > 0 ? filtered : ['LAUNCH_ORDER_FROM_HISTORY'])
        );
      } else {
        effectiveOutreachDirective =
          `O lançamento do pedido NÃO pôde ser concluído pelo motivo: ${realReason}. ` +
          `Informe o cliente com transparência e cordialidade sobre esse impedimento; JAMAIS afirme que o pedido foi lançado!`;
      }
    }
  }

  // Ação 3: Comunicar Aviso Guiado ao Cliente ("avise que encerramos as 22:45" / substituição honesta) e/ou Retomar Atendimento Pausado
  if (wantsNotifyCustomer || wantsResumeConversation) {
    const isOperatorOutreach = Boolean(
      forceOperatorOutreachMode || wantsNotifyCustomer || intentSignals.hasCustomerOutreach
    );

    const resumeFn =
      (isOperatorOutreach && deps.notifyCustomer) ||
      deps.resumePausedAttendance ||
      ((p) => defaultResumePausedAttendance({ supabase, genAI, deps, ...p }));

    const resumeOutcome = await resumeFn({
      tenantId,
      contact: ctx.contact,
      conversation: ctx.conversation,
      company: ctx.company,
      operatorName,
      guidance: effectiveOutreachDirective,
      operatorDirective: isOperatorOutreach
        ? effectiveOutreachDirective
        : (plan.operatorDirective || ''),
      customerOutreachDraft: effectiveOutreachDraft,
      isOperatorOutreach
    });

    metadataSummary.conversation_resumed = Boolean(resumeOutcome?.ok);
    metadataSummary.customer_message_sent = Boolean(resumeOutcome?.customerMessageSent);
    metadataSummary.routed_bot_id = resumeOutcome?.botId || null;
    metadataSummary.routed_bot_name = resumeOutcome?.botName || null;

    if (resumeOutcome?.ok) {
      if (resumeOutcome.customerMessageSent) {
        effectiveOperatorReply = alignOperatorReplyWithExecution({
          operatorReply: effectiveOperatorReply,
          customerMessageSent: true,
          isSteeringMode,
          hasCourseCorrection: intentSignals.hasCourseCorrection,
          isOrderAction: actions.includes('LAUNCH_ORDER_FROM_HISTORY')
        });
        const fullSentText = resumeOutcome.sentText || resumeOutcome.sentPreview || '';
        const blockquoteMarkdown = formatSentMessageMarkdownBlockquote(fullSentText, 2000);
        const previewQuote = blockquoteMarkdown ? `\n${blockquoteMarkdown}` : '';
        executionReportLines.push(
          isOperatorOutreach
            ? `🤖 **Copiloto Luna:** Mensagem enviada ao cliente no WhatsApp${resumeOutcome.botName ? ` (${resumeOutcome.botName})` : ''}:${previewQuote}`
            : `▶️ **Atendimento Retomado no WhatsApp (🤖 Copiloto Luna):** Mensagem enviada ao cliente${resumeOutcome.botName ? ` (${resumeOutcome.botName})` : ''}.${previewQuote}`
        );
      } else {
        executionReportLines.push(
          `▶️ **IA Reativada na Conversa:** ${resumeOutcome.reason || 'Pronta para responder às próximas mensagens.'}`
        );
      }
    } else {
      executionReportLines.push(
        `⚠️ **Falha ao retomar/enviar mensagem no atendimento:** ${resumeOutcome?.reason || 'Verifique a conexão da instância.'}`
      );
    }
  }

  if (metadataSummary.active_directive && extractedProhibitedItems.length > 0) {
    executionReportLines.push(
      `🛡️ **Diretriz Soberana Ativa nesta Conversa:** Itens bloqueados para os próximos turnos deste atendimento: **${extractedProhibitedItems.join(', ')}**.`
    );
  }

  if (actions.includes('LEARN_RAG_RULE') && !handledRagViaStructuredEngine && !knowledgeLearningReport.learned) {
    const firstSavedTitle = Array.isArray(plan?.ragRules) && plan.ragRules[0]?.title
      ? sanitizeLearnedRagRuleForPrivacy(String(plan.ragRules[0].title), {
          contact: ctx.contact,
          isTechnicalSupport: ragScope.isTechnicalSupport,
          appendCrossClientGuardrail: false
        })
      : 'Regra Operacional da Casa';
    knowledgeLearningReport = {
      learned: Boolean(metadataSummary.rag_chunks_inserted > 0 || metadataSummary.rag_document_id),
      problemTitle: firstSavedTitle,
      stepByStepPreview: truncateSentPreviewSafely(cleanOperatorInstruction, 240),
      problemSolutionScore: 90,
      audioQualityScore: null,
      audioReusableApproved: false,
      audioStatusReason: 'Regra registrada diretamente em texto na Base RAG.',
      chunkId: null
    };
  }

  metadataSummary.knowledge_learning = knowledgeLearningReport;
  metadataSummary.actions_executed = [...actions];

  const headerLine = isSteeringMode
    ? `🤖 **[LUNA COPILOTO IA — ORIENTAÇÃO APLICADA NO ATENDIMENTO]**`
    : `🤖 **[LUNA COPILOTO IA — RESPOSTA INTERNA CRM]**`;
  const replyBody = effectiveOperatorReply;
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

  // Invalida e ressincroniza imediatamente o estado de continuidade desta conversa após gravar a diretriz
  if (resolvedConversationId) {
    invalidateConversationContinuityCache(resolvedConversationId, tenantId);
    if (metadataSummary.active_directive && !deps.persistCopilotReplyNote) {
      await fetchAndBuildConversationContinuityContext({
        supabaseClient: supabase,
        tenantId,
        conversationId: resolvedConversationId,
        contactId,
        contactRow: ctx.contact,
        awaitPersistence: true
      }).catch(() => {});
      invalidateConversationContinuityCache(resolvedConversationId, tenantId);
    }
  } else {
    invalidateConversationContinuityCache('', tenantId);
  }

  return {
    ok: true,
    actions,
    actionsExecuted: actions,
    customerMessageSent: Boolean(metadataSummary.customer_message_sent),
    conversationResumed: Boolean(metadataSummary.conversation_resumed),
    prohibitedItems: extractedProhibitedItems,
    replyNote: savedReplyNote,
    transcript: mediaExtracted.transcript || null,
    visionSummary: mediaExtracted.visionSummary || null,
    videoSummary: mediaExtracted.videoSummary || null,
    documentSummary: mediaExtracted.documentSummary || null,
    knowledgeLearningReport,
    metadata: metadataSummary
  };
}

export function createCrmCopilotRouter({ supabase = defaultSupabase, deps = {} } = {}) {
  const router = express.Router();

  router.post('/interact', async (req, res) => {
    try {
      const tenantId = String(
        req.headers['x-tenant-id'] || req.body?.tenantId || req.body?.tenant_id || ''
      ).trim();
      const contactId = String(req.body?.contactId || req.body?.contact_id || '').trim();
      const rawConvId = req.body?.conversationId ?? req.body?.conversation_id ?? null;
      const conversationId = rawConvId ? String(rawConvId).trim() : null;
      const operatorName = String(
        req.body?.operatorName || req.body?.operator_name || 'Operador'
      ).trim();
      const instructionText = String(
        req.body?.text || req.body?.instructionText || req.body?.instruction || ''
      ).trim();
      const rawMediaUrl = req.body?.mediaUrl ?? req.body?.media_url ?? null;
      const mediaUrl = rawMediaUrl ? String(rawMediaUrl).trim() : null;
      const rawMediaBase64 = req.body?.mediaBase64 ?? req.body?.media_base64 ?? null;
      const mediaBase64 = rawMediaBase64 ? String(rawMediaBase64).trim() : null;
      const rawMediaMimeType = req.body?.mediaMimeType ?? req.body?.media_mime_type ?? null;
      const mediaMimeType = rawMediaMimeType ? String(rawMediaMimeType).trim() : null;
      const rawMediaType = req.body?.mediaType ?? req.body?.media_type ?? null;
      const mediaType = rawMediaType ? String(rawMediaType).trim() : null;
      const rawFileName = req.body?.fileName ?? req.body?.file_name ?? null;
      const fileName = rawFileName ? String(rawFileName).trim() : null;
      const rawDuration = req.body?.durationSeconds ?? req.body?.duration_seconds ?? null;
      const durationSeconds =
        rawDuration !== null && rawDuration !== undefined && rawDuration !== ''
          ? Number(rawDuration)
          : null;
      const attachments = Array.isArray(req.body?.attachments) ? req.body.attachments : null;
      const autoLearnRag =
        req.body?.autoLearnRag !== undefined
          ? Boolean(req.body.autoLearnRag)
          : req.body?.auto_learn_rag !== undefined
          ? Boolean(req.body.auto_learn_rag)
          : true;
      const rawPolicy = req.body?.audioReusePolicy ?? req.body?.audio_reuse_policy ?? 'auto';
      const audioReusePolicy = ['auto', 'text_only', 'force_approve'].includes(String(rawPolicy).trim())
        ? String(rawPolicy).trim()
        : 'auto';
      const rawSourceNoteId = req.body?.sourceNoteId ?? req.body?.source_note_id ?? null;
      const sourceNoteId = rawSourceNoteId ? String(rawSourceNoteId).trim() : null;
      const mode = req.body?.mode ? String(req.body.mode).trim() : '';

      if (!tenantId || !contactId) {
        return res.status(400).json({ ok: false, error: 'tenantId e contactId são obrigatórios.' });
      }

      await verifyTenantOrAdminRequest({
        req,
        targetTenantId: tenantId,
        supabaseClient: supabase
      });

      const result = await executeCrmCopilotInteraction({
        supabase,
        tenantId,
        contactId,
        conversationId,
        operatorName,
        instructionText,
        mediaUrl,
        mediaBase64,
        mediaMimeType,
        mediaType,
        fileName,
        durationSeconds,
        attachments,
        autoLearnRag,
        audioReusePolicy,
        sourceNoteId,
        mode,
        deps
      });

      return res.json(result);
    } catch (err) {
      const status = Number(err?.status) || 500;
      if (status >= 500) {
        StructuredLogger.error({
          subsystem: SUBSYSTEMS.AUTOMATION_AI,
          code: 'CRM_COPILOT_INTERACT_ERROR',
          message: `[CrmCopilot API] Erro em /interact: ${err?.message || err}`,
          tenantId: req.headers['x-tenant-id'] || req.body?.tenantId || null
        });
      }
      return res.status(status).json({
        ok: false,
        error: err?.message || 'Erro interno ao processar comando no Copiloto CRM.'
      });
    }
  });

  return router;
}

export default createCrmCopilotRouter();
