/**
 * Motor de Continuidade Conversacional & Memória Viva de Estado (D-1 + D0)
 * (`conversation-continuity-engine.js`)
 *
 * Mantém consciência situacional estritamente limitada à janela de Ontem (`D-1` 00:00 BRT) + Hoje (`D0`),
 * nunca varrendo o histórico vitalício do contato:
 * 1. Preserva intervenções e pedidos de desculpas de operadores humanos (`sender_type IN ('human','user','agent')`)
 *    mesmo após marcadores `✅ Resolvido por...` ou pausas expiradas.
 * 2. Torna visíveis anotações internas relevantes de `contact_notes` (`human_handoff`, `ai_reported_anomaly`,
 *    reclamações de atraso, pedidos retidos em Pix `Status=1`, etc.) registradas em `D-1` / `D0`.
 * 3. Detecta incidentes de atendimento e frustrações não respondidas de `D-1` / `D0`, impedindo que a IA
 *    responda com amnésia ou saudação fria de `Luna Recepção` ("Seja bem-vindo! Aqui está nosso cardápio...").
 * 4. Utiliza cache incremental por fingerprint `(dateKeyD0, lastMessageId, lastNoteId)` em memória (`BoundedMap`)
 *    e em `contacts.customer_profile.continuity_state` para reutilização em `<1ms` sem reprocessamento redundante.
 */

import { BoundedMap } from '../utils/boundedCache.js';

const SAO_PAULO_TZ = 'America/Sao_Paulo';
const SAO_PAULO_DATE_FORMATTER = new Intl.DateTimeFormat('en-CA', {
  timeZone: SAO_PAULO_TZ,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit'
});
const SAO_PAULO_TIME_FORMATTER = new Intl.DateTimeFormat('pt-BR', {
  timeZone: SAO_PAULO_TZ,
  hour: '2-digit',
  minute: '2-digit',
  hour12: false
});
const continuityDigestMemoryCache = new BoundedMap(1000);

const HUMAN_SENDER_TYPES = new Set(['human', 'user', 'agent']);
const STORE_NON_SYSTEM_SENDER_TYPES = new Set(['bot', 'human', 'user', 'agent', 'automation']);

const HUMAN_APOLOGY_OR_RECOVERY_REGEX =
  /desculp|perd[aã]o|sinto\s+muito|sentimos\s+muito|falha|falhas|travou|erro|inconveniente|n[aã]o\s+chegaram|transtorno|lamentamos|lamento|instabilidade/i;

const CLIENT_INCIDENT_OR_FRUSTRATION_REGEX =
  /esqueceram|mais\s+de\s+uma\s+hora|aguardando\s+(?:um\s+)?posicionamento|se\s+voc[êe]s\s+n[aã]o\s+conseguirem\s+me\s+atender|decepcionante|decepcionad\w*|fome|n[aã]o\s+chegou|nunca\s+chegou|cad[êe]\s+meu\s+pedido|meu\s+deus|demorando\s+muito|atrasad\w*|absurdo|descaso|chatead\w*|ningu[ée]m\s+responde|tem\s+algu[ée]m\s+a[ií]|cancelar\s+meu\s+pedido/i;

const INCIDENT_NOTE_CATEGORY_SET = new Set([
  'human_handoff',
  'ai_reported_anomaly',
  'ai_anomaly',
  'payment_issue',
  'delivery_delay',
  'order_error',
  'customer_complaint'
]);

const INCIDENT_NOTE_CONTENT_REGEX =
  /human_handoff|ai_reported_anomaly|anomalia|escalar_humano|escalonamento|acionamento|atraso|demora|esqueceram|n[aã]o\s+chegou|reclama[cç][aã]o|insatisfa|pix\s+pendente|status\s*=\s*1|n[aã]o\s+integrado|bloqueado|indispon[ií]vel|falha|erro\s+ao|travou|aguardando\s+atendente|troca\s+de\s+pagamento|converter\s+pagamento/i;

const PDV_COMPLETED_OR_CONFIRMED_COUPON_REGEX =
  /Segue\s+seu\s+pedido|SEU\s+PEDIDO\s+EST[ÁA]\s+(?:SENDO\s+PREPARADO|A\s+CAMINHO|PRONTO)|SEU\s+PEDIDO\s+FOI\s+CONCLU[ÍI]DO/i;

export function resetContinuityDigestCacheForTests() {
  continuityDigestMemoryCache.clear();
}

export function getSaoPauloDateKey(dateInput = new Date()) {
  const d = dateInput instanceof Date ? dateInput : new Date(dateInput);
  if (Number.isNaN(d.getTime())) return '';
  return SAO_PAULO_DATE_FORMATTER.format(d); // YYYY-MM-DD
}

export function getYesterdaySaoPauloDateKey(now = new Date()) {
  const todayYmd = getSaoPauloDateKey(now);
  if (!todayYmd) {
    const fallback = new Date(Date.now() - 24 * 60 * 60 * 1000);
    return getSaoPauloDateKey(fallback);
  }
  const parts = todayYmd.split('-').map(Number);
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return '';
  const [year, month, day] = parts;
  const prevUtc = new Date(Date.UTC(year, month - 1, day - 1));
  const y = String(prevUtc.getUTCFullYear()).padStart(4, '0');
  const m = String(prevUtc.getUTCMonth() + 1).padStart(2, '0');
  const d = String(prevUtc.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function formatSaoPauloTimeHHMM(dateInput) {
  const d = dateInput instanceof Date ? dateInput : new Date(dateInput);
  if (Number.isNaN(d.getTime())) return '';
  return SAO_PAULO_TIME_FORMATTER.format(d);
}

export function getStartOfTodaySaoPauloIso(now = new Date()) {
  const ymd = getSaoPauloDateKey(now);
  if (!ymd) {
    const fallback = new Date();
    fallback.setHours(0, 0, 0, 0);
    return fallback.toISOString();
  }
  return `${ymd}T00:00:00.000-03:00`;
}

export function getStartOfYesterdaySaoPauloIso(now = new Date()) {
  const yesterdayYmd = getYesterdaySaoPauloDateKey(now);
  if (!yesterdayYmd) {
    const fallback = new Date(Date.now() - 24 * 60 * 60 * 1000);
    fallback.setHours(0, 0, 0, 0);
    return fallback.toISOString();
  }
  return `${yesterdayYmd}T00:00:00.000-03:00`;
}

function normalizeForMatch(value = '') {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function compactSingleLine(text = '', maxLen = 240) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  return clean.length > maxLen ? `${clean.slice(0, maxLen)}…` : clean;
}

function extractReadableMessageText(m) {
  if (!m || typeof m !== 'object') return '';
  const direct = String(m.text_content || '').trim();
  const transcription = String(m.transcription || '').trim();
  if (transcription && (!direct || /^\[[áa]udio/i.test(direct))) {
    return transcription;
  }
  if (direct) return direct;
  const extText = m.raw_payload?.message?.extendedTextMessage?.text;
  if (typeof extText === 'string' && extText.trim()) return extText.trim();
  const convText = m.raw_payload?.message?.conversation;
  if (typeof convText === 'string' && convText.trim()) return convText.trim();
  return '';
}

function isResolvedMarkerMessage(m) {
  if (!m || String(m.sender_type || '').toLowerCase() !== 'system') return false;
  const txt = String(m.text_content || '');
  return txt.includes('Resolvido por') || txt.includes('Resolvido em lote');
}

function extractOperatorFromSystemMarker(txt = '') {
  const pauseMatch = String(txt || '').match(/Pausada[^)\r\n]*\)?\s+por\s+([^\r\n]+)/i);
  if (pauseMatch?.[1]) return pauseMatch[1].trim();
  const assignMatch = String(txt || '').match(/atribu[ií]d[oa]\s+(?:a|para)\s+([^\r\n]+)/i);
  if (assignMatch?.[1]) return assignMatch[1].trim();
  const resolveMatch = String(txt || '').match(/Resolvido\s+por\s+([^\r\n]+?)(?:\s+dia\s+\d{2}\/\d{2}\/\d{4}|$)/i);
  if (resolveMatch?.[1]) return resolveMatch[1].trim();
  return '';
}

function parseHumanOperatorMessage(m, fallbackOperatorName = '') {
  const rawText = extractReadableMessageText(m);
  let operatorName = '';
  let cleanedText = rawText;

  // Padrão ChatBoot / WhatsApp CRM: "*Ronaldo Clemente:*\n\nBom dia..." ou "*Marcela*: Obrigada..."
  const colonInsideMatch = rawText.match(/^\s*\*([^*\r\n]{2,50}?):\*\s*/);
  const colonOutsideMatch = !colonInsideMatch ? rawText.match(/^\s*\*([^*\r\n:]{2,50}?)\*\s*:\s*/) : null;
  const prefixMatch = colonInsideMatch || colonOutsideMatch;

  if (prefixMatch?.[1]) {
    const candidate = prefixMatch[1].trim();
    if (!/^(?:pedido|senha|subtotal|taxa|total|end|endereco|pagamento|nome|cliente)\b/i.test(candidate)) {
      operatorName = candidate;
      cleanedText = rawText.slice(prefixMatch[0].length).trim();
    }
  }

  if (!operatorName) {
    operatorName = String(
      m?.raw_payload?.operator_name ||
      m?.raw_payload?.sender_name ||
      m?.raw_payload?.agent_name ||
      m?.raw_payload?.user_name ||
      m?.operator_name ||
      fallbackOperatorName ||
      'Atendente Humano'
    ).trim() || 'Atendente Humano';
  }

  const isApologyOrRecovery = HUMAN_APOLOGY_OR_RECOVERY_REGEX.test(rawText);

  return {
    id: m?.id || null,
    operatorName,
    timestamp: m?.timestamp || null,
    timeBRT: m?.timestamp ? formatSaoPauloTimeHHMM(m.timestamp) : '',
    dateKey: m?.timestamp ? getSaoPauloDateKey(m.timestamp) : '',
    text: compactSingleLine(cleanedText || rawText, 300),
    isApologyOrRecovery
  };
}

function summarizeCrmNote(note, d0DateKey = '') {
  if (!note || typeof note !== 'object') return null;
  const rawContent = String(note.content || '').trim();
  if (!rawContent) return null;

  const category = String(note?.media_metadata?.category || '').trim().toLowerCase();
  const createdAt = note.created_at || note.createdAt || null;
  const dateKey = createdAt ? getSaoPauloDateKey(createdAt) : '';
  const timeBRT = createdAt ? formatSaoPauloTimeHHMM(createdAt) : '';
  const author = String(note.created_by_name || '').trim();

  const lines = rawContent
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !/^🤖\s*\[DIAGN[ÓO]STICO INTERNO IA/i.test(l));

  const headline = lines.slice(0, 3).join(' | ') || rawContent;
  const isIncident =
    INCIDENT_NOTE_CATEGORY_SET.has(category) ||
    INCIDENT_NOTE_CONTENT_REGEX.test(rawContent);

  return {
    id: note.id || null,
    category: category || (isIncident ? 'incident_note' : 'general_note'),
    author,
    createdAt,
    timeBRT,
    dateKey,
    isToday: Boolean(d0DateKey && dateKey === d0DateKey),
    isIncident,
    summary: compactSingleLine(headline, 240)
  };
}

/**
 * Classifica a intenção da resposta do cliente após intervenção humana / incidente recente (`D-1`/`D0`):
 * - `'courtesy_acknowledgment'`: aceitação curta/educada ("Ok", "Imagina", "Ok, obrigado", "Tudo bem", "Sem problemas", "Bom dia, tudo bem")
 * - `'lingering_complaint_or_frustration'`: desabafo, decepção, relato do atraso/fome ou pedido de gerência/humano
 * - `'fresh_order_or_menu_query'`: cliente querendo ver cardápio ou fazer um novo pedido hoje
 * - `'general_followup'`: outra continuidade/pergunta geral
 */
export function classifyPostContinuityInboundIntent(inboundText = '', continuityContext = null) {
  const raw = String(inboundText || '').trim();
  const norm = normalizeForMatch(raw);

  if (!norm) {
    return {
      kind: 'general_followup',
      isShortCourtesy: false,
      isComplaintFollowup: false
    };
  }

  const strongFrustrationRegex =
    /\b(decepcionad\w*|decepcionante|frustrad\w*|frustrante|chatead\w*|absurdo|descaso|falta\s+de\s+respeito|desrespeito|passei\s+fome|com\s+fome|fiquei\s+esperando|esqueceram|mais\s+de\s+uma\s+hora|nao\s+chegou|nunca\s+chegou|aguardando\s+(?:um\s+)?posicionamento|pessimo|horrivel|lamentavel|reclamacao|reclamar|gerente|gerencia|responsavel|dono|falar\s+com\s+(?:alguem|humano|atendente|responsavel|gerente)|perdendo\s+cliente|perderam\s+(?:uma?\s+)?cliente)\b/;

  const forgivingEndingRegex =
    /\b(mas\s+tudo\s+bem|mais\s+tudo\s+bem|tudo\s+certo|sem\s+problemas|ja\s+passou|deixa\s+pra\s+la)\s*[.!?🙏👍❤️😊]*$/;

  if (strongFrustrationRegex.test(norm) && !forgivingEndingRegex.test(norm)) {
    return {
      kind: 'lingering_complaint_or_frustration',
      isShortCourtesy: false,
      isComplaintFollowup: true
    };
  }

  const freshOrderOrMenuRegex =
    /\b(cardapio|menu|quero\s+(?:pedir|fazer\s+(?:um\s+)?(?:(?:novo|outro)\s+)?pedido|comprar|um\s+|uma\s+|dois\s+|duas\s+|\d+\s*x?\s*)|queria\s+(?:pedir|fazer\s+(?:um\s+)?(?:(?:novo|outro)\s+)?pedido|um\s+|uma\s+)|gostaria\s+de\s+(?:pedir|fazer\s+(?:um\s+)?(?:(?:novo|outro)\s+)?pedido|ver\s+o\s+cardapio)|vou\s+querer\s+|me\s+(?:ve|manda)\s+(?:o\s+cardapio|um\s+|uma\s+)|repetir\s+o\s+pedido|fazer\s+(?:um\s+)?(?:(?:outro|novo)\s+)?pedido|qual\s+o\s+(?:valor|preco)|quanto\s+custa|tem\s+(?:feijoada|lanche|hamburguer|combo|porcao))\b/;

  const referencesYesterdayFailureOnly =
    /\b(pedido\s+de\s+ontem|meu\s+pedido\s+ontem|ontem\s+nao\s+chegou)\b/.test(norm) &&
    !/\b(repetir|hoje|agora|quero\s+pedir|novo\s+pedido)\b/.test(norm);

  if (freshOrderOrMenuRegex.test(norm) && !referencesYesterdayFailureOnly) {
    return {
      kind: 'fresh_order_or_menu_query',
      isShortCourtesy: false,
      isComplaintFollowup: false
    };
  }

  const pureCourtesyTokenRegex =
    /^(?:oi|ola|bom\s+dia|boa\s+tarde|boa\s+noite|ok|okay|beleza|blz|certo|ta\s+bom|ta\s+certo|tudo\s+bem|tudo\s+certo|tudo\s+otimo|imagina|capaz|sem\s+problemas|sem\s+problema|tranquilo|acontece|entendi|compreendo|obrigad[oa]|muito\s+obrigad[oa]|agradecid[oa]|valeu|perfeito|combinado|amem|gratidao|deus\s+abencoe|[,!.?🙏👍🙌😊❤️🤝\s])+$/;

  const strippedEmoji = raw.replace(/[\p{Emoji_Presentation}\p{Extended_Pictographic}\s,!.?]/gu, '');
  const isEmojiAckOnly = raw.length > 0 && strippedEmoji.length === 0 && raw.length <= 16;

  if (
    isEmojiAckOnly ||
    (norm.length <= 90 && pureCourtesyTokenRegex.test(norm)) ||
    forgivingEndingRegex.test(norm)
  ) {
    const hasActiveContext =
      continuityContext === null ||
      continuityContext === undefined ||
      Boolean(
        continuityContext?.suppressReceptionColdGreeting ||
        continuityContext?.hasRecentHumanOperatorIntervention ||
        continuityContext?.hasRecentServiceIncident ||
        continuityContext?.hasContinuity
      );
    if (hasActiveContext) {
      return {
        kind: 'courtesy_acknowledgment',
        isShortCourtesy: norm.length <= 65,
        isComplaintFollowup: false
      };
    }
  }

  if (/\b(nao\s+sabia\s+q(?:ue)?\s+era\s+ia|pensei\s+q(?:ue)?\s+era\s+funcionario)\b/.test(norm)) {
    return {
      kind: 'lingering_complaint_or_frustration',
      isShortCourtesy: false,
      isComplaintFollowup: true
    };
  }

  return {
    kind: 'general_followup',
    isShortCourtesy: false,
    isComplaintFollowup: false
  };
}

export function computeContinuityFingerprint({
  messages = [],
  contactNotes = [],
  dateKeyD0 = '',
  customerProfile = null
} = {}) {
  const safeMsgs = Array.isArray(messages) ? messages : [];
  const safeNotes = Array.isArray(contactNotes) ? contactNotes : [];
  const lastMsg = safeMsgs.length > 0 ? safeMsgs[safeMsgs.length - 1] : null;
  const lastNote = safeNotes.length > 0 ? safeNotes[safeNotes.length - 1] : null;
  const lastMessageId = lastMsg ? String(lastMsg.id || lastMsg.timestamp || 'idx') : 'none';
  const lastNoteId = lastNote ? String(lastNote.id || lastNote.created_at || 'idx') : 'none';
  const topRecentOrderNum = String(customerProfile?.recent_orders?.[0]?.order_number || '').trim();
  const topRecentOrderPixFlag = customerProfile?.recent_orders?.[0]?.payment_pending_pix ? '1' : '0';
  return `${dateKeyD0}|m:${safeMsgs.length}:${lastMessageId}|n:${safeNotes.length}:${lastNoteId}|o:${topRecentOrderNum}:${topRecentOrderPixFlag}`;
}

function hydrateContinuityResultFromState(state) {
  if (!state || typeof state !== 'object') return null;
  return {
    ok: true,
    hasContinuity: Boolean(state.hasContinuity),
    suppressReceptionColdGreeting: Boolean(state.suppressReceptionColdGreeting),
    hasRecentHumanOperatorIntervention: Boolean(state.hasRecentHumanOperatorIntervention),
    isHumanApologyOrRecovery: Boolean(state.isHumanApologyOrRecovery),
    hasRecentServiceIncident: Boolean(state.hasRecentServiceIncident),
    relationshipSituation: state.relationshipSituation || 'none',
    lastHumanOperatorMessage: state.lastHumanOperatorMessage || null,
    recentIncidentNotes: Array.isArray(state.recentIncidentNotes) ? state.recentIncidentNotes : [],
    d1SummaryLines: Array.isArray(state.d1SummaryLines) ? state.d1SummaryLines : [],
    d0SummaryLines: Array.isArray(state.d0SummaryLines) ? state.d0SummaryLines : [],
    continuityState: state,
    promptSection: typeof state.promptSection === 'string' ? state.promptSection : ''
  };
}

/**
 * Construtor puro e determinístico do contexto de continuidade `D-1 + D0` (para runtime e testes unitários).
 */
export function buildConversationContinuityFromRecords({
  messages = [],
  contactNotes = [],
  customerProfile = null,
  existingContinuityState = null,
  now = new Date()
} = {}) {
  const nowDate = now instanceof Date ? now : new Date(now);
  const dateKeyD0 = getSaoPauloDateKey(nowDate);
  const dateKeyD1 = getYesterdaySaoPauloDateKey(nowDate);
  const startOfYesterdayIso = getStartOfYesterdaySaoPauloIso(nowDate);
  const startOfYesterdayMs = new Date(startOfYesterdayIso).getTime();

  const validMessages = (Array.isArray(messages) ? messages : [])
    .filter((m) => {
      if (!m || !m.timestamp) return false;
      const ms = new Date(m.timestamp).getTime();
      if (!Number.isFinite(ms)) return false;
      if (Number.isFinite(startOfYesterdayMs) && ms >= startOfYesterdayMs) return true;
      const dk = getSaoPauloDateKey(m.timestamp);
      return dk === dateKeyD1 || dk === dateKeyD0;
    })
    .sort((a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime());

  const validNotes = (Array.isArray(contactNotes) ? contactNotes : [])
    .filter((n) => {
      if (!n) return false;
      const ts = n.created_at || n.createdAt;
      if (!ts) return true;
      const ms = new Date(ts).getTime();
      if (!Number.isFinite(ms)) return false;
      if (Number.isFinite(startOfYesterdayMs) && ms >= startOfYesterdayMs) return true;
      const dk = getSaoPauloDateKey(ts);
      return dk === dateKeyD1 || dk === dateKeyD0;
    })
    .sort((a, b) => {
      const aMs = new Date(a.created_at || a.createdAt || 0).getTime() || 0;
      const bMs = new Date(b.created_at || b.createdAt || 0).getTime() || 0;
      return aMs - bMs;
    });

  const fingerprint = computeContinuityFingerprint({
    messages: validMessages,
    contactNotes: validNotes,
    dateKeyD0,
    customerProfile
  });

  if (
    existingContinuityState &&
    typeof existingContinuityState === 'object' &&
    existingContinuityState.fingerprint === fingerprint &&
    typeof existingContinuityState.promptSection === 'string'
  ) {
    const hydrated = hydrateContinuityResultFromState(existingContinuityState);
    if (hydrated) return hydrated;
  }

  const d1Messages = [];
  const d0Messages = [];
  for (const m of validMessages) {
    const dk = getSaoPauloDateKey(m.timestamp);
    if (dk === dateKeyD0) d0Messages.push(m);
    else d1Messages.push(m);
  }

  // 1. Mapeamento de intervenções humanas (D-1 e D0)
  const humanOperatorMessages = [];
  let lastSeenSystemOperator = '';
  let seenNonSystemCount = 0;
  let hasResolvedMarkerCuttingPriorContext = false;

  for (const m of validMessages) {
    const sender = String(m.sender_type || '').toLowerCase();
    if (sender === 'system') {
      const opFromSys = extractOperatorFromSystemMarker(m.text_content);
      if (opFromSys) lastSeenSystemOperator = opFromSys;
      if (isResolvedMarkerMessage(m) && seenNonSystemCount > 0) {
        hasResolvedMarkerCuttingPriorContext = true;
      }
      continue;
    }
    seenNonSystemCount++;
    if (HUMAN_SENDER_TYPES.has(sender)) {
      const parsedHuman = parseHumanOperatorMessage(m, lastSeenSystemOperator);
      parsedHuman.isToday = parsedHuman.dateKey === dateKeyD0;
      humanOperatorMessages.push(parsedHuman);
    }
  }

  const hasRecentHumanOperatorIntervention = humanOperatorMessages.length > 0;
  const isHumanApologyOrRecovery = humanOperatorMessages.some((hm) => hm.isApologyOrRecovery);
  const lastHumanOperatorMessage =
    humanOperatorMessages.length > 0
      ? humanOperatorMessages[humanOperatorMessages.length - 1]
      : null;

  // 2. Mapeamento de notas internas CRM (D-1 e D0) com deduplicação de rajadas
  const parsedNotes = [];
  const seenNoteSummaries = new Set();
  for (const n of validNotes) {
    const parsed = summarizeCrmNote(n, dateKeyD0);
    if (!parsed) continue;
    const dedupKey = `${parsed.category}|${normalizeForMatch(parsed.summary).slice(0, 95)}`;
    if (seenNoteSummaries.has(dedupKey)) continue;
    seenNoteSummaries.add(dedupKey);
    parsedNotes.push(parsed);
  }
  const recentIncidentNotes = parsedNotes.filter((n) => n.isIncident);

  // 3. Detecção de reclamações/frustração do cliente e mensagens sem resposta no fechamento de D-1
  const clientComplaintMessages = [];
  for (const m of validMessages) {
    const sender = String(m.sender_type || '').toLowerCase();
    const isClient = sender === 'client' || (!STORE_NON_SYSTEM_SENDER_TYPES.has(sender) && sender !== 'system' && m.direction !== 'outbound');
    if (!isClient) continue;
    const txt = extractReadableMessageText(m);
    if (txt && CLIENT_INCIDENT_OR_FRUSTRATION_REGEX.test(txt)) {
      clientComplaintMessages.push({
        id: m.id || null,
        timestamp: m.timestamp,
        timeBRT: formatSaoPauloTimeHHMM(m.timestamp),
        dateKey: getSaoPauloDateKey(m.timestamp),
        text: compactSingleLine(txt, 220)
      });
    }
  }

  // Verifica se D-1 terminou com mensagem(ns) do cliente sem resposta da loja em D-1
  const d1NonSystem = d1Messages.filter((m) => String(m.sender_type || '').toLowerCase() !== 'system');
  let d1EndedUnansweredCount = 0;
  for (let i = d1NonSystem.length - 1; i >= 0; i--) {
    const sender = String(d1NonSystem[i].sender_type || '').toLowerCase();
    const isStore = STORE_NON_SYSTEM_SENDER_TYPES.has(sender) || d1NonSystem[i].direction === 'outbound';
    if (isStore) break;
    d1EndedUnansweredCount++;
  }

  // Verifica pedidos de D-1 em customer_profile.recent_orders e mensagens de D-1
  const d1HasPdvConfirmation = d1Messages.some((m) => {
    const sender = String(m.sender_type || '').toLowerCase();
    const isStore = STORE_NON_SYSTEM_SENDER_TYPES.has(sender) || m.direction === 'outbound';
    return isStore && PDV_COMPLETED_OR_CONFIRMED_COUPON_REGEX.test(String(m.text_content || ''));
  });

  const profileRecentOrders = Array.isArray(customerProfile?.recent_orders)
    ? customerProfile.recent_orders
    : [];
  const d1ProfileOrders = profileRecentOrders.filter((ro) => {
    if (!ro?.date) return false;
    return getSaoPauloDateKey(ro.date) === dateKeyD1;
  });

  // Também extrai número de pedido citado nas mensagens/notas de D-1 caso recent_orders não esteja populado
  const d1OrderNumbersInChat = new Set();
  for (const ro of d1ProfileOrders) {
    if (ro?.order_number) d1OrderNumbersInChat.add(String(ro.order_number).replace(/^#/, '').trim());
  }
  for (const m of d1Messages) {
    const txt = String(m.text_content || '');
    const match = txt.match(/\*?Pedido\s*(?:N[°ºo]\.?|#)\s*\*?\s*:?\s*\*?\s*#?(\d{3,8})/i) ||
      txt.match(/\bpedido\s+#(\d{3,8})\b/i);
    if (match?.[1]) d1OrderNumbersInChat.add(match[1].trim());
  }

  const d1ClientAskedPaymentSwitch = d1Messages.some((m) => {
    const sender = String(m.sender_type || '').toLowerCase();
    if (sender !== 'client' && m.direction === 'outbound') return false;
    const txt = extractReadableMessageText(m);
    return /\b(mudar|trocar|alterar|pagar|passar)\b[^\r\n]{0,40}\b(cart[aã]o|cr[eé]dito|d[eé]bito|dinheiro|entrega)\b/i.test(txt);
  });

  const hasD1FailedOrUnpaidPixOrder =
    !d1HasPdvConfirmation &&
    (
      d1ProfileOrders.some(
        (ro) =>
          ro?.payment_pending_pix === true ||
          (/pix/i.test(String(ro?.payment_method || '')) &&
            (clientComplaintMessages.length > 0 || recentIncidentNotes.length > 0 || d1ClientAskedPaymentSwitch))
      ) ||
      (d1OrderNumbersInChat.size > 0 &&
        d1Messages.some((m) => /\/pix\/[A-Za-z0-9]{6,24}|pix\s+online/i.test(String(m.text_content || ''))) &&
        (clientComplaintMessages.length > 0 || recentIncidentNotes.length > 0 || d1ClientAskedPaymentSwitch))
    );

  const hasRecentServiceIncident = Boolean(
    recentIncidentNotes.length > 0 ||
    clientComplaintMessages.length > 0 ||
    hasD1FailedOrUnpaidPixOrder ||
    (d1EndedUnansweredCount >= 2 && isHumanApologyOrRecovery)
  );

  // Atividade real da loja no mesmo dia D0 (evita falso-positivo em 1º contato frio onde só existe 1 msg inbound do cliente)
  const hasSameDayConversationActivity = d0Messages.some((m) => {
    const sender = String(m.sender_type || '').toLowerCase();
    if (sender === 'system') return false;
    return STORE_NON_SYSTEM_SENDER_TYPES.has(sender) || m.direction === 'outbound';
  });

  const suppressReceptionColdGreeting = Boolean(
    hasRecentHumanOperatorIntervention ||
    hasRecentServiceIncident ||
    hasSameDayConversationActivity
  );

  // 4. Construção de d1SummaryLines (Resumo de Ontem)
  const d1SummaryLines = [];
  if (d1ProfileOrders.length > 0) {
    for (const ro of d1ProfileOrders.slice(0, 2)) {
      const num = String(ro.order_number || 'S/N').replace(/^#/, '');
      const statusHint = !d1HasPdvConfirmation && (/pix/i.test(String(ro.payment_method || '')) || ro.payment_pending_pix)
        ? 'PIX não integrado/não concluído no PDV'
        : (d1HasPdvConfirmation ? 'confirmado no PDV' : `pagamento: ${ro.payment_method || 'registrado'}`);
      const totalStr = Number(ro.total) > 0 ? ` — R$ ${Number(ro.total).toFixed(2).replace('.', ',')}` : '';
      d1SummaryLines.push(
        `Pedido #${num} ontem (${dateKeyD1}): ${ro.items_summary || 'itens registrados'}${totalStr} [${statusHint}].`
      );
    }
  } else if (d1OrderNumbersInChat.size > 0) {
    const nums = [...d1OrderNumbersInChat].map((n) => `#${n}`).join(', ');
    d1SummaryLines.push(
      `Tentativa/registro de Pedido ${nums} ontem (${dateKeyD1})${hasD1FailedOrUnpaidPixOrder ? ' [retido em Pix / sem conclusão no PDV]' : ''}.`
    );
  }

  if (d1ClientAskedPaymentSwitch) {
    d1SummaryLines.push('Cliente solicitou ontem troca da forma de pagamento (ex: Pix para Cartão/entrega).');
  }

  const d1Complaints = clientComplaintMessages.filter((c) => c.dateKey === dateKeyD1);
  if (d1Complaints.length > 0) {
    const sample = d1Complaints
      .slice(-2)
      .map((c) => `[${c.timeBRT}] "${c.text}"`)
      .join(' | ');
    d1SummaryLines.push(`Reclamação/frustração do cliente ontem: ${sample}.`);
  }

  if (d1EndedUnansweredCount > 0 && (hasRecentServiceIncident || hasRecentHumanOperatorIntervention)) {
    const lastD1Client = d1NonSystem[d1NonSystem.length - 1];
    d1SummaryLines.push(
      `Ontem encerrou com ${d1EndedUnansweredCount} mensagem(ns) do cliente aguardando retorno humano (última às ${formatSaoPauloTimeHHMM(lastD1Client.timestamp)}: "${compactSingleLine(extractReadableMessageText(lastD1Client), 140)}").`
    );
  }

  // 5. Construção de d0SummaryLines (Resumo de Hoje)
  const d0SummaryLines = [];
  for (const m of d0Messages) {
    const sender = String(m.sender_type || '').toLowerCase();
    const time = formatSaoPauloTimeHHMM(m.timestamp);
    if (isResolvedMarkerMessage(m)) {
      d0SummaryLines.push(`[${time}] Ticket marcado no painel: "${compactSingleLine(m.text_content, 110)}".`);
      continue;
    }
    if (sender === 'system') continue;

    if (HUMAN_SENDER_TYPES.has(sender)) {
      const hm = humanOperatorMessages.find((h) => (m.id && h.id === m.id) || h.timestamp === m.timestamp)
        || parseHumanOperatorMessage(m);
      const tag = hm.isApologyOrRecovery ? 'Atendente Humano (Pedido de Desculpas / Retratação)' : 'Atendente Humano';
      d0SummaryLines.push(`[${time}] ${tag} — ${hm.operatorName}: "${hm.text}"`);
      continue;
    }

    const isStore = STORE_NON_SYSTEM_SENDER_TYPES.has(sender) || m.direction === 'outbound';
    const text = compactSingleLine(extractReadableMessageText(m), 180);
    if (!text) continue;
    if (!isStore) {
      d0SummaryLines.push(`[${time}] Cliente respondeu hoje: "${text}"`);
    } else if (sender === 'bot' && d0SummaryLines.length < 6) {
      d0SummaryLines.push(`[${time}] IA: "${text}"`);
    }
  }

  const trimmedD1Summary = d1SummaryLines.slice(0, 5);
  const trimmedD0Summary = d0SummaryLines.slice(-6);

  const hasContinuity = Boolean(
    hasRecentHumanOperatorIntervention ||
    hasRecentServiceIncident ||
    parsedNotes.length > 0 ||
    hasResolvedMarkerCuttingPriorContext
  );

  let relationshipSituation = 'none';
  if (hasContinuity) {
    if (isHumanApologyOrRecovery || (hasRecentServiceIncident && hasRecentHumanOperatorIntervention)) {
      relationshipSituation = 'post_incident_apology_recovery';
    } else if (hasRecentHumanOperatorIntervention) {
      relationshipSituation = 'post_human_intervention';
    } else {
      relationshipSituation = 'active_continuity';
    }
  }

  let promptSection = '';
  if (hasContinuity) {
    const d1BlockText = trimmedD1Summary.length > 0
      ? trimmedD1Summary.join(' ')
      : 'Sem ocorrências críticas registradas ontem (D-1).';

    const lastHumanHighlight = lastHumanOperatorMessage
      ? `Última mensagem humana (${lastHumanOperatorMessage.isToday ? 'hoje' : 'ontem'} às ${lastHumanOperatorMessage.timeBRT} por ${lastHumanOperatorMessage.operatorName}): "${lastHumanOperatorMessage.text}".`
      : '';

    const d0Joined = trimmedD0Summary.join(' ');
    const d0BlockText = [d0Joined, (!d0Joined.includes(lastHumanOperatorMessage?.text || '__none__') ? lastHumanHighlight : '')]
      .filter(Boolean)
      .join(' ') || 'Sem intervenções humanas registradas hoje até o momento.';

    const notesToRender = (recentIncidentNotes.length > 0 ? recentIncidentNotes : parsedNotes).slice(-4);
    const notesBlockText = notesToRender.length > 0
      ? notesToRender
          .map((n) => `[${n.isToday ? 'Hoje' : 'Ontem'} ${n.timeBRT} • ${n.category}] ${n.summary}`)
          .join(' || ')
      : 'Nenhuma anotação interna crítica registrada em D-1/D0.';

    promptSection = [
      '',
      '🧠 [MEMÓRIA VIVA DE ESTADO DA CONVERSA — CONTEXTO DE ONTEM (D-1) E HOJE (D0)]:',
      `- Situação Atual do Relacionamento: ${relationshipSituation}`,
      `- Resumo de Ontem (D-1): ${d1BlockText}`,
      `- Resumo de Hoje (D0) & Última Intervenção Humana: ${d0BlockText}`,
      `- Notas Internas CRM Relevantes (D-1/D0): ${notesBlockText}`,
      'DIRETRIZES OBRIGATÓRIAS DE CONTINUIDADE E EMPATIA:',
      '1. PROIBIDO AGIR COM AMNÉSIA OU ENVIAR SAUDAÇÃO FRIA DE RECEPÇÃO/CARDÁPIO: Você TEM ciência total do que ocorreu ontem e da mensagem enviada hoje pelo atendente humano. NUNCA envie "Seja bem-vindo! Aqui está nosso cardápio..." ignorando o contexto acima.',
      '2. SE O CLIENTE RESPONDER COM ACEITAÇÃO/CORTESIA (ex: "Ok", "Imagina", "Ok, obrigado", "Tudo bem", "Sem problemas"): Agradeça com genuína simpatia, humildade e carinho pela compreensão, mantendo 100% de coerência com o pedido de desculpas do atendente humano, sem empurrar venda forçada, apenas colocando-se à disposição com atenção especial caso precise de qualquer coisa hoje.',
      '3. SE O CLIENTE DESABAFAR OU DEMONSTRAR FRUSTRAÇÃO (ex: "Olha, foi decepcionante", "Fiquei esperando com fome", "Fiquei chateada"): Acolha com máxima empatia, zero postura defensiva e total alinhamento com a explicação já dada pelo humano (NUNCA contradiga o atendente humano!). Se o cliente desejar falar diretamente com o responsável/gerência ou demonstrar insatisfação persistente, acione Escalar_humano imediatamente.',
      '4. FRONTEIRA DE CARRINHO SEGURA: Caso o cliente decida fazer um NOVO pedido hoje, atenda com excelência começando um carrinho limpo para hoje (NÃO misture itens de pedidos antigos de ontem a menos que o cliente peça explicitamente para repetir o pedido de ontem).'
    ].join('\n');
  }

  const lastMsg = validMessages.length > 0 ? validMessages[validMessages.length - 1] : null;
  const lastNote = validNotes.length > 0 ? validNotes[validNotes.length - 1] : null;

  const continuityState = {
    version: 1,
    fingerprint,
    dateKeyD0,
    dateKeyD1,
    lastMessageId: lastMsg?.id || null,
    lastNoteId: lastNote?.id || null,
    updatedAt: nowDate.toISOString(),
    relationshipSituation,
    hasContinuity,
    suppressReceptionColdGreeting,
    hasRecentHumanOperatorIntervention,
    isHumanApologyOrRecovery,
    hasRecentServiceIncident,
    lastHumanOperatorMessage,
    recentIncidentNotes,
    d1SummaryLines: trimmedD1Summary,
    d0SummaryLines: trimmedD0Summary,
    promptSection
  };

  return {
    ok: true,
    hasContinuity,
    suppressReceptionColdGreeting,
    hasRecentHumanOperatorIntervention,
    isHumanApologyOrRecovery,
    hasRecentServiceIncident,
    relationshipSituation,
    lastHumanOperatorMessage,
    recentIncidentNotes,
    d1SummaryLines: trimmedD1Summary,
    d0SummaryLines: trimmedD0Summary,
    continuityState,
    promptSection
  };
}

async function persistContinuityStateSafely({
  db,
  tenantId = null,
  contactId = null,
  contactRow = null,
  continuityState
} = {}) {
  if (!continuityState || typeof continuityState !== 'object') return false;

  const resolvedContactId = contactId || contactRow?.id || null;
  if (contactRow && typeof contactRow === 'object') {
    const baseMem =
      contactRow.customer_profile && typeof contactRow.customer_profile === 'object'
        ? contactRow.customer_profile
        : {};
    contactRow.customer_profile = {
      ...baseMem,
      continuity_state: continuityState
    };
  }

  if (!db || typeof db.from !== 'function' || !resolvedContactId) {
    return false;
  }

  try {
    let latestDbProfile = null;
    try {
      let selectQuery = db.from('contacts').select('id, customer_profile').eq('id', resolvedContactId);
      if (tenantId && typeof selectQuery.eq === 'function') {
        selectQuery = selectQuery.eq('tenant_id', tenantId);
      }
      const res = typeof selectQuery.maybeSingle === 'function'
        ? await selectQuery.maybeSingle()
        : await selectQuery;
      const row = Array.isArray(res?.data) ? res.data[0] : res?.data;
      if (row?.customer_profile && typeof row.customer_profile === 'object') {
        latestDbProfile = row.customer_profile;
      }
    } catch {
      // Fallback para contactRow.customer_profile quando mock não implementa select/maybeSingle
    }

    const baseProfile = {
      ...(contactRow?.customer_profile && typeof contactRow.customer_profile === 'object'
        ? contactRow.customer_profile
        : {}),
      ...(latestDbProfile || {})
    };

    const mergedProfile = {
      ...baseProfile,
      continuity_state: continuityState
    };

    if (contactRow && typeof contactRow === 'object') {
      contactRow.customer_profile = mergedProfile;
    }

    let updateQuery = db
      .from('contacts')
      .update({ customer_profile: mergedProfile })
      .eq('id', resolvedContactId);
    if (tenantId && typeof updateQuery?.eq === 'function') {
      updateQuery = updateQuery.eq('tenant_id', tenantId);
    }
    await updateQuery;
    return true;
  } catch {
    return false;
  }
}

/**
 * Consulta estritamente a janela limitada `D-1 (00:00 BRT) + D0` em `messages` (limit 120) e
 * `contact_notes` (limit 30), valida o cache incremental por fingerprint em `<1ms` e reconstrói/persiste
 * `contacts.customer_profile.continuity_state` de forma não-bloqueante quando novas interações chegam.
 */
export async function fetchAndBuildConversationContinuityContext({
  supabaseClient = null,
  supabase = null,
  tenantId = null,
  conversationId = null,
  contactId = null,
  contactRow = null,
  now = new Date(),
  awaitPersistence = false
} = {}) {
  const db = supabaseClient || supabase || null;
  const nowDate = now instanceof Date ? now : new Date(now);
  const startOfYesterdayIso = getStartOfYesterdaySaoPauloIso(nowDate);
  const dateKeyD0 = getSaoPauloDateKey(nowDate);

  if (!db || typeof db.from !== 'function' || !conversationId) {
    return buildConversationContinuityFromRecords({
      messages: [],
      contactNotes: [],
      customerProfile: contactRow?.customer_profile || null,
      existingContinuityState: contactRow?.customer_profile?.continuity_state || null,
      now: nowDate
    });
  }

  try {
    let resolvedContactId = contactId || contactRow?.id || null;
    if (!resolvedContactId) {
      try {
        let convQuery = db.from('conversations').select('id, contact_id').eq('id', conversationId);
        if (tenantId && typeof convQuery.eq === 'function') {
          convQuery = convQuery.eq('tenant_id', tenantId);
        }
        const convRes = typeof convQuery.maybeSingle === 'function'
          ? await convQuery.maybeSingle()
          : await convQuery;
        const convRow = Array.isArray(convRes?.data) ? convRes.data[0] : convRes?.data;
        if (convRow?.contact_id) {
          resolvedContactId = convRow.contact_id;
        }
      } catch {
        // Ignora se tabela conversations não estiver disponível no mock
      }
    }

    const fetchMessagesPromise = (async () => {
      try {
        let q = db
          .from('messages')
          .select('id, text_content, transcription, message_type, sender_type, direction, timestamp, raw_payload, media_metadata')
          .eq('conversation_id', conversationId);
        if (tenantId && typeof q.eq === 'function') {
          q = q.eq('tenant_id', tenantId);
        }
        if (typeof q.gte === 'function') {
          q = q.gte('timestamp', startOfYesterdayIso);
        }
        if (typeof q.order === 'function') {
          q = q.order('timestamp', { ascending: false });
        }
        if (typeof q.limit === 'function') {
          q = q.limit(120);
        }
        const { data, error } = await q;
        return !error && Array.isArray(data) ? data : [];
      } catch {
        return [];
      }
    })();

    const fetchNotesPromise = (async () => {
      try {
        let q = db
          .from('contact_notes')
          .select('id, tenant_id, contact_id, content, created_by_name, created_at, media_metadata');
        if (tenantId && typeof q.eq === 'function') {
          q = q.eq('tenant_id', tenantId);
        }
        if (resolvedContactId && typeof q.eq === 'function') {
          q = q.eq('contact_id', resolvedContactId);
        } else if (conversationId && typeof q.eq === 'function') {
          q = q.eq('conversation_id', conversationId);
        } else {
          return [];
        }
        if (typeof q.gte === 'function') {
          q = q.gte('created_at', startOfYesterdayIso);
        }
        if (typeof q.order === 'function') {
          q = q.order('created_at', { ascending: false });
        }
        if (typeof q.limit === 'function') {
          q = q.limit(30);
        }
        const { data, error } = await q;
        if (error || !Array.isArray(data)) return [];
        return data.filter((note) => {
          const noteConvId = note?.media_metadata?.conversation_id || note?.conversation_id || null;
          return !noteConvId || String(noteConvId) === String(conversationId);
        });
      } catch {
        return [];
      }
    })();

    const [rawMessages, rawNotes] = await Promise.all([fetchMessagesPromise, fetchNotesPromise]);

    const startOfYesterdayMs = new Date(startOfYesterdayIso).getTime();
    const dateKeyD1 = getYesterdaySaoPauloDateKey(nowDate);

    const boundedMessages = rawMessages
      .filter((m) => {
        if (!m?.timestamp) return false;
        const ms = new Date(m.timestamp).getTime();
        if (Number.isFinite(ms) && Number.isFinite(startOfYesterdayMs)) return ms >= startOfYesterdayMs;
        const dk = getSaoPauloDateKey(m.timestamp);
        return dk === dateKeyD1 || dk === dateKeyD0;
      })
      .sort((a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime());

    const boundedNotes = rawNotes
      .filter((n) => {
        const ts = n?.created_at || n?.createdAt;
        if (!ts) return false;
        const ms = new Date(ts).getTime();
        if (Number.isFinite(ms) && Number.isFinite(startOfYesterdayMs)) return ms >= startOfYesterdayMs;
        const dk = getSaoPauloDateKey(ts);
        return dk === dateKeyD1 || dk === dateKeyD0;
      })
      .sort((a, b) => new Date(a.created_at || a.createdAt).getTime() - new Date(b.created_at || b.createdAt).getTime());

    const customerProfile = contactRow?.customer_profile || null;
    const existingContinuityState = customerProfile?.continuity_state || null;

    const fingerprint = computeContinuityFingerprint({
      messages: boundedMessages,
      contactNotes: boundedNotes,
      dateKeyD0,
      customerProfile
    });

    const cacheKey = `${tenantId || 'global'}:${conversationId}`;
    const memCached = continuityDigestMemoryCache.get(cacheKey);
    if (memCached && memCached.fingerprint === fingerprint) {
      return memCached.result;
    }

    if (
      existingContinuityState &&
      existingContinuityState.fingerprint === fingerprint &&
      typeof existingContinuityState.promptSection === 'string'
    ) {
      const hydrated = hydrateContinuityResultFromState(existingContinuityState);
      if (hydrated) {
        continuityDigestMemoryCache.set(cacheKey, { fingerprint, result: hydrated });
        return hydrated;
      }
    }

    const built = buildConversationContinuityFromRecords({
      messages: boundedMessages,
      contactNotes: boundedNotes,
      customerProfile,
      existingContinuityState: null,
      now: nowDate
    });

    continuityDigestMemoryCache.set(cacheKey, { fingerprint: built.continuityState.fingerprint, result: built });

    const shouldPersist =
      Boolean(resolvedContactId) &&
      (built.hasContinuity || Boolean(existingContinuityState));

    if (shouldPersist) {
      const persistTask = persistContinuityStateSafely({
        db,
        tenantId,
        contactId: resolvedContactId,
        contactRow,
        continuityState: built.continuityState
      });
      if (awaitPersistence) {
        await persistTask;
      } else {
        persistTask.catch(() => {});
      }
    }

    return built;
  } catch (err) {
    console.warn('[ConversationContinuityEngine] Aviso ao construir contexto D-1/D0:', err?.message || err);
    return buildConversationContinuityFromRecords({
      messages: [],
      contactNotes: [],
      customerProfile: contactRow?.customer_profile || null,
      now: nowDate
    });
  }
}
