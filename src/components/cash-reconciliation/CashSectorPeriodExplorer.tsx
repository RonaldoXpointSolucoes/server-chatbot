import React from 'react';
import {
  AlertTriangle,
  Ban,
  Bike,
  Coffee,
  Clock,
  Layers,
  Moon,
  ShoppingBag,
  Store,
  Sun,
  UserCheck,
  Utensils
} from 'lucide-react';
import { formatCents } from '../../types/cashReconciliation';

export type CanonicalSectorFilterKey = 'ALL' | 'MESA' | 'DELIVERY' | 'BALCAO';
export type DayPeriodFilterKey = 'ALL' | 'CAFE' | 'ALMOCO' | 'JANTAR' | 'OUTROS';

export interface SectorSummaryCardData {
  key: 'MESA' | 'DELIVERY' | 'BALCAO';
  label: string;
  shortLabel: string;
  subtitle: string;
  ordersCount: number;
  paymentsCount: number;
  totalCents: number;
  avgTicketCents: number;
  sharePct: number;
  itemsQty: number;
  feesCents: number;
  discountsCents: number;
  missingCount: number;
  suggestionsCount: number;
  cancelledCount: number;
  cancelledCents: number;
  zeroItemsCount: number;
  suspiciousZeroCount: number;
  subChannels: Array<{ label: string; count: number; totalCents: number }>;
  paymentMix: {
    pix: number;
    cartao: number;
    dinheiro: number;
    pendente: number;
    outros: number;
  };
}

export interface DayPeriodSummaryData {
  key: 'CAFE' | 'ALMOCO' | 'JANTAR' | 'OUTROS';
  label: string;
  shortLabel: string;
  rangeLabel: string;
  ordersCount: number;
  totalCents: number;
  avgTicketCents: number;
  sharePct: number;
  itemsQty: number;
  cancelledCount: number;
  cancelledCents: number;
  zeroItemsCount: number;
  topProducts: Array<{ name: string; subGroup?: string; qty: number; totalCents: number }>;
  topGroups: Array<{ name: string; qty: number; totalCents: number }>;
  sectorBreakdown: Array<{ key: string; shortLabel: string; ordersCount: number; totalCents: number }>;
}

export interface SectorPeriodAnalyticsResult {
  allOrdersCount: number;
  allTotalCents: number;
  sectors: SectorSummaryCardData[];
  periods: DayPeriodSummaryData[];
  hasOutOfHoursActivity: boolean;
  activeSlice: {
    activeSector: string;
    activePeriod: string;
    orders: any[];
    ordersCount: number;
    totalCents: number;
    avgTicketCents: number;
    itemsQty: number;
    feesCents: number;
    topProducts: Array<{ name: string; code?: string; subGroup?: string; qty: number; totalCents: number }>;
    topGroups: Array<{ name: string; qty: number; totalCents: number }>;
    zeroPricedItems: Array<{
      code?: string;
      product: string;
      displayName: string;
      qty: number;
      orderNumber: string;
      timeStr: string;
      waiter: string;
      operator: string;
      sectorKey: string;
      isSuspiciousZero: boolean;
      referenceUnitCents: number;
    }>;
    cancellations: Array<{
      code?: string;
      displayName: string;
      product: string;
      qty: number;
      totalCents: number;
      table: string;
      timeStr: string;
      launchedBy: string;
      cancelledBy: string;
      cancelChannelLabel: string;
      effectiveReason: string;
    }>;
    subChannels: Array<{ label: string; sectorKey: string; count: number; totalCents: number }>;
    paymentMix: {
      pix: number;
      cartao: number;
      dinheiro: number;
      pendente: number;
      outros: number;
    };
    staffActive: Array<{ name: string; itemsQty: number; totalCents: number }>;
  };
}

interface CashSectorPeriodExplorerProps {
  analytics: SectorPeriodAnalyticsResult;
  activeSector: CanonicalSectorFilterKey;
  activePeriod: DayPeriodFilterKey;
  onSelectSector: (sector: CanonicalSectorFilterKey) => void;
  onSelectPeriod: (period: DayPeriodFilterKey) => void;
}

const SECTOR_VISUALS: Record<
  'MESA' | 'DELIVERY' | 'BALCAO',
  {
    icon: React.ReactNode;
    accentBorder: string;
    activeBg: string;
    barColor: string;
    pillBg: string;
  }
> = {
  MESA: {
    icon: <Utensils size={16} />,
    accentBorder: 'border-emerald-500',
    activeBg: 'bg-emerald-500/12 border-emerald-500 shadow-sm',
    barColor: 'bg-emerald-500',
    pillBg: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
  },
  DELIVERY: {
    icon: <Bike size={16} />,
    accentBorder: 'border-indigo-500',
    activeBg: 'bg-indigo-500/12 border-indigo-500 shadow-sm',
    barColor: 'bg-indigo-500',
    pillBg: 'bg-indigo-500/15 text-indigo-700 dark:text-indigo-300'
  },
  BALCAO: {
    icon: <Store size={16} />,
    accentBorder: 'border-amber-500',
    activeBg: 'bg-amber-500/12 border-amber-500 shadow-sm',
    barColor: 'bg-amber-500',
    pillBg: 'bg-amber-500/15 text-amber-800 dark:text-amber-300'
  }
};

function getPeriodIcon(key: string) {
  if (key === 'CAFE') return <Coffee size={14} className="text-amber-500 shrink-0" />;
  if (key === 'ALMOCO') return <Sun size={14} className="text-orange-500 shrink-0" />;
  if (key === 'JANTAR') return <Moon size={14} className="text-indigo-400 shrink-0" />;
  if (key === 'OUTROS') return <Clock size={14} className="text-slate-400 shrink-0" />;
  return <Layers size={14} className="text-[#00a884] shrink-0" />;
}

export function CashSectorPeriodExplorer({
  analytics,
  activeSector,
  activePeriod,
  onSelectSector,
  onSelectPeriod
}: CashSectorPeriodExplorerProps) {
  const { sectors, periods, hasOutOfHoursActivity, activeSlice } = analytics;
  const visiblePeriods = periods.filter(
    (p) => p.key !== 'OUTROS' || hasOutOfHoursActivity || activePeriod === 'OUTROS'
  );

  const periodTotalForAllButton = periods.reduce((s, p) => s + p.totalCents, 0);
  const periodCountForAllButton = periods.reduce((s, p) => s + p.ordersCount, 0);

  const activeSectorLabel =
    activeSector === 'ALL'
      ? 'Todos os 3 Setores'
      : sectors.find((s) => s.key === activeSector)?.label || activeSector;
  const activePeriodObj = periods.find((p) => p.key === activePeriod);
  const activePeriodLabel =
    activePeriod === 'ALL'
      ? 'Dia Completo'
      : `${activePeriodObj?.label || activePeriod} (${activePeriodObj?.rangeLabel || ''})`;

  const maxProdCents = activeSlice.topProducts[0]?.totalCents || 1;

  return (
    <div className="space-y-4">
      {/* 1. FAIXA DE PERÍODOS DO DIA (CAFÉ 07-11h • ALMOÇO 11-17h • JANTAR 17-23:59 • MADRUGADA 00-07h) */}
      <div className="rounded-2xl border border-slate-200/85 dark:border-[#2a3942] bg-white/85 dark:bg-[#111b21]/85 p-3.5 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Clock size={14} className="text-[#00a884]" />
            <h4 className="text-xs font-black uppercase tracking-wider text-slate-800 dark:text-white">
              Vendas por Período do Dia
            </h4>
            <span className="text-[11px] text-slate-500 dark:text-[#8696a0]">
              Clique em Café, Almoço, Jantar ou Madrugada para ver o que vendeu na faixa
            </span>
          </div>
          {(activeSector !== 'ALL' || activePeriod !== 'ALL') && (
            <button
              type="button"
              onClick={() => {
                onSelectSector('ALL');
                onSelectPeriod('ALL');
              }}
              className="text-[11px] font-bold text-[#00a884] hover:underline"
            >
              Ver dia completo (todos os setores)
            </button>
          )}
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 xl:grid-cols-5 gap-2">
          <button
            type="button"
            onClick={() => onSelectPeriod('ALL')}
            className={`rounded-xl border px-3 py-2.5 text-left transition-all active:scale-[0.99] ${
              activePeriod === 'ALL'
                ? 'border-[#00a884] bg-[#00a884]/12 shadow-sm'
                : 'border-slate-200 dark:border-[#2a3942] bg-slate-50/70 dark:bg-[#202c33]/65 hover:border-[#00a884]/50'
            }`}
          >
            <div className="flex items-center justify-between gap-1">
              <span className="inline-flex items-center gap-1.5 text-[11px] font-black text-slate-800 dark:text-white">
                {getPeriodIcon('ALL')} Dia Completo
              </span>
              <span className="px-1.5 py-0.5 rounded-full bg-slate-200/80 dark:bg-[#111b21] text-[10px] font-black text-slate-700 dark:text-[#d1d7db] tabular-nums">
                {periodCountForAllButton}
              </span>
            </div>
            <p className="text-sm font-black text-slate-900 dark:text-white tabular-nums mt-1">
              {formatCents(periodTotalForAllButton)}
            </p>
            <p className="text-[10px] text-slate-500 dark:text-[#8696a0]">00:00 às 23:59 • 100%</p>
          </button>

          {visiblePeriods.map((per) => {
            const isActive = activePeriod === per.key;
            return (
              <button
                key={per.key}
                type="button"
                onClick={() => onSelectPeriod(isActive ? 'ALL' : per.key)}
                className={`rounded-xl border px-3 py-2.5 text-left transition-all active:scale-[0.99] ${
                  isActive
                    ? 'border-[#00a884] bg-[#00a884]/12 shadow-sm'
                    : 'border-slate-200 dark:border-[#2a3942] bg-slate-50/70 dark:bg-[#202c33]/65 hover:border-[#00a884]/50'
                }`}
              >
                <div className="flex items-center justify-between gap-1">
                  <span className="inline-flex items-center gap-1.5 text-[11px] font-black text-slate-800 dark:text-white truncate">
                    {getPeriodIcon(per.key)}
                    <span className="truncate">{per.label}</span>
                  </span>
                  <span className="px-1.5 py-0.5 rounded-full bg-slate-200/80 dark:bg-[#111b21] text-[10px] font-black text-slate-700 dark:text-[#d1d7db] tabular-nums shrink-0">
                    {per.ordersCount}
                  </span>
                </div>
                <div className="flex items-baseline justify-between gap-1 mt-1">
                  <p className="text-sm font-black text-slate-900 dark:text-white tabular-nums truncate">
                    {formatCents(per.totalCents)}
                  </p>
                  <span className="text-[10px] font-bold text-[#008f6f] dark:text-[#00a884] tabular-nums shrink-0">
                    {per.sharePct.toFixed(0)}%
                  </span>
                </div>
                <p className="text-[10px] text-slate-500 dark:text-[#8696a0] truncate">
                  {per.rangeLabel}
                  {per.topProducts[0] ? ` • Líder: ${per.topProducts[0].name}` : ''}
                </p>
              </button>
            );
          })}
        </div>
      </div>

      {/* 2. OS 3 GRANDES SETORES DA EMPRESA: MESA (SALÃO) • DELIVERY (CASA) • BALCÃO (RETIRADA) */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-3">
        {sectors.map((sec) => {
          const vis = SECTOR_VISUALS[sec.key];
          const isSelected = activeSector === sec.key;
          return (
            <button
              key={sec.key}
              type="button"
              onClick={() => onSelectSector(isSelected ? 'ALL' : sec.key)}
              className={`rounded-2xl border p-4 text-left transition-all cursor-pointer active:scale-[0.99] flex flex-col justify-between gap-3 ${
                isSelected
                  ? vis.activeBg
                  : 'border-slate-200/85 dark:border-[#2a3942] bg-white/90 dark:bg-[#111b21]/90 hover:border-[#00a884]/60'
              }`}
            >
              <div className="space-y-2 w-full">
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span className={`p-2 rounded-xl shrink-0 ${vis.pillBg}`}>{vis.icon}</span>
                    <div className="min-w-0">
                      <h5 className="text-xs sm:text-sm font-black text-slate-900 dark:text-white truncate">
                        {sec.label}
                      </h5>
                      <p className="text-[10.5px] text-slate-500 dark:text-[#8696a0] truncate">{sec.subtitle}</p>
                    </div>
                  </div>
                  <span className={`px-2 py-0.5 rounded-full text-[10.5px] font-black tabular-nums shrink-0 ${vis.pillBg}`}>
                    {sec.sharePct.toFixed(1).replace('.', ',')}%
                  </span>
                </div>

                <div className="flex items-baseline justify-between gap-2 pt-1">
                  <p className="text-lg sm:text-xl font-black text-slate-900 dark:text-white tabular-nums">
                    {formatCents(sec.totalCents)}
                  </p>
                  <span className="text-[11px] font-bold text-slate-600 dark:text-[#aebac1] tabular-nums">
                    {sec.ordersCount} pedido(s) • TM {formatCents(sec.avgTicketCents)}
                  </span>
                </div>

                <div className="h-1.5 w-full rounded-full bg-slate-100 dark:bg-[#202c33] overflow-hidden">
                  <div
                    className={`h-full rounded-full transition-all ${vis.barColor}`}
                    style={{ width: `${Math.min(100, Math.max(sec.totalCents > 0 ? 4 : 0, sec.sharePct))}%` }}
                  />
                </div>
              </div>

              <div className="space-y-1.5 w-full pt-1 border-t border-slate-100 dark:border-[#2a3942]">
                {sec.subChannels.length > 0 ? (
                  <div className="flex flex-wrap gap-1.5">
                    {sec.subChannels.slice(0, 3).map((sub) => (
                      <span
                        key={sub.label}
                        className="px-2 py-0.5 rounded-md bg-slate-100 dark:bg-[#202c33] text-[10px] font-semibold text-slate-700 dark:text-[#d1d7db] tabular-nums"
                      >
                        {sub.label}: {sub.count} ({formatCents(sub.totalCents)})
                      </span>
                    ))}
                  </div>
                ) : (
                  <span className="text-[10.5px] text-slate-400">Sem pedidos neste período</span>
                )}

                <div className="flex flex-wrap items-center justify-between gap-1.5 text-[10px]">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {sec.missingCount > 0 && (
                      <span className="px-1.5 py-0.5 rounded bg-rose-500/15 text-rose-600 dark:text-rose-300 font-black">
                        {sec.missingCount} falta(s)
                      </span>
                    )}
                    {sec.cancelledCount > 0 && (
                      <span className="px-1.5 py-0.5 rounded bg-rose-500/10 text-rose-600 dark:text-rose-300 font-bold">
                        {sec.cancelledCount} cancel. ({formatCents(sec.cancelledCents)})
                      </span>
                    )}
                    {sec.suspiciousZeroCount > 0 && (
                      <span className="px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-700 dark:text-amber-300 font-bold">
                        {sec.suspiciousZeroCount} item R$ 0 atenção
                      </span>
                    )}
                  </div>
                  <span className="font-bold text-[#008f6f] dark:text-[#00a884]">
                    {isSelected ? '✓ Filtrando lista' : 'Clicar p/ filtrar →'}
                  </span>
                </div>
              </div>
            </button>
          );
        })}
      </div>

      {/* 3. RAIO-X DO RECORTE ATIVO: O QUE VENDEU NO PERÍODO/SETOR, PAGAMENTOS & ALERTAS */}
      <div className="rounded-2xl border border-slate-200/85 dark:border-[#2a3942] bg-slate-50/75 dark:bg-[#202c33]/55 p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200/80 dark:border-[#2a3942] pb-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="px-2.5 py-1 rounded-full bg-[#00a884]/15 border border-[#00a884]/35 text-[#008f6f] dark:text-[#00a884] text-[11px] font-black">
              {activeSectorLabel} • {activePeriodLabel}
            </span>
            <span className="text-xs font-bold text-slate-700 dark:text-[#e9edef] tabular-nums">
              {activeSlice.ordersCount} pedido(s) • {activeSlice.itemsQty} item(ns) • Total {formatCents(activeSlice.totalCents)}
            </span>
          </div>
          {activeSlice.feesCents > 0 && (
            <span className="text-[11px] font-semibold text-indigo-600 dark:text-indigo-300 tabular-nums">
              Taxas (Serviço/Entrega): {formatCents(activeSlice.feesCents)}
            </span>
          )}
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-3 text-xs">
          {/* Coluna 1: O que vendeu neste período/setor */}
          <div className="rounded-xl border border-slate-200/80 dark:border-[#2a3942] bg-white dark:bg-[#111b21] p-3 space-y-2">
            <div className="flex items-center justify-between gap-1">
              <p className="text-[10.5px] font-black uppercase tracking-wider text-slate-600 dark:text-[#aebac1] flex items-center gap-1.5">
                <ShoppingBag size={12} className="text-[#00a884]" />
                O que Vendeu neste Recorte
              </p>
              <span className="text-[10px] text-slate-400 tabular-nums">Top {activeSlice.topProducts.length}</span>
            </div>

            {activeSlice.topGroups.length > 0 && (
              <div className="flex flex-wrap gap-1">
                {activeSlice.topGroups.slice(0, 5).map((g) => (
                  <span
                    key={g.name}
                    className="px-2 py-0.5 rounded-full bg-indigo-500/10 text-indigo-700 dark:text-indigo-300 text-[10px] font-bold tabular-nums"
                  >
                    {g.name}: {g.qty}x ({formatCents(g.totalCents)})
                  </span>
                ))}
              </div>
            )}

            {activeSlice.topProducts.length === 0 ? (
              <p className="text-[11px] text-slate-400 py-3">
                Nenhum item faturado encontrado para este setor/horário.
              </p>
            ) : (
              <div className="space-y-1.5 max-h-48 overflow-y-auto pr-1">
                {activeSlice.topProducts.slice(0, 8).map((prod) => {
                  const pct = Math.min(100, Math.round((prod.totalCents / maxProdCents) * 100));
                  return (
                    <div key={prod.name} className="space-y-0.5">
                      <div className="flex items-center justify-between gap-2 text-[11px]">
                        <span className="font-semibold text-slate-800 dark:text-[#e9edef] truncate">
                          <strong className="text-[#008f6f] dark:text-[#00a884]">{prod.qty}x</strong> {prod.name}
                        </span>
                        <strong className="tabular-nums text-slate-900 dark:text-white shrink-0">
                          {formatCents(prod.totalCents)}
                        </strong>
                      </div>
                      <div className="h-1 w-full rounded-full bg-slate-100 dark:bg-[#202c33] overflow-hidden">
                        <div className="h-full rounded-full bg-[#00a884]/75" style={{ width: `${pct}%` }} />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Coluna 2: Mix de Pagamento & Equipe Ativa */}
          <div className="rounded-xl border border-slate-200/80 dark:border-[#2a3942] bg-white dark:bg-[#111b21] p-3 space-y-2.5">
            <p className="text-[10.5px] font-black uppercase tracking-wider text-slate-600 dark:text-[#aebac1]">
              Meios de Pagamento & Equipe no Horário
            </p>

            <div className="grid grid-cols-2 gap-1.5 text-[11px]">
              {[
                { label: 'PIX', val: activeSlice.paymentMix.pix, cls: 'text-emerald-600 dark:text-emerald-400' },
                { label: 'Cartão', val: activeSlice.paymentMix.cartao, cls: 'text-indigo-600 dark:text-indigo-300' },
                { label: 'Dinheiro', val: activeSlice.paymentMix.dinheiro, cls: 'text-teal-600 dark:text-teal-300' },
                { label: 'Pendente', val: activeSlice.paymentMix.pendente, cls: 'text-amber-600 dark:text-amber-300' }
              ].map((m) => (
                <div
                  key={m.label}
                  className="rounded-lg bg-slate-50 dark:bg-[#202c33]/75 px-2.5 py-1.5 flex items-center justify-between gap-1"
                >
                  <span className="text-slate-500 dark:text-[#8696a0] font-semibold">{m.label}</span>
                  <strong className={`tabular-nums ${m.cls}`}>{formatCents(m.val)}</strong>
                </div>
              ))}
            </div>

            {activeSlice.staffActive.length > 0 && (
              <div className="space-y-1 pt-1 border-t border-slate-100 dark:border-[#2a3942]">
                <span className="text-[10px] font-bold uppercase text-slate-400 flex items-center gap-1">
                  <UserCheck size={11} /> Atendimento no período
                </span>
                <div className="flex flex-wrap gap-1.5">
                  {activeSlice.staffActive.slice(0, 5).map((st) => (
                    <span
                      key={st.name}
                      className="px-2 py-0.5 rounded-md bg-slate-100 dark:bg-[#202c33] text-[10.5px] font-semibold text-slate-700 dark:text-[#d1d7db] tabular-nums"
                    >
                      {st.name}: {st.itemsQty} it. ({formatCents(st.totalCents)})
                    </span>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Coluna 3: Cancelamentos & Itens Zerados (R$ 0,00) na Janela */}
          <div className="rounded-xl border border-slate-200/80 dark:border-[#2a3942] bg-white dark:bg-[#111b21] p-3 space-y-2">
            <p className="text-[10.5px] font-black uppercase tracking-wider text-slate-600 dark:text-[#aebac1] flex items-center gap-1.5">
              <AlertTriangle size={12} className="text-amber-500" />
              Cancelamentos & Itens R$ 0,00 no Recorte
            </p>

            {activeSlice.cancellations.length === 0 && activeSlice.zeroPricedItems.length === 0 ? (
              <p className="text-[11px] text-emerald-600 dark:text-emerald-400 font-semibold py-3">
                ✓ Nenhum cancelamento nem item R$ 0,00 neste período/setor.
              </p>
            ) : (
              <div className="space-y-1.5 max-h-48 overflow-y-auto pr-1">
                {activeSlice.cancellations.map((c, idx) => (
                  <div
                    key={`sc_${idx}`}
                    className="rounded-lg border border-rose-500/25 bg-rose-500/10 px-2.5 py-1.5 text-[10.5px] space-y-0.5"
                  >
                    <div className="flex items-center justify-between gap-1 font-bold text-rose-700 dark:text-rose-300">
                      <span className="truncate inline-flex items-center gap-1">
                        <Ban size={10} className="shrink-0" /> {c.qty}x {c.displayName} (#{c.table || '-'})
                      </span>
                      <span className="tabular-nums shrink-0">{formatCents(c.totalCents)}</span>
                    </div>
                    <p className="text-slate-600 dark:text-[#aebac1]">
                      {c.timeStr || '--:--'} • Lançou: <strong>{c.launchedBy || '-'}</strong> • Cancelou:{' '}
                      <strong>{c.cancelledBy || '-'}</strong> ({c.cancelChannelLabel}) • Motivo: <strong>{c.effectiveReason}</strong>
                    </p>
                  </div>
                ))}

                {activeSlice.zeroPricedItems.map((z, idx) => (
                  <div
                    key={`sz_${idx}`}
                    className={`rounded-lg border px-2.5 py-1.5 text-[10.5px] space-y-0.5 ${
                      z.isSuspiciousZero
                        ? 'border-amber-500/40 bg-amber-500/15'
                        : 'border-slate-200 dark:border-[#2a3942] bg-slate-50 dark:bg-[#202c33]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1 font-bold text-slate-800 dark:text-white">
                      <span className="truncate">
                        {z.qty}x {z.displayName} (#{z.orderNumber || '-'})
                      </span>
                      <span className={z.isSuspiciousZero ? 'text-amber-700 dark:text-amber-300 font-black' : 'text-slate-500'}>
                        R$ 0,00 {z.isSuspiciousZero ? `(hab. ${formatCents(z.referenceUnitCents)})` : '(cortesia/aviso)'}
                      </span>
                    </div>
                    <p className="text-slate-500 dark:text-[#8696a0]">
                      {z.timeStr || '--:--'} • Garçom: {z.waiter || '-'} • Op: {z.operator || '-'}
                    </p>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
