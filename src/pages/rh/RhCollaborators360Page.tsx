import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  useNavigate,
  useOutletContext,
  useSearchParams
} from 'react-router-dom';
import {
  AlertTriangle,
  Archive,
  ArrowRight,
  BadgeCheck,
  Briefcase,
  Building2,
  Calendar,
  CheckCircle2,
  ClipboardCheck,
  CreditCard,
  Dices,
  DollarSign,
  Edit3,
  Eraser,
  Eye,
  EyeOff,
  FileSpreadsheet,
  Filter,
  FolderOpen,
  History,
  KeyRound,
  LayoutGrid,
  List,
  MapPin,
  Menu,
  MessageSquare,
  Phone,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldCheck,
  Sparkles,
  Trash2,
  Umbrella,
  UserCheck,
  UserMinus,
  UserPlus,
  Users,
  X
} from 'lucide-react';
import { useChatStore } from '../../store/chatStore';
import { RhModuleHeaderNav } from '../../components/rh/RhModuleHeaderNav';
import {
  CollaboratorTerminationModal,
  TERMINATION_MODALITY_OPTIONS
} from '../../components/rh/CollaboratorTerminationModal';
import { CollaboratorDeleteModal } from '../../components/rh/CollaboratorDeleteModal';
import {
  CollaboratorAuditLogsDrawer,
  formatDiffValuePT
} from '../../components/rh/CollaboratorAuditLogsDrawer';
import { CollaboratorHistoricalDossierModal } from '../../components/rh/CollaboratorHistoricalDossierModal';
import {
  createCargoQuick,
  deleteCollaborator360,
  fetchCollaboratorHistoricalDossier,
  fetchHrModule360Overview,
  reactivateCollaborator360,
  resolveCurrentHrActor,
  terminateCollaborator360,
  upsertCollaborator360,
  type DeleteCollaborator360Params,
  type HrAuditActor,
  type HrCollaboratorHistoricalDossier,
  type HrCollaboratorSlotAction,
  type HrModule360OverviewData,
  type TerminateCollaborator360Params
} from '../../services/hrModule360Service';
import type {
  HrCollaborator360,
  HrContractType,
  HrLifecycleStatus,
  HrScaleRegime,
  UpsertHrCollaborator360Input
} from '../../types/hrModule360';

type CollaboratorDrawerTab =
  | 'personal'
  | 'contract'
  | 'compensation'
  | 'ecosystem'
  | 'history';

type ViewLayoutMode = 'cards' | 'table';
type ActiveStatusFilter =
  | 'active_only'
  | 'all_active'
  | 'experiencia'
  | 'vacation_leave'
  | 'notice_period';

type SlotAllocationMode = 'keep' | 'link_slot' | 'create_slot' | 'release_slot';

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
  complement: string;
  neighborhood: string;
  city: string;
  state: string;
  emergencyName: string;
  emergencyRelationship: string;
  emergencyPhone: string;
  contractType: HrContractType;
  lifecycleStatus: HrLifecycleStatus;
  isActive: boolean;
  role: string;
  hireDate: string;
  probationEndsAt: string;
  terminationDate: string;
  terminationReason: string;
  cbo: string;
  sectorId: string;
  cargoId: string;
  unitIds: string[];
  sectorIds: string[];
  hrNotes: string;
  // 5x2 Workforce Slot Allocation
  slotMode: SlotAllocationMode;
  targetSlotId: string;
  newSlotTitle: string;
  slotStartTime: string;
  slotEndTime: string;
  slotBreakMinutes: string;
  slotScaleRegime: HrScaleRegime;
  // Compensation & Bank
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
  bankAccountDigit: string;
  bankAccountType: string;
  bankHolderName: string;
  bankHolderDocument: string;
  // Ecosystem, PIN, Checklists & DP
  pin: string;
  pinMode: 'preserve_or_custom' | 'generate_new' | 'clear';
  assignedChecklistIds: string[];
  accountingCode: string;
  esocialMatricula: string;
  timeclockEmployeeId: string;
}

interface ReactivationDraftState {
  collaborator: HrCollaborator360;
  lifecycleStatus: HrLifecycleStatus;
  hireDate: string;
  cargoId: string;
  sectorId: string;
  targetSlotId: string;
  reason: string;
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

const OPERATIONAL_ROLE_OPTIONS: Array<{ value: string; label: string }> = [
  { value: 'operator', label: 'Operador / Colaborador (Totem & Rotinas)' },
  { value: 'manager', label: 'Gerente / Liderança de Turno' },
  { value: 'company_admin', label: 'Administrador da Empresa' }
];

const SCALE_REGIME_OPTIONS: Array<{ value: HrScaleRegime; label: string }> = [
  { value: '5x2', label: 'Escala 5x2 (EC 141/2026 • 42h / 8h24m)' },
  { value: '6x1', label: 'Escala 6x1 (Comércio / CCT)' },
  { value: '12x36', label: 'Escala 12x36' },
  { value: 'custom', label: 'Jornada Personalizada' }
];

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

function formatCepInputMask(raw: string): string {
  const d = raw.replace(/\D/g, '').slice(0, 8);
  if (d.length <= 5) return d;
  return `${d.slice(0, 5)}-${d.slice(5)}`;
}

function formatIsoDateBR(iso: string | null | undefined): string {
  const clean = String(iso || '').trim().slice(0, 10);
  const m = clean.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return '';
  return `${m[3]}/${m[2]}/${m[1]}`;
}

function formatDateTimeShortBR(iso: string | null | undefined): string {
  if (!iso) return '—';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return String(iso);
  return dt.toLocaleString('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  });
}

function computeTenureLabel(
  hireDateIso: string | null | undefined,
  endDateIso?: string | null
): string {
  const clean = String(hireDateIso || '').trim().slice(0, 10);
  const m = clean.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return '';
  const start = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  let end = new Date();
  if (endDateIso) {
    const em = String(endDateIso).trim().slice(0, 10).match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (em) {
      end = new Date(Date.UTC(Number(em[1]), Number(em[2]) - 1, Number(em[3])));
    }
  }
  const diffDays = Math.max(0, Math.floor((end.getTime() - start.getTime()) / 86400000));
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

function isTerminatedCollaborator(c: HrCollaborator360): boolean {
  return !c.isActive || c.lifecycleStatus === 'terminated';
}

function hasCollaboratorPendingData(c: HrCollaborator360): boolean {
  if (isTerminatedCollaborator(c)) return false;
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

function createDraftFromCollaborator(
  collab?: HrCollaborator360 | null,
  defaultUnitId?: string | null
): CollaboratorFormDraft {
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
      complement: '',
      neighborhood: '',
      city: '',
      state: '',
      emergencyName: '',
      emergencyRelationship: '',
      emergencyPhone: '',
      contractType: 'clt',
      lifecycleStatus: 'active',
      isActive: true,
      role: 'operator',
      hireDate: '',
      probationEndsAt: '',
      terminationDate: '',
      terminationReason: '',
      cbo: '',
      sectorId: '',
      cargoId: '',
      unitIds: defaultUnitId ? [defaultUnitId] : [],
      sectorIds: [],
      hrNotes: '',
      slotMode: 'keep',
      targetSlotId: '',
      newSlotTitle: '',
      slotStartTime: '11:00',
      slotEndTime: '20:24',
      slotBreakMinutes: '60',
      slotScaleRegime: '5x2',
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
      bankAccountDigit: '',
      bankAccountType: 'corrente',
      bankHolderName: '',
      bankHolderDocument: '',
      pin: '',
      pinMode: 'preserve_or_custom',
      assignedChecklistIds: [],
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
    zipCode: formatCepInputMask(String(collab.addressInfo?.zipCode || '')),
    street: String(collab.addressInfo?.street || ''),
    number: String(collab.addressInfo?.number || ''),
    complement: String(collab.addressInfo?.complement || ''),
    neighborhood: String(collab.addressInfo?.neighborhood || ''),
    city: String(collab.addressInfo?.city || ''),
    state: String(collab.addressInfo?.state || ''),
    emergencyName: String(collab.emergencyContact?.name || ''),
    emergencyRelationship: String(collab.emergencyContact?.relationship || ''),
    emergencyPhone: String(collab.emergencyContact?.phone || ''),
    contractType: collab.contractType || 'clt',
    lifecycleStatus: collab.lifecycleStatus || (collab.isActive ? 'active' : 'terminated'),
    isActive: collab.isActive,
    role: collab.role || 'operator',
    hireDate: collab.hireDate ? collab.hireDate.slice(0, 10) : '',
    probationEndsAt: collab.probationEndsAt ? collab.probationEndsAt.slice(0, 10) : '',
    terminationDate: collab.terminationDate ? collab.terminationDate.slice(0, 10) : '',
    terminationReason: collab.terminationReason || '',
    cbo: collab.cbo || '',
    sectorId: collab.sectorId || '',
    cargoId: collab.cargoId || '',
    unitIds:
      Array.isArray(collab.unitIds) && collab.unitIds.length > 0
        ? [...collab.unitIds]
        : defaultUnitId
          ? [defaultUnitId]
          : [],
    sectorIds:
      Array.isArray(collab.sectorIds) && collab.sectorIds.length > 0
        ? [...collab.sectorIds]
        : collab.sectorId
          ? [collab.sectorId]
          : [],
    hrNotes: collab.hrNotes || '',
    slotMode: 'keep',
    targetSlotId: collab.workforceSlotId || '',
    newSlotTitle: collab.cargoName || '',
    slotStartTime: collab.slotStartTime || '11:00',
    slotEndTime: collab.slotEndTime || '20:24',
    slotBreakMinutes: String(collab.slotBreakMinutes ?? 60),
    slotScaleRegime: collab.slotScaleRegime || '5x2',
    baseSalary:
      collab.baseSalary != null && collab.baseSalary > 0 ? String(collab.baseSalary) : '',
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
    bankAccountDigit: String(collab.bankInfo?.accountDigit || ''),
    bankAccountType: String(collab.bankInfo?.accountType || 'corrente'),
    bankHolderName: String(collab.bankInfo?.holderName || ''),
    bankHolderDocument: String(collab.bankInfo?.holderDocument || ''),
    pin: collab.totemPin || collab.pin || '',
    pinMode: 'preserve_or_custom',
    assignedChecklistIds: Array.isArray(collab.assignedChecklistIds)
      ? [...collab.assignedChecklistIds]
      : [],
    accountingCode: collab.accountingCode || '',
    esocialMatricula: collab.esocialMatricula || '',
    timeclockEmployeeId: collab.timeclockEmployeeId || ''
  };
}

export default function RhCollaborators360Page() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const outletCtx =
    (useOutletContext() as
      | { showMainSidebar?: boolean; setShowMainSidebar?: (v: boolean) => void }
      | null) || null;

  const tenantInfo = useChatStore((state) => state.tenantInfo);
  const chatAgents = useChatStore((state) => state.agents);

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

  // Filters & Archive View State
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [sectorFilter, setSectorFilter] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<ActiveStatusFilter>('active_only');
  const [onlyPendingData, setOnlyPendingData] = useState<boolean>(false);
  const [showArchiveView, setShowArchiveView] = useState<boolean>(false);
  const [layoutMode, setLayoutMode] = useState<ViewLayoutMode>('cards');
  const [revealedPinIds, setRevealedPinIds] = useState<Record<string, boolean>>({});
  const [drawerPinRevealed, setDrawerPinRevealed] = useState<boolean>(false);

  // 5-Tab 360º Drawer State
  const [drawerOpen, setDrawerOpen] = useState<boolean>(false);
  const [drawerTab, setDrawerTab] = useState<CollaboratorDrawerTab>('personal');
  const [editingCollab, setEditingCollab] = useState<HrCollaborator360 | null>(null);
  const [draft, setDraft] = useState<CollaboratorFormDraft>(() =>
    createDraftFromCollaborator(null)
  );
  const [cepLoading, setCepLoading] = useState<boolean>(false);

  // Inline Quick Cargo Creation State
  const [quickCargoOpen, setQuickCargoOpen] = useState<boolean>(false);
  const [quickCargoName, setQuickCargoName] = useState<string>('');
  const [quickCargoSectorId, setQuickCargoSectorId] = useState<string>('');
  const [quickCargoSalary, setQuickCargoSalary] = useState<string>('');
  const [creatingCargo, setCreatingCargo] = useState<boolean>(false);

  // Drawer Tab 5 Live Historical Dossier
  const [drawerDossier, setDrawerDossier] = useState<HrCollaboratorHistoricalDossier | null>(
    null
  );
  const [drawerDossierLoading, setDrawerDossierLoading] = useState<boolean>(false);

  // Guided Modals & Audit Drawer State
  const [terminationTarget, setTerminationTarget] = useState<HrCollaborator360 | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<HrCollaborator360 | null>(null);
  const [reactivationDraft, setReactivationDraft] = useState<ReactivationDraftState | null>(
    null
  );
  const [dossierModalTarget, setDossierModalTarget] = useState<{
    profileId: string;
    name: string;
  } | null>(null);
  const [auditDrawerOpen, setAuditDrawerOpen] = useState<boolean>(false);
  const [lifecycleSubmitting, setLifecycleSubmitting] = useState<boolean>(false);

  const showToast = useCallback((type: ToastState['type'], message: string) => {
    setToast({ type, message });
  }, []);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 5000);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const resolveLoggedActor = useCallback(async (): Promise<HrAuditActor> => {
    let hint: Partial<HrAuditActor> | null = null;
    if (typeof window !== 'undefined') {
      const email =
        sessionStorage.getItem('current_user_email') ||
        localStorage.getItem('current_user_email') ||
        null;
      const storedName =
        sessionStorage.getItem('current_user_full_name') ||
        localStorage.getItem('current_user_full_name') ||
        sessionStorage.getItem('current_user_name') ||
        localStorage.getItem('current_user_name') ||
        null;
      const storedRole =
        sessionStorage.getItem('current_user_role') ||
        localStorage.getItem('current_user_role') ||
        null;
      const storedId =
        sessionStorage.getItem('current_user_id') ||
        localStorage.getItem('current_user_id') ||
        localStorage.getItem('current_user_agent_id') ||
        null;

      const matchedAgent =
        email && Array.isArray(chatAgents)
          ? chatAgents.find(
              (a: any) =>
                String(a?.email ?? '').trim().toLowerCase() === email.trim().toLowerCase()
            )
          : null;

      hint = {
        userId: matchedAgent?.id || storedId,
        name: (matchedAgent?.full_name || storedName || '')?.trim() || undefined,
        email: email || undefined,
        role: matchedAgent?.role || storedRole || undefined
      };
    }
    return resolveCurrentHrActor(hint);
  }, [chatAgents]);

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

  const loadDrawerHistory = useCallback(
    async (profileId: string) => {
      if (!activeTenantId || !profileId) return;
      setDrawerDossierLoading(true);
      try {
        const data = await fetchCollaboratorHistoricalDossier(activeTenantId, profileId);
        setDrawerDossier(data);
      } catch {
        setDrawerDossier(null);
      } finally {
        setDrawerDossierLoading(false);
      }
    },
    [activeTenantId]
  );

  useEffect(() => {
    if (drawerOpen && drawerTab === 'history' && draft.id) {
      void loadDrawerHistory(draft.id);
    }
  }, [drawerOpen, drawerTab, draft.id, loadDrawerHistory]);

  const openNewCollaboratorModal = useCallback(() => {
    setEditingCollab(null);
    setDraft(createDraftFromCollaborator(null, overview?.activeUnitId));
    setDrawerPinRevealed(true);
    setQuickCargoOpen(false);
    setDrawerDossier(null);
    setDrawerTab('personal');
    setDrawerOpen(true);
  }, [overview?.activeUnitId]);

  const openEditCollaboratorModal = useCallback(
    (collab: HrCollaborator360, initialTab: CollaboratorDrawerTab = 'personal') => {
      setEditingCollab(collab);
      setDraft(createDraftFromCollaborator(collab, overview?.activeUnitId));
      setDrawerPinRevealed(false);
      setQuickCargoOpen(false);
      setDrawerDossier(null);
      setDrawerTab(initialTab);
      setDrawerOpen(true);
    },
    [overview?.activeUnitId]
  );

  const openReactivationModal = useCallback((collab: HrCollaborator360) => {
    setReactivationDraft({
      collaborator: collab,
      lifecycleStatus: 'active',
      hireDate: new Date().toISOString().slice(0, 10),
      cargoId: collab.cargoId || '',
      sectorId: collab.sectorId || '',
      targetSlotId: '',
      reason: 'Readmissão / Reativação no quadro operacional'
    });
  }, []);

  // Deep-link handling (?profileId=<uuid> or ?filter=pending or ?filter=terminated or ?new=1)
  useEffect(() => {
    if (!overview) return;
    const filterParam = searchParams.get('filter');
    if (filterParam === 'pending') {
      setShowArchiveView(false);
      setOnlyPendingData(true);
    } else if (filterParam === 'terminated' || filterParam === 'archive') {
      setShowArchiveView(true);
    }
    const wantNew = searchParams.get('new');
    if (wantNew === '1') {
      openNewCollaboratorModal();
      const next = new URLSearchParams(searchParams);
      next.delete('new');
      setSearchParams(next, { replace: true });
      return;
    }
    const targetProfileId = searchParams.get('profileId');
    if (targetProfileId) {
      const found = overview.collaborators.find((c) => c.id === targetProfileId);
      if (found) {
        if (isTerminatedCollaborator(found)) {
          setShowArchiveView(true);
          setDossierModalTarget({ profileId: found.id, name: found.name });
        } else {
          openEditCollaboratorModal(found, 'personal');
        }
      } else {
        setDossierModalTarget({ profileId: targetProfileId, name: 'Colaborador' });
      }
      const next = new URLSearchParams(searchParams);
      next.delete('profileId');
      setSearchParams(next, { replace: true });
    }
  }, [
    overview,
    searchParams,
    setSearchParams,
    openNewCollaboratorModal,
    openEditCollaboratorModal
  ]);

  const handleLookupViaCep = async (rawCep: string) => {
    const digits = String(rawCep || '').replace(/\D/g, '');
    if (digits.length !== 8) return;
    setCepLoading(true);
    try {
      const resp = await fetch(`https://viacep.com.br/ws/${digits}/json/`);
      if (!resp.ok) return;
      const data = await resp.json();
      if (data && !data.erro) {
        setDraft((prev) => ({
          ...prev,
          street: data.logradouro || prev.street,
          neighborhood: data.bairro || prev.neighborhood,
          city: data.localidade || prev.city,
          state: (data.uf || prev.state || '').toUpperCase()
        }));
      }
    } catch {
      // Non-blocking fallback when offline
    } finally {
      setCepLoading(false);
    }
  };

  const handleCreateQuickCargo = async () => {
    if (!activeTenantId) return;
    const cleanCargoName = quickCargoName.trim();
    if (!cleanCargoName) {
      showToast('error', 'Informe o nome do novo cargo.');
      return;
    }
    setCreatingCargo(true);
    try {
      const salaryVal = quickCargoSalary.trim() ? parseInputDecimal(quickCargoSalary) : null;
      const created = await createCargoQuick(activeTenantId, {
        name: cleanCargoName,
        sectorId: quickCargoSectorId || draft.sectorId || null,
        salary: salaryVal
      });
      await loadOverview(true);
      setDraft((prev) => ({
        ...prev,
        cargoId: created.id,
        sectorId: prev.sectorId || created.sectorId || '',
        sectorIds:
          created.sectorId && !prev.sectorIds.includes(created.sectorId)
            ? [...prev.sectorIds, created.sectorId]
            : prev.sectorIds,
        baseSalary:
          !prev.baseSalary && created.salary ? String(created.salary) : prev.baseSalary,
        newSlotTitle: prev.newSlotTitle || created.name
      }));
      setQuickCargoName('');
      setQuickCargoSalary('');
      setQuickCargoOpen(false);
      showToast('success', `Cargo "${created.name}" criado e selecionado!`);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      showToast('error', `Erro ao criar cargo rápido: ${msg}`);
    } finally {
      setCreatingCargo(false);
    }
  };

  const toggleRevealPin = (id: string) => {
    setRevealedPinIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const collaborators = useMemo(() => overview?.collaborators || [], [overview]);
  const units = useMemo(() => overview?.units || [], [overview]);
  const sectors = useMemo(() => overview?.sectors || [], [overview]);
  const cargos = useMemo(() => overview?.cargos || [], [overview]);
  const checklists = useMemo(() => overview?.checklists || [], [overview]);
  const workforceSlots = useMemo(() => overview?.workforceSlots || [], [overview]);

  const openVacancySlots = useMemo(
    () =>
      workforceSlots.filter(
        (s) =>
          s.status === 'open_vacancy' ||
          !s.profileId ||
          (draft.id && s.profileId === draft.id)
      ),
    [workforceSlots, draft.id]
  );

  // KPI & Readiness Metrics (Strictly computed over ACTIVE collaborators only!)
  const metrics = useMemo(() => {
    const activeList = collaborators.filter((c) => !isTerminatedCollaborator(c));
    const terminatedList = collaborators.filter((c) => isTerminatedCollaborator(c));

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
      terminatedCount: terminatedList.length,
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

  // Active Operational List: STRICTLY excludes all Desligados (`isTerminatedCollaborator(c)`)
  const filteredActiveCollaborators = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return collaborators.filter((c) => {
      if (isTerminatedCollaborator(c)) return false;

      if (statusFilter === 'experiencia') {
        if (
          c.lifecycleStatus !== 'experiencia' &&
          c.lifecycleStatus !== 'onboarding' &&
          c.contractType !== 'experiencia'
        ) {
          return false;
        }
      } else if (statusFilter === 'vacation_leave') {
        if (c.lifecycleStatus !== 'vacation' && c.lifecycleStatus !== 'on_leave') {
          return false;
        }
      } else if (statusFilter === 'notice_period') {
        if (c.lifecycleStatus !== 'notice_period') {
          return false;
        }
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

  // Historical Archive List: ONLY terminated / inactive ex-collaborators
  const filteredArchivedCollaborators = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return collaborators.filter((c) => {
      if (!isTerminatedCollaborator(c)) return false;
      if (sectorFilter !== 'all' && c.sectorId !== sectorFilter) return false;
      if (!q) return true;
      const haystack = [
        c.name,
        c.email,
        c.phone,
        c.cpf,
        c.cargoName,
        c.sectorName,
        c.terminationReason,
        c.terminationModality,
        c.terminatedByName
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [collaborators, searchQuery, sectorFilter]);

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
    if (
      draft.pinMode === 'preserve_or_custom' &&
      cleanPin &&
      !/^[0-9]{5}$/.test(cleanPin)
    ) {
      showToast(
        'error',
        'O PIN do Totem deve conter exatamente 5 dígitos numéricos (ou use Gerar Novo PIN / Limpar PIN).'
      );
      setDrawerTab('ecosystem');
      return;
    }

    const cpfDigits = draft.cpf.replace(/\D/g, '');
    if (cpfDigits.length > 0 && cpfDigits.length !== 11) {
      showToast('error', 'O CPF informado deve conter os 11 dígitos válidos.');
      setDrawerTab('personal');
      return;
    }

    if (draft.slotMode === 'link_slot' && !draft.targetSlotId) {
      showToast('error', 'Selecione a vaga/posto da Escala 5x2 que deseja vincular.');
      setDrawerTab('contract');
      return;
    }

    const salaryNum = draft.baseSalary.trim() ? parseInputDecimal(draft.baseSalary) : null;
    const isTerminatedStatus = draft.lifecycleStatus === 'terminated' || !draft.isActive;

    const effectiveSectorIds = Array.from(
      new Set([...draft.sectorIds, ...(draft.sectorId ? [draft.sectorId] : [])].filter(Boolean))
    );
    const effectiveUnitIds = Array.from(
      new Set(
        [
          ...draft.unitIds,
          ...(draft.unitIds.length === 0 && overview?.activeUnitId
            ? [overview.activeUnitId]
            : [])
        ].filter(Boolean)
      )
    );

    const payload: UpsertHrCollaborator360Input = {
      id: draft.id,
      name: cleanName,
      email: draft.email.trim() || null,
      phone: draft.phone.trim() || null,
      pin:
        draft.pinMode === 'preserve_or_custom' && cleanPin ? cleanPin : undefined,
      role: draft.role || 'operator',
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
      unitId: effectiveUnitIds[0] || overview?.activeUnitId || null,
      unitIds: effectiveUnitIds,
      sectorIds: effectiveSectorIds,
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
        accountDigit: draft.bankAccountDigit.trim(),
        accountType: draft.bankAccountType,
        holderName: draft.bankHolderName.trim(),
        holderDocument: draft.bankHolderDocument.trim()
      },
      addressInfo: {
        zipCode: draft.zipCode.trim(),
        street: draft.street.trim(),
        number: draft.number.trim(),
        complement: draft.complement.trim(),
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
      hrNotes: draft.hrNotes.trim() || null,
      workScheduleOverride: {
        scaleRegime: draft.slotScaleRegime,
        contractualStartTime: draft.slotStartTime,
        contractualEndTime: draft.slotEndTime,
        breakMinutes: Math.max(0, Math.trunc(Number(draft.slotBreakMinutes) || 60))
      }
    };

    const slotAction: HrCollaboratorSlotAction = {
      mode: draft.slotMode,
      targetSlotId: draft.slotMode === 'link_slot' ? draft.targetSlotId : null,
      slotTitle:
        draft.newSlotTitle.trim() ||
        cargos.find((cg) => cg.id === draft.cargoId)?.name ||
        cleanName,
      sectorId: draft.sectorId || null,
      cargoId: draft.cargoId || null,
      unitId: effectiveUnitIds[0] || overview?.activeUnitId || null,
      contractualStartTime: draft.slotStartTime || '11:00',
      contractualEndTime: draft.slotEndTime || '20:24',
      breakMinutes: Math.max(0, Math.trunc(Number(draft.slotBreakMinutes) || 60)),
      scaleRegime: draft.slotScaleRegime || '5x2'
    };

    setSaving(true);
    try {
      const actor = await resolveLoggedActor();
      const saved = await upsertCollaborator360(activeTenantId, payload, {
        actor,
        clearPin: draft.pinMode === 'clear',
        generateNewPin: draft.pinMode === 'generate_new',
        slotAction,
        syncAssignedChecklistIds: draft.assignedChecklistIds
      });
      setDrawerOpen(false);
      showToast(
        'success',
        draft.id
          ? `Ficha 360º de ${saved.name} atualizada e registrada na auditoria!`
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

  const handleConfirmTermination = async (params: TerminateCollaborator360Params) => {
    if (!activeTenantId) return;
    setLifecycleSubmitting(true);
    try {
      const actor = await resolveLoggedActor();
      const terminated = await terminateCollaborator360(activeTenantId, params, { actor });
      setTerminationTarget(null);
      setDrawerOpen(false);
      showToast(
        'success',
        `${terminated.name} foi desligado e arquivado em "Desligados / Histórico" com dossiê preservado.`
      );
      await loadOverview(true);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      showToast('error', `Falha ao desligar colaborador: ${msg}`);
    } finally {
      setLifecycleSubmitting(false);
    }
  };

  const handleConfirmPermanentDelete = async (params: DeleteCollaborator360Params) => {
    if (!activeTenantId) return;
    setLifecycleSubmitting(true);
    try {
      const actor = await resolveLoggedActor();
      const res = await deleteCollaborator360(activeTenantId, params, { actor });
      setDeleteTarget(null);
      setDrawerOpen(false);
      showToast(
        'success',
        `Cadastro de "${res.targetCollaboratorName}" excluído permanentemente e snapshot gravado nos Logs de Auditoria.`
      );
      await loadOverview(true);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      showToast('error', msg);
    } finally {
      setLifecycleSubmitting(false);
    }
  };

  const handleConfirmReactivation = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeTenantId || !reactivationDraft) return;
    setLifecycleSubmitting(true);
    try {
      const actor = await resolveLoggedActor();
      const reactivated = await reactivateCollaborator360(
        activeTenantId,
        {
          profileId: reactivationDraft.collaborator.id,
          lifecycleStatus: reactivationDraft.lifecycleStatus,
          hireDate: reactivationDraft.hireDate || null,
          cargoId: reactivationDraft.cargoId || null,
          sectorId: reactivationDraft.sectorId || null,
          targetSlotId: reactivationDraft.targetSlotId || null,
          reason: reactivationDraft.reason.trim() || null
        },
        { actor }
      );
      setReactivationDraft(null);
      setShowArchiveView(false);
      showToast(
        'success',
        `${reactivated.name} foi reativado com sucesso no quadro operacional ativo!`
      );
      await loadOverview(true);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      showToast('error', `Falha ao reativar colaborador: ${msg}`);
    } finally {
      setLifecycleSubmitting(false);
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
            className={`fixed bottom-5 right-5 z-[70] max-w-md px-4 py-3 rounded-2xl border shadow-2xl backdrop-blur-md flex items-center gap-3 text-xs font-bold transition-all ${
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
                    Colaboradores (360º) — Cadastro Único, Escala & Auditoria
                  </h1>
                  <span className="px-2.5 py-0.5 rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30 text-[11px] font-bold">
                    {overview?.settings.legalWeeklyHours || 42}h/sem • Divisor{' '}
                    {overview?.settings.monthlyDivisor || 210}
                  </span>
                </div>
                <p className="text-xs text-slate-500 dark:text-[#8696a0] mt-1 max-w-3xl">
                  Base única integrada de admissão à rescisão conectando documentos, salários, benefícios, posto 5x2, checklists operacionais, PIN do Totem, arquivo histórico de desligados e trilha de auditoria.
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => void loadOverview(true)}
                disabled={refreshing}
                className="px-3 py-2 rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#182229] hover:border-indigo-400 text-xs font-bold text-slate-700 dark:text-slate-200 flex items-center gap-1.5 transition-colors"
              >
                <RefreshCw
                  size={14}
                  className={refreshing ? 'animate-spin text-indigo-500' : 'text-indigo-500'}
                />
                Atualizar
              </button>

              <button
                type="button"
                onClick={() => setAuditDrawerOpen(true)}
                className="px-3.5 py-2 rounded-xl border border-violet-500/35 bg-violet-500/10 hover:bg-violet-500/20 text-xs font-black text-violet-700 dark:text-violet-300 flex items-center gap-1.5 transition-colors"
              >
                <History size={15} />
                📜 Logs de Alterações & Exclusões
              </button>

              <button
                type="button"
                onClick={() => navigate('/rh/folha')}
                className="px-3.5 py-2 rounded-xl border border-indigo-500/30 bg-indigo-500/10 hover:bg-indigo-500/20 text-xs font-bold text-indigo-700 dark:text-indigo-300 flex items-center gap-1.5 transition-colors"
              >
                <FileSpreadsheet size={15} />
                Importar da Contabilidade
              </button>

              <button
                type="button"
                onClick={openNewCollaboratorModal}
                className="px-4 py-2.5 rounded-xl bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-500 hover:to-violet-500 text-white text-xs font-black shadow-md shadow-indigo-600/25 flex items-center gap-1.5 transition-all"
              >
                <UserPlus size={15} />
                Novo Colaborador 360º
              </button>
            </div>
          </div>
        </div>

        {/* Readiness / Pending Data Callout Banner (Active Collaborators Only) */}
        {!loading &&
          !showArchiveView &&
          (metrics.pendingAnyCount > 0 || overview?.readiness.requiresParameterizationModal) && (
            <div className="p-4 sm:p-5 rounded-3xl bg-gradient-to-r from-amber-500/10 via-orange-500/10 to-indigo-500/10 border border-amber-500/30 flex flex-wrap items-center justify-between gap-4">
              <div className="flex items-start gap-3">
                <div className="w-10 h-10 rounded-2xl bg-amber-500/20 border border-amber-500/30 flex items-center justify-center text-amber-600 dark:text-amber-300 shrink-0">
                  <Sparkles size={19} />
                </div>
                <div className="space-y-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-xs sm:text-sm font-black text-slate-900 dark:text-white">
                      Diagnóstico de Prontidão Cadastral 360º (Quadro Ativo)
                    </span>
                    {metrics.pendingAnyCount > 0 && (
                      <span className="px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-800 dark:text-amber-200 text-[11px] font-bold">
                        {metrics.pendingAnyCount} colaborador(es) ativo(s) com dados pendentes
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
                    onClick={() => {
                      setShowArchiveView(false);
                      setOnlyPendingData((prev) => !prev);
                    }}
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
                em operação ativa
              </span>
            </div>
            <div className="mt-2 text-[11px] text-slate-500 dark:text-[#8696a0]">
              {metrics.withSlotCount} alocados em postos da Escala 5x2
            </div>
          </div>

          <div className="p-5 rounded-3xl bg-white dark:bg-[#111b21] border border-slate-200 dark:border-white/10 shadow-sm">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                Experiência / Férias / Arquivo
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
              {metrics.terminatedCount} ex-colaborador(es) oculto(s) no histórico
            </div>
          </div>

          <div className="p-5 rounded-3xl bg-white dark:bg-[#111b21] border border-slate-200 dark:border-white/10 shadow-sm">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                Folha Base Ativa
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
              {metrics.withSalaryCount}/{metrics.activeCount} ativos c/ salário • +{' '}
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
              {metrics.withChecklistsCount} colaborador(es) ativos com checklists vinculados
            </div>
          </div>
        </div>

        {/* Search, Active Filters & Dedicated "🗂️ Desligados / Histórico (N)" Toggle Bar */}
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
                placeholder={
                  showArchiveView
                    ? 'Buscar ex-colaborador por nome, CPF, cargo, motivo...'
                    : 'Buscar ativo por nome, CPF, cargo, posto #01, código DP...'
                }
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

            {!showArchiveView && (
              <>
                <select
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value as ActiveStatusFilter)}
                  className="px-3 py-2 rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#182229] text-xs font-bold text-slate-800 dark:text-white focus:outline-none focus:border-indigo-500"
                >
                  <option value="active_only">Ativos & Em Operação</option>
                  <option value="all_active">Todos os Ativos</option>
                  <option value="experiencia">Em Experiência</option>
                  <option value="vacation_leave">Férias / Afastados</option>
                  <option value="notice_period">Aviso Prévio</option>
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
                  Pendências de Cadastro ({metrics.pendingAnyCount})
                </button>
              </>
            )}

            {/* Dedicated Archive Toggle Pill — Desligados NEVER pollute active views */}
            <button
              type="button"
              onClick={() => {
                setShowArchiveView((prev) => !prev);
                setOnlyPendingData(false);
              }}
              className={`px-3.5 py-2 rounded-xl border text-xs font-black flex items-center gap-1.5 transition-all ${
                showArchiveView
                  ? 'bg-rose-600 text-white border-rose-500 shadow-md shadow-rose-600/20'
                  : 'bg-slate-50 dark:bg-[#182229] border-slate-200 dark:border-white/10 text-slate-700 dark:text-slate-200 hover:border-rose-400'
              }`}
            >
              <Archive size={13} />
              🗂️ Desligados / Histórico ({metrics.terminatedCount})
            </button>
          </div>

          {!showArchiveView && (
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
          )}
        </div>

        {/* Main Content: Loading | Historical Archive View | Active Cards / Table */}
        {loading ? (
          <div className="p-12 rounded-3xl bg-white dark:bg-[#111b21] border border-slate-200 dark:border-white/10 text-center space-y-3">
            <RefreshCw size={26} className="mx-auto animate-spin text-indigo-500" />
            <p className="text-xs font-bold text-slate-500 dark:text-[#8696a0]">
              Carregando fichas 360º, vínculos de escala e trilha de auditoria...
            </p>
          </div>
        ) : showArchiveView ? (
          /* ================================================================
             DEDICATED HISTORICAL ARCHIVE VIEW (Ex-Colaboradores / Desligados)
             ================================================================ */
          <div className="space-y-4">
            <div className="p-5 rounded-3xl bg-gradient-to-r from-slate-900 via-slate-800 to-rose-950 text-white border border-rose-500/30 flex flex-wrap items-center justify-between gap-4">
              <div className="flex items-start gap-3.5">
                <div className="w-11 h-11 rounded-2xl bg-rose-500/20 border border-rose-400/40 flex items-center justify-center text-rose-300 shrink-0">
                  <Archive size={20} />
                </div>
                <div>
                  <h2 className="text-sm sm:text-base font-black">
                    Arquivo Histórico de Ex-Colaboradores ({filteredArchivedCollaborators.length})
                  </h2>
                  <p className="text-xs text-slate-300 mt-0.5 max-w-2xl">
                    Colaboradores desligados ficam 100% isolados das telas operacionais ativas, escalas 5x2 e alertas de pendência, mantendo holerites, férias, ponto, TRCT e auditoria intactos.
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={() => setShowArchiveView(false)}
                className="px-4 py-2 rounded-xl bg-white/10 hover:bg-white/20 border border-white/20 text-xs font-black text-white transition-colors"
              >
                ← Voltar ao Quadro Ativo ({metrics.activeCount})
              </button>
            </div>

            {filteredArchivedCollaborators.length === 0 ? (
              <div className="p-12 rounded-3xl bg-white dark:bg-[#111b21] border border-slate-200 dark:border-white/10 text-center space-y-2">
                <Archive size={28} className="mx-auto text-slate-400" />
                <h3 className="text-sm font-black text-slate-900 dark:text-white">
                  Nenhum ex-colaborador arquivado encontrado
                </h3>
                <p className="text-xs text-slate-500 dark:text-[#8696a0]">
                  Quando um colaborador é desligado, seu prontuário histórico passa a aparecer exclusivamente aqui.
                </p>
              </div>
            ) : (
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                {filteredArchivedCollaborators.map((collab) => {
                  const modalityLabel = collab.terminationModality
                    ? TERMINATION_MODALITY_OPTIONS.find(
                        (m) => m.value === collab.terminationModality
                      )?.label || String(collab.terminationModality)
                    : 'Desligamento / Inativação';
                  const workedSpan = computeTenureLabel(
                    collab.hireDate,
                    collab.terminationDate
                  );

                  return (
                    <div
                      key={collab.id}
                      className="p-5 rounded-3xl bg-white dark:bg-[#111b21] border border-rose-500/25 shadow-sm flex flex-col justify-between gap-4"
                    >
                      <div className="space-y-3">
                        <div className="flex items-start justify-between gap-3">
                          <div className="flex items-center gap-3 min-w-0">
                            <div className="w-11 h-11 rounded-2xl bg-rose-500/10 border border-rose-500/30 flex items-center justify-center text-sm font-black text-rose-700 dark:text-rose-300 shrink-0">
                              {getInitials(collab.name)}
                            </div>
                            <div className="min-w-0">
                              <h3 className="text-sm font-black text-slate-900 dark:text-white truncate">
                                {collab.name}
                              </h3>
                              <p className="text-[11px] text-slate-500 dark:text-[#8696a0]">
                                Último cargo: <strong>{collab.cargoName || 'Não vinculado'}</strong>
                                {collab.sectorName ? ` • ${collab.sectorName}` : ''}
                              </p>
                            </div>
                          </div>

                          <div className="flex flex-col items-end gap-1 shrink-0">
                            <span className="px-2.5 py-0.5 rounded-full bg-rose-500/15 text-rose-700 dark:text-rose-300 border border-rose-500/30 text-[10px] font-black">
                              Desligado
                            </span>
                            <span
                              className={`text-[10px] font-bold ${
                                collab.rehireEligible
                                  ? 'text-emerald-600 dark:text-emerald-400'
                                  : 'text-rose-500'
                              }`}
                            >
                              {collab.rehireEligible
                                ? 'Elegível p/ readmissão'
                                : 'Não elegível p/ readmissão'}
                            </span>
                          </div>
                        </div>

                        <div className="p-3.5 rounded-2xl bg-slate-50 dark:bg-[#182229] border border-slate-200/80 dark:border-white/10 space-y-2 text-xs">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-1.5 font-bold text-slate-800 dark:text-slate-200">
                              <span>
                                Admissão:{' '}
                                {collab.hireDate ? formatIsoDateBR(collab.hireDate) : '—'}
                              </span>
                              <ArrowRight size={12} className="text-slate-400" />
                              <span className="text-rose-600 dark:text-rose-400">
                                Desligamento:{' '}
                                {collab.terminationDate
                                  ? formatIsoDateBR(collab.terminationDate)
                                  : collab.archivedAt
                                    ? formatIsoDateBR(collab.archivedAt)
                                    : 'Arquivado'}
                              </span>
                              {workedSpan && (
                                <span className="text-[11px] text-slate-500">
                                  ({workedSpan})
                                </span>
                              )}
                            </div>

                            {collab.baseSalary && collab.baseSalary > 0 && (
                              <span className="text-[11px] font-black text-slate-600 dark:text-slate-300">
                                Último salário: {formatCurrencyBRL(collab.baseSalary)}
                              </span>
                            )}
                          </div>

                          <div className="text-[11px] text-slate-700 dark:text-slate-300">
                            <strong>Modalidade:</strong> {modalityLabel}
                            {collab.terminationReason
                              ? ` — Motivo: ${collab.terminationReason}`
                              : ''}
                          </div>

                          {collab.terminationNotes && (
                            <div className="text-[11px] text-slate-500 dark:text-[#8696a0]">
                              <strong>Notas:</strong> {collab.terminationNotes}
                            </div>
                          )}

                          <div className="text-[10.5px] text-slate-400 pt-1 border-t border-slate-200/60 dark:border-white/5 flex flex-wrap items-center justify-between gap-2">
                            <span>
                              Registrado por:{' '}
                              <strong className="text-slate-600 dark:text-slate-300">
                                {collab.terminatedByName || 'Histórico Anterior'}
                              </strong>
                            </span>
                            {collab.archivedAt && (
                              <span>Arquivado em {formatDateTimeShortBR(collab.archivedAt)}</span>
                            )}
                          </div>
                        </div>
                      </div>

                      <div className="pt-2 border-t border-slate-100 dark:border-white/5 flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() =>
                            setDossierModalTarget({
                              profileId: collab.id,
                              name: collab.name
                            })
                          }
                          className="flex-1 min-w-[155px] px-3 py-2 rounded-xl bg-indigo-600/10 hover:bg-indigo-600/20 border border-indigo-500/30 text-indigo-700 dark:text-indigo-300 text-xs font-black flex items-center justify-center gap-1.5"
                        >
                          <FolderOpen size={13} />
                          📂 Ver Dossiê & Histórico
                        </button>

                        <button
                          type="button"
                          onClick={() => openReactivationModal(collab)}
                          className="px-3 py-2 rounded-xl bg-teal-500/15 hover:bg-teal-500/25 border border-teal-500/35 text-teal-700 dark:text-teal-300 text-xs font-black flex items-center gap-1.5"
                        >
                          <RotateCcw size={13} />
                          🔄 Reativar / Readmitir
                        </button>

                        <button
                          type="button"
                          onClick={() => openEditCollaboratorModal(collab, 'personal')}
                          className="px-2.5 py-2 rounded-xl border border-slate-200 dark:border-white/10 hover:border-indigo-400 text-xs font-bold text-slate-600 dark:text-slate-300"
                          title="Editar dados do prontuário arquivado"
                        >
                          <Edit3 size={13} />
                        </button>

                        <button
                          type="button"
                          onClick={() => setDeleteTarget(collab)}
                          className="px-2.5 py-2 rounded-xl border border-rose-500/30 bg-rose-500/10 hover:bg-rose-500/20 text-rose-600 dark:text-rose-300 text-xs font-bold"
                          title="Excluir permanentemente (com motivo auditado)"
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        ) : filteredActiveCollaborators.length === 0 ? (
          <div className="p-12 rounded-3xl bg-white dark:bg-[#111b21] border border-slate-200 dark:border-white/10 text-center space-y-4">
            <div className="w-12 h-12 mx-auto rounded-2xl bg-indigo-500/10 text-indigo-500 flex items-center justify-center">
              <Users size={24} />
            </div>
            <div>
              <h3 className="text-sm font-black text-slate-900 dark:text-white">
                Nenhum colaborador ativo encontrado com os filtros atuais
              </h3>
              <p className="text-xs text-slate-500 dark:text-[#8696a0] mt-1">
                Limpe a busca, consulte o arquivo de desligados ({metrics.terminatedCount}) ou cadastre um novo colaborador 360º.
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-2">
              {(searchQuery ||
                onlyPendingData ||
                sectorFilter !== 'all' ||
                statusFilter !== 'active_only') && (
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
              {metrics.terminatedCount > 0 && (
                <button
                  type="button"
                  onClick={() => setShowArchiveView(true)}
                  className="px-3.5 py-2 rounded-xl border border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300 text-xs font-bold"
                >
                  🗂️ Ver Desligados ({metrics.terminatedCount})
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
          /* ================================================================
             ACTIVE 360º CARDS VIEW
             ================================================================ */
          <div className="grid grid-cols-1 md:grid-cols-2 2xl:grid-cols-3 gap-4">
            {filteredActiveCollaborators.map((collab) => {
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
                      >
                        <MessageSquare size={11} />
                        {collab.hasChatLogin
                          ? `Chat (${collab.chatRole || 'Ativo'})`
                          : 'Sem Chat'}
                      </span>

                      <button
                        type="button"
                        onClick={() =>
                          effectivePin
                            ? toggleRevealPin(collab.id)
                            : openEditCollaboratorModal(collab, 'ecosystem')
                        }
                        className={`px-2 py-1 rounded-lg border text-[10px] font-bold flex items-center gap-1 ${
                          effectivePin
                            ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/20'
                            : 'bg-slate-100 dark:bg-[#182229] border-slate-200 dark:border-white/10 text-slate-400 hover:border-emerald-400'
                        }`}
                        title="Clique para revelar/ocultar ou configurar PIN do Totem"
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
                        onClick={() => openEditCollaboratorModal(collab, 'contract')}
                        className={`px-2 py-1 rounded-lg border text-[10px] font-bold flex items-center gap-1 ${
                          collab.slotCode
                            ? 'bg-sky-500/10 border-sky-500/30 text-sky-700 dark:text-sky-300 hover:bg-sky-500/20'
                            : 'bg-amber-500/10 border-amber-500/30 text-amber-700 dark:text-amber-300 hover:bg-amber-500/20'
                        }`}
                        title="Gerenciar alocação na Escala 5x2"
                      >
                        <Building2 size={11} />
                        {collab.slotCode
                          ? `Escala #${collab.slotCode}${collab.slotStartTime ? ` (${collab.slotStartTime}–${collab.slotEndTime})` : ''}`
                          : 'Vincular Posto 5x2'}
                      </button>

                      <button
                        type="button"
                        onClick={() => openEditCollaboratorModal(collab, 'ecosystem')}
                        className="px-2 py-1 rounded-lg border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#182229] hover:border-indigo-400 text-[10px] font-bold text-slate-600 dark:text-slate-300 flex items-center gap-1"
                      >
                        <ClipboardCheck size={11} className="text-indigo-500" />
                        {collab.assignedChecklistsCount} checklist(s)
                      </button>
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

                  {/* Quick Actions Footer: Editar 360º, Férias/TRCT, Desligar, Excluir */}
                  <div className="pt-2 border-t border-slate-100 dark:border-white/5 flex flex-wrap items-center justify-between gap-1.5">
                    <button
                      type="button"
                      onClick={() => openEditCollaboratorModal(collab, 'personal')}
                      className="flex-1 min-w-[125px] px-3 py-2 rounded-xl bg-indigo-600/10 hover:bg-indigo-600/20 border border-indigo-500/30 text-indigo-700 dark:text-indigo-300 text-xs font-black flex items-center justify-center gap-1.5 transition-colors"
                    >
                      <Edit3 size={13} />
                      Editar 360º
                    </button>

                    <button
                      type="button"
                      onClick={() => navigate(`/rh/provisoes?profileId=${collab.id}`)}
                      className="px-2.5 py-2 rounded-xl border border-slate-200 dark:border-white/10 hover:border-emerald-400 text-xs font-bold text-slate-700 dark:text-slate-200 flex items-center gap-1 transition-colors"
                      title="Simular Férias, 13º ou Rescisão TRCT"
                    >
                      <Umbrella size={13} className="text-emerald-500" />
                      Férias/TRCT
                    </button>

                    <button
                      type="button"
                      onClick={() => setTerminationTarget(collab)}
                      className="px-2.5 py-2 rounded-xl border border-amber-500/30 bg-amber-500/10 hover:bg-amber-500/20 text-amber-700 dark:text-amber-300 text-xs font-bold flex items-center gap-1 transition-colors"
                      title="Desligar colaborador e arquivar no histórico"
                    >
                      <UserMinus size={13} />
                      Desligar
                    </button>

                    <button
                      type="button"
                      onClick={() => setDeleteTarget(collab)}
                      className="px-2 py-2 rounded-xl border border-rose-500/25 bg-rose-500/5 hover:bg-rose-500/15 text-rose-600 dark:text-rose-400 text-xs font-bold transition-colors"
                      title="Remover ou excluir cadastro"
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          /* ================================================================
             ACTIVE EXECUTIVE TABLE VIEW
             ================================================================ */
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
                  {filteredActiveCollaborators.map((collab) => {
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
                              Editar 360º
                            </button>
                            <button
                              type="button"
                              onClick={() => navigate(`/rh/provisoes?profileId=${collab.id}`)}
                              className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-white/10 font-bold hover:border-emerald-400"
                            >
                              Férias/TRCT
                            </button>
                            <button
                              type="button"
                              onClick={() => setTerminationTarget(collab)}
                              className="px-2.5 py-1.5 rounded-lg bg-amber-500/15 text-amber-700 dark:text-amber-300 font-bold hover:bg-amber-500/25"
                            >
                              Desligar
                            </button>
                            <button
                              type="button"
                              onClick={() => setDeleteTarget(collab)}
                              className="p-1.5 rounded-lg bg-rose-500/10 text-rose-600 dark:text-rose-400 hover:bg-rose-500/20"
                              title="Excluir cadastro"
                            >
                              <Trash2 size={13} />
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

      {/* ====================================================================
          5-TAB FICHA 360º COMPLETE EDITOR DRAWER
          ==================================================================== */}
      {drawerOpen && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-end">
          <form
            onSubmit={handleSaveCollaborator}
            className="w-full max-w-5xl h-full bg-white dark:bg-[#111b21] border-l border-slate-200 dark:border-white/10 shadow-2xl flex flex-col"
          >
            {/* Drawer Header */}
            <div className="px-6 py-4 border-b border-slate-200 dark:border-white/10 flex items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-2xl bg-gradient-to-br from-indigo-600 to-emerald-500 text-white flex items-center justify-center font-black text-sm">
                  {draft.name ? getInitials(draft.name) : <UserCheck size={18} />}
                </div>
                <div>
                  <h2 className="text-base font-black text-slate-900 dark:text-white">
                    {draft.id
                      ? `Ficha 360º • ${draft.name || 'Colaborador'}`
                      : 'Novo Colaborador 360º'}
                  </h2>
                  <p className="text-[11px] text-slate-500 dark:text-[#8696a0]">
                    Edição completa integrada com Escala 5x2, Checklists, Totem PWA e Auditoria automática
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

            {/* 5 Navigation Tabs */}
            <div className="px-4 pt-2.5 border-b border-slate-200 dark:border-white/10 bg-slate-50/70 dark:bg-[#182229]/60 flex items-center gap-1 overflow-x-auto">
              {(
                [
                  { key: 'personal', label: '1. Pessoais & Endereço', icon: Users },
                  { key: 'contract', label: '2. Contrato, Cargo & 5x2', icon: Briefcase },
                  { key: 'compensation', label: '3. Salário, Benefícios & PIX', icon: CreditCard },
                  { key: 'ecosystem', label: '4. PIN, Checklists & DP', icon: KeyRound },
                  { key: 'history', label: '5. Histórico & Auditoria', icon: History }
                ] as Array<{
                  key: CollaboratorDrawerTab;
                  label: string;
                  icon: React.ComponentType<{ size?: number }>;
                }>
              ).map((t) => {
                const Icon = t.icon;
                const isActive = drawerTab === t.key;
                return (
                  <button
                    key={t.key}
                    type="button"
                    onClick={() => setDrawerTab(t.key)}
                    className={`sm:flex-1 justify-center px-2.5 py-2 rounded-t-xl text-[11px] font-black flex items-center gap-1 border-b-2 whitespace-nowrap transition-colors ${
                      isActive
                        ? 'border-indigo-500 text-indigo-600 dark:text-indigo-300 bg-white dark:bg-[#111b21]'
                        : 'border-transparent text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
                    }`}
                  >
                    <Icon size={13} />
                    {t.label}
                  </button>
                );
              })}
            </div>

            {/* Scrollable Body */}
            <div className="flex-1 overflow-y-auto p-6 space-y-5">
              {/* TAB 1: DADOS PESSOAIS, ENDEREÇO & EMERGÊNCIA */}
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

                  {/* Endereço Residencial + ViaCEP Auto-Lookup */}
                  <div className="p-4 rounded-2xl bg-slate-50 dark:bg-[#182229]/70 border border-slate-200 dark:border-white/10 space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-black text-slate-800 dark:text-slate-200 flex items-center gap-1.5">
                        <MapPin size={14} className="text-indigo-500" />
                        Endereço Residencial (Busca automática ViaCEP)
                      </span>
                      {cepLoading && (
                        <span className="text-[11px] font-bold text-indigo-500 flex items-center gap-1">
                          <RefreshCw size={12} className="animate-spin" />
                          Consultando CEP...
                        </span>
                      )}
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-6 gap-3">
                      <div className="sm:col-span-2 flex gap-1.5">
                        <input
                          type="text"
                          value={draft.zipCode}
                          onChange={(e) =>
                            setDraft({ ...draft, zipCode: formatCepInputMask(e.target.value) })
                          }
                          onBlur={(e) => void handleLookupViaCep(e.target.value)}
                          placeholder="CEP (00000-000)"
                          className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-white/10 bg-white dark:bg-[#111b21] text-xs font-bold"
                        />
                        <button
                          type="button"
                          onClick={() => void handleLookupViaCep(draft.zipCode)}
                          disabled={cepLoading}
                          className="px-2.5 py-2 rounded-xl bg-indigo-500/15 text-indigo-600 dark:text-indigo-300 text-[11px] font-black shrink-0"
                          title="Buscar endereço pelo CEP"
                        >
                          CEP
                        </button>
                      </div>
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
                        value={draft.complement}
                        onChange={(e) => setDraft({ ...draft, complement: e.target.value })}
                        placeholder="Complemento (Apto, Bloco...)"
                        className="sm:col-span-2 px-3 py-2 rounded-xl border border-slate-200 dark:border-white/10 bg-white dark:bg-[#111b21] text-xs"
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
                        className="sm:col-span-1 px-3 py-2 rounded-xl border border-slate-200 dark:border-white/10 bg-white dark:bg-[#111b21] text-xs"
                      />
                      <input
                        type="text"
                        maxLength={2}
                        value={draft.state}
                        onChange={(e) =>
                          setDraft({ ...draft, state: e.target.value.toUpperCase() })
                        }
                        placeholder="UF"
                        className="sm:col-span-1 px-3 py-2 rounded-xl border border-slate-200 dark:border-white/10 bg-white dark:bg-[#111b21] text-xs uppercase font-bold"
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

                  <div>
                    <label className="block text-[11px] font-bold uppercase text-slate-400 mb-1">
                      Anotações Internas de RH / Prontuário
                    </label>
                    <textarea
                      rows={2}
                      value={draft.hrNotes}
                      onChange={(e) => setDraft({ ...draft, hrNotes: e.target.value })}
                      placeholder="Observações contratuais, acordos de horário, histórico de promoções..."
                      className="w-full px-3.5 py-2 rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#182229] text-xs text-slate-900 dark:text-white"
                    />
                  </div>
                </div>
              )}

              {/* TAB 2: CONTRATO, CARGO, TURNO & POSTO 5x2 */}
              {drawerTab === 'contract' && (
                <div className="space-y-5">
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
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
                        Perfil Operacional (Totem / RH)
                      </label>
                      <select
                        value={draft.role}
                        onChange={(e) => setDraft({ ...draft, role: e.target.value })}
                        className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#182229] text-xs font-bold text-slate-900 dark:text-white"
                      >
                        {OPERATIONAL_ROLE_OPTIONS.map((r) => (
                          <option key={r.value} value={r.value}>
                            {r.label}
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
                        Código CBO
                      </label>
                      <input
                        type="text"
                        value={draft.cbo}
                        onChange={(e) => setDraft({ ...draft, cbo: e.target.value })}
                        placeholder="Ex.: 5132-05"
                        className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#182229] text-xs font-bold text-slate-900 dark:text-white"
                      />
                    </div>
                  </div>

                  {/* Cargo + Inline "+ Novo Cargo Rápido" & Primary Sector */}
                  <div className="p-4 rounded-2xl bg-slate-50 dark:bg-[#182229]/70 border border-slate-200 dark:border-white/10 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-black text-slate-800 dark:text-slate-200">
                        Cargo, Setor Principal & Permissões de Unidades/Setores
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setQuickCargoSectorId(draft.sectorId || '');
                          setQuickCargoOpen((v) => !v);
                        }}
                        className="px-2.5 py-1 rounded-lg bg-indigo-500/15 hover:bg-indigo-500/25 text-indigo-700 dark:text-indigo-300 text-[11px] font-black flex items-center gap-1"
                      >
                        <Plus size={12} />
                        Novo Cargo Rápido
                      </button>
                    </div>

                    {quickCargoOpen && (
                      <div className="p-3 rounded-xl bg-indigo-500/10 border border-indigo-500/30 grid grid-cols-1 sm:grid-cols-4 gap-2.5 items-end">
                        <div>
                          <label className="block text-[10px] font-bold uppercase text-indigo-500 mb-1">
                            Nome do Novo Cargo *
                          </label>
                          <input
                            type="text"
                            value={quickCargoName}
                            onChange={(e) => setQuickCargoName(e.target.value)}
                            placeholder="Ex.: Barman Sênior"
                            className="w-full px-3 py-1.5 rounded-lg border border-indigo-500/30 bg-white dark:bg-[#111b21] text-xs font-bold"
                          />
                        </div>
                        <div>
                          <label className="block text-[10px] font-bold uppercase text-indigo-500 mb-1">
                            Setor do Cargo
                          </label>
                          <select
                            value={quickCargoSectorId}
                            onChange={(e) => setQuickCargoSectorId(e.target.value)}
                            className="w-full px-3 py-1.5 rounded-lg border border-indigo-500/30 bg-white dark:bg-[#111b21] text-xs font-bold"
                          >
                            <option value="">Setor...</option>
                            {sectors.map((s) => (
                              <option key={s.id} value={s.id}>
                                {s.name}
                              </option>
                            ))}
                          </select>
                        </div>
                        <div>
                          <label className="block text-[10px] font-bold uppercase text-indigo-500 mb-1">
                            Salário Base (R$)
                          </label>
                          <input
                            type="text"
                            value={quickCargoSalary}
                            onChange={(e) => setQuickCargoSalary(e.target.value)}
                            placeholder="Ex.: 2100,00"
                            className="w-full px-3 py-1.5 rounded-lg border border-indigo-500/30 bg-white dark:bg-[#111b21] text-xs font-bold"
                          />
                        </div>
                        <button
                          type="button"
                          disabled={creatingCargo}
                          onClick={() => void handleCreateQuickCargo()}
                          className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-black"
                        >
                          {creatingCargo ? 'Criando...' : 'Criar & Selecionar'}
                        </button>
                      </div>
                    )}

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="block text-[10px] font-bold uppercase text-slate-400 mb-1">
                          Setor Principal
                        </label>
                        <select
                          value={draft.sectorId}
                          onChange={(e) => {
                            const sid = e.target.value;
                            setDraft((prev) => ({
                              ...prev,
                              sectorId: sid,
                              sectorIds:
                                sid && !prev.sectorIds.includes(sid)
                                  ? [...prev.sectorIds, sid]
                                  : prev.sectorIds
                            }));
                          }}
                          className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-white/10 bg-white dark:bg-[#111b21] text-xs font-bold"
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
                        <label className="block text-[10px] font-bold uppercase text-slate-400 mb-1">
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
                              newSlotTitle: matchedCargo?.name || prev.newSlotTitle,
                              sectorId:
                                !prev.sectorId && matchedCargo?.sectorId
                                  ? matchedCargo.sectorId
                                  : prev.sectorId,
                              sectorIds:
                                matchedCargo?.sectorId &&
                                !prev.sectorIds.includes(matchedCargo.sectorId)
                                  ? [...prev.sectorIds, matchedCargo.sectorId]
                                  : prev.sectorIds,
                              baseSalary:
                                !prev.baseSalary && matchedCargo?.salary
                                  ? String(matchedCargo.salary)
                                  : prev.baseSalary
                            }));
                          }}
                          className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-white/10 bg-white dark:bg-[#111b21] text-xs font-bold"
                        >
                          <option value="">Selecione o Cargo...</option>
                          {cargos.map((c) => (
                            <option key={c.id} value={c.id}>
                              {c.name}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>

                    {/* Multi-sector & Multi-unit checkboxes */}
                    {sectors.length > 0 && (
                      <div className="pt-1">
                        <span className="block text-[10px] font-bold uppercase text-slate-400 mb-1.5">
                          Setores Autorizados no Totem / Checklists
                        </span>
                        <div className="flex flex-wrap gap-2">
                          {sectors.map((sec) => {
                            const checked = draft.sectorIds.includes(sec.id);
                            return (
                              <label
                                key={sec.id}
                                className={`px-2.5 py-1 rounded-lg border text-xs font-bold cursor-pointer flex items-center gap-1.5 ${
                                  checked
                                    ? 'bg-indigo-500/15 border-indigo-500/40 text-indigo-700 dark:text-indigo-300'
                                    : 'bg-white dark:bg-[#111b21] border-slate-200 dark:border-white/10 text-slate-500'
                                }`}
                              >
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  onChange={(e) => {
                                    const next = e.target.checked
                                      ? [...draft.sectorIds, sec.id]
                                      : draft.sectorIds.filter((id) => id !== sec.id);
                                    setDraft({ ...draft, sectorIds: next });
                                  }}
                                  className="rounded border-slate-300 text-indigo-600"
                                />
                                {sec.name}
                              </label>
                            );
                          })}
                        </div>
                      </div>
                    )}

                    {units.length > 1 && (
                      <div className="pt-1">
                        <span className="block text-[10px] font-bold uppercase text-slate-400 mb-1.5">
                          Unidades / Filiais Permitidas
                        </span>
                        <div className="flex flex-wrap gap-2">
                          {units.map((u) => {
                            const checked = draft.unitIds.includes(u.id);
                            return (
                              <label
                                key={u.id}
                                className={`px-2.5 py-1 rounded-lg border text-xs font-bold cursor-pointer flex items-center gap-1.5 ${
                                  checked
                                    ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-700 dark:text-emerald-300'
                                    : 'bg-white dark:bg-[#111b21] border-slate-200 dark:border-white/10 text-slate-500'
                                }`}
                              >
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  onChange={(e) => {
                                    const next = e.target.checked
                                      ? [...draft.unitIds, u.id]
                                      : draft.unitIds.filter((id) => id !== u.id);
                                    setDraft({ ...draft, unitIds: next });
                                  }}
                                  className="rounded border-slate-300 text-emerald-600"
                                />
                                {u.name}
                              </label>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Alocação na Escala 5x2 (`slotAction`) */}
                  <div className="p-4 rounded-2xl bg-sky-500/5 border border-sky-500/30 space-y-3.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <span className="text-xs font-black text-slate-900 dark:text-white flex items-center gap-1.5">
                          <Building2 size={14} className="text-sky-500" />
                          Alocação na Escala 5x2 & Horário Contratual
                        </span>
                        <p className="text-[11px] text-slate-500 dark:text-[#8696a0]">
                          {editingCollab?.slotCode
                            ? `Atualmente alocado na Vaga #${editingCollab.slotCode} (${editingCollab.slotStartTime || '11:00'} às ${editingCollab.slotEndTime || '23:00'}).`
                            : 'Colaborador ainda não vinculado a um posto da matriz de Escala 5x2.'}
                        </p>
                      </div>
                    </div>

                    <div className="flex flex-wrap gap-2">
                      {(
                        [
                          {
                            mode: 'keep',
                            label: editingCollab?.slotCode
                              ? `Manter Posto #${editingCollab.slotCode}`
                              : 'Manter sem vínculo novo'
                          },
                          {
                            mode: 'link_slot',
                            label: `Vincular Vaga Aberta (${openVacancySlots.length})`
                          },
                          { mode: 'create_slot', label: '+ Criar Novo Posto 5x2' },
                          ...(editingCollab?.workforceSlotId
                            ? [{ mode: 'release_slot' as const, label: 'Liberar Posto Atual' }]
                            : [])
                        ] as Array<{ mode: SlotAllocationMode; label: string }>
                      ).map((opt) => (
                        <button
                          key={opt.mode}
                          type="button"
                          onClick={() => setDraft({ ...draft, slotMode: opt.mode })}
                          className={`px-3 py-1.5 rounded-xl border text-xs font-black transition-colors ${
                            draft.slotMode === opt.mode
                              ? 'bg-sky-600 text-white border-sky-500'
                              : 'bg-white dark:bg-[#111b21] border-slate-200 dark:border-white/10 text-slate-600 dark:text-slate-300'
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>

                    {draft.slotMode === 'link_slot' && (
                      <div>
                        <label className="block text-[10px] font-bold uppercase text-slate-400 mb-1">
                          Selecione a Vaga Aberta na Escala 5x2 *
                        </label>
                        <select
                          value={draft.targetSlotId}
                          onChange={(e) => {
                            const sid = e.target.value;
                            const foundSlot = workforceSlots.find((s) => s.id === sid);
                            setDraft((prev) => ({
                              ...prev,
                              targetSlotId: sid,
                              slotStartTime: foundSlot?.contractualStartTime || prev.slotStartTime,
                              slotEndTime: foundSlot?.contractualEndTime || prev.slotEndTime,
                              slotBreakMinutes: foundSlot
                                ? String(foundSlot.breakMinutes)
                                : prev.slotBreakMinutes,
                              slotScaleRegime: foundSlot?.scaleRegime || prev.slotScaleRegime,
                              cargoId: prev.cargoId || foundSlot?.cargoId || '',
                              sectorId: prev.sectorId || foundSlot?.sectorId || ''
                            }));
                          }}
                          className="w-full px-3 py-2 rounded-xl border border-sky-500/40 bg-white dark:bg-[#111b21] text-xs font-bold"
                        >
                          <option value="">Escolha uma vaga disponível...</option>
                          {openVacancySlots.map((slot) => (
                            <option key={slot.id} value={slot.id}>
                              #{slot.slotCode || '—'} — {slot.roleTitle} (
                              {slot.sectorName || 'Geral'} • {slot.contractualStartTime}–
                              {slot.contractualEndTime} •{' '}
                              {slot.status === 'open_vacancy' ? 'VAGA ABERTA' : 'Posto Atual'})
                            </option>
                          ))}
                        </select>
                      </div>
                    )}

                    {draft.slotMode === 'create_slot' && (
                      <div>
                        <label className="block text-[10px] font-bold uppercase text-slate-400 mb-1">
                          Título da Nova Posição na Escala 5x2
                        </label>
                        <input
                          type="text"
                          value={draft.newSlotTitle}
                          onChange={(e) => setDraft({ ...draft, newSlotTitle: e.target.value })}
                          placeholder="Ex.: Garçom Salão Noturno"
                          className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-white/10 bg-white dark:bg-[#111b21] text-xs font-bold"
                        />
                      </div>
                    )}

                    {draft.slotMode !== 'release_slot' && (
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                        <div>
                          <label className="block text-[10px] font-bold uppercase text-slate-400 mb-1">
                            Entrada Contratual
                          </label>
                          <input
                            type="time"
                            value={draft.slotStartTime}
                            onChange={(e) =>
                              setDraft({ ...draft, slotStartTime: e.target.value })
                            }
                            className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-white/10 bg-white dark:bg-[#111b21] text-xs font-bold"
                          />
                        </div>
                        <div>
                          <label className="block text-[10px] font-bold uppercase text-slate-400 mb-1">
                            Saída Contratual
                          </label>
                          <input
                            type="time"
                            value={draft.slotEndTime}
                            onChange={(e) => setDraft({ ...draft, slotEndTime: e.target.value })}
                            className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-white/10 bg-white dark:bg-[#111b21] text-xs font-bold"
                          />
                        </div>
                        <div>
                          <label className="block text-[10px] font-bold uppercase text-slate-400 mb-1">
                            Intervalo (min)
                          </label>
                          <input
                            type="number"
                            min={0}
                            max={240}
                            value={draft.slotBreakMinutes}
                            onChange={(e) =>
                              setDraft({ ...draft, slotBreakMinutes: e.target.value })
                            }
                            className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-white/10 bg-white dark:bg-[#111b21] text-xs font-bold"
                          />
                        </div>
                        <div>
                          <label className="block text-[10px] font-bold uppercase text-slate-400 mb-1">
                            Regime de Escala
                          </label>
                          <select
                            value={draft.slotScaleRegime}
                            onChange={(e) =>
                              setDraft({
                                ...draft,
                                slotScaleRegime: e.target.value as HrScaleRegime
                              })
                            }
                            className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-white/10 bg-white dark:bg-[#111b21] text-xs font-bold"
                          >
                            {SCALE_REGIME_OPTIONS.map((sr) => (
                              <option key={sr.value} value={sr.value}>
                                {sr.label}
                              </option>
                            ))}
                          </select>
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* TAB 3: SALÁRIO, BENEFÍCIOS & BANCO/PIX */}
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
                        onChange={(e) =>
                          setDraft({ ...draft, dependentsCount: e.target.value })
                        }
                        className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#182229] text-xs font-bold"
                      />
                      <span className="text-[10px] text-slate-400">
                        Dedução legal de R$ 189,59 por dependente no IRRF 2026.
                      </span>
                    </div>
                  </div>

                  {/* Benefícios */}
                  <div className="p-4 rounded-2xl bg-slate-50 dark:bg-[#182229]/70 border border-slate-200 dark:border-white/10 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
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

                  {/* PIX & Dados Bancários Completos */}
                  <div className="p-4 rounded-2xl bg-slate-50 dark:bg-[#182229]/70 border border-slate-200 dark:border-white/10 space-y-3">
                    <span className="text-xs font-black text-slate-800 dark:text-slate-200">
                      Dados Bancários Completos & Chave PIX para Pagamento de Folha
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

                    <div className="grid grid-cols-2 sm:grid-cols-6 gap-3">
                      <input
                        type="text"
                        value={draft.bankCode}
                        onChange={(e) => setDraft({ ...draft, bankCode: e.target.value })}
                        placeholder="Cód. (341)"
                        className="px-3 py-2 rounded-xl border border-slate-200 dark:border-white/10 bg-white dark:bg-[#111b21] text-xs"
                      />
                      <input
                        type="text"
                        value={draft.bankName}
                        onChange={(e) => setDraft({ ...draft, bankName: e.target.value })}
                        placeholder="Banco (Itaú...)"
                        className="sm:col-span-2 px-3 py-2 rounded-xl border border-slate-200 dark:border-white/10 bg-white dark:bg-[#111b21] text-xs"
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
                        placeholder="Conta"
                        className="px-3 py-2 rounded-xl border border-slate-200 dark:border-white/10 bg-white dark:bg-[#111b21] text-xs"
                      />
                      <input
                        type="text"
                        maxLength={3}
                        value={draft.bankAccountDigit}
                        onChange={(e) =>
                          setDraft({ ...draft, bankAccountDigit: e.target.value })
                        }
                        placeholder="Dígito"
                        className="px-3 py-2 rounded-xl border border-slate-200 dark:border-white/10 bg-white dark:bg-[#111b21] text-xs"
                      />
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <select
                        value={draft.bankAccountType}
                        onChange={(e) =>
                          setDraft({ ...draft, bankAccountType: e.target.value })
                        }
                        className="px-3 py-2 rounded-xl border border-slate-200 dark:border-white/10 bg-white dark:bg-[#111b21] text-xs font-bold"
                      >
                        <option value="corrente">Conta Corrente</option>
                        <option value="salario">Conta Salário</option>
                        <option value="poupanca">Conta Poupança</option>
                      </select>
                      <input
                        type="text"
                        value={draft.bankHolderName}
                        onChange={(e) => setDraft({ ...draft, bankHolderName: e.target.value })}
                        placeholder="Nome do Titular da Conta"
                        className="px-3 py-2 rounded-xl border border-slate-200 dark:border-white/10 bg-white dark:bg-[#111b21] text-xs"
                      />
                      <input
                        type="text"
                        value={draft.bankHolderDocument}
                        onChange={(e) =>
                          setDraft({ ...draft, bankHolderDocument: e.target.value })
                        }
                        placeholder="CPF/CNPJ do Titular"
                        className="px-3 py-2 rounded-xl border border-slate-200 dark:border-white/10 bg-white dark:bg-[#111b21] text-xs"
                      />
                    </div>
                  </div>
                </div>
              )}

              {/* TAB 4: ECOSSISTEMA, PIN, CHECKLISTS & DP/PONTO */}
              {drawerTab === 'ecosystem' && (
                <div className="space-y-5">
                  {/* Read-only Chat / RBAC safety card */}
                  <div className="p-4 rounded-2xl bg-indigo-500/10 border border-indigo-500/30 flex items-start gap-3">
                    <BadgeCheck size={18} className="text-indigo-500 shrink-0 mt-0.5" />
                    <div className="text-xs space-y-1">
                      <div className="font-black text-slate-900 dark:text-white">
                        Status de Login Chat / CRM (Protegido)
                      </div>
                      <p className="text-slate-600 dark:text-slate-300 leading-relaxed">
                        {editingCollab?.hasChatLogin
                          ? `Login ativo no Chat/CRM (${editingCollab.chatRole || 'agent'} • ${editingCollab.allowedInstancesCount} caixa(s) permitida(s)). Nenhuma edição de RH altera senhas ou permissões do Chat.`
                          : 'Colaborador exclusivo de operação física (RH / Totem / Escala 5x2 — sem login de atendimento no painel Chat/CRM).'}
                      </p>
                    </div>
                  </div>

                  {/* Totem 5-Digit PIN Manager */}
                  <div className="p-4 rounded-2xl bg-emerald-500/5 border border-emerald-500/30 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <span className="text-xs font-black text-slate-900 dark:text-white flex items-center gap-1.5">
                          <KeyRound size={14} className="text-emerald-500" />
                          PIN Individual de 5 Dígitos (Totem Cozinha & Ponto PWA)
                        </span>
                        <p className="text-[11px] text-slate-500 dark:text-[#8696a0]">
                          Usado pelo colaborador para assinar checklists e registrar ponto no Totem.
                        </p>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() =>
                            setDraft({
                              ...draft,
                              pinMode: 'generate_new'
                            })
                          }
                          className={`px-3 py-1.5 rounded-xl text-[11px] font-black flex items-center gap-1 border transition-colors ${
                            draft.pinMode === 'generate_new'
                              ? 'bg-emerald-600 text-white border-emerald-500'
                              : 'bg-white dark:bg-[#111b21] text-emerald-700 dark:text-emerald-300 border-emerald-500/40'
                          }`}
                        >
                          <Dices size={13} />
                          🎲 Gerar Novo PIN
                        </button>

                        <button
                          type="button"
                          onClick={() =>
                            setDraft({
                              ...draft,
                              pinMode: draft.pinMode === 'clear' ? 'preserve_or_custom' : 'clear',
                              pin: draft.pinMode === 'clear' ? editingCollab?.pin || '' : ''
                            })
                          }
                          className={`px-3 py-1.5 rounded-xl text-[11px] font-black flex items-center gap-1 border transition-colors ${
                            draft.pinMode === 'clear'
                              ? 'bg-rose-600 text-white border-rose-500'
                              : 'bg-white dark:bg-[#111b21] text-rose-600 dark:text-rose-300 border-rose-500/30'
                          }`}
                        >
                          <Eraser size={13} />
                          {draft.pinMode === 'clear' ? 'PIN será removido (Desfazer)' : 'Limpar PIN'}
                        </button>
                      </div>
                    </div>

                    {draft.pinMode === 'generate_new' ? (
                      <div className="p-3 rounded-xl bg-emerald-500/15 border border-emerald-500/30 text-xs font-bold text-emerald-800 dark:text-emerald-200 flex items-center justify-between">
                        <span>
                          Um novo PIN exclusivo de 5 dígitos será sorteado automaticamente ao salvar!
                        </span>
                        <button
                          type="button"
                          onClick={() => setDraft({ ...draft, pinMode: 'preserve_or_custom' })}
                          className="underline text-[11px]"
                        >
                          Digitar manualmente
                        </button>
                      </div>
                    ) : draft.pinMode === 'clear' ? (
                      <div className="p-3 rounded-xl bg-rose-500/15 border border-rose-500/30 text-xs font-bold text-rose-800 dark:text-rose-200">
                        O PIN deste colaborador será revogado/removido ao salvar a ficha.
                      </div>
                    ) : (
                      <div className="relative max-w-xs">
                        <input
                          type={drawerPinRevealed ? 'text' : 'password'}
                          maxLength={5}
                          value={draft.pin}
                          onChange={(e) =>
                            setDraft({
                              ...draft,
                              pinMode: 'preserve_or_custom',
                              pin: e.target.value.replace(/\D/g, '').slice(0, 5)
                            })
                          }
                          placeholder={
                            draft.id
                              ? 'Mantém PIN atual se vazio'
                              : 'Gerado automaticamente se vazio'
                          }
                          className="w-full pl-3.5 pr-10 py-2.5 rounded-xl border border-emerald-500/40 bg-white dark:bg-[#111b21] text-xs font-black tracking-widest"
                        />
                        <button
                          type="button"
                          onClick={() => setDrawerPinRevealed((v) => !v)}
                          className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 dark:hover:text-white"
                          title="Revelar / ocultar PIN"
                        >
                          {drawerPinRevealed ? <EyeOff size={14} /> : <Eye size={14} />}
                        </button>
                      </div>
                    )}
                  </div>

                  {/* Interactive Operational Checklists Assignment */}
                  <div className="p-4 rounded-2xl bg-slate-50 dark:bg-[#182229]/70 border border-slate-200 dark:border-white/10 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <span className="text-xs font-black text-slate-800 dark:text-slate-200 flex items-center gap-1.5">
                          <ClipboardCheck size={14} className="text-indigo-500" />
                          Checklists Operacionais Vinculados ({draft.assignedChecklistIds.length})
                        </span>
                        <p className="text-[11px] text-slate-500">
                          Marque as rotinas pelas quais este colaborador é nominalmente responsável.
                        </p>
                      </div>
                      {draft.sectorId && checklists.some((c) => c.sectorId === draft.sectorId) && (
                        <button
                          type="button"
                          onClick={() => {
                            const sectorChecklistIds = checklists
                              .filter((c) => c.isActive && c.sectorId === draft.sectorId)
                              .map((c) => c.id);
                            setDraft((prev) => ({
                              ...prev,
                              assignedChecklistIds: Array.from(
                                new Set([...prev.assignedChecklistIds, ...sectorChecklistIds])
                              )
                            }));
                          }}
                          className="text-[11px] font-black text-indigo-600 dark:text-indigo-300 hover:underline"
                        >
                          + Marcar todos do setor selecionado
                        </button>
                      )}
                    </div>

                    {checklists.length === 0 ? (
                      <p className="text-xs text-slate-500">
                        Nenhum checklist operacional cadastrado nesta empresa ainda.
                      </p>
                    ) : (
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-56 overflow-y-auto pr-1">
                        {checklists.map((chk) => {
                          const checked = draft.assignedChecklistIds.includes(chk.id);
                          return (
                            <label
                              key={chk.id}
                              className={`p-2.5 rounded-xl border text-xs cursor-pointer flex items-start gap-2.5 transition-colors ${
                                checked
                                  ? 'bg-indigo-500/15 border-indigo-500/40 text-slate-900 dark:text-white'
                                  : 'bg-white dark:bg-[#111b21] border-slate-200 dark:border-white/10 text-slate-600 dark:text-slate-300'
                              }`}
                            >
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={(e) => {
                                  const next = e.target.checked
                                    ? [...draft.assignedChecklistIds, chk.id]
                                    : draft.assignedChecklistIds.filter((id) => id !== chk.id);
                                  setDraft({ ...draft, assignedChecklistIds: next });
                                }}
                                className="mt-0.5 rounded border-slate-300 text-indigo-600"
                              />
                              <div className="min-w-0">
                                <div className="font-bold truncate">{chk.title}</div>
                                <div className="text-[10px] text-slate-500">
                                  {chk.sectorName || 'Geral'}
                                  {!chk.isActive ? ' • Inativo' : ''}
                                </div>
                              </div>
                            </label>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  {/* External DP / eSocial / REP-P Codes */}
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                    <div>
                      <label className="block text-[11px] font-bold uppercase text-slate-400 mb-1">
                        Código na Contabilidade / Folha DP
                      </label>
                      <input
                        type="text"
                        value={draft.accountingCode}
                        onChange={(e) =>
                          setDraft({ ...draft, accountingCode: e.target.value })
                        }
                        placeholder="Ex.: 005"
                        className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#182229] text-xs font-bold"
                      />
                    </div>

                    <div>
                      <label className="block text-[11px] font-bold uppercase text-slate-400 mb-1">
                        Matrícula eSocial
                      </label>
                      <input
                        type="text"
                        value={draft.esocialMatricula}
                        onChange={(e) =>
                          setDraft({ ...draft, esocialMatricula: e.target.value })
                        }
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
                        placeholder="Identificador REP-P"
                        className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#182229] text-xs font-bold"
                      />
                    </div>
                  </div>
                </div>
              )}

              {/* TAB 5: 📜 HISTÓRICO & AUDITORIA */}
              {drawerTab === 'history' && (
                <div className="space-y-4">
                  {!draft.id ? (
                    <div className="p-8 rounded-2xl bg-slate-50 dark:bg-[#182229] border border-slate-200 dark:border-white/10 text-center space-y-2">
                      <History size={26} className="mx-auto text-indigo-500" />
                      <div className="text-xs font-black text-slate-900 dark:text-white">
                        Novo Cadastro em Preenchimento
                      </div>
                      <p className="text-xs text-slate-500">
                        Assim que você clicar em &ldquo;Cadastrar Colaborador 360º&rdquo;, o registro inicial será gravado automaticamente na trilha de auditoria com seu nome, e-mail e data/hora.
                      </p>
                    </div>
                  ) : drawerDossierLoading ? (
                    <div className="py-12 text-center space-y-2">
                      <RefreshCw size={22} className="mx-auto animate-spin text-indigo-500" />
                      <p className="text-xs font-bold text-slate-500">
                        Carregando linha do tempo de auditoria deste colaborador...
                      </p>
                    </div>
                  ) : (
                    <>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-xs font-black text-slate-800 dark:text-slate-200">
                          Linha do Tempo de Alterações ({drawerDossier?.auditLogs.length || 0})
                        </span>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() =>
                              setDossierModalTarget({
                                profileId: draft.id!,
                                name: draft.name
                              })
                            }
                            className="px-3 py-1.5 rounded-xl bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 text-[11px] font-black flex items-center gap-1"
                          >
                            <FolderOpen size={12} />
                            Abrir Dossiê Completo (Holerites / Férias / Ponto)
                          </button>
                          <button
                            type="button"
                            onClick={() => void loadDrawerHistory(draft.id!)}
                            className="p-1.5 rounded-lg border border-slate-200 dark:border-white/10 text-slate-500"
                          >
                            <RefreshCw size={13} />
                          </button>
                        </div>
                      </div>

                      {!drawerDossier || drawerDossier.auditLogs.length === 0 ? (
                        <div className="p-8 rounded-2xl bg-slate-50 dark:bg-[#182229] border border-slate-200 dark:border-white/10 text-center text-xs text-slate-500">
                          Nenhuma alteração auditada registrada ainda para este colaborador. Qualquer edição salva a partir de agora aparecerá detalhada aqui com Antes ➔ Depois.
                        </div>
                      ) : (
                        <div className="space-y-3">
                          {drawerDossier.auditLogs.map((log) => (
                            <div
                              key={log.id}
                              className="p-3.5 rounded-2xl bg-slate-50 dark:bg-[#182229] border border-slate-200 dark:border-white/10 space-y-2 text-xs"
                            >
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <span className="font-black text-slate-900 dark:text-white">
                                  {log.summary}
                                </span>
                                <span className="text-[11px] font-mono text-slate-500">
                                  {formatDateTimeShortBR(log.createdAt)}
                                </span>
                              </div>
                              <div className="text-[11px] text-slate-500">
                                Responsável:{' '}
                                <strong className="text-slate-700 dark:text-slate-200">
                                  {log.actorName}
                                </strong>
                                {log.actorEmail ? ` (${log.actorEmail})` : ''}
                              </div>
                              {log.reason && (
                                <div className="text-[11px] text-amber-700 dark:text-amber-300">
                                  <strong>Motivo:</strong> {log.reason}
                                </div>
                              )}
                              {log.changedFields.length > 0 && (
                                <div className="pt-1 space-y-1">
                                  {log.changedFields.map((diff, idx) => (
                                    <div
                                      key={`${log.id}-${diff.field}-${idx}`}
                                      className="flex flex-wrap items-center gap-1.5 text-[11px]"
                                    >
                                      <span className="font-bold text-slate-700 dark:text-slate-300">
                                        {diff.label}:
                                      </span>
                                      {log.action !== 'create' && (
                                        <>
                                          <span className="px-1.5 py-0.5 rounded bg-rose-500/10 text-rose-700 dark:text-rose-300 line-through">
                                            {formatDiffValuePT(diff.before)}
                                          </span>
                                          <ArrowRight size={10} className="text-slate-400" />
                                        </>
                                      )}
                                      <span className="px-1.5 py-0.5 rounded bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 font-semibold">
                                        {formatDiffValuePT(diff.after)}
                                      </span>
                                    </div>
                                  ))}
                                </div>
                              )}
                            </div>
                          ))}
                        </div>
                      )}
                    </>
                  )}
                </div>
              )}
            </div>

            {/* Drawer Footer */}
            <div className="px-6 py-4 border-t border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#182229] flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => setDrawerOpen(false)}
                  className="px-4 py-2.5 rounded-xl border border-slate-200 dark:border-white/10 text-xs font-bold text-slate-600 dark:text-slate-300"
                >
                  Cancelar
                </button>

                {editingCollab && !isTerminatedCollaborator(editingCollab) && (
                  <button
                    type="button"
                    onClick={() => setTerminationTarget(editingCollab)}
                    className="px-3.5 py-2.5 rounded-xl border border-amber-500/35 bg-amber-500/10 hover:bg-amber-500/20 text-amber-700 dark:text-amber-300 text-xs font-black flex items-center gap-1.5"
                  >
                    <UserMinus size={14} />
                    Desligar
                  </button>
                )}

                {editingCollab && isTerminatedCollaborator(editingCollab) && (
                  <button
                    type="button"
                    onClick={() => {
                      setDrawerOpen(false);
                      openReactivationModal(editingCollab);
                    }}
                    className="px-3.5 py-2.5 rounded-xl border border-teal-500/35 bg-teal-500/10 hover:bg-teal-500/20 text-teal-700 dark:text-teal-300 text-xs font-black flex items-center gap-1.5"
                  >
                    <RotateCcw size={14} />
                    Reativar
                  </button>
                )}

                {editingCollab && (
                  <button
                    type="button"
                    onClick={() => setDeleteTarget(editingCollab)}
                    className="px-3 py-2.5 rounded-xl border border-rose-500/30 bg-rose-500/10 hover:bg-rose-500/20 text-rose-600 dark:text-rose-300 text-xs font-bold flex items-center gap-1.5"
                  >
                    <Trash2 size={13} />
                    Excluir
                  </button>
                )}
              </div>

              <button
                type="submit"
                disabled={saving}
                className="px-5 py-2.5 rounded-xl bg-gradient-to-r from-indigo-600 to-emerald-600 hover:from-indigo-500 hover:to-emerald-500 disabled:opacity-50 text-white text-xs font-black shadow-lg shadow-indigo-600/25 flex items-center gap-2"
              >
                {saving ? (
                  <RefreshCw size={14} className="animate-spin" />
                ) : (
                  <CheckCircle2 size={15} />
                )}
                {saving
                  ? 'Salvando & Auditando...'
                  : draft.id
                    ? 'Salvar Alterações 360º'
                    : 'Cadastrar Colaborador 360º'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* ====================================================================
          GUIDED REACTIVATION / READMISSION MODAL
          ==================================================================== */}
      {reactivationDraft && (
        <div className="fixed inset-0 z-[65] bg-black/65 backdrop-blur-sm flex items-center justify-center p-4">
          <form
            onSubmit={handleConfirmReactivation}
            className="w-full max-w-lg bg-white dark:bg-[#111b21] border border-slate-200 dark:border-white/10 rounded-3xl shadow-2xl overflow-hidden"
          >
            <div className="px-6 py-4 border-b border-slate-200 dark:border-white/10 bg-teal-500/10 flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <RotateCcw size={18} className="text-teal-600 dark:text-teal-300" />
                <div>
                  <h3 className="text-sm font-black text-slate-900 dark:text-white">
                    Reativar / Readmitir {reactivationDraft.collaborator.name}
                  </h3>
                  <p className="text-[11px] text-slate-500">
                    Restaura o colaborador ao quadro operacional ativo e registra na auditoria
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setReactivationDraft(null)}
                className="p-1.5 rounded-xl border border-slate-200 dark:border-white/10 text-slate-400"
              >
                <X size={15} />
              </button>
            </div>

            <div className="p-6 space-y-4 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[10px] font-bold uppercase text-slate-400 mb-1">
                    Novo Status Operacional
                  </label>
                  <select
                    value={reactivationDraft.lifecycleStatus}
                    onChange={(e) =>
                      setReactivationDraft({
                        ...reactivationDraft,
                        lifecycleStatus: e.target.value as HrLifecycleStatus
                      })
                    }
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#182229] font-bold"
                  >
                    <option value="active">Ativo</option>
                    <option value="experiencia">Em Experiência</option>
                    <option value="onboarding">Em Admissão</option>
                  </select>
                </div>

                <div>
                  <label className="block text-[10px] font-bold uppercase text-slate-400 mb-1">
                    Data de Readmissão / Retorno
                  </label>
                  <input
                    type="date"
                    value={reactivationDraft.hireDate}
                    onChange={(e) =>
                      setReactivationDraft({
                        ...reactivationDraft,
                        hireDate: e.target.value
                      })
                    }
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#182229] font-bold"
                  />
                </div>

                <div>
                  <label className="block text-[10px] font-bold uppercase text-slate-400 mb-1">
                    Setor
                  </label>
                  <select
                    value={reactivationDraft.sectorId}
                    onChange={(e) =>
                      setReactivationDraft({
                        ...reactivationDraft,
                        sectorId: e.target.value
                      })
                    }
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#182229] font-bold"
                  >
                    <option value="">Manter setor anterior</option>
                    {sectors.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-[10px] font-bold uppercase text-slate-400 mb-1">
                    Cargo
                  </label>
                  <select
                    value={reactivationDraft.cargoId}
                    onChange={(e) =>
                      setReactivationDraft({
                        ...reactivationDraft,
                        cargoId: e.target.value
                      })
                    }
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#182229] font-bold"
                  >
                    <option value="">Manter cargo anterior</option>
                    {cargos.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-[10px] font-bold uppercase text-slate-400 mb-1">
                  Alocar em Vaga Aberta da Escala 5x2 (Opcional)
                </label>
                <select
                  value={reactivationDraft.targetSlotId}
                  onChange={(e) =>
                    setReactivationDraft({
                      ...reactivationDraft,
                      targetSlotId: e.target.value
                    })
                  }
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#182229] font-bold"
                >
                  <option value="">Não vincular vaga agora</option>
                  {workforceSlots
                    .filter((s) => s.status === 'open_vacancy' || !s.profileId)
                    .map((slot) => (
                      <option key={slot.id} value={slot.id}>
                        #{slot.slotCode || '—'} — {slot.roleTitle} ({slot.sectorName || 'Geral'} •{' '}
                        {slot.contractualStartTime}–{slot.contractualEndTime})
                      </option>
                    ))}
                </select>
              </div>

              <div>
                <label className="block text-[10px] font-bold uppercase text-slate-400 mb-1">
                  Motivo / Observação de Auditoria
                </label>
                <input
                  type="text"
                  value={reactivationDraft.reason}
                  onChange={(e) =>
                    setReactivationDraft({
                      ...reactivationDraft,
                      reason: e.target.value
                    })
                  }
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#182229]"
                />
              </div>
            </div>

            <div className="px-6 py-4 border-t border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#182229] flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setReactivationDraft(null)}
                disabled={lifecycleSubmitting}
                className="px-4 py-2 rounded-xl border border-slate-200 dark:border-white/10 text-xs font-bold"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={lifecycleSubmitting}
                className="px-5 py-2 rounded-xl bg-teal-600 hover:bg-teal-500 text-white text-xs font-black flex items-center gap-1.5"
              >
                {lifecycleSubmitting ? (
                  <RefreshCw size={13} className="animate-spin" />
                ) : (
                  <RotateCcw size={13} />
                )}
                Confirmar Reativação
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Guided Termination Modal */}
      <CollaboratorTerminationModal
        open={Boolean(terminationTarget)}
        collaborator={terminationTarget}
        submitting={lifecycleSubmitting}
        onClose={() => setTerminationTarget(null)}
        onSimulateTrct={(profileId) => {
          setTerminationTarget(null);
          setDrawerOpen(false);
          navigate(`/rh/provisoes?profileId=${profileId}`);
        }}
        onConfirmTerminate={handleConfirmTermination}
      />

      {/* 2-Choice Safe Delete / Archive Modal */}
      <CollaboratorDeleteModal
        open={Boolean(deleteTarget)}
        collaborator={deleteTarget}
        submitting={lifecycleSubmitting}
        onClose={() => setDeleteTarget(null)}
        onSwitchToTermination={(collab) => {
          setDeleteTarget(null);
          setTerminationTarget(collab);
        }}
        onConfirmPermanentDelete={handleConfirmPermanentDelete}
      />

      {/* Historical Dossier Modal (Active, Terminated & Deleted Snapshots) */}
      <CollaboratorHistoricalDossierModal
        open={Boolean(dossierModalTarget)}
        tenantId={activeTenantId}
        profileId={dossierModalTarget?.profileId || null}
        fallbackName={dossierModalTarget?.name || null}
        onClose={() => setDossierModalTarget(null)}
        onNavigateRoute={(route) => navigate(route)}
        onReactivate={(collab) => openReactivationModal(collab)}
      />

      {/* Global Searchable Audit Logs Drawer */}
      <CollaboratorAuditLogsDrawer
        open={auditDrawerOpen}
        tenantId={activeTenantId}
        onClose={() => setAuditDrawerOpen(false)}
        onOpenDossier={(profileId, collaboratorName) => {
          setDossierModalTarget({ profileId, name: collaboratorName });
        }}
      />
    </div>
  );
}
