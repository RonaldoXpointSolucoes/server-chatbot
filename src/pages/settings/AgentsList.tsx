import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Search,
  Edit3,
  Trash2,
  Shield,
  ShieldCheck,
  Users,
  UserCheck,
  UserX,
  Loader2,
  AlertTriangle,
  Building,
  Plus,
  Globe,
  KeyRound,
  Activity,
  History,
  Copy,
  Eye,
  RefreshCw,
  MapPin,
  Clock,
  Inbox,
  ExternalLink,
  ChevronDown,
  ChevronRight,
  Lock,
  CheckCircle2,
  Ban,
  PlayCircle
} from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { useChatStore } from '../../store/chatStore';
import { supabase, masterSupabase } from '../../services/supabase';
import { AgentModal } from '../../components/modals/AgentModal';
import { RbacProfileEditorModal } from '../../components/modals/RbacProfileEditorModal';
import { UserSecurityDossierModal } from '../../components/modals/UserSecurityDossierModal';
import {
  RBAC_MODULES_CATALOG,
  filterTenantScopedUsers,
  hasModulePermission,
  isMasterPlatformAdmin,
  resolveEffectivePermissions
} from '../../utils/rbacEngine.mjs';
import {
  consumeTenantGoogleOAuthCallback,
  isTenantGoogleOAuthCallbackLocation,
  startTenantGoogleOAuth,
  verifyGoogleOAuthIdentity
} from '../../utils/tenantGoogleOAuth';
import {
  ActiveRbacSession,
  RBAC_UPDATED_EVENT,
  TenantRbacProfile,
  TenantRbacUserRecord,
  TenantSecurityAuditLogRecord,
  deleteTenantCustomProfile,
  deleteTenantRbacUser,
  fetchTenantRbacProfiles,
  fetchTenantRbacUsers,
  fetchTenantSecurityAuditLogs,
  linkGoogleToTenantUser,
  readActiveRbacSession,
  refreshCurrentUserRbacContext,
  setTenantUserActiveStatus
} from '../../services/rbacService';

type EnterpriseAgentsTab = 'users' | 'profiles' | 'audit';
type AuditQuickFilter =
  | 'all'
  | 'logins_google'
  | 'user_lifecycle'
  | 'rbac_profiles'
  | 'denied_blocks'
  | 'sensitive_modules';

const BADGE_PILL_CLASSES: Record<string, string> = {
  emerald: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30',
  blue: 'bg-blue-500/15 text-blue-700 dark:text-blue-300 border-blue-500/30',
  amber: 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30',
  slate: 'bg-slate-500/15 text-slate-700 dark:text-slate-300 border-slate-500/30',
  indigo: 'bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 border-indigo-500/30',
  purple: 'bg-purple-500/15 text-purple-700 dark:text-purple-300 border-purple-500/30',
  rose: 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/30',
  cyan: 'bg-cyan-500/15 text-cyan-700 dark:text-cyan-300 border-cyan-500/30'
};

function emitToast(type: 'success' | 'error' | 'info', message: string) {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('toast', { detail: { type, message } }));
  }
}

function formatRelativeTimePtBr(iso?: string | null): string {
  if (!iso) return 'sem registro';
  const ts = new Date(iso).getTime();
  if (Number.isNaN(ts)) return 'sem registro';
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return 'agora mesmo';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `há ${diffMin} min`;
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24) return `há ${diffHours}h`;
  const diffDays = Math.floor(diffHours / 24);
  if (diffDays < 30) return `há ${diffDays} dia${diffDays > 1 ? 's' : ''}`;
  return new Date(iso).toLocaleDateString('pt-BR');
}

function formatDateTimePtBr(iso?: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  });
}

function summarizeBrowserDevice(ua?: string | null): string {
  if (!ua) return '—';
  const browser =
    /Edg\//i.test(ua)
      ? 'Edge'
      : /Chrome\//i.test(ua)
        ? 'Chrome'
        : /Firefox\//i.test(ua)
          ? 'Firefox'
          : /Safari\//i.test(ua)
            ? 'Safari'
            : 'Web';
  const os =
    /Windows/i.test(ua)
      ? 'Windows'
      : /Android/i.test(ua)
        ? 'Android'
        : /iPhone|iPad|iOS/i.test(ua)
          ? 'iOS'
          : /Mac OS/i.test(ua)
            ? 'macOS'
            : /Linux/i.test(ua)
              ? 'Linux'
              : '';
  return os ? `${browser} (${os})` : browser;
}

export default function AgentsList() {
  const navigate = useNavigate();
  const { fetchTenantAgents, tenantInfo } = useChatStore(
    useShallow((s) => ({
      fetchTenantAgents: s.fetchTenantAgents,
      tenantInfo: s.tenantInfo
    }))
  );

  const activeTenantId = useMemo(() => {
    if (tenantInfo?.id) return tenantInfo.id;
    if (typeof window !== 'undefined') {
      return (
        localStorage.getItem('current_tenant_id') ||
        sessionStorage.getItem('current_tenant_id') ||
        ''
      );
    }
    return '';
  }, [tenantInfo?.id]);

  const currentUserEmail =
    typeof window !== 'undefined'
      ? localStorage.getItem('current_user_email') || sessionStorage.getItem('current_user_email')
      : null;
  const currentUserRole =
    typeof window !== 'undefined'
      ? localStorage.getItem('current_user_role') ||
        sessionStorage.getItem('current_user_role') ||
        'agent'
      : 'agent';

  // Live RBAC session subscription
  const [rbacSession, setRbacSession] = useState<ActiveRbacSession | null>(() =>
    readActiveRbacSession()
  );

  useEffect(() => {
    const syncRbac = () => setRbacSession(readActiveRbacSession());
    window.addEventListener(RBAC_UPDATED_EVENT, syncRbac);
    return () => window.removeEventListener(RBAC_UPDATED_EVENT, syncRbac);
  }, []);

  useEffect(() => {
    if (!activeTenantId) return;
    refreshCurrentUserRbacContext(activeTenantId)
      .then(() => setRbacSession(readActiveRbacSession()))
      .catch(() => {});
  }, [activeTenantId]);

  const showMasterPlatformButton = useMemo(
    () => isMasterPlatformAdmin(currentUserEmail, currentUserRole),
    [currentUserEmail, currentUserRole]
  );

  const effectivePermissions = useMemo(() => {
    if (rbacSession?.permissions) return rbacSession.permissions;
    return resolveEffectivePermissions({
      legacyRole: currentUserRole,
      isMasterAdmin: showMasterPlatformButton
    });
  }, [rbacSession, currentUserRole, showMasterPlatformButton]);

  const canCreateEditUsers =
    showMasterPlatformButton ||
    Boolean(rbacSession?.isCompanyOwner) ||
    hasModulePermission(effectivePermissions, 'users_rbac', 'create_edit');

  const canDeleteManageUsers =
    showMasterPlatformButton ||
    Boolean(rbacSession?.isCompanyOwner) ||
    hasModulePermission(effectivePermissions, 'users_rbac', 'delete_manage');

  // Tabs & Data State
  const [activeTab, setActiveTab] = useState<EnterpriseAgentsTab>('users');
  const [users, setUsers] = useState<TenantRbacUserRecord[]>([]);
  const [profiles, setProfiles] = useState<TenantRbacProfile[]>([]);
  const [auditLogs, setAuditLogs] = useState<TenantSecurityAuditLogRecord[]>([]);
  const [instanceLabelsById, setInstanceLabelsById] = useState<Record<string, string>>({});
  const [companyLabelsById, setCompanyLabelsById] = useState<Record<string, string>>({});
  const [isLoading, setIsLoading] = useState(false);

  // Tab 1 Filters
  const [userSearch, setUserSearch] = useState('');
  const [profileFilter, setProfileFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'suspended'>('all');
  const [authFilter, setAuthFilter] = useState<'all' | 'password' | 'google'>('all');
  const [linkingGoogleUserId, setLinkingGoogleUserId] = useState<string | null>(null);

  // Tab 3 Filters
  const [auditSearch, setAuditSearch] = useState('');
  const [auditCategoryFilter, setAuditCategoryFilter] = useState<AuditQuickFilter>('all');
  const [expandedAuditIds, setExpandedAuditIds] = useState<Record<string, boolean>>({});

  // Modals State
  const [isUserModalOpen, setIsUserModalOpen] = useState(false);
  const [userToEdit, setUserToEdit] = useState<TenantRbacUserRecord | null>(null);

  const [dossierUser, setDossierUser] = useState<TenantRbacUserRecord | null>(null);

  const [isProfileEditorOpen, setIsProfileEditorOpen] = useState(false);
  const [profileToEdit, setProfileToEdit] = useState<TenantRbacProfile | null>(null);
  const [profileBaseCloneId, setProfileBaseCloneId] = useState<string | null>(null);
  const [profilePreviewReadOnly, setProfilePreviewReadOnly] = useState(false);

  // Status Suspend / Reactivate Modal
  const [statusToggleTarget, setStatusToggleTarget] = useState<TenantRbacUserRecord | null>(null);
  const [suspendReason, setSuspendReason] = useState('');
  const [isTogglingStatus, setIsTogglingStatus] = useState(false);

  // Delete User Modal (with mandatory audit reason)
  const [userToDelete, setUserToDelete] = useState<TenantRbacUserRecord | null>(null);
  const [deleteUserReason, setDeleteUserReason] = useState('');
  const [isDeletingUser, setIsDeletingUser] = useState(false);

  // Delete Custom Profile Modal (with safe fallback profile selector)
  const [profileToDelete, setProfileToDelete] = useState<TenantRbacProfile | null>(null);
  const [fallbackProfileId, setFallbackProfileId] = useState<string>('system_agent');
  const [isDeletingProfile, setIsDeletingProfile] = useState(false);

  const loadAllTenantData = useCallback(async () => {
    if (!activeTenantId) return;
    setIsLoading(true);
    try {
      const db = masterSupabase || supabase;
      const [fetchedUsers, fetchedProfiles, fetchedLogs, instRes, compRes] = await Promise.all([
        fetchTenantRbacUsers(activeTenantId),
        fetchTenantRbacProfiles(activeTenantId),
        fetchTenantSecurityAuditLogs(activeTenantId, { limit: 250 }),
        db
          .from('whatsapp_instances')
          .select('id, display_name')
          .eq('tenant_id', activeTenantId),
        db.from('companies').select('id, name').eq('id', activeTenantId)
      ]);

      // Defensive double multi-tenant isolation filter
      const strictlyScopedUsers = filterTenantScopedUsers(fetchedUsers, activeTenantId);
      setUsers(strictlyScopedUsers);
      setProfiles(fetchedProfiles);
      setAuditLogs(fetchedLogs);

      if (instRes.data) {
        const iMap: Record<string, string> = {};
        for (const row of instRes.data) {
          iMap[row.id] = row.display_name || row.id;
        }
        setInstanceLabelsById(iMap);
      }
      if (compRes.data) {
        const cMap: Record<string, string> = {};
        for (const row of compRes.data) {
          cMap[row.id] = row.name || row.id;
        }
        setCompanyLabelsById(cMap);
      }

      fetchTenantAgents();
    } catch (err: any) {
      console.error('Erro ao carregar central RBAC & Usuários:', err);
      emitToast('error', err?.message || 'Falha ao carregar usuários e perfis da empresa.');
    } finally {
      setIsLoading(false);
    }
  }, [activeTenantId, fetchTenantAgents]);

  useEffect(() => {
    if (activeTenantId) {
      loadAllTenantData();
    }
  }, [activeTenantId, loadAllTenantData]);

  // Handle same-tab mobile/PWA Google OAuth link callback (`returnPath: '/settings/agents'`)
  useEffect(() => {
    if (!activeTenantId || !isTenantGoogleOAuthCallbackLocation()) return;

    consumeTenantGoogleOAuthCallback()
      .then(async ({ payload, error, handledInPopup }) => {
        if (handledInPopup) return;
        if (error) {
          emitToast('error', error);
          return;
        }
        if (
          payload?.accessToken &&
          payload.mode === 'link_user' &&
          payload.targetUserId &&
          (!payload.tenantId || payload.tenantId === activeTenantId)
        ) {
          const verified = await verifyGoogleOAuthIdentity(payload.accessToken);
          const updated = await linkGoogleToTenantUser(activeTenantId, payload.targetUserId, {
            email: verified.email,
            googleSub: verified.googleSub,
            avatarUrl: verified.avatarUrl,
            fullName: verified.fullName
          });
          emitToast(
            'success',
            `Conta Google (${verified.email}) vinculada com sucesso a ${updated.fullName}!`
          );
          await loadAllTenantData();
        }
      })
      .catch((err: any) => {
        emitToast('error', err?.message || 'Falha ao vincular Conta Google.');
      });
  }, [activeTenantId, loadAllTenantData]);

  /**
   * 1-Click synchronous Google OAuth link directly from user row
   */
  const handleQuickLinkGoogle = (targetUser: TenantRbacUserRecord) => {
    if (!activeTenantId || !canCreateEditUsers) return;
    setLinkingGoogleUserId(targetUser.id);

    startTenantGoogleOAuth({
      mode: 'link_user',
      tenantId: activeTenantId,
      targetUserId: targetUser.id,
      returnPath: '/settings/agents'
    })
      .then(async (payload) => {
        if (!payload?.accessToken) return;
        const verified = await verifyGoogleOAuthIdentity(payload.accessToken);
        await linkGoogleToTenantUser(activeTenantId, targetUser.id, {
          email: verified.email,
          googleSub: verified.googleSub,
          avatarUrl: verified.avatarUrl,
          fullName: verified.fullName
        });
        emitToast(
          'success',
          `Conta Google (${verified.email}) vinculada a ${targetUser.fullName}!`
        );
        await loadAllTenantData();
      })
      .catch((err: any) => {
        emitToast('error', err?.message || 'Vínculo Google cancelado ou inválido.');
      })
      .finally(() => {
        setLinkingGoogleUserId(null);
      });
  };

  // KPI Metrics (Strictly scoped to activeTenantId)
  const kpis = useMemo(() => {
    const now = Date.now();
    const dayMs = 24 * 60 * 60 * 1000;
    let activeCount = 0;
    let suspendedCount = 0;
    let googleLinkedCount = 0;
    let onlineNowCount = 0;
    let activeLast24hCount = 0;

    for (const u of users) {
      if (u.isActive) activeCount += 1;
      else suspendedCount += 1;
      if (u.isGoogleLinked) googleLinkedCount += 1;
      if (u.isOnlineNow && u.isActive) onlineNowCount += 1;
      const lastTs = u.lastActiveAt
        ? new Date(u.lastActiveAt).getTime()
        : u.lastLoginAt
          ? new Date(u.lastLoginAt).getTime()
          : 0;
      if (lastTs > 0 && now - lastTs <= dayMs) {
        activeLast24hCount += 1;
      }
    }

    return {
      total: users.length,
      activeCount,
      suspendedCount,
      googleLinkedCount,
      onlineNowCount,
      activeLast24hCount
    };
  }, [users]);

  const filteredUsers = useMemo(() => {
    const q = userSearch.trim().toLowerCase();
    return users.filter((u) => {
      if (statusFilter === 'active' && !u.isActive) return false;
      if (statusFilter === 'suspended' && u.isActive) return false;
      if (authFilter === 'password' && !u.hasPassword) return false;
      if (authFilter === 'google' && !u.isGoogleLinked) return false;
      if (
        profileFilter !== 'all' &&
        u.rbacProfileId !== profileFilter &&
        u.rbacProfileUuid !== profileFilter
      ) {
        return false;
      }
      if (!q) return true;
      return (
        u.fullName.toLowerCase().includes(q) ||
        u.email.toLowerCase().includes(q) ||
        (u.googleEmail || '').toLowerCase().includes(q) ||
        u.rbacProfileName.toLowerCase().includes(q) ||
        (u.lastActiveActivityPtBr || '').toLowerCase().includes(q) ||
        (u.collaboratorName || '').toLowerCase().includes(q)
      );
    });
  }, [users, userSearch, statusFilter, authFilter, profileFilter]);

  const { systemAndTemplateProfiles, customTenantProfiles } = useMemo(() => {
    const sys: TenantRbacProfile[] = [];
    const custom: TenantRbacProfile[] = [];
    for (const p of profiles) {
      if (p.isSystem || p.isTemplate) {
        sys.push(p);
      } else if (!p.tenantId || p.tenantId === activeTenantId) {
        custom.push(p);
      }
    }
    return { systemAndTemplateProfiles: sys, customTenantProfiles: custom };
  }, [profiles, activeTenantId]);

  const filteredAuditLogs = useMemo(() => {
    const q = auditSearch.trim().toLowerCase();
    return auditLogs.filter((log) => {
      if (auditCategoryFilter === 'logins_google') {
        if (
          log.eventCategory !== 'auth' &&
          log.eventCategory !== 'session' &&
          log.eventCategory !== 'workspace_switch' &&
          !/google|login/i.test(log.eventAction)
        ) {
          return false;
        }
      } else if (auditCategoryFilter === 'user_lifecycle') {
        if (
          log.eventCategory !== 'user_lifecycle' &&
          log.eventCategory !== 'permission_change'
        ) {
          return false;
        }
      } else if (auditCategoryFilter === 'rbac_profiles') {
        if (log.eventCategory !== 'rbac_profile') return false;
      } else if (auditCategoryFilter === 'denied_blocks') {
        if (
          log.severity === 'info' &&
          !/denied|blocked|suspend|deactivat|revog/i.test(log.eventAction)
        ) {
          return false;
        }
      } else if (auditCategoryFilter === 'sensitive_modules') {
        if (
          log.eventCategory !== 'sensitive_access' &&
          !/folha|provisoes|conferencia-caixa|agents|logs/i.test(log.routePath || '')
        ) {
          return false;
        }
      }

      if (!q) return true;
      return (
        (log.actorName || '').toLowerCase().includes(q) ||
        (log.actorEmail || '').toLowerCase().includes(q) ||
        (log.targetLabel || '').toLowerCase().includes(q) ||
        (log.summaryPtBr || '').toLowerCase().includes(q) ||
        (log.eventAction || '').toLowerCase().includes(q) ||
        (log.routeActivityPtBr || '').toLowerCase().includes(q) ||
        (log.routePath || '').toLowerCase().includes(q)
      );
    });
  }, [auditLogs, auditSearch, auditCategoryFilter]);

  const handleConfirmToggleStatus = async () => {
    if (!statusToggleTarget || !activeTenantId) return;
    const nextActive = !statusToggleTarget.isActive;
    setIsTogglingStatus(true);
    try {
      await setTenantUserActiveStatus(
        activeTenantId,
        statusToggleTarget.id,
        nextActive,
        nextActive ? null : suspendReason.trim() || 'Suspenso pelo administrador da empresa'
      );
      emitToast(
        'success',
        nextActive
          ? `Acesso de ${statusToggleTarget.fullName} reativado!`
          : `Acesso de ${statusToggleTarget.fullName} suspenso imediatamente.`
      );
      setStatusToggleTarget(null);
      setSuspendReason('');
      await loadAllTenantData();
    } catch (err: any) {
      emitToast('error', err?.message || 'Erro ao alterar status do usuário.');
    } finally {
      setIsTogglingStatus(false);
    }
  };

  const handleConfirmDeleteUser = async () => {
    if (!userToDelete || !activeTenantId) return;
    const cleanReason = deleteUserReason.trim();
    if (cleanReason.length < 3) {
      emitToast('error', 'Informe o motivo da exclusão para registro na trilha de auditoria.');
      return;
    }
    setIsDeletingUser(true);
    try {
      await deleteTenantRbacUser(activeTenantId, userToDelete.id, cleanReason);
      emitToast('success', `Usuário ${userToDelete.fullName} excluído e auditado.`);
      setUserToDelete(null);
      setDeleteUserReason('');
      await loadAllTenantData();
    } catch (err: any) {
      emitToast('error', err?.message || 'Erro ao excluir usuário.');
    } finally {
      setIsDeletingUser(false);
    }
  };

  const handleConfirmDeleteProfile = async () => {
    if (!profileToDelete || !activeTenantId) return;
    setIsDeletingProfile(true);
    try {
      const res = await deleteTenantCustomProfile(
        activeTenantId,
        profileToDelete.dbId || profileToDelete.id,
        fallbackProfileId
      );
      emitToast(
        'success',
        `Perfil "${profileToDelete.name}" excluído (${res.reassignedUsersCount} usuário(s) migrados).`
      );
      setProfileToDelete(null);
      await loadAllTenantData();
    } catch (err: any) {
      emitToast('error', err?.message || 'Erro ao excluir perfil RBAC.');
    } finally {
      setIsDeletingProfile(false);
    }
  };

  const openCloneProfileModal = (baseProfile: TenantRbacProfile) => {
    setProfileToEdit(null);
    setProfileBaseCloneId(baseProfile.id);
    setProfilePreviewReadOnly(false);
    setIsProfileEditorOpen(true);
  };

  return (
    <div className="flex-1 flex flex-col h-full min-h-0 bg-[#f8fafc] dark:bg-[#0f1115] text-slate-900 dark:text-white overflow-hidden">
      {/* Premium Enterprise Header */}
      <div className="px-4 sm:px-8 pt-6 pb-0 bg-white dark:bg-[#151820] border-b border-slate-200 dark:border-white/10 shrink-0">
        <div className="max-w-[1360px] mx-auto">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 pb-5">
            <div>
              <div className="flex flex-wrap items-center gap-2.5">
                <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
                  Usuários, Perfis RBAC & Auditoria
                </h1>
                {tenantInfo?.name && (
                  <span className="px-2.5 py-0.5 rounded-full text-xs font-semibold bg-indigo-500/10 text-indigo-700 dark:text-indigo-300 border border-indigo-500/25">
                    {tenantInfo.name}
                  </span>
                )}
              </div>
              <p className="text-slate-500 dark:text-slate-400 text-xs sm:text-sm mt-1 max-w-3xl">
                Controle granular de permissões por módulo, login Google OAuth2 em 1 clique, monitoramento de atividade em tempo real e trilha de auditoria isolada desta empresa.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                onClick={loadAllTenantData}
                disabled={isLoading}
                className="p-2.5 rounded-xl bg-slate-100 dark:bg-white/5 hover:bg-slate-200 dark:hover:bg-white/10 border border-slate-200 dark:border-white/10 text-slate-600 dark:text-slate-300 transition-colors"
                title="Atualizar dados"
              >
                <RefreshCw className={`w-4 h-4 ${isLoading ? 'animate-spin' : ''}`} />
              </button>

              {/* STRICT MASTER ADMIN GATE — Hidden from all normal tenant admins/managers/agents */}
              {showMasterPlatformButton && (
                <button
                  type="button"
                  onClick={() => navigate('/admin')}
                  className="px-3.5 py-2.5 bg-emerald-600 hover:bg-emerald-500 text-white text-xs sm:text-sm font-semibold rounded-xl transition-all shadow-sm flex items-center gap-2"
                  title="Exclusivo Super Admin SaaS: cadastrar nova empresa na plataforma"
                >
                  <Building className="w-4 h-4" />
                  <span>+ Cadastrar Nova Empresa (Master)</span>
                </button>
              )}

              {canDeleteManageUsers && (
                <button
                  type="button"
                  onClick={() => {
                    setProfileToEdit(null);
                    setProfileBaseCloneId('system_agent');
                    setProfilePreviewReadOnly(false);
                    setIsProfileEditorOpen(true);
                  }}
                  className="px-3.5 py-2.5 bg-indigo-600/10 hover:bg-indigo-600/20 text-indigo-700 dark:text-indigo-300 border border-indigo-500/30 text-xs sm:text-sm font-semibold rounded-xl transition-all flex items-center gap-2"
                >
                  <Shield className="w-4 h-4" />
                  <span>+ Criar Perfil RBAC</span>
                </button>
              )}

              {canCreateEditUsers && (
                <button
                  type="button"
                  onClick={() => {
                    setUserToEdit(null);
                    setIsUserModalOpen(true);
                  }}
                  className="px-4 py-2.5 bg-blue-600 hover:bg-blue-500 text-white text-xs sm:text-sm font-semibold rounded-xl transition-all shadow-md flex items-center gap-2"
                >
                  <Plus className="w-4 h-4" />
                  <span>Adicionar Usuário</span>
                </button>
              )}
            </div>
          </div>

          {/* 3 Enterprise Navigation Tabs */}
          <div className="flex items-center gap-1 sm:gap-2 overflow-x-auto -mb-px">
            <button
              type="button"
              onClick={() => setActiveTab('users')}
              className={`px-4 py-3 text-xs sm:text-sm font-bold border-b-2 transition-colors whitespace-nowrap flex items-center gap-2 ${
                activeTab === 'users'
                  ? 'border-blue-600 text-blue-600 dark:border-blue-400 dark:text-blue-400'
                  : 'border-transparent text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
              }`}
            >
              <span>👥 Usuários da Empresa ({users.length})</span>
            </button>

            <button
              type="button"
              onClick={() => setActiveTab('profiles')}
              className={`px-4 py-3 text-xs sm:text-sm font-bold border-b-2 transition-colors whitespace-nowrap flex items-center gap-2 ${
                activeTab === 'profiles'
                  ? 'border-indigo-600 text-indigo-600 dark:border-indigo-400 dark:text-indigo-400'
                  : 'border-transparent text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
              }`}
            >
              <span>🛡️ Perfis de Acesso (RBAC) ({profiles.length})</span>
            </button>

            <button
              type="button"
              onClick={() => setActiveTab('audit')}
              className={`px-4 py-3 text-xs sm:text-sm font-bold border-b-2 transition-colors whitespace-nowrap flex items-center gap-2 ${
                activeTab === 'audit'
                  ? 'border-amber-600 text-amber-600 dark:border-amber-400 dark:text-amber-400'
                  : 'border-transparent text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
              }`}
            >
              <span>📜 Auditoria de Acessos & Logins ({auditLogs.length})</span>
            </button>
          </div>
        </div>
      </div>

      {/* Main Tab Body */}
      <div className="flex-1 overflow-y-auto px-4 sm:px-8 py-6">
        <div className="max-w-[1360px] mx-auto space-y-6">
          {/* ================================================================
              TAB 1: USUÁRIOS DA EMPRESA
             ================================================================ */}
          {activeTab === 'users' && (
            <>
              {/* 4 KPI Cards */}
              <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
                <div className="p-4 rounded-2xl bg-white dark:bg-[#171b23] border border-slate-200 dark:border-white/10 shadow-sm flex items-center justify-between">
                  <div>
                    <p className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                      Total na Empresa
                    </p>
                    <p className="text-2xl font-extrabold text-slate-900 dark:text-white mt-1">
                      {kpis.total}
                    </p>
                    <p className="text-[11px] text-slate-500 mt-0.5">
                      Isolamento multi-tenant ativo
                    </p>
                  </div>
                  <div className="w-11 h-11 rounded-xl bg-blue-500/10 text-blue-600 dark:text-blue-400 flex items-center justify-center">
                    <Users className="w-5 h-5" />
                  </div>
                </div>

                <div className="p-4 rounded-2xl bg-white dark:bg-[#171b23] border border-slate-200 dark:border-white/10 shadow-sm flex items-center justify-between">
                  <div>
                    <p className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                      Ativos vs. Suspensos
                    </p>
                    <div className="flex items-baseline gap-2 mt-1">
                      <span className="text-2xl font-extrabold text-emerald-600 dark:text-emerald-400">
                        {kpis.activeCount}
                      </span>
                      <span className="text-xs text-slate-400">/</span>
                      <span className="text-sm font-bold text-rose-500">
                        {kpis.suspendedCount} susp.
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-500 mt-0.5">
                      Contas com login liberado
                    </p>
                  </div>
                  <div className="w-11 h-11 rounded-xl bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 flex items-center justify-center">
                    <UserCheck className="w-5 h-5" />
                  </div>
                </div>

                <div className="p-4 rounded-2xl bg-white dark:bg-[#171b23] border border-slate-200 dark:border-white/10 shadow-sm flex items-center justify-between">
                  <div>
                    <p className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                      Login Google 1-Clique
                    </p>
                    <p className="text-2xl font-extrabold text-indigo-600 dark:text-indigo-400 mt-1">
                      {kpis.googleLinkedCount}
                    </p>
                    <p className="text-[11px] text-slate-500 mt-0.5">
                      OAuth2 verificado vinculado
                    </p>
                  </div>
                  <div className="w-11 h-11 rounded-xl bg-indigo-500/10 text-indigo-600 dark:text-indigo-400 flex items-center justify-center">
                    <Globe className="w-5 h-5" />
                  </div>
                </div>

                <div className="p-4 rounded-2xl bg-white dark:bg-[#171b23] border border-slate-200 dark:border-white/10 shadow-sm flex items-center justify-between">
                  <div>
                    <p className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                      Atividade Agora / 24h
                    </p>
                    <div className="flex items-baseline gap-2 mt-1">
                      <span className="text-2xl font-extrabold text-emerald-600 dark:text-emerald-400">
                        {kpis.onlineNowCount}
                      </span>
                      <span className="text-xs text-slate-500">
                        online • {kpis.activeLast24hCount} em 24h
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-500 mt-0.5">
                      Telemetria ao vivo de rotas
                    </p>
                  </div>
                  <div className="w-11 h-11 rounded-xl bg-amber-500/10 text-amber-600 dark:text-amber-400 flex items-center justify-center">
                    <Activity className="w-5 h-5" />
                  </div>
                </div>
              </div>

              {/* Filter Bar */}
              <div className="p-4 rounded-2xl bg-white dark:bg-[#171b23] border border-slate-200 dark:border-white/10 shadow-sm flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                <div className="relative flex-1 min-w-[240px]">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={userSearch}
                    onChange={(e) => setUserSearch(e.target.value)}
                    placeholder="Buscar por nome, e-mail, Google, perfil RBAC ou tela em uso..."
                    className="w-full pl-9 pr-4 py-2 rounded-xl bg-slate-50 dark:bg-black/25 border border-slate-200 dark:border-white/10 text-sm text-slate-900 dark:text-white placeholder-slate-400 focus:outline-none focus:border-blue-500"
                  />
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <select
                    value={profileFilter}
                    onChange={(e) => setProfileFilter(e.target.value)}
                    className="px-3 py-2 rounded-xl bg-slate-50 dark:bg-black/25 border border-slate-200 dark:border-white/10 text-xs font-semibold text-slate-700 dark:text-slate-200 focus:outline-none focus:border-blue-500"
                  >
                    <option value="all" className="bg-white dark:bg-[#191d24]">
                      Todos os Perfis RBAC
                    </option>
                    {profiles
                      .filter((p) => !p.isTemplate)
                      .map((p) => (
                        <option
                          key={p.dbId || p.id}
                          value={p.id}
                          className="bg-white dark:bg-[#191d24]"
                        >
                          {p.name}
                        </option>
                      ))}
                  </select>

                  <div className="inline-flex rounded-xl bg-slate-100 dark:bg-black/30 p-1 border border-slate-200 dark:border-white/10">
                    {[
                      { id: 'all', label: 'Todos' },
                      { id: 'active', label: 'Ativos' },
                      { id: 'suspended', label: 'Suspensos' }
                    ].map((s) => (
                      <button
                        key={s.id}
                        type="button"
                        onClick={() => setStatusFilter(s.id as any)}
                        className={`px-2.5 py-1 rounded-lg text-xs font-semibold transition-colors ${
                          statusFilter === s.id
                            ? 'bg-white dark:bg-[#252b36] text-slate-900 dark:text-white shadow-sm'
                            : 'text-slate-500 dark:text-slate-400'
                        }`}
                      >
                        {s.label}
                      </button>
                    ))}
                  </div>

                  <div className="inline-flex rounded-xl bg-slate-100 dark:bg-black/30 p-1 border border-slate-200 dark:border-white/10">
                    {[
                      { id: 'all', label: 'Qualquer Login' },
                      { id: 'password', label: '🔑 Senha' },
                      { id: 'google', label: '🌐 Google' }
                    ].map((a) => (
                      <button
                        key={a.id}
                        type="button"
                        onClick={() => setAuthFilter(a.id as any)}
                        className={`px-2.5 py-1 rounded-lg text-xs font-semibold transition-colors ${
                          authFilter === a.id
                            ? 'bg-white dark:bg-[#252b36] text-slate-900 dark:text-white shadow-sm'
                            : 'text-slate-500 dark:text-slate-400'
                        }`}
                      >
                        {a.label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {/* Users List */}
              {isLoading && users.length === 0 ? (
                <div className="py-20 flex flex-col items-center justify-center text-slate-400 gap-3">
                  <Loader2 className="w-7 h-7 animate-spin text-blue-500" />
                  <span className="text-sm">Carregando usuários desta empresa...</span>
                </div>
              ) : filteredUsers.length === 0 ? (
                <div className="py-16 rounded-2xl bg-white dark:bg-[#171b23] border border-slate-200 dark:border-white/10 text-center space-y-2">
                  <Users className="w-10 h-10 text-slate-300 dark:text-slate-600 mx-auto" />
                  <h3 className="text-base font-bold text-slate-700 dark:text-slate-200">
                    Nenhum usuário encontrado
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Ajuste os filtros de pesquisa ou cadastre um novo membro na equipe desta empresa.
                  </p>
                </div>
              ) : (
                <div className="space-y-3">
                  {filteredUsers.map((user) => {
                    const initials = (user.fullName || user.email || 'US')
                      .slice(0, 2)
                      .toUpperCase();
                    const avatarColors = [
                      'from-blue-500 to-indigo-600',
                      'from-emerald-500 to-teal-600',
                      'from-purple-500 to-indigo-600',
                      'from-amber-500 to-orange-600',
                      'from-cyan-500 to-blue-600',
                      'from-rose-500 to-pink-600'
                    ];
                    const avatarGradient =
                      avatarColors[
                        (user.fullName ? user.fullName.charCodeAt(0) : 0) % avatarColors.length
                      ];
                    const badgeClass =
                      BADGE_PILL_CLASSES[user.rbacBadgeColor] || BADGE_PILL_CLASSES.slate;
                    const isFullInboxAdmin =
                      user.rbacProfileId === 'system_admin' ||
                      user.effectivePermissions.instances.delete_manage;

                    return (
                      <div
                        key={user.id}
                        className={`p-4 sm:p-5 rounded-2xl bg-white dark:bg-[#171b23] border transition-all shadow-sm hover:shadow-md ${
                          user.isActive
                            ? 'border-slate-200 dark:border-white/10 hover:border-blue-500/40'
                            : 'border-rose-500/30 bg-rose-50/30 dark:bg-rose-950/10 opacity-85'
                        }`}
                      >
                        <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-4">
                          {/* Left: Avatar + Identity + Profile + Auth + Telemetry */}
                          <div className="flex items-start gap-4 min-w-0 flex-1">
                            <div className="relative shrink-0">
                              {user.googleAvatarUrl ? (
                                <img
                                  src={user.googleAvatarUrl}
                                  alt={user.fullName}
                                  className="w-12 h-12 rounded-2xl object-cover border border-slate-200 dark:border-white/10"
                                />
                              ) : (
                                <div
                                  className={`w-12 h-12 rounded-2xl bg-gradient-to-br ${avatarGradient} text-white font-bold text-sm flex items-center justify-center shadow-inner`}
                                >
                                  {initials}
                                </div>
                              )}
                              <span
                                className={`absolute -bottom-1 -right-1 w-3.5 h-3.5 rounded-full border-2 border-white dark:border-[#171b23] ${
                                  !user.isActive
                                    ? 'bg-rose-500'
                                    : user.isOnlineNow
                                      ? 'bg-emerald-500 animate-pulse'
                                      : 'bg-slate-400'
                                }`}
                                title={
                                  !user.isActive
                                    ? 'Conta suspensa'
                                    : user.isOnlineNow
                                      ? 'Online agora'
                                      : 'Offline'
                                }
                              />
                            </div>

                            <div className="min-w-0 flex-1 space-y-2">
                              {/* Row 1: Name + RBAC Badge + Active/Suspended + HR 360 Link */}
                              <div className="flex flex-wrap items-center gap-2">
                                <h3 className="text-sm sm:text-base font-bold text-slate-900 dark:text-white truncate">
                                  {user.fullName || 'Usuário Sem Nome'}
                                </h3>

                                <span
                                  className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-lg text-xs font-semibold border ${badgeClass}`}
                                >
                                  <Shield className="w-3 h-3 shrink-0" />
                                  <span>{user.rbacProfileName}</span>
                                </span>

                                {!user.isActive && (
                                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-bold bg-rose-500/15 text-rose-600 dark:text-rose-300 border border-rose-500/30">
                                    <UserX className="w-3 h-3" /> Suspenso
                                  </span>
                                )}

                                {user.isOnlineNow && user.isActive && (
                                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-semibold bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/25">
                                    Online agora
                                  </span>
                                )}

                                {user.collaboratorProfileId && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      navigate(
                                        `/rh/colaboradores?profileId=${encodeURIComponent(
                                          user.collaboratorProfileId!
                                        )}`
                                      )
                                    }
                                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-semibold bg-cyan-500/10 hover:bg-cyan-500/20 text-cyan-700 dark:text-cyan-300 border border-cyan-500/25 transition-colors"
                                    title="Abrir ficha 360º deste colaborador no módulo RH"
                                  >
                                    <span>RH 360º: {user.collaboratorName || 'Colaborador'}</span>
                                    <ExternalLink className="w-2.5 h-2.5" />
                                  </button>
                                )}
                              </div>

                              {/* Row 2: Email + Auth Methods + Inboxes */}
                              <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                                <span className="font-medium text-slate-700 dark:text-slate-300">
                                  {user.email}
                                </span>

                                <span className="text-slate-300 dark:text-white/20">•</span>

                                {user.hasPassword && (
                                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-slate-100 dark:bg-white/5 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-white/10 text-[11px] font-medium">
                                    <KeyRound className="w-3 h-3 text-amber-500" />
                                    <span>🔑 Senha</span>
                                  </span>
                                )}

                                {user.isGoogleLinked ? (
                                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-blue-500/10 text-blue-700 dark:text-blue-300 border border-blue-500/25 text-[11px] font-semibold">
                                    <Globe className="w-3 h-3" />
                                    <span>🌐 Google: {user.googleEmail}</span>
                                  </span>
                                ) : (
                                  canCreateEditUsers && (
                                    <button
                                      type="button"
                                      disabled={linkingGoogleUserId === user.id}
                                      onClick={() => handleQuickLinkGoogle(user)}
                                      className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-md bg-blue-600/10 hover:bg-blue-600/20 text-blue-600 dark:text-blue-300 border border-blue-500/30 text-[11px] font-semibold transition-colors"
                                      title="Vincular Conta Google oficial em 1 clique (sem digitar e-mail)"
                                    >
                                      {linkingGoogleUserId === user.id ? (
                                        <Loader2 className="w-3 h-3 animate-spin" />
                                      ) : (
                                        <Globe className="w-3 h-3" />
                                      )}
                                      <span>Vincular Google</span>
                                    </button>
                                  )
                                )}

                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-slate-100 dark:bg-white/5 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-white/10 text-[11px]">
                                  <Inbox className="w-3 h-3 text-emerald-500" />
                                  <span>
                                    {user.allowedInstances.length > 0
                                      ? `${user.allowedInstances.length} caixa(s)`
                                      : isFullInboxAdmin
                                        ? 'Todas as caixas'
                                        : '0 caixas'}
                                  </span>
                                </span>
                              </div>

                              {/* Row 3: Live Activity Telemetry */}
                              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-slate-500 dark:text-slate-400">
                                <span className="inline-flex items-center gap-1">
                                  <MapPin className="w-3 h-3 text-indigo-500 shrink-0" />
                                  <span>
                                    📍 Última atividade:{' '}
                                    <strong className="text-slate-700 dark:text-slate-200 font-semibold">
                                      {user.lastActiveActivityPtBr || 'Aguardando navegação'}
                                    </strong>
                                    {user.lastActiveAt
                                      ? ` • ${formatRelativeTimePtBr(user.lastActiveAt)}`
                                      : ''}
                                  </span>
                                </span>

                                <span className="inline-flex items-center gap-1">
                                  <Clock className="w-3 h-3 text-slate-400 shrink-0" />
                                  <span>
                                    Último login:{' '}
                                    {user.lastLoginAt
                                      ? `${formatDateTimePtBr(user.lastLoginAt)}${
                                          user.lastLoginMethod ? ` (${user.lastLoginMethod})` : ''
                                        }`
                                      : 'Sem registro recente'}
                                  </span>
                                </span>
                              </div>
                            </div>
                          </div>

                          {/* Right: Enterprise Actions */}
                          <div className="flex flex-wrap items-center gap-2 shrink-0 xl:pl-4 border-t xl:border-t-0 pt-3 xl:pt-0 border-slate-100 dark:border-white/5">
                            <button
                              type="button"
                              onClick={() => setDossierUser(user)}
                              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold bg-slate-100 dark:bg-white/5 hover:bg-slate-200 dark:hover:bg-white/10 text-slate-700 dark:text-slate-200 transition-colors"
                              title="Inspecionar permissões efetivas, telemetria e logs deste usuário"
                            >
                              <Eye className="w-3.5 h-3.5 text-indigo-500" />
                              <span>Dossiê & Logs</span>
                            </button>

                            {canCreateEditUsers && (
                              <button
                                type="button"
                                onClick={() => {
                                  setUserToEdit(user);
                                  setIsUserModalOpen(true);
                                }}
                                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold bg-blue-500/10 hover:bg-blue-500/20 text-blue-700 dark:text-blue-300 border border-blue-500/25 transition-colors"
                                title="Editar usuário, perfil RBAC e caixas permitidas"
                              >
                                <Edit3 className="w-3.5 h-3.5" />
                                <span>Editar</span>
                              </button>
                            )}

                            {canCreateEditUsers && (
                              <button
                                type="button"
                                onClick={() => {
                                  setStatusToggleTarget(user);
                                  setSuspendReason('');
                                }}
                                className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold border transition-colors ${
                                  user.isActive
                                    ? 'bg-amber-500/10 hover:bg-amber-500/20 text-amber-700 dark:text-amber-300 border-amber-500/25'
                                    : 'bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 border-emerald-500/25'
                                }`}
                                title={
                                  user.isActive
                                    ? 'Suspender temporariamente o acesso deste usuário'
                                    : 'Reativar acesso corporativo'
                                }
                              >
                                {user.isActive ? (
                                  <>
                                    <Ban className="w-3.5 h-3.5" />
                                    <span>Suspender</span>
                                  </>
                                ) : (
                                  <>
                                    <PlayCircle className="w-3.5 h-3.5" />
                                    <span>Reativar</span>
                                  </>
                                )}
                              </button>
                            )}

                            {canDeleteManageUsers && (
                              <button
                                type="button"
                                onClick={() => {
                                  setUserToDelete(user);
                                  setDeleteUserReason('');
                                }}
                                className="p-2 rounded-xl text-rose-500 hover:bg-rose-500/10 border border-transparent hover:border-rose-500/25 transition-colors"
                                title="Excluir usuário permanentemente"
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </>
          )}

          {/* ================================================================
              TAB 2: PERFIS DE ACESSO (RBAC)
             ================================================================ */}
          {activeTab === 'profiles' && (
            <div className="space-y-8">
              {/* Built-in System Profiles + Supervisor Template */}
              <div className="space-y-3">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div>
                    <h2 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
                      <ShieldCheck className="w-5 h-5 text-emerald-500" />
                      <span>Perfis Padrão do Sistema & Modelos Prontos</span>
                    </h2>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      Perfis oficiais imutáveis. Clique em &ldquo;Duplicar & Personalizar&rdquo; para criar uma versão sob medida para sua operação.
                    </p>
                  </div>
                </div>

                <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                  {systemAndTemplateProfiles.map((prof) => {
                    const pillClass =
                      BADGE_PILL_CLASSES[prof.badgeColor] || BADGE_PILL_CLASSES.slate;
                    const visibleModules = RBAC_MODULES_CATALOG.filter((m) =>
                      Boolean((prof.permissions[m.key] as any)?.view)
                    );
                    const hasSensitiveHr = Boolean(
                      prof.permissions.hr.view && prof.permissions.hr.export_sensitive
                    );
                    const hasCashBi = Boolean(prof.permissions.cash_bi.view);

                    return (
                      <div
                        key={prof.dbId || prof.id}
                        className="p-5 rounded-2xl bg-white dark:bg-[#171b23] border border-slate-200 dark:border-white/10 shadow-sm flex flex-col justify-between gap-4"
                      >
                        <div className="space-y-3">
                          <div className="flex items-start justify-between gap-3">
                            <div className="space-y-1">
                              <div className="flex flex-wrap items-center gap-2">
                                <span
                                  className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-xl text-xs font-bold border ${pillClass}`}
                                >
                                  <Shield className="w-3.5 h-3.5" />
                                  {prof.name}
                                </span>
                                {prof.isTemplate ? (
                                  <span className="px-2 py-0.5 rounded-md text-[10px] font-bold uppercase bg-indigo-500/15 text-indigo-700 dark:text-indigo-300">
                                    Modelo 1-Clique
                                  </span>
                                ) : (
                                  <span className="px-2 py-0.5 rounded-md text-[10px] font-bold uppercase bg-slate-500/15 text-slate-600 dark:text-slate-300">
                                    Sistema
                                  </span>
                                )}
                              </div>
                            </div>

                            <span className="px-2.5 py-1 rounded-lg text-xs font-bold bg-slate-100 dark:bg-white/5 text-slate-700 dark:text-slate-200 shrink-0">
                              {prof.assignedUsersCount}{' '}
                              {prof.assignedUsersCount === 1 ? 'usuário' : 'usuários'}
                            </span>
                          </div>

                          <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                            {prof.description}
                          </p>

                          {/* Module Permission Summary Chips */}
                          <div className="flex flex-wrap gap-1.5 pt-1">
                            {visibleModules.map((m) => (
                              <span
                                key={m.key}
                                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-medium bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border border-emerald-500/20"
                              >
                                <CheckCircle2 className="w-2.5 h-2.5" />
                                {m.shortLabel}
                              </span>
                            ))}
                            {!hasSensitiveHr && (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-medium bg-slate-100 dark:bg-white/5 text-slate-500 dark:text-slate-400">
                                <Lock className="w-2.5 h-2.5" /> Sem Salários/Folha
                              </span>
                            )}
                            {!hasCashBi && (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-medium bg-slate-100 dark:bg-white/5 text-slate-500 dark:text-slate-400">
                                <Lock className="w-2.5 h-2.5" /> Sem Caixa/BI
                              </span>
                            )}
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center justify-end gap-2 pt-3 border-t border-slate-100 dark:border-white/5">
                          <button
                            type="button"
                            onClick={() => {
                              setProfileToEdit(prof);
                              setProfileBaseCloneId(null);
                              setProfilePreviewReadOnly(true);
                              setIsProfileEditorOpen(true);
                            }}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold bg-slate-100 dark:bg-white/5 hover:bg-slate-200 dark:hover:bg-white/10 text-slate-700 dark:text-slate-200 transition-colors"
                          >
                            <Eye className="w-3.5 h-3.5" />
                            <span>Inspecionar Matriz</span>
                          </button>

                          {canDeleteManageUsers && (
                            <button
                              type="button"
                              onClick={() => openCloneProfileModal(prof)}
                              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl text-xs font-semibold bg-indigo-600 hover:bg-indigo-500 text-white transition-colors shadow-sm"
                            >
                              <Copy className="w-3.5 h-3.5" />
                              <span>Duplicar & Personalizar</span>
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Custom Profiles of THIS Company */}
              <div className="space-y-3">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <h2 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
                      <Shield className="w-5 h-5 text-indigo-500" />
                      <span>Perfis Personalizados desta Empresa ({customTenantProfiles.length})</span>
                    </h2>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      Criados sob medida exclusivamente para {tenantInfo?.name || 'sua empresa'}.
                    </p>
                  </div>

                  {canDeleteManageUsers && (
                    <button
                      type="button"
                      onClick={() => {
                        setProfileToEdit(null);
                        setProfileBaseCloneId('system_agent');
                        setProfilePreviewReadOnly(false);
                        setIsProfileEditorOpen(true);
                      }}
                      className="inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-semibold bg-indigo-600 hover:bg-indigo-500 text-white shadow-sm self-start sm:self-auto"
                    >
                      <Plus className="w-4 h-4" />
                      <span>+ Criar Perfil Personalizado</span>
                    </button>
                  )}
                </div>

                {customTenantProfiles.length === 0 ? (
                  <div className="p-8 rounded-2xl bg-white dark:bg-[#171b23] border border-dashed border-slate-300 dark:border-white/15 text-center space-y-3">
                    <Shield className="w-9 h-9 text-indigo-400 mx-auto" />
                    <div>
                      <h3 className="text-sm font-bold text-slate-800 dark:text-white">
                        Nenhum perfil personalizado criado ainda
                      </h3>
                      <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 max-w-lg mx-auto">
                        Você pode duplicar qualquer perfil acima (ex: Supervisor de Atendimento ou Gestor Operacional) e ajustar cada permissão em segundos.
                      </p>
                    </div>
                  </div>
                ) : (
                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                    {customTenantProfiles.map((prof) => {
                      const pillClass =
                        BADGE_PILL_CLASSES[prof.badgeColor] || BADGE_PILL_CLASSES.indigo;
                      const visibleModules = RBAC_MODULES_CATALOG.filter((m) =>
                        Boolean((prof.permissions[m.key] as any)?.view)
                      );

                      return (
                        <div
                          key={prof.dbId || prof.id}
                          className="p-5 rounded-2xl bg-white dark:bg-[#171b23] border border-indigo-500/25 shadow-sm flex flex-col justify-between gap-4"
                        >
                          <div className="space-y-3">
                            <div className="flex items-start justify-between gap-3">
                              <div className="flex flex-wrap items-center gap-2">
                                <span
                                  className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-xl text-xs font-bold border ${pillClass}`}
                                >
                                  <Shield className="w-3.5 h-3.5" />
                                  {prof.name}
                                </span>
                                <span className="px-2 py-0.5 rounded-md text-[10px] font-bold uppercase bg-indigo-500/15 text-indigo-700 dark:text-indigo-300">
                                  Personalizado
                                </span>
                              </div>
                              <span className="px-2.5 py-1 rounded-lg text-xs font-bold bg-slate-100 dark:bg-white/5 text-slate-700 dark:text-slate-200 shrink-0">
                                {prof.assignedUsersCount}{' '}
                                {prof.assignedUsersCount === 1 ? 'usuário' : 'usuários'}
                              </span>
                            </div>

                            <p className="text-xs text-slate-500 dark:text-slate-400">
                              {prof.description || 'Perfil personalizado da empresa.'}
                            </p>

                            <div className="flex flex-wrap gap-1.5">
                              {visibleModules.map((m) => (
                                <span
                                  key={m.key}
                                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-medium bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border border-emerald-500/20"
                                >
                                  <CheckCircle2 className="w-2.5 h-2.5" />
                                  {m.shortLabel}
                                </span>
                              ))}
                            </div>
                          </div>

                          <div className="flex flex-wrap items-center justify-end gap-2 pt-3 border-t border-slate-100 dark:border-white/5">
                            {canDeleteManageUsers ? (
                              <>
                                <button
                                  type="button"
                                  onClick={() => openCloneProfileModal(prof)}
                                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl text-xs font-semibold bg-slate-100 dark:bg-white/5 hover:bg-slate-200 dark:hover:bg-white/10 text-slate-700 dark:text-slate-200"
                                >
                                  <Copy className="w-3.5 h-3.5" />
                                  <span>Duplicar</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setProfileToEdit(prof);
                                    setProfileBaseCloneId(null);
                                    setProfilePreviewReadOnly(false);
                                    setIsProfileEditorOpen(true);
                                  }}
                                  className="inline-flex items-center gap-1 px-3.5 py-1.5 rounded-xl text-xs font-semibold bg-indigo-600 hover:bg-indigo-500 text-white"
                                >
                                  <Edit3 className="w-3.5 h-3.5" />
                                  <span>Editar Matriz</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setProfileToDelete(prof);
                                    setFallbackProfileId('system_agent');
                                  }}
                                  className="p-1.5 rounded-xl text-rose-500 hover:bg-rose-500/10 transition-colors"
                                  title="Excluir perfil personalizado"
                                >
                                  <Trash2 className="w-4 h-4" />
                                </button>
                              </>
                            ) : (
                              <button
                                type="button"
                                onClick={() => {
                                  setProfileToEdit(prof);
                                  setProfileBaseCloneId(null);
                                  setProfilePreviewReadOnly(true);
                                  setIsProfileEditorOpen(true);
                                }}
                                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold bg-slate-100 dark:bg-white/5 text-slate-700 dark:text-slate-200"
                              >
                                <Eye className="w-3.5 h-3.5" />
                                <span>Visualizar Matriz</span>
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* ================================================================
              TAB 3: AUDITORIA DE ACESSOS & LOGINS
             ================================================================ */}
          {activeTab === 'audit' && (
            <div className="space-y-4">
              <div className="p-4 rounded-2xl bg-white dark:bg-[#171b23] border border-slate-200 dark:border-white/10 shadow-sm space-y-3">
                <div className="relative">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={auditSearch}
                    onChange={(e) => setAuditSearch(e.target.value)}
                    placeholder="Pesquisar eventos por usuário, e-mail, rota (/rh/folha, /conferencia-caixa) ou ação..."
                    className="w-full pl-9 pr-4 py-2 rounded-xl bg-slate-50 dark:bg-black/25 border border-slate-200 dark:border-white/10 text-sm text-slate-900 dark:text-white placeholder-slate-400 focus:outline-none focus:border-amber-500"
                  />
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  {[
                    { id: 'all', label: 'Todos' },
                    { id: 'logins_google', label: 'Logins & Google OAuth' },
                    { id: 'user_lifecycle', label: 'Ciclo de Usuários' },
                    { id: 'rbac_profiles', label: 'Perfis RBAC' },
                    { id: 'denied_blocks', label: 'Bloqueios / Tentativas Negadas' },
                    { id: 'sensitive_modules', label: 'Módulos Sensíveis' }
                  ].map((pill) => (
                    <button
                      key={pill.id}
                      type="button"
                      onClick={() => setAuditCategoryFilter(pill.id as AuditQuickFilter)}
                      className={`px-3 py-1.5 rounded-xl text-xs font-semibold transition-colors ${
                        auditCategoryFilter === pill.id
                          ? 'bg-amber-500 text-white shadow-sm'
                          : 'bg-slate-100 dark:bg-white/5 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-white/10'
                      }`}
                    >
                      {pill.label}
                    </button>
                  ))}
                </div>
              </div>

              {filteredAuditLogs.length === 0 ? (
                <div className="py-16 rounded-2xl bg-white dark:bg-[#171b23] border border-slate-200 dark:border-white/10 text-center space-y-2">
                  <History className="w-10 h-10 text-slate-300 dark:text-slate-600 mx-auto" />
                  <h3 className="text-sm font-bold text-slate-700 dark:text-slate-200">
                    Nenhum registro de auditoria encontrado
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Todos os logins, vínculos Google, alterações de perfil e bloqueios desta empresa aparecem aqui.
                  </p>
                </div>
              ) : (
                <div className="space-y-2.5">
                  {filteredAuditLogs.map((log) => {
                    const isExpanded = Boolean(expandedAuditIds[log.id]);
                    const hasDiffs = Array.isArray(log.changedFields) && log.changedFields.length > 0;
                    const severityBadge =
                      log.severity === 'critical'
                        ? 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/30'
                        : log.severity === 'warning'
                          ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30'
                          : 'bg-blue-500/15 text-blue-700 dark:text-blue-300 border-blue-500/30';

                    return (
                      <div
                        key={log.id}
                        className="p-4 rounded-2xl bg-white dark:bg-[#171b23] border border-slate-200 dark:border-white/10 shadow-sm"
                      >
                        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                          <div className="space-y-1.5 min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span
                                className={`px-2 py-0.5 rounded-md text-[10px] font-extrabold uppercase border ${severityBadge}`}
                              >
                                {log.eventAction}
                              </span>
                              <span className="text-xs sm:text-sm font-bold text-slate-900 dark:text-white">
                                {log.summaryPtBr}
                              </span>
                            </div>

                            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500 dark:text-slate-400">
                              <span>
                                <strong className="text-slate-700 dark:text-slate-200">
                                  Quem:
                                </strong>{' '}
                                {log.actorName}
                                {log.actorEmail ? ` (${log.actorEmail})` : ''}
                              </span>
                              {(log.actorProfileName || log.actorRole) && (
                                <span>
                                  <strong>Perfil:</strong>{' '}
                                  {log.actorProfileName || log.actorRole}
                                </span>
                              )}
                              {log.authMethod && (
                                <span>
                                  <strong>Método:</strong>{' '}
                                  {log.authMethod === 'google'
                                    ? '🌐 Google OAuth'
                                    : log.authMethod === 'password'
                                      ? '🔑 Senha'
                                      : log.authMethod}
                                </span>
                              )}
                              {(log.routeActivityPtBr || log.routePath) && (
                                <span>
                                  <strong>Tela:</strong>{' '}
                                  {log.routeActivityPtBr || log.routePath}
                                </span>
                              )}
                              {log.userAgent && (
                                <span title={log.userAgent}>
                                  <strong>Navegador:</strong>{' '}
                                  {summarizeBrowserDevice(log.userAgent)}
                                </span>
                              )}
                              <span>
                                <strong>Data/Hora:</strong> {formatDateTimePtBr(log.createdAt)}
                              </span>
                            </div>
                          </div>

                          {hasDiffs && (
                            <button
                              type="button"
                              onClick={() =>
                                setExpandedAuditIds((prev) => ({
                                  ...prev,
                                  [log.id]: !prev[log.id]
                                }))
                              }
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold bg-slate-100 dark:bg-white/5 hover:bg-slate-200 dark:hover:bg-white/10 text-slate-700 dark:text-slate-200 shrink-0 self-start lg:self-center"
                            >
                              {isExpanded ? (
                                <ChevronDown className="w-3.5 h-3.5" />
                              ) : (
                                <ChevronRight className="w-3.5 h-3.5" />
                              )}
                              <span>Antes ➔ Depois ({log.changedFields.length})</span>
                            </button>
                          )}
                        </div>

                        {isExpanded && hasDiffs && (
                          <div className="mt-3 pt-3 border-t border-slate-200 dark:border-white/10 grid grid-cols-1 md:grid-cols-2 gap-2">
                            {log.changedFields.map((ch: any, idx: number) => (
                              <div
                                key={`${log.id}-diff-${idx}`}
                                className="px-3 py-2 rounded-xl bg-slate-50 dark:bg-black/25 border border-slate-200/80 dark:border-white/5 text-xs flex flex-wrap items-center gap-1.5"
                              >
                                <span className="font-bold text-slate-800 dark:text-slate-200">
                                  {ch.label || ch.field}:
                                </span>
                                <span className="px-1.5 py-0.5 rounded bg-rose-500/10 text-rose-600 dark:text-rose-300 line-through">
                                  {String(ch.beforeFormatted ?? '—')}
                                </span>
                                <span className="text-slate-400">➔</span>
                                <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 font-semibold">
                                  {String(ch.afterFormatted ?? '—')}
                                </span>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* ====================================================================
          MODALS
         ==================================================================== */}
      <AgentModal
        isOpen={isUserModalOpen}
        onClose={() => setIsUserModalOpen(false)}
        agentToEdit={userToEdit}
        availableProfiles={profiles}
        onSaved={() => loadAllTenantData()}
      />

      <RbacProfileEditorModal
        isOpen={isProfileEditorOpen}
        onClose={() => setIsProfileEditorOpen(false)}
        tenantId={activeTenantId}
        profileToEdit={profileToEdit}
        initialBaseProfileId={profileBaseCloneId}
        availableProfiles={profiles}
        readOnlyPreview={profilePreviewReadOnly}
        canWrite={canDeleteManageUsers}
        onSwitchToClone={(base) => openCloneProfileModal(base)}
        onSaved={() => loadAllTenantData()}
      />

      <UserSecurityDossierModal
        isOpen={Boolean(dossierUser)}
        onClose={() => setDossierUser(null)}
        tenantId={activeTenantId}
        user={dossierUser}
        instanceLabelsById={instanceLabelsById}
        companyLabelsById={companyLabelsById}
        canEditUser={canCreateEditUsers}
        onEditUser={(u) => {
          setUserToEdit(u);
          setIsUserModalOpen(true);
        }}
      />

      {/* Suspend / Reactivate User Modal */}
      {statusToggleTarget && (
        <div
          className="fixed inset-0 z-[130] flex items-center justify-center p-4 bg-black/70 backdrop-blur-sm animate-in fade-in duration-150"
          onClick={() => setStatusToggleTarget(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md bg-white dark:bg-[#191d24] border border-slate-200 dark:border-white/10 rounded-2xl shadow-2xl p-6 space-y-4"
          >
            <div className="flex items-center gap-3">
              <div
                className={`w-11 h-11 rounded-xl flex items-center justify-center ${
                  statusToggleTarget.isActive
                    ? 'bg-amber-500/15 text-amber-500'
                    : 'bg-emerald-500/15 text-emerald-500'
                }`}
              >
                {statusToggleTarget.isActive ? (
                  <Ban className="w-5 h-5" />
                ) : (
                  <PlayCircle className="w-5 h-5" />
                )}
              </div>
              <div>
                <h3 className="text-base font-bold text-slate-900 dark:text-white">
                  {statusToggleTarget.isActive
                    ? 'Suspender Acesso do Usuário'
                    : 'Reativar Acesso do Usuário'}
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {statusToggleTarget.fullName} ({statusToggleTarget.email})
                </p>
              </div>
            </div>

            {statusToggleTarget.isActive ? (
              <div className="space-y-2">
                <p className="text-xs text-slate-600 dark:text-slate-300">
                  O usuário será bloqueado imediatamente no login por senha e Google OAuth, mantendo seu histórico preservado.
                </p>
                <input
                  type="text"
                  value={suspendReason}
                  onChange={(e) => setSuspendReason(e.target.value)}
                  placeholder="Motivo da suspensão (ex: Férias, Afastamento, Auditoria)..."
                  className="w-full px-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-black/30 border border-slate-300 dark:border-white/10 text-sm text-slate-900 dark:text-white"
                />
              </div>
            ) : (
              <p className="text-xs text-slate-600 dark:text-slate-300">
                Confirma a reativação imediata do login corporativo deste usuário com o perfil{' '}
                <strong>{statusToggleTarget.rbacProfileName}</strong>?
              </p>
            )}

            <div className="flex justify-end gap-2.5 pt-2">
              <button
                type="button"
                onClick={() => setStatusToggleTarget(null)}
                className="px-4 py-2 rounded-xl text-xs font-semibold bg-slate-100 dark:bg-white/5 text-slate-700 dark:text-slate-300"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={isTogglingStatus}
                onClick={handleConfirmToggleStatus}
                className={`px-4 py-2 rounded-xl text-xs font-semibold text-white flex items-center gap-2 ${
                  statusToggleTarget.isActive
                    ? 'bg-amber-600 hover:bg-amber-500'
                    : 'bg-emerald-600 hover:bg-emerald-500'
                }`}
              >
                {isTogglingStatus && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>
                  {statusToggleTarget.isActive ? 'Confirmar Suspensão' : 'Reativar Acesso'}
                </span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Delete User Confirmation Modal (Mandatory Audit Reason) */}
      {userToDelete && (
        <div
          className="fixed inset-0 z-[130] flex items-center justify-center p-4 bg-black/70 backdrop-blur-sm animate-in fade-in duration-150"
          onClick={() => setUserToDelete(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md bg-white dark:bg-[#191d24] border border-slate-200 dark:border-white/10 rounded-2xl shadow-2xl p-6 space-y-4"
          >
            <div className="w-12 h-12 rounded-2xl bg-rose-500/15 flex items-center justify-center">
              <AlertTriangle className="w-6 h-6 text-rose-500" />
            </div>
            <div>
              <h3 className="text-lg font-bold text-slate-900 dark:text-white">
                Excluir Usuário desta Empresa
              </h3>
              <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400 mt-1">
                Esta ação revogará permanentemente o acesso de{' '}
                <strong className="text-slate-800 dark:text-white">{userToDelete.fullName}</strong>{' '}
                ({userToDelete.email}). O histórico de auditoria permanecerá preservado.
              </p>
            </div>

            <div className="space-y-1.5">
              <label className="block text-xs font-bold uppercase tracking-wider text-slate-600 dark:text-slate-300">
                Motivo Obrigatório para Auditoria *
              </label>
              <input
                type="text"
                value={deleteUserReason}
                onChange={(e) => setDeleteUserReason(e.target.value)}
                placeholder="Ex: Desligamento do colaborador, troca de função..."
                className="w-full px-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-black/30 border border-slate-300 dark:border-white/10 text-sm text-slate-900 dark:text-white focus:outline-none focus:border-rose-500"
              />
            </div>

            <div className="flex justify-end gap-2.5 pt-2">
              <button
                type="button"
                onClick={() => setUserToDelete(null)}
                className="px-4 py-2 rounded-xl text-xs font-semibold bg-slate-100 dark:bg-white/5 text-slate-700 dark:text-slate-300"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={isDeletingUser || deleteUserReason.trim().length < 3}
                onClick={handleConfirmDeleteUser}
                className="px-4 py-2 rounded-xl text-xs font-semibold text-white bg-rose-600 hover:bg-rose-500 disabled:opacity-50 flex items-center gap-2"
              >
                {isDeletingUser && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>Excluir & Registrar Auditoria</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Delete Custom RBAC Profile Modal (with Safe Fallback Selector) */}
      {profileToDelete && (
        <div
          className="fixed inset-0 z-[130] flex items-center justify-center p-4 bg-black/70 backdrop-blur-sm animate-in fade-in duration-150"
          onClick={() => setProfileToDelete(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md bg-white dark:bg-[#191d24] border border-slate-200 dark:border-white/10 rounded-2xl shadow-2xl p-6 space-y-4"
          >
            <div className="w-12 h-12 rounded-2xl bg-rose-500/15 flex items-center justify-center">
              <Shield className="w-6 h-6 text-rose-500" />
            </div>
            <div>
              <h3 className="text-lg font-bold text-slate-900 dark:text-white">
                Excluir Perfil Personalizado
              </h3>
              <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400 mt-1">
                Você está excluindo o perfil{' '}
                <strong className="text-slate-800 dark:text-white">{profileToDelete.name}</strong>
                {profileToDelete.assignedUsersCount > 0
                  ? ` (${profileToDelete.assignedUsersCount} usuário(s) vinculados atualmente)`
                  : ''}
                .
              </p>
            </div>

            <div className="space-y-1.5">
              <label className="block text-xs font-bold uppercase tracking-wider text-slate-600 dark:text-slate-300">
                Migrar usuários vinculados para o perfil:
              </label>
              <select
                value={fallbackProfileId}
                onChange={(e) => setFallbackProfileId(e.target.value)}
                className="w-full px-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-black/30 border border-slate-300 dark:border-white/10 text-sm text-slate-900 dark:text-white"
              >
                {profiles
                  .filter(
                    (p) =>
                      !p.isTemplate &&
                      p.id !== profileToDelete.id &&
                      p.dbId !== profileToDelete.dbId
                  )
                  .map((p) => (
                    <option
                      key={p.dbId || p.id}
                      value={p.dbId || p.id}
                      className="bg-white dark:bg-[#191d24]"
                    >
                      {p.name}
                    </option>
                  ))}
              </select>
            </div>

            <div className="flex justify-end gap-2.5 pt-2">
              <button
                type="button"
                onClick={() => setProfileToDelete(null)}
                className="px-4 py-2 rounded-xl text-xs font-semibold bg-slate-100 dark:bg-white/5 text-slate-700 dark:text-slate-300"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={isDeletingProfile}
                onClick={handleConfirmDeleteProfile}
                className="px-4 py-2 rounded-xl text-xs font-semibold text-white bg-rose-600 hover:bg-rose-500 disabled:opacity-50 flex items-center gap-2"
              >
                {isDeletingProfile && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>Confirmar Exclusão</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
