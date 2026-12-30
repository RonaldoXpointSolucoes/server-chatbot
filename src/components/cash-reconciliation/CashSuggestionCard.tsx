import React from 'react';
import { ArrowRightLeft, Ban, CheckCircle2, Clock, EyeOff, FileSpreadsheet, ShoppingBag, Sparkles, Tag, Truck, XCircle } from 'lucide-react';
import {
  CashReconciliationItem,
  CashSuggestion,
  formatCents
} from '../../types/cashReconciliation';
import {
  CashItemSourceBadges,
  CashOriginStatusPill,
  PdvSourceBadge
} from './CashSourceBadge';
import { extractOfxOriginPattern } from '../../utils/cashFormulaRules.mjs';
import { describeItemReportProvenance } from '../../utils/cashItemProvenanceHelper.mjs';

export type CashSystemCategoryTarget = 'dinheiro' | 'cartao' | 'pix' | 'pendente';

interface CashSuggestionCardProps {
  suggestion: CashSuggestion;
  variant?: 'default' | 'compact';
  onConfirmSuggestion: (suggestionId: string) => void;
  onRejectSuggestion: (suggestionId: string) => void;
  onIgnoreRealItemsAsNonPdv?: (realIds: string[]) => void;
  onAlwaysIgnoreOfxOrigin?: (item: CashReconciliationItem) => void;
  onReclassifySystemItems?: (systemIds: string[], targetCategory: CashSystemCategoryTarget) => void;
  onInspectOperation?: (item: CashReconciliationItem) => void;
  onInspectInRawReport?: (item: CashReconciliationItem) => void;
  onEditPosNickname?: (terminalCode: string, acquirer?: string) => void;
}

const TARGET_LABEL: Record<CashSystemCategoryTarget, string> = {
  pendente: 'Nota Pendente',
  dinheiro: 'Dinheiro',
  pix: 'PIX',
  cartao: 'Cartão'
};

export const CashSuggestionCard: React.FC<CashSuggestionCardProps> = ({
  suggestion,
  variant = 'default',
  onConfirmSuggestion,
  onRejectSuggestion,
  onIgnoreRealItemsAsNonPdv,
  onAlwaysIgnoreOfxOrigin,
  onReclassifySystemItems,
  onInspectOperation,
  onInspectInRawReport,
  onEditPosNickname
}) => {
  const realIds = (suggestion.realIds?.length
    ? suggestion.realIds
    : (suggestion.realItems || []).map((r) => r.id)
  ).filter(Boolean);
  const firstOfxReal = (suggestion.realItems || []).find(
    (r) => String(r.source || '').toLowerCase() === 'ofx'
  );
  const suggestedOfxOrigin = firstOfxReal ? extractOfxOriginPattern(firstOfxReal.description) : '';
  const isCashToPending = suggestion.reasonType === 'cash_to_pending';
  const isSurplusToCash = suggestion.reasonType === 'surplus_to_cash';
  const isCashSimilarity = suggestion.reasonType === 'cash_similarity';
  const isHighSimilarity = suggestion.reasonType === 'high_similarity';
  const isNextDayBankDelay = suggestion.reasonType === 'next_day_bank_delay';
  const isPosPixAsCard = suggestion.reasonType === 'pos_pix_as_card';
  const isServiceFeeRemoved = suggestion.reasonType === 'service_fee_removed';
  const isDrawerAnomaly = isCashToPending || isSurplusToCash;
  const sysIds = (suggestion.systemIds?.length
    ? suggestion.systemIds
    : (suggestion.systemItems || []).map((s) => s.id)
  ).filter(Boolean);

  const badgeText = isNextDayBankDelay
    ? 'Madrugada D+1 • Delay Bancário'
    : isPosPixAsCard
      ? 'Pago via PIX na Maquininha'
      : isServiceFeeRemoved
        ? 'Taxa 10% Retirada na Maquininha'
        : isCashToPending
          ? 'Dinheiro → Nota Pendente'
          : isSurplusToCash
            ? 'Sobra Gaveta → Dinheiro'
            : isCashSimilarity
              ? `Alta Semelhança • Dinheiro ↔ ${
                  suggestion.suggestedTargetCategory
                    ? TARGET_LABEL[suggestion.suggestedTargetCategory]
                    : 'Banco'
                }`
              : isHighSimilarity
                ? 'Alta Semelhança (Digital)'
                : suggestion.reasonType === 'swapped_method'
                  ? 'Troca de Pagamento'
                  : suggestion.reasonType === 'split_1_to_n'
                    ? 'Pagamento Dividido (1:N)'
                    : suggestion.reasonType === 'small_diff'
                      ? 'Pequena Diferença (Troco / Taxa)'
                      : 'Agrupado (N:1)';

  const cardToneClass = isNextDayBankDelay
    ? 'border-violet-500/40 bg-violet-500/[0.06]'
    : isPosPixAsCard
      ? 'border-teal-500/40 bg-teal-500/[0.06]'
      : isServiceFeeRemoved
        ? 'border-amber-500/45 bg-amber-500/[0.07]'
        : isCashToPending
          ? 'border-orange-500/35 bg-orange-500/[0.06]'
          : isSurplusToCash
            ? 'border-teal-500/35 bg-teal-500/[0.06]'
            : isCashSimilarity
              ? 'border-cyan-500/35 bg-cyan-500/[0.06]'
              : isHighSimilarity
                ? 'border-indigo-500/35 bg-indigo-500/[0.06]'
                : 'border-amber-500/30 bg-amber-500/5';

  const badgeToneClass = isNextDayBankDelay
    ? 'bg-violet-500/20 text-violet-700 dark:text-violet-300'
    : isPosPixAsCard
      ? 'bg-teal-500/20 text-teal-700 dark:text-teal-300'
      : isServiceFeeRemoved
        ? 'bg-amber-500/25 text-amber-800 dark:text-amber-200'
        : isCashToPending
          ? 'bg-orange-500/20 text-orange-700 dark:text-orange-300'
          : isSurplusToCash
            ? 'bg-teal-500/20 text-teal-700 dark:text-teal-300'
            : isCashSimilarity
              ? 'bg-cyan-500/20 text-cyan-700 dark:text-cyan-300'
              : isHighSimilarity
                ? 'bg-indigo-500/20 text-indigo-700 dark:text-indigo-300'
                : 'bg-amber-500/20 text-amber-700 dark:text-amber-300';

  const sysItemsList = suggestion.systemItems || [];
  const realItemsList = suggestion.realItems || [];
  const sysSumCents = sysItemsList.reduce((acc, s) => acc + Number(s.amountCents || 0), 0);
  const realSumCents = realItemsList.reduce((acc, r) => acc + Number(r.amountCents || 0), 0);
  const isMultiRealSplit = !isDrawerAnomaly && realItemsList.length > 1;
  const isMultiSysGroup = !isDrawerAnomaly && sysItemsList.length > 1;
  const multiSplitDiffCents =
    (isMultiRealSplit || isMultiSysGroup) && sysItemsList.length > 0 && realItemsList.length > 0
      ? realSumCents - sysSumCents
      : 0;
  const formatPartsFormula = (items: CashReconciliationItem[]) => {
    const shown = items.slice(0, 4).map((it) => formatCents(it.amountCents));
    return items.length > 4 ? `${shown.join(' + ')} + …` : shown.join(' + ');
  };

  const canQuickReclassify = Boolean(
    onReclassifySystemItems && sysIds.length > 0 && suggestion.suggestedTargetCategory
  );

  return (
    <div
      className={`rounded-2xl border p-4 flex flex-col ${
        variant === 'default' ? 'lg:flex-row lg:items-center' : 'sm:flex-row sm:items-center'
      } justify-between gap-4 ${cardToneClass}`}
    >
      <div className="space-y-1.5 flex-1 min-w-0">
        <div className="flex items-center gap-2 flex-wrap">
          <span className={`px-2 py-0.5 rounded-full text-[10px] font-black uppercase inline-flex items-center gap-1 ${badgeToneClass}`}>
            <Sparkles size={11} />
            {badgeText}
          </span>
          {suggestion.isDelivery && (
            <span className="px-2 py-0.5 rounded-full bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 text-[10px] font-black uppercase inline-flex items-center gap-1">
              <Truck size={11} /> Delivery
            </span>
          )}
          {typeof suggestion.similarityPct === 'number' && (
            <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 text-[10px] font-black uppercase tabular-nums">
              {suggestion.similarityPct}% semelhante
            </span>
          )}
          {isNextDayBankDelay && suggestion.overnightMeta && (
            <span className="px-2 py-0.5 rounded-full bg-violet-500/15 text-violet-700 dark:text-violet-300 text-[10px] font-bold inline-flex items-center gap-1 tabular-nums">
              <Clock size={11} />
              Banco {suggestion.overnightMeta.bankDateStr.split('-').reverse().slice(0, 2).join('/')} às{' '}
              {suggestion.overnightMeta.bankTimeStr} • Abre {suggestion.overnightMeta.businessOpenTimeStr}
            </span>
          )}
          {isMultiRealSplit ? (
            <>
              <span className="text-xs font-bold text-slate-600 dark:text-[#aebac1] tabular-nums">
                PDV: <strong className="text-slate-900 dark:text-white font-black">{formatCents(sysSumCents || suggestion.amountCents)}</strong>
              </span>
              <span className="px-2.5 py-0.5 rounded-full bg-indigo-500/15 border border-indigo-500/35 text-indigo-800 dark:text-indigo-200 text-xs font-black inline-flex items-center gap-1.5 tabular-nums">
                <span>
                  Soma ({realItemsList.length} valores): {formatPartsFormula(realItemsList)} ={' '}
                  <strong className="underline decoration-indigo-400/60 underline-offset-2">{formatCents(realSumCents)}</strong>
                </span>
              </span>
              {multiSplitDiffCents === 0 ? (
                <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 text-[10px] font-black uppercase">
                  ✓ Bate 100%
                </span>
              ) : (
                <span className="px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-800 dark:text-amber-200 text-[10px] font-black tabular-nums">
                  Dif. {multiSplitDiffCents > 0 ? `+${formatCents(multiSplitDiffCents)}` : formatCents(multiSplitDiffCents)}
                </span>
              )}
            </>
          ) : isMultiSysGroup ? (
            <>
              <span className="px-2.5 py-0.5 rounded-full bg-rose-500/15 border border-rose-500/35 text-rose-800 dark:text-rose-200 text-xs font-black inline-flex items-center gap-1.5 tabular-nums">
                <span>
                  Soma PDV ({sysItemsList.length} valores): {formatPartsFormula(sysItemsList)} ={' '}
                  <strong className="underline decoration-rose-400/60 underline-offset-2">{formatCents(sysSumCents)}</strong>
                </span>
              </span>
              <span className="text-xs font-bold text-slate-600 dark:text-[#aebac1] tabular-nums">
                Banco/Maq.: <strong className="text-slate-900 dark:text-white font-black">{formatCents(realSumCents || suggestion.amountCents)}</strong>
              </span>
              {multiSplitDiffCents === 0 ? (
                <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 text-[10px] font-black uppercase">
                  ✓ Bate 100%
                </span>
              ) : (
                <span className="px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-800 dark:text-amber-200 text-[10px] font-black tabular-nums">
                  Dif. {multiSplitDiffCents > 0 ? `+${formatCents(multiSplitDiffCents)}` : formatCents(multiSplitDiffCents)}
                </span>
              )}
            </>
          ) : (
            <span className="text-sm font-black text-slate-900 dark:text-white tabular-nums">
              {formatCents(suggestion.amountCents)}
            </span>
          )}
        </div>

        <p className="text-xs font-semibold text-slate-700 dark:text-[#d1d7db] leading-relaxed">
          {suggestion.reasonText}
        </p>

        <div className="grid grid-cols-1 md:grid-cols-[1fr_auto_1fr] gap-2.5 pt-1.5 items-stretch text-[11px]">
          {/* Bloco Esquerdo: Valor lançado no PDV */}
          <div className="rounded-xl bg-white/95 dark:bg-[#0b141a]/90 px-3 py-2.5 border border-slate-200/80 dark:border-[#2a3942] border-l-4 border-l-rose-500/75 space-y-1.5">
            <div className="flex items-center justify-between gap-1.5 flex-wrap">
              <div className="flex items-center gap-1.5 flex-wrap">
                <PdvSourceBadge compact tone="rose" />
                <span className="text-[10px] font-black uppercase tracking-wide text-rose-700 dark:text-rose-300">
                  Registrado no PDV
                </span>
              </div>
              {isMultiSysGroup && (
                <span className="px-2 py-0.5 rounded-md bg-rose-500/15 border border-rose-500/30 text-rose-700 dark:text-rose-200 text-[10px] font-black tabular-nums">
                  Soma ({sysItemsList.length}): {formatCents(sysSumCents)}
                </span>
              )}
            </div>
            <p className="text-[10px] text-slate-500 dark:text-[#8696a0]">
              Lançado no caixa • clique no valor para ver os itens
            </p>
            <div className="space-y-1">
              {(suggestion.systemItems || []).map((s) => {
                const itemCount = s.metadata?.orderDetail?.items?.length || 0;
                return (
                  <div
                    key={s.id}
                    className="rounded-lg bg-slate-50/90 dark:bg-[#111b21] border border-slate-200/60 dark:border-[#2a3942]/80 px-2 py-1.5 flex flex-wrap items-center justify-between gap-1.5"
                  >
                    <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                      <CashItemSourceBadges item={s} sideOverride="system" pdvTone="rose" compact />
                      <span className="text-slate-700 dark:text-[#e9edef] font-semibold">
                        {s.timeStr || '-'} • {s.description}
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      {onInspectOperation ? (
                        <button
                          type="button"
                          onClick={() => onInspectOperation(s)}
                          title="Clique para ver quais itens fazem parte deste pedido do PDV"
                          className="inline-flex items-center gap-1 font-black text-rose-600 dark:text-rose-300 hover:text-[#00a884] dark:hover:text-[#00a884] underline decoration-rose-500/45 hover:decoration-[#00a884] decoration-dotted underline-offset-4 cursor-pointer active:scale-95 transition-all tabular-nums"
                        >
                          <span>{formatCents(s.amountCents)}</span>
                          <ShoppingBag size={11} className="opacity-75 shrink-0" />
                        </button>
                      ) : (
                        <strong className="tabular-nums text-rose-600 dark:text-rose-300">
                          {formatCents(s.amountCents)}
                        </strong>
                      )}
                      {itemCount > 0 && (
                        <span className="text-[10px] font-bold text-[#008f6f] dark:text-[#00a884]">
                          ({itemCount} {itemCount === 1 ? 'item' : 'itens'})
                        </span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Conector Visual Central */}
          <div className="flex items-center justify-center py-0.5 md:px-0.5">
            <span className="inline-flex items-center gap-1 px-2 py-1 rounded-full border border-amber-500/35 bg-amber-500/12 text-amber-800 dark:text-amber-200 text-[9.5px] font-black uppercase tracking-wide whitespace-nowrap">
              <ArrowRightLeft size={11} className="shrink-0" />
              <span className="md:hidden">Equivale a</span>
            </span>
          </div>

          {/* Bloco Direito: Dinheiro real no Banco / Maquininha ou Impacto na Gaveta */}
          <div
            className={`rounded-xl bg-white/95 dark:bg-[#0b141a]/90 px-3 py-2.5 border border-slate-200/80 dark:border-[#2a3942] border-l-4 ${
              isDrawerAnomaly ? 'border-l-amber-500/80' : 'border-l-indigo-500/80'
            } space-y-1.5`}
          >
            {isDrawerAnomaly ? (
              <>
                <p className="font-bold text-slate-500 dark:text-[#8696a0] uppercase text-[9.5px]">
                  {isCashToPending ? 'Impacto na Gaveta de Dinheiro' : 'Impacto na Conferência'}
                </p>
                <p className="text-slate-700 dark:text-[#e9edef] font-medium mt-0.5 tabular-nums">
                  {isCashToPending ? (
                    <>
                      Diferença na gaveta:{' '}
                      <strong className="text-rose-600 dark:text-rose-400">
                        {formatCents(suggestion.drawerTargetCents || -suggestion.amountCents)}
                      </strong>{' '}
                      → Ao mudar para <strong>Nota Pendente</strong>, abate{' '}
                      <strong className="text-emerald-600 dark:text-emerald-400">
                        {formatCents(suggestion.amountCents)}
                      </strong>{' '}
                      do Saldo em Dinheiro.
                    </>
                  ) : (
                    <>
                      Sobra na gaveta:{' '}
                      <strong className="text-indigo-600 dark:text-indigo-400">
                        +{formatCents(suggestion.drawerTargetCents || suggestion.amountCents)}
                      </strong>{' '}
                      → Ao mudar para <strong>Dinheiro</strong>, explica{' '}
                      <strong className="text-emerald-600 dark:text-emerald-400">
                        {formatCents(suggestion.amountCents)}
                      </strong>
                      .
                    </>
                  )}
                </p>
              </>
            ) : (
              <>
                <div className="flex items-center justify-between gap-1.5 flex-wrap">
                  <span className="text-[10px] font-black uppercase tracking-wide text-indigo-700 dark:text-indigo-300">
                    Entrou no Banco / Maquininha
                  </span>
                  <div className="flex items-center gap-1.5 flex-wrap">
                    {isMultiRealSplit && (
                      <span className="px-2 py-0.5 rounded-md bg-indigo-500/15 border border-indigo-500/35 text-indigo-700 dark:text-indigo-200 text-[10px] font-black tabular-nums">
                        Soma ({realItemsList.length}): {formatCents(realSumCents)}
                      </span>
                    )}
                    <CashOriginStatusPill origin="bank_unmatched" compact />
                  </div>
                </div>
                <p className="text-[10px] text-slate-500 dark:text-[#8696a0]">
                  Recebimento real apurado (ainda sem venda vinculada no PDV)
                </p>
                <div className="space-y-1">
                  {(suggestion.realItems || []).map((r) => {
                    const rProv = describeItemReportProvenance(r);
                    return (
                      <div
                        key={r.id}
                        className="rounded-lg bg-slate-50/90 dark:bg-[#111b21] border border-slate-200/60 dark:border-[#2a3942]/80 px-2 py-1.5 space-y-1"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-1.5">
                          <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                            <CashItemSourceBadges item={r} sideOverride="real" compact />
                            <span className="text-slate-700 dark:text-[#e9edef] font-semibold">
                              {r.timeStr || '-'} • {r.description}
                            </span>
                          </div>
                          <strong className="tabular-nums text-indigo-700 dark:text-indigo-300 shrink-0">
                            {formatCents(r.amountCents)}
                          </strong>
                        </div>
                        {(rProv.shortFileLabel || rProv.terminalCode || onInspectInRawReport) && (
                          <div className="flex flex-wrap items-center justify-between gap-1 text-[10px]">
                            <div className="flex flex-wrap items-center gap-1">
                              {rProv.shortFileLabel && (
                                <span className="px-1.5 py-0.2 rounded bg-white dark:bg-[#202c33] border border-slate-200 dark:border-[#2a3942] text-slate-600 dark:text-[#aebac1]">
                                  📄 {rProv.shortFileLabel} {rProv.rowBadgeText ? `• ${rProv.rowBadgeText}` : ''}
                                </span>
                              )}
                              {rProv.terminalCode && onEditPosNickname && (
                                <button
                                  type="button"
                                  onClick={() => onEditPosNickname(rProv.terminalCode, r.source)}
                                  className="px-1.5 py-0.2 rounded bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-500/35 text-cyan-800 dark:text-cyan-200 font-black inline-flex items-center gap-1"
                                >
                                  <Tag size={9} /> {rProv.terminalBadgeText || `PDC ${rProv.terminalCode}`}
                                </button>
                              )}
                              {rProv.wrongPeriodFileWarning && (
                                <span className="px-1.5 py-0.2 rounded bg-rose-500/15 border border-rose-500/35 text-rose-700 dark:text-rose-300 font-black">
                                  ⚠ {rProv.wrongPeriodFileWarning}
                                </span>
                              )}
                            </div>
                            {onInspectInRawReport && (
                              <button
                                type="button"
                                onClick={() => onInspectInRawReport(r)}
                                className="px-1.5 py-0.5 rounded bg-cyan-500/12 hover:bg-cyan-500/25 border border-cyan-500/30 text-cyan-700 dark:text-cyan-300 font-black inline-flex items-center gap-1"
                              >
                                <FileSpreadsheet size={10} /> Relatório
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </>
            )}
          </div>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2 shrink-0">
        {isDrawerAnomaly && canQuickReclassify && suggestion.suggestedTargetCategory ? (
          <button
            type="button"
            onClick={() => onReclassifySystemItems?.(sysIds, suggestion.suggestedTargetCategory!)}
            className="px-3.5 py-2 min-h-[40px] rounded-xl bg-emerald-500 hover:bg-emerald-600 text-white text-xs font-bold flex items-center gap-1.5 active:scale-95 transition-all"
          >
            <ArrowRightLeft size={14} />
            {suggestion.suggestedTargetCategory === 'pendente'
              ? 'Mudar p/ Pendente'
              : `Mudar p/ ${TARGET_LABEL[suggestion.suggestedTargetCategory]}`}
          </button>
        ) : (
          <>
            <button
              type="button"
              onClick={() => onConfirmSuggestion(suggestion.id)}
              className={`px-3.5 py-2 min-h-[40px] rounded-xl ${
                isNextDayBankDelay ? 'bg-violet-600 hover:bg-violet-700' : 'bg-emerald-500 hover:bg-emerald-600'
              } text-white text-xs font-bold flex items-center gap-1.5 active:scale-95 transition-all`}
            >
              <CheckCircle2 size={14} /> {isNextDayBankDelay ? 'Confirmar Vínculo D → D+1' : 'Confirmar Vínculo'}
            </button>
            {isCashSimilarity && canQuickReclassify && suggestion.suggestedTargetCategory && (
              <button
                type="button"
                onClick={() => onReclassifySystemItems?.(sysIds, suggestion.suggestedTargetCategory!)}
                className="px-3 py-2 min-h-[40px] rounded-xl bg-cyan-600 hover:bg-cyan-700 text-white text-xs font-bold flex items-center gap-1.5 active:scale-95 transition-all"
              >
                <ArrowRightLeft size={14} /> Mudar p/ {TARGET_LABEL[suggestion.suggestedTargetCategory]}
              </button>
            )}
          </>
        )}

        <button
          type="button"
          onClick={() => onRejectSuggestion(suggestion.id)}
          className="px-3 py-2 min-h-[40px] rounded-xl border border-slate-300 dark:border-[#2a3942] hover:bg-rose-500/10 hover:text-rose-500 text-slate-600 dark:text-[#aebac1] text-xs font-bold flex items-center gap-1 active:scale-95 transition-all"
        >
          <XCircle size={14} /> Rejeitar
        </button>

        {!isDrawerAnomaly && realIds.length > 0 && onIgnoreRealItemsAsNonPdv && (
          <button
            type="button"
            onClick={() => onIgnoreRealItemsAsNonPdv(realIds)}
            title="Marcar a entrada do banco/extrato como Não-PDV (transferência/crédito externo) para desconsiderar desta sugestão e dos totais do caixa"
            className="px-3 py-2 min-h-[40px] rounded-xl border border-amber-500/40 bg-amber-500/10 hover:bg-amber-500/20 text-amber-800 dark:text-amber-200 text-xs font-bold flex items-center gap-1 active:scale-95 transition-all"
          >
            <EyeOff size={14} /> Não é PDV (Desconsiderar)
          </button>
        )}

        {!isDrawerAnomaly && firstOfxReal && suggestedOfxOrigin && onAlwaysIgnoreOfxOrigin && (
          <button
            type="button"
            onClick={() => onAlwaysIgnoreOfxOrigin(firstOfxReal)}
            title={`Salvar regra permanente na Fórmula 1 para ignorar sempre "${suggestedOfxOrigin}" como Não-PDV`}
            className="px-3 py-2 min-h-[40px] rounded-xl border border-rose-500/35 bg-rose-500/10 hover:bg-rose-500/20 text-rose-700 dark:text-rose-300 text-xs font-bold flex items-center gap-1 active:scale-95 transition-all"
          >
            <Ban size={13} /> Sempre Ignorar ({suggestedOfxOrigin.slice(0, 18)})
          </button>
        )}
      </div>
    </div>
  );
};
