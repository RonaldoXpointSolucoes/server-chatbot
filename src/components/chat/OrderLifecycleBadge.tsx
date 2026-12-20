import React, { memo, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  ChevronDown,
  Clock,
  MapPin,
  PackageCheck,
  Radio,
  ShoppingBag,
  Truck,
  Utensils
} from 'lucide-react';
import type {
  OrderLifecycleBadgeTone,
  ResolvedOrderLifecycleBadge
} from '../../utils/orderLifecycleBadge';

interface OrderLifecycleBadgeProps {
  badge: ResolvedOrderLifecycleBadge | null;
  variant: 'sidebar' | 'header';
  contactKey?: string;
}

const TONE_CLASSES: Record<
  OrderLifecycleBadgeTone,
  {
    pill: string;
    dot: string;
    ping: string;
    cardAccent: string;
  }
> = {
  orange: {
    pill:
      'bg-gradient-to-r from-orange-500/15 to-amber-500/12 dark:from-orange-500/22 dark:to-amber-500/15 border-orange-500/35 text-orange-700 dark:text-orange-300 shadow-[0_1px_8px_rgba(249,115,22,0.12)]',
    dot: 'bg-orange-500',
    ping: 'bg-orange-400',
    cardAccent: 'text-orange-600 dark:text-orange-300 bg-orange-500/12 border-orange-500/25'
  },
  rose: {
    pill:
      'bg-gradient-to-r from-rose-500/20 to-orange-500/15 dark:from-rose-500/28 dark:to-orange-500/20 border-rose-500/45 text-rose-700 dark:text-rose-200 shadow-[0_0_12px_rgba(244,63,94,0.22)]',
    dot: 'bg-rose-500',
    ping: 'bg-rose-400',
    cardAccent: 'text-rose-600 dark:text-rose-300 bg-rose-500/15 border-rose-500/30'
  },
  cyan: {
    pill:
      'bg-gradient-to-r from-cyan-500/15 to-sky-500/15 dark:from-cyan-500/22 dark:to-sky-500/20 border-cyan-500/35 text-cyan-700 dark:text-cyan-300 shadow-[0_1px_8px_rgba(6,182,212,0.14)]',
    dot: 'bg-cyan-500',
    ping: 'bg-cyan-400',
    cardAccent: 'text-cyan-600 dark:text-cyan-300 bg-cyan-500/12 border-cyan-500/25'
  },
  amber: {
    pill:
      'bg-gradient-to-r from-amber-500/15 to-yellow-500/10 dark:from-amber-500/22 dark:to-yellow-500/15 border-amber-500/35 text-amber-800 dark:text-amber-300 shadow-[0_1px_8px_rgba(245,158,11,0.12)]',
    dot: 'bg-amber-500',
    ping: 'bg-amber-400',
    cardAccent: 'text-amber-700 dark:text-amber-300 bg-amber-500/12 border-amber-500/25'
  },
  sla_warning: {
    pill:
      'bg-gradient-to-r from-rose-500/20 to-amber-500/20 dark:from-rose-500/26 dark:to-amber-500/22 border-rose-500/45 text-rose-700 dark:text-rose-200 shadow-[0_0_12px_rgba(244,63,94,0.2)]',
    dot: 'bg-rose-500',
    ping: 'bg-rose-400',
    cardAccent: 'text-rose-600 dark:text-rose-300 bg-rose-500/15 border-rose-500/30'
  },
  teal: {
    pill:
      'bg-gradient-to-r from-emerald-500/15 to-teal-500/15 dark:from-emerald-500/22 dark:to-teal-500/20 border-teal-500/35 text-teal-800 dark:text-teal-300 shadow-[0_1px_8px_rgba(20,184,166,0.14)]',
    dot: 'bg-teal-500',
    ping: 'bg-teal-400',
    cardAccent: 'text-teal-700 dark:text-teal-300 bg-teal-500/12 border-teal-500/25'
  },
  indigo: {
    pill:
      'bg-gradient-to-r from-sky-500/15 to-indigo-500/15 dark:from-sky-500/24 dark:to-indigo-500/24 border-indigo-500/35 text-indigo-700 dark:text-sky-300 shadow-[0_1px_10px_rgba(99,102,241,0.16)]',
    dot: 'bg-sky-500',
    ping: 'bg-sky-400',
    cardAccent: 'text-indigo-600 dark:text-sky-300 bg-indigo-500/12 border-indigo-500/25'
  },
  emerald: {
    pill:
      'bg-emerald-500/12 dark:bg-emerald-500/18 border-emerald-500/30 text-emerald-700 dark:text-emerald-300',
    dot: 'bg-emerald-500',
    ping: 'bg-emerald-400',
    cardAccent: 'text-emerald-700 dark:text-emerald-300 bg-emerald-500/12 border-emerald-500/25'
  }
};

export const OrderLifecycleBadge = memo(
  ({ badge, variant, contactKey }: OrderLifecycleBadgeProps) => {
    const [isPinnedOpen, setIsPinnedOpen] = useState(false);
    const [isHoverOpen, setIsHoverOpen] = useState(false);
    const [anchorRect, setAnchorRect] = useState<{
      top: number;
      left: number;
      bottom: number;
    } | null>(null);
    const triggerRef = useRef<HTMLButtonElement | null>(null);
    const cardRef = useRef<HTMLDivElement | null>(null);
    const hoverCloseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    useEffect(() => {
      setIsPinnedOpen(false);
      setIsHoverOpen(false);
    }, [contactKey]);

    useEffect(() => {
      if (!isPinnedOpen) return;
      const handleOutside = (e: MouseEvent) => {
        const target = e.target as Node;
        if (triggerRef.current?.contains(target) || cardRef.current?.contains(target)) {
          return;
        }
        setIsPinnedOpen(false);
      };
      const handleKeyDown = (e: KeyboardEvent) => {
        if (e.key === 'Escape') setIsPinnedOpen(false);
      };
      document.addEventListener('mousedown', handleOutside);
      document.addEventListener('keydown', handleKeyDown);
      return () => {
        document.removeEventListener('mousedown', handleOutside);
        document.removeEventListener('keydown', handleKeyDown);
      };
    }, [isPinnedOpen]);

    useEffect(() => {
      return () => {
        if (hoverCloseTimerRef.current) clearTimeout(hoverCloseTimerRef.current);
      };
    }, []);

    if (!badge) return null;

    const styles = TONE_CLASSES[badge.tone] || TONE_CLASSES.emerald;

    if (variant === 'sidebar') {
      return (
        <span
          title={badge.tooltipText}
          className={`px-2 py-[2px] rounded-full text-[9.5px] font-extrabold tracking-tight border backdrop-blur-sm inline-flex items-center gap-1.5 max-w-[195px] sm:max-w-[225px] shrink-0 select-none transition-all duration-200 ${styles.pill}`}
        >
          <span className="relative flex h-1.5 w-1.5 shrink-0">
            {badge.isPulsing && (
              <span
                className={`animate-ping absolute inline-flex h-full w-full rounded-full opacity-75 ${styles.ping}`}
              />
            )}
            <span className={`relative inline-flex rounded-full h-1.5 w-1.5 ${styles.dot}`} />
          </span>
          <span className="truncate leading-tight">{badge.compactLabel}</span>
        </span>
      );
    }

    const updateAnchor = () => {
      if (!triggerRef.current) return;
      const rect = triggerRef.current.getBoundingClientRect();
      setAnchorRect({
        top: rect.top,
        left: rect.left,
        bottom: rect.bottom
      });
    };

    const handleMouseEnter = () => {
      if (hoverCloseTimerRef.current) {
        clearTimeout(hoverCloseTimerRef.current);
        hoverCloseTimerRef.current = null;
      }
      updateAnchor();
      setIsHoverOpen(true);
    };

    const handleMouseLeave = () => {
      hoverCloseTimerRef.current = setTimeout(() => {
        setIsHoverOpen(false);
      }, 180);
    };

    const isCardOpen = isPinnedOpen || isHoverOpen;
    const d = badge.details;

    const cardWidth = 312;
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
    const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
    const clampedLeft = anchorRect
      ? Math.max(12, Math.min(anchorRect.left, vw - cardWidth - 12))
      : 16;
    const clampedTop = anchorRect
      ? Math.min(anchorRect.bottom + 8, Math.max(12, vh - 340))
      : 64;

    return (
      <>
        <button
          ref={triggerRef}
          type="button"
          title={badge.tooltipText}
          onMouseEnter={handleMouseEnter}
          onMouseLeave={handleMouseLeave}
          onClick={(e) => {
            e.stopPropagation();
            updateAnchor();
            setIsPinnedOpen((prev) => !prev);
          }}
          className={`h-5 px-2.5 rounded-full border backdrop-blur-md inline-flex items-center gap-1.5 text-[10.5px] font-bold shrink-0 max-w-[250px] sm:max-w-[330px] cursor-pointer transition-all duration-200 hover:brightness-105 active:scale-95 ${styles.pill}`}
        >
          <span className="relative flex h-1.5 w-1.5 shrink-0">
            {badge.isPulsing && (
              <span
                className={`animate-ping absolute inline-flex h-full w-full rounded-full opacity-75 ${styles.ping}`}
              />
            )}
            <span className={`relative inline-flex rounded-full h-1.5 w-1.5 ${styles.dot}`} />
          </span>
          <span className="truncate leading-none">{badge.expandedLabel}</span>
          <ChevronDown
            size={10}
            className={`shrink-0 opacity-75 transition-transform duration-200 ${
              isCardOpen ? 'rotate-180' : ''
            }`}
          />
        </button>

        {isCardOpen &&
          typeof document !== 'undefined' &&
          createPortal(
            <div
              ref={cardRef}
              onMouseEnter={handleMouseEnter}
              onMouseLeave={handleMouseLeave}
              onClick={(e) => e.stopPropagation()}
              style={{
                position: 'fixed',
                top: `${clampedTop}px`,
                left: `${clampedLeft}px`,
                width: `${cardWidth}px`,
                maxWidth: 'calc(100vw - 24px)'
              }}
              className="bg-white/96 dark:bg-[#1b262c]/96 backdrop-blur-xl rounded-2xl shadow-[0_14px_44px_rgba(0,0,0,0.28)] border border-slate-200/80 dark:border-white/10 p-3.5 z-[9990] space-y-2.5 text-left animate-in fade-in zoom-in-95 duration-150"
            >
              {/* Header: Etapa atual & Pedido/Senha */}
              <div className="flex items-start justify-between gap-2 pb-2 border-b border-slate-200/70 dark:border-white/10">
                <div className="min-w-0">
                  <div className="text-[9.5px] font-black uppercase tracking-wider text-slate-400 dark:text-slate-500">
                    Status Operacional Hoje
                  </div>
                  <div className="text-xs font-extrabold text-slate-800 dark:text-slate-100 leading-snug mt-0.5">
                    {d.stageLabel}
                  </div>
                </div>
                {d.orderRef && (
                  <span
                    className={`px-2 py-0.5 rounded-lg border text-[10.5px] font-black tracking-tight shrink-0 ${styles.cardAccent}`}
                  >
                    {d.orderRef.startsWith('Senha') ? d.orderRef : `Pedido ${d.orderRef}`}
                  </span>
                )}
              </div>

              {/* Modalidade & Tempos */}
              <div className="space-y-1.5 text-[11.5px]">
                {d.modalityLabel && (
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
                      <ShoppingBag size={12} className="shrink-0 opacity-75" />
                      <span>Modalidade</span>
                    </span>
                    <span className="font-bold text-slate-700 dark:text-slate-200">
                      {d.modalityLabel}
                    </span>
                  </div>
                )}

                {(d.prepStartedTimeFormatted ||
                  d.elapsedMinutes !== null ||
                  d.readyTimeFormatted ||
                  d.completedTimeFormatted) && (
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
                      <Clock size={12} className="shrink-0 opacity-75" />
                      <span>Horário / Tempo</span>
                    </span>
                    <span
                      className={`font-semibold ${
                        badge.isSlaWarning
                          ? 'text-rose-600 dark:text-rose-300 font-extrabold'
                          : 'text-slate-700 dark:text-slate-200'
                      }`}
                    >
                      {[
                        d.prepStartedTimeFormatted && `Início ${d.prepStartedTimeFormatted}`,
                        d.elapsedMinutes !== null && `${d.elapsedMinutes} min`,
                        d.readyTimeFormatted && `Pronto ${d.readyTimeFormatted}`,
                        d.completedTimeFormatted && `Concluído ${d.completedTimeFormatted}`
                      ]
                        .filter(Boolean)
                        .join(' • ')}
                    </span>
                  </div>
                )}

                {/* Courier shift details */}
                {badge.state === 'courier' && (
                  <>
                    {typeof d.activeDeliveriesCount === 'number' && (
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
                          <Truck size={12} className="shrink-0 opacity-75" />
                          <span>Entregas na Bag</span>
                        </span>
                        <span className="font-bold text-slate-700 dark:text-slate-200">
                          {d.activeDeliveriesCount}{' '}
                          {d.activeDeliveriesCount === 1 ? 'pedido em rota' : 'pedidos em rota'}
                        </span>
                      </div>
                    )}
                    {d.lastKdsSeq !== null && (
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
                          <PackageCheck size={12} className="shrink-0 opacity-75" />
                          <span>Último Alerta KDS</span>
                        </span>
                        <span className="font-semibold text-slate-700 dark:text-slate-200">
                          Pedido #{d.lastKdsSeq}
                          {d.lastKdsPingTimeFormatted ? ` (${d.lastKdsPingTimeFormatted})` : ''}
                        </span>
                      </div>
                    )}
                  </>
                )}

                {/* Assigned Courier & Dispatch / ETA */}
                {badge.state !== 'courier' && d.courierName && (
                  <div className="p-2 rounded-xl bg-slate-50 dark:bg-[#111b21]/80 border border-slate-200/70 dark:border-white/5 space-y-1">
                    <div className="flex items-center gap-1.5 text-[11px] font-bold text-indigo-600 dark:text-sky-300">
                      <Truck size={12} className="shrink-0" />
                      <span className="truncate">Entregador: {d.courierName}</span>
                    </div>
                    {(d.dispatchedTimeFormatted || d.etaMinutes) && (
                      <div className="text-[10.5px] text-slate-600 dark:text-slate-300 pl-4">
                        {[
                          d.dispatchedTimeFormatted && `Saída às ${d.dispatchedTimeFormatted}`,
                          d.etaMinutes &&
                            `Previsão ~${d.etaMinutes} min${
                              d.etaDeadlineFormatted ? ` (até ${d.etaDeadlineFormatted})` : ''
                            }`
                        ]
                          .filter(Boolean)
                          .join(' • ')}
                      </div>
                    )}
                  </div>
                )}

                {/* Endereço Resumido */}
                {d.addressSummary && (
                  <div className="p-2 rounded-xl bg-slate-50 dark:bg-[#111b21]/80 border border-slate-200/70 dark:border-white/5 space-y-0.5">
                    <div className="flex items-start gap-1.5 text-[11px] font-semibold text-slate-700 dark:text-slate-200">
                      <MapPin size={12} className="shrink-0 mt-0.5 text-emerald-500" />
                      <span className="leading-snug">{d.addressSummary}</span>
                    </div>
                    {(d.complement || d.reference) && (
                      <div className="text-[10.5px] text-slate-500 dark:text-slate-400 pl-4 leading-snug">
                        {[
                          d.complement && `Compl: ${d.complement}`,
                          d.reference && `Ref: ${d.reference}`
                        ]
                          .filter(Boolean)
                          .join(' • ')}
                      </div>
                    )}
                  </div>
                )}

                {/* Resumo de Itens / Pagamento */}
                {(d.itemsSummary || d.totalFormatted || d.payment) && (
                  <div className="p-2 rounded-xl bg-slate-50 dark:bg-[#111b21]/80 border border-slate-200/70 dark:border-white/5 space-y-0.5">
                    {d.itemsSummary && (
                      <div className="flex items-start gap-1.5 text-[10.5px] text-slate-600 dark:text-slate-300">
                        <Utensils size={11} className="shrink-0 mt-0.5 opacity-75" />
                        <span className="leading-snug">{d.itemsSummary}</span>
                      </div>
                    )}
                    {(d.totalFormatted || d.payment) && (
                      <div className="text-[10.5px] font-bold text-slate-700 dark:text-slate-200 pl-4">
                        {[d.totalFormatted, d.payment].filter(Boolean).join(' • ')}
                      </div>
                    )}
                  </div>
                )}

                {/* Status da Ponte Motoboy <-> Cliente quando ativa */}
                {d.bridgeStatus && (
                  <div
                    className={`p-2 rounded-xl border space-y-1 ${
                      d.bridgeStatus === 'AWAITING_CUSTOMER'
                        ? 'bg-rose-500/10 border-rose-500/30 text-rose-700 dark:text-rose-200'
                        : 'bg-cyan-500/10 border-cyan-500/30 text-cyan-700 dark:text-cyan-200'
                    }`}
                  >
                    <div className="flex items-center gap-1.5 text-[11px] font-extrabold">
                      <Radio
                        size={12}
                        className={`shrink-0 ${
                          d.bridgeStatus === 'AWAITING_CUSTOMER' ? 'animate-pulse' : ''
                        }`}
                      />
                      <span>Ponte Motoboy ↔ Cliente</span>
                    </div>
                    <div className="text-[10.5px] font-semibold pl-4 leading-snug">
                      {d.bridgeStatusLabel}
                      {d.bridgeCounterpartName ? ` (${d.bridgeCounterpartName})` : ''}
                    </div>
                    {d.bridgeReason && (
                      <div className="text-[10.5px] opacity-90 pl-4 leading-snug">
                        Ocorrência: {d.bridgeReason}
                      </div>
                    )}
                  </div>
                )}

                {/* Alerta Pós-Entrega */}
                {badge.isPostDeliveryIssue && (
                  <div className="p-2 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-700 dark:text-rose-200 flex items-center gap-1.5 text-[10.5px] font-bold">
                    <AlertTriangle size={12} className="shrink-0 animate-pulse" />
                    <span>Atenção: Cliente relatou ocorrência pós-entrega neste pedido.</span>
                  </div>
                )}
              </div>
            </div>,
            document.body
          )}
      </>
    );
  }
);
