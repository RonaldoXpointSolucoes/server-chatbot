import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  useNavigate,
  useOutletContext,
  useSearchParams
} from 'react-router-dom';
import {
  AlertTriangle,
  ArrowRight,
  Calculator,
  CheckCircle2,
  ClipboardPaste,
  Eye,
  FileCheck2,
  FileSpreadsheet,
  FileText,
  History,
  Link2,
  Menu,
  Receipt,
  RefreshCw,
  Scale,
  ShieldCheck,
  Trash2,
  Upload,
  Users,
  X
} from 'lucide-react';
import { useChatStore } from '../../store/chatStore';
import { RhModuleHeaderNav } from '../../components/rh/RhModuleHeaderNav';
import {
  deletePayrollCompetency,
  fetchHrModule360Overview,
  fetchPayrollEntries,
  saveImportedPayrollBatch,
  type HrModule360OverviewData
} from '../../services/hrModule360Service';
import { fetchTenantHrWorkspace } from '../../services/hrWorkforceService';
import type { WorkforceSlot } from '../../types/hrWorkforce';
import { calculateWorkforceSlotHoursAndCost } from '../../utils/hrWorkforceEngine.mjs';
import {
  calculateInss2026,
  calculateIrrf2026
} from '../../utils/hrCltCalculations.mjs';
import {
  matchParsedEntriesToCollaborators,
  parsePayrollBatch
} from '../../utils/hrPayrollParser.mjs';
import type {
  HrCollaborator360,
  HrPayrollCompetency,
  HrPayrollEntry,
  HrPayrollType,
  ParsedPayrollImportBatch
} from '../../types/hrModule360';

type PayrollPageTab = 'importer' | 'simulator_42h' | 'history';

interface ToastState {
  type: 'success' | 'error' | 'info';
  message: string;
}

interface ProjectedCollaboratorRow {
  profileId: string;
  name: string;
  isTerminated: boolean;
  cargoName: string;
  slotCode: string | null;
  shiftLabel: string;
  baseSalary: number;
  projectedOvertimeMonthly: number;
  projectedNightShiftMonthly: number;
  projectedDsrMonthly: number;
  projectedGross: number;
  inssDiscount: number;
  irrfDiscount: number;
  irrfMethod: 'legal' | 'simplified';
  vtDiscount: number;
  projectedNet: number;
  fgtsEmployer: number;
  benefitsEmployer: number;
  totalEmployerCost: number;
  importedGross: number | null;
  importedNet: number | null;
  grossDelta: number | null;
}

const PAYROLL_TYPE_LABELS: Record<HrPayrollType, string> = {
  mensal: 'Folha Mensal',
  adiantamento: 'Adiantamento Quinzenal',
  '13_primeira': '13º Salário — 1ª Parcela',
  '13_segunda': '13º Salário — 2ª Parcela',
  rescisao: 'Rescisão Contratual (TRCT)',
  complementar: 'Folha Complementar'
};

function getCurrentYearMonthISO(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
}

function formatCentsBRL(cents: number | null | undefined): string {
  const num = Number(cents ?? 0) / 100;
  if (!Number.isFinite(num)) return 'R$ 0,00';
  return num.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

function formatReaisBRL(val: number | null | undefined): string {
  const num = Number(val ?? 0);
  if (!Number.isFinite(num)) return 'R$ 0,00';
  return num.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

function formatCompetenceLabel(comp: string): string {
  const m = String(comp || '').match(/^(\d{4})-(\d{2})$/);
  if (!m) return comp || 'Sem competência';
  if (m[2] === '13') return `13º Salário / ${m[1]}`;
  return `${m[2]}/${m[1]}`;
}

function isTerminatedCollaborator(c: HrCollaborator360): boolean {
  return c.lifecycleStatus === 'terminated' || c.isActive === false;
}

export default function RhPayrollAccountingPage() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const queryProfileId = searchParams.get('profileId') || '';
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const outletCtx = (useOutletContext() as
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

  const [activeTab, setActiveTab] = useState<PayrollPageTab>('importer');
  const [overview, setOverview] = useState<HrModule360OverviewData | null>(null);
  const [workforceSlots, setWorkforceSlots] = useState<WorkforceSlot[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [showTerminated, setShowTerminated] = useState<boolean>(false);
  const [toast, setToast] = useState<ToastState | null>(null);

  // Importer & Preview State
  const [isDragging, setIsDragging] = useState<boolean>(false);
  const [parsingFiles, setParsingFiles] = useState<boolean>(false);
  const [showPasteBox, setShowPasteBox] = useState<boolean>(false);
  const [pastedAccountingText, setPastedAccountingText] = useState<string>('');
  const [previewBatch, setPreviewBatch] = useState<ParsedPayrollImportBatch | null>(null);
  const [previewCompetence, setPreviewCompetence] = useState<string>(getCurrentYearMonthISO);
  const [previewPayrollType, setPreviewPayrollType] = useState<HrPayrollType>('mensal');
  const [syncCollaboratorsOnSave, setSyncCollaboratorsOnSave] = useState<boolean>(true);
  const [savingBatch, setSavingBatch] = useState<boolean>(false);
  const [inspectingEntry, setInspectingEntry] = useState<HrPayrollEntry | null>(null);

  // History & Simulator Comparison State
  const [selectedCompetencyId, setSelectedCompetencyId] = useState<string | null>(null);
  const [selectedCompetencyEntries, setSelectedCompetencyEntries] = useState<HrPayrollEntry[]>([]);
  const [loadingEntries, setLoadingEntries] = useState<boolean>(false);
  const [simulatorCompetence, setSimulatorCompetence] = useState<string>(getCurrentYearMonthISO);
  const [comparisonEntries, setComparisonEntries] = useState<HrPayrollEntry[]>([]);

  const showToast = useCallback((type: ToastState['type'], message: string) => {
    setToast({ type, message });
  }, []);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 5500);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const loadData = useCallback(async () => {
    if (!activeTenantId) {
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const [ov, wf] = await Promise.all([
        fetchHrModule360Overview(activeTenantId),
        fetchTenantHrWorkspace(activeTenantId).catch(() => null)
      ]);
      setOverview(ov);
      setWorkforceSlots(wf?.slots || []);

      if (ov.payrollCompetencies.length > 0) {
        const latest = ov.payrollCompetencies[0];
        setSelectedCompetencyId((prev) => prev || latest.id);
        setSimulatorCompetence((prev) => prev || latest.competence);
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      showToast('error', `Erro ao carregar módulo Folha & Contabilidade: ${msg}`);
    } finally {
      setLoading(false);
    }
  }, [activeTenantId, showToast]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  // Load entries for selected history competency
  useEffect(() => {
    if (!activeTenantId || !selectedCompetencyId) {
      setSelectedCompetencyEntries([]);
      return;
    }
    let cancelled = false;
    setLoadingEntries(true);
    fetchPayrollEntries(activeTenantId, selectedCompetencyId)
      .then((rows) => {
        if (!cancelled) setSelectedCompetencyEntries(rows);
      })
      .catch(() => {
        if (!cancelled) setSelectedCompetencyEntries([]);
      })
      .finally(() => {
        if (!cancelled) setLoadingEntries(false);
      });
    return () => {
      cancelled = true;
    };
  }, [activeTenantId, selectedCompetencyId]);

  // Load entries for simulator variance comparison
  useEffect(() => {
    if (!activeTenantId || !overview) return;
    const matchedComp = overview.payrollCompetencies.find(
      (c) => c.competence === simulatorCompetence && c.payrollType === 'mensal'
    );
    if (!matchedComp) {
      setComparisonEntries([]);
      return;
    }
    let cancelled = false;
    fetchPayrollEntries(activeTenantId, matchedComp.id)
      .then((rows) => {
        if (!cancelled) setComparisonEntries(rows);
      })
      .catch(() => {
        if (!cancelled) setComparisonEntries([]);
      });
    return () => {
      cancelled = true;
    };
  }, [activeTenantId, overview, simulatorCompetence]);

  const collaborators = useMemo(() => overview?.collaborators || [], [overview]);
  const collaboratorsById = useMemo(() => {
    const map = new Map<string, HrCollaborator360>();
    for (const c of collaborators) map.set(c.id, c);
    return map;
  }, [collaborators]);
  const terminatedCollaborators = useMemo(
    () => collaborators.filter(isTerminatedCollaborator),
    [collaborators]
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
  const visibleCollaborators = useMemo(
    () =>
      collaborators.filter((c) => {
        if (!isTerminatedCollaborator(c)) return true;
        if (showTerminated) return true;
        if (queryProfileId && c.id === queryProfileId) return true;
        return false;
      }),
    [collaborators, showTerminated, queryProfileId]
  );
  const visibleCompetencyEntries = useMemo(() => {
    return selectedCompetencyEntries.filter((entry) => {
      if (!entry.profileId) return true;
      if (!terminatedProfileIds.has(entry.profileId)) return true;
      if (showTerminated) return true;
      if (queryProfileId && entry.profileId === queryProfileId) return true;
      return false;
    });
  }, [selectedCompetencyEntries, terminatedProfileIds, showTerminated, queryProfileId]);

  // Process uploaded accounting files client-side
  const handleFilesSelected = async (fileList: FileList | File[]) => {
    const files = Array.from(fileList || []);
    if (files.length === 0) return;

    setParsingFiles(true);
    try {
      const batch = await parsePayrollBatch(files, {
        collaborators: visibleCollaborators
      });
      setPreviewBatch(batch);
      if (batch.competence) setPreviewCompetence(batch.competence);
      if (batch.payrollType) setPreviewPayrollType(batch.payrollType);

      if (!batch.ok) {
        showToast(
          'error',
          batch.errors[0] ||
            'Não foi possível identificar lançamentos contábeis válidos nos arquivos selecionados.'
        );
      } else {
        showToast(
          'success',
          `Leitura concluída: ${batch.entries.length} colaborador(es) e ${batch.guides.length} guia(s) identificadas!`
        );
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      showToast('error', `Erro na leitura dos arquivos contábeis: ${msg}`);
    } finally {
      setParsingFiles(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleParsePastedText = async () => {
    const text = pastedAccountingText.trim();
    if (!text) {
      showToast('info', 'Cole o conteúdo textual do holerite, planilha CSV, GFD ou DARF antes de processar.');
      return;
    }
    setParsingFiles(true);
    try {
      const batch = await parsePayrollBatch(
        [{ fileName: 'Texto_Contabil_Colado.txt', text }],
        { collaborators: visibleCollaborators }
      );
      setPreviewBatch(batch);
      if (batch.competence) setPreviewCompetence(batch.competence);
      if (batch.payrollType) setPreviewPayrollType(batch.payrollType);
      if (batch.ok) {
        setShowPasteBox(false);
        showToast('success', `Texto processado: ${batch.entries.length} holerite(s)/linha(s) e ${batch.guides.length} guia(s)!`);
      } else {
        showToast('error', batch.errors[0] || 'Layout textual não reconhecido.');
      }
    } finally {
      setParsingFiles(false);
    }
  };

  const handleManualReassignCollaborator = (entryIdx: number, nextProfileId: string) => {
    if (!previewBatch) return;
    const chosen = collaborators.find((c) => c.id === nextProfileId) || null;
    const nextEntries = previewBatch.entries.map((entry, idx) => {
      if (idx !== entryIdx) return entry;
      if (!chosen) {
        return {
          ...entry,
          profileId: null,
          matchConfidence: 0,
          matchedBy: 'unmatched' as const
        };
      }
      return {
        ...entry,
        profileId: chosen.id,
        collaboratorCpf: entry.collaboratorCpf || chosen.cpf || null,
        accountingCode: entry.accountingCode || chosen.accountingCode || null,
        roleTitle: entry.roleTitle || chosen.cargoName || null,
        matchConfidence: 100,
        matchedBy: 'exact_name' as const
      };
    });

    const matchedCount = nextEntries.filter((e) => Boolean(e.profileId)).length;
    setPreviewBatch({
      ...previewBatch,
      entries: nextEntries,
      totals: {
        ...previewBatch.totals,
        matchedCount,
        unmatchedCount: nextEntries.length - matchedCount
      }
    });
  };

  const handleReRunAutoMatch = () => {
    if (!previewBatch) return;
    const rematched = matchParsedEntriesToCollaborators(
      previewBatch.entries,
      visibleCollaborators
    );
    const matchedCount = rematched.filter((e) => Boolean(e.profileId)).length;
    setPreviewBatch({
      ...previewBatch,
      entries: rematched,
      totals: {
        ...previewBatch.totals,
        matchedCount,
        unmatchedCount: rematched.length - matchedCount
      }
    });
    showToast('info', `Conciliação reexecutada: ${matchedCount}/${rematched.length} vinculados.`);
  };

  const handleConfirmAndSaveBatch = async () => {
    if (!activeTenantId || !previewBatch) return;
    const cleanComp = previewCompetence.trim();
    if (!/^[0-9]{4}-(0[1-9]|1[0-3])$/.test(cleanComp)) {
      showToast('error', 'Informe uma competência válida no formato AAAA-MM (ex.: 2026-12).');
      return;
    }

    setSavingBatch(true);
    try {
      const normalizedBatch: ParsedPayrollImportBatch = {
        ...previewBatch,
        competence: cleanComp,
        payrollType: previewPayrollType,
        entries: previewBatch.entries.map((e) => ({ ...e, competence: cleanComp }))
      };

      const saved = await saveImportedPayrollBatch(activeTenantId, normalizedBatch, {
        unitId: overview?.activeUnitId || null,
        competence: cleanComp,
        payrollType: previewPayrollType,
        syncCollaboratorSalariesAndDocs: syncCollaboratorsOnSave
      });

      showToast(
        'success',
        `Competência ${formatCompetenceLabel(cleanComp)} (${PAYROLL_TYPE_LABELS[previewPayrollType]}) gravada com ${saved.entries.length} lançamento(s)${
          saved.syncedCollaboratorsCount > 0
            ? ` e ${saved.syncedCollaboratorsCount} ficha(s) 360º atualizadas`
            : ''
        }!`
      );
      setPreviewBatch(null);
      setSelectedCompetencyId(saved.competency.id);
      await loadData();
      setActiveTab('history');
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      showToast('error', `Erro ao gravar competência da folha: ${msg}`);
    } finally {
      setSavingBatch(false);
    }
  };

  const handleDeleteCompetency = async (comp: HrPayrollCompetency) => {
    if (!activeTenantId) return;
    const ok = window.confirm(
      `Deseja remover a importação da competência ${formatCompetenceLabel(comp.competence)} (${PAYROLL_TYPE_LABELS[comp.payrollType]})? Os cadastros dos colaboradores não serão afetados.`
    );
    if (!ok) return;

    try {
      await deletePayrollCompetency(activeTenantId, comp.id);
      showToast('info', `Competência ${formatCompetenceLabel(comp.competence)} removida.`);
      if (selectedCompetencyId === comp.id) setSelectedCompetencyId(null);
      await loadData();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      showToast('error', `Erro ao excluir competência: ${msg}`);
    }
  };

  // Projected 42h / Divisor 210 Payroll Mirror vs Accounting Import
  const projectedRows = useMemo<ProjectedCollaboratorRow[]>(() => {
    const settings = overview?.settings;
    const weeklyHours = settings?.legalWeeklyHours || 42;
    const legalDailyMin = settings?.legalDailyMinutes || 504;
    const divisor = settings?.monthlyDivisor || 210;
    const nightRate = settings?.nightShiftRate ?? 0.2;
    const fgtsRate = settings?.fgtsRate ?? 0.08;
    const vtMaxRate = settings?.vtMaxDiscountRate ?? 0.06;

    const slotByProfileId = new Map<string, WorkforceSlot>();
    for (const s of workforceSlots) {
      if (s.profileId && s.status !== 'inactive') {
        slotByProfileId.set(s.profileId, s);
      }
    }

    const importedByProfileId = new Map<string, HrPayrollEntry>();
    for (const imp of comparisonEntries) {
      if (imp.profileId) importedByProfileId.set(imp.profileId, imp);
    }

    return visibleCollaborators.map((collab) => {
      const slot = slotByProfileId.get(collab.id);
      const baseSalary =
        collab.baseSalary && collab.baseSalary > 0
          ? collab.baseSalary
          : slot?.baseSalary || 0;

      let projectedOvertimeMonthly = 0;
      let projectedNightShiftMonthly = 0;
      let projectedDsrMonthly = 0;
      let shiftLabel = '8h24m/dia (Sem HE fixa)';

      if (slot && baseSalary > 0) {
        const calc = calculateWorkforceSlotHoursAndCost({
          ...slot,
          baseSalary,
          weeklyLegalHours: slot.weeklyLegalHours || weeklyHours,
          legalDailyMinutes: slot.legalDailyMinutes || legalDailyMin,
          monthlyDivisor: slot.monthlyDivisor || divisor,
          nightShiftRate: nightRate
        });

        projectedOvertimeMonthly = Number(calc.monthlyOvertimeBaseValue || 0);
        projectedDsrMonthly = Number(calc.monthlyOvertimeDsrValue || 0);
        projectedNightShiftMonthly = Number(calc.monthlyNightShiftAllowanceValue || 0);
        shiftLabel = `${slot.contractualStartTime}–${slot.contractualEndTime} (${slot.breakMinutes}m int.)`;
      }

      const projectedGross = Number(
        (
          baseSalary +
          projectedOvertimeMonthly +
          projectedNightShiftMonthly +
          projectedDsrMonthly
        ).toFixed(2)
      );

      const inssRes = calculateInss2026(projectedGross);
      const irrfRes = calculateIrrf2026({
        grossTaxable: projectedGross,
        inssDiscount: inssRes.totalDiscount,
        dependentsCount: collab.dependentsCount
      });

      const vtMonthlyCost = collab.vtOptIn && collab.vtDaily > 0 ? collab.vtDaily * 22 : 0;
      const vtDiscount =
        vtMonthlyCost > 0
          ? Number(Math.min(vtMonthlyCost, baseSalary * vtMaxRate).toFixed(2))
          : 0;

      const projectedNet = Number(
        Math.max(
          0,
          projectedGross - inssRes.totalDiscount - irrfRes.totalTax - vtDiscount
        ).toFixed(2)
      );
      const fgtsEmployer = Number((projectedGross * fgtsRate).toFixed(2));
      const employerVtExcess = Math.max(0, vtMonthlyCost - vtDiscount);
      const benefitsEmployer = Number(
        (
          employerVtExcess +
          (collab.vrDaily > 0 ? collab.vrDaily * 22 : 0) +
          (collab.vaMonthly || 0) +
          (collab.healthBenefitMonthly || 0)
        ).toFixed(2)
      );
      const totalEmployerCost = Number(
        (projectedGross + fgtsEmployer + benefitsEmployer).toFixed(2)
      );

      const imp = importedByProfileId.get(collab.id);
      const importedGross = imp ? Number((imp.grossEarningsCents / 100).toFixed(2)) : null;
      const importedNet = imp ? Number((imp.netCents / 100).toFixed(2)) : null;
      const grossDelta =
        importedGross !== null ? Number((importedGross - projectedGross).toFixed(2)) : null;

      return {
        profileId: collab.id,
        name: collab.name,
        isTerminated: isTerminatedCollaborator(collab),
        cargoName: collab.cargoName || slot?.roleTitle || 'Operador',
        slotCode: collab.slotCode || slot?.slotCode || null,
        shiftLabel,
        baseSalary,
        projectedOvertimeMonthly,
        projectedNightShiftMonthly,
        projectedDsrMonthly,
        projectedGross,
        inssDiscount: inssRes.totalDiscount,
        irrfDiscount: irrfRes.totalTax,
        irrfMethod: irrfRes.deductionMethod,
        vtDiscount,
        projectedNet,
        fgtsEmployer,
        benefitsEmployer,
        totalEmployerCost,
        importedGross,
        importedNet,
        grossDelta
      };
    });
  }, [visibleCollaborators, workforceSlots, overview, comparisonEntries]);

  const simulatorTotals = useMemo(() => {
    const kpiRows = showTerminated
      ? projectedRows
      : projectedRows.filter((r) => !r.isTerminated);
    return kpiRows.reduce(
      (acc, r) => {
        acc.baseSalary += r.baseSalary;
        acc.overtime += r.projectedOvertimeMonthly + r.projectedDsrMonthly;
        acc.night += r.projectedNightShiftMonthly;
        acc.gross += r.projectedGross;
        acc.inss += r.inssDiscount;
        acc.irrf += r.irrfDiscount;
        acc.net += r.projectedNet;
        acc.fgts += r.fgtsEmployer;
        acc.employerCost += r.totalEmployerCost;
        return acc;
      },
      {
        baseSalary: 0,
        overtime: 0,
        night: 0,
        gross: 0,
        inss: 0,
        irrf: 0,
        net: 0,
        fgts: 0,
        employerCost: 0
      }
    );
  }, [projectedRows, showTerminated]);

  const companyDisplayName =
    overview?.companyName || tenantInfo?.name || 'Estabelecimento';
  const readinessPendingCount =
    (overview?.readiness.missingEstablishmentItems.length || 0) +
    (overview?.readiness.missingCollaboratorItems.length || 0);

  return (
    <div className="h-full w-full overflow-y-auto bg-slate-50 dark:bg-[#0b141a] text-slate-900 dark:text-white">
      <div className="max-w-[1600px] mx-auto px-4 sm:px-6 lg:px-8 py-6 space-y-6">
        {/* Toast */}
        {toast && (
          <div
            className={`fixed bottom-5 right-5 z-50 max-w-md px-4 py-3 rounded-2xl border shadow-2xl backdrop-blur-md flex items-center gap-3 text-xs font-bold ${
              toast.type === 'error'
                ? 'bg-rose-950/95 border-rose-500/50 text-rose-200'
                : toast.type === 'info'
                  ? 'bg-slate-900/95 border-indigo-500/50 text-indigo-200'
                  : 'bg-emerald-950/95 border-emerald-500/50 text-emerald-200'
            }`}
          >
            {toast.type === 'error' ? (
              <AlertTriangle size={16} className="text-rose-400 shrink-0" />
            ) : (
              <CheckCircle2 size={16} className="text-emerald-400 shrink-0" />
            )}
            <span className="flex-1 leading-relaxed">{toast.message}</span>
            <button type="button" onClick={() => setToast(null)}>
              <X size={14} />
            </button>
          </div>
        )}

        {/* Shared RH Header Navigation */}
        <div className="flex items-center gap-3">
          {outletCtx?.setShowMainSidebar && (
            <button
              type="button"
              onClick={() => outletCtx.setShowMainSidebar!(!outletCtx.showMainSidebar)}
              className="lg:hidden p-2.5 rounded-xl border border-slate-200 dark:border-white/10 bg-white dark:bg-[#111b21] text-slate-600 dark:text-slate-300 shrink-0"
            >
              <Menu size={18} />
            </button>
          )}
          <div className="flex-1 min-w-0">
            <RhModuleHeaderNav
              active="folha"
              tenantName={companyDisplayName}
              readinessScorePercent={overview?.readiness.scorePercent ?? null}
              pendingCount={readinessPendingCount}
              onOpenParameterization={() => navigate('/rh/configuracoes')}
            />
          </div>
        </div>

        {/* Hero & Sub-Tabs Switcher */}
        <div className="p-5 sm:p-6 rounded-3xl bg-white dark:bg-[#111b21] border border-slate-200 dark:border-white/10 shadow-sm space-y-5">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="flex items-start gap-3.5">
              <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-emerald-600 via-teal-600 to-indigo-600 flex items-center justify-center text-white shadow-lg shadow-emerald-600/20 shrink-0">
                <Receipt size={23} />
              </div>
              <div>
                <div className="flex items-center gap-2 flex-wrap">
                  <h1 className="text-lg sm:text-xl font-black text-slate-900 dark:text-white">
                    Folha Salarial 42h & Integração Contábil
                  </h1>
                  <span className="px-2.5 py-0.5 rounded-full bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 border border-indigo-500/30 text-[11px] font-bold">
                    EC 141/2026 • {overview?.settings.legalWeeklyHours || 42}h (8h24m/dia) • Div{' '}
                    {overview?.settings.monthlyDivisor || 210}
                  </span>
                </div>
                <p className="text-xs text-slate-500 dark:text-[#8696a0] mt-1 max-w-3xl">
                  Importe planilhas de Resumo da Folha (`.xlsx`/`.csv`), Holerites PDF, Guias GFD FGTS e DARF (0561/1082) diretamente no navegador, concilie com os colaboradores 360º e audite contra o espelho projetado 5x2.
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setShowTerminated((prev) => !prev)}
                className={`px-3.5 py-2 rounded-xl border text-xs font-bold flex items-center gap-1.5 transition ${
                  showTerminated
                    ? 'bg-amber-500/15 border-amber-500/50 text-amber-700 dark:text-amber-300 shadow-sm'
                    : 'border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#182229] text-slate-600 dark:text-slate-300 hover:border-amber-500/40'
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
              <button
                type="button"
                onClick={() => void loadData()}
                className="px-3 py-2 rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#182229] text-xs font-bold flex items-center gap-1.5"
              >
                <RefreshCw size={14} className={loading ? 'animate-spin text-indigo-500' : 'text-indigo-500'} />
                Sincronizar
              </button>
              <button
                type="button"
                onClick={() => navigate('/rh/colaboradores')}
                className="px-3.5 py-2 rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#182229] hover:border-indigo-400 text-xs font-bold flex items-center gap-1.5"
              >
                <Users size={14} className="text-indigo-500" />
                Fichas 360º
              </button>
            </div>
          </div>

          {/* 3 Main Tabs */}
          <div className="flex flex-wrap gap-2 pt-1 border-t border-slate-100 dark:border-white/5">
            <button
              type="button"
              onClick={() => setActiveTab('importer')}
              className={`px-4 py-2.5 rounded-2xl text-xs font-black flex items-center gap-2 transition-all ${
                activeTab === 'importer'
                  ? 'bg-gradient-to-r from-indigo-600 to-emerald-600 text-white shadow-md shadow-indigo-600/20'
                  : 'bg-slate-100 dark:bg-[#182229] text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-white/10'
              }`}
            >
              <Upload size={15} />
              Central de Importação da Contabilidade
            </button>

            <button
              type="button"
              onClick={() => setActiveTab('simulator_42h')}
              className={`px-4 py-2.5 rounded-2xl text-xs font-black flex items-center gap-2 transition-all ${
                activeTab === 'simulator_42h'
                  ? 'bg-gradient-to-r from-indigo-600 to-emerald-600 text-white shadow-md shadow-indigo-600/20'
                  : 'bg-slate-100 dark:bg-[#182229] text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-white/10'
              }`}
            >
              <Calculator size={15} />
              Simulador & Espelho Projetado (42h / Div 210)
            </button>

            <button
              type="button"
              onClick={() => setActiveTab('history')}
              className={`px-4 py-2.5 rounded-2xl text-xs font-black flex items-center gap-2 transition-all ${
                activeTab === 'history'
                  ? 'bg-gradient-to-r from-indigo-600 to-emerald-600 text-white shadow-md shadow-indigo-600/20'
                  : 'bg-slate-100 dark:bg-[#182229] text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-white/10'
              }`}
            >
              <History size={15} />
              Competências Gravadas ({overview?.payrollCompetencies.length || 0})
            </button>
          </div>
        </div>

        {/* TAB 1: CENTRAL DE IMPORTAÇÃO & CONCILIAÇÃO CONTÁBIL */}
        {activeTab === 'importer' && (
          <div className="space-y-6">
            {/* Dropzone */}
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setIsDragging(true);
              }}
              onDragLeave={() => setIsDragging(false)}
              onDrop={(e) => {
                e.preventDefault();
                setIsDragging(false);
                if (e.dataTransfer.files?.length) {
                  void handleFilesSelected(e.dataTransfer.files);
                }
              }}
              className={`p-8 rounded-3xl border-2 border-dashed transition-all text-center space-y-4 ${
                isDragging
                  ? 'border-emerald-500 bg-emerald-500/10'
                  : 'border-slate-300 dark:border-white/15 bg-white dark:bg-[#111b21] hover:border-indigo-500/60'
              }`}
            >
              <input
                ref={fileInputRef}
                type="file"
                multiple
                accept=".xlsx,.xls,.csv,.pdf,.txt"
                onChange={(e) => e.target.files && void handleFilesSelected(e.target.files)}
                className="hidden"
              />

              <div className="w-14 h-14 mx-auto rounded-2xl bg-gradient-to-br from-indigo-500/15 to-emerald-500/15 border border-indigo-500/30 flex items-center justify-center text-indigo-600 dark:text-indigo-300">
                {parsingFiles ? (
                  <RefreshCw size={26} className="animate-spin" />
                ) : (
                  <FileSpreadsheet size={26} />
                )}
              </div>

              <div className="max-w-xl mx-auto space-y-1.5">
                <h2 className="text-base font-black text-slate-900 dark:text-white">
                  Arraste os arquivos enviados pela Contabilidade ou clique para selecionar
                </h2>
                <p className="text-xs text-slate-500 dark:text-[#8696a0] leading-relaxed">
                  Aceita lote simultâneo de <strong>Planilha Resumo da Folha (`.xlsx`, `.xls`, `.csv`)</strong>,{' '}
                  <strong>Holerites Digitais (`.pdf`, `.txt`)</strong>,{' '}
                  <strong>Guia GFD FGTS Digital (`.pdf`)</strong> e{' '}
                  <strong>DARF Previdenciário/IRRF 1082 & 0561 (`.pdf`)</strong>. Processamento 100% seguro no navegador.
                </p>
              </div>

              <div className="flex flex-wrap items-center justify-center gap-3 pt-1">
                <button
                  type="button"
                  disabled={parsingFiles}
                  onClick={() => fileInputRef.current?.click()}
                  className="px-5 py-2.5 rounded-xl bg-gradient-to-r from-indigo-600 to-emerald-600 hover:from-indigo-500 hover:to-emerald-500 text-white text-xs font-black shadow-lg shadow-indigo-600/20 flex items-center gap-2"
                >
                  <Upload size={15} />
                  {parsingFiles ? 'Interpretando Arquivos...' : 'Selecionar Arquivos (.XLSX, .CSV, .PDF)'}
                </button>

                <button
                  type="button"
                  onClick={() => setShowPasteBox((v) => !v)}
                  className="px-4 py-2.5 rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#182229] text-xs font-bold text-slate-700 dark:text-slate-200 flex items-center gap-1.5"
                >
                  <ClipboardPaste size={14} className="text-indigo-500" />
                  Colar Texto de Holerite / CSV
                </button>
              </div>

              {showPasteBox && (
                <div className="max-w-3xl mx-auto pt-4 text-left space-y-2.5">
                  <textarea
                    rows={6}
                    value={pastedAccountingText}
                    onChange={(e) => setPastedAccountingText(e.target.value)}
                    placeholder="Cole aqui o texto copiado de um PDF de holerites, guia GFD FGTS, DARF ou linhas CSV separadas por ponto-e-vírgula..."
                    className="w-full p-3.5 rounded-2xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#182229] text-xs font-mono"
                  />
                  <div className="flex justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setShowPasteBox(false)}
                      className="px-3 py-1.5 rounded-xl text-xs font-bold text-slate-500"
                    >
                      Fechar
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleParsePastedText()}
                      className="px-4 py-2 rounded-xl bg-indigo-600 text-white text-xs font-black"
                    >
                      Processar Texto Contábil
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* INTERACTIVE PREVIEW & RECONCILIATION PANEL */}
            {previewBatch && (
              <div className="p-5 sm:p-6 rounded-3xl bg-white dark:bg-[#111b21] border-2 border-indigo-500/40 shadow-xl space-y-5">
                <div className="flex flex-wrap items-start justify-between gap-4 pb-4 border-b border-slate-200 dark:border-white/10">
                  <div className="space-y-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="px-2.5 py-0.5 rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 text-[11px] font-black">
                        Pré-Visualização & Conciliação Contábil
                      </span>
                      <span className="text-xs font-bold text-slate-500">
                        Formato detectado: {previewBatch.detectedFormat}
                      </span>
                    </div>
                    <h3 className="text-base font-black text-slate-900 dark:text-white">
                      Confira os vínculos e valores antes de gravar a competência
                    </h3>
                  </div>

                  <div className="flex flex-wrap items-center gap-3">
                    <div>
                      <label className="block text-[10px] font-bold uppercase text-slate-400 mb-0.5">
                        Competência (AAAA-MM)
                      </label>
                      <input
                        type="month"
                        value={previewCompetence.endsWith('-13') ? `${previewCompetence.slice(0, 4)}-12` : previewCompetence}
                        onChange={(e) => setPreviewCompetence(e.target.value)}
                        className="px-3 py-1.5 rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#182229] text-xs font-black"
                      />
                    </div>

                    <div>
                      <label className="block text-[10px] font-bold uppercase text-slate-400 mb-0.5">
                        Tipo de Folha
                      </label>
                      <select
                        value={previewPayrollType}
                        onChange={(e) => setPreviewPayrollType(e.target.value as HrPayrollType)}
                        className="px-3 py-1.5 rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#182229] text-xs font-black"
                      >
                        {Object.entries(PAYROLL_TYPE_LABELS).map(([k, label]) => (
                          <option key={k} value={k}>
                            {label}
                          </option>
                        ))}
                      </select>
                    </div>

                    <button
                      type="button"
                      onClick={handleReRunAutoMatch}
                      className="mt-4 px-3 py-1.5 rounded-xl border border-slate-200 dark:border-white/10 text-xs font-bold flex items-center gap-1.5"
                    >
                      <Link2 size={13} className="text-indigo-500" />
                      Reconciliar
                    </button>
                  </div>
                </div>

                {/* Warnings / Errors */}
                {(previewBatch.warnings.length > 0 || previewBatch.errors.length > 0) && (
                  <div className="p-3.5 rounded-2xl bg-amber-500/10 border border-amber-500/30 text-xs space-y-1">
                    {previewBatch.errors.map((err, i) => (
                      <div key={`e-${i}`} className="text-rose-600 dark:text-rose-300 font-bold">
                        • {err}
                      </div>
                    ))}
                    {previewBatch.warnings.map((w, i) => (
                      <div key={`w-${i}`} className="text-amber-700 dark:text-amber-300">
                        • {w}
                      </div>
                    ))}
                  </div>
                )}

                {/* Summary KPI Strip */}
                <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-6 gap-3">
                  <div className="p-3.5 rounded-2xl bg-slate-50 dark:bg-[#182229] border border-slate-200 dark:border-white/10">
                    <span className="text-[10px] font-bold uppercase text-slate-400">
                      Conciliação 360º
                    </span>
                    <div className="text-sm font-black mt-0.5">
                      <span className="text-emerald-600 dark:text-emerald-400">
                        {previewBatch.totals.matchedCount} vinculados
                      </span>
                      {previewBatch.totals.unmatchedCount > 0 && (
                        <span className="text-amber-500 ml-1">
                          • {previewBatch.totals.unmatchedCount} pendente(s)
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="p-3.5 rounded-2xl bg-slate-50 dark:bg-[#182229] border border-slate-200 dark:border-white/10">
                    <span className="text-[10px] font-bold uppercase text-slate-400">
                      Total Proventos (Bruto)
                    </span>
                    <div className="text-sm font-black text-slate-900 dark:text-white mt-0.5">
                      {formatCentsBRL(previewBatch.totals.totalGrossCents)}
                    </div>
                  </div>

                  <div className="p-3.5 rounded-2xl bg-slate-50 dark:bg-[#182229] border border-slate-200 dark:border-white/10">
                    <span className="text-[10px] font-bold uppercase text-slate-400">
                      HE + Adic. Noturno
                    </span>
                    <div className="text-sm font-black text-amber-600 dark:text-amber-300 mt-0.5">
                      {formatCentsBRL(
                        previewBatch.totals.totalOvertimeCents +
                          previewBatch.totals.totalNightShiftCents
                      )}
                    </div>
                  </div>

                  <div className="p-3.5 rounded-2xl bg-slate-50 dark:bg-[#182229] border border-slate-200 dark:border-white/10">
                    <span className="text-[10px] font-bold uppercase text-slate-400">
                      INSS + IRRF Retidos
                    </span>
                    <div className="text-sm font-black text-rose-600 dark:text-rose-300 mt-0.5">
                      {formatCentsBRL(
                        previewBatch.totals.totalInssEmployeeCents +
                          previewBatch.totals.totalIrrfCents
                      )}
                    </div>
                  </div>

                  <div className="p-3.5 rounded-2xl bg-slate-50 dark:bg-[#182229] border border-slate-200 dark:border-white/10">
                    <span className="text-[10px] font-bold uppercase text-slate-400">
                      Líquido a Pagar
                    </span>
                    <div className="text-sm font-black text-emerald-600 dark:text-emerald-400 mt-0.5">
                      {formatCentsBRL(previewBatch.totals.totalNetCents)}
                    </div>
                  </div>

                  <div className="p-3.5 rounded-2xl bg-slate-50 dark:bg-[#182229] border border-slate-200 dark:border-white/10">
                    <span className="text-[10px] font-bold uppercase text-slate-400">
                      FGTS / Guias (GFD + DARF)
                    </span>
                    <div className="text-sm font-black text-indigo-600 dark:text-indigo-300 mt-0.5">
                      {formatCentsBRL(
                        previewBatch.totals.totalFgtsCents + previewBatch.totals.darfTotalCents
                      )}
                    </div>
                  </div>
                </div>

                {/* Tax Guides Detected (GFD FGTS & DARF) */}
                {previewBatch.guides.length > 0 && (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    {previewBatch.guides.map((g, idx) => (
                      <div
                        key={`${g.docType}-${idx}`}
                        className="p-4 rounded-2xl bg-indigo-500/10 border border-indigo-500/30 flex items-center justify-between gap-3"
                      >
                        <div className="flex items-center gap-3">
                          <FileCheck2 size={20} className="text-indigo-500 shrink-0" />
                          <div>
                            <div className="text-xs font-black">
                              {g.docType === 'gfd_fgts'
                                ? 'Guia GFD — FGTS Digital'
                                : 'Guia DARF — INSS / IRRF (1082 / 0561)'}
                            </div>
                            <div className="text-[11px] text-slate-500 dark:text-slate-300">
                              Arquivo: {g.fileName}
                              {g.dueDate ? ` • Vencimento: ${g.dueDate}` : ''}
                            </div>
                          </div>
                        </div>
                        <div className="text-right">
                          <div className="text-sm font-black text-indigo-700 dark:text-indigo-200">
                            {formatCentsBRL(g.totalCents)}
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                {/* Parsed Payroll Entries Reconciliation Table */}
                {previewBatch.entries.length > 0 && (
                  <div className="rounded-2xl border border-slate-200 dark:border-white/10 overflow-hidden">
                    <div className="overflow-x-auto">
                      <table className="w-full text-left border-collapse text-xs">
                        <thead>
                          <tr className="bg-slate-50 dark:bg-[#182229] border-b border-slate-200 dark:border-white/10 text-[10px] font-black uppercase text-slate-500">
                            <th className="py-3 px-3">Colaborador no Arquivo</th>
                            <th className="py-3 px-3">Vínculo Ficha 360º</th>
                            <th className="py-3 px-2.5 text-right">Sal. Base</th>
                            <th className="py-3 px-2.5 text-right">HE 50/100%</th>
                            <th className="py-3 px-2.5 text-right">Noturno</th>
                            <th className="py-3 px-2.5 text-right">DSR</th>
                            <th className="py-3 px-2.5 text-right">INSS</th>
                            <th className="py-3 px-2.5 text-right">IRRF</th>
                            <th className="py-3 px-2.5 text-right">VT / Vales</th>
                            <th className="py-3 px-2.5 text-right">Bruto</th>
                            <th className="py-3 px-2.5 text-right">Descontos</th>
                            <th className="py-3 px-2.5 text-right">Líquido</th>
                            <th className="py-3 px-2.5 text-right">FGTS</th>
                            <th className="py-3 px-2.5 text-center">Rubricas</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 dark:divide-white/5">
                          {previewBatch.entries.map((entry, idx) => (
                            <tr
                              key={`${entry.collaboratorName}-${idx}`}
                              className="hover:bg-slate-50/70 dark:hover:bg-white/[0.02]"
                            >
                              <td className="py-2.5 px-3">
                                <div className="font-black text-slate-900 dark:text-white">
                                  {entry.collaboratorName}
                                </div>
                                <div className="text-[10px] text-slate-400">
                                  {entry.accountingCode ? `Cód. ${entry.accountingCode} ` : ''}
                                  {entry.collaboratorCpf ? `• CPF ${entry.collaboratorCpf} ` : ''}
                                  {entry.roleTitle ? `• ${entry.roleTitle}` : ''}
                                </div>
                              </td>

                              <td className="py-2.5 px-3 min-w-[220px]">
                                <select
                                  value={entry.profileId || ''}
                                  onChange={(e) =>
                                    handleManualReassignCollaborator(idx, e.target.value)
                                  }
                                  className={`w-full px-2.5 py-1.5 rounded-lg border text-[11px] font-bold ${
                                    entry.profileId
                                      ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-800 dark:text-emerald-200'
                                      : 'border-amber-500/50 bg-amber-500/10 text-amber-800 dark:text-amber-200'
                                  }`}
                                >
                                  <option value="">— Não vinculado (Selecionar) —</option>
                                  {collaborators
                                    .filter(
                                      (c) =>
                                        visibleCollaborators.some((vc) => vc.id === c.id) ||
                                        entry.profileId === c.id
                                    )
                                    .map((c) => (
                                      <option key={c.id} value={c.id}>
                                        {c.name} {c.slotCode ? `(#${c.slotCode})` : ''}
                                        {isTerminatedCollaborator(c) ? ' [Desligado]' : ''}
                                      </option>
                                    ))}
                                </select>
                                {entry.profileId && (
                                  <div className="text-[10px] text-emerald-600 dark:text-emerald-400 mt-0.5">
                                    Confiança {entry.matchConfidence}% ({entry.matchedBy})
                                  </div>
                                )}
                              </td>

                              <td className="py-2.5 px-2.5 text-right font-semibold">
                                {formatCentsBRL(entry.baseSalaryCents)}
                              </td>
                              <td className="py-2.5 px-2.5 text-right text-amber-600 dark:text-amber-300 font-semibold">
                                {formatCentsBRL(entry.overtimeCents)}
                              </td>
                              <td className="py-2.5 px-2.5 text-right">
                                {formatCentsBRL(entry.nightShiftCents)}
                              </td>
                              <td className="py-2.5 px-2.5 text-right">
                                {formatCentsBRL(entry.dsrCents)}
                              </td>
                              <td className="py-2.5 px-2.5 text-right text-rose-600 dark:text-rose-300">
                                {formatCentsBRL(entry.inssDiscountCents)}
                              </td>
                              <td className="py-2.5 px-2.5 text-right text-rose-600 dark:text-rose-300">
                                {formatCentsBRL(entry.irrfDiscountCents)}
                              </td>
                              <td className="py-2.5 px-2.5 text-right">
                                {formatCentsBRL(
                                  entry.vtDiscountCents + entry.advancesValesDiscountCents
                                )}
                              </td>
                              <td className="py-2.5 px-2.5 text-right font-bold">
                                {formatCentsBRL(entry.grossEarningsCents)}
                              </td>
                              <td className="py-2.5 px-2.5 text-right text-rose-600 dark:text-rose-300">
                                {formatCentsBRL(entry.totalDiscountsCents)}
                              </td>
                              <td className="py-2.5 px-2.5 text-right font-black text-emerald-600 dark:text-emerald-400">
                                {formatCentsBRL(entry.netCents)}
                              </td>
                              <td className="py-2.5 px-2.5 text-right text-indigo-600 dark:text-indigo-300">
                                {formatCentsBRL(entry.fgtsCents)}
                              </td>
                              <td className="py-2.5 px-2.5 text-center">
                                <button
                                  type="button"
                                  onClick={() => setInspectingEntry(entry)}
                                  className="p-1.5 rounded-lg bg-slate-100 dark:bg-[#182229] hover:text-indigo-500"
                                  title="Ver rubricas detalhadas"
                                >
                                  <Eye size={13} />
                                </button>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}

                {/* Auto-Sync Checkbox & Save Action */}
                <div className="pt-3 border-t border-slate-200 dark:border-white/10 flex flex-wrap items-center justify-between gap-4">
                  <label className="inline-flex items-center gap-2.5 text-xs font-bold text-slate-700 dark:text-slate-200 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={syncCollaboratorsOnSave}
                      onChange={(e) => setSyncCollaboratorsOnSave(e.target.checked)}
                      className="w-4 h-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                    />
                    <span>
                      Atualizar automaticamente <strong>Salário Base, CPF, CBO e Código Contábil</strong> na Ficha 360º (e Escala 5x2) dos colaboradores vinculados
                    </span>
                  </label>

                  <div className="flex items-center gap-2.5">
                    <button
                      type="button"
                      onClick={() => setPreviewBatch(null)}
                      className="px-4 py-2.5 rounded-xl border border-slate-200 dark:border-white/10 text-xs font-bold"
                    >
                      Descartar Prévia
                    </button>
                    <button
                      type="button"
                      disabled={savingBatch || !previewBatch.ok}
                      onClick={() => void handleConfirmAndSaveBatch()}
                      className="px-5 py-2.5 rounded-xl bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 disabled:opacity-50 text-white text-xs font-black shadow-lg shadow-emerald-600/25 flex items-center gap-2"
                    >
                      {savingBatch ? (
                        <RefreshCw size={14} className="animate-spin" />
                      ) : (
                        <ShieldCheck size={15} />
                      )}
                      {savingBatch ? 'Gravando Competência...' : 'Confirmar & Gravar Competência'}
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        {/* TAB 2: SIMULADOR & ESPELHO PROJETADO DA FOLHA (LEI 5X2 • 42H / DIVISOR 210) */}
        {activeTab === 'simulator_42h' && (
          <div className="space-y-5">
            <div className="p-5 rounded-3xl bg-white dark:bg-[#111b21] border border-slate-200 dark:border-white/10 shadow-sm flex flex-wrap items-center justify-between gap-4">
              <div className="flex items-start gap-3">
                <div className="w-10 h-10 rounded-2xl bg-indigo-500/15 text-indigo-600 dark:text-indigo-300 flex items-center justify-center shrink-0">
                  <Scale size={19} />
                </div>
                <div>
                  <h2 className="text-sm sm:text-base font-black text-slate-900 dark:text-white">
                    Espelho Projetado da Folha (EC 141/2026 • {overview?.settings.legalWeeklyHours || 42}h • 8h 24m/dia • Divisor{' '}
                    {overview?.settings.monthlyDivisor || 210})
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-[#8696a0]">
                    Calcula INSS 2026 progressivo, IRRF 2026 (c/ Desconto Simplificado R$ 607,20), Horas Extras contratuais acima de 8h24m/dia, Adicional Noturno (22h–05h, 52m30s) e compara com a folha contábil importada.
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <span className="text-xs font-bold text-slate-500">Comparar c/ competência:</span>
                <input
                  type="month"
                  value={simulatorCompetence}
                  onChange={(e) => setSimulatorCompetence(e.target.value)}
                  className="px-3 py-2 rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#182229] text-xs font-black"
                />
              </div>
            </div>

            {/* Projected Totals KPI Cards */}
            <div className="grid grid-cols-2 lg:grid-cols-5 gap-3.5">
              <div className="p-4 rounded-3xl bg-white dark:bg-[#111b21] border border-slate-200 dark:border-white/10">
                <span className="text-[10px] font-bold uppercase text-slate-400">
                  Salários Base
                </span>
                <div className="text-lg font-black mt-1">
                  {formatReaisBRL(simulatorTotals.baseSalary)}
                </div>
              </div>
              <div className="p-4 rounded-3xl bg-white dark:bg-[#111b21] border border-slate-200 dark:border-white/10">
                <span className="text-[10px] font-bold uppercase text-slate-400">
                  HE 42h + DSR + Noturno
                </span>
                <div className="text-lg font-black text-amber-600 dark:text-amber-400 mt-1">
                  {formatReaisBRL(simulatorTotals.overtime + simulatorTotals.night)}
                </div>
              </div>
              <div className="p-4 rounded-3xl bg-white dark:bg-[#111b21] border border-slate-200 dark:border-white/10">
                <span className="text-[10px] font-bold uppercase text-slate-400">
                  INSS + IRRF 2026
                </span>
                <div className="text-lg font-black text-rose-600 dark:text-rose-400 mt-1">
                  {formatReaisBRL(simulatorTotals.inss + simulatorTotals.irrf)}
                </div>
              </div>
              <div className="p-4 rounded-3xl bg-white dark:bg-[#111b21] border border-slate-200 dark:border-white/10">
                <span className="text-[10px] font-bold uppercase text-slate-400">
                  Líquido Projetado
                </span>
                <div className="text-lg font-black text-emerald-600 dark:text-emerald-400 mt-1">
                  {formatReaisBRL(simulatorTotals.net)}
                </div>
              </div>
              <div className="p-4 rounded-3xl bg-white dark:bg-[#111b21] border border-slate-200 dark:border-white/10">
                <span className="text-[10px] font-bold uppercase text-slate-400">
                  Custo Total Empresa (+FGTS/Benef.)
                </span>
                <div className="text-lg font-black text-indigo-600 dark:text-indigo-300 mt-1">
                  {formatReaisBRL(simulatorTotals.employerCost)}
                </div>
              </div>
            </div>

            {/* Projected Table */}
            <div className="rounded-3xl bg-white dark:bg-[#111b21] border border-slate-200 dark:border-white/10 shadow-sm overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="bg-slate-50 dark:bg-[#182229] border-b border-slate-200 dark:border-white/10 text-[10px] font-black uppercase text-slate-500">
                      <th className="py-3.5 px-4">Colaborador & Turno 5x2</th>
                      <th className="py-3.5 px-3 text-right">Salário Base</th>
                      <th className="py-3.5 px-3 text-right">HE 42h + DSR</th>
                      <th className="py-3.5 px-3 text-right">Adic. Noturno</th>
                      <th className="py-3.5 px-3 text-right">Bruto Proj.</th>
                      <th className="py-3.5 px-3 text-right">INSS 2026</th>
                      <th className="py-3.5 px-3 text-right">IRRF 2026</th>
                      <th className="py-3.5 px-3 text-right">Líquido Proj.</th>
                      <th className="py-3.5 px-3 text-right">FGTS 8%</th>
                      <th className="py-3.5 px-4 text-right">Folha Contábil ({formatCompetenceLabel(simulatorCompetence)})</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-white/5">
                    {projectedRows.map((row) => (
                      <tr
                        key={row.profileId}
                        className="hover:bg-slate-50/70 dark:hover:bg-white/[0.02]"
                      >
                        <td className="py-3 px-4">
                          <div className="flex flex-wrap items-center gap-1.5 font-black text-slate-900 dark:text-white">
                            <span>{row.name}</span>
                            {row.isTerminated && (
                              <span className="text-[10px] px-2 py-0.5 rounded-full bg-rose-500/15 text-rose-600 dark:text-rose-300 border border-rose-500/30 font-extrabold">
                                Desligado
                              </span>
                            )}
                            {row.slotCode && (
                              <span className="text-[10px] px-1.5 py-0.5 rounded bg-sky-500/15 text-sky-600 dark:text-sky-300">
                                #{row.slotCode}
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] text-slate-500">
                            {row.cargoName} • {row.shiftLabel}
                          </div>
                        </td>
                        <td className="py-3 px-3 text-right font-semibold">
                          {row.baseSalary > 0 ? (
                            formatReaisBRL(row.baseSalary)
                          ) : (
                            <button
                              type="button"
                              onClick={() =>
                                navigate(`/rh/colaboradores?profileId=${row.profileId}`)
                              }
                              className="text-amber-600 underline font-bold"
                            >
                              Definir
                            </button>
                          )}
                        </td>
                        <td className="py-3 px-3 text-right text-amber-600 dark:text-amber-300 font-semibold">
                          {formatReaisBRL(row.projectedOvertimeMonthly + row.projectedDsrMonthly)}
                        </td>
                        <td className="py-3 px-3 text-right">
                          {formatReaisBRL(row.projectedNightShiftMonthly)}
                        </td>
                        <td className="py-3 px-3 text-right font-bold">
                          {formatReaisBRL(row.projectedGross)}
                        </td>
                        <td className="py-3 px-3 text-right text-rose-600 dark:text-rose-300">
                          {formatReaisBRL(row.inssDiscount)}
                        </td>
                        <td className="py-3 px-3 text-right text-rose-600 dark:text-rose-300">
                          {formatReaisBRL(row.irrfDiscount)}
                        </td>
                        <td className="py-3 px-3 text-right font-black text-emerald-600 dark:text-emerald-400">
                          {formatReaisBRL(row.projectedNet)}
                        </td>
                        <td className="py-3 px-3 text-right text-indigo-600 dark:text-indigo-300">
                          {formatReaisBRL(row.fgtsEmployer)}
                        </td>
                        <td className="py-3 px-4 text-right">
                          {row.importedGross !== null ? (
                            <div>
                              <span className="font-bold">
                                {formatReaisBRL(row.importedGross)}
                              </span>
                              {row.grossDelta !== null && Math.abs(row.grossDelta) > 1 && (
                                <span
                                  className={`block text-[10px] font-bold ${
                                    row.grossDelta > 0 ? 'text-amber-500' : 'text-emerald-500'
                                  }`}
                                >
                                  {row.grossDelta > 0 ? '+' : ''}
                                  {formatReaisBRL(row.grossDelta)} vs proj.
                                </span>
                              )}
                            </div>
                          ) : (
                            <span className="text-[11px] text-slate-400">Não importada</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        {/* TAB 3: HISTÓRICO DE COMPETÊNCIAS GRAVADAS */}
        {activeTab === 'history' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            <div className="lg:col-span-4 space-y-3">
              {(overview?.payrollCompetencies || []).length === 0 ? (
                <div className="p-8 rounded-3xl bg-white dark:bg-[#111b21] border border-slate-200 dark:border-white/10 text-center space-y-3">
                  <FileText size={26} className="mx-auto text-slate-400" />
                  <p className="text-xs font-bold text-slate-500">
                    Nenhuma competência contábil importada ainda.
                  </p>
                  <button
                    type="button"
                    onClick={() => setActiveTab('importer')}
                    className="px-4 py-2 rounded-xl bg-indigo-600 text-white text-xs font-black inline-flex items-center gap-1.5"
                  >
                    Importar Primeira Folha
                    <ArrowRight size={13} />
                  </button>
                </div>
              ) : (
                (overview?.payrollCompetencies || []).map((comp) => {
                  const isSelected = comp.id === selectedCompetencyId;
                  return (
                    <div
                      key={comp.id}
                      onClick={() => setSelectedCompetencyId(comp.id)}
                      className={`p-4 rounded-3xl border cursor-pointer transition-all space-y-2 ${
                        isSelected
                          ? 'bg-indigo-600/10 border-indigo-500 shadow-md'
                          : 'bg-white dark:bg-[#111b21] border-slate-200 dark:border-white/10 hover:border-indigo-400/50'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div>
                          <span className="text-sm font-black text-slate-900 dark:text-white">
                            {formatCompetenceLabel(comp.competence)}
                          </span>
                          <span className="ml-2 px-2 py-0.5 rounded-full bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 text-[10px] font-bold">
                            {PAYROLL_TYPE_LABELS[comp.payrollType] || comp.payrollType}
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            void handleDeleteCompetency(comp);
                          }}
                          className="p-1.5 rounded-lg text-slate-400 hover:text-rose-500"
                          title="Excluir importação"
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>

                      <div className="grid grid-cols-3 gap-2 text-[11px]">
                        <div>
                          <span className="text-slate-400 block">Colaboradores</span>
                          <span className="font-black">{comp.collaboratorsCount}</span>
                        </div>
                        <div>
                          <span className="text-slate-400 block">Bruto</span>
                          <span className="font-bold">{formatCentsBRL(comp.totalGrossCents)}</span>
                        </div>
                        <div>
                          <span className="text-slate-400 block">Líquido</span>
                          <span className="font-black text-emerald-600 dark:text-emerald-400">
                            {formatCentsBRL(comp.totalNetCents)}
                          </span>
                        </div>
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            <div className="lg:col-span-8">
              <div className="p-5 rounded-3xl bg-white dark:bg-[#111b21] border border-slate-200 dark:border-white/10 shadow-sm min-h-[320px]">
                {!selectedCompetencyId ? (
                  <div className="py-16 text-center text-xs text-slate-400 font-bold">
                    Selecione uma competência à esquerda para inspecionar os holerites e guias.
                  </div>
                ) : loadingEntries ? (
                  <div className="py-16 text-center">
                    <RefreshCw size={22} className="mx-auto animate-spin text-indigo-500" />
                  </div>
                ) : (
                  <div className="space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h3 className="text-sm font-black">
                        Lançamentos Individuais ({visibleCompetencyEntries.length})
                      </h3>
                      {selectedCompetencyEntries.length > visibleCompetencyEntries.length && (
                        <button
                          type="button"
                          onClick={() => setShowTerminated(true)}
                          className="text-[11px] font-bold text-amber-600 dark:text-amber-300 hover:underline"
                        >
                          +{selectedCompetencyEntries.length - visibleCompetencyEntries.length}{' '}
                          lançamento(s) de desligados oculto(s) • Mostrar
                        </button>
                      )}
                    </div>
                    <div className="overflow-x-auto">
                      <table className="w-full text-left border-collapse text-xs">
                        <thead>
                          <tr className="border-b border-slate-200 dark:border-white/10 text-[10px] font-black uppercase text-slate-400">
                            <th className="py-2.5 px-3">Colaborador</th>
                            <th className="py-2.5 px-2.5 text-right">Sal. Base</th>
                            <th className="py-2.5 px-2.5 text-right">HE / Noturno</th>
                            <th className="py-2.5 px-2.5 text-right">Bruto</th>
                            <th className="py-2.5 px-2.5 text-right">Descontos</th>
                            <th className="py-2.5 px-2.5 text-right">Líquido</th>
                            <th className="py-2.5 px-2.5 text-right">FGTS</th>
                            <th className="py-2.5 px-2 text-center">Holerite</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 dark:divide-white/5">
                          {visibleCompetencyEntries.map((entry, idx) => {
                            const entryCollab = entry.profileId
                              ? collaboratorsById.get(entry.profileId)
                              : undefined;
                            const isEntryTerminated = Boolean(
                              entryCollab && isTerminatedCollaborator(entryCollab)
                            );
                            return (
                            <tr key={entry.id || idx}>
                              <td className="py-2.5 px-3">
                                <div className="flex flex-wrap items-center gap-1.5 font-black">
                                  <span>{entry.collaboratorName}</span>
                                  {isEntryTerminated && (
                                    <span className="px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-rose-500/15 text-rose-600 dark:text-rose-300 border border-rose-500/30">
                                      Desligado
                                    </span>
                                  )}
                                </div>
                                <div className="text-[10px] text-slate-400">
                                  {entry.roleTitle || 'Colaborador'}
                                  {entry.profileId ? ' • Vinculado 360º' : ''}
                                </div>
                              </td>
                              <td className="py-2.5 px-2.5 text-right">
                                {formatCentsBRL(entry.baseSalaryCents)}
                              </td>
                              <td className="py-2.5 px-2.5 text-right text-amber-600 dark:text-amber-300">
                                {formatCentsBRL(entry.overtimeCents + entry.nightShiftCents)}
                              </td>
                              <td className="py-2.5 px-2.5 text-right font-bold">
                                {formatCentsBRL(entry.grossEarningsCents)}
                              </td>
                              <td className="py-2.5 px-2.5 text-right text-rose-500">
                                {formatCentsBRL(entry.totalDiscountsCents)}
                              </td>
                              <td className="py-2.5 px-2.5 text-right font-black text-emerald-600 dark:text-emerald-400">
                                {formatCentsBRL(entry.netCents)}
                              </td>
                              <td className="py-2.5 px-2.5 text-right text-indigo-500">
                                {formatCentsBRL(entry.fgtsCents)}
                              </td>
                              <td className="py-2.5 px-2 text-center">
                                <button
                                  type="button"
                                  onClick={() => setInspectingEntry(entry)}
                                  className="p-1.5 rounded-lg bg-slate-100 dark:bg-[#182229] hover:text-indigo-500"
                                >
                                  <Eye size={13} />
                                </button>
                              </td>
                            </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Rubric Inspection Modal */}
      {inspectingEntry && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-xl rounded-3xl bg-white dark:bg-[#111b21] border border-slate-200 dark:border-white/10 shadow-2xl overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200 dark:border-white/10 flex items-center justify-between">
              <div>
                <h3 className="text-sm font-black">
                  Demonstrativo de Rubricas • {inspectingEntry.collaboratorName}
                </h3>
                <p className="text-[11px] text-slate-500">
                  Competência {formatCompetenceLabel(inspectingEntry.competence)}
                  {inspectingEntry.roleTitle ? ` • ${inspectingEntry.roleTitle}` : ''}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setInspectingEntry(null)}
                className="p-1.5 rounded-xl border border-slate-200 dark:border-white/10"
              >
                <X size={15} />
              </button>
            </div>

            <div className="p-6 max-h-[60vh] overflow-y-auto space-y-4">
              {inspectingEntry.rubrics.length === 0 ? (
                <p className="text-xs text-slate-500 text-center py-6">
                  Sem rubricas individuais detalhadas neste lançamento.
                </p>
              ) : (
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-white/10 text-[10px] font-black uppercase text-slate-400">
                      <th className="py-2 text-left">Cód. / Descrição</th>
                      <th className="py-2 text-right">Ref.</th>
                      <th className="py-2 text-right">Valor</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-white/5">
                    {inspectingEntry.rubrics.map((r, i) => (
                      <tr key={`${r.code}-${i}`}>
                        <td className="py-2 font-semibold">
                          <span className="text-slate-400 mr-1.5">{r.code}</span>
                          {r.description}
                        </td>
                        <td className="py-2 text-right text-slate-500">
                          {r.reference ? r.reference : '—'}
                        </td>
                        <td
                          className={`py-2 text-right font-black ${
                            r.kind === 'discount'
                              ? 'text-rose-500'
                              : r.kind === 'informative'
                                ? 'text-indigo-500'
                                : 'text-emerald-600 dark:text-emerald-400'
                          }`}
                        >
                          {r.kind === 'discount' ? '- ' : ''}
                          {formatCentsBRL(r.amountCents)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}

              <div className="p-3.5 rounded-2xl bg-slate-50 dark:bg-[#182229] grid grid-cols-3 gap-2 text-xs">
                <div>
                  <span className="text-[10px] text-slate-400 block">Proventos</span>
                  <span className="font-bold">
                    {formatCentsBRL(inspectingEntry.grossEarningsCents)}
                  </span>
                </div>
                <div>
                  <span className="text-[10px] text-slate-400 block">Descontos</span>
                  <span className="font-bold text-rose-500">
                    {formatCentsBRL(inspectingEntry.totalDiscountsCents)}
                  </span>
                </div>
                <div>
                  <span className="text-[10px] text-slate-400 block">Valor Líquido</span>
                  <span className="font-black text-emerald-600 dark:text-emerald-400">
                    {formatCentsBRL(inspectingEntry.netCents)}
                  </span>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
