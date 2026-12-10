import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  Banknote,
  Calendar,
  Check,
  CheckCircle2,
  Pencil,
  Receipt,
  Wallet,
  X
} from 'lucide-react';
import {
  CashDrawerSummary,
  CashManualInputs,
  CashMirrorRow,
  CashOutflowResolution,
  CashReconciliationResult,
  ParsedCashFileResult,
  formatCents,
  normalizeDrawerDiagnosisReason
} from '../../types/cashReconciliation';
import type { CashSessionRow } from '../../services/cashReconciliationService';
import { CashOutflowOriginModal } from './CashOutflowOriginModal';
import { parseUiMoneyInputToCents } from '../../utils/cashReconciliationServiceHelper.mjs';
import {
  computeOutflowDrawerSurplusMatch,
  findOutflowResolution,
  getOutflowResolutionMeta
} from '../../utils/cashOutflowResolutionHelper.mjs';

export type DrawerOutflowModalTab = 'pagamentos' | 'sangria' | 'dinheiro';

export function buildOutflowNoteKey(label: string, amountCents: number): string {
  return `${String(label || '').trim()}|${Number(amountCents || 0)}`;
}

interface CashDrawerOutflowsModalProps {
  isOpen: boolean;
  initialTab?: DrawerOutflowModalTab;
  drawer: CashDrawerSummary;
  cashRow?: CashMirrorRow | null;
  dateBadge?: string;
  outflowNotesByKey?: Record<string, string>;
  outflowResolutionsByKey?: Record<string, CashOutflowResolution>;
  onSaveOutflowNote?: (key: string, note: string) => void;
  onResolveOutflow?: (outflowKey: string, resolution: CashOutflowResolution | null) => void;
  onOpenCashRowDetail?: () => void;
  parsedFiles?: ParsedCashFileResult[];
  result?: CashReconciliationResult | null;
  historicalSessions?: CashSessionRow[];
  manualInputs?: CashManualInputs;
  onUpdateManualInputs?: (patch: Partial<CashManualInputs>) => void;
  onClose: () => void;
}

export const CashDrawerOutflowsModal: React.FC<CashDrawerOutflowsModalProps> = ({
  isOpen,
  initialTab = 'dinheiro',
  drawer,
  cashRow = null,
  dateBadge = '',
  outflowNotesByKey = {},
  outflowResolutionsByKey,
  onSaveOutflowNote,
  onResolveOutflow,
  onOpenCashRowDetail,
  parsedFiles = [],
  result = null,
  historicalSessions = [],
  manualInputs,
  onUpdateManualInputs,
  onClose
}) => {
  const effectiveResolutionsByKey =
    outflowResolutionsByKey ?? manualInputs?.outflowResolutionsByKey ?? {};
  const effectiveResolveOutflow =
    onResolveOutflow ??
    (onUpdateManualInputs
      ? (outflowKey: string, resolution: CashOutflowResolution | null) => {
          const nextRes = { ...(manualInputs?.outflowResolutionsByKey || {}) };
          if (resolution) nextRes[outflowKey] = resolution;
          else delete nextRes[outflowKey];
          onUpdateManualInputs({ outflowResolutionsByKey: nextRes });
        }
      : undefined);
  const [activeTab, setActiveTab] = useState<DrawerOutflowModalTab>(initialTab);
  const [editingNoteKey, setEditingNoteKey] = useState<string | null>(null);
  const [draftNoteText, setDraftNoteText] = useState('');
  const [selectedOriginItem, setSelectedOriginItem] = useState<any | null>(null);
  const [fundoManhaDraft, setFundoManhaDraft] = useState('');

  useEffect(() => {
    if (isOpen) {
      setActiveTab(initialTab);
      setEditingNoteKey(null);
      setDraftNoteText('');
      setSelectedOriginItem(null);
      const overrideVal = manualInputs?.fundoManhaOverrideCents;
      setFundoManhaDraft(
        overrideVal != null ? (Number(overrideVal) / 100).toFixed(2).replace('.', ',') : ''
      );
    }
  }, [isOpen, initialTab, manualInputs?.fundoManhaOverrideCents]);

  useEffect(() => {
    if (!isOpen) return undefined;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  const classifiedLists = useMemo(() => {
    const all = Array.isArray(drawer.saidasDetalhadas) ? drawer.saidasDetalhadas : [];
    const pagamentos = all.filter(
      (it) =>
        it &&
        !it.isManualAdjustment &&
        (it.kind === 'pagamento_vale' || (!it.kind && !it.isSangria))
    );
    const sangriasIntermediarias = all.filter(
      (it) => it && !it.isManualAdjustment && it.kind === 'sangria_intermediaria'
    );
    const sangriasFechamento = all.filter(
      (it) =>
        it &&
        !it.isManualAdjustment &&
        (it.kind === 'sangria_fechamento' || (!it.kind && it.isSangria))
    );
    const justificativas = all.filter(
      (it) => it && (it.isManualAdjustment || it.kind === 'justificativa')
    );
    return {
      pagamentos,
      sangriasIntermediarias,
      sangriasFechamento,
      justificativas
    };
  }, [drawer.saidasDetalhadas]);

  if (!isOpen) return null;

  const fundoManhaCents = Number(drawer.fundoManhaCents || 0);
  const vendaDinheiroCents = Number(drawer.vendaDinheiroCents || 0);
  const fundoNoiteCents = Number(drawer.fundoNoiteCents || 0);
  const outrasEntradasCents = Number(drawer.outrasEntradasCents || 0);
  const saidasPagamentosCents = Number(drawer.saidasPagamentosCents || 0);
  const rawSaidasPagamentosCents = Number(drawer.rawSaidasPagamentosCents ?? saidasPagamentosCents);
  const reversedOutflowsCents = Number(drawer.reversedOutflowsCents || 0);
  const sangriaIntermediariaCents = Number(drawer.sangriaIntermediariaCents || 0);
  const sangriaCents = Number(drawer.sangriaCents || 0);
  const sangriaTotalTxtCents = Number(
    drawer.sangriaTotalTxtCents ?? sangriaIntermediariaCents + sangriaCents
  );
  const outrasSaidasCents = Number(drawer.outrasSaidasCents || 0);
  const expectedAfterSangriaCents = Number(
    drawer.adjustedCashExpectedCents ?? drawer.expectedAfterSangriaCents ?? drawer.expectedTotalCents ?? 0
  );
  const countedCents =
    drawer.countedCents !== null && drawer.countedCents !== undefined ? Number(drawer.countedCents) : null;
  const sysMirrorCents = Number(cashRow?.systemCents ?? drawer.expectedTotalCents ?? 0);
  const realMirrorCents = Number(cashRow?.realCents ?? sangriaCents + (countedCents || 0));
  const diffMirrorCents = Number(cashRow?.diffCents ?? realMirrorCents - sysMirrorCents);
  const swappedToDigitalCents = Number(drawer.swappedToDigitalCents || 0);
  const relConfPagCents =
    drawer.relConfSaidasPagamentosCents !== null && drawer.relConfSaidasPagamentosCents !== undefined
      ? Number(drawer.relConfSaidasPagamentosCents)
      : null;

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/75 backdrop-blur-sm flex items-center justify-center p-2 sm:p-5"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="Detalhamento da Gaveta em Dinheiro, Saídas e Sangrias"
    >
      <div
        className="w-full max-w-4xl max-h-[92vh] rounded-2xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#0b141a] shadow-2xl flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Cabeçalho */}
        <div className="shrink-0 border-b border-slate-200 dark:border-[#2a3942] bg-slate-50 dark:bg-[#202c33] px-4 sm:px-6 py-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2.5">
              <span className="p-2 rounded-xl bg-emerald-500/15 text-emerald-600 dark:text-emerald-400">
                <Banknote size={18} />
              </span>
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-sm sm:text-base font-black text-slate-900 dark:text-white">
                    Detalhamento de Gaveta, Vales e Sangrias
                  </h3>
                  {dateBadge && (
                    <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-[#00a884]/15 border border-[#00a884]/35 text-[#008f6f] dark:text-[#00a884] text-[11px] font-black">
                      <Calendar size={11} /> Caixa: {dateBadge}
                    </span>
                  )}
                </div>
                <p className="text-[11px] text-slate-500 dark:text-[#8696a0]">
                  Rastreamento completo de todas as saídas em dinheiro, sangrias do turno e conferência do saldo físico
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={onClose}
              className="px-3 py-1.5 rounded-xl border border-slate-300 dark:border-[#2a3942] bg-white dark:bg-[#111b21] text-xs font-bold text-slate-700 dark:text-[#e9edef] hover:border-[#00a884] flex items-center gap-1.5"
            >
              <X size={14} /> Fechar (Esc)
            </button>
          </div>

          {/* Abas */}
          <div className="flex flex-wrap gap-1.5">
            <button
              type="button"
              onClick={() => setActiveTab('pagamentos')}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold flex items-center gap-1.5 transition-all ${
                activeTab === 'pagamentos'
                  ? 'bg-[#00a884] text-white shadow-sm'
                  : 'bg-white dark:bg-[#111b21] border border-slate-200 dark:border-[#2a3942] text-slate-600 dark:text-[#aebac1] hover:border-[#00a884]'
              }`}
            >
              <Receipt size={13} />
              Saídas Pagamentos ({formatCents(saidasPagamentosCents)})
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('sangria')}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold flex items-center gap-1.5 transition-all ${
                activeTab === 'sangria'
                  ? 'bg-[#00a884] text-white shadow-sm'
                  : 'bg-white dark:bg-[#111b21] border border-slate-200 dark:border-[#2a3942] text-slate-600 dark:text-[#aebac1] hover:border-[#00a884]'
              }`}
            >
              <Wallet size={13} />
              Sangrias ({formatCents(sangriaCents)}
              {sangriaIntermediariaCents > 0 ? ` + ${formatCents(sangriaIntermediariaCents)}` : ''})
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('dinheiro')}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold flex items-center gap-1.5 transition-all ${
                activeTab === 'dinheiro'
                  ? 'bg-[#00a884] text-white shadow-sm'
                  : 'bg-white dark:bg-[#111b21] border border-slate-200 dark:border-[#2a3942] text-slate-600 dark:text-[#aebac1] hover:border-[#00a884]'
              }`}
            >
              <Banknote size={13} />
              Saldo em Dinheiro ({formatCents(realMirrorCents)})
            </button>
          </div>
        </div>

        {/* Corpo rolável */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-4">
          {sangriaIntermediariaCents > 0 && (
            <div className="rounded-2xl border border-amber-500/35 bg-amber-500/10 p-3.5 flex items-start gap-3 text-xs">
              <AlertTriangle size={18} className="text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
              <div className="space-y-1 text-amber-950 dark:text-amber-100">
                <p className="font-black">
                  Sangria intermediária de {formatCents(sangriaIntermediariaCents)} isolada automaticamente da retirada final
                </p>
                <p className="text-[11px] leading-relaxed opacity-90">
                  No <strong>Fechamento TXT</strong>, o PDV registrou{' '}
                  <strong>{formatCents(sangriaIntermediariaCents)}</strong> de Sangria durante o turno +{' '}
                  <strong>{formatCents(sangriaCents)}</strong> de <strong>SANGRIA CX. RET</strong> ao fechar
                  (total bruto no TXT: <strong>{formatCents(sangriaTotalTxtCents)}</strong>).
                  {drawer.relConfIncludesIntermediateSangria && relConfPagCents !== null && (
                    <>
                      {' '}Como o <strong>RelConferencia</strong> já havia embutido esses{' '}
                      <strong>{formatCents(sangriaIntermediariaCents)}</strong> em Saídas Pagamentos (
                      {formatCents(relConfPagCents)} = {formatCents(saidasPagamentosCents)} de vales +{' '}
                      {formatCents(sangriaIntermediariaCents)} de sangria), exibimos separadamente para não
                      somar nem subtrair {formatCents(sangriaIntermediariaCents)} duas vezes.
                    </>
                  )}
                </p>
              </div>
            </div>
          )}

          {/* ABA 1: SAÍDAS PAGAMENTOS (VALES / CONTAS) */}
          {activeTab === 'pagamentos' && (
            <div className="space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs">
                <div className="rounded-xl border border-slate-200 dark:border-[#2a3942] bg-slate-50 dark:bg-[#202c33] p-3">
                  <p className="text-[10px] font-black uppercase text-slate-400">Vales / Contas a Pagar</p>
                  <p className="text-lg font-black text-rose-600 dark:text-rose-400 tabular-nums">
                    -{formatCents(saidasPagamentosCents)}
                  </p>
                  {reversedOutflowsCents > 0 && (
                    <p className="text-[10px] text-emerald-600 dark:text-emerald-400 font-bold">
                      Bruto -{formatCents(rawSaidasPagamentosCents)} • Estornado +{formatCents(reversedOutflowsCents)}
                    </p>
                  )}
                </div>
                {relConfPagCents !== null && (
                  <div className="rounded-xl border border-slate-200 dark:border-[#2a3942] bg-slate-50 dark:bg-[#202c33] p-3">
                    <p className="text-[10px] font-black uppercase text-slate-400">Bruto no RelConferencia.xlsx</p>
                    <p className="text-lg font-black text-slate-800 dark:text-white tabular-nums">
                      -{formatCents(relConfPagCents)}
                    </p>
                    {drawer.relConfIncludesIntermediateSangria && (
                      <p className="text-[10px] text-amber-600 dark:text-amber-300 font-semibold">
                        Inclui {formatCents(sangriaIntermediariaCents)} de sangria do turno
                      </p>
                    )}
                  </div>
                )}
                {outrasSaidasCents > 0 && (
                  <div className="rounded-xl border border-slate-200 dark:border-[#2a3942] bg-slate-50 dark:bg-[#202c33] p-3">
                    <p className="text-[10px] font-black uppercase text-slate-400">Outras Saídas / Justif.</p>
                    <p className="text-lg font-black text-amber-600 dark:text-amber-400 tabular-nums">
                      -{formatCents(outrasSaidasCents)}
                    </p>
                  </div>
                )}
              </div>

              <div className="rounded-2xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#202c33]/75 overflow-hidden">
                <div className="px-4 py-2.5 border-b border-slate-200 dark:border-[#2a3942] bg-slate-50 dark:bg-[#202c33] text-xs font-black uppercase tracking-wider text-slate-600 dark:text-[#aebac1]">
                  Baixas, Vales e Contas Pagas pela Gaveta ({classifiedLists.pagamentos.length})
                </div>
                {classifiedLists.pagamentos.length === 0 ? (
                  <p className="p-4 text-xs text-slate-500">
                    Nenhuma baixa individual de contas/vales detalhada foi encontrada no TXT deste fechamento. Total consolidado no RelConferencia: {formatCents(saidasPagamentosCents)}.
                  </p>
                ) : (
                  <div className="divide-y divide-slate-100 dark:divide-[#2a3942]">
                    {classifiedLists.pagamentos.map((item, idx) => {
                      const noteKey = buildOutflowNoteKey(item.label, item.amountCents);
                      const savedNote = String(outflowNotesByKey?.[noteKey] || '').trim();
                      const isEditing = editingNoteKey === noteKey;
                      const resolution = item.resolution || findOutflowResolution(effectiveResolutionsByKey, item);
                      const resMeta = getOutflowResolutionMeta(resolution);
                      const effectiveAmt = Math.max(0, Number(item.effectiveAmountCents ?? item.amountCents ?? 0));
                      const surplusMatch = computeOutflowDrawerSurplusMatch(item, diffMirrorCents, resolution);

                      return (
                        <div key={`pag_${idx}`} className="px-4 py-2.5 flex flex-col gap-2 text-xs">
                          <div className="flex items-center justify-between gap-3">
                            <div className="min-w-0">
                              <div className="flex items-center gap-2 flex-wrap">
                                <p className="font-semibold text-slate-800 dark:text-[#e9edef] break-words">
                                  {item.label}
                                </p>
                                {resMeta && (
                                  <span className={`px-2 py-0.5 rounded-full border text-[10px] font-black ${resMeta.badgeClass}`}>
                                    {resMeta.shortLabel}
                                  </span>
                                )}
                                {!resMeta && surplusMatch && (
                                  <span className="px-2 py-0.5 rounded-full border border-amber-500/40 bg-amber-500/15 text-amber-700 dark:text-amber-300 text-[10px] font-black">
                                    {surplusMatch.similarityPct}% c/ sobra +{formatCents(surplusMatch.surplusCents)}
                                  </span>
                                )}
                                {savedNote && !isEditing && (
                                  <span className="px-2 py-0.5 rounded-full bg-cyan-500/15 text-cyan-700 dark:text-cyan-300 text-[10.5px] font-bold">
                                    Obs.: {savedNote}
                                  </span>
                                )}
                              </div>
                              <p className="text-[10.5px] text-slate-500 dark:text-[#8696a0]">
                                {item.source || 'Fechamento TXT'} •{' '}
                                {resMeta
                                  ? resMeta.reason || 'Estornado no cálculo da gaveta'
                                  : 'Saída do caixa em dinheiro'}
                              </p>
                            </div>
                            <div className="flex items-center gap-2 shrink-0">
                              <button
                                type="button"
                                onClick={() => setSelectedOriginItem(item)}
                                className={`px-2.5 py-1 rounded-lg border text-[10.5px] font-bold transition-colors ${
                                  surplusMatch
                                    ? 'border-amber-500/50 bg-amber-500/15 hover:bg-amber-500/25 text-amber-700 dark:text-amber-200'
                                    : resMeta
                                      ? 'border-emerald-500/40 bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-700 dark:text-emerald-200'
                                      : 'border-indigo-500/35 bg-indigo-500/10 hover:bg-indigo-500/20 text-indigo-600 dark:text-indigo-300'
                                }`}
                                title="Rastrear origem e resolver ou estornar esta saída"
                              >
                                {resMeta ? 'Gerenciar / Desfazer' : surplusMatch ? 'Resolver sobra →' : 'Ver origem / Resolver'}
                              </button>
                              {onSaveOutflowNote && !isEditing && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setEditingNoteKey(noteKey);
                                    setDraftNoteText(savedNote);
                                  }}
                                  className="px-2 py-1 rounded-lg border border-slate-200 dark:border-[#2a3942] hover:border-[#00a884] text-[10.5px] font-bold text-slate-600 dark:text-[#aebac1] flex items-center gap-1"
                                  title="Anotar do que se refere este pagamento (ex.: coxasobrecoxa)"
                                >
                                  <Pencil size={11} />
                                  {savedNote ? 'Editar obs.' : 'Anotar'}
                                </button>
                              )}
                              {resMeta ? (
                                <div className="text-right tabular-nums">
                                  <span className="block text-[10px] line-through text-slate-400">
                                    -{formatCents(item.amountCents)}
                                  </span>
                                  <strong className="text-emerald-600 dark:text-emerald-400">
                                    {effectiveAmt === 0 ? 'R$ 0,00' : `-${formatCents(effectiveAmt)}`}
                                  </strong>
                                </div>
                              ) : (
                                <strong className="text-rose-600 dark:text-rose-400 tabular-nums">
                                  -{formatCents(item.amountCents)}
                                </strong>
                              )}
                            </div>
                          </div>

                          {isEditing && onSaveOutflowNote && (
                            <div className="flex items-center gap-2 bg-slate-50 dark:bg-[#111b21] p-2 rounded-xl border border-slate-200 dark:border-[#2a3942]">
                              <input
                                type="text"
                                value={draftNoteText}
                                onChange={(e) => setDraftNoteText(e.target.value)}
                                placeholder="Ex.: coxasobrecoxa, abacaxi, vale funcionário..."
                                className="flex-1 px-2.5 py-1.5 rounded-lg bg-white dark:bg-[#202c33] border border-slate-300 dark:border-[#2a3942] text-xs text-slate-900 dark:text-white focus:outline-none focus:border-[#00a884]"
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter') {
                                    onSaveOutflowNote(noteKey, draftNoteText.trim());
                                    setEditingNoteKey(null);
                                  } else if (e.key === 'Escape') {
                                    setEditingNoteKey(null);
                                  }
                                }}
                                autoFocus
                              />
                              <button
                                type="button"
                                onClick={() => {
                                  onSaveOutflowNote(noteKey, draftNoteText.trim());
                                  setEditingNoteKey(null);
                                }}
                                className="px-2.5 py-1.5 rounded-lg bg-[#00a884] hover:bg-[#008f6f] text-white text-[11px] font-bold flex items-center gap-1"
                              >
                                <Check size={12} /> Salvar
                              </button>
                              <button
                                type="button"
                                onClick={() => setEditingNoteKey(null)}
                                className="px-2 py-1.5 rounded-lg border border-slate-300 dark:border-[#2a3942] text-[11px] text-slate-600 dark:text-[#aebac1]"
                              >
                                Cancelar
                              </button>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {classifiedLists.justificativas.length > 0 && (
                <div className="rounded-2xl border border-amber-500/25 bg-amber-500/5 overflow-hidden">
                  <div className="px-4 py-2.5 border-b border-amber-500/20 text-xs font-black uppercase tracking-wider text-amber-700 dark:text-amber-300">
                    Justificativas Manuais na Gaveta ({classifiedLists.justificativas.length})
                  </div>
                  <div className="divide-y divide-amber-500/15">
                    {classifiedLists.justificativas.map((item, idx) => (
                      <div key={`just_${idx}`} className="px-4 py-2.5 flex items-center justify-between gap-3 text-xs">
                        <div>
                          <p className="font-semibold text-slate-800 dark:text-[#e9edef]">{item.label}</p>
                          <p className="text-[10.5px] text-slate-500">
                            {item.direction === 'inflow' ? 'Reforço / Entrada manual' : 'Saída manual da gaveta'}
                            {item.operator ? ` • ${item.operator}` : ''}
                          </p>
                        </div>
                        <strong
                          className={`tabular-nums shrink-0 ${
                            item.direction === 'inflow'
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : 'text-rose-600 dark:text-rose-400'
                          }`}
                        >
                          {item.direction === 'inflow' ? '+' : '-'}
                          {formatCents(item.amountCents)}
                        </strong>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* ABA 2: SANGRIAS & RETIRADAS */}
          {activeTab === 'sangria' && (
            <div className="space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs">
                <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3">
                  <p className="text-[10px] font-black uppercase text-emerald-700 dark:text-emerald-300">
                    Sangria de Fechamento (CX. RET)
                  </p>
                  <p className="text-lg font-black text-emerald-700 dark:text-emerald-300 tabular-nums">
                    {formatCents(sangriaCents)}
                  </p>
                  <p className="text-[10px] text-slate-600 dark:text-[#aebac1]">
                    Valor retirado pelo operador ao fechar
                  </p>
                </div>
                <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3">
                  <p className="text-[10px] font-black uppercase text-amber-700 dark:text-amber-300">
                    Sangria Intermediária (Turno)
                  </p>
                  <p className="text-lg font-black text-amber-700 dark:text-amber-300 tabular-nums">
                    {formatCents(sangriaIntermediariaCents)}
                  </p>
                  <p className="text-[10px] text-slate-600 dark:text-[#aebac1]">
                    {sangriaIntermediariaCents > 0
                      ? 'Retirada anterior já descontada do Sistema'
                      : 'Nenhuma sangria intermediária no turno'}
                  </p>
                </div>
                <div className="rounded-xl border border-slate-200 dark:border-[#2a3942] bg-slate-50 dark:bg-[#202c33] p-3">
                  <p className="text-[10px] font-black uppercase text-slate-400">Soma Bruta TXT (Todas Sangrias)</p>
                  <p className="text-lg font-black text-slate-800 dark:text-white tabular-nums">
                    {formatCents(sangriaTotalTxtCents)}
                  </p>
                  <p className="text-[10px] text-slate-500 dark:text-[#8696a0]">
                    {sangriaIntermediariaCents > 0
                      ? `${formatCents(sangriaIntermediariaCents)} + ${formatCents(sangriaCents)}`
                      : 'Equivalente à Sangria do fechamento'}
                  </p>
                </div>
              </div>

              {drawer.caixaCegoSangria && (
                <div className="rounded-xl border border-cyan-500/30 bg-cyan-500/10 px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="font-bold text-cyan-800 dark:text-cyan-200">
                    Conferência na fita CAIXA_CEGO ({drawer.caixaCegoSangria.method}):
                  </span>
                  <span className="font-mono font-bold text-cyan-900 dark:text-cyan-100 tabular-nums">
                    Sistema: {formatCents(drawer.caixaCegoSangria.sistemaCents)} • Informado:{' '}
                    {formatCents(drawer.caixaCegoSangria.informadoCents)} • Dif:{' '}
                    {formatCents(drawer.caixaCegoSangria.diffCents)}
                  </span>
                </div>
              )}

              <div className="rounded-2xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#202c33]/75 overflow-hidden">
                <div className="px-4 py-2.5 border-b border-slate-200 dark:border-[#2a3942] bg-slate-50 dark:bg-[#202c33] text-xs font-black uppercase tracking-wider text-slate-600 dark:text-[#aebac1]">
                  Lançamentos de Sangria Registrados no Turno
                </div>
                <div className="divide-y divide-slate-100 dark:divide-[#2a3942] text-xs">
                  {classifiedLists.sangriasIntermediarias.map((it, idx) => (
                    <div key={`si_${idx}`} className="px-4 py-3 flex items-center justify-between gap-3">
                      <div className="space-y-0.5">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-bold text-slate-800 dark:text-[#e9edef]">{it.label}</span>
                          <span className="px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-700 dark:text-amber-300 text-[10px] font-black">
                            Sangria Intermediária
                          </span>
                        </div>
                        <p className="text-[10.5px] text-slate-500">
                          Retirada durante o expediente — já deduzida para chegar ao Saldo Esperado ({formatCents(sysMirrorCents)}).
                        </p>
                      </div>
                      <strong className="text-amber-600 dark:text-amber-400 tabular-nums shrink-0">
                        -{formatCents(it.amountCents)}
                      </strong>
                    </div>
                  ))}
                  {classifiedLists.sangriasFechamento.map((it, idx) => (
                    <div key={`sf_${idx}`} className="px-4 py-3 flex items-center justify-between gap-3">
                      <div className="space-y-0.5">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-bold text-slate-800 dark:text-[#e9edef]">{it.label}</span>
                          <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 text-[10px] font-black">
                            Retirada Final de Fechamento
                          </span>
                        </div>
                        <p className="text-[10.5px] text-slate-500">
                          Valor declarado/retirado pelo operador no encerramento do caixa.
                        </p>
                      </div>
                      <strong className="text-emerald-600 dark:text-emerald-400 tabular-nums shrink-0">
                        {formatCents(it.amountCents)}
                      </strong>
                    </div>
                  ))}
                  {classifiedLists.sangriasIntermediarias.length === 0 &&
                    classifiedLists.sangriasFechamento.length === 0 && (
                      <div className="px-4 py-3 flex items-center justify-between gap-3">
                        <span className="text-slate-600 dark:text-[#aebac1]">Sangria consolidada do turno</span>
                        <strong className="tabular-nums text-rose-500">-{formatCents(sangriaCents)}</strong>
                      </div>
                    )}
                </div>
              </div>
            </div>
          )}

          {/* ABA 3: AUDITORIA COMPLETA DO SALDO EM DINHEIRO */}
          {activeTab === 'dinheiro' && (
            <div className="space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs">
                <div className="rounded-xl border border-slate-200 dark:border-[#2a3942] bg-slate-50 dark:bg-[#202c33] p-3">
                  <p className="text-[10px] font-black uppercase text-slate-400">Esperado Sistema (PDV)</p>
                  <p className="text-xl font-black text-slate-900 dark:text-white tabular-nums">
                    {formatCents(sysMirrorCents)}
                  </p>
                  <p className="text-[10px] text-slate-500">Antes da retirada final (CX. RET)</p>
                </div>
                <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3">
                  <p className="text-[10px] font-black uppercase text-emerald-700 dark:text-emerald-300">
                    Real Apurado (Gaveta)
                  </p>
                  <p className="text-xl font-black text-emerald-600 dark:text-emerald-400 tabular-nums">
                    {formatCents(realMirrorCents)}
                  </p>
                  <p className="text-[10px] text-slate-600 dark:text-[#aebac1]">
                    Contado ({formatCents(countedCents ?? 0)}) + CX. RET ({formatCents(sangriaCents)})
                  </p>
                </div>
                <div className="rounded-xl border border-slate-200 dark:border-[#2a3942] bg-slate-50 dark:bg-[#202c33] p-3">
                  <p className="text-[10px] font-black uppercase text-slate-400">Diferença em Dinheiro</p>
                  <p
                    className={`text-xl font-black tabular-nums ${
                      Math.abs(diffMirrorCents) <= 1
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : diffMirrorCents < 0
                          ? 'text-rose-600 dark:text-rose-400'
                          : 'text-indigo-600 dark:text-indigo-400'
                    }`}
                  >
                    {diffMirrorCents > 0 ? '+' : ''}
                    {formatCents(diffMirrorCents)}
                  </p>
                  <p className="text-[10px] text-slate-500">Real - Sistema (Espelho RelConferencia)</p>
                </div>
              </div>

              {drawer.drawerDiagnosis && (drawer.drawerDiagnosis.isSystemNegative || drawer.drawerDiagnosis.missingInitialFund || drawer.drawerDiagnosis.fundoAppliedViaOverride) && (
                <div
                  className={`rounded-2xl border p-4 space-y-2.5 text-xs ${
                    drawer.drawerDiagnosis.isSystemNegative
                      ? 'border-rose-500/40 bg-rose-500/10'
                      : 'border-amber-500/35 bg-amber-500/10'
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-black uppercase tracking-wider text-rose-700 dark:text-rose-300">
                      Diagnóstico da Gaveta ({drawer.drawerDiagnosis.isSystemNegative ? `Saldo Sistema Negativo: ${formatCents(drawer.drawerDiagnosis.systemSaldoCents)}` : 'Suprimento / Fundo Inicial R$ 0,00'})
                    </span>
                    {onUpdateManualInputs && drawer.drawerDiagnosis.previousSession && drawer.drawerDiagnosis.previousSession.cashSangriaCents > 0 && !drawer.drawerDiagnosis.fundoAppliedViaOverride && (
                      <button
                        type="button"
                        onClick={() =>
                          onUpdateManualInputs({
                            fundoManhaOverrideCents: drawer.drawerDiagnosis!.previousSession!.cashSangriaCents
                          })
                        }
                        className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-black shadow-sm"
                      >
                        Aplicar Fundo D-1 ({drawer.drawerDiagnosis.previousSession.referenceDate}: {formatCents(drawer.drawerDiagnosis.previousSession.cashSangriaCents)})
                      </button>
                    )}
                    {onUpdateManualInputs && drawer.drawerDiagnosis.fundoAppliedViaOverride && (
                      <button
                        type="button"
                        onClick={() => onUpdateManualInputs({ fundoManhaOverrideCents: null })}
                        className="px-2.5 py-1 rounded-lg border border-slate-300 dark:border-[#2a3942] text-[11px] font-bold text-slate-700 dark:text-[#d1d7db]"
                      >
                        Reverter Fundo Manual (Voltar para {formatCents(drawer.drawerDiagnosis.baseFundoManhaCents)})
                      </button>
                    )}
                  </div>
                  <div className="space-y-1 text-slate-700 dark:text-[#d1d7db]">
                    {(drawer.drawerDiagnosis.reasons || []).map((r, i) => {
                      const item = normalizeDrawerDiagnosisReason(r);
                      if (!item.title && !item.detail) return null;
                      return (
                        <p key={item.code || `dd_${i}`} className="leading-snug">
                          • {item.title ? <strong className="font-bold">{item.title}</strong> : null}
                          {item.title && item.detail ? ': ' : ''}
                          {item.detail}
                        </p>
                      );
                    })}
                  </div>
                  {onUpdateManualInputs && (
                    <div className="flex flex-wrap items-center gap-2 pt-1 border-t border-slate-200/70 dark:border-[#2a3942]">
                      <span className="text-[11px] font-bold text-slate-700 dark:text-[#aebac1]">
                        Ajustar Fundo de Caixa Manhã (R$):
                      </span>
                      <input
                        type="text"
                        value={fundoManhaDraft}
                        onChange={(e) => setFundoManhaDraft(e.target.value)}
                        placeholder="0,00"
                        className="w-28 px-2.5 py-1 rounded-lg bg-white dark:bg-[#111b21] border border-slate-300 dark:border-[#2a3942] text-xs font-bold tabular-nums text-slate-900 dark:text-white"
                      />
                      <button
                        type="button"
                        onClick={() => {
                          const parsed = parseUiMoneyInputToCents(fundoManhaDraft);
                          onUpdateManualInputs({
                            fundoManhaOverrideCents: parsed != null ? Math.max(0, parsed) : null
                          });
                        }}
                        className="px-2.5 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-[11px] font-bold"
                      >
                        Aplicar Fundo
                      </button>
                    </div>
                  )}
                </div>
              )}

              <div className="rounded-2xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#202c33]/75 overflow-hidden text-xs">
                <div className="px-4 py-2.5 border-b border-slate-200 dark:border-[#2a3942] bg-slate-50 dark:bg-[#202c33] font-black uppercase tracking-wider text-slate-600 dark:text-[#aebac1] flex items-center justify-between gap-2">
                  <span>Passo a Passo do Cálculo da Gaveta</span>
                  <span className="text-[10px] font-semibold text-indigo-500 dark:text-indigo-400">
                    Clique nas linhas para ver a origem
                  </span>
                </div>
                <div className="divide-y divide-slate-100 dark:divide-[#2a3942]">
                  <div className="px-4 py-2.5 flex justify-between items-center gap-2">
                    <span className="flex items-center gap-1.5 text-slate-700 dark:text-[#d1d7db]">
                      <ArrowUpRight size={13} className="text-emerald-500" /> (+) Fundo de Caixa Manhã
                      {drawer.drawerDiagnosis?.fundoAppliedViaOverride && (
                        <span className="px-1.5 py-0.5 rounded bg-indigo-500/15 text-indigo-500 text-[10px] font-bold">
                          Ajuste Manual
                        </span>
                      )}
                    </span>
                    <strong className={`tabular-nums ${fundoManhaCents === 0 ? 'text-rose-500' : 'text-slate-900 dark:text-white'}`}>
                      {formatCents(fundoManhaCents)}
                    </strong>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      if (onOpenCashRowDetail) {
                        onClose();
                        onOpenCashRowDetail();
                      }
                    }}
                    className={`w-full px-4 py-2.5 flex justify-between items-center gap-2 text-left transition-colors ${
                      onOpenCashRowDetail ? 'hover:bg-slate-50 dark:hover:bg-[#111b21]/60 cursor-pointer' : ''
                    }`}
                  >
                    <span className="flex items-center gap-1.5 text-slate-700 dark:text-[#d1d7db]">
                      <ArrowUpRight size={13} className="text-emerald-500" /> (+) Vendas em Dinheiro no PDV
                      {onOpenCashRowDetail && (
                        <span className="text-[10px] font-bold text-indigo-500 dark:text-indigo-400">(ver pedidos →)</span>
                      )}
                    </span>
                    <strong className="tabular-nums text-slate-900 dark:text-white">{formatCents(vendaDinheiroCents)}</strong>
                  </button>
                  {(fundoNoiteCents > 0 || outrasEntradasCents > 0) && (
                    <div className="px-4 py-2.5 flex justify-between items-center gap-2">
                      <span className="flex items-center gap-1.5 text-slate-700 dark:text-[#d1d7db]">
                        <ArrowUpRight size={13} className="text-emerald-500" /> (+) Fundo Noite / Outras Entradas
                      </span>
                      <strong className="tabular-nums text-emerald-600 dark:text-emerald-400">
                        +{formatCents(fundoNoiteCents + outrasEntradasCents)}
                      </strong>
                    </div>
                  )}
                  <button
                    type="button"
                    onClick={() => setActiveTab('pagamentos')}
                    className="w-full px-4 py-2.5 flex justify-between items-center gap-2 text-left hover:bg-slate-50 dark:hover:bg-[#111b21]/60 cursor-pointer transition-colors"
                  >
                    <span className="flex items-center gap-1.5 text-slate-700 dark:text-[#d1d7db]">
                      <ArrowDownRight size={13} className="text-rose-500" /> (-) Saídas Pagamentos (Vales / Contas)
                      <span className="text-[10px] font-bold text-indigo-500 dark:text-indigo-400">(ver detalhes →)</span>
                    </span>
                    <strong className="tabular-nums text-rose-500">-{formatCents(saidasPagamentosCents)}</strong>
                  </button>
                  {sangriaIntermediariaCents > 0 && (
                    <button
                      type="button"
                      onClick={() => setActiveTab('sangria')}
                      className="w-full px-4 py-2.5 flex justify-between items-center gap-2 bg-amber-500/5 hover:bg-amber-500/10 text-left cursor-pointer transition-colors"
                    >
                      <span className="flex items-center gap-1.5 font-semibold text-amber-800 dark:text-amber-200">
                        <ArrowDownRight size={13} className="text-amber-500" /> (-) Sangria Intermediária do Turno (SANGRIA)
                        <span className="text-[10px] font-bold text-amber-600 dark:text-amber-300">(ver sangrias →)</span>
                      </span>
                      <strong className="tabular-nums text-amber-600 dark:text-amber-300">
                        -{formatCents(sangriaIntermediariaCents)}
                      </strong>
                    </button>
                  )}
                  {outrasSaidasCents > 0 && (
                    <button
                      type="button"
                      onClick={() => setActiveTab('pagamentos')}
                      className="w-full px-4 py-2.5 flex justify-between items-center gap-2 text-left hover:bg-slate-50 dark:hover:bg-[#111b21]/60 cursor-pointer transition-colors"
                    >
                      <span className="flex items-center gap-1.5 text-slate-700 dark:text-[#d1d7db]">
                        <ArrowDownRight size={13} className="text-rose-500" /> (-) Outras Saídas / Justificativas
                      </span>
                      <strong className="tabular-nums text-rose-500">-{formatCents(outrasSaidasCents)}</strong>
                    </button>
                  )}
                  <div className="px-4 py-2.5 flex justify-between items-center gap-2 bg-slate-50/80 dark:bg-[#111b21]/70">
                    <span className="font-black text-slate-900 dark:text-white">
                      (=) Saldo Esperado em Dinheiro (Sistema PDV)
                    </span>
                    <strong className={`tabular-nums ${sysMirrorCents < 0 ? 'text-rose-500' : 'text-slate-900 dark:text-white'}`}>
                      {formatCents(sysMirrorCents)}
                    </strong>
                  </div>
                  <button
                    type="button"
                    onClick={() => setActiveTab('sangria')}
                    className="w-full px-4 py-2.5 flex justify-between items-center gap-2 text-left hover:bg-slate-50 dark:hover:bg-[#111b21]/60 cursor-pointer transition-colors"
                  >
                    <span className="flex items-center gap-1.5 text-slate-700 dark:text-[#d1d7db]">
                      <ArrowDownRight size={13} className="text-emerald-500" /> (-) Sangria Final do Turno (CX. RET)
                      <span className="text-[10px] font-bold text-indigo-500 dark:text-indigo-400">(ver comprovante →)</span>
                    </span>
                    <strong className="tabular-nums text-emerald-600 dark:text-emerald-400">
                      -{formatCents(sangriaCents)}
                    </strong>
                  </button>
                  <div className="px-4 py-3 flex justify-between items-center gap-2 bg-slate-100/80 dark:bg-[#111b21]">
                    <span className="font-black text-slate-900 dark:text-white">
                      (=) Esperado Físico Restante na Gaveta Pós-Sangria
                    </span>
                    <strong
                      className={`tabular-nums text-sm font-black ${
                        expectedAfterSangriaCents >= 0
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : 'text-rose-600 dark:text-rose-400'
                      }`}
                    >
                      {formatCents(expectedAfterSangriaCents)}
                    </strong>
                  </div>
                </div>
              </div>

              {drawer.caixaCegoDinheiro && (
                <div className="rounded-xl border border-emerald-500/25 bg-emerald-500/5 px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="font-bold text-emerald-800 dark:text-emerald-200 flex items-center gap-1.5">
                    <CheckCircle2 size={14} /> Fita CAIXA_CEGO (DINHEIRO):
                  </span>
                  <span className="font-mono font-bold text-emerald-900 dark:text-emerald-100 tabular-nums">
                    Sistema: {formatCents(drawer.caixaCegoDinheiro.sistemaCents)} • Operador Informou:{' '}
                    {formatCents(drawer.caixaCegoDinheiro.informadoCents)} • Dif:{' '}
                    {formatCents(drawer.caixaCegoDinheiro.diffCents)}
                  </span>
                </div>
              )}

              {swappedToDigitalCents > 0 && (
                <div className="rounded-xl border border-indigo-500/25 bg-indigo-500/5 px-4 py-2.5 text-xs text-indigo-800 dark:text-indigo-200">
                  Observação: {formatCents(swappedToDigitalCents)} lançados em Dinheiro no PDV foram recebidos via Pix/Cartão e compensados no Total Geral.
                </div>
              )}

              {onOpenCashRowDetail && cashRow && Math.abs(Number(cashRow.diffCents || 0)) > 100 && (
                <div className="rounded-xl border border-orange-500/35 bg-orange-500/10 px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="font-semibold text-orange-900 dark:text-orange-100">
                    Diferença de <strong>{formatCents(cashRow.diffCents)}</strong> na gaveta? Veja os pedidos lançados em Dinheiro / Delivery para verificar se algum deveria ser Nota Pendente.
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onOpenCashRowDetail();
                    }}
                    className="px-3 py-1.5 rounded-lg bg-orange-500 hover:bg-orange-600 text-white text-[11px] font-black shrink-0"
                  >
                    Analisar Lançamentos em Dinheiro
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      <CashOutflowOriginModal
        isOpen={Boolean(selectedOriginItem)}
        outflowItem={selectedOriginItem}
        result={result}
        parsedFiles={parsedFiles}
        outflowNotesByKey={outflowNotesByKey}
        outflowResolutionsByKey={effectiveResolutionsByKey}
        historicalSessions={historicalSessions}
        onSaveNote={onSaveOutflowNote}
        onResolveOutflow={effectiveResolveOutflow}
        onClose={() => setSelectedOriginItem(null)}
      />
    </div>
  );
};
