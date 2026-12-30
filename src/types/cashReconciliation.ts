export type CashReconciliationScope = 'sales_only' | 'full_cash';
export type CashReconciliationScopePreference = 'auto' | 'sales_only' | 'full_cash';

export interface CashMirrorRow {
  key: string;
  label: string;
  systemCents: number;
  realCents: number;
  hasRealInput: boolean;
  diffCents: number;
  isAuto: boolean;
  sourceNote: string;
  isExcludedFromScope?: boolean;
}

export interface CashZeroClosureLink {
  timeStr: string;
  secondsOfDay: number;
  operator: string;
  machineName: string;
  formaPagto?: string;
  administradora?: string;
  delaySec?: number;
}

export interface CashOrderItemDetail {
  code?: string;
  product: string;
  displayName: string;
  comboParts?: string[];
  qty: number;
  unitCents: number;
  totalCents: number;
  serviceFeeCents?: number;
  discountCents?: number;
  bonusCents?: number;
  group?: string;
  subGroup?: string;
  origin?: string;
  machineName?: string;
  turn?: string;
  timeStr?: string;
  secondsOfDay?: number;
  waiter?: string;
  operator?: string;
  launchChannelLabel?: string;
  feeRemovalReason?: string;
  feeRemovalDetails?: string;
  feeRemovalOperator?: string;
  discountReason?: string;
  discountDetails?: string;
  discountOperator?: string;
  isZeroPriced?: boolean;
  zeroPriceKind?: 'normally_paid_zeroed' | 'courtesy_or_kitchen_note' | 'unpriced_item';
  referenceUnitCents?: number;
  referencePaidCount?: number;
  referenceSampleOrders?: string[];
  zeroPriceContextNote?: string;
  linkedZeroClosure?: CashZeroClosureLink | null;
}

export interface CashOperationOrderDetail {
  scopeKey: string;
  orderNumber: string;
  module: string;
  origin?: string;
  waiters: string[];
  operators: string[];
  splitCount: number;
  totalPaidCents: number;
  itemsSubtotalCents: number;
  serviceFeeCents: number;
  itemDiscountsCents: number;
  hasFeeRemoval?: boolean;
  hasDiscount?: boolean;
  zeroPricedItemsCount?: number;
  suspiciousZeroItemsCount?: number;
  windowStartSec?: number;
  windowEndSec?: number;
  firstItemTimeStr?: string;
  lastPaymentTimeStr?: string;
  items: CashOrderItemDetail[];
  priorZeroClosureItems?: CashOrderItemDetail[];
}

export interface LearnedBankRoutineEntry {
  bankKey: string;
  bankCode: string;
  bankLabel: string;
  acctLast4?: string;
  seenCount: number;
  lastSeenDate: string;
  enabled: boolean;
}

export interface LearnedReportRoutineEntry {
  fileType: string;
  seenCount: number;
  lastSeenDate: string;
  enabled: boolean;
}

export interface CompanyCashRoutineProfile {
  version: number;
  updatedAt: string;
  banks: Record<string, LearnedBankRoutineEntry>;
  reports: Record<string, LearnedReportRoutineEntry>;
  utcCutoffTerminals?: string[];
  reconciliationScope?: CashReconciliationScopePreference;
}

export interface CashReportSpecStatus {
  fileType: string;
  label: string;
  shortLabel: string;
  priority: 'essential' | 'detail' | 'audit';
  hint: string;
  present: boolean;
  acceptedTypes?: string[];
  bankKey?: string;
  bankCode?: string;
  bankLabel?: string;
  acctLast4?: string;
  isLearnedBank?: boolean;
  isHabitual?: boolean;
  seenCount?: number;
  lastSeenDate?: string;
  enabled?: boolean;
  isOptionalAvailable?: boolean;
}

export interface CashReportCompleteness {
  totalExpected: number;
  totalPresent: number;
  percent: number;
  isComplete: boolean;
  warnings: string[];
  hasLearnedRoutine?: boolean;
  habitualExpectedCount?: number;
  habitualPresentCount?: number;
  habitualMissingCount?: number;
  learnedBanks?: LearnedBankRoutineEntry[];
  optionalAvailableItems?: CashReportSpecStatus[];
  activeChannels?: {
    hasOfx: boolean;
    hasRede: boolean;
    hasC6Pay: boolean;
    expectsOfx: boolean;
    expectsRede: boolean;
    expectsC6Pay: boolean;
    expectsCaixaCego: boolean;
    expectsMovCaixaTxt: boolean;
  };
  system: {
    totalExpected: number;
    presentCount: number;
    items: CashReportSpecStatus[];
    present: CashReportSpecStatus[];
    missing: CashReportSpecStatus[];
  };
  bank: {
    totalExpected: number;
    presentCount: number;
    items: CashReportSpecStatus[];
    present: CashReportSpecStatus[];
    missing: CashReportSpecStatus[];
  };
}

export interface CashAuditInsights {
  totalSoldItemsCount: number;
  complementsCents: number;
  internalConsumptionCostCents: number;
  cancelledDetails: Array<{
    code?: string;
    product: string;
    displayName?: string;
    comboParts?: string[];
    qty: number;
    unitCents?: number;
    totalCents: number;
    table: string;
    module?: string;
    origin?: string;
    dateStr?: string;
    timeStr?: string;
    secondsOfDay?: number;
    periodKey?: string;
    periodLabel?: string;
    waiter?: string;
    operator?: string;
    launchedBy?: string;
    cancelledBy?: string;
    cancelChannel?: 'app_garcom' | 'terminal_caixa' | 'pdv';
    cancelChannelLabel?: string;
    machineName?: string;
    turn?: string;
    reason?: string;
    reasonDetails?: string;
    effectiveReason?: string;
    cleanDetails?: string;
    group?: string;
    rawGroup?: string;
    subGroup?: string;
    categoryLabel?: string;
  }>;
  discountDetails: Array<{
    source: string;
    orderNumber: string;
    module?: string;
    timeStr?: string;
    amountCents: number;
    reason?: string;
    details?: string;
    employee?: string;
    isPhantomFeeRemoval?: boolean;
  }>;
  discountsRepresentFeeRemovalsOnly?: boolean;
  phantomDiscountCents?: number;
  effectiveProductDiscountsCents?: number;
  feeRemovals: Array<{
    orderNumber: string;
    module?: string;
    origin?: string;
    machineName?: string;
    product: string;
    totalCents: number;
    timeStr?: string;
    secondsOfDay?: number;
    waiter?: string;
    reason?: string;
    details?: string;
    operator?: string;
    removalCategory?: 'internal_staff' | 'pending_staff' | 'operational_adjustment' | 'customer_delay';
    removalCategoryLabel?: string;
    isOperationalOrInternal?: boolean;
  }>;
  reopenedTables: Array<{
    rawText: string;
    table?: string;
    orderNumber?: string;
    module?: string;
    tableLabel?: string;
    actionTitle?: string;
    eventTag?: string;
    eventDetail?: string;
    auditHint?: string;
  }>;
  zeroPdvReceipts: Array<{
    rawText: string;
    table?: string;
    module?: string;
    timeStr?: string;
    operatorName?: string;
    terminal?: string;
    isOperationalNoteOnly?: boolean;
    matchedProducts?: string[];
  }>;
  suspiciousZeroReceiptsCount?: number;
  criticalAlerts?: {
    blankOperatorBatches: Array<{
      terminal: string;
      count: number;
      totalCents: number;
      severity: 'alta' | 'media';
      examples: Array<{ orderNumber: string; module: string; amountCents: number; timeStr: string; payment: string }>;
    }>;
    rapidPdvDuplicates: Array<{
      scopeKey: string;
      duplicateKey: string;
      orderNumber: string;
      module: string;
      amountCents: number;
      gapSeconds: number;
      timeA: string;
      timeB: string;
      operatorA: string;
      operatorB: string;
      terminalA: string;
      paymentA: string;
    }>;
    manualAdjustmentItems: Array<{
      orderNumber: string;
      module: string;
      product: string;
      totalCents: number;
      operator: string;
      waiter: string;
      machineName: string;
      timeStr: string;
    }>;
    changeAnomalies: Array<{
      orderNumber: string;
      module: string;
      amountCents: number;
      receivedCents: number | null;
      changeCents: number;
      timeStr: string;
      operator: string;
      terminal: string;
      severity: 'alta' | 'atencao';
      reason: string;
    }>;
    reopenedTablesCount: number;
    feeRemovalsCustomerCount: number;
    feeRemovalsInternalCount: number;
    suspiciousZeroReceiptsCount: number;
    totalCount: number;
  };
  topProducts: Array<{ name: string; qty: number; totalCents: number; category?: string }>;
  byWaiter: Array<{
    name: string;
    itemsCount: number;
    totalCents: number;
    feeRemovalsCount: number;
    serviceFeeCents?: number;
    bonusCents?: number;
    itemDiscountsCents?: number;
  }>;
  byModule: Array<{ module: string; itemsCount: number; totalCents: number }>;
  bySubGroup: Array<{ name: string; qty: number; totalCents: number }>;
}

export interface CashReconciliationItem {
  id: string;
  side: 'system' | 'real' | 'audit';
  source: string;
  category: string;
  subCategory: string;
  amountCents: number;
  netAmountCents?: number;
  feeCents?: number;
  dateStr: string;
  timeStr: string;
  secondsOfDay: number;
  referenceCode: string;
  description: string;
  terminalName: string;
  operatorName: string;
  matchStatus?: string;
  isManualIgnore?: boolean;
  linkedOfxId?: string;
  matchReason?: string;
  metadata?: {
    recebidoEmBranco?: boolean;
    changeCents?: number;
    debtorName?: string;
    debtorCandidates?: string[];
    debtorMatchType?: 'exact_amount' | 'ambiguous_same_amount';
    orderDetail?: CashOperationOrderDetail;
    operationalAlerts?: Array<{
      code: 'reopened_table' | 'rapid_duplicate' | 'zero_receipt_on_table';
      severity: 'warning' | 'info';
      label: string;
      detail: string;
    }>;
    [key: string]: unknown;
  };
}

export interface CashSuggestion {
  id: string;
  reasonType:
    | 'swapped_method'
    | 'pos_pix_as_card'
    | 'service_fee_removed'
    | 'split_1_to_n'
    | 'grouped_n_to_1'
    | 'small_diff'
    | 'high_similarity'
    | 'cash_to_pending'
    | 'surplus_to_cash'
    | 'cash_similarity'
    | 'next_day_bank_delay';
  reasonText: string;
  amountCents: number;
  diffCents?: number;
  similarityPct?: number;
  suggestedTargetCategory?: 'dinheiro' | 'cartao' | 'pix' | 'pendente';
  drawerTargetCents?: number;
  isDelivery?: boolean;
  overnightMeta?: {
    bankDateStr: string;
    bankTimeStr: string;
    targetDateStr: string;
    businessOpenTimeStr: string;
    matchKindLabel: string;
  };
  systemIds: string[];
  realIds: string[];
  systemItems: CashReconciliationItem[];
  realItems: CashReconciliationItem[];
}

export interface CashMatchedPair {
  id: string;
  matchType: 'matched_exact' | 'matched_manual';
  reasonType: string;
  reasonText: string;
  systemItems: CashReconciliationItem[];
  realItems: CashReconciliationItem[];
  amountCents: number;
  diffCents?: number;
  note?: string;
}

export interface CashManualCashAdjustment {
  id: string;
  direction: 'outflow' | 'inflow';
  description: string;
  amountCents: number;
  operator?: string;
  createdAt?: string;
}

export interface CashDrawerDiagnosisReason {
  code?: string;
  title?: string;
  detail?: string;
}

export interface NormalizedCashDrawerDiagnosisReason {
  code: string;
  title: string;
  detail: string;
}

export interface CashDrawerDiagnosis {
  isSystemNegative: boolean;
  isExpectedAfterSangriaNegative: boolean;
  isTxtSaldoNegative: boolean;
  missingInitialFund: boolean;
  fundoAppliedViaOverride: boolean;
  baseFundoManhaCents: number;
  fundoManhaAppliedCents: number;
  txtFundoCaixaCents: number | null;
  suprimentoCegoCents: number | null;
  systemSaldoCents: number;
  expectedAfterSangriaCents: number;
  txtSaldoDinheiroCents: number | null;
  cegoDinheiroSistemaCents: number | null;
  cegoSaldoFinalCents: number | null;
  previousSession?: {
    id?: string;
    referenceDate: string;
    operatorName?: string;
    cashSangriaCents: number;
    fundoNoiteCents?: number;
    simulatedFundoCents?: number;
    simulatedSystemSaldoCents?: number;
    simulatedSystemCents?: number;
    simulatedDiffCents: number | null;
  } | null;
  reasons: Array<string | CashDrawerDiagnosisReason>;
}

export interface CashDrawerSummary {
  baseFundoManhaCents?: number;
  fundoManhaCents?: number;
  vendaDinheiroCents?: number;
  fundoNoiteCents?: number;
  outrasEntradasCents?: number;
  sangriaCents?: number;
  sangriaIntermediariaCents?: number;
  sangriaTotalTxtCents?: number;
  relConfSaidasPagamentosCents?: number | null;
  relConfIncludesIntermediateSangria?: boolean;
  saidasPagamentosCents?: number;
  outrasSaidasCents?: number;
  expectedTotalCents?: number;
  expectedAfterSangriaCents?: number;
  adjustedCashExpectedCents?: number;
  countedCents?: number | null;
  swappedToDigitalCents?: number;
  manualOutflowsCents?: number;
  manualInflowsCents?: number;
  manualCashAdjustments?: CashManualCashAdjustment[];
  caixaCegoDinheiro?: {
    method: string;
    sistemaCents: number;
    informadoCents: number;
    diffCents: number;
  } | null;
  caixaCegoSangria?: {
    method: string;
    sistemaCents: number;
    informadoCents: number;
    diffCents: number;
  } | null;
  rawSaidasPagamentosCents?: number;
  rawSangriaIntermediariaCents?: number;
  reversedOutflowsCents?: number;
  reversedSangriaIntermediariaCents?: number;
  saidasDetalhadas?: Array<{
    label: string;
    amountCents: number;
    effectiveAmountCents?: number;
    reversedCents?: number;
    isSangria: boolean;
    kind?: 'pagamento_vale' | 'sangria_intermediaria' | 'sangria_fechamento' | 'justificativa';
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
  }>;
  drawerDiagnosis?: CashDrawerDiagnosis | null;
}

export interface CashFinancialMetrics {
  totalMdrFeeCents?: number;
  totalNetDigitalCents?: number;
  cancelledCount?: number;
  cancelledCents?: number;
  cancelledItems?: Array<{ table: string; item: string; qty: number }>;
  internalConsumptionCents?: number;
  internalConsumptionCostCents?: number;
  discountsCents?: number;
  effectiveProductDiscountsCents?: number;
  discountsRepresentFeeRemovalsOnly?: boolean;
  phantomDiscountCents?: number;
  deliveryFeeCents?: number;
  serviceFeeCents?: number;
  fiscalCouponsCount?: number;
  fiscalCouponsCents?: number;
  grossBillingCents?: number;
  netBillingCents?: number;
  supplierPaymentsCents?: number;
  shiftStartTime?: string;
  shiftEndTime?: string;
  pendingDebtors?: Array<{ debtor: string; amountCents: number }>;
  guestCount?: number;
  averageTicketCents?: number;
  mesaAverageTicketPerGuestCents?: number;
  overallAverageTicketPerGuestCents?: number;
  receivedPendingPayments?: Array<{ debtor: string; method?: string; amountCents: number }>;
  receivedPendingTotalCents?: number;
  blindControlDiffs?: Array<{ method: string; sistemaCents: number; informadoCents: number; diffCents: number }>;
  pixComposition?: {
    regularPixCents: number;
    pagoOnlinePixCents: number;
    pagtoNpPixCents: number;
    totalPdvPixCents: number;
    relConfPagoOnlineCents: number | null;
    pagoOnlineEmbeddedInPix: boolean;
  };
  pixBreakdown?: {
    ofxCents: number;
    ofxByBank: Array<{ bankKey: string; bankLabel: string; amountCents: number; count: number }>;
    redePixCents: number;
    c6PayPostCutoffCents: number;
    deduplicatedC6PayCents: number;
  };
  cardBreakdown?: {
    redeCardCents: number;
    c6PayCardCents: number;
  };
}

export interface CashValidationWarning {
  code:
    | 'multi_day_filtered'
    | 'wrong_day_real_file'
    | 'zero_value_date_file'
    | 'summary_acquirer_file'
    | 'missing_routine_report'
    | 'wrong_day_system_file'
    | 'pending_totals_mismatch'
    | 'pending_totals_adjusted'
    | 'cash_drawer_cross_mismatch'
    | 'digital_system_cross_mismatch'
    | 'multi_day_no_anchor'
    | 'missing_card_acquirers'
    | 'cash_drawer_txt_hint'
    | 'cash_drawer_uninformed'
    | 'pending_unconfirmed'
    | 'summary_file_warning'
    | 'duplicate_file_ignored'
    | 'overlapping_transactions_ignored'
    | 'bank_system_surplus_anomaly'
    | 'cash_drawer_negative_balance'
    | 'blind_close_control_diff'
    | 'pago_online_embedded_in_pix'
    | 'overnight_bank_delay_detected'
    | 'ofx_truncated_before_closing';
  severity: 'info' | 'warning' | 'error';
  title: string;
  message: string;
}

export interface CashDuplicateFileInfo {
  fileName: string;
  fileType: string;
  duplicateOfFileName: string;
  rowsCount: number;
  amountCents: number;
  reason: string;
}

export interface CashQuarantinedSystemFile {
  fileName: string;
  fileType: string;
  periodStart: string;
  periodEnd: string;
  periodBr: string;
  pendingCents: number;
  pendingCount: number;
  sangriaCents: number;
}

export interface CashCrossReportIntegrityChecks {
  pdvPendentesCents: number | null;
  relConfPendentesCents: number | null;
  caixaCegoPendentesCents: number | null;
  txtPendentesCents: number | null;
  txtDebtorsSumCents: number | null;
  txtDebtorsCount: number;
  pendentesMatchAcrossReports: boolean;
}

export interface CashSourcePeriodStat {
  fileName: string;
  fileType: string;
  periodStart: string;
  periodEnd: string;
  originalPeriodStart?: string;
  originalPeriodEnd?: string;
  originalTotalRows?: number;
  isSummaryReport?: boolean;
  totalRows: number;
  keptRows: number;
  keptValidCount?: number;
  keptAmountCents?: number;
  keptNonZeroOtherCount?: number;
  ignoredRows: number;
  ignoredPixCount: number;
  ignoredPixCents: number;
  ignoredCardCount: number;
  ignoredCardCents: number;
  ignoredOtherCount: number;
  duplicateTransactionsCount?: number;
  duplicateTransactionsCents?: number;
}

export interface CashPeriodDateBreakdown {
  dateStr: string;
  count: number;
  pixCount: number;
  pixCents: number;
  cardCount: number;
  cardCents: number;
  otherCount: number;
}

export interface CashPeriodDiagnostics {
  targetStartDate: string;
  targetEndDate: string;
  hasSystemPeriodAnchor: boolean;
  anchorSourceType: string;
  totalOutOfPeriodCount: number;
  outOfPeriodPixCount: number;
  outOfPeriodPixCents: number;
  outOfPeriodCardCount: number;
  outOfPeriodCardCents: number;
  outOfPeriodOtherCount: number;
  datesBreakdown: CashPeriodDateBreakdown[];
  sourcePeriodStats: CashSourcePeriodStat[];
  quarantinedSystemFiles?: CashQuarantinedSystemFile[];
  duplicateFiles?: CashDuplicateFileInfo[];
  overlappingIgnoredCount?: number;
  overlappingIgnoredCents?: number;
  integrityChecks?: CashCrossReportIntegrityChecks;
  validationWarnings: CashValidationWarning[];
}

export interface CashForcedBalancedInput {
  enabled: boolean;
  reason?: string;
  forcedAt?: string;
  forcedBy?: string;
  rawHealthScoreBeforeForce?: number;
  rawDiffCents?: number;
}

export interface CashHealthBreakdown {
  rawHealthScore: number;
  diffPenaltyPts: number;
  structuralSugCount: number;
  structuralSugPenaltyPts: number;
  smallDiffSugCount: number;
  smallDiffSugPenaltyPts: number;
  missingCount: number;
  missingPenaltyPts: number;
  extraCount: number;
  extraPenaltyPts: number;
  absFocusDiffCents: number;
  baseVolumeCents: number;
  totalPenaltyPts: number;
}

export interface CashReconciliationResult {
  referenceDate: string;
  periodEnd?: string;
  storeName?: string;
  operatorName?: string;
  status: 'balanced' | 'attention' | 'shortage' | 'surplus';
  healthScore: number;
  rawHealthScore?: number;
  isForcedBalanced?: boolean;
  forcedBalanced?: CashForcedBalancedInput | null;
  healthBreakdown?: CashHealthBreakdown;
  systemTotalCents: number;
  realTotalCents: number;
  diffTotalCents: number;
  digitalDiffCents?: number;
  reconciliationScope?: CashReconciliationScope;
  reconciliationScopeSource?: 'manual' | 'routine' | 'auto';
  salesSystemTotalCents?: number;
  salesRealTotalCents?: number;
  salesDiffCents?: number;
  cashDrawerPhysicalSystemCents?: number;
  posPixMatchedToCardCents?: number;
  posPixMatchedToCardCount?: number;
  mirrorRows: CashMirrorRow[];
  cashDrawerSummary: CashDrawerSummary;
  systemItems?: CashReconciliationItem[];
  realItems?: CashReconciliationItem[];
  activeRealItems?: CashReconciliationItem[];
  matchedPairs?: CashMatchedPair[];
  suggestions?: CashSuggestion[];
  missingInBank?: CashReconciliationItem[];
  extraInBank?: CashReconciliationItem[];
  outOfPeriodItems?: Array<CashReconciliationItem & { sourceFileName?: string }>;
  nonPdvItems?: CashReconciliationItem[];
  notAuthorizedItems?: CashReconciliationItem[];
  deduplicatedItems?: CashReconciliationItem[];
  debitAuditItems?: CashReconciliationItem[];
  crossDayDeductedByCat?: { pix: number; cartao: number };
  detectedUtcCutoffTerminals?: string[];
  financialMetrics: CashFinancialMetrics;
  reportCompleteness?: CashReportCompleteness;
  periodDiagnostics?: CashPeriodDiagnostics;
  auditInsights?: CashAuditInsights;
}

export interface SavedCashFilePassword {
  pattern: string;
  key: string;
  label: string;
  password: string;
  ruleId?: string;
  fileType?: string;
  updatedAt?: string;
}

export interface ParsedCashFileResult {
  fileName: string;
  fileType: string;
  status: 'ok' | 'password_required' | 'error';
  errorMessage?: string;
  periodStart: string;
  periodEnd: string;
  warnings: string[];
  rows: unknown[];
  summary: Record<string, unknown>;
  diagnostics?: Record<string, unknown>;
  fileSizeBytes?: number;
  sourceFileId?: string;
}

export type CashOutflowResolutionAction =
  | 'ignore_operational_error'
  | 'paid_via_bank'
  | 'partial_reversal'
  | 'duplicate_entry';

export interface CashOutflowResolution {
  action: CashOutflowResolutionAction;
  reversedCents: number;
  originalAmountCents: number;
  reason?: string;
  linkedOfxDebitId?: string;
  linkedOfxDescription?: string;
  resolvedAt?: string;
}

export interface CashManualInputs {
  cashCountedCents?: number | null;
  fundoManhaOverrideCents?: number | null;
  sangriaOverrideCents?: number | null;
  fundoNoiteOverrideCents?: number | null;
  outrasEntradasOverrideCents?: number | null;
  saidasPagamentosOverrideCents?: number | null;
  outrasSaidasOverrideCents?: number | null;
  manualCashAdjustments?: CashManualCashAdjustment[];
  cashDrawerZeroConfirmed?: boolean;
  cashCountedTouched?: boolean;
  reconciliationScope?: CashReconciliationScope | null;
  pendentesTouched?: boolean;
  pendentesAutoSynced?: boolean;
  outflowNotesByKey?: Record<string, string>;
  outflowResolutionsByKey?: Record<string, CashOutflowResolution>;
  verifiedPendingIds?: string[];
  forcedBalanced?: CashForcedBalancedInput | null;
  notes?: string;
  shiftLabel?: string;
  categoryRealOverrides?: Record<string, number>;
}

export interface CashResolutionAction {
  action:
    | 'confirm_suggestion'
    | 'reject_suggestion'
    | 'manual_link'
    | 'ignore_item'
    | 'reclassify_system'
    | 'partial_agenda_deduction';
  suggestionId?: string;
  systemIds?: string[];
  realIds?: string[];
  targetCategory?: 'dinheiro' | 'cartao' | 'pix' | 'pendente';
  deductAmountCents?: number;
  agendaItemId?: string;
  note?: string;
}

export interface CashAiAnalysis {
  summary: string;
  hypotheses: Array<{
    title: string;
    systemItemIds: string[];
    realItemIds: string[];
    confidence: 'alta' | 'media' | 'baixa';
    explanation: string;
  }>;
  fileDiagnoses: Array<{ fileName: string; issue: string; fixGuidance: string }>;
  formulaSuggestions: Array<{
    ruleType: 'normalize_admin' | 'ignore_ofx_memo' | 'engine_setting';
    pattern: string;
    targetValue: string;
    reason: string;
  }>;
}

export type CashAgendaItemKind = 'payment_awaiting' | 'missing_receipt';
export type CashAgendaItemStatus = 'waiting' | 'resolved' | 'cancelled';

export interface CashAgendaAttachment {
  id: string;
  fileName: string;
  mimeType: string;
  dataUrl: string;
  uploadedAt: string;
}

export interface CashAgendaHistoryLog {
  id: string;
  at: string;
  action: 'created' | 'contacted' | 'rescheduled' | 'resolved' | 'reopened' | 'note';
  text: string;
  author?: string;
}

export interface CashPendingAgendaItem {
  id: string;
  tenantId: string;
  kind: CashAgendaItemKind;
  status: CashAgendaItemStatus;
  amountCents: number;
  originDate: string;
  dueDate: string;
  title: string;
  description: string;
  customerOrSupplier: string;
  contactPhone?: string;
  operatorName?: string;
  sourceSessionId?: string | null;
  sourceItemId?: string | null;
  sourceCategory?: string;
  attachments?: CashAgendaAttachment[];
  history?: CashAgendaHistoryLog[];
  resolvedAt?: string | null;
  resolvedDate?: string | null;
  resolvedMethod?: 'pix' | 'cartao' | 'dinheiro' | 'transferencia' | 'nota_fiscal' | 'outros';
  resolvedSessionId?: string | null;
  resolvedBankItemId?: string | null;
  resolvedBankItemIds?: string[];
  resolvedReceiptNumber?: string;
  resolvedNotes?: string;
  createdAt: string;
  updatedAt: string;
}

export interface CashFiscalHealthSummary {
  hasFiscalData: boolean;
  status: 'ok' | 'attention' | 'critical' | 'unavailable';
  couponsCount: number;
  couponsCents: number;
  salesBaseCents: number;
  digitalMandatoryCents: number;
  fiscalCoveragePct: number;
  unissuedEstimateCents: number;
  digitalExposureCents: number;
  avgCouponCents: number;
  headline: string;
}

export interface CashWaterfallStep {
  key: string;
  label: string;
  amountCents: number;
  kind: 'base' | 'pre_loss' | 'subtotal' | 'cost' | 'result';
}

export interface CashWaterfallSummary {
  potentialGrossCents: number;
  receiptsTotalCents: number;
  discountsCents: number;
  discountsRepresentFeeRemovalsOnly?: boolean;
  phantomDiscountCents?: number;
  cancelledCents: number;
  mdrFeeCents: number;
  internalConsumptionCents: number;
  internalConsumptionCostCents: number;
  effectiveInternalCostCents: number;
  hasRealCmvCost: boolean;
  supplierOutflowsCents: number;
  serviceFeeCents: number;
  deliveryFeeCents: number;
  netOperationalCashCents: number;
  netMarginPct: number;
  leakageCents: number;
  leakagePct: number;
  steps: CashWaterfallStep[];
}

export interface CashAbcMenuItem {
  name: string;
  qty: number;
  totalCents: number;
  category?: string;
  sharePct: number;
  cumulativePct: number;
  abcClass: 'A' | 'B' | 'C';
}

export interface CashEmployeeRiskMetric {
  key: string;
  name: string;
  isUnknown: boolean;
  roles: string[];
  itemsCount: number;
  ordersCount: number;
  waiterSalesCents: number;
  operatorSalesCents: number;
  salesBaseCents: number;
  serviceFeeCents: number;
  bonusCents: number;
  totalCommissionAndBonusCents: number;
  cancelsCount: number;
  cancelsCents: number;
  cancelRatePct: number;
  feeRemovalsCount: number;
  feeRemovalBaseCents: number;
  feeRemovalsInternalCount?: number;
  feeRemovalsInternalBaseCents?: number;
  feeRemovalsCustomerCount?: number;
  feeRemovalCustomerBaseCents?: number;
  estimatedLostFeeCents: number;
  officialCommissionCents?: number | null;
  feeRemovalRatePct: number;
  discountsCount: number;
  discountsCents: number;
  discountRatePct: number;
  zeroReceiptsCount: number;
  blankReceiptsCount: number;
  lateNightEventsCount: number;
  riskScore: number;
  riskLevel: 'normal' | 'atencao' | 'critico' | 'info';
  riskFlags: string[];
}

export interface CashTerminalAuditMetric {
  key: string;
  name: string;
  isUnknown: boolean;
  deviceRole?: string;
  ordersCount: number;
  salesCents: number;
  cancelsCount: number;
  cancelsCents: number;
  blankReceiptsCount: number;
  blankOperatorCount?: number;
  blankOperatorCents?: number;
  zeroReceiptsCount: number;
  atypicalChangeCount: number;
  changeTotalCents: number;
  paymentMix?: {
    pixCents: number;
    creditoCents: number;
    debitoCents: number;
    dinheiroCents: number;
    pendenteCents: number;
    outrosCents: number;
  };
}

export interface CashComboBucketItem {
  name: string;
  qty: number;
  sharePct: number;
}

export interface CashComboIntelligenceSummary {
  totalCombosQty: number;
  totalCombosCents: number;
  hasGenericGroupWarning: boolean;
  burgers: CashComboBucketItem[];
  sides: CashComboBucketItem[];
  drinks: CashComboBucketItem[];
  sauces: CashComboBucketItem[];
  doneness: CashComboBucketItem[];
  extras: CashComboBucketItem[];
}

export interface CashRealChannelStat {
  channel: string;
  label: string;
  isSelfService: boolean;
  isDigital: boolean;
  totalCents: number;
  ordersCount: number;
  sharePct: number;
  avgTicketCents: number;
}

export interface CashStaffAccountLedger {
  pendingDebtors: Array<{ key: string; name: string; amountCents: number; occurrencesCount: number; isLikelyStaff: boolean }>;
  receivedPendingPayments: Array<{ key: string; name: string; method?: string; amountCents: number; occurrencesCount: number }>;
  vales: Array<{ key: string; name: string; amountCents: number; count: number }>;
  totalPendingCents: number;
  staffPendingCents: number;
  customerPendingCents: number;
  internalPendingSharePct: number;
  receivedPendingTotalCents: number;
  netPendingVariationCents: number;
  internalConsumptionCents: number;
  internalConsumptionCostCents: number;
  staffValesCents: number;
  totalStaffBenefitAndAdvanceCents: number;
}

export interface CashHourBucket {
  hour: number;
  hourLabel: string;
  salesCents: number;
  ordersCount: number;
  itemsCount: number;
  avgTicketCents: number;
  cancelledCount: number;
  cancelledCents: number;
  discountsCount: number;
  discountsCents: number;
  feeRemovalsCount: number;
  intensityPct: number;
}

export interface CashOutflowCategoryStat {
  key: string;
  label: string;
  count: number;
  totalCents: number;
  sharePct: number;
}

export interface CashSessionOwnerIntelligence {
  fiscalHealth: CashFiscalHealthSummary;
  cashWaterfall: CashWaterfallSummary;
  staffAccountLedger?: CashStaffAccountLedger;
  outflowsInsights: {
    totalOperationalOutflowsCents: number;
    totalSangriaOutflowsCents: number;
    byCategory: CashOutflowCategoryStat[];
    topOutflows: Array<{
      name: string;
      categoryKey: string;
      categoryLabel: string;
      count: number;
      totalCents: number;
    }>;
  };
  menuEngineering: {
    totalItemsSoldCount: number;
    itemsTotalRevenueCents: number;
    complementsCents: number;
    complementsSharePct: number;
    complementsByModule: Array<{ module: string; totalCents: number; count: number }>;
    complementsByWaiter: Array<{ name: string; totalCents: number; count: number }>;
    subGroups: CashAbcMenuItem[];
    topProducts: CashAbcMenuItem[];
    channels: Array<{
      module: string;
      itemsCount: number;
      totalCents: number;
      ordersCount: number;
      sharePct: number;
      avgTicketCents: number;
    }>;
    realChannels?: CashRealChannelStat[];
    selfServiceSharePct?: number;
    digitalChannelSharePct?: number;
    hasGenericGroupWarning?: boolean;
    comboIntelligence?: CashComboIntelligenceSummary;
  };
  hourlyHeatmap: {
    hours: CashHourBucket[];
    activeHoursCount: number;
    peakHour: CashHourBucket | null;
    lateNightCancelsCount: number;
    lateNightCancelsCents: number;
    byTurn: Array<{
      turn: string;
      ordersCount: number;
      itemsCount: number;
      salesCents: number;
      cancelsCount: number;
      cancelsCents: number;
      discountsCents: number;
    }>;
  };
  fraudRadar: {
    employees: CashEmployeeRiskMetric[];
    terminals: CashTerminalAuditMetric[];
    criticalCount: number;
    attentionCount: number;
    totalEstimatedLostFeeCents: number;
    reopenedTablesCount: number;
    zeroPdvReceiptsCount: number;
    criticalAlerts?: CashAuditInsights['criticalAlerts'] | null;
  };
}

export interface CashMultiSessionBiData {
  periodKey: string;
  minDate: string;
  maxDate: string;
  anchorDate: string;
  availableShifts: string[];
  totals: {
    sessionsCount: number;
    distinctDaysCount: number;
    balancedCount: number;
    totalSystemCents: number;
    totalRealCents: number;
    totalDiffCents: number;
    totalMdrFeeCents: number;
    totalNetDigitalCents: number;
    totalCancelledCents: number;
    totalCancelledCount: number;
    totalDiscountsCents: number;
    totalInternalConsumptionCents: number;
    totalInternalConsumptionCostCents: number;
    totalDeliveryFeeCents: number;
    totalServiceFeeCents: number;
    totalEstimatedLostServiceFeeCents: number;
    totalBonusCents: number;
    totalItemServiceFeeCents: number;
    totalComplementsCents: number;
    totalGuestCount: number;
    avgTicketPerGuestCents: number;
    totalSangriaCents: number;
    totalCashCountedCents: number;
    totalOperationalOutflowsCents: number;
  };
  fiscalHealth: CashFiscalHealthSummary;
  cashWaterfall: CashWaterfallSummary;
  staffAccountLedger?: CashStaffAccountLedger;
  acquirerSavings: {
    hasMultipleSources: boolean;
    sources: Array<{
      source: string;
      label: string;
      count: number;
      grossCents: number;
      feeCents: number;
      netCents: number;
      effectiveRatePct: number;
      creditRatePct: number | null;
      debitRatePct: number | null;
    }>;
    cheapestSource: { label: string; effectiveRatePct: number } | null;
    mostExpensiveSource: { label: string; effectiveRatePct: number } | null;
    rateSpreadPctPoints: number;
    periodSavingsCents: number;
    projectedMonthlySavingsCents: number;
    projectedAnnualSavingsCents: number;
    recommendations: string[];
  };
  menuEngineering: {
    itemsTotalRevenueCents: number;
    complementsCents: number;
    complementsSharePct: number;
    complementsByModule: Array<{ module: string; totalCents: number; count: number }>;
    complementsByWaiter: Array<{ name: string; totalCents: number; count: number }>;
    subGroups: CashAbcMenuItem[];
    topProducts: CashAbcMenuItem[];
    channels: Array<{
      module: string;
      itemsCount: number;
      totalCents: number;
      ordersCount: number;
      sharePct: number;
      avgTicketCents: number;
    }>;
    realChannels?: CashRealChannelStat[];
    selfServiceSharePct?: number;
    digitalChannelSharePct?: number;
    hasGenericGroupWarning?: boolean;
    comboIntelligence?: CashComboIntelligenceSummary;
  };
  fraudRadar: {
    employees: CashEmployeeRiskMetric[];
    terminals: CashTerminalAuditMetric[];
    criticalCount: number;
    attentionCount: number;
    totalEstimatedLostFeeCents: number;
    reopenedTablesCount: number;
    zeroPdvReceiptsCount: number;
    criticalAlerts?: CashAuditInsights['criticalAlerts'] | null;
  };
  heatmap: {
    hours: CashHourBucket[];
    peakHour: CashHourBucket | null;
    weekdays: Array<{
      dayIdx: number;
      label: string;
      salesCents: number;
      ordersCount: number;
      cancelledCount: number;
      cancelledCents: number;
      sessionsCount: number;
      intensityPct: number;
    }>;
    bestWeekday: { dayIdx: number; label: string; salesCents: number } | null;
    cells: Record<
      string,
      {
        dayIdx: number;
        hour: number;
        salesCents: number;
        ordersCount: number;
        cancelledCount: number;
        cancelledCents: number;
      }
    >;
    maxCellSalesCents: number;
  };
  outflows: {
    totalOperationalOutflowsCents: number;
    byCategory: CashOutflowCategoryStat[];
    topOutflows: Array<{
      name: string;
      categoryKey: string;
      categoryLabel: string;
      count: number;
      totalCents: number;
    }>;
  };
  recurringDebtors: Array<{
    key: string;
    name: string;
    occurrencesCount: number;
    totalCents: number;
    avgCents: number;
    maxCents: number;
    dates: string[];
    lastSeenDate: string;
  }>;
}

export function formatCents(cents: number | null | undefined): string {
  const value = Number(cents || 0) / 100;
  return value.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

export function normalizeDrawerDiagnosisReason(
  reason: string | CashDrawerDiagnosisReason | null | undefined
): NormalizedCashDrawerDiagnosisReason {
  if (typeof reason === 'string') {
    return {
      code: '',
      title: reason.trim(),
      detail: ''
    };
  }
  if (reason && typeof reason === 'object') {
    const rec = reason as Record<string, unknown>;
    return {
      code: String(rec.code ?? '').trim(),
      title: String(rec.title ?? rec.label ?? rec.message ?? '').trim(),
      detail: String(rec.detail ?? rec.description ?? '').trim()
    };
  }
  return { code: '', title: '', detail: '' };
}

export function formatDrawerDiagnosisReason(
  reason: string | CashDrawerDiagnosisReason | null | undefined,
  fallback = ''
): string {
  const { title, detail } = normalizeDrawerDiagnosisReason(reason);
  if (title && detail) return `${title} — ${detail}`;
  if (title) return title;
  if (detail) return detail;
  return String(fallback || '');
}

export function getPrimaryDrawerDiagnosisText(
  reasons: ReadonlyArray<string | CashDrawerDiagnosisReason | null | undefined> | null | undefined,
  fallback = ''
): string {
  if (Array.isArray(reasons)) {
    for (const r of reasons) {
      const text = formatDrawerDiagnosisReason(r, '');
      if (text) return text;
    }
  }
  return String(fallback || '');
}
