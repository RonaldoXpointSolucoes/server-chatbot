import React, { useState, useEffect, useMemo, useCallback } from 'react';
import {
  useNavigate,
  useSearchParams,
  useOutletContext
} from 'react-router-dom';
import {
  Sun,
  Calendar,
  Calculator,
  Scale,
  AlertTriangle,
  CheckCircle2,
  Wallet,
  Users,
  Shield,
  Sparkles,
  RefreshCw,
  Trash2,
  Save,
  ArrowUpRight,
  Search,
  X,
  Menu,
  ChevronDown,
  ChevronUp,
  Landmark
} from 'lucide-react';
import { useChatStore } from '../../store/chatStore';
import { RhModuleHeaderNav } from '../../components/rh/RhModuleHeaderNav';
import type {
  HrAttendanceEvent,
  HrCollaborator360,
  HrPayrollEntry,
  HrTerminationSimulationRecord,
  HrVacationRecord,
  HrVacationStatus,
  NoticePeriodType,
  TerminationModality,
  TerminationSimulationStatus,
  TerminationTrctBreakdown,
  ThirteenthSalaryProjection,
  VacationEntitlementSummary,
  VacationPayoutBreakdown
} from '../../types/hrModule360';
import {
  TERMINATION_MODALITY_LABELS,
  buildCollaboratorVacationPeriods,
  calculate13thSalaryProjection,
  calculateVacationPayout,
  getVacationEntitledDaysByAbsences,
  simulateTerminationTrct,
  validateVacationSplit
} from '../../utils/hrCltCalculations.mjs';
import {
  deleteTerminationSimulation,
  deleteVacationRecord,
  fetchAttendanceEvents,
  fetchHrModule360Overview,
  fetchPayrollEntries,
  fetchTerminationSimulations,
  fetchVacations,
  saveTerminationSimulation,
  upsertVacationRecord,
  type HrModule360OverviewData
} from '../../services/hrModule360Service';

type ProvisionsTabKey = 'ferias' | 'decimo' | 'trct';
type VacationFilterKey = 'all' | 'available' | 'double_risk' | 'scheduled' | 'missing_hire';

interface ToastBanner {
  id: number;
  type: 'success' | 'error' | 'info';
  message: string;
}

interface CollaboratorVacationRow {
  collaborator: HrCollaborator360;
  effectiveBaseSalary: number;
  hasHireDate: boolean;
  periods: VacationEntitlementSummary[];
  focusCycle: VacationEntitlementSummary | null;
  attendanceAbsencesInFocusCycle: number;
  accruedFinancialProvision: number;
}

interface Variable13thOverride {
  overtime: number;
  night: number;
  dsr: number;
}

const MONTH_SHORT_PT = [
  'Jan',
  'Fev',
  'Mar',
  'Abr',
  'Mai',
  'Jun',
  'Jul',
  'Ago',
  'Set',
  'Out',
  'Nov',
  'Dez'
];

const MODALITY_OPTIONS: Array<{
  value: TerminationModality;
  shortLabel: string;
  legalHint: string;
}> = [
  {
    value: 'sem_justa_causa',
    shortLabel: 'Demissão Sem Justa Causa (Empresa)',
    legalHint: 'Aviso proporcional (30 + 3d/ano) • Multa 40% FGTS • Saque 100% • Seguro-Desemprego'
  },
  {
    value: 'acordo_mutuo',
    shortLabel: 'Acordo Mútuo (Art. 484-A CLT)',
    legalHint: '50% Aviso Indenizado • 20% Multa FGTS • Saque 80% FGTS • Sem Seguro-Desemprego'
  },
  {
    value: 'pedido_demissao',
    shortLabel: 'Pedido de Demissão (Colaborador)',
    legalHint: 'Sem multa/saque FGTS • Sem Seguro-Desemprego • Opção de descontar aviso 30d'
  },
  {
    value: 'termino_experiencia_prazo',
    shortLabel: 'Término de Experiência no Prazo',
    legalHint: 'Sem aviso prévio • Sem multa 40% • Saque 100% do FGTS depositado'
  },
  {
    value: 'termino_experiencia_antecipado_empregador',
    shortLabel: 'Rescisão Antecipada Experiência — Empresa (Art. 479)',
    legalHint: 'Indenização 50% dos dias restantes • Multa 40% FGTS • Saque 100% FGTS'
  },
  {
    value: 'termino_experiencia_antecipado_empregado',
    shortLabel: 'Rescisão Antecipada Experiência — Colaborador (Art. 480)',
    legalHint: 'Desconto opcional até 50% dos dias restantes • Sem multa/saque FGTS'
  },
  {
    value: 'justa_causa',
    shortLabel: 'Demissão por Justa Causa (Art. 482 CLT)',
    legalHint: 'Apenas Saldo de Salário + Férias Vencidas (+1/3) • Perde 13º prop., Férias prop. e Multa'
  }
];

function todayIsoLocal(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function addDaysIsoSimple(isoDate: string, deltaDays: number): string {
  const m = String(isoDate || '').slice(0, 10).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return todayIsoLocal();
  const dt = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + deltaDays));
  return dt.toISOString().slice(0, 10);
}

function formatBrl(value: number | null | undefined): string {
  const safe = Number.isFinite(Number(value)) ? Number(value) : 0;
  return safe.toLocaleString('pt-BR', {
    style: 'currency',
    currency: 'BRL'
  });
}

function formatDateBr(isoDate: string | null | undefined): string {
  const clean = String(isoDate || '').trim().slice(0, 10);
  const m = clean.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return '—';
  return `${m[3]}/${m[2]}/${m[1]}`;
}

function estimateCompletedMonthsBetween(hireIso: string, endIso: string): number {
  const h = String(hireIso || '').slice(0, 10).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const e = String(endIso || '').slice(0, 10).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!h || !e) return 0;
  const startDt = new Date(Date.UTC(Number(h[1]), Number(h[2]) - 1, Number(h[3])));
  const endDt = new Date(Date.UTC(Number(e[1]), Number(e[2]) - 1, Number(e[3])));
  if (endDt.getTime() < startDt.getTime()) return 0;
  const diffDays = Math.floor((endDt.getTime() - startDt.getTime()) / 86400000) + 1;
  return Math.max(1, Math.round((diffDays / 30.4375) * 10) / 10);
}

function asEngineRecord(value: unknown): Record<string, unknown> {
  return (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
}

function isTerminatedCollaborator(c: HrCollaborator360): boolean {
  return c.lifecycleStatus === 'terminated' || c.isActive === false;
}

function getVacationAlertBadge(cycle: VacationEntitlementSummary): {
  label: string;
  classes: string;
} {
  if (cycle.isExpiredDouble || cycle.doublePayAlertLevel === 'expired_double') {
    return {
      label: 'VENCIDA • DOBRA (Art. 137)',
      classes:
        'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/40'
    };
  }
  if (cycle.doublePayAlertLevel === 'warn_45d') {
    return {
      label: `RISCO CRÍTICO ≤45d (${cycle.daysUntilConcessiveEnd}d)`,
      classes:
        'bg-rose-500/10 text-rose-700 dark:text-rose-300 border-rose-500/30'
    };
  }
  if (cycle.doublePayAlertLevel === 'warn_60d') {
    return {
      label: `ATENÇÃO ≤60d (${cycle.daysUntilConcessiveEnd}d)`,
      classes:
        'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/40'
    };
  }
  if (cycle.doublePayAlertLevel === 'warn_90d') {
    return {
      label: `PREVENTIVO ≤90d (${cycle.daysUntilConcessiveEnd}d)`,
      classes:
        'bg-yellow-500/15 text-yellow-700 dark:text-yellow-300 border-yellow-500/35'
    };
  }
  if (cycle.status === 'enjoying') {
    return {
      label: 'Em Gozo Ativo',
      classes:
        'bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 border-indigo-500/35'
    };
  }
  if (cycle.status === 'scheduled') {
    return {
      label: 'Programada',
      classes:
        'bg-sky-500/15 text-sky-700 dark:text-sky-300 border-sky-500/35'
    };
  }
  if (cycle.status === 'completed') {
    return {
      label: 'Quitada / Concluída',
      classes:
        'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/35'
    };
  }
  if (cycle.isVested) {
    return {
      label: `Disponível (${cycle.daysUntilConcessiveEnd}d p/ limite)`,
      classes:
        'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/35'
    };
  }
  return {
    label: `Em Aquisição (${cycle.accruedAvos}/12 avos)`,
    classes:
      'bg-slate-500/10 text-slate-600 dark:text-slate-300 border-slate-400/30'
  };
}

export default function RhProvisionsTrctPage() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const outletCtx =
    (useOutletContext() as
      | { showMainSidebar?: boolean; setShowMainSidebar?: (v: boolean) => void }
      | null) || null;

  const tenantInfo = useChatStore((state) => state.tenantInfo);
  const activeTenantId =
    tenantInfo?.id ||
    (typeof window !== 'undefined'
      ? localStorage.getItem('current_tenant_id') ||
        sessionStorage.getItem('current_tenant_id') ||
        ''
      : '');

  const queryProfileId = searchParams.get('profileId') || '';
  const queryTabRaw = (searchParams.get('tab') || '').toLowerCase();
  const initialTab: ProvisionsTabKey =
    queryTabRaw === 'decimo' || queryTabRaw === '13'
      ? 'decimo'
      : queryTabRaw === 'trct' || queryTabRaw === 'rescisao'
        ? 'trct'
        : 'ferias';

  // Core Remote Data States
  const [activeTab, setActiveTab] = useState<ProvisionsTabKey>(initialTab);
  const [selectedUnitId, setSelectedUnitId] = useState<string | null>(null);
  const [overview, setOverview] = useState<HrModule360OverviewData | null>(null);
  const [vacations, setVacations] = useState<HrVacationRecord[]>([]);
  const [simulations, setSimulations] = useState<HrTerminationSimulationRecord[]>([]);
  const [attendanceEvents, setAttendanceEvents] = useState<HrAttendanceEvent[]>([]);
  const [payrollEntries, setPayrollEntries] = useState<HrPayrollEntry[]>([]);

  const [loading, setLoading] = useState<boolean>(true);
  const [savingVacation, setSavingVacation] = useState<boolean>(false);
  const [savingTrct, setSavingTrct] = useState<boolean>(false);
  const [showTerminated, setShowTerminated] = useState<boolean>(false);
  const [toast, setToast] = useState<ToastBanner | null>(null);

  // =========================================================================
  // Tab A States — Férias CLT (Arts. 129–145)
  // =========================================================================
  const [vacationSearch, setVacationSearch] = useState<string>('');
  const [vacationFilter, setVacationFilter] = useState<VacationFilterKey>('all');
  const [vacProfileId, setVacProfileId] = useState<string>(queryProfileId);
  const [vacEditingRecordId, setVacEditingRecordId] = useState<string | null>(null);
  const [vacAcquisitiveStart, setVacAcquisitiveStart] = useState<string>(() =>
    addDaysIsoSimple(todayIsoLocal(), -365)
  );
  const [vacAcquisitiveEnd, setVacAcquisitiveEnd] = useState<string>(() =>
    addDaysIsoSimple(todayIsoLocal(), -1)
  );
  const [vacConcessiveStart, setVacConcessiveStart] = useState<string>(() =>
    todayIsoLocal()
  );
  const [vacConcessiveEnd, setVacConcessiveEnd] = useState<string>(() =>
    addDaysIsoSimple(todayIsoLocal(), 364)
  );
  const [vacBaseSalary, setVacBaseSalary] = useState<number>(2200);
  const [vacVariableAvg, setVacVariableAvg] = useState<number>(0);
  const [vacDependents, setVacDependents] = useState<number>(0);
  const [vacAbsences, setVacAbsences] = useState<number>(0);
  const [vacSellAbono, setVacSellAbono] = useState<boolean>(false);
  const [vacAbonoDays, setVacAbonoDays] = useState<number>(0);
  const [vacSplitCount, setVacSplitCount] = useState<1 | 2 | 3>(1);
  const [vacPeriod1Days, setVacPeriod1Days] = useState<number>(30);
  const [vacPeriod2Days, setVacPeriod2Days] = useState<number>(0);
  const [vacPeriod3Days, setVacPeriod3Days] = useState<number>(0);
  const [vacActiveInstallment, setVacActiveInstallment] = useState<1 | 2 | 3>(1);
  const [vacEnjoymentStart, setVacEnjoymentStart] = useState<string>(() =>
    addDaysIsoSimple(todayIsoLocal(), 35)
  );
  const [vacStatus, setVacStatus] = useState<HrVacationStatus>('scheduled');
  const [vacNotes, setVacNotes] = useState<string>('');

  // =========================================================================
  // Tab B States — 13º Salário (1ª e 2ª Parcelas + Avos)
  // =========================================================================
  const [thirteenthYear, setThirteenthYear] = useState<number>(2026);
  const [thirteenthProjectFullYear, setThirteenthProjectFullYear] = useState<boolean>(true);
  const [thirteenthSearch, setThirteenthSearch] = useState<string>('');
  const [expanded13thProfileId, setExpanded13thProfileId] = useState<string | null>(
    queryProfileId || null
  );
  const [variable13thOverrides, setVariable13thOverrides] = useState<
    Record<string, Variable13thOverride>
  >({});

  // =========================================================================
  // Tab C States — Simulador de Rescisão TRCT
  // =========================================================================
  const [trctProfileId, setTrctProfileId] = useState<string>(queryProfileId || 'adhoc');
  const [trctEditingSimId, setTrctEditingSimId] = useState<string | null>(null);
  const [trctCollaboratorName, setTrctCollaboratorName] = useState<string>('Simulação Colaborador');
  const [trctModality, setTrctModality] = useState<TerminationModality>('sem_justa_causa');
  const [trctNoticeType, setTrctNoticeType] = useState<NoticePeriodType>('indenizado');
  const [trctHireDate, setTrctHireDate] = useState<string>(() =>
    addDaysIsoSimple(todayIsoLocal(), -420)
  );
  const [trctTerminationDate, setTrctTerminationDate] = useState<string>(() =>
    todayIsoLocal()
  );
  const [trctProbationEndDate, setTrctProbationEndDate] = useState<string>('');
  const [trctBaseSalary, setTrctBaseSalary] = useState<number>(2200);
  const [trctVariableAvg, setTrctVariableAvg] = useState<number>(0);
  const [trctFgtsBalance, setTrctFgtsBalance] = useState<number>(2464);
  const [trctDependents, setTrctDependents] = useState<number>(0);
  const [trctExpiredVacDays, setTrctExpiredVacDays] = useState<number>(0);
  const [trctDoubleVacDays, setTrctDoubleVacDays] = useState<number>(0);
  const [trctCycleAbsences, setTrctCycleAbsences] = useState<number>(0);
  const [trctMonthAbsences, setTrctMonthAbsences] = useState<number>(0);
  const [trctFirst13thPaid, setTrctFirst13thPaid] = useState<number>(0);
  const [trctAdvancesVales, setTrctAdvancesVales] = useState<number>(0);
  const [trctDiscountUnworkedNotice, setTrctDiscountUnworkedNotice] = useState<boolean>(true);
  const [trctApplyArt480, setTrctApplyArt480] = useState<boolean>(true);
  const [trctSaveStatus, setTrctSaveStatus] = useState<TerminationSimulationStatus>('simulated');
  const [showTrctAdvanced, setShowTrctAdvanced] = useState<boolean>(false);

  const showToast = useCallback(
    (type: ToastBanner['type'], message: string) => {
      const id = Date.now();
      setToast({ id, type, message });
      window.setTimeout(() => {
        setToast((prev) => (prev?.id === id ? null : prev));
      }, 5000);
    },
    []
  );

  // Derived Tenant & Collaborators
  const tenantName = useMemo(
    () => overview?.companyName || tenantInfo?.name || 'Estabelecimento SaaS',
    [overview?.companyName, tenantInfo?.name]
  );

  const pendingReadinessCount = useMemo(() => {
    if (!overview?.readiness) return 0;
    return (
      overview.readiness.missingEstablishmentItems.length +
      overview.readiness.missingCollaboratorItems.length
    );
  }, [overview?.readiness]);

  const allCollaborators = useMemo<HrCollaborator360[]>(
    () => overview?.collaborators || [],
    [overview?.collaborators]
  );

  const collaboratorsById = useMemo(() => {
    const map = new Map<string, HrCollaborator360>();
    for (const c of allCollaborators) map.set(c.id, c);
    return map;
  }, [allCollaborators]);

  const activeCollaborators = useMemo<HrCollaborator360[]>(
    () => allCollaborators.filter((c) => !isTerminatedCollaborator(c)),
    [allCollaborators]
  );

  const terminatedCollaborators = useMemo<HrCollaborator360[]>(
    () => allCollaborators.filter(isTerminatedCollaborator),
    [allCollaborators]
  );

  const terminatedProfileIds = useMemo(
    () => new Set(terminatedCollaborators.map((c) => c.id)),
    [terminatedCollaborators]
  );

  const targetedTerminatedCollab = useMemo(
    () =>
      queryProfileId
        ? terminatedCollaborators.find((c) => c.id === queryProfileId) || null
        : null,
    [queryProfileId, terminatedCollaborators]
  );

  const visibleCollaborators = useMemo<HrCollaborator360[]>(() => {
    return allCollaborators.filter((c) => {
      if (!isTerminatedCollaborator(c)) return true;
      if (showTerminated) return true;
      if (queryProfileId && c.id === queryProfileId) return true;
      return false;
    });
  }, [allCollaborators, showTerminated, queryProfileId]);

  const visibleProfileIds = useMemo(
    () => new Set(visibleCollaborators.map((c) => c.id)),
    [visibleCollaborators]
  );

  const visibleVacations = useMemo<HrVacationRecord[]>(() => {
    return vacations.filter((v) => {
      if (!v.profileId) return true;
      if (!terminatedProfileIds.has(v.profileId)) return true;
      return visibleProfileIds.has(v.profileId);
    });
  }, [vacations, terminatedProfileIds, visibleProfileIds]);

  const visibleSimulations = useMemo<HrTerminationSimulationRecord[]>(() => {
    return simulations.filter((sim) => {
      if (!sim.profileId) return true;
      if (!terminatedProfileIds.has(sim.profileId)) return true;
      return visibleProfileIds.has(sim.profileId);
    });
  }, [simulations, terminatedProfileIds, visibleProfileIds]);

  const fgtsRate = useMemo(
    () => overview?.settings?.fgtsRate ?? 0.08,
    [overview?.settings?.fgtsRate]
  );

  const patronalInssRate = useMemo(
    () => overview?.settings?.patronalInssRate ?? 0,
    [overview?.settings?.patronalInssRate]
  );

  // Average variable earnings per collaborator from imported payroll entries (HE + Night + DSR)
  const importedVariableAveragesByProfile = useMemo(() => {
    const map = new Map<
      string,
      { overtime: number; night: number; dsr: number; total: number; months: number }
    >();
    const grouped = new Map<
      string,
      Array<{ overtime: number; night: number; dsr: number }>
    >();
    for (const entry of payrollEntries) {
      if (!entry.profileId) continue;
      const list = grouped.get(entry.profileId) || [];
      list.push({
        overtime: (Number(entry.overtimeCents) || 0) / 100,
        night: (Number(entry.nightShiftCents) || 0) / 100,
        dsr: (Number(entry.dsrCents) || 0) / 100
      });
      grouped.set(entry.profileId, list);
    }
    for (const [pid, items] of grouped.entries()) {
      const count = items.length || 1;
      const overtime = Math.round((items.reduce((a, b) => a + b.overtime, 0) / count) * 100) / 100;
      const night = Math.round((items.reduce((a, b) => a + b.night, 0) / count) * 100) / 100;
      const dsr = Math.round((items.reduce((a, b) => a + b.dsr, 0) / count) * 100) / 100;
      map.set(pid, {
        overtime,
        night,
        dsr,
        total: Math.round((overtime + night + dsr) * 100) / 100,
        months: count
      });
    }
    return map;
  }, [payrollEntries]);

  // Unjustified absences from hr_attendance_events indexed by profile
  const unjustifiedAbsenceDatesByProfile = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const ev of attendanceEvents) {
      if (ev.eventType !== 'absence_unjustified' || ev.status === 'rejected') continue;
      const d = String(ev.workDate || '').slice(0, 10);
      if (!d) continue;
      const list = map.get(ev.profileId) || [];
      if (!list.includes(d)) list.push(d);
      map.set(ev.profileId, list);
    }
    return map;
  }, [attendanceEvents]);

  // Build Collaborator Vacation Rows (Tab A)
  const collaboratorVacationRows = useMemo<CollaboratorVacationRow[]>(() => {
    const todayIso = todayIsoLocal();
    const vacAsRecords = vacations as unknown as Array<
      Partial<HrVacationRecord> & Record<string, unknown>
    >;

    return visibleCollaborators.map((collab) => {
      const effectiveBaseSalary = Number(collab.baseSalary) > 0 ? Number(collab.baseSalary) : 0;
      const hasHireDate = Boolean(
        collab.hireDate && /^\d{4}-\d{2}-\d{2}/.test(String(collab.hireDate).trim())
      );

      if (!hasHireDate) {
        return {
          collaborator: collab,
          effectiveBaseSalary,
          hasHireDate: false,
          periods: [],
          focusCycle: null,
          attendanceAbsencesInFocusCycle: 0,
          accruedFinancialProvision: 0
        };
      }

      const periods = buildCollaboratorVacationPeriods(
        asEngineRecord(collab),
        vacAsRecords,
        todayIso
      );

      // Pick the oldest open/vested cycle with remaining days, or the current accruing cycle
      const openVested = periods.find(
        (p) => p.isVested && p.status !== 'completed' && p.remainingDays > 0
      );
      const focusCycle = openVested || periods[periods.length - 1] || null;

      const absDates = unjustifiedAbsenceDatesByProfile.get(collab.id) || [];
      const attendanceAbsencesInFocusCycle = focusCycle
        ? absDates.filter(
            (d) => d >= focusCycle.acquisitiveStart && d <= focusCycle.acquisitiveEnd
          ).length
        : 0;

      // Financial provision across all uncompleted cycles (vested + proportional accruing + 1/3 + FGTS)
      const varAvg = importedVariableAveragesByProfile.get(collab.id)?.total || 0;
      const remBase = effectiveBaseSalary + varAvg;
      let accruedFinancialProvision = 0;
      for (const cycle of periods) {
        if (cycle.status === 'completed') continue;
        if (cycle.isVested && cycle.remainingDays > 0) {
          const baseVal = (remBase / 30) * cycle.remainingDays;
          const withThird = baseVal + baseVal / 3;
          const multiplier = cycle.isExpiredDouble ? 2 : 1;
          accruedFinancialProvision += withThird * multiplier * (1 + fgtsRate);
        } else if (!cycle.isVested && cycle.accruedAvos > 0) {
          const factor = cycle.entitledDays / 30;
          const propVal = remBase * factor * (cycle.accruedAvos / 12);
          const withThird = propVal + propVal / 3;
          accruedFinancialProvision += withThird * (1 + fgtsRate);
        }
      }

      return {
        collaborator: collab,
        effectiveBaseSalary,
        hasHireDate: true,
        periods,
        focusCycle,
        attendanceAbsencesInFocusCycle,
        accruedFinancialProvision: Math.round(accruedFinancialProvision * 100) / 100
      };
    });
  }, [
    visibleCollaborators,
    vacations,
    unjustifiedAbsenceDatesByProfile,
    importedVariableAveragesByProfile,
    fgtsRate
  ]);

  const vacationKpis = useMemo(() => {
    let availableCollaboratorsCount = 0;
    let availableTotalDays = 0;
    let doubleRiskCount = 0;
    let expiredDoubleCount = 0;
    let missingHireDateCount = 0;
    let totalFinancialProvision = 0;

    const kpiRows = showTerminated
      ? collaboratorVacationRows
      : collaboratorVacationRows.filter(
          (r) => !isTerminatedCollaborator(r.collaborator)
        );

    for (const row of kpiRows) {
      if (!row.hasHireDate) {
        missingHireDateCount += 1;
        continue;
      }
      totalFinancialProvision += row.accruedFinancialProvision;

      const vestedOpen = row.periods.filter(
        (p) => p.isVested && p.status !== 'completed' && p.remainingDays > 0
      );
      if (vestedOpen.length > 0) {
        availableCollaboratorsCount += 1;
        availableTotalDays += vestedOpen.reduce((acc, p) => acc + p.remainingDays, 0);
      }

      const riskCycles = row.periods.filter(
        (p) => p.status !== 'completed' && p.doublePayAlertLevel !== 'none'
      );
      if (riskCycles.length > 0) {
        doubleRiskCount += riskCycles.length;
        expiredDoubleCount += riskCycles.filter((p) => p.isExpiredDouble).length;
      }
    }

    const kpiVacationsSource = showTerminated
      ? visibleVacations
      : vacations.filter(
          (v) => !v.profileId || !terminatedProfileIds.has(v.profileId)
        );

    const scheduledOrEnjoyingRecords = kpiVacationsSource.filter(
      (v) => v.status === 'scheduled' || v.status === 'enjoying'
    );

    return {
      availableCollaboratorsCount,
      availableTotalDays,
      doubleRiskCount,
      expiredDoubleCount,
      missingHireDateCount,
      scheduledCount: scheduledOrEnjoyingRecords.length,
      totalFinancialProvision: Math.round(totalFinancialProvision * 100) / 100
    };
  }, [
    collaboratorVacationRows,
    vacations,
    visibleVacations,
    terminatedProfileIds,
    showTerminated
  ]);

  const filteredVacationRows = useMemo(() => {
    const q = vacationSearch.trim().toLowerCase();
    return collaboratorVacationRows.filter((row) => {
      if (q) {
        const hay = `${row.collaborator.name} ${row.collaborator.cargoName || row.collaborator.role || ''} ${row.collaborator.sectorName || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      if (vacationFilter === 'missing_hire') return !row.hasHireDate;
      if (vacationFilter === 'available') {
        return row.periods.some(
          (p) => p.isVested && p.status !== 'completed' && p.remainingDays > 0
        );
      }
      if (vacationFilter === 'double_risk') {
        return row.periods.some(
          (p) => p.status !== 'completed' && p.doublePayAlertLevel !== 'none'
        );
      }
      if (vacationFilter === 'scheduled') {
        return vacations.some(
          (v) =>
            v.profileId === row.collaborator.id &&
            (v.status === 'scheduled' || v.status === 'enjoying')
        );
      }
      return true;
    });
  }, [collaboratorVacationRows, vacationSearch, vacationFilter, vacations]);

  // Vacation Split & Payout live calculation
  const vacEntitledDays = useMemo(
    () => getVacationEntitledDaysByAbsences(vacAbsences),
    [vacAbsences]
  );

  const vacMaxAbonoDays = useMemo(
    () => Math.floor(vacEntitledDays / 3),
    [vacEntitledDays]
  );

  const effectiveSoldAbonoDays = useMemo(
    () => (vacSellAbono ? Math.min(vacAbonoDays, vacMaxAbonoDays) : 0),
    [vacSellAbono, vacAbonoDays, vacMaxAbonoDays]
  );

  const currentSplitPeriods = useMemo<number[]>(() => {
    if (vacSplitCount === 1) return [vacPeriod1Days];
    if (vacSplitCount === 2) return [vacPeriod1Days, vacPeriod2Days];
    return [vacPeriod1Days, vacPeriod2Days, vacPeriod3Days];
  }, [vacSplitCount, vacPeriod1Days, vacPeriod2Days, vacPeriod3Days]);

  const vacSplitValidation = useMemo(
    () =>
      validateVacationSplit({
        entitledDays: vacEntitledDays,
        splitPeriods: currentSplitPeriods,
        soldAbonoDays: effectiveSoldAbonoDays,
        startDates: vacEnjoymentStart ? [vacEnjoymentStart] : [],
        closedWeekdays: overview?.settings?.closedWeekdays || [],
        fixedDsrWeekday: overview?.settings?.fixedDsrWeekday || null
      }),
    [
      vacEntitledDays,
      currentSplitPeriods,
      effectiveSoldAbonoDays,
      vacEnjoymentStart,
      overview?.settings?.closedWeekdays,
      overview?.settings?.fixedDsrWeekday
    ]
  );

  const activeInstallmentEnjoyedDays = useMemo(() => {
    if (vacSplitCount === 1) return vacPeriod1Days;
    if (vacActiveInstallment === 1) return vacPeriod1Days;
    if (vacActiveInstallment === 2) return vacPeriod2Days;
    return vacPeriod3Days;
  }, [
    vacSplitCount,
    vacActiveInstallment,
    vacPeriod1Days,
    vacPeriod2Days,
    vacPeriod3Days
  ]);

  const vacPayoutPreview = useMemo<VacationPayoutBreakdown>(() => {
    const abonoOnThisInstallment =
      vacActiveInstallment === 1 ? effectiveSoldAbonoDays : 0;
    return calculateVacationPayout({
      baseSalary: vacBaseSalary,
      variableAverage12m: vacVariableAvg,
      unjustifiedAbsences: vacAbsences,
      enjoyedDays: activeInstallmentEnjoyedDays,
      soldAbonoDays: abonoOnThisInstallment,
      splitPeriods: currentSplitPeriods,
      enjoymentStart: vacEnjoymentStart || null,
      concessiveEnd: vacConcessiveEnd || null,
      dependentsCount: vacDependents,
      fgtsRate,
      patronalInssRate,
      closedWeekdays: overview?.settings?.closedWeekdays || [],
      fixedDsrWeekday: overview?.settings?.fixedDsrWeekday || null
    });
  }, [
    vacActiveInstallment,
    effectiveSoldAbonoDays,
    vacBaseSalary,
    vacVariableAvg,
    vacAbsences,
    activeInstallmentEnjoyedDays,
    currentSplitPeriods,
    vacEnjoymentStart,
    vacConcessiveEnd,
    vacDependents,
    fgtsRate,
    patronalInssRate,
    overview?.settings?.closedWeekdays,
    overview?.settings?.fixedDsrWeekday
  ]);

  // =========================================================================
  // Tab B Memos — 13º Salário Breakdown
  // =========================================================================
  const thirteenthRows = useMemo(() => {
    const todayIso = todayIsoLocal();
    const currentYear = Number(todayIso.slice(0, 4));
    const referenceDate =
      !thirteenthProjectFullYear && thirteenthYear === currentYear
        ? todayIso
        : `${thirteenthYear}-12-31`;

    return visibleCollaborators.map((collab) => {
      const baseSalary = Number(collab.baseSalary) > 0 ? Number(collab.baseSalary) : 0;
      const importedAvg = importedVariableAveragesByProfile.get(collab.id);
      const override = variable13thOverrides[collab.id];

      const variableOvertimeAverage =
        override?.overtime ?? importedAvg?.overtime ?? 0;
      const variableNightAverage =
        override?.night ?? importedAvg?.night ?? 0;
      const variableDsrAverage =
        override?.dsr ?? importedAvg?.dsr ?? 0;

      // Count unjustified absences per month in thirteenthYear
      const absDates = unjustifiedAbsenceDatesByProfile.get(collab.id) || [];
      const unjustifiedAbsencesByMonth: Record<number, number> = {};
      for (const iso of absDates) {
        if (iso.startsWith(`${thirteenthYear}-`)) {
          const m = Number(iso.slice(5, 7));
          if (m >= 1 && m <= 12) {
            unjustifiedAbsencesByMonth[m] = (unjustifiedAbsencesByMonth[m] || 0) + 1;
          }
        }
      }

      const projection: ThirteenthSalaryProjection = calculate13thSalaryProjection({
        baseSalary,
        referenceYear: thirteenthYear,
        hireDate: collab.hireDate || `${thirteenthYear}-01-01`,
        referenceDate,
        projectFullYear: thirteenthProjectFullYear,
        unjustifiedAbsencesByMonth,
        variableOvertimeAverage,
        variableNightAverage,
        variableDsrAverage,
        dependentsCount: collab.dependentsCount || 0,
        fgtsRate,
        patronalInssRate
      });

      return {
        collaborator: collab,
        hasHireDate: Boolean(collab.hireDate),
        hasSalary: baseSalary > 0,
        importedMonthsCount: importedAvg?.months || 0,
        projection
      };
    });
  }, [
    visibleCollaborators,
    thirteenthYear,
    thirteenthProjectFullYear,
    importedVariableAveragesByProfile,
    variable13thOverrides,
    unjustifiedAbsenceDatesByProfile,
    fgtsRate,
    patronalInssRate
  ]);

  const filteredThirteenthRows = useMemo(() => {
    const q = thirteenthSearch.trim().toLowerCase();
    if (!q) return thirteenthRows;
    return thirteenthRows.filter((r) => {
      const hay = `${r.collaborator.name} ${r.collaborator.cargoName || r.collaborator.role || ''} ${r.collaborator.sectorName || ''}`.toLowerCase();
      return hay.includes(q);
    });
  }, [thirteenthRows, thirteenthSearch]);

  const thirteenthCompanyTotals = useMemo(() => {
    let firstInstallmentTotal = 0;
    let secondInstallmentNetTotal = 0;
    let grossTotal = 0;
    let inssTotal = 0;
    let irrfTotal = 0;
    let fgtsTotal = 0;
    let patronalInssTotal = 0;
    let employerCostTotal = 0;

    const kpiRows = showTerminated
      ? thirteenthRows
      : thirteenthRows.filter(
          (r) => !isTerminatedCollaborator(r.collaborator)
        );

    for (const r of kpiRows) {
      firstInstallmentTotal += r.projection.firstInstallmentGross;
      secondInstallmentNetTotal += r.projection.secondInstallmentNet;
      grossTotal += r.projection.grossTotalAmount;
      inssTotal += r.projection.inssExclusiveDiscount;
      irrfTotal += r.projection.irrfExclusiveDiscount;
      fgtsTotal += r.projection.totalEmployerFgts;
      patronalInssTotal += r.projection.totalEmployerPatronalInss;
      employerCostTotal += r.projection.totalEmployerCost;
    }

    return {
      firstInstallmentTotal: Math.round(firstInstallmentTotal * 100) / 100,
      secondInstallmentNetTotal: Math.round(secondInstallmentNetTotal * 100) / 100,
      grossTotal: Math.round(grossTotal * 100) / 100,
      inssTotal: Math.round(inssTotal * 100) / 100,
      irrfTotal: Math.round(irrfTotal * 100) / 100,
      fgtsTotal: Math.round(fgtsTotal * 100) / 100,
      patronalInssTotal: Math.round(patronalInssTotal * 100) / 100,
      employerCostTotal: Math.round(employerCostTotal * 100) / 100
    };
  }, [thirteenthRows, showTerminated]);

  // =========================================================================
  // Tab C Memos — Simulador de Rescisão TRCT
  // =========================================================================
  const isTrctNoticeApplicable = useMemo(
    () =>
      trctModality === 'sem_justa_causa' ||
      trctModality === 'acordo_mutuo' ||
      trctModality === 'pedido_demissao',
    [trctModality]
  );

  const isTrctExperienceModality = useMemo(
    () =>
      trctModality === 'termino_experiencia_prazo' ||
      trctModality === 'termino_experiencia_antecipado_empregador' ||
      trctModality === 'termino_experiencia_antecipado_empregado',
    [trctModality]
  );

  const estimatedFgtsHelperInfo = useMemo(() => {
    const months = estimateCompletedMonthsBetween(trctHireDate, trctTerminationDate);
    const monthlyBase = Math.max(0, Number(trctBaseSalary) || 0) + Math.max(0, Number(trctVariableAvg) || 0);
    const estimated = Math.round(fgtsRate * months * monthlyBase * 100) / 100;
    return { months, monthlyBase, estimated };
  }, [trctHireDate, trctTerminationDate, trctBaseSalary, trctVariableAvg, fgtsRate]);

  const trctCalculation = useMemo<{
    breakdown: TerminationTrctBreakdown | null;
    error: string | null;
  }>(() => {
    try {
      const breakdown = simulateTerminationTrct({
        profileId: trctProfileId !== 'adhoc' ? trctProfileId : null,
        collaboratorName: trctCollaboratorName || 'Colaborador',
        modality: trctModality,
        noticeType: isTrctNoticeApplicable ? trctNoticeType : 'nao_aplicavel',
        hireDate: trctHireDate,
        terminationDate: trctTerminationDate,
        probationEndDate: trctProbationEndDate || null,
        applyArt480Indemnity: trctApplyArt480,
        discountUnworkedNoticeOnResignation: trctDiscountUnworkedNotice,
        baseSalary: trctBaseSalary,
        variableAverageMonthly: trctVariableAvg,
        fgtsBalance: trctFgtsBalance,
        dependentsCount: trctDependents,
        unjustifiedAbsencesTerminationMonth: trctMonthAbsences,
        unjustifiedAbsencesCurrentVacationCycle: trctCycleAbsences,
        expiredVacationDaysPending: trctExpiredVacDays,
        doubleExpiredVacationDays: trctDoubleVacDays,
        firstInstallment13thAlreadyPaid: trctFirst13thPaid,
        advancesOrValesDiscount: trctAdvancesVales,
        fgtsRate
      });
      return { breakdown, error: null };
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      return { breakdown: null, error: msg };
    }
  }, [
    trctProfileId,
    trctCollaboratorName,
    trctModality,
    isTrctNoticeApplicable,
    trctNoticeType,
    trctHireDate,
    trctTerminationDate,
    trctProbationEndDate,
    trctApplyArt480,
    trctDiscountUnworkedNotice,
    trctBaseSalary,
    trctVariableAvg,
    trctFgtsBalance,
    trctDependents,
    trctMonthAbsences,
    trctCycleAbsences,
    trctExpiredVacDays,
    trctDoubleVacDays,
    trctFirst13thPaid,
    trctAdvancesVales,
    fgtsRate
  ]);

  // =========================================================================
  // Callbacks & Hydration Helpers
  // =========================================================================
  const populateVacationPlannerForCollaborator = useCallback(
    (
      collab: HrCollaborator360,
      cycle: VacationEntitlementSummary | null,
      attendanceAbsencesCount = 0
    ) => {
      setVacEditingRecordId(null);
      setVacProfileId(collab.id);
      setVacBaseSalary(Number(collab.baseSalary) > 0 ? Number(collab.baseSalary) : 0);
      setVacVariableAvg(importedVariableAveragesByProfile.get(collab.id)?.total || 0);
      setVacDependents(collab.dependentsCount || 0);

      if (cycle) {
        setVacAcquisitiveStart(cycle.acquisitiveStart);
        setVacAcquisitiveEnd(cycle.acquisitiveEnd);
        setVacConcessiveStart(cycle.concessiveStart);
        setVacConcessiveEnd(cycle.concessiveEnd);
        const effAbs = Math.max(cycle.unjustifiedAbsences, attendanceAbsencesCount);
        setVacAbsences(effAbs);
        const entitled = getVacationEntitledDaysByAbsences(effAbs);
        const rem = cycle.remainingDays > 0 ? cycle.remainingDays : entitled;
        setVacSellAbono(false);
        setVacAbonoDays(0);
        setVacSplitCount(1);
        setVacPeriod1Days(rem);
        setVacPeriod2Days(0);
        setVacPeriod3Days(0);
        setVacActiveInstallment(1);
      } else {
        const today = todayIsoLocal();
        setVacAcquisitiveStart(addDaysIsoSimple(today, -365));
        setVacAcquisitiveEnd(addDaysIsoSimple(today, -1));
        setVacConcessiveStart(today);
        setVacConcessiveEnd(addDaysIsoSimple(today, 364));
        setVacAbsences(attendanceAbsencesCount);
        const entitled = getVacationEntitledDaysByAbsences(attendanceAbsencesCount);
        setVacSellAbono(false);
        setVacAbonoDays(0);
        setVacSplitCount(1);
        setVacPeriod1Days(entitled);
        setVacPeriod2Days(0);
        setVacPeriod3Days(0);
        setVacActiveInstallment(1);
      }
      setVacStatus('scheduled');
      setVacNotes('');
    },
    [importedVariableAveragesByProfile]
  );

  const populateTrctForCollaborator = useCallback(
    (
      collab: HrCollaborator360,
      allVacations: HrVacationRecord[],
      allAttendance: HrAttendanceEvent[]
    ) => {
      setTrctEditingSimId(null);
      setTrctProfileId(collab.id);
      setTrctCollaboratorName(collab.name);
      const termIso = trctTerminationDate || todayIsoLocal();
      const hireIso = collab.hireDate
        ? String(collab.hireDate).slice(0, 10)
        : addDaysIsoSimple(termIso, -365);
      setTrctHireDate(hireIso);
      setTrctProbationEndDate(collab.probationEndsAt ? String(collab.probationEndsAt).slice(0, 10) : '');

      const salary = Number(collab.baseSalary) > 0 ? Number(collab.baseSalary) : 0;
      const varAvg = importedVariableAveragesByProfile.get(collab.id)?.total || 0;
      setTrctBaseSalary(salary);
      setTrctVariableAvg(varAvg);
      setTrctDependents(collab.dependentsCount || 0);

      // Auto-estimate FGTS balance (8% * months * (salary + varAvg))
      const months = estimateCompletedMonthsBetween(hireIso, termIso);
      setTrctFgtsBalance(Math.round(fgtsRate * months * (salary + varAvg) * 100) / 100);

      // Compute accrued/expired vacation days from buildCollaboratorVacationPeriods
      if (collab.hireDate) {
        const periods = buildCollaboratorVacationPeriods(
          asEngineRecord(collab),
          allVacations as unknown as Array<Partial<HrVacationRecord> & Record<string, unknown>>,
          termIso
        );
        const vestedPending = periods.filter(
          (p) => p.isVested && p.status !== 'completed' && p.remainingDays > 0
        );
        const expiredDays = vestedPending.reduce((acc, p) => acc + p.remainingDays, 0);
        const doubleDays = vestedPending
          .filter((p) => p.isExpiredDouble)
          .reduce((acc, p) => acc + p.remainingDays, 0);
        const currentAccruing = periods.find((p) => !p.isVested);

        setTrctExpiredVacDays(expiredDays);
        setTrctDoubleVacDays(doubleDays);
        setTrctCycleAbsences(currentAccruing?.unjustifiedAbsences || 0);
      } else {
        setTrctExpiredVacDays(0);
        setTrctDoubleVacDays(0);
        setTrctCycleAbsences(0);
      }

      // Count unjustified absences in termination month
      const termYm = termIso.slice(0, 7);
      const monthAbs = allAttendance.filter(
        (ev) =>
          ev.profileId === collab.id &&
          ev.eventType === 'absence_unjustified' &&
          ev.status !== 'rejected' &&
          String(ev.workDate || '').startsWith(termYm)
      ).length;
      setTrctMonthAbsences(monthAbs);
    },
    [trctTerminationDate, importedVariableAveragesByProfile, fgtsRate]
  );

  const loadAllProvisionsData = useCallback(
    async (unitOverride?: string | null) => {
      if (!activeTenantId) {
        setLoading(false);
        return;
      }
      setLoading(true);
      try {
        const [ov, vacList, simList, attList, payList] = await Promise.all([
          fetchHrModule360Overview(activeTenantId, unitOverride ?? selectedUnitId),
          fetchVacations(activeTenantId),
          fetchTerminationSimulations(activeTenantId),
          fetchAttendanceEvents(activeTenantId, { limit: 500 }),
          fetchPayrollEntries(activeTenantId)
        ]);

        setOverview(ov);
        setVacations(vacList);
        setSimulations(simList);
        setAttendanceEvents(attList);
        setPayrollEntries(payList);
        if (!selectedUnitId && ov.activeUnitId) {
          setSelectedUnitId(ov.activeUnitId);
        }
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        showToast('error', `Falha ao carregar provisões de RH: ${msg}`);
      } finally {
        setLoading(false);
      }
    },
    [activeTenantId, selectedUnitId, showToast]
  );

  useEffect(() => {
    void loadAllProvisionsData();
  }, [loadAllProvisionsData]);

  // Pre-select collaborator when overview finishes loading (from ?profileId or first active collaborator)
  useEffect(() => {
    if (!overview || visibleCollaborators.length === 0) return;

    const targetCollab =
      (queryProfileId && visibleCollaborators.find((c) => c.id === queryProfileId)) ||
      (!vacProfileId ? activeCollaborators[0] || visibleCollaborators[0] : null);

    if (targetCollab && (!vacProfileId || vacProfileId === queryProfileId)) {
      const row = collaboratorVacationRows.find(
        (r) => r.collaborator.id === targetCollab.id
      );
      populateVacationPlannerForCollaborator(
        targetCollab,
        row?.focusCycle || null,
        row?.attendanceAbsencesInFocusCycle || 0
      );
      if (queryProfileId && trctProfileId === queryProfileId) {
        populateTrctForCollaborator(targetCollab, vacations, attendanceEvents);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [overview, queryProfileId]);

  const handleSelectTab = (tab: ProvisionsTabKey) => {
    setActiveTab(tab);
    const next = new URLSearchParams(searchParams);
    next.set('tab', tab);
    setSearchParams(next, { replace: true });
  };

  // Rebalance vacation split days automatically when absences, abono, or split count changes
  const handleToggleSellAbono = (checked: boolean) => {
    setVacSellAbono(checked);
    const abono = checked ? vacMaxAbonoDays : 0;
    setVacAbonoDays(abono);
    const targetEnjoy = Math.max(0, vacEntitledDays - abono);
    if (vacSplitCount === 1) {
      setVacPeriod1Days(targetEnjoy);
      setVacPeriod2Days(0);
      setVacPeriod3Days(0);
    } else if (vacSplitCount === 2) {
      const p1 = Math.min(targetEnjoy, Math.max(14, targetEnjoy - 6));
      setVacPeriod1Days(p1);
      setVacPeriod2Days(Math.max(0, targetEnjoy - p1));
      setVacPeriod3Days(0);
    } else {
      const p1 = Math.min(targetEnjoy, 14);
      const rem = Math.max(0, targetEnjoy - p1);
      const p2 = Math.floor(rem / 2);
      setVacPeriod1Days(p1);
      setVacPeriod2Days(p2);
      setVacPeriod3Days(Math.max(0, rem - p2));
    }
  };

  const handleChangeSplitCount = (nextCount: 1 | 2 | 3) => {
    setVacSplitCount(nextCount);
    setVacActiveInstallment(1);
    const targetEnjoy = Math.max(0, vacEntitledDays - effectiveSoldAbonoDays);
    if (nextCount === 1) {
      setVacPeriod1Days(targetEnjoy);
      setVacPeriod2Days(0);
      setVacPeriod3Days(0);
    } else if (nextCount === 2) {
      const p1 = Math.max(14, targetEnjoy - 6);
      setVacPeriod1Days(Math.min(targetEnjoy, p1));
      setVacPeriod2Days(Math.max(0, targetEnjoy - Math.min(targetEnjoy, p1)));
      setVacPeriod3Days(0);
    } else {
      const p1 = Math.min(targetEnjoy, 14);
      const rem = Math.max(0, targetEnjoy - p1);
      const p2 = Math.max(5, Math.floor(rem / 2));
      setVacPeriod1Days(p1);
      setVacPeriod2Days(Math.min(rem, p2));
      setVacPeriod3Days(Math.max(0, rem - Math.min(rem, p2)));
    }
  };

  const handleAbsencesChange = (nextAbsences: number) => {
    const safe = Math.max(0, Math.trunc(nextAbsences || 0));
    setVacAbsences(safe);
    const entitled = getVacationEntitledDaysByAbsences(safe);
    const maxAb = Math.floor(entitled / 3);
    const abono = vacSellAbono ? Math.min(vacAbonoDays || maxAb, maxAb) : 0;
    setVacAbonoDays(abono);
    const targetEnjoy = Math.max(0, entitled - abono);
    if (vacSplitCount === 1) {
      setVacPeriod1Days(targetEnjoy);
    }
  };

  const handleSaveVacation = async () => {
    if (!activeTenantId) return;
    if (!vacProfileId) {
      showToast('error', 'Selecione um colaborador para gravar a programação/recibo de férias.');
      return;
    }
    if (!vacSplitValidation.valid) {
      showToast(
        'error',
        vacSplitValidation.errors[0] ||
          'Corrija as inconsistências de fracionamento/datas da CLT antes de salvar.'
      );
      return;
    }

    setSavingVacation(true);
    try {
      const saved = await upsertVacationRecord(activeTenantId, {
        id: vacEditingRecordId || undefined,
        unitId: selectedUnitId || overview?.activeUnitId || null,
        profileId: vacProfileId,
        acquisitiveStart: vacAcquisitiveStart,
        acquisitiveEnd: vacAcquisitiveEnd,
        concessiveStart: vacConcessiveStart,
        concessiveEnd: vacConcessiveEnd,
        unjustifiedAbsences: vacAbsences,
        entitledDays: vacPayoutPreview.entitledDays,
        enjoyedDays: vacPayoutPreview.enjoyedDays,
        soldAbonoDays:
          vacActiveInstallment === 1 ? effectiveSoldAbonoDays : 0,
        enjoymentStart: vacPayoutPreview.enjoymentStart,
        enjoymentEnd: vacPayoutPreview.enjoymentEnd,
        splitInstallment: vacActiveInstallment,
        status: vacStatus,
        baseSalarySnapshot: vacPayoutPreview.baseSalary,
        variableAverageSnapshot: vacPayoutPreview.variableAverage12m,
        grossVacationAmount: vacPayoutPreview.grossEnjoymentAmount,
        constitutionalThirdAmount: vacPayoutPreview.constitutionalThirdAmount,
        abonoAmount: vacPayoutPreview.abonoPecuniarioAmount,
        abonoThirdAmount: vacPayoutPreview.abonoConstitutionalThirdAmount,
        doublePenaltyAmount: vacPayoutPreview.doublePenaltyGrossAmount,
        inssDiscount: vacPayoutPreview.inssDiscount,
        irrfDiscount: vacPayoutPreview.irrfDiscount,
        netAmount: vacPayoutPreview.netEmployeePayout,
        fgtsAmount: vacPayoutPreview.employerFgtsAmount,
        paymentDueDate: vacPayoutPreview.paymentDueDate,
        paidAt: vacStatus === 'completed' ? new Date().toISOString() : null,
        notes: vacNotes.trim() || null,
        metadata: {
          splitCount: vacSplitCount,
          splitPeriods: currentSplitPeriods,
          irrfMethod: vacPayoutPreview.irrfMethod,
          totalEmployerCost: vacPayoutPreview.totalEmployerCost
        }
      });

      const refreshed = await fetchVacations(activeTenantId);
      setVacations(refreshed);
      setVacEditingRecordId(saved.id);
      showToast(
        'success',
        `Férias (${saved.enjoyedDays}d${saved.soldAbonoDays > 0 ? ` + ${saved.soldAbonoDays}d abono` : ''}) salvas com sucesso!`
      );
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      showToast('error', `Erro ao salvar registro de férias: ${msg}`);
    } finally {
      setSavingVacation(false);
    }
  };

  const handleDeleteVacation = async (record: HrVacationRecord) => {
    if (!activeTenantId) return;
    if (
      typeof window !== 'undefined' &&
      !window.confirm(
        `Deseja excluir o registro de férias (${formatDateBr(record.enjoymentStart)} • ${record.enjoyedDays}d)?`
      )
    ) {
      return;
    }
    setSavingVacation(true);
    try {
      await deleteVacationRecord(activeTenantId, record.id);
      const refreshed = await fetchVacations(activeTenantId);
      setVacations(refreshed);
      if (vacEditingRecordId === record.id) {
        setVacEditingRecordId(null);
      }
      showToast('info', 'Registro de férias removido.');
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      showToast('error', `Erro ao excluir registro de férias: ${msg}`);
    } finally {
      setSavingVacation(false);
    }
  };

  const handleLoadExistingVacationRecord = (rec: HrVacationRecord) => {
    setVacEditingRecordId(rec.id);
    setVacProfileId(rec.profileId);
    setVacAcquisitiveStart(rec.acquisitiveStart);
    setVacAcquisitiveEnd(rec.acquisitiveEnd);
    setVacConcessiveStart(rec.concessiveStart);
    setVacConcessiveEnd(rec.concessiveEnd);
    setVacBaseSalary(rec.baseSalarySnapshot);
    setVacVariableAvg(rec.variableAverageSnapshot);
    setVacAbsences(rec.unjustifiedAbsences);
    setVacSellAbono(rec.soldAbonoDays > 0);
    setVacAbonoDays(rec.soldAbonoDays);

    const metaPeriods = Array.isArray(rec.metadata?.splitPeriods)
      ? (rec.metadata.splitPeriods as number[]).map((n) => Number(n) || 0)
      : [rec.enjoyedDays];
    const count = (Math.min(3, Math.max(1, metaPeriods.length)) as 1 | 2 | 3);
    setVacSplitCount(count);
    setVacPeriod1Days(metaPeriods[0] || rec.enjoyedDays);
    setVacPeriod2Days(metaPeriods[1] || 0);
    setVacPeriod3Days(metaPeriods[2] || 0);
    setVacActiveInstallment(rec.splitInstallment || 1);
    if (rec.enjoymentStart) setVacEnjoymentStart(rec.enjoymentStart.slice(0, 10));
    setVacStatus(rec.status);
    setVacNotes(rec.notes || '');
  };

  const handleSaveTrctSimulation = async () => {
    if (!activeTenantId || !trctCalculation.breakdown) return;
    setSavingTrct(true);
    try {
      const saved = await saveTerminationSimulation(activeTenantId, {
        id: trctEditingSimId || null,
        profileId: trctProfileId !== 'adhoc' ? trctProfileId : null,
        collaboratorName: trctCalculation.breakdown.collaboratorName,
        modality: trctCalculation.breakdown.modality,
        noticeType: trctCalculation.breakdown.noticeType,
        hireDate: trctCalculation.breakdown.hireDate,
        terminationDate: trctCalculation.breakdown.terminationDate,
        baseSalary: trctCalculation.breakdown.baseSalary,
        fgtsBalance: trctCalculation.breakdown.fgtsBalanceInformed,
        breakdown: trctCalculation.breakdown,
        status: trctSaveStatus
      });
      const refreshed = await fetchTerminationSimulations(activeTenantId);
      setSimulations(refreshed);
      setTrctEditingSimId(saved.id);
      showToast(
        'success',
        `Simulação TRCT de ${saved.collaboratorName} (${formatBrl(saved.netEmployeeTotal)} líquido) salva no histórico!`
      );
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      showToast('error', `Erro ao salvar simulação TRCT: ${msg}`);
    } finally {
      setSavingTrct(false);
    }
  };

  const handleReloadSavedSimulation = (sim: HrTerminationSimulationRecord) => {
    setTrctEditingSimId(sim.id);
    setTrctProfileId(sim.profileId || 'adhoc');
    setTrctCollaboratorName(sim.collaboratorName);
    setTrctModality(sim.modality);
    setTrctNoticeType(sim.noticeType);
    setTrctHireDate(sim.hireDate.slice(0, 10));
    setTrctTerminationDate(sim.terminationDate.slice(0, 10));
    setTrctBaseSalary(sim.baseSalary);
    setTrctVariableAvg(sim.breakdown?.variableAverageMonthly || 0);
    setTrctFgtsBalance(sim.fgtsBalance);
    setTrctSaveStatus(sim.status);
    showToast('info', `Simulação de ${sim.collaboratorName} carregada no painel.`);
  };

  const handleDeleteSimulation = async (sim: HrTerminationSimulationRecord) => {
    if (!activeTenantId) return;
    if (
      typeof window !== 'undefined' &&
      !window.confirm(`Excluir simulação TRCT de ${sim.collaboratorName}?`)
    ) {
      return;
    }
    setSavingTrct(true);
    try {
      await deleteTerminationSimulation(activeTenantId, sim.id);
      const refreshed = await fetchTerminationSimulations(activeTenantId);
      setSimulations(refreshed);
      if (trctEditingSimId === sim.id) {
        setTrctEditingSimId(null);
      }
      showToast('info', 'Simulação TRCT excluída do histórico.');
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      showToast('error', `Erro ao excluir simulação TRCT: ${msg}`);
    } finally {
      setSavingTrct(false);
    }
  };

  const selectedVacCollaborator = useMemo(
    () => visibleCollaborators.find((c) => c.id === vacProfileId) || null,
    [visibleCollaborators, vacProfileId]
  );

  return (
    <div className="h-full w-full overflow-y-auto bg-slate-50 dark:bg-[#0b141a] text-slate-900 dark:text-white">
      <div className="max-w-[1600px] mx-auto px-4 sm:px-6 lg:px-8 py-6 space-y-6">
        {/* Toast Feedback */}
        {toast && (
          <div
            className={`fixed bottom-5 right-5 z-50 max-w-md px-4 py-3 rounded-2xl border shadow-2xl backdrop-blur-md flex items-center gap-3 text-xs font-bold transition-all ${
              toast.type === 'error'
                ? 'bg-rose-950/90 border-rose-500/50 text-rose-200'
                : toast.type === 'info'
                  ? 'bg-slate-900/90 border-indigo-500/50 text-indigo-200'
                  : 'bg-emerald-950/90 border-emerald-500/50 text-emerald-200'
            }`}
          >
            {toast.type === 'error' ? (
              <AlertTriangle size={16} className="text-rose-400 shrink-0" />
            ) : (
              <CheckCircle2 size={16} className="text-emerald-400 shrink-0" />
            )}
            <span className="flex-1 leading-relaxed">{toast.message}</span>
            <button
              type="button"
              onClick={() => setToast(null)}
              className="opacity-70 hover:opacity-100"
            >
              <X size={14} />
            </button>
          </div>
        )}

        {/* Shared Standalone RH Header Navigation */}
        <RhModuleHeaderNav
          active="provisoes"
          tenantName={tenantName}
          readinessScorePercent={overview?.readiness?.scorePercent ?? null}
          pendingCount={pendingReadinessCount}
          onOpenParameterization={() => navigate('/rh/configuracoes')}
        />

        {/* Hero & Sub-Tabs Bar */}
        <div className="p-5 sm:p-6 rounded-3xl bg-white dark:bg-[#111b21] border border-slate-200 dark:border-white/10 shadow-sm space-y-5">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="flex items-start gap-3.5">
              {outletCtx?.setShowMainSidebar && (
                <button
                  type="button"
                  onClick={() =>
                    outletCtx.setShowMainSidebar!(!outletCtx.showMainSidebar)
                  }
                  className="lg:hidden p-2.5 rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#182229] text-slate-600 dark:text-slate-300"
                >
                  <Menu size={18} />
                </button>
              )}

              <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-emerald-500 via-teal-600 to-indigo-600 flex items-center justify-center text-white shadow-lg shadow-emerald-600/20 shrink-0">
                <Scale size={24} />
              </div>

              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h1 className="text-xl sm:text-2xl font-extrabold tracking-tight">
                    Férias, 13º Salário & Simulador de Rescisão (TRCT)
                  </h1>
                  <span className="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30">
                    Tabelas CLT & INSS/IRRF 2026
                  </span>
                </div>
                <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400 mt-1 max-w-3xl">
                  Motor determinístico de provisões trabalhistas: controle de ciclos aquisitivos/concessivos e risco de dobra (Arts. 129–145 CLT), 13º salário com avos e médias variáveis, e simulação exata de desligamento nas 7 modalidades legais + Lei 12.506/2011.
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                onClick={() => setShowTerminated((prev) => !prev)}
                className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold border transition ${
                  showTerminated
                    ? 'bg-amber-500/15 border-amber-500/50 text-amber-700 dark:text-amber-300 shadow-sm'
                    : 'bg-slate-50 dark:bg-[#182229] border-slate-200 dark:border-white/10 text-slate-600 dark:text-slate-300 hover:border-amber-500/40'
                }`}
                title="Exibir ou ocultar colaboradores desligados nas tabelas, seletores e histórico"
              >
                <Users
                  size={14}
                  className={showTerminated ? 'text-amber-500' : 'text-slate-400'}
                />
                <span>
                  Mostrar Desligados / Histórico ({terminatedCollaborators.length})
                </span>
                {showTerminated && (
                  <span className="px-1.5 py-0.5 rounded-md bg-amber-500/20 text-[10px] font-extrabold">
                    Ativo
                  </span>
                )}
              </button>

              {!showTerminated && targetedTerminatedCollab && (
                <span className="px-3 py-1.5 rounded-xl text-[11px] font-bold bg-rose-500/10 text-rose-700 dark:text-rose-300 border border-rose-500/30">
                  Dossiê Histórico: {targetedTerminatedCollab.name} (Desligado)
                </span>
              )}

              {overview?.units && overview.units.length > 1 && (
                <select
                  value={selectedUnitId || ''}
                  onChange={(e) => {
                    const nextUnit = e.target.value || null;
                    setSelectedUnitId(nextUnit);
                    void loadAllProvisionsData(nextUnit);
                  }}
                  className="px-3 py-2 rounded-xl text-xs font-semibold bg-slate-50 dark:bg-[#182229] border border-slate-200 dark:border-white/10 text-slate-700 dark:text-slate-200"
                >
                  <option value="">Todas as Unidades</option>
                  {overview.units.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.name}
                    </option>
                  ))}
                </select>
              )}

              <button
                type="button"
                onClick={() => void loadAllProvisionsData()}
                disabled={loading}
                className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-bold border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#182229] hover:bg-slate-100 dark:hover:bg-white/10 text-slate-700 dark:text-slate-200 transition"
              >
                <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
                Atualizar Provisões
              </button>
            </div>
          </div>

          {/* 3 Rich Sub-Tabs */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5 pt-1">
            <button
              type="button"
              onClick={() => handleSelectTab('ferias')}
              className={`p-3.5 rounded-2xl border text-left transition-all flex items-center gap-3 ${
                activeTab === 'ferias'
                  ? 'bg-gradient-to-r from-emerald-600/15 to-teal-600/10 border-emerald-500/50 shadow-sm'
                  : 'bg-slate-50/80 dark:bg-[#182229]/70 border-slate-200 dark:border-white/10 hover:border-emerald-500/30'
              }`}
            >
              <div
                className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${
                  activeTab === 'ferias'
                    ? 'bg-emerald-600 text-white'
                    : 'bg-slate-200/70 dark:bg-white/5 text-slate-600 dark:text-slate-300'
                }`}
              >
                <Sun size={19} />
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs sm:text-sm font-extrabold truncate">
                    Gestão de Férias CLT
                  </span>
                  {vacationKpis.doubleRiskCount > 0 && (
                    <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-rose-500/20 text-rose-600 dark:text-rose-300">
                      {vacationKpis.doubleRiskCount} alerta(s)
                    </span>
                  )}
                </div>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                  Arts. 129–145 • Ciclos, Fracionamento 3x, Abono 1/3 & Recibo
                </p>
              </div>
            </button>

            <button
              type="button"
              onClick={() => handleSelectTab('decimo')}
              className={`p-3.5 rounded-2xl border text-left transition-all flex items-center gap-3 ${
                activeTab === 'decimo'
                  ? 'bg-gradient-to-r from-indigo-600/15 to-blue-600/10 border-indigo-500/50 shadow-sm'
                  : 'bg-slate-50/80 dark:bg-[#182229]/70 border-slate-200 dark:border-white/10 hover:border-indigo-500/30'
              }`}
            >
              <div
                className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${
                  activeTab === 'decimo'
                    ? 'bg-indigo-600 text-white'
                    : 'bg-slate-200/70 dark:bg-white/5 text-slate-600 dark:text-slate-300'
                }`}
              >
                <Calendar size={19} />
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs sm:text-sm font-extrabold truncate">
                    13º Salário & Avos
                  </span>
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-indigo-500/15 text-indigo-600 dark:text-indigo-300">
                    {thirteenthYear}
                  </span>
                </div>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                  1ª Parc. (30/Nov) • 2ª Parc. (20/Dez) • Médias HE & Noturno
                </p>
              </div>
            </button>

            <button
              type="button"
              onClick={() => handleSelectTab('trct')}
              className={`p-3.5 rounded-2xl border text-left transition-all flex items-center gap-3 ${
                activeTab === 'trct'
                  ? 'bg-gradient-to-r from-amber-500/15 to-rose-500/10 border-amber-500/50 shadow-sm'
                  : 'bg-slate-50/80 dark:bg-[#182229]/70 border-slate-200 dark:border-white/10 hover:border-amber-500/30'
              }`}
            >
              <div
                className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${
                  activeTab === 'trct'
                    ? 'bg-amber-600 text-white'
                    : 'bg-slate-200/70 dark:bg-white/5 text-slate-600 dark:text-slate-300'
                }`}
              >
                <Calculator size={19} />
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs sm:text-sm font-extrabold truncate">
                    Simulador de Rescisão (TRCT)
                  </span>
                  {visibleSimulations.length > 0 && (
                    <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-500/15 text-amber-700 dark:text-amber-300">
                      {visibleSimulations.length} salva(s)
                    </span>
                  )}
                </div>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                  &ldquo;Quanto vou pagar se desligar?&rdquo; • 7 Modalidades + Multa FGTS
                </p>
              </div>
            </button>
          </div>
        </div>

        {/* ===================================================================
            TAB A — GESTÃO DE FÉRIAS CLT (Arts. 129–145)
           =================================================================== */}
        {activeTab === 'ferias' && (
          <div className="space-y-6">
            {/* Overview KPI Cards */}
            <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
              <div className="p-5 rounded-3xl bg-white dark:bg-[#111b21] border border-slate-200 dark:border-white/10 shadow-sm">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold uppercase tracking-wider text-slate-400">
                    Férias Disponíveis
                  </span>
                  <div className="w-9 h-9 rounded-xl bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 flex items-center justify-center">
                    <Users size={18} />
                  </div>
                </div>
                <div className="mt-3 text-2xl font-black">
                  {vacationKpis.availableCollaboratorsCount}{' '}
                  <span className="text-sm font-semibold text-slate-400">
                    colab. ({vacationKpis.availableTotalDays}d)
                  </span>
                </div>
                <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                  Período aquisitivo completo (12m) pronto para programação
                </p>
              </div>

              <div className="p-5 rounded-3xl bg-white dark:bg-[#111b21] border border-slate-200 dark:border-white/10 shadow-sm">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold uppercase tracking-wider text-slate-400">
                    Alerta Risco de Dobra
                  </span>
                  <div
                    className={`w-9 h-9 rounded-xl flex items-center justify-center ${
                      vacationKpis.doubleRiskCount > 0
                        ? 'bg-rose-500/15 text-rose-600 dark:text-rose-400'
                        : 'bg-slate-500/10 text-slate-400'
                    }`}
                  >
                    <AlertTriangle size={18} />
                  </div>
                </div>
                <div className="mt-3 text-2xl font-black">
                  {vacationKpis.doubleRiskCount}{' '}
                  <span className="text-sm font-semibold text-slate-400">
                    ciclo(s) (90d/60d/45d)
                  </span>
                </div>
                <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                  {vacationKpis.expiredDoubleCount > 0
                    ? `${vacationKpis.expiredDoubleCount} ciclo(s) já vencido(s) com dobra Art. 137!`
                    : 'Zero férias vencidas em dobro (Art. 137 CLT)'}
                </p>
              </div>

              <div className="p-5 rounded-3xl bg-white dark:bg-[#111b21] border border-slate-200 dark:border-white/10 shadow-sm">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold uppercase tracking-wider text-slate-400">
                    Férias Programadas
                  </span>
                  <div className="w-9 h-9 rounded-xl bg-sky-500/15 text-sky-600 dark:text-sky-400 flex items-center justify-center">
                    <Calendar size={18} />
                  </div>
                </div>
                <div className="mt-3 text-2xl font-black">
                  {vacationKpis.scheduledCount}{' '}
                  <span className="text-sm font-semibold text-slate-400">
                    período(s) ativo(s)
                  </span>
                </div>
                <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                  Aviso prévio mínimo: 30d (Art. 135) • Pagto: 2d antes (Art. 145)
                </p>
              </div>

              <div className="p-5 rounded-3xl bg-white dark:bg-[#111b21] border border-slate-200 dark:border-white/10 shadow-sm">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold uppercase tracking-wider text-slate-400">
                    Provisão Férias + 1/3
                  </span>
                  <div className="w-9 h-9 rounded-xl bg-indigo-500/15 text-indigo-600 dark:text-indigo-400 flex items-center justify-center">
                    <Wallet size={18} />
                  </div>
                </div>
                <div className="mt-3 text-2xl font-black text-emerald-600 dark:text-emerald-400">
                  {formatBrl(vacationKpis.totalFinancialProvision)}
                </div>
                <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                  Vencidas + proporcionais acumuladas + 1/3 constitucional + FGTS
                </p>
              </div>
            </div>

            {/* Missing Hire Date Callout if any */}
            {vacationKpis.missingHireDateCount > 0 && (
              <div className="p-4 rounded-2xl bg-amber-500/10 border border-amber-500/30 flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-3">
                  <AlertTriangle size={20} className="text-amber-500 shrink-0" />
                  <div className="text-xs sm:text-sm">
                    <span className="font-extrabold text-amber-800 dark:text-amber-200">
                      {vacationKpis.missingHireDateCount} colaborador(es) ativo(s) sem Data de Admissão informada:
                    </span>{' '}
                    <span className="text-amber-700 dark:text-amber-300/90">
                      preencha a admissão em Colaboradores 360º para gerar automaticamente os ciclos aquisitivos, concessivos e alertas de dobra.
                    </span>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => navigate('/rh/colaboradores')}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold bg-amber-500 hover:bg-amber-400 text-slate-950 transition"
                >
                  Completar Admissões em Colaboradores 360º
                  <ArrowUpRight size={14} />
                </button>
              </div>
            )}

            {/* Main Grid: Left Table of Cycles + Right Vacation Receipt Calculator */}
            <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
              {/* Per-Collaborator Acquisitive & Concessive Periods Table */}
              <div className="xl:col-span-7 p-5 sm:p-6 rounded-3xl bg-white dark:bg-[#111b21] border border-slate-200 dark:border-white/10 shadow-sm space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="text-base sm:text-lg font-extrabold">
                      Quadro de Períodos Aquisitivos & Concessivos
                    </h2>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      Clique em &ldquo;Programar / Recibo&rdquo; para simular fracionamento, abono 1/3 e impostos 2026
                    </p>
                  </div>
                </div>

                {/* Filters & Search */}
                <div className="flex flex-wrap items-center gap-2">
                  <div className="relative flex-1 min-w-[200px]">
                    <Search
                      size={14}
                      className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400"
                    />
                    <input
                      type="text"
                      value={vacationSearch}
                      onChange={(e) => setVacationSearch(e.target.value)}
                      placeholder="Buscar colaborador, cargo ou setor..."
                      className="w-full pl-8 pr-3 py-2 rounded-xl text-xs bg-slate-50 dark:bg-[#182229] border border-slate-200 dark:border-white/10 focus:outline-none focus:border-emerald-500"
                    />
                  </div>

                  {(
                    [
                      { key: 'all', label: 'Todos' },
                      { key: 'available', label: 'Disponíveis' },
                      { key: 'double_risk', label: 'Risco Dobra' },
                      { key: 'scheduled', label: 'Programadas' },
                      { key: 'missing_hire', label: 'Sem Admissão' }
                    ] as Array<{ key: VacationFilterKey; label: string }>
                  ).map((f) => (
                    <button
                      key={f.key}
                      type="button"
                      onClick={() => setVacationFilter(f.key)}
                      className={`px-3 py-1.5 rounded-xl text-xs font-bold border transition ${
                        vacationFilter === f.key
                          ? 'bg-emerald-600 text-white border-emerald-500'
                          : 'bg-slate-50 dark:bg-[#182229] border-slate-200 dark:border-white/10 text-slate-600 dark:text-slate-300 hover:border-emerald-500/40'
                      }`}
                    >
                      {f.label}
                    </button>
                  ))}
                </div>

                {/* Table */}
                <div className="overflow-x-auto rounded-2xl border border-slate-200 dark:border-white/10">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="bg-slate-50 dark:bg-[#182229] text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-white/10">
                        <th className="py-3 px-3.5 font-bold">Colaborador</th>
                        <th className="py-3 px-3.5 font-bold">Período Aquisitivo / Concessivo</th>
                        <th className="py-3 px-3.5 font-bold">Direito (Art. 130)</th>
                        <th className="py-3 px-3.5 font-bold">Status / Risco Dobra</th>
                        <th className="py-3 px-3.5 font-bold text-right">Ação</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200/70 dark:divide-white/5">
                      {filteredVacationRows.length === 0 ? (
                        <tr>
                          <td
                            colSpan={5}
                            className="py-8 text-center text-slate-400 font-medium"
                          >
                            Nenhum colaborador encontrado para este filtro.
                          </td>
                        </tr>
                      ) : (
                        filteredVacationRows.map((row) => {
                          const { collaborator, focusCycle, hasHireDate } = row;
                          const isSelected = vacProfileId === collaborator.id;
                          const badge = focusCycle
                            ? getVacationAlertBadge(focusCycle)
                            : null;

                          return (
                            <tr
                              key={collaborator.id}
                              className={`transition ${
                                isSelected
                                  ? 'bg-emerald-500/10 dark:bg-emerald-500/10'
                                  : 'hover:bg-slate-50/80 dark:hover:bg-white/[0.02]'
                              }`}
                            >
                              <td className="py-3 px-3.5 align-top">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span className="font-bold text-slate-900 dark:text-white">
                                    {collaborator.name}
                                  </span>
                                  {isTerminatedCollaborator(collaborator) && (
                                    <span className="px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-rose-500/15 text-rose-600 dark:text-rose-300 border border-rose-500/30">
                                      Desligado
                                    </span>
                                  )}
                                </div>
                                <div className="text-[11px] text-slate-500 dark:text-slate-400">
                                  {collaborator.cargoName || collaborator.role || 'Colaborador'}
                                  {collaborator.sectorName ? ` • ${collaborator.sectorName}` : ''}
                                  {collaborator.slotCode ? ` (#${collaborator.slotCode})` : ''}
                                </div>
                                <div className="text-[11px] font-semibold text-emerald-600 dark:text-emerald-400 mt-0.5">
                                  {row.effectiveBaseSalary > 0
                                    ? formatBrl(row.effectiveBaseSalary)
                                    : 'Salário pendente'}
                                </div>
                              </td>

                              <td className="py-3 px-3.5 align-top">
                                {!hasHireDate ? (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      navigate(
                                        `/rh/colaboradores?profileId=${encodeURIComponent(collaborator.id)}`
                                      )
                                    }
                                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl text-[11px] font-bold bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/35 hover:bg-amber-500/25 transition"
                                  >
                                    <AlertTriangle size={13} />
                                    Informar Data de Admissão em Colaboradores 360º
                                    <ArrowUpRight size={12} />
                                  </button>
                                ) : focusCycle ? (
                                  <div className="space-y-0.5">
                                    <div className="font-semibold text-slate-800 dark:text-slate-200">
                                      Aq.: {formatDateBr(focusCycle.acquisitiveStart)} –{' '}
                                      {formatDateBr(focusCycle.acquisitiveEnd)}
                                    </div>
                                    <div className="text-[11px] text-slate-500 dark:text-slate-400">
                                      Conc.: {formatDateBr(focusCycle.concessiveStart)} –{' '}
                                      {formatDateBr(focusCycle.concessiveEnd)}
                                    </div>
                                    <div className="text-[10px] text-slate-400">
                                      Aviso até {formatDateBr(focusCycle.noticeDeadlineDate)} •{' '}
                                      {row.periods.length} ciclo(s)
                                    </div>
                                  </div>
                                ) : (
                                  <span className="text-slate-400">—</span>
                                )}
                              </td>

                              <td className="py-3 px-3.5 align-top">
                                {focusCycle ? (
                                  <div className="space-y-0.5">
                                    <div className="font-bold">
                                      {focusCycle.remainingDays}d saldo{' '}
                                      <span className="text-slate-400 font-normal">
                                        / {focusCycle.entitledDays}d
                                      </span>
                                    </div>
                                    <div className="text-[11px] text-slate-500 dark:text-slate-400">
                                      Faltas ciclo:{' '}
                                      {Math.max(
                                        focusCycle.unjustifiedAbsences,
                                        row.attendanceAbsencesInFocusCycle
                                      )}
                                    </div>
                                    {(focusCycle.enjoyedDays > 0 ||
                                      focusCycle.soldAbonoDays > 0) && (
                                      <div className="text-[10px] text-sky-600 dark:text-sky-400 font-semibold">
                                        {focusCycle.enjoyedDays}d gozo
                                        {focusCycle.soldAbonoDays > 0
                                          ? ` + ${focusCycle.soldAbonoDays}d abono`
                                          : ''}
                                      </div>
                                    )}
                                  </div>
                                ) : (
                                  <span className="text-slate-400">Admissão pendente</span>
                                )}
                              </td>

                              <td className="py-3 px-3.5 align-top">
                                {badge ? (
                                  <div className="space-y-1">
                                    <span
                                      className={`inline-flex items-center px-2.5 py-1 rounded-full text-[10px] font-extrabold border ${badge.classes}`}
                                    >
                                      {badge.label}
                                    </span>
                                    <div className="text-[11px] text-slate-500 dark:text-slate-400">
                                      Provisão: {formatBrl(row.accruedFinancialProvision)}
                                    </div>
                                  </div>
                                ) : (
                                  <span className="text-[11px] text-amber-600 dark:text-amber-400 font-semibold">
                                    Aguardando admissão
                                  </span>
                                )}
                              </td>

                              <td className="py-3 px-3.5 align-top text-right">
                                <button
                                  type="button"
                                  onClick={() =>
                                    populateVacationPlannerForCollaborator(
                                      collaborator,
                                      focusCycle,
                                      row.attendanceAbsencesInFocusCycle
                                    )
                                  }
                                  className={`px-3 py-1.5 rounded-xl text-xs font-bold transition ${
                                    isSelected
                                      ? 'bg-emerald-600 text-white shadow-sm'
                                      : 'bg-slate-100 dark:bg-[#182229] hover:bg-emerald-600 hover:text-white text-slate-700 dark:text-slate-200'
                                  }`}
                                >
                                  Programar / Recibo
                                </button>
                              </td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>

                {/* Saved Scheduled / Completed Vacation Records */}
                <div className="pt-3 space-y-2.5">
                  <div className="flex items-center justify-between">
                    <h3 className="text-xs font-extrabold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                      Registros de Férias Salvos ({visibleVacations.length})
                    </h3>
                  </div>

                  {visibleVacations.length === 0 ? (
                    <div className="p-4 rounded-2xl bg-slate-50 dark:bg-[#182229] border border-dashed border-slate-200 dark:border-white/10 text-xs text-slate-500 dark:text-slate-400 text-center">
                      Nenhuma programação ou recibo de férias gravado ainda. Utilize a calculadora ao lado para agendar.
                    </div>
                  ) : (
                    <div className="space-y-2 max-h-72 overflow-y-auto pr-1">
                      {visibleVacations.map((rec) => {
                        const recCollab = rec.profileId
                          ? collaboratorsById.get(rec.profileId)
                          : undefined;
                        const collabName =
                          rec.collaboratorName ||
                          recCollab?.name ||
                          'Colaborador';
                        const isRecTerminated = Boolean(
                          recCollab && isTerminatedCollaborator(recCollab)
                        );
                        return (
                          <div
                            key={rec.id}
                            className="p-3 rounded-2xl bg-slate-50 dark:bg-[#182229] border border-slate-200 dark:border-white/10 flex flex-wrap items-center justify-between gap-3 text-xs"
                          >
                            <div>
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="font-extrabold">{collabName}</span>
                                {isRecTerminated && (
                                  <span className="px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-rose-500/15 text-rose-600 dark:text-rose-300 border border-rose-500/30">
                                    Desligado
                                  </span>
                                )}
                                <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-indigo-500/15 text-indigo-600 dark:text-indigo-300">
                                  {rec.splitInstallment}º Período • {rec.enjoyedDays}d gozo
                                  {rec.soldAbonoDays > 0 ? ` + ${rec.soldAbonoDays}d abono` : ''}
                                </span>
                                <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/15 text-emerald-700 dark:text-emerald-300">
                                  {rec.status === 'completed'
                                    ? 'Concluída/Paga'
                                    : rec.status === 'enjoying'
                                      ? 'Em Gozo'
                                      : 'Programada'}
                                </span>
                              </div>
                              <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                                Gozo: {formatDateBr(rec.enjoymentStart)} até{' '}
                                {formatDateBr(rec.enjoymentEnd)} • Pagto até{' '}
                                {formatDateBr(rec.paymentDueDate)} • Líquido:{' '}
                                <strong className="text-emerald-600 dark:text-emerald-400">
                                  {formatBrl(rec.netAmount)}
                                </strong>
                              </div>
                            </div>

                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => handleLoadExistingVacationRecord(rec)}
                                className="px-2.5 py-1.5 rounded-lg text-[11px] font-bold bg-white dark:bg-[#111b21] border border-slate-200 dark:border-white/10 hover:border-emerald-500"
                              >
                                Editar
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleDeleteVacation(rec)}
                                disabled={savingVacation}
                                className="p-1.5 rounded-lg text-rose-500 hover:bg-rose-500/10"
                                title="Excluir registro de férias"
                              >
                                <Trash2 size={14} />
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>

              {/* Right Column: Programador & Calculadora de Recibo de Férias */}
              <div className="xl:col-span-5 p-5 sm:p-6 rounded-3xl bg-white dark:bg-[#111b21] border border-slate-200 dark:border-white/10 shadow-sm space-y-4">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <span className="text-[11px] font-extrabold uppercase tracking-wider text-emerald-600 dark:text-emerald-400">
                      Programador & Calculadora CLT 2026
                    </span>
                    <h2 className="text-base sm:text-lg font-extrabold mt-0.5">
                      Recibo de Férias, Fracionamento & Abono 1/3
                    </h2>
                  </div>
                  {vacEditingRecordId && (
                    <button
                      type="button"
                      onClick={() => setVacEditingRecordId(null)}
                      className="px-2.5 py-1 rounded-lg text-[11px] font-bold bg-slate-100 dark:bg-[#182229] text-slate-600 dark:text-slate-300"
                    >
                      + Novo Período
                    </button>
                  )}
                </div>

                {/* Collaborator & Cycle Selector */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="sm:col-span-2">
                    <label className="block text-[11px] font-bold text-slate-500 dark:text-slate-400 mb-1">
                      Colaborador
                    </label>
                    <select
                      value={vacProfileId}
                      onChange={(e) => {
                        const pid = e.target.value;
                        const found = visibleCollaborators.find((c) => c.id === pid);
                        if (found) {
                          const row = collaboratorVacationRows.find(
                            (r) => r.collaborator.id === pid
                          );
                          populateVacationPlannerForCollaborator(
                            found,
                            row?.focusCycle || null,
                            row?.attendanceAbsencesInFocusCycle || 0
                          );
                        } else {
                          setVacProfileId(pid);
                        }
                      }}
                      className="w-full px-3 py-2 rounded-xl text-xs font-semibold bg-slate-50 dark:bg-[#182229] border border-slate-200 dark:border-white/10"
                    >
                      <option value="">Selecione um colaborador...</option>
                      {visibleCollaborators.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name} {c.cargoName ? `(${c.cargoName})` : ''}{' '}
                          {isTerminatedCollaborator(c) ? '— [Desligado]' : ''}{' '}
                          {!c.hireDate ? '— [Sem Admissão]' : ''}
                        </option>
                      ))}
                    </select>
                    {selectedVacCollaborator && !selectedVacCollaborator.hireDate && (
                      <div className="mt-1.5 flex items-center justify-between gap-2 text-[11px] text-amber-600 dark:text-amber-300">
                        <span>Admissão ausente na ficha 360º (usando ciclo simulado abaixo).</span>
                        <button
                          type="button"
                          onClick={() =>
                            navigate(
                              `/rh/colaboradores?profileId=${encodeURIComponent(selectedVacCollaborator.id)}`
                            )
                          }
                          className="underline font-bold"
                        >
                          Informar Admissão
                        </button>
                      </div>
                    )}
                  </div>

                  <div>
                    <label className="block text-[11px] font-bold text-slate-500 dark:text-slate-400 mb-1">
                      Início Aquisitivo
                    </label>
                    <input
                      type="date"
                      value={vacAcquisitiveStart}
                      onChange={(e) => setVacAcquisitiveStart(e.target.value)}
                      className="w-full px-3 py-2 rounded-xl text-xs bg-slate-50 dark:bg-[#182229] border border-slate-200 dark:border-white/10"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-bold text-slate-500 dark:text-slate-400 mb-1">
                      Fim Concessivo (Limite Dobra)
                    </label>
                    <input
                      type="date"
                      value={vacConcessiveEnd}
                      onChange={(e) => setVacConcessiveEnd(e.target.value)}
                      className="w-full px-3 py-2 rounded-xl text-xs bg-slate-50 dark:bg-[#182229] border border-slate-200 dark:border-white/10"
                    />
                  </div>

                  <div>
                    <label className="block text-[11px] font-bold text-slate-500 dark:text-slate-400 mb-1">
                      Salário Base (R$)
                    </label>
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      value={vacBaseSalary}
                      onChange={(e) => setVacBaseSalary(Number(e.target.value) || 0)}
                      className="w-full px-3 py-2 rounded-xl text-xs font-bold bg-slate-50 dark:bg-[#182229] border border-slate-200 dark:border-white/10"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-bold text-slate-500 dark:text-slate-400 mb-1">
                      Média Variáveis 12m (HE/Not./DSR)
                    </label>
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      value={vacVariableAvg}
                      onChange={(e) => setVacVariableAvg(Number(e.target.value) || 0)}
                      className="w-full px-3 py-2 rounded-xl text-xs bg-slate-50 dark:bg-[#182229] border border-slate-200 dark:border-white/10"
                    />
                  </div>

                  <div>
                    <label className="block text-[11px] font-bold text-slate-500 dark:text-slate-400 mb-1">
                      Faltas Injustificadas (Art. 130)
                    </label>
                    <input
                      type="number"
                      min="0"
                      max="60"
                      value={vacAbsences}
                      onChange={(e) => handleAbsencesChange(Number(e.target.value))}
                      className="w-full px-3 py-2 rounded-xl text-xs font-bold bg-slate-50 dark:bg-[#182229] border border-slate-200 dark:border-white/10"
                    />
                    <span className="block text-[10px] text-emerald-600 dark:text-emerald-400 font-semibold mt-0.5">
                      Direito apurado: {vacEntitledDays} dias corridos
                    </span>
                  </div>

                  <div>
                    <label className="block text-[11px] font-bold text-slate-500 dark:text-slate-400 mb-1">
                      Dependentes IRRF (R$ 189,59)
                    </label>
                    <input
                      type="number"
                      min="0"
                      max="20"
                      value={vacDependents}
                      onChange={(e) =>
                        setVacDependents(Math.max(0, Math.trunc(Number(e.target.value) || 0)))
                      }
                      className="w-full px-3 py-2 rounded-xl text-xs bg-slate-50 dark:bg-[#182229] border border-slate-200 dark:border-white/10"
                    />
                  </div>
                </div>

                {/* Abono Pecuniário Art. 143 */}
                <div className="p-3.5 rounded-2xl bg-slate-50 dark:bg-[#182229] border border-slate-200 dark:border-white/10 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <label className="flex items-center gap-2 text-xs font-bold cursor-pointer">
                      <input
                        type="checkbox"
                        checked={vacSellAbono}
                        onChange={(e) => handleToggleSellAbono(e.target.checked)}
                        className="rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
                      />
                      <span>
                        Abono Pecuniário — Vender até 1/3 (Art. 143 CLT)
                      </span>
                    </label>
                    <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/15 text-emerald-700 dark:text-emerald-300">
                      Isento INSS/IRRF
                    </span>
                  </div>
                  {vacSellAbono && (
                    <div className="flex items-center gap-3">
                      <span className="text-[11px] text-slate-500 dark:text-slate-400">
                        Dias vendidos (máx. {vacMaxAbonoDays}d):
                      </span>
                      <input
                        type="number"
                        min="1"
                        max={vacMaxAbonoDays}
                        value={vacAbonoDays}
                        onChange={(e) => {
                          const d = Math.max(0, Math.trunc(Number(e.target.value) || 0));
                          setVacAbonoDays(d);
                          if (vacSplitCount === 1) {
                            setVacPeriod1Days(Math.max(0, vacEntitledDays - d));
                          }
                        }}
                        className="w-20 px-2.5 py-1 rounded-lg text-xs font-bold bg-white dark:bg-[#111b21] border border-slate-200 dark:border-white/10"
                      />
                    </div>
                  )}
                </div>

                {/* Fracionamento até 3 períodos (Art. 134 §1º) */}
                <div className="p-3.5 rounded-2xl bg-slate-50 dark:bg-[#182229] border border-slate-200 dark:border-white/10 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-bold">
                      Fracionamento (Art. 134 §1º: 1 período ≥14d e demais ≥5d)
                    </span>
                    <div className="inline-flex rounded-xl overflow-hidden border border-slate-200 dark:border-white/10">
                      {([1, 2, 3] as Array<1 | 2 | 3>).map((cnt) => (
                        <button
                          key={cnt}
                          type="button"
                          onClick={() => handleChangeSplitCount(cnt)}
                          className={`px-2.5 py-1 text-[11px] font-bold ${
                            vacSplitCount === cnt
                              ? 'bg-emerald-600 text-white'
                              : 'bg-white dark:bg-[#111b21] text-slate-600 dark:text-slate-300'
                          }`}
                        >
                          {cnt}x
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="grid grid-cols-3 gap-2">
                    <div>
                      <label className="block text-[10px] font-bold text-slate-500 mb-1">
                        1º Período (dias)
                      </label>
                      <input
                        type="number"
                        min="0"
                        max="30"
                        value={vacPeriod1Days}
                        onChange={(e) => setVacPeriod1Days(Number(e.target.value) || 0)}
                        className="w-full px-2.5 py-1.5 rounded-lg text-xs font-bold bg-white dark:bg-[#111b21] border border-slate-200 dark:border-white/10"
                      />
                    </div>
                    {vacSplitCount >= 2 && (
                      <div>
                        <label className="block text-[10px] font-bold text-slate-500 mb-1">
                          2º Período (dias)
                        </label>
                        <input
                          type="number"
                          min="0"
                          max="30"
                          value={vacPeriod2Days}
                          onChange={(e) => setVacPeriod2Days(Number(e.target.value) || 0)}
                          className="w-full px-2.5 py-1.5 rounded-lg text-xs font-bold bg-white dark:bg-[#111b21] border border-slate-200 dark:border-white/10"
                        />
                      </div>
                    )}
                    {vacSplitCount === 3 && (
                      <div>
                        <label className="block text-[10px] font-bold text-slate-500 mb-1">
                          3º Período (dias)
                        </label>
                        <input
                          type="number"
                          min="0"
                          max="30"
                          value={vacPeriod3Days}
                          onChange={(e) => setVacPeriod3Days(Number(e.target.value) || 0)}
                          className="w-full px-2.5 py-1.5 rounded-lg text-xs font-bold bg-white dark:bg-[#111b21] border border-slate-200 dark:border-white/10"
                        />
                      </div>
                    )}
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    {vacSplitCount > 1 && (
                      <div>
                        <label className="block text-[10px] font-bold text-slate-500 mb-1">
                          Recibo da Parcela
                        </label>
                        <select
                          value={vacActiveInstallment}
                          onChange={(e) =>
                            setVacActiveInstallment(Number(e.target.value) as 1 | 2 | 3)
                          }
                          className="w-full px-2.5 py-1.5 rounded-lg text-xs font-bold bg-white dark:bg-[#111b21] border border-slate-200 dark:border-white/10"
                        >
                          <option value={1}>1º Período ({vacPeriod1Days}d)</option>
                          <option value={2}>2º Período ({vacPeriod2Days}d)</option>
                          {vacSplitCount === 3 && (
                            <option value={3}>3º Período ({vacPeriod3Days}d)</option>
                          )}
                        </select>
                      </div>
                    )}
                    <div>
                      <label className="block text-[10px] font-bold text-slate-500 mb-1">
                        Início do Gozo
                      </label>
                      <input
                        type="date"
                        value={vacEnjoymentStart}
                        onChange={(e) => setVacEnjoymentStart(e.target.value)}
                        className="w-full px-2.5 py-1.5 rounded-lg text-xs font-bold bg-white dark:bg-[#111b21] border border-slate-200 dark:border-white/10"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] font-bold text-slate-500 mb-1">
                        Status
                      </label>
                      <select
                        value={vacStatus}
                        onChange={(e) => setVacStatus(e.target.value as HrVacationStatus)}
                        className="w-full px-2.5 py-1.5 rounded-lg text-xs font-bold bg-white dark:bg-[#111b21] border border-slate-200 dark:border-white/10"
                      >
                        <option value="scheduled">Programada</option>
                        <option value="enjoying">Em Gozo</option>
                        <option value="completed">Concluída / Paga</option>
                      </select>
                    </div>
                  </div>

                  {/* Validation Result Callout */}
                  {vacSplitValidation.valid ? (
                    <div className="p-2.5 rounded-xl bg-emerald-500/10 border border-emerald-500/30 flex items-center gap-2 text-[11px] font-semibold text-emerald-700 dark:text-emerald-300">
                      <CheckCircle2 size={14} className="shrink-0" />
                      <span>
                        Conformidade CLT validada (Arts. 130, 134 §1º/§3º e 143). Fim do gozo:{' '}
                        <strong>{formatDateBr(vacPayoutPreview.enjoymentEnd)}</strong> • Pagto até{' '}
                        <strong>{formatDateBr(vacPayoutPreview.paymentDueDate)}</strong>.
                      </span>
                    </div>
                  ) : (
                    <div className="p-2.5 rounded-xl bg-rose-500/10 border border-rose-500/30 space-y-1 text-[11px] font-semibold text-rose-700 dark:text-rose-300">
                      {vacSplitValidation.errors.map((err, i) => (
                        <div key={i} className="flex items-start gap-1.5">
                          <AlertTriangle size={13} className="shrink-0 mt-0.5" />
                          <span>{err}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Live Receipt Breakdown */}
                <div className="p-4 rounded-2xl bg-gradient-to-br from-slate-900 to-slate-800 text-white space-y-2.5 border border-white/10">
                  <div className="flex items-center justify-between border-b border-white/10 pb-2">
                    <span className="text-xs font-extrabold uppercase tracking-wider text-emerald-400">
                      Demonstrativo do Recibo de Férias
                    </span>
                    <span className="text-[11px] text-slate-300">
                      IRRF:{' '}
                      {vacPayoutPreview.irrfMethod === 'simplified'
                        ? 'Simplificado (R$ 607,20)'
                        : 'Deduções Legais'}
                    </span>
                  </div>

                  <div className="space-y-1.5 text-xs">
                    <div className="flex justify-between">
                      <span className="text-slate-300">
                        Férias Gozadas ({vacPayoutPreview.enjoyedDays} dias)
                      </span>
                      <span className="font-bold">
                        {formatBrl(vacPayoutPreview.grossEnjoymentAmount)}
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-slate-300">1/3 Constitucional sobre Gozo</span>
                      <span className="font-bold">
                        {formatBrl(vacPayoutPreview.constitutionalThirdAmount)}
                      </span>
                    </div>
                    {vacPayoutPreview.soldAbonoDays > 0 && (
                      <>
                        <div className="flex justify-between text-emerald-300">
                          <span>
                            Abono Pecuniário ({vacPayoutPreview.soldAbonoDays}d — Isento)
                          </span>
                          <span className="font-bold">
                            {formatBrl(vacPayoutPreview.abonoPecuniarioAmount)}
                          </span>
                        </div>
                        <div className="flex justify-between text-emerald-300">
                          <span>1/3 Constitucional Abono (Isento)</span>
                          <span className="font-bold">
                            {formatBrl(vacPayoutPreview.abonoConstitutionalThirdAmount)}
                          </span>
                        </div>
                      </>
                    )}
                    {vacPayoutPreview.doublePenaltyGrossAmount > 0 && (
                      <div className="flex justify-between text-amber-300">
                        <span>
                          Indenização Dobra Art. 137 ({vacPayoutPreview.doublePayDays}d + 1/3)
                        </span>
                        <span className="font-bold">
                          {formatBrl(vacPayoutPreview.doublePenaltyGrossAmount)}
                        </span>
                      </div>
                    )}

                    <div className="flex justify-between pt-1 border-t border-white/10 text-rose-300">
                      <span>(-) INSS Progressivo 2026</span>
                      <span>- {formatBrl(vacPayoutPreview.inssDiscount)}</span>
                    </div>
                    <div className="flex justify-between text-rose-300">
                      <span>(-) IRRF 2026</span>
                      <span>- {formatBrl(vacPayoutPreview.irrfDiscount)}</span>
                    </div>

                    <div className="flex justify-between items-center pt-2 border-t border-white/15 text-sm font-black">
                      <span className="text-emerald-400">Líquido ao Colaborador</span>
                      <span className="text-lg text-emerald-400">
                        {formatBrl(vacPayoutPreview.netEmployeePayout)}
                      </span>
                    </div>
                    <div className="flex justify-between text-[11px] text-slate-400 pt-1">
                      <span>
                        FGTS Empresa (8%): {formatBrl(vacPayoutPreview.employerFgtsAmount)}
                      </span>
                      <span className="font-bold text-slate-200">
                        Custo Empresa: {formatBrl(vacPayoutPreview.totalEmployerCost)}
                      </span>
                    </div>
                  </div>
                </div>

                <div>
                  <input
                    type="text"
                    value={vacNotes}
                    onChange={(e) => setVacNotes(e.target.value)}
                    placeholder="Observações opcionais do aviso/recibo de férias..."
                    className="w-full px-3 py-2 rounded-xl text-xs bg-slate-50 dark:bg-[#182229] border border-slate-200 dark:border-white/10"
                  />
                </div>

                <button
                  type="button"
                  onClick={() => void handleSaveVacation()}
                  disabled={savingVacation || !vacProfileId}
                  className="w-full py-3 px-4 rounded-2xl bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 disabled:opacity-50 text-white text-xs sm:text-sm font-extrabold shadow-lg shadow-emerald-600/20 flex items-center justify-center gap-2 transition"
                >
                  <Save size={16} />
                  {savingVacation
                    ? 'Gravando Programação de Férias...'
                    : vacEditingRecordId
                      ? 'Atualizar Registro de Férias'
                      : 'Salvar Programação / Recibo de Férias'}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* ===================================================================
            TAB B — 13º SALÁRIO (1ª e 2ª Parcelas + Avos)
           =================================================================== */}
        {activeTab === 'decimo' && (
          <div className="space-y-6">
            {/* Year Selector & Controls */}
            <div className="p-4 sm:p-5 rounded-3xl bg-white dark:bg-[#111b21] border border-slate-200 dark:border-white/10 shadow-sm flex flex-wrap items-center justify-between gap-4">
              <div className="flex flex-wrap items-center gap-3">
                <div className="flex items-center gap-2">
                  <span className="text-xs font-bold text-slate-500 dark:text-slate-400">
                    Ano-Calendário:
                  </span>
                  <select
                    value={thirteenthYear}
                    onChange={(e) => setThirteenthYear(Number(e.target.value))}
                    className="px-3 py-2 rounded-xl text-xs font-extrabold bg-slate-50 dark:bg-[#182229] border border-slate-200 dark:border-white/10"
                  >
                    {[2025, 2026, 2027].map((yr) => (
                      <option key={yr} value={yr}>
                        Exercício {yr}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="inline-flex rounded-xl overflow-hidden border border-slate-200 dark:border-white/10">
                  <button
                    type="button"
                    onClick={() => setThirteenthProjectFullYear(true)}
                    className={`px-3 py-2 text-xs font-bold transition ${
                      thirteenthProjectFullYear
                        ? 'bg-indigo-600 text-white'
                        : 'bg-slate-50 dark:bg-[#182229] text-slate-600 dark:text-slate-300'
                    }`}
                  >
                    Projeção Ano Completo (até 31/Dez)
                  </button>
                  <button
                    type="button"
                    onClick={() => setThirteenthProjectFullYear(false)}
                    className={`px-3 py-2 text-xs font-bold transition ${
                      !thirteenthProjectFullYear
                        ? 'bg-indigo-600 text-white'
                        : 'bg-slate-50 dark:bg-[#182229] text-slate-600 dark:text-slate-300'
                    }`}
                  >
                    Avos Adquiridos até Hoje
                  </button>
                </div>
              </div>

              <div className="relative min-w-[240px]">
                <Search
                  size={14}
                  className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400"
                />
                <input
                  type="text"
                  value={thirteenthSearch}
                  onChange={(e) => setThirteenthSearch(e.target.value)}
                  placeholder="Filtrar colaborador no 13º..."
                  className="w-full pl-8 pr-3 py-2 rounded-xl text-xs bg-slate-50 dark:bg-[#182229] border border-slate-200 dark:border-white/10"
                />
              </div>
            </div>

            {/* Company Total Provision KPIs */}
            <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
              <div className="p-5 rounded-3xl bg-white dark:bg-[#111b21] border border-slate-200 dark:border-white/10 shadow-sm">
                <span className="text-xs font-bold uppercase tracking-wider text-slate-400">
                  1ª Parcela (até 30/Nov/{thirteenthYear})
                </span>
                <div className="mt-2 text-2xl font-black text-indigo-600 dark:text-indigo-400">
                  {formatBrl(thirteenthCompanyTotals.firstInstallmentTotal)}
                </div>
                <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                  50% bruto isento de retenções (Lei 4.749/65)
                </p>
              </div>

              <div className="p-5 rounded-3xl bg-white dark:bg-[#111b21] border border-slate-200 dark:border-white/10 shadow-sm">
                <span className="text-xs font-bold uppercase tracking-wider text-slate-400">
                  2ª Parcela Líquida (até 20/Dez/{thirteenthYear})
                </span>
                <div className="mt-2 text-2xl font-black text-emerald-600 dark:text-emerald-400">
                  {formatBrl(thirteenthCompanyTotals.secondInstallmentNetTotal)}
                </div>
                <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                  Saldo após 1ª parcela e descontos exclusivos INSS/IRRF
                </p>
              </div>

              <div className="p-5 rounded-3xl bg-white dark:bg-[#111b21] border border-slate-200 dark:border-white/10 shadow-sm">
                <span className="text-xs font-bold uppercase tracking-wider text-slate-400">
                  Tributos & FGTS (INSS / IRRF / FGTS)
                </span>
                <div className="mt-2 text-2xl font-black text-amber-600 dark:text-amber-400">
                  {formatBrl(
                    thirteenthCompanyTotals.inssTotal +
                      thirteenthCompanyTotals.irrfTotal +
                      thirteenthCompanyTotals.fgtsTotal
                  )}
                </div>
                <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                  INSS: {formatBrl(thirteenthCompanyTotals.inssTotal)} • IRRF:{' '}
                  {formatBrl(thirteenthCompanyTotals.irrfTotal)} • FGTS 8%:{' '}
                  {formatBrl(thirteenthCompanyTotals.fgtsTotal)}
                </p>
              </div>

              <div className="p-5 rounded-3xl bg-white dark:bg-[#111b21] border border-slate-200 dark:border-white/10 shadow-sm">
                <span className="text-xs font-bold uppercase tracking-wider text-slate-400">
                  Custo Total Empregador (13º)
                </span>
                <div className="mt-2 text-2xl font-black">
                  {formatBrl(thirteenthCompanyTotals.employerCostTotal)}
                </div>
                <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                  Bruto 13º ({formatBrl(thirteenthCompanyTotals.grossTotal)}) + FGTS + Patronal
                </p>
              </div>
            </div>

            {/* Per-Collaborator 13th Breakdown Table */}
            <div className="p-5 sm:p-6 rounded-3xl bg-white dark:bg-[#111b21] border border-slate-200 dark:border-white/10 shadow-sm space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-base sm:text-lg font-extrabold">
                    Espelho Analítico do 13º Salário por Colaborador ({thirteenthYear})
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Regra legal: +1/12 avo a cada mês com ≥15 dias líquidos trabalhados (descontadas faltas injustificadas de Ponto & Frequência). Ajuste médias variáveis inline se desejar simular reflexo de Horas Extras + Noturno + DSR.
                  </p>
                </div>
              </div>

              <div className="overflow-x-auto rounded-2xl border border-slate-200 dark:border-white/10">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="bg-slate-50 dark:bg-[#182229] text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-white/10">
                      <th className="py-3 px-3.5 font-bold">Colaborador</th>
                      <th className="py-3 px-3.5 font-bold">Avos ({thirteenthYear})</th>
                      <th className="py-3 px-3.5 font-bold">Salário Base</th>
                      <th className="py-3 px-3.5 font-bold">Média HE + Not. + DSR</th>
                      <th className="py-3 px-3.5 font-bold">1ª Parc. (30/Nov)</th>
                      <th className="py-3 px-3.5 font-bold">INSS + IRRF (2ª)</th>
                      <th className="py-3 px-3.5 font-bold">2ª Parc. Líquida</th>
                      <th className="py-3 px-3.5 font-bold text-right">Custo Empresa</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200/70 dark:divide-white/5">
                    {filteredThirteenthRows.map((row) => {
                      const { collaborator, projection } = row;
                      const isExpanded = expanded13thProfileId === collaborator.id;
                      const currentOverride = variable13thOverrides[collaborator.id];

                      return (
                        <React.Fragment key={collaborator.id}>
                          <tr className="hover:bg-slate-50/80 dark:hover:bg-white/[0.02]">
                            <td className="py-3 px-3.5">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="font-bold text-slate-900 dark:text-white">
                                  {collaborator.name}
                                </span>
                                {isTerminatedCollaborator(collaborator) && (
                                  <span className="px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-rose-500/15 text-rose-600 dark:text-rose-300 border border-rose-500/30">
                                    Desligado
                                  </span>
                                )}
                              </div>
                              <div className="text-[11px] text-slate-500 dark:text-slate-400">
                                {collaborator.cargoName || collaborator.role || 'Colaborador'} •{' '}
                                {row.hasHireDate ? (
                                  `Adm.: ${formatDateBr(collaborator.hireDate)}`
                                ) : (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      navigate(
                                        `/rh/colaboradores?profileId=${encodeURIComponent(collaborator.id)}`
                                      )
                                    }
                                    className="text-amber-600 dark:text-amber-400 underline font-semibold"
                                  >
                                    Informar admissão
                                  </button>
                                )}
                              </div>
                            </td>

                            <td className="py-3 px-3.5">
                              <button
                                type="button"
                                onClick={() =>
                                  setExpanded13thProfileId(isExpanded ? null : collaborator.id)
                                }
                                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-extrabold bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 border border-indigo-500/30 hover:bg-indigo-500/25 transition"
                              >
                                {projection.eligibleAvos}/12 avos
                                {isExpanded ? (
                                  <ChevronUp size={12} />
                                ) : (
                                  <ChevronDown size={12} />
                                )}
                              </button>
                            </td>

                            <td className="py-3 px-3.5 font-semibold">
                              {row.hasSalary ? (
                                formatBrl(projection.baseSalary)
                              ) : (
                                <button
                                  type="button"
                                  onClick={() =>
                                    navigate(
                                      `/rh/colaboradores?profileId=${encodeURIComponent(collaborator.id)}`
                                    )
                                  }
                                  className="text-amber-600 dark:text-amber-400 underline font-bold"
                                >
                                  Cadastrar salário
                                </button>
                              )}
                            </td>

                            <td className="py-3 px-3.5">
                              <div className="flex items-center gap-1.5">
                                <input
                                  type="number"
                                  min="0"
                                  step="10"
                                  value={
                                    currentOverride
                                      ? currentOverride.overtime +
                                        currentOverride.night +
                                        currentOverride.dsr
                                      : projection.totalVariableAverage
                                  }
                                  onChange={(e) => {
                                    const total = Math.max(0, Number(e.target.value) || 0);
                                    setVariable13thOverrides((prev) => ({
                                      ...prev,
                                      [collaborator.id]: {
                                        overtime: total,
                                        night: 0,
                                        dsr: 0
                                      }
                                    }));
                                  }}
                                  className="w-24 px-2 py-1 rounded-lg text-xs font-bold bg-slate-50 dark:bg-[#182229] border border-slate-200 dark:border-white/10"
                                />
                                {row.importedMonthsCount > 0 && !currentOverride && (
                                  <span
                                    className="text-[10px] text-emerald-600 dark:text-emerald-400 font-bold"
                                    title={`Média calculada sobre ${row.importedMonthsCount} competência(s) importada(s)`}
                                  >
                                    ({row.importedMonthsCount}m)
                                  </span>
                                )}
                              </div>
                            </td>

                            <td className="py-3 px-3.5 font-bold text-indigo-600 dark:text-indigo-400">
                              {formatBrl(projection.firstInstallmentGross)}
                            </td>

                            <td className="py-3 px-3.5 text-rose-600 dark:text-rose-400">
                              <div>
                                -{' '}
                                {formatBrl(
                                  projection.inssExclusiveDiscount +
                                    projection.irrfExclusiveDiscount
                                )}
                              </div>
                              <div className="text-[10px] text-slate-400">
                                INSS {formatBrl(projection.inssExclusiveDiscount)} • IRRF{' '}
                                {formatBrl(projection.irrfExclusiveDiscount)}
                              </div>
                            </td>

                            <td className="py-3 px-3.5 font-extrabold text-emerald-600 dark:text-emerald-400">
                              {formatBrl(projection.secondInstallmentNet)}
                            </td>

                            <td className="py-3 px-3.5 text-right">
                              <div className="font-extrabold">
                                {formatBrl(projection.totalEmployerCost)}
                              </div>
                              <div className="text-[10px] text-slate-400">
                                FGTS: {formatBrl(projection.totalEmployerFgts)}
                              </div>
                            </td>
                          </tr>

                          {isExpanded && (
                            <tr className="bg-slate-50/70 dark:bg-[#182229]/60">
                              <td colSpan={8} className="p-3.5">
                                <div className="text-[11px] font-bold text-slate-500 dark:text-slate-300 mb-2">
                                  Memória Mensal de Avos ({collaborator.name} — {thirteenthYear}): ≥15 dias líquidos no mês = 1/12 avo
                                </div>
                                <div className="grid grid-cols-3 sm:grid-cols-6 lg:grid-cols-12 gap-2">
                                  {projection.monthlyBreakdown.map((m) => (
                                    <div
                                      key={m.month}
                                      className={`p-2 rounded-xl border text-center ${
                                        m.countsAsAvo
                                          ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-700 dark:text-emerald-300'
                                          : 'bg-slate-200/50 dark:bg-white/5 border-slate-300/40 dark:border-white/10 text-slate-400'
                                      }`}
                                    >
                                      <div className="text-[10px] font-extrabold uppercase">
                                        {MONTH_SHORT_PT[m.month - 1]}
                                      </div>
                                      <div className="text-xs font-black mt-0.5">
                                        {m.countsAsAvo ? '1/12' : '0/12'}
                                      </div>
                                      <div className="text-[10px] opacity-80">
                                        {m.netWorkedDays}d líq.
                                        {m.unjustifiedAbsences > 0
                                          ? ` (-${m.unjustifiedAbsences}f)`
                                          : ''}
                                      </div>
                                    </div>
                                  ))}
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
            </div>
          </div>
        )}

        {/* ===================================================================
            TAB C — SIMULADOR DE PREVISÃO DE RESCISÃO (TRCT)
           =================================================================== */}
        {activeTab === 'trct' && (
          <div className="space-y-6">
            <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
              {/* Left Column: Simulator Parameters */}
              <div className="xl:col-span-5 p-5 sm:p-6 rounded-3xl bg-white dark:bg-[#111b21] border border-slate-200 dark:border-white/10 shadow-sm space-y-4">
                <div>
                  <span className="text-[11px] font-extrabold uppercase tracking-wider text-amber-600 dark:text-amber-400">
                    Simulador Financeiro & Jurídico CLT
                  </span>
                  <h2 className="text-base sm:text-lg font-extrabold mt-0.5">
                    &ldquo;Quanto vou pagar se desligar?&rdquo;
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    Selecione um colaborador real para autopreencher salário, admissão, férias e faltas, ou simule valores avulsos.
                  </p>
                </div>

                {/* Collaborator Selector */}
                <div className="space-y-3">
                  <div>
                    <label className="block text-[11px] font-bold text-slate-500 dark:text-slate-400 mb-1">
                      Colaborador ou Simulação Livre (Ad-hoc)
                    </label>
                    <select
                      value={trctProfileId}
                      onChange={(e) => {
                        const val = e.target.value;
                        if (val === 'adhoc') {
                          setTrctProfileId('adhoc');
                          setTrctEditingSimId(null);
                          setTrctCollaboratorName('Simulação Livre');
                        } else {
                          const found = visibleCollaborators.find((c) => c.id === val);
                          if (found) {
                            populateTrctForCollaborator(found, vacations, attendanceEvents);
                          }
                        }
                      }}
                      className="w-full px-3 py-2.5 rounded-xl text-xs font-bold bg-slate-50 dark:bg-[#182229] border border-slate-200 dark:border-white/10"
                    >
                      <option value="adhoc">✨ Simulação Livre (Valores Ad-hoc)</option>
                      {visibleCollaborators.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name} — {c.cargoName || c.role || 'Colaborador'} (
                          {Number(c.baseSalary) > 0 ? formatBrl(c.baseSalary) : 'Sem Salário'})
                          {isTerminatedCollaborator(c) ? ' [Desligado]' : ''}
                        </option>
                      ))}
                    </select>
                  </div>

                  {trctProfileId === 'adhoc' && (
                    <div>
                      <label className="block text-[11px] font-bold text-slate-500 dark:text-slate-400 mb-1">
                        Nome de Referência na Simulação
                      </label>
                      <input
                        type="text"
                        value={trctCollaboratorName}
                        onChange={(e) => setTrctCollaboratorName(e.target.value)}
                        className="w-full px-3 py-2 rounded-xl text-xs font-semibold bg-slate-50 dark:bg-[#182229] border border-slate-200 dark:border-white/10"
                      />
                    </div>
                  )}

                  {/* Modality Selector */}
                  <div>
                    <label className="block text-[11px] font-bold text-slate-500 dark:text-slate-400 mb-1">
                      Modalidade de Desligamento (CLT)
                    </label>
                    <select
                      value={trctModality}
                      onChange={(e) => setTrctModality(e.target.value as TerminationModality)}
                      className="w-full px-3 py-2.5 rounded-xl text-xs font-bold bg-slate-50 dark:bg-[#182229] border border-slate-200 dark:border-white/10"
                    >
                      {MODALITY_OPTIONS.map((m) => (
                        <option key={m.value} value={m.value}>
                          {m.shortLabel}
                        </option>
                      ))}
                    </select>
                    <p className="text-[11px] text-amber-600 dark:text-amber-400 font-medium mt-1">
                      {MODALITY_OPTIONS.find((m) => m.value === trctModality)?.legalHint}
                    </p>
                  </div>

                  {/* Notice Period */}
                  <div>
                    <label className="block text-[11px] font-bold text-slate-500 dark:text-slate-400 mb-1">
                      Tipo de Aviso Prévio
                    </label>
                    {isTrctNoticeApplicable ? (
                      <div className="grid grid-cols-3 gap-2">
                        {(
                          [
                            { key: 'indenizado', label: 'Indenizado' },
                            { key: 'trabalhado', label: 'Trabalhado' },
                            { key: 'dispensado', label: 'Dispensado' }
                          ] as Array<{ key: NoticePeriodType; label: string }>
                        ).map((nt) => (
                          <button
                            key={nt.key}
                            type="button"
                            onClick={() => setTrctNoticeType(nt.key)}
                            className={`py-2 px-2.5 rounded-xl text-xs font-bold border transition ${
                              trctNoticeType === nt.key
                                ? 'bg-amber-600 text-white border-amber-500'
                                : 'bg-slate-50 dark:bg-[#182229] border-slate-200 dark:border-white/10 text-slate-700 dark:text-slate-200'
                            }`}
                          >
                            {nt.label}
                          </button>
                        ))}
                      </div>
                    ) : (
                      <div className="px-3 py-2 rounded-xl text-xs bg-slate-50 dark:bg-[#182229] border border-slate-200 dark:border-white/10 text-slate-400 font-semibold">
                        Não aplicável para {TERMINATION_MODALITY_LABELS[trctModality]}
                      </div>
                    )}
                  </div>

                  {/* Dates */}
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block text-[11px] font-bold text-slate-500 dark:text-slate-400 mb-1">
                        Data de Admissão
                      </label>
                      <input
                        type="date"
                        value={trctHireDate}
                        onChange={(e) => setTrctHireDate(e.target.value)}
                        className="w-full px-3 py-2 rounded-xl text-xs font-bold bg-slate-50 dark:bg-[#182229] border border-slate-200 dark:border-white/10"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-bold text-slate-500 dark:text-slate-400 mb-1">
                        Data do Desligamento
                      </label>
                      <input
                        type="date"
                        value={trctTerminationDate}
                        onChange={(e) => setTrctTerminationDate(e.target.value)}
                        className="w-full px-3 py-2 rounded-xl text-xs font-bold bg-slate-50 dark:bg-[#182229] border border-slate-200 dark:border-white/10"
                      />
                    </div>
                  </div>

                  {isTrctExperienceModality && (
                    <div>
                      <label className="block text-[11px] font-bold text-slate-500 dark:text-slate-400 mb-1">
                        Término Previsto da Experiência (Arts. 479/480 — opcional, auto 45d/90d se vazio)
                      </label>
                      <input
                        type="date"
                        value={trctProbationEndDate}
                        onChange={(e) => setTrctProbationEndDate(e.target.value)}
                        className="w-full px-3 py-2 rounded-xl text-xs bg-slate-50 dark:bg-[#182229] border border-slate-200 dark:border-white/10"
                      />
                    </div>
                  )}

                  {/* Salary & Variable Average */}
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block text-[11px] font-bold text-slate-500 dark:text-slate-400 mb-1">
                        Salário Base Mensal (R$)
                      </label>
                      <input
                        type="number"
                        step="0.01"
                        min="0"
                        value={trctBaseSalary}
                        onChange={(e) => setTrctBaseSalary(Number(e.target.value) || 0)}
                        className="w-full px-3 py-2 rounded-xl text-xs font-bold bg-slate-50 dark:bg-[#182229] border border-slate-200 dark:border-white/10"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-bold text-slate-500 dark:text-slate-400 mb-1">
                        Média HE + Noturno + DSR (R$)
                      </label>
                      <input
                        type="number"
                        step="0.01"
                        min="0"
                        value={trctVariableAvg}
                        onChange={(e) => setTrctVariableAvg(Number(e.target.value) || 0)}
                        className="w-full px-3 py-2 rounded-xl text-xs font-bold bg-slate-50 dark:bg-[#182229] border border-slate-200 dark:border-white/10"
                      />
                    </div>
                  </div>

                  {/* FGTS Balance + 1-Click Auto-Estimate Helper */}
                  <div className="p-3.5 rounded-2xl bg-slate-50 dark:bg-[#182229] border border-slate-200 dark:border-white/10 space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <label className="text-[11px] font-bold text-slate-600 dark:text-slate-300">
                        Saldo Acumulado FGTS p/ Base de Multa (R$)
                      </label>
                      <button
                        type="button"
                        onClick={() => setTrctFgtsBalance(estimatedFgtsHelperInfo.estimated)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[10px] font-extrabold bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 border border-indigo-500/30 hover:bg-indigo-500/25 transition"
                      >
                        <Sparkles size={11} />
                        Auto-estimar (8% × {estimatedFgtsHelperInfo.months}m ={' '}
                        {formatBrl(estimatedFgtsHelperInfo.estimated)})
                      </button>
                    </div>
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      value={trctFgtsBalance}
                      onChange={(e) => setTrctFgtsBalance(Number(e.target.value) || 0)}
                      className="w-full px-3 py-2 rounded-xl text-xs font-bold bg-white dark:bg-[#111b21] border border-slate-200 dark:border-white/10"
                    />
                  </div>

                  {/* Collapsible Advanced TRCT Inputs */}
                  <button
                    type="button"
                    onClick={() => setShowTrctAdvanced((v) => !v)}
                    className="w-full py-2 px-3 rounded-xl bg-slate-50 dark:bg-[#182229] border border-slate-200 dark:border-white/10 flex items-center justify-between text-xs font-bold text-slate-600 dark:text-slate-300"
                  >
                    <span>
                      Ajustes Finos (Férias Vencidas, Faltas, Vales, 1ª Parc. 13º, Dependentes)
                    </span>
                    {showTrctAdvanced ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
                  </button>

                  {showTrctAdvanced && (
                    <div className="p-3.5 rounded-2xl bg-slate-50 dark:bg-[#182229] border border-slate-200 dark:border-white/10 grid grid-cols-2 gap-3 text-xs">
                      <div>
                        <label className="block text-[10px] font-bold text-slate-500 mb-1">
                          Férias Vencidas Pendentes (dias)
                        </label>
                        <input
                          type="number"
                          min="0"
                          max="90"
                          value={trctExpiredVacDays}
                          onChange={(e) => setTrctExpiredVacDays(Number(e.target.value) || 0)}
                          className="w-full px-2.5 py-1.5 rounded-lg bg-white dark:bg-[#111b21] border border-slate-200 dark:border-white/10 font-bold"
                        />
                      </div>
                      <div>
                        <label className="block text-[10px] font-bold text-slate-500 mb-1">
                          Dobra Férias Art. 137 (dias)
                        </label>
                        <input
                          type="number"
                          min="0"
                          max="90"
                          value={trctDoubleVacDays}
                          onChange={(e) => setTrctDoubleVacDays(Number(e.target.value) || 0)}
                          className="w-full px-2.5 py-1.5 rounded-lg bg-white dark:bg-[#111b21] border border-slate-200 dark:border-white/10 font-bold"
                        />
                      </div>
                      <div>
                        <label className="block text-[10px] font-bold text-slate-500 mb-1">
                          Faltas Ciclo Férias Atual
                        </label>
                        <input
                          type="number"
                          min="0"
                          max="60"
                          value={trctCycleAbsences}
                          onChange={(e) => setTrctCycleAbsences(Number(e.target.value) || 0)}
                          className="w-full px-2.5 py-1.5 rounded-lg bg-white dark:bg-[#111b21] border border-slate-200 dark:border-white/10"
                        />
                      </div>
                      <div>
                        <label className="block text-[10px] font-bold text-slate-500 mb-1">
                          Faltas no Mês da Rescisão
                        </label>
                        <input
                          type="number"
                          min="0"
                          max="30"
                          value={trctMonthAbsences}
                          onChange={(e) => setTrctMonthAbsences(Number(e.target.value) || 0)}
                          className="w-full px-2.5 py-1.5 rounded-lg bg-white dark:bg-[#111b21] border border-slate-200 dark:border-white/10"
                        />
                      </div>
                      <div>
                        <label className="block text-[10px] font-bold text-slate-500 mb-1">
                          1ª Parc. 13º Já Paga (R$)
                        </label>
                        <input
                          type="number"
                          min="0"
                          step="0.01"
                          value={trctFirst13thPaid}
                          onChange={(e) => setTrctFirst13thPaid(Number(e.target.value) || 0)}
                          className="w-full px-2.5 py-1.5 rounded-lg bg-white dark:bg-[#111b21] border border-slate-200 dark:border-white/10"
                        />
                      </div>
                      <div>
                        <label className="block text-[10px] font-bold text-slate-500 mb-1">
                          Adiantamentos / Vales (R$)
                        </label>
                        <input
                          type="number"
                          min="0"
                          step="0.01"
                          value={trctAdvancesVales}
                          onChange={(e) => setTrctAdvancesVales(Number(e.target.value) || 0)}
                          className="w-full px-2.5 py-1.5 rounded-lg bg-white dark:bg-[#111b21] border border-slate-200 dark:border-white/10"
                        />
                      </div>
                      <div>
                        <label className="block text-[10px] font-bold text-slate-500 mb-1">
                          Dependentes IRRF
                        </label>
                        <input
                          type="number"
                          min="0"
                          max="20"
                          value={trctDependents}
                          onChange={(e) => setTrctDependents(Number(e.target.value) || 0)}
                          className="w-full px-2.5 py-1.5 rounded-lg bg-white dark:bg-[#111b21] border border-slate-200 dark:border-white/10"
                        />
                      </div>

                      {trctModality === 'pedido_demissao' && (
                        <div className="col-span-2 pt-1">
                          <label className="flex items-center gap-2 cursor-pointer font-semibold">
                            <input
                              type="checkbox"
                              checked={trctDiscountUnworkedNotice}
                              onChange={(e) =>
                                setTrctDiscountUnworkedNotice(e.target.checked)
                              }
                            />
                            <span>
                              Descontar aviso prévio não trabalhado (30d — Art. 487 §2º CLT)
                            </span>
                          </label>
                        </div>
                      )}

                      {trctModality === 'termino_experiencia_antecipado_empregado' && (
                        <div className="col-span-2 pt-1">
                          <label className="flex items-center gap-2 cursor-pointer font-semibold">
                            <input
                              type="checkbox"
                              checked={trctApplyArt480}
                              onChange={(e) => setTrctApplyArt480(e.target.checked)}
                            />
                            <span>
                              Descontar indenização Art. 480 CLT (50% dos dias restantes)
                            </span>
                          </label>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>

              {/* Right Column: Executive Termo de Simulação Rescisória (TRCT) */}
              <div className="xl:col-span-7 p-5 sm:p-6 rounded-3xl bg-white dark:bg-[#111b21] border border-slate-200 dark:border-white/10 shadow-sm space-y-5">
                {trctCalculation.error || !trctCalculation.breakdown ? (
                  <div className="p-6 rounded-2xl bg-rose-500/10 border border-rose-500/30 text-rose-700 dark:text-rose-300 text-sm font-bold flex items-center gap-3">
                    <AlertTriangle size={20} />
                    <span>
                      {trctCalculation.error ||
                        'Verifique as datas de admissão e desligamento para calcular o TRCT.'}
                    </span>
                  </div>
                ) : (
                  (() => {
                    const b = trctCalculation.breakdown;
                    return (
                      <>
                        {/* TRCT Header */}
                        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 dark:border-white/10 pb-4">
                          <div>
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="px-2.5 py-0.5 rounded-full text-[10px] font-extrabold uppercase tracking-wider bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/30">
                                Termo de Simulação Rescisória (TRCT)
                              </span>
                              <span className="text-xs font-bold text-slate-500 dark:text-slate-400">
                                Prazo Pagto Art. 477 §6º:{' '}
                                <strong className="text-slate-800 dark:text-white">
                                  até {formatDateBr(b.paymentDeadlineDate)} (10 dias corridos)
                                </strong>
                              </span>
                            </div>
                            <h3 className="text-lg sm:text-xl font-black mt-1">
                              {b.collaboratorName} — {b.modalityLabel}
                            </h3>
                            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                              Tempo completo: <strong>{b.fullYearsWorked} ano(s)</strong> • Aviso Lei 12.506:{' '}
                              <strong>{b.proportionalNoticeTotalDays}d</strong> (Projeção contrato:{' '}
                              {formatDateBr(b.projectedEndDate)}) • Férias TRCT:{' '}
                              <strong>{b.totalVacationAvos}/12</strong> • 13º TRCT:{' '}
                              <strong>{b.total13thAvos}/12</strong>
                            </p>
                          </div>
                        </div>

                        {/* 3 Executive Headline Payout Cards */}
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
                          <div className="p-4 rounded-2xl bg-emerald-500/10 border border-emerald-500/30">
                            <span className="text-[11px] font-extrabold uppercase tracking-wider text-emerald-700 dark:text-emerald-300">
                              Líquido a Pagar ao Colaborador
                            </span>
                            <div className="mt-1.5 text-2xl font-black text-emerald-700 dark:text-emerald-300">
                              {formatBrl(b.netEmployeePayout)}
                            </div>
                            <span className="block text-[11px] text-emerald-700/80 dark:text-emerald-300/80 mt-0.5">
                              Bruto {formatBrl(b.grossEarningsTotal)} − Desc.{' '}
                              {formatBrl(b.discountsTotal)}
                            </span>
                          </div>

                          <div className="p-4 rounded-2xl bg-amber-500/10 border border-amber-500/30">
                            <span className="text-[11px] font-extrabold uppercase tracking-wider text-amber-700 dark:text-amber-300">
                              Multa FGTS ({Math.round(b.fgtsFineRate * 100)}%) + FGTS Mês
                            </span>
                            <div className="mt-1.5 text-2xl font-black text-amber-700 dark:text-amber-300">
                              {formatBrl(b.fgtsFineAmount + b.fgtsMonthAndNoticeDeposit)}
                            </div>
                            <span className="block text-[11px] text-amber-700/80 dark:text-amber-300/80 mt-0.5">
                              Multa: {formatBrl(b.fgtsFineAmount)} • FGTS Resc.:{' '}
                              {formatBrl(b.fgtsMonthAndNoticeDeposit)}
                            </span>
                          </div>

                          <div className="p-4 rounded-2xl bg-indigo-500/10 border border-indigo-500/30">
                            <span className="text-[11px] font-extrabold uppercase tracking-wider text-indigo-700 dark:text-indigo-300">
                              Desembolso Total da Empresa
                            </span>
                            <div className="mt-1.5 text-2xl font-black text-indigo-700 dark:text-indigo-300">
                              {formatBrl(b.totalEmployerDisbursement)}
                            </div>
                            <span className="block text-[11px] text-indigo-700/80 dark:text-indigo-300/80 mt-0.5">
                              Verbas + tributos retidos + guia FGTS Digital
                            </span>
                          </div>
                        </div>

                        {/* Saque FGTS & Seguro-Desemprego Badges */}
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                          <div className="p-3.5 rounded-2xl bg-slate-50 dark:bg-[#182229] border border-slate-200 dark:border-white/10 flex items-start gap-3">
                            <Landmark
                              size={18}
                              className={
                                b.fgtsWithdrawalRate > 0
                                  ? 'text-emerald-500 shrink-0 mt-0.5'
                                  : 'text-slate-400 shrink-0 mt-0.5'
                              }
                            />
                            <div className="text-xs">
                              <div className="font-extrabold">
                                Saque FGTS:{' '}
                                {b.fgtsWithdrawalRate > 0
                                  ? `Liberado (${Math.round(b.fgtsWithdrawalRate * 100)}% = ${formatBrl(b.fgtsWithdrawalUnlockedAmount)})`
                                  : 'Bloqueado (0% — permanece na conta vinculada)'}
                              </div>
                              <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                                Total na conta FGTS c/ multa:{' '}
                                {formatBrl(b.fgtsTotalAccountWithFine)}
                              </div>
                            </div>
                          </div>

                          <div className="p-3.5 rounded-2xl bg-slate-50 dark:bg-[#182229] border border-slate-200 dark:border-white/10 flex items-start gap-3">
                            <Shield
                              size={18}
                              className={
                                b.eligibleForUnemploymentInsurance
                                  ? 'text-emerald-500 shrink-0 mt-0.5'
                                  : 'text-slate-400 shrink-0 mt-0.5'
                              }
                            />
                            <div className="text-xs">
                              <div className="font-extrabold">
                                Seguro-Desemprego:{' '}
                                {b.eligibleForUnemploymentInsurance
                                  ? 'Guias Habilitadas (Lei 7.998/90)'
                                  : 'Não Elegível nesta Modalidade'}
                              </div>
                              <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 line-clamp-2">
                                {b.unemploymentInsuranceNote}
                              </div>
                            </div>
                          </div>
                        </div>

                        {/* Quadro I — Proventos */}
                        <div className="space-y-2">
                          <h4 className="text-xs font-extrabold uppercase tracking-wider text-emerald-600 dark:text-emerald-400">
                            Quadro I — Verbas Rescisórias (Proventos)
                          </h4>
                          <div className="overflow-x-auto rounded-2xl border border-slate-200 dark:border-white/10">
                            <table className="w-full text-left text-xs">
                              <thead>
                                <tr className="bg-slate-50 dark:bg-[#182229] text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-white/10">
                                  <th className="py-2 px-3 font-bold">Rubrica</th>
                                  <th className="py-2 px-3 font-bold">Base Legal</th>
                                  <th className="py-2 px-3 font-bold">Ref.</th>
                                  <th className="py-2 px-3 font-bold text-right">Valor</th>
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-slate-200/70 dark:divide-white/5">
                                {b.proventos.map((item) => (
                                  <tr key={item.code}>
                                    <td className="py-2 px-3 font-semibold">
                                      <span className="text-slate-400 mr-1.5">[{item.code}]</span>
                                      {item.label}
                                    </td>
                                    <td className="py-2 px-3 text-[11px] text-slate-500 dark:text-slate-400">
                                      {item.legalBasis}
                                    </td>
                                    <td className="py-2 px-3 font-mono text-[11px]">
                                      {item.reference}
                                    </td>
                                    <td className="py-2 px-3 text-right font-bold text-emerald-600 dark:text-emerald-400">
                                      {formatBrl(item.amount)}
                                    </td>
                                  </tr>
                                ))}
                                <tr className="bg-emerald-500/5 font-extrabold">
                                  <td colSpan={3} className="py-2.5 px-3">
                                    Total Bruto de Proventos
                                  </td>
                                  <td className="py-2.5 px-3 text-right text-emerald-600 dark:text-emerald-400">
                                    {formatBrl(b.grossEarningsTotal)}
                                  </td>
                                </tr>
                              </tbody>
                            </table>
                          </div>
                        </div>

                        {/* Quadro II — Descontos */}
                        <div className="space-y-2">
                          <h4 className="text-xs font-extrabold uppercase tracking-wider text-rose-600 dark:text-rose-400">
                            Quadro II — Deduções Legais & Retenções (INSS / IRRF 2026)
                          </h4>
                          <div className="overflow-x-auto rounded-2xl border border-slate-200 dark:border-white/10">
                            <table className="w-full text-left text-xs">
                              <thead>
                                <tr className="bg-slate-50 dark:bg-[#182229] text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-white/10">
                                  <th className="py-2 px-3 font-bold">Rubrica</th>
                                  <th className="py-2 px-3 font-bold">Base Legal</th>
                                  <th className="py-2 px-3 font-bold">Ref.</th>
                                  <th className="py-2 px-3 font-bold text-right">Desconto</th>
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-slate-200/70 dark:divide-white/5">
                                {b.descontos.length === 0 ? (
                                  <tr>
                                    <td
                                      colSpan={4}
                                      className="py-3 px-3 text-center text-slate-400"
                                    >
                                      Nenhum desconto aplicável nesta simulação.
                                    </td>
                                  </tr>
                                ) : (
                                  b.descontos.map((item) => (
                                    <tr key={item.code}>
                                      <td className="py-2 px-3 font-semibold">
                                        <span className="text-slate-400 mr-1.5">
                                          [{item.code}]
                                        </span>
                                        {item.label}
                                      </td>
                                      <td className="py-2 px-3 text-[11px] text-slate-500 dark:text-slate-400">
                                        {item.legalBasis}
                                      </td>
                                      <td className="py-2 px-3 font-mono text-[11px]">
                                        {item.reference}
                                      </td>
                                      <td className="py-2 px-3 text-right font-bold text-rose-600 dark:text-rose-400">
                                        - {formatBrl(item.amount)}
                                      </td>
                                    </tr>
                                  ))
                                )}
                                <tr className="bg-rose-500/5 font-extrabold">
                                  <td colSpan={3} className="py-2.5 px-3">
                                    Total de Deduções
                                  </td>
                                  <td className="py-2.5 px-3 text-right text-rose-600 dark:text-rose-400">
                                    - {formatBrl(b.discountsTotal)}
                                  </td>
                                </tr>
                              </tbody>
                            </table>
                          </div>
                        </div>

                        {/* Quadro III — FGTS & Encargos Rescisórios */}
                        <div className="space-y-2">
                          <h4 className="text-xs font-extrabold uppercase tracking-wider text-amber-600 dark:text-amber-400">
                            Quadro III — FGTS Digital & Multa Rescisória (Custo Empresa)
                          </h4>
                          <div className="overflow-x-auto rounded-2xl border border-slate-200 dark:border-white/10">
                            <table className="w-full text-left text-xs">
                              <tbody className="divide-y divide-slate-200/70 dark:divide-white/5">
                                {b.fgtsEMulta.length === 0 ? (
                                  <tr>
                                    <td className="py-3 px-3 text-center text-slate-400">
                                      Sem recolhimento de multa/FGTS rescisório adicional.
                                    </td>
                                  </tr>
                                ) : (
                                  b.fgtsEMulta.map((item) => (
                                    <tr key={item.code}>
                                      <td className="py-2 px-3 font-semibold">{item.label}</td>
                                      <td className="py-2 px-3 text-[11px] text-slate-500 dark:text-slate-400">
                                        {item.legalBasis}
                                      </td>
                                      <td className="py-2 px-3 font-mono text-[11px]">
                                        {item.reference}
                                      </td>
                                      <td className="py-2 px-3 text-right font-bold text-amber-600 dark:text-amber-400">
                                        {formatBrl(item.amount)}
                                      </td>
                                    </tr>
                                  ))
                                )}
                              </tbody>
                            </table>
                          </div>
                        </div>

                        {/* Save Simulation Action Bar */}
                        <div className="pt-2 flex flex-wrap items-center justify-between gap-3">
                          <div className="flex items-center gap-2">
                            <span className="text-xs font-bold text-slate-500">
                              Estágio:
                            </span>
                            <select
                              value={trctSaveStatus}
                              onChange={(e) =>
                                setTrctSaveStatus(
                                  e.target.value as TerminationSimulationStatus
                                )
                              }
                              className="px-3 py-2 rounded-xl text-xs font-bold bg-slate-50 dark:bg-[#182229] border border-slate-200 dark:border-white/10"
                            >
                              <option value="simulated">Apenas Simulado</option>
                              <option value="approved">Aprovado p/ Contabilidade</option>
                              <option value="executed">Desligamento Executado</option>
                            </select>
                          </div>

                          <button
                            type="button"
                            onClick={() => void handleSaveTrctSimulation()}
                            disabled={savingTrct}
                            className="inline-flex items-center gap-2 px-5 py-2.5 rounded-2xl bg-gradient-to-r from-amber-600 to-rose-600 hover:from-amber-500 hover:to-rose-500 text-white text-xs sm:text-sm font-extrabold shadow-lg shadow-amber-600/20 transition"
                          >
                            <Save size={16} />
                            {savingTrct
                              ? 'Salvando...'
                              : 'Salvar Simulação no Histórico'}
                          </button>
                        </div>
                      </>
                    );
                  })()
                )}
              </div>
            </div>

            {/* Saved Simulations History */}
            <div className="p-5 sm:p-6 rounded-3xl bg-white dark:bg-[#111b21] border border-slate-200 dark:border-white/10 shadow-sm space-y-4">
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="text-base font-extrabold">
                    Histórico de Simulações Rescisórias Salvas ({visibleSimulations.length})
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Compare cenários (ex.: Sem Justa Causa vs. Acordo Mútuo Art. 484-A) antes de enviar ao escritório contábil
                  </p>
                </div>
              </div>

              {visibleSimulations.length === 0 ? (
                <div className="p-6 rounded-2xl bg-slate-50 dark:bg-[#182229] border border-dashed border-slate-200 dark:border-white/10 text-center text-xs text-slate-500 dark:text-slate-400">
                  Nenhuma simulação de rescisão salva ainda neste estabelecimento.
                </div>
              ) : (
                <div className="overflow-x-auto rounded-2xl border border-slate-200 dark:border-white/10">
                  <table className="w-full text-left text-xs">
                    <thead>
                      <tr className="bg-slate-50 dark:bg-[#182229] text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-white/10">
                        <th className="py-3 px-3.5 font-bold">Colaborador</th>
                        <th className="py-3 px-3.5 font-bold">Modalidade & Aviso</th>
                        <th className="py-3 px-3.5 font-bold">Admissão → Deslig.</th>
                        <th className="py-3 px-3.5 font-bold">Líquido Colaborador</th>
                        <th className="py-3 px-3.5 font-bold">Multa FGTS</th>
                        <th className="py-3 px-3.5 font-bold">Custo Total Empresa</th>
                        <th className="py-3 px-3.5 font-bold text-right">Ações</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200/70 dark:divide-white/5">
                      {visibleSimulations.map((sim) => {
                        const simCollab = sim.profileId
                          ? collaboratorsById.get(sim.profileId)
                          : undefined;
                        const isSimTerminated = Boolean(
                          simCollab && isTerminatedCollaborator(simCollab)
                        );
                        return (
                        <tr
                          key={sim.id}
                          className="hover:bg-slate-50/80 dark:hover:bg-white/[0.02]"
                        >
                          <td className="py-3 px-3.5 font-bold">
                            {sim.collaboratorName}
                            {isSimTerminated && (
                              <span className="ml-1.5 px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-rose-500/15 text-rose-600 dark:text-rose-300 border border-rose-500/30">
                                Desligado
                              </span>
                            )}
                            <span className="ml-2 px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-200 dark:bg-white/10">
                              {sim.status === 'approved'
                                ? 'Aprovado'
                                : sim.status === 'executed'
                                  ? 'Executado'
                                  : 'Simulado'}
                            </span>
                          </td>
                          <td className="py-3 px-3.5">
                            <div className="font-semibold">
                              {TERMINATION_MODALITY_LABELS[sim.modality] || sim.modality}
                            </div>
                            <div className="text-[11px] text-slate-400">
                              Aviso: {sim.noticeType}
                            </div>
                          </td>
                          <td className="py-3 px-3.5 text-[11px]">
                            {formatDateBr(sim.hireDate)} → {formatDateBr(sim.terminationDate)}
                          </td>
                          <td className="py-3 px-3.5 font-extrabold text-emerald-600 dark:text-emerald-400">
                            {formatBrl(sim.netEmployeeTotal)}
                          </td>
                          <td className="py-3 px-3.5 font-bold text-amber-600 dark:text-amber-400">
                            {formatBrl(sim.fgtsFineTotal)}
                          </td>
                          <td className="py-3 px-3.5 font-extrabold text-indigo-600 dark:text-indigo-400">
                            {formatBrl(sim.totalEmployerCost)}
                          </td>
                          <td className="py-3 px-3.5 text-right">
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => handleReloadSavedSimulation(sim)}
                                className="px-2.5 py-1 rounded-lg text-[11px] font-bold bg-slate-100 dark:bg-[#182229] hover:bg-amber-600 hover:text-white transition"
                              >
                                Recarregar
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleDeleteSimulation(sim)}
                                disabled={savingTrct}
                                className="p-1.5 rounded-lg text-rose-500 hover:bg-rose-500/10"
                                title="Excluir simulação"
                              >
                                <Trash2 size={14} />
                              </button>
                            </div>
                          </td>
                        </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
