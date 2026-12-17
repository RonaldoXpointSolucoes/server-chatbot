import type { AccountingDocumentParseResult, ParsedDpEvent, ParsedPayslip } from './cashAccountingPdfParser.mjs';

export interface HrEmployeeRecord {
  id: string;
  tenantId: string | null;
  employeeCode: string;
  fullName: string;
  normalizedName: string;
  cpf: string;
  cbo: string;
  roleTitle: string;
  department: string;
  admissionDate: string;
  baseSalaryCents: number;
  pdvAliases: string[];
  status: string;
  metadata: Record<string, unknown>;
}

export interface HrEmployeeMovement {
  employeeId: string | null;
  employeeKey: string;
  employeeName: string;
  competence: string;
  occurredOn: string;
  movementType: string;
  description: string;
  code: string;
  referenceHours: number;
  earningsCents: number;
  discountsCents: number;
  netCents: number;
  fgtsCents: number;
  inssWithheldCents: number;
  irrfWithheldCents: number;
  overtimeCents: number;
  sourceOrigin: string;
  sessionId?: string;
}

export interface MergeEmployeesResult {
  employees: HrEmployeeRecord[];
  movements: HrEmployeeMovement[];
  unmatchedPdvEntries: Array<{
    source: string;
    label: string;
    extractedName: string;
    amountCents: number;
    occurredOn: string;
  }>;
  stats: {
    totalEmployees: number;
    matchedFromPdvCount: number;
    createdCount: number;
    updatedCount: number;
    pdvValesCount: number;
    pdvValesCents: number;
  };
}

export interface CmoEmployeeSummary {
  employeeId: string | null;
  employeeCode: string;
  fullName: string;
  roleTitle: string;
  cbo: string;
  grossEarningsCents: number;
  netEarningsCents: number;
  fgtsCents: number;
  inssWithheldCents: number;
  irrfWithheldCents: number;
  pdvValesCents: number;
  overtimeCents: number;
  vacationCents: number;
  commissionsCents: number;
  totalCostCents: number;
  sharePercent: number;
  sources: string[];
}

export interface CmoAlert {
  code: string;
  severity: 'info' | 'warning' | 'critical';
  message: string;
}

export interface CmoOverview {
  competence: string;
  revenueCents: number;
  totalCmoCents: number;
  cmoPercent: number;
  targetCmoPercent: number;
  variancePercent: number;
  status: 'on_target' | 'attention' | 'critical' | 'no_revenue';
  primeCostPercent: number;
  breakdown: {
    salariesGrossCents: number;
    salariesNetCents: number;
    advancesCents: number;
    thirteenthGrossCents: number;
    thirteenthNetCents: number;
    fgtsGfdCents: number;
    fgtsFromPayslipsFallbackCents: number;
    effectiveFgtsCents: number;
    darfInssCents: number;
    darfIrrfCents: number;
    darfPatronalCents: number;
    darfTotalCents: number;
    darfAddedToCmoCents: number;
    pdvValesCents: number;
    overtimeCents: number;
    vacationCents: number;
    commissionsCents: number;
  };
  byEmployee: CmoEmployeeSummary[];
  documentsIncluded: Array<{
    id: string;
    docType: string;
    competence: string;
    dueDate: string;
    totalCents: number;
    workersCount: number;
    fileName: string;
  }>;
  alerts: CmoAlert[];
}

export function normalizeEmployeeNameKey(name: string): string;

export function mergeEmployeesFromSources(params?: {
  existingEmployees?: Array<Partial<HrEmployeeRecord> & Record<string, unknown>>;
  payslips?: ParsedPayslip[];
  pdvCashSessions?: Array<Record<string, unknown>>;
  dpEvents?: ParsedDpEvent[];
}): MergeEmployeesResult;

export function calculateCmoOverview(params?: {
  competence?: string;
  revenueCents?: number;
  cmvPercent?: number;
  targetCmoPercent?: number;
  accountingDocs?: Array<Partial<AccountingDocumentParseResult> & Record<string, unknown>>;
  employeeMovements?: Array<Partial<HrEmployeeMovement> & Record<string, unknown>>;
  pdvCashSessions?: Array<Record<string, unknown>>;
  employees?: Array<Partial<HrEmployeeRecord> & Record<string, unknown>>;
}): CmoOverview;
