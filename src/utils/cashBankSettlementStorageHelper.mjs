/**
 * Helpers puros e determinísticos de persistência multi-tenant, compactação/chunking de OFX (~120KB/regra),
 * deduplicação de extratos bancários e seleção canônica de sessões por período para Conciliação Bancária (OFX × PDV).
 */

import { identifyBankInstitution } from './cashFileParsers.mjs';

export const BANK_SETTLEMENT_OFX_RULE_PREFIX = '__BANK_SETTLEMENT_OFX_POOL_V1__';
export const BANK_SETTLEMENT_RES_RULE_PATTERN = '__BANK_SETTLEMENT_RESOLUTIONS_V1__';
export const DEFAULT_OFX_RULE_CHUNK_MAX_CHARS = 120000;

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const VALID_RESOLUTION_STATUSES = new Set(['settled_manual', 'chargeback', 'ignored']);
const VALID_TARGET_KINDS = new Set(['sale', 'batch', 'alert']);

function normalizeTenantIdStrict(tenantId) {
  const clean = String(tenantId ?? '').trim();
  if (!clean) {
    throw new Error('tenantId é obrigatório para isolamento de dados de conciliação bancária.');
  }
  return clean;
}

export function buildBankSettlementOfxStorageKey(tenantId) {
  const clean = normalizeTenantIdStrict(tenantId);
  return `cash_bank_settlement_ofx_${clean}`;
}

export function buildBankSettlementResStorageKey(tenantId) {
  const clean = normalizeTenantIdStrict(tenantId);
  return `cash_bank_settlement_res_${clean}`;
}

function quickStableHash(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

function makeOfxFileId() {
  return `ofx_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function normalizeIsoDateOnly(value) {
  const raw = String(value ?? '').trim();
  const iso = raw.match(/^(\d{4}-\d{2}-\d{2})/);
  if (iso) return iso[1];
  const br = raw.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (br) return `${br[3]}-${br[2]}-${br[1]}`;
  return '';
}

function normalizeMemoForDedup(memo) {
  return String(memo ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ');
}

export function buildOfxRowDedupKey(row, fallbackBankKey = '') {
  const bankKey = String(row?.bankKey || fallbackBankKey || 'banco_ofx').trim() || 'banco_ofx';
  const fitid = String(row?.fitid ?? '').trim();
  if (fitid) {
    return `${bankKey}|${fitid}`;
  }
  const dateStr = normalizeIsoDateOnly(row?.dateStr);
  const timeStr = String(row?.timeStr ?? '').trim();
  const amountCents = Math.round(Number(row?.amountCents || 0));
  const memo = normalizeMemoForDedup(row?.memo);
  return `${bankKey}|${dateStr}|${timeStr}|${amountCents}|${memo}`;
}

/**
 * Compacta um arquivo OFX ou extrato genérico removendo metadados pesados e mantendo
 * exclusivamente os campos necessários para conciliação bancária D+1 e auditoria de chargebacks.
 */
export function compactOfxFileForSettlementStorage(parsedFile, existingId = '', uploadedAt = '') {
  const src = parsedFile?.parsed && typeof parsedFile.parsed === 'object' ? parsedFile.parsed : parsedFile;
  if (!src || typeof src !== 'object') return null;

  const fileTypeRaw = String(src.fileType || '').trim();
  if (fileTypeRaw !== 'extrato_ofx' && fileTypeRaw !== 'extrato_generico') {
    return null;
  }
  if (src.status && src.status !== 'ok') {
    return null;
  }

  const fileName = String(src.fileName || parsedFile?.fileName || 'extrato.ofx').trim() || 'extrato.ofx';
  const rawSummary = src.summary && typeof src.summary === 'object' ? src.summary : {};
  const rawRows = Array.isArray(src.rows) ? src.rows : [];
  const firstRow = rawRows[0] && typeof rawRows[0] === 'object' ? rawRows[0] : {};

  const rawBankName = String(rawSummary.bankName || firstRow.bankName || rawSummary.bankLabel || firstRow.bankLabel || '').trim();
  const rawBankCode = String(rawSummary.bankCode || rawSummary.bankId || firstRow.bankCode || firstRow.bankId || '').trim();
  const rawAcctId = String(rawSummary.acctId || firstRow.acctId || '').trim();
  const identified = identifyBankInstitution({
    bankName: rawBankName,
    bankId: rawBankCode,
    acctId: rawAcctId,
    fileName
  });

  const bankKey = String(rawSummary.bankKey || firstRow.bankKey || identified.bankKey || 'banco_ofx').trim() || 'banco_ofx';
  const bankLabel = String(rawSummary.bankLabel || firstRow.bankLabel || identified.bankLabel || rawBankName || 'Banco OFX').trim();
  const bankCode = String(rawSummary.bankCode || identified.bankCode || rawBankCode || '').trim();
  const bankName = String(rawBankName || bankLabel).trim();
  const acctLast4 = String(rawSummary.acctLast4 || firstRow.acctLast4 || identified.acctLast4 || '').trim();
  const dtEndTime = String(rawSummary.dtEndTime || '').trim();

  let minDate = '';
  let maxDate = '';
  const compactRows = [];

  for (const r of rawRows) {
    if (!r || typeof r !== 'object') continue;
    const dateStr = normalizeIsoDateOnly(r.dateStr);
    const amountCents = Math.round(Number(r.amountCents || 0));
    if (!dateStr && amountCents === 0) continue;

    if (dateStr) {
      if (!minDate || dateStr < minDate) minDate = dateStr;
      if (!maxDate || dateStr > maxDate) maxDate = dateStr;
    }

    const timeStr = String(r.timeStr ?? '').trim();
    let secondsOfDay = Number(r.secondsOfDay);
    if (!Number.isFinite(secondsOfDay) || secondsOfDay < 0) {
      if (timeStr) {
        const [hh, mm, ss] = timeStr.split(':').map(Number);
        secondsOfDay = (hh || 0) * 3600 + (mm || 0) * 60 + (ss || 0);
      } else {
        secondsOfDay = 0;
      }
    } else {
      secondsOfDay = Math.round(secondsOfDay);
    }

    const trnTypeRaw = String(r.trnType ?? '').trim().toUpperCase();
    const trnType = trnTypeRaw || (amountCents < 0 ? 'DEBIT' : 'CREDIT');
    const isCredit = typeof r.isCredit === 'boolean' ? r.isCredit : (amountCents > 0 && trnType !== 'DEBIT');
    const ofxClass = String(r.ofxClass ?? (isCredit ? 'nao_pdv' : 'debito_saida')).trim();
    const rowBankKey = String(r.bankKey || bankKey).trim() || bankKey;
    const rowBankLabel = String(r.bankLabel || bankLabel).trim() || bankLabel;
    const rowAcctLast4 = String(r.acctLast4 || acctLast4).trim();

    compactRows.push({
      dateStr,
      timeStr,
      secondsOfDay,
      amountCents,
      trnType,
      isCredit,
      ofxClass,
      memo: String(r.memo ?? '').trim(),
      fitid: String(r.fitid ?? '').trim(),
      refnum: String(r.refnum ?? '').trim(),
      bankKey: rowBankKey,
      bankLabel: rowBankLabel,
      acctLast4: rowAcctLast4
    });
  }

  const periodStart = normalizeIsoDateOnly(src.periodStart) || minDate || '';
  const periodEnd = normalizeIsoDateOnly(src.periodEnd) || maxDate || periodStart;

  const resolvedId = String(existingId || src.id || '').trim() || makeOfxFileId();
  const resolvedUploadedAt = String(uploadedAt || src.uploadedAt || '').trim() || new Date().toISOString();

  return {
    id: resolvedId,
    fileName,
    fileType: fileTypeRaw === 'extrato_generico' ? 'extrato_generico' : 'extrato_ofx',
    uploadedAt: resolvedUploadedAt,
    periodStart,
    periodEnd,
    summary: {
      bankKey,
      bankLabel,
      bankCode,
      bankName,
      acctId: rawAcctId,
      acctLast4,
      dtEndTime
    },
    rows: compactRows
  };
}

function buildCompactOfxFileFingerprint(compactedFile) {
  const sum = compactedFile.summary || {};
  const bankKey = String(sum.bankKey || 'banco_ofx').trim();
  const acctLast4 = String(sum.acctLast4 || '').trim();
  const rows = Array.isArray(compactedFile.rows) ? compactedFile.rows : [];
  if (rows.length === 0) {
    return `empty:${compactedFile.fileType}|${bankKey}|${acctLast4}|${compactedFile.periodStart}|${compactedFile.periodEnd}`;
  }
  const txKeysSorted = rows
    .map((r) => buildOfxRowDedupKey(r, bankKey))
    .sort()
    .join('\n');
  const totalCents = rows.reduce((acc, r) => acc + Math.round(Number(r.amountCents || 0)), 0);
  return `ofx:${bankKey}|${acctLast4}|${compactedFile.periodStart}|${compactedFile.periodEnd}|${rows.length}|${totalCents}|${quickStableHash(txKeysSorted)}`;
}

function deduplicateInternalOfxRows(compactedFile) {
  const bankKey = String(compactedFile?.summary?.bankKey || 'banco_ofx').trim();
  const rows = Array.isArray(compactedFile?.rows) ? compactedFile.rows : [];
  const seen = new Set();
  const uniqueRows = [];
  let internalSkipped = 0;

  for (const row of rows) {
    const key = buildOfxRowDedupKey(row, bankKey);
    if (seen.has(key)) {
      internalSkipped += 1;
      continue;
    }
    seen.add(key);
    uniqueRows.push(row);
  }

  return {
    file: {
      ...compactedFile,
      rows: uniqueRows
    },
    internalSkipped
  };
}

/**
 * Mescla novos extratos OFX/genéricos ao pool existente:
 * - Ignora arquivos 100% idênticos ou cujas transações já existam integralmente no pool;
 * - Mantém arquivos com novas transações (ex.: extrato de 30 dias que expande um de 7 dias),
 *   reportando quantas transações sobrepostas foram detectadas (`duplicateTxSkipped`).
 */
export function mergeStoredOfxFiles(existingFiles = [], newParsedFiles = []) {
  const resultFiles = [];
  const seenFingerprints = new Set();
  const seenTxKeys = new Set();

  for (const rawExisting of Array.isArray(existingFiles) ? existingFiles : []) {
    const compacted = compactOfxFileForSettlementStorage(rawExisting, rawExisting?.id, rawExisting?.uploadedAt);
    if (!compacted) continue;
    const { file } = deduplicateInternalOfxRows(compacted);
    const fp = buildCompactOfxFileFingerprint(file);
    if (seenFingerprints.has(fp)) continue;
    seenFingerprints.add(fp);
    const bankKey = String(file.summary?.bankKey || 'banco_ofx');
    for (const row of file.rows) {
      seenTxKeys.add(buildOfxRowDedupKey(row, bankKey));
    }
    resultFiles.push(file);
  }

  let addedCount = 0;
  let duplicateTxSkipped = 0;

  for (const rawNew of Array.isArray(newParsedFiles) ? newParsedFiles : []) {
    const compacted = compactOfxFileForSettlementStorage(rawNew);
    if (!compacted) continue;
    const { file, internalSkipped } = deduplicateInternalOfxRows(compacted);
    const fp = buildCompactOfxFileFingerprint(file);

    if (seenFingerprints.has(fp)) {
      duplicateTxSkipped += file.rows.length + internalSkipped;
      continue;
    }

    const bankKey = String(file.summary?.bankKey || 'banco_ofx');
    if (file.rows.length > 0) {
      let overlapInFile = 0;
      let freshInFile = 0;
      const rowKeys = [];

      for (const row of file.rows) {
        const txKey = buildOfxRowDedupKey(row, bankKey);
        rowKeys.push(txKey);
        if (seenTxKeys.has(txKey)) {
          overlapInFile += 1;
        } else {
          freshInFile += 1;
        }
      }

      if (freshInFile === 0) {
        // 100% das transações deste arquivo já pertencem ao pool salvo
        duplicateTxSkipped += overlapInFile + internalSkipped;
        continue;
      }

      duplicateTxSkipped += overlapInFile + internalSkipped;
      for (const txKey of rowKeys) {
        seenTxKeys.add(txKey);
      }
      seenFingerprints.add(fp);
      resultFiles.push(file);
      addedCount += 1;
    } else {
      // Extrato válido sem movimentação no intervalo (importante para cobertura de datas do banco)
      seenFingerprints.add(fp);
      resultFiles.push(file);
      addedCount += 1;
    }
  }

  return {
    extraOfxFiles: resultFiles,
    addedCount,
    duplicateTxSkipped
  };
}

function splitSingleFileIntoChunkEntries(file, maxEntryJsonChars) {
  const fullEntry = { kind: 'file', file };
  if (JSON.stringify(fullEntry).length <= maxEntryJsonChars) {
    return [fullEntry];
  }

  const meta = {
    id: file.id,
    fileName: file.fileName,
    fileType: file.fileType,
    uploadedAt: file.uploadedAt,
    periodStart: file.periodStart,
    periodEnd: file.periodEnd,
    summary: file.summary
  };

  const rows = Array.isArray(file.rows) ? file.rows : [];
  if (rows.length === 0) {
    return [fullEntry];
  }

  const rowSlices = [];
  let currentRows = [];
  let currentRowsChars = 2; // []
  const baseOverhead = JSON.stringify({
    kind: 'file_part',
    fileId: file.id,
    partIndex: 999,
    totalParts: 999,
    meta,
    rows: []
  }).length + 64;

  const rowBudget = Math.max(512, maxEntryJsonChars - baseOverhead);

  for (const row of rows) {
    const rowJsonLen = JSON.stringify(row).length + 1;
    if (currentRows.length > 0 && currentRowsChars + rowJsonLen > rowBudget) {
      rowSlices.push(currentRows);
      currentRows = [row];
      currentRowsChars = 2 + rowJsonLen;
    } else {
      currentRows.push(row);
      currentRowsChars += rowJsonLen;
    }
  }
  if (currentRows.length > 0) {
    rowSlices.push(currentRows);
  }

  const totalParts = rowSlices.length;
  return rowSlices.map((slice, idx) => ({
    kind: 'file_part',
    fileId: file.id,
    partIndex: idx,
    totalParts,
    meta: idx === 0 ? meta : { id: file.id },
    rows: slice
  }));
}

/**
 * Serializa o pool de extratos OFX em chunks de ~120KB (`__BANK_SETTLEMENT_OFX_POOL_V1__0`, `__1`, ...),
 * permitindo persistir até 12+ meses de extratos em `cash_reconciliation_rules.target_value` sem estourar payload.
 */
export function serializeOfxPoolToRuleChunks(extraOfxFiles = [], options = {}) {
  const maxChunkChars = Math.max(
    2048,
    Math.round(Number(options?.maxChunkChars || DEFAULT_OFX_RULE_CHUNK_MAX_CHARS))
  );
  const updatedAt = String(options?.updatedAt || '').trim() || new Date().toISOString();
  const gen = `${updatedAt}_${quickStableHash(`${updatedAt}_${(extraOfxFiles || []).length}`)}`;

  const normalizedFiles = (Array.isArray(extraOfxFiles) ? extraOfxFiles : [])
    .map((f) => compactOfxFileForSettlementStorage(f, f?.id, f?.uploadedAt))
    .filter(Boolean);

  const envelopeOverhead = JSON.stringify({
    v: 1,
    gen,
    updatedAt,
    chunkIndex: 9999,
    totalChunks: 9999,
    entries: []
  }).length + 64;

  const maxEntryBudget = Math.max(1024, maxChunkChars - envelopeOverhead);

  const flatEntries = [];
  for (const file of normalizedFiles) {
    const entries = splitSingleFileIntoChunkEntries(file, maxEntryBudget);
    for (const entry of entries) {
      flatEntries.push(entry);
    }
  }

  if (flatEntries.length === 0) {
    const emptyPayload = JSON.stringify({
      v: 1,
      gen,
      updatedAt,
      chunkIndex: 0,
      totalChunks: 1,
      entries: []
    });
    return [
      {
        pattern: `${BANK_SETTLEMENT_OFX_RULE_PREFIX}0`,
        targetValue: emptyPayload,
        chunkIndex: 0,
        totalChunks: 1
      }
    ];
  }

  const entryBuckets = [];
  let currentBucket = [];
  let currentChars = envelopeOverhead;

  for (const entry of flatEntries) {
    const entryLen = JSON.stringify(entry).length + 1;
    if (currentBucket.length > 0 && currentChars + entryLen > maxChunkChars) {
      entryBuckets.push(currentBucket);
      currentBucket = [entry];
      currentChars = envelopeOverhead + entryLen;
    } else {
      currentBucket.push(entry);
      currentChars += entryLen;
    }
  }
  if (currentBucket.length > 0) {
    entryBuckets.push(currentBucket);
  }

  const totalChunks = entryBuckets.length;
  return entryBuckets.map((entries, idx) => ({
    pattern: `${BANK_SETTLEMENT_OFX_RULE_PREFIX}${idx}`,
    targetValue: JSON.stringify({
      v: 1,
      gen,
      updatedAt,
      chunkIndex: idx,
      totalChunks,
      entries
    }),
    chunkIndex: idx,
    totalChunks
  }));
}

function parseOfxChunkIndexFromPattern(pattern) {
  const clean = String(pattern || '').trim();
  if (!clean.startsWith(BANK_SETTLEMENT_OFX_RULE_PREFIX)) return null;
  const suffix = clean.slice(BANK_SETTLEMENT_OFX_RULE_PREFIX.length).replace(/^_+/, '');
  if (suffix === '') return 0;
  if (!/^\d+$/.test(suffix)) return null;
  return Number.parseInt(suffix, 10);
}

/**
 * Reconstrói o envelope completo `{ files, updatedAt, hasRemoteRules }` a partir das linhas de `cash_reconciliation_rules`.
 */
export function parseOfxPoolEnvelopeFromRules(ruleRows = [], tenantId = '') {
  const cleanTenant = String(tenantId ?? '').trim();
  if (!Array.isArray(ruleRows) || ruleRows.length === 0) {
    return { files: [], updatedAt: '', hasRemoteRules: false };
  }

  const byChunkIndex = new Map();

  for (const row of ruleRows) {
    if (!row || typeof row !== 'object') continue;
    if (row.is_active === false) continue;
    if (row.rule_type && row.rule_type !== 'engine_setting') continue;
    if (cleanTenant && row.tenant_id && String(row.tenant_id).trim() !== cleanTenant) continue;

    const idx = parseOfxChunkIndexFromPattern(row.pattern);
    if (idx === null) continue;
    const rawTarget = typeof row.target_value === 'string' ? row.target_value.trim() : '';
    if (!rawTarget) continue;

    let parsed;
    try {
      parsed = JSON.parse(rawTarget);
    } catch {
      continue;
    }
    if (!parsed || typeof parsed !== 'object') continue;

    const rowTs = String(row.updated_at || row.created_at || parsed.updatedAt || '');
    const existing = byChunkIndex.get(idx);
    if (!existing || rowTs.localeCompare(existing.rowTs) >= 0) {
      byChunkIndex.set(idx, { idx, parsed, rowTs });
    }
  }

  if (byChunkIndex.size === 0) {
    return { files: [], updatedAt: '', hasRemoteRules: false };
  }

  const chunk0 = byChunkIndex.get(0);
  if (!chunk0) {
    return { files: [], updatedAt: '', hasRemoteRules: false };
  }

  // Suporte a formato direto/legado (array ou { files: [...] }) no chunk 0
  if (Array.isArray(chunk0.parsed)) {
    const files = chunk0.parsed
      .map((f) => compactOfxFileForSettlementStorage(f, f?.id, f?.uploadedAt))
      .filter(Boolean);
    return { files, updatedAt: chunk0.rowTs, hasRemoteRules: true };
  }
  if (Array.isArray(chunk0.parsed.files) && !Array.isArray(chunk0.parsed.entries)) {
    const files = chunk0.parsed.files
      .map((f) => compactOfxFileForSettlementStorage(f, f?.id, f?.uploadedAt))
      .filter(Boolean);
    return {
      files,
      updatedAt: String(chunk0.parsed.updatedAt || chunk0.rowTs || ''),
      hasRemoteRules: true
    };
  }

  const expectedGen = String(chunk0.parsed.gen || '');
  const expectedTotal = Math.max(1, Number(chunk0.parsed.totalChunks || 1));
  const updatedAt = String(chunk0.parsed.updatedAt || chunk0.rowTs || '');

  const orderedEntries = [];
  for (let i = 0; i < expectedTotal; i++) {
    const slot = byChunkIndex.get(i);
    if (!slot) continue;
    if (expectedGen && slot.parsed.gen && String(slot.parsed.gen) !== expectedGen) {
      continue;
    }
    if (Array.isArray(slot.parsed.entries)) {
      for (const entry of slot.parsed.entries) {
        orderedEntries.push(entry);
      }
    }
  }

  const assembledFiles = [];
  const partsByFileId = new Map();
  const orderTokens = [];

  for (const entry of orderedEntries) {
    if (!entry || typeof entry !== 'object') continue;
    if (entry.kind === 'file' && entry.file) {
      orderTokens.push({ type: 'full', file: entry.file });
    } else if (entry.kind === 'file_part' && entry.fileId) {
      const fid = String(entry.fileId);
      if (!partsByFileId.has(fid)) {
        partsByFileId.set(fid, []);
        orderTokens.push({ type: 'parts', fileId: fid });
      }
      partsByFileId.get(fid).push(entry);
    } else if (entry.fileType === 'extrato_ofx' || entry.fileType === 'extrato_generico') {
      orderTokens.push({ type: 'full', file: entry });
    }
  }

  for (const token of orderTokens) {
    if (token.type === 'full') {
      const compacted = compactOfxFileForSettlementStorage(
        token.file,
        token.file?.id,
        token.file?.uploadedAt
      );
      if (compacted) assembledFiles.push(compacted);
    } else if (token.type === 'parts') {
      const parts = (partsByFileId.get(token.fileId) || []).sort(
        (a, b) => Number(a.partIndex || 0) - Number(b.partIndex || 0)
      );
      if (parts.length === 0) continue;
      let baseMeta = null;
      const combinedRows = [];
      for (const p of parts) {
        if (p.meta && p.meta.fileName) {
          baseMeta = p.meta;
        }
        if (Array.isArray(p.rows)) {
          for (const r of p.rows) combinedRows.push(r);
        }
      }
      if (!baseMeta) continue;
      const compacted = compactOfxFileForSettlementStorage(
        { ...baseMeta, rows: combinedRows },
        baseMeta.id,
        baseMeta.uploadedAt
      );
      if (compacted) assembledFiles.push(compacted);
    }
  }

  return {
    files: assembledFiles,
    updatedAt,
    hasRemoteRules: true
  };
}

export function parseOfxPoolFromRules(ruleRows = [], tenantId = '') {
  return parseOfxPoolEnvelopeFromRules(ruleRows, tenantId).files;
}

export function normalizeManualResolutionRecord(raw, fallbackKey = '') {
  if (!raw || typeof raw !== 'object') return null;
  const targetKey = String(raw.targetKey || fallbackKey || '').trim();
  if (!targetKey) return null;

  const status = String(raw.status || '').trim();
  if (!VALID_RESOLUTION_STATUSES.has(status)) return null;

  const rawKind = String(raw.targetKind || '').trim();
  const targetKind = VALID_TARGET_KINDS.has(rawKind) ? rawKind : 'sale';
  const updatedAt = String(raw.updatedAt || '').trim() || new Date().toISOString();

  const normalized = {
    targetKey,
    targetKind,
    status,
    updatedAt
  };

  if (raw.linkedBankTxKey !== undefined && String(raw.linkedBankTxKey || '').trim()) {
    normalized.linkedBankTxKey = String(raw.linkedBankTxKey).trim();
  }
  if (raw.settledDate !== undefined && normalizeIsoDateOnly(raw.settledDate)) {
    normalized.settledDate = normalizeIsoDateOnly(raw.settledDate);
  }
  if (raw.settledAmountCents !== undefined && raw.settledAmountCents !== null && Number.isFinite(Number(raw.settledAmountCents))) {
    normalized.settledAmountCents = Math.round(Number(raw.settledAmountCents));
  }
  if (raw.note !== undefined && String(raw.note || '').trim()) {
    normalized.note = String(raw.note).trim();
  }

  return normalized;
}

function normalizeTombstonesMap(rawTombstones) {
  const out = {};
  if (!rawTombstones || typeof rawTombstones !== 'object' || Array.isArray(rawTombstones)) {
    return out;
  }
  for (const [k, ts] of Object.entries(rawTombstones)) {
    const cleanKey = String(k || '').trim();
    const cleanTs = String(ts || '').trim();
    if (cleanKey && cleanTs) {
      out[cleanKey] = cleanTs;
    }
  }
  return out;
}

function extractResolutionsAndTombstones(rawContainer) {
  const resolutions = {};
  const tombstones = {};
  let updatedAt = '';

  if (!rawContainer || typeof rawContainer !== 'object' || Array.isArray(rawContainer)) {
    return { resolutions, tombstones, updatedAt };
  }

  const isEnvelope =
    Object.prototype.hasOwnProperty.call(rawContainer, 'resolutions') ||
    Object.prototype.hasOwnProperty.call(rawContainer, 'tombstones') ||
    rawContainer.v === 1;

  const rawMap = isEnvelope
    ? (rawContainer.resolutions && typeof rawContainer.resolutions === 'object' ? rawContainer.resolutions : {})
    : rawContainer;

  if (isEnvelope) {
    updatedAt = String(rawContainer.updatedAt || '').trim();
    Object.assign(tombstones, normalizeTombstonesMap(rawContainer.tombstones));
  }

  for (const [key, entry] of Object.entries(rawMap || {})) {
    const cleanKey = String(entry?.targetKey || key || '').trim();
    if (!cleanKey) continue;
    if (entry && typeof entry === 'object' && (entry.deleted === true || entry.status === null || entry.status === 'deleted')) {
      const delTs = String(entry.updatedAt || entry.deletedAt || '').trim();
      if (delTs && (!tombstones[cleanKey] || delTs > tombstones[cleanKey])) {
        tombstones[cleanKey] = delTs;
      }
      continue;
    }
    const norm = normalizeManualResolutionRecord(entry, cleanKey);
    if (!norm) continue;
    resolutions[cleanKey] = norm;
    if (norm.updatedAt > updatedAt) {
      updatedAt = norm.updatedAt;
    }
  }

  for (const ts of Object.values(tombstones)) {
    if (ts > updatedAt) updatedAt = ts;
  }

  return { resolutions, tombstones, updatedAt };
}

export function serializeSettlementResolutionEnvelope({
  resolutions = {},
  tombstones = {},
  updatedAt = ''
} = {}) {
  const cleanRes = {};
  for (const [k, val] of Object.entries(resolutions || {})) {
    const norm = normalizeManualResolutionRecord(val, k);
    if (norm) cleanRes[norm.targetKey] = norm;
  }
  const cleanTombs = normalizeTombstonesMap(tombstones);
  const resolvedUpdatedAt = String(updatedAt || '').trim() || new Date().toISOString();
  return JSON.stringify({
    v: 1,
    updatedAt: resolvedUpdatedAt,
    resolutions: cleanRes,
    tombstones: cleanTombs
  });
}

export function parseSettlementResolutionEnvelopeFromRules(ruleRows = [], tenantId = '') {
  const cleanTenant = String(tenantId ?? '').trim();
  if (!Array.isArray(ruleRows) || ruleRows.length === 0) {
    return { resolutions: {}, tombstones: {}, updatedAt: '', hasRemoteRule: false };
  }

  const candidates = ruleRows
    .filter(
      (r) =>
        r &&
        r.is_active !== false &&
        (!r.rule_type || r.rule_type === 'engine_setting') &&
        (!cleanTenant || !r.tenant_id || String(r.tenant_id).trim() === cleanTenant) &&
        String(r.pattern || '').trim() === BANK_SETTLEMENT_RES_RULE_PATTERN &&
        typeof r.target_value === 'string' &&
        r.target_value.trim().length > 0
    )
    .sort((a, b) =>
      String(b.updated_at || b.created_at || '').localeCompare(
        String(a.updated_at || a.created_at || '')
      )
    );

  for (const rule of candidates) {
    try {
      const parsed = JSON.parse(rule.target_value);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const extracted = extractResolutionsAndTombstones(parsed);
        const ruleTs = String(rule.updated_at || rule.created_at || '');
        return {
          resolutions: extracted.resolutions,
          tombstones: extracted.tombstones,
          updatedAt: extracted.updatedAt || ruleTs,
          hasRemoteRule: true
        };
      }
    } catch {
      // ignora JSON inválido e tenta próxima regra candidata
    }
  }

  return { resolutions: {}, tombstones: {}, updatedAt: '', hasRemoteRule: false };
}

export function parseSettlementResolutionsFromRules(ruleRows = [], tenantId = '') {
  const env = parseSettlementResolutionEnvelopeFromRules(ruleRows, tenantId);
  return mergeSettlementResolutionMaps({}, env.resolutions, env.tombstones);
}

/**
 * Mescla dois mapas de resoluções manuais com semântica Last-Write-Wins por `updatedAt`,
 * respeitando exclusões via tombstones (`{ deleted: true, updatedAt }` ou mapa `tombstones`).
 */
export function mergeSettlementResolutionMaps(localMap = {}, remoteMap = {}, tombstones = {}) {
  const localExt = extractResolutionsAndTombstones(localMap);
  const remoteExt = extractResolutionsAndTombstones(remoteMap);
  const extraTombs = normalizeTombstonesMap(tombstones);

  const mergedTombs = { ...remoteExt.tombstones };
  for (const [k, ts] of Object.entries(localExt.tombstones)) {
    if (!mergedTombs[k] || ts > mergedTombs[k]) mergedTombs[k] = ts;
  }
  for (const [k, ts] of Object.entries(extraTombs)) {
    if (!mergedTombs[k] || ts > mergedTombs[k]) mergedTombs[k] = ts;
  }

  const allKeys = new Set([
    ...Object.keys(remoteExt.resolutions),
    ...Object.keys(localExt.resolutions)
  ]);

  const merged = {};
  for (const key of allKeys) {
    const loc = localExt.resolutions[key];
    const rem = remoteExt.resolutions[key];
    let winner = null;
    if (loc && rem) {
      winner = String(loc.updatedAt).localeCompare(String(rem.updatedAt)) >= 0 ? loc : rem;
    } else {
      winner = loc || rem;
    }
    if (!winner) continue;

    const tombTs = mergedTombs[key];
    if (tombTs && String(tombTs).localeCompare(String(winner.updatedAt)) >= 0) {
      continue;
    }
    merged[key] = { ...winner };
  }

  return merged;
}

export function mergeSettlementResolutionEnvelopes(localEnv = null, remoteEnv = null) {
  const loc = extractResolutionsAndTombstones(localEnv || {});
  const rem = extractResolutionsAndTombstones(remoteEnv || {});

  const tombstones = { ...rem.tombstones };
  for (const [k, ts] of Object.entries(loc.tombstones)) {
    if (!tombstones[k] || ts > tombstones[k]) tombstones[k] = ts;
  }

  const resolutions = mergeSettlementResolutionMaps(loc.resolutions, rem.resolutions, tombstones);

  // Limpa tombstones que já foram superados por uma nova resolução mais recente
  for (const [k, res] of Object.entries(resolutions)) {
    if (tombstones[k] && String(res.updatedAt).localeCompare(String(tombstones[k])) > 0) {
      delete tombstones[k];
    }
  }

  const updatedAt = [loc.updatedAt, rem.updatedAt].filter(Boolean).sort().slice(-1)[0] || '';
  return { resolutions, tombstones, updatedAt };
}

export function applyManualResolutionMutation(existingEnv = null, targetKey = '', resolution = null, nowIso = '') {
  const cleanKey = String(targetKey || resolution?.targetKey || '').trim();
  const base = extractResolutionsAndTombstones(existingEnv || {});
  const ts = String(nowIso || resolution?.updatedAt || '').trim() || new Date().toISOString();

  if (!cleanKey) {
    return base;
  }

  const nextResolutions = { ...base.resolutions };
  const nextTombstones = { ...base.tombstones };

  if (resolution === null) {
    delete nextResolutions[cleanKey];
    nextTombstones[cleanKey] = ts;
  } else {
    const norm = normalizeManualResolutionRecord(
      { ...resolution, targetKey: cleanKey, updatedAt: resolution.updatedAt || ts },
      cleanKey
    );
    if (norm) {
      nextResolutions[cleanKey] = norm;
      delete nextTombstones[cleanKey];
    }
  }

  return {
    resolutions: nextResolutions,
    tombstones: nextTombstones,
    updatedAt: ts
  };
}

/**
 * Filtra sessões pelo intervalo `[startDateIso, endDateIso]` (quando fornecido) e deduplica
 * múltiplas sessões do mesmo `(reference_date, shift_label)`, priorizando sessões fechadas
 * (`Boolean(closed_at)`) e depois o `updated_at` mais recente.
 */
export function selectCanonicalSessionsForRange(sessions = [], startDateIso = '', endDateIso = '') {
  if (!Array.isArray(sessions) || sessions.length === 0) return [];

  let minBound = ISO_DATE_RE.test(String(startDateIso || '').trim()) ? String(startDateIso).trim() : '';
  let maxBound = ISO_DATE_RE.test(String(endDateIso || '').trim()) ? String(endDateIso).trim() : '';
  if (minBound && maxBound && minBound > maxBound) {
    const tmp = minBound;
    minBound = maxBound;
    maxBound = tmp;
  }

  const bestBySlot = new Map();

  for (const sess of sessions) {
    if (!sess || typeof sess !== 'object') continue;
    const refDate = normalizeIsoDateOnly(sess.reference_date ?? sess.referenceDate);
    if (!refDate) continue;
    if (minBound && refDate < minBound) continue;
    if (maxBound && refDate > maxBound) continue;

    const rawShift = String(sess.shift_label ?? sess.shiftLabel ?? 'Diário').trim() || 'Diário';
    const slotKey = `${refDate}|${rawShift.toLowerCase()}`;

    const existing = bestBySlot.get(slotKey);
    if (!existing) {
      bestBySlot.set(slotKey, sess);
      continue;
    }

    const candClosed = Boolean(sess.closed_at ?? sess.closedAt);
    const currClosed = Boolean(existing.closed_at ?? existing.closedAt);
    if (candClosed !== currClosed) {
      if (candClosed) bestBySlot.set(slotKey, sess);
      continue;
    }

    const candUpdated = String(sess.updated_at ?? sess.updatedAt ?? sess.created_at ?? sess.createdAt ?? '');
    const currUpdated = String(existing.updated_at ?? existing.updatedAt ?? existing.created_at ?? existing.createdAt ?? '');
    const cmp = candUpdated.localeCompare(currUpdated);
    if (cmp > 0) {
      bestBySlot.set(slotKey, sess);
    } else if (cmp === 0) {
      const candHasSnap = Array.isArray(sess.reconciled_summary?.parsedFilesSnapshot ?? sess.parsedFilesSnapshot);
      const currHasSnap = Array.isArray(existing.reconciled_summary?.parsedFilesSnapshot ?? existing.parsedFilesSnapshot);
      if (candHasSnap && !currHasSnap) {
        bestBySlot.set(slotKey, sess);
      }
    }
  }

  return Array.from(bestBySlot.values()).sort((a, b) => {
    const da = normalizeIsoDateOnly(a.reference_date ?? a.referenceDate);
    const db = normalizeIsoDateOnly(b.reference_date ?? b.referenceDate);
    if (da !== db) return da.localeCompare(db);
    const sa = String(a.shift_label ?? a.shiftLabel ?? 'Diário');
    const sb = String(b.shift_label ?? b.shiftLabel ?? 'Diário');
    return sa.localeCompare(sb);
  });
}

export function loadExtraOfxPoolEnvelopeFromStorage(storage, tenantId) {
  const cleanTenant = String(tenantId ?? '').trim();
  if (!storage || !cleanTenant) {
    return { files: [], updatedAt: '' };
  }
  try {
    const key = buildBankSettlementOfxStorageKey(cleanTenant);
    const raw = storage.getItem(key);
    if (!raw) return { files: [], updatedAt: '' };
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      const files = parsed
        .map((f) => compactOfxFileForSettlementStorage(f, f?.id, f?.uploadedAt))
        .filter(Boolean);
      return { files, updatedAt: '' };
    }
    if (parsed && typeof parsed === 'object' && Array.isArray(parsed.files)) {
      const files = parsed.files
        .map((f) => compactOfxFileForSettlementStorage(f, f?.id, f?.uploadedAt))
        .filter(Boolean);
      return { files, updatedAt: String(parsed.updatedAt || '') };
    }
    return { files: [], updatedAt: '' };
  } catch {
    return { files: [], updatedAt: '' };
  }
}

export function loadExtraOfxFilesFromStorage(storage, tenantId) {
  return loadExtraOfxPoolEnvelopeFromStorage(storage, tenantId).files;
}

export function saveExtraOfxFilesToStorage(storage, tenantId, files = [], updatedAt = '') {
  const cleanTenant = String(tenantId ?? '').trim();
  if (!storage || !cleanTenant) return false;
  try {
    const key = buildBankSettlementOfxStorageKey(cleanTenant);
    const normalized = (Array.isArray(files) ? files : [])
      .map((f) => compactOfxFileForSettlementStorage(f, f?.id, f?.uploadedAt))
      .filter(Boolean);
    storage.setItem(
      key,
      JSON.stringify({
        v: 1,
        updatedAt: String(updatedAt || '').trim() || new Date().toISOString(),
        files: normalized
      })
    );
    return true;
  } catch {
    return false;
  }
}

export function loadSettlementResolutionEnvelopeFromStorage(storage, tenantId) {
  const cleanTenant = String(tenantId ?? '').trim();
  if (!storage || !cleanTenant) {
    return { resolutions: {}, tombstones: {}, updatedAt: '' };
  }
  try {
    const key = buildBankSettlementResStorageKey(cleanTenant);
    const raw = storage.getItem(key);
    if (!raw) return { resolutions: {}, tombstones: {}, updatedAt: '' };
    const parsed = JSON.parse(raw);
    return extractResolutionsAndTombstones(parsed);
  } catch {
    return { resolutions: {}, tombstones: {}, updatedAt: '' };
  }
}

export function loadSettlementResolutionsFromStorage(storage, tenantId) {
  const env = loadSettlementResolutionEnvelopeFromStorage(storage, tenantId);
  return mergeSettlementResolutionMaps({}, env.resolutions, env.tombstones);
}

export function saveSettlementResolutionEnvelopeToStorage(storage, tenantId, envelope) {
  const cleanTenant = String(tenantId ?? '').trim();
  if (!storage || !cleanTenant || !envelope || typeof envelope !== 'object') return false;
  try {
    const key = buildBankSettlementResStorageKey(cleanTenant);
    const payload = serializeSettlementResolutionEnvelope(envelope);
    storage.setItem(key, payload);
    return true;
  } catch {
    return false;
  }
}

export function saveSettlementResolutionsToStorage(storage, tenantId, resolutionsMap = {}, tombstones = {}) {
  return saveSettlementResolutionEnvelopeToStorage(storage, tenantId, {
    resolutions: resolutionsMap,
    tombstones,
    updatedAt: new Date().toISOString()
  });
}
