import React from 'react';
import {
  AlertTriangle,
  ArrowLeftRight,
  Ban,
  CheckCircle2,
  ChevronRight,
  EyeOff,
  Landmark,
  ShieldCheck,
  Sparkles,
  Upload,
  XCircle
} from 'lucide-react';
import {
  CashManualInputs,
  CashMirrorRow,
  CashReconciliationResult,
  CashReconciliationScope,
  formatCents,
  getPrimaryDrawerDiagnosisText
} from '../../types/cashReconciliation';
import { formatDateBr } from '../../utils/cashReconciliationServiceHelper.mjs';
import { BrlCurrencyInput } from '../ui/BrlCurrencyInput';
import {
  BankOfxLogoBadge,
  CashOriginStatusPill,
  PixLogoBadge
} from './CashSourceBadge';

export type ExpressVerdictStatus =
  | 'balanced'
  | 'surplus'
  | 'shortage'
  | 'blocked_missing_sources'
  | 'needs_manual_confirm';

export interface ExpressConfidenceCheck {
  id: 'gaveta' | 'gaveta_contada' | 'maquininhas' | 'extrato_pix' | 'pendentes_txt' | string;
  label: string;
  status: 'ok' | 'warning' | 'missing' | 'info' | 'neutral';
  detail: string;
  actionType:
    | 'open_drawer'
    | 'focus_cash'
    | 'include_cash_drawer'
    | 'open_checklist'
    | 'focus_pendentes'
    | 'open_cartao'
    | 'open_pix'
    | null;
}

export interface ExpressRowValidation {
  status: 'ok' | 'surplus' | 'shortage' | 'uninformed' | 'missing_source' | 'info' | 'excluded_scope';
  badgeLabel: string;
  hint: string;
  canConfirmSystem: boolean;
  canConfirmZeroDrawer: boolean;
}

export interface ExpressPaygoSettlementProof {
  isApplicable?: boolean;
  status:
    | 'matched'
    | 'matched_consolidated'
    | 'includes_weekend_companion'
    | 'mismatch'
    | 'awaiting_business_day'
    | 'no_ofx'
    | 'no_c6_card'
    | 'not_applicable';
  title: string;
  detail: string;
  expectedSettlementDate: string;
  c6NetCents: number;
  c6GrossCents: number;
  c6FeeCents: number;
  companionDate: string | null;
  companionNetCents: number;
  paygoBankCents: number | null;
  paygoCount: number;
  ofxPeriodStart: string;
  ofxPeriodEnd: string;
  redeNote: string;
}

export interface ExpressQuickAction {
  id: string;
  label: string;
  action:
    | 'confirm_pendentes_system'
    | 'confirm_cash_zero_sangria'
    | 'include_cash_drawer'
    | 'open_sugestoes'
    | 'open_checklist'
    | 'open_cross_day_agenda';
  tone: 'emerald' | 'amber' | 'sky' | 'indigo';
}

export interface MirrorExpressValidationData {
  referenceDate: string;
  status: ExpressVerdictStatus;
  verdictLabel: string;
  verdictSummary: string;
  totals: {
    systemTotalCents: number;
    realTotalCents: number;
    diffTotalCents: number;
    cashDiffCents: number;
    cartaoDiffCents: number;
    pixDiffCents: number;
    digitalSystemCents: number;
    digitalRealCents: number;
    digitalDiffCents: number;
    pendentesDiffCents: number;
    otherDiffCents: number;
  };
  channelCompensation: {
    hasCompensation: boolean;
    explanation: string | null;
    swappedToDigitalCents: number;
    cashMatchedWithAgendaCount: number;
  };
  missingSources: {
    missingDrawerInput: boolean;
    missingAcquirers: boolean;
    missingOfx: boolean;
    onlyOfxLoaded: boolean;
    missingPendentesConfirm: boolean;
  };
  confidenceChecks: ExpressConfidenceCheck[];
  rowValidations: Record<string, ExpressRowValidation>;
  paygoSettlementProof: ExpressPaygoSettlementProof;
  suspectedNonPdvPix?: {
    hasSuspects: boolean;
    suspectCount: number;
    suspectTotalCents: number;
    remainingDigitalDiffAfterExcludeCents: number;
    items: Array<{
      id: string;
      description: string;
      amountCents: number;
      timeStr: string;
      dateStr: string;
      suggestedPattern: string;
      reasons: string[];
    }>;
  };
  quickActions: ExpressQuickAction[];
}

interface CashMirrorExpressPanelProps {
  result: CashReconciliationResult;
  manualInputs: CashManualInputs;
  validation: MirrorExpressValidationData;
  visibleRows: CashMirrorRow[];
  hiddenCount: number;
  showZeroMirrorRows: boolean;
  onToggleShowZeroRows: () => void;
  expandedMirrorKey: string | null;
  onSelectMirrorKey: (key: string | null) => void;
  editingMirrorKey: string | null;
  onSetEditingMirrorKey: React.Dispatch<React.SetStateAction<string | null>>;
  onUpdateManualInputs: (patch: Partial<CashManualInputs>) => void;
  onChangeReconciliationScope?: (scope: CashReconciliationScope) => void;
  onOpenDrawerDetail: () => void;
  onOpenChecklist?: () => void;
  onOpenSugestoes: () => void;
  onFocusCashInput: () => void;
  onIgnoreRealItem?: (id: string) => void;
  onIgnoreRealItems?: (ids: string[]) => void;
  onAlwaysIgnoreOfxOrigin?: (item: { id?: string; description?: string; source?: string }) => Promise<void> | void;
}

function getVerdictTheme(status: ExpressVerdictStatus) {
  switch (status) {
    case 'balanced':
      return {
        container:
          'border-emerald-500/40 bg-gradient-to-br from-emerald-500/12 via-white/85 to-teal-500/5 dark:from-emerald-500/15 dark:via-[#111b21]/90 dark:to-[#0b141a]',
        badge: 'bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 border-emerald-500/35',
        amount: 'text-emerald-600 dark:text-emerald-400'
      };
    case 'surplus':
      return {
        container:
          'border-indigo-500/40 bg-gradient-to-br from-indigo-500/12 via-white/85 to-sky-500/5 dark:from-indigo-500/15 dark:via-[#111b21]/90 dark:to-[#0b141a]',
        badge: 'bg-indigo-500/20 text-indigo-700 dark:text-indigo-300 border-indigo-500/35',
        amount: 'text-indigo-600 dark:text-indigo-400'
      };
    case 'shortage':
      return {
        container:
          'border-rose-500/45 bg-gradient-to-br from-rose-500/12 via-white/85 to-orange-500/5 dark:from-rose-500/15 dark:via-[#111b21]/90 dark:to-[#0b141a]',
        badge: 'bg-rose-500/20 text-rose-700 dark:text-rose-300 border-rose-500/40',
        amount: 'text-rose-600 dark:text-rose-400'
      };
    case 'blocked_missing_sources':
    case 'needs_manual_confirm':
    default:
      return {
        container:
          'border-amber-500/45 bg-gradient-to-br from-amber-500/12 via-white/85 to-orange-500/5 dark:from-amber-500/15 dark:via-[#111b21]/90 dark:to-[#0b141a]',
        badge: 'bg-amber-500/20 text-amber-800 dark:text-amber-300 border-amber-500/40',
        amount: 'text-amber-600 dark:text-amber-400'
      };
  }
}

function getRowBadgeStyle(status: ExpressRowValidation['status']) {
  switch (status) {
    case 'ok':
      return 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30';
    case 'surplus':
      return 'bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 border-indigo-500/30';
    case 'shortage':
      return 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/30';
    case 'missing_source':
    case 'uninformed':
      return 'bg-amber-500/15 text-amber-800 dark:text-amber-300 border-amber-500/35';
    default:
      return 'bg-slate-500/10 text-slate-600 dark:text-slate-300 border-slate-400/25';
  }
}

function getConfidencePillStyle(status: ExpressConfidenceCheck['status']) {
  switch (status) {
    case 'ok':
      return 'border-emerald-500/35 bg-emerald-500/10 text-emerald-800 dark:text-emerald-200 hover:bg-emerald-500/20';
    case 'missing':
      return 'border-rose-500/40 bg-rose-500/10 text-rose-800 dark:text-rose-200 hover:bg-rose-500/20';
    case 'info':
    case 'neutral':
      return 'border-slate-300/80 dark:border-[#2a3942] bg-slate-100/80 dark:bg-[#111b21]/75 text-slate-700 dark:text-[#aebac1] hover:bg-slate-200/70 dark:hover:bg-[#1a262d]';
    case 'warning':
    default:
      return 'border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-200 hover:bg-amber-500/20';
  }
}

function getQuickActionStyle(tone: ExpressQuickAction['tone']) {
  switch (tone) {
    case 'emerald':
      return 'bg-emerald-600 hover:bg-emerald-500 text-white shadow-sm shadow-emerald-600/20';
    case 'amber':
      return 'bg-amber-500 hover:bg-amber-400 text-slate-950 shadow-sm shadow-amber-500/20';
    case 'sky':
      return 'bg-sky-600 hover:bg-sky-500 text-white shadow-sm shadow-sky-600/20';
    case 'indigo':
    default:
      return 'bg-indigo-600 hover:bg-indigo-500 text-white shadow-sm shadow-indigo-600/20';
  }
}

function getPaygoProofTheme(status: ExpressPaygoSettlementProof['status']) {
  switch (status) {
    case 'matched':
    case 'matched_consolidated':
      return {
        box: 'border-emerald-500/35 bg-emerald-500/8 dark:bg-emerald-500/10',
        pill: 'bg-emerald-500/20 text-emerald-700 dark:text-emerald-300',
        label: status === 'matched_consolidated' ? 'FIM DE SEMANA CONSOLIDADO (SEG)' : 'LIQUIDAÇÃO D+1 COMPROVADA'
      };
    case 'includes_weekend_companion':
      return {
        box: 'border-cyan-500/35 bg-cyan-500/8 dark:bg-cyan-500/10',
        pill: 'bg-cyan-500/20 text-cyan-800 dark:text-cyan-200',
        label: 'SEXTA + SÁBADO NO PAYGO DE SEGUNDA'
      };
    case 'mismatch':
      return {
        box: 'border-rose-500/40 bg-rose-500/8 dark:bg-rose-500/10',
        pill: 'bg-rose-500/20 text-rose-700 dark:text-rose-300',
        label: 'DIVERGÊNCIA PAYGO D+1'
      };
    case 'awaiting_business_day':
      return {
        box: 'border-sky-500/35 bg-sky-500/8 dark:bg-sky-500/10',
        pill: 'bg-sky-500/20 text-sky-700 dark:text-sky-300',
        label: 'AGUARDANDO DIA ÚTIL (D+1)'
      };
    default:
      return {
        box: 'border-slate-300/70 dark:border-[#2a3942] bg-slate-100/70 dark:bg-[#111b21]/60',
        pill: 'bg-slate-500/15 text-slate-700 dark:text-slate-300',
        label: status === 'no_ofx' ? 'SEM OFX PARA PROVA PAYGO' : 'SEM VENDAS C6 PAY NO DIA'
      };
  }
}

export function CashMirrorExpressPanel({
  result,
  manualInputs,
  validation,
  visibleRows,
  hiddenCount,
  showZeroMirrorRows,
  onToggleShowZeroRows,
  expandedMirrorKey,
  onSelectMirrorKey,
  editingMirrorKey,
  onSetEditingMirrorKey,
  onUpdateManualInputs,
  onChangeReconciliationScope,
  onOpenDrawerDetail,
  onOpenChecklist,
  onOpenSugestoes,
  onFocusCashInput,
  onIgnoreRealItem,
  onIgnoreRealItems,
  onAlwaysIgnoreOfxOrigin
}: CashMirrorExpressPanelProps) {
  const isSalesOnly = result.reconciliationScope === 'sales_only';
  const ac = result.reportCompleteness?.activeChannels;
  const c6PayCardCents = Number(result.financialMetrics?.cardBreakdown?.c6PayCardCents || 0);
  const hasC6PayContext = Boolean(
    ac?.hasC6Pay ||
      ac?.expectsC6Pay ||
      c6PayCardCents > 0 ||
      Number(validation.paygoSettlementProof?.c6NetCents || 0) > 0 ||
      Number(validation.paygoSettlementProof?.c6GrossCents || 0) > 0
  );
  const showPaygoSettlementProof =
    validation.paygoSettlementProof?.isApplicable !== false &&
    validation.paygoSettlementProof?.status !== 'not_applicable' &&
    hasC6PayContext;

  const verdictTheme = getVerdictTheme(validation.status);
  const paygoTheme = getPaygoProofTheme(validation.paygoSettlementProof.status);
  const pendentesSystemCents =
    (result.mirrorRows || []).find((r) => r.key === 'pendentes')?.systemCents ?? 0;

  const activateFullCashScope = () => {
    if (onChangeReconciliationScope) {
      onChangeReconciliationScope('full_cash');
    } else {
      onUpdateManualInputs({ reconciliationScope: 'full_cash' });
    }
  };

  const confirmPendentesSystem = (targetSystemCents: number) => {
    const nextOverrides = { ...(manualInputs.categoryRealOverrides || {}) };
    nextOverrides.pendentes = targetSystemCents;
    onUpdateManualInputs({
      categoryRealOverrides: nextOverrides,
      pendentesTouched: true,
      pendentesAutoSynced: false
    });
  };

  const confirmRowAsSystem = (row: CashMirrorRow) => {
    if (row.key === 'pendentes') {
      confirmPendentesSystem(row.systemCents);
      return;
    }
    const nextOverrides = { ...(manualInputs.categoryRealOverrides || {}) };
    nextOverrides[row.key] = row.systemCents;
    if (row.key === 'saldo_dinheiro') {
      onUpdateManualInputs({
        categoryRealOverrides: nextOverrides,
        cashCountedTouched: true,
        ...(isSalesOnly ? { reconciliationScope: 'full_cash' } : {})
      });
      if (isSalesOnly) onChangeReconciliationScope?.('full_cash');
      return;
    }
    onUpdateManualInputs({ categoryRealOverrides: nextOverrides });
  };

  const confirmCashZeroSangria = () => {
    const nextOverrides = { ...(manualInputs.categoryRealOverrides || {}) };
    if (nextOverrides.saldo_dinheiro !== undefined) delete nextOverrides.saldo_dinheiro;
    onUpdateManualInputs({
      cashCountedCents: 0,
      cashDrawerZeroConfirmed: true,
      cashCountedTouched: true,
      ...(isSalesOnly ? { reconciliationScope: 'full_cash' } : {}),
      categoryRealOverrides: nextOverrides
    });
    if (isSalesOnly) onChangeReconciliationScope?.('full_cash');
  };

  const handleConfidenceClick = (actionType: ExpressConfidenceCheck['actionType']) => {
    if (!actionType) return;
    if (actionType === 'open_cartao') onSelectMirrorKey('cartao');
    else if (actionType === 'open_pix') onSelectMirrorKey('pix');
    else if (actionType === 'open_drawer') onOpenDrawerDetail();
    else if (actionType === 'include_cash_drawer') activateFullCashScope();
    else if (actionType === 'focus_cash') {
      if (isSalesOnly) activateFullCashScope();
      onFocusCashInput();
    }
    else if (actionType === 'open_checklist') onOpenChecklist?.();
    else if (actionType === 'focus_pendentes') {
      const el = document.querySelector<HTMLInputElement>('[data-mirror-input="pendentes"]');
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        el.focus();
        el.select();
      } else {
        onSelectMirrorKey('pendentes');
      }
    }
  };

  const handleQuickAction = (action: ExpressQuickAction['action']) => {
    if (action === 'confirm_pendentes_system') confirmPendentesSystem(pendentesSystemCents);
    else if (action === 'confirm_cash_zero_sangria') confirmCashZeroSangria();
    else if (action === 'include_cash_drawer') activateFullCashScope();
    else if (action === 'open_sugestoes' || action === 'open_cross_day_agenda') onOpenSugestoes();
    else if (action === 'open_checklist') onOpenChecklist?.();
  };

  const formatSignedDiff = (cents: number) => `${cents > 0 ? '+' : ''}${formatCents(cents)}`;

  const renderEditableRealControl = (row: CashMirrorRow, isMobile: boolean) => {
    const rowVal = validation.rowValidations[row.key];
    const overrideVal = manualInputs.categoryRealOverrides?.[row.key];
    const effectiveCents =
      editingMirrorKey === row.key
        ? overrideVal !== undefined
          ? overrideVal
          : row.hasRealInput
            ? row.realCents
            : null
        : row.hasRealInput
          ? row.realCents
          : null;

    return (
      <div className={`flex flex-wrap items-center ${isMobile ? 'justify-start gap-1.5' : 'justify-end gap-1.5'}`}>
        {rowVal?.canConfirmSystem && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              confirmRowAsSystem(row);
            }}
            title={`Preencher REAL de ${row.label} igual ao Sistema (${formatCents(row.systemCents)})`}
            className="min-h-[34px] sm:min-h-0 px-2 py-1 rounded-lg border border-emerald-500/40 bg-emerald-500/12 hover:bg-emerald-500/22 text-emerald-700 dark:text-emerald-300 text-[10px] font-black whitespace-nowrap active:scale-95 transition-all"
          >
            = Sistema
          </button>
        )}
        {rowVal?.canConfirmZeroDrawer && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              confirmCashZeroSangria();
            }}
            title="Confirmar que ficou R$ 0,00 físico na gaveta (somente Sangria)"
            className="min-h-[34px] sm:min-h-0 px-2 py-1 rounded-lg border border-sky-500/40 bg-sky-500/12 hover:bg-sky-500/22 text-sky-700 dark:text-sky-300 text-[10px] font-black whitespace-nowrap active:scale-95 transition-all"
          >
            Só Sangria
          </button>
        )}
        <BrlCurrencyInput
          data-mirror-input={row.key}
          valueCents={effectiveCents}
          onClick={(e) => e.stopPropagation()}
          onFocus={(e) => {
            onSetEditingMirrorKey(row.key);
            e.target.select();
          }}
          onChangeCents={(parsed) => {
            const nextOverrides = { ...(manualInputs.categoryRealOverrides || {}) };
            if (parsed === null) delete nextOverrides[row.key];
            else nextOverrides[row.key] = parsed;
            onUpdateManualInputs({
              categoryRealOverrides: nextOverrides,
              ...(row.key === 'pendentes' ? { pendentesTouched: true, pendentesAutoSynced: false } : {}),
              ...(row.key === 'saldo_dinheiro'
                ? {
                    cashCountedTouched: true,
                    ...(isSalesOnly ? { reconciliationScope: 'full_cash' } : {})
                  }
                : {})
            });
            if (row.key === 'saldo_dinheiro' && isSalesOnly) {
              onChangeReconciliationScope?.('full_cash');
            }
          }}
          onBlur={() => {
            onSetEditingMirrorKey((curr) => (curr === row.key ? null : curr));
          }}
          placeholder="0,00"
          aria-label={`Valor real de ${row.label}`}
          className={`${
            isMobile ? 'w-28 min-h-[42px] text-sm' : 'w-24 sm:w-28 py-1 text-xs'
          } text-right px-2.5 rounded-lg border border-slate-300 dark:border-[#2a3942] bg-white dark:bg-[#111b21] font-bold text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#00a884] tabular-nums`}
        />
      </div>
    );
  };

  return (
    <div className="lg:col-span-2 space-y-3 min-w-0">
      {/* 1. Card Conferência Express — Veredicto Sobra / Falta antes de conciliar */}
      <div className={`rounded-2xl border backdrop-blur-md p-3.5 sm:p-4 shadow-sm transition-all space-y-3 ${verdictTheme.container}`}>
        <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-2.5">
          <div className="space-y-1 min-w-0">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-slate-900/10 dark:bg-white/10 text-[10px] font-black uppercase tracking-wide text-slate-700 dark:text-[#e9edef]">
                <Sparkles size={11} className="text-[#00a884]" />
                Conferência Express • Sobra/Falta
              </span>
              <span className={`px-2 py-0.5 rounded-full border text-[10px] font-black uppercase tracking-wide ${verdictTheme.badge}`}>
                {validation.verdictLabel}
              </span>
            </div>
            <p className="text-xs font-medium text-slate-700 dark:text-[#d1d7db] leading-relaxed">
              {validation.verdictSummary}
            </p>
          </div>

          <div className="sm:text-right shrink-0">
            <div className="text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-[#8696a0]">
              {isSalesOnly ? 'Diferença nas Vendas' : 'Diferença Geral'}
            </div>
            <div className={`text-xl sm:text-2xl font-black tabular-nums ${verdictTheme.amount}`}>
              {formatSignedDiff(validation.totals.diffTotalCents)}
            </div>
          </div>
        </div>

        {!isSalesOnly &&
          result.cashDrawerSummary?.drawerDiagnosis &&
          (result.cashDrawerSummary.drawerDiagnosis.isSystemNegative ||
            result.cashDrawerSummary.drawerDiagnosis.missingInitialFund) && (() => {
            const diag = result.cashDrawerSummary!.drawerDiagnosis!;
            return (
              <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-3.5 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
                <div className="min-w-0 space-y-0.5">
                  <div className="font-black text-rose-700 dark:text-rose-300 flex flex-wrap items-center gap-1.5">
                    <span>
                      {diag.isSystemNegative
                        ? `Sistema Negativo (${formatCents(diag.systemSaldoCents)})`
                        : 'Fundo de Caixa Inicial R$ 0,00'}
                    </span>
                    <span className="text-[10.5px] font-semibold text-rose-600/80 dark:text-rose-300/80">
                      • Suprimento: {formatCents(diag.fundoManhaAppliedCents)}
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-700 dark:text-[#d1d7db] leading-snug">
                    {getPrimaryDrawerDiagnosisText(
                      diag.reasons,
                      'Saídas do turno superam o dinheiro em caixa sem suprimento inicial.'
                    )}
                  </p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {diag.previousSession &&
                    diag.previousSession.cashSangriaCents > 0 &&
                    !diag.fundoAppliedViaOverride && (
                      <button
                        type="button"
                        onClick={() =>
                          onUpdateManualInputs({
                            fundoManhaOverrideCents: diag.previousSession!.cashSangriaCents
                          })
                        }
                        className="px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-black shadow-sm"
                      >
                        Aplicar Fundo D-1 ({formatCents(diag.previousSession.cashSangriaCents)})
                      </button>
                    )}
                  <button
                    type="button"
                    onClick={onOpenDrawerDetail}
                    className="px-2.5 py-1.5 rounded-lg border border-rose-500/40 text-rose-700 dark:text-rose-300 hover:bg-rose-500/15 text-[11px] font-bold"
                  >
                    Ver Gaveta
                  </button>
                </div>
              </div>
            );
          })()}

        {/* 3 Mini-KPIs: Gaveta, Digital Líquido (Cartão + PIX) e Pendentes */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
          <button
            type="button"
            onClick={isSalesOnly ? activateFullCashScope : onOpenDrawerDetail}
            title={
              isSalesOnly
                ? 'Modo Conciliar Vendas ativo — clique para incluir a contagem física da gaveta'
                : 'Clique para abrir composição completa da gaveta (Fundo, Saídas e Sangrias)'
            }
            className="text-left rounded-xl border border-slate-200/80 dark:border-[#2a3942] bg-white/70 dark:bg-[#0b141a]/60 hover:border-indigo-500/50 px-3 py-2 transition-colors"
          >
            <div className="flex items-center justify-between gap-1 text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-[#8696a0]">
              <span>Gaveta (Dinheiro)</span>
              <span className="text-indigo-500">{isSalesOnly ? 'Incluir →' : 'Detalhar →'}</span>
            </div>
            {isSalesOnly ? (
              <>
                <div className="text-xs font-black text-slate-600 dark:text-[#aebac1] mt-0.5">
                  Opcional • Fora do Foco
                </div>
                <div className="text-[10px] text-slate-500 dark:text-[#8696a0] tabular-nums truncate">
                  PDV {formatCents(result.cashDrawerSummary?.vendaDinheiroCents ?? 0)}
                </div>
              </>
            ) : (
              <div
                className={`text-sm font-black tabular-nums mt-0.5 ${
                  Math.abs(validation.totals.cashDiffCents) <= 10
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : validation.totals.cashDiffCents < 0
                      ? 'text-rose-600 dark:text-rose-400'
                      : 'text-indigo-600 dark:text-indigo-400'
                }`}
              >
                {formatSignedDiff(validation.totals.cashDiffCents)}
              </div>
            )}
          </button>

          <div className="rounded-xl border border-slate-200/80 dark:border-[#2a3942] bg-white/70 dark:bg-[#0b141a]/60 px-3 py-2">
            <div className="text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-[#8696a0]">
              Digital (Cartão + PIX)
            </div>
            <div
              className={`text-sm font-black tabular-nums mt-0.5 ${
                validation.missingSources.missingAcquirers || validation.missingSources.missingOfx
                  ? 'text-amber-600 dark:text-amber-400'
                  : Math.abs(validation.totals.digitalDiffCents) <= 10
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : validation.totals.digitalDiffCents < 0
                      ? 'text-rose-600 dark:text-rose-400'
                      : 'text-indigo-600 dark:text-indigo-400'
              }`}
            >
              {formatSignedDiff(validation.totals.digitalDiffCents)}
            </div>
            <div className="text-[10px] text-slate-500 dark:text-[#8696a0] tabular-nums truncate">
              Cartão {formatSignedDiff(validation.totals.cartaoDiffCents)} • PIX {formatSignedDiff(validation.totals.pixDiffCents)}
            </div>
          </div>

          <div className="rounded-xl border border-slate-200/80 dark:border-[#2a3942] bg-white/70 dark:bg-[#0b141a]/60 px-3 py-2">
            <div className="text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-[#8696a0]">
              Pendentes &amp; Fiado
            </div>
            <div
              className={`text-sm font-black tabular-nums mt-0.5 ${
                validation.missingSources.missingPendentesConfirm
                  ? 'text-amber-600 dark:text-amber-400'
                  : Math.abs(validation.totals.pendentesDiffCents) <= 5
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : 'text-rose-600 dark:text-rose-400'
              }`}
            >
              {validation.missingSources.missingPendentesConfirm
                ? 'A confirmar'
                : formatSignedDiff(validation.totals.pendentesDiffCents)}
            </div>
          </div>
        </div>

        {/* Alerta de Compensação Cruzada Cartão <-> PIX ou Dinheiro <-> Digital */}
        {validation.channelCompensation.explanation && (
          <div className="flex items-start gap-2 rounded-xl border border-indigo-500/30 bg-indigo-500/10 px-3 py-2 text-[11px] text-indigo-800 dark:text-indigo-200">
            <ArrowLeftRight size={14} className="shrink-0 mt-0.5 text-indigo-500 dark:text-indigo-300" />
            <span className="leading-snug">{validation.channelCompensation.explanation}</span>
          </div>
        )}

        {/* Alerta Express: Possíveis Transferências entre Contas / Entradas Não-PDV no OFX */}
        {validation.suspectedNonPdvPix?.hasSuspects && (
          <div className="rounded-xl border border-amber-500/45 bg-amber-500/12 p-3 space-y-2.5 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="space-y-0.5 min-w-0">
                <div className="flex items-center gap-1.5 flex-wrap">
                  <AlertTriangle size={14} className="text-amber-600 dark:text-amber-400 shrink-0" />
                  <span className="font-black uppercase text-[10.5px] tracking-wide text-amber-800 dark:text-amber-200">
                    Possíveis Transferências / Entradas Não-PDV no PIX ({validation.suspectedNonPdvPix.suspectCount} •{' '}
                    {formatCents(validation.suspectedNonPdvPix.suspectTotalCents)})
                  </span>
                </div>
                <p className="text-[11px] text-slate-700 dark:text-[#e9edef] leading-snug">
                  Créditos no OFX com perfil de transferência/empresa e sem venda igual no PDV. Se desconsiderados, o{' '}
                  <strong>Digital Líquido (Cartão + PIX)</strong> vai para{' '}
                  <strong className="tabular-nums text-emerald-700 dark:text-emerald-300">
                    {formatSignedDiff(validation.suspectedNonPdvPix.remainingDigitalDiffAfterExcludeCents)}
                  </strong>
                  .
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                {validation.suspectedNonPdvPix.suspectCount > 1 && onIgnoreRealItems && (
                  <button
                    type="button"
                    onClick={() =>
                      onIgnoreRealItems(validation.suspectedNonPdvPix!.items.map((x) => x.id))
                    }
                    className="min-h-[34px] px-2.5 py-1 rounded-lg bg-amber-500 hover:bg-amber-600 text-slate-950 text-[11px] font-black inline-flex items-center gap-1 active:scale-95 transition-all"
                  >
                    <EyeOff size={12} /> Desconsiderar Todos ({validation.suspectedNonPdvPix.suspectCount})
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => onSelectMirrorKey('pix')}
                  className="min-h-[34px] px-2.5 py-1 rounded-lg border border-amber-500/40 bg-white/80 dark:bg-[#111b21] text-amber-800 dark:text-amber-200 text-[11px] font-bold hover:bg-amber-500/15 active:scale-95 transition-all"
                >
                  Abrir PIX
                </button>
              </div>
            </div>

            <div className="space-y-1.5">
              {validation.suspectedNonPdvPix.items.slice(0, 4).map((sus) => (
                <div
                  key={sus.id}
                  className="rounded-lg border border-amber-500/30 bg-white/80 dark:bg-[#111b21]/85 px-2.5 py-2 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                >
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex items-center gap-2 flex-wrap">
                      <BankOfxLogoBadge compact />
                      <PixLogoBadge compact />
                      <span className="font-black text-indigo-700 dark:text-indigo-300 tabular-nums">
                        {formatCents(sus.amountCents)}
                      </span>
                      <span className="font-bold text-slate-800 dark:text-[#e9edef] truncate">
                        {sus.description}
                      </span>
                      <CashOriginStatusPill origin="non_pdv" compact />
                      {sus.timeStr && (
                        <span className="text-[10px] font-mono text-slate-500 dark:text-[#8696a0]">
                          {sus.timeStr}
                        </span>
                      )}
                    </div>
                    {sus.reasons.length > 0 && (
                      <p className="text-[10px] text-amber-800 dark:text-amber-300/90">
                        {sus.reasons.join(' • ')}
                      </p>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                    {onIgnoreRealItem && (
                      <button
                        type="button"
                        onClick={() => onIgnoreRealItem(sus.id)}
                        className="min-h-[32px] px-2.5 py-1 rounded-lg border border-slate-300 dark:border-[#2a3942] bg-slate-50 dark:bg-[#202c33] hover:border-amber-500 text-slate-700 dark:text-[#e9edef] text-[10.5px] font-bold inline-flex items-center gap-1 active:scale-95 transition-all"
                      >
                        <EyeOff size={11} /> Ignorar (Não-PDV)
                      </button>
                    )}
                    {onAlwaysIgnoreOfxOrigin && sus.suggestedPattern && (
                      <button
                        type="button"
                        onClick={() =>
                          onAlwaysIgnoreOfxOrigin({
                            id: sus.id,
                            description: sus.description,
                            source: 'ofx'
                          })
                        }
                        title={`Salvar regra permanente para ignorar sempre "${sus.suggestedPattern}"`}
                        className="min-h-[32px] px-2.5 py-1 rounded-lg border border-rose-500/35 bg-rose-500/10 hover:bg-rose-500/20 text-rose-700 dark:text-rose-300 text-[10.5px] font-black inline-flex items-center gap-1 active:scale-95 transition-all"
                      >
                        <Ban size={11} /> Sempre Ignorar ({sus.suggestedPattern.slice(0, 16)})
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* 4 Pílulas de Confiabilidade das Fontes */}
        <div className="grid grid-cols-1 xs:grid-cols-2 sm:grid-cols-2 xl:grid-cols-4 gap-2">
          {validation.confidenceChecks.map((check) => (
            <button
              key={check.id}
              type="button"
              onClick={() => handleConfidenceClick(check.actionType)}
              className={`min-h-[44px] text-left rounded-xl border px-2.5 py-2 flex items-start gap-2 transition-all active:scale-95 ${getConfidencePillStyle(
                check.status
              )}`}
            >
              {check.status === 'ok' ? (
                <CheckCircle2 size={14} className="shrink-0 mt-0.5" />
              ) : check.status === 'missing' ? (
                <XCircle size={14} className="shrink-0 mt-0.5" />
              ) : check.status === 'info' || check.status === 'neutral' ? (
                <ShieldCheck size={14} className="shrink-0 mt-0.5 opacity-80" />
              ) : (
                <AlertTriangle size={14} className="shrink-0 mt-0.5" />
              )}
              <div className="min-w-0">
                <div className="text-[11px] font-black leading-tight truncate">{check.label}</div>
                <div className="text-[10px] opacity-85 leading-tight mt-0.5 line-clamp-2">{check.detail}</div>
              </div>
            </button>
          ))}
        </div>

        {/* Barra de Ações Rápidas Express */}
        {validation.quickActions.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 pt-0.5">
            {validation.quickActions.map((qa) => (
              <button
                key={qa.id}
                type="button"
                onClick={() => handleQuickAction(qa.action)}
                className={`min-h-[42px] sm:min-h-[34px] px-3 py-1.5 rounded-xl text-xs font-black inline-flex items-center gap-1.5 active:scale-95 transition-all ${getQuickActionStyle(
                  qa.tone
                )}`}
              >
                {qa.action === 'open_checklist' && <Upload size={13} />}
                {qa.action === 'confirm_pendentes_system' && <ShieldCheck size={13} />}
                <span>{qa.label}</span>
              </button>
            ))}
          </div>
        )}
      </div>

      {/* 2. Cabeçalho da lista/tabela */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-1">
        <span className="text-[11px] font-medium text-slate-500 dark:text-[#8696a0]">
          Clique em uma linha para abrir o detalhamento ou use &quot;= Sistema&quot; / &quot;Só Sangria&quot;.
        </span>
        {hiddenCount > 0 && (
          <button
            type="button"
            onClick={onToggleShowZeroRows}
            className="min-h-[36px] sm:min-h-0 px-2 py-1 rounded-lg text-[11px] font-bold text-[#00a884] hover:underline active:scale-95"
          >
            {showZeroMirrorRows
              ? `Ocultar ${hiddenCount} linha(s) zerada(s)`
              : `Mostrar ${hiddenCount} linha(s) zerada(s)`}
          </button>
        )}
      </div>

      {/* 3A. Cards Mobile-First (< sm) — Zero Scroll Horizontal */}
      <div className="sm:hidden space-y-2.5">
        {visibleRows.map((row) => {
          const diff = Number(row.diffCents || 0);
          const isExcluded = Boolean(row.isExcludedFromScope);
          const isEditable = !row.isAuto && !isExcluded;
          const isSelected = expandedMirrorKey === row.key;
          const rowVal = validation.rowValidations[row.key];

          return (
            <div
              key={row.key}
              onClick={() => onSelectMirrorKey(isSelected ? null : row.key)}
              className={`rounded-2xl border p-3.5 space-y-2.5 transition-all cursor-pointer ${
                isSelected
                  ? 'border-[#00a884] bg-[#00a884]/10'
                  : isExcluded
                    ? 'border-slate-200/75 dark:border-[#2a3942]/80 bg-slate-50/75 dark:bg-[#111b21]/55 opacity-85'
                    : 'border-slate-200 dark:border-[#2a3942] bg-white/85 dark:bg-[#111b21]/85'
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="space-y-1 min-w-0">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <ChevronRight
                      size={14}
                      className={isSelected ? 'text-[#00a884] shrink-0' : 'text-slate-400 shrink-0'}
                    />
                    <span className="font-black text-sm text-slate-900 dark:text-[#e9edef]">{row.label}</span>
                    {row.isAuto && (
                      <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 text-[9.5px] font-black">
                        AUTO
                      </span>
                    )}
                    {isExcluded ? (
                      <span className="px-2 py-0.5 rounded-full border border-slate-300/80 dark:border-[#2a3942] bg-slate-200/75 dark:bg-[#202c33] text-slate-600 dark:text-[#aebac1] text-[9.5px] font-black">
                        Opcional • Fora do Foco Vendas
                      </span>
                    ) : (
                      rowVal && (
                        <span className={`px-1.5 py-0.5 rounded-full border text-[9.5px] font-black ${getRowBadgeStyle(rowVal.status)}`}>
                          {rowVal.badgeLabel}
                        </span>
                      )
                    )}
                  </div>
                  {row.key === 'saldo_dinheiro' && !isExcluded && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onOpenDrawerDetail();
                      }}
                      className="min-h-[36px] px-2.5 py-1 rounded-lg bg-emerald-500/15 border border-emerald-500/35 text-emerald-700 dark:text-emerald-300 text-[11px] font-black active:scale-95"
                    >
                      Detalhar composição
                    </button>
                  )}
                </div>

                <div
                  className={`text-sm font-black tabular-nums shrink-0 ${
                    isExcluded
                      ? 'text-slate-400 dark:text-[#8696a0]'
                      : Math.abs(diff) <= 1
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : diff < 0
                          ? 'text-rose-600 dark:text-rose-400'
                          : 'text-indigo-600 dark:text-indigo-400'
                  }`}
                >
                  {isExcluded ? '—' : formatSignedDiff(diff)}
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2 pt-1 border-t border-slate-100 dark:border-[#2a3942]/70">
                <div>
                  <div className="text-[10px] font-bold uppercase text-slate-500 dark:text-[#8696a0]">Sistema (PDV)</div>
                  <div className="text-sm font-bold text-slate-800 dark:text-[#e9edef] tabular-nums">
                    {formatCents(row.systemCents)}
                  </div>
                </div>
                <div>
                  <div className="text-[10px] font-bold uppercase text-slate-500 dark:text-[#8696a0] mb-1">Real Apurado</div>
                  {isExcluded ? (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        activateFullCashScope();
                      }}
                      className="min-h-[34px] px-2.5 py-1 rounded-lg border border-emerald-500/35 bg-emerald-500/12 hover:bg-emerald-500 hover:text-white text-emerald-700 dark:text-emerald-300 text-[11px] font-black active:scale-95 transition-all"
                    >
                      Contar Gaveta →
                    </button>
                  ) : isEditable ? (
                    renderEditableRealControl(row, true)
                  ) : (
                    <div className="text-sm font-black text-slate-900 dark:text-white tabular-nums">
                      {formatCents(row.realCents)}
                    </div>
                  )}
                </div>
              </div>

              {(rowVal?.hint || row.sourceNote) && (
                <p className="text-[11px] text-slate-500 dark:text-[#8696a0] leading-snug">
                  {isExcluded ? row.sourceNote || 'Vendas em dinheiro no PDV (fora do foco Conciliar Vendas)' : rowVal?.hint || row.sourceNote}
                </p>
              )}
            </div>
          );
        })}

        <div className="rounded-2xl border border-slate-300 dark:border-[#2a3942] bg-slate-100/90 dark:bg-[#111b21] p-3.5 flex items-center justify-between gap-3">
          <div>
            <div className="text-xs font-black uppercase text-slate-900 dark:text-white">
              {isSalesOnly ? 'TOTAL VENDAS CONCILIADAS' : 'TOTAL GERAL'}
            </div>
            <div className="text-[11px] text-slate-600 dark:text-[#aebac1] tabular-nums">
              PDV {formatCents(result.systemTotalCents)} • Real {formatCents(result.realTotalCents)}
            </div>
          </div>
          <div
            className={`text-base font-black tabular-nums ${
              Math.abs(result.diffTotalCents) <= 100
                ? 'text-emerald-600 dark:text-emerald-400'
                : result.diffTotalCents < 0
                  ? 'text-rose-600 dark:text-rose-400'
                  : 'text-indigo-600 dark:text-indigo-400'
            }`}
          >
            {formatSignedDiff(result.diffTotalCents)}
          </div>
        </div>
      </div>

      {/* 3B. Tabela Desktop/Tablet (>= sm) */}
      <div className="hidden sm:block rounded-2xl border border-slate-200/80 dark:border-[#2a3942] bg-white/80 dark:bg-[#111b21]/75 backdrop-blur-md overflow-hidden shadow-sm">
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="border-b border-slate-200 dark:border-[#2a3942] bg-slate-50/70 dark:bg-[#111b21] text-[10px] uppercase tracking-wider text-slate-500 dark:text-[#8696a0]">
              <th className="py-2.5 px-3 font-black">Descrição &amp; Validação</th>
              <th className="py-2.5 px-3 font-black text-right">Sistema</th>
              <th className="py-2.5 px-3 font-black text-right">Real</th>
              <th className="py-2.5 px-3 font-black text-right">Diferença</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 dark:divide-[#2a3942]/70 text-xs sm:text-sm">
            {visibleRows.map((row: CashMirrorRow) => {
              const diff = Number(row.diffCents || 0);
              const isExcluded = Boolean(row.isExcludedFromScope);
              const isEditable = !row.isAuto && !isExcluded;
              const isSelected = expandedMirrorKey === row.key;
              const rowVal = validation.rowValidations[row.key];

              return (
                <tr
                  key={row.key}
                  onClick={() => onSelectMirrorKey(isSelected ? null : row.key)}
                  title="Clique para abrir a conciliação detalhada e ajustar lançamentos desta categoria"
                  className={`cursor-pointer transition-colors ${
                    isSelected
                      ? 'bg-[#00a884]/10 dark:bg-[#00a884]/12'
                      : isExcluded
                        ? 'bg-slate-50/60 dark:bg-[#111b21]/40 opacity-85 hover:opacity-100'
                        : 'hover:bg-slate-50/80 dark:hover:bg-[#1a262d]/60'
                  }`}
                >
                  <td className="py-2.5 px-3">
                    <div className="font-bold text-slate-800 dark:text-[#e9edef] flex items-center gap-1.5 flex-wrap">
                      <ChevronRight
                        size={14}
                        className={isSelected ? 'text-[#00a884] shrink-0' : 'text-slate-400 shrink-0'}
                      />
                      <span>{row.label}</span>
                      {row.isAuto && (
                        <span className="px-1.5 py-0.5 rounded bg-emerald-500/12 text-emerald-600 dark:text-emerald-400 text-[9.5px] font-bold">
                          AUTO
                        </span>
                      )}
                      {isExcluded ? (
                        <span className="px-2 py-0.5 rounded-full border border-slate-300/80 dark:border-[#2a3942] bg-slate-200/75 dark:bg-[#202c33] text-slate-600 dark:text-[#aebac1] text-[9.5px] font-black whitespace-nowrap">
                          Opcional • Fora do Foco Vendas
                        </span>
                      ) : (
                        rowVal && (
                          <span
                            className={`px-1.5 py-0.5 rounded-full border text-[9.5px] font-black whitespace-nowrap ${getRowBadgeStyle(
                              rowVal.status
                            )}`}
                          >
                            {rowVal.badgeLabel}
                          </span>
                        )
                      )}
                      {row.key === 'saldo_dinheiro' && !isExcluded && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onOpenDrawerDetail();
                          }}
                          className="px-2 py-0.5 rounded-md bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/35 text-emerald-700 dark:text-emerald-300 text-[10px] font-black whitespace-nowrap active:scale-95"
                          title="Abrir detalhamento completo do Saldo em Dinheiro, Vales e Sangrias"
                        >
                          Detalhar composição
                        </button>
                      )}
                    </div>
                    {(row.sourceNote || rowVal?.hint) && (
                      <p className="text-[10.5px] pl-5 text-slate-500 dark:text-[#8696a0] mt-0.5">
                        {isExcluded
                          ? row.sourceNote || 'Vendas em dinheiro no PDV (gaveta física fora do foco Conciliar Vendas)'
                          : row.sourceNote
                            ? `${row.sourceNote}${rowVal?.hint ? ` • ${rowVal.hint}` : ''}`
                            : rowVal?.hint}
                      </p>
                    )}
                  </td>
                  <td className="py-2.5 px-3 text-right font-semibold text-slate-700 dark:text-[#d1d7db] tabular-nums whitespace-nowrap">
                    {formatCents(row.systemCents)}
                  </td>
                  <td className="py-2.5 px-3 text-right font-bold text-slate-900 dark:text-white tabular-nums">
                    {isExcluded ? (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          activateFullCashScope();
                        }}
                        className="px-2.5 py-1 rounded-lg border border-emerald-500/35 bg-emerald-500/12 hover:bg-emerald-500 hover:text-white text-emerald-700 dark:text-emerald-300 text-[10.5px] font-black whitespace-nowrap active:scale-95 transition-all"
                        title="Mudar para Caixa Completo e contar a gaveta física"
                      >
                        Incluir Gaveta →
                      </button>
                    ) : isEditable ? (
                      renderEditableRealControl(row, false)
                    ) : (
                      formatCents(row.realCents)
                    )}
                  </td>
                  <td
                    className={`py-2.5 px-3 text-right font-black tabular-nums whitespace-nowrap ${
                      isExcluded
                        ? 'text-slate-400 dark:text-[#8696a0]'
                        : Math.abs(diff) <= 1
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : diff < 0
                            ? 'text-rose-600 dark:text-rose-400'
                            : 'text-indigo-600 dark:text-indigo-400'
                    }`}
                  >
                    {isExcluded ? '—' : formatSignedDiff(diff)}
                  </td>
                </tr>
              );
            })}
            <tr className="bg-slate-100/90 dark:bg-[#0b141a]/90 font-black text-sm">
              <td className="py-3 px-3 text-slate-900 dark:text-white">
                {isSalesOnly ? 'TOTAL VENDAS CONCILIADAS' : 'TOTAL GERAL'}
              </td>
              <td className="py-3 px-3 text-right text-slate-900 dark:text-white tabular-nums whitespace-nowrap">
                {formatCents(result.systemTotalCents)}
              </td>
              <td className="py-3 px-3 text-right text-emerald-600 dark:text-emerald-400 tabular-nums whitespace-nowrap">
                {formatCents(result.realTotalCents)}
              </td>
              <td
                className={`py-3 px-3 text-right tabular-nums whitespace-nowrap ${
                  Math.abs(result.diffTotalCents) <= 100
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : result.diffTotalCents < 0
                      ? 'text-rose-600 dark:text-rose-400'
                      : 'text-indigo-600 dark:text-indigo-400'
                }`}
              >
                {formatSignedDiff(result.diffTotalCents)}
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      {/* 4. Prova Bancária D+1 C6 Pay -> PAYGO ADMINISTR no OFX */}
      {showPaygoSettlementProof && (
      <div className={`rounded-2xl border p-3 sm:p-3.5 space-y-2 text-xs backdrop-blur-sm ${paygoTheme.box}`}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 flex-wrap">
            <Landmark size={14} className="text-slate-700 dark:text-[#d1d7db] shrink-0" />
            <span className={`px-2 py-0.5 rounded-full text-[10px] font-black uppercase tracking-wide ${paygoTheme.pill}`}>
              {paygoTheme.label}
            </span>
            {validation.paygoSettlementProof.expectedSettlementDate && (
              <span className="text-[10.5px] font-bold text-slate-600 dark:text-[#aebac1]">
                Compensação D+1 útil: {formatDateBr(validation.paygoSettlementProof.expectedSettlementDate)}
              </span>
            )}
          </div>
          {validation.paygoSettlementProof.c6NetCents > 0 && (
            <div className="flex items-center gap-3 text-[11px] font-bold tabular-nums text-slate-700 dark:text-[#e9edef]">
              <span>C6 Líq.: {formatCents(validation.paygoSettlementProof.c6NetCents)}</span>
              {validation.paygoSettlementProof.paygoBankCents !== null && (
                <span className="text-emerald-700 dark:text-emerald-300">
                  PAYGO Banco: {formatCents(validation.paygoSettlementProof.paygoBankCents)}
                </span>
              )}
            </div>
          )}
        </div>

        <p className="text-[11px] text-slate-700 dark:text-[#d1d7db] leading-relaxed">
          <strong className="font-bold">{validation.paygoSettlementProof.title}:</strong>{' '}
          {validation.paygoSettlementProof.detail}
        </p>

        <p className="text-[10.5px] font-medium text-amber-800 dark:text-amber-300/90">
          Obs.: {validation.paygoSettlementProof.redeNote}
        </p>
      </div>
      )}
    </div>
  );
}
