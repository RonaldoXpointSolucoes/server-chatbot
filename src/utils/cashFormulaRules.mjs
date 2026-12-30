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
