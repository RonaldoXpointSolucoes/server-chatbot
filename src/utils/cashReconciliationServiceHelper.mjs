/**
 * Helpers puros de serialização, validação e agregação histórica para Conferência de Caixa.
 */
import { addDaysIso, parseMesasTransferidasEntry, parseMoneyToCents } from './cashFileParsers.mjs';
import {
  DEFAULT_FORMULA_CONFIG,
  OPERATIONAL_DAY_CUTOFF_SEC,
  classifyOfxCredit,
  evaluateNonPdvTransferCandidate,
  isC6PayUtcNightShiftRow,
  normalizePdvPayment
} from './cashFormulaRules.mjs';
import {
  enrichCancellationRecord,
  findMatchingPdvOperationsForAudit,
  normalizeOrderNumber
} from './cashOperationItemsHelper.mjs';
import { computePendingChecklistState } from './cashPendingChecklistHelper.mjs';

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function compactParsedFileForClosingPeriod(file, referenceDate, periodDiag) {
  const baseRows = Array.isArray(file?.rows) ? file.rows : [];
  const targetStart = ISO_DATE_RE.test(String(periodDiag?.targetStartDate || ''))
    ? periodDiag.targetStartDate
    : (ISO_DATE_RE.test(String(referenceDate || '')) ? referenceDate : '');
  const targetEnd = ISO_DATE_RE.test(String(periodDiag?.targetEndDate || ''))
    ? periodDiag.targetEndDate
    : targetStart;

  if (!targetStart || baseRows.length === 0) {
    return {
      fileName: file.fileName,
      fileType: file.fileType,
      status: file.status,
      periodStart: file.periodStart || '',
      periodEnd: file.periodEnd || '',
      warnings: file.warnings || [],
      rows: baseRows,
      summary: file.summary || {}
    };
  }

  const nextDayAfterEnd = addDaysIso(targetEnd, 1);
  const baseSummary = { ...(file.summary || {}) };
  const origStart = String(baseSummary.originalPeriodStart || file.periodStart || '').trim();
  const origEnd = String(baseSummary.originalPeriodEnd || file.periodEnd || '').trim();
  const origTotalRows = Number(baseSummary.originalTotalRows ?? baseRows.length);
  const isSingleDayC6Virada =
    file.fileType === 'adquirente_c6pay' &&
    baseSummary.isSingleDayVirada !== false &&
    ISO_DATE_RE.test(origStart) &&
    origStart === origEnd;

  const resolveCompactRowDate = (r) => {
    const dt = String(r?.dateStr || '');
    if (!ISO_DATE_RE.test(dt)) return '';
    const rowHasTime = r?.hasTime !== undefined ? Boolean(r.hasTime) : Boolean(r?.timeStr);
    if (
      isSingleDayC6Virada &&
      isC6PayUtcNightShiftRow({
        reportSingleDay: origStart,
        dateStr: dt,
        hasTime: rowHasTime,
        secondsOfDay: r?.secondsOfDay
      })
    ) {
      return origStart;
    }
    return dt;
  };

  let hasDatedRows = false;
  let hasOutOfRange = false;
  for (const r of baseRows) {
    const dt = resolveCompactRowDate(r);
    if (!ISO_DATE_RE.test(dt)) continue;
    hasDatedRows = true;
    if (dt < targetStart || dt > nextDayAfterEnd) {
      hasOutOfRange = true;
      break;
    }
  }

  const normalizedRows = hasDatedRows && hasOutOfRange
    ? baseRows.filter((r) => {
        const dt = resolveCompactRowDate(r);
        if (!ISO_DATE_RE.test(dt)) return true;
        return dt >= targetStart && dt <= nextDayAfterEnd;
      })
    : baseRows;

  if (hasDatedRows && hasOutOfRange && origStart && origEnd && (origStart !== targetStart || origEnd !== targetEnd)) {
    baseSummary.originalPeriodStart = origStart;
    baseSummary.originalPeriodEnd = origEnd;
    baseSummary.originalTotalRows = origTotalRows;
  }

  const shouldUpdatePeriodToTarget = hasDatedRows && hasOutOfRange && normalizedRows.length > 0;

  return {
    fileName: file.fileName,
    fileType: file.fileType,
    status: file.status,
    periodStart: shouldUpdatePeriodToTarget ? targetStart : (origStart || file.periodStart || ''),
    periodEnd: shouldUpdatePeriodToTarget ? targetEnd : (origEnd || file.periodEnd || ''),
    warnings: file.warnings || [],
    rows: normalizedRows,
    summary: baseSummary
  };
}

function quickStableHash(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

/**
 * Gera uma chave determinística de deduplicação no upload para evitar arquivos idênticos repetidos
 * (ex.: reenvio do mesmo C6 Pay ou OFX, mesmo renomeado pelo navegador com " (1)").
 */
export function buildCashFileDedupKey(item) {
  const SINGLETON_SYSTEM_TYPES = new Set([
    'pdv_vendas',
    'pdv_itens_vendidos',
    'pdv_cancelamentos',
    'pdv_descontos',
    'rel_conferencia',
    'fechamento_txt',
    'fechamento_resumo_txt'
  ]);
  const parsed = item?.parsed;
  const fType = String(parsed?.fileType || '');
  if (fType && SINGLETON_SYSTEM_TYPES.has(fType)) {
    return `singleton:${fType}`;
  }

  const normName = String(item?.fileName || '')
    .trim()
    .toLowerCase()
    .replace(/\s*\(\d+\)(?=\.[^.]+$)/, '')
    .replace(/\s+/g, ' ');
  const sizeBytes = Number(item?.fileSizeBytes || 0);

  if (parsed?.status === 'ok') {
    const rows = Array.isArray(parsed.rows) ? parsed.rows : [];
    const sum = parsed.summary || {};
    const redeScope =
      fType === 'adquirente_rede'
        ? `|${Array.isArray(sum.terminalCodes) ? sum.terminalCodes.join(',') : ''}|${Array.isArray(sum.cnpjs) ? sum.cnpjs.join(',') : ''}`
        : '';
    const bankScope = `${sum.bankKey || ''}|${sum.acctLast4 || ''}|${sum.bankCode || ''}${redeScope}`;
    if (rows.length > 0) {
      const totalCents = rows.reduce((acc, r) => acc + Math.round(Number(r?.amountCents || 0)), 0);
      const sig = rows
        .map((r) => [
          r?.dateStr || '',
          r?.timeStr || '',
          Math.round(Number(r?.amountCents || 0)),
          r?.fitid || r?.nsu || r?.transactionId || r?.refnum || '',
          r?.category || '',
          r?.subType || r?.ofxClass || '',
          String(r?.memo || r?.bandeira || '').trim().toUpperCase().slice(0, 40)
        ].join(':'))
        .join('\n');
      return `fp:${fType}|${bankScope}|${parsed.periodStart || ''}|${parsed.periodEnd || ''}|${rows.length}|${totalCents}|${quickStableHash(sig)}`;
    }
    return `empty:${fType}|${bankScope}|${parsed.periodStart || ''}|${parsed.periodEnd || ''}|${normName}`;
  }

  return `raw:${fType}|${parsed?.status || 'unknown'}|${normName}|${sizeBytes}`;
}

export const SESSION_LIST_COLUMNS = [
  'id',
  'tenant_id',
  'reference_date',
  'shift_label',
  'store_name',
  'operator_name',
  'status',
  'health_score',
  'system_total_cents',
  'real_total_cents',
  'diff_cents',
  'cash_drawer_counted_cents',
  'cash_sangria_cents',
  'cash_notes',
  'created_by_email',
  'closed_at',
  'created_at',
  'updated_at'
].join(', ');

export function parseUiMoneyInputToCents(raw) {
  if (raw === null || raw === undefined) return null;
  const trimmed = String(raw).trim();
  if (!trimmed || trimmed === '-') return null;
  return parseMoneyToCents(trimmed);
}

export function isMissingCashTableError(error) {
  if (!error) return false;
  const code = String(error.code || '').toUpperCase();
  const msg = String(error.message || '').toLowerCase();
  return (
    code === 'PGRST205' ||
    code === '42P01' ||
    msg.includes('could not find the table') ||
    msg.includes('does not exist')
  );
}

const FORCED_MARKER_RE = /\s*\[FOR[ÇC]ADO 100%([^\]]*)\]/gi;

export function stripForcedCashMarkerTag(rawNotes) {
  return String(rawNotes || '')
    .replace(FORCED_MARKER_RE, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function buildForcedCashMarkerTag(forcedBalanced, rawScore = 0, diffCents = 0) {
  if (!forcedBalanced || !forcedBalanced.enabled) return '';
  const cleanReason = String(forcedBalanced.reason || '')
    .replace(/[\[\]|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
  const safeScore = Math.max(0, Math.min(100, Math.round(Number(forcedBalanced.rawHealthScoreBeforeForce ?? rawScore ?? 0))));
  const safeDiff = Math.round(Number(forcedBalanced.rawDiffCents ?? diffCents ?? 0));
  return `[FORÇADO 100%|real:${safeScore}|dif:${safeDiff}${cleanReason ? `|motivo:${cleanReason}` : ''}]`;
}

export function composeCashNotesWithForcedTag(notes, forcedBalanced, rawScore = 0, diffCents = 0) {
  const cleanUserNotes = stripForcedCashMarkerTag(notes || '');
  const tag = buildForcedCashMarkerTag(forcedBalanced, rawScore, diffCents);
  return [cleanUserNotes, tag].filter(Boolean).join(' ').trim() || null;
}

export function parseForcedCashMetaFromSession(sessionRow = {}, manualInputs = null) {
  const inputsForced = manualInputs?.forcedBalanced || sessionRow?.reconciled_summary?.manualInputs?.forcedBalanced;
  if (inputsForced && inputsForced.enabled) {
    return {
      isForced: true,
      rawScore: Math.max(0, Math.min(100, Math.round(Number(inputsForced.rawHealthScoreBeforeForce ?? 0)))),
      diffCents: Math.round(Number(inputsForced.rawDiffCents ?? sessionRow?.diff_cents ?? 0)),
      reason: String(inputsForced.reason || '').trim()
    };
  }

  const rawNotes = String(sessionRow?.cash_notes || '');
  const markerMatch = rawNotes.match(/\[FOR[ÇC]ADO 100%([^\]]*)\]/i);
  if (markerMatch) {
    const inner = String(markerMatch[1] || '');
    const realMatch = inner.match(/\|real:(\d+)/i);
    const difMatch = inner.match(/\|dif:(-?\d+)/i);
    const reasonMatch = inner.match(/\|motivo:([^|\]]+)/i);
    return {
      isForced: true,
      rawScore: realMatch ? Number(realMatch[1]) : null,
      diffCents: difMatch ? Number(difMatch[1]) : Math.round(Number(sessionRow?.diff_cents || 0)),
      reason: reasonMatch ? String(reasonMatch[1]).trim() : ''
    };
  }

  const score = Number(sessionRow?.health_score ?? 0);
  const diffCents = Math.round(Number(sessionRow?.diff_cents ?? 0));
  const status = String(sessionRow?.status || '');
  if (score >= 100 && (Math.abs(diffCents) > 100 || (status && status !== 'balanced' && status !== 'draft'))) {
    return {
      isForced: true,
      rawScore: null,
      diffCents,
      reason: ''
    };
  }

  return {
    isForced: false,
    rawScore: score,
    diffCents,
    reason: ''
  };
}

export function buildSessionPersistencePayload({
  tenantId,
  userEmail = '',
  parsedFiles = [],
  result = {},
  manualInputs = {},
  manualResolutions = [],
  aiAnalysis = null,
  pdvApiSource = null,
  markClosed = false,
  preservedClosedAt = null
}) {
  if (!tenantId || !String(tenantId).trim()) {
    throw new Error('tenantId é obrigatório para persistir a conferência de caixa.');
  }

  const cleanTenantId = String(tenantId).trim();
  const nowIso = new Date().toISOString();

  // Guarda snapshot compacto dos arquivos parseados normalizado para a competência do fechamento
  const parsedFilesSnapshot = (parsedFiles || [])
    .filter(f => f && f.status === 'ok')
    .map(f => compactParsedFileForClosingPeriod(f, result?.referenceDate, result?.periodDiagnostics));

  const forcedMeta = manualInputs?.forcedBalanced?.enabled
    ? manualInputs.forcedBalanced
    : result?.forcedBalanced?.enabled
      ? result.forcedBalanced
      : null;
  const rawScoreBeforeForce = Number(result?.rawHealthScore ?? result?.healthBreakdown?.rawHealthScore ?? result?.healthScore ?? 0);
  const persistedCashNotes = composeCashNotesWithForcedTag(
    manualInputs.notes || '',
    forcedMeta,
    rawScoreBeforeForce,
    result?.diffTotalCents ?? 0
  );

  const sessionPayload = {
    tenant_id: cleanTenantId,
    reference_date: result.referenceDate || new Date().toISOString().slice(0, 10),
    shift_label: manualInputs.shiftLabel || 'Diário',
    store_name: result.storeName || null,
    operator_name: result.operatorName || null,
    status: result.status || 'draft',
    health_score: Number(result.healthScore ?? 0),
    system_total_cents: Math.round(Number(result.systemTotalCents || 0)),
    real_total_cents: Math.round(Number(result.realTotalCents || 0)),
    diff_cents: Math.round(Number(result.diffTotalCents || 0)),
    cash_drawer_counted_cents: manualInputs.cashCountedCents !== undefined && manualInputs.cashCountedCents !== null
      ? Math.round(Number(manualInputs.cashCountedCents))
      : null,
    cash_sangria_cents: Math.round(Number(result.cashDrawerSummary?.sangriaCents || 0)),
    cash_notes: persistedCashNotes,
    reconciled_summary: {
      mirrorRows: result.mirrorRows || [],
      cashDrawerSummary: result.cashDrawerSummary || {},
      financialMetrics: result.financialMetrics || {},
      reportCompleteness: result.reportCompleteness || null,
      periodDiagnostics: result.periodDiagnostics || null,
      auditInsights: result.auditInsights || null,
      manualInputs,
      manualResolutions,
      parsedFilesSnapshot,
      ...((pdvApiSource || result?.pdvApiSource) ? { pdvApiSource: pdvApiSource || result.pdvApiSource } : {})
    },
    ai_last_analysis: aiAnalysis || null,
    created_by_email: userEmail || null,
    closed_at: markClosed ? (preservedClosedAt || nowIso) : null
  };

  const filePayloads = (parsedFiles || []).map((f, idx) => {
    const snap = f?.status === 'ok'
      ? compactParsedFileForClosingPeriod(f, result?.referenceDate, result?.periodDiagnostics)
      : null;
    const rowsForCount = snap ? snap.rows : f.rows;
    return {
      tenant_id: cleanTenantId,
      file_name: f.fileName || 'arquivo',
      file_type: f.fileType || 'unknown',
      file_size_bytes: Number(f.fileSizeBytes || 0),
      period_start: (snap?.periodStart || f.periodStart || ''),
      period_end: (snap?.periodEnd || f.periodEnd || ''),
      row_count: Array.isArray(rowsForCount) ? rowsForCount.length : 0,
      parse_status: f.status === 'ok' ? (f.warnings?.length ? 'warning' : 'ok') : 'error',
      parse_warnings: f.warnings || [],
      raw_summary: f.summary || {},
      _idx: idx
    };
  }).map(({ _idx, ...rest }) => rest);

  const itemPayloads = [];
  const pushItem = (item, matchStatus, groupId = null, reason = null) => {
    itemPayloads.push({
      tenant_id: cleanTenantId,
      item_key: String(item.id || `${item.side}_${itemPayloads.length}`),
      side: item.side || 'system',
      source: item.source || 'pdv',
      category: item.category || 'outros',
      sub_category: item.subCategory || null,
      occurred_at: item.timeStr || null,
      amount_cents: Math.round(Number(item.amountCents || 0)),
      net_amount_cents: item.netAmountCents !== undefined && item.netAmountCents !== null ? Math.round(Number(item.netAmountCents)) : null,
      fee_cents: Math.round(Number(item.feeCents || 0)),
      reference_code: item.referenceCode || null,
      description: item.description || null,
      terminal_name: item.terminalName || null,
      operator_name: item.operatorName || null,
      match_status: matchStatus,
      match_group_id: groupId,
      match_reason: reason,
      metadata: item.metadata || {}
    });
  };

  for (const pair of result.matchedPairs || []) {
    for (const s of pair.systemItems || []) pushItem(s, pair.matchType || 'matched_exact', pair.id, pair.reasonText);
    for (const r of pair.realItems || []) pushItem(r, pair.matchType || 'matched_exact', pair.id, pair.reasonText);
  }
  for (const sug of result.suggestions || []) {
    for (const s of sug.systemItems || []) pushItem(s, 'suggested', sug.id, sug.reasonText);
    for (const r of sug.realItems || []) pushItem(r, 'suggested', sug.id, sug.reasonText);
  }
  for (const item of result.missingInBank || []) pushItem(item, 'unmatched_missing_in_bank');
  for (const item of result.extraInBank || []) pushItem(item, 'unmatched_extra_in_bank');
  for (const item of result.deduplicatedItems || []) pushItem(item, 'deduplicated_ofx', item.linkedOfxId || null, item.matchReason);
  for (const item of result.nonPdvItems || []) pushItem(item, 'ignored_non_pdv');
  for (const item of result.notAuthorizedItems || []) pushItem(item, 'not_authorized');

  return { sessionPayload, filePayloads, itemPayloads };
}

function compareTimestampsAsc(a, b) {
  const sa = String(a || '').trim();
  const sb = String(b || '').trim();
  if (!sa && !sb) return 0;
  if (!sa) return -1;
  if (!sb) return 1;
  const ta = Date.parse(sa);
  const tb = Date.parse(sb);
  if (Number.isFinite(ta) && Number.isFinite(tb) && ta !== tb) {
    return ta - tb;
  }
  return sa.localeCompare(sb);
}

export function computeHistoricalHealthStats(sessions = []) {
  const valid = Array.isArray(sessions) ? sessions.filter(Boolean) : [];
  if (valid.length === 0) {
    return {
      totalSessions: 0,
      balancedCount: 0,
      forcedBalancedCount: 0,
      balancedRatePct: 0,
      avgHealthScore: 0,
      totalShortageCents: 0,
      totalSurplusCents: 0,
      series: []
    };
  }

  let balancedCount = 0;
  let forcedBalancedCount = 0;
  let scoreSum = 0;
  let totalShortageCents = 0;
  let totalSurplusCents = 0;

  for (const s of valid) {
    if (s.status === 'balanced') balancedCount++;
    if (parseForcedCashMetaFromSession(s).isForced) forcedBalancedCount++;
    scoreSum += Number(s.health_score || 0);
    const diff = Number(s.diff_cents || 0);
    if (diff < 0) totalShortageCents += Math.abs(diff);
    else if (diff > 0) totalSurplusCents += diff;
  }

  const series = valid
    .map((s) => {
      const shiftRaw = String(s.shift_label ?? s.shiftLabel ?? '').trim();
      const operatorRaw = s.operator_name ?? s.operatorName ?? null;
      const operatorName =
        typeof operatorRaw === 'string' && operatorRaw.trim().length > 0
          ? operatorRaw.trim()
          : null;
      const createdAt = String(s.created_at || s.createdAt || '');
      const isDraft = Boolean(s.status === 'draft' || !s.closed_at);
      const forcedMeta = parseForcedCashMetaFromSession(s);

      return {
        id: s.id,
        referenceDate: s.reference_date || s.referenceDate || '',
        status: s.status,
        healthScore: Number(s.health_score || 0),
        systemTotalCents: Number(s.system_total_cents || 0),
        realTotalCents: Number(s.real_total_cents || 0),
        diffCents: Number(s.diff_cents || 0),
        shiftLabel: shiftRaw || 'Diário',
        operatorName,
        createdAt,
        isDraft,
        isForcedBalanced: forcedMeta.isForced,
        forcedReason: forcedMeta.reason || '',
        rawScoreBeforeForce: forcedMeta.rawScore
      };
    })
    .sort((a, b) => {
      const dateCmp = String(a.referenceDate || '').localeCompare(String(b.referenceDate || ''));
      if (dateCmp !== 0) return dateCmp;
      const timeCmp = compareTimestampsAsc(a.createdAt, b.createdAt);
      if (timeCmp !== 0) return timeCmp;
      return String(a.id || '').localeCompare(String(b.id || ''));
    });

  return {
    totalSessions: valid.length,
    balancedCount,
    forcedBalancedCount,
    balancedRatePct: Math.round((balancedCount / valid.length) * 100),
    avgHealthScore: Math.round(scoreSum / valid.length),
    totalShortageCents,
    totalSurplusCents,
    series
  };
}

export const MIRROR_KEY_TO_CATEGORIES = {
  saldo_dinheiro: ['dinheiro'],
  cartao: ['cartao'],
  pix: ['pix'],
  pendentes: ['pendente'],
  ifood: ['ifood'],
  pago_online: ['pago_online'],
  ticket: ['ticket'],
  sem_bandeira: ['sem_bandeira'],
  outros: ['outros', 'pago_online', 'sem_bandeira']
};

export function filterVisibleMirrorRows(mirrorRows = [], categoryRealOverrides = {}, showZeroRows = false) {
  const rows = Array.isArray(mirrorRows) ? mirrorRows : [];
  const overrides = categoryRealOverrides || {};
  const isNonZeroOrOverridden = (row) =>
    Number(row.systemCents || 0) !== 0 ||
    Number(row.realCents || 0) !== 0 ||
    overrides[row.key] !== undefined;

  const hiddenCount = rows.filter(r => !isNonZeroOrOverridden(r)).length;
  const visibleRows = showZeroRows ? rows : rows.filter(isNonZeroOrOverridden);
  return { visibleRows, hiddenCount };
}

export function buildMirrorRowDetails(result = {}, rowKey = '') {
  const categories = MIRROR_KEY_TO_CATEGORIES[rowKey] || [rowKey];
  const catSet = new Set(categories);

  const matchedPairs = (result.matchedPairs || []).filter(
    pair =>
      (pair.systemItems || []).some(s => catSet.has(s.category)) ||
      (pair.realItems || []).some(r => catSet.has(r.category))
  );

  const suggestions = (result.suggestions || []).filter(
    sug =>
      (sug.suggestedTargetCategory && catSet.has(sug.suggestedTargetCategory)) ||
      (sug.systemItems || []).some(s => catSet.has(s.category)) ||
      (sug.realItems || []).some(r => catSet.has(r.category))
  );

  const missingItems = (result.missingInBank || []).filter(s => catSet.has(s.category));
  const extraItems = (result.extraInBank || []).filter(r => catSet.has(r.category));

  const systemCategoryItems = (result.systemItems || []).filter(s => catSet.has(s.category));
  const reclassifiedOutItems = (result.systemItems || []).filter(
    s => s.metadata?.reclassifiedFrom && catSet.has(s.metadata.reclassifiedFrom) && !catSet.has(s.category)
  );

  const pendingDebtors = rowKey === 'pendentes' ? (result.financialMetrics?.pendingDebtors || []) : [];
  const saidasDetalhadas = rowKey === 'saldo_dinheiro' ? (result.cashDrawerSummary?.saidasDetalhadas || []) : [];

  const mirrorRow = (result.mirrorRows || []).find((r) => r.key === rowKey) || null;
  const extraCents = extraItems.reduce((acc, item) => acc + Number(item?.amountCents || 0), 0);
  const missingCents = missingItems.reduce((acc, item) => acc + Number(item?.amountCents || 0), 0);
  const netPendingCents = extraCents - missingCents;

  let crossCategoryRealInCents = 0;
  let crossCategorySysOutCents = 0;
  let sameCategoryDeltaCents = 0;
  let posPixCompensatedCents = 0;
  const crossCategoryPairs = [];

  for (const pair of matchedPairs) {
    const reals = Array.isArray(pair?.realItems) ? pair.realItems : [];
    const syss = Array.isArray(pair?.systemItems) ? pair.systemItems : [];
    const rIn = reals.filter((r) => catSet.has(r.category)).reduce((acc, r) => acc + Number(r.amountCents || 0), 0);
    const sIn = syss.filter((s) => catSet.has(s.category)).reduce((acc, s) => acc + Number(s.amountCents || 0), 0);
    const isPureSameCat =
      reals.every((r) => catSet.has(r.category)) && syss.every((s) => catSet.has(s.category));
    const pairNet = rIn - sIn;
    if (!isPureSameCat) {
      if (pairNet > 0) crossCategoryRealInCents += pairNet;
      else if (pairNet < 0) crossCategorySysOutCents += Math.abs(pairNet);
      if (pairNet !== 0) crossCategoryPairs.push(pair);
      if (syss.some((s) => s?.category === 'cartao')) {
        for (const r of reals) {
          if (r?.category === 'pix' && (r.source === 'rede' || r.source === 'c6pay')) {
            posPixCompensatedCents += Number(r.amountCents || 0);
          }
        }
      }
    } else {
      sameCategoryDeltaCents += pairNet;
    }
  }

  const crossCategoryNetCents = crossCategoryRealInCents - crossCategorySysOutCents;
  const matchedRoundingDeltaCents = sameCategoryDeltaCents;
  const mirrorDiffCents = mirrorRow
    ? Number(mirrorRow.diffCents || 0)
    : netPendingCents + crossCategoryNetCents + matchedRoundingDeltaCents;
  const otherDeltaCents = mirrorDiffCents - (netPendingCents + crossCategoryNetCents);
  const relConfHeaderDeltaCents = mirrorRow
    ? mirrorDiffCents - (netPendingCents + crossCategoryNetCents + matchedRoundingDeltaCents)
    : 0;

  const mirrorRowsList = Array.isArray(result?.mirrorRows) ? result.mirrorRows : [];
  const cartaoMirror = mirrorRowsList.find((r) => r?.key === 'cartao') || null;
  const pixMirror = mirrorRowsList.find((r) => r?.key === 'pix') || null;
  const digitalConsolidatedDiffCents = Number.isFinite(Number(result?.digitalDiffCents))
    ? Number(result.digitalDiffCents)
    : Number(cartaoMirror?.diffCents || 0) + Number(pixMirror?.diffCents || 0);
  const cartaoDiffVal = Number(cartaoMirror?.diffCents || 0);
  const pixDiffVal = Number(pixMirror?.diffCents || 0);
  const posPixTotalCents =
    Number(result?.financialMetrics?.pixBreakdown?.redePixCents || 0) +
    Number(result?.financialMetrics?.pixBreakdown?.c6PayPostCutoffCents || 0);
  const hasDigitalCrossCompensation =
    (rowKey === 'cartao' || rowKey === 'pix') &&
    Boolean(
      posPixCompensatedCents > 0 ||
        Number(result?.posPixMatchedToCardCents || 0) > 0 ||
        (cartaoDiffVal < -50 && pixDiffVal > 50) ||
        (cartaoDiffVal > 50 && pixDiffVal < -50) ||
        (posPixTotalCents > 0 && Number(pixMirror?.systemCents || 0) === 0 && Number(cartaoMirror?.systemCents || 0) > 0)
    );

  return {
    categories,
    matchedPairs,
    suggestions,
    missingItems,
    extraItems,
    systemCategoryItems,
    reclassifiedOutItems,
    pendingDebtors,
    saidasDetalhadas,
    reconciliationBridge: {
      extraCents,
      missingCents,
      netPendingCents,
      crossCategoryRealInCents,
      crossCategorySysOutCents,
      crossCategoryNetCents,
      sameCategoryDeltaCents,
      matchedRoundingDeltaCents,
      relConfHeaderDeltaCents,
      otherDeltaCents,
      posPixCompensatedCents,
      digitalConsolidatedDiffCents,
      hasDigitalCrossCompensation,
      mirrorDiffCents,
      crossCategoryPairs
    }
  };
}

/**
 * Escolhe a aba inicial ideal no modal de conciliação detalhada com foco na discrepância real.
 */
export function resolveDetailPanelDefaultTab({
  diffCents = 0,
  extraCount = 0,
  missingCount = 0,
  suggestionsCount = 0,
  matchedCount = 0
} = {}) {
  if (diffCents > 1 && extraCount > 0) return 'sobras';
  if (suggestionsCount > 0) return 'sugestoes';
  if (diffCents < -1 && missingCount > 0) return 'faltas';
  if (extraCount > 0) return 'sobras';
  if (missingCount > 0) return 'faltas';
  if (matchedCount > 0) return 'conciliados';
  return 'todos';
}

/**
 * Sugere o candidato mais provável no PDV (faltas / dinheiro) para conciliar uma sobra em 1 clique.
 */
export function findBestCandidateForSobra(sobraItem, systemPool = [], maxToleranceCents = 200) {
  if (!sobraItem || !Array.isArray(systemPool) || systemPool.length === 0) return null;
  const target = Number(sobraItem.amountCents || 0);
  if (target <= 0) return null;

  let best = null;
  let bestScore = Number.POSITIVE_INFINITY;
  const sobraSec = Number(sobraItem.secondsOfDay || 0);
  const isRedeAm =
    sobraItem.source === 'rede' &&
    !sobraItem.rede12hNormalized &&
    !sobraItem.metadata?.rede12hNormalized &&
    sobraSec < 12 * 3600;

  for (const sys of systemPool) {
    if (!sys) continue;
    const amtDiff = Math.abs(Number(sys.amountCents || 0) - target);
    if (amtDiff > maxToleranceCents) continue;

    const sysSec = Number(sys.secondsOfDay || 0);
    let timeDiff = Math.abs(sysSec - sobraSec);
    if (isRedeAm && sysSec >= 12 * 3600) {
      timeDiff = Math.min(timeDiff, Math.abs(sysSec - (sobraSec + 12 * 3600)));
    }
    const score = amtDiff * 100000 + timeDiff;
    if (score < bestScore) {
      bestScore = score;
      best = {
        item: sys,
        amountDiffCents: amtDiff,
        isExactAmount: amtDiff <= 1,
        timeDiffSec: timeDiff
      };
    }
  }
  return best;
}

function isItemInMadrugadaWindow(it) {
  const sec = Number(it?.secondsOfDay || 0);
  if (sec >= OPERATIONAL_DAY_CUTOFF_SEC) return false;
  // Relatórios da Rede exportam 13:00..16:59 (vespertino) como 01:00..04:59 sem AM/PM
  if (String(it?.source || '').toLowerCase() === 'rede' && sec >= 3600) {
    return false;
  }
  return true;
}

/**
 * Filtra e ordena itens de Faltas/Sobras pelos critérios auxiliares do modal de conciliação.
 */
export function filterAndSortDetailItems(
  items = [],
  {
    query = '',
    sourceFilter = 'all',
    sortBy = 'amount_desc',
    onlyMadrugada = false,
    onlyWithCandidate = false,
    candidateMap = null
  } = {}
) {
  const qLower = String(query || '').trim().toLowerCase();
  const list = (Array.isArray(items) ? items : []).filter((it) => {
    if (!it) return false;
    if (sourceFilter && sourceFilter !== 'all') {
      if (String(it.source || '').toLowerCase() !== String(sourceFilter).toLowerCase()) return false;
    }
    if (onlyMadrugada && !isItemInMadrugadaWindow(it)) return false;
    if (onlyWithCandidate && candidateMap && !candidateMap.has(it.id)) return false;
    if (qLower) {
      const hay = `${it.description || ''} ${it.referenceCode || ''} ${it.operatorName || ''} ${it.terminalName || ''} ${it.source || ''} ${it.timeStr || ''} ${(Number(it.amountCents || 0) / 100).toFixed(2)} ${(Number(it.amountCents || 0) / 100).toFixed(2).replace('.', ',')}`.toLowerCase();
      if (!hay.includes(qLower)) return false;
    }
    return true;
  });

  list.sort((a, b) => {
    if (sortBy === 'amount_desc') return Number(b.amountCents || 0) - Number(a.amountCents || 0);
    if (sortBy === 'amount_asc') return Number(a.amountCents || 0) - Number(b.amountCents || 0);
    if (sortBy === 'time_desc') return Number(b.secondsOfDay || 0) - Number(a.secondsOfDay || 0);
    return Number(a.secondsOfDay || 0) - Number(b.secondsOfDay || 0);
  });

  return list;
}

/**
 * Filtra pares já conciliados automaticamente ou manualmente por busca e origem/regra.
 */
export function filterMatchedPairsForDetail(matchedPairs = [], { query = '', sourceFilter = 'all' } = {}) {
  const qLower = String(query || '').trim().toLowerCase();
  return (Array.isArray(matchedPairs) ? matchedPairs : []).filter((pair) => {
    if (!pair) return false;
    if (sourceFilter && sourceFilter !== 'all') {
      const realSources = (pair.realItems || []).map((r) => String(r.source || '').toLowerCase());
      if (sourceFilter === 'manual') {
        if (pair.matchType !== 'matched_manual') return false;
      } else if (sourceFilter === 'rede_12h') {
        if (!String(pair.reasonText || '').includes('12h')) return false;
      } else if (!realSources.includes(String(sourceFilter).toLowerCase())) {
        return false;
      }
    }
    if (qLower) {
      const hay = [
        pair.reasonText || '',
        (Number(pair.amountCents || 0) / 100).toFixed(2),
        (Number(pair.amountCents || 0) / 100).toFixed(2).replace('.', ','),
        ...(pair.systemItems || []).map((s) => `${s.description || ''} ${s.timeStr || ''} ${s.referenceCode || ''} ${s.operatorName || ''} ${s.metadata?.modulo || ''} ${s.metadata?.origem || ''} ${s.metadata?.orderDetail?.module || ''}`),
        ...(pair.realItems || []).map((r) => `${r.description || ''} ${r.timeStr || ''} ${r.source || ''} ${r.referenceCode || ''}`)
      ]
        .join(' ')
        .toLowerCase();
      if (!hay.includes(qLower)) return false;
    }
    return true;
  });
}

export function buildActiveDraftStorageKey(tenantId) {
  return `cash_recon_active_draft_${String(tenantId || '').trim()}`;
}

export function buildDraftDismissedStorageKey(tenantId) {
  return `cash_recon_draft_dismissed_${String(tenantId || '').trim()}`;
}

export function buildPendingClosedPatchStorageKey(tenantId, sessionId) {
  return `cash_recon_closed_patch_${String(tenantId || '').trim()}_${String(sessionId || '').trim()}`;
}

export function serializeActiveCashDraft({
  activeSessionId = null,
  baseCloudUpdatedAt = null,
  updatedAt = null,
  files = [],
  manualInputs = {},
  manualResolutions = [],
  aiAnalysis = null,
  pendingCloudSync = false,
  compactedForQuota = false
} = {}) {
  const safeFiles = (Array.isArray(files) ? files : [])
    .filter(f => f && f.parsed && f.parsed.status === 'ok')
    .map(f => ({
      id: f.id,
      fileName: f.fileName,
      fileSizeBytes: Number(f.fileSizeBytes || 0),
      parsed: f.parsed
    }));

  const safeUpdatedAt =
    typeof updatedAt === 'string' && updatedAt.trim() && Number.isFinite(Date.parse(updatedAt))
      ? updatedAt
      : new Date().toISOString();

  return {
    version: 1,
    activeSessionId: activeSessionId || null,
    baseCloudUpdatedAt: baseCloudUpdatedAt || null,
    pendingCloudSync: Boolean(pendingCloudSync),
    compactedForQuota: Boolean(compactedForQuota),
    files: safeFiles,
    manualInputs: manualInputs || {},
    manualResolutions: Array.isArray(manualResolutions) ? manualResolutions : [],
    aiAnalysis: aiAnalysis || null,
    updatedAt: safeUpdatedAt
  };
}

function compactSerializedDraftForQuota(serialized, level = 1) {
  const files = (serialized.files || []).map((f) => {
    const parsed = f.parsed || {};
    if (level === 1 && parsed.fileType !== 'pdv_itens_vendidos' && Array.isArray(parsed.rows) && parsed.rows.length <= 150) {
      return f;
    }
    return {
      ...f,
      parsed: {
        ...parsed,
        rows: []
      }
    };
  });
  return {
    ...serialized,
    compactedForQuota: true,
    aiAnalysis: level >= 2 ? null : serialized.aiAnalysis,
    files
  };
}

function writeDraftWithQuotaFallback(storage, storageKey, draft) {
  if (!storage || !storageKey) return false;
  const serialized = serializeActiveCashDraft(draft);
  if (serialized.files.length === 0) {
    storage.removeItem(storageKey);
    return false;
  }

  const candidates = [
    serialized,
    compactSerializedDraftForQuota(serialized, 1),
    compactSerializedDraftForQuota(serialized, 2)
  ];

  for (const candidate of candidates) {
    try {
      storage.setItem(storageKey, JSON.stringify(candidate));
      return true;
    } catch {
      // Tenta versão mais compacta caso localStorage atinja QuotaExceededError
    }
  }
  return false;
}

function readDraftFromStorage(storage, storageKey) {
  if (!storage || !storageKey) return null;
  try {
    const raw = storage.getItem(storageKey);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || !Array.isArray(parsed.files) || parsed.files.length === 0) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function saveActiveCashDraftToStorage(storage, tenantId, draft) {
  if (!storage || !tenantId) return false;
  return writeDraftWithQuotaFallback(storage, buildActiveDraftStorageKey(tenantId), draft);
}

export function loadActiveCashDraftFromStorage(storage, tenantId) {
  if (!storage || !tenantId) return null;
  return readDraftFromStorage(storage, buildActiveDraftStorageKey(tenantId));
}

export function savePendingClosedPatchToStorage(storage, tenantId, sessionId, draft) {
  if (!storage || !tenantId || !sessionId) return false;
  return writeDraftWithQuotaFallback(
    storage,
    buildPendingClosedPatchStorageKey(tenantId, sessionId),
    { ...draft, activeSessionId: sessionId, pendingCloudSync: true }
  );
}

export function loadPendingClosedPatchFromStorage(storage, tenantId, sessionId) {
  if (!storage || !tenantId || !sessionId) return null;
  return readDraftFromStorage(storage, buildPendingClosedPatchStorageKey(tenantId, sessionId));
}

export function clearPendingClosedPatchFromStorage(storage, tenantId, sessionId) {
  if (!storage || !tenantId || !sessionId) return;
  try {
    storage.removeItem(buildPendingClosedPatchStorageKey(tenantId, sessionId));
  } catch {
    // ignorar falha de acesso ao storage
  }
}

export function clearActiveCashDraftFromStorage(storage, tenantId) {
  if (!storage || !tenantId) return;
  try {
    storage.removeItem(buildActiveDraftStorageKey(tenantId));
  } catch {
    // ignorar falha de acesso ao storage
  }
}

export function isDraftAutoResumeDismissed(storage, tenantId) {
  if (!storage || !tenantId) return false;
  try {
    return storage.getItem(buildDraftDismissedStorageKey(tenantId)) === '1';
  } catch {
    return false;
  }
}

export function setDraftAutoResumeDismissed(storage, tenantId, dismissed) {
  if (!storage || !tenantId) return;
  try {
    const key = buildDraftDismissedStorageKey(tenantId);
    if (dismissed) storage.setItem(key, '1');
    else storage.removeItem(key);
  } catch {
    // ignorar falha de acesso ao storage
  }
}

export function pickMostRecentOpenDraftSession(sessions = []) {
  const open = (Array.isArray(sessions) ? sessions : []).filter(s => s && !s.closed_at);
  if (open.length === 0) return null;
  open.sort((a, b) => {
    const ta = Date.parse(a.updated_at || a.created_at || '') || 0;
    const tb = Date.parse(b.updated_at || b.created_at || '') || 0;
    return tb - ta;
  });
  return open[0];
}

function formatSourceLabel(rawSource) {
  const s = String(rawSource || '').trim().toUpperCase();
  if (s === 'C6PAY' || s === 'C6_PAY') return 'C6 Pay';
  if (s === 'REDE') return 'Rede';
  if (s === 'STONE') return 'Stone';
  if (s === 'PAGSEGURO') return 'PagSeguro';
  if (s === 'GETNET') return 'Getnet';
  if (s === 'CIELO') return 'Cielo';
  return s || 'Adquirente';
}

function normalizeCardModality(item) {
  const sub = String(item?.subCategory || '').toUpperCase();
  const desc = String(item?.description || '').toUpperCase();
  if (sub.includes('DEB') || desc.includes('DEBIT')) return 'DEBITO';
  if (sub.includes('VOUCH') || sub.includes('TICK') || desc.includes('VOUCH') || desc.includes('ALIM') || desc.includes('REFEIC')) {
    return 'VOUCHER';
  }
  return 'CREDITO';
}

function normalizeCardBrand(item) {
  const raw = String(item?.metadata?.bandeira || '').trim();
  let candidate = raw;
  if (!candidate) {
    const desc = String(item?.description || '').trim();
    const cleaned = desc
      .replace(/\b(rede|c6\s*pay|c6pay|credito|crédito|debito|débito|voucher|pix|pos)\b/gi, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    candidate = cleaned;
  }
  const upper = candidate.toUpperCase();
  if (!upper) return '';
  if (upper.includes('MASTER')) return 'MASTERCARD';
  if (upper.includes('VISA')) return 'VISA';
  if (upper.includes('ELO')) return 'ELO';
  if (upper.includes('AMEX') || upper.includes('AMERICAN')) return 'AMEX';
  if (upper.includes('HIPER')) return 'HIPERCARD';
  return upper;
}

/**
 * Compara taxas MDR entre todas as adquirentes/bancos presentes no fechamento,
 * apontando a diferença em pontos percentuais e a economia potencial em R$ caso
 * as transações fossem roteadas para a maquininha mais econômica (por bandeira/modalidade e média global).
 */
export function buildAcquirerFeeComparison(cardItems = []) {
  const validItems = (Array.isArray(cardItems) ? cardItems : []).filter(
    (it) => it && Number(it.amountCents || 0) > 0 && (it.category === 'cartao' || Number(it.feeCents || 0) > 0)
  );

  const bySourceMap = new Map();
  for (const it of validItems) {
    const src = String(it.source || 'outro').trim().toUpperCase();
    const cur = bySourceMap.get(src) || {
      source: src,
      label: formatSourceLabel(src),
      count: 0,
      grossCents: 0,
      feeCents: 0,
      netCents: 0,
      creditCount: 0,
      creditGrossCents: 0,
      creditFeeCents: 0,
      debitCount: 0,
      debitGrossCents: 0,
      debitFeeCents: 0
    };
    const gross = Number(it.amountCents || 0);
    const fee = Number(it.feeCents || 0);
    const net = Number(it.netAmountCents ?? Math.max(0, gross - fee));
    const modality = normalizeCardModality(it);

    cur.count += 1;
    cur.grossCents += gross;
    cur.feeCents += fee;
    cur.netCents += net;
    if (modality === 'DEBITO') {
      cur.debitCount += 1;
      cur.debitGrossCents += gross;
      cur.debitFeeCents += fee;
    } else if (modality === 'CREDITO') {
      cur.creditCount += 1;
      cur.creditGrossCents += gross;
      cur.creditFeeCents += fee;
    }
    bySourceMap.set(src, cur);
  }

  const sources = Array.from(bySourceMap.values())
    .map((s) => ({
      ...s,
      effectiveRatePct: s.grossCents > 0 ? Number(((s.feeCents / s.grossCents) * 100).toFixed(2)) : 0,
      creditRatePct: s.creditGrossCents > 0 ? Number(((s.creditFeeCents / s.creditGrossCents) * 100).toFixed(2)) : null,
      debitRatePct: s.debitGrossCents > 0 ? Number(((s.debitFeeCents / s.debitGrossCents) * 100).toFixed(2)) : null
    }))
    .sort((a, b) => a.effectiveRatePct - b.effectiveRatePct || b.grossCents - a.grossCents);

  const hasMultipleSources = sources.filter((s) => s.feeCents > 0 || s.grossCents > 0).length >= 2;
  const cheapestSource = sources[0] || null;
  const mostExpensiveSource = sources.length >= 2 ? sources[sources.length - 1] : null;
  const rateSpreadPctPoints =
    hasMultipleSources && cheapestSource && mostExpensiveSource
      ? Number(Math.max(0, mostExpensiveSource.effectiveRatePct - cheapestSource.effectiveRatePct).toFixed(2))
      : 0;

  let globalAverageSavingsCents = 0;
  if (hasMultipleSources && cheapestSource && cheapestSource.grossCents > 0) {
    const cheapestExactRate = cheapestSource.feeCents / cheapestSource.grossCents;
    for (const s of sources.slice(1)) {
      const hypotheticalFee = Math.round(s.grossCents * cheapestExactRate);
      if (s.feeCents > hypotheticalFee) {
        globalAverageSavingsCents += s.feeCents - hypotheticalFee;
      }
    }
  }

  // Comparação justa por Modalidade + Bandeira (ex.: CREDITO MASTERCARD Rede vs C6 Pay)
  const brandGroupMap = new Map();
  for (const it of validItems) {
    const modality = normalizeCardModality(it);
    const brand = normalizeCardBrand(it);
    if (!brand) continue;
    const key = `${modality}__${brand}`;
    const src = String(it.source || 'outro').trim().toUpperCase();
    const group = brandGroupMap.get(key) || { key, modality, brand, matchScope: 'brand', label: `${modality} ${brand}`, items: [], bySource: new Map() };
    group.items.push(it);
    const cur = group.bySource.get(src) || { source: src, label: formatSourceLabel(src), count: 0, grossCents: 0, feeCents: 0 };
    cur.count += 1;
    cur.grossCents += Number(it.amountCents || 0);
    cur.feeCents += Number(it.feeCents || 0);
    group.bySource.set(src, cur);
    brandGroupMap.set(key, group);
  }

  const profileComparisons = [];
  const coveredItemIds = new Set();

  const evaluateComparisonGroup = (group) => {
    if (group.bySource.size < 2) return null;
    const entries = Array.from(group.bySource.values())
      .filter((e) => e.grossCents > 0 && e.feeCents > 0)
      .map((e) => ({
        ...e,
        ratePct: Number(((e.feeCents / e.grossCents) * 100).toFixed(2)),
        exactRate: e.feeCents / e.grossCents
      }))
      .sort((a, b) => a.exactRate - b.exactRate);

    if (entries.length < 2) return null;
    const winner = entries[0];
    const loser = entries[entries.length - 1];
    const spreadPctPoints = Number(Math.max(0, loser.ratePct - winner.ratePct).toFixed(2));
    let potentialSavingsCents = 0;

    const enrichedEntries = entries.map((e, idx) => {
      const wouldPayCents = Math.round(e.grossCents * winner.exactRate);
      const excessFeeCents = idx === 0 ? 0 : Math.max(0, e.feeCents - wouldPayCents);
      potentialSavingsCents += excessFeeCents;
      return {
        source: e.source,
        label: e.label,
        count: e.count,
        grossCents: e.grossCents,
        feeCents: e.feeCents,
        ratePct: e.ratePct,
        excessFeeCents
      };
    });

    if (spreadPctPoints <= 0 && potentialSavingsCents <= 0) return null;

    return {
      key: group.key,
      label: group.label,
      modality: group.modality,
      brand: group.brand || '',
      matchScope: group.matchScope,
      cheapestSource: winner.source,
      cheapestLabel: winner.label,
      cheapestRatePct: winner.ratePct,
      mostExpensiveSource: loser.source,
      mostExpensiveLabel: loser.label,
      mostExpensiveRatePct: loser.ratePct,
      spreadPctPoints,
      potentialSavingsCents,
      entries: enrichedEntries
    };
  };

  for (const group of brandGroupMap.values()) {
    const evalRes = evaluateComparisonGroup(group);
    if (evalRes) {
      profileComparisons.push(evalRes);
      for (const it of group.items) {
        if (it?.id) coveredItemIds.add(it.id);
      }
    }
  }

  // Fallback por modalidade para transações cuja bandeira só apareceu em uma adquirente
  const modalityFallbackMap = new Map();
  for (const it of validItems) {
    if (it?.id && coveredItemIds.has(it.id)) continue;
    const modality = normalizeCardModality(it);
    const src = String(it.source || 'outro').trim().toUpperCase();
    const group = modalityFallbackMap.get(modality) || {
      key: `MOD__${modality}`,
      modality,
      brand: 'Demais bandeiras',
      matchScope: 'modality',
      label: `${modality} (demais bandeiras)`,
      items: [],
      bySource: new Map()
    };
    group.items.push(it);
    const cur = group.bySource.get(src) || { source: src, label: formatSourceLabel(src), count: 0, grossCents: 0, feeCents: 0 };
    cur.count += 1;
    cur.grossCents += Number(it.amountCents || 0);
    cur.feeCents += Number(it.feeCents || 0);
    group.bySource.set(src, cur);
    modalityFallbackMap.set(modality, group);
  }
  for (const group of modalityFallbackMap.values()) {
    const evalRes = evaluateComparisonGroup(group);
    if (evalRes) profileComparisons.push(evalRes);
  }

  profileComparisons.sort((a, b) => b.potentialSavingsCents - a.potentialSavingsCents);

  const optimalRoutingSavingsCents = profileComparisons.reduce((s, p) => s + Number(p.potentialSavingsCents || 0), 0);
  const headlineSavingsCents = optimalRoutingSavingsCents > 0 ? optimalRoutingSavingsCents : globalAverageSavingsCents;
  const monthlyProjectedSavingsCents = headlineSavingsCents * 30;

  const recommendations = profileComparisons
    .filter((p) => p.potentialSavingsCents > 0)
    .map(
      (p) =>
        `${p.label}: use ${p.cheapestLabel} (${p.cheapestRatePct.toFixed(2).replace('.', ',')}%) em vez de ${p.mostExpensiveLabel} (${p.mostExpensiveRatePct.toFixed(2).replace('.', ',')}%) • diferença de ${p.spreadPctPoints.toFixed(2).replace('.', ',')} p.p.`
    );

  if (recommendations.length === 0 && hasMultipleSources && globalAverageSavingsCents > 0 && cheapestSource && mostExpensiveSource) {
    recommendations.push(
      `Taxa média global: ${cheapestSource.label} (${cheapestSource.effectiveRatePct.toFixed(2).replace('.', ',')}%) vs ${mostExpensiveSource.label} (${mostExpensiveSource.effectiveRatePct.toFixed(2).replace('.', ',')}%) • diferença de ${rateSpreadPctPoints.toFixed(2).replace('.', ',')} p.p.`
    );
  }

  return {
    hasMultipleSources,
    sources,
    cheapestSource,
    mostExpensiveSource,
    rateSpreadPctPoints,
    profileComparisons,
    optimalRoutingSavingsCents,
    globalAverageSavingsCents,
    headlineSavingsCents,
    monthlyProjectedSavingsCents,
    recommendations
  };
}

export function buildHealthMetricDetail(result = {}, metricKey = '') {
  const metrics = result.financialMetrics || {};
  const audit = result.auditInsights || {};
  const realItems = Array.isArray(result.realItems) ? result.realItems : [];
  const systemItems = Array.isArray(result.systemItems) ? result.systemItems : [];
  const drawer = result.cashDrawerSummary || {};
  const getMirror = (k) => (result.mirrorRows || []).find(r => r.key === k) || { systemCents: 0, realCents: 0, diffCents: 0 };

  if (metricKey === 'fees') {
    const feeItems = realItems
      .filter(it => Number(it.feeCents || 0) > 0)
      .sort((a, b) => Number(b.feeCents || 0) - Number(a.feeCents || 0));
    const cardItemsForComp = realItems.filter(it => it.category === 'cartao' || Number(it.feeCents || 0) > 0);
    const bySource = new Map();
    for (const it of feeItems) {
      const key = `${it.source || 'outro'}`;
      const cur = bySource.get(key) || { source: key.toUpperCase(), count: 0, grossCents: 0, feeCents: 0, netCents: 0 };
      cur.count += 1;
      cur.grossCents += Number(it.amountCents || 0);
      cur.feeCents += Number(it.feeCents || 0);
      cur.netCents += Number(it.netAmountCents ?? it.amountCents ?? 0);
      bySource.set(key, cur);
    }
    const comparison = buildAcquirerFeeComparison(cardItemsForComp);
    const totalCardGrossCents = feeItems.reduce((s, it) => s + Number(it.amountCents || 0), 0);
    const totalFeeCents = Number(metrics.totalMdrFeeCents || 0);
    const avgEffectiveRatePct =
      totalCardGrossCents > 0 ? Number(((totalFeeCents / totalCardGrossCents) * 100).toFixed(2)) : 0;
    return {
      metricKey,
      totalFeeCents,
      totalCardGrossCents,
      totalCardNetCents: feeItems.reduce((s, it) => s + Number(it.netAmountCents ?? (Number(it.amountCents || 0) - Number(it.feeCents || 0))), 0),
      avgEffectiveRatePct,
      items: feeItems,
      bySource: Array.from(bySource.values()),
      comparison
    };
  }

  if (metricKey === 'net_digital') {
    const channelMap = new Map();
    for (const it of realItems) {
      const key = `${it.source || 'outro'}_${it.category || 'outros'}`;
      const label = `${String(it.source || '').toUpperCase()} (${String(it.category || '').toUpperCase()})`;
      const cur = channelMap.get(key) || { key, label, source: String(it.source || '').toUpperCase(), category: it.category || 'outros', count: 0, grossCents: 0, feeCents: 0, netCents: 0 };
      cur.count += 1;
      cur.grossCents += Number(it.amountCents || 0);
      cur.feeCents += Number(it.feeCents || 0);
      cur.netCents += Number(it.netAmountCents ?? it.amountCents ?? 0);
      channelMap.set(key, cur);
    }
    const totalDigitalGrossCents = realItems.reduce((s, it) => s + Number(it.amountCents || 0), 0);
    const channels = Array.from(channelMap.values()).map((ch) => ({
      ...ch,
      effectiveRatePct: ch.grossCents > 0 ? Number(((ch.feeCents / ch.grossCents) * 100).toFixed(2)) : 0,
      grossSharePct: totalDigitalGrossCents > 0 ? Math.round((ch.grossCents / totalDigitalGrossCents) * 100) : 0
    }));
    const comparison = buildAcquirerFeeComparison(realItems.filter((it) => it.category === 'cartao' || Number(it.feeCents || 0) > 0));
    return {
      metricKey,
      totalNetDigitalCents: Number(metrics.totalNetDigitalCents || 0),
      totalDigitalGrossCents,
      totalFeeCents: Number(metrics.totalMdrFeeCents || 0),
      channels,
      comparison
    };
  }

  if (metricKey === 'cancelled') {
    const rawDetailed = Array.isArray(audit.cancelledDetails) ? audit.cancelledDetails : [];
    const detailed = rawDetailed.map((it) => enrichCancellationRecord(it));
    const fallbackItems = Array.isArray(metrics.cancelledItems) ? metrics.cancelledItems : [];
    const cancelledCents = Number(metrics.cancelledCents || 0);
    const totalSalesRef = Math.max(Number(result.systemTotalCents || 0), 1);
    const impactPctOfSales = Number(((cancelledCents / totalSalesRef) * 100).toFixed(2));

    const byReasonMap = new Map();
    const byWaiterMap = new Map();
    const byCancellerMap = new Map();
    const byChannelMap = new Map();
    const byGroupMap = new Map();

    for (const it of detailed) {
      const reasonLabel = it.effectiveReason || (it.reason && it.reason !== '-' ? it.reason : (it.reasonDetails || 'Motivo não especificado'));
      const rKey = reasonLabel.toUpperCase();
      const rCur = byReasonMap.get(rKey) || { reason: reasonLabel, count: 0, totalCents: 0, waiters: new Set() };
      rCur.count += 1;
      rCur.totalCents += Number(it.totalCents || 0);
      if (it.launchedBy) rCur.waiters.add(it.launchedBy);
      else if (it.waiter && it.waiter !== '-') rCur.waiters.add(it.waiter);
      byReasonMap.set(rKey, rCur);

      const waiterName = String(it.launchedBy || it.waiter || it.operator || 'Não informado').trim() || 'Não informado';
      const wKey = waiterName.toUpperCase();
      const wCur = byWaiterMap.get(wKey) || { name: waiterName, count: 0, totalCents: 0, tables: new Set() };
      wCur.count += 1;
      wCur.totalCents += Number(it.totalCents || 0);
      if (it.table) wCur.tables.add(it.table);
      byWaiterMap.set(wKey, wCur);

      const cancellerName = String(it.cancelledBy || 'Não informado').trim() || 'Não informado';
      const cKey = `${cancellerName.toUpperCase()}|${it.cancelChannel}`;
      const cCur = byCancellerMap.get(cKey) || {
        name: cancellerName,
        channelLabel: it.cancelChannelLabel,
        count: 0,
        totalCents: 0,
        tables: new Set()
      };
      cCur.count += 1;
      cCur.totalCents += Number(it.totalCents || 0);
      if (it.table) cCur.tables.add(it.table);
      byCancellerMap.set(cKey, cCur);

      const chCur = byChannelMap.get(it.cancelChannel) || {
        channel: it.cancelChannel,
        label: it.cancelChannelLabel,
        count: 0,
        totalCents: 0
      };
      chCur.count += 1;
      chCur.totalCents += Number(it.totalCents || 0);
      byChannelMap.set(it.cancelChannel, chCur);

      const grpName = String(it.group || 'OUTROS').trim() || 'OUTROS';
      const gCur = byGroupMap.get(grpName) || { group: grpName, count: 0, totalCents: 0 };
      gCur.count += 1;
      gCur.totalCents += Number(it.totalCents || 0);
      byGroupMap.set(grpName, gCur);
    }

    const byReason = Array.from(byReasonMap.values())
      .map((x) => ({
        reason: x.reason,
        count: x.count,
        totalCents: x.totalCents,
        waiters: Array.from(x.waiters)
      }))
      .sort((a, b) => b.totalCents - a.totalCents || b.count - a.count);

    const byWaiter = Array.from(byWaiterMap.values())
      .map((x) => ({
        name: x.name,
        count: x.count,
        totalCents: x.totalCents,
        tablesCount: x.tables.size
      }))
      .sort((a, b) => b.totalCents - a.totalCents || b.count - a.count);

    const byCanceller = Array.from(byCancellerMap.values())
      .map((x) => ({
        name: x.name,
        channelLabel: x.channelLabel,
        count: x.count,
        totalCents: x.totalCents,
        tablesCount: x.tables.size
      }))
      .sort((a, b) => b.totalCents - a.totalCents || b.count - a.count);

    const byChannel = Array.from(byChannelMap.values()).sort((a, b) => b.totalCents - a.totalCents);
    const byGroup = Array.from(byGroupMap.values()).sort((a, b) => b.totalCents - a.totalCents);

    return {
      metricKey,
      cancelledCount: Number(metrics.cancelledCount || detailed.length || 0),
      cancelledCents,
      impactPctOfSales,
      byReason,
      byWaiter,
      byCanceller,
      byChannel,
      byGroup,
      items: fallbackItems,
      detailedItems: detailed
    };
  }

  if (metricKey === 'discounts') {
    const discountDetails = Array.isArray(audit.discountDetails) ? audit.discountDetails : [];
    const discountsCents = Number(metrics.discountsCents || 0);
    const internalConsumptionCents = Number(metrics.internalConsumptionCents || 0);
    const internalConsumptionCostCents = Number(audit.internalConsumptionCostCents || 0);
    const systemTotalCents = Number(result.systemTotalCents || 0);

    const byEmployeeMap = new Map();
    const byReasonMap = new Map();
    for (const d of discountDetails) {
      const emp = String(d.employee || 'Não identificado').trim() || 'Não identificado';
      const eCur = byEmployeeMap.get(emp.toUpperCase()) || { employee: emp, count: 0, totalCents: 0 };
      eCur.count += 1;
      eCur.totalCents += Number(d.amountCents || 0);
      byEmployeeMap.set(emp.toUpperCase(), eCur);

      const rsn = String(d.reason || d.source || 'Desconto').trim() || 'Desconto';
      const rCur = byReasonMap.get(rsn.toUpperCase()) || { reason: rsn, count: 0, totalCents: 0 };
      rCur.count += 1;
      rCur.totalCents += Number(d.amountCents || 0);
      byReasonMap.set(rsn.toUpperCase(), rCur);
    }

    const internalConsumptionItems = systemItems
      .filter(
        (s) =>
          s &&
          (s.subCategory === 'consumo_interno' ||
            /consumo\s*interno/i.test(`${s.metadata?.formaPagto || ''} ${s.description || ''}`))
      )
      .map((s) => ({
        id: s.id,
        orderNumber: s.referenceCode || s.metadata?.orderDetail?.orderNumber || '',
        description: s.description || 'Consumo Interno',
        timeStr: s.timeStr || '',
        operatorName: s.operatorName || '',
        terminalName: s.terminalName || '',
        amountCents: Number(s.amountCents || 0),
        items: Array.isArray(s.metadata?.orderDetail?.items) ? s.metadata.orderDetail.items : []
      }))
      .sort((a, b) => b.amountCents - a.amountCents);

    const totalBenefitCents = discountsCents + internalConsumptionCents;
    const impactPctOfSales = systemTotalCents > 0 ? Number(((totalBenefitCents / systemTotalCents) * 100).toFixed(2)) : 0;

    return {
      metricKey,
      discountsCents,
      internalConsumptionCents,
      internalConsumptionCostCents,
      systemTotalCents,
      totalBenefitCents,
      impactPctOfSales,
      byEmployee: Array.from(byEmployeeMap.values()).sort((a, b) => b.totalCents - a.totalCents),
      byReason: Array.from(byReasonMap.values()).sort((a, b) => b.totalCents - a.totalCents),
      internalConsumptionItems,
      discountDetails
    };
  }

  if (metricKey === 'delivery_house_fees') {
    const deliveryFeeCents = Number(metrics.deliveryFeeCents || 0);
    const serviceFeeCents = Number(metrics.serviceFeeCents || 0);
    const feeRemovals = Array.isArray(audit.feeRemovals) ? audit.feeRemovals : [];

    // Extrai pedidos Delivery do PDV para detalhar taxa de entrega média e volume de entregas
    const seenDeliveryKeys = new Set();
    const deliveryOrders = [];
    const seenServiceKeys = new Set();
    const serviceFeeOrders = [];

    for (const s of systemItems) {
      if (!s) continue;
      const modRaw = `${s.metadata?.orderDetail?.module || ''} ${s.metadata?.modulo || ''} ${s.description || ''}`.toUpperCase();
      const orderNum = String(s.referenceCode || s.metadata?.orderDetail?.orderNumber || s.id).trim();
      const scopeKey = s.metadata?.orderDetail?.scopeKey || `${modRaw}_${orderNum}_${s.timeStr || ''}`;

      if (modRaw.includes('DELIVERY') || modRaw.includes('IFOOD') || modRaw.includes('ENTREGA')) {
        if (!seenDeliveryKeys.has(scopeKey)) {
          seenDeliveryKeys.add(scopeKey);
          const od = s.metadata?.orderDetail;
          const totalOrder = Number(od?.totalPaidCents ?? s.amountCents ?? 0);
          const itemsSub = Number(od?.itemsSubtotalCents || 0);
          const inferredFee = itemsSub > 0 && totalOrder > itemsSub ? totalOrder - itemsSub : 0;
          deliveryOrders.push({
            id: s.id,
            orderNumber: orderNum,
            description: s.description || '',
            timeStr: s.timeStr || '',
            operatorName: s.operatorName || '',
            amountCents: totalOrder,
            itemsSubtotalCents: itemsSub,
            inferredFeeCents: inferredFee,
            itemsCount: Array.isArray(od?.items) ? od.items.length : 0
          });
        }
      }

      const odSvcFee = Number(s.metadata?.orderDetail?.serviceFeeCents || 0);
      if (odSvcFee > 0 && !seenServiceKeys.has(scopeKey)) {
        seenServiceKeys.add(scopeKey);
        serviceFeeOrders.push({
          id: s.id,
          orderNumber: orderNum,
          module: s.metadata?.orderDetail?.module || s.metadata?.modulo || 'MESA',
          timeStr: s.timeStr || '',
          waiters: Array.isArray(s.metadata?.orderDetail?.waiters) ? s.metadata.orderDetail.waiters : [],
          itemsSubtotalCents: Number(s.metadata?.orderDetail?.itemsSubtotalCents || 0),
          serviceFeeCents: odSvcFee,
          totalPaidCents: Number(s.metadata?.orderDetail?.totalPaidCents || s.amountCents || 0)
        });
      }
    }

    deliveryOrders.sort((a, b) => (b.timeStr || '').localeCompare(a.timeStr || ''));
    serviceFeeOrders.sort((a, b) => b.serviceFeeCents - a.serviceFeeCents);

    const deliveryGrossCents = deliveryOrders.reduce((s, d) => s + d.amountCents, 0);
    const avgDeliveryFeeCents =
      deliveryOrders.length > 0 && deliveryFeeCents > 0 ? Math.round(deliveryFeeCents / deliveryOrders.length) : 0;

    let estimatedLostServiceFeeCents = 0;
    const removalWaiterMap = new Map();
    for (const fr of feeRemovals) {
      const lost = Math.round(Number(fr.totalCents || 0) * 0.1);
      estimatedLostServiceFeeCents += lost;
      const wName = String(fr.waiter || fr.operator || 'Não informado').trim() || 'Não informado';
      const cur = removalWaiterMap.get(wName.toUpperCase()) || { name: wName, count: 0, baseTotalCents: 0, estimatedLostCents: 0 };
      cur.count += 1;
      cur.baseTotalCents += Number(fr.totalCents || 0);
      cur.estimatedLostCents += lost;
      removalWaiterMap.set(wName.toUpperCase(), cur);
    }

    return {
      metricKey,
      deliveryFeeCents,
      serviceFeeCents,
      totalCents: deliveryFeeCents + serviceFeeCents,
      deliveryOrdersCount: deliveryOrders.length,
      deliveryGrossCents,
      avgDeliveryFeeCents,
      deliveryOrders,
      serviceFeeOrders,
      estimatedLostServiceFeeCents,
      feeRemovalsByWaiter: Array.from(removalWaiterMap.values()).sort((a, b) => b.estimatedLostCents - a.estimatedLostCents),
      feeRemovals
    };
  }

  const pixSys = Number(getMirror('pix').systemCents || 0);
  const cardSys = Number(getMirror('cartao').systemCents || 0);
  const cashSys = Number(drawer.vendaDinheiroCents || 0);
  const pendSys = Number(getMirror('pendentes').systemCents || 0);
  return {
    metricKey: 'guests',
    guestCount: Number(metrics.guestCount || 0),
    averageTicketCents: Number(metrics.averageTicketCents || 0),
    mesaAverageTicketPerGuestCents: Number(metrics.mesaAverageTicketPerGuestCents || metrics.averageTicketCents || 0),
    overallAverageTicketPerGuestCents: Number(metrics.overallAverageTicketPerGuestCents || metrics.averageTicketCents || 0),
    revenueConsideredCents: pixSys + cardSys + cashSys,
    pendingCount: Array.isArray(metrics.pendingDebtors) ? metrics.pendingDebtors.length : 0,
    pendingCents: pendSys,
    internalConsumptionCents: Number(metrics.internalConsumptionCents || 0),
    topProducts: Array.isArray(audit.topProducts) ? audit.topProducts : [],
    byWaiter: Array.isArray(audit.byWaiter) ? audit.byWaiter : [],
    byModule: Array.isArray(audit.byModule) ? audit.byModule : [],
    complementsCents: Number(audit.complementsCents || 0)
  };
}

export function formatDateBr(rawDate) {
  if (!rawDate) return '';
  const str = String(rawDate).trim();
  const iso = str.match(/^(\d{4})-(\d{2})-(\d{2})(?:T.*)?$/);
  if (iso) return `${iso[3]}/${iso[2]}/${iso[1]}`;
  const br = str.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (br) return `${br[1]}/${br[2]}/${br[3]}`;
  return str;
}

export function formatDateBrShort(rawDate) {
  if (!rawDate) return '';
  const str = String(rawDate).trim();
  const iso = str.match(/^(\d{4})-(\d{2})-(\d{2})(?:T.*)?$/);
  if (iso) return `${iso[3]}/${iso[2]}`;
  const br = str.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (br) return `${br[1]}/${br[2]}`;
  return str;
}

const WEEKDAY_SHORT_PT = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];

/**
 * Formata a data (ou intervalo) de referência do caixa com dia da semana para destaque visual no cabeçalho.
 */
export function formatDateHeaderBadge(startDate, endDate = '') {
  const startBr = formatDateBr(startDate);
  if (!startBr) return '';
  const endBr = formatDateBr(endDate);
  if (endBr && endBr !== startBr) {
    return `${startBr} a ${endBr}`;
  }
  const isoMatch = String(startDate || '').trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (isoMatch) {
    const dt = new Date(Number(isoMatch[1]), Number(isoMatch[2]) - 1, Number(isoMatch[3]));
    const weekday = WEEKDAY_SHORT_PT[dt.getDay()];
    return weekday ? `${startBr} (${weekday})` : startBr;
  }
  return startBr;
}

/**
 * Extrai mensagem legível tanto de instâncias Error quanto de objetos PostgREST ({ message, details, hint, code }).
 */
export function extractCashErrorMessage(err, fallback = 'falha desconhecida') {
  if (!err) return fallback;
  if (typeof err === 'string') return err.trim() || fallback;
  if (err instanceof Error && err.message) return err.message;
  if (typeof err === 'object') {
    const parts = [err.message, err.error_description, err.details, err.hint].filter(
      (v) => typeof v === 'string' && v.trim().length > 0
    );
    if (parts.length > 0) return parts.join(' • ');
    if (err.code) return `Código ${err.code}`;
  }
  return fallback;
}

/**
 * Decide se a operação no cliente JWT deve tentar fallback no masterSupabase
 * (ex.: erro de RLS/401/403/406/PGRST116 ou linha/lista filtrada silenciosamente em acesso multi-empresa).
 */
export function shouldRetryWithMasterClient({ data, error, expectRow = false, fallbackOnEmptyArray = false }) {
  if (isMissingCashTableError(error)) return false;

  if (error) {
    const code = String(error?.code || '');
    const status = Number(error?.status || 0);
    const msg = String(error?.message || '').toLowerCase();
    return (
      status === 401 ||
      status === 403 ||
      status === 406 ||
      code === '42501' ||
      code === 'PGRST301' ||
      code === 'PGRST116' ||
      msg.includes('row-level security') ||
      msg.includes('jwt')
    );
  }

  if (expectRow && !data) return true;
  if (fallbackOnEmptyArray && Array.isArray(data) && data.length === 0) return true;
  return false;
}

export const RECONCILIATION_GLOSSARY = {
  missing: {
    title: 'Vendas sem recebimento',
    shortLabel: 'Falta no banco',
    explanation: 'A venda está no PDV. Falta localizar o recebimento no banco.',
    actionHint: 'Verifique se caiu em outro canal (Cartão ↔ PIX), em Dinheiro ou se ficou Pendente.'
  },
  extra: {
    title: 'Recebimentos sem venda',
    shortLabel: 'Sobra no banco',
    explanation: 'O recebimento está no banco. Falta localizar a venda no PDV.',
    actionHint: 'Vincule a uma venda ao lado ou clique em Ignorar (Não-PDV) se for transferência/dia anterior.'
  }
};

/**
 * Monta o pool de vendas do PDV elegíveis para vínculo manual (faltas digitais + Dinheiro em aberto).
 * Notas Pendentes (fiado) já estão resolvidas no fechamento e não entram em vínculos de banco/maquininha.
 */
export function buildLinkableSystemPool(result = {}, manualResolutions = []) {
  const missing = Array.isArray(result?.missingInBank) ? result.missingInBank : [];
  const matchedSysIds = new Set();
  for (const m of result?.matchedPairs || []) {
    for (const s of m?.systemItems || []) {
      if (s?.id) matchedSysIds.add(s.id);
    }
  }
  const ignoredSysIds = new Set();
  for (const res of manualResolutions || []) {
    if (res?.action === 'ignore_item') {
      for (const sid of res?.systemIds || []) ignoredSysIds.add(sid);
    }
  }

  const openCashItems = (result?.systemItems || []).filter(
    (s) =>
      s &&
      !matchedSysIds.has(s.id) &&
      !ignoredSysIds.has(s.id) &&
      s.category === 'dinheiro'
  );

  const seen = new Set();
  const combined = [];
  for (const item of [...missing, ...openCashItems]) {
    if (item?.id && !seen.has(item.id)) {
      seen.add(item.id);
      combined.push(item);
    }
  }
  return combined;
}

/**
 * Resume todos os valores não conciliados e divergências por canal que explicam a Diferença Geral.
 */
export function buildGeneralDiffSummary(result = {}) {
  const missingItems = Array.isArray(result?.missingInBank) ? result.missingInBank : [];
  const extraItems = Array.isArray(result?.extraInBank) ? result.extraInBank : [];
  const suggestions = Array.isArray(result?.suggestions) ? result.suggestions : [];
  const mirrorRows = Array.isArray(result?.mirrorRows) ? result.mirrorRows : [];
  const matchedPairs = Array.isArray(result?.matchedPairs) ? result.matchedPairs : [];

  const sumAmounts = (list) => list.reduce((acc, it) => acc + Number(it?.amountCents || 0), 0);
  const missingCents = sumAmounts(missingItems);
  const extraCents = sumAmounts(extraItems);
  const suggestionsCents = sumAmounts(suggestions);
  const tableNetDigitalCents = extraCents - missingCents;

  const cashDrawerRow = mirrorRows.find((r) => r && r.key === 'saldo_dinheiro') || null;
  const isSalesOnly =
    result?.reconciliationScope === 'sales_only' || Boolean(cashDrawerRow?.isExcludedFromScope);

  const scopedMirrorRows = mirrorRows.filter((r) => r && !r.isExcludedFromScope);
  const divergentMirrorRows = scopedMirrorRows.filter(
    (r) => Number(r.diffCents || 0) !== 0 || (r.hasRealInput === false && Number(r.systemCents || 0) > 0)
  );
  const uninformedMirrorRows = scopedMirrorRows.filter(
    (r) => r.hasRealInput === false && Number(r.systemCents || 0) > 0
  );
  const uninformedDiffCents = uninformedMirrorRows.reduce((acc, r) => acc + Number(r.diffCents || 0), 0);

  const cashDrawerDiffCents = isSalesOnly ? 0 : Number(cashDrawerRow?.diffCents || 0);
  const cashDrawerHasRealInput = isSalesOnly ? true : (cashDrawerRow ? cashDrawerRow.hasRealInput !== false : true);

  const otherNonDigitalRows = mirrorRows.filter(
    (r) =>
      r &&
      r.key !== 'cartao' &&
      r.key !== 'pix' &&
      r.key !== 'saldo_dinheiro' &&
      (Number(r.diffCents || 0) !== 0 || (r.hasRealInput === false && Number(r.systemCents || 0) > 0))
  );
  const otherChannelsDiffCents = otherNonDigitalRows.reduce((acc, r) => acc + Number(r.diffCents || 0), 0);

  const digitalMirrorDiffCents = mirrorRows
    .filter((r) => r && (r.key === 'cartao' || r.key === 'pix'))
    .reduce((acc, r) => acc + Number(r.diffCents || 0), 0);

  const matchedPairsWithDiff = [];
  for (const pair of matchedPairs) {
    if (!pair) continue;
    const sysList = Array.isArray(pair.systemItems) ? pair.systemItems : [];
    const realList = Array.isArray(pair.realItems) ? pair.realItems : [];
    const touchesNonDigital =
      sysList.some((s) => s && s.category !== 'pix' && s.category !== 'cartao') ||
      realList.some((r) => r && r.category !== 'pix' && r.category !== 'cartao');
    if (touchesNonDigital) continue;

    const sysSumCents = sumAmounts(sysList);
    const realSumCents = sumAmounts(realList);
    const diffCents = realSumCents - sysSumCents;
    if (diffCents !== 0) {
      matchedPairsWithDiff.push({
        id: pair.id || `pair_diff_${matchedPairsWithDiff.length}`,
        reasonType: pair.reasonType || '',
        reasonText: pair.reasonText || '',
        sysSumCents,
        realSumCents,
        diffCents
      });
    }
  }
  const matchedPairsDiffCents = matchedPairsWithDiff.reduce((acc, p) => acc + p.diffCents, 0);
  const digitalResidualDiffCents = digitalMirrorDiffCents - tableNetDigitalCents - matchedPairsDiffCents;

  const diffTotalCents = Number.isFinite(Number(result?.diffTotalCents))
    ? Number(result.diffTotalCents)
    : digitalMirrorDiffCents + cashDrawerDiffCents + otherChannelsDiffCents;
  const nonTableDiffCents = diffTotalCents - tableNetDigitalCents;
  const explainedDiffTotalCents =
    tableNetDigitalCents + matchedPairsDiffCents + digitalResidualDiffCents + cashDrawerDiffCents + otherChannelsDiffCents;

  return {
    missingItems,
    extraItems,
    suggestions,
    missingCents,
    extraCents,
    suggestionsCents,
    tableNetDigitalCents,
    netDigitalPendingCents: tableNetDigitalCents,
    cashDrawerRow,
    cashDrawerDiffCents,
    cashDrawerHasRealInput,
    otherNonDigitalRows,
    otherChannelsDiffCents,
    matchedPairsWithDiff,
    matchedPairsDiffCents,
    digitalMirrorDiffCents,
    digitalResidualDiffCents,
    nonTableDiffCents,
    explainedDiffTotalCents,
    divergentMirrorRows,
    uninformedMirrorRows,
    uninformedDiffCents,
    totalPendingCount: missingItems.length + extraItems.length + suggestions.length
  };
}

/**
 * Calcula saldo e status de compatibilidade da seleção atual na Tabela Lado a Lado.
 */
export function computeSelectionDiffMeta({ selectedSystemItems = [], selectedRealItems = [] } = {}) {
  const sysList = Array.isArray(selectedSystemItems) ? selectedSystemItems : [];
  const realList = Array.isArray(selectedRealItems) ? selectedRealItems : [];
  const sysTotalCents = sysList.reduce((acc, it) => acc + Number(it?.amountCents || 0), 0);
  const realTotalCents = realList.reduce((acc, it) => acc + Number(it?.amountCents || 0), 0);
  const hasBothSides = sysList.length > 0 && realList.length > 0;
  const diffCents = realTotalCents - sysTotalCents;
  const absDiff = Math.abs(diffCents);

  return {
    sysCount: sysList.length,
    realCount: realList.length,
    sysTotalCents,
    realTotalCents,
    diffCents,
    absDiffCents: absDiff,
    isExactMatch: hasBothSides && absDiff <= 1,
    isCloseMatch: hasBothSides && absDiff <= 200,
    canLink: hasBothSides
  };
}

/**
 * Ordena itens do lado oposto destacando quem bate exatamente ou se aproxima do valor selecionado.
 */
export function sortItemsByTargetMatch(items = [], targetCents = 0, targetSecondsOfDay = null) {
  const list = Array.isArray(items) ? items : [];
  const target = Number(targetCents || 0);
  if (target <= 0) {
    return list.map((item) => ({ item, matchRank: 'none', amountDiffCents: 0 }));
  }

  const annotated = list.map((item, idx) => {
    const amt = Number(item?.amountCents || 0);
    const amountDiffCents = Math.abs(amt - target);
    let timeDiffSec = Number.POSITIVE_INFINITY;
    if (Number.isFinite(targetSecondsOfDay) && Number.isFinite(Number(item?.secondsOfDay))) {
      const sec = Number(item.secondsOfDay);
      timeDiffSec = Math.abs(sec - Number(targetSecondsOfDay));
      if (item?.source === 'rede' && sec < 12 * 3600 && Number(targetSecondsOfDay) >= 12 * 3600) {
        timeDiffSec = Math.min(timeDiffSec, Math.abs(sec + 12 * 3600 - Number(targetSecondsOfDay)));
      }
    }
    const matchRank = amountDiffCents <= 1 ? 'exact' : amountDiffCents <= 200 ? 'close' : 'none';
    const priority = matchRank === 'exact' ? 0 : matchRank === 'close' ? 1 : 2;
    return { item, matchRank, amountDiffCents, timeDiffSec, priority, idx };
  });

  annotated.sort((a, b) => {
    if (a.priority !== b.priority) return a.priority - b.priority;
    if (a.priority < 2) {
      if (a.amountDiffCents !== b.amountDiffCents) return a.amountDiffCents - b.amountDiffCents;
      if (a.timeDiffSec !== b.timeDiffSec) return a.timeDiffSec - b.timeDiffSec;
    }
    return a.idx - b.idx;
  });

  return annotated.map(({ item, matchRank, amountDiffCents }) => ({ item, matchRank, amountDiffCents }));
}

function stableJsonSerialize(value) {
  if (value === null || value === undefined) return 'null';
  if (typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((v) => stableJsonSerialize(v)).join(',')}]`;
  }
  const keys = Object.keys(value).sort();
  return `{${keys
    .filter((k) => value[k] !== undefined)
    .map((k) => `${JSON.stringify(k)}:${stableJsonSerialize(value[k])}`)
    .join(',')}}`;
}

/**
 * Gera assinaturas determinísticas do estado da conferência para evitar gravar arquivos/itens em duplicidade durante o auto-save.
 */
export function buildCashDraftSyncSignature({
  activeSessionId = null,
  files = [],
  manualInputs = {},
  manualResolutions = [],
  aiAnalysis = null
} = {}) {
  const validFiles = (Array.isArray(files) ? files : []).filter((f) => f && f.parsed && f.parsed.status === 'ok');
  const filesSignature = validFiles
    .map((f) => {
      const p = f.parsed;
      const rowsCount = Array.isArray(p.rows) ? p.rows.length : 0;
      return `${f.fileName || p.fileName || ''}|${p.fileType || ''}|${p.periodStart || ''}|${p.periodEnd || ''}|${rowsCount}|${Number(f.fileSizeBytes || 0)}`;
    })
    .join(';;');

  const resolutionsSignature = stableJsonSerialize(Array.isArray(manualResolutions) ? manualResolutions : []);
  const inputsSignature = stableJsonSerialize(manualInputs || {});
  const aiSignature = stableJsonSerialize(aiAnalysis || null);
  const stateSignature = `${activeSessionId || ''}::${filesSignature}::${resolutionsSignature}::${inputsSignature}::${aiSignature}`;

  return {
    hasValidFiles: validFiles.length > 0,
    filesSignature,
    resolutionsSignature,
    inputsSignature,
    stateSignature
  };
}

/**
 * Detecta se a sessão na nuvem foi modificada após a base conhecida por este navegador/PC.
 */
export function hasRemoteUpdatedAtConflict(expectedUpdatedAt, actualCloudUpdatedAt, toleranceMs = 1500) {
  const expTs = Date.parse(expectedUpdatedAt || '');
  const actTs = Date.parse(actualCloudUpdatedAt || '');
  if (!Number.isFinite(expTs) || !Number.isFinite(actTs)) return false;
  return actTs - expTs > toleranceMs;
}

/**
 * Detecta se existe versão mais recente no Supabase comparada ao rascunho/base carregada localmente.
 */
export function hasCloudSessionNewerVersion(localDraftOrBaseIso, cloudSession) {
  if (!localDraftOrBaseIso || !cloudSession) return false;
  if (
    typeof localDraftOrBaseIso === 'object' &&
    localDraftOrBaseIso.activeSessionId &&
    cloudSession.id &&
    localDraftOrBaseIso.activeSessionId !== cloudSession.id
  ) {
    return false;
  }
  const baseIso =
    typeof localDraftOrBaseIso === 'string'
      ? localDraftOrBaseIso
      : localDraftOrBaseIso.baseCloudUpdatedAt || localDraftOrBaseIso.updatedAt || '';
  const baseTs = Date.parse(baseIso);
  const cloudTs = Date.parse(cloudSession.updated_at || cloudSession.created_at || '');
  return Number.isFinite(baseTs) && Number.isFinite(cloudTs) && cloudTs > baseTs + 1500;
}

/**
 * Decide se o rascunho local deve sobrepor o snapshot remoto ao reabrir uma sessão (protegendo edições feitas em outro PC).
 */
export function shouldPreferLocalDraftOverSession(localDraft, cloudSession) {
  if (!localDraft || !cloudSession) return false;
  if (!localDraft.activeSessionId || localDraft.activeSessionId !== cloudSession.id) return false;
  const localTs = Date.parse(localDraft.updatedAt || '');
  const cloudTs = Date.parse(cloudSession.updated_at || cloudSession.created_at || '');
  const baseTs = Date.parse(localDraft.baseCloudUpdatedAt || '');

  if (!localDraft.pendingCloudSync) {
    return Number.isFinite(localTs) && (!Number.isFinite(cloudTs) || localTs > cloudTs);
  }

  if (!Number.isFinite(cloudTs)) return true;

  // Se a nuvem não mudou desde que este PC carregou/salvou a sessão, edição offline local é legítima
  if (Number.isFinite(baseTs) && cloudTs <= baseTs + 1500) {
    return true;
  }

  // Se outro PC atualizou a nuvem depois ou não temos base registrada, rascunho local mais antigo nunca sobrescreve a nuvem
  return Number.isFinite(localTs) && localTs > cloudTs;
}

/**
 * Resolve abertura de sessão comparando rascunho local vs snapshot remoto, impedindo perda de arquivos enviados em outro PC.
 */
export function resolveSessionRecoveryCandidate(localDraft, cloudSession) {
  const snap = cloudSession?.reconciled_summary || {};
  const rawCloudFiles = Array.isArray(snap.parsedFilesSnapshot) ? snap.parsedFilesSnapshot : [];
  const cloudFiles = rawCloudFiles.map((pf, idx) => ({
    id: `saved_${cloudSession?.id || 'cloud'}_${idx}`,
    fileName: pf.fileName,
    fileSizeBytes: Number(pf.fileSizeBytes || 0),
    parsed: pf
  }));
  const cloudInputs = snap.manualInputs || {
    cashCountedCents: cloudSession?.cash_drawer_counted_cents ?? null,
    notes: stripForcedCashMarkerTag(cloudSession?.cash_notes || '')
  };
  const cloudResolutions = Array.isArray(snap.manualResolutions) ? snap.manualResolutions : [];
  const cloudAi = cloudSession?.ai_last_analysis || null;

  const sameSession = Boolean(localDraft && cloudSession && localDraft.activeSessionId === cloudSession.id);
  const preferLocal = shouldPreferLocalDraftOverSession(localDraft, cloudSession);

  if (!preferLocal) {
    return {
      source: 'cloud',
      recoveredPending: false,
      multiPcMerged: false,
      staleLocalDiscarded: Boolean(
        sameSession && (localDraft.pendingCloudSync || hasCloudSessionNewerVersion(localDraft, cloudSession))
      ),
      files: cloudFiles,
      manualInputs: cloudInputs,
      manualResolutions: cloudResolutions,
      aiAnalysis: cloudAi
    };
  }

  const canUseLocalFiles =
    Array.isArray(localDraft.files) && localDraft.files.length > 0 && !localDraft.compactedForQuota;
  const localFiles = canUseLocalFiles ? localDraft.files : cloudFiles;
  const mergedInputs = localDraft.manualInputs || cloudInputs;
  const mergedResolutions = Array.isArray(localDraft.manualResolutions)
    ? localDraft.manualResolutions
    : cloudResolutions;
  const mergedAi = localDraft.aiAnalysis !== undefined ? localDraft.aiAnalysis : cloudAi;

  const cloudTs = Date.parse(cloudSession?.updated_at || cloudSession?.created_at || '');
  const baseTs = Date.parse(localDraft.baseCloudUpdatedAt || '');
  const cloudAdvancedSinceBase =
    Number.isFinite(cloudTs) && Number.isFinite(baseTs) && cloudTs > baseTs + 1500;

  if (cloudAdvancedSinceBase && canUseLocalFiles && cloudFiles.length > 0) {
    const localKeyMap = new Map();
    for (const lf of localFiles) {
      localKeyMap.set(buildCashFileDedupKey(lf), lf);
    }
    const extraCloudFiles = cloudFiles.filter((cf) => !localKeyMap.has(buildCashFileDedupKey(cf)));
    if (extraCloudFiles.length > 0) {
      return {
        source: 'merged_multi_pc',
        recoveredPending: true,
        multiPcMerged: true,
        staleLocalDiscarded: false,
        files: [...extraCloudFiles, ...localFiles],
        manualInputs: mergedInputs,
        manualResolutions: mergedResolutions,
        aiAnalysis: mergedAi
      };
    }
  }

  return {
    source: 'local_recovery',
    recoveredPending: true,
    multiPcMerged: false,
    staleLocalDiscarded: false,
    files: localFiles,
    manualInputs: mergedInputs,
    manualResolutions: mergedResolutions,
    aiAnalysis: mergedAi
  };
}

/**
 * Aplica preenchimentos padrão no espelho aberto (Só Sangria R$ 0,00 na gaveta e Pendentes REAL = SISTEMA),
 * preservando edições manuais do usuário, rascunhos legados com override próprio e sessões já fechadas.
 */
export function buildDefaultManualInputsPatch(
  manualInputs = {},
  reconciliationResult = null,
  { isClosedSession = false } = {}
) {
  if (isClosedSession || !reconciliationResult) return null;

  const current = manualInputs && typeof manualInputs === 'object' ? manualInputs : {};
  const patch = {};
  let changed = false;

  const hasCashCounted =
    current.cashCountedCents !== undefined && current.cashCountedCents !== null;
  const effectiveScope = current.reconciliationScope || reconciliationResult.reconciliationScope || null;
  const drawer = reconciliationResult.cashDrawerSummary || null;
  const cashRow = Array.isArray(reconciliationResult.mirrorRows)
    ? reconciliationResult.mirrorRows.find((r) => r && r.key === 'saldo_dinheiro')
    : null;
  const sangriaCents = drawer
    ? Number(drawer.sangriaCents || 0) + Number(drawer.sangriaIntermediariaCents || 0)
    : Number(cashRow?.realCents || 0);
  const hasSummaryTxt = Boolean(
    drawer?.caixaCegoDinheiro ||
      drawer?.caixaCegoSangria ||
      reconciliationResult.reportCompleteness?.activeChannels?.expectsCaixaCego
  );
  const canAutoZeroDrawer =
    effectiveScope !== 'sales_only' &&
    !cashRow?.isExcludedFromScope &&
    (sangriaCents > 0 || hasSummaryTxt);

  if (!hasCashCounted && current.cashDrawerZeroConfirmed === undefined && canAutoZeroDrawer) {
    patch.cashCountedCents = 0;
    patch.cashDrawerZeroConfirmed = true;
    changed = true;
  }

  const pendentesRow = Array.isArray(reconciliationResult.mirrorRows)
    ? reconciliationResult.mirrorRows.find((r) => r && r.key === 'pendentes')
    : null;
  const sysPendentesCents = Number(pendentesRow?.systemCents || 0);
  const currentOverrides =
    current.categoryRealOverrides && typeof current.categoryRealOverrides === 'object'
      ? current.categoryRealOverrides
      : {};
  const hasExplicitPendentes = currentOverrides.pendentes !== undefined;
  const userTouchedPendentes = Boolean(current.pendentesTouched);
  const canAutoFillPendentes =
    !userTouchedPendentes && (!hasExplicitPendentes || Boolean(current.pendentesAutoSynced));

  if (
    sysPendentesCents > 0 &&
    canAutoFillPendentes &&
    (!hasExplicitPendentes || Number(currentOverrides.pendentes) !== sysPendentesCents || current.pendentesAutoSynced !== true)
  ) {
    patch.categoryRealOverrides = {
      ...currentOverrides,
      pendentes: sysPendentesCents
    };
    patch.pendentesAutoSynced = true;
    changed = true;
  }

  return changed ? patch : null;
}

/**
 * Indexa itens de sistema ↔ recebimentos bancários vinculados para consulta bidirecional nos detalhes.
 */
export function buildPairedItemsByIdMap(matchedPairs = []) {
  const map = new Map();
  for (const pair of matchedPairs || []) {
    const sysItems = Array.isArray(pair?.systemItems) ? pair.systemItems : [];
    const realItems = Array.isArray(pair?.realItems) ? pair.realItems : [];
    for (const s of sysItems) {
      if (!s?.id) continue;
      const existing = map.get(s.id) || [];
      map.set(s.id, existing.length > 0 ? [...existing, ...realItems] : [...realItems]);
    }
    for (const r of realItems) {
      if (!r?.id) continue;
      const existing = map.get(r.id) || [];
      map.set(r.id, existing.length > 0 ? [...existing, ...sysItems] : [...sysItems]);
    }
  }
  return map;
}

/**
 * Monta o plano estruturado de ação para levar o caixa da Saúde atual até 100%,
 * gerando pares rápidos de batimento e dicas focadas na diferença real (sobra/falta).
 */
export function buildCashHealthActionPlan(result = {}) {
  const breakdown = result?.healthBreakdown || {};
  const rawHealthScore = Math.max(
    0,
    Math.min(100, Math.round(Number(breakdown.rawHealthScore ?? result?.rawHealthScore ?? result?.healthScore ?? 0)))
  );
  const effectiveHealthScore = Math.max(0, Math.min(100, Math.round(Number(result?.healthScore ?? rawHealthScore))));
  const isForcedBalanced = Boolean(result?.isForcedBalanced);
  const diffTotalCents = Math.round(Number(result?.diffTotalCents || 0));

  const suggestions = Array.isArray(result?.suggestions) ? result.suggestions : [];
  const missingInBank = Array.isArray(result?.missingInBank) ? result.missingInBank : [];
  const extraInBank = Array.isArray(result?.extraInBank) ? result.extraInBank : [];
  const drawer = result?.cashDrawerSummary || {};
  const warnings = Array.isArray(result?.periodDiagnostics?.validationWarnings)
    ? result.periodDiagnostics.validationWarnings
    : [];
  const criticalWarnings = warnings.filter((w) => w && (w.severity === 'error' || w.severity === 'warning'));

  const smallDiffCount = suggestions.filter(
    (s) => s.reasonType === 'small_diff' || s.reasonType === 'high_similarity'
  ).length;
  const nonDrawerSugCount = suggestions.filter(
    (s) => s.reasonType !== 'cash_to_pending' && s.reasonType !== 'surplus_to_cash'
  ).length;
  const structuralSugCount = Math.max(0, nonDrawerSugCount - smallDiffCount);

  const sugRecoverablePts = Math.round((structuralSugCount * 2.5 + smallDiffCount * 1.5) * 10) / 10;
  const missingRecoverablePts = missingInBank.length * 3;
  const extraRecoverablePts = extraInBank.length * 2;
  const unmatchedRecoverablePts = missingRecoverablePts + extraRecoverablePts;
  const diffPenaltyPts = Number(breakdown.diffPenaltyPts || 0);

  const mirrorRows = Array.isArray(result?.mirrorRows) ? result.mirrorRows : [];
  const cashRow = mirrorRows.find((r) => r && r.key === 'saldo_dinheiro') || null;
  const isSalesOnly =
    result?.reconciliationScope === 'sales_only' || Boolean(cashRow?.isExcludedFromScope);
  const cashDiffCents = isSalesOnly ? 0 : Number(cashRow?.diffCents || 0);
  const drawerUninformed = isSalesOnly ? false : (drawer.countedCents === null && !cashRow?.hasRealInput);

  const steps = [];

  if (suggestions.length > 0) {
    steps.push({
      key: 'suggestions',
      priority: 1,
      title: `Revisar ${suggestions.length} sugestão(ões) pronta(s) do auditor`,
      description: 'Confirmar ou rejeitar as sugestões já calculadas pelo sistema reduz faltas e sobras em 1 clique.',
      pendingCount: suggestions.length,
      recoverablePoints: Math.max(1, sugRecoverablePts),
      actionLabel: 'Abrir Sugestões',
      targetMode: 'sugestoes'
    });
  }

  if (missingInBank.length > 0 || extraInBank.length > 0) {
    steps.push({
      key: 'unmatched',
      priority: 2,
      title: `Bater ${missingInBank.length} venda(s) PDV × ${extraInBank.length} entrada(s) do Banco`,
      description:
        diffTotalCents !== 0
          ? `Use os pares rápidos abaixo para explicar ${diffTotalCents > 0 ? 'a sobra de +' : 'a falta de -'}R$ ${(Math.abs(diffTotalCents) / 100).toFixed(2).replace('.', ',')} e zerar pendências.`
          : 'Vincule os recebimentos restantes lado a lado, troque a forma de pagamento ou justifique exceções.',
      pendingCount: missingInBank.length + extraInBank.length,
      recoverablePoints: unmatchedRecoverablePts,
      actionLabel: 'Ir p/ Batimento Rápido',
      targetMode: 'batimento'
    });
  }

  if (drawerUninformed || Math.abs(cashDiffCents) > 100) {
    steps.push({
      key: 'drawer',
      priority: 3,
      title: drawerUninformed
        ? 'Confirmar Dinheiro Contado na gaveta'
        : `Verificar diferença física de ${cashDiffCents > 0 ? '+' : '-'}R$ ${(Math.abs(cashDiffCents) / 100).toFixed(2).replace('.', ',')} na gaveta`,
      description: drawerUninformed
        ? 'Confirme Só Sangria (R$ 0,00) ou digite o valor físico contado na aba Espelho.'
        : 'Confira se algum pedido Delivery em Dinheiro foi Nota Pendente ou lance uma justificativa de gaveta.',
      pendingCount: 1,
      recoverablePoints: 0,
      actionLabel: 'Abrir Saldo em Dinheiro',
      targetMode: 'mirror_dinheiro'
    });
  }

  if (criticalWarnings.length > 0) {
    steps.push({
      key: 'warnings',
      priority: 4,
      title: `Checar ${criticalWarnings.length} alerta(s) de auditoria/arquivos`,
      description: criticalWarnings.map((w) => w.title).slice(0, 2).join(' • '),
      pendingCount: criticalWarnings.length,
      recoverablePoints: 0,
      actionLabel: 'Ver Alertas & Checklist',
      targetMode: 'checklist'
    });
  }

  // Pares rápidos recomendados entre Faltam (PDV) e Sobram (Banco) que ainda não foram fechados
  const quickPairs = [];
  for (const sys of missingInBank) {
    let bestReal = null;
    let bestScore = Infinity;
    for (const real of extraInBank) {
      const sAmt = Number(sys.amountCents || 0);
      const rAmt = Number(real.amountCents || 0);
      const maxAmt = Math.max(sAmt, rAmt, 1);
      const simPct = Math.round((1 - Math.abs(sAmt - rAmt) / maxAmt) * 100);
      if (simPct < 65 && Math.abs(sAmt - rAmt) > 1500) continue;

      let dt = Number.isFinite(sys.secondsOfDay) && Number.isFinite(real.secondsOfDay)
        ? Math.abs(sys.secondsOfDay - real.secondsOfDay)
        : 3600;
      if (real.source === 'rede' && real.secondsOfDay < 12 * 3600 && sys.secondsOfDay >= 12 * 3600) {
        dt = Math.min(dt, Math.abs(sys.secondsOfDay - (real.secondsOfDay + 12 * 3600)));
      }
      const sameCatPenalty = sys.category === real.category ? 0 : 120000;
      const score = (100 - simPct) * 100000 + sameCatPenalty + dt;
      if (score < bestScore) {
        bestScore = score;
        bestReal = { real, simPct, diffCents: rAmt - sAmt, dt };
      }
    }
    if (bestReal) {
      quickPairs.push({
        id: `qpair_${sys.id}_${bestReal.real.id}`,
        sysItems: [sys],
        realItems: [bestReal.real],
        similarityPct: bestReal.simPct,
        diffCents: bestReal.diffCents,
        sameCategory: sys.category === bestReal.real.category,
        timeDiffMin: Math.max(1, Math.round(bestReal.dt / 60)),
        explainsGlobalDiff:
          diffTotalCents !== 0 &&
          Math.abs(bestReal.diffCents - diffTotalCents) <= Math.max(300, Math.round(Math.abs(diffTotalCents) * 0.35))
      });
    }
  }
  quickPairs.sort((a, b) => b.similarityPct - a.similarityPct || a.timeDiffMin - b.timeDiffMin);

  const missingTotalCents = missingInBank.reduce((s, i) => s + Number(i.amountCents || 0), 0);
  const extraTotalCents = extraInBank.reduce((s, i) => s + Number(i.amountCents || 0), 0);

  return {
    rawHealthScore,
    effectiveHealthScore,
    isForcedBalanced,
    forcedReason: result?.forcedBalanced?.reason || '',
    pointsMissing: Math.max(0, 100 - rawHealthScore),
    diffTotalCents,
    cashDiffCents,
    missingTotalCents,
    extraTotalCents,
    tableNetDiffCents: extraTotalCents - missingTotalCents,
    diffPenaltyPts,
    sugRecoverablePts,
    missingRecoverablePts,
    extraRecoverablePts,
    unmatchedRecoverablePts,
    steps,
    quickPairs: quickPairs.slice(0, 8)
  };
}

function formatExpressBrl(cents) {
  const num = Number(cents || 0);
  const abs = Math.abs(num);
  const sign = num < 0 ? '-' : '';
  return `${sign}R$ ${(abs / 100).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function resolveNextBusinessDayIso(dateStr) {
  if (!ISO_DATE_RE.test(String(dateStr || ''))) return { expectedDate: '', companionDate: null, dayOfWeek: -1 };
  const d = new Date(`${dateStr}T12:00:00Z`);
  if (Number.isNaN(d.getTime())) return { expectedDate: '', companionDate: null, dayOfWeek: -1 };
  const dayOfWeek = d.getUTCDay();
  if (dayOfWeek === 5) {
    return { expectedDate: addDaysIso(dateStr, 3), companionDate: addDaysIso(dateStr, 1), dayOfWeek };
  }
  if (dayOfWeek === 6) {
    return { expectedDate: addDaysIso(dateStr, 2), companionDate: addDaysIso(dateStr, -1), dayOfWeek };
  }
  return { expectedDate: addDaysIso(dateStr, 1), companionDate: null, dayOfWeek };
}

function collectPaygoSettlementsByDate(parsedFiles = []) {
  const byDate = new Map();
  let hasOfxFile = false;
  let ofxPeriodStart = '';
  let ofxPeriodEnd = '';

  for (const file of Array.isArray(parsedFiles) ? parsedFiles : []) {
    if (file?.fileType !== 'extrato_ofx') continue;
    hasOfxFile = true;
    const pStart = String(file.periodStart || '');
    const pEnd = String(file.periodEnd || '');
    if (ISO_DATE_RE.test(pStart) && (!ofxPeriodStart || pStart < ofxPeriodStart)) ofxPeriodStart = pStart;
    if (ISO_DATE_RE.test(pEnd) && (!ofxPeriodEnd || pEnd > ofxPeriodEnd)) ofxPeriodEnd = pEnd;

    for (const row of Array.isArray(file.rows) ? file.rows : []) {
      const amountCents = Number(row?.amountCents || 0);
      const isCredit = row?.isCredit !== false && amountCents > 0;
      const memo = String(row?.memo || '');
      const isPaygo = row?.ofxClass === 'liquidacao_maquininha' || /paygo\s*administr/i.test(memo);
      const dateStr = String(row?.dateStr || '');
      if (!isCredit || !isPaygo || !ISO_DATE_RE.test(dateStr)) continue;
      if (!ofxPeriodStart || dateStr < ofxPeriodStart) ofxPeriodStart = dateStr;
      if (!ofxPeriodEnd || dateStr > ofxPeriodEnd) ofxPeriodEnd = dateStr;
      const current = byDate.get(dateStr) || { amountCents: 0, count: 0 };
      current.amountCents += amountCents;
      current.count += 1;
      byDate.set(dateStr, current);
    }
  }

  return { hasOfxFile, ofxPeriodStart, ofxPeriodEnd, byDate };
}

function sumC6PayCardFromRawFiles(parsedFiles = [], targetDate = '') {
  if (!ISO_DATE_RE.test(String(targetDate || ''))) return { netCents: 0, grossCents: 0, feeCents: 0, count: 0 };
  let netCents = 0;
  let grossCents = 0;
  let feeCents = 0;
  let count = 0;

  for (const file of Array.isArray(parsedFiles) ? parsedFiles : []) {
    if (file?.fileType !== 'adquirente_c6pay') continue;
    for (const row of Array.isArray(file.rows) ? file.rows : []) {
      if (row?.isApproved === false || row?.category !== 'cartao') continue;
      if (String(row?.dateStr || '') !== targetDate) continue;
      const amt = Number(row?.amountCents || 0);
      const fee = Number(row?.feeCents || 0);
      const net = row?.netCents != null ? Number(row.netCents) : Math.max(0, amt - fee);
      grossCents += amt;
      feeCents += fee;
      netCents += net;
      count += 1;
    }
  }
  return { netCents, grossCents, feeCents, count };
}

function evaluatePaygoSettlementProof({ result, parsedFiles, referenceDate }) {
  const redeNote = 'Rede liquida em outra conta bancária (não aparece neste extrato OFX C6).';
  const ofxInfo = collectPaygoSettlementsByDate(parsedFiles);
  const { expectedDate, companionDate, dayOfWeek } = resolveNextBusinessDayIso(referenceDate);
  const activeChannels = result?.reportCompleteness?.activeChannels || null;

  const realPool = Array.isArray(result?.activeRealItems) && result.activeRealItems.length > 0
    ? result.activeRealItems
    : (Array.isArray(result?.realItems) ? result.realItems : []);

  let c6NetCents = 0;
  let c6GrossCents = 0;
  let c6FeeCents = 0;

  for (const item of realPool) {
    if (item?.source !== 'c6pay' || item?.category !== 'cartao') continue;
    const itemDate = String(item?.dateStr || '');
    if (ISO_DATE_RE.test(itemDate) && ISO_DATE_RE.test(String(referenceDate || '')) && itemDate !== referenceDate) continue;
    const amt = Number(item?.amountCents || 0);
    const fee = Number(item?.feeCents || 0);
    const net = item?.netAmountCents != null ? Number(item.netAmountCents) : Math.max(0, amt - fee);
    c6GrossCents += amt;
    c6FeeCents += fee;
    c6NetCents += net;
  }

  if (c6GrossCents === 0 && ISO_DATE_RE.test(String(referenceDate || ''))) {
    const rawTarget = sumC6PayCardFromRawFiles(parsedFiles, referenceDate);
    if (rawTarget.grossCents > 0) {
      c6GrossCents = rawTarget.grossCents;
      c6FeeCents = rawTarget.feeCents;
      c6NetCents = rawTarget.netCents;
    }
  }

  const hasC6PayFileInList = (Array.isArray(parsedFiles) ? parsedFiles : []).some(
    (f) => (f?.parsed?.fileType || f?.fileType) === 'adquirente_c6pay'
  );
  const hasC6PaySignal = Boolean(
    activeChannels?.hasC6Pay ||
      activeChannels?.expectsC6Pay ||
      hasC6PayFileInList ||
      c6GrossCents > 0 ||
      Number(result?.financialMetrics?.cardBreakdown?.c6PayCardCents || 0) > 0 ||
      ofxInfo.byDate.size > 0
  );

  const companionStats = companionDate ? sumC6PayCardFromRawFiles(parsedFiles, companionDate) : { netCents: 0 };
  const companionNetCents = companionStats.netCents;

  if (!hasC6PaySignal) {
    return {
      isApplicable: false,
      status: 'not_applicable',
      title: 'Prova bancária PAYGO não aplicável (empresa sem C6 Pay)',
      detail: 'Esta conferência não utiliza maquininha C6 Pay.',
      expectedSettlementDate: expectedDate,
      c6NetCents: 0,
      c6GrossCents: 0,
      c6FeeCents: 0,
      companionDate,
      companionNetCents: 0,
      paygoBankCents: null,
      paygoCount: 0,
      ofxPeriodStart: ofxInfo.ofxPeriodStart,
      ofxPeriodEnd: ofxInfo.ofxPeriodEnd,
      redeNote: ''
    };
  }

  if (!ofxInfo.hasOfxFile) {
    return {
      isApplicable: true,
      status: 'no_ofx',
      title: 'Extrato OFX ausente para prova bancária PAYGO',
      detail: 'Envie o extrato OFX do dia útil seguinte para conferir a liquidação líquida da C6 Pay (PAYGO).',
      expectedSettlementDate: expectedDate,
      c6NetCents,
      c6GrossCents,
      c6FeeCents,
      companionDate,
      companionNetCents,
      paygoBankCents: null,
      paygoCount: 0,
      ofxPeriodStart: '',
      ofxPeriodEnd: '',
      redeNote
    };
  }

  if (c6NetCents <= 0) {
    return {
      isApplicable: true,
      status: 'no_c6_card',
      title: 'Sem vendas C6 Pay de cartão nesta data',
      detail: 'Nenhuma venda de cartão C6 Pay apurada para confrontar com PAYGO no OFX.',
      expectedSettlementDate: expectedDate,
      c6NetCents: 0,
      c6GrossCents: 0,
      c6FeeCents: 0,
      companionDate,
      companionNetCents,
      paygoBankCents: null,
      paygoCount: 0,
      ofxPeriodStart: ofxInfo.ofxPeriodStart,
      ofxPeriodEnd: ofxInfo.ofxPeriodEnd,
      redeNote
    };
  }

  const paygoEntry = expectedDate ? ofxInfo.byDate.get(expectedDate) || null : null;
  const paygoBankCents = paygoEntry ? paygoEntry.amountCents : null;
  const paygoCount = paygoEntry ? paygoEntry.count : 0;

  if (expectedDate && (!ofxInfo.ofxPeriodEnd || ofxInfo.ofxPeriodEnd < expectedDate) && !paygoEntry) {
    return {
      isApplicable: true,
      status: 'awaiting_business_day',
      title: `Aguardando próximo dia útil (${formatDateBr(expectedDate)}) no OFX`,
      detail: `C6 Pay líquido de ${formatExpressBrl(c6NetCents)} cai na conta somente em ${formatDateBr(expectedDate)} via PAYGO ADMINISTR (OFX atual vai até ${formatDateBr(ofxInfo.ofxPeriodEnd)}).`,
      expectedSettlementDate: expectedDate,
      c6NetCents,
      c6GrossCents,
      c6FeeCents,
      companionDate,
      companionNetCents,
      paygoBankCents: null,
      paygoCount: 0,
      ofxPeriodStart: ofxInfo.ofxPeriodStart,
      ofxPeriodEnd: ofxInfo.ofxPeriodEnd,
      redeNote
    };
  }

  const observedBankCents = paygoBankCents ?? 0;
  const soloDiff = observedBankCents - c6NetCents;
  if (Math.abs(soloDiff) <= 10) {
    return {
      isApplicable: true,
      status: 'matched',
      title: `Líquido C6 Pay comprovado no OFX (${formatDateBr(expectedDate)})`,
      detail: `PAYGO ADMINISTR depositou ${formatExpressBrl(observedBankCents)} em ${formatDateBr(expectedDate)} — bate com C6 Pay líquido (${formatExpressBrl(c6NetCents)}).`,
      expectedSettlementDate: expectedDate,
      c6NetCents,
      c6GrossCents,
      c6FeeCents,
      companionDate,
      companionNetCents,
      paygoBankCents: observedBankCents,
      paygoCount,
      ofxPeriodStart: ofxInfo.ofxPeriodStart,
      ofxPeriodEnd: ofxInfo.ofxPeriodEnd,
      redeNote
    };
  }

  const combinedWeekendNet = c6NetCents + companionNetCents;
  if (companionNetCents > 0 && Math.abs(observedBankCents - combinedWeekendNet) <= 10) {
    return {
      isApplicable: true,
      status: 'matched_consolidated',
      title: `Fim de semana C6 Pay comprovado no OFX de Segunda (${formatDateBr(expectedDate)})`,
      detail: `PAYGO de ${formatDateBr(expectedDate)} (${formatExpressBrl(observedBankCents)}) consolida ${formatDateBr(referenceDate)} (${formatExpressBrl(c6NetCents)}) + ${formatDateBr(companionDate)} (${formatExpressBrl(companionNetCents)}).`,
      expectedSettlementDate: expectedDate,
      c6NetCents,
      c6GrossCents,
      c6FeeCents,
      companionDate,
      companionNetCents,
      paygoBankCents: observedBankCents,
      paygoCount,
      ofxPeriodStart: ofxInfo.ofxPeriodStart,
      ofxPeriodEnd: ofxInfo.ofxPeriodEnd,
      redeNote
    };
  }

  if ((dayOfWeek === 5 || dayOfWeek === 6) && observedBankCents > c6NetCents + 100) {
    const companionRemainderCents = observedBankCents - c6NetCents;
    return {
      isApplicable: true,
      status: 'includes_weekend_companion',
      title: `PAYGO de Segunda (${formatDateBr(expectedDate)}) inclui Sexta + Sábado`,
      detail: `Banco creditou ${formatExpressBrl(observedBankCents)} (esta data líquida ${formatExpressBrl(c6NetCents)} + ${formatExpressBrl(companionRemainderCents)} referente a ${formatDateBr(companionDate)}).`,
      expectedSettlementDate: expectedDate,
      c6NetCents,
      c6GrossCents,
      c6FeeCents,
      companionDate,
      companionNetCents,
      paygoBankCents: observedBankCents,
      paygoCount,
      ofxPeriodStart: ofxInfo.ofxPeriodStart,
      ofxPeriodEnd: ofxInfo.ofxPeriodEnd,
      redeNote
    };
  }

  return {
    isApplicable: true,
    status: 'mismatch',
    title: `Diferença entre C6 Pay líquido e PAYGO de ${formatDateBr(expectedDate)}`,
    detail: `C6 Pay líquido esperado ${formatExpressBrl(c6NetCents)} vs PAYGO no banco ${formatExpressBrl(observedBankCents)} (dif. ${formatExpressBrl(soloDiff)}).`,
    expectedSettlementDate: expectedDate,
    c6NetCents,
    c6GrossCents,
    c6FeeCents,
    companionDate,
    companionNetCents,
    paygoBankCents: observedBankCents,
    paygoCount,
    ofxPeriodStart: ofxInfo.ofxPeriodStart,
    ofxPeriodEnd: ofxInfo.ofxPeriodEnd,
    redeNote
  };
}

/**
 * Gera validação expressa (Sobra / Falta antes mesmo de conciliar item a item)
 * para a seção Espelho RelConferencia, incluindo checklist de confiabilidade das
 * 4 fontes, compensação cruzada Cartão <-> PIX e comprovação PAYGO D+1 útil no OFX.
 */
export function buildMirrorExpressValidation(result = {}, parsedFiles = [], options = {}) {
  const mirrorRows = Array.isArray(result?.mirrorRows) ? result.mirrorRows : [];
  const rowByKey = new Map(mirrorRows.map((r) => [r?.key, r]));
  const drawer = result?.cashDrawerSummary || {};
  const financialMetrics = result?.financialMetrics || {};
  const cardBreakdown = financialMetrics.cardBreakdown || {};
  const pixBreakdown = financialMetrics.pixBreakdown || {};
  const integrityChecks = result?.periodDiagnostics?.integrityChecks || {};
  const sourcePeriodStats = Array.isArray(result?.periodDiagnostics?.sourcePeriodStats)
    ? result.periodDiagnostics.sourcePeriodStats
    : [];
  const referenceDate = String(result?.referenceDate || '');

  const getRow = (key) => rowByKey.get(key) || null;
  const cashRow = getRow('saldo_dinheiro');
  const cartaoRow = getRow('cartao');
  const pixRow = getRow('pix');
  const pendentesRow = getRow('pendentes');

  const isSalesOnly =
    result?.reconciliationScope === 'sales_only' || Boolean(cashRow?.isExcludedFromScope);
  const activeChannels = result?.reportCompleteness?.activeChannels || null;
  const scopedRows = mirrorRows.filter((r) => r && !r.isExcludedFromScope);

  const systemTotalCents = result?.systemTotalCents != null
    ? Number(result.systemTotalCents)
    : scopedRows.reduce((s, r) => s + Number(r?.systemCents || 0), 0);
  const realTotalCents = result?.realTotalCents != null
    ? Number(result.realTotalCents)
    : scopedRows.reduce((s, r) => s + Number(r?.realCents || 0), 0);
  const diffTotalCents = result?.diffTotalCents != null
    ? Number(result.diffTotalCents)
    : realTotalCents - systemTotalCents;

  const cashDiffCents = isSalesOnly ? 0 : Number(cashRow?.diffCents || 0);
  const cartaoDiffCents = Number(cartaoRow?.diffCents || 0);
  const pixDiffCents = Number(pixRow?.diffCents || 0);
  const pendentesDiffCents = Number(pendentesRow?.diffCents || 0);
  const digitalSystemCents = Number(cartaoRow?.systemCents || 0) + Number(pixRow?.systemCents || 0);
  const digitalRealCents = Number(cartaoRow?.realCents || 0) + Number(pixRow?.realCents || 0);
  const digitalDiffCents = cartaoDiffCents + pixDiffCents;
  const otherDiffCents = diffTotalCents - cashDiffCents - digitalDiffCents - pendentesDiffCents;

  const parsedFileTypesList = Array.isArray(parsedFiles)
    ? parsedFiles.map((f) => f?.parsed?.fileType || f?.fileType).filter(Boolean)
    : [];
  const fileTypes = new Set([
    ...parsedFileTypesList,
    ...sourcePeriodStats.map((s) => s?.fileType).filter(Boolean)
  ]);
  const redeFilesCount = Math.max(
    parsedFileTypesList.filter((ft) => ft === 'adquirente_rede').length,
    sourcePeriodStats.filter((s) => s?.fileType === 'adquirente_rede').length
  );
  const hasRedeFile = fileTypes.has('adquirente_rede') || Number(cardBreakdown.redeCardCents || 0) > 0;
  const hasC6PayFile = fileTypes.has('adquirente_c6pay') || Number(cardBreakdown.c6PayCardCents || 0) > 0;
  const hasAcquirerFiles = hasRedeFile || hasC6PayFile;
  const hasOfxFile =
    fileTypes.has('extrato_ofx') ||
    fileTypes.has('extrato_generico') ||
    Number(pixBreakdown.ofxCents || 0) > 0 ||
    (Array.isArray(pixBreakdown.ofxByBank) && pixBreakdown.ofxByBank.length > 0);
  const hasDigitalPixEvidence =
    hasOfxFile ||
    Number(pixBreakdown.redePixCents || 0) > 0 ||
    Number(pixBreakdown.c6PayPostCutoffCents || 0) > 0;

  const expectsRede = activeChannels ? Boolean(activeChannels.expectsRede) : hasRedeFile;
  const expectsC6Pay = activeChannels ? Boolean(activeChannels.expectsC6Pay) : hasC6PayFile;
  const expectsOfx = activeChannels ? Boolean(activeChannels.expectsOfx) : false;

  const missingDrawerInput = isSalesOnly
    ? false
    : Boolean(cashRow && drawer.countedCents == null && !cashRow.hasRealInput && cashRow.systemCents !== 0);
  const missingAcquirers = Boolean(
    cartaoRow && cartaoRow.systemCents > 0 && cartaoRow.realCents === 0 && !hasAcquirerFiles
  );
  const onlyOfxLoaded = Boolean(hasOfxFile && !hasAcquirerFiles && cartaoRow && cartaoRow.systemCents > 0 && cartaoRow.realCents === 0);
  const missingOfx = Boolean(
    pixRow && pixRow.systemCents > 0 && pixRow.realCents === 0 && !hasDigitalPixEvidence
  );
  const missingPendentesConfirm = Boolean(
    pendentesRow && pendentesRow.systemCents > 0 && !pendentesRow.hasRealInput
  );

  const swappedToDigitalCents = Number(drawer.swappedToDigitalCents || 0);
  const oppositeDigitalSigns =
    (cartaoDiffCents < -50 && pixDiffCents > 50) || (cartaoDiffCents > 50 && pixDiffCents < -50);
  const hasCompensation = oppositeDigitalSigns || swappedToDigitalCents > 0;

  let compensationExplanation = null;
  if (oppositeDigitalSigns) {
    compensationExplanation =
      `Cartão (${formatExpressBrl(cartaoDiffCents)}) e PIX (${formatExpressBrl(pixDiffCents)}) se compensam parcialmente — ` +
      `Líquido Digital está em ${formatExpressBrl(digitalDiffCents)}.`;
  } else if (swappedToDigitalCents > 0 && !isSalesOnly) {
    compensationExplanation =
      `Há ${formatExpressBrl(swappedToDigitalCents)} trocado entre Dinheiro e Digital já compensado na leitura da gaveta.`;
  }

  const crossDayList = Array.isArray(options?.crossDaySuggestions) ? options.crossDaySuggestions : [];
  const cashMatchedWithAgendaCount = crossDayList.length;

  const expectedAcquirersText =
    expectsRede && !expectsC6Pay
      ? 'o relatório da Rede'
      : expectsC6Pay && !expectsRede
        ? 'o relatório da C6 Pay'
        : expectsRede && expectsC6Pay
          ? 'Rede e C6 Pay'
          : 'o relatório da maquininha';

  let status = 'balanced';
  let verdictLabel = 'CAIXA BATIDO';
  let verdictSummary = isSalesOnly
    ? 'Vendas do PDV e recebimentos das fontes reais fecham em equilíbrio.'
    : 'Totais do PDV e das fontes reais fecham em equilíbrio.';

  if (missingAcquirers || missingOfx) {
    status = 'blocked_missing_sources';
    verdictLabel = 'AGUARDANDO FONTES REAIS';
    verdictSummary = onlyOfxLoaded
      ? `Apenas OFX foi enviado: envie ${expectedAcquirersText} para validar Cartões antes de julgar falta.`
      : 'Falta relatório de maquininha ou extrato bancário para fechar a leitura real.';
  } else if ((missingDrawerInput || missingPendentesConfirm) && Math.abs(diffTotalCents) > 5) {
    status = 'needs_manual_confirm';
    verdictLabel = missingPendentesConfirm && !missingDrawerInput ? 'CONFIRMAR PENDENTES' : 'CONFIRMAR GAVETA / PENDENTES';
    verdictSummary = missingPendentesConfirm
      ? 'Confirme o campo REAL de Pendentes (= Sistema se bater com o TXT) para enxergar a sobra ou falta real.'
      : 'Informe o dinheiro contado na gaveta (ou confirme Só Sangria) para fechar a validação Express.';
  } else if (diffTotalCents > 5) {
    status = 'surplus';
    verdictLabel = 'SOBRA APURADA';
    verdictSummary = isSalesOnly
      ? `Recebimentos reais superam as vendas do PDV em ${formatExpressBrl(diffTotalCents)} (Digital ${formatExpressBrl(digitalDiffCents)}).`
      : `Recebimentos reais superam o PDV em ${formatExpressBrl(diffTotalCents)} (Digital ${formatExpressBrl(digitalDiffCents)} • Gaveta ${formatExpressBrl(cashDiffCents)}).`;
  } else if (diffTotalCents < -5) {
    status = 'shortage';
    verdictLabel = 'FALTA APURADA';
    verdictSummary = isSalesOnly
      ? `Faltam ${formatExpressBrl(Math.abs(diffTotalCents))} nas vendas conciliadas (Digital ${formatExpressBrl(digitalDiffCents)}).`
      : `Faltam ${formatExpressBrl(Math.abs(diffTotalCents))} no confronto geral (Digital ${formatExpressBrl(digitalDiffCents)} • Gaveta ${formatExpressBrl(cashDiffCents)}).`;
  }

  const pendentesTxtCents = integrityChecks.txtDebtorsSumCents ?? integrityChecks.txtPendentesCents ?? null;
  const hasTxtForPendentes = fileTypes.has('fechamento_txt') || pendentesTxtCents != null;
  const pendentesMatchTxt = pendentesTxtCents != null && pendentesRow
    ? Math.abs(Number(pendentesRow.systemCents || 0) - Number(pendentesTxtCents)) <= 5
    : Boolean(integrityChecks.pendentesMatchAcrossReports);

  const verifiedPendingIds = Array.isArray(options?.verifiedPendingIds) ? options.verifiedPendingIds : [];
  const pendingSysItems = (Array.isArray(result?.systemItems) ? result.systemItems : []).filter(
    (it) => it && it.category === 'pendente'
  );
  const pendingChecklist = computePendingChecklistState({
    pendingItems: pendingSysItems,
    verifiedPendingIds,
    pendingDebtors: financialMetrics.pendingDebtors || []
  });

  const missingExpectedAcquirer =
    (expectsRede && !hasRedeFile) || (expectsC6Pay && !hasC6PayFile);
  const acquirerDetailParts = [];
  if (hasRedeFile || expectsRede) {
    acquirerDetailParts.push(
      hasRedeFile
        ? (redeFilesCount > 1 ? `Rede ✓ (${redeFilesCount} arq.)` : 'Rede ✓')
        : 'Rede pendente'
    );
  }
  if (hasC6PayFile || expectsC6Pay) {
    acquirerDetailParts.push(hasC6PayFile ? 'C6 Pay ✓' : 'C6 Pay pendente');
  }
  const acquirerCheckDetail = missingAcquirers
    ? (expectsRede && !expectsC6Pay
        ? 'Sem relatório Rede'
        : expectsC6Pay && !expectsRede
          ? 'Sem relatório C6 Pay'
          : expectsRede && expectsC6Pay
            ? 'Sem Rede e C6 Pay'
            : 'Sem maquininha carregada')
    : (acquirerDetailParts.join(' • ') || 'Sem vendas em cartão');

  const pixCheckStatus = missingOfx
    ? 'missing'
    : (expectsOfx && !hasOfxFile ? 'warning' : 'ok');
  const pixCheckLabel = hasOfxFile || expectsOfx || missingOfx
    ? 'Extrato PIX'
    : hasDigitalPixEvidence
      ? 'PIX Maquininha'
      : 'Canal PIX';
  const pixCheckDetail = hasOfxFile
    ? `OFX ${formatExpressBrl(pixBreakdown.ofxCents || pixRow?.realCents || 0)}`
    : hasDigitalPixEvidence
      ? (Number(pixBreakdown.redePixCents || 0) > 0 && Number(pixBreakdown.c6PayPostCutoffCents || 0) === 0
          ? `Rede PIX ${formatExpressBrl(pixBreakdown.redePixCents)}`
          : `Maquininhas PIX ${formatExpressBrl(Number(pixBreakdown.redePixCents || 0) + Number(pixBreakdown.c6PayPostCutoffCents || 0))}`)
      : (missingOfx || expectsOfx ? 'Sem OFX carregado' : 'Sem PIX no período');

  const noPendentesInPeriod =
    Number(pendentesRow?.systemCents || 0) === 0 && Number(pendentesRow?.realCents || 0) === 0;

  const confidenceChecks = [
    {
      id: 'gaveta',
      label: isSalesOnly ? 'Gaveta (Opcional)' : 'Gaveta Contada',
      status: isSalesOnly ? 'ok' : (missingDrawerInput ? 'warning' : (Math.abs(cashDiffCents) <= 50 ? 'ok' : 'warning')),
      detail: isSalesOnly
        ? (Number(cashRow?.systemCents || 0) > 0
            ? `PDV ${formatExpressBrl(cashRow.systemCents)} • Fora do foco Vendas`
            : 'Fora do foco Conciliar Vendas')
        : missingDrawerInput
          ? 'Aguardando contagem ou Só Sangria'
          : `Sangria ${formatExpressBrl(drawer.sangriaCents || 0)} • Dif. ${formatExpressBrl(cashDiffCents)}`,
      actionType: 'focus_cash'
    },
    {
      id: 'maquininhas',
      label: 'Maquininhas',
      status: missingAcquirers
        ? 'missing'
        : (missingExpectedAcquirer ? 'warning' : (hasAcquirerFiles || Number(cartaoRow?.systemCents || 0) === 0 ? 'ok' : 'warning')),
      detail: acquirerCheckDetail,
      actionType: missingAcquirers ? 'open_checklist' : 'open_cartao'
    },
    {
      id: 'extrato_pix',
      label: pixCheckLabel,
      status: pixCheckStatus,
      detail: pixCheckDetail,
      actionType: (hasOfxFile || hasDigitalPixEvidence) ? 'open_pix' : 'open_checklist'
    },
    {
      id: 'pendentes_txt',
      label: hasTxtForPendentes ? 'Pendentes = TXT' : 'Notas Pendentes',
      status: noPendentesInPeriod
        ? 'ok'
        : missingPendentesConfirm
          ? 'warning'
          : (pendentesRow && Math.abs(pendentesDiffCents) <= 5 && (pendentesMatchTxt || !hasTxtForPendentes || pendingChecklist.isFullyVerified) ? 'ok' : 'warning'),
      detail: noPendentesInPeriod
        ? 'Sem pendentes no dia'
        : missingPendentesConfirm
          ? `Confirmar ${formatExpressBrl(pendentesRow?.systemCents || 0)}`
          : pendingChecklist.isFullyVerified
            ? `✓ ${pendingChecklist.totalCount}/${pendingChecklist.totalCount} conferidos OK`
            : pendingChecklist.verifiedCount > 0
              ? `Conferindo ${pendingChecklist.verifiedCount}/${pendingChecklist.totalCount} (faltam ${pendingChecklist.remainingCount})`
              : (pendentesMatchTxt || !hasTxtForPendentes
                ? `Batido (${formatExpressBrl(pendentesRow?.realCents || 0)})`
                : `Dif. ${formatExpressBrl(pendentesDiffCents)}`),
      actionType: 'focus_pendentes'
    }
  ];

  const rowValidations = {};
  for (const row of mirrorRows) {
    const key = row?.key;
    if (!key) continue;
    const diff = Number(row?.diffCents || 0);
    if (key === 'saldo_dinheiro') {
      if (isSalesOnly || row.isExcludedFromScope) {
        rowValidations[key] = {
          status: 'ok',
          badgeLabel: 'Opcional • Foco Vendas',
          hint: 'Modo Conciliar Vendas ativo — a gaveta física não afeta a diferença das vendas.',
          canConfirmSystem: false,
          canConfirmZeroDrawer: false
        };
        continue;
      }
      const canConfirmZeroDrawer = Boolean(
        drawer.countedCents == null && !row.hasRealInput && Number(drawer.sangriaCents || 0) >= 0
      );
      const sysVal = Number(row?.systemCents || 0);
      const diag = drawer?.drawerDiagnosis || null;
      const badgeLabel = canConfirmZeroDrawer
        ? 'Confirmar Gaveta'
        : sysVal < 0
          ? (diag?.missingInitialFund ? 'Sistema Negativo • Sem Fundo' : 'Sistema Negativo')
          : Math.abs(diff) <= 10
            ? 'Gaveta OK'
            : diff > 0
              ? 'Sobra em Gaveta'
              : 'Falta em Gaveta';
      const hint = canConfirmZeroDrawer
        ? `Sangria ${formatExpressBrl(drawer.sangriaCents || 0)} lida da fita — informe contado ou clique "Só Sangria".`
        : sysVal < 0
          ? `Saldo Sistema negativo (${formatExpressBrl(sysVal)})${diag?.missingInitialFund ? ' com Suprimento/Fundo inicial R$ 0,00' : ''}. Confira saídas e suprimento inicial.`
          : `Dinheiro líquido esperado pós-sangria e saídas confrontado com a contagem física.`;
      rowValidations[key] = {
        status: canConfirmZeroDrawer ? 'uninformed' : (Math.abs(diff) <= 10 ? 'ok' : diff > 0 ? 'surplus' : 'shortage'),
        badgeLabel,
        hint,
        canConfirmSystem: false,
        canConfirmZeroDrawer
      };
    } else if (key === 'cartao') {
      const noAcq = Boolean(row.systemCents > 0 && row.realCents === 0 && !hasAcquirerFiles);
      const cardHintParts = [];
      if (hasRedeFile || expectsRede) cardHintParts.push(`Rede ${formatExpressBrl(cardBreakdown.redeCardCents || 0)}`);
      if (hasC6PayFile || expectsC6Pay) cardHintParts.push(`C6 Pay ${formatExpressBrl(cardBreakdown.c6PayCardCents || 0)}`);
      const cardLoadedHint =
        cardHintParts.length > 0
          ? cardHintParts.join(' + ')
          : `Cartões apurados: ${formatExpressBrl(row.realCents || 0)}`;
      rowValidations[key] = {
        status: noAcq ? 'missing_source' : (Math.abs(diff) <= 10 ? 'ok' : diff > 0 ? 'surplus' : 'shortage'),
        badgeLabel: noAcq
          ? (onlyOfxLoaded ? 'Só OFX enviado' : 'Sem Maquininhas')
          : (oppositeDigitalSigns ? 'Compensado c/ PIX' : Math.abs(diff) <= 10 ? 'Batido c/ Maq.' : diff > 0 ? 'Sobra Cartão' : 'Falta Cartão'),
        hint: noAcq
          ? `Envie ${expectedAcquirersText} do dia para conciliar as vendas em cartão.`
          : cardLoadedHint,
        canConfirmSystem: false,
        canConfirmZeroDrawer: false
      };
    } else if (key === 'pendentes') {
      const canConfirmSystem = !row.isAuto && row.systemCents >= 0 && (!row.hasRealInput || Math.abs(diff) > 0);
      const baseHint = pendentesTxtCents != null
        ? `Fita TXT devedores soma ${formatExpressBrl(pendentesTxtCents)}${pendentesMatchTxt ? ' (100% igual ao PDV)' : ''}.`
        : 'Contas a receber / pendências informadas no fechamento do operador.';
      let badgeLabel = !row.hasRealInput
        ? 'Confirmar = Sistema'
        : (Math.abs(diff) <= 5 ? (pendentesMatchTxt && hasTxtForPendentes ? 'Conferido = TXT' : 'Igual ao Sistema') : diff > 0 ? 'Maior que PDV' : 'Menor que PDV');
      let hint = baseHint;
      if (row.hasRealInput && Math.abs(diff) <= 5 && pendingChecklist.totalCount > 0) {
        if (pendingChecklist.isFullyVerified) {
          badgeLabel = `✓ ${pendingChecklist.totalCount}/${pendingChecklist.totalCount} Conferidos OK`;
          hint = `${baseHint} • Todos os ${pendingChecklist.totalCount} itens conferidos com OK.`;
        } else if (pendingChecklist.verifiedCount > 0) {
          badgeLabel = `Conferindo ${pendingChecklist.verifiedCount}/${pendingChecklist.totalCount}`;
          hint = `${baseHint} • Conferidos ${pendingChecklist.verifiedCount}/${pendingChecklist.totalCount} (faltam ${pendingChecklist.remainingCount}: ${formatExpressBrl(pendingChecklist.remainingCents)}).`;
        }
      }
      rowValidations[key] = {
        status: !row.hasRealInput ? 'uninformed' : (Math.abs(diff) <= 5 ? 'ok' : diff > 0 ? 'surplus' : 'shortage'),
        badgeLabel,
        hint,
        canConfirmSystem,
        canConfirmZeroDrawer: false
      };
    } else if (key === 'pix') {
      const noPixSource = Boolean(row.systemCents > 0 && row.realCents === 0 && !hasDigitalPixEvidence);
      const pixHintParts = [];
      if (hasOfxFile || Number(pixBreakdown.ofxCents || 0) > 0) {
        pixHintParts.push(`OFX ${formatExpressBrl(pixBreakdown.ofxCents || 0)}`);
      }
      if (hasRedeFile || Number(pixBreakdown.redePixCents || 0) > 0) {
        pixHintParts.push(`Rede PIX ${formatExpressBrl(pixBreakdown.redePixCents || 0)}`);
      }
      if (Number(pixBreakdown.c6PayPostCutoffCents || 0) > 0) {
        pixHintParts.push(`C6 Pay PIX ${formatExpressBrl(pixBreakdown.c6PayPostCutoffCents || 0)}`);
      }
      rowValidations[key] = {
        status: noPixSource ? 'missing_source' : (Math.abs(diff) <= 10 ? 'ok' : diff > 0 ? 'surplus' : 'shortage'),
        badgeLabel: noPixSource
          ? (expectsOfx ? 'Sem Extrato OFX' : 'Sem Fonte PIX')
          : (oppositeDigitalSigns ? 'Compensado c/ Cartão' : Math.abs(diff) <= 10 ? 'PIX Batido' : diff > 0 ? 'Sobra PIX' : 'Falta PIX'),
        hint: noPixSource
          ? 'Envie o extrato OFX bancário ou relatório de PIX da maquininha para confirmar as entradas.'
          : (pixHintParts.join(' + ') || 'Sem movimentação PIX'),
        canConfirmSystem: false,
        canConfirmZeroDrawer: false
      };
    } else {
      rowValidations[key] = {
        status: Math.abs(diff) <= 10 ? 'ok' : diff > 0 ? 'surplus' : 'shortage',
        badgeLabel: Math.abs(diff) <= 10 ? 'Conferido' : diff > 0 ? 'Sobra' : 'Falta',
        hint: row.sourceNote || 'Forma apurada no fechamento.',
        canConfirmSystem: !row.isAuto && row.systemCents > 0 && (!row.hasRealInput || Math.abs(diff) > 0),
        canConfirmZeroDrawer: false
      };
    }
  }

  const paygoSettlementProof = evaluatePaygoSettlementProof({ result, parsedFiles, referenceDate });

  const openSystemAmounts = (Array.isArray(result?.missingInBank) ? result.missingInBank : [])
    .map((m) => Number(m?.amountCents || 0))
    .filter((n) => n > 0);
  const avgTicketCents = Number(financialMetrics?.averageTicketCents || 0);
  const companyTerms = result?.storeName ? [String(result.storeName)] : [];
  const rawExtras = Array.isArray(result?.extraInBank) ? result.extraInBank : [];

  const suspectItems = [];
  for (const ex of rawExtras) {
    if (!ex || String(ex.source || '').toLowerCase() !== 'ofx' || ex.category !== 'pix') continue;
    const evalRes = evaluateNonPdvTransferCandidate(ex, {
      openSystemAmounts,
      avgTicketCents,
      companyTerms
    });
    if (!evalRes.isLikelyTransfer) continue;
    suspectItems.push({
      id: ex.id,
      description: ex.description || 'Crédito OFX',
      amountCents: Number(ex.amountCents || 0),
      timeStr: ex.timeStr || '',
      dateStr: ex.dateStr || '',
      suggestedPattern: evalRes.suggestedPattern,
      reasons: evalRes.reasons
    });
  }
  suspectItems.sort((a, b) => b.amountCents - a.amountCents);
  const suspectTotalCents = suspectItems.reduce((s, x) => s + x.amountCents, 0);
  const suspectedNonPdvPix = {
    hasSuspects: suspectItems.length > 0,
    suspectCount: suspectItems.length,
    suspectTotalCents,
    remainingDigitalDiffAfterExcludeCents: digitalDiffCents - suspectTotalCents,
    items: suspectItems
  };

  if (suspectedNonPdvPix.hasSuspects && rowValidations.pix) {
    rowValidations.pix.hint = `Suspeita de ${suspectedNonPdvPix.suspectCount} entrada(s) Não-PDV no OFX (${formatExpressBrl(suspectTotalCents)}). Revise em Sobras.`;
  }

  const quickActions = [];
  if (rowValidations.pendentes?.canConfirmSystem && pendentesRow && !pendentesRow.hasRealInput) {
    quickActions.push({
      id: 'confirm_pendentes',
      label: `Confirmar Pendentes (${formatExpressBrl(pendentesRow.systemCents)})`,
      action: 'confirm_pendentes_system',
      tone: 'emerald'
    });
  }
  if (rowValidations.saldo_dinheiro?.canConfirmZeroDrawer) {
    quickActions.push({
      id: 'confirm_cash_zero',
      label: 'Confirmar Só Sangria (Gaveta R$ 0,00)',
      action: 'confirm_cash_zero_sangria',
      tone: 'sky'
    });
  }
  if ((Array.isArray(result?.suggestions) ? result.suggestions.length : 0) > 0) {
    quickActions.push({
      id: 'open_sugestoes',
      label: `Ver ${result.suggestions.length} Sugestão(ões)`,
      action: 'open_sugestoes',
      tone: 'indigo'
    });
  }
  if (missingAcquirers || missingOfx) {
    quickActions.push({
      id: 'open_checklist',
      label: 'Enviar Arquivos Faltantes',
      action: 'open_checklist',
      tone: 'amber'
    });
  }
  if (cashMatchedWithAgendaCount > 0) {
    quickActions.push({
      id: 'open_agenda',
      label: `${cashMatchedWithAgendaCount} Pagamento(s) Cross-Dia`,
      action: 'open_cross_day_agenda',
      tone: 'indigo'
    });
  }

  return {
    referenceDate,
    status,
    verdictLabel,
    verdictSummary,
    totals: {
      systemTotalCents,
      realTotalCents,
      diffTotalCents,
      cashDiffCents,
      cartaoDiffCents,
      pixDiffCents,
      digitalSystemCents,
      digitalRealCents,
      digitalDiffCents,
      pendentesDiffCents,
      otherDiffCents
    },
    channelCompensation: {
      hasCompensation,
      explanation: compensationExplanation,
      swappedToDigitalCents,
      cashMatchedWithAgendaCount
    },
    missingSources: {
      missingDrawerInput,
      missingAcquirers,
      missingOfx,
      onlyOfxLoaded,
      missingPendentesConfirm
    },
    confidenceChecks,
    rowValidations,
    paygoSettlementProof,
    suspectedNonPdvPix,
    quickActions
  };
}

/**
 * Reprocessa e reclassifica as linhas dos arquivos já carregados usando o motor e regras
 * vigentes da Fórmula 1 sem precisar reenviar nenhum relatório.
 */
export function reprocessParsedFilesForRecalculation(parsedFiles = [], rulesConfig = DEFAULT_FORMULA_CONFIG) {
  const cfg = { ...DEFAULT_FORMULA_CONFIG, ...(rulesConfig || {}) };
  if (!Array.isArray(parsedFiles)) return [];

  return parsedFiles.map((file) => {
    if (!file || typeof file !== 'object' || file.status !== 'ok') return file;
    const rows = Array.isArray(file.rows) ? file.rows : [];

    if (file.fileType === 'pdv_vendas') {
      const nextRows = rows.map((row) => {
        if (!row || typeof row !== 'object') return row;
        if (row.formaPagto === undefined && row.administradora === undefined) return { ...row };
        const norm = normalizePdvPayment(row.formaPagto || '', row.administradora || '', cfg);
        return {
          ...row,
          category: norm.category,
          subType: norm.subType,
          matchedRule: norm.matchedRule
        };
      });
      const totalsByCat = {
        dinheiro: 0,
        cartao: 0,
        pix: 0,
        ifood: 0,
        ticket: 0,
        pendente: 0,
        consumoInterno: 0,
        outros: 0
      };
      for (const r of nextRows) {
        const amt = Number(r?.amountCents || 0);
        if (r?.subType === 'consumo_interno') {
          totalsByCat.consumoInterno += amt;
        } else if (r?.category && totalsByCat[r.category] !== undefined) {
          totalsByCat[r.category] += amt;
        } else {
          totalsByCat.outros += amt;
        }
      }
      return {
        ...file,
        rows: nextRows,
        summary: {
          ...(file.summary || {}),
          totalsByCat
        }
      };
    }

    if (file.fileType === 'extrato_ofx') {
      const nextRows = rows.map((row) => {
        if (!row || typeof row !== 'object') return row;
        const hasRawClassifierInput = Boolean(row.memo || row.refnum);
        if (
          row.isCredit === false ||
          Number(row.amountCents || 0) <= 0 ||
          row.ofxClass === 'debito_saida' ||
          !hasRawClassifierInput
        ) {
          return { ...row };
        }
        const liveClass = classifyOfxCredit(row.memo || '', row.refnum || '', row.amountCents, cfg);
        return {
          ...row,
          ofxClass: liveClass,
          category: liveClass === 'pix_cliente' ? 'pix' : 'nao_pdv'
        };
      });
      return {
        ...file,
        rows: nextRows
      };
    }

    if (file.fileType === 'fechamento_resumo_txt') {
      const summary = file.summary ? { ...file.summary } : {};
      if (Array.isArray(summary.mesasTransferidas)) {
        summary.mesasTransferidas = summary.mesasTransferidas.map((entry) => parseMesasTransferidasEntry(entry));
      }
      return {
        ...file,
        rows: rows.map((r) => (r && typeof r === 'object' ? { ...r } : r)),
        summary
      };
    }

    return {
      ...file,
      rows: rows.map((r) => (r && typeof r === 'object' ? { ...r } : r)),
      summary: file.summary ? { ...file.summary } : {}
    };
  });
}

function normalizeOutflowSearchText(text) {
  return String(text || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function inferOutflowCategory(outflowItem = {}) {
  if (outflowItem?.outflowCategory) return String(outflowItem.outflowCategory);
  if (outflowItem?.isSangria) return 'sangria';
  if (outflowItem?.isManualAdjustment) return 'ajuste_manual';
  const kind = String(outflowItem?.kind || '').toLowerCase();
  if (kind === 'justificativa') return 'justificativa';
  if (kind === 'sangria_intermediaria' || kind === 'sangria_fechamento') return 'sangria';
  const upper = normalizeOutflowSearchText(outflowItem?.label || '');
  if (upper.includes('SANGRIA')) return 'sangria';
  if (upper.includes('VALE') || upper.includes('ADIANT')) return 'vale_funcionario';
  if (upper.includes('CONTA') || upper.includes('PAGAR') || upper.includes('FORNECEDOR') || upper.includes('BOLETO') || upper.includes('NF')) {
    return 'conta_pagar';
  }
  return 'outras_saidas';
}

export function collectHistoricalOutflowNotes(sessions = []) {
  const notesByKey = {};
  const list = Array.isArray(sessions) ? sessions : [];
  const sorted = [...list].sort((a, b) =>
    String(b?.reference_date || b?.referenceDate || '').localeCompare(String(a?.reference_date || a?.referenceDate || ''))
  );

  for (const s of sorted) {
    const manualNotes = s?.manual_inputs?.outflowNotesByKey || s?.manualInputs?.outflowNotesByKey;
    if (!manualNotes || typeof manualNotes !== 'object') continue;
    const referenceDate = String(s?.reference_date || s?.referenceDate || '');
    const operatorName = String(s?.operator_name || s?.operatorName || '');
    for (const [key, rawNote] of Object.entries(manualNotes)) {
      const note = String(rawNote || '').trim();
      if (!note) continue;
      const parts = String(key).split('|');
      const label = parts[0] || key;
      const amountCents = parts.length > 1 ? Number(parts[1] || 0) : 0;
      if (!notesByKey[key]) notesByKey[key] = [];
      const already = notesByKey[key].some((x) => x.note === note && x.referenceDate === referenceDate);
      if (!already) {
        notesByKey[key].push({
          key,
          note,
          referenceDate,
          operatorName,
          label,
          amountCents: Number.isFinite(amountCents) ? amountCents : 0
        });
      }
    }
  }
  return { notesByKey };
}

export function buildBlindCloseReportSummary(parsedFiles = [], result = {}) {
  const files = Array.isArray(parsedFiles) ? parsedFiles : [];
  const resumoFiles = files.filter((f) => f?.fileType === 'fechamento_resumo_txt');
  const primary = resumoFiles.find((f) => f?.status === 'ok' && f?.summary) || resumoFiles[0] || null;
  if (!primary || !primary.summary) {
    return {
      hasBlindClose: false,
      fileName: '',
      header: {
        storeName: '',
        operatorName: '',
        turnLabel: '',
        machineName: '',
        startTime: '',
        endTime: '',
        periodDate: String(result?.referenceDate || '')
      },
      cascade: {
        faturamentoBrutoCents: 0,
        descontosCents: 0,
        pendentesCents: 0,
        consumoInternoCents: 0,
        consumoInternoCustoCents: 0,
        faturamentoLiquidoCents: 0,
        suprimentoCaixaCents: 0,
        receitaCents: 0,
        pagamentoFornecedoresCents: 0,
        saldoFinalCents: 0
      },
      controleRows: [],
      controleTotalRow: null,
      discounts: [],
      transfers: [],
      reopenedTables: [],
      mesasEvents: [],
      internalConsumptionItems: []
    };
  }

  const s = primary.summary || {};
  const systemItems = Array.isArray(result?.systemItems) ? result.systemItems : [];
  const rawDiscounts = Array.isArray(s.caixaDescontos) ? s.caixaDescontos : [];
  const discounts = rawDiscounts.map((d, idx) => {
    const pedido = normalizeOrderNumber(d?.pedido || d?.orderNumber || '');
    const mod = String(d?.mod || '').trim();
    const hora = String(d?.hora || '').trim();
    const discountCents = Number(d?.discountCents || 0);
    const matchedOperations = findMatchingPdvOperationsForAudit({
      systemItems,
      orderNumber: pedido,
      moduleHint: mod,
      timeStr: hora
    });
    return {
      id: `disc_${idx}_${pedido || 'sem_ped'}`,
      pedido: pedido || String(d?.pedido || ''),
      mod,
      hora,
      discountCents,
      rawLine: String(d?.rawLine || ''),
      matchedOperation: matchedOperations[0] || null,
      matchedOperations
    };
  });

  const rawMesas = Array.isArray(s.mesasTransferidas) ? s.mesasTransferidas : [];
  const mesasEvents = rawMesas.map((entry, idx) => {
    const parsed = typeof entry === 'object' && entry !== null && entry.kind
      ? entry
      : parseMesasTransferidasEntry(entry);
    const matchedOperations = findMatchingPdvOperationsForAudit({
      systemItems,
      orderNumber: parsed.orderNumber,
      table: parsed.toTable || parsed.table,
      extraTables: parsed.fromTable ? [parsed.fromTable] : []
    });
    return {
      id: `mesa_ev_${idx}`,
      ...parsed,
      matchedOperation: matchedOperations[0] || null,
      matchedOperations
    };
  });

  const transfers = mesasEvents.filter((m) => m.kind === 'transfer');
  const reopenedTables = mesasEvents.filter((m) => m.kind !== 'transfer');

  const internalConsumptionItems = systemItems.filter((item) => {
    const sub = String(item?.metadata?.subType || '').toLowerCase();
    const cat = String(item?.category || '').toLowerCase();
    const desc = String(item?.description || '').toLowerCase();
    return sub === 'consumo_interno' || cat === 'consumo_interno' || desc.includes('consumo interno');
  });

  const controleRows = Array.isArray(s.controleRows)
    ? s.controleRows.map((row) => ({
        method: String(row?.method || '').toUpperCase(),
        sistemaCents: Number(row?.sistemaCents || 0),
        informadoCents: Number(row?.informadoCents || 0),
        diffCents: Number(row?.diffCents != null ? row.diffCents : Number(row?.informadoCents || 0) - Number(row?.sistemaCents || 0))
      }))
    : [];

  return {
    hasBlindClose: true,
    fileName: String(primary.fileName || ''),
    header: {
      storeName: String(s.storeName || ''),
      operatorName: String(s.operatorName || ''),
      turnLabel: String(s.turnLabel || ''),
      machineName: String(s.machineName || ''),
      startTime: String(s.startTime || ''),
      endTime: String(s.endTime || ''),
      periodDate: String(primary.periodStart || result?.referenceDate || '')
    },
    cascade: {
      faturamentoBrutoCents: Number(s.faturamentoBrutoCents ?? s.faturamentoCents ?? 0),
      descontosCents: Number(s.descontosCents || 0),
      pendentesCents: Number(s.pendentesCents || 0),
      consumoInternoCents: Number(s.consumoInternoCents || 0),
      consumoInternoCustoCents: Number(s.consumoInternoCustoCents || 0),
      faturamentoLiquidoCents: Number(s.faturamentoLiquidoCents || 0),
      suprimentoCaixaCents: Number(s.suprimentoCaixaCents ?? s.fundoCaixaCents ?? 0),
      receitaCents: Number(s.receitaCents || 0),
      pagamentoFornecedoresCents: Number(s.pagamentoFornecedoresCents || 0),
      saldoFinalCents: Number(s.saldoFinalCents || 0)
    },
    controleRows,
    controleTotalRow: s.controleTotalRow || null,
    discounts,
    transfers,
    reopenedTables,
    mesasEvents,
    internalConsumptionItems
  };
}

export function buildOutflowOriginReport(
  outflowItem = {},
  result = {},
  parsedFiles = [],
  outflowNotesByKey = {},
  historicalSessions = []
) {
  const label = String(outflowItem?.label || 'Saída sem título');
  const amountCents = Math.abs(Number(outflowItem?.amountCents || 0));
  const noteKey = `${label}|${amountCents}`;
  const savedNote = String(outflowNotesByKey?.[noteKey] || '').trim();
  const detailNote = String(outflowItem?.detailNote || '').trim();
  const outflowCategory = inferOutflowCategory(outflowItem);
  const files = Array.isArray(parsedFiles) ? parsedFiles : [];

  const reportOrigins = [];
  if (outflowItem?.source) {
    reportOrigins.push({
      reportName: String(outflowItem.source),
      fileType: outflowItem.isManualAdjustment ? 'manual' : 'parsed',
      detail: outflowItem.includedInRelConfPagamentos
        ? 'Registrado na fita e já somado em SAÍDAS/PAGAMENTOS do RelConferencia.'
        : 'Lançado como item isolado fora de SAÍDAS/PAGAMENTOS automáticas do RelConferencia.',
      amountCents
    });
  }

  const labelNorm = normalizeOutflowSearchText(label);
  const labelTokens = labelNorm.split(' ').filter((t) => t.length >= 3 && !['REF', 'EM', 'DE', 'DA', 'DO', 'NO', 'NA', 'COM', 'PARA', 'BAIXA', 'CONTAS', 'PAGAR'].includes(t));

  for (const f of files) {
    if (!f || f.status !== 'ok') continue;
    const s = f.summary || {};
    if (f.fileType === 'fechamento_txt') {
      const candidates = [
        ...(Array.isArray(s.saidasRows) ? s.saidasRows : []),
        ...(Array.isArray(s.sangriasRows) ? s.sangriasRows : [])
      ];
      for (const row of candidates) {
        const rowAmt = Math.abs(Number(row?.amountCents || 0));
        const rowNorm = normalizeOutflowSearchText(row?.label || '');
        if (Math.abs(rowAmt - amountCents) <= 5 && (rowNorm === labelNorm || labelNorm.includes(rowNorm) || rowNorm.includes(labelNorm))) {
          reportOrigins.push({
            reportName: f.fileName || 'Mov. de Caixa TXT',
            fileType: f.fileType,
            detail: row?.detailNote
              ? `${row.label} (${row.detailNote})`
              : `${row.label} — constante no bloco de saídas do TXT`,
            amountCents: rowAmt
          });
        }
      }
    } else if (f.fileType === 'rel_conferencia') {
      if (outflowItem?.includedInRelConfPagamentos && Number(s.saidasPagamentosCents || 0) > 0) {
        reportOrigins.push({
          reportName: f.fileName || 'RelConferencia',
          fileType: f.fileType,
          detail: `Incluso no subtotal Saídas / Pagamentos (${formatExpressBrl(s.saidasPagamentosCents)})`,
          amountCents: Number(s.saidasPagamentosCents)
        });
      } else if (outflowItem?.isSangria && Number(s.sangriaCents || 0) > 0) {
        reportOrigins.push({
          reportName: f.fileName || 'RelConferencia',
          fileType: f.fileType,
          detail: `Compõe Sangrias / Retiradas do RelConferencia (${formatExpressBrl(s.sangriaCents)})`,
          amountCents: Number(s.sangriaCents)
        });
      }
    } else if (f.fileType === 'fechamento_resumo_txt') {
      const fornCents = Number(s.pagamentoFornecedoresCents || 0);
      if (outflowCategory === 'conta_pagar' && fornCents > 0) {
        reportOrigins.push({
          reportName: f.fileName || 'Fita Caixa Cego',
          fileType: f.fileType,
          detail: `Total "5. PAGAMENTO A FORNECEDORES" do turno: ${formatExpressBrl(fornCents)}`,
          amountCents: fornCents
        });
      } else if (outflowCategory === 'sangria' && Array.isArray(s.controleRows)) {
        const sangRow = s.controleRows.find((r) => String(r?.method || '').toUpperCase().includes('SANGRIA'));
        if (sangRow) {
          reportOrigins.push({
            reportName: f.fileName || 'Fita Caixa Cego',
            fileType: f.fileType,
            detail: `CONTROLE SANGRIA — Sistema ${formatExpressBrl(sangRow.sistemaCents)} × Informado ${formatExpressBrl(sangRow.informadoCents)}`,
            amountCents: Number(sangRow.informadoCents || sangRow.sistemaCents || 0)
          });
        }
      }
    }
  }

  const debitAuditItems = Array.isArray(result?.debitAuditItems) ? result.debitAuditItems : [];
  const ofxMatchingDebits = [];
  const ofxNearDebits = [];
  for (const deb of debitAuditItems) {
    const debAbs = Math.abs(Number(deb?.amountCents || 0));
    if (debAbs <= 0) continue;
    const diff = Math.abs(debAbs - amountCents);
    if (diff <= 200) {
      ofxMatchingDebits.push({
        ...deb,
        absAmountCents: debAbs,
        diffCents: diff,
        matchStrength: diff <= 5 ? 'exact' : 'close'
      });
    } else if (diff <= Math.max(2000, Math.round(amountCents * 0.25))) {
      ofxNearDebits.push({
        ...deb,
        absAmountCents: debAbs,
        diffCents: diff
      });
    }
  }
  ofxMatchingDebits.sort((a, b) => a.diffCents - b.diffCents);
  ofxNearDebits.sort((a, b) => a.diffCents - b.diffCents);

  const debtors = Array.isArray(result?.financialMetrics?.pendingDebtors)
    ? result.financialMetrics.pendingDebtors
    : [];
  const employeeMatches = [];
  if (outflowCategory === 'vale_funcionario' || labelTokens.length > 0) {
    for (const d of debtors) {
      const dNorm = normalizeOutflowSearchText(d?.debtor || '');
      if (labelTokens.some((t) => dNorm.includes(t))) {
        employeeMatches.push({
          debtor: String(d?.debtor || ''),
          amountCents: Number(d?.amountCents || 0),
          matchReason: 'Mesmo colaborador/nome encontrado em Devedores Pendentes do dia'
        });
      }
    }
  }

  const { notesByKey } = collectHistoricalOutflowNotes(historicalSessions);
  const historicalNoteSuggestions = [...(notesByKey[noteKey] || [])];
  if (historicalNoteSuggestions.length === 0 && labelTokens.length > 0) {
    for (const [k, list] of Object.entries(notesByKey)) {
      const kNorm = normalizeOutflowSearchText(k);
      if (labelTokens.some((t) => kNorm.includes(t))) {
        for (const item of list) {
          if (historicalNoteSuggestions.length >= 5) break;
          historicalNoteSuggestions.push(item);
        }
      }
    }
  }

  let guidance = '';
  if (outflowCategory === 'conta_pagar') {
    guidance =
      'No PDV, "Baixa em Contas a Pagar Ref." representa um pagamento quitado com dinheiro vivo da gaveta durante o turno (ex: fornecedor, hortifruti, motoboy ou boleto). O PDV não grava o nome do fornecedor nesta linha da fita — registre abaixo na nota para histórico gerencial e compare com os débitos do OFX ao lado.';
  } else if (outflowCategory === 'vale_funcionario') {
    guidance =
      'Adiantamento/vale retirado da gaveta para colaborador em espécie. Verifique se foi lançado como "Vale" no PDV ou se houve débito/acerto em pendências.';
  } else if (outflowCategory === 'sangria') {
    guidance =
      'Sangria ou retirada de fechamento (CX. RET) conferida na fita. O valor líquido retirado sai da gaveta para o envelope/cofre e entra como Valor Contado/Sangria.';
  } else {
    guidance =
      'Saída/movimentação registrada na gaveta de dinheiro. Adicione uma observação operacional para documentar a origem deste lançamento nos próximos fechamentos.';
  }

  return {
    label,
    amountCents,
    outflowCategory,
    detailNote,
    savedNote,
    noteKey,
    reportOrigins,
    ofxMatchingDebits: ofxMatchingDebits.slice(0, 6),
    ofxNearDebits: ofxNearDebits.slice(0, 6),
    employeeMatches,
    historicalNoteSuggestions: historicalNoteSuggestions.slice(0, 5),
    guidance
  };
}

export function normalizeDrawerDiagnosisReason(reason) {
  if (typeof reason === 'string') {
    return {
      code: '',
      title: reason.trim(),
      detail: ''
    };
  }
  if (reason && typeof reason === 'object') {
    return {
      code: String(reason.code ?? '').trim(),
      title: String(reason.title ?? reason.label ?? reason.message ?? '').trim(),
      detail: String(reason.detail ?? reason.description ?? '').trim()
    };
  }
  return { code: '', title: '', detail: '' };
}

export function formatDrawerDiagnosisReason(reason, fallback = '') {
  const { title, detail } = normalizeDrawerDiagnosisReason(reason);
  if (title && detail) return `${title} — ${detail}`;
  if (title) return title;
  if (detail) return detail;
  return String(fallback || '');
}

export function getPrimaryDrawerDiagnosisText(reasons, fallback = '') {
  if (Array.isArray(reasons)) {
    for (const r of reasons) {
      const text = formatDrawerDiagnosisReason(r, '');
      if (text) return text;
    }
  }
  return String(fallback || '');
}


