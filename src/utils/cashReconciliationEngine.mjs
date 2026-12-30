import {
  OPERATIONAL_DAY_CUTOFF_SEC,
  UTC_NIGHT_CUTOFF_SEC,
  classifyOfxCredit,
  DEFAULT_FORMULA_CONFIG,
  formatSecondsToTimeStr,
  isC6PayUtcNightShiftRow,
  normalizeAsciiUpper,
  normalizePdvPayment,
  normalizeRede12hRows,
  resolveOperationalRolloverCutoffSec
} from './cashFormulaRules.mjs';
import { addDaysIso } from './cashFileParsers.mjs';
import { assessCashReportCompleteness } from './cashReportCompleteness.mjs';
import {
  formatPosTerminalDisplay,
  normalizePosTerminalCode,
  resolvePosNicknameFromMap
} from './cashPosTerminalHelper.mjs';
import {
  buildOutflowItemKey,
  findOutflowResolution,
  normalizeOutflowKeyLabel
} from './cashOutflowResolutionHelper.mjs';
import {
  annotateMissingItemsWithOperationalHints,
  buildAuditInsights,
  linkPendingDebtorsToSystemItems,
  linkSoldItemsToPdvOperations,
  normalizeOrderModule
} from './cashOperationItemsHelper.mjs';

const CLOSING_SANGRIA_LABEL_RE = /\b(CX\.?\s*RET|RETIRADA|FECHAMENTO)\b/i;

/**
 * Escolhe a base oficial do Sistema PDV no Espelho para categorias digitais (Cartão / PIX).
 * Se a planilha analítica (`vendas_do_dia`) possui lançamentos reais que superam o consolidado
 * resumido (`planilha_conferencia`), prevalece o analítico para impedir falsos positivos de sobra (+R$).
 */
export function resolveMirrorDigitalSystemBase({ relSysCents, pdvTotalCents, hasPdvAnalytics = false }) {
  const hasRel = relSysCents !== undefined && relSysCents !== null;
  const relVal = hasRel ? Number(relSysCents) : 0;
  const pdvVal = Number(pdvTotalCents || 0);
  if (!hasPdvAnalytics) return relVal;
  if (!hasRel) return pdvVal;
  return pdvVal > relVal ? pdvVal : relVal;
}

/**
 * Classifica as saídas da fita de fechamento (.txt) evitando que sangrias intermediárias
 * (já descontadas em `Saídas Pagamentos` do RelConferencia) sejam subtraídas em duplicidade
 * junto com a `SANGRIA CX. RET` do fechamento do turno.
 */
export function classifyTxtDrawerOutflows({
  txtSum = {},
  relCash = {},
  summaryTxtFile = null,
  outflowResolutionsByKey = {}
} = {}) {
  const rawList = Array.isArray(txtSum?.saidasDetalhadas) ? txtSum.saidasDetalhadas : [];
  const controleRows = Array.isArray(summaryTxtFile?.summary?.controleRows)
    ? summaryTxtFile.summary.controleRows
    : [];

  const caixaCegoDinheiro =
    controleRows.find((r) => /\bDINHEIRO\b/i.test(String(r?.method || ''))) || null;
  const caixaCegoSangria =
    controleRows.find((r) => /\bSANGRIA\b/i.test(String(r?.method || ''))) || null;

  const nonSangriaVales = rawList.filter((it) => it && !it.isSangria);
  const sangriaEntries = rawList.filter((it) => it && it.isSangria);

  const valesSum =
    nonSangriaVales.length > 0
      ? nonSangriaVales.reduce((s, it) => s + Number(it.amountCents || 0), 0)
      : Number(txtSum?.saidasPagamentosCents || summaryTxtFile?.summary?.pagamentoFornecedoresCents || 0);

  const explicitClosingSangrias = sangriaEntries.filter((it) =>
    CLOSING_SANGRIA_LABEL_RE.test(String(it.label || ''))
  );
  const nonClosingSangrias = sangriaEntries.filter(
    (it) => !CLOSING_SANGRIA_LABEL_RE.test(String(it.label || ''))
  );
  const nonClosingSum = nonClosingSangrias.reduce((s, it) => s + Number(it.amountCents || 0), 0);

  const relSaidasPagamentosCents =
    relCash?.saidasPagamentosCents !== undefined && relCash?.saidasPagamentosCents !== null
      ? Number(relCash.saidasPagamentosCents)
      : null;

  const relIncludesNonClosing =
    relSaidasPagamentosCents !== null &&
    nonClosingSum > 0 &&
    relSaidasPagamentosCents >= valesSum + nonClosingSum;

  const hasIntermediateSangria =
    nonClosingSum > 0 &&
    (explicitClosingSangrias.length > 0 ||
      Boolean(caixaCegoSangria && Number(caixaCegoSangria.sistemaCents || 0) > 0) ||
      relIncludesNonClosing);

  const classifiedItems = [];
  for (const it of rawList) {
    if (!it) continue;
    if (!it.isSangria) {
      classifiedItems.push({
        ...it,
        kind: 'pagamento_vale',
        source: 'Fechamento TXT',
        includedInRelConfPagamentos: relSaidasPagamentosCents !== null
      });
    } else if (hasIntermediateSangria && !CLOSING_SANGRIA_LABEL_RE.test(String(it.label || ''))) {
      classifiedItems.push({
        ...it,
        kind: 'sangria_intermediaria',
        source: 'Fechamento TXT',
        includedInRelConfPagamentos: relIncludesNonClosing
      });
    } else {
      classifiedItems.push({
        ...it,
        kind: 'sangria_fechamento',
        source: 'Fechamento TXT',
        includedInRelConfPagamentos: false
      });
    }
  }

  // Fallback para Fita Caixa Cego do mesmo dia quando final.txt não foi importado ou foi isolado por outra data
  if (rawList.length === 0 && Number(txtSum?.sangriaCents || 0) === 0) {
    const cegoSangriaInterm = Number(caixaCegoSangria?.informadoCents ?? caixaCegoSangria?.sistemaCents ?? 0);
    if (cegoSangriaInterm > 0) {
      classifiedItems.push({
        label: 'SANGRIA (Caixa Cego)',
        amountCents: cegoSangriaInterm,
        isSangria: true,
        kind: 'sangria_intermediaria',
        source: 'Caixa Cego TXT',
        includedInRelConfPagamentos:
          relSaidasPagamentosCents !== null && relSaidasPagamentosCents >= valesSum + cegoSangriaInterm
      });
    }
    const cegoDinheiroInformado = Number(caixaCegoDinheiro?.informadoCents ?? 0);
    if (cegoDinheiroInformado > 0) {
      classifiedItems.push({
        label: 'SANGRIA CX. RET (Informado no Caixa Cego)',
        amountCents: cegoDinheiroInformado,
        isSangria: true,
        kind: 'sangria_fechamento',
        source: 'Caixa Cego TXT',
        includedInRelConfPagamentos: false
      });
    }
  }

  const occCounter = new Map();
  const annotatedItems = classifiedItems.map((it) => {
    const rawAmt = Math.abs(Math.round(Number(it.amountCents || 0)));
    const occSig = `${normalizeOutflowKeyLabel(it.label)}|${rawAmt}`;
    const occ = occCounter.get(occSig) || 0;
    occCounter.set(occSig, occ + 1);
    const outflowKey = buildOutflowItemKey(it.label, rawAmt, occ);
    const baseItem = {
      ...it,
      amountCents: rawAmt,
      occurrenceIndex: occ,
      outflowKey
    };
    if (baseItem.kind === 'sangria_fechamento') {
      return {
        ...baseItem,
        effectiveAmountCents: rawAmt,
        reversedCents: 0,
        resolution: null
      };
    }
    const rawRes = findOutflowResolution(outflowResolutionsByKey, baseItem);
    const reversedCents = rawRes
      ? Math.min(rawAmt, Math.max(0, Math.round(Number(rawRes.reversedCents ?? rawAmt))))
      : 0;
    const effectiveAmountCents = Math.max(0, rawAmt - reversedCents);
    const resolution =
      rawRes && reversedCents > 0
        ? {
            ...rawRes,
            reversedCents,
            originalAmountCents: rawAmt
          }
        : null;
    return {
      ...baseItem,
      effectiveAmountCents,
      reversedCents,
      resolution
    };
  });

  const rawSangriaIntermediariaCents = annotatedItems
    .filter((x) => x.kind === 'sangria_intermediaria')
    .reduce((s, x) => s + Number(x.amountCents || 0), 0);

  const reversedSangriaIntermediariaCents = annotatedItems
    .filter((x) => x.kind === 'sangria_intermediaria')
    .reduce((s, x) => s + Number(x.reversedCents || 0), 0);

  const sangriaIntermediariaCents = Math.max(
    0,
    rawSangriaIntermediariaCents - reversedSangriaIntermediariaCents
  );

  const sangriaFechamentoCents =
    annotatedItems.length > 0
      ? annotatedItems
          .filter((x) => x.kind === 'sangria_fechamento')
          .reduce((s, x) => s + Number(x.amountCents || 0), 0)
      : Number(txtSum?.sangriaCents || 0);

  const sangriaTotalTxtCents =
    annotatedItems.length > 0
      ? rawSangriaIntermediariaCents + sangriaFechamentoCents
      : Number(txtSum?.sangriaCents || 0);

  const relConfIncludesIntermediateSangria =
    relSaidasPagamentosCents !== null &&
    rawSangriaIntermediariaCents > 0 &&
    relSaidasPagamentosCents - valesSum >= rawSangriaIntermediariaCents;

  const rawSaidasPagamentosCents =
    relSaidasPagamentosCents !== null
      ? relConfIncludesIntermediateSangria
        ? relSaidasPagamentosCents - rawSangriaIntermediariaCents
        : relSaidasPagamentosCents
      : valesSum;

  const reversedValesCents = annotatedItems
    .filter((x) => x.kind === 'pagamento_vale')
    .reduce((s, x) => s + Number(x.reversedCents || 0), 0);

  const saidasPagamentosCents = Math.max(0, rawSaidasPagamentosCents - reversedValesCents);
  const reversedOutflowsCents = reversedValesCents + reversedSangriaIntermediariaCents;

  return {
    rawSaidasPagamentosCents,
    saidasPagamentosCents,
    relConfSaidasPagamentosCents: relSaidasPagamentosCents,
    relConfIncludesIntermediateSangria,
    rawSangriaIntermediariaCents,
    sangriaIntermediariaCents,
    reversedSangriaIntermediariaCents,
    reversedOutflowsCents,
    sangriaFechamentoCents,
    sangriaTotalTxtCents,
    items: annotatedItems,
    caixaCegoDinheiro,
    caixaCegoSangria
  };
}

function normalizeFileNameForDup(name) {
  return String(name || '')
    .trim()
    .toLowerCase()
    .replace(/\s*\(\d+\)(?=\.[^.]+$)/, '')
    .replace(/\s+/g, ' ');
}

function buildRealFileContentFingerprint(f) {
  const rows = Array.isArray(f?.rows) ? f.rows : [];
  const sum = f?.summary || {};
  const redeScope =
    f?.fileType === 'adquirente_rede'
      ? `|${Array.isArray(sum.terminalCodes) ? sum.terminalCodes.join(',') : ''}|${Array.isArray(sum.cnpjs) ? sum.cnpjs.join(',') : ''}`
      : '';
  const bankScope = `${sum.bankKey || ''}|${sum.acctLast4 || ''}|${sum.bankCode || ''}${redeScope}`;
  if (rows.length === 0) {
    return `empty|${f?.fileType || ''}|${bankScope}|${f?.periodStart || ''}|${f?.periodEnd || ''}|${normalizeFileNameForDup(f?.fileName)}`;
  }
  const totalCents = rows.reduce((acc, r) => acc + Math.round(Number(r?.amountCents || 0)), 0);
  const rowsSig = rows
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
  return `${f?.fileType || ''}|${bankScope}|${f?.periodStart || ''}|${f?.periodEnd || ''}|${rows.length}|${totalCents}|${shortHash(rowsSig)}`;
}

function buildNormalizedInputs(parsedFiles) {
  let pdvFile = null;
  let relConfFile = null;
  let txtFile = null;
  let summaryTxtFile = null;
  let soldItemsFile = null;
  let cancelledFile = null;
  let discountsFile = null;
  const ofxFiles = [];
  const redeFiles = [];
  const c6PayFiles = [];
  const duplicateFiles = [];
  const seenRealByFingerprint = new Map();

  const registerRealFile = (targetArr, f) => {
    const fp = buildRealFileContentFingerprint(f);
    const existing = seenRealByFingerprint.get(fp);
    if (existing) {
      const rows = Array.isArray(f?.rows) ? f.rows : [];
      const amountCents = rows.reduce((acc, r) => {
        const amt = Math.round(Number(r?.amountCents || 0));
        return amt > 0 ? acc + amt : acc;
      }, 0);
      duplicateFiles.push({
        fileName: f.fileName || f.fileType,
        fileType: f.fileType,
        duplicateOfFileName: existing.fileName || existing.fileType,
        rowsCount: rows.length,
        amountCents,
        reason: `Cópia idêntica de "${existing.fileName || existing.fileType}" (${rows.length} registro(s)) — ignorado`
      });
      return;
    }
    seenRealByFingerprint.set(fp, f);
    targetArr.push(f);
  };

  for (const f of parsedFiles || []) {
    if (!f || f.status !== 'ok') continue;
    if (f.fileType === 'pdv_vendas') pdvFile = f;
    else if (f.fileType === 'rel_conferencia') relConfFile = f;
    else if (f.fileType === 'fechamento_txt') txtFile = f;
    else if (f.fileType === 'fechamento_resumo_txt') summaryTxtFile = f;
    else if (f.fileType === 'pdv_itens_vendidos') soldItemsFile = f;
    else if (f.fileType === 'pdv_cancelamentos') cancelledFile = f;
    else if (f.fileType === 'pdv_descontos') discountsFile = f;
    else if (f.fileType === 'extrato_ofx' || f.fileType === 'extrato_generico') registerRealFile(ofxFiles, f);
    else if (f.fileType === 'adquirente_rede') registerRealFile(redeFiles, f);
    else if (f.fileType === 'adquirente_c6pay') registerRealFile(c6PayFiles, f);
  }

  return {
    pdvFile,
    relConfFile,
    txtFile,
    summaryTxtFile,
    soldItemsFile,
    cancelledFile,
    discountsFile,
    ofxFiles,
    redeFiles,
    c6PayFiles,
    duplicateFiles
  };
}

function shortHash(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

function createIdGenerator() {
  const counts = new Map();
  return (prefix, signatureParts) => {
    const sig = signatureParts.map(p => String(p ?? '')).join('|');
    const occ = (counts.get(sig) || 0) + 1;
    counts.set(sig, occ);
    return `${prefix}_${shortHash(sig)}_${occ}`;
  };
}

function getItemTimestampSec(item) {
  if (item?.dateStr && /^\d{4}-\d{2}-\d{2}$/.test(item.dateStr)) {
    const dayMs = Date.parse(`${item.dateStr}T00:00:00Z`);
    if (Number.isFinite(dayMs)) {
      return Math.floor(dayMs / 1000) + (item.secondsOfDay || 0);
    }
  }
  return null;
}

function getTimeDiffSec(a, b) {
  const ta = getItemTimestampSec(a);
  const tb = getItemTimestampSec(b);
  if (ta !== null && tb !== null) return Math.abs(ta - tb);
  return Math.abs((a.secondsOfDay || 0) - (b.secondsOfDay || 0));
}

export function isRedeAfternoon12hCandidate(redeItem, otherItem) {
  if (!redeItem || !otherItem) return false;
  if (redeItem.source !== 'rede' || otherItem.source === 'rede') return false;
  if (redeItem.rede12hNormalized || redeItem.metadata?.rede12hNormalized) return false;
  const redeSec = Number(redeItem.secondsOfDay || 0);
  const otherSec = Number(otherItem.secondsOfDay || 0);
  // Relatórios da Rede exportam 13:00..23:59 (01:00 PM..11:59 PM) como 01:00..11:59 sem AM/PM
  return redeSec >= 3600 && redeSec < 12 * 3600 && otherSec >= 12 * 3600;
}

function promoteRedeItemTo24h(redeItem) {
  if (!redeItem || redeItem.source !== 'rede') return;
  if (redeItem.rede12hNormalized || redeItem.metadata?.rede12hNormalized) return;
  const sec = Number(redeItem.secondsOfDay || 0);
  if (sec < 3600 || sec >= 12 * 3600) return;
  const rawTimeStr = redeItem.metadata?.rawTimeStr || redeItem.timeStr || '';
  const newSec = sec + 12 * 3600;
  redeItem.secondsOfDay = newSec;
  redeItem.timeStr = formatSecondsToTimeStr(newSec);
  redeItem.rede12hNormalized = true;
  redeItem.metadata = {
    ...(redeItem.metadata || {}),
    rawTimeStr,
    rawSecondsOfDay: sec,
    rede12hNormalized: true
  };
}

export function getEffectiveTimeDiffResult(itemA, itemB) {
  const baseDiff = getTimeDiffSec(itemA, itemB);
  if (isRedeAfternoon12hCandidate(itemA, itemB)) {
    const pmDiff = getTimeDiffSec(
      { ...itemA, secondsOfDay: Number(itemA.secondsOfDay || 0) + 12 * 3600 },
      itemB
    );
    if (pmDiff < baseDiff) {
      return { dt: pmDiff, usedRede12hShift: true };
    }
  } else if (isRedeAfternoon12hCandidate(itemB, itemA)) {
    const pmDiff = getTimeDiffSec(itemA, {
      ...itemB,
      secondsOfDay: Number(itemB.secondsOfDay || 0) + 12 * 3600
    });
    if (pmDiff < baseDiff) {
      return { dt: pmDiff, usedRede12hShift: true };
    }
  }
  return { dt: baseDiff, usedRede12hShift: false };
}

export function getEffectiveTimeDiffSec(itemA, itemB) {
  return getEffectiveTimeDiffResult(itemA, itemB).dt;
}

function getEffectiveSecondsOfDayForPair(item, counterpart) {
  const baseSec = Number(item?.secondsOfDay || 0);
  if (isRedeAfternoon12hCandidate(item, counterpart)) {
    return baseSec + 12 * 3600;
  }
  return baseSec;
}

function getTerminalAffinityPenalty(pdvItem, realItem) {
  const term = String(pdvItem.terminalName || '').toUpperCase();
  if (term.includes('REDE')) {
    return realItem.source === 'rede' ? 0 : 1;
  }
  if (term.includes('TOTEM') || term.includes('SERVIDOR') || term.includes('DESKTOP')) {
    return (realItem.source === 'c6pay' || realItem.source === 'ofx') ? 0 : 1;
  }
  return 0;
}

function findBestSubsetSums(targetCents, candidates, maxLen, tolCents, maxWindowSec, targetItem, options = {}) {
  const { maxAfterTargetSec = Infinity } = options || {};
  const pool = candidates
    .filter((c) => {
      if (!(c.amountCents > 0 && c.amountCents < targetCents && getEffectiveTimeDiffSec(c, targetItem) <= maxWindowSec)) {
        return false;
      }
      if (
        Number.isFinite(maxAfterTargetSec) &&
        c.dateStr &&
        targetItem?.dateStr &&
        c.dateStr === targetItem.dateStr &&
        Number(c.secondsOfDay || 0) > 0 &&
        Number(targetItem.secondsOfDay || 0) > 0
      ) {
        const effCandSec = getEffectiveSecondsOfDayForPair(c, targetItem);
        const effTargetSec = getEffectiveSecondsOfDayForPair(targetItem, c);
        if (effCandSec - effTargetSec > maxAfterTargetSec) {
          return false;
        }
      }
      return true;
    })
    .sort((a, b) => getEffectiveTimeDiffSec(a, targetItem) - getEffectiveTimeDiffSec(b, targetItem))
    .slice(0, 22);

  if (pool.length < 2) return null;
  let best = null;
  let bestSpan = Infinity;

  function dfs(startIdx, chosen, sum) {
    if (chosen.length >= 2) {
      if (Math.abs(sum - targetCents) <= tolCents) {
        const span = Math.max(...chosen.map(c => getEffectiveTimeDiffSec(c, targetItem)));
        if (span < bestSpan) {
          bestSpan = span;
          best = [...chosen];
        }
        return;
      }
    }
    if (chosen.length >= maxLen || sum > targetCents + tolCents) return;
    for (let i = startIdx; i < pool.length; i++) {
      chosen.push(pool[i]);
      dfs(i + 1, chosen, sum + pool[i].amountCents);
      chosen.pop();
    }
  }

  dfs(0, [], 0);
  return best;
}

function isIsoDateStr(val) {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(val || '').trim());
}

/**
 * Apenas canais liquidados no fechamento do turno (Pix, Cartão e Dinheiro) são elegíveis
 * a conciliação automática e sugestões no banco/maquininha; Nota Pendente (fiado) já está resolvida.
 */
export function isReconcilablePdvCategory(category) {
  return category === 'pix' || category === 'cartao' || category === 'dinheiro';
}

function formatIsoBr(isoDate) {
  const m = String(isoDate || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : String(isoDate || '');
}

function formatBrlDiagnostic(cents) {
  const abs = Math.abs(Math.round(Number(cents || 0)));
  const [intPart, decPart] = (abs / 100).toFixed(2).split('.');
  return `R$ ${intPart.replace(/\B(?=(\d{3})+(?!\d))/g, '.')},${decPart}`;
}

function formatSignedBrlDiagnostic(cents) {
  const n = Math.round(Number(cents || 0));
  return `${n < 0 ? '-' : ''}${formatBrlDiagnostic(n)}`;
}

function resolvePreviousSessionContext({ previousSessions = [], previousSessionContext = null, targetReferenceDate = '' }) {
  if (previousSessionContext && typeof previousSessionContext === 'object') {
    const sangria = Number(previousSessionContext.cashSangriaCents ?? previousSessionContext.cash_sangria_cents ?? 0);
    if (sangria > 0) {
      return {
        referenceDate: String(previousSessionContext.referenceDate || previousSessionContext.reference_date || ''),
        cashSangriaCents: sangria,
        operatorName: previousSessionContext.operatorName || previousSessionContext.operator_name || ''
      };
    }
  }
  const ref = String(targetReferenceDate || '').slice(0, 10);
  if (!ref || !Array.isArray(previousSessions) || previousSessions.length === 0) return null;
  const candidates = previousSessions
    .filter((s) => {
      if (!s) return false;
      const d = String(s.reference_date || s.referenceDate || '').slice(0, 10);
      const sangria = Number(s.cash_sangria_cents ?? s.cashSangriaCents ?? 0);
      return Boolean(d) && d < ref && sangria > 0;
    })
    .sort((a, b) =>
      String(b.reference_date || b.referenceDate || '').localeCompare(
        String(a.reference_date || a.referenceDate || '')
      )
    );
  if (candidates.length === 0) return null;
  const best = candidates[0];
  return {
    referenceDate: String(best.reference_date || best.referenceDate || '').slice(0, 10),
    cashSangriaCents: Number(best.cash_sangria_cents ?? best.cashSangriaCents ?? 0),
    operatorName: best.operator_name || best.operatorName || ''
  };
}

function buildProximityDigitalSuggestions({
  systemItems,
  realItems,
  usedSys,
  usedReal,
  ignoredIds,
  reservedSugSys,
  reservedSugReal,
  rejectedSuggestionIds,
  confirmedSuggestionIds,
  matchedPairs,
  suggestions,
  minDiffCents,
  maxDiffCents,
  minSimilarityPct = 0,
  maxWindowSec = 30 * 60,
  reasonType = 'small_diff',
  sugIdPrefix = 'sug_diff_'
}) {
  const candidates = [];
  for (const sys of systemItems) {
    if (usedSys.has(sys.id) || ignoredIds.has(sys.id) || reservedSugSys.has(sys.id)) continue;
    if (sys.category !== 'pix' && sys.category !== 'cartao') continue;

    for (const real of realItems) {
      if (usedReal.has(real.id) || ignoredIds.has(real.id) || reservedSugReal.has(real.id)) continue;
      const isPosPixVsCard =
        sys.category === 'cartao' &&
        real.category === 'pix' &&
        (real.source === 'rede' || real.source === 'c6pay');
      if (sys.category !== real.category && !isPosPixVsCard) continue;

      const rawDiff = real.amountCents - sys.amountCents;
      const absDiff = Math.abs(rawDiff);
      const dt = getEffectiveTimeDiffSec(sys, real);
      if (dt > maxWindowSec) continue;

      const dynamicMaxDiff =
        reasonType === 'high_similarity' && dt <= 900
          ? Math.max(maxDiffCents, Math.round(sys.amountCents * 0.12))
          : maxDiffCents;
      if (absDiff < minDiffCents || absDiff > dynamicMaxDiff) continue;

      const similarityPct = computeAmountSimilarityPct(sys.amountCents, real.amountCents);
      if (similarityPct < minSimilarityPct) continue;

      const isDelivery = isDeliveryOrderItem(sys);
      const deliveryBoost = reasonType === 'high_similarity' && isDelivery && rawDiff > 0 ? 0 : 10000;
      const crossCatPenalty = sys.category === real.category ? 0 : 25000;
      const score =
        reasonType === 'high_similarity'
          ? (100 - similarityPct) * 100000 + crossCatPenalty + deliveryBoost + dt
          : absDiff * 100000 + crossCatPenalty + dt;

      candidates.push({ sys, real, rawDiff, absDiff, similarityPct, isDelivery, dt, score });
    }
  }

  candidates.sort((a, b) => a.score - b.score);
  for (const cand of candidates) {
    if (usedSys.has(cand.sys.id) || usedReal.has(cand.real.id)) continue;
    if (reservedSugSys.has(cand.sys.id) || reservedSugReal.has(cand.real.id)) continue;

    const sugId = `${sugIdPrefix}${cand.sys.id}_${cand.real.id}`;
    if (rejectedSuggestionIds.has(sugId)) continue;

    reservedSugSys.add(cand.sys.id);
    reservedSugReal.add(cand.real.id);

    const delayMin = Math.max(1, Math.round(cand.dt / 60));
    const signedDiffStr = `${cand.rawDiff > 0 ? '+' : '-'}${formatBrlDiagnostic(cand.rawDiff)}`;
    const reasonText =
      reasonType === 'high_similarity'
        ? `${cand.isDelivery ? 'Delivery PDV' : 'PDV'} ${formatBrlDiagnostic(cand.sys.amountCents)} (${cand.sys.timeStr}) vs ${cand.real.source.toUpperCase()} ${formatBrlDiagnostic(cand.real.amountCents)} (${cand.real.timeStr}) • dif. ${signedDiffStr} (${cand.similarityPct}% semelhante em ${delayMin} min${cand.isDelivery && cand.rawDiff > 0 ? ' — possível taxa de entrega paga à parte' : ''})`
        : `PDV ${formatBrlDiagnostic(cand.sys.amountCents)} (${cand.sys.timeStr}) vs ${cand.real.source.toUpperCase()} ${formatBrlDiagnostic(cand.real.amountCents)} (${cand.real.timeStr}) • dif. ${signedDiffStr} em ${delayMin} min`;

    const suggestionObj = {
      id: sugId,
      reasonType,
      reasonText,
      amountCents: cand.sys.amountCents,
      diffCents: cand.rawDiff,
      ...(reasonType === 'high_similarity' ? { similarityPct: cand.similarityPct } : {}),
      ...(cand.isDelivery ? { isDelivery: true } : {}),
      systemIds: [cand.sys.id],
      realIds: [cand.real.id],
      systemItems: [cand.sys],
      realItems: [cand.real]
    };

    if (confirmedSuggestionIds.has(sugId)) {
      usedSys.add(cand.sys.id);
      usedReal.add(cand.real.id);
      matchedPairs.push({
        id: `match_conf_${sugId}`,
        matchType: 'matched_manual',
        reasonType,
        reasonText: suggestionObj.reasonText,
        systemItems: [cand.sys],
        realItems: [cand.real],
        amountCents: cand.sys.amountCents,
        diffCents: cand.rawDiff
      });
    } else {
      suggestions.push(suggestionObj);
    }
  }
}

function buildSmallDiffSuggestions(params) {
  return buildProximityDigitalSuggestions({
    ...params,
    minDiffCents: (params.tol ?? 1) + 1,
    maxDiffCents: params.maxDiffCents ?? 500,
    minSimilarityPct: 0,
    maxWindowSec: params.maxWindowSec ?? 30 * 60,
    reasonType: 'small_diff',
    sugIdPrefix: 'sug_diff_'
  });
}

function buildHighSimilarityDigitalSuggestions(params) {
  return buildProximityDigitalSuggestions({
    ...params,
    minDiffCents: 501,
    maxDiffCents: params.maxDiffCents ?? 2500,
    minSimilarityPct: params.minSimilarityPct ?? 80,
    maxWindowSec: Math.max(params.swapWindowSec ?? 2 * 3600, 2 * 3600),
    reasonType: 'high_similarity',
    sugIdPrefix: 'sug_hsim_'
  });
}

function isDeliveryOrderItem(item) {
  const mod = normalizeOrderModule(
    item?.metadata?.orderDetail?.module || '',
    item?.metadata?.orderDetail?.origin || '',
    item?.terminalName || ''
  );
  if (mod === 'DELIVERY') return true;
  return /\b(delivery|entrega|ifood|motoboy)\b/i.test(String(item?.description || ''));
}

function computeAmountSimilarityPct(amtA, amtB) {
  const a = Math.abs(Math.round(Number(amtA || 0)));
  const b = Math.abs(Math.round(Number(amtB || 0)));
  const maxAmt = Math.max(a, b, 1);
  return Math.max(0, Math.min(100, Math.round((1 - Math.abs(a - b) / maxAmt) * 100)));
}

/**
 * Sugere vínculos de alta semelhança quando uma venda foi lançada em DINHEIRO no PDV,
 * mas existe recebimento bancário/maquininha sobrando (extraInBank) com valor muito próximo.
 */
function buildCashSimilarityBankSuggestions({
  systemItems,
  realItems,
  usedSys,
  usedReal,
  ignoredIds,
  reservedSugSys,
  reservedSugReal,
  rejectedSuggestionIds,
  confirmedSuggestionIds,
  matchedPairs,
  suggestions,
  tol,
  swapWindowSec
}) {
  const candidates = [];
  for (const sys of systemItems) {
    if (usedSys.has(sys.id) || ignoredIds.has(sys.id) || reservedSugSys.has(sys.id)) continue;
    if (sys.category !== 'dinheiro' || Number(sys.amountCents || 0) < 500) continue;

    for (const real of realItems) {
      if (usedReal.has(real.id) || ignoredIds.has(real.id) || reservedSugReal.has(real.id)) continue;
      if (Number(real.amountCents || 0) < 500) continue;

      const rawDiff = real.amountCents - sys.amountCents;
      const absDiff = Math.abs(rawDiff);
      if (absDiff <= tol) continue;

      const maxAmt = Math.max(sys.amountCents, real.amountCents);
      const maxAllowedDiff = Math.max(1500, Math.round(maxAmt * 0.18));
      const similarityPct = computeAmountSimilarityPct(sys.amountCents, real.amountCents);
      if (absDiff > maxAllowedDiff || similarityPct < 82) continue;

      const sugId = `sug_cash_sim_${sys.id}_${real.id}`;
      if (rejectedSuggestionIds.has(sugId)) continue;

      const dt = getEffectiveTimeDiffSec(sys, real);
      const isDelivery = isDeliveryOrderItem(sys);
      const outOfWindowPenalty = dt <= Math.max(swapWindowSec, 2 * 3600) ? 0 : 1000000;
      const score = absDiff * 1000 + (isDelivery ? 0 : 5000) + outOfWindowPenalty + dt;
      candidates.push({ sys, real, rawDiff, absDiff, similarityPct, isDelivery, dt, sugId, score });
    }
  }

  candidates.sort((a, b) => a.score - b.score);
  for (const cand of candidates) {
    if (usedSys.has(cand.sys.id) || usedReal.has(cand.real.id)) continue;
    if (reservedSugSys.has(cand.sys.id) || reservedSugReal.has(cand.real.id)) continue;

    reservedSugSys.add(cand.sys.id);
    reservedSugReal.add(cand.real.id);

    const signedDiff = `${cand.rawDiff > 0 ? '+' : '-'}${formatBrlDiagnostic(cand.rawDiff)}`;
    const realCatLabel = cand.real.category === 'pix' ? 'PIX' : cand.real.category === 'cartao' ? 'CARTÃO' : String(cand.real.category || '').toUpperCase();
    const suggestionObj = {
      id: cand.sugId,
      reasonType: 'cash_similarity',
      reasonText: `Venda ${cand.isDelivery ? 'DELIVERY ' : ''}lançada em DINHEIRO (${formatBrlDiagnostic(cand.sys.amountCents)}) tem ${cand.similarityPct}% de semelhança com sobra ${realCatLabel} em ${cand.real.source.toUpperCase()} (${formatBrlDiagnostic(cand.real.amountCents)} • dif. ${signedDiff}).`,
      amountCents: cand.sys.amountCents,
      diffCents: cand.rawDiff,
      similarityPct: cand.similarityPct,
      suggestedTargetCategory: cand.real.category === 'pix' || cand.real.category === 'cartao' ? cand.real.category : undefined,
      isDelivery: cand.isDelivery,
      systemIds: [cand.sys.id],
      realIds: [cand.real.id],
      systemItems: [cand.sys],
      realItems: [cand.real]
    };

    if (confirmedSuggestionIds.has(cand.sugId)) {
      usedSys.add(cand.sys.id);
      usedReal.add(cand.real.id);
      matchedPairs.push({
        id: `match_conf_${cand.sugId}`,
        matchType: 'matched_manual',
        reasonType: 'cash_similarity',
        reasonText: suggestionObj.reasonText,
        systemItems: [cand.sys],
        realItems: [cand.real],
        amountCents: cand.sys.amountCents,
        diffCents: cand.rawDiff
      });
    } else {
      suggestions.push(suggestionObj);
    }
  }
}

function formatSecAsHHMM(sec) {
  const safe = Math.max(0, Math.round(Number(sec || 0)));
  const hh = Math.floor(safe / 3600) % 24;
  const mm = Math.floor((safe % 3600) / 60);
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

function formatIsoShortBr(isoDate) {
  const m = String(isoDate || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return m ? `${m[3]}/${m[2]}` : String(isoDate || '');
}

/**
 * Sugere conciliações para recebimentos bancários/adquirentes que caíram na madrugada do dia seguinte (D+1)
 * antes do horário de abertura do estabelecimento (janela impossível de nova venda em D+1),
 * evitando descartá-los silenciosamente como fora do período.
 */
function buildOvernightRolloverSuggestions({
  overnightPool = [],
  systemItems = [],
  realItems = [],
  usedSys,
  usedReal,
  ignoredIds,
  reservedSugSys,
  rejectedSuggestionIds,
  confirmedSuggestionIds,
  matchedPairs,
  suggestions,
  periodSpec,
  businessOpenHourSec = 8 * 3600,
  tol = 1,
  recordKeptFileStatItem,
  admitLinkedC6pForOfx,
  outOfPeriodItems
}) {
  if (!Array.isArray(overnightPool) || overnightPool.length === 0) return;

  const overnightPendingRealIds = new Set();
  const usedOvernightRealIds = new Set();

  if (businessOpenHourSec <= 0) {
    for (const cand of overnightPool) {
      if (cand.admitted) continue;
      recordOutOfPeriodItem(outOfPeriodItems, cand.fileStat, {
        ...cand.item,
        metadata: { ...(cand.item.metadata || {}), outOfPeriodReason: 'next_day_rollover_unmatched' }
      });
    }
    return;
  }

  const openTimeLabel = formatSecAsHHMM(businessOpenHourSec);
  const targetDayBr = formatIsoShortBr(periodSpec.targetEndDate);

  const getFreeSys = (catFilter = null) =>
    systemItems.filter(
      (s) =>
        !usedSys.has(s.id) &&
        !ignoredIds.has(s.id) &&
        !reservedSugSys.has(s.id) &&
        s.dateStr === periodSpec.targetEndDate &&
        (s.category === 'pix' || s.category === 'cartao') &&
        (!catFilter || s.category === catFilter)
    );

  const registerOvernightMatch = ({
    sugId,
    sysList,
    realCands,
    matchKindLabel,
    diffCents = 0,
    similarityPct
  }) => {
    if (rejectedSuggestionIds.has(sugId)) return false;
    const sumSysCents = sysList.reduce((acc, s) => acc + Number(s.amountCents || 0), 0);
    const sumRealCents = realCands.reduce((acc, c) => acc + Number(c.item.amountCents || 0), 0);
    const firstReal = realCands[0].item;
    const nextDayBr = formatIsoShortBr(firstReal.dateStr);
    const realTimes = realCands.map((c) => c.item.timeStr || formatSecAsHHMM(c.item.secondsOfDay)).join(' e ');
    const sysTimes = sysList.map((s) => s.timeStr || '-').join(' / ');
    const srcLabel = String(firstReal.source || 'banco').toUpperCase();
    const diffLabel =
      diffCents !== 0 ? ` • dif. ${diffCents > 0 ? '+' : '-'}${formatBrlDiagnostic(diffCents)}` : '';

    const reasonText =
      `Este lançamento entrou em ${srcLabel} no dia ${nextDayBr} às ${realTimes} (madrugada pré-abertura — loja abre às ${openTimeLabel}), sendo provável venda de ${targetDayBr} (${sysTimes}) contabilizada pelo banco na data seguinte (${matchKindLabel}${diffLabel}).`;

    sysList.forEach((s) => reservedSugSys.add(s.id));
    realCands.forEach((c) => usedOvernightRealIds.add(c.item.id));

    if (confirmedSuggestionIds.has(sugId)) {
      realCands.forEach((cand) => {
        if (!cand.admitted) {
          cand.admitted = true;
          recordKeptFileStatItem(cand.fileStat, cand.item.amountCents, true);
          realItems.push(cand.item);
          if (admitLinkedC6pForOfx) admitLinkedC6pForOfx(cand);
        }
        usedReal.add(cand.item.id);
      });
      sysList.forEach((s) => usedSys.add(s.id));
      matchedPairs.push({
        id: `match_conf_${sugId}`,
        matchType: 'matched_manual',
        reasonType: 'next_day_bank_delay',
        reasonText,
        systemItems: sysList,
        realItems: realCands.map((c) => c.item),
        amountCents: sumSysCents,
        ...(diffCents !== 0 ? { diffCents } : {})
      });
    } else {
      realCands.forEach((c) => overnightPendingRealIds.add(c.item.id));
      suggestions.push({
        id: sugId,
        reasonType: 'next_day_bank_delay',
        reasonText,
        amountCents: sumRealCents,
        ...(diffCents !== 0 ? { diffCents } : {}),
        ...(similarityPct !== undefined ? { similarityPct } : {}),
        overnightMeta: {
          bankDateStr: firstReal.dateStr || '',
          bankTimeStr: realTimes,
          targetDateStr: periodSpec.targetEndDate || '',
          businessOpenTimeStr: openTimeLabel,
          matchKindLabel
        },
        systemIds: sysList.map((s) => s.id),
        realIds: realCands.map((c) => c.item.id),
        systemItems: sysList,
        realItems: realCands.map((c) => c.item)
      });
    }
    return true;
  };

  // 1) Exact 1:1 (mesma categoria primeiro, depois troca digital pix <-> cartao)
  const exact1to1 = [];
  for (const cand of overnightPool) {
    if (cand.admitted || usedOvernightRealIds.has(cand.item.id) || ignoredIds.has(cand.item.id)) continue;
    for (const sys of getFreeSys()) {
      const absDiff = Math.abs(sys.amountCents - cand.item.amountCents);
      if (absDiff > tol) continue;
      const catPenalty = sys.category === cand.item.category ? 0 : 100000;
      const dt = getTimeDiffSec(sys, cand.item);
      exact1to1.push({ sys, cand, absDiff, score: catPenalty + absDiff * 1000 + dt });
    }
  }
  exact1to1.sort((a, b) => a.score - b.score);
  for (const m of exact1to1) {
    if (reservedSugSys.has(m.sys.id) || usedOvernightRealIds.has(m.cand.item.id)) continue;
    const isSameCat = m.sys.category === m.cand.item.category;
    registerOvernightMatch({
      sugId: `sug_overnight_1to1_${m.sys.id}_${m.cand.item.id}`,
      sysList: [m.sys],
      realCands: [m.cand],
      matchKindLabel: isSameCat ? '1:1 exato' : '1:1 c/ troca de meio'
    });
  }

  // 2) Grouped N:1 (2..4 vendas PDV em D somando = 1 entrada na madrugada D+1, ex: 101,20 + 32,00 = 133,20)
  for (const cand of overnightPool) {
    if (cand.admitted || usedOvernightRealIds.has(cand.item.id) || ignoredIds.has(cand.item.id)) continue;
    const sameCatPool = getFreeSys(cand.item.category);
    const subset = findBestSubsetSums(cand.item.amountCents, sameCatPool, 4, tol, 24 * 3600, cand.item);
    if (!subset) continue;
    const sugId = `sug_overnight_group_${cand.item.id}_${subset.map((s) => s.id).join('_')}`;
    registerOvernightMatch({
      sugId,
      sysList: subset,
      realCands: [cand],
      matchKindLabel: `Soma ${subset.length} vendas PDV (${formatBrlDiagnostic(cand.item.amountCents)})`
    });
  }

  // 3) Split 1:N (1 venda PDV em D = soma de 2..4 entradas na madrugada D+1)
  for (const sys of getFreeSys()) {
    const freeRealCands = overnightPool.filter(
      (c) => !c.admitted && !usedOvernightRealIds.has(c.item.id) && !ignoredIds.has(c.item.id) && c.item.category === sys.category
    );
    const candById = new Map(freeRealCands.map((c) => [c.item.id, c]));
    const subsetItems = findBestSubsetSums(
      sys.amountCents,
      freeRealCands.map((c) => c.item),
      4,
      tol,
      24 * 3600,
      sys
    );
    if (!subsetItems) continue;
    const realCands = subsetItems.map((it) => candById.get(it.id)).filter(Boolean);
    if (realCands.length !== subsetItems.length) continue;
    const sugId = `sug_overnight_split_${sys.id}_${realCands.map((c) => c.item.id).join('_')}`;
    registerOvernightMatch({
      sugId,
      sysList: [sys],
      realCands,
      matchKindLabel: `${realCands.length} entradas fracionadas em D+1`
    });
  }

  // 4) Proximidade / Alta semelhança na madrugada D+1 (ex: Delivery ~R$ 113 c/ diferença de taxa ou centavos)
  const simPairs = [];
  for (const cand of overnightPool) {
    if (cand.admitted || usedOvernightRealIds.has(cand.item.id) || ignoredIds.has(cand.item.id)) continue;
    for (const sys of getFreeSys(cand.item.category)) {
      const rawDiff = cand.item.amountCents - sys.amountCents;
      const absDiff = Math.abs(rawDiff);
      const similarityPct = computeAmountSimilarityPct(sys.amountCents, cand.item.amountCents);
      if (absDiff > 2500 && similarityPct < 78) continue;
      const dt = getTimeDiffSec(sys, cand.item);
      simPairs.push({ sys, cand, rawDiff, absDiff, similarityPct, score: (100 - similarityPct) * 100000 + absDiff * 100 + dt });
    }
  }
  simPairs.sort((a, b) => a.score - b.score);
  for (const m of simPairs) {
    if (reservedSugSys.has(m.sys.id) || usedOvernightRealIds.has(m.cand.item.id)) continue;
    registerOvernightMatch({
      sugId: `sug_overnight_sim_${m.sys.id}_${m.cand.item.id}`,
      sysList: [m.sys],
      realCands: [m.cand],
      matchKindLabel: `${m.similarityPct}% semelhante`,
      diffCents: m.rawDiff,
      similarityPct: m.similarityPct
    });
  }

  // 5) Qualquer item de madrugada restante não sugerido nem admitido vai limpo para outOfPeriodItems
  for (const cand of overnightPool) {
    if (cand.admitted || overnightPendingRealIds.has(cand.item.id)) continue;
    recordOutOfPeriodItem(outOfPeriodItems, cand.fileStat, {
      ...cand.item,
      metadata: {
        ...(cand.item.metadata || {}),
        outOfPeriodReason: 'next_day_rollover_unmatched'
      }
    });
  }
}

/**
 * Analisa falta/sobra física na gaveta (Saldo em Dinheiro) contra pedidos do PDV:
 * - Se faltar dinheiro: detecta pedidos em Dinheiro (priorizando Delivery) compatíveis com a falta,
 *   sugerindo a troca rápida para Nota Pendente (`cash_to_pending`).
 * - Se sobrar dinheiro: detecta pedidos Pendentes ou em falta no banco compatíveis com a sobra (`surplus_to_cash`).
 */
function buildDrawerCashAnomalySuggestions({
  systemItems,
  missingInBank,
  usedSys,
  ignoredIds,
  reservedSugSys,
  rejectedSuggestionIds,
  suggestions,
  hasCashRealInformed,
  cashDrawerDiffCents,
  swappedToDigitalCents,
  tol
}) {
  if (!hasCashRealInformed) return;
  const minSignal = Math.max(tol, 100);

  if (cashDrawerDiffCents < -minSignal) {
    const targetShortage = Math.max(0, Math.abs(cashDrawerDiffCents) - Math.max(0, swappedToDigitalCents || 0));
    if (targetShortage <= minSignal) return;

    const pool = systemItems.filter(
      (s) => s.category === 'dinheiro' && !usedSys.has(s.id) && !ignoredIds.has(s.id) && !reservedSugSys.has(s.id) && Number(s.amountCents || 0) > 0
    );
    const maxAllowedDiff = Math.max(2500, Math.round(targetShortage * 0.3));
    const singleCandidates = [];

    for (const s of pool) {
      const absDiff = Math.abs(s.amountCents - targetShortage);
      const similarityPct = computeAmountSimilarityPct(s.amountCents, targetShortage);
      const isExact = absDiff <= Math.max(tol, 5);
      if (!isExact && (similarityPct < 75 || absDiff > maxAllowedDiff)) continue;

      const sugId = `sug_cash_to_pend_${s.id}`;
      if (rejectedSuggestionIds.has(sugId)) continue;

      const isDelivery = isDeliveryOrderItem(s);
      const closeDiffBonus = absDiff <= 500 ? 0 : 1;
      const score =
        (isExact ? 0 : 1000000) +
        (isDelivery ? 0 : 100000) +
        closeDiffBonus * 50000 +
        absDiff * 10 -
        Math.min(5000, Math.round(s.amountCents / 100));

      singleCandidates.push({ s, absDiff, similarityPct, isExact, isDelivery, sugId, score });
    }

    singleCandidates.sort((a, b) => a.score - b.score);
    let emitted = 0;
    let hasExactMatch = false;

    for (const cand of singleCandidates) {
      if (emitted >= 3) break;
      if (hasExactMatch && !cand.isExact && cand.absDiff > 500) break;
      if (cand.isExact) hasExactMatch = true;

      reservedSugSys.add(cand.s.id);
      const diffFromShortage = cand.s.amountCents - targetShortage;
      suggestions.push({
        id: cand.sugId,
        reasonType: 'cash_to_pending',
        reasonText: `Falta de -${formatBrlDiagnostic(targetShortage)} no Saldo em Dinheiro • Pedido ${cand.isDelivery ? 'DELIVERY ' : ''}"${cand.s.description}" (${formatBrlDiagnostic(cand.s.amountCents)}, ${cand.similarityPct}% semelhante) pode ter sido lançado em Dinheiro por engano em vez de Nota Pendente.`,
        amountCents: cand.s.amountCents,
        diffCents: diffFromShortage,
        similarityPct: cand.similarityPct,
        suggestedTargetCategory: 'pendente',
        drawerTargetCents: -targetShortage,
        isDelivery: cand.isDelivery,
        systemIds: [cand.s.id],
        realIds: [],
        systemItems: [cand.s],
        realItems: []
      });
      emitted += 1;
    }

    // Se nenhuma venda única bateu exato com a falta, verifica par de pedidos em Dinheiro cuja soma explica a falta
    if (!hasExactMatch && pool.length >= 2) {
      let bestPair = null;
      const ordered = [...pool].sort((a, b) => (isDeliveryOrderItem(b) ? 1 : 0) - (isDeliveryOrderItem(a) ? 1 : 0)).slice(0, 24);
      const pairTol = Math.max(tol, 300);

      for (let i = 0; i < ordered.length; i++) {
        for (let j = i + 1; j < ordered.length; j++) {
          const a = ordered[i];
          const b = ordered[j];
          if (reservedSugSys.has(a.id) && reservedSugSys.has(b.id)) continue;
          const sum = a.amountCents + b.amountCents;
          const absDiff = Math.abs(sum - targetShortage);
          if (absDiff > pairTol) continue;

          const deliveryCount = (isDeliveryOrderItem(a) ? 1 : 0) + (isDeliveryOrderItem(b) ? 1 : 0);
          const sugId = `sug_cash_to_pend_pair_${a.id}_${b.id}`;
          if (rejectedSuggestionIds.has(sugId)) continue;

          const score = absDiff * 100 - deliveryCount * 50000;
          if (!bestPair || score < bestPair.score) {
            bestPair = { a, b, sum, absDiff, deliveryCount, sugId, score };
          }
        }
      }

      if (bestPair) {
        const simPct = computeAmountSimilarityPct(bestPair.sum, targetShortage);
        suggestions.push({
          id: bestPair.sugId,
          reasonType: 'cash_to_pending',
          reasonText: `Soma de 2 pedidos em Dinheiro (${formatBrlDiagnostic(bestPair.a.amountCents)} + ${formatBrlDiagnostic(bestPair.b.amountCents)} = ${formatBrlDiagnostic(bestPair.sum)}, ${simPct}% semelhante) explica a falta de -${formatBrlDiagnostic(targetShortage)} na gaveta — verifique se eram Pendentes.`,
          amountCents: bestPair.sum,
          diffCents: bestPair.sum - targetShortage,
          similarityPct: simPct,
          suggestedTargetCategory: 'pendente',
          drawerTargetCents: -targetShortage,
          isDelivery: bestPair.deliveryCount > 0,
          systemIds: [bestPair.a.id, bestPair.b.id],
          realIds: [],
          systemItems: [bestPair.a, bestPair.b],
          realItems: []
        });
      }
    }
    return;
  }

  if (cashDrawerDiffCents > minSignal) {
    const targetSurplus = cashDrawerDiffCents;
    const missingSet = new Set((missingInBank || []).map((m) => m.id));
    const surplusPool = systemItems.filter(
      (s) =>
        !usedSys.has(s.id) &&
        !ignoredIds.has(s.id) &&
        !reservedSugSys.has(s.id) &&
        Number(s.amountCents || 0) > 0 &&
        (s.category === 'pendente' || ((s.category === 'pix' || s.category === 'cartao') && missingSet.has(s.id)))
    );

    const maxAllowedDiff = Math.max(1500, Math.round(targetSurplus * 0.2));
    const candList = [];
    for (const s of surplusPool) {
      const absDiff = Math.abs(s.amountCents - targetSurplus);
      const similarityPct = computeAmountSimilarityPct(s.amountCents, targetSurplus);
      const isExact = absDiff <= Math.max(tol, 5);
      if (!isExact && (similarityPct < 82 || absDiff > maxAllowedDiff)) continue;

      const sugId = `sug_surplus_to_cash_${s.id}`;
      if (rejectedSuggestionIds.has(sugId)) continue;

      const isDelivery = isDeliveryOrderItem(s);
      const score = (isExact ? 0 : 1000000) + (s.category === 'pendente' ? 0 : 50000) + (isDelivery ? 0 : 10000) + absDiff;
      candList.push({ s, absDiff, similarityPct, isExact, isDelivery, sugId, score });
    }

    candList.sort((a, b) => a.score - b.score);
    for (const cand of candList.slice(0, 2)) {
      reservedSugSys.add(cand.s.id);
      suggestions.push({
        id: cand.sugId,
        reasonType: 'surplus_to_cash',
        reasonText: `Sobra física de +${formatBrlDiagnostic(targetSurplus)} na gaveta • Pedido ${cand.s.category.toUpperCase()} "${cand.s.description}" (${formatBrlDiagnostic(cand.s.amountCents)}, ${cand.similarityPct}% semelhante) pode ter sido recebido em Dinheiro.`,
        amountCents: cand.s.amountCents,
        diffCents: cand.s.amountCents - targetSurplus,
        similarityPct: cand.similarityPct,
        suggestedTargetCategory: 'dinheiro',
        drawerTargetCents: targetSurplus,
        isDelivery: cand.isDelivery,
        systemIds: [cand.s.id],
        realIds: [],
        systemItems: [cand.s],
        realItems: []
      });
    }
  }
}

/**
 * Soma todas as vendas em Dinheiro do PDV já vinculadas a recebimentos digitais (Pix/Cartão),
 * abrangendo trocas 1:1, agrupamentos N:1, splits 1:N e vínculos manuais.
 */
function sumDinheiroMatchedToDigital(matchedPairs = []) {
  return (Array.isArray(matchedPairs) ? matchedPairs : [])
    .filter((m) => Array.isArray(m?.realItems) && m.realItems.some((r) => r.category === 'pix' || r.category === 'cartao'))
    .reduce(
      (acc, m) =>
        acc +
        (m.systemItems || [])
          .filter((s) => s.category === 'dinheiro')
          .reduce((sAcc, s) => sAcc + Number(s.amountCents || 0), 0),
      0
    );
}

/**
 * Calcula a base financeira da gaveta em Dinheiro (antes das compensações por troca digital)
 * para ser reutilizada de forma única no Passe 4 (coerência de sugestões) e no Passe 5 (Espelho).
 */
function computeBaseCashDrawerSummary({
  relConfFile,
  txtFile,
  summaryTxtFile,
  pdvFile,
  pdvTotals,
  manualInputs,
  reclassifiedDeltaByCat,
  previousSessionContext = null
}) {
  const relSys = relConfFile?.summary?.systemRows || {};
  const relCash = relConfFile?.summary?.cashBlock || {};
  const txtSum = txtFile?.summary || {};
  const cegoSum = summaryTxtFile?.summary || {};
  const outflowClassification = classifyTxtDrawerOutflows({
    txtSum,
    relCash,
    summaryTxtFile,
    outflowResolutionsByKey: manualInputs?.outflowResolutionsByKey || {}
  });

  const baseFundoManhaCents = relCash.fundoManhaCents ?? txtSum.fundoCaixaCents ?? 0;
  const baseFundoNoiteCents = relCash.fundoNoiteCents ?? 0;
  const baseOutrasEntradasCents = relCash.outrasEntradasCents ?? 0;
  const rawSaidasPagamentosCents =
    outflowClassification.rawSaidasPagamentosCents ?? outflowClassification.saidasPagamentosCents;
  const rawSangriaIntermediariaCents =
    outflowClassification.rawSangriaIntermediariaCents ?? outflowClassification.sangriaIntermediariaCents;
  const reversedSangriaIntermediariaCents = outflowClassification.reversedSangriaIntermediariaCents ?? 0;
  const reversedOutflowsCents = outflowClassification.reversedOutflowsCents ?? 0;

  const baseSaidasPagamentosCents = rawSaidasPagamentosCents;
  const baseSangriaIntermediariaCents = rawSangriaIntermediariaCents;
  const baseOutrasSaidasCents = relCash.outrasSaidasCents ?? 0;

  const {
    adjustments: manualCashAdjustments,
    manualOutflowsCents,
    manualInflowsCents,
    outflowDetails: manualOutflowDetails
  } = summarizeManualCashAdjustments(manualInputs);

  const fundoManhaCents = manualInputs.fundoManhaOverrideCents ?? baseFundoManhaCents;
  const vendaDinheiroCents = Math.max(
    0,
    (pdvFile ? pdvTotals.dinheiro : relCash.vendaDinheiroCents ?? 0) + reclassifiedDeltaByCat.dinheiro
  );
  const fundoNoiteCents = manualInputs.fundoNoiteOverrideCents ?? baseFundoNoiteCents;
  const outrasEntradasCents = (manualInputs.outrasEntradasOverrideCents ?? baseOutrasEntradasCents) + manualInflowsCents;
  const sangriaRelConfCents = (relCash.sangriaManhaCents || 0) + (relCash.sangriaNoiteCents || 0);
  const sangriaCents =
    manualInputs.sangriaOverrideCents ??
    (sangriaRelConfCents > 0 ? sangriaRelConfCents : outflowClassification.sangriaFechamentoCents);
  const saidasPagamentosCents = manualInputs.saidasPagamentosOverrideCents ?? outflowClassification.saidasPagamentosCents;
  const sangriaIntermediariaCents = outflowClassification.sangriaIntermediariaCents;
  const outrasSaidasCents = (manualInputs.outrasSaidasOverrideCents ?? baseOutrasSaidasCents) + manualOutflowsCents;

  const drawerManualDeltaCents =
    (fundoManhaCents - baseFundoManhaCents) +
    (fundoNoiteCents - baseFundoNoiteCents) +
    (outrasEntradasCents - baseOutrasEntradasCents) -
    (saidasPagamentosCents - baseSaidasPagamentosCents) +
    reversedSangriaIntermediariaCents -
    (outrasSaidasCents - baseOutrasSaidasCents);

  // Evita subtrair em duplicidade caso RelConferencia já tenha lançado a sangria intermediária em sangriaManha/Noite
  const intermediateAlreadyInRelConf =
    sangriaRelConfCents > 0 && sangriaRelConfCents === baseSangriaIntermediariaCents;
  const effectiveSangriaRelConfCents = intermediateAlreadyInRelConf
    ? Math.max(0, sangriaRelConfCents - reversedSangriaIntermediariaCents)
    : sangriaRelConfCents;
  const effectiveClosingSangriaCents =
    manualInputs.sangriaOverrideCents == null && intermediateAlreadyInRelConf
      ? Math.max(0, sangriaCents - reversedSangriaIntermediariaCents)
      : sangriaCents;
  const sangriaIntermediariaToSubtract = intermediateAlreadyInRelConf
    ? 0
    : sangriaIntermediariaCents;

  const expectedTotalCents =
    fundoManhaCents +
    vendaDinheiroCents +
    fundoNoiteCents +
    outrasEntradasCents -
    effectiveSangriaRelConfCents -
    sangriaIntermediariaToSubtract -
    saidasPagamentosCents -
    outrasSaidasCents;
  const expectedAfterSangriaCents =
    fundoManhaCents +
    vendaDinheiroCents +
    fundoNoiteCents +
    outrasEntradasCents -
    effectiveClosingSangriaCents -
    sangriaIntermediariaToSubtract -
    saidasPagamentosCents -
    outrasSaidasCents;

  const overrides = manualInputs.categoryRealOverrides || {};
  const cashDrawerZeroConfirmed = Boolean(manualInputs.cashDrawerZeroConfirmed);
  const countedCents = cashDrawerZeroConfirmed
    ? 0
    : manualInputs.cashCountedCents !== undefined && manualInputs.cashCountedCents !== null
      ? Number(manualInputs.cashCountedCents)
      : null;

  // Para o espelho RelConferencia, dinheiro real = dinheiro contado + sangria adicional feita fora da RelConferencia (sem somar trocas digitais em duplicidade)
  const cashRealMirrorCents =
    countedCents !== null
      ? countedCents + Math.max(0, sangriaCents - sangriaRelConfCents)
      : (relConfFile?.summary?.realRows?.saldo_dinheiro ?? null);

  // Preserva saldo negativo do Sistema no PDV (ex: -R$ 159,23 quando saídas superam vendas + fundo = R$ 0,00)
  const sysSaldoDinheiro =
    relSys.saldo_dinheiro !== undefined
      ? relSys.saldo_dinheiro + reclassifiedDeltaByCat.dinheiro + drawerManualDeltaCents
      : expectedTotalCents;

  const effectiveCashReal = overrides.saldo_dinheiro !== undefined ? overrides.saldo_dinheiro : cashRealMirrorCents;
  const hasCashRealInformed = countedCents !== null || overrides.saldo_dinheiro !== undefined;
  const hasCashRealForCoherence = effectiveCashReal !== null && effectiveCashReal !== undefined;
  const baseDrawerDiffCents =
    hasCashRealForCoherence ? effectiveCashReal - sysSaldoDinheiro : 0;

  const txtSaldoDinheiroCents = txtSum.saldoDinheiroCents ?? null;
  const txtFundoCaixaCents = Number(txtSum.fundoCaixaCents || 0);
  const suprimentoCegoCents = Number(cegoSum.suprimentoCaixaCents || 0);
  const cegoDinheiroSistemaCents =
    outflowClassification?.caixaCegoDinheiro?.sistemaCents ?? null;
  const cegoSaldoFinalCents =
    cegoSum.saldoFinalCents !== undefined ? Number(cegoSum.saldoFinalCents) : null;

  const isSystemNegative = sysSaldoDinheiro < 0;
  const isExpectedAfterSangriaNegative = expectedAfterSangriaCents < 0;
  const isTxtSaldoNegative = txtSaldoDinheiroCents !== null && txtSaldoDinheiroCents < 0;
  const hasCashActivity =
    vendaDinheiroCents > 0 ||
    saidasPagamentosCents > 0 ||
    sangriaIntermediariaCents > 0 ||
    sangriaCents > 0 ||
    (effectiveCashReal || 0) > 0;
  const missingInitialFund =
    hasCashActivity &&
    baseFundoManhaCents === 0 &&
    fundoManhaCents === 0 &&
    txtFundoCaixaCents === 0 &&
    suprimentoCegoCents === 0;

  let prevSessionDiag = null;
  if (previousSessionContext && previousSessionContext.cashSangriaCents > 0) {
    const simulatedSystemCents =
      fundoManhaCents === 0
        ? sysSaldoDinheiro + previousSessionContext.cashSangriaCents
        : sysSaldoDinheiro;
    const simulatedDiffCents = hasCashRealForCoherence
      ? Number(effectiveCashReal) - simulatedSystemCents
      : null;
    prevSessionDiag = {
      referenceDate: previousSessionContext.referenceDate,
      cashSangriaCents: previousSessionContext.cashSangriaCents,
      operatorName: previousSessionContext.operatorName || '',
      simulatedSystemCents,
      simulatedDiffCents
    };
  }

  const reasons = [];
  if (isSystemNegative) {
    reasons.push({
      code: 'negative_system_balance',
      title: `Saldo em Dinheiro no PDV ficou negativo (${formatSignedBrlDiagnostic(sysSaldoDinheiro)})`,
      detail: `Entradas (${formatBrlDiagnostic(fundoManhaCents + vendaDinheiroCents)}) não cobriram as saídas/sangria do turno (${formatBrlDiagnostic(saidasPagamentosCents + sangriaIntermediariaToSubtract)}). Como Real foi ${formatBrlDiagnostic(effectiveCashReal || 0)}, a diferença real Real − Sistema é +${formatBrlDiagnostic((effectiveCashReal || 0) - sysSaldoDinheiro)}.`
    });
  }
  if (missingInitialFund) {
    reasons.push({
      code: 'missing_initial_fund',
      title: 'Fundo de Caixa / Suprimento Inicial veio R$ 0,00 neste fechamento',
      detail: 'RelConferencia, Fita Mov.Caixa e Caixa Cego registraram abertura zerada (R$ 0,00). Se havia troco na gaveta ao abrir o caixa, a falta desse lançamento derruba o Saldo Sistema e infla uma sobra artificial igual ao fundo esquecido.'
    });
  }
  if (prevSessionDiag && missingInitialFund && prevSessionDiag.simulatedDiffCents !== null) {
    reasons.push({
      code: 'previous_day_fund_match',
      title: `Fechamento anterior (${formatIsoBr(prevSessionDiag.referenceDate)}) deixou ${formatBrlDiagnostic(prevSessionDiag.cashSangriaCents)} em SANGRIA CX. RET`,
      detail: `Se os ${formatBrlDiagnostic(prevSessionDiag.cashSangriaCents)} do dia anterior fossem lançados como Fundo Inicial hoje, o Saldo Sistema subiria para ${formatSignedBrlDiagnostic(prevSessionDiag.simulatedSystemCents)} e a diferença cairia para ${prevSessionDiag.simulatedDiffCents > 0 ? '+' : ''}${formatSignedBrlDiagnostic(prevSessionDiag.simulatedDiffCents)}.`
    });
  }
  if (isTxtSaldoNegative) {
    reasons.push({
      code: 'txt_negative_tape',
      title: `Fita Mov.Caixa (.txt) aponta SALDO DINHEIRO negativo (${formatSignedBrlDiagnostic(txtSaldoDinheiroCents)})`,
      detail: `Na Fita Mov.Caixa, as saídas brutas somaram ${formatBrlDiagnostic(txtSum.saidasTotalCents || (sangriaCents + sangriaIntermediariaCents + saidasPagamentosCents))}, deixando saldo operacional em ${formatSignedBrlDiagnostic(txtSaldoDinheiroCents)}${isExpectedAfterSangriaNegative ? ` e saldo pós-sangria em ${formatSignedBrlDiagnostic(expectedAfterSangriaCents)}` : ''}.`
    });
  }

  const drawerDiagnosis = {
    isSystemNegative,
    isExpectedAfterSangriaNegative,
    isTxtSaldoNegative,
    missingInitialFund,
    fundoAppliedViaOverride: manualInputs.fundoManhaOverrideCents !== undefined && manualInputs.fundoManhaOverrideCents !== null,
    baseFundoManhaCents,
    fundoManhaAppliedCents: fundoManhaCents,
    txtFundoCaixaCents,
    suprimentoCegoCents,
    systemSaldoCents: sysSaldoDinheiro,
    expectedAfterSangriaCents,
    txtSaldoDinheiroCents,
    cegoDinheiroSistemaCents,
    cegoSaldoFinalCents,
    previousSession: prevSessionDiag,
    reasons
  };

  return {
    relSys,
    relCash,
    txtSum,
    outflowClassification,
    manualCashAdjustments,
    manualOutflowsCents,
    manualInflowsCents,
    manualOutflowDetails,
    baseFundoManhaCents,
    fundoManhaCents,
    vendaDinheiroCents,
    fundoNoiteCents,
    outrasEntradasCents,
    sangriaRelConfCents,
    sangriaCents,
    rawSaidasPagamentosCents,
    saidasPagamentosCents,
    rawSangriaIntermediariaCents,
    sangriaIntermediariaCents,
    reversedSangriaIntermediariaCents,
    reversedOutflowsCents,
    outrasSaidasCents,
    drawerManualDeltaCents,
    sangriaIntermediariaToSubtract,
    expectedTotalCents,
    expectedAfterSangriaCents,
    overrides,
    cashDrawerZeroConfirmed,
    countedCents,
    cashRealMirrorCents,
    sysSaldoDinheiro,
    hasCashRealInformed,
    hasCashRealForCoherence,
    baseDrawerDiffCents,
    drawerDiagnosis
  };
}

/**
 * Isola vendas C6 Pay de relatórios multi-dias cuja maquininha vira a data contábil às 21h00 BRT (UTC 00:00),
 * evitando que transações >= 21h00 da noite de ontem (D-1) entrem em duplicidade no caixa de hoje (D).
 */
function isolateC6PayUtcCutoffLeaks({
  realItems,
  usedReal,
  ignoredIds,
  provenUtcTerminals,
  profileUtcTerminals,
  c6PayFiles,
  previousSessions = [],
  periodSpec,
  utcCutoffSec = 21 * 3600,
  outOfPeriodItems,
  fileStatByRealId
}) {
  const emptyResult = {
    filteredRealItems: realItems,
    isolatedCount: 0,
    isolatedCents: 0,
    isolatedTerminals: [],
    detectedTerminals: Array.from(provenUtcTerminals)
  };
  if (!periodSpec.hasSystemPeriodAnchor || periodSpec.targetStartDate !== periodSpec.targetEndDate) {
    return emptyResult;
  }

  const targetDate = periodSpec.targetStartDate;
  const previousDate = addDaysIso(targetDate, -1);
  const previousDayNsuKeys = new Set();
  if (previousDate && Array.isArray(previousSessions) && previousSessions.length > 0) {
    for (const sess of previousSessions) {
      if (!sess) continue;
      const sessRefDate = String(sess.reference_date || sess.referenceDate || '').slice(0, 10);
      if (sessRefDate !== previousDate) continue;
      const snap = Array.isArray(sess.reconciled_summary?.parsedFilesSnapshot)
        ? sess.reconciled_summary.parsedFilesSnapshot
        : Array.isArray(sess.parsedFilesSnapshot)
          ? sess.parsedFilesSnapshot
          : Array.isArray(sess.parsed_files_json)
            ? sess.parsed_files_json
            : [];
      for (const pf of snap) {
        if (!pf || pf.fileType !== 'adquirente_c6pay') continue;
        for (const r of pf.rows || []) {
          if (!r || r.isApproved === false) continue;
          const amt = Math.round(Number(r.amountCents || 0));
          const nsu = String(r.nsu || '').trim();
          if (amt <= 0 || !nsu || nsu === '-') continue;
          const pdc = normalizePosTerminalCode(r.idPdc || r.terminalCode || '');
          previousDayNsuKeys.add(`${nsu}|${pdc}|${amt}`);
          previousDayNsuKeys.add(`${nsu}||${amt}`);
        }
      }
    }
  }

  const hasFutureRowsInC6Export = (c6PayFiles || []).some((f) =>
    (f.rows || []).some((r) => r?.dateStr && r.dateStr > periodSpec.targetEndDate)
  );

  const idsToIsolate = new Set();
  const isolatedTerminals = new Set();
  const byTerminal = new Map();

  for (const item of realItems) {
    if (item.source !== 'c6pay' || item.dateStr !== targetDate) continue;
    const idPdc = normalizePosTerminalCode(item.metadata?.idPdc || item.metadata?.terminalCode || '');
    const isAfterCutoff = (item.secondsOfDay || 0) >= utcCutoffSec;

    if (!usedReal.has(item.id) && !ignoredIds.has(item.id) && isAfterCutoff && previousDayNsuKeys.size > 0) {
      const itemNsu = String(item.metadata?.nsu || item.referenceCode || '').trim();
      const itemAmt = Math.round(Number(item.amountCents || 0));
      if (
        itemNsu &&
        itemNsu !== '-' &&
        (previousDayNsuKeys.has(`${itemNsu}|${idPdc}|${itemAmt}`) ||
          previousDayNsuKeys.has(`${itemNsu}||${itemAmt}`))
      ) {
        idsToIsolate.add(item.id);
        if (idPdc) isolatedTerminals.add(idPdc);
        continue;
      }
    }

    if (!item.metadata?.isMultiDaySource || !idPdc) continue;

    const bucket = byTerminal.get(idPdc) || {
      matchedBeforeCutoff: 0,
      matchedAfterCutoff: 0,
      unmatchedAfterItems: []
    };
    if (usedReal.has(item.id)) {
      if (isAfterCutoff) bucket.matchedAfterCutoff += 1;
      else bucket.matchedBeforeCutoff += 1;
    } else if (!ignoredIds.has(item.id) && isAfterCutoff) {
      bucket.unmatchedAfterItems.push(item);
    }
    byTerminal.set(idPdc, bucket);
  }

  for (const [idPdc, bucket] of byTerminal.entries()) {
    if (bucket.matchedAfterCutoff > 0 || bucket.unmatchedAfterItems.length === 0) continue;
    const isSelfProven = provenUtcTerminals.has(idPdc);
    const isProfileKnown = profileUtcTerminals.has(idPdc);
    const isTerminalEndCluster =
      !hasFutureRowsInC6Export &&
      periodSpec.latestSystemSec >= utcCutoffSec &&
      bucket.matchedBeforeCutoff >= 2 &&
      bucket.unmatchedAfterItems.length >= 2;

    if (!isSelfProven && !isProfileKnown && !isTerminalEndCluster) continue;

    isolatedTerminals.add(idPdc);
    for (const item of bucket.unmatchedAfterItems) {
      idsToIsolate.add(item.id);
    }
  }

  const detectedTerminals = Array.from(new Set([...provenUtcTerminals, ...isolatedTerminals]));
  if (idsToIsolate.size === 0) {
    return {
      filteredRealItems: realItems,
      isolatedCount: 0,
      isolatedCents: 0,
      isolatedTerminals: Array.from(isolatedTerminals),
      detectedTerminals
    };
  }

  let isolatedCount = 0;
  let isolatedCents = 0;
  const filteredRealItems = [];
  for (const item of realItems) {
    if (!idsToIsolate.has(item.id)) {
      filteredRealItems.push(item);
      continue;
    }
    isolatedCount += 1;
    const amt = Math.max(0, Number(item.amountCents || 0));
    isolatedCents += amt;
    const fileStat = fileStatByRealId.get(item.id);
    if (fileStat) {
      fileStat.keptRows = Math.max(0, (fileStat.keptRows || 0) - 1);
      if (amt > 0) {
        fileStat.keptValidCount = Math.max(0, (fileStat.keptValidCount || 0) - 1);
        fileStat.keptAmountCents = Math.max(0, (fileStat.keptAmountCents || 0) - amt);
      }
      recordOutOfPeriodItem(outOfPeriodItems, fileStat, {
        ...item,
        metadata: {
          ...(item.metadata || {}),
          outOfPeriodReason: 'previous_day_utc_cutoff'
        }
      });
    } else {
      outOfPeriodItems.push({
        ...item,
        side: 'audit',
        matchStatus: 'out_of_period',
        metadata: {
          ...(item.metadata || {}),
          outOfPeriodReason: 'previous_day_utc_cutoff'
        }
      });
    }
  }

  return {
    filteredRealItems,
    isolatedCount,
    isolatedCents,
    isolatedTerminals: Array.from(isolatedTerminals),
    detectedTerminals
  };
}

function buildDigitalChannelBreakdown(activeRealItems = [], deduplicatedItems = []) {
  const ofxByBankMap = new Map();
  let ofxCents = 0;
  let redePixCents = 0;
  let c6PayPostCutoffCents = 0;
  let redeCardCents = 0;
  let c6PayCardCents = 0;

  for (const r of activeRealItems) {
    const amt = Number(r?.amountCents || 0);
    if (r.category === 'pix') {
      if (r.source === 'ofx') {
        ofxCents += amt;
        const bankKey = r.metadata?.bankKey || 'banco_ofx';
        const bankLabel = r.metadata?.bankLabel || 'Banco OFX';
        const cur = ofxByBankMap.get(bankKey) || { bankKey, bankLabel, amountCents: 0, count: 0 };
        cur.amountCents += amt;
        cur.count += 1;
        ofxByBankMap.set(bankKey, cur);
      } else if (r.source === 'rede') {
        redePixCents += amt;
      } else if (r.source === 'c6pay') {
        c6PayPostCutoffCents += amt;
      }
    } else if (r.category === 'cartao') {
      if (r.source === 'rede') redeCardCents += amt;
      else if (r.source === 'c6pay') c6PayCardCents += amt;
    }
  }

  const deduplicatedC6PayCents = (deduplicatedItems || []).reduce((acc, it) => acc + Number(it?.amountCents || 0), 0);

  return {
    pixBreakdown: {
      ofxCents,
      ofxByBank: Array.from(ofxByBankMap.values()).sort((a, b) => b.amountCents - a.amountCents),
      redePixCents,
      c6PayPostCutoffCents,
      deduplicatedC6PayCents
    },
    cardBreakdown: {
      redeCardCents,
      c6PayCardCents
    }
  };
}

function parseTimeToSec(str) {
  const m = String(str || '').match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (!m) return 0;
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3] || 0);
}

const MONTH_NAME_TO_NUM = {
  jan: '01',
  fev: '02',
  feb: '02',
  mar: '03',
  abr: '04',
  apr: '04',
  mai: '05',
  may: '05',
  jun: '06',
  jul: '07',
  ago: '08',
  aug: '08',
  set: '09',
  sep: '09',
  out: '10',
  oct: '10',
  nov: '11',
  dez: '12',
  dec: '12'
};

export function parseRelConfHeaderToIsoDate(rawLabel, referenceYear = '') {
  const str = String(rawLabel || '').trim();
  if (!str) return '';
  if (isIsoDateStr(str)) return str;
  const br = str.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (br) return `${br[3]}-${br[2].padStart(2, '0')}-${br[1].padStart(2, '0')}`;
  const m = str.match(/^(\d{1,2})\s*(?:\/|-|\s+de\s+|\s+)\s*([A-Za-zÀ-ÿ]{3,}|\d{1,2})(?:\s*(?:\/|-|\s+de\s+|\s+)\s*(\d{2,4}))?$/i);
  if (!m) return '';
  const day = String(m[1]).padStart(2, '0');
  const rawMonth = String(m[2]).toLowerCase().slice(0, 3);
  const month = /^\d+$/.test(m[2]) ? String(m[2]).padStart(2, '0') : (MONTH_NAME_TO_NUM[rawMonth] || '');
  if (!month || Number(month) < 1 || Number(month) > 12 || Number(day) < 1 || Number(day) > 31) return '';
  const year = m[3]
    ? (m[3].length === 2 ? `20${m[3]}` : m[3])
    : (referenceYear && /^\d{4}$/.test(String(referenceYear)) ? String(referenceYear) : '');
  if (!year) return '';
  return `${year}-${month}-${day}`;
}

function extractSystemFileIsoRange(file, referenceYear = '') {
  if (!file) return { start: '', end: '' };
  if (file.fileType === 'rel_conferencia') {
    const iso = parseRelConfHeaderToIsoDate(file.summary?.headerLabel || file.periodStart || '', referenceYear);
    return { start: iso, end: iso };
  }
  const start = isIsoDateStr(file.periodStart)
    ? file.periodStart
    : isIsoDateStr(file.summary?.startDate)
      ? file.summary.startDate
      : isIsoDateStr(file.summary?.referenceDate)
        ? file.summary.referenceDate
        : '';
  const rawEnd = isIsoDateStr(file.periodEnd)
    ? file.periodEnd
    : isIsoDateStr(file.summary?.endDate)
      ? file.summary.endDate
      : start;
  const end = start && rawEnd && rawEnd >= start ? rawEnd : start;
  return { start, end };
}

function sanitizeSystemFilesForTargetPeriod({
  periodSpec,
  rolloverWindowSec = OPERATIONAL_DAY_CUTOFF_SEC,
  pdvFile,
  relConfFile,
  txtFile,
  summaryTxtFile,
  soldItemsFile,
  cancelledFile,
  discountsFile
}) {
  if (!periodSpec?.hasSystemPeriodAnchor || !isIsoDateStr(periodSpec.targetStartDate)) {
    return {
      pdvFile,
      relConfFile,
      txtFile,
      summaryTxtFile,
      soldItemsFile,
      cancelledFile,
      discountsFile,
      quarantinedSystemFiles: []
    };
  }
  const targetStart = periodSpec.targetStartDate;
  const targetEnd = isIsoDateStr(periodSpec.targetEndDate) ? periodSpec.targetEndDate : targetStart;
  const nextDayAfterEnd = periodSpec.nextDayAfterEnd || addDaysIso(targetEnd, 1);
  const allowMidnightRollover = Boolean(periodSpec.allowMidnightRollover);
  const refYear = targetStart.slice(0, 4);
  const quarantinedSystemFiles = [];

  const isRowInTargetPeriod = (row) => {
    const dt = row?.dateStr;
    if (!isIsoDateStr(dt)) return false;
    if (dt >= targetStart && dt <= targetEnd) return true;
    if (allowMidnightRollover && dt === nextDayAfterEnd && (row?.secondsOfDay || 0) < rolloverWindowSec) {
      return true;
    }
    return false;
  };

  const buildQuarantineEntry = (file, fallbackType, start, end) => {
    const sum = file.summary || {};
    const pendingDebtors = Array.isArray(sum.pendingDebtors) ? sum.pendingDebtors : [];
    const debtorsSum = pendingDebtors.reduce((s, d) => s + Number(d?.amountCents || 0), 0);
    const pendingCents = Number(
      sum.notaPendenteCents || sum.pendentesCents || sum.systemRows?.pendentes || debtorsSum || 0
    );
    const sangriaCents = Number(sum.sangriaCents || 0);
    const periodBr = start === end ? formatIsoBr(start) : `${formatIsoBr(start)} a ${formatIsoBr(end)}`;

    return {
      fileName: file.fileName || fallbackType,
      fileType: file.fileType || fallbackType,
      periodStart: start,
      periodEnd: end,
      periodBr,
      pendingCents,
      pendingCount: pendingDebtors.length,
      sangriaCents
    };
  };

  const normalizeTabularSystemFile = (file, fallbackType) => {
    const rows = Array.isArray(file.rows) ? file.rows : [];
    if (rows.length === 0) return file;

    let datedCount = 0;
    let needsFiltering = false;
    for (const r of rows) {
      if (isIsoDateStr(r?.dateStr)) {
        datedCount += 1;
        if (!isRowInTargetPeriod(r)) needsFiltering = true;
      }
    }
    if (datedCount === 0 || !needsFiltering) return file;

    let keptDatedCount = 0;
    const datedFiltered = [];
    for (const r of rows) {
      if (isIsoDateStr(r?.dateStr)) {
        if (isRowInTargetPeriod(r)) {
          keptDatedCount += 1;
          datedFiltered.push(r);
        }
      } else if (fallbackType === 'pdv_itens_vendidos' && r?.isAggregateRow) {
        datedFiltered.push(r);
      }
    }

    if (keptDatedCount === 0) {
      const { start, end } = extractSystemFileIsoRange(file, refYear);
      quarantinedSystemFiles.push(buildQuarantineEntry(file, fallbackType, start || targetStart, end || targetEnd));
      return null;
    }

    const prevSummary = file.summary || {};
    let nextSummary = { ...prevSummary, totalRows: datedFiltered.length };
    if (fallbackType === 'pdv_itens_vendidos') {
      nextSummary = {
        ...prevSummary,
        totalRows: datedFiltered.filter((r) => !r.isAggregateRow).length,
        complementsCents: datedFiltered.filter((r) => r.isAggregateRow).reduce((s, r) => s + Number(r.totalCents || 0), 0),
        feeRemovalsCount: datedFiltered.filter((r) => Boolean(r.feeRemovalReason || r.feeRemovalDetails)).length
      };
    } else if (fallbackType === 'pdv_cancelamentos') {
      nextSummary = {
        ...prevSummary,
        totalRows: datedFiltered.length,
        totalCancelledCents: datedFiltered.reduce((s, r) => s + Number(r.totalCents || 0), 0)
      };
    } else if (fallbackType === 'pdv_descontos') {
      nextSummary = {
        ...prevSummary,
        totalRows: datedFiltered.length,
        totalDiscountCents: datedFiltered.reduce((s, r) => s + Number(r.discountCents || 0), 0)
      };
    }

    return {
      ...file,
      periodStart: targetStart,
      periodEnd: targetEnd,
      rows: datedFiltered,
      summary: nextSummary
    };
  };

  const checkFile = (file, fallbackType) => {
    if (!file) return null;
    if (Array.isArray(file.rows) && file.rows.length > 0 && ['pdv_vendas', 'pdv_itens_vendidos', 'pdv_cancelamentos', 'pdv_descontos'].includes(fallbackType)) {
      return normalizeTabularSystemFile(file, fallbackType);
    }

    const { start, end } = extractSystemFileIsoRange(file, refYear);
    if (!start) return file;
    const overlaps = start <= targetEnd && end >= targetStart;
    if (overlaps) return file;

    quarantinedSystemFiles.push(buildQuarantineEntry(file, fallbackType, start, end));
    return null;
  };

  return {
    pdvFile: checkFile(pdvFile, 'pdv_vendas'),
    relConfFile: checkFile(relConfFile, 'rel_conferencia'),
    txtFile: checkFile(txtFile, 'fechamento_txt'),
    summaryTxtFile: checkFile(summaryTxtFile, 'fechamento_resumo_txt'),
    soldItemsFile: checkFile(soldItemsFile, 'pdv_itens_vendidos'),
    cancelledFile: checkFile(cancelledFile, 'pdv_cancelamentos'),
    discountsFile: checkFile(discountsFile, 'pdv_descontos'),
    quarantinedSystemFiles
  };
}

function resolveTargetClosingPeriod({
  pdvFile,
  relConfFile,
  txtFile,
  summaryTxtFile,
  soldItemsFile,
  cancelledFile,
  discountsFile,
  redeFiles,
  c6PayFiles,
  ofxFiles,
  businessOpenHourSec = 8 * 3600,
  businessCloseHourSec = 23 * 3600 + 59 * 60
}) {
  const weightedCandidates = [
    { file: pdvFile, weight: 3 },
    { file: summaryTxtFile, weight: 2 },
    { file: txtFile, weight: 2 },
    { file: soldItemsFile, weight: 1 },
    { file: cancelledFile, weight: 1 },
    { file: discountsFile, weight: 1 }
  ]
    .map((entry) => {
      const { start, end } = extractSystemFileIsoRange(entry.file);
      return start ? { file: entry.file, start, end, weight: entry.weight } : null;
    })
    .filter(Boolean);

  const refYearForRel = weightedCandidates[0]?.start?.slice(0, 4) || '';
  if (relConfFile && refYearForRel) {
    const relRange = extractSystemFileIsoRange(relConfFile, refYearForRel);
    if (relRange.start) {
      weightedCandidates.push({ file: relConfFile, start: relRange.start, end: relRange.end, weight: 2 });
    }
  }

  let anchorFile = weightedCandidates[0]?.file || null;
  if (weightedCandidates.length > 1) {
    // Voto ponderado por data única para evitar que um único arquivo anexado do dia errado desloque a âncora
    const singleDayScores = new Map();
    for (const c of weightedCandidates) {
      const isSingle = !c.end || c.end === c.start || c.end === addDaysIso(c.start, 1);
      if (isSingle) {
        singleDayScores.set(c.start, (singleDayScores.get(c.start) || 0) + c.weight);
      }
    }
    if (singleDayScores.size > 1) {
      let bestDate = '';
      let bestScore = -1;
      for (const [dt, sc] of singleDayScores.entries()) {
        if (sc > bestScore) {
          bestScore = sc;
          bestDate = dt;
        }
      }
      const winner = weightedCandidates.find((c) => c.start === bestDate);
      if (winner) anchorFile = winner.file;
    }
  }

  const pdvRange = extractSystemFileIsoRange(pdvFile);
  const relConfRange = relConfFile ? extractSystemFileIsoRange(relConfFile, refYearForRel || new Date().getFullYear().toString()) : { start: '', end: '' };
  const singleDayAnchorCandidates = [summaryTxtFile, txtFile, relConfFile]
    .map((f) => {
      if (!f) return null;
      const r = extractSystemFileIsoRange(f, refYearForRel || String(new Date().getFullYear()));
      if (!r.start) return null;
      const isSingle = !r.end || r.end === r.start || r.end === addDaysIso(r.start, 1);
      return isSingle ? { file: f, start: r.start, end: r.end } : null;
    })
    .filter(Boolean);

  if (anchorFile === pdvFile && pdvRange.start && pdvRange.end) {
    const dayAfterPdvStart = addDaysIso(pdvRange.start, 1);
    if (pdvRange.end > dayAfterPdvStart) {
      const matchingSingle = singleDayAnchorCandidates.find(
        (c) => c.start >= pdvRange.start && c.start <= pdvRange.end
      );
      if (matchingSingle) {
        anchorFile = {
          ...matchingSingle.file,
          periodStart: matchingSingle.start,
          periodEnd: matchingSingle.end
        };
      }
    }
  }

  // Fallback extra se o único âncora de dia único for RelConferencia completo (ex: dd/mm/yyyy)
  if (!anchorFile && relConfRange.start) {
    anchorFile = { ...relConfFile, periodStart: relConfRange.start, periodEnd: relConfRange.end };
  }

  if (!anchorFile) {
    const fallbackStart =
      redeFiles[0]?.periodStart ||
      c6PayFiles[0]?.periodStart ||
      ofxFiles[0]?.periodStart ||
      new Date().toISOString().slice(0, 10);
    return {
      hasSystemPeriodAnchor: false,
      targetStartDate: fallbackStart,
      targetEndDate: fallbackStart,
      nextDayAfterEnd: addDaysIso(fallbackStart, 1),
      earliestSystemSec: 0,
      preOpeningCutoffSec: 0,
      latestSystemSec: 23 * 3600,
      endDateHasOnlyEarlyRollover: false,
      allowMidnightRollover: false,
      anchorSourceType: ''
    };
  }

  const targetStartDate = anchorFile.periodStart;
  const rawEnd = isIsoDateStr(anchorFile.periodEnd) ? anchorFile.periodEnd : targetStartDate;
  const targetEndDate = rawEnd >= targetStartDate ? rawEnd : targetStartDate;
  const nextDayAfterEnd = addDaysIso(targetEndDate, 1);

  let earliestSystemSec = Number.POSITIVE_INFINITY;
  for (const row of pdvFile?.rows || []) {
    if (row?.dateStr === targetStartDate && Number.isFinite(row.secondsOfDay) && row.secondsOfDay > 0) {
      if (row.secondsOfDay < earliestSystemSec) earliestSystemSec = row.secondsOfDay;
    }
  }
  if (txtFile?.summary?.startTime && txtFile.periodStart === targetStartDate) {
    const txtStartSec = parseTimeToSec(txtFile.summary.startTime);
    if (txtStartSec > 0 && txtStartSec < earliestSystemSec) earliestSystemSec = txtStartSec;
  }
  if (!Number.isFinite(earliestSystemSec)) earliestSystemSec = 0;
  // Ponto base oficial: 05:00:00 — antes das 05:00 pertence à virada do dia anterior (D-1); a partir das 05:00 pertence ao dia atual
  const openBoundSec =
    businessOpenHourSec === 0 ? 0 : Math.min(OPERATIONAL_DAY_CUTOFF_SEC, businessOpenHourSec);
  const preOpeningCutoffSec =
    openBoundSec === 0
      ? 0
      : earliestSystemSec >= OPERATIONAL_DAY_CUTOFF_SEC || earliestSystemSec === 0
        ? openBoundSec
        : 0;

  let latestSystemSec = 0;
  for (const row of pdvFile?.rows || []) {
    if (row?.dateStr === targetEndDate && Number.isFinite(row.secondsOfDay)) {
      if (row.secondsOfDay > latestSystemSec) latestSystemSec = row.secondsOfDay;
    }
  }
  if (txtFile?.summary?.endTime && (txtFile.periodEnd === targetEndDate || (!txtFile.periodEnd && txtFile.periodStart === targetEndDate))) {
    const txtEndSec = parseTimeToSec(txtFile.summary.endTime);
    if (txtEndSec > latestSystemSec) latestSystemSec = txtEndSec;
  }
  if (latestSystemSec === 0 && (txtFile || summaryTxtFile || soldItemsFile)) {
    latestSystemSec = 23 * 3600;
  }

  const endDateHasOnlyEarlyRollover =
    targetEndDate > targetStartDate && latestSystemSec > 0 && latestSystemSec < OPERATIONAL_DAY_CUTOFF_SEC;
  const allowMidnightRollover =
    targetEndDate > targetStartDate
      ? endDateHasOnlyEarlyRollover
      : latestSystemSec >= 18 * 3600 || businessCloseHourSec >= 18 * 3600;

  return {
    hasSystemPeriodAnchor: true,
    targetStartDate,
    targetEndDate,
    nextDayAfterEnd,
    earliestSystemSec,
    preOpeningCutoffSec,
    latestSystemSec,
    endDateHasOnlyEarlyRollover,
    allowMidnightRollover,
    anchorSourceType: anchorFile.fileType || 'system'
  };
}

function classifyRealIngestionDate(
  dateStr,
  secondsOfDay,
  periodSpec,
  rolloverWindowSec,
  sourceKind = '',
  { hasTime = true, fileHasGranularTimes = true } = {}
) {
  if (!periodSpec.hasSystemPeriodAnchor || !isIsoDateStr(dateStr)) {
    return 'in_period';
  }
  const {
    targetStartDate,
    targetEndDate,
    nextDayAfterEnd,
    preOpeningCutoffSec,
    latestSystemSec,
    endDateHasOnlyEarlyRollover,
    allowMidnightRollover
  } = periodSpec;
  if (dateStr === targetStartDate) {
    // OFX e C6 Pay usam relógio 24h: só isola madrugada pré-abertura quando o registro realmente tem horário intra-dia
    const hasReliablePreOpeningTime =
      hasTime && ((secondsOfDay || 0) > 0 || fileHasGranularTimes);
    if (
      (sourceKind === 'ofx' || sourceKind === 'c6pay') &&
      preOpeningCutoffSec > 0 &&
      hasReliablePreOpeningTime &&
      (secondsOfDay || 0) < preOpeningCutoffSec
    ) {
      return 'out_of_period';
    }
    return 'in_period';
  }
  if (dateStr > targetStartDate && dateStr < targetEndDate) return 'in_period';
  if (targetEndDate > targetStartDate && dateStr === targetEndDate) {
    if (!endDateHasOnlyEarlyRollover) return 'in_period';
    const endCutoff = Math.max(rolloverWindowSec, (latestSystemSec || 0) + 2 * 3600);
    return (secondsOfDay || 0) <= endCutoff ? 'in_period' : 'out_of_period';
  }
  if (dateStr === nextDayAfterEnd && allowMidnightRollover) {
    if ((secondsOfDay || 0) >= rolloverWindowSec) return 'out_of_period';
    return endDateHasOnlyEarlyRollover ? 'in_period' : 'deferred_rollover';
  }
  return 'out_of_period';
}

function isDateWithinClosingPeriod(dateStr, secondsOfDay, periodSpec, rolloverWindowSec, sourceKind = '') {
  return classifyRealIngestionDate(dateStr, secondsOfDay, periodSpec, rolloverWindowSec, sourceKind) !== 'out_of_period';
}

function createSourcePeriodStat(f, fallbackType) {
  return {
    fileName: f?.fileName || fallbackType,
    fileType: f?.fileType || fallbackType,
    periodStart: f?.periodStart || '',
    periodEnd: f?.periodEnd || '',
    originalPeriodStart: f?.summary?.originalPeriodStart || f?.periodStart || '',
    originalPeriodEnd: f?.summary?.originalPeriodEnd || f?.periodEnd || '',
    originalTotalRows: Number(f?.summary?.originalTotalRows ?? (Array.isArray(f?.rows) ? f.rows.length : 0)),
    isSummaryReport: Boolean(f?.summary?.isSummaryReport),
    totalRows: 0,
    keptRows: 0,
    keptValidCount: 0,
    keptAmountCents: 0,
    keptNonZeroOtherCount: 0,
    ignoredRows: 0,
    ignoredPixCount: 0,
    ignoredPixCents: 0,
    ignoredCardCount: 0,
    ignoredCardCents: 0,
    ignoredOtherCount: 0,
    duplicateTransactionsCount: 0,
    duplicateTransactionsCents: 0
  };
}

function recordKeptFileStatItem(fileStat, amountCents, isValidReceipt = true) {
  if (!fileStat) return;
  fileStat.keptRows += 1;
  const amt = Number(amountCents || 0);
  if (isValidReceipt && amt > 0) {
    fileStat.keptValidCount += 1;
    fileStat.keptAmountCents += amt;
  } else {
    fileStat.keptNonZeroOtherCount += 1;
  }
}

function recordOutOfPeriodItem(outOfPeriodItems, fileStat, baseItem) {
  fileStat.ignoredRows += 1;
  if (baseItem.category === 'pix') {
    fileStat.ignoredPixCount += 1;
    fileStat.ignoredPixCents += Math.max(0, Number(baseItem.amountCents || 0));
  } else if (baseItem.category === 'cartao') {
    fileStat.ignoredCardCount += 1;
    fileStat.ignoredCardCents += Math.max(0, Number(baseItem.amountCents || 0));
  } else {
    fileStat.ignoredOtherCount += 1;
  }
  outOfPeriodItems.push({
    ...baseItem,
    side: 'audit',
    matchStatus: 'out_of_period',
    sourceFileName: fileStat.fileName
  });
}

function buildPeriodDiagnostics({
  periodSpec,
  sourcePeriodStats,
  outOfPeriodItems,
  quarantinedSystemFiles = [],
  duplicateFiles = [],
  overlappingIgnoredCount = 0,
  overlappingIgnoredCents = 0,
  overlappingSourceFiles = [],
  utcCutoffIsolationStats = null,
  reportCompleteness = null,
  ofxFiles,
  redeFiles,
  c6PayFiles,
  pdvFile,
  pdvTotals = {},
  relConfFile,
  txtFile,
  txtSum,
  summaryTxtFile,
  outflowClassification = {},
  countedCents,
  cashDrawerZeroConfirmed = false,
  cashRealMirrorCents = null,
  expectedAfterSangriaCents,
  sysSaldoDinheiro,
  drawerDiagnosis = null,
  sysCartao,
  sysPix = 0,
  realCartaoCents = 0,
  realPixCents = 0,
  pixComposition = null,
  cardSysCount,
  sysPendentes,
  basePendentesCents = null,
  reclassifiedPendDeltaCents = 0,
  overrides,
  suggestions = [],
  missingInBank = [],
  reconciliationScope = 'full_cash',
  rolloverWindowSec = OPERATIONAL_DAY_CUTOFF_SEC,
  businessOpenHourSec = 8 * 3600
}) {
  const datesMap = new Map();
  let outOfPeriodPixCount = 0;
  let outOfPeriodPixCents = 0;
  let outOfPeriodCardCount = 0;
  let outOfPeriodCardCents = 0;
  let outOfPeriodOtherCount = 0;

  for (const item of outOfPeriodItems) {
    const dtKey = item.dateStr || 'sem-data';
    const cur = datesMap.get(dtKey) || {
      dateStr: dtKey,
      count: 0,
      pixCount: 0,
      pixCents: 0,
      cardCount: 0,
      cardCents: 0,
      otherCount: 0
    };
    cur.count += 1;
    if (item.category === 'pix') {
      cur.pixCount += 1;
      cur.pixCents += Math.max(0, Number(item.amountCents || 0));
      outOfPeriodPixCount += 1;
      outOfPeriodPixCents += Math.max(0, Number(item.amountCents || 0));
    } else if (item.category === 'cartao') {
      cur.cardCount += 1;
      cur.cardCents += Math.max(0, Number(item.amountCents || 0));
      outOfPeriodCardCount += 1;
      outOfPeriodCardCents += Math.max(0, Number(item.amountCents || 0));
    } else {
      cur.otherCount += 1;
      outOfPeriodOtherCount += 1;
    }
    datesMap.set(dtKey, cur);
  }

  const datesBreakdown = Array.from(datesMap.values()).sort((a, b) => a.dateStr.localeCompare(b.dateStr));
  const validationWarnings = [];
  const refBr = formatIsoBr(periodSpec.targetStartDate);

  // Relatórios multi-dias que contêm lançamentos da competência do dia são normalizados silenciosamente;
  // alertamos quando o arquivo vem vazio, sem NENHUM dado da data ou com R$ 0,00 em recebimentos válidos na data.
  for (const stat of sourcePeriodStats) {
    if (stat.totalRows === 0) {
      validationWarnings.push({
        code: 'wrong_day_real_file',
        severity: 'error',
        title: `Arquivo sem lançamentos (${stat.fileName})`,
        message: `O arquivo "${stat.fileName}" não trouxe nenhuma linha válida para ${refBr}. Verifique se você exportou o relatório vazio ou da data errada.`
      });
    } else if (stat.totalRows > 0 && stat.keptRows === 0 && stat.ignoredRows > 0) {
      const rangeText = stat.periodStart
        ? `${formatIsoBr(stat.periodStart)}${stat.periodEnd && stat.periodEnd !== stat.periodStart ? ` a ${formatIsoBr(stat.periodEnd)}` : ''}`
        : 'outra data';
      const touchesTargetDate =
        stat.periodStart &&
        stat.periodStart <= periodSpec.targetStartDate &&
        (stat.periodEnd || stat.periodStart) >= periodSpec.targetStartDate;
      validationWarnings.push({
        code: 'wrong_day_real_file',
        severity: 'error',
        title: `Arquivo sem dados de ${refBr} (${stat.fileName})`,
        message: touchesTargetDate
          ? `O arquivo "${stat.fileName}" (${rangeText}) possui ${stat.totalRows} lançamento(s), mas nenhum pertence ao turno operacional de ${refBr} (apenas madrugada pré-abertura ou dias fora da competência).`
          : `O arquivo "${stat.fileName}" (${rangeText}) possui ${stat.totalRows} lançamento(s), mas nenhum pertence a ${refBr}. Verifique se você anexou o relatório do dia errado.`
      });
    } else if (stat.keptRows > 0 && stat.keptAmountCents <= 0) {
      const isBankStmt = stat.fileType === 'extrato_ofx' || stat.fileType === 'extrato_generico';
      validationWarnings.push({
        code: 'zero_value_date_file',
        severity: 'error',
        title: `Relatório sem valores válidos em ${refBr} (${stat.fileName})`,
        message: isBankStmt
          ? `O extrato "${stat.fileName}" possui ${stat.keptRows} lançamento(s) em ${refBr}, mas soma R$ 0,00 em recebimentos PIX/créditos (apenas débitos ou saídas). Confira se exportou a conta ou o filtro correto.`
          : `O relatório "${stat.fileName}" possui ${stat.keptRows} linha(s) em ${refBr}, mas somou R$ 0,00 em vendas aprovadas. Verifique se todas foram recusadas/canceladas ou se exportou o arquivo incorreto.`
      });
    } else if (stat.isSummaryReport && stat.keptValidCount > 0) {
      validationWarnings.push({
        code: 'summary_acquirer_file',
        severity: 'warning',
        title: `Modelo Resumido da C6 Pay enviado (${stat.fileName})`,
        message: `O arquivo "${stat.fileName}" é o relatório Resumido (sem horário venda a venda e NSU), somando ${formatBrlDiagnostic(stat.keptAmountCents)} em ${refBr}. O consolidado foi considerado, mas para dar baixa item a item envie o "Relatorio-Vendas-C6Pay_Detalhado.xlsx".`
      });
    }
  }

  if (!periodSpec.hasSystemPeriodAnchor) {
    const multiDayReal = [...ofxFiles, ...redeFiles, ...c6PayFiles].filter(
      (f) => isIsoDateStr(f.periodStart) && isIsoDateStr(f.periodEnd) && f.periodStart !== f.periodEnd
    );
    if (multiDayReal.length > 0) {
      validationWarnings.push({
        code: 'multi_day_no_anchor',
        severity: 'warning',
        title: 'Extrato multi-dias sem relatório do PDV',
        message: `Importe a PlanilhaRecebimento (.xlsx) ou a Fita Mov.Caixa (.txt) do dia para o sistema isolar automaticamente apenas a data do fechamento dentro de ${multiDayReal.map((f) => f.fileName).join(', ')}.`
      });
    }
  }

  const missingBankItems = reportCompleteness?.bank?.missing || [];
  const missingHabitualAcquirers = missingBankItems.filter(
    (m) => (m.fileType === 'adquirente_rede' || m.fileType === 'adquirente_c6pay') && m.isHabitual && m.enabled !== false
  );
  const bothAcquirersMissingOnCardSales = sysCartao > 0 && redeFiles.length === 0 && c6PayFiles.length === 0;
  const cardGapCents = Math.max(0, Number(sysCartao || 0) - Number(realCartaoCents || 0));

  for (const item of missingBankItems) {
    if (item.isLearnedBank && item.enabled !== false) {
      validationWarnings.push({
        code: 'missing_routine_report',
        severity: (sysPix > 0 || ofxFiles.length === 0) ? 'error' : 'warning',
        title: `Falta extrato salvo na rotina: ${item.bankLabel || item.shortLabel}`,
        message: `Para esta empresa é esperado enviar "${item.label}" nos fechamentos, mas ele não foi anexado em ${refBr}. Verifique se faltou baixar este extrato ou se enviou outro arquivo.`
      });
      continue;
    }
    if ((item.fileType === 'adquirente_rede' || item.fileType === 'adquirente_c6pay') && item.isHabitual && item.enabled !== false) {
      if (bothAcquirersMissingOnCardSales && missingHabitualAcquirers.length >= 2) continue;
      validationWarnings.push({
        code: 'missing_routine_report',
        severity: (sysCartao > 0 && (cardGapCents > 100 || cardSysCount > 0)) ? 'error' : 'warning',
        title: `Falta maquininha salva na rotina: ${item.shortLabel || item.label}`,
        message: `A "${item.label}" está salva na rotina da empresa, mas não foi anexada em ${refBr}.${cardGapCents > 100 ? ` Faltam ${formatBrlDiagnostic(cardGapCents)} no canal Cartões (possível relatório esquecido ou enviado incorretamente).` : ''}`
      });
    }
  }

  if (sysCartao > 0 && redeFiles.length === 0 && c6PayFiles.length === 0) {
    const activeChannels = reportCompleteness?.activeChannels || null;
    const onlyRedeExpected = Boolean(activeChannels?.expectsRede && !activeChannels?.expectsC6Pay);
    const onlyC6Expected = Boolean(activeChannels?.expectsC6Pay && !activeChannels?.expectsRede);
    const bothExpected = Boolean(activeChannels?.expectsRede && activeChannels?.expectsC6Pay);
    const missingTitle = onlyRedeExpected
      ? 'Relatório da Maquininha Rede não importado'
      : onlyC6Expected
        ? 'Relatório da Maquininha C6 Pay não importado'
        : bothExpected
          ? 'Maquininhas Rede / C6 Pay não importadas'
          : 'Relatório de Maquininha de Cartão não importado';
    const missingTargetLabel = onlyRedeExpected
      ? 'da maquininha Rede'
      : onlyC6Expected
        ? 'da maquininha C6 Pay'
        : bothExpected
          ? 'da Rede ou C6 Pay'
          : 'da maquininha de cartão';
    validationWarnings.push({
      code: 'missing_card_acquirers',
      severity: missingHabitualAcquirers.length > 0 ? 'error' : 'warning',
      title: missingTitle,
      message: `O PDV registrou ${cardSysCount} venda(s) em cartão (${formatBrlDiagnostic(sysCartao)}), mas nenhum arquivo ${missingTargetLabel} foi enviado. Esses ${formatBrlDiagnostic(sysCartao)} ficam como falta até você importar o relatório de vendas.`
    });
  }

  const isSalesOnlyScope = reconciliationScope === 'sales_only';
  const realCashGapCents =
    cashRealMirrorCents !== null && cashRealMirrorCents !== undefined
      ? Math.abs(Number(cashRealMirrorCents) - Number(sysSaldoDinheiro || 0))
      : Math.max(0, Number(expectedAfterSangriaCents || 0));

  if (!isSalesOnlyScope) {
    if (
      txtSum.saldoDinheiroCents > 0 &&
      countedCents === 0 &&
      !cashDrawerZeroConfirmed &&
      expectedAfterSangriaCents > 100 &&
      realCashGapCents > 100
    ) {
      validationWarnings.push({
        code: 'cash_drawer_txt_hint',
        severity: 'warning',
        title: 'Saldo em dinheiro na gaveta zerado',
        message: `A Fita Mov.Caixa (.txt) informa saldo esperado de ${formatBrlDiagnostic(txtSum.saldoDinheiroCents)} (restando ${formatBrlDiagnostic(expectedAfterSangriaCents)} após sangria), enquanto o campo "Dinheiro Contado" está com R$ 0,00. Confira a contagem física na aba Espelho.`
      });
    } else if (sysSaldoDinheiro !== 0 && countedCents === null && relConfFile?.summary?.realRows?.saldo_dinheiro === undefined) {
      validationWarnings.push({
        code: 'cash_drawer_uninformed',
        severity: 'info',
        title: 'Falta informar o dinheiro contado na gaveta',
        message: `Informe na aba Espelho quanto havia na gaveta após sangria (esperado pelo sistema: ${formatSignedBrlDiagnostic(expectedAfterSangriaCents)}).`
      });
    }

    if (drawerDiagnosis && (drawerDiagnosis.isSystemNegative || (drawerDiagnosis.missingInitialFund && realCashGapCents >= 5000))) {
      const prevPart = drawerDiagnosis.previousSession
        ? ` O caixa anterior (${formatIsoBr(drawerDiagnosis.previousSession.referenceDate)}) encerrou com ${formatBrlDiagnostic(drawerDiagnosis.previousSession.cashSangriaCents)} em SANGRIA CX. RET (com esse fundo inicial, a diferença cairia para ${drawerDiagnosis.previousSession.simulatedDiffCents > 0 ? '+' : ''}${formatSignedBrlDiagnostic(drawerDiagnosis.previousSession.simulatedDiffCents)}).`
        : '';
      validationWarnings.push({
        code: 'cash_drawer_negative_balance',
        severity: 'error',
        title: drawerDiagnosis.isSystemNegative
          ? `Sistema Dinheiro negativo (${formatSignedBrlDiagnostic(drawerDiagnosis.systemSaldoCents)})${drawerDiagnosis.missingInitialFund ? ' • Sem Fundo de Caixa Inicial' : ''}`
          : 'Gaveta sem Fundo de Caixa Inicial (R$ 0,00)',
        message: `${drawerDiagnosis.missingInitialFund ? 'Fundo de Caixa / Suprimento veio R$ 0,00 no PDV/TXT enquanto houve saídas/sangrias na gaveta.' : 'As saídas em dinheiro superaram as entradas no PDV.'}${drawerDiagnosis.txtSaldoDinheiroCents !== null && drawerDiagnosis.txtSaldoDinheiroCents < 0 ? ` Fita Mov.Caixa aponta ${formatSignedBrlDiagnostic(drawerDiagnosis.txtSaldoDinheiroCents)}.` : ''}${prevPart}`
      });
    }
  }

  if (sysPendentes > 0 && overrides.pendentes === undefined && relConfFile?.summary?.realRows?.pendentes === undefined) {
    validationWarnings.push({
      code: 'pending_unconfirmed',
      severity: 'info',
      title: 'Notas pendentes sem valor Real confirmado',
      message: `O PDV possui ${formatBrlDiagnostic(sysPendentes)} em Notas Pendentes. Confirme ou ajuste o valor na aba Espelho RelConferencia.`
    });
  }

  if (relConfFile && relConfFile.summary?.parsedCategoryCount === 0) {
    validationWarnings.push({
      code: 'summary_file_warning',
      severity: 'warning',
      title: 'RelConferencia sem categorias lidas',
      message: `A planilha ${relConfFile.fileName || 'RelConferencia.xlsx'} foi reconhecida, mas não trouxe linhas de Receita válidas.`
    });
  }

  for (const dup of duplicateFiles) {
    validationWarnings.push({
      code: 'duplicate_file_ignored',
      severity: 'error',
      title: `Arquivo duplicado ignorado (${dup.fileName})`,
      message: `O arquivo "${dup.fileName}" é cópia idêntica de "${dup.duplicateOfFileName}" (${dup.rowsCount} registro(s), ${formatBrlDiagnostic(dup.amountCents)}) e foi bloqueado automaticamente para não dobrar os valores reais. Remova a cópia excedente nos arquivos enviados.`
    });
  }

  if (overlappingIgnoredCount > 0) {
    const fileListStr = overlappingSourceFiles.length > 0 ? overlappingSourceFiles.join(', ') : 'arquivos repetidos';
    validationWarnings.push({
      code: 'overlapping_transactions_ignored',
      severity: 'warning',
      title: `${overlappingIgnoredCount} lançamento(s) sobreposto(s) entre arquivos descartado(s)`,
      message: `Foram detectados ${overlappingIgnoredCount} recebimento(s) repetido(s) (${formatBrlDiagnostic(overlappingIgnoredCents)}) presentes em mais de um relatório (${fileListStr}). Apenas a primeira ocorrência de cada transação foi mantida na data.`
    });
  }

  if (utcCutoffIsolationStats && utcCutoffIsolationStats.isolatedCount > 0) {
    const terms = Array.isArray(utcCutoffIsolationStats.isolatedTerminals) ? utcCutoffIsolationStats.isolatedTerminals : [];
    const termStr = terms.map((t) => `PDC ${t}`).join(', ') || 'Maquininha C6 Pay';
    validationWarnings.push({
      code: 'c6pay_utc_cutoff_isolated',
      severity: 'info',
      title: `${utcCutoffIsolationStats.isolatedCount} lançamento(s) C6 Pay >= 21h de ontem isolado(s) (${termStr})`,
      message: `A(s) maquininha(s) ${termStr} vira(m) a data para o dia seguinte às 21h00 BRT (horário UTC) nos relatórios multi-dias da C6 Pay. ${utcCutoffIsolationStats.isolatedCount} venda(s) (${formatBrlDiagnostic(utcCutoffIsolationStats.isolatedCents)}) carimbadas com ${refBr} eram da noite anterior e foram movidas para Outras Datas.`
    });
  }

  const digitalSysTotal = Number(sysCartao || 0) + Number(sysPix || 0);
  const digitalRealTotal = Number(realCartaoCents || 0) + Number(realPixCents || 0);
  const digitalSurplusCents = digitalRealTotal - digitalSysTotal;
  if (
    periodSpec.hasSystemPeriodAnchor &&
    digitalSysTotal > 0 &&
    digitalSurplusCents >= 50000 &&
    digitalRealTotal > Math.round(digitalSysTotal * 1.35)
  ) {
    validationWarnings.push({
      code: 'bank_system_surplus_anomaly',
      severity: 'error',
      title: `Sobra digital atípica (+${formatBrlDiagnostic(digitalSurplusCents)} acima do PDV)`,
      message: `Os bancos e maquininhas somam ${formatBrlDiagnostic(digitalRealTotal)} contra ${formatBrlDiagnostic(digitalSysTotal)} no PDV em ${refBr}. Verifique se algum relatório foi exportado da loja errada, de outro período ou com lançamentos repetidos.`
    });
  }

  if (
    txtFile &&
    (txtSum.vendasNoGeralCents || 0) === 0 &&
    (txtSum.fundoCaixaCents || 0) === 0 &&
    (txtSum.saidasTotalCents || 0) === 0 &&
    (txtSum.saldoDinheiroCents || 0) === 0 &&
    (txtSum.notaPendenteCents || 0) === 0 &&
    !(txtSum.pendingDebtors?.length > 0)
  ) {
    validationWarnings.push({
      code: 'summary_file_warning',
      severity: 'warning',
      title: 'Fita Mov.Caixa (.txt) sem totais financeiros',
      message: `O arquivo ${txtFile.fileName || 'Mov.Caixa.txt'} não trouxe totais financeiros reconhecíveis.`
    });
  }

  for (const qf of quarantinedSystemFiles || []) {
    const detailParts = [];
    if (qf.pendingCents > 0) {
      detailParts.push(
        `Notas Pendentes: ${formatBrlDiagnostic(qf.pendingCents)}${qf.pendingCount > 0 ? ` (${qf.pendingCount} cliente(s))` : ''}`
      );
    }
    if (qf.sangriaCents > 0) {
      detailParts.push(`Sangria: ${formatBrlDiagnostic(qf.sangriaCents)}`);
    }
    validationWarnings.push({
      code: 'wrong_day_system_file',
      severity: 'error',
      title: `Arquivo do PDV de outra data bloqueado (${qf.fileName} — ${qf.periodBr})`,
      message: `O arquivo "${qf.fileName}" pertence ao fechamento de ${qf.periodBr}${detailParts.length ? ` (${detailParts.join(' • ')})` : ''}, mas este caixa é de ${refBr}. Seus dados foram isolados automaticamente para não misturar Pendentes, Sangrias ou Saldos de outro dia.`
    });
  }

  // Validações cruzadas de integridade financeira entre os relatórios ativos do mesmo dia
  const pdvPendCents = pdvFile ? Number(pdvTotals.pendente || 0) : null;
  const relSys = relConfFile?.summary?.systemRows || {};
  const relPendCents = relSys.pendentes !== undefined ? Number(relSys.pendentes) : null;
  const cegoCtrlRows = Array.isArray(summaryTxtFile?.summary?.controleRows)
    ? summaryTxtFile.summary.controleRows
    : [];
  const cegoPendRow = cegoCtrlRows.find((r) => /\bPENDENTE\b/i.test(String(r?.method || '')));
  const cegoPendCents =
    summaryTxtFile?.summary?.pendentesCents !== undefined && summaryTxtFile?.summary?.pendentesCents > 0
      ? Number(summaryTxtFile.summary.pendentesCents)
      : cegoPendRow
        ? Number(cegoPendRow.sistemaCents || 0)
        : null;
  const txtPendDebtors = Array.isArray(txtSum?.pendingDebtors) ? txtSum.pendingDebtors : [];
  const txtDebtorsSumCents = txtPendDebtors.reduce((s, d) => s + Number(d?.amountCents || 0), 0);
  const txtNotaPendenteCents = Number(txtSum?.notaPendenteCents || 0);
  const effectiveTxtPendCents = txtFile
    ? (txtDebtorsSumCents > 0 ? txtDebtorsSumCents : txtNotaPendenteCents)
    : null;

  const origPdvPendCents =
    basePendentesCents !== null && basePendentesCents !== undefined
      ? Number(basePendentesCents)
      : (pdvPendCents !== null ? pdvPendCents : Number(sysPendentes || 0));

  if (effectiveTxtPendCents !== null && (sysPendentes > 0 || origPdvPendCents > 0)) {
    if (Math.abs(effectiveTxtPendCents - origPdvPendCents) <= 5) {
      if (reclassifiedPendDeltaCents !== 0) {
        const sign = reclassifiedPendDeltaCents > 0 ? '+' : '-';
        validationWarnings.push({
          code: 'pending_totals_adjusted',
          severity: 'info',
          title: `Notas Pendentes ajustadas (${sign}${formatBrlDiagnostic(reclassifiedPendDeltaCents)} manual) • Base PDV bate com TXT`,
          message: `O total original do PDV (${formatBrlDiagnostic(origPdvPendCents)}) bate 100% com a Fita TXT (${formatBrlDiagnostic(effectiveTxtPendCents)}). O total atual de ${formatBrlDiagnostic(sysPendentes)} reflete os ajustes manuais aplicados neste fechamento.`
        });
      }
    } else {
      validationWarnings.push({
        code: 'pending_totals_mismatch',
        severity: 'error',
        title: `Divergência em Notas Pendentes: PDV (${formatBrlDiagnostic(origPdvPendCents)}) × TXT (${formatBrlDiagnostic(effectiveTxtPendCents)})`,
        message: `A soma das Notas Pendentes no Fechamento TXT (${formatBrlDiagnostic(effectiveTxtPendCents)} em ${txtPendDebtors.length} cliente(s)) difere do total original de Pendentes do PDV (${formatBrlDiagnostic(origPdvPendCents)}) em ${formatBrlDiagnostic(Math.abs(effectiveTxtPendCents - origPdvPendCents))}. Verifique se o arquivo TXT corresponde ao mesmo turno.`
      });
    }
  } else if (pdvPendCents !== null && relPendCents !== null && Math.abs(pdvPendCents - relPendCents) > 5) {
    validationWarnings.push({
      code: 'pending_totals_mismatch',
      severity: 'error',
      title: `Divergência em Pendentes: PlanilhaRecebimento (${formatBrlDiagnostic(pdvPendCents)}) × RelConferencia (${formatBrlDiagnostic(relPendCents)})`,
      message: `O total de Notas Pendentes na PlanilhaRecebimento (${formatBrlDiagnostic(pdvPendCents)}) difere do RelConferencia (${formatBrlDiagnostic(relPendCents)}).`
    });
  }

  if (txtFile && summaryTxtFile) {
    const txtClosingSangria = Number(outflowClassification?.sangriaFechamentoCents || 0);
    const cegoCashInformed = Number(outflowClassification?.caixaCegoDinheiro?.informadoCents || 0);
    if (txtClosingSangria > 0 && cegoCashInformed > 0 && Math.abs(txtClosingSangria - cegoCashInformed) > 5) {
      validationWarnings.push({
        code: 'cash_drawer_cross_mismatch',
        severity: 'warning',
        title: `Divergência de Sangria: Fechamento TXT (${formatBrlDiagnostic(txtClosingSangria)}) × Caixa Cego (${formatBrlDiagnostic(cegoCashInformed)})`,
        message: `A retirada final (SANGRIA CX. RET) no Fechamento TXT é ${formatBrlDiagnostic(txtClosingSangria)}, mas o valor informado em DINHEIRO no Caixa Cego é ${formatBrlDiagnostic(cegoCashInformed)}.`
      });
    }
  }

  if (pdvFile && relConfFile) {
    if (relSys.cartao !== undefined && Math.abs(Number(pdvTotals.cartao || 0) - Number(relSys.cartao)) > 5) {
      const pdvHigher = Number(pdvTotals.cartao || 0) > Number(relSys.cartao);
      validationWarnings.push({
        code: 'digital_system_cross_mismatch',
        severity: pdvHigher ? 'info' : 'warning',
        title: pdvHigher
          ? `Divergência PDV em Cartão corrigida pelo analítico: Planilha (${formatBrlDiagnostic(pdvTotals.cartao)}) × RelConferencia (${formatBrlDiagnostic(relSys.cartao)})`
          : `Divergência PDV em Cartão: Planilha (${formatBrlDiagnostic(pdvTotals.cartao)}) × RelConferencia (${formatBrlDiagnostic(relSys.cartao)})`,
        message: pdvHigher
          ? `A planilha analítica (vendas_do_dia) registrou ${formatBrlDiagnostic(pdvTotals.cartao)} em Cartão (+${formatBrlDiagnostic(Number(pdvTotals.cartao || 0) - Number(relSys.cartao))} acima do resumo RelConferencia de ${formatBrlDiagnostic(relSys.cartao)}), situação comum quando o resumo do ERP omite sub-formas como "CARTAO CREDITO" no Delivery. O Espelho adotou ${formatBrlDiagnostic(pdvTotals.cartao)} para evitar falsa sobra.`
          : `A soma de vendas em Cartão na PlanilhaRecebimento (${formatBrlDiagnostic(pdvTotals.cartao)}) difere do RelConferencia (${formatBrlDiagnostic(relSys.cartao)}).`
      });
    }
    if (relSys.pix !== undefined && Math.abs(Number(pdvTotals.pix || 0) - Number(relSys.pix)) > 5) {
      const pdvHigherPix = Number(pdvTotals.pix || 0) > Number(relSys.pix);
      validationWarnings.push({
        code: 'digital_system_cross_mismatch',
        severity: pdvHigherPix ? 'info' : 'warning',
        title: pdvHigherPix
          ? `Divergência PDV em PIX corrigida pelo analítico: Planilha (${formatBrlDiagnostic(pdvTotals.pix)}) × RelConferencia (${formatBrlDiagnostic(relSys.pix)})`
          : `Divergência PDV em PIX: Planilha (${formatBrlDiagnostic(pdvTotals.pix)}) × RelConferencia (${formatBrlDiagnostic(relSys.pix)})`,
        message: pdvHigherPix
          ? `A planilha analítica (vendas_do_dia) registrou ${formatBrlDiagnostic(pdvTotals.pix)} em PIX (+${formatBrlDiagnostic(Number(pdvTotals.pix || 0) - Number(relSys.pix))} acima do resumo RelConferencia de ${formatBrlDiagnostic(relSys.pix)}). O Espelho adotou o total analítico (${formatBrlDiagnostic(pdvTotals.pix)}) para evitar falsa sobra.`
          : `A soma de vendas em PIX na PlanilhaRecebimento (${formatBrlDiagnostic(pdvTotals.pix)}) difere do RelConferencia (${formatBrlDiagnostic(relSys.pix)}).`
      });
    }
  }

  for (const ctrl of cegoCtrlRows) {
    const meth = String(ctrl?.method || '').trim().toUpperCase();
    if (!meth || meth.includes('DINHEIRO')) continue;
    const ctrlDiff = Number(ctrl?.diffCents || 0);
    if (Math.abs(ctrlDiff) >= 100) {
      validationWarnings.push({
        code: 'blind_close_control_diff',
        severity: 'warning',
        title: `Caixa Cego CONTROLE divergiu em ${meth} (${ctrlDiff < 0 ? '-' : '+'}${formatBrlDiagnostic(Math.abs(ctrlDiff))})`,
        message: `Na conferência cega (.txt), o operador informou ${formatBrlDiagnostic(ctrl.informadoCents)} contra ${formatBrlDiagnostic(ctrl.sistemaCents)} do sistema em ${meth}.`
      });
    }
  }

  if (
    pixComposition?.pagoOnlineEmbeddedInPix &&
    ofxFiles.length > 0 &&
    Number(sysPix || 0) - Number(realPixCents || 0) >= Number(pixComposition.pagoOnlinePixCents || 0) - 500
  ) {
    validationWarnings.push({
      code: 'pago_online_embedded_in_pix',
      severity: 'warning',
      title: `PAGO ONLINE PIX (${formatBrlDiagnostic(pixComposition.pagoOnlinePixCents)}) embutido na linha PIX`,
      message: `A RelConferencia zerou "Pago Online" (R$ 0,00) e somou os ${formatBrlDiagnostic(pixComposition.pagoOnlinePixCents)} de GastroFood Pago Online dentro do total de PIX. Se esses pedidos caem por repasse consolidado/carteira e não PIX unitário no OFX, explicam a diferença em PIX.`
    });
  }

  const overnightSugs = (suggestions || []).filter((s) => s && s.reasonType === 'next_day_bank_delay');
  if (overnightSugs.length > 0) {
    const overnightSum = overnightSugs.reduce((acc, s) => acc + Number(s.amountCents || 0), 0);
    validationWarnings.push({
      code: 'overnight_bank_delay_detected',
      severity: 'warning',
      title: `${overnightSugs.length} possível(is) lançamento(s) de madrugada D+1 (${formatBrlDiagnostic(overnightSum)})`,
      message: `O banco registrou ${overnightSugs.length} entrada(s) após a meia-noite antes da abertura (${formatSecAsHHMM(businessOpenHourSec)}) pertencente(s) provavelmente a vendas de ${refBr} contabilizadas na data seguinte. Confira e aceite na aba Sugestões / PIX.`
    });
  }

  // Detecta se extrato OFX encerrou mais cedo que as últimas faltas PIX do dia (sem trazer dados de madrugada D+1)
  if (periodSpec.hasSystemPeriodAnchor && Array.isArray(ofxFiles) && ofxFiles.length > 0) {
    let maxOfxSecInEndDate = -1;
    let hasNextDayOfxMadrugada = false;
    for (const f of ofxFiles) {
      for (const r of f?.rows || []) {
        if (r?.dateStr === periodSpec.targetEndDate && Number.isFinite(Number(r.secondsOfDay))) {
          const sec = Number(r.secondsOfDay);
          if (sec > maxOfxSecInEndDate) maxOfxSecInEndDate = sec;
        }
        if (r?.dateStr === periodSpec.nextDayAfterEnd && Number(r.secondsOfDay || 0) < rolloverWindowSec) {
          hasNextDayOfxMadrugada = true;
        }
      }
    }
    const missingPixAfterOfx = (missingInBank || []).filter(
      (m) =>
        m.category === 'pix' &&
        m.dateStr === periodSpec.targetEndDate &&
        maxOfxSecInEndDate >= 0 &&
        Number(m.secondsOfDay || 0) > maxOfxSecInEndDate + 15 * 60
    );
    if (!hasNextDayOfxMadrugada && missingPixAfterOfx.length > 0 && overnightSugs.length === 0) {
      const missingAfterSum = missingPixAfterOfx.reduce((acc, m) => acc + Number(m.amountCents || 0), 0);
      const lastSaleTime = missingPixAfterOfx
        .slice()
        .sort((a, b) => Number(b.secondsOfDay || 0) - Number(a.secondsOfDay || 0))[0]?.timeStr || '-';
      validationWarnings.push({
        code: 'ofx_truncated_before_closing',
        severity: 'warning',
        title: `Extrato OFX termina antes das últimas vendas PIX (${formatSecAsHHMM(maxOfxSecInEndDate)} vs ${lastSaleTime})`,
        message: `O extrato OFX enviado vai até ${formatSecAsHHMM(maxOfxSecInEndDate)} de ${formatIsoShortBr(periodSpec.targetEndDate)} e não inclui lançamentos de ${formatIsoShortBr(periodSpec.nextDayAfterEnd)} madrugada. Existem ${missingPixAfterOfx.length} venda(s) PIX em aberto (${formatBrlDiagnostic(missingAfterSum)}) após esse horário; re-exporte o OFX incluindo a madrugada seguinte para detectar compensações tardias.`
      });
    }
  }

  return {
    targetStartDate: periodSpec.targetStartDate,
    targetEndDate: periodSpec.targetEndDate,
    hasSystemPeriodAnchor: periodSpec.hasSystemPeriodAnchor,
    anchorSourceType: periodSpec.anchorSourceType,
    totalOutOfPeriodCount: outOfPeriodItems.length,
    outOfPeriodPixCount,
    outOfPeriodPixCents,
    outOfPeriodCardCount,
    outOfPeriodCardCents,
    outOfPeriodOtherCount,
    datesBreakdown,
    sourcePeriodStats,
    quarantinedSystemFiles,
    duplicateFiles,
    overlappingIgnoredCount,
    overlappingIgnoredCents,
    integrityChecks: {
      pdvPendentesCents: pdvPendCents,
      relConfPendentesCents: relPendCents,
      caixaCegoPendentesCents: cegoPendCents,
      txtPendentesCents: effectiveTxtPendCents,
      txtDebtorsSumCents: txtFile ? txtDebtorsSumCents : null,
      txtDebtorsCount: txtFile ? txtPendDebtors.length : 0,
      pendentesMatchAcrossReports:
        (effectiveTxtPendCents === null || Math.abs(effectiveTxtPendCents - origPdvPendCents) <= 5) &&
        (pdvPendCents === null || relPendCents === null || Math.abs(pdvPendCents - relPendCents) <= 5)
    },
    validationWarnings
  };
}

/**
 * Consolida saídas e entradas manuais justificadas (ex.: compras/vales não lançados no PDV).
 */
export function summarizeManualCashAdjustments(manualInputs = {}) {
  const rawList = Array.isArray(manualInputs?.manualCashAdjustments)
    ? manualInputs.manualCashAdjustments
    : [];
  const adjustments = [];
  const outflowDetails = [];
  let manualOutflowsCents = 0;
  let manualInflowsCents = 0;

  for (let i = 0; i < rawList.length; i++) {
    const entry = rawList[i];
    if (!entry || typeof entry !== 'object') continue;
    const amountCents = Math.round(Number(entry.amountCents || 0));
    if (!Number.isFinite(amountCents) || amountCents <= 0) continue;

    const direction = entry.direction === 'inflow' ? 'inflow' : 'outflow';
    const description = String(entry.description || '').trim() || 'Justificativa manual';
    const operator = String(entry.operator || '').trim();
    const normalized = {
      id: String(entry.id || `manual_adj_${i}`),
      direction,
      description,
      amountCents,
      ...(operator ? { operator } : {}),
      ...(entry.createdAt ? { createdAt: String(entry.createdAt) } : {})
    };
    adjustments.push(normalized);

    if (direction === 'inflow') {
      manualInflowsCents += amountCents;
    } else {
      manualOutflowsCents += amountCents;
      outflowDetails.push({
        label: operator ? `${description} (${operator}) [Justificativa]` : `${description} [Justificativa]`,
        amountCents,
        isSangria: false,
        isManualAdjustment: true,
        direction: 'outflow',
        ...(operator ? { operator } : {})
      });
    }
  }

  return {
    adjustments,
    manualOutflowsCents,
    manualInflowsCents,
    outflowDetails
  };
}

/**
 * Motor determinístico "Fórmula 1" de conciliação financeira multi-arquivos em centavos inteiros.
 */
export function runCashReconciliation({
  parsedFiles = [],
  rulesConfig = DEFAULT_FORMULA_CONFIG,
  manualInputs = {},
  manualResolutions = [],
  companyRoutineProfile = null,
  previousSessions = [],
  previousSessionContext = null
}) {
  const cfg = { ...DEFAULT_FORMULA_CONFIG, ...(rulesConfig || {}) };
  const terminalNicknames = cfg.terminalNicknames || {};
  const tol = Number.isFinite(cfg.amountToleranceCents) ? cfg.amountToleranceCents : 1;
  const rawInputs = buildNormalizedInputs(parsedFiles);
  const {
    ofxFiles,
    redeFiles,
    c6PayFiles,
    duplicateFiles = []
  } = rawInputs;
  const nextId = createIdGenerator();
  const businessOpenHourSec = Number.isFinite(cfg.businessOpenHourSec)
    ? Math.max(0, Math.min(23 * 3600 + 59 * 60, Math.round(cfg.businessOpenHourSec)))
    : 8 * 3600;
  const businessCloseHourSec = Number.isFinite(cfg.businessCloseHourSec)
    ? Math.max(0, Math.min(24 * 3600, Math.round(cfg.businessCloseHourSec)))
    : 23 * 3600 + 59 * 60;
  const rolloverWindowSec = resolveOperationalRolloverCutoffSec({
    businessOpenHourSec,
    midnightRolloverSec: cfg.midnightRolloverSec
  });
  const periodSpec = resolveTargetClosingPeriod({
    pdvFile: rawInputs.pdvFile,
    relConfFile: rawInputs.relConfFile,
    txtFile: rawInputs.txtFile,
    summaryTxtFile: rawInputs.summaryTxtFile,
    soldItemsFile: rawInputs.soldItemsFile,
    cancelledFile: rawInputs.cancelledFile,
    discountsFile: rawInputs.discountsFile,
    redeFiles,
    c6PayFiles,
    ofxFiles,
    businessOpenHourSec,
    businessCloseHourSec
  });
  const {
    pdvFile,
    relConfFile,
    txtFile,
    summaryTxtFile,
    soldItemsFile,
    cancelledFile,
    discountsFile,
    quarantinedSystemFiles
  } = sanitizeSystemFilesForTargetPeriod({
    periodSpec,
    rolloverWindowSec,
    pdvFile: rawInputs.pdvFile,
    relConfFile: rawInputs.relConfFile,
    txtFile: rawInputs.txtFile,
    summaryTxtFile: rawInputs.summaryTxtFile,
    soldItemsFile: rawInputs.soldItemsFile,
    cancelledFile: rawInputs.cancelledFile,
    discountsFile: rawInputs.discountsFile
  });
  const lateEveningCutoffSec =
    periodSpec.hasSystemPeriodAnchor && periodSpec.latestSystemSec >= 18 * 3600
      ? Math.max(18 * 3600, periodSpec.latestSystemSec - 5 * 3600)
      : 18 * 3600;
  const postCloseDelayWindowSec = Math.max(cfg.exactMatchWindowSec, 6 * 3600);

  // 1. Itens de Sistema (PDV)
  const systemItems = [];
  const pdvTotals = {
    dinheiro: 0,
    pix: 0,
    cartao: 0,
    pendente: 0,
    ifood: 0,
    ticket: 0,
    consumoInterno: 0,
    semBandeira: 0,
    outros: 0
  };
  let cardSysCount = 0;
  let pagtoNpPixCents = 0;
  let pagoOnlinePixCents = 0;
  let regularPixCents = 0;
  let mesaPdvSalesCents = 0;

  for (const [idx, row] of (pdvFile?.rows || []).entries()) {
    let cat = row.category || 'outros';
    let subType = row.subType || cat;
    // Auto-cura em tempo de execução de sessões já salvas (ex.: TICKET / VOUCHER salvo anteriormente como 'outros')
    if (cat === 'outros' && subType !== 'consumo_interno' && subType !== 'sem_bandeira') {
      const rawForma = row.formaPagto || row.paymentMethodRaw || row.methodRaw || '';
      const rawAdmin = row.administradora || '';
      const rawDesc = row.description || '';
      if (rawForma || rawAdmin || rawDesc) {
        const healed = normalizePdvPayment(rawForma || rawDesc, rawAdmin, cfg);
        if (healed.category && healed.category !== 'outros') {
          cat = healed.category;
          subType = healed.subType || healed.category;
        }
      }
    }
    const isPendingSettlement = normalizeAsciiUpper(row.modulo || '').includes('PAGTO NP');
    const modUpperPdv = normalizeAsciiUpper(row.modulo || '');
    if (cat === 'dinheiro') pdvTotals.dinheiro += row.amountCents;
    else if (cat === 'pix') {
      pdvTotals.pix += row.amountCents;
      if (isPendingSettlement) pagtoNpPixCents += row.amountCents;
      else if (subType === 'pago_online_pix') pagoOnlinePixCents += row.amountCents;
      else regularPixCents += row.amountCents;
    } else if (cat === 'cartao') pdvTotals.cartao += row.amountCents;
    else if (cat === 'pendente') pdvTotals.pendente += row.amountCents;
    else if (cat === 'ifood') pdvTotals.ifood += row.amountCents;
    else if (cat === 'ticket') pdvTotals.ticket += row.amountCents;
    else if (subType === 'consumo_interno') pdvTotals.consumoInterno += row.amountCents;
    else if (subType === 'sem_bandeira') pdvTotals.semBandeira += row.amountCents;
    else pdvTotals.outros += row.amountCents;

    if (modUpperPdv.includes('MESA')) {
      mesaPdvSalesCents += Number(row.amountCents || 0);
    }

    if (row.amountCents > 0) {
      if (cat === 'cartao') cardSysCount += 1;
      systemItems.push({
        id: nextId('sys', ['pdv', row.dateStr, row.timeStr, row.amountCents, row.numero, row.administradora || row.formaPagto]),
        side: 'system',
        source: 'pdv',
        category: cat,
        subCategory: isPendingSettlement ? 'pagto_np' : subType,
        amountCents: row.amountCents,
        netAmountCents: row.amountCents,
        feeCents: 0,
        dateStr: row.dateStr,
        timeStr: row.timeStr,
        secondsOfDay: row.secondsOfDay,
        referenceCode: row.numero,
        description: `${row.modulo || ''} ${row.numero || ''} • ${row.administradora || row.formaPagto}`.trim(),
        terminalName: row.nomeMaquina || row.origem || '',
        operatorName: row.operador || '',
        metadata: {
          origem: row.origem,
          modulo: row.modulo,
          turno: row.turno || '',
          formaPagto: row.formaPagto,
          administradora: row.administradora,
          recebidoEmBranco: Boolean(row.recebidoEmBranco),
          changeCents: row.changeCents || 0,
          descontoCasaCents: row.descontoCasaCents || 0,
          isPendingSettlement,
          sourceFileId: pdvFile?.sourceFileId || '',
          sourceFileName: pdvFile?.fileName || 'vendas_do_dia.xlsx',
          sourceFileType: pdvFile?.fileType || 'pdv_vendas',
          sourceRowIndex: Number(row.rowIndex ?? (idx + 1)),
          rawDateStr: row.dateStr || '',
          rawTimeStr: row.timeStr || ''
        }
      });
    }
  }

  // Vincular itens vendidos aos lançamentos do PDV antes dos filtros/clones de faltas e vínculos
  if (soldItemsFile?.rows?.length) {
    const orderDetailsBySystemId = linkSoldItemsToPdvOperations({
      systemItems,
      soldItems: soldItemsFile.rows,
      pdvRows: pdvFile?.rows || []
    });
    for (const sys of systemItems) {
      if (orderDetailsBySystemId[sys.id]) {
        sys.metadata = { ...(sys.metadata || {}), orderDetail: orderDetailsBySystemId[sys.id] };
      }
    }
  }

  // Vincular clientes devedores do fechamento TXT aos lançamentos "Pendentes" e quitações "PAGTO NP" do PDV pelo valor exato
  const pendingDebtorsList = txtFile?.summary?.pendingDebtors || [];
  if (pendingDebtorsList.length > 0) {
    const debtorsBySystemId = linkPendingDebtorsToSystemItems({
      systemItems,
      pendingDebtors: pendingDebtorsList
    });
    for (const sys of systemItems) {
      if (debtorsBySystemId[sys.id]) {
        sys.metadata = { ...(sys.metadata || {}), ...debtorsBySystemId[sys.id] };
      }
    }
  }
  const receivedPendingList = txtFile?.summary?.receivedPendingPayments || [];
  if (receivedPendingList.length > 0) {
    for (const sys of systemItems) {
      if (!sys.metadata?.isPendingSettlement) continue;
      const matches = receivedPendingList.filter((rp) => Number(rp?.amountCents || 0) === sys.amountCents);
      if (matches.length === 1) {
        sys.metadata = {
          ...(sys.metadata || {}),
          debtorName: matches[0].debtor,
          debtorMatchType: 'pending_settlement'
        };
      } else if (matches.length > 1) {
        sys.metadata = {
          ...(sys.metadata || {}),
          debtorCandidates: matches.map((m) => m.debtor),
          debtorMatchType: 'ambiguous_settlement'
        };
      }
    }
  }

  // 2. Itens Reais (OFX + Rede + C6Pay) filtrados estritamente ao período do caixa + deduplicação C6Pay PIX × OFX C6
  const ofxPixItems = [];
  const nonPdvItems = [];
  const debitAuditItems = [];
  const outOfPeriodItems = [];
  const deferredRolloverCandidates = [];
  const sourcePeriodStats = [];
  const seenCrossFileTxKeys = new Map();
  let nextCrossFileIdx = 0;
  let overlappingIgnoredCount = 0;
  let overlappingIgnoredCents = 0;
  const overlappingFileNames = new Set();

  const checkCrossFileDuplicate = (fileIdx, fileKeyCounts, baseTxKey, fileStat, amountCents, isPositiveValid) => {
    const occ = (fileKeyCounts.get(baseTxKey) || 0) + 1;
    fileKeyCounts.set(baseTxKey, occ);
    const crossKey = `${baseTxKey}#${occ}`;
    const ownerIdx = seenCrossFileTxKeys.get(crossKey);
    if (ownerIdx !== undefined && ownerIdx !== fileIdx) {
      fileStat.duplicateTransactionsCount += 1;
      if (isPositiveValid && amountCents > 0) {
        fileStat.duplicateTransactionsCents += amountCents;
        overlappingIgnoredCount += 1;
        overlappingIgnoredCents += amountCents;
        overlappingFileNames.add(fileStat.fileName);
      }
      return true;
    }
    if (ownerIdx === undefined) {
      seenCrossFileTxKeys.set(crossKey, fileIdx);
    }
    return false;
  };

  for (const f of ofxFiles) {
    const currentFileIdx = nextCrossFileIdx++;
    const fileKeyCounts = new Map();
    const fileSum = f.summary || {};
    const fileStat = createSourcePeriodStat(f, 'extrato_ofx');
    sourcePeriodStats.push(fileStat);
    const ofxHasGranularTimes = (f.rows || []).some((r) => (r?.secondsOfDay || 0) > 0);
    for (const row of (f.rows || [])) {
      fileStat.totalRows += 1;
      const bankKey = row.bankKey || fileSum.bankKey || '';
      const bankCode = row.bankCode || fileSum.bankCode || '';
      const bankLabel = row.bankLabel || fileSum.bankLabel || row.bankName || 'Banco OFX';
      const acctLast4 = row.acctLast4 || fileSum.acctLast4 || '';
      const hasRawOfxClassifierInput = Boolean(row.memo || row.refnum);
      const liveOfxClass =
        row.isCredit !== false &&
        Number(row.amountCents || 0) > 0 &&
        row.ofxClass !== 'debito_saida' &&
        hasRawOfxClassifierInput
          ? classifyOfxCredit(row.memo || row.description || '', row.refnum || '', row.amountCents, cfg)
          : row.ofxClass;
      const terminalName = acctLast4 ? `${bankLabel} ••••${acctLast4}` : bankLabel;
      const base = {
        id: nextId('real_ofx', [row.source || 'ofx', row.fitid || row.refnum, row.dateStr, row.timeStr, row.amountCents, row.memo]),
        side: 'real',
        source: row.source || 'ofx',
        category: liveOfxClass === 'pix_cliente' ? 'pix' : 'nao_pdv',
        subCategory: liveOfxClass,
        amountCents: row.amountCents,
        netAmountCents: row.amountCents,
        feeCents: 0,
        dateStr: row.dateStr,
        timeStr: row.timeStr,
        secondsOfDay: row.secondsOfDay,
        referenceCode: row.refnum || row.fitid || '',
        description: row.memo || 'Lançamento OFX',
        terminalName,
        operatorName: '',
        metadata: {
          fitid: row.fitid,
          bankId: row.bankId,
          acctId: row.acctId,
          ofxClass: liveOfxClass,
          bankKey,
          bankCode,
          bankLabel,
          acctLast4,
          sourceFileId: f?.sourceFileId || '',
          sourceFileName: f?.fileName || 'extrato_ofx',
          sourceFileType: f?.fileType || 'extrato_ofx',
          sourceRowIndex: Number(row.rowIndex ?? fileStat.totalRows),
          rawDateStr: row.dateStr || '',
          rawTimeStr: row.timeStr || '',
          sourceOriginalPeriodStart: fileStat.originalPeriodStart || '',
          sourceOriginalPeriodEnd: fileStat.originalPeriodEnd || ''
        }
      };
      const rowHasTime = row.hasTime !== undefined ? Boolean(row.hasTime) : Boolean(row.timeStr);
      const dateClass = classifyRealIngestionDate(row.dateStr, row.secondsOfDay, periodSpec, rolloverWindowSec, 'ofx', {
        hasTime: rowHasTime,
        fileHasGranularTimes: ofxHasGranularTimes
      });
      if (dateClass === 'out_of_period') {
        recordOutOfPeriodItem(outOfPeriodItems, fileStat, base);
        continue;
      }
      const isValidOfxReceipt = liveOfxClass === 'pix_cliente' || (Boolean(row.isCredit) && row.amountCents > 0);
      const bankScope = bankKey || acctLast4 || bankCode || 'ofx';
      const cleanFitid = String(row.fitid || '').trim();
      const hasStrongFitid = Boolean(cleanFitid && !/^(0+|n\/?a|none|-)$/i.test(cleanFitid));
      const memoNorm = String(row.memo || '').trim().toUpperCase().replace(/\s+/g, ' ').slice(0, 60);
      const ofxBaseKey = hasStrongFitid
        ? `ofx_id|${bankScope}|${row.dateStr || ''}|${row.amountCents}|${cleanFitid}`
        : `ofx_row|${bankScope}|${row.dateStr || ''}|${row.timeStr || ''}|${row.amountCents}|${liveOfxClass || ''}|${memoNorm}`;
      if (checkCrossFileDuplicate(currentFileIdx, fileKeyCounts, ofxBaseKey, fileStat, row.amountCents, isValidOfxReceipt)) {
        continue;
      }
      if (dateClass === 'deferred_rollover') {
        if (liveOfxClass === 'pix_cliente' && row.amountCents > 0) {
          deferredRolloverCandidates.push({ item: base, fileStat, sourceKind: 'ofx', categoryBucket: 'ofx_pix' });
        } else {
          recordOutOfPeriodItem(outOfPeriodItems, fileStat, base);
        }
        continue;
      }
      recordKeptFileStatItem(fileStat, row.amountCents, isValidOfxReceipt);
      if (liveOfxClass === 'pix_cliente') ofxPixItems.push(base);
      else if (liveOfxClass === 'debito_saida') debitAuditItems.push({ ...base, side: 'audit', matchStatus: 'audit_only' });
      else nonPdvItems.push({ ...base, matchStatus: 'ignored_non_pdv' });
    }
  }

  const redeApproved = [];
  const notAuthorizedItems = [];
  for (const f of redeFiles) {
    const currentFileIdx = nextCrossFileIdx++;
    const fileKeyCounts = new Map();
    const fileStat = createSourcePeriodStat(f, 'adquirente_rede');
    sourcePeriodStats.push(fileStat);
    const normalizedRedeRows = normalizeRede12hRows(f.rows || [], {
      pdvRows: systemItems,
      targetEndDate: periodSpec.targetEndDate || ''
    });
    for (const row of normalizedRedeRows) {
      fileStat.totalRows += 1;
      const cleanRedeCode = normalizePosTerminalCode(row.terminalCode || row.idPdc || '');
      const redeNickname = resolvePosNicknameFromMap(terminalNicknames, cleanRedeCode);
      const rawRedeTimeStr = String(row.rawTimeStr || row.timeStr || '');
      const rawRedeSec = row.rawSecondsOfDay !== undefined ? Number(row.rawSecondsOfDay) : Number(row.secondsOfDay || 0);
      const bandUpper = normalizeAsciiUpper(row.bandeira || '');
      const effectiveSubType =
        row.subType === 'credito' &&
        (bandUpper.includes('ALELO') ||
          bandUpper.includes('TICKET') ||
          bandUpper.includes('SODEXO') ||
          bandUpper.includes('PLUXEE') ||
          bandUpper.includes('VOUCHER') ||
          /\bVR\b/.test(bandUpper))
          ? 'voucher'
          : row.subType;
      const item = {
        id: nextId('real_rede', ['rede', row.nsu || row.transactionId, row.dateStr, rawRedeTimeStr, row.amountCents, row.subType]),
        side: 'real',
        source: 'rede',
        category: row.category,
        subCategory: effectiveSubType,
        amountCents: row.amountCents,
        netAmountCents: row.netCents,
        feeCents: row.feeCents || 0,
        dateStr: row.dateStr,
        timeStr: row.timeStr,
        secondsOfDay: row.secondsOfDay,
        rede12hNormalized: Boolean(row.rede12hNormalized),
        referenceCode: row.nsu || row.transactionId || '',
        description: `Rede ${effectiveSubType?.toUpperCase() || ''} ${row.bandeira || ''}`.trim(),
        terminalName: formatPosTerminalDisplay({
          code: cleanRedeCode,
          nickname: redeNickname,
          acquirer: 'rede',
          fallback: row.terminalCode || 'POS Rede'
        }),
        operatorName: '',
        metadata: {
          statusRaw: row.statusRaw,
          bandeira: row.bandeira,
          nsu: row.nsu || '',
          transactionId: row.transactionId || '',
          terminalCode: cleanRedeCode,
          terminalNickname: redeNickname,
          sourceFileId: f?.sourceFileId || '',
          sourceFileName: f?.fileName || 'Relatório Rede',
          sourceFileType: 'adquirente_rede',
          sourceRowIndex: Number(row.rowIndex ?? fileStat.totalRows),
          rawDateStr: row.dateStr || '',
          rawTimeStr: rawRedeTimeStr,
          rawSecondsOfDay: rawRedeSec,
          rede12hNormalized: Boolean(row.rede12hNormalized),
          sourceOriginalPeriodStart: fileStat.originalPeriodStart || '',
          sourceOriginalPeriodEnd: fileStat.originalPeriodEnd || ''
        }
      };
      const dateClass = classifyRealIngestionDate(row.dateStr, row.secondsOfDay, periodSpec, rolloverWindowSec, 'rede');
      if (dateClass === 'out_of_period') {
        if (
          periodSpec.hasSystemPeriodAnchor &&
          row.isApproved &&
          row.amountCents > 0 &&
          row.dateStr === periodSpec.nextDayAfterEnd &&
          (row.secondsOfDay || 0) >= UTC_NIGHT_CUTOFF_SEC
        ) {
          deferredRolloverCandidates.push({
            item,
            fileStat,
            sourceKind: 'rede',
            categoryBucket: 'rede',
            accountingDateShiftCandidate: true
          });
          continue;
        }
        recordOutOfPeriodItem(outOfPeriodItems, fileStat, item);
        continue;
      }
      const refToken = String(row.nsu || row.transactionId || '').trim();
      const redeBaseKey = refToken
        ? `rede_id|${cleanRedeCode}|${row.dateStr || ''}|${rawRedeTimeStr}|${row.amountCents}|${row.subType || ''}|${refToken}`
        : `rede_row|${cleanRedeCode}|${row.dateStr || ''}|${rawRedeTimeStr}|${row.amountCents}|${row.subType || ''}|${String(row.bandeira || '').toUpperCase()}|${row.terminalCode || ''}`;
      if (checkCrossFileDuplicate(currentFileIdx, fileKeyCounts, redeBaseKey, fileStat, row.amountCents, row.isApproved && row.amountCents > 0)) {
        continue;
      }
      if (dateClass === 'deferred_rollover') {
        if (row.isApproved && row.amountCents > 0) {
          deferredRolloverCandidates.push({ item, fileStat, sourceKind: 'rede', categoryBucket: 'rede' });
        } else {
          recordOutOfPeriodItem(outOfPeriodItems, fileStat, item);
        }
        continue;
      }
      recordKeptFileStatItem(fileStat, row.amountCents, row.isApproved && row.amountCents > 0);
      if (row.isApproved && row.amountCents > 0) redeApproved.push(item);
      else notAuthorizedItems.push({ ...item, side: 'audit', matchStatus: 'not_authorized' });
    }
  }

  const c6PayApprovedCards = [];
  const c6PayApprovedPix = [];
  const c6PayFileStatByRealId = new Map();
  for (const f of c6PayFiles) {
    const currentFileIdx = nextCrossFileIdx++;
    const fileKeyCounts = new Map();
    const fileStat = createSourcePeriodStat(f, 'adquirente_c6pay');
    sourcePeriodStats.push(fileStat);
    const c6pHasGranularTimes = (f.rows || []).some((r) => (r?.secondsOfDay || 0) > 0);
    const origC6Start = String(f.summary?.originalPeriodStart || f.periodStart || '').trim();
    const origC6End = String(f.summary?.originalPeriodEnd || f.periodEnd || '').trim();
    const reportSingleDay =
      f.summary?.isSingleDayVirada !== false && origC6Start && origC6Start === origC6End
        ? origC6Start
        : '';
    for (const row of (f.rows || [])) {
      fileStat.totalRows += 1;
      const rowHasTime = row.hasTime !== undefined ? Boolean(row.hasTime) : Boolean(row.timeStr);
      // Somente vendas noturnas (>= 21:00 BRT) carimbadas em D+1 pertencem à virada UTC; horários entre 05:00 e 20:59 pertencem a D+1 real
      const effectiveDateStr = isC6PayUtcNightShiftRow({
        reportSingleDay,
        dateStr: row.dateStr,
        hasTime: rowHasTime,
        secondsOfDay: row.secondsOfDay
      })
        ? reportSingleDay
        : row.dateStr;
      const cleanPdc = normalizePosTerminalCode(row.idPdc || row.terminalCode || '');
      const pdcNickname = resolvePosNicknameFromMap(terminalNicknames, cleanPdc);
      const item = {
        id: nextId('real_c6p', ['c6pay', row.nsu || row.idPdc, effectiveDateStr, row.timeStr, row.amountCents, row.subType]),
        side: 'real',
        source: 'c6pay',
        category: row.category,
        subCategory: row.subType,
        amountCents: row.amountCents,
        netAmountCents: row.netCents,
        feeCents: row.feeCents || 0,
        dateStr: effectiveDateStr,
        timeStr: row.timeStr,
        secondsOfDay: row.secondsOfDay,
        referenceCode: row.nsu || row.idPdc || '',
        description: `C6 Pay ${row.subType?.toUpperCase() || ''} ${row.bandeira || ''}`.trim(),
        terminalName: formatPosTerminalDisplay({
          code: cleanPdc,
          nickname: pdcNickname,
          acquirer: 'c6pay',
          fallback: 'Maquininha C6 Pay'
        }),
        operatorName: '',
        metadata: {
          statusRaw: row.statusRaw,
          bandeira: row.bandeira,
          idPdc: row.idPdc,
          nsu: row.nsu || '',
          terminalCode: cleanPdc,
          terminalNickname: pdcNickname,
          sourceFileId: f?.sourceFileId || '',
          sourceFileName: f?.fileName || 'Relatorio-Vendas-C6Pay_Detalhado.xlsx',
          sourceFileType: 'adquirente_c6pay',
          sourceRowIndex: Number(row.rowIndex ?? fileStat.totalRows),
          rawDateStr: row.dateStr || '',
          rawTimeStr: row.timeStr || '',
          sourceOriginalPeriodStart: fileStat.originalPeriodStart || '',
          sourceOriginalPeriodEnd: fileStat.originalPeriodEnd || '',
          isMultiDaySource: !reportSingleDay
        }
      };
      c6PayFileStatByRealId.set(item.id, fileStat);
      const dateClass = classifyRealIngestionDate(effectiveDateStr, row.secondsOfDay, periodSpec, rolloverWindowSec, 'c6pay', {
        hasTime: rowHasTime,
        fileHasGranularTimes: c6pHasGranularTimes
      });
      if (dateClass === 'out_of_period') {
        if (
          periodSpec.hasSystemPeriodAnchor &&
          row.isApproved &&
          row.amountCents > 0 &&
          effectiveDateStr === periodSpec.nextDayAfterEnd &&
          rowHasTime &&
          (row.secondsOfDay || 0) >= UTC_NIGHT_CUTOFF_SEC
        ) {
          deferredRolloverCandidates.push({
            item,
            fileStat,
            sourceKind: 'c6pay',
            categoryBucket: row.category === 'pix' ? 'c6pay_pix' : 'c6pay_card',
            accountingDateShiftCandidate: true
          });
          continue;
        }
        recordOutOfPeriodItem(outOfPeriodItems, fileStat, item);
        continue;
      }
      const c6RefToken = String(row.nsu || '').trim();
      const c6BaseKey = `c6p|${effectiveDateStr || ''}|${row.timeStr || ''}|${row.amountCents}|${row.subType || ''}|${String(row.bandeira || '').toUpperCase()}|${c6RefToken}|${row.idPdc || ''}`;
      if (checkCrossFileDuplicate(currentFileIdx, fileKeyCounts, c6BaseKey, fileStat, row.amountCents, row.isApproved && row.amountCents > 0)) {
        continue;
      }
      if (dateClass === 'deferred_rollover') {
        if (row.isApproved && row.amountCents > 0) {
          deferredRolloverCandidates.push({
            item,
            fileStat,
            sourceKind: 'c6pay',
            categoryBucket: row.category === 'pix' ? 'c6pay_pix' : 'c6pay_card'
          });
        } else {
          recordOutOfPeriodItem(outOfPeriodItems, fileStat, item);
        }
        continue;
      }
      recordKeptFileStatItem(fileStat, row.amountCents, row.isApproved && row.amountCents > 0);
      if (!row.isApproved) {
        notAuthorizedItems.push({ ...item, side: 'audit', matchStatus: 'not_authorized' });
      } else if (row.amountCents > 0) {
        if (row.category === 'pix') {
          c6PayApprovedPix.push({
            ...item,
            fromSummaryReport: Boolean(f.summary?.isSummaryReport)
          });
        } else {
          c6PayApprovedCards.push(item);
        }
      }
    }
  }

  // Deduplicação C6 Pay PIX × OFX C6
  const ofxDedupPairs = [];
  for (const c6p of c6PayApprovedPix) {
    for (const ofx of ofxPixItems) {
      if (Math.abs(c6p.amountCents - ofx.amountCents) <= tol) {
        const dt = getTimeDiffSec(c6p, ofx);
        if (dt <= cfg.ofxPixDedupWindowSec) {
          ofxDedupPairs.push({ c6p, ofx, dt });
        }
      }
    }
  }
  ofxDedupPairs.sort((a, b) => a.dt - b.dt);

  const usedC6pDedup = new Set();
  const usedOfxDedup = new Set();
  const deduplicatedItems = [];
  for (const pair of ofxDedupPairs) {
    if (usedC6pDedup.has(pair.c6p.id) || usedOfxDedup.has(pair.ofx.id)) continue;
    usedC6pDedup.add(pair.c6p.id);
    usedOfxDedup.add(pair.ofx.id);
    pair.ofx.metadata.linkedC6PayId = pair.c6p.id;
    pair.ofx.description = `${pair.ofx.description} (Confirmado C6 Pay)`;
    deduplicatedItems.push({
      ...pair.c6p,
      matchStatus: 'deduplicated_ofx',
      linkedOfxId: pair.ofx.id,
      matchReason: `PIX C6 Pay já contabilizado no extrato OFX (${pair.dt}s)`
    });
  }

  const c6PayPostCutoffPix = [];
  for (const c of c6PayApprovedPix) {
    if (usedC6pDedup.has(c.id)) continue;
    if (c.fromSummaryReport && ofxFiles.length > 0) {
      deduplicatedItems.push({
        ...c,
        matchStatus: 'deduplicated_ofx',
        matchReason: 'PIX agrupado do C6 Pay Resumido já coberto pelo Extrato OFX'
      });
      continue;
    }
    c6PayPostCutoffPix.push(c);
  }
  let realItems = [...ofxPixItems, ...redeApproved, ...c6PayApprovedCards, ...c6PayPostCutoffPix];

  // Aplicar reclassificações manuais de forma de pagamento no PDV antes do pareamento automático
  const validTargetCats = new Set(['dinheiro', 'cartao', 'pix', 'pendente']);
  const latestTargetBySysId = new Map();
  for (const res of manualResolutions || []) {
    if (res?.action === 'reclassify_system' && res.targetCategory && validTargetCats.has(res.targetCategory)) {
      for (const sid of res.systemIds || []) {
        latestTargetBySysId.set(sid, res.targetCategory);
      }
    }
  }

  const reclassifiedDeltaByCat = {
    dinheiro: 0,
    cartao: 0,
    pix: 0,
    pendente: 0,
    ifood: 0,
    ticket: 0,
    outros: 0
  };
  for (const s of systemItems) {
    const newCat = latestTargetBySysId.get(s.id);
    if (!newCat || newCat === s.category) continue;
    const origCat = s.category;
    reclassifiedDeltaByCat[origCat] = (reclassifiedDeltaByCat[origCat] || 0) - s.amountCents;
    reclassifiedDeltaByCat[newCat] = (reclassifiedDeltaByCat[newCat] || 0) + s.amountCents;
    s.category = newCat;
    s.metadata = {
      ...(s.metadata || {}),
      reclassifiedFrom: origCat,
      reclassifiedTo: newCat
    };
    s.matchReason = `Forma ajustada manualmente de ${origCat.toUpperCase()} para ${newCat.toUpperCase()}`;
  }

  // Aplicar resoluções manuais explícitas antes dos passes automáticos
  const usedSys = new Set();
  const usedReal = new Set();
  const ignoredIds = new Set();
  const rejectedSuggestionIds = new Set();
  const confirmedSuggestionIds = new Set();
  const matchedPairs = [];
  const crossDayDeductedByCat = { pix: 0, cartao: 0 };

  // Pré-passo: aplicar deduções parciais da Agenda Cross-Dias ANTES de manual_link e Passe 3
  for (const res of manualResolutions || []) {
    if (!res || res.action !== 'partial_agenda_deduction' || !res.realIds?.length) continue;
    const deductAmt = Math.max(0, Math.round(Number(res.deductAmountCents || 0)));
    if (deductAmt <= 0) continue;

    for (const cand of deferredRolloverCandidates) {
      if (!cand.admitted && res.realIds.includes(cand.item.id)) {
        cand.admitted = true;
        recordKeptFileStatItem(cand.fileStat, cand.item.amountCents, true);
        realItems.push(cand.item);
      }
    }

    for (const rid of res.realIds) {
      const realObj = realItems.find((r) => r.id === rid && !ignoredIds.has(r.id));
      if (!realObj || Number(realObj.amountCents || 0) <= 0) continue;
      const beforeAmt = Math.round(Number(realObj.amountCents || 0));
      const actualDeduct = Math.min(beforeAmt, deductAmt);
      const afterAmt = beforeAmt - actualDeduct;

      realObj.originalAmountCents = realObj.originalAmountCents ?? beforeAmt;
      realObj.deductedAgendaCents = (realObj.deductedAgendaCents || 0) + actualDeduct;
      if (realObj.category === 'pix' || realObj.category === 'cartao') {
        crossDayDeductedByCat[realObj.category] += actualDeduct;
      }

      if (afterAmt <= 0) {
        ignoredIds.add(realObj.id);
      } else {
        const ratio = afterAmt / Math.max(1, beforeAmt);
        const newFee = Math.round(Number(realObj.feeCents || 0) * ratio);
        realObj.feeCents = newFee;
        if (realObj.netAmountCents !== undefined) {
          realObj.netAmountCents = Math.max(0, afterAmt - newFee);
        }
        realObj.amountCents = afterAmt;
        realObj.metadata = {
          ...(realObj.metadata || {}),
          partialAgendaDeductions: [
            ...((realObj.metadata && realObj.metadata.partialAgendaDeductions) || []),
            {
              deductAmountCents: actualDeduct,
              agendaItemId: res.agendaItemId || null,
              note: res.note || ''
            }
          ]
        };
      }
    }
  }

  for (const res of manualResolutions || []) {
    if (!res) continue;
    if (res.action === 'ignore_item') {
      for (const id of [...(res.systemIds || []), ...(res.realIds || [])]) ignoredIds.add(id);
    } else if (res.action === 'reject_suggestion' && res.suggestionId) {
      rejectedSuggestionIds.add(res.suggestionId);
    } else if (res.action === 'confirm_suggestion' && res.suggestionId) {
      confirmedSuggestionIds.add(res.suggestionId);
    } else if (res.action === 'manual_link' && res.systemIds?.length && res.realIds?.length) {
      for (const cand of deferredRolloverCandidates) {
        if (!cand.admitted && res.realIds.includes(cand.item.id)) {
          cand.admitted = true;
          recordKeptFileStatItem(cand.fileStat, cand.item.amountCents, true);
          realItems.push(cand.item);
        }
      }
      const sysObjs = systemItems.filter(s => res.systemIds.includes(s.id) && !usedSys.has(s.id) && !ignoredIds.has(s.id));
      const realObjs = realItems.filter(r => res.realIds.includes(r.id) && !usedReal.has(r.id) && !ignoredIds.has(r.id));
      if (sysObjs.length === 0 || realObjs.length === 0) continue;
      sysObjs.forEach(s => usedSys.add(s.id));
      realObjs.forEach(r => usedReal.add(r.id));
      const manualNote = typeof res.note === 'string' && res.note.trim() ? res.note.trim() : '';
      matchedPairs.push({
        id: `match_manual_${sysObjs.map(s => s.id).join('_')}`,
        matchType: 'matched_manual',
        reasonType: 'manual_link',
        reasonText: manualNote ? `Vínculo manual (${manualNote})` : 'Vínculo confirmado manualmente pelo conferente',
        systemItems: sysObjs,
        realItems: realObjs,
        amountCents: sysObjs.reduce((s, x) => s + x.amountCents, 0),
        diffCents: realObjs.reduce((s, x) => s + x.amountCents, 0) - sysObjs.reduce((s, x) => s + x.amountCents, 0),
        ...(manualNote ? { note: manualNote } : {})
      });
    }
  }

  // 3. Passe 3 + 3B — Conciliação Exata 1:1 (mesma categoria digital: pix↔pix ou cartao↔cartao, contemplando relógio 12h da Rede)
  const exactCandidates = [];
  for (const sys of systemItems) {
    if (usedSys.has(sys.id) || ignoredIds.has(sys.id)) continue;
    if (sys.category !== 'pix' && sys.category !== 'cartao') continue;

    for (const real of realItems) {
      if (usedReal.has(real.id) || ignoredIds.has(real.id)) continue;
      if (sys.category !== real.category) continue;
      const amtDiff = Math.abs(sys.amountCents - real.amountCents);
      if (amtDiff > tol) continue;
      const { dt, usedRede12hShift } = getEffectiveTimeDiffResult(sys, real);
      if (dt > cfg.exactMatchWindowSec) continue;

      const penalty = getTerminalAffinityPenalty(sys, real);
      const score = amtDiff * 100000 + penalty * 1800 + dt;
      exactCandidates.push({ sys, real, dt, usedRede12hShift, score });
    }
  }

  exactCandidates.sort((a, b) => a.score - b.score);
  for (const cand of exactCandidates) {
    if (usedSys.has(cand.sys.id) || usedReal.has(cand.real.id)) continue;
    if (cand.usedRede12hShift) promoteRedeItemTo24h(cand.real);
    const isRede12h = Boolean(cand.usedRede12hShift || cand.real.rede12hNormalized || cand.real.metadata?.rede12hNormalized);
    usedSys.add(cand.sys.id);
    usedReal.add(cand.real.id);
    matchedPairs.push({
      id: isRede12h
        ? `match_exact_pm_${cand.sys.id}_${cand.real.id}`
        : `match_exact_${cand.sys.id}_${cand.real.id}`,
      matchType: 'matched_exact',
      reasonType: 'exact_1_to_1',
      reasonText: isRede12h
        ? `Bateu 1:1 (Rede 12h→24h • ${cand.dt}s)`
        : `Bateu 1:1 (${cand.dt}s de diferença)`,
      systemItems: [cand.sys],
      realItems: [cand.real],
      amountCents: cand.sys.amountCents
    });
  }

  // 3B.2 / Passe 3C (pos_pix_as_card) — Auto-concilia 1:1 vendas lançadas como Cartão no PDV pagas via PIX na maquininha (Rede / C6 Pay)
  const posPixAsCardCandidates = [];
  for (const sys of systemItems) {
    if (usedSys.has(sys.id) || ignoredIds.has(sys.id)) continue;
    if (sys.category !== 'cartao') continue;

    for (const real of realItems) {
      if (usedReal.has(real.id) || ignoredIds.has(real.id)) continue;
      if (real.category !== 'pix' || (real.source !== 'rede' && real.source !== 'c6pay')) continue;
      const amtDiff = Math.abs(sys.amountCents - real.amountCents);
      if (amtDiff > tol) continue;
      const { dt, usedRede12hShift } = getEffectiveTimeDiffResult(sys, real);
      if (dt > cfg.exactMatchWindowSec) continue;

      const penalty = getTerminalAffinityPenalty(sys, real);
      const score = amtDiff * 100000 + penalty * 1800 + dt;
      posPixAsCardCandidates.push({ sys, real, dt, usedRede12hShift, score });
    }
  }

  posPixAsCardCandidates.sort((a, b) => a.score - b.score);
  for (const cand of posPixAsCardCandidates) {
    if (usedSys.has(cand.sys.id) || usedReal.has(cand.real.id)) continue;
    if (cand.usedRede12hShift) promoteRedeItemTo24h(cand.real);
    const isRede12h = Boolean(cand.usedRede12hShift || cand.real.rede12hNormalized || cand.real.metadata?.rede12hNormalized);
    usedSys.add(cand.sys.id);
    usedReal.add(cand.real.id);
    const diffCents = cand.real.amountCents - cand.sys.amountCents;
    matchedPairs.push({
      id: `match_pospix_${cand.sys.id}_${cand.real.id}`,
      matchType: 'matched_exact',
      reasonType: 'pos_pix_as_card',
      reasonText: isRede12h
        ? 'Pago via PIX na maquininha (lançado como Cartão no PDV • Rede 12h→24h)'
        : 'Pago via PIX na maquininha (lançado como Cartão no PDV)',
      systemItems: [cand.sys],
      realItems: [cand.real],
      amountCents: cand.sys.amountCents,
      ...(diffCents !== 0 ? { diffCents } : {})
    });
  }

  // 3C. Passe pós-expediente D -> D+1 (delay bancário de madrugada para vendas do encerramento noturno)
  // Evita falsos positivos (ex: transações Rede 12h da tarde de D+1): só admite item de D+1 se houver venda noturna pendente em D!
  const swapEligiblePostCloseIds = new Set();
  const overnightSuggestionPool = [];
  let linkedC6pByOfxId = new Map();
  const admitLinkedC6pForOfx = (ofxCand) => {
    const linked = linkedC6pByOfxId.get(ofxCand.item.id) || [];
    for (const c6Cand of linked) {
      if (c6Cand.admitted) continue;
      c6Cand.admitted = true;
      recordKeptFileStatItem(c6Cand.fileStat, c6Cand.item.amountCents, true);
      ofxCand.item.metadata.linkedC6PayId = c6Cand.item.id;
      ofxCand.item.description = `${ofxCand.item.description} (Confirmado C6 Pay)`;
      deduplicatedItems.push({
        ...c6Cand.item,
        matchStatus: 'deduplicated_ofx',
        linkedOfxId: ofxCand.item.id,
        matchReason: `PIX C6 Pay já contabilizado no extrato OFX (${c6Cand.linkedDedupDt || 0}s)`
      });
    }
  };

  if (deferredRolloverCandidates.length > 0) {
    // 3C.0 Deduplicar C6 Pay PIX de madrugada contra OFX PIX do fim de D ou da mesma madrugada de D+1
    const deferredOfxPix = deferredRolloverCandidates.filter(c => !c.admitted && c.categoryBucket === 'ofx_pix');
    const usedDeferredOfxForDedup = new Set();

    for (const cand of deferredRolloverCandidates) {
      if (cand.admitted || cand.categoryBucket !== 'c6pay_pix') continue;
      // 1) Tenta deduplicar contra OFX já admitido no dia alvo (ex: 23:55 vs 00:01)
      let bestInPeriod = null;
      let bestDt = Infinity;
      for (const ofx of ofxPixItems) {
        if (usedOfxDedup.has(ofx.id)) continue;
        if (Math.abs(cand.item.amountCents - ofx.amountCents) > tol) continue;
        const dt = getTimeDiffSec(cand.item, ofx);
        if (dt <= cfg.ofxPixDedupWindowSec && dt < bestDt) {
          bestDt = dt;
          bestInPeriod = ofx;
        }
      }
      if (bestInPeriod) {
        usedOfxDedup.add(bestInPeriod.id);
        cand.admitted = true;
        recordKeptFileStatItem(cand.fileStat, cand.item.amountCents, true);
        bestInPeriod.metadata.linkedC6PayId = cand.item.id;
        bestInPeriod.description = `${bestInPeriod.description} (Confirmado C6 Pay)`;
        deduplicatedItems.push({
          ...cand.item,
          matchStatus: 'deduplicated_ofx',
          linkedOfxId: bestInPeriod.id,
          matchReason: `PIX C6 Pay já contabilizado no extrato OFX (${bestDt}s)`
        });
        continue;
      }

      // 2) Tenta parear com OFX da própria madrugada (só vira deduplicated se o OFX for admitido no Passe 3C.1/3C.2/4C)
      let bestDeferred = null;
      let bestDefDt = Infinity;
      for (const ofxCand of deferredOfxPix) {
        if (usedDeferredOfxForDedup.has(ofxCand.item.id)) continue;
        if (Math.abs(cand.item.amountCents - ofxCand.item.amountCents) > tol) continue;
        const dt = getTimeDiffSec(cand.item, ofxCand.item);
        if (dt <= cfg.ofxPixDedupWindowSec && dt < bestDefDt) {
          bestDefDt = dt;
          bestDeferred = ofxCand;
        }
      }
      if (bestDeferred) {
        usedDeferredOfxForDedup.add(bestDeferred.item.id);
        cand.linkedDeferredOfx = bestDeferred;
        cand.linkedDedupDt = bestDefDt;
        const list = linkedC6pByOfxId.get(bestDeferred.item.id) || [];
        list.push(cand);
        linkedC6pByOfxId.set(bestDeferred.item.id, list);
      }
    }

    // 3C.1 Conciliação exata pós-expediente (venda noturna D -> madrugada D+1) + carimbo contábil D+1 na adquirente (mesmo horário)
    const accountingShiftWindowSec = 15 * 60;
    const postCloseExactCandidates = [];
    for (const sys of systemItems) {
      if (usedSys.has(sys.id) || ignoredIds.has(sys.id)) continue;
      if (sys.dateStr !== periodSpec.targetEndDate) continue;
      if ((sys.secondsOfDay || 0) < lateEveningCutoffSec) continue;
      if (sys.category !== 'pix' && sys.category !== 'cartao') continue;

      for (const cand of deferredRolloverCandidates) {
        if (cand.admitted || cand.linkedDeferredOfx || ignoredIds.has(cand.item.id)) continue;
        const real = cand.item;
        if (sys.category !== real.category) continue;
        const amtDiff = Math.abs(sys.amountCents - real.amountCents);
        if (amtDiff > tol) continue;

        let dt;
        if (cand.accountingDateShiftCandidate) {
          dt = Math.abs((sys.secondsOfDay || 0) - (real.secondsOfDay || 0));
          if (dt > accountingShiftWindowSec) continue;
        } else {
          dt = getTimeDiffSec(sys, real);
          const maxDt = real.source === 'rede' ? cfg.exactMatchWindowSec : postCloseDelayWindowSec;
          if (real.source === 'rede' && (real.secondsOfDay || 0) > 4 * 3600) continue;
          if (dt > maxDt) continue;
        }

        const penalty = getTerminalAffinityPenalty(sys, real);
        postCloseExactCandidates.push({
          sys,
          cand,
          dt,
          isAccountingShift: Boolean(cand.accountingDateShiftCandidate),
          score: amtDiff * 100000 + penalty * 1800 + dt
        });
      }
    }

    const provenUtcTerminals = new Set();
    postCloseExactCandidates.sort((a, b) => a.score - b.score);
    for (const match of postCloseExactCandidates) {
      if (usedSys.has(match.sys.id) || match.cand.admitted) continue;
      match.cand.admitted = true;
      recordKeptFileStatItem(match.cand.fileStat, match.cand.item.amountCents, true);
      realItems.push(match.cand.item);
      admitLinkedC6pForOfx(match.cand);
      usedSys.add(match.sys.id);
      usedReal.add(match.cand.item.id);
      if (match.isAccountingShift && (match.cand.item?.secondsOfDay || 0) >= 21 * 3600) {
        const shiftPdc = String(match.cand.item?.metadata?.idPdc || '').trim();
        if (shiftPdc) provenUtcTerminals.add(shiftPdc);
      }
      const delayMin = Math.max(1, Math.round(match.dt / 60));
      matchedPairs.push({
        id: `match_postclose_${match.sys.id}_${match.cand.item.id}`,
        matchType: 'matched_exact',
        reasonType: 'exact_1_to_1',
        reasonText: match.isAccountingShift
          ? `Bateu 1:1 (Carimbo contábil D+1 na adquirente • mesmo horário ±${match.dt}s)`
          : `Bateu 1:1 (Compensação pós-expediente D+1 • delay bancário de ${delayMin} min)`,
        systemItems: [match.sys],
        realItems: [match.cand.item],
        amountCents: match.sys.amountCents
      });
    }

    // 3C.2 Troca pós-expediente (apenas fontes 24h OFX / C6Pay da madrugada se houver venda noturna compatível em D)
    for (const cand of deferredRolloverCandidates) {
      if (cand.admitted || cand.linkedDeferredOfx || cand.accountingDateShiftCandidate || ignoredIds.has(cand.item.id)) continue;
      const real = cand.item;
      if (real.source === 'rede') continue;
      const hasLateSwapMatch = systemItems.some((sys) => {
        if (usedSys.has(sys.id) || ignoredIds.has(sys.id)) return false;
        if (sys.dateStr !== periodSpec.targetEndDate) return false;
        if ((sys.secondsOfDay || 0) < lateEveningCutoffSec) return false;
        if (sys.category === 'outros') return false;
        if (Math.abs(sys.amountCents - real.amountCents) > tol) return false;
        return getTimeDiffSec(sys, real) <= postCloseDelayWindowSec;
      });
      if (hasLateSwapMatch) {
        cand.admitted = true;
        recordKeptFileStatItem(cand.fileStat, cand.item.amountCents, true);
        realItems.push(real);
        swapEligiblePostCloseIds.add(real.id);
        admitLinkedC6pForOfx(cand);
      }
    }

    // 3C.3 Separar candidatos bancários 24h da madrugada impossível de D+1 (pré-abertura) para análise de sugestões no Passe 4C;
    // os demais (ex: Rede 12h da tarde de D+1) seguem diretamente para outOfPeriodItems
    for (const cand of deferredRolloverCandidates) {
      if (cand.admitted) continue;
      if (
        !cand.linkedDeferredOfx &&
        !cand.accountingDateShiftCandidate &&
        cand.item.source !== 'rede' &&
        businessOpenHourSec > 0 &&
        Number(cand.item.secondsOfDay || 0) < rolloverWindowSec
      ) {
        overnightSuggestionPool.push(cand);
        continue;
      }
      recordOutOfPeriodItem(outOfPeriodItems, cand.fileStat, {
        ...cand.item,
        metadata: {
          ...(cand.item.metadata || {}),
          outOfPeriodReason:
            cand.item.source === 'rede'
              ? 'next_day_rede_12h_or_unmatched'
              : 'next_day_rollover_unmatched'
        }
      });
    }

    // 3C.4 Isolar lançamentos D-1 >= 21h vazados por maquininhas C6 Pay em UTC
    var provenUtcTermList = Array.from(provenUtcTerminals);
  }
  const profileUtcTerminals = new Set(
    (Array.isArray(companyRoutineProfile?.utcCutoffTerminals) ? companyRoutineProfile.utcCutoffTerminals : [])
      .map((t) => String(t || '').trim())
      .filter(Boolean)
  );
  const utcLeakResult = isolateC6PayUtcCutoffLeaks({
    realItems,
    usedReal,
    ignoredIds,
    provenUtcTerminals: new Set(typeof provenUtcTermList !== 'undefined' ? provenUtcTermList : []),
    profileUtcTerminals,
    c6PayFiles,
    previousSessions,
    periodSpec,
    utcCutoffSec: UTC_NIGHT_CUTOFF_SEC,
    outOfPeriodItems,
    fileStatByRealId: c6PayFileStatByRealId
  });
  realItems = utcLeakResult.filteredRealItems;

  // Base única de gaveta em Dinheiro para coerência no Passe 4 e consolidação do Passe 5
  const resolvedPreviousSession = resolvePreviousSessionContext({
    previousSessions,
    previousSessionContext,
    targetReferenceDate: periodSpec.targetStartDate
  });
  const baseCashDrawer = computeBaseCashDrawerSummary({
    relConfFile,
    txtFile,
    summaryTxtFile,
    pdvFile,
    pdvTotals,
    manualInputs,
    reclassifiedDeltaByCat,
    previousSessionContext: resolvedPreviousSession
  });

  // Resolver escopo de conciliação ('sales_only' vs 'full_cash') antes dos passes que dependem da gaveta
  const resolveReconciliationScope = () => {
    if (manualInputs?.reconciliationScope === 'sales_only' || manualInputs?.reconciliationScope === 'full_cash') {
      return { scope: manualInputs.reconciliationScope, source: 'manual' };
    }
    const routineScope = companyRoutineProfile?.reconciliationScope;
    if (routineScope === 'sales_only' || routineScope === 'full_cash') {
      return { scope: routineScope, source: 'routine' };
    }

    const hasTouchedDrawer = Boolean(manualInputs?.cashCountedTouched);
    const hasNonZeroCounted =
      baseCashDrawer.countedCents !== null &&
      baseCashDrawer.countedCents !== undefined &&
      Number(baseCashDrawer.countedCents) !== 0;
    const hasExplicitZeroWithoutAutoPatch =
      manualInputs?.cashCountedCents === 0 && manualInputs?.cashDrawerZeroConfirmed !== true;
    const hasSaldoDinheiroOverride = baseCashDrawer.overrides?.saldo_dinheiro !== undefined;
    const hasRelConfRealDinheiro = relConfFile?.summary?.realRows?.saldo_dinheiro !== undefined;
    const hasSummaryTxt = Boolean(summaryTxtFile);
    const hasSangria =
      Number(baseCashDrawer.sangriaCents || 0) > 0 ||
      Number(baseCashDrawer.sangriaIntermediariaCents || 0) > 0 ||
      manualInputs?.sangriaOverrideCents != null;
    const hasFundoOrEntradas =
      Number(baseCashDrawer.fundoManhaCents || 0) > 0 ||
      Number(baseCashDrawer.fundoNoiteCents || 0) > 0 ||
      Number(baseCashDrawer.outrasEntradasCents || 0) > 0 ||
      manualInputs?.fundoManhaOverrideCents != null ||
      manualInputs?.fundoNoiteOverrideCents != null ||
      manualInputs?.outrasEntradasOverrideCents != null;
    const hasSaidas =
      Number(baseCashDrawer.saidasPagamentosCents || 0) > 0 ||
      Number(baseCashDrawer.outrasSaidasCents || 0) > 0 ||
      manualInputs?.saidasPagamentosOverrideCents != null ||
      manualInputs?.outrasSaidasOverrideCents != null;
    const hasManualAdjustments =
      Array.isArray(baseCashDrawer.manualCashAdjustments) && baseCashDrawer.manualCashAdjustments.length > 0;

    if (
      hasTouchedDrawer ||
      hasNonZeroCounted ||
      hasExplicitZeroWithoutAutoPatch ||
      hasSaldoDinheiroOverride ||
      hasRelConfRealDinheiro ||
      hasSummaryTxt ||
      hasSangria ||
      hasFundoOrEntradas ||
      hasSaidas ||
      hasManualAdjustments
    ) {
      return { scope: 'full_cash', source: 'auto' };
    }

    return { scope: 'sales_only', source: 'auto' };
  };

  const { scope: reconciliationScope, source: reconciliationScopeSource } = resolveReconciliationScope();
  const isSalesOnlyScope = reconciliationScope === 'sales_only';

  // 4. Passe 4 — Sugestões: Remoção de 10% na Maquininha, Trocas de forma de pagamento & Split 1:N / N:1
  const suggestions = [];
  const reservedSugSys = new Set();
  const reservedSugReal = new Set();

  // 4.0 Sugestão de alta prioridade: Remoção da Taxa de Serviço 10% na Maquininha (antes de swapped_method genérico com dinheiro)
  const serviceFeeRemovedCandidates = [];
  for (const sys of systemItems) {
    if (usedSys.has(sys.id) || ignoredIds.has(sys.id) || reservedSugSys.has(sys.id)) continue;
    if (sys.category !== 'cartao' && sys.category !== 'pix') continue;

    for (const real of realItems) {
      if (usedReal.has(real.id) || ignoredIds.has(real.id) || reservedSugReal.has(real.id)) continue;
      if (real.source !== 'rede' && real.source !== 'c6pay') continue;
      if (real.category !== 'cartao' && real.category !== 'pix') continue;
      if (Number(real.amountCents || 0) < 500 || sys.amountCents <= real.amountCents + tol) continue;

      const expectedWithFeeCents = Math.round(real.amountCents * 1.10);
      const feeFormulaDelta = Math.abs(expectedWithFeeCents - sys.amountCents);
      if (feeFormulaDelta > 15) continue;

      const dt = getEffectiveTimeDiffSec(sys, real);
      if (dt > 900) continue;

      const crossCatPenalty = sys.category === real.category ? 0 : 120;
      const score = feeFormulaDelta * 10000 + crossCatPenalty + dt;
      serviceFeeRemovedCandidates.push({ sys, real, dt, feeFormulaDelta, score });
    }
  }

  serviceFeeRemovedCandidates.sort((a, b) => a.score - b.score);
  for (const cand of serviceFeeRemovedCandidates) {
    if (usedSys.has(cand.sys.id) || usedReal.has(cand.real.id)) continue;
    if (reservedSugSys.has(cand.sys.id) || reservedSugReal.has(cand.real.id)) continue;

    const sugId = `sug_fee10_${cand.sys.id}_${cand.real.id}`;
    if (rejectedSuggestionIds.has(sugId)) continue;

    reservedSugSys.add(cand.sys.id);
    reservedSugReal.add(cand.real.id);

    const rawDiff = cand.real.amountCents - cand.sys.amountCents;
    const similarityPct = computeAmountSimilarityPct(cand.sys.amountCents, cand.real.amountCents);
    const refLabel = cand.sys.referenceCode ? ` (${cand.sys.referenceCode})` : '';
    const acqLabel = cand.real.source === 'rede' ? 'Rede' : 'C6 Pay';
    const suggestionObj = {
      id: sugId,
      reasonType: 'service_fee_removed',
      reasonText: `Taxa 10% retirada na maquininha: PDV fechou ${formatBrlDiagnostic(cand.sys.amountCents)}${refLabel} com 10% (${cand.sys.timeStr}), mas cliente pagou ${formatBrlDiagnostic(cand.real.amountCents)} sem 10% na ${acqLabel} (${cand.real.category.toUpperCase()} • ${cand.real.timeStr}) • dif. -${formatBrlDiagnostic(Math.abs(rawDiff))}`,
      amountCents: cand.sys.amountCents,
      diffCents: rawDiff,
      similarityPct,
      systemIds: [cand.sys.id],
      realIds: [cand.real.id],
      systemItems: [cand.sys],
      realItems: [cand.real]
    };

    if (confirmedSuggestionIds.has(sugId)) {
      usedSys.add(cand.sys.id);
      usedReal.add(cand.real.id);
      matchedPairs.push({
        id: `match_conf_${sugId}`,
        matchType: 'matched_manual',
        reasonType: 'service_fee_removed',
        reasonText: suggestionObj.reasonText,
        systemItems: [cand.sys],
        realItems: [cand.real],
        amountCents: cand.sys.amountCents,
        diffCents: rawDiff
      });
    } else {
      suggestions.push(suggestionObj);
    }
  }

  const swapCandidates = [];
  for (const sys of systemItems) {
    if (usedSys.has(sys.id) || ignoredIds.has(sys.id) || reservedSugSys.has(sys.id)) continue;
    if (!isReconcilablePdvCategory(sys.category)) continue;

    for (const real of realItems) {
      if (usedReal.has(real.id) || ignoredIds.has(real.id) || reservedSugReal.has(real.id)) continue;
      const amtDiff = Math.abs(sys.amountCents - real.amountCents);
      if (amtDiff > tol) continue;
      const maxSwapWindow = swapEligiblePostCloseIds.has(real.id)
        ? postCloseDelayWindowSec
        : cfg.swapWindowSec;
      const dt = getEffectiveTimeDiffSec(sys, real);
      if (dt > maxSwapWindow) continue;

      const prio = sys.category === 'dinheiro' ? 0 : 900;
      swapCandidates.push({ sys, real, dt, score: amtDiff * 100000 + prio + dt });
    }
  }

  swapCandidates.sort((a, b) => a.score - b.score);

  for (const cand of swapCandidates) {
    if (usedSys.has(cand.sys.id) || usedReal.has(cand.real.id)) continue;
    if (reservedSugSys.has(cand.sys.id) || reservedSugReal.has(cand.real.id)) continue;

    const sugId = `sug_swap_${cand.sys.id}_${cand.real.id}`;
    if (rejectedSuggestionIds.has(sugId)) continue;

    reservedSugSys.add(cand.sys.id);
    reservedSugReal.add(cand.real.id);

    const suggestionObj = {
      id: sugId,
      reasonType: 'swapped_method',
      reasonText: `PDV lançou ${cand.sys.category.toUpperCase()} (${cand.sys.referenceCode || '-'}) às ${cand.sys.timeStr}, mas entrou ${cand.real.category.toUpperCase()} em ${cand.real.source.toUpperCase()} às ${cand.real.timeStr}`,
      amountCents: cand.sys.amountCents,
      systemIds: [cand.sys.id],
      realIds: [cand.real.id],
      systemItems: [cand.sys],
      realItems: [cand.real]
    };

    if (confirmedSuggestionIds.has(sugId)) {
      usedSys.add(cand.sys.id);
      usedReal.add(cand.real.id);
      matchedPairs.push({
        id: `match_conf_${sugId}`,
        matchType: 'matched_manual',
        reasonType: 'swapped_method',
        reasonText: suggestionObj.reasonText,
        systemItems: [cand.sys],
        realItems: [cand.real],
        amountCents: cand.sys.amountCents
      });
    } else {
      suggestions.push(suggestionObj);
    }
  }

  // Split 1:N (1 venda PDV = soma de 2..4 entradas reais, combinando cartão + PIX de maquininha com tolerância de divisão)
  for (const sys of systemItems) {
    if (usedSys.has(sys.id) || ignoredIds.has(sys.id) || reservedSugSys.has(sys.id)) continue;
    if (!isReconcilablePdvCategory(sys.category)) continue;
    const freeReal = realItems.filter(r => !usedReal.has(r.id) && !ignoredIds.has(r.id) && !reservedSugReal.has(r.id));
    const splitTol = sys.category === 'cartao' ? Math.max(tol, 5) : tol;
    const subset = findBestSubsetSums(sys.amountCents, freeReal, 4, splitTol, cfg.splitWindowSec, sys);
    if (!subset) continue;

    const sugId = `sug_split_${sys.id}_${subset.map(r => r.id).join('_')}`;
    if (rejectedSuggestionIds.has(sugId)) continue;
    reservedSugSys.add(sys.id);
    subset.forEach(r => reservedSugReal.add(r.id));

    const realSumCents = subset.reduce((acc, r) => acc + Number(r.amountCents || 0), 0);
    const splitDiffCents = realSumCents - sys.amountCents;
    const realPartsLabel = subset.map((r) => formatBrlDiagnostic(r.amountCents)).join(' + ');

    const suggestionObj = {
      id: sugId,
      reasonType: 'split_1_to_n',
      reasonText: `1 venda no PDV (${sys.timeStr} • ${formatBrlDiagnostic(sys.amountCents)}) equivale à soma de ${subset.length} entradas reais (${realPartsLabel} = ${formatBrlDiagnostic(realSumCents)})`,
      amountCents: sys.amountCents,
      ...(splitDiffCents !== 0 ? { diffCents: splitDiffCents } : {}),
      systemIds: [sys.id],
      realIds: subset.map(r => r.id),
      systemItems: [sys],
      realItems: subset
    };
    if (confirmedSuggestionIds.has(sugId)) {
      usedSys.add(sys.id);
      subset.forEach(r => usedReal.add(r.id));
      matchedPairs.push({
        id: `match_conf_${sugId}`,
        matchType: 'matched_manual',
        reasonType: 'split_1_to_n',
        reasonText: suggestionObj.reasonText,
        systemItems: [sys],
        realItems: subset,
        amountCents: sys.amountCents,
        ...(splitDiffCents !== 0 ? { diffCents: splitDiffCents } : {})
      });
    } else {
      suggestions.push(suggestionObj);
    }
  }

  // Agrupado N:1 (soma de 2..4 vendas PDV = 1 entrada real, respeitando causalidade e coerência da gaveta)
  const initialSwappedDinheiroCents = sumDinheiroMatchedToDigital(matchedPairs);
  const effectiveHasCashRealForGroup = !isSalesOnlyScope && baseCashDrawer.hasCashRealForCoherence;
  const availableCashShortageForGroupCents = isSalesOnlyScope
    ? 0
    : baseCashDrawer.hasCashRealForCoherence
      ? Math.max(0, -(baseCashDrawer.baseDrawerDiffCents + initialSwappedDinheiroCents))
      : Infinity;

  for (const real of realItems) {
    if (usedReal.has(real.id) || ignoredIds.has(real.id) || reservedSugReal.has(real.id)) continue;
    const groupTol = (real.source === 'rede' || real.source === 'c6pay') ? Math.max(tol, 5) : tol;
    const freeSys = systemItems.filter(
      (s) =>
        !usedSys.has(s.id) &&
        !ignoredIds.has(s.id) &&
        !reservedSugSys.has(s.id) &&
        isReconcilablePdvCategory(s.category) &&
        !(s.category === 'dinheiro' && (isSalesOnlyScope || (effectiveHasCashRealForGroup && availableCashShortageForGroupCents < Math.max(tol, 100))))
    );
    let subset = findBestSubsetSums(real.amountCents, freeSys, 4, groupTol, cfg.splitWindowSec, real, {
      maxAfterTargetSec: 45 * 60
    });
    if (subset && effectiveHasCashRealForGroup) {
      const subsetDinheiroCents = subset
        .filter((s) => s.category === 'dinheiro')
        .reduce((acc, s) => acc + Number(s.amountCents || 0), 0);
      if (subsetDinheiroCents > 0 && availableCashShortageForGroupCents < Math.round(subsetDinheiroCents * 0.5)) {
        subset = findBestSubsetSums(
          real.amountCents,
          freeSys.filter((s) => s.category !== 'dinheiro'),
          4,
          groupTol,
          cfg.splitWindowSec,
          real,
          { maxAfterTargetSec: 45 * 60 }
        );
      }
    }
    if (!subset) continue;

    const sugId = `sug_group_${real.id}_${subset.map(s => s.id).join('_')}`;
    if (rejectedSuggestionIds.has(sugId)) continue;
    reservedSugReal.add(real.id);
    subset.forEach(s => reservedSugSys.add(s.id));

    const sysSumCents = subset.reduce((acc, s) => acc + Number(s.amountCents || 0), 0);
    const groupDiffCents = real.amountCents - sysSumCents;

    const hasDeliveryInSubset = subset.some((s) => isDeliveryOrderItem(s));
    const hasNonDeliveryInSubset = subset.some((s) => !isDeliveryOrderItem(s));
    const mixedDeliveryHint =
      hasDeliveryInSubset && hasNonDeliveryInSubset
        ? ' (Atenção: combina Delivery + Mesa/Balcão — confira se o Delivery não teve taxa de entrega adicionada no pagamento)'
        : '';

    const sysPartsLabel = subset.map((s) => formatBrlDiagnostic(s.amountCents)).join(' + ');
    const suggestionObj = {
      id: sugId,
      reasonType: 'grouped_n_to_1',
      reasonText: `Soma de ${subset.length} vendas do PDV (${sysPartsLabel} = ${formatBrlDiagnostic(sysSumCents)}) equivale a 1 entrada em ${real.source.toUpperCase()} (${real.timeStr} • ${formatBrlDiagnostic(real.amountCents)})${mixedDeliveryHint}`,
      ...(hasDeliveryInSubset ? { isDelivery: true } : {}),
      amountCents: real.amountCents,
      ...(groupDiffCents !== 0 ? { diffCents: groupDiffCents } : {}),
      systemIds: subset.map(s => s.id),
      realIds: [real.id],
      systemItems: subset,
      realItems: [real]
    };
    if (confirmedSuggestionIds.has(sugId)) {
      usedReal.add(real.id);
      subset.forEach(s => usedSys.add(s.id));
      matchedPairs.push({
        id: `match_conf_${sugId}`,
        matchType: 'matched_manual',
        reasonType: 'grouped_n_to_1',
        reasonText: suggestionObj.reasonText,
        systemItems: subset,
        realItems: [real],
        amountCents: real.amountCents,
        ...(groupDiffCents !== 0 ? { diffCents: groupDiffCents } : {})
      });
    } else {
      suggestions.push(suggestionObj);
    }
  }

  // 4B. Sugestões de pequena diferença (<= R$ 5,00 em até 30 min — ex.: entrega paga a menor por troco)
  buildSmallDiffSuggestions({
    systemItems,
    realItems,
    usedSys,
    usedReal,
    ignoredIds,
    reservedSugSys,
    reservedSugReal,
    rejectedSuggestionIds,
    confirmedSuggestionIds,
    matchedPairs,
    suggestions,
    tol
  });

  // 4B.1.5 Sugestões de alta semelhança digital (>= 80%, ex.: PIX 84,64 vs 74,71 ou Delivery 38,00 vs 45,00 com taxa)
  buildHighSimilarityDigitalSuggestions({
    systemItems,
    realItems,
    usedSys,
    usedReal,
    ignoredIds,
    reservedSugSys,
    reservedSugReal,
    rejectedSuggestionIds,
    confirmedSuggestionIds,
    matchedPairs,
    suggestions,
    swapWindowSec: cfg.swapWindowSec
  });

  // 4B.2 Sugestões de alta semelhança para vendas lançadas em Dinheiro vs Sobras no Banco/Maquininha (somente quando gaveta faz parte do escopo)
  if (!isSalesOnlyScope) {
    buildCashSimilarityBankSuggestions({
      systemItems,
      realItems,
      usedSys,
      usedReal,
      ignoredIds,
      reservedSugSys,
      reservedSugReal,
      rejectedSuggestionIds,
      confirmedSuggestionIds,
      matchedPairs,
      suggestions,
      tol,
      swapWindowSec: cfg.swapWindowSec
    });
  }

  // 4C. Sugestões de Madrugada Bancária D+1 (antes da abertura do estabelecimento, ex: 01h-07:30 quando abre às 08:00)
  buildOvernightRolloverSuggestions({
    overnightPool: overnightSuggestionPool,
    systemItems,
    realItems,
    usedSys,
    usedReal,
    ignoredIds,
    reservedSugSys,
    rejectedSuggestionIds,
    confirmedSuggestionIds,
    matchedPairs,
    suggestions,
    periodSpec,
    businessOpenHourSec,
    tol,
    recordKeptFileStatItem,
    admitLinkedC6pForOfx,
    outOfPeriodItems
  });

  // Auditoria operacional consolidada para enriquecer alertas em Faltas sem recebimento
  const auditInsights = buildAuditInsights({
    soldItemsFile,
    cancelledFile,
    discountsFile,
    txtFile,
    summaryTxtFile,
    pdvFile
  });

  // Faltas e Sobras após vínculos + correlação automática com reabertura/duplicidade rápida
  const rawMissingInBank = systemItems
    .filter(s => !usedSys.has(s.id) && !ignoredIds.has(s.id) && (s.category === 'pix' || s.category === 'cartao'))
    .map(s => ({ ...s, matchStatus: 'unmatched_missing_in_bank' }));
  const missingInBank = annotateMissingItemsWithOperationalHints({
    missingItems: rawMissingInBank,
    reopenedTables: auditInsights.reopenedTables,
    zeroPdvReceipts: auditInsights.zeroPdvReceipts
  });
  const extraInBank = realItems
    .filter(r => !usedReal.has(r.id) && !ignoredIds.has(r.id))
    .map(r => ({ ...r, matchStatus: 'unmatched_extra_in_bank' }));

  // 5. Passe 5 — Espelho RelConferencia + Dinheiro + Métricas Financeiras + Health Score
  const {
    relSys,
    txtSum,
    outflowClassification,
    manualCashAdjustments,
    manualOutflowsCents,
    manualInflowsCents,
    manualOutflowDetails,
    fundoManhaCents,
    vendaDinheiroCents,
    fundoNoiteCents,
    outrasEntradasCents,
    sangriaCents,
    rawSaidasPagamentosCents,
    saidasPagamentosCents,
    rawSangriaIntermediariaCents,
    sangriaIntermediariaCents,
    reversedSangriaIntermediariaCents,
    reversedOutflowsCents,
    outrasSaidasCents,
    expectedTotalCents,
    expectedAfterSangriaCents,
    overrides,
    cashDrawerZeroConfirmed,
    countedCents,
    cashRealMirrorCents,
    sysSaldoDinheiro,
    hasCashRealInformed
  } = baseCashDrawer;

  const swappedToDigitalCents = sumDinheiroMatchedToDigital(matchedPairs);

  const adjustedCashExpectedCents = expectedAfterSangriaCents - swappedToDigitalCents;

  const activeRealItems = realItems.filter(r => !ignoredIds.has(r.id));
  for (const r of realItems) {
    if (ignoredIds.has(r.id)) {
      nonPdvItems.push({
        ...r,
        isManualIgnore: true,
        matchStatus: 'manual_ignored_non_pdv',
        matchReason: 'Marcado manualmente como Não-PDV (desconsiderado dos totais e sugestões)'
      });
    }
  }
  const realPixCents = activeRealItems.filter(r => r.category === 'pix').reduce((s, r) => s + r.amountCents, 0);
  const realCartaoCents = activeRealItems.filter(r => r.category === 'cartao').reduce((s, r) => s + r.amountCents, 0);
  const { pixBreakdown, cardBreakdown } = buildDigitalChannelBreakdown(activeRealItems, deduplicatedItems);

  const ignoredSysByCat = { pix: 0, cartao: 0 };
  for (const s of systemItems) {
    if (ignoredIds.has(s.id) && (s.category === 'pix' || s.category === 'cartao')) {
      ignoredSysByCat[s.category] += s.amountCents;
    }
  }
  const hasPdvAnalytics = Boolean(pdvFile && Array.isArray(pdvFile.rows) && pdvFile.rows.length > 0);
  const baseCartaoCents = resolveMirrorDigitalSystemBase({
    relSysCents: relSys.cartao,
    pdvTotalCents: pdvTotals.cartao,
    hasPdvAnalytics
  });
  const basePixCents = resolveMirrorDigitalSystemBase({
    relSysCents: relSys.pix,
    pdvTotalCents: pdvTotals.pix,
    hasPdvAnalytics
  });
  const sysCartao = Math.max(0, baseCartaoCents - ignoredSysByCat.cartao + reclassifiedDeltaByCat.cartao);
  const sysIfood = Math.max(0, (relSys.ifood ?? pdvTotals.ifood) + reclassifiedDeltaByCat.ifood);
  const basePendentesCents = Math.max(0, relSys.pendentes ?? (pdvFile ? pdvTotals.pendente : (txtSum.notaPendenteCents || 0)));
  const sysPendentes = Math.max(0, basePendentesCents + reclassifiedDeltaByCat.pendente);
  const sysPix = Math.max(0, basePixCents - ignoredSysByCat.pix + reclassifiedDeltaByCat.pix);
  const sysPagoOnline = relSys.pago_online ?? 0;
  const sysTicket = Math.max(0, (relSys.ticket ?? pdvTotals.ticket) + reclassifiedDeltaByCat.ticket);
  const sysSemBandeira = relSys.sem_bandeira ?? 0;
  const sysOutros = Math.max(0, (relSys.outros ?? pdvTotals.outros) + reclassifiedDeltaByCat.outros);

  // Correlação e Auditoria Completa Adaptativa por Empresa
  const reportCompleteness = assessCashReportCompleteness(parsedFiles, companyRoutineProfile);
  const activeChannels = reportCompleteness?.activeChannels || null;

  const makeMirrorRow = (key, label, systemCents, computedRealCents, isAuto = false, sourceNote = '') => {
    const realCents = overrides[key] !== undefined ? overrides[key] : computedRealCents;
    const hasRealInput = realCents !== null && realCents !== undefined;
    const diffCents = hasRealInput ? realCents - systemCents : -systemCents;
    return { key, label, systemCents, realCents: realCents ?? 0, hasRealInput, diffCents, isAuto, sourceNote };
  };

  const hasRedeChannel = redeFiles.length > 0 || Boolean(activeChannels?.expectsRede);
  const hasC6PayChannel = c6PayFiles.length > 0 || Boolean(activeChannels?.expectsC6Pay);
  const cardChannelLabel =
    hasRedeChannel && !hasC6PayChannel
      ? 'Rede'
      : hasC6PayChannel && !hasRedeChannel
        ? 'C6 Pay'
        : hasRedeChannel && hasC6PayChannel
          ? 'Rede + C6 Pay'
          : 'Maquininha de Cartão';
  const cardSourceNote =
    sysCartao > 0 && redeFiles.length === 0 && c6PayFiles.length === 0
      ? `${cardChannelLabel} (arquivos ainda não importados)`
      : cardChannelLabel;

  const hasOfxChannel = ofxFiles.length > 0 || Boolean(activeChannels?.expectsOfx);
  const pixSourceParts = [];
  if (hasOfxChannel) pixSourceParts.push('OFX');
  if (redeFiles.length > 0 || pixBreakdown.redePixCents > 0) pixSourceParts.push('Rede PIX');
  if (c6PayFiles.length > 0 || pixBreakdown.c6PayPostCutoffCents > 0) pixSourceParts.push('C6 Pay pós-corte');
  const pixSourceNote = pixSourceParts.length > 0 ? pixSourceParts.join(' + ') : 'PIX Digital';

  const cashDrawerMirrorRow = isSalesOnlyScope
    ? {
        key: 'saldo_dinheiro',
        label: 'Saldo em Dinheiro',
        systemCents: sysSaldoDinheiro,
        realCents: 0,
        hasRealInput: false,
        diffCents: 0,
        isAuto: false,
        sourceNote: 'Vendas em dinheiro no PDV (fora do foco Conciliar Vendas)',
        isExcludedFromScope: true
      }
    : makeMirrorRow(
        'saldo_dinheiro',
        'Saldo em Dinheiro',
        sysSaldoDinheiro,
        cashRealMirrorCents,
        false,
        swappedToDigitalCents > 0
          ? `R$ ${(swappedToDigitalCents / 100).toFixed(2)} recebidos via Pix/Cartão (compensa no Total Geral)`
          : ''
      );

  const mirrorRows = [
    cashDrawerMirrorRow,
    makeMirrorRow(
      'cartao',
      'Crédito, Débito e Voucher',
      sysCartao,
      realCartaoCents,
      true,
      cardSourceNote
    ),
    makeMirrorRow('ifood', 'iFood', sysIfood, relConfFile?.summary?.realRows?.ifood ?? (sysIfood === 0 ? 0 : null), false),
    makeMirrorRow('pendentes', 'Pendentes', sysPendentes, relConfFile?.summary?.realRows?.pendentes ?? (sysPendentes === 0 ? 0 : null), false),
    makeMirrorRow('pix', 'Pix', sysPix, realPixCents, true, pixSourceNote),
    makeMirrorRow('pago_online', 'Pago Online', sysPagoOnline, relConfFile?.summary?.realRows?.pago_online ?? (sysPagoOnline === 0 ? 0 : null), false),
    makeMirrorRow('ticket', 'Ticket', sysTicket, relConfFile?.summary?.realRows?.ticket ?? (sysTicket === 0 ? 0 : null), false),
    makeMirrorRow('sem_bandeira', 'Sem Bandeira*', sysSemBandeira, relConfFile?.summary?.realRows?.sem_bandeira ?? 0, false),
    makeMirrorRow('outros', 'Outros', sysOutros, relConfFile?.summary?.realRows?.outros ?? (sysOutros === 0 ? 0 : null), false)
  ];

  const salesRows = mirrorRows.filter((r) => r.key !== 'saldo_dinheiro');
  const salesSystemTotalCents = salesRows.reduce((s, r) => s + r.systemCents, 0);
  const salesRealTotalCents = salesRows.reduce((s, r) => s + r.realCents, 0);
  const salesDiffCents = salesRealTotalCents - salesSystemTotalCents;

  const scopedMirrorRows = mirrorRows.filter((r) => !r.isExcludedFromScope);
  const systemTotalCents = scopedMirrorRows.reduce((s, r) => s + r.systemCents, 0);
  const realTotalCents = scopedMirrorRows.reduce((s, r) => s + r.realCents, 0);
  const diffTotalCents = realTotalCents - systemTotalCents;

  // Diferença apenas das linhas efetivamente apuradas/informadas dentro do escopo ativo
  const confirmedDiffCents = scopedMirrorRows.filter(r => r.hasRealInput).reduce((s, r) => s + r.diffCents, 0);

  const digitalSystemTotal = sysCartao + sysPix;
  const digitalRealTotal = realCartaoCents + realPixCents;
  const digitalDiffCents = digitalRealTotal - digitalSystemTotal;

  let posPixMatchedToCardCents = 0;
  let posPixMatchedToCardCount = 0;
  for (const pair of matchedPairs) {
    const hasCardSys = (pair.systemItems || []).some((s) => s?.category === 'cartao');
    if (!hasCardSys) continue;
    for (const r of pair.realItems || []) {
      if (r?.category === 'pix' && (r.source === 'rede' || r.source === 'c6pay')) {
        posPixMatchedToCardCents += Number(r.amountCents || 0);
        posPixMatchedToCardCount += 1;
      }
    }
  }

  const effectiveHasCashRealInformed = isSalesOnlyScope ? false : hasCashRealInformed;
  const effectiveCountedCents =
    isSalesOnlyScope && !manualInputs?.cashCountedTouched && countedCents === 0 && cashDrawerZeroConfirmed
      ? null
      : countedCents;
  const cashMirrorRow = mirrorRows.find((r) => r.key === 'saldo_dinheiro') || null;
  const cashDrawerDiffCents = isSalesOnlyScope ? 0 : (cashMirrorRow ? Number(cashMirrorRow.diffCents || 0) : 0);

  // 5B. Sugestões inteligentes de gaveta (somente quando escopo inclui a gaveta física)
  if (!isSalesOnlyScope) {
    buildDrawerCashAnomalySuggestions({
      systemItems,
      missingInBank,
      usedSys,
      ignoredIds,
      reservedSugSys,
      rejectedSuggestionIds,
      suggestions,
      hasCashRealInformed: effectiveHasCashRealInformed,
      cashDrawerDiffCents,
      swappedToDigitalCents,
      tol
    });
  }

  // Score de saúde (0-100): reflete divergência proporcional + pendências abertas sem mascarar faltas
  const baseVolume = isSalesOnlyScope
    ? Math.max(salesSystemTotalCents, digitalSystemTotal, 1)
    : Math.max(digitalSystemTotal, systemTotalCents, 1);
  const absFocusDiff = isSalesOnlyScope
    ? Math.abs(confirmedDiffCents)
    : (effectiveHasCashRealInformed ? Math.abs(confirmedDiffCents) : Math.abs(digitalDiffCents));
  const diffRatio = Math.min(1, absFocusDiff / baseVolume);
  const smallDiffSugCount = suggestions.filter(
    (s) => s.reasonType === 'small_diff' || s.reasonType === 'high_similarity'
  ).length;
  const nonDrawerSugCount = suggestions.filter(
    (s) => s.reasonType !== 'cash_to_pending' && s.reasonType !== 'surplus_to_cash'
  ).length;
  const structuralSugCount = Math.max(0, nonDrawerSugCount - smallDiffSugCount);
  const diffPenaltyPts = Math.round(diffRatio * 250 * 10) / 10;
  const structuralSugPenaltyPts = structuralSugCount * 2.5;
  const smallDiffSugPenaltyPts = smallDiffSugCount * 1.5;
  const missingPenaltyPts = missingInBank.length * 3;
  const extraPenaltyPts = extraInBank.length * 2;
  const rawUnmatchedPenalty =
    structuralSugPenaltyPts + smallDiffSugPenaltyPts + missingPenaltyPts + extraPenaltyPts;
  const unmatchedVolumeCents =
    missingInBank.reduce((s, x) => s + Number(x.amountCents || 0), 0) +
    extraInBank.reduce((s, x) => s + Number(x.amountCents || 0), 0);
  const unmatchedPenaltyCap = Math.max(
    35,
    Math.min(85, Math.round((unmatchedVolumeCents / Math.max(baseVolume * 2, 1)) * 100) + 25)
  );
  const unmatchedPenalty = Math.min(rawUnmatchedPenalty, unmatchedPenaltyCap);
  const rawScore = Math.max(0, Math.min(100, Math.round((1 - diffRatio * 2.5) * 100 - unmatchedPenalty)));
  const totalPenaltyPts = Math.max(0, 100 - rawScore);
  const healthBreakdown = {
    rawHealthScore: rawScore,
    diffPenaltyPts,
    structuralSugCount,
    structuralSugPenaltyPts,
    smallDiffSugCount,
    smallDiffSugPenaltyPts,
    missingCount: missingInBank.length,
    missingPenaltyPts,
    extraCount: extraInBank.length,
    extraPenaltyPts,
    absFocusDiffCents: absFocusDiff,
    baseVolumeCents: baseVolume,
    totalPenaltyPts
  };

  const rawForced = manualInputs?.forcedBalanced;
  const isForcedBalanced = Boolean(rawForced && rawForced.enabled);
  const forcedBalancedMeta = isForcedBalanced
    ? {
        enabled: true,
        reason: String(rawForced.reason || '').trim() || 'Fechamento concluído com diferença residual assumida',
        forcedAt: rawForced.forcedAt || undefined,
        forcedBy: rawForced.forcedBy || undefined,
        rawHealthScoreBeforeForce: rawScore,
        rawDiffCents: diffTotalCents
      }
    : null;
  const effectiveHealthScore = isForcedBalanced ? 100 : rawScore;

  let status = 'balanced';
  if (nonDrawerSugCount > 0 && absFocusDiff <= Math.max(tol, 100)) {
    status = 'attention';
  } else if (absFocusDiff > Math.max(tol, 100)) {
    const referenceDiff = isSalesOnlyScope
      ? confirmedDiffCents
      : (effectiveHasCashRealInformed ? confirmedDiffCents : digitalDiffCents);
    status = referenceDiff < 0 ? 'shortage' : 'surplus';
  } else if (missingInBank.length > 0 || extraInBank.length > 0) {
    status = 'attention';
  }

  const totalMdrFeeCents = activeRealItems.reduce((s, r) => s + (r.feeCents || 0), 0);
  const totalNetDigitalCents = activeRealItems.reduce((s, r) => s + (r.netAmountCents ?? r.amountCents), 0);

  const relConfPagoOnlineCents = relSys.pago_online !== undefined ? Number(relSys.pago_online) : null;
  const pixComposition = {
    regularPixCents,
    pagoOnlinePixCents,
    pagtoNpPixCents,
    totalPdvPixCents: regularPixCents + pagoOnlinePixCents + pagtoNpPixCents,
    relConfPagoOnlineCents,
    pagoOnlineEmbeddedInPix:
      pagoOnlinePixCents > 0 &&
      (relConfPagoOnlineCents === null || relConfPagoOnlineCents === 0) &&
      Number(relSys.pix ?? sysPix) >= pagoOnlinePixCents
  };
  const blindControlDiffs = (Array.isArray(summaryTxtFile?.summary?.controleRows) ? summaryTxtFile.summary.controleRows : [])
    .filter((r) => !String(r?.method || '').toUpperCase().includes('DINHEIRO') && Math.abs(Number(r?.diffCents || 0)) >= 5);

  const referenceDate = periodSpec.targetStartDate;
  const periodDiagnostics = buildPeriodDiagnostics({
    periodSpec,
    sourcePeriodStats,
    outOfPeriodItems,
    quarantinedSystemFiles,
    duplicateFiles,
    overlappingIgnoredCount,
    overlappingIgnoredCents,
    overlappingSourceFiles: Array.from(overlappingFileNames),
    utcCutoffIsolationStats: utcLeakResult,
    reportCompleteness,
    ofxFiles,
    redeFiles,
    c6PayFiles,
    pdvFile,
    pdvTotals,
    relConfFile,
    txtFile,
    txtSum,
    summaryTxtFile,
    outflowClassification,
    countedCents: effectiveCountedCents,
    cashDrawerZeroConfirmed: isSalesOnlyScope ? false : cashDrawerZeroConfirmed,
    cashRealMirrorCents: isSalesOnlyScope ? null : cashRealMirrorCents,
    expectedAfterSangriaCents,
    sysSaldoDinheiro,
    drawerDiagnosis: baseCashDrawer.drawerDiagnosis,
    sysCartao,
    sysPix,
    realCartaoCents,
    realPixCents,
    pixComposition,
    cardSysCount,
    sysPendentes,
    basePendentesCents,
    reclassifiedPendDeltaCents: reclassifiedDeltaByCat.pendente,
    overrides,
    suggestions,
    missingInBank,
    reconciliationScope,
    rolloverWindowSec,
    businessOpenHourSec
  });

  const effectiveCancelledCount =
    auditInsights.cancelledDetails.length > 0 ? auditInsights.cancelledDetails.length : (txtSum.canceladosQty || 0);
  const effectiveCancelledCents =
    cancelledFile?.summary?.totalCancelledCents || txtSum.canceladosCents || 0;
  const effectiveDiscountsCents =
    txtSum.descontosCents ||
    txtSum.descontoCents ||
    summaryTxtFile?.summary?.descontosCents ||
    summaryTxtFile?.summary?.desconto10Cents ||
    discountsFile?.summary?.totalDiscountCents ||
    0;
  const discountsRepresentFeeRemovalsOnly = Boolean(auditInsights.discountsRepresentFeeRemovalsOnly);
  const phantomDiscountCents = Number(auditInsights.phantomDiscountCents || 0);
  const effectiveProductDiscountsCents = discountsRepresentFeeRemovalsOnly
    ? 0
    : Number(auditInsights.effectiveProductDiscountsCents ?? effectiveDiscountsCents);

  return {
    referenceDate,
    storeName: txtSum.storeName || summaryTxtFile?.summary?.storeName || '',
    operatorName: txtSum.operatorName || summaryTxtFile?.summary?.operatorName || '',
    status,
    healthScore: effectiveHealthScore,
    rawHealthScore: rawScore,
    isForcedBalanced,
    forcedBalanced: forcedBalancedMeta,
    healthBreakdown,
    systemTotalCents,
    realTotalCents,
    diffTotalCents,
    digitalDiffCents,
    reconciliationScope,
    reconciliationScopeSource,
    salesSystemTotalCents,
    salesRealTotalCents,
    salesDiffCents,
    cashDrawerPhysicalSystemCents: sysSaldoDinheiro,
    posPixMatchedToCardCents,
    posPixMatchedToCardCount,
    mirrorRows,
    reportCompleteness,
    periodDiagnostics,
    auditInsights,
    cashDrawerSummary: {
      baseFundoManhaCents: baseCashDrawer.baseFundoManhaCents,
      fundoManhaCents,
      vendaDinheiroCents,
      fundoNoiteCents,
      outrasEntradasCents,
      sangriaCents,
      sangriaIntermediariaCents,
      sangriaTotalTxtCents: outflowClassification.sangriaTotalTxtCents,
      relConfSaidasPagamentosCents: outflowClassification.relConfSaidasPagamentosCents,
      relConfIncludesIntermediateSangria: outflowClassification.relConfIncludesIntermediateSangria,
      rawSaidasPagamentosCents: baseCashDrawer.rawSaidasPagamentosCents,
      saidasPagamentosCents,
      rawSangriaIntermediariaCents: baseCashDrawer.rawSangriaIntermediariaCents,
      reversedOutflowsCents: baseCashDrawer.reversedOutflowsCents,
      reversedSangriaIntermediariaCents: baseCashDrawer.reversedSangriaIntermediariaCents,
      outrasSaidasCents,
      expectedTotalCents,
      expectedAfterSangriaCents,
      adjustedCashExpectedCents,
      countedCents: effectiveCountedCents,
      swappedToDigitalCents,
      manualOutflowsCents,
      manualInflowsCents,
      manualCashAdjustments,
      caixaCegoDinheiro: outflowClassification.caixaCegoDinheiro,
      caixaCegoSangria: outflowClassification.caixaCegoSangria,
      drawerDiagnosis: baseCashDrawer.drawerDiagnosis,
      saidasDetalhadas: [
        ...outflowClassification.items,
        ...(manualOutflowDetails || []).map((m) => ({ ...m, kind: m?.kind || 'justificativa' }))
      ]
    },
    systemItems,
    realItems,
    activeRealItems,
    matchedPairs,
    suggestions,
    missingInBank,
    extraInBank,
    outOfPeriodItems,
    nonPdvItems,
    notAuthorizedItems,
    deduplicatedItems,
    debitAuditItems,
    crossDayDeductedByCat,
    detectedUtcCutoffTerminals: utcLeakResult.detectedTerminals,
    financialMetrics: {
      totalMdrFeeCents,
      totalNetDigitalCents,
      cancelledCount: effectiveCancelledCount,
      cancelledCents: effectiveCancelledCents,
      cancelledItems: txtSum.cancelledItems || [],
      internalConsumptionCents: txtSum.consumoInternoCents || summaryTxtFile?.summary?.consumoInternoCents || pdvTotals.consumoInterno,
      internalConsumptionCostCents: Number(summaryTxtFile?.summary?.consumoInternoCustoCents || auditInsights.internalConsumptionCostCents || 0),
      discountsCents: effectiveDiscountsCents,
      effectiveProductDiscountsCents,
      discountsRepresentFeeRemovalsOnly,
      phantomDiscountCents,
      deliveryFeeCents: txtSum.taxaEntregaCents || 0,
      serviceFeeCents: txtSum.taxaCasaCents || 0,
      fiscalCouponsCount: Number(txtSum.cuponsQtd || 0),
      fiscalCouponsCents: Number(txtSum.cuponsCents || 0),
      grossBillingCents: Number(summaryTxtFile?.summary?.faturamentoBrutoCents || txtSum.vendasNoGeralCents || 0),
      netBillingCents: Number(summaryTxtFile?.summary?.faturamentoLiquidoCents || 0),
      supplierPaymentsCents: Number(saidasPagamentosCents || summaryTxtFile?.summary?.pagamentoFornecedoresCents || 0),
      shiftStartTime: String(txtSum.startTime || ''),
      shiftEndTime: String(txtSum.endTime || ''),
      pendingDebtors: txtSum.pendingDebtors || [],
      receivedPendingPayments: receivedPendingList,
      receivedPendingTotalCents: txtSum.receivedPendingTotalCents || pagtoNpPixCents,
      guestCount: txtSum.guestCount || 0,
      mesaAverageTicketPerGuestCents:
        Number(txtSum.mesaAvgTicketPerGuestCents || 0) > 0
          ? Number(txtSum.mesaAvgTicketPerGuestCents)
          : (txtSum.guestCount > 0 && mesaPdvSalesCents > 0 ? Math.round(mesaPdvSalesCents / txtSum.guestCount) : 0),
      overallAverageTicketPerGuestCents:
        txtSum.guestCount > 0 ? Math.round((pdvTotals.pix + pdvTotals.cartao + pdvTotals.dinheiro) / txtSum.guestCount) : 0,
      averageTicketCents:
        Number(txtSum.mesaAvgTicketPerGuestCents || 0) > 0
          ? Number(txtSum.mesaAvgTicketPerGuestCents)
          : (txtSum.guestCount > 0 ? Math.round((pdvTotals.pix + pdvTotals.cartao + pdvTotals.dinheiro) / txtSum.guestCount) : 0),
      pixBreakdown,
      pixComposition,
      blindControlDiffs,
      cardBreakdown
    }
  };
}
