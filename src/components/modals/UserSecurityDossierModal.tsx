import React, { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  X,
  Shield,
  Activity,
  History,
  KeyRound,
  Globe,
  CheckCircle2,
  XCircle,
  Clock,
  MapPin,
  Monitor,
  ExternalLink,
  ChevronDown,
  ChevronRight,
  Loader2,
  AlertTriangle,
  Lock,
  Edit3
} from 'lucide-react';
import { RBAC_MODULES_CATALOG } from '../../utils/rbacEngine.mjs';
import {
  TenantRbacUserRecord,
  TenantSecurityAuditLogRecord,
  fetchTenantSecurityAuditLogs
} from '../../services/rbacService';

interface UserSecurityDossierModalProps {
  isOpen: boolean;
  onClose: () => void;
  tenantId: string;
  user: TenantRbacUserRecord | null;
  instanceLabelsById?: Record<string, string>;
  companyLabelsById?: Record<string, string>;
  canEditUser?: boolean;
  onEditUser?: (user: TenantRbacUserRecord) => void;
}

type DossierTab = 'permissions' | 'telemetry' | 'audit';

function formatDateTimePtBr(iso?: string | null): string {
  if (!iso) return 'Nunca registrado';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'Data inválida';
  return d.toLocaleString('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  });
}

function summarizeUserAgent(ua?: string | null): string {
  if (!ua) return 'Dispositivo não identificado';
  const browser =
    /Edg\//i.test(ua)
      ? 'Edge'
      : /Chrome\//i.test(ua)
        ? 'Chrome'
        : /Firefox\//i.test(ua)
          ? 'Firefox'
          : /Safari\//i.test(ua)
            ? 'Safari'
            : 'Navegador Web';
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
              : 'SO';
  return `${browser} • ${os}`;
}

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

export const UserSecurityDossierModal: React.FC<UserSecurityDossierModalProps> = ({
  isOpen,
  onClose,
  tenantId,
  user,
  instanceLabelsById = {},
  companyLabelsById = {},
  canEditUser = false,
  onEditUser
}) => {
  const navigate = useNavigate();
  const [activeTab, setActiveTab] = useState<DossierTab>('permissions');
  const [auditLogs, setAuditLogs] = useState<TenantSecurityAuditLogRecord[]>([]);
  const [loadingLogs, setLoadingLogs] = useState(false);
  const [auditScope, setAuditScope] = useState<'all' | 'target' | 'actor'>('all');
  const [expandedLogIds, setExpandedLogIds] = useState<Record<string, boolean>>({});

  useEffect(() => {
    if (!isOpen || !user || !tenantId) return;
    setActiveTab('permissions');
    setExpandedLogIds({});

    let cancelled = false;
    setLoadingLogs(true);
    fetchTenantSecurityAuditLogs(tenantId, { limit: 200 })
      .then((rows) => {
        if (cancelled) return;
        const uId = user.id.toLowerCase();
        const uEmail = (user.email || '').toLowerCase();
        const gEmail = (user.googleEmail || '').toLowerCase();
        const relevant = rows.filter((log) => {
          const targetIdMatch = (log.targetEntityId || '').toLowerCase() === uId;
          const actorIdMatch = (log.actorTenantUserId || '').toLowerCase() === uId;
          const actorEmailMatch =
            Boolean(uEmail && (log.actorEmail || '').toLowerCase() === uEmail) ||
            Boolean(gEmail && (log.actorEmail || '').toLowerCase() === gEmail);
          const labelMatch =
            Boolean(uEmail && (log.targetLabel || '').toLowerCase().includes(uEmail)) ||
            Boolean(uEmail && (log.summaryPtBr || '').toLowerCase().includes(uEmail));
          return targetIdMatch || actorIdMatch || actorEmailMatch || labelMatch;
        });
        setAuditLogs(relevant);
      })
      .catch(() => {
        if (!cancelled) setAuditLogs([]);
      })
      .finally(() => {
        if (!cancelled) setLoadingLogs(false);
      });

    return () => {
      cancelled = true;
    };
  }, [isOpen, user?.id, tenantId]);

  const filteredLogs = useMemo(() => {
    if (!user) return [];
    const uId = user.id.toLowerCase();
    const uEmail = (user.email || '').toLowerCase();
    const gEmail = (user.googleEmail || '').toLowerCase();

    return auditLogs.filter((log) => {
      if (auditScope === 'target') {
        return (
          (log.targetEntityId || '').toLowerCase() === uId ||
          Boolean(uEmail && (log.targetLabel || '').toLowerCase().includes(uEmail))
        );
      }
      if (auditScope === 'actor') {
        return (
          (log.actorTenantUserId || '').toLowerCase() === uId ||
          Boolean(uEmail && (log.actorEmail || '').toLowerCase() === uEmail) ||
          Boolean(gEmail && (log.actorEmail || '').toLowerCase() === gEmail)
        );
      }
      return true;
    });
  }, [auditLogs, auditScope, user]);

  if (!isOpen || !user) return null;

  const initials = (user.fullName || user.email || 'US').slice(0, 2).toUpperCase();
  const pillClass = BADGE_PILL_CLASSES[user.rbacBadgeColor] || BADGE_PILL_CLASSES.slate;
  const hasCustomOverrides =
    user.customPermissionsOverride && Object.keys(user.customPermissionsOverride).length > 0;

  return (
    <div
      className="fixed inset-0 z-[120] flex items-center justify-center p-3 sm:p-5 bg-black/70 backdrop-blur-sm animate-in fade-in duration-200"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-4xl max-h-[90vh] flex flex-col bg-white dark:bg-[#14171c] border border-slate-200 dark:border-white/10 rounded-2xl shadow-2xl overflow-hidden animate-in zoom-in-95 duration-200"
      >
        {/* Header */}
        <div className="px-6 py-5 border-b border-slate-200 dark:border-white/10 bg-slate-50/90 dark:bg-[#191d24]/95 flex flex-wrap items-start justify-between gap-4 shrink-0">
          <div className="flex items-center gap-4 min-w-0">
            <div className="relative shrink-0">
              {user.googleAvatarUrl ? (
                <img
                  src={user.googleAvatarUrl}
                  alt={user.fullName}
                  className="w-14 h-14 rounded-2xl object-cover border border-slate-200 dark:border-white/15"
                />
              ) : (
                <div className="w-14 h-14 rounded-2xl bg-gradient-to-br from-indigo-500 to-blue-600 text-white font-bold text-lg flex items-center justify-center shadow-inner">
                  {initials}
                </div>
              )}
              <span
                className={`absolute -bottom-1 -right-1 w-4 h-4 rounded-full border-2 border-white dark:border-[#191d24] ${
                  !user.isActive
                    ? 'bg-rose-500'
                    : user.isOnlineNow
                      ? 'bg-emerald-500 animate-pulse'
                      : 'bg-slate-400'
                }`}
                title={
                  !user.isActive
                    ? 'Acesso suspenso'
                    : user.isOnlineNow
                      ? 'Online agora'
                      : 'Offline'
                }
              />
            </div>

            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-lg font-bold text-slate-900 dark:text-white truncate">
                  {user.fullName || 'Usuário Sem Nome'}
                </h3>
                <span
                  className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-lg text-xs font-semibold border ${pillClass}`}
                >
                  <Shield className="w-3.5 h-3.5" />
                  {user.rbacProfileName}
                </span>
                {user.isActive ? (
                  <span className="px-2 py-0.5 rounded-md text-[11px] font-semibold bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/25">
                    Ativo
                  </span>
                ) : (
                  <span className="px-2 py-0.5 rounded-md text-[11px] font-semibold bg-rose-500/15 text-rose-700 dark:text-rose-300 border border-rose-500/25">
                    Suspenso
                  </span>
                )}
              </div>
              <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400 mt-0.5 truncate">
                {user.email}
                {user.googleEmail ? ` • Google: ${user.googleEmail}` : ''}
              </p>
              {user.collaboratorProfileId && (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    navigate(`/rh/colaboradores?profileId=${encodeURIComponent(user.collaboratorProfileId!)}`);
                  }}
                  className="mt-1.5 inline-flex items-center gap-1.5 text-xs font-semibold text-cyan-600 dark:text-cyan-400 hover:underline"
                >
                  <span>Ficha RH 360º: {user.collaboratorName || 'Colaborador Vinculado'}</span>
                  <ExternalLink className="w-3 h-3" />
                </button>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2">
            {canEditUser && onEditUser && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onEditUser(user);
                }}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold bg-indigo-600 hover:bg-indigo-500 text-white transition-colors"
              >
                <Edit3 className="w-3.5 h-3.5" />
                <span>Editar Acesso</span>
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="p-2 rounded-xl text-slate-400 hover:text-slate-700 dark:hover:text-white hover:bg-slate-200/60 dark:hover:bg-white/5 transition-colors"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Sub-tabs */}
        <div className="px-6 pt-3 border-b border-slate-200 dark:border-white/10 bg-slate-50/40 dark:bg-[#161a21] flex items-center gap-2 overflow-x-auto shrink-0">
          <button
            type="button"
            onClick={() => setActiveTab('permissions')}
            className={`px-4 py-2.5 text-xs sm:text-sm font-semibold border-b-2 transition-colors whitespace-nowrap flex items-center gap-2 ${
              activeTab === 'permissions'
                ? 'border-indigo-500 text-indigo-600 dark:text-indigo-400'
                : 'border-transparent text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
            }`}
          >
            <Shield className="w-4 h-4" />
            <span>Permissões Efetivas (11 Módulos)</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('telemetry')}
            className={`px-4 py-2.5 text-xs sm:text-sm font-semibold border-b-2 transition-colors whitespace-nowrap flex items-center gap-2 ${
              activeTab === 'telemetry'
                ? 'border-indigo-500 text-indigo-600 dark:text-indigo-400'
                : 'border-transparent text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
            }`}
          >
            <Activity className="w-4 h-4" />
            <span>Sessão, Atividade & Google OAuth</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('audit')}
            className={`px-4 py-2.5 text-xs sm:text-sm font-semibold border-b-2 transition-colors whitespace-nowrap flex items-center gap-2 ${
              activeTab === 'audit'
                ? 'border-indigo-500 text-indigo-600 dark:text-indigo-400'
                : 'border-transparent text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
            }`}
          >
            <History className="w-4 h-4" />
            <span>Histórico de Auditoria ({auditLogs.length})</span>
          </button>
        </div>

        {/* Content */}
        <div className="flex-1 overflow-y-auto p-6 space-y-5">
          {!user.isActive && (
            <div className="p-3.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-700 dark:text-rose-300 text-xs flex items-start gap-2.5">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <div>
                <p className="font-bold">Conta Corporativa Suspensa</p>
                <p className="mt-0.5">
                  Suspensa em {formatDateTimePtBr(user.deactivatedAt)}
                  {user.deactivatedReason ? ` • Motivo: ${user.deactivatedReason}` : ''}
                </p>
              </div>
            </div>
          )}

          {activeTab === 'permissions' && (
            <div className="space-y-5">
              {hasCustomOverrides && (
                <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-700 dark:text-amber-300 text-xs">
                  Este usuário possui <strong>ajustes individuais (override)</strong> aplicados sobre o perfil base <strong>{user.rbacProfileName}</strong>.
                </div>
              )}

              {/* Inboxes & Companies scope */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-white/[0.03] border border-slate-200 dark:border-white/10">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    Caixas de Entrada WhatsApp Liberadas
                  </span>
                  <div className="flex flex-wrap gap-1.5 mt-2">
                    {user.allowedInstances.length > 0 ? (
                      user.allowedInstances.map((id) => (
                        <span
                          key={id}
                          className="px-2.5 py-1 rounded-lg text-xs font-medium bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border border-emerald-500/25"
                        >
                          {instanceLabelsById[id] || id}
                        </span>
                      ))
                    ) : user.effectivePermissions.instances.delete_manage ||
                      user.rbacProfileId === 'system_admin' ? (
                      <span className="text-xs font-semibold text-emerald-600 dark:text-emerald-400">
                        Todas as caixas da empresa (Acesso Administrador)
                      </span>
                    ) : (
                      <span className="text-xs text-amber-600 dark:text-amber-400">
                        Nenhuma caixa vinculada explicitamente
                      </span>
                    )}
                  </div>
                </div>

                <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-white/[0.03] border border-slate-200 dark:border-white/10">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    Empresas Autorizadas no Grupo
                  </span>
                  <div className="flex flex-wrap gap-1.5 mt-2">
                    {user.allowedCompanies.length > 0 ? (
                      user.allowedCompanies.map((cid) => (
                        <span
                          key={cid}
                          className="px-2.5 py-1 rounded-lg text-xs font-medium bg-blue-500/10 text-blue-700 dark:text-blue-300 border border-blue-500/25"
                        >
                          {companyLabelsById[cid] || cid}
                        </span>
                      ))
                    ) : (
                      <span className="text-xs text-slate-500">Empresa atual</span>
                    )}
                  </div>
                </div>
              </div>

              {/* 11 Modules Grid */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {RBAC_MODULES_CATALOG.map((mod) => {
                  const modPerms = user.effectivePermissions[mod.key] as unknown as Record<
                    string,
                    boolean
                  >;
                  const canView = Boolean(modPerms?.view);
                  return (
                    <div
                      key={mod.key}
                      className={`p-4 rounded-xl border ${
                        canView
                          ? 'bg-white dark:bg-[#191d24] border-slate-200 dark:border-white/10'
                          : 'bg-slate-50/70 dark:bg-white/[0.02] border-slate-200/60 dark:border-white/5 opacity-75'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2 mb-2.5">
                        <span className="text-xs font-bold text-slate-900 dark:text-white">
                          {mod.label}
                        </span>
                        {canView ? (
                          <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-600 dark:text-emerald-400">
                            <CheckCircle2 className="w-3.5 h-3.5" /> Liberado
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-400">
                            <Lock className="w-3 h-3" /> Bloqueado
                          </span>
                        )}
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {mod.capabilities.map((cap) => {
                          const allowed = Boolean(modPerms?.[cap.key]);
                          return (
                            <span
                              key={cap.key}
                              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-medium border ${
                                allowed
                                  ? cap.isSensitive
                                    ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30'
                                    : 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/25'
                                  : 'bg-slate-100 dark:bg-black/25 text-slate-400 dark:text-slate-500 border-slate-200 dark:border-white/5 line-through'
                              }`}
                            >
                              {allowed ? (
                                <CheckCircle2 className="w-3 h-3 shrink-0" />
                              ) : (
                                <XCircle className="w-3 h-3 shrink-0" />
                              )}
                              <span>{cap.shortLabel}</span>
                            </span>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {activeTab === 'telemetry' && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="p-4 rounded-2xl bg-slate-50 dark:bg-[#191d24] border border-slate-200 dark:border-white/10 space-y-3">
                <h4 className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 flex items-center gap-2">
                  <Activity className="w-4 h-4 text-emerald-500" />
                  Telemetria de Sessão & Navegação
                </h4>
                <div className="space-y-2.5 text-xs">
                  <div className="flex justify-between gap-2 py-1.5 border-b border-slate-200/70 dark:border-white/5">
                    <span className="text-slate-500">Presença atual:</span>
                    <span className="font-semibold text-slate-900 dark:text-white">
                      {user.isOnlineNow ? '🟢 Online agora (últimos 5 min)' : '⚪ Offline'}
                    </span>
                  </div>
                  <div className="flex justify-between gap-2 py-1.5 border-b border-slate-200/70 dark:border-white/5">
                    <span className="text-slate-500 flex items-center gap-1">
                      <MapPin className="w-3.5 h-3.5" /> Última tela/módulo:
                    </span>
                    <span className="font-semibold text-slate-900 dark:text-white text-right">
                      {user.lastActiveActivityPtBr || 'Sem atividade registrada'}
                      {user.lastActiveRoute ? (
                        <span className="block text-[10px] font-mono text-slate-400">
                          {user.lastActiveRoute}
                        </span>
                      ) : null}
                    </span>
                  </div>
                  <div className="flex justify-between gap-2 py-1.5 border-b border-slate-200/70 dark:border-white/5">
                    <span className="text-slate-500 flex items-center gap-1">
                      <Clock className="w-3.5 h-3.5" /> Última interação:
                    </span>
                    <span className="font-semibold text-slate-900 dark:text-white">
                      {formatDateTimePtBr(user.lastActiveAt)}
                    </span>
                  </div>
                  <div className="flex justify-between gap-2 py-1.5 border-b border-slate-200/70 dark:border-white/5">
                    <span className="text-slate-500">Último login:</span>
                    <span className="font-semibold text-slate-900 dark:text-white">
                      {formatDateTimePtBr(user.lastLoginAt)}
                      {user.lastLoginMethod ? ` (${user.lastLoginMethod})` : ''}
                    </span>
                  </div>
                  <div className="flex justify-between gap-2 py-1.5 border-b border-slate-200/70 dark:border-white/5">
                    <span className="text-slate-500">Total de logins contabilizados:</span>
                    <span className="font-bold text-indigo-600 dark:text-indigo-400">
                      {user.loginCount || 0}
                    </span>
                  </div>
                  <div className="flex justify-between gap-2 py-1.5">
                    <span className="text-slate-500 flex items-center gap-1">
                      <Monitor className="w-3.5 h-3.5" /> Navegador / SO:
                    </span>
                    <span
                      className="font-semibold text-slate-900 dark:text-white text-right truncate max-w-[220px]"
                      title={user.lastUserAgent || ''}
                    >
                      {summarizeUserAgent(user.lastUserAgent)}
                    </span>
                  </div>
                </div>
              </div>

              <div className="p-4 rounded-2xl bg-slate-50 dark:bg-[#191d24] border border-slate-200 dark:border-white/10 space-y-3">
                <h4 className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 flex items-center gap-2">
                  <KeyRound className="w-4 h-4 text-blue-500" />
                  Credenciais & Vínculo Google 1-Clique
                </h4>
                <div className="space-y-3 text-xs">
                  <div className="p-3 rounded-xl bg-white dark:bg-black/25 border border-slate-200 dark:border-white/10 flex items-center justify-between">
                    <div className="flex items-center gap-2.5">
                      <KeyRound className="w-4 h-4 text-amber-500" />
                      <div>
                        <p className="font-bold text-slate-900 dark:text-white">Senha Corporativa</p>
                        <p className="text-[11px] text-slate-500">
                          Hash seguro (valor oculto por segurança)
                        </p>
                      </div>
                    </div>
                    <span
                      className={`px-2.5 py-1 rounded-lg font-semibold ${
                        user.hasPassword
                          ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                          : 'bg-slate-500/15 text-slate-500'
                      }`}
                    >
                      {user.hasPassword ? 'Configurada' : 'Não definida'}
                    </span>
                  </div>

                  <div className="p-3 rounded-xl bg-white dark:bg-black/25 border border-slate-200 dark:border-white/10 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <Globe className="w-4 h-4 text-blue-500 shrink-0" />
                        <div className="min-w-0">
                          <p className="font-bold text-slate-900 dark:text-white">
                            Login Google OAuth2 (1 Clique)
                          </p>
                          <p className="text-[11px] text-slate-500 truncate">
                            {user.googleEmail || 'Nenhuma Conta Google vinculada'}
                          </p>
                        </div>
                      </div>
                      <span
                        className={`px-2.5 py-1 rounded-lg font-semibold shrink-0 ${
                          user.isGoogleLinked
                            ? 'bg-blue-500/15 text-blue-700 dark:text-blue-300'
                            : 'bg-slate-500/15 text-slate-500'
                        }`}
                      >
                        {user.isGoogleLinked ? 'Vinculada' : 'Pendente'}
                      </span>
                    </div>
                    {user.isGoogleLinked && (
                      <div className="pt-2 border-t border-slate-100 dark:border-white/5 text-[11px] text-slate-500 space-y-1">
                        <div>Vinculada em: {formatDateTimePtBr(user.googleLinkedAt)}</div>
                        {user.googleSub && (
                          <div className="font-mono truncate">Google Sub ID: {user.googleSub}</div>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </div>
          )}

          {activeTab === 'audit' && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 flex-wrap">
                  {[
                    { id: 'all', label: 'Todos os Eventos' },
                    { id: 'target', label: 'Alterações Neste Usuário' },
                    { id: 'actor', label: 'Ações Feitas Pelo Usuário' }
                  ].map((pill) => (
                    <button
                      key={pill.id}
                      type="button"
                      onClick={() => setAuditScope(pill.id as 'all' | 'target' | 'actor')}
                      className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                        auditScope === pill.id
                          ? 'bg-indigo-600 text-white'
                          : 'bg-slate-100 dark:bg-white/5 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-white/10'
                      }`}
                    >
                      {pill.label}
                    </button>
                  ))}
                </div>
              </div>

              {loadingLogs ? (
                <div className="py-12 flex items-center justify-center text-slate-400 gap-2 text-sm">
                  <Loader2 className="w-5 h-5 animate-spin" />
                  <span>Carregando trilha de auditoria...</span>
                </div>
              ) : filteredLogs.length === 0 ? (
                <div className="py-12 text-center text-sm text-slate-500 dark:text-slate-400">
                  Nenhum registro de auditoria encontrado para este filtro.
                </div>
              ) : (
                <div className="space-y-2.5">
                  {filteredLogs.map((log) => {
                    const isExpanded = Boolean(expandedLogIds[log.id]);
                    const hasDiffs = Array.isArray(log.changedFields) && log.changedFields.length > 0;
                    return (
                      <div
                        key={log.id}
                        className="rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50/70 dark:bg-[#191d24] p-3.5"
                      >
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0 space-y-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span
                                className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase ${
                                  log.severity === 'critical'
                                    ? 'bg-rose-500/15 text-rose-600 dark:text-rose-300'
                                    : log.severity === 'warning'
                                      ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                                      : 'bg-blue-500/15 text-blue-700 dark:text-blue-300'
                                }`}
                              >
                                {log.eventAction}
                              </span>
                              <span className="text-xs font-semibold text-slate-900 dark:text-white">
                                {log.summaryPtBr}
                              </span>
                            </div>
                            <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-500 dark:text-slate-400">
                              <span>Por: {log.actorName}</span>
                              {log.authMethod && <span>• Método: {log.authMethod}</span>}
                              {log.routeActivityPtBr && <span>• Tela: {log.routeActivityPtBr}</span>}
                              <span>• {formatDateTimePtBr(log.createdAt)}</span>
                            </div>
                          </div>

                          {hasDiffs && (
                            <button
                              type="button"
                              onClick={() =>
                                setExpandedLogIds((prev) => ({
                                  ...prev,
                                  [log.id]: !prev[log.id]
                                }))
                              }
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-semibold bg-white dark:bg-white/5 border border-slate-200 dark:border-white/10 text-slate-700 dark:text-slate-300 shrink-0"
                            >
                              {isExpanded ? (
                                <ChevronDown className="w-3.5 h-3.5" />
                              ) : (
                                <ChevronRight className="w-3.5 h-3.5" />
                              )}
                              <span>Diff ({log.changedFields.length})</span>
                            </button>
                          )}
                        </div>

                        {isExpanded && hasDiffs && (
                          <div className="mt-3 pt-3 border-t border-slate-200 dark:border-white/10 space-y-1.5">
                            {log.changedFields.map((ch: any, idx: number) => (
                              <div
                                key={`${log.id}-ch-${idx}`}
                                className="text-xs flex flex-wrap items-center gap-1.5 bg-white dark:bg-black/25 px-3 py-1.5 rounded-lg border border-slate-200/70 dark:border-white/5"
                              >
                                <span className="font-semibold text-slate-700 dark:text-slate-200">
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
    </div>
  );
};
