import React, { useMemo, useState } from 'react';
import {
  BarChart3,
  Calendar,
  CreditCard,
  Flame,
  Layers,
  Loader2,
  Receipt,
  RefreshCw,
  ShieldAlert,
  Users,
  Wallet
} from 'lucide-react';
import { CashSessionRow } from '../../services/cashReconciliationService';
import { CashMultiSessionBiData, formatCents } from '../../types/cashReconciliation';
import {
  BI_PERIOD_OPTIONS,
  aggregateMultiSessionCashBi
} from '../../utils/cashExecutiveBiHelper.mjs';
import { formatDateBr } from '../../utils/cashReconciliationServiceHelper.mjs';
import {
  AcquirerSavingsPeriodCard,
  CashWaterfallCard,
  DrawerOutflowsAndDebtorsCard,
  FiscalHealthCard,
  HourlyHeatmapCard,
  MenuAbcAndComplementsCard,
  TeamBonusAndRiskTableCard
} from './CashBiVisualWidgets';
import { CashOutflowOriginModal } from './CashOutflowOriginModal';

type BiSectionTabKey = 'cascata' | 'cardapio' | 'equipe' | 'heatmap' | 'gaveta';

interface CashExecutiveBiDashboardProps {
  sessions: CashSessionRow[];
  isLoading: boolean;
  errorMessage?: string | null;
  onRefresh: () => void;
}

export function CashExecutiveBiDashboard({
  sessions,
  isLoading,
  errorMessage,
  onRefresh
}: CashExecutiveBiDashboardProps) {
  const [periodKey, setPeriodKey] = useState<string>('30d');
  const [shiftFilter, setShiftFilter] = useState<string>('ALL');
  const [activeTab, setActiveTab] = useState<BiSectionTabKey>('cascata');
  const [selectedOutflowOrigin, setSelectedOutflowOrigin] = useState<any | null>(null);

  const biData = useMemo(
    () =>
      aggregateMultiSessionCashBi({
        sessions,
        periodKey,
        shiftFilter
      }) as CashMultiSessionBiData,
    [sessions, periodKey, shiftFilter]
  );

  const riskFlagCount = biData.fraudRadar.criticalCount + biData.fraudRadar.attentionCount;
  const subTabs: Array<{
    key: BiSectionTabKey;
    label: string;
    icon: React.ReactNode;
    badge?: string | number;
    badgeTone?: 'rose' | 'amber' | 'emerald';
  }> = [
    { key: 'cascata', label: 'Cascata (DRE) & Taxas', icon: <Wallet size={13} /> },
    {
      key: 'cardapio',
      label: 'Cardápio ABC & Canais',
      icon: <Layers size={13} />,
      badge: biData.menuEngineering.subGroups.length || undefined
    },
    {
      key: 'equipe',
      label: 'Equipe, 10% & Antifraude',
      icon: <ShieldAlert size={13} />,
      badge: riskFlagCount > 0 ? riskFlagCount : undefined,
      badgeTone: biData.fraudRadar.criticalCount > 0 ? 'rose' : 'amber'
    },
    {
      key: 'heatmap',
      label: 'Mapa de Calor Semanal',
      icon: <Flame size={13} />,
      badge: biData.heatmap.bestWeekday ? biData.heatmap.bestWeekday.label : undefined,
      badgeTone: 'emerald'
    },
    {
      key: 'gaveta',
      label: 'Fornecedores & Fiado',
      icon: <Users size={13} />,
      badge: biData.recurringDebtors.length || undefined,
      badgeTone: 'amber'
    }
  ];

  return (
    <div className="space-y-4">
      {/* Barra de Filtros de Período e Turno */}
      <div className="rounded-2xl border border-slate-200/80 dark:border-[#2a3942] bg-white/90 dark:bg-[#202c33]/90 backdrop-blur-md p-3.5 sm:p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-[10.5px] font-black uppercase text-slate-500 dark:text-[#8696a0] mr-1 flex items-center gap-1">
            <Calendar size={13} className="text-[#00a884]" /> Período:
          </span>
          {BI_PERIOD_OPTIONS.map((opt) => (
            <button
              key={opt.key}
              type="button"
              onClick={() => setPeriodKey(opt.key)}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold border transition-all ${
                periodKey === opt.key
                  ? 'border-[#00a884] bg-[#00a884] text-white shadow-sm'
                  : 'border-slate-200 dark:border-[#2a3942] bg-slate-50 dark:bg-[#111b21] text-slate-600 dark:text-[#aebac1] hover:border-[#00a884]/50'
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {biData.availableShifts.length > 1 && (
            <select
              value={shiftFilter}
              onChange={(e) => setShiftFilter(e.target.value)}
              aria-label="Filtrar por turno"
              className="px-3 py-1.5 rounded-xl border border-slate-200 dark:border-[#2a3942] bg-slate-50 dark:bg-[#111b21] text-xs font-bold text-slate-700 dark:text-[#e9edef]"
            >
              <option value="ALL">Todos os Turnos</option>
              {biData.availableShifts.map((sh) => (
                <option key={sh} value={sh}>
                  Turno: {sh}
                </option>
              ))}
            </select>
          )}

          {biData.totals.sessionsCount > 0 && (
            <span className="px-2.5 py-1 rounded-xl bg-slate-100 dark:bg-[#111b21] border border-slate-200 dark:border-[#2a3942] text-[11px] font-bold text-slate-600 dark:text-[#aebac1] tabular-nums">
              {formatDateBr(biData.minDate)} a {formatDateBr(biData.maxDate)} • {biData.totals.sessionsCount} fechamento(s)
            </span>
          )}

          <button
            type="button"
            disabled={isLoading}
            onClick={onRefresh}
            className="px-3 py-1.5 rounded-xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#111b21] hover:border-[#00a884] disabled:opacity-50 text-xs font-bold text-slate-700 dark:text-[#e9edef] flex items-center gap-1.5"
            title="Atualizar base histórica do BI Executivo"
          >
            <RefreshCw size={13} className={isLoading ? 'animate-spin' : ''} />
            Atualizar
          </button>
        </div>
      </div>

      {errorMessage && (
        <div className="rounded-2xl border border-rose-500/35 bg-rose-500/10 p-3.5 text-xs text-rose-700 dark:text-rose-300">
          Falha ao carregar snapshots completos do histórico: {errorMessage}
        </div>
      )}

      {isLoading && biData.totals.sessionsCount === 0 ? (
        <div className="rounded-3xl border border-slate-200/80 dark:border-[#2a3942] bg-white/90 dark:bg-[#202c33]/90 p-10 flex flex-col items-center justify-center gap-2 text-center">
          <Loader2 size={28} className="animate-spin text-[#00a884]" />
          <p className="text-sm font-black text-slate-800 dark:text-white">
            Consolidando relatórios DataDivas & Maquininhas do período...
          </p>
          <p className="text-xs text-slate-500 dark:text-[#8696a0]">
            Cruzando vendas, produtos ABC, garçons, cupons fiscais e horários
          </p>
        </div>
      ) : biData.totals.sessionsCount === 0 ? (
        <div className="rounded-3xl border border-slate-200/80 dark:border-[#2a3942] bg-white/90 dark:bg-[#202c33]/90 p-10 text-center space-y-2">
          <BarChart3 size={30} className="mx-auto text-[#00a884]" />
          <p className="text-sm font-black text-slate-900 dark:text-white">
            Nenhum fechamento encontrado para este filtro de período/turno
          </p>
          <p className="text-xs text-slate-500 dark:text-[#8696a0]">
            Selecione "Todo o Histórico" ou salve seu primeiro fechamento com os relatórios do DataDivas.
          </p>
        </div>
      ) : (
        <>
          {/* 4 KPIs Executivos do Dono (Clicáveis para alternar visão) */}
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3.5">
            <button
              type="button"
              onClick={() => setActiveTab('cascata')}
              className={`text-left rounded-2xl border bg-white/90 dark:bg-[#202c33]/90 p-4 shadow-sm flex flex-col justify-between gap-2 transition-all cursor-pointer active:scale-[0.99] ${
                activeTab === 'cascata' ? 'border-emerald-500 ring-1 ring-emerald-500/35' : 'border-emerald-500/30 hover:border-emerald-500/70'
              }`}
            >
              <div className="flex items-center justify-between gap-2 w-full">
                <span className="uppercase text-[10px] font-black tracking-wider text-slate-500 dark:text-[#aebac1] flex items-center gap-1.5">
                  <Wallet size={13} className="text-[#00a884]" /> Caixa Líquido Gerado
                </span>
                <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 text-[10px] font-black tabular-nums">
                  {biData.cashWaterfall.netMarginPct.toFixed(1).replace('.', ',')}% livre
                </span>
              </div>
              <p className="text-2xl font-black text-emerald-600 dark:text-emerald-400 tabular-nums">
                {formatCents(biData.cashWaterfall.netOperationalCashCents)}
              </p>
              <p className="text-[11px] text-slate-500 dark:text-[#8696a0] tabular-nums">
                Receita PDV Base: <strong>{formatCents(biData.totals.totalSystemCents)}</strong>
              </p>
            </button>

            <button
              type="button"
              onClick={() => setActiveTab('cascata')}
              className="text-left rounded-2xl border border-slate-200/80 dark:border-[#2a3942] hover:border-[#00a884]/60 bg-white/90 dark:bg-[#202c33]/90 p-4 shadow-sm flex flex-col justify-between gap-2 transition-all cursor-pointer active:scale-[0.99]"
            >
              <div className="flex items-center justify-between gap-2 w-full">
                <span className="uppercase text-[10px] font-black tracking-wider text-slate-500 dark:text-[#aebac1] flex items-center gap-1.5">
                  <Receipt size={13} className="text-cyan-500" /> Saúde Fiscal (NFC-e)
                </span>
                {biData.fiscalHealth.hasFiscalData && (
                  <span
                    className={`px-2 py-0.5 rounded-full text-[10px] font-black ${
                      biData.fiscalHealth.status === 'ok'
                        ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                        : biData.fiscalHealth.status === 'attention'
                          ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                          : 'bg-rose-500/15 text-rose-700 dark:text-rose-300'
                    }`}
                  >
                    {biData.fiscalHealth.status === 'ok' ? 'Saudável' : biData.fiscalHealth.status === 'attention' ? 'Atenção' : 'Crítico'}
                  </span>
                )}
              </div>
              <p className="text-2xl font-black text-slate-900 dark:text-white tabular-nums">
                {biData.fiscalHealth.hasFiscalData
                  ? `${biData.fiscalHealth.fiscalCoveragePct.toFixed(1).replace('.', ',')}%`
                  : 'Sem .txt'}
              </p>
              <p className="text-[11px] text-slate-500 dark:text-[#8696a0] tabular-nums">
                {biData.fiscalHealth.hasFiscalData
                  ? `${biData.fiscalHealth.couponsCount} cupons (${formatCents(biData.fiscalHealth.couponsCents)})`
                  : 'Fitas Mov.Caixa não encontradas'}
              </p>
            </button>

            <button
              type="button"
              onClick={() => setActiveTab('cardapio')}
              className={`text-left rounded-2xl border bg-white/90 dark:bg-[#202c33]/90 p-4 shadow-sm flex flex-col justify-between gap-2 transition-all cursor-pointer active:scale-[0.99] ${
                activeTab === 'cardapio' ? 'border-indigo-500 ring-1 ring-indigo-500/35' : 'border-slate-200/80 dark:border-[#2a3942] hover:border-indigo-500/60'
              }`}
            >
              <div className="flex items-center justify-between gap-2 w-full">
                <span className="uppercase text-[10px] font-black tracking-wider text-slate-500 dark:text-[#aebac1] flex items-center gap-1.5">
                  <Users size={13} className="text-indigo-500" /> Público, Ticket & Upsell
                </span>
                <span className="px-2 py-0.5 rounded-full bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 text-[10px] font-black tabular-nums">
                  {biData.totals.totalGuestCount} pessoas
                </span>
              </div>
              <p className="text-2xl font-black text-slate-900 dark:text-white tabular-nums">
                {biData.totals.avgTicketPerGuestCents > 0 ? `${formatCents(biData.totals.avgTicketPerGuestCents)}/p` : '—'}
              </p>
              <p className="text-[11px] text-indigo-600 dark:text-indigo-300 font-bold tabular-nums">
                Adicionais: +{formatCents(biData.totals.totalComplementsCents)} ({biData.menuEngineering.complementsSharePct.toFixed(1).replace('.', ',')}%)
              </p>
            </button>

            <button
              type="button"
              onClick={() => setActiveTab(riskFlagCount > 0 ? 'equipe' : 'gaveta')}
              className={`text-left rounded-2xl border bg-white/90 dark:bg-[#202c33]/90 p-4 shadow-sm flex flex-col justify-between gap-2 transition-all cursor-pointer active:scale-[0.99] ${
                activeTab === 'equipe' || activeTab === 'gaveta'
                  ? 'border-rose-500 ring-1 ring-rose-500/35'
                  : 'border-slate-200/80 dark:border-[#2a3942] hover:border-rose-500/60'
              }`}
            >
              <div className="flex items-center justify-between gap-2 w-full">
                <span className="uppercase text-[10px] font-black tracking-wider text-slate-500 dark:text-[#aebac1] flex items-center gap-1.5">
                  <CreditCard size={13} className="text-rose-500" /> Vazamentos & Economia
                </span>
                {biData.acquirerSavings.projectedAnnualSavingsCents > 0 && (
                  <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 text-[10px] font-black tabular-nums">
                    +{formatCents(biData.acquirerSavings.projectedAnnualSavingsCents)}/ano
                  </span>
                )}
              </div>
              <p className="text-2xl font-black text-rose-600 dark:text-rose-400 tabular-nums">
                -{formatCents(biData.cashWaterfall.leakageCents)}
              </p>
              <p className="text-[11px] text-slate-500 dark:text-[#8696a0] tabular-nums">
                MDR: {formatCents(biData.totals.totalMdrFeeCents)} • Cancel: {formatCents(biData.totals.totalCancelledCents)}
              </p>
            </button>
          </div>

          {/* Navegação das Sub-abas do BI Executivo */}
          <div className="flex flex-wrap items-center gap-1.5">
            {subTabs.map((tab) => (
              <button
                key={tab.key}
                type="button"
                onClick={() => setActiveTab(tab.key)}
                className={`px-3.5 py-2 rounded-xl text-xs font-bold border flex items-center gap-1.5 transition-all active:scale-95 ${
                  activeTab === tab.key
                    ? 'border-[#00a884] bg-[#00a884]/15 text-[#008f6f] dark:text-[#00a884]'
                    : 'border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#202c33] text-slate-600 dark:text-[#aebac1]'
                }`}
              >
                {tab.icon}
                <span>{tab.label}</span>
                {tab.badge !== undefined && (
                  <span
                    className={`px-1.5 py-0.5 rounded-full text-[9.5px] font-black ${
                      tab.badgeTone === 'rose'
                        ? 'bg-rose-500/20 text-rose-600 dark:text-rose-300'
                        : tab.badgeTone === 'amber'
                          ? 'bg-amber-500/20 text-amber-700 dark:text-amber-300'
                          : tab.badgeTone === 'emerald'
                            ? 'bg-emerald-500/20 text-emerald-700 dark:text-emerald-300'
                            : 'bg-slate-200 dark:bg-[#2a3942] text-slate-600 dark:text-[#aebac1]'
                    }`}
                  >
                    {tab.badge}
                  </span>
                )}
              </button>
            ))}
          </div>

          {activeTab === 'cascata' && (
            <div className="space-y-4">
              <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
                <CashWaterfallCard waterfall={biData.cashWaterfall} />
                <FiscalHealthCard fiscal={biData.fiscalHealth} />
              </div>
              <AcquirerSavingsPeriodCard acquirerSavings={biData.acquirerSavings} />
            </div>
          )}

          {activeTab === 'cardapio' && (
            <MenuAbcAndComplementsCard
              subGroups={biData.menuEngineering.subGroups}
              topProducts={biData.menuEngineering.topProducts}
              channels={biData.menuEngineering.channels}
              realChannels={biData.menuEngineering.realChannels}
              selfServiceSharePct={biData.menuEngineering.selfServiceSharePct}
              digitalChannelSharePct={biData.menuEngineering.digitalChannelSharePct}
              hasGenericGroupWarning={biData.menuEngineering.hasGenericGroupWarning}
              comboIntelligence={biData.menuEngineering.comboIntelligence}
              complementsCents={biData.menuEngineering.complementsCents}
              complementsSharePct={biData.menuEngineering.complementsSharePct}
              complementsByWaiter={biData.menuEngineering.complementsByWaiter}
            />
          )}

          {activeTab === 'equipe' && (
            <TeamBonusAndRiskTableCard
              employees={biData.fraudRadar.employees}
              terminals={biData.fraudRadar.terminals}
              reopenedTablesCount={biData.fraudRadar.reopenedTablesCount}
              zeroPdvReceiptsCount={biData.fraudRadar.zeroPdvReceiptsCount}
              criticalAlerts={biData.fraudRadar.criticalAlerts}
            />
          )}

          {activeTab === 'heatmap' && (
            <HourlyHeatmapCard
              hours={biData.heatmap.hours}
              peakHour={biData.heatmap.peakHour}
              lateNightCancelsCount={
                biData.heatmap.hours
                  .filter((h) => h.hour >= 22 || h.hour <= 5)
                  .reduce((s, h) => s + h.cancelledCount, 0)
              }
              lateNightCancelsCents={
                biData.heatmap.hours
                  .filter((h) => h.hour >= 22 || h.hour <= 5)
                  .reduce((s, h) => s + h.cancelledCents, 0)
              }
              multiSessionHeatmap={biData.heatmap}
            />
          )}

          {activeTab === 'gaveta' && (
            <DrawerOutflowsAndDebtorsCard
              totalOutflowsCents={biData.outflows.totalOperationalOutflowsCents}
              byCategory={biData.outflows.byCategory}
              topOutflows={biData.outflows.topOutflows}
              recurringDebtors={biData.recurringDebtors}
              staffAccountLedger={biData.staffAccountLedger}
              onInspectOutflowItem={(o) =>
                setSelectedOutflowOrigin({
                  label: o.label,
                  amountCents: o.amountCents,
                  isSangria: /SANGRIA/i.test(o.label),
                  source: `${o.categoryLabel} (Acumulado ${o.count}x)`
                })
              }
            />
          )}
        </>
      )}

      <CashOutflowOriginModal
        isOpen={Boolean(selectedOutflowOrigin)}
        outflowItem={selectedOutflowOrigin}
        result={null}
        parsedFiles={[]}
        historicalSessions={sessions}
        onClose={() => setSelectedOutflowOrigin(null)}
      />
    </div>
  );
}
