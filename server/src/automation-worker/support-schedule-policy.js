/**
 * Motor Determinístico de Horários, Feriados, Triagem de Emergência e Gate de Transferência Humana
 * Exclusivo para a caixa `Suporte X-Point` (`instance_id = 'b00f4ecc-b9c5-488d-9b7c-90e2189a1f4d'`).
 *
 * GARANTIA DE ISOLAMENTO ESTRITO:
 * Retorna `{ enabled: false }` imediatamente para qualquer outra caixa/instância ou tenant.
 */

export const SUPORTE_XPOINT_INSTANCE_ID = 'b00f4ecc-b9c5-488d-9b7c-90e2189a1f4d';
export const SUPORTE_XPOINT_TENANT_ID = '8b1e427b-2321-4ea7-9d7e-90f7d5cbad21';
export const SAO_PAULO_TIMEZONE = 'America/Sao_Paulo';
export const SUPORTE_XPOINT_OFFICIAL_SCHEDULE_SUMMARY =
  'Segunda a Sexta: 09:00 às 17:30 (time completo) e 18:00 às 21:30 (plantão noturno emergencial com 1 técnico). Sábados e Feriados: 09:00 às 20:00 (plantão emergencial com 1 técnico). Domingos: Fechado (Autoatendimento IA 24h).';

export const SUPORTE_SHIFT_MODES = Object.freeze({
  WEEKDAY_FULL_TEAM: 'WEEKDAY_FULL_TEAM',
  SHIFT_TRANSITION: 'SHIFT_TRANSITION',
  NIGHT_SINGLE_TECH_EMERGENCY_ONLY: 'NIGHT_SINGLE_TECH_EMERGENCY_ONLY',
  SATURDAY_SINGLE_TECH_EMERGENCY_ONLY: 'SATURDAY_SINGLE_TECH_EMERGENCY_ONLY',
  HOLIDAY_SINGLE_TECH_EMERGENCY_ONLY: 'HOLIDAY_SINGLE_TECH_EMERGENCY_ONLY',
  HOLIDAY_OFF_HOURS_NO_HUMAN: 'HOLIDAY_OFF_HOURS_NO_HUMAN',
  OFF_HOURS_NO_HUMAN: 'OFF_HOURS_NO_HUMAN',
  SUNDAY_CLOSED_NO_HUMAN: 'SUNDAY_CLOSED_NO_HUMAN'
});

const WEEKDAY_NAMES_PT = [
  'Domingo',
  'Segunda-feira',
  'Terça-feira',
  'Quarta-feira',
  'Quinta-feira',
  'Sexta-feira',
  'Sábado'
];

const WEEKDAY_PREPOSITION_LABELS_PT = {
  0: 'no domingo',
  1: 'na segunda-feira',
  2: 'na terça-feira',
  3: 'na quarta-feira',
  4: 'na quinta-feira',
  5: 'na sexta-feira',
  6: 'no sábado'
};

// Feriados fixos: Nacionais + Estado de SP (09/07) + Capital/Grande SP (25/01, 20/11)
const FIXED_HOLIDAYS_MM_DD = Object.freeze({
  '01-01': { name: 'Confraternização Universal (Ano Novo)', type: 'national' },
  '01-25': { name: 'Aniversário de São Paulo', type: 'municipal_sp' },
  '04-21': { name: 'Tiradentes', type: 'national' },
  '05-01': { name: 'Dia Mundial do Trabalho', type: 'national' },
  '07-09': { name: 'Revolução Constitucionalista de 1932 (SP)', type: 'state_sp' },
  '09-07': { name: 'Independência do Brasil', type: 'national' },
  '10-12': { name: 'Nossa Senhora Aparecida', type: 'national' },
  '11-02': { name: 'Finados', type: 'national' },
  '11-15': { name: 'Proclamação da República', type: 'national' },
  '11-20': { name: 'Dia Nacional de Zumbi e da Consciência Negra', type: 'national' },
  '12-25': { name: 'Natal', type: 'national' }
});

function pad2(n) {
  return String(n).padStart(2, '0');
}

function normalizePlainText(raw = '') {
  return String(raw || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Converte Date, timestamp, string ISO (com ou sem offset), 'YYYY-MM-DD', 'DD/MM/YYYY'
 * ou objeto `{ year, month, day, hour?, minute? }` para partes de relógio civil em `America/Sao_Paulo`.
 */
export function getSuporteXPointBrtParts(nowInput = new Date()) {
  if (
    nowInput &&
    typeof nowInput === 'object' &&
    !(nowInput instanceof Date) &&
    (Number.isFinite(Number(nowInput.year)) || typeof nowInput.dateKey === 'string')
  ) {
    if (typeof nowInput.dateKey === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(nowInput.dateKey.trim())) {
      const hh = pad2(Number.isFinite(Number(nowInput.hour)) ? Number(nowInput.hour) : 12);
      const mm = pad2(Number.isFinite(Number(nowInput.minute)) ? Number(nowInput.minute) : 0);
      return getSuporteXPointBrtParts(new Date(`${nowInput.dateKey.trim()}T${hh}:${mm}:00-03:00`));
    }
    const y = Number(nowInput.year);
    const m = pad2(Number(nowInput.month));
    const d = pad2(Number(nowInput.day));
    const hh = pad2(Number.isFinite(Number(nowInput.hour)) ? Number(nowInput.hour) : 12);
    const mm = pad2(Number.isFinite(Number(nowInput.minute)) ? Number(nowInput.minute) : 0);
    return getSuporteXPointBrtParts(new Date(`${y}-${m}-${d}T${hh}:${mm}:00-03:00`));
  }

  let resolvedDate = null;
  if (nowInput instanceof Date) {
    resolvedDate = nowInput;
  } else if (typeof nowInput === 'number') {
    resolvedDate = new Date(nowInput);
  } else if (typeof nowInput === 'string') {
    const trimmed = nowInput.trim();
    const isoDateOnly = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    const isoNoOffset = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})[T\s](\d{1,2}):(\d{2})(?::(\d{2}))?$/);
    const brDateOptTime = trimmed.match(/^(\d{2})\/(\d{2})\/(\d{4})(?:[T\s](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/);

    if (isoDateOnly) {
      resolvedDate = new Date(`${isoDateOnly[1]}-${isoDateOnly[2]}-${isoDateOnly[3]}T12:00:00-03:00`);
    } else if (isoNoOffset) {
      const hh = pad2(Number(isoNoOffset[4]));
      const mm = isoNoOffset[5];
      const ss = isoNoOffset[6] || '00';
      resolvedDate = new Date(`${isoNoOffset[1]}-${isoNoOffset[2]}-${isoNoOffset[3]}T${hh}:${mm}:${ss}-03:00`);
    } else if (brDateOptTime) {
      const hh = pad2(Number(brDateOptTime[4] || 12));
      const mm = brDateOptTime[5] || '00';
      const ss = brDateOptTime[6] || '00';
      resolvedDate = new Date(`${brDateOptTime[3]}-${brDateOptTime[2]}-${brDateOptTime[1]}T${hh}:${mm}:${ss}-03:00`);
    } else {
      resolvedDate = new Date(trimmed);
    }
  }

  if (!(resolvedDate instanceof Date) || Number.isNaN(resolvedDate.getTime())) {
    resolvedDate = new Date();
  }

  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: SAO_PAULO_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false
  }).formatToParts(resolvedDate);

  const map = {};
  for (const p of parts) {
    map[p.type] = p.value;
  }

  const wdMap = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  const year = Number(map.year);
  const month = Number(map.month);
  const day = Number(map.day);
  const dayOfWeek = wdMap[map.weekday] ?? 1;
  const hour = Number(map.hour === '24' ? 0 : (map.hour || 0));
  const minute = Number(map.minute || 0);
  const second = Number(map.second || 0);
  const minutes = hour * 60 + minute;
  const mmdd = `${pad2(month)}-${pad2(day)}`;
  const dateKey = `${year}-${mmdd}`;
  const dateBr = `${pad2(day)}/${pad2(month)}/${year}`;

  return {
    epochMs: resolvedDate.getTime(),
    year,
    month,
    day,
    dayOfWeek,
    weekdayNamePt: WEEKDAY_NAMES_PT[dayOfWeek] || 'Segunda-feira',
    hour,
    minute,
    second,
    minutes,
    hhmm: `${pad2(hour)}:${pad2(minute)}`,
    mmdd,
    dateKey,
    dateBr
  };
}

/**
 * Calcula a Páscoa (algoritmo Gregoriano Meeus/Jones/Butcher) e os feriados móveis brasileiros do ano:
 * - Carnaval (Segunda-feira: -48 dias; Terça-feira: -47 dias)
 * - Sexta-Feira Santa (Paixão de Cristo: -2 dias)
 * - Domingo de Páscoa (0 dias)
 * - Corpus Christi (+60 dias)
 */
export function computeMovableBrazilianHolidaysForYear(year) {
  const y = Number(year);
  if (!Number.isInteger(y) || y < 1900 || y > 2200) {
    return new Map();
  }

  const a = y % 19;
  const b = Math.floor(y / 100);
  const c = y % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const easterMonth = Math.floor((h + l - 7 * m + 114) / 31);
  const easterDay = ((h + l - 7 * m + 114) % 31) + 1;

  const easterUtcMs = Date.UTC(y, easterMonth - 1, easterDay, 12, 0, 0);
  const addDaysKey = (offsetDays) => {
    const dt = new Date(easterUtcMs + offsetDays * 86_400_000);
    return `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`;
  };

  const movable = new Map();
  movable.set(addDaysKey(-48), { name: 'Carnaval (Segunda-feira)', type: 'movable' });
  movable.set(addDaysKey(-47), { name: 'Carnaval (Terça-feira)', type: 'movable' });
  movable.set(addDaysKey(-2), { name: 'Sexta-Feira Santa (Paixão de Cristo)', type: 'movable' });
  movable.set(addDaysKey(0), { name: 'Páscoa', type: 'movable' });
  movable.set(addDaysKey(60), { name: 'Corpus Christi', type: 'movable' });
  return movable;
}

function normalizeCustomHolidayEntries(customHolidays = [], botSettings = null, companySettings = null) {
  const combined = [];
  if (Array.isArray(customHolidays)) combined.push(...customHolidays);
  if (Array.isArray(botSettings?.support_holidays)) combined.push(...botSettings.support_holidays);
  if (Array.isArray(botSettings?.settings?.support_holidays)) combined.push(...botSettings.settings.support_holidays);
  if (Array.isArray(companySettings?.support_holidays)) combined.push(...companySettings.support_holidays);

  const exactDates = new Map();
  const recurringMmDd = new Map();

  for (const item of combined) {
    if (!item) continue;
    const rawDate = typeof item === 'string' ? item.trim() : String(item.date || '').trim();
    if (!rawDate) continue;
    const meta = {
      name: (typeof item === 'object' && item.name ? String(item.name).trim() : '') || 'Feriado Configurado',
      type: 'custom',
      closedAllDay: Boolean(typeof item === 'object' && item.closedAllDay === true)
    };

    const ymd = rawDate.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    const dmy = rawDate.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
    const md = rawDate.match(/^(\d{2})-(\d{2})$/);
    const dm = rawDate.match(/^(\d{2})\/(\d{2})$/);

    if (ymd) {
      exactDates.set(`${ymd[1]}-${ymd[2]}-${ymd[3]}`, meta);
    } else if (dmy) {
      exactDates.set(`${dmy[3]}-${dmy[2]}-${dmy[1]}`, meta);
    } else if (md) {
      recurringMmDd.set(`${md[1]}-${md[2]}`, meta);
    } else if (dm) {
      recurringMmDd.set(`${dm[2]}-${dm[1]}`, meta);
    }
  }

  return { exactDates, recurringMmDd };
}

export function resolveSuporteXPointHolidayDetails(
  datePartsOrDate,
  customHolidays = [],
  { botSettings = null, companySettings = null } = {}
) {
  const parts =
    datePartsOrDate &&
    typeof datePartsOrDate === 'object' &&
    typeof datePartsOrDate.dateKey === 'string' &&
    typeof datePartsOrDate.mmdd === 'string' &&
    Number.isInteger(datePartsOrDate.year)
      ? datePartsOrDate
      : getSuporteXPointBrtParts(datePartsOrDate);

  const customMap = normalizeCustomHolidayEntries(customHolidays, botSettings, companySettings);
  if (customMap.exactDates.has(parts.dateKey)) {
    const hit = customMap.exactDates.get(parts.dateKey);
    return {
      isHoliday: true,
      holidayName: hit.name,
      holidayType: hit.type,
      closedAllDay: hit.closedAllDay,
      dateKey: parts.dateKey
    };
  }
  if (customMap.recurringMmDd.has(parts.mmdd)) {
    const hit = customMap.recurringMmDd.get(parts.mmdd);
    return {
      isHoliday: true,
      holidayName: hit.name,
      holidayType: hit.type,
      closedAllDay: hit.closedAllDay,
      dateKey: parts.dateKey
    };
  }

  const fixedHit = FIXED_HOLIDAYS_MM_DD[parts.mmdd];
  if (fixedHit) {
    return {
      isHoliday: true,
      holidayName: fixedHit.name,
      holidayType: fixedHit.type,
      closedAllDay: false,
      dateKey: parts.dateKey
    };
  }

  const movableMap = computeMovableBrazilianHolidaysForYear(parts.year);
  if (movableMap.has(parts.dateKey)) {
    const movHit = movableMap.get(parts.dateKey);
    return {
      isHoliday: true,
      holidayName: movHit.name,
      holidayType: movHit.type,
      closedAllDay: false,
      dateKey: parts.dateKey
    };
  }

  return {
    isHoliday: false,
    holidayName: null,
    holidayType: null,
    closedAllDay: false,
    dateKey: parts.dateKey
  };
}

/**
 * Verifica se uma data civil em `America/Sao_Paulo` é feriado (Nacional, SP Estado/Capital,
 * móvel baseado na Páscoa ou customizado).
 */
export function isSuporteXPointHoliday(datePartsOrDate, customHolidays = []) {
  return resolveSuporteXPointHolidayDetails(datePartsOrDate, customHolidays).isHoliday;
}

const ROUTINE_NON_EMERGENCY_SIGNALS = [
  {
    id: 'financial_or_boleto',
    re: /\b(2a?\s*via|segunda\s+via|boleto|mensalidade|fatura|nota\s+fiscal\s+de\s+servi[cç]o|financeiro)\b/
  },
  {
    id: 'accounting_xml_or_reports',
    re: /\b(arquivos?\s+xml|xmls?\b|enviar\s+xml|exportar\s+xml|contador|fechamento\s+(?:fiscal|do\s+m[eê]s|de\s+caixa\s+do\s+m[eê]s)|reimprimir\s+(?:fita|cupom)\s+de\s+caixa|sintegra|sped|relat[oó]rios?\s+de\s+vendas|(?:tirar|gerar|emitir)\s+(?:o\s+|um\s+)?relat[oó]rio|dre\b)\b/
  },
  {
    id: 'catalog_product_or_user_setup',
    re: /\b(cadastrar\s+(?:um\s+|nov[oa]s?\s+)?(?:produtos?|itens?|item|gar[cç]om|usu[aá]rios?|operador|adicional|pizzas?|bebidas?)|cadastro\s+de\s+(?:produtos?|gar[cç]om|usu[aá]rio|card[aá]pio)|(?:alterar|mudar|atualizar)\s+(?:o\s+)?pre[cç]o|criar\s+(?:promo[cç][aã]o|cupom)|configurar\s+(?:novo\s+)?rob[oô])\b/
  },
  {
    id: 'training_onboarding_or_non_urgent',
    re: /\b(treinamento|implantac[aã]o|agendar\s+(?:um\s+)?treinamento|or[cç]amento|comprar\s+(?:um\s+)?(?:totem|sistema|licen[cç]a)|d[uú]vida\s+simples|s[oó]\s+uma\s+d[uú]vida|n[aã]o\s+[eé]\s+urgente|sem\s+pressa|quando\s+puder)\b/
  }
];

const CRITICAL_EMERGENCY_SIGNALS = [
  {
    id: 'pdv_or_store_stopped',
    re: /\b((?:loja|restaurante|opera[cç][aã]o|sal[aã]o|cozinha|frente\s+de\s+caixa|pdv|sistema|datadivas|todos?\s+os?\s+caixas?|(?:(?:o|os)\s+)?caixas?|caixa\s+principal|nosso\s+caixa|meu\s+caixa|[uú]nico\s+caixa)\s+(?:inteir[oa]\s+|tod[oa]\s+)?(?:est[aá]\s+|est[aã]o\s+|ta\s+|ficou\s+)?(?:100%\s+)?(?:parad[oa]s?|travad[oa]s?|inoperantes?|fora\s+do\s+ar|bloquead[oa]s?)|(?:pdv|frente\s+de\s+caixa|datadivas|sistema|todos?\s+os?\s+caixas?|caixas?\s+\d+(?:\s+e\s+(?:o\s+)?caixa\s+\d+)?|(?:(?:o|os)\s+)?caixas?|caixa\s+principal|nosso\s+caixa|meu\s+caixa|[uú]nico\s+caixa)\s+(?:travou|travaram|parou|pararam|caiu|ca[ií]ram|n[aã]o\s+abre|n[aã]o\s+abrem|bloqueou|bloquearam)|sem\s+(?:conseguir\s+)?(?:vender|passar\s+venda|registrar\s+venda|fechar\s+venda|lan[cç]ar\s+pedido)|(?:n[aã]o\s+(?:consigo|conseguimos|da\s+pra|est[aá]\s+dando\s+para)|ningu[eé]m\s+consegue|n[aã]o\s+fecha)\s+(?:vender|fechar\s+(?:nenhuma\s+)?venda|nenhuma\s+venda|lan[cç]ar\s+pedido|abrir\s+o\s+(?:caixa|pdv|datadivas|sistema))|(?:gestor\s+de\s+pedidos|ifood|delivery)\b[\s\S]{0,60}\b(?:parou|pararam|caiu)\b[\s\S]{0,60}\b(?:cozinha|loja|opera[cç][aã]o|parad[oa])|fila\s+(?:enorme|grande|no\s+caixa|na\s+porta)\b[\s\S]{0,60}\b(?:trav\w*|par\w*|caiu|sem\s+vender))\b/
  },
  {
    id: 'server_or_firebird_down',
    re: /\b(servidor(?:\s+principal)?\s+(?:n[aã]o\s+liga|desligou|queimou|caiu|parou|travou|fora\s+do\s+ar|inoperante)|(?:banco\s+de\s+dados|firebird|\.fdb)\s+(?:corromp\w*|inoperante|parou|caiu|travou|indispon[ií]vel)|erro\s+de\s+conex[aã]o\s+com\s+(?:o\s+)?banco\s+de\s+dados|unavailable\s+database|cannot\s+attach\s+to\s+password\s+database|database\s+file\s+appears\s+corrupt|nenhum\s+(?:caixa|terminal|computador)\s+(?:abre|conecta|funciona)|queda\s+de\s+(?:energia|for[cç]a|luz)\b[\s\S]{0,60}\b(?:servidor|caixa|n[aã]o\s+liga|parou))\b/
  },
  {
    id: 'fiscal_emission_total_outage',
    re: /\b((?:n[aã]o\s+(?:consigo|conseguimos|est[aá])\s+emit\w*|sem\s+emitir|parou\s+de\s+emitir|bloqueou\s+(?:a\s+|todas?\s+as?\s+)?(?:emiss[aã]o|vendas?))\b[\s\S]{0,70}\b(?:nfc-?e|cupom\s+fiscal|cupom|sat\b)|(?:nfc-?e|sat\b|cupom\s+fiscal)\s+(?:parad[oa]|travad[oa]|bloquead[oa]|sem\s+emitir|rejeitando\s+tud\w*))\b/
  },
  {
    id: 'tef_pinpad_or_totem_total_outage',
    re: /\b((?:tef|pinpad|paygo|destaxa)\s+(?:parou(?:\s+geral)?|caiu(?:\s+em\s+todos|\s+geral)?|travou(?:\s+geral)?|inoperante)|nenhum\s+cart[aã]o\s+passa|(?:todos?\s+os?\s+totens?|[uú]nico\s+totem|totem\s+(?:principal|[uú]nico|da\s+loja))\s+(?:travad\w*|travou|parad\w*|parou|tela\s+preta|n[aã]o\s+liga)|totem[\s\S]{0,40}travou[\s\S]{0,80}(?:n[aã]o\s+conseguem\s+fazer\s+pedido|sem\s+vender|fila)|emerg[eê]ncia\s+(?:total|cr[ií]tica|grave))\b/
  }
];

function extractClientTextsFromRecentMessages(recentMessages = []) {
  if (!Array.isArray(recentMessages) || recentMessages.length === 0) return [];
  const texts = [];
  for (const m of recentMessages.slice(-10)) {
    if (!m) continue;
    const isClient =
      m.sender_type === 'client' ||
      m.direction === 'inbound' ||
      m.direction === 'incoming' ||
      m.role === 'user';
    if (!isClient) continue;
    const pieces = [
      m.text_content,
      m.transcription,
      typeof m?.media_metadata?.image_analysis === 'string'
        ? m.media_metadata.image_analysis
        : m?.media_metadata?.image_analysis?.text,
      m?.parts?.[0]?.text
    ]
      .filter((x) => typeof x === 'string' && x.trim() !== '')
      .join(' ');
    if (pieces) texts.push(pieces);
  }
  return texts.slice(-6);
}

/**
 * Triagem determinística de Emergência Crítica de Operação Parada vs. Demandas Rotineiras/N1.
 * Utilizada exclusivamente nas janelas de 1 único técnico (`18:00–21:30` Seg–Sex, `09:00–20:00` Sábados e Feriados).
 */
export function classifySupportEmergency({ inboundText = '', recentMessages = [] } = {}) {
  const currentNorm = normalizePlainText(inboundText);
  const recentClientTexts = extractClientTextsFromRecentMessages(recentMessages);
  const recentNorm = normalizePlainText(recentClientTexts.join(' | '));

  const routineSignals = [];
  for (const sig of ROUTINE_NON_EMERGENCY_SIGNALS) {
    if (sig.re.test(currentNorm)) {
      routineSignals.push(sig.id);
    }
  }

  const currentCriticalSignals = [];
  for (const sig of CRITICAL_EMERGENCY_SIGNALS) {
    if (sig.re.test(currentNorm)) {
      currentCriticalSignals.push(sig.id);
    }
  }

  if (currentCriticalSignals.length > 0 && routineSignals.length === 0) {
    return {
      isCriticalEmergency: true,
      severity: 'critical',
      matchedSignals: currentCriticalSignals,
      routineSignals: [],
      reason: `critical_outage_detected:${currentCriticalSignals.join(',')}`
    };
  }

  // Se o cliente não mudou para pauta administrativa/rotineira e já havia relatado queda crítica nos turnos imediatamente anteriores (ex: enviando agora Loja + ID RustDesk)
  if (routineSignals.length === 0 && recentNorm) {
    const priorCriticalSignals = [];
    for (const sig of CRITICAL_EMERGENCY_SIGNALS) {
      if (sig.re.test(recentNorm)) {
        priorCriticalSignals.push(sig.id);
      }
    }
    if (priorCriticalSignals.length > 0) {
      return {
        isCriticalEmergency: true,
        severity: 'critical',
        matchedSignals: priorCriticalSignals,
        routineSignals: [],
        reason: `critical_outage_active_session:${priorCriticalSignals.join(',')}`
      };
    }
  }

  return {
    isCriticalEmergency: false,
    severity: routineSignals.length > 0 ? 'routine' : 'non_critical_or_unqualified',
    matchedSignals: [],
    routineSignals,
    reason:
      routineSignals.length > 0
        ? `routine_request:${routineSignals.join(',')}`
        : 'no_store_stopping_outage_confirmed'
  };
}

/**
 * Calcula dinamicamente o próximo dia/horário de abertura do Suporte Humano X-Point (`09:00` BRT):
 * - Domingo é SEMPRE fechado (`dayOfWeek === 0` nunca abre).
 * - Quando `requireFullTeam === true` (usado para agendar retorno de chamados NÃO-emergenciais durante plantões de 1 técnico),
 *   busca o próximo dia útil regular (Seg–Sex não feriado) às `09:00`.
 * - Quando `requireFullTeam === false` (padrão fora do expediente), busca o próximo dia em que o suporte abre às `09:00`
 *   (Seg–Sex, Sábado plantão `09:00–20:00` ou Feriado não-domingo plantão `09:00–20:00`).
 */
export function resolveNextSupportOpeningInfo(
  nowInput = new Date(),
  customHolidays = [],
  { requireFullTeam = false, botSettings = null, companySettings = null } = {}
) {
  const startParts = getSuporteXPointBrtParts(nowInput);
  const baseMiddayUtcMs = Date.UTC(startParts.year, startParts.month - 1, startParts.day, 15, 0, 0);

  for (let dayOffset = 0; dayOffset <= 21; dayOffset++) {
    if (dayOffset === 0 && startParts.minutes >= 540) {
      continue;
    }

    const candDate = new Date(baseMiddayUtcMs + dayOffset * 86_400_000);
    const candParts = getSuporteXPointBrtParts(candDate);
    const holidayInfo = resolveSuporteXPointHolidayDetails(candParts, customHolidays, {
      botSettings,
      companySettings
    });

    // A X-Point NUNCA abre aos domingos (mesmo se coincidir com feriado)
    if (candParts.dayOfWeek === 0) {
      continue;
    }
    if (holidayInfo.closedAllDay) {
      continue;
    }

    const isSaturday = candParts.dayOfWeek === 6;
    const isReducedPlantao = isSaturday || holidayInfo.isHoliday;

    if (requireFullTeam && isReducedPlantao) {
      continue;
    }

    const prepDay = WEEKDAY_PREPOSITION_LABELS_PT[candParts.dayOfWeek] || 'no próximo dia útil';
    let label = '';

    if (dayOffset === 0) {
      label = 'hoje, no primeiro horário (às 09:00)';
    } else if (dayOffset === 1 && startParts.dayOfWeek === 0 && candParts.dayOfWeek === 1) {
      // No domingo, sempre explicita "na segunda-feira, no primeiro horário (às 09:00)"
      label = 'na segunda-feira, no primeiro horário (às 09:00)';
    } else if (dayOffset === 1) {
      label = 'amanhã, no primeiro horário (às 09:00)';
    } else if (dayOffset <= 6) {
      label = `${prepDay}, no primeiro horário (às 09:00)`;
    } else {
      label = `${prepDay} (${candParts.dateBr.slice(0, 5)}), no primeiro horário (às 09:00)`;
    }

    return {
      dayOffset,
      dateKey: candParts.dateKey,
      dateBr: candParts.dateBr,
      dayOfWeek: candParts.dayOfWeek,
      weekdayNamePt: candParts.weekdayNamePt,
      openingTime: '09:00',
      isHoliday: holidayInfo.isHoliday,
      holidayName: holidayInfo.holidayName,
      isSaturday,
      isReducedPlantao,
      label
    };
  }

  return {
    dayOffset: 1,
    dateKey: startParts.dateKey,
    dateBr: startParts.dateBr,
    dayOfWeek: 1,
    weekdayNamePt: 'Segunda-feira',
    openingTime: '09:00',
    isHoliday: false,
    holidayName: null,
    isSaturday: false,
    isReducedPlantao: false,
    label: 'na segunda-feira, no primeiro horário (às 09:00)'
  };
}

/**
 * Avalia de forma determinística a política completa de horário, feriado, plantão noturno,
 * domingo, sábado e permissão de transferência humana EXCLUSIVAMENTE para `Suporte X-Point`.
 */
export function evaluateSuporteXPointSchedulePolicy({
  instanceId = null,
  now = new Date(),
  inboundText = '',
  recentMessages = [],
  customHolidays = [],
  botSettings = null,
  companySettings = null
} = {}) {
  const cleanInstanceId = String(instanceId || '').trim();
  if (cleanInstanceId !== SUPORTE_XPOINT_INSTANCE_ID) {
    return {
      enabled: false,
      instanceId: cleanInstanceId || null
    };
  }

  const brt = getSuporteXPointBrtParts(now);
  const holidayDetails = resolveSuporteXPointHolidayDetails(brt, customHolidays, {
    botSettings,
    companySettings
  });
  const emergency = classifySupportEmergency({ inboundText, recentMessages });

  const nextGeneralOpening = resolveNextSupportOpeningInfo(now, customHolidays, {
    requireFullTeam: false,
    botSettings,
    companySettings
  });
  const nextFullTeamOpening = resolveNextSupportOpeningInfo(now, customHolidays, {
    requireFullTeam: true,
    botSettings,
    companySettings
  });

  let shiftMode = SUPORTE_SHIFT_MODES.WEEKDAY_FULL_TEAM;
  let transferPolicy = 'STANDARD';
  let allowHumanTransfer = true;
  let availableTechnicians = 'FULL_TEAM';
  let shiftSummaryPt = '';

  const { dayOfWeek, minutes } = brt;

  // 1. DOMINGO (Dia Inteiro — Fechado, zero suporte humano mesmo se coincidir com feriado)
  if (dayOfWeek === 0) {
    shiftMode = SUPORTE_SHIFT_MODES.SUNDAY_CLOSED_NO_HUMAN;
    transferPolicy = 'BLOCKED_SUNDAY';
    allowHumanTransfer = false;
    availableTechnicians = 0;
    shiftSummaryPt = 'Domingo (X-Point fechada o dia todo — zero suporte técnico humano)';
  }
  // 2. FERIADOS (que não caem no domingo): 09:00 às 20:00 com 1 técnico (apenas emergência real); fora disso 0 humanos
  else if (holidayDetails.isHoliday && !holidayDetails.closedAllDay) {
    if (minutes >= 540 && minutes < 1200) {
      shiftMode = SUPORTE_SHIFT_MODES.HOLIDAY_SINGLE_TECH_EMERGENCY_ONLY;
      transferPolicy = 'EMERGENCY_ONLY';
      allowHumanTransfer = Boolean(emergency.isCriticalEmergency);
      availableTechnicians = 1;
      shiftSummaryPt = `Plantão de Feriado (${holidayDetails.holidayName}) das 09:00 às 20:00 — apenas 1 técnico disponível exclusivamente para emergências críticas`;
    } else {
      shiftMode = SUPORTE_SHIFT_MODES.HOLIDAY_OFF_HOURS_NO_HUMAN;
      transferPolicy = 'BLOCKED_NO_HUMAN';
      allowHumanTransfer = false;
      availableTechnicians = 0;
      shiftSummaryPt = `Feriado fora do horário reduzido (${holidayDetails.holidayName}, expediente humano encerra às 20:00) — nenhum técnico disponível agora`;
    }
  }
  // Recesso integral explícito (`closedAllDay: true` em customHolidays)
  else if (holidayDetails.isHoliday && holidayDetails.closedAllDay) {
    shiftMode = SUPORTE_SHIFT_MODES.HOLIDAY_OFF_HOURS_NO_HUMAN;
    transferPolicy = 'BLOCKED_NO_HUMAN';
    allowHumanTransfer = false;
    availableTechnicians = 0;
    shiftSummaryPt = `Recesso/Feriado (${holidayDetails.holidayName}) — nenhum técnico humano disponível hoje`;
  }
  // 3. SÁBADO (não feriado): 09:00 às 20:00 com 1 técnico (apenas emergência real); < 09:00 ou >= 20:00 sem humano (retorno segunda 09:00)
  else if (dayOfWeek === 6) {
    if (minutes >= 540 && minutes < 1200) {
      shiftMode = SUPORTE_SHIFT_MODES.SATURDAY_SINGLE_TECH_EMERGENCY_ONLY;
      transferPolicy = 'EMERGENCY_ONLY';
      allowHumanTransfer = Boolean(emergency.isCriticalEmergency);
      availableTechnicians = 1;
      shiftSummaryPt = 'Plantão de Sábado das 09:00 às 20:00 — apenas 1 técnico disponível exclusivamente para emergências críticas';
    } else {
      shiftMode = SUPORTE_SHIFT_MODES.OFF_HOURS_NO_HUMAN;
      transferPolicy = 'BLOCKED_NO_HUMAN';
      allowHumanTransfer = false;
      availableTechnicians = 0;
      shiftSummaryPt = 'Fora do horário de plantão de Sábado (09:00 às 20:00; domingo fechado) — nenhum técnico humano disponível agora';
    }
  }
  // 4. SEGUNDA A SEXTA (dias úteis normais)
  else if (minutes >= 540 && minutes < 1050) {
    shiftMode = SUPORTE_SHIFT_MODES.WEEKDAY_FULL_TEAM;
    transferPolicy = 'STANDARD';
    allowHumanTransfer = true;
    availableTechnicians = 'FULL_TEAM';
    shiftSummaryPt = 'Expediente Normal (Segunda a Sexta, 09:00 às 17:30) — time completo de suporte disponível';
  } else if (minutes >= 1050 && minutes < 1080) {
    shiftMode = SUPORTE_SHIFT_MODES.SHIFT_TRANSITION;
    transferPolicy = 'BLOCKED_TRANSITION';
    allowHumanTransfer = false;
    availableTechnicians = 0;
    shiftSummaryPt = 'Transição de Turno (17:30 às 18:00) — turno diurno encerrado às 17:30 e plantão noturno emergencial inicia às 18:00';
  } else if (minutes >= 1080 && minutes < 1290) {
    shiftMode = SUPORTE_SHIFT_MODES.NIGHT_SINGLE_TECH_EMERGENCY_ONLY;
    transferPolicy = 'EMERGENCY_ONLY';
    allowHumanTransfer = Boolean(emergency.isCriticalEmergency);
    availableTechnicians = 1;
    shiftSummaryPt = 'Plantão Noturno (18:00 às 21:30) — apenas 1 técnico disponível exclusivamente para emergências críticas';
  } else {
    shiftMode = SUPORTE_SHIFT_MODES.OFF_HOURS_NO_HUMAN;
    transferPolicy = 'BLOCKED_NO_HUMAN';
    allowHumanTransfer = false;
    availableTechnicians = 0;
    shiftSummaryPt = 'Fora do Expediente Humano (21:30 às 09:00) — nenhum técnico humano disponível neste horário';
  }

  // Para demandas NÃO-emergenciais bloqueadas durante plantão de 1 técnico (noturno/sábado/feriado) ou transição,
  // o agendamento do chamado aponta para o próximo dia útil com equipe completa às 09:00.
  // Para fora de horário total (21:30–09:00, domingo, feriado pós-20h, sábado pós-20h), aponta para a próxima abertura às 09:00.
  const useFullTeamForCallback =
    transferPolicy === 'EMERGENCY_ONLY' ||
    (shiftMode === SUPORTE_SHIFT_MODES.SHIFT_TRANSITION && !emergency.isCriticalEmergency);

  const callbackOpeningInfo = useFullTeamForCallback ? nextFullTeamOpening : nextGeneralOpening;

  return {
    enabled: true,
    instanceId: SUPORTE_XPOINT_INSTANCE_ID,
    timezone: SAO_PAULO_TIMEZONE,
    brt,
    isHoliday: holidayDetails.isHoliday,
    holidayName: holidayDetails.holidayName,
    holidayType: holidayDetails.holidayType,
    shiftMode,
    transferPolicy,
    allowHumanTransfer,
    availableTechnicians,
    shiftSummaryPt,
    isCriticalEmergency: emergency.isCriticalEmergency,
    emergencyClassification: emergency,
    nextOpeningInfo: nextGeneralOpening,
    nextOpeningLabel: nextGeneralOpening.label,
    nextFullTeamOpeningInfo: nextFullTeamOpening,
    nextFullTeamOpeningLabel: nextFullTeamOpening.label,
    callbackOpeningInfo,
    callbackOpeningLabel: callbackOpeningInfo.label
  };
}

/**
 * Gera o bloco dinâmico e soberano de prompt injetado em `agent.js` exclusivamente para `Suporte X-Point`.
 */
export function buildSuporteXPointSchedulePromptBlock(policyEvaluation) {
  if (!policyEvaluation || policyEvaluation.enabled !== true) {
    return '';
  }

  const {
    brt,
    isHoliday,
    holidayName,
    shiftMode,
    transferPolicy,
    allowHumanTransfer,
    shiftSummaryPt,
    isCriticalEmergency,
    nextOpeningLabel,
    callbackOpeningLabel
  } = policyEvaluation;

  const holidayBadge = isHoliday ? ` — FERIADO (${holidayName})` : '';
  let currentWindowDirective = '';

  if (shiftMode === SUPORTE_SHIFT_MODES.WEEKDAY_FULL_TEAM) {
    currentWindowDirective =
      `- ✅ JANELA ATUAL (${shiftMode} — TRANSFERÊNCIA HUMANA PERMITIDA QUANDO NECESSÁRIO):\n` +
      `  • Estamos no expediente completo da equipe técnica (09:00 às 17:30).\n` +
      `  • Sempre tente destravar o cliente imediatamente em N1 usando a Base RAG com passos curtos e objetivos.\n` +
      `  • Caso o passo N1 não resolva, o procedimento exija intervenção remota N2 via RustDesk ou o cliente peça atendimento humano, colete de forma enxuta *Nome Fantasia/CNPJ da loja*, *equipamento/erro* e *ID do RustDesk* e acione \`Escalar_humano\`.`;
  } else if (transferPolicy === 'EMERGENCY_ONLY' && allowHumanTransfer) {
    currentWindowDirective =
      `- 🚨 JANELA ATUAL (${shiftMode} — 1 ÚNICO TÉCNICO DE PLANTÃO | EMERGÊNCIA CRÍTICA DETECTADA -> TRANSFERÊNCIA AUTORIZADA SE N1 NÃO DESTRAVAR):\n` +
      `  • Neste momento temos **APENAS 1 TÉCNICO** de plantão e o relato do cliente indica **emergência crítica de operação parada**.\n` +
      `  • Entregue imediatamente os primeiros passos rápidos N1 da Base RAG para tentar destravar já; se exigir acesso remoto N2 ou o cliente já informou os dados/ID do RustDesk sem solução N1, você ESTÁ AUTORIZADA a acionar \`Escalar_humano\` para o técnico plantonista.`;
  } else if (transferPolicy === 'EMERGENCY_ONLY' && !allowHumanTransfer) {
    currentWindowDirective =
      `- ⛔ JANELA ATUAL (${shiftMode} — 1 ÚNICO TÉCNICO DE PLANTÃO | DEMANDA NÃO-EMERGENCIAL -> TRANSFERÊNCIA HUMANA BLOQUEADA!):\n` +
      `  • Neste horário contamos com **APENAS 1 TÉCNICO de plantão**, dedicado **EXCLUSIVAMENTE a emergências reais e críticas de loja/caixa/servidor 100% parados**.\n` +
      `  • **PROIBIDO chamar \`Escalar_humano\` e PROIBIDO dizer que vai transferir para um atendente/técnico agora!**\n` +
      `  • Resolva e oriente o cliente ao máximo via Base RAG + IA. Se o caso realmente depender de ação humana não emergencial (ou se o cliente pediu técnico humano sem relatar parada crítica da loja), explique com cordialidade que neste horário o plantão opera com apenas 1 técnico exclusivo para emergências críticas, **registre o chamado técnico** (coletando Nome Fantasia/CNPJ da loja e resumo da demanda) e informe que nossa equipe entrará em contato **${callbackOpeningLabel}** (deixando claro que, caso a loja/caixa esteja 100% parada sem vender agora, basta descrever o bloqueio crítico por aqui).`;
  } else if (shiftMode === SUPORTE_SHIFT_MODES.SHIFT_TRANSITION) {
    currentWindowDirective =
      `- ⛔ JANELA ATUAL (${shiftMode} — TRANSIÇÃO 17:30 ÀS 18:00 -> TRANSFERÊNCIA IMEDIATA BLOQUEADA!):\n` +
      `  • O expediente diurno encerrou às **17:30** e as transferências do plantão noturno emergencial (1 técnico) iniciam às **18:00**.\n` +
      `  • **PROIBIDO chamar \`Escalar_humano\` ou dizer que está transferindo agora!**\n` +
      `  • Oriente imediatamente o cliente com o passo a passo da Base RAG. Se for emergência crítica de loja parada que não destravar em N1, adiante a coleta de *Nome Fantasia/CNPJ da loja*, *erro* e *ID do RustDesk* e informe que o técnico do plantão noturno assume a partir das **18:00** (para casos não emergenciais, informe abertura de chamado para **${callbackOpeningLabel}**).`;
  } else if (shiftMode === SUPORTE_SHIFT_MODES.SUNDAY_CLOSED_NO_HUMAN) {
    currentWindowDirective =
      `- ⛔ JANELA ATUAL (${shiftMode} — DOMINGO FECHADO O DIA INTEIRO -> ZERO SUPORTE HUMANO!):\n` +
      `  • **A X-Point NÃO abre aos domingos e NÃO há nenhum técnico humano disponível em nenhum horário hoje.**\n` +
      `  • **É TERMINANTEMENTE PROIBIDO chamar \`Escalar_humano\` ou prometer transferir/chamar um técnico ou atendente!**\n` +
      `  • Assuma 100% do atendimento tentando ajudar e destravar o cliente ao máximo com a Base RAG + IA. **Em último caso** (somente se não for possível resolver sem intervenção técnica humana ou se o cliente pedir um técnico), avise com transparência que aos domingos não há expediente técnico humano, confirme que **abriu/registrou um chamado técnico** (coletando *Nome Fantasia ou CNPJ da loja* e resumo/foto do problema) e informe que nossa equipe entrará em contato **${nextOpeningLabel}**.`;
  } else {
    currentWindowDirective =
      `- ⛔ JANELA ATUAL (${shiftMode} — FORA DO EXPEDIENTE HUMANO -> ZERO TÉCNICO DISPONÍVEL AGORA!):\n` +
      `  • **NÃO há nenhum técnico humano disponível neste horário** (${shiftSummaryPt}).\n` +
      `  • **É TERMINANTEMENTE PROIBIDO chamar \`Escalar_humano\` ou dizer que vai transferir/chamar um técnico ou atendente agora!**\n` +
      `  • Ajude o cliente ao máximo tentando resolver o problema sozinha com a Base RAG + IA. **Em último caso** (quando depender obrigatoriamente de acesso remoto/intervenção humana ou o cliente pedir atendente), avise com transparência que neste horário não há técnico disponível, confirme que **registrou um chamado técnico** (coletando *Nome Fantasia ou CNPJ da loja* e resumo/print do problema) e informe que um técnico entrará em contato **${nextOpeningLabel}**.`;
  }

  return (
    `\n\n### 🕒 [POLÍTICA SOBERANA DE HORÁRIO, PLANTÃO E TRANSFERÊNCIA HUMANA — SUPORTE X-POINT] ###\n` +
    `(PRECEDÊNCIA SOBERANA ABSOLUTA: Ignore qualquer horário comercial antigo ou divergente; vale EXCLUSIVAMENTE a grade oficial abaixo!)\n` +
    `- Horário de Brasília Agora: **${brt.hhmm}** (${brt.weekdayNamePt}, ${brt.dateBr}${holidayBadge})\n` +
    `- Modo Operacional do Turno: \`${shiftMode}\` (${shiftSummaryPt})\n` +
    `- Triagem de Emergência Crítica nesta Sessão: **${isCriticalEmergency ? 'SIM (Operação/Caixa/Servidor crítico)' : 'NÃO (Demanda rotineira ou sem parada crítica confirmada)'}**\n` +
    `- Permissão de Transferência Humana (\`Escalar_humano\`) Neste Exato Minuto: **${allowHumanTransfer ? 'PERMITIDA' : 'ESTRITAMENTE BLOQUEADA'}**\n` +
    `- Grade Oficial Vigente do Suporte Técnico X-Point (Horário de Brasília):\n` +
    `  • **Autoatendimento Técnico IA (Luna N1 via Base RAG):** Ativo **24h por dia, 7 dias por semana**.\n` +
    `  • **Segunda a Sexta (exceto feriados):** **09:00 às 17:30** com time completo (transferência normal quando necessário) | **17:30 às 18:00** transição de turno (sem transferência) | **18:00 às 21:30** plantão noturno limitado com **apenas 1 técnico** (transferência SOMENTE para emergência real e crítica de loja/caixa/servidor parado) | **21:30 às 09:00** sem técnico humano disponível.\n` +
    `  • **Sábados (exceto feriados):** **09:00 às 20:00** plantão reduzido com **apenas 1 técnico** (transferência SOMENTE para emergência real e crítica); após **20:00** sem técnico humano (retorno na segunda-feira às 09:00).\n` +
    `  • **Domingos:** **Fechado o dia inteiro** — zero suporte técnico humano (100% autoatendimento IA + registro de chamado para segunda-feira no primeiro horário às 09:00).\n` +
    `  • **Feriados:** **09:00 às 20:00** horário reduzido com **apenas 1 técnico** (transferência SOMENTE para emergência real e crítica); antes das 09:00 ou após **20:00** sem técnico humano.\n` +
    `${currentWindowDirective}\n`
  );
}

/**
 * Reforço curto pós-RAG para garantir que nenhum fragmento antigo ou correção anterior
 * sobreponha a janela de horário real avaliada neste turno em `Suporte X-Point`.
 */
export function buildSuporteXPointPostRagOverrideBlock(policyEvaluation) {
  if (!policyEvaluation || policyEvaluation.enabled !== true) {
    return '';
  }
  if (policyEvaluation.allowHumanTransfer) {
    return (
      `\n\n⚠️ [PRECEDÊNCIA SOBERANA DE HORÁRIO SUPORTE X-POINT (${policyEvaluation.brt.hhmm} BRT — ${policyEvaluation.shiftMode})]:\n` +
      `Transferência humana (\`Escalar_humano\`) está **PERMITIDA** neste turno caso o autoatendimento N1 da Base RAG não resolva ou exija acesso remoto N2 via RustDesk.\n`
    );
  }
  return (
    `\n\n⚠️ [PRECEDÊNCIA SOBERANA DE HORÁRIO SUPORTE X-POINT (${policyEvaluation.brt.hhmm} BRT — ${policyEvaluation.shiftMode}) SOBRE QUALQUER TRECHO RAG OU CORREÇÃO ACIMA]:\n` +
    `Transferência humana (\`Escalar_humano\`) está **ESTRITAMENTE BLOQUEADA** neste momento (${policyEvaluation.shiftSummaryPt}). ` +
    `JAMAIS diga que vai transferir ou chamar um técnico/atendente agora; resolva ao máximo via Base RAG + IA e, em último caso, confirme registro de chamado técnico para retorno **${policyEvaluation.callbackOpeningLabel}**!\n`
  );
}

const BRACKET_TRANSFER_TAG_RE =
  /\[{1,2}\s*(?:TRANSFERIR(?:_[A-Z0-9_]+)?|ESCALAR_HUMANO|HANDOFF(?:_[A-Z0-9_]+)?)\s*\]{1,2}/gi;

const NEGATED_TRANSFER_CLAUSE_RE =
  /\b(?:n[aã]o\s+(?:posso|consigo|podemos|conseguimos|h[aá]|temos|existe)|imposs[ií]vel|sem\s+(?:como|t[eé]cnico\s+para|atendente\s+para))\b[\s\S]{0,45}\b(?:transferir|encaminhar|chamar\s+(?:um\s+)?(?:t[eé]cnico|atendente|humano)|escalar)\b/i;

const EXTERNAL_VENDOR_TICKET_RE =
  /\bchamado(?:\s+t[eé]cnico)?\s+(?:l[aá]\s+)?(?:na|junto\s+[àa]|com\s+a)\s+(?:pay-?go|stone|rede|sefaz|ifood|99food|integradora)\b/i;

const FUTURE_SCHEDULED_CALLBACK_GUARD_RE =
  /\b(?:primeiro\s+hor[aá]rio|às\s+09:00|as\s+09:00|09h00?|amanh[aã]|segunda-feira|ter[cç]a-feira|quarta-feira|quinta-feira|sexta-feira|pr[oó]ximo\s+dia\s+[uú]til)\b/i;

const IMMEDIATE_NOW_MARKER_RE =
  /\b(?:agora(?:\s+mesmo)?|em\s+(?:alguns\s+)?(?:instantes|minutos)|j[aá]\s+(?:chamei|transferi|encaminhei|acionei|passei)|acabei\s+de\s+(?:chamar|transferir|encaminhar|acionar|passar))\b/i;

const IMMEDIATE_HUMAN_TRANSFER_PROMISE_SENTENCE_RE =
  /\b(?:(?:vou|estou|acabei\s+de|j[aá])\s+(?:te\s+)?(?:transferir|transferindo|encaminhar|encaminhando|passar|passando)(?:\s+(?:seu\s+(?:caso|atendimento)|voc[eê]|a\s+conversa))?(?:\s+para\s+(?:o|a|um|uma|nosso|nossa)?\s*(?:t[eé]cnic[oa]|atendente|analista|humano|especialista|plantonista|pessoa(?:\s+respons[aá]vel)?|algu[eé]m(?:\s+da\s+(?:nossa\s+)?equipe)?|equipe|suporte(?:\s+n2|\s+humano|\s+t[eé]cnico)?|operador))?|(?:vou|estou|acabei\s+de)\s+(?:chamar|chamando|acionar|acionando|pedir\s+para)\s+(?:agora\s+)?(?:uma?\s+pessoa(?:\s+respons[aá]vel)?|algu[eé]m(?:\s+da\s+(?:nossa\s+)?equipe(?:\s+t[eé]cnica|\s+de\s+suporte)?)?|(?:um|uma|o|a|nosso|nossa)\s*(?:t[eé]cnic[oa]|atendente|analista|humano|especialista|plantonista|equipe(?:\s+t[eé]cnica|\s+humana|\s+de\s+suporte)?|operador|suporte(?:\s+humano|\s+n2|\s+t[eé]cnico)?))|(?:j[aá]\s+)?(?:chamei|transferi|encaminhei|acionei|passei)\s+(?:agora\s+)?(?:seu\s+(?:atendimento|caso)|a\s+conversa|voc[eê]|nossa\s+equipe(?:\s+t[eé]cnica|\s+humana|\s+de\s+suporte)?|o\s+suporte(?:\s+n2|\s+humano|\s+t[eé]cnico)?|uma?\s+pessoa(?:\s+respons[aá]vel)?|algu[eé]m(?:\s+da\s+(?:nossa\s+)?equipe(?:\s+t[eé]cnica|\s+de\s+suporte)?)?|(?:um|uma|o|a|nosso|nossa)\s*(?:t[eé]cnic[oa]|atendente|analista|especialista|plantonista))|(?:um|uma|nosso|nossa|algu[eé]m)\s+(?:de\s+nossos\s+|da\s+(?:nossa\s+)?equipe\s+)?(?:t[eé]cnic[oa]|atendente|analista|especialista|plantonista|pessoa(?:\s+respons[aá]vel)?)s?(?:\s+da\s+(?:nossa\s+)?equipe(?:\s+t[eé]cnica|\s+de\s+suporte)?)?\s+(?:j[aá]\s+)?(?:vai|ir[aá])\s+(?:te\s+atender|continuar|assumir|entrar\s+na\s+conversa|entrar\s+em\s+contato(?:\s+agora(?:\s+mesmo)?)?|acessar(?:\s+(?:seu|o)\s+(?:rust\s*desk|computador|servidor)|(?:\s+agora|\s+em\s+(?:alguns\s+)?(?:instantes|minutos)))))\b/i;

const SCHEDULED_CALLBACK_COMMITMENT_IN_RESPONSE_RE =
  /\b(?:registrei|abrimos|abri|deixei\s+registrado|anotei|agendei|abrir(?:ei)?)\b[\s\S]{0,80}\b(?:chamado(?:\s+t[eé]cnico)?|atendimento|retorno)\b[\s\S]{0,140}\b(?:primeiro\s+hor[aá]rio|09:00|09h)\b|\b(?:primeiro\s+hor[aá]rio|às\s+09:00|as\s+09:00)\b[\s\S]{0,90}\b(?:entrar[aá]\s+em\s+contato|retornar[aá]|auxiliar)\b/i;

const CLIENT_EXPLICIT_HUMAN_OR_N2_REQUEST_RE =
  /\b(?:falar\s+com\s+(?:um\s+)?(?:t[eé]cnico|atendente|humano|analista|pessoa|suporte\s+humano)|quero\s+(?:um\s+)?(?:t[eé]cnico|atendente|humano)|preciso\s+que\s+(?:um\s+)?t[eé]cnico|acess(?:e|ar)\s+(?:meu\s+|o\s+)?rust\s*desk|rust\s*desk\s*[:#-]?\s*\d[\d\s]{7,13})\b/i;

function isImmediateHumanTransferPromiseSentence(sentence = '') {
  const s = String(sentence || '').trim();
  if (!s) return false;
  if (NEGATED_TRANSFER_CLAUSE_RE.test(s)) return false;
  if (FUTURE_SCHEDULED_CALLBACK_GUARD_RE.test(s) && !IMMEDIATE_NOW_MARKER_RE.test(s)) {
    return false;
  }
  return IMMEDIATE_HUMAN_TRANSFER_PROMISE_SENTENCE_RE.test(s);
}

export function detectImmediateHumanTransferPromise(text = '') {
  const raw = String(text || '').trim();
  if (!raw) return false;

  const paragraphs = raw.split(/\n+/);
  for (const para of paragraphs) {
    const sentences = para.split(/(?<=[.!?])\s+/);
    for (const sentence of sentences) {
      if (isImmediateHumanTransferPromiseSentence(sentence)) {
        return true;
      }
    }
  }
  return false;
}

function buildTruthfulScheduledTicketFallbackText(policyEvaluation) {
  const { shiftMode, transferPolicy, isCriticalEmergency, nextOpeningLabel, callbackOpeningLabel } =
    policyEvaluation;

  if (shiftMode === SUPORTE_SHIFT_MODES.SUNDAY_CLOSED_NO_HUMAN) {
    return (
      `Aos domingos não temos expediente técnico humano na X-Point, mas já deixei seu *chamado técnico registrado* para nossa equipe entrar em contato *${nextOpeningLabel}*. ` +
      `Se ainda não enviou, me informe por aqui o *Nome Fantasia ou CNPJ da loja* e um resumo ou foto do problema para já deixarmos tudo adiantado! 🛠️`
    );
  }

  if (shiftMode === SUPORTE_SHIFT_MODES.SHIFT_TRANSITION) {
    if (isCriticalEmergency) {
      return (
        `Nosso turno diurno encerrou às *17:30* e o técnico do plantão noturno emergencial assume às *18:00*. ` +
        `Já deixei seu *chamado crítico registrado* — me confirme por aqui o *Nome Fantasia ou CNPJ da loja*, o erro exibido e o *ID do RustDesk* para atendimento prioritário a partir das 18:00! 🛠️`
      );
    }
    return (
      `Nosso expediente técnico diurno encerrou às *17:30* (das 18:00 às 21:30 opera apenas 1 técnico dedicado exclusivamente a emergências críticas de loja parada). ` +
      `Já deixei seu *chamado técnico registrado* para nossa equipe retornar *${callbackOpeningLabel}*. Me confirme o *Nome Fantasia ou CNPJ da loja* e o resumo da solicitação para deixarmos tudo pronto! 🛠️`
    );
  }

  if (transferPolicy === 'EMERGENCY_ONLY') {
    return (
      `Neste horário atuamos em plantão reduzido com *apenas 1 técnico* dedicado exclusivamente a emergências críticas de operação parada. ` +
      `Já deixei seu *chamado técnico registrado* para nossa equipe entrar em contato *${callbackOpeningLabel}*. ` +
      `Me confirme por aqui o *Nome Fantasia ou CNPJ da loja* e os detalhes da solicitação para adiantarmos (e caso sua loja ou caixa esteja 100% parada sem conseguir vender agora, descreva o bloqueio crítico por aqui)! 🛠️`
    );
  }

  return (
    `Neste horário não há técnico humano disponível no suporte, mas já deixei seu *chamado técnico registrado* para um técnico entrar em contato *${nextOpeningLabel}*. ` +
    `Se ainda não informou, me envie o *Nome Fantasia ou CNPJ da loja* e os detalhes ou foto do erro para já deixarmos tudo adiantado! 🛠️`
  );
}

function stripHallucinatedTransferSentences(cleanText, policyEvaluation) {
  const paragraphs = String(cleanText || '')
    .split(/\n{2,}/)
    .map((para) => {
      const sentences = para
        .split(/(?<=[.!?])\s+/)
        .map((s) => s.trim())
        .filter(Boolean)
        .filter((s) => !isImmediateHumanTransferPromiseSentence(s));
      return sentences.join(' ').trim();
    })
    .filter(Boolean);

  const commitmentParagraph = buildTruthfulScheduledTicketFallbackText(policyEvaluation);
  if (paragraphs.length === 0) {
    return commitmentParagraph;
  }

  const preservedBody = paragraphs.join('\n\n');
  if (SCHEDULED_CALLBACK_COMMITMENT_IN_RESPONSE_RE.test(preservedBody)) {
    return preservedBody;
  }
  return `${preservedBody}\n\n${commitmentParagraph}`;
}

function buildScheduledCallbackCrmNotePayload({
  policyEvaluation,
  inboundText = '',
  blockedReason = '',
  escalationMotivo = '',
  escalationDifficulty = ''
}) {
  const { brt, shiftMode, shiftSummaryPt, callbackOpeningLabel, nextOpeningLabel, isCriticalEmergency } =
    policyEvaluation;
  const effectiveReturnLabel = callbackOpeningLabel || nextOpeningLabel;

  return {
    category: 'support_scheduled_callback',
    headerTag: '🗓️ [CHAMADO TÉCNICO AGENDADO — FORA DA JANELA DE TRANSFERÊNCIA HUMANA]',
    title: `Chamado Técnico Agendado p/ Retorno (${effectiveReturnLabel})`,
    difficulty:
      escalationDifficulty ||
      `Cliente solicitou suporte técnico N2 / atendimento humano fora da janela disponível (${shiftSummaryPt} — ${brt.weekdayNamePt} às ${brt.hhmm} BRT).`,
    technicalReason: [
      `Modo=${shiftMode}`,
      `EmergenciaCritica=${isCriticalEmergency ? 'SIM' : 'NAO'}`,
      escalationMotivo ? `MotivoIA="${escalationMotivo}"` : '',
      blockedReason ? `Guardrail=${blockedReason}` : ''
    ]
      .filter(Boolean)
      .join(' | '),
    escalationReason: `Entrar em contato com o cliente ${effectiveReturnLabel} para dar sequência ao atendimento técnico (conferir Loja/CNPJ, erro relatado e ID RustDesk na conversa).`,
    actionTaken:
      'Transferência imediata bloqueada pela política de horário do Suporte X-Point; IA mantida ativa e cliente avisado com transparência sobre o retorno agendado.',
    clientLastMessage: String(inboundText || '').trim()
  };
}

/**
 * Guardrail pós-LLM & pós-Tool para `Suporte X-Point`:
 * - Retorna sem alteração para qualquer outra caixa (`!policyEvaluation?.enabled`).
 * - Quando `allowHumanTransfer === false`:
 *   1. Bloqueia qualquer `requestedHumanTransfer` / pausa de IA;
 *   2. Remove tags `[TRANSFERIR...]` / `[ESCALAR_HUMANO]` e reescreve qualquer promessa alucinada de
 *      transferência imediata ("vou te transferir agora para um técnico/atendente") em um compromisso
 *      transparente de abertura de chamado técnico para `callbackOpeningLabel` / `nextOpeningLabel`,
 *      preservando orientações N1 válidas anteriores;
 *   3. Sinaliza `shouldRecordScheduledCallbackNote: true` com payload estruturado para `recordAiCrmInternalNote`
 *      sempre que ocorrer tentativa de escalonamento ou abertura de chamado técnico fora do expediente humano.
 */
export function enforceSuporteXPointTransferGuardrail({
  responseText = '',
  policyEvaluation = null,
  requestedHumanTransfer = false,
  inboundText = '',
  escalationMotivo = '',
  escalationDifficulty = ''
} = {}) {
  const rawText = typeof responseText === 'string' ? responseText : '';

  if (!policyEvaluation || policyEvaluation.enabled !== true) {
    return {
      blockedTransfer: false,
      allowHumanTransfer: true,
      effectiveHumanTransfer: Boolean(requestedHumanTransfer),
      responseText: rawText,
      wasRewritten: false,
      shouldRecordScheduledCallbackNote: false,
      scheduledCallbackNote: null
    };
  }

  BRACKET_TRANSFER_TAG_RE.lastIndex = 0;
  const detectedTagTransfer = BRACKET_TRANSFER_TAG_RE.test(rawText);
  BRACKET_TRANSFER_TAG_RE.lastIndex = 0;
  const tagStrippedText = rawText
    .replace(BRACKET_TRANSFER_TAG_RE, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  const detectedTextTransferPromise = detectImmediateHumanTransferPromise(tagStrippedText);

  if (policyEvaluation.allowHumanTransfer) {
    return {
      blockedTransfer: false,
      allowHumanTransfer: true,
      effectiveHumanTransfer: Boolean(
        requestedHumanTransfer || detectedTagTransfer || detectedTextTransferPromise
      ),
      responseText: tagStrippedText,
      wasRewritten: detectedTagTransfer && tagStrippedText !== rawText.trim(),
      shouldRecordScheduledCallbackNote: false,
      scheduledCallbackNote: null
    };
  }

  // `allowHumanTransfer === false`: bloqueio soberano de transferência humana e pausa da IA
  const blockedTransfer = Boolean(
    requestedHumanTransfer || detectedTagTransfer || detectedTextTransferPromise
  );

  let finalSafeText = tagStrippedText;
  let wasRewritten = false;

  if (detectedTextTransferPromise || (detectedTagTransfer && !finalSafeText)) {
    finalSafeText = stripHallucinatedTransferSentences(tagStrippedText, policyEvaluation);
    wasRewritten = true;
  } else if (detectedTagTransfer && tagStrippedText !== rawText.trim()) {
    wasRewritten = true;
  }

  const isExternalVendorOnly =
    !blockedTransfer &&
    EXTERNAL_VENDOR_TICKET_RE.test(finalSafeText) &&
    !/\bprimeiro\s+hor[aá]rio|09:00\b/i.test(finalSafeText);

  const responseCommittedScheduledTicket =
    !isExternalVendorOnly && SCHEDULED_CALLBACK_COMMITMENT_IN_RESPONSE_RE.test(finalSafeText);

  const clientExplicitlyAskedHumanOrN2 =
    !isExternalVendorOnly && CLIENT_EXPLICIT_HUMAN_OR_N2_REQUEST_RE.test(String(inboundText || ''));

  const shouldRecordScheduledCallbackNote = Boolean(
    blockedTransfer || responseCommittedScheduledTicket || clientExplicitlyAskedHumanOrN2
  );

  const blockedReason = [
    requestedHumanTransfer ? 'tool_escalar_humano_blocked' : '',
    detectedTagTransfer ? 'transfer_tag_stripped' : '',
    detectedTextTransferPromise ? 'hallucinated_transfer_rewritten' : '',
    !blockedTransfer && responseCommittedScheduledTicket ? 'ai_committed_scheduled_ticket' : '',
    !blockedTransfer && !responseCommittedScheduledTicket && clientExplicitlyAskedHumanOrN2
      ? 'client_requested_human_off_hours'
      : ''
  ]
    .filter(Boolean)
    .join(',');

  return {
    blockedTransfer,
    allowHumanTransfer: false,
    effectiveHumanTransfer: false,
    responseText: finalSafeText,
    wasRewritten,
    shouldRecordScheduledCallbackNote,
    scheduledCallbackNote: shouldRecordScheduledCallbackNote
      ? buildScheduledCallbackCrmNotePayload({
          policyEvaluation,
          inboundText,
          blockedReason,
          escalationMotivo,
          escalationDifficulty
        })
      : null
  };
}
