import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Sparkles,
  Clock,
  ShieldCheck,
  Inbox,
  CheckCircle2,
  Save,
  Search,
  Trash2,
  Loader2,
  Zap,
  Bot,
  UserCheck,
  AlertTriangle,
  RefreshCw,
  Sliders,
  Smartphone
} from 'lucide-react';
import { cn } from '../../lib/utils';
import type {
  InboxTicketAutoResolveMode,
  InboxTicketAutoResolveOverride,
  TicketAutoResolveConfig,
  TicketAutoResolvePreset,
  TicketAutoResolveSweepResponse
} from '../../types/ticketAutoResolve';
import {
  QUICK_HUMAN_INACTIVITY_MINUTE_CHIPS,
  QUICK_INACTIVITY_MINUTE_CHIPS,
  QUICK_PIX_GRACE_MINUTE_CHIPS,
  applyTicketAutoResolvePatch,
  buildPresetTicketAutoResolveConfig,
  clampAutoResolveMinutes,
  formatTicketAutoResolveStatusBadge,
  normalizeInboxOverride,
  resolveEffectiveInboxAutoResolveConfig
} from '../../utils/ticketAutoResolveConfig';
import {
  loadTicketAutoResolveContext,
  runTicketAutoResolveSweep,
  saveTicketAutoResolveSettings,
  type TenantWhatsAppInboxSummary
} from '../../services/ticketAutoResolveService';

export interface TicketAutoResolveConfigPanelProps {
  mode?: 'modal' | 'page';
  initialInstanceFilter?: string | null;
  onSaved?: (savedConfig: TicketAutoResolveConfig) => void;
  onClose?: () => void;
}

const PRESET_CARDS: Array<{
  id: TicketAutoResolvePreset;
  emoji: string;
  title: string;
  subtitle: string;
  accentClass: string;
}> = [
  {
    id: 'fast_food',
    emoji: '🍔',
    title: 'Delivery & Fast Food',
    subtitle: '15 min + Fim de Assunto',
    accentClass:
      'border-emerald-500/50 bg-emerald-500/10 dark:bg-emerald-500/15 text-emerald-800 dark:text-emerald-200 ring-2 ring-emerald-500/20'
  },
  {
    id: 'b2b_commercial',
    emoji: '🏢',
    title: 'Comercial & B2B',
    subtitle: '60 min + Fim de Assunto',
    accentClass:
      'border-indigo-500/50 bg-indigo-500/10 dark:bg-indigo-500/15 text-indigo-800 dark:text-indigo-200 ring-2 ring-indigo-500/20'
  },
  {
    id: 'topic_only',
    emoji: '🧠',
    title: 'Apenas Fim de Assunto pela IA',
    subtitle: 'Sem timer por inatividade',
    accentClass:
      'border-violet-500/50 bg-violet-500/10 dark:bg-violet-500/15 text-violet-800 dark:text-violet-200 ring-2 ring-violet-500/20'
  },
  {
    id: 'custom',
    emoji: '⚙️',
    title: 'Personalizado',
    subtitle: 'Ajuste fino de tempos e travas',
    accentClass:
      'border-amber-500/50 bg-amber-500/10 dark:bg-amber-500/15 text-amber-800 dark:text-amber-200 ring-2 ring-amber-500/20'
  }
];

function dispatchToast(
  message: string,
  type: 'success' | 'info' | 'warning' | 'error' = 'info',
  duration = 4000
) {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent('toast', { detail: { message, type, duration } }));
}

function ToggleSwitch({
  checked,
  onChange,
  disabled = false,
  size = 'md',
  color = 'emerald',
  ariaLabel
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
  size?: 'sm' | 'md' | 'lg';
  color?: 'emerald' | 'violet' | 'indigo' | 'amber';
  ariaLabel?: string;
}) {
  const activeBg =
    color === 'violet'
      ? 'bg-violet-600 dark:bg-violet-500'
      : color === 'indigo'
        ? 'bg-indigo-600 dark:bg-indigo-500'
        : color === 'amber'
          ? 'bg-amber-500'
          : 'bg-emerald-600 dark:bg-emerald-500';

  const dims =
    size === 'lg'
      ? 'h-7 w-13 p-1'
      : size === 'sm'
        ? 'h-5 w-9 p-0.5'
        : 'h-6 w-11 p-0.5';

  const knobDims =
    size === 'lg'
      ? checked
        ? 'h-5 w-5 translate-x-6'
        : 'h-5 w-5 translate-x-0'
      : size === 'sm'
        ? checked
          ? 'h-4 w-4 translate-x-4'
          : 'h-4 w-4 translate-x-0'
        : checked
          ? 'h-5 w-5 translate-x-5'
          : 'h-5 w-5 translate-x-0';

  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      disabled={disabled}
      onClick={() => !disabled && onChange(!checked)}
      className={cn(
        'relative inline-flex shrink-0 cursor-pointer items-center rounded-full transition-colors duration-200 focus:outline-none focus:ring-2 focus:ring-emerald-500/40 active:scale-95',
        dims,
        checked ? activeBg : 'bg-slate-300 dark:bg-[#2a3942]',
        disabled && 'cursor-not-allowed opacity-50'
      )}
    >
      <span
        className={cn(
          'pointer-events-none inline-block transform rounded-full bg-white shadow-md transition-transform duration-200',
          knobDims
        )}
      />
    </button>
  );
}

export const TicketAutoResolveConfigPanel: React.FC<TicketAutoResolveConfigPanelProps> = ({
  mode = 'page',
  initialInstanceFilter = null,
  onSaved,
  onClose
}) => {
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [tenantId, setTenantId] = useState<string>('');
  const [companyName, setCompanyName] = useState<string>('');
  const [inboxes, setInboxes] = useState<TenantWhatsAppInboxSummary[]>([]);
  const [config, setConfig] = useState<TicketAutoResolveConfig>(() =>
    buildPresetTicketAutoResolveConfig('fast_food')
  );
  const [savedSnapshotJson, setSavedSnapshotJson] = useState<string>('');
  const [hasExplicitSavedConfig, setHasExplicitSavedConfig] = useState<boolean>(true);
  const [isSaving, setIsSaving] = useState(false);

  // Live Cleanup Bar state
  const [sweepInstanceFilter, setSweepInstanceFilter] = useState<string>(
    initialInstanceFilter && initialInstanceFilter !== 'all' ? initialInstanceFilter : 'all'
  );
  const [lookbackHours, setLookbackHours] = useState<number>(72);
  const [isCheckingSweep, setIsCheckingSweep] = useState(false);
  const [isExecutingSweep, setIsExecutingSweep] = useState(false);
  const [sweepPreview, setSweepPreview] = useState<TicketAutoResolveSweepResponse | null>(null);
  const [sweepError, setSweepError] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    setIsLoading(true);
    setLoadError(null);
    try {
      const ctx = await loadTicketAutoResolveContext();
      setTenantId(ctx.tenantId);
      setCompanyName(ctx.companyName);
      setConfig(ctx.config);
      setInboxes(ctx.inboxes);
      setHasExplicitSavedConfig(ctx.hasExplicitSavedConfig);
      setSavedSnapshotJson(JSON.stringify(ctx.config));
    } catch (err: any) {
      setLoadError(err?.message || 'Erro ao carregar configurações de auto-resolução.');
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const isDirty = useMemo(() => {
    if (!savedSnapshotJson) return false;
    return !hasExplicitSavedConfig || JSON.stringify(config) !== savedSnapshotJson;
  }, [config, savedSnapshotJson, hasExplicitSavedConfig]);

  const liveStatusBadge = useMemo(
    () => formatTicketAutoResolveStatusBadge(config, false),
    [config]
  );

  const updatePatch = useCallback((patch: Partial<TicketAutoResolveConfig>) => {
    setConfig((prev) => applyTicketAutoResolvePatch(prev, patch));
    setSweepPreview(null);
  }, []);

  const handleSelectPreset = useCallback((preset: TicketAutoResolvePreset) => {
    setConfig((prev) => buildPresetTicketAutoResolveConfig(preset, prev));
    setSweepPreview(null);
  }, []);

  const handleInboxModeChange = useCallback(
    (instanceId: string, nextMode: InboxTicketAutoResolveMode) => {
      setConfig((prev) => {
        const nextOverrides: Record<string, InboxTicketAutoResolveOverride> = {
          ...(prev.inbox_overrides || {})
        };
        if (nextMode === 'inherit') {
          delete nextOverrides[instanceId];
        } else if (nextMode === 'disabled') {
          nextOverrides[instanceId] = { mode: 'disabled' };
        } else {
          const existing = prev.inbox_overrides?.[instanceId];
          nextOverrides[instanceId] = normalizeInboxOverride(
            {
              mode: 'custom',
              topic_completion_enabled:
                existing?.topic_completion_enabled ?? prev.topic_completion_enabled,
              inactivity_enabled: existing?.inactivity_enabled ?? prev.inactivity_enabled,
              inactivity_minutes: existing?.inactivity_minutes ?? prev.inactivity_minutes,
              apply_inactivity_to_human_replies:
                existing?.apply_inactivity_to_human_replies ??
                prev.apply_inactivity_to_human_replies,
              human_inactivity_minutes:
                existing?.human_inactivity_minutes ?? prev.human_inactivity_minutes
            },
            prev.inactivity_minutes
          );
        }
        return {
          ...prev,
          inbox_overrides: nextOverrides
        };
      });
      setSweepPreview(null);
    },
    []
  );

  const handleInboxCustomPatch = useCallback(
    (instanceId: string, patch: Partial<InboxTicketAutoResolveOverride>) => {
      setConfig((prev) => {
        const existing = normalizeInboxOverride(
          {
            mode: 'custom',
            topic_completion_enabled: prev.topic_completion_enabled,
            inactivity_enabled: prev.inactivity_enabled,
            inactivity_minutes: prev.inactivity_minutes,
            apply_inactivity_to_human_replies: prev.apply_inactivity_to_human_replies,
            human_inactivity_minutes: prev.human_inactivity_minutes,
            ...(prev.inbox_overrides?.[instanceId] || {}),
            ...patch
          },
          prev.inactivity_minutes
        );
        return {
          ...prev,
          inbox_overrides: {
            ...(prev.inbox_overrides || {}),
            [instanceId]: existing
          }
        };
      });
      setSweepPreview(null);
    },
    []
  );

  const persistCurrentConfig = useCallback(
    async (silentToast = false): Promise<TicketAutoResolveConfig | null> => {
      if (!tenantId) return null;
      setIsSaving(true);
      try {
        const { savedConfig } = await saveTicketAutoResolveSettings({
          tenantId,
          config,
          companyName
        });
        setConfig(savedConfig);
        setHasExplicitSavedConfig(true);
        setSavedSnapshotJson(JSON.stringify(savedConfig));
        onSaved?.(savedConfig);
        if (!silentToast) {
          dispatchToast(
            'Auto-Resolução Inteligente salva e sincronizada com sucesso!',
            'success'
          );
        }
        return savedConfig;
      } catch (err: any) {
        dispatchToast(
          err?.message || 'Erro ao salvar configurações de auto-resolução.',
          'error',
          5000
        );
        return null;
      } finally {
        setIsSaving(false);
      }
    },
    [tenantId, config, companyName, onSaved]
  );

  const handleCheckEligibleTickets = useCallback(async () => {
    if (!tenantId) return;
    setSweepError(null);
    setIsCheckingSweep(true);
    try {
      // Se houver alterações pendentes no formulário, salva e sincroniza cache antes do dryRun
      if (isDirty) {
        const saved = await persistCurrentConfig(true);
        if (!saved) {
          setIsCheckingSweep(false);
          return;
        }
      }
      const res = await runTicketAutoResolveSweep({
        tenantId,
        instanceId: sweepInstanceFilter !== 'all' ? sweepInstanceFilter : undefined,
        dryRun: true,
        lookbackHours
      });
      setSweepPreview(res);
    } catch (err: any) {
      setSweepError(
        err?.message || 'Não foi possível verificar tickets elegíveis no servidor agora.'
      );
    } finally {
      setIsCheckingSweep(false);
    }
  }, [tenantId, isDirty, persistCurrentConfig, sweepInstanceFilter, lookbackHours]);

  const handleResolveEligibleNow = useCallback(async () => {
    if (!tenantId) return;
    setSweepError(null);
    setIsExecutingSweep(true);
    try {
      if (isDirty) {
        const saved = await persistCurrentConfig(true);
        if (!saved) {
          setIsExecutingSweep(false);
          return;
        }
      }
      const res = await runTicketAutoResolveSweep({
        tenantId,
        instanceId: sweepInstanceFilter !== 'all' ? sweepInstanceFilter : undefined,
        dryRun: false,
        lookbackHours
      });
      dispatchToast(
        `${res.resolvedCount} ticket(s) resolvido(s) com segurança!`,
        'success',
        4500
      );
      // Atualiza preview pós-execução para exibir fila zerada / atualizada
      const refreshed = await runTicketAutoResolveSweep({
        tenantId,
        instanceId: sweepInstanceFilter !== 'all' ? sweepInstanceFilter : undefined,
        dryRun: true,
        lookbackHours
      }).catch(() => ({
        ...res,
        dryRun: true,
        eligibleCount: 0,
        items: []
      }));
      setSweepPreview(refreshed);
    } catch (err: any) {
      const msg = err?.message || 'Erro ao executar limpeza de tickets elegíveis.';
      setSweepError(msg);
      dispatchToast(msg, 'error', 5000);
    } finally {
      setIsExecutingSweep(false);
    }
  }, [tenantId, isDirty, persistCurrentConfig, sweepInstanceFilter, lookbackHours]);

  const inboxNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const inst of inboxes) {
      map.set(inst.id, inst.display_name);
    }
    return map;
  }, [inboxes]);

  if (isLoading) {
    return (
      <div className="w-full space-y-4 p-4 sm:p-6">
        <div className="h-24 w-full animate-pulse rounded-3xl bg-slate-200/70 dark:bg-[#1f2c34]/70" />
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {[1, 2, 3, 4].map((idx) => (
            <div
              key={idx}
              className="h-24 animate-pulse rounded-2xl bg-slate-200/60 dark:bg-[#1f2c34]/60"
            />
          ))}
        </div>
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <div className="h-64 animate-pulse rounded-3xl bg-slate-200/60 dark:bg-[#1f2c34]/60" />
          <div className="h-64 animate-pulse rounded-3xl bg-slate-200/60 dark:bg-[#1f2c34]/60" />
        </div>
      </div>
    );
  }

  if (loadError) {
    return (
      <div className="m-4 rounded-3xl border border-rose-500/30 bg-rose-500/10 p-6 text-center">
        <AlertTriangle className="mx-auto mb-3 text-rose-500" size={32} />
        <h3 className="text-base font-bold text-slate-900 dark:text-white">
          Falha ao carregar Auto-Resolução
        </h3>
        <p className="mt-1 text-xs text-slate-600 dark:text-[#aebac1]">{loadError}</p>
        <button
          type="button"
          onClick={loadData}
          className="mt-4 inline-flex items-center gap-2 rounded-2xl bg-rose-600 px-4 py-2.5 text-xs font-bold text-white shadow-sm transition-all hover:bg-rose-700 active:scale-95"
        >
          <RefreshCw size={14} />
          Tentar novamente
        </button>
      </div>
    );
  }

  return (
    <div className="w-full max-w-full overflow-x-hidden space-y-5">
      {/* HEADER & MASTER TOGGLE */}
      <div className="relative overflow-hidden rounded-3xl border border-slate-200/80 dark:border-white/10 bg-white/85 dark:bg-[#182229]/90 backdrop-blur-xl p-4 sm:p-6 shadow-[0_8px_30px_rgb(0,0,0,0.06)] dark:shadow-[0_8px_30px_rgb(0,0,0,0.28)]">
        <div className="pointer-events-none absolute -right-16 -top-16 h-48 w-48 rounded-full bg-gradient-to-br from-emerald-500/15 via-violet-500/10 to-transparent blur-2xl" />

        <div className="relative flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex items-start gap-3.5 min-w-0">
            <div
              className={cn(
                'flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl border shadow-sm transition-colors',
                config.enabled
                  ? 'border-emerald-500/30 bg-gradient-to-br from-emerald-500/20 to-teal-500/10 text-emerald-600 dark:text-emerald-400'
                  : 'border-slate-300/60 dark:border-white/10 bg-slate-100 dark:bg-[#202c33] text-slate-400'
              )}
            >
              <Zap size={22} className={cn(config.enabled && 'animate-pulse')} />
            </div>

            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-base sm:text-xl font-black tracking-tight text-slate-900 dark:text-white">
                  Auto-Resolução Inteligente de Tickets (Tela Clean)
                </h2>
                <span
                  className={cn(
                    'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-extrabold tracking-tight transition-colors',
                    config.enabled
                      ? 'border-emerald-500/30 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                      : 'border-slate-300/70 dark:border-white/10 bg-slate-200/70 dark:bg-white/5 text-slate-600 dark:text-slate-400'
                  )}
                >
                  <span
                    className={cn(
                      'h-1.5 w-1.5 rounded-full',
                      config.enabled ? 'bg-emerald-500 animate-pulse' : 'bg-slate-400'
                    )}
                  />
                  {liveStatusBadge}
                </span>
              </div>

              <p className="mt-1 text-xs sm:text-sm text-slate-600 dark:text-[#aebac1] leading-relaxed">
                Mantém a fila <b>Tickets 0 (Inbox Zero)</b> encerrando conversas já concluídas ou
                sem retorno após nossa resposta — com 8 travas automáticas que nunca fecham cliente
                aguardando atendimento, Pix pendente ou entrega em curso.
              </p>
              {companyName && (
                <p className="mt-1 text-[11px] font-semibold text-slate-500 dark:text-[#8696a0]">
                  Empresa ativa: <span className="text-slate-800 dark:text-slate-200">{companyName}</span>
                  {!hasExplicitSavedConfig && (
                    <span className="ml-2 rounded-md bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-bold text-amber-700 dark:text-amber-300">
                      Padrão sugerido • Clique em Salvar para fixar
                    </span>
                  )}
                </p>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between sm:justify-end gap-3 border-t border-slate-200/60 dark:border-white/10 pt-3 lg:border-t-0 lg:pt-0 shrink-0">
            <label className="flex items-center gap-2.5 cursor-pointer select-none rounded-2xl border border-slate-200/80 dark:border-white/10 bg-slate-50/80 dark:bg-[#202c33]/80 px-3.5 py-2">
              <span className="text-xs font-bold text-slate-700 dark:text-slate-200">
                {config.enabled ? 'Motor Ativo' : 'Desativado'}
              </span>
              <ToggleSwitch
                checked={config.enabled}
                onChange={(enabled) => updatePatch({ enabled })}
                size="md"
                color="emerald"
                ariaLabel="Ativar ou desativar Auto-Resolução Inteligente de Tickets"
              />
            </label>

            <button
              type="button"
              disabled={isSaving}
              onClick={() => persistCurrentConfig(false)}
              className={cn(
                'inline-flex min-h-[42px] items-center justify-center gap-2 rounded-2xl px-4 py-2.5 text-xs font-extrabold text-white shadow-md transition-all active:scale-95',
                isDirty
                  ? 'bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 shadow-emerald-500/20'
                  : 'bg-slate-800 dark:bg-[#2a3942] hover:bg-slate-700 dark:hover:bg-[#354752]'
              )}
            >
              {isSaving ? <Loader2 size={15} className="animate-spin" /> : <Save size={15} />}
              {isSaving ? 'Salvando...' : isDirty ? 'Salvar Alterações' : 'Configuração Salva'}
            </button>
          </div>
        </div>
      </div>

      {/* 1-CLICK SAAS SEGMENT PRESETS */}
      <div className="space-y-2">
        <div className="flex items-center justify-between px-1">
          <span className="text-[10px] font-black uppercase tracking-wider text-slate-500 dark:text-[#8696a0]">
            Perfis Rápidos em 1 Clique (Segmento SaaS)
          </span>
        </div>

        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 xl:grid-cols-4">
          {PRESET_CARDS.map((preset) => {
            const isSelected = config.preset === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                onClick={() => handleSelectPreset(preset.id)}
                className={cn(
                  'group relative flex min-h-[72px] items-start gap-3 rounded-2xl border p-3.5 text-left transition-all duration-200 active:scale-[0.98]',
                  isSelected
                    ? preset.accentClass
                    : 'border-slate-200/80 dark:border-white/10 bg-white/80 dark:bg-[#182229]/80 text-slate-700 dark:text-slate-200 hover:border-slate-300 dark:hover:border-white/20 hover:bg-white dark:hover:bg-[#202c33]'
                )}
              >
                <span className="text-xl leading-none pt-0.5">{preset.emoji}</span>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-1.5">
                    <span className="text-xs font-extrabold tracking-tight truncate">
                      {preset.title}
                    </span>
                    {isSelected && (
                      <CheckCircle2
                        size={15}
                        className="shrink-0 text-current opacity-90"
                      />
                    )}
                  </div>
                  <p className="mt-0.5 text-[11px] opacity-80 leading-snug">{preset.subtitle}</p>
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* MAIN RULES GRID: CARD 1 (TOPIC COMPLETION) + CARD 2 (INACTIVITY) */}
      <div
        className={cn(
          'grid grid-cols-1 gap-4 lg:grid-cols-2 transition-opacity duration-200',
          !config.enabled && 'opacity-65'
        )}
      >
        {/* CARD 1 — RESOLUÇÃO INTELIGENTE POR FIM DE ASSUNTO (IA & ESTADO) */}
        <div className="flex flex-col justify-between rounded-3xl border border-slate-200/80 dark:border-white/10 bg-white/85 dark:bg-[#182229]/85 backdrop-blur-md p-4 sm:p-5 shadow-sm">
          <div>
            <div className="flex items-start justify-between gap-3 pb-3.5 border-b border-slate-200/70 dark:border-white/10">
              <div className="flex items-start gap-3">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-violet-500/15 text-violet-600 dark:text-violet-400 border border-violet-500/25">
                  <Sparkles size={18} />
                </div>
                <div>
                  <h3 className="text-sm font-extrabold text-slate-900 dark:text-white">
                    Resolução Inteligente por Fim de Assunto (IA & Estado)
                  </h3>
                  <p className="mt-0.5 text-xs text-slate-500 dark:text-[#aebac1]">
                    Fecha o ticket segundos após a conclusão natural da conversa sem precisar esperar o timer.
                  </p>
                </div>
              </div>
              <ToggleSwitch
                checked={config.topic_completion_enabled}
                onChange={(val) => updatePatch({ topic_completion_enabled: val })}
                disabled={!config.enabled}
                color="violet"
                ariaLabel="Ativar resolução inteligente por fim de assunto"
              />
            </div>

            <div
              className={cn(
                'mt-4 space-y-2.5 transition-opacity',
                !config.topic_completion_enabled && 'opacity-50 pointer-events-none'
              )}
            >
              <label className="flex items-center justify-between gap-3 rounded-2xl border border-slate-200/70 dark:border-white/5 bg-slate-50/70 dark:bg-[#202c33]/70 p-3 cursor-pointer hover:bg-slate-100/70 dark:hover:bg-[#202c33]">
                <div className="min-w-0">
                  <div className="text-xs font-bold text-slate-800 dark:text-slate-100">
                    Despedidas, agradecimentos e figurinhas finais
                  </div>
                  <div className="text-[11px] text-slate-500 dark:text-[#8696a0]">
                    Ex: &ldquo;Ok obrigada&rdquo;, &ldquo;Valeu 👍&rdquo; ou figurinha de encerramento respondida pela IA sem pergunta pendente.
                  </div>
                </div>
                <ToggleSwitch
                  size="sm"
                  color="violet"
                  checked={config.resolve_farewell_and_thanks}
                  onChange={(val) => updatePatch({ resolve_farewell_and_thanks: val })}
                />
              </label>

              <label className="flex items-center justify-between gap-3 rounded-2xl border border-slate-200/70 dark:border-white/5 bg-slate-50/70 dark:bg-[#202c33]/70 p-3 cursor-pointer hover:bg-slate-100/70 dark:hover:bg-[#202c33]">
                <div className="min-w-0">
                  <div className="text-xs font-bold text-slate-800 dark:text-slate-100">
                    Avisos de loja fechada / fora de expediente respondidos
                  </div>
                  <div className="text-[11px] text-slate-500 dark:text-[#8696a0]">
                    Encerra quando a IA informa o horário de funcionamento e o cliente apenas confirma/agradece.
                  </div>
                </div>
                <ToggleSwitch
                  size="sm"
                  color="violet"
                  checked={config.resolve_closed_store_ack}
                  onChange={(val) => updatePatch({ resolve_closed_store_ack: val })}
                />
              </label>

              <label className="flex items-center justify-between gap-3 rounded-2xl border border-slate-200/70 dark:border-white/5 bg-slate-50/70 dark:bg-[#202c33]/70 p-3 cursor-pointer hover:bg-slate-100/70 dark:hover:bg-[#202c33]">
                <div className="min-w-0">
                  <div className="text-xs font-bold text-slate-800 dark:text-slate-100">
                    Conclusão do pedido pelo PDV (&ldquo;🎉 Seu pedido foi concluído&rdquo;)
                  </div>
                  <div className="text-[11px] text-slate-500 dark:text-[#8696a0]">
                    Resolve automaticamente quando o PDV/KDS envia a confirmação final de entrega sem ocorrência aberta.
                  </div>
                </div>
                <ToggleSwitch
                  size="sm"
                  color="violet"
                  checked={config.resolve_on_pdv_order_completed}
                  onChange={(val) => updatePatch({ resolve_on_pdv_order_completed: val })}
                />
              </label>
            </div>
          </div>

          <div className="mt-4 flex items-center gap-2 rounded-xl bg-violet-500/10 px-3 py-2 text-[11px] font-medium text-violet-700 dark:text-violet-300">
            <Bot size={14} className="shrink-0" />
            <span>
              Zero custo extra de IA: detectado no mesmo turno da resposta e nunca fecha se houver &ldquo;?&rdquo; em aberto.
            </span>
          </div>
        </div>

        {/* CARD 2 — RESOLUÇÃO POR INATIVIDADE APÓS NOSSA RESPOSTA */}
        <div className="flex flex-col justify-between rounded-3xl border border-slate-200/80 dark:border-white/10 bg-white/85 dark:bg-[#182229]/85 backdrop-blur-md p-4 sm:p-5 shadow-sm">
          <div>
            <div className="flex items-start justify-between gap-3 pb-3.5 border-b border-slate-200/70 dark:border-white/10">
              <div className="flex items-start gap-3">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border border-emerald-500/25">
                  <Clock size={18} />
                </div>
                <div>
                  <h3 className="text-sm font-extrabold text-slate-900 dark:text-white">
                    Resolução por Inatividade Após Nossa Resposta
                  </h3>
                  <p className="mt-0.5 text-xs text-slate-500 dark:text-[#aebac1]">
                    Se a IA respondeu e o cliente ficou em silêncio pelo tempo definido, limpa o ticket da tela.
                  </p>
                </div>
              </div>
              <ToggleSwitch
                checked={config.inactivity_enabled}
                onChange={(val) => updatePatch({ inactivity_enabled: val })}
                disabled={!config.enabled}
                color="emerald"
                ariaLabel="Ativar resolução por inatividade após nossa resposta"
              />
            </div>

            <div
              className={cn(
                'mt-4 space-y-4 transition-opacity',
                !config.inactivity_enabled && 'opacity-50 pointer-events-none'
              )}
            >
              {/* Quick Minute Chips + Custom Input */}
              <div>
                <div className="flex items-center justify-between mb-2">
                  <span className="text-xs font-bold text-slate-700 dark:text-slate-200">
                    Tempo sem retorno do cliente (após resposta do Bot/IA)
                  </span>
                  <span className="text-xs font-black text-emerald-600 dark:text-emerald-400">
                    {config.inactivity_minutes} min
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  {QUICK_INACTIVITY_MINUTE_CHIPS.map((mins) => {
                    const active = config.inactivity_minutes === mins;
                    return (
                      <button
                        key={mins}
                        type="button"
                        onClick={() => updatePatch({ inactivity_minutes: mins })}
                        className={cn(
                          'min-h-[36px] rounded-xl border px-3 py-1.5 text-xs font-extrabold transition-all active:scale-95',
                          active
                            ? 'border-emerald-500 bg-emerald-600 text-white shadow-sm shadow-emerald-500/20'
                            : 'border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#202c33] text-slate-700 dark:text-slate-200 hover:border-emerald-500/40'
                        )}
                      >
                        {mins} min
                      </button>
                    );
                  })}

                  <div className="flex items-center gap-1.5 rounded-xl border border-slate-200 dark:border-white/10 bg-white dark:bg-[#111b21] px-2.5 py-1">
                    <input
                      type="number"
                      min={1}
                      max={1440}
                      value={config.inactivity_minutes}
                      onChange={(e) =>
                        updatePatch({
                          inactivity_minutes: clampAutoResolveMinutes(
                            e.target.value,
                            config.inactivity_minutes
                          )
                        })
                      }
                      aria-label="Minutos personalizados de inatividade"
                      className="w-14 bg-transparent text-center text-xs font-extrabold text-slate-900 dark:text-white focus:outline-none"
                    />
                    <span className="text-[11px] font-semibold text-slate-400">min</span>
                  </div>
                </div>
              </div>

              {/* Human Operator Optional Toggle */}
              <div className="rounded-2xl border border-slate-200/80 dark:border-white/10 bg-slate-50/70 dark:bg-[#202c33]/70 p-3.5 space-y-3">
                <label className="flex items-center justify-between gap-3 cursor-pointer">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 text-xs font-bold text-slate-800 dark:text-slate-100">
                      <UserCheck size={14} className="text-indigo-500 shrink-0" />
                      <span>Aplicar também após última resposta de atendente humano</span>
                    </div>
                    <p className="mt-0.5 text-[11px] text-slate-500 dark:text-[#8696a0]">
                      Padrão desligado (conversas assumidas por humanos permanecem abertas até ação manual).
                    </p>
                  </div>
                  <ToggleSwitch
                    size="sm"
                    color="indigo"
                    checked={config.apply_inactivity_to_human_replies}
                    onChange={(val) => updatePatch({ apply_inactivity_to_human_replies: val })}
                  />
                </label>

                {config.apply_inactivity_to_human_replies && (
                  <div className="pt-2 border-t border-slate-200/70 dark:border-white/10 animate-in fade-in duration-150">
                    <div className="flex items-center justify-between mb-1.5">
                      <span className="text-[11px] font-bold text-slate-700 dark:text-slate-200">
                        Timer após resposta humana sem retorno do cliente:
                      </span>
                      <span className="text-[11px] font-black text-indigo-600 dark:text-indigo-400">
                        {config.human_inactivity_minutes} min
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {QUICK_HUMAN_INACTIVITY_MINUTE_CHIPS.map((mins) => (
                        <button
                          key={mins}
                          type="button"
                          onClick={() => updatePatch({ human_inactivity_minutes: mins })}
                          className={cn(
                            'rounded-lg border px-2.5 py-1 text-[11px] font-bold transition-all active:scale-95',
                            config.human_inactivity_minutes === mins
                              ? 'border-indigo-500 bg-indigo-600 text-white'
                              : 'border-slate-200 dark:border-white/10 bg-white dark:bg-[#111b21] text-slate-700 dark:text-slate-300'
                          )}
                        >
                          {mins} min
                        </button>
                      ))}
                      <div className="flex items-center gap-1 rounded-lg border border-slate-200 dark:border-white/10 bg-white dark:bg-[#111b21] px-2 py-0.5">
                        <input
                          type="number"
                          min={1}
                          max={1440}
                          value={config.human_inactivity_minutes}
                          onChange={(e) =>
                            updatePatch({
                              human_inactivity_minutes: clampAutoResolveMinutes(
                                e.target.value,
                                config.human_inactivity_minutes
                              )
                            })
                          }
                          aria-label="Minutos de inatividade após resposta humana"
                          className="w-12 bg-transparent text-center text-[11px] font-extrabold text-slate-900 dark:text-white focus:outline-none"
                        />
                        <span className="text-[10px] text-slate-400">min</span>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>

          <div className="mt-4 flex items-center gap-2 rounded-xl bg-emerald-500/10 px-3 py-2 text-[11px] font-medium text-emerald-800 dark:text-emerald-300">
            <RefreshCw size={13} className="shrink-0" />
            <span>
              Se o cliente enviar nova mensagem depois, a conversa reabre instantaneamente com todo o contexto.
            </span>
          </div>
        </div>
      </div>

      {/* CARD 3 — TRAVAS DE SEGURANÇA ANTI-PERDA DE CLIENTE & COMPORTAMENTO */}
      <div className="rounded-3xl border border-slate-200/80 dark:border-white/10 bg-white/85 dark:bg-[#182229]/85 backdrop-blur-md p-4 sm:p-5 shadow-sm">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between pb-3.5 border-b border-slate-200/70 dark:border-white/10">
          <div className="flex items-start gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-teal-500/15 text-teal-600 dark:text-teal-400 border border-teal-500/25">
              <ShieldCheck size={19} />
            </div>
            <div>
              <h3 className="text-sm font-extrabold text-slate-900 dark:text-white">
                Travas de Segurança Anti-Perda de Cliente & Comportamento
              </h3>
              <p className="mt-0.5 text-xs text-slate-500 dark:text-[#aebac1]">
                 Escudos ativos em todas as regras para proteger vendas em andamento, Pix e entregas.
              </p>
            </div>
          </div>

          {/* ALWAYS-ON INVARIANT BADGE */}
          <div className="inline-flex items-center gap-2 rounded-2xl border border-emerald-500/35 bg-emerald-500/10 dark:bg-emerald-500/15 px-3.5 py-2 text-xs font-extrabold text-emerald-800 dark:text-emerald-300 shrink-0">
            <span>🛡️ Cliente sem resposta nunca é fechado automaticamente</span>
          </div>
        </div>

        <div className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
          <label className="flex items-center justify-between gap-3 rounded-2xl border border-slate-200/70 dark:border-white/5 bg-slate-50/70 dark:bg-[#202c33]/70 p-3 cursor-pointer">
            <div className="min-w-0">
              <div className="text-xs font-bold text-slate-800 dark:text-slate-100">
                Proteger conversas aguardando humano
              </div>
              <div className="text-[11px] text-slate-500 dark:text-[#8696a0]">
                Nunca fecha transbordo humano pendente ou IA pausada esperando operador.
              </div>
            </div>
            <ToggleSwitch
              size="sm"
              checked={config.protect_human_handoff}
              onChange={(val) => updatePatch({ protect_human_handoff: val })}
            />
          </label>

          <label className="flex items-center justify-between gap-3 rounded-2xl border border-slate-200/70 dark:border-white/5 bg-slate-50/70 dark:bg-[#202c33]/70 p-3 cursor-pointer">
            <div className="min-w-0">
              <div className="text-xs font-bold text-slate-800 dark:text-slate-100">
                Proteger Ponte GPS Motoboy ↔ Cliente
              </div>
              <div className="text-[11px] text-slate-500 dark:text-[#8696a0]">
                Mantém aberto enquanto houver entrega ativa ou localização em rota.
              </div>
            </div>
            <ToggleSwitch
              size="sm"
              checked={config.protect_delivery_bridge}
              onChange={(val) => updatePatch({ protect_delivery_bridge: val })}
            />
          </label>

          <label className="flex items-center justify-between gap-3 rounded-2xl border border-slate-200/70 dark:border-white/5 bg-slate-50/70 dark:bg-[#202c33]/70 p-3 cursor-pointer">
            <div className="min-w-0">
              <div className="text-xs font-bold text-slate-800 dark:text-slate-100">
                Proteger ocorrências pós-entrega
              </div>
              <div className="text-[11px] text-slate-500 dark:text-[#8696a0]">
                Bloqueia fechamento automático em reclamações ou itens faltantes.
              </div>
            </div>
            <ToggleSwitch
              size="sm"
              checked={config.protect_post_delivery_issues}
              onChange={(val) => updatePatch({ protect_post_delivery_issues: val })}
            />
          </label>

          {/* PIX Grace Minutes */}
          <div className="flex flex-col justify-between gap-2 rounded-2xl border border-slate-200/70 dark:border-white/5 bg-slate-50/70 dark:bg-[#202c33]/70 p-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-bold text-slate-800 dark:text-slate-100">
                Tolerância aguardando comprovante Pix (min)
              </span>
              <div className="flex items-center gap-1 rounded-lg border border-slate-200 dark:border-white/10 bg-white dark:bg-[#111b21] px-2 py-0.5">
                <input
                  type="number"
                  min={1}
                  max={1440}
                  value={config.pix_grace_minutes}
                  onChange={(e) =>
                    updatePatch({
                      pix_grace_minutes: clampAutoResolveMinutes(
                        e.target.value,
                        config.pix_grace_minutes
                      )
                    })
                  }
                  aria-label="Tolerância em minutos para pagamento Pix pendente"
                  className="w-12 bg-transparent text-center text-xs font-extrabold text-slate-900 dark:text-white focus:outline-none"
                />
                <span className="text-[10px] text-slate-400">min</span>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-1">
              {QUICK_PIX_GRACE_MINUTE_CHIPS.map((mins) => (
                <button
                  key={mins}
                  type="button"
                  onClick={() => updatePatch({ pix_grace_minutes: mins })}
                  className={cn(
                    'rounded-lg px-2 py-0.5 text-[10px] font-bold transition-colors',
                    config.pix_grace_minutes === mins
                      ? 'bg-emerald-600 text-white'
                      : 'bg-white dark:bg-[#111b21] text-slate-600 dark:text-slate-300 border border-slate-200/80 dark:border-white/10'
                  )}
                >
                  {mins}m
                </button>
              ))}
            </div>
          </div>

          <label className="flex items-center justify-between gap-3 rounded-2xl border border-slate-200/70 dark:border-white/5 bg-slate-50/70 dark:bg-[#202c33]/70 p-3 cursor-pointer">
            <div className="min-w-0">
              <div className="text-xs font-bold text-slate-800 dark:text-slate-100">
                Reativar IA automaticamente ao resolver
              </div>
              <div className="text-[11px] text-slate-500 dark:text-[#8696a0]">
                Garante que a IA recepcione o cliente prontamente no próximo contato.
              </div>
            </div>
            <ToggleSwitch
              size="sm"
              checked={config.unpause_ai_on_resolve}
              onChange={(val) => updatePatch({ unpause_ai_on_resolve: val })}
            />
          </label>

          <label className="flex items-center justify-between gap-3 rounded-2xl border border-slate-200/70 dark:border-white/5 bg-slate-50/70 dark:bg-[#202c33]/70 p-3 cursor-pointer">
            <div className="min-w-0">
              <div className="text-xs font-bold text-slate-800 dark:text-slate-100">
                Registrar aviso &ldquo;✅ Resolvido por...&rdquo; no chat
              </div>
              <div className="text-[11px] text-slate-500 dark:text-[#8696a0]">
                Insere bolha interna de auditoria sem notificar o WhatsApp do cliente.
              </div>
            </div>
            <ToggleSwitch
              size="sm"
              checked={config.log_system_message}
              onChange={(val) => updatePatch({ log_system_message: val })}
            />
          </label>
        </div>
      </div>

      {/* CARD 4 — REGRAS POR CAIXA / INSTÂNCIA WHATSAPP (INBOX_OVERRIDES) */}
      <div className="rounded-3xl border border-slate-200/80 dark:border-white/10 bg-white/85 dark:bg-[#182229]/85 backdrop-blur-md p-4 sm:p-5 shadow-sm">
        <div className="flex items-start gap-3 pb-3.5 border-b border-slate-200/70 dark:border-white/10">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-indigo-500/15 text-indigo-600 dark:text-indigo-400 border border-indigo-500/25">
            <Inbox size={18} />
          </div>
          <div>
            <h3 className="text-sm font-extrabold text-slate-900 dark:text-white">
              Regras por Caixa / Instância WhatsApp
            </h3>
            <p className="mt-0.5 text-xs text-slate-500 dark:text-[#aebac1]">
              Personalize tempos diferentes por setor (ex: Delivery 15 min, Comercial 60 min, Financeiro desativado).
            </p>
          </div>
        </div>

        {inboxes.length === 0 ? (
          <div className="py-6 text-center text-xs text-slate-500 dark:text-[#8696a0]">
            Nenhuma instância WhatsApp encontrada nesta empresa. Todas as novas caixas herdarão o padrão acima automaticamente.
          </div>
        ) : (
          <div className="mt-4 space-y-2.5">
            {inboxes.map((inst) => {
              const rawOv = config.inbox_overrides?.[inst.id];
              const ovMode: InboxTicketAutoResolveMode = rawOv?.mode || 'inherit';
              const effectiveCfg = resolveEffectiveInboxAutoResolveConfig(config, inst.id);
              const isConnected =
                inst.status === 'connected' ||
                inst.status === 'connected_local' ||
                inst.status === 'open';

              return (
                <div
                  key={inst.id}
                  className="rounded-2xl border border-slate-200/80 dark:border-white/10 bg-slate-50/70 dark:bg-[#202c33]/70 p-3.5 transition-all"
                >
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="relative flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-white dark:bg-[#111b21] border border-slate-200/80 dark:border-white/10 text-slate-700 dark:text-slate-200">
                        <Smartphone size={16} />
                        <span
                          className={cn(
                            'absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full ring-2 ring-white dark:ring-[#202c33]',
                            isConnected ? 'bg-emerald-500' : 'bg-slate-400'
                          )}
                        />
                      </div>
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-xs font-extrabold text-slate-900 dark:text-white truncate">
                            {inst.display_name}
                          </span>
                          <span
                            className={cn(
                              'rounded-full px-2 py-0.5 text-[10px] font-bold',
                              effectiveCfg.enabled
                                ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                                : 'bg-slate-300/60 dark:bg-white/10 text-slate-600 dark:text-slate-400'
                            )}
                          >
                            {formatTicketAutoResolveStatusBadge(effectiveCfg, true)}
                          </span>
                        </div>
                        {inst.phone_number && (
                          <div className="text-[11px] text-slate-500 dark:text-[#8696a0]">
                            +{String(inst.phone_number).replace(/^\+/, '')}
                          </div>
                        )}
                      </div>
                    </div>

                    {/* 3-Mode Segmented Control */}
                    <div className="grid grid-cols-1 sm:inline-flex rounded-xl border border-slate-200/90 dark:border-white/10 bg-white dark:bg-[#111b21] p-1 gap-1 shrink-0">
                      {(
                        [
                          { id: 'inherit', label: 'Herdar padrão da empresa' },
                          { id: 'custom', label: 'Personalizar tempo/regras' },
                          { id: 'disabled', label: 'Desativar nesta caixa' }
                        ] as const
                      ).map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => handleInboxModeChange(inst.id, opt.id)}
                          className={cn(
                            'rounded-lg px-2.5 py-1.5 text-[11px] font-bold transition-all active:scale-95',
                            ovMode === opt.id
                              ? opt.id === 'disabled'
                                ? 'bg-rose-600 text-white shadow-sm'
                                : opt.id === 'custom'
                                  ? 'bg-indigo-600 text-white shadow-sm'
                                  : 'bg-emerald-600 text-white shadow-sm'
                              : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-white/5'
                          )}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {ovMode === 'custom' && (
                    <div className="mt-3 pt-3 border-t border-slate-200/70 dark:border-white/10 grid grid-cols-1 gap-3 md:grid-cols-3 animate-in fade-in duration-150">
                      <label className="flex items-center justify-between gap-2 rounded-xl bg-white dark:bg-[#111b21] border border-slate-200/70 dark:border-white/10 px-3 py-2 cursor-pointer">
                        <span className="text-xs font-bold text-slate-700 dark:text-slate-200">
                          Fim de Assunto (IA)
                        </span>
                        <ToggleSwitch
                          size="sm"
                          color="violet"
                          checked={rawOv?.topic_completion_enabled ?? config.topic_completion_enabled}
                          onChange={(val) =>
                            handleInboxCustomPatch(inst.id, { topic_completion_enabled: val })
                          }
                        />
                      </label>

                      <div className="flex items-center justify-between gap-2 rounded-xl bg-white dark:bg-[#111b21] border border-slate-200/70 dark:border-white/10 px-3 py-2">
                        <label className="flex items-center gap-2 cursor-pointer">
                          <ToggleSwitch
                            size="sm"
                            color="emerald"
                            checked={rawOv?.inactivity_enabled ?? config.inactivity_enabled}
                            onChange={(val) =>
                              handleInboxCustomPatch(inst.id, { inactivity_enabled: val })
                            }
                          />
                          <span className="text-xs font-bold text-slate-700 dark:text-slate-200">
                            Timer Bot:
                          </span>
                        </label>
                        <div className="flex items-center gap-1">
                          <input
                            type="number"
                            min={1}
                            max={1440}
                            value={rawOv?.inactivity_minutes ?? config.inactivity_minutes}
                            onChange={(e) =>
                              handleInboxCustomPatch(inst.id, {
                                inactivity_minutes: clampAutoResolveMinutes(
                                  e.target.value,
                                  config.inactivity_minutes
                                )
                              })
                            }
                            className="w-14 rounded-lg border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#202c33] px-1.5 py-1 text-center text-xs font-extrabold text-slate-900 dark:text-white focus:outline-none"
                          />
                          <span className="text-[11px] text-slate-400">min</span>
                        </div>
                      </div>

                      <div className="flex items-center justify-between gap-2 rounded-xl bg-white dark:bg-[#111b21] border border-slate-200/70 dark:border-white/10 px-3 py-2">
                        <label className="flex items-center gap-2 cursor-pointer">
                          <ToggleSwitch
                            size="sm"
                            color="indigo"
                            checked={
                              rawOv?.apply_inactivity_to_human_replies ??
                              config.apply_inactivity_to_human_replies
                            }
                            onChange={(val) =>
                              handleInboxCustomPatch(inst.id, {
                                apply_inactivity_to_human_replies: val
                              })
                            }
                          />
                          <span className="text-xs font-bold text-slate-700 dark:text-slate-200">
                            Timer Humano:
                          </span>
                        </label>
                        <div className="flex items-center gap-1">
                          <input
                            type="number"
                            min={1}
                            max={1440}
                            disabled={
                              !(
                                rawOv?.apply_inactivity_to_human_replies ??
                                config.apply_inactivity_to_human_replies
                              )
                            }
                            value={
                              rawOv?.human_inactivity_minutes ?? config.human_inactivity_minutes
                            }
                            onChange={(e) =>
                              handleInboxCustomPatch(inst.id, {
                                human_inactivity_minutes: clampAutoResolveMinutes(
                                  e.target.value,
                                  config.human_inactivity_minutes
                                )
                              })
                            }
                            className="w-14 rounded-lg border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#202c33] px-1.5 py-1 text-center text-xs font-extrabold text-slate-900 dark:text-white disabled:opacity-40 focus:outline-none"
                          />
                          <span className="text-[11px] text-slate-400">min</span>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* INTERACTIVE LIVE CLEANUP BAR ("🧹 Limpar Conversas Elegíveis Agora") */}
      <div className="rounded-3xl border border-violet-500/30 dark:border-violet-500/25 bg-gradient-to-br from-violet-500/[0.08] via-white/90 to-emerald-500/[0.08] dark:from-violet-500/[0.12] dark:via-[#182229]/95 dark:to-emerald-500/[0.10] backdrop-blur-xl p-4 sm:p-5 shadow-sm">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div className="min-w-0">
            <h3 className="text-sm sm:text-base font-black text-slate-900 dark:text-white flex items-center gap-2">
              <span>🧹 Limpar Conversas Elegíveis Agora</span>
            </h3>
            <p className="mt-0.5 text-xs text-slate-600 dark:text-[#aebac1]">
              Inspecione com segurança quais tickets abertos já encerraram o assunto ou ultrapassaram o tempo sem retorno e limpe-os em 1 clique.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {inboxes.length > 1 && (
              <select
                value={sweepInstanceFilter}
                onChange={(e) => {
                  setSweepInstanceFilter(e.target.value);
                  setSweepPreview(null);
                }}
                aria-label="Filtrar caixa para varredura"
                className="min-h-[40px] rounded-xl border border-slate-200 dark:border-white/10 bg-white dark:bg-[#202c33] px-3 py-2 text-xs font-bold text-slate-800 dark:text-slate-100 focus:outline-none"
              >
                <option value="all">Todas as caixas ({inboxes.length})</option>
                {inboxes.map((inst) => (
                  <option key={inst.id} value={inst.id}>
                    {inst.display_name}
                  </option>
                ))}
              </select>
            )}

            <select
              value={lookbackHours}
              onChange={(e) => {
                setLookbackHours(Number(e.target.value));
                setSweepPreview(null);
              }}
              aria-label="Janela de busca de tickets ociosos"
              className="min-h-[40px] rounded-xl border border-slate-200 dark:border-white/10 bg-white dark:bg-[#202c33] px-3 py-2 text-xs font-bold text-slate-800 dark:text-slate-100 focus:outline-none"
            >
              <option value={24}>Últimas 24h</option>
              <option value={72}>Últimas 72h</option>
              <option value={168}>Últimos 7 dias</option>
              <option value={720}>Últimos 30 dias</option>
            </select>

            <button
              type="button"
              disabled={isCheckingSweep || isExecutingSweep}
              onClick={handleCheckEligibleTickets}
              className="inline-flex min-h-[42px] items-center justify-center gap-2 rounded-2xl border border-violet-500/40 bg-white dark:bg-[#202c33] px-4 py-2 text-xs font-extrabold text-violet-700 dark:text-violet-300 shadow-sm transition-all hover:bg-violet-500/10 active:scale-95 disabled:opacity-50"
            >
              {isCheckingSweep ? (
                <Loader2 size={14} className="animate-spin" />
              ) : (
                <Search size={14} />
              )}
              <span>🔍 Verificar Tickets Elegíveis</span>
            </button>

            {sweepPreview && sweepPreview.eligibleCount > 0 && (
              <button
                type="button"
                disabled={isExecutingSweep || isCheckingSweep}
                onClick={handleResolveEligibleNow}
                className="inline-flex min-h-[42px] items-center justify-center gap-2 rounded-2xl bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 px-4 py-2 text-xs font-extrabold text-white shadow-md shadow-emerald-500/25 transition-all active:scale-95 disabled:opacity-50"
              >
                {isExecutingSweep ? (
                  <Loader2 size={14} className="animate-spin" />
                ) : (
                  <Trash2 size={14} />
                )}
                <span>🧹 Resolver {sweepPreview.eligibleCount} Ticket(s) Agora</span>
              </button>
            )}
          </div>
        </div>

        {sweepError && (
          <div className="mt-3 rounded-2xl border border-amber-500/30 bg-amber-500/10 px-3.5 py-2.5 text-xs font-semibold text-amber-800 dark:text-amber-200 flex items-center gap-2">
            <AlertTriangle size={15} className="shrink-0" />
            <span>{sweepError}</span>
          </div>
        )}

        {sweepPreview && (
          <div className="mt-4 rounded-2xl border border-slate-200/80 dark:border-white/10 bg-white/90 dark:bg-[#111b21]/85 p-3.5 animate-in fade-in duration-150">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-slate-200/70 dark:border-white/10">
              <span className="text-xs font-extrabold text-slate-800 dark:text-slate-100">
                {sweepPreview.eligibleCount > 0
                  ? `${sweepPreview.eligibleCount} conversa(s) elegível(is) encontrada(s) (de ${sweepPreview.scannedCount} analisadas)`
                  : `✨ Tela Clean 100%! Nenhuma conversa pendente elegível (de ${sweepPreview.scannedCount} analisadas)`}
              </span>
              <span className="text-[11px] font-semibold text-emerald-600 dark:text-emerald-400">
                8 Travas de Segurança Verificadas
              </span>
            </div>

            {sweepPreview.items.length > 0 ? (
              <div className="mt-2.5 max-h-52 overflow-y-auto space-y-1.5 pr-1 styled-scrollbar">
                {sweepPreview.items.map((item) => {
                  const instLabel = item.instanceId
                    ? inboxNameById.get(item.instanceId)
                    : null;
                  return (
                    <div
                      key={item.conversationId || `${item.contactId}_${item.idleMinutes}`}
                      className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1.5 rounded-xl border border-slate-200/60 dark:border-white/5 bg-slate-50/80 dark:bg-[#202c33]/80 px-3 py-2 text-xs"
                    >
                      <div className="flex flex-wrap items-center gap-2 min-w-0">
                        <span className="font-extrabold text-slate-900 dark:text-white truncate">
                          {item.contactName}
                        </span>
                        <span className="text-slate-500 dark:text-[#8696a0]">
                          • {item.idleMinutes}m sem retorno
                        </span>
                        {instLabel && (
                          <span className="rounded-md bg-slate-200/80 dark:bg-white/10 px-1.5 py-0.5 text-[10px] font-bold text-slate-700 dark:text-slate-300">
                            {instLabel}
                          </span>
                        )}
                      </div>
                      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-[10px] font-extrabold text-emerald-700 dark:text-emerald-300 shrink-0 self-start sm:self-center">
                        <Sliders size={10} />
                        {item.reasonLabel}
                      </span>
                    </div>
                  );
                })}
              </div>
            ) : (
              <p className="mt-2 text-xs text-slate-500 dark:text-[#8696a0]">
                Todos os tickets abertos restantes (se houver) estão protegidos pelas travas ativas ou aguardando nossa resposta.
              </p>
            )}
          </div>
        )}
      </div>

      {/* FOOTER ACTION BAR FOR MODAL MODE */}
      {mode === 'modal' && (
        <div className="flex items-center justify-end gap-2.5 pt-1">
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              className="min-h-[42px] rounded-2xl border border-slate-200 dark:border-white/10 bg-white dark:bg-[#202c33] px-4 py-2 text-xs font-bold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#2a3942] transition-all active:scale-95"
            >
              Fechar
            </button>
          )}
          <button
            type="button"
            disabled={isSaving}
            onClick={async () => {
              const saved = await persistCurrentConfig(false);
              if (saved && onClose) {
                onClose();
              }
            }}
            className="inline-flex min-h-[42px] items-center gap-2 rounded-2xl bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 px-5 py-2 text-xs font-extrabold text-white shadow-md shadow-emerald-500/20 transition-all active:scale-95 disabled:opacity-50"
          >
            {isSaving ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}
            <span>Salvar e Aplicar</span>
          </button>
        </div>
      )}
    </div>
  );
};

export default TicketAutoResolveConfigPanel;
