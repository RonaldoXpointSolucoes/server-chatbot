import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Building2,
  Calendar,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  CreditCard,
  ExternalLink,
  FileSpreadsheet,
  FileText,
  Filter,
  Landmark,
  Layers,
  Link2,
  Loader2,
  RefreshCw,
  RotateCcw,
  Search,
  Settings,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Upload,
  X
} from 'lucide-react';
import type { CashSessionRow } from '../../services/cashReconciliationService';
import { ParsedCashFileResult, formatCents } from '../../types/cashReconciliation';
import {
  C6BankRedactedConfig,
  C6NormalizedChargeback,
  C6RelSyncResponse,
  fetchC6BankConfig,
  isC6ReadyForOneClickSync,
  syncC6BankReports
} from '../../services/cashC6BankService';
import {
  convertC6ChargebacksToSettlementResolutions,
  convertC6SyncPayloadToUploadedItems,
  extractC6ChargebacksFromSnapshots,
  normalizeC6ChargebackRecord,
  resolveC6BankSettlementRange
} from '../../utils/cashC6IntegrationHelper.mjs';
import { CashC6RelModal, CashC6RelModalTab } from './CashC6RelModal';
import type {
  BankSettlementChargebackAlert,
  BankSettlementDailyBatch,
  BankSettlementManualResolution,
  BankSettlementOfxEntry,
  BankSettlementReconciliationResult,
  BankSettlementResolutionStatus,
  BankSettlementSaleItem,
  BankSettlementStatus,
  SessionSettlementSnapshot,
  StoredSettlementOfxFile
} from '../../types/cashBankSettlement';
import {
  loadBankSettlementWorkspaceData,
  removeExtraOfxFile,
  saveBankSettlementManualResolution,
  uploadAndPersistExtraOfxFiles
} from '../../services/cashBankSettlementService';
import { buildBankSettlementReconciliation } from '../../utils/cashBankSettlementEngine.mjs';
import { addDaysIso } from '../../utils/cashFileParsers.mjs';
import { getTodayLocalIsoDate } from '../../utils/cashPendingAgendaHelper.mjs';
import {
  extractCashErrorMessage,
  formatDateBr
} from '../../utils/cashReconciliationServiceHelper.mjs';
import {
  BankOfxLogoBadge,
  C6PayLogoBadge,
  CardMethodBadge,
  PixLogoBadge,
  RedeLogoBadge
} from './CashSourceBadge';

export interface CashBankSettlementViewProps {
  tenantId: string;
  companyName?: string;
  companyCnpj?: string;
  pdvApiKey?: string;
  c6Config?: C6BankRedactedConfig | null;
  sessions: CashSessionRow[];
  rulesConfig?: Record<string, unknown>;
  onBack: () => void;
  onOpenSession?: (sessionId: string) => void;
  onC6ConfigUpdated?: (nextConfig: C6BankRedactedConfig) => void;
  notifyToast?: (msg: string, type?: 'success' | 'error' | 'info') => void;
}

type PeriodPresetKey = '7d' | '15d' | '30d' | '60d' | 'month' | 'all' | 'custom';
type SettlementSubTabKey = 'batches' | 'sales' | 'chargebacks' | 'ofx';
type BatchStatusFilterKey = 'all' | 'divergent' | 'awaiting_ofx' | 'in_transit' | 'settled';
type SaleStatusFilterKey =
  | 'all'
  | 'settled'
  | 'in_transit'
  | 'awaiting_ofx'
  | 'partial_shortage'
  | 'chargeback_or_overdue';
type OfxKindFilterKey = 'all' | 'acquirer_settlement' | 'pix_credit' | 'chargeback_or_reversal' | 'others';
type OfxLinkFilterKey = 'all' | 'linked' | 'unlinked';

const WEEKDAY_SHORT_PT = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];

function formatDateWithWeekdayBr(isoDate?: string | null): string {
  const clean = String(isoDate || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(clean)) return clean || '—';
  const dt = new Date(`${clean}T12:00:00Z`);
  if (Number.isNaN(dt.getTime())) return formatDateBr(clean);
  const wd = WEEKDAY_SHORT_PT[dt.getUTCDay()] || '';
  return `${wd}, ${formatDateBr(clean)}`;
}

function formatDateShortDdMm(isoDate?: string | null): string {
  const m = String(isoDate || '').trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return m ? `${m[3]}/${m[2]}` : String(isoDate || '—');
}

function computePresetDates(preset: Exclude<PeriodPresetKey, 'custom'>, todayIso: string): { start: string; end: string } {
  if (preset === 'all') return { start: '', end: '' };
  if (preset === 'month') {
    return { start: `${todayIso.slice(0, 7)}-01`, end: todayIso };
  }
  const daysBack = preset === '7d' ? 6 : preset === '15d' ? 14 : preset === '30d' ? 29 : 59;
  return {
    start: addDaysIso(todayIso, -daysBack),
    end: todayIso
  };
}

function getSettlementStatusVisual(status: BankSettlementStatus, hasManualSettled = false) {
  if (hasManualSettled) {
    return {
      pill: 'border-teal-500/40 bg-teal-500/12 text-teal-700 dark:text-teal-300',
      cardBorder: 'border-teal-500/35',
      dot: 'bg-teal-500'
    };
  }
  switch (status) {
    case 'settled':
    case 'settled_consolidated':
    case 'settled_manual':
      return {
        pill: 'border-emerald-500/40 bg-emerald-500/12 text-emerald-700 dark:text-emerald-300',
        cardBorder: 'border-slate-200/80 dark:border-[#2a3942]',
        dot: 'bg-emerald-500'
      };
    case 'in_transit':
      return {
        pill: 'border-sky-500/40 bg-sky-500/12 text-sky-700 dark:text-sky-300',
        cardBorder: 'border-sky-500/30',
        dot: 'bg-sky-500'
      };
    case 'awaiting_ofx':
      return {
        pill: 'border-amber-500/45 bg-amber-500/12 text-amber-800 dark:text-amber-300',
        cardBorder: 'border-amber-500/35',
        dot: 'bg-amber-500'
      };
    case 'partial_shortage':
      return {
        pill: 'border-orange-500/45 bg-orange-500/14 text-orange-800 dark:text-orange-300',
        cardBorder: 'border-orange-500/45 bg-orange-500/[0.03]',
        dot: 'bg-orange-500'
      };
    case 'overdue_unpaid':
    case 'chargeback':
    default:
      return {
        pill: 'border-rose-500/45 bg-rose-500/14 text-rose-700 dark:text-rose-300',
        cardBorder: 'border-rose-500/45 bg-rose-500/[0.03]',
        dot: 'bg-rose-500'
      };
  }
}

function renderChannelBadge(channel: string, channelLabel?: string, compact = false) {
  if (channel === 'c6pay') return <C6PayLogoBadge compact={compact} />;
  if (channel === 'rede') return <RedeLogoBadge compact={compact} />;
  if (channel === 'pix_conta' || channel === 'pix_maquininha') {
    return (
      <span className="inline-flex items-center gap-1 flex-wrap">
        <PixLogoBadge compact={compact} />
        <span className="text-[10px] font-black text-slate-600 dark:text-[#aebac1]">
          {channel === 'pix_maquininha' ? 'Maq.' : 'Conta'}
        </span>
      </span>
    );
  }
  return <CardMethodBadge subLabel={channelLabel || 'Cartão'} compact={compact} />;
}

function getOfxKindBadgeSpec(entryKind: string) {
  switch (entryKind) {
    case 'acquirer_settlement':
      return {
        label: 'Liquidação Maquininha',
        cls: 'border-indigo-500/35 bg-indigo-500/12 text-indigo-700 dark:text-indigo-300'
      };
    case 'pix_credit':
      return {
        label: 'PIX Cliente',
        cls: 'border-[#32BCAD]/40 bg-[#32BCAD]/12 text-[#0f766e] dark:text-[#5eead4]'
      };
    case 'chargeback_or_reversal':
      return {
        label: 'Estorno / Chargeback',
        cls: 'border-rose-500/45 bg-rose-500/15 text-rose-700 dark:text-rose-300'
      };
    case 'other_debit':
      return {
        label: 'Saída / Débito',
        cls: 'border-slate-300 dark:border-[#3b4a54] bg-slate-100 dark:bg-[#111b21] text-slate-600 dark:text-[#8696a0]'
      };
    case 'other_credit':
    default:
      return {
        label: 'Outro Crédito',
        cls: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
      };
  }
}

function normalizeSearchQuery(raw: string): string {
  return String(raw || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

function matchesAmountSearch(queryNorm: string, centsValues: number[]): boolean {
  const digitsOnly = queryNorm.replace(/[^\d,.-]/g, '').replace(',', '.');
  if (!digitsOnly || !/\d/.test(digitsOnly)) return false;
  const parsedFloat = Number(digitsOnly);
  const queryCents = Number.isFinite(parsedFloat) && digitsOnly.includes('.')
    ? Math.round(parsedFloat * 100)
    : null;

  for (const c of centsValues) {
    const formattedNorm = normalizeSearchQuery(formatCents(c));
    if (formattedNorm.includes(queryNorm)) return true;
    if (queryCents !== null && Math.abs(Math.abs(c) - Math.abs(queryCents)) <= 2) return true;
  }
  return false;
}

export function CashBankSettlementView({
  tenantId,
  companyName,
  companyCnpj = '',
  pdvApiKey = '',
  c6Config = null,
  sessions,
  rulesConfig,
  onBack,
  onOpenSession,
  onC6ConfigUpdated,
  notifyToast
}: CashBankSettlementViewProps) {
  const todayIso = useMemo(() => getTodayLocalIsoDate(), []);

  const initialPreset = useMemo<Exclude<PeriodPresetKey, 'custom'>>(() => {
    if (!sessions || sessions.length === 0) return '30d';
    const cutoff30 = addDaysIso(todayIso, -29);
    const hasRecent = sessions.some((s) => String(s.reference_date || '') >= cutoff30);
    return hasRecent ? '30d' : 'all';
  }, [sessions, todayIso]);

  const [periodPreset, setPeriodPreset] = useState<PeriodPresetKey>(initialPreset);
  const [startDateIso, setStartDateIso] = useState<string>(() => computePresetDates(initialPreset, todayIso).start);
  const [endDateIso, setEndDateIso] = useState<string>(() => computePresetDates(initialPreset, todayIso).end);

  const [activeTab, setActiveTab] = useState<SettlementSubTabKey>('batches');
  const [isLoadingWorkspace, setIsLoadingWorkspace] = useState<boolean>(false);
  const [isUploadingOfx, setIsUploadingOfx] = useState<boolean>(false);
  const [isDraggingOfx, setIsDraggingOfx] = useState<boolean>(false);
  const [removingOfxId, setRemovingOfxId] = useState<string | null>(null);
  const [savingTargetKey, setSavingTargetKey] = useState<string | null>(null);
  const [uploadErrors, setUploadErrors] = useState<string[]>([]);
  const [reloadNonce, setReloadNonce] = useState<number>(0);

  const [hydratedSnapshots, setHydratedSnapshots] = useState<SessionSettlementSnapshot[]>([]);
  const [extraOfxFiles, setExtraOfxFiles] = useState<StoredSettlementOfxFile[]>([]);
  const [manualSettlementMap, setManualSettlementMap] = useState<
    Record<string, BankSettlementManualResolution>
  >({});

  // Filtros da Aba 1 (Lotes D+1)
  const [batchStatusFilter, setBatchStatusFilter] = useState<BatchStatusFilterKey>('all');
  const [batchAcquirerFilter, setBatchAcquirerFilter] = useState<string>('all');
  const [expandedBatchKeys, setExpandedBatchKeys] = useState<Record<string, boolean>>({});

  // Filtros da Aba 2 (Venda a Venda PDV)
  const [salesSearch, setSalesSearch] = useState<string>('');
  const [salesChannelFilter, setSalesChannelFilter] = useState<string>('all');
  const [salesStatusFilter, setSalesStatusFilter] = useState<SaleStatusFilterKey>('all');
  const [visibleSalesLimit, setVisibleSalesLimit] = useState<number>(100);
  const [activeNoteTargetKey, setActiveNoteTargetKey] = useState<string | null>(null);

  // Filtros da Aba 3 (Radar de Chargebacks)
  const [showResolvedAlerts, setShowResolvedAlerts] = useState<boolean>(false);

  // Filtros da Aba 4 (Extrato OFX Concatenado)
  const [ofxSearch, setOfxSearch] = useState<string>('');
  const [ofxKindFilter, setOfxKindFilter] = useState<OfxKindFilterKey>('all');
  const [ofxLinkFilter, setOfxLinkFilter] = useState<OfxLinkFilterKey>('all');
  const [visibleOfxLimit, setVisibleOfxLimit] = useState<number>(120);

  // Rascunhos de observação para marcações manuais (lotes, vendas e alertas)
  const [noteDrafts, setNoteDrafts] = useState<Record<string, string>>({});

  // Integração 1-Clique C6-Rel (Extrato OFX C6 + EDI PayGo / Chargebacks)
  const [localC6Config, setLocalC6Config] = useState<C6BankRedactedConfig | null>(c6Config);
  const [isSyncingC6, setIsSyncingC6] = useState<boolean>(false);
  const [c6ModalState, setC6ModalState] = useState<{
    isOpen: boolean;
    initialTab: CashC6RelModalTab;
  }>({ isOpen: false, initialTab: 'credentials' });
  const [c6SessionChargebacks, setC6SessionChargebacks] = useState<C6NormalizedChargeback[]>([]);

  useEffect(() => {
    if (c6Config) {
      setLocalC6Config(c6Config);
    }
  }, [c6Config]);

  useEffect(() => {
    if (!tenantId || c6Config) return;
    let cancelled = false;
    void fetchC6BankConfig({ tenantId, apiKey: pdvApiKey }).then((res) => {
      if (!cancelled) {
        setLocalC6Config(res.config);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [tenantId, pdvApiKey, c6Config]);

  const effectiveC6Config = c6Config || localC6Config;
  const c6ReadyForOneClick = useMemo(
    () => isC6ReadyForOneClickSync(effectiveC6Config, tenantId),
    [effectiveC6Config, tenantId]
  );

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const activeTenantRef = useRef<string>(tenantId);
  activeTenantRef.current = tenantId;

  const emitToast = useCallback(
    (msg: string, type: 'success' | 'error' | 'info' = 'info') => {
      if (notifyToast) {
        notifyToast(msg, type);
      }
    },
    [notifyToast]
  );

  // Ao trocar de empresa, limpa estados anteriores para garantir isolamento visual imediato
  useEffect(() => {
    const nextPreset: Exclude<PeriodPresetKey, 'custom'> =
      sessions.length > 0 && !sessions.some((s) => String(s.reference_date || '') >= addDaysIso(todayIso, -29))
        ? 'all'
        : '30d';
    const nextRange = computePresetDates(nextPreset, todayIso);
    setPeriodPreset(nextPreset);
    setStartDateIso(nextRange.start);
    setEndDateIso(nextRange.end);
    setHydratedSnapshots([]);
    setExtraOfxFiles([]);
    setManualSettlementMap({});
    setExpandedBatchKeys({});
    setNoteDrafts({});
    setUploadErrors([]);
    setActiveNoteTargetKey(null);
    setC6SessionChargebacks([]);
  }, [tenantId]); // eslint-disable-line react-hooks/exhaustive-deps

  // Hidrata sessões do período (+ janela de +5 dias apenas para aproveitar OFX D+1/fim de semana de sessões seguintes)
  const fetchWorkspace = useCallback(async () => {
    const reqTenantId = tenantId;
    if (!reqTenantId) {
      setHydratedSnapshots([]);
      setExtraOfxFiles([]);
      setManualSettlementMap({});
      return;
    }

    const minDate =
      startDateIso && endDateIso && startDateIso > endDateIso ? endDateIso : startDateIso;
    const maxDate =
      startDateIso && endDateIso && startDateIso > endDateIso ? startDateIso : endDateIso;
    const extendedEndForOfxGrace = maxDate ? addDaysIso(maxDate, 5) : '';

    setIsLoadingWorkspace(true);
    try {
      const workspace = await loadBankSettlementWorkspaceData(
        reqTenantId,
        sessions,
        minDate || undefined,
        extendedEndForOfxGrace || undefined
      );
      if (activeTenantRef.current !== reqTenantId) return;
      setHydratedSnapshots(workspace.sessionSnapshots);
      setExtraOfxFiles(workspace.extraOfxFiles);
      setManualSettlementMap(workspace.manualSettlementMap);
    } catch {
      if (activeTenantRef.current !== reqTenantId) return;
      emitToast('Não foi possível sincronizar todos os dados da conciliação bancária.', 'error');
    } finally {
      if (activeTenantRef.current === reqTenantId) {
        setIsLoadingWorkspace(false);
      }
    }
  }, [tenantId, sessions, startDateIso, endDateIso, emitToast]);

  useEffect(() => {
    void reloadNonce;
    void fetchWorkspace();
  }, [fetchWorkspace, reloadNonce]);

  const { inPeriodSnapshots, graceFollowingSessionOfxFiles } = useMemo(() => {
    const minDate =
      startDateIso && endDateIso && startDateIso > endDateIso ? endDateIso : startDateIso;
    const maxDate =
      startDateIso && endDateIso && startDateIso > endDateIso ? startDateIso : endDateIso;

    const inPeriod: SessionSettlementSnapshot[] = [];
    const graceOfx: StoredSettlementOfxFile[] = [];

    for (const snap of hydratedSnapshots) {
      const refDate = String(snap.referenceDate || '').trim();
      if (minDate && refDate < minDate) continue;
      if (maxDate && refDate > maxDate) {
        // Aproveita exclusivamente extratos OFX dos dias seguintes (D+1 / segunda-feira) para comprovar vendas de fim de período
        for (let idx = 0; idx < (snap.parsedFilesSnapshot || []).length; idx += 1) {
          const pf = snap.parsedFilesSnapshot[idx];
          if (!pf || (pf.fileType !== 'extrato_ofx' && pf.fileType !== 'extrato_generico')) continue;
          graceOfx.push({
            id: `grace_${snap.sessionId}_${idx}`,
            fileName: pf.fileName || `extrato_${refDate}.ofx`,
            fileType: pf.fileType,
            uploadedAt: snap.updatedAt || '',
            periodStart: pf.periodStart || refDate,
            periodEnd: pf.periodEnd || refDate,
            summary: (pf.summary || {}) as Record<string, unknown>,
            rows: (Array.isArray(pf.rows) ? pf.rows : []) as Array<Record<string, unknown>>
          });
        }
        continue;
      }
      inPeriod.push(snap);
    }

    return { inPeriodSnapshots: inPeriod, graceFollowingSessionOfxFiles: graceOfx };
  }, [hydratedSnapshots, startDateIso, endDateIso]);

  const reconciliation = useMemo<BankSettlementReconciliationResult>(() => {
    const combinedOfxFiles =
      graceFollowingSessionOfxFiles.length > 0
        ? [...extraOfxFiles, ...graceFollowingSessionOfxFiles]
        : extraOfxFiles;

    const baseResult = buildBankSettlementReconciliation({
      sessionSnapshots: inPeriodSnapshots,
      extraOfxFiles: combinedOfxFiles,
      manualSettlementMap,
      todayIso
    }) as BankSettlementReconciliationResult;

    const allC6Chargebacks = extractC6ChargebacksFromSnapshots(
      inPeriodSnapshots,
      c6SessionChargebacks
    ) as C6NormalizedChargeback[];

    if (allC6Chargebacks.length === 0) {
      return baseResult;
    }

    const cbRes = convertC6ChargebacksToSettlementResolutions(
      allC6Chargebacks,
      baseResult.saleItems,
      manualSettlementMap
    ) as {
      radarAlerts: BankSettlementChargebackAlert[];
    };

    const existingAlertIds = new Set(baseResult.chargebackAlerts.map((a) => a.alertId));
    const existingOfxDateAmountSet = new Set(
      baseResult.chargebackAlerts
        .filter((a) => a.kind === 'ofx_reversal_debit')
        .map((a) => `${a.dateStr}|${Math.abs(Number(a.amountCents || 0))}`)
    );

    const extraAlerts = cbRes.radarAlerts.filter(
      (alert) =>
        !existingAlertIds.has(alert.alertId) &&
        !existingOfxDateAmountSet.has(`${alert.dateStr}|${Math.abs(Number(alert.amountCents || 0))}`)
    );

    if (extraAlerts.length === 0) {
      return baseResult;
    }

    const mergedAlerts = [...extraAlerts, ...baseResult.chargebackAlerts];
    const unresolvedExtra = extraAlerts.filter((a) => !a.isResolved);
    const extraUnresolvedCents = unresolvedExtra.reduce(
      (sum, a) => sum + Math.abs(Number(a.amountCents || 0)),
      0
    );

    return {
      ...baseResult,
      chargebackAlerts: mergedAlerts,
      kpis: {
        ...baseResult.kpis,
        chargebackAlertsCount: baseResult.kpis.chargebackAlertsCount + unresolvedExtra.length,
        shortageAndChargebackCents:
          baseResult.kpis.shortageAndChargebackCents + extraUnresolvedCents
      }
    };
  }, [
    inPeriodSnapshots,
    extraOfxFiles,
    graceFollowingSessionOfxFiles,
    manualSettlementMap,
    todayIso,
    c6SessionChargebacks
  ]);

  const saleById = useMemo(() => {
    const map = new Map<string, BankSettlementSaleItem>();
    for (const sale of reconciliation.saleItems) {
      map.set(sale.saleId, sale);
    }
    return map;
  }, [reconciliation.saleItems]);

  const handleSelectPreset = (preset: Exclude<PeriodPresetKey, 'custom'>) => {
    const range = computePresetDates(preset, todayIso);
    setPeriodPreset(preset);
    setStartDateIso(range.start);
    setEndDateIso(range.end);
    setVisibleSalesLimit(100);
    setVisibleOfxLimit(120);
  };

  const handleApplyC6SyncToSettlement = async (syncRes: C6RelSyncResponse) => {
    const reqTenantId = tenantId;
    if (!reqTenantId) return;

    const converted = convertC6SyncPayloadToUploadedItems(syncRes, { rulesConfig }) as {
      extraOfxFile: StoredSettlementOfxFile | null;
      chargebacks: C6NormalizedChargeback[];
      stats: {
        statementRows: number;
        pixRows: number;
        c6PayRows: number;
        chargebacksCount: number;
      };
    };

    let persistedOfxAdded = 0;
    let persistedOfxDedup = 0;

    if (syncRes.virtualOfxText && syncRes.virtualOfxText.trim()) {
      const ofxName =
        converted.extraOfxFile?.fileName ||
        `C6Bank_API_Extrato_${syncRes.startDate}_a_${syncRes.endDate}.ofx`;
      const virtualBrowserFile = new File([syncRes.virtualOfxText], ofxName, {
        type: 'application/x-ofx'
      });
      const persistRes = await uploadAndPersistExtraOfxFiles(
        reqTenantId,
        [virtualBrowserFile],
        extraOfxFiles,
        rulesConfig
      );
      if (activeTenantRef.current !== reqTenantId) return;
      setExtraOfxFiles(persistRes.extraOfxFiles);
      persistedOfxAdded = persistRes.addedCount;
      persistedOfxDedup = persistRes.duplicateTxSkipped;
    }

    if (converted.chargebacks.length > 0) {
      setC6SessionChargebacks((prev) => {
        const map = new Map<string, C6NormalizedChargeback>();
        for (const item of [...prev, ...converted.chargebacks]) {
          map.set(item.id, item);
        }
        return Array.from(map.values());
      });

      const autoMatch = convertC6ChargebacksToSettlementResolutions(
        converted.chargebacks,
        reconciliation.saleItems,
        manualSettlementMap
      ) as {
        matchedResolutions: BankSettlementManualResolution[];
      };

      let workingMap = manualSettlementMap;
      for (const resItem of autoMatch.matchedResolutions) {
        workingMap = await saveBankSettlementManualResolution(
          reqTenantId,
          resItem,
          resItem.targetKey,
          workingMap
        );
      }
      if (activeTenantRef.current === reqTenantId && autoMatch.matchedResolutions.length > 0) {
        setManualSettlementMap(workingMap);
      }
      setActiveTab('chargebacks');
    }

    const dedupHint =
      persistedOfxDedup > 0 ? ` (${persistedOfxDedup} já existentes deduplicados)` : '';
    const cbHint =
      converted.stats.chargebacksCount > 0
        ? ` • 🚨 ${converted.stats.chargebacksCount} Chargeback(s)/Estorno(s) no Radar!`
        : '';
    void persistedOfxAdded;

    emitToast(
      `⚡ C6-Rel (${formatDateBr(syncRes.startDate)}..${formatDateBr(syncRes.endDate)}): Extrato OFX (${converted.stats.statementRows} lanç., ${converted.stats.pixRows} PIX)${dedupHint}${cbHint}`,
      converted.stats.chargebacksCount > 0 ? 'error' : 'success'
    );
  };

  const handleApplyEdiParsedToSettlement = async (parsedFile: ParsedCashFileResult) => {
    const rawCbs = Array.isArray(parsedFile.summary?.ediChargebacks)
      ? (parsedFile.summary.ediChargebacks as unknown[])
      : [];
    const normalizedCbs = rawCbs
      .map((cb, idx) => normalizeC6ChargebackRecord(cb, idx) as C6NormalizedChargeback | null)
      .filter((cb): cb is C6NormalizedChargeback => Boolean(cb));

    if (normalizedCbs.length > 0) {
      setC6SessionChargebacks((prev) => {
        const map = new Map<string, C6NormalizedChargeback>();
        for (const item of [...prev, ...normalizedCbs]) {
          map.set(item.id, item);
        }
        return Array.from(map.values());
      });

      const autoMatch = convertC6ChargebacksToSettlementResolutions(
        normalizedCbs,
        reconciliation.saleItems,
        manualSettlementMap
      ) as {
        matchedResolutions: BankSettlementManualResolution[];
      };

      let workingMap = manualSettlementMap;
      for (const resItem of autoMatch.matchedResolutions) {
        workingMap = await saveBankSettlementManualResolution(
          tenantId,
          resItem,
          resItem.targetKey,
          workingMap
        );
      }
      if (autoMatch.matchedResolutions.length > 0) {
        setManualSettlementMap(workingMap);
      }
      setActiveTab('chargebacks');
      emitToast(
        `${normalizedCbs.length} registro(s) de Chargeback/Estorno do EDI "${parsedFile.fileName}" enviados ao Radar!`,
        'info'
      );
    } else {
      emitToast(
        `Arquivo EDI "${parsedFile.fileName}" lido (${parsedFile.rows.length} vendas e zero chargebacks).`,
        'success'
      );
    }
  };

  const handleTriggerC6RelInSettlement = async () => {
    if (!tenantId || isSyncingC6) return;
    if (!c6ReadyForOneClick) {
      setC6ModalState({ isOpen: true, initialTab: 'credentials' });
      emitToast(
        'Configure o Certificado mTLS e Client ID do C6 Bank para capturar o extrato e chargebacks em 1 clique!',
        'info'
      );
      return;
    }

    const range = resolveC6BankSettlementRange(startDateIso, endDateIso, todayIso) as {
      startDate: string;
      endDate: string;
    };
    const reqTenantId = tenantId;
    setIsSyncingC6(true);
    try {
      const syncRes = await syncC6BankReports({
        tenantId: reqTenantId,
        startDate: range.startDate,
        endDate: range.endDate,
        apiKey: pdvApiKey
      });
      if (activeTenantRef.current !== reqTenantId) return;
      await handleApplyC6SyncToSettlement(syncRes);
    } catch (err: unknown) {
      if (activeTenantRef.current === reqTenantId) {
        const errMsg = extractCashErrorMessage(err, 'Falha ao capturar C6-Rel.');
        emitToast(errMsg, 'error');
        if (errMsg.includes('Deploy Server') || errMsg.toLowerCase().includes('credencia')) {
          setC6ModalState({ isOpen: true, initialTab: 'credentials' });
        }
      }
    } finally {
      if (activeTenantRef.current === reqTenantId) {
        setIsSyncingC6(false);
      }
    }
  };

  const handleProcessOfxUpload = async (incomingFiles: FileList | File[] | null) => {
    if (!incomingFiles || incomingFiles.length === 0 || isUploadingOfx) return;
    if (!tenantId) {
      emitToast('Selecione uma empresa válida antes de concatenar extratos OFX.', 'error');
      return;
    }

    setIsUploadingOfx(true);
    setUploadErrors([]);
    const reqTenantId = tenantId;

    try {
      const res = await uploadAndPersistExtraOfxFiles(
        reqTenantId,
        incomingFiles,
        extraOfxFiles,
        rulesConfig
      );
      if (activeTenantRef.current !== reqTenantId) return;

      setExtraOfxFiles(res.extraOfxFiles);
      if (res.errors.length > 0) {
        setUploadErrors(res.errors);
      }

      if (res.addedCount > 0) {
        const dupInfo =
          res.duplicateTxSkipped > 0
            ? ` (${res.duplicateTxSkipped} lançamento(s) sobreposto(s) deduplicado(s) automaticamente)`
            : '';
        emitToast(
          `${res.addedCount} extrato(s) bancário(s) concatenado(s) com sucesso!${dupInfo}`,
          'success'
        );
      } else if (res.errors.length > 0) {
        emitToast(res.errors[0], 'error');
      } else {
        emitToast(
          'Todos os lançamentos deste extrato já estavam presentes e deduplicados no pool OFX.',
          'info'
        );
      }
    } catch {
      if (activeTenantRef.current === reqTenantId) {
        emitToast('Falha inesperada ao importar extratos OFX.', 'error');
      }
    } finally {
      if (activeTenantRef.current === reqTenantId) {
        setIsUploadingOfx(false);
      }
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    }
  };

  const handleRemoveExtraFile = async (file: StoredSettlementOfxFile) => {
    if (!tenantId || removingOfxId) return;
    const reqTenantId = tenantId;
    setRemovingOfxId(file.id);
    try {
      const next = await removeExtraOfxFile(reqTenantId, file.id, extraOfxFiles);
      if (activeTenantRef.current !== reqTenantId) return;
      setExtraOfxFiles(next);
      emitToast(`Extrato "${file.fileName}" removido da concatenação.`, 'info');
    } catch {
      if (activeTenantRef.current === reqTenantId) {
        emitToast('Erro ao remover extrato OFX complementar.', 'error');
      }
    } finally {
      if (activeTenantRef.current === reqTenantId) {
        setRemovingOfxId(null);
      }
    }
  };

  const handleApplyManualResolution = async (params: {
    targetKey: string;
    targetKind: 'sale' | 'batch' | 'alert';
    status: BankSettlementResolutionStatus | null;
    linkedBankTxKey?: string | null;
    settledDate?: string | null;
    settledAmountCents?: number;
    explicitNote?: string;
    toastMessage?: string;
  }) => {
    if (!tenantId || savingTargetKey) return;
    const reqTenantId = tenantId;
    const {
      targetKey,
      targetKind,
      status,
      linkedBankTxKey,
      settledDate,
      settledAmountCents,
      explicitNote,
      toastMessage
    } = params;

    const draftNote =
      explicitNote !== undefined
        ? explicitNote.trim()
        : String(noteDrafts[targetKey] || '').trim();

    const resolutionPayload: BankSettlementManualResolution | null = status
      ? {
          targetKey,
          targetKind,
          status,
          ...(linkedBankTxKey ? { linkedBankTxKey } : {}),
          ...(settledDate ? { settledDate } : {}),
          ...(settledAmountCents !== undefined ? { settledAmountCents } : {}),
          ...(draftNote ? { note: draftNote } : {}),
          updatedAt: new Date().toISOString()
        }
      : null;

    setSavingTargetKey(targetKey);
    try {
      const nextMap = await saveBankSettlementManualResolution(
        reqTenantId,
        resolutionPayload,
        targetKey,
        manualSettlementMap
      );
      if (activeTenantRef.current !== reqTenantId) return;
      setManualSettlementMap(nextMap);
      if (activeNoteTargetKey === targetKey) {
        setActiveNoteTargetKey(null);
      }
      if (toastMessage) {
        emitToast(
          toastMessage,
          status === 'chargeback' ? 'error' : status === 'settled_manual' ? 'success' : 'info'
        );
      } else if (!status) {
        emitToast('Marcação manual removida e status recalculado pelo OFX.', 'info');
      } else if (status === 'settled_manual') {
        emitToast('Pagamento confirmado manualmente!', 'success');
      } else if (status === 'chargeback') {
        emitToast('Marcado como Chargeback / Estorno!', 'info');
      } else {
        emitToast('Alerta arquivado como ignorado.', 'info');
      }
    } catch {
      if (activeTenantRef.current === reqTenantId) {
        emitToast('Não foi possível salvar a marcação manual.', 'error');
      }
    } finally {
      if (activeTenantRef.current === reqTenantId) {
        setSavingTargetKey(null);
      }
    }
  };

  // Filtros derivados da Aba 1 (Lotes Diários & Cartões D+1)
  const availableBatchAcquirers = useMemo(() => {
    const map = new Map<string, { key: string; label: string; count: number }>();
    for (const b of reconciliation.dailyBatches) {
      const curr = map.get(b.acquirer);
      if (curr) curr.count += 1;
      else map.set(b.acquirer, { key: b.acquirer, label: b.acquirerLabel, count: 1 });
    }
    if (!map.has('c6pay')) map.set('c6pay', { key: 'c6pay', label: 'C6 Pay', count: 0 });
    if (!map.has('rede')) map.set('rede', { key: 'rede', label: 'Rede', count: 0 });
    return Array.from(map.values());
  }, [reconciliation.dailyBatches]);

  const filteredBatches = useMemo(() => {
    return reconciliation.dailyBatches.filter((batch) => {
      if (batchAcquirerFilter !== 'all' && batch.acquirer !== batchAcquirerFilter) {
        return false;
      }
      if (batchStatusFilter === 'divergent') {
        return (
          batch.status === 'partial_shortage' ||
          batch.status === 'overdue_unpaid' ||
          batch.status === 'chargeback'
        );
      }
      if (batchStatusFilter === 'awaiting_ofx') {
        return batch.status === 'awaiting_ofx';
      }
      if (batchStatusFilter === 'in_transit') {
        return batch.status === 'in_transit';
      }
      if (batchStatusFilter === 'settled') {
        return batch.status === 'settled' || batch.status === 'settled_consolidated';
      }
      return true;
    });
  }, [reconciliation.dailyBatches, batchAcquirerFilter, batchStatusFilter]);

  // Filtros derivados da Aba 2 (Venda a Venda do PDV)
  const salesChannelCounts = useMemo(() => {
    const counts: Record<string, number> = {
      all: reconciliation.saleItems.length,
      pix_conta: 0,
      c6pay: 0,
      rede: 0,
      pix_maquininha: 0,
      cartao_outros: 0
    };
    for (const s of reconciliation.saleItems) {
      counts[s.channel] = (counts[s.channel] || 0) + 1;
    }
    return counts;
  }, [reconciliation.saleItems]);

  const filteredSales = useMemo(() => {
    const q = normalizeSearchQuery(salesSearch);
    return reconciliation.saleItems.filter((sale) => {
      if (salesChannelFilter !== 'all' && sale.channel !== salesChannelFilter) {
        return false;
      }
      if (salesStatusFilter === 'settled') {
        if (sale.settlementStatus !== 'settled' && sale.settlementStatus !== 'settled_consolidated') {
          return false;
        }
      } else if (salesStatusFilter === 'in_transit') {
        if (sale.settlementStatus !== 'in_transit') return false;
      } else if (salesStatusFilter === 'awaiting_ofx') {
        if (sale.settlementStatus !== 'awaiting_ofx') return false;
      } else if (salesStatusFilter === 'partial_shortage') {
        if (sale.settlementStatus !== 'partial_shortage') return false;
      } else if (salesStatusFilter === 'chargeback_or_overdue') {
        if (sale.settlementStatus !== 'chargeback' && sale.settlementStatus !== 'overdue_unpaid') {
          return false;
        }
      }

      if (!q) return true;
      const hay = normalizeSearchQuery(
        [
          sale.orderNumber,
          sale.module,
          sale.description,
          sale.operatorName,
          sale.formaPagto,
          sale.administradora,
          sale.channelLabel,
          sale.bandeira,
          sale.nsu,
          sale.referenceDate,
          formatDateBr(sale.referenceDate),
          sale.bankProofText || '',
          sale.settlementStatusLabel
        ].join(' ')
      );
      if (hay.includes(q)) return true;
      return matchesAmountSearch(q, [sale.grossCents, sale.expectedNetCents, sale.settledBankCents]);
    });
  }, [reconciliation.saleItems, salesChannelFilter, salesStatusFilter, salesSearch]);

  // Filtros derivados da Aba 3 (Radar de Chargebacks & Estornos)
  const unresolvedAlertsCount = useMemo(
    () => reconciliation.chargebackAlerts.filter((a) => !a.isResolved).length,
    [reconciliation.chargebackAlerts]
  );

  const filteredAlerts = useMemo(() => {
    if (showResolvedAlerts) return reconciliation.chargebackAlerts;
    return reconciliation.chargebackAlerts.filter((a) => !a.isResolved);
  }, [reconciliation.chargebackAlerts, showResolvedAlerts]);

  // Filtros derivados da Aba 4 (Extrato OFX Concatenado)
  const filteredOfxEntries = useMemo(() => {
    const q = normalizeSearchQuery(ofxSearch);
    return reconciliation.ofxTimeline.filter((entry) => {
      if (ofxKindFilter === 'acquirer_settlement' && entry.entryKind !== 'acquirer_settlement') {
        return false;
      }
      if (ofxKindFilter === 'pix_credit' && entry.entryKind !== 'pix_credit') {
        return false;
      }
      if (ofxKindFilter === 'chargeback_or_reversal' && entry.entryKind !== 'chargeback_or_reversal') {
        return false;
      }
      if (
        ofxKindFilter === 'others' &&
        entry.entryKind !== 'other_credit' &&
        entry.entryKind !== 'other_debit'
      ) {
        return false;
      }

      if (ofxLinkFilter === 'linked' && !entry.linkedTargetKey) return false;
      if (ofxLinkFilter === 'unlinked' && Boolean(entry.linkedTargetKey)) return false;

      if (!q) return true;
      const hay = normalizeSearchQuery(
        [
          entry.memo,
          entry.bankLabel,
          entry.acctLast4,
          entry.fitid,
          entry.refnum,
          entry.dateStr,
          formatDateBr(entry.dateStr),
          entry.sourceFileName,
          entry.linkedLabel || ''
        ].join(' ')
      );
      if (hay.includes(q)) return true;
      return matchesAmountSearch(q, [entry.amountCents]);
    });
  }, [reconciliation.ofxTimeline, ofxKindFilter, ofxLinkFilter, ofxSearch]);

  const { kpis, nonBankSummary, banksCoverage } = reconciliation;
  const transitAndAwaitingCents = kpis.inTransitNetCents + kpis.awaitingOfxNetCents;
  const overdueAndChargebackCents = kpis.overdueUnpaidNetCents + kpis.shortageAndChargebackCents;
  const hasAlertRisk = overdueAndChargebackCents > 0 || kpis.chargebackAlertsCount > 0;

  const toggleExpandBatch = (batchKey: string) => {
    setExpandedBatchKeys((prev) => ({ ...prev, [batchKey]: !prev[batchKey] }));
  };

  const handleJumpToBatch = (batchKey: string) => {
    setActiveTab('batches');
    setBatchStatusFilter('all');
    setBatchAcquirerFilter('all');
    setExpandedBatchKeys((prev) => ({ ...prev, [batchKey]: true }));
  };

  return (
    <div className="space-y-5">
      {/* a) Header, Filtro de Período & Dropzone de Concatenação OFX */}
      <div className="rounded-3xl border border-slate-200/80 dark:border-[#2a3942] bg-white/90 dark:bg-[#202c33]/90 backdrop-blur-md p-4 sm:p-6 shadow-xs space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4">
          <div className="space-y-1.5 min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={onBack}
                className="px-2.5 py-1.5 min-h-[34px] rounded-xl border border-slate-200 dark:border-[#2a3942] bg-slate-50 dark:bg-[#111b21] hover:border-[#00a884] text-xs font-black text-slate-700 dark:text-[#e9edef] inline-flex items-center gap-1.5 active:scale-95 transition-all"
                title="Voltar para a tela anterior da Conferência de Caixa"
              >
                <ArrowLeft size={14} />
                <span>Voltar</span>
              </button>
              {companyName && (
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border border-[#00a884]/35 bg-[#00a884]/10 text-[11px] font-black text-[#008f6f] dark:text-[#00e5a8]">
                  <Building2 size={12} />
                  <span>{companyName}</span>
                </span>
              )}
              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full border border-indigo-500/30 bg-indigo-500/10 text-[11px] font-bold text-indigo-700 dark:text-indigo-300">
                <Landmark size={12} />
                <span>{inPeriodSnapshots.length} caixa(s) no período</span>
              </span>
            </div>

            <h2 className="text-base sm:text-xl font-black text-slate-900 dark:text-white tracking-tight">
              Conciliação de Recebimentos no Banco (OFX × Vendas PDV)
            </h2>
            <p className="text-xs sm:text-sm text-slate-500 dark:text-[#8696a0] max-w-4xl">
              Valida se cada venda digital aprovada no PDV efetivamente caiu na conta bancária, rastreando lotes D+1, fins de semana, retenções e chargebacks
            </p>
          </div>

          {/* Botão C6-Rel 1-Clique + Dropzone de Concatenação Multi-OFX */}
          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5 shrink-0">
            <div className="inline-flex items-stretch rounded-2xl border border-amber-500/45 bg-amber-500/10 overflow-hidden shadow-xs">
              <button
                type="button"
                disabled={isSyncingC6}
                onClick={() => void handleTriggerC6RelInSettlement()}
                title={
                  c6ReadyForOneClick
                    ? 'Capturar em 1 clique Extrato C6 Bank (OFX 336), PIX e Chargebacks do período selecionado'
                    : 'Configurar credenciais mTLS C6 Bank ou importar arquivo EDI PayGo / Chargebacks'
                }
                className="px-4 py-2.5 min-h-[46px] hover:bg-amber-500/20 disabled:opacity-50 text-amber-900 dark:text-amber-200 text-xs sm:text-sm font-black inline-flex items-center justify-center gap-2 active:scale-95 transition-all"
              >
                {isSyncingC6 ? (
                  <Loader2 size={16} className="animate-spin text-amber-500 shrink-0" />
                ) : (
                  <Landmark
                    size={16}
                    className={c6ReadyForOneClick ? 'text-emerald-500 shrink-0' : 'text-amber-500 shrink-0'}
                  />
                )}
                <span>{isSyncingC6 ? 'Capturando C6...' : 'C6-Rel'}</span>
                {c6ReadyForOneClick && <span className="w-2 h-2 rounded-full bg-emerald-500 shrink-0" />}
              </button>
              <button
                type="button"
                onClick={() => setC6ModalState({ isOpen: true, initialTab: 'credentials' })}
                title="Homologação mTLS C6 Bank e Importação EDI PayGo / Chargebacks"
                aria-label="Configurações C6-Rel"
                className="px-3 py-2.5 min-h-[46px] border-l border-amber-500/35 hover:bg-amber-500/20 text-amber-800 dark:text-amber-200 inline-flex items-center justify-center active:scale-95 transition-all"
              >
                <Settings size={15} />
              </button>
            </div>

            <div
              onDragOver={(e) => {
                e.preventDefault();
                e.stopPropagation();
                if (!isDraggingOfx) setIsDraggingOfx(true);
              }}
            onDragLeave={(e) => {
              e.preventDefault();
              e.stopPropagation();
              setIsDraggingOfx(false);
            }}
            onDrop={(e) => {
              e.preventDefault();
              e.stopPropagation();
              setIsDraggingOfx(false);
              void handleProcessOfxUpload(e.dataTransfer.files);
            }}
            className={`shrink-0 rounded-2xl border-2 border-dashed p-3 transition-all ${
              isDraggingOfx
                ? 'border-[#00a884] bg-[#00a884]/15 scale-[1.01]'
                : 'border-[#00a884]/50 bg-gradient-to-br from-[#00a884]/10 via-emerald-500/5 to-transparent hover:border-[#00a884]'
            }`}
          >
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept=".ofx,.qfx,.csv,.xlsx,.xls"
              onChange={(e) => void handleProcessOfxUpload(e.target.files)}
              className="hidden"
            />
            <button
              type="button"
              disabled={isUploadingOfx}
              onClick={() => fileInputRef.current?.click()}
              className="w-full px-4 py-2.5 min-h-[42px] rounded-xl bg-[#00a884] hover:bg-[#008f6f] disabled:opacity-60 text-white text-xs sm:text-sm font-black inline-flex items-center justify-center gap-2 shadow-sm active:scale-95 transition-all"
              title="Envie múltiplos extratos OFX ou planilhas bancárias de 7, 15, 30 ou 90 dias. Lançamentos repetidos são deduplicados automaticamente por FITID."
            >
              {isUploadingOfx ? (
                <Loader2 size={16} className="animate-spin shrink-0" />
              ) : (
                <Upload size={16} className="shrink-0" />
              )}
              <span>
                {isUploadingOfx
                  ? 'Concatenando Extratos...'
                  : '+ Concatenar Extratos OFX (C6, Itaú/Rede...)'}
              </span>
            </button>
            <p className="mt-1.5 text-[10.5px] text-center font-semibold text-slate-500 dark:text-[#8696a0]">
              Aceita múltiplos <strong className="text-slate-700 dark:text-[#aebac1]">.OFX, .CSV, .XLSX</strong> (sem duplicar períodos sobrepostos)
            </p>
            </div>
          </div>
        </div>

        {/* Barra de Filtro Rápido de Período + De / Até + Recarregar */}
        <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-3 pt-3 border-t border-slate-200/70 dark:border-[#2a3942]">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] font-black uppercase tracking-wider text-slate-400 dark:text-[#8696a0] mr-1 inline-flex items-center gap-1">
              <Calendar size={12} /> Período PDV:
            </span>
            {(
              [
                { key: '7d', label: '7 dias' },
                { key: '15d', label: '15 dias' },
                { key: '30d', label: '30 dias' },
                { key: '60d', label: '60 dias' },
                { key: 'month', label: 'Mês Atual' },
                { key: 'all', label: 'Tudo' }
              ] as const
            ).map((p) => (
              <button
                key={p.key}
                type="button"
                onClick={() => handleSelectPreset(p.key)}
                className={`px-3 py-1.5 min-h-[32px] rounded-xl text-xs font-black transition-all active:scale-95 ${
                  periodPreset === p.key
                    ? 'bg-[#00a884] text-white shadow-xs'
                    : 'border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#111b21] text-slate-600 dark:text-[#aebac1] hover:border-[#00a884]'
                }`}
              >
                {p.label}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <label className="inline-flex items-center gap-1.5 text-xs font-bold text-slate-600 dark:text-[#aebac1]">
              <span>De</span>
              <input
                type="date"
                value={startDateIso}
                onChange={(e) => {
                  setStartDateIso(e.target.value);
                  setPeriodPreset('custom');
                }}
                className="px-2.5 py-1.5 min-h-[34px] rounded-xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#111b21] text-xs font-bold text-slate-800 dark:text-[#e9edef] focus:outline-none focus:border-[#00a884]"
              />
            </label>
            <label className="inline-flex items-center gap-1.5 text-xs font-bold text-slate-600 dark:text-[#aebac1]">
              <span>Até</span>
              <input
                type="date"
                value={endDateIso}
                onChange={(e) => {
                  setEndDateIso(e.target.value);
                  setPeriodPreset('custom');
                }}
                className="px-2.5 py-1.5 min-h-[34px] rounded-xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#111b21] text-xs font-bold text-slate-800 dark:text-[#e9edef] focus:outline-none focus:border-[#00a884]"
              />
            </label>
            <button
              type="button"
              disabled={isLoadingWorkspace}
              onClick={() => setReloadNonce((n) => n + 1)}
              className="px-3 py-1.5 min-h-[34px] rounded-xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#111b21] hover:border-[#00a884] disabled:opacity-50 text-xs font-black text-slate-700 dark:text-[#e9edef] inline-flex items-center gap-1.5 active:scale-95 transition-all"
              title="Recarregar caixas salvos e extratos OFX da nuvem"
            >
              <RefreshCw size={13} className={isLoadingWorkspace ? 'animate-spin text-[#00a884]' : ''} />
              <span>{isLoadingWorkspace ? 'Sincronizando...' : 'Recarregar'}</span>
            </button>
          </div>
        </div>

        {/* Avisos de Erro de Upload OFX (se houver) */}
        {uploadErrors.length > 0 && (
          <div className="rounded-2xl border border-rose-500/40 bg-rose-500/10 p-3 flex items-start justify-between gap-3">
            <div className="space-y-1 text-xs text-rose-800 dark:text-rose-200">
              <p className="font-black flex items-center gap-1.5">
                <AlertTriangle size={14} className="shrink-0" />
                <span>Atenção ao importar arquivo(s):</span>
              </p>
              <ul className="list-disc pl-5 space-y-0.5 font-medium">
                {uploadErrors.map((err, idx) => (
                  <li key={`${idx}_${err.slice(0, 20)}`}>{err}</li>
                ))}
              </ul>
            </div>
            <button
              type="button"
              onClick={() => setUploadErrors([])}
              className="p-1 rounded-lg hover:bg-rose-500/20 text-rose-700 dark:text-rose-200"
              aria-label="Fechar aviso"
            >
              <X size={14} />
            </button>
          </div>
        )}

        {/* Pílulas de Cobertura Bancária (banksCoverage) & Extratos OFX Extras Enviados */}
        {(banksCoverage.length > 0 || extraOfxFiles.length > 0) && (
          <div className="space-y-2 pt-1">
            {banksCoverage.length > 0 && (
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[11px] font-black uppercase tracking-wider text-slate-400 dark:text-[#8696a0]">
                  Bancos Conectados (OFX):
                </span>
                {banksCoverage.map((bank) => {
                  const txCount = bank.creditsCount + bank.debitsCount;
                  return (
                    <div
                      key={`${bank.bankKey}_${bank.acctLast4}`}
                      className="inline-flex items-center gap-2 px-2.5 py-1 rounded-xl border border-slate-200 dark:border-[#2a3942] bg-slate-50/90 dark:bg-[#111b21]/90 text-[11px]"
                    >
                      <BankOfxLogoBadge bankLabel={bank.bankLabel} compact />
                      {bank.acctLast4 && (
                        <span className="font-mono font-bold text-slate-600 dark:text-[#aebac1]">
                          ••••{bank.acctLast4}
                        </span>
                      )}
                      <span className="font-bold text-slate-700 dark:text-[#e9edef]">
                        {bank.minDate ? formatDateBr(bank.minDate) : '—'} a{' '}
                        {bank.maxDate ? formatDateBr(bank.maxDate) : '—'}
                      </span>
                      <span className="px-1.5 py-0.5 rounded-md bg-[#00a884]/15 text-[#008f6f] dark:text-[#00e5a8] font-black tabular-nums">
                        {txCount} lanç.
                      </span>
                    </div>
                  );
                })}
              </div>
            )}

            {extraOfxFiles.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] font-black uppercase tracking-wider text-slate-400 dark:text-[#8696a0]">
                  Extratos Extras ({extraOfxFiles.length}):
                </span>
                {extraOfxFiles.map((ef) => (
                  <span
                    key={ef.id}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl border border-cyan-500/35 bg-cyan-500/10 text-[11px] font-bold text-cyan-800 dark:text-cyan-200"
                    title={`Enviado em ${ef.uploadedAt ? formatDateBr(ef.uploadedAt.slice(0, 10)) : 'sessão atual'} • ${ef.rows.length} lançamentos`}
                  >
                    <FileSpreadsheet size={12} className="shrink-0 text-cyan-600 dark:text-cyan-400" />
                    <span className="max-w-[180px] truncate">{ef.fileName}</span>
                    {ef.periodStart && (
                      <span className="text-[10px] opacity-80 tabular-nums">
                        ({formatDateShortDdMm(ef.periodStart)}..{formatDateShortDdMm(ef.periodEnd || ef.periodStart)})
                      </span>
                    )}
                    <button
                      type="button"
                      disabled={removingOfxId === ef.id}
                      onClick={() => void handleRemoveExtraFile(ef)}
                      className="ml-0.5 p-0.5 rounded-md hover:bg-rose-500/20 hover:text-rose-600 dark:hover:text-rose-300 transition-colors disabled:opacity-40"
                      title={`Remover extrato complementar "${ef.fileName}"`}
                      aria-label={`Remover ${ef.fileName}`}
                    >
                      {removingOfxId === ef.id ? (
                        <Loader2 size={11} className="animate-spin" />
                      ) : (
                        <X size={12} />
                      )}
                    </button>
                  </span>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* b) 4 Cards Executivos de KPIs */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3.5">
        {/* KPI 1: Vendas Digitais Salvas (PDV) */}
        <button
          type="button"
          onClick={() => {
            setActiveTab('sales');
            setSalesStatusFilter('all');
          }}
          className="text-left rounded-3xl border border-slate-200/80 dark:border-[#2a3942] bg-white/90 dark:bg-[#202c33]/90 backdrop-blur-md p-4 sm:p-5 shadow-xs hover:border-[#00a884]/60 transition-all space-y-2"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-black uppercase tracking-wider text-slate-500 dark:text-[#8696a0]">
              Vendas Digitais Salvas (PDV)
            </span>
            <span className="px-2 py-0.5 rounded-full bg-slate-100 dark:bg-[#111b21] text-[11px] font-black text-slate-700 dark:text-[#aebac1] tabular-nums">
              {kpis.totalSalesCount} vendas
            </span>
          </div>
          <div className="text-xl sm:text-2xl font-black text-slate-900 dark:text-white tabular-nums">
            {formatCents(kpis.expectedNetCents)}
          </div>
          <p className="text-[11px] font-semibold text-slate-500 dark:text-[#8696a0] leading-snug">
            Bruto <strong className="text-slate-700 dark:text-[#e9edef]">{formatCents(kpis.digitalGrossCents)}</strong>{' '}
            • Taxas MDR{' '}
            <strong className="text-amber-700 dark:text-amber-300">
              -{formatCents(kpis.digitalMdrFeeCents)}
            </strong>
          </p>
          {(nonBankSummary.cashSalesCount > 0 || nonBankSummary.pendingSalesCount > 0) && (
            <p className="text-[10.5px] text-slate-400 dark:text-[#8696a0] pt-0.5 border-t border-slate-100 dark:border-[#2a3942]/70">
              Fora OFX: Dinheiro {formatCents(nonBankSummary.cashSalesCents)} ({nonBankSummary.cashSalesCount})
              {nonBankSummary.pendingSalesCount > 0
                ? ` • Pendentes ${formatCents(nonBankSummary.pendingSalesCents)}`
                : ''}
            </p>
          )}
        </button>

        {/* KPI 2: Efetivamente Recebido (OFX) */}
        <button
          type="button"
          onClick={() => {
            setActiveTab('batches');
            setBatchStatusFilter('settled');
          }}
          className="text-left rounded-3xl border border-emerald-500/35 bg-gradient-to-br from-emerald-500/10 via-white/90 to-teal-500/5 dark:from-emerald-500/15 dark:via-[#202c33]/90 dark:to-[#111b21] p-4 sm:p-5 shadow-xs hover:border-emerald-500/70 transition-all space-y-2.5"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-black uppercase tracking-wider text-emerald-800 dark:text-emerald-300">
              Efetivamente Recebido (OFX)
            </span>
            <span className="px-2 py-0.5 rounded-full bg-emerald-500/20 text-[11px] font-black text-emerald-800 dark:text-emerald-200 tabular-nums">
              {kpis.settledPct.toFixed(1).replace(/\.0$/, '')}% Liquidado
            </span>
          </div>
          <div className="text-xl sm:text-2xl font-black text-emerald-700 dark:text-emerald-400 tabular-nums">
            {formatCents(kpis.confirmedBankCents)}
          </div>
          <div className="space-y-1">
            <div className="w-full h-2 rounded-full bg-slate-200/80 dark:bg-[#111b21] overflow-hidden">
              <div
                className="h-full rounded-full bg-gradient-to-r from-[#00a884] to-emerald-400 transition-all duration-500"
                style={{ width: `${Math.min(100, Math.max(0, kpis.settledPct))}%` }}
              />
            </div>
            <p className="text-[11px] font-semibold text-slate-600 dark:text-[#aebac1]">
              Comprovado linha a linha no extrato bancário
            </p>
          </div>
        </button>

        {/* KPI 3: Em Trânsito / Falta OFX */}
        <button
          type="button"
          onClick={() => {
            setActiveTab('batches');
            setBatchStatusFilter(kpis.awaitingOfxCount > 0 ? 'awaiting_ofx' : 'in_transit');
          }}
          className={`text-left rounded-3xl border p-4 sm:p-5 shadow-xs transition-all space-y-2 ${
            kpis.awaitingOfxNetCents > 0
              ? 'border-amber-500/40 bg-gradient-to-br from-amber-500/10 via-white/90 to-orange-500/5 dark:from-amber-500/12 dark:via-[#202c33]/90 dark:to-[#111b21] hover:border-amber-500/70'
              : 'border-slate-200/80 dark:border-[#2a3942] bg-white/90 dark:bg-[#202c33]/90 hover:border-sky-500/60'
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-black uppercase tracking-wider text-slate-600 dark:text-[#aebac1]">
              Em Trânsito / Falta OFX
            </span>
            <Clock
              size={15}
              className={
                kpis.awaitingOfxNetCents > 0
                  ? 'text-amber-500 shrink-0'
                  : 'text-sky-500 shrink-0'
              }
            />
          </div>
          <div
            className={`text-xl sm:text-2xl font-black tabular-nums ${
              kpis.awaitingOfxNetCents > 0
                ? 'text-amber-700 dark:text-amber-300'
                : transitAndAwaitingCents > 0
                  ? 'text-sky-700 dark:text-sky-300'
                  : 'text-slate-800 dark:text-white'
            }`}
          >
            {formatCents(transitAndAwaitingCents)}
          </div>
          <div className="text-[11px] font-semibold text-slate-600 dark:text-[#8696a0] space-y-0.5">
            <p>
              <strong className="text-sky-700 dark:text-sky-300">{kpis.inTransitCount}</strong> dentro do prazo D+1 ({formatCents(kpis.inTransitNetCents)})
            </p>
            <p>
              <strong className="text-amber-700 dark:text-amber-300">{kpis.awaitingOfxCount}</strong> aguardando extrato OFX ({formatCents(kpis.awaitingOfxNetCents)})
            </p>
          </div>
        </button>

        {/* KPI 4: Atrasos, Diferenças & Chargebacks */}
        <button
          type="button"
          onClick={() => {
            if (kpis.chargebackAlertsCount > 0) {
              setActiveTab('chargebacks');
            } else if (kpis.overdueUnpaidCount > 0) {
              setActiveTab('batches');
              setBatchStatusFilter('divergent');
            } else {
              setActiveTab('chargebacks');
            }
          }}
          className={`text-left rounded-3xl border p-4 sm:p-5 shadow-xs transition-all space-y-2 ${
            hasAlertRisk
              ? 'border-rose-500/50 bg-gradient-to-br from-rose-500/14 via-white/90 to-orange-500/5 dark:from-rose-500/18 dark:via-[#202c33]/90 dark:to-[#111b21] hover:border-rose-500'
              : 'border-emerald-500/40 bg-gradient-to-br from-emerald-500/12 via-white/90 to-teal-500/5 dark:from-emerald-500/15 dark:via-[#202c33]/90 dark:to-[#111b21] hover:border-emerald-500'
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <span
              className={`text-xs font-black uppercase tracking-wider ${
                hasAlertRisk
                  ? 'text-rose-700 dark:text-rose-300'
                  : 'text-emerald-800 dark:text-emerald-300'
              }`}
            >
              Atrasos, Diferenças & Chargebacks
            </span>
            {hasAlertRisk ? (
              <span className="px-2 py-0.5 rounded-full bg-rose-600 text-white text-[10.5px] font-black tabular-nums">
                {kpis.chargebackAlertsCount} alerta(s)
              </span>
            ) : (
              <ShieldCheck size={16} className="text-emerald-500 shrink-0" />
            )}
          </div>

          {hasAlertRisk ? (
            <>
              <div className="text-xl sm:text-2xl font-black text-rose-600 dark:text-rose-400 tabular-nums">
                {formatCents(overdueAndChargebackCents)}
              </div>
              <p className="text-[11px] font-semibold text-rose-800/90 dark:text-rose-200/90 leading-snug">
                Em atraso: <strong>{formatCents(kpis.overdueUnpaidNetCents)}</strong> ({kpis.overdueUnpaidCount}) •
                Faltas/Estornos: <strong>{formatCents(kpis.shortageAndChargebackCents)}</strong>
              </p>
            </>
          ) : (
            <>
              <div className="text-lg sm:text-xl font-black text-emerald-700 dark:text-emerald-400 tabular-nums">
                R$ 0,00 • Zero estornos
              </div>
              <p className="text-[11px] font-semibold text-emerald-800/80 dark:text-emerald-200/80">
                Nenhuma diferença de lote, atraso vencido ou devolução OFX no período
              </p>
            </>
          )}
        </button>
      </div>

      {/* c) 4 Sub-Abas Organizadas de Análise */}
      <div className="rounded-3xl border border-slate-200/80 dark:border-[#2a3942] bg-white/90 dark:bg-[#202c33]/90 backdrop-blur-md shadow-xs overflow-hidden">
        {/* Barra de Navegação das 4 Abas */}
        <div className="flex flex-wrap items-center gap-1.5 p-3 sm:p-4 border-b border-slate-200/80 dark:border-[#2a3942] bg-slate-50/70 dark:bg-[#111b21]/60">
          <button
            type="button"
            onClick={() => setActiveTab('batches')}
            className={`px-3.5 py-2 min-h-[38px] rounded-2xl text-xs font-black inline-flex items-center gap-2 transition-all active:scale-95 ${
              activeTab === 'batches'
                ? 'bg-[#00a884] text-white shadow-sm'
                : 'bg-white dark:bg-[#202c33] border border-slate-200 dark:border-[#2a3942] text-slate-700 dark:text-[#aebac1] hover:border-[#00a884]'
            }`}
          >
            <Layers size={14} />
            <span>Lotes Diários & Cartões (D+1)</span>
            <span
              className={`px-1.5 py-0.5 rounded-full text-[10px] font-black tabular-nums ${
                activeTab === 'batches'
                  ? 'bg-white/20 text-white'
                  : 'bg-slate-100 dark:bg-[#111b21] text-slate-600 dark:text-[#aebac1]'
              }`}
            >
              {reconciliation.dailyBatches.length}
            </span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('sales')}
            className={`px-3.5 py-2 min-h-[38px] rounded-2xl text-xs font-black inline-flex items-center gap-2 transition-all active:scale-95 ${
              activeTab === 'sales'
                ? 'bg-[#00a884] text-white shadow-sm'
                : 'bg-white dark:bg-[#202c33] border border-slate-200 dark:border-[#2a3942] text-slate-700 dark:text-[#aebac1] hover:border-[#00a884]'
            }`}
          >
            <CreditCard size={14} />
            <span>Venda a Venda do PDV</span>
            <span
              className={`px-1.5 py-0.5 rounded-full text-[10px] font-black tabular-nums ${
                activeTab === 'sales'
                  ? 'bg-white/20 text-white'
                  : 'bg-slate-100 dark:bg-[#111b21] text-slate-600 dark:text-[#aebac1]'
              }`}
            >
              {reconciliation.saleItems.length}
            </span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('chargebacks')}
            className={`px-3.5 py-2 min-h-[38px] rounded-2xl text-xs font-black inline-flex items-center gap-2 transition-all active:scale-95 ${
              activeTab === 'chargebacks'
                ? 'bg-rose-600 text-white shadow-sm'
                : unresolvedAlertsCount > 0
                  ? 'bg-rose-500/12 border border-rose-500/45 text-rose-700 dark:text-rose-300 hover:bg-rose-500/20'
                  : 'bg-white dark:bg-[#202c33] border border-slate-200 dark:border-[#2a3942] text-slate-700 dark:text-[#aebac1] hover:border-[#00a884]'
            }`}
          >
            <ShieldAlert size={14} />
            <span>Radar de Chargebacks & Estornos</span>
            <span
              className={`px-1.5 py-0.5 rounded-full text-[10px] font-black tabular-nums ${
                activeTab === 'chargebacks'
                  ? 'bg-white/20 text-white'
                  : unresolvedAlertsCount > 0
                    ? 'bg-rose-600 text-white'
                    : 'bg-emerald-500/20 text-emerald-700 dark:text-emerald-300'
              }`}
            >
              {unresolvedAlertsCount}
            </span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('ofx')}
            className={`px-3.5 py-2 min-h-[38px] rounded-2xl text-xs font-black inline-flex items-center gap-2 transition-all active:scale-95 ${
              activeTab === 'ofx'
                ? 'bg-[#00a884] text-white shadow-sm'
                : 'bg-white dark:bg-[#202c33] border border-slate-200 dark:border-[#2a3942] text-slate-700 dark:text-[#aebac1] hover:border-[#00a884]'
            }`}
          >
            <Landmark size={14} />
            <span>Extrato OFX Concatenado</span>
            <span
              className={`px-1.5 py-0.5 rounded-full text-[10px] font-black tabular-nums ${
                activeTab === 'ofx'
                  ? 'bg-white/20 text-white'
                  : 'bg-slate-100 dark:bg-[#111b21] text-slate-600 dark:text-[#aebac1]'
              }`}
            >
              {reconciliation.ofxTimeline.length}
            </span>
          </button>
        </div>

        {/* Conteúdo da Sub-Aba Selecionada */}
        <div className="p-4 sm:p-6">
          {isLoadingWorkspace && hydratedSnapshots.length === 0 ? (
            <div className="py-16 text-center space-y-3">
              <Loader2 size={28} className="animate-spin text-[#00a884] mx-auto" />
              <p className="text-sm font-bold text-slate-700 dark:text-[#e9edef]">
                Hidratando vendas salvas do PDV, relatórios de maquininhas e pool OFX...
              </p>
            </div>
          ) : (
            <>
              {/* =========================================================
                  TAB 1: LOTES DIÁRIOS & CARTÕES (D+1)
                 ========================================================= */}
              {activeTab === 'batches' && (
                <div className="space-y-4">
                  <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                    {/* Filtro de Status do Lote */}
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-[11px] font-black uppercase text-slate-400 dark:text-[#8696a0] mr-1 inline-flex items-center gap-1">
                        <Filter size={12} /> Status:
                      </span>
                      {(
                        [
                          { key: 'all', label: 'Todos' },
                          { key: 'divergent', label: 'Com Divergência / Não Pagos' },
                          { key: 'awaiting_ofx', label: 'Falta OFX' },
                          { key: 'in_transit', label: 'Em Trânsito' },
                          { key: 'settled', label: 'Pagos OK' }
                        ] as const
                      ).map((st) => (
                        <button
                          key={st.key}
                          type="button"
                          onClick={() => setBatchStatusFilter(st.key)}
                          className={`px-2.5 py-1.5 min-h-[32px] rounded-xl text-xs font-bold transition-all active:scale-95 ${
                            batchStatusFilter === st.key
                              ? 'bg-slate-900 dark:bg-[#00a884] text-white'
                              : 'border border-slate-200 dark:border-[#2a3942] bg-slate-50 dark:bg-[#111b21] text-slate-600 dark:text-[#aebac1] hover:border-[#00a884]'
                          }`}
                        >
                          {st.label}
                        </button>
                      ))}
                    </div>

                    {/* Filtro por Adquirente */}
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-[11px] font-black uppercase text-slate-400 dark:text-[#8696a0] mr-1">
                        Adquirente:
                      </span>
                      <button
                        type="button"
                        onClick={() => setBatchAcquirerFilter('all')}
                        className={`px-2.5 py-1.5 min-h-[32px] rounded-xl text-xs font-bold transition-all ${
                          batchAcquirerFilter === 'all'
                            ? 'bg-[#00a884] text-white'
                            : 'border border-slate-200 dark:border-[#2a3942] bg-slate-50 dark:bg-[#111b21] text-slate-600 dark:text-[#aebac1] hover:border-[#00a884]'
                        }`}
                      >
                        Todos
                      </button>
                      {availableBatchAcquirers.map((acq) => (
                        <button
                          key={acq.key}
                          type="button"
                          onClick={() => setBatchAcquirerFilter(acq.key)}
                          className={`px-2.5 py-1.5 min-h-[32px] rounded-xl text-xs font-bold transition-all ${
                            batchAcquirerFilter === acq.key
                              ? 'bg-[#00a884] text-white'
                              : 'border border-slate-200 dark:border-[#2a3942] bg-slate-50 dark:bg-[#111b21] text-slate-600 dark:text-[#aebac1] hover:border-[#00a884]'
                          }`}
                        >
                          {acq.label} ({acq.count})
                        </button>
                      ))}
                    </div>
                  </div>

                  {filteredBatches.length === 0 ? (
                    <div className="rounded-2xl border border-dashed border-slate-300 dark:border-[#2a3942] p-8 text-center space-y-2">
                      <Layers size={28} className="mx-auto text-slate-400" />
                      <p className="text-sm font-black text-slate-700 dark:text-[#e9edef]">
                        Nenhum lote D+1 encontrado para este filtro
                      </p>
                      <p className="text-xs text-slate-500 dark:text-[#8696a0]">
                        {reconciliation.saleItems.length > 0
                          ? 'As vendas digitais deste período são PIX Conta (D+0, visíveis em "Venda a Venda do PDV") ou pertencem a outro status.'
                          : 'Salve conferências diárias com vendas PDV / maquininhas ou amplie o filtro de datas acima.'}
                      </p>
                    </div>
                  ) : (
                    <div className="space-y-3">
                      {filteredBatches.map((batch: BankSettlementDailyBatch) => {
                        const isExpanded = Boolean(expandedBatchKeys[batch.batchKey]);
                        const hasManualSettled = batch.manualResolution?.status === 'settled_manual';
                        const vis = getSettlementStatusVisual(batch.status, hasManualSettled);
                        const batchSales = batch.saleIds
                          .map((id) => saleById.get(id))
                          .filter((s): s is BankSettlementSaleItem => Boolean(s));
                        const noteValue =
                          noteDrafts[batch.batchKey] ?? batch.manualResolution?.note ?? '';

                        return (
                          <div
                            key={batch.batchKey}
                            className={`rounded-2xl border transition-all overflow-hidden ${vis.cardBorder} bg-white dark:bg-[#111b21]/85`}
                          >
                            {/* Cabeçalho Clicável do Lote */}
                            <button
                              type="button"
                              onClick={() => toggleExpandBatch(batch.batchKey)}
                              className="w-full text-left p-4 hover:bg-slate-50/80 dark:hover:bg-[#202c33]/60 transition-colors"
                            >
                              <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-3">
                                <div className="space-y-1.5 min-w-0">
                                  <div className="flex flex-wrap items-center gap-2">
                                    {renderChannelBadge(batch.acquirer, batch.acquirerLabel)}
                                    <span className="text-xs sm:text-sm font-black text-slate-900 dark:text-white inline-flex items-center gap-1.5 flex-wrap">
                                      <span>
                                        Venda(s): {batch.saleDates.map((d) => formatDateBr(d)).join(' + ')}
                                      </span>
                                      <ArrowRight size={14} className="text-[#00a884] shrink-0" />
                                      <span className="text-[#008f6f] dark:text-[#00e5a8]">
                                        Liquidação Esperada: {formatDateWithWeekdayBr(batch.expectedSettlementDate)}
                                      </span>
                                    </span>

                                    {batch.isWeekendConsolidated && (
                                      <span className="px-2 py-0.5 rounded-full border border-indigo-500/40 bg-indigo-500/12 text-indigo-700 dark:text-indigo-300 text-[10.5px] font-black inline-flex items-center gap-1">
                                        <Sparkles size={11} />
                                        Fim de Semana Consolidado
                                      </span>
                                    )}
                                  </div>

                                  <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-500 dark:text-[#8696a0]">
                                    <span className="font-bold text-slate-700 dark:text-[#aebac1]">
                                      {batch.salesCount} venda(s) no lote
                                    </span>
                                    {batch.suspectSaleIds.length > 0 && (
                                      <span className="px-2 py-0.5 rounded-md border border-orange-500/45 bg-orange-500/15 text-orange-800 dark:text-orange-200 font-black">
                                        ⚠ {batch.suspectSaleIds.length} venda(s) compatível(is) c/ a diferença
                                      </span>
                                    )}
                                    {batch.manualResolution?.note && (
                                      <span className="italic text-teal-700 dark:text-teal-300">
                                        Obs.: &ldquo;{batch.manualResolution.note}&rdquo;
                                      </span>
                                    )}
                                  </div>
                                </div>

                                <div className="flex flex-wrap items-center gap-3 sm:gap-4 justify-between xl:justify-end">
                                  <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5 sm:gap-3 text-right">
                                    <div>
                                      <div className="text-[10px] font-bold uppercase text-slate-400">Bruto</div>
                                      <div className="text-xs font-bold text-slate-700 dark:text-[#aebac1] tabular-nums">
                                        {formatCents(batch.grossCents)}
                                      </div>
                                    </div>
                                    <div>
                                      <div className="text-[10px] font-bold uppercase text-slate-400">Taxa MDR</div>
                                      <div className="text-xs font-bold text-amber-700 dark:text-amber-300 tabular-nums">
                                        -{formatCents(batch.mdrFeeCents)}
                                      </div>
                                    </div>
                                    <div>
                                      <div className="text-[10px] font-bold uppercase text-slate-400">Líquido Esp.</div>
                                      <div className="text-xs font-black text-slate-900 dark:text-white tabular-nums">
                                        {formatCents(batch.expectedNetCents)}
                                      </div>
                                    </div>
                                    <div>
                                      <div className="text-[10px] font-bold uppercase text-slate-400">Depositado OFX</div>
                                      <div className="text-xs font-black text-emerald-700 dark:text-emerald-400 tabular-nums">
                                        {formatCents(batch.observedBankCents)}
                                      </div>
                                    </div>
                                    <div className="col-span-2 sm:col-span-1">
                                      <div className="text-[10px] font-bold uppercase text-slate-400">Diferença</div>
                                      <div
                                        className={`text-xs font-black tabular-nums ${
                                          Math.abs(batch.diffCents) <= 15
                                            ? 'text-emerald-600 dark:text-emerald-400'
                                            : batch.diffCents < 0
                                              ? 'text-rose-600 dark:text-rose-400'
                                              : 'text-indigo-600 dark:text-indigo-400'
                                        }`}
                                      >
                                        {batch.diffCents > 0 ? '+' : ''}
                                        {formatCents(batch.diffCents)}
                                      </div>
                                    </div>
                                  </div>

                                  <div className="flex items-center gap-2">
                                    <span
                                      className={`px-2.5 py-1 rounded-full border text-[11px] font-black inline-flex items-center gap-1.5 whitespace-nowrap ${vis.pill}`}
                                    >
                                      <span className={`w-1.5 h-1.5 rounded-full ${vis.dot}`} />
                                      {batch.statusLabel}
                                    </span>
                                    {isExpanded ? (
                                      <ChevronUp size={16} className="text-slate-400 shrink-0" />
                                    ) : (
                                      <ChevronDown size={16} className="text-slate-400 shrink-0" />
                                    )}
                                  </div>
                                </div>
                              </div>
                            </button>

                            {/* Painel Expandido do Lote: Comprovantes OFX + Ações Manuais + Vendas Individuais */}
                            {isExpanded && (
                              <div className="border-t border-slate-200/80 dark:border-[#2a3942] bg-slate-50/70 dark:bg-[#182229] p-4 space-y-4">
                                {/* Bloco 1: Linhas do Extrato OFX Pareadas com este Lote */}
                                <div className="rounded-2xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#111b21] p-3.5 space-y-2.5">
                                  <div className="flex flex-wrap items-center justify-between gap-2">
                                    <h4 className="text-xs font-black uppercase tracking-wider text-slate-700 dark:text-[#e9edef] flex items-center gap-1.5">
                                      <Landmark size={13} className="text-[#00a884]" />
                                      <span>Depósitos Localizados no Extrato OFX ({batch.matchedOfxItems.length})</span>
                                    </h4>
                                    {batch.status === 'awaiting_ofx' && (
                                      <button
                                        type="button"
                                        onClick={() => fileInputRef.current?.click()}
                                        className="px-2.5 py-1 rounded-lg bg-amber-500/15 border border-amber-500/40 text-amber-800 dark:text-amber-200 text-[11px] font-black hover:bg-amber-500/25 transition-colors"
                                      >
                                        + Enviar Extrato OFX de {formatDateBr(batch.expectedSettlementDate)}
                                      </button>
                                    )}
                                  </div>

                                  {batch.matchedOfxItems.length === 0 ? (
                                    <p className="text-xs text-slate-500 dark:text-[#8696a0]">
                                      Nenhum crédito de liquidação da adquirente{' '}
                                      <strong>{batch.acquirerLabel}</strong> foi localizado no OFX para{' '}
                                      <strong>{formatDateBr(batch.expectedSettlementDate)}</strong>.
                                    </p>
                                  ) : (
                                    <div className="space-y-1.5">
                                      {batch.matchedOfxItems.map((ofx) => (
                                        <div
                                          key={ofx.txKey}
                                          className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-xl border border-emerald-500/25 bg-emerald-500/[0.06] text-xs"
                                        >
                                          <div className="flex flex-wrap items-center gap-2 min-w-0">
                                            <BankOfxLogoBadge bankLabel={ofx.bankLabel} compact />
                                            <span className="font-bold text-slate-800 dark:text-[#e9edef] tabular-nums">
                                              {formatDateBr(ofx.dateStr)}
                                              {ofx.timeStr ? ` ${ofx.timeStr.slice(0, 5)}` : ''}
                                            </span>
                                            <span className="font-semibold text-slate-700 dark:text-[#aebac1] truncate max-w-md">
                                              {ofx.memo || 'Liquidação Adquirente'}
                                            </span>
                                            {ofx.fitid && (
                                              <span className="text-[10px] font-mono text-slate-400">
                                                FITID: {ofx.fitid}
                                              </span>
                                            )}
                                          </div>
                                          <div className="flex items-center gap-2">
                                            <span className="text-[10.5px] text-slate-400 truncate max-w-[160px]">
                                              {ofx.sourceFileName}
                                            </span>
                                            <span className="font-black text-emerald-700 dark:text-emerald-400 tabular-nums">
                                              {formatCents(ofx.amountCents)}
                                            </span>
                                          </div>
                                        </div>
                                      ))}
                                    </div>
                                  )}

                                  {/* Ações Manuais do Lote + Observação Opcional */}
                                  <div className="pt-2 border-t border-slate-100 dark:border-[#2a3942] flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                                    <input
                                      type="text"
                                      value={noteValue}
                                      onChange={(e) =>
                                        setNoteDrafts((prev) => ({
                                          ...prev,
                                          [batch.batchKey]: e.target.value
                                        }))
                                      }
                                      placeholder="Observação opcional p/ este lote (ex.: pago via antecipação / contestação em análise)..."
                                      className="flex-1 px-3 py-1.5 min-h-[34px] rounded-xl border border-slate-200 dark:border-[#2a3942] bg-slate-50 dark:bg-[#202c33] text-xs text-slate-800 dark:text-[#e9edef] focus:outline-none focus:border-[#00a884]"
                                    />
                                    <div className="flex flex-wrap items-center gap-1.5">
                                      <button
                                        type="button"
                                        disabled={savingTargetKey === batch.batchKey}
                                        onClick={() =>
                                          void handleApplyManualResolution({
                                            targetKey: batch.batchKey,
                                            targetKind: 'batch',
                                            status: 'settled_manual',
                                            settledDate: batch.expectedSettlementDate,
                                            settledAmountCents: batch.expectedNetCents
                                          })
                                        }
                                        className="px-3 py-1.5 min-h-[34px] rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-black inline-flex items-center gap-1.5 active:scale-95 transition-all"
                                      >
                                        <Check size={13} />
                                        <span>✓ Confirmar Pago Manual</span>
                                      </button>
                                      <button
                                        type="button"
                                        disabled={savingTargetKey === batch.batchKey}
                                        onClick={() =>
                                          void handleApplyManualResolution({
                                            targetKey: batch.batchKey,
                                            targetKind: 'batch',
                                            status: 'chargeback'
                                          })
                                        }
                                        className="px-3 py-1.5 min-h-[34px] rounded-xl border border-rose-500/45 bg-rose-500/12 hover:bg-rose-500/20 disabled:opacity-50 text-rose-700 dark:text-rose-300 text-xs font-black inline-flex items-center gap-1.5 active:scale-95 transition-all"
                                      >
                                        <ShieldAlert size={13} />
                                        <span>🚨 Marcar Chargeback</span>
                                      </button>
                                      {batch.manualResolution && (
                                        <button
                                          type="button"
                                          disabled={savingTargetKey === batch.batchKey}
                                          onClick={() =>
                                            void handleApplyManualResolution({
                                              targetKey: batch.batchKey,
                                              targetKind: 'batch',
                                              status: null
                                            })
                                          }
                                          className="px-2.5 py-1.5 min-h-[34px] rounded-xl border border-slate-300 dark:border-[#3b4a54] bg-white dark:bg-[#202c33] text-xs font-bold text-slate-600 dark:text-[#aebac1] inline-flex items-center gap-1 hover:border-slate-400 transition-all"
                                        >
                                          <RotateCcw size={12} />
                                          <span>Limpar Marcação</span>
                                        </button>
                                      )}
                                    </div>
                                  </div>
                                </div>

                                {/* Bloco 2: Vendas Individuais do PDV dentro deste Lote */}
                                <div className="space-y-2">
                                  <h4 className="text-xs font-black uppercase tracking-wider text-slate-600 dark:text-[#aebac1]">
                                    Vendas Individuais do PDV neste Lote ({batchSales.length})
                                  </h4>
                                  <div className="overflow-x-auto rounded-2xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#111b21]">
                                    <table className="w-full text-left border-collapse text-xs">
                                      <thead>
                                        <tr className="border-b border-slate-200 dark:border-[#2a3942] bg-slate-50 dark:bg-[#202c33]/80 text-[10.5px] font-black uppercase text-slate-500 dark:text-[#8696a0]">
                                          <th className="py-2.5 px-3">Data / Hora</th>
                                          <th className="py-2.5 px-3">Pedido / Módulo</th>
                                          <th className="py-2.5 px-3">Bandeira / NSU</th>
                                          <th className="py-2.5 px-3 text-right">Bruto</th>
                                          <th className="py-2.5 px-3 text-right">Líquido Esp.</th>
                                          <th className="py-2.5 px-3">Status</th>
                                          <th className="py-2.5 px-3 text-right">Ações na Venda</th>
                                        </tr>
                                      </thead>
                                      <tbody className="divide-y divide-slate-100 dark:divide-[#2a3942]/60">
                                        {batchSales.map((sale) => {
                                          const saleVis = getSettlementStatusVisual(
                                            sale.settlementStatus,
                                            sale.manualResolution?.status === 'settled_manual'
                                          );
                                          return (
                                            <tr
                                              key={sale.saleId}
                                              className={
                                                sale.isSuspectShortageMatch
                                                  ? 'bg-amber-500/12 dark:bg-amber-500/15'
                                                  : 'hover:bg-slate-50/70 dark:hover:bg-[#202c33]/40'
                                              }
                                            >
                                              <td className="py-2.5 px-3 whitespace-nowrap font-bold tabular-nums">
                                                {formatDateBr(sale.referenceDate)}
                                                {sale.timeStr ? ` • ${sale.timeStr.slice(0, 5)}` : ''}
                                              </td>
                                              <td className="py-2.5 px-3">
                                                <div className="font-bold text-slate-800 dark:text-[#e9edef]">
                                                  {sale.orderNumber ? `Pedido #${sale.orderNumber}` : sale.description}
                                                </div>
                                                <div className="text-[10.5px] text-slate-500 dark:text-[#8696a0]">
                                                  {sale.module}
                                                  {sale.operatorName ? ` • Op.: ${sale.operatorName}` : ''}
                                                </div>
                                                {sale.isSuspectShortageMatch && (
                                                  <span className="mt-1 inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-orange-500/50 bg-orange-500/20 text-orange-900 dark:text-orange-200 text-[10.5px] font-black">
                                                    ⚠ Valor compatível com a diferença do lote
                                                  </span>
                                                )}
                                              </td>
                                              <td className="py-2.5 px-3 whitespace-nowrap">
                                                <div className="font-bold text-slate-700 dark:text-[#aebac1]">
                                                  {sale.bandeira || sale.administradora || sale.channelLabel}
                                                </div>
                                                {sale.nsu && (
                                                  <div className="text-[10px] font-mono text-slate-400">
                                                    NSU {sale.nsu}
                                                  </div>
                                                )}
                                              </td>
                                              <td className="py-2.5 px-3 text-right font-bold tabular-nums whitespace-nowrap">
                                                {formatCents(sale.grossCents)}
                                              </td>
                                              <td className="py-2.5 px-3 text-right whitespace-nowrap">
                                                <div className="font-black text-slate-900 dark:text-white tabular-nums">
                                                  {formatCents(sale.expectedNetCents)}
                                                </div>
                                                {sale.mdrFeeCents > 0 && (
                                                  <div className="text-[10px] text-amber-600 dark:text-amber-400 tabular-nums">
                                                    MDR -{formatCents(sale.mdrFeeCents)}
                                                  </div>
                                                )}
                                              </td>
                                              <td className="py-2.5 px-3 whitespace-nowrap">
                                                <span
                                                  className={`px-2 py-0.5 rounded-full border text-[10.5px] font-black ${saleVis.pill}`}
                                                >
                                                  {sale.settlementStatusLabel}
                                                </span>
                                              </td>
                                              <td className="py-2.5 px-3 text-right whitespace-nowrap">
                                                <div className="inline-flex items-center gap-1 justify-end flex-wrap">
                                                  <button
                                                    type="button"
                                                    disabled={savingTargetKey === sale.saleId}
                                                    onClick={() =>
                                                      void handleApplyManualResolution({
                                                        targetKey: sale.saleId,
                                                        targetKind: 'sale',
                                                        status: 'settled_manual',
                                                        settledDate: sale.expectedSettlementDate,
                                                        settledAmountCents: sale.expectedNetCents
                                                      })
                                                    }
                                                    className="px-2 py-1 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-700 dark:text-emerald-300 text-[10.5px] font-black transition-colors"
                                                    title="Confirmar pagamento manual desta venda"
                                                  >
                                                    ✓ Confirmar Pago Manual
                                                  </button>
                                                  <button
                                                    type="button"
                                                    disabled={savingTargetKey === sale.saleId}
                                                    onClick={() =>
                                                      void handleApplyManualResolution({
                                                        targetKey: sale.saleId,
                                                        targetKind: 'sale',
                                                        status: 'chargeback'
                                                      })
                                                    }
                                                    className="px-2 py-1 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 text-rose-700 dark:text-rose-300 text-[10.5px] font-black transition-colors"
                                                    title="Marcar esta venda específica como chargeback / estorno"
                                                  >
                                                    🚨 Marcar Chargeback
                                                  </button>
                                                  {sale.manualResolution && (
                                                    <button
                                                      type="button"
                                                      disabled={savingTargetKey === sale.saleId}
                                                      onClick={() =>
                                                        void handleApplyManualResolution({
                                                          targetKey: sale.saleId,
                                                          targetKind: 'sale',
                                                          status: null
                                                        })
                                                      }
                                                      className="px-2 py-1 rounded-lg border border-slate-300 dark:border-[#3b4a54] text-slate-600 dark:text-[#aebac1] text-[10.5px] font-bold"
                                                    >
                                                      Limpar Marcação
                                                    </button>
                                                  )}
                                                  {onOpenSession && sale.sessionId && (
                                                    <button
                                                      type="button"
                                                      onClick={() => onOpenSession(sale.sessionId)}
                                                      className="px-2 py-1 rounded-lg border border-slate-200 dark:border-[#2a3942] hover:border-[#00a884] text-slate-700 dark:text-[#aebac1] text-[10.5px] font-bold inline-flex items-center gap-1"
                                                      title="Abrir fechamento completo do caixa deste dia"
                                                    >
                                                      <ExternalLink size={11} />
                                                      <span>Caixa</span>
                                                    </button>
                                                  )}
                                                </div>
                                              </td>
                                            </tr>
                                          );
                                        })}
                                      </tbody>
                                    </table>
                                  </div>
                                </div>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {/* =========================================================
                  TAB 2: VENDA A VENDA DO PDV
                 ========================================================= */}
              {activeTab === 'sales' && (
                <div className="space-y-4">
                  {/* Busca + Pílulas de Canal + Pílulas de Status */}
                  <div className="space-y-3">
                    <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
                      <div className="relative flex-1 max-w-xl">
                        <Search
                          size={15}
                          className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none"
                        />
                        <input
                          type="search"
                          value={salesSearch}
                          onChange={(e) => {
                            setSalesSearch(e.target.value);
                            setVisibleSalesLimit(100);
                          }}
                          placeholder="Buscar pedido, mesa, valor (ex: 49,90), NSU, bandeira ou operador..."
                          className="w-full pl-9 pr-4 py-2 min-h-[38px] rounded-xl border border-slate-200 dark:border-[#2a3942] bg-slate-50 dark:bg-[#111b21] text-xs font-semibold text-slate-800 dark:text-[#e9edef] focus:outline-none focus:border-[#00a884]"
                        />
                      </div>

                      {/* Pílulas de Canal */}
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-[11px] font-black uppercase text-slate-400 mr-1">Canal:</span>
                        {(
                          [
                            { key: 'all', label: 'Todos', always: true },
                            { key: 'pix_conta', label: 'PIX Conta', always: true },
                            { key: 'c6pay', label: 'C6 Pay', always: true },
                            { key: 'rede', label: 'Rede', always: true },
                            { key: 'pix_maquininha', label: 'PIX Maq.', always: false },
                            { key: 'cartao_outros', label: 'Outros Cartões', always: false }
                          ] as const
                        )
                          .filter((ch) => ch.always || (salesChannelCounts[ch.key] || 0) > 0)
                          .map((ch) => (
                            <button
                              key={ch.key}
                              type="button"
                              onClick={() => {
                                setSalesChannelFilter(ch.key);
                                setVisibleSalesLimit(100);
                              }}
                              className={`px-2.5 py-1.5 min-h-[32px] rounded-xl text-xs font-bold transition-all ${
                                salesChannelFilter === ch.key
                                  ? 'bg-[#00a884] text-white'
                                  : 'border border-slate-200 dark:border-[#2a3942] bg-slate-50 dark:bg-[#111b21] text-slate-600 dark:text-[#aebac1] hover:border-[#00a884]'
                              }`}
                            >
                              {ch.label} ({salesChannelCounts[ch.key] || 0})
                            </button>
                          ))}
                      </div>
                    </div>

                    {/* Pílulas de Status Real no Banco */}
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-[11px] font-black uppercase text-slate-400 mr-1">Status Banco:</span>
                      {(
                        [
                          { key: 'all', label: 'Todos' },
                          { key: 'settled', label: '✓ Entrou no Banco' },
                          { key: 'in_transit', label: '⏳ No Prazo D+1' },
                          { key: 'awaiting_ofx', label: '📄 Falta OFX' },
                          { key: 'partial_shortage', label: '⚠ Lote c/ Diferença' },
                          { key: 'chargeback_or_overdue', label: '🚨 Chargeback / Não Pago' }
                        ] as const
                      ).map((st) => (
                        <button
                          key={st.key}
                          type="button"
                          onClick={() => {
                            setSalesStatusFilter(st.key);
                            setVisibleSalesLimit(100);
                          }}
                          className={`px-2.5 py-1.5 min-h-[32px] rounded-xl text-xs font-bold transition-all ${
                            salesStatusFilter === st.key
                              ? 'bg-slate-900 dark:bg-[#00a884] text-white'
                              : 'border border-slate-200 dark:border-[#2a3942] bg-slate-50 dark:bg-[#111b21] text-slate-600 dark:text-[#aebac1] hover:border-[#00a884]'
                          }`}
                        >
                          {st.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {filteredSales.length === 0 ? (
                    <div className="rounded-2xl border border-dashed border-slate-300 dark:border-[#2a3942] p-8 text-center space-y-2">
                      <CreditCard size={28} className="mx-auto text-slate-400" />
                      <p className="text-sm font-black text-slate-700 dark:text-[#e9edef]">
                        Nenhuma venda digital localizada para os filtros selecionados
                      </p>
                      <p className="text-xs text-slate-500 dark:text-[#8696a0]">
                        Ajuste o termo de busca, canal ou período acima para inspecionar outras vendas.
                      </p>
                    </div>
                  ) : (
                    <div className="space-y-3">
                      <div className="overflow-x-auto rounded-2xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#111b21]">
                        <table className="w-full text-left border-collapse text-xs">
                          <thead>
                            <tr className="border-b border-slate-200 dark:border-[#2a3942] bg-slate-50 dark:bg-[#202c33]/80 text-[10.5px] font-black uppercase text-slate-500 dark:text-[#8696a0]">
                              <th className="py-3 px-3">Data/Hora Venda</th>
                              <th className="py-3 px-3">Pedido / Módulo</th>
                              <th className="py-3 px-3">Canal / Bandeira / NSU</th>
                              <th className="py-3 px-3 text-right">Bruto PDV</th>
                              <th className="py-3 px-3 text-right">Líquido Esperado</th>
                              <th className="py-3 px-3">Previsão Banco</th>
                              <th className="py-3 px-3">Status Real no Banco</th>
                              <th className="py-3 px-3">Comprovante OFX</th>
                              <th className="py-3 px-3 text-right">Ações</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100 dark:divide-[#2a3942]/60">
                            {filteredSales.slice(0, visibleSalesLimit).map((sale) => {
                              const vis = getSettlementStatusVisual(
                                sale.settlementStatus,
                                sale.manualResolution?.status === 'settled_manual'
                              );
                              const isNoteOpen = activeNoteTargetKey === sale.saleId;
                              const saleNoteVal =
                                noteDrafts[sale.saleId] ?? sale.manualResolution?.note ?? '';

                              return (
                                <React.Fragment key={sale.saleId}>
                                  <tr
                                    className={
                                      sale.isSuspectShortageMatch
                                        ? 'bg-amber-500/12 dark:bg-amber-500/15'
                                        : 'hover:bg-slate-50/80 dark:hover:bg-[#202c33]/40'
                                    }
                                  >
                                    <td className="py-2.5 px-3 whitespace-nowrap">
                                      <div className="font-bold text-slate-800 dark:text-[#e9edef] tabular-nums">
                                        {formatDateBr(sale.referenceDate)}
                                      </div>
                                      <div className="text-[10.5px] text-slate-500 dark:text-[#8696a0] tabular-nums">
                                        {sale.timeStr ? sale.timeStr.slice(0, 5) : '—'}
                                      </div>
                                    </td>

                                    <td className="py-2.5 px-3">
                                      <div className="font-bold text-slate-900 dark:text-white">
                                        {sale.orderNumber ? `#${sale.orderNumber}` : 'Venda PDV'}
                                      </div>
                                      <div className="text-[10.5px] text-slate-500 dark:text-[#8696a0]">
                                        {sale.module}
                                        {sale.operatorName ? ` • ${sale.operatorName}` : ''}
                                      </div>
                                    </td>

                                    <td className="py-2.5 px-3">
                                      <div className="flex items-center gap-1.5 flex-wrap">
                                        {renderChannelBadge(sale.channel, sale.channelLabel, true)}
                                        {sale.bandeira && sale.bandeira !== 'PIX' && (
                                          <span className="font-bold text-[11px] text-slate-700 dark:text-[#aebac1]">
                                            {sale.bandeira}
                                          </span>
                                        )}
                                      </div>
                                      {sale.nsu && (
                                        <div className="text-[10px] font-mono text-slate-400 mt-0.5">
                                          NSU: {sale.nsu}
                                        </div>
                                      )}
                                    </td>

                                    <td className="py-2.5 px-3 text-right font-bold text-slate-700 dark:text-[#aebac1] tabular-nums whitespace-nowrap">
                                      {formatCents(sale.grossCents)}
                                    </td>

                                    <td className="py-2.5 px-3 text-right whitespace-nowrap">
                                      <div className="font-black text-slate-900 dark:text-white tabular-nums">
                                        {formatCents(sale.expectedNetCents)}
                                      </div>
                                      {sale.mdrFeeCents > 0 && (
                                        <div className="text-[10px] text-amber-600 dark:text-amber-400 tabular-nums">
                                          MDR -{formatCents(sale.mdrFeeCents)}
                                        </div>
                                      )}
                                    </td>

                                    <td className="py-2.5 px-3 whitespace-nowrap">
                                      <div className="font-bold text-slate-700 dark:text-[#e9edef] tabular-nums">
                                        {formatDateBr(sale.expectedSettlementDate)}
                                      </div>
                                      <div className="text-[10px] font-semibold text-slate-400">
                                        {sale.channel === 'pix_conta' ? 'D+0 (Imediato)' : 'D+1 útil'}
                                      </div>
                                    </td>

                                    <td className="py-2.5 px-3">
                                      <span
                                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-[10.5px] font-black whitespace-nowrap ${vis.pill}`}
                                      >
                                        <span className={`w-1.5 h-1.5 rounded-full ${vis.dot}`} />
                                        {sale.settlementStatusLabel}
                                      </span>
                                      {sale.isSuspectShortageMatch && (
                                        <div className="mt-1 text-[10px] font-black text-orange-700 dark:text-orange-300">
                                          ⚠ Valor compatível com a diferença do lote
                                        </div>
                                      )}
                                    </td>

                                    <td className="py-2.5 px-3 max-w-[240px]">
                                      <div
                                        className="text-[11px] text-slate-600 dark:text-[#aebac1] truncate"
                                        title={sale.bankProofText || ''}
                                      >
                                        {sale.bankProofText || '—'}
                                      </div>
                                      {sale.batchKey && (
                                        <button
                                          type="button"
                                          onClick={() => handleJumpToBatch(sale.batchKey!)}
                                          className="text-[10px] font-black text-[#00a884] hover:underline"
                                        >
                                          Ver Lote D+1 →
                                        </button>
                                      )}
                                    </td>

                                    <td className="py-2.5 px-3 text-right whitespace-nowrap">
                                      <div className="inline-flex items-center gap-1 justify-end">
                                        <button
                                          type="button"
                                          disabled={savingTargetKey === sale.saleId}
                                          onClick={() =>
                                            void handleApplyManualResolution({
                                              targetKey: sale.saleId,
                                              targetKind: 'sale',
                                              status: 'settled_manual',
                                              settledDate: sale.expectedSettlementDate,
                                              settledAmountCents: sale.expectedNetCents
                                            })
                                          }
                                          className="px-2 py-1 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-700 dark:text-emerald-300 text-[10.5px] font-black transition-colors"
                                          title="Confirmar pagamento manual desta venda"
                                        >
                                          ✓ Pago
                                        </button>
                                        <button
                                          type="button"
                                          disabled={savingTargetKey === sale.saleId}
                                          onClick={() =>
                                            void handleApplyManualResolution({
                                              targetKey: sale.saleId,
                                              targetKind: 'sale',
                                              status: 'chargeback'
                                            })
                                          }
                                          className="px-2 py-1 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 text-rose-700 dark:text-rose-300 text-[10.5px] font-black transition-colors"
                                          title="Marcar chargeback ou não pagamento nesta venda"
                                        >
                                          🚨 Chargeback
                                        </button>
                                        <button
                                          type="button"
                                          onClick={() =>
                                            setActiveNoteTargetKey(isNoteOpen ? null : sale.saleId)
                                          }
                                          className={`px-1.5 py-1 rounded-lg border text-[10.5px] font-bold ${
                                            isNoteOpen || sale.manualResolution?.note
                                              ? 'border-[#00a884] text-[#00a884]'
                                              : 'border-slate-200 dark:border-[#2a3942] text-slate-500'
                                          }`}
                                          title="Adicionar observação ou limpar marcação manual"
                                        >
                                          <FileText size={12} />
                                        </button>
                                        {onOpenSession && sale.sessionId && (
                                          <button
                                            type="button"
                                            onClick={() => onOpenSession(sale.sessionId)}
                                            className="px-2 py-1 rounded-lg border border-slate-200 dark:border-[#2a3942] hover:border-[#00a884] text-slate-700 dark:text-[#aebac1] text-[10.5px] font-bold inline-flex items-center gap-1"
                                            title="Abrir Caixa do Dia"
                                          >
                                            <ExternalLink size={11} />
                                            <span>Abrir Caixa do Dia</span>
                                          </button>
                                        )}
                                      </div>
                                    </td>
                                  </tr>

                                  {isNoteOpen && (
                                    <tr className="bg-slate-50/90 dark:bg-[#182229]">
                                      <td colSpan={9} className="px-3 py-2.5">
                                        <div className="flex flex-wrap items-center gap-2">
                                          <input
                                            type="text"
                                            value={saleNoteVal}
                                            onChange={(e) =>
                                              setNoteDrafts((prev) => ({
                                                ...prev,
                                                [sale.saleId]: e.target.value
                                              }))
                                            }
                                            placeholder="Digite uma justificativa ou protocolo bancário para esta venda..."
                                            className="flex-1 min-w-[220px] px-3 py-1.5 rounded-xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#111b21] text-xs"
                                          />
                                          <button
                                            type="button"
                                            onClick={() =>
                                              void handleApplyManualResolution({
                                                targetKey: sale.saleId,
                                                targetKind: 'sale',
                                                status:
                                                  sale.manualResolution?.status === 'chargeback'
                                                    ? 'chargeback'
                                                    : 'settled_manual',
                                                settledDate: sale.expectedSettlementDate,
                                                settledAmountCents: sale.expectedNetCents
                                              })
                                            }
                                            className="px-3 py-1.5 rounded-xl bg-[#00a884] text-white text-xs font-black"
                                          >
                                            Salvar c/ Nota
                                          </button>
                                          {sale.manualResolution && (
                                            <button
                                              type="button"
                                              onClick={() =>
                                                void handleApplyManualResolution({
                                                  targetKey: sale.saleId,
                                                  targetKind: 'sale',
                                                  status: null
                                                })
                                              }
                                              className="px-2.5 py-1.5 rounded-xl border border-slate-300 dark:border-[#3b4a54] text-xs font-bold text-slate-600 dark:text-[#aebac1]"
                                            >
                                              Limpar Marcação
                                            </button>
                                          )}
                                        </div>
                                      </td>
                                    </tr>
                                  )}
                                </React.Fragment>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>

                      {filteredSales.length > visibleSalesLimit && (
                        <div className="text-center pt-1">
                          <button
                            type="button"
                            onClick={() => setVisibleSalesLimit((prev) => prev + 150)}
                            className="px-4 py-2 rounded-xl border border-slate-200 dark:border-[#2a3942] bg-slate-50 dark:bg-[#111b21] hover:border-[#00a884] text-xs font-black text-slate-700 dark:text-[#e9edef]"
                          >
                            Mostrar mais vendas ({visibleSalesLimit} de {filteredSales.length})
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* =========================================================
                  TAB 3: RADAR DE CHARGEBACKS & ESTORNOS
                 ========================================================= */}
              {activeTab === 'chargebacks' && (
                <div className="space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="space-y-0.5">
                      <h3 className="text-sm font-black text-slate-900 dark:text-white">
                        Monitoramento Automático de Estornos OFX, Devoluções PIX e Retenções em Lote
                      </h3>
                      <p className="text-xs text-slate-500 dark:text-[#8696a0]">
                        Cruza débitos de estorno/chargeback lançados no banco com vendas aprovadas nos últimos 45 dias.
                      </p>
                    </div>

                    <div className="inline-flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => setShowResolvedAlerts(false)}
                        className={`px-3 py-1.5 min-h-[32px] rounded-xl text-xs font-black transition-all ${
                          !showResolvedAlerts
                            ? 'bg-rose-600 text-white'
                            : 'border border-slate-200 dark:border-[#2a3942] bg-slate-50 dark:bg-[#111b21] text-slate-600 dark:text-[#aebac1]'
                        }`}
                      >
                        Pendentes ({unresolvedAlertsCount})
                      </button>
                      <button
                        type="button"
                        onClick={() => setShowResolvedAlerts(true)}
                        className={`px-3 py-1.5 min-h-[32px] rounded-xl text-xs font-black transition-all ${
                          showResolvedAlerts
                            ? 'bg-slate-900 dark:bg-[#00a884] text-white'
                            : 'border border-slate-200 dark:border-[#2a3942] bg-slate-50 dark:bg-[#111b21] text-slate-600 dark:text-[#aebac1]'
                        }`}
                      >
                        Todos ({reconciliation.chargebackAlerts.length})
                      </button>
                    </div>
                  </div>

                  {filteredAlerts.length === 0 ? (
                    <div className="rounded-2xl border border-emerald-500/35 bg-emerald-500/[0.07] p-8 text-center space-y-2">
                      <CheckCircle2 size={32} className="mx-auto text-emerald-500" />
                      <p className="text-sm font-black text-emerald-800 dark:text-emerald-300">
                        Zero chargebacks ou estornos pendentes no período!
                      </p>
                      <p className="text-xs text-slate-600 dark:text-[#aebac1]">
                        Nenhum débito de estorno/devolução no OFX nem retenção de lote sem justificativa foi encontrado.
                      </p>
                    </div>
                  ) : (
                    <div className="space-y-3">
                      {filteredAlerts.map((alert: BankSettlementChargebackAlert) => {
                        const candidateIds = Array.from(
                          new Set(
                            [alert.matchedSaleId, ...(alert.candidateSaleIds || [])].filter(
                              (id): id is string => Boolean(id)
                            )
                          )
                        );
                        const candidateSales = candidateIds
                          .map((id) => saleById.get(id))
                          .filter((s): s is BankSettlementSaleItem => Boolean(s));

                        return (
                          <div
                            key={alert.alertId}
                            className={`rounded-2xl border p-4 space-y-3 ${
                              alert.isResolved
                                ? 'border-slate-200 dark:border-[#2a3942] bg-slate-50/70 dark:bg-[#111b21]/60 opacity-80'
                                : 'border-rose-500/45 bg-rose-500/[0.04] dark:bg-[#111b21]/90'
                            }`}
                          >
                            <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                              <div className="space-y-1 min-w-0">
                                <div className="flex flex-wrap items-center gap-2">
                                  <span
                                    className={`px-2 py-0.5 rounded-full text-[10.5px] font-black uppercase ${
                                      alert.isResolved
                                        ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/35'
                                        : 'bg-rose-600 text-white'
                                    }`}
                                  >
                                    {alert.isResolved
                                      ? 'Resolvido'
                                      : alert.kind === 'ofx_reversal_debit'
                                        ? 'Estorno no Extrato OFX'
                                        : alert.kind === 'batch_shortage'
                                          ? 'Falta Parcial em Lote D+1'
                                          : alert.kind === 'c6_edi_chargeback'
                                            ? 'Chargeback C6 Pay / EDI'
                                            : 'Chargeback Confirmado'}
                                  </span>
                                  <span className="text-xs font-bold text-slate-600 dark:text-[#aebac1] tabular-nums">
                                    {formatDateBr(alert.dateStr)}
                                  </span>
                                  {alert.bankLabel && (
                                    <BankOfxLogoBadge bankLabel={alert.bankLabel} compact />
                                  )}
                                </div>

                                <h4 className="text-sm font-black text-slate-900 dark:text-white">
                                  {alert.title}
                                </h4>
                                <p className="text-xs text-slate-600 dark:text-[#aebac1]">
                                  {alert.detail}
                                </p>
                                {alert.ofxMemo && (
                                  <p className="text-[11px] font-mono text-slate-500 dark:text-[#8696a0]">
                                    Histórico OFX: {alert.ofxMemo}
                                  </p>
                                )}
                              </div>

                              <div className="text-left sm:text-right shrink-0">
                                <div className="text-[10px] font-bold uppercase text-slate-400">
                                  Impacto Financeiro
                                </div>
                                <div className="text-lg font-black text-rose-600 dark:text-rose-400 tabular-nums">
                                  -{formatCents(alert.amountCents)}
                                </div>
                              </div>
                            </div>

                            {/* Vendas PDV Candidatas / Compatíveis com o Estorno */}
                            {candidateSales.length > 0 && (
                              <div className="rounded-xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#202c33]/70 p-3 space-y-2">
                                <div className="text-[11px] font-black uppercase tracking-wider text-slate-600 dark:text-[#aebac1]">
                                  Venda(s) do PDV Compatível(is) com este Valor:
                                </div>
                                <div className="space-y-2">
                                  {candidateSales.map((cand) => {
                                    const alreadyCb = cand.settlementStatus === 'chargeback';
                                    return (
                                      <div
                                        key={cand.saleId}
                                        className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 p-2.5 rounded-xl border border-slate-100 dark:border-[#2a3942] bg-slate-50/80 dark:bg-[#111b21]/80 text-xs"
                                      >
                                        <div className="flex flex-wrap items-center gap-2">
                                          {renderChannelBadge(cand.channel, cand.channelLabel, true)}
                                          <span className="font-black text-slate-900 dark:text-white">
                                            {cand.orderNumber ? `Pedido #${cand.orderNumber}` : cand.description}
                                          </span>
                                          <span className="text-slate-500 dark:text-[#8696a0] tabular-nums">
                                            em {formatDateBr(cand.referenceDate)}
                                            {cand.timeStr ? ` às ${cand.timeStr.slice(0, 5)}` : ''}
                                          </span>
                                          <span className="font-bold text-slate-700 dark:text-[#e9edef] tabular-nums">
                                            Bruto {formatCents(cand.grossCents)} (Líq. {formatCents(cand.expectedNetCents)})
                                          </span>
                                        </div>

                                        <div className="flex items-center gap-1.5">
                                          {alreadyCb ? (
                                            <span className="px-2.5 py-1 rounded-lg bg-rose-500/15 border border-rose-500/35 text-rose-700 dark:text-rose-300 text-[11px] font-black">
                                              ✓ Chargeback Vinculado
                                            </span>
                                          ) : (
                                            <button
                                              type="button"
                                              disabled={savingTargetKey === cand.saleId}
                                              onClick={() =>
                                                void handleApplyManualResolution({
                                                  targetKey: cand.saleId,
                                                  targetKind: 'sale',
                                                  status: 'chargeback',
                                                  linkedBankTxKey: alert.ofxTxKey || undefined,
                                                  explicitNote: alert.ofxMemo
                                                    ? `Estorno OFX: ${alert.ofxMemo}`
                                                    : alert.title,
                                                  toastMessage: `Chargeback confirmado na venda ${
                                                    cand.orderNumber ? `#${cand.orderNumber}` : ''
                                                  }!`
                                                })
                                              }
                                              className="px-3 py-1.5 min-h-[32px] rounded-xl bg-rose-600 hover:bg-rose-700 disabled:opacity-50 text-white text-xs font-black inline-flex items-center gap-1.5 active:scale-95 transition-all"
                                            >
                                              <ShieldAlert size={13} />
                                              <span>Confirmar Chargeback nesta Venda</span>
                                            </button>
                                          )}
                                        </div>
                                      </div>
                                    );
                                  })}
                                </div>
                              </div>
                            )}

                            {/* Ações do Alerta */}
                            <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
                              {alert.batchKey && (
                                <button
                                  type="button"
                                  onClick={() => handleJumpToBatch(alert.batchKey!)}
                                  className="px-3 py-1.5 min-h-[32px] rounded-xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#202c33] hover:border-[#00a884] text-xs font-bold text-slate-700 dark:text-[#e9edef]"
                                >
                                  Inspecionar Lote D+1
                                </button>
                              )}

                              {!alert.isResolved ? (
                                <button
                                  type="button"
                                  disabled={savingTargetKey === alert.alertId}
                                  onClick={() =>
                                    void handleApplyManualResolution({
                                      targetKey: alert.alertId,
                                      targetKind: 'alert',
                                      status: 'ignored',
                                      toastMessage: 'Alerta marcado como ignorado (não é estorno de venda).'
                                    })
                                  }
                                  className="px-3 py-1.5 min-h-[32px] rounded-xl border border-slate-300 dark:border-[#3b4a54] bg-white dark:bg-[#202c33] hover:border-slate-400 text-xs font-bold text-slate-700 dark:text-[#aebac1]"
                                >
                                  Ignorar Alerta (Não é Estorno de Venda)
                                </button>
                              ) : (
                                alert.manualResolution && (
                                  <button
                                    type="button"
                                    disabled={savingTargetKey === alert.alertId}
                                    onClick={() =>
                                      void handleApplyManualResolution({
                                        targetKey: alert.alertId,
                                        targetKind: 'alert',
                                        status: null,
                                        toastMessage: 'Alerta reaberto para análise.'
                                      })
                                    }
                                    className="px-3 py-1.5 min-h-[32px] rounded-xl border border-slate-300 dark:border-[#3b4a54] text-xs font-bold text-slate-600 dark:text-[#aebac1] inline-flex items-center gap-1"
                                  >
                                    <RotateCcw size={12} />
                                    <span>Reabrir Alerta</span>
                                  </button>
                                )
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {/* =========================================================
                  TAB 4: EXTRATO OFX CONCATENADO
                 ========================================================= */}
              {activeTab === 'ofx' && (
                <div className="space-y-4">
                  <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-3">
                    <div className="relative flex-1 max-w-xl">
                      <Search
                        size={15}
                        className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none"
                      />
                      <input
                        type="search"
                        value={ofxSearch}
                        onChange={(e) => {
                          setOfxSearch(e.target.value);
                          setVisibleOfxLimit(120);
                        }}
                        placeholder="Buscar histórico OFX, FITID, valor, data, banco ou arquivo..."
                        className="w-full pl-9 pr-4 py-2 min-h-[38px] rounded-xl border border-slate-200 dark:border-[#2a3942] bg-slate-50 dark:bg-[#111b21] text-xs font-semibold text-slate-800 dark:text-[#e9edef] focus:outline-none focus:border-[#00a884]"
                      />
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      {(
                        [
                          { key: 'all', label: 'Todos' },
                          { key: 'acquirer_settlement', label: 'Liquidações Maquininha' },
                          { key: 'pix_credit', label: 'PIX Clientes' },
                          { key: 'chargeback_or_reversal', label: 'Estornos / Chargebacks' },
                          { key: 'others', label: 'Outros' }
                        ] as const
                      ).map((k) => (
                        <button
                          key={k.key}
                          type="button"
                          onClick={() => {
                            setOfxKindFilter(k.key);
                            setVisibleOfxLimit(120);
                          }}
                          className={`px-2.5 py-1.5 min-h-[32px] rounded-xl text-xs font-bold transition-all ${
                            ofxKindFilter === k.key
                              ? 'bg-[#00a884] text-white'
                              : 'border border-slate-200 dark:border-[#2a3942] bg-slate-50 dark:bg-[#111b21] text-slate-600 dark:text-[#aebac1] hover:border-[#00a884]'
                          }`}
                        >
                          {k.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[11px] font-black uppercase text-slate-400 mr-1">Vínculo PDV:</span>
                    {(
                      [
                        { key: 'all', label: 'Todos' },
                        { key: 'linked', label: '✓ Vinculados a Venda/Lote PDV' },
                        { key: 'unlinked', label: 'Sem Vínculo PDV' }
                      ] as const
                    ).map((lf) => (
                      <button
                        key={lf.key}
                        type="button"
                        onClick={() => {
                          setOfxLinkFilter(lf.key);
                          setVisibleOfxLimit(120);
                        }}
                        className={`px-2.5 py-1 min-h-[28px] rounded-lg text-[11px] font-bold transition-all ${
                          ofxLinkFilter === lf.key
                            ? 'bg-slate-900 dark:bg-[#2a3942] text-white'
                            : 'border border-slate-200 dark:border-[#2a3942] text-slate-600 dark:text-[#8696a0]'
                        }`}
                      >
                        {lf.label}
                      </button>
                    ))}
                  </div>

                  {filteredOfxEntries.length === 0 ? (
                    <div className="rounded-2xl border border-dashed border-slate-300 dark:border-[#2a3942] p-8 text-center space-y-2">
                      <Landmark size={28} className="mx-auto text-slate-400" />
                      <p className="text-sm font-black text-slate-700 dark:text-[#e9edef]">
                        Nenhum lançamento OFX encontrado
                      </p>
                      <p className="text-xs text-slate-500 dark:text-[#8696a0]">
                        Clique em <strong>+ Concatenar Extratos OFX (C6, Itaú/Rede...)</strong> no topo para importar extratos bancários de qualquer período.
                      </p>
                    </div>
                  ) : (
                    <div className="space-y-3">
                      <div className="overflow-x-auto rounded-2xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#111b21]">
                        <table className="w-full text-left border-collapse text-xs">
                          <thead>
                            <tr className="border-b border-slate-200 dark:border-[#2a3942] bg-slate-50 dark:bg-[#202c33]/80 text-[10.5px] font-black uppercase text-slate-500 dark:text-[#8696a0]">
                              <th className="py-3 px-3">Data / Hora</th>
                              <th className="py-3 px-3">Banco / Origem</th>
                              <th className="py-3 px-3">Classificação</th>
                              <th className="py-3 px-3">Histórico OFX / FITID</th>
                              <th className="py-3 px-3 text-right">Valor</th>
                              <th className="py-3 px-3">Vínculo c/ Venda ou Lote PDV</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100 dark:divide-[#2a3942]/60">
                            {filteredOfxEntries.slice(0, visibleOfxLimit).map((entry: BankSettlementOfxEntry) => {
                              const kindSpec = getOfxKindBadgeSpec(entry.entryKind);
                              const isDebit = entry.amountCents < 0;
                              return (
                                <tr
                                  key={entry.txKey}
                                  className="hover:bg-slate-50/80 dark:hover:bg-[#202c33]/40"
                                >
                                  <td className="py-2.5 px-3 whitespace-nowrap">
                                    <div className="font-bold text-slate-800 dark:text-[#e9edef] tabular-nums">
                                      {formatDateBr(entry.dateStr)}
                                    </div>
                                    <div className="text-[10.5px] text-slate-500 dark:text-[#8696a0] tabular-nums">
                                      {entry.timeStr ? entry.timeStr.slice(0, 5) : '—'}
                                    </div>
                                  </td>

                                  <td className="py-2.5 px-3">
                                    <div className="flex items-center gap-1.5 flex-wrap">
                                      <BankOfxLogoBadge bankLabel={entry.bankLabel} compact />
                                      {entry.acctLast4 && (
                                        <span className="text-[10.5px] font-mono text-slate-500">
                                          ••••{entry.acctLast4}
                                        </span>
                                      )}
                                    </div>
                                    <div
                                      className="text-[10px] text-slate-400 truncate max-w-[190px] mt-0.5"
                                      title={entry.sourceFileName}
                                    >
                                      {entry.sourceOrigin === 'extra_upload' ? 'Upload Extra: ' : 'Caixa: '}
                                      {entry.sourceFileName}
                                    </div>
                                  </td>

                                  <td className="py-2.5 px-3 whitespace-nowrap">
                                    <span
                                      className={`px-2 py-0.5 rounded-full border text-[10.5px] font-black ${kindSpec.cls}`}
                                    >
                                      {kindSpec.label}
                                    </span>
                                  </td>

                                  <td className="py-2.5 px-3 max-w-md">
                                    <div className="font-semibold text-slate-800 dark:text-[#e9edef] break-words">
                                      {entry.memo || '—'}
                                    </div>
                                    {entry.fitid && (
                                      <div className="text-[10px] font-mono text-slate-400">
                                        FITID: {entry.fitid}
                                      </div>
                                    )}
                                  </td>

                                  <td
                                    className={`py-2.5 px-3 text-right font-black tabular-nums whitespace-nowrap ${
                                      isDebit
                                        ? 'text-rose-600 dark:text-rose-400'
                                        : 'text-emerald-700 dark:text-emerald-400'
                                    }`}
                                  >
                                    {entry.amountCents > 0 ? '+' : ''}
                                    {formatCents(entry.amountCents)}
                                  </td>

                                  <td className="py-2.5 px-3">
                                    {entry.linkedTargetKey ? (
                                      <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-xl border border-emerald-500/35 bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 text-[11px] font-black">
                                        <Link2 size={12} className="shrink-0" />
                                        <span>{entry.linkedLabel || 'Vinculado ao PDV'}</span>
                                      </span>
                                    ) : (
                                      <span className="inline-flex items-center px-2 py-0.5 rounded-lg border border-slate-200 dark:border-[#2a3942] text-[10.5px] font-semibold text-slate-400 dark:text-[#8696a0]">
                                        Sem vínculo PDV no período
                                      </span>
                                    )}
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>

                      {filteredOfxEntries.length > visibleOfxLimit && (
                        <div className="text-center pt-1">
                          <button
                            type="button"
                            onClick={() => setVisibleOfxLimit((prev) => prev + 150)}
                            className="px-4 py-2 rounded-xl border border-slate-200 dark:border-[#2a3942] bg-slate-50 dark:bg-[#111b21] hover:border-[#00a884] text-xs font-black text-slate-700 dark:text-[#e9edef]"
                          >
                            Mostrar mais lançamentos OFX ({visibleOfxLimit} de {filteredOfxEntries.length})
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      </div>

      <CashC6RelModal
        isOpen={c6ModalState.isOpen}
        tenantId={tenantId}
        tenantName={companyName || 'Empresa Atual'}
        companyCnpj={companyCnpj}
        pdvApiKey={pdvApiKey}
        defaultStartDateIso={
          (resolveC6BankSettlementRange(startDateIso, endDateIso, todayIso) as { startDate: string }).startDate
        }
        defaultEndDateIso={
          (resolveC6BankSettlementRange(startDateIso, endDateIso, todayIso) as { endDate: string }).endDate
        }
        initialTab={c6ModalState.initialTab}
        initialConfig={effectiveC6Config}
        rulesConfig={rulesConfig}
        onClose={() => setC6ModalState((prev) => ({ ...prev, isOpen: false }))}
        onConfigUpdated={(nextCfg) => {
          setLocalC6Config(nextCfg);
          onC6ConfigUpdated?.(nextCfg);
        }}
        onApplySyncResult={handleApplyC6SyncToSettlement}
        onApplyEdiParsedFile={handleApplyEdiParsedToSettlement}
      />
    </div>
  );
}
