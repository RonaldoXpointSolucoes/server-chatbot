/**
 * Multi-Tenant SaaS HR Workforce, CLT/5x2 Overtime & Monthly Schedule Manipulation Types.
 * Pure client-side domain models designed for any SaaS company/tenant, reusing existing
 * collaborator registrations (profiles/cargos/sectors/units) and supporting open vacancies.
 */

export type WorkforceSlotStatus = 'hired' | 'open_vacancy' | 'on_leave' | 'inactive';

export type VacancyUrgency = 'urgent' | 'high' | 'normal';

export type WorkScaleRegime = '5x2' | '6x1' | '12x36' | 'custom';

export type WeekdayKey = 'dom' | 'seg' | 'ter' | 'qua' | 'qui' | 'sex' | 'sab';

export type ScheduleCellState =
  | 'unset'
  | 'work'
  | 'off'
  | 'dsr'
  | 'cover'
  | 'vacation'
  | 'absence';

export type MonthlyScheduleStatus =
  | 'draft_empty'
  | 'draft_editing'
  | 'simulated'
  | 'published';

export type ReliefValidationErrorCode =
  | 'INVALID_DATE'
  | 'SELF_COVERAGE_NOT_ALLOWED'
  | 'OFF_SLOT_NOT_FOUND'
  | 'COVERING_SLOT_NOT_FOUND'
  | 'COVERING_SLOT_INACTIVE_OR_LEAVE'
  | 'COVERING_SLOT_OPEN_VACANCY'
  | 'COVERING_SLOT_IS_OFF'
  | 'SECTOR_MISMATCH';

export interface WorkforceShiftBreak {
  id?: string;
  title?: string;
  startTime?: string;
  endTime?: string;
  /** Optional explicit duration in minutes; overrides start/end span when > 0 */
  durationMinutes?: number;
}

export interface WorkforceSlot {
  id: string;
  slotNumber?: number;
  slotCode?: string;
  tenantId: string;
  unitId?: string | null;
  unitName?: string;
  sectorId: string;
  sectorName: string;
  cargoId?: string | null;
  roleTitle: string;
  status: WorkforceSlotStatus;
  /** Applicable primarily when status === 'open_vacancy' */
  urgency?: VacancyUrgency | null;
  /** Linked profile.id when status === 'hired'; null when 'open_vacancy' */
  profileId: string | null;
  collaboratorName?: string | null;
  collaboratorEmail?: string | null;
  collaboratorPhone?: string | null;
  collaboratorPin?: string | null;

  /** Work scale regime ('5x2' | '6x1' | '12x36' | 'custom') */
  regime: WorkScaleRegime;
  /** Expected weekly legal hours under CLT (e.g. 44, 40, 36) */
  weeklyLegalHours?: number;
  /** Optional explicit daily normal legal limit in minutes (e.g. 528 = 8h48m, 480 = 8h00m) */
  legalDailyMinutes?: number | null;
  /** Optional informational legal normal start/end window */
  legalStartTime?: string | null;
  legalEndTime?: string | null;
  legalBreakMinutes?: number | null;

  /** Contractual / practiced shift schedule */
  contractualStartTime: string;
  contractualEndTime: string;
  /** Total daily intrajornada break minutes (e.g. 60 for 1h, 0 for continuous) */
  breakMinutes?: number | null;
  breakStartTime?: string | null;
  breakEndTime?: string | null;
  breaks?: WorkforceShiftBreak[];
  /** Custom workdays when regime === 'custom' (or preferred days) */
  workDays?: WeekdayKey[];

  /** Financial & Overtime parameters */
  baseSalary?: number;
  monthlyDivisor?: number;
  overtimeRateWeekday?: number;
  overtimeRateHoliday?: number;
  estimatedDsrPercent?: number;

  /** Leadership / critical collision group (e.g. 'store_leadership' for Gerente + Sub Gerente) */
  isLeadership?: boolean;
  criticalRoleGroup?: string | null;
  roleAffinityGroup?: string | null;
  checklistIds?: string[];
  reliefPartnerSlotIds?: string[];
  notes?: string;
  metadata?: Record<string, unknown>;
}

export interface WorkforceSlotHoursAndCostOptions {
  /** Override weekly legal hours (default from slot or 44 for 5x2/6x1) */
  weeklyLegalHours?: number;
  /** Override explicit daily legal normal minutes */
  legalDailyMinutes?: number;
  /** Average weeks per month factor (default 52 / 12 = 4.333333333333333) */
  weeksPerMonth?: number;
  /** Optional explicit expected work days per month (overrides workDaysPerWeek * weeksPerMonth) */
  expectedWorkDaysPerMonth?: number;
  /** Optional holiday work days per month paid at overtimeRateHoliday (default 0) */
  holidayOvertimeDaysPerMonth?: number;
  /** Override financial inputs */
  baseSalary?: number;
  monthlyDivisor?: number;
  overtimeRateWeekday?: number;
  overtimeRateHoliday?: number;
  estimatedDsrPercent?: number;
}

export interface WorkforceSlotHoursAndCostResult {
  regime: WorkScaleRegime;
  workDaysPerWeek: number;
  offDaysPerWeek: number;
  weeksPerMonth: number;
  expectedWorkDaysPerMonth: number;

  /** Daily span & separation (minutes & hours) */
  grossDailyMinutes: number;
  grossDailyHours: number;
  breakDailyMinutes: number;
  netDailyMinutes: number;
  netDailyHours: number;
  legalDailyMinutes: number;
  legalDailyHours: number;
  normalDailyMinutes: number;
  normalDailyHours: number;
  overtimeDailyMinutes: number;
  overtimeDailyHours: number;
  undertimeDailyMinutes: number;
  undertimeDailyHours: number;

  /** Formatted human-readable labels (e.g. '8h 48m', '2h 12m') */
  formattedGrossDaily: string;
  formattedBreakDaily: string;
  formattedNetDaily: string;
  formattedLegalDaily: string;
  formattedNormalDaily: string;
  formattedOvertimeDaily: string;

  /** Weekly projections */
  weeklyLegalHours: number;
  weeklyNormalMinutes: number;
  weeklyNormalHours: number;
  weeklyOvertimeMinutes: number;
  weeklyOvertimeHours: number;
  weeklyNetMinutes: number;
  weeklyNetHours: number;

  /** Monthly projections */
  cltMonthlyDivisor: number;
  monthlyNormalMinutes: number;
  monthlyNormalHours: number;
  monthlyOvertimeMinutes: number;
  monthlyOvertimeHours: number;
  monthlyNetMinutes: number;
  monthlyNetHours: number;

  /** Salary & Overtime financial projections (BRL) */
  baseSalary: number;
  monthlyDivisor: number;
  overtimeRateWeekday: number;
  overtimeRateHoliday: number;
  estimatedDsrPercent: number;
  hourlyNormalRate: number;
  hourlyOvertimeRate: number;
  hourlyHolidayOvertimeRate: number;
  dailyOvertimeValue: number;
  weeklyOvertimeValue: number;
  monthlyOvertimeBaseValue: number;
  monthlyOvertimeDsrValue: number;
  monthlyOvertimeValue: number;
  totalEstimatedMonthlyCompensation: number;
}

export interface SectorOperatingWindow {
  sectorId: string;
  sectorName?: string;
  openTime: string;
  closeTime: string;
  /** Number of days per week the sector operates (default 7) */
  operatingDaysPerWeek?: number;
  /** Minimum simultaneous active staff required every operating day (default 1) */
  minRequiredActivePerDay?: number;
}

export interface ChecklistTemplateRef {
  id: string;
  title: string;
  sectorId?: string | null;
  sectorName?: string | null;
  cargoId?: string | null;
  cargoIds?: string[];
  cargoName?: string | null;
  profileId?: string | null;
  responsibleIds?: string[];
  slotId?: string | null;
  tasksCount?: number;
  tasks?: Array<{ id?: string; title?: string; isRequired?: boolean } | string>;
  shiftPeriod?: string | null;
  isActive?: boolean;
}

export interface TimeIntervalWindow {
  startTime: string;
  endTime: string;
  durationMinutes: number;
}

export interface SectorShiftCapacitySummary {
  shiftKey: string;
  startTime: string;
  endTime: string;
  targetSlotsCount: number;
  hiredSlotsCount: number;
  openVacanciesCount: number;
  urgentVacanciesCount: number;
  targetEffectiveDailyCapacity: number;
  hiredEffectiveDailyCapacity: number;
  targetMinActivePerDay: number;
  hiredMinActivePerDay: number;
  hasZeroHiredCoverageOnOffDays: boolean;
}

export interface SectorWorkforceRoadmapSummary {
  sectorId: string;
  sectorName: string;
  operatingWindow: {
    openTime: string;
    closeTime: string;
    operatingDaysPerWeek: number;
    minRequiredActivePerDay: number;
  };
  targetSlotsCount: number;
  hiredSlotsCount: number;
  openVacanciesCount: number;
  urgentVacanciesCount: number;
  onLeaveSlotsCount: number;
  targetEffectiveDailyCapacity: number;
  hiredEffectiveDailyCapacity: number;
  targetMinActivePerDay: number;
  hiredMinActivePerDay: number;
  canSustain5x2RotationWithoutExternalRelief: boolean;
  uncoveredOperatingWindows: TimeIntervalWindow[];
  byShift: SectorShiftCapacitySummary[];
  bottleneckReasons: string[];
}

export interface SlotChecklistCoverageItem {
  slotId: string;
  slotCode: string;
  roleTitle: string;
  collaboratorName: string | null;
  sectorId: string;
  sectorName: string;
  cargoId: string | null;
  status: WorkforceSlotStatus;
  urgency: VacancyUrgency | null;
  assignedTemplates: Array<{
    id: string;
    title: string;
    tasksCount: number;
    matchedBy: 'slot' | 'profile' | 'cargo' | 'sector';
  }>;
  totalTasksCount: number;
  needsInterimCoverage: boolean;
}

export interface MindMapRoadmapNode {
  id: string;
  kind: 'company' | 'sector' | 'shift' | 'slot' | 'checklist';
  label: string;
  sublabel?: string;
  status?: WorkforceSlotStatus | 'healthy' | 'warning' | 'critical';
  urgency?: VacancyUrgency | null;
  metrics?: Record<string, number | string | boolean>;
  children: MindMapRoadmapNode[];
}

export interface WorkforceRoadmapSummary {
  tenantId: string | null;
  targetHeadcount: number;
  hiredCount: number;
  openVacanciesCount: number;
  urgentVacanciesCount: number;
  highVacanciesCount: number;
  normalVacanciesCount: number;
  onLeaveCount: number;
  inactiveCount: number;
  occupancyRatePercent: number;
  fiveByTwoActiveRatio: number;
  targetEffectiveDailyActiveTotal: number;
  hiredEffectiveDailyActiveTotal: number;
  financialTotals: {
    hiredBasePayroll: number;
    hiredMonthlyOvertimeCost: number;
    hiredEstimatedTotalCompensation: number;
    targetBasePayroll: number;
    targetMonthlyOvertimeCost: number;
    targetEstimatedTotalCompensation: number;
  };
  sectors: SectorWorkforceRoadmapSummary[];
  sectorsNeedingExternalRelief: string[];
  checklistCoverage: {
    perSlot: SlotChecklistCoverageItem[];
    openVacancyTasksAtRisk: Array<{
      slotId: string;
      slotCode: string;
      roleTitle: string;
      sectorName: string;
      urgency: VacancyUrgency | null;
      templateId: string;
      templateTitle: string;
      tasksCount: number;
    }>;
    totalTemplatesMapped: number;
    totalTasksMapped: number;
    tasksAssignedToOpenVacanciesCount: number;
    unassignedTemplates: Array<{ id: string; title: string; tasksCount: number }>;
  };
  hiringRoadmapQueue: Array<{
    slotId: string;
    slotCode: string;
    roleTitle: string;
    sectorId: string;
    sectorName: string;
    shiftWindow: string;
    urgency: VacancyUrgency;
    tasksWaitingCount: number;
    blocksSector5x2Rotation: boolean;
  }>;
  mindMapRoot: MindMapRoadmapNode;
}

export interface CalendarDayMeta {
  dateISO: string;
  dayOfMonth: number;
  /** 0 = Sunday .. 6 = Saturday */
  dayOfWeek: number;
  weekdayKey: WeekdayKey;
  isWeekend: boolean;
}

export interface ScheduleSlotSnapshot {
  id: string;
  slotCode: string;
  sectorId: string;
  sectorName: string;
  cargoId: string | null;
  roleTitle: string;
  status: WorkforceSlotStatus;
  collaboratorName: string | null;
  regime: WorkScaleRegime;
  contractualStartTime: string;
  contractualEndTime: string;
  breakMinutes: number;
  isLeadership: boolean;
  criticalRoleGroup: string | null;
  roleAffinityGroup: string | null;
}

export interface ScheduleDayCell {
  slotId: string;
  dateISO: string;
  state: ScheduleCellState;
  customStartTime: string | null;
  customEndTime: string | null;
  customBreakMinutes: number | null;
  /** Slot ID of the colleague covering this person's day off */
  coveredBySlotId: string | null;
  /** Slot IDs whose off-day this collaborator is covering on dateISO */
  coversForSlotIds: string[];
  notes: string;
}

export interface UncoveredOffDayItem {
  dateISO: string;
  weekdayKey: WeekdayKey;
  slotId: string;
  slotCode: string;
  collaboratorName: string | null;
  roleTitle: string;
  sectorId: string;
  sectorName: string;
  state: ScheduleCellState;
  shiftWindow: string;
}

export interface SimulationPatternSummary {
  simulatedSlotIds: string[];
  totalOffDays: number;
  coveredOffDays: number;
  uncoveredOffDaysCount: number;
  pairedReliefCount: number;
  uncoveredOffDays: UncoveredOffDayItem[];
}

export interface MonthlyWorkforceSchedule {
  tenantId: string;
  unitId: string | null;
  /** Format 'YYYY-MM' */
  yearMonth: string;
  status: MonthlyScheduleStatus;
  days: CalendarDayMeta[];
  slotOrder: string[];
  slotSnapshots: Record<string, ScheduleSlotSnapshot>;
  /** Indexed by cells[slotId][dateISO] */
  cells: Record<string, Record<string, ScheduleDayCell>>;
  simulationSummary?: SimulationPatternSummary | null;
  updatedAt?: string;
}

export interface HydrateMonthScheduleParams {
  tenantId?: string;
  unitId?: string | null;
  yearMonth: string;
  slots?: ReadonlyArray<Partial<WorkforceSlot> | Record<string, unknown>>;
  savedCells?: Record<string, Record<string, Partial<ScheduleDayCell> | Record<string, unknown>>> | null;
  savedStatus?: string | null;
}

export interface SetDayCellPatch {
  state?: ScheduleCellState;
  customStartTime?: string | null;
  customEndTime?: string | null;
  customBreakMinutes?: number | null;
  coveredBySlotId?: string | null;
  notes?: string;
}

export interface AssignOffDayReliefOptions {
  slots?: WorkforceSlot[];
  /** Allow assigning relief across different sectors (default false) */
  allowCrossSector?: boolean;
  /** Allow assigning an open_vacancy slot as planned relief cover (default false) */
  allowOpenVacancyCover?: boolean;
  /** Automatically mark offSlotId cell as 'off' if currently 'unset' (default true) */
  autoMarkOffIfUnset?: boolean;
  /** Automatically mark coveringSlotId cell as 'cover' if currently 'unset' (default true) */
  autoMarkWorkingIfUnset?: boolean;
}

export interface AssignOffDayReliefResult {
  ok: boolean;
  schedule: MonthlyWorkforceSchedule;
  errorCode: ReliefValidationErrorCode | null;
  errorMessage: string | null;
  warnings: string[];
}

export interface SuggestReliefCandidatesOptions {
  includeCrossSector?: boolean;
  includeOpenVacancies?: boolean;
}

export interface ReliefCandidateSuggestion {
  slotId: string;
  slotCode: string;
  collaboratorName: string | null;
  roleTitle: string;
  sectorId: string;
  sectorName: string;
  status: WorkforceSlotStatus;
  isOpenVacancy: boolean;
  cellStateOnDate: ScheduleCellState;
  sameSector: boolean;
  exactShiftMatch: boolean;
  shiftOverlapMinutes: number;
  shiftOverlapPercent: number;
  existingCoversOnDate: number;
  monthlyCoverCount: number;
  score: number;
  reasons: string[];
}

export interface Simulate5x2MonthOptions {
  tenantId?: string;
  unitId?: string | null;
  /** Include open_vacancy slots in the simulated schedule and relief pool (default false) */
  includeOpenVacancies?: boolean;
  /** Allow cross-sector relief pairing during simulation (default false) */
  allowCrossSectorRelief?: boolean;
  /** Mark first weekly rest day as 'dsr' and second as 'off' (default true; if false, both 'off') */
  distinguishDsrAndOff?: boolean;
}

export interface CriticalRoleCollisionItem {
  dateISO: string;
  weekdayKey: WeekdayKey;
  groupKey: string;
  groupLabel: string;
  severity: 'critical' | 'warning';
  collidingSlots: Array<{
    slotId: string;
    slotCode: string;
    collaboratorName: string | null;
    roleTitle: string;
    sectorName: string;
    state: ScheduleCellState;
  }>;
  message: string;
}

export interface DailySectorHeadcountAuditItem {
  dateISO: string;
  weekdayKey: WeekdayKey;
  sectorId: string;
  sectorName: string;
  targetSlotsCount: number;
  hiredSlotsCount: number;
  openVacanciesCount: number;
  activeWorkingCount: number;
  coveringCount: number;
  offCount: number;
  absenceOrVacationCount: number;
  unsetCount: number;
  minRequiredActive: number;
  isUnderstaffed: boolean;
  uncoveredOperatingWindows: TimeIntervalWindow[];
}

export interface OpenVacancyBottleneckAuditItem {
  sectorId: string;
  sectorName: string;
  openVacanciesCount: number;
  urgentVacanciesCount: number;
  vacancySlotIds: string[];
  vacancyRoles: string[];
  uncoveredOffDaysInSector: number;
  uncoveredShiftWindows: TimeIntervalWindow[];
  impactSummary: string;
}

export interface CollaboratorMonthlyActualHoursItem {
  slotId: string;
  slotCode: string;
  profileId: string | null;
  collaboratorName: string | null;
  roleTitle: string;
  sectorId: string;
  sectorName: string;
  status: WorkforceSlotStatus;
  regime: WorkScaleRegime;
  workedDaysCount: number;
  holidayWorkedDaysCount: number;
  coverDaysCount: number;
  offDaysCount: number;
  vacationDaysCount: number;
  absenceDaysCount: number;
  unsetDaysCount: number;
  actualNormalMinutes: number;
  actualNormalHours: number;
  actualOvertimeMinutes: number;
  actualOvertimeHours: number;
  actualNetMinutes: number;
  actualNetHours: number;
  baseSalary: number;
  hourlyNormalRate: number;
  hourlyOvertimeRate: number;
  actualOvertimeBaseValue: number;
  actualOvertimeDsrValue: number;
  actualOvertimeValue: number;
  actualEstimatedTotalCompensation: number;
}

export interface MonthScheduleAuditOptions {
  /** Optional ISO dates ('YYYY-MM-DD') treated as holidays for 100% overtime multiplier */
  holidayDates?: string[];
  /** Custom critical role collision groups (slotIds that should not be off together) */
  criticalRoleGroups?: Array<{
    groupKey: string;
    groupLabel: string;
    slotIds: string[];
    maxSimultaneousOff?: number;
  }>;
}

export interface MonthScheduleAuditReport {
  yearMonth: string;
  scheduleStatus: MonthlyScheduleStatus;
  isScheduleEmpty: boolean;
  dailySectorHeadcount: DailySectorHeadcountAuditItem[];
  uncoveredOffDays: UncoveredOffDayItem[];
  openVacancyBottlenecks: OpenVacancyBottleneckAuditItem[];
  criticalRoleCollisions: CriticalRoleCollisionItem[];
  collaboratorMonthlyHours: CollaboratorMonthlyActualHoursItem[];
  summary: {
    totalCalendarDays: number;
    totalScheduledWorkDays: number;
    totalOffDays: number;
    coveredOffDaysCount: number;
    uncoveredOffDaysCount: number;
    offDayCoverageRatePercent: number;
    criticalCollisionsCount: number;
    openVacancyBottlenecksCount: number;
    understaffedSectorDaysCount: number;
    totalActualNormalHours: number;
    totalActualOvertimeHours: number;
    totalActualOvertimeCost: number;
    totalEstimatedPayrollWithOvertime: number;
  };
}

export interface BuildReferenceBlueprintOptions {
  tenantId?: string;
  unitId?: string | null;
  unitName?: string;
  regime?: WorkScaleRegime;
  weeklyLegalHours?: number;
  legalDailyMinutes?: number | null;
  breakMinutes?: number;
  existingSectors?: Array<{ id: string; name: string; unit_id?: string | null }>;
  existingCargos?: Array<{ id: string; name: string; salary?: number | null }>;
  existingProfiles?: Array<{
    id: string;
    name: string;
    email?: string;
    phone?: string;
    pin?: string;
    cargo_id?: string | null;
  }>;
}

export interface ReferenceWorkforceBlueprint {
  tenantId: string;
  unitId: string | null;
  slots: WorkforceSlot[];
  sectorOperatingHours: SectorOperatingWindow[];
}
