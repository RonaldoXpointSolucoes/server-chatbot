import React, { useEffect, useMemo, useState } from 'react';
import { Flame, Layers, Receipt, ShieldAlert, Wallet } from 'lucide-react';
import {
  CashOutflowResolution,
  CashReconciliationResult,
  CashSessionOwnerIntelligence,
  ParsedCashFileResult,
  formatCents
} from '../../types/cashReconciliation';
import { normalizeOutflowKeyLabel } from '../../utils/cashOutflowResolutionHelper.mjs';
import { buildSessionOwnerIntelligence } from '../../utils/cashExecutiveBiHelper.mjs';
import {
  CashWaterfallCard,
  DrawerOutflowsAndDebtorsCard,
  FiscalHealthCard,
  HourlyHeatmapCard,
  MenuAbcAndComplementsCard,
  TeamBonusAndRiskTableCard
} from './CashBiVisualWidgets';
import { CashOutflowOriginModal } from './CashOutflowOriginModal';

export type OwnerIntelSectionKey = 'resumo' | 'fiscal' | 'cascata' | 'cardapio' | 'risco' | 'horarios';

interface CashOwnerIntelligencePanelProps {
  result: CashReconciliationResult;
  parsedFiles: ParsedCashFileResult[];
  initialSectionRequest?: { section: OwnerIntelSectionKey; nonce: number } | null;
  outflowNotesByKey?: Record<string, string>;
  outflowResolutionsByKey?: Record<string, CashOutflowResolution>;
  onSaveOutflowNote?: (noteKey: string, note: string) => void;
  onResolveOutflow?: (outflowKey: string, resolution: CashOutflowResolution | null) => void;
}

export function CashOwnerIntelligencePanel({
  result,
  parsedFiles,
  initialSectionRequest,
  outflowNotesByKey = {},
  outflowResolutionsByKey = {},
  onSaveOutflowNote,
  onResolveOutflow
}: CashOwnerIntelligencePanelProps) {
  const [section, setSection] = useState<OwnerIntelSectionKey>(() => initialSectionRequest?.section || 'resumo');
  const [selectedOutflowOrigin, setSelectedOutflowOrigin] = useState<any | null>(null);

  useEffect(() => {
    if (initialSectionRequest?.section) {
      setSection(initialSectionRequest.section);
    }
  }, [initialSectionRequest]);

  const intel = useMemo(
    () =>
      buildSessionOwnerIntelligence({
        result,
        parsedFiles
      }) as CashSessionOwnerIntelligence,
    [result, parsedFiles]
  );

  const riskFlagCount = intel.fraudRadar.criticalCount + intel.fraudRadar.attentionCount;
  const subTabs: Array<{
    key: OwnerIntelSectionKey;
    label: string;
    icon: React.ReactNode;
    badge?: string | number;
    badgeTone?: 'rose' | 'amber' | 'emerald';
  }> = [
    {
      key: 'fiscal',
      label: 'Saúde Fiscal (NFC-e)',
      icon: <Receipt size={13} />,
      badge: intel.fiscalHealth.hasFiscalData
        ? `${intel.fiscalHealth.fiscalCoveragePct.toFixed(0)}% NFC-e`
        : undefined,
      badgeTone:
        intel.fiscalHealth.status === 'critical'
          ? 'rose'
          : intel.fiscalHealth.status === 'attention'
            ? 'amber'
            : 'emerald'
    },
    {
      key: 'cascata',
      label: 'Caixa Líquido & Cascata',
      icon: <Wallet size={13} />,
      badge: `${intel.cashWaterfall.netMarginPct.toFixed(1).replace('.', ',')}% livre`,
      badgeTone: 'emerald'
    },
    {
      key: 'cardapio',
      label: 'Cardápio ABC & Canais',
      icon: <Layers size={13} />,
      badge: intel.menuEngineering.subGroups.length > 0 ? intel.menuEngineering.subGroups.length : undefined
    },
    {
      key: 'risco',
      label: 'Equipe, 10% & Antifraude',
      icon: <ShieldAlert size={13} />,
      badge: riskFlagCount > 0 ? `${riskFlagCount} alerta(s)` : undefined,
      badgeTone: intel.fraudRadar.criticalCount > 0 ? 'rose' : 'amber'
    },
    {
      key: 'horarios',
      label: 'Mapa Horário & Gaveta',
      icon: <Flame size={13} />,
      badge: intel.hourlyHeatmap.peakHour ? `Pico ${intel.hourlyHeatmap.peakHour.hourLabel}` : undefined
    }
  ];

  return (
    <div className="space-y-4">
      {/* Banner KPI Rápido do Dono (Clicável para filtrar cada seção) */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5">
        <button
          type="button"
          onClick={() => setSection('cascata')}
          className={`text-left rounded-2xl border p-3 transition-all cursor-pointer active:scale-[0.99] ${
            section === 'cascata' || section === 'resumo'
              ? 'border-emerald-500 bg-emerald-500/10 ring-1 ring-emerald-500/35'
              : 'border-emerald-500/30 bg-emerald-500/5 hover:border-emerald-500/60'
          }`}
        >
          <p className="text-[10px] font-black uppercase text-emerald-700 dark:text-emerald-300 flex items-center gap-1">
            <Wallet size={12} /> Caixa Líquido Operacional
          </p>
          <p className="text-lg font-black text-emerald-600 dark:text-emerald-400 tabular-nums mt-0.5">
            {formatCents(intel.cashWaterfall.netOperationalCashCents)}
          </p>
          <p className="text-[10px] text-slate-600 dark:text-[#aebac1] tabular-nums">
            Margem: {intel.cashWaterfall.netMarginPct.toFixed(1).replace('.', ',')}% s/ PDV
          </p>
        </button>

        <button
          type="button"
          onClick={() => setSection('fiscal')}
          className={`text-left rounded-2xl border p-3 transition-all cursor-pointer active:scale-[0.99] ${
            section === 'fiscal'
              ? 'border-[#00a884] bg-[#00a884]/10 ring-1 ring-[#00a884]/35'
              : 'border-slate-200/80 dark:border-[#2a3942] bg-slate-50/80 dark:bg-[#111b21]/70 hover:border-[#00a884]/60'
          }`}
        >
          <p className="text-[10px] font-black uppercase text-slate-500 dark:text-[#8696a0] flex items-center gap-1">
            <Receipt size={12} className="text-[#00a884]" /> Cobertura Fiscal (NFC-e)
          </p>
          <p className="text-lg font-black text-slate-900 dark:text-white tabular-nums mt-0.5">
            {intel.fiscalHealth.hasFiscalData
              ? `${intel.fiscalHealth.fiscalCoveragePct.toFixed(1).replace('.', ',')}%`
              : 'Sem .txt'}
          </p>
          <p className="text-[10px] text-slate-500 dark:text-[#8696a0] tabular-nums">
            {intel.fiscalHealth.hasFiscalData
              ? `${intel.fiscalHealth.couponsCount} cupons (${formatCents(intel.fiscalHealth.couponsCents)})`
              : 'Importe Fita Mov.Caixa'}
          </p>
        </button>

        <button
          type="button"
          onClick={() => setSection('cardapio')}
          className={`text-left rounded-2xl border p-3 transition-all cursor-pointer active:scale-[0.99] ${
            section === 'cardapio'
              ? 'border-indigo-500 bg-indigo-500/12 ring-1 ring-indigo-500/35'
              : 'border-indigo-500/30 bg-indigo-500/5 hover:border-indigo-500/60'
          }`}
        >
          <p className="text-[10px] font-black uppercase text-indigo-600 dark:text-indigo-300 flex items-center gap-1">
            <Layers size={12} /> Grupo Líder & Upsell
          </p>
          <p className="text-sm font-black text-slate-900 dark:text-white truncate mt-1">
            {intel.menuEngineering.subGroups[0]?.name || 'Sem subgrupos'}
          </p>
          <p className="text-[10px] text-indigo-600 dark:text-indigo-300 tabular-nums mt-0.5">
            + Adicionais: {formatCents(intel.menuEngineering.complementsCents)} ({intel.menuEngineering.complementsSharePct.toFixed(1).replace('.', ',')}%)
          </p>
        </button>

        <button
          type="button"
          onClick={() => setSection(riskFlagCount > 0 ? 'risco' : 'horarios')}
          className={`text-left rounded-2xl border p-3 transition-all cursor-pointer active:scale-[0.99] ${
            section === 'risco' || section === 'horarios'
              ? 'border-rose-500 bg-rose-500/10 ring-1 ring-rose-500/30'
              : intel.fraudRadar.criticalCount > 0
                ? 'border-rose-500/35 bg-rose-500/5 hover:border-rose-500/70'
                : intel.fraudRadar.attentionCount > 0
                  ? 'border-amber-500/35 bg-amber-500/5 hover:border-amber-500/70'
                  : 'border-slate-200/80 dark:border-[#2a3942] bg-slate-50/80 dark:bg-[#111b21]/70 hover:border-[#00a884]/60'
          }`}
        >
          <p className="text-[10px] font-black uppercase text-slate-500 dark:text-[#8696a0] flex items-center gap-1">
            <ShieldAlert size={12} className={intel.fraudRadar.criticalCount > 0 ? 'text-rose-500' : 'text-amber-500'} /> Radar Antifraude 360°
          </p>
          <p className="text-lg font-black text-slate-900 dark:text-white tabular-nums mt-0.5">
            {riskFlagCount > 0 ? `${riskFlagCount} alerta(s)` : 'Sem desvios'}
          </p>
          <p className="text-[10px] text-slate-500 dark:text-[#8696a0] tabular-nums">
            {intel.hourlyHeatmap.peakHour ? `Pico: ${intel.hourlyHeatmap.peakHour.hourLabel}` : 'Monitorando turno'}
          </p>
        </button>
      </div>

      {/* Sub-navegação */}
      <div className="flex flex-wrap items-center gap-1.5">
        {subTabs.map((tab) => {
          const isActive = section === tab.key || (section === 'resumo' && tab.key === 'fiscal');
          return (
            <button
              key={tab.key}
              type="button"
              onClick={() => setSection(tab.key)}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold border flex items-center gap-1.5 transition-all active:scale-95 ${
                isActive
                  ? 'border-[#00a884] bg-[#00a884]/15 text-[#008f6f] dark:text-[#00a884]'
                  : 'border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#111b21] text-slate-600 dark:text-[#aebac1]'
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
          );
        })}
      </div>

      {(section === 'fiscal' || section === 'resumo') && (
        <div className="space-y-4">
          <FiscalHealthCard fiscal={intel.fiscalHealth} />
          {section === 'resumo' && <CashWaterfallCard waterfall={intel.cashWaterfall} />}
        </div>
      )}

      {section === 'cascata' && (
        <div className="space-y-4">
          <CashWaterfallCard waterfall={intel.cashWaterfall} />
          <DrawerOutflowsAndDebtorsCard
            totalOutflowsCents={intel.outflowsInsights.totalOperationalOutflowsCents}
            byCategory={intel.outflowsInsights.byCategory}
            topOutflows={intel.outflowsInsights.topOutflows}
            staffAccountLedger={intel.staffAccountLedger}
            onInspectOutflowItem={(o) => {
              const targetNorm = normalizeOutflowKeyLabel(o.label);
              const matched = (result?.cashDrawerSummary?.saidasDetalhadas || []).find(
                (it) =>
                  normalizeOutflowKeyLabel(it.label).includes(targetNorm) &&
                  Math.abs(Math.round(Number(it.amountCents || 0)) - Math.round(Number(o.amountCents || 0))) <= 5
              );
              setSelectedOutflowOrigin(
                matched || {
                  label: o.label,
                  amountCents: o.amountCents,
                  isSangria: /SANGRIA/i.test(o.label),
                  source: o.categoryLabel
                }
              );
            }}
          />
        </div>
      )}

      {section === 'cardapio' && (
        <MenuAbcAndComplementsCard
          subGroups={intel.menuEngineering.subGroups}
          topProducts={intel.menuEngineering.topProducts}
          channels={intel.menuEngineering.channels}
          realChannels={intel.menuEngineering.realChannels}
          selfServiceSharePct={intel.menuEngineering.selfServiceSharePct}
          digitalChannelSharePct={intel.menuEngineering.digitalChannelSharePct}
          hasGenericGroupWarning={intel.menuEngineering.hasGenericGroupWarning}
          comboIntelligence={intel.menuEngineering.comboIntelligence}
          complementsCents={intel.menuEngineering.complementsCents}
          complementsSharePct={intel.menuEngineering.complementsSharePct}
          complementsByWaiter={intel.menuEngineering.complementsByWaiter}
        />
      )}

      {section === 'risco' && (
        <TeamBonusAndRiskTableCard
          employees={intel.fraudRadar.employees}
          terminals={intel.fraudRadar.terminals}
          reopenedTablesCount={intel.fraudRadar.reopenedTablesCount}
          zeroPdvReceiptsCount={intel.fraudRadar.zeroPdvReceiptsCount}
          criticalAlerts={intel.fraudRadar.criticalAlerts}
        />
      )}

      {section === 'horarios' && (
        <div className="space-y-4">
          <HourlyHeatmapCard
            hours={intel.hourlyHeatmap.hours}
            peakHour={intel.hourlyHeatmap.peakHour}
            lateNightCancelsCount={intel.hourlyHeatmap.lateNightCancelsCount}
            lateNightCancelsCents={intel.hourlyHeatmap.lateNightCancelsCents}
            byTurn={intel.hourlyHeatmap.byTurn}
          />
          <DrawerOutflowsAndDebtorsCard
            totalOutflowsCents={intel.outflowsInsights.totalOperationalOutflowsCents}
            byCategory={intel.outflowsInsights.byCategory}
            topOutflows={intel.outflowsInsights.topOutflows}
            staffAccountLedger={intel.staffAccountLedger}
            onInspectOutflowItem={(o) => {
              const targetNorm = normalizeOutflowKeyLabel(o.label);
              const matched = (result?.cashDrawerSummary?.saidasDetalhadas || []).find(
                (it) =>
                  normalizeOutflowKeyLabel(it.label).includes(targetNorm) &&
                  Math.abs(Math.round(Number(it.amountCents || 0)) - Math.round(Number(o.amountCents || 0))) <= 5
              );
              setSelectedOutflowOrigin(
                matched || {
                  label: o.label,
                  amountCents: o.amountCents,
                  isSangria: /SANGRIA/i.test(o.label),
                  source: o.categoryLabel
                }
              );
            }}
          />
        </div>
      )}

      <CashOutflowOriginModal
        isOpen={Boolean(selectedOutflowOrigin)}
        outflowItem={selectedOutflowOrigin}
        result={result}
        parsedFiles={parsedFiles}
        outflowNotesByKey={outflowNotesByKey}
        outflowResolutionsByKey={outflowResolutionsByKey}
        onSaveNote={onSaveOutflowNote}
        onResolveOutflow={onResolveOutflow}
        onClose={() => setSelectedOutflowOrigin(null)}
      />
    </div>
  );
}
