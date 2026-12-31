import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Navigate, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { ArrowLeft, ArrowRight, Lock, ShieldAlert, ShieldCheck } from 'lucide-react';
import { supabase } from '../services/supabase';
import {
  RBAC_UPDATED_EVENT,
  clearActiveRbacSession,
  logSecurityAuditEvent,
  readActiveRbacSession,
  refreshCurrentUserRbacContext,
  sendUserRouteHeartbeat,
  type ActiveRbacSession
} from '../services/rbacService';
import {
  RBAC_MODULES_BY_KEY,
  canAccessPath,
  describeRouteActivityPtBr,
  getRequiredModuleForPath,
  isMasterPlatformAdmin,
  normalizeRoutePathname,
  resolveDefaultLandingPath,
  resolveEffectivePermissions
} from '../utils/rbacEngine.mjs';
import type { RbacBadgeColor } from '../types/rbac';

interface ProtectedRouteProps {
  role: 'client' | 'admin';
}

const CLIENT_SESSION_KEYS_TO_CLEAR = [
  'current_tenant_id',
  'current_tenant_name',
  'current_user_name',
  'current_user_role',
  'current_user_email',
  'current_user_id',
  'allowed_instances',
  'allowed_companies',
  'keep_logged',
  'activeChannelFilter',
  'activeChannelName',
  'selectedChannelFilters'
] as const;

function clearSuspendedClientSession(): void {
  clearActiveRbacSession();
  if (typeof window !== 'undefined') {
    for (const key of CLIENT_SESSION_KEYS_TO_CLEAR) {
      try {
        window.localStorage.removeItem(key);
        window.sessionStorage.removeItem(key);
      } catch {
        // ignore storage access errors
      }
    }
  }
  supabase.auth.signOut().catch(() => {});
}

function getProfileBadgeStyle(color?: RbacBadgeColor | null): string {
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

export default function ProtectedRoute({ role }: ProtectedRouteProps) {
  const location = useLocation();
  const navigate = useNavigate();

  const [rbacSession, setRbacSession] = useState<ActiveRbacSession | null>(() =>
    readActiveRbacSession()
  );
  const [isSuspendedEvicted, setIsSuspendedEvicted] = useState(false);
  const [adminAuthVerifiedRevoked, setAdminAuthVerifiedRevoked] = useState(false);
  const lastDeniedAuditKeyRef = useRef<string | null>(null);

  const activeTenantId =
    typeof window !== 'undefined'
      ? localStorage.getItem('current_tenant_id') || sessionStorage.getItem('current_tenant_id')
      : null;
  const activeTenantName =
    typeof window !== 'undefined'
      ? localStorage.getItem('current_tenant_name') || sessionStorage.getItem('current_tenant_name')
      : null;
  const storedUserEmail =
    typeof window !== 'undefined'
      ? localStorage.getItem('current_user_email') || sessionStorage.getItem('current_user_email')
      : null;
  const storedUserRole =
    typeof window !== 'undefined'
      ? localStorage.getItem('current_user_role') || sessionStorage.getItem('current_user_role')
      : null;

  const userEmail = rbacSession?.userEmail || storedUserEmail || null;
  const userRole = storedUserRole || rbacSession?.legacyRoleNormalized || null;

  // Keep RBAC state synchronized across same-tab CustomEvents and cross-tab storage updates
  useEffect(() => {
    const handleSync = () => {
      setRbacSession(readActiveRbacSession());
    };
    handleSync();
    window.addEventListener(RBAC_UPDATED_EVENT, handleSync as EventListener);
    window.addEventListener('storage', handleSync);
    return () => {
      window.removeEventListener(RBAC_UPDATED_EVENT, handleSync as EventListener);
      window.removeEventListener('storage', handleSync);
    };
  }, [activeTenantId]);

  // Verify Supabase Auth JWT on /admin/* to prevent non-master Supabase accounts from entering /admin
  useEffect(() => {
    if (role !== 'admin') return;
    let cancelled = false;
    supabase.auth
      .getSession()
      .then(({ data }) => {
        if (cancelled) return;
        const jwtEmail = data?.session?.user?.email;
        if (jwtEmail && !isMasterPlatformAdmin(jwtEmail, null)) {
          try {
            sessionStorage.removeItem('admin_token');
            sessionStorage.removeItem('saas_admin');
            localStorage.removeItem('admin_token');
          } catch {
            // ignore storage errors
          }
          setAdminAuthVerifiedRevoked(true);
        }
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [role]);

  // Background refresh of user RBAC context + instant eviction if user was deactivated/suspended
  useEffect(() => {
    if (
      role !== 'client' ||
      !activeTenantId ||
      !activeTenantName ||
      activeTenantId === 'undefined' ||
      activeTenantId === 'null'
    ) {
      return;
    }

    let cancelled = false;
    refreshCurrentUserRbacContext(activeTenantId)
      .then((refreshed) => {
        if (cancelled) return;
        if (refreshed.isActive === false && !refreshed.isMasterAdmin) {
          clearSuspendedClientSession();
          if (typeof window !== 'undefined') {
            window.dispatchEvent(
              new CustomEvent('toast', {
                detail: {
                  type: 'error',
                  message:
                    'Seu acesso corporativo foi suspenso ou desativado pelo administrador da empresa.'
                }
              })
            );
          }
          setIsSuspendedEvicted(true);
        }
      })
      .catch(() => {
        // Keep current cached/synthesized RBAC session on transient offline errors
      });

    return () => {
      cancelled = true;
    };
  }, [role, activeTenantId, activeTenantName]);

  const isMasterAdmin = useMemo(
    () => Boolean(rbacSession?.isMasterAdmin) || isMasterPlatformAdmin(userEmail, userRole),
    [rbacSession?.isMasterAdmin, userEmail, userRole]
  );

  const isCompanyOwner = Boolean(rbacSession?.isCompanyOwner);

  const effectivePermissions = useMemo(() => {
    if (
      rbacSession?.permissions &&
      (!rbacSession.tenantId || !activeTenantId || rbacSession.tenantId === activeTenantId)
    ) {
      return rbacSession.permissions;
    }
    return resolveEffectivePermissions({
      legacyRole: userRole,
      isMasterAdmin,
      isCompanyOwner
    });
  }, [rbacSession, activeTenantId, userRole, isMasterAdmin, isCompanyOwner]);

  const normalizedPath = useMemo(
    () => normalizeRoutePathname(location.pathname),
    [location.pathname]
  );

  const routeRequirement = useMemo(
    () => getRequiredModuleForPath(location.pathname),
    [location.pathname]
  );

  // Personal profile & 1-click Google self-link (/settings/account) is accessible to all authenticated users
  // (company-wide credentials inside AccountSettings.tsx are gated at component level)
  const isPersonalAccountRoute = normalizedPath === '/settings/account';

  const isClientRouteAllowed = useMemo(() => {
    if (role !== 'client') return true;
    if (isPersonalAccountRoute) return true;
    return canAccessPath(location.pathname, effectivePermissions, {
      userEmail,
      userRole,
      isMasterAdmin,
      isCompanyOwner
    });
  }, [
    role,
    isPersonalAccountRoute,
    location.pathname,
    effectivePermissions,
    userEmail,
    userRole,
    isMasterAdmin,
    isCompanyOwner
  ]);

  // Real-time user activity & route presence heartbeat (throttled internally to 30s + sensitive milestones).
  // Strictly gated behind `isClientRouteAllowed` so blocked routes NEVER pollute `last_active_route` or log false `sensitive_route_accessed`.
  useEffect(() => {
    if (
      role !== 'client' ||
      !isClientRouteAllowed ||
      !activeTenantId ||
      !activeTenantName ||
      activeTenantId === 'undefined' ||
      activeTenantId === 'null'
    ) {
      return;
    }

    sendUserRouteHeartbeat(activeTenantId, location.pathname).catch(() => {});

    const keepAliveTimer = window.setInterval(() => {
      if (typeof document === 'undefined' || document.visibilityState === 'visible') {
        sendUserRouteHeartbeat(activeTenantId, location.pathname).catch(() => {});
      }
    }, 60_000);

    return () => {
      window.clearInterval(keepAliveTimer);
    };
  }, [role, isClientRouteAllowed, activeTenantId, activeTenantName, location.pathname]);

  const activeProfileName = rbacSession?.rbacProfileName || 'Atendente / Operador';
  const activeProfileId = rbacSession?.rbacProfileId || 'system_agent';

  const requiredPermissionDetails = useMemo(() => {
    if (routeRequirement.requiresMasterAdmin) {
      return {
        moduleLabel: 'Administração Global da Plataforma (Master SaaS)',
        capabilityLabel: 'Administrador Master Global'
      };
    }
    const modDef = routeRequirement.module ? RBAC_MODULES_BY_KEY[routeRequirement.module] : null;
    const capDef =
      modDef && routeRequirement.capability
        ? modDef.capabilities.find((c) => c.key === routeRequirement.capability)
        : null;

    return {
      moduleLabel: modDef?.label || 'Configurações & Governança da Empresa',
      capabilityLabel: capDef?.label || 'Visualizar módulo'
    };
  }, [routeRequirement]);

  // Throttled security audit log when an unauthorized route access attempt occurs (once per pathname visit)
  useEffect(() => {
    if (
      role !== 'client' ||
      !activeTenantId ||
      !activeTenantName ||
      activeTenantId === 'undefined' ||
      activeTenantId === 'null'
    ) {
      return;
    }

    if (isClientRouteAllowed) {
      lastDeniedAuditKeyRef.current = null;
      return;
    }

    const denyVisitKey = `${activeTenantId}::${normalizedPath}`;
    if (lastDeniedAuditKeyRef.current === denyVisitKey) {
      return;
    }
    lastDeniedAuditKeyRef.current = denyVisitKey;

    logSecurityAuditEvent(activeTenantId, {
      eventCategory: 'sensitive_access',
      eventAction: 'route_access_denied',
      severity: 'warning',
      targetEntityType: 'route',
      targetEntityId: normalizedPath,
      targetLabel: routeRequirement.labelPtBr,
      routePath: normalizedPath,
      summaryPtBr: `Bloqueio de rota por RBAC: acesso negado a "${routeRequirement.labelPtBr}" (${normalizedPath}) para o perfil "${activeProfileName}".`,
      metadata: {
        requiredModule: routeRequirement.module,
        requiredCapability: routeRequirement.capability,
        requiresMasterAdmin: routeRequirement.requiresMasterAdmin,
        profileId: activeProfileId,
        profileName: activeProfileName
      }
    }).catch(() => {});
  }, [
    role,
    activeTenantId,
    activeTenantName,
    isClientRouteAllowed,
    normalizedPath,
    routeRequirement,
    activeProfileId,
    activeProfileName
  ]);

  // ---------------------------------------------------------------------------
  // 1. Master Platform Admin Guard (/admin/*)
  // ---------------------------------------------------------------------------
  if (role === 'admin') {
    const hasAdminToken =
      typeof window !== 'undefined' && sessionStorage.getItem('admin_token') === 'true';
    const hasSaasAdminSession =
      typeof window !== 'undefined' && sessionStorage.getItem('saas_admin') === 'true';

    // When a client user is signed in (userEmail exists), strictly verify their email/role is Master Platform Admin
    // so ordinary company 'admin' / 'company_admin' accounts can NEVER enter /admin.
    const effectiveMasterRole = userEmail
      ? userRole
      : userRole || (hasSaasAdminSession ? 'saas_admin' : null);

    const hasMasterPrivilege =
      !adminAuthVerifiedRevoked && isMasterPlatformAdmin(userEmail, effectiveMasterRole);

    if (!hasAdminToken || !hasMasterPrivilege) {
      return <Navigate to="/admin/login" replace />;
    }

    return <Outlet />;
  }

  // ---------------------------------------------------------------------------
  // 2. Client Multi-Tenant SaaS Guard + RBAC Enforcement
  // ---------------------------------------------------------------------------
  if (role === 'client') {
    if (isSuspendedEvicted) {
      return <Navigate to="/login" replace />;
    }

    if (
      !activeTenantId ||
      !activeTenantName ||
      activeTenantId === 'undefined' ||
      activeTenantId === 'null'
    ) {
      return <Navigate to="/" replace />;
    }

    if (!isClientRouteAllowed) {
      const safeLandingPath = resolveDefaultLandingPath(effectivePermissions);
      const safeLandingLabel = describeRouteActivityPtBr(safeLandingPath);

      return (
        <div className="min-h-screen w-full bg-[#f0f2f5] dark:bg-[#0b141a] text-[#111b21] dark:text-[#e9edef] flex items-center justify-center p-4 sm:p-6 font-sans">
          <div className="w-full max-w-lg rounded-3xl bg-white/95 dark:bg-[#111b21]/95 backdrop-blur-xl border border-slate-200/80 dark:border-[#2a3942] shadow-2xl overflow-hidden animate-in fade-in zoom-in-95 duration-200">
            {/* Top Accent Banner */}
            <div className="px-6 pt-7 pb-5 bg-gradient-to-br from-amber-500/10 via-rose-500/5 to-transparent dark:from-amber-500/15 dark:via-rose-500/10 dark:to-transparent border-b border-slate-200/70 dark:border-[#2a3942]/80">
              <div className="flex items-start gap-4">
                <div className="w-12 h-12 rounded-2xl bg-amber-500/15 dark:bg-amber-500/20 border border-amber-500/30 flex items-center justify-center shrink-0 text-amber-600 dark:text-amber-400 shadow-sm">
                  <Lock className="w-6 h-6" />
                </div>
                <div className="min-w-0 flex-1">
                  <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-bold uppercase tracking-wider bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/25 mb-2">
                    <ShieldAlert className="w-3.5 h-3.5" />
                    Proteção Multi-Tenant RBAC
                  </span>
                  <h1 className="text-lg sm:text-xl font-extrabold tracking-tight text-slate-900 dark:text-white leading-snug">
                    🔒 Acesso Restrito pelo seu Perfil de Acesso
                  </h1>
                  <p className="text-xs sm:text-sm text-slate-600 dark:text-[#aebac1] mt-1 leading-relaxed">
                    Esta área exige uma permissão adicional que não está habilitada no seu perfil atual em{' '}
                    <span className="font-semibold text-slate-800 dark:text-white">
                      {activeTenantName}
                    </span>
                    .
                  </p>
                </div>
              </div>
            </div>

            {/* Diagnostic Details */}
            <div className="p-6 space-y-4">
              <div className="rounded-2xl bg-slate-50 dark:bg-[#202c33]/80 border border-slate-200/80 dark:border-[#2a3942] p-4 space-y-3">
                <div className="flex items-center justify-between gap-3 pb-2.5 border-b border-slate-200/70 dark:border-[#2a3942]/70">
                  <span className="text-xs font-medium text-slate-500 dark:text-[#8696a0]">
                    Seu Perfil Atual
                  </span>
                  <span
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-bold border ${getProfileBadgeStyle(
                      rbacSession?.rbacBadgeColor
                    )}`}
                  >
                    <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
                    {activeProfileName}
                  </span>
                </div>

                <div className="flex items-start justify-between gap-3 pb-2.5 border-b border-slate-200/70 dark:border-[#2a3942]/70">
                  <span className="text-xs font-medium text-slate-500 dark:text-[#8696a0] shrink-0">
                    Tela Solicitada
                  </span>
                  <div className="text-right min-w-0">
                    <p className="text-xs font-bold text-slate-800 dark:text-[#e9edef] truncate">
                      {routeRequirement.labelPtBr}
                    </p>
                    <p className="text-[11px] font-mono text-slate-400 dark:text-[#8696a0] truncate">
                      {normalizedPath}
                    </p>
                  </div>
                </div>

                <div className="space-y-1">
                  <span className="text-xs font-medium text-slate-500 dark:text-[#8696a0] block">
                    Permissão Necessária
                  </span>
                  <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1 pt-0.5">
                    <span className="text-xs font-bold text-slate-900 dark:text-white">
                      {requiredPermissionDetails.moduleLabel}
                    </span>
                    <span className="inline-flex items-center self-start sm:self-auto px-2 py-0.5 rounded-md text-[11px] font-semibold bg-rose-500/10 text-rose-700 dark:text-rose-300 border border-rose-500/25">
                      {requiredPermissionDetails.capabilityLabel}
                    </span>
                  </div>
                </div>
              </div>

              <p className="text-xs text-slate-500 dark:text-[#8696a0] leading-relaxed">
                Caso precise operar este módulo, solicite a liberação ao Administrador da Empresa em{' '}
                <strong className="text-slate-700 dark:text-[#d1d7db]">
                  Configurações ➔ Usuários &amp; Perfis de Acesso
                </strong>
                .
              </p>

              {/* Action Buttons */}
              <div className="pt-2 flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => navigate(safeLandingPath, { replace: true })}
                  className="flex-1 inline-flex items-center justify-center gap-2 px-4 py-3 rounded-xl bg-gradient-to-r from-[#00a884] to-emerald-600 hover:from-[#00bfa5] hover:to-[#00a884] text-white text-xs sm:text-sm font-bold shadow-lg shadow-[#00a884]/25 transition-all active:scale-[0.99] cursor-pointer"
                >
                  <span>Ir para {safeLandingLabel}</span>
                  <ArrowRight className="w-4 h-4 shrink-0" />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (typeof window !== 'undefined' && window.history.length > 2) {
                      navigate(-1);
                    } else {
                      navigate(safeLandingPath, { replace: true });
                    }
                  }}
                  className="inline-flex items-center justify-center gap-1.5 px-4 py-3 rounded-xl bg-slate-100 hover:bg-slate-200 dark:bg-[#202c33] dark:hover:bg-[#2a3942] text-slate-700 dark:text-[#d1d7db] border border-slate-200 dark:border-[#2a3942] text-xs sm:text-sm font-semibold transition-colors cursor-pointer"
                >
                  <ArrowLeft className="w-4 h-4 shrink-0" />
                  <span>Voltar</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      );
    }

    return <Outlet />;
  }

  return <Navigate to="/" replace />;
}
