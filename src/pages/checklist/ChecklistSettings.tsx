import React, { useState, useEffect, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { supabase, masterSupabase } from '../../services/supabase';
import { useChatStore } from '../../store/chatStore';
import { useGlobalViewMode } from '../../utils/viewModePreference';
import {
  calculateWorkforceSlotHoursAndCost,
  formatDurationMinutes
} from '../../utils/hrWorkforceEngine.mjs';
import type { WorkScaleRegime } from '../../types/hrWorkforce';
import { 
  Building2, 
  MapPin, 
  Clock, 
  Plus, 
  Edit2, 
  Trash2, 
  ChevronRight, 
  ArrowRight,
  Check, 
  X, 
  Search, 
  Shield, 
  KeyRound, 
  Sparkles, 
  CheckCircle2, 
  AlertTriangle,
  Briefcase,
  Calendar,
  HelpCircle,
  Calculator,
  UserPlus,
  LayoutGrid,
  List,
  Power,
  ToggleLeft,
  ToggleRight,
  Users,
  UserCheck,
  PauseCircle,
  PlayCircle,
  Pause,
  Play
} from 'lucide-react';

interface Unit {
  id: string;
  name: string;
  cep: string;
  street: string;
  neighborhood: string;
  city: string;
  state: string;
  number: string;
  complement: string;
  timezone: string;
  is_active: boolean;
  latitude: number | null;
  longitude: number | null;
  radius_meters: number;
  require_geolocation: boolean;
  require_schedule_limits: boolean;
  max_lead_minutes: number;
  max_lag_minutes: number;
}

interface Sector {
  id: string;
  unit_id: string;
  name: string;
  description: string;
}

interface Profile {
  id: string;
  email: string;
  name: string;
  phone: string;
  pin: string;
  role: 'super_admin' | 'company_admin' | 'manager' | 'operator';
  is_active: boolean;
  unit_permissions?: string[];
  sector_permissions?: string[];
  cargo_id?: string | null;
}

interface CargoBreak {
  id: string;
  title: string;
  start_time: string;
  end_time: string;
}

interface Cargo {
  id: string;
  tenant_id: string;
  sector_id?: string | null;
  name: string;
  start_time: string;
  end_time: string;
  break_start_time?: string | null;
  break_end_time?: string | null;
  shift_period?: 'cafe' | 'almoco' | 'jantar' | 'custom' | 'inactive' | null;
  shifts?: string[];
  breaks?: CargoBreak[];
  work_days: string[];
  salary?: number | null;
  is_active?: boolean;
  scale_regime?: WorkScaleRegime | null;
  legal_weekly_hours?: number | null;
  legal_daily_minutes?: number | null;
  monthly_divisor?: number | null;
  overtime_rate_weekday?: number | null;
  overtime_rate_holiday?: number | null;
  target_headcount?: number | null;
  created_at?: string;
  updated_at?: string;
}

const DAYS_OF_WEEK = [
  { key: 'seg', label: 'Segunda-feira', short: 'Seg' },
  { key: 'ter', label: 'Terça-feira', short: 'Ter' },
  { key: 'qua', label: 'Quarta-feira', short: 'Qua' },
  { key: 'qui', label: 'Quinta-feira', short: 'Qui' },
  { key: 'sex', label: 'Sexta-feira', short: 'Sex' },
  { key: 'sab', label: 'Sábado', short: 'Sáb' },
  { key: 'dom', label: 'Domingo', short: 'Dom' }
];

const VALID_SCALE_REGIMES: WorkScaleRegime[] = ['5x2', '6x1', '12x36', 'custom'];

const normalizeScaleRegime = (raw?: string | null): WorkScaleRegime =>
  raw && (VALID_SCALE_REGIMES as string[]).includes(raw) ? (raw as WorkScaleRegime) : '5x2';

const getScaleRegimeLabel = (regime?: WorkScaleRegime | null): string => {
  const norm = normalizeScaleRegime(regime);
  if (norm === '5x2') return '5x2 (2 folgas/sem)';
  if (norm === '6x1') return '6x1 (1 folga/sem)';
  if (norm === '12x36') return '12x36 (Plantão)';
  return 'Personalizada';
};

const getDefaultLegalWeeklyHoursForRegime = (regime?: WorkScaleRegime | null): number => {
  const norm = normalizeScaleRegime(regime);
  if (norm === '5x2' || norm === '12x36') return 42;
  return 44;
};

const computeDefaultLegalDailyMinutes = (
  regime: WorkScaleRegime,
  weeklyHours?: number | null,
  workDaysCount = 5
): number => {
  const defaultWeekly = getDefaultLegalWeeklyHoursForRegime(regime);
  const safeWeekly = Number(weeklyHours) > 0 ? Number(weeklyHours) : defaultWeekly;
  if (regime === '5x2') return Math.round((safeWeekly * 60) / 5);
  if (regime === '6x1') return Math.round((safeWeekly * 60) / 6);
  if (regime === '12x36') return 660;
  const days = Math.min(7, Math.max(1, Number(workDaysCount) || 5));
  return Math.round((safeWeekly * 60) / days);
};

const computeDefaultMonthlyDivisor = (
  regime: WorkScaleRegime,
  weeklyHours?: number | null
): number => {
  if (regime === '12x36') return 210;
  const defaultWeekly = getDefaultLegalWeeklyHoursForRegime(regime);
  const safeWeekly = Number(weeklyHours) > 0 ? Number(weeklyHours) : defaultWeekly;
  return Math.round(safeWeekly * 5);
};

const isSyntheticSharedProfile = (name?: string | null): boolean =>
  /^equipe\s+geral/i.test(String(name || '').trim());

const calculateCargoHours = (cargo: Partial<Cargo>) => {
  const regime = normalizeScaleRegime(cargo.scale_regime);
  const defaultWeekly = getDefaultLegalWeeklyHoursForRegime(regime);
  const legalWeeklyHours =
    cargo.legal_weekly_hours && Number(cargo.legal_weekly_hours) > 0
      ? Number(cargo.legal_weekly_hours)
      : defaultWeekly;
  const resolvedMonthlyDivisor =
    cargo.monthly_divisor && Number(cargo.monthly_divisor) > 0
      ? Number(cargo.monthly_divisor)
      : computeDefaultMonthlyDivisor(regime, legalWeeklyHours);

  if (!cargo.start_time || !cargo.end_time) {
    return {
      regime,
      regimeLabel: getScaleRegimeLabel(regime),
      workDaysPerWeek: regime === '6x1' ? 6 : regime === '12x36' ? 3.5 : 5,
      offDaysPerWeek: regime === '6x1' ? 1 : regime === '12x36' ? 3.5 : 2,
      expectedWorkDaysPerMonth: 0,
      legalWeeklyHours,
      legalDailyMinutes: 0,
      normalDailyMinutes: 0,
      overtimeDailyMinutes: 0,
      formattedLegalDaily: '0h',
      formattedNormalDaily: '0h',
      formattedOvertimeDaily: '0h',
      formattedBreakDaily: '0h',
      formattedMonthlyNormal: '0h',
      formattedMonthlyOvertime: '0h',
      dailyHours: 0,
      weeklyHours: 0,
      monthlyHours: 0,
      monthlyNormalHours: 0,
      monthlyOvertimeHours: 0,
      formattedDaily: '0h',
      formattedWeekly: '0h',
      formattedMonthly: '0h',
      dailyDeltaText: '',
      weeklyDeltaText: '',
      monthlyDeltaText: '',
      dailyIsOvertime: false,
      weeklyIsOvertime: false,
      monthlyIsOvertime: false,
      salary: 0,
      monthlyDivisor: resolvedMonthlyDivisor,
      hourlyRate: 0,
      overtimeHourlyRate: 0,
      overtimeRateWeekday: 1.5,
      dailyOvertimeCost: 0,
      monthlyOvertimeCost: 0,
      totalEstimatedSalary: 0
    };
  }

  const calc = calculateWorkforceSlotHoursAndCost({
    regime,
    weeklyLegalHours: legalWeeklyHours,
    legalDailyMinutes:
      cargo.legal_daily_minutes && Number(cargo.legal_daily_minutes) > 0
        ? Number(cargo.legal_daily_minutes)
        : computeDefaultLegalDailyMinutes(
            regime,
            legalWeeklyHours,
            Array.isArray(cargo.work_days) ? cargo.work_days.length : 5
          ),
    contractualStartTime: cargo.start_time,
    contractualEndTime: cargo.end_time,
    breaks: (cargo.breaks || []) as any,
    breakStartTime: cargo.break_start_time || null,
    breakEndTime: cargo.break_end_time || null,
    workDays: (cargo.work_days || []) as any,
    baseSalary: cargo.salary ? Number(cargo.salary) : 0,
    monthlyDivisor: resolvedMonthlyDivisor,
    overtimeRateWeekday:
      cargo.overtime_rate_weekday && Number(cargo.overtime_rate_weekday) > 0
        ? Number(cargo.overtime_rate_weekday)
        : 1.5,
    overtimeRateHoliday:
      cargo.overtime_rate_holiday && Number(cargo.overtime_rate_holiday) > 0
        ? Number(cargo.overtime_rate_holiday)
        : 2.0
  });

  const dailyIsOvertime = calc.overtimeDailyMinutes > 1;
  const dailyIsUndertime = calc.undertimeDailyMinutes > 1;
  const dailyDeltaText = dailyIsOvertime
    ? `+${calc.formattedOvertimeDaily} HE/dia`
    : dailyIsUndertime
      ? `-${formatDurationMinutes(calc.undertimeDailyMinutes)} Dev.`
      : `Normal (${calc.formattedLegalDaily})`;

  const weeklyIsOvertime = calc.weeklyOvertimeMinutes > 1;
  const weeklyUndertimeMins = Math.max(0, calc.weeklyLegalHours * 60 - calc.weeklyNetMinutes);
  const weeklyIsUndertime = !weeklyIsOvertime && weeklyUndertimeMins > 1;
  const weeklyDeltaText = weeklyIsOvertime
    ? `+${formatDurationMinutes(calc.weeklyOvertimeMinutes)} HE/sem`
    : weeklyIsUndertime
      ? `-${formatDurationMinutes(weeklyUndertimeMins)} Dev.`
      : `CLT (${calc.weeklyLegalHours}h)`;

  const monthlyIsOvertime = calc.monthlyOvertimeMinutes > 1;
  const monthlyDeltaText = monthlyIsOvertime
    ? `+${formatDurationMinutes(calc.monthlyOvertimeMinutes)} HE/mês`
    : `Normal (${formatDurationMinutes(calc.monthlyNormalMinutes)})`;

  return {
    regime: calc.regime,
    regimeLabel: getScaleRegimeLabel(calc.regime),
    workDaysPerWeek: calc.workDaysPerWeek,
    offDaysPerWeek: calc.offDaysPerWeek,
    expectedWorkDaysPerMonth: calc.expectedWorkDaysPerMonth,
    legalWeeklyHours: calc.weeklyLegalHours,
    legalDailyMinutes: calc.legalDailyMinutes,
    normalDailyMinutes: calc.normalDailyMinutes,
    overtimeDailyMinutes: calc.overtimeDailyMinutes,
    formattedLegalDaily: calc.formattedLegalDaily,
    formattedNormalDaily: calc.formattedNormalDaily,
    formattedOvertimeDaily: calc.formattedOvertimeDaily,
    formattedBreakDaily: calc.formattedBreakDaily,
    formattedMonthlyNormal: formatDurationMinutes(calc.monthlyNormalMinutes),
    formattedMonthlyOvertime: formatDurationMinutes(calc.monthlyOvertimeMinutes),
    dailyHours: calc.netDailyHours,
    weeklyHours: calc.weeklyNetHours,
    monthlyHours: calc.monthlyNetHours,
    monthlyNormalHours: calc.monthlyNormalHours,
    monthlyOvertimeHours: calc.monthlyOvertimeHours,
    formattedDaily: calc.formattedNetDaily,
    formattedWeekly: formatDurationMinutes(calc.weeklyNetMinutes),
    formattedMonthly: formatDurationMinutes(calc.monthlyNetMinutes),
    dailyDeltaText,
    weeklyDeltaText,
    monthlyDeltaText,
    dailyIsOvertime,
    weeklyIsOvertime,
    monthlyIsOvertime,
    salary: calc.baseSalary,
    monthlyDivisor: calc.monthlyDivisor,
    hourlyRate: calc.hourlyNormalRate,
    overtimeHourlyRate: calc.hourlyOvertimeRate,
    overtimeRateWeekday: calc.overtimeRateWeekday,
    dailyOvertimeCost: calc.dailyOvertimeValue,
    monthlyOvertimeCost: calc.monthlyOvertimeValue,
    totalEstimatedSalary: calc.totalEstimatedMonthlyCompensation
  };
};

export default function ChecklistSettings() {
  const navigate = useNavigate();
  const storeTenantId = useChatStore((state) => state.tenantInfo?.id);
  const tenantId = storeTenantId || localStorage.getItem('current_tenant_id') || sessionStorage.getItem('current_tenant_id');
  
  // Estados de Abas
  const [activeTab, setActiveTab] = useState<'units' | 'sectors' | 'users' | 'cargos'>('units');
  
  // Listas de Dados
  const [units, setUnits] = useState<Unit[]>([]);
  const [sectors, setSectors] = useState<Sector[]>([]);
  const [users, setUsers] = useState<Profile[]>([]);
  const [cargos, setCargos] = useState<Cargo[]>([]);
  // Estados de Busca e Filtros de Equipe
  const [userViewMode, handleToggleUserView] = useGlobalViewMode('grid');
  const [userSearchTerm, setUserSearchTerm] = useState('');
  const [userFilterRole, setUserFilterRole] = useState<'all' | 'operators' | 'managers' | 'with_cargo' | 'with_pin'>('all');
  const [userFilterSector, setUserFilterSector] = useState<string>('all');
  const [userFilterShift, setUserFilterShift] = useState<string>('all'); // 'all' | 'cafe' | 'almoco' | 'jantar'

  // Estados de Visualização e Filtros de Cargos
  const [cargoViewMode, handleToggleCargoView] = useGlobalViewMode('grid');
  const [cargoSearchTerm, setCargoSearchTerm] = useState('');
  const [cargoFilterShift, setCargoFilterShift] = useState<'all' | 'cafe' | 'almoco' | 'jantar'>('all');
  const [cargoFilterStatus, setCargoFilterStatus] = useState<'all' | 'active' | 'inactive'>('all');

  const [loading, setLoading] = useState(true);

  // Mapear PINs duplicados na lista de usuários para sinalizar alertas visuais
  const duplicatePins = useMemo(() => {
    const pinCounts: Record<string, number> = {};
    users.forEach(u => {
      if (u.pin) {
        pinCounts[u.pin] = (pinCounts[u.pin] || 0) + 1;
      }
    });
    return new Set(Object.keys(pinCounts).filter(pin => pinCounts[pin] > 1));
  }, [users]);

  // Estados de Formulários / Modais
  const [editingUnit, setEditingUnit] = useState<Partial<Unit> | null>(null);
  const [editingSector, setEditingSector] = useState<Partial<Sector> | null>(null);
  const [editingUser, setEditingUser] = useState<Partial<Profile> | null>(null);
  const [editingCargo, setEditingCargo] = useState<Partial<Cargo> | null>(null);
  const [calculationDetailsCargo, setCalculationDetailsCargo] = useState<Cargo | null>(null);

  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [successMsg, setSuccessMsg] = useState('');

  const getInitials = (name?: string) => {
    if (!name) return 'OP';
    const parts = name.trim().split(' ').filter(Boolean);
    if (parts.length === 1) return parts[0].substring(0, 2).toUpperCase();
    return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
  };

  const getAvatarGradient = (name?: string) => {
    const gradients = [
      'from-indigo-600 to-purple-600 text-white',
      'from-emerald-600 to-teal-600 text-white',
      'from-amber-500 to-orange-600 text-white',
      'from-pink-600 to-rose-600 text-white',
      'from-cyan-600 to-blue-600 text-white',
      'from-violet-600 to-indigo-600 text-white',
    ];
    if (!name) return gradients[0];
    let charSum = 0;
    for (let i = 0; i < name.length; i++) charSum += name.charCodeAt(i);
    return gradients[charSum % gradients.length];
  };

  useEffect(() => {
    if (tenantId) {
      loadData();
    }
  }, [tenantId, storeTenantId]);

  const loadData = async () => {
    setLoading(true);
    setErrorMsg('');
    try {
      // 1. Carregar Unidades
      const { data: unitsData, error: uErr } = await masterSupabase
        .from('units')
        .select('*')
        .eq('tenant_id', tenantId)
        .order('name');
      if (uErr) throw uErr;
      setUnits(unitsData || []);

      // 2. Carregar Setores
      const { data: sectorsData, error: sErr } = await masterSupabase
        .from('sectors')
        .select('*')
        .eq('tenant_id', tenantId)
        .order('name');
      if (sErr) throw sErr;
      setSectors(sectorsData || []);

      // 3. Carregar Cargos com Normalização das Novas Colunas de RH 5x2 & Compatibilidade Legada
      const { data: cargosData, error: cErr } = await masterSupabase
        .from('cargos')
        .select('*')
        .eq('tenant_id', tenantId)
        .order('name');
      if (cErr) throw cErr;

      const normalizedCargos = (cargosData || []).map((c: any) => {
        const localActive = localStorage.getItem(`cargo_active_${c.id}`);
        const isActive =
          c.shift_period === 'inactive'
            ? false
            : c.is_active !== undefined && c.is_active !== null
              ? Boolean(c.is_active)
              : localActive !== null
                ? localActive === 'true'
                : true;
        const regime = normalizeScaleRegime(c.scale_regime);
        const defaultWeekly = getDefaultLegalWeeklyHoursForRegime(regime);
        const legalWeekly =
          c.legal_weekly_hours !== undefined && c.legal_weekly_hours !== null && Number(c.legal_weekly_hours) > 0
            ? Number(c.legal_weekly_hours)
            : defaultWeekly;
        const legalDaily =
          c.legal_daily_minutes !== undefined && c.legal_daily_minutes !== null && Number(c.legal_daily_minutes) > 0
            ? Number(c.legal_daily_minutes)
            : computeDefaultLegalDailyMinutes(regime, legalWeekly, Array.isArray(c.work_days) ? c.work_days.length : 5);
        const monthlyDivisor =
          c.monthly_divisor !== undefined && c.monthly_divisor !== null && Number(c.monthly_divisor) > 0
            ? Number(c.monthly_divisor)
            : computeDefaultMonthlyDivisor(regime, legalWeekly);
        return {
          ...c,
          sector_id: c.sector_id || null,
          is_active: isActive,
          scale_regime: regime,
          legal_weekly_hours: legalWeekly,
          legal_daily_minutes: legalDaily,
          monthly_divisor: monthlyDivisor
        };
      });
      setCargos(normalizedCargos);

      // 4. Carregar Usuários Operacionais diretamente de users_profiles (preservando phone, pin, cargo_id)
      // e filtrar perfis sintéticos "Equipe Geral%" do Totem
      let loadedProfiles: any[] = [];
      const { data: directProfiles, error: dpErr } = await masterSupabase
        .from('users_profiles')
        .select('*')
        .eq('tenant_id', tenantId)
        .order('name');

      if (!dpErr && directProfiles) {
        loadedProfiles = directProfiles;
      } else {
        const { data: fallbackProfiles } = await supabase
          .from('v_checklist_operators')
          .select('*')
          .eq('tenant_id', tenantId)
          .order('name');
        loadedProfiles = fallbackProfiles || [];
      }

      // Filtrar apenas perfis reais ativos, excluindo deletados e perfis sintéticos 'Equipe Geral%'
      const activeProfiles = loadedProfiles.filter(prof => {
        if (prof.is_active === false) return false;
        if (isSyntheticSharedProfile(prof.name)) return false;
        if (localStorage.getItem(`user_deleted_${prof.id}`) === 'true') return false;
        return true;
      });

      // Carrega permissões de cada usuário
      const profilesWithPerms = await Promise.all(activeProfiles.map(async (prof) => {
        const { data: uPerms } = await masterSupabase
          .from('user_unit_permissions')
          .select('unit_id')
          .eq('user_id', prof.id);
        const { data: sPerms } = await masterSupabase
          .from('user_sector_permissions')
          .select('sector_id')
          .eq('user_id', prof.id);

        return {
          ...prof,
          unit_permissions: uPerms?.map((p: any) => p.unit_id) || [],
          sector_permissions: sPerms?.map((p: any) => p.sector_id) || []
        };
      }));

      setUsers(profilesWithPerms);
    } catch (err: any) {
      console.error(err);
      setErrorMsg('Erro ao carregar dados operacionais. Verifique as RLS ou conexão.');
    } finally {
      setLoading(false);
    }
  };

  const showToast = (type: 'success' | 'error', msg: string) => {
    if (type === 'success') {
      setSuccessMsg(msg);
      setTimeout(() => setSuccessMsg(''), 4000);
    } else {
      setErrorMsg(msg);
      setTimeout(() => setErrorMsg(''), 4000);
    }
  };

  // ==========================================
  // AÇÕES DE UNIDADES
  // ==========================================
  
  const handleCepLookup = async (cep: string) => {
    const cleanCep = cep.replace(/\D/g, '');
    if (cleanCep.length !== 8) return;
    
    try {
      const response = await fetch(`https://viacep.com.br/ws/${cleanCep}/json/`);
      const data = await response.json();
      if (!data.erro && editingUnit) {
        setEditingUnit(prev => ({
          ...prev,
          street: data.logradouro || '',
          neighborhood: data.bairro || '',
          city: data.localidade || '',
          state: data.uf || '',
        }));
      }
    } catch (e) {
      console.error('Erro ao buscar CEP:', e);
    }
  };

  const saveUnit = async () => {
    if (!editingUnit?.name || !editingUnit.cep) {
      showToast('error', 'Nome e CEP são campos obrigatórios.');
      return;
    }

    setSaving(true);
    try {
      const payload = {
        tenant_id: tenantId,
        name: editingUnit.name,
        cep: editingUnit.cep,
        street: editingUnit.street || '',
        neighborhood: editingUnit.neighborhood || '',
        city: editingUnit.city || '',
        state: editingUnit.state || '',
        number: editingUnit.number || '',
        complement: editingUnit.complement || '',
        timezone: editingUnit.timezone || 'America/Sao_Paulo',
        is_active: editingUnit.is_active ?? true,
        latitude: editingUnit.latitude || null,
        longitude: editingUnit.longitude || null,
        radius_meters: editingUnit.radius_meters || 150,
        require_geolocation: editingUnit.require_geolocation ?? false,
        require_schedule_limits: editingUnit.require_schedule_limits ?? false,
        max_lead_minutes: editingUnit.max_lead_minutes || 60,
        max_lag_minutes: editingUnit.max_lag_minutes || 60,
      };

      if (editingUnit.id) {
        // Atualizar
        const unitBefore = units.find(u => u.id === editingUnit.id);
        const { error } = await supabase
          .from('units')
          .update(payload)
          .eq('id', editingUnit.id);
        if (error) throw error;
        const unitAfter = { ...unitBefore, ...payload };
        await useChatStore.getState().logOperation('UPDATE', 'units', editingUnit.id, unitBefore || null, unitAfter);
        showToast('success', 'Unidade atualizada com sucesso!');
      } else {
        // Inserir
        const { data, error } = await supabase
          .from('units')
          .insert(payload)
          .select()
          .single();
        if (error) throw error;
        await useChatStore.getState().logOperation('INSERT', 'units', data?.id || 'new-unit', null, data || payload);
        showToast('success', 'Nova unidade cadastrada com sucesso!');
      }

      setEditingUnit(null);
      loadData();
    } catch (err: any) {
      console.error(err);
      showToast('error', `Erro ao salvar unidade: ${err.message}`);
    } finally {
      setSaving(false);
    }
  };

  const deleteUnit = async (id: string) => {
    if (!window.confirm('Atenção: Excluir esta unidade apagará todos os seus setores, agendamentos e execuções vinculadas permanentemente. Deseja continuar?')) return;
    
    try {
      const unitBefore = units.find(u => u.id === id);
      const { error } = await supabase.from('units').delete().eq('id', id);
      if (error) throw error;
      await useChatStore.getState().logOperation('DELETE', 'units', id, unitBefore || null, null);
      showToast('success', 'Unidade removida com sucesso!');
      loadData();
    } catch (err: any) {
      console.error(err);
      showToast('error', `Erro ao deletar unidade: ${err.message}`);
    }
  };

  // ==========================================
  // AÇÕES DE SETORES
  // ==========================================

  const saveSector = async () => {
    if (!editingSector?.name || !editingSector.unit_id) {
      showToast('error', 'Nome e Unidade são obrigatórios.');
      return;
    }

    setSaving(true);
    try {
      const payload = {
        tenant_id: tenantId,
        unit_id: editingSector.unit_id,
        name: editingSector.name,
        description: editingSector.description || '',
      };

      if (editingSector.id) {
        const sectorBefore = sectors.find(s => s.id === editingSector.id);
        const { error } = await supabase
          .from('sectors')
          .update(payload)
          .eq('id', editingSector.id);
        if (error) throw error;
        const sectorAfter = { ...sectorBefore, ...payload };
        await useChatStore.getState().logOperation('UPDATE', 'sectors', editingSector.id, sectorBefore || null, sectorAfter);
        showToast('success', 'Setor operacional atualizado!');
      } else {
        const { data, error } = await supabase
          .from('sectors')
          .insert(payload)
          .select()
          .single();
        if (error) throw error;
        await useChatStore.getState().logOperation('INSERT', 'sectors', data?.id || 'new-sector', null, data || payload);
        showToast('success', 'Setor cadastrado com sucesso!');
      }

      setEditingSector(null);
      loadData();
    } catch (err: any) {
      console.error(err);
      showToast('error', `Erro ao salvar setor: ${err.message}`);
    } finally {
      setSaving(false);
    }
  };

  const deleteSector = async (id: string) => {
    if (!window.confirm('Excluir este setor indisponibilizará checklists associados. Confirmar exclusão?')) return;
    try {
      const sectorBefore = sectors.find(s => s.id === id);
      const { error } = await supabase.from('sectors').delete().eq('id', id);
      if (error) throw error;
      await useChatStore.getState().logOperation('DELETE', 'sectors', id, sectorBefore || null, null);
      showToast('success', 'Setor removido.');
      loadData();
    } catch (err: any) {
      console.error(err);
      showToast('error', `Erro ao deletar: ${err.message}`);
    }
  };

  // ==========================================
  // AÇÕES DE CARGOS
  // ==========================================

  const toggleCargoActive = async (cargo: Cargo, e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    const nextStatus = cargo.is_active === false ? true : false;

    // Atualização otimista local
    setCargos(prev => prev.map(c => c.id === cargo.id ? { ...c, is_active: nextStatus } : c));
    localStorage.setItem(`cargo_active_${cargo.id}`, String(nextStatus));

    try {
      const activeShifts =
        cargo.shifts && cargo.shifts.length > 0
          ? cargo.shifts
          : cargo.shift_period && cargo.shift_period !== 'inactive'
            ? [cargo.shift_period]
            : [];
      const { error } = await masterSupabase
        .from('cargos')
        .update({
          is_active: nextStatus,
          shift_period: nextStatus ? (activeShifts[0] || 'custom') : 'inactive'
        })
        .eq('id', cargo.id)
        .eq('tenant_id', tenantId);

      if (error) console.warn('Aviso ao persistir status do cargo:', error.message);
      showToast('success', `Cargo "${cargo.name}" ${nextStatus ? 'ativado' : 'inativado'} com sucesso!`);
    } catch (err: any) {
      console.warn('Erro ao alternar status do cargo:', err);
    }
  };

  const saveCargo = async () => {
    if (!editingCargo?.name) {
      showToast('error', 'O nome do cargo é obrigatório.');
      return;
    }
    setSaving(true);
    try {
      const activeBreaks = editingCargo.breaks || [];
      const activeShifts =
        editingCargo.shifts ||
        (editingCargo.shift_period && editingCargo.shift_period !== 'inactive'
          ? [editingCargo.shift_period]
          : []);
      const isActive = editingCargo.is_active !== false;
      const scaleRegime = normalizeScaleRegime(editingCargo.scale_regime);
      const defaultWeekly = getDefaultLegalWeeklyHoursForRegime(scaleRegime);
      const legalWeeklyHours =
        editingCargo.legal_weekly_hours && Number(editingCargo.legal_weekly_hours) > 0
          ? Number(editingCargo.legal_weekly_hours)
          : defaultWeekly;
      const legalDailyMinutes =
        editingCargo.legal_daily_minutes && Number(editingCargo.legal_daily_minutes) > 0
          ? Math.round(Number(editingCargo.legal_daily_minutes))
          : computeDefaultLegalDailyMinutes(
              scaleRegime,
              legalWeeklyHours,
              Array.isArray(editingCargo.work_days) ? editingCargo.work_days.length : 5
            );
      const monthlyDivisor =
        editingCargo.monthly_divisor && Number(editingCargo.monthly_divisor) > 0
          ? Number(editingCargo.monthly_divisor)
          : computeDefaultMonthlyDivisor(scaleRegime, legalWeeklyHours);

      const payload = {
        tenant_id: tenantId,
        sector_id: editingCargo.sector_id || null,
        name: editingCargo.name,
        is_active: isActive,
        scale_regime: scaleRegime,
        legal_weekly_hours: legalWeeklyHours,
        legal_daily_minutes: legalDailyMinutes,
        monthly_divisor: monthlyDivisor,
        start_time: editingCargo.start_time || '08:00:00',
        end_time: editingCargo.end_time || '18:00:00',
        break_start_time: activeBreaks[0]?.start_time || editingCargo.break_start_time || null,
        break_end_time: activeBreaks[0]?.end_time || editingCargo.break_end_time || null,
        shift_period: !isActive
          ? 'inactive'
          : (activeShifts[0] ||
            (editingCargo.shift_period && editingCargo.shift_period !== 'inactive'
              ? editingCargo.shift_period
              : 'custom')),
        shifts: activeShifts,
        breaks: activeBreaks,
        work_days: editingCargo.work_days || [],
        salary: editingCargo.salary !== undefined && editingCargo.salary !== null && editingCargo.salary !== ('' as any)
          ? Number(editingCargo.salary)
          : null,
      };

      if (editingCargo.id) {
        localStorage.setItem(`cargo_active_${editingCargo.id}`, String(isActive));
        const cargoBefore = cargos.find(c => c.id === editingCargo.id);
        const { error } = await masterSupabase
          .from('cargos')
          .update(payload)
          .eq('id', editingCargo.id)
          .eq('tenant_id', tenantId);
        if (error) throw error;
        const cargoAfter = { ...cargoBefore, ...payload, is_active: isActive };
        await useChatStore.getState().logOperation('UPDATE', 'cargos', editingCargo.id, cargoBefore || null, cargoAfter);
        showToast('success', 'Cargo operacional atualizado!');
      } else {
        const { data, error } = await masterSupabase
          .from('cargos')
          .insert(payload)
          .select()
          .single();
        if (error) throw error;
        if (data?.id) {
          localStorage.setItem(`cargo_active_${data.id}`, String(isActive));
        }
        await useChatStore.getState().logOperation('INSERT', 'cargos', data?.id || 'new-cargo', null, data || payload);
        showToast('success', 'Cargo cadastrado com sucesso!');
      }

      setEditingCargo(null);
      loadData();
    } catch (err: any) {
      console.error(err);
      showToast('error', `Erro ao salvar cargo: ${err.message}`);
    } finally {
      setSaving(false);
    }
  };

  const deleteCargo = async (id: string) => {
    if (!window.confirm('Tem certeza de que deseja excluir este cargo? Colaboradores vinculados ficarão sem cargo.')) return;
    try {
      const cargoBefore = cargos.find(c => c.id === id);
      const { error } = await masterSupabase
        .from('cargos')
        .delete()
        .eq('id', id)
        .eq('tenant_id', tenantId);
      if (error) throw error;
      await useChatStore.getState().logOperation('DELETE', 'cargos', id, cargoBefore || null, null);
      showToast('success', 'Cargo operacional removido.');
      loadData();
    } catch (err: any) {
      console.error(err);
      showToast('error', `Erro ao deletar cargo: ${err.message}`);
    }
  };

  // ==========================================
  // AÇÕES DE USUÁRIOS E PERMISSÕES
  // ==========================================

  const saveUser = async () => {
    if (!editingUser?.name || !editingUser.email || !editingUser.role) {
      showToast('error', 'Nome, Email e Perfil são obrigatórios.');
      return;
    }

    if (isSyntheticSharedProfile(editingUser.name)) {
      showToast('error', 'O nome "Equipe Geral" é reservado para o perfil compartilhado do Totem.');
      return;
    }

    const isNew = !editingUser.id;
    const existingUser = !isNew ? users.find(u => u.id === editingUser.id) : null;

    // Validar se o PIN tem exatamente 5 dígitos se estiver preenchido
    const cleanedPin = editingUser.pin ? editingUser.pin.replace(/\D/g, '').trim() : '';
    if (cleanedPin && cleanedPin.length !== 5) {
      showToast('error', 'O PIN de acesso rápido deve ter exatamente 5 dígitos numéricos.');
      return;
    }

    // Validar unicidade do PIN para evitar conflitos na tela de login por PIN
    if (cleanedPin) {
      const duplicateUser = users.find(u => u.id !== editingUser.id && u.pin === cleanedPin);
      if (duplicateUser) {
        showToast('error', `⚠️ O PIN "${cleanedPin}" já está em uso pelo colaborador "${duplicateUser.name}". Cada colaborador deve ter um PIN único.`);
        return;
      }
    }

    setSaving(true);
    try {
      const targetUserId = editingUser.id || crypto.randomUUID();
      const resolvedPhone =
        editingUser.phone !== undefined ? editingUser.phone : (existingUser?.phone || '');

      if (isNew) {
        const insertPayload = {
          id: targetUserId,
          tenant_id: tenantId,
          name: editingUser.name.trim(),
          email: editingUser.email.trim(),
          phone: resolvedPhone,
          pin: cleanedPin !== '' ? cleanedPin : null,
          role: editingUser.role || 'operator',
          is_active: editingUser.is_active ?? true,
          cargo_id: editingUser.cargo_id || null
        };

        const { error: profErr } = await masterSupabase
          .from('users_profiles')
          .insert(insertPayload);

        if (profErr) {
          const { error: fbErr } = await supabase.from('users_profiles').insert(insertPayload);
          if (fbErr) throw profErr;
        }
      } else {
        // REGRA DE SEGURANÇA #4: Nunca apagar PIN existente de 5 dígitos a menos que explicitamente alterado
        const updatePayload: Record<string, any> = {
          name: editingUser.name.trim(),
          email: editingUser.email.trim(),
          phone: resolvedPhone,
          role: editingUser.role || existingUser?.role || 'operator',
          is_active: editingUser.is_active ?? true,
          cargo_id: editingUser.cargo_id || null
        };

        if (cleanedPin !== '' && cleanedPin !== (existingUser?.pin || '')) {
          updatePayload.pin = cleanedPin;
        }

        const { error: profErr } = await masterSupabase
          .from('users_profiles')
          .update(updatePayload)
          .eq('id', targetUserId)
          .eq('tenant_id', tenantId);

        if (profErr) {
          const { error: fbErr } = await supabase
            .from('users_profiles')
            .update(updatePayload)
            .eq('id', targetUserId)
            .eq('tenant_id', tenantId);
          if (fbErr) throw profErr;
        }
      }

      // REGRA DE SEGURANÇA #4: NUNCA sobrescrever role, password, allowed_instances ou allowed_companies em tenant_users!
      // Apenas sincronizar full_name se já houver login existente no tenant_users.
      const { data: tenantUsersRows } = await masterSupabase
        .from('tenant_users')
        .select('id, user_id, email, full_name')
        .eq('tenant_id', tenantId);

      const matchedTenantUser = (tenantUsersRows || []).find(
        (tu: any) =>
          tu.user_id === targetUserId ||
          (tu.email &&
            editingUser.email &&
            String(tu.email).trim().toLowerCase() === String(editingUser.email).trim().toLowerCase())
      );

      if (matchedTenantUser && matchedTenantUser.full_name !== editingUser.name.trim()) {
        await masterSupabase
          .from('tenant_users')
          .update({ full_name: editingUser.name.trim() })
          .eq('id', matchedTenantUser.id)
          .eq('tenant_id', tenantId);
      }

      // Atualizar Permissões de Unidades
      const { error: delUnitErr } = await masterSupabase.from('user_unit_permissions').delete().eq('user_id', targetUserId);
      if (delUnitErr) console.warn('Erro ao deletar user_unit_permissions:', delUnitErr);

      if (editingUser.unit_permissions && editingUser.unit_permissions.length > 0) {
        const uniqueUnits = Array.from(new Set(editingUser.unit_permissions));
        const insertPayloads = uniqueUnits.map(uId => ({
          user_id: targetUserId,
          unit_id: uId
        }));
        const { error: insUnitErr } = await masterSupabase.from('user_unit_permissions').upsert(insertPayloads, { onConflict: 'user_id,unit_id' });
        if (insUnitErr) throw insUnitErr;
      }

      // Atualizar Permissões de Setores
      const { error: delSecErr } = await masterSupabase.from('user_sector_permissions').delete().eq('user_id', targetUserId);
      if (delSecErr) console.warn('Erro ao deletar user_sector_permissions:', delSecErr);

      if (editingUser.sector_permissions && editingUser.sector_permissions.length > 0) {
        const uniqueSectors = Array.from(new Set(editingUser.sector_permissions));
        const insertPayloads = uniqueSectors.map(sId => ({
          user_id: targetUserId,
          sector_id: sId
        }));
        const { error: insSecErr } = await masterSupabase.from('user_sector_permissions').upsert(insertPayloads, { onConflict: 'user_id,sector_id' });
        if (insSecErr) throw insSecErr;
      }

      // Limpar flag de deletado no localStorage caso estivesse previamente marcado
      localStorage.removeItem(`user_deleted_${targetUserId}`);

      showToast('success', isNew ? 'Novo membro cadastrado com sucesso!' : 'Perfil e acessos do colaborador atualizados com sucesso!');

      setEditingUser(null);
      loadData();
    } catch (err: any) {
      console.error(err);
      showToast('error', `Erro ao salvar perfil: ${err.message}`);
    } finally {
      setSaving(false);
    }
  };

  const deleteUser = async (userId: string) => {
    const userToDelete = users.find(u => u.id === userId);
    if (!userToDelete) return;

    if (userToDelete.role === 'company_admin') {
      showToast('error', 'Não é possível excluir o Administrador principal da empresa.');
      return;
    }

    if (!window.confirm(`Tem certeza que deseja desativar o colaborador "${userToDelete.name}" da equipe operacional? (O login de atendimento/chat em Agentes, caso exista, será preservado com segurança).`)) {
      return;
    }

    // 1. Atualização Otimista Imediata na Interface & localStorage
    setUsers(prev => prev.filter(u => u.id !== userId));
    localStorage.setItem(`user_deleted_${userId}`, 'true');

    try {
      // 2. Remover permissões operacionais de filiais e setores
      await masterSupabase.from('user_unit_permissions').delete().eq('user_id', userId);
      await masterSupabase.from('user_sector_permissions').delete().eq('user_id', userId);

      // 3. REGRA DE SEGURANÇA #4: Soft-deactivate apenas em users_profiles sem destruir tenant_users (chat login/RBAC) nem zerar PIN histórico
      await masterSupabase
        .from('users_profiles')
        .update({
          is_active: false,
          cargo_id: null
        })
        .eq('id', userId)
        .eq('tenant_id', tenantId);

      await useChatStore.getState().logOperation('DELETE', 'users_profiles', userId, userToDelete || null, null);
      showToast('success', `Colaborador "${userToDelete.name}" removido da equipe operacional com sucesso.`);

      if (editingUser?.id === userId) {
        setEditingUser(null);
      }

      loadData();
    } catch (err: any) {
      console.error(err);
      showToast('error', `Erro ao excluir colaborador: ${err.message}`);
    }
  };

  const renderHrWorkforceCallout = () => (
    <div className="bg-gradient-to-r from-indigo-600/20 via-emerald-500/10 to-[#202c33]/90 backdrop-blur-md border border-indigo-500/35 rounded-3xl p-4 sm:p-5 shadow-lg shadow-indigo-950/20 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
      <div className="flex items-start gap-3.5 min-w-0">
        <div className="w-11 h-11 rounded-2xl bg-gradient-to-br from-indigo-500 to-emerald-500 text-white flex items-center justify-center shrink-0 shadow-md border border-white/15">
          <Calendar size={20} />
        </div>
        <div className="min-w-0 space-y-1">
          <div className="flex items-center gap-2 flex-wrap">
            <h3 className="text-sm sm:text-base font-extrabold text-white tracking-tight">
              RH &amp; Gestão de Pessoas • Dossiê 360º &amp; Escala 5x2 (42h)
            </h3>
            <span className="text-[10px] font-black uppercase tracking-wider px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-500/30">
              Módulo Dedicado
            </span>
          </div>
          <p className="text-xs text-[#d1d7db]/90 leading-relaxed max-w-3xl">
            Colaboradores contratados (360º), cargos, salários base, jornada legal <strong className="text-cyan-300">42h/sem (8h 24m/dia • Divisor 210)</strong> vs. horas extras diárias/mensais, vagas em aberto e a escala mensal 5x2 (<strong className="text-emerald-300">quem cobre quem</strong>) estão centralizados no menu principal <strong className="text-white">RH &amp; Gestão de Pessoas</strong>.
          </p>
        </div>
      </div>

      <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5 shrink-0">
        <button
          type="button"
          onClick={() => navigate('/rh/colaboradores')}
          className="bg-[#202c33] hover:bg-[#2a3942] text-cyan-300 hover:text-white text-xs font-extrabold px-4 py-3 rounded-2xl flex items-center justify-center gap-2 transition-all shadow-md active:scale-95 cursor-pointer border border-cyan-500/30"
        >
          <Users size={15} />
          <span>Colaboradores (360º)</span>
        </button>
        <button
          type="button"
          onClick={() => navigate('/rh/escala')}
          className="bg-gradient-to-r from-indigo-600 to-emerald-600 hover:from-indigo-500 hover:to-emerald-500 text-white text-xs font-extrabold px-4 py-3 rounded-2xl flex items-center justify-center gap-2 transition-all shadow-lg shadow-indigo-600/20 active:scale-95 cursor-pointer border border-white/10"
        >
          <span>Quadro &amp; Escala 5x2</span>
          <ArrowRight size={15} />
        </button>
      </div>
    </div>
  );

  return (
    <div className="flex-1 flex flex-col h-full bg-[#182229] dark:bg-[#0b141a] text-[#d1d7db] overflow-y-auto p-6 styled-scrollbar">
      
      {/* Toast Messages */}
      {successMsg && (
        <div className="fixed top-4 right-4 bg-emerald-500 text-white px-4 py-3 rounded-2xl shadow-xl flex items-center gap-2 z-50 animate-in fade-in slide-in-from-top-4 duration-300">
          <CheckCircle2 size={20} />
          <span className="text-sm font-medium">{successMsg}</span>
        </div>
      )}
      {errorMsg && (
        <div className="fixed top-4 right-4 bg-rose-500 text-white px-4 py-3 rounded-2xl shadow-xl flex items-center gap-2 z-50 animate-in fade-in slide-in-from-top-4 duration-300">
          <AlertTriangle size={20} />
          <span className="text-sm font-medium">{errorMsg}</span>
        </div>
      )}

      {/* Header Premium */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-[#2a3942]/60 pb-6 mb-6">
        <div>
          <h1 className="text-2xl font-bold text-[#e9edef] tracking-tight flex items-center gap-2">
            <Building2 className="text-indigo-400" />
            Configurações Operacionais
          </h1>
          <p className="text-sm text-[#8696a0] mt-1">
            Gerencie filiais, setores, acessos rápidos por PIN e restrições geográficas da sua operação.
          </p>
        </div>
      </div>

      {/* Abas e Menus */}
      <div className="flex border-b border-[#2a3942]/40 mb-6 shrink-0">
        <button
          onClick={() => { setActiveTab('units'); setEditingUnit(null); }}
          className={`px-5 py-3 text-sm font-medium transition-all relative ${activeTab === 'units' ? 'text-indigo-400 font-semibold' : 'text-[#8696a0] hover:text-[#d1d7db]'}`}
        >
          Filiais / Unidades ({units.length})
          {activeTab === 'units' && <div className="absolute bottom-0 left-0 right-0 h-0.5 bg-indigo-500 rounded-t" />}
        </button>
        <button
          onClick={() => { setActiveTab('sectors'); setEditingSector(null); }}
          className={`px-5 py-3 text-sm font-medium transition-all relative ${activeTab === 'sectors' ? 'text-indigo-400 font-semibold' : 'text-[#8696a0] hover:text-[#d1d7db]'}`}
        >
          Setores Operacionais ({sectors.length})
          {activeTab === 'sectors' && <div className="absolute bottom-0 left-0 right-0 h-0.5 bg-indigo-500 rounded-t" />}
        </button>
        <button
          onClick={() => { setActiveTab('users'); setEditingUser(null); }}
          className={`px-5 py-3 text-sm font-medium transition-all relative ${activeTab === 'users' ? 'text-indigo-400 font-semibold' : 'text-[#8696a0] hover:text-[#d1d7db]'}`}
        >
          Equipe & PINs ({users.length})
          {activeTab === 'users' && <div className="absolute bottom-0 left-0 right-0 h-0.5 bg-indigo-500 rounded-t" />}
        </button>
        <button
          onClick={() => { setActiveTab('cargos'); setEditingCargo(null); }}
          className={`px-5 py-3 text-sm font-medium transition-all relative ${activeTab === 'cargos' ? 'text-indigo-400 font-semibold' : 'text-[#8696a0] hover:text-[#d1d7db]'}`}
        >
          Cargos / Funções ({cargos.length})
          {activeTab === 'cargos' && <div className="absolute bottom-0 left-0 right-0 h-0.5 bg-indigo-500 rounded-t" />}
        </button>
      </div>

      {/* CONTEÚDO DA ABA: UNIDADES */}
      {activeTab === 'units' && (
        <div className={`grid grid-cols-1 ${editingUnit ? 'lg:grid-cols-3' : 'grid-cols-1'} gap-6 items-start`}>
          
          {/* Listagem das Unidades */}
          <div className={`${editingUnit ? 'lg:col-span-2' : 'col-span-1'} space-y-4`}>
            <div className="flex justify-between items-center">
              <h2 className="text-lg font-semibold text-[#e9edef]">Lista de Filiais</h2>
              {!editingUnit && (
                <button
                  onClick={() => setEditingUnit({ name: '', cep: '', timezone: 'America/Sao_Paulo', is_active: true, radius_meters: 150, require_geolocation: false, require_schedule_limits: false, max_lead_minutes: 60, max_lag_minutes: 60 })}
                  className="bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold px-3 py-2 rounded-xl flex items-center gap-1.5 transition-all shadow-md active:scale-95"
                >
                  <Plus size={14} /> Cadastrar Filial
                </button>
              )}
            </div>

            {loading ? (
              <div className="p-12 text-center text-[#8696a0] bg-[#202c33]/50 rounded-3xl border border-[#2a3942]/40">
                Carregando unidades operacionais...
              </div>
            ) : units.length === 0 ? (
              <div className="p-12 text-center text-[#8696a0] bg-[#202c33]/40 rounded-3xl border border-dashed border-[#2a3942]/60">
                Nenhuma filial cadastrada. Adicione sua primeira filial para começar.
              </div>
            ) : (
              <div className={`grid grid-cols-1 md:grid-cols-2 ${editingUnit ? '' : 'lg:grid-cols-3 xl:grid-cols-4'} gap-4`}>
                {units.map((unit) => (
                  <div 
                    key={unit.id}
                    className={`bg-[#202c33]/80 rounded-[28px] border p-5 transition-all relative flex flex-col justify-between ${editingUnit?.id === unit.id ? 'border-indigo-500 shadow-indigo-500/10 shadow-lg' : 'border-[#2a3942]/60 hover:shadow-md'}`}
                  >
                    <div>
                      <div className="flex justify-between items-start gap-2">
                        <h3 className="font-semibold text-white text-base truncate">{unit.name}</h3>
                        <span className={`text-[10px] px-2 py-0.5 rounded-full font-semibold ${unit.is_active ? 'bg-emerald-500/20 text-emerald-400' : 'bg-rose-500/20 text-rose-400'}`}>
                          {unit.is_active ? 'Ativa' : 'Inativa'}
                        </span>
                      </div>
                      
                      <div className="mt-3 space-y-1.5 text-xs text-[#8696a0]">
                        <p className="flex items-center gap-1.5">
                          <MapPin size={13} className="text-slate-400" />
                          {unit.street}, {unit.number} - {unit.city}/{unit.state}
                        </p>
                        <p className="flex items-center gap-1.5">
                          <Clock size={13} className="text-slate-400" />
                          Fuso: {unit.timezone}
                        </p>
                        <p className="flex items-center gap-1.5">
                          <Shield size={13} className="text-slate-400" />
                          GPS: {unit.require_geolocation ? `Ativo (${unit.radius_meters}m)` : 'Sem Restrição'}
                        </p>
                      </div>
                    </div>

                    <div className="flex gap-2 mt-4 pt-4 border-t border-[#2a3942]/40">
                      <button
                        onClick={() => setEditingUnit(unit)}
                        className="flex-1 bg-[#2a3942] hover:bg-[#3b4a54] text-[#d1d7db] text-xs font-semibold py-2 rounded-xl flex items-center justify-center gap-1 transition-all"
                      >
                        <Edit2 size={12} /> Editar
                      </button>
                      <button
                        onClick={() => deleteUnit(unit.id)}
                        className="p-2 hover:bg-rose-500/10 text-[#8696a0] hover:text-rose-400 rounded-xl transition-all"
                        title="Deletar Filial"
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Painel de Cadastro/Edição de Unidades */}
          {editingUnit && (
            <div className="bg-[#202c33]/85 backdrop-blur-md rounded-[32px] border border-black/5 dark:border-white/5 p-6 shadow-xl animate-in slide-in-from-right-4 duration-300">
              <div className="flex justify-between items-center border-b border-[#2a3942]/60 pb-3 mb-4">
                <h3 className="font-semibold text-white text-md flex items-center gap-1.5">
                  <Sparkles size={16} className="text-indigo-400" />
                  {editingUnit.id ? 'Editar Filial' : 'Nova Filial'}
                </h3>
                <button onClick={() => setEditingUnit(null)} className="p-1 hover:bg-white/10 rounded-lg text-[#8696a0]">
                  <X size={16} />
                </button>
              </div>

              <div className="space-y-4">
                {/* Nome */}
                <div>
                  <label className="block text-xs font-medium text-[#8696a0] mb-1">Nome Fantasia da Unidade *</label>
                  <input
                    type="text"
                    value={editingUnit.name || ''}
                    onChange={e => setEditingUnit(p => ({ ...p, name: e.target.value }))}
                    placeholder="Ex: Filial Centro"
                    className="w-full bg-[#111b21] border border-[#2a3942] rounded-xl px-3 py-2.5 text-sm text-[#d1d7db] focus:outline-none focus:border-indigo-500 transition-all"
                  />
                </div>

                {/* CEP */}
                <div className="grid grid-cols-3 gap-2">
                  <div className="col-span-2">
                    <label className="block text-xs font-medium text-[#8696a0] mb-1">CEP *</label>
                    <input
                      type="text"
                      value={editingUnit.cep || ''}
                      onChange={e => {
                        const val = e.target.value;
                        setEditingUnit(p => ({ ...p, cep: val }));
                        if (val.replace(/\D/g, '').length === 8) handleCepLookup(val);
                      }}
                      placeholder="Ex: 01001-000"
                      className="w-full bg-[#111b21] border border-[#2a3942] rounded-xl px-3 py-2.5 text-sm text-[#d1d7db] focus:outline-none focus:border-indigo-500 transition-all"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-[#8696a0] mb-1">Fuso Horário *</label>
                    <select
                      value={editingUnit.timezone || 'America/Sao_Paulo'}
                      onChange={e => setEditingUnit(p => ({ ...p, timezone: e.target.value }))}
                      className="w-full bg-[#111b21] border border-[#2a3942] rounded-xl px-2 py-2.5 text-[11px] text-[#d1d7db] focus:outline-none focus:border-indigo-500 transition-all"
                    >
                      <option value="America/Sao_Paulo">Brasília (SP/RJ/DF)</option>
                      <option value="America/Manaus">Manaus (AMT)</option>
                      <option value="America/Cuiaba">Cuiabá (AMT)</option>
                      <option value="America/Rio_Branco">Acre (ACT)</option>
                      <option value="America/Fernando_De_Noronha">Noronha (FNT)</option>
                    </select>
                  </div>
                </div>

                {/* Endereço */}
                <div className="grid grid-cols-3 gap-2">
                  <div className="col-span-2">
                    <input
                      type="text"
                      value={editingUnit.street || ''}
                      onChange={e => setEditingUnit(p => ({ ...p, street: e.target.value }))}
                      placeholder="Rua/Avenida"
                      className="w-full bg-[#111b21] border border-[#2a3942] rounded-xl px-3 py-2 text-xs text-[#d1d7db] focus:outline-none focus:border-indigo-500"
                    />
                  </div>
                  <div>
                    <input
                      type="text"
                      value={editingUnit.number || ''}
                      onChange={e => setEditingUnit(p => ({ ...p, number: e.target.value }))}
                      placeholder="Número"
                      className="w-full bg-[#111b21] border border-[#2a3942] rounded-xl px-3 py-2 text-xs text-[#d1d7db] focus:outline-none focus:border-indigo-500"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <input
                    type="text"
                    value={editingUnit.neighborhood || ''}
                    onChange={e => setEditingUnit(p => ({ ...p, neighborhood: e.target.value }))}
                    placeholder="Bairro"
                    className="w-full bg-[#111b21] border border-[#2a3942] rounded-xl px-3 py-2 text-xs text-[#d1d7db] focus:outline-none"
                  />
                  <input
                    type="text"
                    value={editingUnit.city || ''}
                    onChange={e => setEditingUnit(p => ({ ...p, city: e.target.value }))}
                    placeholder="Cidade"
                    className="w-full bg-[#111b21] border border-[#2a3942] rounded-xl px-3 py-2 text-xs text-[#d1d7db] focus:outline-none"
                  />
                </div>

                {/* Restrições de Geolocalização */}
                <div className="bg-[#111b21] p-4 rounded-2xl border border-[#2a3942]/60 space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-white flex items-center gap-1">
                      <MapPin size={13} className="text-indigo-400" /> Restrição por GPS
                    </span>
                    <label className="relative inline-flex items-center cursor-pointer">
                      <input 
                        type="checkbox" 
                        className="sr-only peer"
                        checked={editingUnit.require_geolocation || false}
                        onChange={e => setEditingUnit(p => ({ ...p, require_geolocation: e.target.checked }))}
                      />
                      <div className="w-8 h-4 bg-[#3b4a54] rounded-full peer peer-checked:after:translate-x-[16px] after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-[#8696a0] peer-checked:after:bg-white after:rounded-full after:h-3 after:w-3 after:transition-all peer-checked:bg-[#00a884]"></div>
                    </label>
                  </div>

                  {editingUnit.require_geolocation && (
                    <div className="space-y-2 pt-2 border-t border-[#2a3942]/40 animate-in fade-in duration-200">
                      <div className="grid grid-cols-2 gap-2">
                        <input
                          type="number"
                          step="any"
                          value={editingUnit.latitude || ''}
                          onChange={e => setEditingUnit(p => ({ ...p, latitude: parseFloat(e.target.value) || null }))}
                          placeholder="Latitude (Ex: -23.5)"
                          className="w-full bg-[#182229] border border-[#2a3942] rounded-lg px-2.5 py-1.5 text-xs text-[#d1d7db]"
                        />
                        <input
                          type="number"
                          step="any"
                          value={editingUnit.longitude || ''}
                          onChange={e => setEditingUnit(p => ({ ...p, longitude: parseFloat(e.target.value) || null }))}
                          placeholder="Longitude (Ex: -46.6)"
                          className="w-full bg-[#182229] border border-[#2a3942] rounded-lg px-2.5 py-1.5 text-xs text-[#d1d7db]"
                        />
                      </div>
                      <div>
                        <label className="block text-[10px] text-[#8696a0] mb-0.5">Raio Máximo permitido (Metros)</label>
                        <input
                          type="number"
                          value={editingUnit.radius_meters || 150}
                          onChange={e => setEditingUnit(p => ({ ...p, radius_meters: parseInt(e.target.value) || 150 }))}
                          placeholder="Raio em metros (Ex: 150)"
                          className="w-full bg-[#182229] border border-[#2a3942] rounded-lg px-3 py-1.5 text-xs"
                        />
                      </div>
                    </div>
                  )}
                </div>

                {/* Restrições de Tolerância de Horários */}
                <div className="bg-[#111b21] p-4 rounded-2xl border border-[#2a3942]/60 space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-white flex items-center gap-1">
                      <Clock size={13} className="text-indigo-400" /> Janela de Tolerância de Horário
                    </span>
                    <label className="relative inline-flex items-center cursor-pointer">
                      <input 
                        type="checkbox" 
                        className="sr-only peer"
                        checked={editingUnit.require_schedule_limits || false}
                        onChange={e => setEditingUnit(p => ({ ...p, require_schedule_limits: e.target.checked }))}
                      />
                      <div className="w-8 h-4 bg-[#3b4a54] rounded-full peer peer-checked:after:translate-x-[16px] after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-[#8696a0] peer-checked:after:bg-white after:rounded-full after:h-3 after:w-3 after:transition-all peer-checked:bg-[#00a884]"></div>
                    </label>
                  </div>

                  {editingUnit.require_schedule_limits && (
                    <div className="grid grid-cols-2 gap-2 pt-2 border-t border-[#2a3942]/40 animate-in fade-in duration-200">
                      <div>
                        <label className="block text-[10px] text-[#8696a0] mb-0.5">Antecedência (Minutos)</label>
                        <input
                          type="number"
                          value={editingUnit.max_lead_minutes || 60}
                          onChange={e => setEditingUnit(p => ({ ...p, max_lead_minutes: parseInt(e.target.value) || 60 }))}
                          className="w-full bg-[#182229] border border-[#2a3942] rounded-lg px-2.5 py-1.5 text-xs"
                        />
                      </div>
                      <div>
                        <label className="block text-[10px] text-[#8696a0] mb-0.5">Limite de Atraso (Minutos)</label>
                        <input
                          type="number"
                          value={editingUnit.max_lag_minutes || 60}
                          onChange={e => setEditingUnit(p => ({ ...p, max_lag_minutes: parseInt(e.target.value) || 60 }))}
                          className="w-full bg-[#182229] border border-[#2a3942] rounded-lg px-2.5 py-1.5 text-xs"
                        />
                      </div>
                    </div>
                  )}
                </div>

                <div className="flex gap-2">
                  <button
                    onClick={saveUnit}
                    disabled={saving}
                    className="flex-1 bg-indigo-600 hover:bg-indigo-700 text-white font-semibold py-2.5 rounded-xl transition-all disabled:opacity-50 flex items-center justify-center gap-1.5"
                  >
                    {saving ? 'Salvando...' : 'Salvar Unidade'}
                  </button>
                  <button
                    onClick={() => setEditingUnit(null)}
                    className="bg-[#2a3942] hover:bg-[#3b4a54] text-[#d1d7db] px-4 py-2.5 rounded-xl transition-all"
                  >
                    Cancelar
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* CONTEÚDO DA ABA: SETORES */}
      {activeTab === 'sectors' && (
        <div className={`grid grid-cols-1 ${editingSector ? 'lg:grid-cols-3' : 'grid-cols-1'} gap-6 items-start animate-in fade-in duration-200`}>
          
          {/* Listagem de Setores */}
          <div className={`${editingSector ? 'lg:col-span-2' : 'col-span-1'} space-y-4`}>
            <div className="flex justify-between items-center">
              <h2 className="text-lg font-semibold text-[#e9edef]">Lista de Setores Operacionais</h2>
              {!editingSector && (
                <button
                  onClick={() => setEditingSector({ name: '', description: '', unit_id: units[0]?.id || '' })}
                  disabled={units.length === 0}
                  className="bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold px-3 py-2 rounded-xl flex items-center gap-1.5 transition-all shadow-md active:scale-95 disabled:opacity-50"
                >
                  <Plus size={14} /> Novo Setor
                </button>
              )}
            </div>

            {loading ? (
              <div className="p-12 text-center text-[#8696a0] bg-[#202c33]/50 rounded-3xl border border-[#2a3942]/40">
                Carregando setores operacionais...
              </div>
            ) : sectors.length === 0 ? (
              <div className="p-12 text-center text-[#8696a0] bg-[#202c33]/40 rounded-3xl border border-dashed border-[#2a3942]/60">
                Nenhum setor cadastrado. Cadastre setores (Cozinha, Bar, Caixa, etc.) vinculados às filiais.
              </div>
            ) : (
              <div className={`grid grid-cols-1 md:grid-cols-2 ${editingSector ? '' : 'lg:grid-cols-3 xl:grid-cols-4'} gap-4`}>
                {sectors.map((sec) => {
                  const parentUnit = units.find(u => u.id === sec.unit_id);
                  return (
                    <div 
                      key={sec.id}
                      className={`bg-[#202c33]/80 rounded-[28px] border p-5 transition-all relative flex flex-col justify-between ${editingSector?.id === sec.id ? 'border-indigo-500 shadow-indigo-500/10 shadow-lg' : 'border-[#2a3942]/60 hover:shadow-md'}`}
                    >
                      <div>
                        <div className="flex justify-between items-start gap-2">
                          <h3 className="font-semibold text-white text-base truncate">{sec.name}</h3>
                          <span className="text-[10px] px-2 py-0.5 rounded-full font-semibold bg-indigo-500/10 text-indigo-400">
                            {parentUnit?.name || 'Filial Desconhecida'}
                          </span>
                        </div>
                        <p className="mt-2 text-xs text-[#8696a0] line-clamp-2">
                          {sec.description || 'Sem descrição.'}
                        </p>
                      </div>

                      <div className="flex gap-2 mt-4 pt-4 border-t border-[#2a3942]/40">
                        <button
                          onClick={() => setEditingSector(sec)}
                          className="flex-1 bg-[#2a3942] hover:bg-[#3b4a54] text-[#d1d7db] text-xs font-semibold py-2 rounded-xl flex items-center justify-center gap-1 transition-all"
                        >
                          <Edit2 size={12} /> Editar
                        </button>
                        <button
                          onClick={() => deleteSector(sec.id)}
                          className="p-2 hover:bg-rose-500/10 text-[#8696a0] hover:text-rose-400 rounded-xl transition-all"
                          title="Deletar Setor"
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

          {/* Painel de Cadastro/Edição de Setores */}
          {editingSector && (
            <div className="bg-[#202c33]/85 backdrop-blur-md rounded-[32px] border border-black/5 dark:border-white/5 p-6 shadow-xl animate-in slide-in-from-right-4 duration-300">
              <div className="flex justify-between items-center border-b border-[#2a3942]/60 pb-3 mb-4">
                <h3 className="font-semibold text-white text-md flex items-center gap-1.5">
                  <Building2 size={16} className="text-indigo-400" />
                  {editingSector.id ? 'Editar Setor' : 'Novo Setor'}
                </h3>
                <button onClick={() => setEditingSector(null)} className="p-1 hover:bg-white/10 rounded-lg text-[#8696a0]">
                  <X size={16} />
                </button>
              </div>

              <div className="space-y-4">
                {/* Unidade Vinculada */}
                <div>
                  <label className="block text-xs font-medium text-[#8696a0] mb-1">Filial Vinculada *</label>
                  <select
                    value={editingSector.unit_id || ''}
                    onChange={e => setEditingSector(p => ({ ...p, unit_id: e.target.value }))}
                    className="w-full bg-[#111b21] border border-[#2a3942] rounded-xl px-3 py-2.5 text-sm text-[#d1d7db] focus:outline-none focus:border-indigo-500 transition-all"
                  >
                    <option value="" disabled>Selecione uma filial</option>
                    {units.map(u => (
                      <option key={u.id} value={u.id}>{u.name}</option>
                    ))}
                  </select>
                </div>

                {/* Nome do Setor */}
                <div>
                  <label className="block text-xs font-medium text-[#8696a0] mb-1">Nome do Setor *</label>
                  <input
                    type="text"
                    value={editingSector.name || ''}
                    onChange={e => setEditingSector(p => ({ ...p, name: e.target.value }))}
                    placeholder="Ex: Cozinha Industrial, Salão Principal, Bar"
                    className="w-full bg-[#111b21] border border-[#2a3942] rounded-xl px-3 py-2.5 text-sm text-[#d1d7db] focus:outline-none focus:border-indigo-500 transition-all"
                  />
                </div>

                {/* Descrição */}
                <div>
                  <label className="block text-xs font-medium text-[#8696a0] mb-1">Descrição / Escopo do Setor</label>
                  <textarea
                    rows={3}
                    value={editingSector.description || ''}
                    onChange={e => setEditingSector(p => ({ ...p, description: e.target.value }))}
                    placeholder="Ex: Responsável pelo mise en place, estocagem, e higiene dos fornos."
                    className="w-full bg-[#111b21] border border-[#2a3942] rounded-xl px-3 py-2 text-xs text-[#d1d7db] focus:outline-none focus:border-indigo-500 transition-all"
                  />
                </div>

                <div className="flex gap-2">
                  <button
                    onClick={saveSector}
                    disabled={saving}
                    className="flex-1 bg-indigo-600 hover:bg-indigo-700 text-white font-semibold py-2.5 rounded-xl transition-all disabled:opacity-50 flex items-center justify-center gap-1.5"
                  >
                    {saving ? 'Salvando...' : 'Salvar Setor'}
                  </button>
                  <button
                    onClick={() => setEditingSector(null)}
                    className="bg-[#2a3942] hover:bg-[#3b4a54] text-[#d1d7db] px-4 py-2.5 rounded-xl transition-all"
                  >
                    Cancelar
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* CONTEÚDO DA ABA: USUÁRIOS E EQUIPE */}
      {activeTab === 'users' && (
        <div className="space-y-4 animate-in fade-in duration-200">
          {renderHrWorkforceCallout()}

          {/* Header da Seção + Busca e Filtros Avançados */}
          <div className="space-y-3 bg-[#202c33]/50 p-4 rounded-3xl border border-[#2a3942]/60 shadow-md">
            <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3">
              <div>
                <h2 className="text-lg font-semibold text-[#e9edef] flex items-center gap-2">
                  <span>Equipe Operacional</span>
                  <span className="text-xs bg-indigo-500/20 text-indigo-300 border border-indigo-500/30 px-2.5 py-0.5 rounded-full font-bold">
                    {(() => {
                      const filtered = users.filter(user => {
                        const query = userSearchTerm.trim().toLowerCase();
                        if (query && !(user.name?.toLowerCase().includes(query) || user.email?.toLowerCase().includes(query) || user.pin?.includes(query))) return false;
                        if (userFilterRole === 'operators' && user.role !== 'operator') return false;
                        if (userFilterRole === 'managers' && (user.role !== 'manager' && user.role !== 'company_admin' && user.role !== 'super_admin')) return false;
                        if (userFilterRole === 'with_cargo' && !user.cargo_id) return false;
                        if (userFilterRole === 'with_pin' && !user.pin) return false;
                        if (userFilterSector !== 'all' && (!user.sector_permissions || !user.sector_permissions.includes(userFilterSector))) return false;
                        if (userFilterShift !== 'all') {
                          if (!user.cargo_id) return false;
                          const userCargo = cargos.find(c => c.id === user.cargo_id);
                          if (!userCargo) return false;
                          const shifts = userCargo.shifts && userCargo.shifts.length > 0 ? userCargo.shifts : userCargo.shift_period ? [userCargo.shift_period] : [];
                          if (!shifts.includes(userFilterShift)) return false;
                        }
                        return true;
                      });
                      return `${filtered.length} ${filtered.length === 1 ? 'membro' : 'membros'}`;
                    })()}
                  </span>
                </h2>
                <p className="text-xs text-[#8696a0]">Gerencie cargos, turnos de trabalho, PINs no tablet e permissões por setor/filial.</p>
              </div>

              {/* Ações: Botão Novo Membro + Input de Busca */}
              <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5 w-full sm:w-auto">
                <button
                  type="button"
                  onClick={() => setEditingUser({
                    name: '',
                    email: '',
                    phone: '',
                    pin: '',
                    role: 'operator',
                    is_active: true,
                    unit_permissions: [],
                    sector_permissions: []
                  })}
                  className="bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold px-3.5 py-2 rounded-xl flex items-center justify-center gap-1.5 transition-all shadow-md shadow-indigo-600/20 active:scale-95 cursor-pointer shrink-0"
                >
                  <UserPlus size={14} />
                  <span>Novo Membro</span>
                </button>

                {/* Toggle de Visualização: Grade vs Lista */}
                <div className="flex items-center bg-[#111b21] p-0.5 rounded-xl border border-[#2a3942]/60 shrink-0">
                  <button
                    type="button"
                    onClick={() => handleToggleUserView('grid')}
                    className={`px-2.5 py-1.5 rounded-lg text-xs font-semibold transition-all flex items-center gap-1.5 cursor-pointer ${
                      userViewMode === 'grid'
                        ? 'bg-indigo-600 text-white shadow-sm'
                        : 'text-[#8696a0] hover:text-[#d1d7db]'
                    }`}
                    title="Visualização em Grade (Cards)"
                  >
                    <LayoutGrid size={13} />
                    <span className="hidden sm:inline">Grade</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleToggleUserView('list')}
                    className={`px-2.5 py-1.5 rounded-lg text-xs font-semibold transition-all flex items-center gap-1.5 cursor-pointer ${
                      userViewMode === 'list'
                        ? 'bg-indigo-600 text-white shadow-sm'
                        : 'text-[#8696a0] hover:text-[#d1d7db]'
                    }`}
                    title="Visualização em Lista (Tabela)"
                  >
                    <List size={13} />
                    <span className="hidden sm:inline">Lista</span>
                  </button>
                </div>

                <div className="relative w-full sm:w-72">
                  <Search size={14} className="absolute left-3 top-3 text-[#8696a0]" />
                  <input
                    type="text"
                    value={userSearchTerm}
                    onChange={e => setUserSearchTerm(e.target.value)}
                    placeholder="Buscar por nome, e-mail ou PIN..."
                    className="w-full bg-[#111b21] border border-[#2a3942] rounded-xl pl-9 pr-8 py-2 text-xs text-white placeholder-[#8696a0] focus:outline-none focus:border-indigo-500 transition-all font-medium"
                  />
                  {userSearchTerm && (
                    <button 
                      onClick={() => setUserSearchTerm('')}
                      className="absolute right-2.5 top-2.5 text-[#8696a0] hover:text-white p-0.5 rounded-md cursor-pointer"
                    >
                      <X size={13} />
                    </button>
                  )}
                </div>
              </div>
            </div>

            {/* Linha 1 de Filtros: Perfis de Acesso */}
            <div className="flex flex-wrap items-center gap-1.5 pt-2 border-t border-[#2a3942]/40 text-xs">
              <span className="text-[11px] font-bold text-[#8696a0] uppercase mr-1">Perfil:</span>
              <button
                type="button"
                onClick={() => setUserFilterRole('all')}
                className={`px-3 py-1 rounded-xl text-xs font-semibold border transition-all cursor-pointer ${
                  userFilterRole === 'all'
                    ? 'bg-indigo-600 border-indigo-500 text-white shadow-md shadow-indigo-600/15'
                    : 'bg-[#111b21] border-[#2a3942] text-[#8696a0] hover:text-[#d1d7db]'
                }`}
              >
                Todos ({users.length})
              </button>
              <button
                type="button"
                onClick={() => setUserFilterRole('operators')}
                className={`px-3 py-1 rounded-xl text-xs font-semibold border transition-all cursor-pointer ${
                  userFilterRole === 'operators'
                    ? 'bg-indigo-600 border-indigo-500 text-white shadow-md shadow-indigo-600/15'
                    : 'bg-[#111b21] border-[#2a3942] text-[#8696a0] hover:text-[#d1d7db]'
                }`}
              >
                Operadores ({users.filter(u => u.role === 'operator').length})
              </button>
              <button
                type="button"
                onClick={() => setUserFilterRole('managers')}
                className={`px-3 py-1 rounded-xl text-xs font-semibold border transition-all cursor-pointer ${
                  userFilterRole === 'managers'
                    ? 'bg-indigo-600 border-indigo-500 text-white shadow-md shadow-indigo-600/15'
                    : 'bg-[#111b21] border-[#2a3942] text-[#8696a0] hover:text-[#d1d7db]'
                }`}
              >
                Gerentes / Admins ({users.filter(u => u.role !== 'operator').length})
              </button>
              <button
                type="button"
                onClick={() => setUserFilterRole('with_cargo')}
                className={`px-3 py-1 rounded-xl text-xs font-semibold border transition-all cursor-pointer ${
                  userFilterRole === 'with_cargo'
                    ? 'bg-indigo-600 border-indigo-500 text-white shadow-md shadow-indigo-600/15'
                    : 'bg-[#111b21] border-[#2a3942] text-[#8696a0] hover:text-[#d1d7db]'
                }`}
              >
                👔 Com Cargo ({users.filter(u => !!u.cargo_id).length})
              </button>
              <button
                type="button"
                onClick={() => setUserFilterRole('with_pin')}
                className={`px-3 py-1 rounded-xl text-xs font-semibold border transition-all cursor-pointer ${
                  userFilterRole === 'with_pin'
                    ? 'bg-indigo-600 border-indigo-500 text-white shadow-md shadow-indigo-600/15'
                    : 'bg-[#111b21] border-[#2a3942] text-[#8696a0] hover:text-[#d1d7db]'
                }`}
              >
                🔑 Com PIN ({users.filter(u => !!u.pin).length})
              </button>
            </div>

            {/* Linha 2 de Filtros: Turnos (Café, Almoço, Jantar) + Setor */}
            <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-[#2a3942]/30 text-xs">
              {/* Filtro de Turnos */}
              <div className="flex items-center gap-1.5 flex-wrap">
                <span className="text-[11px] font-bold text-[#8696a0] uppercase mr-1">Turno:</span>
                <button
                  type="button"
                  onClick={() => setUserFilterShift('all')}
                  className={`px-2.5 py-1 rounded-xl text-xs font-semibold border transition-all cursor-pointer ${
                    userFilterShift === 'all'
                      ? 'bg-amber-600 border-amber-500 text-white shadow-md'
                      : 'bg-[#111b21] border-[#2a3942] text-[#8696a0] hover:text-[#d1d7db]'
                  }`}
                >
                  Todos Turnos
                </button>
                <button
                  type="button"
                  onClick={() => setUserFilterShift('cafe')}
                  className={`px-2.5 py-1 rounded-xl text-xs font-semibold border transition-all cursor-pointer flex items-center gap-1 ${
                    userFilterShift === 'cafe'
                      ? 'bg-amber-600 border-amber-500 text-white shadow-md'
                      : 'bg-[#111b21] border-[#2a3942] text-amber-400 hover:bg-[#182229]'
                  }`}
                >
                  ☕ Café <span className="text-[10px] opacity-75">(07:30-11:00)</span>
                </button>
                <button
                  type="button"
                  onClick={() => setUserFilterShift('almoco')}
                  className={`px-2.5 py-1 rounded-xl text-xs font-semibold border transition-all cursor-pointer flex items-center gap-1 ${
                    userFilterShift === 'almoco'
                      ? 'bg-amber-600 border-amber-500 text-white shadow-md'
                      : 'bg-[#111b21] border-[#2a3942] text-amber-400 hover:bg-[#182229]'
                  }`}
                >
                  🍱 Almoço <span className="text-[10px] opacity-75">(11:00-17:00)</span>
                </button>
                <button
                  type="button"
                  onClick={() => setUserFilterShift('jantar')}
                  className={`px-2.5 py-1 rounded-xl text-xs font-semibold border transition-all cursor-pointer flex items-center gap-1 ${
                    userFilterShift === 'jantar'
                      ? 'bg-amber-600 border-amber-500 text-white shadow-md'
                      : 'bg-[#111b21] border-[#2a3942] text-amber-400 hover:bg-[#182229]'
                  }`}
                >
                  🌙 Jantar <span className="text-[10px] opacity-75">(17:00-23:00)</span>
                </button>
              </div>

              {/* Seletor de Setor Operacional */}
              <div className="flex items-center gap-1.5 ml-auto">
                <span className="text-[11px] font-bold text-[#8696a0] uppercase">Setor:</span>
                <select
                  value={userFilterSector}
                  onChange={e => setUserFilterSector(e.target.value)}
                  className="bg-[#111b21] border border-[#2a3942] text-xs text-white rounded-xl px-2.5 py-1 focus:outline-none focus:border-indigo-500 font-semibold cursor-pointer"
                >
                  <option value="all">Todos os Setores</option>
                  {sectors.map(sec => (
                    <option key={sec.id} value={sec.id}>
                      🏢 {sec.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </div>

          {/* Listagem de Colaboradores em Largura Total */}
          {loading ? (
            <div className="p-12 text-center text-[#8696a0] bg-[#202c33]/50 rounded-3xl border border-[#2a3942]/40 animate-pulse">
              Carregando membros da equipe...
            </div>
          ) : users.length === 0 ? (
            <div className="p-12 text-center text-[#8696a0] bg-[#202c33]/40 rounded-3xl border border-dashed border-[#2a3942]/60">
              Nenhum colaborador encontrado. Eles devem ser vinculados via Supabase Auth primeiro.
            </div>
          ) : (
            <>
              {/* 1. MODO DE VISUALIZAÇÃO EM GRADE (CARDS) */}
              {userViewMode === 'grid' && (
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 animate-in fade-in duration-200">
                  {users
                    .filter(user => {
                      const query = userSearchTerm.trim().toLowerCase();
                      if (query && !(user.name?.toLowerCase().includes(query) || user.email?.toLowerCase().includes(query) || user.pin?.includes(query))) return false;
                      if (userFilterRole === 'operators' && user.role !== 'operator') return false;
                      if (userFilterRole === 'managers' && (user.role !== 'manager' && user.role !== 'company_admin' && user.role !== 'super_admin')) return false;
                      if (userFilterRole === 'with_cargo' && !user.cargo_id) return false;
                      if (userFilterRole === 'with_pin' && !user.pin) return false;
                      if (userFilterSector !== 'all' && (!user.sector_permissions || !user.sector_permissions.includes(userFilterSector))) return false;
                      if (userFilterShift !== 'all') {
                        if (!user.cargo_id) return false;
                        const userCargo = cargos.find(c => c.id === user.cargo_id);
                        if (!userCargo) return false;
                        const shifts = userCargo.shifts && userCargo.shifts.length > 0 ? userCargo.shifts : userCargo.shift_period ? [userCargo.shift_period] : [];
                        if (!shifts.includes(userFilterShift)) return false;
                      }
                      return true;
                    })
                    .map((user) => {
                      const initials = getInitials(user.name);
                      const avatarBg = getAvatarGradient(user.name);
                      const assignedCargo = user.cargo_id ? cargos.find(c => c.id === user.cargo_id) : null;

                      return (
                        <div 
                          key={user.id}
                          className={`bg-[#202c33]/90 backdrop-blur-md rounded-[28px] border p-5 transition-all duration-200 relative flex flex-col justify-between hover:-translate-y-1 hover:border-indigo-500/40 hover:shadow-xl hover:shadow-indigo-500/5 group ${editingUser?.id === user.id ? 'border-indigo-500 shadow-indigo-500/10 shadow-lg' : 'border-[#2a3942]/70'}`}
                        >
                          <div>
                            {/* Top Bar do Card: Avatar + Nome + Role */}
                            <div className="flex items-start gap-3">
                              <div className={`w-11 h-11 rounded-2xl bg-gradient-to-br ${avatarBg} flex items-center justify-center font-black text-sm shadow-md shrink-0 border border-white/10`}>
                                {initials}
                              </div>
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center justify-between gap-1">
                                  <h3 className="font-bold text-white text-base truncate group-hover:text-indigo-300 transition-colors">
                                    {user.name}
                                  </h3>
                                  <span className={`text-[9px] px-2 py-0.5 rounded-full font-extrabold uppercase shrink-0 ${
                                    user.role === 'company_admin' || user.role === 'super_admin' ? 'bg-indigo-500/20 text-indigo-400 border border-indigo-500/30' :
                                    user.role === 'manager' ? 'bg-amber-500/20 text-amber-300 border border-amber-500/30' : 'bg-slate-500/20 text-slate-300 border border-slate-500/30'
                                  }`}>
                                    {user.role === 'company_admin' ? 'Admin' :
                                     user.role === 'manager' ? 'Gerente' : 'Operador'}
                                  </span>
                                </div>
                                <p className="text-xs text-[#8696a0] truncate">{user.email}</p>
                              </div>
                            </div>

                            {/* Lista de Atributos do Colaborador */}
                            <div className="mt-4 pt-3 border-t border-[#2a3942]/40 space-y-2 text-xs text-[#8696a0]">
                              {/* PIN */}
                              <div className={`flex items-center justify-between px-2.5 py-1.5 rounded-xl border ${
                                user.pin && duplicatePins.has(user.pin)
                                  ? 'bg-rose-500/10 border-rose-500/40'
                                  : 'bg-[#111b21]/70 border-[#2a3942]/40'
                              }`}>
                                <span className="flex items-center gap-1.5 text-xs text-[#8696a0]">
                                  <KeyRound size={13} className={user.pin && duplicatePins.has(user.pin) ? "text-rose-400" : "text-amber-400"} />
                                  PIN de Acesso:
                                </span>
                                {user.pin ? (
                                  duplicatePins.has(user.pin) ? (
                                    <span className="font-mono font-extrabold text-rose-300 bg-rose-500/20 border border-rose-500/40 px-2 py-0.5 rounded-lg tracking-widest text-[11px] flex items-center gap-1 animate-pulse" title="Atenção: Este PIN está duplicado! Altere para um PIN único.">
                                      <AlertTriangle size={11} className="text-rose-400" /> {user.pin} (Duplicado)
                                    </span>
                                  ) : (
                                    <span className="font-mono font-extrabold text-amber-300 bg-amber-500/10 border border-amber-500/20 px-2 py-0.5 rounded-lg tracking-widest text-xs">
                                      {user.pin}
                                    </span>
                                  )
                                ) : (
                                  <span className="text-slate-500 italic text-[11px]">Não Definido</span>
                                )}
                              </div>

                              {/* Cargo */}
                              <div className="flex items-center justify-between bg-[#111b21]/70 px-2.5 py-1.5 rounded-xl border border-[#2a3942]/40">
                                <span className="flex items-center gap-1.5 text-xs text-[#8696a0] shrink-0">
                                  <Briefcase size={13} className="text-indigo-400" />
                                  Cargo Operacional:
                                </span>
                                {assignedCargo ? (
                                  <span className="inline-flex items-center gap-1 bg-indigo-500/20 text-indigo-300 border border-indigo-500/30 px-2 py-0.5 rounded-lg text-[11px] font-bold truncate max-w-[150px]">
                                    👔 {assignedCargo.name}
                                  </span>
                                ) : (
                                  <span className="text-slate-500 italic text-[11px]">Não Definido</span>
                                )}
                              </div>

                              {/* Filiais */}
                              <p className="flex items-center gap-1.5 truncate">
                                <Building2 size={13} className="text-slate-400 shrink-0" />
                                Filiais: <span className="text-[#d1d7db] font-medium">{
                                  user.unit_permissions && user.unit_permissions.length > 0 
                                    ? user.unit_permissions.map(uId => units.find(un => un.id === uId)?.name).filter(Boolean).join(', ')
                                    : 'Sem Filial'
                                }</span>
                              </p>

                              {/* Setores */}
                              <p className="flex items-center gap-1.5 truncate">
                                <Building2 size={13} className="text-slate-400 shrink-0" />
                                Setores: <span className="text-[#d1d7db] font-medium">{
                                  user.sector_permissions && user.sector_permissions.length > 0
                                    ? user.sector_permissions.map(sId => sectors.find(se => se.id === sId)?.name).filter(Boolean).join(', ')
                                    : 'Todos/Nenhum'
                                }</span>
                              </p>
                            </div>
                          </div>

                          {/* Botões de Ação */}
                          <div className="flex gap-2 mt-4 pt-4 border-t border-[#2a3942]/40">
                            <button
                              onClick={() => setEditingUser(user)}
                              className="flex-1 bg-[#2a3942] hover:bg-indigo-600 text-[#d1d7db] hover:text-white text-xs font-semibold py-2.5 rounded-xl flex items-center justify-center gap-1.5 transition-all shadow-sm cursor-pointer active:scale-95"
                            >
                              <Edit2 size={12} /> Configurar Acessos
                            </button>
                            <button
                              onClick={() => deleteUser(user.id)}
                              disabled={user.role === 'company_admin'}
                              className="bg-rose-500/10 hover:bg-rose-500/20 text-rose-400 disabled:opacity-20 disabled:cursor-not-allowed text-xs font-semibold px-3 py-2.5 rounded-xl transition-all border border-rose-500/10 cursor-pointer active:scale-95"
                              title={user.role === 'company_admin' ? 'Administrador principal não pode ser excluído' : 'Excluir colaborador'}
                            >
                              <Trash2 size={13} />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                </div>
              )}

              {/* 2. MODO DE VISUALIZAÇÃO EM LISTA (TABELA ULTRA COMPACTA & FLUIDA) */}
              {userViewMode === 'list' && (
                <div className="bg-[#202c33]/70 backdrop-blur-md rounded-2xl border border-[#2a3942]/70 overflow-hidden shadow-lg animate-in fade-in duration-200">
                  <div className="divide-y divide-[#2a3942]/50">
                    {users
                      .filter(user => {
                        const query = userSearchTerm.trim().toLowerCase();
                        if (query && !(user.name?.toLowerCase().includes(query) || user.email?.toLowerCase().includes(query) || user.pin?.includes(query))) return false;
                        if (userFilterRole === 'operators' && user.role !== 'operator') return false;
                        if (userFilterRole === 'managers' && (user.role !== 'manager' && user.role !== 'company_admin' && user.role !== 'super_admin')) return false;
                        if (userFilterRole === 'with_cargo' && !user.cargo_id) return false;
                        if (userFilterRole === 'with_pin' && !user.pin) return false;
                        if (userFilterSector !== 'all' && (!user.sector_permissions || !user.sector_permissions.includes(userFilterSector))) return false;
                        if (userFilterShift !== 'all') {
                          if (!user.cargo_id) return false;
                          const userCargo = cargos.find(c => c.id === user.cargo_id);
                          if (!userCargo) return false;
                          const shifts = userCargo.shifts && userCargo.shifts.length > 0 ? userCargo.shifts : userCargo.shift_period ? [userCargo.shift_period] : [];
                          if (!shifts.includes(userFilterShift)) return false;
                        }
                        return true;
                      })
                      .map((user) => {
                        const initials = getInitials(user.name);
                        const avatarBg = getAvatarGradient(user.name);
                        const assignedCargo = user.cargo_id ? cargos.find(c => c.id === user.cargo_id) : null;
                        const assignedUnits = user.unit_permissions && user.unit_permissions.length > 0 
                          ? user.unit_permissions.map(uId => units.find(un => un.id === uId)?.name).filter(Boolean)
                          : [];
                        const assignedSectors = user.sector_permissions && user.sector_permissions.length > 0
                          ? user.sector_permissions.map(sId => sectors.find(se => se.id === sId)?.name).filter(Boolean)
                          : [];

                        return (
                          <div 
                            key={user.id}
                            className={`p-4 transition-all hover:bg-[#2a3942]/30 flex flex-col lg:flex-row lg:items-center justify-between gap-4 ${
                              editingUser?.id === user.id ? 'bg-indigo-500/10 border-l-4 border-indigo-500' : ''
                            }`}
                          >
                            {/* Coluna 1: Avatar, Nome, E-mail & Role */}
                            <div className="flex items-center gap-3 min-w-[240px] flex-1">
                              <div className={`w-10 h-10 rounded-2xl bg-gradient-to-br ${avatarBg} flex items-center justify-center font-black text-xs shadow-md shrink-0 border border-white/10 text-white`}>
                                {initials}
                              </div>
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-2 flex-wrap">
                                  <span className="font-bold text-white text-sm truncate hover:text-indigo-300 transition-colors">
                                    {user.name}
                                  </span>
                                  <span className={`text-[9px] px-2 py-0.5 rounded-full font-extrabold uppercase shrink-0 ${
                                    user.role === 'company_admin' || user.role === 'super_admin' ? 'bg-indigo-500/20 text-indigo-400 border border-indigo-500/30' :
                                    user.role === 'manager' ? 'bg-amber-500/20 text-amber-300 border border-amber-500/30' : 'bg-slate-500/20 text-slate-300 border border-slate-500/30'
                                  }`}>
                                    {user.role === 'company_admin' ? 'Admin' :
                                     user.role === 'manager' ? 'Gerente' : 'Operador'}
                                  </span>
                                </div>
                                <p className="text-xs text-[#8696a0] truncate">{user.email || 'Sem e-mail cadastrado'}</p>
                              </div>
                            </div>

                            {/* Coluna 2: PIN de Acesso */}
                            <div className="min-w-[130px] flex items-center gap-2">
                              <div className="text-xs">
                                <span className="text-[10px] text-[#8696a0] block font-bold uppercase tracking-wider mb-0.5 flex items-center gap-1">
                                  <KeyRound size={11} className={user.pin && duplicatePins.has(user.pin) ? "text-rose-400" : "text-amber-400"} />
                                  PIN
                                </span>
                                {user.pin ? (
                                  duplicatePins.has(user.pin) ? (
                                    <span className="font-mono font-extrabold text-rose-300 bg-rose-500/20 border border-rose-500/40 px-2 py-0.5 rounded-lg tracking-widest text-xs inline-flex items-center gap-1 animate-pulse" title="PIN Duplicado!">
                                      <AlertTriangle size={11} /> {user.pin}
                                    </span>
                                  ) : (
                                    <span className="font-mono font-extrabold text-amber-300 bg-amber-500/10 border border-amber-500/20 px-2 py-0.5 rounded-lg tracking-widest text-xs inline-block">
                                      {user.pin}
                                    </span>
                                  )
                                ) : (
                                  <span className="text-slate-500 italic text-xs">Não Definido</span>
                                )}
                              </div>
                            </div>

                            {/* Coluna 3: Cargo Operacional */}
                            <div className="min-w-[160px] flex items-center gap-2">
                              <div className="text-xs">
                                <span className="text-[10px] text-[#8696a0] block font-bold uppercase tracking-wider mb-0.5 flex items-center gap-1">
                                  <Briefcase size={11} className="text-indigo-400" />
                                  Cargo
                                </span>
                                {assignedCargo ? (
                                  <span className="inline-flex items-center gap-1 bg-indigo-500/20 text-indigo-300 border border-indigo-500/30 px-2.5 py-0.5 rounded-lg text-xs font-bold truncate max-w-[170px]">
                                    👔 {assignedCargo.name}
                                  </span>
                                ) : (
                                  <span className="text-slate-500 italic text-xs">Sem Cargo</span>
                                )}
                              </div>
                            </div>

                            {/* Coluna 4: Filiais & Setores */}
                            <div className="min-w-[180px] flex-1">
                              <div className="space-y-1 text-xs text-[#8696a0]">
                                <div className="flex items-center gap-1.5 truncate">
                                  <Building2 size={12} className="text-slate-400 shrink-0" />
                                  <span className="text-[#d1d7db] font-medium truncate">
                                    {assignedUnits.length > 0 ? assignedUnits.join(', ') : 'Sem Filial'}
                                  </span>
                                </div>
                                <div className="flex items-center gap-1.5 truncate text-[11px]">
                                  <span className="text-slate-500 shrink-0">Setores:</span>
                                  <span className="text-[#8696a0] truncate">
                                    {assignedSectors.length > 0 ? assignedSectors.join(', ') : 'Todos/Nenhum'}
                                  </span>
                                </div>
                              </div>
                            </div>

                            {/* Coluna 5: Botões de Ação */}
                            <div className="flex items-center gap-1.5 shrink-0">
                              <button
                                onClick={() => setEditingUser(user)}
                                className="bg-[#2a3942] hover:bg-indigo-600 text-[#d1d7db] hover:text-white px-3 py-2 rounded-xl text-xs font-semibold flex items-center gap-1.5 transition-all shadow-sm cursor-pointer active:scale-95"
                              >
                                <Edit2 size={12} />
                                <span>Acessos</span>
                              </button>
                              <button
                                onClick={() => deleteUser(user.id)}
                                disabled={user.role === 'company_admin'}
                                className="bg-rose-500/10 hover:bg-rose-500/20 text-rose-400 disabled:opacity-20 disabled:cursor-not-allowed p-2 rounded-xl transition-all border border-rose-500/20 cursor-pointer active:scale-95"
                                title={user.role === 'company_admin' ? 'Administrador principal não pode ser excluído' : 'Excluir colaborador'}
                              >
                                <Trash2 size={13} />
                              </button>
                            </div>
                          </div>
                        );
                      })}
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* MODAL OVERLAY CENTRALIZADA: EDIÇÃO DE PERMISSÕES DO COLABORADOR */}
      {editingUser && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-sm animate-in fade-in duration-200">
          <div className="bg-[#202c33] border border-[#2a3942] rounded-[32px] p-6 shadow-2xl max-w-2xl w-full max-h-[90vh] overflow-y-auto styled-scrollbar animate-in zoom-in-95 duration-200">
            <div className="flex justify-between items-center border-b border-[#2a3942]/60 pb-3 mb-4">
              <h3 className="font-semibold text-white text-md flex items-center gap-1.5">
                <Shield size={16} className="text-indigo-400" />
                {editingUser.id ? `Gerenciar Permissões de ${editingUser.name || 'Colaborador'}` : 'Cadastrar Novo Membro da Equipe'}
              </h3>
              <button onClick={() => setEditingUser(null)} className="p-1 hover:bg-white/10 rounded-lg text-[#8696a0] hover:text-white transition-all cursor-pointer">
                <X size={16} />
              </button>
            </div>

            <div className="space-y-4">
              {/* Nome / Email / Telefone */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-medium text-[#8696a0] mb-1">Nome Completo *</label>
                  <input
                    type="text"
                    value={editingUser.name || ''}
                    onChange={e => setEditingUser(p => ({ ...p, name: e.target.value }))}
                    placeholder="Ex: Carlos Silva"
                    className="w-full bg-[#111b21] border border-[#2a3942] rounded-xl px-3 py-2 text-sm text-white placeholder-[#8696a0] focus:outline-none focus:border-indigo-500 font-medium"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#8696a0] mb-1">E-mail Corporativo *</label>
                  <input
                    type="email"
                    value={editingUser.email || ''}
                    onChange={e => setEditingUser(p => ({ ...p, email: e.target.value }))}
                    placeholder="exemplo@burguerplus.com.br"
                    className="w-full bg-[#111b21] border border-[#2a3942] rounded-xl px-3 py-2 text-sm text-white placeholder-[#8696a0] focus:outline-none focus:border-indigo-500 font-medium"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#8696a0] mb-1">Telefone / WhatsApp</label>
                  <input
                    type="text"
                    value={editingUser.phone || ''}
                    onChange={e => setEditingUser(p => ({ ...p, phone: e.target.value }))}
                    placeholder="Ex: (11) 99999-9999"
                    className="w-full bg-[#111b21] border border-[#2a3942] rounded-xl px-3 py-2 text-sm text-white placeholder-[#8696a0] focus:outline-none focus:border-indigo-500 font-medium"
                  />
                </div>
              </div>

              {/* PIN */}
              <div>
                <label className="block text-xs font-medium text-[#8696a0] mb-1">
                  PIN de Acesso Rápido (5 dígitos numéricos) {editingUser.id ? '(protegido contra perda acidental)' : '*'}
                </label>
                <input
                  type="text"
                  maxLength={5}
                  value={editingUser.pin || ''}
                  onChange={e => {
                    const cleanVal = e.target.value.replace(/\D/g, '');
                    setEditingUser(p => ({ ...p, pin: cleanVal }));
                  }}
                  placeholder="Ex: 12345"
                  className={`w-full bg-[#111b21] border rounded-xl px-3 py-2.5 text-sm tracking-widest font-mono focus:outline-none transition-all text-center font-bold ${
                    editingUser.pin && users.some(u => u.id !== editingUser.id && u.pin === editingUser.pin)
                      ? 'border-rose-500 text-rose-300 focus:border-rose-500'
                      : 'border-[#2a3942] text-white focus:border-indigo-500'
                  }`}
                />
                <span className="text-[10px] text-[#8696a0] block mt-1">Usado para troca rápida de operadores em tablets fixos na cozinha.</span>

                {/* Banner de alerta de PIN duplicado */}
                {editingUser.pin && (() => {
                  const conflictingUser = users.find(u => u.id !== editingUser.id && u.pin === editingUser.pin);
                  if (!conflictingUser) return null;
                  return (
                    <div className="mt-2 bg-rose-500/10 border border-rose-500/30 rounded-xl p-2.5 flex items-center gap-2 text-xs text-rose-300 animate-in fade-in duration-200">
                      <AlertTriangle size={16} className="text-rose-400 shrink-0" />
                      <div>
                        <span className="font-bold block text-rose-400">⚠️ PIN Já Cadastrado!</span>
                        <span>O PIN "<strong>{editingUser.pin}</strong>" já está em uso pelo colaborador <strong>{conflictingUser.name}</strong>. Cada colaborador deve ter um PIN exclusivo de 5 dígitos.</span>
                      </div>
                    </div>
                  );
                })()}
              </div>

              {/* Perfil de Acesso */}
              <div>
                <label className="block text-xs font-medium text-[#8696a0] mb-1">Perfil de Acesso *</label>
                <select
                  value={editingUser.role || 'operator'}
                  onChange={e => setEditingUser(p => ({ ...p, role: e.target.value as any }))}
                  className="w-full bg-[#111b21] border border-[#2a3942] rounded-xl px-3 py-2.5 text-sm text-[#d1d7db] focus:outline-none focus:border-indigo-500 transition-all"
                >
                  <option value="operator">Operador (Apenas executa rotinas)</option>
                  <option value="manager">Gerente de Unidade (Visualiza rotinas de filiais específicas)</option>
                  <option value="company_admin">Administrador (Acesso total)</option>
                </select>
              </div>

              {/* Cargo Operacional */}
              <div>
                <label className="block text-xs font-medium text-[#8696a0] mb-1">Cargo Operacional (Escala de Trabalho)</label>
                <select
                  value={editingUser.cargo_id || ''}
                  onChange={e => setEditingUser(p => ({ ...p, cargo_id: e.target.value || null }))}
                  className="w-full bg-[#111b21] border border-[#2a3942] rounded-xl px-3 py-2.5 text-sm text-[#d1d7db] focus:outline-none focus:border-indigo-500 transition-all font-semibold"
                >
                  <option value="">Não Definido / Nenhum (Sem Cargo)</option>
                  {cargos.map(cargo => (
                    <option key={cargo.id} value={cargo.id}>
                      👔 {cargo.name} ({cargo.start_time?.slice(0, 5)} - {cargo.end_time?.slice(0, 5)})
                    </option>
                  ))}
                </select>
                <span className="text-[10px] text-[#8696a0] block mt-1">Define os dias, horários e pausas em que o colaborador está de escala.</span>

                {/* Card Explicativo de Preview do Cargo Selecionado */}
                {editingUser.cargo_id && (() => {
                  const selectedCargo = cargos.find(c => c.id === editingUser.cargo_id);
                  if (!selectedCargo) return null;
                  const hours = calculateCargoHours(selectedCargo);

                  return (
                    <div className="mt-2.5 bg-[#111b21] border border-indigo-500/30 rounded-2xl p-3 space-y-2 animate-in fade-in duration-200">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-bold text-white flex items-center gap-1.5">
                          <Briefcase size={14} className="text-indigo-400" />
                          {selectedCargo.name}
                        </span>
                        <div className="flex gap-1">
                          {(selectedCargo.shifts && selectedCargo.shifts.length > 0 ? selectedCargo.shifts : selectedCargo.shift_period ? [selectedCargo.shift_period] : []).map((s, idx) => (
                            <span key={idx} className="text-[9px] px-1.5 py-0.5 rounded-full font-bold bg-indigo-500/20 text-indigo-300 border border-indigo-500/30">
                              {s === 'cafe' ? '☕ Café' : s === 'almoco' ? '🍱 Almoço' : s === 'jantar' ? '🌙 Jantar' : s}
                            </span>
                          ))}
                        </div>
                      </div>

                      <div className="text-[11px] text-[#8696a0] space-y-1 pt-1 border-t border-[#2a3942]/50">
                        <p className="flex justify-between">
                          <span>Jornada Diária:</span>
                          <span className="text-white font-medium">{selectedCargo.start_time?.slice(0, 5)} - {selectedCargo.end_time?.slice(0, 5)} ({hours.formattedDaily} líq.)</span>
                        </p>
                        <p className="flex justify-between">
                          <span>Dias da Semana:</span>
                          <span className="text-[#d1d7db] font-medium">
                            {selectedCargo.work_days && selectedCargo.work_days.length > 0
                              ? selectedCargo.work_days.map(d => DAYS_OF_WEEK.find(day => day.key === d)?.short).filter(Boolean).join(', ')
                              : 'Sem dias definidos'}
                          </span>
                        </p>
                        {selectedCargo.breaks && selectedCargo.breaks.length > 0 && (
                          <p className="flex justify-between">
                            <span>Pausas/Intervalos:</span>
                            <span className="text-amber-300 font-medium">
                              {selectedCargo.breaks.map(b => `${b.title || 'Pausa'}: ${b.start_time?.slice(0, 5)}-${b.end_time?.slice(0, 5)}`).join(' | ')}
                            </span>
                          </p>
                        )}
                      </div>
                    </div>
                  );
                })()}
              </div>

              {/* Permissões de Filiais */}
              <div>
                <label className="block text-xs font-medium text-[#8696a0] mb-1.5">Vincular a Filiais Operacionais *</label>
                <div className="bg-[#111b21] rounded-2xl border border-[#2a3942]/60 p-3 max-h-[140px] overflow-y-auto styled-scrollbar space-y-2">
                  {units.map(unit => {
                    const isChecked = editingUser.unit_permissions?.includes(unit.id) || false;
                    return (
                      <label key={unit.id} className="flex items-center gap-2 cursor-pointer py-0.5">
                        <input
                          type="checkbox"
                          checked={isChecked}
                          onChange={() => {
                            const currentPerms = editingUser.unit_permissions || [];
                            const newPerms = isChecked 
                              ? currentPerms.filter(id => id !== unit.id)
                              : [...currentPerms, unit.id];
                            setEditingUser(p => ({ ...p, unit_permissions: newPerms }));
                          }}
                          className="rounded border-[#2a3942] text-indigo-600 focus:ring-0 bg-transparent"
                        />
                        <span className="text-xs text-slate-300">{unit.name}</span>
                      </label>
                    );
                  })}
                </div>
              </div>

              {/* Permissões de Setores */}
              <div>
                <label className="block text-xs font-medium text-[#8696a0] mb-1.5">Setores de Atuação (Se aplicável)</label>
                <div className="bg-[#111b21] rounded-2xl border border-[#2a3942]/60 p-3 max-h-[140px] overflow-y-auto styled-scrollbar space-y-2">
                  {sectors.map(sector => {
                    const isChecked = editingUser.sector_permissions?.includes(sector.id) || false;
                    const parentUnit = units.find(u => u.id === sector.unit_id);
                    return (
                      <label key={sector.id} className="flex items-center gap-2 cursor-pointer py-0.5">
                        <input
                          type="checkbox"
                          checked={isChecked}
                          onChange={() => {
                            const currentPerms = editingUser.sector_permissions || [];
                            const newPerms = isChecked
                              ? currentPerms.filter(id => id !== sector.id)
                              : [...currentPerms, sector.id];
                            setEditingUser(p => ({ ...p, sector_permissions: newPerms }));
                          }}
                          className="rounded border-[#2a3942] text-indigo-600 focus:ring-0 bg-transparent"
                        />
                        <span className="text-xs text-slate-300">
                          {sector.name} <span className="text-[10px] text-[#8696a0]">({parentUnit?.name})</span>
                        </span>
                      </label>
                    );
                  })}
                </div>
              </div>

              <div className="flex gap-2 pt-4 border-t border-[#2a3942]/40">
                <button
                  onClick={saveUser}
                  disabled={saving}
                  className="flex-1 bg-indigo-600 hover:bg-indigo-700 text-white font-semibold py-2.5 rounded-xl transition-all disabled:opacity-50 flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  {saving ? 'Salvando...' : 'Salvar Permissões'}
                </button>
                <button
                  onClick={() => setEditingUser(null)}
                  className="bg-[#2a3942] hover:bg-[#3b4a54] text-[#d1d7db] px-4 py-2.5 rounded-xl transition-all cursor-pointer"
                >
                  Cancelar
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* CONTEÚDO DA ABA: CARGOS */}
      {activeTab === 'cargos' && (
        <div className="space-y-5 animate-in fade-in duration-200">
          {renderHrWorkforceCallout()}

          <div className={`grid grid-cols-1 ${editingCargo ? 'lg:grid-cols-3' : 'grid-cols-1'} gap-6 items-start`}>
          
              {/* Listagem dos Cargos */}
          <div className={`${editingCargo ? 'lg:col-span-2' : 'col-span-1'} space-y-4`}>
            {/* Barra de Controle de Cargos: Busca, Filtros, Toggle de Visualização e Novo Cargo */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-[#202c33]/50 p-3.5 rounded-2xl border border-[#2a3942]/60">
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="text-base font-bold text-[#e9edef] flex items-center gap-2 shrink-0">
                  <Briefcase size={18} className="text-indigo-400" />
                  Lista de Cargos Operacionais
                  <span className="text-xs bg-indigo-500/20 text-indigo-300 px-2 py-0.5 rounded-full font-bold border border-indigo-500/30">
                    {cargos.filter(cargo => {
                      if (cargoSearchTerm.trim()) {
                        const q = cargoSearchTerm.trim().toLowerCase();
                        const matchName = cargo.name?.toLowerCase().includes(q);
                        const matchShifts = (cargo.shifts || []).some(s => s.toLowerCase().includes(q));
                        const matchUsers = users.some(u => u.cargo_id === cargo.id && (u.name?.toLowerCase().includes(q) || u.email?.toLowerCase().includes(q)));
                        if (!matchName && !matchShifts && !matchUsers) return false;
                      }
                      if (cargoFilterShift !== 'all') {
                        const shifts = cargo.shifts && cargo.shifts.length > 0 ? cargo.shifts : cargo.shift_period ? [cargo.shift_period] : [];
                        if (!shifts.includes(cargoFilterShift)) return false;
                      }
                      if (cargoFilterStatus === 'active' && cargo.is_active === false) return false;
                      if (cargoFilterStatus === 'inactive' && cargo.is_active !== false) return false;
                      return true;
                    }).length}
                  </span>
                </h2>

                {/* Filtro de Status (Todos / Ativos / Inativos) */}
                <div className="flex items-center bg-[#111b21] p-0.5 rounded-xl border border-[#2a3942]/60">
                  <button
                    type="button"
                    onClick={() => setCargoFilterStatus('all')}
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition-all cursor-pointer ${
                      cargoFilterStatus === 'all'
                        ? 'bg-indigo-600 text-white shadow-sm'
                        : 'text-[#8696a0] hover:text-[#d1d7db]'
                    }`}
                  >
                    Todos ({cargos.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setCargoFilterStatus('active')}
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition-all cursor-pointer flex items-center gap-1 ${
                      cargoFilterStatus === 'active'
                        ? 'bg-emerald-600 text-white shadow-sm'
                        : 'text-emerald-400 hover:text-emerald-300'
                    }`}
                  >
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-400"></span>
                    Ativos ({cargos.filter(c => c.is_active !== false).length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setCargoFilterStatus('inactive')}
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition-all cursor-pointer flex items-center gap-1 ${
                      cargoFilterStatus === 'inactive'
                        ? 'bg-slate-600 text-white shadow-sm'
                        : 'text-slate-400 hover:text-slate-300'
                    }`}
                  >
                    <span className="w-1.5 h-1.5 rounded-full bg-slate-400"></span>
                    Inativos ({cargos.filter(c => c.is_active === false).length})
                  </button>
                </div>

                {/* Filtro de Turnos */}
                <div className="flex items-center bg-[#111b21] p-0.5 rounded-xl border border-[#2a3942]/60">
                  <button
                    type="button"
                    onClick={() => setCargoFilterShift('all')}
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition-all cursor-pointer ${
                      cargoFilterShift === 'all'
                        ? 'bg-indigo-600 text-white shadow-sm'
                        : 'text-[#8696a0] hover:text-[#d1d7db]'
                    }`}
                  >
                    Turnos: Todos
                  </button>
                  <button
                    type="button"
                    onClick={() => setCargoFilterShift('cafe')}
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition-all cursor-pointer ${
                      cargoFilterShift === 'cafe'
                        ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40'
                        : 'text-[#8696a0] hover:text-amber-300'
                    }`}
                  >
                    ☕ Café
                  </button>
                  <button
                    type="button"
                    onClick={() => setCargoFilterShift('almoco')}
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition-all cursor-pointer ${
                      cargoFilterShift === 'almoco'
                        ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                        : 'text-[#8696a0] hover:text-emerald-300'
                    }`}
                  >
                    🍱 Almoço
                  </button>
                  <button
                    type="button"
                    onClick={() => setCargoFilterShift('jantar')}
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition-all cursor-pointer ${
                      cargoFilterShift === 'jantar'
                        ? 'bg-indigo-500/20 text-indigo-300 border border-indigo-500/40'
                        : 'text-[#8696a0] hover:text-indigo-300'
                    }`}
                  >
                    🌙 Jantar
                  </button>
                </div>
              </div>

              <div className="flex items-center gap-2 flex-wrap sm:flex-nowrap">
                {/* Campo de Busca */}
                <div className="relative flex-1 sm:w-48">
                  <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-[#8696a0]" />
                  <input
                    type="text"
                    placeholder="Buscar cargo..."
                    value={cargoSearchTerm}
                    onChange={e => setCargoSearchTerm(e.target.value)}
                    className="w-full bg-[#111b21] border border-[#2a3942] rounded-xl pl-8 pr-3 py-1.5 text-xs text-white placeholder-[#8696a0] focus:outline-none focus:border-indigo-500"
                  />
                  {cargoSearchTerm && (
                    <button
                      onClick={() => setCargoSearchTerm('')}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#8696a0] hover:text-white"
                    >
                      <X size={12} />
                    </button>
                  )}
                </div>

                {/* Alternador de Visualização: Grade vs Lista */}
                <div className="flex items-center bg-[#111b21] p-1 rounded-xl border border-[#2a3942]/60 shrink-0">
                  <button
                    type="button"
                    onClick={() => handleToggleCargoView('grid')}
                    className={`px-2.5 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5 transition-all cursor-pointer ${
                      cargoViewMode === 'grid'
                        ? 'bg-indigo-600 text-white shadow-sm'
                        : 'text-[#8696a0] hover:text-[#d1d7db] hover:bg-white/5'
                    }`}
                    title="Visualização em Grade / Cards"
                  >
                    <LayoutGrid size={14} />
                    <span className="hidden md:inline text-[11px]">Grade</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleToggleCargoView('list')}
                    className={`px-2.5 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5 transition-all cursor-pointer ${
                      cargoViewMode === 'list'
                        ? 'bg-indigo-600 text-white shadow-sm'
                        : 'text-[#8696a0] hover:text-[#d1d7db] hover:bg-white/5'
                    }`}
                    title="Visualização em Lista / Tabela"
                  >
                    <List size={14} />
                    <span className="hidden md:inline text-[11px]">Lista</span>
                  </button>
                </div>

                {!editingCargo && (
                  <button
                    onClick={() => setEditingCargo({ 
                      name: '', 
                      sector_id: sectors[0]?.id || null,
                      is_active: true,
                      scale_regime: '5x2',
                      legal_weekly_hours: 42,
                      legal_daily_minutes: 504,
                      monthly_divisor: 210,
                      start_time: '08:00', 
                      end_time: '18:00', 
                      shifts: ['almoco'],
                      breaks: [{ id: Date.now().toString(), title: 'Almoço', start_time: '14:00', end_time: '15:00' }],
                      work_days: ['seg', 'ter', 'qua', 'qui', 'sex'] 
                    })}
                    className="bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold px-3.5 py-2 rounded-xl flex items-center gap-1.5 transition-all shadow-lg shadow-indigo-500/10 active:scale-95 cursor-pointer shrink-0"
                  >
                    <Plus size={14} /> Novo Cargo
                  </button>
                )}
              </div>
            </div>

            {loading ? (
              <div className="p-12 text-center text-[#8696a0] bg-[#202c33]/50 rounded-3xl border border-[#2a3942]/40 animate-pulse">
                Carregando cargos...
              </div>
            ) : cargos.length === 0 ? (
              <div className="p-12 text-center text-[#8696a0] bg-[#202c33]/40 rounded-3xl border border-dashed border-[#2a3942]/60">
                Nenhum cargo cadastrado. Adicione um cargo para organizar a escala da sua equipe.
              </div>
            ) : (
              <>
                {/* 1. MODO DE VISUALIZAÇÃO EM GRADE (CARDS) */}
                {cargoViewMode === 'grid' && (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4 animate-in fade-in duration-200">
                    {cargos
                      .filter(cargo => {
                        if (cargoSearchTerm.trim()) {
                          const q = cargoSearchTerm.trim().toLowerCase();
                          const matchName = cargo.name?.toLowerCase().includes(q);
                          const matchShifts = (cargo.shifts || []).some(s => s.toLowerCase().includes(q));
                          const matchUsers = users.some(u => u.cargo_id === cargo.id && (u.name?.toLowerCase().includes(q) || u.email?.toLowerCase().includes(q)));
                          if (!matchName && !matchShifts && !matchUsers) return false;
                        }
                        if (cargoFilterShift !== 'all') {
                          const shifts = cargo.shifts && cargo.shifts.length > 0 ? cargo.shifts : cargo.shift_period ? [cargo.shift_period] : [];
                          if (!shifts.includes(cargoFilterShift)) return false;
                        }
                        if (cargoFilterStatus === 'active' && cargo.is_active === false) return false;
                        if (cargoFilterStatus === 'inactive' && cargo.is_active !== false) return false;
                        return true;
                      })
                      .map((cargo) => {
                        const isActive = cargo.is_active !== false;
                        const assignedUsers = users.filter(u => u.cargo_id === cargo.id);

                        return (
                          <div
                            key={cargo.id}
                            className={`rounded-[28px] border p-5 transition-all flex flex-col justify-between hover:shadow-lg relative overflow-hidden ${
                              editingCargo?.id === cargo.id 
                                ? 'border-indigo-500 shadow-indigo-500/10 shadow-lg bg-[#202c33]/90' 
                                : isActive 
                                  ? 'bg-[#202c33]/80 border-[#2a3942]/60 hover:border-indigo-500/40' 
                                  : 'bg-[#151e24]/95 border-2 border-dashed border-amber-500/50 shadow-inner'
                            }`}
                          >
                            <div>
                              {/* Tarja de Aviso Visual de Cargo Pausado */}
                              {!isActive && (
                                <div className="mb-3 bg-gradient-to-r from-amber-500/25 via-amber-500/15 to-amber-500/25 border border-amber-500/40 px-3 py-1.5 rounded-xl flex items-center justify-between gap-2 shadow-sm">
                                  <div className="flex items-center gap-1.5 text-amber-300 font-black text-xs">
                                    <PauseCircle size={15} className="text-amber-400 shrink-0 animate-pulse" />
                                    <span>⏸️ CARGO PAUSADO NA OPERAÇÃO</span>
                                  </div>
                                  <span className="text-[10px] text-amber-200 font-bold bg-amber-500/20 border border-amber-500/30 px-2 py-0.5 rounded-md">
                                    Suspenso
                                  </span>
                                </div>
                              )}

                              <div className="flex justify-between items-start gap-2">
                                <div className="min-w-0">
                                  <h3 className={`font-bold text-base truncate flex items-center gap-1.5 ${isActive ? 'text-white' : 'text-slate-300'}`}>
                                    <Briefcase size={16} className={isActive ? 'text-indigo-400 shrink-0' : 'text-amber-400/90 shrink-0'} />
                                    <span className={!isActive ? 'line-through decoration-amber-500/60 decoration-2 text-slate-300' : ''}>
                                      {cargo.name}
                                    </span>
                                    {!isActive && (
                                      <span className="text-[10px] font-extrabold text-amber-300 bg-amber-500/20 border border-amber-500/40 px-1.5 py-0.5 rounded-md uppercase ml-1">
                                        Pausado
                                      </span>
                                    )}
                                  </h3>
                                </div>
                                <div className="flex flex-wrap gap-1 items-center justify-end shrink-0">
                                  {/* Badge / Botão Interativo de Status */}
                                  <button
                                    type="button"
                                    onClick={(e) => toggleCargoActive(cargo, e)}
                                    title={isActive ? 'Clique para inativar este cargo' : 'Clique para reativar este cargo'}
                                    className={`text-[10px] px-2.5 py-0.5 rounded-full font-bold border transition-all flex items-center gap-1.5 cursor-pointer active:scale-95 ${
                                      isActive 
                                        ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30 hover:bg-emerald-500/25 shadow-sm' 
                                        : 'bg-amber-500/20 text-amber-300 border-amber-500/50 hover:bg-amber-500/30 shadow-sm'
                                    }`}
                                  >
                                    <span className={`w-1.5 h-1.5 rounded-full ${isActive ? 'bg-emerald-400' : 'bg-amber-400'}`} />
                                    {isActive ? 'Ativo' : 'Pausado'}
                                  </button>

                                  {(cargo.shifts && cargo.shifts.length > 0 ? cargo.shifts : cargo.shift_period ? [cargo.shift_period] : []).map((s, idx) => (
                                    <span key={idx} className={`text-[9px] px-2 py-0.5 rounded-full font-bold border ${
                                      s === 'cafe' ? 'bg-amber-500/10 text-amber-300 border-amber-500/20' :
                                      s === 'almoco' ? 'bg-emerald-500/10 text-emerald-300 border-emerald-500/20' :
                                      s === 'jantar' ? 'bg-indigo-500/10 text-indigo-300 border-indigo-500/20' :
                                      'bg-slate-500/10 text-slate-300 border-slate-500/20'
                                    }`}>
                                      {s === 'cafe' ? '☕ Café' : s === 'almoco' ? '🍱 Almoço' : s === 'jantar' ? '🌙 Jantar' : s}
                                    </span>
                                  ))}
                                </div>
                              </div>

                              <div className="mt-3 pt-3 border-t border-[#2a3942]/30 space-y-2 text-xs text-[#8696a0]">
                                <div className="flex items-center justify-between gap-2 flex-wrap">
                                  <p className="flex items-center gap-1.5">
                                    <Clock size={13} className="text-slate-400 shrink-0" />
                                    Escala: <span className="text-[#d1d7db] font-medium">{cargo.start_time?.slice(0, 5)} - {cargo.end_time?.slice(0, 5)}</span>
                                  </p>
                                  <div className="flex items-center gap-1.5 flex-wrap">
                                    <span className="text-[10px] font-extrabold px-2 py-0.5 rounded-full bg-indigo-500/15 text-indigo-300 border border-indigo-500/30">
                                      🗓️ Regime {normalizeScaleRegime(cargo.scale_regime).toUpperCase()}
                                    </span>
                                    {cargo.sector_id && (() => {
                                      const sec = sectors.find(s => s.id === cargo.sector_id);
                                      return sec ? (
                                        <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-teal-500/10 text-teal-300 border border-teal-500/25">
                                          🏢 {sec.name}
                                        </span>
                                      ) : null;
                                    })()}
                                  </div>
                                </div>

                                {/* Exibição dos Intervalos Múltiplos */}
                                {(cargo.breaks && cargo.breaks.length > 0) ? (
                                  <div className="space-y-1 pt-1">
                                    <span className="text-[10px] text-amber-400 font-bold uppercase tracking-wider block">Intervalos / Pausas ({cargo.breaks.length}):</span>
                                    <div className="flex flex-wrap gap-1.5">
                                      {cargo.breaks.map((b, idx) => (
                                        <span key={idx} className="text-[10px] text-amber-200 bg-amber-500/10 px-2 py-0.5 rounded-md border border-amber-500/20 font-semibold">
                                          ⏸️ {b.title || 'Pausa'}: {b.start_time?.slice(0, 5)} - {b.end_time?.slice(0, 5)}
                                        </span>
                                      ))}
                                    </div>
                                  </div>
                                ) : cargo.break_start_time && cargo.break_end_time ? (
                                  <p className="flex items-center gap-1.5 text-amber-300/90 font-medium">
                                    <Clock size={13} className="text-amber-400 shrink-0" />
                                    Intervalo: <span className="text-amber-200 bg-amber-500/10 px-1.5 py-0.5 rounded border border-amber-500/20 font-bold">{cargo.break_start_time.slice(0, 5)} - {cargo.break_end_time.slice(0, 5)}</span>
                                  </p>
                                ) : (
                                  <p className="flex items-center gap-1.5 text-slate-500 italic">
                                    <Clock size={13} className="text-slate-600 shrink-0" />
                                    Sem intervalos configurados
                                  </p>
                                )}

                                <p className="flex items-start gap-1.5">
                                  <Calendar size={13} className="text-slate-400 mt-0.5 shrink-0" />
                                  <span>
                                    Dias: <span className="text-[#d1d7db] font-medium">
                                      {cargo.work_days && cargo.work_days.length > 0 
                                        ? cargo.work_days.map(d => DAYS_OF_WEEK.find(day => day.key === d)?.short).filter(Boolean).join(', ')
                                        : 'Sem dias definidos'}
                                    </span>
                                  </span>
                                </p>

                                {/* Colaboradores Associados a este Cargo */}
                                <div className="pt-2.5 border-t border-[#2a3942]/30 space-y-1.5">
                                  <div className="flex items-center justify-between gap-1">
                                    <span className="text-[10px] text-[#8696a0] font-bold uppercase tracking-wider flex items-center gap-1">
                                      <Users size={12} className="text-indigo-400 shrink-0" />
                                      Colaboradores ({assignedUsers.length}):
                                    </span>
                                    {assignedUsers.length > 0 && (
                                      <span className="text-[10px] text-indigo-300 font-semibold bg-indigo-500/10 px-2 py-0.5 rounded-md border border-indigo-500/20">
                                        {assignedUsers.length === 1 ? '1 membro' : `${assignedUsers.length} membros`}
                                      </span>
                                    )}
                                  </div>

                                  {assignedUsers.length > 0 ? (
                                    <div className="flex flex-wrap gap-1.5 pt-0.5">
                                      {assignedUsers.map((u) => {
                                        const uInitials = getInitials(u.name);
                                        const uAvatarBg = getAvatarGradient(u.name);
                                        return (
                                          <div
                                            key={u.id}
                                            className="flex items-center gap-1.5 bg-[#111b21] hover:bg-[#182229] border border-[#2a3942]/60 hover:border-indigo-500/40 rounded-xl px-2.5 py-1 transition-all shadow-sm group/user"
                                            title={`${u.name} (${u.email || 'Sem email'})${u.pin ? ` • PIN: ${u.pin}` : ''}`}
                                          >
                                            <div className={`w-5 h-5 rounded-lg bg-gradient-to-br ${uAvatarBg} flex items-center justify-center font-black text-[9px] text-white shrink-0 shadow-xs`}>
                                              {uInitials}
                                            </div>
                                            <span className="text-xs font-semibold text-[#e9edef] group-hover/user:text-indigo-300 truncate max-w-[130px]">
                                              {u.name}
                                            </span>
                                          </div>
                                        );
                                      })}
                                    </div>
                                  ) : (
                                    <p className="text-[11px] text-slate-500 italic flex items-center gap-1.5 bg-[#111b21]/40 px-2.5 py-1.5 rounded-xl border border-dashed border-[#2a3942]/40">
                                      <Users size={12} className="text-slate-600 shrink-0" />
                                      Nenhum colaborador associado a este cargo
                                    </p>
                                  )}
                                </div>

                                {/* Estatísticas de Carga Horária: Separação Jornada Legal Normal CLT vs. Hora Extra Contratual */}
                                {(() => {
                                  const hours = calculateCargoHours(cargo);
                                  return (
                                    <div className={`mt-3 pt-3 border-t border-[#2a3942]/30 space-y-2 ${!isActive ? 'opacity-70' : ''}`}>
                                      <div className="grid grid-cols-3 gap-2 text-center">
                                        {/* Normal Legal CLT */}
                                        <div className="bg-black/20 border border-[#2a3942]/40 rounded-xl p-2 flex flex-col justify-between">
                                          <span className="text-[9px] text-[#64748b] font-bold uppercase tracking-wider block">
                                            Legal Normal ({hours.regime})
                                          </span>
                                          <span className="text-xs text-emerald-400 font-extrabold my-0.5">
                                            {hours.formattedNormalDaily}/dia
                                          </span>
                                          <span className="text-[9px] font-bold px-1 py-0.5 rounded bg-emerald-500/15 text-emerald-300">
                                            {hours.formattedMonthlyNormal}/mês
                                          </span>
                                        </div>

                                        {/* Hora Extra Contratual */}
                                        <div className="bg-black/20 border border-[#2a3942]/40 rounded-xl p-2 flex flex-col justify-between">
                                          <span className="text-[9px] text-[#64748b] font-bold uppercase tracking-wider block">
                                            HE Contratual
                                          </span>
                                          <span className={`text-xs font-extrabold my-0.5 ${hours.dailyIsOvertime ? 'text-amber-300' : 'text-slate-400'}`}>
                                            {hours.dailyIsOvertime ? `+${hours.formattedOvertimeDaily}/dia` : '0h/dia'}
                                          </span>
                                          <span className={`text-[9px] font-bold px-1 py-0.5 rounded ${
                                            hours.monthlyIsOvertime
                                              ? 'bg-amber-500/20 text-amber-300 border border-amber-500/30'
                                              : 'bg-slate-500/15 text-slate-400'
                                          }`}>
                                            {hours.monthlyIsOvertime ? `+${hours.formattedMonthlyOvertime}/mês` : 'Sem HE'}
                                          </span>
                                        </div>

                                        {/* Praticado Total Líquido */}
                                        <div className="bg-black/20 border border-[#2a3942]/40 rounded-xl p-2 flex flex-col justify-between">
                                          <span className="text-[9px] text-[#64748b] font-bold uppercase tracking-wider block">
                                            Total Líquido
                                          </span>
                                          <span className="text-xs text-indigo-300 font-extrabold my-0.5">
                                            {hours.formattedDaily}/dia
                                          </span>
                                          <span className="text-[9px] font-bold px-1 py-0.5 rounded bg-indigo-500/20 text-indigo-300">
                                            {hours.formattedMonthly}/mês
                                          </span>
                                        </div>
                                      </div>

                                      {/* Exibição Salarial + Projeção de HE */}
                                      {hours.salary > 0 && (
                                        <div className="bg-[#111b21]/70 border border-[#2a3942]/50 rounded-xl p-2 flex items-center justify-between text-xs gap-2">
                                          <div>
                                            <span className="text-[10px] text-[#8696a0] block">Salário Base:</span>
                                            <span className="font-bold text-white">R$ {hours.salary.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
                                            {hours.monthlyOvertimeCost > 0 && (
                                              <span className="text-[9px] text-amber-300 block font-semibold">
                                                + R$ {hours.monthlyOvertimeCost.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} HE
                                              </span>
                                            )}
                                          </div>
                                          <div 
                                            onClick={() => setCalculationDetailsCargo(cargo)}
                                            className="text-right cursor-pointer hover:bg-emerald-500/5 px-2 py-0.5 rounded-lg border border-transparent hover:border-emerald-500/10 transition-all group flex flex-col items-end select-none"
                                            title="Clique para entender o cálculo do custo projetado"
                                          >
                                            <span className="text-[10px] text-amber-400 font-medium flex items-center gap-1 group-hover:text-amber-300">
                                              Projeção Mensal (c/ HE) <HelpCircle size={10} className="text-[#8696a0] group-hover:text-emerald-400 transition-colors shrink-0" />
                                            </span>
                                            <span className="font-extrabold text-emerald-400 group-hover:text-emerald-300">R$ {hours.totalEstimatedSalary.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
                                          </div>
                                        </div>
                                      )}
                                    </div>
                                  );
                                })()}
                              </div>
                            </div>

                            <div className="flex gap-2 mt-4 pt-4 border-t border-[#2a3942]/40">
                              <button
                                onClick={(e) => toggleCargoActive(cargo, e)}
                                className={`text-xs font-bold px-3.5 py-2.5 rounded-xl flex items-center justify-center gap-1.5 transition-all cursor-pointer border active:scale-95 shadow-sm ${
                                  isActive
                                    ? 'bg-amber-500/10 hover:bg-amber-500/20 text-amber-300 border-amber-500/30'
                                    : 'bg-emerald-500 hover:bg-emerald-400 text-black border-emerald-400 font-extrabold shadow-emerald-500/20'
                                }`}
                                title={isActive ? 'Pausar/Inativar Cargo' : 'Reativar Cargo'}
                              >
                                {isActive ? <Pause size={13} /> : <Play size={13} className="fill-black" />}
                                <span>{isActive ? 'Pausar' : 'Reativar'}</span>
                              </button>
                              <button
                                onClick={() => setEditingCargo(cargo)}
                                className="flex-1 bg-[#2a3942] hover:bg-[#3b4a54] text-[#d1d7db] text-xs font-semibold py-2 rounded-xl flex items-center justify-center gap-1 transition-all cursor-pointer"
                              >
                                <Edit2 size={12} /> Editar
                              </button>
                              <button
                                onClick={() => deleteCargo(cargo.id)}
                                className="bg-rose-500/10 hover:bg-rose-500/20 text-rose-400 text-xs font-semibold px-3 py-2 rounded-xl transition-all border border-rose-500/10 cursor-pointer"
                              >
                                <Trash2 size={12} />
                              </button>
                            </div>
                          </div>
                        );
                      })}
                  </div>
                )}

                {/* 2. MODO DE VISUALIZAÇÃO EM LISTA (TABELA ULTRA COMPACTA & FLUIDA) */}
                {cargoViewMode === 'list' && (
                  <div className="bg-[#202c33]/70 backdrop-blur-md rounded-2xl border border-[#2a3942]/70 overflow-hidden shadow-lg animate-in fade-in duration-200">
                    <div className="divide-y divide-[#2a3942]/50">
                      {cargos
                        .filter(cargo => {
                          if (cargoSearchTerm.trim()) {
                            const q = cargoSearchTerm.trim().toLowerCase();
                            const matchName = cargo.name?.toLowerCase().includes(q);
                            const matchShifts = (cargo.shifts || []).some(s => s.toLowerCase().includes(q));
                            const matchUsers = users.some(u => u.cargo_id === cargo.id && (u.name?.toLowerCase().includes(q) || u.email?.toLowerCase().includes(q)));
                            if (!matchName && !matchShifts && !matchUsers) return false;
                          }
                          if (cargoFilterShift !== 'all') {
                            const shifts = cargo.shifts && cargo.shifts.length > 0 ? cargo.shifts : cargo.shift_period ? [cargo.shift_period] : [];
                            if (!shifts.includes(cargoFilterShift)) return false;
                          }
                          if (cargoFilterStatus === 'active' && cargo.is_active === false) return false;
                          if (cargoFilterStatus === 'inactive' && cargo.is_active !== false) return false;
                          return true;
                        })
                        .map((cargo) => {
                          const hours = calculateCargoHours(cargo);
                          const shiftsList = (cargo.shifts && cargo.shifts.length > 0 ? cargo.shifts : cargo.shift_period ? [cargo.shift_period] : []);
                          const isActive = cargo.is_active !== false;
                          const assignedUsers = users.filter(u => u.cargo_id === cargo.id);

                          return (
                            <div 
                              key={cargo.id}
                              className={`p-4 transition-all hover:bg-[#2a3942]/30 flex flex-col lg:flex-row lg:items-center justify-between gap-4 relative overflow-hidden ${
                                editingCargo?.id === cargo.id ? 'bg-indigo-500/10 border-l-4 border-indigo-500' : ''
                              } ${!isActive ? 'bg-[#151e24]/95 border-l-4 border-l-amber-500' : ''}`}
                            >
                              {/* Coluna 1: Nome do Cargo, Status, Turnos, Escala & Equipe */}
                              <div className="flex-1 min-w-[240px]">
                                {/* Tarja / Faixa em Destaque no Modo Lista */}
                                {!isActive && (
                                  <div className="mb-2.5 bg-gradient-to-r from-amber-500/25 via-amber-500/15 to-transparent border border-amber-500/40 px-2.5 py-1 rounded-xl flex items-center gap-2 max-w-fit shadow-xs">
                                    <PauseCircle size={14} className="text-amber-400 shrink-0 animate-pulse" />
                                    <span className="text-[11px] font-black text-amber-300 uppercase tracking-wider">
                                      ⏸️ CARGO PAUSADO / INATIVO
                                    </span>
                                    <span className="text-[10px] text-amber-200/80 hidden sm:inline">• Suspenso para escalas operacionais</span>
                                  </div>
                                )}

                                <div className="flex items-center gap-2 flex-wrap">
                                  <div className={`w-8 h-8 rounded-xl border flex items-center justify-center shrink-0 ${
                                    isActive ? 'bg-indigo-500/20 border-indigo-500/30 text-indigo-400' : 'bg-amber-500/20 border-amber-500/40 text-amber-400'
                                  }`}>
                                    {isActive ? <Briefcase size={15} /> : <Pause size={15} />}
                                  </div>
                                  <span className={`font-bold text-base truncate ${isActive ? 'text-white' : 'text-slate-300 line-through decoration-amber-500/60 decoration-2'}`}>
                                    {cargo.name}
                                  </span>

                                  {/* Badge de Status Interativo */}
                                  <button
                                    type="button"
                                    onClick={(e) => toggleCargoActive(cargo, e)}
                                    title={isActive ? 'Clique para pausar este cargo' : 'Clique para reativar este cargo'}
                                    className={`text-[10px] px-2.5 py-0.5 rounded-full font-extrabold border transition-all flex items-center gap-1.5 cursor-pointer active:scale-95 ${
                                      isActive 
                                        ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30 hover:bg-emerald-500/25' 
                                        : 'bg-amber-500/20 text-amber-300 border-amber-500/50 hover:bg-amber-500/30 shadow-sm'
                                    }`}
                                  >
                                    <span className={`w-1.5 h-1.5 rounded-full ${isActive ? 'bg-emerald-400' : 'bg-amber-400'}`} />
                                    {isActive ? 'Ativo' : 'Pausado'}
                                  </button>

                                  {/* Badge de Regime & Setor */}
                                  <span className="text-[9px] px-2 py-0.5 rounded-full font-extrabold bg-indigo-500/15 text-indigo-300 border border-indigo-500/30">
                                    🗓️ {hours.regime}
                                  </span>
                                  {cargo.sector_id && (() => {
                                    const sec = sectors.find(s => s.id === cargo.sector_id);
                                    return sec ? (
                                      <span className="text-[9px] px-2 py-0.5 rounded-full font-bold bg-teal-500/10 text-teal-300 border border-teal-500/25">
                                        🏢 {sec.name}
                                      </span>
                                    ) : null;
                                  })()}

                                  {/* Badges de Turno */}
                                  <div className="flex flex-wrap gap-1">
                                    {shiftsList.map((s, idx) => (
                                      <span key={idx} className={`text-[9px] px-2 py-0.5 rounded-full font-bold border ${
                                        s === 'cafe' ? 'bg-amber-500/10 text-amber-300 border-amber-500/20' :
                                        s === 'almoco' ? 'bg-emerald-500/10 text-emerald-300 border-emerald-500/20' :
                                        s === 'jantar' ? 'bg-indigo-500/10 text-indigo-300 border-indigo-500/20' :
                                        'bg-slate-500/10 text-slate-300 border-slate-500/20'
                                      }`}>
                                        {s === 'cafe' ? '☕ Café' : s === 'almoco' ? '🍱 Almoço' : s === 'jantar' ? '🌙 Jantar' : s}
                                      </span>
                                    ))}
                                  </div>
                                </div>

                                <div className="flex items-center gap-3 mt-1.5 text-xs text-[#8696a0] flex-wrap">
                                  <span className="flex items-center gap-1 font-medium text-[#d1d7db]">
                                    <Clock size={12} className="text-slate-400" />
                                    {cargo.start_time?.slice(0, 5)} - {cargo.end_time?.slice(0, 5)}
                                  </span>
                                  <span className="text-[#8696a0]">•</span>
                                  <span className="flex items-center gap-1 text-[#8696a0]">
                                    <Calendar size={12} className="text-slate-400" />
                                    {cargo.work_days && cargo.work_days.length > 0 
                                      ? cargo.work_days.map(d => DAYS_OF_WEEK.find(day => day.key === d)?.short).filter(Boolean).join(', ')
                                      : 'Sem dias definidos'}
                                  </span>

                                  {/* Resumo de Pausas */}
                                  {(cargo.breaks && cargo.breaks.length > 0) ? (
                                    <>
                                      <span className="text-[#8696a0]">•</span>
                                      <span className="text-[10px] text-amber-300 bg-amber-500/10 px-1.5 py-0.5 rounded border border-amber-500/20 font-semibold">
                                        ⏸️ {cargo.breaks.length} {cargo.breaks.length === 1 ? 'Pausa' : 'Pausas'}
                                      </span>
                                    </>
                                  ) : cargo.break_start_time && cargo.break_end_time ? (
                                    <>
                                      <span className="text-[#8696a0]">•</span>
                                      <span className="text-[10px] text-amber-300 bg-amber-500/10 px-1.5 py-0.5 rounded border border-amber-500/20 font-semibold">
                                        ⏸️ {cargo.break_start_time.slice(0, 5)} - {cargo.break_end_time.slice(0, 5)}
                                      </span>
                                    </>
                                  ) : null}
                                </div>

                                {/* Colaboradores Vinculados na Lista */}
                                <div className="flex items-center gap-2 mt-2 pt-2 border-t border-[#2a3942]/30 flex-wrap">
                                  <span className="text-[10px] text-[#8696a0] font-bold uppercase tracking-wider flex items-center gap-1 shrink-0">
                                    <Users size={11} className="text-indigo-400" />
                                    Equipe ({assignedUsers.length}):
                                  </span>
                                  {assignedUsers.length > 0 ? (
                                    <div className="flex items-center gap-1.5 flex-wrap">
                                      {assignedUsers.map((u) => {
                                        const uInitials = getInitials(u.name);
                                        const uAvatarBg = getAvatarGradient(u.name);
                                        return (
                                          <span
                                            key={u.id}
                                            className="inline-flex items-center gap-1.5 bg-[#111b21] hover:bg-[#182229] border border-[#2a3942]/60 hover:border-indigo-500/40 px-2 py-0.5 rounded-lg text-xs font-semibold text-white shadow-xs transition-colors"
                                            title={`${u.name} (${u.email})${u.pin ? ` • PIN: ${u.pin}` : ''}`}
                                          >
                                            <span className={`w-4 h-4 rounded bg-gradient-to-br ${uAvatarBg} flex items-center justify-center text-[8px] font-black text-white shrink-0`}>
                                              {uInitials}
                                            </span>
                                            <span className="truncate max-w-[110px] text-[11px]">{u.name}</span>
                                          </span>
                                        );
                                      })}
                                    </div>
                                  ) : (
                                    <span className="text-[11px] text-slate-500 italic">Sem colaboradores vinculados</span>
                                  )}
                                </div>
                              </div>

                              {/* Coluna 2: Carga Horária CLT (Normal vs. HE Contratual) */}
                              <div className={`flex items-center gap-2 flex-wrap ${!isActive ? 'opacity-70' : ''}`}>
                                {/* Normal Legal */}
                                <div className="bg-[#111b21] px-2.5 py-1.5 rounded-xl border border-[#2a3942]/60 text-center min-w-[82px]">
                                  <span className="text-[9px] text-[#8696a0] uppercase font-bold block">Legal ({hours.regime})</span>
                                  <span className="text-xs font-bold text-emerald-400">{hours.formattedNormalDaily}/d</span>
                                  <span className="text-[8px] font-bold block mt-0.5 px-1 rounded text-emerald-300 bg-emerald-500/15">
                                    {hours.formattedMonthlyNormal}/mês
                                  </span>
                                </div>

                                {/* HE Contratual */}
                                <div className="bg-[#111b21] px-2.5 py-1.5 rounded-xl border border-[#2a3942]/60 text-center min-w-[82px]">
                                  <span className="text-[9px] text-[#8696a0] uppercase font-bold block">HE Contrat.</span>
                                  <span className={`text-xs font-bold ${hours.dailyIsOvertime ? 'text-amber-300' : 'text-slate-400'}`}>
                                    {hours.dailyIsOvertime ? `+${hours.formattedOvertimeDaily}/d` : '0h'}
                                  </span>
                                  <span className={`text-[8px] font-bold block mt-0.5 px-1 rounded ${
                                    hours.monthlyIsOvertime ? 'text-amber-300 bg-amber-500/20' : 'text-slate-400 bg-slate-500/15'
                                  }`}>
                                    {hours.monthlyIsOvertime ? `+${hours.formattedMonthlyOvertime}/mês` : 'Sem HE'}
                                  </span>
                                </div>

                                {/* Total Praticado */}
                                <div className="bg-[#111b21] px-2.5 py-1.5 rounded-xl border border-[#2a3942]/60 text-center min-w-[78px]">
                                  <span className="text-[9px] text-[#8696a0] uppercase font-bold block">Total Líq.</span>
                                  <span className="text-xs font-bold text-indigo-300">{hours.formattedDaily}/d</span>
                                  <span className="text-[8px] font-bold block mt-0.5 px-1 rounded text-indigo-300 bg-indigo-500/20">
                                    {hours.formattedMonthly}/mês
                                  </span>
                                </div>
                              </div>

                              {/* Coluna 3: Salário & Custo Projetado */}
                              <div className="flex items-center gap-3 shrink-0">
                                {hours.salary > 0 ? (
                                  <div className={`bg-[#111b21] px-3 py-1.5 rounded-xl border border-[#2a3942]/60 text-right ${!isActive ? 'opacity-70' : ''}`}>
                                    <span className="text-[9px] text-[#8696a0] block">Salário Base:</span>
                                    <span className="text-xs font-bold text-white block">
                                      R$ {hours.salary.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                                    </span>
                                    <div 
                                      onClick={() => setCalculationDetailsCargo(cargo)}
                                      className="cursor-pointer text-[10px] text-amber-400 hover:text-amber-300 font-medium flex items-center justify-end gap-1 mt-0.5"
                                      title="Ver cálculo de HE"
                                    >
                                      <span>Custo: <strong className="text-emerald-400">R$ {hours.totalEstimatedSalary.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</strong></span>
                                      <HelpCircle size={10} className="text-[#8696a0]" />
                                    </div>
                                  </div>
                                ) : (
                                  <span className="text-[11px] text-slate-500 italic bg-[#111b21] px-2.5 py-1.5 rounded-xl border border-[#2a3942]/40">
                                    Sem salário base
                                  </span>
                                )}

                                {/* Botões de Ação */}
                                <div className="flex items-center gap-1.5">
                                  <button
                                    onClick={(e) => toggleCargoActive(cargo, e)}
                                    className={`p-2 sm:px-3 sm:py-2 rounded-xl text-xs font-bold transition-all border cursor-pointer active:scale-95 flex items-center gap-1.5 ${
                                      isActive 
                                        ? 'bg-amber-500/10 hover:bg-amber-500/20 text-amber-300 border-amber-500/30' 
                                        : 'bg-emerald-500 hover:bg-emerald-400 text-black border-emerald-400 font-extrabold shadow-md shadow-emerald-500/20'
                                    }`}
                                    title={isActive ? 'Pausar/Inativar Cargo' : 'Reativar Cargo'}
                                  >
                                    {isActive ? <Pause size={13} /> : <Play size={13} className="fill-black" />}
                                    <span className="hidden sm:inline">{isActive ? 'Pausar' : 'Reativar'}</span>
                                  </button>
                                  <button
                                    onClick={() => setEditingCargo(cargo)}
                                    className="bg-[#2a3942] hover:bg-indigo-600 text-[#d1d7db] hover:text-white p-2 sm:px-3 sm:py-2 rounded-xl text-xs font-semibold flex items-center gap-1.5 transition-all shadow-sm cursor-pointer active:scale-95"
                                    title="Editar Cargo"
                                  >
                                    <Edit2 size={13} />
                                    <span className="hidden sm:inline">Editar</span>
                                  </button>
                                  <button
                                    onClick={() => deleteCargo(cargo.id)}
                                    className="bg-rose-500/10 hover:bg-rose-500/20 text-rose-400 p-2 rounded-xl transition-all border border-rose-500/20 cursor-pointer active:scale-95"
                                    title="Excluir Cargo"
                                  >
                                    <Trash2 size={13} />
                                  </button>
                                </div>
                              </div>
                            </div>
                          );
                        })}
                    </div>
                  </div>
                )}
              </>
            )}
          </div>

          {/* Painel Lateral de Formulário */}
          {editingCargo && (
            <div className="bg-[#202c33]/85 backdrop-blur-md rounded-[32px] border border-black/5 dark:border-white/5 p-6 shadow-xl animate-in slide-in-from-right-4 duration-300">
              <div className="flex justify-between items-center border-b border-[#2a3942]/60 pb-3 mb-4">
                <h3 className="font-semibold text-white text-md flex items-center gap-1.5">
                  <Briefcase size={16} className="text-indigo-400" />
                  {editingCargo.id ? 'Editar Cargo' : 'Novo Cargo'}
                </h3>
                <button onClick={() => setEditingCargo(null)} className="p-1 hover:bg-white/10 rounded-lg text-[#8696a0]">
                  <X size={16} />
                </button>
              </div>

              <div className="space-y-4">
                {/* Switch de Status Ativo / Inativo */}
                <div className="bg-[#111b21] p-3 rounded-2xl border border-[#2a3942] flex items-center justify-between">
                  <div className="flex items-center gap-2.5">
                    <div className={`p-2 rounded-xl border ${editingCargo.is_active !== false ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20' : 'bg-slate-500/10 text-slate-400 border-slate-500/20'}`}>
                      <Power size={16} />
                    </div>
                    <div>
                      <span className="text-xs font-bold text-white block">
                        {editingCargo.is_active !== false ? 'Cargo Ativo' : 'Cargo Inativo'}
                      </span>
                      <span className="text-[10px] text-[#8696a0] block">
                        {editingCargo.is_active !== false ? 'Disponível para escalas e novos membros' : 'Oculto para novas escalas operacionais'}
                      </span>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setEditingCargo(p => ({ ...p, is_active: p?.is_active === false ? true : false }))}
                    className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none ${editingCargo.is_active !== false ? 'bg-emerald-500' : 'bg-slate-600'}`}
                  >
                    <span className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow-lg ring-0 transition duration-200 ease-in-out ${editingCargo.is_active !== false ? 'translate-x-5' : 'translate-x-0'}`} />
                  </button>
                </div>

                {/* Colaboradores Vinculados ao Cargo em Edição */}
                {editingCargo.id && (() => {
                  const currentAssigned = users.filter(u => u.cargo_id === editingCargo.id);
                  return (
                    <div className="bg-[#111b21] p-3 rounded-2xl border border-[#2a3942] space-y-2">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-bold text-[#d1d7db] flex items-center gap-1.5">
                          <Users size={13} className="text-indigo-400" />
                          Colaboradores com esta Função ({currentAssigned.length})
                        </span>
                      </div>
                      {currentAssigned.length > 0 ? (
                        <div className="flex flex-wrap gap-1.5 max-h-32 overflow-y-auto pr-1 scrollbar-thin">
                          {currentAssigned.map(u => (
                            <div key={u.id} className="flex items-center gap-1.5 bg-[#202c33] border border-[#2a3942]/60 px-2 py-1 rounded-xl text-xs">
                              <div className={`w-4 h-4 rounded bg-gradient-to-br ${getAvatarGradient(u.name)} flex items-center justify-center text-[8px] font-black text-white shrink-0`}>
                                {getInitials(u.name)}
                              </div>
                              <span className="font-semibold text-white truncate max-w-[120px]">{u.name}</span>
                              {u.pin && <span className="text-[9px] text-amber-300 font-mono">({u.pin})</span>}
                            </div>
                          ))}
                        </div>
                      ) : (
                        <p className="text-[11px] text-slate-500 italic">Nenhum colaborador com este cargo no momento.</p>
                      )}
                    </div>
                  );
                })()}

                {/* Nome & Setor Vinculado */}
                <div>
                  <label className="block text-xs font-medium text-[#8696a0] mb-1">Nome do Cargo *</label>
                  <input
                    type="text"
                    value={editingCargo.name || ''}
                    onChange={e => setEditingCargo(p => ({ ...p, name: e.target.value }))}
                    placeholder="Ex: Garçom, Cozinheiro, Chapeiro"
                    className="w-full bg-[#111b21] border border-[#2a3942] rounded-xl px-3 py-2 text-sm text-white focus:outline-none focus:border-indigo-500 transition-all"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-[#8696a0] mb-1">Setor Operacional Vinculado</label>
                  <select
                    value={editingCargo.sector_id || ''}
                    onChange={e => setEditingCargo(p => ({ ...p, sector_id: e.target.value || null }))}
                    className="w-full bg-[#111b21] border border-[#2a3942] rounded-xl px-3 py-2 text-xs text-white focus:outline-none focus:border-indigo-500 transition-all"
                  >
                    <option value="">Sem Setor Específico (Geral)</option>
                    {sectors.map(sec => {
                      const unit = units.find(u => u.id === sec.unit_id);
                      return (
                        <option key={sec.id} value={sec.id}>
                          🏢 {sec.name}{unit ? ` (${unit.name})` : ''}
                        </option>
                      );
                    })}
                  </select>
                </div>

                {/* Regime de Escala & Jornada Legal CLT */}
                <div className="bg-[#111b21]/90 rounded-2xl border border-[#2a3942] p-3.5 space-y-3">
                  <div>
                    <label className="block text-xs font-bold text-[#d1d7db] mb-1.5">
                      Regime de Escala (Padrão 5x2 • Lei 42h Dez/2026)
                    </label>
                    <div className="grid grid-cols-4 gap-1.5">
                      {(['5x2', '6x1', '12x36', 'custom'] as WorkScaleRegime[]).map(reg => {
                        const currentReg = normalizeScaleRegime(editingCargo.scale_regime);
                        const isSelected = currentReg === reg;
                        return (
                          <button
                            key={reg}
                            type="button"
                            onClick={() => {
                              const prevDefault = getDefaultLegalWeeklyHoursForRegime(currentReg);
                              const nextDefault = getDefaultLegalWeeklyHoursForRegime(reg);
                              const currentWeekly =
                                editingCargo.legal_weekly_hours && Number(editingCargo.legal_weekly_hours) > 0
                                  ? Number(editingCargo.legal_weekly_hours)
                                  : prevDefault;
                              const weekly =
                                currentWeekly === prevDefault ? nextDefault : currentWeekly;
                              let nextDays = editingCargo.work_days || ['seg', 'ter', 'qua', 'qui', 'sex'];
                              if (reg === '5x2' && nextDays.length !== 5) {
                                nextDays = ['seg', 'ter', 'qua', 'qui', 'sex'];
                              } else if (reg === '6x1' && nextDays.length < 6) {
                                nextDays = ['seg', 'ter', 'qua', 'qui', 'sex', 'sab'];
                              }
                              setEditingCargo(p => ({
                                ...p,
                                scale_regime: reg,
                                work_days: nextDays,
                                legal_weekly_hours: weekly,
                                legal_daily_minutes: computeDefaultLegalDailyMinutes(reg, weekly, nextDays.length),
                                monthly_divisor: computeDefaultMonthlyDivisor(reg, weekly)
                              }));
                            }}
                            className={`px-2 py-1.5 rounded-xl text-[11px] font-extrabold border transition-all cursor-pointer ${
                              isSelected
                                ? 'bg-indigo-600 border-indigo-500 text-white shadow-sm'
                                : 'bg-[#202c33] border-[#2a3942] text-[#8696a0] hover:text-white'
                            }`}
                          >
                            {reg === 'custom' ? 'Custom' : reg}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Atalhos de Carga Horária Semanal CLT (42h Padrão EC 141/2026 • 40h • 44h) */}
                  <div>
                    <span className="block text-[10px] font-semibold text-[#8696a0] mb-1">
                      Marco Legal Semanal (1 clique)
                    </span>
                    <div className="grid grid-cols-3 gap-1.5">
                      {([
                        { weekly: 42, label: '42h (8h24 • 210)', tag: 'EC 141/26' },
                        { weekly: 40, label: '40h (8h00 • 200)', tag: 'Meta 2027' },
                        { weekly: 44, label: '44h (8h48 • 220)', tag: 'Legado/CCT' }
                      ] as const).map(preset => {
                        const reg = normalizeScaleRegime(editingCargo.scale_regime);
                        const activeWeekly =
                          editingCargo.legal_weekly_hours ?? getDefaultLegalWeeklyHoursForRegime(reg);
                        const isPresetActive = Number(activeWeekly) === preset.weekly;
                        return (
                          <button
                            key={preset.weekly}
                            type="button"
                            onClick={() => {
                              const daysLen = Array.isArray(editingCargo.work_days)
                                ? editingCargo.work_days.length
                                : 5;
                              setEditingCargo(p => ({
                                ...p,
                                legal_weekly_hours: preset.weekly,
                                legal_daily_minutes: computeDefaultLegalDailyMinutes(reg, preset.weekly, daysLen),
                                monthly_divisor: computeDefaultMonthlyDivisor(reg, preset.weekly)
                              }));
                            }}
                            className={`px-2 py-1.5 rounded-xl text-[10px] font-bold border transition-all cursor-pointer flex flex-col items-center leading-tight ${
                              isPresetActive
                                ? 'bg-emerald-500/20 border-emerald-500/50 text-emerald-300 shadow-sm'
                                : 'bg-[#202c33] border-[#2a3942] text-[#8696a0] hover:text-white'
                            }`}
                          >
                            <span>{preset.label}</span>
                            <span className="text-[8.5px] opacity-75">{preset.tag}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div className="grid grid-cols-3 gap-2">
                    <div>
                      <label className="block text-[10px] font-semibold text-[#8696a0] mb-1">
                        Horas/Sem (CLT)
                      </label>
                      <input
                        type="number"
                        min="1"
                        max="60"
                        step="1"
                        value={editingCargo.legal_weekly_hours ?? getDefaultLegalWeeklyHoursForRegime(editingCargo.scale_regime)}
                        onChange={e => {
                          const reg = normalizeScaleRegime(editingCargo.scale_regime);
                          const weekly = parseFloat(e.target.value) || getDefaultLegalWeeklyHoursForRegime(reg);
                          setEditingCargo(p => ({
                            ...p,
                            legal_weekly_hours: weekly,
                            legal_daily_minutes: computeDefaultLegalDailyMinutes(
                              reg,
                              weekly,
                              Array.isArray(p?.work_days) ? p!.work_days!.length : 5
                            ),
                            monthly_divisor: computeDefaultMonthlyDivisor(reg, weekly)
                          }));
                        }}
                        className="w-full bg-[#202c33] border border-[#2a3942] rounded-xl px-2.5 py-1.5 text-xs text-white focus:outline-none focus:border-indigo-500 font-semibold"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] font-semibold text-[#8696a0] mb-1">
                        Normal/Dia ({formatDurationMinutes(editingCargo.legal_daily_minutes || 504)})
                      </label>
                      <input
                        type="number"
                        min="60"
                        max="900"
                        step="1"
                        value={editingCargo.legal_daily_minutes ?? 504}
                        onChange={e => {
                          const mins = parseInt(e.target.value) || 504;
                          setEditingCargo(p => ({ ...p, legal_daily_minutes: mins }));
                        }}
                        className="w-full bg-[#202c33] border border-[#2a3942] rounded-xl px-2.5 py-1.5 text-xs text-white focus:outline-none focus:border-indigo-500 font-semibold"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] font-semibold text-[#8696a0] mb-1">
                        Divisor Mensal
                      </label>
                      <input
                        type="number"
                        min="60"
                        max="300"
                        step="1"
                        value={
                          editingCargo.monthly_divisor ??
                          computeDefaultMonthlyDivisor(
                            normalizeScaleRegime(editingCargo.scale_regime),
                            editingCargo.legal_weekly_hours
                          )
                        }
                        onChange={e => {
                          const div = parseInt(e.target.value) || 210;
                          setEditingCargo(p => ({ ...p, monthly_divisor: div }));
                        }}
                        className="w-full bg-[#202c33] border border-[#2a3942] rounded-xl px-2.5 py-1.5 text-xs text-white focus:outline-none focus:border-indigo-500 font-semibold"
                      />
                    </div>
                  </div>
                </div>

                {/* Pré-definição de Múltiplos Turnos */}
                <div>
                  <label className="block text-xs font-medium text-[#8696a0] mb-1.5">Turnos Operacionais (Multi-seleção)</label>
                  <div className="grid grid-cols-3 gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        const currentShifts = editingCargo.shifts || (editingCargo.shift_period ? [editingCargo.shift_period] : []);
                        const has = currentShifts.includes('cafe');
                        const next = has ? currentShifts.filter(s => s !== 'cafe') : [...currentShifts, 'cafe'];
                        
                        let start = editingCargo.start_time || '07:30';
                        let end = editingCargo.end_time || '11:00';
                        if (next.includes('cafe')) start = '07:30';
                        else if (next.includes('almoco')) start = '11:00';
                        else if (next.includes('jantar')) start = '17:00';

                        if (next.includes('jantar')) end = '23:00';
                        else if (next.includes('almoco')) end = '17:00';
                        else if (next.includes('cafe')) end = '11:00';

                        setEditingCargo(p => ({
                          ...p,
                          shifts: next,
                          shift_period: next[0] || 'custom',
                          start_time: start,
                          end_time: end
                        }));
                      }}
                      className={`px-2 py-1.5 rounded-lg text-[11px] font-bold border transition-all flex items-center justify-center gap-1 cursor-pointer ${
                        (editingCargo.shifts || []).includes('cafe') || editingCargo.shift_period === 'cafe'
                          ? 'bg-amber-500/20 text-amber-300 border-amber-500/50 shadow-sm shadow-amber-500/10'
                          : 'bg-[#111b21] text-[#8696a0] border-[#2a3942] hover:text-[#d1d7db]'
                      }`}
                    >
                      ☕ Café
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const currentShifts = editingCargo.shifts || (editingCargo.shift_period ? [editingCargo.shift_period] : []);
                        const has = currentShifts.includes('almoco');
                        const next = has ? currentShifts.filter(s => s !== 'almoco') : [...currentShifts, 'almoco'];

                        let start = editingCargo.start_time || '11:00';
                        let end = editingCargo.end_time || '17:00';
                        if (next.includes('cafe')) start = '07:30';
                        else if (next.includes('almoco')) start = '11:00';
                        else if (next.includes('jantar')) start = '17:00';

                        if (next.includes('jantar')) end = '23:00';
                        else if (next.includes('almoco')) end = '17:00';
                        else if (next.includes('cafe')) end = '11:00';

                        setEditingCargo(p => ({
                          ...p,
                          shifts: next,
                          shift_period: next[0] || 'custom',
                          start_time: start,
                          end_time: end
                        }));
                      }}
                      className={`px-2 py-1.5 rounded-lg text-[11px] font-bold border transition-all flex items-center justify-center gap-1 cursor-pointer ${
                        (editingCargo.shifts || []).includes('almoco') || editingCargo.shift_period === 'almoco'
                          ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/50 shadow-sm shadow-emerald-500/10'
                          : 'bg-[#111b21] text-[#8696a0] border-[#2a3942] hover:text-[#d1d7db]'
                      }`}
                    >
                      🍱 Almoço
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const currentShifts = editingCargo.shifts || (editingCargo.shift_period ? [editingCargo.shift_period] : []);
                        const has = currentShifts.includes('jantar');
                        const next = has ? currentShifts.filter(s => s !== 'jantar') : [...currentShifts, 'jantar'];

                        let start = editingCargo.start_time || '17:00';
                        let end = editingCargo.end_time || '23:00';
                        if (next.includes('cafe')) start = '07:30';
                        else if (next.includes('almoco')) start = '11:00';
                        else if (next.includes('jantar')) start = '17:00';

                        if (next.includes('jantar')) end = '23:00';
                        else if (next.includes('almoco')) end = '17:00';
                        else if (next.includes('cafe')) end = '11:00';

                        setEditingCargo(p => ({
                          ...p,
                          shifts: next,
                          shift_period: next[0] || 'custom',
                          start_time: start,
                          end_time: end
                        }));
                      }}
                      className={`px-2 py-1.5 rounded-lg text-[11px] font-bold border transition-all flex items-center justify-center gap-1 cursor-pointer ${
                        (editingCargo.shifts || []).includes('jantar') || editingCargo.shift_period === 'jantar'
                          ? 'bg-indigo-500/20 text-indigo-300 border-indigo-500/50 shadow-sm shadow-indigo-500/10'
                          : 'bg-[#111b21] text-[#8696a0] border-[#2a3942] hover:text-[#d1d7db]'
                      }`}
                    >
                      🌙 Jantar
                    </button>
                  </div>
                </div>

                {/* Horários da Escala */}
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-[#8696a0] mb-1">Entrada *</label>
                    <input
                      type="time"
                      value={editingCargo.start_time || '08:00'}
                      onChange={e => setEditingCargo(p => ({ ...p, start_time: e.target.value }))}
                      className="w-full bg-[#111b21] border border-[#2a3942] rounded-xl px-3 py-2 text-sm text-white focus:outline-none focus:border-indigo-500 transition-all"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-[#8696a0] mb-1">Saída *</label>
                    <input
                      type="time"
                      value={editingCargo.end_time || '18:00'}
                      onChange={e => setEditingCargo(p => ({ ...p, end_time: e.target.value }))}
                      className="w-full bg-[#111b21] border border-[#2a3942] rounded-xl px-3 py-2 text-sm text-white focus:outline-none focus:border-indigo-500 transition-all"
                    />
                  </div>
                </div>

                {/* Horários de Intervalo / Pausas Dinâmicos */}
                <div className="bg-[#111b21]/90 rounded-2xl border border-[#2a3942] p-3.5 space-y-3">
                  <div className="flex items-center justify-between">
                    <label className="text-xs font-bold text-[#d1d7db] flex items-center gap-1.5">
                      <Clock size={13} className="text-amber-400" />
                      Horários de Intervalo / Pausas
                    </label>
                    <button
                      type="button"
                      onClick={() => {
                        const currentBreaks = editingCargo.breaks || [];
                        const defaultTitle = currentBreaks.length === 0 ? 'Almoço' : currentBreaks.length === 1 ? 'Café' : `Pausa ${currentBreaks.length + 1}`;
                        const newBreak: CargoBreak = {
                          id: Date.now().toString(),
                          title: defaultTitle,
                          start_time: '14:00',
                          end_time: '15:00'
                        };
                        setEditingCargo(p => ({ ...p, breaks: [...currentBreaks, newBreak] }));
                      }}
                      className="text-[11px] font-bold text-indigo-400 hover:text-indigo-300 bg-indigo-500/10 hover:bg-indigo-500/20 px-2.5 py-1 rounded-lg border border-indigo-500/20 transition-all flex items-center gap-1 cursor-pointer"
                    >
                      <Plus size={12} /> + Adicionar Intervalo
                    </button>
                  </div>
                  <p className="text-[11px] text-[#8696a0] leading-snug">
                    Defina uma ou mais pausas no turno (ex: Almoço 14h-15h e Café 17h30-17h45).
                  </p>

                  {(!editingCargo.breaks || editingCargo.breaks.length === 0) ? (
                    <div className="p-3 text-center text-[11px] text-[#8696a0] border border-dashed border-[#2a3942] rounded-xl">
                      Nenhum intervalo cadastrado. Clique em "+ Adicionar Intervalo" acima.
                    </div>
                  ) : (
                    <div className="space-y-2.5 max-h-48 overflow-y-auto pr-1 scrollbar-thin">
                      {editingCargo.breaks.map((b, idx) => (
                        <div key={b.id || idx} className="bg-[#202c33] border border-[#2a3942] rounded-xl p-2.5 space-y-2">
                          <div className="flex items-center justify-between gap-2">
                            <input
                              type="text"
                              value={b.title || ''}
                              onChange={e => {
                                const val = e.target.value;
                                setEditingCargo(p => {
                                  const list = [...(p.breaks || [])];
                                  list[idx] = { ...list[idx], title: val };
                                  return { ...p, breaks: list };
                                });
                              }}
                              placeholder="Nome (ex: Almoço, Pausa)"
                              className="bg-[#111b21] border border-[#2a3942] rounded-lg px-2.5 py-1 text-xs text-white focus:outline-none focus:border-indigo-500 w-full"
                            />
                            <button
                              type="button"
                              onClick={() => {
                                setEditingCargo(p => ({
                                  ...p,
                                  breaks: (p.breaks || []).filter((_, i) => i !== idx)
                                }));
                              }}
                              className="p-1 hover:bg-rose-500/20 text-rose-400 rounded-lg transition-all shrink-0 cursor-pointer"
                              title="Remover intervalo"
                            >
                              <Trash2 size={13} />
                            </button>
                          </div>

                          <div className="grid grid-cols-2 gap-2">
                            <div>
                              <label className="block text-[10px] text-[#8696a0] mb-0.5">Início</label>
                              <input
                                type="time"
                                value={b.start_time || ''}
                                onChange={e => {
                                  const val = e.target.value;
                                  setEditingCargo(p => {
                                    const list = [...(p.breaks || [])];
                                    list[idx] = { ...list[idx], start_time: val };
                                    return { ...p, breaks: list };
                                  });
                                }}
                                className="w-full bg-[#111b21] border border-[#2a3942] rounded-lg px-2 py-1 text-xs text-white focus:outline-none focus:border-indigo-500"
                              />
                            </div>
                            <div>
                              <label className="block text-[10px] text-[#8696a0] mb-0.5">Fim</label>
                              <input
                                type="time"
                                value={b.end_time || ''}
                                onChange={e => {
                                  const val = e.target.value;
                                  setEditingCargo(p => {
                                    const list = [...(p.breaks || [])];
                                    list[idx] = { ...list[idx], end_time: val };
                                    return { ...p, breaks: list };
                                  });
                                }}
                                className="w-full bg-[#111b21] border border-[#2a3942] rounded-lg px-2 py-1 text-xs text-white focus:outline-none focus:border-indigo-500"
                              />
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Dias Trabalhados */}
                <div>
                  <label className="block text-xs font-medium text-[#8696a0] mb-2">Dias Trabalhados (Escala)</label>
                  <div className="flex flex-wrap gap-2">
                    {DAYS_OF_WEEK.map(day => {
                      const isSelected = editingCargo.work_days?.includes(day.key) || false;
                      return (
                        <button
                          type="button"
                          key={day.key}
                          onClick={() => {
                            const currentDays = editingCargo.work_days || [];
                            const newDays = isSelected
                              ? currentDays.filter(d => d !== day.key)
                              : [...currentDays, day.key];
                            setEditingCargo(prev => ({ ...prev, work_days: newDays }));
                          }}
                          className={`px-3 py-2 rounded-xl text-xs font-semibold border transition-all ${
                            isSelected 
                              ? 'bg-indigo-600 border-indigo-500 text-white shadow-md shadow-indigo-600/15' 
                              : 'bg-[#111b21] border-[#2a3942] text-[#8696a0] hover:text-[#d1d7db]'
                          }`}
                        >
                          {day.short}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Salário Base Mensal (R$) */}
                <div>
                  <label className="block text-xs font-medium text-[#8696a0] mb-1">Salário Base Mensal (R$)</label>
                  <div className="relative">
                    <span className="absolute left-3 top-2.5 text-xs text-[#8696a0] font-bold">R$</span>
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      value={editingCargo.salary ?? ''}
                      onChange={e => {
                        const val = e.target.value === '' ? null : parseFloat(e.target.value);
                        setEditingCargo(p => ({ ...p, salary: val }));
                      }}
                      placeholder="Ex: 3500.00"
                      className="w-full bg-[#111b21] border border-[#2a3942] rounded-xl pl-9 pr-3 py-2 text-sm text-white focus:outline-none focus:border-indigo-500 transition-all font-semibold"
                    />
                  </div>
                </div>

                {/* Banner de Carga Horária & Previsão CLT / Financeira (Motor HR 5x2) */}
                {(() => {
                  const hours = calculateCargoHours(editingCargo);
                  return (
                    <div className="bg-[#111b21] border border-[#2a3942] rounded-2xl p-3.5 space-y-3 shadow-md">
                      <div className="text-[11px] font-bold text-[#d1d7db] flex items-center justify-between border-b border-[#2a3942]/60 pb-2 gap-2 flex-wrap">
                        <span>Jornada Legal vs. Hora Extra ({hours.regime})</span>
                        <span className="text-[10px] text-amber-400 bg-amber-500/10 px-2 py-0.5 rounded border border-amber-500/20">
                          CLT: {hours.legalWeeklyHours}h/sem ({hours.monthlyDivisor}h divisor)
                        </span>
                      </div>

                      <div className="grid grid-cols-3 gap-2 text-center">
                        <div className="bg-[#202c33] border border-[#2a3942] rounded-xl p-2">
                          <span className="text-[9px] text-[#8696a0] font-bold uppercase block">Normal Legal</span>
                          <span className="text-xs text-emerald-400 font-extrabold block my-0.5">{hours.formattedNormalDaily}/d</span>
                          <span className="text-[9px] font-bold px-1.5 py-0.5 rounded block bg-emerald-500/15 text-emerald-300">
                            {hours.formattedMonthlyNormal}/mês
                          </span>
                        </div>

                        <div className="bg-[#202c33] border border-[#2a3942] rounded-xl p-2">
                          <span className="text-[9px] text-[#8696a0] font-bold uppercase block">HE Contratual</span>
                          <span className={`text-xs font-extrabold block my-0.5 ${hours.dailyIsOvertime ? 'text-amber-300' : 'text-slate-400'}`}>
                            {hours.dailyIsOvertime ? `+${hours.formattedOvertimeDaily}/d` : '0h/d'}
                          </span>
                          <span className={`text-[9px] font-bold px-1.5 py-0.5 rounded block ${
                            hours.monthlyIsOvertime
                              ? 'bg-amber-500/20 text-amber-300 border border-amber-500/30'
                              : 'bg-slate-500/15 text-slate-400'
                          }`}>
                            {hours.monthlyIsOvertime ? `+${hours.formattedMonthlyOvertime}/mês` : 'Sem HE'}
                          </span>
                        </div>

                        <div className="bg-[#202c33] border border-[#2a3942] rounded-xl p-2">
                          <span className="text-[9px] text-[#8696a0] font-bold uppercase block">Total Líquido</span>
                          <span className="text-xs text-indigo-300 font-extrabold block my-0.5">{hours.formattedDaily}/d</span>
                          <span className="text-[9px] font-bold px-1.5 py-0.5 rounded block bg-indigo-500/20 text-indigo-300">
                            {hours.formattedMonthly}/mês
                          </span>
                        </div>
                      </div>

                      {/* Estimativa de Custos Salariais e H.E. */}
                      {hours.salary > 0 && (
                        <div className="pt-2 border-t border-[#2a3942]/60 text-xs space-y-1.5">
                          <div className="flex justify-between text-[#8696a0]">
                            <span>Hora Normal ({hours.monthlyDivisor}h):</span>
                            <span className="font-semibold text-white">R$ {hours.hourlyRate.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}/h</span>
                          </div>
                          {hours.monthlyOvertimeCost > 0 && (
                            <div className="flex justify-between text-amber-300">
                              <span>HE Contratual (+{Math.round((hours.overtimeRateWeekday - 1) * 100)}%):</span>
                              <span className="font-bold">+ R$ {hours.monthlyOvertimeCost.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}/mês</span>
                            </div>
                          )}
                          <div 
                            onClick={() => setCalculationDetailsCargo(editingCargo as Cargo)}
                            className="flex justify-between text-white font-extrabold pt-1 border-t border-[#2a3942]/40 text-xs cursor-pointer hover:bg-emerald-500/5 px-1 py-0.5 rounded transition-all group select-none"
                            title="Clique para entender o cálculo do custo projetado"
                          >
                            <span className="text-emerald-400 flex items-center gap-1 group-hover:text-emerald-300">
                              Projeção Mensal Total <HelpCircle size={10} className="text-[#8696a0] group-hover:text-emerald-400 transition-colors shrink-0" />
                            </span>
                            <span className="text-emerald-400 group-hover:text-emerald-300">R$ {hours.totalEstimatedSalary.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })()}

                <div className="flex gap-2 pt-4 border-t border-[#2a3942]/40">
                  <button
                    onClick={saveCargo}
                    disabled={saving}
                    className="flex-1 bg-indigo-600 hover:bg-indigo-700 text-white font-semibold py-2.5 rounded-xl transition-all disabled:opacity-50 flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    {saving ? 'Salvando...' : 'Salvar Cargo'}
                  </button>
                  <button
                    onClick={() => setEditingCargo(null)}
                    className="bg-[#2a3942] hover:bg-[#3b4a54] text-[#d1d7db] px-4 py-2.5 rounded-xl transition-all cursor-pointer"
                  >
                    Cancelar
                  </button>
                </div>
              </div>
            </div>
          )}
          </div>
        </div>
      )}
      {/* Modal de Detalhamento do Custo Projetado (Motor HR 5x2) */}
      {calculationDetailsCargo && (() => {
        const hours = calculateCargoHours(calculationDetailsCargo);

        return (
          <div className="fixed inset-0 bg-black/70 backdrop-blur-sm z-50 flex items-center justify-center p-4">
            <div className="bg-[#202c33] border border-[#2a3942] rounded-[32px] max-w-md w-full p-6 shadow-2xl animate-in zoom-in-95 duration-200 text-[#e9edef]">
              <div className="flex justify-between items-center border-b border-[#2a3942]/60 pb-3.5 mb-4">
                <div className="flex items-center gap-2.5">
                  <div className="bg-emerald-500/10 p-2 rounded-xl text-emerald-400 border border-emerald-500/20 shrink-0">
                    <Calculator size={18} />
                  </div>
                  <div className="min-w-0">
                    <h3 className="font-bold text-white text-sm truncate">Memória de Cálculo CLT &amp; HE ({hours.regime})</h3>
                    <p className="text-[10px] text-[#8696a0] truncate">Cargo: {calculationDetailsCargo.name} • {hours.regimeLabel}</p>
                  </div>
                </div>
                <button 
                  onClick={() => setCalculationDetailsCargo(null)} 
                  className="p-1.5 hover:bg-white/10 rounded-xl text-[#8696a0] transition-all shrink-0"
                >
                  <X size={18} />
                </button>
              </div>

              <div className="space-y-3.5 text-xs">
                {/* 1. Separação Diária: Normal Legal vs. HE Contratual */}
                <div className="bg-[#111b21]/60 p-3 rounded-2xl border border-[#2a3942]/40 space-y-1.5">
                  <span className="text-[10px] text-[#8696a0] uppercase font-bold tracking-wider block">1. Separação Diária (Legal vs. Praticada)</span>
                  <div className="flex justify-between font-medium text-[11px] text-white">
                    <span>Turno Contratual / Pausas:</span>
                    <span>{calculationDetailsCargo.start_time?.slice(0, 5)} às {calculationDetailsCargo.end_time?.slice(0, 5)} (-{hours.formattedBreakDaily})</span>
                  </div>
                  <div className="flex justify-between text-[11px] text-[#8696a0]">
                    <span>Jornada Praticada Líquida:</span>
                    <span className="text-indigo-300 font-bold">{hours.formattedDaily} / dia</span>
                  </div>
                  <div className="flex justify-between text-[11px] text-[#8696a0]">
                    <span>Jornada Legal Normal ({hours.regime} • {hours.legalWeeklyHours}h/sem):</span>
                    <span className="text-emerald-400 font-bold">{hours.formattedNormalDaily} / dia</span>
                  </div>
                  <div className="flex justify-between text-[11px] border-t border-[#2a3942]/40 pt-1">
                    <span className="text-amber-300 font-semibold">Hora Extra Contratual Diária:</span>
                    <span className="text-amber-300 font-extrabold">
                      {hours.dailyIsOvertime ? `+ ${hours.formattedOvertimeDaily} / dia` : '0h (Sem HE)'}
                    </span>
                  </div>
                </div>

                {/* 2. Projeção Mensal (~4,333 semanas/mês) */}
                <div className="bg-[#111b21]/60 p-3 rounded-2xl border border-[#2a3942]/40 space-y-1.5">
                  <span className="text-[10px] text-[#8696a0] uppercase font-bold tracking-wider block">2. Projeção Mensal ({hours.workDaysPerWeek}d/sem • ~{hours.expectedWorkDaysPerMonth.toFixed(2)} dias/mês)</span>
                  <div className="flex justify-between text-[11px]">
                    <span className="text-[#8696a0]">Horas Normais Trabalhadas / mês:</span>
                    <span className="text-emerald-300 font-semibold">{hours.formattedMonthlyNormal}</span>
                  </div>
                  <div className="flex justify-between text-[11px]">
                    <span className="text-[#8696a0]">Horas Extras Contratuais / mês:</span>
                    <span className="text-amber-300 font-bold">
                      {hours.monthlyIsOvertime ? `+ ${hours.formattedMonthlyOvertime}` : '0h'}
                    </span>
                  </div>
                  <div className="flex justify-between text-[11px] border-t border-[#2a3942]/30 pt-1">
                    <span className="text-[#8696a0]">Total Líquido Trabalhado / mês:</span>
                    <span className="text-white font-bold">{hours.formattedMonthly}</span>
                  </div>
                </div>

                {/* 3. Cálculo de Custo Financeiro */}
                <div className="bg-[#111b21]/60 p-3 rounded-2xl border border-[#2a3942]/40">
                  <span className="text-[10px] text-[#8696a0] uppercase font-bold tracking-wider block mb-1">3. Projeção Salarial &amp; Custo de HE</span>
                  <div className="space-y-1.5 mt-2 text-[11px]">
                    <div className="flex justify-between">
                      <span className="text-[#8696a0]">Salário Base CLT:</span>
                      <span className="text-white font-semibold">R$ {hours.salary.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-[#8696a0]">Valor Hora Normal (÷ {hours.monthlyDivisor}h):</span>
                      <span className="text-white font-medium">R$ {hours.hourlyRate.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}/h</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-[#8696a0]">Valor Hora Extra (+{Math.round((hours.overtimeRateWeekday - 1) * 100)}%):</span>
                      <span className="text-amber-400 font-medium">R$ {hours.overtimeHourlyRate.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}/h</span>
                    </div>
                    {hours.monthlyOvertimeCost > 0 && (
                      <div className="flex justify-between text-amber-300 border-t border-[#2a3942]/30 pt-1.5 mt-1">
                        <span>Adicional Mensal de HE ({hours.formattedMonthlyOvertime}):</span>
                        <span className="font-semibold">+ R$ {hours.monthlyOvertimeCost.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
                      </div>
                    )}
                  </div>
                </div>

                {/* Resultado Final */}
                <div className="bg-emerald-500/5 p-3.5 rounded-2xl border border-emerald-500/20 mt-4 flex items-center justify-between">
                  <div>
                    <span className="text-[10px] text-emerald-400 font-bold uppercase tracking-wider block">Custo Mensal Projetado</span>
                    <span className="text-[10px] text-[#8696a0]">Salário Base + HE Contratual ({hours.regime})</span>
                  </div>
                  <div className="text-right">
                    <span className="text-lg font-black text-emerald-400">R$ {hours.totalEstimatedSalary.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
                  </div>
                </div>
              </div>

              <div className="mt-5">
                <button
                  onClick={() => setCalculationDetailsCargo(null)}
                  className="w-full bg-[#2a3942] hover:bg-[#3b4a54] text-white font-semibold py-2.5 rounded-xl transition-all cursor-pointer text-center text-xs"
                >
                  Fechar
                </button>
              </div>
            </div>
          </div>
        );
      })()}

    </div>
  );
}
