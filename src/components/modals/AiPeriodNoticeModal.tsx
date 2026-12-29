import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  Bot,
  CalendarClock,
  CheckCircle2,
  Clock,
  Loader2,
  MessageSquareText,
  PowerOff,
  RotateCcw,
  Save,
  ShieldAlert,
  Sparkles,
  X
} from 'lucide-react';
import { cn } from '../../lib/utils';
import { useChatStore } from '../../store/chatStore';
import { persistCompanySettingsPatch } from '../../telemetry/supabaseGuard';
import {
  AI_PERIOD_NOTICE_PRESETS,
  AI_PERIOD_NOTICE_PRESET_LIST,
  addDaysToSaoPauloIso,
  buildPresetPeriodNoticeDraft,
  evaluateAiPeriodNotice,
  formatPeriodNoticeReturnLabel,
  isoToSaoPauloDatetimeLocalInput,
  isPresetStarterMessage,
  isPresetStarterTitle,
  normalizeAiPeriodNoticeConfig,
  nowAsSaoPauloIso,
  resolveNextJanuaryFourthIso,
  saoPauloDatetimeLocalInputToIso,
  validateAiPeriodNoticeConfig,
  type AiPeriodNoticeConfig,
  type AiPeriodNoticePreset
} from '../../utils/aiPeriodNotice';

export interface AiPeriodNoticeModalProps {
  isOpen: boolean;
  onClose: () => void;
  tenantId?: string | null;
  fallbackSettings?: Record<string, any> | null;
  onSaved?: (confirmedSettings: Record<string, any>, savedNotice: AiPeriodNoticeConfig) => void;
}

function dispatchToast(
  message: string,
  type: 'success' | 'info' | 'warning' | 'error' = 'info',
  duration = 4500
) {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent('toast', { detail: { message, type, duration } }));
}

function safeReadWebStorage(key: string): string {
  if (typeof window === 'undefined') return '';
  try {
    const val = window.localStorage?.getItem(key) || window.sessionStorage?.getItem(key) || '';
    return typeof val === 'string' ? val.trim() : '';
  } catch {
    return '';
  }
}

function resolveCurrentOperatorLabel(): string {
  const rawName =
    safeReadWebStorage('current_user_name') ||
    safeReadWebStorage('current_user_email') ||
    'Operador';
  return rawName || 'Operador';
}

export const AiPeriodNoticeModal: React.FC<AiPeriodNoticeModalProps> = ({
  isOpen,
  onClose,
  tenantId: propTenantId,
  fallbackSettings = null,
  onSaved
}) => {
  const tenantInfo = useChatStore((state) => state.tenantInfo);
  const resolvedTenantId = useMemo(() => {
    const candidate =
      propTenantId ||
      tenantInfo?.id ||
      safeReadWebStorage('current_tenant_id');
    return typeof candidate === 'string' ? candidate.trim() : '';
  }, [propTenantId, tenantInfo?.id]);

  const rawSavedNotice =
    tenantInfo?.settings?.ai_period_notice ?? fallbackSettings?.ai_period_notice ?? null;

  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [draft, setDraft] = useState<AiPeriodNoticeConfig>(() =>
    buildPresetPeriodNoticeDraft('recesso', { enabled: true }, Date.now())
  );
  const [hasCustomDates, setHasCustomDates] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [isDeactivating, setIsDeactivating] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  // Live 15s clock tick while open so status banners & validation remain exact
  useEffect(() => {
    if (!isOpen) return;
    setNowMs(Date.now());
    const interval = window.setInterval(() => {
      setNowMs(Date.now());
    }, 15_000);
    return () => window.clearInterval(interval);
  }, [isOpen]);

  // Hydrate draft whenever modal opens
  useEffect(() => {
    if (!isOpen) return;
    const currentNow = Date.now();
    setNowMs(currentNow);
    setSubmitError(null);

    const hasExistingSaved =
      rawSavedNotice &&
      typeof rawSavedNotice === 'object' &&
      !Array.isArray(rawSavedNotice) &&
      Boolean(
        (typeof (rawSavedNotice as any).message === 'string' &&
          (rawSavedNotice as any).message.trim()) ||
          (typeof (rawSavedNotice as any).end_at === 'string' &&
            (rawSavedNotice as any).end_at.trim())
      );

    if (hasExistingSaved) {
      const normalized = normalizeAiPeriodNoticeConfig(rawSavedNotice);
      const presetMeta = AI_PERIOD_NOTICE_PRESETS[normalized.preset];
      const endEpoch = normalized.end_at ? Date.parse(normalized.end_at) : NaN;
      const isExpiredOrMissingEnd = !Number.isFinite(endEpoch) || endEpoch <= currentNow;

      setDraft({
        ...normalized,
        title: normalized.title || presetMeta.defaultTitle,
        start_at:
          normalized.start_at && !isExpiredOrMissingEnd
            ? normalized.start_at
            : nowAsSaoPauloIso(currentNow),
        end_at:
          normalized.end_at && !isExpiredOrMissingEnd
            ? normalized.end_at
            : presetMeta.suggestEndAt(currentNow),
        message: normalized.message || presetMeta.defaultMessage
      });
      setHasCustomDates(!isExpiredOrMissingEnd && Boolean(normalized.end_at));
    } else {
      setDraft(buildPresetPeriodNoticeDraft('recesso', { enabled: true }, currentNow));
      setHasCustomDates(false);
    }
    // Only re-initialize when opening the modal
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen]);

  // Escape key closes modal safely
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isSaving && !isDeactivating) {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, isSaving, isDeactivating, onClose]);

  const savedEval = useMemo(
    () => evaluateAiPeriodNotice(rawSavedNotice, nowMs),
    [rawSavedNotice, nowMs]
  );

  const draftEval = useMemo(() => evaluateAiPeriodNotice(draft, nowMs), [draft, nowMs]);

  const liveValidation = useMemo(
    () => validateAiPeriodNoticeConfig(draft, nowMs),
    [draft, nowMs]
  );

  if (!isOpen) return null;

  const activePresetMeta = AI_PERIOD_NOTICE_PRESETS[draft.preset] || AI_PERIOD_NOTICE_PRESETS.recesso;
  const safeDraftTitle = typeof draft.title === 'string' ? draft.title : '';
  const safeDraftMessage = typeof draft.message === 'string' ? draft.message : '';

  const handleSelectPreset = (presetId: AiPeriodNoticePreset) => {
    const currentNow = Date.now();
    const meta = AI_PERIOD_NOTICE_PRESETS[presetId];
    setSubmitError(null);

    setDraft((prev) => {
      const shouldReplaceTitle = isPresetStarterTitle(prev.title) || prev.preset !== presetId;
      const shouldReplaceMessage =
        isPresetStarterMessage(prev.message) ||
        (presetId !== 'personalizado' && isPresetStarterMessage(prev.message));

      const currentEndMs = prev.end_at ? Date.parse(prev.end_at) : NaN;
      const shouldSuggestDates =
        !hasCustomDates || !Number.isFinite(currentEndMs) || currentEndMs <= currentNow;

      return {
        ...prev,
        preset: presetId,
        title: shouldReplaceTitle ? meta.defaultTitle : prev.title,
        start_at: shouldSuggestDates ? nowAsSaoPauloIso(currentNow) : prev.start_at,
        end_at: shouldSuggestDates ? meta.suggestEndAt(currentNow) : prev.end_at,
        message: shouldReplaceMessage ? meta.defaultMessage : prev.message
      };
    });
  };

  const applyEffectiveSettingsToStore = (
    confirmedSettings: Record<string, any>,
    payload: AiPeriodNoticeConfig,
    previousNotice: unknown
  ) => {
    useChatStore.setState((state) => {
      if (!state.tenantInfo || state.tenantInfo.id !== resolvedTenantId) return state;
      return {
        tenantInfo: {
          ...state.tenantInfo,
          settings: confirmedSettings
        }
      };
    });

    try {
      useChatStore
        .getState()
        .logOperation?.(
          'UPDATE',
          'companies',
          resolvedTenantId,
          { ai_period_notice: previousNotice ?? null },
          { ai_period_notice: payload }
        )
        ?.catch?.(() => {});
    } catch {
      // non-blocking audit log
    }

    if (typeof window !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent('ai-period-notice-updated', {
          detail: {
            tenantId: resolvedTenantId,
            settings: confirmedSettings,
            notice: payload
          }
        })
      );
    }

    onSaved?.(confirmedSettings, payload);
  };

  const handleSave = async () => {
    const saveNowMs = Date.now();
    setNowMs(saveNowMs);
    setSubmitError(null);

    if (!resolvedTenantId) {
      const errMsg = 'Empresa ativa não identificada. Atualize a página e tente novamente.';
      setSubmitError(errMsg);
      dispatchToast(errMsg, 'error');
      return;
    }

    const check = validateAiPeriodNoticeConfig(draft, saveNowMs);
    if (!check.valid) {
      const errMsg = check.error || 'Verifique os campos obrigatórios antes de salvar.';
      setSubmitError(errMsg);
      dispatchToast(errMsg, 'warning');
      return;
    }

    const cleanTitle =
      typeof draft.title === 'string' && draft.title.trim()
        ? draft.title.trim()
        : activePresetMeta.defaultTitle;
    const cleanMessage = typeof draft.message === 'string' ? draft.message.trim() : '';
    const operator = resolveCurrentOperatorLabel();

    const payload: AiPeriodNoticeConfig = {
      enabled: Boolean(draft.enabled),
      preset: draft.preset,
      title: cleanTitle,
      start_at: saoPauloDatetimeLocalInputToIso(draft.start_at),
      end_at: saoPauloDatetimeLocalInputToIso(draft.end_at),
      message: cleanMessage,
      block_orders: Boolean(draft.block_orders),
      keep_contextual_ai: Boolean(draft.keep_contextual_ai),
      updated_by: operator,
      updated_at: new Date(saveNowMs).toISOString(),
      auto_unpaused_at: null
    };

    setIsSaving(true);
    try {
      const baseSettings =
        tenantInfo?.settings && typeof tenantInfo.settings === 'object'
          ? tenantInfo.settings
          : fallbackSettings;

      const { settings: confirmedSettings } = await persistCompanySettingsPatch(
        resolvedTenantId,
        { ai_period_notice: payload },
        baseSettings
      );

      applyEffectiveSettingsToStore(confirmedSettings, payload, rawSavedNotice);

      const postEval = evaluateAiPeriodNotice(payload, saveNowMs);
      if (postEval.status === 'active') {
        dispatchToast(
          `🏖️ Recado "${payload.title}" ativado! Despausa automática em ${postEval.returnLabel}.`,
          'success'
        );
      } else if (postEval.status === 'scheduled') {
        dispatchToast(
          `🗓️ Recado "${payload.title}" agendado (${postEval.startShortLabel} → ${postEval.endShortLabel}).`,
          'success'
        );
      } else {
        dispatchToast('Configuração de Recado por Período salva (desativado).', 'info');
      }

      onClose();
    } catch (err: any) {
      const errMsg =
        (typeof err?.message === 'string' && err.message.trim()) ||
        'Falha ao gravar configuração em companies.settings.';
      setSubmitError(errMsg);
      dispatchToast(errMsg, 'error');
    } finally {
      setIsSaving(false);
    }
  };

  const handleDeactivateNow = async () => {
    if (!resolvedTenantId || isDeactivating || isSaving) return;
    setSubmitError(null);
    setIsDeactivating(true);

    try {
      const nowIso = new Date().toISOString();
      const operator = resolveCurrentOperatorLabel();
      const baseNotice = normalizeAiPeriodNoticeConfig(rawSavedNotice ?? draft);

      const payload: AiPeriodNoticeConfig = {
        ...baseNotice,
        enabled: false,
        updated_by: operator,
        updated_at: nowIso,
        auto_unpaused_at: null
      };

      const baseSettings =
        tenantInfo?.settings && typeof tenantInfo.settings === 'object'
          ? tenantInfo.settings
          : fallbackSettings;

      const { settings: confirmedSettings } = await persistCompanySettingsPatch(
        resolvedTenantId,
        { ai_period_notice: payload },
        baseSettings
      );

      applyEffectiveSettingsToStore(confirmedSettings, payload, rawSavedNotice);
      dispatchToast(
        '✅ Recado por período desativado! Atendimento normal e pedidos liberados imediatamente.',
        'success'
      );
      onClose();
    } catch (err: any) {
      const errMsg =
        (typeof err?.message === 'string' && err.message.trim()) ||
        'Falha ao desativar recado por período.';
      setSubmitError(errMsg);
      dispatchToast(errMsg, 'error');
    } finally {
      setIsDeactivating(false);
    }
  };

  const autoUnpausedLabel = savedEval.config.auto_unpaused_at
    ? formatPeriodNoticeReturnLabel(savedEval.config.auto_unpaused_at)
    : savedEval.status === 'expired'
      ? savedEval.returnLabel
      : '';

  const showQuickDeactivateBtn =
    savedEval.status === 'active' || savedEval.status === 'scheduled';

  const modalNode = (
    <div
      className="fixed inset-0 z-[130] flex items-end sm:items-center justify-center bg-black/60 backdrop-blur-sm p-0 sm:p-4 animate-in fade-in duration-150 overflow-x-hidden"
      onClick={() => {
        if (!isSaving && !isDeactivating) onClose();
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="relative flex max-h-[94dvh] sm:max-h-[90vh] w-full max-w-3xl flex-col overflow-hidden rounded-t-[28px] sm:rounded-3xl border border-slate-200/90 dark:border-white/10 bg-[#f4f6f9]/95 dark:bg-[#111b21]/95 backdrop-blur-2xl shadow-[0_24px_70px_rgba(0,0,0,0.48)] animate-in slide-in-from-bottom-4 sm:zoom-in-95 duration-200"
      >
        {/* Mobile Pull Handle */}
        <div className="sm:hidden pt-2.5 pb-1 bg-white/90 dark:bg-[#202c33]/95 flex justify-center shrink-0">
          <div className="w-11 h-1.5 rounded-full bg-slate-300 dark:bg-white/20" />
        </div>

        {/* Header */}
        <div className="flex items-center justify-between gap-3 border-b border-slate-200/80 dark:border-white/10 bg-white/90 dark:bg-[#202c33]/95 px-4 sm:px-6 py-3.5 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-amber-500/20 via-orange-500/15 to-violet-500/20 text-amber-600 dark:text-amber-400 border border-amber-500/30 shadow-sm">
              <CalendarClock size={20} />
            </div>
            <div className="min-w-0">
              <h2 className="text-sm sm:text-base font-extrabold text-slate-900 dark:text-white tracking-tight truncate">
                Recado / Pausa Programada por Período da IA
              </h2>
              <p className="text-[11px] text-slate-600 dark:text-[#aebac1] truncate">
                Programe recessos, férias ou feriados com IA conversando naturalmente e despausa automática
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            disabled={isSaving || isDeactivating}
            aria-label="Fechar modal"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-slate-200/80 dark:bg-white/10 text-slate-700 dark:text-slate-200 hover:bg-slate-300 dark:hover:bg-white/20 transition-all active:scale-95 cursor-pointer disabled:opacity-50"
          >
            <X size={18} />
          </button>
        </div>

        {/* Live Status Header Banner */}
        <div className="px-4 sm:px-6 pt-3.5 shrink-0">
          {savedEval.status === 'active' ? (
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 rounded-2xl border border-amber-500/35 bg-gradient-to-r from-amber-500/15 via-emerald-500/10 to-amber-500/10 dark:from-amber-500/20 dark:via-emerald-500/15 dark:to-amber-500/10 px-3.5 py-2.5 shadow-sm">
              <div className="flex flex-wrap items-center gap-2 min-w-0">
                <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-600 dark:bg-emerald-500 px-2.5 py-0.5 text-[10px] font-black uppercase tracking-wider text-white shadow-sm shrink-0">
                  <span className="h-1.5 w-1.5 rounded-full bg-white animate-pulse" />
                  ATIVO AGORA
                </span>
                <span className="text-xs sm:text-[13px] font-bold text-slate-900 dark:text-amber-100 leading-snug">
                  🏖️ Ativo agora • Despausa automática em {savedEval.returnLabel}
                </span>
              </div>
              {savedEval.config.title && (
                <span className="text-[11px] font-semibold text-amber-800 dark:text-amber-300 shrink-0">
                  {savedEval.config.title}
                </span>
              )}
            </div>
          ) : savedEval.status === 'scheduled' ? (
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 rounded-2xl border border-indigo-500/35 bg-indigo-500/10 dark:bg-indigo-500/15 px-3.5 py-2.5 shadow-sm">
              <div className="flex flex-wrap items-center gap-2 min-w-0">
                <span className="inline-flex items-center gap-1.5 rounded-full bg-indigo-600 dark:bg-indigo-500 px-2.5 py-0.5 text-[10px] font-black uppercase tracking-wider text-white shadow-sm shrink-0">
                  <Clock size={10} />
                  AGENDADO
                </span>
                <span className="text-xs sm:text-[13px] font-bold text-indigo-950 dark:text-indigo-100 leading-snug">
                  🗓️ Agendado para iniciar em {savedEval.startShortLabel} e encerrar em{' '}
                  {savedEval.endShortLabel}
                </span>
              </div>
            </div>
          ) : (
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 rounded-2xl border border-slate-300/80 dark:border-white/10 bg-white/80 dark:bg-[#182229]/90 px-3.5 py-2.5">
              <div className="flex flex-wrap items-center gap-2 min-w-0">
                <span className="inline-flex items-center gap-1.5 rounded-full bg-slate-200 dark:bg-white/10 px-2.5 py-0.5 text-[10px] font-black uppercase tracking-wider text-slate-700 dark:text-slate-300 shrink-0">
                  DESATIVADO
                </span>
                <span className="text-xs font-semibold text-slate-700 dark:text-[#aebac1] leading-snug">
                  {autoUnpausedLabel
                    ? `✅ Encerrado automaticamente em ${autoUnpausedLabel}`
                    : 'Nenhum recado de período ativo • Atendimento e pedidos operando normalmente'}
                </span>
              </div>
            </div>
          )}
        </div>

        {/* Scrollable Form Body */}
        <div className="flex-1 overflow-y-auto overflow-x-hidden px-4 sm:px-6 py-4 space-y-4 styled-scrollbar">
          {/* 1. Master Enable Toggle */}
          <div
            className={cn(
              'flex items-center justify-between gap-3 rounded-2xl border p-3.5 sm:p-4 transition-all',
              draft.enabled
                ? 'border-emerald-500/40 bg-white dark:bg-[#182229] shadow-sm ring-1 ring-emerald-500/15'
                : 'border-slate-200/90 dark:border-white/10 bg-white/75 dark:bg-[#182229]/70'
            )}
          >
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <span className="text-sm font-extrabold text-slate-900 dark:text-white">
                  Ativar Recado / Pausa por Período
                </span>
                {draft.enabled && (
                  <span className="rounded-full bg-emerald-500/15 border border-emerald-500/30 px-2 py-0.5 text-[10px] font-extrabold text-emerald-700 dark:text-emerald-300">
                    {draftEval.status === 'scheduled' ? 'Programado' : 'Ligado'}
                  </span>
                )}
              </div>
              <p className="text-xs text-slate-600 dark:text-[#aebac1] mt-0.5 leading-relaxed">
                Ao atingir a data e hora de término, o sistema encerra o recesso sozinho e retoma o fluxo normal de pedidos automaticamente.
              </p>
            </div>

            <button
              type="button"
              role="switch"
              aria-checked={draft.enabled}
              aria-label="Ativar Recado / Pausa por Período"
              onClick={() => {
                setSubmitError(null);
                setDraft((prev) => ({ ...prev, enabled: !prev.enabled }));
              }}
              className={cn(
                'relative inline-flex h-7 w-12 shrink-0 cursor-pointer items-center rounded-full transition-colors duration-200 focus:outline-none focus:ring-2 focus:ring-emerald-500/40 active:scale-95',
                draft.enabled ? 'bg-emerald-600 dark:bg-[#00a884]' : 'bg-slate-300 dark:bg-[#3b4a54]'
              )}
            >
              <span
                className={cn(
                  'inline-block h-5 w-5 transform rounded-full bg-white shadow-md transition-transform duration-200',
                  draft.enabled ? 'translate-x-6' : 'translate-x-1'
                )}
              />
            </button>
          </div>

          {/* 2. 1-Click Preset Chips */}
          <div className="space-y-2">
            <label className="block text-[11px] font-black uppercase tracking-wider text-slate-600 dark:text-slate-400">
              Modelos Rápidos em 1 Clique
            </label>
            <div className="flex flex-wrap gap-2">
              {AI_PERIOD_NOTICE_PRESET_LIST.map((preset) => {
                const isSelected = draft.preset === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => handleSelectPreset(preset.id)}
                    className={cn(
                      'inline-flex items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-bold transition-all active:scale-95 cursor-pointer min-h-[38px]',
                      isSelected
                        ? 'border-amber-500/60 bg-amber-500/15 dark:bg-amber-500/20 text-amber-900 dark:text-amber-200 shadow-sm ring-2 ring-amber-500/20'
                        : 'border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#182229] text-slate-700 dark:text-slate-200 hover:border-amber-500/40 hover:bg-amber-500/5'
                    )}
                  >
                    <span className="text-sm leading-none">{preset.emoji}</span>
                    <span>{preset.chipLabel}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* 3. Título do Período */}
          <div className="rounded-2xl border border-slate-200/90 dark:border-white/10 bg-white dark:bg-[#182229] p-3.5 sm:p-4 space-y-2">
            <label
              htmlFor="ai-period-notice-title"
              className="block text-xs font-extrabold text-slate-800 dark:text-slate-100"
            >
              Título do Período
            </label>
            <input
              id="ai-period-notice-title"
              type="text"
              value={safeDraftTitle}
              onChange={(e) => {
                const val = e.target.value;
                setDraft((prev) => ({ ...prev, title: val }));
              }}
              placeholder="Ex: Recesso de Fim de Ano"
              maxLength={80}
              className="w-full rounded-xl border border-slate-300 dark:border-[#2a3942] bg-slate-50 dark:bg-[#111b21] px-3.5 py-2.5 text-sm font-semibold text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 transition-all"
            />
          </div>

          {/* 4. Início & Fim do Período (America/Sao_Paulo -03:00) */}
          <div className="rounded-2xl border border-slate-200/90 dark:border-white/10 bg-white dark:bg-[#182229] p-3.5 sm:p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-extrabold text-slate-800 dark:text-slate-100 flex items-center gap-1.5">
                <CalendarClock size={15} className="text-amber-500 shrink-0" />
                Janela do Período & Despausa Automática
              </span>
              <span className="text-[10px] font-bold text-slate-500 dark:text-slate-400 bg-slate-100 dark:bg-[#111b21] px-2 py-0.5 rounded-full border border-slate-200 dark:border-[#2a3942]">
                Horário de Brasília (GMT-3)
              </span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
              {/* Início do Período */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <label
                    htmlFor="ai-period-notice-start"
                    className="text-xs font-bold text-slate-700 dark:text-slate-200"
                  >
                    Início do Período
                  </label>
                  <button
                    type="button"
                    onClick={() => {
                      setHasCustomDates(true);
                      setSubmitError(null);
                      setDraft((prev) => ({ ...prev, start_at: nowAsSaoPauloIso(Date.now()) }));
                    }}
                    className="rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/30 px-2 py-0.5 text-[10px] font-extrabold text-emerald-700 dark:text-emerald-300 transition-colors active:scale-95 cursor-pointer"
                  >
                    Agora
                  </button>
                </div>
                <input
                  id="ai-period-notice-start"
                  type="datetime-local"
                  value={isoToSaoPauloDatetimeLocalInput(draft.start_at)}
                  onChange={(e) => {
                    const nextIso = saoPauloDatetimeLocalInputToIso(e.target.value);
                    setHasCustomDates(true);
                    setSubmitError(null);
                    setDraft((prev) => ({ ...prev, start_at: nextIso }));
                  }}
                  className="w-full rounded-xl border border-slate-300 dark:border-[#2a3942] bg-slate-50 dark:bg-[#111b21] px-3 py-2.5 text-sm font-semibold text-slate-900 dark:text-white [color-scheme:light] dark:[color-scheme:dark] focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 transition-all"
                />
              </div>

              {/* Fim do Período / Despausa Automática */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <label
                    htmlFor="ai-period-notice-end"
                    className="text-xs font-bold text-slate-700 dark:text-slate-200"
                  >
                    Fim / Despausa Automática
                  </label>
                </div>
                <input
                  id="ai-period-notice-end"
                  type="datetime-local"
                  value={isoToSaoPauloDatetimeLocalInput(draft.end_at)}
                  onChange={(e) => {
                    const nextIso = saoPauloDatetimeLocalInputToIso(e.target.value);
                    setHasCustomDates(true);
                    setSubmitError(null);
                    setDraft((prev) => ({ ...prev, end_at: nextIso }));
                  }}
                  className="w-full rounded-xl border border-slate-300 dark:border-[#2a3942] bg-slate-50 dark:bg-[#111b21] px-3 py-2.5 text-sm font-semibold text-slate-900 dark:text-white [color-scheme:light] dark:[color-scheme:dark] focus:border-amber-500 focus:outline-none focus:ring-2 focus:ring-amber-500/20 transition-all"
                />
                {/* Quick End Date Chips */}
                <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                  <button
                    type="button"
                    onClick={() => {
                      setHasCustomDates(true);
                      setSubmitError(null);
                      setDraft((prev) => ({
                        ...prev,
                        end_at: resolveNextJanuaryFourthIso(11, 0, Date.now())
                      }));
                    }}
                    className="rounded-lg bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/30 px-2 py-1 text-[10px] font-extrabold text-amber-800 dark:text-amber-300 transition-colors active:scale-95 cursor-pointer"
                  >
                    04/01 às 11:00
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setHasCustomDates(true);
                      setSubmitError(null);
                      setDraft((prev) => ({
                        ...prev,
                        end_at: resolveNextJanuaryFourthIso(18, 0, Date.now())
                      }));
                    }}
                    className="rounded-lg bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/30 px-2 py-1 text-[10px] font-extrabold text-amber-800 dark:text-amber-300 transition-colors active:scale-95 cursor-pointer"
                  >
                    04/01 às 18:00
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const currentNow = Date.now();
                      setHasCustomDates(true);
                      setSubmitError(null);
                      setDraft((prev) => {
                        const curEndMs = prev.end_at ? Date.parse(prev.end_at) : NaN;
                        const base =
                          Number.isFinite(curEndMs) && curEndMs > currentNow
                            ? prev.end_at
                            : prev.start_at || nowAsSaoPauloIso(currentNow);
                        return {
                          ...prev,
                          end_at: addDaysToSaoPauloIso(base, 1, currentNow)
                        };
                      });
                    }}
                    className="rounded-lg bg-slate-200/80 dark:bg-[#111b21] hover:bg-slate-300/80 dark:hover:bg-[#2a3942] border border-slate-300 dark:border-[#2a3942] px-2 py-1 text-[10px] font-bold text-slate-700 dark:text-slate-200 transition-colors active:scale-95 cursor-pointer"
                  >
                    +1 Dia
                  </button>
                </div>
              </div>
            </div>
          </div>

          {/* 5. Mensagem / Recado para os Clientes + Live Preview */}
          <div className="rounded-2xl border border-slate-200/90 dark:border-white/10 bg-white dark:bg-[#182229] p-3.5 sm:p-4 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label
                htmlFor="ai-period-notice-message"
                className="text-xs font-extrabold text-slate-800 dark:text-slate-100 flex items-center gap-1.5"
              >
                <MessageSquareText size={15} className="text-emerald-600 dark:text-emerald-400 shrink-0" />
                Mensagem / Recado para os Clientes
              </label>

              <div className="flex items-center gap-2">
                {safeDraftMessage.trim() !== activePresetMeta.defaultMessage.trim() && (
                  <button
                    type="button"
                    onClick={() =>
                      setDraft((prev) => ({
                        ...prev,
                        message: activePresetMeta.defaultMessage
                      }))
                    }
                    className="inline-flex items-center gap-1 rounded-lg bg-slate-100 dark:bg-[#111b21] hover:bg-slate-200 dark:hover:bg-[#2a3942] border border-slate-200 dark:border-[#2a3942] px-2 py-0.5 text-[10px] font-bold text-slate-700 dark:text-slate-300 transition-colors cursor-pointer"
                  >
                    <RotateCcw size={10} />
                    Restaurar texto sugerido
                  </button>
                )}
                <span className="text-[10px] font-semibold text-slate-500 dark:text-slate-400">
                  {safeDraftMessage.length}/800 caracteres
                </span>
              </div>
            </div>

            <textarea
              id="ai-period-notice-message"
              rows={4}
              maxLength={800}
              value={safeDraftMessage}
              onChange={(e) => {
                const val = e.target.value;
                setSubmitError(null);
                setDraft((prev) => ({ ...prev, message: val }));
              }}
              placeholder="Digite o aviso de recesso, feriado ou pausa que a IA usará como referência ao conversar com os clientes..."
              className="w-full rounded-xl border border-slate-300 dark:border-[#2a3942] bg-slate-50 dark:bg-[#111b21] p-3 text-sm leading-relaxed text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 transition-all resize-y"
            />

            {/* Live AI Contextual Preview */}
            <div className="rounded-xl border border-emerald-500/25 bg-emerald-500/[0.06] dark:bg-[#111b21]/90 p-3 space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-[10px] font-black uppercase tracking-wider text-emerald-700 dark:text-emerald-400">
                  <Sparkles size={12} />
                  Prévia de Como a IA Usará este Recado
                </span>
                {draft.end_at && (
                  <span className="text-[10px] font-bold text-slate-600 dark:text-slate-400">
                    Retorno: {formatPeriodNoticeReturnLabel(draft.end_at, { includeYear: false })}
                  </span>
                )}
              </div>
              <div className="rounded-xl rounded-tl-sm bg-white dark:bg-[#202c33] border border-slate-200/80 dark:border-white/5 px-3 py-2 text-xs text-slate-800 dark:text-slate-200 shadow-sm leading-relaxed">
                {safeDraftMessage.trim()
                  ? safeDraftMessage.trim()
                  : 'Digite acima a mensagem base para visualizar como o Robô I.A orientará o cliente.'}
              </div>
              <p className="text-[11px] text-slate-600 dark:text-[#aebac1] leading-snug">
                {draft.keep_contextual_ai
                  ? '🧠 A IA usa seu recado como diretriz soberana (sem dizer "abre amanhã" por engano) e segue respondendo dúvidas, áudios e imagens naturalmente sem repetir o texto de forma robótica.'
                  : '📌 A IA priorizará estritamente o aviso do período sem estender o diálogo contextual.'}
              </p>
            </div>
          </div>

          {/* 6. Comportamento Inteligente da IA durante o Período */}
          <div className="rounded-2xl border border-slate-200/90 dark:border-white/10 bg-white dark:bg-[#182229] p-3.5 sm:p-4 space-y-3">
            <div className="text-xs font-extrabold text-slate-800 dark:text-slate-100 flex items-center gap-1.5">
              <Bot size={15} className="text-violet-600 dark:text-violet-400 shrink-0" />
              Comportamento Inteligente da IA durante o Período
            </div>

            {/* Toggle 1: block_orders */}
            <div className="flex items-start justify-between gap-3 rounded-xl border border-slate-200/80 dark:border-[#2a3942] bg-slate-50/80 dark:bg-[#111b21]/80 p-3">
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5">
                  <ShieldAlert size={13} className="text-amber-600 dark:text-amber-400 shrink-0" />
                  <span className="text-xs sm:text-[13px] font-bold text-slate-900 dark:text-white">
                    Bloquear lançamento de novos pedidos durante o período
                  </span>
                </div>
                <p className="text-[11px] text-slate-600 dark:text-[#aebac1] mt-0.5 leading-relaxed">
                  Impede envio de pedidos ao PDV/GastroFood e links Pix até o horário final
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={draft.block_orders}
                aria-label="Bloquear lançamento de novos pedidos durante o período"
                onClick={() =>
                  setDraft((prev) => ({ ...prev, block_orders: !prev.block_orders }))
                }
                className={cn(
                  'relative mt-0.5 inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full transition-colors duration-200 active:scale-95',
                  draft.block_orders ? 'bg-amber-500' : 'bg-slate-300 dark:bg-[#3b4a54]'
                )}
              >
                <span
                  className={cn(
                    'inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform duration-200',
                    draft.block_orders ? 'translate-x-6' : 'translate-x-1'
                  )}
                />
              </button>
            </div>

            {/* Toggle 2: keep_contextual_ai */}
            <div className="flex items-start justify-between gap-3 rounded-xl border border-slate-200/80 dark:border-[#2a3942] bg-slate-50/80 dark:bg-[#111b21]/80 p-3">
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5">
                  <Sparkles size={13} className="text-violet-600 dark:text-violet-400 shrink-0" />
                  <span className="text-xs sm:text-[13px] font-bold text-slate-900 dark:text-white">
                    Manter conversa contextual inteligente com a IA
                  </span>
                </div>
                <p className="text-[11px] text-slate-600 dark:text-[#aebac1] mt-0.5 leading-relaxed">
                  Mesmo avisando sobre o recesso, a IA lê imagens/áudios, entende o contexto, tira dúvidas de cardápio e conversa naturalmente sem repetir o mesmo texto
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={draft.keep_contextual_ai}
                aria-label="Manter conversa contextual inteligente com a IA"
                onClick={() =>
                  setDraft((prev) => ({
                    ...prev,
                    keep_contextual_ai: !prev.keep_contextual_ai
                  }))
                }
                className={cn(
                  'relative mt-0.5 inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full transition-colors duration-200 active:scale-95',
                  draft.keep_contextual_ai
                    ? 'bg-violet-600 dark:bg-violet-500'
                    : 'bg-slate-300 dark:bg-[#3b4a54]'
                )}
              >
                <span
                  className={cn(
                    'inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform duration-200',
                    draft.keep_contextual_ai ? 'translate-x-6' : 'translate-x-1'
                  )}
                />
              </button>
            </div>
          </div>

          {/* Validation / Error Alert */}
          {(submitError || (draft.enabled && !liveValidation.valid)) && (
            <div className="flex items-start gap-2.5 rounded-2xl border border-rose-500/35 bg-rose-500/10 dark:bg-rose-500/15 px-3.5 py-2.5 text-xs font-semibold text-rose-700 dark:text-rose-300">
              <AlertTriangle size={15} className="shrink-0 mt-0.5 text-rose-500" />
              <span>{submitError || liveValidation.error}</span>
            </div>
          )}
        </div>

        {/* Footer Actions */}
        <div className="flex flex-col-reverse sm:flex-row sm:items-center justify-between gap-2.5 border-t border-slate-200/80 dark:border-white/10 bg-white/95 dark:bg-[#202c33]/95 px-4 sm:px-6 py-3.5 shrink-0">
          <div className="flex items-center gap-2">
            {showQuickDeactivateBtn ? (
              <button
                type="button"
                onClick={handleDeactivateNow}
                disabled={isSaving || isDeactivating}
                className="w-full sm:w-auto inline-flex items-center justify-center gap-1.5 rounded-xl border border-rose-500/35 bg-rose-500/10 hover:bg-rose-500/20 px-3.5 py-2.5 text-xs font-extrabold text-rose-700 dark:text-rose-300 transition-all active:scale-95 cursor-pointer disabled:opacity-50 min-h-[42px]"
              >
                {isDeactivating ? (
                  <Loader2 size={14} className="animate-spin" />
                ) : (
                  <PowerOff size={14} />
                )}
                <span>Desativar / Despausar Agora</span>
              </button>
            ) : (
              <span className="hidden sm:inline-flex items-center gap-1 text-[11px] font-medium text-slate-500 dark:text-slate-400">
                <CheckCircle2 size={13} className="text-emerald-500" />
                Despausa automática sem intervenção manual
              </span>
            )}
          </div>

          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              disabled={isSaving || isDeactivating}
              className="flex-1 sm:flex-initial inline-flex items-center justify-center rounded-xl border border-slate-300 dark:border-[#2a3942] bg-slate-100 dark:bg-[#111b21] hover:bg-slate-200 dark:hover:bg-[#2a3942] px-4 py-2.5 text-xs font-bold text-slate-700 dark:text-slate-200 transition-all active:scale-95 cursor-pointer disabled:opacity-50 min-h-[42px]"
            >
              Cancelar
            </button>

            <button
              type="button"
              onClick={handleSave}
              disabled={isSaving || isDeactivating || (draft.enabled && !liveValidation.valid)}
              className="flex-1 sm:flex-initial inline-flex items-center justify-center gap-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 dark:bg-[#00a884] dark:hover:bg-[#008f6f] px-5 py-2.5 text-xs font-extrabold text-white shadow-lg shadow-emerald-500/20 transition-all active:scale-95 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed min-h-[42px]"
            >
              {isSaving ? (
                <>
                  <Loader2 size={14} className="animate-spin" />
                  <span>Salvando...</span>
                </>
              ) : (
                <>
                  <Save size={14} />
                  <span>{draft.enabled ? 'Salvar e Ativar Período' : 'Salvar Configuração'}</span>
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(modalNode, document.body) : modalNode;
};

export default AiPeriodNoticeModal;
