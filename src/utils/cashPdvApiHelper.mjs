export const PDV_API_CONFIG_RULE_PATTERN = 'pdv_api:config';

export const PDV_API_FILE_TYPES = new Set([
  'pdv_vendas',
  'pdv_itens_vendidos',
  'pdv_cancelamentos',
  'pdv_descontos',
  'rel_conferencia',
  'fechamento_txt',
  'fechamento_resumo_txt'
]);

const GENERIC_MERGE_BY_NAME_TYPES = new Set(['extrato_ofx', 'extrato_generico', 'unknown', '']);

/**
 * Remove pontuação e mantém somente os dígitos numéricos de um CNPJ.
 */
export function sanitizeCnpjDigits(raw) {
  return String(raw || '').replace(/\D/g, '');
}

/**
 * Formata 14 dígitos numéricos para o padrão XX.XXX.XXX/XXXX-XX.
 */
export function formatCnpjMask(raw) {
  const digits = sanitizeCnpjDigits(raw);
  if (digits.length !== 14) return digits;
  return digits.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5');
}

/**
 * Valida apenas formato estrutural de 14 dígitos não repetidos (suporta registros legados já gravados no banco).
 */
export function isValidCnpjFormat(raw) {
  const digits = sanitizeCnpjDigits(raw);
  return digits.length === 14 && !/^(\d)\1{13}$/.test(digits);
}

/**
 * Valida dígitos verificadores módulo 11 de CNPJ brasileiro.
 */
export function isValidCnpjMod11(raw) {
  const digits = sanitizeCnpjDigits(raw);
  if (!isValidCnpjFormat(digits)) return false;

  const calcDigit = (weights, limit) => {
    let sum = 0;
    for (let i = 0; i < limit; i++) {
      sum += Number(digits[i]) * weights[i];
    }
    const rem = sum % 11;
    return rem < 2 ? 0 : 11 - rem;
  };

  const w1 = [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
  const w2 = [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
  return calcDigit(w1, 12) === Number(digits[12]) && calcDigit(w2, 13) === Number(digits[13]);
}

/**
 * Valida CNPJ brasileiro com módulo 11 estrito.
 */
export function isValidCnpj(raw) {
  return isValidCnpjMod11(raw);
}

/**
 * Extrai o CNPJ de settings da empresa/tenant (prioriza mod-11 válido, com fallback para 14 dígitos legados).
 */
export function extractCompanyCnpj(settings) {
  if (!settings || typeof settings !== 'object') return '';
  const candidates = [
    settings.cnpj,
    settings.cpf_cnpj,
    settings.document_number,
    settings.company_cnpj,
    settings.fiscal?.cnpj,
    settings.empresa?.cnpj
  ];
  let legacyFallback = '';
  for (const val of candidates) {
    const digits = sanitizeCnpjDigits(val);
    if (isValidCnpjMod11(digits)) return digits;
    if (!legacyFallback && isValidCnpjFormat(digits)) legacyFallback = digits;
  }
  return legacyFallback;
}

export function generatePdvApiKeyString(randomHexFn) {
  if (typeof randomHexFn === 'function') {
    const hex = String(randomHexFn() || '').replace(/[^a-f0-9]/gi, '').toLowerCase();
    if (hex) return `xpt_cash_live_${hex}`;
  }
  const bytes = new Uint8Array(20);
  if (typeof globalThis !== 'undefined' && globalThis.crypto?.getRandomValues) {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `xpt_cash_live_${hex}`;
}

export function normalizePdvApiConfig(raw) {
  const safe = raw && typeof raw === 'object' ? raw : {};
  return {
    enabled: Boolean(safe.enabled),
    key: String(safe.key || '').trim(),
    createdAt: safe.createdAt ? String(safe.createdAt) : '',
    lastUsedAt: safe.lastUsedAt ? String(safe.lastUsedAt) : null
  };
}

export function parsePdvApiConfigFromRules(rules = []) {
  if (!Array.isArray(rules)) return normalizePdvApiConfig(null);
  const row = rules.find(
    (r) =>
      r &&
      r.is_active !== false &&
      String(r.pattern || '').trim() === PDV_API_CONFIG_RULE_PATTERN
  );
  if (!row || !row.target_value) return normalizePdvApiConfig(null);
  try {
    const parsed = JSON.parse(String(row.target_value));
    return normalizePdvApiConfig(parsed);
  } catch {
    return normalizePdvApiConfig(null);
  }
}

function sanitizeIngestedFileName(rawName) {
  const normalized = String(rawName || '')
    .split(/[\\/]+/)
    .pop()
    ?.replace(/\.\./g, '')
    .replace(/[\x00-\x1f<>:"|?*]/g, '_')
    .trim();
  return normalized || 'relatorio_pdv.dat';
}

/**
 * Valida rigorosamente datas ISO YYYY-MM-DD verificando calendário real (rejeita 2026-02-31).
 */
export function isValidCalendarIsoDate(raw) {
  const clean = String(raw || '').trim();
  const match = clean.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const d = new Date(Date.UTC(year, month - 1, day));
  return (
    d.getUTCFullYear() === year &&
    d.getUTCMonth() === month - 1 &&
    d.getUTCDate() === day
  );
}

/**
 * Converte YYYY-MM-DD ou DD/MM/YYYY validando calendário real para ISO YYYY-MM-DD.
 */
export function normalizeFlexibleApiDate(raw) {
  const clean = String(raw || '').trim();
  if (!clean) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(clean)) {
    return isValidCalendarIsoDate(clean) ? clean : '';
  }
  const brMatch = clean.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (brMatch) {
    const iso = `${brMatch[3]}-${brMatch[2]}-${brMatch[1]}`;
    return isValidCalendarIsoDate(iso) ? iso : '';
  }
  return '';
}

/**
 * Retorna a data corrente no fuso de Brasília (America/Sao_Paulo), evitando virada UTC após 21h.
 */
export function getTodaySaoPauloIsoDate(now = new Date()) {
  try {
    const formatted = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Sao_Paulo',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    }).format(now);
    if (/^\d{4}-\d{2}-\d{2}$/.test(formatted)) return formatted;
  } catch {
    // Fallback para UTC-3 fixo caso ambiente não possua ICU completa
  }
  const brt = new Date(now.getTime() - 3 * 3600 * 1000);
  return brt.toISOString().slice(0, 10);
}

function decodeBase64ToUint8Array(rawB64) {
  const clean = String(rawB64 || '')
    .replace(/^data:[^,]*;base64,/i, '')
    .replace(/\s+/g, '');
  if (!clean) return { valid: false, bytes: new Uint8Array() };
  if (clean.length % 4 === 1 || !/^[A-Za-z0-9+/]+={0,2}$/.test(clean)) {
    return { valid: false, bytes: new Uint8Array() };
  }
  if (typeof Buffer !== 'undefined') {
    return { valid: true, bytes: new Uint8Array(Buffer.from(clean, 'base64')) };
  }
  const bin = atob(clean);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return { valid: true, bytes };
}

/**
 * Converte entrada multipart ou JSON (contentBase64 / contentText) em bytes seguros para o parser.
 */
export function decodeIngestedFilePayload(fileInput = {}) {
  const fileName = sanitizeIngestedFileName(fileInput?.fileName || fileInput?.originalname);

  if (fileInput?.buffer && fileInput.buffer.length > 0) {
    return {
      ok: true,
      fileName,
      bytes: fileInput.buffer instanceof Uint8Array ? fileInput.buffer : new Uint8Array(fileInput.buffer)
    };
  }

  if (typeof fileInput?.contentBase64 === 'string' && fileInput.contentBase64.trim()) {
    try {
      const decoded = decodeBase64ToUint8Array(fileInput.contentBase64);
      if (decoded.valid && decoded.bytes.length > 0) {
        return { ok: true, fileName, bytes: decoded.bytes };
      }
      return {
        ok: false,
        fileName,
        error: `Base64 inválido para "${fileName}".`
      };
    } catch (err) {
      return {
        ok: false,
        fileName,
        error: `Base64 inválido para "${fileName}": ${err?.message || 'erro de decodificação'}`
      };
    }
  }

  if (typeof fileInput?.contentText === 'string' && fileInput.contentText.length > 0) {
    const textContent = fileInput.contentText;
    const bytes =
      typeof Buffer !== 'undefined'
        ? new Uint8Array(Buffer.from(textContent, 'utf8'))
        : new TextEncoder().encode(textContent);
    return { ok: true, fileName, bytes, textContent };
  }

  return {
    ok: false,
    fileName,
    error: `Arquivo "${fileName}" sem conteúdo legível (envie multipart/binário, contentBase64 ou contentText).`
  };
}

/**
 * Resolve a data de competência majoritária a partir dos arquivos parseados ou override explícito.
 */
export function resolveBatchReferenceDate(parsedFiles = [], explicitDate = '') {
  const normalizedExplicit = normalizeFlexibleApiDate(explicitDate);
  if (normalizedExplicit) {
    return normalizedExplicit;
  }

  const counts = new Map();
  for (const f of parsedFiles || []) {
    if (!f || f.status !== 'ok') continue;
    const d = normalizeFlexibleApiDate(f.periodStart || '');
    if (!d) continue;
    const weight = PDV_API_FILE_TYPES.has(f.fileType) ? 3 : 1;
    counts.set(d, (counts.get(d) || 0) + weight);
  }

  let bestDate = '';
  let bestWeight = -1;
  for (const [dateStr, weight] of counts.entries()) {
    if (weight > bestWeight || (weight === bestWeight && dateStr > bestDate)) {
      bestDate = dateStr;
      bestWeight = weight;
    }
  }

  if (bestDate) return bestDate;
  return getTodaySaoPauloIsoDate();
}

function normalizeFileNameKey(name) {
  return String(name || '').trim().toLowerCase();
}

/**
 * Mescla relatórios recém-recebidos com os existentes no Rascunho sem apagar extratos OFX/maquininhas manuais.
 */
export function mergePdvApiParsedFiles(existingFiles = [], incomingFiles = []) {
  const merged = (Array.isArray(existingFiles) ? existingFiles : [])
    .filter((f) => f && f.status === 'ok')
    .map((f) => ({ ...f }));

  let replacedCount = 0;
  let addedCount = 0;

  for (const inc of Array.isArray(incomingFiles) ? incomingFiles : []) {
    if (!inc || inc.status !== 'ok') continue;
    const fType = String(inc.fileType || 'unknown');
    const fNameNorm = normalizeFileNameKey(inc.fileName);

    const existingIdx = merged.findIndex((ex) => {
      const exType = String(ex.fileType || 'unknown');
      if (!GENERIC_MERGE_BY_NAME_TYPES.has(fType) && fType === exType) {
        if (fType === 'adquirente_rede' || fType === 'adquirente_c6pay') {
          return normalizeFileNameKey(ex.fileName) === fNameNorm;
        }
        return true;
      }
      return normalizeFileNameKey(ex.fileName) === fNameNorm && fType === exType;
    });

    if (existingIdx >= 0) {
      merged[existingIdx] = { ...inc };
      replacedCount += 1;
    } else {
      merged.push({ ...inc });
      addedCount += 1;
    }
  }

  const incomingSet = new Set(merged.filter((f) => PDV_API_FILE_TYPES.has(f.fileType)));
  const preservedBankCount = merged.filter(
    (f) => !incomingSet.has(f) && !PDV_API_FILE_TYPES.has(f.fileType)
  ).length;

  return {
    mergedFiles: merged,
    replacedCount,
    addedCount,
    preservedBankCount
  };
}

/**
 * Proteção contábil: reutiliza apenas rascunho aberto compatível na data/turno; nunca sobrescreve caixa fechado nem mistura turnos explícitos distintos.
 */
export function resolvePdvApiTargetSessionAction({
  existingSessions = [],
  referenceDate,
  shiftLabel = ''
}) {
  const cleanDate = String(referenceDate || '').trim();
  const explicitShift = String(shiftLabel || '').trim().toLowerCase();
  const sameDate = (Array.isArray(existingSessions) ? existingSessions : []).filter(
    (s) => s && String(s.reference_date || '').slice(0, 10) === cleanDate
  );

  if (sameDate.length === 0) {
    return { action: 'create_fresh', targetDraftSession: null };
  }

  const openDrafts = sameDate.filter(
    (s) => !s.closed_at && String(s.status || '').toLowerCase() !== 'closed'
  );
  if (openDrafts.length > 0) {
    if (explicitShift) {
      const exactShiftDraft = openDrafts.find(
        (s) => String(s.shift_label || 'Diário').trim().toLowerCase() === explicitShift
      );
      if (exactShiftDraft) {
        return { action: 'merge_draft', targetDraftSession: exactShiftDraft };
      }
      return {
        action: 'create_alongside_closed',
        targetDraftSession: null
      };
    }
    return {
      action: 'merge_draft',
      targetDraftSession: openDrafts[0]
    };
  }

  return {
    action: 'create_alongside_closed',
    targetDraftSession: null
  };
}
