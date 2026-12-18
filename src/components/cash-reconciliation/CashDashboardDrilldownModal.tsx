import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowDownRight,
  Calendar,
  Layers,
  Receipt,
  ShieldAlert,
  ShoppingBag,
  Wallet,
  X
} from 'lucide-react';
import {
  CashOutflowResolution,
  CashPendingAgendaItem,
  CashReconciliationItem,
  CashReconciliationResult,
  ParsedCashFileResult
} from '../../types/cashReconciliation';
import { formatDateHeaderBadge } from '../../utils/cashReconciliationServiceHelper.mjs';
import {
  CashOwnerIntelligencePanel,
  OwnerIntelSectionKey
} from './CashOwnerIntelligencePanel';
import { CashPdvOrdersPanel } from './CashPdvOrdersPanel';
import {
  CanonicalSectorFilterKey,
  DayPeriodFilterKey
} from './CashSectorPeriodExplorer';
import {
  CashOperationDetailModal,
  CashSystemCategoryTarget
} from './CashOperationDetailModal';

export type DashboardDrilldownState =
  | {
      kind: 'owner';
      section: OwnerIntelSectionKey;
      nonce: number;
    }
  | {
      kind: 'sector_period';
      sector: CanonicalSectorFilterKey;
      period: DayPeriodFilterKey;
      nonce: number;
    };

interface CashDashboardDrilldownModalProps {
  drilldown: DashboardDrilldownState | null;
  result: CashReconciliationResult;
  parsedFiles: ParsedCashFileResult[];
  outflowNotesByKey?: Record<string, string>;
  outflowResolutionsByKey?: Record<string, CashOutflowResolution>;
  agendaItems?: CashPendingAgendaItem[];
  onSaveOutflowNote?: (noteKey: string, note: string) => void;
  onResolveOutflow?: (outflowKey: string, resolution: CashOutflowResolution | null) => void;
  onReclassifySystemItem?: (systemId: string, targetCategory: CashSystemCategoryTarget | null) => void;
  onScheduleAgendaFromItem?: (item: CashReconciliationItem) => void;
  onOpenAgendaItem?: (itemId: string, quickSettle?: boolean) => void;
  onInspectInRawReport?: (item: CashReconciliationItem) => void;
  onEditPosNickname?: (terminalCode: string, acquirer?: string) => void;
  onJumpToWorkbench?: () => void;
  onClose: () => void;
}

function getDrilldownHeaderMeta(drilldown: DashboardDrilldownState): {
  title: string;
  subtitle: string;
  icon: React.ReactNode;
} {
  if (drilldown.kind === 'owner') {
    if (drilldown.section === 'fiscal') {
      return {
        title: 'Saúde Fiscal (NFC-e / SAT) & Auditoria de Cobertura',
        subtitle: 'Cupons fiscais emitidos no .txt confrontados com vendas digitais (PIX + Cartão) e faturamento base',
        icon: <Receipt size={18} className="text-[#00a884]" />
      };
    }
    if (drilldown.section === 'cascata') {
      return {
        title: 'Caixa Líquido Real & Cascata Operacional',
        subtitle: 'Receita apurada descontando taxas MDR, consumo interno (PDV/CMV) e pagamentos da gaveta',
        icon: <Wallet size={18} className="text-emerald-500" />
      };
    }
    if (drilldown.section === 'cardapio') {
      return {
        title: 'Engenharia de Cardápio (Curva ABC), Canais & Upsell',
        subtitle: 'Ranking Pareto de categorias/produtos, desmontagem de combos e receita de adicionais',
        icon: <Layers size={18} className="text-indigo-500" />
      };
    }
    return {
      title: 'Equipe 360°, Comissões 10% & Mapa de Calor Horário',
      subtitle: 'Radar antifraude proporcional por colaborador/terminal, picos horários e saídas de gaveta',
      icon: <ShieldAlert size={18} className="text-rose-500" />
    };
  }

  const sectorLabelMap: Record<CanonicalSectorFilterKey, string> = {
    ALL: 'Todos os Setores',
    MESA: 'Mesa (Salão)',
    DELIVERY: 'Delivery (Casa)',
    BALCAO: 'Balcão (Retirada)'
  };
  const periodLabelMap: Record<DayPeriodFilterKey, string> = {
    ALL: 'Dia Completo (00:00 – 23:59)',
    CAFE: 'Café da Manhã (07:00 – 11:00)',
    ALMOCO: 'Almoço (11:00 – 17:00)',
    JANTAR: 'Jantar (17:00 – 23:59)',
    OUTROS: 'Madrugada (00:00 – 07:00)'
  };

  return {
    title: `Setores da Operação & Períodos — ${sectorLabelMap[drilldown.sector]} • ${periodLabelMap[drilldown.period]}`,
    subtitle: 'Clique em qualquer setor, faixa horária ou pedido abaixo para inspecionar produtos, formas de pagamento, cancelamentos e itens R$ 0,00',
    icon: <ShoppingBag size={18} className="text-[#00a884]" />
  };
}

export function CashDashboardDrilldownModal({
  drilldown,
  result,
  parsedFiles,
  outflowNotesByKey = {},
  outflowResolutionsByKey = {},
  agendaItems = [],
  onSaveOutflowNote,
  onResolveOutflow,
  onReclassifySystemItem,
  onScheduleAgendaFromItem,
  onOpenAgendaItem,
  onInspectInRawReport,
  onEditPosNickname,
  onJumpToWorkbench,
  onClose
}: CashDashboardDrilldownModalProps) {
  const [inspectedOrder, setInspectedOrder] = useState<{
    item: CashReconciliationItem;
    paired: CashReconciliationItem[];
  } | null>(null);

  useEffect(() => {
    if (!drilldown) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (inspectedOrder) {
          setInspectedOrder(null);
        } else {
          onClose();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [drilldown, inspectedOrder, onClose]);

  if (!drilldown || typeof document === 'undefined') return null;

  const headerMeta = getDrilldownHeaderMeta(drilldown);
  const dateBadge = formatDateHeaderBadge(result.referenceDate, result.periodEnd || result.referenceDate);

  return createPortal(
    <>
      <div
        className="fixed inset-0 z-[115] bg-slate-950/75 backdrop-blur-sm flex items-center justify-center p-2 sm:p-4 overflow-y-auto"
        onClick={(e) => {
          if (e.target === e.currentTarget) onClose();
        }}
      >
        <div
          role="dialog"
          aria-modal="true"
          aria-label={headerMeta.title}
          className="w-full max-w-6xl max-h-[92vh] rounded-3xl border border-slate-200/80 dark:border-[#2a3942] bg-slate-50 dark:bg-[#0b141a] shadow-2xl flex flex-col overflow-hidden animate-in fade-in zoom-in-95 duration-150"
          onClick={(e) => e.stopPropagation()}
        >
          {/* Cabeçalho Fixo */}
          <div className="px-4 sm:px-6 py-3.5 border-b border-slate-200/80 dark:border-[#2a3942] bg-white/95 dark:bg-[#111b21]/95 flex flex-wrap items-center justify-between gap-3 shrink-0">
            <div className="flex items-center gap-3 min-w-0 flex-1">
              <div className="w-10 h-10 rounded-2xl bg-slate-100 dark:bg-[#202c33] border border-slate-200/80 dark:border-[#2a3942] flex items-center justify-center shrink-0">
                {headerMeta.icon}
              </div>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-sm sm:text-base font-black text-slate-900 dark:text-white truncate">
                    {headerMeta.title}
                  </h3>
                  {dateBadge && (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#00a884]/15 border border-[#00a884]/35 text-[10.5px] font-black text-[#008f6f] dark:text-[#00a884] whitespace-nowrap">
                      <Calendar size={11} />
                      Caixa: {dateBadge}
                    </span>
                  )}
                </div>
                <p className="text-[11px] text-slate-500 dark:text-[#8696a0] truncate mt-0.5">
                  {headerMeta.subtitle}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              {onJumpToWorkbench && (
                <button
                  type="button"
                  onClick={() => {
                    onJumpToWorkbench();
                    onClose();
                  }}
                  className="px-3 py-1.5 rounded-xl border border-[#00a884]/40 bg-[#00a884]/10 hover:bg-[#00a884]/20 text-[11px] font-bold text-[#008f6f] dark:text-[#00a884] inline-flex items-center gap-1 transition-all cursor-pointer active:scale-95"
                  title="Fechar janela e posicionar na aba correspondente da bancada abaixo"
                >
                  <span>Abrir na Bancada</span>
                  <ArrowDownRight size={13} />
                </button>
              )}
              <button
                type="button"
                onClick={onClose}
                className="px-3 py-1.5 rounded-xl border border-slate-200 dark:border-[#2a3942] bg-slate-100 hover:bg-slate-200 dark:bg-[#202c33] dark:hover:bg-[#2a3942] text-xs font-bold text-slate-700 dark:text-[#e9edef] inline-flex items-center gap-1.5 transition-all cursor-pointer active:scale-95"
              >
                <X size={14} />
                <span>Fechar (Esc)</span>
              </button>
            </div>
          </div>

          {/* Corpo Rolável */}
          <div className="p-4 sm:p-6 overflow-y-auto flex-1 space-y-4">
            {drilldown.kind === 'owner' ? (
              <CashOwnerIntelligencePanel
                result={result}
                parsedFiles={parsedFiles}
                initialSectionRequest={{ section: drilldown.section, nonce: drilldown.nonce }}
                outflowNotesByKey={outflowNotesByKey}
                outflowResolutionsByKey={outflowResolutionsByKey}
                onSaveOutflowNote={onSaveOutflowNote}
                onResolveOutflow={onResolveOutflow}
              />
            ) : (
              <CashPdvOrdersPanel
                result={result}
                parsedFiles={parsedFiles}
                initialSectorPeriodRequest={{
                  sector: drilldown.sector,
                  period: drilldown.period,
                  nonce: drilldown.nonce
                }}
                onInspectOrder={(item, paired) => setInspectedOrder({ item, paired })}
                onReclassifySystemItem={onReclassifySystemItem}
              />
            )}
          </div>
        </div>
      </div>

      {inspectedOrder && (
        <CashOperationDetailModal
          operationItem={inspectedOrder.item}
          pairedItems={inspectedOrder.paired}
          result={result}
          agendaItems={agendaItems}
          onReclassifySystemItem={onReclassifySystemItem}
          onScheduleAgendaFromItem={onScheduleAgendaFromItem}
          onOpenAgendaItem={onOpenAgendaItem}
          onInspectInRawReport={onInspectInRawReport}
          onEditPosNickname={onEditPosNickname}
          onClose={() => setInspectedOrder(null)}
        />
      )}
    </>,
    document.body
  );
}
