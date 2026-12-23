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

/**
 * Invalida imediatamente o cache em memória de continuidade para uma conversa específica
 * (ou globalmente quando `conversationId` é omitido), garantindo que novas instruções de
 * `Conversar com IA` (`operator_conversation_directive`) reflitam no próximo turno em 0ms.
 */
export function invalidateConversationContinuityCache(conversationId = '', tenantId = '') {
  const cleanConv = String(conversationId || '').trim();
  const cleanTenant = String(tenantId || '').trim();

  if (!cleanConv && !cleanTenant) {
    continuityDigestMemoryCache.clear();
    return true;
  }

  let removed = false;
  if (cleanTenant && cleanConv) {
    const directKey = `${cleanTenant}:${cleanConv}`;
    if (continuityDigestMemoryCache.delete(directKey)) {
      removed = true;
    }
  }

  for (const key of [...continuityDigestMemoryCache.keys()]) {
    const keyStr = String(key || '');
    const matchConv = cleanConv && (keyStr === cleanConv || keyStr.endsWith(`:${cleanConv}`));
    const matchTenantOnly = !cleanConv && cleanTenant && keyStr.startsWith(`${cleanTenant}:`);
    if (matchConv || matchTenantOnly) {
      continuityDigestMemoryCache.delete(key);
      removed = true;
    }
  }
  return removed;
}

const CULINARY_TYPO_REPLACEMENTS = [
  [/\barros\b/gi, 'arroz'],
  [/\bbrocolis\b/gi, 'brócolis'],
  [/\bpure\b/gi, 'purê'],
  [/\bfeijao\b/gi, 'feijão'],
  [/\bmacarrao\b/gi, 'macarrão'],
  [/\bfrango\s+a\s+milanesa\b/gi, 'frango à milanesa'],
  [/\bfile\s+a\s+milanesa\b/gi, 'filé à milanesa'],
  [/\bcontra\s+file\b/gi, 'contra filé'],
  [/\bfile\b/gi, 'filé'],
  [/\bpao\b/gi, 'pão'],
  [/\blimao\b/gi, 'limão'],
  [/\bmelao\b/gi, 'melão'],
  [/\bmamao\b/gi, 'mamão'],
  [/\bhamburguer\b/gi, 'hambúrguer'],
  [/\bhamburgueres\b/gi, 'hambúrgueres'],
  [/\brefeicao\b/gi, 'refeição'],
  [/\brefeicoes\b/gi, 'refeições'],
  [/\bporcao\b/gi, 'porção'],
  [/\bporcoes\b/gi, 'porções'],
  [/\bopcoes\b/gi, 'opções'],
  [/\bopcao\b/gi, 'opção']
];

const COMPOUND_FOOD_CONJUNCTIONS = [
  [/\balho\s+e\s+[oó]leo\b/gi, 'alho__E__óleo'],
  [/\bromeu\s+e\s+julieta\b/gi, 'romeu__E__julieta'],
  [/\bsal\s+e\s+pimenta\b/gi, 'sal__E__pimenta'],
  [/\bervas\s+e\s+alho\b/gi, 'ervas__E__alho']
];

const NON_MENU_ITEM_PHRASE_REGEX =
  /^(?:agora(?:\s+pou(?:co)?|\s+h?[aá]\s+pouco)?|pou(?:co)?|hoje|ontem|isso|isto|aquilo|ele|ela|eles|elas|nada|tudo|mais|como|por\s+isso|voce|voc[êe]|cliente|atendimento|conversa|mensagem|recado|sistema|card[aá]pio|gastrofood|loja|cozinha)$/i;

const NON_MENU_OPERATIONAL_CONCEPT_REGEX =
  /\b(?:troco|taxa|frete|entrega|motoboy|entregador|cadastro|endere[cç]o|cep|telefone|pix|cart[aã]o|sistema|gastrofood|problema|jeito|hor[aá]rio|expediente|mesa|reserva|estacionamento|conv[eê]nio|vr|vale\s+refei[cç][aã]o|ticket|cupom|desconto|sabia|sabemos|expliqu\w*|avis\w*|fal\w*|dig\w*|mand\w*|envi\w*|pergunt\w*|respond\w*|atend\w*|corrij\w*|retifiqu\w*|estava|tinha|consegu\w*)\b/i;

function normalizeOperatorFoodItemCandidate(rawCandidate = '') {
  let item = String(rawCandidate || '')
    .replace(/__E__/g, ' e ')
    .replace(/^["'“”`(\[\s,.;:!?-]+|["'“”`)\]\s,.;:!?-]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (!item) return '';

  // Remove locuções iniciais de lugar/tempo/determinantes repetidamente
  let prev = '';
  while (item && item !== prev) {
    prev = item;
    item = item
      .replace(
        /^(?:(?:l[aá]\s+)?no\s+(?:gastrofood|sistema|card[aá]pio|pdv|erp)|na\s+(?:cozinha|loja|casa)|aqui(?:\s+na\s+(?:loja|cozinha))?|mais|hoje|agora|tamb[eé]m|tanto)\s+/i,
        ''
      )
      .replace(/^(?:nem\s+(?:o|a|os|as)|nem|sem\s+(?:o|a|os|as)|sem|o|a|os|as|um|uma|uns|umas|de|do|da|dos|das)\s+/i, '')
      .trim();
  }

  // Remove sufixos de tempo/lugar no final do item
  prev = '';
  while (item && item !== prev) {
    prev = item;
    item = item
      .replace(
        /\s+(?:(?:l[aá]\s+)?no\s+(?:gastrofood|sistema|card[aá]pio|pdv|erp)|na\s+(?:cozinha|loja|casa)|aqui(?:\s+na\s+loja)?|hoje|agora(?:\s+pou(?:co)?|\s+h?[aá]\s+pouco)?|no\s+momento|por\s+enquanto|por\s+hoje|neste\s+turno|dispon[ií]ve(?:l|is)|pausad[oa]s?|esgotad[oa]s?|em\s+falta)$/i,
        ''
      )
      .replace(/^["'“”`(\[\s,.;:!?-]+|["'“”`)\]\s,.;:!?-]+$/g, '')
      .trim();
  }

  if (!item || item.length < 3 || item.length > 60) return '';
  if (NON_MENU_ITEM_PHRASE_REGEX.test(item)) return '';
  if (NON_MENU_OPERATIONAL_CONCEPT_REGEX.test(item)) return '';
  if (/^\d+$/.test(item)) return '';

  let normalized = item.toLowerCase();
  for (const [pattern, replacement] of CULINARY_TYPO_REPLACEMENTS) {
    normalized = normalized.replace(pattern, replacement);
  }
  return normalized.replace(/\s+/g, ' ').trim();
}

/**
 * Extrai de forma determinística itens/acompanhamentos declarados indisponíveis ou esgotados
 * pelo operador humano (ex.: "Chat não tem la no GastroFood nem o arros com brocolis nem o pure..."
 * -> `["arroz com brócolis", "purê"]`), normalizando erros comuns de digitação.
 */
export function extractOperatorProhibitedItems(operatorText = '') {
  const raw = String(operatorText || '').trim();
  if (!raw) return [];

  let protectedText = raw;
  for (const [pattern, placeholder] of COMPOUND_FOOD_CONJUNCTIONS) {
    protectedText = protectedText.replace(pattern, placeholder);
  }

  const subClauses = protectedText
    .split(
      /(?:[,;.!?\r\n]+|\b(?:expliqu[ea](?:r)?|dig[aa](?:r)?|fal[ea](?:r)?|avis[ea](?:r)?|inform[ea](?:r)?|pe[cç]a|ofere[cç][aa](?:r)?|sugir[aa](?:r)?|pergunt[ea](?:r)?|respond[aa](?:r)?|corrij[aa](?:r)?|retifiqu[ea](?:r)?|porque|pois|por\s+isso|mas\s+pode|e\s+ofere[cç][aa]|e\s+expliqu[ea]|e\s+dig[aa]|e\s+avis[ea])\b)/i
    )
    .map((c) => c.trim())
    .filter(Boolean);

  const collected = [];
  const seenKeys = new Set();

  const pushExtractedList = (listFragment = '') => {
    if (!listFragment) return;
    const parts = String(listFragment)
      .split(/\s*(?:,|\bnem\b|\be\b|\bou\b|\/|\+)\s*/i)
      .map((p) => normalizeOperatorFoodItemCandidate(p))
      .filter(Boolean);

    for (const cleanItem of parts) {
      const key = normalizeForMatch(cleanItem);
      if (!key || seenKeys.has(key)) continue;
      seenKeys.add(key);
      collected.push(cleanItem);
    }
  };

  for (const clause of subClauses) {
    const strippedVocative = clause
      .replace(/^(?:(?:oi|ol[áa]|opa|olha|aten[cç][aã]o)\s+)?(?:(?:chat|luna|ia|copiloto|rob[oô])\b[\s,:-]*)+/i, '')
      .replace(/^(?:que|hoje|agora)\s+/i, '')
      .trim();

    if (!strippedVocative) continue;

    // Padrão 1: Verbo/expressão de indisponibilidade ANTES da lista de itens
    // Ex: "não tem la no GastroFood nem o arros com brocolis nem o pure", "acabou a banana frita e o pure", "estamos sem farofa"
    const prefixMatch = strippedVocative.match(
      /(?:n[aã]o\s+(?:tem(?:os)?|h[aá]|possu[ií](?:mos)?|trabalhamos\s+com|est[aá]\s+tendo|vai\s+ter|teremos)|acab(?:ou|aram)(?!\s+de\b)|esgot(?:ou|aram)|(?:estamos|est[aá]|t[aá]|ficamos|hoje\s+(?:[eé]|est[aá]|t[aá]))\s+sem|^sem|em\s+falta(?:\s+de)?|pausamos|desativamos|tire(?:\s+do\s+pedido)?|remova(?:\s+do\s+pedido)?)\s+(.+)$/i
    );
    if (prefixMatch?.[1]) {
      pushExtractedList(prefixMatch[1]);
      continue;
    }

    // Padrão 2: Lista de itens ANTES do verbo de indisponibilidade
    // Ex: "arroz com brocolis e pure acabaram", "a banana frita está pausada / em falta / indisponível"
    const suffixMatch = strippedVocative.match(
      /^(.+?)\s+(?:acab(?:ou|aram)|esgot(?:ou|aram)|est[aã]o?\s+(?:em\s+falta|pausad[oa]s?|esgotad[oa]s?|indispon[ií]ve(?:l|is)|sem\s+estoque)|(?:foi|foram)\s+(?:pausad[oa]s?|desativad[oa]s?))$/i
    );
    if (suffixMatch?.[1]) {
      pushExtractedList(suffixMatch[1]);
    }
  }

  return collected;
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

function cleanOperatorTranscriptWrapper(rawText = '') {
  let cleaned = String(rawText || '').trim();
  if (!cleaned) return '';
  const audioMatch = cleaned.match(/^🎤\s*\*?Áudio transcrito[^:]*:\*?\s*["“”]?([\s\S]+?)["“”]?$/i);
  if (audioMatch?.[1]) {
    cleaned = audioMatch[1].trim();
  }
  cleaned = cleaned
    .replace(/^\[Transcri[cç][aã]o do [ÁA]udio do Operador\]:\s*/i, '')
    .trim();
  return cleaned;
}

function isCopilotBotReplyNote(note) {
  const author = String(note?.created_by_name || '').trim();
  const content = String(note?.content || '').trim();
  return (
    /Luna\s+Copiloto/i.test(author) ||
    /^\s*🤖\s*\*\*?\[LUNA\s+COPILOTO/i.test(content)
  );
}

function isPureInternalInfoOrGlobalRagNonDirective(text = '', meta = {}) {
  if (meta?.active_directive === false) return true;
  const norm = normalizeForMatch(text);
  if (!norm) return true;

  // Pergunta interna pura do operador para o Copiloto (sem comando para o atendimento/cliente)
  const isInternalInfoQuery =
    (/^\s*(?:(?:chat|luna|copiloto|ia)[\s,:-]+)?(?:me\s+(?:dig[aa]|fal[ea]|inform[ea]|avis[ea]|expliqu[ea]|mostr[ea]|resum[aa])|qual\s+(?:foi|e|o|a)\b|quais\s+(?:foram|sao)\b|quem\s+e\b|resum[aa]\s+(?:a\s+conversa|o\s+atendimento)|mostr[ea]\s+o\s+resumo)\b/.test(
      norm
    ) &&
      !/\b(?:ao\s+cliente|para\s+o\s+cliente|pro\s+cliente|para\s+el[ea]|pra\s+el[ea]|expliqu[ea]\s+que|corrij[aa]|dig[aa]\s+que|avis[ea]\s+que)\b/.test(
        norm
      ));
  if (isInternalInfoQuery) return true;

  // Treinamento puro de regra condicional/permanente para a Base RAG da loja sem orientação para a conversa atual
  const executed = Array.isArray(meta?.actions_executed) ? meta.actions_executed : [];
  if (
    executed.length === 1 &&
    executed[0] === 'LEARN_RAG_RULE' &&
    meta?.source !== 'ai_conversation_steering' &&
    extractOperatorProhibitedItems(text).length === 0
  ) {
    return true;
  }

  const isPureRagTrainingText =
    /\b(?:(?:anote|grave|salve|adicione|registre|cadastre)\s+(?:isso\s+|essa\s+regra\s+)?na\s+base(?:\s+de\s+conhecimento)?|grave\s+no\s+rag|salve\s+no\s+rag)\b/.test(
      norm
    ) &&
    !/\b(?:avis[ea]\s+(?:o\s+cliente|a\s+el[ea]|agora)|expliqu[ea]\s+(?:para|ao|que)|nest[ea]\s+(?:conversa|atendimento))\b/.test(
      norm
    ) &&
    extractOperatorProhibitedItems(text).length === 0;

  return isPureRagTrainingText;
}

/**
 * Extrai diretrizes soberanas do operador (`Conversar com IA` / Copiloto CRM) de `contact_notes`
 * para `D0` (e `D-1` ativo não encerrado por marcador `Resolvido por`), sem JAMAIS descartá-las
 * quando existirem `recentIncidentNotes`.
 */
function extractActiveOperatorDirectivesFromNotes({
  validNotes = [],
  validMessages = [],
  dateKeyD0 = '',
  dateKeyD1 = '',
  conversationId = null
} = {}) {
  const safeNotes = Array.isArray(validNotes) ? validNotes : [];
  if (safeNotes.length === 0) {
    return { activeOperatorDirectives: [], prohibitedItems: [] };
  }

  let latestResolvedMarkerMs = 0;
  for (const m of Array.isArray(validMessages) ? validMessages : []) {
    if (!isResolvedMarkerMessage(m) || !m?.timestamp) continue;
    const ms = new Date(m.timestamp).getTime();
    if (Number.isFinite(ms) && ms > latestResolvedMarkerMs) {
      latestResolvedMarkerMs = ms;
    }
  }

  // Coleta instruções explicitamente marcadas como `active_directive === false` (ex.: pergunta interna pura)
  // para que a nota-espelho do operador também não seja promovida indevidamente a diretriz soberana.
  const suppressedDirectiveNorms = new Set();
  for (const note of safeNotes) {
    const meta = note?.media_metadata && typeof note.media_metadata === 'object' ? note.media_metadata : {};
    if (meta.active_directive === false && typeof meta.operator_directive === 'string') {
      const key = normalizeForMatch(cleanOperatorTranscriptWrapper(meta.operator_directive));
      if (key) suppressedDirectiveNorms.add(key);
    }
  }

  const directivesByNormKey = new Map();
  const orderedNormKeys = [];

  for (const note of safeNotes) {
    if (!note || typeof note !== 'object') continue;
    const meta = note.media_metadata && typeof note.media_metadata === 'object' ? note.media_metadata : {};
    const category = String(meta.category || '').trim().toLowerCase();
    const target = String(meta.target || '').trim().toLowerCase();
    const source = String(meta.source || '').trim().toLowerCase();

    const isOperatorSteeringNote =
      category === 'operator_conversation_directive' ||
      target === 'ai_crm_copilot' ||
      source === 'ai_conversation_steering' ||
      source === 'ai_crm_copilot';

    if (!isOperatorSteeringNote) continue;
    if (meta.is_deleted === true || meta.active_directive === false) continue;

    const noteConvId = meta.conversation_id || note.conversation_id || null;
    const noteContactId = note.contact_id ? String(note.contact_id).trim() : '';
    const isContactIdMisplacedInConv = Boolean(
      noteConvId &&
      noteContactId &&
      (String(noteConvId) === noteContactId || String(noteConvId).startsWith(`${noteContactId}_`))
    );
    if (conversationId && noteConvId && !isContactIdMisplacedInConv && String(noteConvId) !== String(conversationId)) {
      continue;
    }

    const createdAt = note.created_at || note.createdAt || null;
    const createdMs = createdAt ? new Date(createdAt).getTime() : 0;
    const noteDateKey = createdAt ? getSaoPauloDateKey(createdAt) : dateKeyD0;

    // Notas de D-1 só permanecem ativas se a conversa de D-1 ainda não foi encerrada por `Resolvido por` após a nota
    if (noteDateKey === dateKeyD1 && latestResolvedMarkerMs > 0 && Number.isFinite(createdMs) && latestResolvedMarkerMs > createdMs) {
      continue;
    }
    if (noteDateKey && noteDateKey !== dateKeyD0 && noteDateKey !== dateKeyD1) {
      continue;
    }

    const isBotReply = isCopilotBotReplyNote(note);
    let rawDirectiveText = '';
    if (isBotReply) {
      // Para notas de resposta da Luna Copiloto, lê apenas `media_metadata.operator_directive` estruturado
      if (typeof meta.operator_directive === 'string' && meta.operator_directive.trim()) {
        rawDirectiveText = meta.operator_directive.trim();
      } else {
        continue;
      }
    } else {
      rawDirectiveText =
        typeof meta.operator_directive === 'string' && meta.operator_directive.trim()
          ? meta.operator_directive.trim()
          : String(note.content || '').trim();
    }

    const directiveText = cleanOperatorTranscriptWrapper(rawDirectiveText);
    if (!directiveText) continue;

    const normDirectiveKey = normalizeForMatch(directiveText);
    if (!normDirectiveKey || suppressedDirectiveNorms.has(normDirectiveKey)) continue;
    if (isPureInternalInfoOrGlobalRagNonDirective(directiveText, meta)) continue;

    const rawOperatorName = isBotReply
      ? String(meta.operator_name || '').trim()
      : String(meta.operator_name || note.created_by_name || '').trim();
    const operatorName = rawOperatorName || 'Operador';
    const timestampBrt = createdAt ? formatSaoPauloTimeHHMM(createdAt) : '';

    const metaProhibited = Array.isArray(meta.prohibited_items)
      ? meta.prohibited_items.map((x) => String(x || '').trim()).filter(Boolean)
      : [];
    const parsedProhibited = extractOperatorProhibitedItems(directiveText);

    const itemMap = new Map();
    for (const candidate of [...metaProhibited, ...parsedProhibited]) {
      const k = normalizeForMatch(candidate);
      if (k && !itemMap.has(k)) {
        itemMap.set(k, candidate);
      }
    }
    const mergedProhibitedForNote = [...itemMap.values()];

    if (directivesByNormKey.has(normDirectiveKey)) {
      const existing = directivesByNormKey.get(normDirectiveKey);
      if ((existing.operatorName === 'Operador' || !existing.operatorName) && operatorName !== 'Operador') {
        existing.operatorName = operatorName;
      }
      if (!existing.timestampBrt && timestampBrt) {
        existing.timestampBrt = timestampBrt;
      }
      const unionMap = new Map(existing.prohibitedItems.map((it) => [normalizeForMatch(it), it]));
      for (const it of mergedProhibitedForNote) {
        const k = normalizeForMatch(it);
        if (k && !unionMap.has(k)) unionMap.set(k, it);
      }
      existing.prohibitedItems = [...unionMap.values()];
    } else {
      orderedNormKeys.push(normDirectiveKey);
      directivesByNormKey.set(normDirectiveKey, {
        id: note.id || null,
        timestampBrt,
        operatorName,
        directiveText: compactSingleLine(directiveText, 420),
        prohibitedItems: mergedProhibitedForNote
      });
    }
  }

  const activeOperatorDirectives = orderedNormKeys.map((k) => directivesByNormKey.get(k));
  const globalProhibitedMap = new Map();
  for (const dir of activeOperatorDirectives) {
    for (const it of dir.prohibitedItems) {
      const k = normalizeForMatch(it);
      if (k && !globalProhibitedMap.has(k)) {
        globalProhibitedMap.set(k, it);
      }
    }
  }

  return {
    activeOperatorDirectives,
    prohibitedItems: [...globalProhibitedMap.values()]
  };
}

function summarizeCrmNote(note, d0DateKey = '') {
  if (!note || typeof note !== 'object') return null;
  if (note?.media_metadata?.is_deleted === true) return null;
  const rawContent = String(note.content || '').trim();
  if (!rawContent) return null;

  const category = String(note?.media_metadata?.category || '').trim().toLowerCase();
  const source = String(note?.media_metadata?.source || '').trim().toLowerCase();
  const target = String(note?.media_metadata?.target || '').trim().toLowerCase();
  // Notas estruturadas de resposta do Copiloto/Steering já são renderizadas no bloco soberano dedicado
  if (
    isCopilotBotReplyNote(note) &&
    (category === 'operator_conversation_directive' ||
      source === 'ai_conversation_steering' ||
      source === 'ai_crm_copilot')
  ) {
    return null;
  }
  if (category === 'operator_conversation_directive' || target === 'ai_crm_copilot' || source === 'ai_conversation_steering') {
    const createdAt = note.created_at || note.createdAt || null;
    const dateKey = createdAt ? getSaoPauloDateKey(createdAt) : '';
    const timeBRT = createdAt ? formatSaoPauloTimeHHMM(createdAt) : '';
    const author = String(note?.media_metadata?.operator_name || note.created_by_name || 'Operador').trim();
    const cleanDir = cleanOperatorTranscriptWrapper(note?.media_metadata?.operator_directive || rawContent);
    if (isPureInternalInfoOrGlobalRagNonDirective(cleanDir, note?.media_metadata || {})) {
      return null;
    }
    return {
      id: note.id || null,
      category: 'operator_conversation_directive',
      author,
      createdAt,
      timeBRT,
      dateKey,
      isToday: Boolean(d0DateKey && dateKey === d0DateKey),
      isIncident: false,
      summary: compactSingleLine(`${author}: ${cleanDir}`, 240)
    };
  }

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
  const lastNoteDirectiveTag = lastNote?.media_metadata?.operator_directive
    ? `d${String(lastNote.media_metadata.operator_directive).length}`
    : (lastNote?.media_metadata?.category || '');
  const topRecentOrderNum = String(customerProfile?.recent_orders?.[0]?.order_number || '').trim();
  const topRecentOrderPixFlag = customerProfile?.recent_orders?.[0]?.payment_pending_pix ? '1' : '0';
  return `${dateKeyD0}|m:${safeMsgs.length}:${lastMessageId}|n:${safeNotes.length}:${lastNoteId}:${lastNoteDirectiveTag}|o:${topRecentOrderNum}:${topRecentOrderPixFlag}`;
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
    activeOperatorDirectives: Array.isArray(state.activeOperatorDirectives) ? state.activeOperatorDirectives : [],
    prohibitedItems: Array.isArray(state.prohibitedItems) ? state.prohibitedItems : [],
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
  conversationId = null,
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

  // 2. Mapeamento de diretrizes soberanas do operador (`Conversar com IA` / Copiloto) + notas internas CRM (D-1 e D0)
  const {
    activeOperatorDirectives,
    prohibitedItems
  } = extractActiveOperatorDirectivesFromNotes({
    validNotes,
    validMessages,
    dateKeyD0,
    dateKeyD1,
    conversationId
  });
  const hasActiveOperatorDirectives = activeOperatorDirectives.length > 0;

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
    hasSameDayConversationActivity ||
    hasActiveOperatorDirectives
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
    hasActiveOperatorDirectives ||
    parsedNotes.length > 0 ||
    hasResolvedMarkerCuttingPriorContext
  );

  let relationshipSituation = 'none';
  if (hasContinuity) {
    if (isHumanApologyOrRecovery || (hasRecentServiceIncident && hasRecentHumanOperatorIntervention)) {
      relationshipSituation = 'post_incident_apology_recovery';
    } else if (hasActiveOperatorDirectives) {
      relationshipSituation = 'operator_steered_conversation';
    } else if (hasRecentHumanOperatorIntervention) {
      relationshipSituation = 'post_human_intervention';
    } else {
      relationshipSituation = 'active_continuity';
    }
  }

  let promptSection = '';
  if (hasContinuity) {
    const sovereignDirectiveLines = [];
    if (hasActiveOperatorDirectives) {
      sovereignDirectiveLines.push(
        '',
        '🚨 [DIRETRIZ SOBERANA DO OPERADOR HUMANO NESTA CONVERSA (CONVERSAR COM IA) — OBEDIÊNCIA ABSOLUTA]:',
        'O operador da loja enviou as seguintes instruções/correções de rota especificamente para ESTE atendimento:'
      );
      for (const dir of activeOperatorDirectives) {
        const timeLabel = dir.timestampBrt || 'Hoje';
        const opLabel = dir.operatorName || 'Operador';
        sovereignDirectiveLines.push(`- [${timeLabel}] ${opLabel}: "${dir.directiveText}"`);
      }
      if (prohibitedItems.length > 0) {
        sovereignDirectiveLines.push(
          `🚫 ITENS BLOQUEADOS PELO OPERADOR NESTA CONVERSA — PROIBIDO OFERECER OU ACEITAR: ${prohibitedItems.join(', ')}`
        );
      }
      sovereignDirectiveLines.push(
        'REGRA INVIOLÁVEL: Estas orientações do operador têm PRIORIDADE MÁXIMA E ABSOLUTA sobre a Base RAG, cardápio em cache, hábitos antigos do cliente e mensagens anteriores! Acate 100% em todas as respostas desta conversa e JAMAIS volte a oferecer ou incluir no pedido algo que o operador informou que acabou ou pediu para corrigir!'
      );
    }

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
      ...sovereignDirectiveLines,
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
    activeOperatorDirectives,
    prohibitedItems,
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
    activeOperatorDirectives,
    prohibitedItems,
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
          if (note?.media_metadata?.is_deleted === true) return false;
          const noteConvId = note?.media_metadata?.conversation_id || note?.conversation_id || null;
          if (!noteConvId) return true;
          const noteContactId = note?.contact_id ? String(note.contact_id).trim() : '';
          if (noteContactId && (String(noteConvId) === noteContactId || String(noteConvId).startsWith(`${noteContactId}_`))) {
            return true;
          }
          return String(noteConvId) === String(conversationId);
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
      conversationId,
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
