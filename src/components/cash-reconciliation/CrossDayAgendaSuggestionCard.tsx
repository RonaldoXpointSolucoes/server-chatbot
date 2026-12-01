import React from 'react';
import {
  CalendarClock,
  CheckCircle2,
  CreditCard,
  SlidersHorizontal,
  Sparkles,
  UserCheck,
  XCircle
} from 'lucide-react';
import {
  CashPendingAgendaItem,
  CashReconciliationItem,
  formatCents
} from '../../types/cashReconciliation';
import { formatDateBr } from '../../utils/cashReconciliationServiceHelper.mjs';

export interface CrossDayAgendaSuggestion {
  id: string;
  agendaItem: CashPendingAgendaItem;
  realItems: CashReconciliationItem[];
  companionSystemItems?: CashReconciliationItem[];
  deductAmountCents?: number;
  fullReceiptAmountCents?: number;
  amountCents: number;
  diffCents: number;
  absDiff: number;
  similarityPct: number;
  nameMatched: boolean;
  matchType: 'single_cross_day' | 'split_cross_day' | 'partial_cross_day';
  reasonText: string;
}

interface CrossDayAgendaSuggestionCardProps {
  suggestion: CrossDayAgendaSuggestion;
  variant?: 'default' | 'compact';
  onConfirmCrossDaySuggestion: (suggestion: CrossDayAgendaSuggestion) => void;
  onEditCrossDaySuggestion?: (suggestion: CrossDayAgendaSuggestion) => void;
  onRejectCrossDaySuggestion?: (suggestionId: string) => void;
}

function formatSignedDiff(cents: number): string {
  if (cents === 0) return 'Bate exato!';
  const sign = cents > 0 ? '+' : '-';
  return `Dif. ${sign}${formatCents(Math.abs(cents))}`;
}

export const CrossDayAgendaSuggestionCard: React.FC<CrossDayAgendaSuggestionCardProps> = ({
  suggestion,
  variant = 'default',
  onConfirmCrossDaySuggestion,
  onEditCrossDaySuggestion,
  onRejectCrossDaySuggestion
}) => {
  const { agendaItem, realItems } = suggestion;

  return (
    <div
      className={`rounded-2xl border border-amber-500/45 bg-gradient-to-br from-amber-500/[0.08] via-cyan-500/[0.05] to-emerald-500/[0.06] p-4 flex flex-col ${
        variant === 'default' ? 'lg:flex-row lg:items-center' : 'sm:flex-row sm:items-center'
      } justify-between gap-4`}
    >
      <div className="space-y-1.5 flex-1 min-w-0">
        <div className="flex items-center gap-2 flex-wrap">
          <span className="px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-800 dark:text-amber-200 text-[10px] font-black uppercase inline-flex items-center gap-1">
            <CalendarClock size={11} />{' '}
            {suggestion.matchType === 'partial_cross_day'
              ? 'Agenda Cross-Dias • Sobra Embutida'
              : 'Agenda Cross-Dias • Quitação'}
          </span>
          <span className="px-2 py-0.5 rounded-full bg-cyan-500/15 text-cyan-800 dark:text-cyan-200 text-[10px] font-bold">
            Origem {formatDateBr(agendaItem.originDate)}
          </span>
          <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 text-[10px] font-black tabular-nums">
            <Sparkles size={10} className="inline mr-1" />
            {suggestion.similarityPct}% compatível
          </span>
          {suggestion.nameMatched && (
            <span className="px-2 py-0.5 rounded-full bg-indigo-500/20 text-indigo-700 dark:text-indigo-200 text-[10px] font-black inline-flex items-center gap-1">
              <UserCheck size={10} /> Nome compatível
            </span>
          )}
          {realItems.length > 1 && (
            <span className="px-2 py-0.5 rounded-full bg-purple-500/15 text-purple-700 dark:text-purple-200 text-[10px] font-black inline-flex items-center gap-1">
              <CreditCard size={10} /> {realItems.length} recebimentos somados
            </span>
          )}
          <span className="text-sm font-black text-slate-900 dark:text-white tabular-nums">
            {formatCents(suggestion.amountCents)}
          </span>
          <span
            className={`text-[10.5px] font-bold tabular-nums ${
              suggestion.absDiff === 0
                ? 'text-emerald-600 dark:text-emerald-400'
                : 'text-amber-600 dark:text-amber-300'
            }`}
          >
            ({formatSignedDiff(suggestion.diffCents)})
          </span>
        </div>

        <p className="text-xs font-semibold text-slate-700 dark:text-[#d1d7db] leading-relaxed">
          {suggestion.reasonText}
        </p>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-2 pt-1 text-[11px]">
          <div className="rounded-xl bg-white/85 dark:bg-[#111b21]/85 px-3 py-2 border border-amber-500/25">
            <p className="font-bold text-amber-700 dark:text-amber-300 uppercase text-[9.5px]">
              Pendência na Agenda Financeira (Em Espera)
            </p>
            <p className="text-slate-800 dark:text-[#e9edef] font-bold mt-0.5">
              {agendaItem.title} —{' '}
              <strong className="text-rose-600 dark:text-rose-400 tabular-nums">
                {formatCents(agendaItem.amountCents)}
              </strong>
            </p>
            <p className="text-[10.5px] text-slate-500 dark:text-[#8696a0] mt-0.5">
              Orig.: {formatDateBr(agendaItem.originDate)} • Agenda p/: {formatDateBr(agendaItem.dueDate)}
              {agendaItem.customerOrSupplier ? ` • Cliente: ${agendaItem.customerOrSupplier}` : ''}
            </p>
          </div>

          <div className="rounded-xl bg-white/85 dark:bg-[#111b21]/85 px-3 py-2 border border-indigo-500/25">
            <p className="font-bold text-indigo-700 dark:text-indigo-300 uppercase text-[9.5px]">
              {suggestion.matchType === 'partial_cross_day'
                ? 'Recebimento Misto Neste Caixa (Preserva Venda de Hoje)'
                : 'Recebimento sem Venda Neste Caixa (Banco / Maquininha)'}
            </p>
            {realItems.map((r) => (
              <p key={r.id} className="text-slate-800 dark:text-[#e9edef] font-medium mt-0.5">
                <strong className="uppercase text-[10px] text-cyan-700 dark:text-cyan-300 mr-1">
                  {r.source}
                </strong>
                {r.timeStr || '-'} • {r.description} —{' '}
                <strong className="tabular-nums text-indigo-600 dark:text-indigo-300">
                  {formatCents(suggestion.fullReceiptAmountCents ?? r.amountCents)}
                </strong>
                {suggestion.matchType === 'partial_cross_day' && suggestion.deductAmountCents ? (
                  <span className="ml-1.5 text-[10px] font-bold text-emerald-700 dark:text-emerald-300">
                    (abate {formatCents(suggestion.deductAmountCents)})
                  </span>
                ) : null}
              </p>
            ))}
            {suggestion.companionSystemItems && suggestion.companionSystemItems.length > 0 && (
              <p className="text-[10.5px] text-slate-600 dark:text-[#aebac1] mt-1">
                Venda preservada neste caixa:{' '}
                <strong className="text-slate-800 dark:text-[#e9edef]">
                  {suggestion.companionSystemItems
                    .map((s) => `${s.description} (${formatCents(s.amountCents)})`)
                    .join(' + ')}
                </strong>
              </p>
            )}
          </div>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2 shrink-0">
        <button
          type="button"
          onClick={() => onConfirmCrossDaySuggestion(suggestion)}
          className="px-3.5 py-2 min-h-[40px] rounded-xl bg-emerald-500 hover:bg-emerald-600 text-white text-xs font-black flex items-center gap-1.5 shadow-sm active:scale-95 transition-all"
          title="Dá baixa na pendência da Agenda e abate o valor correspondente deste recebimento em 1 clique"
        >
          <CheckCircle2 size={14} />{' '}
          {suggestion.matchType === 'partial_cross_day'
            ? `Abater ${formatCents(suggestion.deductAmountCents ?? suggestion.amountCents)} (Parcial)`
            : 'Confirmar Quitação (Agenda + Caixa)'}
        </button>

        {onEditCrossDaySuggestion && (
          <button
            type="button"
            onClick={() => onEditCrossDaySuggestion(suggestion)}
            className="px-3 py-2 min-h-[40px] rounded-xl border border-slate-300 dark:border-[#2a3942] bg-white/90 dark:bg-[#111b21] hover:border-[#00a884] text-slate-700 dark:text-[#e9edef] text-xs font-bold flex items-center gap-1.5 active:scale-95 transition-all"
            title="Abrir tela de baixa com este pagamento pré-selecionado para anexar foto ou ajustar detalhes"
          >
            <SlidersHorizontal size={13} /> Baixar / Ajustar
          </button>
        )}

        {onRejectCrossDaySuggestion && (
          <button
            type="button"
            onClick={() => onRejectCrossDaySuggestion(suggestion.id)}
            className="px-3 py-2 min-h-[40px] rounded-xl border border-slate-300 dark:border-[#2a3942] hover:bg-rose-500/10 hover:text-rose-500 text-slate-600 dark:text-[#aebac1] text-xs font-bold flex items-center gap-1 active:scale-95 transition-all"
          >
            <XCircle size={14} /> Ignorar
          </button>
        )}
      </div>
    </div>
  );
};
