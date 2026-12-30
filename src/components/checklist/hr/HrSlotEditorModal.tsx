import React, { useState, useEffect, useMemo } from 'react';
import {
  X,
  Briefcase,
  UserCheck,
  UserPlus,
  Clock,
  DollarSign,
  Shield,
  AlertTriangle,
  Calculator,
  ClipboardList,
  Plus,
  Trash2,
  KeyRound,
  Crown,
  Check,
  RefreshCw,
  Moon
} from 'lucide-react';
import type {
  ChecklistTemplateRef,
  VacancyUrgency,
  WeekdayKey,
  WorkScaleRegime,
  WorkforceShiftBreak,
  WorkforceSlot,
  WorkforceSlotStatus
} from '../../../types/hrWorkforce';
import {
  calculateWorkforceSlotHoursAndCost,
  normalizeTextKey,
  normalizeTimeHHMM
} from '../../../utils/hrWorkforceEngine.mjs';

export interface HrCollaboratorProfileOption {
  id: string;
  name: string;
  email?: string | null;
  phone?: string | null;
  pin?: string | null;
  role?: string | null;
  cargoId?: string | null;
  cargo_id?: string | null;
  isActive?: boolean;
  is_active?: boolean;
  hasChatLogin?: boolean;
  chatRole?: string | null;
}

export interface HrCargoOption {
  id: string;
  name: string;
  sectorId?: string | null;
  sector_id?: string | null;
  startTime?: string | null;
  start_time?: string | null;
  endTime?: string | null;
  end_time?: string | null;
  scaleRegime?: WorkScaleRegime | string | null;
  scale_regime?: string | null;
  legalWeeklyHours?: number | null;
  legal_weekly_hours?: number | null;
  legalDailyMinutes?: number | null;
  legal_daily_minutes?: number | null;
  salary?: number | null;
  isActive?: boolean;
  is_active?: boolean;
}

export interface HrSectorRecord {
  id: string;
  name: string;
  unitId?: string | null;
  unit_id?: string | null;
  description?: string | null;
  openTime?: string | null;
  open_time?: string | null;
  closeTime?: string | null;
  close_time?: string | null;
  operatingDays?: string[] | null;
  operating_days?: string[] | null;
  operatingDaysPerWeek?: number | null;
  minActiveHeadcount?: number | null;
  min_active_headcount?: number | null;
  minRequiredActivePerDay?: number | null;
}

export interface HrSlotUpsertPayload {
  id?: string;
  slotNumber?: number;
  slotCode: string;
  unitId?: string | null;
  sectorId: string;
  sectorName: string;
  cargoId?: string | null;
  roleTitle: string;
  status: WorkforceSlotStatus;
  urgency: VacancyUrgency | null;
  profileId: string | null;
  collaboratorName: string | null;
  collaboratorPhone?: string | null;
  collaboratorEmail?: string | null;
  collaboratorPin?: string | null;
  regime: WorkScaleRegime;
  weeklyLegalHours: number;
  legalDailyMinutes: number | null;
  legalStartTime?: string | null;
  legalEndTime?: string | null;
  contractualStartTime: string;
  contractualEndTime: string;
  breakMinutes: number;
  breaks?: WorkforceShiftBreak[];
  workDays?: WeekdayKey[];
  baseSalary: number;
  monthlyDivisor: number;
  overtimeRateWeekday: number;
  overtimeRateHoliday: number;
  estimatedDsrPercent: number;
  isLeadership: boolean;
  criticalRoleGroup: string | null;
  checklistIds: string[];
  reliefPartnerSlotIds: string[];
  notes: string;
}

export interface HrSlotEditorModalProps {
  isOpen: boolean;
  onClose: () => void;
  initialSlot?: Partial<WorkforceSlot> | null;
  existingSlots?: WorkforceSlot[];
  sectors: HrSectorRecord[];
  cargos?: HrCargoOption[];
  profiles?: HrCollaboratorProfileOption[];
  checklists?: ChecklistTemplateRef[];
  defaultUnitId?: string | null;
  defaultWeeklyLegalHours?: number;
  defaultMonthlyDivisor?: number;
  saving?: boolean;
  onSave: (payload: HrSlotUpsertPayload) => Promise<void> | void;
  onDelete?: (slotId: string) => Promise<void> | void;
}

const WEEKDAY_OPTIONS: Array<{ key: WeekdayKey; label: string }> = [
  { key: 'seg', label: 'Seg' },
  { key: 'ter', label: 'Ter' },
  { key: 'qua', label: 'Qua' },
  { key: 'qui', label: 'Qui' },
  { key: 'sex', label: 'Sex' },
  { key: 'sab', label: 'Sáb' },
  { key: 'dom', label: 'Dom' }
];

const formatBRL = (value: number) =>
  new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(
    Number.isFinite(value) ? value : 0
  );

export const HrSlotEditorModal: React.FC<HrSlotEditorModalProps> = ({
  isOpen,
  onClose,
  initialSlot,
  existingSlots = [],
  sectors,
  cargos = [],
  profiles = [],
  checklists = [],
  defaultUnitId = null,
  defaultWeeklyLegalHours = 42,
  defaultMonthlyDivisor = 210,
  saving = false,
  onSave,
  onDelete
}) => {
  const nextSuggestedCode = useMemo(() => {
    const maxNum = existingSlots.reduce((acc, s) => {
      const n = Number(s.slotNumber || s.slotCode || 0);
      return Number.isFinite(n) && n > acc ? n : acc;
    }, 0);
    return String(maxNum + 1).padStart(2, '0');
  }, [existingSlots]);

  const [slotCode, setSlotCode] = useState('01');
  const [status, setStatus] = useState<WorkforceSlotStatus>('hired');
  const [urgency, setUrgency] = useState<VacancyUrgency>('urgent');
  const [sectorId, setSectorId] = useState('');
  const [cargoId, setCargoId] = useState<string>('');
  const [roleTitle, setRoleTitle] = useState('');
  const [profileId, setProfileId] = useState<string>('');
  const [collaboratorName, setCollaboratorName] = useState('');
  const [collaboratorPhone, setCollaboratorPhone] = useState('');
  const [collaboratorEmail, setCollaboratorEmail] = useState('');
  const [collaboratorPin, setCollaboratorPin] = useState('');

  const [regime, setRegime] = useState<WorkScaleRegime>('5x2');
  const [weeklyLegalHours, setWeeklyLegalHours] = useState<number>(defaultWeeklyLegalHours);
  const [useCustomLegalDaily, setUseCustomLegalDaily] = useState(false);
  const [customLegalDailyMinutes, setCustomLegalDailyMinutes] = useState<number>(504);
  const [legalStartTime, setLegalStartTime] = useState('');
  const [legalEndTime, setLegalEndTime] = useState('');

  const [contractualStartTime, setContractualStartTime] = useState('11:00');
  const [contractualEndTime, setContractualEndTime] = useState('23:00');
  const [breakMinutes, setBreakMinutes] = useState<number>(60);
  const [breaks, setBreaks] = useState<WorkforceShiftBreak[]>([]);
  const [workDays, setWorkDays] = useState<WeekdayKey[]>(['seg', 'ter', 'qua', 'qui', 'sex']);

  const [baseSalary, setBaseSalary] = useState<string>('0');
  const [monthlyDivisor, setMonthlyDivisor] = useState<number>(defaultMonthlyDivisor);
  const [overtimeRateWeekday, setOvertimeRateWeekday] = useState<number>(1.5);
  const [overtimeRateHoliday, setOvertimeRateHoliday] = useState<number>(2.0);
  const [includeDsrReflex, setIncludeDsrReflex] = useState(false);

  const [isLeadership, setIsLeadership] = useState(false);
  const [checklistIds, setChecklistIds] = useState<string[]>([]);
  const [reliefPartnerSlotIds, setReliefPartnerSlotIds] = useState<string[]>([]);
  const [notes, setNotes] = useState('');
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setFormError(null);

    if (initialSlot) {
      setSlotCode(initialSlot.slotCode || nextSuggestedCode);
      setStatus(initialSlot.status || 'hired');
      setUrgency(initialSlot.urgency || 'urgent');
      setSectorId(initialSlot.sectorId || sectors[0]?.id || '');
      setCargoId(initialSlot.cargoId || '');
      setRoleTitle(initialSlot.roleTitle || '');
      setProfileId(initialSlot.profileId || '');
      setCollaboratorName(initialSlot.collaboratorName || '');
      setCollaboratorPhone(initialSlot.collaboratorPhone || '');
      setCollaboratorEmail(initialSlot.collaboratorEmail || '');
      setCollaboratorPin(''); // Mantém vazio por padrão para nunca sobrescrever PIN existente acidentalmente

      const reg = initialSlot.regime || '5x2';
      setRegime(reg);
      const wHours = Number(initialSlot.weeklyLegalHours || defaultWeeklyLegalHours || 42);
      setWeeklyLegalHours(wHours);

      const defaultDerivedLegal = reg === '5x2' ? Math.round((wHours * 60) / 5) : reg === '6x1' ? Math.round((wHours * 60) / 6) : 660;
      const hasCustomDaily =
        Boolean(initialSlot.legalDailyMinutes) &&
        Number(initialSlot.legalDailyMinutes) !== defaultDerivedLegal;
      setUseCustomLegalDaily(hasCustomDaily);
      setCustomLegalDailyMinutes(Number(initialSlot.legalDailyMinutes || defaultDerivedLegal));
      setLegalStartTime(normalizeTimeHHMM(initialSlot.legalStartTime, ''));
      setLegalEndTime(normalizeTimeHHMM(initialSlot.legalEndTime, ''));

      setContractualStartTime(normalizeTimeHHMM(initialSlot.contractualStartTime, '11:00'));
      setContractualEndTime(normalizeTimeHHMM(initialSlot.contractualEndTime, '23:00'));
      setBreakMinutes(Number(initialSlot.breakMinutes ?? 60));
      setBreaks(Array.isArray(initialSlot.breaks) ? initialSlot.breaks : []);
      setWorkDays(
        Array.isArray(initialSlot.workDays) && initialSlot.workDays.length > 0
          ? initialSlot.workDays
          : ['seg', 'ter', 'qua', 'qui', 'sex']
      );

      setBaseSalary(String(initialSlot.baseSalary ?? 0));
      setMonthlyDivisor(Number(initialSlot.monthlyDivisor || defaultMonthlyDivisor || 210));
      setOvertimeRateWeekday(Number(initialSlot.overtimeRateWeekday || 1.5));
      setOvertimeRateHoliday(Number(initialSlot.overtimeRateHoliday || 2.0));
      setIncludeDsrReflex(Number(initialSlot.estimatedDsrPercent || 0) > 0);

      setIsLeadership(Boolean(initialSlot.isLeadership));
      setChecklistIds(Array.isArray(initialSlot.checklistIds) ? initialSlot.checklistIds : []);
      setReliefPartnerSlotIds(
        Array.isArray(initialSlot.reliefPartnerSlotIds) ? initialSlot.reliefPartnerSlotIds : []
      );
      setNotes(initialSlot.notes || '');
    } else {
      setSlotCode(nextSuggestedCode);
      setStatus('hired');
      setUrgency('urgent');
      setSectorId(sectors[0]?.id || '');
      setCargoId('');
      setRoleTitle('');
      setProfileId('');
      setCollaboratorName('');
      setCollaboratorPhone('');
      setCollaboratorEmail('');
      setCollaboratorPin('');
      setRegime('5x2');
      setWeeklyLegalHours(defaultWeeklyLegalHours || 42);
      setUseCustomLegalDaily(false);
      setCustomLegalDailyMinutes(Math.round(((defaultWeeklyLegalHours || 42) * 60) / 5));
      setLegalStartTime('');
      setLegalEndTime('');
      setContractualStartTime('11:00');
      setContractualEndTime('23:00');
      setBreakMinutes(60);
      setBreaks([]);
      setWorkDays(['seg', 'ter', 'qua', 'qui', 'sex']);
      setBaseSalary('0');
      setMonthlyDivisor(defaultMonthlyDivisor || 210);
      setOvertimeRateWeekday(1.5);
      setOvertimeRateHoliday(2.0);
      setIncludeDsrReflex(false);
      setIsLeadership(false);
      setChecklistIds([]);
      setReliefPartnerSlotIds([]);
      setNotes('');
    }
  }, [
    isOpen,
    initialSlot,
    nextSuggestedCode,
    sectors,
    defaultWeeklyLegalHours,
    defaultMonthlyDivisor
  ]);

  const selectedSector = useMemo(
    () => sectors.find((s) => s.id === sectorId) || null,
    [sectors, sectorId]
  );

  const selectedProfile = useMemo(
    () => profiles.find((p) => p.id === profileId) || null,
    [profiles, profileId]
  );

  const handleSelectCargo = (nextCargoId: string) => {
    setCargoId(nextCargoId);
    const matched = cargos.find((c) => c.id === nextCargoId);
    if (!matched) return;
    if (!roleTitle.trim() || cargos.some((c) => c.name === roleTitle)) {
      setRoleTitle(matched.name);
    }
    const cSec = matched.sectorId || matched.sector_id;
    if (cSec && sectors.some((s) => s.id === cSec)) {
      setSectorId(cSec);
    }
    const cStart = normalizeTimeHHMM(matched.startTime || matched.start_time, '');
    const cEnd = normalizeTimeHHMM(matched.endTime || matched.end_time, '');
    if (cStart) setContractualStartTime(cStart);
    if (cEnd) setContractualEndTime(cEnd);
    if (matched.salary && Number(matched.salary) > 0 && Number(baseSalary) === 0) {
      setBaseSalary(String(matched.salary));
    }
    const normTitle = normalizeTextKey(matched.name);
    if (/\b(GERENTE|SUB GERENTE|SUBGERENTE|COORDENADOR)\b/.test(normTitle)) {
      setIsLeadership(true);
    }
  };

  const handleSelectProfile = (nextProfileId: string) => {
    setProfileId(nextProfileId);
    const matched = profiles.find((p) => p.id === nextProfileId);
    if (!matched) return;
    setCollaboratorName(matched.name);
    setCollaboratorPhone(matched.phone || '');
    setCollaboratorEmail(matched.email || '');
    const pCargo = matched.cargoId || matched.cargo_id;
    if (pCargo && !cargoId) {
      handleSelectCargo(pCargo);
    }
  };

  const livePreview = useMemo(() => {
    return calculateWorkforceSlotHoursAndCost({
      id: initialSlot?.id || 'preview-slot',
      tenantId: initialSlot?.tenantId || 'preview',
      sectorId: sectorId || 'sec-preview',
      sectorName: selectedSector?.name || 'SETOR',
      roleTitle: roleTitle || 'Cargo',
      status,
      profileId: status === 'open_vacancy' ? null : profileId || null,
      regime,
      weeklyLegalHours,
      legalDailyMinutes: useCustomLegalDaily ? customLegalDailyMinutes : null,
      legalStartTime: legalStartTime || null,
      legalEndTime: legalEndTime || null,
      contractualStartTime,
      contractualEndTime,
      breakMinutes,
      breaks: breaks.length > 0 ? breaks : undefined,
      workDays,
      baseSalary: Number(baseSalary) || 0,
      monthlyDivisor,
      overtimeRateWeekday,
      overtimeRateHoliday,
      estimatedDsrPercent: includeDsrReflex ? 0.1667 : 0
    });
  }, [
    initialSlot,
    sectorId,
    selectedSector,
    roleTitle,
    status,
    profileId,
    regime,
    weeklyLegalHours,
    useCustomLegalDaily,
    customLegalDailyMinutes,
    legalStartTime,
    legalEndTime,
    contractualStartTime,
    contractualEndTime,
    breakMinutes,
    breaks,
    workDays,
    baseSalary,
    monthlyDivisor,
    overtimeRateWeekday,
    overtimeRateHoliday,
    includeDsrReflex
  ]);

  const sameSectorPartners = useMemo(
    () =>
      existingSlots.filter(
        (s) => s.id !== initialSlot?.id && s.sectorId === sectorId && s.status !== 'inactive'
      ),
    [existingSlots, initialSlot?.id, sectorId]
  );

  if (!isOpen) return null;

  const handleAddBreak = () => {
    setBreaks((prev) => [
      ...prev,
      {
        id: `brk-${Date.now()}`,
        title: `Intervalo ${prev.length + 1}`,
        startTime: '14:00',
        endTime: '15:00'
      }
    ]);
  };

  const handleRemoveBreak = (id?: string) => {
    setBreaks((prev) => prev.filter((b) => b.id !== id));
  };

  const handleToggleChecklist = (id: string) => {
    setChecklistIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const handleTogglePartner = (id: string) => {
    setReliefPartnerSlotIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const handleToggleWeekday = (day: WeekdayKey) => {
    setWorkDays((prev) =>
      prev.includes(day) ? prev.filter((d) => d !== day) : [...prev, day]
    );
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);

    if (!sectorId) {
      setFormError('Selecione o setor operacional deste posto.');
      return;
    }
    if (!roleTitle.trim()) {
      setFormError('Informe o nome do cargo/função operacional.');
      return;
    }
    if (status === 'hired' && !profileId && !collaboratorName.trim()) {
      setFormError('Selecione um colaborador existente ou informe o nome para contratar.');
      return;
    }

    const parsedSlotNum = parseInt(slotCode.replace(/\D/g, ''), 10);
    await onSave({
      id: initialSlot?.id,
      slotNumber: Number.isFinite(parsedSlotNum) && parsedSlotNum > 0 ? parsedSlotNum : undefined,
      slotCode: slotCode.trim() || nextSuggestedCode,
      unitId: initialSlot?.unitId ?? defaultUnitId ?? selectedSector?.unitId ?? selectedSector?.unit_id ?? null,
      sectorId,
      sectorName: selectedSector?.name || 'GERAL',
      cargoId: cargoId || null,
      roleTitle: roleTitle.trim(),
      status,
      urgency: status === 'open_vacancy' ? urgency : null,
      profileId: status === 'open_vacancy' ? null : profileId || null,
      collaboratorName:
        status === 'open_vacancy'
          ? null
          : (collaboratorName.trim() || selectedProfile?.name || null),
      collaboratorPhone: status === 'open_vacancy' ? null : collaboratorPhone.trim() || null,
      collaboratorEmail: status === 'open_vacancy' ? null : collaboratorEmail.trim() || null,
      // Só envia PIN se explicitamente digitado pelo gestor para nunca limpar PIN existente
      collaboratorPin:
        status !== 'open_vacancy' && collaboratorPin.trim() ? collaboratorPin.trim() : undefined,
      regime,
      weeklyLegalHours,
      legalDailyMinutes: useCustomLegalDaily ? customLegalDailyMinutes : null,
      legalStartTime: legalStartTime || null,
      legalEndTime: legalEndTime || null,
      contractualStartTime,
      contractualEndTime,
      breakMinutes: livePreview.breakDailyMinutes,
      breaks: breaks.length > 0 ? breaks : undefined,
      workDays: regime === 'custom' ? workDays : undefined,
      baseSalary: Math.max(0, Number(baseSalary) || 0),
      monthlyDivisor,
      overtimeRateWeekday,
      overtimeRateHoliday,
      estimatedDsrPercent: includeDsrReflex ? 0.1667 : 0,
      isLeadership,
      criticalRoleGroup: isLeadership ? 'store_leadership' : null,
      checklistIds,
      reliefPartnerSlotIds,
      notes: notes.trim()
    });
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 backdrop-blur-sm p-3 sm:p-5 overflow-y-auto">
      <div className="relative w-full max-w-4xl bg-white dark:bg-[#111b21] border border-slate-200 dark:border-white/10 rounded-3xl shadow-2xl overflow-hidden my-auto max-h-[92vh] flex flex-col">
        {/* Header */}
        <div className="px-6 py-4 border-b border-slate-200 dark:border-white/10 flex items-center justify-between bg-gradient-to-r from-indigo-500/10 via-transparent to-emerald-500/10 shrink-0">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-2xl bg-indigo-500/15 border border-indigo-500/30 flex items-center justify-center text-indigo-600 dark:text-indigo-400">
              <Briefcase size={20} />
            </div>
            <div>
              <h3 className="text-base sm:text-lg font-bold text-slate-900 dark:text-white">
                {initialSlot?.id
                  ? `Editar Posto #${slotCode} — ${roleTitle || 'Posição Operacional'}`
                  : 'Novo Posto Operacional / Vaga no Quadro'}
              </h3>
              <p className="text-xs text-slate-500 dark:text-[#8696a0]">
                Separação automática entre Jornada Normal Legal (CLT/5x2) e Jornada Contratual Praticada + Horas Extras
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-xl text-slate-400 hover:text-slate-700 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-white/5 transition-colors"
          >
            <X size={20} />
          </button>
        </div>

        {/* Body */}
        <form onSubmit={handleSubmit} className="overflow-y-auto p-6 space-y-6 flex-1">
          {formError && (
            <div className="p-3.5 rounded-2xl bg-rose-500/10 border border-rose-500/30 text-rose-600 dark:text-rose-300 text-xs font-medium flex items-center gap-2.5">
              <AlertTriangle size={16} className="shrink-0" />
              <span>{formError}</span>
            </div>
          )}

          {/* Status Selector */}
          <div className="space-y-2">
            <label className="block text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-[#8696a0]">
              Situação da Posição no Quadro
            </label>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
              {[
                {
                  key: 'hired' as const,
                  label: 'Contratado Ativo',
                  desc: 'Colaborador vinculado',
                  icon: UserCheck,
                  activeCls: 'border-emerald-500 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                },
                {
                  key: 'open_vacancy' as const,
                  label: 'Vaga em Aberto',
                  desc: 'Precisa contratar',
                  icon: UserPlus,
                  activeCls: 'border-rose-500 bg-rose-500/10 text-rose-700 dark:text-rose-300'
                },
                {
                  key: 'on_leave' as const,
                  label: 'Afastado / Férias',
                  desc: 'Licença temporária',
                  icon: Clock,
                  activeCls: 'border-amber-500 bg-amber-500/10 text-amber-700 dark:text-amber-300'
                },
                {
                  key: 'inactive' as const,
                  label: 'Posto Inativo',
                  desc: 'Fora do quadro ideal',
                  icon: Shield,
                  activeCls: 'border-slate-500 bg-slate-500/10 text-slate-700 dark:text-slate-300'
                }
              ].map((opt) => {
                const Icon = opt.icon;
                const isSelected = status === opt.key;
                return (
                  <button
                    key={opt.key}
                    type="button"
                    onClick={() => setStatus(opt.key)}
                    className={`p-3 rounded-2xl border text-left transition-all ${
                      isSelected
                        ? opt.activeCls
                        : 'border-slate-200 dark:border-white/10 bg-slate-50/70 dark:bg-[#182229]/60 text-slate-600 dark:text-slate-300 hover:border-indigo-400/50'
                    }`}
                  >
                    <div className="flex items-center gap-2 font-bold text-xs">
                      <Icon size={15} />
                      <span>{opt.label}</span>
                    </div>
                    <span className="block text-[11px] opacity-75 mt-0.5">{opt.desc}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Position & Sector */}
          <div className="grid grid-cols-1 sm:grid-cols-12 gap-4">
            <div className="sm:col-span-2">
              <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">
                Código #
              </label>
              <input
                type="text"
                value={slotCode}
                onChange={(e) => setSlotCode(e.target.value)}
                placeholder="01"
                className="w-full px-3 py-2.5 rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#182229] text-sm font-mono font-bold text-slate-900 dark:text-white"
              />
            </div>

            <div className="sm:col-span-4">
              <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">
                Setor Operacional *
              </label>
              <select
                value={sectorId}
                onChange={(e) => setSectorId(e.target.value)}
                className="w-full px-3 py-2.5 rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#182229] text-sm text-slate-900 dark:text-white"
              >
                <option value="">Selecione o setor...</option>
                {sectors.map((sec) => (
                  <option key={sec.id} value={sec.id}>
                    {sec.name}
                  </option>
                ))}
              </select>
            </div>

            <div className="sm:col-span-3">
              <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">
                Modelo de Cargo (Opcional)
              </label>
              <select
                value={cargoId}
                onChange={(e) => handleSelectCargo(e.target.value)}
                className="w-full px-3 py-2.5 rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#182229] text-sm text-slate-900 dark:text-white"
              >
                <option value="">Personalizado / Novo...</option>
                {cargos.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>

            <div className="sm:col-span-3">
              <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">
                Título da Função / Cargo *
              </label>
              <input
                type="text"
                value={roleTitle}
                onChange={(e) => setRoleTitle(e.target.value)}
                placeholder="Ex: Chapeiro, Maitre..."
                className="w-full px-3 py-2.5 rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#182229] text-sm text-slate-900 dark:text-white"
              />
            </div>
          </div>

          {/* Collaborator vs Open Vacancy Box */}
          {status === 'open_vacancy' ? (
            <div className="p-4 rounded-2xl bg-rose-500/5 border border-rose-500/25 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <AlertTriangle size={18} className="text-rose-500 shrink-0" />
                  <div>
                    <h4 className="text-xs font-bold text-rose-700 dark:text-rose-300 uppercase">
                      Vaga em Aberto no Mapa Mental & Roadmap de Contratação
                    </h4>
                    <p className="text-xs text-slate-600 dark:text-[#8696a0]">
                      Mesmo sem colaborador contratado ainda, o cargo, turno, orçamento salarial e checklists desta função já ficam estruturados.
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-1.5">
                  {(['urgent', 'high', 'normal'] as VacancyUrgency[]).map((urg) => (
                    <button
                      key={urg}
                      type="button"
                      onClick={() => setUrgency(urg)}
                      className={`px-3 py-1.5 rounded-xl text-xs font-bold border transition-all ${
                        urgency === urg
                          ? urg === 'urgent'
                            ? 'bg-rose-600 text-white border-rose-600'
                            : urg === 'high'
                              ? 'bg-amber-500 text-white border-amber-500'
                              : 'bg-indigo-600 text-white border-indigo-600'
                          : 'bg-white/60 dark:bg-[#182229] border-slate-200 dark:border-white/10 text-slate-600 dark:text-slate-300'
                      }`}
                    >
                      {urg === 'urgent' ? '🚨 Urgente' : urg === 'high' ? '⚡ Alta' : 'Normal'}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          ) : (
            <div className="p-4 rounded-2xl bg-slate-50 dark:bg-[#182229]/70 border border-slate-200 dark:border-white/10 space-y-4">
              <div className="flex items-center justify-between flex-wrap gap-2">
                <span className="text-xs font-bold uppercase tracking-wider text-slate-600 dark:text-slate-300 flex items-center gap-1.5">
                  <UserCheck size={15} className="text-emerald-500" />
                  Colaborador Vinculado (Reaproveita Cadastro, Acesso & PIN do Totem)
                </span>
                {selectedProfile?.hasChatLogin && (
                  <span className="text-[11px] px-2.5 py-0.5 rounded-full bg-indigo-500/15 text-indigo-600 dark:text-indigo-300 border border-indigo-500/30 font-semibold">
                    Login Chat Ativo ({selectedProfile.chatRole || 'agent'}) • Intacto
                  </span>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-500 dark:text-[#8696a0] mb-1">
                    Selecionar Colaborador Cadastrado
                  </label>
                  <select
                    value={profileId}
                    onChange={(e) => handleSelectProfile(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-white/10 bg-white dark:bg-[#111b21] text-sm text-slate-900 dark:text-white"
                  >
                    <option value="">+ Criar novo cadastro pelo nome abaixo...</option>
                    {profiles.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name} {p.pin ? `(PIN: ${p.pin})` : ''}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-500 dark:text-[#8696a0] mb-1">
                    Nome do Colaborador *
                  </label>
                  <input
                    type="text"
                    value={collaboratorName}
                    onChange={(e) => setCollaboratorName(e.target.value)}
                    placeholder="Ex: Julinha, Ivanete..."
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-white/10 bg-white dark:bg-[#111b21] text-sm text-slate-900 dark:text-white"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-500 dark:text-[#8696a0] mb-1">
                    Telefone / WhatsApp
                  </label>
                  <input
                    type="text"
                    value={collaboratorPhone}
                    onChange={(e) => setCollaboratorPhone(e.target.value)}
                    placeholder="(11) 99999-9999"
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-white/10 bg-white dark:bg-[#111b21] text-sm text-slate-900 dark:text-white"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-500 dark:text-[#8696a0] mb-1 flex items-center gap-1">
                    <KeyRound size={12} />
                    PIN do Totem (5 dígitos — deixe vazio p/ preservar atual)
                  </label>
                  <input
                    type="text"
                    maxLength={5}
                    value={collaboratorPin}
                    onChange={(e) => setCollaboratorPin(e.target.value.replace(/\D/g, '').slice(0, 5))}
                    placeholder={
                      selectedProfile?.pin
                        ? `PIN atual preservado (${selectedProfile.pin})`
                        : initialSlot?.collaboratorPin
                          ? `PIN atual preservado (${initialSlot.collaboratorPin})`
                          : 'Gerar / manter automático'
                    }
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-white/10 bg-white dark:bg-[#111b21] text-sm font-mono text-slate-900 dark:text-white"
                  />
                </div>
              </div>
            </div>
          )}

          {/* Leadership Flag */}
          <label className="flex items-center justify-between p-3.5 rounded-2xl border border-slate-200 dark:border-white/10 bg-slate-50/50 dark:bg-[#182229]/40 cursor-pointer">
            <div className="flex items-center gap-2.5">
              <Crown size={17} className={isLeadership ? 'text-amber-500' : 'text-slate-400'} />
              <div>
                <span className="text-xs font-bold text-slate-800 dark:text-white block">
                  Cargo de Liderança / Gestão Crítica (ex: Gerente & Sub Gerente)
                </span>
                <span className="text-[11px] text-slate-500 dark:text-[#8696a0]">
                  A auditoria e o simulador 5x2 impedem folgas simultâneas entre lideranças no mesmo dia.
                </span>
              </div>
            </div>
            <input
              type="checkbox"
              checked={isLeadership}
              onChange={(e) => setIsLeadership(e.target.checked)}
              className="w-4 h-4 rounded accent-indigo-600"
            />
          </label>

          {/* Scale Regime & Legal Normal vs Contractual Practiced */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {/* Left: Legal CLT */}
            <div className="p-4 rounded-2xl border border-indigo-500/25 bg-indigo-500/5 space-y-3.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold uppercase tracking-wider text-indigo-700 dark:text-indigo-300 flex items-center gap-1.5">
                  <Shield size={15} />
                  1. Regime & Horário Normal Legal (CLT)
                </span>
                <span className="text-xs font-mono font-bold text-indigo-600 dark:text-indigo-300">
                  {livePreview.formattedLegalDaily}/dia
                </span>
              </div>

              <div className="grid grid-cols-4 gap-1.5">
                {(
                  [
                    { key: '5x2', label: '5x2', sub: '2 folgas/sem' },
                    { key: '6x1', label: '6x1', sub: '1 folga/sem' },
                    { key: '12x36', label: '12x36', sub: 'Dia sim/não' },
                    { key: 'custom', label: 'Custom', sub: 'Dias fixos' }
                  ] as const
                ).map((r) => (
                  <button
                    key={r.key}
                    type="button"
                    onClick={() => setRegime(r.key)}
                    className={`py-2 px-2 rounded-xl border text-center transition-all ${
                      regime === r.key
                        ? 'bg-indigo-600 text-white border-indigo-600 shadow-sm'
                        : 'bg-white dark:bg-[#182229] border-slate-200 dark:border-white/10 text-slate-700 dark:text-slate-300'
                    }`}
                  >
                    <span className="block text-xs font-bold">{r.label}</span>
                    <span className="block text-[10px] opacity-80">{r.sub}</span>
                  </button>
                ))}
              </div>

              {regime === 'custom' && (
                <div className="flex flex-wrap gap-1.5 pt-1">
                  {WEEKDAY_OPTIONS.map((d) => (
                    <button
                      key={d.key}
                      type="button"
                      onClick={() => handleToggleWeekday(d.key)}
                      className={`px-2.5 py-1 rounded-lg text-xs font-bold border ${
                        workDays.includes(d.key)
                          ? 'bg-indigo-600 text-white border-indigo-600'
                          : 'bg-white dark:bg-[#182229] border-slate-200 dark:border-white/10 text-slate-500'
                      }`}
                    >
                      {d.label}
                    </button>
                  ))}
                </div>
              )}

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
                    Carga Semanal Legal (h)
                  </label>
                  <select
                    value={weeklyLegalHours}
                    onChange={(e) => {
                      const nextW = Number(e.target.value);
                      setWeeklyLegalHours(nextW);
                      setMonthlyDivisor(Math.round(nextW * 5));
                    }}
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-white/10 bg-white dark:bg-[#182229] text-xs font-semibold text-slate-900 dark:text-white"
                  >
                    <option value={42}>42h semanais (8h24m/dia • Lei 5x2 Dez/2026)</option>
                    <option value={40}>40h semanais (8h00/dia • Meta Dez/2027)</option>
                    <option value={44}>44h semanais (8h48m/dia • Legado / CCT)</option>
                    <option value={36}>36h semanais</option>
                    <option value={30}>30h semanais</option>
                  </select>
                </div>

                <div>
                  <label className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
                    <input
                      type="checkbox"
                      checked={useCustomLegalDaily}
                      onChange={(e) => setUseCustomLegalDaily(e.target.checked)}
                      className="rounded accent-indigo-600"
                    />
                    Limite Diário Fixo (min)
                  </label>
                  <input
                    type="number"
                    min={60}
                    max={720}
                    disabled={!useCustomLegalDaily}
                    value={useCustomLegalDaily ? customLegalDailyMinutes : livePreview.legalDailyMinutes}
                    onChange={(e) => setCustomLegalDailyMinutes(Number(e.target.value))}
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-white/10 bg-white dark:bg-[#182229] text-xs font-mono text-slate-900 dark:text-white disabled:opacity-60"
                  />
                </div>
              </div>
            </div>

            {/* Right: Contractual / Practiced */}
            <div className="p-4 rounded-2xl border border-amber-500/25 bg-amber-500/5 space-y-3.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold uppercase tracking-wider text-amber-700 dark:text-amber-300 flex items-center gap-1.5">
                  <Clock size={15} />
                  2. Horário Contratual / Praticado Real
                </span>
                <span className="text-xs font-mono font-bold text-amber-700 dark:text-amber-300">
                  {livePreview.formattedNetDaily} líq./dia
                </span>
              </div>

              <div className="grid grid-cols-3 gap-2.5">
                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
                    Entrada
                  </label>
                  <input
                    type="time"
                    value={contractualStartTime}
                    onChange={(e) => setContractualStartTime(e.target.value)}
                    className="w-full px-2.5 py-2 rounded-xl border border-slate-200 dark:border-white/10 bg-white dark:bg-[#182229] text-xs font-mono font-bold text-slate-900 dark:text-white"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
                    Saída
                  </label>
                  <input
                    type="time"
                    value={contractualEndTime}
                    onChange={(e) => setContractualEndTime(e.target.value)}
                    className="w-full px-2.5 py-2 rounded-xl border border-slate-200 dark:border-white/10 bg-white dark:bg-[#182229] text-xs font-mono font-bold text-slate-900 dark:text-white"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
                    Intervalo (min)
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={240}
                    disabled={breaks.length > 0}
                    value={breaks.length > 0 ? livePreview.breakDailyMinutes : breakMinutes}
                    onChange={(e) => setBreakMinutes(Math.max(0, Number(e.target.value)))}
                    className="w-full px-2.5 py-2 rounded-xl border border-slate-200 dark:border-white/10 bg-white dark:bg-[#182229] text-xs font-mono font-bold text-slate-900 dark:text-white disabled:opacity-60"
                  />
                </div>
              </div>

              {/* Multiple breaks optional */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] text-slate-500 dark:text-[#8696a0]">
                    Pausas / Intervalos Detalhados ({breaks.length})
                  </span>
                  <button
                    type="button"
                    onClick={handleAddBreak}
                    className="text-[11px] font-bold text-indigo-600 dark:text-indigo-400 hover:underline flex items-center gap-1"
                  >
                    <Plus size={12} /> Adicionar Pausa
                  </button>
                </div>
                {breaks.map((brk) => (
                  <div key={brk.id} className="flex items-center gap-2">
                    <input
                      type="text"
                      value={brk.title || ''}
                      onChange={(e) =>
                        setBreaks((prev) =>
                          prev.map((item) =>
                            item.id === brk.id ? { ...item, title: e.target.value } : item
                          )
                        )
                      }
                      className="flex-1 px-2 py-1.5 rounded-lg border border-slate-200 dark:border-white/10 bg-white dark:bg-[#182229] text-xs text-slate-900 dark:text-white"
                      placeholder="Almoço"
                    />
                    <input
                      type="time"
                      value={brk.startTime || '14:00'}
                      onChange={(e) =>
                        setBreaks((prev) =>
                          prev.map((item) =>
                            item.id === brk.id ? { ...item, startTime: e.target.value } : item
                          )
                        )
                      }
                      className="px-2 py-1.5 rounded-lg border border-slate-200 dark:border-white/10 bg-white dark:bg-[#182229] text-xs font-mono text-slate-900 dark:text-white"
                    />
                    <input
                      type="time"
                      value={brk.endTime || '15:00'}
                      onChange={(e) =>
                        setBreaks((prev) =>
                          prev.map((item) =>
                            item.id === brk.id ? { ...item, endTime: e.target.value } : item
                          )
                        )
                      }
                      className="px-2 py-1.5 rounded-lg border border-slate-200 dark:border-white/10 bg-white dark:bg-[#182229] text-xs font-mono text-slate-900 dark:text-white"
                    />
                    <button
                      type="button"
                      onClick={() => handleRemoveBreak(brk.id)}
                      className="p-1.5 text-rose-500 hover:bg-rose-500/10 rounded-lg"
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          </div>

          {/* Salary & Financial Parameters */}
          <div className="p-4 rounded-2xl border border-slate-200 dark:border-white/10 bg-slate-50/70 dark:bg-[#182229]/60 space-y-3.5">
            <span className="text-xs font-bold uppercase tracking-wider text-slate-600 dark:text-slate-300 flex items-center gap-1.5">
              <DollarSign size={15} className="text-emerald-500" />
              3. Salário Base & Parâmetros de Cálculo de Hora Extra
            </span>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <div>
                <label className="block text-[11px] font-semibold text-slate-500 dark:text-[#8696a0] mb-1">
                  Salário Base Mensal (R$)
                </label>
                <input
                  type="number"
                  step="0.01"
                  min={0}
                  value={baseSalary}
                  onChange={(e) => setBaseSalary(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-white/10 bg-white dark:bg-[#111b21] text-sm font-bold text-slate-900 dark:text-white"
                />
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-slate-500 dark:text-[#8696a0] mb-1">
                  Divisor Mensal CLT
                </label>
                <select
                  value={monthlyDivisor}
                  onChange={(e) => setMonthlyDivisor(Number(e.target.value))}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-white/10 bg-white dark:bg-[#111b21] text-sm text-slate-900 dark:text-white"
                >
                  <option value={210}>210h (42h/sem • Lei Dez/2026)</option>
                  <option value={200}>200h (40h/sem • Meta 2027)</option>
                  <option value={220}>220h (44h/sem • Legado/CCT)</option>
                  <option value={180}>180h (36h / 12x36)</option>
                  <option value={150}>150h (30h/sem)</option>
                </select>
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-slate-500 dark:text-[#8696a0] mb-1">
                  Adicional HE Dia Útil
                </label>
                <select
                  value={overtimeRateWeekday}
                  onChange={(e) => setOvertimeRateWeekday(Number(e.target.value))}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-white/10 bg-white dark:bg-[#111b21] text-sm text-slate-900 dark:text-white"
                >
                  <option value={1.5}>+50% (1.5x CLT)</option>
                  <option value={1.6}>+60% (1.6x CCT)</option>
                  <option value={1.75}>+75% (1.75x CCT)</option>
                  <option value={2.0}>+100% (2.0x)</option>
                </select>
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-slate-500 dark:text-[#8696a0] mb-1">
                  Reflexo DSR s/ HE
                </label>
                <button
                  type="button"
                  onClick={() => setIncludeDsrReflex((v) => !v)}
                  className={`w-full px-3 py-2 rounded-xl border text-xs font-bold transition-all ${
                    includeDsrReflex
                      ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-700 dark:text-emerald-300'
                      : 'bg-white dark:bg-[#111b21] border-slate-200 dark:border-white/10 text-slate-500'
                  }`}
                >
                  {includeDsrReflex ? 'Ativo (+16,67% DSR)' : 'Sem Reflexo (0%)'}
                </button>
              </div>
            </div>

            {/* Live Overtime, Night Shift & Compensation Preview Banner */}
            <div className="p-3.5 rounded-2xl bg-white dark:bg-[#111b21] border border-slate-200 dark:border-white/10 grid grid-cols-2 sm:grid-cols-6 gap-3">
              <div>
                <span className="block text-[10px] uppercase font-bold text-slate-400">
                  Normal / Dia
                </span>
                <span className="text-sm font-bold text-slate-800 dark:text-white">
                  {livePreview.formattedNormalDaily}
                </span>
              </div>
              <div>
                <span className="block text-[10px] uppercase font-bold text-slate-400">
                  Hora Extra / Dia
                </span>
                <span
                  className={`text-sm font-black ${
                    livePreview.overtimeDailyMinutes > 0
                      ? 'text-amber-600 dark:text-amber-400'
                      : 'text-emerald-600 dark:text-emerald-400'
                  }`}
                >
                  {livePreview.overtimeDailyMinutes > 0
                    ? `+${livePreview.formattedOvertimeDaily}`
                    : '0h (Regular)'}
                </span>
              </div>
              <div>
                <span className="block text-[10px] uppercase font-bold text-slate-400">
                  HE Projetada / Mês
                </span>
                <span className="text-sm font-bold text-slate-800 dark:text-white">
                  {livePreview.monthlyOvertimeHours}h
                </span>
              </div>
              <div>
                <span className="block text-[10px] uppercase font-bold text-slate-400">
                  Custo HE / Mês
                </span>
                <span className="text-sm font-bold text-amber-600 dark:text-amber-400">
                  {formatBRL(livePreview.monthlyOvertimeValue)}
                </span>
              </div>
              <div>
                <span className="block text-[10px] uppercase font-bold text-slate-400">
                  Noturno (22h–05h)
                </span>
                <span className="text-sm font-bold text-indigo-600 dark:text-indigo-400 flex items-center gap-1">
                  {livePreview.nightClockDailyMinutes > 0 ? (
                    <>
                      <Moon size={12} />
                      {livePreview.baseSalary > 0
                        ? formatBRL(livePreview.monthlyNightShiftAllowanceValue)
                        : `${livePreview.formattedNightClockDaily}/d`}
                    </>
                  ) : (
                    '0h'
                  )}
                </span>
              </div>
              <div>
                <span className="block text-[10px] uppercase font-bold text-slate-400">
                  Total Estimado
                </span>
                <span className="text-sm font-black text-emerald-600 dark:text-emerald-400">
                  {formatBRL(livePreview.totalEstimatedMonthlyCompensationWithNight)}
                </span>
              </div>
            </div>

            {livePreview.suppressedBreakDailyMinutes > 0 && (
              <div className="p-2.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-[11px] text-rose-700 dark:text-rose-300 font-semibold flex items-center gap-2">
                <AlertTriangle size={14} className="shrink-0" />
                <span>
                  Atenção Intrajornada (Art. 71 §4º CLT): jornada líquida superior a 6h exige mínimo de {livePreview.minRequiredBreakMinutes} min de intervalo ({livePreview.suppressedBreakDailyMinutes} min suprimidos).
                </span>
              </div>
            )}
          </div>

          {/* Linked Checklists & Relief Partners */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="p-4 rounded-2xl border border-slate-200 dark:border-white/10 bg-slate-50/50 dark:bg-[#182229]/40 space-y-2.5">
              <span className="text-xs font-bold uppercase tracking-wider text-slate-600 dark:text-slate-300 flex items-center gap-1.5">
                <ClipboardList size={14} className="text-indigo-500" />
                Checklists Operacionais da Função ({checklistIds.length})
              </span>
              <div className="max-h-36 overflow-y-auto space-y-1.5 pr-1">
                {checklists.length === 0 ? (
                  <p className="text-xs text-slate-400 italic">
                    Nenhuma rotina de checklist cadastrada ainda.
                  </p>
                ) : (
                  checklists.map((chk) => {
                    const checked = checklistIds.includes(chk.id);
                    return (
                      <label
                        key={chk.id}
                        className={`flex items-center justify-between p-2 rounded-xl border text-xs cursor-pointer transition-colors ${
                          checked
                            ? 'bg-indigo-500/10 border-indigo-500/40 text-indigo-800 dark:text-indigo-200'
                            : 'bg-white dark:bg-[#111b21] border-slate-200 dark:border-white/5 text-slate-700 dark:text-slate-300'
                        }`}
                      >
                        <span className="truncate font-medium">{chk.title}</span>
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => handleToggleChecklist(chk.id)}
                          className="rounded accent-indigo-600 ml-2"
                        />
                      </label>
                    );
                  })
                )}
              </div>
            </div>

            <div className="p-4 rounded-2xl border border-slate-200 dark:border-white/10 bg-slate-50/50 dark:bg-[#182229]/40 space-y-2.5">
              <span className="text-xs font-bold uppercase tracking-wider text-slate-600 dark:text-slate-300 flex items-center gap-1.5">
                <Calculator size={14} className="text-emerald-500" />
                Parceiros Preferenciais de Cobertura 5x2 ({reliefPartnerSlotIds.length})
              </span>
              <div className="max-h-36 overflow-y-auto space-y-1.5 pr-1">
                {sameSectorPartners.length === 0 ? (
                  <p className="text-xs text-slate-400 italic">
                    Nenhum outro posto ativo neste setor para pareamento direto.
                  </p>
                ) : (
                  sameSectorPartners.map((partner) => {
                    const checked = reliefPartnerSlotIds.includes(partner.id);
                    return (
                      <label
                        key={partner.id}
                        className={`flex items-center justify-between p-2 rounded-xl border text-xs cursor-pointer transition-colors ${
                          checked
                            ? 'bg-emerald-500/10 border-emerald-500/40 text-emerald-800 dark:text-emerald-200'
                            : 'bg-white dark:bg-[#111b21] border-slate-200 dark:border-white/5 text-slate-700 dark:text-slate-300'
                        }`}
                      >
                        <span className="truncate font-medium">
                          #{partner.slotCode} {partner.roleTitle}{' '}
                          {partner.collaboratorName ? `(${partner.collaboratorName})` : '(Vaga)'}
                        </span>
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => handleTogglePartner(partner.id)}
                          className="rounded accent-emerald-600 ml-2"
                        />
                      </label>
                    );
                  })
                )}
              </div>
            </div>
          </div>

          {/* Notes */}
          <div>
            <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">
              Observações Operacionais / Acordo de Jornada
            </label>
            <input
              type="text"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Ex: Cobertura prioritária da praça da chapa no fechamento..."
              className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#182229] text-xs text-slate-900 dark:text-white"
            />
          </div>

          {/* Footer */}
          <div className="pt-3 border-t border-slate-200 dark:border-white/10 flex flex-wrap items-center justify-between gap-3">
            {initialSlot?.id && onDelete ? (
              <button
                type="button"
                disabled={saving}
                onClick={() => onDelete(initialSlot.id!)}
                className="px-4 py-2.5 rounded-xl border border-rose-500/30 bg-rose-500/10 text-rose-600 dark:text-rose-400 text-xs font-bold hover:bg-rose-500/20 transition-colors flex items-center gap-1.5"
              >
                <Trash2 size={14} />
                Remover Posto do Quadro
              </button>
            ) : (
              <div />
            )}

            <div className="flex items-center gap-2.5">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2.5 rounded-xl border border-slate-200 dark:border-white/10 text-xs font-bold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-white/5"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={saving}
                className="px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold shadow-lg shadow-indigo-600/25 transition-all flex items-center gap-2 disabled:opacity-60"
              >
                {saving ? <RefreshCw size={14} className="animate-spin" /> : <Check size={14} />}
                {initialSlot?.id ? 'Salvar Alterações' : 'Adicionar ao Quadro'}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
};

export default HrSlotEditorModal;
