import React, { useState, useEffect, useMemo } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { 
  Inbox, 
  MessageCircle, 
  CheckSquare,
  Clock, 
  Users, 
  Tag, 
  LayoutDashboard, 
  Contact, 
  BarChart3, 
  Megaphone, 
  BookOpen, 
  Settings, 
  ChevronDown,
  ChevronRight,
  Briefcase,
  History,
  Bot,
  Info,
  ShieldCheck,
  MoreVertical,
  RefreshCw,
  ScrollText,
  MessageSquareReply,
  User,
  UserSquare2,
  Repeat,
  CalendarDays,
  Receipt,
  Umbrella,
  Sliders,
  Puzzle,
  Smartphone,
  Edit2,
  Plus,
  CheckCircle2,
  LogOut,
  X,
  QrCode,
  ClipboardList,
  Target,
  Bell,
  BellOff,
  Building2,
  Ticket,
  Monitor,
  Play,
  BrainCircuit,
  Scale,
  AlertTriangle
} from 'lucide-react';
import { cn } from '../lib/utils';
import { useChatStore, hasUserAccessToInstance, instanceCache } from '../store/chatStore';
import { useXPointRemoteBridge, useXPointRemoteStore } from '../hooks/useXPointRemoteBridge';
import { resolveRemoteAccessEnabled } from '../utils/remoteAccess.mjs';
import {
  mergeAndSortWorkspaces,
  normalizeAllowedCompanyIds,
  normalizeEmailValue,
  resolveStrictlyAuthorizedCompanyIds
} from '../utils/workspaceSwitcher.mjs';
import {
  readCachedGlobalAiState,
  writeCachedGlobalAiState,
  resolveHydratedGlobalAiState
} from '../utils/globalAiPersistence.mjs';
import {
  haveInstanceListsChanged,
  haveInstanceVisualFieldsChanged,
  haveTenantFieldsChanged,
  shouldFetchTenantOnAuthEvent
} from '../utils/realtimeEditStability.mjs';
import { filterInstancesForActiveTenant } from '../utils/tenantChatIsolation.mjs';
import { supabase, masterSupabase, formatDetailedSupabaseError } from '../services/supabase';
import { createPortal } from 'react-dom';
import { WorkspaceSwitcherPopover } from './WorkspaceSwitcherPopover';
import { getLocalNotificationPrefs, fetchUserInboxNotificationPreferences, toggleInboxNotification } from '../services/notificationPreferences';
import {
  RBAC_UPDATED_EVENT,
  clearActiveRbacSession,
  readActiveRbacSession,
  refreshCurrentUserRbacContext,
  type ActiveRbacSession
} from '../services/rbacService';
import {
  hasModulePermission,
  isMasterPlatformAdmin,
  resolveEffectivePermissions
} from '../utils/rbacEngine.mjs';
import type { RbacBadgeColor } from '../types/rbac';

import { formatPhoneNumber } from '../utils/format';
import KanbanBoardCreator from './KanbanBoardCreator';
import { AgentSettingsModal } from './AgentSettingsModal';
import { CreateInboxModal } from './modals/CreateInboxModal';
import { ManageGroupsModal } from './modals/ManageGroupsModal';
import { AiDiagnosticsModal } from './modals/AiDiagnosticsModal';
import { AiPeriodNoticeModal } from './modals/AiPeriodNoticeModal';
import { InboxDeepAnalysisModal } from './modals/InboxDeepAnalysisModal';
import {
  evaluateAiPeriodNotice,
  formatPeriodNoticeReturnLabel
} from '../utils/aiPeriodNotice';

const SidebarContext = React.createContext<{ onClose?: () => void }>({});

export function MainSidebar({ onClose }: { onClose?: () => void }) {
  const navigate = useNavigate();
  const location = useLocation();
  const isAppEmbedded = location.pathname.startsWith('/apps/');
  const theme = useChatStore(state => state.theme);
  const {
    isRemoteAccessEnabled: isRemoteAccessEnabledBridge,
    isOpen: isRemoteDrawerOpen,
    toggleDrawer: toggleRemoteDrawer,
    companyMachines: remoteCompanyMachines,
  } = useXPointRemoteBridge();
  const tenantInfo = useChatStore(state => state.tenantInfo);
  const tenantIdFromStore = tenantInfo?.id;
  const tenantId = tenantIdFromStore || (typeof window !== 'undefined' ? (localStorage.getItem('current_tenant_id') || sessionStorage.getItem('current_tenant_id')) : null);
  const currentUserEmail = typeof window !== 'undefined' ? (localStorage.getItem('current_user_email') || sessionStorage.getItem('current_user_email')) : null;
  const currentUserRole = typeof window !== 'undefined' ? (localStorage.getItem('current_user_role') || sessionStorage.getItem('current_user_role') || 'agent') : 'agent';
  const currentUserId = (typeof window !== 'undefined' ? (localStorage.getItem('current_user_id') || sessionStorage.getItem('current_user_id') || currentUserEmail || '') : '') as string;
  const [rbacSession, setRbacSession] = useState<ActiveRbacSession | null>(() => readActiveRbacSession());

  useEffect(() => {
    const syncRbacSession = () => {
      setRbacSession(readActiveRbacSession());
    };
    syncRbacSession();
    window.addEventListener(RBAC_UPDATED_EVENT, syncRbacSession as EventListener);
    window.addEventListener('storage', syncRbacSession);
    return () => {
      window.removeEventListener(RBAC_UPDATED_EVENT, syncRbacSession as EventListener);
      window.removeEventListener('storage', syncRbacSession);
    };
  }, [tenantId, currentUserEmail, currentUserRole]);

  const isMasterAdmin = useMemo(
    () => Boolean(rbacSession?.isMasterAdmin) || isMasterPlatformAdmin(currentUserEmail, currentUserRole),
    [rbacSession?.isMasterAdmin, currentUserEmail, currentUserRole]
  );

  const effectivePermissions = useMemo(() => {
    if (
      rbacSession?.permissions &&
      (!rbacSession.tenantId || !tenantId || rbacSession.tenantId === tenantId)
    ) {
      return rbacSession.permissions;
    }
    return resolveEffectivePermissions({
      legacyRole: currentUserRole,
      isMasterAdmin,
      isCompanyOwner: Boolean(rbacSession?.isCompanyOwner)
    });
  }, [rbacSession, tenantId, currentUserRole, isMasterAdmin]);

  const canControlAi = useMemo(
    () =>
      hasModulePermission(effectivePermissions, 'chat', 'control_ai') ||
      hasModulePermission(effectivePermissions, 'automation_ai', 'create_edit'),
    [effectivePermissions]
  );
  const canViewChat = useMemo(() => hasModulePermission(effectivePermissions, 'chat', 'view'), [effectivePermissions]);
  const canEditChatLabels = useMemo(() => hasModulePermission(effectivePermissions, 'chat', 'create_edit'), [effectivePermissions]);
  const canViewContacts = useMemo(() => hasModulePermission(effectivePermissions, 'contacts', 'view'), [effectivePermissions]);
  const canViewCrm = useMemo(() => hasModulePermission(effectivePermissions, 'crm', 'view'), [effectivePermissions]);
  const canCreateEditCrm = useMemo(() => hasModulePermission(effectivePermissions, 'crm', 'create_edit'), [effectivePermissions]);
  const canViewChecklists = useMemo(() => hasModulePermission(effectivePermissions, 'checklists', 'view'), [effectivePermissions]);
  const canEditChecklists = useMemo(() => hasModulePermission(effectivePermissions, 'checklists', 'create_edit'), [effectivePermissions]);
  const canViewHr = useMemo(() => hasModulePermission(effectivePermissions, 'hr', 'view'), [effectivePermissions]);
  const canViewSensitiveHr = useMemo(() => hasModulePermission(effectivePermissions, 'hr', 'export_sensitive'), [effectivePermissions]);
  const canViewVouchers = useMemo(() => hasModulePermission(effectivePermissions, 'vouchers', 'view'), [effectivePermissions]);
  const canViewCashBi = useMemo(() => hasModulePermission(effectivePermissions, 'cash_bi', 'view'), [effectivePermissions]);
  const canViewAutomationAi = useMemo(() => hasModulePermission(effectivePermissions, 'automation_ai', 'view'), [effectivePermissions]);
  const canViewInstances = useMemo(() => hasModulePermission(effectivePermissions, 'instances', 'view'), [effectivePermissions]);
  const canManageInstances = useMemo(
    () =>
      hasModulePermission(effectivePermissions, 'instances', 'create_edit') ||
      hasModulePermission(effectivePermissions, 'instances', 'delete_manage'),
    [effectivePermissions]
  );
  const canViewUsersRbac = useMemo(() => hasModulePermission(effectivePermissions, 'users_rbac', 'view'), [effectivePermissions]);
  const canViewAuditLogs = useMemo(() => hasModulePermission(effectivePermissions, 'audit_logs', 'view'), [effectivePermissions]);
  const canViewLabelsOrCanned = canViewChat || canViewAutomationAi;
  const reopenedTicketToast = useChatStore(state => state.reopenedTicketToast);
  const setReopenedTicketToast = useChatStore(state => state.setReopenedTicketToast);
  const [isCreateInboxModalOpen, setIsCreateInboxModalOpen] = useState(false);
  const [manageGroupsTarget, setManageGroupsTarget] = useState<{ id: string; name: string } | null>(null);
  const isChecklistOperationalRoute =
    location.pathname.startsWith('/checklist/') &&
    !location.pathname.startsWith('/checklist/rh') &&
    !location.pathname.startsWith('/checklist/escala');
  const isRhRoute = location.pathname.startsWith('/rh');

  const [expandedSections, setExpandedSections] = useState<Record<string, boolean>>(() => {
    const defaults: Record<string, boolean> = {
      conversations: true,
      crm: false,
      checklists: isChecklistOperationalRoute,
      rh: isRhRoute,
      vouchers: false,
      channels: true,
      labels: false,
      settings: false
    };
    const saved = localStorage.getItem('sidebar_expanded_sections_v2');
    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        if (parsed && typeof parsed === 'object') {
          const rest = { ...parsed };
          delete rest.apps;
          delete rest.appsDelivery;
          return {
            ...defaults,
            ...rest,
            ...(isChecklistOperationalRoute ? { checklists: true } : {}),
            ...(isRhRoute ? { rh: true } : {})
          };
        }
      } catch (e) {
        // ignore
      }
    }
    return defaults;
  });
  const [showWorkspaceMenu, setShowWorkspaceMenu] = useState(false);
  const [searchQuery] = useState('');
  const [isBoardCreatorOpen, setIsBoardCreatorOpen] = useState(false);

  const isSearch = searchQuery.trim().length > 0;
  const q = searchQuery.toLowerCase();
  const m = (text: string | null | undefined) => {
    if (!isSearch) return true;
    if (!text) return false;
    return text.toLowerCase().includes(q);
  };



  const toggleSection = (section: string) => {
    setExpandedSections(prev => {
      const next = { ...prev, [section]: !prev[section] };
      localStorage.setItem('sidebar_expanded_sections_v2', JSON.stringify(next));
      return next;
    });
  };

  useEffect(() => {
    if (isChecklistOperationalRoute || isRhRoute) {
      setExpandedSections(prev => {
        const shouldExpandChecklists = isChecklistOperationalRoute && !prev.checklists;
        const shouldExpandRh = isRhRoute && !prev.rh;
        if (!shouldExpandChecklists && !shouldExpandRh) return prev;
        const next = {
          ...prev,
          ...(shouldExpandChecklists ? { checklists: true } : {}),
          ...(shouldExpandRh ? { rh: true } : {})
        };
        localStorage.setItem('sidebar_expanded_sections_v2', JSON.stringify(next));
        return next;
      });
    }
  }, [isChecklistOperationalRoute, isRhRoute]);

  const handleLogout = (e?: React.MouseEvent) => {
    if (e && typeof e.stopPropagation === 'function') {
      e.stopPropagation();
    }

    // 1. Limpeza do Service Worker executada em background (não bloqueante)
    if ('serviceWorker' in navigator && 'PushManager' in window) {
      navigator.serviceWorker.ready.then(async (registration) => {
        try {
          const subscription = await registration.pushManager.getSubscription();
          if (subscription) {
            const endpoint = subscription.endpoint;
            await supabase.from('push_subscriptions').delete().eq('endpoint', endpoint);
            await subscription.unsubscribe();
          }
        } catch (pushErr) {
          console.error('Erro ao remover push subscription:', pushErr);
        }
      }).catch((err) => {
        console.error('Erro ao obter service worker:', err);
      });
    }

    // 2. Limpeza local da store (imediata)
    try {
      useChatStore.getState().clearStore();
      useXPointRemoteStore.getState().resetForTenantChange(null);
    } catch (storeErr) {
      console.error('Erro ao limpar chatStore:', storeErr);
    }

    // 3. Marca logout explícito e executa SignOut do Supabase em background
    try {
      sessionStorage.setItem('user_explicit_logout', 'true');
    } catch (_) {}

    supabase.auth.signOut().catch((authErr) => {
      console.error('Erro ao fazer signOut no Supabase:', authErr);
    });

    // 4. Limpeza de storage e redirecionamento instantâneo
    try {
      clearActiveRbacSession();
      localStorage.clear();
      sessionStorage.clear();
      navigate('/');
    } catch (navigateErr) {
      console.error('Erro ao redirecionar após logout:', navigateErr);
    }
  };
  const [localAgentName, setLocalAgentName] = useState<string>(
    typeof window !== 'undefined' ? (localStorage.getItem('current_user_name') || sessionStorage.getItem('current_user_name') || '') : ''
  );

  const storedName = typeof window !== 'undefined' ? (localStorage.getItem('current_user_name') || sessionStorage.getItem('current_user_name')) : null;
  const storeNameFallback = useChatStore(state => state.tenantInfo?.users?.find(u => u.user_id === state.currentUser?.id)?.full_name);
  const agentName = localAgentName || storedName || storeNameFallback || 'Agente';
  const agentInitial = agentName ? agentName.substring(0, 1).toUpperCase() : 'A';

  const activeChannelFilter = useChatStore(state => state.activeChannelFilter);
  const setActiveChannelFilter = useChatStore(state => state.setActiveChannelFilter);
  const connectedInstanceName = useChatStore(state => state.connectedInstanceName);
  const filterType = useChatStore(state => state.filterType);
  const setFilterType = useChatStore(state => state.setFilterType);
  const contacts = useChatStore(state => state.contacts);
  const agents = useChatStore(state => state.agents);
  const tenantLabels = useChatStore(state => state.tenantLabels);
  const instancesStatus = useChatStore(state => state.instancesStatus);
  const crmBoards = useChatStore(state => state.crmBoards) || [];
  const readCachedSidebarInstances = React.useCallback((tId: string | null) => {
    if (!tId || typeof window === 'undefined') return [];
    try {
      const raw = localStorage.getItem(`cached_sidebar_instances_${tId}`);
      const parsed = raw ? JSON.parse(raw) : null;
      return Array.isArray(parsed) ? filterInstancesForActiveTenant(parsed, tId) : [];
    } catch (_) {
      return [];
    }
  }, []);

  const [instances, setInstances] = useState<any[]>(() => readCachedSidebarInstances(tenantId));
  const instancesRef = React.useRef<any[]>([]);
  instancesRef.current = instances;
  const prevSidebarTenantIdRef = React.useRef<string | null>(tenantId || null);

  useEffect(() => {
    if (!tenantId) return;
    const cached = readCachedSidebarInstances(tenantId);
    if (prevSidebarTenantIdRef.current !== tenantId) {
      prevSidebarTenantIdRef.current = tenantId;
      setInstances(cached);
    } else if (cached.length > 0 && instancesRef.current.length === 0) {
      setInstances(cached);
    }
  }, [tenantId, readCachedSidebarInstances]);
  const userCompaniesRef = React.useRef<any[]>([]);
  const currentCompanyContextRef = React.useRef<any>(null);

  const currentAgent = agents.find(a => a.email && a.email.toLowerCase() === currentUserEmail?.toLowerCase());

  const isContactUnattended = React.useCallback((c: any) => {
    if (tenantId && c.tenant_id && c.tenant_id !== tenantId) return false;
    if (instances.length > 0) {
      const cInst = (c.id && c.id.includes('_') && c.id.split('_')[1] !== 'default') ? c.id.split('_')[1] : (c.instance_id || null);
      if (cInst && cInst !== 'default' && !instances.some(i => i.id === cInst || i.display_name === cInst)) {
        return false;
      }
    }
    if (c.is_blocked) return false;
    if (c.conv_status === 'resolved' || c.conv_status === 'closed' || c.status === 'resolved' || c.status === 'closed') {
      return false;
    }
    if (c.conv_status === 'snoozed' && c.snoozed_until && new Date(c.snoozed_until).getTime() > Date.now()) {
      return false;
    }

    const hasUnread = (Number(c.unread) > 0) || Boolean(c.isManuallyUnread);
    const isPending = c.conv_status === 'unassigned' || c.conv_status === 'pending' || c.status === 'unassigned' || c.status === 'pending';
    if (!hasUnread && !isPending) return false;

    if (c.messages && c.messages.length > 0) {
      const lastMsg = c.messages[c.messages.length - 1];
      if (lastMsg && (lastMsg.sender === 'human' || lastMsg.sender === 'agent' || lastMsg.sender === 'user') && Number(c.unread) <= 0 && !c.isManuallyUnread) {
        return false;
      }
    }
    return true;
  }, [tenantId, instances]);

  const myConversationsCount = React.useMemo(() => {
    if (!currentAgent) return 0;
    return contacts.filter(c => {
      if (tenantId && c.tenant_id && c.tenant_id !== tenantId) return false;
      if (instances.length > 0) {
        const cInst = (c.id && c.id.includes('_') && c.id.split('_')[1] !== 'default') ? c.id.split('_')[1] : (c.instance_id || null);
        if (cInst && cInst !== 'default' && !instances.some(i => i.id === cInst || i.display_name === cInst)) return false;
      }
      return c.assigned_to?.split(',').includes(currentAgent.id) && !c.is_blocked && !(c.conv_status === 'snoozed' && c.snoozed_until && new Date(c.snoozed_until).getTime() > Date.now()) && c.conv_status !== 'closed' && c.conv_status !== 'resolved';
    }).length;
  }, [contacts, currentAgent, tenantId, instances]);

  const unreadCountGlobal = React.useMemo(() => {
    return contacts.filter(isContactUnattended).length;
  }, [contacts, isContactUnattended]);

  const myTasksCount = React.useMemo(() => {
    return contacts.filter(c => {
      if (tenantId && c.tenant_id && c.tenant_id !== tenantId) return false;
      if (instances.length > 0) {
        const cInst = (c.id && c.id.includes('_') && c.id.split('_')[1] !== 'default') ? c.id.split('_')[1] : (c.instance_id || null);
        if (cInst && cInst !== 'default' && !instances.some(i => i.id === cInst || i.display_name === cInst)) return false;
      }
      return (c.crm_tasks && c.crm_tasks.some((t: any) => !t.completed && (!t.assigned_to || (currentAgent && t.assigned_to === currentAgent.id))));
    }).length;
  }, [contacts, currentAgent, tenantId, instances]);
  
  const [userCompanies, setUserCompanies] = useState<any[]>([]);
  const [isLoadingCompanies, setIsLoadingCompanies] = useState(false);
  const workspaceTriggerRef = React.useRef<HTMLDivElement>(null);
  const refreshCompaniesRef = React.useRef<((allowedOverride?: string[]) => Promise<any>) | null>(null);
  const [currentCompanyContext, setCurrentCompanyContext] = useState<any>(() => {
    if (typeof window === 'undefined') return null;
    const tid = localStorage.getItem('current_tenant_id') || sessionStorage.getItem('current_tenant_id');
    const tname = localStorage.getItem('current_tenant_name') || sessionStorage.getItem('current_tenant_name');
    if (tname && tname !== 'Carregando...') {
      return { id: tid, name: tname };
    }
    return null;
  });
  userCompaniesRef.current = userCompanies;
  currentCompanyContextRef.current = currentCompanyContext;
  const isRemoteAccessEnabled =
    isRemoteAccessEnabledBridge || resolveRemoteAccessEnabled(tenantInfo, currentCompanyContext);
  const globalAiEnabled = useChatStore(state => state.globalAiEnabled);
  const setGlobalAiEnabled = useChatStore(state => state.setGlobalAiEnabled);
  const globalAiAuditInfo = useChatStore(state => state.globalAiAuditInfo);
  const setGlobalAiAuditInfo = useChatStore(state => state.setGlobalAiAuditInfo);
  const [showAiPeriodNoticeModal, setShowAiPeriodNoticeModal] = useState(false);
  const [periodNoticeNowMs, setPeriodNoticeNowMs] = useState<number>(() => Date.now());

  useEffect(() => {
    const handleOpenPeriodNotice = () => {
      setPeriodNoticeNowMs(Date.now());
      setShowAiPeriodNoticeModal(true);
    };
    window.addEventListener('open-ai-period-notice-modal', handleOpenPeriodNotice);
    return () => {
      window.removeEventListener('open-ai-period-notice-modal', handleOpenPeriodNotice);
    };
  }, []);

  useEffect(() => {
    const refreshClock = () => setPeriodNoticeNowMs(Date.now());
    const interval = window.setInterval(refreshClock, 30_000);
    window.addEventListener('focus', refreshClock);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener('focus', refreshClock);
    };
  }, []);

  const periodNoticeEval = useMemo(
    () =>
      evaluateAiPeriodNotice(
        tenantInfo?.settings?.ai_period_notice ?? currentCompanyContext?.settings?.ai_period_notice,
        periodNoticeNowMs
      ),
    [
      tenantInfo?.settings?.ai_period_notice,
      currentCompanyContext?.settings?.ai_period_notice,
      periodNoticeNowMs
    ]
  );
  const toggleGlobalAi = useChatStore(state => state.toggleGlobalAi);
  const toggleInboxAi = useChatStore(state => state.toggleInboxAi);
  const clearInboxSandboxFilter = useChatStore(state => state.clearInboxSandboxFilter);
  const inboxAiOverrides: Record<string, boolean> = useMemo(() => {
    const raw = tenantInfo?.settings?.inbox_ai_overrides;
    return raw && typeof raw === 'object' ? raw : {};
  }, [tenantInfo?.settings?.inbox_ai_overrides]);

  const isInboxAiActive = React.useCallback((instId: string) => {
    if (typeof inboxAiOverrides[instId] === 'boolean') {
      return inboxAiOverrides[instId];
    }
    return Boolean(globalAiEnabled);
  }, [inboxAiOverrides, globalAiEnabled]);

  useEffect(() => {
    const handleInboxUpdated = (e: Event) => {
      const detail = (e as CustomEvent)?.detail;
      if (!detail?.instanceId) return;
      setInstances(prev =>
        prev.map(inst =>
          inst.id === detail.instanceId ? { ...inst, settings: detail.settings } : inst
        )
      );
    };
    window.addEventListener('inbox-settings-updated', handleInboxUpdated);
    return () => window.removeEventListener('inbox-settings-updated', handleInboxUpdated);
  }, []);
  const isAiValidating = useChatStore(state => state.isAiValidating);
  const showAiDiagnosticsModal = useChatStore(state => state.showAiDiagnosticsModal);
  const setShowAiDiagnosticsModal = useChatStore(state => state.setShowAiDiagnosticsModal);
  const aiDiagnosticsReport = useChatStore(state => state.aiDiagnosticsReport);
  const runAiDiagnostics = useChatStore(state => state.runAiDiagnostics);
  const [instanceContextMenu, setInstanceContextMenu] = useState<{ id: string, name: string, status?: string, x: number, y: number } | null>(null);
  const [deepAnalysisTarget, setDeepAnalysisTarget] = useState<{ id: string, name: string } | null>(null);
  const [myConversationsMenu, setMyConversationsMenu] = useState<{ x: number, y: number } | null>(null);
  const [isAgentSettingsOpen, setIsAgentSettingsOpen] = useState(false);
  const [agentSettingsTab, setAgentSettingsTab] = useState<'profile' | 'notifications'>('profile');
  const [isChannelsCollapsed, setIsChannelsCollapsed] = useState(() => {
    if (typeof window !== 'undefined') {
      return localStorage.getItem('chatboot_sidebar_sidebar_collapsed') === 'true';
    }
    return false;
  });

  const toggleChannelsCollapse = (e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    const newVal = !isChannelsCollapsed;
    setIsChannelsCollapsed(newVal);
    if (typeof window !== 'undefined') {
      localStorage.setItem('chatboot_sidebar_sidebar_collapsed', String(newVal));
    }
  };

  const [notifPrefs, setNotifPrefs] = useState<Record<string, any>>(getLocalNotificationPrefs());
  const [showAiAuditModal, setShowAiAuditModal] = useState(false);

  const auditDataFormatted = useMemo(() => {
    const activeOverrideCount = Object.values(inboxAiOverrides).filter(v => v === true).length;
    const overrideSuffix = !globalAiEnabled && activeOverrideCount > 0
      ? ` • ${activeOverrideCount} caixa(s) ON`
      : '';

    if (globalAiAuditInfo?.updated_by && globalAiAuditInfo?.updated_at) {
      try {
        const d = new Date(globalAiAuditInfo.updated_at);
        const day = String(d.getDate()).padStart(2, '0');
        const month = String(d.getMonth() + 1).padStart(2, '0');
        const year = d.getFullYear();
        const hours = String(d.getHours()).padStart(2, '0');
        const mins = String(d.getMinutes()).padStart(2, '0');
        
        const rawName = globalAiAuditInfo.updated_by.trim();
        const firstName = rawName.split(' ')[0] || rawName;

        return {
          compact: `${globalAiEnabled ? 'Ativo' : 'Inativo'}: ${firstName} • ${day}/${month} ${hours}:${mins}${overrideSuffix}`,
          fullText: `${globalAiEnabled ? 'Ativo' : 'Inativo'} por ${rawName} em ${day}/${month}/${year} às ${hours}:${mins}h${overrideSuffix}`,
          operator: rawName,
          date: `${day}/${month}/${year}`,
          time: `${hours}:${mins}h`,
          hasAudit: true
        };
      } catch (e) {}
    }
    return {
      compact: `${globalAiEnabled ? 'Robô I.A Ativo' : 'Robô I.A Inativo'}${overrideSuffix}`,
      fullText: `${globalAiEnabled ? 'Robô I.A Ativo' : 'Robô I.A Inativo'}${overrideSuffix}`,
      operator: 'Configuração Padrão',
      date: '-',
      time: '-',
      hasAudit: false
    };
  }, [globalAiAuditInfo, globalAiEnabled, inboxAiOverrides]);

  useEffect(() => {
    const timer = setTimeout(() => {
      onClose?.();
    }, 0);
    return () => clearTimeout(timer);
  }, [location.pathname, onClose]);

  useEffect(() => {
    if (tenantId) {
      useChatStore.getState().fetchCrmBoards();
      if (currentUserId) {
        fetchUserInboxNotificationPreferences(tenantId, currentUserId).then(map => {
          setNotifPrefs(map);
        });
      }
    }
  }, [tenantId, currentUserId]);


  useEffect(() => {
    if (!tenantId) return;

    const getActiveStorage = () => {
      if (typeof window === 'undefined') return null;
      return sessionStorage.getItem('current_user_email') ? sessionStorage : localStorage;
    };

    const fetchAgentPermissionsAndData = async () => {
       let { data: { session } } = await supabase.auth.getSession();
       if (!session) {
         try {
           const { data: refreshData } = await supabase.auth.refreshSession();
           session = refreshData?.session || null;
         } catch (_) {}
       }
       if (!session) {
         const storage = getActiveStorage();
         const hasSavedUser = storage && Boolean(storage.getItem('current_user_email') || storage.getItem('current_tenant_id'));
         if (!hasSavedUser) {
           console.warn("[MainSidebar] No session found on mount. Redirecting to login...");
           window.location.href = '/';
           return;
         }
       }

       const storage = getActiveStorage();
       const userRole = storage ? storage.getItem('current_user_role') : null;
       const userEmail = storage ? storage.getItem('current_user_email') : null;
       
       if (storage && session?.user?.id && !storage.getItem('current_user_id')) {
          storage.setItem('current_user_id', session.user.id);
       }

       let resolvedAllowedCompanies: string[] = [];
       const resolvedEmail = normalizeEmailValue(userEmail || session?.user?.email);
       const sidebarDbClient = session ? supabase : masterSupabase;
       if (resolvedEmail && storage) {
           let { data: userData } = await sidebarDbClient
             .from('tenant_users')
             .select('tenant_id, full_name, allowed_companies, allowed_instances')
             .eq('tenant_id', tenantId)
             .ilike('email', resolvedEmail)
             .maybeSingle();

           if (!userData) {
             const { data: multiTenantUser } = await sidebarDbClient
               .from('tenant_users')
               .select('tenant_id, full_name, allowed_companies, allowed_instances')
               .ilike('email', resolvedEmail)
               .limit(1)
               .maybeSingle();
             if (
               multiTenantUser &&
               Array.isArray(multiTenantUser.allowed_companies) &&
               multiTenantUser.allowed_companies.includes(tenantId)
             ) {
               userData = multiTenantUser;
             }
           }
             
           if (userData) {
              resolvedAllowedCompanies = resolveStrictlyAuthorizedCompanyIds({
                activeTenantId: tenantId,
                userRole: userRole || currentUserRole,
                allowedFromUser: userData.allowed_companies,
                userPrimaryTenantId: userData.tenant_id
              });
              const isRonaldo = resolvedEmail === 'ronaldo.xpointsolucoes@gmail.com';
              storage.setItem('allowed_companies', JSON.stringify(resolvedAllowedCompanies));
              if (!isRonaldo) {
                 storage.setItem('allowed_instances', JSON.stringify(userData.allowed_instances || []));
              } else {
                 storage.removeItem('allowed_instances');
              }
              
              if (userData.full_name && userData.full_name !== storage.getItem('current_user_name')) {
                 storage.setItem('current_user_name', userData.full_name);
                 setLocalAgentName(userData.full_name);
              }
           }
       }
       
       const comp = await fetchCompanies(resolvedAllowedCompanies, session);
       await fetchInstances(comp, session);
    };

    const fetchInstances = async (compOverride?: any, sessionOverride?: any) => {
        try {
          const comp = compOverride || currentCompanyContext;
          const companyInstId = comp?.evolution_api_instance || null;
          const resolvedSession =
            sessionOverride !== undefined
              ? sessionOverride
              : (await supabase.auth.getSession().catch(() => ({ data: { session: null } })))?.data
                  ?.session || null;
          const instDbClient = resolvedSession ? supabase : masterSupabase;

          let query = instDbClient.from('whatsapp_instances')
            .select('id, display_name, status, color, phone_number, settings, tenant_id, ticket_mode, hide_ticket_modal, profile_picture_url, whatsapp_name, notification_sound');

          if (companyInstId) {
            query = query.or(`tenant_id.eq.${tenantId},id.eq.${companyInstId}`);
          } else {
            query = query.eq('tenant_id', tenantId);
          }
            
          let { data, error } = await query.order('created_at', { ascending: false });
            
          if (error) {
             const supaDiag = formatDetailedSupabaseError(error);
             if (!supaDiag.shouldSkip) {
               console.error(`Erro detalhado Supabase: ${supaDiag.formatted}`);
             } else if (supaDiag.formatted) {
               console.debug(`[MainSidebar] Aviso transitório Supabase ignorado: ${supaDiag.formatted}`);
             }
             return;
          }

          if (data && data.length > 0) {
            // Instâncias carregadas com sucesso de forma read-only (sem disparar mutations que ativam loop de Realtime)
          }

          if (data) {
             let finalData = filterInstancesForActiveTenant(data, tenantId, companyInstId);

             finalData = finalData.filter(d => {
               const settings = d.settings || {};
               const isApiOnly = settings.is_api_only === true;
               const isChatEnabled = settings.chat_enabled === true;
               const isBaseInstance = d.id === connectedInstanceName || d.display_name === connectedInstanceName;
               const isCompanyBound = d.id === companyInstId || d.tenant_id === tenantId;
               if (isApiOnly && !isChatEnabled && !isBaseInstance && !isCompanyBound) {
                 return false;
               }
               return true;
             });

             finalData = finalData.filter(d => hasUserAccessToInstance(d.id));

             if (haveInstanceListsChanged(instancesRef.current, finalData)) {
               setInstances(finalData);
             }
             if (tenantId && typeof window !== 'undefined') {
               try {
                 localStorage.setItem(`cached_sidebar_instances_${tenantId}`, JSON.stringify(finalData));
               } catch (_) {}
             }

             const { setInstanceStatus } = useChatStore.getState();
             finalData.forEach(inst => {
                setInstanceStatus(inst.id, inst.status);
             });

             const { activeChannelFilter, setActiveChannelFilter, fetchInitialData } = useChatStore.getState();
             if (!activeChannelFilter && finalData.length === 1) {
                 setActiveChannelFilter(finalData[0].id, finalData[0].display_name);
                 fetchInitialData();
             }
          }
        } catch (e) {
        console.error('Erro ao buscar canais:', e);
      }
    };

    const fetchCompanies = async (allowedOverride?: string[], sessionOverride?: any) => {
      if (userCompaniesRef.current.length === 0) {
        setIsLoadingCompanies(true);
      }
      try {
        const storage = getActiveStorage();
        const allowedCompsStr = storage ? storage.getItem('allowed_companies') : null;
        const allowedFromStorage = normalizeAllowedCompanyIds(allowedCompsStr);
        const allowedCompanies = allowedOverride && allowedOverride.length > 0
          ? allowedOverride
          : allowedFromStorage;

        if ((currentUserRole === 'agent' || currentUserRole === 'Agente') && allowedCompanies.length > 0 && !allowedCompanies.includes(tenantId)) {
          const newTenantId = allowedCompanies[0];
          if (storage) storage.setItem('current_tenant_id', newTenantId);
          window.location.reload();
          return null;
        }

        const liveSession =
          sessionOverride !== undefined
            ? sessionOverride
            : (await supabase.auth.getSession().catch(() => ({ data: { session: null } })))?.data
                ?.session || null;
        const compDbClient = liveSession ? supabase : masterSupabase;

        let currentCompany: any = null;
        const { data: currData, error: currentError } = await compDbClient
          .from('companies')
          .select('*')
          .eq('id', tenantId)
          .maybeSingle();

        if (currentError) {
          const supaDiag = formatDetailedSupabaseError(currentError);
          if (!supaDiag.shouldSkip) {
            console.error(`Erro detalhado Supabase: ${supaDiag.formatted}`);
          } else if (supaDiag.formatted) {
            console.debug(`[MainSidebar] Aviso transitório ao buscar empresa ignorado: ${supaDiag.formatted}`);
          }
        } else if (currData) {
          currentCompany = currData;
        }

        if (currentCompany) {
          const resolvedActiveAi = resolveHydratedGlobalAiState({
            dbCompany: currentCompany,
            cachedState: readCachedGlobalAiState(currentCompany.id)
          });
          writeCachedGlobalAiState(currentCompany.id, resolvedActiveAi);
          if (haveTenantFieldsChanged(currentCompanyContextRef.current, currentCompany)) {
            setCurrentCompanyContext(currentCompany);
          }
          useChatStore.setState((s) =>
            s.tenantInfo && s.tenantInfo.id === currentCompany.id && !s.tenantInfo.settings
              ? { tenantInfo: currentCompany as any }
              : {}
          );
          setGlobalAiEnabled(resolvedActiveAi.enabled);
          setGlobalAiAuditInfo(resolvedActiveAi.audit);
        } else if (tenantId) {
          const cachedActiveAi = readCachedGlobalAiState(tenantId);
          if (cachedActiveAi) {
            setGlobalAiEnabled(cachedActiveAi.enabled);
            setGlobalAiAuditInfo(cachedActiveAi.audit);
          }
        }

        // Busca estritamente restrita às empresas associadas ao usuário autenticado (nunca lista todas as empresas do SaaS)
        const verifiedEmail = normalizeEmailValue(liveSession?.user?.email || currentUserEmail);

        let userRecord: { tenant_id?: string | null; allowed_companies?: unknown; role?: string | null } | null = null;
        if (verifiedEmail) {
          const { data: tuRow } = await compDbClient
            .from('tenant_users')
            .select('tenant_id, allowed_companies, role')
            .eq('tenant_id', tenantId)
            .ilike('email', verifiedEmail)
            .maybeSingle();
          if (tuRow) {
            userRecord = tuRow;
          } else {
            const { data: tuMulti } = await compDbClient
              .from('tenant_users')
              .select('tenant_id, allowed_companies, role')
              .ilike('email', verifiedEmail)
              .limit(1)
              .maybeSingle();
            if (tuMulti) userRecord = tuMulti;
          }
        }

        const roleEffective = String(userRecord?.role || currentUserRole || 'agent').toLowerCase();
        const isRestrictedRole =
          roleEffective === 'agent' ||
          roleEffective === 'agente' ||
          roleEffective === 'operator' ||
          roleEffective === 'operador';

        let ownerCompanyIds: string[] = [];
        if (!isRestrictedRole && verifiedEmail) {
          const { data: ownedByEmail } = await compDbClient
            .from('companies')
            .select('id')
            .eq('email', verifiedEmail);
          if (Array.isArray(ownedByEmail)) {
            ownerCompanyIds = ownedByEmail.map(c => c.id).filter(Boolean);
          }
        }

        const authorizedIds = resolveStrictlyAuthorizedCompanyIds({
          activeTenantId: tenantId,
          userRole: roleEffective,
          allowedFromUser: userRecord?.allowed_companies ?? allowedCompanies,
          userPrimaryTenantId: userRecord?.tenant_id ?? null,
          ownerCompanyIds
        });

        let companiesData: any[] = [];
        if (authorizedIds.length > 0) {
          const { data: scopedRows, error: scopedErr } = await supabase
            .from('companies')
            .select('id, name, email, status, plan_id')
            .in('id', authorizedIds);

          if (!scopedErr && Array.isArray(scopedRows) && scopedRows.length > 0) {
            companiesData = scopedRows;
          }

          // Se o RLS bloqueou algum ID explicitamente autorizado em tenant_users.allowed_companies (ex: admin secundário da mesma conta ou JWT ainda hidratando)
          if (companiesData.length < authorizedIds.length && verifiedEmail && (userRecord || ownerCompanyIds.length > 0 || authorizedIds.includes(tenantId))) {
            const { data: authorizedExactRows } = await masterSupabase
              .from('companies')
              .select('id, name, email, status, plan_id, global_ai_enabled, settings, evolution_api_instance')
              .in('id', authorizedIds);
            if (Array.isArray(authorizedExactRows) && authorizedExactRows.length > 0) {
              companiesData = authorizedExactRows;
              if (!currentCompany && tenantId) {
                const recoveredActive = authorizedExactRows.find((c: any) => c.id === tenantId);
                if (recoveredActive) {
                  const resolvedRecovered = resolveHydratedGlobalAiState({
                    dbCompany: recoveredActive,
                    cachedState: readCachedGlobalAiState(tenantId)
                  });
                  writeCachedGlobalAiState(tenantId, resolvedRecovered);
                  setCurrentCompanyContext(recoveredActive);
                  useChatStore.setState((s) => ({
                    tenantInfo: s.tenantInfo?.id === recoveredActive.id ? s.tenantInfo : (recoveredActive as any),
                    connectedInstanceName: recoveredActive.evolution_api_instance || s.connectedInstanceName,
                    globalAiEnabled: resolvedRecovered.enabled,
                    globalAiAuditInfo: resolvedRecovered.audit
                  }));
                }
              }
            }
          }
        }

        const merged = mergeAndSortWorkspaces({
          companies: companiesData,
          activeTenantId: tenantId,
          activeCompanyFallback: currentCompany || tenantInfo || currentCompanyContext,
          userEmail: verifiedEmail || currentUserEmail
        });

        setUserCompanies(merged);
        return currentCompany;
      } catch (err) {
        console.error('Erro ao buscar empresas multi-tenant:', err);
        setUserCompanies((prev) =>
          prev.length > 0
            ? prev
            : mergeAndSortWorkspaces({
                companies: [],
                activeTenantId: tenantId,
                activeCompanyFallback: tenantInfo || currentCompanyContext,
                userEmail: currentUserEmail
              })
        );
        return null;
      } finally {
        setIsLoadingCompanies(false);
      }
    };

    refreshCompaniesRef.current = fetchCompanies;

    fetchAgentPermissionsAndData();

    const { data: authSub } = supabase.auth.onAuthStateChange((event) => {
      const storeTenantId = useChatStore.getState().tenantInfo?.id;
      const decision = shouldFetchTenantOnAuthEvent({
        event,
        storedTenantId: tenantId,
        currentStoreTenantId: storeTenantId,
        hasCompaniesLoaded: userCompaniesRef.current.length > 0 && Boolean(currentCompanyContextRef.current?.id)
      });
      if (decision.refetchCompanies) {
        fetchCompanies();
      }
    });
    const sidebarChannelName = `sidebar_instances_realtime_${tenantId}`;
    const existingSidebarChannel = supabase.getChannels().find(c => c.topic === `realtime:${sidebarChannelName}`);
    if (existingSidebarChannel) {
      supabase.removeChannel(existingSidebarChannel);
    }

    let debounceTimer: any = null;
    const debouncedFetchInstances = () => {
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        fetchInstances();
      }, 1500);
    };

    const channel = supabase.channel(sidebarChannelName)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'whatsapp_instances', filter: `tenant_id=eq.${tenantId}` }, (payload: any) => {
         if (payload?.eventType === 'UPDATE' && payload?.new) {
           const cachedInst = instancesRef.current.find((i: any) => i.id === payload.new.id) || null;
           if (
             !haveInstanceVisualFieldsChanged({
               eventType: 'UPDATE',
               oldRecord: payload.old,
               newRecord: payload.new,
               cachedRecord: cachedInst
             })
           ) {
             return; // Ignora batimentos de coração e leases rotineiros mesmo sem REPLICA IDENTITY FULL
           }
         }
         debouncedFetchInstances();
      })
      .subscribe();

    const userPermissionsChannelName = `user_permissions_realtime_${tenantId}`;
    const existingPermsChannel = supabase.getChannels().find(c => c.topic === `realtime:${userPermissionsChannelName}`);
    if (existingPermsChannel) {
      supabase.removeChannel(existingPermsChannel);
    }

    const permsChannel = supabase.channel(userPermissionsChannelName)
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'tenant_users', filter: `tenant_id=eq.${tenantId}` }, (payload) => {
         const storage = getActiveStorage();
         const userEmail = storage ? storage.getItem('current_user_email') : null;
         
         if (
           userEmail &&
           payload.new &&
           ((payload.new.email && payload.new.email.toLowerCase() === userEmail.toLowerCase()) ||
             (payload.new.google_email && payload.new.google_email.toLowerCase() === userEmail.toLowerCase()))
         ) {
             refreshCurrentUserRbacContext(tenantId).catch(() => {});
             const isRonaldo = userEmail.toLowerCase() === 'ronaldo.xpointsolucoes@gmail.com';
             if (isRonaldo) return;
             const newAllowedInstances = payload.new.allowed_instances || [];
             const newAllowedCompanies = payload.new.allowed_companies || [];
             
             // Compare with current values in storage
             const oldAllowedInstancesStr = storage.getItem('allowed_instances') || '[]';
             const oldAllowedCompaniesStr = storage.getItem('allowed_companies') || '[]';
             let oldAllowedInstances = [];
             let oldAllowedCompanies = [];
             try { oldAllowedInstances = JSON.parse(oldAllowedInstancesStr); } catch(e) {}
             try { oldAllowedCompanies = JSON.parse(oldAllowedCompaniesStr); } catch(e) {}
             
             const instancesChanged = JSON.stringify(newAllowedInstances.sort()) !== JSON.stringify(oldAllowedInstances.sort());
             const companiesChanged = JSON.stringify(newAllowedCompanies.sort()) !== JSON.stringify(oldAllowedCompanies.sort());
             
             if (instancesChanged || companiesChanged) {
                 storage.setItem('allowed_instances', JSON.stringify(newAllowedInstances));
                 storage.setItem('allowed_companies', JSON.stringify(newAllowedCompanies));
                 
                 // If currently selected channel filter is not allowed anymore, clear it
                 const activeFilter = localStorage.getItem('activeChannelFilter') || sessionStorage.getItem('activeChannelFilter');
                 if (activeFilter && newAllowedInstances.length > 0 && !newAllowedInstances.includes(activeFilter)) {
                     localStorage.removeItem('activeChannelFilter');
                     localStorage.removeItem('activeChannelName');
                     sessionStorage.removeItem('activeChannelFilter');
                     sessionStorage.removeItem('activeChannelName');
                 }
                 
                 // Force refresh to update CRM and sidebar UI in real-time
                 window.location.reload();
             }
         }
      })
      .subscribe();

    const companyChannel = supabase.channel(`public:companies:id=${tenantId}`)
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'companies', filter: `id=eq.${tenantId}` }, (payload) => {
          console.log("Realtime event for company received:", payload);
          if (payload.new) {
              if (haveTenantFieldsChanged(currentCompanyContextRef.current, payload.new)) {
                setCurrentCompanyContext(payload.new);
              }
              useChatStore.setState((s) => {
                if (!s.tenantInfo || s.tenantInfo.id !== payload.new.id) return {};
                const mergedTenant = { ...s.tenantInfo, ...(payload.new as any) };
                return haveTenantFieldsChanged(s.tenantInfo, mergedTenant)
                  ? { tenantInfo: mergedTenant }
                  : {};
              });
              const resolvedRealtimeAi = resolveHydratedGlobalAiState({
                dbCompany: payload.new,
                cachedState: readCachedGlobalAiState(tenantId)
              });
              writeCachedGlobalAiState(tenantId, resolvedRealtimeAi);
              if (typeof payload.new.global_ai_enabled !== 'undefined') {
                  setGlobalAiEnabled(resolvedRealtimeAi.enabled);
              }
              if (payload.new.settings?.global_ai_audit || resolvedRealtimeAi.audit) {
                  setGlobalAiAuditInfo(resolvedRealtimeAi.audit);
              }
          }
      })
      .subscribe();

    return () => {
      if (debounceTimer) clearTimeout(debounceTimer);
      authSub?.subscription?.unsubscribe();
      supabase.removeChannel(channel);
      supabase.removeChannel(permsChannel);
      supabase.removeChannel(companyChannel);
    };
  }, [tenantId]);

  const handleSwitchWorkspace = (company: any) => {
    setShowWorkspaceMenu(false);
    if (!company?.id || company.id === tenantId) return;
    
    // Higienização completa dos filtros de canal e estado do Acesso Remoto entre empresas
    localStorage.removeItem('activeChannelFilter');
    localStorage.removeItem('activeChannelName');
    localStorage.removeItem('selectedChannelFilters');
    sessionStorage.removeItem('activeChannelFilter');
    sessionStorage.removeItem('activeChannelName');
    sessionStorage.removeItem('selectedChannelFilters');
    localStorage.setItem('chat_filter_preference', 'all');

    try {
      clearActiveRbacSession();
      instanceCache.clear();
      useChatStore.getState().clearChannelFilters();
      useChatStore.setState({ contacts: [], rawInstances: [], activeChatId: null });
      useXPointRemoteStore.getState().resetForTenantChange(company.id);
    } catch (e) {}
    
    const keepLogged = localStorage.getItem('keep_logged') === 'true' || Boolean(localStorage.getItem('current_tenant_id'));
    if (keepLogged) {
      localStorage.setItem('current_tenant_id', company.id);
      localStorage.setItem('current_tenant_name', company.name);
      if (sessionStorage.getItem('current_tenant_id')) {
        sessionStorage.setItem('current_tenant_id', company.id);
        sessionStorage.setItem('current_tenant_name', company.name);
      }
    } else {
      sessionStorage.setItem('current_tenant_id', company.id);
      sessionStorage.setItem('current_tenant_name', company.name);
      localStorage.removeItem('current_tenant_id');
      localStorage.removeItem('current_tenant_name');
    }
    
    window.location.reload();
  };

  const handleToggleGlobalAi = () => {
    if (!canControlAi) return;
    toggleGlobalAi();
  };

  const canOpenWorkspaceSwitcher = userCompanies.length > 1 || isMasterAdmin;

  return (
    <SidebarContext.Provider value={{ onClose }}>
      <div 
        className={cn(
          "h-full bg-[#f0f2f5] dark:bg-[#111b21] flex flex-col text-[#54656f] dark:text-[#d1d7db] font-sans text-sm border-r border-gray-250/85 dark:border-[#2a3942] z-50 shrink-0 shadow-lg relative transition-all duration-300 group/sidebar",
          isAppEmbedded ? "w-[68px] hover:w-[260px] is-minimized" : "w-[260px]"
        )}
      >
      
      {/* Workspace Header Premium */}
      <div 
        ref={workspaceTriggerRef}
        role="button"
        tabIndex={0}
        aria-haspopup="dialog"
        aria-expanded={showWorkspaceMenu}
        className={cn(
          "h-16 flex items-center px-3.5 border-b border-gray-250/60 dark:border-[#2a3942]/60 transition-colors group relative z-30 select-none",
          canOpenWorkspaceSwitcher ? "hover:bg-gray-200/60 dark:hover:bg-[#202c33] cursor-pointer active:scale-[0.99]" : ""
        )}
        onClick={() => {
          if (canOpenWorkspaceSwitcher) {
            const nextOpen = !showWorkspaceMenu;
            setShowWorkspaceMenu(nextOpen);
            if (nextOpen && userCompanies.length <= 1) {
              refreshCompaniesRef.current?.();
            }
          }
        }}
        onKeyDown={(e) => {
          if ((e.key === 'Enter' || e.key === ' ') && canOpenWorkspaceSwitcher) {
            e.preventDefault();
            setShowWorkspaceMenu(prev => !prev);
          }
        }}
      >
        <div className="relative shrink-0">
          <img src="/pwa-192x192.png" alt="Logo" className="w-8 h-8 object-contain rounded-xl shadow-sm ring-1 ring-black/5 dark:ring-white/10" />
          <span className="absolute -bottom-0.5 -right-0.5 w-2.5 h-2.5 rounded-full bg-emerald-500 ring-2 ring-[#f0f2f5] dark:ring-[#111b21]" />
        </div>
        <div className={cn("flex-1 min-w-0 ml-3 transition-all duration-200", "group-[.is-minimized]/sidebar:opacity-0 group-[.is-minimized]/sidebar:w-0 group-[.is-minimized]/sidebar:hidden group-hover/sidebar:!opacity-100 group-hover/sidebar:!w-auto group-hover/sidebar:!block")}>
          <h2 className="font-bold text-[#111b21] dark:text-[#e9edef] truncate text-[14.5px] leading-tight tracking-tight group-hover:text-emerald-600 dark:group-hover:text-emerald-400 transition-colors">
            {tenantInfo?.name && tenantInfo.name !== 'Carregando...' 
              ? tenantInfo.name 
              : currentCompanyContext?.name && currentCompanyContext.name !== 'Carregando...' 
                ? currentCompanyContext.name 
                : (typeof window !== 'undefined' && localStorage.getItem('current_tenant_name') && localStorage.getItem('current_tenant_name') !== 'Carregando...' ? localStorage.getItem('current_tenant_name') : null) || 'X-Point Soluções'}
          </h2>
          {canOpenWorkspaceSwitcher && (
            <p className="text-[10px] font-medium text-[#667781] dark:text-[#8696a0] truncate mt-0.5">
              {userCompanies.length > 1
                ? `${userCompanies.length} empresas • Clique p/ trocar`
                : 'Trocar empresa'}
            </p>
          )}
        </div>
        {canOpenWorkspaceSwitcher && (
          <div className={cn(
            "p-1.5 rounded-lg transition-all shrink-0 border",
            showWorkspaceMenu
              ? "bg-emerald-500/15 border-emerald-500/35 text-emerald-600 dark:text-emerald-400"
              : "bg-gray-200/70 dark:bg-[#2a3942] border-transparent group-hover:bg-gray-300 dark:group-hover:bg-[#3b4a54] text-[#54656f] dark:text-[#8696a0]",
            "group-[.is-minimized]/sidebar:hidden group-hover/sidebar:!flex items-center justify-center"
          )}>
            <ChevronDown
              size={14}
              className={cn(
                "transition-transform duration-200",
                showWorkspaceMenu ? "rotate-180 text-emerald-600 dark:text-emerald-400" : "group-hover:text-emerald-600 dark:group-hover:text-white"
              )}
            />
          </div>
        )}

        {/* Botão de Fechar Exclusivo para Mobile */}
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onClose?.();
          }}
          className="lg:hidden p-2 ml-1.5 rounded-xl text-gray-500 hover:text-gray-900 dark:text-gray-400 dark:hover:text-white hover:bg-black/5 dark:hover:bg-white/10 transition-colors"
          title="Fechar Menu"
          aria-label="Fechar Menu"
        >
          <X size={18} />
        </button>
      </div>

      {/* Seletor / Trocador de Empresa via Portal (restrito às empresas vinculadas ao usuário) */}
      <WorkspaceSwitcherPopover
        isOpen={showWorkspaceMenu && canOpenWorkspaceSwitcher}
        anchorEl={workspaceTriggerRef.current}
        companies={userCompanies}
        activeTenantId={tenantId || null}
        isLoading={isLoadingCompanies}
        canAccessMasterPanel={isMasterPlatformAdmin(currentUserEmail, currentUserRole)}
        onSelectCompany={handleSwitchWorkspace}
        onRefresh={() => refreshCompaniesRef.current?.()}
        onOpenMasterPanel={() => {
          setShowWorkspaceMenu(false);
          navigate('/admin');
        }}
        onClose={() => setShowWorkspaceMenu(false)}
      />

      <div className={cn("flex-1 overflow-y-auto w-full styled-scrollbar", reopenedTicketToast ? "pb-36" : "pb-24")}>
        


        {/* Switch Robo I.A Global + Recado por Período / Recesso */}
        {canControlAi && (
        <div className="px-3 pb-3">
           <div className={cn(
             "flex flex-col bg-gray-200/50 dark:bg-[#202c33] rounded-lg border transition-all overflow-hidden",
             periodNoticeEval.status === 'active'
               ? "border-amber-500/45 dark:border-amber-500/40 shadow-[0_0_14px_rgba(245,158,11,0.12)]"
               : periodNoticeEval.status === 'scheduled'
                 ? "border-indigo-500/35 dark:border-indigo-500/35"
                 : "border-gray-250 dark:border-[#2a3942]/50 hover:border-[#00a884]/30"
           )}>
             <div className={cn(
               "flex items-center px-3 py-2 justify-between gap-2",
               "group-[.is-minimized]/sidebar:justify-center group-[.is-minimized]/sidebar:px-0",
               "group-hover/sidebar:!justify-between group-hover/sidebar:!px-3"
             )}>
               <div className="flex items-center gap-2 min-w-0 flex-1">
                 <div
                   onClick={() => {
                     if (periodNoticeEval.status === 'active' || periodNoticeEval.status === 'scheduled') {
                       setShowAiPeriodNoticeModal(true);
                     }
                   }}
                   className={cn(
                     "relative p-1.5 rounded-md transition-colors shrink-0",
                     globalAiEnabled ? "bg-[#00a884]/20" : "bg-gray-200 dark:bg-[#2a3942]",
                     (periodNoticeEval.status === 'active' || periodNoticeEval.status === 'scheduled') && "cursor-pointer"
                   )}
                   title={
                     periodNoticeEval.status === 'active'
                       ? `Em Recesso até ${periodNoticeEval.shortReturnLabel} (clique para configurar)`
                       : periodNoticeEval.status === 'scheduled'
                         ? `Recado agendado (${periodNoticeEval.startShortLabel})`
                         : undefined
                   }
                 >
                   {isAiValidating ? (
                     <RefreshCw size={14} className="animate-spin text-[#00a884]" />
                   ) : (
                     <Bot size={14} className={globalAiEnabled ? "text-[#00a884]" : "text-[#8696a0]"} />
                   )}
                   {periodNoticeEval.status === 'active' && (
                     <span className="absolute -top-1 -right-1 flex h-2.5 w-2.5">
                       <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-amber-400 opacity-75" />
                       <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-amber-500 ring-1 ring-white dark:ring-[#202c33]" />
                     </span>
                   )}
                   {periodNoticeEval.status === 'scheduled' && (
                     <span className="absolute -top-1 -right-1 h-2 w-2 rounded-full bg-indigo-500 ring-1 ring-white dark:ring-[#202c33]" />
                   )}
                 </div>
                 <div className={cn(
                   "flex flex-col min-w-0 flex-1 transition-all duration-200", 
                   "group-[.is-minimized]/sidebar:opacity-0 group-[.is-minimized]/sidebar:w-0 group-[.is-minimized]/sidebar:overflow-hidden",
                   "group-hover/sidebar:!opacity-100 group-hover/sidebar:!w-auto"
                 )}>
                   <div className="flex items-center gap-1.5">
                     <span className="text-[13px] font-semibold text-[#111b21] dark:text-[#d1d7db] leading-tight whitespace-nowrap">
                       Robô I.A
                     </span>
                     <button
                       type="button"
                       onClick={(e) => {
                         e.stopPropagation();
                         setShowAiAuditModal(true);
                       }}
                       className="text-[#8696a0] hover:text-[#00a884] transition-colors p-0.5 rounded focus:outline-none"
                       title="Ver auditoria e diagnóstico operacional do Robô"
                     >
                       <Info size={11} />
                     </button>
                   </div>
                   <div 
                     onClick={(e) => {
                       e.stopPropagation();
                       setShowAiAuditModal(true);
                     }}
                     className={cn(
                       "text-[9.5px] leading-tight font-medium tracking-tight truncate transition-colors mt-0.5 cursor-pointer hover:underline",
                       isAiValidating ? "text-[#00a884] animate-pulse font-semibold" : globalAiEnabled ? "text-[#00a884] dark:text-[#00a884]" : "text-amber-600 dark:text-amber-400"
                     )}
                     title={isAiValidating ? 'Validando prontidão e componentes do Robô...' : auditDataFormatted.fullText}
                   >
                     {isAiValidating ? 'Validando prontidão...' : auditDataFormatted.compact}
                   </div>
                 </div>
               </div>
               <label className={cn(
                 "relative inline-flex items-center cursor-pointer transition-all duration-200 shrink-0", 
                 "group-[.is-minimized]/sidebar:opacity-0 group-[.is-minimized]/sidebar:w-0 group-[.is-minimized]/sidebar:overflow-hidden group-[.is-minimized]/sidebar:pointer-events-none",
                 "group-hover/sidebar:!opacity-100 group-hover/sidebar:!w-[32px] group-hover/sidebar:!pointer-events-auto"
               )}>
                 <input 
                   type="checkbox" 
                   className="sr-only peer" 
                   checked={globalAiEnabled} 
                   disabled={isAiValidating || !canControlAi}
                   onChange={handleToggleGlobalAi}
                 />
                 <div className="w-8 h-4 bg-[#3b4a54] peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-[16px] peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-[#8696a0] peer-checked:after:bg-white after:border-transparent after:border after:rounded-full after:h-3 after:w-3 after:transition-all peer-checked:bg-[#00a884]"></div>
               </label>
             </div>

             {/* Pill / Gatilho 1-Clique: Recado por Período / Recesso (auto-flip a cada 30s) */}
             <div className={cn(
               "px-2 pb-2 transition-all duration-200",
               "group-[.is-minimized]/sidebar:hidden group-hover/sidebar:!block"
             )}>
               {periodNoticeEval.status === 'active' ? (
                 <button
                   type="button"
                   onClick={(e) => {
                     e.stopPropagation();
                     setShowAiPeriodNoticeModal(true);
                   }}
                   title="Clique para editar ou encerrar o Recado por Período da IA"
                   className="w-full flex flex-col items-start gap-0.5 rounded-md border border-amber-500/40 bg-gradient-to-r from-amber-500/15 via-violet-500/10 to-amber-500/15 hover:from-amber-500/25 hover:to-violet-500/20 px-2.5 py-1.5 text-left transition-all active:scale-[0.98] cursor-pointer"
                 >
                   <div className="w-full flex items-center justify-between gap-1.5">
                     <span className="text-[11px] font-extrabold text-amber-800 dark:text-amber-300 truncate">
                       🏖️ Em Recesso até {periodNoticeEval.shortReturnLabel}
                     </span>
                     <span className="h-1.5 w-1.5 rounded-full bg-amber-500 animate-pulse shrink-0" />
                   </div>
                   <span className="text-[9.5px] font-semibold text-slate-600 dark:text-[#aebac1] truncate w-full">
                     IA conversando • Despausa automática
                   </span>
                 </button>
               ) : periodNoticeEval.status === 'scheduled' ? (
                 <button
                   type="button"
                   onClick={(e) => {
                     e.stopPropagation();
                     setShowAiPeriodNoticeModal(true);
                   }}
                   title={`Inicia em ${periodNoticeEval.startShortLabel} até ${periodNoticeEval.endShortLabel}`}
                   className="w-full flex items-center justify-between gap-1.5 rounded-md border border-indigo-500/35 bg-indigo-500/10 hover:bg-indigo-500/20 px-2.5 py-1.5 text-left transition-all active:scale-[0.98] cursor-pointer"
                 >
                   <span className="text-[11px] font-bold text-indigo-700 dark:text-indigo-300 truncate">
                     🗓️ Recado agendado ({formatPeriodNoticeReturnLabel(periodNoticeEval.config.start_at, { dateOnly: true })})
                   </span>
                   <ChevronRight size={12} className="text-indigo-500 shrink-0" />
                 </button>
               ) : (
                 <button
                   type="button"
                   onClick={(e) => {
                     e.stopPropagation();
                     setShowAiPeriodNoticeModal(true);
                   }}
                   title="Programar aviso de recesso, férias ou feriado com despausa automática"
                   className="w-full flex items-center justify-between gap-1.5 rounded-md border border-gray-300/70 dark:border-[#2a3942]/80 bg-white/60 dark:bg-[#111b21]/55 hover:bg-white dark:hover:bg-[#111b21] hover:border-amber-500/40 px-2.5 py-1 text-left transition-all active:scale-[0.98] cursor-pointer group/recess"
                 >
                   <span className="text-[10.5px] font-semibold text-[#54656f] dark:text-[#aebac1] group-hover/recess:text-[#111b21] dark:group-hover/recess:text-white truncate">
                     🏖️ Recado por Período / Recesso
                   </span>
                   <ChevronRight size={11} className="text-[#8696a0] group-hover/recess:text-amber-500 shrink-0 transition-colors" />
                 </button>
               )}
             </div>
           </div>
        </div>
        )}

        {/* Global Nav */}
        <div className="px-2 space-y-0.5">

          {canViewChat ? (
          <CollapsibleSection title="Conversas" icon={<MessageCircle size={16} />} isOpen={expandedSections.conversations} onToggle={() => toggleSection('conversations')}>
            <div
              onContextMenu={(e) => {
                e.preventDefault();
                setMyConversationsMenu({ x: e.clientX, y: e.clientY });
              }}
              className="relative w-full"
            >
              <NavItem 
                title={
                  <div className="flex items-center gap-2">
                    Minhas conversas
                    {myConversationsCount > 0 && (
                      <span className="bg-blue-500 text-white text-[10px] font-bold px-1.5 py-0.5 rounded-full min-w-[20px] text-center">
                        {myConversationsCount}
                      </span>
                    )}
                  </div>
                } 
                icon={<User size={16} className={filterType === 'mine' ? "text-indigo-400" : ""} />} 
                isActive={filterType === 'mine'} 
                onClick={() => {
                  setActiveChannelFilter(null, null);
                  setFilterType('mine');
                  if (window.location.pathname !== '/chat') {
                    navigate('/chat');
                  }
                  onClose?.();
                }} 
              />
            </div>
            <NavItem 
              title={
                <div className="flex items-center gap-2">
                  Minhas Tarefas
                  {myTasksCount > 0 && (
                    <span className="bg-amber-500 text-white text-[10px] font-bold px-1.5 py-0.5 rounded-full min-w-[20px] text-center animate-pulse">
                      {myTasksCount}
                    </span>
                  )}
                </div>
              } 
              icon={<CheckSquare size={16} className={filterType === 'tasks' ? "text-amber-400" : ""} />} 
              isActive={filterType === 'tasks'} 
              onClick={() => {
                setActiveChannelFilter(null, null);
                setFilterType('tasks');
                if (window.location.pathname !== '/chat') {
                  navigate('/chat');
                }
                onClose?.();
              }} 
            />
            {instances.length !== 1 && (
              <div className="relative flex-1">
                <NavItem 
                  title="Todas as conversas" 
                  isActive={filterType === 'all' && activeChannelFilter === null} 
                  onClick={() => {
                    setActiveChannelFilter(null, null);
                    setFilterType('all');
                    if (window.location.pathname !== '/chat') {
                      navigate('/chat');
                    }
                    onClose?.();
                  }} 
                  alwaysShowAction={true}
                  actionNode={
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        toggleChannelsCollapse();
                      }}
                      className="p-1 rounded hover:bg-gray-200 dark:hover:bg-[#2a3942] text-[#8696a0] hover:text-white transition-all flex items-center justify-center"
                      title={isChannelsCollapsed ? "Expandir caixas" : "Recolher caixas"}
                    >
                      {isChannelsCollapsed ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
                    </button>
                  }
                />
              </div>
            )}
            
            {/* Lista de Canais (Inboxes) inserida abaixo de Todas as conversas */}
            {instances.length > 0 && !isChannelsCollapsed && (
               <div className="pl-1 border-l-2 border-[#2a3942]/50 ml-5 my-1 py-0.5 space-y-0.5">
                 {instances.map(inst => {
                    const instUuid = instanceCache.getId(inst.id) || inst.id;
                    const unreadCount = contacts.filter(c => {
                      const cInst = (c.id && c.id.includes('_') && c.id.split('_')[1] !== 'default') ? c.id.split('_')[1] : (c.instance_id || null);
                      const isMatch = cInst === inst.id || cInst === inst.display_name || (cInst && (instanceCache.getId(cInst) === instUuid || instanceCache.getName(cInst) === inst.display_name));
                      if (!isMatch) return false;
                      return isContactUnattended(c);
                    }).length;
                    const status = instancesStatus[inst.id] ?? inst.status ?? 'connected';
                    const isConnected = status === 'connected' || status === 'connected_local';
                    const isConnecting = status === 'connecting' || status === 'reconnecting' || status === 'reconnecting_local' || status === 'connecting_local';
                    return (
                      <div 
                        key={inst.id} 
                        className="relative group/channel"
                        onContextMenu={(e) => {
                          e.preventDefault();
                          setInstanceContextMenu({ id: inst.id, name: inst.display_name, status, x: e.clientX, y: e.clientY });
                        }}
                      >
                        <NavItem 
                          icon={
                            <div className="flex items-center gap-2 relative">
                              {inst.color && (
                                <div 
                                  className={cn(
                                    "w-1.5 h-1.5 rounded-full transition-all duration-300",
                                    isConnected ? "" : isConnecting ? "bg-yellow-500 animate-pulse" : "bg-gray-400 dark:bg-gray-600"
                                  )}
                                  style={isConnected ? { 
                                    backgroundColor: inst.color,
                                    boxShadow: `0 0 6px ${inst.color}`
                                  } : undefined}
                                />
                              )}
                              <Brands.WhatsApp 
                                size={12} 
                                className={isConnected ? "text-[#25D366] drop-shadow-[0_0_2px_rgba(37,211,102,0.3)]" : isConnecting ? "text-yellow-500 animate-pulse" : "text-gray-400 dark:text-gray-600"} 
                              />
                            </div>
                          } 
                          title={
                            <div className="flex flex-col min-w-0 py-0.5 leading-normal">
                              <div className="flex items-center gap-1.5 min-w-0">
                                <span className={cn(
                                  "truncate transition-colors font-medium text-[13px] leading-tight", 
                                  !isConnected && !isConnecting ? "text-gray-400 dark:text-gray-600" : isConnecting ? "text-yellow-600 dark:text-yellow-500/80" : "text-gray-800 dark:text-[#e9edef]"
                                )}>
                                  {inst.display_name || 'Sem nome'}
                                </span>
                                {!isConnected && !isConnecting && (
                                  <button
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      useChatStore.getState().openQRModal(inst.id);
                                    }}
                                    className="text-[9px] font-semibold text-gray-500 dark:text-gray-400 bg-gray-500/10 hover:bg-gray-500/25 border border-gray-500/20 px-1 py-0.5 rounded tracking-wide shrink-0 transition-colors cursor-pointer"
                                    title="Clique para reconectar este canal"
                                  >
                                    offline ↺
                                  </button>
                                )}
                                {isConnecting && (
                                  <button
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      useChatStore.getState().openQRModal(inst.id);
                                    }}
                                    className="text-[9px] font-semibold text-yellow-600 dark:text-yellow-500 bg-yellow-500/10 hover:bg-yellow-500/25 border border-yellow-500/25 px-1 py-0.5 rounded tracking-wide shrink-0 animate-pulse transition-colors cursor-pointer"
                                    title="Clique para abrir tela de reconexão"
                                  >
                                    conectando ↺
                                  </button>
                                )}
                              </div>
                               {(() => {
                                 const phoneToDisplay = inst.phone_number || inst.settings?.phone_number || inst.settings?.pairing_phone || (inst as any).number;
                                 const hasOverrideBadge = typeof inboxAiOverrides[inst.id] === 'boolean';
                                 const sandboxNums = String(inst.settings?.bot_test_numbers || '').trim();
                                 const showSandboxWarn = isInboxAiActive(inst.id) && sandboxNums.length > 0;
                                 if (!phoneToDisplay && !hasOverrideBadge && !showSandboxWarn) return null;
                                 return (
                                   <div className="flex items-center flex-wrap gap-1.5 mt-0.5 min-w-0">
                                     {phoneToDisplay && (
                                       <span className="text-[10px] text-gray-400 dark:text-gray-500 tracking-tight font-mono truncate select-text">
                                         {formatPhoneNumber(phoneToDisplay)}
                                       </span>
                                     )}
                                     {hasOverrideBadge && canControlAi && (
                                       <button
                                         type="button"
                                         onClick={(e) => {
                                           e.stopPropagation();
                                           toggleInboxAi(inst.id, inst.display_name);
                                         }}
                                         title={inboxAiOverrides[inst.id] ? "Robô I.A ativo nesta caixa (clique para pausar)" : "Robô I.A pausado nesta caixa (clique para ativar)"}
                                         className={cn(
                                           "text-[8.5px] font-black px-1.5 py-[1px] rounded border shrink-0 transition-all cursor-pointer inline-flex items-center gap-0.5 leading-tight",
                                           inboxAiOverrides[inst.id]
                                             ? "bg-emerald-500/15 text-emerald-400 border-emerald-500/35 hover:bg-emerald-500/25"
                                             : "bg-amber-500/10 text-amber-400 border-amber-500/25 hover:bg-amber-500/20"
                                         )}
                                       >
                                         <Bot size={9} />
                                         <span>{inboxAiOverrides[inst.id] ? 'IA ON' : 'IA OFF'}</span>
                                       </button>
                                     )}
                                     {showSandboxWarn && canControlAi && (
                                       <button
                                         type="button"
                                         onClick={(e) => {
                                           e.stopPropagation();
                                           if (window.confirm(`A caixa "${inst.display_name}" está em Modo Teste (Sandbox) respondendo APENAS ao número ${sandboxNums}.\n\nDeseja liberar a I.A. para TODOS os clientes agora?`)) {
                                             clearInboxSandboxFilter(inst.id, inst.display_name);
                                           }
                                         }}
                                         title={`⚠️ Modo Teste (Sandbox) ativo: responde APENAS para ${sandboxNums}. Clique para liberar todos os clientes!`}
                                         className="text-[8.5px] font-black px-1.5 py-[1px] rounded border bg-amber-500/20 text-amber-300 border-amber-400/50 hover:bg-amber-500/30 shrink-0 transition-all cursor-pointer inline-flex items-center gap-0.5 leading-tight"
                                       >
                                         <AlertTriangle size={9} />
                                         <span>Só Teste</span>
                                       </button>
                                     )}
                                   </div>
                                 );
                               })()}
                             </div>
                          }
                          actionNode={
                            <div className={cn("flex items-center gap-0.5", (unreadCount > 0 || notifPrefs[inst.id]?.is_enabled === false) ? "mr-7" : "")}>
                              {!isConnected && (
                                <button
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    useChatStore.getState().openQRModal(inst.id);
                                  }}
                                  className="p-1 hover:bg-[#00a884]/20 text-[#00a884] rounded-md transition-colors"
                                  title="Reconectar / Ler QR Code"
                                >
                                  <QrCode size={13} />
                                </button>
                              )}
                              <button
                                onClick={(e) => {
                                  e.stopPropagation();
                                  const rect = e.currentTarget.getBoundingClientRect();
                                  setInstanceContextMenu({ id: inst.id, name: inst.display_name, status, x: rect.right, y: rect.bottom + 4 });
                                }}
                                className="p-1 rounded-md text-[#8696a0] hover:text-emerald-400 hover:bg-[#00a884]/15 transition-colors opacity-80 group-hover/channel:opacity-100"
                                title={`Submenu da caixa ${inst.display_name || ''}`}
                              >
                                <MoreVertical size={13} />
                              </button>
                            </div>
                          }
                          alwaysShowAction={true}
                          isActive={activeChannelFilter === inst.id || activeChannelFilter === inst.display_name}
                          className={cn(!isConnected && !isConnecting ? "opacity-60 hover:opacity-100 hover:bg-gray-200/30 dark:hover:bg-[#202c33]/40" : isConnecting ? "opacity-90 hover:opacity-100 hover:bg-yellow-500/5" : "")}
                          onClick={() => {
                             const state = useChatStore.getState();
                             state.setActiveChannelFilter(inst.id, inst.display_name);
                             state.setFilterType('all');
                             if (window.location.pathname !== '/chat') {
                               navigate('/chat');
                             }
                             onClose?.();
                           }}
                        />
                        {(unreadCount > 0 || notifPrefs[inst.id]?.is_enabled === false) && (
                          <div className="absolute right-3 top-1/2 -translate-y-1/2 flex items-center gap-1.5 pointer-events-none animate-in zoom-in duration-300">
                            {notifPrefs[inst.id]?.is_enabled === false && (
                              <span className="text-red-400 bg-red-500/10 border border-red-500/20 p-0.5 rounded" title="Notificações desta caixa silenciadas">
                                <BellOff size={11} />
                              </span>
                            )}
                            {unreadCount > 0 && (
                              <span 
                                className="text-white text-[9px] font-bold min-w-[18px] h-[18px] px-1 flex items-center justify-center rounded-full shadow-sm border border-white/20"
                                style={{ 
                                  background: inst.color ? `linear-gradient(135deg, ${inst.color}ee 0%, ${inst.color} 100%)` : 'linear-gradient(135deg, #00a884ee 0%, #00a884 100%)',
                                  textShadow: '0 1px 2px rgba(0,0,0,0.4)'
                                }}
                              >
                                {unreadCount > 99 ? '99+' : unreadCount}
                              </span>
                            )}
                          </div>
                        )}
                      </div>
                    );
                 })}
               </div>
            )}

            {instances.length === 0 && canManageInstances && (
               <div 
                 onClick={() => setIsCreateInboxModalOpen(true)}
                 className="mx-3 my-2 p-2.5 bg-[#00a884]/10 hover:bg-[#00a884]/20 border border-[#00a884]/30 rounded-xl flex items-center gap-2.5 cursor-pointer transition-all text-[#00a884] group shadow-sm"
                 title="Criar e conectar primeira caixa de entrada do WhatsApp"
               >
                 <div className="p-1.5 bg-[#00a884]/20 rounded-lg shrink-0 text-[#00a884]">
                   <Plus size={14} />
                 </div>
                 <div className="flex flex-col min-w-0 flex-1">
                   <span className="text-xs font-bold truncate">Criar Primeira Caixa</span>
                   <span className="text-[10px] text-[#8696a0] truncate">Conectar WhatsApp</span>
                 </div>
               </div>
            )}

            <NavItem 
              title={
                <div className="flex items-center gap-2">
                  Não atendidas
                  {unreadCountGlobal > 0 && (
                    <span className="bg-red-500 text-white text-[10px] font-bold px-1.5 py-0.5 rounded-full min-w-[20px] text-center">
                      {unreadCountGlobal}
                    </span>
                  )}
                </div>
              } 
              icon={<MessageCircle size={16} className={filterType === 'unread' ? "text-red-400" : ""} />} 
              isActive={filterType === 'unread'} 
              onClick={() => {
                setActiveChannelFilter(null, null);
                setFilterType('unread');
                navigate('/chat');
              }} 
            />
            {canViewContacts && (
              <NavItem icon={<Contact size={16} />} title="Contatos" onClick={() => navigate('/contacts')} isActive={location.pathname.startsWith('/contacts')} />
            )}

            <NavItem 
              title="Agenda Interna" 
              icon={<CalendarDays size={16} />} 
              onClick={() => navigate('/apps/agenda')}
              isActive={window.location.pathname === '/apps/agenda'}
            />

            {isRemoteAccessEnabled && m('Acesso Remoto') && (
              <NavItem 
                title={
                  <div className="flex items-center justify-between gap-2 w-full">
                    <span>Acesso Remoto</span>
                    {remoteCompanyMachines.length > 0 && (
                      <span className="px-1.5 py-0.5 rounded-full bg-indigo-500/15 text-indigo-600 dark:text-indigo-300 border border-indigo-500/25 text-[9.5px] font-bold">
                        {remoteCompanyMachines.length} {remoteCompanyMachines.length === 1 ? 'PC' : 'PCs'}
                      </span>
                    )}
                  </div>
                }
                icon={<Monitor size={16} className={isRemoteDrawerOpen ? "text-indigo-500" : "text-indigo-400"} />} 
                onClick={() => {
                  toggleRemoteDrawer();
                  onClose?.();
                }}
                isActive={isRemoteDrawerOpen}
              />
            )}
          </CollapsibleSection>
          ) : (
            <>
              {canViewContacts && (
                <NavItem
                  icon={<Contact size={16} />}
                  title="Contatos"
                  onClick={() => navigate('/contacts')}
                  isActive={location.pathname.startsWith('/contacts')}
                />
              )}
              <NavItem
                title="Agenda Interna"
                icon={<CalendarDays size={16} />}
                onClick={() => navigate('/apps/agenda')}
                isActive={location.pathname === '/apps/agenda'}
              />
            </>
          )}

          {canViewCrm && (
          <CollapsibleSection 
            title="CRM" 
            icon={<ClipboardList size={16} className="text-amber-500" />} 
            isOpen={expandedSections.crm} 
            onToggle={() => toggleSection('crm')}
          >
              <NavItem 
                icon={<LayoutDashboard size={16} className="text-amber-500" />} 
                title="Painel Estratégico" 
                isSub
                onClick={() => navigate('/crm')}
                isActive={window.location.pathname === '/crm'} 
              />
              {crmBoards.map(board => (
                <NavItem 
                  key={board.id}
                  icon={<Target size={16} className="text-indigo-400" />} 
                  title={board.name} 
                  isSub
                  onClick={() => navigate(`/crm/kanban/${board.id}`)}
                  isActive={window.location.pathname === `/crm/kanban/${board.id}`} 
                />
              ))}
              {canCreateEditCrm && (
                <NavItem 
                  icon={<Plus size={16} className="text-amber-500" />} 
                  title="Criar Novo Quadro" 
                  isSub
                  onClick={() => setIsBoardCreatorOpen(true)}
                />
              )}
            </CollapsibleSection>
          )}

          {canViewChecklists && (
          <CollapsibleSection 
            title="Checklists Operacionais" 
            icon={<ClipboardList size={16} className="text-indigo-400" />} 
            isOpen={Boolean(expandedSections.checklists)} 
            onToggle={() => toggleSection('checklists')}
            isActive={isChecklistOperationalRoute}
          >
            <NavItem 
              icon={<LayoutDashboard size={16} className="text-indigo-400" />} 
              title="Dashboard Geral" 
              isSub
              onClick={() => navigate('/checklist/dashboard')}
              isActive={location.pathname === '/checklist/dashboard'}
            />
            {canEditChecklists && (
              <NavItem 
                icon={<ScrollText size={16} className="text-indigo-400" />} 
                title="Modelos & Rotinas" 
                isSub
                onClick={() => navigate('/checklist/builder')}
                isActive={location.pathname === '/checklist/builder'}
              />
            )}
            <NavItem 
               icon={<Smartphone size={16} className="text-indigo-400" />} 
               title="Totem Cozinha (PWA)" 
               isSub
               onClick={() => window.open(`/totem-cozinha${tenantId ? `?tenant=${encodeURIComponent(tenantId)}&sector=Cozinha` : ""}`, '_blank')}
               isActive={false}
             />
            {canEditChecklists && (
              <NavItem 
                icon={<Settings size={16} className="text-indigo-400" />} 
                title="Configurações" 
                isSub
                onClick={() => navigate('/checklist/settings')}
                isActive={location.pathname === '/checklist/settings'}
              />
            )}
          </CollapsibleSection>
          )}

          {canViewHr && (
          <CollapsibleSection 
            title="RH & Gestão de Pessoas" 
            icon={<Users size={16} className="text-cyan-500 dark:text-cyan-400" />} 
            isOpen={Boolean(expandedSections.rh)} 
            onToggle={() => toggleSection('rh')}
            isActive={isRhRoute}
          >
            <NavItem 
              icon={<Briefcase size={16} className="text-cyan-500 dark:text-cyan-400" />} 
              title="Colaboradores (360º)" 
              isSub
              onClick={() => navigate('/rh/colaboradores')}
              isActive={location.pathname === '/rh/colaboradores' || location.pathname.startsWith('/rh/colaboradores/')}
            />
            <NavItem 
              icon={<CalendarDays size={16} className="text-cyan-500 dark:text-cyan-400" />} 
              title="Quadro & Escala 5x2" 
              isSub
              onClick={() => navigate('/rh/escala')}
              isActive={location.pathname === '/rh/escala' || location.pathname.startsWith('/rh/escala/')}
            />
            {canViewSensitiveHr && (
              <NavItem 
                icon={<Receipt size={16} className="text-cyan-500 dark:text-cyan-400" />} 
                title="Folha & Contabilidade" 
                isSub
                onClick={() => navigate('/rh/folha')}
                isActive={location.pathname === '/rh/folha' || location.pathname.startsWith('/rh/folha/')}
              />
            )}
            {canViewSensitiveHr && (
              <NavItem 
                icon={<Umbrella size={16} className="text-cyan-500 dark:text-cyan-400" />} 
                title="Férias, 13º & Rescisão" 
                isSub
                onClick={() => navigate('/rh/provisoes')}
                isActive={location.pathname === '/rh/provisoes' || location.pathname.startsWith('/rh/provisoes/')}
              />
            )}
            <NavItem 
              icon={<Clock size={16} className="text-cyan-500 dark:text-cyan-400" />} 
              title="Ponto & Frequência" 
              isSub
              onClick={() => navigate('/rh/ponto')}
              isActive={location.pathname === '/rh/ponto' || location.pathname.startsWith('/rh/ponto/')}
            />
            <NavItem 
              icon={<Sliders size={16} className="text-cyan-500 dark:text-cyan-400" />} 
              title="Parametrização do RH" 
              isSub
              onClick={() => navigate('/rh/configuracoes')}
              isActive={location.pathname === '/rh/configuracoes' || location.pathname.startsWith('/rh/configuracoes/')}
            />
          </CollapsibleSection>
          )}

          {canViewVouchers && (
          <CollapsibleSection 
            title="Vouchers Corporativos" 
            icon={<Ticket size={16} className="text-emerald-400" />} 
            isOpen={Boolean(expandedSections.vouchers)} 
            onToggle={() => toggleSection('vouchers')}
          >
            <NavItem 
              icon={<LayoutDashboard size={16} className="text-emerald-400" />} 
              title="Painel de Vouchers" 
              isSub
              onClick={() => navigate('/vouchers')}
              isActive={window.location.pathname === '/vouchers' || window.location.pathname === '/voucher-gestao'}
            />
            <NavItem 
              icon={<QrCode size={16} className="text-emerald-400" />} 
              title="Terminal Scanner / Caixa" 
              isSub
              onClick={() => window.open('/voucher-scanner', '_blank')}
              isActive={false}
            />
          </CollapsibleSection>
          )}

          {canViewLabelsOrCanned && (
          <CollapsibleSection title="Etiquetas" icon={<Tag size={16} />} isOpen={expandedSections.labels} onToggle={() => toggleSection('labels')}>
            {tenantLabels && tenantLabels.length > 0 ? tenantLabels.map((label: any) => (
                <NavItem 
                  key={label.id || label.name}
                  icon={<LabelDot color={label.color} />} 
                  title={label.name} 
                  isSub 
                  actionNode={
                    canEditChatLabels ? (
                     <button 
                       onClick={(e) => { e.stopPropagation(); navigate('/settings/labels'); }}
                       className="p-1.5 hover:bg-white/10 dark:hover:bg-white/10 rounded-md text-[#8696a0] hover:text-[#00a884] transition-colors"
                       title="Editar Etiqueta"
                     >
                       <Edit2 size={13} />
                     </button>
                    ) : undefined
                  }
                />
            )) : (
               <div className="px-5 py-2 text-[11px] text-[#8696a0]/60 italic">Nenhuma etiqueta</div>
            )}
            
            {canEditChatLabels && (
            <div className="mt-1 pt-1.5 mx-3 border-t border-gray-250/60 dark:border-[#2a3942]/60 flex gap-1">
               <button 
                  onClick={() => navigate('/settings/labels')}
                  className="flex-1 flex items-center justify-center gap-1.5 py-1.5 px-2 bg-[#202c33] hover:bg-[#2a3942] rounded-md text-[11px] text-[#8696a0] hover:text-white transition-colors"
                  title="Gerenciar Etiquetas"
               >
                 <Settings size={12} />
                 <span>Gerenciar</span>
               </button>
               <button 
                  onClick={() => navigate('/settings/labels?new=true')}
                  className="flex items-center justify-center py-1.5 px-3 bg-[#00a884]/10 hover:bg-[#00a884]/20 border border-[#00a884]/20 hover:border-[#00a884]/40 rounded-md text-[#00a884] transition-colors"
                  title="Adicionar Nova Etiqueta"
               >
                 <Plus size={12} />
               </button>
             </div>
            )}
          </CollapsibleSection>
          )}

          {(canViewLabelsOrCanned || canViewCashBi) && (
          <div className="mt-2 space-y-0.5">
            {canViewLabelsOrCanned && (
              <NavItem 
                icon={<MessageSquareReply size={16} />} 
                title="Respostas Prontas" 
                onClick={() => navigate('/settings/canned-responses')} 
                isActive={window.location.pathname === '/settings/canned-responses'}
              />
            )}
            {canViewCashBi && (
              <NavItem 
                icon={<Scale size={16} />} 
                title="Conferência Caixa" 
                onClick={() => navigate('/conferencia-caixa')} 
                isActive={window.location.pathname === '/conferencia-caixa'}
              />
            )}
          </div>
          )}
        </div>

        <div className="h-px bg-gray-250/60 dark:bg-[#2a3942]/60 mx-4 my-3" />

        <div className="px-2 space-y-0.5 pb-4">
          {canViewCashBi && (
            <NavItem
              icon={<BarChart3 size={16} />}
              title="BI & Conferência Caixa"
              onClick={() => navigate('/conferencia-caixa')}
              isActive={window.location.pathname === '/conferencia-caixa'}
            />
          )}
          {canViewVouchers && (
            <NavItem
              icon={<Megaphone size={16} />}
              title="Vouchers & Campanhas"
              onClick={() => navigate('/vouchers')}
              isActive={window.location.pathname === '/vouchers' || window.location.pathname === '/voucher-gestao'}
            />
          )}
          <NavItem
            icon={<MessageCircle size={16} />}
            title="Chat Interno"
            badge="Em breve"
            className="opacity-65 cursor-not-allowed"
            onClick={() => {
              window.dispatchEvent(
                new CustomEvent('toast', {
                  detail: { type: 'info', message: 'Chat Interno em preparação para próximas versões.' }
                })
              );
            }}
          />
          <NavItem 
            icon={<BookOpen size={16} />} 
            title="Central de Ajuda" 
            onClick={() => navigate('/help')}
            isActive={window.location.pathname === '/help'}
          />
          
          <div className="pt-2 mt-2 border-t border-gray-250/60 dark:border-[#2a3942]/60">
            <CollapsibleSection 
              title="Configurações" 
              icon={<Settings size={16} />}
              isOpen={expandedSections.settings} 
              onToggle={() => toggleSection('settings')}
            >
              <NavItem icon={<Bell size={16} />} title="Notificações Pessoais" isSub onClick={() => { setAgentSettingsTab('notifications'); setIsAgentSettingsOpen(true); }} />
              <NavItem icon={<User size={16} />} title="Meu Perfil" isSub onClick={() => { setAgentSettingsTab('profile'); setIsAgentSettingsOpen(true); }} />
              {!canViewUsersRbac && (
                <NavItem
                  icon={<ShieldCheck size={16} />}
                  title="Meu Acesso & Google"
                  isSub
                  onClick={() => navigate('/settings/account')}
                  isActive={location.pathname === '/settings/account'}
                />
              )}
              {canViewUsersRbac && (
                <NavItem
                  icon={<Briefcase size={16} />}
                  title="Conta"
                  isSub
                  onClick={() => navigate('/settings/account')}
                  isActive={location.pathname === '/settings/account'}
                />
              )}
              {isMasterPlatformAdmin(currentUserEmail, currentUserRole) && (
                <NavItem icon={<Building2 size={16} />} title="Empresas (Painel Master)" isSub onClick={() => navigate('/admin')} />
              )}
              {canViewUsersRbac && (
                <NavItem
                  icon={<UserSquare2 size={16} />}
                  title="Usuários"
                  isSub
                  onClick={() => navigate('/settings/agents')}
                  isActive={location.pathname === '/settings/agents'}
                />
              )}
              {canViewInstances && (
                <NavItem
                  icon={<Inbox size={16} />}
                  title="Caixas de Entrada"
                  isSub
                  onClick={() => navigate('/settings/inboxes')}
                  isActive={location.pathname.startsWith('/settings/inboxes')}
                />
              )}
              {canEditChatLabels && (
                <NavItem
                  icon={<Tag size={16} />}
                  title="Etiquetas"
                  isSub
                  onClick={() => navigate('/settings/labels')}
                  isActive={location.pathname === '/settings/labels'}
                />
              )}
              {canViewAuditLogs && (
                <NavItem
                  icon={<History size={16} />}
                  title="Log de Operações"
                  isSub
                  onClick={() => navigate('/settings/logs')}
                  isActive={location.pathname === '/settings/logs'}
                />
              )}
              {canViewAutomationAi && (
                <NavItem icon={<Repeat size={16} />} title="Automação" isSub onClick={() => navigate('/settings/automation')} isActive={location.pathname === '/settings/automation'} />
              )}
              {canViewAutomationAi && (
                <NavItem icon={<Ticket size={16} />} title="Auto-Resolução (Tickets)" isSub onClick={() => navigate('/settings/ticket-auto-resolve')} isActive={location.pathname === '/settings/ticket-auto-resolve'} />
              )}
              {canViewAutomationAi && (
                <NavItem icon={<Bot size={16} />} title="Robôs" isSub onClick={() => navigate('/settings/bots')} isActive={location.pathname === '/settings/bots'} />
              )}
              {canViewAutomationAi && (
                <NavItem icon={<ScrollText size={16} />} title="Base de Conhecimento" isSub onClick={() => navigate('/knowledge')} isActive={location.pathname === '/knowledge'} />
              )}
              {canViewUsersRbac && (
                <NavItem
                  icon={<Puzzle size={16} />}
                  title="Integrações"
                  isSub
                  onClick={() => navigate('/settings/integrations')}
                  isActive={location.pathname === '/settings/integrations'}
                />
              )}
            </CollapsibleSection>
          </div>
        </div>
      </div>

      {/* Toast Integrado de Reabertura de Ticket */}
      {reopenedTicketToast && (
        <div 
          className={cn(
            "absolute bottom-[78px] left-3 right-3 bg-[#202c33] dark:bg-[#111b21] border border-emerald-500/20 dark:border-emerald-500/30 rounded-2xl p-3 shadow-lg z-40 transition-all duration-300 animate-in slide-in-from-bottom-2 duration-300",
            "group-[.is-minimized]/sidebar:opacity-0 group-[.is-minimized]/sidebar:pointer-events-none group-hover/sidebar:!opacity-100 group-hover/sidebar:!pointer-events-auto"
          )}
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2.5 min-w-0 flex-1">
              <div className="p-2 bg-emerald-500/10 dark:bg-emerald-500/20 rounded-xl text-emerald-500 dark:text-emerald-400 flex items-center justify-center shrink-0 border border-emerald-500/20">
                <MessageCircle size={15} className="animate-pulse" />
              </div>
              <div className="flex flex-col min-w-0">
                <span className="text-xs font-bold text-gray-200 dark:text-white truncate">
                  {reopenedTicketToast.reason === 'snooze' ? 'Adiantamento Expirado' : 'Ticket Reaberto'}
                </span>
                <span className="text-[10px] text-[#8696a0] leading-tight truncate">
                  {reopenedTicketToast.reason === 'snooze' ? (
                    <>Cliente <b>{reopenedTicketToast.contactName}</b> voltou</>
                  ) : (
                    <>Cliente <b>{reopenedTicketToast.contactName}</b> enviou msg</>
                  )}
                </span>
              </div>
            </div>
            <button
              onClick={(e) => {
                e.stopPropagation();
                setReopenedTicketToast(null);
              }}
              className="p-1 hover:bg-[#2a3942] rounded-full text-[#8696a0] hover:text-white transition-colors shrink-0"
              title="Fechar"
            >
              <X size={12} />
            </button>
          </div>
        </div>
      )}

      {/* User Footer Profile */}
      <div 
        onClick={() => {
          setAgentSettingsTab('profile');
          setIsAgentSettingsOpen(true);
        }}
        className="absolute bottom-0 w-full h-[72px] bg-[#e9edef] dark:bg-[#202c33] border-t border-gray-250/80 dark:border-[#2a3942] flex items-center px-4 cursor-pointer hover:bg-gray-200 dark:hover:bg-[#2a3942] transition-colors group"
      >
        <div className="relative shrink-0">
          <div className="w-8 h-8 rounded-full bg-gradient-to-tr from-[#00a884] to-teal-500 p-[1px] shadow-sm">
            <div className="w-full h-full bg-white dark:bg-[#111b21] rounded-full flex items-center justify-center overflow-hidden">
              <span className="text-gray-700 dark:text-[#e9edef] font-semibold text-xs tracking-tight">{agentInitial}</span>
            </div>
          </div>
          <div className="absolute bottom-0 right-0 w-2.5 h-2.5 bg-emerald-500 border-2 border-[#e9edef] dark:border-[#202c33] rounded-full group-hover:border-gray-200 dark:group-hover:border-[#2a3942] transition-colors" />
        </div>
        <div className={cn("ml-3 flex-1 min-w-0 transition-opacity duration-200", "group-[.is-minimized]/sidebar:opacity-0 group-hover/sidebar:!opacity-100")}>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              window.dispatchEvent(new CustomEvent('open-release-notes-hub', { detail: { tab: 'mindmap', expand: true } }));
            }}
            className="text-[9.5px] font-mono text-[#00a884] hover:text-emerald-400 hover:underline opacity-95 flex items-center gap-1 truncate leading-none mb-0.5 select-none cursor-pointer" 
            title="Clique para abrir o Mapa Mental & Guia com Prints das 18 Novidades"
          >
            <span>
              {(() => {
                const version = import.meta.env.PACKAGE_VERSION || '5.2.4';
                const rawDate = import.meta.env.PACKAGE_BUILD_DATE || import.meta.env.VITE_PACKAGE_BUILD_DATE;
                if (!rawDate) return `v${version}`;
                const d = new Date(rawDate);
                if (isNaN(d.getTime())) return `v${version}`;
                const day = String(d.getDate()).padStart(2, '0');
                const month = String(d.getMonth() + 1).padStart(2, '0');
                const hours = String(d.getHours()).padStart(2, '0');
                const mins = String(d.getMinutes()).padStart(2, '0');
                return `v${version} | ${day}/${month} ${hours}:${mins}`;
              })()}
            </span>
            <span className="px-1 py-0.2 rounded bg-emerald-500/20 text-emerald-400 font-sans font-bold text-[8.5px]">
              🗺️ 18 Novidades
            </span>
          </button>
          <p className="text-[13px] font-semibold text-[#111b21] dark:text-[#e9edef] truncate leading-tight">{agentName}</p>
          {rbacSession?.rbacProfileName && (
            <div className="flex items-center gap-1 mt-0.5 min-w-0">
              <span
                title={`Perfil de Acesso: ${rbacSession.rbacProfileName}`}
                className={cn(
                  "inline-flex items-center gap-1 px-1.5 py-[1px] rounded text-[9.5px] font-bold border truncate max-w-full leading-tight",
                  getSidebarRbacBadgeClasses(rbacSession.rbacBadgeColor)
                )}
              >
                <ShieldCheck size={9} className="shrink-0" />
                <span className="truncate">{rbacSession.rbacProfileName}</span>
              </span>
            </div>
          )}
          <p className="text-[10px] text-[#54656f] dark:text-[#8696a0] truncate opacity-80 leading-tight">{currentUserEmail || ''}</p>
        </div>
        <button 
          onClick={(e) => {
            if (e && typeof e.stopPropagation === 'function') {
              e.stopPropagation();
            }
            handleLogout(e);
          }}
          className={cn("ml-2 p-2 rounded-md text-[#54656f] dark:text-[#8696a0] hover:text-[#f15c6d] hover:bg-gray-200 dark:hover:bg-[#2a3942] transition-all opacity-0 group-hover/sidebar:opacity-100 focus:opacity-100", "group-[.is-minimized]/sidebar:opacity-0 group-[.is-minimized]/sidebar:pointer-events-none group-hover/sidebar:!opacity-100 group-hover/sidebar:!pointer-events-auto")}
          title="Sair da conta"
        >
          <LogOut size={16} />
        </button>
      </div>

      {/* Context Menu das Caixas de Entrada */}
      {instanceContextMenu && createPortal(
        <div 
          className="fixed inset-0 z-[99999]" 
          onClick={(e) => { e.stopPropagation(); setInstanceContextMenu(null); }}
          onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); setInstanceContextMenu(null); }}
        >
          <div 
            className="absolute bg-[#202c33] border border-[#2a3942] rounded-xl shadow-2xl py-1.5 min-w-[275px] z-[100000] animate-in fade-in zoom-in-95 duration-100"
            style={{ 
              top: Math.max(12, Math.min(instanceContextMenu.y, window.innerHeight - 355)), 
              left: Math.max(12, Math.min(instanceContextMenu.x, window.innerWidth - 290))
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-3 py-2 border-b border-[#2a3942] mb-1 flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-[#8696a0] truncate block">{instanceContextMenu.name}</span>
              <span className={cn(
                "text-[9px] font-black uppercase px-1.5 py-0.5 rounded border shrink-0",
                isInboxAiActive(instanceContextMenu.id)
                  ? "bg-emerald-500/15 text-emerald-400 border-emerald-500/30"
                  : "bg-amber-500/10 text-amber-400 border-amber-500/25"
              )}>
                {isInboxAiActive(instanceContextMenu.id) ? '🤖 IA Ativa' : '⏸️ IA Pausada'}
              </span>
            </div>

            {/* Opção para Ativar / Pausar o Robô I.A individualmente nesta Caixa */}
            {canControlAi && (() => {
              const inboxAiActive = isInboxAiActive(instanceContextMenu.id);
              const ctxInst = instances.find(i => i.id === instanceContextMenu.id);
              const sandboxNums = String(ctxInst?.settings?.bot_test_numbers || '').trim();
              return (
                <>
                  <button
                    type="button"
                    onClick={async (e) => {
                      e.stopPropagation();
                      const targetId = instanceContextMenu.id;
                      const targetName = instanceContextMenu.name;
                      setInstanceContextMenu(null);
                      await toggleInboxAi(targetId, targetName, !inboxAiActive);
                    }}
                    className={cn(
                      "w-full text-left px-4 py-2.5 text-sm font-bold transition-colors flex items-center justify-between gap-3 border-b border-[#2a3942] cursor-pointer",
                      inboxAiActive
                        ? "bg-[#00a884]/15 hover:bg-[#00a884]/25 text-emerald-300"
                        : "bg-white/[0.03] hover:bg-[#2a3942] text-slate-200"
                    )}
                  >
                    <div className="flex items-start gap-2.5 min-w-0">
                      <Bot size={16} className={cn("shrink-0 mt-0.5", inboxAiActive ? "text-[#00a884]" : "text-amber-400")} />
                      <div className="flex flex-col min-w-0">
                        <span className="leading-tight text-xs font-extrabold">
                          {inboxAiActive ? 'Pausar Robô I.A nesta Caixa' : 'Ativar Robô I.A nesta Caixa'}
                        </span>
                        <span className="text-[10px] font-normal text-[#8696a0] leading-tight mt-0.5">
                          {inboxAiActive
                            ? (!globalAiEnabled ? 'Ativo exclusivamente nesta caixa' : 'Respondendo automaticamente nesta caixa')
                            : (!globalAiEnabled ? 'Ativar somente aqui (mantém outras pausadas)' : 'IA pausada apenas nesta caixa')}
                        </span>
                      </div>
                    </div>
                    <div
                      className={cn(
                        "w-9 h-5 rounded-full p-0.5 transition-colors shrink-0 flex items-center",
                        inboxAiActive ? "bg-[#00a884] justify-end" : "bg-[#3b4a54] justify-start"
                      )}
                    >
                      <div className="w-4 h-4 rounded-full bg-white shadow-sm" />
                    </div>
                  </button>

                  {sandboxNums.length > 0 && (
                    <button
                      type="button"
                      onClick={async (e) => {
                        e.stopPropagation();
                        const targetId = instanceContextMenu.id;
                        const targetName = instanceContextMenu.name;
                        setInstanceContextMenu(null);
                        await clearInboxSandboxFilter(targetId, targetName);
                      }}
                      className="w-full text-left px-4 py-2 text-xs font-bold text-amber-300 bg-amber-500/15 hover:bg-amber-500/25 transition-colors flex items-start gap-2.5 border-b border-[#2a3942] cursor-pointer"
                    >
                      <AlertTriangle size={14} className="text-amber-400 shrink-0 mt-0.5" />
                      <div className="flex flex-col min-w-0">
                        <span className="leading-tight">Modo Teste Ativo (só {sandboxNums})</span>
                        <span className="text-[10px] font-normal text-amber-200/80 leading-tight mt-0.5">
                          Clientes reais bloqueados • Clique p/ Liberar Todos
                        </span>
                      </div>
                    </button>
                  )}
                </>
              );
            })()}

            {canControlAi && (
            <button 
              className="w-full text-left px-4 py-2.5 text-sm font-semibold text-teal-300 bg-teal-500/10 hover:bg-teal-500/20 transition-colors flex items-start gap-2.5 border-b border-[#2a3942] cursor-pointer"
              onClick={(e) => {
                 e.stopPropagation();
                 const targetId = instanceContextMenu.id;
                 setInstanceContextMenu(null);
                 useChatStore.getState().openBulkResumeAiModal({
                   instanceIds: [targetId],
                   initialScope: 'all'
                 });
              }}
            >
              <Play size={15} className="text-teal-400 shrink-0 mt-0.5 fill-teal-400/30" />
              <div className="flex flex-col min-w-0">
                <span className="leading-tight">Despausar Clientes desta Caixa</span>
                <span className="text-[10px] font-normal text-teal-300/75 leading-tight mt-0.5">Retomar I.A em lote nesta caixa</span>
              </div>
            </button>
            )}
            {canControlAi && (
            <button 
              className="w-full text-left px-4 py-2.5 text-sm font-semibold text-emerald-300 bg-emerald-500/10 hover:bg-emerald-500/20 transition-colors flex items-start gap-2.5 border-b border-[#2a3942] mb-1 cursor-pointer"
              onClick={(e) => {
                 e.stopPropagation();
                 setDeepAnalysisTarget({ id: instanceContextMenu.id, name: instanceContextMenu.name });
                 setInstanceContextMenu(null);
              }}
            >
              <BrainCircuit size={15} className="text-emerald-400 shrink-0 mt-0.5" />
              <div className="flex flex-col min-w-0">
                <span className="leading-tight">Sincronizar Conversas no RAG</span>
                <span className="text-[10px] font-normal text-emerald-300/75 leading-tight mt-0.5">Análise Profunda • Base IA</span>
              </div>
            </button>
            )}
            <button 
              className="w-full text-left px-4 py-2 text-sm text-[#d1d7db] hover:bg-[#2a3942] transition-colors flex items-center gap-2"
              onClick={async (e) => {
                 e.stopPropagation();
                 const instId = instanceContextMenu.id;
                 const isEnabled = notifPrefs[instId]?.is_enabled !== false;
                 const updated = await toggleInboxNotification(tenantId, currentUserId, instId, !isEnabled);
                 setNotifPrefs(prev => ({ ...prev, [instId]: updated }));
                 setInstanceContextMenu(null);
              }}
            >
              {notifPrefs[instanceContextMenu.id]?.is_enabled !== false ? (
                <>
                  <BellOff size={14} className="text-red-400" />
                  <span>Silenciar Notificações</span>
                </>
              ) : (
                <>
                  <Bell size={14} className="text-emerald-400" />
                  <span>Ativar Notificações</span>
                </>
              )}
            </button>
            {canViewInstances && (
            <button 
              className="w-full text-left px-4 py-2 text-sm text-[#d1d7db] hover:bg-[#2a3942] transition-colors flex items-center gap-2"
              onClick={(e) => {
                 e.stopPropagation();
                 navigate(`/settings/inboxes/${instanceContextMenu.id}?tab=notifications`);
                 setInstanceContextMenu(null);
              }}
            >
              <Settings size={14} />
              Configurar Notificações
            </button>
            )}
            <button 
              className="w-full text-left px-4 py-2 text-sm text-[#d1d7db] hover:bg-[#2a3942] transition-colors flex items-center gap-2"
              onClick={async (e) => {
                 e.stopPropagation();
                 const instName = instanceContextMenu.name;
                 setInstanceContextMenu(null);
                 window.dispatchEvent(new CustomEvent('toast', { 
                   detail: { message: `Sincronizando conversas da caixa ${instName}...`, type: 'info' } 
                 }));
                 try {
                   await useChatStore.getState().syncMissedMessages();
                   window.dispatchEvent(new CustomEvent('toast', { 
                     detail: { message: `Conversas da caixa ${instName} sincronizadas com sucesso!`, type: 'success' } 
                   }));
                 } catch (err: any) {
                   window.dispatchEvent(new CustomEvent('toast', { 
                     detail: { message: `Erro ao sincronizar conversas: ${err?.message || 'Falha de conexão'}`, type: 'error' } 
                   }));
                 }
              }}
            >
              <RefreshCw size={14} className="text-cyan-400" />
              Sincronizar Conversas
            </button>
            <button 
              className="w-full text-left px-4 py-2 text-sm text-[#d1d7db] hover:bg-[#2a3942] transition-colors flex items-center gap-2"
              onClick={(e) => {
                 e.stopPropagation();
                 setManageGroupsTarget({ id: instanceContextMenu.id, name: instanceContextMenu.name });
                 setInstanceContextMenu(null);
              }}
            >
              <Users size={14} className="text-[#00a884]" />
              Ativar Grupos
            </button>
            <button 
              className="w-full text-left px-4 py-2 text-sm text-[#d1d7db] hover:bg-[#2a3942] transition-colors flex items-center gap-2 border-t border-[#2a3942] mt-1 pt-2"
              onClick={(e) => {
                 e.stopPropagation();
                 useChatStore.getState().openQRModal(instanceContextMenu.id);
                 setInstanceContextMenu(null);
              }}
            >
              <QrCode size={14} />
              Gerenciar Conexão
            </button>
          </div>
        </div>,
        document.body
      )}

      {/* Menu suspenso (Context Menu) para Minhas Conversas */}
      {myConversationsMenu && createPortal(
        <div 
          className="fixed inset-0 z-[99999]" 
          onClick={(e) => { e.stopPropagation(); setMyConversationsMenu(null); }}
          onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); setMyConversationsMenu(null); }}
        >
          <div 
            className="absolute bg-[#202c33] border border-[#2a3942] rounded-lg shadow-xl py-1 min-w-[200px] z-[100000] animate-in fade-in zoom-in-95 duration-100"
            style={{ 
              top: Math.min(myConversationsMenu.y, window.innerHeight - 100), 
              left: Math.min(myConversationsMenu.x, window.innerWidth - 200)
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-3 py-2 border-b border-[#2a3942] mb-1">
              <span className="text-xs font-semibold text-[#8696a0] truncate block">Minhas Conversas</span>
            </div>
            <button 
              className="w-full text-left px-4 py-2 text-sm text-red-400 hover:bg-[#2a3942] hover:text-red-500 transition-colors flex items-center gap-2"
              onClick={async (e) => {
                 e.stopPropagation();
                 setMyConversationsMenu(null);
                 
                 const confirmed = window.confirm("Tem certeza que deseja marcar TODAS as suas conversas atribuídas como resolvidas?");
                 if (confirmed) {
                    try {
                       const res = await useChatStore.getState().resolveAllConversations(true);
                       alert(`${res?.count || 0} conversas foram resolvidas com sucesso.`);
                    } catch (err) {
                       console.error("Erro ao resolver conversas:", err);
                    }
                 }
              }}
            >
              <CheckCircle2 size={14} />
              Fechar Todas as Conversas
            </button>
          </div>
        </div>,
        document.body
      )}

{/* 
      // Tailwind custom utility pra rolagem discreta que usaremos globalmente em index.css futuramente.
*/}
      <style>{`
        .styled-scrollbar::-webkit-scrollbar {
          width: 4px;
        }
        .styled-scrollbar::-webkit-scrollbar-track {
          background: transparent;
        }
        .styled-scrollbar::-webkit-scrollbar-thumb {
          background: ${theme === 'dark' ? '#2a3942' : '#cbd5e1'};
          border-radius: 4px;
        }
        .styled-scrollbar:hover::-webkit-scrollbar-thumb {
          background: ${theme === 'dark' ? '#3b4a54' : '#94a3b8'};
        }
      `}</style>
      <KanbanBoardCreator 
        isOpen={isBoardCreatorOpen} 
        onClose={() => setIsBoardCreatorOpen(false)} 
        onCreated={() => {
          setIsBoardCreatorOpen(false);
          useChatStore.getState().fetchCrmBoards();
        }}
      />
      <AgentSettingsModal
        isOpen={isAgentSettingsOpen}
        onClose={() => setIsAgentSettingsOpen(false)}
        defaultTab={agentSettingsTab}
      />
      <CreateInboxModal
        isOpen={isCreateInboxModalOpen}
        onClose={() => setIsCreateInboxModalOpen(false)}
      />
      <ManageGroupsModal
        isOpen={Boolean(manageGroupsTarget)}
        onClose={() => setManageGroupsTarget(null)}
        instanceId={manageGroupsTarget?.id || null}
        instanceName={manageGroupsTarget?.name || null}
      />
      <InboxDeepAnalysisModal
        isOpen={Boolean(deepAnalysisTarget)}
        onClose={() => setDeepAnalysisTarget(null)}
        tenantId={tenantId || ''}
        companyName={tenantInfo?.name || currentCompanyContext?.name}
        instanceId={deepAnalysisTarget?.id || ''}
        instanceName={deepAnalysisTarget?.name || ''}
      />

      {/* Modal de Auditoria do Robô I.A */}
      {showAiAuditModal && (
        <div 
          className="fixed inset-0 z-[9999] bg-black/60 backdrop-blur-sm flex items-center justify-center p-4 animate-in fade-in duration-200"
          onClick={() => setShowAiAuditModal(false)}
        >
          <div 
            className="bg-white dark:bg-[#1f2c34] border border-gray-200 dark:border-[#2a3942] rounded-2xl shadow-2xl w-full max-w-sm overflow-hidden animate-in zoom-in-95 duration-200"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Header */}
            <div className="flex items-center justify-between p-4 border-b border-gray-100 dark:border-[#2a3942]/60 bg-gray-50/50 dark:bg-[#111b21]/40">
              <div className="flex items-center gap-2.5">
                <div className={cn(
                  "p-2 rounded-xl flex items-center justify-center shadow-inner",
                  globalAiEnabled ? "bg-[#00a884]/15 text-[#00a884]" : "bg-amber-500/15 text-amber-500"
                )}>
                  <Bot size={18} />
                </div>
                <div>
                  <h3 className="text-sm font-semibold text-gray-900 dark:text-white">Auditoria do Robô I.A</h3>
                  <p className="text-[11px] text-gray-500 dark:text-[#8696a0]">Status operacional global</p>
                </div>
              </div>
              <button 
                onClick={() => setShowAiAuditModal(false)}
                className="p-1.5 rounded-lg text-gray-400 hover:text-gray-600 dark:hover:text-white hover:bg-gray-100 dark:hover:bg-[#2a3942] transition"
              >
                <X size={16} />
              </button>
            </div>

            {/* Conteúdo */}
            <div className="p-5 space-y-4">
              {/* Status Badge */}
              <div className="flex items-center justify-between p-3 rounded-xl bg-gray-50 dark:bg-[#111b21]/60 border border-gray-100 dark:border-[#2a3942]/40">
                <span className="text-xs text-gray-600 dark:text-gray-400 font-medium">Status Atual</span>
                <span className={cn(
                  "inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold shadow-sm",
                  globalAiEnabled 
                    ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20" 
                    : "bg-amber-500/15 text-amber-600 dark:text-amber-400 border border-amber-500/20"
                )}>
                  <span className={cn("w-1.5 h-1.5 rounded-full", globalAiEnabled ? "bg-emerald-500 animate-pulse" : "bg-amber-500")} />
                  {globalAiEnabled ? "Ativo (Respondendo)" : "Inativo (Pausado)"}
                </span>
              </div>

              {/* Detalhes de Auditoria */}
              <div className="space-y-2.5 text-xs">
                <div className="flex justify-between items-center py-1.5 border-b border-gray-100 dark:border-[#2a3942]/30">
                  <span className="text-gray-500 dark:text-[#8696a0]">Última alteração por:</span>
                  <span className="font-semibold text-gray-800 dark:text-gray-200">{auditDataFormatted.operator}</span>
                </div>
                <div className="flex justify-between items-center py-1.5 border-b border-gray-100 dark:border-[#2a3942]/30">
                  <span className="text-gray-500 dark:text-[#8696a0]">Data:</span>
                  <span className="font-semibold text-gray-800 dark:text-gray-200">{auditDataFormatted.date}</span>
                </div>
                <div className="flex justify-between items-center py-1.5 border-b border-gray-100 dark:border-[#2a3942]/30">
                  <span className="text-gray-500 dark:text-[#8696a0]">Horário:</span>
                  <span className="font-semibold text-gray-800 dark:text-gray-200">{auditDataFormatted.time}</span>
                </div>
              </div>
            </div>

            {/* Footer */}
            <div className="p-3 bg-gray-50 dark:bg-[#111b21]/60 border-t border-gray-100 dark:border-[#2a3942]/40 flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={async () => {
                  setShowAiAuditModal(false);
                  if (tenantId) {
                    await runAiDiagnostics(tenantId);
                    setShowAiDiagnosticsModal(true);
                  }
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-[#00a884]/15 hover:bg-[#00a884]/25 text-[#00a884] border border-[#00a884]/30 transition"
              >
                <ShieldCheck size={14} />
                <span>Testar Prontidão</span>
              </button>
              <button
                onClick={() => setShowAiAuditModal(false)}
                className="px-4 py-1.5 rounded-lg text-xs font-semibold bg-gray-200 dark:bg-[#2a3942] hover:bg-gray-300 dark:hover:bg-[#3b4a54] text-gray-800 dark:text-gray-200 transition"
              >
                Fechar
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal Completo de Diagnóstico & Health Check do Robô I.A */}
      <AiDiagnosticsModal
        isOpen={showAiDiagnosticsModal}
        onClose={() => setShowAiDiagnosticsModal(false)}
        report={aiDiagnosticsReport}
        tenantId={tenantId || ''}
        onRecheck={(newReport) => {}}
        onToggleAi={(st) => toggleGlobalAi(st)}
        globalAiEnabled={globalAiEnabled}
      />

      {/* Modal Global de Recado / Pausa Programada por Período da IA */}
      <AiPeriodNoticeModal
        isOpen={showAiPeriodNoticeModal}
        onClose={() => setShowAiPeriodNoticeModal(false)}
        tenantId={tenantId}
        fallbackSettings={currentCompanyContext?.settings || null}
        onSaved={(confirmedSettings) => {
          setCurrentCompanyContext((prev: any) =>
            prev ? { ...prev, settings: confirmedSettings } : prev
          );
        }}
      />
      </div>
    </SidebarContext.Provider>
  );
}


// --- AUX COMPONENTS ---

function NavItem({ 
  icon, 
  title, 
  badge, 
  isActive = false, 
  isSub = false, 
  actionNode,
  alwaysShowAction = false,
  className,
  onClick 
}: { 
  icon?: React.ReactNode, 
  title: React.ReactNode, 
  badge?: string, 
  isActive?: boolean, 
  isSub?: boolean,
  actionNode?: React.ReactNode,
  alwaysShowAction?: boolean,
  className?: string,
  onClick?: () => void
}) {
  const { onClose } = React.useContext(SidebarContext);

  const handleClick = (e: React.MouseEvent) => {
    if (onClick) {
      onClick();
    }
    onClose?.();
  };

  return (
    <div 
      onClick={handleClick}
      title={typeof title === 'string' ? title : undefined}
      className={cn(
        "flex items-center justify-between px-3 py-1.5 rounded-md cursor-pointer transition-colors group relative",
        isActive ? "bg-gray-200 dark:bg-[#202c33]" : "hover:bg-gray-200/50 dark:hover:bg-[#202c33]/60",
        isSub ? "ml-4 pl-3 border-l border-gray-200 dark:border-[#2a3942] hover:border-gray-400 dark:hover:border-[#8696a0]" : "",
        isActive && isSub ? "border-[#00a884] bg-gray-200 dark:bg-[#202c33]" : "",
        className
      )}
    >
      <div className="flex items-center min-w-0 gap-3 flex-1">
        {icon && <span className={cn("shrink-0", isActive ? "text-[#111b21] dark:text-[#e9edef]" : "text-[#54656f] dark:text-[#8696a0] group-hover:text-[#111b21] dark:group-hover:text-[#d1d7db]")}>{icon}</span>}
        {!icon && isSub && (
          <div className={cn(
            "w-1.5 h-1.5 rounded-full shrink-0 transition-colors",
            isActive ? "bg-[#00a884]" : "bg-gray-300 dark:bg-[#2a3942] group-hover:bg-gray-400 dark:group-hover:bg-[#8696a0]"
          )} />
        )}
        <span className={cn(
          "tracking-tight flex-1 min-w-0 overflow-hidden transition-all duration-200", 
          typeof title === 'string' && "truncate",
          isActive ? "text-[#111b21] dark:text-[#e9edef] font-semibold" : "text-[#54656f] dark:text-[#aebac1] group-hover:text-[#111b21] dark:group-hover:text-[#d1d7db]",
          isSub && !icon ? "text-[13px]" : "text-[14px]",
          "group-[.is-minimized]/sidebar:opacity-0 group-[.is-minimized]/sidebar:w-0 group-hover/sidebar:!opacity-100 group-hover/sidebar:!w-auto"
        )}>
          {title}
        </span>
      </div>
      
      <div className={cn(
        "flex items-center gap-1.5 shrink-0 ml-2 transition-all duration-200", 
        "group-[.is-minimized]/sidebar:opacity-0 group-[.is-minimized]/sidebar:w-0 group-[.is-minimized]/sidebar:pointer-events-none group-[.is-minimized]/sidebar:overflow-hidden",
        "group-hover/sidebar:!opacity-100 group-hover/sidebar:!w-auto group-hover/sidebar:!pointer-events-auto"
      )}>
         {actionNode && (
            <div className={cn(alwaysShowAction ? "opacity-100" : "opacity-0 group-hover:opacity-100 transition-opacity")}>
               {actionNode}
            </div>
         )}
         {badge && (
           <span className="bg-gray-200 dark:bg-[#2a3942] text-gray-700 dark:text-[#d1d7db] text-[10px] px-1.5 py-0.5 rounded-full font-mono">
             {badge}
           </span>
         )}
      </div>
      
      {/* Indicador de ativo (famoso trancinho no canto no chatwoot original) */}
      {isActive && !isSub && (
        <div className="absolute left-0 top-1/2 -translate-y-1/2 w-1 h-3/5 bg-[#00a884] rounded-r-full shadow-[0_0_8px_rgba(0,168,132,0.6)]" />
      )}
    </div>
  );
}

function CollapsibleSection({ 
  title, 
  icon, 
  isOpen, 
  onToggle, 
  isActive = false,
  children 
}: { 
  title: string, 
  icon?: React.ReactNode, 
  isOpen: boolean, 
  onToggle: () => void, 
  isActive?: boolean,
  children: React.ReactNode 
}) {
  return (
    <div className="mb-0.5">
      <div 
        onClick={onToggle}
        title={title}
        className={cn(
          "flex items-center justify-between px-3 py-1.5 rounded-md cursor-pointer transition-colors group relative",
          isActive
            ? "bg-gray-200/70 dark:bg-[#202c33]/80"
            : "hover:bg-gray-200/50 dark:hover:bg-[#202c33]/60"
        )}
      >
        <div className="flex items-center gap-3">
          {icon && <span className={cn("shrink-0 transition-colors", isActive ? "text-[#111b21] dark:text-[#e9edef]" : "text-[#54656f] dark:text-[#8696a0] group-hover:text-[#111b21] dark:group-hover:text-[#d1d7db]")}>{icon}</span>}
          <span className={cn(
            "text-[14px] tracking-tight transition-all duration-200",
            isActive
              ? "text-[#111b21] dark:text-[#e9edef] font-semibold"
              : "text-[#54656f] dark:text-[#aebac1] group-hover:text-[#111b21] dark:group-hover:text-[#d1d7db]",
            "group-[.is-minimized]/sidebar:opacity-0 group-[.is-minimized]/sidebar:w-0 group-[.is-minimized]/sidebar:hidden group-hover/sidebar:!opacity-100 group-hover/sidebar:!w-auto group-hover/sidebar:!inline"
          )}>{title}</span>
        </div>
        <div className={cn("text-[#54656f] dark:text-[#8696a0]", "group-[.is-minimized]/sidebar:hidden group-hover/sidebar:!block")}>
          {isOpen ? <ChevronDown size={14} className="opacity-70 group-hover:opacity-100 transition-all" /> : <ChevronRight size={14} className="opacity-70 group-hover:opacity-100 transition-all" />}
        </div>
        {isActive && (
          <div className="absolute left-0 top-1/2 -translate-y-1/2 w-1 h-3/5 bg-[#00a884] rounded-r-full shadow-[0_0_8px_rgba(0,168,132,0.6)]" />
        )}
      </div>
      <div className={cn(
        "grid transition-all duration-200 ease-in-out",
        isOpen ? "grid-rows-[1fr] opacity-100 mt-1" : "grid-rows-[0fr] opacity-0"
      )}>
        <div className="overflow-hidden space-y-0.5">
          {children}
        </div>
      </div>
    </div>
  );
}

// Icone mock do WhatsApp (visto que lucide não tem oficial, mas a gnt tenta contornar)
const Brands = {
  WhatsApp: ({size}: {size:number}) => (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M3 21l1.65-3.8a9 9 0 1 1 3.4 2.9L3 21" />
      <path d="M9 10a.5.5 0 0 0 1 0V9a.5.5 0 0 0-1 0v1a5 5 0 0 0 5 5h1a.5.5 0 0 0 0-1h-1a.5.5 0 0 0 0 1" />
    </svg>
  )
}

function LabelDot({ color }: { color: string }) {
  const isHex = color?.startsWith('#');
  return <div className={cn("w-2 h-2 rounded-full shadow-sm", !isHex && color)} style={isHex ? { backgroundColor: color } : undefined} />;
}

function getSidebarRbacBadgeClasses(color?: RbacBadgeColor | null): string {
  switch (color) {
    case 'emerald':
      return 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30';
    case 'blue':
      return 'bg-blue-500/15 text-blue-700 dark:text-blue-300 border-blue-500/30';
    case 'amber':
      return 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30';
    case 'indigo':
      return 'bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 border-indigo-500/30';
    case 'purple':
      return 'bg-purple-500/15 text-purple-700 dark:text-purple-300 border-purple-500/30';
    case 'rose':
      return 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/30';
    case 'cyan':
      return 'bg-cyan-500/15 text-cyan-700 dark:text-cyan-300 border-cyan-500/30';
    default:
      return 'bg-slate-500/15 text-slate-700 dark:text-slate-300 border-slate-500/30';
  }
}
