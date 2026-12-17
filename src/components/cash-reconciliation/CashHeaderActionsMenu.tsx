import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Boxes,
  CalendarClock,
  ChevronDown,
  FileText,
  GraduationCap,
  Landmark,
  Loader2,
  MessageCircle,
  PlugZap,
  PlusCircle,
  RefreshCw,
  Settings,
  SlidersHorizontal,
  Trash2,
  X
} from 'lucide-react';
import {
  CASH_HEADER_MENU_SECTIONS,
  CashHeaderMenuItemKey,
  computeHeaderMenuBadgeState,
  resolveCashHeaderMenuItemStates,
  resolvePopoverHorizontalAlign
} from '../../utils/cashHeaderMenuHelper.mjs';

export interface CashHeaderActionsMenuProps {
  viewMode: 'dashboard' | 'workspace' | 'settlements' | 'erp';
  hasReconciliationResult: boolean;
  hasSavedSession: boolean;
  isSaving: boolean;
  isActionLocked: boolean;
  isSyncingC6: boolean;
  isRecalculating: boolean;
  isSendingWhatsapp: boolean;
  isExportingPdf: boolean;
  isDeletingSession: boolean;
  pdvApiEnabled: boolean;
  c6ReadyForOneClick: boolean;
  trainingProgress: { completed: number; total: number };
  agendaSummary: { openCount: number; urgency: 'urgent' | 'active' | 'clear' | string };
  closeSignal?: unknown;
  onOpenPdvApiModal: () => void;
  onTriggerC6Rel: () => void;
  onOpenC6RelSettings: () => void;
  onOpenTraining: () => void;
  onOpenAgenda: () => void;
  onToggleBankSettlements: () => void;
  onToggleErpView: () => void;
  onRecalculate: () => void;
  onSendWhatsapp: () => void;
  onExportPdf: () => void;
  onNewConference: () => void;
  onDeleteSession: () => void;
}

export function CashHeaderActionsMenu({
  viewMode,
  hasReconciliationResult,
  hasSavedSession,
  isSaving,
  isActionLocked,
  isSyncingC6,
  isRecalculating,
  isSendingWhatsapp,
  isExportingPdf,
  isDeletingSession,
  pdvApiEnabled,
  c6ReadyForOneClick,
  trainingProgress,
  agendaSummary,
  closeSignal,
  onOpenPdvApiModal,
  onTriggerC6Rel,
  onOpenC6RelSettings,
  onOpenTraining,
  onOpenAgenda,
  onToggleBankSettlements,
  onToggleErpView,
  onRecalculate,
  onSendWhatsapp,
  onExportPdf,
  onNewConference,
  onDeleteSession
}: CashHeaderActionsMenuProps) {
  const [open, setOpen] = useState(false);
  const [popoverAlign, setPopoverAlign] = useState<'right' | 'left'>('right');
  const containerRef = useRef<HTMLDivElement>(null);

  const isAnyActionBusy = Boolean(
    isSyncingC6 || isRecalculating || isSendingWhatsapp || isExportingPdf || isDeletingSession
  );

  const badgeState = useMemo(
    () =>
      computeHeaderMenuBadgeState({
        agendaOpenCount: agendaSummary?.openCount ?? 0,
        agendaUrgency: agendaSummary?.urgency ?? 'clear',
        activeViewMode: viewMode,
        isBusy: isAnyActionBusy
      }),
    [agendaSummary?.openCount, agendaSummary?.urgency, viewMode, isAnyActionBusy]
  );

  const itemStates = useMemo(
    () =>
      resolveCashHeaderMenuItemStates({
        viewMode,
        hasReconciliationResult,
        hasSavedSession,
        isSaving,
        isActionLocked,
        isSyncingC6,
        isRecalculating,
        isSendingWhatsapp,
        isExportingPdf,
        isDeletingSession,
        pdvApiEnabled,
        c6ReadyForOneClick
      }),
    [
      viewMode,
      hasReconciliationResult,
      hasSavedSession,
      isSaving,
      isActionLocked,
      isSyncingC6,
      isRecalculating,
      isSendingWhatsapp,
      isExportingPdf,
      isDeletingSession,
      pdvApiEnabled,
      c6ReadyForOneClick
    ]
  );

  useEffect(() => {
    setOpen(false);
  }, [closeSignal]);

  useEffect(() => {
    if (!open || typeof document === 'undefined') return;
    const syncPopoverAlign = () => {
      if (typeof window === 'undefined' || !containerRef.current) return;
      const rect = containerRef.current.getBoundingClientRect();
      setPopoverAlign(
        resolvePopoverHorizontalAlign({
          triggerLeft: rect.left,
          triggerRight: rect.right,
          viewportWidth: window.innerWidth,
          popoverWidth: 370,
          margin: 16
        })
      );
    };
    syncPopoverAlign();
    const handlePointerDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    window.addEventListener('resize', syncPopoverAlign);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('resize', syncPopoverAlign);
    };
  }, [open]);

  const handleToggleMenu = () => {
    const next = !open;
    if (next && typeof window !== 'undefined' && containerRef.current) {
      const rect = containerRef.current.getBoundingClientRect();
      setPopoverAlign(
        resolvePopoverHorizontalAlign({
          triggerLeft: rect.left,
          triggerRight: rect.right,
          viewportWidth: window.innerWidth,
          popoverWidth: 370,
          margin: 16
        })
      );
    }
    setOpen(next);
  };

  const runAndClose = (callback: () => void) => {
    setOpen(false);
    callback();
  };

  const triggerClassName = (() => {
    if (badgeState.hasUrgentAgenda) {
      return 'border-amber-500/75 bg-amber-500/15 hover:bg-amber-500/22 text-amber-900 dark:text-amber-200 shadow-sm';
    }
    if (badgeState.isSettlementsActive) {
      return 'border-[#00a884]/70 bg-[#00a884]/15 hover:bg-[#00a884]/22 text-[#007a5f] dark:text-[#00e5a8] shadow-sm';
    }
    if (badgeState.isErpActive) {
      return 'border-amber-500/70 bg-amber-500/15 hover:bg-amber-500/22 text-amber-800 dark:text-amber-200 shadow-sm';
    }
    if (badgeState.hasOpenAgenda) {
      return 'border-cyan-500/55 bg-cyan-500/10 hover:bg-cyan-500/18 text-cyan-800 dark:text-cyan-200 shadow-sm';
    }
    return 'border-slate-200/90 dark:border-[#2a3942] bg-white/85 dark:bg-[#202c33]/85 hover:border-[#00a884] text-slate-700 dark:text-[#e9edef] shadow-sm';
  })();

  const renderMenuItem = (itemKey: CashHeaderMenuItemKey, label: string, description: string) => {
    const state = itemStates[itemKey];
    const isDisabled = Boolean(state?.disabled);

    if (itemKey === 'c6_rel') {
      return (
        <div
          key={itemKey}
          className={`flex items-stretch gap-1.5 rounded-xl border p-1 transition-all ${
            c6ReadyForOneClick
              ? 'border-amber-500/40 bg-amber-500/10 dark:bg-amber-500/10'
              : 'border-slate-200/80 dark:border-[#2a3942] bg-slate-50/75 dark:bg-[#111b21]/60'
          }`}
        >
          <button
            type="button"
            role="menuitem"
            disabled={isDisabled}
            onClick={() => runAndClose(onTriggerC6Rel)}
            title={
              c6ReadyForOneClick
                ? 'Capturar em 1 clique Extrato C6 Bank (OFX 336), PIX, C6 Pay e Chargebacks'
                : 'Configurar e capturar relatórios automáticos do C6 Bank e PayGo EDI'
            }
            className="flex-1 min-w-0 min-h-[46px] sm:min-h-[42px] px-2.5 py-2 rounded-lg text-left flex items-center gap-2.5 hover:bg-amber-500/15 dark:hover:bg-amber-500/15 disabled:opacity-50 disabled:cursor-not-allowed active:scale-[0.98] transition-all"
          >
            <span className="w-8 h-8 rounded-lg bg-amber-500/15 border border-amber-500/30 flex items-center justify-center shrink-0">
              {isSyncingC6 ? (
                <Loader2 size={16} className="animate-spin text-amber-600 dark:text-amber-300" />
              ) : (
                <Landmark
                  size={16}
                  className={c6ReadyForOneClick ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-300'}
                />
              )}
            </span>
            <span className="min-w-0 flex-1">
              <span className="flex items-center gap-1.5">
                <span className="text-xs font-black text-slate-900 dark:text-[#e9edef] truncate">{label}</span>
                {c6ReadyForOneClick && (
                  <span
                    className="w-2 h-2 rounded-full bg-emerald-500 shrink-0"
                    title="Captura 1-clique configurada"
                  />
                )}
              </span>
              <span className="block text-[11px] text-slate-600 dark:text-[#9cb0ba] truncate">
                {state?.disabledReason ||
                  (c6ReadyForOneClick ? 'Captura 1-clique OFX, PIX e C6 Pay' : description)}
              </span>
            </span>
            <span
              className={`px-2 py-0.5 rounded-full text-[10px] font-black shrink-0 ${
                isSyncingC6
                  ? 'bg-amber-500/20 text-amber-800 dark:text-amber-200'
                  : c6ReadyForOneClick
                    ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                    : 'bg-amber-500/20 text-amber-800 dark:text-amber-200'
              }`}
            >
              {state?.statusLabel || (c6ReadyForOneClick ? '1-Clique' : 'Configurar')}
            </span>
          </button>

          <button
            type="button"
            role="menuitem"
            disabled={Boolean(state?.settingsDisabled)}
            onClick={(e) => {
              e.stopPropagation();
              runAndClose(onOpenC6RelSettings);
            }}
            title="Configurar mTLS / EDI PayGo"
            aria-label="Configurar mTLS / EDI PayGo"
            className="min-h-[46px] sm:min-h-[42px] min-w-[44px] px-2.5 rounded-lg border border-amber-500/35 bg-white/90 dark:bg-[#202c33] hover:bg-amber-500/20 text-amber-800 dark:text-amber-200 flex items-center justify-center shrink-0 active:scale-95 transition-all"
          >
            <Settings size={15} />
          </button>
        </div>
      );
    }

    const actionMetaMap: Record<
      Exclude<CashHeaderMenuItemKey, 'c6_rel'>,
      {
        icon: React.ReactNode;
        iconWrapClass: string;
        rowClass: string;
        titleColorClass: string;
        badge: React.ReactNode;
        onClick: () => void;
      }
    > = {
      bank_settlements: {
        icon: (
          <Landmark
            size={16}
            className={viewMode === 'settlements' ? 'text-white' : 'text-[#00a884]'}
          />
        ),
        iconWrapClass:
          viewMode === 'settlements'
            ? 'bg-[#00a884] border-[#00a884]'
            : 'bg-emerald-500/12 border-emerald-500/30',
        rowClass:
          viewMode === 'settlements'
            ? 'border-[#00a884]/50 bg-[#00a884]/12 hover:bg-[#00a884]/18'
            : 'border-transparent hover:border-slate-200/80 dark:hover:border-[#2a3942] hover:bg-slate-100/80 dark:hover:bg-[#23323b]',
        titleColorClass:
          viewMode === 'settlements'
            ? 'text-[#007a5f] dark:text-[#00e5a8]'
            : 'text-slate-900 dark:text-[#e9edef]',
        badge:
          viewMode === 'settlements' ? (
            <span className="px-2 py-0.5 rounded-full bg-[#00a884] text-white text-[10px] font-black shrink-0">
              Ativo na tela
            </span>
          ) : null,
        onClick: onToggleBankSettlements
      },
      erp_management: {
        icon: (
          <Boxes
            size={16}
            className={viewMode === 'erp' ? 'text-white' : 'text-amber-600 dark:text-amber-400'}
          />
        ),
        iconWrapClass:
          viewMode === 'erp'
            ? 'bg-amber-500 border-amber-500'
            : 'bg-amber-500/12 border-amber-500/30',
        rowClass:
          viewMode === 'erp'
            ? 'border-amber-500/50 bg-amber-500/12 hover:bg-amber-500/18'
            : 'border-transparent hover:border-slate-200/80 dark:hover:border-[#2a3942] hover:bg-slate-100/80 dark:hover:bg-[#23323b]',
        titleColorClass:
          viewMode === 'erp'
            ? 'text-amber-800 dark:text-amber-200'
            : 'text-slate-900 dark:text-[#e9edef]',
        badge:
          viewMode === 'erp' ? (
            <span className="px-2 py-0.5 rounded-full bg-amber-500 text-white text-[10px] font-black shrink-0">
              Ativo na tela
            </span>
          ) : null,
        onClick: onToggleErpView
      },
      agenda: {
        icon: (
          <CalendarClock
            size={16}
            className={
              agendaSummary?.urgency === 'urgent'
                ? 'text-rose-600 dark:text-rose-300'
                : agendaSummary?.openCount > 0
                  ? 'text-cyan-600 dark:text-cyan-300'
                  : 'text-slate-500 dark:text-[#9cb0ba]'
            }
          />
        ),
        iconWrapClass:
          agendaSummary?.urgency === 'urgent'
            ? 'bg-rose-500/15 border-rose-500/35'
            : agendaSummary?.openCount > 0
              ? 'bg-cyan-500/15 border-cyan-500/35'
              : 'bg-slate-100 dark:bg-[#24323b] border-slate-200/80 dark:border-[#2a3942]',
        rowClass:
          agendaSummary?.urgency === 'urgent'
            ? 'border-amber-500/45 bg-amber-500/10 hover:bg-amber-500/18'
            : 'border-transparent hover:border-slate-200/80 dark:hover:border-[#2a3942] hover:bg-slate-100/80 dark:hover:bg-[#23323b]',
        titleColorClass: 'text-slate-900 dark:text-[#e9edef]',
        badge:
          agendaSummary?.openCount > 0 ? (
            <span
              className={`px-2 py-0.5 rounded-full text-[10px] font-black tabular-nums shrink-0 ${
                agendaSummary.urgency === 'urgent'
                  ? 'bg-rose-600 text-white animate-pulse'
                  : 'bg-cyan-600 text-white'
              }`}
            >
              {agendaSummary.openCount}
            </span>
          ) : (
            <span className="px-2 py-0.5 rounded-full bg-slate-100 dark:bg-[#24323b] text-slate-600 dark:text-[#aebac1] text-[10px] font-bold shrink-0">
              Em dia
            </span>
          ),
        onClick: onOpenAgenda
      },
      api_pdv: {
        icon: (
          <PlugZap
            size={16}
            className={pdvApiEnabled ? 'text-emerald-600 dark:text-emerald-400' : 'text-slate-500 dark:text-[#9cb0ba]'}
          />
        ),
        iconWrapClass: pdvApiEnabled
          ? 'bg-emerald-500/15 border-emerald-500/30'
          : 'bg-slate-100 dark:bg-[#24323b] border-slate-200/80 dark:border-[#2a3942]',
        rowClass:
          'border-transparent hover:border-slate-200/80 dark:hover:border-[#2a3942] hover:bg-slate-100/80 dark:hover:bg-[#23323b]',
        titleColorClass: 'text-slate-900 dark:text-[#e9edef]',
        badge: (
          <span
            className={`px-2 py-0.5 rounded-full border text-[10px] font-black shrink-0 ${
              pdvApiEnabled
                ? 'border-emerald-500/35 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                : 'border-slate-200 dark:border-[#2a3942] bg-slate-100 dark:bg-[#24323b] text-slate-600 dark:text-[#aebac1]'
            }`}
          >
            {pdvApiEnabled ? 'Ativa' : 'Configurar'}
          </span>
        ),
        onClick: onOpenPdvApiModal
      },
      recalculate: {
        icon: (
          <RefreshCw
            size={16}
            className={`text-cyan-600 dark:text-cyan-300 ${isRecalculating ? 'animate-spin' : ''}`}
          />
        ),
        iconWrapClass: 'bg-cyan-500/12 border-cyan-500/30',
        rowClass:
          'border-transparent hover:border-cyan-500/30 hover:bg-cyan-500/10',
        titleColorClass: 'text-slate-900 dark:text-[#e9edef]',
        badge: isRecalculating ? (
          <span className="px-2 py-0.5 rounded-full bg-cyan-500/15 text-cyan-700 dark:text-cyan-300 text-[10px] font-black shrink-0">
            Rodando...
          </span>
        ) : null,
        onClick: onRecalculate
      },
      whatsapp: {
        icon: isSendingWhatsapp ? (
          <Loader2 size={16} className="animate-spin text-emerald-600 dark:text-emerald-300" />
        ) : (
          <MessageCircle size={16} className="text-emerald-600 dark:text-emerald-400" />
        ),
        iconWrapClass: 'bg-emerald-500/15 border-emerald-500/30',
        rowClass:
          'border-transparent hover:border-emerald-500/30 hover:bg-emerald-500/10',
        titleColorClass: 'text-slate-900 dark:text-[#e9edef]',
        badge: isSendingWhatsapp ? (
          <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 text-[10px] font-black shrink-0">
            Enviando...
          </span>
        ) : null,
        onClick: onSendWhatsapp
      },
      pdf: {
        icon: isExportingPdf ? (
          <Loader2 size={16} className="animate-spin text-indigo-600 dark:text-indigo-300" />
        ) : (
          <FileText size={16} className="text-indigo-600 dark:text-indigo-300" />
        ),
        iconWrapClass: 'bg-indigo-500/12 border-indigo-500/30',
        rowClass:
          'border-transparent hover:border-indigo-500/30 hover:bg-indigo-500/10',
        titleColorClass: 'text-slate-900 dark:text-[#e9edef]',
        badge: isExportingPdf ? (
          <span className="px-2 py-0.5 rounded-full bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 text-[10px] font-black shrink-0">
            Gerando...
          </span>
        ) : null,
        onClick: onExportPdf
      },
      new_conference: {
        icon: <PlusCircle size={16} className="text-[#00a884]" />,
        iconWrapClass: 'bg-[#00a884]/12 border-[#00a884]/30',
        rowClass:
          'border-transparent hover:border-[#00a884]/30 hover:bg-[#00a884]/10',
        titleColorClass: 'text-slate-900 dark:text-[#e9edef]',
        badge: null,
        onClick: onNewConference
      },
      training: {
        icon: <GraduationCap size={16} className="text-amber-600 dark:text-amber-400" />,
        iconWrapClass: 'bg-amber-500/15 border-amber-500/30',
        rowClass:
          'border-transparent hover:border-amber-500/30 hover:bg-amber-500/10',
        titleColorClass: 'text-slate-900 dark:text-[#e9edef]',
        badge: (
          <span className="px-2 py-0.5 rounded-full border border-amber-500/30 bg-amber-500/15 text-amber-800 dark:text-amber-200 text-[10px] font-black tabular-nums shrink-0">
            {trainingProgress.completed}/{trainingProgress.total}
          </span>
        ),
        onClick: onOpenTraining
      },
      delete_session: {
        icon: isDeletingSession ? (
          <Loader2 size={16} className="animate-spin text-rose-600 dark:text-rose-400" />
        ) : (
          <Trash2 size={16} className="text-rose-600 dark:text-rose-400" />
        ),
        iconWrapClass: 'bg-rose-500/12 border-rose-500/30',
        rowClass: isDisabled
          ? 'border-transparent bg-slate-50/40 dark:bg-[#111b21]/30'
          : 'border-rose-500/25 bg-rose-500/5 hover:border-rose-500/45 hover:bg-rose-500/15',
        titleColorClass: isDisabled
          ? 'text-slate-500 dark:text-[#8696a0]'
          : 'text-rose-700 dark:text-rose-300',
        badge: null,
        onClick: onDeleteSession
      }
    };

    const meta = actionMetaMap[itemKey];

    return (
      <React.Fragment key={itemKey}>
        {itemKey === 'delete_session' && (
          <div className="my-1 border-t border-slate-200/80 dark:border-[#2a3942]" role="separator" />
        )}
        <button
          type="button"
          role="menuitem"
          disabled={isDisabled}
          onClick={() => runAndClose(meta.onClick)}
          title={state?.disabledReason || description}
          className={`w-full min-h-[46px] sm:min-h-[42px] px-2.5 py-2 rounded-xl border text-left flex items-center gap-2.5 transition-all active:scale-[0.98] disabled:opacity-50 disabled:cursor-not-allowed disabled:active:scale-100 ${meta.rowClass}`}
        >
          <span className={`w-8 h-8 rounded-lg border flex items-center justify-center shrink-0 ${meta.iconWrapClass}`}>
            {meta.icon}
          </span>
          <span className="min-w-0 flex-1">
            <span className={`block text-xs font-black truncate ${meta.titleColorClass}`}>
              {itemKey === 'recalculate' && isRecalculating ? 'Recalculando...' : label}
            </span>
            <span className="block text-[11px] text-slate-600 dark:text-[#9cb0ba] truncate">
              {state?.disabledReason || description}
            </span>
          </span>
          {meta.badge}
        </button>
      </React.Fragment>
    );
  };

  return (
    <div ref={containerRef} className="relative shrink-0">
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={badgeState.ariaLabel}
        onClick={handleToggleMenu}
        className={`px-3 py-2 min-h-[44px] sm:min-h-[40px] rounded-xl border backdrop-blur-md text-xs font-black inline-flex items-center gap-2 active:scale-95 transition-all shrink-0 ${triggerClassName}`}
        title="Abrir menu completo de integrações, exportações, agenda, treinamento e ações do caixa"
      >
        {badgeState.showSpinner ? (
          <Loader2 size={15} className="animate-spin text-[#00a884] shrink-0" />
        ) : (
          <SlidersHorizontal size={15} className="shrink-0" />
        )}
        <span className="hidden sm:inline whitespace-nowrap">Menu &amp; Ações</span>
        <span className="sm:hidden whitespace-nowrap">Ações</span>
        {badgeState.showBadge && badgeState.badgeLabel && (
          <span
            className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-black tabular-nums shrink-0 ${
              badgeState.hasUrgentAgenda
                ? `bg-rose-600 text-white ${badgeState.pulse ? 'animate-pulse' : ''}`
                : 'bg-cyan-600 text-white'
            }`}
          >
            {badgeState.badgeLabel}
          </span>
        )}
        {!badgeState.showBadge && (badgeState.isSettlementsActive || badgeState.isErpActive) && (
          <span
            className={`w-2 h-2 rounded-full shrink-0 ${
              badgeState.isErpActive ? 'bg-amber-500' : 'bg-[#00a884]'
            }`}
          />
        )}
        <ChevronDown
          size={14}
          className={`shrink-0 transition-transform duration-200 ${open ? 'rotate-180' : ''}`}
        />
      </button>

      {open && (
        <>
          <div
            aria-hidden="true"
            onClick={() => setOpen(false)}
            className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-sm sm:hidden"
          />

          <div
            role="menu"
            aria-label="Menu e ações da Conferência de Caixa"
            className={`fixed inset-x-2 bottom-2 z-50 max-h-[82vh] overflow-y-auto rounded-3xl border border-slate-200/90 dark:border-[#2a3942] bg-white/95 dark:bg-[#1a252c]/95 backdrop-blur-xl shadow-2xl p-3 pb-[calc(0.75rem+env(safe-area-inset-bottom,0px))] space-y-3 sm:absolute sm:inset-auto sm:bottom-auto sm:top-full sm:mt-2 sm:w-[370px] sm:max-w-[calc(100vw-2rem)] sm:max-h-[78vh] sm:rounded-2xl sm:p-2.5 sm:pb-2.5 sm:space-y-2.5 ${
              popoverAlign === 'left'
                ? 'sm:left-0 sm:right-auto'
                : 'sm:left-auto sm:right-0'
            }`}
          >
            <div className="sm:hidden pb-1 border-b border-slate-200/80 dark:border-[#2a3942]">
              <div className="w-10 h-1 rounded-full bg-slate-300 dark:bg-slate-600 mx-auto mb-2" />
              <div className="flex items-center justify-between gap-2 px-1">
                <div className="flex items-center gap-2">
                  <SlidersHorizontal size={15} className="text-[#00a884]" />
                  <span className="text-sm font-black text-slate-900 dark:text-[#e9edef]">
                    Menu &amp; Ações
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setOpen(false)}
                  aria-label="Fechar menu"
                  className="min-h-[36px] min-w-[36px] rounded-xl border border-slate-200 dark:border-[#2a3942] bg-slate-100/80 dark:bg-[#202c33] text-slate-600 dark:text-[#aebac1] flex items-center justify-center active:scale-95 transition-all"
                >
                  <X size={16} />
                </button>
              </div>
            </div>

            {CASH_HEADER_MENU_SECTIONS.map((section) => (
              <div key={section.id} className="space-y-1">
                <p className="px-2 pt-0.5 text-[10px] font-black uppercase tracking-wider text-slate-500 dark:text-[#8696a0]">
                  {section.title}
                </p>
                <div className="space-y-1">
                  {section.items.map((item) =>
                    renderMenuItem(item.key, item.label, item.description)
                  )}
                </div>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
