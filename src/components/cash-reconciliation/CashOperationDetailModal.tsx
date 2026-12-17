import React, { useEffect } from 'react';
import { createPortal } from 'react-dom';
import {
  X,
  ShoppingBag,
  CreditCard,
  AlertTriangle,
  Ban,
  Percent,
  UserCheck,
  Clock,
  Receipt,
  ArrowRightLeft,
  RotateCcw,
  CalendarClock,
  FileSpreadsheet,
  Smartphone,
  Monitor,
  Tag
} from 'lucide-react';
import {
  CashOrderItemDetail,
  CashPendingAgendaItem,
  CashReconciliationItem,
  CashReconciliationResult,
  formatCents
} from '../../types/cashReconciliation';
import { formatDateBr, formatDateBrShort } from '../../utils/cashReconciliationServiceHelper.mjs';
import {
  classifyOrderCancellationsByRound,
  deduplicateDiscountEvents,
  formatReopenedTableAudit,
  isAuditEventMatchingOrderScope,
  normalizeOrderNumber,
  resolvePdvOrderModuleMeta
} from '../../utils/cashOperationItemsHelper.mjs';
import { findExistingWaitingAgendaItem } from '../../utils/cashPendingAgendaHelper.mjs';
import { describeItemReportProvenance } from '../../utils/cashItemProvenanceHelper.mjs';
import { PdvModuleBadge } from './CashSourceBadge';

export type CashSystemCategoryTarget = 'dinheiro' | 'cartao' | 'pix' | 'pendente';

const CATEGORY_LABELS: Record<string, string> = {
  dinheiro: 'Dinheiro',
  cartao: 'Cartão',
  pix: 'Pix',
  pendente: 'Nota Pendente'
};

interface CashOperationDetailModalProps {
  operationItem: CashReconciliationItem | null;
  pairedItems?: CashReconciliationItem[];
  result: CashReconciliationResult;
  agendaItems?: CashPendingAgendaItem[];
  onReclassifySystemItem?: (systemId: string, targetCategory: CashSystemCategoryTarget | null) => void;
  onScheduleAgendaFromItem?: (item: CashReconciliationItem) => void;
  onOpenAgendaItem?: (itemId: string, quickSettle?: boolean) => void;
  onInspectInRawReport?: (item: CashReconciliationItem) => void;
  onEditPosNickname?: (terminalCode: string, acquirer?: string) => void;
  onClose: () => void;
}

export function CashOperationDetailModal({
  operationItem,
  pairedItems = [],
  result,
  agendaItems = [],
  onReclassifySystemItem,
  onScheduleAgendaFromItem,
  onOpenAgendaItem,
  onInspectInRawReport,
  onEditPosNickname,
  onClose
}: CashOperationDetailModalProps) {
  useEffect(() => {
    if (!operationItem) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [operationItem, onClose]);

  if (!operationItem || typeof document === 'undefined') return null;

  // Se o operador clicou em um lançamento Real conciliado, busca o pedido PDV vinculado para exibir os itens!
  const rawSystemAnchor =
    operationItem.side === 'system'
      ? operationItem
      : pairedItems.find((p) => p.side === 'system') || operationItem;

  const systemAnchor =
    (rawSystemAnchor.side === 'system'
      ? result.systemItems?.find((s) => s.id === rawSystemAnchor.id)
      : undefined) || rawSystemAnchor;

  const realAnchors =
    operationItem.side === 'real'
      ? [operationItem]
      : pairedItems.filter((p) => p.side === 'real');

  const orderDetail = systemAnchor.metadata?.orderDetail;
  const sysModuleMeta = resolvePdvOrderModuleMeta(systemAnchor);
  const reclassifiedFrom =
    typeof systemAnchor.metadata?.reclassifiedFrom === 'string' ? systemAnchor.metadata.reclassifiedFrom : '';
  const normRef = normalizeOrderNumber(systemAnchor.referenceCode || orderDetail?.orderNumber || '');
  const existingWaitingAgenda = findExistingWaitingAgendaItem(agendaItems, {
    kind: 'payment_awaiting',
    sourceItemId: systemAnchor.id,
    originDate: systemAnchor.dateStr || result.referenceDate || '',
    amountCents: systemAnchor.amountCents,
    title: systemAnchor.description
  }) as CashPendingAgendaItem | null;

  const audit = result.auditInsights;
  const linkedCancellations = (audit?.cancelledDetails || []).filter((c) =>
    isAuditEventMatchingOrderScope(
      { orderNumber: c.table, module: c.module },
      normRef,
      sysModuleMeta.key
    )
  );
  const linkedFeeRemovals = (audit?.feeRemovals || []).filter((f) =>
    isAuditEventMatchingOrderScope(
      { orderNumber: f.orderNumber, module: f.module },
      normRef,
      sysModuleMeta.key
    )
  );
  const linkedReopened = (audit?.reopenedTables || []).filter((r) =>
    isAuditEventMatchingOrderScope(
      { orderNumber: r.orderNumber, table: r.table, module: r.module || 'MESA' },
      normRef,
      sysModuleMeta.key
    )
  );
  const matchedDiscounts = (audit?.discountDetails || []).filter((d) =>
    isAuditEventMatchingOrderScope(
      { orderNumber: d.orderNumber, module: d.module },
      normRef,
      sysModuleMeta.key
    )
  );
  const linkedDiscounts = deduplicateDiscountEvents(matchedDiscounts) as typeof matchedDiscounts;
  const cancellationSplit = classifyOrderCancellationsByRound(
    linkedCancellations,
    orderDetail || null,
    systemAnchor
  ) as {
    sameRound: Array<NonNullable<CashReconciliationResult['auditInsights']>['cancelledDetails'][number]>;
    otherRounds: Array<NonNullable<CashReconciliationResult['auditInsights']>['cancelledDetails'][number]>;
  };
  const orderedCancellations = [
    ...cancellationSplit.sameRound.map((c) => ({ item: c, isOtherRound: false })),
    ...cancellationSplit.otherRounds.map((c) => ({ item: c, isOtherRound: true }))
  ];
  const priorZeroItems = orderDetail?.priorZeroClosureItems || [];

  const renderOrderItemRow = (item: CashOrderItemDetail, idx: number, isPriorZero = false) => {
    const isZero = Boolean(item.isZeroPriced || Number(item.totalCents || 0) === 0);
    const isSuspiciousZero =
      isZero && (item.zeroPriceKind === 'normally_paid_zeroed' || Number(item.referenceUnitCents || 0) > 0);
    const isCourtesyZero = isZero && item.zeroPriceKind === 'courtesy_or_kitchen_note';
    const groupPath =
      item.group && item.subGroup && item.group.toUpperCase() !== item.subGroup.toUpperCase() && item.group.toUpperCase() !== 'DIVERSOS'
        ? `${item.group} • ${item.subGroup}`
        : item.subGroup || item.group || '';

    return (
      <div
        key={`${item.code || idx}_${idx}_${isPriorZero ? 'pz' : 'it'}`}
        className={`px-4 py-3 flex flex-col sm:flex-row sm:items-start justify-between gap-2.5 ${
          isSuspiciousZero
            ? 'bg-amber-500/10 dark:bg-amber-500/[0.08]'
            : isZero
              ? 'bg-slate-50/70 dark:bg-[#1a252d]/60'
              : ''
        }`}
      >
        <div className="space-y-1.5 min-w-0 flex-1">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="px-2 py-0.5 rounded-md bg-slate-100 dark:bg-[#202c33] font-black text-slate-700 dark:text-white">
              {item.qty}x
            </span>
            <span className="font-bold text-slate-900 dark:text-white">{item.displayName}</span>
            {item.code && item.code !== '000000' && (
              <span className="px-1.5 py-0.5 rounded border border-slate-200 dark:border-[#2a3942] bg-white/80 dark:bg-[#111b21] font-mono text-[10px] font-bold text-slate-500 dark:text-[#aebac1]">
                #{item.code}
              </span>
            )}
            {groupPath && (
              <span className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-[#202c33] text-[10px] font-semibold text-slate-500 dark:text-[#8696a0]">
                {groupPath}
              </span>
            )}
            {isSuspiciousZero ? (
              <span className="px-2 py-0.5 rounded-full bg-amber-500/20 border border-amber-500/45 text-amber-800 dark:text-amber-200 text-[10px] font-black inline-flex items-center gap-1">
                <AlertTriangle size={10} /> Item Zerado • Preço habitual: {formatCents(item.referenceUnitCents)}
              </span>
            ) : isCourtesyZero ? (
              <span className="px-2 py-0.5 rounded-full bg-cyan-500/15 border border-cyan-500/30 text-cyan-800 dark:text-cyan-200 text-[10px] font-bold">
                Cortesia / Aviso Operacional (R$ 0,00)
              </span>
            ) : isZero ? (
              <span className="px-2 py-0.5 rounded-full bg-amber-500/15 border border-amber-500/35 text-amber-800 dark:text-amber-300 text-[10px] font-black inline-flex items-center gap-1">
                <AlertTriangle size={10} /> Valor Zerado (R$ 0,00)
              </span>
            ) : null}
          </div>

          {item.comboParts && item.comboParts.length > 1 && (
            <div className="flex flex-wrap gap-1 pl-1">
              {item.comboParts.map((part, pIdx) => (
                <span key={pIdx} className="px-2 py-0.5 rounded-full bg-indigo-500/10 text-indigo-700 dark:text-indigo-300 text-[10px] font-medium">
                  • {part}
                </span>
              ))}
            </div>
          )}

          <p className="text-[11px] text-slate-500 dark:text-[#8696a0] flex flex-wrap items-center gap-x-2 gap-y-0.5">
            <span>Horário: <strong className="text-slate-700 dark:text-[#d1d7db]">{item.timeStr || '-'}</strong></span>
            <span>• Unit: {formatCents(item.unitCents)}</span>
            <span>• Garçom: <strong className="text-slate-700 dark:text-[#d1d7db]">{item.waiter || '-'}</strong></span>
            {(item.launchChannelLabel || item.operator) && (
              <span>• Canal/Op: <strong className="text-slate-700 dark:text-[#d1d7db]">{item.launchChannelLabel || item.operator}</strong></span>
            )}
            {item.machineName && <span>• Terminal: {item.machineName}</span>}
            {item.feeRemovalReason && (
              <span className="text-amber-600 dark:text-amber-400 font-semibold">
                • Sem taxa ({item.feeRemovalReason})
              </span>
            )}
          </p>

          {isZero && item.zeroPriceContextNote && (
            <div
              className={`rounded-xl px-3 py-2 text-[11px] leading-relaxed border ${
                isSuspiciousZero
                  ? 'border-amber-500/35 bg-amber-500/10 text-amber-900 dark:text-amber-100'
                  : 'border-slate-200 dark:border-[#2a3942] bg-white/70 dark:bg-[#111b21]/80 text-slate-600 dark:text-[#aebac1]'
              }`}
            >
              <p>{item.zeroPriceContextNote}</p>
              {item.linkedZeroClosure && (
                <p className="mt-1 font-semibold text-amber-800 dark:text-amber-200 flex flex-wrap items-center gap-1.5">
                  <Smartphone size={11} className="shrink-0" />
                  <span>
                    Baixa R$ 0,00 vinculada em <code className="font-mono">vendas_do_dia</code> às{' '}
                    <strong>{item.linkedZeroClosure.timeStr || '-'}</strong>
                    {typeof item.linkedZeroClosure.delaySec === 'number'
                      ? ` (+${item.linkedZeroClosure.delaySec}s)`
                      : ''}{' '}
                    • Operador: <strong>{item.linkedZeroClosure.operator || '-'}</strong>
                    {item.linkedZeroClosure.machineName
                      ? ` • Dispositivo: ${item.linkedZeroClosure.machineName}`
                      : ''}
                    {item.linkedZeroClosure.formaPagto
                      ? ` (${item.linkedZeroClosure.formaPagto}${item.linkedZeroClosure.administradora ? ` / ${item.linkedZeroClosure.administradora}` : ''})`
                      : ''}
                  </span>
                </p>
              )}
            </div>
          )}
        </div>

        <div className="text-left sm:text-right tabular-nums shrink-0">
          <p
            className={`text-sm font-black ${
              isSuspiciousZero
                ? 'text-amber-600 dark:text-amber-300'
                : isZero
                  ? 'text-slate-500 dark:text-[#8696a0]'
                  : 'text-slate-900 dark:text-white'
            }`}
          >
            {formatCents(item.totalCents)}
          </p>
          {Number(item.discountCents || 0) > 0 && (
            <p className="text-[10px] text-amber-600 dark:text-amber-400">
              Desc: -{formatCents(item.discountCents)}
            </p>
          )}
        </div>
      </div>
    );
  };

  const modal = (
    <div
      className="fixed inset-0 z-[10000] bg-slate-950/85 backdrop-blur-sm p-3 sm:p-6 flex items-center justify-center"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="Detalhamento da Operação e Itens"
    >
      <div
        className="w-full max-w-4xl max-h-[92vh] rounded-3xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#111b21] shadow-2xl flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Cabeçalho da Operação */}
        <div className="shrink-0 px-5 py-4 border-b border-slate-200 dark:border-[#2a3942] bg-slate-50 dark:bg-[#202c33] flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-[#00a884]/15 border border-[#00a884]/30 text-[#00a884] flex items-center justify-center shrink-0">
              <ShoppingBag size={19} />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-sm sm:text-base font-black text-slate-900 dark:text-white truncate">
                  {orderDetail ? `${orderDetail.module} #${orderDetail.orderNumber}` : operationItem.description}
                </h3>
                {(systemAnchor.side === 'system' || String(systemAnchor.source || '').toLowerCase() === 'pdv') && (
                  <PdvModuleBadge item={systemAnchor} />
                )}
                <span className="px-2.5 py-0.5 rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 text-xs font-black tabular-nums">
                  {formatCents(operationItem.amountCents)}
                </span>
              </div>
              <p className="text-[11px] text-slate-500 dark:text-[#8696a0] flex flex-wrap items-center gap-2 mt-0.5">
                <span className="inline-flex items-center gap-1">
                  <Clock size={11} /> {formatDateBr(operationItem.dateStr)} {operationItem.timeStr}
                </span>
                {operationItem.operatorName && <span>• Op: {operationItem.operatorName}</span>}
                {operationItem.terminalName && <span>• Terminal: {operationItem.terminalName}</span>}
                {orderDetail?.waiters?.length ? (
                  <span className="inline-flex items-center gap-1 text-indigo-500 font-semibold">
                    • <UserCheck size={11} /> Garçom: {orderDetail.waiters.join(', ')}
                  </span>
                ) : null}
                {(operationItem.metadata?.debtorName || (operationItem.metadata?.debtorCandidates?.length || 0) > 0) && (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-cyan-500/15 border border-cyan-500/30 text-[10.5px] font-black text-cyan-700 dark:text-cyan-300">
                    {operationItem.metadata?.debtorName
                      ? `Cliente: ${operationItem.metadata.debtorName}`
                      : `Possível devedor: ${operationItem.metadata?.debtorCandidates?.join(' / ')}`}
                  </span>
                )}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="px-3 py-1.5 rounded-xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#111b21] text-xs font-bold text-slate-600 dark:text-[#aebac1] hover:text-slate-900 dark:hover:text-white flex items-center gap-1.5 shrink-0"
          >
            <X size={14} /> Fechar
          </button>
        </div>

        {/* Conteúdo */}
        <div className="flex-1 overflow-y-auto p-5 space-y-5 text-xs">
          {/* Ajuste Manual de Forma de Pagamento no Caixa */}
          {systemAnchor.side === 'system' && onReclassifySystemItem && (
            <div className="rounded-2xl border border-slate-200 dark:border-[#2a3942] bg-slate-50/90 dark:bg-[#202c33]/75 p-4 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-[11px] font-black uppercase tracking-wider text-slate-700 dark:text-[#e9edef] inline-flex items-center gap-1.5">
                    <ArrowRightLeft size={13} className="text-[#00a884]" />
                    Forma no PDV:{' '}
                    <strong className="text-[#008f6f] dark:text-[#00a884]">
                      {CATEGORY_LABELS[systemAnchor.category] || systemAnchor.category.toUpperCase()}
                    </strong>
                  </span>
                  {reclassifiedFrom && (
                    <span className="px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-700 dark:text-amber-300 text-[10px] font-bold">
                      Ajustado de {CATEGORY_LABELS[reclassifiedFrom] || reclassifiedFrom}
                    </span>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  {systemAnchor.category === 'dinheiro' && (
                    <button
                      type="button"
                      onClick={() => onReclassifySystemItem(systemAnchor.id, 'pendente')}
                      className="px-3 py-1.5 rounded-xl bg-orange-500 hover:bg-orange-600 text-white text-[11px] font-black inline-flex items-center gap-1.5 shadow-sm active:scale-95 transition-all"
                    >
                      <ArrowRightLeft size={12} /> Dinheiro → Nota Pendente
                    </button>
                  )}
                  {existingWaitingAgenda ? (
                    <button
                      type="button"
                      onClick={() => {
                        if (onOpenAgendaItem) onOpenAgendaItem(existingWaitingAgenda.id);
                        else if (onScheduleAgendaFromItem) onScheduleAgendaFromItem(systemAnchor);
                        onClose();
                      }}
                      className="px-3 py-1.5 rounded-xl bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/50 text-amber-800 dark:text-amber-200 text-[11px] font-black inline-flex items-center gap-1.5 active:scale-95 transition-all"
                      title="Esta venda já está documentada na Agenda Financeira — clique para abrir/quitar"
                    >
                      <CalendarClock size={12} /> Na Agenda ({formatDateBrShort(existingWaitingAgenda.dueDate)}) • Abrir
                    </button>
                  ) : onScheduleAgendaFromItem ? (
                    <button
                      type="button"
                      onClick={() => {
                        onScheduleAgendaFromItem(systemAnchor);
                        onClose();
                      }}
                      className="px-3 py-1.5 rounded-xl bg-amber-500/15 hover:bg-amber-500 border border-amber-500/45 text-amber-700 hover:text-white dark:text-amber-300 text-[11px] font-black inline-flex items-center gap-1.5 active:scale-95 transition-all"
                      title="Documentar falha no pagamento e deixar em espera na Agenda até o cliente pagar em outro dia"
                    >
                      <CalendarClock size={12} /> Deixar Em Espera (Agenda)
                    </button>
                  ) : null}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[10.5px] font-bold text-slate-500 dark:text-[#8696a0] mr-1">
                  Alterar pagamento para:
                </span>
                {(['dinheiro', 'cartao', 'pix', 'pendente'] as CashSystemCategoryTarget[]).map((cat) => {
                  const isCurrent = systemAnchor.category === cat;
                  return (
                    <button
                      key={cat}
                      type="button"
                      disabled={isCurrent}
                      onClick={() => onReclassifySystemItem(systemAnchor.id, cat)}
                      className={`px-2.5 py-1 rounded-lg border text-[11px] font-bold transition-all ${
                        isCurrent
                          ? 'border-[#00a884] bg-[#00a884]/15 text-[#008f6f] dark:text-[#00a884] cursor-default'
                          : 'border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#111b21] text-slate-600 dark:text-[#aebac1] hover:border-[#00a884] hover:text-[#00a884]'
                      }`}
                    >
                      {CATEGORY_LABELS[cat]}
                    </button>
                  );
                })}
                {reclassifiedFrom && (
                  <button
                    type="button"
                    onClick={() => onReclassifySystemItem(systemAnchor.id, null)}
                    className="px-2.5 py-1 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 text-amber-700 dark:text-amber-300 text-[11px] font-bold inline-flex items-center gap-1"
                  >
                    <RotateCcw size={11} /> Desfazer
                  </button>
                )}
              </div>
            </div>
          )}

          {/* Origem exata no Relatório Original (Arquivo, Linha, NSU, PDC) */}
          {(() => {
            const opProv = describeItemReportProvenance(operationItem, result.referenceDate);
            if (!opProv.fileName && !opProv.terminalCode && !opProv.uniqueDocRef && !opProv.rawDateNotice && !opProv.wrongPeriodFileWarning) {
              return null;
            }
            return (
              <div className="rounded-2xl border border-cyan-500/25 bg-cyan-500/5 p-4 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-[11px] font-black uppercase tracking-wider text-cyan-800 dark:text-cyan-300 flex items-center gap-1.5">
                    <FileSpreadsheet size={13} /> Rastreio no Relatório Real Original
                  </p>
                  {onInspectInRawReport && (
                    <button
                      type="button"
                      onClick={() => onInspectInRawReport(operationItem)}
                      className="px-2.5 py-1 rounded-xl bg-cyan-500 hover:bg-cyan-600 text-slate-950 text-[11px] font-black inline-flex items-center gap-1.5 shadow-sm transition-colors"
                    >
                      <FileSpreadsheet size={12} /> Ver no Relatório Real
                    </button>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                  {opProv.fileName && (
                    <span className="px-2 py-0.5 rounded-lg bg-white dark:bg-[#202c33] border border-slate-200 dark:border-[#2a3942] font-bold text-slate-800 dark:text-[#e9edef]">
                      📄 {opProv.fileName}
                    </span>
                  )}
                  {opProv.rowBadgeText && (
                    <span className="px-2 py-0.5 rounded-lg bg-amber-500/15 border border-amber-500/35 text-amber-800 dark:text-amber-300 font-mono font-black">
                      {opProv.rowBadgeText}
                    </span>
                  )}
                  {opProv.uniqueDocRef && (
                    <span className="px-2 py-0.5 rounded-lg bg-slate-100 dark:bg-[#202c33] border border-slate-200 dark:border-[#2a3942] font-mono text-slate-700 dark:text-[#d1d7db]">
                      {opProv.uniqueDocRef}
                    </span>
                  )}
                  {opProv.terminalCode && onEditPosNickname ? (
                    <button
                      type="button"
                      onClick={() => onEditPosNickname(opProv.terminalCode, operationItem.source)}
                      className="px-2 py-0.5 rounded-lg bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-500/35 text-cyan-800 dark:text-cyan-200 font-black inline-flex items-center gap-1 transition-colors"
                      title="Associar este código PDC/Terminal a uma maquininha física (POS 01, POS 02...)"
                    >
                      <Tag size={11} /> {opProv.terminalBadgeText || `Nomear PDC ${opProv.terminalCode}`}
                    </button>
                  ) : opProv.terminalBadgeText ? (
                    <span className="px-2 py-0.5 rounded-lg bg-cyan-500/10 border border-cyan-500/25 text-cyan-800 dark:text-cyan-300 font-bold">
                      {opProv.terminalBadgeText}
                    </span>
                  ) : null}
                  {opProv.financialDetailText && (
                    <span className="text-[10.5px] text-slate-600 dark:text-[#aebac1]">
                      • {opProv.financialDetailText}
                    </span>
                  )}
                </div>
                {(opProv.wrongPeriodFileWarning || opProv.rawDateNotice) && (
                  <div className="flex flex-wrap gap-1.5 pt-1">
                    {opProv.wrongPeriodFileWarning && (
                      <span className="px-2 py-0.5 rounded-lg bg-rose-500/15 border border-rose-500/35 text-[10.5px] font-black text-rose-700 dark:text-rose-300">
                        ⚠ {opProv.wrongPeriodFileWarning}
                      </span>
                    )}
                    {opProv.rawDateNotice && (
                      <span className="px-2 py-0.5 rounded-lg bg-amber-500/15 border border-amber-500/35 text-[10.5px] font-bold text-amber-800 dark:text-amber-200">
                        ⏰ {opProv.rawDateNotice}
                      </span>
                    )}
                  </div>
                )}
              </div>
            );
          })()}

          {/* Pagamentos Banco/Adquirente vinculados */}
          {realAnchors.length > 0 && (
            <div className="rounded-2xl border border-emerald-500/25 bg-emerald-500/5 p-4 space-y-2.5">
              <p className="text-[11px] font-black uppercase tracking-wider text-emerald-700 dark:text-emerald-400 flex items-center gap-1.5">
                <CreditCard size={13} /> Liquidação Real Vinculada ({realAnchors.length})
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {realAnchors.map((r) => {
                  const rProv = describeItemReportProvenance(r, result.referenceDate);
                  return (
                    <div
                      key={r.id}
                      className="rounded-xl bg-white dark:bg-[#202c33] border border-slate-200 dark:border-[#2a3942] p-3 flex flex-col gap-2"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <p className="font-bold text-slate-900 dark:text-white truncate">{r.description}</p>
                          <p className="text-[10.5px] text-slate-500 dark:text-[#8696a0]">
                            {r.source.toUpperCase()} • {formatDateBr(r.dateStr)} {r.timeStr}
                            {r.referenceCode ? ` • NSU/Ref: ${r.referenceCode}` : ''}
                          </p>
                        </div>
                        <div className="text-right tabular-nums shrink-0">
                          <p className="font-black text-emerald-600 dark:text-emerald-400">{formatCents(r.amountCents)}</p>
                          {Number(r.feeCents || 0) > 0 && (
                            <p className="text-[10px] text-rose-500 whitespace-nowrap">
                              Taxa: -{formatCents(r.feeCents)} • Líq: {formatCents(r.netAmountCents ?? r.amountCents)}
                            </p>
                          )}
                        </div>
                      </div>
                      {(rProv.shortFileLabel || rProv.terminalCode || onInspectInRawReport) && (
                        <div className="flex flex-wrap items-center justify-between gap-1.5 pt-1.5 border-t border-slate-100 dark:border-[#2a3942] text-[10px]">
                          <div className="flex flex-wrap items-center gap-1.5">
                            {rProv.shortFileLabel && (
                              <span className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-[#111b21] font-semibold text-slate-700 dark:text-[#d1d7db]">
                                📄 {rProv.shortFileLabel} {rProv.rowBadgeText ? `• ${rProv.rowBadgeText}` : ''}
                              </span>
                            )}
                            {rProv.terminalCode && onEditPosNickname && (
                              <button
                                type="button"
                                onClick={() => onEditPosNickname(rProv.terminalCode, r.source)}
                                className="px-1.5 py-0.5 rounded bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-500/35 text-cyan-800 dark:text-cyan-200 font-black inline-flex items-center gap-1"
                              >
                                <Tag size={10} /> {rProv.terminalBadgeText || `PDC ${rProv.terminalCode}`}
                              </button>
                            )}
                          </div>
                          {onInspectInRawReport && (
                            <button
                              type="button"
                              onClick={() => onInspectInRawReport(r)}
                              className="px-2 py-0.5 rounded-lg bg-cyan-500/12 hover:bg-cyan-500/25 border border-cyan-500/30 text-cyan-700 dark:text-cyan-300 font-black inline-flex items-center gap-1"
                            >
                              <FileSpreadsheet size={10} /> Ver no Relatório
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Alertas de Auditoria da mesma Mesa / Pedido */}
          {(linkedReopened.length > 0 || linkedCancellations.length > 0 || linkedFeeRemovals.length > 0 || linkedDiscounts.length > 0) && (
            <div className="rounded-2xl border border-amber-500/30 bg-amber-500/5 p-4 space-y-2">
              <p className="text-[11px] font-black uppercase tracking-wider text-amber-700 dark:text-amber-300 flex items-center gap-1.5">
                <AlertTriangle size={14} /> Eventos de Auditoria neste Pedido / Mesa
              </p>
              {linkedReopened.map((r, i) => {
                const info = formatReopenedTableAudit(r);
                return (
                  <div
                    key={`reop_${i}`}
                    className="px-3.5 py-2.5 rounded-xl bg-rose-500/10 border border-rose-500/25 space-y-1.5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-bold text-rose-700 dark:text-rose-300 text-xs flex flex-wrap items-center gap-1.5">
                        <span>{info.actionTitle}</span>
                        {info.eventTag && (
                          <span className="px-2 py-0.5 rounded-md bg-rose-500/15 border border-rose-500/30 text-[10px] font-black uppercase tracking-wide text-rose-700 dark:text-rose-200">
                            {info.eventTag}
                          </span>
                        )}
                      </span>
                      {info.orderNumber && (
                        <span className="px-2 py-0.5 rounded-md bg-white/80 dark:bg-[#111b21] border border-rose-500/25 text-[10.5px] font-mono font-bold text-rose-700 dark:text-rose-300">
                          Cód. #{info.orderNumber}
                        </span>
                      )}
                    </div>
                    {info.eventDetail && (
                      <p className="text-[11px] font-medium text-rose-800/90 dark:text-rose-200/90">
                        {info.eventDetail}
                      </p>
                    )}
                    <p className="text-[10.5px] text-slate-600 dark:text-[#8696a0]">
                      {info.auditHint}
                    </p>
                  </div>
                );
              })}
              {orderedCancellations.map(({ item: c, isOtherRound }, i) => {
                const isAppChannel = c.cancelChannel === 'app_garcom';
                const titleName = c.displayName || c.product;
                const launchedBy = c.launchedBy || c.waiter || 'Não informado';
                const cancelledBy = c.cancelledBy || c.operator || launchedBy;
                const channelLabel = c.cancelChannelLabel || (c.operator ? 'Caixa / Terminal' : 'PDV');
                const cleanReason = c.effectiveReason || c.reason || c.reasonDetails || 'Não especificado';

                return (
                  <div
                    key={`canc_${i}`}
                    className={`px-3.5 py-3 rounded-xl border space-y-2 ${
                      isOtherRound
                        ? 'bg-slate-100/80 dark:bg-[#182229] border-rose-500/20'
                        : 'bg-rose-500/10 border-rose-500/30'
                    }`}
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="space-y-1 min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="font-black text-rose-700 dark:text-rose-300 flex items-center gap-1 text-xs">
                            <Ban size={13} className="shrink-0" /> Cancelado: {c.qty}x {titleName}
                          </span>
                          {c.code && (
                            <span className="px-1.5 py-0.5 rounded bg-white/80 dark:bg-[#111b21] border border-rose-500/20 font-mono text-[10px] font-bold text-slate-600 dark:text-[#aebac1]">
                              #{c.code}
                            </span>
                          )}
                          {(c.categoryLabel || c.group) && (
                            <span className="px-1.5 py-0.5 rounded bg-rose-500/15 text-[10px] font-bold text-rose-700 dark:text-rose-200">
                              {c.categoryLabel || c.group}
                            </span>
                          )}
                          {isOtherRound && (
                            <span
                              className="px-2 py-0.5 rounded-full bg-amber-500/20 border border-amber-500/40 text-amber-800 dark:text-amber-200 text-[10px] font-black"
                              title="Esta mesa foi reutilizada em outro horário do dia; este cancelamento ocorreu em outra ocupação da mesma mesa."
                            >
                              Outra ocupação da Mesa #{normRef} {c.periodLabel ? `• ${c.periodLabel}` : ''}
                            </span>
                          )}
                        </div>

                        {c.comboParts && c.comboParts.length > 1 && (
                          <div className="flex flex-wrap gap-1">
                            {c.comboParts.map((part, pIdx) => (
                              <span
                                key={pIdx}
                                className="px-2 py-0.5 rounded-full bg-rose-500/10 text-rose-700 dark:text-rose-200 text-[10px] font-medium"
                              >
                                • {part}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>

                      <div className="text-right tabular-nums shrink-0">
                        <strong className="text-sm font-black text-rose-600 dark:text-rose-400 block">
                          {formatCents(c.totalCents)}
                        </strong>
                        {c.qty > 1 && Number(c.unitCents || 0) > 0 && (
                          <span className="text-[10px] text-slate-500 dark:text-[#8696a0]">
                            Unit: {formatCents(c.unitCents)}
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2 pt-1 border-t border-rose-500/15 text-[11px]">
                      <div className="rounded-lg bg-white/70 dark:bg-[#111b21]/75 px-2.5 py-1.5">
                        <span className="text-[9.5px] font-bold uppercase text-slate-400 block">Horário</span>
                        <span className="font-bold text-slate-800 dark:text-white inline-flex items-center gap-1">
                          <Clock size={11} className="text-rose-500 shrink-0" />
                          {c.timeStr || 'Não registrado'}
                          {c.periodLabel ? <span className="text-[10px] font-normal text-slate-500">({c.periodLabel})</span> : null}
                        </span>
                      </div>
                      <div className="rounded-lg bg-white/70 dark:bg-[#111b21]/75 px-2.5 py-1.5">
                        <span className="text-[9.5px] font-bold uppercase text-slate-400 block">Quem Lançou</span>
                        <span className="font-bold text-slate-800 dark:text-white inline-flex items-center gap-1 truncate">
                          <UserCheck size={11} className="text-indigo-400 shrink-0" />
                          {launchedBy}
                        </span>
                      </div>
                      <div className="rounded-lg bg-white/70 dark:bg-[#111b21]/75 px-2.5 py-1.5">
                        <span className="text-[9.5px] font-bold uppercase text-slate-400 block">Quem Cancelou</span>
                        <span className="font-bold text-rose-700 dark:text-rose-300 inline-flex items-center gap-1 flex-wrap">
                          {isAppChannel ? <Smartphone size={11} className="shrink-0" /> : <Monitor size={11} className="shrink-0" />}
                          <span>{cancelledBy}</span>
                          <span className="px-1.5 py-0.2 rounded bg-rose-500/15 text-[9.5px] font-black">
                            {channelLabel}
                          </span>
                        </span>
                      </div>
                      <div className="rounded-lg bg-white/70 dark:bg-[#111b21]/75 px-2.5 py-1.5">
                        <span className="text-[9.5px] font-bold uppercase text-slate-400 block">Motivo & Terminal</span>
                        <span className="font-bold text-slate-800 dark:text-white block truncate" title={cleanReason}>
                          {cleanReason}
                        </span>
                        {(c.machineName || c.turn) && (
                          <span className="text-[10px] text-slate-500 dark:text-[#8696a0] block truncate">
                            {c.machineName ? `Maq: ${c.machineName}` : ''}
                            {c.machineName && c.turn ? ' • ' : ''}
                            {c.turn ? `Turno ${c.turn}` : ''}
                          </span>
                        )}
                      </div>
                    </div>

                    {c.reasonDetails && (!c.effectiveReason || !c.reasonDetails.toUpperCase().endsWith(c.effectiveReason.toUpperCase())) && (
                      <p className="text-[10.5px] text-slate-500 dark:text-[#8696a0] italic">
                        Log bruto PDV: "{c.reasonDetails}"
                      </p>
                    )}
                  </div>
                );
              })}
              {linkedDiscounts.map((d, i) => (
                <div key={`disc_${i}`} className="px-3 py-2 rounded-xl bg-amber-500/10 border border-amber-500/25 flex items-center justify-between gap-2">
                  <span>
                    <strong className="text-amber-700 dark:text-amber-300">Desconto:</strong> {d.reason || d.source}{' '}
                    {d.details ? `(${d.details})` : ''} • Func: {d.employee || '-'}
                  </span>
                  <strong className="text-amber-700 dark:text-amber-300 tabular-nums shrink-0">{formatCents(d.amountCents)}</strong>
                </div>
              ))}
              {linkedFeeRemovals.length > 0 && (
                <div className="px-3 py-2 rounded-xl bg-amber-500/10 border border-amber-500/25 text-amber-800 dark:text-amber-200">
                  <Percent size={12} className="inline mr-1" />
                  Remoção de taxa 10% registrada em {linkedFeeRemovals.length} item(ns):{' '}
                  <strong>{linkedFeeRemovals[0].reason}</strong> ({linkedFeeRemovals[0].details || 'sem detalhes'}) • Op: {linkedFeeRemovals[0].operator || '-'}
                </div>
              )}
            </div>
          )}

          {/* Lista de Itens Consumidos */}
          <div className="rounded-2xl border border-slate-200 dark:border-[#2a3942] overflow-hidden">
            <div className="px-4 py-3 bg-slate-50 dark:bg-[#202c33] border-b border-slate-200 dark:border-[#2a3942] flex flex-wrap items-center justify-between gap-2">
              <p className="font-black uppercase tracking-wider text-slate-700 dark:text-[#aebac1] flex items-center gap-1.5">
                <Receipt size={14} className="text-[#00a884]" />
                Itens da Comanda / Pedido ({orderDetail?.items?.length || 0})
              </p>
              {orderDetail && (
                <div className="flex flex-wrap items-center gap-2 text-[11px] font-bold">
                  <span className="px-2 py-0.5 rounded-lg bg-white dark:bg-[#111b21] border border-slate-200 dark:border-[#2a3942]">
                    Produtos: {formatCents(orderDetail.itemsSubtotalCents)}
                  </span>
                  {orderDetail.serviceFeeCents > 0 && (
                    <span className="px-2 py-0.5 rounded-lg bg-indigo-500/10 text-indigo-600 dark:text-indigo-300">
                      + Taxa Serviço/Entrega: {formatCents(orderDetail.serviceFeeCents)}
                    </span>
                  )}
                  {orderDetail.splitCount > 1 && (
                    <span className="px-2 py-0.5 rounded-lg bg-cyan-500/10 text-cyan-700 dark:text-cyan-300">
                      Conta dividida ({orderDetail.splitCount} pagamentos • Total {formatCents(orderDetail.totalPaidCents)})
                    </span>
                  )}
                </div>
              )}
            </div>

            {!orderDetail || (orderDetail.items.length === 0 && priorZeroItems.length === 0) ? (
              <div className="p-6 text-center text-slate-500 dark:text-[#8696a0] space-y-1">
                <p className="font-semibold text-slate-700 dark:text-[#d1d7db]">
                  Nenhum item detalhado vinculado a este lançamento.
                </p>
                <p className="text-[11px]">
                  Importe o relatório de <strong>Itens Vendidos (Consumo Detalhado)</strong> do DataDivas para visualizar os produtos, garçom e taxas desta operação.
                </p>
              </div>
            ) : (
              <>
                {orderDetail.items.length > 0 && (
                  <div className="divide-y divide-slate-100 dark:divide-[#2a3942]">
                    {orderDetail.items.map((item, idx) => renderOrderItemRow(item, idx, false))}
                  </div>
                )}

                {priorZeroItems.length > 0 && (
                  <div className="border-t-2 border-amber-500/35 bg-amber-500/[0.04]">
                    <div className="px-4 py-2.5 bg-amber-500/15 flex flex-wrap items-center justify-between gap-2">
                      <p className="text-[11px] font-black uppercase tracking-wider text-amber-800 dark:text-amber-200 flex items-center gap-1.5">
                        <AlertTriangle size={13} />
                        Lançamento(s) R$ 0,00 / Baixa Zerada Anterior na Mesa #{normRef} ({priorZeroItems.length})
                      </p>
                      <span className="text-[10.5px] font-semibold text-amber-700 dark:text-amber-300">
                        Encerrado com R$ 0,00 antes dos itens pagos desta conta
                      </span>
                    </div>
                    <div className="divide-y divide-amber-500/15">
                      {priorZeroItems.map((item, idx) => renderOrderItemRow(item, idx, true))}
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );

  return createPortal(modal, document.body);
}
