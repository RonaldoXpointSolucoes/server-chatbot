import { ParsedCashFileResult } from './cashReconciliation';

export interface SessionSettlementSnapshot {
  sessionId: string;
  referenceDate: string;
  shiftLabel: string;
  storeName?: string;
  operatorName?: string;
  status: string;
  closedAt?: string | null;
  updatedAt?: string;
  parsedFilesSnapshot: ParsedCashFileResult[];
}

export interface StoredSettlementOfxFile {
  id: string;
  fileName: string;
  fileType: 'extrato_ofx' | 'extrato_generico';
  uploadedAt: string;
  periodStart: string;
  periodEnd: string;
  summary: Record<string, unknown>;
  rows: Array<Record<string, unknown>>;
}

export type BankSettlementResolutionStatus = 'settled_manual' | 'chargeback' | 'ignored';

export interface BankSettlementManualResolution {
  targetKey: string;
  targetKind: 'sale' | 'batch' | 'alert';
  status: BankSettlementResolutionStatus;
  linkedBankTxKey?: string;
  settledDate?: string;
  settledAmountCents?: number;
  note?: string;
  updatedAt: string;
}

export type BankSettlementStatus =
  | 'settled'
  | 'settled_consolidated'
  | 'settled_manual'
  | 'partial_shortage'
  | 'awaiting_ofx'
  | 'in_transit'
  | 'overdue_unpaid'
  | 'chargeback'
  | (string & {});

export type BankSettlementEntryKind =
  | 'acquirer_settlement'
  | 'pix_credit'
  | 'chargeback_or_reversal'
  | 'other_credit'
  | 'other_debit'
  | (string & {});

export interface BankSettlementOfxEntry {
  txKey: string;
  sourceOrigin: 'session_snapshot' | 'extra_upload' | (string & {});
  sourceFileName: string;
  sourceSessionId?: string;
  bankKey: string;
  bankLabel: string;
  acctLast4: string;
  dateStr: string;
  timeStr: string;
  secondsOfDay?: number;
  trnType: string;
  isCredit?: boolean;
  ofxClass?: string;
  memo: string;
  fitid: string;
  refnum: string;
  amountCents: number;
  entryKind: BankSettlementEntryKind;
  acquirerHint?: 'c6pay' | 'rede' | 'other' | '' | (string & {}) | null;
  linkedTargetKey?: string | null;
  linkedLabel?: string | null;
}

export interface BankSettlementBankCoverage {
  bankKey: string;
  bankLabel: string;
  acctLast4: string;
  minDate: string;
  maxDate: string;
  creditsCount: number;
  debitsCount: number;
  creditsCents: number;
  debitsCents: number;
  sourceFilesCount: number;
}

export interface BankSettlementDailyBatch {
  batchKey: string;
  acquirer: 'c6pay' | 'rede' | 'pix_maquininha' | 'cartao_outros' | (string & {});
  acquirerLabel: string;
  saleDates: string[];
  expectedSettlementDate: string;
  isWeekendConsolidated: boolean;
  salesCount: number;
  grossCents: number;
  mdrFeeCents: number;
  expectedNetCents: number;
  observedBankCents: number;
  diffCents: number;
  shortageCents: number;
  status: BankSettlementStatus;
  statusLabel: string;
  matchedOfxItems: BankSettlementOfxEntry[];
  saleIds: string[];
  suspectSaleIds: string[];
  manualResolution?: BankSettlementManualResolution | null;
}

export interface BankSettlementSaleItem {
  saleId: string;
  sessionId: string;
  referenceDate: string;
  timeStr: string;
  orderNumber: string;
  module: string;
  description: string;
  operatorName: string;
  formaPagto: string;
  administradora: string;
  channel: 'pix_conta' | 'c6pay' | 'rede' | 'pix_maquininha' | 'cartao_outros' | (string & {});
  channelLabel: string;
  bandeira: string;
  nsu: string;
  grossCents: number;
  mdrFeeCents: number;
  expectedNetCents: number;
  expectedSettlementDate: string;
  settlementStatus: BankSettlementStatus;
  settlementStatusLabel: string;
  settledDate?: string | null;
  settledBankCents: number;
  bankProofText?: string;
  bankTxKey?: string | null;
  batchKey?: string | null;
  isSuspectShortageMatch?: boolean;
  manualResolution?: BankSettlementManualResolution | null;
}

export interface BankSettlementChargebackAlert {
  alertId: string;
  kind: 'ofx_reversal_debit' | 'batch_shortage' | 'manual_chargeback' | (string & {});
  severity: 'critical' | 'high' | 'warning' | 'alta' | 'media' | (string & {});
  dateStr: string;
  amountCents: number;
  title: string;
  detail: string;
  bankLabel?: string;
  ofxTxKey?: string | null;
  ofxMemo?: string;
  batchKey?: string | null;
  matchedSaleId?: string | null;
  candidateSaleIds: string[];
  isResolved: boolean;
  manualResolution?: BankSettlementManualResolution | null;
}

export interface BankSettlementKpis {
  totalSalesCount: number;
  digitalGrossCents: number;
  digitalMdrFeeCents: number;
  expectedNetCents: number;
  confirmedBankCents: number;
  settledPct: number;
  inTransitNetCents: number;
  inTransitCount: number;
  awaitingOfxNetCents: number;
  awaitingOfxCount: number;
  overdueUnpaidNetCents: number;
  overdueUnpaidCount: number;
  shortageAndChargebackCents: number;
  chargebackAlertsCount: number;
}

export interface BankSettlementNonBankSummary {
  cashSalesCents: number;
  cashSalesCount: number;
  pendingSalesCents: number;
  pendingSalesCount: number;
}

export interface BankSettlementReconciliationResult {
  kpis: BankSettlementKpis;
  nonBankSummary: BankSettlementNonBankSummary;
  banksCoverage: BankSettlementBankCoverage[];
  dailyBatches: BankSettlementDailyBatch[];
  saleItems: BankSettlementSaleItem[];
  chargebackAlerts: BankSettlementChargebackAlert[];
  ofxTimeline: BankSettlementOfxEntry[];
}

