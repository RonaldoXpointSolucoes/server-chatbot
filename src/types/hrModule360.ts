/**
 * Pure Domain Types for the Standalone RH & Gestão de Pessoas 360º SaaS Module.
 *
 * Aligned 1-to-1 with `supabase/migrations/20261230_hr_module_360_42h.sql` (#33 Section 3.2):
 * - Collaborator 360º Lifecycle (`users_profiles` additive columns + ecosystem links)
 * - Establishment Context & Readiness (`hr_tenant_settings` + EC 141/2026 42h / 504m / div 210 + Closed Weekdays DSR)
 * - Vacations & Vesting Cycles (`hr_vacations` — Arts. 129–145 CLT)
 * - 13th Salary & 2026 Progressive INSS/IRRF Projections
 * - Termination Simulations — TRCT (`hr_termination_simulations` — all 7 CLT modalities + Lei 12.506/2011)
 * - Payroll Competencies, Entries & Client-Side Importer (`hr_payroll_competencies`, `hr_payroll_entries`)
 * - Timeclock & Attendance (`hr_timeclock_configs`, `hr_attendance_events`)
 */

// ============================================================================
// 1. Shared Canonical Unions & Primitives
// ============================================================================

export type HrWeekdayKey = 'dom' | 'seg' | 'ter' | 'qua' | 'qui' | 'sex' | 'sab';

export type HrScaleRegime = '5x2' | '6x1' | '12x36' | 'custom';

export type HrLegislationRegime =
  | 'legacy_44h'
  | 'ec141_2026_42h'
  | 'ec141_2027_40h'
  | 'cct_custom';

export type HrTaxRegime =
  | 'simples_nacional'
  | 'lucro_presumido'
  | 'lucro_real'
  | 'mei';

export type HrContractType =
  | 'clt'
  | 'experiencia'
  | 'intermitente'
  | 'pj'
  | 'estagio'
  | 'aprendiz'
  | 'temporario';

export type HrLifecycleStatus =
  | 'onboarding'
  | 'experiencia'
  | 'active'
  | 'vacation'
  | 'on_leave'
  | 'notice_period'
  | 'terminated';

export type HrPixKeyType = 'cpf' | 'cnpj' | 'email' | 'phone' | 'evp' | string;

export type HrWorkforceSlotStatus = 'hired' | 'open_vacancy' | 'on_leave' | 'inactive';

export type HrAuditAction =
  | 'create'
  | 'update'
  | 'terminate'
  | 'reactivate'
  | 'delete'
  | 'slot_change'
  | 'access_change';

// ============================================================================
// 2. Collaborator 360º (`public.users_profiles` + Ecosystem Links & Audit)
// ============================================================================

export interface HrWorkScheduleOverride {
  scaleRegime?: HrScaleRegime | null;
  contractualStartTime?: string | null;
  contractualEndTime?: string | null;
  breakMinutes?: number | null;
  breakStartTime?: string | null;
  breakEndTime?: string | null;
  workDays?: HrWeekdayKey[];
  fixedDsrWeekday?: HrWeekdayKey | null;
  notes?: string | null;
  [key: string]: unknown;
}

export interface HrAuditActor {
  userId?: string | null;
  name: string;
  email?: string | null;
  role?: string | null;
}

export interface HrAuditFieldDiff {
  field: string;
  label: string;
  before: unknown;
  after: unknown;
}

export interface HrAuditLogRecord {
  id: string;
  tenantId: string;
  entityType: string;
  entityId: string | null;
  targetCollaboratorId: string | null;
  targetCollaboratorName: string;
  action: HrAuditAction;
  actorUserId: string | null;
  actorName: string;
  actorEmail: string | null;
  actorRole: string | null;
  summary: string;
  reason: string | null;
  changedFields: HrAuditFieldDiff[];
  beforeSnapshot: Record<string, unknown> | null;
  afterSnapshot: Record<string, unknown> | null;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface HrBankInfo {
  bankCode?: string;
  bankName?: string;
  branch?: string;
  account?: string;
  accountDigit?: string;
  accountType?: 'corrente' | 'poupanca' | 'salario' | string;
  holderName?: string;
  holderDocument?: string;
  [key: string]: unknown;
}

export interface HrAddressInfo {
  zipCode?: string;
  street?: string;
  number?: string;
  complement?: string;
  neighborhood?: string;
  city?: string;
  state?: string;
  [key: string]: unknown;
}

export interface HrEmergencyContact {
  name?: string;
  relationship?: string;
  phone?: string;
  notes?: string;
  [key: string]: unknown;
}

/**
 * Unified 360º Collaborator Lifecycle Record combining `public.users_profiles`
 * HR/DP columns with read-only ecosystem badges (Chat login, Totem PIN, Workforce Slot, Checklists).
 */
export interface HrCollaborator360 {
  id: string;
  tenantId: string;
  name: string;
  email: string;
  phone: string | null;
  pin: string | null;
  role: string;
  isActive: boolean;
  avatarUrl: string | null;

  // Personal & Legal Documents
  cpf: string | null;
  pisPasep: string | null;
  rg: string | null;
  birthDate: string | null;
  hireDate: string | null;
  terminationDate: string | null;
  terminationReason: string | null;
  probationEndsAt: string | null;
  contractType: HrContractType;
  lifecycleStatus: HrLifecycleStatus;
  cbo: string | null;

  // Compensation, Benefits & Dependents
  baseSalary: number | null;
  vtDaily: number;
  vtOptIn: boolean;
  vrDaily: number;
  vaMonthly: number;
  healthBenefitMonthly: number;
  dependentsCount: number;

  // Banking, Address & Emergency Contact
  pixKey: string | null;
  pixKeyType: HrPixKeyType | null;
  bankInfo: HrBankInfo;
  addressInfo: HrAddressInfo;
  emergencyContact: HrEmergencyContact;

  // External Systems & DP Identifiers
  accountingCode: string | null;
  esocialMatricula: string | null;
  timeclockEmployeeId: string | null;
  hrNotes: string | null;
  hrMetadata: Record<string, unknown>;

  // Termination, Archive & Schedule Override Metadata
  archivedAt: string | null;
  terminatedByName: string | null;
  terminationModality: TerminationModality | string | null;
  terminationNotes: string | null;
  rehireEligible: boolean;
  workScheduleOverride: HrWorkScheduleOverride;

  // Ecosystem Links (Chat, Totem PWA, Workforce 5x2 Slot, Operational Checklists)
  hasChatLogin: boolean;
  chatRole: string | null;
  allowedInstancesCount: number;
  totemPin: string | null;
  cargoId: string | null;
  cargoName: string | null;
  sectorId: string | null;
  sectorName: string | null;
  unitIds?: string[];
  sectorIds?: string[];
  workforceSlotId: string | null;
  slotCode: string | null;
  workforceSlotStatus: HrWorkforceSlotStatus | null;
  slotStartTime: string | null;
  slotEndTime: string | null;
  slotBreakMinutes: number | null;
  slotScaleRegime: HrScaleRegime | null;
  assignedChecklistIds: string[];
  assignedChecklistsCount: number;

  createdAt?: string;
  updatedAt?: string;
}

export interface UpsertHrCollaborator360Input {
  id?: string | null;
  name: string;
  email?: string | null;
  phone?: string | null;
  pin?: string | null;
  role?: string;
  isActive?: boolean;
  avatarUrl?: string | null;
  cpf?: string | null;
  pisPasep?: string | null;
  rg?: string | null;
  birthDate?: string | null;
  hireDate?: string | null;
  terminationDate?: string | null;
  terminationReason?: string | null;
  terminationModality?: TerminationModality | string | null;
  terminationNotes?: string | null;
  terminatedByName?: string | null;
  archivedAt?: string | null;
  rehireEligible?: boolean;
  probationEndsAt?: string | null;
  contractType?: HrContractType;
  lifecycleStatus?: HrLifecycleStatus;
  cbo?: string | null;
  cargoId?: string | null;
  sectorId?: string | null;
  unitId?: string | null;
  unitIds?: string[];
  sectorIds?: string[];
  baseSalary?: number | null;
  vtDaily?: number;
  vtOptIn?: boolean;
  vrDaily?: number;
  vaMonthly?: number;
  healthBenefitMonthly?: number;
  dependentsCount?: number;
  pixKey?: string | null;
  pixKeyType?: HrPixKeyType | null;
  bankInfo?: HrBankInfo;
  addressInfo?: HrAddressInfo;
  emergencyContact?: HrEmergencyContact;
  accountingCode?: string | null;
  esocialMatricula?: string | null;
  timeclockEmployeeId?: string | null;
  hrNotes?: string | null;
  hrMetadata?: Record<string, unknown>;
  workScheduleOverride?: HrWorkScheduleOverride;
  assignedChecklistIds?: string[];
  workforceSlotStatus?: HrWorkforceSlotStatus | null;
  slotStartTime?: string | null;
  slotEndTime?: string | null;
  slotBreakMinutes?: number | null;
  slotScaleRegime?: HrScaleRegime | null;
}

// ============================================================================
// 3. Establishment Context Settings & Readiness (`public.hr_tenant_settings`)
// ============================================================================

export interface HrEstablishmentContextSettings {
  id: string | null;
  tenantId: string;
  unitId: string | null;
  onboardingCompleted: boolean;
  defaultScaleRegime: HrScaleRegime;
  legislationRegime: HrLegislationRegime;
  legislationRegimeYear: number;
  legalWeeklyHours: number;
  legalDailyMinutes: number;
  monthlyDivisor: number;
  defaultBreakMinutes: number;
  overtimeRateWeekday: number;
  overtimeRateHoliday: number;
  estimatedDsrPercent: number;
  targetHeadcount: number;
  operatingDays: HrWeekdayKey[];
  closedWeekdays: HrWeekdayKey[];
  fixedDsrWeekday: HrWeekdayKey | null;
  nightShiftRate: number;
  nightShiftStart: string;
  nightShiftEnd: string;
  applyReducedNightHour: boolean;
  allowCct30MinBreak: boolean;
  taxRegime: HrTaxRegime;
  fgtsRate: number;
  patronalInssRate: number;
  vtMaxDiscountRate: number;
  cctUnionName: string | null;
  cctBaseMonth: number | null;
  accountingOfficeName: string | null;
  accountingOfficeEmail: string | null;
  accountingOfficePhone: string | null;
  companyName?: string | null;
  cnpj?: string | null;
  settings: Record<string, unknown>;
  createdAt?: string;
  updatedAt?: string;
}

export type EstablishmentReadinessActionKey =
  | 'open_parameterization_modal'
  | 'configure_legislation_regime'
  | 'configure_operating_schedule'
  | 'configure_sectors'
  | 'configure_tax_and_cct'
  | 'configure_accounting_office'
  | 'complete_collaborator_salaries'
  | 'complete_collaborator_hire_dates'
  | 'complete_collaborator_documents'
  | 'fill_open_urgent_vacancies'
  | 'assign_collaborators_to_slots';

export type CollaboratorGapFieldKey =
  | 'baseSalary'
  | 'hireDate'
  | 'cpf'
  | 'cargoId'
  | 'workforceSlotId'
  | 'pisPasep';

export interface EstablishmentReadinessCheckItem {
  key: string;
  category: 'establishment' | 'legislation' | 'sectors' | 'collaborators' | 'vacancies';
  title: string;
  description: string;
  status: 'complete' | 'prefilled_unconfirmed' | 'missing' | 'warning';
  severity: 'blocker' | 'important' | 'recommended' | 'ok';
  weight: number;
  earnedWeight: number;
  currentValueSummary: string | null;
  affectedCount: number;
  affectedIds: string[];
  affectedNames: string[];
  actionKey: EstablishmentReadinessActionKey;
  actionRoute: string;
  actionLabel: string;
}

export interface CollaboratorDataGapSummary {
  profileId: string;
  name: string;
  missingFields: CollaboratorGapFieldKey[];
  actionKey: EstablishmentReadinessActionKey;
  actionRoute: string;
}

export interface EstablishmentReadinessReport {
  scorePercent: number;
  readinessLevel: 'ready' | 'needs_confirmation' | 'incomplete' | 'critical';
  requiresParameterizationModal: boolean;
  onboardingCompleted: boolean;
  legislationRegime: HrLegislationRegime;
  legalWeeklyHours: number;
  legalDailyMinutes: number;
  monthlyDivisor: number;
  closedWeekdays: HrWeekdayKey[];
  fixedDsrWeekday: HrWeekdayKey | null;
  operatingDays: HrWeekdayKey[];
  knownPrefilledItems: EstablishmentReadinessCheckItem[];
  missingEstablishmentItems: EstablishmentReadinessCheckItem[];
  missingCollaboratorItems: EstablishmentReadinessCheckItem[];
  allChecks: EstablishmentReadinessCheckItem[];
  collaboratorGaps: CollaboratorDataGapSummary[];
  counts: {
    activeCollaborators: number;
    missingBaseSalaryCount: number;
    missingHireDateCount: number;
    missingCpfCount: number;
    unslottedCollaboratorsCount: number;
    totalSlots: number;
    openVacanciesCount: number;
    urgentOpenVacanciesCount: number;
    sectorsCount: number;
  };
}

// ============================================================================
// 4. 2026 Progressive INSS & IRRF Tax Results
// ============================================================================

export interface Inss2026BracketSlice {
  bracketIndex: number;
  lowerLimit: number;
  upperLimit: number;
  rate: number;
  taxableSliceAmount: number;
  contributionAmount: number;
}

export interface Inss2026CalculationResult {
  grossTaxable: number;
  cappedBase: number;
  minWage: number;
  ceiling: number;
  appliedBracketRate: number;
  deductionParcelUsed: number;
  totalDiscount: number;
  effectiveRate: number;
  isCeilingCapped: boolean;
  slices: Inss2026BracketSlice[];
}

export interface Irrf2026CalculationInput {
  grossTaxable: number;
  inssDiscount?: number | null;
  dependentsCount?: number;
  otherLegalDeductions?: number;
  allowSimplifiedDiscount?: boolean;
}

export interface Irrf2026CalculationResult {
  grossTaxable: number;
  inssDiscount: number;
  dependentsCount: number;
  dependentsDeduction: number;
  otherLegalDeductions: number;
  legalDeductionsTotal: number;
  simplifiedDiscountConstant: number;
  appliedDeduction: number;
  deductionMethod: 'legal' | 'simplified';
  taxableBase: number;
  bracketRate: number;
  bracketDeduction: number;
  totalTax: number;
  effectiveRate: number;
  isExempt: boolean;
}

// ============================================================================
// 5. Vacations & Vesting Periods (`public.hr_vacations` — Arts. 129–145 CLT)
// ============================================================================

export type HrVacationStatus =
  | 'accruing'
  | 'available'
  | 'scheduled'
  | 'enjoying'
  | 'completed'
  | 'expired_double'
  | 'cancelled';

export type VacationDoublePayAlertLevel =
  | 'none'
  | 'warn_90d'
  | 'warn_60d'
  | 'warn_45d'
  | 'expired_double';

export interface HrVacationRecord {
  id: string;
  tenantId: string;
  unitId: string | null;
  profileId: string;
  collaboratorName?: string | null;
  acquisitiveStart: string;
  acquisitiveEnd: string;
  concessiveStart: string;
  concessiveEnd: string;
  unjustifiedAbsences: number;
  entitledDays: number;
  enjoyedDays: number;
  soldAbonoDays: number;
  enjoymentStart: string | null;
  enjoymentEnd: string | null;
  splitInstallment: 1 | 2 | 3;
  status: HrVacationStatus;
  baseSalarySnapshot: number;
  variableAverageSnapshot: number;
  grossVacationAmount: number;
  constitutionalThirdAmount: number;
  abonoAmount: number;
  abonoThirdAmount: number;
  doublePenaltyAmount: number;
  inssDiscount: number;
  irrfDiscount: number;
  netAmount: number;
  fgtsAmount: number;
  paymentDueDate: string | null;
  paidAt: string | null;
  notes: string | null;
  metadata: Record<string, unknown>;
  createdAt?: string;
  updatedAt?: string;
}

export interface VacationSplitValidationResult {
  valid: boolean;
  entitledDays: number;
  soldAbonoDays: number;
  maxAbonoDays: number;
  targetEnjoyedDays: number;
  totalEnjoyedDays: number;
  periods: number[];
  errors: string[];
  warnings: string[];
}

export interface VacationEntitlementSummary {
  cycleIndex: number;
  profileId: string | null;
  collaboratorName: string | null;
  acquisitiveStart: string;
  acquisitiveEnd: string;
  concessiveStart: string;
  concessiveEnd: string;
  noticeDeadlineDate: string;
  recommendedLatestStart: string;
  unjustifiedAbsences: number;
  entitledDays: number;
  maxAbonoDays: number;
  enjoyedDays: number;
  soldAbonoDays: number;
  remainingDays: number;
  accruedAvos: number;
  isVested: boolean;
  status: HrVacationStatus;
  daysUntilConcessiveEnd: number;
  doublePayAlertLevel: VacationDoublePayAlertLevel;
  isExpiredDouble: boolean;
  alertMessage: string | null;
  linkedRecords: HrVacationRecord[];
}

export interface VacationPayoutInput {
  baseSalary: number;
  variableAverage12m?: number;
  unjustifiedAbsences?: number;
  enjoyedDays?: number | null;
  sellOneThirdAbono?: boolean;
  soldAbonoDays?: number | null;
  splitPeriods?: number[];
  enjoymentStart?: string | null;
  concessiveEnd?: string | null;
  isDoublePay?: boolean;
  doublePayDays?: number | null;
  dependentsCount?: number;
  fgtsRate?: number;
  patronalInssRate?: number;
  closedWeekdays?: HrWeekdayKey[];
  fixedDsrWeekday?: HrWeekdayKey | null;
  holidays?: string[];
}

export interface VacationPayoutBreakdown {
  baseSalary: number;
  variableAverage12m: number;
  remunerationBase: number;
  dailyRate: number;
  unjustifiedAbsences: number;
  entitledDays: number;
  maxAbonoDays: number;
  enjoyedDays: number;
  soldAbonoDays: number;
  doublePayDays: number;
  isDoublePayApplied: boolean;
  splitPeriods: number[];
  splitValidation: VacationSplitValidationResult;
  enjoymentStart: string | null;
  enjoymentEnd: string | null;
  noticeDeadlineDate: string | null;
  paymentDueDate: string | null;
  grossEnjoymentAmount: number;
  constitutionalThirdAmount: number;
  abonoPecuniarioAmount: number;
  abonoConstitutionalThirdAmount: number;
  doublePenaltyGrossAmount: number;
  taxableGrossAmount: number;
  totalGrossAmount: number;
  inssDiscount: number;
  irrfDiscount: number;
  irrfMethod: 'legal' | 'simplified';
  totalDiscounts: number;
  netEmployeePayout: number;
  employerFgtsAmount: number;
  employerPatronalInssAmount: number;
  totalEmployerCost: number;
}

// ============================================================================
// 6. 13th Salary Projection (Leis 4.090/62 & 4.749/65)
// ============================================================================

export interface ThirteenthMonthEligibility {
  month: number;
  yearMonth: string;
  calendarDaysInMonth: number;
  activeCalendarDays: number;
  unjustifiedAbsences: number;
  netWorkedDays: number;
  countsAsAvo: boolean;
}

export interface ThirteenthSalaryProjectionInput {
  baseSalary: number;
  referenceYear?: number;
  hireDate?: string | null;
  terminationDate?: string | null;
  referenceDate?: string | null;
  projectFullYear?: boolean;
  avos?: number | null;
  unjustifiedAbsencesByMonth?: Record<number | string, number>;
  variableAverage?: number;
  variableOvertimeAverage?: number;
  variableNightAverage?: number;
  variableDsrAverage?: number;
  otherVariableAverage?: number;
  dependentsCount?: number;
  firstInstallmentAlreadyPaid?: number | null;
  fgtsRate?: number;
  patronalInssRate?: number;
}

export interface ThirteenthSalaryProjection {
  referenceYear: number;
  hireDate: string | null;
  referenceDate: string;
  baseSalary: number;
  variableOvertimeAverage: number;
  variableNightAverage: number;
  variableDsrAverage: number;
  otherVariableAverage: number;
  totalVariableAverage: number;
  remunerationBase: number;
  eligibleAvos: number;
  accruedAvosToDate: number;
  projectedFullYearAvos: number;
  monthlyBreakdown: ThirteenthMonthEligibility[];
  grossTotalAmount: number;
  firstInstallmentGross: number;
  firstInstallmentDueDate: string;
  firstInstallmentFgts: number;
  secondInstallmentGrossBalance: number;
  secondInstallmentDueDate: string;
  inssExclusiveDiscount: number;
  irrfExclusiveDiscount: number;
  irrfDeductionMethod: 'legal' | 'simplified';
  secondInstallmentNet: number;
  secondInstallmentFgts: number;
  totalEmployeeNet: number;
  totalEmployerFgts: number;
  totalEmployerPatronalInss: number;
  totalEmployerCost: number;
}

// ============================================================================
// 7. Termination Simulation — TRCT (`public.hr_termination_simulations`)
// ============================================================================

export type TerminationModality =
  | 'sem_justa_causa'
  | 'acordo_mutuo'
  | 'pedido_demissao'
  | 'termino_experiencia_prazo'
  | 'termino_experiencia_antecipado_empregador'
  | 'termino_experiencia_antecipado_empregado'
  | 'justa_causa';

export type NoticePeriodType =
  | 'indenizado'
  | 'trabalhado'
  | 'dispensado'
  | 'nao_aplicavel';

export type TerminationSimulationStatus = 'simulated' | 'approved' | 'executed';

export interface TerminationRubricItem {
  code: string;
  label: string;
  legalBasis: string;
  reference: string;
  category: 'provento' | 'desconto' | 'fgts_e_multa' | 'informativo';
  taxableInss: boolean;
  taxableIrrf: boolean;
  taxableFgts: boolean;
  amount: number;
}

export interface TerminationSimulationInput {
  profileId?: string | null;
  collaboratorName?: string;
  modality: TerminationModality;
  noticeType?: NoticePeriodType;
  hireDate: string;
  terminationDate: string;
  probationEndDate?: string | null;
  remainingProbationDays?: number | null;
  applyArt480Indemnity?: boolean;
  discountUnworkedNoticeOnResignation?: boolean;
  baseSalary: number;
  variableAverageMonthly?: number;
  fgtsBalance?: number;
  dependentsCount?: number;
  workedDaysInTerminationMonth?: number | null;
  unjustifiedAbsencesTerminationMonth?: number;
  unjustifiedAbsencesCurrentVacationCycle?: number;
  expiredVacationDaysPending?: number;
  doubleExpiredVacationDays?: number;
  firstInstallment13thAlreadyPaid?: number;
  advancesOrValesDiscount?: number;
  fgtsRate?: number;
}

export interface TerminationTrctBreakdown {
  profileId: string | null;
  collaboratorName: string;
  modality: TerminationModality;
  modalityLabel: string;
  noticeType: NoticePeriodType;
  hireDate: string;
  terminationDate: string;
  projectedEndDate: string;
  paymentDeadlineDate: string;
  baseSalary: number;
  variableAverageMonthly: number;
  remunerationBase: number;
  fgtsBalanceInformed: number;
  fullYearsWorked: number;
  workedDaysInTerminationMonth: number;
  proportionalNoticeTotalDays: number;
  effectiveNoticeDays: number;
  remainingProbationDays: number;
  proportionalVacationAvos: number;
  projectedVacationAdditionalAvos: number;
  totalVacationAvos: number;
  proportional13thAvos: number;
  projected13thAdditionalAvos: number;
  total13thAvos: number;
  proventos: TerminationRubricItem[];
  descontos: TerminationRubricItem[];
  fgtsEMulta: TerminationRubricItem[];
  grossEarningsTotal: number;
  inssSalaryDiscount: number;
  inss13thDiscount: number;
  irrfSalaryDiscount: number;
  irrf13thDiscount: number;
  discountsTotal: number;
  netEmployeePayout: number;
  fgtsMonthAndNoticeDeposit: number;
  fgtsBaseForFine: number;
  fgtsFineRate: number;
  fgtsFineAmount: number;
  fgtsTotalAccountWithFine: number;
  fgtsWithdrawalRate: number;
  fgtsWithdrawalUnlockedAmount: number;
  eligibleForUnemploymentInsurance: boolean;
  unemploymentInsuranceNote: string;
  totalEmployerDisbursement: number;
}

export interface HrTerminationSimulationRecord {
  id: string;
  tenantId: string;
  profileId: string | null;
  collaboratorName: string;
  modality: TerminationModality;
  noticeType: NoticePeriodType;
  hireDate: string;
  terminationDate: string;
  baseSalary: number;
  fgtsBalance: number;
  grossTotal: number;
  discountsTotal: number;
  fgtsFineTotal: number;
  netEmployeeTotal: number;
  totalEmployerCost: number;
  breakdown: TerminationTrctBreakdown;
  status: TerminationSimulationStatus;
  createdAt?: string;
  updatedAt?: string;
}

// ============================================================================
// 8. Payroll Competencies, Entries & Client-Side Importer (`/rh/folha`)
// ============================================================================

export type HrPayrollType =
  | 'mensal'
  | 'adiantamento'
  | '13_primeira'
  | '13_segunda'
  | 'rescisao'
  | 'complementar';

export type HrPayrollCompetencyStatus = 'open' | 'imported' | 'reconciled' | 'closed';

export type HrPayrollPaymentStatus = 'pending' | 'scheduled' | 'paid';

export type HrCollaboratorMatchMethod =
  | 'cpf'
  | 'accounting_code'
  | 'exact_name'
  | 'partial_name'
  | 'unmatched';

export interface HrPayrollRubric {
  code: string;
  description: string;
  reference: number;
  amountCents: number;
  kind: 'earning' | 'discount' | 'informative';
}

export interface HrPayrollSourceFileRef {
  fileName: string;
  docType: string;
  sizeBytes?: number;
  importedAt: string;
  entriesCount: number;
  totalCents: number;
}

export interface HrPayrollCompetency {
  id: string;
  tenantId: string;
  unitId: string | null;
  competence: string;
  payrollType: HrPayrollType;
  status: HrPayrollCompetencyStatus;
  collaboratorsCount: number;
  totalGrossCents: number;
  totalOvertimeCents: number;
  totalNightShiftCents: number;
  totalDiscountsCents: number;
  totalNetCents: number;
  totalFgtsCents: number;
  totalInssEmployeeCents: number;
  totalInssPatronalCents: number;
  totalIrrfCents: number;
  gfdFgtsCents: number;
  gfdDueDate: string | null;
  darfTotalCents: number;
  darfDueDate: string | null;
  sourceFiles: HrPayrollSourceFileRef[];
  summaryPayload: Record<string, unknown>;
  notes: string | null;
  closedAt: string | null;
  createdAt?: string;
  updatedAt?: string;
}

export interface HrPayrollEntry {
  id?: string;
  tenantId?: string;
  competencyId?: string;
  profileId: string | null;
  competence: string;
  accountingCode: string | null;
  collaboratorName: string;
  collaboratorCpf: string | null;
  roleTitle: string | null;
  cbo: string | null;
  baseSalaryCents: number;
  workedHours: number;
  overtime50Hours: number;
  overtime100Hours: number;
  overtimeCents: number;
  nightHours: number;
  nightShiftCents: number;
  dsrCents: number;
  commissionsCents: number;
  benefitsEarningsCents: number;
  grossEarningsCents: number;
  inssDiscountCents: number;
  irrfDiscountCents: number;
  vtDiscountCents: number;
  advancesValesDiscountCents: number;
  absencesDiscountCents: number;
  totalDiscountsCents: number;
  netCents: number;
  fgtsCents: number;
  inssBaseCents: number;
  irrfBaseCents: number;
  fgtsBaseCents: number;
  paymentStatus: HrPayrollPaymentStatus;
  paidAt: string | null;
  rubrics: HrPayrollRubric[];
  sourceFileName: string | null;
  matchConfidence: number;
  matchedBy?: HrCollaboratorMatchMethod;
  metadata: Record<string, unknown>;
  createdAt?: string;
  updatedAt?: string;
}

export interface ParsedPayrollGuideSummary {
  docType: 'gfd_fgts' | 'darf';
  fileName: string;
  competence: string;
  dueDate: string | null;
  cnpj: string | null;
  companyName: string | null;
  identifierCode: string | null;
  totalCents: number;
  fgtsCents: number;
  inssEmployeeCents: number;
  inssPatronalCents: number;
  irrfCents: number;
  isThirteenth: boolean;
  taxBreakdown: Record<string, unknown>;
}

export interface ParsedPayrollImportBatch {
  ok: boolean;
  competence: string;
  payrollType: HrPayrollType;
  detectedFormat:
    | 'dp_summary_sheet'
    | 'holerite_pdf_or_text'
    | 'gfd_fgts'
    | 'darf'
    | 'dp_events_table'
    | 'mixed_batch'
    | 'unknown';
  companyName: string | null;
  cnpj: string | null;
  entries: HrPayrollEntry[];
  guides: ParsedPayrollGuideSummary[];
  totals: {
    collaboratorsCount: number;
    matchedCount: number;
    unmatchedCount: number;
    totalGrossCents: number;
    totalOvertimeCents: number;
    totalNightShiftCents: number;
    totalDiscountsCents: number;
    totalNetCents: number;
    totalFgtsCents: number;
    totalInssEmployeeCents: number;
    totalInssPatronalCents: number;
    totalIrrfCents: number;
    gfdFgtsCents: number;
    gfdDueDate: string | null;
    darfTotalCents: number;
    darfDueDate: string | null;
  };
  sourceFiles: HrPayrollSourceFileRef[];
  warnings: string[];
  errors: string[];
}

// ============================================================================
// 9. Timeclock Integrations & Attendance (`/rh/ponto`)
// ============================================================================

export type TimeclockProviderKey =
  | 'totem_pin'
  | 'afd_rep'
  | 'control_id'
  | 'topdata'
  | 'secullum'
  | 'tangerino'
  | 'pontomais'
  | 'custom_webhook';

export type HrAttendanceEventType =
  | 'clock_in'
  | 'break_start'
  | 'break_end'
  | 'clock_out'
  | 'absence_unjustified'
  | 'absence_medical'
  | 'absence_justified'
  | 'manual_adjustment';

export type HrAttendanceEventSource =
  | 'totem_pin'
  | 'mobile_web'
  | 'afd_import'
  | 'csv_xlsx_import'
  | 'api_rep'
  | 'manual';

export type HrAttendanceEventStatus =
  | 'valid'
  | 'pending_approval'
  | 'adjusted'
  | 'rejected';

export interface HrTimeclockConfig {
  id: string;
  tenantId: string;
  unitId: string | null;
  provider: TimeclockProviderKey;
  isEnabled: boolean;
  allowTotemPinClock: boolean;
  allowMobileWebClock: boolean;
  requireGeolocation: boolean;
  requirePhotoSelfie: boolean;
  toleranceDailyMinutes: number;
  tolerancePunchMinutes: number;
  overtimeBankEnabled: boolean;
  apiBaseUrl: string | null;
  apiTokenHint: string | null;
  deviceSerials: string[];
  settings: Record<string, unknown>;
  lastSyncAt: string | null;
  createdAt?: string;
  updatedAt?: string;
}

export interface HrAttendanceEvent {
  id: string;
  tenantId: string;
  unitId: string | null;
  profileId: string;
  collaboratorName?: string | null;
  slotId: string | null;
  workDate: string;
  eventType: HrAttendanceEventType;
  punchedAt: string | null;
  source: HrAttendanceEventSource;
  nsrCode: string | null;
  deviceSerial: string | null;
  latitude: number | null;
  longitude: number | null;
  justification: string | null;
  attachmentUrl: string | null;
  approvedBy: string | null;
  status: HrAttendanceEventStatus;
  metadata: Record<string, unknown>;
  createdAt?: string;
  updatedAt?: string;
}

// ============================================================================
// 10. Historical Collaborator Dossier (Active, Terminated & Deleted Snapshots)
// ============================================================================

export interface HrCollaboratorHistoricalDossier {
  collaborator: HrCollaborator360 | null;
  deletedSnapshot?: Record<string, unknown> | null;
  auditLogs: HrAuditLogRecord[];
  payrollEntries: HrPayrollEntry[];
  vacations: HrVacationRecord[];
  terminationSimulations: HrTerminationSimulationRecord[];
  attendanceEvents: HrAttendanceEvent[];
}
