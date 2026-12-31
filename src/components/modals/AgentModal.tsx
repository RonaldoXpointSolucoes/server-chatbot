import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  X,
  Loader2,
  Check,
  Eye,
  EyeOff,
  Shield,
  Globe,
  KeyRound,
  ChevronDown,
  ChevronRight,
  CheckCircle2,
  Lock,
  AlertTriangle,
  Unlink,
  UserCheck
} from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { useChatStore } from '../../store/chatStore';
import { supabase, masterSupabase } from '../../services/supabase';
import { shouldResetModalForm } from '../../utils/realtimeEditStability.mjs';
import {
  RBAC_MODULES_CATALOG,
  mapLegacyRoleToSystemProfileId,
  normalizePermissionsMatrix
} from '../../utils/rbacEngine.mjs';
import {
  startTenantGoogleOAuth,
  verifyGoogleOAuthIdentity,
  VerifiedGoogleOAuthIdentity
} from '../../utils/tenantGoogleOAuth';
import {
  TenantRbacProfile,
  TenantRbacUserRecord,
  createTenantRbacUser,
  fetchTenantRbacProfiles,
  linkGoogleToTenantUser,
  refreshCurrentUserRbacContext,
  unlinkGoogleFromTenantUser,
  updateTenantRbacUser
} from '../../services/rbacService';

interface AgentModalProps {
  isOpen: boolean;
  onClose: () => void;
  agentToEdit?: TenantRbacUserRecord | any | null;
  availableProfiles?: TenantRbacProfile[];
  onSaved?: (savedUser: TenantRbacUserRecord) => void;
}

function emitToast(type: 'success' | 'error' | 'info', message: string) {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('toast', { detail: { type, message } }));
  }
}

export const AgentModal: React.FC<AgentModalProps> = ({
  isOpen,
  onClose,
  agentToEdit,
  availableProfiles,
  onSaved
}) => {
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [selectedProfileId, setSelectedProfileId] = useState<string>('system_agent');
  const [showMatrixPreview, setShowMatrixPreview] = useState(false);
  const [isActive, setIsActive] = useState(true);
  const [collaboratorProfileId, setCollaboratorProfileId] = useState<string>('');
  const [signature, setSignature] = useState('');
  const [useSignature, setUseSignature] = useState(false);

  // Google 1-Click OAuth state (NEVER manually typed!)
  const [linkedGoogleEmail, setLinkedGoogleEmail] = useState<string | null>(null);
  const [linkedGoogleAvatar, setLinkedGoogleAvatar] = useState<string | null>(null);
  const [pendingGoogleIdentity, setPendingGoogleIdentity] =
    useState<VerifiedGoogleOAuthIdentity | null>(null);
  const [googleBusy, setGoogleBusy] = useState(false);
  const [hasExistingPassword, setHasExistingPassword] = useState(false);

  // Multi-company & WhatsApp inbox scopes
  const [allowedInstances, setAllowedInstances] = useState<string[]>([]);
  const [allowedCompanies, setAllowedCompanies] = useState<string[]>([]);
  const [allInstances, setAllInstances] = useState<any[]>([]);
  const [allCompanies, setAllCompanies] = useState<any[]>([]);
  const [hrCollaborators, setHrCollaborators] = useState<
    Array<{ id: string; name: string; email?: string | null; is_active?: boolean }>
  >([]);
  const [localProfiles, setLocalProfiles] = useState<TenantRbacProfile[]>([]);

  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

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

  const profilesList = useMemo(() => {
    const source =
      availableProfiles && availableProfiles.length > 0 ? availableProfiles : localProfiles;
    // Exclude template-only preset from direct user assignment dropdown unless already assigned
    return source.filter(
      (p) =>
        !p.isTemplate ||
        p.id === selectedProfileId ||
        p.dbId === selectedProfileId
    );
  }, [availableProfiles, localProfiles, selectedProfileId]);

  const selectedProfile = useMemo(() => {
    return (
      profilesList.find(
        (p) =>
          p.id === selectedProfileId ||
          p.dbId === selectedProfileId ||
          p.slug === selectedProfileId
      ) ||
      localProfiles.find(
        (p) =>
          p.id === selectedProfileId ||
          p.dbId === selectedProfileId ||
          p.slug === selectedProfileId
      ) ||
      null
    );
  }, [profilesList, localProfiles, selectedProfileId]);

  const previewPermissions = useMemo(() => {
    return normalizePermissionsMatrix(selectedProfile?.permissions);
  }, [selectedProfile]);

  const wasOpenRef = useRef(false);
  const lastTargetKeyRef = useRef<string | null>(null);
  const agentTargetKey = agentToEdit?.id || '__new__';

  useEffect(() => {
    const shouldInit = shouldResetModalForm({
      wasOpen: wasOpenRef.current,
      isOpen,
      prevTargetKey: lastTargetKeyRef.current,
      nextTargetKey: agentTargetKey
    });
    wasOpenRef.current = isOpen;
    if (!isOpen) {
      lastTargetKeyRef.current = null;
      return;
    }
    if (!shouldInit) return;
    lastTargetKeyRef.current = agentTargetKey;

    setErrorMsg(null);
    setPassword(''); // NEVER hydrate plaintext password into input!
    setShowPassword(false);
    setPendingGoogleIdentity(null);
    setShowMatrixPreview(false);

    if (agentToEdit) {
      setFullName(agentToEdit.fullName || agentToEdit.full_name || '');
      setEmail(agentToEdit.email || '');
      const resolvedProfileId =
        agentToEdit.rbacProfileId ||
        agentToEdit.rbac_profile_id ||
        mapLegacyRoleToSystemProfileId(agentToEdit.role);
      setSelectedProfileId(resolvedProfileId);
      setIsActive(agentToEdit.isActive ?? agentToEdit.is_active ?? true);
      setCollaboratorProfileId(
        agentToEdit.collaboratorProfileId || agentToEdit.collaborator_profile_id || ''
      );
      const existingAllowedCompanies =
        Array.isArray(agentToEdit.allowedCompanies || agentToEdit.allowed_companies) &&
        (agentToEdit.allowedCompanies || agentToEdit.allowed_companies).length > 0
          ? agentToEdit.allowedCompanies || agentToEdit.allowed_companies
          : activeTenantId
            ? [activeTenantId]
            : [];
      setAllowedCompanies(existingAllowedCompanies);
      setAllowedInstances(agentToEdit.allowedInstances || agentToEdit.allowed_instances || []);
      setSignature(agentToEdit.signature || '');
      setUseSignature(Boolean(agentToEdit.useSignature ?? agentToEdit.use_signature));
      setLinkedGoogleEmail(
        agentToEdit.googleEmail ||
          agentToEdit.google_email ||
          agentToEdit.settings?.google_email ||
          null
      );
      setLinkedGoogleAvatar(agentToEdit.googleAvatarUrl || agentToEdit.google_avatar_url || null);
      setHasExistingPassword(
        typeof agentToEdit.hasPassword === 'boolean'
          ? agentToEdit.hasPassword
          : Boolean(agentToEdit.password)
      );
    } else {
      setFullName('');
      setEmail('');
      setSelectedProfileId('system_agent');
      setIsActive(true);
      setCollaboratorProfileId('');
      setAllowedInstances([]);
      setAllowedCompanies(activeTenantId ? [activeTenantId] : []);
      setSignature('');
      setUseSignature(false);
      setLinkedGoogleEmail(null);
      setLinkedGoogleAvatar(null);
      setHasExistingPassword(false);
    }

    const loadContextData = async () => {
      if (!activeTenantId) return;
      const db = masterSupabase || supabase;
      try {
        if (!availableProfiles || availableProfiles.length === 0) {
          const profs = await fetchTenantRbacProfiles(activeTenantId);
          setLocalProfiles(profs);
        }

        const { data: currentComp } = await db
          .from('companies')
          .select('id, name, economic_group_id')
          .eq('id', activeTenantId)
          .maybeSingle();

        let allowedTenants = [activeTenantId];
        if (currentComp?.economic_group_id) {
          const { data: groupCompanies } = await db
            .from('companies')
            .select('id')
            .eq('economic_group_id', currentComp.economic_group_id);
          if (groupCompanies && groupCompanies.length > 0) {
            allowedTenants = groupCompanies.map((c: any) => c.id);
          }
        }

        const [{ data: companies }, { data: instances }, { data: collabs }] = await Promise.all([
          db.from('companies').select('id, name').in('id', allowedTenants),
          db
            .from('whatsapp_instances')
            .select('id, display_name, tenant_id')
            .in('tenant_id', allowedTenants),
          db
            .from('users_profiles')
            .select('id, name, email, is_active')
            .eq('tenant_id', activeTenantId)
            .order('name', { ascending: true })
        ]);

        if (companies) setAllCompanies(companies);
        if (instances) setAllInstances(instances);
        if (collabs) setHrCollaborators(collabs);
      } catch (err) {
        console.error('Erro ao carregar dados auxiliares do modal RBAC:', err);
      }
    };

    loadContextData();
  }, [isOpen, agentTargetKey, activeTenantId, availableProfiles]);

  if (!isOpen) return null;

  const toggleInstance = (id: string) => {
    setAllowedInstances((prev) =>
      prev.includes(id) ? prev.filter((i) => i !== id) : [...prev, id]
    );
  };

  const toggleCompany = (id: string) => {
    setAllowedCompanies((prev) => {
      if (prev.includes(id)) {
        // Never allow removing the primary active company if it's the last one selected
        if (prev.length === 1 && id === activeTenantId) {
          return prev;
        }
        const nextCompanies = prev.filter((c) => c !== id);
        const instancesToRemove = allInstances
          .filter((i) => i.tenant_id === id)
          .map((i) => i.id);
        setAllowedInstances((currInst) =>
          currInst.filter((i) => !instancesToRemove.includes(i))
        );
        return nextCompanies.length > 0
          ? nextCompanies
          : activeTenantId
            ? [activeTenantId]
            : [];
      }
      return [...prev, id];
    });
  };

  /**
   * 1-Click Google OAuth Link — opens `accounts.google.com` popup SYNCHRONOUSLY in click handler.
   * ZERO manual email input.
   */
  const handleOneClickGoogleLink = () => {
    if (!activeTenantId) {
      setErrorMsg('Empresa ativa não identificada.');
      return;
    }
    setErrorMsg(null);
    setGoogleBusy(true);

    // Must invoke startTenantGoogleOAuth synchronously in click call stack
    startTenantGoogleOAuth({
      mode: 'link_user',
      tenantId: activeTenantId,
      targetUserId: agentToEdit?.id || null,
      returnPath: '/settings/agents'
    })
      .then(async (callbackPayload) => {
        if (!callbackPayload?.accessToken) {
          // Redirected in same-tab mode (mobile/PWA); mount handler in AgentsList completes it
          return;
        }
        const verified = await verifyGoogleOAuthIdentity(callbackPayload.accessToken);

        if (agentToEdit?.id) {
          const updated = await linkGoogleToTenantUser(activeTenantId, agentToEdit.id, {
            email: verified.email,
            googleSub: verified.googleSub,
            avatarUrl: verified.avatarUrl,
            fullName: verified.fullName
          });
          setLinkedGoogleEmail(updated.googleEmail);
          setLinkedGoogleAvatar(updated.googleAvatarUrl);
          await fetchTenantAgents();
          emitToast(
            'success',
            `Conta Google (${verified.email}) vinculada com sucesso a ${updated.fullName}!`
          );
          onSaved?.(updated);
        } else {
          setPendingGoogleIdentity(verified);
          setLinkedGoogleEmail(verified.email);
          setLinkedGoogleAvatar(verified.avatarUrl);
          if (!email.trim()) setEmail(verified.email);
          if (!fullName.trim() && verified.fullName) setFullName(verified.fullName);
          emitToast(
            'success',
            `Conta Google verificada (${verified.email}) pronta para vínculo ao salvar!`
          );
        }
      })
      .catch((err: any) => {
        setErrorMsg(err?.message || 'Não foi possível concluir o vínculo com a Conta Google.');
      })
      .finally(() => {
        setGoogleBusy(false);
      });
  };

  const handleUnlinkGoogle = async () => {
    if (!linkedGoogleEmail) return;
    if (!agentToEdit?.id) {
      setPendingGoogleIdentity(null);
      setLinkedGoogleEmail(null);
      setLinkedGoogleAvatar(null);
      return;
    }

    setGoogleBusy(true);
    setErrorMsg(null);
    try {
      const updated = await unlinkGoogleFromTenantUser(activeTenantId, agentToEdit.id);
      setLinkedGoogleEmail(null);
      setLinkedGoogleAvatar(null);
      await fetchTenantAgents();
      emitToast('info', 'Vínculo com Conta Google removido.');
      onSaved?.(updated);
    } catch (err: any) {
      setErrorMsg(
        err?.message ||
          'Para desvincular o Google, defina primeiro uma senha de acesso para o usuário.'
      );
    } finally {
      setGoogleBusy(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!fullName.trim() || !email.trim()) {
      setErrorMsg('Preencha o nome completo e o e-mail corporativo.');
      return;
    }
    if (!activeTenantId) {
      setErrorMsg('Empresa ativa não identificada.');
      return;
    }

    const trimmedPassword = password.trim();
    if (!agentToEdit && !trimmedPassword && !linkedGoogleEmail) {
      setErrorMsg(
        'Defina uma senha inicial OU vincule uma Conta Google em 1 clique para o novo usuário.'
      );
      return;
    }

    setLoading(true);
    setErrorMsg(null);

    const instanceLabelsById = allInstances.reduce<Record<string, string>>((acc, inst) => {
      acc[inst.id] = inst.display_name || inst.id;
      return acc;
    }, {});
    const companyLabelsById = allCompanies.reduce<Record<string, string>>((acc, comp) => {
      acc[comp.id] = comp.name || comp.id;
      return acc;
    }, {});

    const targetProfileIdentifier =
      selectedProfile?.dbId || selectedProfile?.id || selectedProfileId;
    const ensuredCompanies =
      allowedCompanies.length > 0 ? allowedCompanies : [activeTenantId];

    try {
      let savedUser: TenantRbacUserRecord;
      if (agentToEdit?.id) {
        savedUser = await updateTenantRbacUser(activeTenantId, agentToEdit.id, {
          fullName: fullName.trim(),
          email: email.trim(),
          ...(trimmedPassword ? { password: trimmedPassword } : {}),
          rbacProfileId: targetProfileIdentifier,
          isActive,
          collaboratorProfileId: collaboratorProfileId || null,
          allowedInstances,
          allowedCompanies: ensuredCompanies,
          signature: signature.trim() || null,
          useSignature,
          instanceLabelsById,
          companyLabelsById
        });
        emitToast('success', `Usuário "${savedUser.fullName}" atualizado com sucesso!`);
      } else {
        savedUser = await createTenantRbacUser(activeTenantId, {
          fullName: fullName.trim(),
          email: email.trim(),
          password: trimmedPassword || null,
          rbacProfileId: targetProfileIdentifier,
          isActive,
          collaboratorProfileId: collaboratorProfileId || null,
          googleEmail: pendingGoogleIdentity?.email || null,
          allowedInstances,
          allowedCompanies: ensuredCompanies,
          signature: signature.trim() || null,
          useSignature,
          instanceLabelsById,
          companyLabelsById
        });

        if (pendingGoogleIdentity) {
          savedUser = await linkGoogleToTenantUser(activeTenantId, savedUser.id, {
            email: pendingGoogleIdentity.email,
            googleSub: pendingGoogleIdentity.googleSub,
            avatarUrl: pendingGoogleIdentity.avatarUrl,
            fullName: pendingGoogleIdentity.fullName
          });
        }
        emitToast('success', `Usuário "${savedUser.fullName}" adicionado à empresa!`);
      }

      // Sync Zustand chatStore agents list (for ticket assignment dropdowns) & live RBAC session
      await fetchTenantAgents();
      await refreshCurrentUserRbacContext(activeTenantId).catch(() => {});

      onSaved?.(savedUser);
      onClose();
    } catch (err: any) {
      console.error('Erro ao salvar usuário RBAC:', err);
      setErrorMsg(err?.message || 'Houve um erro ao salvar o usuário.');
    } finally {
      setLoading(false);
    }
  };

  const grantedModules = RBAC_MODULES_CATALOG.filter((m) =>
    Boolean((previewPermissions[m.key] as any)?.view)
  );
  const blockedModules = RBAC_MODULES_CATALOG.filter(
    (m) => !Boolean((previewPermissions[m.key] as any)?.view)
  );

  return (
    <div
      className="fixed inset-0 z-[115] flex items-center justify-center p-3 sm:p-5 bg-black/70 backdrop-blur-sm animate-in fade-in duration-200"
      onClick={onClose}
    >
      <div
        className="w-full max-w-3xl max-h-[92vh] flex flex-col bg-white dark:bg-[#15181e] border border-slate-200 dark:border-white/10 rounded-2xl shadow-2xl overflow-hidden animate-in zoom-in-95 duration-200"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Sticky Header */}
        <div className="flex items-start justify-between gap-4 px-6 py-5 bg-slate-50/90 dark:bg-[#1a1e26]/95 border-b border-slate-200 dark:border-white/10 shrink-0">
          <div>
            <h3 className="text-lg sm:text-xl font-bold text-slate-900 dark:text-white">
              {agentToEdit ? 'Editar Usuário & Perfil RBAC' : 'Adicionar Usuário da Empresa'}
            </h3>
            <p className="mt-1 text-xs sm:text-sm text-slate-500 dark:text-slate-400">
              Configure o perfil de acesso, login em 1 clique com Google e caixas de atendimento liberadas.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 text-slate-400 hover:text-slate-700 dark:hover:text-white transition-colors rounded-xl hover:bg-slate-200/60 dark:hover:bg-white/5"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex-1 overflow-y-auto px-6 py-5 space-y-6">
          {errorMsg && (
            <div className="p-3.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-600 dark:text-rose-300 text-xs sm:text-sm flex items-start gap-2.5">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{errorMsg}</span>
            </div>
          )}

          {/* Core Identity & Account Status */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <label className="block text-xs font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-300">
                Nome Completo *
              </label>
              <input
                type="text"
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                placeholder="Ex: Juliana Mendes"
                className="w-full px-3.5 py-2.5 bg-slate-50 dark:bg-black/25 border border-slate-300 dark:border-white/10 rounded-xl text-sm text-slate-900 dark:text-white placeholder-slate-400 focus:outline-none focus:border-blue-500"
                required
              />
            </div>

            <div className="space-y-1.5">
              <label className="block text-xs font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-300">
                E-mail de Login *
              </label>
              <input
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="usuario@empresa.com.br"
                className="w-full px-3.5 py-2.5 bg-slate-50 dark:bg-black/25 border border-slate-300 dark:border-white/10 rounded-xl text-sm text-slate-900 dark:text-white placeholder-slate-400 focus:outline-none focus:border-blue-500"
                required
              />
            </div>
          </div>

          {/* RBAC Profile Selector + Live Collapsible Preview */}
          <div className="p-4 rounded-2xl bg-slate-50 dark:bg-white/[0.03] border border-slate-200 dark:border-white/10 space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <label className="text-xs font-bold uppercase tracking-wider text-slate-700 dark:text-slate-200 flex items-center gap-1.5">
                <Shield className="w-4 h-4 text-indigo-500" />
                <span>Perfil de Acesso (RBAC)</span>
              </label>

              <button
                type="button"
                onClick={() => setIsActive(!isActive)}
                className={`inline-flex items-center gap-2 px-3 py-1 rounded-full text-xs font-semibold border transition-colors self-start sm:self-auto ${
                  isActive
                    ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30'
                    : 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/30'
                }`}
              >
                <span
                  className={`w-2 h-2 rounded-full ${isActive ? 'bg-emerald-500' : 'bg-rose-500'}`}
                />
                <span>{isActive ? 'Conta Ativa' : 'Acesso Suspenso'}</span>
              </button>
            </div>

            <select
              value={selectedProfileId}
              onChange={(e) => setSelectedProfileId(e.target.value)}
              className="w-full px-3.5 py-2.5 bg-white dark:bg-black/30 border border-slate-300 dark:border-white/10 rounded-xl text-sm font-semibold text-slate-900 dark:text-white focus:outline-none focus:border-indigo-500"
            >
              {profilesList.map((prof) => (
                <option
                  key={prof.dbId || prof.id}
                  value={prof.id}
                  className="bg-white dark:bg-[#191d24]"
                >
                  {prof.name} {prof.isSystem ? '• Padrão do Sistema' : '• Personalizado da Empresa'}
                </option>
              ))}
            </select>

            {selectedProfile && (
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {selectedProfile.description}
              </p>
            )}

            {/* Live Collapsible Granted / Blocked Modules Preview */}
            <div className="pt-1">
              <button
                type="button"
                onClick={() => setShowMatrixPreview(!showMatrixPreview)}
                className="inline-flex items-center gap-1.5 text-xs font-semibold text-indigo-600 dark:text-indigo-400 hover:underline"
              >
                {showMatrixPreview ? (
                  <ChevronDown className="w-3.5 h-3.5" />
                ) : (
                  <ChevronRight className="w-3.5 h-3.5" />
                )}
                <span>
                  Ver resumo de módulos deste perfil ({grantedModules.length} liberados,{' '}
                  {blockedModules.length} bloqueados)
                </span>
              </button>

              {showMatrixPreview && (
                <div className="mt-3 grid grid-cols-1 md:grid-cols-2 gap-3 p-3 rounded-xl bg-white dark:bg-black/25 border border-slate-200 dark:border-white/10 animate-in fade-in duration-150">
                  <div>
                    <p className="text-[11px] font-bold uppercase text-emerald-600 dark:text-emerald-400 mb-1.5">
                      Módulos Liberados ({grantedModules.length})
                    </p>
                    <div className="flex flex-wrap gap-1.5">
                      {grantedModules.map((m) => (
                        <span
                          key={m.key}
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-medium bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border border-emerald-500/25"
                        >
                          <CheckCircle2 className="w-3 h-3" />
                          {m.shortLabel}
                          {m.key === 'hr' && !previewPermissions.hr.export_sensitive
                            ? ' (sem Folha/Salários)'
                            : ''}
                        </span>
                      ))}
                      {grantedModules.length === 0 && (
                        <span className="text-xs text-slate-400">Nenhum módulo liberado</span>
                      )}
                    </div>
                  </div>
                  <div>
                    <p className="text-[11px] font-bold uppercase text-slate-500 dark:text-slate-400 mb-1.5">
                      Módulos Protegidos / Bloqueados ({blockedModules.length})
                    </p>
                    <div className="flex flex-wrap gap-1.5">
                      {blockedModules.map((m) => (
                        <span
                          key={m.key}
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-medium bg-slate-100 dark:bg-white/5 text-slate-500 dark:text-slate-400 border border-slate-200 dark:border-white/5"
                        >
                          <Lock className="w-3 h-3" />
                          {m.shortLabel}
                        </span>
                      ))}
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Password & 1-Click Google Account Link */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="p-4 rounded-2xl bg-slate-50 dark:bg-white/[0.03] border border-slate-200 dark:border-white/10 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <label className="text-xs font-bold uppercase tracking-wider text-slate-700 dark:text-slate-200 flex items-center gap-1.5">
                  <KeyRound className="w-4 h-4 text-amber-500" />
                  <span>
                    {agentToEdit ? 'Redefinir Senha (Opcional)' : 'Senha de Acesso'}
                  </span>
                </label>
                {agentToEdit && (
                  <span
                    className={`text-[10px] font-semibold px-2 py-0.5 rounded ${
                      hasExistingPassword
                        ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                        : 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                    }`}
                  >
                    {hasExistingPassword ? 'Senha ativa' : 'Só Google'}
                  </span>
                )}
              </div>

              <div className="relative">
                <input
                  type={showPassword ? 'text' : 'password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  autoComplete="new-password"
                  placeholder={
                    agentToEdit
                      ? 'Nova senha (deixe em branco para manter)'
                      : linkedGoogleEmail
                        ? 'Opcional (Google já vinculado)'
                        : 'Digite uma senha inicial'
                  }
                  required={!agentToEdit && !linkedGoogleEmail}
                  className="w-full px-3.5 py-2.5 pr-10 bg-white dark:bg-black/30 border border-slate-300 dark:border-white/10 rounded-xl text-sm text-slate-900 dark:text-white placeholder-slate-400 focus:outline-none focus:border-blue-500"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword(!showPassword)}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-700 dark:hover:text-white rounded-lg"
                >
                  {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                </button>
              </div>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                {agentToEdit
                  ? 'Por segurança, a senha atual nunca é exibida.'
                  : 'O usuário poderá entrar com esta senha ou com a Conta Google vinculada.'}
              </p>
            </div>

            {/* 1-Click Google OAuth Link Card (ZERO manual email input!) */}
            <div className="p-4 rounded-2xl bg-slate-50 dark:bg-white/[0.03] border border-slate-200 dark:border-white/10 flex flex-col justify-between space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-bold uppercase tracking-wider text-slate-700 dark:text-slate-200 flex items-center gap-1.5">
                  <Globe className="w-4 h-4 text-blue-500" />
                  <span>Login Google em 1 Clique</span>
                </span>
                {linkedGoogleEmail && (
                  <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-blue-500/15 text-blue-700 dark:text-blue-300">
                    Verificado OAuth
                  </span>
                )}
              </div>

              {linkedGoogleEmail ? (
                <div className="flex items-center justify-between gap-2 p-2.5 rounded-xl bg-white dark:bg-black/30 border border-blue-500/30">
                  <div className="flex items-center gap-2 min-w-0">
                    {linkedGoogleAvatar ? (
                      <img
                        src={linkedGoogleAvatar}
                        alt={linkedGoogleEmail}
                        className="w-7 h-7 rounded-full object-cover shrink-0"
                      />
                    ) : (
                      <div className="w-7 h-7 rounded-full bg-blue-500/20 text-blue-500 flex items-center justify-center shrink-0">
                        <Globe className="w-3.5 h-3.5" />
                      </div>
                    )}
                    <span className="text-xs font-semibold text-slate-800 dark:text-slate-200 truncate">
                      {linkedGoogleEmail}
                    </span>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      disabled={googleBusy}
                      onClick={handleOneClickGoogleLink}
                      className="px-2 py-1 rounded-lg text-[11px] font-semibold bg-blue-500/10 hover:bg-blue-500/20 text-blue-600 dark:text-blue-300 transition-colors"
                      title="Trocar Conta Google via seletor oficial do Google"
                    >
                      Trocar
                    </button>
                    <button
                      type="button"
                      disabled={googleBusy}
                      onClick={handleUnlinkGoogle}
                      className="p-1.5 rounded-lg text-rose-500 hover:bg-rose-500/10 transition-colors"
                      title="Desvincular Conta Google"
                    >
                      <Unlink className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ) : (
                <button
                  type="button"
                  disabled={googleBusy}
                  onClick={handleOneClickGoogleLink}
                  className="w-full py-2.5 px-3.5 rounded-xl bg-white dark:bg-black/30 hover:bg-blue-50 dark:hover:bg-blue-500/10 border border-slate-300 dark:border-white/15 hover:border-blue-500/50 text-xs font-semibold text-slate-800 dark:text-white flex items-center justify-center gap-2 transition-all shadow-sm"
                >
                  {googleBusy ? (
                    <Loader2 className="w-4 h-4 animate-spin text-blue-500" />
                  ) : (
                    <Globe className="w-4 h-4 text-blue-500" />
                  )}
                  <span>Vincular Conta Google em 1 Clique</span>
                </button>
              )}

              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Abre a janela oficial do Google (`accounts.google.com`) sem digitação manual.
              </p>
            </div>
          </div>

          {/* Optional HR 360 Collaborator Link */}
          {hrCollaborators.length > 0 && (
            <div className="space-y-1.5">
              <label className="text-xs font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-300 flex items-center gap-1.5">
                <UserCheck className="w-4 h-4 text-cyan-500" />
                <span>Vínculo com Colaborador RH 360º (Opcional)</span>
              </label>
              <select
                value={collaboratorProfileId}
                onChange={(e) => setCollaboratorProfileId(e.target.value)}
                className="w-full px-3.5 py-2.5 bg-slate-50 dark:bg-black/25 border border-slate-300 dark:border-white/10 rounded-xl text-sm text-slate-900 dark:text-white focus:outline-none focus:border-cyan-500"
              >
                <option value="" className="bg-white dark:bg-[#191d24]">
                  Sem vínculo direto com ficha do RH
                </option>
                {hrCollaborators.map((col) => (
                  <option
                    key={col.id}
                    value={col.id}
                    className="bg-white dark:bg-[#191d24]"
                  >
                    {col.name} {col.email ? `(${col.email})` : ''}{' '}
                    {col.is_active === false ? '• Desligado' : ''}
                  </option>
                ))}
              </select>
            </div>
          )}

          {/* Companies & WhatsApp Inboxes Scope */}
          <div className="space-y-4 pt-3 border-t border-slate-200 dark:border-white/10">
            <h4 className="text-sm font-bold text-slate-900 dark:text-white">
              Escopo de Empresas & Caixas de Entrada WhatsApp
            </h4>

            {allCompanies.length > 1 && (
              <div className="space-y-2">
                <label className="block text-xs font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-300">
                  Empresas Autorizadas no Grupo Econômico
                </label>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 max-h-[140px] overflow-y-auto pr-1">
                  {allCompanies.map((comp) => {
                    const checked = allowedCompanies.includes(comp.id);
                    return (
                      <button
                        key={comp.id}
                        type="button"
                        onClick={() => toggleCompany(comp.id)}
                        className={`flex items-center gap-2.5 p-2.5 rounded-xl border text-left transition-all ${
                          checked
                            ? 'bg-blue-500/10 border-blue-500/50 text-slate-900 dark:text-white'
                            : 'bg-slate-50 dark:bg-black/20 border-slate-200 dark:border-white/10 text-slate-600 dark:text-slate-400'
                        }`}
                      >
                        <div
                          className={`w-4 h-4 rounded flex items-center justify-center border shrink-0 ${
                            checked
                              ? 'bg-blue-500 border-blue-500 text-white'
                              : 'border-slate-300 dark:border-white/25'
                          }`}
                        >
                          {checked && <Check className="w-3 h-3" />}
                        </div>
                        <span className="text-xs font-medium truncate">{comp.name}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <label className="block text-xs font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-300">
                  Caixas de Entrada WhatsApp Permitidas
                </label>
                {allInstances.filter((inst) => allowedCompanies.includes(inst.tenant_id)).length >
                  0 && (
                  <button
                    type="button"
                    onClick={() => {
                      const eligibleIds = allInstances
                        .filter((inst) => allowedCompanies.includes(inst.tenant_id))
                        .map((i) => i.id);
                      const allSelected = eligibleIds.every((id) =>
                        allowedInstances.includes(id)
                      );
                      setAllowedInstances(allSelected ? [] : eligibleIds);
                    }}
                    className="text-xs font-semibold text-blue-600 dark:text-blue-400 hover:underline"
                  >
                    Alternar todas
                  </button>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 max-h-[150px] overflow-y-auto pr-1">
                {allInstances
                  .filter((inst) => allowedCompanies.includes(inst.tenant_id))
                  .map((inst) => {
                    const checked = allowedInstances.includes(inst.id);
                    return (
                      <button
                        key={inst.id}
                        type="button"
                        onClick={() => toggleInstance(inst.id)}
                        className={`flex items-center gap-2.5 p-2.5 rounded-xl border text-left transition-all ${
                          checked
                            ? 'bg-emerald-500/10 border-emerald-500/50 text-slate-900 dark:text-white'
                            : 'bg-slate-50 dark:bg-black/20 border-slate-200 dark:border-white/10 text-slate-600 dark:text-slate-400'
                        }`}
                      >
                        <div
                          className={`w-4 h-4 rounded flex items-center justify-center border shrink-0 ${
                            checked
                              ? 'bg-emerald-500 border-emerald-500 text-white'
                              : 'border-slate-300 dark:border-white/25'
                          }`}
                        >
                          {checked && <Check className="w-3 h-3" />}
                        </div>
                        <span className="text-xs font-medium truncate">
                          {inst.display_name || 'Caixa WhatsApp'}
                        </span>
                      </button>
                    );
                  })}
                {allInstances.filter((inst) => allowedCompanies.includes(inst.tenant_id)).length ===
                  0 && (
                  <span className="text-xs text-slate-400 col-span-2">
                    Nenhuma caixa de entrada encontrada para a empresa selecionada.
                  </span>
                )}
              </div>
            </div>
          </div>

          {/* Chat Message Signature */}
          <div className="p-4 rounded-2xl bg-slate-50 dark:bg-white/[0.03] border border-slate-200 dark:border-white/10 space-y-3">
            <div className="flex items-center justify-between gap-3">
              <div>
                <label className="block text-sm font-semibold text-slate-900 dark:text-white">
                  Assinatura Automática no Chat
                </label>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Identifica o nome do atendente no topo das mensagens enviadas pelo WhatsApp.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setUseSignature(!useSignature)}
                className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors shrink-0 ${
                  useSignature ? 'bg-blue-600' : 'bg-slate-300 dark:bg-white/15'
                }`}
              >
                <span
                  className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
                    useSignature ? 'translate-x-6' : 'translate-x-1'
                  }`}
                />
              </button>
            </div>

            {useSignature && (
              <input
                type="text"
                value={signature}
                onChange={(e) => setSignature(e.target.value)}
                placeholder="Ex: Juliana • Atendimento:"
                className="w-full px-3.5 py-2.5 bg-white dark:bg-black/30 border border-slate-300 dark:border-white/10 rounded-xl text-sm text-slate-900 dark:text-white placeholder-slate-400 focus:outline-none focus:border-blue-500"
              />
            )}
          </div>

          {/* Sticky Footer */}
          <div className="sticky bottom-0 -mx-6 -mb-5 px-6 py-4 bg-white/95 dark:bg-[#15181e]/95 backdrop-blur-xl border-t border-slate-200 dark:border-white/10 flex items-center justify-end gap-3">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2.5 text-sm font-medium text-slate-700 dark:text-slate-300 bg-slate-100 dark:bg-white/5 hover:bg-slate-200 dark:hover:bg-white/10 rounded-xl transition-all"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={loading}
              className="flex items-center justify-center min-w-[160px] px-5 py-2.5 text-sm font-semibold text-white bg-blue-600 hover:bg-blue-500 rounded-xl transition-all disabled:opacity-50 shadow-md"
            >
              {loading ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : agentToEdit ? (
                'Salvar Alterações'
              ) : (
                'Adicionar Usuário'
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
