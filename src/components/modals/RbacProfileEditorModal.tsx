import React, { useEffect, useMemo, useState } from 'react';
import {
  X,
  Shield,
  ShieldCheck,
  Briefcase,
  Headset,
  Receipt,
  UserCheck,
  Sparkles,
  Lock,
  Check,
  Copy,
  AlertTriangle,
  Loader2,
  Eye
} from 'lucide-react';
import type {
  RbacBadgeColor,
  RbacCapabilityKey,
  RbacModuleKey,
  RbacPermissionsMatrix
} from '../../types/rbac';
import {
  ALL_BUILT_IN_RBAC_PROFILES,
  RBAC_MODULES_CATALOG,
  cloneProfilePermissions,
  normalizePermissionsMatrix,
  setModuleCapability,
  toggleAllModuleCapabilities
} from '../../utils/rbacEngine.mjs';
import {
  TenantRbacProfile,
  createTenantCustomProfile,
  refreshCurrentUserRbacContext,
  updateTenantCustomProfile
} from '../../services/rbacService';

interface RbacProfileEditorModalProps {
  isOpen: boolean;
  onClose: () => void;
  tenantId: string;
  /** Existing custom profile to edit, or system/template profile when `readOnlyPreview` is true */
  profileToEdit?: TenantRbacProfile | null;
  /** Optional profile ID/slug to pre-clone when creating a new custom profile */
  initialBaseProfileId?: string | null;
  /** Available profiles (system + custom) for the "Copiar base de..." preset selector */
  availableProfiles?: TenantRbacProfile[];
  /** When true, opens in read-only inspection mode with a 1-click "Duplicar & Personalizar" action */
  readOnlyPreview?: boolean;
  canWrite?: boolean;
  onSwitchToClone?: (baseProfile: TenantRbacProfile) => void;
  onSaved?: (savedProfile: TenantRbacProfile) => void;
}

const BADGE_COLOR_OPTIONS: Array<{
  value: RbacBadgeColor;
  label: string;
  hex: string;
  swatchClass: string;
  pillClass: string;
}> = [
  {
    value: 'emerald',
    label: 'Esmeralda',
    hex: '#10b981',
    swatchClass: 'bg-emerald-500',
    pillClass:
      'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30'
  },
  {
    value: 'blue',
    label: 'Azul',
    hex: '#3b82f6',
    swatchClass: 'bg-blue-500',
    pillClass: 'bg-blue-500/15 text-blue-700 dark:text-blue-300 border-blue-500/30'
  },
  {
    value: 'indigo',
    label: 'Índigo',
    hex: '#6366f1',
    swatchClass: 'bg-indigo-500',
    pillClass:
      'bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 border-indigo-500/30'
  },
  {
    value: 'amber',
    label: 'Âmbar',
    hex: '#f59e0b',
    swatchClass: 'bg-amber-500',
    pillClass: 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30'
  },
  {
    value: 'cyan',
    label: 'Ciano',
    hex: '#06b6d4',
    swatchClass: 'bg-cyan-500',
    pillClass: 'bg-cyan-500/15 text-cyan-700 dark:text-cyan-300 border-cyan-500/30'
  },
  {
    value: 'purple',
    label: 'Roxo',
    hex: '#a855f7',
    swatchClass: 'bg-purple-500',
    pillClass:
      'bg-purple-500/15 text-purple-700 dark:text-purple-300 border-purple-500/30'
  },
  {
    value: 'rose',
    label: 'Rosa',
    hex: '#f43f5e',
    swatchClass: 'bg-rose-500',
    pillClass: 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/30'
  },
  {
    value: 'slate',
    label: 'Grafite',
    hex: '#64748b',
    swatchClass: 'bg-slate-500',
    pillClass: 'bg-slate-500/15 text-slate-700 dark:text-slate-300 border-slate-500/30'
  }
];

const ICON_OPTIONS: Array<{
  value: string;
  label: string;
  Icon: React.ComponentType<{ className?: string }>;
}> = [
  { value: 'shield', label: 'Escudo', Icon: Shield },
  { value: 'shield-check', label: 'Admin', Icon: ShieldCheck },
  { value: 'briefcase', label: 'Gestão', Icon: Briefcase },
  { value: 'headset', label: 'Atendimento', Icon: Headset },
  { value: 'receipt', label: 'Financeiro', Icon: Receipt },
  { value: 'user-check', label: 'Supervisor', Icon: UserCheck },
  { value: 'sparkles', label: 'Especialista', Icon: Sparkles },
  { value: 'lock', label: 'Restrito', Icon: Lock }
];

const CATEGORY_LABELS: Record<string, { title: string; subtitle: string }> = {
  operacao: {
    title: '1. Operação & Atendimento Omnichannel',
    subtitle: 'Conversas WhatsApp, Contatos, CRM Kanban e Checklists Operacionais'
  },
  gestao_rh_financas: {
    title: '2. Gestão de Pessoas (RH 360º) & Finanças',
    subtitle: 'Quadro/Escala 5x2, Salários/Folha/TRCT, Conferência de Caixa/BI e Vouchers B2B'
  },
  automacao_canais: {
    title: '3. Automação, Inteligência Artificial & Canais',
    subtitle: 'Fluxos, Robôs, Base RAG, Respostas Rápidas e Instâncias WhatsApp'
  },
  governanca_seguranca: {
    title: '4. Governança, Usuários & Auditoria de Segurança',
    subtitle: 'Gestão de acessos RBAC, configurações da empresa e logs com reversão'
  }
};

function emitToast(type: 'success' | 'error' | 'info', message: string) {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('toast', { detail: { type, message } }));
  }
}

export const RbacProfileEditorModal: React.FC<RbacProfileEditorModalProps> = ({
  isOpen,
  onClose,
  tenantId,
  profileToEdit,
  initialBaseProfileId,
  availableProfiles,
  readOnlyPreview = false,
  canWrite = true,
  onSwitchToClone,
  onSaved
}) => {
  const isEditingExistingCustom = Boolean(
    profileToEdit && !profileToEdit.isSystem && !profileToEdit.isTemplate && !readOnlyPreview
  );
  const isReadOnly = Boolean(readOnlyPreview || !canWrite);

  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [badgeColor, setBadgeColor] = useState<RbacBadgeColor>('indigo');
  const [iconName, setIconName] = useState('shield');
  const [baseProfileId, setBaseProfileId] = useState<string>('system_agent');
  const [permissions, setPermissions] = useState<RbacPermissionsMatrix>(() =>
    cloneProfilePermissions('system_agent')
  );
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const presetOptions = useMemo(() => {
    if (availableProfiles && availableProfiles.length > 0) {
      return availableProfiles;
    }
    return ALL_BUILT_IN_RBAC_PROFILES.map((p) => ({
      ...p,
      dbId: p.uuid || p.id,
      slug: p.slug || p.id,
      color: '#6366f1',
      icon: 'shield',
      baseLegacyRole: 'agent' as const,
      isActive: true,
      assignedUsersCount: 0
    }));
  }, [availableProfiles]);

  useEffect(() => {
    if (!isOpen) return;
    setErrorMsg(null);

    if (profileToEdit && (isEditingExistingCustom || readOnlyPreview)) {
      setName(profileToEdit.name || '');
      setDescription(profileToEdit.description || '');
      setBadgeColor(profileToEdit.badgeColor || 'indigo');
      setIconName(profileToEdit.icon || 'shield');
      setBaseProfileId(profileToEdit.basedOnProfileId || profileToEdit.id || 'system_agent');
      setPermissions(normalizePermissionsMatrix(profileToEdit.permissions));
      return;
    }

    const targetBaseId = initialBaseProfileId || 'system_agent';
    const matchedBase =
      presetOptions.find((p) => p.id === targetBaseId || p.dbId === targetBaseId || p.slug === targetBaseId) ||
      null;

    setBaseProfileId(matchedBase?.id || targetBaseId);
    if (matchedBase && initialBaseProfileId) {
      setName(`${matchedBase.name} (Personalizado)`);
      setDescription(
        matchedBase.description
          ? `Baseado em ${matchedBase.name}: ${matchedBase.description}`
          : `Perfil personalizado derivado de ${matchedBase.name}.`
      );
      setBadgeColor(matchedBase.badgeColor === 'slate' ? 'indigo' : matchedBase.badgeColor);
      setIconName(matchedBase.icon || 'shield');
      setPermissions(normalizePermissionsMatrix(matchedBase.permissions));
    } else {
      setName('');
      setDescription('');
      setBadgeColor('indigo');
      setIconName('shield');
      setPermissions(cloneProfilePermissions(targetBaseId));
    }
  }, [
    isOpen,
    profileToEdit,
    initialBaseProfileId,
    isEditingExistingCustom,
    readOnlyPreview,
    presetOptions
  ]);

  const groupedModules = useMemo(() => {
    const groups: Record<string, typeof RBAC_MODULES_CATALOG[number][]> = {
      operacao: [],
      gestao_rh_financas: [],
      automacao_canais: [],
      governanca_seguranca: []
    };
    for (const mod of RBAC_MODULES_CATALOG) {
      if (!groups[mod.category]) groups[mod.category] = [];
      groups[mod.category].push(mod);
    }
    return groups;
  }, []);

  const stats = useMemo(() => {
    let activeModules = 0;
    let grantedCapabilities = 0;
    let totalCapabilities = 0;
    for (const mod of RBAC_MODULES_CATALOG) {
      const modPerms = permissions[mod.key] as unknown as Record<string, boolean>;
      if (modPerms?.view) activeModules += 1;
      for (const cap of mod.capabilities) {
        totalCapabilities += 1;
        if (modPerms?.[cap.key]) grantedCapabilities += 1;
      }
    }
    return {
      activeModules,
      totalModules: RBAC_MODULES_CATALOG.length,
      grantedCapabilities,
      totalCapabilities,
      hasSensitiveHr: Boolean(permissions.hr.view && permissions.hr.export_sensitive),
      hasCashBi: Boolean(permissions.cash_bi.view)
    };
  }, [permissions]);

  if (!isOpen) return null;

  const handleApplyPreset = (presetId: string) => {
    setBaseProfileId(presetId);
    const found = presetOptions.find(
      (p) => p.id === presetId || p.dbId === presetId || p.slug === presetId
    );
    if (found) {
      setPermissions(normalizePermissionsMatrix(found.permissions));
      if (!name.trim()) {
        setName(`${found.name} (Personalizado)`);
      }
    } else {
      setPermissions(cloneProfilePermissions(presetId));
    }
  };

  const handleToggleCap = (modKey: RbacModuleKey, capKey: RbacCapabilityKey, currentVal: boolean) => {
    if (isReadOnly) return;
    setPermissions((prev) => setModuleCapability(prev, modKey, capKey, !currentVal));
  };

  const handleToggleModuleAll = (modKey: RbacModuleKey, enableAll: boolean) => {
    if (isReadOnly) return;
    setPermissions((prev) => toggleAllModuleCapabilities(prev, modKey, enableAll));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isReadOnly) return;

    const cleanName = name.trim();
    if (!cleanName) {
      setErrorMsg('Informe um nome claro para o perfil de acesso.');
      return;
    }
    if (!tenantId) {
      setErrorMsg('Empresa ativa não identificada. Recarregue a página.');
      return;
    }

    setSaving(true);
    setErrorMsg(null);
    try {
      const selectedColorHex =
        BADGE_COLOR_OPTIONS.find((c) => c.value === badgeColor)?.hex || '#6366f1';

      let saved: TenantRbacProfile;
      if (isEditingExistingCustom && profileToEdit) {
        saved = await updateTenantCustomProfile(
          tenantId,
          profileToEdit.dbId || profileToEdit.id,
          {
            name: cleanName,
            description: description.trim(),
            badgeColor,
            color: selectedColorHex,
            icon: iconName,
            permissions
          }
        );
        emitToast('success', `Perfil "${saved.name}" atualizado com sucesso!`);
      } else {
        saved = await createTenantCustomProfile(tenantId, {
          name: cleanName,
          description: description.trim(),
          badgeColor,
          color: selectedColorHex,
          icon: iconName,
          baseProfileId,
          permissions
        });
        emitToast('success', `Perfil personalizado "${saved.name}" criado com sucesso!`);
      }

      // Refresh active session RBAC in case the current user uses this profile
      await refreshCurrentUserRbacContext(tenantId).catch(() => {});

      onSaved?.(saved);
      onClose();
    } catch (err: any) {
      setErrorMsg(err?.message || 'Não foi possível salvar o perfil RBAC.');
    } finally {
      setSaving(false);
    }
  };

  const ActiveColorMeta =
    BADGE_COLOR_OPTIONS.find((c) => c.value === badgeColor) || BADGE_COLOR_OPTIONS[2];
  const ActiveIconComp =
    ICON_OPTIONS.find((i) => i.value === iconName)?.Icon || Shield;

  return (
    <div
      className="fixed inset-0 z-[120] flex items-center justify-center p-3 sm:p-5 bg-black/70 backdrop-blur-sm animate-in fade-in duration-200"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-5xl max-h-[92vh] flex flex-col bg-white dark:bg-[#14171c] border border-slate-200 dark:border-white/10 rounded-2xl shadow-2xl overflow-hidden animate-in zoom-in-95 duration-200"
      >
        {/* Sticky Header */}
        <div className="flex items-start justify-between gap-4 px-6 py-5 border-b border-slate-200 dark:border-white/10 bg-slate-50/80 dark:bg-[#191d24]/90 backdrop-blur-xl shrink-0">
          <div className="flex items-center gap-3.5 min-w-0">
            <div
              className={`w-11 h-11 rounded-xl border flex items-center justify-center shrink-0 ${ActiveColorMeta.pillClass}`}
            >
              <ActiveIconComp className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-lg sm:text-xl font-bold text-slate-900 dark:text-white truncate">
                  {readOnlyPreview
                    ? `Matriz do Perfil: ${profileToEdit?.name || ''}`
                    : isEditingExistingCustom
                      ? `Editar Perfil: ${profileToEdit?.name || ''}`
                      : 'Criar Perfil de Acesso Personalizado (RBAC)'}
                </h3>
                {readOnlyPreview && (
                  <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-slate-500/15 text-slate-600 dark:text-slate-300 border border-slate-500/25">
                    <Eye className="w-3 h-3" /> Somente leitura (Padrão do Sistema)
                  </span>
                )}
              </div>
              <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400 mt-0.5">
                Configure permissões granulares por módulo para controlar exatamente o que cada função pode ver, editar ou exportar nesta empresa.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-xl text-slate-400 hover:text-slate-700 dark:hover:text-white hover:bg-slate-200/60 dark:hover:bg-white/5 transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <form onSubmit={handleSubmit} className="flex-1 overflow-y-auto px-6 py-5 space-y-6">
          {errorMsg && (
            <div className="p-3.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-600 dark:text-rose-300 text-sm flex items-center gap-2.5">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}

          {/* Profile Identity & Base Cloner */}
          {!readOnlyPreview && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 p-4 rounded-2xl bg-slate-50 dark:bg-white/[0.03] border border-slate-200/80 dark:border-white/5">
              <div className="lg:col-span-5 space-y-1.5">
                <label className="block text-xs font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-300">
                  Nome do Perfil *
                </label>
                <input
                  type="text"
                  value={name}
                  disabled={isReadOnly}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Ex: Líder de Salão, Analista de DP, Caixa Noturno..."
                  className="w-full px-3.5 py-2.5 rounded-xl bg-white dark:bg-black/30 border border-slate-300 dark:border-white/10 text-sm text-slate-900 dark:text-white placeholder-slate-400 focus:outline-none focus:border-indigo-500"
                  required
                />
              </div>

              <div className="lg:col-span-4 space-y-1.5">
                <label className="block text-xs font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-300">
                  Copiar base de... (1 Clique)
                </label>
                <select
                  value={baseProfileId}
                  disabled={isReadOnly}
                  onChange={(e) => handleApplyPreset(e.target.value)}
                  className="w-full px-3.5 py-2.5 rounded-xl bg-white dark:bg-black/30 border border-slate-300 dark:border-white/10 text-sm text-slate-900 dark:text-white focus:outline-none focus:border-indigo-500"
                >
                  {presetOptions.map((preset) => (
                    <option
                      key={preset.dbId || preset.id}
                      value={preset.id}
                      className="bg-white dark:bg-[#191d24]"
                    >
                      {preset.name} {preset.isSystem ? '(Padrão)' : preset.isTemplate ? '(Modelo)' : '(Empresa)'}
                    </option>
                  ))}
                </select>
              </div>

              <div className="lg:col-span-3 space-y-1.5">
                <label className="block text-xs font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-300">
                  Prévia do Badge
                </label>
                <div className="h-[42px] px-3 rounded-xl bg-white dark:bg-black/30 border border-slate-200 dark:border-white/10 flex items-center">
                  <span
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold border truncate ${ActiveColorMeta.pillClass}`}
                  >
                    <ActiveIconComp className="w-3.5 h-3.5 shrink-0" />
                    <span className="truncate">{name.trim() || 'Novo Perfil'}</span>
                  </span>
                </div>
              </div>

              <div className="lg:col-span-6 space-y-1.5">
                <label className="block text-xs font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-300">
                  Descrição e Objetivo
                </label>
                <input
                  type="text"
                  value={description}
                  disabled={isReadOnly}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="Descreva quem deve receber este perfil na empresa..."
                  className="w-full px-3.5 py-2.5 rounded-xl bg-white dark:bg-black/30 border border-slate-300 dark:border-white/10 text-sm text-slate-900 dark:text-white placeholder-slate-400 focus:outline-none focus:border-indigo-500"
                />
              </div>

              <div className="lg:col-span-3 space-y-1.5">
                <label className="block text-xs font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-300">
                  Cor de Identificação
                </label>
                <div className="flex items-center gap-1.5 pt-1 flex-wrap">
                  {BADGE_COLOR_OPTIONS.map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      disabled={isReadOnly}
                      onClick={() => setBadgeColor(opt.value)}
                      title={opt.label}
                      className={`w-6 h-6 rounded-full ${opt.swatchClass} flex items-center justify-center transition-transform ${
                        badgeColor === opt.value
                          ? 'ring-2 ring-offset-2 ring-offset-white dark:ring-offset-[#14171c] ring-slate-900 dark:ring-white scale-110'
                          : 'opacity-70 hover:opacity-100'
                      }`}
                    >
                      {badgeColor === opt.value && <Check className="w-3.5 h-3.5 text-white" />}
                    </button>
                  ))}
                </div>
              </div>

              <div className="lg:col-span-3 space-y-1.5">
                <label className="block text-xs font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-300">
                  Ícone
                </label>
                <div className="flex items-center gap-1 pt-0.5 flex-wrap">
                  {ICON_OPTIONS.map(({ value, label, Icon }) => (
                    <button
                      key={value}
                      type="button"
                      disabled={isReadOnly}
                      onClick={() => setIconName(value)}
                      title={label}
                      className={`p-1.5 rounded-lg border transition-all ${
                        iconName === value
                          ? 'bg-indigo-500/15 border-indigo-500/50 text-indigo-600 dark:text-indigo-300'
                          : 'bg-white dark:bg-black/20 border-slate-200 dark:border-white/10 text-slate-500 hover:text-slate-800 dark:hover:text-white'
                      }`}
                    >
                      <Icon className="w-4 h-4" />
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}

          {/* Live Security Summary Strip */}
          <div className="flex flex-wrap items-center justify-between gap-3 p-3.5 rounded-xl bg-slate-100/80 dark:bg-[#1c212b] border border-slate-200 dark:border-white/10">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="px-2.5 py-1 rounded-lg font-semibold bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/25">
                {stats.activeModules} de {stats.totalModules} módulos visíveis
              </span>
              <span className="px-2.5 py-1 rounded-lg font-semibold bg-blue-500/15 text-blue-700 dark:text-blue-300 border border-blue-500/25">
                {stats.grantedCapabilities} de {stats.totalCapabilities} permissões ativas
              </span>
              {stats.hasSensitiveHr ? (
                <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg font-semibold bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/30">
                  <AlertTriangle className="w-3.5 h-3.5" />
                  Salários, Folha & TRCT: LIBERADO
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg font-medium bg-slate-500/10 text-slate-600 dark:text-slate-400 border border-slate-500/20">
                  <Lock className="w-3 h-3" />
                  Salários, Folha & TRCT: Protegido
                </span>
              )}
              {stats.hasCashBi ? (
                <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg font-semibold bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/30">
                  <Receipt className="w-3.5 h-3.5" />
                  Conferência de Caixa & BI: LIBERADO
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg font-medium bg-slate-500/10 text-slate-600 dark:text-slate-400 border border-slate-500/20">
                  <Lock className="w-3 h-3" />
                  Caixa & BI: Protegido
                </span>
              )}
            </div>
          </div>

          {/* 11-Module Interactive Matrix Grouped by Category */}
          <div className="space-y-6">
            {Object.entries(groupedModules).map(([categoryKey, modules]) => {
              const catMeta = CATEGORY_LABELS[categoryKey] || {
                title: categoryKey,
                subtitle: ''
              };
              return (
                <div key={categoryKey} className="space-y-3">
                  <div className="flex flex-col sm:flex-row sm:items-baseline sm:justify-between gap-1 px-1">
                    <h4 className="text-sm font-bold text-slate-900 dark:text-white">
                      {catMeta.title}
                    </h4>
                    <span className="text-xs text-slate-500 dark:text-slate-400">
                      {catMeta.subtitle}
                    </span>
                  </div>

                  <div className="grid grid-cols-1 gap-3">
                    {modules.map((mod) => {
                      const modPerms = permissions[mod.key] as unknown as Record<string, boolean>;
                      const isModuleVisible = Boolean(modPerms?.view);
                      const allEnabled = mod.capabilities.every((c) => Boolean(modPerms?.[c.key]));
                      const isFinancialOrSensitiveModule =
                        mod.key === 'cash_bi' || mod.key === 'hr' || mod.key === 'users_rbac';

                      return (
                        <div
                          key={mod.key}
                          className={`rounded-2xl border p-4 transition-all ${
                            isModuleVisible
                              ? isFinancialOrSensitiveModule
                                ? 'bg-white dark:bg-[#191e27] border-indigo-500/30 dark:border-indigo-500/30 shadow-sm'
                                : 'bg-white dark:bg-[#181c23] border-slate-200 dark:border-white/10 shadow-sm'
                              : 'bg-slate-50/70 dark:bg-white/[0.015] border-slate-200/60 dark:border-white/5 opacity-80'
                          }`}
                        >
                          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-3">
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="text-sm font-bold text-slate-900 dark:text-white">
                                  {mod.label}
                                </span>
                                {mod.key === 'cash_bi' && (
                                  <span className="px-2 py-0.5 rounded-md text-[10px] font-bold uppercase bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/30">
                                    Financeiro Sensível
                                  </span>
                                )}
                                {mod.key === 'hr' && (
                                  <span className="px-2 py-0.5 rounded-md text-[10px] font-bold uppercase bg-cyan-500/15 text-cyan-700 dark:text-cyan-300 border border-cyan-500/30">
                                    RH & DP 360º
                                  </span>
                                )}
                              </div>
                              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                                {mod.description}
                              </p>
                            </div>

                            {!isReadOnly && (
                              <div className="flex items-center gap-2 shrink-0">
                                <button
                                  type="button"
                                  onClick={() => handleToggleModuleAll(mod.key, !allEnabled)}
                                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors ${
                                    allEnabled
                                      ? 'bg-rose-500/10 hover:bg-rose-500/20 text-rose-600 dark:text-rose-300 border-rose-500/25'
                                      : 'bg-indigo-500/10 hover:bg-indigo-500/20 text-indigo-600 dark:text-indigo-300 border-indigo-500/25'
                                  }`}
                                >
                                  {allEnabled ? 'Bloquear Módulo' : 'Liberar Tudo'}
                                </button>
                              </div>
                            )}
                          </div>

                          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
                            {mod.capabilities.map((cap) => {
                              const checked = Boolean(modPerms?.[cap.key]);
                              const isPayrollHighlight =
                                mod.key === 'hr' && cap.key === 'export_sensitive';
                              const isSensitiveCap = Boolean(cap.isSensitive || isPayrollHighlight);

                              return (
                                <button
                                  key={cap.key}
                                  type="button"
                                  disabled={isReadOnly}
                                  onClick={() => handleToggleCap(mod.key, cap.key, checked)}
                                  title={cap.description}
                                  className={`text-left p-3 rounded-xl border transition-all flex items-start gap-3 ${
                                    checked
                                      ? isSensitiveCap
                                        ? 'bg-amber-500/10 border-amber-500/40 text-slate-900 dark:text-white'
                                        : 'bg-emerald-500/10 border-emerald-500/40 text-slate-900 dark:text-white'
                                      : 'bg-slate-50 dark:bg-black/25 border-slate-200 dark:border-white/10 text-slate-600 dark:text-slate-400 hover:border-slate-300 dark:hover:border-white/20'
                                  } ${isReadOnly ? 'cursor-default' : 'cursor-pointer'}`}
                                >
                                  <div
                                    className={`mt-0.5 w-4 h-4 rounded flex items-center justify-center border shrink-0 transition-colors ${
                                      checked
                                        ? isSensitiveCap
                                          ? 'bg-amber-500 border-amber-500 text-white'
                                          : 'bg-emerald-500 border-emerald-500 text-white'
                                        : 'border-slate-300 dark:border-white/25 bg-transparent'
                                    }`}
                                  >
                                    {checked && <Check className="w-3 h-3" />}
                                  </div>
                                  <div className="min-w-0 flex-1">
                                    <div className="flex items-center gap-1.5 flex-wrap">
                                      <span className="text-xs font-bold leading-snug">
                                        {isPayrollHighlight
                                          ? 'RH: Ver/Editar Salários, Folha & Rescisão TRCT'
                                          : cap.label}
                                      </span>
                                      {isSensitiveCap && (
                                        <span className="px-1.5 py-0.2 rounded text-[9px] font-extrabold uppercase bg-amber-500/20 text-amber-700 dark:text-amber-300">
                                          Sensível
                                        </span>
                                      )}
                                    </div>
                                    <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 line-clamp-2">
                                      {cap.description}
                                    </p>
                                  </div>
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>

          {/* Sticky Footer */}
          <div className="sticky bottom-0 -mx-6 -mb-5 px-6 py-4 bg-white/95 dark:bg-[#14171c]/95 backdrop-blur-xl border-t border-slate-200 dark:border-white/10 flex flex-wrap items-center justify-between gap-3">
            <div className="text-xs text-slate-500 dark:text-slate-400">
              {readOnlyPreview
                ? 'Perfis padrão do sistema são protegidos. Duplique para criar uma variação exclusiva desta empresa.'
                : 'Dica: desmarcar "Ver" bloqueia automaticamente a rota na barra lateral e por URL direta.'}
            </div>
            <div className="flex items-center gap-3 ml-auto">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2.5 rounded-xl text-sm font-medium text-slate-700 dark:text-slate-300 bg-slate-100 dark:bg-white/5 hover:bg-slate-200 dark:hover:bg-white/10 transition-colors"
              >
                Fechar
              </button>

              {readOnlyPreview && profileToEdit && canWrite && onSwitchToClone && (
                <button
                  type="button"
                  onClick={() => onSwitchToClone(profileToEdit)}
                  className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl text-sm font-semibold text-white bg-indigo-600 hover:bg-indigo-500 shadow-md transition-all"
                >
                  <Copy className="w-4 h-4" />
                  <span>Duplicar & Personalizar</span>
                </button>
              )}

              {!isReadOnly && (
                <button
                  type="submit"
                  disabled={saving}
                  className="inline-flex items-center justify-center gap-2 min-w-[170px] px-5 py-2.5 rounded-xl text-sm font-semibold text-white bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 shadow-md transition-all"
                >
                  {saving ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <>
                      <ShieldCheck className="w-4 h-4" />
                      <span>
                        {isEditingExistingCustom ? 'Salvar Matriz RBAC' : 'Criar Perfil RBAC'}
                      </span>
                    </>
                  )}
                </button>
              )}
            </div>
          </div>
        </form>
      </div>
    </div>
  );
};
