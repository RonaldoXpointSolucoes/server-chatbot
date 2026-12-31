import React, { useState, useRef, useCallback, useEffect, useMemo } from 'react';
import {
  Monitor,
  X,
  RefreshCw,
  Maximize2,
  Minimize2,
  CheckCircle2,
  AlertTriangle,
  Info,
  GripVertical,
  Columns2,
  ArrowLeft,
  Shield,
  Plus,
  Trash2,
  Search,
  Star,
  Copy,
  Check,
  KeyRound,
  Server,
  Laptop,
  Store,
  FolderUp,
  Zap,
  Upload,
  Download,
  Pencil,
  SlidersHorizontal,
  Eye,
  EyeOff,
  LayoutGrid,
  List,
  ExternalLink,
  Building2,
  Clock,
  Sparkles,
  FileText,
  Lock,
} from 'lucide-react';
import {
  useXPointRemoteBridge,
  triggerRustDeskProtocolUri,
  type XPointDrawerWidthMode,
  type CompanyRemoteMachine,
  type CompanyRemoteMachineRole,
  type UpsertCompanyMachineInput,
} from '../hooks/useXPointRemoteBridge';
import {
  formatRustDeskId,
  normalizeRustDeskId,
  parseBulkRemoteMachinesInput,
  serializeCompanyMachinesToBulkText,
  DEFAULT_XPOINT_RUSTDESK_HOST,
} from '../utils/remoteAccess.mjs';

const QUICK_GROUP_SUGGESTIONS = [
  'Frente de Caixa / PDV',
  'Servidores',
  'Escritório / Gestão',
  'Financeiro',
  'Suporte / TI',
  'Recepção',
  'Filial',
];

const ROLE_META: Record<
  CompanyRemoteMachineRole,
  {
    label: string;
    shortLabel: string;
    icon: React.ComponentType<{ size?: number; className?: string }>;
    badgeClass: string;
    iconBoxClass: string;
  }
> = {
  pdv: {
    label: 'Frente de Caixa / PDV',
    shortLabel: 'PDV / Caixa',
    icon: Store,
    badgeClass:
      'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/25',
    iconBoxClass:
      'bg-gradient-to-br from-emerald-500/20 to-teal-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/25',
  },
  server: {
    label: 'Servidor / Concentrador',
    shortLabel: 'Servidor',
    icon: Server,
    badgeClass:
      'bg-indigo-500/10 text-indigo-700 dark:text-indigo-300 border-indigo-500/25',
    iconBoxClass:
      'bg-gradient-to-br from-indigo-500/20 to-violet-500/10 text-indigo-600 dark:text-indigo-400 border-indigo-500/25',
  },
  notebook: {
    label: 'Notebook / Móvel',
    shortLabel: 'Notebook',
    icon: Laptop,
    badgeClass:
      'bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/25',
    iconBoxClass:
      'bg-gradient-to-br from-amber-500/20 to-orange-500/10 text-amber-600 dark:text-amber-400 border-amber-500/25',
  },
  desktop: {
    label: 'Estação / Desktop',
    shortLabel: 'Desktop',
    icon: Monitor,
    badgeClass: 'bg-sky-500/10 text-sky-700 dark:text-sky-300 border-sky-500/25',
    iconBoxClass:
      'bg-gradient-to-br from-sky-500/20 to-cyan-500/10 text-sky-600 dark:text-sky-400 border-sky-500/25',
  },
};

function formatLastAccessLabel(isoDate?: string, operatorName?: string): string | null {
  if (!isoDate) return null;
  const dt = new Date(isoDate);
  if (Number.isNaN(dt.getTime())) return null;
  const datePart = dt.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' });
  const timePart = dt.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
  return `${datePart} às ${timePart}${operatorName ? ` • ${operatorName}` : ''}`;
}

type ManageModalTab = 'automation' | 'single' | 'governance';

export function XPointRemoteSidePanel() {
  const {
    isRemoteAccessEnabled,
    isOpen,
    hasMountedOnce,
    widthMode,
    customWidthPx,
    toast,
    activeTenantId,
    activeCompanyName,
    companyRemoteConfig,
    companyMachines,
    canManageMachines,
    isLoadingMachines,
    isSavingMachines,
    launchMachineViaRustDesk,
    closeDrawer,
    setWidthMode,
    setCustomWidthPx,
    clearToast,
    showToast,
    syncCompanyMachinesFromSupabase,
    upsertCompanyMachine,
    deleteCompanyMachine,
    importBulkCompanyMachines,
    toggleFavoriteCompanyMachine,
    updateCompanyGroupGovernance,
  } = useXPointRemoteBridge();

  const [isResizing, setIsResizing] = useState(false);
  const panelRef = useRef<HTMLElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Filtros e visualização do Hub da Empresa
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedGroupFilter, setSelectedGroupFilter] = useState<string>('__ALL__');
  const [viewLayout, setViewLayout] = useState<'grid' | 'list'>('grid');
  const [copiedIdMap, setCopiedIdMap] = useState<Record<string, boolean>>({});
  const [copiedPwdMap, setCopiedPwdMap] = useState<Record<string, boolean>>({});
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  // Modal de Gerenciamento & Automação de Grupo de Máquinas
  const [isManageModalOpen, setIsManageModalOpen] = useState(false);
  const [manageTab, setManageTab] = useState<ManageModalTab>('automation');

  // Estado da Aba 1: Automação em Lote
  const [bulkInputText, setBulkInputText] = useState('');
  const [bulkDefaultGroup, setBulkDefaultGroup] = useState('');
  const [bulkImportMode, setBulkImportMode] = useState<'merge' | 'replace'>('merge');
  const [bulkFeedbackError, setBulkFeedbackError] = useState<string | null>(null);

  // Estado da Aba 2: Cadastro / Edição Individual
  const [editingMachineId, setEditingMachineId] = useState<string | null>(null);
  const [singleForm, setSingleForm] = useState<UpsertCompanyMachineInput>({
    name: '',
    rustdeskId: '',
    groupName: 'Geral',
    machineRole: 'desktop',
    hostname: '',
    localIp: '',
    unattendedPassword: '',
    notes: '',
  });
  const [showSinglePassword, setShowSinglePassword] = useState(false);
  const [singleFormError, setSingleFormError] = useState<string | null>(null);

  // Estado da Aba 3: Servidor RustDesk & Governança da Empresa
  const [govGroupLabel, setGovGroupLabel] = useState('');
  const [govRelayMode, setGovRelayMode] = useState<'xpoint_relay' | 'public' | 'custom'>('xpoint_relay');
  const [govRelayHost, setGovRelayHost] = useState('');
  const [govRelayKey, setGovRelayKey] = useState('');
  const [govAllowCompanyAdmin, setGovAllowCompanyAdmin] = useState(true);

  // Ao trocar de empresa ativa, limpa filtros locais e fecha modais de edição da empresa anterior
  useEffect(() => {
    setSearchQuery('');
    setSelectedGroupFilter('__ALL__');
    setIsManageModalOpen(false);
    setConfirmDeleteId(null);
    setEditingMachineId(null);
    setBulkInputText('');
    setBulkFeedbackError(null);
    setSingleFormError(null);
  }, [activeTenantId]);

  // Sincroniza campos de governança com o companyRemoteConfig atual
  useEffect(() => {
    setGovGroupLabel(companyRemoteConfig.groupLabel || `Grupo ${activeCompanyName}`);
    setGovRelayMode(companyRemoteConfig.relay.mode);
    setGovRelayHost(companyRemoteConfig.relay.host);
    setGovRelayKey(companyRemoteConfig.relay.publicKey);
    setGovAllowCompanyAdmin(companyRemoteConfig.relay.allowCompanyAdminManage);
  }, [companyRemoteConfig, activeCompanyName]);

  const startResizing = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    setIsResizing(true);
  }, []);

  useEffect(() => {
    if (!isResizing) return;

    const handleMouseMove = (e: MouseEvent) => {
      const newWidth = Math.max(
        380,
        Math.min(window.innerWidth - 280, window.innerWidth - e.clientX)
      );
      setCustomWidthPx(newWidth);
    };

    const handleMouseUp = () => {
      setIsResizing(false);
    };

    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('mouseup', handleMouseUp);
    return () => {
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
    };
  }, [isResizing, setCustomWidthPx]);

  // Subgrupos disponíveis na empresa ativa
  const companySubgroups = useMemo(() => {
    const counts = new Map<string, number>();
    companyMachines.forEach((m) => {
      const g = m.groupName || 'Geral';
      counts.set(g, (counts.get(g) || 0) + 1);
    });
    return Array.from(counts.entries()).sort((a, b) => a[0].localeCompare(b[0], 'pt-BR'));
  }, [companyMachines]);

  const favoriteCount = useMemo(
    () => companyMachines.filter((m) => m.isFavorite).length,
    [companyMachines]
  );

  // Lista filtrada e ordenada (Favoritos no topo -> Setor -> Nome)
  const filteredMachines = useMemo(() => {
    const term = searchQuery.trim().toLowerCase();
    const cleanTermDigits = term.replace(/\s+/g, '');

    return companyMachines
      .filter((m) => {
        if (selectedGroupFilter === '__FAVORITES__' && !m.isFavorite) return false;
        if (
          selectedGroupFilter !== '__ALL__' &&
          selectedGroupFilter !== '__FAVORITES__' &&
          (m.groupName || 'Geral') !== selectedGroupFilter
        ) {
          return false;
        }

        if (!term) return true;
        const formattedId = formatRustDeskId(m.rustdeskId).toLowerCase();
        return (
          m.name.toLowerCase().includes(term) ||
          m.rustdeskId.toLowerCase().includes(cleanTermDigits) ||
          formattedId.includes(term) ||
          (m.groupName || '').toLowerCase().includes(term) ||
          (m.hostname || '').toLowerCase().includes(term) ||
          (m.localIp || '').toLowerCase().includes(term) ||
          (m.notes || '').toLowerCase().includes(term)
        );
      })
      .sort((a, b) => {
        if (Boolean(a.isFavorite) !== Boolean(b.isFavorite)) {
          return a.isFavorite ? -1 : 1;
        }
        const grpCmp = (a.groupName || 'Geral').localeCompare(b.groupName || 'Geral', 'pt-BR');
        if (grpCmp !== 0) return grpCmp;
        return a.name.localeCompare(b.name, 'pt-BR');
      });
  }, [companyMachines, searchQuery, selectedGroupFilter]);

  // Pré-visualização em tempo real da Automação em Lote
  const bulkPreview = useMemo(() => {
    if (!bulkInputText.trim() || !activeTenantId) {
      return { machines: [], skippedCount: 0, errors: [] };
    }
    return parseBulkRemoteMachinesInput(bulkInputText, {
      tenantId: activeTenantId,
      defaultGroupName: bulkDefaultGroup,
    });
  }, [bulkInputText, bulkDefaultGroup, activeTenantId]);

  if (!isRemoteAccessEnabled || !hasMountedOnce) {
    return null;
  }

  const cycleWidthMode = (target: XPointDrawerWidthMode) => {
    setWidthMode(target);
  };

  const getWidthClasses = () => {
    if (customWidthPx) return '';
    if (widthMode === 'fullscreen') return 'flex-1 w-full';
    if (widthMode === 'expanded') {
      return 'w-full md:w-[54vw] lg:w-[56vw] xl:w-[58vw] max-w-[1280px]';
    }
    return 'w-full sm:w-[440px] md:w-[460px] lg:w-[490px]';
  };

  const handleCopyRustDeskId = async (machine: CompanyRemoteMachine) => {
    try {
      await navigator.clipboard.writeText(machine.rustdeskId);
      setCopiedIdMap((prev) => ({ ...prev, [machine.id]: true }));
      showToast(`ID RustDesk ${formatRustDeskId(machine.rustdeskId)} copiado!`, 'success');
      setTimeout(() => {
        setCopiedIdMap((prev) => ({ ...prev, [machine.id]: false }));
      }, 2000);
    } catch (_) {
      showToast('Não foi possível copiar automaticamente para a área de transferência.', 'warning');
    }
  };

  const handleCopyPassword = async (machine: CompanyRemoteMachine) => {
    if (!machine.unattendedPassword) return;
    try {
      await navigator.clipboard.writeText(machine.unattendedPassword);
      setCopiedPwdMap((prev) => ({ ...prev, [machine.id]: true }));
      showToast(`Senha autônoma de "${machine.name}" copiada!`, 'success');
      setTimeout(() => {
        setCopiedPwdMap((prev) => ({ ...prev, [machine.id]: false }));
      }, 2000);
    } catch (_) {
      showToast('Não foi possível copiar a senha.', 'warning');
    }
  };

  const openAddSingleMachineModal = () => {
    setEditingMachineId(null);
    setSingleForm({
      name: '',
      rustdeskId: '',
      groupName:
        selectedGroupFilter !== '__ALL__' && selectedGroupFilter !== '__FAVORITES__'
          ? selectedGroupFilter
          : 'Frente de Caixa / PDV',
      machineRole: 'pdv',
      hostname: '',
      localIp: '',
      unattendedPassword: '',
      notes: '',
    });
    setShowSinglePassword(false);
    setSingleFormError(null);
    setManageTab('single');
    setIsManageModalOpen(true);
  };

  const openEditMachineModal = (machine: CompanyRemoteMachine) => {
    setEditingMachineId(machine.id);
    setSingleForm({
      id: machine.id,
      name: machine.name,
      rustdeskId: formatRustDeskId(machine.rustdeskId),
      groupName: machine.groupName || 'Geral',
      machineRole: machine.machineRole || 'desktop',
      hostname: machine.hostname || '',
      localIp: machine.localIp || '',
      unattendedPassword: machine.unattendedPassword || '',
      notes: machine.notes || '',
      isFavorite: machine.isFavorite,
    });
    setShowSinglePassword(false);
    setSingleFormError(null);
    setManageTab('single');
    setIsManageModalOpen(true);
  };

  const openBulkAutomationModal = () => {
    setBulkFeedbackError(null);
    setManageTab('automation');
    setIsManageModalOpen(true);
  };

  const handleSaveSingleMachine = async (e: React.FormEvent) => {
    e.preventDefault();
    setSingleFormError(null);
    const res = await upsertCompanyMachine({
      ...singleForm,
      id: editingMachineId || undefined,
    });
    if (!res.ok) {
      setSingleFormError(res.error || 'Erro ao salvar computador.');
      return;
    }
    setIsManageModalOpen(false);
    setEditingMachineId(null);
  };

  const handleRunBulkAutomation = async () => {
    setBulkFeedbackError(null);
    const res = await importBulkCompanyMachines(bulkInputText, {
      mode: bulkImportMode,
      defaultGroupName: bulkDefaultGroup,
    });
    if (!res.ok) {
      setBulkFeedbackError(res.error || 'Falha na importação em lote.');
      return;
    }
    setBulkInputText('');
    setIsManageModalOpen(false);
  };

  const handleFileUploadForBulk = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const content = await file.text();
      setBulkInputText((prev) => (prev.trim() ? `${prev.trim()}\n${content.trim()}` : content.trim()));
      setBulkFeedbackError(null);
    } catch (_) {
      setBulkFeedbackError('Não foi possível ler o arquivo selecionado.');
    } finally {
      e.target.value = '';
    }
  };

  const handleExportMachines = (format: 'json' | 'csv') => {
    if (companyMachines.length === 0) {
      showToast('Não há computadores cadastrados nesta empresa para exportar.', 'warning');
      return;
    }
    const safeSlug = activeCompanyName
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '');

    let content = '';
    let mime = 'application/json;charset=utf-8';
    let ext = 'json';

    if (format === 'json') {
      content = JSON.stringify(
        {
          company: activeCompanyName,
          tenantId: activeTenantId,
          groupLabel: companyRemoteConfig.groupLabel,
          exportedAt: new Date().toISOString(),
          machines: companyMachines.map((m) => ({
            name: m.name,
            rustdeskId: m.rustdeskId,
            groupName: m.groupName,
            machineRole: m.machineRole,
            hostname: m.hostname || '',
            localIp: m.localIp || '',
            notes: m.notes || '',
          })),
        },
        null,
        2
      );
    } else {
      mime = 'text/csv;charset=utf-8';
      ext = 'csv';
      const header = 'Nome;ID RustDesk;Setor;Tipo;Hostname;IP Local;Observacoes';
      const rows = companyMachines.map((m) =>
        [
          m.name,
          formatRustDeskId(m.rustdeskId),
          m.groupName || 'Geral',
          m.machineRole,
          m.hostname || '',
          m.localIp || '',
          (m.notes || '').replace(/;/g, ','),
        ].join(';')
      );
      content = [header, ...rows].join('\n');
    }

    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `grupo-rustdesk-${safeSlug || 'empresa'}.${ext}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    showToast(`Lista do grupo exportada em .${ext.toUpperCase()}!`, 'success');
  };

  const handleSaveGovernance = async (e: React.FormEvent) => {
    e.preventDefault();
    const res = await updateCompanyGroupGovernance({
      groupLabel: govGroupLabel,
      relay: {
        mode: govRelayMode,
        host: govRelayMode === 'xpoint_relay' ? DEFAULT_XPOINT_RUSTDESK_HOST : govRelayHost,
        publicKey: govRelayKey,
        allowCompanyAdminManage: govAllowCompanyAdmin,
      },
    });
    if (res.ok) {
      setIsManageModalOpen(false);
    }
  };

  const relayStatusBadgeLabel =
    companyRemoteConfig.relay.mode === 'xpoint_relay'
      ? 'Relay X-Point'
      : companyRemoteConfig.relay.mode === 'custom'
      ? 'Relay Corporativo'
      : 'RustDesk Público';

  return (
    <>
      {/* Backdrop suave apenas em telas pequenas (< md) quando aberta */}
      {isOpen && (
        <div
          className="fixed inset-0 bg-black/50 backdrop-blur-[1px] z-[85] md:hidden animate-in fade-in duration-200"
          onClick={closeDrawer}
        />
      )}

      <aside
        ref={panelRef}
        aria-label={`Acesso Remoto RustDesk — ${activeCompanyName}`}
        aria-hidden={!isOpen}
        style={
          isOpen && customWidthPx
            ? { width: `${customWidthPx}px`, maxWidth: '100vw' }
            : undefined
        }
        className={`
          ${isOpen ? 'flex' : 'hidden'}
          fixed md:static inset-y-0 right-0 z-[88] md:z-30
          flex-col shrink-0 h-full select-none
          bg-[#f4f6f9] dark:bg-[#0d141a]
          border-l border-slate-200/80 dark:border-white/10
          shadow-[-10px_0_35px_rgba(0,0,0,0.22)] md:shadow-xl
          transition-[width] duration-200 ease-out
          ${getWidthClasses()}
        `}
      >
        {/* Alça Lateral Arrastável (Resize Handle - apenas Desktop quando não está em Tela Cheia) */}
        {(widthMode !== 'fullscreen' || customWidthPx !== null) && (
          <div
            onMouseDown={startResizing}
            title="Arraste para redimensionar o painel de Acesso Remoto"
            className={`hidden md:flex items-center justify-center absolute -left-1.5 top-0 bottom-0 w-3 cursor-col-resize z-40 group transition-colors ${
              isResizing ? 'bg-indigo-500/30' : 'hover:bg-indigo-500/20'
            }`}
          >
            <div className="h-12 w-1 rounded-full bg-slate-300 dark:bg-white/20 group-hover:bg-indigo-400 transition-colors flex items-center justify-center">
              <GripVertical
                size={10}
                className="opacity-0 group-hover:opacity-100 text-indigo-300"
              />
            </div>
          </div>
        )}

        {/* Barra Superior de Identidade Corporativa e Dimensão */}
        <header className="min-h-[58px] px-3.5 py-2 flex flex-wrap items-center justify-between gap-2 bg-white/95 dark:bg-[#162129]/95 backdrop-blur-xl border-b border-slate-200/80 dark:border-white/10 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            {widthMode === 'fullscreen' && !customWidthPx && (
              <button
                type="button"
                onClick={closeDrawer}
                title="Voltar para a tela de atendimento"
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 dark:bg-white/[0.06] dark:hover:bg-white/[0.12] border border-slate-200 dark:border-white/10 text-xs font-semibold text-slate-700 dark:text-slate-200 transition-all active:scale-95 shrink-0 cursor-pointer"
              >
                <ArrowLeft size={14} />
                <span className="hidden sm:inline">Voltar ao Chat</span>
              </button>
            )}

            <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-indigo-500/20 via-cyan-500/15 to-emerald-500/15 border border-indigo-500/30 flex items-center justify-center shrink-0 shadow-inner">
              <Monitor size={17} className="text-indigo-600 dark:text-indigo-400" />
            </div>

            <div className="min-w-0 flex flex-col">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-xs sm:text-[13.5px] font-bold text-slate-900 dark:text-white tracking-tight truncate">
                  {activeCompanyName}
                </span>
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-indigo-500/10 text-indigo-700 dark:text-indigo-300 border border-indigo-500/25 shrink-0">
                  <Lock size={9} />
                  {companyRemoteConfig.groupLabel}
                </span>
                <span className="hidden lg:inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border border-emerald-500/20 shrink-0">
                  <Shield size={10} />
                  {relayStatusBadgeLabel}
                </span>
              </div>
              <span className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                Acesso remoto exclusivo via RustDesk •{' '}
                <strong className="text-slate-700 dark:text-slate-200">
                  {companyMachines.length}{' '}
                  {companyMachines.length === 1 ? 'computador no grupo' : 'computadores no grupo'}
                </strong>
              </span>
            </div>
          </div>

          {/* Controles de Ação e Tamanho */}
          <div className="flex items-center gap-1.5 shrink-0">
            {canManageMachines && (
              <>
                <button
                  type="button"
                  onClick={openAddSingleMachineModal}
                  title="Adicionar computador ao grupo desta empresa"
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-[11.5px] font-bold shadow-sm transition-all active:scale-95 cursor-pointer"
                >
                  <Plus size={13} />
                  <span className="hidden sm:inline">Máquina</span>
                </button>
                <button
                  type="button"
                  onClick={openBulkAutomationModal}
                  title="Automação de importação em lote e configurações do grupo"
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-indigo-500/10 hover:bg-indigo-500/20 text-indigo-700 dark:text-indigo-300 border border-indigo-500/25 text-[11.5px] font-bold transition-all active:scale-95 cursor-pointer"
                >
                  <Zap size={13} />
                  <span className="hidden xl:inline">Automação / Grupo</span>
                </button>
              </>
            )}

            <button
              type="button"
              onClick={() => syncCompanyMachinesFromSupabase(true)}
              disabled={isLoadingMachines}
              title="Atualizar computadores da empresa"
              className="p-1.5 rounded-lg text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-200/60 dark:hover:bg-white/10 transition-colors cursor-pointer disabled:opacity-50"
            >
              <RefreshCw size={14} className={isLoadingMachines ? 'animate-spin text-indigo-500' : ''} />
            </button>

            <div className="hidden md:flex items-center bg-slate-100 dark:bg-white/[0.05] border border-slate-200/80 dark:border-white/10 rounded-xl p-0.5">
              <button
                type="button"
                onClick={() => cycleWidthMode('fullscreen')}
                title="Tela Cheia"
                className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[10.5px] font-semibold transition-all cursor-pointer ${
                  widthMode === 'fullscreen' && !customWidthPx
                    ? 'bg-indigo-600 text-white shadow-sm'
                    : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                <Maximize2 size={11} />
                <span className="hidden 2xl:inline">Tela Cheia</span>
              </button>
              <button
                type="button"
                onClick={() => cycleWidthMode('expanded')}
                title="Dividir Tela com o Atendimento"
                className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[10.5px] font-semibold transition-all cursor-pointer ${
                  widthMode === 'expanded' && !customWidthPx
                    ? 'bg-indigo-600 text-white shadow-sm'
                    : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                <Columns2 size={11} />
                <span className="hidden 2xl:inline">Dividir</span>
              </button>
              <button
                type="button"
                onClick={() => cycleWidthMode('compact')}
                title="Modo Compacto Lateral"
                className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[10.5px] font-semibold transition-all cursor-pointer ${
                  widthMode === 'compact' && !customWidthPx
                    ? 'bg-indigo-600 text-white shadow-sm'
                    : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                <Minimize2 size={11} />
                <span className="hidden 2xl:inline">Compacto</span>
              </button>
            </div>

            <button
              type="button"
              onClick={closeDrawer}
              title="Fechar Acesso Remoto"
              className="p-1.5 rounded-lg text-slate-500 dark:text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-500/10 transition-colors cursor-pointer"
            >
              <X size={16} />
            </button>
          </div>
        </header>

        {/* Toast Interno de Feedback */}
        {toast && (
          <div
            className={`px-3.5 py-2 flex items-center justify-between gap-2 text-xs font-medium border-b shrink-0 animate-in slide-in-from-top-1 duration-200 ${
              toast.type === 'success'
                ? 'bg-emerald-500/15 border-emerald-500/30 text-emerald-800 dark:text-emerald-200'
                : toast.type === 'error'
                ? 'bg-rose-500/15 border-rose-500/30 text-rose-800 dark:text-rose-200'
                : toast.type === 'warning'
                ? 'bg-amber-500/15 border-amber-500/30 text-amber-800 dark:text-amber-200'
                : 'bg-indigo-500/15 border-indigo-500/30 text-indigo-800 dark:text-indigo-200'
            }`}
          >
            <div className="flex items-center gap-2 min-w-0">
              {toast.type === 'success' ? (
                <CheckCircle2 size={14} className="text-emerald-500 shrink-0" />
              ) : toast.type === 'error' || toast.type === 'warning' ? (
                <AlertTriangle size={14} className="text-amber-500 shrink-0" />
              ) : (
                <Info size={14} className="text-indigo-500 shrink-0" />
              )}
              <span className="truncate">{toast.message}</span>
            </div>
            <button
              type="button"
              onClick={clearToast}
              className="opacity-70 hover:opacity-100 p-0.5 cursor-pointer"
            >
              <X size={12} />
            </button>
          </div>
        )}

        {/* Barra de Busca, Pílulas de Subgrupos da Empresa e Alternador de Densidade */}
        {companyMachines.length > 0 && (
          <div className="px-3.5 py-2.5 bg-white/75 dark:bg-[#111b21]/90 border-b border-slate-200/70 dark:border-white/10 space-y-2 shrink-0">
            <div className="flex items-center gap-2">
              <div className="relative flex-1 min-w-0">
                <Search
                  size={14}
                  className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none"
                />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder={`Buscar computador em ${activeCompanyName} (nome, ID RustDesk, setor ou IP)...`}
                  className="w-full pl-9 pr-8 py-2 rounded-xl bg-slate-100/90 dark:bg-[#1b2730] border border-slate-200/80 dark:border-white/10 text-xs text-slate-900 dark:text-white placeholder:text-slate-400 outline-none focus:border-indigo-500 transition-colors"
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => setSearchQuery('')}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-white cursor-pointer"
                  >
                    <X size={13} />
                  </button>
                )}
              </div>

              <div className="flex items-center bg-slate-100 dark:bg-[#1b2730] border border-slate-200/80 dark:border-white/10 rounded-xl p-0.5 shrink-0">
                <button
                  type="button"
                  onClick={() => setViewLayout('grid')}
                  title="Visualização em Cartões"
                  className={`p-1.5 rounded-lg transition-colors cursor-pointer ${
                    viewLayout === 'grid'
                      ? 'bg-white dark:bg-indigo-600 text-indigo-600 dark:text-white shadow-sm'
                      : 'text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-white'
                  }`}
                >
                  <LayoutGrid size={14} />
                </button>
                <button
                  type="button"
                  onClick={() => setViewLayout('list')}
                  title="Visualização em Lista Compacta"
                  className={`p-1.5 rounded-lg transition-colors cursor-pointer ${
                    viewLayout === 'list'
                      ? 'bg-white dark:bg-indigo-600 text-indigo-600 dark:text-white shadow-sm'
                      : 'text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-white'
                  }`}
                >
                  <List size={14} />
                </button>
              </div>
            </div>

            {/* Pílulas de Subgrupos/Setores da Empresa */}
            <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5 styled-scrollbar-none">
              <button
                type="button"
                onClick={() => setSelectedGroupFilter('__ALL__')}
                className={`px-2.5 py-1 rounded-full text-[11px] font-semibold whitespace-nowrap border transition-all cursor-pointer ${
                  selectedGroupFilter === '__ALL__'
                    ? 'bg-indigo-600 text-white border-indigo-600 shadow-sm'
                    : 'bg-slate-100 dark:bg-white/[0.04] text-slate-600 dark:text-slate-300 border-slate-200 dark:border-white/10 hover:border-indigo-400/50'
                }`}
              >
                Todos ({companyMachines.length})
              </button>

              {favoriteCount > 0 && (
                <button
                  type="button"
                  onClick={() => setSelectedGroupFilter('__FAVORITES__')}
                  className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold whitespace-nowrap border transition-all cursor-pointer ${
                    selectedGroupFilter === '__FAVORITES__'
                      ? 'bg-amber-500 text-white border-amber-500 shadow-sm'
                      : 'bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/25 hover:bg-amber-500/20'
                  }`}
                >
                  <Star size={11} className="fill-current" />
                  Favoritos ({favoriteCount})
                </button>
              )}

              {companySubgroups.map(([groupName, count]) => (
                <button
                  key={groupName}
                  type="button"
                  onClick={() => setSelectedGroupFilter(groupName)}
                  className={`px-2.5 py-1 rounded-full text-[11px] font-semibold whitespace-nowrap border transition-all cursor-pointer ${
                    selectedGroupFilter === groupName
                      ? 'bg-indigo-600 text-white border-indigo-600 shadow-sm'
                      : 'bg-slate-100 dark:bg-white/[0.04] text-slate-600 dark:text-slate-300 border-slate-200 dark:border-white/10 hover:border-indigo-400/50'
                  }`}
                >
                  {groupName} ({count})
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Área Principal: Computadores do Grupo da Empresa */}
        <div className="flex-1 overflow-y-auto p-3.5 sm:p-4 select-text">
          {companyMachines.length === 0 ? (
            /* Estado Inicial: Grupo da Empresa sem Máquinas Cadastradas */
            <div className="h-full min-h-[360px] flex items-center justify-center">
              <div className="max-w-md w-full rounded-3xl bg-white dark:bg-[#162129] border border-slate-200/80 dark:border-white/10 shadow-xl p-6 text-center space-y-4">
                <div className="w-14 h-14 mx-auto rounded-2xl bg-gradient-to-br from-indigo-500/20 via-cyan-500/15 to-emerald-500/15 border border-indigo-500/30 flex items-center justify-center shadow-inner">
                  <Building2 size={26} className="text-indigo-600 dark:text-indigo-400" />
                </div>

                <div className="space-y-1.5">
                  <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-indigo-500/10 border border-indigo-500/25 text-indigo-700 dark:text-indigo-300 text-[10.5px] font-bold uppercase tracking-wider">
                    <Lock size={10} /> Grupo Isolado por Empresa
                  </div>
                  <h2 className="text-base sm:text-lg font-bold text-slate-900 dark:text-white">
                    Computadores de {activeCompanyName}
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                    Cadastre ou importe o grupo exclusivo de máquinas desta empresa. Somente usuários
                    autenticados na conta <strong className="text-slate-700 dark:text-slate-200">{activeCompanyName}</strong> terão visibilidade e acesso rápido via RustDesk a estes computadores.
                  </p>
                </div>

                {canManageMachines ? (
                  <div className="pt-1 flex flex-col sm:flex-row items-stretch sm:items-center justify-center gap-2.5">
                    <button
                      type="button"
                      onClick={openBulkAutomationModal}
                      className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold shadow-lg shadow-indigo-600/25 transition-all active:scale-95 cursor-pointer"
                    >
                      <Zap size={15} />
                      Automação: Importar Grupo
                    </button>
                    <button
                      type="button"
                      onClick={openAddSingleMachineModal}
                      className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 dark:bg-white/[0.06] dark:hover:bg-white/[0.12] text-slate-800 dark:text-white border border-slate-200 dark:border-white/10 text-xs font-bold transition-all active:scale-95 cursor-pointer"
                    >
                      <Plus size={15} />
                      Cadastrar Máquina
                    </button>
                  </div>
                ) : (
                  <div className="rounded-2xl bg-amber-500/10 border border-amber-500/25 p-3 text-[11.5px] text-amber-800 dark:text-amber-200 leading-relaxed">
                    Nenhum computador foi liberado ainda para o grupo de{' '}
                    <strong>{activeCompanyName}</strong>. Solicite ao administrador da empresa ou ao
                    suporte X-Point a vinculação das máquinas.
                  </div>
                )}
              </div>
            </div>
          ) : filteredMachines.length === 0 ? (
            /* Nenhum resultado para o filtro/busca atual */
            <div className="py-14 text-center space-y-2.5 bg-white/60 dark:bg-[#162129]/60 rounded-2xl border border-dashed border-slate-300 dark:border-white/10">
              <Search size={24} className="mx-auto text-slate-400" />
              <div className="text-sm font-bold text-slate-700 dark:text-slate-200">
                Nenhum computador encontrado neste filtro
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Limpe o termo pesquisado ou selecione outro setor do grupo {activeCompanyName}.
              </p>
              <button
                type="button"
                onClick={() => {
                  setSearchQuery('');
                  setSelectedGroupFilter('__ALL__');
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-indigo-500/10 text-indigo-600 dark:text-indigo-300 text-xs font-semibold hover:bg-indigo-500/20 transition-colors cursor-pointer"
              >
                Exibir todos os computadores ({companyMachines.length})
              </button>
            </div>
          ) : viewLayout === 'list' ? (
            /* Modo Lista Compacta */
            <div className="space-y-2">
              {filteredMachines.map((machine) => {
                const roleInfo = ROLE_META[machine.machineRole] || ROLE_META.desktop;
                const RoleIcon = roleInfo.icon;
                const isIdCopied = Boolean(copiedIdMap[machine.id]);

                return (
                  <div
                    key={machine.id}
                    className="group rounded-2xl bg-white dark:bg-[#162129] border border-slate-200/80 dark:border-white/10 hover:border-indigo-500/40 px-3.5 py-2.5 shadow-sm hover:shadow-md transition-all flex flex-wrap items-center justify-between gap-2.5"
                  >
                    <div className="flex items-center gap-2.5 min-w-0 flex-1">
                      <button
                        type="button"
                        onClick={() => toggleFavoriteCompanyMachine(machine.id)}
                        title={machine.isFavorite ? 'Remover dos favoritos' : 'Fixar nos favoritos'}
                        className={`p-1 rounded-lg transition-colors cursor-pointer shrink-0 ${
                          machine.isFavorite
                            ? 'text-amber-400'
                            : 'text-slate-300 dark:text-slate-600 hover:text-amber-400'
                        }`}
                      >
                        <Star size={14} className={machine.isFavorite ? 'fill-current' : ''} />
                      </button>

                      <div
                        className={`w-8 h-8 rounded-xl border flex items-center justify-center shrink-0 ${roleInfo.iconBoxClass}`}
                      >
                        <RoleIcon size={15} />
                      </div>

                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="text-xs sm:text-[13px] font-bold text-slate-900 dark:text-white truncate">
                            {machine.name}
                          </span>
                          <span
                            className={`px-1.5 py-0.5 rounded-md text-[9.5px] font-bold border ${roleInfo.badgeClass}`}
                          >
                            {machine.groupName || roleInfo.shortLabel}
                          </span>
                          {machine.unattendedPassword && (
                            <span
                              title="Conexão rápida com senha autônoma configurada"
                              className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-md text-[9.5px] font-bold bg-emerald-500/10 text-emerald-600 dark:text-emerald-300 border border-emerald-500/20"
                            >
                              <KeyRound size={9} /> 1-Clique
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-2 text-[11px] text-slate-500 dark:text-slate-400 font-mono">
                          <span>ID: {formatRustDeskId(machine.rustdeskId)}</span>
                          {machine.localIp && <span>• {machine.localIp}</span>}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => handleCopyRustDeskId(machine)}
                        title="Copiar ID RustDesk"
                        className="p-2 rounded-xl bg-slate-100 hover:bg-slate-200 dark:bg-white/[0.05] dark:hover:bg-white/[0.1] text-slate-600 dark:text-slate-300 transition-all active:scale-95 cursor-pointer"
                      >
                        {isIdCopied ? (
                          <Check size={13} className="text-emerald-500" />
                        ) : (
                          <Copy size={13} />
                        )}
                      </button>

                      {canManageMachines && (
                        <button
                          type="button"
                          onClick={() => openEditMachineModal(machine)}
                          title="Editar computador"
                          className="p-2 rounded-xl bg-slate-100 hover:bg-slate-200 dark:bg-white/[0.05] dark:hover:bg-white/[0.1] text-slate-600 dark:text-slate-300 transition-all active:scale-95 cursor-pointer"
                        >
                          <Pencil size={13} />
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={() => launchMachineViaRustDesk(machine, 'connect')}
                        className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-gradient-to-r from-indigo-600 to-cyan-600 hover:from-indigo-500 hover:to-cyan-500 text-white text-xs font-bold shadow-sm transition-all active:scale-95 cursor-pointer"
                      >
                        <Monitor size={13} />
                        <span>Conectar</span>
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            /* Modo Cartões Detalhados (Grid Responsivo) */
            <div
              className={`grid gap-3 ${
                widthMode === 'compact' && !customWidthPx
                  ? 'grid-cols-1'
                  : widthMode === 'fullscreen' && !customWidthPx
                  ? 'grid-cols-1 md:grid-cols-2 xl:grid-cols-3'
                  : 'grid-cols-1 xl:grid-cols-2'
              }`}
            >
              {filteredMachines.map((machine) => {
                const roleInfo = ROLE_META[machine.machineRole] || ROLE_META.desktop;
                const RoleIcon = roleInfo.icon;
                const isIdCopied = Boolean(copiedIdMap[machine.id]);
                const isPwdCopied = Boolean(copiedPwdMap[machine.id]);
                const lastAccess = formatLastAccessLabel(
                  machine.lastConnectedAt,
                  machine.lastConnectedBy
                );
                const isConfirmingDelete = confirmDeleteId === machine.id;

                return (
                  <div
                    key={machine.id}
                    className="group rounded-2xl bg-white dark:bg-[#162129] border border-slate-200/85 dark:border-white/10 hover:border-indigo-500/45 p-4 shadow-sm hover:shadow-lg transition-all flex flex-col justify-between gap-3 relative overflow-hidden"
                  >
                    {/* Topo do Card: Ícone, Nome, Setor e Favorito/Ações */}
                    <div className="flex items-start justify-between gap-2.5">
                      <div className="flex items-start gap-3 min-w-0">
                        <div
                          className={`w-10 h-10 rounded-xl border flex items-center justify-center shrink-0 shadow-inner ${roleInfo.iconBoxClass}`}
                        >
                          <RoleIcon size={19} />
                        </div>
                        <div className="min-w-0">
                          <h3 className="text-sm font-bold text-slate-900 dark:text-white leading-snug truncate">
                            {machine.name}
                          </h3>
                          <div className="flex items-center gap-1.5 flex-wrap mt-1">
                            <span
                              className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold border ${roleInfo.badgeClass}`}
                            >
                              {machine.groupName || 'Geral'}
                            </span>
                            {machine.unattendedPassword && (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border border-emerald-500/25">
                                <KeyRound size={10} /> Acesso 1-Clique
                              </span>
                            )}
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => toggleFavoriteCompanyMachine(machine.id)}
                          title={machine.isFavorite ? 'Desafixar favorito' : 'Fixar no topo'}
                          className={`p-1.5 rounded-lg transition-colors cursor-pointer ${
                            machine.isFavorite
                              ? 'text-amber-400 bg-amber-500/10'
                              : 'text-slate-400 hover:text-amber-400 hover:bg-slate-100 dark:hover:bg-white/5'
                          }`}
                        >
                          <Star size={14} className={machine.isFavorite ? 'fill-current' : ''} />
                        </button>

                        {canManageMachines && (
                          <>
                            <button
                              type="button"
                              onClick={() => openEditMachineModal(machine)}
                              title="Editar dados desta máquina"
                              className="p-1.5 rounded-lg text-slate-400 hover:text-indigo-500 hover:bg-indigo-500/10 transition-colors cursor-pointer"
                            >
                              <Pencil size={13} />
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                setConfirmDeleteId(isConfirmingDelete ? null : machine.id)
                              }
                              title="Remover máquina do grupo da empresa"
                              className="p-1.5 rounded-lg text-slate-400 hover:text-rose-500 hover:bg-rose-500/10 transition-colors cursor-pointer"
                            >
                              <Trash2 size={13} />
                            </button>
                          </>
                        )}
                      </div>
                    </div>

                    {/* Confirmação inline segura de exclusão */}
                    {isConfirmingDelete && canManageMachines && (
                      <div className="rounded-xl bg-rose-500/10 border border-rose-500/30 p-2.5 flex items-center justify-between gap-2 animate-in fade-in duration-150">
                        <span className="text-[11px] font-semibold text-rose-700 dark:text-rose-200">
                          Remover este computador do grupo?
                        </span>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(null)}
                            className="px-2 py-1 rounded-lg bg-white/70 dark:bg-white/10 text-[10.5px] font-semibold text-slate-700 dark:text-slate-200 cursor-pointer"
                          >
                            Cancelar
                          </button>
                          <button
                            type="button"
                            disabled={isSavingMachines}
                            onClick={async () => {
                              await deleteCompanyMachine(machine.id);
                              setConfirmDeleteId(null);
                            }}
                            className="px-2.5 py-1 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-[10.5px] font-bold cursor-pointer"
                          >
                            Confirmar
                          </button>
                        </div>
                      </div>
                    )}

                    {/* Bloco do ID RustDesk + Cópia Rápida */}
                    <div className="rounded-xl bg-slate-100/90 dark:bg-[#0d141a] border border-slate-200/80 dark:border-white/10 px-3 py-2 flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <span className="block text-[9.5px] font-bold uppercase tracking-wider text-slate-400">
                          ID RustDesk
                        </span>
                        <span className="font-mono text-sm sm:text-[15px] font-extrabold tracking-wider text-slate-900 dark:text-cyan-300">
                          {formatRustDeskId(machine.rustdeskId)}
                        </span>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => handleCopyRustDeskId(machine)}
                          title="Copiar ID RustDesk"
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white dark:bg-white/[0.06] hover:bg-indigo-500/10 border border-slate-200/90 dark:border-white/10 text-[11px] font-semibold text-slate-700 dark:text-slate-200 transition-all active:scale-95 cursor-pointer"
                        >
                          {isIdCopied ? (
                            <>
                              <Check size={12} className="text-emerald-500" />
                              <span className="text-emerald-600 dark:text-emerald-400">Copiado</span>
                            </>
                          ) : (
                            <>
                              <Copy size={12} />
                              <span>ID</span>
                            </>
                          )}
                        </button>

                        {machine.unattendedPassword && (
                          <button
                            type="button"
                            onClick={() => handleCopyPassword(machine)}
                            title="Copiar senha autônoma configurada"
                            className="inline-flex items-center gap-1 px-2 py-1.5 rounded-lg bg-white dark:bg-white/[0.06] hover:bg-emerald-500/10 border border-slate-200/90 dark:border-white/10 text-[11px] font-semibold text-slate-700 dark:text-slate-200 transition-all active:scale-95 cursor-pointer"
                          >
                            {isPwdCopied ? (
                              <Check size={12} className="text-emerald-500" />
                            ) : (
                              <KeyRound size={12} className="text-emerald-500" />
                            )}
                          </button>
                        )}
                      </div>
                    </div>

                    {/* Metadados Técnicos e Último Acesso */}
                    {(machine.hostname || machine.localIp || machine.notes || lastAccess) && (
                      <div className="space-y-1 text-[11px] text-slate-500 dark:text-slate-400">
                        {(machine.hostname || machine.localIp) && (
                          <div className="flex items-center gap-2 flex-wrap font-mono text-[10.5px]">
                            {machine.hostname && <span>🖥️ {machine.hostname}</span>}
                            {machine.localIp && <span>🌐 {machine.localIp}</span>}
                          </div>
                        )}
                        {machine.notes && (
                          <p className="line-clamp-2 text-[11px] text-slate-600 dark:text-slate-300">
                            {machine.notes}
                          </p>
                        )}
                        {lastAccess && (
                          <div className="flex items-center gap-1 text-[10.5px] text-slate-400 pt-0.5">
                            <Clock size={10} />
                            <span>Último acesso: {lastAccess}</span>
                          </div>
                        )}
                      </div>
                    )}

                    {/* Botões de Disparo RustDesk */}
                    <div className="pt-1 flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => launchMachineViaRustDesk(machine, 'connect')}
                        className="flex-1 inline-flex items-center justify-center gap-2 py-2.5 px-3 rounded-xl bg-gradient-to-r from-indigo-600 to-cyan-600 hover:from-indigo-500 hover:to-cyan-500 text-white text-xs font-bold shadow-md shadow-indigo-600/20 transition-all active:scale-95 cursor-pointer"
                      >
                        <Monitor size={14} />
                        <span>Conectar via RustDesk</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => launchMachineViaRustDesk(machine, 'file-transfer')}
                        title="Abrir transferência direta de arquivos no RustDesk"
                        className="inline-flex items-center justify-center gap-1 py-2.5 px-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 dark:bg-white/[0.06] dark:hover:bg-white/[0.12] border border-slate-200 dark:border-white/10 text-slate-700 dark:text-slate-200 text-xs font-semibold transition-all active:scale-95 cursor-pointer"
                      >
                        <FolderUp size={14} />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Rodapé de Apoio Operacional RustDesk */}
        <footer className="px-3.5 py-2 bg-white/90 dark:bg-[#162129]/95 border-t border-slate-200/80 dark:border-white/10 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400 shrink-0">
          <div className="flex items-center gap-1.5 min-w-0">
            <Shield size={12} className="text-emerald-500 shrink-0" />
            <span className="truncate">
              Isolamento ativo: exibindo somente máquinas do grupo{' '}
              <strong className="text-slate-700 dark:text-slate-200">{activeCompanyName}</strong>
            </span>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={() => triggerRustDeskProtocolUri('rustdesk://')}
              className="inline-flex items-center gap-1 font-semibold text-indigo-600 dark:text-indigo-400 hover:underline cursor-pointer"
            >
              <Monitor size={11} />
              Abrir RustDesk Local
            </button>
            <a
              href="https://rustdesk.com/pt/"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 font-semibold text-slate-600 dark:text-slate-300 hover:text-indigo-500 transition-colors"
            >
              <span>Baixar RustDesk</span>
              <ExternalLink size={11} />
            </a>
          </div>
        </footer>

        {/* Modal de Gerenciamento & Automação do Grupo de Máquinas da Empresa */}
        {isManageModalOpen && canManageMachines && (
          <div className="fixed inset-0 z-[120] bg-black/65 backdrop-blur-sm flex items-center justify-center p-3 sm:p-5 animate-in fade-in duration-150 select-text">
            <div className="w-full max-w-2xl max-h-[92vh] rounded-3xl bg-white dark:bg-[#162129] border border-slate-200 dark:border-white/10 shadow-2xl flex flex-col overflow-hidden">
              {/* Cabeçalho do Modal */}
              <div className="px-5 py-4 border-b border-slate-200/80 dark:border-white/10 flex items-center justify-between gap-3 shrink-0">
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-10 h-10 rounded-2xl bg-indigo-500/15 border border-indigo-500/30 flex items-center justify-center text-indigo-600 dark:text-indigo-400 shrink-0">
                    <Zap size={19} />
                  </div>
                  <div className="min-w-0">
                    <h3 className="text-base font-bold text-slate-900 dark:text-white truncate">
                      Grupo de Máquinas RustDesk — {activeCompanyName}
                    </h3>
                    <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                      Cadastre ou automatize o vínculo de computadores exclusivos desta empresa
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setIsManageModalOpen(false)}
                  className="p-2 rounded-full hover:bg-slate-100 dark:hover:bg-white/10 text-slate-500 dark:text-slate-300 cursor-pointer"
                >
                  <X size={18} />
                </button>
              </div>

              {/* Abas do Modal */}
              <div className="px-5 pt-3 bg-slate-50/80 dark:bg-[#111b21]/60 border-b border-slate-200/80 dark:border-white/10 flex items-center gap-2 overflow-x-auto shrink-0">
                <button
                  type="button"
                  onClick={() => setManageTab('automation')}
                  className={`inline-flex items-center gap-1.5 px-3.5 py-2.5 border-b-2 text-xs font-bold whitespace-nowrap transition-colors cursor-pointer ${
                    manageTab === 'automation'
                      ? 'border-indigo-600 text-indigo-600 dark:text-indigo-400'
                      : 'border-transparent text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
                  }`}
                >
                  <Sparkles size={14} />
                  Automação em Lote (Lista / Planilha / JSON)
                </button>
                <button
                  type="button"
                  onClick={() => setManageTab('single')}
                  className={`inline-flex items-center gap-1.5 px-3.5 py-2.5 border-b-2 text-xs font-bold whitespace-nowrap transition-colors cursor-pointer ${
                    manageTab === 'single'
                      ? 'border-indigo-600 text-indigo-600 dark:text-indigo-400'
                      : 'border-transparent text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
                  }`}
                >
                  <Plus size={14} />
                  {editingMachineId ? 'Editar Computador' : 'Computador Individual'}
                </button>
                <button
                  type="button"
                  onClick={() => setManageTab('governance')}
                  className={`inline-flex items-center gap-1.5 px-3.5 py-2.5 border-b-2 text-xs font-bold whitespace-nowrap transition-colors cursor-pointer ${
                    manageTab === 'governance'
                      ? 'border-indigo-600 text-indigo-600 dark:text-indigo-400'
                      : 'border-transparent text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
                  }`}
                >
                  <SlidersHorizontal size={14} />
                  Servidor & Governança
                </button>
              </div>

              {/* Corpo Rolável do Modal */}
              <div className="flex-1 overflow-y-auto p-5">
                {manageTab === 'automation' && (
                  <div className="space-y-4">
                    <div className="rounded-2xl bg-indigo-500/10 border border-indigo-500/20 p-3.5 text-xs text-slate-700 dark:text-slate-200 space-y-1.5">
                      <div className="font-bold text-indigo-700 dark:text-indigo-300 flex items-center gap-1.5">
                        <Zap size={14} /> Automação Inteligente de Grupo por Empresa
                      </div>
                      <p className="text-[11.5px] text-slate-600 dark:text-slate-300 leading-relaxed">
                        Cole abaixo a lista de máquinas de <strong>{activeCompanyName}</strong>{' '}
                        copiada do Excel, bloco de notas ou JSON. O sistema identifica
                        automaticamente o ID RustDesk, o nome, o setor (PDV, Servidor, Escritório),
                        IP e senha opcional.
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2 flex-wrap">
                        <input
                          ref={fileInputRef}
                          type="file"
                          accept=".txt,.csv,.json"
                          onChange={handleFileUploadForBulk}
                          className="hidden"
                        />
                        <button
                          type="button"
                          onClick={() => fileInputRef.current?.click()}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 dark:bg-white/[0.06] dark:hover:bg-white/[0.12] border border-slate-200 dark:border-white/10 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer"
                        >
                          <Upload size={13} />
                          Carregar .CSV / .JSON / .TXT
                        </button>

                        {companyMachines.length > 0 && (
                          <button
                            type="button"
                            onClick={() =>
                              setBulkInputText(serializeCompanyMachinesToBulkText(companyMachines))
                            }
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 dark:bg-white/[0.06] dark:hover:bg-white/[0.12] border border-slate-200 dark:border-white/10 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer"
                          >
                            <FileText size={13} />
                            Carregar Grupo Atual no Editor
                          </button>
                        )}
                      </div>

                      {companyMachines.length > 0 && (
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => handleExportMachines('csv')}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-emerald-500/10 hover:bg-emerald-500/20 border border-emerald-500/25 text-[11px] font-bold text-emerald-700 dark:text-emerald-300 cursor-pointer"
                          >
                            <Download size={12} /> CSV
                          </button>
                          <button
                            type="button"
                            onClick={() => handleExportMachines('json')}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-indigo-500/10 hover:bg-indigo-500/20 border border-indigo-500/25 text-[11px] font-bold text-indigo-700 dark:text-indigo-300 cursor-pointer"
                          >
                            <Download size={12} /> JSON
                          </button>
                        </div>
                      )}
                    </div>

                    <div>
                      <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1.5">
                        Lista de Computadores da Empresa (1 por linha ou JSON)
                      </label>
                      <textarea
                        rows={7}
                        value={bulkInputText}
                        onChange={(e) => setBulkInputText(e.target.value)}
                        placeholder={
                          'Exemplos aceitos automaticamente:\n' +
                          'Caixa 01 Frente | 123 456 789 | Frente de Caixa / PDV | SenhaOpcional | 192.168.1.10\n' +
                          'Servidor Principal - 987 654 321 - Servidores\n' +
                          'Notebook Financeiro: 456 789 123'
                        }
                        className="w-full rounded-2xl bg-slate-100/90 dark:bg-[#0d141a] border border-slate-200 dark:border-white/10 px-3.5 py-3 text-xs font-mono text-slate-900 dark:text-slate-100 placeholder:text-slate-400 outline-none focus:border-indigo-500"
                      />
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">
                          Setor Padrão (Opcional)
                        </label>
                        <input
                          type="text"
                          value={bulkDefaultGroup}
                          onChange={(e) => setBulkDefaultGroup(e.target.value)}
                          placeholder="Auto-detectar (PDV, Servidores, Escritório...)"
                          className="w-full rounded-xl bg-slate-100 dark:bg-[#0d141a] border border-slate-200 dark:border-white/10 px-3 py-2 text-xs text-slate-900 dark:text-white outline-none focus:border-indigo-500"
                        />
                      </div>

                      <div>
                        <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">
                          Modo de Sincronização
                        </label>
                        <select
                          value={bulkImportMode}
                          onChange={(e) =>
                            setBulkImportMode(e.target.value === 'replace' ? 'replace' : 'merge')
                          }
                          className="w-full rounded-xl bg-slate-100 dark:bg-[#0d141a] border border-slate-200 dark:border-white/10 px-3 py-2 text-xs text-slate-900 dark:text-white outline-none focus:border-indigo-500"
                        >
                          <option value="merge">
                            Mesclar ao grupo atual (atualiza existentes + adiciona novos)
                          </option>
                          <option value="replace">
                            Substituir grupo inteiro desta empresa pela lista acima
                          </option>
                        </select>
                      </div>
                    </div>

                    {/* Prévia Automática das Máquinas Reconhecidas */}
                    {bulkInputText.trim() && (
                      <div className="rounded-2xl border border-slate-200 dark:border-white/10 bg-slate-50/80 dark:bg-[#0d141a]/80 p-3.5 space-y-2.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-bold text-slate-800 dark:text-slate-200">
                            Prévia Reconhecida:{' '}
                            <span className="text-emerald-600 dark:text-emerald-400">
                              {bulkPreview.machines.length}{' '}
                              {bulkPreview.machines.length === 1
                                ? 'computador válido'
                                : 'computadores válidos'}
                            </span>
                          </span>
                          {bulkPreview.skippedCount > 0 && (
                            <span className="text-[11px] text-amber-600 dark:text-amber-400 font-semibold">
                              {bulkPreview.skippedCount} linha(s) ignorada(s)/duplicada(s)
                            </span>
                          )}
                        </div>

                        {bulkPreview.machines.length > 0 && (
                          <div className="max-h-40 overflow-y-auto divide-y divide-slate-200/70 dark:divide-white/5 text-xs">
                            {bulkPreview.machines.map((pm) => (
                              <div
                                key={pm.rustdeskId}
                                className="py-1.5 flex items-center justify-between gap-2"
                              >
                                <div className="min-w-0 flex items-center gap-2">
                                  <span className="font-semibold text-slate-900 dark:text-white truncate">
                                    {pm.name}
                                  </span>
                                  <span className="px-1.5 py-0.5 rounded bg-indigo-500/10 text-indigo-600 dark:text-indigo-300 text-[10px] font-bold">
                                    {pm.groupName}
                                  </span>
                                </div>
                                <div className="flex items-center gap-2 shrink-0 font-mono text-[11px] text-slate-600 dark:text-cyan-300">
                                  <span>{formatRustDeskId(pm.rustdeskId)}</span>
                                  {pm.unattendedPassword && (
                                    <KeyRound size={11} className="text-emerald-500" />
                                  )}
                                </div>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    )}

                    {bulkFeedbackError && (
                      <div className="rounded-xl bg-rose-500/10 border border-rose-500/30 p-3 text-xs text-rose-700 dark:text-rose-200">
                        {bulkFeedbackError}
                      </div>
                    )}

                    <div className="pt-2 flex items-center justify-end gap-2.5">
                      <button
                        type="button"
                        onClick={() => setIsManageModalOpen(false)}
                        className="px-4 py-2.5 rounded-xl bg-slate-100 dark:bg-white/5 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer"
                      >
                        Cancelar
                      </button>
                      <button
                        type="button"
                        disabled={isSavingMachines || bulkPreview.machines.length === 0}
                        onClick={handleRunBulkAutomation}
                        className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white text-xs font-bold shadow-lg shadow-indigo-600/25 transition-all active:scale-95 cursor-pointer"
                      >
                        <Zap size={14} />
                        {isSavingMachines
                          ? 'Salvando Grupo...'
                          : `Salvar ${bulkPreview.machines.length} Máquina(s) em ${activeCompanyName}`}
                      </button>
                    </div>
                  </div>
                )}

                {manageTab === 'single' && (
                  <form onSubmit={handleSaveSingleMachine} className="space-y-4">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                      <div>
                        <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">
                          Nome do Computador *
                        </label>
                        <input
                          type="text"
                          required
                          value={singleForm.name}
                          onChange={(e) => setSingleForm({ ...singleForm, name: e.target.value })}
                          placeholder="Ex: Caixa 01 - Frente / Servidor X-Point"
                          className="w-full rounded-xl bg-slate-100 dark:bg-[#0d141a] border border-slate-200 dark:border-white/10 px-3.5 py-2.5 text-xs text-slate-900 dark:text-white outline-none focus:border-indigo-500"
                        />
                      </div>

                      <div>
                        <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">
                          ID RustDesk *
                        </label>
                        <input
                          type="text"
                          required
                          value={singleForm.rustdeskId}
                          onChange={(e) =>
                            setSingleForm({ ...singleForm, rustdeskId: e.target.value })
                          }
                          placeholder="Ex: 123 456 789"
                          className="w-full rounded-xl bg-slate-100 dark:bg-[#0d141a] border border-slate-200 dark:border-white/10 px-3.5 py-2.5 text-xs font-mono text-slate-900 dark:text-cyan-300 outline-none focus:border-indigo-500"
                        />
                        {singleForm.rustdeskId && normalizeRustDeskId(singleForm.rustdeskId) && (
                          <span className="text-[10.5px] text-emerald-600 dark:text-emerald-400 font-medium mt-0.5 block">
                            ✓ ID válido: {formatRustDeskId(singleForm.rustdeskId)}
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                      <div>
                        <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">
                          Setor / Subgrupo na Empresa
                        </label>
                        <input
                          type="text"
                          value={singleForm.groupName || ''}
                          onChange={(e) =>
                            setSingleForm({ ...singleForm, groupName: e.target.value })
                          }
                          placeholder="Ex: Frente de Caixa / PDV"
                          className="w-full rounded-xl bg-slate-100 dark:bg-[#0d141a] border border-slate-200 dark:border-white/10 px-3.5 py-2.5 text-xs text-slate-900 dark:text-white outline-none focus:border-indigo-500"
                        />
                        <div className="flex flex-wrap gap-1 mt-1.5">
                          {QUICK_GROUP_SUGGESTIONS.map((sug) => (
                            <button
                              key={sug}
                              type="button"
                              onClick={() => setSingleForm({ ...singleForm, groupName: sug })}
                              className="px-2 py-0.5 rounded-md bg-slate-100 hover:bg-indigo-500/15 dark:bg-white/5 text-[10px] font-semibold text-slate-600 dark:text-slate-300 cursor-pointer"
                            >
                              {sug}
                            </button>
                          ))}
                        </div>
                      </div>

                      <div>
                        <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">
                          Tipo de Equipamento
                        </label>
                        <select
                          value={singleForm.machineRole || 'desktop'}
                          onChange={(e) =>
                            setSingleForm({
                              ...singleForm,
                              machineRole: e.target.value as CompanyRemoteMachineRole,
                            })
                          }
                          className="w-full rounded-xl bg-slate-100 dark:bg-[#0d141a] border border-slate-200 dark:border-white/10 px-3.5 py-2.5 text-xs text-slate-900 dark:text-white outline-none focus:border-indigo-500"
                        >
                          <option value="pdv">Frente de Caixa / PDV / Totem</option>
                          <option value="server">Servidor / Concentrador</option>
                          <option value="desktop">Estação / Desktop</option>
                          <option value="notebook">Notebook / Móvel</option>
                        </select>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
                      <div>
                        <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">
                          Senha Autônoma (Opcional)
                        </label>
                        <div className="relative">
                          <input
                            type={showSinglePassword ? 'text' : 'password'}
                            value={singleForm.unattendedPassword || ''}
                            onChange={(e) =>
                              setSingleForm({
                                ...singleForm,
                                unattendedPassword: e.target.value,
                              })
                            }
                            placeholder="Conexão direta 1-clique"
                            className="w-full rounded-xl bg-slate-100 dark:bg-[#0d141a] border border-slate-200 dark:border-white/10 pl-3.5 pr-9 py-2.5 text-xs text-slate-900 dark:text-white outline-none focus:border-indigo-500"
                          />
                          <button
                            type="button"
                            onClick={() => setShowSinglePassword(!showSinglePassword)}
                            className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 dark:hover:text-white cursor-pointer"
                          >
                            {showSinglePassword ? <EyeOff size={14} /> : <Eye size={14} />}
                          </button>
                        </div>
                      </div>

                      <div>
                        <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">
                          Hostname Windows/Linux
                        </label>
                        <input
                          type="text"
                          value={singleForm.hostname || ''}
                          onChange={(e) =>
                            setSingleForm({ ...singleForm, hostname: e.target.value })
                          }
                          placeholder="Ex: WIN-PDV-01"
                          className="w-full rounded-xl bg-slate-100 dark:bg-[#0d141a] border border-slate-200 dark:border-white/10 px-3.5 py-2.5 text-xs font-mono text-slate-900 dark:text-white outline-none focus:border-indigo-500"
                        />
                      </div>

                      <div>
                        <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">
                          IP na Rede Local
                        </label>
                        <input
                          type="text"
                          value={singleForm.localIp || ''}
                          onChange={(e) =>
                            setSingleForm({ ...singleForm, localIp: e.target.value })
                          }
                          placeholder="Ex: 192.168.1.50"
                          className="w-full rounded-xl bg-slate-100 dark:bg-[#0d141a] border border-slate-200 dark:border-white/10 px-3.5 py-2.5 text-xs font-mono text-slate-900 dark:text-white outline-none focus:border-indigo-500"
                        />
                      </div>
                    </div>

                    <div>
                      <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">
                        Observações Operacionais (Opcional)
                      </label>
                      <input
                        type="text"
                        value={singleForm.notes || ''}
                        onChange={(e) => setSingleForm({ ...singleForm, notes: e.target.value })}
                        placeholder="Ex: Impressora térmica USB / Caixa principal turno noite"
                        className="w-full rounded-xl bg-slate-100 dark:bg-[#0d141a] border border-slate-200 dark:border-white/10 px-3.5 py-2.5 text-xs text-slate-900 dark:text-white outline-none focus:border-indigo-500"
                      />
                    </div>

                    {singleFormError && (
                      <div className="rounded-xl bg-rose-500/10 border border-rose-500/30 p-3 text-xs text-rose-700 dark:text-rose-200">
                        {singleFormError}
                      </div>
                    )}

                    <div className="pt-2 flex items-center justify-end gap-2.5">
                      <button
                        type="button"
                        onClick={() => setIsManageModalOpen(false)}
                        className="px-4 py-2.5 rounded-xl bg-slate-100 dark:bg-white/5 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer"
                      >
                        Cancelar
                      </button>
                      <button
                        type="submit"
                        disabled={isSavingMachines}
                        className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-xs font-bold shadow-lg shadow-emerald-600/25 transition-all active:scale-95 cursor-pointer"
                      >
                        <CheckCircle2 size={14} />
                        {isSavingMachines
                          ? 'Salvando...'
                          : editingMachineId
                          ? 'Salvar Alterações'
                          : `Vincular à Empresa ${activeCompanyName}`}
                      </button>
                    </div>
                  </form>
                )}

                {manageTab === 'governance' && (
                  <form onSubmit={handleSaveGovernance} className="space-y-4">
                    <div>
                      <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">
                        Nome de Identificação do Grupo da Empresa
                      </label>
                      <input
                        type="text"
                        value={govGroupLabel}
                        onChange={(e) => setGovGroupLabel(e.target.value)}
                        placeholder={`Grupo ${activeCompanyName}`}
                        className="w-full rounded-xl bg-slate-100 dark:bg-[#0d141a] border border-slate-200 dark:border-white/10 px-3.5 py-2.5 text-xs text-slate-900 dark:text-white outline-none focus:border-indigo-500"
                      />
                    </div>

                    <div>
                      <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">
                        Servidor RustDesk Utilizado pelas Máquinas deste Grupo
                      </label>
                      <select
                        value={govRelayMode}
                        onChange={(e) =>
                          setGovRelayMode(
                            e.target.value as 'xpoint_relay' | 'public' | 'custom'
                          )
                        }
                        className="w-full rounded-xl bg-slate-100 dark:bg-[#0d141a] border border-slate-200 dark:border-white/10 px-3.5 py-2.5 text-xs text-slate-900 dark:text-white outline-none focus:border-indigo-500"
                      >
                        <option value="xpoint_relay">
                          Servidor Oficial X-Point Relay ({DEFAULT_XPOINT_RUSTDESK_HOST})
                        </option>
                        <option value="public">Rede Pública Padrão do RustDesk</option>
                        <option value="custom">Servidor RustDesk Próprio / Dedicado</option>
                      </select>
                    </div>

                    {govRelayMode === 'custom' && (
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                        <div>
                          <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">
                            Host ID/Relay (IP:Porta)
                          </label>
                          <input
                            type="text"
                            value={govRelayHost}
                            onChange={(e) => setGovRelayHost(e.target.value)}
                            placeholder="ex: rustdesk.suaempresa.com.br:21116"
                            className="w-full rounded-xl bg-slate-100 dark:bg-[#0d141a] border border-slate-200 dark:border-white/10 px-3.5 py-2.5 text-xs font-mono text-slate-900 dark:text-white outline-none focus:border-indigo-500"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">
                            Chave Pública (Key)
                          </label>
                          <input
                            type="text"
                            value={govRelayKey}
                            onChange={(e) => setGovRelayKey(e.target.value)}
                            placeholder="Chave pública do hbbs"
                            className="w-full rounded-xl bg-slate-100 dark:bg-[#0d141a] border border-slate-200 dark:border-white/10 px-3.5 py-2.5 text-xs font-mono text-slate-900 dark:text-white outline-none focus:border-indigo-500"
                          />
                        </div>
                      </div>
                    )}

                    <label className="flex items-start gap-3 p-3.5 rounded-2xl bg-slate-100/80 dark:bg-[#0d141a] border border-slate-200 dark:border-white/10 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={govAllowCompanyAdmin}
                        onChange={(e) => setGovAllowCompanyAdmin(e.target.checked)}
                        className="mt-0.5 h-4 w-4 accent-indigo-600 rounded"
                      />
                      <div className="text-xs">
                        <div className="font-bold text-slate-900 dark:text-white">
                          Permitir que gestores/admins de {activeCompanyName} gerenciem o grupo
                        </div>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                          Se desmarcado, somente o Super Administrador do SaaS poderá adicionar ou
                          remover máquinas, mantendo o grupo 100% somente-leitura para a empresa.
                        </p>
                      </div>
                    </label>

                    <div className="pt-2 flex items-center justify-end gap-2.5">
                      <button
                        type="button"
                        onClick={() => setIsManageModalOpen(false)}
                        className="px-4 py-2.5 rounded-xl bg-slate-100 dark:bg-white/5 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer"
                      >
                        Cancelar
                      </button>
                      <button
                        type="submit"
                        disabled={isSavingMachines}
                        className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white text-xs font-bold shadow-lg shadow-indigo-600/25 transition-all active:scale-95 cursor-pointer"
                      >
                        <CheckCircle2 size={14} />
                        Salvar Governança do Grupo
                      </button>
                    </div>
                  </form>
                )}
              </div>
            </div>
          </div>
        )}
      </aside>
    </>
  );
}

export default XPointRemoteSidePanel;
