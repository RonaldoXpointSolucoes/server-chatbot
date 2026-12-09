import React, { useState } from 'react';
import {
  Award,
  Clock,
  CreditCard,
  Flame,
  Layers,
  Monitor,
  Receipt,
  ShieldAlert,
  ShieldCheck,
  ShoppingBag,
  TrendingDown,
  TrendingUp,
  UserCheck,
  Users,
  Wallet
} from 'lucide-react';
import {
  CashAbcMenuItem,
  CashAuditInsights,
  CashComboIntelligenceSummary,
  CashEmployeeRiskMetric,
  CashFiscalHealthSummary,
  CashHourBucket,
  CashMultiSessionBiData,
  CashOutflowCategoryStat,
  CashRealChannelStat,
  CashStaffAccountLedger,
  CashTerminalAuditMetric,
  CashWaterfallSummary,
  formatCents
} from '../../types/cashReconciliation';
import { WEEKDAY_ORDER_MON_FIRST } from '../../utils/cashExecutiveBiHelper.mjs';

function fmtPct(pct: number | null | undefined, digits = 1): string {
  return `${Number(pct || 0).toFixed(digits).replace('.', ',')}%`;
}

function AbcBadge({ abcClass }: { abcClass: 'A' | 'B' | 'C' }) {
  const cls =
    abcClass === 'A'
      ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/35'
      : abcClass === 'B'
        ? 'bg-cyan-500/15 text-cyan-700 dark:text-cyan-300 border-cyan-500/35'
        : 'bg-slate-500/15 text-slate-600 dark:text-slate-300 border-slate-400/30';
  return (
    <span className={`px-1.5 py-0.5 rounded border text-[9.5px] font-black uppercase ${cls}`}>
      {abcClass}
    </span>
  );
}

export function FiscalHealthCard({ fiscal }: { fiscal: CashFiscalHealthSummary }) {
  const tone =
    fiscal.status === 'ok'
      ? {
          border: 'border-emerald-500/30 bg-emerald-500/5',
          badge: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/35',
          label: 'Cobertura Saudável',
          bar: 'bg-emerald-500'
        }
      : fiscal.status === 'attention'
        ? {
            border: 'border-amber-500/35 bg-amber-500/5',
            badge: 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/35',
            label: 'Atenção Fiscal',
            bar: 'bg-amber-500'
          }
        : fiscal.status === 'critical'
          ? {
              border: 'border-rose-500/35 bg-rose-500/5',
              badge: 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/35',
              label: 'Exposição Alta',
              bar: 'bg-rose-500'
            }
          : {
              border: 'border-slate-200 dark:border-[#2a3942] bg-slate-50/70 dark:bg-[#111b21]/60',
              badge: 'bg-slate-200 dark:bg-[#2a3942] text-slate-600 dark:text-[#aebac1] border-slate-300 dark:border-[#2a3942]',
              label: 'Sem Fita .TXT',
              bar: 'bg-slate-400'
            };

  return (
    <div className={`rounded-2xl border ${tone.border} p-4 space-y-3`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <div className="w-8 h-8 rounded-xl bg-white/80 dark:bg-[#111b21] border border-slate-200/80 dark:border-[#2a3942] flex items-center justify-center shrink-0">
            <Receipt size={16} className="text-[#00a884]" />
          </div>
          <div className="min-w-0">
            <h4 className="text-xs font-black uppercase tracking-wider text-slate-800 dark:text-white truncate">
              Termômetro Fiscal (NFC-e / SAT)
            </h4>
            <p className="text-[10.5px] text-slate-500 dark:text-[#8696a0] truncate">
              Cupons emitidos na Fita .TXT × Faturamento & Lastro Digital
            </p>
          </div>
        </div>
        <span className={`px-2.5 py-0.5 rounded-full border text-[10.5px] font-black ${tone.badge}`}>
          {tone.label}
        </span>
      </div>

      {!fiscal.hasFiscalData ? (
        <p className="text-xs text-slate-600 dark:text-[#aebac1]">{fiscal.headline}</p>
      ) : (
        <>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
            <div className="rounded-xl bg-white/85 dark:bg-[#111b21]/80 border border-slate-200/70 dark:border-[#2a3942] p-2.5">
              <p className="text-[10px] font-bold uppercase text-slate-500 dark:text-[#8696a0]">Cobertura NFC-e</p>
              <p className="text-lg font-black text-slate-900 dark:text-white tabular-nums">{fmtPct(fiscal.fiscalCoveragePct)}</p>
            </div>
            <div className="rounded-xl bg-white/85 dark:bg-[#111b21]/80 border border-slate-200/70 dark:border-[#2a3942] p-2.5">
              <p className="text-[10px] font-bold uppercase text-slate-500 dark:text-[#8696a0]">Cupons ({fiscal.couponsCount}x)</p>
              <p className="text-sm font-black text-emerald-600 dark:text-emerald-400 tabular-nums">{formatCents(fiscal.couponsCents)}</p>
              {fiscal.avgCouponCents > 0 && (
                <p className="text-[10px] text-slate-500 dark:text-[#8696a0] tabular-nums">Médio: {formatCents(fiscal.avgCouponCents)}</p>
              )}
            </div>
            <div className="rounded-xl bg-white/85 dark:bg-[#111b21]/80 border border-slate-200/70 dark:border-[#2a3942] p-2.5">
              <p className="text-[10px] font-bold uppercase text-slate-500 dark:text-[#8696a0]">Sem Emissão Est.</p>
              <p className="text-sm font-black text-amber-600 dark:text-amber-400 tabular-nums">{formatCents(fiscal.unissuedEstimateCents)}</p>
            </div>
            <div className="rounded-xl bg-white/85 dark:bg-[#111b21]/80 border border-slate-200/70 dark:border-[#2a3942] p-2.5">
              <p className="text-[10px] font-bold uppercase text-slate-500 dark:text-[#8696a0]">Déficit vs Digital</p>
              <p
                className={`text-sm font-black tabular-nums ${
                  fiscal.digitalExposureCents > 0 ? 'text-rose-600 dark:text-rose-400' : 'text-emerald-600 dark:text-emerald-400'
                }`}
              >
                {fiscal.digitalExposureCents > 0 ? formatCents(fiscal.digitalExposureCents) : 'Coberto'}
              </p>
            </div>
          </div>

          <div className="space-y-1">
            <div className="h-2.5 w-full rounded-full bg-slate-200/80 dark:bg-[#111b21] overflow-hidden">
              <div
                className={`h-full rounded-full transition-all duration-500 ${tone.bar}`}
                style={{ width: `${Math.max(2, Math.min(100, Math.round(fiscal.fiscalCoveragePct)))}%` }}
              />
            </div>
            <p className="text-[11px] text-slate-600 dark:text-[#aebac1]">{fiscal.headline}</p>
          </div>
        </>
      )}
    </div>
  );
}

export function CashWaterfallCard({ waterfall }: { waterfall: CashWaterfallSummary }) {
  const base = Math.max(1, waterfall.potentialGrossCents, waterfall.receiptsTotalCents);

  return (
    <div className="rounded-2xl border border-slate-200/80 dark:border-[#2a3942] bg-white/90 dark:bg-[#202c33]/90 p-4 space-y-3 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <div className="w-8 h-8 rounded-xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center shrink-0">
            <Wallet size={16} className="text-emerald-600 dark:text-emerald-400" />
          </div>
          <div className="min-w-0">
            <h4 className="text-xs font-black uppercase tracking-wider text-slate-800 dark:text-white truncate">
              Cascata de Caixa Real ("Quanto Sobrou?")
            </h4>
            <p className="text-[10.5px] text-slate-500 dark:text-[#8696a0] truncate">
              Da venda potencial até o caixa operacional após taxas, consumo equipe e fornecedores
            </p>
          </div>
        </div>
        <div className="text-right tabular-nums">
          <span className="text-[10px] font-black uppercase text-slate-500 dark:text-[#8696a0] block">
            Margem Operacional de Caixa
          </span>
          <span
            className={`text-sm font-black ${
              waterfall.netOperationalCashCents >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'
            }`}
          >
            {formatCents(waterfall.netOperationalCashCents)} ({fmtPct(waterfall.netMarginPct)})
          </span>
        </div>
      </div>

      <div className="space-y-2">
        {waterfall.steps.map((step) => {
          const abs = Math.abs(step.amountCents);
          const pct = Math.min(100, Math.max(abs > 0 ? 3 : 0, Math.round((abs / base) * 100)));
          const barClass =
            step.kind === 'base'
              ? 'bg-slate-400 dark:bg-slate-500'
              : step.kind === 'pre_loss'
                ? 'bg-amber-500'
                : step.kind === 'subtotal'
                  ? 'bg-cyan-500'
                  : step.kind === 'cost'
                    ? 'bg-rose-500'
                    : step.amountCents >= 0
                      ? 'bg-[#00a884]'
                      : 'bg-rose-600';
          const textClass =
            step.kind === 'result'
              ? step.amountCents >= 0
                ? 'text-emerald-600 dark:text-emerald-400 font-black'
                : 'text-rose-600 dark:text-rose-400 font-black'
              : step.kind === 'cost' || step.kind === 'pre_loss'
                ? 'text-rose-600 dark:text-rose-400 font-bold'
                : 'text-slate-900 dark:text-white font-bold';

          return (
            <div
              key={step.key}
              className={`rounded-xl px-3 py-2 ${
                step.kind === 'result'
                  ? 'bg-[#00a884]/10 border border-[#00a884]/35'
                  : step.kind === 'subtotal'
                    ? 'bg-slate-50 dark:bg-[#111b21]/80 border border-slate-200/70 dark:border-[#2a3942]'
                    : 'bg-slate-50/60 dark:bg-[#111b21]/40'
              }`}
            >
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className={`truncate ${step.kind === 'result' || step.kind === 'subtotal' ? 'font-black text-slate-900 dark:text-white' : 'text-slate-700 dark:text-[#d1d7db]'}`}>
                  {step.label}
                </span>
                <span className={`tabular-nums shrink-0 ${textClass}`}>
                  {step.amountCents < 0 ? `-${formatCents(Math.abs(step.amountCents))}` : formatCents(step.amountCents)}
                </span>
              </div>
              <div className="h-1.5 w-full rounded-full bg-slate-200/70 dark:bg-[#111b21] overflow-hidden mt-1.5">
                <div className={`h-full rounded-full ${barClass}`} style={{ width: `${pct}%` }} />
              </div>
            </div>
          );
        })}
      </div>

      {waterfall.discountsRepresentFeeRemovalsOnly && Number(waterfall.phantomDiscountCents || 0) > 0 && (
        <div className="rounded-xl bg-cyan-500/10 border border-cyan-500/30 px-3 py-2 text-[11px] text-cyan-800 dark:text-cyan-200">
          Os <strong>{formatCents(waterfall.phantomDiscountCents)}</strong> exibidos como "Descontos 10%" na fita correspondem a isenções da taxa de serviço 10% (equipe / atraso), portanto não foram descontados em duplicidade como desconto de produto.
        </div>
      )}
    </div>
  );
}

export function MenuAbcAndComplementsCard({
  subGroups,
  topProducts,
  channels,
  realChannels,
  selfServiceSharePct = 0,
  digitalChannelSharePct = 0,
  hasGenericGroupWarning = false,
  comboIntelligence,
  complementsCents,
  complementsSharePct,
  complementsByWaiter
}: {
  subGroups: CashAbcMenuItem[];
  topProducts: CashAbcMenuItem[];
  channels: Array<{ module: string; itemsCount: number; totalCents: number; ordersCount: number; sharePct: number; avgTicketCents: number }>;
  realChannels?: CashRealChannelStat[];
  selfServiceSharePct?: number;
  digitalChannelSharePct?: number;
  hasGenericGroupWarning?: boolean;
  comboIntelligence?: CashComboIntelligenceSummary;
  complementsCents: number;
  complementsSharePct: number;
  complementsByWaiter: Array<{ name: string; totalCents: number; count: number }>;
}) {
  const maxSubCents = subGroups[0]?.totalCents || 1;
  const maxProdCents = topProducts[0]?.totalCents || 1;
  const displayChannels = realChannels && realChannels.length > 0 ? realChannels : null;

  return (
    <div className="space-y-4">
      {/* Canais & Poder dos Adicionais */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-5 gap-2.5">
        <div className="rounded-2xl border border-indigo-500/30 bg-indigo-500/5 p-3.5 flex flex-col justify-between">
          <div>
            <p className="text-[10px] font-black uppercase text-indigo-600 dark:text-indigo-300 flex items-center gap-1">
              <Award size={12} /> Adicionais / Upsell
            </p>
            <p className="text-lg font-black text-indigo-700 dark:text-indigo-300 tabular-nums mt-1">
              {formatCents(complementsCents)}
            </p>
          </div>
          <p className="text-[10.5px] text-slate-600 dark:text-[#aebac1] mt-1">
            Representa <strong>{fmtPct(complementsSharePct)}</strong> da receita de itens
          </p>
        </div>

        {displayChannels
          ? displayChannels.slice(0, 6).map((ch) => (
              <div
                key={ch.channel}
                className="rounded-2xl border border-slate-200/80 dark:border-[#2a3942] bg-white/85 dark:bg-[#202c33]/85 p-3.5 flex flex-col justify-between"
              >
                <div className="flex items-center justify-between gap-1">
                  <span className="text-[10px] font-black uppercase text-slate-500 dark:text-[#8696a0] flex items-center gap-1 truncate">
                    <Layers size={11} className="shrink-0" /> {ch.label}
                  </span>
                  <span className={`px-1.5 py-0.5 rounded text-[10px] font-black tabular-nums shrink-0 ${
                    ch.isSelfService
                      ? 'bg-cyan-500/15 text-cyan-700 dark:text-cyan-300'
                      : 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                  }`}>
                    {fmtPct(ch.sharePct)}
                  </span>
                </div>
                <p className="text-base font-black text-slate-900 dark:text-white tabular-nums mt-1">
                  {formatCents(ch.totalCents)}
                </p>
                <p className="text-[10.5px] text-slate-500 dark:text-[#8696a0] tabular-nums">
                  {ch.ordersCount > 0 ? `${ch.ordersCount} ped. • Médio ${formatCents(ch.avgTicketCents)}` : 'Receita do canal'}
                </p>
              </div>
            ))
          : channels.slice(0, 4).map((ch) => (
              <div
                key={ch.module}
                className="rounded-2xl border border-slate-200/80 dark:border-[#2a3942] bg-white/85 dark:bg-[#202c33]/85 p-3.5 flex flex-col justify-between"
              >
                <div className="flex items-center justify-between gap-1">
                  <span className="text-[10px] font-black uppercase text-slate-500 dark:text-[#8696a0] flex items-center gap-1">
                    <Layers size={11} /> {ch.module}
                  </span>
                  <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 text-[10px] font-black tabular-nums">
                    {fmtPct(ch.sharePct)}
                  </span>
                </div>
                <p className="text-base font-black text-slate-900 dark:text-white tabular-nums mt-1">
                  {formatCents(ch.totalCents)}
                </p>
                <p className="text-[10.5px] text-slate-500 dark:text-[#8696a0] tabular-nums">
                  {ch.ordersCount > 0
                    ? `${ch.ordersCount} ped. • Médio ${formatCents(ch.avgTicketCents)}`
                    : `${ch.itemsCount} item(ns)`}
                </p>
              </div>
            ))}
      </div>

      {(selfServiceSharePct > 0 || digitalChannelSharePct > 0 || hasGenericGroupWarning) && (
        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] rounded-xl bg-slate-50 dark:bg-[#111b21]/70 border border-slate-200/80 dark:border-[#2a3942] px-3.5 py-2">
          <div className="flex flex-wrap items-center gap-2">
            {selfServiceSharePct > 0 && (
              <span className="px-2 py-0.5 rounded-full bg-cyan-500/15 text-cyan-700 dark:text-cyan-300 font-black">
                Autoatendimento / Online: {fmtPct(selfServiceSharePct)}
              </span>
            )}
            {digitalChannelSharePct > 0 && (
              <span className="px-2 py-0.5 rounded-full bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 font-black">
                Mix Canais Digitais + Delivery: {fmtPct(digitalChannelSharePct)}
              </span>
            )}
          </div>
          {hasGenericGroupWarning && (
            <span className="text-[10.5px] text-slate-500 dark:text-[#8696a0]">
              Curva ABC organizada por <strong>Sub-Grupo</strong> (PDV exportou Grupo="DIVERSOS" genérico)
            </span>
          )}
        </div>
      )}

      {/* Curva ABC Subgrupos vs Top Produtos */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="rounded-2xl border border-slate-200/80 dark:border-[#2a3942] bg-white/90 dark:bg-[#202c33]/90 p-4 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <h4 className="text-xs font-black uppercase tracking-wider text-slate-700 dark:text-[#e9edef] flex items-center gap-1.5">
              <Layers size={14} className="text-cyan-500" /> Curva ABC por Subgrupo / Categoria ({subGroups.length})
            </h4>
            <span className="text-[10px] font-bold text-slate-500 dark:text-[#8696a0]">Pareto 80 / 95%</span>
          </div>

          {subGroups.length === 0 ? (
            <p className="text-xs text-slate-400">Importe o relatório de Itens Vendidos para ver os subgrupos.</p>
          ) : (
            <div className="space-y-2 max-h-80 overflow-y-auto pr-1">
              {subGroups.slice(0, 14).map((g) => (
                <div key={g.name} className="space-y-1">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <AbcBadge abcClass={g.abcClass} />
                      <span className="font-bold text-slate-800 dark:text-[#e9edef] truncate">{g.name}</span>
                      <span className="text-[10px] text-slate-500 dark:text-[#8696a0] shrink-0">({g.qty}x)</span>
                    </div>
                    <div className="flex items-center gap-2 shrink-0 tabular-nums">
                      <span className="text-[10.5px] font-bold text-slate-500 dark:text-[#8696a0]">{fmtPct(g.sharePct)}</span>
                      <strong className="text-slate-900 dark:text-white">{formatCents(g.totalCents)}</strong>
                    </div>
                  </div>
                  <div className="h-1.5 w-full rounded-full bg-slate-200/70 dark:bg-[#111b21] overflow-hidden">
                    <div
                      className={`h-full rounded-full ${g.abcClass === 'A' ? 'bg-[#00a884]' : g.abcClass === 'B' ? 'bg-cyan-500' : 'bg-slate-400'}`}
                      style={{ width: `${Math.max(3, Math.round((g.totalCents / maxSubCents) * 100))}%` }}
                    />
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="rounded-2xl border border-slate-200/80 dark:border-[#2a3942] bg-white/90 dark:bg-[#202c33]/90 p-4 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <h4 className="text-xs font-black uppercase tracking-wider text-slate-700 dark:text-[#e9edef] flex items-center gap-1.5">
              <ShoppingBag size={14} className="text-emerald-500" /> Curva ABC de Produtos ({topProducts.length})
            </h4>
            {complementsByWaiter.length > 0 && (
              <span className="text-[10.5px] font-bold text-indigo-500">
                Top Upsell: {complementsByWaiter[0].name}
              </span>
            )}
          </div>

          {topProducts.length === 0 ? (
            <p className="text-xs text-slate-400">Importe o relatório de Itens Vendidos para ranquear produtos.</p>
          ) : (
            <div className="space-y-2 max-h-80 overflow-y-auto pr-1">
              {topProducts.slice(0, 14).map((p) => (
                <div key={p.name} className="space-y-1">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <AbcBadge abcClass={p.abcClass} />
                      <span className="font-bold text-slate-800 dark:text-[#e9edef] truncate">{p.name}</span>
                      <span className="text-[10px] text-slate-500 dark:text-[#8696a0] shrink-0">({p.qty}x)</span>
                    </div>
                    <div className="flex items-center gap-2 shrink-0 tabular-nums">
                      <span className="text-[10.5px] font-bold text-slate-500 dark:text-[#8696a0]">{fmtPct(p.sharePct)}</span>
                      <strong className="text-emerald-600 dark:text-emerald-400">{formatCents(p.totalCents)}</strong>
                    </div>
                  </div>
                  <div className="h-1.5 w-full rounded-full bg-slate-200/70 dark:bg-[#111b21] overflow-hidden">
                    <div
                      className={`h-full rounded-full ${p.abcClass === 'A' ? 'bg-emerald-500' : p.abcClass === 'B' ? 'bg-cyan-500' : 'bg-slate-400'}`}
                      style={{ width: `${Math.max(3, Math.round((p.totalCents / maxProdCents) * 100))}%` }}
                    />
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {comboIntelligence && comboIntelligence.totalCombosQty > 0 && (
        <div className="rounded-2xl border border-indigo-500/25 bg-indigo-500/5 p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="text-xs font-black uppercase tracking-wider text-indigo-700 dark:text-indigo-300 flex items-center gap-1.5">
              <Flame size={14} className="text-indigo-500" /> Raio-X dos Combos ({comboIntelligence.totalCombosQty} vendido(s) • {formatCents(comboIntelligence.totalCombosCents)})
            </h4>
            <span className="text-[10px] font-bold text-slate-500 dark:text-[#8696a0]">
              Desmontagem automática de lanches, acompanhamentos, bebidas, molhos & ponto da carne
            </span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5 text-xs">
            {[
              { title: 'Lanches Principais', items: comboIntelligence.burgers },
              { title: 'Acompanhamentos', items: comboIntelligence.sides },
              { title: 'Bebidas', items: comboIntelligence.drinks },
              { title: 'Molhos', items: comboIntelligence.sauces },
              { title: 'Ponto da Carne', items: comboIntelligence.doneness }
            ]
              .filter((b) => b.items.length > 0)
              .map((bucket) => (
                <div
                  key={bucket.title}
                  className="rounded-xl bg-white/90 dark:bg-[#111b21]/80 border border-slate-200/80 dark:border-[#2a3942] p-3 space-y-1.5"
                >
                  <p className="text-[10px] font-black uppercase text-slate-500 dark:text-[#8696a0]">{bucket.title}</p>
                  <div className="space-y-1">
                    {bucket.items.slice(0, 5).map((item) => (
                      <div key={item.name} className="flex items-center justify-between gap-1.5 text-[11px]">
                        <span className="truncate font-semibold text-slate-800 dark:text-[#e9edef]">{item.name}</span>
                        <span className="shrink-0 tabular-nums font-bold text-indigo-600 dark:text-indigo-300">
                          {item.qty}x ({fmtPct(item.sharePct, 0)})
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
          </div>
        </div>
      )}
    </div>
  );
}

export function TeamBonusAndRiskTableCard({
  employees,
  terminals,
  reopenedTablesCount = 0,
  zeroPdvReceiptsCount = 0,
  criticalAlerts
}: {
  employees: CashEmployeeRiskMetric[];
  terminals: CashTerminalAuditMetric[];
  reopenedTablesCount?: number;
  zeroPdvReceiptsCount?: number;
  criticalAlerts?: CashAuditInsights['criticalAlerts'] | null;
}) {
  const [riskFilter, setRiskFilter] = useState<'all' | 'flagged' | 'commissions'>('all');

  const visibleEmployees = employees.filter((e) => {
    if (riskFilter === 'flagged') return !e.isUnknown && (e.riskLevel === 'critico' || e.riskLevel === 'atencao');
    if (riskFilter === 'commissions') return !e.isUnknown && (e.serviceFeeCents > 0 || e.bonusCents > 0 || e.waiterSalesCents > 0);
    return true;
  });

  const criticalCount = employees.filter((e) => !e.isUnknown && e.riskLevel === 'critico').length;
  const attentionCount = employees.filter((e) => !e.isUnknown && e.riskLevel === 'atencao').length;
  const totalBonusAndFeeCents = employees.reduce((s, e) => s + e.totalCommissionAndBonusCents, 0);

  return (
    <div className="space-y-4">
      <div className="rounded-2xl border border-slate-200/80 dark:border-[#2a3942] bg-white/90 dark:bg-[#202c33]/90 p-4 space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
          <div className="flex items-center gap-2">
            <div
              className={`w-8 h-8 rounded-xl border flex items-center justify-center shrink-0 ${
                criticalCount > 0
                  ? 'bg-rose-500/15 border-rose-500/35 text-rose-500'
                  : 'bg-[#00a884]/15 border-[#00a884]/35 text-[#00a884]'
              }`}
            >
              {criticalCount > 0 ? <ShieldAlert size={16} /> : <UserCheck size={16} />}
            </div>
            <div>
              <h4 className="text-xs font-black uppercase tracking-wider text-slate-800 dark:text-white">
                Equipe 360°: Comissões (10% + Bônus) & Radar Antifraude Proporcional
              </h4>
              <p className="text-[10.5px] text-slate-500 dark:text-[#8696a0]">
                Cruza vendas, taxa de serviço, bônus e taxas proporcionais (%) de cancelamentos, isenções e recebimentos zerados
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {criticalCount > 0 && (
              <span className="px-2 py-0.5 rounded-full bg-rose-500/15 border border-rose-500/35 text-rose-600 dark:text-rose-300 text-[10px] font-black">
                {criticalCount} Crítico(s)
              </span>
            )}
            {attentionCount > 0 && (
              <span className="px-2 py-0.5 rounded-full bg-amber-500/15 border border-amber-500/35 text-amber-700 dark:text-amber-300 text-[10px] font-black">
                {attentionCount} Atenção
              </span>
            )}
            {totalBonusAndFeeCents > 0 && (
              <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/35 text-emerald-700 dark:text-emerald-300 text-[10px] font-black tabular-nums">
                10% + Bônus: {formatCents(totalBonusAndFeeCents)}
              </span>
            )}
            {(reopenedTablesCount > 0 || zeroPdvReceiptsCount > 0) && (
              <span className="px-2 py-0.5 rounded-full bg-slate-100 dark:bg-[#111b21] border border-slate-200 dark:border-[#2a3942] text-slate-600 dark:text-[#aebac1] text-[10px] font-bold">
                {reopenedTablesCount} Reabertas • {zeroPdvReceiptsCount} R$ 0,00
              </span>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {[
            { key: 'all', label: `Toda Equipe (${employees.length})` },
            { key: 'commissions', label: 'Garçons & Comissões (10% + Bônus)' },
            { key: 'flagged', label: `Alertas de Risco (${criticalCount + attentionCount})` }
          ].map((tab) => (
            <button
              key={tab.key}
              type="button"
              onClick={() => setRiskFilter(tab.key as typeof riskFilter)}
              className={`px-3 py-1 rounded-xl text-[11px] font-bold border transition-all ${
                riskFilter === tab.key
                  ? 'border-[#00a884] bg-[#00a884]/15 text-[#008f6f] dark:text-[#00a884]'
                  : 'border-slate-200 dark:border-[#2a3942] bg-slate-50 dark:bg-[#111b21] text-slate-600 dark:text-[#aebac1]'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {visibleEmployees.length === 0 ? (
          <p className="text-xs text-slate-400 py-2">Nenhum colaborador encontrado neste filtro.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs border-collapse">
              <thead>
                <tr className="border-b border-slate-200 dark:border-[#2a3942] text-[10px] uppercase font-black text-slate-500 dark:text-[#8696a0]">
                  <th className="py-2 pr-3">Colaborador</th>
                  <th className="py-2 px-2 text-right">Venda Base</th>
                  <th className="py-2 px-2 text-right">10% + Bônus</th>
                  <th className="py-2 px-2 text-right">Cancel. %</th>
                  <th className="py-2 px-2 text-right">Isenção 10%</th>
                  <th className="py-2 px-2 text-right">Desc. %</th>
                  <th className="py-2 pl-2">Score & Sinais</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-[#2a3942]">
                {visibleEmployees.map((emp) => {
                  const badgeCls =
                    emp.riskLevel === 'critico'
                      ? 'bg-rose-500/15 text-rose-600 dark:text-rose-300 border-rose-500/35'
                      : emp.riskLevel === 'atencao'
                        ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/35'
                        : emp.riskLevel === 'normal'
                          ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/25'
                          : 'bg-slate-200/70 dark:bg-[#111b21] text-slate-500 border-slate-300 dark:border-[#2a3942]';

                  return (
                    <tr key={emp.key} className="hover:bg-slate-50/70 dark:hover:bg-[#111b21]/50">
                      <td className="py-2.5 pr-3">
                        <p className="font-bold text-slate-900 dark:text-white">{emp.name}</p>
                        <p className="text-[10px] text-slate-500 dark:text-[#8696a0]">
                          {emp.roles.join(' / ') || 'PDV'} • {emp.ordersCount || emp.itemsCount} reg.
                        </p>
                      </td>
                      <td className="py-2.5 px-2 text-right tabular-nums font-bold text-slate-800 dark:text-[#e9edef]">
                        {formatCents(emp.salesBaseCents)}
                      </td>
                      <td className="py-2.5 px-2 text-right tabular-nums">
                        <span className="font-black text-emerald-600 dark:text-emerald-400">
                          {formatCents(emp.totalCommissionAndBonusCents)}
                        </span>
                        {emp.bonusCents > 0 && (
                          <span className="block text-[9.5px] text-indigo-500 font-bold">
                            Bônus {formatCents(emp.bonusCents)}
                          </span>
                        )}
                        {emp.officialCommissionCents !== null && emp.officialCommissionCents !== undefined && (
                          <span className="block text-[9.5px] text-slate-500 dark:text-[#8696a0]">
                            Comissão Fita: {formatCents(emp.officialCommissionCents)}
                          </span>
                        )}
                      </td>
                      <td className="py-2.5 px-2 text-right tabular-nums">
                        <span className={emp.cancelRatePct >= 3 ? 'font-black text-rose-600 dark:text-rose-400' : 'text-slate-600 dark:text-[#aebac1]'}>
                          {fmtPct(emp.cancelRatePct)}
                        </span>
                        {emp.cancelsCount > 0 && (
                          <span className="block text-[9.5px] text-slate-500">{emp.cancelsCount}x ({formatCents(emp.cancelsCents)})</span>
                        )}
                      </td>
                      <td className="py-2.5 px-2 text-right tabular-nums">
                        <span className={emp.feeRemovalRatePct >= 10 ? 'font-black text-amber-600 dark:text-amber-400' : 'text-slate-600 dark:text-[#aebac1]'}>
                          {fmtPct(emp.feeRemovalRatePct)}
                        </span>
                        {(emp.feeRemovalsCustomerCount ?? emp.feeRemovalsCount) > 0 && (
                          <span className="block text-[9.5px] text-amber-600 dark:text-amber-300">
                            {emp.feeRemovalsCustomerCount ?? emp.feeRemovalsCount}x real (-{formatCents(emp.estimatedLostFeeCents)})
                          </span>
                        )}
                        {Number(emp.feeRemovalsInternalCount || 0) > 0 && (
                          <span className="block text-[9.5px] text-slate-400">
                            {emp.feeRemovalsInternalCount}x interno/equipe
                          </span>
                        )}
                      </td>
                      <td className="py-2.5 px-2 text-right tabular-nums">
                        <span className={emp.discountRatePct >= 4 ? 'font-black text-amber-600 dark:text-amber-400' : 'text-slate-600 dark:text-[#aebac1]'}>
                          {fmtPct(emp.discountRatePct)}
                        </span>
                        {emp.discountsCount > 0 && (
                          <span className="block text-[9.5px] text-slate-500">{emp.discountsCount}x</span>
                        )}
                      </td>
                      <td className="py-2.5 pl-2">
                        <div className="flex flex-wrap items-center gap-1">
                          <span className={`px-2 py-0.5 rounded-full border text-[10px] font-black uppercase ${badgeCls}`}>
                            {emp.riskLevel === 'critico' ? `Crítico (${emp.riskScore})` : emp.riskLevel === 'atencao' ? `Atenção (${emp.riskScore})` : emp.riskLevel === 'normal' ? 'Normal' : 'Info'}
                          </span>
                          {emp.riskFlags.slice(0, 2).map((flag, idx) => (
                            <span key={idx} className="text-[10px] text-slate-600 dark:text-[#aebac1]">
                              • {flag}
                            </span>
                          ))}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Auditoria por Terminal / Caixa PDV */}
      {terminals.length > 0 && (
        <div className="rounded-2xl border border-slate-200/80 dark:border-[#2a3942] bg-white/90 dark:bg-[#202c33]/90 p-4 space-y-2.5">
          <h4 className="text-xs font-black uppercase tracking-wider text-slate-700 dark:text-[#e9edef] flex items-center gap-1.5">
            <Monitor size={14} className="text-indigo-500" /> Auditoria por Terminal / Máquina PDV ({terminals.length})
          </h4>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
            {terminals.map((t) => (
              <div
                key={t.key}
                className="rounded-xl border border-slate-200/80 dark:border-[#2a3942] bg-slate-50/75 dark:bg-[#111b21]/75 p-3 space-y-1.5 text-xs"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <span className="font-black text-slate-900 dark:text-white truncate block">{t.name}</span>
                    {t.deviceRole && (
                      <span className="text-[9.5px] font-bold uppercase text-indigo-500 dark:text-indigo-300">{t.deviceRole}</span>
                    )}
                  </div>
                  <span className="font-black text-emerald-600 dark:text-emerald-400 tabular-nums shrink-0">
                    {formatCents(t.salesCents)}
                  </span>
                </div>
                <p className="text-[10.5px] text-slate-500 dark:text-[#8696a0] tabular-nums">
                  {t.ordersCount} atend. • Troco apurado: {formatCents(t.changeTotalCents)}
                </p>
                {t.paymentMix && (t.paymentMix.pixCents > 0 || t.paymentMix.creditoCents > 0 || t.paymentMix.debitoCents > 0 || t.paymentMix.dinheiroCents > 0) && (
                  <div className="flex flex-wrap gap-1 text-[9.5px] font-bold tabular-nums">
                    {t.paymentMix.pixCents > 0 && <span className="px-1.5 py-0.5 rounded bg-cyan-500/10 text-cyan-700 dark:text-cyan-300">PIX {formatCents(t.paymentMix.pixCents)}</span>}
                    {t.paymentMix.creditoCents > 0 && <span className="px-1.5 py-0.5 rounded bg-indigo-500/10 text-indigo-700 dark:text-indigo-300">Créd {formatCents(t.paymentMix.creditoCents)}</span>}
                    {t.paymentMix.debitoCents > 0 && <span className="px-1.5 py-0.5 rounded bg-violet-500/10 text-violet-700 dark:text-violet-300">Déb {formatCents(t.paymentMix.debitoCents)}</span>}
                    {t.paymentMix.dinheiroCents > 0 && <span className="px-1.5 py-0.5 rounded bg-emerald-500/10 text-emerald-700 dark:text-emerald-300">Din {formatCents(t.paymentMix.dinheiroCents)}</span>}
                  </div>
                )}
                {(t.cancelsCount > 0 || t.blankReceiptsCount > 0 || Number(t.blankOperatorCount || 0) > 0 || t.zeroReceiptsCount > 0 || t.atypicalChangeCount > 0) && (
                  <p className="text-[10px] font-bold text-amber-600 dark:text-amber-300">
                    {Number(t.blankOperatorCount || 0) > 0 ? `${t.blankOperatorCount}x s/ operador (${formatCents(t.blankOperatorCents || 0)}) ` : ''}
                    {t.cancelsCount > 0 ? `• ${t.cancelsCount} cancel. (${formatCents(t.cancelsCents)}) ` : ''}
                    {t.blankReceiptsCount > 0 ? `• ${t.blankReceiptsCount} rec. branco ` : ''}
                    {t.zeroReceiptsCount > 0 ? `• ${t.zeroReceiptsCount} R$ 0,00 ` : ''}
                    {t.atypicalChangeCount > 0 ? `• ${t.atypicalChangeCount} troco ≥ R$ 150` : ''}
                  </p>
                )}
              </div>
            ))}
          </div>
          {criticalAlerts && (criticalAlerts.rapidPdvDuplicates.length > 0 || criticalAlerts.manualAdjustmentItems.length > 0) && (
            <div className="mt-2 pt-2 border-t border-slate-100 dark:border-[#2a3942] flex flex-wrap gap-2 text-[10.5px]">
              {criticalAlerts.rapidPdvDuplicates.length > 0 && (
                <span className="px-2 py-0.5 rounded-full bg-rose-500/15 text-rose-700 dark:text-rose-300 font-bold">
                  {criticalAlerts.rapidPdvDuplicates.length} duplicidade(s) rápida(s) ≤ 15s
                </span>
              )}
              {criticalAlerts.manualAdjustmentItems.length > 0 && (
                <span className="px-2 py-0.5 rounded-full bg-cyan-500/15 text-cyan-700 dark:text-cyan-300 font-bold">
                  {criticalAlerts.manualAdjustmentItems.length} item(ns) ajuste manual (Totem/Coringa)
                </span>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function HourlyHeatmapCard({
  hours,
  peakHour,
  lateNightCancelsCount = 0,
  lateNightCancelsCents = 0,
  byTurn = [],
  multiSessionHeatmap
}: {
  hours: CashHourBucket[];
  peakHour: CashHourBucket | null;
  lateNightCancelsCount?: number;
  lateNightCancelsCents?: number;
  byTurn?: Array<{ turn: string; ordersCount: number; itemsCount: number; salesCents: number; cancelsCount: number; cancelsCents: number }>;
  multiSessionHeatmap?: CashMultiSessionBiData['heatmap'];
}) {
  const activeHours = hours.filter((h) => h.salesCents > 0 || h.ordersCount > 0 || h.cancelledCount > 0);
  const activeMatrixHours = multiSessionHeatmap
    ? multiSessionHeatmap.hours.filter((h) => h.salesCents > 0 || h.ordersCount > 0 || h.cancelledCount > 0).map((h) => h.hour)
    : [];
  const matrixHourMin = activeMatrixHours.length > 0 ? Math.max(0, Math.min(...activeMatrixHours)) : 10;
  const matrixHourMax = activeMatrixHours.length > 0 ? Math.min(23, Math.max(...activeMatrixHours)) : 23;
  const displayMatrixHours: number[] = [];
  for (let h = matrixHourMin; h <= matrixHourMax; h++) displayMatrixHours.push(h);

  return (
    <div className="space-y-4">
      <div className="rounded-2xl border border-slate-200/80 dark:border-[#2a3942] bg-white/90 dark:bg-[#202c33]/90 p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <div className="w-8 h-8 rounded-xl bg-amber-500/15 border border-amber-500/35 flex items-center justify-center shrink-0">
              <Flame size={16} className="text-amber-500" />
            </div>
            <div>
              <h4 className="text-xs font-black uppercase tracking-wider text-slate-800 dark:text-white">
                Mapa de Calor por Horário, Pico & Turnos
              </h4>
              <p className="text-[10.5px] text-slate-500 dark:text-[#8696a0]">
                Distribuição de vendas, ticket médio e ocorrências sensíveis hora a hora
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {peakHour && (
              <span className="px-2.5 py-1 rounded-full bg-emerald-500/15 border border-emerald-500/30 text-emerald-700 dark:text-emerald-300 text-[10.5px] font-black tabular-nums">
                Pico: {peakHour.hourLabel} ({formatCents(peakHour.salesCents)})
              </span>
            )}
            {lateNightCancelsCount > 0 && (
              <span className="px-2.5 py-1 rounded-full bg-rose-500/15 border border-rose-500/30 text-rose-700 dark:text-rose-300 text-[10.5px] font-black tabular-nums">
                Pós-22h/Madrugada: {lateNightCancelsCount} cancel. ({formatCents(lateNightCancelsCents)})
              </span>
            )}
          </div>
        </div>

        {/* Gráfico por Hora */}
        {activeHours.length === 0 ? (
          <p className="text-xs text-slate-400">Sem registros com horário detalhado (PlanilhaRecebimento / Itens Vendidos).</p>
        ) : (
          <div className="space-y-1.5">
            {activeHours.map((h) => {
              const hasIncident = h.cancelledCount > 0 || h.feeRemovalsCount > 0;
              return (
                <div key={h.hour} className="grid grid-cols-[38px_1fr_auto] items-center gap-2.5 text-xs">
                  <span className="font-mono font-bold text-[11px] text-slate-600 dark:text-[#aebac1]">{h.hourLabel}</span>
                  <div className="h-3 rounded-full bg-slate-100 dark:bg-[#111b21] overflow-hidden relative">
                    <div
                      className={`h-full rounded-full transition-all ${
                        h.hour >= 22 || h.hour <= 5
                          ? 'bg-gradient-to-r from-amber-500 to-rose-500'
                          : 'bg-gradient-to-r from-[#00a884] to-cyan-500'
                      }`}
                      style={{ width: `${Math.max(4, h.intensityPct)}%` }}
                    />
                  </div>
                  <div className="flex items-center gap-2 tabular-nums shrink-0 text-[11px]">
                    <strong className="text-slate-900 dark:text-white">{formatCents(h.salesCents)}</strong>
                    {h.ordersCount > 0 && (
                      <span className="text-[10px] text-slate-500 hidden sm:inline">
                        ({h.ordersCount} ped. • Méd {formatCents(h.avgTicketCents)})
                      </span>
                    )}
                    {hasIncident && (
                      <span className="px-1.5 py-0.5 rounded bg-rose-500/15 text-rose-600 dark:text-rose-300 text-[9.5px] font-black">
                        {h.cancelledCount > 0 ? `${h.cancelledCount} cancel.` : ''}
                        {h.cancelledCount > 0 && h.feeRemovalsCount > 0 ? ' • ' : ''}
                        {h.feeRemovalsCount > 0 ? `${h.feeRemovalsCount} s/ 10%` : ''}
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* Turnos */}
        {byTurn.length > 0 && (
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 pt-2 border-t border-slate-200/70 dark:border-[#2a3942]">
            {byTurn.map((t) => (
              <div key={t.turn} className="rounded-xl bg-slate-50 dark:bg-[#111b21]/70 border border-slate-200/70 dark:border-[#2a3942] px-3 py-2 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-black uppercase text-[10.5px] text-slate-600 dark:text-[#aebac1]">Turno {t.turn}</span>
                  <strong className="text-emerald-600 dark:text-emerald-400 tabular-nums">{formatCents(t.salesCents)}</strong>
                </div>
                <p className="text-[10px] text-slate-500 dark:text-[#8696a0] tabular-nums mt-0.5">
                  {t.ordersCount} ped. • {t.itemsCount} itens{t.cancelsCount > 0 ? ` • ${t.cancelsCount} cancel. (${formatCents(t.cancelsCents)})` : ''}
                </p>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Matriz Dia da Semana × Hora (apenas no BI Multi-Sessões) */}
      {multiSessionHeatmap && displayMatrixHours.length > 0 && (
        <div className="rounded-2xl border border-slate-200/80 dark:border-[#2a3942] bg-white/90 dark:bg-[#202c33]/90 p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="text-xs font-black uppercase tracking-wider text-slate-800 dark:text-white flex items-center gap-1.5">
              <Clock size={14} className="text-cyan-500" /> Matriz Semanal: Dia da Semana × Hora
            </h4>
            {multiSessionHeatmap.bestWeekday && (
              <span className="px-2.5 py-0.5 rounded-full bg-cyan-500/15 text-cyan-700 dark:text-cyan-300 text-[10.5px] font-black tabular-nums">
                Dia Campeão: {multiSessionHeatmap.bestWeekday.label} ({formatCents(multiSessionHeatmap.bestWeekday.salesCents)})
              </span>
            )}
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-[10px] border-collapse">
              <thead>
                <tr>
                  <th className="py-1.5 px-2 text-left font-black uppercase text-slate-500 dark:text-[#8696a0]">Dia</th>
                  {displayMatrixHours.map((h) => (
                    <th key={h} className="py-1.5 px-1 text-center font-mono text-slate-500 dark:text-[#8696a0]">
                      {String(h).padStart(2, '0')}h
                    </th>
                  ))}
                  <th className="py-1.5 px-2 text-right font-black uppercase text-slate-500 dark:text-[#8696a0]">Total</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-[#2a3942]">
                {WEEKDAY_ORDER_MON_FIRST.map((dayIdx) => {
                  const wd = multiSessionHeatmap.weekdays[dayIdx];
                  return (
                    <tr key={dayIdx}>
                      <td className="py-1.5 px-2 font-black text-slate-800 dark:text-white whitespace-nowrap">{wd.label}</td>
                      {displayMatrixHours.map((h) => {
                        const cell = multiSessionHeatmap.cells[`${dayIdx}_${h}`];
                        const ratio = cell && multiSessionHeatmap.maxCellSalesCents > 0
                          ? cell.salesCents / multiSessionHeatmap.maxCellSalesCents
                          : 0;
                        const cellBg = !cell || cell.salesCents === 0
                          ? 'bg-slate-100/70 dark:bg-[#111b21]/50 text-slate-300 dark:text-slate-700'
                          : ratio >= 0.7
                            ? 'bg-emerald-500 text-white font-black'
                            : ratio >= 0.4
                              ? 'bg-emerald-500/55 text-slate-900 dark:text-white font-bold'
                              : ratio >= 0.15
                                ? 'bg-emerald-500/25 text-slate-800 dark:text-[#e9edef] font-semibold'
                                : 'bg-emerald-500/10 text-slate-700 dark:text-[#aebac1]';

                        return (
                          <td key={h} className="p-0.5 text-center">
                            <div
                              className={`rounded px-1 py-1.5 tabular-nums ${cellBg} ${cell?.cancelledCount > 0 ? 'ring-1 ring-rose-500/70' : ''}`}
                              title={
                                cell
                                  ? `${wd.label} ${String(h).padStart(2, '0')}h: ${formatCents(cell.salesCents)} (${cell.ordersCount} ped.${cell.cancelledCount > 0 ? `, ${cell.cancelledCount} cancel.` : ''})`
                                  : `${wd.label} ${String(h).padStart(2, '0')}h: sem movimento`
                              }
                            >
                              {cell && cell.salesCents > 0 ? Math.round(cell.salesCents / 100) : '·'}
                            </div>
                          </td>
                        );
                      })}
                      <td className="py-1.5 px-2 text-right font-black tabular-nums text-slate-900 dark:text-white whitespace-nowrap">
                        {formatCents(wd.salesCents)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className="text-[10px] text-slate-500 dark:text-[#8696a0]">
            Valores exibidos em R$ inteiros por célula; borda vermelha sinaliza horário com cancelamento registrado. Passe o mouse (ou toque) para detalhar.
          </p>
        </div>
      )}
    </div>
  );
}

export function DrawerOutflowsAndDebtorsCard({
  totalOutflowsCents,
  byCategory,
  topOutflows,
  recurringDebtors,
  staffAccountLedger,
  onInspectOutflowItem
}: {
  totalOutflowsCents: number;
  byCategory: CashOutflowCategoryStat[];
  topOutflows: Array<{ name: string; categoryLabel: string; count: number; totalCents: number }>;
  recurringDebtors?: CashMultiSessionBiData['recurringDebtors'];
  staffAccountLedger?: CashStaffAccountLedger;
  onInspectOutflowItem?: (item: { label: string; amountCents: number; count: number; categoryLabel: string }) => void;
}) {
  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
      <div className="rounded-2xl border border-slate-200/80 dark:border-[#2a3942] bg-white/90 dark:bg-[#202c33]/90 p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h4 className="text-xs font-black uppercase tracking-wider text-slate-800 dark:text-white flex items-center gap-1.5">
            <TrendingDown size={14} className="text-rose-500" /> Raio-X das Saídas da Gaveta (Fornecedores & Vales)
          </h4>
          <strong className="text-xs font-black text-rose-600 dark:text-rose-400 tabular-nums">
            {formatCents(totalOutflowsCents)}
          </strong>
        </div>

        {byCategory.length === 0 ? (
          <p className="text-xs text-slate-400">Nenhuma despesa operacional paga em dinheiro da gaveta.</p>
        ) : (
          <div className="space-y-2.5">
            {byCategory.map((cat) => (
              <div key={cat.key} className="space-y-1">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="font-bold text-slate-800 dark:text-[#e9edef] truncate">
                    {cat.label} <span className="text-[10px] text-slate-500">({cat.count}x)</span>
                  </span>
                  <span className="tabular-nums font-black text-rose-600 dark:text-rose-400">
                    {formatCents(cat.totalCents)} ({fmtPct(cat.sharePct)})
                  </span>
                </div>
                <div className="h-1.5 w-full rounded-full bg-slate-200/70 dark:bg-[#111b21] overflow-hidden">
                  <div className="h-full rounded-full bg-rose-500" style={{ width: `${Math.max(4, Math.round(cat.sharePct))}%` }} />
                </div>
              </div>
            ))}
            {topOutflows.length > 0 && (
              <div className="pt-2 border-t border-slate-100 dark:border-[#2a3942] space-y-1 max-h-48 overflow-y-auto">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-[10px] font-black uppercase text-slate-500 dark:text-[#8696a0]">Principais Lançamentos</p>
                  {onInspectOutflowItem && (
                    <span className="text-[10px] font-semibold text-indigo-500 dark:text-indigo-400">Clique p/ detalhar</span>
                  )}
                </div>
                {topOutflows.slice(0, 8).map((o) =>
                  onInspectOutflowItem ? (
                    <button
                      key={o.name}
                      type="button"
                      onClick={() =>
                        onInspectOutflowItem({
                          label: o.name,
                          amountCents: o.totalCents,
                          count: o.count,
                          categoryLabel: o.categoryLabel
                        })
                      }
                      className="w-full flex items-center justify-between gap-2 text-[11px] text-left rounded-lg px-2 py-1 hover:bg-indigo-500/10 transition-colors group"
                    >
                      <span className="truncate text-slate-700 dark:text-[#d1d7db] group-hover:text-indigo-500 dark:group-hover:text-indigo-300">
                        {o.name} ({o.count}x) <span className="opacity-70 text-[10px]">→</span>
                      </span>
                      <strong className="tabular-nums text-slate-900 dark:text-white shrink-0">{formatCents(o.totalCents)}</strong>
                    </button>
                  ) : (
                    <div key={o.name} className="flex items-center justify-between gap-2 text-[11px]">
                      <span className="truncate text-slate-700 dark:text-[#d1d7db]">{o.name} ({o.count}x)</span>
                      <strong className="tabular-nums text-slate-900 dark:text-white shrink-0">{formatCents(o.totalCents)}</strong>
                    </div>
                  )
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {staffAccountLedger ? (
        <div className="rounded-2xl border border-slate-200/80 dark:border-[#2a3942] bg-white/90 dark:bg-[#202c33]/90 p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="text-xs font-black uppercase tracking-wider text-slate-800 dark:text-white flex items-center gap-1.5">
              <Users size={14} className="text-amber-500" /> Conta-Corrente Equipe, Pendentes & Vales
            </h4>
            {staffAccountLedger.totalPendingCents > 0 && (
              <span className="px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-700 dark:text-amber-300 text-[10px] font-black">
                {fmtPct(staffAccountLedger.internalPendingSharePct, 0)} fiado da equipe
              </span>
            )}
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
            <div className="rounded-xl bg-slate-50 dark:bg-[#111b21]/80 border border-slate-200 dark:border-[#2a3942] p-2.5">
              <span className="text-[9.5px] font-black uppercase text-slate-500 block">Pend. Equipe</span>
              <strong className="text-sm font-black text-amber-600 dark:text-amber-400 tabular-nums">{formatCents(staffAccountLedger.staffPendingCents)}</strong>
            </div>
            <div className="rounded-xl bg-slate-50 dark:bg-[#111b21]/80 border border-slate-200 dark:border-[#2a3942] p-2.5">
              <span className="text-[9.5px] font-black uppercase text-slate-500 block">Quitações (PAGTO NP)</span>
              <strong className="text-sm font-black text-emerald-600 dark:text-emerald-400 tabular-nums">{formatCents(staffAccountLedger.receivedPendingTotalCents)}</strong>
            </div>
            <div className="rounded-xl bg-slate-50 dark:bg-[#111b21]/80 border border-slate-200 dark:border-[#2a3942] p-2.5">
              <span className="text-[9.5px] font-black uppercase text-slate-500 block">Cons. Interno (CMV)</span>
              <strong className="text-sm font-black text-cyan-600 dark:text-cyan-400 tabular-nums">
                {formatCents(staffAccountLedger.internalConsumptionCostCents > 0 ? staffAccountLedger.internalConsumptionCostCents : staffAccountLedger.internalConsumptionCents)}
              </strong>
            </div>
            <div className="rounded-xl bg-slate-50 dark:bg-[#111b21]/80 border border-slate-200 dark:border-[#2a3942] p-2.5">
              <span className="text-[9.5px] font-black uppercase text-slate-500 block">Vales Func.</span>
              <strong className="text-sm font-black text-rose-600 dark:text-rose-400 tabular-nums">{formatCents(staffAccountLedger.staffValesCents)}</strong>
            </div>
          </div>

          {recurringDebtors && recurringDebtors.length > 0 ? (
            <div className="divide-y divide-slate-100 dark:divide-[#2a3942] max-h-56 overflow-y-auto">
              {recurringDebtors.slice(0, 12).map((d) => (
                <div key={d.key} className="py-2 flex items-center justify-between gap-2 text-xs">
                  <div className="min-w-0">
                    <p className="font-bold text-slate-900 dark:text-white truncate">{d.name}</p>
                    <p className="text-[10px] text-slate-500 dark:text-[#8696a0]">
                      {d.occurrencesCount}x no período • Última: {d.lastSeenDate ? d.lastSeenDate.split('-').reverse().join('/') : '-'}
                    </p>
                  </div>
                  <div className="text-right tabular-nums shrink-0">
                    <strong className="text-amber-600 dark:text-amber-400">{formatCents(d.totalCents)}</strong>
                    <span className="block text-[10px] text-slate-500">Méd: {formatCents(d.avgCents)}</span>
                  </div>
                </div>
              ))}
            </div>
          ) : staffAccountLedger.pendingDebtors.length > 0 ? (
            <div className="divide-y divide-slate-100 dark:divide-[#2a3942] max-h-56 overflow-y-auto">
              {staffAccountLedger.pendingDebtors.map((d) => (
                <div key={d.key} className="py-1.5 flex items-center justify-between gap-2 text-xs">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span className={`px-1.5 py-0.5 rounded text-[9.5px] font-black ${d.isLikelyStaff ? 'bg-indigo-500/15 text-indigo-600 dark:text-indigo-300' : 'bg-slate-200 dark:bg-[#111b21] text-slate-600 dark:text-[#aebac1]'}`}>
                      {d.isLikelyStaff ? 'Equipe' : 'Externo'}
                    </span>
                    <span className="font-bold text-slate-800 dark:text-white truncate">{d.name}</span>
                  </div>
                  <strong className="text-amber-600 dark:text-amber-400 tabular-nums shrink-0">{formatCents(d.amountCents)}</strong>
                </div>
              ))}
            </div>
          ) : (
            <p className="text-xs text-slate-400">Nenhuma nota pendente nominal registrada no fechamento.</p>
          )}
        </div>
      ) : recurringDebtors ? (
        <div className="rounded-2xl border border-slate-200/80 dark:border-[#2a3942] bg-white/90 dark:bg-[#202c33]/90 p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h4 className="text-xs font-black uppercase tracking-wider text-slate-800 dark:text-white flex items-center gap-1.5">
              <Users size={14} className="text-amber-500" /> Radar de Fiado & Notas Pendentes Recorrentes ({recurringDebtors.length})
            </h4>
          </div>
          {recurringDebtors.length === 0 ? (
            <p className="text-xs text-slate-400">Nenhuma nota pendente nominal registrada no período.</p>
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-[#2a3942] max-h-72 overflow-y-auto">
              {recurringDebtors.slice(0, 15).map((d) => (
                <div key={d.key} className="py-2 flex items-center justify-between gap-2 text-xs">
                  <div className="min-w-0">
                    <p className="font-bold text-slate-900 dark:text-white truncate">{d.name}</p>
                    <p className="text-[10px] text-slate-500 dark:text-[#8696a0]">
                      {d.occurrencesCount}x no período • Última: {d.lastSeenDate ? d.lastSeenDate.split('-').reverse().join('/') : '-'}
                    </p>
                  </div>
                  <div className="text-right tabular-nums shrink-0">
                    <strong className="text-amber-600 dark:text-amber-400">{formatCents(d.totalCents)}</strong>
                    <span className="block text-[10px] text-slate-500">Méd: {formatCents(d.avgCents)}</span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}

export function AcquirerSavingsPeriodCard({ acquirerSavings }: { acquirerSavings: CashMultiSessionBiData['acquirerSavings'] }) {
  if (!acquirerSavings || acquirerSavings.sources.length === 0) return null;

  return (
    <div className="rounded-2xl border border-indigo-500/30 bg-gradient-to-br from-indigo-500/5 to-emerald-500/5 p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <CreditCard size={16} className="text-indigo-500" />
          <div>
            <h4 className="text-xs font-black uppercase tracking-wider text-slate-800 dark:text-white">
              Inteligência em Taxas de Maquininha (Período & Projeção Anual)
            </h4>
            <p className="text-[10.5px] text-slate-500 dark:text-[#8696a0]">
              Comparativo acumulado entre adquirentes por bandeira e modalidade
            </p>
          </div>
        </div>
        {acquirerSavings.hasMultipleSources && acquirerSavings.periodSavingsCents > 0 && (
          <div className="text-right tabular-nums">
            <span className="text-[10px] font-black uppercase text-emerald-600 dark:text-emerald-400 block">
              Economia Projetada (12 meses)
            </span>
            <strong className="text-base font-black text-emerald-600 dark:text-emerald-400">
              +{formatCents(acquirerSavings.projectedAnnualSavingsCents)}/ano
            </strong>
          </div>
        )}
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
        {acquirerSavings.sources.map((src) => (
          <div
            key={src.source}
            className="rounded-xl border border-slate-200/80 dark:border-[#2a3942] bg-white/85 dark:bg-[#111b21]/85 p-3 space-y-1 text-xs"
          >
            <div className="flex items-center justify-between gap-2">
              <strong className="text-slate-900 dark:text-white">{src.label}</strong>
              <span className="px-2 py-0.5 rounded-full bg-rose-500/10 text-rose-600 dark:text-rose-400 font-black tabular-nums text-[10.5px]">
                Taxa média {fmtPct(src.effectiveRatePct, 2)}
              </span>
            </div>
            <p className="text-[11px] text-slate-600 dark:text-[#aebac1] tabular-nums">
              Bruto: <strong>{formatCents(src.grossCents)}</strong> ({src.count}x) • Taxas: <strong className="text-rose-500">-{formatCents(src.feeCents)}</strong>
            </p>
            <p className="text-[10px] text-slate-500 dark:text-[#8696a0] tabular-nums">
              {src.debitRatePct !== null ? `Déb: ${fmtPct(src.debitRatePct, 2)}` : ''}
              {src.debitRatePct !== null && src.creditRatePct !== null ? ' • ' : ''}
              {src.creditRatePct !== null ? `Créd: ${fmtPct(src.creditRatePct, 2)}` : ''}
            </p>
          </div>
        ))}
      </div>

      {acquirerSavings.recommendations.length > 0 && (
        <div className="rounded-xl bg-emerald-500/10 border border-emerald-500/25 p-3 space-y-1 text-[11px] text-emerald-800 dark:text-emerald-200">
          <p className="font-black uppercase text-[10px] flex items-center gap-1">
            <TrendingUp size={12} /> Oportunidade de Economia Imediata (+{formatCents(acquirerSavings.periodSavingsCents)} no período / +{formatCents(acquirerSavings.projectedMonthlySavingsCents)}/mês)
          </p>
          {acquirerSavings.recommendations.slice(0, 3).map((rec, i) => (
            <p key={i}>• {rec}</p>
          ))}
        </div>
      )}
    </div>
  );
}

export function StatusOkBanner({ message }: { message: string }) {
  return (
    <div className="rounded-xl border border-emerald-500/25 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-700 dark:text-emerald-300 flex items-center gap-2">
      <ShieldCheck size={14} className="shrink-0" />
      <span>{message}</span>
    </div>
  );
}
