import React, { useState, useMemo } from 'react';
import {
  Users,
  UserPlus,
  UserCheck,
  Clock,
  DollarSign,
  AlertTriangle,
  Plus,
  Search,
  Building2,
  ClipboardList,
  Edit2,
  KeyRound,
  MessageSquare,
  Crown,
  LayoutGrid,
  List,
  Download,
  Check,
  X,
  Eye,
  EyeOff,
  Calendar,
  GitBranch,
  RefreshCw,
  Moon
} from 'lucide-react';
import type {
  ChecklistTemplateRef,
  SectorOperatingWindow,
  WeekdayKey,
  WorkforceRoadmapSummary,
  WorkforceSlot
} from '../../../types/hrWorkforce';
import {
  buildWorkforceRoadmapSummary,
  calculateWorkforceSlotHoursAndCost,
  formatDurationMinutes
} from '../../../utils/hrWorkforceEngine.mjs';
import type {
  HrCollaboratorProfileOption,
  HrSectorRecord
} from './HrSlotEditorModal';

export interface HrWorkforceRosterTabProps {
  slots: WorkforceSlot[];
  sectors?: HrSectorRecord[];
  sectorOperatingHours?: SectorOperatingWindow[];
  checklists?: ChecklistTemplateRef[];
  profiles?: HrCollaboratorProfileOption[];
  roadmapSummary?: WorkforceRoadmapSummary;
  closedWeekdays?: WeekdayKey[];
  fixedDsrWeekday?: WeekdayKey | null;
  defaultWeeklyLegalHours?: number;
  defaultLegalDailyMinutes?: number;
  defaultMonthlyDivisor?: number;
  loading?: boolean;
  importingCollaborators?: boolean;
  onAddSlot: () => void;
  onEditSlot: (slot: WorkforceSlot) => void;
  onHireVacancy: (slot: WorkforceSlot) => void;
  onQuickSaveSalary?: (slot: WorkforceSlot, newBaseSalary: number) => Promise<void> | void;
  onImportExistingCollaborators?: () => Promise<void> | void;
  onOpenSectorHours?: () => void;
  onNavigateToSchedule?: () => void;
  onNavigateToMindMap?: () => void;
}

const formatBRL = (value: number) =>
  new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(
    Number.isFinite(value) ? value : 0
  );

function shortFirstName(name?: string | null): string {
  if (!name) return '';
  return name.trim();
}

const toEngineRecord = <T extends object>(item: T): Partial<T> & Record<string, unknown> =>
  item as unknown as Partial<T> & Record<string, unknown>;

const toEngineArray = <T extends object>(items: T[]): Array<Partial<T> & Record<string, unknown>> =>
  items as unknown as Array<Partial<T> & Record<string, unknown>>;

export const HrWorkforceRosterTab: React.FC<HrWorkforceRosterTabProps> = ({
  slots,
  sectors = [],
  sectorOperatingHours = [],
  checklists = [],
  profiles = [],
  roadmapSummary,
  closedWeekdays,
  fixedDsrWeekday,
  defaultWeeklyLegalHours = 42,
  defaultLegalDailyMinutes = 504,
  defaultMonthlyDivisor = 210,
  loading = false,
  importingCollaborators = false,
  onAddSlot,
  onEditSlot,
  onHireVacancy,
  onQuickSaveSalary,
  onImportExistingCollaborators,
  onOpenSectorHours,
  onNavigateToSchedule,
  onNavigateToMindMap
}) => {
  const [selectedSector, setSelectedSector] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<
    'all' | 'hired' | 'open_vacancy' | 'on_leave' | 'missing_salary'
  >('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [viewMode, setViewMode] = useState<'cards' | 'table'>('cards');
  const [revealedPinSlotIds, setRevealedPinSlotIds] = useState<Record<string, boolean>>({});

  // Inline quick salary editing state
  const [editingSalarySlotId, setEditingSalarySlotId] = useState<string | null>(null);
  const [draftSalaryValue, setDraftSalaryValue] = useState<string>('');
  const [savingSalaryId, setSavingSalaryId] = useState<string | null>(null);

  const summary = useMemo(
    () =>
      roadmapSummary ||
      buildWorkforceRoadmapSummary({
        slots: toEngineArray(slots),
        sectorOperatingHours: toEngineArray(sectorOperatingHours),
        checklistTemplates: toEngineArray(checklists),
        closedWeekdays,
        fixedDsrWeekday
      }),
    [roadmapSummary, slots, sectorOperatingHours, checklists, closedWeekdays, fixedDsrWeekday]
  );

  const profileMap = useMemo(() => {
    const map = new Map<string, HrCollaboratorProfileOption>();
    for (const p of profiles) map.set(p.id, p);
    return map;
  }, [profiles]);

  const slotCoverageMap = useMemo(() => {
    const map = new Map(
      summary.checklistCoverage.perSlot.map((item) => [item.slotId, item])
    );
    return map;
  }, [summary]);

  const enrichedSlots = useMemo(() => {
    return slots
      .filter((s) => s.status !== 'inactive')
      .map((slot) => {
        const calc = calculateWorkforceSlotHoursAndCost(toEngineRecord(slot));
        const linkedProfile = slot.profileId ? profileMap.get(slot.profileId) || null : null;
        const coverage = slotCoverageMap.get(slot.id);
        return {
          slot,
          calc,
          linkedProfile,
          coverage
        };
      })
      .sort((a, b) => {
        const codeA = a.slot.slotCode || String(a.slot.slotNumber || 999).padStart(2, '0');
        const codeB = b.slot.slotCode || String(b.slot.slotNumber || 999).padStart(2, '0');
        return codeA.localeCompare(codeB, undefined, { numeric: true });
      });
  }, [slots, profileMap, slotCoverageMap]);

  const overtimeTotals = useMemo(() => {
    let hiredDailyOtMinutes = 0;
    let hiredMonthlyOtHours = 0;
    let hiredMonthlyNightShiftValue = 0;
    let targetDailyOtMinutes = 0;
    let targetMonthlyOtHours = 0;
    let missingSalaryCount = 0;

    for (const item of enrichedSlots) {
      targetDailyOtMinutes += item.calc.overtimeDailyMinutes;
      targetMonthlyOtHours += item.calc.monthlyOvertimeHours;
      if (!item.slot.baseSalary || item.slot.baseSalary <= 0) {
        missingSalaryCount += 1;
      }
      if (item.slot.status === 'hired') {
        hiredDailyOtMinutes += item.calc.overtimeDailyMinutes;
        hiredMonthlyOtHours += item.calc.monthlyOvertimeHours;
        hiredMonthlyNightShiftValue += item.calc.monthlyNightShiftAllowanceValue;
      }
    }

    const dominantLegalMinutes =
      enrichedSlots[0]?.calc.legalDailyMinutes || defaultLegalDailyMinutes || 504;
    const dominantWeeklyHours =
      enrichedSlots[0]?.calc.weeklyLegalHours || defaultWeeklyLegalHours || 42;
    const dominantMonthlyDivisor =
      enrichedSlots[0]?.calc.monthlyDivisor || defaultMonthlyDivisor || 210;

    return {
      hiredDailyOtMinutes,
      hiredMonthlyOtHours: Number(hiredMonthlyOtHours.toFixed(1)),
      hiredMonthlyNightShiftValue: Number(hiredMonthlyNightShiftValue.toFixed(2)),
      targetDailyOtMinutes,
      targetMonthlyOtHours: Number(targetMonthlyOtHours.toFixed(1)),
      missingSalaryCount,
      dominantLegalFormatted: formatDurationMinutes(dominantLegalMinutes),
      dominantWeeklyHours,
      dominantMonthlyDivisor
    };
  }, [enrichedSlots, defaultLegalDailyMinutes, defaultWeeklyLegalHours, defaultMonthlyDivisor]);

  const sectorFilterPills = useMemo(() => {
    const map = new Map<string, { id: string; name: string; count: number }>();
    for (const sec of sectors) {
      map.set(sec.id, { id: sec.id, name: sec.name, count: 0 });
    }
    for (const { slot } of enrichedSlots) {
      const existing = map.get(slot.sectorId);
      if (existing) {
        existing.count += 1;
      } else {
        map.set(slot.sectorId, {
          id: slot.sectorId,
          name: slot.sectorName,
          count: 1
        });
      }
    }
    return Array.from(map.values()).filter((s) => s.count > 0 || sectors.some((x) => x.id === s.id));
  }, [sectors, enrichedSlots]);

  const filteredItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return enrichedSlots.filter(({ slot, linkedProfile }) => {
      if (selectedSector !== 'all' && slot.sectorId !== selectedSector) return false;
      if (statusFilter === 'hired' && slot.status !== 'hired') return false;
      if (statusFilter === 'open_vacancy' && slot.status !== 'open_vacancy') return false;
      if (statusFilter === 'on_leave' && slot.status !== 'on_leave') return false;
      if (statusFilter === 'missing_salary' && (slot.baseSalary || 0) > 0) return false;

      if (q) {
        const hay = [
          slot.slotCode,
          slot.roleTitle,
          slot.sectorName,
          slot.collaboratorName,
          linkedProfile?.name,
          slot.collaboratorPin,
          linkedProfile?.pin
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [enrichedSlots, selectedSector, statusFilter, searchQuery]);

  const toggleRevealPin = (slotId: string) => {
    setRevealedPinSlotIds((prev) => ({ ...prev, [slotId]: !prev[slotId] }));
  };

  const startInlineSalaryEdit = (slot: WorkforceSlot) => {
    setEditingSalarySlotId(slot.id);
    setDraftSalaryValue(slot.baseSalary && slot.baseSalary > 0 ? String(slot.baseSalary) : '');
  };

  const confirmInlineSalarySave = async (slot: WorkforceSlot) => {
    if (!onQuickSaveSalary) {
      setEditingSalarySlotId(null);
      onEditSlot(slot);
      return;
    }
    const parsed = Math.max(0, Number(draftSalaryValue.replace(',', '.')) || 0);
    setSavingSalaryId(slot.id);
    try {
      await onQuickSaveSalary(slot, parsed);
      setEditingSalarySlotId(null);
    } finally {
      setSavingSalaryId(null);
    }
  };

  return (
    <div className="space-y-6">
      {/* 3 Executive KPI Cards */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        {/* KPI 1: Headcount vs Open Vacancies */}
        <div className="p-5 rounded-3xl bg-white dark:bg-[#111b21] border border-slate-200 dark:border-white/10 shadow-sm relative overflow-hidden">
          <div className="flex items-start justify-between gap-3">
            <div>
              <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-[#8696a0]">
                Quadro Ideal × Equipe Atual
              </span>
              <div className="flex items-baseline gap-2 mt-1">
                <span className="text-2xl sm:text-3xl font-black text-slate-900 dark:text-white">
                  {summary.hiredCount}
                  <span className="text-slate-400 font-bold text-lg">
                    /{summary.targetHeadcount}
                  </span>
                </span>
                <span className="text-xs font-bold text-emerald-600 dark:text-emerald-400">
                  Contratados ({summary.occupancyRatePercent}%)
                </span>
              </div>
            </div>
            <div className="w-11 h-11 rounded-2xl bg-indigo-500/15 border border-indigo-500/30 flex items-center justify-center text-indigo-600 dark:text-indigo-400 shrink-0">
              <Users size={21} />
            </div>
          </div>

          <div className="w-full h-2 rounded-full bg-slate-100 dark:bg-[#182229] mt-3 overflow-hidden">
            <div
              className="h-full rounded-full bg-gradient-to-r from-indigo-500 to-emerald-500 transition-all"
              style={{ width: `${Math.min(100, summary.occupancyRatePercent)}%` }}
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 mt-3.5 text-xs">
            {summary.openVacanciesCount > 0 ? (
              <button
                type="button"
                onClick={() =>
                  setStatusFilter(statusFilter === 'open_vacancy' ? 'all' : 'open_vacancy')
                }
                className="px-2.5 py-1 rounded-full bg-rose-500/15 text-rose-600 dark:text-rose-300 border border-rose-500/30 font-bold flex items-center gap-1.5 hover:bg-rose-500/25 transition-colors"
              >
                <span className="w-2 h-2 rounded-full bg-rose-500 animate-pulse" />
                {summary.openVacanciesCount} Vaga(s) em Aberto
                {summary.urgentVacanciesCount > 0
                  ? ` (${summary.urgentVacanciesCount} Urgentes)`
                  : ''}
              </button>
            ) : (
              <span className="px-2.5 py-1 rounded-full bg-emerald-500/15 text-emerald-600 dark:text-emerald-300 font-bold">
                100% do Quadro Preenchido
              </span>
            )}

            {onNavigateToMindMap && (
              <button
                type="button"
                onClick={onNavigateToMindMap}
                className="text-indigo-600 dark:text-indigo-400 font-bold hover:underline flex items-center gap-1"
              >
                <GitBranch size={13} />
                Ver Mapa Mental
              </button>
            )}
          </div>
        </div>

        {/* KPI 2: Normal Legal CLT 5x2 vs Practiced Overtime */}
        <div className="p-5 rounded-3xl bg-white dark:bg-[#111b21] border border-slate-200 dark:border-white/10 shadow-sm">
          <div className="flex items-start justify-between gap-3">
            <div>
              <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-[#8696a0]">
                Jornada Normal CLT × Horas Extras
              </span>
              <div className="flex items-baseline gap-2 mt-1">
                <span className="text-2xl sm:text-3xl font-black text-amber-600 dark:text-amber-400">
                  +{formatDurationMinutes(overtimeTotals.hiredDailyOtMinutes)}
                </span>
                <span className="text-xs font-semibold text-slate-500 dark:text-[#8696a0]">
                  HE/dia (contratados)
                </span>
              </div>
            </div>
            <div className="w-11 h-11 rounded-2xl bg-amber-500/15 border border-amber-500/30 flex items-center justify-center text-amber-600 dark:text-amber-400 shrink-0">
              <Clock size={21} />
            </div>
          </div>

          <div className="mt-3.5 pt-3 border-t border-slate-100 dark:border-white/5 grid grid-cols-2 gap-2 text-xs">
            <div>
              <span className="text-[10px] uppercase font-bold text-slate-400 block">
                Lei 5x2 Vigente (CLT)
              </span>
              <span className="font-bold text-slate-800 dark:text-slate-200">
                {overtimeTotals.dominantLegalFormatted}/dia ({overtimeTotals.dominantWeeklyHours}h • Div. {overtimeTotals.dominantMonthlyDivisor})
              </span>
            </div>
            <div>
              <span className="text-[10px] uppercase font-bold text-slate-400 block">
                Projeção Mensal de HE
              </span>
              <span className="font-bold text-amber-600 dark:text-amber-400">
                {overtimeTotals.hiredMonthlyOtHours}h/mês{' '}
                <span className="text-[11px] text-slate-400 font-normal">
                  (alvo: {overtimeTotals.targetMonthlyOtHours}h)
                </span>
              </span>
            </div>
          </div>
        </div>

        {/* KPI 3: Base Payroll + Overtime Cost */}
        <div className="p-5 rounded-3xl bg-white dark:bg-[#111b21] border border-slate-200 dark:border-white/10 shadow-sm">
          <div className="flex items-start justify-between gap-3">
            <div>
              <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-[#8696a0]">
                Folha Base + Custo Mensal de HE
              </span>
              <div className="flex items-baseline gap-2 mt-1">
                <span className="text-2xl sm:text-3xl font-black text-emerald-600 dark:text-emerald-400">
                  {formatBRL(summary.financialTotals.hiredEstimatedTotalCompensation)}
                </span>
              </div>
            </div>
            <div className="w-11 h-11 rounded-2xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-600 dark:text-emerald-400 shrink-0">
              <DollarSign size={21} />
            </div>
          </div>

          <div className="mt-3.5 pt-3 border-t border-slate-100 dark:border-white/5 flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="space-x-2">
              <span className="text-slate-500 dark:text-[#8696a0]">
                Base:{' '}
                <strong className="text-slate-800 dark:text-white">
                  {formatBRL(summary.financialTotals.hiredBasePayroll)}
                </strong>
              </span>
              <span className="text-amber-600 dark:text-amber-400">
                + HE:{' '}
                <strong>{formatBRL(summary.financialTotals.hiredMonthlyOvertimeCost)}</strong>
              </span>
              {overtimeTotals.hiredMonthlyNightShiftValue > 0 && (
                <span className="text-indigo-600 dark:text-indigo-400">
                  + Noturno:{' '}
                  <strong>{formatBRL(overtimeTotals.hiredMonthlyNightShiftValue)}</strong>
                </span>
              )}
            </div>

            {overtimeTotals.missingSalaryCount > 0 && (
              <button
                type="button"
                onClick={() =>
                  setStatusFilter(
                    statusFilter === 'missing_salary' ? 'all' : 'missing_salary'
                  )
                }
                className="px-2.5 py-0.5 rounded-full bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/30 text-[11px] font-bold hover:bg-amber-500/25"
              >
                {overtimeTotals.missingSalaryCount} s/ salário • Preencher
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Action & Filter Toolbar */}
      <div className="p-4 rounded-3xl bg-white dark:bg-[#111b21] border border-slate-200 dark:border-white/10 shadow-sm space-y-3.5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          {/* Sector Filter Pills */}
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => setSelectedSector('all')}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all ${
                selectedSector === 'all'
                  ? 'bg-indigo-600 text-white shadow-sm'
                  : 'bg-slate-100 dark:bg-[#182229] text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-white/10'
              }`}
            >
              Todos Setores ({enrichedSlots.length})
            </button>
            {sectorFilterPills.map((sec) => (
              <button
                key={sec.id}
                type="button"
                onClick={() => setSelectedSector(sec.id)}
                className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all ${
                  selectedSector === sec.id
                    ? 'bg-indigo-600 text-white shadow-sm'
                    : 'bg-slate-100 dark:bg-[#182229] text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-white/10'
                }`}
              >
                {sec.name} ({sec.count})
              </button>
            ))}
          </div>

          {/* Primary Actions */}
          <div className="flex flex-wrap items-center gap-2">
            {onOpenSectorHours && (
              <button
                type="button"
                onClick={onOpenSectorHours}
                className="px-3.5 py-2 rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#182229] text-xs font-bold text-slate-700 dark:text-slate-200 hover:border-indigo-400 transition-colors flex items-center gap-1.5"
              >
                <Clock size={14} className="text-amber-500" />
                Horários dos Setores
              </button>
            )}

            {onImportExistingCollaborators && (
              <button
                type="button"
                disabled={importingCollaborators}
                onClick={() => onImportExistingCollaborators()}
                className="px-3.5 py-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 text-xs font-bold text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/20 transition-colors flex items-center gap-1.5 disabled:opacity-60"
              >
                {importingCollaborators ? (
                  <RefreshCw size={14} className="animate-spin" />
                ) : (
                  <Download size={14} />
                )}
                Importar Colaboradores Existentes
              </button>
            )}

            {onNavigateToSchedule && (
              <button
                type="button"
                onClick={onNavigateToSchedule}
                className="px-3.5 py-2 rounded-xl border border-indigo-500/30 bg-indigo-500/10 text-xs font-bold text-indigo-700 dark:text-indigo-300 hover:bg-indigo-500/20 transition-colors flex items-center gap-1.5"
              >
                <Calendar size={14} />
                Escala 5x2 & Folgas
              </button>
            )}

            <button
              type="button"
              onClick={onAddSlot}
              className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold shadow-md shadow-indigo-600/25 transition-all flex items-center gap-1.5"
            >
              <Plus size={15} />
              Novo Posto / Vaga
            </button>
          </div>
        </div>

        {/* Status Filter + Search + View Switcher */}
        <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-100 dark:border-white/5">
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                { key: 'all', label: 'Todos Status' },
                { key: 'hired', label: `Contratados (${summary.hiredCount})` },
                { key: 'open_vacancy', label: `Vagas em Aberto (${summary.openVacanciesCount})` },
                ...(summary.onLeaveCount > 0
                  ? [{ key: 'on_leave', label: `Afastados (${summary.onLeaveCount})` }]
                  : []),
                ...(overtimeTotals.missingSalaryCount > 0
                  ? [
                      {
                        key: 'missing_salary',
                        label: `Sem Salário (${overtimeTotals.missingSalaryCount})`
                      }
                    ]
                  : [])
              ] as const
            ).map((st) => (
              <button
                key={st.key}
                type="button"
                onClick={() => setStatusFilter(st.key as typeof statusFilter)}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border transition-all ${
                  statusFilter === st.key
                    ? 'border-indigo-500 bg-indigo-500/15 text-indigo-700 dark:text-indigo-300'
                    : 'border-transparent text-slate-500 dark:text-[#8696a0] hover:text-slate-800 dark:hover:text-white'
                }`}
              >
                {st.label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2 w-full sm:w-auto">
            <div className="relative flex-1 sm:w-64">
              <Search
                size={14}
                className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400"
              />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Buscar nome, cargo, #posto ou PIN..."
                className="w-full pl-9 pr-3 py-1.5 rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#182229] text-xs text-slate-900 dark:text-white"
              />
            </div>

            <div className="flex items-center p-1 rounded-xl bg-slate-100 dark:bg-[#182229] border border-slate-200 dark:border-white/5">
              <button
                type="button"
                onClick={() => setViewMode('cards')}
                className={`p-1.5 rounded-lg transition-colors ${
                  viewMode === 'cards'
                    ? 'bg-white dark:bg-[#111b21] text-indigo-600 dark:text-indigo-400 shadow-sm'
                    : 'text-slate-400'
                }`}
                title="Visualização em Cards"
              >
                <LayoutGrid size={14} />
              </button>
              <button
                type="button"
                onClick={() => setViewMode('table')}
                className={`p-1.5 rounded-lg transition-colors ${
                  viewMode === 'table'
                    ? 'bg-white dark:bg-[#111b21] text-indigo-600 dark:text-indigo-400 shadow-sm'
                    : 'text-slate-400'
                }`}
                title="Visualização em Tabela"
              >
                <List size={14} />
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Empty State */}
      {!loading && filteredItems.length === 0 && (
        <div className="p-10 rounded-3xl bg-white dark:bg-[#111b21] border border-dashed border-slate-300 dark:border-white/15 text-center space-y-3">
          <Users size={36} className="mx-auto text-slate-400" />
          <h4 className="text-sm font-bold text-slate-800 dark:text-white">
            Nenhum posto operacional encontrado neste filtro
          </h4>
          <p className="text-xs text-slate-500 dark:text-[#8696a0] max-w-md mx-auto">
            Cadastre os postos necessários da sua operação (contratados e vagas em aberto) ou importe seus colaboradores atuais em 1 clique.
          </p>
          <div className="flex items-center justify-center gap-2.5 pt-2">
            {onImportExistingCollaborators && (
              <button
                type="button"
                onClick={() => onImportExistingCollaborators()}
                className="px-4 py-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 text-xs font-bold"
              >
                Importar Colaboradores Existentes
              </button>
            )}
            <button
              type="button"
              onClick={onAddSlot}
              className="px-4 py-2 rounded-xl bg-indigo-600 text-white text-xs font-bold"
            >
              + Criar Primeiro Posto / Vaga
            </button>
          </div>
        </div>
      )}

      {/* Cards View */}
      {viewMode === 'cards' && filteredItems.length > 0 && (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {filteredItems.map(({ slot, calc, linkedProfile, coverage }) => {
            const isOpenVacancy = slot.status === 'open_vacancy';
            const effectivePin = slot.collaboratorPin || linkedProfile?.pin || null;
            const isPinRevealed = Boolean(revealedPinSlotIds[slot.id]);
            const hasChatAccess = Boolean(linkedProfile?.hasChatLogin);
            const isEditingSalary = editingSalarySlotId === slot.id;

            return (
              <div
                key={slot.id}
                className={`p-5 rounded-3xl border transition-all flex flex-col justify-between gap-4 shadow-sm ${
                  isOpenVacancy
                    ? 'bg-gradient-to-br from-rose-500/[0.06] via-white to-white dark:from-rose-500/[0.08] dark:via-[#111b21] dark:to-[#111b21] border-rose-500/35 hover:border-rose-500/60'
                    : 'bg-white dark:bg-[#111b21] border-slate-200 dark:border-white/10 hover:border-indigo-500/40'
                }`}
              >
                {/* Top Header */}
                <div className="space-y-3">
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span
                        className={`px-2.5 py-1 rounded-xl font-mono text-xs font-black shrink-0 border ${
                          isOpenVacancy
                            ? 'bg-rose-500/15 text-rose-600 dark:text-rose-300 border-rose-500/30'
                            : 'bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 border-indigo-500/30'
                        }`}
                      >
                        #{slot.slotCode || slot.slotNumber}
                      </span>
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <h4 className="text-sm font-bold text-slate-900 dark:text-white truncate">
                            {slot.roleTitle}
                          </h4>
                          {slot.isLeadership && (
                            <span
                              className="inline-flex items-center gap-0.5 text-[10px] px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/30 font-bold"
                              title="Cargo Crítico de Liderança (auditoria bloqueia folga dupla)"
                            >
                              <Crown size={10} /> Liderança
                            </span>
                          )}
                        </div>
                        <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-slate-500 dark:text-[#8696a0]">
                          <Building2 size={11} /> {slot.sectorName} • Escala {slot.regime}
                        </span>
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => onEditSlot(slot)}
                      className="p-2 rounded-xl text-slate-400 hover:text-indigo-600 dark:hover:text-indigo-400 hover:bg-slate-100 dark:hover:bg-white/5 transition-colors shrink-0"
                      title="Editar posto, jornada e salário"
                    >
                      <Edit2 size={14} />
                    </button>
                  </div>

                  {/* Collaborator OR Pulsing Open Vacancy Banner */}
                  {isOpenVacancy ? (
                    <div className="p-3 rounded-2xl bg-rose-500/10 border border-rose-500/30 flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="w-2.5 h-2.5 rounded-full bg-rose-500 animate-ping shrink-0" />
                        <div className="min-w-0">
                          <span className="text-[11px] font-black uppercase tracking-wide text-rose-700 dark:text-rose-300 block truncate">
                            🚨 VAGA EM ABERTO — CONTRATAR
                          </span>
                          <span className="text-[10px] text-rose-600/80 dark:text-rose-300/80">
                            Prioridade:{' '}
                            {slot.urgency === 'urgent'
                              ? 'Urgente'
                              : slot.urgency === 'high'
                                ? 'Alta'
                                : 'Normal'}
                          </span>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => onHireVacancy(slot)}
                        className="px-3 py-1.5 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs font-bold shadow-sm shrink-0 flex items-center gap-1 transition-colors"
                      >
                        <UserPlus size={13} />
                        Contratar
                      </button>
                    </div>
                  ) : (
                    <div className="p-3 rounded-2xl bg-slate-50 dark:bg-[#182229]/80 border border-slate-200/80 dark:border-white/5 flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <div className="w-8 h-8 rounded-xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-600 dark:text-emerald-400 font-bold text-xs shrink-0">
                          {shortFirstName(slot.collaboratorName || linkedProfile?.name).slice(0, 2).toUpperCase() || 'OK'}
                        </div>
                        <div className="min-w-0">
                          <span className="text-xs font-bold text-slate-900 dark:text-white block truncate">
                            {slot.collaboratorName || linkedProfile?.name || 'Colaborador Ativo'}
                          </span>
                          <span className="text-[10px] text-emerald-600 dark:text-emerald-400 font-semibold flex items-center gap-1">
                            <UserCheck size={11} />{' '}
                            {slot.status === 'on_leave' ? 'Afastado / Férias' : 'Contratado Ativo'}
                          </span>
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5 flex-wrap">
                        {effectivePin && (
                          <button
                            type="button"
                            onClick={() => toggleRevealPin(slot.id)}
                            className="px-2 py-1 rounded-lg bg-white dark:bg-[#111b21] border border-slate-200 dark:border-white/10 text-[10px] font-mono font-bold text-slate-700 dark:text-slate-300 flex items-center gap-1"
                            title="PIN do Totem Operacional preservado"
                          >
                            <KeyRound size={10} className="text-indigo-500" />
                            {isPinRevealed ? effectivePin : '•••••'}
                            {isPinRevealed ? <EyeOff size={10} /> : <Eye size={10} />}
                          </button>
                        )}
                        {hasChatAccess && (
                          <span
                            className="px-2 py-1 rounded-lg bg-indigo-500/10 border border-indigo-500/25 text-[10px] font-bold text-indigo-600 dark:text-indigo-300 flex items-center gap-1"
                            title="Usuário possui acesso ativo ao atendimento WhatsApp/Chat"
                          >
                            <MessageSquare size={10} /> Chat
                          </span>
                        )}
                      </div>
                    </div>
                  )}

                  {/* Side-by-side Legal Normal vs Contractual Practiced + Daily Overtime */}
                  <div className="p-3 rounded-2xl border border-slate-200/80 dark:border-white/10 bg-slate-50/50 dark:bg-[#182229]/40 space-y-2">
                    <div className="grid grid-cols-2 gap-2 text-xs">
                      <div>
                        <span className="text-[10px] uppercase font-bold text-slate-400 block">
                          Normal Legal (CLT)
                        </span>
                        <span className="font-bold text-slate-700 dark:text-slate-200">
                          {calc.formattedLegalDaily}/dia
                        </span>
                        <span className="block text-[10px] text-slate-400">
                          {calc.weeklyNormalHours}h/sem • {slot.regime}
                        </span>
                      </div>

                      <div>
                        <span className="text-[10px] uppercase font-bold text-slate-400 block">
                          Contratual Praticado
                        </span>
                        <span className="font-mono font-bold text-slate-900 dark:text-white">
                          {slot.contractualStartTime}–{slot.contractualEndTime}
                        </span>
                        <span className="block text-[10px] text-slate-400">
                          {calc.formattedNetDaily} líq. ({calc.formattedBreakDaily} interv.)
                        </span>
                      </div>
                    </div>

                    <div className="pt-2 border-t border-slate-200/60 dark:border-white/5 flex flex-wrap items-center justify-between gap-1.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {calc.overtimeDailyMinutes > 0 ? (
                          <span className="px-2.5 py-0.5 rounded-full bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/30 text-[11px] font-black">
                            +{calc.formattedOvertimeDaily} HE / dia
                          </span>
                        ) : (
                          <span className="px-2.5 py-0.5 rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 text-[11px] font-bold">
                            Sem Hora Extra Diária
                          </span>
                        )}
                        {calc.nightClockDailyMinutes > 0 && (
                          <span
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 border border-indigo-500/30 text-[10px] font-bold"
                            title={`Art. 73 CLT (22h–05h): ${calc.nightClockDailyMinutes}m relógio = ${calc.nightComputedDailyMinutes}m computados (+${Math.round(calc.nightShiftRate * 100)}%)`}
                          >
                            <Moon size={10} />
                            Noturno {calc.formattedNightClockDaily} (+{Math.round(calc.nightShiftRate * 100)}%)
                          </span>
                        )}
                        {calc.suppressedBreakDailyMinutes > 0 && (
                          <span
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-rose-500/15 text-rose-700 dark:text-rose-300 border border-rose-500/30 text-[10px] font-bold"
                            title="Art. 71 §4º CLT: intervalo abaixo do mínimo legal para a duração da jornada"
                          >
                            -{calc.suppressedBreakDailyMinutes}m interv.
                          </span>
                        )}
                      </div>
                      <span className="text-[11px] font-semibold text-slate-500 dark:text-[#8696a0]">
                        {calc.monthlyOvertimeHours}h HE/mês • Div. {calc.monthlyDivisor}
                      </span>
                    </div>
                  </div>
                </div>

                {/* Bottom: Salary & Checklists */}
                <div className="space-y-2.5 pt-2 border-t border-slate-100 dark:border-white/5">
                  {/* Inline Salary & Overtime Cost */}
                  <div className="flex items-center justify-between gap-2 text-xs">
                    {isEditingSalary ? (
                      <div className="flex items-center gap-1.5 w-full">
                        <input
                          type="number"
                          step="0.01"
                          min={0}
                          autoFocus
                          value={draftSalaryValue}
                          onChange={(e) => setDraftSalaryValue(e.target.value)}
                          placeholder="Salário R$"
                          className="flex-1 px-2.5 py-1 rounded-lg border border-indigo-500 bg-white dark:bg-[#182229] text-xs font-bold text-slate-900 dark:text-white"
                        />
                        <button
                          type="button"
                          disabled={savingSalaryId === slot.id}
                          onClick={() => confirmInlineSalarySave(slot)}
                          className="p-1.5 rounded-lg bg-emerald-600 text-white"
                        >
                          <Check size={12} />
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditingSalarySlotId(null)}
                          className="p-1.5 rounded-lg bg-slate-200 dark:bg-white/10 text-slate-600 dark:text-slate-300"
                        >
                          <X size={12} />
                        </button>
                      </div>
                    ) : calc.baseSalary > 0 ? (
                      <>
                        <div>
                          <span className="text-[10px] text-slate-400 uppercase font-bold block">
                            Base + HE Mensal
                          </span>
                          <span className="font-bold text-slate-800 dark:text-white">
                            {formatBRL(calc.baseSalary)}
                          </span>{' '}
                          <span className="text-amber-600 dark:text-amber-400 font-semibold">
                            + {formatBRL(calc.monthlyOvertimeValue)}
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => startInlineSalaryEdit(slot)}
                          className="text-right hover:opacity-80"
                          title="Clique para ajustar salário rapidamente"
                        >
                          <span className="text-[10px] text-slate-400 uppercase font-bold block">
                            Total Projetado
                          </span>
                          <span className="font-black text-emerald-600 dark:text-emerald-400">
                            {formatBRL(calc.totalEstimatedMonthlyCompensation)}
                          </span>
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        onClick={() => startInlineSalaryEdit(slot)}
                        className="w-full py-1.5 px-3 rounded-xl border border-dashed border-amber-500/40 bg-amber-500/5 text-amber-700 dark:text-amber-300 text-xs font-bold hover:bg-amber-500/10 transition-colors flex items-center justify-center gap-1.5"
                      >
                        <DollarSign size={13} />
                        Informar Salário Base p/ Calcular Custo de HE
                      </button>
                    )}
                  </div>

                  {/* Checklist Routines */}
                  <div className="flex items-center justify-between gap-2 text-[11px]">
                    <span className="text-slate-500 dark:text-[#8696a0] flex items-center gap-1 truncate">
                      <ClipboardList size={12} className="text-indigo-500 shrink-0" />
                      {coverage && coverage.assignedTemplates.length > 0
                        ? `${coverage.assignedTemplates.length} checklist(s) • ${coverage.totalTasksCount} tarefa(s)`
                        : 'Sem checklist vinculado ao cargo'}
                    </span>
                    {isOpenVacancy && coverage && coverage.totalTasksCount > 0 && (
                      <span className="text-[10px] font-bold text-rose-600 dark:text-rose-400 shrink-0 flex items-center gap-0.5">
                        <AlertTriangle size={11} /> Cobertura interina
                      </span>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Table View */}
      {viewMode === 'table' && filteredItems.length > 0 && (
        <div className="rounded-3xl bg-white dark:bg-[#111b21] border border-slate-200 dark:border-white/10 shadow-sm overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-200 dark:border-white/10 bg-slate-50/80 dark:bg-[#182229]/80 text-[10px] uppercase tracking-wider text-slate-500 dark:text-[#8696a0]">
                <th className="py-3 px-4">#</th>
                <th className="py-3 px-4">Colaborador / Situação</th>
                <th className="py-3 px-4">Cargo & Setor</th>
                <th className="py-3 px-4">Normal Legal</th>
                <th className="py-3 px-4">Praticado</th>
                <th className="py-3 px-4">HE / Dia & Mês</th>
                <th className="py-3 px-4">Salário + HE</th>
                <th className="py-3 px-4 text-right">Ação</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-white/5">
              {filteredItems.map(({ slot, calc, linkedProfile }) => {
                const isOpen = slot.status === 'open_vacancy';
                const pin = slot.collaboratorPin || linkedProfile?.pin;
                return (
                  <tr
                    key={slot.id}
                    className={`hover:bg-slate-50/80 dark:hover:bg-white/[0.02] ${
                      isOpen ? 'bg-rose-500/[0.03]' : ''
                    }`}
                  >
                    <td className="py-3 px-4 font-mono font-bold text-slate-700 dark:text-slate-300">
                      #{slot.slotCode}
                    </td>
                    <td className="py-3 px-4">
                      {isOpen ? (
                        <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-rose-500/15 text-rose-600 dark:text-rose-300 border border-rose-500/30 font-bold text-[11px]">
                          🚨 VAGA EM ABERTO
                        </span>
                      ) : (
                        <div>
                          <span className="font-bold text-slate-900 dark:text-white block">
                            {slot.collaboratorName || linkedProfile?.name}
                          </span>
                          {pin && (
                            <span className="text-[10px] font-mono text-slate-400">
                              PIN Totem preservado
                            </span>
                          )}
                        </div>
                      )}
                    </td>
                    <td className="py-3 px-4">
                      <span className="font-bold text-slate-800 dark:text-slate-200 block">
                        {slot.roleTitle}
                      </span>
                      <span className="text-[11px] text-slate-500 dark:text-[#8696a0]">
                        {slot.sectorName} • {slot.regime}
                      </span>
                    </td>
                    <td className="py-3 px-4 font-medium text-slate-700 dark:text-slate-300">
                      {calc.formattedLegalDaily}/dia ({calc.weeklyNormalHours}h)
                    </td>
                    <td className="py-3 px-4 font-mono text-slate-800 dark:text-slate-200">
                      {slot.contractualStartTime}–{slot.contractualEndTime}{' '}
                      <span className="text-slate-400 font-sans">({calc.formattedNetDaily})</span>
                    </td>
                    <td className="py-3 px-4">
                      {calc.overtimeDailyMinutes > 0 ? (
                        <span className="font-bold text-amber-600 dark:text-amber-400 block">
                          +{calc.formattedOvertimeDaily}/dia ({calc.monthlyOvertimeHours}h/mês)
                        </span>
                      ) : (
                        <span className="text-emerald-600 dark:text-emerald-400 font-semibold block">
                          0h
                        </span>
                      )}
                      {calc.nightClockDailyMinutes > 0 && (
                        <span className="text-[10px] font-bold text-indigo-600 dark:text-indigo-400">
                          🌙 Noturno {calc.formattedNightClockDaily}/dia (+{Math.round(calc.nightShiftRate * 100)}%)
                        </span>
                      )}
                    </td>
                    <td className="py-3 px-4">
                      {calc.baseSalary > 0 ? (
                        <div>
                          <span className="font-bold text-emerald-600 dark:text-emerald-400 block">
                            {formatBRL(calc.totalEstimatedMonthlyCompensation)}
                          </span>
                          <span className="text-[10px] text-slate-400">
                            Base {formatBRL(calc.baseSalary)} + HE{' '}
                            {formatBRL(calc.monthlyOvertimeValue)}
                          </span>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => onEditSlot(slot)}
                          className="text-amber-600 dark:text-amber-400 font-bold underline"
                        >
                          Informar salário
                        </button>
                      )}
                    </td>
                    <td className="py-3 px-4 text-right space-x-1.5">
                      {isOpen && (
                        <button
                          type="button"
                          onClick={() => onHireVacancy(slot)}
                          className="px-2.5 py-1 rounded-lg bg-rose-600 text-white font-bold text-[11px]"
                        >
                          Contratar
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => onEditSlot(slot)}
                        className="px-2.5 py-1 rounded-lg border border-slate-200 dark:border-white/10 text-slate-600 dark:text-slate-300 font-bold text-[11px]"
                      >
                        Editar
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};

export default HrWorkforceRosterTab;
