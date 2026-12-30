import React, { useState, useEffect, useMemo } from 'react';
import {
  Building2,
  Calendar,
  Scale,
  Moon,
  Clock,
  CheckCircle2,
  AlertTriangle,
  Sparkles,
  ArrowRight,
  Briefcase,
  Receipt,
  ShieldCheck,
  Check,
  X,
  RefreshCw,
  Users,
  Landmark
} from 'lucide-react';
import type {
  LegislationRegimeKey,
  WeekdayKey,
  WorkScaleRegime,
  WorkforceSlot
} from '../../../types/hrWorkforce';
import {
  LEGISLATION_REGIME_PRESETS,
  formatDurationMinutes
} from '../../../utils/hrWorkforceEngine.mjs';
import type {
  HrCollaboratorProfile,
  HrTaxRegime,
  HrTenantSettingsRecord,
  UpsertTenantHrSettingsPatch
} from '../../../services/hrWorkforceService';
import type { HrSectorRecord } from './HrSlotEditorModal';

export interface HrEstablishmentOnboardingModalProps {
  isOpen: boolean;
  mode?: 'modal' | 'inline';
  tenantName?: string;
  settings: HrTenantSettingsRecord;
  sectors: HrSectorRecord[];
  slots: WorkforceSlot[];
  collaborators: HrCollaboratorProfile[];
  saving?: boolean;
  onSaveAndConfirm: (patch: UpsertTenantHrSettingsPatch) => Promise<void> | void;
  onReviewLater?: () => void;
  onOpenSectorHours?: () => void;
  onNavigateToRoute?: (route: string) => void;
}

const WEEKDAY_ITEMS: Array<{ key: WeekdayKey; short: string; full: string }> = [
  { key: 'seg', short: 'Seg', full: 'Segunda-feira' },
  { key: 'ter', short: 'Ter', full: 'Terça-feira' },
  { key: 'qua', short: 'Qua', full: 'Quarta-feira' },
  { key: 'qui', short: 'Qui', full: 'Quinta-feira' },
  { key: 'sex', short: 'Sex', full: 'Sexta-feira' },
  { key: 'sab', short: 'Sáb', full: 'Sábado' },
  { key: 'dom', short: 'Dom', full: 'Domingo' }
];

const MONTH_NAMES = [
  'Janeiro',
  'Fevereiro',
  'Março',
  'Abril',
  'Maio',
  'Junho',
  'Julho',
  'Agosto',
  'Setembro',
  'Outubro',
  'Novembro',
  'Dezembro'
];

export interface EstablishmentReadinessDiagnostics {
  scorePercent: number;
  hiredSlotsCount: number;
  openVacanciesCount: number;
  urgentVacanciesCount: number;
  missingSlotSalaryCount: number;
  missingCollabSalaryCount: number;
  missingHireDateCount: number;
  missingCpfCount: number;
  hasClosedDayConfigured: boolean;
  hasAccountingOffice: boolean;
  hasUnionCct: boolean;
  pendingCount: number;
}

export function computeEstablishmentReadinessDiagnostics(params: {
  settings: HrTenantSettingsRecord;
  sectors: HrSectorRecord[];
  slots: WorkforceSlot[];
  collaborators: HrCollaboratorProfile[];
}): EstablishmentReadinessDiagnostics {
  const activeSlots = params.slots.filter((s) => s.status !== 'inactive');
  const hiredSlots = activeSlots.filter((s) => s.status === 'hired');
  const openVacancies = activeSlots.filter((s) => s.status === 'open_vacancy');
  const urgentVacancies = openVacancies.filter((s) => s.urgency === 'urgent');

  const missingSlotSalaryCount = hiredSlots.filter(
    (s) => !s.baseSalary || Number(s.baseSalary) <= 0
  ).length;

  const activeCollabs = params.collaborators.filter((c) => c.isActive);
  const missingCollabSalaryCount = activeCollabs.filter(
    (c) => !c.baseSalary || Number(c.baseSalary) <= 0
  ).length;
  const missingHireDateCount = activeCollabs.filter((c) => !c.hireDate).length;
  const missingCpfCount = activeCollabs.filter((c) => !c.cpf).length;

  const hasClosedDayConfigured =
    params.settings.closedWeekdays.length > 0 ||
    params.settings.operatingDays.length === 7 ||
    params.settings.onboardingCompleted;
  const hasAccountingOffice = Boolean(
    params.settings.accountingOfficeName || params.settings.accountingOfficeEmail
  );
  const hasUnionCct = Boolean(params.settings.cctUnionName);

  let earnedPoints = 0;
  const totalPoints = 6;
  if (params.settings.onboardingCompleted) earnedPoints += 1.5;
  else earnedPoints += 0.5;
  if (params.sectors.length > 0) earnedPoints += 1;
  if (activeSlots.length > 0) earnedPoints += 1;
  if (missingSlotSalaryCount === 0 && hiredSlots.length > 0) earnedPoints += 1;
  if (missingHireDateCount === 0 && activeCollabs.length > 0) earnedPoints += 0.75;
  if (openVacancies.length === 0 && activeSlots.length > 0) earnedPoints += 0.75;

  const scorePercent = Math.min(100, Math.max(15, Math.round((earnedPoints / totalPoints) * 100)));
  const pendingCount =
    (params.settings.onboardingCompleted ? 0 : 1) +
    (missingSlotSalaryCount > 0 ? 1 : 0) +
    (missingHireDateCount > 0 || missingCpfCount > 0 ? 1 : 0) +
    (urgentVacancies.length > 0 ? 1 : 0);

  return {
    scorePercent,
    hiredSlotsCount: hiredSlots.length,
    openVacanciesCount: openVacancies.length,
    urgentVacanciesCount: urgentVacancies.length,
    missingSlotSalaryCount,
    missingCollabSalaryCount,
    missingHireDateCount,
    missingCpfCount,
    hasClosedDayConfigured,
    hasAccountingOffice,
    hasUnionCct,
    pendingCount
  };
}

export const HrEstablishmentOnboardingModal: React.FC<HrEstablishmentOnboardingModalProps> = ({
  isOpen,
  mode = 'modal',
  tenantName = 'Estabelecimento',
  settings,
  sectors,
  slots,
  collaborators,
  saving = false,
  onSaveAndConfirm,
  onReviewLater,
  onOpenSectorHours,
  onNavigateToRoute
}) => {
  const [activeStep, setActiveStep] = useState<1 | 2 | 3>(1);

  // Step 1 State: Funcionamento & Dias Fechados / DSR Fixo
  const [closedWeekdays, setClosedWeekdays] = useState<WeekdayKey[]>(settings.closedWeekdays || []);
  const [fixedDsrWeekday, setFixedDsrWeekday] = useState<WeekdayKey | ''>(
    settings.fixedDsrWeekday || ''
  );
  const [syncSectorOperatingDays, setSyncSectorOperatingDays] = useState<boolean>(true);

  // Step 2 State: Legislação 5x2 (EC 141/2026 42h), Adicionais CLT/CCT, Tributação & Contabilidade
  const [defaultScaleRegime, setDefaultScaleRegime] = useState<WorkScaleRegime>(
    settings.defaultScaleRegime || '5x2'
  );
  const [legislationRegime, setLegislationRegime] = useState<LegislationRegimeKey>(
    settings.legislationRegime || 'ec141_2026_42h'
  );
  const [legalWeeklyHours, setLegalWeeklyHours] = useState<number>(
    settings.legalWeeklyHours || 42
  );
  const [legalDailyMinutes, setLegalDailyMinutes] = useState<number>(
    settings.legalDailyMinutes || 504
  );
  const [monthlyDivisor, setMonthlyDivisor] = useState<number>(settings.monthlyDivisor || 210);
  const [syncExistingSlotsAndCargos, setSyncExistingSlotsAndCargos] = useState<boolean>(true);

  const [defaultBreakMinutes, setDefaultBreakMinutes] = useState<number>(
    settings.defaultBreakMinutes ?? 60
  );
  const [allowCct30MinBreak, setAllowCct30MinBreak] = useState<boolean>(
    Boolean(settings.allowCct30MinBreak)
  );
  const [heWeekdayPercent, setHeWeekdayPercent] = useState<number>(
    Math.round(((settings.overtimeRateWeekday || 1.5) - 1) * 100)
  );
  const [heHolidayPercent, setHeHolidayPercent] = useState<number>(
    Math.round(((settings.overtimeRateHoliday || 2.0) - 1) * 100)
  );
  const [includeDsrReflex, setIncludeDsrReflex] = useState<boolean>(
    (settings.estimatedDsrPercent || 0) > 0
  );

  const [nightShiftPercent, setNightShiftPercent] = useState<number>(
    Math.round((settings.nightShiftRate ?? 0.2) * 100)
  );
  const [nightShiftStart, setNightShiftStart] = useState<string>(
    settings.nightShiftStart || '22:00'
  );
  const [nightShiftEnd, setNightShiftEnd] = useState<string>(settings.nightShiftEnd || '05:00');
  const [applyReducedNightHour, setApplyReducedNightHour] = useState<boolean>(
    settings.applyReducedNightHour !== false
  );

  const [taxRegime, setTaxRegime] = useState<HrTaxRegime>(
    settings.taxRegime || 'simples_nacional'
  );
  const [fgtsPercent, setFgtsPercent] = useState<number>(
    Number(((settings.fgtsRate ?? 0.08) * 100).toFixed(2))
  );
  const [patronalInssPercent, setPatronalInssPercent] = useState<number>(
    Number(((settings.patronalInssRate ?? 0) * 100).toFixed(2))
  );
  const [cctUnionName, setCctUnionName] = useState<string>(settings.cctUnionName || '');
  const [cctBaseMonth, setCctBaseMonth] = useState<string>(
    settings.cctBaseMonth ? String(settings.cctBaseMonth) : ''
  );
  const [accountingOfficeName, setAccountingOfficeName] = useState<string>(
    settings.accountingOfficeName || ''
  );
  const [accountingOfficeEmail, setAccountingOfficeEmail] = useState<string>(
    settings.accountingOfficeEmail || ''
  );
  const [accountingOfficePhone, setAccountingOfficePhone] = useState<string>(
    settings.accountingOfficePhone || ''
  );

  useEffect(() => {
    if (!isOpen && mode === 'modal') return;
    setClosedWeekdays(settings.closedWeekdays || []);
    setFixedDsrWeekday(
      settings.fixedDsrWeekday ||
        (settings.closedWeekdays?.includes('dom')
          ? 'dom'
          : settings.closedWeekdays?.[0] || '')
    );
    setDefaultScaleRegime(settings.defaultScaleRegime || '5x2');
    setLegislationRegime(settings.legislationRegime || 'ec141_2026_42h');
    setLegalWeeklyHours(settings.legalWeeklyHours || 42);
    setLegalDailyMinutes(settings.legalDailyMinutes || 504);
    setMonthlyDivisor(settings.monthlyDivisor || 210);
    setDefaultBreakMinutes(settings.defaultBreakMinutes ?? 60);
    setAllowCct30MinBreak(Boolean(settings.allowCct30MinBreak));
    setHeWeekdayPercent(Math.round(((settings.overtimeRateWeekday || 1.5) - 1) * 100));
    setHeHolidayPercent(Math.round(((settings.overtimeRateHoliday || 2.0) - 1) * 100));
    setIncludeDsrReflex((settings.estimatedDsrPercent || 0) > 0);
    setNightShiftPercent(Math.round((settings.nightShiftRate ?? 0.2) * 100));
    setNightShiftStart(settings.nightShiftStart || '22:00');
    setNightShiftEnd(settings.nightShiftEnd || '05:00');
    setApplyReducedNightHour(settings.applyReducedNightHour !== false);
    setTaxRegime(settings.taxRegime || 'simples_nacional');
    setFgtsPercent(Number(((settings.fgtsRate ?? 0.08) * 100).toFixed(2)));
    setPatronalInssPercent(Number(((settings.patronalInssRate ?? 0) * 100).toFixed(2)));
    setCctUnionName(settings.cctUnionName || '');
    setCctBaseMonth(settings.cctBaseMonth ? String(settings.cctBaseMonth) : '');
    setAccountingOfficeName(settings.accountingOfficeName || '');
    setAccountingOfficeEmail(settings.accountingOfficeEmail || '');
    setAccountingOfficePhone(settings.accountingOfficePhone || '');
  }, [isOpen, mode, settings]);

  const diagnostics = useMemo(
    () =>
      computeEstablishmentReadinessDiagnostics({
        settings,
        sectors,
        slots,
        collaborators
      }),
    [settings, sectors, slots, collaborators]
  );

  const openOperatingDays = useMemo(
    () => WEEKDAY_ITEMS.map((w) => w.key).filter((k) => !closedWeekdays.includes(k)),
    [closedWeekdays]
  );

  if (!isOpen && mode === 'modal') return null;

  const handleToggleDayOpen = (dayKey: WeekdayKey) => {
    const isCurrentlyClosed = closedWeekdays.includes(dayKey);
    if (isCurrentlyClosed) {
      const nextClosed = closedWeekdays.filter((k) => k !== dayKey);
      setClosedWeekdays(nextClosed);
      if (fixedDsrWeekday === dayKey) {
        setFixedDsrWeekday(nextClosed[0] || '');
      }
    } else {
      // Prevent closing all 7 days
      if (closedWeekdays.length >= 6) return;
      const nextClosed = [...closedWeekdays, dayKey];
      setClosedWeekdays(nextClosed);
      if (!fixedDsrWeekday) {
        setFixedDsrWeekday(nextClosed.includes('dom') ? 'dom' : dayKey);
      }
    }
  };

  const handleSelectLegislationPreset = (presetKey: LegislationRegimeKey) => {
    setLegislationRegime(presetKey);
    if (presetKey !== 'cct_custom') {
      const p = LEGISLATION_REGIME_PRESETS[presetKey];
      setLegalWeeklyHours(p.weeklyLegalHours);
      setLegalDailyMinutes(
        defaultScaleRegime === '6x1'
          ? Math.round((p.weeklyLegalHours * 60) / 6)
          : p.legalDailyMinutes
      );
      setMonthlyDivisor(p.monthlyDivisor);
    }
  };

  const handleConfirmSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const resolvedOperatingDays =
      openOperatingDays.length > 0
        ? openOperatingDays
        : (['seg', 'ter', 'qua', 'qui', 'sex', 'sab'] as WeekdayKey[]);

    await onSaveAndConfirm({
      onboardingCompleted: true,
      defaultScaleRegime,
      legislationRegime,
      legislationRegimeYear: legislationRegime === 'ec141_2027_40h' ? 2027 : 2026,
      legalWeeklyHours: Math.max(10, Number(legalWeeklyHours) || 42),
      legalDailyMinutes: Math.max(60, Math.round(Number(legalDailyMinutes) || 504)),
      monthlyDivisor: Math.max(50, Number(monthlyDivisor) || 210),
      defaultBreakMinutes: Math.max(0, Math.round(Number(defaultBreakMinutes) || 0)),
      allowCct30MinBreak,
      overtimeRateWeekday: Number((1 + Math.max(0, heWeekdayPercent) / 100).toFixed(4)),
      overtimeRateHoliday: Number((1 + Math.max(0, heHolidayPercent) / 100).toFixed(4)),
      estimatedDsrPercent: includeDsrReflex ? 0.1667 : 0,
      closedWeekdays,
      operatingDays: resolvedOperatingDays,
      fixedDsrWeekday: fixedDsrWeekday ? (fixedDsrWeekday as WeekdayKey) : null,
      nightShiftRate: Number((Math.max(0, nightShiftPercent) / 100).toFixed(4)),
      nightShiftStart,
      nightShiftEnd,
      applyReducedNightHour,
      taxRegime,
      fgtsRate: Number((Math.max(0, fgtsPercent) / 100).toFixed(4)),
      patronalInssRate: Number((Math.max(0, patronalInssPercent) / 100).toFixed(4)),
      cctUnionName: cctUnionName.trim() || null,
      cctBaseMonth: cctBaseMonth ? Number(cctBaseMonth) : null,
      accountingOfficeName: accountingOfficeName.trim() || null,
      accountingOfficeEmail: accountingOfficeEmail.trim() || null,
      accountingOfficePhone: accountingOfficePhone.trim() || null,
      syncExistingSlotsAndCargos,
      syncSectorOperatingDays
    });
  };

  const closedDayNamesPt = closedWeekdays
    .map((k) => WEEKDAY_ITEMS.find((w) => w.key === k)?.full || k)
    .join(', ');

  const fixedDsrNamePt = fixedDsrWeekday
    ? WEEKDAY_ITEMS.find((w) => w.key === fixedDsrWeekday)?.full || fixedDsrWeekday
    : null;

  const wizardCard = (
    <div
      className={
        mode === 'modal'
          ? 'relative w-full max-w-5xl bg-white dark:bg-[#111b21] border border-slate-200 dark:border-white/10 rounded-3xl shadow-2xl overflow-hidden my-auto max-h-[93vh] flex flex-col'
          : 'w-full bg-white dark:bg-[#111b21] border border-slate-200 dark:border-white/10 rounded-3xl shadow-sm overflow-hidden flex flex-col'
      }
    >
      {/* Header */}
      <div className="px-6 py-5 border-b border-slate-200 dark:border-white/10 bg-gradient-to-r from-indigo-600/15 via-emerald-500/10 to-amber-500/10 shrink-0">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-3.5">
            <div className="w-11 h-11 rounded-2xl bg-gradient-to-br from-indigo-600 to-emerald-500 text-white flex items-center justify-center shadow-lg shadow-indigo-600/25 shrink-0">
              <Sparkles size={22} />
            </div>
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="text-base sm:text-lg font-black text-slate-900 dark:text-white">
                  Parametrização & Contexto Operacional do Estabelecimento
                </h2>
                <span className="px-2.5 py-0.5 rounded-full bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 border border-indigo-500/30 text-[11px] font-bold">
                  {tenantName}
                </span>
                {settings.onboardingCompleted ? (
                  <span className="px-2.5 py-0.5 rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30 text-[11px] font-bold flex items-center gap-1">
                    <CheckCircle2 size={12} /> Parametrizado
                  </span>
                ) : (
                  <span className="px-2.5 py-0.5 rounded-full bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/30 text-[11px] font-bold">
                    Revisão Inicial Recomendada
                  </span>
                )}
              </div>
              <p className="text-xs text-slate-600 dark:text-[#8696a0] mt-0.5">
                Já pré-preenchemos os dados conhecidos da casa (dias fechados, setores e Nova Lei 5x2 Dez/2026 — 42h • 8h 24m/dia • Divisor 210). Revise, complete e confirme para calibrar escalas, folha e provisões CLT.
              </p>
            </div>
          </div>

          {mode === 'modal' && onReviewLater && (
            <button
              type="button"
              onClick={onReviewLater}
              className="p-2 rounded-xl text-slate-400 hover:text-slate-700 dark:hover:text-white hover:bg-white/40 dark:hover:bg-white/5"
              title="Revisar depois"
            >
              <X size={19} />
            </button>
          )}
        </div>

        {/* 3 Step Switcher Pills */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 mt-4">
          {[
            {
              step: 1 as const,
              title: '1. Funcionamento & Dias Fechados',
              subtitle:
                closedWeekdays.length > 0
                  ? `Fechado: ${closedWeekdays.map((d) => d.toUpperCase()).join(', ')} (DSR Fixo)`
                  : 'Operação 7 dias/sem',
              icon: Calendar
            },
            {
              step: 2 as const,
              title: '2. Lei 5x2 (42h) & Adicionais CLT/CCT',
              subtitle: `${legalWeeklyHours}h/sem • ${formatDurationMinutes(legalDailyMinutes)}/dia • Div. ${monthlyDivisor}`,
              icon: Scale
            },
            {
              step: 3 as const,
              title: '3. Diagnóstico & Pendências da Equipe',
              subtitle: `${diagnostics.hiredSlotsCount} contratados • ${diagnostics.openVacanciesCount} vagas`,
              icon: ShieldCheck
            }
          ].map((item) => {
            const Icon = item.icon;
            const active = activeStep === item.step;
            return (
              <button
                key={item.step}
                type="button"
                onClick={() => setActiveStep(item.step)}
                className={`p-3 rounded-2xl border text-left transition-all flex items-center gap-2.5 ${
                  active
                    ? 'bg-indigo-600 text-white border-indigo-600 shadow-md shadow-indigo-600/20'
                    : 'bg-white/80 dark:bg-[#182229]/90 border-slate-200 dark:border-white/10 text-slate-700 dark:text-slate-200 hover:border-indigo-400'
                }`}
              >
                <div
                  className={`w-8 h-8 rounded-xl flex items-center justify-center shrink-0 ${
                    active
                      ? 'bg-white/20 text-white'
                      : 'bg-indigo-500/10 text-indigo-600 dark:text-indigo-400'
                  }`}
                >
                  <Icon size={16} />
                </div>
                <div className="min-w-0">
                  <span className="block text-xs font-black truncate">{item.title}</span>
                  <span
                    className={`block text-[10px] truncate ${
                      active ? 'text-indigo-100' : 'text-slate-500 dark:text-[#8696a0]'
                    }`}
                  >
                    {item.subtitle}
                  </span>
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Form Content */}
      <form onSubmit={handleConfirmSubmit} className="flex-1 min-h-0 flex flex-col">
        <div className="flex-1 min-h-0 overflow-y-auto p-5 sm:p-6 space-y-5">
        {/* STEP 1: FUNCIONAMENTO, DIAS FECHADOS & SETORES */}
        {activeStep === 1 && (
          <div className="space-y-5">
            <div className="p-5 rounded-3xl border border-slate-200 dark:border-white/10 bg-slate-50/70 dark:bg-[#182229]/60 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-black text-slate-900 dark:text-white flex items-center gap-2">
                    <Calendar size={17} className="text-indigo-500" />
                    Dias de Funcionamento × Dias em que a Empresa Fecha
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-[#8696a0] mt-0.5">
                    Clique nos dias da semana para indicar quando o estabelecimento opera e quando permanece fechado para toda a equipe.
                  </p>
                </div>
                <span className="px-3 py-1 rounded-full bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 border border-indigo-500/30 text-xs font-bold">
                  {openOperatingDays.length} dia(s) abertos / semana
                </span>
              </div>

              {/* 7 Weekday Toggle Cards */}
              <div className="grid grid-cols-2 sm:grid-cols-7 gap-2.5">
                {WEEKDAY_ITEMS.map((day) => {
                  const isClosed = closedWeekdays.includes(day.key);
                  const isFixedDsr = fixedDsrWeekday === day.key;
                  return (
                    <button
                      key={day.key}
                      type="button"
                      onClick={() => handleToggleDayOpen(day.key)}
                      className={`p-3 rounded-2xl border text-center transition-all flex flex-col items-center justify-between gap-1.5 ${
                        isClosed
                          ? 'bg-sky-500/15 border-sky-500/45 text-sky-800 dark:text-sky-200 shadow-sm'
                          : 'bg-emerald-500/10 border-emerald-500/35 text-emerald-800 dark:text-emerald-200'
                      }`}
                    >
                      <span className="text-xs font-black uppercase tracking-wider">
                        {day.short}
                      </span>
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-black ${
                          isClosed
                            ? 'bg-sky-600 text-white'
                            : 'bg-emerald-600 text-white'
                        }`}
                      >
                        {isClosed ? 'FECHADO' : 'ABERTO'}
                      </span>
                      <span className="text-[10px] opacity-80">
                        {isClosed
                          ? isFixedDsr
                            ? 'DSR Fixo Coletivo'
                            : 'Folga Coletiva'
                          : 'Operação Normal'}
                      </span>
                    </button>
                  );
                })}
              </div>

              {/* Fixed DSR Selector & Dynamic Explanation */}
              <div className="grid grid-cols-1 md:grid-cols-12 gap-4 pt-2 items-center">
                <div className="md:col-span-5">
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 mb-1">
                    Folga Coletiva Fixa na Semana (DSR Preferencial)
                  </label>
                  <select
                    value={fixedDsrWeekday}
                    onChange={(e) => {
                      const val = e.target.value as WeekdayKey | '';
                      setFixedDsrWeekday(val);
                      if (val && !closedWeekdays.includes(val)) {
                        setClosedWeekdays((prev) => [...prev, val]);
                      }
                    }}
                    className="w-full px-3 py-2.5 rounded-xl border border-slate-200 dark:border-white/10 bg-white dark:bg-[#111b21] text-xs font-bold text-slate-900 dark:text-white"
                  >
                    <option value="">Sem dia fechado fixo (Revezamento 7 dias/sem)</option>
                    {WEEKDAY_ITEMS.map((d) => (
                      <option key={d.key} value={d.key}>
                        {d.full} — Estabelecimento Fechado (DSR Fixo p/ Todos)
                      </option>
                    ))}
                  </select>
                </div>

                <div className="md:col-span-7">
                  {closedWeekdays.length > 0 ? (
                    <div className="p-3.5 rounded-2xl bg-sky-500/10 border border-sky-500/30 text-xs text-sky-900 dark:text-sky-200 leading-relaxed">
                      <strong className="block font-black mb-0.5">
                        Regra Inteligente 5x2 Ativada ({closedDayNamesPt} Fechado):
                      </strong>
                      Como a empresa fecha {closedWeekdays.length === 1 ? `às/aos ${closedDayNamesPt}s` : `em ${closedDayNamesPt}`},{' '}
                      <strong>todos terão 1 folga fixa coletiva ({fixedDsrNamePt || closedDayNamesPt}) sem precisar de folguista</strong>, e{' '}
                      {closedWeekdays.length === 1
                        ? 'apenas a 2ª folga semanal do 5x2 será escalada e revezada nos 6 dias abertos (5 dias trabalhados + 2 descansos = 83,3% de presença ativa nos dias abertos).'
                        : 'as 2 folgas semanais do 5x2 já ficam integralmente atendidas nos dias fechados.'}
                    </div>
                  ) : (
                    <div className="p-3.5 rounded-2xl bg-indigo-500/10 border border-indigo-500/25 text-xs text-indigo-900 dark:text-indigo-200 leading-relaxed">
                      <strong className="block font-black mb-0.5">
                        Operação Contínua 7 Dias por Semana:
                      </strong>
                      A casa abre de Segunda a Domingo. O simulador 5x2 distribuirá os 2 dias de descanso semanais (DSR + Folga) em revezamento entre colegas do mesmo setor (presença ativa de 71,4%).
                    </div>
                  )}
                </div>
              </div>
            </div>

            {/* Pre-filled Sector Windows Preview */}
            <div className="p-5 rounded-3xl border border-slate-200 dark:border-white/10 bg-white dark:bg-[#182229]/40 space-y-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h4 className="text-xs font-black uppercase tracking-wider text-slate-700 dark:text-slate-200 flex items-center gap-1.5">
                    <Building2 size={15} className="text-amber-500" />
                    Janelas dos Setores Identificadas ({sectors.length} setor(es))
                  </h4>
                  <p className="text-[11px] text-slate-500 dark:text-[#8696a0]">
                    Usadas para auditar cobertura mínima diária e turnos descobertos por vagas em aberto.
                  </p>
                </div>

                {onOpenSectorHours && (
                  <button
                    type="button"
                    onClick={onOpenSectorHours}
                    className="px-3 py-1.5 rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#111b21] text-xs font-bold text-indigo-600 dark:text-indigo-400 hover:border-indigo-400 flex items-center gap-1.5"
                  >
                    <Clock size={13} />
                    Ajustar Horários dos Setores
                  </button>
                )}
              </div>

              {sectors.length === 0 ? (
                <p className="text-xs text-slate-400 italic">
                  Nenhum setor cadastrado ainda. Crie setores como SALÃO, COZINHA ou BAR.
                </p>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  {sectors.map((sec) => (
                    <div
                      key={sec.id}
                      className="p-3 rounded-2xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#111b21] flex items-center justify-between gap-2"
                    >
                      <div>
                        <span className="text-xs font-black text-slate-900 dark:text-white block">
                          {sec.name}
                        </span>
                        <span className="text-[11px] font-mono text-slate-500 dark:text-[#8696a0]">
                          {sec.openTime || '08:00'}–{sec.closeTime || '23:00'}
                        </span>
                      </div>
                      <span className="px-2 py-0.5 rounded-lg bg-indigo-500/10 text-indigo-700 dark:text-indigo-300 text-[10px] font-bold">
                        Mín. {sec.minActiveHeadcount || 1}/dia
                      </span>
                    </div>
                  ))}
                </div>
              )}

              <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer pt-1">
                <input
                  type="checkbox"
                  checked={syncSectorOperatingDays}
                  onChange={(e) => setSyncSectorOperatingDays(e.target.checked)}
                  className="rounded accent-indigo-600"
                />
                <span>
                  Sincronizar dias de funcionamento dos setores com os dias abertos da casa ({openOperatingDays.map((d) => d.toUpperCase()).join(', ')})
                </span>
              </label>
            </div>
          </div>
        )}

        {/* STEP 2: NOVA LEGISLAÇÃO 5X2 (EC 141/2026 42H), NOTURNO, CCT & CONTABILIDADE */}
        {activeStep === 2 && (
          <div className="space-y-5">
            {/* Legal Phase Selector */}
            <div className="p-5 rounded-3xl border border-indigo-500/25 bg-indigo-500/[0.04] space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-black text-slate-900 dark:text-white flex items-center gap-2">
                    <Scale size={17} className="text-indigo-500" />
                    Fase Legal da Escala 5x2 (EC nº 141/2026 & Decreto 13.173/2026)
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-[#8696a0]">
                    Define o limite diário normal sem hora extra e o divisor salarial mensal para cálculo do valor-hora.
                  </p>
                </div>

                <select
                  value={defaultScaleRegime}
                  onChange={(e) => setDefaultScaleRegime(e.target.value as WorkScaleRegime)}
                  className="px-3 py-1.5 rounded-xl border border-slate-200 dark:border-white/10 bg-white dark:bg-[#111b21] text-xs font-bold text-slate-900 dark:text-white"
                >
                  <option value="5x2">Regime Padrão: Escala 5x2 (2 folgas/sem)</option>
                  <option value="6x1">Regime Excepcional CCT: 6x1 (1 folga/sem)</option>
                  <option value="12x36">Plantão 12x36</option>
                </select>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
                {(
                  [
                    {
                      key: 'ec141_2026_42h' as const,
                      badge: 'Vigente Dez/2026',
                      title: '42h / semana',
                      detail: '8h 24m/dia (504m) • Divisor 210',
                      highlight: true
                    },
                    {
                      key: 'ec141_2027_40h' as const,
                      badge: 'Meta Dez/2027+',
                      title: '40h / semana',
                      detail: '8h 00m/dia (480m) • Divisor 200',
                      highlight: false
                    },
                    {
                      key: 'legacy_44h' as const,
                      badge: 'Legado / CCT',
                      title: '44h / semana',
                      detail: '8h 48m/dia (528m) • Divisor 220',
                      highlight: false
                    },
                    {
                      key: 'cct_custom' as const,
                      badge: 'Acordo / CCT',
                      title: 'CCT Personalizada',
                      detail: 'Carga e divisor customizados',
                      highlight: false
                    }
                  ]
                ).map((opt) => {
                  const selected = legislationRegime === opt.key;
                  return (
                    <button
                      key={opt.key}
                      type="button"
                      onClick={() => handleSelectLegislationPreset(opt.key)}
                      className={`p-3.5 rounded-2xl border text-left transition-all space-y-1 ${
                        selected
                          ? 'border-indigo-600 bg-indigo-600 text-white shadow-md shadow-indigo-600/20'
                          : 'border-slate-200 dark:border-white/10 bg-white dark:bg-[#111b21] text-slate-800 dark:text-white hover:border-indigo-400'
                      }`}
                    >
                      <span
                        className={`inline-block px-2 py-0.5 rounded-full text-[10px] font-black ${
                          selected
                            ? 'bg-white/20 text-white'
                            : opt.highlight
                              ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                              : 'bg-slate-100 dark:bg-white/10 text-slate-500 dark:text-slate-300'
                        }`}
                      >
                        {opt.badge}
                      </span>
                      <div className="text-sm font-black">{opt.title}</div>
                      <div
                        className={`text-[11px] ${
                          selected ? 'text-indigo-100' : 'text-slate-500 dark:text-[#8696a0]'
                        }`}
                      >
                        {opt.detail}
                      </div>
                    </button>
                  );
                })}
              </div>

              {/* Editable Numeric Parameters */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-1">
                <div>
                  <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                    Carga Semanal Legal (h)
                  </label>
                  <input
                    type="number"
                    min={12}
                    max={48}
                    step="0.5"
                    value={legalWeeklyHours}
                    onChange={(e) => {
                      const val = Number(e.target.value) || 42;
                      setLegalWeeklyHours(val);
                      setLegislationRegime('cct_custom');
                    }}
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-white/10 bg-white dark:bg-[#111b21] text-xs font-mono font-bold text-slate-900 dark:text-white"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                    Normal Diário (min — {formatDurationMinutes(legalDailyMinutes)})
                  </label>
                  <input
                    type="number"
                    min={120}
                    max={720}
                    value={legalDailyMinutes}
                    onChange={(e) => {
                      setLegalDailyMinutes(Number(e.target.value) || 504);
                      setLegislationRegime('cct_custom');
                    }}
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-white/10 bg-white dark:bg-[#111b21] text-xs font-mono font-bold text-slate-900 dark:text-white"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                    Divisor Mensal CLT
                  </label>
                  <input
                    type="number"
                    min={100}
                    max={240}
                    value={monthlyDivisor}
                    onChange={(e) => {
                      setMonthlyDivisor(Number(e.target.value) || 210);
                      setLegislationRegime('cct_custom');
                    }}
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-white/10 bg-white dark:bg-[#111b21] text-xs font-mono font-bold text-slate-900 dark:text-white"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                    Intervalo Padrão (min)
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={180}
                    value={defaultBreakMinutes}
                    onChange={(e) => setDefaultBreakMinutes(Math.max(0, Number(e.target.value)))}
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-white/10 bg-white dark:bg-[#111b21] text-xs font-mono font-bold text-slate-900 dark:text-white"
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                <label className="flex items-center gap-2 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={syncExistingSlotsAndCargos}
                    onChange={(e) => setSyncExistingSlotsAndCargos(e.target.checked)}
                    className="rounded accent-indigo-600"
                  />
                  <span>
                    Aplicar {legalWeeklyHours}h ({formatDurationMinutes(legalDailyMinutes)}/dia • Divisor {monthlyDivisor}) em todos os postos e cargos 5x2 atuais
                  </span>
                </label>

                <label className="flex items-center gap-2 text-xs text-slate-600 dark:text-[#8696a0] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={allowCct30MinBreak}
                    onChange={(e) => setAllowCct30MinBreak(e.target.checked)}
                    className="rounded accent-indigo-600"
                  />
                  <span>CCT autoriza redução de intervalo p/ 30 min (Art. 611-A III)</span>
                </label>
              </div>
            </div>

            {/* Overtime & Night Shift Grid */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {/* HE & DSR */}
              <div className="p-4 rounded-2xl border border-slate-200 dark:border-white/10 bg-slate-50/70 dark:bg-[#182229]/60 space-y-3">
                <h4 className="text-xs font-black uppercase tracking-wider text-amber-700 dark:text-amber-300 flex items-center gap-1.5">
                  <Clock size={14} /> Horas Extras & Reflexo no DSR
                </h4>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-500 dark:text-[#8696a0] mb-1">
                      Adicional HE Dias Úteis (%)
                    </label>
                    <input
                      type="number"
                      min={50}
                      max={200}
                      value={heWeekdayPercent}
                      onChange={(e) => setHeWeekdayPercent(Number(e.target.value) || 50)}
                      className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-white/10 bg-white dark:bg-[#111b21] text-xs font-bold text-slate-900 dark:text-white"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-500 dark:text-[#8696a0] mb-1">
                      HE DSR / Feriados (%)
                    </label>
                    <input
                      type="number"
                      min={100}
                      max={250}
                      value={heHolidayPercent}
                      onChange={(e) => setHeHolidayPercent(Number(e.target.value) || 100)}
                      className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-white/10 bg-white dark:bg-[#111b21] text-xs font-bold text-slate-900 dark:text-white"
                    />
                  </div>
                </div>
                <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={includeDsrReflex}
                    onChange={(e) => setIncludeDsrReflex(e.target.checked)}
                    className="rounded accent-indigo-600"
                  />
                  <span>Incluir reflexo estimado de HE habitual no DSR (+16,67% — Súmula 172 TST)</span>
                </label>
              </div>

              {/* Night Shift Art. 73 */}
              <div className="p-4 rounded-2xl border border-slate-200 dark:border-white/10 bg-slate-50/70 dark:bg-[#182229]/60 space-y-3">
                <h4 className="text-xs font-black uppercase tracking-wider text-indigo-700 dark:text-indigo-300 flex items-center gap-1.5">
                  <Moon size={14} /> Adicional Noturno Urbano (Art. 73 CLT)
                </h4>
                <div className="grid grid-cols-3 gap-2.5">
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-500 dark:text-[#8696a0] mb-1">
                      Adicional (%)
                    </label>
                    <input
                      type="number"
                      min={20}
                      max={100}
                      value={nightShiftPercent}
                      onChange={(e) => setNightShiftPercent(Number(e.target.value) || 20)}
                      className="w-full px-2.5 py-2 rounded-xl border border-slate-200 dark:border-white/10 bg-white dark:bg-[#111b21] text-xs font-bold text-slate-900 dark:text-white"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-500 dark:text-[#8696a0] mb-1">
                      Início Noturno
                    </label>
                    <input
                      type="time"
                      value={nightShiftStart}
                      onChange={(e) => setNightShiftStart(e.target.value)}
                      className="w-full px-2.5 py-2 rounded-xl border border-slate-200 dark:border-white/10 bg-white dark:bg-[#111b21] text-xs font-mono font-bold text-slate-900 dark:text-white"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-500 dark:text-[#8696a0] mb-1">
                      Fim Noturno
                    </label>
                    <input
                      type="time"
                      value={nightShiftEnd}
                      onChange={(e) => setNightShiftEnd(e.target.value)}
                      className="w-full px-2.5 py-2 rounded-xl border border-slate-200 dark:border-white/10 bg-white dark:bg-[#111b21] text-xs font-mono font-bold text-slate-900 dark:text-white"
                    />
                  </div>
                </div>
                <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={applyReducedNightHour}
                    onChange={(e) => setApplyReducedNightHour(e.target.checked)}
                    className="rounded accent-indigo-600"
                  />
                  <span>Aplicar Hora Noturna Reduzida de 52m30s (fator 60 / 52,5 = +14,29%)</span>
                </label>
              </div>
            </div>

            {/* Tax Regime, Union CCT & Accounting Office */}
            <div className="p-4 rounded-2xl border border-slate-200 dark:border-white/10 bg-slate-50/70 dark:bg-[#182229]/60 space-y-3.5">
              <h4 className="text-xs font-black uppercase tracking-wider text-slate-700 dark:text-slate-200 flex items-center gap-1.5">
                <Landmark size={14} className="text-emerald-500" />
                Regime Tributário, Sindicato (CCT) & Escritório de Contabilidade
              </h4>

              <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                <div>
                  <label className="block text-[11px] font-semibold text-slate-500 dark:text-[#8696a0] mb-1">
                    Regime Tributário
                  </label>
                  <select
                    value={taxRegime}
                    onChange={(e) => setTaxRegime(e.target.value as HrTaxRegime)}
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-white/10 bg-white dark:bg-[#111b21] text-xs font-bold text-slate-900 dark:text-white"
                  >
                    <option value="simples_nacional">Simples Nacional</option>
                    <option value="lucro_presumido">Lucro Presumido</option>
                    <option value="lucro_real">Lucro Real</option>
                    <option value="mei">MEI</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-slate-500 dark:text-[#8696a0] mb-1">
                    FGTS Patronal (%)
                  </label>
                  <input
                    type="number"
                    step="0.1"
                    min={0}
                    max={20}
                    value={fgtsPercent}
                    onChange={(e) => setFgtsPercent(Number(e.target.value) || 0)}
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-white/10 bg-white dark:bg-[#111b21] text-xs font-bold text-slate-900 dark:text-white"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-slate-500 dark:text-[#8696a0] mb-1">
                    INSS Patronal (%)
                  </label>
                  <input
                    type="number"
                    step="0.1"
                    min={0}
                    max={35}
                    value={patronalInssPercent}
                    onChange={(e) => setPatronalInssPercent(Number(e.target.value) || 0)}
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-white/10 bg-white dark:bg-[#111b21] text-xs font-bold text-slate-900 dark:text-white"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-slate-500 dark:text-[#8696a0] mb-1">
                    Mês Data-Base CCT
                  </label>
                  <select
                    value={cctBaseMonth}
                    onChange={(e) => setCctBaseMonth(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-white/10 bg-white dark:bg-[#111b21] text-xs text-slate-900 dark:text-white"
                  >
                    <option value="">Não informado</option>
                    {MONTH_NAMES.map((m, idx) => (
                      <option key={m} value={idx + 1}>
                        {String(idx + 1).padStart(2, '0')} — {m}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                <div>
                  <label className="block text-[11px] font-semibold text-slate-500 dark:text-[#8696a0] mb-1">
                    Sindicato / CCT da Categoria
                  </label>
                  <input
                    type="text"
                    value={cctUnionName}
                    onChange={(e) => setCctUnionName(e.target.value)}
                    placeholder="Ex: Sinthoresp / SindHotéis..."
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-white/10 bg-white dark:bg-[#111b21] text-xs text-slate-900 dark:text-white"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-slate-500 dark:text-[#8696a0] mb-1">
                    Escritório de Contabilidade
                  </label>
                  <input
                    type="text"
                    value={accountingOfficeName}
                    onChange={(e) => setAccountingOfficeName(e.target.value)}
                    placeholder="Nome da contabilidade"
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-white/10 bg-white dark:bg-[#111b21] text-xs text-slate-900 dark:text-white"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-slate-500 dark:text-[#8696a0] mb-1">
                    E-mail do DP / Contador
                  </label>
                  <input
                    type="email"
                    value={accountingOfficeEmail}
                    onChange={(e) => setAccountingOfficeEmail(e.target.value)}
                    placeholder="dp@contabilidade.com.br"
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-white/10 bg-white dark:bg-[#111b21] text-xs text-slate-900 dark:text-white"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-slate-500 dark:text-[#8696a0] mb-1">
                    WhatsApp do Contador
                  </label>
                  <input
                    type="text"
                    value={accountingOfficePhone}
                    onChange={(e) => setAccountingOfficePhone(e.target.value)}
                    placeholder="(11) 99999-9999"
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-white/10 bg-white dark:bg-[#111b21] text-xs text-slate-900 dark:text-white"
                  />
                </div>
              </div>
            </div>
          </div>
        )}

        {/* STEP 3: DIAGNÓSTICO DE PENDÊNCIAS DA EQUIPE & CONFIRMAÇÃO */}
        {activeStep === 3 && (
          <div className="space-y-5">
            {/* Readiness Progress Banner */}
            <div className="p-5 rounded-3xl bg-gradient-to-r from-indigo-500/10 via-emerald-500/10 to-transparent border border-indigo-500/25 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <span className="text-[11px] font-black uppercase tracking-wider text-indigo-600 dark:text-indigo-400">
                    Índice de Prontidão Trabalhista & Operacional
                  </span>
                  <h3 className="text-base font-black text-slate-900 dark:text-white">
                    {diagnostics.scorePercent}% do contexto de RH estruturado
                  </h3>
                </div>
                <span className="px-3 py-1 rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30 text-xs font-black">
                  {diagnostics.hiredSlotsCount} contratados • PINs & Acessos 100% preservados
                </span>
              </div>
              <div className="w-full h-2.5 rounded-full bg-slate-200 dark:bg-[#182229] overflow-hidden">
                <div
                  className="h-full rounded-full bg-gradient-to-r from-indigo-600 to-emerald-500 transition-all"
                  style={{ width: `${diagnostics.scorePercent}%` }}
                />
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {/* Left: Already Pre-filled & Ready */}
              <div className="p-5 rounded-3xl border border-emerald-500/30 bg-emerald-500/[0.04] space-y-3">
                <h4 className="text-xs font-black uppercase tracking-wider text-emerald-700 dark:text-emerald-300 flex items-center gap-1.5">
                  <CheckCircle2 size={15} /> O que já está pronto e pré-preenchido
                </h4>
                <ul className="space-y-2.5 text-xs text-slate-700 dark:text-slate-200">
                  <li className="flex items-start gap-2">
                    <Check size={14} className="text-emerald-500 shrink-0 mt-0.5" />
                    <span>
                      <strong>Funcionamento & DSR:</strong>{' '}
                      {closedWeekdays.length > 0
                        ? `Fechado em ${closedDayNamesPt} (Folga Fixa Coletiva + 2ª folga rotativa nos ${openOperatingDays.length} dias abertos)`
                        : 'Operação 7 dias/semana com 2 folgas rotativas por colaborador'}
                    </span>
                  </li>
                  <li className="flex items-start gap-2">
                    <Check size={14} className="text-emerald-500 shrink-0 mt-0.5" />
                    <span>
                      <strong>Legislação 5x2 Vigente:</strong> {legalWeeklyHours}h/sem •{' '}
                      {formatDurationMinutes(legalDailyMinutes)}/dia normais • Divisor{' '}
                      {monthlyDivisor} • Adic. Noturno +{nightShiftPercent}% ({nightShiftStart}–
                      {nightShiftEnd})
                    </span>
                  </li>
                  <li className="flex items-start gap-2">
                    <Check size={14} className="text-emerald-500 shrink-0 mt-0.5" />
                    <span>
                      <strong>Estrutura Operacional:</strong> {sectors.length} setor(es) e{' '}
                      {slots.length} posições mapeadas no quadro (sem apagar nenhum PIN de Totem ou login)
                    </span>
                  </li>
                </ul>
              </div>

              {/* Right: Actionable Team Data Gaps */}
              <div className="p-5 rounded-3xl border border-amber-500/30 bg-amber-500/[0.04] space-y-3">
                <h4 className="text-xs font-black uppercase tracking-wider text-amber-700 dark:text-amber-300 flex items-center gap-1.5">
                  <AlertTriangle size={15} /> O que recomendamos completar a seguir
                </h4>

                <div className="space-y-2 text-xs">
                  {diagnostics.missingSlotSalaryCount > 0 ||
                  diagnostics.missingCollabSalaryCount > 0 ? (
                    <div className="p-2.5 rounded-xl bg-white dark:bg-[#111b21] border border-amber-500/25 flex items-center justify-between gap-2">
                      <span className="text-slate-700 dark:text-slate-200">
                        <strong>
                          {Math.max(
                            diagnostics.missingSlotSalaryCount,
                            diagnostics.missingCollabSalaryCount
                          )}{' '}
                          colaborador(es)
                        </strong>{' '}
                        sem salário base informado
                      </span>
                      {onNavigateToRoute && (
                        <button
                          type="button"
                          onClick={() => onNavigateToRoute('/rh/colaboradores')}
                          className="text-[11px] font-bold text-indigo-600 dark:text-indigo-400 hover:underline shrink-0"
                        >
                          Preencher →
                        </button>
                      )}
                    </div>
                  ) : null}

                  {diagnostics.missingHireDateCount > 0 || diagnostics.missingCpfCount > 0 ? (
                    <div className="p-2.5 rounded-xl bg-white dark:bg-[#111b21] border border-amber-500/25 flex items-center justify-between gap-2">
                      <span className="text-slate-700 dark:text-slate-200">
                        <strong>
                          {Math.max(diagnostics.missingHireDateCount, diagnostics.missingCpfCount)}{' '}
                          cadastro(s)
                        </strong>{' '}
                        sem Data de Admissão ou CPF (p/ Férias, 13º e TRCT)
                      </span>
                      {onNavigateToRoute && (
                        <button
                          type="button"
                          onClick={() => onNavigateToRoute('/rh/colaboradores')}
                          className="text-[11px] font-bold text-indigo-600 dark:text-indigo-400 hover:underline shrink-0"
                        >
                          Ficha 360º →
                        </button>
                      )}
                    </div>
                  ) : null}

                  {diagnostics.openVacanciesCount > 0 ? (
                    <div className="p-2.5 rounded-xl bg-white dark:bg-[#111b21] border border-rose-500/25 flex items-center justify-between gap-2">
                      <span className="text-slate-700 dark:text-slate-200">
                        <strong className="text-rose-600 dark:text-rose-400">
                          {diagnostics.openVacanciesCount} vaga(s) em aberto
                        </strong>{' '}
                        ({diagnostics.urgentVacanciesCount} urgentes) impactando o revezamento 5x2
                      </span>
                      <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-rose-500/15 text-rose-600 dark:text-rose-300 shrink-0">
                        Quadro 5x2
                      </span>
                    </div>
                  ) : null}

                  {diagnostics.missingSlotSalaryCount === 0 &&
                    diagnostics.missingHireDateCount === 0 &&
                    diagnostics.openVacanciesCount === 0 && (
                      <p className="text-xs text-emerald-600 dark:text-emerald-400 font-semibold">
                        Nenhuma pendência crítica! Todos os colaboradores possuem salário e dados completos.
                      </p>
                    )}
                </div>

                {/* Quick Jump Buttons */}
                {onNavigateToRoute && (
                  <div className="flex flex-wrap items-center gap-2 pt-2">
                    <button
                      type="button"
                      onClick={() => onNavigateToRoute('/rh/colaboradores')}
                      className="px-3 py-1.5 rounded-xl border border-indigo-500/30 bg-indigo-500/10 hover:bg-indigo-500/20 text-indigo-700 dark:text-indigo-300 text-xs font-bold flex items-center gap-1.5"
                    >
                      <Briefcase size={13} />
                      Ir p/ Colaboradores 360º
                    </button>
                    <button
                      type="button"
                      onClick={() => onNavigateToRoute('/rh/folha')}
                      className="px-3 py-1.5 rounded-xl border border-emerald-500/30 bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 text-xs font-bold flex items-center gap-1.5"
                    >
                      <Receipt size={13} />
                      Importar Folha da Contabilidade
                    </button>
                  </div>
                )}
              </div>
            </div>
          </div>
        )}
        </div>

        {/* Sticky Pinned Footer Controls (never clipped on 1440x900) */}
        <div className="shrink-0 px-5 sm:px-6 py-3.5 border-t border-slate-200 dark:border-white/10 bg-white dark:bg-[#111b21] flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            {activeStep > 1 && (
              <button
                type="button"
                onClick={() => setActiveStep((prev) => (prev === 3 ? 2 : 1))}
                className="px-3.5 py-2 rounded-xl border border-slate-200 dark:border-white/10 text-xs font-bold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-white/5"
              >
                ← Etapa Anterior
              </button>
            )}

            {mode === 'modal' && onReviewLater && (
              <button
                type="button"
                onClick={onReviewLater}
                className="px-3 py-2 rounded-xl text-xs font-semibold text-slate-500 hover:text-slate-800 dark:text-[#8696a0] dark:hover:text-white"
              >
                Revisar depois
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {activeStep < 3 && (
              <button
                type="button"
                onClick={() => setActiveStep((prev) => (prev === 1 ? 2 : 3))}
                className="px-4 py-2.5 rounded-xl border border-indigo-500/35 bg-indigo-500/10 hover:bg-indigo-500/20 text-indigo-700 dark:text-indigo-300 text-xs font-bold flex items-center gap-1.5"
              >
                Próxima Etapa
                <ArrowRight size={14} />
              </button>
            )}

            <button
              type="submit"
              disabled={saving}
              className="px-5 py-2.5 rounded-xl bg-gradient-to-r from-indigo-600 to-emerald-600 hover:from-indigo-500 hover:to-emerald-500 text-white text-xs font-black shadow-lg shadow-indigo-600/25 flex items-center gap-2 disabled:opacity-60"
            >
              {saving ? (
                <RefreshCw size={14} className="animate-spin" />
              ) : (
                <Users size={14} />
              )}
              Confirmar & Salvar Parametrização
            </button>
          </div>
        </div>
      </form>
    </div>
  );

  if (mode === 'inline') {
    return wizardCard;
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 backdrop-blur-sm p-3 sm:p-5 overflow-y-auto">
      {wizardCard}
    </div>
  );
};

export default HrEstablishmentOnboardingModal;
