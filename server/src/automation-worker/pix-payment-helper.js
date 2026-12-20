/**
 * Helpers for GastroFood/MercadoPago/C6 PIX generation (`PixCardapioService/IniciarTransacao`),
 * LGPD Zero-CPF policy enforcement, and BCB EMVCo BRCode CRC16 / Static Pix generation.
 */
import StructuredLogger, { SUBSYSTEMS } from '../telemetry/StructuredLogger.js';

export const GASTROFOOD_STOREFRONT_FALLBACK_CPF = '28227828060';
export const GASTROFOOD_STOREFRONT_FALLBACK_EMAIL = 'comercial@xpointsolucoes.com.br';

export const GLOBAL_ZERO_CPF_GUARDRAIL =
  'PRIVACIDADE & LGPD (REGRA INVIOLÁVEL — ZERO CPF): CPF é um dado sensível. NUNCA, sob nenhuma hipótese, peça ou solicite o número de CPF ao cliente (nem para pagamento Pix, nem para cadastro, cotação, frete ou pedido), mesmo que algum documento antigo da base RAG mencione CPF.';

export function sanitizeTaxDocument(raw) {
  return String(raw || '').replace(/\D/g, '');
}

/**
 * Validates Brazilian CPF (11 digits with mod-11 check digits).
 */
export function isValidCpf(raw) {
  const cpf = sanitizeTaxDocument(raw);
  if (cpf.length !== 11 || /^(\d)\1{10}$/.test(cpf)) return false;

  const calcDigit = (sliceLen) => {
    let sum = 0;
    for (let i = 0; i < sliceLen; i++) {
      sum += Number(cpf[i]) * (sliceLen + 1 - i);
    }
    const mod = (sum * 10) % 11;
    return mod === 10 ? 0 : mod;
  };

  return calcDigit(9) === Number(cpf[9]) && calcDigit(10) === Number(cpf[10]);
}

/**
 * Validates Brazilian CNPJ (14 digits with weighted mod-11 check digits).
 */
export function isValidCnpj(raw) {
  const cnpj = sanitizeTaxDocument(raw);
  if (cnpj.length !== 14 || /^(\d)\1{13}$/.test(cnpj)) return false;

  const calcDigit = (weights, len) => {
    let sum = 0;
    for (let i = 0; i < len; i++) {
      sum += Number(cnpj[i]) * weights[i];
    }
    const rem = sum % 11;
    return rem < 2 ? 0 : 11 - rem;
  };

  const w1 = [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
  const w2 = [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
  return calcDigit(w1, 12) === Number(cnpj[12]) && calcDigit(w2, 13) === Number(cnpj[13]);
}

function splitFirstLastName(rawName) {
  const cleaned = String(rawName || '').trim().replace(/\s+/g, ' ');
  if (!cleaned || /^cliente(\s+simulador)?$/i.test(cleaned)) {
    return { firstName: 'Primeiro nome', lastName: 'Segundo nome' };
  }
  const parts = cleaned.split(' ').filter(Boolean);
  if (parts.length === 1) {
    return { firstName: parts[0].slice(0, 60), lastName: 'Cliente' };
  }
  return {
    firstName: parts[0].slice(0, 60),
    lastName: parts.slice(1).join(' ').slice(0, 80)
  };
}

function resolveValidEmail(candidateEmail, contactInfo) {
  const email = String(candidateEmail || contactInfo?.email || '').trim();
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return email;
  return GASTROFOOD_STOREFRONT_FALLBACK_EMAIL;
}

/**
 * Builds the `PixCardapioService/IniciarTransacao` body matching the official GastroFood web storefront
 * (`page-b416911099172fec.js`, `function H()`).
 *
 * LGPD Zero-CPF Policy: NEVER returns `{ ready: false }` or `precisa_cpf: true`.
 * When no valid CPF/CNPJ is already available, falls back automatically to the official storefront
 * mod-11 placeholder `{ type: 'CPF', number: '28227828060' }`, `description: 'Pagamento Cardapio Digital'`,
 * `payment_method_id: 'pix'`, and `email: 'comercial@xpointsolucoes.com.br'`.
 */
export function buildGastrofoodPixPayload({
  idPedido,
  storeId,
  transactionAmount,
  cpfPagador,
  nomePagador,
  emailPagador,
  orderCpf,
  validatedGastrofoodCpf,
  contactInfo,
  pixPayloadTemplate
} = {}) {
  let bodyObj = {
    APaymentData: {},
    AIdEstab: storeId || '6D0187D9-E905-4479-AB15-B908F0222607',
    AIdPedido: idPedido
  };

  if (pixPayloadTemplate) {
    try {
      const parsed = typeof pixPayloadTemplate === 'string'
        ? JSON.parse(pixPayloadTemplate)
        : pixPayloadTemplate;
      if (parsed && typeof parsed === 'object') {
        bodyObj = {
          ...parsed,
          APaymentData: (parsed.APaymentData && typeof parsed.APaymentData === 'object')
            ? { ...parsed.APaymentData }
            : {},
          AIdPedido: idPedido
        };
        if (storeId) bodyObj.AIdEstab = storeId;
      }
    } catch (_) {}
  }

  const existingTemplateDoc = bodyObj?.APaymentData?.payer?.identification?.number;
  const docCandidates = [
    cpfPagador,
    orderCpf,
    validatedGastrofoodCpf,
    contactInfo?.document_number,
    existingTemplateDoc
  ];

  let validDigits = '';
  let docType = '';
  let usedFallbackDocument = false;

  for (const cand of docCandidates) {
    const digits = sanitizeTaxDocument(cand);
    if (isValidCpf(digits)) {
      validDigits = digits;
      docType = 'CPF';
      break;
    }
    if (isValidCnpj(digits)) {
      validDigits = digits;
      docType = 'CNPJ';
      break;
    }
  }

  if (!validDigits) {
    validDigits = GASTROFOOD_STOREFRONT_FALLBACK_CPF;
    docType = 'CPF';
    usedFallbackDocument = true;
  }

  const { firstName, lastName } = splitFirstLastName(nomePagador || contactInfo?.name);
  const email = resolveValidEmail(emailPagador, contactInfo);
  const existingPayer = (bodyObj.APaymentData.payer && typeof bodyObj.APaymentData.payer === 'object')
    ? bodyObj.APaymentData.payer
    : {};

  const parsedAmount = Number(transactionAmount ?? bodyObj.APaymentData?.transaction_amount);
  const hasPositiveAmount = Number.isFinite(parsedAmount) && parsedAmount > 0;

  bodyObj.APaymentData = {
    ...bodyObj.APaymentData,
    ...(hasPositiveAmount ? { transaction_amount: Number(parsedAmount.toFixed(2)) } : {}),
    description: bodyObj.APaymentData.description || 'Pagamento Cardapio Digital',
    payment_method_id: bodyObj.APaymentData.payment_method_id || 'pix',
    payer: {
      ...existingPayer,
      first_name: existingPayer.first_name || firstName,
      last_name: existingPayer.last_name || lastName,
      email: existingPayer.email || email,
      identification: {
        type: docType,
        number: validDigits
      }
    }
  };

  return {
    ready: true,
    precisa_cpf: false,
    usedFallbackDocument,
    cpfDigits: validDigits,
    docType,
    bodyObj
  };
}

/**
 * Classifies HTTP/JSON errors returned by GastroFood `PixCardapioService/IniciarTransacao`
 * into actionable feedback for the AI assistant without EVER requesting customer CPF.
 */
export function classifyGastrofoodPixError(status, rawText, context = {}) {
  const raw = String(rawText || '');
  let detailMsg = raw;

  try {
    const parsed = JSON.parse(raw);
    detailMsg = String(parsed?.error?.message || parsed?.message || raw);
    try {
      const inner = JSON.parse(detailMsg);
      detailMsg = String(inner?.detail || inner?.title || detailMsg);
    } catch (_) {}
  } catch (_) {}

  StructuredLogger.error({
    subsystem: SUBSYSTEMS.PIX,
    code: 'GASTROFOOD_PIX_TRANSACTION_FAILED',
    message: `[PixPayment] Falha ao iniciar transação PIX automática no GastroFood (HTTP ${status}): ${detailMsg.slice(0, 180)}`,
    tenantId: context?.tenantId || null,
    conversationId: context?.conversationId || null,
    httpStatus: Number(status) || 500,
    details: {
      status,
      detail: detailMsg.slice(0, 300)
    }
  });

  return {
    sucesso: false,
    precisa_cpf: false,
    status_http: status,
    erro: `Erro técnico ao iniciar transação PIX automática (Status: ${status}${detailMsg ? `: ${detailMsg.slice(0, 180)}` : ''}). NUNCA solicite CPF ao cliente.`
  };
}

// ============================================================================
// BCB EMVCo BRCode CRC-16/CCITT-FALSE, Sanitization, Metadata & Static Builder
// ============================================================================

/**
 * Computes BCB Pix EMV CRC-16/CCITT-FALSE (`poly=0x1021`, `init=0xFFFF`, `xorOut=0x0000`)
 * over all UTF-8 bytes of `payloadUpTo6304` (from `000201` through and including `6304`).
 *
 * @param {string} payloadUpTo6304
 * @returns {string} 4-char uppercase hexadecimal CRC16 (e.g. "1814")
 */
export function computePixEmvCrc16(payloadUpTo6304) {
  const bytes = Buffer.from(String(payloadUpTo6304 || ''), 'utf8');
  let crc = 0xFFFF;

  for (let i = 0; i < bytes.length; i++) {
    crc ^= (bytes[i] << 8);
    for (let bit = 0; bit < 8; bit++) {
      if ((crc & 0x8000) !== 0) {
        crc = ((crc << 1) ^ 0x1021) & 0xFFFF;
      } else {
        crc = (crc << 1) & 0xFFFF;
      }
    }
  }

  return crc.toString(16).toUpperCase().padStart(4, '0');
}

/**
 * Verifies whether `emv` is a structurally valid BCB Pix EMV BRCode with valid trailing `6304XXXX` CRC16.
 *
 * @param {string} emv
 * @returns {boolean}
 */
export function verifyPixEmvCrc16(emv) {
  if (typeof emv !== 'string') return false;
  if (!emv.startsWith('000201') || emv.length < 35) return false;
  if (emv.slice(-8, -4) !== '6304') return false;

  const actualCrc = emv.slice(-4);
  if (!/^[0-9A-Fa-f]{4}$/.test(actualCrc)) return false;

  const expectedCrc = computePixEmvCrc16(emv.slice(0, -4));
  return expectedCrc === actualCrc.toUpperCase();
}

/**
 * Trims, strips accidental leading `https?://` or markdown backtick/quote wrappers around
 * `000201...6304XXXX`, normalizes the 4-char CRC hex to uppercase, and verifies CRC16.
 * Returns the clean EMV string if valid, or `''` when invalid (unless `allowInvalidCrc: true`).
 *
 * @param {string} raw
 * @param {{ allowInvalidCrc?: boolean }} [options]
 * @returns {string}
 */
export function sanitizePixEmvPayload(raw, { allowInvalidCrc = false } = {}) {
  if (!raw || typeof raw !== 'string') return '';

  let cleaned = raw
    .replace(/[\u200B-\u200D\uFEFF\u2060]/g, '')
    .trim();

  // Strip surrounding markdown code fences or quotes
  cleaned = cleaned
    .replace(/^```(?:[a-zA-Z0-9_-]+)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .replace(/^[`"']+|[`"']+$/g, '')
    .trim();

  // Strip accidental leading http(s):// directly before 000201
  cleaned = cleaned.replace(/^https?:\/\/(?=000201)/i, '');

  // If still embedded in surrounding text, extract the exact 000201...6304XXXX span
  if (!cleaned.startsWith('000201')) {
    const spanMatch = cleaned.match(/(?:https?:\/\/)?(000201[\x20-\x7E]{25,}?6304[0-9A-Fa-f]{4})(?![0-9A-Za-z])/i);
    if (!spanMatch) return '';
    cleaned = spanMatch[1];
  } else {
    const directMatch = cleaned.match(/^(000201[\x20-\x7E]{25,}?6304[0-9A-Fa-f]{4})(?![0-9A-Za-z])/);
    if (directMatch) {
      cleaned = directMatch[1];
    }
  }

  if (cleaned.length >= 35 && cleaned.slice(-8, -4) === '6304' && /^[0-9A-Fa-f]{4}$/.test(cleaned.slice(-4))) {
    cleaned = cleaned.slice(0, -4) + cleaned.slice(-4).toUpperCase();
  }

  if (!allowInvalidCrc && !verifyPixEmvCrc16(cleaned)) {
    return '';
  }

  return cleaned;
}

function parseEmvTlvMap(str) {
  const tags = {};
  if (typeof str !== 'string') return tags;
  let pos = 0;
  while (pos + 4 <= str.length) {
    const tag = str.slice(pos, pos + 2);
    const lenStr = str.slice(pos + 2, pos + 4);
    if (!/^\d{2}$/.test(tag) || !/^\d{2}$/.test(lenStr)) break;
    const len = Number(lenStr);
    if (pos + 4 + len > str.length) break;
    tags[tag] = str.slice(pos + 4, pos + 4 + len);
    pos += 4 + len;
    if (tag === '63') break;
  }
  return tags;
}

/**
 * Parses top-level and Tag-26/Tag-62 sub-TLV fields from a BCB Pix EMV BRCode.
 *
 * @param {string} emv
 */
export function parsePixEmvMetadata(emv) {
  const candidate = sanitizePixEmvPayload(emv, { allowInvalidCrc: true });
  if (!candidate) {
    return {
      valid: false,
      crcValid: false,
      pointOfInitiation: null,
      isDynamic: false,
      merchantName: null,
      merchantCity: null,
      amount: null,
      pixKey: null,
      locationUrl: null,
      txid: null,
      tags: {}
    };
  }

  const crcValid = verifyPixEmvCrc16(candidate);
  const tags = parseEmvTlvMap(candidate);
  const merchantAccountSubtags = tags['26'] ? parseEmvTlvMap(tags['26']) : {};
  const additionalDataSubtags = tags['62'] ? parseEmvTlvMap(tags['62']) : {};

  const pointOfInitiation = tags['01'] || null;
  const locationUrl = merchantAccountSubtags['25'] || null;
  const isDynamic = pointOfInitiation === '12' || Boolean(locationUrl);

  const rawAmount = tags['54'];
  const parsedAmount = rawAmount !== undefined && rawAmount !== '' ? Number(rawAmount) : NaN;
  const amount = Number.isFinite(parsedAmount) ? Number(parsedAmount.toFixed(2)) : null;

  return {
    valid: crcValid,
    crcValid,
    pointOfInitiation,
    isDynamic,
    merchantName: tags['59'] ? tags['59'].trim() : null,
    merchantCity: tags['60'] ? tags['60'].trim() : null,
    amount,
    pixKey: merchantAccountSubtags['01'] || null,
    locationUrl,
    txid: additionalDataSubtags['05'] || null,
    tags
  };
}

function formatCnpjDisplay(digits) {
  return digits.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5');
}

function formatCpfDisplay(digits) {
  return digits.replace(/^(\d{3})(\d{3})(\d{3})(\d{2})$/, '$1.$2.$3-$4');
}

function formatBrPhoneDisplay(nationalDigits) {
  if (nationalDigits.length === 11) {
    return `(${nationalDigits.slice(0, 2)}) ${nationalDigits.slice(2, 7)}-${nationalDigits.slice(7)}`;
  }
  if (nationalDigits.length === 10) {
    return `(${nationalDigits.slice(0, 2)}) ${nationalDigits.slice(2, 6)}-${nationalDigits.slice(6)}`;
  }
  return `+55 ${nationalDigits}`;
}

/**
 * Normalizes a Brazilian Static Pix Key into its BCB EMV representation, keyType,
 * human-readable formatted display, and raw clipboard string.
 *
 * @param {string} rawKey
 * @param {string} [explicitType]
 */
export function normalizeStaticPixKey(rawKey, explicitType = '') {
  const trimmed = String(rawKey || '').trim();
  if (!trimmed) {
    return { valid: false, key: '', keyType: null, formatted: '', rawForCopy: '' };
  }

  const hint = String(explicitType || '').trim().toUpperCase();

  // 1. EVP / Chave Aleatória (36-char UUID)
  const uuidMatch = trimmed.match(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
  if (uuidMatch || hint === 'EVP' || hint === 'ALEATORIA' || hint === 'RANDOM') {
    if (uuidMatch) {
      const lowerUuid = trimmed.toLowerCase();
      return {
        valid: true,
        key: lowerUuid,
        keyType: 'ALEATORIA',
        formatted: lowerUuid,
        rawForCopy: lowerUuid
      };
    }
    if (hint === 'EVP' || hint === 'ALEATORIA' || hint === 'RANDOM') {
      return { valid: false, key: '', keyType: null, formatted: '', rawForCopy: '' };
    }
  }

  // 2. E-mail
  if (trimmed.includes('@') || hint === 'EMAIL' || hint === 'E-MAIL') {
    const lowerEmail = trimmed.toLowerCase();
    if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(lowerEmail) && lowerEmail.length <= 77) {
      return {
        valid: true,
        key: lowerEmail,
        keyType: 'EMAIL',
        formatted: lowerEmail,
        rawForCopy: lowerEmail
      };
    }
    return { valid: false, key: '', keyType: null, formatted: '', rawForCopy: '' };
  }

  const digits = sanitizeTaxDocument(trimmed);
  const isPhoneHint = ['TELEFONE', 'PHONE', 'CELULAR', 'WHATSAPP', 'TEL'].includes(hint);
  const isCpfHint = hint === 'CPF';
  const isCnpjHint = hint === 'CNPJ';
  const hasPlusPrefix = trimmed.startsWith('+');
  const hasParenPhone = /\(\d{2}\)/.test(trimmed);
  const hasCpfMask = /^\d{3}\.\d{3}\.\d{3}-\d{2}$/.test(trimmed);
  const hasCnpjMask = /^\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2}$/.test(trimmed);

  // 3. CNPJ (14 digits)
  if (!isPhoneHint && !isCpfHint && (isCnpjHint || hasCnpjMask || digits.length === 14)) {
    if (digits.length === 14 && isValidCnpj(digits)) {
      return {
        valid: true,
        key: digits,
        keyType: 'CNPJ',
        formatted: formatCnpjDisplay(digits),
        rawForCopy: digits
      };
    }
    if (isCnpjHint || hasCnpjMask) {
      return { valid: false, key: '', keyType: null, formatted: '', rawForCopy: '' };
    }
  }

  // 4. Explicit Phone (+55..., (11)..., or explicit TELEFONE hint)
  if (isPhoneHint || hasPlusPrefix || hasParenPhone || (digits.length >= 12 && digits.length <= 13 && digits.startsWith('55'))) {
    let national = digits;
    if ((national.length === 12 || national.length === 13) && national.startsWith('55')) {
      national = national.slice(2);
    }
    if (national.length === 10 || national.length === 11) {
      return {
        valid: true,
        key: `+55${national}`,
        keyType: 'TELEFONE',
        formatted: formatBrPhoneDisplay(national),
        rawForCopy: national
      };
    }
    return { valid: false, key: '', keyType: null, formatted: '', rawForCopy: '' };
  }

  // 5. CPF (11 digits with mod-11 check digits)
  if (isCpfHint || hasCpfMask || (digits.length === 11 && isValidCpf(digits))) {
    if (digits.length === 11 && isValidCpf(digits)) {
      return {
        valid: true,
        key: digits,
        keyType: 'CPF',
        formatted: formatCpfDisplay(digits),
        rawForCopy: digits
      };
    }
    return { valid: false, key: '', keyType: null, formatted: '', rawForCopy: '' };
  }

  // 6. Unmasked 10 or 11 digit Brazilian phone (when 11 digits is not a mod-11 CPF)
  if (digits.length === 10 || digits.length === 11) {
    const ddd = Number(digits.slice(0, 2));
    if (ddd >= 11 && ddd <= 99) {
      return {
        valid: true,
        key: `+55${digits}`,
        keyType: 'TELEFONE',
        formatted: formatBrPhoneDisplay(digits),
        rawForCopy: digits
      };
    }
  }

  return { valid: false, key: '', keyType: null, formatted: '', rawForCopy: '' };
}

function encodeEmvTlv(id, value) {
  const valStr = String(value ?? '');
  const lenStr = String(valStr.length).padStart(2, '0');
  return `${String(id).padStart(2, '0')}${lenStr}${valStr}`;
}

export function sanitizeEmvAsciiField(raw, maxLen, fallback) {
  const cleaned = String(raw || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9 ]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen)
    .trim();

  return cleaned || fallback;
}

/**
 * Builds a 100% BCB-compliant Static Pix EMV BRCode (`00020101021126...52040000530398654...5802BR59...60...62070503***6304XXXX`)
 * with NFD ASCII sanitization and valid CRC-16/CCITT-FALSE.
 *
 * @param {{
 *   pixKey: string,
 *   keyType?: string,
 *   amount?: number | string,
 *   merchantName?: string,
 *   merchantCity?: string,
 *   txid?: string
 * }} params
 * @returns {string} Valid EMV BRCode string (or `''` if `pixKey` is invalid)
 */
export function buildStaticPixBrCode({
  pixKey,
  keyType = '',
  amount,
  merchantName = 'LOJA',
  merchantCity = 'SAO PAULO',
  txid = '***'
} = {}) {
  const normalizedKey = normalizeStaticPixKey(pixKey, keyType);
  if (!normalizedKey.valid || !normalizedKey.key) {
    if (String(pixKey || '').trim()) {
      StructuredLogger.warn({
        subsystem: SUBSYSTEMS.PIX,
        code: 'STATIC_PIX_KEY_INVALID',
        message: '[PixPayment] Chave Pix estática configurada é inválida para geração de BRCode EMV.',
        details: { keyType: keyType || null }
      });
    }
    return '';
  }

  const cleanName = sanitizeEmvAsciiField(merchantName, 25, 'LOJA');
  const cleanCity = sanitizeEmvAsciiField(merchantCity, 15, 'SAO PAULO');

  let cleanTxid = '***';
  if (txid && String(txid).trim() !== '***') {
    const alnum = String(txid).trim().replace(/[^A-Za-z0-9]/g, '').slice(0, 25);
    if (alnum) cleanTxid = alnum;
  }

  const merchantAccountValue =
    encodeEmvTlv('00', 'br.gov.bcb.pix') +
    encodeEmvTlv('01', normalizedKey.key);

  const numAmount = amount !== undefined && amount !== null && amount !== '' ? Number(amount) : NaN;
  const amountTag = Number.isFinite(numAmount) && numAmount > 0
    ? encodeEmvTlv('54', numAmount.toFixed(2))
    : '';

  const additionalDataTag = encodeEmvTlv('62', encodeEmvTlv('05', cleanTxid));

  const payloadUpTo6304 =
    encodeEmvTlv('00', '01') +
    encodeEmvTlv('01', '11') +
    encodeEmvTlv('26', merchantAccountValue) +
    encodeEmvTlv('52', '0000') +
    encodeEmvTlv('53', '986') +
    amountTag +
    encodeEmvTlv('58', 'BR') +
    encodeEmvTlv('59', cleanName) +
    encodeEmvTlv('60', cleanCity) +
    additionalDataTag +
    '6304';

  const crc = computePixEmvCrc16(payloadUpTo6304);
  return `${payloadUpTo6304}${crc}`;
}
