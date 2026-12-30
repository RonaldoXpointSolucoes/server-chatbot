import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  useNavigate,
  useOutletContext,
  useSearchParams
} from 'react-router-dom';
import {
  AlertTriangle,
  BadgeCheck,
  Briefcase,
  Building2,
  Calendar,
  CheckCircle2,
  ClipboardCheck,
  CreditCard,
  DollarSign,
  Edit3,
  Eye,
  EyeOff,
  FileSpreadsheet,
  Filter,
  KeyRound,
  LayoutGrid,
  List,
  Menu,
  MessageSquare,
  Phone,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Sparkles,
  Umbrella,
  UserCheck,
  UserPlus,
  Users,
  X
} from 'lucide-react';
import { useChatStore } from '../../store/chatStore';
import { RhModuleHeaderNav } from '../../components/rh/RhModuleHeaderNav';
import {
  fetchHrModule360Overview,
  upsertCollaborator360,
  type HrModule360OverviewData
} from '../../services/hrModule360Service';
import type {
  HrCollaborator360,
  HrContractType,
  HrLifecycleStatus,
  UpsertHrCollaborator360Input
} from '../../types/hrModule360';

type CollaboratorDrawerTab = 'personal' | 'contract' | 'compensation' | 'ecosystem';
type ViewLayoutMode = 'cards' | 'table';

interface ToastState {
  type: 'success' | 'error' | 'info';
  message: string;
}

interface CollaboratorFormDraft {
  id: string | null;
  name: string;
  email: string;
  phone: string;
  cpf: string;
  pisPasep: string;
  rg: string;
  birthDate: string;
  zipCode: string;
  street: string;
  number: string;
  neighborhood: string;
  city: string;
  state: string;
  emergencyName: string;
  emergencyRelationship: string;
  emergencyPhone: string;
  contractType: HrContractType;
  lifecycleStatus: HrLifecycleStatus;
  isActive: boolean;
  hireDate: string;
  probationEndsAt: string;
  terminationDate: string;
  terminationReason: string;
  cbo: string;
  sectorId: string;
  cargoId: string;
  hrNotes: string;
  baseSalary: string;
  dependentsCount: string;
  vtOptIn: boolean;
  vtDaily: string;
  vrDaily: string;
  vaMonthly: string;
  healthBenefitMonthly: string;
  pixKeyType: string;
  pixKey: string;
  bankCode: string;
  bankName: string;
  bankBranch: string;
  bankAccount: string;
  bankAccountType: string;
  pin: string;
  accountingCode: string;
  esocialMatricula: string;
  timeclockEmployeeId: string;
}

const CONTRACT_TYPE_LABELS: Record<HrContractType, string> = {
  clt: 'CLT Efetivo',
  experiencia: 'Contrato de Experiência',
  intermitente: 'CLT Intermitente',
  pj: 'Prestador PJ',
  estagio: 'Estágio',
  aprendiz: 'Jovem Aprendiz',
  temporario: 'Temporário'
};

const LIFECYCLE_LABELS: Record<HrLifecycleStatus, { label: string; badgeClass: string }> = {
  active: {
    label: 'Ativo',
    badgeClass: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30'
  },
  experiencia: {
    label: 'Em Experiência',
    badgeClass: 'bg-sky-500/15 text-sky-700 dark:text-sky-300 border-sky-500/30'
  },
  onboarding: {
    label: 'Em Admissão',
    badgeClass: 'bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 border-indigo-500/30'
  },
  vacation: {
    label: 'Em Férias',
    badgeClass: 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30'
  },
  on_leave: {
    label: 'Afastado / Licença',
    badgeClass: 'bg-purple-500/15 text-purple-700 dark:text-purple-300 border-purple-500/30'
  },
  notice_period: {
    label: 'Aviso Prévio',
    badgeClass: 'bg-orange-500/15 text-orange-700 dark:text-orange-300 border-orange-500/30'
  },
  terminated: {
    label: 'Desligado',
    badgeClass: 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/30'
  }
};

function formatCurrencyBRL(value: number | null | undefined): string {
  const num = Number(value ?? 0);
  if (!Number.isFinite(num)) return 'R$ 0,00';
  return num.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

function formatCpfDisplay(raw: string | null | undefined): string {
  const digits = String(raw || '').replace(/\D/g, '');
  if (digits.length !== 11) return raw ? String(raw) : '';
  return `${digits.slice(0, 3)}.${digits.slice(3, 6)}.${digits.slice(6, 9)}-${digits.slice(9)}`;
}

function formatCpfInputMask(raw: string): string {
  const d = raw.replace(/\D/g, '').slice(0, 11);
  if (d.length <= 3) return d;
  if (d.length <= 6) return `${d.slice(0, 3)}.${d.slice(3)}`;
  if (d.length <= 9) return `${d.slice(0, 3)}.${d.slice(3, 6)}.${d.slice(6)}`;
  return `${d.slice(0, 3)}.${d.slice(3, 6)}.${d.slice(6, 9)}-${d.slice(9)}`;
}

function formatIsoDateBR(iso: string | null | undefined): string {
  const clean = String(iso || '').trim().slice(0, 10);
  const m = clean.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return '';
  return `${m[3]}/${m[2]}/${m[1]}`;
}

function computeTenureLabel(hireDateIso: string | null | undefined): string {
  const clean = String(hireDateIso || '').trim().slice(0, 10);
  const m = clean.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return '';
  const start = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  const now = new Date();
  const diffDays = Math.max(0, Math.floor((now.getTime() - start.getTime()) / 86400000));
  if (diffDays < 30) return `${diffDays}d`;
  const months = Math.floor(diffDays / 30.4375);
  const yrs = Math.floor(months / 12);
  const remMonths = months % 12;
  if (yrs === 0) return `${months}m`;
  return remMonths > 0 ? `${yrs}a ${remMonths}m` : `${yrs}a`;
}

function addDaysToIso(iso: string, days: number): string {
  const m = String(iso || '').trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return '';
  const dt = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + days));
  return dt.toISOString().slice(0, 10);
}

function getInitials(name: string): string {
  const parts = String(name || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return 'RH';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

function hasCollaboratorPendingData(c: HrCollaborator360): boolean {
  if (!c.isActive || c.lifecycleStatus === 'terminated') return false;
  const cpfDigits = String(c.cpf || '').replace(/\D/g, '');
  return (
    c.baseSalary === null ||
    c.baseSalary <= 0 ||
    !c.hireDate ||
    cpfDigits.length !== 11
  );
}

function parseInputDecimal(raw: string): number {
  const clean = String(raw || '').trim().replace(/\s/g, '');
  if (!clean) return 0;
  const normalized =
    clean.includes(',') && clean.includes('.')
      ? clean.replace(/\./g, '').replace(',', '.')
      : clean.includes(',')
        ? clean.replace(',', '.')
        : clean;
  const num = Number.parseFloat(normalized);
  return Number.isFinite(num) && num >= 0 ? Number(num.toFixed(2)) : 0;
}

function createDraftFromCollaborator(collab?: HrCollaborator360 | null): CollaboratorFormDraft {
  if (!collab) {
    return {
      id: null,
      name: '',
      email: '',
      phone: '',
      cpf: '',
      pisPasep: '',
      rg: '',
      birthDate: '',
      zipCode: '',
      street: '',
      number: '',
      neighborhood: '',
      city: '',
      state: '',
      emergencyName: '',
      emergencyRelationship: '',
      emergencyPhone: '',
      contractType: 'clt',
      lifecycleStatus: 'active',
      isActive: true,
      hireDate: '',
      probationEndsAt: '',
      terminationDate: '',
      terminationReason: '',
      cbo: '',
      sectorId: '',
      cargoId: '',
      hrNotes: '',
      baseSalary: '',
      dependentsCount: '0',
      vtOptIn: false,
      vtDaily: '0',
      vrDaily: '0',
      vaMonthly: '0',
      healthBenefitMonthly: '0',
      pixKeyType: 'cpf',
      pixKey: '',
      bankCode: '',
      bankName: '',
      bankBranch: '',
      bankAccount: '',
      bankAccountType: 'corrente',
      pin: '',
      accountingCode: '',
      esocialMatricula: '',
      timeclockEmployeeId: ''
    };
  }

  return {
    id: collab.id,
    name: collab.name || '',
    email: collab.email || '',
    phone: collab.phone || '',
    cpf: formatCpfDisplay(collab.cpf),
    pisPasep: collab.pisPasep || '',
    rg: collab.rg || '',
    birthDate: collab.birthDate ? collab.birthDate.slice(0, 10) : '',
    zipCode: String(collab.addressInfo?.zipCode || ''),
    street: String(collab.addressInfo?.street || ''),
    number: String(collab.addressInfo?.number || ''),
    neighborhood: String(collab.addressInfo?.neighborhood || ''),
    city: String(collab.addressInfo?.city || ''),
    state: String(collab.addressInfo?.state || ''),
    emergencyName: String(collab.emergencyContact?.name || ''),
    emergencyRelationship: String(collab.emergencyContact?.relationship || ''),
    emergencyPhone: String(collab.emergencyContact?.phone || ''),
    contractType: collab.contractType || 'clt',
    lifecycleStatus: collab.lifecycleStatus || (collab.isActive ? 'active' : 'terminated'),
    isActive: collab.isActive,
    hireDate: collab.hireDate ? collab.hireDate.slice(0, 10) : '',
    probationEndsAt: collab.probationEndsAt ? collab.probationEndsAt.slice(0, 10) : '',
    terminationDate: collab.terminationDate ? collab.terminationDate.slice(0, 10) : '',
    terminationReason: collab.terminationReason || '',
    cbo: collab.cbo || '',
    sectorId: collab.sectorId || '',
    cargoId: collab.cargoId || '',
    hrNotes: collab.hrNotes || '',
    baseSalary: collab.baseSalary != null && collab.baseSalary > 0 ? String(collab.baseSalary) : '',
    dependentsCount: String(collab.dependentsCount ?? 0),
    vtOptIn: Boolean(collab.vtOptIn),
    vtDaily: String(collab.vtDaily ?? 0),
    vrDaily: String(collab.vrDaily ?? 0),
    vaMonthly: String(collab.vaMonthly ?? 0),
    healthBenefitMonthly: String(collab.healthBenefitMonthly ?? 0),
    pixKeyType: String(collab.pixKeyType || 'cpf'),
    pixKey: collab.pixKey || '',
    bankCode: String(collab.bankInfo?.bankCode || ''),
    bankName: String(collab.bankInfo?.bankName || ''),
    bankBranch: String(collab.bankInfo?.branch || ''),
    bankAccount: String(collab.bankInfo?.account || ''),
    bankAccountType: String(collab.bankInfo?.accountType || 'corrente'),
    pin: collab.totemPin || collab.pin || '',
    accountingCode: collab.accountingCode || '',
    esocialMatricula: collab.esocialMatricula || '',
    timeclockEmployeeId: collab.timeclockEmployeeId || ''
  };
}

export default function RhCollaborators360Page() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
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

  const [overview, setOverview] = useState<HrModule360OverviewData | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [saving, setSaving] = useState<boolean>(false);
  const [toast, setToast] = useState<ToastState | null>(null);

  // Filters & View State
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [sectorFilter, setSectorFilter] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<string>('active_only');
  const [onlyPendingData, setOnlyPendingData] = useState<boolean>(false);
  const [layoutMode, setLayoutMode] = useState<ViewLayoutMode>('cards');
  const [revealedPinIds, setRevealedPinIds] = useState<Record<string, boolean>>({});

  // 360º Drawer / Modal State
  const [drawerOpen, setDrawerOpen] = useState<boolean>(false);
  const [drawerTab, setDrawerTab] = useState<CollaboratorDrawerTab>('personal');
  const [editingCollab, setEditingCollab] = useState<HrCollaborator360 | null>(null);
  const [draft, setDraft] = useState<CollaboratorFormDraft>(() => createDraftFromCollaborator(null));

  const showToast = useCallback((type: ToastState['type'], message: string) => {
    setToast({ type, message });
  }, []);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 5000);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const loadOverview = useCallback(
    async (isSilent = false) => {
      if (!activeTenantId) {
        setLoading(false);
        return;
      }
      if (isSilent) setRefreshing(true);
      else setLoading(true);

      try {
        const data = await fetchHrModule360Overview(activeTenantId);
        setOverview(data);
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        showToast('error', `Falha ao carregar cadastro 360º de colaboradores: ${msg}`);
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [activeTenantId, showToast]
  );

  useEffect(() => {
    void loadOverview(false);
  }, [loadOverview]);

  // Deep-link handling (?profileId=<uuid> or ?filter=pending or ?new=1)
  useEffect(() => {
    if (!overview) return;
    const filterParam = searchParams.get('filter');
    if (filterParam === 'pending') {
      setOnlyPendingData(true);
    }
    const wantNew = searchParams.get('new');
    if (wantNew === '1') {
      setEditingCollab(null);
      setDraft(createDraftFromCollaborator(null));
      setDrawerTab('personal');
      setDrawerOpen(true);
      const next = new URLSearchParams(searchParams);
      next.delete('new');
      setSearchParams(next, { replace: true });
      return;
    }
    const targetProfileId = searchParams.get('profileId');
    if (targetProfileId) {
      const found = overview.collaborators.find((c) => c.id === targetProfileId);
      if (found) {
        setEditingCollab(found);
        setDraft(createDraftFromCollaborator(found));
        setDrawerTab('personal');
        setDrawerOpen(true);
        const next = new URLSearchParams(searchParams);
        next.delete('profileId');
        setSearchParams(next, { replace: true });
      }
    }
  }, [overview, searchParams, setSearchParams]);

  const openNewCollaboratorModal = () => {
    setEditingCollab(null);
    setDraft(createDraftFromCollaborator(null));
    setDrawerTab('personal');
    setDrawerOpen(true);
  };

  const openEditCollaboratorModal = (
    collab: HrCollaborator360,
    initialTab: CollaboratorDrawerTab = 'personal'
  ) => {
    setEditingCollab(collab);
    setDraft(createDraftFromCollaborator(collab));
    setDrawerTab(initialTab);
    setDrawerOpen(true);
  };

  const toggleRevealPin = (id: string) => {
    setRevealedPinIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const collaborators = useMemo(() => overview?.collaborators || [], [overview]);
  const sectors = useMemo(
    () => (overview?.sectors || []) as Array<{ id: string; name: string }>,
    [overview]
  );
  const cargos = useMemo(
    () =>
      (overview?.cargos || []) as Array<{
        id: string;
        name: string;
        sectorId?: string | null;
        salary?: number | null;
      }>,
    [overview]
  );

  // KPI & Readiness Metrics
  const metrics = useMemo(() => {
    const activeList = collaborators.filter(
      (c) => c.isActive && c.lifecycleStatus !== 'terminated'
    );
    const inProbationOrOnboarding = activeList.filter(
      (c) =>
        c.lifecycleStatus === 'experiencia' ||
        c.lifecycleStatus === 'onboarding' ||
        c.contractType === 'experiencia'
    ).length;
    const onVacationOrLeave = activeList.filter(
      (c) =>
        c.lifecycleStatus === 'vacation' ||
        c.lifecycleStatus === 'on_leave' ||
        c.lifecycleStatus === 'notice_period'
    ).length;

    let monthlyBasePayroll = 0;
    let monthlyBenefitsEstimate = 0;
    let withSalaryCount = 0;
    let missingSalaryCount = 0;
    let missingHireDateCount = 0;
    let missingCpfCount = 0;
    let pendingAnyCount = 0;

    let withChatCount = 0;
    let withPinCount = 0;
    let withSlotCount = 0;
    let withChecklistsCount = 0;

    for (const c of activeList) {
      if (c.baseSalary && c.baseSalary > 0) {
        monthlyBasePayroll += c.baseSalary;
        withSalaryCount += 1;
      } else {
        missingSalaryCount += 1;
      }

      const vtMonthly = c.vtOptIn && c.vtDaily > 0 ? c.vtDaily * 22 : 0;
      const vrMonthly = c.vrDaily > 0 ? c.vrDaily * 22 : 0;
      monthlyBenefitsEstimate +=
        vtMonthly + vrMonthly + (c.vaMonthly || 0) + (c.healthBenefitMonthly || 0);

      if (!c.hireDate) missingHireDateCount += 1;
      if (String(c.cpf || '').replace(/\D/g, '').length !== 11) missingCpfCount += 1;
      if (hasCollaboratorPendingData(c)) pendingAnyCount += 1;

      if (c.hasChatLogin) withChatCount += 1;
      if (c.totemPin || c.pin) withPinCount += 1;
      if (c.workforceSlotId) withSlotCount += 1;
      if (c.assignedChecklistsCount > 0) withChecklistsCount += 1;
    }

    return {
      totalAll: collaborators.length,
      activeCount: activeList.length,
      terminatedCount: collaborators.length - activeList.length,
      inProbationOrOnboarding,
      onVacationOrLeave,
      monthlyBasePayroll,
      monthlyBenefitsEstimate,
      withSalaryCount,
      missingSalaryCount,
      missingHireDateCount,
      missingCpfCount,
      pendingAnyCount,
      withChatCount,
      withPinCount,
      withSlotCount,
      withChecklistsCount
    };
  }, [collaborators]);

  const filteredCollaborators = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return collaborators.filter((c) => {
      const isTerminated = !c.isActive || c.lifecycleStatus === 'terminated';
      if (statusFilter === 'active_only' && isTerminated) return false;
      if (statusFilter === 'terminated' && !isTerminated) return false;
      if (
        statusFilter !== 'all' &&
        statusFilter !== 'active_only' &&
        statusFilter !== 'terminated' &&
        c.lifecycleStatus !== statusFilter
      ) {
        return false;
      }

      if (sectorFilter !== 'all' && c.sectorId !== sectorFilter) {
        return false;
      }

      if (onlyPendingData && !hasCollaboratorPendingData(c)) {
        return false;
      }

      if (!q) return true;

      const haystack = [
        c.name,
        c.email,
        c.phone,
        c.cpf,
        c.cargoName,
        c.sectorName,
        c.slotCode ? `#${c.slotCode}` : '',
        c.accountingCode,
        c.esocialMatricula,
        c.timeclockEmployeeId
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();

      return haystack.includes(q);
    });
  }, [collaborators, searchQuery, sectorFilter, statusFilter, onlyPendingData]);

  const handleSaveCollaborator = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeTenantId) return;

    const cleanName = draft.name.trim();
    if (!cleanName) {
      showToast('error', 'Informe o nome completo do colaborador.');
      setDrawerTab('personal');
      return;
    }

    const cleanPin = draft.pin.trim();
    if (cleanPin && !/^[0-9]{5}$/.test(cleanPin)) {
      showToast('error', 'O PIN do Totem deve conter exatamente 5 dígitos numéricos (ou ficar em branco para geração automática).');
      setDrawerTab('ecosystem');
      return;
    }

    const cpfDigits = draft.cpf.replace(/\D/g, '');
    if (cpfDigits.length > 0 && cpfDigits.length !== 11) {
      showToast('error', 'O CPF informado deve conter os 11 dígitos válidos.');
      setDrawerTab('personal');
      return;
    }

    const salaryNum = draft.baseSalary.trim() ? parseInputDecimal(draft.baseSalary) : null;
    const isTerminatedStatus = draft.lifecycleStatus === 'terminated' || !draft.isActive;

    const payload: UpsertHrCollaborator360Input = {
      id: draft.id,
      name: cleanName,
      email: draft.email.trim() || null,
      phone: draft.phone.trim() || null,
      pin: cleanPin || undefined,
      isActive: !isTerminatedStatus,
      cpf: cpfDigits.length === 11 ? cpfDigits : null,
      pisPasep: draft.pisPasep.trim() || null,
      rg: draft.rg.trim() || null,
      birthDate: draft.birthDate || null,
      hireDate: draft.hireDate || null,
      probationEndsAt: draft.probationEndsAt || null,
      terminationDate: isTerminatedStatus ? draft.terminationDate || null : null,
      terminationReason: isTerminatedStatus ? draft.terminationReason.trim() || null : null,
      contractType: draft.contractType,
      lifecycleStatus: isTerminatedStatus ? 'terminated' : draft.lifecycleStatus,
      cbo: draft.cbo.trim() || null,
      sectorId: draft.sectorId || null,
      cargoId: draft.cargoId || null,
      unitId: overview?.activeUnitId || null,
      baseSalary: salaryNum,
      dependentsCount: Math.max(0, Math.trunc(Number(draft.dependentsCount) || 0)),
      vtOptIn: draft.vtOptIn,
      vtDaily: parseInputDecimal(draft.vtDaily),
      vrDaily: parseInputDecimal(draft.vrDaily),
      vaMonthly: parseInputDecimal(draft.vaMonthly),
      healthBenefitMonthly: parseInputDecimal(draft.healthBenefitMonthly),
      pixKeyType: draft.pixKey.trim() ? draft.pixKeyType : null,
      pixKey: draft.pixKey.trim() || null,
      bankInfo: {
        bankCode: draft.bankCode.trim(),
        bankName: draft.bankName.trim(),
        branch: draft.bankBranch.trim(),
        account: draft.bankAccount.trim(),
        accountType: draft.bankAccountType
      },
      addressInfo: {
        zipCode: draft.zipCode.trim(),
        street: draft.street.trim(),
        number: draft.number.trim(),
        neighborhood: draft.neighborhood.trim(),
        city: draft.city.trim(),
        state: draft.state.trim().toUpperCase()
      },
      emergencyContact: {
        name: draft.emergencyName.trim(),
        relationship: draft.emergencyRelationship.trim(),
        phone: draft.emergencyPhone.trim()
      },
      accountingCode: draft.accountingCode.trim() || null,
      esocialMatricula: draft.esocialMatricula.trim() || null,
      timeclockEmployeeId: draft.timeclockEmployeeId.trim() || null,
      hrNotes: draft.hrNotes.trim() || null
    };

    setSaving(true);
    try {
      const saved = await upsertCollaborator360(activeTenantId, payload);
      setDrawerOpen(false);
      showToast(
        'success',
        draft.id
          ? `Ficha 360º de ${saved.name} atualizada com sucesso!`
          : `Colaborador ${saved.name} cadastrado com sucesso${saved.totemPin ? ` (PIN Totem: ${saved.totemPin})` : ''}!`
      );
      await loadOverview(true);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      showToast('error', `Erro ao salvar ficha 360º do colaborador: ${msg}`);
    } finally {
      setSaving(false);
    }
  };

  const companyDisplayName =
    overview?.companyName || tenantInfo?.name || 'Estabelecimento';
  const readinessPendingCount =
    (overview?.readiness.missingEstablishmentItems.length || 0) +
    (overview?.readiness.missingCollaboratorItems.length || 0);

  return (
    <div className="h-full w-full overflow-y-auto bg-slate-50 dark:bg-[#0b141a] text-slate-900 dark:text-white">
      <div className="max-w-[1600px] mx-auto px-4 sm:px-6 lg:px-8 py-6 space-y-6">
        {/* Toast Notification */}
        {toast && (
          <div
            className={`fixed bottom-5 right-5 z-50 max-w-md px-4 py-3 rounded-2xl border shadow-2xl backdrop-blur-md flex items-center gap-3 text-xs font-bold transition-all ${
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
            <button
              type="button"
              onClick={() => setToast(null)}
              className="opacity-70 hover:opacity-100"
            >
              <X size={14} />
            </button>
          </div>
        )}

        {/* Shared RH Module Top Navigation */}
        <div className="flex items-center gap-3">
          {outletCtx?.setShowMainSidebar && (
            <button
              type="button"
              onClick={() => outletCtx.setShowMainSidebar!(!outletCtx.showMainSidebar)}
              className="lg:hidden p-2.5 rounded-xl border border-slate-200 dark:border-white/10 bg-white dark:bg-[#111b21] text-slate-600 dark:text-slate-300 shrink-0"
              title="Menu Lateral"
            >
              <Menu size={18} />
            </button>
          )}
          <div className="flex-1 min-w-0">
            <RhModuleHeaderNav
              active="colaboradores"
              tenantName={companyDisplayName}
              readinessScorePercent={overview?.readiness.scorePercent ?? null}
              pendingCount={readinessPendingCount}
              onOpenParameterization={() => navigate('/rh/configuracoes')}
            />
          </div>
        </div>

        {/* Page Hero Header */}
        <div className="p-5 sm:p-6 rounded-3xl bg-white dark:bg-[#111b21] border border-slate-200 dark:border-white/10 shadow-sm">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="flex items-start gap-3.5">
              <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-indigo-600 via-violet-600 to-emerald-500 flex items-center justify-center text-white shadow-lg shadow-indigo-600/25 shrink-0">
                <Briefcase size={23} />
              </div>
              <div>
                <div className="flex items-center gap-2 flex-wrap">
                  <h1 className="text-lg sm:text-xl font-black text-slate-900 dark:text-white">
                    Colaboradores (360º) — Cadastro Único & Ciclo de Vida
                  </h1>
                  <span className="px-2.5 py-0.5 rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30 text-[11px] font-bold">
                    {overview?.settings.legalWeeklyHours || 42}h/sem • Divisor{' '}
                    {overview?.settings.monthlyDivisor || 210}
                  </span>
                </div>
                <p className="text-xs text-slate-500 dark:text-[#8696a0] mt-1 max-w-3xl">
                  Base única integrada de admissão à rescisão conectando documentos trabalhistas, salários, benefícios, login Chat/CRM, PIN do Totem Cozinha, posto na Escala 5x2 e código contábil.
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                onClick={() => void loadOverview(true)}
                disabled={refreshing}
                className="px-3 py-2 rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#182229] hover:border-indigo-400 text-xs font-bold text-slate-700 dark:text-slate-200 flex items-center gap-1.5 transition-colors"
              >
                <RefreshCw size={14} className={refreshing ? 'animate-spin text-indigo-500' : 'text-indigo-500'} />
                Atualizar
              </button>

              <button
                type="button"
                onClick={() => navigate('/rh/folha')}
                className="px-3.5 py-2 rounded-xl border border-indigo-500/30 bg-indigo-500/10 hover:bg-indigo-500/20 text-xs font-bold text-indigo-700 dark:text-indigo-300 flex items-center gap-1.5 transition-colors"
              >
                <FileSpreadsheet size={15} />
                Importar Dados da Contabilidade
              </button>

              <button
                type="button"
                onClick={openNewCollaboratorModal}
                className="px-4 py-2.5 rounded-xl bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-500 hover:to-violet-500 text-white text-xs font-black shadow-md shadow-indigo-600/25 flex items-center gap-1.5 transition-all"
              >
                <UserPlus size={15} />
                + Novo Colaborador 360º
              </button>
            </div>
          </div>
        </div>

        {/* Readiness / Pending Data Callout Banner */}
        {!loading &&
          (metrics.pendingAnyCount > 0 || overview?.readiness.requiresParameterizationModal) && (
            <div className="p-4 sm:p-5 rounded-3xl bg-gradient-to-r from-amber-500/10 via-orange-500/10 to-indigo-500/10 border border-amber-500/30 flex flex-wrap items-center justify-between gap-4">
              <div className="flex items-start gap-3">
                <div className="w-10 h-10 rounded-2xl bg-amber-500/20 border border-amber-500/30 flex items-center justify-center text-amber-600 dark:text-amber-300 shrink-0">
                  <Sparkles size={19} />
                </div>
                <div className="space-y-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-xs sm:text-sm font-black text-slate-900 dark:text-white">
                      Diagnóstico de Prontidão Cadastral 360º
                    </span>
                    {metrics.pendingAnyCount > 0 && (
                      <span className="px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-800 dark:text-amber-200 text-[11px] font-bold">
                        {metrics.pendingAnyCount} colaborador(es) com campos pendentes
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                    {metrics.missingSalaryCount > 0 && (
                      <span className="mr-3">
                        • <strong>{metrics.missingSalaryCount}</strong> sem Salário Base
                      </span>
                    )}
                    {metrics.missingHireDateCount > 0 && (
                      <span className="mr-3">
                        • <strong>{metrics.missingHireDateCount}</strong> sem Data de Admissão (necessária p/ Férias e 13º)
                      </span>
                    )}
                    {metrics.missingCpfCount > 0 && (
                      <span className="mr-3">
                        • <strong>{metrics.missingCpfCount}</strong> sem CPF (conciliação de Holerites)
                      </span>
                    )}
                    {overview?.readiness.requiresParameterizationModal && (
                      <span>
                        • Parametrização inicial da empresa aguardando confirmação
                      </span>
                    )}
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {metrics.pendingAnyCount > 0 && (
                  <button
                    type="button"
                    onClick={() => setOnlyPendingData((prev) => !prev)}
                    className={`px-3.5 py-2 rounded-xl text-xs font-black border transition-all flex items-center gap-1.5 ${
                      onlyPendingData
                        ? 'bg-amber-500 text-slate-950 border-amber-400 shadow-md'
                        : 'bg-white/80 dark:bg-[#182229] text-amber-700 dark:text-amber-300 border-amber-500/40 hover:bg-amber-500/15'
                    }`}
                  >
                    <Filter size={14} />
                    {onlyPendingData
                      ? 'Mostrando Pendências (Limpar)'
                      : `Pendências de Cadastro (${metrics.pendingAnyCount})`}
                  </button>
                )}

                {overview?.readiness.requiresParameterizationModal && (
                  <button
                    type="button"
                    onClick={() => navigate('/rh/configuracoes')}
                    className="px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold transition-colors"
                  >
                    Confirmar Parametrização 42h
                  </button>
                )}
              </div>
            </div>
          )}

        {/* 4 Executive KPI Cards */}
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
          <div className="p-5 rounded-3xl bg-white dark:bg-[#111b21] border border-slate-200 dark:border-white/10 shadow-sm">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                Colaboradores Ativos
              </span>
              <div className="w-9 h-9 rounded-xl bg-indigo-500/15 text-indigo-600 dark:text-indigo-400 flex items-center justify-center">
                <Users size={18} />
              </div>
            </div>
            <div className="mt-2 flex items-baseline gap-2">
              <span className="text-2xl font-black text-slate-900 dark:text-white">
                {metrics.activeCount}
              </span>
              <span className="text-xs text-slate-500 dark:text-[#8696a0]">
                de {metrics.totalAll} cadastrados
              </span>
            </div>
            <div className="mt-2 text-[11px] text-slate-500 dark:text-[#8696a0]">
              {metrics.withSlotCount} alocados em postos da Escala 5x2
            </div>
          </div>

          <div className="p-5 rounded-3xl bg-white dark:bg-[#111b21] border border-slate-200 dark:border-white/10 shadow-sm">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                Experiência / Férias / Licenças
              </span>
              <div className="w-9 h-9 rounded-xl bg-amber-500/15 text-amber-600 dark:text-amber-400 flex items-center justify-center">
                <Calendar size={18} />
              </div>
            </div>
            <div className="mt-2 flex items-baseline gap-3">
              <div>
                <span className="text-2xl font-black text-slate-900 dark:text-white">
                  {metrics.inProbationOrOnboarding}
                </span>
                <span className="ml-1 text-xs text-sky-600 dark:text-sky-400 font-semibold">
                  experiência
                </span>
              </div>
              <span className="text-slate-300 dark:text-white/15">|</span>
              <div>
                <span className="text-xl font-black text-slate-900 dark:text-white">
                  {metrics.onVacationOrLeave}
                </span>
                <span className="ml-1 text-xs text-amber-600 dark:text-amber-400 font-semibold">
                  férias/afast.
                </span>
              </div>
            </div>
            <div className="mt-2 text-[11px] text-slate-500 dark:text-[#8696a0]">
              {metrics.terminatedCount} desligado(s) no histórico
            </div>
          </div>

          <div className="p-5 rounded-3xl bg-white dark:bg-[#111b21] border border-slate-200 dark:border-white/10 shadow-sm">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                Folha Base Cadastrada
              </span>
              <div className="w-9 h-9 rounded-xl bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 flex items-center justify-center">
                <DollarSign size={18} />
              </div>
            </div>
            <div className="mt-2 flex items-baseline gap-2">
              <span className="text-2xl font-black text-emerald-600 dark:text-emerald-400">
                {formatCurrencyBRL(metrics.monthlyBasePayroll)}
              </span>
            </div>
            <div className="mt-2 text-[11px] text-slate-500 dark:text-[#8696a0]">
              {metrics.withSalaryCount}/{metrics.activeCount} c/ salário • +{' '}
              {formatCurrencyBRL(metrics.monthlyBenefitsEstimate)} benef./mês
            </div>
          </div>

          <div className="p-5 rounded-3xl bg-white dark:bg-[#111b21] border border-slate-200 dark:border-white/10 shadow-sm">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                Conectados ao Ecossistema
              </span>
              <div className="w-9 h-9 rounded-xl bg-violet-500/15 text-violet-600 dark:text-violet-400 flex items-center justify-center">
                <ShieldCheck size={18} />
              </div>
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-2 text-xs font-bold">
              <span className="px-2 py-1 rounded-lg bg-indigo-500/10 text-indigo-600 dark:text-indigo-300">
                Chat: {metrics.withChatCount}
              </span>
              <span className="px-2 py-1 rounded-lg bg-emerald-500/10 text-emerald-600 dark:text-emerald-300">
                PIN Totem: {metrics.withPinCount}
              </span>
              <span className="px-2 py-1 rounded-lg bg-sky-500/10 text-sky-600 dark:text-sky-300">
                Escala: {metrics.withSlotCount}
              </span>
            </div>
            <div className="mt-2 text-[11px] text-slate-500 dark:text-[#8696a0]">
              {metrics.withChecklistsCount} colaborador(es) com checklists vinculados
            </div>
          </div>
        </div>

        {/* Search & Filters Toolbar */}
        <div className="p-4 rounded-3xl bg-white dark:bg-[#111b21] border border-slate-200 dark:border-white/10 shadow-sm flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2.5 flex-1 min-w-[260px]">
            <div className="relative flex-1 min-w-[220px] max-w-md">
              <Search
                size={15}
                className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400"
              />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Buscar por nome, CPF, cargo, posto #01, código contábil..."
                className="w-full pl-9 pr-8 py-2 rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#182229] text-xs font-medium text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:border-indigo-500"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                >
                  <X size={13} />
                </button>
              )}
            </div>

            <select
              value={sectorFilter}
              onChange={(e) => setSectorFilter(e.target.value)}
              className="px-3 py-2 rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#182229] text-xs font-bold text-slate-800 dark:text-white focus:outline-none focus:border-indigo-500"
            >
              <option value="all">Todos os Setores</option>
              {sectors.map((s) => (
                <option key={s.id} value={s.id}>
                  Setor: {s.name}
                </option>
              ))}
            </select>

            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="px-3 py-2 rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#182229] text-xs font-bold text-slate-800 dark:text-white focus:outline-none focus:border-indigo-500"
            >
              <option value="active_only">Ativos & Em Operação</option>
              <option value="all">Todos (Incl. Desligados)</option>
              <option value="experiencia">Em Experiência</option>
              <option value="vacation">Em Férias</option>
              <option value="on_leave">Afastados / Licença</option>
              <option value="notice_period">Em Aviso Prévio</option>
              <option value="terminated">Desligados</option>
            </select>

            <button
              type="button"
              onClick={() => setOnlyPendingData((v) => !v)}
              className={`px-3 py-2 rounded-xl border text-xs font-bold flex items-center gap-1.5 transition-colors ${
                onlyPendingData
                  ? 'bg-amber-500/20 border-amber-500/50 text-amber-700 dark:text-amber-300'
                  : 'bg-slate-50 dark:bg-[#182229] border-slate-200 dark:border-white/10 text-slate-600 dark:text-slate-300 hover:border-amber-400'
              }`}
            >
              <AlertTriangle size={13} className="text-amber-500" />
              Pendências ({metrics.pendingAnyCount})
            </button>
          </div>

          <div className="flex items-center gap-1.5 p-1 rounded-xl bg-slate-100 dark:bg-[#182229] border border-slate-200 dark:border-white/10">
            <button
              type="button"
              onClick={() => setLayoutMode('cards')}
              className={`px-2.5 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5 transition-colors ${
                layoutMode === 'cards'
                  ? 'bg-white dark:bg-[#111b21] text-indigo-600 dark:text-indigo-300 shadow-sm'
                  : 'text-slate-500 hover:text-slate-800 dark:hover:text-white'
              }`}
            >
              <LayoutGrid size={14} />
              Cards 360º
            </button>
            <button
              type="button"
              onClick={() => setLayoutMode('table')}
              className={`px-2.5 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5 transition-colors ${
                layoutMode === 'table'
                  ? 'bg-white dark:bg-[#111b21] text-indigo-600 dark:text-indigo-300 shadow-sm'
                  : 'text-slate-500 hover:text-slate-800 dark:hover:text-white'
              }`}
            >
              <List size={14} />
              Tabela
            </button>
          </div>
        </div>

        {/* Collaborators Content */}
        {loading ? (
          <div className="p-12 rounded-3xl bg-white dark:bg-[#111b21] border border-slate-200 dark:border-white/10 text-center space-y-3">
            <RefreshCw size={26} className="mx-auto animate-spin text-indigo-500" />
            <p className="text-xs font-bold text-slate-500 dark:text-[#8696a0]">
              Carregando fichas 360º e vínculos do ecossistema...
            </p>
          </div>
        ) : filteredCollaborators.length === 0 ? (
          <div className="p-12 rounded-3xl bg-white dark:bg-[#111b21] border border-slate-200 dark:border-white/10 text-center space-y-4">
            <div className="w-12 h-12 mx-auto rounded-2xl bg-indigo-500/10 text-indigo-500 flex items-center justify-center">
              <Users size={24} />
            </div>
            <div>
              <h3 className="text-sm font-black text-slate-900 dark:text-white">
                Nenhum colaborador encontrado com os filtros atuais
              </h3>
              <p className="text-xs text-slate-500 dark:text-[#8696a0] mt-1">
                Limpe a busca ou cadastre um novo colaborador na base única 360º.
              </p>
            </div>
            <div className="flex items-center justify-center gap-2">
              {(searchQuery || onlyPendingData || sectorFilter !== 'all') && (
                <button
                  type="button"
                  onClick={() => {
                    setSearchQuery('');
                    setOnlyPendingData(false);
                    setSectorFilter('all');
                    setStatusFilter('active_only');
                  }}
                  className="px-3.5 py-2 rounded-xl border border-slate-200 dark:border-white/10 text-xs font-bold"
                >
                  Limpar Filtros
                </button>
              )}
              <button
                type="button"
                onClick={openNewCollaboratorModal}
                className="px-4 py-2 rounded-xl bg-indigo-600 text-white text-xs font-bold flex items-center gap-1.5"
              >
                <Plus size={14} />
                Novo Colaborador 360º
              </button>
            </div>
          </div>
        ) : layoutMode === 'cards' ? (
          <div className="grid grid-cols-1 md:grid-cols-2 2xl:grid-cols-3 gap-4">
            {filteredCollaborators.map((collab) => {
              const lifecycle =
                LIFECYCLE_LABELS[collab.lifecycleStatus] || LIFECYCLE_LABELS.active;
              const effectivePin = collab.totemPin || collab.pin;
              const isPinRevealed = Boolean(revealedPinIds[collab.id]);
              const cpfDigits = String(collab.cpf || '').replace(/\D/g, '');
              const tenure = computeTenureLabel(collab.hireDate);
              const benefitsMonthly =
                (collab.vtOptIn && collab.vtDaily > 0 ? collab.vtDaily * 22 : 0) +
                (collab.vrDaily > 0 ? collab.vrDaily * 22 : 0) +
                (collab.vaMonthly || 0) +
                (collab.healthBenefitMonthly || 0);

              return (
                <div
                  key={collab.id}
                  className="p-5 rounded-3xl bg-white dark:bg-[#111b21] border border-slate-200 dark:border-white/10 shadow-sm hover:border-indigo-500/40 transition-all flex flex-col justify-between gap-4"
                >
                  {/* Top Identity & Status */}
                  <div className="space-y-3.5">
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex items-center gap-3 min-w-0">
                        <div className="w-11 h-11 rounded-2xl bg-gradient-to-br from-indigo-500/20 to-emerald-500/20 border border-indigo-500/30 flex items-center justify-center text-sm font-black text-indigo-700 dark:text-indigo-200 shrink-0">
                          {getInitials(collab.name)}
                        </div>
                        <div className="min-w-0">
                          <h3 className="text-sm font-black text-slate-900 dark:text-white truncate">
                            {collab.name}
                          </h3>
                          <div className="flex items-center gap-1.5 flex-wrap mt-0.5 text-[11px] text-slate-500 dark:text-[#8696a0]">
                            <span className="font-bold text-slate-700 dark:text-slate-300">
                              {collab.cargoName || 'Cargo não vinculado'}
                            </span>
                            {collab.sectorName && (
                              <>
                                <span>•</span>
                                <span className="px-1.5 py-0.5 rounded-md bg-slate-100 dark:bg-[#182229] font-semibold">
                                  {collab.sectorName}
                                </span>
                              </>
                            )}
                          </div>
                        </div>
                      </div>

                      <div className="flex flex-col items-end gap-1 shrink-0">
                        <span
                          className={`px-2.5 py-0.5 rounded-full border text-[10px] font-black ${lifecycle.badgeClass}`}
                        >
                          {lifecycle.label}
                        </span>
                        <span className="text-[10px] font-bold text-slate-400">
                          {CONTRACT_TYPE_LABELS[collab.contractType] || 'CLT'}
                        </span>
                      </div>
                    </div>

                    {/* Ecosystem Lifecycle Badges */}
                    <div className="flex flex-wrap items-center gap-1.5 pt-1">
                      <span
                        className={`px-2 py-1 rounded-lg border text-[10px] font-bold flex items-center gap-1 ${
                          collab.hasChatLogin
                            ? 'bg-indigo-500/10 border-indigo-500/30 text-indigo-700 dark:text-indigo-300'
                            : 'bg-slate-100 dark:bg-[#182229] border-slate-200 dark:border-white/10 text-slate-400'
                        }`}
                        title={
                          collab.hasChatLogin
                            ? `Acesso Chat/CRM ativo (${collab.chatRole || 'agent'})`
                            : 'Sem usuário de login no Chat/CRM'
                        }
                      >
                        <MessageSquare size={11} />
                        {collab.hasChatLogin
                          ? `Chat (${collab.chatRole || 'Ativo'})`
                          : 'Sem Chat'}
                      </span>

                      <button
                        type="button"
                        onClick={() => effectivePin && toggleRevealPin(collab.id)}
                        className={`px-2 py-1 rounded-lg border text-[10px] font-bold flex items-center gap-1 ${
                          effectivePin
                            ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/20'
                            : 'bg-slate-100 dark:bg-[#182229] border-slate-200 dark:border-white/10 text-slate-400'
                        }`}
                        title="Clique para revelar/ocultar o PIN do Totem Cozinha"
                      >
                        <KeyRound size={11} />
                        {effectivePin ? (
                          <>
                            <span>PIN {isPinRevealed ? effectivePin : '•••••'}</span>
                            {isPinRevealed ? <EyeOff size={10} /> : <Eye size={10} />}
                          </>
                        ) : (
                          <span>Sem PIN</span>
                        )}
                      </button>

                      <button
                        type="button"
                        onClick={() => navigate('/rh/escala')}
                        className={`px-2 py-1 rounded-lg border text-[10px] font-bold flex items-center gap-1 ${
                          collab.slotCode
                            ? 'bg-sky-500/10 border-sky-500/30 text-sky-700 dark:text-sky-300 hover:bg-sky-500/20'
                            : 'bg-amber-500/10 border-amber-500/30 text-amber-700 dark:text-amber-300'
                        }`}
                      >
                        <Building2 size={11} />
                        {collab.slotCode ? `Escala #${collab.slotCode}` : 'Sem Posto 5x2'}
                      </button>

                      <span className="px-2 py-1 rounded-lg border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#182229] text-[10px] font-bold text-slate-600 dark:text-slate-300 flex items-center gap-1">
                        <ClipboardCheck size={11} className="text-indigo-500" />
                        {collab.assignedChecklistsCount} checklist(s)
                      </span>

                      {(collab.accountingCode || collab.timeclockEmployeeId) && (
                        <span className="px-2 py-1 rounded-lg border border-violet-500/30 bg-violet-500/10 text-[10px] font-bold text-violet-700 dark:text-violet-300">
                          {collab.accountingCode ? `DP #${collab.accountingCode}` : ''}
                          {collab.accountingCode && collab.timeclockEmployeeId ? ' • ' : ''}
                          {collab.timeclockEmployeeId ? `Ponto #${collab.timeclockEmployeeId}` : ''}
                        </span>
                      )}
                    </div>

                    {/* Key HR / Financial Facts */}
                    <div className="grid grid-cols-3 gap-2 p-3 rounded-2xl bg-slate-50 dark:bg-[#182229] border border-slate-200/70 dark:border-white/5 text-xs">
                      <div>
                        <span className="block text-[10px] font-bold uppercase text-slate-400">
                          Salário Base
                        </span>
                        {collab.baseSalary && collab.baseSalary > 0 ? (
                          <span className="font-black text-emerald-600 dark:text-emerald-400">
                            {formatCurrencyBRL(collab.baseSalary)}
                          </span>
                        ) : (
                          <button
                            type="button"
                            onClick={() => openEditCollaboratorModal(collab, 'compensation')}
                            className="text-[11px] font-black text-amber-600 dark:text-amber-400 underline"
                          >
                            Informar Salário
                          </button>
                        )}
                      </div>

                      <div>
                        <span className="block text-[10px] font-bold uppercase text-slate-400">
                          Admissão
                        </span>
                        {collab.hireDate ? (
                          <span className="font-bold text-slate-800 dark:text-slate-200">
                            {formatIsoDateBR(collab.hireDate)}
                            {tenure ? ` (${tenure})` : ''}
                          </span>
                        ) : (
                          <button
                            type="button"
                            onClick={() => openEditCollaboratorModal(collab, 'contract')}
                            className="text-[11px] font-black text-amber-600 dark:text-amber-400 underline"
                          >
                            Informar Admissão
                          </button>
                        )}
                      </div>

                      <div>
                        <span className="block text-[10px] font-bold uppercase text-slate-400">
                          CPF / Benef.
                        </span>
                        {cpfDigits.length === 11 ? (
                          <span className="font-semibold text-slate-700 dark:text-slate-300 text-[11px]">
                            •••.{cpfDigits.slice(3, 6)}.{cpfDigits.slice(6, 9)}-••
                          </span>
                        ) : (
                          <button
                            type="button"
                            onClick={() => openEditCollaboratorModal(collab, 'personal')}
                            className="text-[11px] font-black text-amber-600 dark:text-amber-400 underline"
                          >
                            Informar CPF
                          </button>
                        )}
                        {benefitsMonthly > 0 && (
                          <span className="block text-[10px] text-slate-500">
                            +{formatCurrencyBRL(benefitsMonthly)} benef.
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Quick Actions Footer */}
                  <div className="pt-2 border-t border-slate-100 dark:border-white/5 flex flex-wrap items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => openEditCollaboratorModal(collab, 'personal')}
                      className="flex-1 px-3 py-2 rounded-xl bg-indigo-600/10 hover:bg-indigo-600/20 border border-indigo-500/30 text-indigo-700 dark:text-indigo-300 text-xs font-black flex items-center justify-center gap-1.5 transition-colors"
                    >
                      <Edit3 size={13} />
                      Editar Ficha 360º
                    </button>

                    <button
                      type="button"
                      onClick={() => navigate(`/rh/provisoes?profileId=${collab.id}`)}
                      className="px-3 py-2 rounded-xl border border-slate-200 dark:border-white/10 hover:border-emerald-400 text-xs font-bold text-slate-700 dark:text-slate-200 flex items-center gap-1.5 transition-colors"
                      title="Simular Férias, 13º ou Rescisão TRCT"
                    >
                      <Umbrella size={13} className="text-emerald-500" />
                      Férias / TRCT
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          /* Executive Table View */
          <div className="rounded-3xl bg-white dark:bg-[#111b21] border border-slate-200 dark:border-white/10 shadow-sm overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-white/10 bg-slate-50/80 dark:bg-[#182229] text-[10px] font-black uppercase tracking-wider text-slate-500 dark:text-[#8696a0]">
                    <th className="py-3.5 px-4">Colaborador & Cargo</th>
                    <th className="py-3.5 px-3">Contrato & Status</th>
                    <th className="py-3.5 px-3">Admissão & CPF</th>
                    <th className="py-3.5 px-3">Salário Base</th>
                    <th className="py-3.5 px-3">Ecossistema (Chat / PIN / Escala)</th>
                    <th className="py-3.5 px-4 text-right">Ações</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-white/5 text-xs">
                  {filteredCollaborators.map((collab) => {
                    const lifecycle =
                      LIFECYCLE_LABELS[collab.lifecycleStatus] || LIFECYCLE_LABELS.active;
                    const effectivePin = collab.totemPin || collab.pin;
                    const isPinRevealed = Boolean(revealedPinIds[collab.id]);

                    return (
                      <tr
                        key={collab.id}
                        className="hover:bg-slate-50/80 dark:hover:bg-white/[0.02] transition-colors"
                      >
                        <td className="py-3 px-4">
                          <div className="font-black text-slate-900 dark:text-white">
                            {collab.name}
                          </div>
                          <div className="text-[11px] text-slate-500 dark:text-[#8696a0]">
                            {collab.cargoName || 'Sem cargo'}
                            {collab.sectorName ? ` • ${collab.sectorName}` : ''}
                            {collab.accountingCode ? ` • Cód. DP ${collab.accountingCode}` : ''}
                          </div>
                        </td>
                        <td className="py-3 px-3">
                          <span
                            className={`inline-block px-2 py-0.5 rounded-full border text-[10px] font-black ${lifecycle.badgeClass}`}
                          >
                            {lifecycle.label}
                          </span>
                          <div className="text-[10px] text-slate-400 mt-0.5">
                            {CONTRACT_TYPE_LABELS[collab.contractType] || 'CLT'}
                          </div>
                        </td>
                        <td className="py-3 px-3">
                          <div>
                            {collab.hireDate ? (
                              <span className="font-bold">
                                {formatIsoDateBR(collab.hireDate)}
                              </span>
                            ) : (
                              <button
                                type="button"
                                onClick={() => openEditCollaboratorModal(collab, 'contract')}
                                className="text-amber-600 dark:text-amber-400 font-bold underline"
                              >
                                Informar Admissão
                              </button>
                            )}
                          </div>
                          <div className="text-[11px] text-slate-500">
                            {collab.cpf ? formatCpfDisplay(collab.cpf) : 'CPF pendente'}
                          </div>
                        </td>
                        <td className="py-3 px-3 font-black">
                          {collab.baseSalary && collab.baseSalary > 0 ? (
                            <span className="text-emerald-600 dark:text-emerald-400">
                              {formatCurrencyBRL(collab.baseSalary)}
                            </span>
                          ) : (
                            <button
                              type="button"
                              onClick={() => openEditCollaboratorModal(collab, 'compensation')}
                              className="text-amber-600 dark:text-amber-400 underline"
                            >
                              Informar
                            </button>
                          )}
                        </td>
                        <td className="py-3 px-3">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span
                              className={`px-2 py-0.5 rounded-md text-[10px] font-bold ${
                                collab.hasChatLogin
                                  ? 'bg-indigo-500/15 text-indigo-600 dark:text-indigo-300'
                                  : 'bg-slate-100 dark:bg-[#182229] text-slate-400'
                              }`}
                            >
                              {collab.hasChatLogin ? 'Chat OK' : 'Sem Chat'}
                            </span>
                            {effectivePin && (
                              <button
                                type="button"
                                onClick={() => toggleRevealPin(collab.id)}
                                className="px-2 py-0.5 rounded-md bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 text-[10px] font-bold"
                              >
                                PIN {isPinRevealed ? effectivePin : '•••••'}
                              </button>
                            )}
                            <span className="px-2 py-0.5 rounded-md bg-sky-500/15 text-sky-700 dark:text-sky-300 text-[10px] font-bold">
                              {collab.slotCode ? `#${collab.slotCode}` : 'Sem Posto'}
                            </span>
                          </div>
                        </td>
                        <td className="py-3 px-4 text-right">
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => openEditCollaboratorModal(collab, 'personal')}
                              className="px-2.5 py-1.5 rounded-lg bg-indigo-600/15 text-indigo-700 dark:text-indigo-300 font-bold hover:bg-indigo-600/25"
                            >
                              Ficha 360º
                            </button>
                            <button
                              type="button"
                              onClick={() => navigate(`/rh/provisoes?profileId=${collab.id}`)}
                              className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-white/10 font-bold hover:border-emerald-400"
                            >
                              Férias/TRCT
                            </button>
                          </div>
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

      {/* 4-Tab Modal / Drawer Ficha 360º do Colaborador */}
      {drawerOpen && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-end">
          <form
            onSubmit={handleSaveCollaborator}
            className="w-full max-w-3xl h-full bg-white dark:bg-[#111b21] border-l border-slate-200 dark:border-white/10 shadow-2xl flex flex-col"
          >
            {/* Modal Header */}
            <div className="px-6 py-4 border-b border-slate-200 dark:border-white/10 flex items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-2xl bg-gradient-to-br from-indigo-600 to-emerald-500 text-white flex items-center justify-center font-black text-sm">
                  {draft.name ? getInitials(draft.name) : <UserCheck size={18} />}
                </div>
                <div>
                  <h2 className="text-base font-black text-slate-900 dark:text-white">
                    {draft.id ? `Ficha 360º • ${draft.name || 'Colaborador'}` : 'Novo Colaborador 360º'}
                  </h2>
                  <p className="text-[11px] text-slate-500 dark:text-[#8696a0]">
                    Cadastro unificado RH, Escala 5x2, Totem Cozinha e Contabilidade (preserva PIN e permissões existentes)
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setDrawerOpen(false)}
                className="p-2 rounded-xl border border-slate-200 dark:border-white/10 text-slate-400 hover:text-slate-700 dark:hover:text-white"
              >
                <X size={16} />
              </button>
            </div>

            {/* 4 Navigation Tabs */}
            <div className="px-6 pt-3 border-b border-slate-200 dark:border-white/10 bg-slate-50/70 dark:bg-[#182229]/60 flex gap-1.5 overflow-x-auto">
              {(
                [
                  { key: 'personal', label: '1. Dados Pessoais & Docs', icon: Users },
                  { key: 'contract', label: '2. Contrato, Cargo & Admissão', icon: Briefcase },
                  { key: 'compensation', label: '3. Salário, Benefícios & PIX', icon: CreditCard },
                  { key: 'ecosystem', label: '4. Ecossistema, PIN & DP', icon: KeyRound }
                ] as Array<{ key: CollaboratorDrawerTab; label: string; icon: React.ComponentType<{ size?: number }> }>
              ).map((t) => {
                const Icon = t.icon;
                const isActive = drawerTab === t.key;
                return (
                  <button
                    key={t.key}
                    type="button"
                    onClick={() => setDrawerTab(t.key)}
                    className={`px-3.5 py-2.5 rounded-t-xl text-xs font-black flex items-center gap-1.5 border-b-2 whitespace-nowrap transition-colors ${
                      isActive
                        ? 'border-indigo-500 text-indigo-600 dark:text-indigo-300 bg-white dark:bg-[#111b21]'
                        : 'border-transparent text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
                    }`}
                  >
                    <Icon size={14} />
                    {t.label}
                  </button>
                );
              })}
            </div>

            {/* Scrollable Form Body */}
            <div className="flex-1 overflow-y-auto p-6 space-y-5">
              {drawerTab === 'personal' && (
                <div className="space-y-5">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div className="sm:col-span-2">
                      <label className="block text-[11px] font-bold uppercase text-slate-400 mb-1">
                        Nome Completo *
                      </label>
                      <input
                        type="text"
                        required
                        value={draft.name}
                        onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                        placeholder="Ex.: Leonardo Martins da Silva"
                        className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#182229] text-xs font-bold text-slate-900 dark:text-white"
                      />
                    </div>

                    <div>
                      <label className="block text-[11px] font-bold uppercase text-slate-400 mb-1">
                        CPF (11 dígitos)
                      </label>
                      <input
                        type="text"
                        value={draft.cpf}
                        onChange={(e) =>
                          setDraft({ ...draft, cpf: formatCpfInputMask(e.target.value) })
                        }
                        placeholder="000.000.000-00"
                        className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#182229] text-xs font-bold text-slate-900 dark:text-white"
                      />
                    </div>

                    <div>
                      <label className="block text-[11px] font-bold uppercase text-slate-400 mb-1">
                        PIS / PASEP / NIT
                      </label>
                      <input
                        type="text"
                        value={draft.pisPasep}
                        onChange={(e) => setDraft({ ...draft, pisPasep: e.target.value })}
                        placeholder="000.00000.00-0"
                        className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#182229] text-xs font-bold text-slate-900 dark:text-white"
                      />
                    </div>

                    <div>
                      <label className="block text-[11px] font-bold uppercase text-slate-400 mb-1">
                        RG / Documento de Identidade
                      </label>
                      <input
                        type="text"
                        value={draft.rg}
                        onChange={(e) => setDraft({ ...draft, rg: e.target.value })}
                        placeholder="Ex.: 45.123.789-X"
                        className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#182229] text-xs font-bold text-slate-900 dark:text-white"
                      />
                    </div>

                    <div>
                      <label className="block text-[11px] font-bold uppercase text-slate-400 mb-1">
                        Data de Nascimento
                      </label>
                      <input
                        type="date"
                        value={draft.birthDate}
                        onChange={(e) => setDraft({ ...draft, birthDate: e.target.value })}
                        className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#182229] text-xs font-bold text-slate-900 dark:text-white"
                      />
                    </div>

                    <div>
                      <label className="block text-[11px] font-bold uppercase text-slate-400 mb-1">
                        WhatsApp / Telefone
                      </label>
                      <div className="relative">
                        <Phone
                          size={13}
                          className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400"
                        />
                        <input
                          type="text"
                          value={draft.phone}
                          onChange={(e) => setDraft({ ...draft, phone: e.target.value })}
                          placeholder="(11) 99999-9999"
                          className="w-full pl-8 pr-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#182229] text-xs font-bold text-slate-900 dark:text-white"
                        />
                      </div>
                    </div>

                    <div>
                      <label className="block text-[11px] font-bold uppercase text-slate-400 mb-1">
                        E-mail
                      </label>
                      <input
                        type="email"
                        value={draft.email}
                        onChange={(e) => setDraft({ ...draft, email: e.target.value })}
                        placeholder="colaborador@empresa.com.br"
                        className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#182229] text-xs font-bold text-slate-900 dark:text-white"
                      />
                    </div>
                  </div>

                  {/* Endereço Residencial */}
                  <div className="p-4 rounded-2xl bg-slate-50 dark:bg-[#182229]/70 border border-slate-200 dark:border-white/10 space-y-3">
                    <span className="text-xs font-black text-slate-800 dark:text-slate-200">
                      Endereço Residencial (Vale-Transporte & eSocial)
                    </span>
                    <div className="grid grid-cols-1 sm:grid-cols-6 gap-3">
                      <input
                        type="text"
                        value={draft.zipCode}
                        onChange={(e) => setDraft({ ...draft, zipCode: e.target.value })}
                        placeholder="CEP"
                        className="sm:col-span-2 px-3 py-2 rounded-xl border border-slate-200 dark:border-white/10 bg-white dark:bg-[#111b21] text-xs"
                      />
                      <input
                        type="text"
                        value={draft.street}
                        onChange={(e) => setDraft({ ...draft, street: e.target.value })}
                        placeholder="Logradouro / Rua"
                        className="sm:col-span-3 px-3 py-2 rounded-xl border border-slate-200 dark:border-white/10 bg-white dark:bg-[#111b21] text-xs"
                      />
                      <input
                        type="text"
                        value={draft.number}
                        onChange={(e) => setDraft({ ...draft, number: e.target.value })}
                        placeholder="Nº"
                        className="sm:col-span-1 px-3 py-2 rounded-xl border border-slate-200 dark:border-white/10 bg-white dark:bg-[#111b21] text-xs"
                      />
                      <input
                        type="text"
                        value={draft.neighborhood}
                        onChange={(e) => setDraft({ ...draft, neighborhood: e.target.value })}
                        placeholder="Bairro"
                        className="sm:col-span-2 px-3 py-2 rounded-xl border border-slate-200 dark:border-white/10 bg-white dark:bg-[#111b21] text-xs"
                      />
                      <input
                        type="text"
                        value={draft.city}
                        onChange={(e) => setDraft({ ...draft, city: e.target.value })}
                        placeholder="Cidade"
                        className="sm:col-span-3 px-3 py-2 rounded-xl border border-slate-200 dark:border-white/10 bg-white dark:bg-[#111b21] text-xs"
                      />
                      <input
                        type="text"
                        maxLength={2}
                        value={draft.state}
                        onChange={(e) => setDraft({ ...draft, state: e.target.value.toUpperCase() })}
                        placeholder="UF"
                        className="sm:col-span-1 px-3 py-2 rounded-xl border border-slate-200 dark:border-white/10 bg-white dark:bg-[#111b21] text-xs uppercase"
                      />
                    </div>
                  </div>

                  {/* Contato de Emergência */}
                  <div className="p-4 rounded-2xl bg-slate-50 dark:bg-[#182229]/70 border border-slate-200 dark:border-white/10 space-y-3">
                    <span className="text-xs font-black text-slate-800 dark:text-slate-200">
                      Contato de Emergência Familiar
                    </span>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <input
                        type="text"
                        value={draft.emergencyName}
                        onChange={(e) => setDraft({ ...draft, emergencyName: e.target.value })}
                        placeholder="Nome do Contato"
                        className="px-3 py-2 rounded-xl border border-slate-200 dark:border-white/10 bg-white dark:bg-[#111b21] text-xs"
                      />
                      <input
                        type="text"
                        value={draft.emergencyRelationship}
                        onChange={(e) =>
                          setDraft({ ...draft, emergencyRelationship: e.target.value })
                        }
                        placeholder="Parentesco (Ex.: Mãe, Cônjuge)"
                        className="px-3 py-2 rounded-xl border border-slate-200 dark:border-white/10 bg-white dark:bg-[#111b21] text-xs"
                      />
                      <input
                        type="text"
                        value={draft.emergencyPhone}
                        onChange={(e) => setDraft({ ...draft, emergencyPhone: e.target.value })}
                        placeholder="Telefone Emergência"
                        className="px-3 py-2 rounded-xl border border-slate-200 dark:border-white/10 bg-white dark:bg-[#111b21] text-xs"
                      />
                    </div>
                  </div>
                </div>
              )}

              {drawerTab === 'contract' && (
                <div className="space-y-5">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-[11px] font-bold uppercase text-slate-400 mb-1">
                        Modalidade Contratual
                      </label>
                      <select
                        value={draft.contractType}
                        onChange={(e) =>
                          setDraft({ ...draft, contractType: e.target.value as HrContractType })
                        }
                        className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#182229] text-xs font-bold text-slate-900 dark:text-white"
                      >
                        {Object.entries(CONTRACT_TYPE_LABELS).map(([k, label]) => (
                          <option key={k} value={k}>
                            {label}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div>
                      <label className="block text-[11px] font-bold uppercase text-slate-400 mb-1">
                        Status no Ciclo de Vida
                      </label>
                      <select
                        value={draft.lifecycleStatus}
                        onChange={(e) => {
                          const nextStatus = e.target.value as HrLifecycleStatus;
                          setDraft({
                            ...draft,
                            lifecycleStatus: nextStatus,
                            isActive: nextStatus !== 'terminated'
                          });
                        }}
                        className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#182229] text-xs font-bold text-slate-900 dark:text-white"
                      >
                        {Object.entries(LIFECYCLE_LABELS).map(([k, v]) => (
                          <option key={k} value={k}>
                            {v.label}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div>
                      <label className="block text-[11px] font-bold uppercase text-slate-400 mb-1">
                        Data de Admissão (Base Férias & 13º)
                      </label>
                      <input
                        type="date"
                        value={draft.hireDate}
                        onChange={(e) => setDraft({ ...draft, hireDate: e.target.value })}
                        className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#182229] text-xs font-bold text-slate-900 dark:text-white"
                      />
                    </div>

                    <div>
                      <div className="flex items-center justify-between mb-1">
                        <label className="text-[11px] font-bold uppercase text-slate-400">
                          Término da Experiência
                        </label>
                        {draft.hireDate && (
                          <div className="flex items-center gap-1 text-[10px] font-bold">
                            <button
                              type="button"
                              onClick={() =>
                                setDraft({
                                  ...draft,
                                  probationEndsAt: addDaysToIso(draft.hireDate, 44)
                                })
                              }
                              className="px-1.5 py-0.5 rounded bg-indigo-500/15 text-indigo-600 dark:text-indigo-300"
                            >
                              +45d
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                setDraft({
                                  ...draft,
                                  probationEndsAt: addDaysToIso(draft.hireDate, 89)
                                })
                              }
                              className="px-1.5 py-0.5 rounded bg-indigo-500/15 text-indigo-600 dark:text-indigo-300"
                            >
                              +90d
                            </button>
                          </div>
                        )}
                      </div>
                      <input
                        type="date"
                        value={draft.probationEndsAt}
                        onChange={(e) => setDraft({ ...draft, probationEndsAt: e.target.value })}
                        className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#182229] text-xs font-bold text-slate-900 dark:text-white"
                      />
                    </div>

                    <div>
                      <label className="block text-[11px] font-bold uppercase text-slate-400 mb-1">
                        Setor Operacional
                      </label>
                      <select
                        value={draft.sectorId}
                        onChange={(e) => setDraft({ ...draft, sectorId: e.target.value })}
                        className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#182229] text-xs font-bold text-slate-900 dark:text-white"
                      >
                        <option value="">Selecione o Setor...</option>
                        {sectors.map((s) => (
                          <option key={s.id} value={s.id}>
                            {s.name}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div>
                      <label className="block text-[11px] font-bold uppercase text-slate-400 mb-1">
                        Cargo / Função
                      </label>
                      <select
                        value={draft.cargoId}
                        onChange={(e) => {
                          const nextCargoId = e.target.value;
                          const matchedCargo = cargos.find((c) => c.id === nextCargoId);
                          setDraft((prev) => ({
                            ...prev,
                            cargoId: nextCargoId,
                            sectorId:
                              !prev.sectorId && matchedCargo?.sectorId
                                ? matchedCargo.sectorId
                                : prev.sectorId,
                            baseSalary:
                              !prev.baseSalary && matchedCargo?.salary
                                ? String(matchedCargo.salary)
                                : prev.baseSalary
                          }));
                        }}
                        className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#182229] text-xs font-bold text-slate-900 dark:text-white"
                      >
                        <option value="">Selecione o Cargo...</option>
                        {cargos.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.name}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div>
                      <label className="block text-[11px] font-bold uppercase text-slate-400 mb-1">
                        Código CBO
                      </label>
                      <input
                        type="text"
                        value={draft.cbo}
                        onChange={(e) => setDraft({ ...draft, cbo: e.target.value })}
                        placeholder="Ex.: 513205 (Cozinheiro / Chapeiro)"
                        className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#182229] text-xs font-bold text-slate-900 dark:text-white"
                      />
                    </div>
                  </div>

                  {draft.lifecycleStatus === 'terminated' && (
                    <div className="p-4 rounded-2xl bg-rose-500/10 border border-rose-500/30 grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <div>
                        <label className="block text-[11px] font-bold uppercase text-rose-400 mb-1">
                          Data do Desligamento
                        </label>
                        <input
                          type="date"
                          value={draft.terminationDate}
                          onChange={(e) => setDraft({ ...draft, terminationDate: e.target.value })}
                          className="w-full px-3 py-2 rounded-xl border border-rose-500/30 bg-white dark:bg-[#111b21] text-xs font-bold"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-bold uppercase text-rose-400 mb-1">
                          Motivo / Modalidade da Rescisão
                        </label>
                        <input
                          type="text"
                          value={draft.terminationReason}
                          onChange={(e) =>
                            setDraft({ ...draft, terminationReason: e.target.value })
                          }
                          placeholder="Ex.: Sem justa causa / Pedido de demissão"
                          className="w-full px-3 py-2 rounded-xl border border-rose-500/30 bg-white dark:bg-[#111b21] text-xs font-bold"
                        />
                      </div>
                    </div>
                  )}

                  <div>
                    <label className="block text-[11px] font-bold uppercase text-slate-400 mb-1">
                      Anotações Internas de RH / Prontuário
                    </label>
                    <textarea
                      rows={3}
                      value={draft.hrNotes}
                      onChange={(e) => setDraft({ ...draft, hrNotes: e.target.value })}
                      placeholder="Observações contratuais, acordos de horário, histórico de promoções..."
                      className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#182229] text-xs text-slate-900 dark:text-white"
                    />
                  </div>
                </div>
              )}

              {drawerTab === 'compensation' && (
                <div className="space-y-5">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-[11px] font-bold uppercase text-slate-400 mb-1">
                        Salário Base Mensal (R$)
                      </label>
                      <input
                        type="text"
                        value={draft.baseSalary}
                        onChange={(e) => setDraft({ ...draft, baseSalary: e.target.value })}
                        placeholder="Ex.: 2200,00"
                        className="w-full px-3.5 py-2.5 rounded-xl border border-emerald-500/40 bg-emerald-500/5 text-sm font-black text-emerald-700 dark:text-emerald-300"
                      />
                      <span className="text-[10px] text-slate-400">
                        Sincroniza automaticamente com o posto vinculado na Escala 5x2.
                      </span>
                    </div>

                    <div>
                      <label className="block text-[11px] font-bold uppercase text-slate-400 mb-1">
                        Nº de Dependentes (IRRF 2026)
                      </label>
                      <input
                        type="number"
                        min={0}
                        max={20}
                        value={draft.dependentsCount}
                        onChange={(e) => setDraft({ ...draft, dependentsCount: e.target.value })}
                        className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#182229] text-xs font-bold"
                      />
                      <span className="text-[10px] text-slate-400">
                        Dedução legal de R$ 189,59 por dependente no IRRF 2026.
                      </span>
                    </div>
                  </div>

                  {/* Benefícios */}
                  <div className="p-4 rounded-2xl bg-slate-50 dark:bg-[#182229]/70 border border-slate-200 dark:border-white/10 space-y-3">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-black text-slate-800 dark:text-slate-200">
                        Pacote de Benefícios (VT, VR, VA & Saúde)
                      </span>
                      <label className="inline-flex items-center gap-2 text-xs font-bold cursor-pointer">
                        <input
                          type="checkbox"
                          checked={draft.vtOptIn}
                          onChange={(e) => setDraft({ ...draft, vtOptIn: e.target.checked })}
                          className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                        />
                        Optante por Vale-Transporte (teto 6%)
                      </label>
                    </div>

                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                      <div>
                        <label className="block text-[10px] font-bold uppercase text-slate-400 mb-1">
                          VT Diário (R$)
                        </label>
                        <input
                          type="text"
                          value={draft.vtDaily}
                          onChange={(e) => setDraft({ ...draft, vtDaily: e.target.value })}
                          className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-white/10 bg-white dark:bg-[#111b21] text-xs font-bold"
                        />
                      </div>
                      <div>
                        <label className="block text-[10px] font-bold uppercase text-slate-400 mb-1">
                          VR Diário (R$)
                        </label>
                        <input
                          type="text"
                          value={draft.vrDaily}
                          onChange={(e) => setDraft({ ...draft, vrDaily: e.target.value })}
                          className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-white/10 bg-white dark:bg-[#111b21] text-xs font-bold"
                        />
                      </div>
                      <div>
                        <label className="block text-[10px] font-bold uppercase text-slate-400 mb-1">
                          VA / Cesta Mensal (R$)
                        </label>
                        <input
                          type="text"
                          value={draft.vaMonthly}
                          onChange={(e) => setDraft({ ...draft, vaMonthly: e.target.value })}
                          className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-white/10 bg-white dark:bg-[#111b21] text-xs font-bold"
                        />
                      </div>
                      <div>
                        <label className="block text-[10px] font-bold uppercase text-slate-400 mb-1">
                          Saúde Mensal (R$)
                        </label>
                        <input
                          type="text"
                          value={draft.healthBenefitMonthly}
                          onChange={(e) =>
                            setDraft({ ...draft, healthBenefitMonthly: e.target.value })
                          }
                          className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-white/10 bg-white dark:bg-[#111b21] text-xs font-bold"
                        />
                      </div>
                    </div>
                  </div>

                  {/* PIX & Dados Bancários */}
                  <div className="p-4 rounded-2xl bg-slate-50 dark:bg-[#182229]/70 border border-slate-200 dark:border-white/10 space-y-3">
                    <span className="text-xs font-black text-slate-800 dark:text-slate-200">
                      Dados Bancários & Chave PIX para Pagamento de Folha
                    </span>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <div>
                        <label className="block text-[10px] font-bold uppercase text-slate-400 mb-1">
                          Tipo Chave PIX
                        </label>
                        <select
                          value={draft.pixKeyType}
                          onChange={(e) => setDraft({ ...draft, pixKeyType: e.target.value })}
                          className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-white/10 bg-white dark:bg-[#111b21] text-xs font-bold"
                        >
                          <option value="cpf">CPF</option>
                          <option value="phone">Celular</option>
                          <option value="email">E-mail</option>
                          <option value="evp">Chave Aleatória</option>
                        </select>
                      </div>
                      <div className="sm:col-span-2">
                        <label className="block text-[10px] font-bold uppercase text-slate-400 mb-1">
                          Chave PIX
                        </label>
                        <input
                          type="text"
                          value={draft.pixKey}
                          onChange={(e) => setDraft({ ...draft, pixKey: e.target.value })}
                          placeholder="Informe a chave PIX do colaborador"
                          className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-white/10 bg-white dark:bg-[#111b21] text-xs font-bold"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
                      <input
                        type="text"
                        value={draft.bankCode}
                        onChange={(e) => setDraft({ ...draft, bankCode: e.target.value })}
                        placeholder="Cód. Banco (341)"
                        className="px-3 py-2 rounded-xl border border-slate-200 dark:border-white/10 bg-white dark:bg-[#111b21] text-xs"
                      />
                      <input
                        type="text"
                        value={draft.bankName}
                        onChange={(e) => setDraft({ ...draft, bankName: e.target.value })}
                        placeholder="Banco (Itaú, Nubank...)"
                        className="px-3 py-2 rounded-xl border border-slate-200 dark:border-white/10 bg-white dark:bg-[#111b21] text-xs"
                      />
                      <input
                        type="text"
                        value={draft.bankBranch}
                        onChange={(e) => setDraft({ ...draft, bankBranch: e.target.value })}
                        placeholder="Agência"
                        className="px-3 py-2 rounded-xl border border-slate-200 dark:border-white/10 bg-white dark:bg-[#111b21] text-xs"
                      />
                      <input
                        type="text"
                        value={draft.bankAccount}
                        onChange={(e) => setDraft({ ...draft, bankAccount: e.target.value })}
                        placeholder="Conta c/ Dígito"
                        className="px-3 py-2 rounded-xl border border-slate-200 dark:border-white/10 bg-white dark:bg-[#111b21] text-xs"
                      />
                      <select
                        value={draft.bankAccountType}
                        onChange={(e) => setDraft({ ...draft, bankAccountType: e.target.value })}
                        className="px-3 py-2 rounded-xl border border-slate-200 dark:border-white/10 bg-white dark:bg-[#111b21] text-xs font-bold"
                      >
                        <option value="corrente">Corrente</option>
                        <option value="salario">Salário</option>
                        <option value="poupanca">Poupança</option>
                      </select>
                    </div>
                  </div>
                </div>
              )}

              {drawerTab === 'ecosystem' && (
                <div className="space-y-5">
                  {/* Read-only Chat / RBAC safety card */}
                  <div className="p-4 rounded-2xl bg-indigo-500/10 border border-indigo-500/30 flex items-start gap-3">
                    <BadgeCheck size={18} className="text-indigo-500 shrink-0 mt-0.5" />
                    <div className="text-xs space-y-1">
                      <div className="font-black text-slate-900 dark:text-white">
                        Proteção Integral de Acessos Chat / CRM & Totem PWA
                      </div>
                      <p className="text-slate-600 dark:text-slate-300 leading-relaxed">
                        {editingCollab?.hasChatLogin
                          ? `Este colaborador possui login ativo no Chat/CRM (perfil: ${editingCollab.chatRole || 'agent'}). Suas credenciais e caixas permitidas permanecem 100% intactas.`
                          : 'Este colaborador opera como perfil operacional de RH/Totem (sem login no painel de atendimento Chat/CRM).'}
                      </p>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-[11px] font-bold uppercase text-slate-400 mb-1">
                        PIN do Totem Cozinha (5 dígitos)
                      </label>
                      <input
                        type="text"
                        maxLength={5}
                        value={draft.pin}
                        onChange={(e) =>
                          setDraft({ ...draft, pin: e.target.value.replace(/\D/g, '').slice(0, 5) })
                        }
                        placeholder={draft.id ? 'Mantém PIN atual se vazio' : 'Gerado automaticamente se vazio'}
                        className="w-full px-3.5 py-2.5 rounded-xl border border-emerald-500/40 bg-slate-50 dark:bg-[#182229] text-xs font-black tracking-widest"
                      />
                      <span className="text-[10px] text-slate-400">
                        Utilizado para assinar Checklists Operacionais e Ponto no Totem PWA.
                      </span>
                    </div>

                    <div>
                      <label className="block text-[11px] font-bold uppercase text-slate-400 mb-1">
                        Código na Contabilidade / Folha DP
                      </label>
                      <input
                        type="text"
                        value={draft.accountingCode}
                        onChange={(e) => setDraft({ ...draft, accountingCode: e.target.value })}
                        placeholder="Ex.: 005"
                        className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#182229] text-xs font-bold"
                      />
                      <span className="text-[10px] text-slate-400">
                        Vincula automaticamente holerites e planilhas da contabilidade em Folha & Contabilidade.
                      </span>
                    </div>

                    <div>
                      <label className="block text-[11px] font-bold uppercase text-slate-400 mb-1">
                        Matrícula eSocial
                      </label>
                      <input
                        type="text"
                        value={draft.esocialMatricula}
                        onChange={(e) => setDraft({ ...draft, esocialMatricula: e.target.value })}
                        placeholder="Ex.: S2200-0005"
                        className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#182229] text-xs font-bold"
                      />
                    </div>

                    <div>
                      <label className="block text-[11px] font-bold uppercase text-slate-400 mb-1">
                        ID / PIS no Relógio de Ponto (REP-P)
                      </label>
                      <input
                        type="text"
                        value={draft.timeclockEmployeeId}
                        onChange={(e) =>
                          setDraft({ ...draft, timeclockEmployeeId: e.target.value })
                        }
                        placeholder="Identificador no sistema de ponto"
                        className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#182229] text-xs font-bold"
                      />
                    </div>
                  </div>
                </div>
              )}
            </div>

            {/* Modal Footer */}
            <div className="px-6 py-4 border-t border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#182229] flex items-center justify-between gap-3">
              <button
                type="button"
                onClick={() => setDrawerOpen(false)}
                className="px-4 py-2.5 rounded-xl border border-slate-200 dark:border-white/10 text-xs font-bold text-slate-600 dark:text-slate-300"
              >
                Cancelar
              </button>

              <button
                type="submit"
                disabled={saving}
                className="px-5 py-2.5 rounded-xl bg-gradient-to-r from-indigo-600 to-emerald-600 hover:from-indigo-500 hover:to-emerald-500 disabled:opacity-50 text-white text-xs font-black shadow-lg shadow-indigo-600/25 flex items-center gap-2"
              >
                {saving ? <RefreshCw size={14} className="animate-spin" /> : <CheckCircle2 size={15} />}
                {saving
                  ? 'Salvando Ficha 360º...'
                  : draft.id
                    ? 'Salvar Alterações 360º'
                    : 'Cadastrar Colaborador 360º'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
