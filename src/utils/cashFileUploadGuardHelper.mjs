/**
 * Helpers puros para:
 * 1) Classificar e ordenar relatórios carregados exibindo Bancos & Maquininhas primeiro e PDV em seguida;
 * 2) Detectar e RECUSAR relatórios duplicados na importação (incluindo reenvio pós-compactação na nuvem e subconjuntos 100% sobrepostos).
 */

import { buildCashFileDedupKey } from './cashReconciliationServiceHelper.mjs';

const SINGLETON_PDV_TYPES = new Set([
  'pdv_vendas',
  'pdv_itens_vendidos',
  'pdv_cancelamentos',
  'pdv_descontos',
  'rel_conferencia',
  'fechamento_txt',
  'fechamento_resumo_txt'
]);

const BANK_PRIORITY_MAP = {
  extrato_ofx: 10,
  extrato_generico: 15,
  adquirente_c6pay: 20,
  adquirente_rede: 30
};

const PDV_PRIORITY_MAP = {
  pdv_vendas: 40,
  rel_conferencia: 41,
  fechamento_resumo_txt: 42,
  fechamento_txt: 43,
  pdv_itens_vendidos: 44,
  pdv_cancelamentos: 45,
  pdv_descontos: 46
};

export function normalizeUploadFileName(fileName = '') {
  return String(fileName || '')
    .trim()
    .toLowerCase()
    .replace(/\s*\(\d+\)(?=\.[^.]+$)/, '')
    .replace(/\s+/g, ' ');
}

export function isBankOrAcquirerFileType(fileType = '') {
  const ft = String(fileType || '').trim();
  return (
    ft === 'extrato_ofx' ||
    ft === 'extrato_generico' ||
    ft === 'adquirente_c6pay' ||
    ft === 'adquirente_rede'
  );
}

export function isPdvSystemFileType(fileType = '') {
  return SINGLETON_PDV_TYPES.has(String(fileType || '').trim());
}

export function getUploadedCashFileGroup(item) {
  const ft = String(item?.parsed?.fileType || item?.fileType || '').trim();
  if (isBankOrAcquirerFileType(ft)) return 'bank';
  if (isPdvSystemFileType(ft)) return 'pdv';
  return 'unknown';
}

export function getUploadedCashFileDisplayOrder(item) {
  const ft = String(item?.parsed?.fileType || item?.fileType || '').trim();
  if (BANK_PRIORITY_MAP[ft] !== undefined) return BANK_PRIORITY_MAP[ft];
  if (PDV_PRIORITY_MAP[ft] !== undefined) return PDV_PRIORITY_MAP[ft];
  return 90;
}

/**
 * Ordena relatórios colocando Bancos & Maquininhas no topo e arquivos do PDV em seguida,
 * mantendo ordenação estável para itens da mesma prioridade.
 */
export function sortUploadedCashFilesBankFirst(files = []) {
  if (!Array.isArray(files) || files.length <= 1) {
    return Array.isArray(files) ? [...files] : [];
  }
  return files
    .map((item, idx) => ({ item, idx }))
    .sort((a, b) => {
      const pa = getUploadedCashFileDisplayOrder(a.item);
      const pb = getUploadedCashFileDisplayOrder(b.item);
      if (pa !== pb) return pa - pb;
      return a.idx - b.idx;
    })
    .map((entry) => entry.item);
}

function inferBankLabelFromCodeOrName(bankCode = '', bankKey = '', bankLabelRaw = '', fileName = '') {
  const raw = String(bankLabelRaw || '').replace(/\s*[•·]+.*$/, '').trim();
  if (raw && !/^banco ofx$/i.test(raw) && !/^extrato banc[áa]rio$/i.test(raw)) {
    if (/\bc6\b/i.test(raw)) return 'C6 Bank';
    if (/itau|ita[uú]/i.test(raw)) return 'Itaú';
    return raw;
  }

  const combined = `${bankCode} ${bankKey} ${fileName}`.toLowerCase();
  if (combined.includes('336') || /\bc6[\s_-]?bank\b|\bc6_?336\b|\bc6\b/.test(combined)) {
    return 'C6 Bank';
  }
  if (combined.includes('341') || combined.includes('itau') || combined.includes('itaú')) {
    return 'Itaú';
  }
  if (combined.includes('237') || combined.includes('bradesco')) {
    return 'Bradesco';
  }
  if (combined.includes('033') || combined.includes('santander')) {
    return 'Santander';
  }
  if (combined.includes('001') || combined.includes('brasil') || combined.includes('bb_')) {
    return 'Banco do Brasil';
  }
  if (combined.includes('077') || /\binter\b/.test(combined)) {
    return 'Banco Inter';
  }
  if (combined.includes('260') || combined.includes('nubank')) {
    return 'Nubank';
  }
  if (combined.includes('748') || combined.includes('sicredi')) {
    return 'Sicredi';
  }
  if (combined.includes('756') || combined.includes('sicoob')) {
    return 'Sicoob';
  }
  return 'Banco OFX';
}

/**
 * Resolve metadados visuais da instituição financeira / origem do relatório
 * para exibir logo oficial do Banco/Maquininha ou badge PDV diretamente no card do arquivo.
 */
export function resolveUploadedFileInstitutionMeta(item) {
  const parsed = item?.parsed || item || {};
  const ft = String(parsed?.fileType || '').trim();
  const sum = parsed?.summary && typeof parsed.summary === 'object' ? parsed.summary : {};
  const firstRow = Array.isArray(parsed?.rows) && parsed.rows.length > 0 ? parsed.rows[0] : {};
  const fileName = String(item?.fileName || parsed?.fileName || '');

  if (ft === 'extrato_ofx' || ft === 'extrato_generico') {
    const bankCode = String(sum.bankCode || firstRow?.bankCode || '').trim();
    const bankKey = String(sum.bankKey || firstRow?.bankKey || '').trim();
    const acctLast4 = String(sum.acctLast4 || firstRow?.acctLast4 || '').trim();
    const bankLabel = inferBankLabelFromCodeOrName(
      bankCode,
      bankKey,
      sum.bankLabel || firstRow?.bankLabel || firstRow?.bankName || '',
      fileName
    );
    return {
      group: 'bank',
      badgeKind: 'ofx',
      bankLabel,
      acctLast4,
      typeShortLabel: ft === 'extrato_ofx' ? 'Extrato OFX' : 'Extrato Banco'
    };
  }

  if (ft === 'adquirente_c6pay') {
    return {
      group: 'bank',
      badgeKind: 'c6pay',
      bankLabel: 'C6 Pay',
      acctLast4: '',
      typeShortLabel: 'Maquininha'
    };
  }

  if (ft === 'adquirente_rede') {
    return {
      group: 'bank',
      badgeKind: 'rede',
      bankLabel: 'Rede',
      acctLast4: '',
      typeShortLabel: 'Maquininha'
    };
  }

  if (isPdvSystemFileType(ft)) {
    return {
      group: 'pdv',
      badgeKind: 'pdv',
      bankLabel: 'PDV',
      acctLast4: '',
      typeShortLabel: ''
    };
  }

  return {
    group: 'unknown',
    badgeKind: 'unknown',
    bankLabel: '',
    acctLast4: '',
    typeShortLabel: 'Não Reconhecido'
  };
}

function getRowIdentityKeysForDedup(fileType, row) {
  if (!row || typeof row !== 'object') return [];
  const amt = Math.round(Number(row.amountCents || 0));
  const dt = String(row.dateStr || '').trim();
  const time = String(row.timeStr || '').trim();
  const keys = [];

  const fitid = String(row.fitid || '').trim();
  if (fitid && !/^(0+|n\/?a|none|-)$/i.test(fitid)) {
    keys.push(`id:${fitid}|${dt}|${amt}`);
  }
  const nsu = String(row.nsu || '').trim();
  if (nsu && nsu !== '-') {
    keys.push(`nsu:${nsu}|${amt}`);
  }
  const txId = String(row.transactionId || '').trim();
  if (txId && txId !== '-') {
    keys.push(`tx:${txId}|${amt}`);
  }

  const ref = String(row.refnum || '').trim();
  const memo = String(row.memo || row.bandeira || row.subType || row.ofxClass || '')
    .trim()
    .toUpperCase()
    .slice(0, 32);
  keys.push(`sig:${fileType}|${dt}|${time}|${amt}|${ref}|${memo}`);
  return keys;
}

function getBankScopeToken(parsed) {
  const ft = String(parsed?.fileType || '').trim();
  const sum = parsed?.summary && typeof parsed.summary === 'object' ? parsed.summary : {};
  const firstRow = Array.isArray(parsed?.rows) && parsed.rows.length > 0 ? parsed.rows[0] : {};
  if (ft === 'adquirente_rede') {
    const terms = Array.isArray(sum.terminalCodes) && sum.terminalCodes.length > 0
      ? sum.terminalCodes.join(',')
      : String(firstRow?.terminalCode || '').trim();
    const cnpjs = Array.isArray(sum.cnpjs) && sum.cnpjs.length > 0
      ? sum.cnpjs.join(',')
      : String(firstRow?.cnpj || '').replace(/\D/g, '');
    return `rede|${terms}|${cnpjs}`;
  }
  return `${sum.bankKey || firstRow?.bankKey || ''}|${sum.acctLast4 || firstRow?.acctLast4 || ''}|${sum.bankCode || firstRow?.bankCode || ''}`;
}

function countRowCoverage(sourceRows, containerRows, fileType) {
  if (!Array.isArray(sourceRows) || sourceRows.length === 0 || !Array.isArray(containerRows) || containerRows.length === 0) {
    return { matched: 0, total: Array.isArray(sourceRows) ? sourceRows.length : 0, isFullSubset: false };
  }
  const containerCounts = new Map();
  for (const r of containerRows) {
    const rowKeys = getRowIdentityKeysForDedup(fileType, r);
    for (const k of rowKeys) {
      containerCounts.set(k, (containerCounts.get(k) || 0) + 1);
    }
  }

  let matched = 0;
  for (const r of sourceRows) {
    const rowKeys = getRowIdentityKeysForDedup(fileType, r);
    const hitKey = rowKeys.find((k) => (containerCounts.get(k) || 0) > 0);
    if (hitKey) {
      matched += 1;
      containerCounts.set(hitKey, containerCounts.get(hitKey) - 1);
    }
  }

  return {
    matched,
    total: sourceRows.length,
    isFullSubset: matched === sourceRows.length
  };
}

function getEffectivePeriodAndTotal(item) {
  const p = item?.parsed || {};
  const sum = p?.summary && typeof p.summary === 'object' ? p.summary : {};
  const rows = Array.isArray(p?.rows) ? p.rows : [];
  const origStart = String(sum.originalPeriodStart || p?.periodStart || '').trim();
  const origEnd = String(sum.originalPeriodEnd || p?.periodEnd || '').trim();
  const origTotal = Number(sum.originalTotalRows ?? rows.length);
  return { origStart, origEnd, origTotal };
}

function isSameNormalizedLockedFile(existing, incoming) {
  const exName = normalizeUploadFileName(existing?.fileName);
  const inName = normalizeUploadFileName(incoming?.fileName);
  if (!exName || !inName || exName !== inName) return false;
  const exSize = Number(existing?.fileSizeBytes || 0);
  const inSize = Number(incoming?.fileSizeBytes || 0);
  if (exSize > 0 && inSize > 0 && exSize !== inSize) return false;
  const exType = String(existing?.parsed?.fileType || '');
  const inType = String(incoming?.parsed?.fileType || '');
  return exType === inType;
}

function isIdenticalPdvSingleton(existing, incoming) {
  if (!existing || !incoming) return false;
  const exParsed = existing?.parsed || {};
  const inParsed = incoming?.parsed || {};
  if (exParsed.fileType !== inParsed.fileType) return false;

  const exSize = Number(existing?.fileSizeBytes || 0);
  const inSize = Number(incoming?.fileSizeBytes || 0);
  const exNorm = normalizeUploadFileName(existing?.fileName);
  const inNorm = normalizeUploadFileName(incoming?.fileName);
  const exRows = Array.isArray(exParsed.rows) ? exParsed.rows : [];
  const inRows = Array.isArray(inParsed.rows) ? inParsed.rows : [];

  if (exParsed.periodStart !== inParsed.periodStart || exParsed.periodEnd !== inParsed.periodEnd) {
    return false;
  }

  if (exRows.length > 0 && inRows.length > 0) {
    if (exRows.length !== inRows.length) return false;
    const cov = countRowCoverage(inRows, exRows, inParsed.fileType);
    return cov.isFullSubset;
  }

  const exRaw = String(existing?.textContent || exParsed?.summary?.rawText || '').trim();
  const inRaw = String(incoming?.textContent || inParsed?.summary?.rawText || '').trim();
  if (exRaw && inRaw) {
    return exRaw === inRaw;
  }

  if (exNorm && exNorm === inNorm && exSize > 0 && inSize > 0 && exSize === inSize) {
    return true;
  }

  const exSum = JSON.stringify(exParsed.summary || {});
  const inSum = JSON.stringify(inParsed.summary || {});
  return exSum === inSum;
}

/**
 * Avalia se um arquivo que o usuário tenta importar já existe (duplicado exato,
 * cópia renomeada `(1)`, reupload pós-compactação ou subconjunto 100% contido em outro relatório).
 */
export function evaluateIncomingCashFileDuplicate(existingFiles = [], incomingItem) {
  const safeExisting = Array.isArray(existingFiles) ? existingFiles : [];
  if (!incomingItem) {
    return { isDuplicate: false, matchedExisting: null, reason: '', replacesExistingIds: [] };
  }

  const inParsed = incomingItem.parsed || {};
  const inType = String(inParsed.fileType || '');
  const inStatus = String(inParsed.status || '');
  const inKey = buildCashFileDedupKey(incomingItem);
  const inNormName = normalizeUploadFileName(incomingItem.fileName);
  const inSize = Number(incomingItem.fileSizeBytes || 0);
  const inScope = getBankScopeToken(inParsed);
  const inRows = Array.isArray(inParsed.rows) ? inParsed.rows : [];
  const inPeriodMeta = getEffectivePeriodAndTotal(incomingItem);

  // 1) Se arquivo estava pendente de senha e entrou versão já desbloqueada ou duplicada pendente:
  if (inStatus === 'password_required' || inStatus === 'error') {
    const dupPending = safeExisting.find((ex) => {
      if (ex?.parsed?.status === 'ok' && isSameNormalizedLockedFile({ ...ex, parsed: { ...ex.parsed, fileType: inType } }, incomingItem)) {
        return true;
      }
      return ex?.parsed?.status === inStatus && isSameNormalizedLockedFile(ex, incomingItem);
    });
    if (dupPending) {
      return {
        isDuplicate: true,
        matchedExisting: dupPending,
        reason: `Arquivo "${incomingItem.fileName}" já está na fila com o mesmo tamanho/conteúdo de "${dupPending.fileName}".`,
        replacesExistingIds: []
      };
    }
    return { isDuplicate: false, matchedExisting: null, reason: '', replacesExistingIds: [] };
  }

  // 2) Singletons do PDV: recusa se for exatamente o mesmo relatório; substitui apenas se houver atualização real
  if (inKey.startsWith('singleton:')) {
    const sameTypeExisting = safeExisting.find((ex) => String(ex?.parsed?.fileType || '') === inType);
    if (!sameTypeExisting) {
      return { isDuplicate: false, matchedExisting: null, reason: '', replacesExistingIds: [] };
    }
    if (isIdenticalPdvSingleton(sameTypeExisting, incomingItem)) {
      return {
        isDuplicate: true,
        matchedExisting: sameTypeExisting,
        reason: `Relatório do PDV idêntico a "${sameTypeExisting.fileName}" já carregado neste fechamento.`,
        replacesExistingIds: []
      };
    }
    return {
      isDuplicate: false,
      matchedExisting: sameTypeExisting,
      reason: '',
      replacesExistingIds: [sameTypeExisting.id]
    };
  }

  // 3) Relatórios de Banco / Maquininha (OFX, C6 Pay, Rede) e outros
  const replacesExistingIds = [];

  for (const ex of safeExisting) {
    if (!ex) continue;
    const exParsed = ex.parsed || {};
    const exType = String(exParsed.fileType || '');
    const exKey = buildCashFileDedupKey(ex);

    // 3a) Se havia versão pendente de senha do mesmo arquivo e agora chegou versão desbloqueada: substitui a bloqueada
    if (exParsed.status === 'password_required' && isSameNormalizedLockedFile({ ...ex, parsed: { ...ex.parsed, fileType: inType } }, incomingItem)) {
      replacesExistingIds.push(ex.id);
      continue;
    }

    if (exParsed.status !== 'ok') continue;

    // 3b) Mesmo dedupKey determinístico (mesmo conteúdo exato ou mesmo vazio+nome+período)
    if (inKey === exKey) {
      return {
        isDuplicate: true,
        matchedExisting: ex,
        reason: `Relatório duplicado: "${incomingItem.fileName}" tem exatamente o mesmo conteúdo de "${ex.fileName}".`,
        replacesExistingIds: []
      };
    }

    if (exType !== inType) continue;

    const exNormName = normalizeUploadFileName(ex.fileName);
    const exSize = Number(ex.fileSizeBytes || 0);
    const exScope = getBankScopeToken(exParsed);
    const exRows = Array.isArray(exParsed.rows) ? exParsed.rows : [];
    const exPeriodMeta = getEffectivePeriodAndTotal(ex);

    // 3c) Reenvio do mesmo arquivo original após compactação na nuvem:
    // arquivo salvo foi compactado (ex.: 47 -> 0 ou 5 linhas), mas preserva fileName normalizado e originalPeriod/Total
    const sameNormalizedName = Boolean(inNormName && exNormName && inNormName === exNormName);
    const sameFileSize = inSize > 0 && exSize > 0 && inSize === exSize;
    const conflictingOriginalPeriod =
      Boolean(exPeriodMeta.origStart && inPeriodMeta.origStart) &&
      (exPeriodMeta.origStart !== inPeriodMeta.origStart || exPeriodMeta.origEnd !== inPeriodMeta.origEnd);
    const eitherCompactedOrEmpty =
      exRows.length === 0 ||
      inRows.length === 0 ||
      exRows.length !== exPeriodMeta.origTotal ||
      inRows.length !== inPeriodMeta.origTotal;
    const sameOriginalWindow =
      Boolean(inPeriodMeta.origStart && exPeriodMeta.origStart && inPeriodMeta.origStart === exPeriodMeta.origStart) &&
      Boolean(inPeriodMeta.origEnd && exPeriodMeta.origEnd && inPeriodMeta.origEnd === exPeriodMeta.origEnd) &&
      inPeriodMeta.origTotal === exPeriodMeta.origTotal;

    if (!conflictingOriginalPeriod && eitherCompactedOrEmpty && sameNormalizedName && (sameFileSize || sameOriginalWindow)) {
      return {
        isDuplicate: true,
        matchedExisting: ex,
        reason: `Relatório já importado: "${incomingItem.fileName}" corresponde ao arquivo "${ex.fileName}" (${exPeriodMeta.origStart || 'mesmo período'}).`,
        replacesExistingIds: []
      };
    }

    // 3d) Verificação por cobertura de transações dentro do mesmo banco/conta/adquirente
    if (inScope === exScope && inRows.length > 0 && exRows.length > 0) {
      const incomingCoveredByExisting = countRowCoverage(inRows, exRows, inType);
      if (incomingCoveredByExisting.isFullSubset) {
        return {
          isDuplicate: true,
          matchedExisting: ex,
          reason: `Todos os ${inRows.length} lançamento(s) de "${incomingItem.fileName}" já constam em "${ex.fileName}".`,
          replacesExistingIds: []
        };
      }

      const existingCoveredByIncoming = countRowCoverage(exRows, inRows, inType);
      if (existingCoveredByIncoming.isFullSubset && inRows.length > exRows.length) {
        replacesExistingIds.push(ex.id);
      }
    }
  }

  return {
    isDuplicate: false,
    matchedExisting: null,
    reason: '',
    replacesExistingIds
  };
}

/**
 * Filtra lote de upload na entrada recusando qualquer relatório duplicado e mantendo apenas
 * os arquivos válidos novos (ou versões mais completas que substituem subconjuntos).
 */
export function filterIncomingCashFilesAgainstExisting(existingFiles = [], incomingItems = []) {
  let pool = Array.isArray(existingFiles) ? [...existingFiles] : [];
  const acceptedItems = [];
  const rejectedDuplicates = [];
  const replacedIds = new Set();

  for (const item of Array.isArray(incomingItems) ? incomingItems : []) {
    if (!item) continue;
    const evaluation = evaluateIncomingCashFileDuplicate(pool, item);
    if (evaluation.isDuplicate) {
      rejectedDuplicates.push({
        fileName: item.fileName,
        duplicateOfFileName: evaluation.matchedExisting?.fileName || '',
        reason: evaluation.reason
      });
      continue;
    }

    if (evaluation.replacesExistingIds.length > 0) {
      const replaceSet = new Set(evaluation.replacesExistingIds);
      for (const id of evaluation.replacesExistingIds) {
        replacedIds.add(id);
      }
      pool = pool.filter((p) => !replaceSet.has(p.id));
    }
    pool.push(item);
    acceptedItems.push(item);
  }

  return {
    nextFiles: sortUploadedCashFilesBankFirst(pool),
    acceptedItems,
    rejectedDuplicates,
    replacedCount: replacedIds.size
  };
}

/**
 * Higieniza duplicidades idênticas já presentes em uma lista de arquivos carregados (ex.: rascunho legado salvo),
 * preservando sempre o primeiro exemplar de cada arquivo único e mantendo ordem Bancos-primeiro.
 */
export function sanitizeDuplicateUploadedCashFiles(files = []) {
  const res = filterIncomingCashFilesAgainstExisting([], files);
  return {
    files: res.nextFiles,
    removedDuplicates: res.rejectedDuplicates
  };
}
