export type AccountingDocumentType =
  | 'gfd_fgts'
  | 'darf'
  | 'holerite_mensal'
  | 'holerite_adiantamento'
  | 'holerite_13'
  | 'ponto_horas'
  | 'vales_dp'
  | 'ferias'
  | 'unknown';

export interface ParsedPayslipRubric {
  code: string;
  description: string;
  reference: number;
  amountCents: number;
  kind: 'earning' | 'discount';
}

export interface ParsedPayslip {
  cnpj: string;
  companyName: string;
  competence: string;
  payrollSubtype: 'holerite_mensal' | 'holerite_adiantamento' | 'holerite_13';
  employeeCode: string;
  fullName: string;
  cbo: string;
  roleTitle: string;
  admissionDate: string;
  baseSalaryCents: number;
  earningsCents: number;
  discountsCents: number;
  netCents: number;
  fgtsCents: number;
  fgtsBaseCents: number;
  inssBaseCents: number;
  irrfBaseCents: number;
  inssWithheldCents: number;
  irrfWithheldCents: number;
  overtimeCents: number;
  advancePaidCents: number;
  advanceDiscountedCents: number;
  rubrics: ParsedPayslipRubric[];
}

export interface ParsedDpEvent {
  employeeCode: string;
  employeeName: string;
  competence: string;
  occurredOn?: string;
  eventType: string;
  code?: string;
  description: string;
  referenceHours: number;
  earningsCents: number;
  discountsCents: number;
  netCents: number;
}

export interface AccountingDocumentParseResult {
  ok: boolean;
  errorMessage?: string;
  docType: AccountingDocumentType;
  competence: string;
  dueDate: string;
  cnpj: string;
  companyName: string;
  documentNumber: string;
  identifierCode: string;
  totalCents: number;
  workersCount: number;
  taxBreakdown: Record<string, unknown>;
  payslips: ParsedPayslip[];
  events: ParsedDpEvent[];
  warnings: string[];
}

export function normalizeSpacedOcrText(rawText: string): string;

export function parseAccountingDocument(params: {
  text?: string;
  pages?: Array<string | { text?: string }>;
  rows?: Array<Record<string, unknown>>;
  matrix?: unknown[][];
  fileName?: string;
}): AccountingDocumentParseResult;
