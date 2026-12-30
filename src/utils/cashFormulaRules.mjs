/**
 * Regras configuráveis da "Fórmula 1" de normalização PDV e classificação de extratos OFX.
 */

import { FILE_PASSWORD_RULE_PREFIX, formatSavedPasswordLabel } from './cashFilePasswordHelper.mjs';
import { normalizePosTerminalCode, POS_NICKNAME_RULE_PREFIX } from './cashPosTerminalHelper.mjs';

export const OPERATIONAL_DAY_CUTOFF_SEC = 5 * 3600; // 05:00:00: < 05h pertence ao dia anterior; >= 05h pertence ao dia atual
export const UTC_NIGHT_CUTOFF_SEC = 21 * 3600; // 21:00:00: virada contábil UTC-3 em terminais C6 Pay

export const DEFAULT_FORMULA_CONFIG = Object.freeze({
  amountToleranceCents: 1,
  ofxPixDedupWindowSec: 15 * 60,
  swapWindowSec: 2 * 60 * 60,
  splitWindowSec: 3 * 60 * 60,
  exactMatchWindowSec: 4 * 60 * 60,
  businessOpenHourSec: 8 * 3600,
  businessCloseHourSec: 23 * 3600 + 59 * 60,
  midnightRolloverSec: null,
  nonPdvOfxKeywords: ['LOCASERV', 'TRANSFERENCIA ENTRE CONTAS', 'MESMA TITULARIDADE'],
  settlementOfxKeywords: [
    'PAYGO',
    'ANTECIP.',
    'ANTECIPACAO',
    'CART. DEBIT',
    'CART. CRED',
    'REDE ',
    'CIELO',
    'GETNET',
    'STONE',
    'PAGSEGURO',
    'C6PAY',
    'C6 PAY'
  ],
  adminRules: [],
  savedFilePasswords: [],
  terminalNicknames: {}
});

/**
 * Resolve o limite máximo (exclusivo) de extensão da madrugada em D+1.
 * Ponto base oficial: 05:00:00 (< 05h pertence ao dia anterior; >= 05h pertence ao dia atual).
 */
export function resolveOperationalRolloverCutoffSec({
  businessOpenHourSec = 8 * 3600,
  midnightRolloverSec = null
} = {}) {
  const openSec = Number.isFinite(Number(businessOpenHourSec))
    ? Math.max(0, Math.min(23 * 3600 + 59 * 60, Math.round(Number(businessOpenHourSec))))
    : 8 * 3600;
  if (openSec === 0) return 0;
  const maxCeiling = Math.min(OPERATIONAL_DAY_CUTOFF_SEC, openSec);
  if (
    midnightRolloverSec !== null &&
    midnightRolloverSec !== undefined &&
    midnightRolloverSec !== '' &&
    Number.isFinite(Number(midnightRolloverSec))
  ) {
    return Math.min(maxCeiling, Math.max(0, Math.round(Number(midnightRolloverSec))));
  }
  return maxCeiling;
}

/**
 * Determina se um relatório C6 Pay/EDI com apenas 2 datas (D e D+1) representa apenas virada
 * do mesmo dia (madrugada < 05h ou virada UTC >= 21h) ou se já contém vendas reais diurnas de D+1.
 */
export function isAcquirerSingleDayVirada({
  rows = [],
  dateCounts,
  expectedNextDay = ''
} = {}) {
  const sorted = dateCounts instanceof Map ? [...dateCounts.entries()].sort((a, b) => b[1] - a[1]) : [];
  if (sorted.length <= 1) return true;
  const totalDatedRows = sorted.reduce((s, [, c]) => s + Number(c || 0), 0);
  if (
    sorted.length !== 2 ||
    sorted[1][0] !== expectedNextDay ||
    sorted[1][1] > Math.max(5, Math.floor(totalDatedRows * 0.25))
  ) {
    return false;
  }
  const hasDaytimeNextDayRow = (Array.isArray(rows) ? rows : []).some((r) => {
    if (!r || r.dateStr !== expectedNextDay) return false;
    const rowHasTime = r.hasTime !== undefined ? Boolean(r.hasTime) : Boolean(r.timeStr);
    if (!rowHasTime) return false;
    const sec = Number(r.secondsOfDay || 0);
    return sec >= OPERATIONAL_DAY_CUTOFF_SEC && sec < UTC_NIGHT_CUTOFF_SEC;
  });
  return !hasDaytimeNextDayRow;
}

/**
 * Verifica estritamente se uma transação carimbada em D+1 decorre da virada UTC das 21h00 BRT
 * dentro de um relatório diário (21:00:00..23:59:59 de D+1), nunca puxando turnos diurnos (>= 05h e < 21h).
 */
export function isC6PayUtcNightShiftRow({
  reportSingleDay = '',
  dateStr = '',
  hasTime = true,
  secondsOfDay = 0
} = {}) {
  if (!reportSingleDay || !dateStr || !hasTime) return false;
  const m = String(reportSingleDay).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return false;
  const nextDt = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + 1))
    .toISOString()
    .slice(0, 10);
  return dateStr === nextDt && Number(secondsOfDay || 0) >= UTC_NIGHT_CUTOFF_SEC;
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function normalizeAsciiUpper(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toUpperCase();
}

/**
 * Mescla regras padrão com regras persistidas por empresa no Supabase.
 */
export function mergeCompanyFormulaRules(customRules = []) {
  const config = {
    ...DEFAULT_FORMULA_CONFIG,
    nonPdvOfxKeywords: [...DEFAULT_FORMULA_CONFIG.nonPdvOfxKeywords],
    settlementOfxKeywords: [...DEFAULT_FORMULA_CONFIG.settlementOfxKeywords],
    adminRules: [...DEFAULT_FORMULA_CONFIG.adminRules],
    savedFilePasswords: [...DEFAULT_FORMULA_CONFIG.savedFilePasswords],
    terminalNicknames: { ...(DEFAULT_FORMULA_CONFIG.terminalNicknames || {}) }
  };

  if (!Array.isArray(customRules)) return config;

  const seenNumericSettings = new Set();
  for (const rule of customRules) {
    if (!rule || rule.is_active === false) continue;
    const type = String(rule.rule_type || '').trim();
    const pattern = String(rule.pattern || '').trim();
    const targetValue = String(rule.target_value || '').trim();
    if (!pattern) continue;

    if (type === 'normalize_admin' && targetValue) {
      config.adminRules.unshift({
        pattern: normalizeAsciiUpper(pattern),
        category: targetValue.toLowerCase(),
        subType: rule.sub_type ? String(rule.sub_type).toLowerCase() : undefined
      });
    } else if (type === 'ignore_ofx_memo') {
      const upper = normalizeAsciiUpper(pattern);
      if (targetValue === 'liquidacao_maquininha') {
        if (!config.settlementOfxKeywords.includes(upper)) config.settlementOfxKeywords.push(upper);
      } else {
        if (!config.nonPdvOfxKeywords.includes(upper)) config.nonPdvOfxKeywords.push(upper);
      }
    } else if (type === 'terminal_affinity' && targetValue) {
      const cleanRaw = pattern.startsWith(POS_NICKNAME_RULE_PREFIX)
        ? pattern.slice(POS_NICKNAME_RULE_PREFIX.length)
        : pattern;
      const cleanCode = normalizePosTerminalCode(cleanRaw);
      if (cleanCode) {
        config.terminalNicknames[cleanCode] = String(targetValue).trim();
      }
    } else if (type === 'engine_setting' && targetValue) {
      if (pattern.startsWith(FILE_PASSWORD_RULE_PREFIX)) {
        const key = pattern.slice(FILE_PASSWORD_RULE_PREFIX.length);
        config.savedFilePasswords.push({
          pattern,
          key,
          label: formatSavedPasswordLabel(key, rule.notes || ''),
          password: targetValue,
          ruleId: rule.id
        });
        continue;
      }
      const NUMERIC_SETTINGS = new Set([
        'amountToleranceCents',
        'ofxPixDedupWindowSec',
        'swapWindowSec',
        'splitWindowSec',
        'exactMatchWindowSec',
        'businessOpenHourSec',
        'businessCloseHourSec',
        'midnightRolloverSec'
      ]);
      const num = Number(targetValue);
      if (NUMERIC_SETTINGS.has(pattern) && Number.isFinite(num) && num >= 0 && !seenNumericSettings.has(pattern)) {
        seenNumericSettings.add(pattern);
        config[pattern] = Math.round(num);
      }
    }
  }

  return config;
}

function hasVoucherPaymentToken(textUpper) {
  return (
    textUpper.includes('VOUCHER') ||
    textUpper.includes('REFEICAO') ||
    textUpper.includes('ALIMENTACAO') ||
    textUpper.includes('SODEXO') ||
    textUpper.includes('ALELO') ||
    textUpper.includes('TICKET') ||
    textUpper.includes('PLUXEE') ||
    textUpper.includes('VEROCARD') ||
    /\bVR\b/.test(textUpper) ||
    /\bBEN\b/.test(textUpper)
  );
}

function hasCardPaymentToken(textUpper) {
  return (
    textUpper.includes('CARTAO') ||
    textUpper.includes('CREDITO') ||
    textUpper.includes('CREDIT') ||
    textUpper.includes('DEBITO') ||
    textUpper.includes('DEBIT') ||
    textUpper.includes('ELECTRON') ||
    textUpper.includes('MAESTRO') ||
    textUpper.includes('VISA') ||
    textUpper.includes('MASTER') ||
    textUpper.includes('ELO') ||
    textUpper.includes('REDE') ||
    textUpper.includes('CABAL') ||
    textUpper.includes('HIPER') ||
    textUpper.includes('AMEX') ||
    textUpper.includes('DINERS')
  );
}

export function inferCardSubType(adminOrCombined) {
  const adminUpper = normalizeAsciiUpper(adminOrCombined);
  if (adminUpper.includes('DEBIT') || adminUpper.includes('ELECTRON') || adminUpper.includes('MAESTRO')) {
    return 'debito';
  }
  if (hasVoucherPaymentToken(adminUpper)) {
    return 'voucher';
  }
  if (
    adminUpper.includes('CREDIT') ||
    adminUpper.includes('ELO') ||
    adminUpper.includes('VISA') ||
    adminUpper.includes('MASTER') ||
    adminUpper.includes('AMEX') ||
    adminUpper.includes('HIPER') ||
    adminUpper.includes('CABAL') ||
    adminUpper.includes('DINERS')
  ) {
    return 'credito';
  }
  return 'cartao';
}

/**
 * Normaliza Forma Pagto + Administradora do PDV DataDivas para categoria unificada da Fórmula 1.
 */
export function normalizePdvPayment(formaPagto, administradora, config = DEFAULT_FORMULA_CONFIG) {
  const forma = normalizeAsciiUpper(formaPagto);
  const admin = normalizeAsciiUpper(administradora);
  const combined = `${forma} ${admin}`.trim();

  // 1. Regras customizadas da empresa têm precedência máxima
  for (const rule of config.adminRules || []) {
    if (rule.pattern && (admin.includes(rule.pattern) || forma.includes(rule.pattern) || combined.includes(rule.pattern))) {
      return {
        category: rule.category,
        subType: rule.subType || (rule.category === 'cartao' ? inferCardSubType(combined) : rule.category),
        matchedRule: `custom:${rule.pattern}`
      };
    }
  }

  // 2. Regras base do DataDivas
  if (forma.includes('DINHEIRO')) {
    return { category: 'dinheiro', subType: 'dinheiro', matchedRule: 'default:dinheiro' };
  }
  if (forma.includes('PENDENTE') || admin.includes('PENDENTE')) {
    return { category: 'pendente', subType: 'nota_pendente', matchedRule: 'default:pendente' };
  }
  if (forma.includes('CONSUMO INTERNO') || admin.includes('CONSUMO INTERNO')) {
    return { category: 'outros', subType: 'consumo_interno', matchedRule: 'default:consumo_interno' };
  }
  if (forma.includes('SEM BANDEIRA') || admin.includes('SEM BANDEIRA')) {
    return { category: 'outros', subType: 'sem_bandeira', matchedRule: 'default:sem_bandeira' };
  }
  if (admin.includes('IFOOD') || forma.includes('IFOOD')) {
    return { category: 'ifood', subType: 'ifood', matchedRule: 'default:ifood' };
  }

  // PIX frequentemente vem gravado dentro de Forma Pagto = CARTÃO no DataDivas
  if (admin.includes('PIX') || forma.includes('PIX')) {
    const subType = admin.includes('PAGO ONLINE')
      ? 'pago_online_pix'
      : admin.includes('C6')
        ? 'pix_c6'
        : 'pix_pdv';
    return { category: 'pix', subType, matchedRule: 'default:pix' };
  }

  if (
    hasVoucherPaymentToken(forma) ||
    hasVoucherPaymentToken(admin) ||
    hasCardPaymentToken(forma) ||
    hasCardPaymentToken(admin)
  ) {
    const subType = inferCardSubType(combined);
    return {
      category: 'cartao',
      subType,
      matchedRule: subType === 'voucher' ? 'default:voucher' : 'default:cartao'
    };
  }

  return { category: 'outros', subType: 'outros', matchedRule: 'default:fallback' };
}

/**
 * Classifica créditos de extratos OFX separando Pix de clientes, liquidações de adquirentes e transferências não-PDV.
 */
export function classifyOfxCredit(memo, refnum, _amountCents, config = DEFAULT_FORMULA_CONFIG) {
  const memoUpper = normalizeAsciiUpper(memo);
  const refTrim = String(refnum || '').trim();

  for (const kw of config.settlementOfxKeywords || []) {
    if (kw && memoUpper.includes(normalizeAsciiUpper(kw))) {
      return 'liquidacao_maquininha';
    }
  }

  for (const kw of config.nonPdvOfxKeywords || []) {
    if (kw && memoUpper.includes(normalizeAsciiUpper(kw))) {
      return 'credito_nao_pdv';
    }
  }

  if (memoUpper.includes('PIX') || UUID_REGEX.test(refTrim)) {
    return 'pix_cliente';
  }

  return 'credito_nao_pdv';
}

const OFX_ORIGIN_PREFIX_RE =
  /^(?:PIX\s+(?:QR\s+CODE\s+)?(?:RECEBIDO|ENVIADO)|TRANSFERENCIA\s+(?:PIX\s+)?RECEBIDA|CREDITO\s+PIX|TED\s+RECEBIDA|DOC\s+RECEBIDO)\s*(?:DE\s+|-\s*|:?\s*)?/i;
const CORPORATE_TRANSFER_NAME_RE =
  /\b(LTDA|EIRELI|EPP|S\/A|HOLDING|CONSTRUCOES|EMPREENDIMENTOS|MARKETING|LOGISTICA|COMERCIO|CONSULTORIA|SOLUCOES|CONTABILIDADE|DISTRIBUIDORA)\b/i;
const INTERNAL_TRANSFER_NAME_RE =
  /\b(X[\s-]?POINT|TRANSFERENCIA\s+ENTRE|MESMA\s+TITULARIDADE|APORTE|SOCIO|PROPRIA\s+CONTA)\b/i;

/**
 * Extrai o nome/origem limpo de uma descrição de extrato OFX (ex.: "Pix recebido de X POINT ST" -> "X POINT ST")
 * para uso automático como regra permanente `ignore_ofx_memo` na Fórmula 1.
 */
function cleanOfxMemoBase(description) {
  return normalizeAsciiUpper(description)
    .replace(/\(\s*CONFIRMADO\s+C6\s+PAY\s*\)/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Extrai apenas o nome/origem limpo de uma descrição de extrato OFX (ex.: "Pix recebido de X POINT ST" -> "X POINT ST")
 * para exibição amigável nos cartões e badges.
 */
export function extractOfxOriginPattern(description) {
  const clean = cleanOfxMemoBase(description);
  if (!clean) return '';

  const stripped = clean.replace(OFX_ORIGIN_PREFIX_RE, '').replace(/^[-:\s]+/, '').trim();
  const candidate = stripped.length >= 3 && stripped !== 'PIX' && stripped !== 'TRANSFERENCIA'
    ? stripped
    : clean;
  return candidate.slice(0, 60).trim();
}

/**
 * Extrai o padrão seguro de regra `ignore_ofx_memo`: quando se trata de transferência direta
 * ("PIX RECEBIDO DE ..."), preserva o prefixo para não bloquear compras via QR Code do mesmo pagador
 * ("PIX QR CODE RECEBIDO DE ...").
 */
export function extractOfxRulePattern(description) {
  const clean = cleanOfxMemoBase(description);
  if (!clean) return '';
  if (/^PIX\s+RECEBIDO\s+DE\s+\S+/i.test(clean)) {
    return clean.slice(0, 80).trim();
  }
  return extractOfxOriginPattern(clean);
}

/**
 * Avalia se um crédito OFX em sobra tem forte perfil de transferência entre contas / empresa / Não-PDV
 * (ex.: CNPJ LTDA, grupo/sócio ou valor alto sem venda correspondente no PDV).
 */
export function evaluateNonPdvTransferCandidate(
  item,
  { openSystemAmounts = [], avgTicketCents = 0, companyTerms = [] } = {}
) {
  const source = String(item?.source || '').toLowerCase();
  if (source !== 'ofx') {
    return { isLikelyTransfer: false, score: 0, reasons: [], suggestedPattern: '' };
  }

  const amountCents = Math.round(Number(item?.amountCents || 0));
  const desc = String(item?.description || item?.memo || '');
  const originPattern = extractOfxOriginPattern(desc);
  const upperDesc = normalizeAsciiUpper(desc);
  const reasons = [];
  let score = 0;

  if (CORPORATE_TRANSFER_NAME_RE.test(upperDesc)) {
    score += 3;
    reasons.push('Razão social / CNPJ (perfil empresarial PJ)');
  }

  const normalizedCompanyTerms = (Array.isArray(companyTerms) ? companyTerms : [])
    .map((t) => normalizeAsciiUpper(t))
    .filter((t) => t.length >= 4);
  const matchesCompany =
    INTERNAL_TRANSFER_NAME_RE.test(upperDesc) ||
    normalizedCompanyTerms.some((term) => upperDesc.includes(term));

  if (matchesCompany) {
    score += 3;
    reasons.push('Mesma organização / transferência entre contas');
  }

  const hasExactPdvMatch = (Array.isArray(openSystemAmounts) ? openSystemAmounts : []).some(
    (amt) => Math.abs(Number(amt || 0) - amountCents) <= 10
  );
  const baseTicket = Math.max(4000, Math.round(Number(avgTicketCents || 0) || 5500));
  if (!hasExactPdvMatch && amountCents >= Math.max(15000, baseTicket * 3)) {
    score += 2;
    reasons.push('Valor acima do ticket médio sem venda equivalente no PDV');
  }
  if (!hasExactPdvMatch && amountCents >= 50000) {
    score += 1;
  }

  return {
    isLikelyTransfer: score >= 3,
    score,
    reasons,
    suggestedPattern: originPattern
  };
}

/**
 * Formata segundos do dia (0..86399) para HH:MM:SS em formato 24h.
 */
export function formatSecondsToTimeStr(seconds) {
  const total = ((Math.round(Number(seconds || 0)) % 86400) + 86400) % 86400;
  const hh = String(Math.floor(total / 3600)).padStart(2, '0');
  const mm = String(Math.floor((total % 3600) / 60)).padStart(2, '0');
  const ss = String(total % 60).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

function parseRawHourMinuteSec(timeStr, fallbackSec = 0) {
  const m = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(String(timeStr || '').trim());
  if (m) {
    const hh = Number(m[1]);
    const mm = Number(m[2]);
    const ss = Number(m[3] || 0);
    if (hh >= 0 && hh <= 23 && mm >= 0 && mm <= 59 && ss >= 0 && ss <= 59) {
      return { hour: hh, sec: hh * 3600 + mm * 60 + ss, valid: true };
    }
  }
  const cleanSec = Number(fallbackSec);
  if (Number.isFinite(cleanSec) && cleanSec >= 0 && cleanSec < 86400) {
    return { hour: Math.floor(cleanSec / 3600), sec: Math.round(cleanSec), valid: Boolean(timeStr) };
  }
  return { hour: -1, sec: 0, valid: false };
}

/**
 * Normaliza horários exportados pelo portal da Rede em relógio de 12h (01:00:00..12:59:59 sem AM/PM)
 * para o formato padrão 24h (13:00:00..23:59:59), preservando `rawTimeStr` e `rawSecondsOfDay`.
 *
 * Regras de segurança:
 * 1. Se qualquer linha do arquivo já possuir hora 00 ou 13..23, o arquivo já está em 24h (nada é alterado).
 * 2. Dentro de cada data, reconstrói a ordem cronológica real (via progressão de NSU de mesmo comprimento
 *    e posição do meio-dia 12:xx no CSV decrescente padrão da Rede): tudo que ocorre cronologicamente após
 *    12:xx PM (ou após virada 08..11 AM -> 01..11 PM) com hora 01..11 recebe +12h (13:00..23:59).
 * 3. Para terminais ligados apenas à tarde (ex.: 02:13..04:56 sem linha 12:xx no próprio CSV) ou à noite,
 *    usa o contexto de vendas 24h do PDV (`pdvRows`) e a janela vespertina (01:00..05:59) para converter com precisão.
 */
export function normalizeRede12hRows(rows = [], { pdvRows = null, targetEndDate = '' } = {}) {
  if (!Array.isArray(rows) || rows.length === 0) return [];

  const meta = rows.map((row, idx) => {
    const rawTimeStr = String(row?.rawTimeStr || row?.metadata?.rawTimeStr || row?.timeStr || '').trim();
    const rawSecCandidate =
      row?.rawSecondsOfDay !== undefined
        ? Number(row.rawSecondsOfDay)
        : row?.metadata?.rawSecondsOfDay !== undefined
          ? Number(row.metadata.rawSecondsOfDay)
          : Number(row?.secondsOfDay || 0);
    const parsed = row?.hasTime === false ? { hour: -1, sec: 0, valid: false } : parseRawHourMinuteSec(rawTimeStr, rawSecCandidate);
    const nsuDigits = String(row?.nsu || row?.metadata?.nsu || '').trim().replace(/\D/g, '');
    return {
      idx,
      row,
      rawTimeStr,
      rawSec: parsed.sec,
      hour: parsed.hour,
      valid: parsed.valid,
      dateStr: String(row?.dateStr || '').trim(),
      nsuDigits: nsuDigits.length >= 5 ? nsuDigits : ''
    };
  });

  // Se o arquivo já contém qualquer hora explícita de 24h (00:xx ou 13:xx..23:xx), preserva formato 24h nativo
  const hasExplicit24h = meta.some((m) => m.valid && (m.hour === 0 || m.hour >= 13));
  if (hasExplicit24h) {
    return rows.map((r) => ({ ...r }));
  }

  const hasPdvContext = Array.isArray(pdvRows) && pdvRows.length > 0;
  const pdvItems = hasPdvContext
    ? pdvRows
        .filter((p) => p && Number(p.amountCents || 0) >= 0 && (p.timeStr || Number.isFinite(Number(p.secondsOfDay))))
        .map((p) => ({
          dateStr: String(p.dateStr || '').trim(),
          sec: Number(p.secondsOfDay || 0),
          hour: Math.floor(Number(p.secondsOfDay || 0) / 3600),
          amountCents: Number(p.amountCents || 0)
        }))
    : [];

  const shiftFlags = new Array(rows.length).fill(0); // 0 = manter, +1 = somar 12h (PM), -1 = subtrair 12h (12:xx AM -> 00:xx)

  const indicesByDate = new Map();
  for (const m of meta) {
    if (!m.valid || m.hour < 1 || m.hour > 12) continue;
    const key = m.dateStr || '_nodate_';
    if (!indicesByDate.has(key)) indicesByDate.set(key, []);
    indicesByDate.get(key).push(m.idx);
  }

  for (const [dateKey, groupIndices] of indicesByDate.entries()) {
    // Determina se o CSV está em ordem decrescente (mais recente no topo, padrão Rede) ou crescente
    let descNsuVotes = 0;
    let ascNsuVotes = 0;
    const nsuByLen = new Map();
    for (const idx of groupIndices) {
      const d = meta[idx].nsuDigits;
      if (!d) continue;
      const len = d.length;
      if (!nsuByLen.has(len)) nsuByLen.set(len, []);
      nsuByLen.get(len).push({ pos: idx, val: Number(d) });
    }
    for (const list of nsuByLen.values()) {
      for (let i = 0; i + 1 < list.length; i++) {
        if (list[i].val > list[i + 1].val) descNsuVotes += 1;
        else if (list[i].val < list[i + 1].val) ascNsuVotes += 1;
      }
    }

    let isNewestFirst = true;
    if (descNsuVotes !== ascNsuVotes) {
      isNewestFirst = descNsuVotes > ascNsuVotes;
    } else {
      const firstNoonPos = groupIndices.findIndex((idx) => meta[idx].hour === 12);
      const firstEarlyAfternoonPos = groupIndices.findIndex((idx) => meta[idx].hour >= 1 && meta[idx].hour <= 5);
      if (firstNoonPos !== -1 && firstEarlyAfternoonPos !== -1) {
        isNewestFirst = firstEarlyAfternoonPos < firstNoonPos;
      } else if (groupIndices.length >= 2) {
        const firstSec = meta[groupIndices[0]].rawSec;
        const lastSec = meta[groupIndices[groupIndices.length - 1]].rawSec;
        if (firstSec !== lastSec) {
          isNewestFirst = firstSec > lastSec;
        }
      }
    }

    const chronoIndices = isNewestFirst ? [...groupIndices].reverse() : [...groupIndices];

    // Passo A: Caminhada cronológica (antigo -> recente) detectando passagem pelo meio-dia (12:xx PM) ou virada 08..11 AM -> 01..11 PM
    let seenMorning8to11 = false;
    let enteredAfternoonPm = false;
    let lastChronoHour = -1;

    for (let c = 0; c < chronoIndices.length; c++) {
      const idx = chronoIndices[c];
      const h = meta[idx].hour;

      if (h === 12) {
        // Verifica se este 12:xx é meia-noite (12:xx AM) seguido mais tarde por manhã 08..11 antes de 01..05
        let followedByMorningBeforeAfternoon = false;
        if (!seenMorning8to11 && !enteredAfternoonPm) {
          for (let k = c + 1; k < chronoIndices.length; k++) {
            const hk = meta[chronoIndices[k]].hour;
            if (hk >= 8 && hk <= 11) {
              followedByMorningBeforeAfternoon = true;
              break;
            }
            if (hk >= 1 && hk <= 5) break;
          }
        }
        if (followedByMorningBeforeAfternoon) {
          shiftFlags[idx] = -1; // 12:xx AM -> 00:xx
        } else {
          enteredAfternoonPm = true; // 12:xx PM (meio-dia) -> próximos 01..11 são PM (+12h)
        }
      } else if (enteredAfternoonPm) {
        if (h >= 1 && h <= 11) {
          shiftFlags[idx] = 1;
        }
      } else {
        if (seenMorning8to11 && h >= 1 && h <= 11 && lastChronoHour >= 8 && h < lastChronoHour) {
          // Virada direta de manhã (ex: 11:45 AM) para tarde (ex: 01:10 PM) sem venda às 12:xx
          enteredAfternoonPm = true;
          shiftFlags[idx] = 1;
        } else if (h >= 8 && h <= 11) {
          seenMorning8to11 = true;
        }
      }

      lastChronoHour = h;
    }

    // Passo B: Desambiguação para terminais ligados apenas à tarde (01:00..05:59 sem 12:xx) ou noite (06:00..11:59 c/ contexto PDV)
    const isAfterTargetEnd = Boolean(targetEndDate && mDateFilterRequired(dateKey) && dateKey > targetEndDate);
    const lateEveningPdvOnTargetEnd = isAfterTargetEnd
      ? pdvItems.filter((p) => p.dateStr === targetEndDate && p.sec >= 21 * 3600)
      : [];
    const pdvForDate = pdvItems.filter((p) => !mDateFilterRequired(dateKey) || !p.dateStr || p.dateStr === dateKey);
    const effectivePdvPool = pdvForDate.length > 0 ? pdvForDate : isAfterTargetEnd ? [] : pdvItems;
    const hasPdvMadrugada1to5 = effectivePdvPool.some((p) => p.hour >= 1 && p.hour <= 5);
    const allGroupIn1to5 = groupIndices.every((idx) => meta[idx].hour >= 1 && meta[idx].hour <= 5);

    for (const idx of groupIndices) {
      if (shiftFlags[idx] !== 0) continue;
      const m = meta[idx];

      if (m.hour >= 1 && m.hour <= 5) {
        const amt = Number(m.row?.amountCents || 0);
        const matchesLateEveningRollover =
          isAfterTargetEnd &&
          m.hour <= 3 &&
          amt > 0 &&
          lateEveningPdvOnTargetEnd.some((p) => Math.abs(p.amountCents - amt) <= 15);
        if (matchesLateEveningRollover) {
          continue;
        }
        if (effectivePdvPool.length > 0) {
          const hasAfternoonPdv = effectivePdvPool.some((p) => Math.abs(p.sec - (m.rawSec + 43200)) <= 3 * 3600);
          if (!hasPdvMadrugada1to5 && (hasAfternoonPdv || effectivePdvPool.every((p) => p.hour >= 6))) {
            shiftFlags[idx] = 1;
          }
        } else if (allGroupIn1to5 || enteredAfternoonPm) {
          // Arquivo standalone da Rede contendo apenas 01:00..05:59 (tarde 13:00..17:59 em 12h)
          shiftFlags[idx] = 1;
        }
      } else if (m.hour >= 6 && m.hour <= 11 && effectivePdvPool.length > 0) {
        const amt = Number(m.row?.amountCents || 0);
        const exactAm = amt > 0 && effectivePdvPool.some((p) => Math.abs(p.amountCents - amt) <= 15 && Math.abs(p.sec - m.rawSec) <= 3600);
        const exactPm = amt > 0 && effectivePdvPool.some((p) => Math.abs(p.amountCents - amt) <= 15 && Math.abs(p.sec - (m.rawSec + 43200)) <= 3600);
        if (exactPm && !exactAm) {
          shiftFlags[idx] = 1;
        } else if (!exactAm) {
          const nearAm = effectivePdvPool.some((p) => Math.abs(p.sec - m.rawSec) <= 5400);
          const nearPm = effectivePdvPool.some((p) => Math.abs(p.sec - (m.rawSec + 43200)) <= 5400);
          if (nearPm && !nearAm) {
            shiftFlags[idx] = 1;
          }
        }
      }
    }
  }

  return meta.map((m, idx) => {
    const flag = shiftFlags[idx];
    if (!m.valid || flag === 0) {
      return {
        ...m.row,
        ...(m.row?.rawTimeStr ? { rawTimeStr: m.row.rawTimeStr } : {}),
        ...(m.row?.rawSecondsOfDay !== undefined ? { rawSecondsOfDay: m.row.rawSecondsOfDay } : {})
      };
    }
    const newSec = flag === 1 ? m.rawSec + 43200 : Math.max(0, m.rawSec - 43200);
    const newTimeStr = formatSecondsToTimeStr(newSec);
    return {
      ...m.row,
      rawTimeStr: m.rawTimeStr,
      rawSecondsOfDay: m.rawSec,
      timeStr: newTimeStr,
      secondsOfDay: newSec,
      rede12hNormalized: true
    };
  });
}

function mDateFilterRequired(dateKey) {
  return Boolean(dateKey && dateKey !== '_nodate_');
}
