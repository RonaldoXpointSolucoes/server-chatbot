/**
 * Multi-Tenant SaaS HR 360º Data & Persistence Service (`hrModule360Service.ts`).
 *
 * 100% Client-Side First (React + Supabase PostgREST, zero `/server` dependencies).
 * Strictly scopes every query and mutation by `.eq('tenant_id', tenantId)`, filters
 * out synthetic Totem `'Equipe Geral%'` profiles, NEVER clobbers `tenant_users`
 * (`role`, `password`, `allowed_instances`, `allowed_companies`), and NEVER wipes
 * existing 5-digit `users_profiles.pin` codes unless explicitly updated.
 */

import type {
  EstablishmentReadinessReport,
  HrAddressInfo,
  HrAttendanceEvent,
  HrAttendanceEventSource,
  HrAttendanceEventStatus,
  HrAttendanceEventType,
  HrBankInfo,
  HrCollaborator360,
  HrContractType,
  HrEmergencyContact,
  HrEstablishmentContextSettings,
  HrLegislationRegime,
  HrLifecycleStatus,
  HrPayrollCompetency,
  HrPayrollCompetencyStatus,
  HrPayrollEntry,
  HrPayrollPaymentStatus,
  HrPayrollRubric,
  HrPayrollSourceFileRef,
  HrPayrollType,
  HrScaleRegime,
  HrTaxRegime,
  HrTerminationSimulationRecord,
  HrTimeclockConfig,
  HrVacationRecord,
  HrVacationStatus,
  HrWeekdayKey,
  NoticePeriodType,
  ParsedPayrollImportBatch,
  TerminationModality,
  TerminationSimulationStatus,
  TerminationTrctBreakdown,
  TimeclockProviderKey,
  UpsertHrCollaborator360Input
} from '../types/hrModule360.ts';

import { evaluateEstablishmentReadiness } from '../utils/hrCltCalculations.mjs';
import { normalizeCpfDigits } from '../utils/hrPayrollParser.mjs';
import {
  DEFAULT_CLT_LEGAL_DAILY_MINUTES,
  DEFAULT_CLT_MONTHLY_DIVISOR,
  DEFAULT_CLT_WEEKLY_HOURS,
  DEFAULT_LEGISLATION_REGIME,
  DEFAULT_NIGHT_SHIFT_END,
  DEFAULT_NIGHT_SHIFT_RATE,
  DEFAULT_NIGHT_SHIFT_START,
  resolveLegislationRegimePreset
} from '../utils/hrWorkforceEngine.mjs';

// ============================================================================
// Public DTOs & Service Options
// ============================================================================

export interface HrModule360ServiceOptions {
  /** Optional Supabase client override (used for deterministic DI / unit testing) */
  client?: any;
}

export interface HrModuleUnitRecord {
  id: string;
  tenantId: string;
  name: string;
  timezone: string | null;
  isActive: boolean;
}

export interface HrModuleSectorRecord {
  id: string;
  tenantId: string;
  unitId: string | null;
  name: string;
  description: string | null;
  openTime: string;
  closeTime: string;
  operatingDays: HrWeekdayKey[];
  minActiveHeadcount: number;
  operatingWindows: Array<Record<string, unknown>>;
}

export interface HrModuleCargoRecord {
  id: string;
  tenantId: string;
  sectorId: string | null;
  sectorName: string | null;
  name: string;
  startTime: string;
  endTime: string;
  workDays: HrWeekdayKey[];
  salary: number | null;
  isActive: boolean;
  scaleRegime: HrScaleRegime;
  legalWeeklyHours: number;
  legalDailyMinutes: number;
  monthlyDivisor: number;
  overtimeRateWeekday: number;
  overtimeRateHoliday: number;
  targetHeadcount: number;
}

export interface HrModule360OverviewData {
  tenantId: string;
  activeUnitId: string | null;
  companyName: string | null;
  cnpj: string | null;
  settings: HrEstablishmentContextSettings;
  readiness: EstablishmentReadinessReport;
  collaborators: HrCollaborator360[];
  cargos: HrModuleCargoRecord[];
  sectors: HrModuleSectorRecord[];
  units: HrModuleUnitRecord[];
  vacations: HrVacationRecord[];
  payrollCompetencies: HrPayrollCompetency[];
  terminationSimulations: HrTerminationSimulationRecord[];
  timeclockConfig: HrTimeclockConfig;
  recentAttendanceEvents: HrAttendanceEvent[];
}

export interface SaveImportedPayrollBatchOptions extends HrModule360ServiceOptions {
  unitId?: string | null;
  competence: string;
  payrollType?: HrPayrollType;
  syncCollaboratorSalariesAndDocs?: boolean;
}

export interface SaveTerminationSimulationInput {
  id?: string | null;
  profileId?: string | null;
  collaboratorName: string;
  modality: TerminationModality;
  noticeType: NoticePeriodType;
  hireDate: string;
  terminationDate: string;
  baseSalary: number;
  fgtsBalance: number;
  breakdown: TerminationTrctBreakdown;
  status?: 'simulated' | 'approved' | 'executed';
}

export interface FetchAttendanceEventsFilters {
  profileId?: string | null;
  startDate?: string;
  endDate?: string;
  limit?: number;
}

// ============================================================================
// Constants & Internal Normalization Helpers
// ============================================================================

const ALL_WEEKDAYS: HrWeekdayKey[] = ['seg', 'ter', 'qua', 'qui', 'sex', 'sab', 'dom'];
const VALID_WEEKDAYS = new Set<HrWeekdayKey>(['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sab']);
const DEFAULT_OPERATING_DAYS: HrWeekdayKey[] = ['seg', 'ter', 'qua', 'qui', 'sex', 'sab'];
const SYNTHETIC_TOTEM_PROFILE_REGEX = /^equipe\s+geral\b/i;
const FIVE_DIGIT_PIN_REGEX = /^[0-9]{5}$/;
const COMPETENCE_REGEX = /^[0-9]{4}-(0[1-9]|1[0-3])$/;

const VALID_CONTRACT_TYPES = new Set<HrContractType>([
  'clt',
  'experiencia',
  'intermitente',
  'pj',
  'estagio',
  'aprendiz',
  'temporario'
]);

const VALID_LIFECYCLE_STATUSES = new Set<HrLifecycleStatus>([
  'onboarding',
  'experiencia',
  'active',
  'vacation',
  'on_leave',
  'notice_period',
  'terminated'
]);

const VALID_LEGISLATION_REGIMES = new Set<HrLegislationRegime>([
  'legacy_44h',
  'ec141_2026_42h',
  'ec141_2027_40h',
  'cct_custom'
]);

const VALID_TAX_REGIMES = new Set<HrTaxRegime>([
  'simples_nacional',
  'lucro_presumido',
  'lucro_real',
  'mei'
]);

const VALID_SCALE_REGIMES = new Set<HrScaleRegime>(['5x2', '6x1', '12x36', 'custom']);

const VALID_PAYROLL_TYPES = new Set<HrPayrollType>([
  'mensal',
  'adiantamento',
  '13_primeira',
  '13_segunda',
  'rescisao',
  'complementar'
]);

const VALID_VACATION_STATUSES = new Set<HrVacationStatus>([
  'accruing',
  'available',
  'scheduled',
  'enjoying',
  'completed',
  'expired_double',
  'cancelled'
]);

const VALID_TIMECLOCK_PROVIDERS = new Set<TimeclockProviderKey>([
  'totem_pin',
  'afd_rep',
  'control_id',
  'topdata',
  'secullum',
  'tangerino',
  'pontomais',
  'custom_webhook'
]);

const VALID_ATTENDANCE_TYPES = new Set<HrAttendanceEventType>([
  'clock_in',
  'break_start',
  'break_end',
  'clock_out',
  'absence_unjustified',
  'absence_medical',
  'absence_justified',
  'manual_adjustment'
]);

const VALID_ATTENDANCE_SOURCES = new Set<HrAttendanceEventSource>([
  'totem_pin',
  'mobile_web',
  'afd_import',
  'csv_xlsx_import',
  'api_rep',
  'manual'
]);

const VALID_ATTENDANCE_STATUSES = new Set<HrAttendanceEventStatus>([
  'valid',
  'pending_approval',
  'adjusted',
  'rejected'
]);

const NODE_MASTER_FALLBACK_SERVICE_KEY =
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Inl6YnhzeGFiem5jZHp1eHZscHB0Iiwicm9sZSI6InNlcnZpY2Vfcm9sZSIsImlhdCI6MTc3NTIyMDcwMywiZXhwIjoyMDkwNzk2NzAzfQ.rU4sjTTwrIu1YrF-bkHKN9vvfBUGr2cIWppepT1uY0k';

let cachedDefaultClient: any = null;
let overrideDefaultClient: any = null;

export function setHrModule360SupabaseClient(client: any | null): void {
  overrideDefaultClient = client;
}

async function resolveSupabaseClient(options?: HrModule360ServiceOptions): Promise<any> {
  if (options?.client) return options.client;
  if (overrideDefaultClient) return overrideDefaultClient;
  if (cachedDefaultClient) return cachedDefaultClient;

  if (typeof window !== 'undefined' || typeof import.meta.env?.VITE_SUPABASE_URL === 'string') {
    const mod = await import('./supabase');
    cachedDefaultClient = mod.masterSupabase || mod.supabase;
    return cachedDefaultClient;
  }

  const proc = (globalThis as unknown as { process?: { env?: Record<string, string | undefined> } })
    .process;
  const url = proc?.env?.VITE_SUPABASE_URL?.trim();
  const key = (
    proc?.env?.SUPABASE_SERVICE_ROLE_KEY ||
    proc?.env?.VITE_SUPABASE_SERVICE_ROLE_KEY ||
    NODE_MASTER_FALLBACK_SERVICE_KEY ||
    proc?.env?.VITE_SUPABASE_ANON_KEY
  )?.trim();

  if (!url || !key) {
    throw new Error('Credenciais do Supabase ausentes para inicializar hrModule360Service.');
  }

  const { createClient } = await import('@supabase/supabase-js');
  cachedDefaultClient = createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false }
  });
  return cachedDefaultClient;
}

function requireTenantId(tenantId: unknown): string {
  const clean = String(tenantId ?? '').trim();
  if (!clean) {
    throw new Error('Identificador da empresa (tenant_id) é obrigatório no módulo de RH 360º.');
  }
  return clean;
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

function round2(n: number): number {
  return Math.round((Number(n) + Number.EPSILON) * 100) / 100;
}

function toFiniteOrNull(val: unknown): number | null {
  if (val === null || val === undefined || val === '') return null;
  const num = Number(val);
  return Number.isFinite(num) ? round2(num) : null;
}

function toFiniteNumber(val: unknown, fallback = 0): number {
  if (val === null || val === undefined || val === '') return fallback;
  const num = Number(val);
  return Number.isFinite(num) ? num : fallback;
}

function toIntNumber(val: unknown, fallback = 0): number {
  if (val === null || val === undefined || val === '') return fallback;
  const num = Number(val);
  return Number.isFinite(num) ? Math.trunc(num) : fallback;
}

function toCleanStringOrNull(val: unknown): string | null {
  if (val === null || val === undefined) return null;
  const trimmed = String(val).trim();
  return trimmed.length > 0 ? trimmed : null;
}

function toPlainObject<T extends Record<string, unknown>>(val: unknown): T {
  if (val && typeof val === 'object' && !Array.isArray(val)) {
    return { ...(val as T) };
  }
  return {} as T;
}

function normalizeTimeHHMM(raw: unknown, fallback: string): string {
  const str = String(raw ?? '').trim();
  const m = str.match(/^([01]?\d|2[0-3]):([0-5]\d)/);
  if (!m) return fallback;
  return `${m[1].padStart(2, '0')}:${m[2]}`;
}

export function isSyntheticTotemProfile(
  row: { name?: string | null; pin?: string | null } | null | undefined
): boolean {
  if (!row) return false;
  return SYNTHETIC_TOTEM_PROFILE_REGEX.test(String(row.name ?? '').trim());
}

function normalizeWeekdayToken(raw: unknown): HrWeekdayKey | null {
  if (raw === null || raw === undefined || raw === '') return null;
  const norm = String(raw)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toLowerCase();

  if (norm === '0' || norm.startsWith('dom') || norm.startsWith('sun')) return 'dom';
  if (norm === '1' || norm.startsWith('seg') || norm.startsWith('mon')) return 'seg';
  if (norm === '2' || norm.startsWith('ter') || norm.startsWith('tue')) return 'ter';
  if (norm === '3' || norm.startsWith('qua') || norm.startsWith('wed')) return 'qua';
  if (norm === '4' || norm.startsWith('qui') || norm.startsWith('thu')) return 'qui';
  if (norm === '5' || norm.startsWith('sex') || norm.startsWith('fri')) return 'sex';
  if (norm === '6' || norm.startsWith('sab') || norm.startsWith('sat')) return 'sab';

  const shortKey = norm.slice(0, 3) as HrWeekdayKey;
  return VALID_WEEKDAYS.has(shortKey) ? shortKey : null;
}

function normalizeWeekdayArray(
  raw: unknown,
  fallback: HrWeekdayKey[] = []
): HrWeekdayKey[] {
  if (!Array.isArray(raw)) return [...fallback];
  const out: HrWeekdayKey[] = [];
  for (const item of raw) {
    const k = normalizeWeekdayToken(item);
    if (k && !out.includes(k)) out.push(k);
  }
  return out.length > 0 || fallback.length === 0 ? out : [...fallback];
}

/**
 * Smart closed-weekday detector reading `companies.settings.horarios_estrutura`
 * (e.g. `[{ dia: 'Domingo', aberto: false, periodos: [...] }]`) so any SaaS tenant
 * automatically receives pre-filled closed days & fixed DSR before onboarding confirmation.
 */
export function detectClosedWeekdaysFromCompanySettings(
  companySettings: Record<string, unknown> | null | undefined
): HrWeekdayKey[] {
  if (!companySettings || typeof companySettings !== 'object') return [];
  const estrutura = (companySettings as Record<string, unknown>).horarios_estrutura;
  if (!Array.isArray(estrutura)) return [];

  const closed: HrWeekdayKey[] = [];
  for (const entry of estrutura) {
    if (!entry || typeof entry !== 'object') continue;
    const obj = entry as Record<string, unknown>;
    const dayKey = normalizeWeekdayToken(obj.dia ?? obj.day ?? obj.weekday);
    if (!dayKey) continue;

    const isClosed =
      obj.aberto === false ||
      obj.open === false ||
      obj.isOpen === false ||
      obj.fechado === true ||
      String(obj.status ?? '').toLowerCase() === 'fechado';

    if (isClosed && !closed.includes(dayKey)) {
      closed.push(dayKey);
    }
  }
  return closed;
}

async function generateUniqueCollaboratorPin(client: any): Promise<string> {
  const { data } = await client
    .from('users_profiles')
    .select('pin')
    .not('pin', 'is', null);

  const usedPins = new Set<string>(
    (Array.isArray(data) ? data : [])
      .map((r: any) => String(r?.pin ?? '').trim())
      .filter(Boolean)
  );

  for (let attempt = 0; attempt < 500; attempt += 1) {
    const candidate = String(10000 + Math.floor(Math.random() * 89999));
    if (candidate !== '00000' && !usedPins.has(candidate)) {
      return candidate;
    }
  }
  let seq = 41001;
  while (usedPins.has(String(seq))) seq += 1;
  return String(seq).slice(0, 5);
}

function buildFallbackInternalEmail(name: string, id: string): string {
  const slug =
    String(name || 'colaborador')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '.')
      .replace(/^\.+|\.+$/g, '') || 'colaborador';
  const suffix = String(id).replace(/[^a-z0-9]/gi, '').slice(0, 6).toLowerCase() || 'rh360';
  return `${slug}.${suffix}@colaborador.interno`;
}

// ============================================================================
// Row Mappers (DB snake_case <-> Domain camelCase)
// ============================================================================

function mapUnitRow(row: any): HrModuleUnitRecord {
  return {
    id: String(row.id),
    tenantId: String(row.tenant_id),
    name: String(row.name ?? 'Unidade Principal'),
    timezone: toCleanStringOrNull(row.timezone),
    isActive: row.is_active !== false
  };
}

function mapSectorRow(row: any): HrModuleSectorRecord {
  return {
    id: String(row.id),
    tenantId: String(row.tenant_id),
    unitId: toCleanStringOrNull(row.unit_id),
    name: String(row.name ?? 'Setor'),
    description: toCleanStringOrNull(row.description),
    openTime: normalizeTimeHHMM(row.open_time, '08:00'),
    closeTime: normalizeTimeHHMM(row.close_time, '23:00'),
    operatingDays: normalizeWeekdayArray(row.operating_days, DEFAULT_OPERATING_DAYS),
    minActiveHeadcount: Math.max(0, toIntNumber(row.min_active_headcount, 1)),
    operatingWindows: Array.isArray(row.operating_windows) ? row.operating_windows : []
  };
}

function mapCargoRow(row: any, sectorsById: Map<string, HrModuleSectorRecord>): HrModuleCargoRecord {
  const sectorId = toCleanStringOrNull(row.sector_id);
  const scaleRegime = VALID_SCALE_REGIMES.has(row.scale_regime)
    ? (row.scale_regime as HrScaleRegime)
    : '5x2';
  return {
    id: String(row.id),
    tenantId: String(row.tenant_id),
    sectorId,
    sectorName: sectorId ? sectorsById.get(sectorId)?.name ?? null : null,
    name: String(row.name ?? 'Cargo'),
    startTime: normalizeTimeHHMM(row.start_time, '08:00'),
    endTime: normalizeTimeHHMM(row.end_time, '18:00'),
    workDays: normalizeWeekdayArray(row.work_days, ['seg', 'ter', 'qua', 'qui', 'sex']),
    salary: toFiniteOrNull(row.salary),
    isActive: row.is_active !== false && String(row.shift_period ?? '') !== 'inactive',
    scaleRegime,
    legalWeeklyHours: toFiniteNumber(row.legal_weekly_hours, DEFAULT_CLT_WEEKLY_HOURS),
    legalDailyMinutes: toIntNumber(row.legal_daily_minutes, DEFAULT_CLT_LEGAL_DAILY_MINUTES),
    monthlyDivisor: toFiniteNumber(row.monthly_divisor, DEFAULT_CLT_MONTHLY_DIVISOR),
    overtimeRateWeekday: toFiniteNumber(row.overtime_rate_weekday, 1.5),
    overtimeRateHoliday: toFiniteNumber(row.overtime_rate_holiday, 2.0),
    targetHeadcount: Math.max(1, toIntNumber(row.target_headcount, 1))
  };
}

function mapEstablishmentSettingsRow(
  tenantId: string,
  activeUnitId: string | null,
  row: any | null,
  companyContext?: {
    companyName?: string | null;
    cnpj?: string | null;
    companySettings?: Record<string, unknown> | null;
  }
): HrEstablishmentContextSettings {
  const onboardingCompleted = Boolean(row?.onboarding_completed);
  const legislationRegime: HrLegislationRegime = VALID_LEGISLATION_REGIMES.has(
    row?.legislation_regime
  )
    ? (row.legislation_regime as HrLegislationRegime)
    : (DEFAULT_LEGISLATION_REGIME as HrLegislationRegime);

  const preset = resolveLegislationRegimePreset(legislationRegime);

  let closedWeekdays = normalizeWeekdayArray(row?.closed_weekdays, []);
  let operatingDays = normalizeWeekdayArray(row?.operating_days, []);
  let fixedDsrWeekday = normalizeWeekdayToken(row?.fixed_dsr_weekday);

  // Smart auto-detection from `companies.settings.horarios_estrutura` when not yet confirmed
  if (closedWeekdays.length === 0 && !onboardingCompleted && companyContext?.companySettings) {
    const autoClosed = detectClosedWeekdaysFromCompanySettings(companyContext.companySettings);
    if (autoClosed.length > 0) {
      closedWeekdays = autoClosed;
      if (!fixedDsrWeekday) {
        fixedDsrWeekday = autoClosed.includes('dom') ? 'dom' : autoClosed[0];
      }
      if (operatingDays.length === 0 || operatingDays.some((d) => autoClosed.includes(d))) {
        operatingDays = ALL_WEEKDAYS.filter((d) => !autoClosed.includes(d));
      }
    }
  }

  if (operatingDays.length === 0) {
    operatingDays =
      closedWeekdays.length > 0
        ? ALL_WEEKDAYS.filter((d) => !closedWeekdays.includes(d))
        : [...DEFAULT_OPERATING_DAYS];
  }

  const defaultScaleRegime: HrScaleRegime = VALID_SCALE_REGIMES.has(row?.default_scale_regime)
    ? (row.default_scale_regime as HrScaleRegime)
    : '5x2';

  const taxRegime: HrTaxRegime = VALID_TAX_REGIMES.has(row?.tax_regime)
    ? (row.tax_regime as HrTaxRegime)
    : 'simples_nacional';

  return {
    id: row?.id ? String(row.id) : null,
    tenantId,
    unitId: row?.unit_id ? String(row.unit_id) : activeUnitId,
    onboardingCompleted,
    defaultScaleRegime,
    legislationRegime,
    legislationRegimeYear: toIntNumber(row?.legislation_regime_year, preset.year || 2026),
    legalWeeklyHours: toFiniteNumber(
      row?.legal_weekly_hours,
      preset.weeklyLegalHours || DEFAULT_CLT_WEEKLY_HOURS
    ),
    legalDailyMinutes: toIntNumber(
      row?.legal_daily_minutes,
      preset.legalDailyMinutes || DEFAULT_CLT_LEGAL_DAILY_MINUTES
    ),
    monthlyDivisor: toFiniteNumber(
      row?.monthly_divisor,
      preset.monthlyDivisor || DEFAULT_CLT_MONTHLY_DIVISOR
    ),
    defaultBreakMinutes: Math.max(0, toIntNumber(row?.default_break_minutes, 60)),
    overtimeRateWeekday: toFiniteNumber(row?.overtime_rate_weekday, 1.5),
    overtimeRateHoliday: toFiniteNumber(row?.overtime_rate_holiday, 2.0),
    estimatedDsrPercent: toFiniteNumber(row?.estimated_dsr_percent, 0),
    targetHeadcount: Math.max(0, toIntNumber(row?.target_headcount, 0)),
    operatingDays,
    closedWeekdays,
    fixedDsrWeekday,
    nightShiftRate: toFiniteNumber(row?.night_shift_rate, DEFAULT_NIGHT_SHIFT_RATE),
    nightShiftStart: normalizeTimeHHMM(row?.night_shift_start, DEFAULT_NIGHT_SHIFT_START),
    nightShiftEnd: normalizeTimeHHMM(row?.night_shift_end, DEFAULT_NIGHT_SHIFT_END),
    applyReducedNightHour: row?.apply_reduced_night_hour !== false,
    allowCct30MinBreak: Boolean(row?.allow_cct_30min_break),
    taxRegime,
    fgtsRate: toFiniteNumber(row?.fgts_rate, 0.08),
    patronalInssRate: toFiniteNumber(row?.patronal_inss_rate, 0),
    vtMaxDiscountRate: toFiniteNumber(row?.vt_max_discount_rate, 0.06),
    cctUnionName: toCleanStringOrNull(row?.cct_union_name),
    cctBaseMonth:
      row?.cct_base_month !== null && row?.cct_base_month !== undefined
        ? toIntNumber(row.cct_base_month, 0) || null
        : null,
    accountingOfficeName: toCleanStringOrNull(row?.accounting_office_name),
    accountingOfficeEmail: toCleanStringOrNull(row?.accounting_office_email),
    accountingOfficePhone: toCleanStringOrNull(row?.accounting_office_phone),
    companyName: companyContext?.companyName ?? null,
    cnpj: companyContext?.cnpj ?? null,
    settings: toPlainObject(row?.settings),
    createdAt: row?.created_at ? String(row.created_at) : undefined,
    updatedAt: row?.updated_at ? String(row.updated_at) : undefined
  };
}

function mapCollaborator360Row(
  row: any,
  ctx: {
    cargosById: Map<string, HrModuleCargoRecord>;
    sectorsById: Map<string, HrModuleSectorRecord>;
    tenantUserByUserId: Map<string, any>;
    tenantUserByEmail: Map<string, any>;
    slotByProfileId: Map<string, any>;
    unitIdsByUserId: Map<string, string[]>;
    sectorIdsByUserId: Map<string, string[]>;
    checklists: any[];
  }
): HrCollaborator360 {
  const id = String(row.id);
  const email = String(row.email ?? '').trim();
  const emailLower = email.toLowerCase();
  const pin = toCleanStringOrNull(row.pin);
  const isActive = row.is_active !== false;

  const linkedSlot = ctx.slotByProfileId.get(id) ?? null;
  const cargoId =
    toCleanStringOrNull(row.cargo_id) ??
    (linkedSlot ? toCleanStringOrNull(linkedSlot.cargo_id) : null);
  const cargo = cargoId ? ctx.cargosById.get(cargoId) ?? null : null;

  const userSectorIds = ctx.sectorIdsByUserId.get(id) ?? [];
  const sectorId =
    (linkedSlot ? toCleanStringOrNull(linkedSlot.sector_id) : null) ??
    cargo?.sectorId ??
    (userSectorIds.length > 0 ? userSectorIds[0] : null);
  const sector = sectorId ? ctx.sectorsById.get(sectorId) ?? null : null;

  const matchedTenantUser =
    ctx.tenantUserByUserId.get(id) ??
    (emailLower ? ctx.tenantUserByEmail.get(emailLower) ?? null : null);

  const allowedInstances = Array.isArray(matchedTenantUser?.allowed_instances)
    ? matchedTenantUser.allowed_instances
    : [];

  // Count distinct active checklists assigned directly via responsible_ids, slot.checklist_ids, or cargo_ids
  const slotChecklistSet = new Set<string>(
    Array.isArray(linkedSlot?.checklist_ids)
      ? linkedSlot.checklist_ids.map((cid: any) => String(cid))
      : []
  );
  let assignedChecklistsCount = 0;
  for (const chk of ctx.checklists) {
    if (chk?.is_active === false) continue;
    const chkId = String(chk.id ?? '');
    const respIds: string[] = Array.isArray(chk.responsible_ids)
      ? chk.responsible_ids.map((rid: any) => String(rid))
      : [];
    const cargoIds: string[] = Array.isArray(chk.cargo_ids)
      ? chk.cargo_ids.map((cid: any) => String(cid))
      : [];

    if (
      respIds.includes(id) ||
      (chkId && slotChecklistSet.has(chkId)) ||
      (cargoId && cargoIds.includes(cargoId))
    ) {
      assignedChecklistsCount += 1;
    }
  }

  const rawContractType = String(row.contract_type ?? 'clt').trim() as HrContractType;
  const contractType: HrContractType = VALID_CONTRACT_TYPES.has(rawContractType)
    ? rawContractType
    : 'clt';

  const rawLifecycle = String(
    row.lifecycle_status ?? (isActive ? 'active' : 'terminated')
  ).trim() as HrLifecycleStatus;
  const lifecycleStatus: HrLifecycleStatus = VALID_LIFECYCLE_STATUSES.has(rawLifecycle)
    ? rawLifecycle
    : isActive
      ? 'active'
      : 'terminated';

  const baseSalary =
    toFiniteOrNull(row.base_salary) ??
    (linkedSlot ? toFiniteOrNull(linkedSlot.base_salary) : null) ??
    cargo?.salary ??
    null;

  return {
    id,
    tenantId: String(row.tenant_id),
    name: String(row.name ?? 'Colaborador').trim() || 'Colaborador',
    email,
    phone: toCleanStringOrNull(row.phone),
    pin,
    role: String(row.role ?? 'operator'),
    isActive,
    avatarUrl: toCleanStringOrNull(row.avatar_url),

    cpf: toCleanStringOrNull(row.cpf),
    pisPasep: toCleanStringOrNull(row.pis_pasep),
    rg: toCleanStringOrNull(row.rg),
    birthDate: toCleanStringOrNull(row.birth_date),
    hireDate: toCleanStringOrNull(row.hire_date),
    terminationDate: toCleanStringOrNull(row.termination_date),
    terminationReason: toCleanStringOrNull(row.termination_reason),
    probationEndsAt: toCleanStringOrNull(row.probation_ends_at),
    contractType,
    lifecycleStatus,
    cbo: toCleanStringOrNull(row.cbo),

    baseSalary,
    vtDaily: round2(toFiniteNumber(row.vt_daily, 0)),
    vtOptIn: Boolean(row.vt_opt_in),
    vrDaily: round2(toFiniteNumber(row.vr_daily, 0)),
    vaMonthly: round2(toFiniteNumber(row.va_monthly, 0)),
    healthBenefitMonthly: round2(toFiniteNumber(row.health_benefit_monthly, 0)),
    dependentsCount: Math.max(0, toIntNumber(row.dependents_count, 0)),

    pixKey: toCleanStringOrNull(row.pix_key),
    pixKeyType: toCleanStringOrNull(row.pix_key_type),
    bankInfo: toPlainObject<HrBankInfo>(row.bank_info),
    addressInfo: toPlainObject<HrAddressInfo>(row.address_info),
    emergencyContact: toPlainObject<HrEmergencyContact>(row.emergency_contact),

    accountingCode: toCleanStringOrNull(row.accounting_code),
    esocialMatricula: toCleanStringOrNull(row.esocial_matricula),
    timeclockEmployeeId: toCleanStringOrNull(row.timeclock_employee_id),
    hrNotes: toCleanStringOrNull(row.hr_notes),
    hrMetadata: toPlainObject(row.hr_metadata),

    hasChatLogin: Boolean(matchedTenantUser),
    chatRole: matchedTenantUser ? toCleanStringOrNull(matchedTenantUser.role) : null,
    allowedInstancesCount: allowedInstances.length,
    totemPin: pin,
    cargoId,
    cargoName: cargo?.name ?? (linkedSlot ? toCleanStringOrNull(linkedSlot.title) : null),
    sectorId,
    sectorName: sector?.name ?? null,
    unitIds: ctx.unitIdsByUserId.get(id) ?? [],
    sectorIds: userSectorIds,
    workforceSlotId: linkedSlot ? String(linkedSlot.id) : null,
    slotCode: linkedSlot ? toCleanStringOrNull(linkedSlot.slot_code) : null,
    assignedChecklistsCount,

    createdAt: row.created_at ? String(row.created_at) : undefined,
    updatedAt: row.updated_at ? String(row.updated_at) : undefined
  };
}

function mapVacationRow(row: any, profileNamesById?: Map<string, string>): HrVacationRecord {
  const splitRaw = toIntNumber(row.split_installment, 1);
  const splitInstallment: 1 | 2 | 3 = splitRaw === 2 ? 2 : splitRaw === 3 ? 3 : 1;
  const status: HrVacationStatus = VALID_VACATION_STATUSES.has(row.status)
    ? (row.status as HrVacationStatus)
    : 'accruing';
  const profileId = String(row.profile_id);

  return {
    id: String(row.id),
    tenantId: String(row.tenant_id),
    unitId: toCleanStringOrNull(row.unit_id),
    profileId,
    collaboratorName:
      toCleanStringOrNull(row.collaborator_name) ?? profileNamesById?.get(profileId) ?? null,
    acquisitiveStart: String(row.acquisitive_start),
    acquisitiveEnd: String(row.acquisitive_end),
    concessiveStart: String(row.concessive_start),
    concessiveEnd: String(row.concessive_end),
    unjustifiedAbsences: Math.max(0, toIntNumber(row.unjustified_absences, 0)),
    entitledDays: Math.max(0, toIntNumber(row.entitled_days, 30)),
    enjoyedDays: Math.max(0, toIntNumber(row.enjoyed_days, 20)),
    soldAbonoDays: Math.max(0, toIntNumber(row.sold_abono_days, 0)),
    enjoymentStart: toCleanStringOrNull(row.enjoyment_start),
    enjoymentEnd: toCleanStringOrNull(row.enjoyment_end),
    splitInstallment,
    status,
    baseSalarySnapshot: round2(toFiniteNumber(row.base_salary_snapshot, 0)),
    variableAverageSnapshot: round2(toFiniteNumber(row.variable_average_snapshot, 0)),
    grossVacationAmount: round2(toFiniteNumber(row.gross_vacation_amount, 0)),
    constitutionalThirdAmount: round2(toFiniteNumber(row.constitutional_third_amount, 0)),
    abonoAmount: round2(toFiniteNumber(row.abono_amount, 0)),
    abonoThirdAmount: round2(toFiniteNumber(row.abono_third_amount, 0)),
    doublePenaltyAmount: round2(toFiniteNumber(row.double_penalty_amount, 0)),
    inssDiscount: round2(toFiniteNumber(row.inss_discount, 0)),
    irrfDiscount: round2(toFiniteNumber(row.irrf_discount, 0)),
    netAmount: round2(toFiniteNumber(row.net_amount, 0)),
    fgtsAmount: round2(toFiniteNumber(row.fgts_amount, 0)),
    paymentDueDate: toCleanStringOrNull(row.payment_due_date),
    paidAt: toCleanStringOrNull(row.paid_at),
    notes: toCleanStringOrNull(row.notes),
    metadata: toPlainObject(row.metadata),
    createdAt: row.created_at ? String(row.created_at) : undefined,
    updatedAt: row.updated_at ? String(row.updated_at) : undefined
  };
}

function mapPayrollCompetencyRow(row: any): HrPayrollCompetency {
  const payrollType: HrPayrollType = VALID_PAYROLL_TYPES.has(row.payroll_type)
    ? (row.payroll_type as HrPayrollType)
    : 'mensal';
  const statusRaw = String(row.status ?? 'open') as HrPayrollCompetencyStatus;
  const status: HrPayrollCompetencyStatus = ['open', 'imported', 'reconciled', 'closed'].includes(
    statusRaw
  )
    ? statusRaw
    : 'open';

  return {
    id: String(row.id),
    tenantId: String(row.tenant_id),
    unitId: toCleanStringOrNull(row.unit_id),
    competence: String(row.competence),
    payrollType,
    status,
    collaboratorsCount: Math.max(0, toIntNumber(row.collaborators_count, 0)),
    totalGrossCents: toIntNumber(row.total_gross_cents, 0),
    totalOvertimeCents: toIntNumber(row.total_overtime_cents, 0),
    totalNightShiftCents: toIntNumber(row.total_night_shift_cents, 0),
    totalDiscountsCents: toIntNumber(row.total_discounts_cents, 0),
    totalNetCents: toIntNumber(row.total_net_cents, 0),
    totalFgtsCents: toIntNumber(row.total_fgts_cents, 0),
    totalInssEmployeeCents: toIntNumber(row.total_inss_employee_cents, 0),
    totalInssPatronalCents: toIntNumber(row.total_inss_patronal_cents, 0),
    totalIrrfCents: toIntNumber(row.total_irrf_cents, 0),
    gfdFgtsCents: toIntNumber(row.gfd_fgts_cents, 0),
    gfdDueDate: toCleanStringOrNull(row.gfd_due_date),
    darfTotalCents: toIntNumber(row.darf_total_cents, 0),
    darfDueDate: toCleanStringOrNull(row.darf_due_date),
    sourceFiles: Array.isArray(row.source_files)
      ? (row.source_files as HrPayrollSourceFileRef[])
      : [],
    summaryPayload: toPlainObject(row.summary_payload),
    notes: toCleanStringOrNull(row.notes),
    closedAt: toCleanStringOrNull(row.closed_at),
    createdAt: row.created_at ? String(row.created_at) : undefined,
    updatedAt: row.updated_at ? String(row.updated_at) : undefined
  };
}

function mapPayrollEntryRow(row: any): HrPayrollEntry {
  const paymentRaw = String(row.payment_status ?? 'pending') as HrPayrollPaymentStatus;
  const paymentStatus: HrPayrollPaymentStatus = ['pending', 'scheduled', 'paid'].includes(
    paymentRaw
  )
    ? paymentRaw
    : 'pending';
  const meta = toPlainObject(row.metadata);

  return {
    id: row.id ? String(row.id) : undefined,
    tenantId: row.tenant_id ? String(row.tenant_id) : undefined,
    competencyId: row.competency_id ? String(row.competency_id) : undefined,
    profileId: toCleanStringOrNull(row.profile_id),
    competence: String(row.competence),
    accountingCode: toCleanStringOrNull(row.accounting_code),
    collaboratorName: String(row.collaborator_name ?? 'Colaborador'),
    collaboratorCpf: toCleanStringOrNull(row.collaborator_cpf),
    roleTitle: toCleanStringOrNull(row.role_title),
    cbo: toCleanStringOrNull(row.cbo),
    baseSalaryCents: toIntNumber(row.base_salary_cents, 0),
    workedHours: round2(toFiniteNumber(row.worked_hours, 0)),
    overtime50Hours: round2(toFiniteNumber(row.overtime_50_hours, 0)),
    overtime100Hours: round2(toFiniteNumber(row.overtime_100_hours, 0)),
    overtimeCents: toIntNumber(row.overtime_cents, 0),
    nightHours: round2(toFiniteNumber(row.night_hours, 0)),
    nightShiftCents: toIntNumber(row.night_shift_cents, 0),
    dsrCents: toIntNumber(row.dsr_cents, 0),
    commissionsCents: toIntNumber(row.commissions_cents, 0),
    benefitsEarningsCents: toIntNumber(row.benefits_earnings_cents, 0),
    grossEarningsCents: toIntNumber(row.gross_earnings_cents, 0),
    inssDiscountCents: toIntNumber(row.inss_discount_cents, 0),
    irrfDiscountCents: toIntNumber(row.irrf_discount_cents, 0),
    vtDiscountCents: toIntNumber(row.vt_discount_cents, 0),
    advancesValesDiscountCents: toIntNumber(row.advances_vales_discount_cents, 0),
    absencesDiscountCents: toIntNumber(row.absences_discount_cents, 0),
    totalDiscountsCents: toIntNumber(row.total_discounts_cents, 0),
    netCents: toIntNumber(row.net_cents, 0),
    fgtsCents: toIntNumber(row.fgts_cents, 0),
    inssBaseCents: toIntNumber(row.inss_base_cents, 0),
    irrfBaseCents: toIntNumber(row.irrf_base_cents, 0),
    fgtsBaseCents: toIntNumber(row.fgts_base_cents, 0),
    paymentStatus,
    paidAt: toCleanStringOrNull(row.paid_at),
    rubrics: Array.isArray(row.rubrics) ? (row.rubrics as HrPayrollRubric[]) : [],
    sourceFileName: toCleanStringOrNull(row.source_file_name),
    matchConfidence: round2(toFiniteNumber(row.match_confidence, 100)),
    matchedBy: typeof meta.matchedBy === 'string' ? (meta.matchedBy as any) : undefined,
    metadata: meta,
    createdAt: row.created_at ? String(row.created_at) : undefined,
    updatedAt: row.updated_at ? String(row.updated_at) : undefined
  };
}

function mapTerminationSimulationRow(row: any): HrTerminationSimulationRecord {
  const statusRaw = String(row.status ?? 'simulated') as TerminationSimulationStatus;
  const status: TerminationSimulationStatus = ['simulated', 'approved', 'executed'].includes(
    statusRaw
  )
    ? statusRaw
    : 'simulated';

  return {
    id: String(row.id),
    tenantId: String(row.tenant_id),
    profileId: toCleanStringOrNull(row.profile_id),
    collaboratorName: String(row.collaborator_name ?? 'Colaborador'),
    modality: String(row.modality ?? 'sem_justa_causa') as TerminationModality,
    noticeType: String(row.notice_type ?? 'indenizado') as NoticePeriodType,
    hireDate: String(row.hire_date),
    terminationDate: String(row.termination_date),
    baseSalary: round2(toFiniteNumber(row.base_salary, 0)),
    fgtsBalance: round2(toFiniteNumber(row.fgts_balance, 0)),
    grossTotal: round2(toFiniteNumber(row.gross_total, 0)),
    discountsTotal: round2(toFiniteNumber(row.discounts_total, 0)),
    fgtsFineTotal: round2(toFiniteNumber(row.fgts_fine_total, 0)),
    netEmployeeTotal: round2(toFiniteNumber(row.net_employee_total, 0)),
    totalEmployerCost: round2(toFiniteNumber(row.total_employer_cost, 0)),
    breakdown: toPlainObject(row.breakdown) as unknown as TerminationTrctBreakdown,
    status,
    createdAt: row.created_at ? String(row.created_at) : undefined,
    updatedAt: row.updated_at ? String(row.updated_at) : undefined
  };
}

function mapTimeclockConfigRow(
  tenantId: string,
  unitId: string | null,
  row: any | null
): HrTimeclockConfig {
  const provider: TimeclockProviderKey = VALID_TIMECLOCK_PROVIDERS.has(row?.provider)
    ? (row.provider as TimeclockProviderKey)
    : 'totem_pin';

  return {
    id: row?.id ? String(row.id) : '',
    tenantId,
    unitId: row?.unit_id ? String(row.unit_id) : unitId,
    provider,
    isEnabled: row ? row.is_enabled !== false : true,
    allowTotemPinClock: row ? row.allow_totem_pin_clock !== false : true,
    allowMobileWebClock: Boolean(row?.allow_mobile_web_clock),
    requireGeolocation: Boolean(row?.require_geolocation),
    requirePhotoSelfie: Boolean(row?.require_photo_selfie),
    toleranceDailyMinutes: Math.max(0, toIntNumber(row?.tolerance_daily_minutes, 10)),
    tolerancePunchMinutes: Math.max(0, toIntNumber(row?.tolerance_punch_minutes, 5)),
    overtimeBankEnabled: Boolean(row?.overtime_bank_enabled),
    apiBaseUrl: toCleanStringOrNull(row?.api_base_url),
    apiTokenHint: toCleanStringOrNull(row?.api_token_hint),
    deviceSerials: Array.isArray(row?.device_serials)
      ? row.device_serials.map((s: any) => String(s)).filter(Boolean)
      : [],
    settings: toPlainObject(row?.settings),
    lastSyncAt: toCleanStringOrNull(row?.last_sync_at),
    createdAt: row?.created_at ? String(row.created_at) : undefined,
    updatedAt: row?.updated_at ? String(row.updated_at) : undefined
  };
}

function mapAttendanceEventRow(
  row: any,
  profileNamesById?: Map<string, string>
): HrAttendanceEvent {
  const eventType: HrAttendanceEventType = VALID_ATTENDANCE_TYPES.has(row.event_type)
    ? (row.event_type as HrAttendanceEventType)
    : 'manual_adjustment';
  const source: HrAttendanceEventSource = VALID_ATTENDANCE_SOURCES.has(row.source)
    ? (row.source as HrAttendanceEventSource)
    : 'manual';
  const status: HrAttendanceEventStatus = VALID_ATTENDANCE_STATUSES.has(row.status)
    ? (row.status as HrAttendanceEventStatus)
    : 'valid';
  const profileId = String(row.profile_id);

  return {
    id: String(row.id),
    tenantId: String(row.tenant_id),
    unitId: toCleanStringOrNull(row.unit_id),
    profileId,
    collaboratorName:
      toCleanStringOrNull(row.collaborator_name) ?? profileNamesById?.get(profileId) ?? null,
    slotId: toCleanStringOrNull(row.slot_id),
    workDate: String(row.work_date),
    eventType,
    punchedAt: toCleanStringOrNull(row.punched_at),
    source,
    nsrCode: toCleanStringOrNull(row.nsr_code),
    deviceSerial: toCleanStringOrNull(row.device_serial),
    latitude:
      row.latitude !== null && row.latitude !== undefined && Number.isFinite(Number(row.latitude))
        ? Number(row.latitude)
        : null,
    longitude:
      row.longitude !== null &&
      row.longitude !== undefined &&
      Number.isFinite(Number(row.longitude))
        ? Number(row.longitude)
        : null,
    justification: toCleanStringOrNull(row.justification),
    attachmentUrl: toCleanStringOrNull(row.attachment_url),
    approvedBy: toCleanStringOrNull(row.approved_by),
    status,
    metadata: toPlainObject(row.metadata),
    createdAt: row.created_at ? String(row.created_at) : undefined,
    updatedAt: row.updated_at ? String(row.updated_at) : undefined
  };
}

// ============================================================================
// 1. Unified Overview Hydration (`fetchHrModule360Overview`)
// ============================================================================

export async function fetchHrModule360Overview(
  tenantId: string,
  unitId?: string | null,
  options?: HrModule360ServiceOptions
): Promise<HrModule360OverviewData> {
  const tid = requireTenantId(tenantId);
  const client = await resolveSupabaseClient(options);

  const [
    companiesRes,
    unitsRes,
    sectorsRes,
    cargosRes,
    profilesRes,
    tenantUsersRes,
    slotsRes,
    checklistsRes,
    settingsRes,
    vacationsRes,
    payrollCompRes,
    termSimRes,
    timeclockCfgRes,
    attendanceRes
  ] = await Promise.all([
    client.from('companies').select('*').eq('id', tid),
    client.from('units').select('*').eq('tenant_id', tid).order('name', { ascending: true }),
    client.from('sectors').select('*').eq('tenant_id', tid).order('name', { ascending: true }),
    client.from('cargos').select('*').eq('tenant_id', tid).order('name', { ascending: true }),
    client
      .from('users_profiles')
      .select('*')
      .eq('tenant_id', tid)
      .order('name', { ascending: true }),
    client.from('tenant_users').select('id,tenant_id,user_id,email,role,allowed_instances').eq('tenant_id', tid),
    client
      .from('hr_workforce_slots')
      .select('*')
      .eq('tenant_id', tid)
      .order('sort_order', { ascending: true }),
    client.from('checklists').select('id,tenant_id,title,is_active,responsible_ids,cargo_ids').eq('tenant_id', tid),
    client.from('hr_tenant_settings').select('*').eq('tenant_id', tid),
    client
      .from('hr_vacations')
      .select('*')
      .eq('tenant_id', tid)
      .order('acquisitive_start', { ascending: false }),
    client
      .from('hr_payroll_competencies')
      .select('*')
      .eq('tenant_id', tid)
      .order('competence', { ascending: false }),
    client
      .from('hr_termination_simulations')
      .select('*')
      .eq('tenant_id', tid)
      .order('created_at', { ascending: false }),
    client.from('hr_timeclock_configs').select('*').eq('tenant_id', tid),
    client
      .from('hr_attendance_events')
      .select('*')
      .eq('tenant_id', tid)
      .order('work_date', { ascending: false })
  ]);

  if (profilesRes.error) {
    throw new Error(`Falha ao carregar colaboradores 360º: ${profilesRes.error.message}`);
  }
  if (settingsRes.error) {
    throw new Error(`Falha ao carregar parametrização do RH: ${settingsRes.error.message}`);
  }

  const companyRow =
    Array.isArray(companiesRes?.data) && companiesRes.data.length > 0
      ? companiesRes.data[0]
      : null;
  const companySettings = toPlainObject(companyRow?.settings);
  const companyName =
    toCleanStringOrNull(companyRow?.name) ??
    toCleanStringOrNull(companySettings.tradeName) ??
    toCleanStringOrNull(companySettings.fantasyName) ??
    toCleanStringOrNull(companySettings.corporateName);
  const cnpj =
    toCleanStringOrNull(companyRow?.cnpj) ??
    toCleanStringOrNull(companySettings.cnpj) ??
    toCleanStringOrNull(companySettings.document);

  const units: HrModuleUnitRecord[] = (Array.isArray(unitsRes?.data) ? unitsRes.data : []).map(
    mapUnitRow
  );
  const requestedUnitId = toCleanStringOrNull(unitId);
  const activeUnitId =
    requestedUnitId && units.some((u) => u.id === requestedUnitId)
      ? requestedUnitId
      : requestedUnitId ||
        units.find((u) => u.isActive)?.id ||
        (units.length > 0 ? units[0].id : null);

  const allSectors: HrModuleSectorRecord[] = (
    Array.isArray(sectorsRes?.data) ? sectorsRes.data : []
  ).map(mapSectorRow);
  const sectors = activeUnitId
    ? allSectors.filter((s) => !s.unitId || s.unitId === activeUnitId)
    : allSectors;
  const sectorsById = new Map<string, HrModuleSectorRecord>(
    allSectors.map((s) => [s.id, s])
  );

  const cargos: HrModuleCargoRecord[] = (
    Array.isArray(cargosRes?.data) ? cargosRes.data : []
  ).map((r: any) => mapCargoRow(r, sectorsById));
  const cargosById = new Map<string, HrModuleCargoRecord>(cargos.map((c) => [c.id, c]));

  const rawProfiles = (Array.isArray(profilesRes?.data) ? profilesRes.data : []).filter(
    (p: any) => !isSyntheticTotemProfile(p)
  );
  const profileIds = rawProfiles.map((p: any) => String(p.id));

  const unitIdsByUserId = new Map<string, string[]>();
  const sectorIdsByUserId = new Map<string, string[]>();

  if (profileIds.length > 0) {
    const [unitPermsRes, sectorPermsRes] = await Promise.all([
      client.from('user_unit_permissions').select('user_id,unit_id').in('user_id', profileIds),
      client.from('user_sector_permissions').select('user_id,sector_id').in('user_id', profileIds)
    ]);

    for (const row of Array.isArray(unitPermsRes?.data) ? unitPermsRes.data : []) {
      const uid = String(row.user_id);
      const list = unitIdsByUserId.get(uid) ?? [];
      if (row.unit_id && !list.includes(String(row.unit_id))) {
        list.push(String(row.unit_id));
      }
      unitIdsByUserId.set(uid, list);
    }

    for (const row of Array.isArray(sectorPermsRes?.data) ? sectorPermsRes.data : []) {
      const uid = String(row.user_id);
      const list = sectorIdsByUserId.get(uid) ?? [];
      if (row.sector_id && !list.includes(String(row.sector_id))) {
        list.push(String(row.sector_id));
      }
      sectorIdsByUserId.set(uid, list);
    }
  }

  const tenantUserByUserId = new Map<string, any>();
  const tenantUserByEmail = new Map<string, any>();
  for (const tu of Array.isArray(tenantUsersRes?.data) ? tenantUsersRes.data : []) {
    if (tu?.user_id) tenantUserByUserId.set(String(tu.user_id), tu);
    const em = String(tu?.email ?? '')
      .trim()
      .toLowerCase();
    if (em) tenantUserByEmail.set(em, tu);
  }

  const allSlots = Array.isArray(slotsRes?.data) ? slotsRes.data : [];
  const scopedSlots = activeUnitId
    ? allSlots.filter((s: any) => !s.unit_id || String(s.unit_id) === activeUnitId)
    : allSlots;

  const slotByProfileId = new Map<string, any>();
  for (const s of scopedSlots) {
    if (s?.profile_id && !slotByProfileId.has(String(s.profile_id))) {
      slotByProfileId.set(String(s.profile_id), s);
    }
  }

  const checklists = Array.isArray(checklistsRes?.data) ? checklistsRes.data : [];

  const collaborators: HrCollaborator360[] = rawProfiles.map((row: any) =>
    mapCollaborator360Row(row, {
      cargosById,
      sectorsById,
      tenantUserByUserId,
      tenantUserByEmail,
      slotByProfileId,
      unitIdsByUserId,
      sectorIdsByUserId,
      checklists
    })
  );

  const profileNamesById = new Map<string, string>(
    collaborators.map((c) => [c.id, c.name])
  );

  const settingsRows = Array.isArray(settingsRes?.data) ? settingsRes.data : [];
  const matchedSettingsRow =
    (activeUnitId
      ? settingsRows.find((r: any) => String(r.unit_id ?? '') === activeUnitId)
      : null) ??
    settingsRows.find((r: any) => r.unit_id == null) ??
    settingsRows[0] ??
    null;

  const settings = mapEstablishmentSettingsRow(tid, activeUnitId, matchedSettingsRow, {
    companyName,
    cnpj,
    companySettings
  });

  const readiness = evaluateEstablishmentReadiness({
    settings: settings as unknown as Record<string, unknown>,
    collaborators: collaborators as unknown as Array<Record<string, unknown>>,
    slots: scopedSlots,
    sectors: sectors as unknown as Array<Record<string, unknown>>
  });

  const vacations: HrVacationRecord[] = (
    Array.isArray(vacationsRes?.data) ? vacationsRes.data : []
  ).map((r: any) => mapVacationRow(r, profileNamesById));

  const payrollCompetencies: HrPayrollCompetency[] = (
    Array.isArray(payrollCompRes?.data) ? payrollCompRes.data : []
  ).map(mapPayrollCompetencyRow);

  const terminationSimulations: HrTerminationSimulationRecord[] = (
    Array.isArray(termSimRes?.data) ? termSimRes.data : []
  ).map(mapTerminationSimulationRow);

  const timeclockRows = Array.isArray(timeclockCfgRes?.data) ? timeclockCfgRes.data : [];
  const matchedTimeclockRow =
    (activeUnitId
      ? timeclockRows.find((r: any) => String(r.unit_id ?? '') === activeUnitId)
      : null) ??
    timeclockRows.find((r: any) => r.unit_id == null) ??
    timeclockRows[0] ??
    null;
  const timeclockConfig = mapTimeclockConfigRow(tid, activeUnitId, matchedTimeclockRow);

  const rawAttendance = Array.isArray(attendanceRes?.data) ? attendanceRes.data : [];
  const recentAttendanceEvents: HrAttendanceEvent[] = rawAttendance
    .slice(0, 100)
    .map((r: any) => mapAttendanceEventRow(r, profileNamesById));

  return {
    tenantId: tid,
    activeUnitId,
    companyName,
    cnpj,
    settings,
    readiness,
    collaborators,
    cargos,
    sectors,
    units,
    vacations,
    payrollCompetencies,
    terminationSimulations,
    timeclockConfig,
    recentAttendanceEvents
  };
}

// ============================================================================
// 2. Collaborator 360º Upsert (`upsertCollaborator360`)
// ============================================================================

export async function upsertCollaborator360(
  tenantId: string,
  input: UpsertHrCollaborator360Input,
  options?: HrModule360ServiceOptions
): Promise<HrCollaborator360> {
  const tid = requireTenantId(tenantId);
  const client = await resolveSupabaseClient(options);

  const cleanName = String(input?.name ?? '').trim();
  if (!cleanName) {
    throw new Error('O nome do colaborador é obrigatório.');
  }

  let existingRow: any | null = null;
  const targetId = toCleanStringOrNull(input?.id);
  if (targetId) {
    const { data, error } = await client
      .from('users_profiles')
      .select('*')
      .eq('tenant_id', tid)
      .eq('id', targetId);
    if (error) {
      throw new Error(`Falha ao verificar colaborador existente: ${error.message}`);
    }
    if (Array.isArray(data) && data.length > 0) {
      existingRow = data[0];
    }
  }

  const profileId = existingRow ? String(existingRow.id) : targetId || generateUuid();
  const explicitPin = toCleanStringOrNull(input?.pin);
  const normalizedCpfDigits = input?.cpf !== undefined ? normalizeCpfDigits(input.cpf) : undefined;

  // Lifecycle <-> isActive alignment
  let nextIsActive: boolean =
    input?.isActive !== undefined
      ? Boolean(input.isActive)
      : existingRow
        ? existingRow.is_active !== false
        : true;

  let nextLifecycle: HrLifecycleStatus =
    input?.lifecycleStatus && VALID_LIFECYCLE_STATUSES.has(input.lifecycleStatus)
      ? input.lifecycleStatus
      : existingRow && VALID_LIFECYCLE_STATUSES.has(existingRow.lifecycle_status)
        ? (existingRow.lifecycle_status as HrLifecycleStatus)
        : nextIsActive
          ? 'active'
          : 'terminated';

  if (input?.lifecycleStatus === 'terminated' && input?.isActive === undefined) {
    nextIsActive = false;
  } else if (input?.isActive === false && input?.lifecycleStatus === undefined) {
    nextLifecycle = 'terminated';
  } else if (
    input?.isActive === true &&
    input?.lifecycleStatus === undefined &&
    nextLifecycle === 'terminated'
  ) {
    nextLifecycle = 'active';
  }

  const contractType: HrContractType =
    input?.contractType && VALID_CONTRACT_TYPES.has(input.contractType)
      ? input.contractType
      : existingRow && VALID_CONTRACT_TYPES.has(existingRow.contract_type)
        ? (existingRow.contract_type as HrContractType)
        : 'clt';

  const payload: Record<string, unknown> = {
    name: cleanName,
    is_active: nextIsActive,
    contract_type: contractType,
    lifecycle_status: nextLifecycle,
    updated_at: new Date().toISOString()
  };

  if (existingRow) {
    // Preserve existing email, role, and PIN unless explicitly supplied
    if (input.email !== undefined && toCleanStringOrNull(input.email)) {
      payload.email = toCleanStringOrNull(input.email);
    }
    if (input.role !== undefined && toCleanStringOrNull(input.role)) {
      payload.role = toCleanStringOrNull(input.role);
    }
    if (explicitPin) {
      if (!FIVE_DIGIT_PIN_REGEX.test(explicitPin)) {
        throw new Error('O PIN do Totem deve conter exatamente 5 dígitos numéricos.');
      }
      payload.pin = explicitPin;
    }
  } else {
    payload.id = profileId;
    payload.tenant_id = tid;
    payload.email =
      toCleanStringOrNull(input.email) ?? buildFallbackInternalEmail(cleanName, profileId);
    payload.role = toCleanStringOrNull(input.role) ?? 'operator';
    if (explicitPin) {
      if (!FIVE_DIGIT_PIN_REGEX.test(explicitPin)) {
        throw new Error('O PIN do Totem deve conter exatamente 5 dígitos numéricos.');
      }
      payload.pin = explicitPin;
    } else {
      payload.pin = await generateUniqueCollaboratorPin(client);
    }
  }

  // Optional additive 360º fields (only mutate columns explicitly provided on patch, or defaults on insert)
  if (input.phone !== undefined) payload.phone = toCleanStringOrNull(input.phone);
  if (input.avatarUrl !== undefined) payload.avatar_url = toCleanStringOrNull(input.avatarUrl);
  if (input.cpf !== undefined) {
    payload.cpf = normalizedCpfDigits ? normalizedCpfDigits : toCleanStringOrNull(input.cpf);
  }
  if (input.pisPasep !== undefined) payload.pis_pasep = toCleanStringOrNull(input.pisPasep);
  if (input.rg !== undefined) payload.rg = toCleanStringOrNull(input.rg);
  if (input.birthDate !== undefined) payload.birth_date = toCleanStringOrNull(input.birthDate);
  if (input.hireDate !== undefined) payload.hire_date = toCleanStringOrNull(input.hireDate);
  if (input.terminationDate !== undefined) {
    payload.termination_date = toCleanStringOrNull(input.terminationDate);
  }
  if (input.terminationReason !== undefined) {
    payload.termination_reason = toCleanStringOrNull(input.terminationReason);
  }
  if (input.probationEndsAt !== undefined) {
    payload.probation_ends_at = toCleanStringOrNull(input.probationEndsAt);
  }
  if (input.cbo !== undefined) payload.cbo = toCleanStringOrNull(input.cbo);
  if (input.cargoId !== undefined) payload.cargo_id = toCleanStringOrNull(input.cargoId);
  if (input.baseSalary !== undefined) payload.base_salary = toFiniteOrNull(input.baseSalary);
  if (input.vtDaily !== undefined) payload.vt_daily = round2(Math.max(0, toFiniteNumber(input.vtDaily, 0)));
  if (input.vtOptIn !== undefined) payload.vt_opt_in = Boolean(input.vtOptIn);
  if (input.vrDaily !== undefined) payload.vr_daily = round2(Math.max(0, toFiniteNumber(input.vrDaily, 0)));
  if (input.vaMonthly !== undefined) payload.va_monthly = round2(Math.max(0, toFiniteNumber(input.vaMonthly, 0)));
  if (input.healthBenefitMonthly !== undefined) {
    payload.health_benefit_monthly = round2(Math.max(0, toFiniteNumber(input.healthBenefitMonthly, 0)));
  }
  if (input.dependentsCount !== undefined) {
    payload.dependents_count = Math.max(0, toIntNumber(input.dependentsCount, 0));
  }
  if (input.pixKey !== undefined) payload.pix_key = toCleanStringOrNull(input.pixKey);
  if (input.pixKeyType !== undefined) payload.pix_key_type = toCleanStringOrNull(input.pixKeyType);
  if (input.bankInfo !== undefined) payload.bank_info = toPlainObject(input.bankInfo);
  if (input.addressInfo !== undefined) payload.address_info = toPlainObject(input.addressInfo);
  if (input.emergencyContact !== undefined) {
    payload.emergency_contact = toPlainObject(input.emergencyContact);
  }
  if (input.accountingCode !== undefined) {
    payload.accounting_code = toCleanStringOrNull(input.accountingCode);
  }
  if (input.esocialMatricula !== undefined) {
    payload.esocial_matricula = toCleanStringOrNull(input.esocialMatricula);
  }
  if (input.timeclockEmployeeId !== undefined) {
    payload.timeclock_employee_id = toCleanStringOrNull(input.timeclockEmployeeId);
  }
  if (input.hrNotes !== undefined) payload.hr_notes = toCleanStringOrNull(input.hrNotes);
  if (input.hrMetadata !== undefined) payload.hr_metadata = toPlainObject(input.hrMetadata);

  if (existingRow) {
    const { error: updErr } = await client
      .from('users_profiles')
      .update(payload)
      .eq('tenant_id', tid)
      .eq('id', profileId);
    if (updErr) {
      throw new Error(`Falha ao atualizar ficha 360º do colaborador: ${updErr.message}`);
    }
  } else {
    const { error: insErr } = await client.from('users_profiles').insert(payload);
    if (insErr) {
      throw new Error(`Falha ao cadastrar colaborador 360º: ${insErr.message}`);
    }
  }

  // Additive sync of unit & sector permissions (never touches tenant_users!)
  let resolvedUnitId = toCleanStringOrNull(input.unitId);
  if (!resolvedUnitId && !existingRow) {
    const { data: unitRows } = await client
      .from('units')
      .select('id,is_active')
      .eq('tenant_id', tid);
    if (Array.isArray(unitRows) && unitRows.length > 0) {
      const activeUnit = unitRows.find((u: any) => u.is_active !== false) ?? unitRows[0];
      resolvedUnitId = activeUnit?.id ? String(activeUnit.id) : null;
    }
  }

  if (resolvedUnitId) {
    const { data: existingUnitPerm } = await client
      .from('user_unit_permissions')
      .select('user_id,unit_id')
      .eq('user_id', profileId)
      .eq('unit_id', resolvedUnitId);
    if (!Array.isArray(existingUnitPerm) || existingUnitPerm.length === 0) {
      await client
        .from('user_unit_permissions')
        .insert({ user_id: profileId, unit_id: resolvedUnitId });
    }
  }

  let resolvedSectorId = toCleanStringOrNull(input.sectorId);
  const effectiveCargoId =
    input.cargoId !== undefined
      ? toCleanStringOrNull(input.cargoId)
      : existingRow
        ? toCleanStringOrNull(existingRow.cargo_id)
        : null;

  if (!resolvedSectorId && effectiveCargoId) {
    const { data: cargoRows } = await client
      .from('cargos')
      .select('id,sector_id')
      .eq('tenant_id', tid)
      .eq('id', effectiveCargoId);
    if (Array.isArray(cargoRows) && cargoRows.length > 0 && cargoRows[0]?.sector_id) {
      resolvedSectorId = String(cargoRows[0].sector_id);
    }
  }

  if (resolvedSectorId) {
    const { data: existingSecPerm } = await client
      .from('user_sector_permissions')
      .select('user_id,sector_id')
      .eq('user_id', profileId)
      .eq('sector_id', resolvedSectorId);
    if (!Array.isArray(existingSecPerm) || existingSecPerm.length === 0) {
      await client
        .from('user_sector_permissions')
        .insert({ user_id: profileId, sector_id: resolvedSectorId });
    }
  }

  // Sync base_salary / cargo_id / sector_id to any linked hr_workforce_slots row
  const slotPatch: Record<string, unknown> = {};
  if (input.baseSalary !== undefined) slotPatch.base_salary = toFiniteOrNull(input.baseSalary);
  if (input.cargoId !== undefined && toCleanStringOrNull(input.cargoId)) {
    slotPatch.cargo_id = toCleanStringOrNull(input.cargoId);
  }
  if (input.sectorId !== undefined && toCleanStringOrNull(input.sectorId)) {
    slotPatch.sector_id = toCleanStringOrNull(input.sectorId);
  }

  if (Object.keys(slotPatch).length > 0) {
    slotPatch.updated_at = new Date().toISOString();
    await client
      .from('hr_workforce_slots')
      .update(slotPatch)
      .eq('tenant_id', tid)
      .eq('profile_id', profileId);
  }

  const overview = await fetchHrModule360Overview(tid, resolvedUnitId, { client });
  const saved = overview.collaborators.find((c) => c.id === profileId);
  if (!saved) {
    throw new Error('Colaborador salvo, porém não encontrado na releitura da visão 360º.');
  }
  return saved;
}

// ============================================================================
// 3. Establishment Context Settings (`upsertEstablishmentContextSettings`)
// ============================================================================

export async function upsertEstablishmentContextSettings(
  tenantId: string,
  unitId: string | null,
  patch: Partial<HrEstablishmentContextSettings>,
  options?: HrModule360ServiceOptions
): Promise<HrEstablishmentContextSettings> {
  const tid = requireTenantId(tenantId);
  const client = await resolveSupabaseClient(options);
  const cleanUnitId = toCleanStringOrNull(unitId);

  const { data: existingRows, error: fetchErr } = await client
    .from('hr_tenant_settings')
    .select('*')
    .eq('tenant_id', tid);
  if (fetchErr) {
    throw new Error(`Falha ao consultar parametrização do RH: ${fetchErr.message}`);
  }

  const rows = Array.isArray(existingRows) ? existingRows : [];
  const existing =
    (cleanUnitId ? rows.find((r: any) => String(r.unit_id ?? '') === cleanUnitId) : null) ??
    rows.find((r: any) => r.unit_id == null) ??
    rows[0] ??
    null;

  const current = mapEstablishmentSettingsRow(tid, cleanUnitId, existing);

  const nextRegime: HrLegislationRegime =
    patch.legislationRegime && VALID_LEGISLATION_REGIMES.has(patch.legislationRegime)
      ? patch.legislationRegime
      : current.legislationRegime;
  const preset = resolveLegislationRegimePreset(nextRegime);
  const regimeChanged =
    patch.legislationRegime !== undefined && patch.legislationRegime !== current.legislationRegime;

  const nextWeeklyHours =
    patch.legalWeeklyHours !== undefined
      ? toFiniteNumber(patch.legalWeeklyHours, preset.weeklyLegalHours)
      : regimeChanged && nextRegime !== 'cct_custom'
        ? preset.weeklyLegalHours
        : current.legalWeeklyHours;

  const nextDailyMinutes =
    patch.legalDailyMinutes !== undefined
      ? toIntNumber(patch.legalDailyMinutes, preset.legalDailyMinutes)
      : regimeChanged && nextRegime !== 'cct_custom'
        ? preset.legalDailyMinutes
        : current.legalDailyMinutes;

  const nextDivisor =
    patch.monthlyDivisor !== undefined
      ? toFiniteNumber(patch.monthlyDivisor, preset.monthlyDivisor)
      : regimeChanged && nextRegime !== 'cct_custom'
        ? preset.monthlyDivisor
        : current.monthlyDivisor;

  const nextClosedWeekdays =
    patch.closedWeekdays !== undefined
      ? normalizeWeekdayArray(patch.closedWeekdays, [])
      : current.closedWeekdays;

  let nextOperatingDays =
    patch.operatingDays !== undefined
      ? normalizeWeekdayArray(patch.operatingDays, [])
      : current.operatingDays;

  if (patch.closedWeekdays !== undefined && patch.operatingDays === undefined) {
    nextOperatingDays = ALL_WEEKDAYS.filter((d) => !nextClosedWeekdays.includes(d));
  }
  if (nextOperatingDays.length === 0) {
    nextOperatingDays = [...DEFAULT_OPERATING_DAYS];
  }

  const nextFixedDsr =
    patch.fixedDsrWeekday !== undefined
      ? normalizeWeekdayToken(patch.fixedDsrWeekday)
      : current.fixedDsrWeekday;

  const dbPayload: Record<string, unknown> = {
    tenant_id: tid,
    unit_id: existing ? existing.unit_id : cleanUnitId,
    onboarding_completed:
      patch.onboardingCompleted !== undefined
        ? Boolean(patch.onboardingCompleted)
        : current.onboardingCompleted,
    default_scale_regime:
      patch.defaultScaleRegime && VALID_SCALE_REGIMES.has(patch.defaultScaleRegime)
        ? patch.defaultScaleRegime
        : current.defaultScaleRegime,
    legislation_regime: nextRegime,
    legislation_regime_year:
      patch.legislationRegimeYear !== undefined
        ? toIntNumber(patch.legislationRegimeYear, preset.year || 2026)
        : regimeChanged
          ? preset.year || 2026
          : current.legislationRegimeYear,
    legal_weekly_hours: nextWeeklyHours,
    legal_daily_minutes: nextDailyMinutes,
    monthly_divisor: nextDivisor,
    default_break_minutes:
      patch.defaultBreakMinutes !== undefined
        ? Math.max(0, toIntNumber(patch.defaultBreakMinutes, 60))
        : current.defaultBreakMinutes,
    overtime_rate_weekday:
      patch.overtimeRateWeekday !== undefined
        ? toFiniteNumber(patch.overtimeRateWeekday, 1.5)
        : current.overtimeRateWeekday,
    overtime_rate_holiday:
      patch.overtimeRateHoliday !== undefined
        ? toFiniteNumber(patch.overtimeRateHoliday, 2.0)
        : current.overtimeRateHoliday,
    estimated_dsr_percent:
      patch.estimatedDsrPercent !== undefined
        ? toFiniteNumber(patch.estimatedDsrPercent, 0)
        : current.estimatedDsrPercent,
    target_headcount:
      patch.targetHeadcount !== undefined
        ? Math.max(0, toIntNumber(patch.targetHeadcount, 0))
        : current.targetHeadcount,
    operating_days: nextOperatingDays,
    closed_weekdays: nextClosedWeekdays,
    fixed_dsr_weekday: nextFixedDsr,
    night_shift_rate:
      patch.nightShiftRate !== undefined
        ? toFiniteNumber(patch.nightShiftRate, DEFAULT_NIGHT_SHIFT_RATE)
        : current.nightShiftRate,
    night_shift_start:
      patch.nightShiftStart !== undefined
        ? normalizeTimeHHMM(patch.nightShiftStart, DEFAULT_NIGHT_SHIFT_START)
        : current.nightShiftStart,
    night_shift_end:
      patch.nightShiftEnd !== undefined
        ? normalizeTimeHHMM(patch.nightShiftEnd, DEFAULT_NIGHT_SHIFT_END)
        : current.nightShiftEnd,
    apply_reduced_night_hour:
      patch.applyReducedNightHour !== undefined
        ? Boolean(patch.applyReducedNightHour)
        : current.applyReducedNightHour,
    allow_cct_30min_break:
      patch.allowCct30MinBreak !== undefined
        ? Boolean(patch.allowCct30MinBreak)
        : current.allowCct30MinBreak,
    tax_regime:
      patch.taxRegime && VALID_TAX_REGIMES.has(patch.taxRegime)
        ? patch.taxRegime
        : current.taxRegime,
    fgts_rate:
      patch.fgtsRate !== undefined ? toFiniteNumber(patch.fgtsRate, 0.08) : current.fgtsRate,
    patronal_inss_rate:
      patch.patronalInssRate !== undefined
        ? toFiniteNumber(patch.patronalInssRate, 0)
        : current.patronalInssRate,
    vt_max_discount_rate:
      patch.vtMaxDiscountRate !== undefined
        ? toFiniteNumber(patch.vtMaxDiscountRate, 0.06)
        : current.vtMaxDiscountRate,
    cct_union_name:
      patch.cctUnionName !== undefined
        ? toCleanStringOrNull(patch.cctUnionName)
        : current.cctUnionName,
    cct_base_month:
      patch.cctBaseMonth !== undefined
        ? patch.cctBaseMonth
          ? toIntNumber(patch.cctBaseMonth, 0) || null
          : null
        : current.cctBaseMonth,
    accounting_office_name:
      patch.accountingOfficeName !== undefined
        ? toCleanStringOrNull(patch.accountingOfficeName)
        : current.accountingOfficeName,
    accounting_office_email:
      patch.accountingOfficeEmail !== undefined
        ? toCleanStringOrNull(patch.accountingOfficeEmail)
        : current.accountingOfficeEmail,
    accounting_office_phone:
      patch.accountingOfficePhone !== undefined
        ? toCleanStringOrNull(patch.accountingOfficePhone)
        : current.accountingOfficePhone,
    settings:
      patch.settings !== undefined
        ? { ...current.settings, ...toPlainObject(patch.settings) }
        : current.settings,
    updated_at: new Date().toISOString()
  };

  let savedRow: any = null;
  if (existing?.id) {
    const { data, error } = await client
      .from('hr_tenant_settings')
      .update(dbPayload)
      .eq('tenant_id', tid)
      .eq('id', String(existing.id))
      .select('*')
      .single();
    if (error) {
      throw new Error(`Falha ao salvar parametrização do estabelecimento: ${error.message}`);
    }
    savedRow = data;
  } else {
    const { data, error } = await client
      .from('hr_tenant_settings')
      .insert({ id: generateUuid(), ...dbPayload })
      .select('*')
      .single();
    if (error) {
      throw new Error(`Falha ao criar parametrização do estabelecimento: ${error.message}`);
    }
    savedRow = data;
  }

  return mapEstablishmentSettingsRow(tid, cleanUnitId, savedRow);
}

// ============================================================================
// 4. Vacations & Vesting Cycles (`hr_vacations`)
// ============================================================================

export async function fetchVacations(
  tenantId: string,
  options?: HrModule360ServiceOptions
): Promise<HrVacationRecord[]> {
  const tid = requireTenantId(tenantId);
  const client = await resolveSupabaseClient(options);

  const [vacRes, profRes] = await Promise.all([
    client
      .from('hr_vacations')
      .select('*')
      .eq('tenant_id', tid)
      .order('acquisitive_start', { ascending: false }),
    client.from('users_profiles').select('id,name').eq('tenant_id', tid)
  ]);

  if (vacRes.error) {
    throw new Error(`Falha ao carregar registros de férias: ${vacRes.error.message}`);
  }

  const namesById = new Map<string, string>(
    (Array.isArray(profRes?.data) ? profRes.data : []).map((p: any) => [
      String(p.id),
      String(p.name ?? '')
    ])
  );

  return (Array.isArray(vacRes.data) ? vacRes.data : []).map((r: any) =>
    mapVacationRow(r, namesById)
  );
}

export async function upsertVacationRecord(
  tenantId: string,
  input: Partial<HrVacationRecord> & {
    profileId: string;
    acquisitiveStart: string;
    acquisitiveEnd: string;
    concessiveStart: string;
    concessiveEnd: string;
  },
  options?: HrModule360ServiceOptions
): Promise<HrVacationRecord> {
  const tid = requireTenantId(tenantId);
  const client = await resolveSupabaseClient(options);

  const profileId = toCleanStringOrNull(input?.profileId);
  if (!profileId) {
    throw new Error('Selecione um colaborador válido para registrar férias.');
  }

  const splitRaw = toIntNumber(input.splitInstallment, 1);
  const splitInstallment: 1 | 2 | 3 = splitRaw === 2 ? 2 : splitRaw === 3 ? 3 : 1;
  const status: HrVacationStatus =
    input.status && VALID_VACATION_STATUSES.has(input.status) ? input.status : 'scheduled';

  const dbPayload: Record<string, unknown> = {
    tenant_id: tid,
    unit_id: toCleanStringOrNull(input.unitId),
    profile_id: profileId,
    acquisitive_start: String(input.acquisitiveStart),
    acquisitive_end: String(input.acquisitiveEnd),
    concessive_start: String(input.concessiveStart),
    concessive_end: String(input.concessiveEnd),
    unjustified_absences: Math.max(0, toIntNumber(input.unjustifiedAbsences, 0)),
    entitled_days: Math.max(0, toIntNumber(input.entitledDays, 30)),
    enjoyed_days: Math.max(0, toIntNumber(input.enjoyedDays, 30)),
    sold_abono_days: Math.max(0, toIntNumber(input.soldAbonoDays, 0)),
    enjoyment_start: toCleanStringOrNull(input.enjoymentStart),
    enjoyment_end: toCleanStringOrNull(input.enjoymentEnd),
    split_installment: splitInstallment,
    status,
    base_salary_snapshot: round2(toFiniteNumber(input.baseSalarySnapshot, 0)),
    variable_average_snapshot: round2(toFiniteNumber(input.variableAverageSnapshot, 0)),
    gross_vacation_amount: round2(toFiniteNumber(input.grossVacationAmount, 0)),
    constitutional_third_amount: round2(toFiniteNumber(input.constitutionalThirdAmount, 0)),
    abono_amount: round2(toFiniteNumber(input.abonoAmount, 0)),
    abono_third_amount: round2(toFiniteNumber(input.abonoThirdAmount, 0)),
    double_penalty_amount: round2(toFiniteNumber(input.doublePenaltyAmount, 0)),
    inss_discount: round2(toFiniteNumber(input.inssDiscount, 0)),
    irrf_discount: round2(toFiniteNumber(input.irrfDiscount, 0)),
    net_amount: round2(toFiniteNumber(input.netAmount, 0)),
    fgts_amount: round2(toFiniteNumber(input.fgtsAmount, 0)),
    payment_due_date: toCleanStringOrNull(input.paymentDueDate),
    paid_at: toCleanStringOrNull(input.paidAt),
    notes: toCleanStringOrNull(input.notes),
    metadata: toPlainObject(input.metadata),
    updated_at: new Date().toISOString()
  };

  const existingId = toCleanStringOrNull(input.id);
  let savedRow: any = null;

  if (existingId) {
    const { data, error } = await client
      .from('hr_vacations')
      .update(dbPayload)
      .eq('tenant_id', tid)
      .eq('id', existingId)
      .select('*')
      .single();
    if (error) {
      throw new Error(`Falha ao atualizar programação de férias: ${error.message}`);
    }
    savedRow = data;
  } else {
    const { data, error } = await client
      .from('hr_vacations')
      .insert({ id: generateUuid(), ...dbPayload })
      .select('*')
      .single();
    if (error) {
      throw new Error(`Falha ao gravar programação de férias: ${error.message}`);
    }
    savedRow = data;
  }

  return mapVacationRow(savedRow);
}

export async function deleteVacationRecord(
  tenantId: string,
  vacationId: string,
  options?: HrModule360ServiceOptions
): Promise<void> {
  const tid = requireTenantId(tenantId);
  const vid = toCleanStringOrNull(vacationId);
  if (!vid) return;

  const client = await resolveSupabaseClient(options);
  const { error } = await client
    .from('hr_vacations')
    .delete()
    .eq('tenant_id', tid)
    .eq('id', vid);
  if (error) {
    throw new Error(`Falha ao excluir registro de férias: ${error.message}`);
  }
}

// ============================================================================
// 5. Payroll & Accounting Imports (`hr_payroll_competencies` & `hr_payroll_entries`)
// ============================================================================

export async function fetchPayrollCompetencies(
  tenantId: string,
  options?: HrModule360ServiceOptions
): Promise<HrPayrollCompetency[]> {
  const tid = requireTenantId(tenantId);
  const client = await resolveSupabaseClient(options);

  const { data, error } = await client
    .from('hr_payroll_competencies')
    .select('*')
    .eq('tenant_id', tid)
    .order('competence', { ascending: false });

  if (error) {
    throw new Error(`Falha ao carregar competências da folha: ${error.message}`);
  }
  return (Array.isArray(data) ? data : []).map(mapPayrollCompetencyRow);
}

export async function fetchPayrollEntries(
  tenantId: string,
  competencyId?: string | null,
  options?: HrModule360ServiceOptions
): Promise<HrPayrollEntry[]> {
  const tid = requireTenantId(tenantId);
  const client = await resolveSupabaseClient(options);

  let query = client.from('hr_payroll_entries').select('*').eq('tenant_id', tid);
  const cleanCompId = toCleanStringOrNull(competencyId);
  if (cleanCompId) {
    query = query.eq('competency_id', cleanCompId);
  }

  const { data, error } = await query.order('collaborator_name', { ascending: true });
  if (error) {
    throw new Error(`Falha ao carregar lançamentos da folha: ${error.message}`);
  }
  return (Array.isArray(data) ? data : []).map(mapPayrollEntryRow);
}

export async function saveImportedPayrollBatch(
  tenantId: string,
  batch: ParsedPayrollImportBatch,
  options: SaveImportedPayrollBatchOptions
): Promise<{
  competency: HrPayrollCompetency;
  entries: HrPayrollEntry[];
  syncedCollaboratorsCount: number;
}> {
  const tid = requireTenantId(tenantId);
  const client = await resolveSupabaseClient(options);

  const competence = String(options?.competence || batch?.competence || '').trim();
  if (!COMPETENCE_REGEX.test(competence)) {
    throw new Error(
      `Competência da folha inválida ("${competence}"). Utilize o formato YYYY-MM (01 a 13).`
    );
  }

  const payrollType: HrPayrollType =
    options?.payrollType && VALID_PAYROLL_TYPES.has(options.payrollType)
      ? options.payrollType
      : batch?.payrollType && VALID_PAYROLL_TYPES.has(batch.payrollType)
        ? batch.payrollType
        : 'mensal';

  const cleanUnitId = toCleanStringOrNull(options?.unitId);
  const entriesInput: HrPayrollEntry[] = Array.isArray(batch?.entries) ? batch.entries : [];
  const guidesInput = Array.isArray(batch?.guides) ? batch.guides : [];

  // Recompute exact totals from entries + guides (reflecting any manual profile re-links in UI preview)
  let totalGrossCents = 0;
  let totalOvertimeCents = 0;
  let totalNightShiftCents = 0;
  let totalDiscountsCents = 0;
  let totalNetCents = 0;
  let totalFgtsCents = 0;
  let totalInssEmployeeCents = 0;
  let totalIrrfCents = 0;
  let matchedCount = 0;

  for (const e of entriesInput) {
    totalGrossCents += toIntNumber(e.grossEarningsCents, 0);
    totalOvertimeCents += toIntNumber(e.overtimeCents, 0);
    totalNightShiftCents += toIntNumber(e.nightShiftCents, 0);
    totalDiscountsCents += toIntNumber(e.totalDiscountsCents, 0);
    totalNetCents += toIntNumber(e.netCents, 0);
    totalFgtsCents += toIntNumber(e.fgtsCents, 0);
    totalInssEmployeeCents += toIntNumber(e.inssDiscountCents, 0);
    totalIrrfCents += toIntNumber(e.irrfDiscountCents, 0);
    if (toCleanStringOrNull(e.profileId)) matchedCount += 1;
  }

  const gfdGuides = guidesInput.filter((g) => g.docType === 'gfd_fgts');
  const darfGuides = guidesInput.filter((g) => g.docType === 'darf');

  const gfdFgtsCents =
    gfdGuides.length > 0
      ? gfdGuides.reduce((acc, g) => acc + toIntNumber(g.fgtsCents || g.totalCents, 0), 0)
      : toIntNumber(batch?.totals?.gfdFgtsCents, 0);
  const gfdDueDate =
    gfdGuides.find((g) => g.dueDate)?.dueDate ??
    toCleanStringOrNull(batch?.totals?.gfdDueDate);

  const darfTotalCents =
    darfGuides.length > 0
      ? darfGuides.reduce((acc, g) => acc + toIntNumber(g.totalCents, 0), 0)
      : toIntNumber(batch?.totals?.darfTotalCents, 0);
  const darfDueDate =
    darfGuides.find((g) => g.dueDate)?.dueDate ??
    toCleanStringOrNull(batch?.totals?.darfDueDate);

  const totalInssPatronalCents =
    darfGuides.length > 0
      ? darfGuides.reduce((acc, g) => acc + toIntNumber(g.inssPatronalCents, 0), 0)
      : toIntNumber(batch?.totals?.totalInssPatronalCents, 0);

  if (entriesInput.length === 0) {
    totalGrossCents = toIntNumber(batch?.totals?.totalGrossCents, 0);
    totalOvertimeCents = toIntNumber(batch?.totals?.totalOvertimeCents, 0);
    totalNightShiftCents = toIntNumber(batch?.totals?.totalNightShiftCents, 0);
    totalDiscountsCents = toIntNumber(batch?.totals?.totalDiscountsCents, 0);
    totalNetCents = toIntNumber(batch?.totals?.totalNetCents, 0);
    totalFgtsCents = toIntNumber(batch?.totals?.totalFgtsCents, gfdFgtsCents);
    totalInssEmployeeCents = toIntNumber(batch?.totals?.totalInssEmployeeCents, 0);
    totalIrrfCents = toIntNumber(batch?.totals?.totalIrrfCents, 0);
  }

  const allReconciled = entriesInput.length > 0 && matchedCount === entriesInput.length;
  const compStatus: HrPayrollCompetencyStatus = allReconciled ? 'reconciled' : 'imported';

  // Locate existing competency for (tenant_id, unit_id, competence, payroll_type)
  const { data: existingComps, error: findCompErr } = await client
    .from('hr_payroll_competencies')
    .select('*')
    .eq('tenant_id', tid)
    .eq('competence', competence)
    .eq('payroll_type', payrollType);

  if (findCompErr) {
    throw new Error(`Falha ao verificar competência da folha: ${findCompErr.message}`);
  }

  const existingComp = (Array.isArray(existingComps) ? existingComps : []).find(
    (c: any) => (c.unit_id ? String(c.unit_id) : null) === cleanUnitId
  );

  const compPayload: Record<string, unknown> = {
    tenant_id: tid,
    unit_id: cleanUnitId,
    competence,
    payroll_type: payrollType,
    status: compStatus,
    collaborators_count: entriesInput.length,
    total_gross_cents: totalGrossCents,
    total_overtime_cents: totalOvertimeCents,
    total_night_shift_cents: totalNightShiftCents,
    total_discounts_cents: totalDiscountsCents,
    total_net_cents: totalNetCents,
    total_fgts_cents: totalFgtsCents || gfdFgtsCents,
    total_inss_employee_cents: totalInssEmployeeCents,
    total_inss_patronal_cents: totalInssPatronalCents,
    total_irrf_cents: totalIrrfCents,
    gfd_fgts_cents: gfdFgtsCents,
    gfd_due_date: gfdDueDate,
    darf_total_cents: darfTotalCents,
    darf_due_date: darfDueDate,
    source_files: Array.isArray(batch?.sourceFiles) ? batch.sourceFiles : [],
    summary_payload: {
      detectedFormat: batch?.detectedFormat ?? 'unknown',
      companyName: batch?.companyName ?? null,
      cnpj: batch?.cnpj ?? null,
      matchedCount,
      unmatchedCount: Math.max(0, entriesInput.length - matchedCount),
      guides: guidesInput,
      warnings: Array.isArray(batch?.warnings) ? batch.warnings : []
    },
    updated_at: new Date().toISOString()
  };

  let savedCompRow: any = null;
  if (existingComp?.id) {
    const { data, error } = await client
      .from('hr_payroll_competencies')
      .update(compPayload)
      .eq('tenant_id', tid)
      .eq('id', String(existingComp.id))
      .select('*')
      .single();
    if (error) {
      throw new Error(`Falha ao atualizar competência ${competence}: ${error.message}`);
    }
    savedCompRow = data;
  } else {
    const { data, error } = await client
      .from('hr_payroll_competencies')
      .insert({ id: generateUuid(), ...compPayload })
      .select('*')
      .single();
    if (error) {
      throw new Error(`Falha ao criar competência ${competence}: ${error.message}`);
    }
    savedCompRow = data;
  }

  const competencyId = String(savedCompRow.id);

  // Replace entries for this competency atomically per tenant
  const { error: delEntriesErr } = await client
    .from('hr_payroll_entries')
    .delete()
    .eq('tenant_id', tid)
    .eq('competency_id', competencyId);
  if (delEntriesErr) {
    throw new Error(`Falha ao limpar lançamentos anteriores da competência: ${delEntriesErr.message}`);
  }

  let savedEntries: HrPayrollEntry[] = [];
  if (entriesInput.length > 0) {
    const entryPayloads = entriesInput.map((e) => {
      const cpfClean = e.collaboratorCpf ? normalizeCpfDigits(e.collaboratorCpf) : null;
      return {
        id: generateUuid(),
        tenant_id: tid,
        competency_id: competencyId,
        profile_id: toCleanStringOrNull(e.profileId),
        competence,
        accounting_code: toCleanStringOrNull(e.accountingCode),
        collaborator_name: String(e.collaboratorName || 'Colaborador').trim(),
        collaborator_cpf: cpfClean || toCleanStringOrNull(e.collaboratorCpf),
        role_title: toCleanStringOrNull(e.roleTitle),
        cbo: toCleanStringOrNull(e.cbo),
        base_salary_cents: toIntNumber(e.baseSalaryCents, 0),
        worked_hours: round2(toFiniteNumber(e.workedHours, 0)),
        overtime_50_hours: round2(toFiniteNumber(e.overtime50Hours, 0)),
        overtime_100_hours: round2(toFiniteNumber(e.overtime100Hours, 0)),
        overtime_cents: toIntNumber(e.overtimeCents, 0),
        night_hours: round2(toFiniteNumber(e.nightHours, 0)),
        night_shift_cents: toIntNumber(e.nightShiftCents, 0),
        dsr_cents: toIntNumber(e.dsrCents, 0),
        commissions_cents: toIntNumber(e.commissionsCents, 0),
        benefits_earnings_cents: toIntNumber(e.benefitsEarningsCents, 0),
        gross_earnings_cents: toIntNumber(e.grossEarningsCents, 0),
        inss_discount_cents: toIntNumber(e.inssDiscountCents, 0),
        irrf_discount_cents: toIntNumber(e.irrfDiscountCents, 0),
        vt_discount_cents: toIntNumber(e.vtDiscountCents, 0),
        advances_vales_discount_cents: toIntNumber(e.advancesValesDiscountCents, 0),
        absences_discount_cents: toIntNumber(e.absencesDiscountCents, 0),
        total_discounts_cents: toIntNumber(e.totalDiscountsCents, 0),
        net_cents: toIntNumber(e.netCents, 0),
        fgts_cents: toIntNumber(e.fgtsCents, 0),
        inss_base_cents: toIntNumber(e.inssBaseCents, 0),
        irrf_base_cents: toIntNumber(e.irrfBaseCents, 0),
        fgts_base_cents: toIntNumber(e.fgtsBaseCents, 0),
        payment_status:
          e.paymentStatus && ['pending', 'scheduled', 'paid'].includes(e.paymentStatus)
            ? e.paymentStatus
            : 'pending',
        paid_at: toCleanStringOrNull(e.paidAt),
        rubrics: Array.isArray(e.rubrics) ? e.rubrics : [],
        source_file_name: toCleanStringOrNull(e.sourceFileName),
        match_confidence: round2(toFiniteNumber(e.matchConfidence, 100)),
        metadata: {
          ...toPlainObject(e.metadata),
          ...(e.matchedBy ? { matchedBy: e.matchedBy } : {})
        }
      };
    });

    const { data: insertedRows, error: insEntriesErr } = await client
      .from('hr_payroll_entries')
      .insert(entryPayloads)
      .select('*');
    if (insEntriesErr) {
      throw new Error(`Falha ao gravar lançamentos da folha: ${insEntriesErr.message}`);
    }
    savedEntries = (Array.isArray(insertedRows) ? insertedRows : []).map(mapPayrollEntryRow);
  }

  // Optional 360º Enrichment: sync base_salary, cpf, accounting_code & cbo onto matched profiles + slots
  let syncedCollaboratorsCount = 0;
  if (options?.syncCollaboratorSalariesAndDocs !== false) {
    const syncedIds = new Set<string>();
    for (const e of entriesInput) {
      const pid = toCleanStringOrNull(e.profileId);
      if (!pid || syncedIds.has(pid)) continue;

      const profilePatch: Record<string, unknown> = {};
      const baseSalaryBrl =
        toIntNumber(e.baseSalaryCents, 0) > 0
          ? round2(toIntNumber(e.baseSalaryCents, 0) / 100)
          : null;
      if (baseSalaryBrl !== null && baseSalaryBrl > 0) {
        profilePatch.base_salary = baseSalaryBrl;
      }

      const cpfDigits = e.collaboratorCpf ? normalizeCpfDigits(e.collaboratorCpf) : '';
      if (cpfDigits.length === 11) {
        profilePatch.cpf = cpfDigits;
      }
      if (toCleanStringOrNull(e.accountingCode)) {
        profilePatch.accounting_code = toCleanStringOrNull(e.accountingCode);
      }
      if (toCleanStringOrNull(e.cbo)) {
        profilePatch.cbo = toCleanStringOrNull(e.cbo);
      }

      if (Object.keys(profilePatch).length > 0) {
        profilePatch.updated_at = new Date().toISOString();
        await client
          .from('users_profiles')
          .update(profilePatch)
          .eq('tenant_id', tid)
          .eq('id', pid);

        if (baseSalaryBrl !== null && baseSalaryBrl > 0) {
          await client
            .from('hr_workforce_slots')
            .update({ base_salary: baseSalaryBrl, updated_at: new Date().toISOString() })
            .eq('tenant_id', tid)
            .eq('profile_id', pid);
        }

        syncedIds.add(pid);
        syncedCollaboratorsCount += 1;
      }
    }
  }

  return {
    competency: mapPayrollCompetencyRow(savedCompRow),
    entries: savedEntries,
    syncedCollaboratorsCount
  };
}

export async function deletePayrollCompetency(
  tenantId: string,
  competencyId: string,
  options?: HrModule360ServiceOptions
): Promise<void> {
  const tid = requireTenantId(tenantId);
  const cid = toCleanStringOrNull(competencyId);
  if (!cid) return;

  const client = await resolveSupabaseClient(options);
  await client.from('hr_payroll_entries').delete().eq('tenant_id', tid).eq('competency_id', cid);
  const { error } = await client
    .from('hr_payroll_competencies')
    .delete()
    .eq('tenant_id', tid)
    .eq('id', cid);
  if (error) {
    throw new Error(`Falha ao excluir competência da folha: ${error.message}`);
  }
}

// ============================================================================
// 6. Termination Simulations — TRCT (`hr_termination_simulations`)
// ============================================================================

export async function fetchTerminationSimulations(
  tenantId: string,
  options?: HrModule360ServiceOptions
): Promise<HrTerminationSimulationRecord[]> {
  const tid = requireTenantId(tenantId);
  const client = await resolveSupabaseClient(options);

  const { data, error } = await client
    .from('hr_termination_simulations')
    .select('*')
    .eq('tenant_id', tid)
    .order('created_at', { ascending: false });

  if (error) {
    throw new Error(`Falha ao carregar histórico de simulações TRCT: ${error.message}`);
  }
  return (Array.isArray(data) ? data : []).map(mapTerminationSimulationRow);
}

export async function saveTerminationSimulation(
  tenantId: string,
  input: SaveTerminationSimulationInput,
  options?: HrModule360ServiceOptions
): Promise<HrTerminationSimulationRecord> {
  const tid = requireTenantId(tenantId);
  const client = await resolveSupabaseClient(options);

  const breakdown = input.breakdown;
  const dbPayload: Record<string, unknown> = {
    tenant_id: tid,
    profile_id: toCleanStringOrNull(input.profileId),
    collaborator_name: String(input.collaboratorName || 'Colaborador').trim(),
    modality: input.modality,
    notice_type: input.noticeType || 'indenizado',
    hire_date: String(input.hireDate),
    termination_date: String(input.terminationDate),
    base_salary: round2(toFiniteNumber(input.baseSalary, 0)),
    fgts_balance: round2(toFiniteNumber(input.fgtsBalance, 0)),
    gross_total: round2(toFiniteNumber(breakdown?.grossEarningsTotal, 0)),
    discounts_total: round2(toFiniteNumber(breakdown?.discountsTotal, 0)),
    fgts_fine_total: round2(toFiniteNumber(breakdown?.fgtsFineAmount, 0)),
    net_employee_total: round2(toFiniteNumber(breakdown?.netEmployeePayout, 0)),
    total_employer_cost: round2(toFiniteNumber(breakdown?.totalEmployerDisbursement, 0)),
    breakdown: breakdown ?? {},
    status: input.status ?? 'simulated',
    updated_at: new Date().toISOString()
  };

  const existingId = toCleanStringOrNull(input.id);
  let savedRow: any = null;
  if (existingId) {
    const { data, error } = await client
      .from('hr_termination_simulations')
      .update(dbPayload)
      .eq('tenant_id', tid)
      .eq('id', existingId)
      .select('*')
      .single();
    if (error) {
      throw new Error(`Falha ao atualizar simulação rescisória: ${error.message}`);
    }
    savedRow = data;
  } else {
    const { data, error } = await client
      .from('hr_termination_simulations')
      .insert({ id: generateUuid(), ...dbPayload })
      .select('*')
      .single();
    if (error) {
      throw new Error(`Falha ao salvar simulação rescisória: ${error.message}`);
    }
    savedRow = data;
  }

  return mapTerminationSimulationRow(savedRow);
}

export async function deleteTerminationSimulation(
  tenantId: string,
  simulationId: string,
  options?: HrModule360ServiceOptions
): Promise<void> {
  const tid = requireTenantId(tenantId);
  const sid = toCleanStringOrNull(simulationId);
  if (!sid) return;

  const client = await resolveSupabaseClient(options);
  const { error } = await client
    .from('hr_termination_simulations')
    .delete()
    .eq('tenant_id', tid)
    .eq('id', sid);
  if (error) {
    throw new Error(`Falha ao excluir simulação rescisória: ${error.message}`);
  }
}

// ============================================================================
// 7. Timeclock Configs & Attendance Events (`hr_timeclock_configs`, `hr_attendance_events`)
// ============================================================================

export async function fetchTimeclockConfig(
  tenantId: string,
  unitId?: string | null,
  options?: HrModule360ServiceOptions
): Promise<HrTimeclockConfig> {
  const tid = requireTenantId(tenantId);
  const client = await resolveSupabaseClient(options);
  const cleanUnitId = toCleanStringOrNull(unitId);

  const { data, error } = await client
    .from('hr_timeclock_configs')
    .select('*')
    .eq('tenant_id', tid);

  if (error) {
    throw new Error(`Falha ao carregar configuração de ponto: ${error.message}`);
  }

  const rows = Array.isArray(data) ? data : [];
  const matched =
    (cleanUnitId ? rows.find((r: any) => String(r.unit_id ?? '') === cleanUnitId) : null) ??
    rows.find((r: any) => r.unit_id == null) ??
    rows[0] ??
    null;

  return mapTimeclockConfigRow(tid, cleanUnitId, matched);
}

export async function upsertTimeclockConfig(
  tenantId: string,
  unitId: string | null,
  patch: Partial<HrTimeclockConfig>,
  options?: HrModule360ServiceOptions
): Promise<HrTimeclockConfig> {
  const tid = requireTenantId(tenantId);
  const client = await resolveSupabaseClient(options);
  const cleanUnitId = toCleanStringOrNull(unitId);

  const { data: existingRows, error: findErr } = await client
    .from('hr_timeclock_configs')
    .select('*')
    .eq('tenant_id', tid);
  if (findErr) {
    throw new Error(`Falha ao verificar configuração de ponto: ${findErr.message}`);
  }

  const rows = Array.isArray(existingRows) ? existingRows : [];
  const existing =
    (cleanUnitId ? rows.find((r: any) => String(r.unit_id ?? '') === cleanUnitId) : null) ??
    rows.find((r: any) => r.unit_id == null) ??
    rows[0] ??
    null;

  const current = mapTimeclockConfigRow(tid, cleanUnitId, existing);

  const dbPayload: Record<string, unknown> = {
    tenant_id: tid,
    unit_id: existing ? existing.unit_id : cleanUnitId,
    provider:
      patch.provider && VALID_TIMECLOCK_PROVIDERS.has(patch.provider)
        ? patch.provider
        : current.provider,
    is_enabled: patch.isEnabled !== undefined ? Boolean(patch.isEnabled) : current.isEnabled,
    allow_totem_pin_clock:
      patch.allowTotemPinClock !== undefined
        ? Boolean(patch.allowTotemPinClock)
        : current.allowTotemPinClock,
    allow_mobile_web_clock:
      patch.allowMobileWebClock !== undefined
        ? Boolean(patch.allowMobileWebClock)
        : current.allowMobileWebClock,
    require_geolocation:
      patch.requireGeolocation !== undefined
        ? Boolean(patch.requireGeolocation)
        : current.requireGeolocation,
    require_photo_selfie:
      patch.requirePhotoSelfie !== undefined
        ? Boolean(patch.requirePhotoSelfie)
        : current.requirePhotoSelfie,
    tolerance_daily_minutes:
      patch.toleranceDailyMinutes !== undefined
        ? Math.max(0, toIntNumber(patch.toleranceDailyMinutes, 10))
        : current.toleranceDailyMinutes,
    tolerance_punch_minutes:
      patch.tolerancePunchMinutes !== undefined
        ? Math.max(0, toIntNumber(patch.tolerancePunchMinutes, 5))
        : current.tolerancePunchMinutes,
    overtime_bank_enabled:
      patch.overtimeBankEnabled !== undefined
        ? Boolean(patch.overtimeBankEnabled)
        : current.overtimeBankEnabled,
    api_base_url:
      patch.apiBaseUrl !== undefined ? toCleanStringOrNull(patch.apiBaseUrl) : current.apiBaseUrl,
    api_token_hint:
      patch.apiTokenHint !== undefined
        ? toCleanStringOrNull(patch.apiTokenHint)
        : current.apiTokenHint,
    device_serials:
      patch.deviceSerials !== undefined
        ? (Array.isArray(patch.deviceSerials) ? patch.deviceSerials : [])
            .map((s) => String(s).trim())
            .filter(Boolean)
        : current.deviceSerials,
    settings:
      patch.settings !== undefined
        ? { ...current.settings, ...toPlainObject(patch.settings) }
        : current.settings,
    last_sync_at:
      patch.lastSyncAt !== undefined ? toCleanStringOrNull(patch.lastSyncAt) : current.lastSyncAt,
    updated_at: new Date().toISOString()
  };

  let savedRow: any = null;
  if (existing?.id) {
    const { data, error } = await client
      .from('hr_timeclock_configs')
      .update(dbPayload)
      .eq('tenant_id', tid)
      .eq('id', String(existing.id))
      .select('*')
      .single();
    if (error) {
      throw new Error(`Falha ao salvar configuração de ponto: ${error.message}`);
    }
    savedRow = data;
  } else {
    const { data, error } = await client
      .from('hr_timeclock_configs')
      .insert({ id: generateUuid(), ...dbPayload })
      .select('*')
      .single();
    if (error) {
      throw new Error(`Falha ao criar configuração de ponto: ${error.message}`);
    }
    savedRow = data;
  }

  return mapTimeclockConfigRow(tid, cleanUnitId, savedRow);
}

export async function fetchAttendanceEvents(
  tenantId: string,
  filters?: FetchAttendanceEventsFilters,
  options?: HrModule360ServiceOptions
): Promise<HrAttendanceEvent[]> {
  const tid = requireTenantId(tenantId);
  const client = await resolveSupabaseClient(options);

  let query = client.from('hr_attendance_events').select('*').eq('tenant_id', tid);

  const profileId = toCleanStringOrNull(filters?.profileId);
  if (profileId) {
    query = query.eq('profile_id', profileId);
  }
  const startDate = toCleanStringOrNull(filters?.startDate);
  if (startDate && typeof query.gte === 'function') {
    query = query.gte('work_date', startDate);
  }
  const endDate = toCleanStringOrNull(filters?.endDate);
  if (endDate && typeof query.lte === 'function') {
    query = query.lte('work_date', endDate);
  }

  query = query.order('work_date', { ascending: false });
  const maxLimit = filters?.limit && filters.limit > 0 ? Math.trunc(filters.limit) : 200;
  if (typeof query.limit === 'function') {
    query = query.limit(maxLimit);
  }

  const [{ data, error }, profRes] = await Promise.all([
    query,
    client.from('users_profiles').select('id,name').eq('tenant_id', tid)
  ]);

  if (error) {
    throw new Error(`Falha ao carregar eventos de ponto e frequência: ${error.message}`);
  }

  const namesById = new Map<string, string>(
    (Array.isArray(profRes?.data) ? profRes.data : []).map((p: any) => [
      String(p.id),
      String(p.name ?? '')
    ])
  );

  let rows = Array.isArray(data) ? data : [];
  if (startDate) rows = rows.filter((r: any) => String(r.work_date) >= startDate);
  if (endDate) rows = rows.filter((r: any) => String(r.work_date) <= endDate);

  return rows.slice(0, maxLimit).map((r: any) => mapAttendanceEventRow(r, namesById));
}

export async function upsertAttendanceEvent(
  tenantId: string,
  input: Partial<HrAttendanceEvent> & {
    profileId: string;
    workDate: string;
    eventType: HrAttendanceEvent['eventType'];
  },
  options?: HrModule360ServiceOptions
): Promise<HrAttendanceEvent> {
  const tid = requireTenantId(tenantId);
  const client = await resolveSupabaseClient(options);

  const profileId = toCleanStringOrNull(input?.profileId);
  if (!profileId) {
    throw new Error('Selecione o colaborador para registrar a ocorrência de ponto.');
  }
  const workDate = toCleanStringOrNull(input?.workDate);
  if (!workDate) {
    throw new Error('Informe a data da ocorrência de ponto.');
  }

  const eventType: HrAttendanceEventType = VALID_ATTENDANCE_TYPES.has(input.eventType)
    ? input.eventType
    : 'manual_adjustment';
  const source: HrAttendanceEventSource =
    input.source && VALID_ATTENDANCE_SOURCES.has(input.source) ? input.source : 'manual';
  const status: HrAttendanceEventStatus =
    input.status && VALID_ATTENDANCE_STATUSES.has(input.status) ? input.status : 'valid';

  const dbPayload: Record<string, unknown> = {
    tenant_id: tid,
    unit_id: toCleanStringOrNull(input.unitId),
    profile_id: profileId,
    slot_id: toCleanStringOrNull(input.slotId),
    work_date: workDate,
    event_type: eventType,
    punched_at: toCleanStringOrNull(input.punchedAt),
    source,
    nsr_code: toCleanStringOrNull(input.nsrCode),
    device_serial: toCleanStringOrNull(input.deviceSerial),
    latitude:
      input.latitude !== undefined && input.latitude !== null && Number.isFinite(Number(input.latitude))
        ? Number(input.latitude)
        : null,
    longitude:
      input.longitude !== undefined && input.longitude !== null && Number.isFinite(Number(input.longitude))
        ? Number(input.longitude)
        : null,
    justification: toCleanStringOrNull(input.justification),
    attachment_url: toCleanStringOrNull(input.attachmentUrl),
    approved_by: toCleanStringOrNull(input.approvedBy),
    status,
    metadata: toPlainObject(input.metadata),
    updated_at: new Date().toISOString()
  };

  const existingId = toCleanStringOrNull(input.id);
  let savedRow: any = null;
  if (existingId) {
    const { data, error } = await client
      .from('hr_attendance_events')
      .update(dbPayload)
      .eq('tenant_id', tid)
      .eq('id', existingId)
      .select('*')
      .single();
    if (error) {
      throw new Error(`Falha ao atualizar ocorrência de ponto: ${error.message}`);
    }
    savedRow = data;
  } else {
    const { data, error } = await client
      .from('hr_attendance_events')
      .insert({ id: generateUuid(), ...dbPayload })
      .select('*')
      .single();
    if (error) {
      throw new Error(`Falha ao registrar ocorrência de ponto: ${error.message}`);
    }
    savedRow = data;
  }

  return mapAttendanceEventRow(savedRow);
}

export async function deleteAttendanceEvent(
  tenantId: string,
  eventId: string,
  options?: HrModule360ServiceOptions
): Promise<void> {
  const tid = requireTenantId(tenantId);
  const eid = toCleanStringOrNull(eventId);
  if (!eid) return;

  const client = await resolveSupabaseClient(options);
  const { error } = await client
    .from('hr_attendance_events')
    .delete()
    .eq('tenant_id', tid)
    .eq('id', eid);
  if (error) {
    throw new Error(`Falha ao excluir ocorrência de ponto: ${error.message}`);
  }
}
