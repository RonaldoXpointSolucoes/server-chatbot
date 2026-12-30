import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  CheckCheck,
  CheckCircle2,
  AlertTriangle,
  Link2,
  RotateCcw,
  EyeOff,
  Ban,
  Search,
  ShoppingBag,
  X,
  Filter,
  Sparkles,
  ArrowUpDown,
  ArrowLeftRight,
  Clock,
  Table2,
  Calendar,
  Truck,
  FileSpreadsheet,
  Tag
} from 'lucide-react';
import {
  CashMirrorRow,
  CashOutflowResolution,
  CashReconciliationItem,
  CashReconciliationResult,
  ParsedCashFileResult,
  CashSuggestion,
  formatCents,
  normalizeDrawerDiagnosisReason
} from '../../types/cashReconciliation';
import {
  RECONCILIATION_GLOSSARY,
  buildLinkableSystemPool,
  buildMirrorRowDetails,
  filterAndSortDetailItems,
  filterMatchedPairsForDetail,
  findBestCandidateForSobra,
  formatDateBr,
  formatDateHeaderBadge,
  resolveDetailPanelDefaultTab
} from '../../utils/cashReconciliationServiceHelper.mjs';
import { CashManualReconciliationTable } from './CashManualReconciliationTable';
import { CashOperationDetailModal } from './CashOperationDetailModal';
import { CashOutflowOriginModal } from './CashOutflowOriginModal';
import type { CashSessionRow } from '../../services/cashReconciliationService';
import { CashSuggestionCard } from './CashSuggestionCard';
import {
  evaluateNonPdvTransferCandidate,
  extractOfxOriginPattern
} from '../../utils/cashFormulaRules.mjs';
import {
  CashItemSourceBadges,
  CashOriginStatusPill,
  PdvModuleBadge
} from './CashSourceBadge';
import {
  computeOutflowDrawerSurplusMatch,
  findOutflowResolution,
  getOutflowResolutionMeta
} from '../../utils/cashOutflowResolutionHelper.mjs';
import { describeItemReportProvenance } from '../../utils/cashItemProvenanceHelper.mjs';
import {
  computePendingChecklistState,
  hasPendingItemTxtDebtor,
  markMultiplePendingItemsOk,
  markPendingItemOk,
  undoLastPendingOk,
  unmarkPendingItemOk
} from '../../utils/cashPendingChecklistHelper.mjs';

export type CashSystemCategoryTarget = 'dinheiro' | 'cartao' | 'pix' | 'pendente';
type DetailTabKey = 'sobras' | 'faltas' | 'tabela' | 'sugestoes' | 'conciliados' | 'todos';
type DetailSortKey = 'amount_desc' | 'time_asc' | 'amount_asc' | 'time_desc';

const CATEGORY_LABELS: Record<string, string> = {
  dinheiro: 'Dinheiro',
  cartao: 'Cartão',
  pix: 'Pix',
  pendente: 'Pendente'
};

const SOURCE_LABELS: Record<string, string> = {
  ofx: 'OFX Banco',
  rede: 'Rede',
  c6pay: 'C6 Pay',
  pdv: 'PDV'
};

function itemMatchesQuery(it: CashReconciliationItem, qLower: string): boolean {
  if (!qLower) return true;
  const brVal = (Number(it.amountCents || 0) / 100).toFixed(2).replace('.', ',');
  const debtorText = [it.metadata?.debtorName, ...(it.metadata?.debtorCandidates || [])]
    .filter(Boolean)
    .join(' ');
  return `${it.description} ${debtorText} ${it.referenceCode} ${it.operatorName} ${it.terminalName} ${it.source} ${it.timeStr} ${(it.amountCents / 100).toFixed(2)} ${brVal}`
    .toLowerCase()
    .includes(qLower);
}

interface ReconciliationBridgeData {
  extraCents: number;
  missingCents: number;
  netPendingCents: number;
  crossCategoryRealInCents: number;
  crossCategorySysOutCents: number;
  crossCategoryNetCents: number;
  sameCategoryDeltaCents: number;
  otherDeltaCents: number;
  mirrorDiffCents: number;
  posPixCompensatedCents?: number;
  relConfHeaderDeltaCents?: number;
  matchedRoundingDeltaCents?: number;
  digitalConsolidatedDiffCents?: number;
  hasDigitalCrossCompensation?: boolean;
  crossCategoryPairs: NonNullable<CashReconciliationResult['matchedPairs']>;
}

interface MirrorSaidaDetalhadaItem {
  label: string;
  amountCents: number;
  effectiveAmountCents?: number;
  reversedCents?: number;
  isSangria: boolean;
  kind?: string;
  source?: string;
  includedInRelConfPagamentos?: boolean;
  isManualAdjustment?: boolean;
  direction?: 'outflow' | 'inflow';
  operator?: string;
  outflowCategory?: string;
  detailNote?: string;
  outflowKey?: string;
  occurrenceIndex?: number;
  resolution?: CashOutflowResolution | null;
}

interface CashMirrorRowDetailPanelProps {
  row: CashMirrorRow;
  switchableRows?: CashMirrorRow[];
  result: CashReconciliationResult;
  parsedFiles?: ParsedCashFileResult[];
  outflowNotesByKey?: Record<string, string>;
  outflowResolutionsByKey?: Record<string, CashOutflowResolution>;
  verifiedPendingIds?: string[];
  onUpdateVerifiedPendingIds?: (nextIds: string[]) => void;
  historicalSessions?: CashSessionRow[];
  onSaveOutflowNote?: (noteKey: string, note: string) => void;
  onResolveOutflow?: (outflowKey: string, resolution: CashOutflowResolution | null) => void;
  onApplyPreviousFundo?: (cents: number) => void;
  onSelectMirrorKey?: (key: string) => void;
  onConfirmSuggestion: (suggestionId: string) => void;
  onRejectSuggestion: (suggestionId: string) => void;
  onManualLink: (systemIds: string[], realIds: string[], note?: string) => void;
  onIgnoreItem: (side: 'system' | 'real', id: string) => void;
  onIgnoreRealItems?: (realIds: string[]) => void;
  onAlwaysIgnoreOfxOrigin?: (item: CashReconciliationItem) => void;
  onReclassifySystemItem: (systemId: string, targetCategory: CashSystemCategoryTarget | null) => void;
  onReclassifySystemItems?: (systemIds: string[], targetCategory: CashSystemCategoryTarget) => void;
  onInspectInRawReport?: (item: CashReconciliationItem) => void;
  onEditPosNickname?: (terminalCode: string, acquirer?: string) => void;
  onClose: () => void;
}

export function CashMirrorRowDetailPanel({
  row,
  switchableRows = [],
  result,
  parsedFiles = [],
  outflowNotesByKey = {},
  outflowResolutionsByKey = {},
  verifiedPendingIds = [],
  onUpdateVerifiedPendingIds,
  historicalSessions = [],
  onSaveOutflowNote,
  onResolveOutflow,
  onApplyPreviousFundo,
  onSelectMirrorKey,
  onConfirmSuggestion,
  onRejectSuggestion,
  onManualLink,
  onIgnoreItem,
  onIgnoreRealItems,
  onAlwaysIgnoreOfxOrigin,
  onReclassifySystemItem,
  onReclassifySystemItems,
  onInspectInRawReport,
  onEditPosNickname,
  onClose
}: CashMirrorRowDetailPanelProps) {
  const details = useMemo(() => buildMirrorRowDetails(result, row.key), [result, row.key]);

  const {
    categories,
    matchedPairs,
    suggestions,
    missingItems,
    extraItems,
    systemCategoryItems,
    reclassifiedOutItems,
    pendingDebtors,
    saidasDetalhadas,
    reconciliationBridge
  } = details as {
    categories: string[];
    matchedPairs: NonNullable<CashReconciliationResult['matchedPairs']>;
    suggestions: CashSuggestion[];
    missingItems: CashReconciliationItem[];
    extraItems: CashReconciliationItem[];
    systemCategoryItems: CashReconciliationItem[];
    reclassifiedOutItems: CashReconciliationItem[];
    pendingDebtors: Array<{ debtor: string; amountCents: number }>;
    saidasDetalhadas: MirrorSaidaDetalhadaItem[];
    reconciliationBridge: ReconciliationBridgeData;
  };

  const diff = Number(row.diffCents || 0);
  const [searchTerm, setSearchTerm] = useState('');
  const [activeTab, setActiveTab] = useState<DetailTabKey>(() =>
    resolveDetailPanelDefaultTab({
      diffCents: diff,
      extraCount: extraItems.length,
      missingCount: missingItems.length,
      suggestionsCount: suggestions.length,
      matchedCount: matchedPairs.length
    }) as DetailTabKey
  );
  const [sourceFilter, setSourceFilter] = useState<string>('all');
  const [sortBy, setSortBy] = useState<DetailSortKey>('amount_desc');
  const [onlyMadrugada, setOnlyMadrugada] = useState(false);
  const [onlyWithCandidate, setOnlyWithCandidate] = useState(false);
  const [onlyDeliveryItems, setOnlyDeliveryItems] = useState(false);
  const [pendingQueueTab, setPendingQueueTab] = useState<'to_verify' | 'verified' | 'all'>('to_verify');
  const [linkingSystemId, setLinkingSystemId] = useState<string | null>(null);
  const [linkingRealId, setLinkingRealId] = useState<string>('');
  const [linkingExtraId, setLinkingExtraId] = useState<string | null>(null);
  const [linkingExtraSysId, setLinkingExtraSysId] = useState<string>('');
  const [inspectedOp, setInspectedOp] = useState<{
    item: CashReconciliationItem;
    paired: CashReconciliationItem[];
  } | null>(null);
  const [selectedOutflowOrigin, setSelectedOutflowOrigin] = useState<MirrorSaidaDetalhadaItem | null>(null);

  const defaultTabArgsRef = useRef({
    diffCents: Number(row.diffCents || 0),
    extraCount: extraItems.length,
    missingCount: missingItems.length,
    suggestionsCount: suggestions.length,
    matchedCount: matchedPairs.length
  });
  defaultTabArgsRef.current = {
    diffCents: Number(row.diffCents || 0),
    extraCount: extraItems.length,
    missingCount: missingItems.length,
    suggestionsCount: suggestions.length,
    matchedCount: matchedPairs.length
  };

  useEffect(() => {
    setSourceFilter('all');
    setOnlyMadrugada(false);
    setOnlyWithCandidate(false);
    setOnlyDeliveryItems(false);
    setPendingQueueTab('to_verify');
    setSortBy('amount_desc');
    setActiveTab(resolveDetailPanelDefaultTab(defaultTabArgsRef.current) as DetailTabKey);
  }, [row.key]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !inspectedOp) onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose, inspectedOp]);

  const pairedByItemId = useMemo(() => {
    const map = new Map<string, CashReconciliationItem[]>();
    for (const pair of matchedPairs) {
      const combined = [...(pair.systemItems || []), ...(pair.realItems || [])];
      for (const item of combined) {
        map.set(item.id, combined);
      }
    }
    return map;
  }, [matchedPairs]);

  const matchedIds = useMemo(() => {
    const ids = new Set<string>();
    for (const m of matchedPairs) {
      for (const s of m.systemItems || []) ids.add(s.id);
    }
    return ids;
  }, [matchedPairs]);

  const allExtras = result.extraInBank || [];

  const linkableSystemPool = useMemo(
    () => buildLinkableSystemPool(result) as CashReconciliationItem[],
    [result]
  );

  const candidateByExtraId = useMemo(() => {
    const map = new Map<
      string,
      { item: CashReconciliationItem; amountDiffCents: number; isExactAmount: boolean; timeDiffSec: number }
    >();
    for (const ex of extraItems) {
      const cand = findBestCandidateForSobra(ex, linkableSystemPool, 200);
      if (cand) map.set(ex.id, cand);
    }
    return map;
  }, [extraItems, linkableSystemPool]);

  const extraSourceCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const ex of extraItems) {
      const src = String(ex.source || 'outro').toLowerCase();
      counts.set(src, (counts.get(src) || 0) + 1);
    }
    return Array.from(counts.entries());
  }, [extraItems]);

  const madrugadaExtrasCount = useMemo(
    () => extraItems.filter((ex) => Number(ex.secondsOfDay || 0) < 5 * 3600).length,
    [extraItems]
  );

  const qLower = searchTerm.trim().toLowerCase();
  const filteredMissing = useMemo(
    () =>
      filterAndSortDetailItems(missingItems, {
        query: searchTerm,
        sourceFilter: 'all',
        sortBy
      }) as CashReconciliationItem[],
    [missingItems, searchTerm, sortBy]
  );

  const filteredExtra = useMemo(
    () =>
      filterAndSortDetailItems(extraItems, {
        query: searchTerm,
        sourceFilter,
        sortBy,
        onlyMadrugada,
        onlyWithCandidate,
        candidateMap: candidateByExtraId
      }) as CashReconciliationItem[],
    [extraItems, searchTerm, sourceFilter, sortBy, onlyMadrugada, onlyWithCandidate, candidateByExtraId]
  );

  const filteredMatchedPairs = useMemo(
    () =>
      filterMatchedPairsForDetail(matchedPairs, {
        query: searchTerm,
        sourceFilter
      }) as NonNullable<CashReconciliationResult['matchedPairs']>,
    [matchedPairs, searchTerm, sourceFilter]
  );

  const deliverySystemItemsCount = useMemo(
    () =>
      systemCategoryItems.filter((it) =>
        /\b(delivery|entrega|ifood|motoboy)\b/i.test(
          `${it.metadata?.orderDetail?.module || ''} ${it.description || ''}`
        )
      ).length,
    [systemCategoryItems]
  );

  const sortedSystemItems = useMemo(() => {
    const filtered = systemCategoryItems.filter((it) => {
      if (!itemMatchesQuery(it, qLower)) return false;
      if (onlyDeliveryItems) {
        const isDeliv = /\b(delivery|entrega|ifood|motoboy)\b/i.test(
          `${it.metadata?.orderDetail?.module || ''} ${it.description || ''}`
        );
        if (!isDeliv) return false;
      }
      return true;
    });
    const absDrawerShortage = row.key === 'saldo_dinheiro' && diff < -100 ? Math.abs(diff) : 0;
    filtered.sort((a, b) => {
      const aMatched = matchedIds.has(a.id) ? 1 : 0;
      const bMatched = matchedIds.has(b.id) ? 1 : 0;
      if (aMatched !== bMatched) return aMatched - bMatched;
      if (absDrawerShortage > 0) {
        const aExact = Math.abs(Number(a.amountCents || 0) - absDrawerShortage) <= 5 ? 0 : 1;
        const bExact = Math.abs(Number(b.amountCents || 0) - absDrawerShortage) <= 5 ? 0 : 1;
        if (aExact !== bExact) return aExact - bExact;
      }
      if (sortBy === 'amount_desc') return Number(b.amountCents || 0) - Number(a.amountCents || 0);
      if (sortBy === 'amount_asc') return Number(a.amountCents || 0) - Number(b.amountCents || 0);
      if (sortBy === 'time_desc') return Number(b.secondsOfDay || 0) - Number(a.secondsOfDay || 0);
      return (a.secondsOfDay || 0) - (b.secondsOfDay || 0);
    });
    return filtered;
  }, [systemCategoryItems, matchedIds, qLower, onlyDeliveryItems, row.key, diff, sortBy]);

  const pendingChecklist = useMemo(
    () =>
      computePendingChecklistState({
        pendingItems: row.key === 'pendentes' ? systemCategoryItems : [],
        verifiedPendingIds,
        pendingDebtors
      }) as {
        totalCount: number;
        verifiedCount: number;
        remainingCount: number;
        totalCents: number;
        verifiedCents: number;
        remainingCents: number;
        progressPct: number;
        isFullyVerified: boolean;
        orderedVerifiedIds: string[];
        verifiedIdSet: Set<string>;
        toVerifyItems: CashReconciliationItem[];
        verifiedItems: CashReconciliationItem[];
        hasTxtDebtorsReport: boolean;
        txtDebtorsTotalCents: number;
        hasTxtDivergence: boolean;
        unmatchedTxtItems: CashReconciliationItem[];
        unmatchedTxtIdSet: Set<string>;
        txtMatchedUnverifiedIds: string[];
        lastVerifiedItem: CashReconciliationItem | null;
      },
    [row.key, systemCategoryItems, verifiedPendingIds, pendingDebtors]
  );

  const visibleSystemItems = useMemo(() => {
    if (row.key !== 'pendentes') return sortedSystemItems;
    if (pendingQueueTab === 'to_verify') {
      return sortedSystemItems.filter((it) => !pendingChecklist.verifiedIdSet.has(String(it.id)));
    }
    if (pendingQueueTab === 'verified') {
      return sortedSystemItems.filter((it) => pendingChecklist.verifiedIdSet.has(String(it.id)));
    }
    return sortedSystemItems;
  }, [row.key, sortedSystemItems, pendingQueueTab, pendingChecklist.verifiedIdSet]);

  const matchedTotalCents = matchedPairs.reduce((acc, m) => acc + Number(m.amountCents || 0), 0);
  const filteredExtraCents = filteredExtra.reduce((acc, ex) => acc + Number(ex.amountCents || 0), 0);
  const hasRede12hPairs = matchedPairs.some((p) => String(p.reasonText || '').includes('12h'));
  const ac = result.reportCompleteness?.activeChannels;
  const hasOfxPairs = matchedPairs.some((p) => (p.realItems || []).some((r) => String(r.source || '').toLowerCase() === 'ofx'));
  const hasRedePairs = matchedPairs.some((p) => (p.realItems || []).some((r) => String(r.source || '').toLowerCase() === 'rede'));
  const hasC6PayPairs = matchedPairs.some((p) => (p.realItems || []).some((r) => String(r.source || '').toLowerCase() === 'c6pay'));
  const showOfxSourceFilter = Boolean(ac?.hasOfx || ac?.expectsOfx || hasOfxPairs);
  const showRedeSourceFilter = Boolean(ac?.hasRede || ac?.expectsRede || hasRedePairs || Number(result.financialMetrics?.cardBreakdown?.redeCardCents || 0) > 0);
  const showC6PaySourceFilter = Boolean(ac?.hasC6Pay || ac?.expectsC6Pay || hasC6PayPairs || Number(result.financialMetrics?.cardBreakdown?.c6PayCardCents || 0) > 0);

  const resolvedRelConfHeaderDeltaCents =
    reconciliationBridge.relConfHeaderDeltaCents !== undefined
      ? Number(reconciliationBridge.relConfHeaderDeltaCents || 0)
      : Number(reconciliationBridge.otherDeltaCents || 0) - Number(reconciliationBridge.sameCategoryDeltaCents || 0);
  const resolvedMatchedRoundingDeltaCents =
    reconciliationBridge.matchedRoundingDeltaCents !== undefined
      ? Number(reconciliationBridge.matchedRoundingDeltaCents || 0)
      : Number(reconciliationBridge.sameCategoryDeltaCents || 0);

  const cardMirrorRow = useMemo(
    () => (result.mirrorRows || []).find((r) => r.key === 'cartao') || null,
    [result.mirrorRows]
  );
  const pixMirrorRow = useMemo(
    () => (result.mirrorRows || []).find((r) => r.key === 'pix') || null,
    [result.mirrorRows]
  );
  const redePixCents = Number(result.financialMetrics?.pixBreakdown?.redePixCents || 0);
  const c6PosPixCents = Number(result.financialMetrics?.pixBreakdown?.c6PayPostCutoffCents || 0);
  const posPixTotalCents = redePixCents + c6PosPixCents;
  const sysPixCents = Number(pixMirrorRow?.systemCents || 0);
  const isDigitalCardOrPixRow = row.key === 'cartao' || row.key === 'pix';
  const showDigitalConsolidatedBridge =
    isDigitalCardOrPixRow &&
    Boolean(
      reconciliationBridge.hasDigitalCrossCompensation ||
        (posPixTotalCents > 0 && sysPixCents === 0) ||
        reconciliationBridge.crossCategoryNetCents !== 0
    );
  const consolidatedDigitalDiffCents =
    reconciliationBridge.digitalConsolidatedDiffCents !== undefined
      ? Number(reconciliationBridge.digitalConsolidatedDiffCents || 0)
      : Number(cardMirrorRow?.diffCents || 0) + Number(pixMirrorRow?.diffCents || 0);
  const formatSignedCents = (val: number) =>
    `${val > 0 ? '+' : val < 0 ? '-' : ''}${formatCents(Math.abs(val))}`;
  const crossCompLabel =
    row.key === 'cartao'
      ? '⇄ Compensado c/ PIX Maquininha'
      : row.key === 'pix'
        ? '⇄ Compensado c/ Cartão PDV'
        : '⇄ Compensado entre canais';
  const targetChoicesForCategory = (cat: string): CashSystemCategoryTarget[] =>
    (['dinheiro', 'cartao', 'pix', 'pendente'] as CashSystemCategoryTarget[]).filter((c) => c !== cat);

  const detailTabs: Array<{ key: DetailTabKey; label: string; count: number; badgeClass: string }> = [
    {
      key: 'sobras',
      label: 'Sobras no Banco',
      count: extraItems.length,
      badgeClass: 'bg-indigo-500/20 text-indigo-700 dark:text-indigo-300'
    },
    {
      key: 'faltas',
      label: 'Faltas no PDV',
      count: missingItems.length,
      badgeClass: 'bg-rose-500/20 text-rose-700 dark:text-rose-300'
    },
    {
      key: 'tabela',
      label: 'Tabela Lado a Lado',
      count: missingItems.length + extraItems.length,
      badgeClass: 'bg-cyan-500/20 text-cyan-700 dark:text-cyan-300'
    },
    {
      key: 'sugestoes',
      label: 'Sugestões',
      count: suggestions.length,
      badgeClass: 'bg-amber-500/20 text-amber-700 dark:text-amber-300'
    },
    {
      key: 'conciliados',
      label: 'Conciliados Auto',
      count: matchedPairs.length,
      badgeClass: 'bg-emerald-500/20 text-emerald-700 dark:text-emerald-300'
    },
    {
      key: 'todos',
      label: 'Todos do PDV',
      count: systemCategoryItems.length,
      badgeClass: 'bg-slate-200 dark:bg-[#2a3942] text-slate-700 dark:text-[#aebac1]'
    }
  ];

  const modalContent = (
    <div
      className="fixed inset-0 z-[9999] bg-slate-950/80 backdrop-blur-sm sm:p-3 lg:p-4 flex items-stretch justify-center"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={`Conciliação Detalhada — ${row.label}`}
    >
      <div
        className="w-full h-full rounded-none sm:rounded-2xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#0b141a] shadow-2xl flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Cabeçalho Sticky Full-Screen */}
        <div className="shrink-0 border-b border-slate-200 dark:border-[#2a3942] bg-slate-50/95 dark:bg-[#202c33] px-4 sm:px-6 pt-4 pb-3 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2.5">
              <h3 className="text-base sm:text-lg font-black text-slate-900 dark:text-white">
                Conciliação Detalhada — {row.label}
              </h3>
              {result.referenceDate && (
                <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-[#00a884]/15 border border-[#00a884]/35 text-[11px] font-black text-[#008f6f] dark:text-[#00e5a8]">
                  <Calendar size={11} /> Caixa: {formatDateHeaderBadge(result.referenceDate, result.periodEnd || result.referenceDate)}
                </span>
              )}
              <span
                className={`px-2.5 py-0.5 rounded-full text-xs font-black tabular-nums ${
                  row.isExcludedFromScope
                    ? 'bg-slate-500/15 text-slate-600 dark:text-slate-300'
                    : Math.abs(diff) <= 1
                      ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400'
                      : diff < 0
                        ? 'bg-rose-500/15 text-rose-700 dark:text-rose-400'
                        : 'bg-indigo-500/15 text-indigo-700 dark:text-indigo-400'
                }`}
              >
                {row.isExcludedFromScope
                  ? 'Opcional • Fora do Foco Vendas'
                  : `Diferença: ${diff > 0 ? '+' : ''}${formatCents(diff)}`}
              </span>
            </div>

            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-2 min-h-[38px] rounded-xl border border-slate-300 dark:border-[#2a3942] bg-white dark:bg-[#111b21] text-xs font-bold text-slate-700 dark:text-[#e9edef] hover:border-[#00a884] active:scale-95 transition-all flex items-center gap-1.5"
            >
              <X size={15} /> Fechar (Esc)
            </button>
          </div>

          {/* Barra de Resumo + Troca Rápida de Linha */}
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-2.5">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="px-3 py-1.5 rounded-xl bg-white dark:bg-[#111b21] border border-slate-200 dark:border-[#2a3942] font-semibold">
                Sistema: <strong className="tabular-nums text-slate-900 dark:text-white">{formatCents(row.systemCents)}</strong>
              </span>
              <span className="px-3 py-1.5 rounded-xl bg-white dark:bg-[#111b21] border border-slate-200 dark:border-[#2a3942] font-semibold">
                Real: <strong className="tabular-nums text-emerald-600 dark:text-emerald-400">{formatCents(row.realCents)}</strong>
              </span>
              <span className="px-2.5 py-1.5 rounded-xl bg-slate-200/70 dark:bg-[#111b21] text-[11px] font-bold text-slate-600 dark:text-[#aebac1]">
                {matchedPairs.length} conciliado(s) • {suggestions.length} sugestão(ões) • {missingItems.length} faltando(s) • {extraItems.length} sobra(s)
              </span>
            </div>

            {switchableRows.length > 1 && onSelectMirrorKey && (
              <div className="flex flex-wrap items-center gap-1">
                {switchableRows.map((sr) => (
                  <button
                    key={sr.key}
                    type="button"
                    onClick={() => onSelectMirrorKey(sr.key)}
                    className={`px-2.5 py-1.5 rounded-lg text-[11px] font-bold active:scale-95 transition-all ${
                      sr.key === row.key
                        ? 'bg-[#00a884] text-white'
                        : 'bg-white dark:bg-[#111b21] border border-slate-200 dark:border-[#2a3942] text-slate-600 dark:text-[#aebac1] hover:border-[#00a884]'
                    }`}
                  >
                    {sr.label}
                  </button>
                ))}
              </div>
            )}
          </div>

          {(row.isAuto ||
            reconciliationBridge.extraCents > 0 ||
            reconciliationBridge.missingCents > 0 ||
            reconciliationBridge.crossCategoryNetCents !== 0 ||
            resolvedRelConfHeaderDeltaCents !== 0 ||
            resolvedMatchedRoundingDeltaCents !== 0) && (
            <div className="space-y-2">
              <div className="flex flex-wrap items-center gap-1.5 rounded-xl border border-slate-200/80 dark:border-[#2a3942] bg-white/80 dark:bg-[#111b21]/80 px-3 py-2 text-[11px]">
                <span className="font-black uppercase tracking-wider text-slate-500 dark:text-[#8696a0] mr-1">
                  Composição da diferença:
                </span>
                <button
                  type="button"
                  onClick={() => setActiveTab('sobras')}
                  className="px-2 py-0.5 rounded-lg bg-indigo-500/10 text-indigo-700 dark:text-indigo-300 font-bold hover:bg-indigo-500/20 tabular-nums transition-colors"
                  title="Clique para ir para Sobras no Banco / Maquininha"
                >
                  + Sobras: {formatCents(reconciliationBridge.extraCents)}
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab('faltas')}
                  className="px-2 py-0.5 rounded-lg bg-rose-500/10 text-rose-700 dark:text-rose-300 font-bold hover:bg-rose-500/20 tabular-nums transition-colors"
                  title="Clique para ir para Faltas no PDV"
                >
                  − Faltas: {formatCents(reconciliationBridge.missingCents)}
                </button>
                {reconciliationBridge.crossCategoryNetCents !== 0 && (
                  <button
                    type="button"
                    onClick={() => setActiveTab('conciliados')}
                    className="px-2 py-0.5 rounded-lg bg-emerald-500/12 border border-emerald-500/30 text-emerald-700 dark:text-emerald-300 font-bold hover:bg-emerald-500/20 tabular-nums transition-colors"
                    title="Vendas conciliadas cruzando formas de pagamento (ex.: PDV lançou Cartão e cliente pagou via PIX na maquininha)"
                  >
                    {crossCompLabel}: {reconciliationBridge.crossCategoryNetCents > 0 ? '+' : '−'}
                    {formatCents(Math.abs(reconciliationBridge.crossCategoryNetCents))}
                  </button>
                )}
                {resolvedRelConfHeaderDeltaCents !== 0 && (
                  <span
                    className="px-2 py-0.5 rounded-lg bg-amber-500/10 border border-amber-500/25 text-amber-700 dark:text-amber-300 font-bold tabular-nums"
                    title="Diferença entre o total consolidado na RelConferencia e a soma individual dos itens desta categoria na PlanilhaRecebimento"
                  >
                    {resolvedRelConfHeaderDeltaCents > 0 ? '+' : '−'} Dif. Resumo RelConferencia × Planilha PDV:{' '}
                    {formatCents(Math.abs(resolvedRelConfHeaderDeltaCents))}
                  </span>
                )}
                {resolvedMatchedRoundingDeltaCents !== 0 && (
                  <span
                    className="px-2 py-0.5 rounded-lg bg-slate-500/10 border border-slate-400/25 text-slate-700 dark:text-slate-300 font-bold tabular-nums"
                    title="Centavos de arredondamento nos vínculos conciliados dentro da tolerância"
                  >
                    {resolvedMatchedRoundingDeltaCents > 0 ? '+' : '−'} Arredondamento vínculos:{' '}
                    {formatCents(Math.abs(resolvedMatchedRoundingDeltaCents))}
                  </span>
                )}
                <span className="ml-auto font-black text-slate-800 dark:text-white tabular-nums">
                  = {diff > 0 ? '+' : ''}{formatCents(diff)}
                </span>
              </div>

              {showDigitalConsolidatedBridge && (
                <div className="rounded-xl border border-teal-500/35 bg-gradient-to-r from-teal-500/10 via-cyan-500/5 to-indigo-500/10 px-3.5 py-2.5 flex flex-col lg:flex-row lg:items-center justify-between gap-2 text-xs">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-teal-500/20 border border-teal-500/35 text-teal-800 dark:text-teal-200 font-black tabular-nums">
                      <ArrowLeftRight size={13} className="shrink-0" />
                      Consolidado Vendas Digitais (Cartão + PIX Maquininha):{' '}
                      {formatSignedCents(consolidatedDigitalDiffCents)}
                    </span>
                  </div>
                  <p className="text-[11px] font-medium text-slate-700 dark:text-[#d1d7db] leading-snug">
                    {sysPixCents === 0 && posPixTotalCents > 0
                      ? `O PDV lançou todas as vendas em Cartão, mas ${formatCents(posPixTotalCents)} entraram via PIX na maquininha. Somando Cartão (${formatSignedCents(Number(cardMirrorRow?.diffCents || 0))}) + PIX (${formatSignedCents(Number(pixMirrorRow?.diffCents || 0))}), a diferença real das vendas digitais é exatamente igual ao painel principal.`
                      : `Parte das vendas em Cartão no PDV entrou via PIX na maquininha (${formatCents(posPixTotalCents || Math.abs(reconciliationBridge.crossCategoryNetCents))}). Somando Cartão (${formatSignedCents(Number(cardMirrorRow?.diffCents || 0))}) + PIX (${formatSignedCents(Number(pixMirrorRow?.diffCents || 0))}), a diferença real das vendas digitais é exatamente igual ao painel principal.`}
                  </p>
                </div>
              )}
            </div>
          )}

          {/* Abas Focadas no Problema + Filtros Auxiliares de Conciliação */}
          <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-2.5 pt-1">
            <div className="flex items-center gap-1.5 overflow-x-auto pb-1 xl:pb-0">
              {detailTabs.map((tab) => {
                const isActive = activeTab === tab.key;
                return (
                  <button
                    key={tab.key}
                    type="button"
                    onClick={() => {
                      setActiveTab(tab.key);
                      setSourceFilter('all');
                      setOnlyMadrugada(false);
                      setOnlyWithCandidate(false);
                    }}
                    className={`px-3 py-2 min-h-[38px] rounded-xl text-xs font-bold whitespace-nowrap flex items-center gap-1.5 border active:scale-95 transition-all ${
                      isActive
                        ? 'border-[#00a884] bg-[#00a884]/15 text-[#008f6f] dark:text-[#00a884]'
                        : 'border-slate-200 dark:border-[#2a3942] bg-white/80 dark:bg-[#111b21] text-slate-600 dark:text-[#aebac1] hover:border-[#00a884]/50'
                    }`}
                  >
                    <span>{tab.label}</span>
                    <span className={`px-1.5 py-0.5 rounded-full text-[10px] font-black tabular-nums ${tab.badgeClass}`}>
                      {tab.count}
                    </span>
                  </button>
                );
              })}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="relative min-w-[200px] flex-1 sm:flex-initial">
                <Search size={13} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  placeholder="Buscar valor, cliente, hora, NSU..."
                  className="w-full pl-8 pr-7 py-1.5 min-h-[36px] rounded-xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#111b21] text-xs text-slate-800 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#00a884]"
                />
                {searchTerm && (
                  <button
                    type="button"
                    onClick={() => setSearchTerm('')}
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                    title="Limpar busca"
                  >
                    <X size={12} />
                  </button>
                )}
              </div>

              {(activeTab === 'sobras' || activeTab === 'faltas' || activeTab === 'todos') && (
                <div className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#111b21] px-2.5 py-1 min-h-[36px] text-xs">
                  <ArrowUpDown size={12} className="text-slate-400 shrink-0" />
                  <select
                    value={sortBy}
                    onChange={(e) => setSortBy(e.target.value as DetailSortKey)}
                    aria-label="Ordenação"
                    className="bg-transparent text-xs font-semibold text-slate-700 dark:text-[#e9edef] focus:outline-none"
                  >
                    <option value="amount_desc" className="dark:bg-[#202c33]">Maior Valor ↓</option>
                    <option value="time_asc" className="dark:bg-[#202c33]">Horário ↑</option>
                    <option value="time_desc" className="dark:bg-[#202c33]">Horário ↓</option>
                    <option value="amount_asc" className="dark:bg-[#202c33]">Menor Valor ↑</option>
                  </select>
                </div>
              )}
            </div>
          </div>

          {/* Barra Secundária de Filtros Contextuais por Origem/Regra */}
          {activeTab === 'sobras' && extraItems.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
              <span className="inline-flex items-center gap-1 font-bold text-slate-500 dark:text-[#8696a0] mr-1">
                <Filter size={11} /> Filtrar sobras:
              </span>
              <button
                type="button"
                onClick={() => setSourceFilter('all')}
                className={`px-2.5 py-1 rounded-lg font-bold border transition-all ${
                  sourceFilter === 'all'
                    ? 'bg-indigo-600 border-indigo-600 text-white'
                    : 'bg-white dark:bg-[#111b21] border-slate-200 dark:border-[#2a3942] text-slate-600 dark:text-[#aebac1]'
                }`}
              >
                Todas ({extraItems.length})
              </button>
              {extraSourceCounts.map(([src, count]) => (
                <button
                  key={src}
                  type="button"
                  onClick={() => setSourceFilter(sourceFilter === src ? 'all' : src)}
                  className={`px-2.5 py-1 rounded-lg font-bold border transition-all ${
                    sourceFilter === src
                      ? 'bg-indigo-600 border-indigo-600 text-white'
                      : 'bg-white dark:bg-[#111b21] border-slate-200 dark:border-[#2a3942] text-slate-600 dark:text-[#aebac1]'
                  }`}
                >
                  {SOURCE_LABELS[src] || src.toUpperCase()} ({count})
                </button>
              ))}
              {candidateByExtraId.size > 0 && (
                <button
                  type="button"
                  onClick={() => setOnlyWithCandidate((v) => !v)}
                  className={`px-2.5 py-1 rounded-lg font-bold border inline-flex items-center gap-1 transition-all ${
                    onlyWithCandidate
                      ? 'bg-emerald-600 border-emerald-600 text-white'
                      : 'bg-emerald-500/10 border-emerald-500/30 text-emerald-700 dark:text-emerald-300'
                  }`}
                >
                  <Sparkles size={11} /> Com par possível no PDV ({candidateByExtraId.size})
                </button>
              )}
              {madrugadaExtrasCount > 0 && (
                <button
                  type="button"
                  onClick={() => setOnlyMadrugada((v) => !v)}
                  className={`px-2.5 py-1 rounded-lg font-bold border inline-flex items-center gap-1 transition-all ${
                    onlyMadrugada
                      ? 'bg-amber-600 border-amber-600 text-white'
                      : 'bg-amber-500/10 border-amber-500/30 text-amber-700 dark:text-amber-300'
                  }`}
                >
                  <Clock size={11} /> Horário &lt; 05h ({madrugadaExtrasCount})
                </button>
              )}
            </div>
          )}

          {activeTab === 'conciliados' && matchedPairs.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
              <span className="inline-flex items-center gap-1 font-bold text-slate-500 dark:text-[#8696a0] mr-1">
                <Filter size={11} /> Origem conciliada:
              </span>
              {[
                { key: 'all', label: `Todos (${matchedPairs.length})` },
                ...(showOfxSourceFilter ? [{ key: 'ofx', label: 'OFX Banco' }] : []),
                ...(showRedeSourceFilter ? [{ key: 'rede', label: 'Rede' }] : []),
                ...(showC6PaySourceFilter ? [{ key: 'c6pay', label: 'C6 Pay' }] : []),
                ...(hasRede12hPairs ? [{ key: 'rede_12h', label: 'Rede 12h ajustado' }] : []),
                { key: 'manual', label: 'Manuais / Confirmados' }
              ].map((opt) => (
                <button
                  key={opt.key}
                  type="button"
                  onClick={() => setSourceFilter(sourceFilter === opt.key ? 'all' : opt.key)}
                  className={`px-2.5 py-1 rounded-lg font-bold border transition-all ${
                    sourceFilter === opt.key
                      ? 'bg-emerald-600 border-emerald-600 text-white'
                      : 'bg-white dark:bg-[#111b21] border-slate-200 dark:border-[#2a3942] text-slate-600 dark:text-[#aebac1]'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Corpo Rolável Focado na Aba Ativa */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-6">
          <div className="max-w-7xl mx-auto space-y-4">
            {/* ABA 1: SOBRAS NO BANCO / MAQUININHA */}
            {activeTab === 'sobras' && (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-indigo-500/25 bg-indigo-500/5 px-4 py-3 text-xs">
                  <div className="text-indigo-900 dark:text-indigo-200 space-y-0.5">
                    <p className="font-black uppercase tracking-wider text-indigo-600 dark:text-indigo-400">
                      {RECONCILIATION_GLOSSARY.extra.title} ({filteredExtra.length} de {extraItems.length})
                    </p>
                    <p className="text-[11px] font-semibold">
                      {RECONCILIATION_GLOSSARY.extra.explanation}
                    </p>
                    <p className="text-[10.5px] opacity-85">
                      {RECONCILIATION_GLOSSARY.extra.actionHint}
                    </p>
                  </div>
                  <div className="flex flex-col items-end gap-1.5">
                    <div className="text-right">
                      <span className="text-sm font-black text-indigo-700 dark:text-indigo-300 tabular-nums block">
                        {filteredExtra.length !== extraItems.length
                          ? `Exibindo ${formatCents(filteredExtraCents)} de ${formatCents(reconciliationBridge.extraCents)}`
                          : `Soma das Sobras: ${formatCents(filteredExtraCents)}`}
                      </span>
                      <span className="text-[10.5px] text-indigo-700/80 dark:text-indigo-300/80">
                        Diferença do card ({diff > 0 ? '+' : ''}{formatCents(diff)}) = Sobras − Faltas{reconciliationBridge.crossCategoryNetCents !== 0 ? ' ± trocas' : ''}
                      </span>
                    </div>
                    {(missingItems.length > 0 || extraItems.length > 0) && (
                      <button
                        type="button"
                        onClick={() => setActiveTab('tabela')}
                        className="px-2.5 py-1 rounded-lg bg-cyan-600 hover:bg-cyan-700 text-white text-[11px] font-bold inline-flex items-center gap-1 active:scale-95 transition-all"
                      >
                        <Table2 size={12} /> Abrir em Tabela Lado a Lado
                      </button>
                    )}
                  </div>
                </div>

                {filteredExtra.length === 0 ? (
                  <div className="rounded-2xl border border-slate-200 dark:border-[#2a3942] bg-slate-50/70 dark:bg-[#202c33]/50 py-10 text-center space-y-2">
                    <CheckCircle2 size={30} className="mx-auto text-emerald-500" />
                    <p className="text-xs font-bold text-slate-700 dark:text-[#e9edef]">
                      Nenhuma sobra pendente para os filtros selecionados.
                    </p>
                  </div>
                ) : (
                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
                    {filteredExtra.map((ex) => {
                      const bestCandidate = candidateByExtraId.get(ex.id);
                      const transferHint = evaluateNonPdvTransferCandidate(ex, {
                        openSystemAmounts: missingItems.map((m) => Number(m.amountCents || 0)),
                        avgTicketCents: Number(result.financialMetrics?.averageTicketCents || 0),
                        companyTerms: result.storeName ? [result.storeName] : []
                      }) as { isLikelyTransfer: boolean; reasons: string[]; suggestedPattern: string };
                      const ofxPattern =
                        String(ex.source || '').toLowerCase() === 'ofx'
                          ? transferHint.suggestedPattern || extractOfxOriginPattern(ex.description)
                          : '';
                      const prov = describeItemReportProvenance(ex, result.referenceDate);
                      return (
                        <div
                          key={ex.id}
                          className={`rounded-2xl bg-white dark:bg-[#202c33] border p-3.5 space-y-2.5 shadow-sm transition-all ${
                            transferHint.isLikelyTransfer
                              ? 'border-amber-500/45 bg-amber-500/[0.04]'
                              : 'border-indigo-500/25 hover:border-indigo-500/50'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2 flex-wrap">
                            <div className="flex items-center gap-2 flex-wrap">
                              <CashItemSourceBadges item={ex} sideOverride="real" compact />
                              <span className="text-base font-black text-indigo-600 dark:text-indigo-400 tabular-nums">
                                {formatCents(ex.amountCents)}
                              </span>
                              {transferHint.isLikelyTransfer ? (
                                <span className="px-2 py-0.5 rounded-full bg-amber-500/15 border border-amber-500/35 text-[10px] font-black text-amber-700 dark:text-amber-300">
                                  Possível Transferência / Não-PDV
                                </span>
                              ) : (
                                <CashOriginStatusPill origin="bank_unmatched" compact />
                              )}
                            </div>
                            <span className="px-2 py-0.5 rounded-full bg-slate-100 dark:bg-[#111b21] text-[10.5px] font-bold uppercase text-slate-600 dark:text-[#aebac1]">
                              {formatDateBr(ex.dateStr)} {ex.timeStr}
                            </span>
                          </div>
                          <p className="text-xs font-semibold text-slate-800 dark:text-[#e9edef] break-words">
                            {ex.description}
                          </p>
                          <div className="text-[11px] text-slate-500 dark:text-[#8696a0] flex flex-wrap items-center gap-1.5">
                            {prov.terminalCode && onEditPosNickname ? (
                              <button
                                type="button"
                                onClick={() => onEditPosNickname(prov.terminalCode, ex.source)}
                                className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-500/35 text-[10px] font-black text-cyan-700 dark:text-cyan-300"
                                title="Clique para nomear/editar esta maquininha (ex: POS 01, POS 02)"
                              >
                                <Tag size={10} /> {prov.terminalBadgeText || `PDC ${prov.terminalCode}`}
                              </button>
                            ) : (
                              <span>Terminal: {prov.terminalBadgeText || ex.terminalName || '-'}</span>
                            )}
                            <span>• Ref: {ex.referenceCode || '-'}</span>
                            {prov.shortFileLabel && (
                              <span className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-[#111b21] border border-slate-200 dark:border-[#2a3942] text-[10px] font-semibold text-slate-700 dark:text-[#d1d7db]">
                                📄 {prov.shortFileLabel} {prov.rowBadgeText ? `• ${prov.rowBadgeText}` : ''}
                              </span>
                            )}
                            {prov.financialDetailText && (
                              <span className="text-[10px]">{prov.financialDetailText}</span>
                            )}
                          </div>
                          {(prov.wrongPeriodFileWarning || prov.rawDateNotice) && (
                            <div className="flex flex-wrap gap-1.5">
                              {prov.wrongPeriodFileWarning && (
                                <span className="px-2 py-0.5 rounded-md bg-rose-500/15 border border-rose-500/35 text-[10px] font-black text-rose-700 dark:text-rose-300">
                                  ⚠ {prov.wrongPeriodFileWarning}
                                </span>
                              )}
                              {prov.rawDateNotice && (
                                <span className="px-2 py-0.5 rounded-md bg-amber-500/15 border border-amber-500/35 text-[10px] font-bold text-amber-800 dark:text-amber-300">
                                  ⏰ {prov.rawDateNotice}
                                </span>
                              )}
                            </div>
                          )}
                          {transferHint.isLikelyTransfer && transferHint.reasons.length > 0 && (
                            <p className="text-[10.5px] font-medium text-amber-700 dark:text-amber-300/90">
                              Indício: {transferHint.reasons.join(' • ')}
                            </p>
                          )}

                          {bestCandidate && (
                            <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                              <div className="text-[11px] text-emerald-900 dark:text-emerald-200 min-w-0">
                                <p className="font-black flex items-center gap-1 text-emerald-700 dark:text-emerald-400">
                                  <Sparkles size={11} className="shrink-0" />
                                  {bestCandidate.isExactAmount
                                    ? 'Par com valor idêntico encontrado no PDV:'
                                    : `Par aproximado (dif. ${formatCents(bestCandidate.amountDiffCents)}):`}
                                </p>
                                <p className="truncate font-semibold">
                                  {bestCandidate.item.timeStr} • {bestCandidate.item.description} ({formatCents(bestCandidate.item.amountCents)})
                                </p>
                              </div>
                              <button
                                type="button"
                                onClick={() => onManualLink([bestCandidate.item.id], [ex.id])}
                                className="px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-bold shrink-0 active:scale-95 transition-all"
                              >
                                Vincular Agora
                              </button>
                            </div>
                          )}

                          <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                            {onInspectInRawReport && (
                              <button
                                type="button"
                                onClick={() => onInspectInRawReport(ex)}
                                className="px-2.5 py-1.5 rounded-lg bg-cyan-500/12 hover:bg-cyan-500/25 border border-cyan-500/30 text-cyan-700 dark:text-cyan-300 text-[11px] font-black flex items-center gap-1 active:scale-95 transition-all"
                                title={prov.fileName ? `Abrir "${prov.fileName}" na linha exata` : 'Ver no relatório original'}
                              >
                                <FileSpreadsheet size={11} /> Ver no Relatório
                              </button>
                            )}
                            {linkableSystemPool.length > 0 && (
                              <button
                                type="button"
                                onClick={() => {
                                  setLinkingExtraId(linkingExtraId === ex.id ? null : ex.id);
                                  setLinkingExtraSysId(bestCandidate?.item.id || '');
                                }}
                                className="px-2.5 py-1.5 rounded-lg bg-[#00a884]/15 text-[#00a884] text-[11px] font-bold flex items-center gap-1 active:scale-95 transition-all"
                              >
                                <Link2 size={11} /> Vincular Outro PDV
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => onIgnoreItem('real', ex.id)}
                              className="px-2.5 py-1.5 rounded-lg bg-slate-100 dark:bg-[#111b21] text-[11px] font-bold text-slate-600 dark:text-[#aebac1] hover:text-rose-500 flex items-center gap-1 active:scale-95 transition-all"
                            >
                              <EyeOff size={11} /> Ignorar (Não-PDV)
                            </button>
                            {ofxPattern && onAlwaysIgnoreOfxOrigin && (
                              <button
                                type="button"
                                onClick={() => onAlwaysIgnoreOfxOrigin(ex)}
                                title={`Salvar regra permanente para sempre ignorar "${ofxPattern}" como Não-PDV`}
                                className="px-2.5 py-1.5 rounded-lg border border-rose-500/30 bg-rose-500/10 hover:bg-rose-500/20 text-[11px] font-black text-rose-700 dark:text-rose-300 flex items-center gap-1 active:scale-95 transition-all"
                              >
                                <Ban size={11} /> Sempre Ignorar ({ofxPattern.slice(0, 18)})
                              </button>
                            )}
                          </div>

                          {linkingExtraId === ex.id && (
                            <div className="flex items-center gap-2 pt-1.5">
                              <select
                                value={linkingExtraSysId}
                                onChange={(e) => setLinkingExtraSysId(e.target.value)}
                                className="flex-1 min-w-0 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#111b21] text-xs"
                              >
                                <option value="">Escolha a venda PDV...</option>
                                {linkableSystemPool.map((sys) => (
                                  <option key={sys.id} value={sys.id}>
                                    {formatCents(sys.amountCents)} • {CATEGORY_LABELS[sys.category] || sys.category} • {sys.timeStr} • {sys.description}
                                  </option>
                                ))}
                              </select>
                              <button
                                type="button"
                                disabled={!linkingExtraSysId}
                                onClick={() => {
                                  if (linkingExtraSysId) {
                                    onManualLink([linkingExtraSysId], [ex.id]);
                                    setLinkingExtraId(null);
                                    setLinkingExtraSysId('');
                                  }
                                }}
                                className="px-3 py-1.5 rounded-lg bg-[#00a884] disabled:opacity-40 text-white text-xs font-bold shrink-0"
                              >
                                Vincular
                              </button>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {/* ABA 2: FALTAM NO BANCO / MAQUININHA */}
            {activeTab === 'faltas' && (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-rose-500/25 bg-rose-500/5 px-4 py-3 text-xs">
                  <div className="text-rose-900 dark:text-rose-200 space-y-0.5">
                    <p className="font-black uppercase tracking-wider text-rose-600 dark:text-rose-400">
                      {RECONCILIATION_GLOSSARY.missing.title} ({filteredMissing.length})
                    </p>
                    <p className="text-[11px] font-semibold">
                      {RECONCILIATION_GLOSSARY.missing.explanation}
                    </p>
                    <p className="text-[10.5px] opacity-85">
                      {RECONCILIATION_GLOSSARY.missing.actionHint}
                    </p>
                  </div>
                  {(missingItems.length > 0 || extraItems.length > 0) && (
                    <button
                      type="button"
                      onClick={() => setActiveTab('tabela')}
                      className="px-2.5 py-1.5 rounded-lg bg-cyan-600 hover:bg-cyan-700 text-white text-[11px] font-bold inline-flex items-center gap-1 shrink-0 active:scale-95 transition-all"
                    >
                      <Table2 size={12} /> Abrir em Tabela Lado a Lado
                    </button>
                  )}
                </div>
                {filteredMissing.length === 0 ? (
                  <div className="rounded-2xl border border-slate-200 dark:border-[#2a3942] bg-slate-50/70 dark:bg-[#202c33]/50 py-10 text-center">
                    <p className="text-xs text-slate-500">Nenhuma falta pendente para este filtro.</p>
                  </div>
                ) : (
                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
                    {filteredMissing.map((it) => (
                      <div
                        key={it.id}
                        className="rounded-2xl bg-white dark:bg-[#202c33] border border-rose-500/25 p-3.5 space-y-2 shadow-sm"
                      >
                        <div className="flex items-center justify-between gap-2 flex-wrap">
                          <div className="flex items-center gap-2 flex-wrap">
                            <CashItemSourceBadges item={it} sideOverride="system" pdvTone="rose" compact />
                            <button
                              type="button"
                              onClick={() => setInspectedOp({ item: it, paired: pairedByItemId.get(it.id) || [] })}
                              title="Clique no valor para ver os itens do pedido"
                              className="text-base font-black text-rose-600 dark:text-rose-400 hover:text-[#00a884] dark:hover:text-[#00a884] tabular-nums underline decoration-rose-500/45 hover:decoration-[#00a884] decoration-dotted underline-offset-4 active:scale-95 transition-all"
                            >
                              {formatCents(it.amountCents)}
                            </button>
                            <CashOriginStatusPill origin="pdv_unmatched" compact />
                          </div>
                          <span className="text-[11px] text-slate-500 dark:text-[#8696a0]">
                            {it.timeStr} • {it.operatorName || '-'} • {it.terminalName || '-'}
                          </span>
                        </div>
                        <p className="text-xs font-semibold text-slate-800 dark:text-[#e9edef]">{it.description}</p>
                        {(it.metadata?.debtorName || (it.metadata?.debtorCandidates?.length || 0) > 0) && (
                          <div>
                            {it.metadata?.debtorName ? (
                              <span className="inline-flex items-center px-2 py-0.5 rounded-md bg-cyan-500/15 border border-cyan-500/30 text-[10.5px] font-black text-cyan-800 dark:text-cyan-200">
                                Cliente: {it.metadata.debtorName}
                              </span>
                            ) : (
                              <span className="inline-flex items-center px-2 py-0.5 rounded-md bg-amber-500/15 border border-amber-500/30 text-[10.5px] font-bold text-amber-800 dark:text-amber-200">
                                Possível: {it.metadata?.debtorCandidates?.join(' / ')} (mesmo valor)
                              </span>
                            )}
                          </div>
                        )}
                        {it.metadata?.operationalAlerts?.length ? (
                          <div className="flex flex-wrap gap-1">
                            {it.metadata.operationalAlerts.map((al, alIdx) => (
                              <span
                                key={`${al.code}_${alIdx}`}
                                title={al.detail}
                                className="px-2 py-0.5 rounded-md bg-amber-500/15 border border-amber-500/30 text-[10px] font-bold text-amber-700 dark:text-amber-300"
                              >
                                ⚠ {al.label}
                              </span>
                            ))}
                          </div>
                        ) : null}
                        {it.metadata?.orderDetail && (
                          <p className="text-[11px] text-indigo-600 dark:text-indigo-300 font-medium truncate">
                            {it.metadata.orderDetail.items.length} item(ns):{' '}
                            {it.metadata.orderDetail.items.slice(0, 2).map((x) => `${x.qty}x ${x.displayName}`).join(', ')}
                          </p>
                        )}
                        {(() => {
                          const prov = describeItemReportProvenance(it, result.referenceDate);
                          if (!prov.shortFileLabel && !prov.rowBadgeText && !prov.uniqueDocRef) return null;
                          return (
                            <p className="text-[10px] text-slate-500 dark:text-[#8696a0] flex flex-wrap items-center gap-1.5">
                              {prov.shortFileLabel && (
                                <span className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-[#111b21] border border-slate-200 dark:border-[#2a3942] font-semibold">
                                  📄 {prov.shortFileLabel}
                                </span>
                              )}
                              {prov.rowBadgeText && <span className="font-mono font-bold">{prov.rowBadgeText}</span>}
                              {prov.uniqueDocRef && <span className="font-mono">{prov.uniqueDocRef}</span>}
                            </p>
                          );
                        })()}
                        <div className="flex flex-wrap items-center gap-1.5 pt-1">
                          {onInspectInRawReport && (
                            <button
                              type="button"
                              onClick={() => onInspectInRawReport(it)}
                              className="px-2.5 py-1 rounded-lg bg-cyan-500/12 hover:bg-cyan-500/25 border border-cyan-500/30 text-cyan-700 dark:text-cyan-300 text-[11px] font-black flex items-center gap-1"
                            >
                              <FileSpreadsheet size={11} /> Relatório
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => setInspectedOp({ item: it, paired: pairedByItemId.get(it.id) || [] })}
                            className="px-2.5 py-1 rounded-lg bg-[#00a884]/15 text-[#00a884] text-[11px] font-bold flex items-center gap-1"
                          >
                            <ShoppingBag size={11} />
                            {it.metadata?.orderDetail ? `Ver Itens (${it.metadata.orderDetail.items.length})` : 'Detalhes'}
                          </button>
                          {targetChoicesForCategory(it.category).map((targetCat) => (
                            <button
                              key={targetCat}
                              type="button"
                              onClick={() => onReclassifySystemItem(it.id, targetCat)}
                              className="px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-[#111b21] hover:bg-[#00a884]/15 hover:text-[#00a884] text-[11px] font-bold text-slate-600 dark:text-[#aebac1]"
                            >
                              Foi {CATEGORY_LABELS[targetCat]}
                            </button>
                          ))}
                          {allExtras.length > 0 && (
                            <button
                              type="button"
                              onClick={() => {
                                setLinkingSystemId(linkingSystemId === it.id ? null : it.id);
                                setLinkingRealId('');
                              }}
                              className="px-2.5 py-1 rounded-lg bg-indigo-500/15 text-indigo-600 dark:text-indigo-400 text-[11px] font-bold flex items-center gap-1"
                            >
                              <Link2 size={11} /> Vincular Sobra
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => onIgnoreItem('system', it.id)}
                            className="px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-[#111b21] text-[11px] font-bold text-slate-500 hover:text-rose-500 flex items-center gap-1"
                          >
                            <EyeOff size={11} /> Justificar
                          </button>
                        </div>
                        {linkingSystemId === it.id && (
                          <div className="flex items-center gap-2 pt-1.5">
                            <select
                              value={linkingRealId}
                              onChange={(e) => setLinkingRealId(e.target.value)}
                              className="flex-1 min-w-0 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#111b21] text-xs"
                            >
                              <option value="">Escolha a sobra...</option>
                              {allExtras.map((ex) => (
                                <option key={ex.id} value={ex.id}>
                                  {formatCents(ex.amountCents)} • {ex.source.toUpperCase()} • {ex.timeStr} • {ex.description}
                                </option>
                              ))}
                            </select>
                            <button
                              type="button"
                              disabled={!linkingRealId}
                              onClick={() => {
                                if (linkingRealId) {
                                  onManualLink([it.id], [linkingRealId]);
                                  setLinkingSystemId(null);
                                  setLinkingRealId('');
                                }
                              }}
                              className="px-3 py-1.5 rounded-lg bg-[#00a884] disabled:opacity-40 text-white text-xs font-bold shrink-0"
                            >
                              Vincular
                            </button>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* ABA: TABELA LADO A LADO DE CONCILIAÇÃO MANUAL */}
            {activeTab === 'tabela' && (
              <CashManualReconciliationTable
                missingItems={missingItems}
                extraItems={extraItems}
                extraSystemPoolItems={linkableSystemPool}
                currentReferenceDate={result.referenceDate}
                onManualLink={onManualLink}
                onIgnoreItem={onIgnoreItem}
                onAlwaysIgnoreOfxOrigin={onAlwaysIgnoreOfxOrigin}
                onInspectOperation={(it) => setInspectedOp({ item: it, paired: pairedByItemId.get(it.id) || [] })}
                onInspectInRawReport={onInspectInRawReport}
                onEditPosNickname={onEditPosNickname}
                emptyMissingMessage={`Nenhuma venda de ${row.label} aguardando recebimento!`}
                emptyExtraMessage={`Nenhum recebimento de ${row.label} sem venda no PDV!`}
              />
            )}

            {/* ABA 3: SUGESTÕES DE EQUIVALÊNCIA */}
            {activeTab === 'sugestoes' && (
              <div className="space-y-3">
                {suggestions.length === 0 ? (
                  <div className="rounded-2xl border border-slate-200 dark:border-[#2a3942] bg-slate-50/70 dark:bg-[#202c33]/50 py-10 text-center space-y-2">
                    <CheckCircle2 size={30} className="mx-auto text-emerald-500" />
                    <p className="text-xs font-bold text-slate-700 dark:text-[#e9edef]">
                      Nenhuma sugestão automática pendente para {row.label}.
                    </p>
                  </div>
                ) : (
                  <div className="space-y-3">
                    {suggestions.map((sug) => (
                      <CashSuggestionCard
                        key={sug.id}
                        suggestion={sug}
                        variant="compact"
                        onConfirmSuggestion={onConfirmSuggestion}
                        onRejectSuggestion={onRejectSuggestion}
                        onIgnoreRealItemsAsNonPdv={
                          onIgnoreRealItems
                            ? (realIds) => onIgnoreRealItems(realIds)
                            : (realIds) => realIds.forEach((rid) => onIgnoreItem('real', rid))
                        }
                        onAlwaysIgnoreOfxOrigin={onAlwaysIgnoreOfxOrigin}
                        onReclassifySystemItems={(ids, targetCat) => {
                          if (onReclassifySystemItems) {
                            onReclassifySystemItems(ids, targetCat);
                          } else {
                            ids.forEach((id) => onReclassifySystemItem(id, targetCat));
                          }
                        }}
                        onInspectOperation={(item) =>
                          setInspectedOp({ item, paired: pairedByItemId.get(item.id) || [] })
                        }
                        onInspectInRawReport={onInspectInRawReport}
                        onEditPosNickname={onEditPosNickname}
                      />
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* ABA 4: LISTA ORGANIZADA DO QUE JÁ FOI CONCILIADO AUTOMATICAMENTE */}
            {activeTab === 'conciliados' && (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-emerald-500/25 bg-emerald-500/5 px-4 py-3 text-xs">
                  <div>
                    <p className="font-black uppercase tracking-wider text-emerald-700 dark:text-emerald-400">
                      Conciliados Automaticamente & Vínculos Confirmados ({filteredMatchedPairs.length})
                    </p>
                    <p className="text-[11px] text-slate-600 dark:text-[#aebac1] mt-0.5">
                      Comparativo direto entre o lançamento no PDV e a comprovação encontrada no extrato OFX / Maquininha.
                    </p>
                  </div>
                  <strong className="text-sm font-black text-emerald-700 dark:text-emerald-300 tabular-nums">
                    Total conciliado: {formatCents(matchedTotalCents)}
                  </strong>
                </div>

                {filteredMatchedPairs.length === 0 ? (
                  <div className="rounded-2xl border border-slate-200 dark:border-[#2a3942] bg-slate-50/70 dark:bg-[#202c33]/50 py-10 text-center">
                    <p className="text-xs text-slate-500">Nenhum item conciliado encontrado para este filtro.</p>
                  </div>
                ) : (
                  <div className="rounded-2xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#202c33]/80 overflow-hidden">
                    <div className="hidden md:grid md:grid-cols-12 gap-3 px-4 py-2.5 border-b border-slate-200 dark:border-[#2a3942] bg-slate-50 dark:bg-[#111b21] text-[10px] font-black uppercase tracking-wider text-slate-500 dark:text-[#8696a0]">
                      <div className="col-span-2">Valor</div>
                      <div className="col-span-4">PDV (Sistema)</div>
                      <div className="col-span-4">Banco / Maquininha (Real)</div>
                      <div className="col-span-2 text-right">Regra & Itens</div>
                    </div>
                    <div className="divide-y divide-slate-100 dark:divide-[#2a3942]">
                      {filteredMatchedPairs.map((pair) => {
                        const primaryOp = (pair.systemItems || [])[0] || (pair.realItems || [])[0];
                        const pairedList = [...(pair.systemItems || []), ...(pair.realItems || [])];
                        const itemsCount = (pair.systemItems || []).reduce(
                          (acc, s) => acc + (s.metadata?.orderDetail?.items?.length || 0),
                          0
                        );
                        return (
                          <div
                            key={pair.id}
                            className="px-4 py-3 grid grid-cols-1 md:grid-cols-12 gap-2.5 md:items-center text-xs hover:bg-slate-50/70 dark:hover:bg-[#111b21]/40 transition-colors"
                          >
                            <div className="md:col-span-2 flex items-center justify-between md:block">
                              <span className="text-sm font-black text-emerald-600 dark:text-emerald-400 tabular-nums">
                                {formatCents(pair.amountCents)}
                              </span>
                              <span className="md:block text-[10px] font-bold uppercase text-slate-400">
                                {pair.matchType === 'matched_manual' ? 'Manual' : 'Automático'}
                              </span>
                            </div>

                            <div className="md:col-span-4 min-w-0 space-y-1">
                              {(pair.systemItems || []).map((s) => (
                                <div key={s.id} className="min-w-0 flex items-center gap-1.5 flex-wrap">
                                  <CashItemSourceBadges item={s} sideOverride="system" compact />
                                  <span className="font-mono text-[11px] text-slate-500 shrink-0">{s.timeStr}</span>
                                  <span className="font-semibold text-slate-800 dark:text-[#e9edef] truncate">{s.description}</span>
                                  {s.metadata?.debtorName && (
                                    <span className="px-1.5 py-0.5 rounded bg-cyan-500/15 text-cyan-800 dark:text-cyan-200 text-[10px] font-black shrink-0">
                                      {s.metadata.debtorName}
                                    </span>
                                  )}
                                </div>
                              ))}
                            </div>

                            <div className="md:col-span-4 min-w-0 space-y-1">
                              {(pair.realItems || []).map((r) => {
                                const rProv = describeItemReportProvenance(r, result.referenceDate);
                                return (
                                  <div key={r.id} className="min-w-0 space-y-0.5">
                                    <div className="min-w-0 flex items-center gap-1.5 flex-wrap">
                                      <CashItemSourceBadges item={r} sideOverride="real" compact />
                                      <span className="font-mono text-[11px] text-slate-500 shrink-0">{r.timeStr}</span>
                                      <span className="font-medium text-slate-700 dark:text-[#d1d7db] truncate">{r.description}</span>
                                    </div>
                                    {(rProv.terminalCode || rProv.shortFileLabel || onInspectInRawReport) && (
                                      <div className="flex flex-wrap items-center gap-1 text-[10px]">
                                        {rProv.terminalCode && onEditPosNickname && (
                                          <button
                                            type="button"
                                            onClick={() => onEditPosNickname(rProv.terminalCode, r.source)}
                                            className="px-1.5 py-0.2 rounded bg-cyan-500/12 hover:bg-cyan-500/20 border border-cyan-500/30 text-cyan-700 dark:text-cyan-300 font-black inline-flex items-center gap-1"
                                          >
                                            <Tag size={9} /> {rProv.terminalBadgeText || `PDC ${rProv.terminalCode}`}
                                          </button>
                                        )}
                                        {rProv.shortFileLabel && (
                                          <span className="text-slate-500 dark:text-[#8696a0]">
                                            📄 {rProv.shortFileLabel} {rProv.rowBadgeText ? `• ${rProv.rowBadgeText}` : ''}
                                          </span>
                                        )}
                                        {onInspectInRawReport && (
                                          <button
                                            type="button"
                                            onClick={() => onInspectInRawReport(r)}
                                            className="px-1.5 py-0.2 rounded bg-cyan-500/12 hover:bg-cyan-500/25 border border-cyan-500/30 text-cyan-700 dark:text-cyan-300 font-bold inline-flex items-center gap-1"
                                          >
                                            <FileSpreadsheet size={9} /> Relatório
                                          </button>
                                        )}
                                      </div>
                                    )}
                                  </div>
                                );
                              })}
                            </div>

                            <div className="md:col-span-2 flex md:flex-col items-center md:items-end justify-between gap-1">
                              {pair.reasonType === 'pos_pix_as_card' && (
                                <span className="px-2 py-0.5 rounded-full bg-teal-500/15 border border-teal-500/30 text-teal-700 dark:text-teal-300 text-[9.5px] font-black whitespace-nowrap">
                                  Pago via PIX na Maquininha
                                </span>
                              )}
                              {pair.reasonType === 'service_fee_removed' && (
                                <span className="px-2 py-0.5 rounded-full bg-amber-500/20 border border-amber-500/35 text-amber-800 dark:text-amber-200 text-[9.5px] font-black whitespace-nowrap">
                                  Taxa 10% Retirada na Maquininha
                                </span>
                              )}
                              <span className="text-[10.5px] text-slate-500 dark:text-[#8696a0] md:text-right">
                                {pair.reasonText}
                              </span>
                              {primaryOp && (
                                <button
                                  type="button"
                                  onClick={() => setInspectedOp({ item: primaryOp, paired: pairedList })}
                                  className="px-2.5 py-1 rounded-lg bg-white dark:bg-[#111b21] border border-emerald-500/30 text-emerald-700 dark:text-emerald-300 text-[10.5px] font-bold inline-flex items-center gap-1 hover:border-[#00a884]"
                                >
                                  <ShoppingBag size={10} />
                                  {itemsCount > 0 ? `Itens (${itemsCount})` : 'Detalhes'}
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* ABA 5: TODOS OS LANÇAMENTOS DO PDV NESTA FORMA + RECLASSIFICAÇÃO */}
            {activeTab === 'todos' && (
              <div className="space-y-4">
                {systemCategoryItems.length > 0 || sortedSystemItems.length > 0 || reclassifiedOutItems.length > 0 ? (
                  <div className="rounded-2xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#202c33]/75 p-4 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="text-xs font-black uppercase tracking-wider text-slate-700 dark:text-[#aebac1]">
                        {row.key === 'pendentes'
                          ? `Conferência de Pendentes (${visibleSystemItems.length} exibido(s) de ${pendingChecklist.totalCount}) — clique em OK para validar e limpar da tela`
                          : `Lançamentos do PDV em ${row.label} (${sortedSystemItems.length}) — ajuste a forma caso tenha sido lançado errado no caixa`}
                      </p>
                      <div className="flex flex-wrap items-center gap-2">
                        {deliverySystemItemsCount > 0 && (
                          <button
                            type="button"
                            onClick={() => setOnlyDeliveryItems((v) => !v)}
                            className={`px-2.5 py-1 rounded-full border text-[11px] font-bold inline-flex items-center gap-1 transition-all ${
                              onlyDeliveryItems
                                ? 'border-indigo-500 bg-indigo-500 text-white'
                                : 'border-slate-200 dark:border-[#2a3942] bg-slate-100 dark:bg-[#111b21] text-slate-700 dark:text-[#aebac1] hover:border-indigo-500/50'
                            }`}
                          >
                            <Truck size={11} /> Apenas Delivery ({deliverySystemItemsCount})
                          </button>
                        )}
                        <span className="px-2.5 py-1 rounded-full bg-slate-100 dark:bg-[#111b21] border border-slate-200 dark:border-[#2a3942] text-xs font-black text-slate-800 dark:text-white tabular-nums">
                          Soma listada: {formatCents(visibleSystemItems.reduce((acc, it) => acc + Number(it.amountCents || 0), 0))}
                        </span>
                      </div>
                    </div>
                    {row.key === 'pendentes' && (
                      <div className="space-y-2.5">
                        {pendingChecklist.totalCount > 0 && (
                          <div className="rounded-2xl border border-emerald-500/30 bg-gradient-to-r from-emerald-500/10 via-slate-50 to-teal-500/5 dark:from-emerald-500/10 dark:via-[#111b21]/95 dark:to-[#111b21]/80 p-3.5 space-y-2.5">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="text-xs font-black uppercase tracking-wider text-emerald-700 dark:text-emerald-300 inline-flex items-center gap-1.5">
                                  <CheckCheck size={15} /> Checklist OK Item a Item
                                </span>
                                <span className="px-2.5 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/30 text-emerald-800 dark:text-emerald-200 text-[11px] font-black tabular-nums">
                                  Conferidos {pendingChecklist.verifiedCount} de {pendingChecklist.totalCount} ({pendingChecklist.progressPct}%)
                                </span>
                                <span className="text-[11px] font-semibold text-slate-600 dark:text-[#aebac1] tabular-nums">
                                  Confirmados: <strong className="text-emerald-600 dark:text-emerald-400">{formatCents(pendingChecklist.verifiedCents)}</strong>
                                  {' • '}
                                  Falta conferir: <strong className="text-slate-900 dark:text-white">{formatCents(pendingChecklist.remainingCents)}</strong>
                                </span>
                              </div>

                              {onUpdateVerifiedPendingIds && (
                                <div className="flex flex-wrap items-center gap-1.5">
                                  {pendingChecklist.verifiedCount > 0 && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        onUpdateVerifiedPendingIds(
                                          undoLastPendingOk(pendingChecklist.orderedVerifiedIds)
                                        )
                                      }
                                      className="px-2.5 py-1 rounded-lg border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#202c33] hover:border-amber-500/40 text-[11px] font-bold text-slate-700 dark:text-[#d1d7db] inline-flex items-center gap-1 transition-colors"
                                      title={
                                        pendingChecklist.lastVerifiedItem
                                          ? `Desfazer OK de ${formatCents(pendingChecklist.lastVerifiedItem.amountCents)} (${pendingChecklist.lastVerifiedItem.description})`
                                          : 'Desfazer último OK'
                                      }
                                    >
                                      <RotateCcw size={11} /> Desfazer último OK
                                    </button>
                                  )}
                                  {pendingChecklist.txtMatchedUnverifiedIds.length > 0 &&
                                    pendingChecklist.unmatchedTxtItems.length > 0 && (
                                      <button
                                        type="button"
                                        onClick={() =>
                                          onUpdateVerifiedPendingIds(
                                            markMultiplePendingItemsOk(
                                              pendingChecklist.orderedVerifiedIds,
                                              pendingChecklist.txtMatchedUnverifiedIds
                                            )
                                          )
                                        }
                                        className="px-2.5 py-1 rounded-lg border border-cyan-500/35 bg-cyan-500/15 hover:bg-cyan-500 hover:text-white text-[11px] font-black text-cyan-800 dark:text-cyan-200 inline-flex items-center gap-1 transition-colors"
                                        title="Marca como OK todos os lançamentos que já possuem cliente identificado no Fechamento TXT, deixando na tela apenas os sem cliente no TXT"
                                      >
                                        <CheckCheck size={12} /> OK nos {pendingChecklist.txtMatchedUnverifiedIds.length} c/ cliente no TXT
                                      </button>
                                    )}
                                  {pendingChecklist.remainingCount > 0 && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        onUpdateVerifiedPendingIds(
                                          markMultiplePendingItemsOk(
                                            pendingChecklist.orderedVerifiedIds,
                                            pendingChecklist.toVerifyItems.map((x) => x.id)
                                          )
                                        )
                                      }
                                      className="px-2.5 py-1 rounded-lg bg-emerald-500 hover:bg-emerald-600 text-white text-[11px] font-black inline-flex items-center gap-1 transition-colors"
                                    >
                                      <CheckCheck size={12} /> OK em Todos ({pendingChecklist.remainingCount})
                                    </button>
                                  )}
                                  {pendingChecklist.verifiedCount > 1 && (
                                    <button
                                      type="button"
                                      onClick={() => {
                                        onUpdateVerifiedPendingIds([]);
                                        setPendingQueueTab('to_verify');
                                      }}
                                      className="px-2 py-1 rounded-lg text-[10.5px] font-bold text-slate-500 hover:text-rose-500 dark:text-[#8696a0] dark:hover:text-rose-400 transition-colors"
                                    >
                                      Reiniciar fila
                                    </button>
                                  )}
                                </div>
                              )}
                            </div>

                            <div className="h-2 w-full rounded-full bg-slate-200/80 dark:bg-[#202c33] overflow-hidden">
                              <div
                                className="h-full rounded-full bg-gradient-to-r from-emerald-500 to-teal-400 transition-all duration-300"
                                style={{ width: `${pendingChecklist.progressPct}%` }}
                              />
                            </div>

                            <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => setPendingQueueTab('to_verify')}
                                  className={`px-3 py-1 rounded-xl text-[11px] font-black transition-all ${
                                    pendingQueueTab === 'to_verify'
                                      ? 'bg-emerald-500 text-white shadow-sm shadow-emerald-500/20'
                                      : 'bg-white dark:bg-[#202c33] border border-slate-200 dark:border-[#2a3942] text-slate-700 dark:text-[#aebac1] hover:border-emerald-500/40'
                                  }`}
                                >
                                  A Conferir ({pendingChecklist.remainingCount})
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setPendingQueueTab('verified')}
                                  className={`px-3 py-1 rounded-xl text-[11px] font-black transition-all ${
                                    pendingQueueTab === 'verified'
                                      ? 'bg-emerald-500 text-white shadow-sm shadow-emerald-500/20'
                                      : 'bg-white dark:bg-[#202c33] border border-slate-200 dark:border-[#2a3942] text-slate-700 dark:text-[#aebac1] hover:border-emerald-500/40'
                                  }`}
                                >
                                  Conferidos OK ({pendingChecklist.verifiedCount})
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setPendingQueueTab('all')}
                                  className={`px-3 py-1 rounded-xl text-[11px] font-black transition-all ${
                                    pendingQueueTab === 'all'
                                      ? 'bg-slate-800 dark:bg-slate-200 text-white dark:text-slate-900'
                                      : 'bg-white dark:bg-[#202c33] border border-slate-200 dark:border-[#2a3942] text-slate-700 dark:text-[#aebac1] hover:border-slate-400'
                                  }`}
                                >
                                  Todos ({pendingChecklist.totalCount})
                                </button>
                              </div>

                              {pendingChecklist.unmatchedTxtItems.length > 0 && (
                                <span className="text-[11px] font-bold text-amber-700 dark:text-amber-300 inline-flex items-center gap-1">
                                  <AlertTriangle size={12} />
                                  {pendingChecklist.unmatchedTxtItems.length} item(ns) sem cliente listado na fita TXT (
                                  {formatCents(
                                    pendingChecklist.unmatchedTxtItems.reduce(
                                      (acc, x) => acc + Number(x.amountCents || 0),
                                      0
                                    )
                                  )}
                                  )
                                </span>
                              )}
                            </div>
                          </div>
                        )}
                        <p className="text-[11px] font-medium text-cyan-800 dark:text-cyan-200 bg-cyan-500/10 border border-cyan-500/25 rounded-xl px-3 py-2">
                          Notas Pendentes (fiado para recebimento posterior) já estão resolvidas no fechamento e não entram nas sugestões nem em vínculos de banco/maquininha. Clique em <strong>OK</strong> para validar cada nota e limpá-la da tela, ou use <strong>Mover para</strong> se tiver sido lançada como Pendente por engano.
                        </p>
                        {result.periodDiagnostics?.integrityChecks && (
                          <div className="flex flex-wrap items-center gap-2 text-[11px] bg-slate-50 dark:bg-[#111b21]/80 border border-slate-200 dark:border-[#2a3942] rounded-xl px-3 py-2">
                            <span className="font-black uppercase text-slate-500 dark:text-[#8696a0]">Auditoria Cruzada de Pendentes:</span>
                            {result.periodDiagnostics.integrityChecks.pdvPendentesCents !== null && (
                              <span className="px-2 py-0.5 rounded-md bg-white dark:bg-[#202c33] border border-slate-200 dark:border-[#2a3942] font-bold tabular-nums">
                                Planilha PDV: <strong>{formatCents(result.periodDiagnostics.integrityChecks.pdvPendentesCents)}</strong>
                              </span>
                            )}
                            {result.periodDiagnostics.integrityChecks.relConfPendentesCents !== null && (
                              <span className="px-2 py-0.5 rounded-md bg-white dark:bg-[#202c33] border border-slate-200 dark:border-[#2a3942] font-bold tabular-nums">
                                RelConferencia: <strong>{formatCents(result.periodDiagnostics.integrityChecks.relConfPendentesCents)}</strong>
                              </span>
                            )}
                            {result.periodDiagnostics.integrityChecks.caixaCegoPendentesCents !== null && (
                              <span className="px-2 py-0.5 rounded-md bg-white dark:bg-[#202c33] border border-slate-200 dark:border-[#2a3942] font-bold tabular-nums">
                                Caixa Cego: <strong>{formatCents(result.periodDiagnostics.integrityChecks.caixaCegoPendentesCents)}</strong>
                              </span>
                            )}
                            {result.periodDiagnostics.integrityChecks.txtPendentesCents !== null && (
                              <span className="px-2 py-0.5 rounded-md bg-white dark:bg-[#202c33] border border-slate-200 dark:border-[#2a3942] font-bold tabular-nums">
                                Fechamento TXT: <strong>{formatCents(result.periodDiagnostics.integrityChecks.txtPendentesCents)}</strong>
                              </span>
                            )}
                            {result.periodDiagnostics.integrityChecks.pendentesMatchAcrossReports ? (
                              <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 font-black">
                                ✓ Relatórios do dia 100% consistentes
                              </span>
                            ) : (
                              <span className="px-2 py-0.5 rounded-full bg-rose-500/15 text-rose-700 dark:text-rose-300 font-black">
                                ⚠ Divergência detectada entre relatórios
                              </span>
                            )}
                          </div>
                        )}
                        {(result.financialMetrics?.receivedPendingPayments?.length || 0) > 0 && (
                          <div className="flex flex-wrap items-center gap-2 text-[11px] bg-emerald-500/10 border border-emerald-500/25 rounded-xl px-3 py-2">
                            <span className="font-black uppercase text-emerald-700 dark:text-emerald-300">
                              Quitações de Notas Pendentes Hoje (PAGTO NP):
                            </span>
                            {(result.financialMetrics?.receivedPendingPayments || []).map((rp, rpIdx) => (
                              <span
                                key={`rp_pend_${rpIdx}`}
                                className="px-2 py-0.5 rounded-md bg-white dark:bg-[#202c33] border border-emerald-500/30 font-bold text-slate-800 dark:text-white tabular-nums"
                              >
                                {rp.debtor} {rp.method ? `• ${rp.method}` : ''}:{' '}
                                <strong className="text-emerald-600 dark:text-emerald-400">{formatCents(rp.amountCents)}</strong>
                              </span>
                            ))}
                          </div>
                        )}
                        {(result.periodDiagnostics?.quarantinedSystemFiles || [])
                          .filter((qf) => qf.pendingCents > 0 || qf.fileType === 'fechamento_txt')
                          .map((qf, qIdx) => (
                            <div
                              key={`qf_pend_${qIdx}`}
                              className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-900 dark:text-rose-100 space-y-1"
                            >
                              <p className="font-black text-rose-700 dark:text-rose-300">
                                Arquivo "{qf.fileName}" de outra data ({qf.periodBr}) bloqueado automaticamente
                              </p>
                              <p className="text-[11px] leading-relaxed">
                                O arquivo <strong>{qf.fileName}</strong> anexado pertence ao fechamento de{' '}
                                <strong>{qf.periodBr}</strong>
                                {qf.pendingCents > 0
                                  ? ` (soma de ${formatCents(qf.pendingCents)} em ${qf.pendingCount} nota(s) pendente(s))`
                                  : ''}
                                , enquanto este caixa é de <strong>{formatDateBr(result.referenceDate)}</strong> (
                                <strong>{formatCents(row.systemCents)}</strong> em {sortedSystemItems.length} venda(s) no PDV).
                                Os dados de {qf.periodBr} foram isolados para evitar soma incorreta. Para exibir os nomes dos clientes de{' '}
                                {formatDateBr(result.referenceDate)}, importe o arquivo <strong>final.txt</strong> correto deste dia.
                              </p>
                            </div>
                          ))}
                      </div>
                    )}

                    {row.key === 'pendentes' &&
                    pendingQueueTab === 'to_verify' &&
                    pendingChecklist.isFullyVerified &&
                    visibleSystemItems.length === 0 ? (
                      <div className="rounded-2xl border border-emerald-500/35 bg-emerald-500/10 px-4 py-6 text-center space-y-2.5">
                        <div className="mx-auto w-10 h-10 rounded-full bg-emerald-500/20 text-emerald-600 dark:text-emerald-300 flex items-center justify-center">
                          <CheckCheck size={22} />
                        </div>
                        <p className="text-sm font-black text-emerald-800 dark:text-emerald-200">
                          100% dos Pendentes Conferidos!
                        </p>
                        <p className="text-xs text-slate-600 dark:text-[#aebac1]">
                          Todos os <strong>{pendingChecklist.totalCount}</strong> lançamentos pendentes (
                          <strong>{formatCents(pendingChecklist.totalCents)}</strong>) receberam OK e limparam da fila.
                        </p>
                        <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                          <button
                            type="button"
                            onClick={() => setPendingQueueTab('verified')}
                            className="px-3 py-1.5 rounded-xl bg-white dark:bg-[#111b21] border border-emerald-500/35 text-emerald-700 dark:text-emerald-300 text-xs font-black hover:bg-emerald-500/15 transition-colors"
                          >
                            Ver Conferidos OK ({pendingChecklist.verifiedCount})
                          </button>
                          {onUpdateVerifiedPendingIds && (
                            <button
                              type="button"
                              onClick={() =>
                                onUpdateVerifiedPendingIds(
                                  undoLastPendingOk(pendingChecklist.orderedVerifiedIds)
                                )
                              }
                              className="px-3 py-1.5 rounded-xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#111b21] text-slate-700 dark:text-[#d1d7db] text-xs font-bold inline-flex items-center gap-1 hover:border-amber-500/40 transition-colors"
                            >
                              <RotateCcw size={12} /> Desfazer último OK
                            </button>
                          )}
                        </div>
                      </div>
                    ) : visibleSystemItems.length === 0 ? (
                      <p className="text-xs text-slate-500 dark:text-[#8696a0] text-center py-6">
                        {row.key === 'pendentes' && pendingQueueTab === 'verified'
                          ? 'Nenhum lançamento pendente foi marcado com OK ainda. Volte para "A Conferir" e clique em OK em cada item.'
                          : 'Nenhum lançamento corresponde ao filtro atual.'}
                      </p>
                    ) : (
                      <div className="divide-y divide-slate-100 dark:divide-[#2a3942]">
                        {visibleSystemItems.map((it) => {
                          const isMatched = matchedIds.has(it.id);
                          const isPendingVerified =
                            row.key === 'pendentes' && pendingChecklist.verifiedIdSet.has(String(it.id));
                          const isMissingTxtDebtor =
                            row.key === 'pendentes' &&
                            pendingChecklist.hasTxtDebtorsReport &&
                            !hasPendingItemTxtDebtor(it);
                          const reclassifiedFrom = typeof it.metadata?.reclassifiedFrom === 'string' ? it.metadata.reclassifiedFrom : '';
                          const orderDetail = it.metadata?.orderDetail;
                          const absCashShortage = row.key === 'saldo_dinheiro' && diff < -100 ? Math.abs(diff) : 0;
                          const shortageSimPct =
                            absCashShortage > 0
                              ? Math.round(
                                  (1 -
                                    Math.abs(Number(it.amountCents || 0) - absCashShortage) /
                                      Math.max(Number(it.amountCents || 0), absCashShortage, 1)) *
                                    100
                                )
                              : 0;
                          const isHighShortageMatch = absCashShortage > 0 && shortageSimPct >= 75;
                          return (
                            <div
                              key={it.id}
                              className={`py-2.5 flex flex-col md:flex-row md:items-center justify-between gap-2 text-xs ${
                                isPendingVerified ? 'opacity-80' : ''
                              }`}
                            >
                              <div className="space-y-0.5 min-w-0 flex-1">
                                <div className="flex items-center gap-2 flex-wrap">
                                  <button
                                    type="button"
                                    onClick={() => setInspectedOp({ item: it, paired: pairedByItemId.get(it.id) || [] })}
                                    className="text-left group flex items-center gap-2 flex-wrap hover:text-[#00a884] transition-colors"
                                    title="Clique para detalhar a operação e os itens consumidos"
                                  >
                                    <span className="text-sm font-black text-slate-900 dark:text-white group-hover:text-[#00a884] tabular-nums">
                                      {formatCents(it.amountCents)}
                                    </span>
                                    <span className="font-semibold text-slate-800 dark:text-[#e9edef] group-hover:underline">
                                      {it.description}
                                    </span>
                                  </button>
                                  <PdvModuleBadge item={it} compact />
                                  {isHighShortageMatch && (
                                    <span className="px-2 py-0.5 rounded-full bg-orange-500/20 border border-orange-500/35 text-orange-700 dark:text-orange-300 text-[10px] font-black">
                                      {shortageSimPct}% da falta ({formatCents(absCashShortage)})
                                    </span>
                                  )}
                                  {it.metadata?.debtorName ? (
                                    <span className="px-2 py-0.5 rounded-full bg-cyan-500/15 border border-cyan-500/30 text-cyan-800 dark:text-cyan-200 text-[10.5px] font-black">
                                      Cliente: {it.metadata.debtorName}
                                    </span>
                                  ) : (it.metadata?.debtorCandidates?.length || 0) > 0 ? (
                                    <span className="px-2 py-0.5 rounded-full bg-amber-500/15 border border-amber-500/30 text-amber-800 dark:text-amber-200 text-[10px] font-bold">
                                      Possível: {it.metadata?.debtorCandidates?.join(' / ')} (mesmo valor)
                                    </span>
                                  ) : isMissingTxtDebtor ? (
                                    <span
                                      className="px-2 py-0.5 rounded-full bg-amber-500/15 border border-amber-500/35 text-amber-800 dark:text-amber-300 text-[10px] font-black inline-flex items-center gap-1"
                                      title="Este pedido pendente consta no PDV, mas não apareceu na lista de devedores do arquivo Fechamento TXT"
                                    >
                                      <AlertTriangle size={10} /> Sem cliente no Fechamento TXT
                                    </span>
                                  ) : null}
                                  {orderDetail && (
                                    <button
                                      type="button"
                                      onClick={() => setInspectedOp({ item: it, paired: pairedByItemId.get(it.id) || [] })}
                                      className="px-2 py-0.5 rounded-full bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 text-[10px] font-bold inline-flex items-center gap-1 hover:bg-indigo-500/25"
                                    >
                                      <ShoppingBag size={10} /> {orderDetail.items.length} item(ns)
                                    </button>
                                  )}
                                  {isMatched && (
                                    <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 text-[10px] font-bold">
                                      Conciliado
                                    </span>
                                  )}
                                  {orderDetail?.hasFeeRemoval && (
                                    <span className="px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-700 dark:text-amber-300 text-[10px] font-bold">
                                      Taxa removida
                                    </span>
                                  )}
                                  {reclassifiedFrom && (
                                    <span className="px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-700 dark:text-amber-300 text-[10px] font-bold">
                                      Ajustado de {CATEGORY_LABELS[reclassifiedFrom] || reclassifiedFrom}
                                    </span>
                                  )}
                                </div>
                                <p className="text-[11px] text-slate-500 dark:text-[#8696a0]">
                                  {it.timeStr} • Operador: {it.operatorName || '-'} • {it.terminalName || '-'}
                                  {orderDetail?.items?.length ? (
                                    <span className="ml-1.5 text-slate-600 dark:text-[#aebac1]">
                                      • {orderDetail.items.slice(0, 2).map((x) => `${x.qty}x ${x.displayName}`).join(', ')}
                                      {orderDetail.items.length > 2 ? ` (+${orderDetail.items.length - 2})` : ''}
                                    </span>
                                  ) : null}
                                </p>
                              </div>

                              <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                                {row.key === 'pendentes' && onUpdateVerifiedPendingIds && (
                                  !isPendingVerified ? (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        onUpdateVerifiedPendingIds(
                                          markPendingItemOk(pendingChecklist.orderedVerifiedIds, it.id)
                                        )
                                      }
                                      className="px-3.5 py-1.5 rounded-xl bg-emerald-500 hover:bg-emerald-600 active:scale-95 text-white text-xs font-black shadow-sm shadow-emerald-500/20 inline-flex items-center gap-1.5 transition-all mr-1"
                                      title="Confirmar este lançamento pendente e limpar da tela"
                                    >
                                      <CheckCircle2 size={13} /> OK
                                    </button>
                                  ) : (
                                    <>
                                      <span className="px-2.5 py-1 rounded-lg bg-emerald-500/15 border border-emerald-500/30 text-emerald-700 dark:text-emerald-300 text-[11px] font-black inline-flex items-center gap-1">
                                        <CheckCircle2 size={12} /> Conferido OK
                                      </span>
                                      <button
                                        type="button"
                                        onClick={() =>
                                          onUpdateVerifiedPendingIds(
                                            unmarkPendingItemOk(pendingChecklist.orderedVerifiedIds, it.id)
                                          )
                                        }
                                        className="px-2.5 py-1 rounded-lg border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#111b21] hover:border-amber-500/50 hover:text-amber-600 dark:hover:text-amber-300 text-[11px] font-bold text-slate-600 dark:text-[#aebac1] inline-flex items-center gap-1 transition-colors mr-1"
                                        title="Devolver este lançamento para a fila A Conferir"
                                      >
                                        <RotateCcw size={11} /> Desmarcar
                                      </button>
                                    </>
                                  )
                                )}
                                <span className="text-[10.5px] font-bold text-slate-400 mr-0.5">Mover para:</span>
                                {targetChoicesForCategory(it.category).map((targetCat) => {
                                  const highlightPend = it.category === 'dinheiro' && targetCat === 'pendente';
                                  return (
                                    <button
                                      key={targetCat}
                                      type="button"
                                      onClick={() => onReclassifySystemItem(it.id, targetCat)}
                                      className={
                                        highlightPend
                                          ? 'px-2.5 py-1 rounded-lg border border-orange-500/40 bg-orange-500/15 hover:bg-orange-500 hover:text-white text-[11px] font-black text-orange-700 dark:text-orange-300 transition-colors'
                                          : 'px-2.5 py-1 rounded-lg border border-slate-200 dark:border-[#2a3942] bg-slate-50 dark:bg-[#111b21] hover:border-[#00a884] hover:text-[#00a884] text-[11px] font-bold text-slate-600 dark:text-[#aebac1] transition-colors'
                                      }
                                    >
                                      {highlightPend ? 'Nota Pendente' : CATEGORY_LABELS[targetCat]}
                                    </button>
                                  );
                                })}
                                {reclassifiedFrom && (
                                  <button
                                    type="button"
                                    onClick={() => onReclassifySystemItem(it.id, null)}
                                    className="px-2.5 py-1 rounded-lg bg-amber-500/15 text-amber-700 dark:text-amber-300 text-[11px] font-bold flex items-center gap-1"
                                  >
                                    <RotateCcw size={11} /> Desfazer
                                  </button>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}

                    {reclassifiedOutItems.length > 0 && (
                      <div className="pt-3 border-t border-slate-200 dark:border-[#2a3942] space-y-2">
                        <p className="text-[11px] font-black uppercase text-amber-600 dark:text-amber-400">
                          Ajustes manuais movidos desta categoria ({reclassifiedOutItems.length})
                        </p>
                        {reclassifiedOutItems.map((it) => (
                          <div key={it.id} className="flex items-center justify-between gap-2 text-xs bg-amber-500/5 border border-amber-500/25 rounded-xl px-3 py-2">
                            <span className="text-slate-700 dark:text-[#d1d7db]">
                              <strong>{formatCents(it.amountCents)}</strong> • {it.description} → movido para{' '}
                              <strong className="text-[#00a884]">{CATEGORY_LABELS[it.category] || it.category}</strong>
                            </span>
                            <button
                              type="button"
                              onClick={() => onReclassifySystemItem(it.id, null)}
                              className="px-2.5 py-1 rounded-lg bg-white dark:bg-[#111b21] border border-amber-500/30 text-amber-700 dark:text-amber-300 text-[11px] font-bold flex items-center gap-1 shrink-0"
                            >
                              <RotateCcw size={11} /> Desfazer
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                ) : (
                  <p className="text-xs text-slate-500 dark:text-[#8696a0] text-center py-8">
                    Nenhum lançamento individual detalhado vinculado a {categories.join(', ')} nos arquivos enviados.
                  </p>
                )}
              </div>
            )}

            {/* Específicos das abas Pix / Dinheiro / Pendentes */}
            {row.key === 'pix' && result.financialMetrics?.pixComposition && (() => {
              const comp = result.financialMetrics.pixComposition!;
              const recPend = result.financialMetrics.receivedPendingPayments || [];
              return (
                <div className="rounded-2xl border border-cyan-500/30 bg-cyan-500/5 p-4 space-y-2.5 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="font-black uppercase tracking-wider text-cyan-700 dark:text-cyan-300">
                      Composição Detalhada do PIX no PDV
                    </p>
                    {comp.pagoOnlineEmbeddedInPix && (
                      <span className="px-2.5 py-0.5 rounded-full bg-indigo-500/15 border border-indigo-500/30 text-indigo-700 dark:text-indigo-200 text-[10.5px] font-black">
                        Pago Online ({formatCents(comp.pagoOnlinePixCents)}) embutido no PIX da RelConferencia
                      </span>
                    )}
                  </div>
                  <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5">
                    <div className="rounded-xl bg-white dark:bg-[#202c33] border border-slate-200 dark:border-[#2a3942] px-3 py-2">
                      <span className="text-[10px] font-black uppercase text-slate-500 dark:text-[#8696a0] block">PIX Balcão / Salão</span>
                      <strong className="text-sm font-black text-slate-900 dark:text-white tabular-nums">{formatCents(comp.regularPixCents)}</strong>
                    </div>
                    <div className="rounded-xl bg-white dark:bg-[#202c33] border border-indigo-500/25 px-3 py-2">
                      <span className="text-[10px] font-black uppercase text-indigo-600 dark:text-indigo-300 block">Pago Online (PIX)</span>
                      <strong className="text-sm font-black text-indigo-700 dark:text-indigo-200 tabular-nums">{formatCents(comp.pagoOnlinePixCents)}</strong>
                    </div>
                    <div className="rounded-xl bg-white dark:bg-[#202c33] border border-emerald-500/25 px-3 py-2">
                      <span className="text-[10px] font-black uppercase text-emerald-600 dark:text-emerald-300 block">Quitação Fiado (PAGTO NP)</span>
                      <strong className="text-sm font-black text-emerald-700 dark:text-emerald-200 tabular-nums">{formatCents(comp.pagtoNpPixCents)}</strong>
                      {comp.pagtoNpPixCents > 0 && recPend.length > 0 && (
                        <span className="block text-[10px] text-slate-500 dark:text-[#8696a0] truncate">
                          {recPend.map((r) => r.debtor).join(', ')}
                        </span>
                      )}
                    </div>
                    <div className="rounded-xl bg-cyan-500/10 border border-cyan-500/30 px-3 py-2">
                      <span className="text-[10px] font-black uppercase text-cyan-700 dark:text-cyan-300 block">Total PIX PDV</span>
                      <strong className="text-sm font-black text-cyan-700 dark:text-cyan-200 tabular-nums">{formatCents(comp.totalPdvPixCents)}</strong>
                    </div>
                  </div>
                </div>
              );
            })()}
            {row.key === 'saldo_dinheiro' && result.cashDrawerSummary?.drawerDiagnosis?.isSystemNegative && (() => {
              const diag = result.cashDrawerSummary!.drawerDiagnosis!;
              return (
                <div className="rounded-2xl border border-rose-500/40 bg-rose-500/10 p-4 space-y-2 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-black uppercase tracking-wider text-rose-700 dark:text-rose-300 flex items-center gap-1.5">
                      <AlertTriangle size={14} /> Diagnóstico Saldo Sistema Negativo ({formatCents(diag.systemSaldoCents)})
                    </span>
                    {onApplyPreviousFundo && diag.previousSession && diag.previousSession.cashSangriaCents > 0 && !diag.fundoAppliedViaOverride && (
                      <button
                        type="button"
                        onClick={() => onApplyPreviousFundo(diag.previousSession!.cashSangriaCents)}
                        className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-black shadow-sm"
                      >
                        Aplicar Fundo D-1 ({diag.previousSession.referenceDate}: {formatCents(diag.previousSession.cashSangriaCents)})
                      </button>
                    )}
                  </div>
                  <div className="space-y-1 text-slate-700 dark:text-[#d1d7db]">
                    {(diag.reasons || []).map((r, idx) => {
                      const item = normalizeDrawerDiagnosisReason(r);
                      if (!item.title && !item.detail) return null;
                      return (
                        <p key={item.code || `diag_r_${idx}`} className="leading-snug">
                          • {item.title ? <strong className="font-bold">{item.title}</strong> : null}
                          {item.title && item.detail ? ': ' : ''}
                          {item.detail}
                        </p>
                      );
                    })}
                  </div>
                </div>
              );
            })()}

            {row.key === 'saldo_dinheiro' &&
              (saidasDetalhadas.length > 0 || (result.cashDrawerSummary?.manualCashAdjustments?.length || 0) > 0) && (
                <div className="rounded-2xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#202c33]/75 p-4 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="text-xs font-black uppercase tracking-wider text-slate-700 dark:text-[#aebac1]">
                        Saídas, Vales, Justificativas e Sangrias Registradas no Turno
                      </p>
                      {Number(result.cashDrawerSummary?.reversedOutflowsCents || 0) > 0 && (
                        <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/35 text-emerald-700 dark:text-emerald-300 text-[10px] font-black tabular-nums">
                          +{formatCents(result.cashDrawerSummary?.reversedOutflowsCents)} estornado(s) na gaveta
                        </span>
                      )}
                    </div>
                    <span className="text-[11px] font-semibold text-indigo-600 dark:text-indigo-400">
                      Clique em qualquer card para rastrear e resolver/ignorar
                    </span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 text-xs">
                    {saidasDetalhadas
                      .filter((s) => !s.isManualAdjustment)
                      .map((s, idx) => {
                        const noteKey = `${s.label}|${Math.abs(Number(s.amountCents || 0))}`;
                        const savedNote = String(outflowNotesByKey?.[noteKey] || '').trim();
                        const resolution = s.resolution || findOutflowResolution(outflowResolutionsByKey, s);
                        const resMeta = getOutflowResolutionMeta(resolution);
                        const effectiveAmt = Math.max(0, Number(s.effectiveAmountCents ?? s.amountCents ?? 0));
                        const surplusMatch = computeOutflowDrawerSurplusMatch(s, diff, resolution);
                        return (
                          <button
                            key={`det-${idx}`}
                            type="button"
                            onClick={() => setSelectedOutflowOrigin(s)}
                            className={`flex flex-col gap-1 px-3 py-2.5 rounded-xl bg-slate-50 dark:bg-[#111b21] border text-left transition-all cursor-pointer group ${
                              resMeta
                                ? 'border-emerald-500/40 bg-emerald-500/5 hover:border-emerald-400'
                                : surplusMatch
                                  ? 'border-amber-500/55 bg-amber-500/10 hover:border-amber-400'
                                  : 'border-transparent hover:border-indigo-500/50 hover:bg-indigo-500/5'
                            }`}
                            title="Clique para rastrear origem, ignorar por erro operacional ou estornar na gaveta"
                          >
                            <div className="w-full flex items-center justify-between gap-2">
                              <span className="text-slate-700 dark:text-[#d1d7db] font-semibold truncate group-hover:text-indigo-500 dark:group-hover:text-indigo-300 transition-colors">
                                {s.label}
                              </span>
                              {resMeta ? (
                                <div className="flex items-baseline gap-1.5 shrink-0 tabular-nums">
                                  <span className="text-[10px] line-through text-slate-400">
                                    {`-${formatCents(s.amountCents)}`}
                                  </span>
                                  <strong className="text-emerald-600 dark:text-emerald-400">
                                    {effectiveAmt === 0 ? 'R$ 0,00' : `-${formatCents(effectiveAmt)}`}
                                  </strong>
                                </div>
                              ) : (
                                <strong
                                  className={`tabular-nums shrink-0 whitespace-nowrap ${
                                    s.isSangria ? 'text-indigo-500 dark:text-indigo-300' : 'text-rose-500'
                                  }`}
                                >
                                  {`-${formatCents(s.amountCents)}`}
                                </strong>
                              )}
                            </div>
                            <div className="w-full flex items-center justify-between gap-1.5 text-[10px]">
                              <span className="text-slate-500 dark:text-[#8696a0] truncate flex items-center gap-1">
                                {resMeta ? (
                                  <span className="font-black text-emerald-600 dark:text-emerald-300">
                                    {resMeta.shortLabel}
                                  </span>
                                ) : surplusMatch ? (
                                  <span className="font-black text-amber-600 dark:text-amber-300">
                                    {surplusMatch.similarityPct}% compatível c/ sobra
                                  </span>
                                ) : savedNote ? (
                                  `Obs: ${savedNote}`
                                ) : (
                                  s.detailNote || s.source || 'Ver origem'
                                )}
                              </span>
                              <span className="text-indigo-500 dark:text-indigo-400 font-bold opacity-80 group-hover:opacity-100 shrink-0">
                                {resMeta ? 'Alterar →' : surplusMatch ? 'Resolver →' : 'Detalhar →'}
                              </span>
                            </div>
                          </button>
                        );
                      })}
                    {(result.cashDrawerSummary?.manualCashAdjustments || []).map((adj) => {
                      const isInflow = adj.direction === 'inflow';
                      return (
                        <div
                          key={`adj-${adj.id}`}
                          className={`flex items-center justify-between gap-2 px-3 py-2 rounded-xl border ${
                            isInflow
                              ? 'border-emerald-500/25 bg-emerald-500/5'
                              : 'border-rose-500/25 bg-rose-500/5'
                          }`}
                        >
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              <span
                                className={`px-1.5 py-0.5 rounded text-[9px] font-black uppercase shrink-0 ${
                                  isInflow
                                    ? 'bg-emerald-500/20 text-emerald-700 dark:text-emerald-300'
                                    : 'bg-rose-500/20 text-rose-700 dark:text-rose-300'
                                }`}
                              >
                                Justificativa
                              </span>
                              <span className="text-slate-800 dark:text-[#e9edef] font-semibold truncate">
                                {adj.description}
                              </span>
                            </div>
                            {adj.operator && (
                              <span className="block text-[10px] text-slate-500 dark:text-[#8696a0] truncate mt-0.5">
                                Resp.: {adj.operator}
                              </span>
                            )}
                          </div>
                          <strong
                            className={`tabular-nums shrink-0 whitespace-nowrap ${
                              isInflow ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-500'
                            }`}
                          >
                            {isInflow ? `+${formatCents(adj.amountCents)}` : `-${formatCents(adj.amountCents)}`}
                          </strong>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

            {row.key === 'pendentes' && pendingDebtors.length > 0 && (() => {
              const txtPendingSumCents = pendingDebtors.reduce((acc, p) => acc + Number(p.amountCents || 0), 0);
              const txtVsPdvDiffCents = txtPendingSumCents - Number(row.systemCents || 0);
              const isTxtExactMatch = Math.abs(txtVsPdvDiffCents) <= 5;
              return (
                <div className="rounded-2xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#202c33]/75 p-4 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-xs font-black uppercase tracking-wider text-slate-700 dark:text-[#aebac1]">
                      Notas Pendentes / Clientes no Fechamento TXT ({pendingDebtors.length})
                    </p>
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span className="px-2.5 py-1 rounded-full bg-slate-100 dark:bg-[#111b21] border border-slate-200 dark:border-[#2a3942] font-black text-slate-900 dark:text-white tabular-nums">
                        Soma TXT: {formatCents(txtPendingSumCents)}
                      </span>
                      <span
                        className={`px-2.5 py-1 rounded-full font-black text-[11px] tabular-nums ${
                          isTxtExactMatch
                            ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                            : 'bg-rose-500/15 text-rose-700 dark:text-rose-300'
                        }`}
                      >
                        {isTxtExactMatch
                          ? `✓ Bate 100% com Sistema PDV (${formatCents(row.systemCents)})`
                          : `⚠ Diverge do Sistema PDV (${formatCents(row.systemCents)}) • Dif: ${txtVsPdvDiffCents > 0 ? '+' : ''}${formatCents(txtVsPdvDiffCents)}`}
                      </span>
                    </div>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 text-xs">
                    {pendingDebtors.map((p, idx) => (
                      <div key={idx} className="flex items-center justify-between px-3 py-2 rounded-xl bg-slate-50 dark:bg-[#111b21]">
                        <span className="text-slate-700 dark:text-[#d1d7db] truncate pr-2">{p.debtor}</span>
                        <strong className="text-amber-600 dark:text-amber-400 tabular-nums shrink-0">{formatCents(p.amountCents)}</strong>
                      </div>
                    ))}
                  </div>
                </div>
              );
            })()}
          </div>
        </div>
      </div>

      <CashOperationDetailModal
        operationItem={inspectedOp?.item || null}
        pairedItems={inspectedOp?.paired || []}
        result={result}
        onReclassifySystemItem={onReclassifySystemItem}
        onInspectInRawReport={onInspectInRawReport}
        onEditPosNickname={onEditPosNickname}
        onClose={() => setInspectedOp(null)}
      />

      <CashOutflowOriginModal
        isOpen={Boolean(selectedOutflowOrigin)}
        outflowItem={selectedOutflowOrigin as any}
        result={result}
        parsedFiles={parsedFiles}
        outflowNotesByKey={outflowNotesByKey}
        outflowResolutionsByKey={outflowResolutionsByKey}
        historicalSessions={historicalSessions}
        onSaveNote={onSaveOutflowNote}
        onResolveOutflow={onResolveOutflow}
        onClose={() => setSelectedOutflowOrigin(null)}
      />
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(modalContent, document.body) : modalContent;
}
