import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRightLeft,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  FileText,
  Percent,
  Receipt,
  Sparkles,
  Utensils
} from 'lucide-react';
import {
  CashReconciliationItem,
  CashReconciliationResult,
  ParsedCashFileResult,
  formatCents
} from '../../types/cashReconciliation';
import { buildBlindCloseReportSummary } from '../../utils/cashReconciliationServiceHelper.mjs';

interface CashBlindCloseReportCardProps {
  parsedFiles?: ParsedCashFileResult[];
  result: CashReconciliationResult;
  onInspectOperationItem?: (item: CashReconciliationItem) => void;
  onSelectMirrorCategory?: (mirrorKey: string) => void;
  onOpenHealthMetric?: (metricKey: 'discounts' | 'cancelled') => void;
  onApplyPreviousFundo?: (cents: number) => void;
}

function mapControleMethodToMirrorKey(method: string): string | null {
  const upper = String(method || '').toUpperCase();
  if (upper.includes('DINHEIRO')) return 'saldo_dinheiro';
  if (upper.includes('CARTAO') || upper.includes('CARTÃO')) return 'cartao';
  if (upper.includes('PIX')) return 'pix';
  if (upper.includes('PENDENTE')) return 'pendentes';
  if (upper.includes('SANGRIA')) return 'saldo_dinheiro';
  return null;
}

export const CashBlindCloseReportCard: React.FC<CashBlindCloseReportCardProps> = ({
  parsedFiles = [],
  result,
  onInspectOperationItem,
  onSelectMirrorCategory,
  onOpenHealthMetric,
  onApplyPreviousFundo
}) => {
  const blind = useMemo(
    () => buildBlindCloseReportSummary(parsedFiles, result),
    [parsedFiles, result]
  );

  const diag = result?.cashDrawerSummary?.drawerDiagnosis || null;
  const shouldAutoExpand = Boolean(
    diag?.isSystemNegative ||
      diag?.missingInitialFund ||
      blind.cascade.saldoFinalCents < 0 ||
      blind.discounts.length > 0 ||
      blind.transfers.length > 0
  );
  const [expanded, setExpanded] = useState<boolean>(shouldAutoExpand);

  if (!blind.hasBlindClose) {
    return null;
  }

  const { header, cascade, controleRows, controleTotalRow, discounts, transfers, reopenedTables, internalConsumptionItems } =
    blind;

  const missingSuprimento = cascade.suprimentoCaixaCents === 0;
  const prevFundoSuggestCents = Number(diag?.previousSession?.cashSangriaCents || 0);

  return (
    <section className="rounded-2xl border border-indigo-500/30 bg-gradient-to-br from-gray-900 via-gray-900 to-indigo-950/20 shadow-xl overflow-hidden">
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="w-full flex flex-wrap items-center justify-between gap-3 px-5 py-4 text-left hover:bg-gray-800/40 transition-colors"
      >
        <div className="flex items-start gap-3 min-w-0">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-indigo-500/40 bg-indigo-500/15 text-indigo-300">
            <FileText className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-sm font-black text-white">
                Fita Completa de Caixa Cego (Auditoria do Turno)
              </h3>
              {header.turnLabel && (
                <span className="rounded-full border border-indigo-500/30 bg-indigo-500/10 px-2 py-0.5 text-[10px] font-bold text-indigo-300">
                  Turno {header.turnLabel}
                </span>
              )}
              {header.machineName && (
                <span className="rounded-full border border-gray-700 bg-gray-800 px-2 py-0.5 text-[10px] font-semibold text-gray-300">
                  {header.machineName}
                </span>
              )}
              {missingSuprimento && (
                <span className="rounded-full border border-rose-500/50 bg-rose-500/15 px-2.5 py-0.5 text-[10px] font-black text-rose-300">
                  Suprimento de Caixa R$ 0,00 (Sem Fundo Inicial)
                </span>
              )}
            </div>
            <p className="text-xs text-gray-400 mt-0.5 truncate">
              {blind.fileName}
              {header.operatorName ? ` • Operador: ${header.operatorName}` : ''}
              {header.startTime || header.endTime
                ? ` • ${header.startTime || '?'} às ${header.endTime || '?'}`
                : ''}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span className="rounded-lg border border-gray-700 bg-gray-950/70 px-2.5 py-1 text-[11px] font-bold text-gray-200 tabular-nums">
            Bruto: {formatCents(cascade.faturamentoBrutoCents)}
          </span>
          <span
            className={`rounded-lg border px-2.5 py-1 text-[11px] font-bold tabular-nums ${
              missingSuprimento
                ? 'border-rose-500/40 bg-rose-500/10 text-rose-300'
                : 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
            }`}
          >
            Suprimento: {formatCents(cascade.suprimentoCaixaCents)}
          </span>
          <span className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-1 text-[11px] font-bold text-amber-300 tabular-nums">
            Descontos: {discounts.length}x ({formatCents(cascade.descontosCents)})
          </span>
          <span className="rounded-lg border border-indigo-500/30 bg-indigo-500/10 px-2.5 py-1 text-[11px] font-bold text-indigo-300">
            Mesas Transf.: {transfers.length}x
          </span>
          <span
            className={`rounded-lg border px-2.5 py-1 text-[11px] font-black tabular-nums ${
              cascade.saldoFinalCents < 0
                ? 'border-rose-500/50 bg-rose-500/15 text-rose-300'
                : 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
            }`}
          >
            Saldo Final: {formatCents(cascade.saldoFinalCents)}
          </span>
          <span className="ml-1 text-gray-400">
            {expanded ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
          </span>
        </div>
      </button>

      {expanded && (
        <div className="border-t border-gray-800/80 p-5 space-y-5 bg-gray-950/40">
          {missingSuprimento && (
            <div className="rounded-xl border border-rose-500/40 bg-rose-950/25 p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
              <div className="flex items-start gap-2.5 text-xs">
                <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                <div>
                  <div className="font-bold text-rose-300">
                    Evidência Crítica: Caixa aberto sem Suprimento / Fundo de Caixa inicial (R$ 0,00)
                  </div>
                  <p className="text-gray-300 mt-1">
                    Na fita de Caixa Cego, a linha{' '}
                    <span className="font-mono font-bold text-white">suprimento de Caixa</span> veio zerada.
                    {prevFundoSuggestCents > 0 && diag?.previousSession ? (
                      <>
                        {' '}
                        No fechamento anterior ({diag.previousSession.referenceDate}), a gaveta terminou com{' '}
                        <strong className="text-emerald-300">
                          {formatCents(prevFundoSuggestCents)}
                        </strong>
                        {diag.previousSession.simulatedDiffCents != null ? (
                          <>
                            {' '}
                            — aplicando esse fundo, a diferença do caixa cairia para{' '}
                            <strong className="text-indigo-300">
                              {formatCents(diag.previousSession.simulatedDiffCents)}
                            </strong>
                            .
                          </>
                        ) : (
                          '.'
                        )}
                      </>
                    ) : (
                      ' Quando as saídas/sangrias superam as vendas em dinheiro do dia sem esse fundo registrado, o Saldo Sistema fica negativo.'
                    )}
                  </p>
                </div>
              </div>
              {onApplyPreviousFundo && prevFundoSuggestCents > 0 && (
                <button
                  type="button"
                  onClick={() => onApplyPreviousFundo(prevFundoSuggestCents)}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3.5 py-2 text-xs font-bold text-white hover:bg-emerald-500 shrink-0 shadow-lg shadow-emerald-600/20 transition-all"
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  Simular / Aplicar Fundo D-1 ({formatCents(prevFundoSuggestCents)})
                </button>
              )}
            </div>
          )}

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {/* Cascata do Fechamento (estilo fita térmica) */}
            <div className="rounded-xl border border-gray-800 bg-gray-900/90 p-4 space-y-2.5">
              <div className="flex items-center justify-between border-b border-gray-800 pb-2">
                <h4 className="text-xs font-black uppercase tracking-wider text-indigo-300 flex items-center gap-1.5">
                  <Receipt className="w-3.5 h-3.5" />
                  Demonstrativo da Fita (Faturamento ➔ Saldo Final)
                </h4>
                <span className="text-[10px] text-gray-500 font-mono">Valores clicáveis p/ auditar</span>
              </div>

              <div className="space-y-1.5 text-xs">
                <div className="flex items-center justify-between px-2 py-1 rounded bg-gray-950/60">
                  <span className="font-semibold text-gray-300">1 / 2. Faturamento Bruto</span>
                  <span className="font-black text-white tabular-nums">
                    {formatCents(cascade.faturamentoBrutoCents)}
                  </span>
                </div>

                <button
                  type="button"
                  onClick={() => onOpenHealthMetric?.('discounts')}
                  className="w-full flex items-center justify-between px-2 py-1 rounded hover:bg-gray-800/70 transition-colors text-left"
                >
                  <span className="text-amber-300 flex items-center gap-1">
                    <span>- Descontos (10% / pedidos)</span>
                    <ExternalLink className="w-3 h-3 opacity-60" />
                  </span>
                  <span className="font-bold text-amber-300 tabular-nums">
                    -{formatCents(cascade.descontosCents)}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => onSelectMirrorCategory?.('pendentes')}
                  className="w-full flex items-center justify-between px-2 py-1 rounded hover:bg-gray-800/70 transition-colors text-left"
                >
                  <span className="text-amber-200 flex items-center gap-1">
                    <span>- Pendentes (contas a receber)</span>
                    <ExternalLink className="w-3 h-3 opacity-60" />
                  </span>
                  <span className="font-bold text-amber-200 tabular-nums">
                    -{formatCents(cascade.pendentesCents)}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => onOpenHealthMetric?.('discounts')}
                  className="w-full flex items-center justify-between px-2 py-1 rounded hover:bg-gray-800/70 transition-colors text-left"
                >
                  <span className="text-sky-300 flex items-center gap-1">
                    <span>
                      - Consumo Interno
                      {cascade.consumoInternoCustoCents > 0
                        ? ` (Custo CMV: ${formatCents(cascade.consumoInternoCustoCents)})`
                        : ''}
                    </span>
                    <ExternalLink className="w-3 h-3 opacity-60" />
                  </span>
                  <span className="font-bold text-sky-300 tabular-nums">
                    -{formatCents(cascade.consumoInternoCents)}
                  </span>
                </button>

                <div className="flex items-center justify-between px-2 py-1.5 rounded border-t border-gray-800 bg-gray-950/70">
                  <span className="font-bold text-gray-200">3. Faturamento Líquido</span>
                  <span
                    className={`font-black tabular-nums ${
                      cascade.faturamentoLiquidoCents < 0 ? 'text-rose-400' : 'text-white'
                    }`}
                  >
                    {formatCents(cascade.faturamentoLiquidoCents)}
                  </span>
                </div>

                <button
                  type="button"
                  onClick={() => onSelectMirrorCategory?.('saldo_dinheiro')}
                  className={`w-full flex items-center justify-between px-2 py-1.5 rounded border transition-colors text-left ${
                    missingSuprimento
                      ? 'border-rose-500/40 bg-rose-950/20 hover:bg-rose-950/35'
                      : 'border-emerald-500/35 bg-emerald-950/20 hover:bg-emerald-950/35'
                  }`}
                >
                  <span
                    className={`font-bold flex items-center gap-1 ${
                      missingSuprimento ? 'text-rose-300' : 'text-emerald-300'
                    }`}
                  >
                    <span>+ Suprimento de Caixa (Fundo Inicial do Turno)</span>
                    <ExternalLink className="w-3 h-3 opacity-70" />
                  </span>
                  <span
                    className={`font-black tabular-nums ${
                      missingSuprimento ? 'text-rose-300' : 'text-emerald-300'
                    }`}
                  >
                    {formatCents(cascade.suprimentoCaixaCents)}
                  </span>
                </button>

                <div className="flex items-center justify-between px-2 py-1 rounded">
                  <span className="font-semibold text-gray-300">4. Receita (Líquido + Suprimento)</span>
                  <span
                    className={`font-bold tabular-nums ${
                      cascade.receitaCents < 0 ? 'text-rose-400' : 'text-gray-100'
                    }`}
                  >
                    {formatCents(cascade.receitaCents)}
                  </span>
                </div>

                <button
                  type="button"
                  onClick={() => onSelectMirrorCategory?.('saldo_dinheiro')}
                  className="w-full flex items-center justify-between px-2 py-1 rounded hover:bg-gray-800/70 transition-colors text-left"
                >
                  <span className="text-rose-300 flex items-center gap-1">
                    <span>5. Pagamento a Fornecedores / Saídas</span>
                    <ExternalLink className="w-3 h-3 opacity-60" />
                  </span>
                  <span className="font-bold text-rose-300 tabular-nums">
                    -{formatCents(cascade.pagamentoFornecedoresCents)}
                  </span>
                </button>

                <div className="flex items-center justify-between px-2.5 py-2 rounded-lg border border-gray-700 bg-gray-950">
                  <span className="font-black text-white">Saldo Final (Fita Caixa Cego)</span>
                  <span
                    className={`text-sm font-black tabular-nums ${
                      cascade.saldoFinalCents < 0 ? 'text-rose-400' : 'text-emerald-300'
                    }`}
                  >
                    {formatCents(cascade.saldoFinalCents)}
                  </span>
                </div>
              </div>
            </div>

            {/* Tabela CONTROLE Sistema x Informado x Diferença */}
            <div className="rounded-xl border border-gray-800 bg-gray-900/90 p-4 space-y-2.5">
              <div className="flex items-center justify-between border-b border-gray-800 pb-2">
                <h4 className="text-xs font-black uppercase tracking-wider text-emerald-300">
                  CONTROLE (Sistema × Informado × Diferença)
                </h4>
                <span className="text-[10px] text-gray-500">Clique na linha para abrir conciliação</span>
              </div>

              {controleRows.length === 0 ? (
                <div className="text-xs text-gray-400 py-6 text-center">
                  Bloco CONTROLE não encontrado nesta fita.
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="border-b border-gray-800 text-[10px] uppercase text-gray-400">
                        <th className="py-1.5 text-left font-bold">Forma</th>
                        <th className="py-1.5 text-right font-bold">Sistema</th>
                        <th className="py-1.5 text-right font-bold">Informado</th>
                        <th className="py-1.5 text-right font-bold">Diferença</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-800/70">
                      {controleRows.map((row, idx) => {
                        const mirrorKey = mapControleMethodToMirrorKey(row.method);
                        const isNegSys = row.sistemaCents < 0;
                        const isDiffZero = Math.abs(row.diffCents) <= 5;
                        return (
                          <tr
                            key={`${row.method}_${idx}`}
                            onClick={() => mirrorKey && onSelectMirrorCategory?.(mirrorKey)}
                            className={`transition-colors ${
                              mirrorKey ? 'cursor-pointer hover:bg-gray-800/60' : ''
                            }`}
                          >
                            <td className="py-2 font-bold text-gray-200 flex items-center gap-1.5">
                              <span>{row.method}</span>
                              {isNegSys && (
                                <span className="rounded bg-rose-500/20 px-1.5 py-0.5 text-[9px] font-black text-rose-300">
                                  NEGATIVO
                                </span>
                              )}
                            </td>
                            <td
                              className={`py-2 text-right font-bold tabular-nums ${
                                isNegSys ? 'text-rose-400' : 'text-gray-200'
                              }`}
                            >
                              {formatCents(row.sistemaCents)}
                            </td>
                            <td className="py-2 text-right font-bold tabular-nums text-white">
                              {formatCents(row.informadoCents)}
                            </td>
                            <td
                              className={`py-2 text-right font-black tabular-nums ${
                                isDiffZero
                                  ? 'text-emerald-400'
                                  : row.diffCents < 0
                                    ? 'text-rose-400'
                                    : 'text-sky-300'
                              }`}
                            >
                              {row.diffCents > 0 ? `+${formatCents(row.diffCents)}` : formatCents(row.diffCents)}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                    {controleTotalRow && (
                      <tfoot>
                        <tr className="border-t-2 border-gray-700 font-black text-white bg-gray-950/60">
                          <td className="py-2">TOTAL FITA</td>
                          <td className="py-2 text-right tabular-nums">
                            {formatCents(controleTotalRow.sistemaCents)}
                          </td>
                          <td className="py-2 text-right tabular-nums">
                            {formatCents(controleTotalRow.informadoCents)}
                          </td>
                          <td
                            className={`py-2 text-right tabular-nums ${
                              controleTotalRow.diffCents < 0 ? 'text-rose-400' : 'text-sky-300'
                            }`}
                          >
                            {controleTotalRow.diffCents > 0
                              ? `+${formatCents(controleTotalRow.diffCents)}`
                              : formatCents(controleTotalRow.diffCents)}
                          </td>
                        </tr>
                      </tfoot>
                    )}
                  </table>
                </div>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {/* Bloco CAIXA / DESCONTOS por Pedido */}
            <div className="rounded-xl border border-gray-800 bg-gray-900/90 p-4 space-y-2.5">
              <div className="flex items-center justify-between border-b border-gray-800 pb-2">
                <h4 className="text-xs font-black uppercase tracking-wider text-amber-300 flex items-center gap-1.5">
                  <Percent className="w-3.5 h-3.5" />
                  CAIXA / DESCONTOS por Pedido ({discounts.length})
                </h4>
                <span className="text-xs font-black text-amber-300 tabular-nums">
                  {formatCents(cascade.descontosCents)}
                </span>
              </div>
              {discounts.length === 0 ? (
                <div className="text-xs text-gray-500 py-3">Nenhum desconto discriminado por pedido na fita.</div>
              ) : (
                <div className="max-h-60 overflow-y-auto space-y-1.5 pr-1">
                  {discounts.map((d) => (
                    <div
                      key={d.id}
                      onClick={() => d.matchedOperation && onInspectOperationItem?.(d.matchedOperation)}
                      className={`flex items-center justify-between gap-2 rounded-lg border border-gray-800 bg-gray-950/70 px-3 py-2 text-xs ${
                        d.matchedOperation
                          ? 'cursor-pointer hover:border-amber-500/40 hover:bg-gray-800/70 transition-colors'
                          : ''
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono font-black text-white">Ped. #{d.pedido || '—'}</span>
                          {d.mod && (
                            <span className="rounded border border-gray-700 bg-gray-800 px-1.5 py-0.5 text-[10px] font-semibold text-gray-300">
                              {d.mod}
                            </span>
                          )}
                          {d.hora && <span className="text-[11px] text-gray-400 font-mono">{d.hora}</span>}
                        </div>
                        {d.matchedOperation && (
                          <div className="text-[11px] text-emerald-300/90 mt-0.5 truncate">
                            {d.matchedOperation.description} • {formatCents(d.matchedOperation.amountCents)} (clique p/ ver pedido)
                          </div>
                        )}
                      </div>
                      <span className="font-black tabular-nums text-amber-300 shrink-0">
                        -{formatCents(d.discountCents)}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Bloco MESAS TRANSFERIDAS / REABERTAS & CONSUMO INTERNO */}
            <div className="rounded-xl border border-gray-800 bg-gray-900/90 p-4 space-y-3">
              <div className="flex items-center justify-between border-b border-gray-800 pb-2">
                <h4 className="text-xs font-black uppercase tracking-wider text-purple-300 flex items-center gap-1.5">
                  <ArrowRightLeft className="w-3.5 h-3.5" />
                  Mesas Transferidas ({transfers.length}) & Consumo Interno
                </h4>
              </div>

              {transfers.length === 0 && reopenedTables.length === 0 ? (
                <div className="text-xs text-gray-500 py-2">
                  Nenhuma transferência ou reabertura de mesa registrada nesta fita.
                </div>
              ) : (
                <div className="max-h-40 overflow-y-auto space-y-1.5 pr-1">
                  {transfers.map((tr) => (
                    <div
                      key={tr.id}
                      onClick={() => tr.matchedOperation && onInspectOperationItem?.(tr.matchedOperation)}
                      className={`flex items-center justify-between gap-2 rounded-lg border border-purple-500/25 bg-purple-950/15 px-3 py-2 text-xs ${
                        tr.matchedOperation
                          ? 'cursor-pointer hover:border-purple-400/50 hover:bg-purple-950/30 transition-colors'
                          : ''
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="font-bold text-purple-200">
                          Mesa {tr.fromTable || '?'} ➔ Mesa {tr.toTable || '?'}
                        </div>
                        {tr.matchedOperation ? (
                          <div className="text-[11px] text-emerald-300/90 truncate">
                            {tr.matchedOperation.description} • {formatCents(tr.matchedOperation.amountCents)} (clique p/ abrir)
                          </div>
                        ) : (
                          <div className="text-[11px] text-gray-400 truncate font-mono">{tr.rawText}</div>
                        )}
                      </div>
                      <span className="font-black tabular-nums text-purple-300 shrink-0">
                        {formatCents(tr.amountCents)}
                      </span>
                    </div>
                  ))}
                  {reopenedTables.map((rb) => (
                    <div
                      key={rb.id}
                      onClick={() => rb.matchedOperation && onInspectOperationItem?.(rb.matchedOperation)}
                      className={`flex items-center justify-between gap-2 rounded-lg border border-amber-500/25 bg-amber-950/15 px-3 py-2 text-xs ${
                        rb.matchedOperation ? 'cursor-pointer hover:bg-amber-950/30' : ''
                      }`}
                    >
                      <span className="truncate text-amber-200">{rb.rawText}</span>
                      {rb.amountCents > 0 && (
                        <span className="font-bold tabular-nums text-amber-300 shrink-0">
                          {formatCents(rb.amountCents)}
                        </span>
                      )}
                    </div>
                  ))}
                </div>
              )}

              {(cascade.consumoInternoCents > 0 || internalConsumptionItems.length > 0) && (
                <div className="rounded-lg border border-sky-500/30 bg-sky-950/20 p-3 space-y-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-bold text-sky-300 flex items-center gap-1.5">
                      <Utensils className="w-3.5 h-3.5" />
                      Consumo Interno (Venda / CMV)
                    </span>
                    <span className="font-black text-sky-200 tabular-nums">
                      {formatCents(cascade.consumoInternoCents)}
                      {cascade.consumoInternoCustoCents > 0
                        ? ` (Custo ${formatCents(cascade.consumoInternoCustoCents)})`
                        : ''}
                    </span>
                  </div>
                  {internalConsumptionItems.slice(0, 4).map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => onInspectOperationItem?.(item)}
                      className="w-full flex items-center justify-between gap-2 text-left text-[11px] text-gray-300 hover:text-white rounded px-1.5 py-0.5 hover:bg-sky-900/30"
                    >
                      <span className="truncate">{item.description}</span>
                      <span className="font-bold tabular-nums text-sky-300 shrink-0">
                        {formatCents(item.amountCents)}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </section>
  );
};
