/**
 * Regras configuráveis da "Fórmula 1" de normalização PDV e classificação de extratos OFX.
 */

import { FILE_PASSWORD_RULE_PREFIX, formatSavedPasswordLabel } from './cashFilePasswordHelper.mjs';
import { normalizePosTerminalCode, POS_NICKNAME_RULE_PREFIX } from './cashPosTerminalHelper.mjs';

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

function inferCardSubType(adminUpper) {
  if (adminUpper.includes('DEBIT') || adminUpper.includes('ELECTRON') || adminUpper.includes('MAESTRO')) {
    return 'debito';
  }
  if (
    adminUpper.includes('VOUCHER') ||
    adminUpper.includes('REFEICAO') ||
    adminUpper.includes('ALIMENTACAO') ||
    adminUpper.includes('SODEXO') ||
    adminUpper.includes('ALELO') ||
    adminUpper.includes('TICKET') ||
    adminUpper.includes('PLUXEE') ||
    adminUpper.includes('VR ')
  ) {
    return 'voucher';
  }
  if (adminUpper.includes('CREDIT') || adminUpper.includes('ELO') || adminUpper.includes('VISA') || adminUpper.includes('MASTER') || adminUpper.includes('AMEX') || adminUpper.includes('HIPER')) {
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
        subType: rule.subType || (rule.category === 'cartao' ? inferCardSubType(admin) : rule.category),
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

  if (forma.includes('CARTAO') || admin.includes('CREDITO') || admin.includes('DEBITO') || admin.includes('ELECTRON') || admin.includes('VISA') || admin.includes('MASTER') || admin.includes('ELO') || admin.includes('REDE')) {
    return { category: 'cartao', subType: inferCardSubType(admin || forma), matchedRule: 'default:cartao' };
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
