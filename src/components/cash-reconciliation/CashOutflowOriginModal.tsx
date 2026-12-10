import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpRight,
  Building2,
  CheckCircle2,
  FileText,
  History,
  Landmark,
  Receipt,
  RotateCcw,
  Save,
  ShieldCheck,
  Sparkles,
  Trash2,
  User,
  Wallet,
  X
} from 'lucide-react';
import {
  CashDrawerSummary,
  CashOutflowResolution,
  CashOutflowResolutionAction,
  CashReconciliationResult,
  ParsedCashFileResult,
  formatCents
} from '../../types/cashReconciliation';
import type { CashSessionRow } from '../../services/cashReconciliationService';
import {
  buildOutflowOriginReport,
  parseUiMoneyInputToCents
} from '../../utils/cashReconciliationServiceHelper.mjs';
import {
  computeOutflowDrawerSurplusMatch,
  findOutflowResolution,
  getOutflowItemKey,
  getOutflowResolutionMeta,
  isResolvableOutflowItem
} from '../../utils/cashOutflowResolutionHelper.mjs';

interface OutflowOriginItem {
  label: string;
  amountCents: number;
  effectiveAmountCents?: number;
  reversedCents?: number;
  isSangria: boolean;
  kind?: NonNullable<CashDrawerSummary['saidasDetalhadas']>[number]['kind'];
  source?: string;
  includedInRelConfPagamentos?: boolean;
  isManualAdjustment?: boolean;
  direction?: 'outflow' | 'inflow';
  operator?: string;
  outflowCategory?: string;
  detailNote?: string;
  outflowKey?: string;
  occurrenceIndex?: number;
  resolution?: CashOutflowResolution | null;
}

interface CashOutflowOriginModalProps {
  isOpen: boolean;
  outflowItem: OutflowOriginItem | null;
  result: CashReconciliationResult | null;
  parsedFiles?: ParsedCashFileResult[];
  outflowNotesByKey?: Record<string, string>;
  outflowResolutionsByKey?: Record<string, CashOutflowResolution>;
  historicalSessions?: CashSessionRow[];
  onSaveNote?: (noteKey: string, note: string) => void;
  onResolveOutflow?: (outflowKey: string, resolution: CashOutflowResolution | null) => void;
  onOpenOfxNonPdv?: () => void;
  onClose: () => void;
}

const CATEGORY_META: Record<
  string,
  { label: string; badgeClass: string; Icon: React.ComponentType<{ className?: string }> }
> = {
  conta_pagar: {
    label: 'Baixa / Conta a Pagar / Fornecedor',
    badgeClass: 'border-rose-500/40 bg-rose-500/15 text-rose-300',
    Icon: Receipt
  },
  vale_funcionario: {
    label: 'Vale / Adiantamento Colaborador',
    badgeClass: 'border-amber-500/40 bg-amber-500/15 text-amber-300',
    Icon: User
  },
  sangria: {
    label: 'Sangria / Retirada de Fechamento',
    badgeClass: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300',
    Icon: Wallet
  },
  justificativa: {
    label: 'Justificativa / Diferença em Fita',
    badgeClass: 'border-indigo-500/40 bg-indigo-500/15 text-indigo-300',
    Icon: FileText
  },
  ajuste_manual: {
    label: 'Ajuste Manual na Gaveta',
    badgeClass: 'border-purple-500/40 bg-purple-500/15 text-purple-300',
    Icon: Sparkles
  },
  outras_saidas: {
    label: 'Outras Saídas de Caixa',
    badgeClass: 'border-slate-500/40 bg-slate-500/15 text-slate-300',
    Icon: ArrowUpRight
  }
};

export const CashOutflowOriginModal: React.FC<CashOutflowOriginModalProps> = ({
  isOpen,
  outflowItem,
  result,
  parsedFiles = [],
  outflowNotesByKey = {},
  outflowResolutionsByKey = {},
  historicalSessions = [],
  onSaveNote,
  onResolveOutflow,
  onOpenOfxNonPdv,
  onClose
}) => {
  const originReport = useMemo(() => {
    if (!outflowItem) return null;
    return buildOutflowOriginReport(
      outflowItem,
      result || {},
      parsedFiles,
      outflowNotesByKey,
      historicalSessions
    );
  }, [outflowItem, result, parsedFiles, outflowNotesByKey, historicalSessions]);

  const itemKey = useMemo(() => (outflowItem ? getOutflowItemKey(outflowItem) : ''), [outflowItem]);
  const activeResolution = useMemo(() => {
    if (!outflowItem) return null;
    if (onResolveOutflow) {
      return findOutflowResolution(outflowResolutionsByKey, outflowItem);
    }
    return findOutflowResolution(outflowResolutionsByKey, outflowItem) || outflowItem.resolution || null;
  }, [outflowItem, outflowResolutionsByKey, onResolveOutflow]);
  const resolutionMeta = useMemo(() => getOutflowResolutionMeta(activeResolution), [activeResolution]);
  const canResolve = Boolean(outflowItem && onResolveOutflow && isResolvableOutflowItem(outflowItem));

  const cashMirrorRow = useMemo(
    () => (result?.mirrorRows || []).find((r) => r.key === 'saldo_dinheiro') || null,
    [result]
  );
  const surplusMatch = useMemo(() => {
    if (!outflowItem || !cashMirrorRow) return null;
    return computeOutflowDrawerSurplusMatch(outflowItem, cashMirrorRow.diffCents, activeResolution);
  }, [outflowItem, cashMirrorRow, activeResolution]);

  const [draftNote, setDraftNote] = useState('');
  const [savedNotice, setSavedNotice] = useState(false);
  const [resolutionReason, setResolutionReason] = useState('');
  const [showPartialBox, setShowPartialBox] = useState(false);
  const [partialCashPaidInput, setPartialCashPaidInput] = useState('');
  const [resolutionNotice, setResolutionNotice] = useState('');

  useEffect(() => {
    if (!isOpen || !originReport) return;
    setDraftNote(originReport.savedNote || '');
    setSavedNotice(false);
    setResolutionReason(activeResolution?.reason || originReport.savedNote || '');
    setShowPartialBox(activeResolution?.action === 'partial_reversal');
    const rawAmt = Math.abs(Math.round(Number(outflowItem?.amountCents || 0)));
    const revAmt = Math.max(0, Math.round(Number(activeResolution?.reversedCents || 0)));
    const paidInCash = Math.max(0, rawAmt - revAmt);
    setPartialCashPaidInput(
      activeResolution?.action === 'partial_reversal'
        ? (paidInCash / 100).toFixed(2).replace('.', ',')
        : ''
    );
    setResolutionNotice('');
  }, [isOpen, itemKey, originReport?.noteKey, originReport?.savedNote, activeResolution]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen || !outflowItem || !originReport) return null;

  const catMeta = CATEGORY_META[originReport.outflowCategory] || CATEGORY_META.outras_saidas;
  const CategoryIcon = catMeta.Icon;
  const rawAmountCents = Math.abs(Math.round(Number(originReport.amountCents || 0)));
  const currentReversedCents = resolutionMeta ? resolutionMeta.reversedCents : 0;
  const effectiveAmountCents = Math.max(0, rawAmountCents - currentReversedCents);
  const fullSimulatedSysCents =
    cashMirrorRow !== null
      ? Number(cashMirrorRow.systemCents || 0) + (rawAmountCents - currentReversedCents)
      : null;
  const fullSimulatedDiffCents =
    cashMirrorRow !== null && cashMirrorRow.hasRealInput && fullSimulatedSysCents !== null
      ? Number(cashMirrorRow.realCents || 0) - fullSimulatedSysCents
      : null;

  const parsedPartialPaidCents = parseUiMoneyInputToCents(partialCashPaidInput);
  const validPartialPaidCents =
    parsedPartialPaidCents !== null && parsedPartialPaidCents >= 0 && parsedPartialPaidCents < rawAmountCents
      ? parsedPartialPaidCents
      : null;
  const partialReversedPreviewCents =
    validPartialPaidCents !== null ? rawAmountCents - validPartialPaidCents : 0;

  const handleSave = () => {
    if (!onSaveNote) return;
    onSaveNote(originReport.noteKey, draftNote.trim());
    setSavedNotice(true);
  };

  const applyResolution = (
    action: CashOutflowResolutionAction,
    reversedCents: number,
    ofxDebit?: { id?: string; description?: string }
  ) => {
    if (!onResolveOutflow || !itemKey) return;
    const clampedReversed = Math.min(rawAmountCents, Math.max(0, Math.round(reversedCents)));
    if (clampedReversed <= 0) return;

    const defaultReasons: Record<CashOutflowResolutionAction, string> = {
      ignore_operational_error: 'Erro operacional no PDV — valor não saiu fisicamente da gaveta',
      paid_via_bank: 'Pago via Banco / PIX / Transferência — não saiu em dinheiro da gaveta',
      partial_reversal: 'Estorno parcial de valor não retirado em espécie',
      duplicate_entry: 'Lançamento registrado em duplicidade no turno'
    };
    const finalReason = resolutionReason.trim() || draftNote.trim() || defaultReasons[action];

    onResolveOutflow(itemKey, {
      action,
      reversedCents: clampedReversed,
      originalAmountCents: rawAmountCents,
      reason: finalReason,
      ...(ofxDebit?.id ? { linkedOfxDebitId: String(ofxDebit.id) } : {}),
      ...(ofxDebit?.description ? { linkedOfxDescription: String(ofxDebit.description) } : {}),
      resolvedAt: new Date().toISOString()
    });
    if (onSaveNote && finalReason && !originReport.savedNote) {
      onSaveNote(originReport.noteKey, finalReason);
      setDraftNote(finalReason);
    }
    setResolutionNotice(
      `Resolvido! +${formatCents(clampedReversed)} devolvido ao Saldo em Dinheiro (Sistema).`
    );
  };

  const handleUndoResolution = () => {
    if (!onResolveOutflow || !itemKey) return;
    onResolveOutflow(itemKey, null);
    setShowPartialBox(false);
    setPartialCashPaidInput('');
    setResolutionNotice('Resolução desfeita — lançamento original da fita restaurado no cálculo.');
  };

  return (
    <div
      className="fixed inset-0 z-[90] flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm animate-in fade-in"
      onClick={onClose}
    >
      <div
        className="w-full max-w-3xl max-h-[90vh] overflow-y-auto rounded-2xl border border-gray-700 bg-gray-900 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="sticky top-0 z-10 flex items-start justify-between gap-4 border-b border-gray-800 bg-gray-900/95 px-6 py-4 backdrop-blur">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2 mb-1.5">
              <span
                className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-bold ${catMeta.badgeClass}`}
              >
                <CategoryIcon className="w-3.5 h-3.5" />
                {catMeta.label}
              </span>
              {resolutionMeta ? (
                <span
                  className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[10px] font-black ${resolutionMeta.badgeClass}`}
                >
                  <ShieldCheck className="w-3 h-3" />
                  {resolutionMeta.shortLabel}
                </span>
              ) : outflowItem.includedInRelConfPagamentos ? (
                <span className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-0.5 text-[10px] font-bold text-emerald-300">
                  Já incluso em Saídas PDV (RelConferencia)
                </span>
              ) : outflowItem.isSangria ? (
                <span className="rounded-full border border-indigo-500/30 bg-indigo-500/10 px-2.5 py-0.5 text-[10px] font-bold text-indigo-300">
                  Compõe Valor Real (Sangria)
                </span>
              ) : (
                <span className="rounded-full border border-amber-500/30 bg-amber-500/10 px-2.5 py-0.5 text-[10px] font-bold text-amber-300">
                  Saída registrada fora do subtotal automático
                </span>
              )}
              {surplusMatch && (
                <span className="rounded-full border border-amber-400/50 bg-amber-500/20 px-2.5 py-0.5 text-[10px] font-black text-amber-200">
                  {surplusMatch.similarityPct}% compatível c/ sobra ({formatCents(surplusMatch.surplusCents)})
                </span>
              )}
            </div>
            <h3 className="text-lg font-black text-white truncate">{originReport.label}</h3>
            <p className="text-xs text-gray-400 mt-0.5">
              Rastreamento de origem nos relatórios do turno, extrato OFX e histórico de notas
            </p>
          </div>
          <div className="flex items-center gap-3 shrink-0">
            <div className="text-right">
              <span className="text-[10px] font-bold uppercase tracking-wider text-gray-400 block">
                {resolutionMeta ? 'Valor Efetivo na Gaveta' : 'Valor do Lançamento'}
              </span>
              {resolutionMeta ? (
                <div className="flex items-baseline justify-end gap-2">
                  <span className="text-xs font-bold line-through text-gray-500 tabular-nums">
                    -{formatCents(rawAmountCents)}
                  </span>
                  <span className="text-xl font-black tabular-nums text-emerald-300">
                    {effectiveAmountCents === 0 ? 'R$ 0,00' : `-${formatCents(effectiveAmountCents)}`}
                  </span>
                </div>
              ) : (
                <span
                  className={`text-xl font-black tabular-nums ${
                    outflowItem.direction === 'inflow'
                      ? 'text-emerald-300'
                      : outflowItem.isSangria
                        ? 'text-indigo-300'
                        : 'text-rose-300'
                  }`}
                >
                  {outflowItem.direction === 'inflow' ? '+' : '-'}
                  {formatCents(originReport.amountCents)}
                </span>
              )}
            </div>
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-gray-700 bg-gray-800 p-2 text-gray-400 hover:bg-gray-700 hover:text-white"
              title="Fechar (Esc)"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="space-y-5 p-6">
          <div className="rounded-xl border border-indigo-500/30 bg-indigo-950/20 p-4 text-xs leading-relaxed text-indigo-100">
            <div className="flex items-start gap-2.5">
              <AlertTriangle className="w-4 h-4 text-indigo-400 shrink-0 mt-0.5" />
              <div>
                <div className="font-bold text-indigo-300 mb-1">O que gerou este valor no sistema</div>
                <p>{originReport.guidance}</p>
                {originReport.detailNote && (
                  <div className="mt-2.5 rounded-lg border border-emerald-500/30 bg-emerald-950/30 px-3 py-2 text-emerald-200">
                    <span className="font-bold text-emerald-300">Detalhe extraído da fita do PDV: </span>
                    <span className="font-mono">{originReport.detailNote}</span>
                  </div>
                )}
              </div>
            </div>
          </div>

          <div className="space-y-2.5">
            <h4 className="text-xs font-bold uppercase tracking-wider text-gray-400 flex items-center gap-1.5">
              <FileText className="w-3.5 h-3.5 text-emerald-400" />
              Evidências Encontradas nos Relatórios ({originReport.reportOrigins.length})
            </h4>
            {originReport.reportOrigins.length === 0 ? (
              <div className="rounded-xl border border-gray-800 bg-gray-950/60 px-4 py-3 text-xs text-gray-400">
                Nenhuma linha secundária adicional encontrada nos relatórios importados além da referência principal.
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-2">
                {originReport.reportOrigins.map((orig, idx) => (
                  <div
                    key={`${orig.reportName}_${idx}`}
                    className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 rounded-xl border border-gray-800 bg-gray-950/70 px-4 py-3"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-bold text-white truncate">{orig.reportName}</span>
                        <span className="rounded border border-gray-700 bg-gray-800 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-gray-300">
                          {orig.fileType}
                        </span>
                      </div>
                      <p className="text-xs text-gray-400 mt-1">{orig.detail}</p>
                    </div>
                    <span className="text-xs font-black tabular-nums text-emerald-300 shrink-0">
                      {formatCents(orig.amountCents)}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h4 className="text-xs font-bold uppercase tracking-wider text-gray-400 flex items-center gap-1.5">
                <Landmark className="w-3.5 h-3.5 text-amber-400" />
                Confronto com Débitos no Extrato Bancário (OFX)
              </h4>
              {onOpenOfxNonPdv && (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenOfxNonPdv();
                  }}
                  className="text-[11px] font-semibold text-indigo-300 hover:text-indigo-200 underline"
                >
                  Abrir todos débitos / Não-PDV
                </button>
              )}
            </div>

            {originReport.ofxMatchingDebits.length > 0 ? (
              <div className="space-y-2">
                {originReport.ofxMatchingDebits.map((deb) => (
                  <div
                    key={deb.id}
                    className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 rounded-xl border border-emerald-500/35 bg-emerald-950/20 px-4 py-3"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-black uppercase ${
                            deb.matchStrength === 'exact'
                              ? 'bg-emerald-500/20 text-emerald-300'
                              : 'bg-amber-500/20 text-amber-300'
                          }`}
                        >
                          {deb.matchStrength === 'exact' ? 'Valor Exato no OFX' : 'Valor Próximo no OFX'}
                        </span>
                        <span className="text-[11px] text-gray-400 font-mono">
                          {deb.dateStr} {deb.timeStr ? `• ${deb.timeStr}` : ''}
                        </span>
                      </div>
                      <div className="text-xs font-bold text-white mt-1 truncate">
                        {deb.description || 'Débito OFX'}
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      {canResolve && (
                        <button
                          type="button"
                          onClick={() =>
                            applyResolution('paid_via_bank', rawAmountCents, {
                              id: deb.id,
                              description: deb.description
                            })
                          }
                          className="rounded-lg border border-cyan-500/40 bg-cyan-500/15 px-2.5 py-1 text-[11px] font-bold text-cyan-200 hover:bg-cyan-500/25 transition-colors"
                          title="Confirmar que esta saída foi paga por este débito bancário e não em dinheiro"
                        >
                          Vincular como Pago via Banco
                        </button>
                      )}
                      <span className="text-sm font-black tabular-nums text-rose-300 shrink-0">
                        -{formatCents(deb.absAmountCents)}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div className="rounded-xl border border-gray-800 bg-gray-950/60 px-4 py-3 text-xs text-gray-400">
                Nenhum débito no OFX encontrado com exatamente{' '}
                <strong className="text-white">{formatCents(originReport.amountCents)}</strong> — quando o pagamento é feito em dinheiro vivo direto da gaveta para o fornecedor/entregador, ele não aparece no extrato bancário.
              </div>
            )}

            {originReport.ofxNearDebits.length > 0 && (
              <div className="rounded-xl border border-gray-800 bg-gray-950/40 p-3">
                <div className="text-[11px] font-bold text-gray-400 mb-2">
                  Débitos no OFX com valores próximos neste período:
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                  {originReport.ofxNearDebits.map((deb) => (
                    <div
                      key={deb.id}
                      className="flex items-center justify-between gap-2 rounded-lg border border-gray-800 bg-gray-900/70 px-2.5 py-1.5 text-[11px]"
                    >
                      <span className="truncate text-gray-300">{deb.description}</span>
                      <span className="font-bold tabular-nums text-rose-300 shrink-0">
                        -{formatCents(deb.absAmountCents)}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

          {originReport.employeeMatches.length > 0 && (
            <div className="space-y-2">
              <h4 className="text-xs font-bold uppercase tracking-wider text-gray-400 flex items-center gap-1.5">
                <User className="w-3.5 h-3.5 text-amber-400" />
                Correspondência com Colaborador / Pendentes do Dia
              </h4>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {originReport.employeeMatches.map((emp, idx) => (
                  <div
                    key={`${emp.debtor}_${idx}`}
                    className="flex items-center justify-between gap-2 rounded-xl border border-amber-500/30 bg-amber-950/20 px-3.5 py-2.5 text-xs"
                  >
                    <div>
                      <div className="font-bold text-amber-200">{emp.debtor}</div>
                      <div className="text-[11px] text-gray-400">{emp.matchReason}</div>
                    </div>
                    <span className="font-black tabular-nums text-amber-300">
                      {formatCents(emp.amountCents)}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {canResolve && (
            <div className="space-y-3 rounded-xl border border-emerald-500/35 bg-gradient-to-br from-emerald-950/35 via-gray-950/90 to-indigo-950/30 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h4 className="text-xs font-black uppercase tracking-wider text-emerald-300 flex items-center gap-1.5">
                  <ShieldCheck className="w-4 h-4 text-emerald-400" />
                  Resolver Divergência / Estornar Saída na Gaveta
                </h4>
                {resolutionMeta && (
                  <button
                    type="button"
                    onClick={handleUndoResolution}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-500/15 px-2.5 py-1 text-[11px] font-bold text-rose-200 hover:bg-rose-500/25 transition-colors"
                  >
                    <RotateCcw className="w-3 h-3" />
                    Desfazer Resolução
                  </button>
                )}
              </div>

              {resolutionMeta ? (
                <div className="rounded-xl border border-emerald-500/40 bg-emerald-500/10 p-3 text-xs space-y-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-black text-emerald-300">
                      Resolução aplicada: {resolutionMeta.label}
                    </span>
                    <span className="font-mono font-black text-emerald-200 tabular-nums">
                      +{formatCents(resolutionMeta.reversedCents)} recompondo a gaveta
                    </span>
                  </div>
                  {resolutionMeta.reason && (
                    <p className="text-[11px] text-emerald-100/90">
                      Motivo registrado: <strong>{resolutionMeta.reason}</strong>
                    </p>
                  )}
                  {resolutionMeta.linkedOfxDescription && (
                    <p className="text-[11px] text-cyan-200">
                      Débito OFX vinculado: <strong>{resolutionMeta.linkedOfxDescription}</strong>
                    </p>
                  )}
                  <p className="text-[10.5px] text-gray-300">
                    O lançamento original ({formatCents(rawAmountCents)}) continua preservado nos relatórios para auditoria.
                  </p>
                </div>
              ) : (
                <>
                  {surplusMatch ? (
                    <div className="rounded-xl border border-amber-400/45 bg-amber-500/15 p-3 text-xs text-amber-100 leading-relaxed">
                      <strong className="text-amber-300 block mb-0.5">
                        Sobra na gaveta de +{formatCents(surplusMatch.surplusCents)} compatível ({surplusMatch.similarityPct}%) com esta saída de {formatCents(rawAmountCents)}!
                      </strong>
                      Se este valor foi lançado por erro operacional (não saiu fisicamente da gaveta), ao ignorá-lo o{' '}
                      <strong>Saldo em Dinheiro (Sistema)</strong> sobe para{' '}
                      <strong className="text-white tabular-nums">
                        {fullSimulatedSysCents !== null ? formatCents(fullSimulatedSysCents) : '—'}
                      </strong>
                      {fullSimulatedDiffCents !== null && (
                        <>
                          {' '}e a diferença da gaveta passa para{' '}
                          <strong className="text-emerald-300 tabular-nums">
                            {fullSimulatedDiffCents > 0 ? '+' : ''}
                            {formatCents(fullSimulatedDiffCents)}
                          </strong>
                        </>
                      )}
                      .
                    </div>
                  ) : (
                    <p className="text-[11.5px] text-gray-300 leading-relaxed">
                      Se este lançamento não retirou dinheiro vivo da gaveta (ex.: vale lançado por erro operacional, pagamento feito pelo banco/PIX ou duplicidade), resolva abaixo para recalcular o{' '}
                      <strong>Saldo em Dinheiro</strong>
                      {fullSimulatedSysCents !== null && (
                        <>
                          {' '}(estorno integral de <strong>{formatCents(rawAmountCents)}</strong> leva o Sistema para{' '}
                          <strong className="text-white tabular-nums">{formatCents(fullSimulatedSysCents)}</strong>
                          {fullSimulatedDiffCents !== null
                            ? `, dif. ${fullSimulatedDiffCents > 0 ? '+' : ''}${formatCents(fullSimulatedDiffCents)}`
                            : ''}
                          )
                        </>
                      )}
                      .
                    </p>
                  )}

                  <div>
                    <label className="block text-[10px] font-bold uppercase tracking-wider text-gray-400 mb-1">
                      Motivo / observação da resolução (opcional)
                    </label>
                    <input
                      type="text"
                      value={resolutionReason}
                      onChange={(e) => setResolutionReason(e.target.value)}
                      placeholder="Ex: Vale lançado errado pelo operador, dinheiro continuou na gaveta..."
                      className="w-full rounded-xl border border-gray-700 bg-gray-900 px-3 py-2 text-xs text-white placeholder-gray-500 focus:border-emerald-500 focus:outline-none"
                    />
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => applyResolution('ignore_operational_error', rawAmountCents)}
                      className="flex items-center justify-center gap-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 px-3.5 py-2.5 text-xs font-black text-white shadow-lg shadow-emerald-600/20 transition-all"
                    >
                      <CheckCircle2 className="w-4 h-4 shrink-0" />
                      Ignorar Saída (Erro Operacional)
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        applyResolution(
                          'paid_via_bank',
                          rawAmountCents,
                          originReport.ofxMatchingDebits[0]
                            ? {
                                id: originReport.ofxMatchingDebits[0].id,
                                description: originReport.ofxMatchingDebits[0].description
                              }
                            : undefined
                        )
                      }
                      className="flex items-center justify-center gap-1.5 rounded-xl border border-cyan-500/45 bg-cyan-500/15 hover:bg-cyan-500/25 px-3.5 py-2.5 text-xs font-bold text-cyan-200 transition-all"
                    >
                      <Landmark className="w-4 h-4 shrink-0" />
                      Pago via Banco / PIX (Não espécie)
                    </button>
                    <button
                      type="button"
                      onClick={() => applyResolution('duplicate_entry', rawAmountCents)}
                      className="flex items-center justify-center gap-1.5 rounded-xl border border-violet-500/40 bg-violet-500/15 hover:bg-violet-500/25 px-3 py-2 text-xs font-bold text-violet-200 transition-all"
                    >
                      <Sparkles className="w-3.5 h-3.5 shrink-0" />
                      Marcar como Duplicidade
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowPartialBox((v) => !v)}
                      className="flex items-center justify-center gap-1.5 rounded-xl border border-amber-500/40 bg-amber-500/15 hover:bg-amber-500/25 px-3 py-2 text-xs font-bold text-amber-200 transition-all"
                    >
                      <Wallet className="w-3.5 h-3.5 shrink-0" />
                      Estorno Parcial (Definir valor)
                    </button>
                  </div>

                  {showPartialBox && (
                    <div className="rounded-xl border border-amber-500/35 bg-gray-900/90 p-3 flex flex-col sm:flex-row sm:items-end gap-2.5">
                      <div className="flex-1">
                        <label className="block text-[10px] font-bold uppercase text-amber-300 mb-1">
                          Quanto saiu fisicamente em dinheiro (R$)?
                        </label>
                        <input
                          type="text"
                          value={partialCashPaidInput}
                          onChange={(e) => setPartialCashPaidInput(e.target.value)}
                          placeholder="Ex: 5,00 (estorna R$ 15,00 para gaveta)"
                          className="w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-1.5 text-xs text-white placeholder-gray-500 focus:border-amber-400 focus:outline-none"
                        />
                      </div>
                      <button
                        type="button"
                        disabled={validPartialPaidCents === null || partialReversedPreviewCents <= 0}
                        onClick={() =>
                          applyResolution('partial_reversal', partialReversedPreviewCents)
                        }
                        className="rounded-lg bg-amber-600 hover:bg-amber-500 disabled:opacity-45 px-3.5 py-2 text-xs font-black text-white shrink-0 transition-colors"
                      >
                        {partialReversedPreviewCents > 0
                          ? `Estornar ${formatCents(partialReversedPreviewCents)}`
                          : 'Aplicar Estorno Parcial'}
                      </button>
                    </div>
                  )}
                </>
              )}

              {resolutionNotice && (
                <div className="text-[11px] font-bold text-emerald-300 flex items-center gap-1.5">
                  <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                  {resolutionNotice}
                </div>
              )}
            </div>
          )}

          {outflowItem.isSangria && !isResolvableOutflowItem(outflowItem) && (
            <div className="rounded-xl border border-indigo-500/30 bg-indigo-950/20 px-4 py-3 text-[11.5px] text-indigo-200">
              Retirada final de fechamento (<strong>CX. RET</strong>) compõe o valor apurado em espécie. Se precisar corrigir o valor contado na gaveta, ajuste o campo <strong>Dinheiro Contado / Real</strong> no Espelho.
            </div>
          )}

          <div className="space-y-3 rounded-xl border border-gray-800 bg-gray-950/80 p-4">
            <div className="flex items-center justify-between gap-2">
              <h4 className="text-xs font-bold uppercase tracking-wider text-white flex items-center gap-1.5">
                <Building2 className="w-3.5 h-3.5 text-emerald-400" />
                Justificativa / Fornecedor / Motivo desta Saída
              </h4>
              {originReport.savedNote && (
                <span className="inline-flex items-center gap-1 text-[11px] font-bold text-emerald-400">
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  Salvo neste caixa
                </span>
              )}
            </div>

            {originReport.historicalNoteSuggestions.length > 0 && (
              <div className="space-y-1.5">
                <div className="text-[11px] text-gray-400 flex items-center gap-1">
                  <History className="w-3 h-3 text-indigo-400" />
                  Notas semelhantes salvas em caixas anteriores (clique para reaproveitar):
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {originReport.historicalNoteSuggestions.map((sug, i) => (
                    <button
                      key={`${sug.key}_${sug.referenceDate}_${i}`}
                      type="button"
                      onClick={() => setDraftNote(sug.note)}
                      className="rounded-lg border border-indigo-500/30 bg-indigo-500/10 px-2.5 py-1 text-[11px] font-medium text-indigo-200 hover:bg-indigo-500/20 transition-colors"
                    >
                      "{sug.note}" {sug.referenceDate ? `(${sug.referenceDate})` : ''}
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className="flex flex-col sm:flex-row gap-2">
              <input
                type="text"
                value={draftNote}
                onChange={(e) => {
                  setDraftNote(e.target.value);
                  setSavedNotice(false);
                }}
                placeholder="Ex: Hortifruti cheiro verde e limão • Motoboy • Recibo #123..."
                className="flex-1 rounded-xl border border-gray-700 bg-gray-900 px-3.5 py-2 text-xs text-white placeholder-gray-500 focus:border-emerald-500 focus:outline-none"
              />
              <div className="flex items-center gap-2">
                {draftNote.trim() && onSaveNote && (
                  <button
                    type="button"
                    onClick={() => {
                      setDraftNote('');
                      onSaveNote(originReport.noteKey, '');
                      setSavedNotice(true);
                    }}
                    className="inline-flex items-center gap-1 rounded-xl border border-gray-700 bg-gray-800 px-3 py-2 text-xs font-semibold text-gray-300 hover:bg-gray-700"
                    title="Limpar nota salva"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                )}
                {onSaveNote && (
                  <button
                    type="button"
                    onClick={handleSave}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-bold text-white hover:bg-emerald-500 shadow-lg shadow-emerald-600/20 transition-all"
                  >
                    <Save className="w-3.5 h-3.5" />
                    Salvar Justificativa
                  </button>
                )}
              </div>
            </div>
            {savedNotice && (
              <div className="text-[11px] font-semibold text-emerald-400">
                Justificativa atualizada no fechamento atual.
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
