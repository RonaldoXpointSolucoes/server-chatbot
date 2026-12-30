import type {
  AssignOffDayReliefOptions,
  AssignOffDayReliefResult,
  BuildReferenceBlueprintOptions,
  CalendarDayMeta,
  ChecklistTemplateRef,
  HydrateMonthScheduleParams,
  MonthScheduleAuditOptions,
  MonthScheduleAuditReport,
  MonthlyWorkforceSchedule,
  ReferenceWorkforceBlueprint,
  ReliefCandidateSuggestion,
  ScheduleCellState,
  ScheduleDayCell,
  SectorOperatingWindow,
  SetDayCellPatch,
  Simulate5x2MonthOptions,
  SuggestReliefCandidatesOptions,
  TimeIntervalWindow,
  WeekdayKey,
  WorkScaleRegime,
  WorkforceRoadmapSummary,
  WorkforceSlot,
  WorkforceSlotHoursAndCostOptions,
  WorkforceSlotHoursAndCostResult
} from '../types/hrWorkforce';

export type * from '../types/hrWorkforce';

export declare const DEFAULT_WEEKS_PER_MONTH: number;
export declare const FIVE_BY_TWO_ACTIVE_RATIO: number;
export declare const DEFAULT_CLT_WEEKLY_HOURS: number;
export declare const DEFAULT_CLT_MONTHLY_DIVISOR: number;
export declare const DEFAULT_OVERTIME_RATE_WEEKDAY: number;
export declare const DEFAULT_OVERTIME_RATE_HOLIDAY: number;
export declare const WEEKDAY_KEYS_BY_UTC_DAY: readonly WeekdayKey[];

export declare const BURGUER_PLUS_TENANT_ID: string;
export declare const BURGUER_PLUS_REFERENCE_SLOTS: readonly WorkforceSlot[];
export declare const BURGUER_PLUS_REFERENCE_SECTOR_HOURS: readonly SectorOperatingWindow[];

export declare function normalizeTextKey(raw: unknown): string;
export declare function parseTimeToMinutes(timeStr: string): number | null;
export declare function normalizeTimeHHMM(rawTime: unknown, fallback?: string): string;
export declare function formatMinutesToHHMM(totalMinutes: number): string;
export declare function formatDurationMinutes(totalMinutes: number): string;
export declare function computeShiftSpanMinutes(startTime: string, endTime: string): number;
export declare function computeTotalBreakMinutes(slotOrShift: Record<string, unknown> | Partial<WorkforceSlot>): number;
export declare function computeUncoveredTimeWindows(
  openTime: string,
  closeTime: string,
  coveredShifts?: Array<{ startTime: string; endTime: string }>
): TimeIntervalWindow[];
export declare function computeShiftOverlapMinutes(
  startA: string,
  endA: string,
  startB: string,
  endB: string
): number;

export declare function normalizeWorkforceSlot(
  raw: Partial<WorkforceSlot> | Record<string, unknown>,
  index?: number
): WorkforceSlot;

export declare function resolveSlotLegalScheduleParams(
  rawSlot: Partial<WorkforceSlot> | Record<string, unknown>,
  options?: WorkforceSlotHoursAndCostOptions
): {
  regime: WorkScaleRegime;
  weeklyLegalHours: number;
  workDaysPerWeek: number;
  offDaysPerWeek: number;
  legalDailyMinutes: number;
};

export declare function calculateWorkforceSlotHoursAndCost(
  rawSlot: Partial<WorkforceSlot> | Record<string, unknown>,
  options?: WorkforceSlotHoursAndCostOptions
): WorkforceSlotHoursAndCostResult;

export declare function buildWorkforceRoadmapSummary(params?: {
  tenantId?: string | null;
  slots?: ReadonlyArray<Partial<WorkforceSlot> | Record<string, unknown>>;
  sectorOperatingHours?: ReadonlyArray<Partial<SectorOperatingWindow> | Record<string, unknown>>;
  checklistTemplates?: ReadonlyArray<Partial<ChecklistTemplateRef> | Record<string, unknown>>;
}): WorkforceRoadmapSummary;

export declare function isWorkCellState(state: ScheduleCellState | string): boolean;
export declare function isOffCellState(state: ScheduleCellState | string): boolean;
export declare function isUnavailableForCoverState(state: ScheduleCellState | string): boolean;
export declare function buildMonthCalendarDays(yearMonth: string): CalendarDayMeta[];

export declare function createEmptyMonthSchedule(params: {
  tenantId?: string;
  unitId?: string | null;
  yearMonth: string;
  slots?: ReadonlyArray<Partial<WorkforceSlot> | Record<string, unknown>>;
}): MonthlyWorkforceSchedule;

export declare function hydrateMonthSchedule(
  params: HydrateMonthScheduleParams
): MonthlyWorkforceSchedule;

export declare function getDayCell(
  schedule: MonthlyWorkforceSchedule,
  slotId: string,
  dateISO: string
): ScheduleDayCell;

export declare function setDayCell(
  schedule: MonthlyWorkforceSchedule,
  slotId: string,
  dateISO: string,
  patch?: SetDayCellPatch
): MonthlyWorkforceSchedule;

export declare function assignOffDayRelief(
  schedule: MonthlyWorkforceSchedule,
  dateISO: string,
  offSlotId: string,
  coveringSlotId: string | null,
  options?: AssignOffDayReliefOptions
): AssignOffDayReliefResult;

export declare function suggestReliefCandidates(
  slots: ReadonlyArray<Partial<WorkforceSlot> | Record<string, unknown>>,
  schedule: MonthlyWorkforceSchedule,
  dateISO: string,
  offSlotId: string,
  options?: SuggestReliefCandidatesOptions
): ReliefCandidateSuggestion[];

export declare function simulate5x2MonthPattern(
  slots: ReadonlyArray<Partial<WorkforceSlot> | Record<string, unknown>>,
  yearMonth: string,
  options?: Simulate5x2MonthOptions
): MonthlyWorkforceSchedule;

export declare function swapSlotDays(
  schedule: MonthlyWorkforceSchedule,
  slotAId: string,
  slotBId: string,
  dateA: string,
  dateB: string
): MonthlyWorkforceSchedule;

export declare function applyWeekTemplateToMonth(
  schedule: MonthlyWorkforceSchedule,
  sourceWeekDates: string[],
  yearMonth: string
): MonthlyWorkforceSchedule;

export declare function clearMonthSchedule(
  schedule: MonthlyWorkforceSchedule
): MonthlyWorkforceSchedule;

export declare function evaluateMonthScheduleAudit(
  slots: ReadonlyArray<Partial<WorkforceSlot> | Record<string, unknown>>,
  schedule: MonthlyWorkforceSchedule,
  sectorOperatingHours?: ReadonlyArray<Partial<SectorOperatingWindow> | Record<string, unknown>>,
  options?: MonthScheduleAuditOptions
): MonthScheduleAuditReport;

export declare function buildReferenceWorkforceBlueprint(
  options?: BuildReferenceBlueprintOptions
): ReferenceWorkforceBlueprint;
