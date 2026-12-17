import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeftRight,
  Ban,
  Banknote,
  CheckCheck,
  CheckCircle2,
  Clock,
  EyeOff,
  FileSearch,
  FileSpreadsheet,
  Landmark,
  Loader2,
  MessageCircle,
  Microscope,
  ShieldCheck,
  Sparkles,
  Table2,
  Tag,
  Upload,
  XCircle
} from 'lucide-react';
import {
  CashManualInputs,
  CashPendingAgendaItem,
  CashReconciliationItem,
  CashReconciliationResult,
  CashSuggestion,
  CashValidationWarning,
  ParsedCashFileResult,
  formatCents,
  getPrimaryDrawerDiagnosisText
} from '../../types/cashReconciliation';
import {
  buildMirrorExpressValidation,
  buildPairedItemsByIdMap
} from '../../utils/cashReconciliationServiceHelper.mjs';
import {
  buildCashUrgencySummaryState,
  buildConfirmCashZeroSangriaPatch,
  buildConfirmPendentesSystemPatch
} from '../../utils/cashWorkspaceModeHelper.mjs';
import {
  computeOutflowDrawerSurplusMatch,
  findOutflowResolution,
  getOutflowItemKey
} from '../../utils/cashOutflowResolutionHelper.mjs';
import { BrlCurrencyInput } from '../ui/BrlCurrencyInput';
import { CashOperationDetailModal } from './CashOperationDetailModal';
import { CashBlindCloseReportCard } from './CashBlindCloseReportCard';
import type { CashSessionRow } from '../../services/cashReconciliationService';
import { CashSuggestionCard, CashSystemCategoryTarget } from './CashSuggestionCard';
import {
  BankOfxLogoBadge,
  CashItemSourceBadges,
  CashOriginStatusPill,
  PdvSourceBadge,
  PixLogoBadge
} from './CashSourceBadge';
import { CashWorkbenchTabKey } from './CashReconciliationWorkbench';
import {
  CrossDayAgendaSuggestion,
  CrossDayAgendaSuggestionCard
} from './CrossDayAgendaSuggestionCard';
import type { MirrorExpressValidationData } from './CashMirrorExpressPanel';
import { describeItemReportProvenance } from '../../utils/cashItemProvenanceHelper.mjs';

interface CashSummaryUrgencyPanelProps {
  result: CashReconciliationResult;
  manualInputs: CashManualInputs;
  parsedFiles?: ParsedCashFileResult[];
  historicalSessions?: CashSessionRow[];
  onSaveOutflowNote?: (noteKey: string, note: string) => void;
  agendaItems?: CashPendingAgendaItem[];
  crossDaySuggestions?: CrossDayAgendaSuggestion[];
  isActiveSessionClosed?: boolean;
  isSaving?: boolean;
  isSendingWhatsapp?: boolean;
  onUpdateManualInputs: (patch: Partial<CashManualInputs>) => void;
  onConfirmSuggestion: (suggestionId: string) => void;
  onRejectSuggestion: (suggestionId: string) => void;
  onIgnoreItem: (side: 'system' | 'real', id: string) => void;
  onIgnoreRealItems?: (realIds: string[]) => void;
  onAlwaysIgnoreOfxOrigin?: (item: { id?: string; description?: string; source?: string }) => Promise<void> | void;
  onReclassifySystemItem: (systemId: string, targetCategory: CashSystemCategoryTarget | null) => void;
  onReclassifySystemItems?: (systemIds: string[], targetCategory: CashSystemCategoryTarget) => void;
  onConfirmCrossDaySuggestion?: (suggestion: CrossDayAgendaSuggestion) => void;
  onEditCrossDaySuggestion?: (suggestion: CrossDayAgendaSuggestion) => void;
  onRejectCrossDaySuggestion?: (suggestionId: string) => void;
  onScheduleAgendaFromItem?: (item: CashReconciliationItem) => void;
  onOpenAgendaItem?: (itemId: string, quickSettle?: boolean, preferredBankIds?: string[]) => void;
  onOpenChecklist?: () => void;
  onOpenGeneralDiff?: (tab?: 'tabela' | 'sugestoes' | 'canais' | 'conciliados') => void;
  onOpenHealthRoadmap?: () => void;
  onOpenDetailedAt: (tab?: CashWorkbenchTabKey, mirrorKey?: string | null) => void;
  onCloseCash?: () => void;
  onSendWhatsapp?: () => void;
  onInspectInRawReport?: (item: CashReconciliationItem) => void;
  onEditPosNickname?: (terminalCode: string, acquirer?: string) => void;
}

function formatSignedCurrency(cents: number): string {
  const num = Number(cents || 0);
  const sign = num > 0 ? '+' : num < 0 ? '-' : '';
  return `${sign}${formatCents(Math.abs(num))}`;
}

function getExpressBannerTheme(status: MirrorExpressValidationData['status']) {
  switch (status) {
    case 'balanced':
      return {
        box: 'border-emerald-500/40 bg-gradient-to-br from-emerald-500/12 via-white/90 to-teal-500/5 dark:from-emerald-500/15 dark:via-[#111b21]/90 dark:to-[#0b141a]',
        pill: 'bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 border-emerald-500/35',
        icon: <ShieldCheck size={17} className="text-emerald-500 shrink-0" />
      };
    case 'surplus':
      return {
        box: 'border-indigo-500/40 bg-gradient-to-br from-indigo-500/12 via-white/90 to-sky-500/5 dark:from-indigo-500/15 dark:via-[#111b21]/90 dark:to-[#0b141a]',
        pill: 'bg-indigo-500/20 text-indigo-700 dark:text-indigo-300 border-indigo-500/35',
        icon: <Sparkles size={17} className="text-indigo-500 shrink-0" />
      };
    case 'shortage':
      return {
        box: 'border-rose-500/45 bg-gradient-to-br from-rose-500/12 via-white/90 to-orange-500/5 dark:from-rose-500/15 dark:via-[#111b21]/90 dark:to-[#0b141a]',
        pill: 'bg-rose-500/20 text-rose-700 dark:text-rose-300 border-rose-500/40',
        icon: <XCircle size={17} className="text-rose-500 shrink-0" />
      };
    case 'blocked_missing_sources':
    case 'needs_manual_confirm':
    default:
      return {
        box: 'border-amber-500/45 bg-gradient-to-br from-amber-500/12 via-white/90 to-orange-500/5 dark:from-amber-500/15 dark:via-[#111b21]/90 dark:to-[#0b141a]',
        pill: 'bg-amber-500/20 text-amber-800 dark:text-amber-300 border-amber-500/40',
        icon: <AlertTriangle size={17} className="text-amber-500 shrink-0" />
      };
  }
}

export function CashSummaryUrgencyPanel({
  result,
  manualInputs,
  parsedFiles = [],
  historicalSessions = [],
  onSaveOutflowNote,
  agendaItems = [],
  crossDaySuggestions = [],
  isActiveSessionClosed = false,
  isSaving = false,
  isSendingWhatsapp = false,
  onUpdateManualInputs,
  onConfirmSuggestion,
  onRejectSuggestion,
  onIgnoreItem,
  onIgnoreRealItems,
  onAlwaysIgnoreOfxOrigin,
  onReclassifySystemItem,
  onReclassifySystemItems,
  onConfirmCrossDaySuggestion,
  onEditCrossDaySuggestion,
  onRejectCrossDaySuggestion,
  onScheduleAgendaFromItem,
  onOpenAgendaItem,
  onOpenChecklist,
  onOpenGeneralDiff,
  onOpenHealthRoadmap,
  onOpenDetailedAt,
  onCloseCash,
  onSendWhatsapp,
  onInspectInRawReport,
  onEditPosNickname
}: CashSummaryUrgencyPanelProps) {
  const [savingAlwaysRuleId, setSavingAlwaysRuleId] = useState<string | null>(null);
  const [inspectedOp, setInspectedOp] = useState<{
    item: CashReconciliationItem;
    paired: CashReconciliationItem[];
  } | null>(null);

  const validation = useMemo(
    () =>
      buildMirrorExpressValidation(result, parsedFiles, {
        crossDaySuggestions,
        verifiedPendingIds: manualInputs.verifiedPendingIds || []
      }) as MirrorExpressValidationData,
    [result, parsedFiles, crossDaySuggestions, manualInputs.verifiedPendingIds]
  );

  const urgency = useMemo(
    () => buildCashUrgencySummaryState(result, validation, { crossDaySuggestions }),
    [result, validation, crossDaySuggestions]
  );

  const pairedByItemId = useMemo(
    () => buildPairedItemsByIdMap(result.matchedPairs || []) as Map<string, CashReconciliationItem[]>,
    [result.matchedPairs]
  );

  const drawer = result.cashDrawerSummary || {};
  const matchingSurplusOutflow = useMemo(() => {
    if (!urgency.cashDiffCents || urgency.cashDiffCents < 100) return null;
    const list = Array.isArray(drawer.saidasDetalhadas) ? drawer.saidasDetalhadas : [];
    let best: { item: any; match: NonNullable<ReturnType<typeof computeOutflowDrawerSurplusMatch>> } | null = null;
    for (const item of list) {
      const res = item.resolution || findOutflowResolution(manualInputs.outflowResolutionsByKey || {}, item);
      const match = computeOutflowDrawerSurplusMatch(item, urgency.cashDiffCents, res);
      if (match && (!best || match.similarityPct > best.match.similarityPct)) {
        best = { item, match };
      }
    }
    return best;
  }, [drawer.saidasDetalhadas, urgency.cashDiffCents, manualInputs.outflowResolutionsByKey]);
  const pendRow = useMemo(
    () => (result.mirrorRows || []).find((r) => r.key === 'pendentes') || null,
    [result.mirrorRows]
  );
  const theme = getExpressBannerTheme(validation.status);

  const handleConfirmPendentes = () => {
    const patch = buildConfirmPendentesSystemPatch(manualInputs, pendRow?.systemCents || 0);
    onUpdateManualInputs(patch);
  };

  const handleConfirmZeroSangria = () => {
    const patch = buildConfirmCashZeroSangriaPatch(manualInputs);
    onUpdateManualInputs(patch);
  };

  const handleAlwaysIgnore = async (suspect: { id: string; description: string }) => {
    if (!onAlwaysIgnoreOfxOrigin) return;
    setSavingAlwaysRuleId(suspect.id);
    try {
      await onAlwaysIgnoreOfxOrigin({
        id: suspect.id,
        description: suspect.description,
        source: 'ofx_c6'
      });
    } finally {
      setSavingAlwaysRuleId(null);
    }
  };

  const ignoreIds = (realIds: string[]) => {
    if (onIgnoreRealItems) {
      onIgnoreRealItems(realIds);
    } else {
      realIds.forEach((id) => onIgnoreItem('real', id));
    }
  };

  const missingPreview = (result.missingInBank || []).slice(0, 4);
  const extraPreview = (result.extraInBank || []).slice(0, 4);

  return (
    <div className="space-y-4">
      {urgency.isCleanAndBalanced ? (
        <div className="rounded-3xl border border-emerald-500/40 bg-gradient-to-br from-emerald-500/12 via-white/90 to-teal-500/5 dark:from-emerald-500/15 dark:via-[#202c33]/90 dark:to-[#111b21] backdrop-blur-xl p-5 sm:p-6 shadow-sm space-y-4">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
            <div className="flex items-start gap-3">
              <div className="w-11 h-11 rounded-2xl bg-emerald-500/20 border border-emerald-500/35 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
                <CheckCircle2 size={24} />
              </div>
              <div className="space-y-1">
                <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/30 text-[10.5px] font-black uppercase tracking-wider text-emerald-700 dark:text-emerald-300">
                  Veredito Rápido • Sem Urgências
                </span>
                <h3 className="text-base sm:text-lg font-black text-slate-900 dark:text-white">
                  Tudo batido! Nenhuma pendência urgente encontrada neste caixa.
                </h3>
                <p className="text-xs text-slate-600 dark:text-[#aebac1]">
                  Gaveta, PIX, cartões e pendentes estão equilibrados dentro da tolerância.
                  {isActiveSessionClosed
                    ? ' Este fechamento já está salvo e concluído.'
                    : ' Você já pode fechar o caixa ou enviar o resumo no WhatsApp.'}
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {!isActiveSessionClosed && onCloseCash && (
                <button
                  type="button"
                  disabled={isSaving}
                  onClick={onCloseCash}
                  className="px-4 py-2.5 min-h-[42px] rounded-xl bg-[#00a884] hover:bg-[#008f6f] disabled:opacity-50 text-white text-xs font-black inline-flex items-center gap-1.5 shadow-sm active:scale-95 transition-all"
                >
                  <CheckCheck size={15} />
                  Fechar Caixa Agora
                </button>
              )}
              {onSendWhatsapp && (
                <button
                  type="button"
                  disabled={isSendingWhatsapp}
                  onClick={onSendWhatsapp}
                  className="px-4 py-2.5 min-h-[42px] rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-black inline-flex items-center gap-1.5 shadow-sm active:scale-95 transition-all"
                >
                  {isSendingWhatsapp ? <Loader2 size={14} className="animate-spin" /> : <MessageCircle size={15} />}
                  Enviar WhatsApp
                </button>
              )}
            </div>
          </div>
        </div>
      ) : (
        <>
          {/* Card Principal de Veredito & Diagnóstico Direto */}
          <div className={`rounded-3xl border backdrop-blur-xl p-4 sm:p-5 shadow-sm space-y-3 ${theme.box}`}>
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
              <div className="flex items-start gap-2.5 min-w-0">
                <div className="mt-0.5">{theme.icon}</div>
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className={`px-2.5 py-0.5 rounded-full border text-[10.5px] font-black uppercase tracking-wider ${theme.pill}`}>
                      {validation.verdictLabel}
                    </span>
                    <span className="text-[11px] font-bold text-slate-600 dark:text-[#aebac1]">
                      {urgency.urgencyCount} {urgency.urgencyCount === 1 ? 'ponto exige atenção' : 'pontos exigem atenção'}
                    </span>
                  </div>
                  <p className="text-xs sm:text-sm font-bold text-slate-800 dark:text-[#e9edef] leading-snug">
                    {validation.verdictSummary}
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                {onOpenHealthRoadmap && (
                  <button
                    type="button"
                    onClick={onOpenHealthRoadmap}
                    className="px-3 py-2 min-h-[38px] rounded-xl border border-slate-300/80 dark:border-[#2a3942] bg-white/90 dark:bg-[#111b21] hover:border-[#00a884] text-xs font-bold text-slate-700 dark:text-[#e9edef] active:scale-95 transition-all"
                  >
                    Plano 100%
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => onOpenDetailedAt('espelho')}
                  className="px-3 py-2 min-h-[38px] rounded-xl bg-slate-900 dark:bg-[#2a3942] hover:opacity-90 text-white text-xs font-bold inline-flex items-center gap-1.5 active:scale-95 transition-all"
                >
                  <Microscope size={13} />
                  Analisar Detalhado
                </button>
              </div>
            </div>

            {validation.channelCompensation?.hasCompensation && validation.channelCompensation.explanation && (
              <div className="rounded-2xl border border-cyan-500/35 bg-cyan-500/10 px-3.5 py-2.5 text-xs text-cyan-900 dark:text-cyan-100 flex items-start gap-2">
                <ArrowLeftRight size={15} className="text-cyan-500 shrink-0 mt-0.5" />
                <span>{validation.channelCompensation.explanation}</span>
              </div>
            )}

            {urgency.paygoNeedsAttention && validation.paygoSettlementProof && (
              <div className="rounded-2xl border border-amber-500/35 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-900 dark:text-amber-100 flex items-start gap-2">
                <Landmark size={15} className="text-amber-500 shrink-0 mt-0.5" />
                <div>
                  <strong className="font-black">{validation.paygoSettlementProof.title}: </strong>
                  <span>{validation.paygoSettlementProof.detail}</span>
                </div>
              </div>
            )}
          </div>

          {/* 1. Alertas Críticos ou Fontes Faltantes */}
          {(urgency.hasMissingRealSources || urgency.criticalWarnings.length > 0) && (
            <div className="rounded-2xl border border-rose-500/40 bg-rose-500/10 p-4 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs font-black uppercase tracking-wider text-rose-700 dark:text-rose-300">
                  <AlertTriangle size={15} className="shrink-0" />
                  <span>Bloqueio de Fontes ou Data de Arquivo</span>
                </div>
                {onOpenChecklist && (
                  <button
                    type="button"
                    onClick={onOpenChecklist}
                    className="px-3 py-1.5 min-h-[34px] rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold inline-flex items-center gap-1.5 active:scale-95 transition-all"
                  >
                    <Upload size={13} />
                    Conferir Arquivos & Checklist
                  </button>
                )}
              </div>
              {urgency.criticalWarnings.length > 0 && (
                <ul className="space-y-1 text-xs text-rose-900 dark:text-rose-100">
                  {urgency.criticalWarnings.map((w: CashValidationWarning, idx: number) => (
                    <li key={`${w.code || 'warn'}_${idx}`}>
                      <strong>{w.title}:</strong> {w.message}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {/* 2. Confirmações Rápidas Obrigatórias (Gaveta Física e/ou Pendentes Fiado) */}
          {(urgency.needsDrawerResolution || urgency.needsPendentesConfirm) && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
              {urgency.needsDrawerResolution && (
                <div className="rounded-2xl border border-amber-500/35 bg-white/90 dark:bg-[#202c33]/90 backdrop-blur-md p-4 space-y-3 shadow-sm">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Banknote size={16} className="text-emerald-500 shrink-0" />
                      <h4 className="text-xs sm:text-sm font-black text-slate-900 dark:text-white">
                        {urgency.needsDrawerInput
                          ? 'Informar Dinheiro Contado na Gaveta'
                          : `Divergência na Gaveta (${formatSignedCurrency(urgency.cashDiffCents)})`}
                      </h4>
                    </div>
                    <button
                      type="button"
                      onClick={() => onOpenDetailedAt('espelho', 'saldo_dinheiro')}
                      className="text-[11px] font-bold text-[#00a884] hover:underline shrink-0"
                    >
                      Justificar / Saídas ➔
                    </button>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600 dark:text-[#aebac1]">
                    <span>
                      Esperado Pós-Sangria:{' '}
                      <strong className={`tabular-nums ${(drawer.expectedAfterSangriaCents || 0) < 0 ? 'text-rose-500' : 'text-slate-900 dark:text-white'}`}>
                        {formatCents(drawer.expectedAfterSangriaCents)}
                      </strong>
                    </span>
                    <button
                      type="button"
                      onClick={handleConfirmZeroSangria}
                      className="px-2.5 py-1.5 min-h-[34px] rounded-xl border border-sky-500/40 bg-sky-500/12 hover:bg-sky-500/22 text-sky-700 dark:text-sky-300 text-[11px] font-black active:scale-95 transition-all"
                    >
                      Confirmar Só Sangria (R$ 0,00)
                    </button>
                  </div>
                  {drawer.drawerDiagnosis && (drawer.drawerDiagnosis.isSystemNegative || drawer.drawerDiagnosis.missingInitialFund) && (
                    <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 p-2.5 text-[11px] space-y-1.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-black text-rose-600 dark:text-rose-300">
                          {drawer.drawerDiagnosis.isSystemNegative
                            ? `Sistema Negativo (${formatCents(drawer.drawerDiagnosis.systemSaldoCents)})`
                            : 'Suprimento / Fundo Inicial R$ 0,00'}
                        </span>
                        {drawer.drawerDiagnosis.previousSession && drawer.drawerDiagnosis.previousSession.cashSangriaCents > 0 && !drawer.drawerDiagnosis.fundoAppliedViaOverride && (
                          <button
                            type="button"
                            onClick={() =>
                              onUpdateManualInputs({
                                fundoManhaOverrideCents: drawer.drawerDiagnosis!.previousSession!.cashSangriaCents
                              })
                            }
                            className="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-black text-[10.5px]"
                          >
                            Aplicar Fundo D-1 ({formatCents(drawer.drawerDiagnosis.previousSession.cashSangriaCents)})
                          </button>
                        )}
                      </div>
                      <p className="text-slate-700 dark:text-[#d1d7db] leading-snug">
                        {getPrimaryDrawerDiagnosisText(
                          drawer.drawerDiagnosis.reasons,
                          'Saídas e sangria do turno superam o dinheiro em caixa sem fundo inicial.'
                        )}
                      </p>
                    </div>
                  )}
                  {matchingSurplusOutflow && (
                    <div className="rounded-xl border border-amber-500/45 bg-amber-500/12 p-2.5 text-[11px] flex flex-wrap items-center justify-between gap-2">
                      <span className="text-amber-900 dark:text-amber-200 leading-snug">
                        Sobra de <strong>{formatSignedCurrency(urgency.cashDiffCents)}</strong> bate em{' '}
                        <strong>{matchingSurplusOutflow.match.similarityPct}%</strong> com{' '}
                        <strong>{matchingSurplusOutflow.item.label}</strong> (-{formatCents(matchingSurplusOutflow.item.amountCents)}). Erro operacional sem saída física?
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          const key = getOutflowItemKey(matchingSurplusOutflow.item);
                          const amt = Math.abs(Math.round(Number(matchingSurplusOutflow.item.amountCents || 0)));
                          const nextRes = { ...(manualInputs.outflowResolutionsByKey || {}) };
                          nextRes[key] = {
                            action: 'ignore_operational_error',
                            reversedCents: amt,
                            originalAmountCents: amt,
                            reason: 'Erro operacional no PDV — valor não saiu fisicamente da gaveta',
                            resolvedAt: new Date().toISOString()
                          };
                          onUpdateManualInputs({ outflowResolutionsByKey: nextRes });
                        }}
                        className="px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-black text-[10.5px] shrink-0"
                      >
                        Ignorar Saída (Erro Op.)
                      </button>
                    </div>
                  )}
                  <BrlCurrencyInput
                    data-summary-cash-input="true"
                    valueCents={manualInputs.cashDrawerZeroConfirmed ? 0 : (manualInputs.cashCountedCents ?? null)}
                    onChangeCents={(parsed) => {
                      const nextOverrides = { ...(manualInputs.categoryRealOverrides || {}) };
                      if (nextOverrides.saldo_dinheiro !== undefined) {
                        delete nextOverrides.saldo_dinheiro;
                        onUpdateManualInputs({
                          cashCountedCents: parsed,
                          cashDrawerZeroConfirmed: false,
                          categoryRealOverrides: nextOverrides
                        });
                      } else {
                        onUpdateManualInputs({
                          cashCountedCents: parsed,
                          cashDrawerZeroConfirmed: false
                        });
                      }
                    }}
                    placeholder="Digite o valor contado na gaveta (R$)"
                    className="w-full px-3 py-2.5 rounded-xl border border-slate-300 dark:border-[#2a3942] bg-slate-50 dark:bg-[#111b21] text-sm font-bold text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#00a884]"
                  />
                </div>
              )}

              {urgency.needsPendentesConfirm && pendRow && (
                <div className="rounded-2xl border border-amber-500/35 bg-white/90 dark:bg-[#202c33]/90 backdrop-blur-md p-4 space-y-3 shadow-sm">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Clock size={16} className="text-amber-500 shrink-0" />
                      <h4 className="text-xs sm:text-sm font-black text-slate-900 dark:text-white">
                        Confirmar Notas Pendentes (Fiado)
                      </h4>
                    </div>
                    <button
                      type="button"
                      onClick={handleConfirmPendentes}
                      className="px-3 py-1.5 min-h-[34px] rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-black active:scale-95 transition-all shrink-0"
                    >
                      = Sistema ({formatCents(pendRow.systemCents)})
                    </button>
                  </div>
                  <p className="text-xs text-slate-600 dark:text-[#aebac1]">
                    Se o TXT/caderno de fiado bateu com os <strong>{formatCents(pendRow.systemCents)}</strong> do PDV, confirme em 1 clique acima ou digite o valor real:
                  </p>
                  <BrlCurrencyInput
                    valueCents={
                      manualInputs.categoryRealOverrides?.pendentes !== undefined
                        ? manualInputs.categoryRealOverrides.pendentes
                        : pendRow.hasRealInput
                          ? pendRow.realCents
                          : null
                    }
                    onChangeCents={(parsed) => {
                      const nextOverrides = { ...(manualInputs.categoryRealOverrides || {}) };
                      if (parsed === null) delete nextOverrides.pendentes;
                      else nextOverrides.pendentes = parsed;
                      onUpdateManualInputs({
                        categoryRealOverrides: nextOverrides,
                        pendentesTouched: true,
                        pendentesAutoSynced: false
                      });
                    }}
                    placeholder={`Valor real de Pendentes (PDV: ${formatCents(pendRow.systemCents)})`}
                    className="w-full px-3 py-2.5 rounded-xl border border-slate-300 dark:border-[#2a3942] bg-slate-50 dark:bg-[#111b21] text-sm font-bold text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#00a884]"
                  />
                </div>
              )}
            </div>
          )}

          {/* 3. Alerta de Possíveis Transferências / Entradas Não-PDV no PIX */}
          {urgency.nonPdvSuspects && (
            <div className="rounded-2xl border border-amber-500/45 bg-amber-500/10 p-4 space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div className="space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2 text-xs font-black uppercase tracking-wider text-amber-800 dark:text-amber-300">
                    <Landmark size={15} />
                    <span>Possíveis Transferências / Entradas Não-PDV no PIX ({urgency.nonPdvSuspects.suspectCount})</span>
                    <PixLogoBadge compact />
                    <BankOfxLogoBadge compact />
                  </div>
                  <p className="text-xs text-amber-900/90 dark:text-amber-100/90">
                    Total suspeito de <strong>{formatCents(urgency.nonPdvSuspects.suspectTotalCents)}</strong> no extrato bancário.
                    Ao desconsiderar, a diferença digital líquida fica em{' '}
                    <strong className="tabular-nums">
                      {formatSignedCurrency(urgency.nonPdvSuspects.remainingDigitalDiffAfterExcludeCents)}
                    </strong>.
                  </p>
                </div>

                {urgency.nonPdvSuspects.items.length > 1 && (
                  <button
                    type="button"
                    onClick={() => ignoreIds(urgency.nonPdvSuspects!.items.map((it) => it.id))}
                    className="px-3 py-2 min-h-[38px] rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-black inline-flex items-center gap-1.5 shrink-0 active:scale-95 transition-all"
                  >
                    <EyeOff size={13} />
                    Desconsiderar Todos ({urgency.nonPdvSuspects.items.length})
                  </button>
                )}
              </div>

              <div className="space-y-2">
                {urgency.nonPdvSuspects.items.map((suspect) => (
                  <div
                    key={suspect.id}
                    className="rounded-xl border border-amber-500/30 bg-white/90 dark:bg-[#111b21]/85 px-3 py-2.5 flex flex-col md:flex-row md:items-center justify-between gap-2"
                  >
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <CashOriginStatusPill origin="bank" compact />
                        <span className="text-xs font-black text-slate-900 dark:text-white tabular-nums">
                          {formatCents(suspect.amountCents)}
                        </span>
                        <span className="text-xs font-semibold text-slate-700 dark:text-[#d1d7db] truncate">
                          {suspect.description}
                        </span>
                        {suspect.timeStr && (
                          <span className="text-[10.5px] font-mono text-slate-400">{suspect.timeStr}</span>
                        )}
                      </div>
                      {suspect.reasons?.length > 0 && (
                        <p className="text-[11px] text-amber-800/85 dark:text-amber-300/85">
                          Motivo: {suspect.reasons.join(' • ')}
                        </p>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => onIgnoreItem('real', suspect.id)}
                        className="px-2.5 py-1.5 min-h-[34px] rounded-lg border border-slate-300 dark:border-[#2a3942] bg-white dark:bg-[#202c33] hover:border-amber-500 text-[11px] font-bold text-slate-700 dark:text-[#e9edef] inline-flex items-center gap-1 active:scale-95 transition-all"
                      >
                        <EyeOff size={12} />
                        Não é PDV (Desconsiderar)
                      </button>
                      {onAlwaysIgnoreOfxOrigin && (
                        <button
                          type="button"
                          disabled={savingAlwaysRuleId === suspect.id}
                          onClick={() => void handleAlwaysIgnore(suspect)}
                          className="px-2.5 py-1.5 min-h-[34px] rounded-lg bg-amber-600 hover:bg-amber-500 disabled:opacity-50 text-white text-[11px] font-black inline-flex items-center gap-1 active:scale-95 transition-all"
                        >
                          {savingAlwaysRuleId === suspect.id ? (
                            <Loader2 size={12} className="animate-spin" />
                          ) : (
                            <Ban size={12} />
                          )}
                          Sempre Ignorar
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* 4. Sugestões Automáticas de Vínculo (com Ação Direta em 1 Clique) */}
          {(urgency.suggestionsCount > 0 || urgency.crossDayCount > 0) && (
            <div className="rounded-3xl border border-slate-200/80 dark:border-[#2a3942] bg-white/85 dark:bg-[#202c33]/85 backdrop-blur-md p-4 sm:p-5 space-y-3 shadow-sm">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Sparkles size={16} className="text-amber-500 shrink-0" />
                  <h4 className="text-xs sm:text-sm font-black uppercase tracking-wider text-slate-800 dark:text-white">
                    Sugestões de Vínculo ({urgency.suggestionsCount + urgency.crossDayCount})
                  </h4>
                </div>
                <button
                  type="button"
                  onClick={() => onOpenDetailedAt('sugestoes')}
                  className="text-xs font-bold text-[#00a884] hover:underline"
                >
                  Ver todas no Modo Detalhado ➔
                </button>
              </div>

              <div className="space-y-2.5">
                {crossDaySuggestions.map((sug) =>
                  onConfirmCrossDaySuggestion ? (
                    <CrossDayAgendaSuggestionCard
                      key={sug.id}
                      suggestion={sug}
                      onConfirmCrossDaySuggestion={onConfirmCrossDaySuggestion}
                      onEditCrossDaySuggestion={onEditCrossDaySuggestion}
                      onRejectCrossDaySuggestion={onRejectCrossDaySuggestion}
                    />
                  ) : null
                )}
                {(result.suggestions || []).map((sug: CashSuggestion) => (
                  <CashSuggestionCard
                    key={sug.id}
                    suggestion={sug}
                    onConfirmSuggestion={onConfirmSuggestion}
                    onRejectSuggestion={onRejectSuggestion}
                    onIgnoreRealItemsAsNonPdv={(realIds) => ignoreIds(realIds)}
                    onAlwaysIgnoreOfxOrigin={onAlwaysIgnoreOfxOrigin}
                    onReclassifySystemItems={(ids, cat) => {
                      if (onReclassifySystemItems) {
                        onReclassifySystemItems(ids, cat);
                      } else {
                        ids.forEach((id) => onReclassifySystemItem(id, cat));
                      }
                    }}
                    onInspectOperation={(item) =>
                      setInspectedOp({ item, paired: pairedByItemId.get(item.id) || [] })
                    }
                    onInspectInRawReport={onInspectInRawReport}
                    onEditPosNickname={onEditPosNickname}
                  />
                ))}
              </div>
            </div>
          )}

          {/* 5. Vendas sem Recebimento & Sobras no Banco (Resumo Acionável) */}
          {urgency.unmatchedCount > 0 && (
            <div className="rounded-3xl border border-slate-200/80 dark:border-[#2a3942] bg-white/85 dark:bg-[#202c33]/85 backdrop-blur-md p-4 sm:p-5 space-y-3 shadow-sm">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div className="space-y-0.5">
                  <h4 className="text-xs sm:text-sm font-black uppercase tracking-wider text-slate-800 dark:text-white flex items-center gap-2">
                    <FileSearch size={15} className="text-cyan-500 shrink-0" />
                    Pendências Sem Vínculo ({urgency.missingInBankCount} PDV • {urgency.extraInBankCount} Banco)
                  </h4>
                  <p className="text-xs text-slate-500 dark:text-[#8696a0]">
                    Lançamentos que ainda não fecharam par automático entre o PDV e o banco/maquininha.
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  {onOpenGeneralDiff && (
                    <button
                      type="button"
                      onClick={() => onOpenGeneralDiff('tabela')}
                      className="px-3 py-2 min-h-[38px] rounded-xl bg-cyan-600 hover:bg-cyan-700 text-white text-xs font-bold inline-flex items-center gap-1.5 active:scale-95 transition-all"
                    >
                      <Table2 size={13} />
                      Conciliar Lado a Lado
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => onOpenDetailedAt('tabela')}
                    className="px-3 py-2 min-h-[38px] rounded-xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#111b21] hover:border-[#00a884] text-xs font-bold text-slate-700 dark:text-[#e9edef] inline-flex items-center gap-1.5 active:scale-95 transition-all"
                  >
                    <Microscope size={13} />
                    Abrir no Detalhado
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
                {missingPreview.length > 0 && (
                  <div className="rounded-2xl border border-rose-500/25 bg-rose-500/5 p-3 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 text-[11px] font-black uppercase tracking-wider text-rose-600 dark:text-rose-400">
                        <PdvSourceBadge compact />
                        Faltam no Banco ({urgency.missingInBankCount})
                      </span>
                      {urgency.missingInBankCount > 4 && (
                        <button
                          type="button"
                          onClick={() => onOpenDetailedAt('faltam')}
                          className="text-[11px] font-bold text-rose-600 dark:text-rose-400 hover:underline"
                        >
                          Ver todos ({urgency.missingInBankCount})
                        </button>
                      )}
                    </div>
                    <div className="space-y-1.5">
                      {missingPreview.map((item) => (
                        <div
                          key={item.id}
                          className="rounded-xl border border-rose-500/20 bg-white/80 dark:bg-[#111b21]/80 hover:border-rose-500/50 px-3 py-2 flex items-center justify-between gap-2 text-xs transition-all"
                        >
                          <button
                            type="button"
                            onClick={() => setInspectedOp({ item, paired: pairedByItemId.get(item.id) || [] })}
                            className="min-w-0 flex-1 text-left flex items-center gap-2"
                          >
                            <CashItemSourceBadges item={item} compact />
                            <span className="font-semibold text-slate-700 dark:text-[#d1d7db] truncate">
                              {item.timeStr ? `${item.timeStr} • ` : ''}
                              {item.description}
                            </span>
                          </button>
                          <div className="flex items-center gap-1.5 shrink-0">
                            {onInspectInRawReport && (
                              <button
                                type="button"
                                onClick={() => onInspectInRawReport(item)}
                                title="Localizar venda no relatório original"
                                className="px-1.5 py-1 rounded-lg bg-cyan-500/12 hover:bg-cyan-500/25 border border-cyan-500/30 text-cyan-700 dark:text-cyan-300 text-[10px] font-black inline-flex items-center gap-1"
                              >
                                <FileSpreadsheet size={10} /> Relatório
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => setInspectedOp({ item, paired: pairedByItemId.get(item.id) || [] })}
                              className="font-black text-rose-600 dark:text-rose-400 tabular-nums shrink-0"
                            >
                              {formatCents(item.amountCents)}
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {extraPreview.length > 0 && (
                  <div className="rounded-2xl border border-indigo-500/25 bg-indigo-500/5 p-3 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 text-[11px] font-black uppercase tracking-wider text-indigo-600 dark:text-indigo-300">
                        <CashOriginStatusPill origin="bank" compact />
                        Sobram no Banco / Maquininha ({urgency.extraInBankCount})
                      </span>
                      {urgency.extraInBankCount > 4 && (
                        <button
                          type="button"
                          onClick={() => onOpenDetailedAt('sobram')}
                          className="text-[11px] font-bold text-indigo-600 dark:text-indigo-300 hover:underline"
                        >
                          Ver todos ({urgency.extraInBankCount})
                        </button>
                      )}
                    </div>
                    <div className="space-y-1.5">
                      {extraPreview.map((item) => {
                        const prov = describeItemReportProvenance(item, result.referenceDate);
                        return (
                          <div
                            key={item.id}
                            className="rounded-xl border border-indigo-500/20 bg-white/80 dark:bg-[#111b21]/80 px-3 py-2 space-y-1.5 text-xs"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <div className="min-w-0 flex items-center gap-2 flex-wrap">
                                <CashItemSourceBadges item={item} compact />
                                <span className="font-semibold text-slate-700 dark:text-[#d1d7db] truncate">
                                  {item.timeStr ? `${item.timeStr} • ` : ''}
                                  {item.description}
                                </span>
                              </div>
                              <div className="flex items-center gap-1.5 shrink-0">
                                <span className="font-black text-indigo-600 dark:text-indigo-300 tabular-nums">
                                  {formatCents(item.amountCents)}
                                </span>
                                {onInspectInRawReport && (
                                  <button
                                    type="button"
                                    onClick={() => onInspectInRawReport(item)}
                                    title={prov.fileName ? `Ver em "${prov.fileName}"${prov.rowBadgeText ? ` (${prov.rowBadgeText})` : ''}` : 'Ver no relatório original'}
                                    className="px-2 py-1 rounded-lg bg-cyan-500/12 hover:bg-cyan-500/25 border border-cyan-500/30 text-[10px] font-black text-cyan-700 dark:text-cyan-300 inline-flex items-center gap-1 active:scale-95 transition-all"
                                  >
                                    <FileSpreadsheet size={11} />
                                    Relatório
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={() => onIgnoreItem('real', item.id)}
                                  title="Marcar recebimento como Não-PDV (transferência/avulso) e desconsiderar"
                                  className="px-2 py-1 rounded-lg border border-slate-200 dark:border-[#2a3942] bg-slate-50 dark:bg-[#202c33] hover:border-amber-500 text-[10px] font-bold text-slate-600 dark:text-[#aebac1] hover:text-amber-600 dark:hover:text-amber-300 inline-flex items-center gap-1 active:scale-95 transition-all"
                                >
                                  <EyeOff size={11} />
                                  Não é PDV
                                </button>
                              </div>
                            </div>
                            {(prov.shortFileLabel || prov.terminalCode || prov.wrongPeriodFileWarning || prov.rawDateNotice) && (
                              <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
                                {prov.terminalCode && onEditPosNickname && (
                                  <button
                                    type="button"
                                    onClick={() => onEditPosNickname(prov.terminalCode, item.source)}
                                    className="px-1.5 py-0.5 rounded bg-cyan-500/12 hover:bg-cyan-500/25 border border-cyan-500/30 text-cyan-700 dark:text-cyan-300 font-black inline-flex items-center gap-1"
                                  >
                                    <Tag size={9} /> {prov.terminalBadgeText || `PDC ${prov.terminalCode}`}
                                  </button>
                                )}
                                {prov.shortFileLabel && (
                                  <span className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-[#202c33] border border-slate-200 dark:border-[#2a3942] text-slate-600 dark:text-[#aebac1]">
                                    📄 {prov.shortFileLabel} {prov.rowBadgeText ? `• ${prov.rowBadgeText}` : ''}
                                  </span>
                                )}
                                {prov.uniqueDocRef && (
                                  <span className="font-mono text-slate-500 dark:text-[#8696a0]">{prov.uniqueDocRef}</span>
                                )}
                                {prov.wrongPeriodFileWarning && (
                                  <span className="px-1.5 py-0.5 rounded bg-rose-500/15 border border-rose-500/35 text-rose-700 dark:text-rose-300 font-black">
                                    ⚠ {prov.wrongPeriodFileWarning}
                                  </span>
                                )}
                                {prov.rawDateNotice && (
                                  <span className="px-1.5 py-0.5 rounded bg-amber-500/15 border border-amber-500/35 text-amber-800 dark:text-amber-300 font-bold">
                                    ⏰ {prov.rawDateNotice}
                                  </span>
                                )}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}
        </>
      )}

      <CashBlindCloseReportCard
        parsedFiles={parsedFiles}
        result={result}
        onInspectOperationItem={(item) => setInspectedOp({ item, paired: [] })}
        onSelectMirrorCategory={(mirrorKey) => onOpenDetailedAt('espelho', mirrorKey)}
        onApplyPreviousFundo={(cents) => onUpdateManualInputs({ fundoManhaOverrideCents: cents })}
      />

      {/* Rodapé Convidativo para Modo Detalhado */}
      <div className="rounded-2xl border border-slate-200/80 dark:border-[#2a3942] bg-white/65 dark:bg-[#202c33]/65 px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
        <p className="text-xs text-slate-600 dark:text-[#aebac1]">
          Precisa conferir pedido por pedido do PDV, o Espelho completo, taxas MDR das maquininhas ou regras da Fórmula 1?
        </p>
        <button
          type="button"
          onClick={() => onOpenDetailedAt('espelho')}
          className="px-3.5 py-2 min-h-[38px] rounded-xl border border-[#00a884]/45 bg-[#00a884]/12 hover:bg-[#00a884]/20 text-[#008f6f] dark:text-[#00e5a8] text-xs font-black inline-flex items-center gap-1.5 shrink-0 active:scale-95 transition-all"
        >
          <Microscope size={14} />
          Abrir Análise Minuciosa (Modo Detalhado)
        </button>
      </div>

      <CashOperationDetailModal
        operationItem={inspectedOp?.item || null}
        pairedItems={inspectedOp?.paired || []}
        result={result}
        agendaItems={agendaItems}
        onReclassifySystemItem={onReclassifySystemItem}
        onScheduleAgendaFromItem={onScheduleAgendaFromItem}
        onOpenAgendaItem={onOpenAgendaItem}
        onInspectInRawReport={onInspectInRawReport}
        onEditPosNickname={onEditPosNickname}
        onClose={() => setInspectedOp(null)}
      />
    </div>
  );
}
