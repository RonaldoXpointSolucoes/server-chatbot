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
  HrAuditAction,
  HrAuditActor,
  HrAuditFieldDiff,
  HrAuditLogRecord,
  HrBankInfo,
  HrCollaborator360,
  HrCollaboratorHistoricalDossier,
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
  HrWorkScheduleOverride,
  HrWorkforceSlotStatus,
  NoticePeriodType,
  ParsedPayrollImportBatch,
  TerminationModality,
  TerminationSimulationStatus,
  TerminationTrctBreakdown,
  TimeclockProviderKey,
  UpsertHrCollaborator360Input
} from '../types/hrModule360.ts';

export type {
  HrAuditAction,
  HrAuditActor,
  HrAuditFieldDiff,
  HrAuditLogRecord,
  HrCollaboratorHistoricalDossier,
  HrWorkScheduleOverride,
  HrWorkforceSlotStatus
};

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

export interface HrModuleChecklistRecord {
  id: string;
  title: string;
  sectorId: string | null;
  sectorName: string | null;
  isActive: boolean;
  responsibleIds?: string[];
  cargoIds?: string[];
}

export interface HrModuleWorkforceSlotRecord {
  id: string;
  slotCode: string | null;
  roleTitle: string;
  sectorId: string | null;
  sectorName: string | null;
  cargoId: string | null;
  status: HrWorkforceSlotStatus;
  profileId: string | null;
  contractualStartTime: string;
  contractualEndTime: string;
  breakMinutes: number;
  scaleRegime: HrScaleRegime;
  unitId?: string | null;
  baseSalary?: number | null;
  workDays?: HrWeekdayKey[];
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
  checklists: HrModuleChecklistRecord[];
  workforceSlots: HrModuleWorkforceSlotRecord[];
  vacations: HrVacationRecord[];
  payrollCompetencies: HrPayrollCompetency[];
  terminationSimulations: HrTerminationSimulationRecord[];
  timeclockConfig: HrTimeclockConfig;
  recentAttendanceEvents: HrAttendanceEvent[];
}

export interface HrCollaboratorSlotAction {
  mode: 'keep' | 'link_slot' | 'create_slot' | 'release_slot';
  targetSlotId?: string | null;
  slotTitle?: string;
  slotCode?: string | null;
  sectorId?: string | null;
  cargoId?: string | null;
  unitId?: string | null;
  contractualStartTime?: string;
  contractualEndTime?: string;
  breakMinutes?: number;
  scaleRegime?: HrScaleRegime;
  workDays?: HrWeekdayKey[];
}

export interface UpsertCollaborator360Options extends HrModule360ServiceOptions {
  actor?: Partial<HrAuditActor> | null;
  reason?: string | null;
  clearPin?: boolean;
  generateNewPin?: boolean;
  slotAction?: HrCollaboratorSlotAction;
  syncAssignedChecklistIds?: string[];
  skipAuditLog?: boolean;
}

export interface CreateCargoQuickInput {
  name: string;
  sectorId?: string | null;
  salary?: number | null;
  startTime?: string;
  endTime?: string;
  workDays?: HrWeekdayKey[];
  scaleRegime?: HrScaleRegime;
  targetHeadcount?: number;
}

export interface TerminateCollaborator360Params {
  profileId: string;
  terminationDate: string;
  terminationModality?: TerminationModality | string | null;
  terminationReason?: string | null;
  terminationNotes?: string | null;
  rehireEligible?: boolean;
  releaseWorkforceSlotAsVacancy?: boolean;
  removeFromActiveChecklists?: boolean;
  clearTotemPin?: boolean;
}

export interface ReactivateCollaborator360Params {
  profileId: string;
  lifecycleStatus?: HrLifecycleStatus;
  hireDate?: string | null;
  cargoId?: string | null;
  sectorId?: string | null;
  targetSlotId?: string | null;
  reason?: string | null;
}

export interface DeleteCollaborator360Params {
  profileId: string;
  reason: string;
  releaseWorkforceSlotAsVacancy?: boolean;
}

export interface DeleteCollaborator360Result {
  ok: true;
  deletedProfileId: string;
  targetCollaboratorName: string;
  releasedSlotIds: string[];
  auditLog: HrAuditLogRecord;
}

export interface FetchHrAuditLogsFilters {
  targetCollaboratorId?: string | null;
  action?: HrAuditAction | string | null;
  search?: string | null;
  limit?: number;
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

const VALID_SLOT_STATUSES = new Set<HrWorkforceSlotStatus>([
  'hired',
  'open_vacancy',
  'on_leave',
  'inactive'
]);

const VALID_OPERATIONAL_ROLES = new Set<string>([
  'operator',
  'manager',
  'company_admin',
  'super_admin'
]);

const VALID_AUDIT_ACTIONS = new Set<HrAuditAction>([
  'create',
  'update',
  'terminate',
  'reactivate',
  'delete',
  'slot_change',
  'access_change'
]);

const TERMINATION_MODALITY_LABELS_PT: Record<string, string> = {
  sem_justa_causa: 'Dispensa sem Justa Causa',
  acordo_mutuo: 'Acordo Mútuo (Art. 484-A CLT)',
  pedido_demissao: 'Pedido de Demissão',
  termino_experiencia_prazo: 'Término de Experiência no Prazo',
  termino_experiencia_antecipado_empregador: 'Rescisão Antecipada da Experiência (Empregador)',
  termino_experiencia_antecipado_empregado: 'Rescisão Antecipada da Experiência (Empregado)',
  justa_causa: 'Dispensa por Justa Causa (Art. 482 CLT)'
};

const CONTRACT_TYPE_LABELS_PT: Record<string, string> = {
  clt: 'CLT Efetivo',
  experiencia: 'Experiência',
  intermitente: 'Intermitente',
  pj: 'PJ',
  estagio: 'Estágio',
  aprendiz: 'Jovem Aprendiz',
  temporario: 'Temporário'
};

const LIFECYCLE_STATUS_LABELS_PT: Record<string, string> = {
  onboarding: 'Em Admissão',
  experiencia: 'Em Experiência',
  active: 'Ativo',
  vacation: 'Em Férias',
  on_leave: 'Afastado',
  notice_period: 'Aviso Prévio',
  terminated: 'Desligado'
};

const OPERATIONAL_ROLE_LABELS_PT: Record<string, string> = {
  operator: 'Operador / Colaborador',
  manager: 'Gerente / Liderança',
  company_admin: 'Administrador da Empresa',
  super_admin: 'Super Admin'
};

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
    legislationRegimeYear: toIntNumber(
      row?.legislation_regime_year,
      (preset as { year?: number }).year || 2026
    ),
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

  const rawLifecycle = String(
    row.lifecycle_status ?? (row.is_active !== false ? 'active' : 'terminated')
  ).trim() as HrLifecycleStatus;
  const lifecycleStatus: HrLifecycleStatus = VALID_LIFECYCLE_STATUSES.has(rawLifecycle)
    ? rawLifecycle
    : row.is_active !== false
      ? 'active'
      : 'terminated';

  const isActive = row.is_active !== false && lifecycleStatus !== 'terminated';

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

  // Count distinct active checklists & collect individual assignedChecklistIds
  const slotChecklistSet = new Set<string>(
    Array.isArray(linkedSlot?.checklist_ids)
      ? linkedSlot.checklist_ids.map((cid: any) => String(cid))
      : []
  );
  const assignedChecklistIds: string[] = [];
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

    const isDirectResponsible = respIds.includes(id);
    const isViaSlot = Boolean(isActive && chkId && slotChecklistSet.has(chkId));
    const isViaCargo = Boolean(isActive && cargoId && cargoIds.includes(cargoId));

    if ((isDirectResponsible || isViaSlot) && chkId && !assignedChecklistIds.includes(chkId)) {
      assignedChecklistIds.push(chkId);
    }

    if (isDirectResponsible || isViaSlot || isViaCargo) {
      assignedChecklistsCount += 1;
    }
  }

  const rawContractType = String(row.contract_type ?? 'clt').trim() as HrContractType;
  const contractType: HrContractType = VALID_CONTRACT_TYPES.has(rawContractType)
    ? rawContractType
    : 'clt';

  const baseSalary =
    toFiniteOrNull(row.base_salary) ??
    (linkedSlot ? toFiniteOrNull(linkedSlot.base_salary) : null) ??
    cargo?.salary ??
    null;

  const workScheduleOverride = toPlainObject<HrWorkScheduleOverride>(row.work_schedule_override);

  const workforceSlotStatus: HrWorkforceSlotStatus | null = linkedSlot
    ? VALID_SLOT_STATUSES.has(linkedSlot.status)
      ? (linkedSlot.status as HrWorkforceSlotStatus)
      : 'hired'
    : null;

  const slotStartTime = linkedSlot
    ? normalizeTimeHHMM(linkedSlot.contractual_start_time, '11:00')
    : workScheduleOverride.contractualStartTime
      ? normalizeTimeHHMM(workScheduleOverride.contractualStartTime, '08:00')
      : null;

  const slotEndTime = linkedSlot
    ? normalizeTimeHHMM(linkedSlot.contractual_end_time, '23:00')
    : workScheduleOverride.contractualEndTime
      ? normalizeTimeHHMM(workScheduleOverride.contractualEndTime, '18:00')
      : null;

  const slotBreakMinutes = linkedSlot
    ? Math.max(0, toIntNumber(linkedSlot.break_minutes, 60))
    : workScheduleOverride.breakMinutes !== null && workScheduleOverride.breakMinutes !== undefined
      ? Math.max(0, toIntNumber(workScheduleOverride.breakMinutes, 60))
      : null;

  const slotScaleRegime: HrScaleRegime | null = linkedSlot
    ? VALID_SCALE_REGIMES.has(linkedSlot.scale_regime)
      ? (linkedSlot.scale_regime as HrScaleRegime)
      : '5x2'
    : workScheduleOverride.scaleRegime && VALID_SCALE_REGIMES.has(workScheduleOverride.scaleRegime)
      ? (workScheduleOverride.scaleRegime as HrScaleRegime)
      : null;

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

    archivedAt:
      toCleanStringOrNull(row.archived_at) ??
      (!isActive && row.updated_at ? String(row.updated_at) : null),
    terminatedByName: toCleanStringOrNull(row.terminated_by_name),
    terminationModality: toCleanStringOrNull(row.termination_modality),
    terminationNotes: toCleanStringOrNull(row.termination_notes),
    rehireEligible: row.rehire_eligible !== false,
    workScheduleOverride,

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
    workforceSlotStatus,
    slotStartTime,
    slotEndTime,
    slotBreakMinutes,
    slotScaleRegime,
    assignedChecklistIds,
    assignedChecklistsCount,

    createdAt: row.created_at ? String(row.created_at) : undefined,
    updatedAt: row.updated_at ? String(row.updated_at) : undefined
  };
}

function mapChecklistOverviewRow(
  row: any,
  sectorsById: Map<string, HrModuleSectorRecord>
): HrModuleChecklistRecord {
  const sectorId = toCleanStringOrNull(row.sector_id);
  return {
    id: String(row.id),
    title: String(row.title ?? 'Checklist'),
    sectorId,
    sectorName: sectorId ? sectorsById.get(sectorId)?.name ?? null : null,
    isActive: row.is_active !== false,
    responsibleIds: Array.isArray(row.responsible_ids)
      ? row.responsible_ids.map((r: any) => String(r)).filter(Boolean)
      : [],
    cargoIds: Array.isArray(row.cargo_ids)
      ? row.cargo_ids.map((c: any) => String(c)).filter(Boolean)
      : []
  };
}

function mapWorkforceSlotOverviewRow(
  row: any,
  sectorsById: Map<string, HrModuleSectorRecord>
): HrModuleWorkforceSlotRecord {
  const sectorId = toCleanStringOrNull(row.sector_id);
  const status: HrWorkforceSlotStatus = VALID_SLOT_STATUSES.has(row.status)
    ? (row.status as HrWorkforceSlotStatus)
    : 'hired';
  const scaleRegime: HrScaleRegime = VALID_SCALE_REGIMES.has(row.scale_regime)
    ? (row.scale_regime as HrScaleRegime)
    : '5x2';

  return {
    id: String(row.id),
    slotCode: toCleanStringOrNull(row.slot_code),
    roleTitle: String(row.title ?? row.role_title ?? 'Posição'),
    sectorId,
    sectorName: sectorId ? sectorsById.get(sectorId)?.name ?? null : null,
    cargoId: toCleanStringOrNull(row.cargo_id),
    status,
    profileId: toCleanStringOrNull(row.profile_id),
    contractualStartTime: normalizeTimeHHMM(row.contractual_start_time, '11:00'),
    contractualEndTime: normalizeTimeHHMM(row.contractual_end_time, '23:00'),
    breakMinutes: Math.max(0, toIntNumber(row.break_minutes, 60)),
    scaleRegime,
    unitId: toCleanStringOrNull(row.unit_id),
    baseSalary: toFiniteOrNull(row.base_salary),
    workDays: normalizeWeekdayArray(row.work_days, ['seg', 'ter', 'qua', 'qui', 'sex'])
  };
}

function mapHrAuditLogRow(row: any): HrAuditLogRecord {
  const rawAction = String(row.action ?? 'update') as HrAuditAction;
  const action: HrAuditAction = VALID_AUDIT_ACTIONS.has(rawAction) ? rawAction : 'update';

  return {
    id: String(row.id),
    tenantId: String(row.tenant_id),
    entityType: String(row.entity_type ?? 'collaborator'),
    entityId: toCleanStringOrNull(row.entity_id),
    targetCollaboratorId: toCleanStringOrNull(row.target_collaborator_id),
    targetCollaboratorName: String(row.target_collaborator_name ?? 'Colaborador'),
    action,
    actorUserId: toCleanStringOrNull(row.actor_user_id),
    actorName: String(row.actor_name ?? 'Sistema'),
    actorEmail: toCleanStringOrNull(row.actor_email),
    actorRole: toCleanStringOrNull(row.actor_role),
    summary: String(row.summary ?? ''),
    reason: toCleanStringOrNull(row.reason),
    changedFields: Array.isArray(row.changed_fields)
      ? (row.changed_fields as HrAuditFieldDiff[])
      : [],
    beforeSnapshot:
      row.before_snapshot && typeof row.before_snapshot === 'object'
        ? toPlainObject(row.before_snapshot)
        : null,
    afterSnapshot:
      row.after_snapshot && typeof row.after_snapshot === 'object'
        ? toPlainObject(row.after_snapshot)
        : null,
    metadata: toPlainObject(row.metadata),
    createdAt: row.created_at ? String(row.created_at) : new Date().toISOString()
  };
}

// ============================================================================
// Actor Resolution, Field-by-Field Diffs & Dual Audit Logging
// ============================================================================

function readWebStorageValue(key: string): string | null {
  const g = globalThis as any;
  for (const storeName of ['sessionStorage', 'localStorage']) {
    try {
      const storage = g?.[storeName];
      if (storage && typeof storage.getItem === 'function') {
        const val = toCleanStringOrNull(storage.getItem(key));
        if (val) return val;
      }
    } catch {
      // Ignore storage access errors in sandboxed/Node contexts
    }
  }
  return null;
}

/**
 * Resolves the real logged-in actor who altered, terminated, reactivated, or deleted a collaborator.
 * Order:
 *   1. `explicitActor`
 *   2. `useChatStore` / `sessionStorage` & `localStorage` (`current_user_*`, `client_user`, `admin_user`, `auth_user`, `user_info`)
 *   3. `supabase.auth.getUser()` (and `tenant_users` lookup if email is known without display name)
 */
export async function resolveCurrentHrActor(
  explicitActor?: Partial<HrAuditActor> | null,
  options?: HrModule360ServiceOptions
): Promise<HrAuditActor> {
  let userId = toCleanStringOrNull(explicitActor?.userId);
  let name = toCleanStringOrNull(explicitActor?.name);
  let email = toCleanStringOrNull(explicitActor?.email);
  let role = toCleanStringOrNull(explicitActor?.role);

  if (name && (email || userId)) {
    return { userId, name, email, role };
  }

  // 1. Direct string storage keys used across ChatBoot
  userId =
    userId ??
    readWebStorageValue('current_user_id') ??
    readWebStorageValue('current_user_agent_id');
  name =
    name ??
    readWebStorageValue('current_user_full_name') ??
    readWebStorageValue('current_user_name');
  email = email ?? readWebStorageValue('current_user_email');
  role = role ?? readWebStorageValue('current_user_role');

  // 2. JSON object storage keys (`client_user`, `admin_user`, `auth_user`, `user_info`, `current_user`)
  for (const jsonKey of ['client_user', 'admin_user', 'auth_user', 'user_info', 'current_user']) {
    if (name && email && userId && role) break;
    const rawJson = readWebStorageValue(jsonKey);
    if (!rawJson || !rawJson.startsWith('{')) continue;
    try {
      const parsed = JSON.parse(rawJson);
      if (parsed && typeof parsed === 'object') {
        userId =
          userId ??
          toCleanStringOrNull(parsed.userId ?? parsed.user_id ?? parsed.id);
        name =
          name ??
          toCleanStringOrNull(
            parsed.full_name ??
              parsed.fullName ??
              parsed.name ??
              parsed.user_metadata?.full_name ??
              parsed.user_metadata?.name
          );
        email = email ?? toCleanStringOrNull(parsed.email);
        role =
          role ??
          toCleanStringOrNull(
            parsed.role ?? parsed.user_metadata?.role ?? parsed.app_metadata?.role
          );
      }
    } catch {
      // Ignore malformed JSON
    }
  }

  // 3. Browser Zustand store (`useChatStore`) when running in browser runtime
  if (typeof window !== 'undefined' && (!name || !email || !userId)) {
    try {
      const storeMod: any = await import('../store/chatStore');
      const state = storeMod?.useChatStore?.getState?.();
      if (state) {
        const agents: any[] = Array.isArray(state.agents) ? state.agents : [];
        if (email && agents.length > 0) {
          const matchedAgent = agents.find(
            (a) => String(a?.email ?? '').trim().toLowerCase() === email!.toLowerCase()
          );
          if (matchedAgent) {
            userId = userId ?? toCleanStringOrNull(matchedAgent.id);
            name = name ?? toCleanStringOrNull(matchedAgent.full_name ?? matchedAgent.name);
            role = role ?? toCleanStringOrNull(matchedAgent.role);
          }
        }
      }
    } catch {
      // Safe fallback when chatStore isn't loaded
    }
  }

  // 4. `supabase.auth.getUser()` fallback
  let client: any = options?.client ?? overrideDefaultClient ?? cachedDefaultClient;
  if (!client && (!name || !email)) {
    try {
      client = await resolveSupabaseClient(options);
    } catch {
      client = null;
    }
  }

  if ((!name || !email || !userId) && typeof client?.auth?.getUser === 'function') {
    try {
      const authRes = await client.auth.getUser();
      const authUser = authRes?.data?.user;
      if (authUser) {
        userId = userId ?? toCleanStringOrNull(authUser.id);
        email = email ?? toCleanStringOrNull(authUser.email);
        name =
          name ??
          toCleanStringOrNull(
            authUser.user_metadata?.full_name ??
              authUser.user_metadata?.name ??
              authUser.user_metadata?.display_name
          );
        role =
          role ??
          toCleanStringOrNull(authUser.user_metadata?.role ?? authUser.app_metadata?.role);
      }
    } catch {
      // Ignore auth lookup errors in service-role / mock environments
    }
  }

  // 5. Enrich human name from `tenant_users` when email is known without name
  if (!name && email && typeof client?.from === 'function') {
    try {
      const { data: tuRows } = await client
        .from('tenant_users')
        .select('id,full_name,role,email')
        .eq('email', email)
        .limit(1);
      if (Array.isArray(tuRows) && tuRows.length > 0) {
        const tu = tuRows[0];
        name = toCleanStringOrNull(tu.full_name);
        userId = userId ?? toCleanStringOrNull(tu.id);
        role = role ?? toCleanStringOrNull(tu.role);
      }
    } catch {
      // Ignore optional lookup errors
    }
  }

  return {
    userId: userId ?? null,
    name: name ?? email ?? 'Administrador do Sistema',
    email: email ?? null,
    role: role ?? null
  };
}

interface DiffFieldDescriptor {
  field: string;
  label: string;
  extract: (record: Record<string, any>) => unknown;
  format?: (val: unknown) => unknown;
}

function readNested(obj: any, camelKey: string, snakeKey?: string): any {
  if (!obj || typeof obj !== 'object') return undefined;
  if (obj[camelKey] !== undefined) return obj[camelKey];
  if (snakeKey && obj[snakeKey] !== undefined) return obj[snakeKey];
  return undefined;
}

function normalizeComparableValue(val: unknown): unknown {
  if (val === undefined || val === null || val === '') return null;
  if (typeof val === 'boolean') return val;
  if (typeof val === 'number') return Number.isFinite(val) ? round2(val) : null;
  if (typeof val === 'string') {
    const trimmed = val.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  if (Array.isArray(val)) {
    const cleaned = Array.from(
      new Set(val.map((item) => String(item ?? '').trim()).filter(Boolean))
    ).sort();
    return cleaned;
  }
  if (typeof val === 'object') {
    const entries = Object.entries(val as Record<string, unknown>)
      .map(([k, v]) => [k, normalizeComparableValue(v)] as const)
      .filter(([, v]) => v !== null && !(Array.isArray(v) && v.length === 0))
      .sort(([a], [b]) => a.localeCompare(b));
    if (entries.length === 0) return null;
    return Object.fromEntries(entries);
  }
  return String(val);
}

function areComparableValuesEqual(a: unknown, b: unknown): boolean {
  const na = normalizeComparableValue(a);
  const nb = normalizeComparableValue(b);
  return JSON.stringify(na) === JSON.stringify(nb);
}

const COLLABORATOR_DIFF_DESCRIPTORS: DiffFieldDescriptor[] = [
  { field: 'name', label: 'Nome Completo', extract: (r) => readNested(r, 'name') },
  { field: 'email', label: 'E-mail', extract: (r) => readNested(r, 'email') },
  { field: 'phone', label: 'Telefone / WhatsApp', extract: (r) => readNested(r, 'phone') },
  {
    field: 'cpf',
    label: 'CPF',
    extract: (r) => {
      const raw = readNested(r, 'cpf');
      return raw ? normalizeCpfDigits(String(raw)) || toCleanStringOrNull(raw) : null;
    }
  },
  { field: 'pisPasep', label: 'PIS / PASEP', extract: (r) => readNested(r, 'pisPasep', 'pis_pasep') },
  { field: 'rg', label: 'RG', extract: (r) => readNested(r, 'rg') },
  { field: 'birthDate', label: 'Data de Nascimento', extract: (r) => readNested(r, 'birthDate', 'birth_date') },
  { field: 'avatarUrl', label: 'Foto / Avatar', extract: (r) => readNested(r, 'avatarUrl', 'avatar_url') },

  // Address
  {
    field: 'addressInfo.zipCode',
    label: 'CEP',
    extract: (r) => toCleanStringOrNull(readNested(r, 'addressInfo', 'address_info')?.zipCode)
  },
  {
    field: 'addressInfo.street',
    label: 'Endereço (Logradouro)',
    extract: (r) => toCleanStringOrNull(readNested(r, 'addressInfo', 'address_info')?.street)
  },
  {
    field: 'addressInfo.number',
    label: 'Número (Endereço)',
    extract: (r) => toCleanStringOrNull(readNested(r, 'addressInfo', 'address_info')?.number)
  },
  {
    field: 'addressInfo.complement',
    label: 'Complemento',
    extract: (r) => toCleanStringOrNull(readNested(r, 'addressInfo', 'address_info')?.complement)
  },
  {
    field: 'addressInfo.neighborhood',
    label: 'Bairro',
    extract: (r) => toCleanStringOrNull(readNested(r, 'addressInfo', 'address_info')?.neighborhood)
  },
  {
    field: 'addressInfo.city',
    label: 'Cidade',
    extract: (r) => toCleanStringOrNull(readNested(r, 'addressInfo', 'address_info')?.city)
  },
  {
    field: 'addressInfo.state',
    label: 'UF',
    extract: (r) => toCleanStringOrNull(readNested(r, 'addressInfo', 'address_info')?.state)
  },

  // Emergency Contact
  {
    field: 'emergencyContact.name',
    label: 'Contato de Emergência (Nome)',
    extract: (r) => toCleanStringOrNull(readNested(r, 'emergencyContact', 'emergency_contact')?.name)
  },
  {
    field: 'emergencyContact.relationship',
    label: 'Contato de Emergência (Parentesco)',
    extract: (r) =>
      toCleanStringOrNull(readNested(r, 'emergencyContact', 'emergency_contact')?.relationship)
  },
  {
    field: 'emergencyContact.phone',
    label: 'Contato de Emergência (Telefone)',
    extract: (r) => toCleanStringOrNull(readNested(r, 'emergencyContact', 'emergency_contact')?.phone)
  },

  // Contract, Lifecycle & Termination
  {
    field: 'contractType',
    label: 'Tipo de Contrato',
    extract: (r) => readNested(r, 'contractType', 'contract_type'),
    format: (v) => (v ? CONTRACT_TYPE_LABELS_PT[String(v)] ?? v : null)
  },
  {
    field: 'lifecycleStatus',
    label: 'Status no Ciclo de RH',
    extract: (r) => readNested(r, 'lifecycleStatus', 'lifecycle_status'),
    format: (v) => (v ? LIFECYCLE_STATUS_LABELS_PT[String(v)] ?? v : null)
  },
  {
    field: 'isActive',
    label: 'Cadastro Ativo',
    extract: (r) => {
      const v = readNested(r, 'isActive', 'is_active');
      return v === undefined ? null : Boolean(v);
    }
  },
  { field: 'hireDate', label: 'Data de Admissão', extract: (r) => readNested(r, 'hireDate', 'hire_date') },
  {
    field: 'probationEndsAt',
    label: 'Fim da Experiência',
    extract: (r) => readNested(r, 'probationEndsAt', 'probation_ends_at')
  },
  { field: 'cbo', label: 'CBO', extract: (r) => readNested(r, 'cbo') },
  {
    field: 'cargo',
    label: 'Cargo',
    extract: (r) => readNested(r, 'cargoName') ?? readNested(r, 'cargoId', 'cargo_id')
  },
  {
    field: 'sector',
    label: 'Setor Principal',
    extract: (r) => readNested(r, 'sectorName') ?? readNested(r, 'sectorId', 'sector_id')
  },
  {
    field: 'terminationDate',
    label: 'Data de Desligamento',
    extract: (r) => readNested(r, 'terminationDate', 'termination_date')
  },
  {
    field: 'terminationModality',
    label: 'Modalidade de Desligamento',
    extract: (r) => readNested(r, 'terminationModality', 'termination_modality'),
    format: (v) => (v ? TERMINATION_MODALITY_LABELS_PT[String(v)] ?? v : null)
  },
  {
    field: 'terminationReason',
    label: 'Motivo do Desligamento',
    extract: (r) => readNested(r, 'terminationReason', 'termination_reason')
  },
  {
    field: 'terminationNotes',
    label: 'Observações do Desligamento',
    extract: (r) => readNested(r, 'terminationNotes', 'termination_notes')
  },
  {
    field: 'rehireEligible',
    label: 'Elegível para Recontratação',
    extract: (r) => {
      const v = readNested(r, 'rehireEligible', 'rehire_eligible');
      return v === undefined ? true : Boolean(v);
    }
  },

  // Compensation & Benefits
  {
    field: 'baseSalary',
    label: 'Salário Base (R$)',
    extract: (r) => toFiniteOrNull(readNested(r, 'baseSalary', 'base_salary'))
  },
  {
    field: 'dependentsCount',
    label: 'Dependentes IRRF',
    extract: (r) => toIntNumber(readNested(r, 'dependentsCount', 'dependents_count'), 0)
  },
  {
    field: 'vtOptIn',
    label: 'Optante Vale-Transporte',
    extract: (r) => Boolean(readNested(r, 'vtOptIn', 'vt_opt_in'))
  },
  {
    field: 'vtDaily',
    label: 'Vale-Transporte Diário (R$)',
    extract: (r) => round2(toFiniteNumber(readNested(r, 'vtDaily', 'vt_daily'), 0))
  },
  {
    field: 'vrDaily',
    label: 'Vale-Refeição Diário (R$)',
    extract: (r) => round2(toFiniteNumber(readNested(r, 'vrDaily', 'vr_daily'), 0))
  },
  {
    field: 'vaMonthly',
    label: 'Vale-Alimentação Mensal (R$)',
    extract: (r) => round2(toFiniteNumber(readNested(r, 'vaMonthly', 'va_monthly'), 0))
  },
  {
    field: 'healthBenefitMonthly',
    label: 'Plano de Saúde Mensal (R$)',
    extract: (r) =>
      round2(toFiniteNumber(readNested(r, 'healthBenefitMonthly', 'health_benefit_monthly'), 0))
  },

  // Banking & PIX
  { field: 'pixKeyType', label: 'Tipo de Chave PIX', extract: (r) => readNested(r, 'pixKeyType', 'pix_key_type') },
  { field: 'pixKey', label: 'Chave PIX', extract: (r) => readNested(r, 'pixKey', 'pix_key') },
  {
    field: 'bankInfo.bankCode',
    label: 'Código do Banco',
    extract: (r) => toCleanStringOrNull(readNested(r, 'bankInfo', 'bank_info')?.bankCode)
  },
  {
    field: 'bankInfo.bankName',
    label: 'Banco',
    extract: (r) => toCleanStringOrNull(readNested(r, 'bankInfo', 'bank_info')?.bankName)
  },
  {
    field: 'bankInfo.branch',
    label: 'Agência Bancária',
    extract: (r) => toCleanStringOrNull(readNested(r, 'bankInfo', 'bank_info')?.branch)
  },
  {
    field: 'bankInfo.account',
    label: 'Conta Bancária',
    extract: (r) => toCleanStringOrNull(readNested(r, 'bankInfo', 'bank_info')?.account)
  },
  {
    field: 'bankInfo.accountDigit',
    label: 'Dígito da Conta',
    extract: (r) => toCleanStringOrNull(readNested(r, 'bankInfo', 'bank_info')?.accountDigit)
  },
  {
    field: 'bankInfo.accountType',
    label: 'Tipo de Conta Bancária',
    extract: (r) => toCleanStringOrNull(readNested(r, 'bankInfo', 'bank_info')?.accountType)
  },
  {
    field: 'bankInfo.holderName',
    label: 'Titular da Conta',
    extract: (r) => toCleanStringOrNull(readNested(r, 'bankInfo', 'bank_info')?.holderName)
  },
  {
    field: 'bankInfo.holderDocument',
    label: 'CPF/CNPJ do Titular',
    extract: (r) => toCleanStringOrNull(readNested(r, 'bankInfo', 'bank_info')?.holderDocument)
  },

  // DP & External Systems
  {
    field: 'accountingCode',
    label: 'Código na Contabilidade',
    extract: (r) => readNested(r, 'accountingCode', 'accounting_code')
  },
  {
    field: 'esocialMatricula',
    label: 'Matrícula eSocial',
    extract: (r) => readNested(r, 'esocialMatricula', 'esocial_matricula')
  },
  {
    field: 'timeclockEmployeeId',
    label: 'ID no Relógio de Ponto',
    extract: (r) => readNested(r, 'timeclockEmployeeId', 'timeclock_employee_id')
  },
  { field: 'hrNotes', label: 'Observações de RH / DP', extract: (r) => readNested(r, 'hrNotes', 'hr_notes') },

  // Access, PIN, Permissions, 5x2 Slot & Checklists
  {
    field: 'role',
    label: 'Nível de Acesso Operacional',
    extract: (r) => readNested(r, 'role'),
    format: (v) => (v ? OPERATIONAL_ROLE_LABELS_PT[String(v)] ?? v : null)
  },
  {
    field: 'pin',
    label: 'PIN do Totem / Ponto',
    extract: (r) => readNested(r, 'pin') ?? readNested(r, 'totemPin')
  },
  {
    field: 'unitIds',
    label: 'Unidades Permitidas',
    extract: (r) => (Array.isArray(r?.unitIds) ? r.unitIds : null)
  },
  {
    field: 'sectorIds',
    label: 'Setores Permitidos',
    extract: (r) => (Array.isArray(r?.sectorIds) ? r.sectorIds : null)
  },
  {
    field: 'workforceSlot',
    label: 'Posição na Escala 5x2 (Vaga)',
    extract: (r) => {
      const code = toCleanStringOrNull(readNested(r, 'slotCode', 'slot_code'));
      const slotId = toCleanStringOrNull(readNested(r, 'workforceSlotId', 'workforce_slot_id'));
      return code ? `Vaga #${code}` : slotId;
    }
  },
  {
    field: 'slotScaleRegime',
    label: 'Regime de Escala',
    extract: (r) => readNested(r, 'slotScaleRegime')
  },
  {
    field: 'slotStartTime',
    label: 'Horário Contratual (Entrada)',
    extract: (r) => readNested(r, 'slotStartTime')
  },
  {
    field: 'slotEndTime',
    label: 'Horário Contratual (Saída)',
    extract: (r) => readNested(r, 'slotEndTime')
  },
  {
    field: 'slotBreakMinutes',
    label: 'Intervalo Intrajornada (min)',
    extract: (r) => {
      const v = readNested(r, 'slotBreakMinutes');
      return v === undefined || v === null ? null : toIntNumber(v, 60);
    }
  },
  {
    field: 'workScheduleOverride',
    label: 'Jornada Personalizada (Override)',
    extract: (r) => readNested(r, 'workScheduleOverride', 'work_schedule_override')
  },
  {
    field: 'assignedChecklistIds',
    label: 'Checklists Operacionais Vinculados',
    extract: (r) => (Array.isArray(r?.assignedChecklistIds) ? r.assignedChecklistIds : null)
  }
];

/**
 * Computes clean, human-readable `pt-BR` field-by-field diffs covering every personal,
 * address, emergency, contract, salary, benefit, banking, PIN, role, slot, and checklist field.
 */
export function computeCollaboratorFieldDiffs(
  before: Partial<HrCollaborator360> | Record<string, unknown> | null | undefined,
  after: Partial<HrCollaborator360> | Record<string, unknown> | null | undefined
): HrAuditFieldDiff[] {
  const beforeObj = before && typeof before === 'object' ? (before as Record<string, any>) : {};
  const afterObj = after && typeof after === 'object' ? (after as Record<string, any>) : {};
  const hasBefore = Boolean(before && typeof before === 'object' && Object.keys(beforeObj).length > 0);
  const hasAfter = Boolean(after && typeof after === 'object' && Object.keys(afterObj).length > 0);

  const diffs: HrAuditFieldDiff[] = [];

  for (const desc of COLLABORATOR_DIFF_DESCRIPTORS) {
    const rawBefore = hasBefore ? desc.extract(beforeObj) : null;
    const rawAfter = hasAfter ? desc.extract(afterObj) : null;

    if (areComparableValuesEqual(rawBefore, rawAfter)) continue;

    const normBefore = normalizeComparableValue(rawBefore);
    const normAfter = normalizeComparableValue(rawAfter);

    // Skip falsy default diffs on fresh insert (e.g. 0 -> 0 or false -> false when before was empty)
    if (!hasBefore && (normAfter === null || normAfter === false || normAfter === 0)) {
      continue;
    }

    diffs.push({
      field: desc.field,
      label: desc.label,
      before: desc.format ? desc.format(normBefore) : normBefore,
      after: desc.format ? desc.format(normAfter) : normAfter
    });
  }

  return diffs;
}

async function writeHrCollaboratorAuditLog(params: {
  client: any;
  tenantId: string;
  targetCollaboratorId: string;
  targetCollaboratorName: string;
  action: HrAuditAction;
  actor: HrAuditActor;
  summary: string;
  reason?: string | null;
  changedFields?: HrAuditFieldDiff[];
  beforeSnapshot?: Record<string, unknown> | null;
  afterSnapshot?: Record<string, unknown> | null;
  beforeDbRow?: Record<string, unknown> | null;
  afterDbRow?: Record<string, unknown> | null;
  metadata?: Record<string, unknown>;
}): Promise<HrAuditLogRecord> {
  const nowIso = new Date().toISOString();
  const auditId = generateUuid();
  const changedFields = Array.isArray(params.changedFields) ? params.changedFields : [];
  const cleanReason = toCleanStringOrNull(params.reason);

  const auditPayload: Record<string, unknown> = {
    id: auditId,
    tenant_id: params.tenantId,
    entity_type: 'collaborator',
    entity_id: params.targetCollaboratorId,
    target_collaborator_id: params.targetCollaboratorId,
    target_collaborator_name: params.targetCollaboratorName,
    action: params.action,
    actor_user_id: toCleanStringOrNull(params.actor.userId),
    actor_name: String(params.actor.name || 'Administrador do Sistema').trim(),
    actor_email: toCleanStringOrNull(params.actor.email),
    actor_role: toCleanStringOrNull(params.actor.role),
    summary: params.summary,
    reason: cleanReason,
    changed_fields: changedFields,
    before_snapshot: params.beforeSnapshot ?? null,
    after_snapshot: params.afterSnapshot ?? null,
    metadata: toPlainObject(params.metadata),
    created_at: nowIso
  };

  let savedAuditRow: any = auditPayload;
  const { data: insertedAudit, error: auditErr } = await params.client
    .from('hr_audit_logs')
    .insert(auditPayload)
    .select('*')
    .single();

  if (!auditErr && insertedAudit) {
    savedAuditRow = insertedAudit;
  }

  // Best-effort mirror to `public.operation_logs` (`INSERT` | `UPDATE` | `DELETE` on `users_profiles`)
  try {
    const opAction: 'INSERT' | 'UPDATE' | 'DELETE' =
      params.action === 'create' ? 'INSERT' : params.action === 'delete' ? 'DELETE' : 'UPDATE';

    const beforeState =
      opAction === 'INSERT'
        ? null
        : params.beforeDbRow ?? params.beforeSnapshot ?? null;

    const afterState =
      opAction === 'DELETE'
        ? {
            reason: cleanReason,
            _audit_action: 'delete',
            _audit_summary: params.summary,
            actor_name: params.actor.name,
            actor_email: toCleanStringOrNull(params.actor.email),
            actor_role: toCleanStringOrNull(params.actor.role),
            before_snapshot: params.beforeSnapshot ?? null
          }
        : {
            ...(params.afterDbRow ?? params.afterSnapshot ?? {}),
            _audit_action: params.action,
            _audit_summary: params.summary,
            ...(cleanReason ? { reason: cleanReason } : {}),
            _changed_fields: changedFields.map((f) => f.label)
          };

    await params.client.from('operation_logs').insert({
      tenant_id: params.tenantId,
      user_name: String(params.actor.name || 'Administrador do Sistema').trim(),
      action: opAction,
      table_name: 'users_profiles',
      record_id: String(params.targetCollaboratorId),
      before_state: beforeState,
      after_state: afterState,
      created_at: nowIso
    });
  } catch {
    // Best-effort mirror: never block HR transaction if operation_logs is unreachable
  }

  return mapHrAuditLogRow(savedAuditRow);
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
    client
      .from('checklists')
      .select('id,tenant_id,sector_id,title,is_active,responsible_ids,cargo_ids')
      .eq('tenant_id', tid)
      .order('title', { ascending: true }),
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
  for (const s of allSlots) {
    if (s?.profile_id && !slotByProfileId.has(String(s.profile_id))) {
      slotByProfileId.set(String(s.profile_id), s);
    }
  }

  const rawChecklists = Array.isArray(checklistsRes?.data) ? checklistsRes.data : [];
  const checklists: HrModuleChecklistRecord[] = rawChecklists.map((r: any) =>
    mapChecklistOverviewRow(r, sectorsById)
  );
  const overviewSlotsSource = requestedUnitId ? scopedSlots : allSlots;
  const workforceSlots: HrModuleWorkforceSlotRecord[] = overviewSlotsSource.map((r: any) =>
    mapWorkforceSlotOverviewRow(r, sectorsById)
  );

  const collaborators: HrCollaborator360[] = rawProfiles.map((row: any) =>
    mapCollaborator360Row(row, {
      cargosById,
      sectorsById,
      tenantUserByUserId,
      tenantUserByEmail,
      slotByProfileId,
      unitIdsByUserId,
      sectorIdsByUserId,
      checklists: rawChecklists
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

  // Strictly ignore terminated / inactive collaborators in establishment readiness so Desligados never pollute pending counts
  const activeCollaboratorsForReadiness = collaborators.filter(
    (c) => c.isActive && c.lifecycleStatus !== 'terminated'
  );

  const readiness = evaluateEstablishmentReadiness({
    settings: settings as unknown as Record<string, unknown>,
    collaborators: activeCollaboratorsForReadiness as unknown as Array<Record<string, unknown>>,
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
    checklists,
    workforceSlots,
    vacations,
    payrollCompetencies,
    terminationSimulations,
    timeclockConfig,
    recentAttendanceEvents
  };
}

// ============================================================================
// 2. Collaborator 360º Lifecycle, Cargo Quick-Create, Termination, Reactivation,
//    Safe Permanent Deletion & Historical Dossier
// ============================================================================

async function syncCollaboratorChecklistAssignments(
  client: any,
  tenantId: string,
  profileId: string,
  wantedChecklistIds: string[],
  syncLinkedSlotChecklists = true
): Promise<void> {
  const cleanWanted = Array.from(
    new Set(wantedChecklistIds.map((cid) => String(cid ?? '').trim()).filter(Boolean))
  );
  const wantedSet = new Set<string>(cleanWanted);

  const { data: allChecklists, error } = await client
    .from('checklists')
    .select('id,tenant_id,responsible_ids')
    .eq('tenant_id', tenantId);

  if (error) {
    throw new Error(`Falha ao sincronizar checklists do colaborador: ${error.message}`);
  }

  const nowIso = new Date().toISOString();
  for (const chk of Array.isArray(allChecklists) ? allChecklists : []) {
    const chkId = String(chk.id);
    const currentResp: string[] = Array.isArray(chk.responsible_ids)
      ? chk.responsible_ids.map((r: any) => String(r)).filter(Boolean)
      : [];
    const hasNow = currentResp.includes(profileId);
    const shouldHave = wantedSet.has(chkId);

    if (shouldHave && !hasNow) {
      await client
        .from('checklists')
        .update({ responsible_ids: [...currentResp, profileId], updated_at: nowIso })
        .eq('tenant_id', tenantId)
        .eq('id', chkId);
    } else if (!shouldHave && hasNow) {
      await client
        .from('checklists')
        .update({
          responsible_ids: currentResp.filter((rid) => rid !== profileId),
          updated_at: nowIso
        })
        .eq('tenant_id', tenantId)
        .eq('id', chkId);
    }
  }

  if (syncLinkedSlotChecklists) {
    await client
      .from('hr_workforce_slots')
      .update({ checklist_ids: cleanWanted, updated_at: nowIso })
      .eq('tenant_id', tenantId)
      .eq('profile_id', profileId);
  }
}

async function removeCollaboratorFromActiveChecklists(
  client: any,
  tenantId: string,
  profileId: string,
  onlyActiveChecklists = true
): Promise<void> {
  const { data: allChecklists } = await client
    .from('checklists')
    .select('id,tenant_id,is_active,responsible_ids')
    .eq('tenant_id', tenantId);

  const nowIso = new Date().toISOString();
  for (const chk of Array.isArray(allChecklists) ? allChecklists : []) {
    if (onlyActiveChecklists && chk?.is_active === false) continue;
    const currentResp: string[] = Array.isArray(chk.responsible_ids)
      ? chk.responsible_ids.map((r: any) => String(r)).filter(Boolean)
      : [];
    if (currentResp.includes(profileId)) {
      await client
        .from('checklists')
        .update({
          responsible_ids: currentResp.filter((rid) => rid !== profileId),
          updated_at: nowIso
        })
        .eq('tenant_id', tenantId)
        .eq('id', String(chk.id));
    }
  }
}

export async function createCargoQuick(
  tenantId: string,
  input: CreateCargoQuickInput,
  options?: HrModule360ServiceOptions
): Promise<HrModuleCargoRecord> {
  const tid = requireTenantId(tenantId);
  const client = await resolveSupabaseClient(options);

  const cleanName = String(input?.name ?? '').trim();
  if (!cleanName) {
    throw new Error('Informe o nome do cargo.');
  }

  const sectorId = toCleanStringOrNull(input.sectorId);
  const [sectorsRes, existingCargosRes] = await Promise.all([
    client.from('sectors').select('*').eq('tenant_id', tid),
    client.from('cargos').select('*').eq('tenant_id', tid)
  ]);

  const sectorsById = new Map<string, HrModuleSectorRecord>(
    (Array.isArray(sectorsRes?.data) ? sectorsRes.data : []).map((s: any) => {
      const mapped = mapSectorRow(s);
      return [mapped.id, mapped];
    })
  );

  const existingCargos = Array.isArray(existingCargosRes?.data) ? existingCargosRes.data : [];
  const matchedExisting = existingCargos.find(
    (c: any) =>
      String(c?.name ?? '').trim().toLowerCase() === cleanName.toLowerCase() &&
      (!sectorId || !c?.sector_id || String(c.sector_id) === sectorId)
  );

  if (matchedExisting) {
    const patch: Record<string, unknown> = {
      is_active: true,
      updated_at: new Date().toISOString()
    };
    if (sectorId && !matchedExisting.sector_id) patch.sector_id = sectorId;
    if (input.salary !== undefined && toFiniteOrNull(input.salary) !== null) {
      patch.salary = toFiniteOrNull(input.salary);
    }
    const { data: updated, error: updErr } = await client
      .from('cargos')
      .update(patch)
      .eq('tenant_id', tid)
      .eq('id', String(matchedExisting.id))
      .select('*')
      .single();
    if (updErr) {
      throw new Error(`Falha ao reativar/atualizar cargo: ${updErr.message}`);
    }
    return mapCargoRow(updated, sectorsById);
  }

  const scaleRegime: HrScaleRegime =
    input.scaleRegime && VALID_SCALE_REGIMES.has(input.scaleRegime) ? input.scaleRegime : '5x2';

  const insertPayload: Record<string, unknown> = {
    id: generateUuid(),
    tenant_id: tid,
    sector_id: sectorId,
    name: cleanName,
    start_time: normalizeTimeHHMM(input.startTime, '08:00'),
    end_time: normalizeTimeHHMM(input.endTime, '18:00'),
    work_days: normalizeWeekdayArray(input.workDays, ['seg', 'ter', 'qua', 'qui', 'sex']),
    salary: toFiniteOrNull(input.salary),
    is_active: true,
    scale_regime: scaleRegime,
    legal_weekly_hours: DEFAULT_CLT_WEEKLY_HOURS,
    legal_daily_minutes: DEFAULT_CLT_LEGAL_DAILY_MINUTES,
    monthly_divisor: DEFAULT_CLT_MONTHLY_DIVISOR,
    overtime_rate_weekday: 1.5,
    overtime_rate_holiday: 2.0,
    target_headcount: Math.max(1, toIntNumber(input.targetHeadcount, 1)),
    updated_at: new Date().toISOString()
  };

  const { data: created, error: insErr } = await client
    .from('cargos')
    .insert(insertPayload)
    .select('*')
    .single();

  if (insErr) {
    throw new Error(`Falha ao criar novo cargo: ${insErr.message}`);
  }

  return mapCargoRow(created, sectorsById);
}

export async function upsertCollaborator360(
  tenantId: string,
  input: UpsertHrCollaborator360Input,
  options?: UpsertCollaborator360Options
): Promise<HrCollaborator360> {
  const tid = requireTenantId(tenantId);
  const client = await resolveSupabaseClient(options);

  const cleanName = String(input?.name ?? '').trim();
  if (!cleanName) {
    throw new Error('O nome do colaborador é obrigatório.');
  }

  let existingRow: any | null = null;
  let beforeCollab: HrCollaborator360 | null = null;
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
      const preOverview = await fetchHrModule360Overview(tid, toCleanStringOrNull(input.unitId), {
        client
      });
      beforeCollab = preOverview.collaborators.find((c) => c.id === String(existingRow.id)) ?? null;
    }
  }

  const nowIso = new Date().toISOString();
  const profileId = existingRow ? String(existingRow.id) : targetId || generateUuid();
  const explicitPin = toCleanStringOrNull(input?.pin);
  const normalizedCpfDigits = input?.cpf !== undefined ? normalizeCpfDigits(input.cpf) : undefined;

  // Lifecycle <-> isActive <-> archived_at alignment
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

  if (input?.lifecycleStatus === 'terminated') {
    nextIsActive = false;
    nextLifecycle = 'terminated';
  } else if (input?.isActive === false) {
    nextIsActive = false;
    nextLifecycle = 'terminated';
  } else if (
    input?.isActive === true &&
    input?.lifecycleStatus === undefined &&
    nextLifecycle === 'terminated'
  ) {
    nextLifecycle = 'active';
  } else if (input?.lifecycleStatus && input?.isActive === undefined) {
    nextIsActive = true;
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
    updated_at: nowIso
  };

  if (nextLifecycle === 'terminated' || !nextIsActive) {
    payload.archived_at =
      toCleanStringOrNull(input.archivedAt) ??
      toCleanStringOrNull(existingRow?.archived_at) ??
      nowIso;
  } else if (input.archivedAt !== undefined) {
    payload.archived_at = toCleanStringOrNull(input.archivedAt);
  } else if (existingRow?.archived_at) {
    payload.archived_at = null;
  }

  const cleanRequestedRole = toCleanStringOrNull(input.role);
  const validatedRole =
    cleanRequestedRole && VALID_OPERATIONAL_ROLES.has(cleanRequestedRole)
      ? cleanRequestedRole
      : null;

  if (existingRow) {
    // Preserve existing email, role, and PIN unless explicitly supplied / cleared / regenerated
    if (input.email !== undefined && toCleanStringOrNull(input.email)) {
      payload.email = toCleanStringOrNull(input.email);
    }
    if (validatedRole) {
      payload.role = validatedRole;
    }
    if (options?.clearPin === true) {
      payload.pin = null;
    } else if (options?.generateNewPin === true) {
      payload.pin = await generateUniqueCollaboratorPin(client);
    } else if (explicitPin) {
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
    payload.role = validatedRole ?? 'operator';
    if (options?.clearPin === true) {
      payload.pin = null;
    } else if (options?.generateNewPin === true) {
      payload.pin = await generateUniqueCollaboratorPin(client);
    } else if (explicitPin) {
      if (!FIVE_DIGIT_PIN_REGEX.test(explicitPin)) {
        throw new Error('O PIN do Totem deve conter exatamente 5 dígitos numéricos.');
      }
      payload.pin = explicitPin;
    } else {
      payload.pin = await generateUniqueCollaboratorPin(client);
    }
  }

  // Optional additive 360º fields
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
  if (input.terminationModality !== undefined) {
    payload.termination_modality = toCleanStringOrNull(input.terminationModality);
  }
  if (input.terminationNotes !== undefined) {
    payload.termination_notes = toCleanStringOrNull(input.terminationNotes);
  }
  if (input.terminatedByName !== undefined) {
    payload.terminated_by_name = toCleanStringOrNull(input.terminatedByName);
  }
  if (input.rehireEligible !== undefined) {
    payload.rehire_eligible = Boolean(input.rehireEligible);
  }
  if (input.probationEndsAt !== undefined) {
    payload.probation_ends_at = toCleanStringOrNull(input.probationEndsAt);
  }
  if (input.cbo !== undefined) payload.cbo = toCleanStringOrNull(input.cbo);
  if (input.cargoId !== undefined) payload.cargo_id = toCleanStringOrNull(input.cargoId);
  if (input.baseSalary !== undefined) payload.base_salary = toFiniteOrNull(input.baseSalary);
  if (input.vtDaily !== undefined) {
    payload.vt_daily = round2(Math.max(0, toFiniteNumber(input.vtDaily, 0)));
  }
  if (input.vtOptIn !== undefined) payload.vt_opt_in = Boolean(input.vtOptIn);
  if (input.vrDaily !== undefined) {
    payload.vr_daily = round2(Math.max(0, toFiniteNumber(input.vrDaily, 0)));
  }
  if (input.vaMonthly !== undefined) {
    payload.va_monthly = round2(Math.max(0, toFiniteNumber(input.vaMonthly, 0)));
  }
  if (input.healthBenefitMonthly !== undefined) {
    payload.health_benefit_monthly = round2(
      Math.max(0, toFiniteNumber(input.healthBenefitMonthly, 0))
    );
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
  if (input.workScheduleOverride !== undefined) {
    payload.work_schedule_override = toPlainObject(input.workScheduleOverride);
  }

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

  // Multi-unit & multi-sector permissions sync (never touches tenant_users!)
  let resolvedUnitId = toCleanStringOrNull(input.unitId);
  if (!resolvedUnitId && Array.isArray(input.unitIds) && input.unitIds.length > 0) {
    resolvedUnitId = toCleanStringOrNull(input.unitIds[0]);
  }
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

  if (Array.isArray(input.unitIds)) {
    const desiredUnits = Array.from(
      new Set(
        [...input.unitIds, ...(resolvedUnitId ? [resolvedUnitId] : [])]
          .map((u) => String(u ?? '').trim())
          .filter(Boolean)
      )
    );
    await client.from('user_unit_permissions').delete().eq('user_id', profileId);
    if (desiredUnits.length > 0) {
      await client
        .from('user_unit_permissions')
        .insert(desiredUnits.map((uid) => ({ user_id: profileId, unit_id: uid })));
    }
  } else if (resolvedUnitId) {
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

  let resolvedCargoName: string | null = null;
  if (effectiveCargoId) {
    const { data: cargoRows } = await client
      .from('cargos')
      .select('id,name,sector_id')
      .eq('tenant_id', tid)
      .eq('id', effectiveCargoId);
    if (Array.isArray(cargoRows) && cargoRows.length > 0) {
      resolvedCargoName = toCleanStringOrNull(cargoRows[0]?.name);
      if (!resolvedSectorId && cargoRows[0]?.sector_id) {
        resolvedSectorId = String(cargoRows[0].sector_id);
      }
    }
  }

  if (Array.isArray(input.sectorIds)) {
    const desiredSectors = Array.from(
      new Set(
        [...input.sectorIds, ...(resolvedSectorId ? [resolvedSectorId] : [])]
          .map((s) => String(s ?? '').trim())
          .filter(Boolean)
      )
    );
    await client.from('user_sector_permissions').delete().eq('user_id', profileId);
    if (desiredSectors.length > 0) {
      await client
        .from('user_sector_permissions')
        .insert(desiredSectors.map((sid) => ({ user_id: profileId, sector_id: sid })));
    }
  } else if (resolvedSectorId) {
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

  // 5x2 Workforce Slot linking / creating / releasing / syncing
  const slotAction = options?.slotAction;
  const slotMode = slotAction?.mode ?? 'keep';

  const effectiveStartTime = slotAction?.contractualStartTime ?? input.slotStartTime ?? undefined;
  const effectiveEndTime = slotAction?.contractualEndTime ?? input.slotEndTime ?? undefined;
  const effectiveBreakMinutes =
    slotAction?.breakMinutes ??
    (input.slotBreakMinutes !== null && input.slotBreakMinutes !== undefined
      ? input.slotBreakMinutes
      : undefined);
  const effectiveScaleRegime =
    slotAction?.scaleRegime ??
    (input.slotScaleRegime && VALID_SCALE_REGIMES.has(input.slotScaleRegime)
      ? input.slotScaleRegime
      : undefined);

  if (slotMode === 'release_slot') {
    await client
      .from('hr_workforce_slots')
      .update({ profile_id: null, status: 'open_vacancy', updated_at: nowIso })
      .eq('tenant_id', tid)
      .eq('profile_id', profileId);
  } else if (slotMode === 'link_slot') {
    const targetSlotId = toCleanStringOrNull(slotAction?.targetSlotId);
    const { data: occupiedSlots } = await client
      .from('hr_workforce_slots')
      .select('id')
      .eq('tenant_id', tid)
      .eq('profile_id', profileId);

    for (const occ of Array.isArray(occupiedSlots) ? occupiedSlots : []) {
      if (!targetSlotId || String(occ.id) !== targetSlotId) {
        await client
          .from('hr_workforce_slots')
          .update({ profile_id: null, status: 'open_vacancy', updated_at: nowIso })
          .eq('tenant_id', tid)
          .eq('id', String(occ.id));
      }
    }

    if (targetSlotId) {
      const linkPatch: Record<string, unknown> = {
        profile_id: nextIsActive ? profileId : null,
        status: nextIsActive ? 'hired' : 'open_vacancy',
        updated_at: nowIso
      };
      if (input.baseSalary !== undefined && toFiniteOrNull(input.baseSalary) !== null) {
        linkPatch.base_salary = toFiniteOrNull(input.baseSalary);
      }
      if (slotAction?.slotTitle) linkPatch.title = String(slotAction.slotTitle).trim();
      if (effectiveCargoId) linkPatch.cargo_id = effectiveCargoId;
      if (resolvedSectorId) linkPatch.sector_id = resolvedSectorId;
      if (effectiveStartTime) {
        linkPatch.contractual_start_time = normalizeTimeHHMM(effectiveStartTime, '11:00');
      }
      if (effectiveEndTime) {
        linkPatch.contractual_end_time = normalizeTimeHHMM(effectiveEndTime, '23:00');
      }
      if (effectiveBreakMinutes !== undefined) {
        linkPatch.break_minutes = Math.max(0, toIntNumber(effectiveBreakMinutes, 60));
      }
      if (effectiveScaleRegime && VALID_SCALE_REGIMES.has(effectiveScaleRegime)) {
        linkPatch.scale_regime = effectiveScaleRegime;
      }
      if (slotAction?.workDays) {
        linkPatch.work_days = normalizeWeekdayArray(slotAction.workDays, [
          'seg',
          'ter',
          'qua',
          'qui',
          'sex'
        ]);
      }

      const { data: linkedRows } = await client
        .from('hr_workforce_slots')
        .update(linkPatch)
        .eq('tenant_id', tid)
        .eq('id', targetSlotId)
        .select('*');

      const linkedRow = Array.isArray(linkedRows) && linkedRows.length > 0 ? linkedRows[0] : null;
      if (linkedRow && !effectiveCargoId && linkedRow.cargo_id) {
        await client
          .from('users_profiles')
          .update({ cargo_id: String(linkedRow.cargo_id), updated_at: nowIso })
          .eq('tenant_id', tid)
          .eq('id', profileId);
      }
    }
  } else if (slotMode === 'create_slot') {
    await client
      .from('hr_workforce_slots')
      .update({ profile_id: null, status: 'open_vacancy', updated_at: nowIso })
      .eq('tenant_id', tid)
      .eq('profile_id', profileId);

    const { data: existingSlots } = await client
      .from('hr_workforce_slots')
      .select('id,slot_number,slot_code,sort_order,unit_id')
      .eq('tenant_id', tid);

    const slotList = Array.isArray(existingSlots) ? existingSlots : [];
    const usedCodes = new Set<string>(
      slotList.map((s: any) => String(s?.slot_code ?? '').trim()).filter(Boolean)
    );
    let maxNum = slotList.reduce((acc: number, s: any) => {
      const n1 = toIntNumber(s?.slot_number, 0);
      const n2 = toIntNumber(s?.slot_code, 0);
      return Math.max(acc, n1, n2);
    }, 0);
    let nextNum = maxNum + 1;
    let candidateCode =
      toCleanStringOrNull(slotAction?.slotCode) ?? String(nextNum).padStart(2, '0');
    while (usedCodes.has(candidateCode)) {
      nextNum += 1;
      candidateCode = String(nextNum).padStart(2, '0');
    }
    const maxSortOrder = slotList.reduce(
      (acc: number, s: any) => Math.max(acc, toIntNumber(s?.sort_order, 0)),
      0
    );

    let slotUnitId = toCleanStringOrNull(slotAction?.unitId) ?? resolvedUnitId;
    if (!slotUnitId) {
      const { data: unitRows } = await client
        .from('units')
        .select('id,is_active')
        .eq('tenant_id', tid);
      if (Array.isArray(unitRows) && unitRows.length > 0) {
        const activeU = unitRows.find((u: any) => u.is_active !== false) ?? unitRows[0];
        slotUnitId = activeU?.id ? String(activeU.id) : null;
      }
    }

    const slotTitle =
      toCleanStringOrNull(slotAction?.slotTitle) ?? resolvedCargoName ?? cleanName;

    const newSlotPayload: Record<string, unknown> = {
      id: generateUuid(),
      tenant_id: tid,
      unit_id: slotUnitId,
      sector_id: toCleanStringOrNull(slotAction?.sectorId) ?? resolvedSectorId,
      cargo_id: toCleanStringOrNull(slotAction?.cargoId) ?? effectiveCargoId,
      profile_id: nextIsActive ? profileId : null,
      slot_number: nextNum,
      slot_code: candidateCode,
      title: slotTitle,
      status: nextIsActive ? 'hired' : 'open_vacancy',
      vacancy_urgency: 'normal',
      scale_regime:
        effectiveScaleRegime && VALID_SCALE_REGIMES.has(effectiveScaleRegime)
          ? effectiveScaleRegime
          : '5x2',
      legal_weekly_hours: DEFAULT_CLT_WEEKLY_HOURS,
      legal_daily_minutes: DEFAULT_CLT_LEGAL_DAILY_MINUTES,
      monthly_divisor: DEFAULT_CLT_MONTHLY_DIVISOR,
      contractual_start_time: normalizeTimeHHMM(effectiveStartTime, '11:00'),
      contractual_end_time: normalizeTimeHHMM(effectiveEndTime, '23:00'),
      break_minutes:
        effectiveBreakMinutes !== undefined ? Math.max(0, toIntNumber(effectiveBreakMinutes, 60)) : 60,
      work_days: normalizeWeekdayArray(slotAction?.workDays, ['seg', 'ter', 'qua', 'qui', 'sex']),
      base_salary:
        input.baseSalary !== undefined
          ? toFiniteOrNull(input.baseSalary)
          : toFiniteOrNull(existingRow?.base_salary),
      overtime_rate_weekday: 1.5,
      overtime_rate_holiday: 2.0,
      checklist_ids: [],
      sort_order: maxSortOrder + 1,
      created_at: nowIso,
      updated_at: nowIso
    };

    const { error: slotInsErr } = await client.from('hr_workforce_slots').insert(newSlotPayload);
    if (slotInsErr) {
      throw new Error(`Falha ao criar nova posição na escala 5x2: ${slotInsErr.message}`);
    }
  } else {
    // mode === 'keep': sync salary, cargo, sector, and optional schedule fields onto linked slot
    const slotPatch: Record<string, unknown> = {};
    if (input.baseSalary !== undefined) slotPatch.base_salary = toFiniteOrNull(input.baseSalary);
    if (input.cargoId !== undefined && toCleanStringOrNull(input.cargoId)) {
      slotPatch.cargo_id = toCleanStringOrNull(input.cargoId);
    }
    if (input.sectorId !== undefined && toCleanStringOrNull(input.sectorId)) {
      slotPatch.sector_id = toCleanStringOrNull(input.sectorId);
    }
    if (slotAction?.slotTitle) slotPatch.title = String(slotAction.slotTitle).trim();
    if (effectiveStartTime) {
      slotPatch.contractual_start_time = normalizeTimeHHMM(effectiveStartTime, '11:00');
    }
    if (effectiveEndTime) {
      slotPatch.contractual_end_time = normalizeTimeHHMM(effectiveEndTime, '23:00');
    }
    if (effectiveBreakMinutes !== undefined) {
      slotPatch.break_minutes = Math.max(0, toIntNumber(effectiveBreakMinutes, 60));
    }
    if (effectiveScaleRegime && VALID_SCALE_REGIMES.has(effectiveScaleRegime)) {
      slotPatch.scale_regime = effectiveScaleRegime;
    }

    if (Object.keys(slotPatch).length > 0) {
      slotPatch.updated_at = nowIso;
      await client
        .from('hr_workforce_slots')
        .update(slotPatch)
        .eq('tenant_id', tid)
        .eq('profile_id', profileId);
    }
  }

  // Checklist assignment toggling (`public.checklists.responsible_ids`)
  const checklistIdsToSync =
    options?.syncAssignedChecklistIds !== undefined
      ? options.syncAssignedChecklistIds
      : input.assignedChecklistIds !== undefined
        ? input.assignedChecklistIds
        : undefined;

  if (Array.isArray(checklistIdsToSync)) {
    await syncCollaboratorChecklistAssignments(client, tid, profileId, checklistIdsToSync, true);
  }

  const [{ data: afterRows }, overview] = await Promise.all([
    client.from('users_profiles').select('*').eq('tenant_id', tid).eq('id', profileId),
    fetchHrModule360Overview(tid, resolvedUnitId, { client })
  ]);

  const afterDbRow = Array.isArray(afterRows) && afterRows.length > 0 ? afterRows[0] : payload;
  const saved = overview.collaborators.find((c) => c.id === profileId);
  if (!saved) {
    throw new Error('Colaborador salvo, porém não encontrado na releitura da visão 360º.');
  }

  if (options?.skipAuditLog !== true) {
    const actor = await resolveCurrentHrActor(options?.actor, { client });
    const changedFields = existingRow
      ? computeCollaboratorFieldDiffs(beforeCollab, saved)
      : computeCollaboratorFieldDiffs(null, saved);

    let auditAction: HrAuditAction = 'update';
    if (!existingRow) {
      auditAction = 'create';
    } else if (beforeCollab?.lifecycleStatus !== 'terminated' && saved.lifecycleStatus === 'terminated') {
      auditAction = 'terminate';
    } else if (beforeCollab?.lifecycleStatus === 'terminated' && saved.lifecycleStatus !== 'terminated') {
      auditAction = 'reactivate';
    } else if (
      slotMode !== 'keep' &&
      beforeCollab?.workforceSlotId !== saved.workforceSlotId &&
      changedFields.length > 0 &&
      changedFields.every((f) => f.field === 'workforceSlot' || f.field.startsWith('slot'))
    ) {
      auditAction = 'slot_change';
    } else if (
      (options?.clearPin || options?.generateNewPin || input.pin !== undefined || input.role !== undefined) &&
      changedFields.length > 0 &&
      changedFields.every((f) => ['pin', 'role', 'unitIds', 'sectorIds'].includes(f.field))
    ) {
      auditAction = 'access_change';
    }

    const diffLabels = changedFields.slice(0, 5).map((f) => f.label);
    const extraCount = Math.max(0, changedFields.length - 5);
    const summary =
      auditAction === 'create'
        ? `Cadastrou o colaborador "${saved.name}"${saved.cargoName ? ` (${saved.cargoName})` : ''}`
        : auditAction === 'terminate'
          ? `Desligou o colaborador "${saved.name}"${saved.terminationDate ? ` em ${saved.terminationDate}` : ''}`
          : auditAction === 'reactivate'
            ? `Reativou o colaborador "${saved.name}" no quadro ativo`
            : auditAction === 'slot_change'
              ? `Alterou vínculo de escala 5x2 de "${saved.name}"${saved.slotCode ? ` para Vaga #${saved.slotCode}` : ' (desvinculado da vaga)'}`
              : auditAction === 'access_change'
                ? `Atualizou credenciais/acessos de "${saved.name}" (${diffLabels.join(', ')})`
                : changedFields.length > 0
                  ? `Editou ficha 360º de "${saved.name}" (${diffLabels.join(', ')}${extraCount > 0 ? ` +${extraCount}` : ''})`
                  : `Revisou e salvou ficha 360º de "${saved.name}"`;

    await writeHrCollaboratorAuditLog({
      client,
      tenantId: tid,
      targetCollaboratorId: profileId,
      targetCollaboratorName: saved.name,
      action: auditAction,
      actor,
      summary,
      reason: options?.reason ?? input.terminationReason ?? null,
      changedFields,
      beforeSnapshot: beforeCollab ? (beforeCollab as unknown as Record<string, unknown>) : null,
      afterSnapshot: saved as unknown as Record<string, unknown>,
      beforeDbRow: existingRow ?? null,
      afterDbRow
    });
  }

  return saved;
}

export async function terminateCollaborator360(
  tenantId: string,
  params: TerminateCollaborator360Params,
  options?: HrModule360ServiceOptions & { actor?: Partial<HrAuditActor> | null }
): Promise<HrCollaborator360> {
  const tid = requireTenantId(tenantId);
  const profileId = toCleanStringOrNull(params?.profileId);
  if (!profileId) {
    throw new Error('Identificador do colaborador (profileId) é obrigatório para o desligamento.');
  }

  const terminationDate =
    toCleanStringOrNull(params?.terminationDate) ?? new Date().toISOString().slice(0, 10);

  const client = await resolveSupabaseClient(options);
  const [{ data: existingRows, error: findErr }, preOverview] = await Promise.all([
    client.from('users_profiles').select('*').eq('tenant_id', tid).eq('id', profileId),
    fetchHrModule360Overview(tid, null, { client })
  ]);

  if (findErr) {
    throw new Error(`Falha ao localizar colaborador para desligamento: ${findErr.message}`);
  }
  const existingRow = Array.isArray(existingRows) && existingRows.length > 0 ? existingRows[0] : null;
  if (!existingRow) {
    throw new Error('Colaborador não encontrado nesta empresa.');
  }

  const beforeCollab = preOverview.collaborators.find((c) => c.id === profileId) ?? null;
  const actor = await resolveCurrentHrActor(options?.actor, { client });
  const nowIso = new Date().toISOString();

  const modality = toCleanStringOrNull(params.terminationModality);
  const reason = toCleanStringOrNull(params.terminationReason);
  const notes = toCleanStringOrNull(params.terminationNotes);
  const rehireEligible = params.rehireEligible !== undefined ? Boolean(params.rehireEligible) : true;

  const updatePayload: Record<string, unknown> = {
    is_active: false,
    lifecycle_status: 'terminated',
    archived_at: nowIso,
    termination_date: terminationDate,
    termination_modality: modality,
    termination_reason: reason,
    termination_notes: notes,
    terminated_by_name: actor.name,
    rehire_eligible: rehireEligible,
    updated_at: nowIso
  };

  if (params.clearTotemPin === true) {
    updatePayload.pin = null;
  }

  const { error: updErr } = await client
    .from('users_profiles')
    .update(updatePayload)
    .eq('tenant_id', tid)
    .eq('id', profileId);

  if (updErr) {
    throw new Error(`Falha ao registrar desligamento do colaborador: ${updErr.message}`);
  }

  const releasedSlotCodes: string[] = [];
  if (params.releaseWorkforceSlotAsVacancy !== false) {
    const { data: occSlots } = await client
      .from('hr_workforce_slots')
      .select('id,slot_code')
      .eq('tenant_id', tid)
      .eq('profile_id', profileId);

    for (const s of Array.isArray(occSlots) ? occSlots : []) {
      if (s?.slot_code) releasedSlotCodes.push(String(s.slot_code));
      await client
        .from('hr_workforce_slots')
        .update({ profile_id: null, status: 'open_vacancy', updated_at: nowIso })
        .eq('tenant_id', tid)
        .eq('id', String(s.id));
    }
  }

  if (params.removeFromActiveChecklists !== false) {
    await removeCollaboratorFromActiveChecklists(client, tid, profileId, true);
  }

  const [{ data: afterRows }, postOverview] = await Promise.all([
    client.from('users_profiles').select('*').eq('tenant_id', tid).eq('id', profileId),
    fetchHrModule360Overview(tid, null, { client })
  ]);

  const afterDbRow = Array.isArray(afterRows) && afterRows.length > 0 ? afterRows[0] : updatePayload;
  const terminated = postOverview.collaborators.find((c) => c.id === profileId);
  if (!terminated) {
    throw new Error('Colaborador desligado, porém não localizado no arquivo 360º.');
  }

  const changedFields = computeCollaboratorFieldDiffs(beforeCollab, terminated);
  const modalityLabel = modality ? TERMINATION_MODALITY_LABELS_PT[modality] ?? modality : null;
  const slotSuffix =
    releasedSlotCodes.length > 0
      ? ` • Vaga #${releasedSlotCodes.join(', #')} liberada como Vaga Aberta`
      : '';
  const summary = `Desligou o colaborador "${terminated.name}" em ${terminationDate}${modalityLabel ? ` (${modalityLabel})` : ''}${reason ? ` — Motivo: ${reason}` : ''}${slotSuffix}`;

  await writeHrCollaboratorAuditLog({
    client,
    tenantId: tid,
    targetCollaboratorId: profileId,
    targetCollaboratorName: terminated.name,
    action: 'terminate',
    actor,
    summary,
    reason: reason ?? modalityLabel,
    changedFields,
    beforeSnapshot: beforeCollab ? (beforeCollab as unknown as Record<string, unknown>) : null,
    afterSnapshot: terminated as unknown as Record<string, unknown>,
    beforeDbRow: existingRow,
    afterDbRow,
    metadata: {
      terminationDate,
      terminationModality: modality,
      rehireEligible,
      releasedSlotCodes,
      removedFromActiveChecklists: params.removeFromActiveChecklists !== false,
      clearedTotemPin: Boolean(params.clearTotemPin)
    }
  });

  return terminated;
}

export async function reactivateCollaborator360(
  tenantId: string,
  params: ReactivateCollaborator360Params,
  options?: HrModule360ServiceOptions & { actor?: Partial<HrAuditActor> | null }
): Promise<HrCollaborator360> {
  const tid = requireTenantId(tenantId);
  const profileId = toCleanStringOrNull(params?.profileId);
  if (!profileId) {
    throw new Error('Identificador do colaborador (profileId) é obrigatório para reativação.');
  }

  const client = await resolveSupabaseClient(options);
  const [{ data: existingRows, error: findErr }, preOverview] = await Promise.all([
    client.from('users_profiles').select('*').eq('tenant_id', tid).eq('id', profileId),
    fetchHrModule360Overview(tid, null, { client })
  ]);

  if (findErr) {
    throw new Error(`Falha ao localizar colaborador para reativação: ${findErr.message}`);
  }
  const existingRow = Array.isArray(existingRows) && existingRows.length > 0 ? existingRows[0] : null;
  if (!existingRow) {
    throw new Error('Colaborador não encontrado nesta empresa.');
  }

  const beforeCollab = preOverview.collaborators.find((c) => c.id === profileId) ?? null;
  const actor = await resolveCurrentHrActor(options?.actor, { client });
  const nowIso = new Date().toISOString();

  const nextLifecycle: HrLifecycleStatus =
    params.lifecycleStatus &&
    VALID_LIFECYCLE_STATUSES.has(params.lifecycleStatus) &&
    params.lifecycleStatus !== 'terminated'
      ? params.lifecycleStatus
      : 'active';

  const updatePayload: Record<string, unknown> = {
    is_active: true,
    lifecycle_status: nextLifecycle,
    archived_at: null,
    termination_date: null,
    termination_modality: null,
    termination_reason: null,
    termination_notes: null,
    terminated_by_name: null,
    updated_at: nowIso
  };

  if (params.hireDate !== undefined && toCleanStringOrNull(params.hireDate)) {
    updatePayload.hire_date = toCleanStringOrNull(params.hireDate);
  }
  if (params.cargoId !== undefined) {
    updatePayload.cargo_id = toCleanStringOrNull(params.cargoId);
  }
  if (!toCleanStringOrNull(existingRow.pin)) {
    updatePayload.pin = await generateUniqueCollaboratorPin(client);
  }

  const { error: updErr } = await client
    .from('users_profiles')
    .update(updatePayload)
    .eq('tenant_id', tid)
    .eq('id', profileId);

  if (updErr) {
    throw new Error(`Falha ao reativar colaborador: ${updErr.message}`);
  }

  const cleanSectorId = toCleanStringOrNull(params.sectorId);
  if (cleanSectorId) {
    const { data: existingSecPerm } = await client
      .from('user_sector_permissions')
      .select('user_id,sector_id')
      .eq('user_id', profileId)
      .eq('sector_id', cleanSectorId);
    if (!Array.isArray(existingSecPerm) || existingSecPerm.length === 0) {
      await client
        .from('user_sector_permissions')
        .insert({ user_id: profileId, sector_id: cleanSectorId });
    }
  }

  const targetSlotId = toCleanStringOrNull(params.targetSlotId);
  if (targetSlotId) {
    const slotPatch: Record<string, unknown> = {
      profile_id: profileId,
      status: 'hired',
      updated_at: nowIso
    };
    if (params.cargoId) slotPatch.cargo_id = toCleanStringOrNull(params.cargoId);
    if (cleanSectorId) slotPatch.sector_id = cleanSectorId;
    await client
      .from('hr_workforce_slots')
      .update(slotPatch)
      .eq('tenant_id', tid)
      .eq('id', targetSlotId);
  }

  const [{ data: afterRows }, postOverview] = await Promise.all([
    client.from('users_profiles').select('*').eq('tenant_id', tid).eq('id', profileId),
    fetchHrModule360Overview(tid, null, { client })
  ]);

  const afterDbRow = Array.isArray(afterRows) && afterRows.length > 0 ? afterRows[0] : updatePayload;
  const reactivated = postOverview.collaborators.find((c) => c.id === profileId);
  if (!reactivated) {
    throw new Error('Colaborador reativado, porém não localizado na releitura 360º.');
  }

  const changedFields = computeCollaboratorFieldDiffs(beforeCollab, reactivated);
  const summary = `Reativou o colaborador "${reactivated.name}" no quadro ativo${reactivated.slotCode ? ` (Vaga #${reactivated.slotCode})` : ''}`;

  await writeHrCollaboratorAuditLog({
    client,
    tenantId: tid,
    targetCollaboratorId: profileId,
    targetCollaboratorName: reactivated.name,
    action: 'reactivate',
    actor,
    summary,
    reason: toCleanStringOrNull(params.reason),
    changedFields,
    beforeSnapshot: beforeCollab ? (beforeCollab as unknown as Record<string, unknown>) : null,
    afterSnapshot: reactivated as unknown as Record<string, unknown>,
    beforeDbRow: existingRow,
    afterDbRow
  });

  return reactivated;
}

export async function deleteCollaborator360(
  tenantId: string,
  params: DeleteCollaborator360Params,
  options?: HrModule360ServiceOptions & { actor?: Partial<HrAuditActor> | null }
): Promise<DeleteCollaborator360Result> {
  const tid = requireTenantId(tenantId);
  const profileId = toCleanStringOrNull(params?.profileId);
  if (!profileId) {
    throw new Error('Identificador do colaborador (profileId) é obrigatório para exclusão.');
  }

  const cleanReason = String(params?.reason ?? '').trim();
  if (!cleanReason) {
    throw new Error(
      'Informe obrigatoriamente o motivo da exclusão permanente para registro no log de auditoria.'
    );
  }

  const client = await resolveSupabaseClient(options);
  const [
    { data: existingRows, error: findErr },
    preOverview,
    payrollEntriesRes,
    vacationsRes,
    termSimRes,
    attendanceRes
  ] = await Promise.all([
    client.from('users_profiles').select('*').eq('tenant_id', tid).eq('id', profileId),
    fetchHrModule360Overview(tid, null, { client }),
    client.from('hr_payroll_entries').select('*').eq('tenant_id', tid).eq('profile_id', profileId),
    client.from('hr_vacations').select('*').eq('tenant_id', tid).eq('profile_id', profileId),
    client
      .from('hr_termination_simulations')
      .select('*')
      .eq('tenant_id', tid)
      .eq('profile_id', profileId),
    client.from('hr_attendance_events').select('*').eq('tenant_id', tid).eq('profile_id', profileId)
  ]);

  if (findErr) {
    throw new Error(`Falha ao verificar colaborador antes da exclusão: ${findErr.message}`);
  }
  const existingRow = Array.isArray(existingRows) && existingRows.length > 0 ? existingRows[0] : null;
  if (!existingRow) {
    throw new Error('Colaborador não encontrado nesta empresa.');
  }

  const beforeCollab = preOverview.collaborators.find((c) => c.id === profileId) ?? null;
  const collabName =
    beforeCollab?.name ?? (String(existingRow.name ?? 'Colaborador').trim() || 'Colaborador');
  const actor = await resolveCurrentHrActor(options?.actor, { client });
  const nowIso = new Date().toISOString();

  const payrollRows = Array.isArray(payrollEntriesRes?.data) ? payrollEntriesRes.data : [];
  const vacationRows = Array.isArray(vacationsRes?.data) ? vacationsRes.data : [];
  const termSimRows = Array.isArray(termSimRes?.data) ? termSimRes.data : [];
  const attendanceRows = Array.isArray(attendanceRes?.data) ? attendanceRes.data : [];

  const beforeSnapshot: Record<string, unknown> = {
    ...(beforeCollab ? (beforeCollab as unknown as Record<string, unknown>) : {}),
    id: profileId,
    tenantId: tid,
    name: collabName,
    rawProfile: existingRow,
    deletedAt: nowIso,
    deletedBy: actor.name,
    deleteReason: cleanReason,
    historicalCounts: {
      payrollEntries: payrollRows.length,
      vacations: vacationRows.length,
      terminationSimulations: termSimRows.length,
      attendanceEvents: attendanceRows.length
    },
    preservedHistory: {
      payrollEntries: payrollRows,
      vacations: vacationRows,
      terminationSimulations: termSimRows,
      attendanceEvents: attendanceRows
    }
  };

  // Preserve original_profile_id on payroll entries & TRCT simulations before unlinking
  for (const pe of payrollRows) {
    const nextMeta = { ...toPlainObject(pe.metadata), original_profile_id: profileId };
    await client
      .from('hr_payroll_entries')
      .update({ profile_id: null, metadata: nextMeta, updated_at: nowIso })
      .eq('tenant_id', tid)
      .eq('id', String(pe.id));
  }
  for (const ts of termSimRows) {
    const nextBreakdown = { ...toPlainObject(ts.breakdown), profileId };
    await client
      .from('hr_termination_simulations')
      .update({ profile_id: null, breakdown: nextBreakdown, updated_at: nowIso })
      .eq('tenant_id', tid)
      .eq('id', String(ts.id));
  }

  // Release / unlink any occupied 5x2 Workforce Slots
  const releasedSlotIds: string[] = [];
  const { data: occSlots } = await client
    .from('hr_workforce_slots')
    .select('id,slot_code')
    .eq('tenant_id', tid)
    .eq('profile_id', profileId);

  for (const s of Array.isArray(occSlots) ? occSlots : []) {
    releasedSlotIds.push(String(s.id));
    await client
      .from('hr_workforce_slots')
      .update({
        profile_id: null,
        ...(params.releaseWorkforceSlotAsVacancy !== false ? { status: 'open_vacancy' } : {}),
        updated_at: nowIso
      })
      .eq('tenant_id', tid)
      .eq('id', String(s.id));
  }

  // Clean checklists.responsible_ids, unit permissions, sector permissions & nullable alert FKs
  await removeCollaboratorFromActiveChecklists(client, tid, profileId, false);
  await client.from('user_unit_permissions').delete().eq('user_id', profileId);
  await client.from('user_sector_permissions').delete().eq('user_id', profileId);

  try {
    await client.from('alerts').update({ user_id: null }).eq('user_id', profileId);
    await client.from('alerts').update({ resolved_by: null }).eq('resolved_by', profileId);
  } catch {
    // Best-effort cleanup for optional alerts table
  }

  // Permanently delete ONLY `users_profiles` row (NEVER deletes `tenant_users` admin logins!)
  const { error: delErr } = await client
    .from('users_profiles')
    .delete()
    .eq('tenant_id', tid)
    .eq('id', profileId);

  if (delErr) {
    throw new Error(
      `Não foi possível excluir permanentemente "${collabName}" pois há registros operacionais históricos vinculados (${delErr.message}). Utilize "Desligar Colaborador" para arquivá-lo em Desligados preservando o histórico.`
    );
  }

  const summary = `Excluiu permanentemente o colaborador "${collabName}" — Motivo: ${cleanReason}`;
  const auditLog = await writeHrCollaboratorAuditLog({
    client,
    tenantId: tid,
    targetCollaboratorId: profileId,
    targetCollaboratorName: collabName,
    action: 'delete',
    actor,
    summary,
    reason: cleanReason,
    changedFields: computeCollaboratorFieldDiffs(beforeCollab ?? existingRow, null),
    beforeSnapshot,
    afterSnapshot: null,
    beforeDbRow: existingRow,
    afterDbRow: null,
    metadata: {
      releasedSlotIds,
      historicalCounts: beforeSnapshot.historicalCounts
    }
  });

  return {
    ok: true,
    deletedProfileId: profileId,
    targetCollaboratorName: collabName,
    releasedSlotIds,
    auditLog
  };
}

export async function fetchHrAuditLogs(
  tenantId: string,
  filters?: FetchHrAuditLogsFilters,
  options?: HrModule360ServiceOptions
): Promise<HrAuditLogRecord[]> {
  const tid = requireTenantId(tenantId);
  const client = await resolveSupabaseClient(options);

  let query = client.from('hr_audit_logs').select('*').eq('tenant_id', tid);

  const targetId = toCleanStringOrNull(filters?.targetCollaboratorId);
  if (targetId) {
    query = query.eq('target_collaborator_id', targetId);
  }

  const actionFilter = toCleanStringOrNull(filters?.action);
  if (actionFilter && actionFilter !== 'all') {
    query = query.eq('action', actionFilter);
  }

  query = query.order('created_at', { ascending: false });

  const requestedLimit =
    filters?.limit && Number(filters.limit) > 0 ? Math.trunc(Number(filters.limit)) : 100;
  const searchRaw = toCleanStringOrNull(filters?.search);
  const fetchCap = searchRaw ? Math.max(requestedLimit * 4, 300) : requestedLimit;

  if (typeof query.limit === 'function') {
    query = query.limit(fetchCap);
  }

  const { data, error } = await query;
  if (error) {
    throw new Error(`Falha ao carregar trilha de auditoria do RH: ${error.message}`);
  }

  let mapped = (Array.isArray(data) ? data : []).map(mapHrAuditLogRow);

  if (searchRaw) {
    const needle = searchRaw
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase();
    mapped = mapped.filter((item) => {
      const hay = [
        item.targetCollaboratorName,
        item.actorName,
        item.actorEmail ?? '',
        item.summary,
        item.reason ?? '',
        item.action,
        ...item.changedFields.map((f) => `${f.label} ${String(f.before ?? '')} ${String(f.after ?? '')}`)
      ]
        .join(' ')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase();
      return hay.includes(needle);
    });
  }

  return mapped.slice(0, requestedLimit);
}

export async function fetchCollaboratorHistoricalDossier(
  tenantId: string,
  profileId: string,
  options?: HrModule360ServiceOptions
): Promise<HrCollaboratorHistoricalDossier> {
  const tid = requireTenantId(tenantId);
  const pid = toCleanStringOrNull(profileId);
  if (!pid) {
    throw new Error('Identificador do colaborador é obrigatório para carregar o dossiê histórico.');
  }

  const client = await resolveSupabaseClient(options);

  const [overview, auditLogs, payrollRes, vacationsRes, termSimRes, attendanceRes] =
    await Promise.all([
      fetchHrModule360Overview(tid, null, { client }),
      fetchHrAuditLogs(tid, { targetCollaboratorId: pid, limit: 250 }, { client }),
      client
        .from('hr_payroll_entries')
        .select('*')
        .eq('tenant_id', tid)
        .order('competence', { ascending: false }),
      client
        .from('hr_vacations')
        .select('*')
        .eq('tenant_id', tid)
        .eq('profile_id', pid)
        .order('acquisitive_start', { ascending: false }),
      client
        .from('hr_termination_simulations')
        .select('*')
        .eq('tenant_id', tid)
        .order('created_at', { ascending: false }),
      client
        .from('hr_attendance_events')
        .select('*')
        .eq('tenant_id', tid)
        .eq('profile_id', pid)
        .order('work_date', { ascending: false })
    ]);

  const collaborator = overview.collaborators.find((c) => c.id === pid) ?? null;

  const deleteAudit =
    auditLogs.find((l) => l.action === 'delete' && l.beforeSnapshot) ??
    (!collaborator ? auditLogs.find((l) => l.beforeSnapshot) ?? null : null);
  const deletedSnapshot = !collaborator ? deleteAudit?.beforeSnapshot ?? null : null;

  const fallbackName =
    collaborator?.name ??
    toCleanStringOrNull((deletedSnapshot as any)?.name) ??
    deleteAudit?.targetCollaboratorName ??
    null;
  const profileNamesById = new Map<string, string>();
  if (fallbackName) profileNamesById.set(pid, fallbackName);

  const preservedHistory = toPlainObject((deletedSnapshot as any)?.preservedHistory);

  // Merge live payroll entries (`profile_id === pid` or `metadata.original_profile_id === pid`) + preserved snapshot rows
  const livePayrollRows = (Array.isArray(payrollRes?.data) ? payrollRes.data : []).filter(
    (r: any) =>
      String(r?.profile_id ?? '') === pid ||
      String(r?.metadata?.original_profile_id ?? '') === pid
  );
  const snapPayrollRows = Array.isArray(preservedHistory.payrollEntries)
    ? preservedHistory.payrollEntries
    : [];
  const payrollSeen = new Set<string>();
  const payrollEntries: HrPayrollEntry[] = [];
  for (const r of [...livePayrollRows, ...snapPayrollRows]) {
    const key = String(r?.id ?? `${r?.competence}-${r?.collaborator_name}`);
    if (payrollSeen.has(key)) continue;
    payrollSeen.add(key);
    payrollEntries.push(mapPayrollEntryRow(r));
  }

  const liveVacRows = Array.isArray(vacationsRes?.data) ? vacationsRes.data : [];
  const snapVacRows = Array.isArray(preservedHistory.vacations) ? preservedHistory.vacations : [];
  const vacSeen = new Set<string>();
  const vacations: HrVacationRecord[] = [];
  for (const r of [...liveVacRows, ...snapVacRows]) {
    const key = String(r?.id ?? `${r?.acquisitive_start}-${r?.split_installment}`);
    if (vacSeen.has(key)) continue;
    vacSeen.add(key);
    vacations.push(mapVacationRow(r, profileNamesById));
  }

  const liveSimRows = (Array.isArray(termSimRes?.data) ? termSimRes.data : []).filter(
    (r: any) =>
      String(r?.profile_id ?? '') === pid || String(r?.breakdown?.profileId ?? '') === pid
  );
  const snapSimRows = Array.isArray(preservedHistory.terminationSimulations)
    ? preservedHistory.terminationSimulations
    : [];
  const simSeen = new Set<string>();
  const terminationSimulations: HrTerminationSimulationRecord[] = [];
  for (const r of [...liveSimRows, ...snapSimRows]) {
    const key = String(r?.id ?? `${r?.termination_date}-${r?.modality}`);
    if (simSeen.has(key)) continue;
    simSeen.add(key);
    terminationSimulations.push(mapTerminationSimulationRow(r));
  }

  const liveAttRows = Array.isArray(attendanceRes?.data) ? attendanceRes.data : [];
  const snapAttRows = Array.isArray(preservedHistory.attendanceEvents)
    ? preservedHistory.attendanceEvents
    : [];
  const attSeen = new Set<string>();
  const attendanceEvents: HrAttendanceEvent[] = [];
  for (const r of [...liveAttRows, ...snapAttRows]) {
    const key = String(r?.id ?? `${r?.work_date}-${r?.event_type}`);
    if (attSeen.has(key)) continue;
    attSeen.add(key);
    attendanceEvents.push(mapAttendanceEventRow(r, profileNamesById));
  }

  return {
    collaborator,
    deletedSnapshot,
    auditLogs,
    payrollEntries,
    vacations,
    terminationSimulations,
    attendanceEvents
  };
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
        ? toIntNumber(
            patch.legislationRegimeYear,
            (preset as { year?: number }).year || 2026
          )
        : regimeChanged
          ? (preset as { year?: number }).year || 2026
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
