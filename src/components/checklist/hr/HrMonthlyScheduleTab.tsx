import React, { useState, useMemo } from 'react';
import {
  Calendar,
  ChevronLeft,
  ChevronRight,
  Sparkles,
  Repeat,
  ArrowLeftRight,
  RotateCcw,
  Save,
  CheckCircle2,
  AlertTriangle,
  ShieldAlert,
  UserPlus,
  X,
  Check,
  Clock,
  Users,
  Info,
  RefreshCw,
  Moon,
  Sliders
} from 'lucide-react';
import type {
  MonthlyWorkforceSchedule,
  ScheduleCellState,
  SectorOperatingWindow,
  WeekdayKey,
  WorkforceSlot
} from '../../../types/hrWorkforce';
import {
  FIXED_CLOSED_STORE_DSR_NOTE,
  applyWeekTemplateToMonth,
  assignOffDayRelief,
  clearMonthSchedule,
  evaluateMonthScheduleAudit,
  formatDurationMinutes,
  getDayCell,
  isOffCellState,
  isUnavailableForCoverState,
  setDayCell,
  simulate5x2MonthPattern,
  suggestReliefCandidates,
  swapSlotDays
} from '../../../utils/hrWorkforceEngine.mjs';

export interface HrMonthlyScheduleTabProps {
  slots: WorkforceSlot[];
  schedule: MonthlyWorkforceSchedule;
  yearMonth: string;
  sectorOperatingHours?: SectorOperatingWindow[];
  holidayDates?: string[];
  closedWeekdays?: WeekdayKey[];
  fixedDsrWeekday?: WeekdayKey | null;
  legalWeeklyHours?: number;
  legalDailyMinutes?: number;
  monthlyDivisor?: number;
  hasUnsavedChanges?: boolean;
  saving?: boolean;
  onYearMonthChange: (nextYearMonth: string) => void;
  onScheduleChange: (nextSchedule: MonthlyWorkforceSchedule) => void;
  onSaveDraft?: (schedule: MonthlyWorkforceSchedule) => Promise<void> | void;
  onPublishSchedule?: (schedule: MonthlyWorkforceSchedule) => Promise<void> | void;
  onResetSchedule?: () => Promise<void> | void;
  onHireVacancy?: (slot: WorkforceSlot) => void;
  onOpenParameterization?: () => void;
}

const WEEKDAY_SHORT_LABELS: Record<string, string> = {
  dom: 'Dom',
  seg: 'Seg',
  ter: 'Ter',
  qua: 'Qua',
  qui: 'Qui',
  sex: 'Sex',
  sab: 'Sáb'
};

const CELL_STATE_OPTIONS: Array<{
  state: ScheduleCellState;
  label: string;
  short: string;
  badgeCls: string;
}> = [
  {
    state: 'unset',
    label: 'Em Branco (Não Definido)',
    short: '—',
    badgeCls: 'bg-slate-100 dark:bg-[#182229] text-slate-400 border-slate-200 dark:border-white/5'
  },
  {
    state: 'work',
    label: 'Trabalhando Normal',
    short: 'TRAB',
    badgeCls: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30'
  },
  {
    state: 'cover',
    label: 'Trabalhando + Cobrindo Folga',
    short: 'COB',
    badgeCls: 'bg-violet-500/15 text-violet-700 dark:text-violet-300 border-violet-500/35'
  },
  {
    state: 'off',
    label: 'Folga 5x2 Compensada',
    short: 'FOLGA',
    badgeCls: 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/35'
  },
  {
    state: 'dsr',
    label: 'DSR (Descanso Semanal)',
    short: 'DSR',
    badgeCls: 'bg-sky-500/15 text-sky-700 dark:text-sky-300 border-sky-500/35'
  },
  {
    state: 'vacation',
    label: 'Férias',
    short: 'FÉR',
    badgeCls: 'bg-cyan-500/15 text-cyan-700 dark:text-cyan-300 border-cyan-500/35'
  },
  {
    state: 'absence',
    label: 'Ausência / Falta / Atestado',
    short: 'AUS',
    badgeCls: 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/35'
  }
];

const formatBRL = (value: number) =>
  new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(
    Number.isFinite(value) ? value : 0
  );

function shiftMonth(yearMonth: string, deltaMonths: number): string {
  const [y, m] = yearMonth.split('-').map(Number);
  if (!y || !m) return yearMonth;
  const dt = new Date(Date.UTC(y, m - 1 + deltaMonths, 1));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}`;
}

function firstNameOnly(name?: string | null, fallback = 'Posto'): string {
  if (!name) return fallback;
  return name.trim().split(/\s+/)[0] || fallback;
}

const toEngineArray = <T extends object>(items: T[]): Array<Partial<T> & Record<string, unknown>> =>
  items as unknown as Array<Partial<T> & Record<string, unknown>>;

export const HrMonthlyScheduleTab: React.FC<HrMonthlyScheduleTabProps> = ({
  slots,
  schedule,
  yearMonth,
  sectorOperatingHours = [],
  holidayDates = [],
  closedWeekdays = [],
  fixedDsrWeekday = null,
  legalWeeklyHours = 42,
  legalDailyMinutes = 504,
  monthlyDivisor = 210,
  hasUnsavedChanges = false,
  saving = false,
  onYearMonthChange,
  onScheduleChange,
  onSaveDraft,
  onPublishSchedule,
  onResetSchedule,
  onHireVacancy,
  onOpenParameterization
}) => {
  const [selectedSector, setSelectedSector] = useState<string>('all');
  const [simulateWithOpenVacancies, setSimulateWithOpenVacancies] = useState<boolean>(false);
  const [feedbackBanner, setFeedbackBanner] = useState<{
    kind: 'info' | 'error' | 'success';
    text: string;
  } | null>(null);

  // Cell Day & Relief Inspector modal state
  const [inspectedCell, setInspectedCell] = useState<{
    slotId: string;
    dateISO: string;
  } | null>(null);
  const [allowCrossSectorInInspector, setAllowCrossSectorInInspector] = useState(false);

  // Swap Days tool state
  const [showSwapPanel, setShowSwapPanel] = useState(false);
  const [swapSlotA, setSwapSlotA] = useState('');
  const [swapDateA, setSwapDateA] = useState('');
  const [swapSlotB, setSwapSlotB] = useState('');
  const [swapDateB, setSwapDateB] = useState('');

  const activeSlots = useMemo(
    () =>
      slots
        .filter((s) => s.status !== 'inactive')
        .sort((a, b) =>
          (a.slotCode || '').localeCompare(b.slotCode || '', undefined, { numeric: true })
        ),
    [slots]
  );

  const slotMap = useMemo(() => {
    const m = new Map<string, WorkforceSlot>();
    for (const s of activeSlots) m.set(s.id, s);
    return m;
  }, [activeSlots]);

  const effectiveClosedWeekdays = useMemo<WeekdayKey[]>(
    () =>
      closedWeekdays.length > 0
        ? closedWeekdays
        : Array.isArray(schedule.closedWeekdays) && schedule.closedWeekdays.length > 0
          ? schedule.closedWeekdays
          : fixedDsrWeekday
            ? [fixedDsrWeekday]
            : [],
    [closedWeekdays, schedule.closedWeekdays, fixedDsrWeekday]
  );

  const closedWeekdaySet = useMemo(
    () => new Set<WeekdayKey>(effectiveClosedWeekdays),
    [effectiveClosedWeekdays]
  );

  const audit = useMemo(
    () =>
      evaluateMonthScheduleAudit(
        toEngineArray(activeSlots),
        schedule,
        toEngineArray(sectorOperatingHours),
        {
          holidayDates,
          closedWeekdays: effectiveClosedWeekdays,
          fixedDsrWeekday
        }
      ),
    [
      activeSlots,
      schedule,
      sectorOperatingHours,
      holidayDates,
      effectiveClosedWeekdays,
      fixedDsrWeekday
    ]
  );

  const monthlyStatsBySlot = useMemo(() => {
    const m = new Map(audit.collaboratorMonthlyHours.map((item) => [item.slotId, item]));
    return m;
  }, [audit]);

  const sectorsGrouping = useMemo(() => {
    const groups = new Map<string, { sectorId: string; sectorName: string; slots: WorkforceSlot[] }>();
    for (const slot of activeSlots) {
      if (selectedSector !== 'all' && slot.sectorId !== selectedSector) continue;
      if (!groups.has(slot.sectorId)) {
        groups.set(slot.sectorId, {
          sectorId: slot.sectorId,
          sectorName: slot.sectorName,
          slots: []
        });
      }
      groups.get(slot.sectorId)!.slots.push(slot);
    }
    return Array.from(groups.values());
  }, [activeSlots, selectedSector]);

  const allSectorOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const s of activeSlots) map.set(s.sectorId, s.sectorName);
    return Array.from(map.entries()).map(([id, name]) => ({ id, name }));
  }, [activeSlots]);

  const dailyTotalActiveMap = useMemo(() => {
    const map = new Map<string, number>();
    for (const item of audit.dailySectorHeadcount) {
      if (selectedSector !== 'all' && item.sectorId !== selectedSector) continue;
      map.set(item.dateISO, (map.get(item.dateISO) || 0) + item.activeWorkingCount);
    }
    return map;
  }, [audit.dailySectorHeadcount, selectedSector]);

  // Manipulation Actions
  const handleSimulate5x2 = () => {
    const simulated = simulate5x2MonthPattern(toEngineArray(activeSlots), yearMonth, {
      tenantId: schedule.tenantId,
      unitId: schedule.unitId,
      includeOpenVacancies: simulateWithOpenVacancies,
      closedWeekdays: effectiveClosedWeekdays,
      fixedDsrWeekday
    });
    onScheduleChange(simulated);
    const uncov = simulated.simulationSummary?.uncoveredOffDaysCount || 0;
    const closedMsg =
      effectiveClosedWeekdays.length > 0
        ? ` (${effectiveClosedWeekdays.map((d) => WEEKDAY_SHORT_LABELS[d] || d).join(', ')} fixado como DSR coletivo • 2ª folga revezada nos dias abertos)`
        : '';
    setFeedbackBanner({
      kind: uncov > 0 ? 'info' : 'success',
      text:
        uncov > 0
          ? `Simulação 5x2 editável gerada${closedMsg}! ${simulated.simulationSummary?.coveredOffDays || 0} folgas pareadas e ${uncov} folga(s) sem cobertura interna (verifique setores com Vagas em Aberto).`
          : `Simulação 5x2 editável gerada${closedMsg} com 100% das folgas pareadas sem conflitos de liderança!`
    });
  };

  const handleReplicateFirstWeek = () => {
    const first7Dates = schedule.days.slice(0, 7).map((d) => d.dateISO);
    const next = applyWeekTemplateToMonth(schedule, first7Dates, yearMonth);
    onScheduleChange(next);
    setFeedbackBanner({
      kind: 'success',
      text: 'Padrão da 1ª semana (dias 01 a 07) replicado para todas as semanas do mês!'
    });
  };

  const handleClearMonth = async () => {
    const cleared = clearMonthSchedule(schedule);
    onScheduleChange(cleared);
    if (onResetSchedule) {
      await onResetSchedule();
    }
    setFeedbackBanner({
      kind: 'info',
      text: 'Grade mensal limpa — todas as células voltaram ao estado destravado (Em Branco).'
    });
  };

  const handleExecuteSwap = (e: React.FormEvent) => {
    e.preventDefault();
    if (!swapSlotA || !swapSlotB || !swapDateA || !swapDateB) return;
    const swapped = swapSlotDays(schedule, swapSlotA, swapSlotB, swapDateA, swapDateB);
    onScheduleChange(swapped);
    setShowSwapPanel(false);
    setFeedbackBanner({
      kind: 'success',
      text: 'Permuta de dias aplicada e vínculos de cobertura reconciliados automaticamente!'
    });
  };

  // Inspector helpers
  const inspectedSlot = inspectedCell ? slotMap.get(inspectedCell.slotId) || null : null;
  const inspectedDayCell =
    inspectedCell && inspectedSlot
      ? getDayCell(schedule, inspectedSlot.id, inspectedCell.dateISO)
      : null;

  const reliefSuggestions = useMemo(() => {
    if (!inspectedCell || !inspectedSlot) return [];
    return suggestReliefCandidates(
      toEngineArray(activeSlots),
      schedule,
      inspectedCell.dateISO,
      inspectedSlot.id,
      {
        includeCrossSector: allowCrossSectorInInspector,
        includeOpenVacancies: simulateWithOpenVacancies
      }
    );
  }, [
    inspectedCell,
    inspectedSlot,
    activeSlots,
    schedule,
    allowCrossSectorInInspector,
    simulateWithOpenVacancies
  ]);

  const handleInspectorStateChange = (nextState: ScheduleCellState) => {
    if (!inspectedCell) return;
    const updated = setDayCell(schedule, inspectedCell.slotId, inspectedCell.dateISO, {
      state: nextState
    });
    onScheduleChange(updated);
  };

  const handleAssignReliefInInspector = (coveringSlotId: string | null) => {
    if (!inspectedCell) return;
    const res = assignOffDayRelief(
      schedule,
      inspectedCell.dateISO,
      inspectedCell.slotId,
      coveringSlotId,
      {
        slots: activeSlots,
        allowCrossSector: allowCrossSectorInInspector,
        allowOpenVacancyCover: simulateWithOpenVacancies
      }
    );
    if (!res.ok) {
      setFeedbackBanner({
        kind: 'error',
        text: res.errorMessage || 'Não foi possível atribuir a cobertura de folga.'
      });
      return;
    }
    onScheduleChange(res.schedule);
    if (res.warnings.length > 0) {
      setFeedbackBanner({ kind: 'info', text: res.warnings.join(' ') });
    }
  };

  const statusBadgeMeta =
    schedule.status === 'published'
      ? {
          label: 'Escala Publicada',
          cls: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30'
        }
      : schedule.status === 'simulated'
        ? {
            label: 'Simulação 5x2 Editável',
            cls: 'bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 border-indigo-500/30'
          }
        : schedule.status === 'draft_editing'
          ? {
              label: 'Rascunho em Montagem',
              cls: 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30'
            }
          : {
              label: 'Estrutura Limpa (Não Travada)',
              cls: 'bg-slate-200/70 dark:bg-white/10 text-slate-700 dark:text-slate-300 border-slate-300 dark:border-white/10'
            };

  return (
    <div className="space-y-5">
      {/* Unlocked Structure Notice when draft_empty */}
      {audit.isScheduleEmpty && (
        <div className="p-4 rounded-3xl bg-gradient-to-r from-indigo-500/10 via-emerald-500/5 to-transparent border border-indigo-500/25 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-start gap-3 max-w-3xl">
            <Info size={18} className="text-indigo-500 shrink-0 mt-0.5" />
            <div>
              <h4 className="text-xs sm:text-sm font-bold text-slate-900 dark:text-white">
                Estrutura pronta para montagem e manipulação da escala mensal — nenhuma escala fixa travada
              </h4>
              <p className="text-xs text-slate-600 dark:text-[#8696a0]">
                O mês inicia limpo para você montar livremente quando decidir. Clique em qualquer célula para lançar dias/folgas e definir <strong>quem cobre quem</strong>, ou clique em <strong>&ldquo;Simular Sugestão 5x2&rdquo;</strong> para gerar um rascunho editável em 1 segundo.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={handleSimulate5x2}
            className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold shadow-md shadow-indigo-600/25 flex items-center gap-1.5 shrink-0"
          >
            <Sparkles size={14} />
            Testar Simulação 5x2 Agora
          </button>
        </div>
      )}

      {feedbackBanner && (
        <div
          className={`p-3.5 rounded-2xl border text-xs font-semibold flex items-center justify-between gap-3 ${
            feedbackBanner.kind === 'error'
              ? 'bg-rose-500/10 border-rose-500/30 text-rose-700 dark:text-rose-300'
              : feedbackBanner.kind === 'success'
                ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-700 dark:text-emerald-300'
                : 'bg-indigo-500/10 border-indigo-500/30 text-indigo-700 dark:text-indigo-300'
          }`}
        >
          <span>{feedbackBanner.text}</span>
          <button type="button" onClick={() => setFeedbackBanner(null)}>
            <X size={14} />
          </button>
        </div>
      )}

      {/* Manipulation Toolbar */}
      <div className="p-4 rounded-3xl bg-white dark:bg-[#111b21] border border-slate-200 dark:border-white/10 shadow-sm space-y-3.5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          {/* Month Selector & Status Badge */}
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="flex items-center rounded-2xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#182229] p-1">
              <button
                type="button"
                onClick={() => onYearMonthChange(shiftMonth(yearMonth, -1))}
                className="p-1.5 rounded-xl hover:bg-white dark:hover:bg-white/10 text-slate-600 dark:text-slate-300"
                title="Mês anterior"
              >
                <ChevronLeft size={15} />
              </button>
              <div className="px-2 flex items-center gap-1.5">
                <Calendar size={14} className="text-indigo-500" />
                <input
                  type="month"
                  value={yearMonth}
                  onChange={(e) => e.target.value && onYearMonthChange(e.target.value)}
                  className="bg-transparent text-xs sm:text-sm font-black text-slate-900 dark:text-white focus:outline-none"
                />
              </div>
              <button
                type="button"
                onClick={() => onYearMonthChange(shiftMonth(yearMonth, 1))}
                className="p-1.5 rounded-xl hover:bg-white dark:hover:bg-white/10 text-slate-600 dark:text-slate-300"
                title="Próximo mês"
              >
                <ChevronRight size={15} />
              </button>
            </div>

            <span
              className={`px-3 py-1 rounded-full text-[11px] font-bold border ${statusBadgeMeta.cls}`}
            >
              {statusBadgeMeta.label}
              {hasUnsavedChanges ? ' • Alterações não salvas' : ''}
            </span>

            <select
              value={selectedSector}
              onChange={(e) => setSelectedSector(e.target.value)}
              className="px-3 py-2 rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#182229] text-xs font-bold text-slate-700 dark:text-slate-200"
            >
              <option value="all">Todos os Setores</option>
              {allSectorOptions.map((sec) => (
                <option key={sec.id} value={sec.id}>
                  Setor: {sec.name}
                </option>
              ))}
            </select>
          </div>

          {/* Save & Publish Buttons */}
          <div className="flex flex-wrap items-center gap-2">
            {onSaveDraft && (
              <button
                type="button"
                disabled={saving}
                onClick={() => onSaveDraft(schedule)}
                className="px-3.5 py-2 rounded-xl border border-indigo-500/30 bg-indigo-500/10 hover:bg-indigo-500/20 text-indigo-700 dark:text-indigo-300 text-xs font-bold flex items-center gap-1.5 disabled:opacity-60"
              >
                {saving ? <RefreshCw size={13} className="animate-spin" /> : <Save size={13} />}
                Salvar Rascunho
              </button>
            )}
            {onPublishSchedule && (
              <button
                type="button"
                disabled={saving || audit.isScheduleEmpty}
                onClick={() =>
                  onPublishSchedule({
                    ...schedule,
                    status: 'published'
                  })
                }
                className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold shadow-md shadow-emerald-600/20 flex items-center gap-1.5 disabled:opacity-50"
              >
                <CheckCircle2 size={14} />
                Publicar Escala
              </button>
            )}
          </div>
        </div>

        {/* Manipulation Tools Row */}
        <div className="pt-2.5 border-t border-slate-100 dark:border-white/5 flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleSimulate5x2}
              className="px-3 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold flex items-center gap-1.5 shadow-sm"
            >
              <Sparkles size={13} />
              Simular Sugestão 5x2 Equilibrada
            </button>

            <button
              type="button"
              onClick={handleReplicateFirstWeek}
              className="px-3 py-1.5 rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#182229] text-xs font-bold text-slate-700 dark:text-slate-200 hover:border-indigo-400 flex items-center gap-1.5"
            >
              <Repeat size={13} className="text-indigo-500" />
              Replicar 1ª Semana p/ Mês
            </button>

            <button
              type="button"
              onClick={() => {
                setShowSwapPanel((v) => !v);
                if (!swapSlotA && activeSlots[0]) setSwapSlotA(activeSlots[0].id);
                if (!swapSlotB && activeSlots[1]) setSwapSlotB(activeSlots[1].id);
                if (!swapDateA && schedule.days[0]) setSwapDateA(schedule.days[0].dateISO);
                if (!swapDateB && schedule.days[0]) setSwapDateB(schedule.days[0].dateISO);
              }}
              className="px-3 py-1.5 rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#182229] text-xs font-bold text-slate-700 dark:text-slate-200 hover:border-indigo-400 flex items-center gap-1.5"
            >
              <ArrowLeftRight size={13} className="text-amber-500" />
              Permutar / Trocar Dias
            </button>

            <button
              type="button"
              onClick={handleClearMonth}
              className="px-3 py-1.5 rounded-xl border border-rose-500/25 bg-rose-500/5 text-xs font-bold text-rose-600 dark:text-rose-400 hover:bg-rose-500/15 flex items-center gap-1.5"
            >
              <RotateCcw size={13} />
              Limpar / Resetar Grade
            </button>
          </div>

          <label className="flex items-center gap-2 text-xs text-slate-600 dark:text-[#8696a0] cursor-pointer">
            <input
              type="checkbox"
              checked={simulateWithOpenVacancies}
              onChange={(e) => setSimulateWithOpenVacancies(e.target.checked)}
              className="rounded accent-indigo-600"
            />
            <span>Simular incluindo Vagas em Aberto (cenário quadro completo)</span>
          </label>
        </div>

        {/* Active Establishment Context Pill Bar (42h Law + Closed Weekday DSR) */}
        <div className="pt-2.5 border-t border-slate-100 dark:border-white/5 flex flex-wrap items-center justify-between gap-2 text-[11px]">
          <div className="flex flex-wrap items-center gap-2">
            <span className="px-2.5 py-1 rounded-full bg-indigo-500/10 border border-indigo-500/25 text-indigo-700 dark:text-indigo-300 font-bold">
              Lei 5x2 Vigente: {legalWeeklyHours}h/sem • {formatDurationMinutes(legalDailyMinutes)}/dia • Divisor {monthlyDivisor}
            </span>
            {effectiveClosedWeekdays.length > 0 ? (
              <span className="px-2.5 py-1 rounded-full bg-sky-500/15 border border-sky-500/35 text-sky-800 dark:text-sky-200 font-bold">
                🏠 Casa Fechada:{' '}
                {effectiveClosedWeekdays
                  .map((d) => WEEKDAY_SHORT_LABELS[d] || d)
                  .join(', ')}{' '}
                = DSR Fixo Coletivo (2ª folga 5x2 revezada nos dias abertos)
              </span>
            ) : (
              <span className="px-2.5 py-1 rounded-full bg-slate-100 dark:bg-[#182229] border border-slate-200 dark:border-white/10 text-slate-600 dark:text-slate-300 font-semibold">
                Operação 7 dias/semana (2 folgas rotativas por colaborador)
              </span>
            )}
          </div>

          {onOpenParameterization && (
            <button
              type="button"
              onClick={onOpenParameterization}
              className="text-indigo-600 dark:text-indigo-400 hover:underline font-bold flex items-center gap-1"
            >
              <Sliders size={12} />
              Parametrizar Dias Fechados & Lei 5x2
            </button>
          )}
        </div>

        {/* Optional Swap Days Drawer */}
        {showSwapPanel && (
          <form
            onSubmit={handleExecuteSwap}
            className="p-3.5 rounded-2xl bg-slate-50 dark:bg-[#182229] border border-amber-500/30 grid grid-cols-1 sm:grid-cols-5 gap-2.5 items-end"
          >
            <div>
              <label className="block text-[10px] font-bold uppercase text-slate-400 mb-1">
                Colaborador A
              </label>
              <select
                value={swapSlotA}
                onChange={(e) => setSwapSlotA(e.target.value)}
                className="w-full px-2.5 py-1.5 rounded-xl border border-slate-200 dark:border-white/10 bg-white dark:bg-[#111b21] text-xs text-slate-900 dark:text-white"
              >
                {activeSlots.map((s) => (
                  <option key={s.id} value={s.id}>
                    #{s.slotCode} {s.collaboratorName || s.roleTitle}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[10px] font-bold uppercase text-slate-400 mb-1">
                Data A
              </label>
              <select
                value={swapDateA}
                onChange={(e) => setSwapDateA(e.target.value)}
                className="w-full px-2.5 py-1.5 rounded-xl border border-slate-200 dark:border-white/10 bg-white dark:bg-[#111b21] text-xs text-slate-900 dark:text-white"
              >
                {schedule.days.map((d) => (
                  <option key={d.dateISO} value={d.dateISO}>
                    {d.dateISO} ({WEEKDAY_SHORT_LABELS[d.weekdayKey]})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[10px] font-bold uppercase text-slate-400 mb-1">
                Colaborador B
              </label>
              <select
                value={swapSlotB}
                onChange={(e) => setSwapSlotB(e.target.value)}
                className="w-full px-2.5 py-1.5 rounded-xl border border-slate-200 dark:border-white/10 bg-white dark:bg-[#111b21] text-xs text-slate-900 dark:text-white"
              >
                {activeSlots.map((s) => (
                  <option key={s.id} value={s.id}>
                    #{s.slotCode} {s.collaboratorName || s.roleTitle}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[10px] font-bold uppercase text-slate-400 mb-1">
                Data B
              </label>
              <select
                value={swapDateB}
                onChange={(e) => setSwapDateB(e.target.value)}
                className="w-full px-2.5 py-1.5 rounded-xl border border-slate-200 dark:border-white/10 bg-white dark:bg-[#111b21] text-xs text-slate-900 dark:text-white"
              >
                {schedule.days.map((d) => (
                  <option key={d.dateISO} value={d.dateISO}>
                    {d.dateISO} ({WEEKDAY_SHORT_LABELS[d.weekdayKey]})
                  </option>
                ))}
              </select>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="submit"
                className="flex-1 py-1.5 px-3 rounded-xl bg-amber-500 hover:bg-amber-400 text-white text-xs font-bold"
              >
                Trocar
              </button>
              <button
                type="button"
                onClick={() => setShowSwapPanel(false)}
                className="p-1.5 rounded-xl border border-slate-200 dark:border-white/10 text-slate-400"
              >
                <X size={14} />
              </button>
            </div>
          </form>
        )}
      </div>

      {/* Monthly Matrix Grid (01..31 grouped by Sector) */}
      <div className="rounded-3xl bg-white dark:bg-[#111b21] border border-slate-200 dark:border-white/10 shadow-sm overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-xs select-none">
            <thead>
              <tr className="bg-slate-50 dark:bg-[#182229] border-b border-slate-200 dark:border-white/10">
                <th className="sticky left-0 z-20 bg-slate-50 dark:bg-[#182229] py-2.5 px-3 text-left min-w-[230px] border-r border-slate-200 dark:border-white/10">
                  <span className="text-[10px] font-black uppercase tracking-wider text-slate-500 dark:text-[#8696a0]">
                    Posto / Colaborador / Turno
                  </span>
                </th>
                {schedule.days.map((d) => {
                  const isClosedCol = closedWeekdaySet.has(d.weekdayKey);
                  return (
                    <th
                      key={d.dateISO}
                      className={`py-2 px-1 text-center min-w-[56px] border-r border-slate-100 dark:border-white/5 ${
                        isClosedCol
                          ? 'bg-sky-500/[0.12]'
                          : d.isWeekend
                            ? 'bg-indigo-500/[0.06]'
                            : ''
                      }`}
                    >
                      <span
                        className={`block text-[10px] uppercase font-bold ${
                          isClosedCol
                            ? 'text-sky-700 dark:text-sky-300'
                            : 'text-slate-400'
                        }`}
                      >
                        {WEEKDAY_SHORT_LABELS[d.weekdayKey]}
                      </span>
                      <span className="block text-xs font-black text-slate-800 dark:text-white">
                        {String(d.dayOfMonth).padStart(2, '0')}
                      </span>
                      {isClosedCol && (
                        <span className="inline-block mt-0.5 px-1 py-0.2 rounded bg-sky-600 text-white text-[8px] font-black leading-tight">
                          FECH
                        </span>
                      )}
                    </th>
                  );
                })}
              </tr>
            </thead>

            <tbody>
              {sectorsGrouping.map((group) => (
                <React.Fragment key={group.sectorId}>
                  {/* Sector Group Banner Row */}
                  <tr className="bg-slate-100/80 dark:bg-[#202c33]/90 border-y border-slate-200 dark:border-white/10">
                    <td
                      colSpan={schedule.days.length + 1}
                      className="py-1.5 px-3 text-[11px] font-black uppercase tracking-wider text-indigo-700 dark:text-indigo-300"
                    >
                      Setor {group.sectorName} ({group.slots.filter((s) => s.status === 'hired').length} contratado(s) / {group.slots.length} necessário(s))
                    </td>
                  </tr>

                  {group.slots.map((slot) => {
                    const isOpen = slot.status === 'open_vacancy';
                    const mStats = monthlyStatsBySlot.get(slot.id);

                    return (
                      <tr
                        key={slot.id}
                        className={`border-b border-slate-100 dark:border-white/5 ${
                          isOpen ? 'bg-rose-500/[0.03]' : 'hover:bg-slate-50/40 dark:hover:bg-white/[0.01]'
                        }`}
                      >
                        {/* Sticky Collaborator Info Cell */}
                        <td className="sticky left-0 z-10 bg-white dark:bg-[#111b21] py-2 px-3 border-r border-slate-200 dark:border-white/10">
                          <div className="flex items-center justify-between gap-2">
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5">
                                <span className="font-mono text-[10px] font-bold text-slate-400">
                                  #{slot.slotCode}
                                </span>
                                {isOpen ? (
                                  <span className="text-[11px] font-black text-rose-600 dark:text-rose-400 truncate">
                                    🚨 VAGA: {slot.roleTitle}
                                  </span>
                                ) : (
                                  <span className="text-xs font-bold text-slate-900 dark:text-white truncate">
                                    {slot.collaboratorName || slot.roleTitle}
                                  </span>
                                )}
                              </div>
                              <div className="text-[10px] text-slate-500 dark:text-[#8696a0] flex items-center gap-1.5">
                                <span className="truncate">{slot.roleTitle}</span>
                                <span>•</span>
                                <span className="font-mono">
                                  {slot.contractualStartTime}–{slot.contractualEndTime}
                                </span>
                              </div>
                            </div>

                            {isOpen && onHireVacancy ? (
                              <button
                                type="button"
                                onClick={() => onHireVacancy(slot)}
                                className="px-2 py-1 rounded-lg bg-rose-600 text-white text-[10px] font-bold shrink-0"
                                title="Contratar colaborador para esta vaga"
                              >
                                <UserPlus size={11} />
                              </button>
                            ) : mStats && !audit.isScheduleEmpty ? (
                              <div className="text-right shrink-0">
                                <span className="block text-[10px] font-bold text-emerald-600 dark:text-emerald-400">
                                  {mStats.workedDaysCount}T / {mStats.offDaysCount}F
                                </span>
                                {mStats.actualOvertimeHours > 0 && (
                                  <span className="block text-[9px] font-bold text-amber-600 dark:text-amber-400">
                                    +{mStats.actualOvertimeHours}h HE
                                  </span>
                                )}
                              </div>
                            ) : null}
                          </div>
                        </td>

                        {/* Day Cells 01..31 */}
                        {schedule.days.map((d) => {
                          const cell = getDayCell(schedule, slot.id, d.dateISO);
                          const coverPartner = cell.coveredBySlotId
                            ? slotMap.get(cell.coveredBySlotId)
                            : null;
                          const coveringTargets = cell.coversForSlotIds
                            .map((id) => slotMap.get(id))
                            .filter(Boolean) as WorkforceSlot[];

                          const isClosedWeekday =
                            closedWeekdaySet.has(d.weekdayKey) ||
                            cell.notes === FIXED_CLOSED_STORE_DSR_NOTE;
                          const isOff = isOffCellState(cell.state);
                          const isUncoveredOff = isOff && !coverPartner && !isClosedWeekday;

                          let cellBg = isClosedWeekday
                            ? 'bg-sky-500/[0.06]'
                            : d.isWeekend
                              ? 'bg-indigo-500/[0.02]'
                              : '';
                          let badgeText = isClosedWeekday && cell.state === 'unset' ? 'FECH' : '—';
                          let badgeStyle = isClosedWeekday && cell.state === 'unset'
                            ? 'bg-sky-500/10 text-sky-600 dark:text-sky-400 border border-sky-500/25'
                            : 'text-slate-300 dark:text-slate-600';

                          if (cell.state === 'work') {
                            badgeText = coveringTargets.length > 0 ? 'COB' : 'T';
                            badgeStyle =
                              coveringTargets.length > 0
                                ? 'bg-violet-500/15 text-violet-700 dark:text-violet-300 border border-violet-500/30'
                                : 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/25';
                          } else if (cell.state === 'cover') {
                            badgeText = 'COB';
                            badgeStyle =
                              'bg-violet-500/20 text-violet-700 dark:text-violet-300 border border-violet-500/35';
                          } else if (cell.state === 'off') {
                            badgeText = isClosedWeekday ? 'DSR FIXO' : 'FOLGA';
                            badgeStyle = isClosedWeekday
                              ? 'bg-sky-500/20 text-sky-800 dark:text-sky-200 border border-sky-500/40'
                              : isUncoveredOff
                                ? 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border border-rose-500/40'
                                : 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/35';
                          } else if (cell.state === 'dsr') {
                            badgeText = isClosedWeekday ? 'DSR FIXO' : 'DSR';
                            badgeStyle = isClosedWeekday
                              ? 'bg-sky-500/20 text-sky-800 dark:text-sky-200 border border-sky-500/40'
                              : isUncoveredOff
                                ? 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border border-rose-500/40'
                                : 'bg-sky-500/15 text-sky-700 dark:text-sky-300 border border-sky-500/35';
                          } else if (cell.state === 'vacation') {
                            badgeText = 'FÉR';
                            badgeStyle =
                              'bg-cyan-500/15 text-cyan-700 dark:text-cyan-300 border border-cyan-500/35';
                          } else if (cell.state === 'absence') {
                            badgeText = 'AUS';
                            badgeStyle =
                              'bg-rose-500/20 text-rose-700 dark:text-rose-300 border border-rose-500/40';
                          }

                          return (
                            <td
                              key={d.dateISO}
                              onClick={() =>
                                setInspectedCell({ slotId: slot.id, dateISO: d.dateISO })
                              }
                              className={`p-1 text-center border-r border-slate-100 dark:border-white/5 cursor-pointer hover:bg-indigo-500/10 transition-colors align-middle ${cellBg}`}
                            >
                              <div className="flex flex-col items-center justify-center gap-0.5 min-h-[38px]">
                                <span
                                  className={`px-1.5 py-0.5 rounded-md text-[9px] font-black leading-tight ${badgeStyle}`}
                                >
                                  {badgeText}
                                </span>

                                {isClosedWeekday && isOff && (
                                  <span className="text-[8px] font-bold text-sky-600 dark:text-sky-300 truncate max-w-[52px]">
                                    Fechado
                                  </span>
                                )}

                                {isOff && !isClosedWeekday && coverPartner && (
                                  <span className="text-[8px] font-bold text-emerald-600 dark:text-emerald-400 truncate max-w-[50px]">
                                    Cob:{firstNameOnly(coverPartner.collaboratorName, coverPartner.roleTitle)}
                                  </span>
                                )}

                                {isUncoveredOff && (
                                  <span className="text-[8px] font-bold text-rose-500 truncate max-w-[50px]">
                                    S/ Cob.
                                  </span>
                                )}

                                {coveringTargets.length > 0 && (
                                  <span className="text-[8px] font-bold text-violet-600 dark:text-violet-300 truncate max-w-[50px]">
                                    p/{firstNameOnly(
                                      coveringTargets[0].collaboratorName,
                                      coveringTargets[0].roleTitle
                                    )}
                                  </span>
                                )}
                              </div>
                            </td>
                          );
                        })}
                      </tr>
                    );
                  })}
                </React.Fragment>
              ))}

              {/* Footer Daily Active Headcount Row */}
              <tr className="bg-slate-50 dark:bg-[#182229] border-t-2 border-slate-200 dark:border-white/10">
                <td className="sticky left-0 z-10 bg-slate-50 dark:bg-[#182229] py-2 px-3 border-r border-slate-200 dark:border-white/10 text-[11px] font-black text-slate-700 dark:text-slate-200 flex items-center gap-1.5">
                  <Users size={13} className="text-indigo-500" />
                  Total Ativos no Dia
                </td>
                {schedule.days.map((d) => {
                  const count = dailyTotalActiveMap.get(d.dateISO) || 0;
                  const isClosedCol = closedWeekdaySet.has(d.weekdayKey);
                  return (
                    <td
                      key={d.dateISO}
                      className={`py-2 px-1 text-center font-mono text-xs font-black border-r border-slate-100 dark:border-white/5 ${
                        isClosedCol && count === 0
                          ? 'text-sky-600 dark:text-sky-400 bg-sky-500/[0.08]'
                          : 'text-slate-700 dark:text-slate-200'
                      }`}
                    >
                      {isClosedCol && count === 0
                        ? 'FECH'
                        : audit.isScheduleEmpty
                          ? '—'
                          : count}
                    </td>
                  );
                })}
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      {/* Live Schedule Audit Panel */}
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4">
        {/* Audit Card 1: Leadership Double-Off Collisions */}
        <div className="p-5 rounded-3xl bg-white dark:bg-[#111b21] border border-slate-200 dark:border-white/10 shadow-sm space-y-3">
          <div className="flex items-center justify-between">
            <h4 className="text-xs font-black uppercase tracking-wider text-slate-700 dark:text-slate-200 flex items-center gap-1.5">
              <ShieldAlert
                size={15}
                className={
                  audit.criticalRoleCollisions.length > 0 ? 'text-rose-500' : 'text-emerald-500'
                }
              />
              Colisões de Liderança ({audit.criticalRoleCollisions.length})
            </h4>
          </div>

          {audit.criticalRoleCollisions.length === 0 ? (
            <p className="text-xs text-emerald-600 dark:text-emerald-400 font-medium">
              Nenhuma folga dupla simultânea entre cargos críticos (ex: Gerente + Sub Gerente).
            </p>
          ) : (
            <div className="space-y-2 max-h-48 overflow-y-auto pr-1">
              {audit.criticalRoleCollisions.map((col, idx) => (
                <div
                  key={`${col.dateISO}-${idx}`}
                  className="p-2.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-[11px] text-rose-700 dark:text-rose-300"
                >
                  <strong className="block">{col.dateISO} ({WEEKDAY_SHORT_LABELS[col.weekdayKey]})</strong>
                  <span>{col.message}</span>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Audit Card 2: Uncovered Off-Days */}
        <div className="p-5 rounded-3xl bg-white dark:bg-[#111b21] border border-slate-200 dark:border-white/10 shadow-sm space-y-3">
          <div className="flex items-center justify-between">
            <h4 className="text-xs font-black uppercase tracking-wider text-slate-700 dark:text-slate-200 flex items-center gap-1.5">
              <AlertTriangle
                size={15}
                className={
                  audit.uncoveredOffDays.length > 0 ? 'text-amber-500' : 'text-emerald-500'
                }
              />
              Folgas sem Cobertura ({audit.uncoveredOffDays.length})
            </h4>
            {!audit.isScheduleEmpty && (
              <span className="text-[11px] font-bold text-indigo-600 dark:text-indigo-400">
                {audit.summary.offDayCoverageRatePercent}% cobertas
              </span>
            )}
          </div>

          {audit.uncoveredOffDays.length === 0 ? (
            <p className="text-xs text-slate-500 dark:text-[#8696a0]">
              {audit.isScheduleEmpty
                ? 'Grade vazia — lance ou simule folgas para auditar coberturas.'
                : '100% das folgas lançadas possuem substituto definido!'}
            </p>
          ) : (
            <div className="space-y-1.5 max-h-48 overflow-y-auto pr-1">
              {audit.uncoveredOffDays.map((u, idx) => (
                <button
                  key={`${u.slotId}-${u.dateISO}-${idx}`}
                  type="button"
                  onClick={() => setInspectedCell({ slotId: u.slotId, dateISO: u.dateISO })}
                  className="w-full p-2 rounded-xl bg-amber-500/10 hover:bg-amber-500/20 border border-amber-500/25 text-left text-[11px] flex items-center justify-between gap-2 transition-colors"
                >
                  <span className="font-semibold text-slate-800 dark:text-slate-200 truncate">
                    {u.dateISO} • {u.collaboratorName || u.roleTitle} ({u.sectorName})
                  </span>
                  <span className="text-amber-700 dark:text-amber-300 font-bold shrink-0">
                    Definir →
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Audit Card 3: OJ 410 TST (>6 Consecutive Workdays) */}
        <div className="p-5 rounded-3xl bg-white dark:bg-[#111b21] border border-slate-200 dark:border-white/10 shadow-sm space-y-3">
          <h4 className="text-xs font-black uppercase tracking-wider text-slate-700 dark:text-slate-200 flex items-center gap-1.5">
            <ShieldAlert
              size={15}
              className={
                audit.oj410ConsecutiveWorkWarnings.length > 0
                  ? 'text-rose-500'
                  : 'text-emerald-500'
              }
            />
            Limite 6 Dias Seguidos — OJ 410 ({audit.oj410ConsecutiveWorkWarnings.length})
          </h4>
          {audit.oj410ConsecutiveWorkWarnings.length === 0 ? (
            <p className="text-xs text-emerald-600 dark:text-emerald-400 font-medium">
              100% em conformidade com a OJ 410 TST (nenhum colaborador excede 6 dias seguidos sem descanso).
            </p>
          ) : (
            <div className="space-y-2 max-h-48 overflow-y-auto pr-1">
              {audit.oj410ConsecutiveWorkWarnings.map((w, idx) => (
                <div
                  key={`${w.slotId}-${w.startDateISO}-${idx}`}
                  className="p-2.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-[11px] text-rose-700 dark:text-rose-300"
                >
                  <strong className="block">
                    #{w.slotCode} {w.collaboratorName || w.roleTitle} ({w.consecutiveWorkDays}d seguidos)
                  </strong>
                  <span>
                    {w.startDateISO} a {w.endDateISO} (+{w.excessDaysCount}d acima do limite legal)
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Audit Card 4: Open Vacancy Bottlenecks */}
        <div className="p-5 rounded-3xl bg-white dark:bg-[#111b21] border border-slate-200 dark:border-white/10 shadow-sm space-y-3">
          <h4 className="text-xs font-black uppercase tracking-wider text-slate-700 dark:text-slate-200 flex items-center gap-1.5">
            <Clock size={15} className="text-indigo-500" />
            Gargalos de Vagas em Aberto ({audit.openVacancyBottlenecks.length})
          </h4>
          {audit.openVacancyBottlenecks.length === 0 ? (
            <p className="text-xs text-emerald-600 dark:text-emerald-400 font-medium">
              Nenhum setor bloqueado por vagas em aberto.
            </p>
          ) : (
            <div className="space-y-2 max-h-48 overflow-y-auto pr-1">
              {audit.openVacancyBottlenecks.map((b) => (
                <div
                  key={b.sectorId}
                  className="p-2.5 rounded-xl bg-slate-50 dark:bg-[#182229] border border-slate-200 dark:border-white/10 text-[11px] text-slate-700 dark:text-slate-300"
                >
                  <strong className="text-rose-600 dark:text-rose-400 block">
                    {b.sectorName}: {b.openVacanciesCount} vaga(s) aberta(s)
                  </strong>
                  <span>{b.impactSummary}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Actual Monthly Normal + Overtime Hours & Cost Table per Collaborator */}
      {!audit.isScheduleEmpty && (
        <div className="p-5 rounded-3xl bg-white dark:bg-[#111b21] border border-slate-200 dark:border-white/10 shadow-sm space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="text-sm font-black text-slate-900 dark:text-white">
              Apuração Real da Escala no Mês ({yearMonth}): Horas Normais, Horas Extras & Folha
            </h4>
            <div className="text-xs font-bold text-slate-600 dark:text-slate-300 flex flex-wrap items-center gap-2">
              <span>
                Total HE:{' '}
                <strong className="text-amber-600 dark:text-amber-400">
                  {audit.summary.totalActualOvertimeHours}h ({formatBRL(audit.summary.totalActualOvertimeCost)})
                </strong>
              </span>
              {audit.summary.totalActualNightShiftCost > 0 && (
                <span>
                  • Adic. Noturno:{' '}
                  <strong className="text-indigo-600 dark:text-indigo-400">
                    {formatBRL(audit.summary.totalActualNightShiftCost)}
                  </strong>
                </span>
              )}
              <span>
                • Folha Total Estimada:{' '}
                <strong className="text-emerald-600 dark:text-emerald-400">
                  {formatBRL(audit.summary.totalEstimatedPayrollWithOvertimeAndNight)}
                </strong>
              </span>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-white/10 text-[10px] uppercase text-slate-400">
                  <th className="py-2 px-3">Colaborador</th>
                  <th className="py-2 px-3">Setor / Função</th>
                  <th className="py-2 px-3">Dias Trab.</th>
                  <th className="py-2 px-3">Cobrindo</th>
                  <th className="py-2 px-3">Folgas</th>
                  <th className="py-2 px-3">H. Normais</th>
                  <th className="py-2 px-3">H. Extras</th>
                  <th className="py-2 px-3">Custo HE</th>
                  <th className="py-2 px-3">Adic. Noturno</th>
                  <th className="py-2 px-3 text-right">Total Estimado</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-white/5">
                {audit.collaboratorMonthlyHours
                  .filter((c) => c.workedDaysCount > 0 || c.offDaysCount > 0)
                  .map((c) => (
                    <tr key={c.slotId}>
                      <td className="py-2 px-3 font-bold text-slate-900 dark:text-white">
                        #{c.slotCode} {c.collaboratorName || `(Vaga ${c.roleTitle})`}
                        {c.hasOj410Violation && (
                          <span className="ml-1.5 px-1.5 py-0.5 rounded bg-rose-500/15 text-rose-600 dark:text-rose-300 text-[9px] font-black">
                            OJ 410 ({c.maxConsecutiveWorkDays}d)
                          </span>
                        )}
                      </td>
                      <td className="py-2 px-3 text-slate-500 dark:text-[#8696a0]">
                        {c.sectorName} • {c.roleTitle}
                      </td>
                      <td className="py-2 px-3 font-semibold">{c.workedDaysCount}d</td>
                      <td className="py-2 px-3 text-violet-600 dark:text-violet-400 font-semibold">
                        {c.coverDaysCount}d
                      </td>
                      <td className="py-2 px-3 text-amber-600 dark:text-amber-400 font-semibold">
                        {c.offDaysCount}d
                      </td>
                      <td className="py-2 px-3 font-mono">{c.actualNormalHours}h</td>
                      <td className="py-2 px-3 font-mono font-bold text-amber-600 dark:text-amber-400">
                        +{c.actualOvertimeHours}h
                      </td>
                      <td className="py-2 px-3 font-semibold text-amber-600 dark:text-amber-400">
                        {formatBRL(c.actualOvertimeValue)}
                      </td>
                      <td className="py-2 px-3 font-semibold text-indigo-600 dark:text-indigo-400">
                        {(c.actualNightShiftValue || 0) > 0 ? (
                          <span className="inline-flex items-center gap-1">
                            <Moon size={11} />
                            {formatBRL(c.actualNightShiftValue || 0)}
                          </span>
                        ) : (
                          '—'
                        )}
                      </td>
                      <td className="py-2 px-3 text-right font-black text-emerald-600 dark:text-emerald-400">
                        {formatBRL(
                          c.actualEstimatedTotalCompensationWithNight ??
                            c.actualEstimatedTotalCompensation
                        )}
                      </td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Interactive Cell Day & Relief Inspector Modal */}
      {inspectedCell && inspectedSlot && inspectedDayCell && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 backdrop-blur-sm p-4 overflow-y-auto">
          <div className="w-full max-w-lg bg-white dark:bg-[#111b21] border border-slate-200 dark:border-white/10 rounded-3xl shadow-2xl overflow-hidden my-auto">
            <div className="px-5 py-4 border-b border-slate-200 dark:border-white/10 flex items-center justify-between bg-slate-50 dark:bg-[#182229]">
              <div>
                <h4 className="text-sm font-black text-slate-900 dark:text-white">
                  #{inspectedSlot.slotCode} {inspectedSlot.collaboratorName || inspectedSlot.roleTitle} — {inspectedCell.dateISO}
                </h4>
                <p className="text-xs text-slate-500 dark:text-[#8696a0]">
                  Setor {inspectedSlot.sectorName} • Turno padrão {inspectedSlot.contractualStartTime}–{inspectedSlot.contractualEndTime}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setInspectedCell(null)}
                className="p-1.5 rounded-xl text-slate-400 hover:text-slate-700 dark:hover:text-white"
              >
                <X size={18} />
              </button>
            </div>

            <div className="p-5 space-y-4">
              {/* State Grid */}
              <div className="space-y-1.5">
                <label className="block text-[11px] font-bold uppercase text-slate-400">
                  Situação do Dia
                </label>
                <div className="grid grid-cols-2 gap-2">
                  {CELL_STATE_OPTIONS.map((opt) => (
                    <button
                      key={opt.state}
                      type="button"
                      onClick={() => handleInspectorStateChange(opt.state)}
                      className={`py-2 px-3 rounded-xl border text-left text-xs font-bold transition-all flex items-center justify-between ${
                        inspectedDayCell.state === opt.state
                          ? 'border-indigo-500 bg-indigo-500/15 text-indigo-700 dark:text-indigo-200 ring-1 ring-indigo-500'
                          : 'border-slate-200 dark:border-white/10 bg-slate-50/70 dark:bg-[#182229]/60 text-slate-700 dark:text-slate-300'
                      }`}
                    >
                      <span>{opt.label}</span>
                      {inspectedDayCell.state === opt.state && <Check size={13} />}
                    </button>
                  ))}
                </div>
              </div>

              {/* Custom Shift Override */}
              {!isUnavailableForCoverState(inspectedDayCell.state) &&
                inspectedDayCell.state !== 'unset' && (
                  <div className="grid grid-cols-3 gap-2 p-3 rounded-2xl bg-slate-50 dark:bg-[#182229]/60 border border-slate-200 dark:border-white/10">
                    <div>
                      <label className="block text-[10px] font-bold text-slate-400 mb-1">
                        Entrada no Dia
                      </label>
                      <input
                        type="time"
                        value={inspectedDayCell.customStartTime || inspectedSlot.contractualStartTime}
                        onChange={(e) =>
                          onScheduleChange(
                            setDayCell(schedule, inspectedSlot.id, inspectedCell.dateISO, {
                              customStartTime: e.target.value
                            })
                          )
                        }
                        className="w-full px-2 py-1.5 rounded-lg border border-slate-200 dark:border-white/10 bg-white dark:bg-[#111b21] text-xs font-mono text-slate-900 dark:text-white"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] font-bold text-slate-400 mb-1">
                        Saída no Dia
                      </label>
                      <input
                        type="time"
                        value={inspectedDayCell.customEndTime || inspectedSlot.contractualEndTime}
                        onChange={(e) =>
                          onScheduleChange(
                            setDayCell(schedule, inspectedSlot.id, inspectedCell.dateISO, {
                              customEndTime: e.target.value
                            })
                          )
                        }
                        className="w-full px-2 py-1.5 rounded-lg border border-slate-200 dark:border-white/10 bg-white dark:bg-[#111b21] text-xs font-mono text-slate-900 dark:text-white"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] font-bold text-slate-400 mb-1">
                        Intervalo (min)
                      </label>
                      <input
                        type="number"
                        min={0}
                        value={
                          inspectedDayCell.customBreakMinutes ?? inspectedSlot.breakMinutes ?? 60
                        }
                        onChange={(e) =>
                          onScheduleChange(
                            setDayCell(schedule, inspectedSlot.id, inspectedCell.dateISO, {
                              customBreakMinutes: Number(e.target.value)
                            })
                          )
                        }
                        className="w-full px-2 py-1.5 rounded-lg border border-slate-200 dark:border-white/10 bg-white dark:bg-[#111b21] text-xs font-mono text-slate-900 dark:text-white"
                      />
                    </div>
                  </div>
                )}

              {/* Relief Coverage Picker ("Quem cobre esta folga?") */}
              {isUnavailableForCoverState(inspectedDayCell.state) && (
                <div className="p-3.5 rounded-2xl border border-amber-500/30 bg-amber-500/5 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-black text-amber-700 dark:text-amber-300">
                      Quem compensa / cobre esta folga?
                    </span>
                    <label className="flex items-center gap-1.5 text-[11px] text-slate-500 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={allowCrossSectorInInspector}
                        onChange={(e) => setAllowCrossSectorInInspector(e.target.checked)}
                        className="rounded accent-indigo-600"
                      />
                      Permitir outro setor
                    </label>
                  </div>

                  {inspectedDayCell.coveredBySlotId && (
                    <div className="flex items-center justify-between p-2 rounded-xl bg-emerald-500/15 border border-emerald-500/30 text-xs">
                      <span className="font-bold text-emerald-800 dark:text-emerald-200">
                        Coberto por:{' '}
                        {slotMap.get(inspectedDayCell.coveredBySlotId)?.collaboratorName ||
                          slotMap.get(inspectedDayCell.coveredBySlotId)?.roleTitle}
                      </span>
                      <button
                        type="button"
                        onClick={() => handleAssignReliefInInspector(null)}
                        className="text-[11px] font-bold text-rose-600 hover:underline"
                      >
                        Remover
                      </button>
                    </div>
                  )}

                  <div className="max-h-44 overflow-y-auto space-y-1.5 pr-1">
                    {reliefSuggestions.length === 0 ? (
                      <p className="text-xs text-slate-500 dark:text-[#8696a0] italic">
                        Nenhum colaborador disponível neste setor na data {inspectedCell.dateISO}. Marque &ldquo;Permitir outro setor&rdquo; ou contrate a vaga em aberto do setor.
                      </p>
                    ) : (
                      reliefSuggestions.map((cand) => {
                        const isCurrent = inspectedDayCell.coveredBySlotId === cand.slotId;
                        return (
                          <button
                            key={cand.slotId}
                            type="button"
                            onClick={() => handleAssignReliefInInspector(cand.slotId)}
                            className={`w-full p-2.5 rounded-xl border text-left transition-all flex items-center justify-between gap-2 ${
                              isCurrent
                                ? 'border-emerald-500 bg-emerald-500/15'
                                : 'border-slate-200 dark:border-white/10 bg-white dark:bg-[#111b21] hover:border-indigo-400'
                            }`}
                          >
                            <div className="min-w-0">
                              <span className="text-xs font-bold text-slate-900 dark:text-white block truncate">
                                #{cand.slotCode} {cand.collaboratorName || `(Vaga ${cand.roleTitle})`} — {cand.roleTitle}
                              </span>
                              <span className="text-[10px] text-slate-500 dark:text-[#8696a0] block truncate">
                                {cand.reasons.join(' • ')}
                              </span>
                            </div>
                            <span className="px-2 py-1 rounded-lg bg-indigo-600 text-white text-[10px] font-bold shrink-0">
                              {isCurrent ? 'Selecionado' : 'Escolher'}
                            </span>
                          </button>
                        );
                      })
                    )}
                  </div>
                </div>
              )}

              {/* Notes */}
              <div>
                <label className="block text-[11px] font-bold text-slate-400 uppercase mb-1">
                  Observação do Dia
                </label>
                <input
                  type="text"
                  value={inspectedDayCell.notes}
                  onChange={(e) =>
                    onScheduleChange(
                      setDayCell(schedule, inspectedSlot.id, inspectedCell.dateISO, {
                        notes: e.target.value
                      })
                    )
                  }
                  placeholder="Ex: Troca autorizada pela gerência..."
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#182229] text-xs text-slate-900 dark:text-white"
                />
              </div>

              <div className="flex justify-end pt-2">
                <button
                  type="button"
                  onClick={() => setInspectedCell(null)}
                  className="px-5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold"
                >
                  Concluir Dia
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default HrMonthlyScheduleTab;
