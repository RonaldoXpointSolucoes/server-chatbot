import type {
  EstablishmentReadinessReport,
  HrEstablishmentContextSettings,
  HrVacationRecord,
  Inss2026CalculationResult,
  Irrf2026CalculationInput,
  Irrf2026CalculationResult,
  TerminationModality,
  TerminationSimulationInput,
  TerminationTrctBreakdown,
  ThirteenthSalaryProjection,
  ThirteenthSalaryProjectionInput,
  VacationEntitlementSummary,
  VacationPayoutBreakdown,
  VacationPayoutInput,
  VacationSplitValidationResult,
  HrWeekdayKey
} from '../types/hrModule360.ts';

export const INSS_2026_MIN_WAGE: number;
export const INSS_2026_CEILING: number;

export const INSS_2026_BRACKETS: ReadonlyArray<{
  readonly lowerLimit: number;
  readonly upperLimit: number;
  readonly rate: number;
  readonly deduction: number;
}>;

export const IRRF_2026_DEPENDENT_DEDUCTION: number;
export const IRRF_2026_SIMPLIFIED_DISCOUNT: number;

export const IRRF_2026_BRACKETS: ReadonlyArray<{
  readonly upperLimit: number;
  readonly rate: number;
  readonly deduction: number;
}>;

export const TERMINATION_MODALITY_LABELS: Readonly<Record<TerminationModality, string>>;

export function calculateInss2026(grossTaxable: number): Inss2026CalculationResult;

export function calculateIrrf2026(params: Irrf2026CalculationInput): Irrf2026CalculationResult;

export function getVacationEntitledDaysByAbsences(unjustifiedAbsences?: number): number;

export function validateVacationSplit(params?: {
  entitledDays?: number;
  splitPeriods?: number[];
  soldAbonoDays?: number;
  startDates?: string[];
  closedWeekdays?: HrWeekdayKey[];
  fixedDsrWeekday?: HrWeekdayKey | null;
  holidays?: string[];
}): VacationSplitValidationResult;

export function buildCollaboratorVacationPeriods(
  collaborator: Record<string, unknown> | null | undefined,
  existingVacations?: Array<Partial<HrVacationRecord> | Record<string, unknown>>,
  referenceDateISO?: string
): VacationEntitlementSummary[];

export function calculateVacationPayout(input: VacationPayoutInput): VacationPayoutBreakdown;

export function calculate13thSalaryProjection(
  input: ThirteenthSalaryProjectionInput
): ThirteenthSalaryProjection;

export function simulateTerminationTrct(
  input: TerminationSimulationInput
): TerminationTrctBreakdown;

export function evaluateEstablishmentReadiness(params?: {
  settings?: Partial<HrEstablishmentContextSettings> | Record<string, unknown> | null;
  collaborators?: Array<Record<string, unknown>>;
  slots?: Array<Record<string, unknown>>;
  sectors?: Array<Record<string, unknown>>;
}): EstablishmentReadinessReport;
