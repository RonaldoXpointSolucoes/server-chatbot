/**
 * Multi-Tenant SaaS HR Workforce, CLT/5x2 Overtime & Monthly Schedule Data Service.
 *
 * 100% Client-Side First (React + Supabase, zero `/server` dependencies).
 * Uses `masterSupabase` strictly scoped by `.eq('tenant_id', tenantId)` on every
 * read and write to avoid workspace-switcher RLS friction while enforcing strict
 * tenant isolation and preserving collaborator PINs and `tenant_users` RBAC intact.
 */

import type {
  ChecklistTemplateRef,
  LegislationRegimeKey,
  MonthlyScheduleStatus,
  MonthlyWorkforceSchedule,
  SectorOperatingWindow,
  SimulationPatternSummary,
  VacancyUrgency,
  WeekdayKey,
  WorkScaleRegime,
  WorkforceShiftBreak,
  WorkforceSlot,
  WorkforceSlotStatus
} from '../types/hrWorkforce.ts';

import {
  DEFAULT_CLT_LEGAL_DAILY_MINUTES,
  DEFAULT_CLT_MONTHLY_DIVISOR,
  DEFAULT_CLT_WEEKLY_HOURS,
  DEFAULT_LEGISLATION_REGIME,
  DEFAULT_NIGHT_SHIFT_END,
  DEFAULT_NIGHT_SHIFT_RATE,
  DEFAULT_NIGHT_SHIFT_START,
  clearMonthSchedule,
  computeTotalBreakMinutes,
  createEmptyMonthSchedule,
  hydrateMonthSchedule,
  normalizeTextKey,
  normalizeTimeHHMM,
  normalizeWorkforceSlot,
  resolveLegislationRegimePreset
} from '../utils/hrWorkforceEngine.mjs';

export type HrTaxRegime = 'simples_nacional' | 'lucro_presumido' | 'lucro_real' | 'mei';

// ============================================================================
// Public Domain & DTO Interfaces
// ============================================================================

export interface HrServiceOptions {
  /** Optional Supabase client override (used for deterministic testing / DI) */
  client?: any;
}

export interface HrUnitRecord {
  id: string;
  tenantId: string;
  name: string;
  timezone: string | null;
  isActive: boolean;
}

export interface HrSectorRecord {
  id: string;
  tenantId: string;
  unitId: string | null;
  name: string;
  description: string | null;
  openTime: string;
  closeTime: string;
  operatingDays: WeekdayKey[];
  minActiveHeadcount: number;
  operatingWindows: Array<Record<string, unknown>>;
}

export interface HrCargoRecord {
  id: string;
  tenantId: string;
  sectorId: string | null;
  sectorName: string | null;
  name: string;
  startTime: string;
  endTime: string;
  workDays: WeekdayKey[];
  breakStartTime: string | null;
  breakEndTime: string | null;
  breaks: WorkforceShiftBreak[];
  shiftPeriod: string | null;
  salary: number | null;
  isActive: boolean;
  scaleRegime: WorkScaleRegime;
  legalWeeklyHours: number;
  legalDailyMinutes: number;
  monthlyDivisor: number;
  overtimeRateWeekday: number;
  overtimeRateHoliday: number;
  targetHeadcount: number;
}

export interface HrCollaboratorProfile {
  id: string;
  tenantId: string;
  name: string;
  email: string;
  phone: string | null;
  pin: string | null;
  role: string;
  isActive: boolean;
  cargoId: string | null;
  cargoName: string | null;
  baseSalary?: number | null;
  hireDate?: string | null;
  cpf?: string | null;
  lifecycleStatus?: string | null;
  unitIds: string[];
  sectorIds: string[];
  /** Read-only indicator matched from `tenant_users` without mutating `tenant_users` */
  hasChatLogin: boolean;
  chatRole: string | null;
}

export interface HrChecklistItemSummary {
  id: string;
  title: string;
  isRequired: boolean;
  sortOrder: number;
}

export interface HrChecklistRecord {
  id: string;
  tenantId: string;
  sectorId: string | null;
  sectorName: string | null;
  title: string;
  description: string | null;
  category: string | null;
  responsibleIds: string[];
  cargoIds: string[];
  isActive: boolean;
  tasksCount: number;
  items: HrChecklistItemSummary[];
}

export interface HrTenantSettingsRecord {
  id: string | null;
  tenantId: string;
  unitId: string | null;
  onboardingCompleted: boolean;
  legislationRegime: LegislationRegimeKey;
  legislationRegimeYear: number;
  defaultScaleRegime: WorkScaleRegime;
  legalWeeklyHours: number;
  legalDailyMinutes: number;
  monthlyDivisor: number;
  defaultBreakMinutes: number;
  overtimeRateWeekday: number;
  overtimeRateHoliday: number;
  estimatedDsrPercent: number;
  targetHeadcount: number;
  operatingDays: WeekdayKey[];
  closedWeekdays: WeekdayKey[];
  fixedDsrWeekday: WeekdayKey | null;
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
  preFilledFromCompanySchedule?: boolean;
  settings: Record<string, unknown>;
}

export interface TenantHrWorkspaceData {
  tenantId: string;
  activeUnitId: string | null;
  units: HrUnitRecord[];
  /** Sectors scoped to `activeUnitId` when units exist, otherwise all tenant sectors */
  sectors: HrSectorRecord[];
  /** All sectors across the tenant */
  allSectors: HrSectorRecord[];
  cargos: HrCargoRecord[];
  collaborators: HrCollaboratorProfile[];
  checklists: HrChecklistRecord[];
  settings: HrTenantSettingsRecord;
  slots: WorkforceSlot[];
  sectorOperatingHours: SectorOperatingWindow[];
  checklistTemplates: ChecklistTemplateRef[];
}

export interface ImportCollaboratorsToSlotsResult {
  importedCount: number;
  skippedExistingCount: number;
  createdSlots: WorkforceSlot[];
  allSlots: WorkforceSlot[];
}

export interface UpsertTenantHrSettingsPatch {
  onboardingCompleted?: boolean;
  legislationRegime?: LegislationRegimeKey;
  legislationRegimeYear?: number;
  defaultScaleRegime?: WorkScaleRegime;
  legalWeeklyHours?: number;
  legalDailyMinutes?: number;
  monthlyDivisor?: number;
  defaultBreakMinutes?: number;
  overtimeRateWeekday?: number;
  overtimeRateHoliday?: number;
  estimatedDsrPercent?: number;
  targetHeadcount?: number;
  operatingDays?: WeekdayKey[];
  closedWeekdays?: WeekdayKey[];
  fixedDsrWeekday?: WeekdayKey | null;
  nightShiftRate?: number;
  nightShiftStart?: string;
  nightShiftEnd?: string;
  applyReducedNightHour?: boolean;
  allowCct30MinBreak?: boolean;
  taxRegime?: HrTaxRegime;
  fgtsRate?: number;
  patronalInssRate?: number;
  vtMaxDiscountRate?: number;
  cctUnionName?: string | null;
  cctBaseMonth?: number | null;
  accountingOfficeName?: string | null;
  accountingOfficeEmail?: string | null;
  accountingOfficePhone?: string | null;
  settings?: Record<string, unknown>;
  /** Optional: propagate new legalWeeklyHours/legalDailyMinutes/monthlyDivisor to 5x2 slots & cargos */
  syncExistingSlotsAndCargos?: boolean;
  /** Optional: sync sectors operating_days with operatingDays */
  syncSectorOperatingDays?: boolean;
}

export interface UpsertSectorOperatingHoursPatch {
  name?: string;
  description?: string | null;
  openTime?: string;
  closeTime?: string;
  operatingDays?: WeekdayKey[];
  minActiveHeadcount?: number;
  operatingWindows?: Array<Record<string, unknown>>;
}

export interface CreateSectorForUnitInput {
  name: string;
  description?: string | null;
  openTime?: string;
  closeTime?: string;
  operatingDays?: WeekdayKey[];
  minActiveHeadcount?: number;
  operatingWindows?: Array<Record<string, unknown>>;
}

export interface UpsertWorkforceSlotCollaboratorInput {
  name?: string;
  email?: string | null;
  phone?: string | null;
  /**
   * Optional 5-digit Totem PIN. When omitted/null/empty on an existing profile,
   * the collaborator's existing PIN in `users_profiles` is strictly preserved.
   */
  pin?: string | null;
}

export interface UpsertWorkforceSlotInput {
  id?: string | null;
  unitId?: string | null;
  sectorId: string;
  cargoId?: string | null;
  /** Position title (accepts either `title` or `roleTitle`) */
  title?: string;
  roleTitle?: string;
  slotCode?: string | null;
  slotNumber?: number | null;
  sortOrder?: number | null;
  status?: WorkforceSlotStatus;
  urgency?: VacancyUrgency | null;
  vacancyUrgency?: VacancyUrgency | null;

  profileId?: string | null;
  collaborator?: UpsertWorkforceSlotCollaboratorInput | null;
  collaboratorName?: string | null;
  collaboratorEmail?: string | null;
  collaboratorPhone?: string | null;
  collaboratorPin?: string | null;

  regime?: WorkScaleRegime;
  scaleRegime?: WorkScaleRegime;
  weeklyLegalHours?: number;
  legalWeeklyHours?: number;
  legalDailyMinutes?: number | null;
  legalStartTime?: string | null;
  legalEndTime?: string | null;
  legalBreakMinutes?: number | null;

  contractualStartTime?: string;
  contractualEndTime?: string;
  breakMinutes?: number | null;
  breakStartTime?: string | null;
  breakEndTime?: string | null;
  breaks?: WorkforceShiftBreak[];
  workDays?: WeekdayKey[];

  baseSalary?: number | null;
  monthlyDivisor?: number;
  overtimeRateWeekday?: number;
  overtimeRateHoliday?: number;
  estimatedDsrPercent?: number;

  checklistIds?: string[];
  reliefPartnerSlotIds?: string[];
  isLeadership?: boolean;
  criticalRoleGroup?: string | null;
  roleAffinityGroup?: string | null;
  notes?: string | null;
  metadata?: Record<string, unknown>;
  /** Automatically find or create a matching cargo when cargoId is omitted (default true) */
  autoEnsureCargo?: boolean;
}

export interface DeleteWorkforceSlotResult {
  deleted: boolean;
  slotId: string;
}

export interface HireCollaboratorIntoVacancyInput {
  slotId: string;
  existingProfileId?: string | null;
  newCollaborator?: {
    name: string;
    email?: string | null;
    phone?: string | null;
    pin?: string | null;
  } | null;
  baseSalary?: number | null;
  contractualStartTime?: string;
  contractualEndTime?: string;
  breakMinutes?: number;
  notes?: string;
}

export interface HireCollaboratorIntoVacancyResult {
  slot: WorkforceSlot;
  collaborator: HrCollaboratorProfile;
  updatedChecklistIds: string[];
}

export interface SaveMonthlyScheduleOptions extends HrServiceOptions {
  updatedBy?: string | null;
  metadata?: Record<string, unknown>;
}

// ============================================================================
// Internal Constants & Helpers
// ============================================================================

const VALID_WEEKDAYS = new Set<WeekdayKey>(['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sab']);
const ALL_CANONICAL_WEEKDAYS: WeekdayKey[] = ['seg', 'ter', 'qua', 'qui', 'sex', 'sab', 'dom'];
const DEFAULT_OPERATING_DAYS: WeekdayKey[] = ['seg', 'ter', 'qua', 'qui', 'sex', 'sab'];
const DEFAULT_5X2_WORK_DAYS: WeekdayKey[] = ['seg', 'ter', 'qua', 'qui', 'sex'];
const VALID_LEGISLATION_KEYS = new Set<LegislationRegimeKey>([
  'ec141_2026_42h',
  'ec141_2027_40h',
  'legacy_44h',
  'cct_custom'
]);
const VALID_TAX_REGIMES = new Set<HrTaxRegime>([
  'simples_nacional',
  'lucro_presumido',
  'lucro_real',
  'mei'
]);
const FIVE_DIGIT_PIN_REGEX = /^[0-9]{5}$/;
const YEAR_MONTH_REGEX = /^[0-9]{4}-(0[1-9]|1[0-2])$/;
const SYNTHETIC_TOTEM_PROFILE_REGEX = /^equipe\s+geral\b/i;

let cachedDefaultClient: any = null;
let overrideDefaultClient: any = null;

/**
 * Sets or clears an explicit Supabase client override (useful for unit tests).
 */
export function setHrWorkforceSupabaseClient(client: any | null): void {
  overrideDefaultClient = client;
}

async function resolveSupabaseClient(options?: HrServiceOptions): Promise<any> {
  if (options?.client) return options.client;
  if (overrideDefaultClient) return overrideDefaultClient;
  if (cachedDefaultClient) return cachedDefaultClient;

  if (typeof window !== 'undefined' || typeof import.meta.env?.VITE_SUPABASE_URL === 'string') {
    const mod = await import('./supabase');
    cachedDefaultClient = mod.masterSupabase || mod.supabase;
    return cachedDefaultClient;
  }

  const proc = (globalThis as unknown as { process?: { env?: Record<string, string | undefined> } }).process;
  const url = proc?.env?.VITE_SUPABASE_URL?.trim();
  const key = (proc?.env?.SUPABASE_SERVICE_ROLE_KEY || proc?.env?.VITE_SUPABASE_ANON_KEY)?.trim();
  if (!url || !key) {
    throw new Error('Credenciais do Supabase ausentes para inicializar hrWorkforceService.');
  }
  const { createClient } = await import('@supabase/supabase-js');
  cachedDefaultClient = createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false }
  });
  return cachedDefaultClient;
}

function generateUuid(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (ch) => {
    const r = (Math.random() * 16) | 0;
    const v = ch === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

function requireTenantId(tenantId: unknown): string {
  const clean = String(tenantId ?? '').trim();
  if (!clean) {
    throw new Error('Identificador da empresa (tenant_id) é obrigatório nas operações de RH.');
  }
  return clean;
}

function requireYearMonth(yearMonth: unknown): string {
  const clean = String(yearMonth ?? '').trim();
  if (!YEAR_MONTH_REGEX.test(clean)) {
    throw new Error(`Competência mensal inválida ("${clean}"). Utilize o formato YYYY-MM.`);
  }
  return clean;
}

export function isSyntheticTotemSharedProfile(profile: { name?: string | null; pin?: string | null } | null | undefined): boolean {
  if (!profile) return false;
  const name = String(profile.name ?? '').trim();
  return SYNTHETIC_TOTEM_PROFILE_REGEX.test(name);
}

function normalizeWeekdays(raw: unknown, fallback: WeekdayKey[] = DEFAULT_OPERATING_DAYS): WeekdayKey[] {
  if (!Array.isArray(raw)) return [...fallback];
  const out: WeekdayKey[] = [];
  for (const item of raw) {
    const key = String(item ?? '').trim().toLowerCase().slice(0, 3) as WeekdayKey;
    if (VALID_WEEKDAYS.has(key) && !out.includes(key)) {
      out.push(key);
    }
  }
  return out.length > 0 ? out : [...fallback];
}

function normalizeClosedWeekdays(raw: unknown): WeekdayKey[] {
  if (!Array.isArray(raw)) return [];
  const out: WeekdayKey[] = [];
  for (const item of raw) {
    const key = String(item ?? '').trim().toLowerCase().slice(0, 3) as WeekdayKey;
    if (VALID_WEEKDAYS.has(key) && !out.includes(key)) {
      out.push(key);
    }
  }
  return out;
}

function normalizeSingleWeekdayKey(raw: unknown): WeekdayKey | null {
  if (raw === undefined || raw === null || raw === '') return null;
  const key = String(raw).trim().toLowerCase().slice(0, 3) as WeekdayKey;
  return VALID_WEEKDAYS.has(key) ? key : null;
}

function normalizeLegislationRegime(
  raw: unknown,
  fallback: LegislationRegimeKey = DEFAULT_LEGISLATION_REGIME
): LegislationRegimeKey {
  const val = String(raw ?? '').trim() as LegislationRegimeKey;
  if (VALID_LEGISLATION_KEYS.has(val)) return val;
  return fallback;
}

function normalizeTaxRegime(raw: unknown, fallback: HrTaxRegime = 'simples_nacional'): HrTaxRegime {
  const val = String(raw ?? '').trim().toLowerCase() as HrTaxRegime;
  if (VALID_TAX_REGIMES.has(val)) return val;
  return fallback;
}

function matchPortugueseDayNameToKey(rawDayLabel: unknown): WeekdayKey | null {
  const norm = normalizeTextKey(rawDayLabel);
  if (!norm) return null;
  if (norm.startsWith('DOM') || norm.startsWith('SUN')) return 'dom';
  if (norm.startsWith('SEG') || norm.startsWith('MON')) return 'seg';
  if (norm.startsWith('TER') || norm.startsWith('TUE')) return 'ter';
  if (norm.startsWith('QUA') || norm.startsWith('WED')) return 'qua';
  if (norm.startsWith('QUI') || norm.startsWith('THU')) return 'qui';
  if (norm.startsWith('SEX') || norm.startsWith('FRI')) return 'sex';
  if (norm.startsWith('SAB') || norm.startsWith('SAT')) return 'sab';
  return null;
}

/**
 * Extracts closedWeekdays, operatingDays, and fixedDsrWeekday from `companies.settings`
 * (`horarios_estrutura` array or weekday map) so any SaaS tenant gets smart pre-filled defaults.
 */
export function inferScheduleDaysFromCompanySettings(companySettings: unknown): {
  hasScheduleInfo: boolean;
  closedWeekdays: WeekdayKey[];
  operatingDays: WeekdayKey[];
  fixedDsrWeekday: WeekdayKey | null;
} {
  if (!companySettings || typeof companySettings !== 'object') {
    return {
      hasScheduleInfo: false,
      closedWeekdays: [],
      operatingDays: [...ALL_CANONICAL_WEEKDAYS],
      fixedDsrWeekday: null
    };
  }

  const root = companySettings as Record<string, unknown>;
  const horarios =
    root.horarios_estrutura ??
    root.horariosEstrutura ??
    root.business_hours ??
    root.operating_hours ??
    null;

  const dayOpenMap = new Map<WeekdayKey, boolean>();

  if (Array.isArray(horarios)) {
    for (const item of horarios) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Record<string, unknown>;
      const dayKey = matchPortugueseDayNameToKey(rec.dia ?? rec.day ?? rec.weekday ?? rec.nome);
      if (!dayKey) continue;
      const openVal = rec.aberto ?? rec.open ?? rec.isOpen ?? rec.ativo ?? true;
      dayOpenMap.set(dayKey, Boolean(openVal));
    }
  } else if (horarios && typeof horarios === 'object') {
    for (const [k, val] of Object.entries(horarios as Record<string, unknown>)) {
      const dayKey = matchPortugueseDayNameToKey(k);
      if (!dayKey) continue;
      if (typeof val === 'boolean') {
        dayOpenMap.set(dayKey, val);
      } else if (val && typeof val === 'object') {
        const rec = val as Record<string, unknown>;
        const openVal = rec.aberto ?? rec.open ?? rec.isOpen ?? rec.ativo ?? true;
        dayOpenMap.set(dayKey, Boolean(openVal));
      }
    }
  }

  if (dayOpenMap.size === 0) {
    return {
      hasScheduleInfo: false,
      closedWeekdays: [],
      operatingDays: [...ALL_CANONICAL_WEEKDAYS],
      fixedDsrWeekday: null
    };
  }

  const closedWeekdays: WeekdayKey[] = [];
  const operatingDays: WeekdayKey[] = [];

  for (const key of ALL_CANONICAL_WEEKDAYS) {
    const isOpen = dayOpenMap.has(key) ? Boolean(dayOpenMap.get(key)) : true;
    if (isOpen) {
      operatingDays.push(key);
    } else {
      closedWeekdays.push(key);
    }
  }

  const fixedDsrWeekday: WeekdayKey | null = closedWeekdays.includes('dom')
    ? 'dom'
    : closedWeekdays[0] ?? null;

  return {
    hasScheduleInfo: true,
    closedWeekdays,
    operatingDays: operatingDays.length > 0 ? operatingDays : ['seg', 'ter', 'qua', 'qui', 'sex', 'sab'],
    fixedDsrWeekday
  };
}

function normalizeRegime(raw: unknown, fallback: WorkScaleRegime = '5x2'): WorkScaleRegime {
  const val = String(raw ?? '').trim() as WorkScaleRegime;
  if (val === '5x2' || val === '6x1' || val === '12x36' || val === 'custom') return val;
  return fallback;
}

function normalizeSlotStatus(raw: unknown, fallback: WorkforceSlotStatus = 'hired'): WorkforceSlotStatus {
  const val = String(raw ?? '').trim() as WorkforceSlotStatus;
  if (val === 'hired' || val === 'open_vacancy' || val === 'on_leave' || val === 'inactive') return val;
  return fallback;
}

function normalizeUrgency(raw: unknown, fallback: VacancyUrgency = 'normal'): VacancyUrgency {
  const val = String(raw ?? '').trim() as VacancyUrgency;
  if (val === 'urgent' || val === 'high' || val === 'normal') return val;
  return fallback;
}

function normalizeScheduleStatusFromDb(raw: unknown): MonthlyScheduleStatus {
  const val = String(raw ?? '').trim();
  if (val === 'draft_empty' || val === 'draft_editing' || val === 'simulated' || val === 'published') {
    return val;
  }
  if (val === 'draft') return 'draft_editing';
  if (val === 'archived') return 'published';
  return 'draft_empty';
}

function normalizeBreaksArray(raw: unknown): WorkforceShiftBreak[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((b: any, idx: number) => {
    const startTime = b?.startTime ?? b?.start_time ?? '';
    const endTime = b?.endTime ?? b?.end_time ?? '';
    const durationRaw = b?.durationMinutes ?? b?.duration_minutes;
    return {
      id: String(b?.id || `brk-${idx + 1}`),
      title: String(b?.title || 'Intervalo'),
      startTime: startTime ? normalizeTimeHHMM(startTime, '') : '',
      endTime: endTime ? normalizeTimeHHMM(endTime, '') : '',
      ...(Number.isFinite(Number(durationRaw)) && Number(durationRaw) > 0
        ? { durationMinutes: Math.round(Number(durationRaw)) }
        : {})
    };
  });
}

function normalizeUuidArray(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const v of raw) {
    const id = String(v ?? '').trim();
    if (id && !seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

function slugifyEmailLocalPart(name: string): string {
  const base = normalizeTextKey(name)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '.')
    .replace(/^\.+|\.+$/g, '');
  return base || 'colaborador';
}

function unwrapQuery<T>(res: { data: T; error: any }, context: string): T {
  if (res?.error) {
    const msg = res.error?.message || JSON.stringify(res.error);
    throw new Error(`[HR Multi-Tenant] Falha em ${context}: ${msg}`);
  }
  return res.data;
}

function mapUnitRow(row: any): HrUnitRecord {
  return {
    id: String(row.id),
    tenantId: String(row.tenant_id),
    name: String(row.name || 'Unidade Principal'),
    timezone: row.timezone ? String(row.timezone) : null,
    isActive: row.is_active !== false
  };
}

function mapSectorRow(row: any): HrSectorRecord {
  return {
    id: String(row.id),
    tenantId: String(row.tenant_id),
    unitId: row.unit_id ? String(row.unit_id) : null,
    name: String(row.name || 'GERAL').trim(),
    description: row.description != null ? String(row.description) : null,
    openTime: normalizeTimeHHMM(row.open_time, '08:00'),
    closeTime: normalizeTimeHHMM(row.close_time, '23:00'),
    operatingDays: normalizeWeekdays(row.operating_days, DEFAULT_OPERATING_DAYS),
    minActiveHeadcount: Math.max(1, Number(row.min_active_headcount) || 1),
    operatingWindows: Array.isArray(row.operating_windows) ? row.operating_windows : []
  };
}

function mapCargoRow(row: any, sectorsById: Map<string, HrSectorRecord>): HrCargoRecord {
  const sectorId = row.sector_id ? String(row.sector_id) : null;
  const sector = sectorId ? sectorsById.get(sectorId) : undefined;
  const legalWeeklyHours =
    Number(row.legal_weekly_hours) > 0 ? Number(row.legal_weekly_hours) : DEFAULT_CLT_WEEKLY_HOURS;
  const scaleRegime = normalizeRegime(row.scale_regime, '5x2');
  const defaultLegalDaily =
    scaleRegime === '6x1'
      ? Math.round((legalWeeklyHours * 60) / 6)
      : Math.round((legalWeeklyHours * 60) / 5);

  return {
    id: String(row.id),
    tenantId: String(row.tenant_id),
    sectorId,
    sectorName: sector?.name ?? null,
    name: String(row.name || 'Operador').trim(),
    startTime: normalizeTimeHHMM(row.start_time, '08:00'),
    endTime: normalizeTimeHHMM(row.end_time, '18:00'),
    workDays: normalizeWeekdays(row.work_days, DEFAULT_5X2_WORK_DAYS),
    breakStartTime: row.break_start_time ? normalizeTimeHHMM(row.break_start_time, '') : null,
    breakEndTime: row.break_end_time ? normalizeTimeHHMM(row.break_end_time, '') : null,
    breaks: normalizeBreaksArray(row.breaks),
    shiftPeriod: row.shift_period != null ? String(row.shift_period) : null,
    salary: row.salary !== null && row.salary !== undefined && row.salary !== '' ? Number(row.salary) : null,
    isActive: row.is_active !== false && row.shift_period !== 'inactive',
    scaleRegime,
    legalWeeklyHours,
    legalDailyMinutes: Number(row.legal_daily_minutes) > 0 ? Number(row.legal_daily_minutes) : defaultLegalDaily,
    monthlyDivisor:
      Number(row.monthly_divisor) > 0 ? Number(row.monthly_divisor) : DEFAULT_CLT_MONTHLY_DIVISOR,
    overtimeRateWeekday: Number(row.overtime_rate_weekday) > 0 ? Number(row.overtime_rate_weekday) : 1.5,
    overtimeRateHoliday: Number(row.overtime_rate_holiday) > 0 ? Number(row.overtime_rate_holiday) : 2.0,
    targetHeadcount: Math.max(1, Number(row.target_headcount) || 1)
  };
}

function mapTenantSettingsRow(
  row: any | null,
  tenantId: string,
  unitId: string | null,
  fallbackTargetHeadcount = 0,
  companySettings?: unknown
): HrTenantSettingsRecord {
  const companyInferred = inferScheduleDaysFromCompanySettings(companySettings);

  if (!row) {
    const preFilledClosed = companyInferred.hasScheduleInfo ? companyInferred.closedWeekdays : [];
    const preFilledOperating = companyInferred.hasScheduleInfo
      ? companyInferred.operatingDays
      : [...DEFAULT_OPERATING_DAYS];
    const preFilledFixedDsr = companyInferred.hasScheduleInfo
      ? companyInferred.fixedDsrWeekday
      : null;

    return {
      id: null,
      tenantId,
      unitId,
      onboardingCompleted: false,
      legislationRegime: DEFAULT_LEGISLATION_REGIME,
      legislationRegimeYear: 2026,
      defaultScaleRegime: '5x2',
      legalWeeklyHours: DEFAULT_CLT_WEEKLY_HOURS,
      legalDailyMinutes: DEFAULT_CLT_LEGAL_DAILY_MINUTES,
      monthlyDivisor: DEFAULT_CLT_MONTHLY_DIVISOR,
      defaultBreakMinutes: 60,
      overtimeRateWeekday: 1.5,
      overtimeRateHoliday: 2.0,
      estimatedDsrPercent: 0,
      targetHeadcount: fallbackTargetHeadcount,
      operatingDays: preFilledOperating,
      closedWeekdays: preFilledClosed,
      fixedDsrWeekday: preFilledFixedDsr,
      nightShiftRate: DEFAULT_NIGHT_SHIFT_RATE,
      nightShiftStart: DEFAULT_NIGHT_SHIFT_START,
      nightShiftEnd: DEFAULT_NIGHT_SHIFT_END,
      applyReducedNightHour: true,
      allowCct30MinBreak: false,
      taxRegime: 'simples_nacional',
      fgtsRate: 0.08,
      patronalInssRate: 0,
      vtMaxDiscountRate: 0.06,
      cctUnionName: null,
      cctBaseMonth: null,
      accountingOfficeName: null,
      accountingOfficeEmail: null,
      accountingOfficePhone: null,
      preFilledFromCompanySchedule: companyInferred.hasScheduleInfo && preFilledClosed.length > 0,
      settings: {}
    };
  }

  const onboardingCompleted = row.onboarding_completed === true;
  const legislationRegime = normalizeLegislationRegime(
    row.legislation_regime,
    DEFAULT_LEGISLATION_REGIME
  );
  const preset = resolveLegislationRegimePreset(legislationRegime);
  const legalWeeklyHours =
    Number(row.legal_weekly_hours) > 0 ? Number(row.legal_weekly_hours) : preset.weeklyLegalHours;
  const legalDailyMinutes =
    Number(row.legal_daily_minutes) > 0 ? Number(row.legal_daily_minutes) : preset.legalDailyMinutes;
  const monthlyDivisor =
    Number(row.monthly_divisor) > 0 ? Number(row.monthly_divisor) : preset.monthlyDivisor;

  let closedWeekdays = normalizeClosedWeekdays(row.closed_weekdays);
  let operatingDays = normalizeWeekdays(row.operating_days, DEFAULT_OPERATING_DAYS);
  let fixedDsrWeekday = normalizeSingleWeekdayKey(row.fixed_dsr_weekday);
  let preFilledFromCompanySchedule = false;

  // Smart Multi-Tenant Pre-Fill: if closed_weekdays is empty and !onboarding_completed,
  // auto-detect closed weekdays from companies.settings.horarios_estrutura!
  if (closedWeekdays.length === 0 && !onboardingCompleted && companyInferred.hasScheduleInfo) {
    if (companyInferred.closedWeekdays.length > 0) {
      closedWeekdays = [...companyInferred.closedWeekdays];
      operatingDays = [...companyInferred.operatingDays];
      fixedDsrWeekday = fixedDsrWeekday || companyInferred.fixedDsrWeekday;
      preFilledFromCompanySchedule = true;
    }
  } else if (closedWeekdays.length === 0 && operatingDays.length < 7) {
    // Also infer closedWeekdays when operating_days explicitly omits weekdays (e.g. ['seg'..'sab'] omits 'dom')
    const opSet = new Set(operatingDays);
    const missingDays = ALL_CANONICAL_WEEKDAYS.filter((d) => !opSet.has(d));
    if (missingDays.length > 0 && fixedDsrWeekday && missingDays.includes(fixedDsrWeekday)) {
      closedWeekdays = missingDays;
    }
  }

  return {
    id: row.id ? String(row.id) : null,
    tenantId: String(row.tenant_id || tenantId),
    unitId: row.unit_id ? String(row.unit_id) : null,
    onboardingCompleted,
    legislationRegime,
    legislationRegimeYear: Number(row.legislation_regime_year) || 2026,
    defaultScaleRegime: normalizeRegime(row.default_scale_regime, '5x2'),
    legalWeeklyHours,
    legalDailyMinutes,
    monthlyDivisor,
    defaultBreakMinutes:
      row.default_break_minutes !== null && row.default_break_minutes !== undefined
        ? Math.max(0, Number(row.default_break_minutes))
        : 60,
    overtimeRateWeekday: Number(row.overtime_rate_weekday) > 0 ? Number(row.overtime_rate_weekday) : 1.5,
    overtimeRateHoliday: Number(row.overtime_rate_holiday) > 0 ? Number(row.overtime_rate_holiday) : 2.0,
    estimatedDsrPercent: Math.max(0, Number(row.estimated_dsr_percent) || 0),
    targetHeadcount: Math.max(0, Number(row.target_headcount) || fallbackTargetHeadcount),
    operatingDays,
    closedWeekdays,
    fixedDsrWeekday,
    nightShiftRate:
      row.night_shift_rate !== null &&
      row.night_shift_rate !== undefined &&
      Number.isFinite(Number(row.night_shift_rate))
        ? Math.max(0, Number(row.night_shift_rate))
        : DEFAULT_NIGHT_SHIFT_RATE,
    nightShiftStart: normalizeTimeHHMM(row.night_shift_start, DEFAULT_NIGHT_SHIFT_START),
    nightShiftEnd: normalizeTimeHHMM(row.night_shift_end, DEFAULT_NIGHT_SHIFT_END),
    applyReducedNightHour: row.apply_reduced_night_hour !== false,
    allowCct30MinBreak: row.allow_cct_30min_break === true,
    taxRegime: normalizeTaxRegime(row.tax_regime, 'simples_nacional'),
    fgtsRate:
      row.fgts_rate !== null && row.fgts_rate !== undefined && Number.isFinite(Number(row.fgts_rate))
        ? Math.max(0, Number(row.fgts_rate))
        : 0.08,
    patronalInssRate:
      row.patronal_inss_rate !== null &&
      row.patronal_inss_rate !== undefined &&
      Number.isFinite(Number(row.patronal_inss_rate))
        ? Math.max(0, Number(row.patronal_inss_rate))
        : 0,
    vtMaxDiscountRate:
      row.vt_max_discount_rate !== null &&
      row.vt_max_discount_rate !== undefined &&
      Number.isFinite(Number(row.vt_max_discount_rate))
        ? Math.max(0, Number(row.vt_max_discount_rate))
        : 0.06,
    cctUnionName: row.cct_union_name ? String(row.cct_union_name).trim() : null,
    cctBaseMonth:
      row.cct_base_month !== null &&
      row.cct_base_month !== undefined &&
      Number(row.cct_base_month) >= 1 &&
      Number(row.cct_base_month) <= 12
        ? Number(row.cct_base_month)
        : null,
    accountingOfficeName: row.accounting_office_name
      ? String(row.accounting_office_name).trim()
      : null,
    accountingOfficeEmail: row.accounting_office_email
      ? String(row.accounting_office_email).trim()
      : null,
    accountingOfficePhone: row.accounting_office_phone
      ? String(row.accounting_office_phone).trim()
      : null,
    preFilledFromCompanySchedule,
    settings: row.settings && typeof row.settings === 'object' ? { ...row.settings } : {}
  };
}

function hydrateSlotFromDbRow(
  row: any,
  index: number,
  context: {
    unitsById: Map<string, HrUnitRecord>;
    sectorsById: Map<string, HrSectorRecord>;
    cargosById: Map<string, HrCargoRecord>;
    collaboratorsById: Map<string, HrCollaboratorProfile>;
  }
): WorkforceSlot {
  const unit = row.unit_id ? context.unitsById.get(String(row.unit_id)) : undefined;
  const sector = row.sector_id ? context.sectorsById.get(String(row.sector_id)) : undefined;
  const cargo = row.cargo_id ? context.cargosById.get(String(row.cargo_id)) : undefined;
  const collab = row.profile_id ? context.collaboratorsById.get(String(row.profile_id)) : undefined;

  const hasExplicitSlotSalary =
    row.base_salary !== null && row.base_salary !== undefined && row.base_salary !== '';
  const resolvedSalary = hasExplicitSlotSalary
    ? Number(row.base_salary)
    : cargo?.salary != null
      ? Number(cargo.salary)
      : 0;

  const rawMeta = row.metadata && typeof row.metadata === 'object' ? row.metadata : {};

  return normalizeWorkforceSlot(
    {
      ...row,
      id: String(row.id),
      tenantId: String(row.tenant_id),
      unitId: row.unit_id ? String(row.unit_id) : null,
      unitName: unit?.name,
      sectorId: row.sector_id ? String(row.sector_id) : sector?.id || '',
      sectorName: sector?.name || 'GERAL',
      cargoId: row.cargo_id ? String(row.cargo_id) : null,
      roleTitle: String(row.title || cargo?.name || 'Operador').trim(),
      status: normalizeSlotStatus(row.status, 'hired'),
      urgency: row.vacancy_urgency ? normalizeUrgency(row.vacancy_urgency, 'normal') : null,
      profileId: row.profile_id ? String(row.profile_id) : null,
      collaboratorName: collab?.name ?? null,
      collaboratorEmail: collab?.email ?? null,
      collaboratorPhone: collab?.phone ?? null,
      collaboratorPin: collab?.pin ?? null,
      regime: normalizeRegime(row.scale_regime, '5x2'),
      weeklyLegalHours:
        Number(row.legal_weekly_hours) > 0
          ? Number(row.legal_weekly_hours)
          : DEFAULT_CLT_WEEKLY_HOURS,
      legalDailyMinutes:
        row.legal_daily_minutes !== null && row.legal_daily_minutes !== undefined && Number(row.legal_daily_minutes) > 0
          ? Number(row.legal_daily_minutes)
          : null,
      legalStartTime: row.legal_start_time ? normalizeTimeHHMM(row.legal_start_time, '') : null,
      legalEndTime: row.legal_end_time ? normalizeTimeHHMM(row.legal_end_time, '') : null,
      legalBreakMinutes:
        row.legal_break_minutes !== null && row.legal_break_minutes !== undefined
          ? Number(row.legal_break_minutes)
          : null,
      contractualStartTime: normalizeTimeHHMM(row.contractual_start_time, cargo?.startTime || '08:00'),
      contractualEndTime: normalizeTimeHHMM(row.contractual_end_time, cargo?.endTime || '17:00'),
      breakMinutes:
        row.break_minutes !== null && row.break_minutes !== undefined ? Number(row.break_minutes) : 60,
      breakStartTime: row.break_start_time ? normalizeTimeHHMM(row.break_start_time, '') : null,
      breakEndTime: row.break_end_time ? normalizeTimeHHMM(row.break_end_time, '') : null,
      breaks: normalizeBreaksArray(row.breaks),
      workDays: normalizeWeekdays(row.work_days, DEFAULT_5X2_WORK_DAYS),
      baseSalary: resolvedSalary,
      monthlyDivisor:
        Number(row.monthly_divisor) > 0
          ? Number(row.monthly_divisor)
          : DEFAULT_CLT_MONTHLY_DIVISOR,
      overtimeRateWeekday: Number(row.overtime_rate_weekday) > 0 ? Number(row.overtime_rate_weekday) : 1.5,
      overtimeRateHoliday: Number(row.overtime_rate_holiday) > 0 ? Number(row.overtime_rate_holiday) : 2.0,
      estimatedDsrPercent: Math.max(0, Number(row.estimated_dsr_percent) || 0),
      checklistIds: normalizeUuidArray(row.checklist_ids),
      reliefPartnerSlotIds: normalizeUuidArray(row.relief_partner_slot_ids),
      isLeadership: Boolean(row.is_leadership),
      criticalRoleGroup: row.critical_role_group ?? undefined,
      roleAffinityGroup: row.role_affinity_group ?? undefined,
      notes: row.notes != null ? String(row.notes) : '',
      metadata: {
        ...rawMeta,
        sortOrder: Number(row.sort_order) || index + 1,
        rawBaseSalary: hasExplicitSlotSalary ? Number(row.base_salary) : null,
        hasSalaryConfigured: resolvedSalary > 0,
        hasChatLogin: Boolean(collab?.hasChatLogin),
        chatRole: collab?.chatRole ?? null
      }
    },
    index
  );
}

/**
 * Generates a unique, non-conflicting 5-digit Totem PIN across `users_profiles`.
 */
export async function generateUniqueCollaboratorPin(options?: HrServiceOptions): Promise<string> {
  const client = await resolveSupabaseClient(options);
  const res = await client.from('users_profiles').select('pin').not('pin', 'is', null);
  const rows = unwrapQuery<any[]>(res, 'consulta de PINs existentes') || [];
  const usedPins = new Set<string>(rows.map((r) => String(r?.pin ?? '').trim()).filter(Boolean));

  for (let candidate = 41010; candidate <= 98999; candidate += 1) {
    const pin = String(candidate).padStart(5, '0');
    if ( pin !== '00000' && pin !== '12345' && pin !== '99999' && !usedPins.has(pin)) {
      return pin;
    }
  }
  throw new Error('Não foi possível gerar um PIN único de 5 dígitos para o colaborador.');
}

async function ensureAdditivePermissions(
  client: any,
  userId: string,
  unitId: string | null | undefined,
  sectorId: string | null | undefined
): Promise<void> {
  if (unitId) {
    const existingUnitPerm = await client
      .from('user_unit_permissions')
      .select('id')
      .eq('user_id', userId)
      .eq('unit_id', unitId);
    const unitRows = unwrapQuery<any[]>(existingUnitPerm, 'verificação de permissão de unidade') || [];
    if (unitRows.length === 0) {
      const insUnit = await client
        .from('user_unit_permissions')
        .insert({ user_id: userId, unit_id: unitId });
      if (insUnit?.error && insUnit.error.code !== '23505') {
        unwrapQuery(insUnit, 'vínculo de permissão de unidade');
      }
    }
  }

  if (sectorId) {
    const existingSectorPerm = await client
      .from('user_sector_permissions')
      .select('id')
      .eq('user_id', userId)
      .eq('sector_id', sectorId);
    const sectorRows = unwrapQuery<any[]>(existingSectorPerm, 'verificação de permissão de setor') || [];
    if (sectorRows.length === 0) {
      const insSector = await client
        .from('user_sector_permissions')
        .insert({ user_id: userId, sector_id: sectorId });
      if (insSector?.error && insSector.error.code !== '23505') {
        unwrapQuery(insSector, 'vínculo de permissão de setor');
      }
    }
  }
}

// ============================================================================
// 1. Fetch Complete Multi-Tenant HR Workspace
// ============================================================================

export async function fetchTenantHrWorkspace(
  tenantId: string,
  unitId?: string | null,
  options?: HrServiceOptions
): Promise<TenantHrWorkspaceData> {
  const cleanTenantId = requireTenantId(tenantId);
  const client = await resolveSupabaseClient(options);

  const [
    unitsRes,
    sectorsRes,
    cargosRes,
    profilesRes,
    tenantUsersRes,
    checklistsRes,
    settingsRes,
    slotsRes,
    companiesRes
  ] = await Promise.all([
    client.from('units').select('*').eq('tenant_id', cleanTenantId).order('name'),
    client.from('sectors').select('*').eq('tenant_id', cleanTenantId).order('name'),
    client.from('cargos').select('*').eq('tenant_id', cleanTenantId).order('name'),
    client.from('users_profiles').select('*').eq('tenant_id', cleanTenantId).order('name'),
    // Strictly READ-ONLY lookup on tenant_users to surface chat login badges
    client
      .from('tenant_users')
      .select('id, tenant_id, user_id, email, full_name, role')
      .eq('tenant_id', cleanTenantId),
    client.from('checklists').select('*').eq('tenant_id', cleanTenantId).order('title'),
    client.from('hr_tenant_settings').select('*').eq('tenant_id', cleanTenantId),
    client
      .from('hr_workforce_slots')
      .select('*')
      .eq('tenant_id', cleanTenantId)
      .order('sort_order', { ascending: true }),
    // Read-only lookup on companies.settings for smart multi-tenant schedule pre-fill
    Promise.resolve(
      client.from('companies').select('id, settings').eq('id', cleanTenantId)
    ).catch(() => ({ data: [], error: null }))
  ]);

  const units = (unwrapQuery<any[]>(unitsRes, 'carregamento de unidades') || []).map(mapUnitRow);
  const unitsById = new Map(units.map((u) => [u.id, u]));

  const requestedUnitId = unitId ? String(unitId).trim() : null;
  const activeUnitId =
    requestedUnitId ||
    units.find((u) => u.isActive)?.id ||
    units[0]?.id ||
    null;

  const allSectors = (unwrapQuery<any[]>(sectorsRes, 'carregamento de setores') || []).map(mapSectorRow);
  const sectorsById = new Map(allSectors.map((s) => [s.id, s]));

  const unitScopedSectors = activeUnitId
    ? allSectors.filter((s) => !s.unitId || s.unitId === activeUnitId)
    : allSectors;
  const sectors = unitScopedSectors.length > 0 ? unitScopedSectors : allSectors;

  const cargos = (unwrapQuery<any[]>(cargosRes, 'carregamento de cargos') || []).map((r) =>
    mapCargoRow(r, sectorsById)
  );
  const cargosById = new Map(cargos.map((c) => [c.id, c]));

  const rawProfiles = (unwrapQuery<any[]>(profilesRes, 'carregamento de colaboradores') || []).filter(
    (p) => !isSyntheticTotemSharedProfile(p)
  );
  const profileIds = rawProfiles.map((p) => String(p.id));

  const [unitPermsRes, sectorPermsRes] =
    profileIds.length > 0
      ? await Promise.all([
          client.from('user_unit_permissions').select('user_id, unit_id').in('user_id', profileIds),
          client.from('user_sector_permissions').select('user_id, sector_id').in('user_id', profileIds)
        ])
      : [{ data: [], error: null }, { data: [], error: null }];

  const unitPermsByUser = new Map<string, string[]>();
  for (const row of unwrapQuery<any[]>(unitPermsRes, 'permissões de unidade') || []) {
    const uid = String(row.user_id);
    const list = unitPermsByUser.get(uid) || [];
    if (row.unit_id && !list.includes(String(row.unit_id))) list.push(String(row.unit_id));
    unitPermsByUser.set(uid, list);
  }

  const sectorPermsByUser = new Map<string, string[]>();
  for (const row of unwrapQuery<any[]>(sectorPermsRes, 'permissões de setor') || []) {
    const uid = String(row.user_id);
    const list = sectorPermsByUser.get(uid) || [];
    if (row.sector_id && !list.includes(String(row.sector_id))) list.push(String(row.sector_id));
    sectorPermsByUser.set(uid, list);
  }

  const rawTenantUsers = unwrapQuery<any[]>(tenantUsersRes, 'consulta read-only de logins SaaS') || [];
  const tenantUsersByUserId = new Map<string, any>();
  const tenantUsersByEmail = new Map<string, any>();
  for (const tu of rawTenantUsers) {
    if (tu?.user_id) tenantUsersByUserId.set(String(tu.user_id), tu);
    const emailKey = String(tu?.email ?? '').trim().toLowerCase();
    if (emailKey) tenantUsersByEmail.set(emailKey, tu);
  }

  const collaborators: HrCollaboratorProfile[] = rawProfiles.map((p) => {
    const id = String(p.id);
    const email = String(p.email || '');
    const emailKey = email.trim().toLowerCase();
    const matchedTu =
      tenantUsersByUserId.get(id) || (emailKey ? tenantUsersByEmail.get(emailKey) : undefined);
    const cargoId = p.cargo_id ? String(p.cargo_id) : null;
    const cargo = cargoId ? cargosById.get(cargoId) : undefined;

    return {
      id,
      tenantId: cleanTenantId,
      name: String(p.name || 'Colaborador').trim(),
      email,
      phone: p.phone != null && String(p.phone).trim() !== '' ? String(p.phone).trim() : null,
      pin: p.pin != null && String(p.pin).trim() !== '' ? String(p.pin).trim() : null,
      role: String(p.role || 'operator'),
      isActive: p.is_active !== false,
      cargoId,
      cargoName: cargo?.name ?? null,
      baseSalary:
        p.base_salary !== null && p.base_salary !== undefined && p.base_salary !== ''
          ? Number(p.base_salary)
          : cargo?.salary ?? null,
      hireDate: p.hire_date ? String(p.hire_date) : null,
      cpf: p.cpf != null && String(p.cpf).trim() !== '' ? String(p.cpf).trim() : null,
      lifecycleStatus: p.lifecycle_status ? String(p.lifecycle_status) : p.is_active !== false ? 'active' : 'terminated',
      unitIds: unitPermsByUser.get(id) || [],
      sectorIds: sectorPermsByUser.get(id) || [],
      hasChatLogin: Boolean(matchedTu),
      chatRole: matchedTu?.role ? String(matchedTu.role) : null
    };
  });
  const collaboratorsById = new Map(collaborators.map((c) => [c.id, c]));

  const rawChecklists = unwrapQuery<any[]>(checklistsRes, 'carregamento de checklists') || [];
  const checklistIds = rawChecklists.map((c) => String(c.id));

  const itemsByChecklistId = new Map<string, HrChecklistItemSummary[]>();
  if (checklistIds.length > 0) {
    const itemsRes = await client
      .from('checklist_items')
      .select('id, checklist_id, title, is_required, sort_order')
      .in('checklist_id', checklistIds)
      .order('sort_order', { ascending: true });
    const rawItems = unwrapQuery<any[]>(itemsRes, 'carregamento de itens de checklist') || [];
    for (const item of rawItems) {
      const cid = String(item.checklist_id);
      const list = itemsByChecklistId.get(cid) || [];
      list.push({
        id: String(item.id),
        title: String(item.title || 'Tarefa'),
        isRequired: item.is_required !== false,
        sortOrder: Number(item.sort_order) || list.length + 1
      });
      itemsByChecklistId.set(cid, list);
    }
  }

  const checklists: HrChecklistRecord[] = rawChecklists.map((chk) => {
    const id = String(chk.id);
    const sectorId = chk.sector_id ? String(chk.sector_id) : null;
    const sector = sectorId ? sectorsById.get(sectorId) : undefined;
    const items = itemsByChecklistId.get(id) || [];
    return {
      id,
      tenantId: cleanTenantId,
      sectorId,
      sectorName: sector?.name ?? null,
      title: String(chk.title || 'Rotina Operacional').trim(),
      description: chk.description != null ? String(chk.description) : null,
      category: chk.category != null ? String(chk.category) : null,
      responsibleIds: normalizeUuidArray(chk.responsible_ids),
      cargoIds: normalizeUuidArray(chk.cargo_ids),
      isActive: chk.is_active !== false,
      tasksCount: items.length,
      items
    };
  });

  const checklistTemplates: ChecklistTemplateRef[] = checklists
    .filter((chk) => chk.isActive)
    .map((chk) => {
      const primaryCargo = chk.cargoIds[0] ? cargosById.get(chk.cargoIds[0]) : undefined;
      return {
        id: chk.id,
        title: chk.title,
        sectorId: chk.sectorId,
        sectorName: chk.sectorName,
        cargoId: chk.cargoIds[0] ?? null,
        cargoIds: chk.cargoIds,
        cargoName: primaryCargo?.name ?? null,
        responsibleIds: chk.responsibleIds,
        tasksCount: chk.tasksCount,
        tasks: chk.items,
        isActive: chk.isActive
      } as ChecklistTemplateRef & { cargoIds: string[]; responsibleIds: string[] };
    });

  const rawSlots = unwrapQuery<any[]>(slotsRes, 'carregamento de vagas e postos de trabalho') || [];
  const filteredSlotRows = requestedUnitId
    ? rawSlots.filter((r) => !r.unit_id || String(r.unit_id) === requestedUnitId)
    : activeUnitId
      ? rawSlots.filter((r) => !r.unit_id || String(r.unit_id) === activeUnitId)
      : rawSlots;

  filteredSlotRows.sort((a, b) => {
    const orderDiff = (Number(a.sort_order) || 0) - (Number(b.sort_order) || 0);
    if (orderDiff !== 0) return orderDiff;
    const numDiff = (Number(a.slot_number) || 0) - (Number(b.slot_number) || 0);
    if (numDiff !== 0) return numDiff;
    return String(a.slot_code || '').localeCompare(String(b.slot_code || ''));
  });

  const slots = filteredSlotRows.map((row, idx) =>
    hydrateSlotFromDbRow(row, idx, { unitsById, sectorsById, cargosById, collaboratorsById })
  );

  const rawCompaniesList = Array.isArray(companiesRes?.data) ? companiesRes.data : [];
  const companySettingsPayload = rawCompaniesList[0]?.settings ?? null;

  const rawSettingsList = unwrapQuery<any[]>(settingsRes, 'carregamento de parâmetros de RH') || [];
  const matchedSettingsRow =
    (activeUnitId
      ? rawSettingsList.find((r) => String(r.unit_id || '') === activeUnitId)
      : undefined) ||
    rawSettingsList.find((r) => !r.unit_id) ||
    rawSettingsList[0] ||
    null;

  const settings = mapTenantSettingsRow(
    matchedSettingsRow,
    cleanTenantId,
    activeUnitId,
    slots.length,
    companySettingsPayload
  );

  // Propagate tenant-level nightShiftRate onto normalized slots when slot has no explicit override
  const enrichedSlots = slots.map((slot) => ({
    ...slot,
    legislationRegime: settings.legislationRegime,
    nightShiftRate: settings.nightShiftRate,
    nightShiftStart: settings.nightShiftStart,
    nightShiftEnd: settings.nightShiftEnd,
    applyReducedNightHour: settings.applyReducedNightHour,
    allowCct30MinBreak: settings.allowCct30MinBreak
  }));

  const closedSet = new Set(settings.closedWeekdays);
  const sectorOperatingHours: SectorOperatingWindow[] = sectors.map((sec) => {
    const effectiveSecOpDays =
      closedSet.size > 0
        ? sec.operatingDays.filter((d) => !closedSet.has(d))
        : sec.operatingDays;
    const resolvedDays =
      effectiveSecOpDays.length > 0 ? effectiveSecOpDays : settings.operatingDays;
    const secClosed = ALL_CANONICAL_WEEKDAYS.filter((d) => !resolvedDays.includes(d));
    return {
      sectorId: sec.id,
      sectorName: sec.name,
      openTime: sec.openTime,
      closeTime: sec.closeTime,
      operatingDaysPerWeek: resolvedDays.length || 6,
      operatingDays: resolvedDays,
      closedWeekdays: secClosed,
      minRequiredActivePerDay: sec.minActiveHeadcount
    };
  });

  return {
    tenantId: cleanTenantId,
    activeUnitId,
    units,
    sectors,
    allSectors,
    cargos,
    collaborators,
    checklists,
    settings,
    slots: enrichedSlots,
    sectorOperatingHours,
    checklistTemplates
  };
}

// ============================================================================
// 2. Multi-Tenant Onboarding: Import Existing Collaborators into Slots
// ============================================================================

export async function importExistingCollaboratorsToSlots(
  tenantId: string,
  unitId?: string | null,
  options?: HrServiceOptions
): Promise<ImportCollaboratorsToSlotsResult> {
  const cleanTenantId = requireTenantId(tenantId);
  const client = await resolveSupabaseClient(options);

  const workspace = await fetchTenantHrWorkspace(cleanTenantId, unitId, options);
  const targetUnitId = unitId !== undefined ? (unitId ? String(unitId).trim() : null) : workspace.activeUnitId;

  let availableSectors = workspace.sectors;
  if (availableSectors.length === 0 && targetUnitId) {
    const createdDefaultSector = await createSectorForUnit(
      cleanTenantId,
      targetUnitId,
      {
        name: 'GERAL',
        description: 'Setor operacional padrão',
        openTime: '08:00',
        closeTime: '22:00',
        operatingDays: DEFAULT_OPERATING_DAYS,
        minActiveHeadcount: 1
      },
      options
    );
    availableSectors = [createdDefaultSector];
  }

  const sectorsById = new Map(availableSectors.map((s) => [s.id, s]));
  const cargosById = new Map(workspace.cargos.map((c) => [c.id, c]));

  const existingLinkedProfileIds = new Set(
    workspace.slots.map((s) => s.profileId).filter((id): id is string => Boolean(id))
  );
  const usedSlotCodes = new Set(
    workspace.slots.map((s) => String(s.slotCode || '').trim()).filter(Boolean)
  );

  let maxSlotNumber = workspace.slots.reduce(
    (max, s) => Math.max(max, Number(s.slotNumber) || 0, Number(s.slotCode) || 0),
    0
  );
  let maxSortOrder = workspace.slots.reduce(
    (max, s, idx) => Math.max(max, Number(s.metadata?.sortOrder) || idx + 1),
    0
  );

  const activeCollaborators = workspace.collaborators.filter(
    (c) => c.isActive && !isSyntheticTotemSharedProfile(c)
  );

  let skippedExistingCount = 0;
  const payloadsToInsert: any[] = [];

  for (const collab of activeCollaborators) {
    if (existingLinkedProfileIds.has(collab.id)) {
      skippedExistingCount += 1;
      continue;
    }

    const cargo = collab.cargoId ? cargosById.get(collab.cargoId) : undefined;
    const candidateSectorId =
      (cargo?.sectorId && sectorsById.has(cargo.sectorId) ? cargo.sectorId : null) ||
      collab.sectorIds.find((sid) => sectorsById.has(sid)) ||
      availableSectors[0]?.id ||
      null;

    maxSlotNumber += 1;
    let slotCode = String(maxSlotNumber).padStart(2, '0');
    while (usedSlotCodes.has(slotCode)) {
      maxSlotNumber += 1;
      slotCode = String(maxSlotNumber).padStart(2, '0');
    }
    usedSlotCodes.add(slotCode);
    maxSortOrder += 1;

    const breaks = cargo?.breaks ?? [];
    const computedBreak = computeTotalBreakMinutes({
      breaks,
      breakStartTime: cargo?.breakStartTime ?? undefined,
      breakEndTime: cargo?.breakEndTime ?? undefined
    });
    const breakMinutes = computedBreak > 0 ? computedBreak : workspace.settings.defaultBreakMinutes;

    const matchedChecklistIds = workspace.checklists
      .filter(
        (chk) =>
          chk.responsibleIds.includes(collab.id) ||
          (cargo?.id ? chk.cargoIds.includes(cargo.id) : false)
      )
      .map((chk) => chk.id);

    const roleTitle = cargo?.name || 'Operador';
    const isLeadership = /\b(GERENTE|SUB GERENTE|SUBGERENTE|COORDENADOR|SUPERVISOR)\b/i.test(
      normalizeTextKey(roleTitle)
    );

    payloadsToInsert.push({
      id: generateUuid(),
      tenant_id: cleanTenantId,
      unit_id: targetUnitId,
      sector_id: candidateSectorId,
      cargo_id: cargo?.id ?? null,
      profile_id: collab.id,
      slot_number: maxSlotNumber,
      slot_code: slotCode,
      title: roleTitle,
      status: 'hired',
      vacancy_urgency: 'normal',
      scale_regime: cargo?.scaleRegime || workspace.settings.defaultScaleRegime || '5x2',
      legal_weekly_hours:
        cargo?.legalWeeklyHours || workspace.settings.legalWeeklyHours || DEFAULT_CLT_WEEKLY_HOURS,
      legal_daily_minutes:
        cargo?.legalDailyMinutes ||
        workspace.settings.legalDailyMinutes ||
        DEFAULT_CLT_LEGAL_DAILY_MINUTES,
      contractual_start_time: cargo?.startTime || '08:00',
      contractual_end_time: cargo?.endTime || '17:00',
      break_minutes: breakMinutes,
      break_start_time: cargo?.breakStartTime ?? null,
      break_end_time: cargo?.breakEndTime ?? null,
      breaks,
      work_days: cargo?.workDays || DEFAULT_5X2_WORK_DAYS,
      base_salary: cargo?.salary ?? null,
      monthly_divisor:
        cargo?.monthlyDivisor || workspace.settings.monthlyDivisor || DEFAULT_CLT_MONTHLY_DIVISOR,
      overtime_rate_weekday: cargo?.overtimeRateWeekday || workspace.settings.overtimeRateWeekday || 1.5,
      overtime_rate_holiday: cargo?.overtimeRateHoliday || workspace.settings.overtimeRateHoliday || 2.0,
      estimated_dsr_percent: workspace.settings.estimatedDsrPercent || 0,
      checklist_ids: matchedChecklistIds,
      is_leadership: isLeadership,
      critical_role_group: isLeadership ? 'store_leadership' : null,
      sort_order: maxSortOrder
    });

    existingLinkedProfileIds.add(collab.id);
  }

  let insertedIds = new Set<string>();
  if (payloadsToInsert.length > 0) {
    const insRes = await client
      .from('hr_workforce_slots')
      .insert(payloadsToInsert)
      .select('id');
    const insRows = unwrapQuery<any[]>(insRes, 'importação de colaboradores para postos de RH') || [];
    insertedIds = new Set(insRows.map((r) => String(r.id)));
  }

  const refreshed = await fetchTenantHrWorkspace(cleanTenantId, targetUnitId, options);
  const createdSlots = refreshed.slots.filter((s) => insertedIds.has(s.id));

  return {
    importedCount: payloadsToInsert.length,
    skippedExistingCount,
    createdSlots,
    allSlots: refreshed.slots
  };
}

// ============================================================================
// 3. Tenant HR Settings & Sector Operating Hours CRUD
// ============================================================================

export async function upsertTenantHrSettings(
  tenantId: string,
  unitId: string | null,
  patch: UpsertTenantHrSettingsPatch,
  options?: HrServiceOptions
): Promise<HrTenantSettingsRecord> {
  const cleanTenantId = requireTenantId(tenantId);
  const cleanUnitId = unitId ? String(unitId).trim() : null;
  const client = await resolveSupabaseClient(options);

  let lookupQuery = client.from('hr_tenant_settings').select('*').eq('tenant_id', cleanTenantId);
  lookupQuery = cleanUnitId ? lookupQuery.eq('unit_id', cleanUnitId) : lookupQuery.is('unit_id', null);
  let existingRows = unwrapQuery<any[]>(await lookupQuery, 'consulta de configurações de RH') || [];
  if (existingRows.length === 0 && cleanUnitId) {
    // Fallback to tenant-level row (unit_id IS NULL) if unit-scoped row does not exist yet
    const fallbackRes = await client
      .from('hr_tenant_settings')
      .select('*')
      .eq('tenant_id', cleanTenantId)
      .is('unit_id', null);
    existingRows = unwrapQuery<any[]>(fallbackRes, 'consulta de configurações globais de RH') || [];
  }
  const existing = existingRows[0] || null;

  const regime =
    patch.defaultScaleRegime !== undefined
      ? normalizeRegime(patch.defaultScaleRegime, '5x2')
      : normalizeRegime(existing?.default_scale_regime, '5x2');

  const legislationRegime =
    patch.legislationRegime !== undefined
      ? normalizeLegislationRegime(patch.legislationRegime, DEFAULT_LEGISLATION_REGIME)
      : normalizeLegislationRegime(existing?.legislation_regime, DEFAULT_LEGISLATION_REGIME);
  const preset = resolveLegislationRegimePreset(legislationRegime);

  const legalWeeklyHours =
    patch.legalWeeklyHours !== undefined && Number(patch.legalWeeklyHours) > 0
      ? Number(patch.legalWeeklyHours)
      : patch.legislationRegime !== undefined && legislationRegime !== 'cct_custom'
        ? preset.weeklyLegalHours
        : Number(existing?.legal_weekly_hours) > 0
          ? Number(existing.legal_weekly_hours)
          : DEFAULT_CLT_WEEKLY_HOURS;

  const computedDefaultDaily =
    regime === '6x1'
      ? Math.round((legalWeeklyHours * 60) / 6)
      : Math.round((legalWeeklyHours * 60) / 5);

  const resolvedLegalDailyMinutes =
    patch.legalDailyMinutes !== undefined && Number(patch.legalDailyMinutes) > 0
      ? Math.round(Number(patch.legalDailyMinutes))
      : patch.legalWeeklyHours !== undefined || patch.legislationRegime !== undefined
        ? computedDefaultDaily
        : Number(existing?.legal_daily_minutes) > 0
          ? Number(existing.legal_daily_minutes)
          : computedDefaultDaily;

  const resolvedMonthlyDivisor =
    patch.monthlyDivisor !== undefined && Number(patch.monthlyDivisor) > 0
      ? Number(patch.monthlyDivisor)
      : patch.legislationRegime !== undefined && legislationRegime !== 'cct_custom'
        ? preset.monthlyDivisor
        : patch.legalWeeklyHours !== undefined
          ? Math.round(legalWeeklyHours * 5)
          : Number(existing?.monthly_divisor) > 0
            ? Number(existing.monthly_divisor)
            : DEFAULT_CLT_MONTHLY_DIVISOR;

  // Reconcile closedWeekdays <-> operatingDays consistently
  let resolvedClosedWeekdays: WeekdayKey[];
  let resolvedOperatingDays: WeekdayKey[];

  if (patch.closedWeekdays !== undefined && patch.operatingDays !== undefined) {
    resolvedClosedWeekdays = normalizeClosedWeekdays(patch.closedWeekdays);
    resolvedOperatingDays = normalizeWeekdays(patch.operatingDays, DEFAULT_OPERATING_DAYS);
  } else if (patch.closedWeekdays !== undefined) {
    resolvedClosedWeekdays = normalizeClosedWeekdays(patch.closedWeekdays);
    const closedSetLocal = new Set(resolvedClosedWeekdays);
    const openDays = ALL_CANONICAL_WEEKDAYS.filter((d) => !closedSetLocal.has(d));
    resolvedOperatingDays = openDays.length > 0 ? openDays : ['seg', 'ter', 'qua', 'qui', 'sex', 'sab'];
  } else if (patch.operatingDays !== undefined) {
    resolvedOperatingDays = normalizeWeekdays(patch.operatingDays, DEFAULT_OPERATING_DAYS);
    const openSetLocal = new Set(resolvedOperatingDays);
    resolvedClosedWeekdays =
       existing?.closed_weekdays !== undefined && patch.closedWeekdays === undefined
        ? ALL_CANONICAL_WEEKDAYS.filter((d) => !openSetLocal.has(d))
        : normalizeClosedWeekdays(existing?.closed_weekdays);
  } else {
    resolvedClosedWeekdays = normalizeClosedWeekdays(existing?.closed_weekdays);
    resolvedOperatingDays = normalizeWeekdays(existing?.operating_days, DEFAULT_OPERATING_DAYS);
  }

  let resolvedFixedDsrWeekday: WeekdayKey | null;
  if (patch.fixedDsrWeekday !== undefined) {
    resolvedFixedDsrWeekday = normalizeSingleWeekdayKey(patch.fixedDsrWeekday);
  } else if (existing?.fixed_dsr_weekday !== undefined && existing?.fixed_dsr_weekday !== null) {
    resolvedFixedDsrWeekday = normalizeSingleWeekdayKey(existing.fixed_dsr_weekday);
  } else {
    resolvedFixedDsrWeekday = resolvedClosedWeekdays.includes('dom')
      ? 'dom'
      : resolvedClosedWeekdays[0] ?? null;
  }

  const dbPayload: Record<string, unknown> = {
    tenant_id: cleanTenantId,
    unit_id: existing ? existing.unit_id ?? null : cleanUnitId,
    onboarding_completed:
      patch.onboardingCompleted !== undefined
        ? Boolean(patch.onboardingCompleted)
        : existing?.onboarding_completed === true,
    legislation_regime: legislationRegime,
    legislation_regime_year:
      patch.legislationRegimeYear !== undefined && Number(patch.legislationRegimeYear) >= 1988
        ? Math.round(Number(patch.legislationRegimeYear))
        : Number(existing?.legislation_regime_year) || (legislationRegime === 'ec141_2027_40h' ? 2027 : 2026),
    default_scale_regime: regime,
    legal_weekly_hours: legalWeeklyHours,
    legal_daily_minutes: resolvedLegalDailyMinutes,
    monthly_divisor: resolvedMonthlyDivisor,
    default_break_minutes:
      patch.defaultBreakMinutes !== undefined
        ? Math.max(0, Math.round(Number(patch.defaultBreakMinutes) || 0))
        : existing?.default_break_minutes ?? 60,
    overtime_rate_weekday:
      patch.overtimeRateWeekday !== undefined && Number(patch.overtimeRateWeekday) > 0
        ? Number(patch.overtimeRateWeekday)
        : Number(existing?.overtime_rate_weekday) > 0
          ? Number(existing.overtime_rate_weekday)
          : 1.5,
    overtime_rate_holiday:
      patch.overtimeRateHoliday !== undefined && Number(patch.overtimeRateHoliday) > 0
        ? Number(patch.overtimeRateHoliday)
        : Number(existing?.overtime_rate_holiday) > 0
          ? Number(existing.overtime_rate_holiday)
          : 2.0,
    estimated_dsr_percent:
      patch.estimatedDsrPercent !== undefined
        ? Math.max(0, Number(patch.estimatedDsrPercent) || 0)
        : Math.max(0, Number(existing?.estimated_dsr_percent) || 0),
    target_headcount:
      patch.targetHeadcount !== undefined
        ? Math.max(0, Math.round(Number(patch.targetHeadcount) || 0))
        : Math.max(0, Number(existing?.target_headcount) || 0),
    operating_days: resolvedOperatingDays,
    closed_weekdays: resolvedClosedWeekdays,
    fixed_dsr_weekday: resolvedFixedDsrWeekday,
    night_shift_rate:
      patch.nightShiftRate !== undefined && Number.isFinite(Number(patch.nightShiftRate))
        ? Math.max(0, Number(patch.nightShiftRate))
        : existing?.night_shift_rate !== undefined && existing?.night_shift_rate !== null
          ? Math.max(0, Number(existing.night_shift_rate))
          : DEFAULT_NIGHT_SHIFT_RATE,
    night_shift_start:
      patch.nightShiftStart !== undefined
        ? normalizeTimeHHMM(patch.nightShiftStart, DEFAULT_NIGHT_SHIFT_START)
        : normalizeTimeHHMM(existing?.night_shift_start, DEFAULT_NIGHT_SHIFT_START),
    night_shift_end:
      patch.nightShiftEnd !== undefined
        ? normalizeTimeHHMM(patch.nightShiftEnd, DEFAULT_NIGHT_SHIFT_END)
        : normalizeTimeHHMM(existing?.night_shift_end, DEFAULT_NIGHT_SHIFT_END),
    apply_reduced_night_hour:
      patch.applyReducedNightHour !== undefined
        ? Boolean(patch.applyReducedNightHour)
        : existing?.apply_reduced_night_hour !== false,
    allow_cct_30min_break:
      patch.allowCct30MinBreak !== undefined
        ? Boolean(patch.allowCct30MinBreak)
        : existing?.allow_cct_30min_break === true,
    tax_regime:
      patch.taxRegime !== undefined
        ? normalizeTaxRegime(patch.taxRegime, 'simples_nacional')
        : normalizeTaxRegime(existing?.tax_regime, 'simples_nacional'),
    fgts_rate:
      patch.fgtsRate !== undefined && Number.isFinite(Number(patch.fgtsRate))
        ? Math.max(0, Number(patch.fgtsRate))
        : existing?.fgts_rate !== undefined && existing?.fgts_rate !== null
          ? Math.max(0, Number(existing.fgts_rate))
          : 0.08,
    patronal_inss_rate:
      patch.patronalInssRate !== undefined && Number.isFinite(Number(patch.patronalInssRate))
        ? Math.max(0, Number(patch.patronalInssRate))
        : existing?.patronal_inss_rate !== undefined && existing?.patronal_inss_rate !== null
          ? Math.max(0, Number(existing.patronal_inss_rate))
          : 0,
    vt_max_discount_rate:
      patch.vtMaxDiscountRate !== undefined && Number.isFinite(Number(patch.vtMaxDiscountRate))
        ? Math.max(0, Number(patch.vtMaxDiscountRate))
        : existing?.vt_max_discount_rate !== undefined && existing?.vt_max_discount_rate !== null
          ? Math.max(0, Number(existing.vt_max_discount_rate))
          : 0.06,
    cct_union_name:
      patch.cctUnionName !== undefined
        ? patch.cctUnionName
          ? String(patch.cctUnionName).trim()
          : null
        : existing?.cct_union_name ?? null,
    cct_base_month:
      patch.cctBaseMonth !== undefined
        ? patch.cctBaseMonth !== null &&
          Number(patch.cctBaseMonth) >= 1 &&
          Number(patch.cctBaseMonth) <= 12
          ? Math.round(Number(patch.cctBaseMonth))
          : null
        : existing?.cct_base_month ?? null,
    accounting_office_name:
      patch.accountingOfficeName !== undefined
        ? patch.accountingOfficeName
          ? String(patch.accountingOfficeName).trim()
          : null
        : existing?.accounting_office_name ?? null,
    accounting_office_email:
      patch.accountingOfficeEmail !== undefined
        ? patch.accountingOfficeEmail
          ? String(patch.accountingOfficeEmail).trim()
          : null
        : existing?.accounting_office_email ?? null,
    accounting_office_phone:
      patch.accountingOfficePhone !== undefined
        ? patch.accountingOfficePhone
          ? String(patch.accountingOfficePhone).trim()
          : null
        : existing?.accounting_office_phone ?? null,
    settings:
      patch.settings !== undefined
        ? { ...(existing?.settings || {}), ...patch.settings }
        : existing?.settings || {},
    updated_at: new Date().toISOString()
  };

  let savedRow: any;
  if (existing?.id) {
    const updRes = await client
      .from('hr_tenant_settings')
      .update(dbPayload)
      .eq('tenant_id', cleanTenantId)
      .eq('id', existing.id)
      .select('*')
      .single();
    savedRow = unwrapQuery<any>(updRes, 'atualização de parâmetros de RH');
  } else {
    const insRes = await client
      .from('hr_tenant_settings')
      .insert({ id: generateUuid(), ...dbPayload })
      .select('*')
      .single();
    savedRow = unwrapQuery<any>(insRes, 'criação de parâmetros de RH');
  }

  // Optional propagation of chosen legal regime to tenant's existing 5x2 slots & cargos
  if (patch.syncExistingSlotsAndCargos === true) {
    const nowTs = new Date().toISOString();
    await Promise.all([
      client
        .from('hr_workforce_slots')
        .update({
          legal_weekly_hours: legalWeeklyHours,
          legal_daily_minutes: resolvedLegalDailyMinutes,
          monthly_divisor: resolvedMonthlyDivisor,
          overtime_rate_weekday: dbPayload.overtime_rate_weekday,
          overtime_rate_holiday: dbPayload.overtime_rate_holiday,
          estimated_dsr_percent: dbPayload.estimated_dsr_percent,
          updated_at: nowTs
        })
        .eq('tenant_id', cleanTenantId)
        .eq('scale_regime', '5x2'),
      client
        .from('cargos')
        .update({
          legal_weekly_hours: legalWeeklyHours,
          legal_daily_minutes: resolvedLegalDailyMinutes,
          monthly_divisor: resolvedMonthlyDivisor,
          overtime_rate_weekday: dbPayload.overtime_rate_weekday,
          overtime_rate_holiday: dbPayload.overtime_rate_holiday,
          updated_at: nowTs
        })
        .eq('tenant_id', cleanTenantId)
        .eq('scale_regime', '5x2')
    ]);
  }

  // Optional sync of sector operating_days with establishment open days
  if (patch.syncSectorOperatingDays === true) {
    await client
      .from('sectors')
      .update({
        operating_days: resolvedOperatingDays,
        updated_at: new Date().toISOString()
      })
      .eq('tenant_id', cleanTenantId);
  }

  return mapTenantSettingsRow(savedRow, cleanTenantId, cleanUnitId);
}

export async function upsertSectorOperatingHours(
  tenantId: string,
  sectorId: string,
  patch: UpsertSectorOperatingHoursPatch,
  options?: HrServiceOptions
): Promise<HrSectorRecord> {
  const cleanTenantId = requireTenantId(tenantId);
  const cleanSectorId = String(sectorId ?? '').trim();
  if (!cleanSectorId) {
    throw new Error('Identificador do setor (sector_id) é obrigatório.');
  }

  const client = await resolveSupabaseClient(options);
  const updatePayload: Record<string, unknown> = {
    updated_at: new Date().toISOString()
  };

  if (patch.name !== undefined && String(patch.name).trim() !== '') {
    updatePayload.name = String(patch.name).trim();
  }
  if (patch.description !== undefined) {
    updatePayload.description = patch.description;
  }
  if (patch.openTime !== undefined) {
    updatePayload.open_time = normalizeTimeHHMM(patch.openTime, '08:00');
  }
  if (patch.closeTime !== undefined) {
    updatePayload.close_time = normalizeTimeHHMM(patch.closeTime, '23:00');
  }
  if (patch.operatingDays !== undefined) {
    updatePayload.operating_days = normalizeWeekdays(patch.operatingDays, DEFAULT_OPERATING_DAYS);
  }
  if (patch.minActiveHeadcount !== undefined) {
    updatePayload.min_active_headcount = Math.max(1, Math.round(Number(patch.minActiveHeadcount) || 1));
  }
  if (patch.operatingWindows !== undefined) {
    updatePayload.operating_windows = Array.isArray(patch.operatingWindows) ? patch.operatingWindows : [];
  }

  const updRes = await client
    .from('sectors')
    .update(updatePayload)
    .eq('tenant_id', cleanTenantId)
    .eq('id', cleanSectorId)
    .select('*')
    .single();

  const savedRow = unwrapQuery<any>(updRes, 'atualização de horário operacional do setor');
  return mapSectorRow(savedRow);
}

export async function createSectorForUnit(
  tenantId: string,
  unitId: string,
  input: CreateSectorForUnitInput,
  options?: HrServiceOptions
): Promise<HrSectorRecord> {
  const cleanTenantId = requireTenantId(tenantId);
  const cleanUnitId = String(unitId ?? '').trim();
  if (!cleanUnitId) {
    throw new Error('Selecione uma unidade válida para criar o setor operacional.');
  }
  const cleanName = String(input?.name ?? '').trim();
  if (!cleanName) {
    throw new Error('Informe o nome do setor operacional.');
  }

  const client = await resolveSupabaseClient(options);

  const existingRes = await client
    .from('sectors')
    .select('*')
    .eq('tenant_id', cleanTenantId)
    .eq('unit_id', cleanUnitId);
  const existingSectors = unwrapQuery<any[]>(existingRes, 'verificação de setores existentes') || [];
  const normTarget = normalizeTextKey(cleanName);
  const matched = existingSectors.find((s) => normalizeTextKey(s.name) === normTarget);

  const openTime = normalizeTimeHHMM(input.openTime, '08:00');
  const closeTime = normalizeTimeHHMM(input.closeTime, '23:00');
  const operatingDays = normalizeWeekdays(input.operatingDays, DEFAULT_OPERATING_DAYS);
  const minActiveHeadcount = Math.max(1, Math.round(Number(input.minActiveHeadcount) || 1));
  const operatingWindows = Array.isArray(input.operatingWindows)
    ? input.operatingWindows
    : [{ label: `Operação ${cleanName}`, open_time: openTime, close_time: closeTime }];

  if (matched) {
    return upsertSectorOperatingHours(
      cleanTenantId,
      String(matched.id),
      {
        description: input.description !== undefined ? input.description : matched.description,
        openTime,
        closeTime,
        operatingDays,
        minActiveHeadcount,
        operatingWindows
      },
      options
    );
  }

  const insRes = await client
    .from('sectors')
    .insert({
      id: generateUuid(),
      tenant_id: cleanTenantId,
      unit_id: cleanUnitId,
      name: cleanName,
      description: input.description ?? null,
      open_time: openTime,
      close_time: closeTime,
      operating_days: operatingDays,
      min_active_headcount: minActiveHeadcount,
      operating_windows: operatingWindows
    })
    .select('*')
    .single();

  return mapSectorRow(unwrapQuery<any>(insRes, 'criação de novo setor operacional'));
}

// ============================================================================
// 4. Workforce Slot CRUD (Hired + Open Vacancies) with Strict Collaborator Safety
// ============================================================================

async function resolveOrEnsureCargoId(
  client: any,
  tenantId: string,
  params: {
    cargoId?: string | null;
    sectorId: string;
    roleTitle: string;
    scaleRegime: WorkScaleRegime;
    legalWeeklyHours: number;
    legalDailyMinutes: number;
    startTime: string;
    endTime: string;
    workDays: WeekdayKey[];
    baseSalary: number | null;
    monthlyDivisor: number;
    overtimeRateWeekday: number;
    overtimeRateHoliday: number;
    autoEnsureCargo: boolean;
  }
): Promise<string | null> {
  if (params.cargoId && String(params.cargoId).trim() !== '') {
    return String(params.cargoId).trim();
  }
  if (!params.autoEnsureCargo) return null;

  const existingRes = await client
    .from('cargos')
    .select('id, name, sector_id')
    .eq('tenant_id', tenantId);
  const cargos = unwrapQuery<any[]>(existingRes, 'busca de cargos da empresa') || [];
  const targetKey = normalizeTextKey(params.roleTitle);
  const matched = cargos.find((c) => normalizeTextKey(c?.name) === targetKey);
  if (matched?.id) {
    if (!matched.sector_id && params.sectorId) {
      await client
        .from('cargos')
        .update({ sector_id: params.sectorId })
        .eq('tenant_id', tenantId)
        .eq('id', matched.id);
    }
    return String(matched.id);
  }

  const newCargoId = generateUuid();
  const insCargo = await client
    .from('cargos')
    .insert({
      id: newCargoId,
      tenant_id: tenantId,
      sector_id: params.sectorId || null,
      name: params.roleTitle,
      start_time: params.startTime,
      end_time: params.endTime,
      work_days: params.workDays,
      salary: params.baseSalary,
      is_active: true,
      scale_regime: params.scaleRegime,
      legal_weekly_hours: params.legalWeeklyHours,
      legal_daily_minutes: params.legalDailyMinutes,
      monthly_divisor: params.monthlyDivisor,
      overtime_rate_weekday: params.overtimeRateWeekday,
      overtime_rate_holiday: params.overtimeRateHoliday,
      target_headcount: 1
    })
    .select('id')
    .single();

  const saved = unwrapQuery<any>(insCargo, 'criação automática de cargo');
  return String(saved.id);
}

async function syncSlotChecklists(
  client: any,
  tenantId: string,
  params: {
    checklistIds: string[];
    cargoId: string | null;
    profileId: string | null;
    status: WorkforceSlotStatus;
  }
): Promise<string[]> {
  if (params.checklistIds.length === 0) return [];
  const chkRes = await client
    .from('checklists')
    .select('id, cargo_ids, responsible_ids')
    .eq('tenant_id', tenantId)
    .in('id', params.checklistIds);

  const rows = unwrapQuery<any[]>(chkRes, 'sincronização de checklists do cargo/posto') || [];
  const updatedIds: string[] = [];

  for (const chk of rows) {
    const currentCargoIds = normalizeUuidArray(chk.cargo_ids);
    const currentRespIds = normalizeUuidArray(chk.responsible_ids);
    let changed = false;

    if (params.cargoId && !currentCargoIds.includes(params.cargoId)) {
      currentCargoIds.push(params.cargoId);
      changed = true;
    }
    if (
      params.profileId &&
      params.status === 'hired' &&
      !currentRespIds.includes(params.profileId)
    ) {
      currentRespIds.push(params.profileId);
      changed = true;
    }

    if (changed) {
      const upd = await client
        .from('checklists')
        .update({
          cargo_ids: currentCargoIds,
          responsible_ids: currentRespIds,
          updated_at: new Date().toISOString()
        })
        .eq('tenant_id', tenantId)
        .eq('id', chk.id);
      unwrapQuery(upd, 'atualização de vínculos em checklist');
      updatedIds.push(String(chk.id));
    }
  }

  return updatedIds;
}

export async function upsertWorkforceSlot(
  tenantId: string,
  input: UpsertWorkforceSlotInput,
  options?: HrServiceOptions
): Promise<WorkforceSlot> {
  const cleanTenantId = requireTenantId(tenantId);
  const cleanSectorId = String(input?.sectorId ?? '').trim();
  if (!cleanSectorId) {
    throw new Error('Selecione o setor operacional do posto de trabalho.');
  }

  const client = await resolveSupabaseClient(options);

  let existingSlot: any = null;
  if (input.id && String(input.id).trim() !== '') {
    const existRes = await client
      .from('hr_workforce_slots')
      .select('*')
      .eq('tenant_id', cleanTenantId)
      .eq('id', String(input.id).trim());
    const existRows = unwrapQuery<any[]>(existRes, 'consulta de posto existente') || [];
    existingSlot = existRows[0] || null;
  }

  const sectorRes = await client
    .from('sectors')
    .select('*')
    .eq('tenant_id', cleanTenantId)
    .eq('id', cleanSectorId)
    .single();
  const sectorRow = unwrapQuery<any>(sectorRes, 'validação do setor do posto');
  const resolvedUnitId =
    input.unitId !== undefined
      ? input.unitId
        ? String(input.unitId).trim()
        : null
      : existingSlot?.unit_id
        ? String(existingSlot.unit_id)
        : sectorRow?.unit_id
          ? String(sectorRow.unit_id)
          : null;

  const status = normalizeSlotStatus(input.status ?? existingSlot?.status, 'hired');
  const urgency = normalizeUrgency(
    input.urgency ?? input.vacancyUrgency ?? existingSlot?.vacancy_urgency,
    status === 'open_vacancy' ? 'urgent' : 'normal'
  );
  const scaleRegime = normalizeRegime(input.regime ?? input.scaleRegime ?? existingSlot?.scale_regime, '5x2');
  const legalWeeklyHours =
    Number(input.weeklyLegalHours ?? input.legalWeeklyHours ?? existingSlot?.legal_weekly_hours) > 0
      ? Number(input.weeklyLegalHours ?? input.legalWeeklyHours ?? existingSlot?.legal_weekly_hours)
      : DEFAULT_CLT_WEEKLY_HOURS;
  const defaultDailyMinutes =
    scaleRegime === '6x1'
      ? Math.round((legalWeeklyHours * 60) / 6)
      : Math.round((legalWeeklyHours * 60) / 5);
  const legalDailyMinutes =
    input.legalDailyMinutes !== undefined && input.legalDailyMinutes !== null && Number(input.legalDailyMinutes) > 0
      ? Math.round(Number(input.legalDailyMinutes))
      : input.weeklyLegalHours !== undefined || input.legalWeeklyHours !== undefined
        ? defaultDailyMinutes
        : Number(existingSlot?.legal_daily_minutes) > 0
          ? Number(existingSlot.legal_daily_minutes)
          : defaultDailyMinutes;

  const roleTitle = String(
    input.title ?? input.roleTitle ?? existingSlot?.title ?? 'Operador'
  ).trim();
  if (!roleTitle) {
    throw new Error('Informe o cargo / título da função para o posto.');
  }

  const contractualStartTime = normalizeTimeHHMM(
    input.contractualStartTime ?? existingSlot?.contractual_start_time,
    '11:00'
  );
  const contractualEndTime = normalizeTimeHHMM(
    input.contractualEndTime ?? existingSlot?.contractual_end_time,
    '23:00'
  );
  const breaks =
    input.breaks !== undefined
      ? normalizeBreaksArray(input.breaks)
      : normalizeBreaksArray(existingSlot?.breaks);
  const breakStartTime =
    input.breakStartTime !== undefined
      ? input.breakStartTime
        ? normalizeTimeHHMM(input.breakStartTime, '')
        : null
      : existingSlot?.break_start_time ?? null;
  const breakEndTime =
    input.breakEndTime !== undefined
      ? input.breakEndTime
        ? normalizeTimeHHMM(input.breakEndTime, '')
        : null
      : existingSlot?.break_end_time ?? null;
  const breakMinutes =
    input.breakMinutes !== undefined && input.breakMinutes !== null
      ? Math.max(0, Math.round(Number(input.breakMinutes) || 0))
      : breaks.length > 0 || (breakStartTime && breakEndTime)
        ? computeTotalBreakMinutes({ breaks, breakStartTime, breakEndTime })
        : existingSlot?.break_minutes ?? 60;

  const workDays = normalizeWeekdays(
    input.workDays ?? existingSlot?.work_days,
    DEFAULT_5X2_WORK_DAYS
  );

  const baseSalary =
    input.baseSalary !== undefined
      ? input.baseSalary !== null && Number.isFinite(Number(input.baseSalary)) && Number(input.baseSalary) > 0
        ? Number(input.baseSalary)
        : null
      : existingSlot?.base_salary ?? null;

  const monthlyDivisor =
    Number(input.monthlyDivisor ?? existingSlot?.monthly_divisor) > 0
      ? Number(input.monthlyDivisor ?? existingSlot?.monthly_divisor)
      : Number(input.weeklyLegalHours ?? input.legalWeeklyHours) > 0
        ? Math.round(legalWeeklyHours * 5)
        : DEFAULT_CLT_MONTHLY_DIVISOR;
  const overtimeRateWeekday =
    Number(input.overtimeRateWeekday ?? existingSlot?.overtime_rate_weekday) > 0
      ? Number(input.overtimeRateWeekday ?? existingSlot?.overtime_rate_weekday)
      : 1.5;
  const overtimeRateHoliday =
    Number(input.overtimeRateHoliday ?? existingSlot?.overtime_rate_holiday) > 0
      ? Number(input.overtimeRateHoliday ?? existingSlot?.overtime_rate_holiday)
      : 2.0;
  const estimatedDsrPercent =
    input.estimatedDsrPercent !== undefined
      ? Math.max(0, Number(input.estimatedDsrPercent) || 0)
      : Math.max(0, Number(existingSlot?.estimated_dsr_percent) || 0);

  const resolvedCargoId = await resolveOrEnsureCargoId(client, cleanTenantId, {
    cargoId: input.cargoId !== undefined ? input.cargoId : existingSlot?.cargo_id,
    sectorId: cleanSectorId,
    roleTitle,
    scaleRegime,
    legalWeeklyHours,
    legalDailyMinutes,
    startTime: contractualStartTime,
    endTime: contractualEndTime,
    workDays,
    baseSalary,
    monthlyDivisor,
    overtimeRateWeekday,
    overtimeRateHoliday,
    autoEnsureCargo: input.autoEnsureCargo !== false
  });

  // Resolve Collaborator (`users_profiles`) safely — ZERO writes to `tenant_users`
  let resolvedProfileId: string | null = null;
  if (status !== 'open_vacancy') {
    const requestedProfileId =
      input.profileId !== undefined
        ? input.profileId
          ? String(input.profileId).trim()
          : null
        : existingSlot?.profile_id
          ? String(existingSlot.profile_id)
          : null;

    const collabName = String(
      input.collaborator?.name ?? input.collaboratorName ?? ''
    ).trim();
    const collabEmailRaw = input.collaborator?.email ?? input.collaboratorEmail;
    const collabPhoneRaw = input.collaborator?.phone ?? input.collaboratorPhone;
    const collabPinRaw = input.collaborator?.pin ?? input.collaboratorPin;
    const explicitValidPin =
      collabPinRaw !== undefined &&
      collabPinRaw !== null &&
      FIVE_DIGIT_PIN_REGEX.test(String(collabPinRaw).trim())
        ? String(collabPinRaw).trim()
        : null;

    if (requestedProfileId) {
      const profRes = await client
        .from('users_profiles')
        .select('*')
        .eq('tenant_id', cleanTenantId)
        .eq('id', requestedProfileId)
        .single();
      const existingProf = unwrapQuery<any>(profRes, 'validação do colaborador selecionado');
      resolvedProfileId = String(existingProf.id);

      const safeProfilePatch: Record<string, unknown> = {
        updated_at: new Date().toISOString()
      };
      if (collabName && collabName !== existingProf.name) {
        safeProfilePatch.name = collabName;
      }
      if (collabPhoneRaw !== undefined) {
        safeProfilePatch.phone =
          collabPhoneRaw !== null && String(collabPhoneRaw).trim() !== ''
            ? String(collabPhoneRaw).trim()
            : null;
      }
      if (resolvedCargoId) {
        safeProfilePatch.cargo_id = resolvedCargoId;
      }
      if (status === 'hired' && existingProf.is_active === false) {
        safeProfilePatch.is_active = true;
      }
      // CRITICAL SAFETY: Only update PIN if a new valid 5-digit PIN was explicitly passed
      if (explicitValidPin && explicitValidPin !== existingProf.pin) {
        safeProfilePatch.pin = explicitValidPin;
      }

      if (Object.keys(safeProfilePatch).length > 1) {
        const updProf = await client
          .from('users_profiles')
          .update(safeProfilePatch)
          .eq('tenant_id', cleanTenantId)
          .eq('id', resolvedProfileId);
        unwrapQuery(updProf, 'atualização segura do cadastro do colaborador');
      }
    } else if (collabName) {
      const newProfileId = generateUuid();
      const pin = explicitValidPin || (await generateUniqueCollaboratorPin(options));
      const email =
        collabEmailRaw && String(collabEmailRaw).trim() !== ''
          ? String(collabEmailRaw).trim()
          : `${slugifyEmailLocalPart(collabName)}.${pin}@colaborador.local`;

      const insProf = await client
        .from('users_profiles')
        .insert({
          id: newProfileId,
          tenant_id: cleanTenantId,
          name: collabName,
          email,
          phone:
            collabPhoneRaw !== undefined && collabPhoneRaw !== null && String(collabPhoneRaw).trim() !== ''
              ? String(collabPhoneRaw).trim()
              : null,
          pin,
          role: 'operator',
          is_active: true,
          cargo_id: resolvedCargoId
        })
        .select('id')
        .single();
      const createdProf = unwrapQuery<any>(insProf, 'criação de novo colaborador em users_profiles');
      resolvedProfileId = String(createdProf.id);
    }

    if (resolvedProfileId) {
      await ensureAdditivePermissions(client, resolvedProfileId, resolvedUnitId, cleanSectorId);
    }
  }

  // Slot code & sort order allocation when creating a new slot
  let slotNumber =
    input.slotNumber !== undefined && input.slotNumber !== null && Number(input.slotNumber) > 0
      ? Math.round(Number(input.slotNumber))
      : existingSlot?.slot_number
        ? Number(existingSlot.slot_number)
        : null;
  let slotCode =
    input.slotCode !== undefined && input.slotCode !== null && String(input.slotCode).trim() !== ''
      ? String(input.slotCode).trim()
      : existingSlot?.slot_code
        ? String(existingSlot.slot_code).trim()
        : null;
  let sortOrder =
    input.sortOrder !== undefined && input.sortOrder !== null
      ? Math.round(Number(input.sortOrder))
      : existingSlot?.sort_order !== undefined
        ? Number(existingSlot.sort_order)
        : null;

  if (!slotCode || slotNumber === null || sortOrder === null) {
    const peerSlotsRes = await client
      .from('hr_workforce_slots')
      .select('slot_number, slot_code, sort_order')
      .eq('tenant_id', cleanTenantId);
    const peerSlots = unwrapQuery<any[]>(peerSlotsRes, 'numeração sequencial de postos') || [];
    const usedCodes = new Set(peerSlots.map((s) => String(s.slot_code || '').trim()).filter(Boolean));
    let nextNum =
      peerSlots.reduce(
        (max, s) => Math.max(max, Number(s.slot_number) || 0, Number(s.slot_code) || 0),
        0
      ) + 1;
    while (usedCodes.has(String(nextNum).padStart(2, '0'))) {
      nextNum += 1;
    }
    if (slotNumber === null) slotNumber = nextNum;
    if (!slotCode) slotCode = String(slotNumber).padStart(2, '0');
    if (sortOrder === null) {
      sortOrder =
        peerSlots.reduce((max, s) => Math.max(max, Number(s.sort_order) || 0), 0) + 1;
    }
  }

  const checklistIds =
    input.checklistIds !== undefined
      ? normalizeUuidArray(input.checklistIds)
      : normalizeUuidArray(existingSlot?.checklist_ids);
  const reliefPartnerSlotIds =
    input.reliefPartnerSlotIds !== undefined
      ? normalizeUuidArray(input.reliefPartnerSlotIds)
      : normalizeUuidArray(existingSlot?.relief_partner_slot_ids);

  const normalizedPreview = normalizeWorkforceSlot({
    roleTitle,
    isLeadership: input.isLeadership ?? existingSlot?.is_leadership,
    criticalRoleGroup: input.criticalRoleGroup ?? existingSlot?.critical_role_group,
    roleAffinityGroup: input.roleAffinityGroup ?? existingSlot?.role_affinity_group
  });

  const slotDbPayload: Record<string, unknown> = {
    tenant_id: cleanTenantId,
    unit_id: resolvedUnitId,
    sector_id: cleanSectorId,
    cargo_id: resolvedCargoId,
    profile_id: status === 'open_vacancy' ? null : resolvedProfileId,
    slot_number: slotNumber,
    slot_code: slotCode,
    title: roleTitle,
    status,
    vacancy_urgency: urgency,
    scale_regime: scaleRegime,
    legal_weekly_hours: legalWeeklyHours,
    legal_daily_minutes: legalDailyMinutes,
    legal_start_time:
      input.legalStartTime !== undefined
        ? input.legalStartTime
          ? normalizeTimeHHMM(input.legalStartTime, '')
          : null
        : existingSlot?.legal_start_time ?? null,
    legal_end_time:
      input.legalEndTime !== undefined
        ? input.legalEndTime
          ? normalizeTimeHHMM(input.legalEndTime, '')
          : null
        : existingSlot?.legal_end_time ?? null,
    legal_break_minutes:
      input.legalBreakMinutes !== undefined
        ? input.legalBreakMinutes
        : existingSlot?.legal_break_minutes ?? null,
    contractual_start_time: contractualStartTime,
    contractual_end_time: contractualEndTime,
    break_minutes: breakMinutes,
    break_start_time: breakStartTime,
    break_end_time: breakEndTime,
    breaks,
    work_days: workDays,
    base_salary: baseSalary,
    monthly_divisor: monthlyDivisor,
    overtime_rate_weekday: overtimeRateWeekday,
    overtime_rate_holiday: overtimeRateHoliday,
    estimated_dsr_percent: estimatedDsrPercent,
    checklist_ids: checklistIds,
    relief_partner_slot_ids: reliefPartnerSlotIds,
    is_leadership: normalizedPreview.isLeadership ?? false,
    critical_role_group: normalizedPreview.criticalRoleGroup ?? null,
    role_affinity_group: normalizedPreview.roleAffinityGroup ?? null,
    notes: input.notes !== undefined ? input.notes : existingSlot?.notes ?? null,
    metadata:
      input.metadata !== undefined
        ? { ...(existingSlot?.metadata || {}), ...input.metadata }
        : existingSlot?.metadata || {},
    sort_order: sortOrder,
    updated_at: new Date().toISOString()
  };

  let savedSlotId: string;
  if (existingSlot?.id) {
    const updRes = await client
      .from('hr_workforce_slots')
      .update(slotDbPayload)
      .eq('tenant_id', cleanTenantId)
      .eq('id', existingSlot.id)
      .select('id')
      .single();
    savedSlotId = String(unwrapQuery<any>(updRes, 'atualização do posto de trabalho').id);
  } else {
    const newId = generateUuid();
    const insRes = await client
      .from('hr_workforce_slots')
      .insert({ id: newId, ...slotDbPayload })
      .select('id')
      .single();
    savedSlotId = String(unwrapQuery<any>(insRes, 'criação do posto de trabalho').id);
  }

  if (checklistIds.length > 0) {
    await syncSlotChecklists(client, cleanTenantId, {
      checklistIds,
      cargoId: resolvedCargoId,
      profileId: status === 'open_vacancy' ? null : resolvedProfileId,
      status
    });
  }

  const refreshed = await fetchTenantHrWorkspace(cleanTenantId, resolvedUnitId, options);
  const found = refreshed.slots.find((s) => s.id === savedSlotId);
  if (!found) {
    throw new Error('Posto salvo com sucesso, mas não encontrado na recarga do quadro.');
  }
  return found;
}

export async function deleteWorkforceSlot(
  tenantId: string,
  slotId: string,
  options?: HrServiceOptions
): Promise<DeleteWorkforceSlotResult> {
  const cleanTenantId = requireTenantId(tenantId);
  const cleanSlotId = String(slotId ?? '').trim();
  if (!cleanSlotId) {
    throw new Error('Identificador do posto (slot_id) é obrigatório para exclusão.');
  }

  const client = await resolveSupabaseClient(options);
  // Strictly deletes ONLY the hr_workforce_slots row (never deletes users_profiles or cargos)
  const delRes = await client
    .from('hr_workforce_slots')
    .delete()
    .eq('tenant_id', cleanTenantId)
    .eq('id', cleanSlotId)
    .select('id');

  const deletedRows = unwrapQuery<any[]>(delRes, 'remoção do posto do quadro de RH') || [];
  return {
    deleted: deletedRows.length > 0,
    slotId: cleanSlotId
  };
}

// ============================================================================
// 5. 1-Click Hiring Flow: Convert Open Vacancy into Hired Collaborator Slot
// ============================================================================

export async function hireCollaboratorIntoVacancy(
  tenantId: string,
  params: HireCollaboratorIntoVacancyInput,
  options?: HrServiceOptions
): Promise<HireCollaboratorIntoVacancyResult> {
  const cleanTenantId = requireTenantId(tenantId);
  const cleanSlotId = String(params?.slotId ?? '').trim();
  if (!cleanSlotId) {
    throw new Error('Identificador da vaga (slotId) é obrigatório para efetivar a contratação.');
  }

  const client = await resolveSupabaseClient(options);

  const slotRes = await client
    .from('hr_workforce_slots')
    .select('*')
    .eq('tenant_id', cleanTenantId)
    .eq('id', cleanSlotId)
    .single();
  const slotRow = unwrapQuery<any>(slotRes, 'localização da vaga em aberto');

  let hiredProfileId: string;
  const existingProfileId = params.existingProfileId ? String(params.existingProfileId).trim() : '';
  const newCollabName = String(params.newCollaborator?.name ?? '').trim();

  if (existingProfileId) {
    const profRes = await client
      .from('users_profiles')
      .select('*')
      .eq('tenant_id', cleanTenantId)
      .eq('id', existingProfileId)
      .single();
    const existingProf = unwrapQuery<any>(profRes, 'validação do colaborador existente para alocação');
    hiredProfileId = String(existingProf.id);

    const safePatch: Record<string, unknown> = {
      is_active: true,
      updated_at: new Date().toISOString()
    };
    if (slotRow.cargo_id) {
      safePatch.cargo_id = slotRow.cargo_id;
    }
    const providedPin = params.newCollaborator?.pin ? String(params.newCollaborator.pin).trim() : '';
    if (!existingProf.pin && FIVE_DIGIT_PIN_REGEX.test(providedPin)) {
      safePatch.pin = providedPin;
    }
    const updProf = await client
      .from('users_profiles')
      .update(safePatch)
      .eq('tenant_id', cleanTenantId)
      .eq('id', hiredProfileId);
    unwrapQuery(updProf, 'ativação e vínculo de cargo do colaborador contratado');
  } else if (newCollabName) {
    hiredProfileId = generateUuid();
    const rawPin = params.newCollaborator?.pin ? String(params.newCollaborator.pin).trim() : '';
    const pin = FIVE_DIGIT_PIN_REGEX.test(rawPin)
      ? rawPin
      : await generateUniqueCollaboratorPin(options);
    const rawEmail = params.newCollaborator?.email ? String(params.newCollaborator.email).trim() : '';
    const email = rawEmail || `${slugifyEmailLocalPart(newCollabName)}.${pin}@colaborador.local`;
    const rawPhone = params.newCollaborator?.phone ? String(params.newCollaborator.phone).trim() : '';

    const insProf = await client
      .from('users_profiles')
      .insert({
        id: hiredProfileId,
        tenant_id: cleanTenantId,
        name: newCollabName,
        email,
        phone: rawPhone || null,
        pin,
        role: 'operator',
        is_active: true,
        cargo_id: slotRow.cargo_id ?? null
      })
      .select('id')
      .single();
    unwrapQuery(insProf, 'cadastro do novo colaborador contratado');
  } else {
    throw new Error(
      'Selecione um colaborador já cadastrado ou preencha o nome do novo contratado para ocupar a vaga.'
    );
  }

  await ensureAdditivePermissions(client, hiredProfileId, slotRow.unit_id, slotRow.sector_id);

  // Append hired collaborator to matching checklists (by slot.checklist_ids or slot.cargo_id)
  const slotChecklistIds = new Set(normalizeUuidArray(slotRow.checklist_ids));
  const allChecklistsRes = await client
    .from('checklists')
    .select('id, cargo_ids, responsible_ids')
    .eq('tenant_id', cleanTenantId);
  const allChecklists = unwrapQuery<any[]>(allChecklistsRes, 'busca de rotinas da vaga') || [];

  const updatedChecklistIds: string[] = [];
  for (const chk of allChecklists) {
    const chkId = String(chk.id);
    const cargoIds = normalizeUuidArray(chk.cargo_ids);
    const matchesSlot =
      slotChecklistIds.has(chkId) ||
      (slotRow.cargo_id ? cargoIds.includes(String(slotRow.cargo_id)) : false);
    if (!matchesSlot) continue;

    const respIds = normalizeUuidArray(chk.responsible_ids);
    if (!respIds.includes(hiredProfileId)) {
      respIds.push(hiredProfileId);
      const updChk = await client
        .from('checklists')
        .update({
          responsible_ids: respIds,
          updated_at: new Date().toISOString()
        })
        .eq('tenant_id', cleanTenantId)
        .eq('id', chkId);
      unwrapQuery(updChk, 'vínculo automático do contratado às rotinas do cargo');
      updatedChecklistIds.push(chkId);
    }
  }

  const slotUpdatePayload: Record<string, unknown> = {
    profile_id: hiredProfileId,
    status: 'hired',
    updated_at: new Date().toISOString()
  };
  if (params.baseSalary !== undefined) {
    slotUpdatePayload.base_salary =
      params.baseSalary !== null && Number(params.baseSalary) > 0 ? Number(params.baseSalary) : null;
  }
  if (params.contractualStartTime !== undefined) {
    slotUpdatePayload.contractual_start_time = normalizeTimeHHMM(params.contractualStartTime, '11:00');
  }
  if (params.contractualEndTime !== undefined) {
    slotUpdatePayload.contractual_end_time = normalizeTimeHHMM(params.contractualEndTime, '23:00');
  }
  if (params.breakMinutes !== undefined) {
    slotUpdatePayload.break_minutes = Math.max(0, Math.round(Number(params.breakMinutes) || 0));
  }
  if (params.notes !== undefined) {
    slotUpdatePayload.notes = params.notes;
  }

  const updSlot = await client
    .from('hr_workforce_slots')
    .update(slotUpdatePayload)
    .eq('tenant_id', cleanTenantId)
    .eq('id', cleanSlotId);
  unwrapQuery(updSlot, 'efetivação da contratação na vaga');

  const refreshed = await fetchTenantHrWorkspace(
    cleanTenantId,
    slotRow.unit_id ? String(slotRow.unit_id) : null,
    options
  );
  const updatedSlot = refreshed.slots.find((s) => s.id === cleanSlotId);
  const updatedCollab = refreshed.collaborators.find((c) => c.id === hiredProfileId);
  if (!updatedSlot || !updatedCollab) {
    throw new Error('Contratação efetivada, mas falha ao recarregar os dados atualizados do posto.');
  }

  return {
    slot: updatedSlot,
    collaborator: updatedCollab,
    updatedChecklistIds
  };
}

// ============================================================================
// 6. Monthly Schedule Matrix Persistence (`draft_empty` Unlocked by Default)
// ============================================================================

export async function fetchMonthlySchedule(
  tenantId: string,
  unitId: string | null,
  yearMonth: string,
  slots: WorkforceSlot[],
  options?: HrServiceOptions
): Promise<MonthlyWorkforceSchedule> {
  const cleanTenantId = requireTenantId(tenantId);
  const cleanUnitId = unitId ? String(unitId).trim() : null;
  const cleanYearMonth = requireYearMonth(yearMonth);
  const client = await resolveSupabaseClient(options);

  let query = client
    .from('hr_monthly_schedules')
    .select('*')
    .eq('tenant_id', cleanTenantId)
    .eq('year_month', cleanYearMonth);
  query = cleanUnitId ? query.eq('unit_id', cleanUnitId) : query.is('unit_id', null);

  const rows = unwrapQuery<any[]>(await query, 'consulta da escala mensal') || [];
  const row = rows[0] || null;

  if (!row) {
    // Returns unlocked `draft_empty` structure in-memory without pre-locking a DB row
    return hydrateMonthSchedule({
      tenantId: cleanTenantId,
      unitId: cleanUnitId,
      yearMonth: cleanYearMonth,
      slots,
      savedCells: null,
      savedStatus: 'draft_empty'
    });
  }

  const hydrated = hydrateMonthSchedule({
    tenantId: cleanTenantId,
    unitId: cleanUnitId,
    yearMonth: cleanYearMonth,
    slots,
    savedCells: row.cells && typeof row.cells === 'object' ? row.cells : null,
    savedStatus: normalizeScheduleStatusFromDb(row.status)
  });

  const rawMeta = row.metadata && typeof row.metadata === 'object' ? row.metadata : {};
  const savedClosedWeekdays = Array.isArray(rawMeta.closedWeekdays)
    ? normalizeClosedWeekdays(rawMeta.closedWeekdays)
    : undefined;
  const savedFixedDsr =
    rawMeta.fixedDsrWeekday !== undefined
      ? normalizeSingleWeekdayKey(rawMeta.fixedDsrWeekday)
      : undefined;

  return {
    ...hydrated,
    ...(savedClosedWeekdays ? { closedWeekdays: savedClosedWeekdays } : {}),
    ...(savedFixedDsr !== undefined ? { fixedDsrWeekday: savedFixedDsr } : {}),
    simulationSummary:
      row.simulation_summary && typeof row.simulation_summary === 'object'
        ? (row.simulation_summary as SimulationPatternSummary)
        : hydrated.simulationSummary ?? null,
    updatedAt: row.updated_at ? String(row.updated_at) : undefined
  };
}

export async function saveMonthlySchedule(
  tenantId: string,
  unitId: string | null,
  yearMonth: string,
  schedule: MonthlyWorkforceSchedule,
  options?: SaveMonthlyScheduleOptions
): Promise<MonthlyWorkforceSchedule> {
  const cleanTenantId = requireTenantId(tenantId);
  const cleanUnitId = unitId ? String(unitId).trim() : null;
  const cleanYearMonth = requireYearMonth(yearMonth);
  const client = await resolveSupabaseClient(options);

  let lookup = client
    .from('hr_monthly_schedules')
    .select('id, metadata')
    .eq('tenant_id', cleanTenantId)
    .eq('year_month', cleanYearMonth);
  lookup = cleanUnitId ? lookup.eq('unit_id', cleanUnitId) : lookup.is('unit_id', null);

  const existingRows = unwrapQuery<any[]>(await lookup, 'verificação de escala mensal existente') || [];
  const existing = existingRows[0] || null;

  const nowIso = new Date().toISOString();
  const status: MonthlyScheduleStatus = normalizeScheduleStatusFromDb(
    schedule?.status || 'draft_editing'
  );

  const dbPayload: Record<string, unknown> = {
    tenant_id: cleanTenantId,
    unit_id: cleanUnitId,
    year_month: cleanYearMonth,
    status,
    cells: schedule?.cells || {},
    slot_snapshots: schedule?.slotSnapshots || {},
    simulation_summary: schedule?.simulationSummary ?? null,
    metadata: {
      ...(existing?.metadata || {}),
      ...(options?.metadata || {}),
      slotOrder: Array.isArray(schedule?.slotOrder) ? schedule.slotOrder : [],
      ...(Array.isArray(schedule?.closedWeekdays)
        ? { closedWeekdays: schedule.closedWeekdays }
        : {}),
      ...(schedule?.fixedDsrWeekday !== undefined
        ? { fixedDsrWeekday: schedule.fixedDsrWeekday }
        : {})
    },
    updated_by: options?.updatedBy ?? null,
    updated_at: nowIso
  };

  let savedRow: any;
  if (existing?.id) {
    const updRes = await client
      .from('hr_monthly_schedules')
      .update(dbPayload)
      .eq('tenant_id', cleanTenantId)
      .eq('id', existing.id)
      .select('*')
      .single();
    savedRow = unwrapQuery<any>(updRes, 'salvamento da escala mensal');
  } else {
    const insRes = await client
      .from('hr_monthly_schedules')
      .insert({ id: generateUuid(), ...dbPayload })
      .select('*')
      .single();
    savedRow = unwrapQuery<any>(insRes, 'criação da escala mensal');
  }

  return {
    ...schedule,
    tenantId: cleanTenantId,
    unitId: cleanUnitId,
    yearMonth: cleanYearMonth,
    status: normalizeScheduleStatusFromDb(savedRow.status),
    updatedAt: savedRow.updated_at ? String(savedRow.updated_at) : nowIso
  };
}

export async function resetMonthlySchedule(
  tenantId: string,
  unitId: string | null,
  yearMonth: string,
  slots: WorkforceSlot[],
  options?: HrServiceOptions
): Promise<MonthlyWorkforceSchedule> {
  const cleanTenantId = requireTenantId(tenantId);
  const cleanUnitId = unitId ? String(unitId).trim() : null;
  const cleanYearMonth = requireYearMonth(yearMonth);
  const client = await resolveSupabaseClient(options);

  const emptySchedule = clearMonthSchedule(
    createEmptyMonthSchedule({
      tenantId: cleanTenantId,
      unitId: cleanUnitId,
      yearMonth: cleanYearMonth,
      slots
    })
  );

  let lookup = client
    .from('hr_monthly_schedules')
    .select('id')
    .eq('tenant_id', cleanTenantId)
    .eq('year_month', cleanYearMonth);
  lookup = cleanUnitId ? lookup.eq('unit_id', cleanUnitId) : lookup.is('unit_id', null);

  const existingRows = unwrapQuery<any[]>(await lookup, 'consulta para reset da escala mensal') || [];
  const existing = existingRows[0] || null;

  if (existing?.id) {
    const nowIso = new Date().toISOString();
    const updRes = await client
      .from('hr_monthly_schedules')
      .update({
        status: 'draft_empty',
        cells: {},
        simulation_summary: null,
        updated_at: nowIso
      })
      .eq('tenant_id', cleanTenantId)
      .eq('id', existing.id)
      .select('updated_at')
      .single();
    const saved = unwrapQuery<any>(updRes, 'reset da escala mensal para estado em branco');
    return {
      ...emptySchedule,
      status: 'draft_empty',
      simulationSummary: null,
      updatedAt: saved?.updated_at ? String(saved.updated_at) : nowIso
    };
  }

  return {
    ...emptySchedule,
    status: 'draft_empty',
    simulationSummary: null
  };
}
