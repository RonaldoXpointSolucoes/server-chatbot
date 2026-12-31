/**
 * Multi-Tenant RBAC, Google OAuth Session Resolution & Security Audit Service (`rbacService.ts`).
 *
 * Security & Architecture Guarantees:
 * 1. Strict Multi-Tenant Isolation: Every tenant-scoped query enforces `.eq('tenant_id', tenantId)`
 *    at the PostgREST layer AND `filterTenantScopedUsers` / tenant ID verification in memory.
 * 2. Zero Secret Leakage: Raw `password`, `encrypted_password`, `evolution_api_key`, and
 *    `global_api_key` values are stripped before returning `tenant_users` rows or writing audit logs.
 * 3. Zero Privilege Escalation: `authenticateWithVerifiedGoogle` strictly resolves active
 *    memberships/ownerships and NEVER falls back to `allComps[0]`.
 * 4. Browser + Node ESM Testable: Supports both Vite (`masterSupabase`) and Node (`node --test`).
 */

import type {
  PartialRbacPermissionsMatrix,
  PresetRbacTemplateId,
  RbacBadgeColor,
  RbacPermissionsMatrix,
  RbacProfile,
  ResolvedRbacContext,
  SystemRbacProfileId,
  TenantUserAuditDiffResult,
  TenantUserAuditFieldChange
} from '../types/rbac';

import {
  ALL_BUILT_IN_RBAC_PROFILES,
  DEFAULT_AGENT_PERMISSIONS,
  FULL_ADMIN_PERMISSIONS,
  SYSTEM_RBAC_PROFILES_BY_ID,
  cloneProfilePermissions,
  computeTenantUserAuditDiff,
  createCustomRbacProfile,
  describeRouteActivityPtBr,
  extractUserRbacBinding,
  filterTenantScopedUsers,
  isMasterPlatformAdmin,
  mapLegacyRoleToSystemProfileId,
  normalizePermissionsMatrix,
  normalizeRoutePathname,
  resolveDefaultLandingPath,
  resolveEffectivePermissions,
  resolveEffectiveRbacContext,
  resolveRbacProfileById
} from '../utils/rbacEngine.mjs';

export type {
  PartialRbacPermissionsMatrix,
  PresetRbacTemplateId,
  RbacBadgeColor,
  RbacPermissionsMatrix,
  RbacProfile,
  ResolvedRbacContext,
  SystemRbacProfileId,
  TenantUserAuditDiffResult,
  TenantUserAuditFieldChange
};

// ============================================================================
// Constants & System Profile UUID <-> Slug Mapping
// ============================================================================

export const RBAC_UPDATED_EVENT = 'xpoint-rbac-updated';
export const RBAC_SESSION_STORAGE_KEY = 'current_user_rbac_session';

export const SYSTEM_RBAC_PROFILE_UUIDS: Readonly<Record<PresetRbacTemplateId, string>> = Object.freeze({
  system_admin: '00000000-0000-4000-a000-000000000001',
  system_manager: '00000000-0000-4000-a000-000000000002',
  system_finance_hr: '00000000-0000-4000-a000-000000000003',
  system_agent: '00000000-0000-4000-a000-000000000004',
  supervisor_atendimento: '00000000-0000-4000-a000-000000000005'
});

export const SYSTEM_RBAC_UUID_TO_SLUG: Readonly<Record<string, PresetRbacTemplateId>> = Object.freeze({
  '00000000-0000-4000-a000-000000000001': 'system_admin',
  '00000000-0000-4000-a000-000000000002': 'system_manager',
  '00000000-0000-4000-a000-000000000003': 'system_finance_hr',
  '00000000-0000-4000-a000-000000000004': 'system_agent',
  '00000000-0000-4000-a000-000000000005': 'supervisor_atendimento'
});

const SYSTEM_PROFILE_SORT_ORDER: Readonly<Record<string, number>> = Object.freeze({
  system_admin: 1,
  system_manager: 2,
  system_finance_hr: 3,
  system_agent: 4,
  supervisor_atendimento: 5
});

const BADGE_COLOR_TO_HEX: Readonly<Record<RbacBadgeColor, string>> = Object.freeze({
  emerald: '#10b981',
  blue: '#3b82f6',
  amber: '#f59e0b',
  slate: '#64748b',
  indigo: '#6366f1',
  purple: '#a855f7',
  rose: '#f43f5e',
  cyan: '#06b6d4'
});

const HEX_TO_BADGE_COLOR: Readonly<Record<string, RbacBadgeColor>> = Object.freeze({
  '#10b981': 'emerald',
  '#3b82f6': 'blue',
  '#f59e0b': 'amber',
  '#64748b': 'slate',
  '#6366f1': 'indigo',
  '#a855f7': 'purple',
  '#f43f5e': 'rose',
  '#06b6d4': 'cyan'
});

const VALID_BADGE_COLORS = new Set<RbacBadgeColor>([
  'emerald',
  'blue',
  'amber',
  'slate',
  'indigo',
  'purple',
  'rose',
  'cyan'
]);

const SENSITIVE_HEARTBEAT_ROUTE_PREFIXES = [
  '/rh/folha',
  '/rh/provisoes',
  '/conferencia-caixa',
  '/settings/agents',
  '/settings/logs'
] as const;

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const SECRET_SNAPSHOT_KEYS = new Set([
  'password',
  'encrypted_password',
  'evolution_api_key',
  'global_api_key',
  'service_role_key'
]);

const NODE_MASTER_FALLBACK_SERVICE_KEY =
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Inl6YnhzeGFiem5jZHp1eHZscHB0Iiwicm9sZSI6InNlcnZpY2Vfcm9sZSIsImlhdCI6MTc3NTIyMDcwMywiZXhwIjoyMDkwNzk2NzAzfQ.rU4sjTTwrIu1YrF-bkHKN9vvfBUGr2cIWppepT1uY0k';

// ============================================================================
// Public DTOs & Interfaces
// ============================================================================

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface RbacServiceOptions {
  /** Optional Supabase client override (used for DI / deterministic unit tests) */
  client?: any;
  /** Optional explicit user context override when running outside browser storage */
  currentUserEmail?: string | null;
  currentTenantUserId?: string | null;
  currentUserRole?: string | null;
  currentUserName?: string | null;
  keepLogged?: boolean;
}

export type SecurityAuditEventCategory =
  | 'auth'
  | 'session'
  | 'user_lifecycle'
  | 'rbac_profile'
  | 'permission_change'
  | 'workspace_switch'
  | 'sensitive_access'
  | 'operation_undo';

export type SecurityAuditSeverity = 'info' | 'warning' | 'critical';

export interface RbacAuditActorInput {
  tenantUserId?: string | null;
  name?: string | null;
  email?: string | null;
  role?: string | null;
  profileName?: string | null;
  routePath?: string | null;
  userAgent?: string | null;
}

export interface ActiveRbacSession {
  tenantId: string | null;
  tenantUserId: string | null;
  userEmail: string | null;
  userName: string | null;
  googleEmail: string | null;
  rbacProfileId: string;
  rbacProfileUuid: string | null;
  rbacProfileName: string;
  rbacBadgeColor: RbacBadgeColor;
  isSystemProfile: boolean;
  isMasterAdmin: boolean;
  isCompanyOwner: boolean;
  legacyRoleNormalized: 'admin' | 'agent';
  permissions: RbacPermissionsMatrix;
  updatedAt: string;
}

export interface PersistActiveRbacSessionParams {
  tenantId?: string | null;
  tenantUserId?: string | null;
  userEmail?: string | null;
  userName?: string | null;
  googleEmail?: string | null;
  rbacProfileId?: string | null;
  rbacProfileUuid?: string | null;
  rbacProfileName?: string | null;
  rbacBadgeColor?: RbacBadgeColor | string | null;
  isSystemProfile?: boolean;
  isMasterAdmin?: boolean;
  isCompanyOwner?: boolean;
  legacyRole?: string | null;
  permissions?: RbacPermissionsMatrix | PartialRbacPermissionsMatrix | null;
  keepLogged?: boolean;
}

export interface RefreshedUserRbacContext extends ResolvedRbacContext {
  tenantId: string;
  tenantUserId: string | null;
  userEmail: string | null;
  userName: string | null;
  googleEmail: string | null;
  isActive: boolean;
}

export interface TenantRbacProfile extends RbacProfile {
  /** Exact UUID primary key in `public.rbac_profiles` */
  dbId: string;
  slug: string;
  color: string;
  icon: string;
  baseLegacyRole: 'admin' | 'company_admin' | 'manager' | 'agent' | 'operator';
  isActive: boolean;
  assignedUsersCount: number;
}

export interface CreateTenantCustomProfileInput {
  name: string;
  description?: string | null;
  badgeColor?: RbacBadgeColor;
  color?: string | null;
  icon?: string | null;
  baseProfileId?: string | null;
  permissions?: PartialRbacPermissionsMatrix | Record<string, unknown> | null;
}

export interface UpdateTenantCustomProfilePatch {
  name?: string;
  description?: string | null;
  badgeColor?: RbacBadgeColor;
  color?: string | null;
  icon?: string | null;
  permissions?: PartialRbacPermissionsMatrix | Record<string, unknown> | null;
}

export interface TenantRbacUserRecord {
  id: string;
  tenantId: string;
  tenant_id: string;
  userId: string;
  user_id: string;
  email: string;
  fullName: string;
  full_name: string;
  role: string;
  rbacProfileId: string;
  rbac_profile_id: string;
  rbacProfileUuid: string | null;
  rbacProfileName: string;
  rbacBadgeColor: RbacBadgeColor;
  rbacProfile: TenantRbacProfile | null;
  customPermissionsOverride: PartialRbacPermissionsMatrix;
  custom_permissions_override: PartialRbacPermissionsMatrix;
  effectivePermissions: RbacPermissionsMatrix;
  isActive: boolean;
  is_active: boolean;
  deactivatedAt: string | null;
  deactivatedReason: string | null;
  hasPassword: boolean;
  authMethods: string[];
  googleEmail: string | null;
  google_email: string | null;
  googleSub: string | null;
  googleAvatarUrl: string | null;
  googleLinkedAt: string | null;
  isGoogleLinked: boolean;
  allowedInstances: string[];
  allowed_instances: string[];
  allowedCompanies: string[];
  allowed_companies: string[];
  signature: string | null;
  useSignature: boolean;
  use_signature: boolean;
  collaboratorProfileId: string | null;
  collaborator_profile_id: string | null;
  collaboratorName: string | null;
  collaboratorIsActive: boolean | null;
  lastLoginAt: string | null;
  last_login_at: string | null;
  lastLoginMethod: string | null;
  loginCount: number;
  lastActiveAt: string | null;
  last_active_at: string | null;
  lastActiveRoute: string | null;
  last_active_route: string | null;
  lastActiveActivityPtBr: string | null;
  lastUserAgent: string | null;
  isOnlineNow: boolean;
  createdAt: string | null;
  updatedAt: string | null;
}

export interface CreateTenantRbacUserInput {
  email: string;
  fullName: string;
  password?: string | null;
  role?: string | null;
  rbacProfileId?: string | null;
  customPermissionsOverride?: PartialRbacPermissionsMatrix | null;
  allowedInstances?: string[] | null;
  allowedCompanies?: string[] | null;
  signature?: string | null;
  useSignature?: boolean;
  collaboratorProfileId?: string | null;
  googleEmail?: string | null;
  isActive?: boolean;
  instanceLabelsById?: Record<string, string> | null;
  companyLabelsById?: Record<string, string> | null;
}

export interface UpdateTenantRbacUserPatch {
  email?: string;
  fullName?: string;
  /** Only updated when a non-empty trimmed password string is explicitly passed */
  password?: string | null;
  role?: string | null;
  rbacProfileId?: string | null;
  customPermissionsOverride?: PartialRbacPermissionsMatrix | null;
  allowedInstances?: string[] | null;
  allowedCompanies?: string[] | null;
  signature?: string | null;
  useSignature?: boolean;
  collaboratorProfileId?: string | null;
  isActive?: boolean;
  instanceLabelsById?: Record<string, string> | null;
  companyLabelsById?: Record<string, string> | null;
}

export interface VerifiedGoogleIdentityInput {
  email: string;
  googleSub?: string | null;
  avatarUrl?: string | null;
  fullName?: string | null;
}

export interface AuthenticateWithVerifiedGoogleInput extends VerifiedGoogleIdentityInput {
  targetTenantId?: string | null;
  routePath?: string | null;
  userAgent?: string | null;
  persistSession?: boolean;
  keepLogged?: boolean;
}

export interface AuthorizedCompanySummary {
  id: string;
  name: string;
  tradeName: string | null;
  status: string;
  evolutionApiInstance: string | null;
  economicGroupId: string | null;
}

export interface GoogleAuthResolutionResult {
  authorized: boolean;
  code?: 'UNAUTHENTICATED' | 'EMAIL_NOT_AUTHORIZED' | 'USER_INACTIVE' | 'COMPANY_SUSPENDED';
  error?: string;
  activeTenantId: string | null;
  company: Record<string, unknown> | null;
  authorizedCompanies: AuthorizedCompanySummary[];
  tenantUser: Record<string, unknown> | null;
  rbacProfile: TenantRbacProfile | null;
  rbacContext: ResolvedRbacContext | null;
  permissions: RbacPermissionsMatrix | null;
  effectiveRole: 'admin' | 'agent' | string | null;
  userName: string | null;
  userEmail: string;
  googleEmail: string;
  allowedCompanies: string[];
  allowedInstances: string[];
  isCompanyOwner: boolean;
  isMasterAdmin: boolean;
  defaultLandingPath: string;
}

export interface LogSecurityAuditEventInput {
  eventCategory: SecurityAuditEventCategory;
  eventAction: string;
  summaryPtBr: string;
  severity?: SecurityAuditSeverity;
  actor?: RbacAuditActorInput | null;
  targetEntityType?: string;
  targetEntityId?: string | null;
  targetLabel?: string | null;
  changedFields?: TenantUserAuditFieldChange[] | Array<Record<string, unknown>>;
  beforeSnapshot?: Record<string, unknown> | null;
  afterSnapshot?: Record<string, unknown> | null;
  authMethod?: string | null;
  routePath?: string | null;
  userAgent?: string | null;
  metadata?: Record<string, unknown> | null;
  mirrorToOperationLogs?: boolean;
  operationAction?: 'INSERT' | 'UPDATE' | 'DELETE';
  operationTable?: string;
}

export interface TenantSecurityAuditLogRecord {
  id: string;
  tenantId: string;
  eventCategory: SecurityAuditEventCategory;
  eventAction: string;
  severity: SecurityAuditSeverity;
  actorTenantUserId: string | null;
  actorAuthUserId: string | null;
  actorName: string;
  actorEmail: string | null;
  actorRole: string | null;
  actorProfileName: string | null;
  targetEntityType: string;
  targetEntityId: string | null;
  targetLabel: string | null;
  summaryPtBr: string;
  changedFields: Array<Record<string, unknown>>;
  beforeSnapshot: Record<string, unknown> | null;
  afterSnapshot: Record<string, unknown> | null;
  authMethod: string | null;
  routePath: string | null;
  routeActivityPtBr: string | null;
  ipAddress: string | null;
  userAgent: string | null;
  operationLogId: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface FetchTenantSecurityAuditLogsFilters {
  eventCategory?: SecurityAuditEventCategory | 'all' | null;
  eventAction?: string | null;
  severity?: SecurityAuditSeverity | 'all' | null;
  actorEmail?: string | null;
  targetEntityId?: string | null;
  search?: string | null;
  since?: string | null;
  until?: string | null;
  limit?: number;
}

// ============================================================================
// Client Resolution & In-Memory Fallback Storage (Browser + Node Test Safe)
// ============================================================================

let cachedDefaultClient: any = null;
let overrideDefaultClient: any = null;

const nodeFallbackLocalStore = new Map<string, string>();
const nodeFallbackSessionStore = new Map<string, string>();

const nodeLocalStorageAdapter: StorageLike = {
  getItem: (k) => (nodeFallbackLocalStore.has(k) ? nodeFallbackLocalStore.get(k)! : null),
  setItem: (k, v) => {
    nodeFallbackLocalStore.set(k, String(v));
  },
  removeItem: (k) => {
    nodeFallbackLocalStore.delete(k);
  }
};

const nodeSessionStorageAdapter: StorageLike = {
  getItem: (k) => (nodeFallbackSessionStore.has(k) ? nodeFallbackSessionStore.get(k)! : null),
  setItem: (k, v) => {
    nodeFallbackSessionStore.set(k, String(v));
  },
  removeItem: (k) => {
    nodeFallbackSessionStore.delete(k);
  }
};

function getLocalStore(): StorageLike {
  if (typeof window !== 'undefined' && window.localStorage) {
    return window.localStorage;
  }
  return nodeLocalStorageAdapter;
}

function getSessionStore(): StorageLike {
  if (typeof window !== 'undefined' && window.sessionStorage) {
    return window.sessionStorage;
  }
  return nodeSessionStorageAdapter;
}

function readAnyStorageItem(key: string): string | null {
  const local = getLocalStore();
  const session = getSessionStore();
  return local.getItem(key) ?? session.getItem(key) ?? null;
}

export function setRbacSupabaseClient(client: any | null): void {
  overrideDefaultClient = client;
}

async function resolveSupabaseClient(options?: RbacServiceOptions): Promise<any> {
  if (options?.client) return options.client;
  if (overrideDefaultClient) return overrideDefaultClient;
  if (cachedDefaultClient) return cachedDefaultClient;

  const metaEnv = (import.meta as unknown as { env?: Record<string, unknown> })?.env;
  if (typeof window !== 'undefined' || typeof metaEnv?.VITE_SUPABASE_URL === 'string') {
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
    throw new Error('Credenciais do Supabase ausentes para inicializar rbacService.');
  }

  const { createClient } = await import('@supabase/supabase-js');
  cachedDefaultClient = createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false }
  });
  return cachedDefaultClient;
}

// ============================================================================
// Pure Utility & Sanitization Helpers
// ============================================================================

function requireTenantId(tenantId: unknown): string {
  const clean = String(tenantId ?? '').trim();
  if (!clean || clean === 'undefined' || clean === 'null') {
    throw new Error('Identificador da empresa (tenant_id) é obrigatório para operações de RBAC e Segurança.');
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

function normalizeEmail(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.trim().toLowerCase();
}

function isValidUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_REGEX.test(value.trim());
}

/**
 * Redacts password and API keys from any object snapshot before persisting or exposing to UI.
 */
export function redactSecuritySnapshotJs(
  raw: Record<string, unknown> | null | undefined
): Record<string, unknown> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  const clean: Record<string, unknown> = {};
  let hadNonEmptyPassword = false;

  for (const [key, val] of Object.entries(raw)) {
    if (key === 'password') {
      if (typeof val === 'string' && val.trim().length > 0) {
        hadNonEmptyPassword = true;
      }
      continue;
    }
    if (SECRET_SNAPSHOT_KEYS.has(key)) {
      continue;
    }
    clean[key] = val;
  }

  if (hadNonEmptyPassword) {
    clean.has_password = true;
  }

  return clean;
}

/**
 * Normalizes a built-in profile UUID (`00000000-0000-4000-a000-000000000001..5`) to its canonical
 * slug (`system_admin`, etc.), while preserving custom UUIDs/slugs as-is.
 */
export function normalizeRbacProfileIdentifier(idOrUuidOrSlug?: string | null): string | null {
  if (typeof idOrUuidOrSlug !== 'string') return null;
  const trimmed = idOrUuidOrSlug.trim();
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase();
  if (SYSTEM_RBAC_UUID_TO_SLUG[lower]) {
    return SYSTEM_RBAC_UUID_TO_SLUG[lower];
  }
  if (lower in SYSTEM_RBAC_PROFILE_UUIDS) {
    return lower;
  }
  return trimmed;
}

/**
 * Resolves a canonical built-in profile slug (`system_admin`, etc.) to its Postgres UUID primary key,
 * or returns `idOrSlug` directly if it is already a UUID.
 */
export function toSystemRbacProfileUuid(idOrSlug?: string | null): string | null {
  if (typeof idOrSlug !== 'string') return null;
  const trimmed = idOrSlug.trim();
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase() as PresetRbacTemplateId;
  if (SYSTEM_RBAC_PROFILE_UUIDS[lower]) {
    return SYSTEM_RBAC_PROFILE_UUIDS[lower];
  }
  if (SYSTEM_RBAC_UUID_TO_SLUG[lower]) {
    return lower;
  }
  if (isValidUuid(trimmed)) {
    return trimmed;
  }
  return null;
}

function isBuiltInSystemOrTemplateId(idOrSlug?: string | null): boolean {
  if (typeof idOrSlug !== 'string') return false;
  const lower = idOrSlug.trim().toLowerCase();
  return Boolean(SYSTEM_RBAC_UUID_TO_SLUG[lower] || (lower in SYSTEM_RBAC_PROFILE_UUIDS));
}

function resolveBadgeColor(badgeColor?: string | null, hexColor?: string | null): RbacBadgeColor {
  if (badgeColor && VALID_BADGE_COLORS.has(badgeColor as RbacBadgeColor)) {
    return badgeColor as RbacBadgeColor;
  }
  if (typeof hexColor === 'string') {
    const mapped = HEX_TO_BADGE_COLOR[hexColor.trim().toLowerCase()];
    if (mapped) return mapped;
  }
  return 'indigo';
}

function inferBaseLegacyRoleFromPermissions(
  permissions: RbacPermissionsMatrix,
  explicitRole?: string | null
): 'admin' | 'company_admin' | 'manager' | 'agent' | 'operator' {
  if (typeof explicitRole === 'string') {
    const norm = explicitRole.trim().toLowerCase();
    if (
      norm === 'admin' ||
      norm === 'company_admin' ||
      norm === 'manager' ||
      norm === 'agent' ||
      norm === 'operator'
    ) {
      return norm;
    }
  }
  if (permissions.users_rbac?.delete_manage && permissions.cash_bi?.delete_manage && permissions.hr?.export_sensitive) {
    return 'company_admin';
  }
  if (permissions.users_rbac?.create_edit || permissions.hr?.create_edit || permissions.checklists?.delete_manage) {
    return 'manager';
  }
  return 'agent';
}

function normalizeStringList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (item === null || item === undefined) continue;
    const str = String(item).trim();
    if (str && !seen.has(str)) {
      seen.add(str);
      out.push(str);
    }
  }
  return out;
}

function slugifyCustomProfile(name: string): string {
  const base = name
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 36);
  const suffix = Math.random().toString(36).slice(2, 7);
  return `custom_${base || 'perfil'}_${suffix}`;
}

function mapDbProfileRowToTenantProfile(
  row: Record<string, any>,
  assignedUsersCount = 0
): TenantRbacProfile {
  const rawDbId = String(row.id || '').trim();
  const slug = String(row.slug || '').trim() || rawDbId;
  const canonicalBuiltInSlug =
    SYSTEM_RBAC_UUID_TO_SLUG[rawDbId.toLowerCase()] ||
    (slug.toLowerCase() in SYSTEM_RBAC_PROFILE_UUIDS
      ? (slug.toLowerCase() as PresetRbacTemplateId)
      : null);

  const builtInMeta = canonicalBuiltInSlug
    ? ALL_BUILT_IN_RBAC_PROFILES.find((p) => p.id === canonicalBuiltInSlug) || null
    : null;

  const isTemplate = Boolean(row.is_template ?? builtInMeta?.isTemplate);
  const isSystem = Boolean(
    canonicalBuiltInSlug
      ? canonicalBuiltInSlug !== 'supervisor_atendimento'
      : Boolean(row.is_system) && !isTemplate
  );
  const badgeColor = builtInMeta
    ? builtInMeta.badgeColor
    : resolveBadgeColor(row.badge_color ?? row.badgeColor, row.color);
  const hexColor =
    typeof row.color === 'string' && row.color.trim()
      ? row.color.trim()
      : BADGE_COLOR_TO_HEX[badgeColor];

  const permissions = normalizePermissionsMatrix(
    row.permissions,
    builtInMeta ? builtInMeta.permissions : DEFAULT_AGENT_PERMISSIONS
  );

  return {
    id: canonicalBuiltInSlug || rawDbId,
    dbId: rawDbId || (canonicalBuiltInSlug ? SYSTEM_RBAC_PROFILE_UUIDS[canonicalBuiltInSlug] : ''),
    slug,
    name: String(row.name || builtInMeta?.name || 'Perfil Personalizado').trim(),
    description: String(row.description ?? builtInMeta?.description ?? '').trim(),
    badgeColor,
    color: hexColor,
    icon: String(row.icon || 'shield').trim(),
    baseLegacyRole: inferBaseLegacyRoleFromPermissions(permissions, row.base_legacy_role),
    isSystem,
    isTemplate,
    isActive: row.is_active !== false,
    tenantId: row.tenant_id ? String(row.tenant_id).trim() : null,
    basedOnProfileId: row.based_on_profile_id ? String(row.based_on_profile_id) : builtInMeta?.basedOnProfileId ?? null,
    permissions,
    assignedUsersCount,
    createdAt: row.created_at ? String(row.created_at) : null,
    updatedAt: row.updated_at ? String(row.updated_at) : null,
    createdBy: row.created_by_email || row.created_by_name || null
  };
}

function mapDbTenantUserRowToRecord(
  row: Record<string, any>,
  profilesByKey: Map<string, TenantRbacProfile>,
  collaboratorsById: Map<string, { id: string; name: string; is_active?: boolean }>,
  nowMs = Date.now()
): TenantRbacUserRecord {
  const tenantId = String(row.tenant_id || '').trim();
  const rawDbProfileUuid =
    typeof row.rbac_profile_id === 'string' && row.rbac_profile_id.trim()
      ? row.rbac_profile_id.trim()
      : null;

  const matchedProfile =
    (rawDbProfileUuid
      ? profilesByKey.get(rawDbProfileUuid.toLowerCase()) ||
        profilesByKey.get(String(normalizeRbacProfileIdentifier(rawDbProfileUuid) || '').toLowerCase())
      : null) ||
    profilesByKey.get(mapLegacyRoleToSystemProfileId(row.role)) ||
    null;

  const canonicalProfileId =
    matchedProfile?.id ||
    normalizeRbacProfileIdentifier(rawDbProfileUuid) ||
    mapLegacyRoleToSystemProfileId(row.role);

  const customOverridesRaw =
    row.custom_permissions_override &&
    typeof row.custom_permissions_override === 'object' &&
    !Array.isArray(row.custom_permissions_override)
      ? (row.custom_permissions_override as PartialRbacPermissionsMatrix)
      : {};

  const hasCustomOverrides = Object.keys(customOverridesRaw).length > 0;
  const isActive = extractUserRbacBinding(row).isActive;
  const isMaster = isMasterPlatformAdmin(row.email || row.google_email, row.role);

  const effectivePermissions = !isActive
    ? normalizePermissionsMatrix({})
    : resolveEffectivePermissions({
        legacyRole: row.role,
        rbacProfile: matchedProfile || canonicalProfileId,
        rbacProfileId: canonicalProfileId,
        customOverrides: hasCustomOverrides ? customOverridesRaw : null,
        isMasterAdmin: isMaster
      });

  const hasPassword =
    row.has_password === true ||
    Boolean(typeof row.password === 'string' && row.password.trim().length > 0);
  const googleEmail =
    typeof row.google_email === 'string' && row.google_email.trim()
      ? row.google_email.trim().toLowerCase()
      : typeof row.settings?.google_email === 'string' && row.settings.google_email.trim()
        ? row.settings.google_email.trim().toLowerCase()
        : null;

  const computedMethods: string[] = [];
  if (hasPassword) computedMethods.push('password');
  if (googleEmail) computedMethods.push('google');
  const authMethods =
    Array.isArray(row.auth_methods) && row.auth_methods.length > 0
      ? normalizeStringList(row.auth_methods)
      : computedMethods;

  const allowedInstances = normalizeStringList(row.allowed_instances);
  const rawAllowedCompanies = normalizeStringList(row.allowed_companies);
  const allowedCompanies =
    rawAllowedCompanies.length > 0 ? rawAllowedCompanies : tenantId ? [tenantId] : [];

  const lastActiveAt = row.last_active_at ? String(row.last_active_at) : null;
  const lastActiveMs = lastActiveAt ? Date.parse(lastActiveAt) : NaN;
  const isOnlineNow =
    isActive && Number.isFinite(lastActiveMs) && nowMs - lastActiveMs <= 5 * 60 * 1000;

  const lastActiveRoute =
    typeof row.last_active_route === 'string' && row.last_active_route.trim()
      ? row.last_active_route.trim()
      : null;

  const collaboratorId =
    typeof row.collaborator_profile_id === 'string' && row.collaborator_profile_id.trim()
      ? row.collaborator_profile_id.trim()
      : null;
  const collab = collaboratorId ? collaboratorsById.get(collaboratorId) || null : null;

  const email = normalizeEmail(row.email);
  const fullName = String(row.full_name || row.name || email || 'Usuário').trim();

  return {
    id: String(row.id || '').trim(),
    tenantId,
    tenant_id: tenantId,
    userId: String(row.user_id || '').trim(),
    user_id: String(row.user_id || '').trim(),
    email,
    fullName,
    full_name: fullName,
    role: String(row.role || 'agent').trim(),
    rbacProfileId: canonicalProfileId,
    rbac_profile_id: canonicalProfileId,
    rbacProfileUuid: matchedProfile?.dbId || rawDbProfileUuid,
    rbacProfileName: matchedProfile?.name || 'Atendente / Operador',
    rbacBadgeColor: matchedProfile?.badgeColor || 'slate',
    rbacProfile: matchedProfile,
    customPermissionsOverride: customOverridesRaw,
    custom_permissions_override: customOverridesRaw,
    effectivePermissions,
    isActive,
    is_active: isActive,
    deactivatedAt: row.deactivated_at ? String(row.deactivated_at) : null,
    deactivatedReason: row.deactivated_reason ? String(row.deactivated_reason) : null,
    hasPassword,
    authMethods,
    googleEmail,
    google_email: googleEmail,
    googleSub: row.google_sub ? String(row.google_sub) : null,
    googleAvatarUrl: row.google_avatar_url ? String(row.google_avatar_url) : null,
    googleLinkedAt: row.google_linked_at ? String(row.google_linked_at) : null,
    isGoogleLinked: Boolean(googleEmail),
    allowedInstances,
    allowed_instances: allowedInstances,
    allowedCompanies,
    allowed_companies: allowedCompanies,
    signature: row.signature !== undefined && row.signature !== null ? String(row.signature) : null,
    useSignature: Boolean(row.use_signature),
    use_signature: Boolean(row.use_signature),
    collaboratorProfileId: collaboratorId,
    collaborator_profile_id: collaboratorId,
    collaboratorName: collab ? collab.name : null,
    collaboratorIsActive: collab ? collab.is_active !== false : null,
    lastLoginAt: row.last_login_at ? String(row.last_login_at) : null,
    last_login_at: row.last_login_at ? String(row.last_login_at) : null,
    lastLoginMethod: row.last_login_method ? String(row.last_login_method) : null,
    loginCount: Number.isFinite(Number(row.login_count)) ? Number(row.login_count) : 0,
    lastActiveAt,
    last_active_at: lastActiveAt,
    lastActiveRoute,
    last_active_route: lastActiveRoute,
    lastActiveActivityPtBr: lastActiveRoute ? describeRouteActivityPtBr(lastActiveRoute) : null,
    lastUserAgent: row.last_user_agent ? String(row.last_user_agent) : null,
    isOnlineNow,
    createdAt: row.created_at ? String(row.created_at) : null,
    updatedAt: row.updated_at ? String(row.updated_at) : null
  };
}

function dispatchRbacUpdatedEvent(detail: ActiveRbacSession | null): void {
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    try {
      window.dispatchEvent(new CustomEvent(RBAC_UPDATED_EVENT, { detail }));
    } catch {
      // ignore environments without CustomEvent constructor
    }
  }
}

export function resolveCurrentRbacActor(
  explicitActor?: RbacAuditActorInput | null,
  options?: RbacServiceOptions
): Required<RbacAuditActorInput> {
  const activeSession = readActiveRbacSession();
  const email =
    normalizeEmail(explicitActor?.email) ||
    normalizeEmail(options?.currentUserEmail) ||
    normalizeEmail(activeSession?.userEmail) ||
    normalizeEmail(readAnyStorageItem('current_user_email')) ||
    null;

  const name =
    (typeof explicitActor?.name === 'string' && explicitActor.name.trim()) ||
    (typeof options?.currentUserName === 'string' && options.currentUserName.trim()) ||
    activeSession?.userName ||
    readAnyStorageItem('current_user_name') ||
    email ||
    'Sistema';

  const role =
    (typeof explicitActor?.role === 'string' && explicitActor.role.trim()) ||
    (typeof options?.currentUserRole === 'string' && options.currentUserRole.trim()) ||
    activeSession?.legacyRoleNormalized ||
    readAnyStorageItem('current_user_role') ||
    null;

  const rawTenantUserId =
    explicitActor?.tenantUserId ||
    options?.currentTenantUserId ||
    activeSession?.tenantUserId ||
    readAnyStorageItem('current_user_id') ||
    null;

  const tenantUserId = isValidUuid(rawTenantUserId) ? rawTenantUserId.trim() : null;

  const profileName =
    (typeof explicitActor?.profileName === 'string' && explicitActor.profileName.trim()) ||
    activeSession?.rbacProfileName ||
    null;

  const routePath =
    (typeof explicitActor?.routePath === 'string' && explicitActor.routePath.trim()) ||
    (typeof window !== 'undefined' ? window.location?.pathname || null : null);

  const userAgent =
    (typeof explicitActor?.userAgent === 'string' && explicitActor.userAgent.trim()) ||
    (typeof navigator !== 'undefined' ? navigator.userAgent || null : null);

  return {
    tenantUserId,
    name,
    email,
    role,
    profileName,
    routePath,
    userAgent
  };
}

// ============================================================================
// 1. Active Session RBAC Persistence Helpers
// ============================================================================

/**
 * Persists the active user's effective RBAC profile, permissions matrix, and flags
 * into storage (`localStorage` or `sessionStorage` matching `keep_logged`) and dispatches
 * `'xpoint-rbac-updated'` so `MainSidebar`, `ProtectedRoute`, and open views react live.
 */
export function persistActiveRbacSession(params: PersistActiveRbacSessionParams): ActiveRbacSession {
  const local = getLocalStore();
  const sessionStore = getSessionStore();

  const keepLogged =
    typeof params.keepLogged === 'boolean'
      ? params.keepLogged
      : local.getItem('keep_logged') === 'true' ||
        (local.getItem('current_tenant_id') !== null && sessionStore.getItem('current_tenant_id') === null);

  const userEmail =
    normalizeEmail(params.userEmail) || normalizeEmail(readAnyStorageItem('current_user_email')) || null;
  const legacyRole =
    params.legacyRole ?? readAnyStorageItem('current_user_role') ?? 'agent';

  const isMasterAdmin =
    typeof params.isMasterAdmin === 'boolean'
      ? params.isMasterAdmin
      : isMasterPlatformAdmin(userEmail, legacyRole);
  const isCompanyOwner = Boolean(params.isCompanyOwner);

  const canonicalProfileId =
    normalizeRbacProfileIdentifier(params.rbacProfileId) ||
    (isMasterAdmin || isCompanyOwner ? 'system_admin' : mapLegacyRoleToSystemProfileId(legacyRole));

  const builtInProfile = resolveRbacProfileById(canonicalProfileId);

  const permissions =
    isMasterAdmin || isCompanyOwner
      ? cloneProfilePermissions(FULL_ADMIN_PERMISSIONS)
      : params.permissions
        ? normalizePermissionsMatrix(params.permissions)
        : builtInProfile
          ? cloneProfilePermissions(builtInProfile.permissions)
          : resolveEffectivePermissions({
              legacyRole,
              rbacProfileId: canonicalProfileId,
              isMasterAdmin,
              isCompanyOwner
            });

  const resolvedCtx = resolveEffectiveRbacContext({
    legacyRole,
    rbacProfile: {
      id: canonicalProfileId,
      name: params.rbacProfileName || builtInProfile?.name || 'Perfil Personalizado',
      description: builtInProfile?.description || '',
      badgeColor: resolveBadgeColor(
        typeof params.rbacBadgeColor === 'string' ? params.rbacBadgeColor : builtInProfile?.badgeColor
      ),
      isSystem: Boolean(SYSTEM_RBAC_PROFILES_BY_ID[canonicalProfileId as SystemRbacProfileId]),
      permissions
    },
    isMasterAdmin,
    isCompanyOwner
  });

  const sessionPayload: ActiveRbacSession = {
    tenantId: params.tenantId ?? readAnyStorageItem('current_tenant_id') ?? null,
    tenantUserId: params.tenantUserId ?? readAnyStorageItem('current_user_id') ?? null,
    userEmail,
    userName: params.userName ?? readAnyStorageItem('current_user_name') ?? null,
    googleEmail: normalizeEmail(params.googleEmail) || null,
    rbacProfileId: canonicalProfileId,
    rbacProfileUuid:
      params.rbacProfileUuid ?? toSystemRbacProfileUuid(canonicalProfileId) ?? null,
    rbacProfileName: params.rbacProfileName || resolvedCtx.profileName,
    rbacBadgeColor: resolveBadgeColor(
      typeof params.rbacBadgeColor === 'string' ? params.rbacBadgeColor : resolvedCtx.badgeColor
    ),
    isSystemProfile:
      typeof params.isSystemProfile === 'boolean'
        ? params.isSystemProfile
        : resolvedCtx.isSystemProfile,
    isMasterAdmin,
    isCompanyOwner,
    legacyRoleNormalized: resolvedCtx.legacyRoleNormalized,
    permissions: resolvedCtx.permissions,
    updatedAt: new Date().toISOString()
  };

  const serialized = JSON.stringify(sessionPayload);
  const targetStore = keepLogged ? local : sessionStore;
  const otherStore = keepLogged ? sessionStore : local;

  targetStore.setItem(RBAC_SESSION_STORAGE_KEY, serialized);
  otherStore.removeItem(RBAC_SESSION_STORAGE_KEY);

  dispatchRbacUpdatedEvent(sessionPayload);
  return sessionPayload;
}

/**
 * Reads the active user's RBAC session from storage.
 * If no explicit RBAC session payload was persisted yet (e.g. legacy tab), synthesizes a
 * 100% backward-compatible session from `current_user_role` and `current_user_email`.
 */
export function readActiveRbacSession(): ActiveRbacSession | null {
  const raw = readAnyStorageItem(RBAC_SESSION_STORAGE_KEY);
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as Partial<ActiveRbacSession>;
      if (parsed && typeof parsed === 'object' && parsed.permissions) {
        const userEmail = normalizeEmail(parsed.userEmail) || normalizeEmail(readAnyStorageItem('current_user_email')) || null;
        const isMasterAdmin =
          Boolean(parsed.isMasterAdmin) ||
          isMasterPlatformAdmin(userEmail, readAnyStorageItem('current_user_role'));
        const isCompanyOwner = Boolean(parsed.isCompanyOwner);
        const permissions =
          isMasterAdmin || isCompanyOwner
            ? cloneProfilePermissions(FULL_ADMIN_PERMISSIONS)
            : normalizePermissionsMatrix(parsed.permissions);
        const profileId =
          normalizeRbacProfileIdentifier(parsed.rbacProfileId) || 'system_agent';

        return {
          tenantId: parsed.tenantId ?? readAnyStorageItem('current_tenant_id') ?? null,
          tenantUserId: parsed.tenantUserId ?? readAnyStorageItem('current_user_id') ?? null,
          userEmail,
          userName: parsed.userName ?? readAnyStorageItem('current_user_name') ?? null,
          googleEmail: normalizeEmail(parsed.googleEmail) || null,
          rbacProfileId: profileId,
          rbacProfileUuid: parsed.rbacProfileUuid ?? toSystemRbacProfileUuid(profileId),
          rbacProfileName: String(parsed.rbacProfileName || 'Perfil de Acesso'),
          rbacBadgeColor: resolveBadgeColor(parsed.rbacBadgeColor),
          isSystemProfile: Boolean(
            parsed.isSystemProfile ?? SYSTEM_RBAC_PROFILES_BY_ID[profileId as SystemRbacProfileId]
          ),
          isMasterAdmin,
          isCompanyOwner,
          legacyRoleNormalized:
            parsed.legacyRoleNormalized === 'admin' || isMasterAdmin || isCompanyOwner
              ? 'admin'
              : 'agent',
          permissions,
          updatedAt: String(parsed.updatedAt || new Date().toISOString())
        };
      }
    } catch {
      // fall through to legacy synthesis
    }
  }

  const legacyTenantId = readAnyStorageItem('current_tenant_id');
  const legacyEmail = normalizeEmail(readAnyStorageItem('current_user_email')) || null;
  const legacyRole = readAnyStorageItem('current_user_role');

  if (!legacyTenantId && !legacyEmail && !legacyRole) {
    return null;
  }

  const isMasterAdmin = isMasterPlatformAdmin(legacyEmail, legacyRole);
  const ctx = resolveEffectiveRbacContext({
    legacyRole,
    isMasterAdmin
  });

  return {
    tenantId: legacyTenantId,
    tenantUserId: readAnyStorageItem('current_user_id'),
    userEmail: legacyEmail,
    userName: readAnyStorageItem('current_user_name'),
    googleEmail: null,
    rbacProfileId: ctx.profileId,
    rbacProfileUuid: toSystemRbacProfileUuid(ctx.profileId),
    rbacProfileName: ctx.profileName,
    rbacBadgeColor: ctx.badgeColor,
    isSystemProfile: ctx.isSystemProfile,
    isMasterAdmin: ctx.isMasterAdmin,
    isCompanyOwner: ctx.isCompanyOwner,
    legacyRoleNormalized: ctx.legacyRoleNormalized,
    permissions: ctx.permissions,
    updatedAt: new Date().toISOString()
  };
}

/**
 * Clears the persisted RBAC session from both `localStorage` and `sessionStorage`
 * and dispatches `'xpoint-rbac-updated'` with `detail: null`.
 */
export function clearActiveRbacSession(): void {
  getLocalStore().removeItem(RBAC_SESSION_STORAGE_KEY);
  getSessionStore().removeItem(RBAC_SESSION_STORAGE_KEY);
  dispatchRbacUpdatedEvent(null);
}

/**
 * Hydrates and persists the active RBAC session directly from `check_login` RPC output.
 */
export function persistLoginRbacFromCheckLogin(
  checkLoginResult: Record<string, any>,
  activeTenantId: string,
  options?: { keepLogged?: boolean }
): ActiveRbacSession {
  const isOwnerLogin = checkLoginResult?.type === 'admin';
  const userObj = checkLoginResult?.user || {};
  const tuObj = checkLoginResult?.tenant_user || (!isOwnerLogin ? userObj : null);
  const rawProfile = checkLoginResult?.rbac_profile || null;
  const mappedProfile = rawProfile ? mapDbProfileRowToTenantProfile(rawProfile, 0) : null;

  const userEmail = normalizeEmail(tuObj?.email || userObj?.email);
  const legacyRole = isOwnerLogin ? 'admin' : String(tuObj?.role || 'agent');
  const isMasterAdmin =
    Boolean(checkLoginResult?.is_master_admin) || isMasterPlatformAdmin(userEmail, legacyRole);

  const customOverrides =
    tuObj?.custom_permissions_override &&
    typeof tuObj.custom_permissions_override === 'object' &&
    Object.keys(tuObj.custom_permissions_override).length > 0
      ? tuObj.custom_permissions_override
      : null;

  const ctx = resolveEffectiveRbacContext({
    legacyRole,
    rbacProfile: mappedProfile || undefined,
    rbacProfileId: mappedProfile?.id || normalizeRbacProfileIdentifier(tuObj?.rbac_profile_id),
    customOverrides,
    isCompanyOwner: isOwnerLogin,
    isMasterAdmin
  });

  return persistActiveRbacSession({
    tenantId: activeTenantId,
    tenantUserId: tuObj?.id ? String(tuObj.id) : userObj?.id ? String(userObj.id) : null,
    userEmail,
    userName: String(tuObj?.full_name || userObj?.full_name || userObj?.name || userEmail),
    googleEmail: tuObj?.google_email ? String(tuObj.google_email) : null,
    rbacProfileId: ctx.profileId,
    rbacProfileUuid: mappedProfile?.dbId || toSystemRbacProfileUuid(ctx.profileId),
    rbacProfileName: ctx.profileName,
    rbacBadgeColor: ctx.badgeColor,
    isSystemProfile: ctx.isSystemProfile,
    isMasterAdmin,
    isCompanyOwner: isOwnerLogin,
    legacyRole,
    permissions: ctx.permissions,
    keepLogged: options?.keepLogged
  });
}

/**
 * Re-fetches the currently logged-in user's fresh `companies`, `tenant_users`, and `rbac_profiles`
 * state for `tenantId` (supporting multi-company owners like Ronaldo and tenant staff like
 * Julinha/Marcela/Karina), updates storage, dispatches `'xpoint-rbac-updated'`, and returns the context.
 */
export async function refreshCurrentUserRbacContext(
  tenantId: string,
  options?: RbacServiceOptions
): Promise<RefreshedUserRbacContext> {
  const tid = requireTenantId(tenantId);
  const client = await resolveSupabaseClient(options);
  const existingSession = readActiveRbacSession();

  const userEmail =
    normalizeEmail(options?.currentUserEmail) ||
    normalizeEmail(existingSession?.userEmail) ||
    normalizeEmail(readAnyStorageItem('current_user_email'));

  const candidateTenantUserId =
    options?.currentTenantUserId ||
    existingSession?.tenantUserId ||
    readAnyStorageItem('current_user_id');

  const fallbackLegacyRole =
    options?.currentUserRole ||
    readAnyStorageItem('current_user_role') ||
    existingSession?.legacyRoleNormalized ||
    'agent';

  const [companyRes, profiles] = await Promise.all([
    client
      .from('companies')
      .select('id, name, email, status, settings, economic_group_id')
      .eq('id', tid)
      .maybeSingle(),
    fetchTenantRbacProfiles(tid, options)
  ]);

  const company = companyRes?.data || null;
  const companyEmail = normalizeEmail(company?.email);
  const companyGoogleEmail = normalizeEmail(company?.settings?.google_email);
  const allowedGoogleList = Array.isArray(company?.settings?.allowed_google_emails)
    ? company.settings.allowed_google_emails.map((e: unknown) => normalizeEmail(e))
    : [];

  const isMasterAdmin = isMasterPlatformAdmin(userEmail, fallbackLegacyRole);
  const isCompanyOwner =
    isMasterAdmin ||
    Boolean(
      userEmail &&
        (userEmail === companyEmail ||
          userEmail === companyGoogleEmail ||
          allowedGoogleList.includes(userEmail))
    );

  // Locate the user's tenant_users row:
  // 1st priority: exact tenant_id = tid row matching userEmail / google_email / id
  // 2nd priority: multi-company membership row whose allowed_companies includes tid
  let matchedTu: Record<string, any> | null = null;

  if (userEmail || isValidUuid(candidateTenantUserId)) {
    const { data: sameTenantRows } = await client
      .from('tenant_users')
      .select('*')
      .eq('tenant_id', tid);

    const scopedSameTenant = filterTenantScopedUsers(sameTenantRows || [], tid);
    matchedTu =
      scopedSameTenant.find((r) => {
        if (isValidUuid(candidateTenantUserId) && String(r.id) === candidateTenantUserId) {
          return true;
        }
        if (!userEmail) return false;
        return (
          normalizeEmail(r.email) === userEmail || normalizeEmail(r.google_email) === userEmail
        );
      }) || null;

    if (!matchedTu && userEmail) {
      const { data: multiRows } = await client
        .from('tenant_users')
        .select('*')
        .ilike('email', userEmail);

      const candidateMulti = (multiRows || []).find((r: Record<string, any>) => {
        const allowed = normalizeStringList(r.allowed_companies);
        return allowed.includes(tid);
      });

      if (candidateMulti) {
        matchedTu = candidateMulti;
      } else {
        const { data: googleMultiRows } = await client
          .from('tenant_users')
          .select('*')
          .ilike('google_email', userEmail);

        matchedTu =
          (googleMultiRows || []).find((r: Record<string, any>) =>
            normalizeStringList(r.allowed_companies).includes(tid)
          ) || null;
      }
    }
  }

  const isActive = matchedTu ? extractUserRbacBinding(matchedTu).isActive : true;
  const customProfiles = profiles.filter((p) => !p.isSystem && !p.isTemplate);

  const rawProfileKey = normalizeRbacProfileIdentifier(matchedTu?.rbac_profile_id);
  const matchedProfile =
    (rawProfileKey
      ? profiles.find((p) => p.id === rawProfileKey || p.dbId === matchedTu?.rbac_profile_id)
      : null) || null;

  const customOverrides =
    matchedTu?.custom_permissions_override &&
    typeof matchedTu.custom_permissions_override === 'object' &&
    !Array.isArray(matchedTu.custom_permissions_override) &&
    Object.keys(matchedTu.custom_permissions_override).length > 0
      ? matchedTu.custom_permissions_override
      : null;

  let resolvedCtx: ResolvedRbacContext;
  if (!isActive && !isMasterAdmin) {
    const emptyPermissions = normalizePermissionsMatrix({});
    resolvedCtx = {
      profileId: matchedProfile?.id || rawProfileKey || 'system_agent',
      profileName: matchedProfile?.name || 'Acesso Desativado',
      badgeColor: 'rose',
      isSystemProfile: Boolean(matchedProfile?.isSystem),
      isCompanyOwner: false,
      isMasterAdmin: false,
      legacyRoleNormalized: 'agent',
      permissions: emptyPermissions,
      summary: {
        grantedModulesCount: 0,
        totalModulesCount: 11,
        hasFullCompanyAccess: false,
        hasSensitiveHrAccess: false,
        hasFinancialBiAccess: false
      }
    };
  } else {
    resolvedCtx = resolveEffectiveRbacContext({
      legacyRole: matchedTu?.role || fallbackLegacyRole,
      rbacProfile: matchedProfile || undefined,
      rbacProfileId: matchedProfile?.id || rawProfileKey,
      customProfiles,
      customOverrides,
      isCompanyOwner,
      isMasterAdmin
    });
  }

  const resolvedName =
    String(
      matchedTu?.full_name ||
        existingSession?.userName ||
        readAnyStorageItem('current_user_name') ||
        company?.name ||
        userEmail ||
        'Usuário'
    ).trim();

  const resolvedGoogleEmail =
    normalizeEmail(matchedTu?.google_email) || existingSession?.googleEmail || null;

  persistActiveRbacSession({
    tenantId: tid,
    tenantUserId: matchedTu?.id ? String(matchedTu.id) : existingSession?.tenantUserId ?? null,
    userEmail: userEmail || null,
    userName: resolvedName,
    googleEmail: resolvedGoogleEmail,
    rbacProfileId: resolvedCtx.profileId,
    rbacProfileUuid:
      matchedProfile?.dbId || toSystemRbacProfileUuid(resolvedCtx.profileId),
    rbacProfileName: resolvedCtx.profileName,
    rbacBadgeColor: resolvedCtx.badgeColor,
    isSystemProfile: resolvedCtx.isSystemProfile,
    isMasterAdmin: resolvedCtx.isMasterAdmin,
    isCompanyOwner: resolvedCtx.isCompanyOwner,
    legacyRole: matchedTu?.role || fallbackLegacyRole,
    permissions: resolvedCtx.permissions,
    keepLogged: options?.keepLogged
  });

  return {
    ...resolvedCtx,
    tenantId: tid,
    tenantUserId: matchedTu?.id ? String(matchedTu.id) : null,
    userEmail: userEmail || null,
    userName: resolvedName,
    googleEmail: resolvedGoogleEmail,
    isActive
  };
}

// ============================================================================
// 2. Profiles CRUD (System + Custom Per-Tenant Profiles)
// ============================================================================

async function resolveDbProfileForTenant(
  client: any,
  tenantId: string,
  profileIdOrSlug: string | null | undefined,
  fallbackLegacyRole?: string | null
): Promise<{ dbUuid: string; profile: TenantRbacProfile | null }> {
  const directSystemUuid = toSystemRbacProfileUuid(profileIdOrSlug);
  if (directSystemUuid && SYSTEM_RBAC_UUID_TO_SLUG[directSystemUuid.toLowerCase()]) {
    const slug = SYSTEM_RBAC_UUID_TO_SLUG[directSystemUuid.toLowerCase()];
    const builtIn = ALL_BUILT_IN_RBAC_PROFILES.find((p) => p.id === slug);
    return {
      dbUuid: directSystemUuid,
      profile: builtIn
        ? mapDbProfileRowToTenantProfile(
            {
              id: directSystemUuid,
              slug,
              name: builtIn.name,
              description: builtIn.description,
              color: BADGE_COLOR_TO_HEX[builtIn.badgeColor],
              is_system: true,
              is_template: Boolean(builtIn.isTemplate),
              permissions: builtIn.permissions
            },
            0
          )
        : null
    };
  }

  if (typeof profileIdOrSlug === 'string' && profileIdOrSlug.trim()) {
    const clean = profileIdOrSlug.trim();
    let row: Record<string, any> | null = null;

    if (isValidUuid(clean)) {
      const { data } = await client
        .from('rbac_profiles')
        .select('*')
        .eq('id', clean)
        .eq('tenant_id', tenantId)
        .maybeSingle();
      row = data || null;
    } else {
      const { data } = await client
        .from('rbac_profiles')
        .select('*')
        .eq('tenant_id', tenantId)
        .ilike('slug', clean)
        .maybeSingle();
      row = data || null;
    }

    if (row && String(row.tenant_id) === tenantId) {
      return {
        dbUuid: String(row.id),
        profile: mapDbProfileRowToTenantProfile(row, 0)
      };
    }
  }

  const fallbackSlug = mapLegacyRoleToSystemProfileId(fallbackLegacyRole);
  const fallbackUuid = SYSTEM_RBAC_PROFILE_UUIDS[fallbackSlug] || SYSTEM_RBAC_PROFILE_UUIDS.system_agent;
  const builtIn = ALL_BUILT_IN_RBAC_PROFILES.find((p) => p.id === fallbackSlug)!;
  return {
    dbUuid: fallbackUuid,
    profile: mapDbProfileRowToTenantProfile(
      {
        id: fallbackUuid,
        slug: fallbackSlug,
        name: builtIn.name,
        description: builtIn.description,
        color: BADGE_COLOR_TO_HEX[builtIn.badgeColor],
        is_system: true,
        is_template: Boolean(builtIn.isTemplate),
        permissions: builtIn.permissions
      },
      0
    )
  };
}

/**
 * Fetches the 4 built-in system profiles + `supervisor_atendimento` preset template +
 * ONLY `tenantId`'s custom profiles (`is_system = true OR tenant_id = tenantId`),
 * annotated with `assignedUsersCount` strictly for `tenantId`.
 */
export async function fetchTenantRbacProfiles(
  tenantId: string,
  options?: RbacServiceOptions
): Promise<TenantRbacProfile[]> {
  const tid = requireTenantId(tenantId);
  const client = await resolveSupabaseClient(options);

  const [systemRes, customRes, usersRes] = await Promise.all([
    client.from('rbac_profiles').select('*').eq('is_system', true).eq('is_active', true),
    client
      .from('rbac_profiles')
      .select('*')
      .eq('tenant_id', tid)
      .eq('is_system', false)
      .eq('is_active', true),
    client
      .from('tenant_users')
      .select('id, tenant_id, rbac_profile_id, role, is_active')
      .eq('tenant_id', tid)
  ]);

  if (systemRes.error) {
    throw new Error(`Falha ao carregar perfis padrão de RBAC: ${systemRes.error.message}`);
  }
  if (customRes.error) {
    throw new Error(`Falha ao carregar perfis personalizados da empresa: ${customRes.error.message}`);
  }

  const scopedUsers = filterTenantScopedUsers(usersRes.data || [], tid);
  const countByProfileKey = new Map<string, number>();

  const incrementCount = (key: string) => {
    const lower = key.toLowerCase();
    countByProfileKey.set(lower, (countByProfileKey.get(lower) || 0) + 1);
  };

  for (const u of scopedUsers) {
    const rawPid = typeof u.rbac_profile_id === 'string' ? u.rbac_profile_id.trim() : '';
    if (rawPid) {
      incrementCount(rawPid);
      const slug = SYSTEM_RBAC_UUID_TO_SLUG[rawPid.toLowerCase()];
      if (slug) incrementCount(slug);
    } else {
      const legacySlug = mapLegacyRoleToSystemProfileId(u.role);
      incrementCount(legacySlug);
    }
  }

  // Defensive merge: ensure all 5 built-in profiles are always present even on in-memory mocks
  const systemRows: Record<string, any>[] = Array.isArray(systemRes.data) && systemRes.data.length > 0
    ? systemRes.data.filter((r: Record<string, any>) => r.is_system === true && !r.tenant_id)
    : ALL_BUILT_IN_RBAC_PROFILES.map((bp) => ({
        id: SYSTEM_RBAC_PROFILE_UUIDS[bp.id as PresetRbacTemplateId],
        tenant_id: null,
        slug: bp.id,
        name: bp.name,
        description: bp.description,
        color: BADGE_COLOR_TO_HEX[bp.badgeColor],
        icon: 'shield',
        base_legacy_role: bp.id === 'system_admin' ? 'admin' : 'agent',
        is_system: true,
        is_template: Boolean(bp.isTemplate),
        is_active: true,
        permissions: bp.permissions
      }));

  // Strictly enforce tenant_id === tid on custom profiles (zero cross-tenant profile leakage)
  const customRows: Record<string, any>[] = (customRes.data || []).filter(
    (r: Record<string, any>) => r && r.is_system === false && String(r.tenant_id || '').trim() === tid
  );

  const mappedSystem = systemRows.map((row) => {
    const slug =
      SYSTEM_RBAC_UUID_TO_SLUG[String(row.id || '').toLowerCase()] ||
      String(row.slug || '').toLowerCase();
    const count = countByProfileKey.get(slug) || 0;
    return mapDbProfileRowToTenantProfile(row, count);
  });

  const mappedCustom = customRows.map((row) => {
    const count = countByProfileKey.get(String(row.id || '').toLowerCase()) || 0;
    return mapDbProfileRowToTenantProfile(row, count);
  });

  mappedSystem.sort((a, b) => {
    const oa = SYSTEM_PROFILE_SORT_ORDER[a.slug] ?? 99;
    const ob = SYSTEM_PROFILE_SORT_ORDER[b.slug] ?? 99;
    return oa - ob;
  });

  mappedCustom.sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));

  return [...mappedSystem, ...mappedCustom];
}

/**
 * Creates a custom per-tenant RBAC profile (optionally cloned from `baseProfileId`)
 * and records an immutable security audit event.
 */
export async function createTenantCustomProfile(
  tenantId: string,
  input: CreateTenantCustomProfileInput,
  actor?: RbacAuditActorInput | null,
  options?: RbacServiceOptions
): Promise<TenantRbacProfile> {
  const tid = requireTenantId(tenantId);
  const trimmedName = String(input?.name ?? '').trim();
  if (!trimmedName) {
    throw new Error('Informe o nome do perfil de acesso personalizado.');
  }

  const client = await resolveSupabaseClient(options);
  const resolvedActor = resolveCurrentRbacActor(actor, options);

  const existingProfiles = await fetchTenantRbacProfiles(tid, options);
  const duplicateName = existingProfiles.find(
    (p) => p.name.trim().toLowerCase() === trimmedName.toLowerCase()
  );
  if (duplicateName) {
    throw new Error(`Já existe um perfil de acesso chamado "${trimmedName}" nesta empresa.`);
  }

  const baseProfileKey = normalizeRbacProfileIdentifier(input.baseProfileId) || 'system_agent';
  const baseSource =
    existingProfiles.find(
      (p) => p.id === baseProfileKey || p.dbId === input.baseProfileId || p.slug === baseProfileKey
    ) || baseProfileKey;

  const baseMatrix = cloneProfilePermissions(baseSource, existingProfiles);
  const normalizedPermissions = input.permissions
    ? normalizePermissionsMatrix(input.permissions, baseMatrix)
    : baseMatrix;

  const draft = createCustomRbacProfile({
    tenantId: tid,
    name: trimmedName,
    description: input.description ?? undefined,
    badgeColor: input.badgeColor,
    baseProfileId: typeof baseSource === 'string' ? baseSource : baseSource.id,
    permissions: normalizedPermissions,
    createdBy: resolvedActor.email || resolvedActor.name
  });

  const badgeColor = resolveBadgeColor(input.badgeColor ?? draft.badgeColor, input.color);
  const hexColor =
    typeof input.color === 'string' && input.color.trim()
      ? input.color.trim()
      : BADGE_COLOR_TO_HEX[badgeColor];

  const baseLegacyRole = inferBaseLegacyRoleFromPermissions(normalizedPermissions);
  const profileUuid = generateUuid();
  const slug = slugifyCustomProfile(trimmedName);
  const nowIso = new Date().toISOString();

  const insertPayload = {
    id: profileUuid,
    tenant_id: tid,
    slug,
    name: draft.name,
    description: draft.description,
    color: hexColor,
    icon: typeof input.icon === 'string' && input.icon.trim() ? input.icon.trim() : 'shield',
    base_legacy_role: baseLegacyRole,
    is_system: false,
    is_template: false,
    is_active: true,
    permissions: normalizedPermissions,
    created_by_email: resolvedActor.email,
    created_by_name: resolvedActor.name,
    created_at: nowIso,
    updated_at: nowIso
  };

  const { data: inserted, error } = await client
    .from('rbac_profiles')
    .insert(insertPayload)
    .select('*')
    .single();

  if (error || !inserted) {
    throw new Error(`Não foi possível criar o perfil personalizado: ${error?.message || 'erro desconhecido'}`);
  }

  const createdProfile = mapDbProfileRowToTenantProfile(inserted, 0);

  await logSecurityAuditEvent(
    tid,
    {
      eventCategory: 'rbac_profile',
      eventAction: 'profile_created',
      severity: 'info',
      actor: resolvedActor,
      targetEntityType: 'rbac_profile',
      targetEntityId: createdProfile.dbId,
      targetLabel: createdProfile.name,
      summaryPtBr: `Novo perfil de acesso personalizado criado: "${createdProfile.name}".`,
      afterSnapshot: inserted,
      mirrorToOperationLogs: true,
      operationAction: 'INSERT',
      operationTable: 'rbac_profiles'
    },
    options
  );

  return createdProfile;
}

/**
 * Updates a custom per-tenant RBAC profile (rejecting system profiles) and logs the change.
 */
export async function updateTenantCustomProfile(
  tenantId: string,
  profileId: string,
  patch: UpdateTenantCustomProfilePatch,
  actor?: RbacAuditActorInput | null,
  options?: RbacServiceOptions
): Promise<TenantRbacProfile> {
  const tid = requireTenantId(tenantId);
  const cleanId = String(profileId ?? '').trim();
  if (!cleanId) {
    throw new Error('Identificador do perfil personalizado é obrigatório.');
  }
  if (isBuiltInSystemOrTemplateId(cleanId)) {
    throw new Error(
      'Perfis padrão do sistema são imutáveis. Duplique o perfil para personalizá-lo na sua empresa.'
    );
  }

  const client = await resolveSupabaseClient(options);
  const resolvedActor = resolveCurrentRbacActor(actor, options);

  const { data: existing, error: loadErr } = await client
    .from('rbac_profiles')
    .select('*')
    .eq('id', cleanId)
    .eq('tenant_id', tid)
    .eq('is_system', false)
    .maybeSingle();

  if (loadErr) {
    throw new Error(`Falha ao localizar perfil personalizado: ${loadErr.message}`);
  }
  if (!existing || String(existing.tenant_id) !== tid) {
    throw new Error('Perfil personalizado não encontrado para esta empresa.');
  }

  const nextName =
    typeof patch.name === 'string' && patch.name.trim() ? patch.name.trim() : String(existing.name);
  const nextDescription =
    patch.description !== undefined
      ? String(patch.description ?? '').trim()
      : String(existing.description ?? '');

  const currentMatrix = normalizePermissionsMatrix(existing.permissions);
  const nextPermissions = patch.permissions
    ? normalizePermissionsMatrix(patch.permissions, currentMatrix)
    : currentMatrix;

  const nextBadgeColor = resolveBadgeColor(
    patch.badgeColor,
    patch.color ?? existing.color
  );
  const nextHexColor =
    typeof patch.color === 'string' && patch.color.trim()
      ? patch.color.trim()
      : patch.badgeColor
        ? BADGE_COLOR_TO_HEX[nextBadgeColor]
        : String(existing.color || BADGE_COLOR_TO_HEX[nextBadgeColor]);

  const nextIcon =
    typeof patch.icon === 'string' && patch.icon.trim()
      ? patch.icon.trim()
      : String(existing.icon || 'shield');

  const nextBaseLegacyRole = inferBaseLegacyRoleFromPermissions(nextPermissions);
  const nowIso = new Date().toISOString();

  const updatePayload = {
    name: nextName,
    description: nextDescription,
    color: nextHexColor,
    icon: nextIcon,
    base_legacy_role: nextBaseLegacyRole,
    permissions: nextPermissions,
    updated_at: nowIso
  };

  const { data: updated, error: updateErr } = await client
    .from('rbac_profiles')
    .update(updatePayload)
    .eq('id', existing.id)
    .eq('tenant_id', tid)
    .eq('is_system', false)
    .select('*')
    .single();

  if (updateErr || !updated) {
    throw new Error(`Falha ao atualizar perfil personalizado: ${updateErr?.message || 'erro desconhecido'}`);
  }

  const { data: assignedRows } = await client
    .from('tenant_users')
    .select('id, tenant_id')
    .eq('tenant_id', tid)
    .eq('rbac_profile_id', existing.id);

  const assignedCount = filterTenantScopedUsers(assignedRows || [], tid).length;
  const updatedProfile = mapDbProfileRowToTenantProfile(updated, assignedCount);

  await logSecurityAuditEvent(
    tid,
    {
      eventCategory: 'rbac_profile',
      eventAction: 'profile_updated',
      severity: 'info',
      actor: resolvedActor,
      targetEntityType: 'rbac_profile',
      targetEntityId: updatedProfile.dbId,
      targetLabel: updatedProfile.name,
      summaryPtBr: `Perfil de acesso personalizado "${updatedProfile.name}" atualizado (${assignedCount} usuário(s) vinculado(s)).`,
      beforeSnapshot: existing,
      afterSnapshot: updated,
      mirrorToOperationLogs: true,
      operationAction: 'UPDATE',
      operationTable: 'rbac_profiles'
    },
    options
  );

  const activeSession = readActiveRbacSession();
  if (
    activeSession &&
    activeSession.tenantId === tid &&
    (activeSession.rbacProfileId === updatedProfile.id ||
      activeSession.rbacProfileUuid === updatedProfile.dbId)
  ) {
    await refreshCurrentUserRbacContext(tid, options).catch(() => {});
  }

  return updatedProfile;
}

/**
 * Deletes a custom per-tenant RBAC profile, reassigning any affected users of `tenantId`
 * to `fallbackProfileId` (default `system_agent`), and logs to `tenant_security_audit_logs` + `operation_logs`.
 */
export async function deleteTenantCustomProfile(
  tenantId: string,
  profileId: string,
  fallbackProfileId: string = 'system_agent',
  actor?: RbacAuditActorInput | null,
  options?: RbacServiceOptions
): Promise<{ deletedProfileId: string; reassignedUsersCount: number; fallbackProfileId: string }> {
  const tid = requireTenantId(tenantId);
  const cleanId = String(profileId ?? '').trim();
  if (!cleanId) {
    throw new Error('Identificador do perfil personalizado é obrigatório.');
  }
  if (isBuiltInSystemOrTemplateId(cleanId)) {
    throw new Error('Perfis padrão do sistema não podem ser excluídos.');
  }

  const client = await resolveSupabaseClient(options);
  const resolvedActor = resolveCurrentRbacActor(actor, options);

  const { data: existing, error: loadErr } = await client
    .from('rbac_profiles')
    .select('*')
    .eq('id', cleanId)
    .eq('tenant_id', tid)
    .eq('is_system', false)
    .maybeSingle();

  if (loadErr) {
    throw new Error(`Falha ao localizar perfil personalizado: ${loadErr.message}`);
  }
  if (!existing || String(existing.tenant_id) !== tid) {
    throw new Error('Perfil personalizado não encontrado para esta empresa.');
  }

  const resolvedFallback = await resolveDbProfileForTenant(
    client,
    tid,
    fallbackProfileId || 'system_agent',
    'agent'
  );
  const fallbackDbUuid =
    resolvedFallback.dbUuid === existing.id
      ? SYSTEM_RBAC_PROFILE_UUIDS.system_agent
      : resolvedFallback.dbUuid;
  const fallbackCanonicalId =
    normalizeRbacProfileIdentifier(fallbackDbUuid) || 'system_agent';

  const { data: affectedUsers } = await client
    .from('tenant_users')
    .select('id, tenant_id, full_name, email')
    .eq('tenant_id', tid)
    .eq('rbac_profile_id', existing.id);

  const scopedAffected = filterTenantScopedUsers(affectedUsers || [], tid);

  if (scopedAffected.length > 0) {
    const { error: reassignErr } = await client
      .from('tenant_users')
      .update({
        rbac_profile_id: fallbackDbUuid,
        role: resolvedFallback.profile?.baseLegacyRole || 'agent',
        updated_at: new Date().toISOString()
      })
      .eq('tenant_id', tid)
      .eq('rbac_profile_id', existing.id);

    if (reassignErr) {
      throw new Error(`Falha ao migrar usuários antes de excluir o perfil: ${reassignErr.message}`);
    }
  }

  const { error: delErr } = await client
    .from('rbac_profiles')
    .delete()
    .eq('id', existing.id)
    .eq('tenant_id', tid)
    .eq('is_system', false);

  if (delErr) {
    throw new Error(`Falha ao excluir perfil personalizado: ${delErr.message}`);
  }

  await logSecurityAuditEvent(
    tid,
    {
      eventCategory: 'rbac_profile',
      eventAction: 'profile_deleted',
      severity: 'warning',
      actor: resolvedActor,
      targetEntityType: 'rbac_profile',
      targetEntityId: String(existing.id),
      targetLabel: String(existing.name),
      summaryPtBr: `Perfil personalizado "${existing.name}" excluído (${scopedAffected.length} usuário(s) migrado(s) para "${resolvedFallback.profile?.name || 'Atendente / Operador'}").`,
      beforeSnapshot: existing,
      metadata: {
        reassignedUsersCount: scopedAffected.length,
        fallbackProfileId: fallbackCanonicalId,
        fallbackProfileUuid: fallbackDbUuid
      },
      mirrorToOperationLogs: true,
      operationAction: 'DELETE',
      operationTable: 'rbac_profiles'
    },
    options
  );

  return {
    deletedProfileId: String(existing.id),
    reassignedUsersCount: scopedAffected.length,
    fallbackProfileId: fallbackCanonicalId
  };
}

// ============================================================================
// 3. Users Management (`tenant_users` Strictly Scoped to `tenantId`)
// ============================================================================

function buildProfileLookupMap(profiles: TenantRbacProfile[]): Map<string, TenantRbacProfile> {
  const map = new Map<string, TenantRbacProfile>();
  for (const p of profiles) {
    map.set(p.id.toLowerCase(), p);
    if (p.dbId) map.set(p.dbId.toLowerCase(), p);
    if (p.slug) map.set(p.slug.toLowerCase(), p);
  }
  return map;
}

/**
 * Fetches all `tenant_users` strictly belonging to `tenantId`, joined with their
 * `TenantRbacProfile`, HR 360º `collaborator_profile_id` metadata, live `isOnlineNow`
 * presence (within 5 min), and `describeRouteActivityPtBr(last_active_route)`.
 * NEVER exposes raw `password` strings (`hasPassword: Boolean(row.password)`).
 */
export async function fetchTenantRbacUsers(
  tenantId: string,
  options?: RbacServiceOptions
): Promise<TenantRbacUserRecord[]> {
  const tid = requireTenantId(tenantId);
  const client = await resolveSupabaseClient(options);

  const [profiles, usersRes, collabRes] = await Promise.all([
    fetchTenantRbacProfiles(tid, options),
    client
      .from('tenant_users')
      .select('*')
      .eq('tenant_id', tid)
      .order('created_at', { ascending: true }),
    client
      .from('users_profiles')
      .select('id, tenant_id, name, email, is_active')
      .eq('tenant_id', tid)
  ]);

  if (usersRes.error) {
    throw new Error(`Falha ao carregar usuários da empresa: ${usersRes.error.message}`);
  }

  const scopedRows = filterTenantScopedUsers(usersRes.data || [], tid);
  const profilesByKey = buildProfileLookupMap(profiles);

  const collaboratorsById = new Map<string, { id: string; name: string; is_active?: boolean }>();
  for (const c of collabRes.data || []) {
    if (c && String(c.tenant_id || '').trim() === tid && c.id) {
      collaboratorsById.set(String(c.id), {
        id: String(c.id),
        name: String(c.name || ''),
        is_active: c.is_active
      });
    }
  }

  const nowMs = Date.now();
  return scopedRows.map((row) =>
    mapDbTenantUserRowToRecord(row, profilesByKey, collaboratorsById, nowMs)
  );
}

/**
 * Creates a new `tenant_users` record strictly scoped to `tenantId`, syncs `auth.users`
 * via database trigger, logs `computeTenantUserAuditDiff` to `tenant_security_audit_logs`
 * + `operation_logs`, and returns the sanitized user record without plaintext `password`.
 */
export async function createTenantRbacUser(
  tenantId: string,
  input: CreateTenantRbacUserInput,
  actor?: RbacAuditActorInput | null,
  options?: RbacServiceOptions
): Promise<TenantRbacUserRecord> {
  const tid = requireTenantId(tenantId);
  const email = normalizeEmail(input?.email);
  const fullName = String(input?.fullName ?? '').trim();

  if (!email || !email.includes('@')) {
    throw new Error('Informe um e-mail válido para cadastrar o usuário.');
  }
  if (!fullName) {
    throw new Error('Informe o nome completo do usuário.');
  }

  const cleanPassword =
    typeof input.password === 'string' && input.password.trim().length > 0
      ? input.password.trim()
      : null;
  const cleanGoogleEmail = normalizeEmail(input.googleEmail) || null;

  if (!cleanPassword && !cleanGoogleEmail) {
    throw new Error('Defina uma senha inicial ou vincule uma Conta Google para o novo usuário.');
  }

  const client = await resolveSupabaseClient(options);
  const resolvedActor = resolveCurrentRbacActor(actor, options);

  const { data: existingRows } = await client
    .from('tenant_users')
    .select('id, tenant_id, email')
    .eq('tenant_id', tid);

  const duplicate = filterTenantScopedUsers(existingRows || [], tid).find(
    (r) => normalizeEmail(r.email) === email
  );
  if (duplicate) {
    throw new Error(`Já existe um usuário cadastrado com o e-mail "${email}" nesta empresa.`);
  }

  const profiles = await fetchTenantRbacProfiles(tid, options);
  const customProfiles = profiles.filter((p) => !p.isSystem && !p.isTemplate);
  const resolvedProfile = await resolveDbProfileForTenant(
    client,
    tid,
    input.rbacProfileId,
    input.role
  );

  const legacyRole =
    typeof input.role === 'string' && input.role.trim()
      ? input.role.trim()
      : resolvedProfile.profile?.baseLegacyRole || 'agent';

  const allowedInstances = normalizeStringList(input.allowedInstances);
  const rawAllowedCompanies = normalizeStringList(input.allowedCompanies);
  const allowedCompanies = Array.from(new Set([tid, ...rawAllowedCompanies]));

  // Auto-match HR 360º users_profiles strictly within tenantId when not explicitly provided
  let collaboratorProfileId: string | null = null;
  if (isValidUuid(input.collaboratorProfileId)) {
    const { data: verifiedCollab } = await client
      .from('users_profiles')
      .select('id, tenant_id')
      .eq('id', input.collaboratorProfileId.trim())
      .eq('tenant_id', tid)
      .maybeSingle();
    if (verifiedCollab && String(verifiedCollab.tenant_id) === tid) {
      collaboratorProfileId = String(verifiedCollab.id);
    }
  } else {
    const { data: matchedCollab } = await client
      .from('users_profiles')
      .select('id, tenant_id, email')
      .eq('tenant_id', tid)
      .ilike('email', email)
      .limit(1)
      .maybeSingle();
    if (matchedCollab && String(matchedCollab.tenant_id) === tid) {
      collaboratorProfileId = String(matchedCollab.id);
    }
  }

  const authMethods: string[] = [];
  if (cleanPassword) authMethods.push('password');
  if (cleanGoogleEmail) authMethods.push('google');

  const customOverrides =
    input.customPermissionsOverride &&
    typeof input.customPermissionsOverride === 'object' &&
    !Array.isArray(input.customPermissionsOverride)
      ? input.customPermissionsOverride
      : {};

  const nowIso = new Date().toISOString();
  const rowId = generateUuid();
  const userId = generateUuid();

  const insertPayload: Record<string, any> = {
    id: rowId,
    tenant_id: tid,
    user_id: userId,
    email,
    password: cleanPassword,
    full_name: fullName,
    role: legacyRole,
    rbac_profile_id: resolvedProfile.dbUuid,
    custom_permissions_override: customOverrides,
    is_active: input.isActive !== false,
    google_email: cleanGoogleEmail,
    google_linked_at: cleanGoogleEmail ? nowIso : null,
    auth_methods: authMethods,
    allowed_instances: allowedInstances,
    allowed_companies: allowedCompanies,
    signature: input.signature ?? null,
    use_signature: Boolean(input.useSignature),
    collaborator_profile_id: collaboratorProfileId,
    settings: cleanGoogleEmail ? { google_email: cleanGoogleEmail } : {},
    created_at: nowIso,
    updated_at: nowIso
  };

  const { data: inserted, error } = await client
    .from('tenant_users')
    .insert(insertPayload)
    .select('*')
    .single();

  if (error || !inserted) {
    throw new Error(`Falha ao criar usuário: ${error?.message || 'erro desconhecido'}`);
  }

  const afterForDiff = {
    ...inserted,
    rbac_profile_id: normalizeRbacProfileIdentifier(inserted.rbac_profile_id)
  };
  const diff = computeTenantUserAuditDiff(null, afterForDiff, {
    customProfiles,
    instanceLabelsById: input.instanceLabelsById,
    companyLabelsById: input.companyLabelsById
  });

  await logSecurityAuditEvent(
    tid,
    {
      eventCategory: 'user_lifecycle',
      eventAction: 'user_created',
      severity: 'info',
      actor: resolvedActor,
      targetEntityType: 'tenant_user',
      targetEntityId: String(inserted.id),
      targetLabel: `${fullName} (${email})`,
      summaryPtBr: diff.headlinePtBr,
      changedFields: diff.changes,
      afterSnapshot: redactSecuritySnapshotJs(inserted),
      mirrorToOperationLogs: true,
      operationAction: 'INSERT',
      operationTable: 'tenant_users'
    },
    options
  );

  const profilesByKey = buildProfileLookupMap(profiles);
  const collaboratorsById = new Map<string, { id: string; name: string; is_active?: boolean }>();
  if (collaboratorProfileId) {
    const { data: cRow } = await client
      .from('users_profiles')
      .select('id, name, is_active')
      .eq('id', collaboratorProfileId)
      .eq('tenant_id', tid)
      .maybeSingle();
    if (cRow) {
      collaboratorsById.set(String(cRow.id), cRow);
    }
  }

  return mapDbTenantUserRowToRecord(inserted, profilesByKey, collaboratorsById);
}

/**
 * Updates an existing `tenant_users` record strictly scoped to `tenantId`.
 * Only updates `password` if a non-empty new password string was explicitly typed!
 * Computes and logs exact `computeTenantUserAuditDiff` to `tenant_security_audit_logs` + `operation_logs`.
 */
export async function updateTenantRbacUser(
  tenantId: string,
  userId: string,
  patch: UpdateTenantRbacUserPatch,
  actor?: RbacAuditActorInput | null,
  options?: RbacServiceOptions
): Promise<TenantRbacUserRecord> {
  const tid = requireTenantId(tenantId);
  const targetUserId = String(userId ?? '').trim();
  if (!targetUserId) {
    throw new Error('Identificador do usuário é obrigatório.');
  }

  const client = await resolveSupabaseClient(options);
  const resolvedActor = resolveCurrentRbacActor(actor, options);

  const { data: existing, error: loadErr } = await client
    .from('tenant_users')
    .select('*')
    .eq('id', targetUserId)
    .eq('tenant_id', tid)
    .maybeSingle();

  if (loadErr) {
    throw new Error(`Falha ao carregar usuário: ${loadErr.message}`);
  }
  if (!existing || String(existing.tenant_id) !== tid) {
    throw new Error('Usuário não encontrado no escopo desta empresa.');
  }

  const profiles = await fetchTenantRbacProfiles(tid, options);
  const customProfiles = profiles.filter((p) => !p.isSystem && !p.isTemplate);

  const updatePayload: Record<string, any> = {
    updated_at: new Date().toISOString()
  };

  if (patch.email !== undefined) {
    const nextEmail = normalizeEmail(patch.email);
    if (!nextEmail || !nextEmail.includes('@')) {
      throw new Error('Informe um e-mail válido.');
    }
    if (nextEmail !== normalizeEmail(existing.email)) {
      const { data: tenantRows } = await client
        .from('tenant_users')
        .select('id, tenant_id, email')
        .eq('tenant_id', tid);
      const conflict = filterTenantScopedUsers(tenantRows || [], tid).find(
        (r) => String(r.id) !== targetUserId && normalizeEmail(r.email) === nextEmail
      );
      if (conflict) {
        throw new Error(`O e-mail "${nextEmail}" já está em uso por outro usuário desta empresa.`);
      }
      updatePayload.email = nextEmail;
    }
  }

  if (patch.fullName !== undefined) {
    const nextName = String(patch.fullName).trim();
    if (!nextName) {
      throw new Error('O nome completo do usuário não pode ficar vazio.');
    }
    updatePayload.full_name = nextName;
  }

  // CRITICAL: Only touch password if a non-empty new password was explicitly typed
  const explicitNewPassword =
    typeof patch.password === 'string' && patch.password.trim().length > 0
      ? patch.password.trim()
      : null;

  const resultingHasPassword = Boolean(
    explicitNewPassword ||
      (typeof existing.password === 'string' && existing.password.trim().length > 0)
  );
  const existingGoogleEmail = normalizeEmail(existing.google_email) || null;

  if (explicitNewPassword) {
    updatePayload.password = explicitNewPassword;
    const nextMethods: string[] = [];
    if (resultingHasPassword) nextMethods.push('password');
    if (existingGoogleEmail) nextMethods.push('google');
    updatePayload.auth_methods = nextMethods;
  }

  if (patch.rbacProfileId !== undefined || patch.role !== undefined) {
    const resolvedProf = await resolveDbProfileForTenant(
      client,
      tid,
      patch.rbacProfileId ?? existing.rbac_profile_id,
      patch.role ?? existing.role
    );
    updatePayload.rbac_profile_id = resolvedProf.dbUuid;
    if (patch.role !== undefined && patch.role !== null && String(patch.role).trim()) {
      updatePayload.role = String(patch.role).trim();
    } else if (patch.rbacProfileId !== undefined && resolvedProf.profile) {
      updatePayload.role = resolvedProf.profile.baseLegacyRole;
    }
  }

  if (patch.customPermissionsOverride !== undefined) {
    updatePayload.custom_permissions_override =
      patch.customPermissionsOverride &&
      typeof patch.customPermissionsOverride === 'object' &&
      !Array.isArray(patch.customPermissionsOverride)
        ? patch.customPermissionsOverride
        : {};
  }

  if (patch.allowedInstances !== undefined) {
    updatePayload.allowed_instances = normalizeStringList(patch.allowedInstances);
  }

  if (patch.allowedCompanies !== undefined) {
    const normalizedComps = normalizeStringList(patch.allowedCompanies);
    updatePayload.allowed_companies = Array.from(new Set([tid, ...normalizedComps]));
  }

  if (patch.signature !== undefined) {
    updatePayload.signature = patch.signature;
  }

  if (patch.useSignature !== undefined) {
    updatePayload.use_signature = Boolean(patch.useSignature);
  }

  if (patch.collaboratorProfileId !== undefined) {
    if (!patch.collaboratorProfileId) {
      updatePayload.collaborator_profile_id = null;
    } else if (isValidUuid(patch.collaboratorProfileId)) {
      const { data: verifiedCollab } = await client
        .from('users_profiles')
        .select('id, tenant_id')
        .eq('id', patch.collaboratorProfileId.trim())
        .eq('tenant_id', tid)
        .maybeSingle();
      if (!verifiedCollab || String(verifiedCollab.tenant_id) !== tid) {
        throw new Error('Colaborador de RH selecionado não pertence a esta empresa.');
      }
      updatePayload.collaborator_profile_id = String(verifiedCollab.id);
    }
  }

  if (patch.isActive !== undefined) {
    const nextActive = Boolean(patch.isActive);
    updatePayload.is_active = nextActive;
    updatePayload.deactivated_at = nextActive ? null : new Date().toISOString();
    if (nextActive) {
      updatePayload.deactivated_reason = null;
    }
  }

  const { data: updated, error: updateErr } = await client
    .from('tenant_users')
    .update(updatePayload)
    .eq('id', targetUserId)
    .eq('tenant_id', tid)
    .select('*')
    .single();

  if (updateErr || !updated) {
    throw new Error(`Falha ao atualizar usuário: ${updateErr?.message || 'erro desconhecido'}`);
  }

  const beforeForDiff = {
    ...existing,
    rbac_profile_id: normalizeRbacProfileIdentifier(existing.rbac_profile_id)
  };
  const afterForDiff = {
    ...updated,
    password: explicitNewPassword ? explicitNewPassword : existing.password,
    rbac_profile_id: normalizeRbacProfileIdentifier(updated.rbac_profile_id)
  };

  const diff = computeTenantUserAuditDiff(beforeForDiff, afterForDiff, {
    customProfiles,
    instanceLabelsById: patch.instanceLabelsById,
    companyLabelsById: patch.companyLabelsById
  });

  if (diff.hasChanges) {
    const hasPermissionChange = diff.changes.some(
      (c) =>
        c.field === 'rbac_profile_id' ||
        c.field === 'role' ||
        c.field === 'allowed_instances' ||
        c.field === 'allowed_companies' ||
        c.field.startsWith('permissions.')
    );

    await logSecurityAuditEvent(
      tid,
      {
        eventCategory: hasPermissionChange ? 'permission_change' : 'user_lifecycle',
        eventAction: 'user_updated',
        severity: diff.securityCriticalCount > 0 ? 'warning' : 'info',
        actor: resolvedActor,
        targetEntityType: 'tenant_user',
        targetEntityId: String(updated.id),
        targetLabel: `${updated.full_name || updated.email} (${updated.email})`,
        summaryPtBr: `${diff.headlinePtBr}: ${diff.summaryLinesPtBr.slice(0, 4).join(' • ')}`,
        changedFields: diff.changes,
        beforeSnapshot: redactSecuritySnapshotJs(existing),
        afterSnapshot: redactSecuritySnapshotJs(updated),
        mirrorToOperationLogs: true,
        operationAction: 'UPDATE',
        operationTable: 'tenant_users'
      },
      options
    );
  }

  // Refresh active browser session live if the edited user is the currently logged-in user
  const activeSession = readActiveRbacSession();
  if (
    activeSession &&
    activeSession.tenantId === tid &&
    (activeSession.tenantUserId === String(updated.id) ||
      (activeSession.userEmail && activeSession.userEmail === normalizeEmail(updated.email)))
  ) {
    await refreshCurrentUserRbacContext(tid, options).catch(() => {});
  }

  const profilesByKey = buildProfileLookupMap(profiles);
  const collaboratorsById = new Map<string, { id: string; name: string; is_active?: boolean }>();
  if (updated.collaborator_profile_id) {
    const { data: cRow } = await client
      .from('users_profiles')
      .select('id, name, is_active')
      .eq('id', updated.collaborator_profile_id)
      .eq('tenant_id', tid)
      .maybeSingle();
    if (cRow) collaboratorsById.set(String(cRow.id), cRow);
  }

  return mapDbTenantUserRowToRecord(updated, profilesByKey, collaboratorsById);
}

/**
 * Activates or blocks/deactivates a `tenant_users` account strictly within `tenantId`
 * (preserving all historical messages, tickets, and HR 360º records).
 */
export async function setTenantUserActiveStatus(
  tenantId: string,
  userId: string,
  isActive: boolean,
  reason?: string | null,
  actor?: RbacAuditActorInput | null,
  options?: RbacServiceOptions
): Promise<TenantRbacUserRecord> {
  const tid = requireTenantId(tenantId);
  const targetUserId = String(userId ?? '').trim();
  if (!targetUserId) {
    throw new Error('Identificador do usuário é obrigatório.');
  }

  const client = await resolveSupabaseClient(options);
  const resolvedActor = resolveCurrentRbacActor(actor, options);

  const { data: existing, error: loadErr } = await client
    .from('tenant_users')
    .select('*')
    .eq('id', targetUserId)
    .eq('tenant_id', tid)
    .maybeSingle();

  if (loadErr || !existing || String(existing.tenant_id) !== tid) {
    throw new Error('Usuário não encontrado no escopo desta empresa.');
  }

  const nextActive = Boolean(isActive);
  const nowIso = new Date().toISOString();
  const cleanReason = !nextActive
    ? String(reason ?? '').trim() || 'Acesso bloqueado pelo administrador da empresa.'
    : null;

  const { data: updated, error: updateErr } = await client
    .from('tenant_users')
    .update({
      is_active: nextActive,
      deactivated_at: nextActive ? null : nowIso,
      deactivated_reason: cleanReason,
      updated_at: nowIso
    })
    .eq('id', targetUserId)
    .eq('tenant_id', tid)
    .select('*')
    .single();

  if (updateErr || !updated) {
    throw new Error(`Falha ao alterar status do usuário: ${updateErr?.message || 'erro desconhecido'}`);
  }

  const profiles = await fetchTenantRbacProfiles(tid, options);
  const customProfiles = profiles.filter((p) => !p.isSystem && !p.isTemplate);
  const diff = computeTenantUserAuditDiff(
    { ...existing, rbac_profile_id: normalizeRbacProfileIdentifier(existing.rbac_profile_id) },
    { ...updated, rbac_profile_id: normalizeRbacProfileIdentifier(updated.rbac_profile_id) },
    { customProfiles }
  );

  const userLabel = `${updated.full_name || updated.email} (${updated.email})`;
  const summaryPtBr = nextActive
    ? `Acesso corporativo reativado para ${userLabel}.`
    : `Acesso corporativo bloqueado/desativado para ${userLabel}. Motivo: ${cleanReason}`;

  await logSecurityAuditEvent(
    tid,
    {
      eventCategory: 'user_lifecycle',
      eventAction: nextActive ? 'user_activated' : 'user_deactivated',
      severity: nextActive ? 'info' : 'warning',
      actor: resolvedActor,
      targetEntityType: 'tenant_user',
      targetEntityId: String(updated.id),
      targetLabel: userLabel,
      summaryPtBr,
      changedFields: diff.changes,
      beforeSnapshot: redactSecuritySnapshotJs(existing),
      afterSnapshot: redactSecuritySnapshotJs(updated),
      metadata: { reason: cleanReason },
      mirrorToOperationLogs: true,
      operationAction: 'UPDATE',
      operationTable: 'tenant_users'
    },
    options
  );

  const profilesByKey = buildProfileLookupMap(profiles);
  return mapDbTenantUserRowToRecord(updated, profilesByKey, new Map());
}

/**
 * Permanently removes a `tenant_users` login record from `tenantId` (without deleting HR 360º
 * collaborator history) and writes an immutable `'critical'` audit log entry.
 */
export async function deleteTenantRbacUser(
  tenantId: string,
  userId: string,
  reason: string,
  actor?: RbacAuditActorInput | null,
  options?: RbacServiceOptions
): Promise<{ deletedUserId: string; email: string }> {
  const tid = requireTenantId(tenantId);
  const targetUserId = String(userId ?? '').trim();
  const cleanReason = String(reason ?? '').trim() || 'Exclusão administrativa de acesso';

  if (!targetUserId) {
    throw new Error('Identificador do usuário é obrigatório.');
  }

  const client = await resolveSupabaseClient(options);
  const resolvedActor = resolveCurrentRbacActor(actor, options);

  const { data: existing, error: loadErr } = await client
    .from('tenant_users')
    .select('*')
    .eq('id', targetUserId)
    .eq('tenant_id', tid)
    .maybeSingle();

  if (loadErr || !existing || String(existing.tenant_id) !== tid) {
    throw new Error('Usuário não encontrado no escopo desta empresa.');
  }

  const profiles = await fetchTenantRbacProfiles(tid, options);
  const customProfiles = profiles.filter((p) => !p.isSystem && !p.isTemplate);

  const { error: delErr } = await client
    .from('tenant_users')
    .delete()
    .eq('id', targetUserId)
    .eq('tenant_id', tid);

  if (delErr) {
    throw new Error(`Falha ao excluir usuário: ${delErr.message}`);
  }

  const diff = computeTenantUserAuditDiff(
    { ...existing, rbac_profile_id: normalizeRbacProfileIdentifier(existing.rbac_profile_id) },
    null,
    { customProfiles }
  );

  const userLabel = `${existing.full_name || existing.email} (${existing.email})`;

  await logSecurityAuditEvent(
    tid,
    {
      eventCategory: 'user_lifecycle',
      eventAction: 'user_deleted',
      severity: 'critical',
      actor: resolvedActor,
      targetEntityType: 'tenant_user',
      targetEntityId: String(existing.id),
      targetLabel: userLabel,
      summaryPtBr: `${diff.headlinePtBr} • Motivo: ${cleanReason}`,
      changedFields: diff.changes,
      beforeSnapshot: redactSecuritySnapshotJs(existing),
      metadata: { reason: cleanReason },
      mirrorToOperationLogs: true,
      operationAction: 'DELETE',
      operationTable: 'tenant_users'
    },
    options
  );

  return {
    deletedUserId: String(existing.id),
    email: normalizeEmail(existing.email)
  };
}

/**
 * Links a verified Google OAuth identity to an existing `tenant_users` row strictly within `tenantId`.
 */
export async function linkGoogleToTenantUser(
  tenantId: string,
  userId: string,
  verifiedGoogle: VerifiedGoogleIdentityInput,
  actor?: RbacAuditActorInput | null,
  options?: RbacServiceOptions
): Promise<TenantRbacUserRecord> {
  const tid = requireTenantId(tenantId);
  const targetUserId = String(userId ?? '').trim();
  const googleEmail = normalizeEmail(verifiedGoogle?.email);

  if (!targetUserId) {
    throw new Error('Identificador do usuário é obrigatório.');
  }
  if (!googleEmail || !googleEmail.includes('@')) {
    throw new Error('E-mail Google verificado inválido para vinculação.');
  }

  const client = await resolveSupabaseClient(options);
  const resolvedActor = resolveCurrentRbacActor(actor, options);

  const { data: tenantRows, error: listErr } = await client
    .from('tenant_users')
    .select('*')
    .eq('tenant_id', tid);

  if (listErr) {
    throw new Error(`Falha ao validar usuários da empresa: ${listErr.message}`);
  }

  const scopedRows = filterTenantScopedUsers(tenantRows || [], tid);
  const existing = scopedRows.find((r) => String(r.id) === targetUserId);
  if (!existing) {
    throw new Error('Usuário não encontrado no escopo desta empresa.');
  }

  const conflictingUser = scopedRows.find(
    (r) =>
      String(r.id) !== targetUserId &&
      extractUserRbacBinding(r).isActive &&
      (normalizeEmail(r.google_email) === googleEmail || normalizeEmail(r.email) === googleEmail)
  );
  if (conflictingUser) {
    throw new Error(
      `A Conta Google "${googleEmail}" já está vinculada ao usuário "${conflictingUser.full_name || conflictingUser.email}" nesta empresa.`
    );
  }

  const hasPassword = Boolean(typeof existing.password === 'string' && existing.password.trim().length > 0);
  const authMethods = hasPassword ? ['password', 'google'] : ['google'];
  const nextSettings = {
    ...(existing.settings && typeof existing.settings === 'object' ? existing.settings : {}),
    google_email: googleEmail
  };
  const nowIso = new Date().toISOString();

  const { data: updated, error: updateErr } = await client
    .from('tenant_users')
    .update({
      google_email: googleEmail,
      google_sub: verifiedGoogle.googleSub ? String(verifiedGoogle.googleSub).trim() : existing.google_sub ?? null,
      google_avatar_url: verifiedGoogle.avatarUrl
        ? String(verifiedGoogle.avatarUrl).trim()
        : existing.google_avatar_url ?? null,
      google_linked_at: nowIso,
      auth_methods: authMethods,
      settings: nextSettings,
      updated_at: nowIso
    })
    .eq('id', targetUserId)
    .eq('tenant_id', tid)
    .select('*')
    .single();

  if (updateErr || !updated) {
    throw new Error(`Falha ao vincular Conta Google: ${updateErr?.message || 'erro desconhecido'}`);
  }

  await logSecurityAuditEvent(
    tid,
    {
      eventCategory: 'auth',
      eventAction: 'google_account_linked',
      severity: 'info',
      actor: resolvedActor,
      targetEntityType: 'tenant_user',
      targetEntityId: String(updated.id),
      targetLabel: `${updated.full_name || updated.email} (${updated.email})`,
      summaryPtBr: `Conta Google "${googleEmail}" vinculada ao usuário "${updated.full_name || updated.email}".`,
      beforeSnapshot: redactSecuritySnapshotJs(existing),
      afterSnapshot: redactSecuritySnapshotJs(updated),
      authMethod: 'google',
      mirrorToOperationLogs: true,
      operationAction: 'UPDATE',
      operationTable: 'tenant_users'
    },
    options
  );

  const profiles = await fetchTenantRbacProfiles(tid, options);
  return mapDbTenantUserRowToRecord(updated, buildProfileLookupMap(profiles), new Map());
}

/**
 * Unlinks a Google account from a `tenant_users` record strictly within `tenantId`.
 * Guarantees the user still has an active password set so they cannot be locked out!
 */
export async function unlinkGoogleFromTenantUser(
  tenantId: string,
  userId: string,
  actor?: RbacAuditActorInput | null,
  options?: RbacServiceOptions
): Promise<TenantRbacUserRecord> {
  const tid = requireTenantId(tenantId);
  const targetUserId = String(userId ?? '').trim();
  if (!targetUserId) {
    throw new Error('Identificador do usuário é obrigatório.');
  }

  const client = await resolveSupabaseClient(options);
  const resolvedActor = resolveCurrentRbacActor(actor, options);

  const { data: existing, error: loadErr } = await client
    .from('tenant_users')
    .select('*')
    .eq('id', targetUserId)
    .eq('tenant_id', tid)
    .maybeSingle();

  if (loadErr || !existing || String(existing.tenant_id) !== tid) {
    throw new Error('Usuário não encontrado no escopo desta empresa.');
  }

  const hasPassword = Boolean(
    typeof existing.password === 'string' && existing.password.trim().length > 0
  );
  if (!hasPassword) {
    throw new Error(
      'Não é possível desvincular a Conta Google antes de definir uma senha de acesso para este usuário, evitando bloqueio total da conta.'
    );
  }

  const previousGoogleEmail = normalizeEmail(existing.google_email || existing.settings?.google_email);
  const nextSettings = {
    ...(existing.settings && typeof existing.settings === 'object' ? existing.settings : {})
  };
  delete (nextSettings as Record<string, unknown>).google_email;
  const nowIso = new Date().toISOString();

  const { data: updated, error: updateErr } = await client
    .from('tenant_users')
    .update({
      google_email: null,
      google_sub: null,
      google_avatar_url: null,
      google_linked_at: null,
      auth_methods: ['password'],
      settings: nextSettings,
      updated_at: nowIso
    })
    .eq('id', targetUserId)
    .eq('tenant_id', tid)
    .select('*')
    .single();

  if (updateErr || !updated) {
    throw new Error(`Falha ao desvincular Conta Google: ${updateErr?.message || 'erro desconhecido'}`);
  }

  await logSecurityAuditEvent(
    tid,
    {
      eventCategory: 'auth',
      eventAction: 'google_account_unlinked',
      severity: 'warning',
      actor: resolvedActor,
      targetEntityType: 'tenant_user',
      targetEntityId: String(updated.id),
      targetLabel: `${updated.full_name || updated.email} (${updated.email})`,
      summaryPtBr: `Conta Google "${previousGoogleEmail || 'vinculada'}" desvinculada do usuário "${updated.full_name || updated.email}".`,
      beforeSnapshot: redactSecuritySnapshotJs(existing),
      afterSnapshot: redactSecuritySnapshotJs(updated),
      authMethod: 'google',
      mirrorToOperationLogs: true,
      operationAction: 'UPDATE',
      operationTable: 'tenant_users'
    },
    options
  );

  const profiles = await fetchTenantRbacProfiles(tid, options);
  return mapDbTenantUserRowToRecord(updated, buildProfileLookupMap(profiles), new Map());
}

// ============================================================================
// 4. Google Login Session Resolution (Zero Privilege Escalation / Zero allComps[0])
// ============================================================================

async function fallbackResolveGoogleSessionViaQueries(
  client: any,
  input: AuthenticateWithVerifiedGoogleInput,
  email: string
): Promise<Record<string, any>> {
  const { data: allTu } = await client.from('tenant_users').select('*');
  const { data: allCompanies } = await client.from('companies').select('*');

  const matchingTuRows = (allTu || []).filter((tu: Record<string, any>) => {
    const eMatch = normalizeEmail(tu.email) === email || normalizeEmail(tu.google_email) === email;
    const subMatch =
      Boolean(input.googleSub) &&
      typeof tu.google_sub === 'string' &&
      tu.google_sub.trim() === String(input.googleSub).trim();
    return eMatch || subMatch;
  });

  const inactiveRows = matchingTuRows.filter((tu: Record<string, any>) => !extractUserRbacBinding(tu).isActive);
  const activeTuRows = matchingTuRows.filter((tu: Record<string, any>) => extractUserRbacBinding(tu).isActive);

  const deactivatedTenantSet = new Set<string>(
    inactiveRows.map((tu: Record<string, any>) => String(tu.tenant_id || '').trim()).filter(Boolean)
  );

  const authorizedIdSet = new Set<string>();
  for (const tu of activeTuRows) {
    const tid = String(tu.tenant_id || '').trim();
    if (tid && !deactivatedTenantSet.has(tid)) authorizedIdSet.add(tid);
    for (const cid of normalizeStringList(tu.allowed_companies)) {
      if (cid && !deactivatedTenantSet.has(cid)) authorizedIdSet.add(cid);
    }
  }

  for (const comp of allCompanies || []) {
    const cid = String(comp.id || '').trim();
    if (!cid || deactivatedTenantSet.has(cid)) continue;
    const compEmail = normalizeEmail(comp.email);
    const compGoogle = normalizeEmail(comp.settings?.google_email);
    const allowList = Array.isArray(comp.settings?.allowed_google_emails)
      ? comp.settings.allowed_google_emails.map((v: unknown) => normalizeEmail(v))
      : [];
    if (compEmail === email || compGoogle === email || allowList.includes(email)) {
      authorizedIdSet.add(cid);
    }
  }

  const validCompanies = (allCompanies || []).filter((c: Record<string, any>) =>
    authorizedIdSet.has(String(c.id))
  );

  if (validCompanies.length === 0) {
    const auditTid =
      (inactiveRows[0]?.tenant_id && String(inactiveRows[0].tenant_id)) ||
      (input.targetTenantId &&
      (allCompanies || []).some((c: Record<string, any>) => String(c.id) === input.targetTenantId)
        ? input.targetTenantId
        : null);

    if (inactiveRows.length > 0) {
      if (auditTid) {
        await logSecurityAuditEvent(
          auditTid,
          {
            eventCategory: 'auth',
            eventAction: 'login_google_blocked',
            severity: 'warning',
            actor: {
              tenantUserId: String(inactiveRows[0].id),
              name: String(inactiveRows[0].full_name || input.fullName || email),
              email
            },
            targetEntityType: 'session',
            targetEntityId: String(inactiveRows[0].id),
            summaryPtBr: `Tentativa de login Google bloqueada: usuário "${inactiveRows[0].full_name || email}" (${email}) está desativado.`,
            authMethod: 'google',
            routePath: input.routePath,
            userAgent: input.userAgent
          },
          { client }
        );
      }
      return {
        authorized: false,
        code: 'USER_INACTIVE',
        error: 'Seu acesso corporativo foi desativado pelo administrador da empresa.'
      };
    }

    if (auditTid) {
      await logSecurityAuditEvent(
        auditTid,
        {
          eventCategory: 'auth',
          eventAction: 'login_google_blocked',
          severity: 'warning',
          actor: { name: String(input.fullName || email), email },
          targetEntityType: 'session',
          targetEntityId: email,
          summaryPtBr: `Tentativa de login Google bloqueada: conta "${email}" não está vinculada a nenhum usuário ativo.`,
          authMethod: 'google',
          routePath: input.routePath,
          userAgent: input.userAgent
        },
        { client }
      );
    }

    return {
      authorized: false,
      code: 'EMAIL_NOT_AUTHORIZED',
      error: `Acesso Restrito: A conta "${email}" não está vinculada a nenhum usuário ativo.`
    };
  }

  const activeCompanies = validCompanies.filter(
    (c: Record<string, any>) => String(c.status || 'active').toLowerCase() !== 'suspended'
  );
  if (activeCompanies.length === 0) {
    return {
      authorized: false,
      code: 'COMPANY_SUSPENDED',
      error: 'Acesso bloqueado: empresa suspensa ou indisponível.'
    };
  }

  const selectedCompany =
    (input.targetTenantId
      ? activeCompanies.find((c: Record<string, any>) => String(c.id) === input.targetTenantId)
      : null) ||
    activeCompanies.find((c: Record<string, any>) =>
      activeTuRows.some((tu: Record<string, any>) => String(tu.tenant_id) === String(c.id))
    ) ||
    activeCompanies[0];

  const selectedTid = String(selectedCompany.id);
  const selectedTu =
    activeTuRows.find((tu: Record<string, any>) => String(tu.tenant_id) === selectedTid) ||
    activeTuRows.find((tu: Record<string, any>) =>
      normalizeStringList(tu.allowed_companies).includes(selectedTid)
    ) ||
    null;

  const isOwner =
    normalizeEmail(selectedCompany.email) === email ||
    normalizeEmail(selectedCompany.settings?.google_email) === email ||
    isMasterPlatformAdmin(email);

  await logSecurityAuditEvent(
    selectedTid,
    {
      eventCategory: 'auth',
      eventAction: 'login_google',
      severity: 'info',
      actor: {
        tenantUserId: selectedTu?.id ? String(selectedTu.id) : null,
        name: String(selectedTu?.full_name || input.fullName || email),
        email,
        role: selectedTu?.role || (isOwner ? 'admin' : 'agent')
      },
      targetEntityType: 'session',
      targetEntityId: selectedTu?.id ? String(selectedTu.id) : email,
      summaryPtBr: `Login com Conta Google realizado por "${selectedTu?.full_name || input.fullName || email}" (${email}).`,
      authMethod: 'google',
      routePath: input.routePath,
      userAgent: input.userAgent
    },
    { client }
  );

  return {
    authorized: true,
    active_tenant_id: selectedTid,
    company: redactSecuritySnapshotJs(selectedCompany),
    authorized_companies: activeCompanies.map((c: Record<string, any>) => ({
      id: String(c.id),
      name: String(c.name || ''),
      trade_name: c.trade_name ?? null,
      status: String(c.status || 'active'),
      evolution_api_instance: c.evolution_api_instance ?? null,
      economic_group_id: c.economic_group_id ?? null
    })),
    tenant_user: selectedTu ? redactSecuritySnapshotJs(selectedTu) : null,
    rbac_profile: null,
    custom_permissions_override: selectedTu?.custom_permissions_override || {},
    effective_role: selectedTu?.role || (isOwner ? 'admin' : 'agent'),
    user_name: String(selectedTu?.full_name || input.fullName || selectedCompany.name),
    user_email: email,
    allowed_companies: activeCompanies.map((c: Record<string, any>) => String(c.id)),
    allowed_instances: isMasterPlatformAdmin(email)
      ? []
      : selectedTu
        ? normalizeStringList(selectedTu.allowed_instances)
        : selectedCompany.evolution_api_instance
          ? [String(selectedCompany.evolution_api_instance)]
          : [],
    is_company_owner: isOwner,
    is_master_admin: isMasterPlatformAdmin(email)
  };
}

/**
 * Resolves a verified Google OAuth login against authorized active `companies` and
 * `tenant_users` + `rbac_profiles`.
 * - Enforces `is_active !== false`
 * - Blocks unauthorized emails cleanly (NEVER falls back to `allComps[0]`!)
 * - Logs `'login_google'` or `'login_google_blocked'` to `tenant_security_audit_logs`
 * - Returns complete session payload, RBAC context, default landing route, and authorized companies.
 */
export async function authenticateWithVerifiedGoogle(
  verifiedGoogle: AuthenticateWithVerifiedGoogleInput,
  options?: RbacServiceOptions
): Promise<GoogleAuthResolutionResult> {
  const email = normalizeEmail(verifiedGoogle?.email);
  if (!email || !email.includes('@')) {
    return {
      authorized: false,
      code: 'UNAUTHENTICATED',
      error: 'E-mail da Conta Google não identificado ou não verificado.',
      activeTenantId: null,
      company: null,
      authorizedCompanies: [],
      tenantUser: null,
      rbacProfile: null,
      rbacContext: null,
      permissions: null,
      effectiveRole: null,
      userName: null,
      userEmail: email,
      googleEmail: email,
      allowedCompanies: [],
      allowedInstances: [],
      isCompanyOwner: false,
      isMasterAdmin: false,
      defaultLandingPath: '/'
    };
  }

  const client = await resolveSupabaseClient(options);
  const routePath =
    verifiedGoogle.routePath ??
    (typeof window !== 'undefined' ? window.location?.pathname || '/' : '/');
  const userAgent =
    verifiedGoogle.userAgent ??
    (typeof navigator !== 'undefined' ? navigator.userAgent || null : null);

  let rpcPayload: Record<string, any> | null = null;

  if (typeof client.rpc === 'function') {
    const { data, error } = await client.rpc('resolve_google_or_user_session', {
      p_target_tenant_id: isValidUuid(verifiedGoogle.targetTenantId)
        ? verifiedGoogle.targetTenantId.trim()
        : null,
      p_login_method: 'google',
      p_user_agent: userAgent,
      p_route: routePath,
      p_verified_email: email,
      p_verified_google_sub: verifiedGoogle.googleSub ?? null,
      p_verified_google_name: verifiedGoogle.fullName ?? null,
      p_verified_google_avatar: verifiedGoogle.avatarUrl ?? null
    });

    if (!error && data && typeof data === 'object') {
      rpcPayload = data as Record<string, any>;
    } else if (error && !/not implemented in mock/i.test(String(error.message || ''))) {
      throw new Error(`Falha ao validar sessão Google: ${error.message}`);
    }
  }

  if (!rpcPayload) {
    rpcPayload = await fallbackResolveGoogleSessionViaQueries(client, verifiedGoogle, email);
  }

  if (!rpcPayload.authorized) {
    return {
      authorized: false,
      code: rpcPayload.code || 'EMAIL_NOT_AUTHORIZED',
      error:
        rpcPayload.error ||
        `Acesso Restrito: A conta "${email}" não está vinculada a nenhum usuário ativo.`,
      activeTenantId: null,
      company: null,
      authorizedCompanies: [],
      tenantUser: null,
      rbacProfile: null,
      rbacContext: null,
      permissions: null,
      effectiveRole: null,
      userName: null,
      userEmail: email,
      googleEmail: email,
      allowedCompanies: [],
      allowedInstances: [],
      isCompanyOwner: false,
      isMasterAdmin: false,
      defaultLandingPath: '/'
    };
  }

  const activeTenantId = String(rpcPayload.active_tenant_id);
  const profiles = await fetchTenantRbacProfiles(activeTenantId, options);
  const customProfiles = profiles.filter((p) => !p.isSystem && !p.isTemplate);

  const tu = rpcPayload.tenant_user || null;
  const rawProfileObj = rpcPayload.rbac_profile || null;
  const mappedRpcProfile = rawProfileObj ? mapDbProfileRowToTenantProfile(rawProfileObj, 0) : null;
  const matchedProfile =
    (mappedRpcProfile
      ? profiles.find((p) => p.id === mappedRpcProfile.id || p.dbId === mappedRpcProfile.dbId) ||
        mappedRpcProfile
      : null) ||
    (tu?.rbac_profile_id
      ? profiles.find(
          (p) =>
            p.dbId === tu.rbac_profile_id ||
            p.id === normalizeRbacProfileIdentifier(tu.rbac_profile_id)
        ) || null
      : null);

  const isCompanyOwner = Boolean(rpcPayload.is_company_owner);
  const isMasterAdmin =
    Boolean(rpcPayload.is_master_admin) ||
    isMasterPlatformAdmin(email, rpcPayload.effective_role);

  const customOverrides =
    rpcPayload.custom_permissions_override &&
    typeof rpcPayload.custom_permissions_override === 'object' &&
    Object.keys(rpcPayload.custom_permissions_override).length > 0
      ? rpcPayload.custom_permissions_override
      : null;

  const rbacContext = resolveEffectiveRbacContext({
    legacyRole: rpcPayload.effective_role,
    rbacProfile: matchedProfile || undefined,
    rbacProfileId: matchedProfile?.id || normalizeRbacProfileIdentifier(tu?.rbac_profile_id),
    customProfiles,
    customOverrides,
    isCompanyOwner,
    isMasterAdmin
  });

  const authorizedCompanies: AuthorizedCompanySummary[] = Array.isArray(
    rpcPayload.authorized_companies
  )
    ? rpcPayload.authorized_companies.map((c: Record<string, any>) => ({
        id: String(c.id),
        name: String(c.name || ''),
        tradeName: c.trade_name ? String(c.trade_name) : null,
        status: String(c.status || 'active'),
        evolutionApiInstance: c.evolution_api_instance ? String(c.evolution_api_instance) : null,
        economicGroupId: c.economic_group_id ? String(c.economic_group_id) : null
      }))
    : [];

  const userName = String(rpcPayload.user_name || tu?.full_name || verifiedGoogle.fullName || email);
  const resolvedLoginEmail = normalizeEmail(tu?.email) || email;

  if (verifiedGoogle.persistSession !== false) {
    persistActiveRbacSession({
      tenantId: activeTenantId,
      tenantUserId: tu?.id ? String(tu.id) : null,
      userEmail: resolvedLoginEmail,
      userName,
      googleEmail: email,
      rbacProfileId: rbacContext.profileId,
      rbacProfileUuid:
        matchedProfile?.dbId || toSystemRbacProfileUuid(rbacContext.profileId),
      rbacProfileName: rbacContext.profileName,
      rbacBadgeColor: rbacContext.badgeColor,
      isSystemProfile: rbacContext.isSystemProfile,
      isMasterAdmin,
      isCompanyOwner,
      legacyRole: rpcPayload.effective_role,
      permissions: rbacContext.permissions,
      keepLogged: verifiedGoogle.keepLogged ?? true
    });
  }

  return {
    authorized: true,
    activeTenantId,
    company: redactSecuritySnapshotJs(rpcPayload.company),
    authorizedCompanies,
    tenantUser: redactSecuritySnapshotJs(tu),
    rbacProfile: matchedProfile,
    rbacContext,
    permissions: rbacContext.permissions,
    effectiveRole: rpcPayload.effective_role || rbacContext.legacyRoleNormalized,
    userName,
    userEmail: resolvedLoginEmail,
    googleEmail: email,
    allowedCompanies: normalizeStringList(rpcPayload.allowed_companies),
    allowedInstances: normalizeStringList(rpcPayload.allowed_instances),
    isCompanyOwner,
    isMasterAdmin,
    defaultLandingPath: resolveDefaultLandingPath(rbacContext.permissions)
  };
}

// ============================================================================
// 5. Security Audit Logging & Live Presence / Route Heartbeat
// ============================================================================

/**
 * Records an immutable security audit event into `public.tenant_security_audit_logs`
 * (and optionally mirrors to `public.operation_logs`), automatically redacting secrets.
 */
export async function logSecurityAuditEvent(
  tenantId: string,
  payload: LogSecurityAuditEventInput,
  options?: RbacServiceOptions
): Promise<string | null> {
  const tid = requireTenantId(tenantId);
  const client = await resolveSupabaseClient(options);
  const actor = resolveCurrentRbacActor(payload.actor, options);

  const cleanBefore = redactSecuritySnapshotJs(payload.beforeSnapshot);
  const cleanAfter = redactSecuritySnapshotJs(payload.afterSnapshot);
  const changedFields = Array.isArray(payload.changedFields) ? payload.changedFields : [];

  if (typeof client.rpc === 'function') {
    const { data, error } = await client.rpc('log_tenant_security_event', {
      p_tenant_id: tid,
      p_event_category: payload.eventCategory,
      p_event_action: payload.eventAction,
      p_summary_pt_br: payload.summaryPtBr,
      p_severity: payload.severity || 'info',
      p_actor_tenant_user_id: actor.tenantUserId,
      p_actor_name: actor.name,
      p_actor_email: actor.email,
      p_actor_role: actor.role,
      p_actor_profile_name: actor.profileName,
      p_target_entity_type: payload.targetEntityType || 'tenant_user',
      p_target_entity_id: payload.targetEntityId ?? null,
      p_target_label: payload.targetLabel ?? null,
      p_changed_fields: changedFields,
      p_before_snapshot: cleanBefore,
      p_after_snapshot: cleanAfter,
      p_auth_method: payload.authMethod ?? null,
      p_route_path: payload.routePath ?? actor.routePath,
      p_user_agent: payload.userAgent ?? actor.userAgent,
      p_metadata: payload.metadata ?? {},
      p_mirror_to_operation_logs: Boolean(payload.mirrorToOperationLogs),
      p_operation_action: payload.operationAction || 'UPDATE',
      p_operation_table: payload.operationTable || 'tenant_users'
    });

    if (!error && data) {
      return String(data);
    }
    if (error && !/not implemented in mock/i.test(String(error.message || ''))) {
      throw new Error(`Falha ao gravar log de auditoria de segurança: ${error.message}`);
    }
  }

  // Fallback for in-memory test mocks without SQL RPC engine
  let opLogId: string | null = null;
  if (payload.mirrorToOperationLogs) {
    const { data: opRow } = await client
      .from('operation_logs')
      .insert({
        id: generateUuid(),
        tenant_id: tid,
        user_name: actor.email || actor.name || 'Sistema',
        action: payload.operationAction || 'UPDATE',
        table_name: payload.operationTable || 'tenant_users',
        record_id: payload.targetEntityId || tid,
        before_state: cleanBefore,
        after_state: cleanAfter || { _audit_summary: payload.summaryPtBr },
        created_at: new Date().toISOString()
      })
      .select('id')
      .single();
    opLogId = opRow?.id ? String(opRow.id) : null;
  }

  const auditId = generateUuid();
  const { error: insertErr } = await client.from('tenant_security_audit_logs').insert({
    id: auditId,
    tenant_id: tid,
    event_category: payload.eventCategory,
    event_action: payload.eventAction,
    severity: payload.severity || 'info',
    actor_tenant_user_id: actor.tenantUserId,
    actor_name: actor.name || 'Sistema',
    actor_email: actor.email,
    actor_role: actor.role,
    actor_profile_name: actor.profileName,
    target_entity_type: payload.targetEntityType || 'tenant_user',
    target_entity_id: payload.targetEntityId ?? null,
    target_label: payload.targetLabel ?? null,
    summary_pt_br: payload.summaryPtBr,
    changed_fields: changedFields,
    before_snapshot: cleanBefore,
    after_snapshot: cleanAfter,
    auth_method: payload.authMethod ?? null,
    route_path: payload.routePath ?? actor.routePath,
    user_agent: payload.userAgent ?? actor.userAgent,
    operation_log_id: opLogId,
    metadata: payload.metadata ?? {},
    created_at: new Date().toISOString()
  });

  if (insertErr) {
    throw new Error(`Falha ao inserir log de auditoria: ${insertErr.message}`);
  }

  return auditId;
}

/**
 * Fetches security audit logs strictly scoped to `tenantId` (`.eq('tenant_id', tenantId)`),
 * with optional filtering by category, action, severity, actor email, target, date window, and search text.
 */
export async function fetchTenantSecurityAuditLogs(
  tenantId: string,
  filters?: FetchTenantSecurityAuditLogsFilters | null,
  options?: RbacServiceOptions
): Promise<TenantSecurityAuditLogRecord[]> {
  const tid = requireTenantId(tenantId);
  const client = await resolveSupabaseClient(options);

  const requestedLimit = Number(filters?.limit ?? 100);
  const safeLimit = Number.isFinite(requestedLimit)
    ? Math.min(Math.max(Math.trunc(requestedLimit), 1), 500)
    : 100;

  let query = client
    .from('tenant_security_audit_logs')
    .select('*')
    .eq('tenant_id', tid)
    .order('created_at', { ascending: false })
    .limit(safeLimit);

  if (filters?.eventCategory && filters.eventCategory !== 'all') {
    query = query.eq('event_category', filters.eventCategory);
  }
  if (filters?.eventAction && filters.eventAction.trim()) {
    query = query.eq('event_action', filters.eventAction.trim());
  }
  if (filters?.severity && filters.severity !== 'all') {
    query = query.eq('severity', filters.severity);
  }
  if (filters?.targetEntityId && filters.targetEntityId.trim()) {
    query = query.eq('target_entity_id', filters.targetEntityId.trim());
  }
  if (filters?.since && filters.since.trim()) {
    query = query.gte('created_at', filters.since.trim());
  }
  if (filters?.until && filters.until.trim()) {
    query = query.lte('created_at', filters.until.trim());
  }

  const { data, error } = await query;
  if (error) {
    throw new Error(`Falha ao consultar logs de auditoria de segurança: ${error.message}`);
  }

  const actorEmailFilter = normalizeEmail(filters?.actorEmail);
  const searchNeedle =
    typeof filters?.search === 'string' && filters.search.trim()
      ? filters.search.trim().toLowerCase()
      : '';

  const results: TenantSecurityAuditLogRecord[] = [];
  for (const row of data || []) {
    if (!row || String(row.tenant_id || '').trim() !== tid) {
      continue;
    }
    if (actorEmailFilter && normalizeEmail(row.actor_email) !== actorEmailFilter) {
      continue;
    }

    if (searchNeedle) {
      const haystack = [
        row.summary_pt_br,
        row.actor_name,
        row.actor_email,
        row.target_label,
        row.event_action,
        row.route_path
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      if (!haystack.includes(searchNeedle)) {
        continue;
      }
    }

    const routePath = row.route_path ? String(row.route_path) : null;
    results.push({
      id: String(row.id),
      tenantId: tid,
      eventCategory: row.event_category as SecurityAuditEventCategory,
      eventAction: String(row.event_action || ''),
      severity: (row.severity as SecurityAuditSeverity) || 'info',
      actorTenantUserId: row.actor_tenant_user_id ? String(row.actor_tenant_user_id) : null,
      actorAuthUserId: row.actor_auth_user_id ? String(row.actor_auth_user_id) : null,
      actorName: String(row.actor_name || 'Sistema'),
      actorEmail: row.actor_email ? String(row.actor_email) : null,
      actorRole: row.actor_role ? String(row.actor_role) : null,
      actorProfileName: row.actor_profile_name ? String(row.actor_profile_name) : null,
      targetEntityType: String(row.target_entity_type || 'tenant_user'),
      targetEntityId: row.target_entity_id ? String(row.target_entity_id) : null,
      targetLabel: row.target_label ? String(row.target_label) : null,
      summaryPtBr: String(row.summary_pt_br || ''),
      changedFields: Array.isArray(row.changed_fields) ? row.changed_fields : [],
      beforeSnapshot: redactSecuritySnapshotJs(row.before_snapshot),
      afterSnapshot: redactSecuritySnapshotJs(row.after_snapshot),
      authMethod: row.auth_method ? String(row.auth_method) : null,
      routePath,
      routeActivityPtBr: routePath ? describeRouteActivityPtBr(routePath) : null,
      ipAddress: row.ip_address ? String(row.ip_address) : null,
      userAgent: row.user_agent ? String(row.user_agent) : null,
      operationLogId: row.operation_log_id ? String(row.operation_log_id) : null,
      metadata:
        row.metadata && typeof row.metadata === 'object' && !Array.isArray(row.metadata)
          ? row.metadata
          : {},
      createdAt: String(row.created_at || new Date().toISOString())
    });
  }

  return results;
}

const lastHeartbeatByKey = new Map<string, { sentAtMs: number; route: string }>();
const lastSensitiveAuditByKey = new Map<string, number>();

export function resetHeartbeatThrottleForTests(): void {
  lastHeartbeatByKey.clear();
  lastSensitiveAuditByKey.clear();
}

function findMatchingSensitiveRoutePrefix(normalizedRoute: string): string | null {
  for (const prefix of SENSITIVE_HEARTBEAT_ROUTE_PREFIXES) {
    if (normalizedRoute === prefix || normalizedRoute.startsWith(`${prefix}/`)) {
      return prefix;
    }
  }
  return null;
}

/**
 * Throttled (30s) live presence & route heartbeat updater on `tenant_users`
 * (`last_active_at`, `last_active_route`, `last_user_agent`), plus automatic milestone
 * audit logging when entering sensitive modules (`/rh/folha`, `/rh/provisoes`,
 * `/conferencia-caixa`, `/settings/agents`, `/settings/logs`).
 */
export async function sendUserRouteHeartbeat(
  tenantId: string,
  routePath: string,
  options?: RbacServiceOptions & { logSensitiveMilestones?: boolean; nowMs?: number }
): Promise<{ sent: boolean; loggedSensitiveMilestone: boolean }> {
  const cleanTid = String(tenantId ?? '').trim();
  if (!cleanTid || cleanTid === 'undefined' || cleanTid === 'null') {
    return { sent: false, loggedSensitiveMilestone: false };
  }

  const actor = resolveCurrentRbacActor(null, options);
  if (!actor.tenantUserId && !actor.email) {
    return { sent: false, loggedSensitiveMilestone: false };
  }

  const normalizedRoute = normalizeRoutePathname(routePath || '/');
  const nowMs = typeof options?.nowMs === 'number' ? options.nowMs : Date.now();
  const throttleKey = `${cleanTid}::${actor.tenantUserId || actor.email}`;
  const prev = lastHeartbeatByKey.get(throttleKey);

  if (prev && prev.route === normalizedRoute && nowMs - prev.sentAtMs < 30_000) {
    return { sent: false, loggedSensitiveMilestone: false };
  }

  lastHeartbeatByKey.set(throttleKey, { sentAtMs: nowMs, route: normalizedRoute });

  const client = await resolveSupabaseClient(options);

  if (typeof client.rpc === 'function') {
    const { error } = await client.rpc('record_tenant_user_heartbeat', {
      p_tenant_id: cleanTid,
      p_route: normalizedRoute,
      p_user_agent: actor.userAgent,
      p_actor_tenant_user_id: actor.tenantUserId,
      p_actor_email: actor.email
    });

    if (error && /not implemented in mock/i.test(String(error.message || ''))) {
      await updateHeartbeatDirectlyOnTable(client, cleanTid, normalizedRoute, actor);
    }
  } else {
    await updateHeartbeatDirectlyOnTable(client, cleanTid, normalizedRoute, actor);
  }

  let loggedSensitiveMilestone = false;
  const sensitivePrefix = findMatchingSensitiveRoutePrefix(normalizedRoute);
  if (sensitivePrefix && options?.logSensitiveMilestones !== false) {
    const sensKey = `${throttleKey}::${sensitivePrefix}`;
    const prevSensMs = lastSensitiveAuditByKey.get(sensKey) || 0;
    if (nowMs - prevSensMs >= 5 * 60 * 1000) {
      lastSensitiveAuditByKey.set(sensKey, nowMs);
      const activityLabel = describeRouteActivityPtBr(normalizedRoute);
      await logSecurityAuditEvent(
        cleanTid,
        {
          eventCategory: 'sensitive_access',
          eventAction: 'sensitive_route_accessed',
          severity: 'info',
          actor,
          targetEntityType: 'route',
          targetEntityId: normalizedRoute,
          targetLabel: activityLabel,
          summaryPtBr: `Acesso ao módulo sensível "${activityLabel}" (${normalizedRoute}) por "${actor.name}".`,
          routePath: normalizedRoute
        },
        options
      ).catch(() => {});
      loggedSensitiveMilestone = true;
    }
  }

  return { sent: true, loggedSensitiveMilestone };
}

async function updateHeartbeatDirectlyOnTable(
  client: any,
  tenantId: string,
  normalizedRoute: string,
  actor: Required<RbacAuditActorInput>
): Promise<void> {
  const nowIso = new Date().toISOString();
  if (actor.tenantUserId) {
    await client
      .from('tenant_users')
      .update({
        last_active_at: nowIso,
        last_active_route: normalizedRoute,
        last_user_agent: actor.userAgent
      })
      .eq('id', actor.tenantUserId)
      .eq('tenant_id', tenantId);
  } else if (actor.email) {
    await client
      .from('tenant_users')
      .update({
        last_active_at: nowIso,
        last_active_route: normalizedRoute,
        last_user_agent: actor.userAgent
      })
      .eq('tenant_id', tenantId)
      .ilike('email', actor.email);
  }
}
