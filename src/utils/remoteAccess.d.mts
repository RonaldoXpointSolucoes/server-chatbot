export interface RemoteCompanyLike {
  id?: string | null;
  name?: string | null;
  settings?: Record<string, any> | null;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export const DEFAULT_REMOTE_ADMIN_EMAIL: string;
export const DEFAULT_XPOINT_RUSTDESK_HOST: string;
export const DEFAULT_XPOINT_RUSTDESK_PUBLIC_KEY: string;
export const LEGACY_GLOBAL_ALLOWED_EMAILS_KEY: string;
export const LEGACY_VERIFIED_GOOGLE_EMAIL_KEY: string;

export type CompanyRemoteMachineRole = 'pdv' | 'server' | 'desktop' | 'notebook';
export type CompanyRemoteRelayMode = 'xpoint_relay' | 'public' | 'custom';

export interface CompanyRemoteRelayConfig {
  mode: CompanyRemoteRelayMode;
  host: string;
  publicKey: string;
  allowCompanyAdminManage: boolean;
}

export interface CompanyRemoteMachine {
  id: string;
  tenantId: string;
  name: string;
  rustdeskId: string;
  groupName: string;
  machineRole: CompanyRemoteMachineRole;
  hostname?: string;
  localIp?: string;
  unattendedPassword?: string;
  notes?: string;
  isFavorite: boolean;
  createdAt: string;
  updatedAt: string;
  lastConnectedAt?: string;
  lastConnectedBy?: string;
}

export interface CompanyRemoteMachinesConfig {
  tenantId: string | null;
  groupLabel: string;
  relay: CompanyRemoteRelayConfig;
  machines: CompanyRemoteMachine[];
  updatedAt?: string | null;
  updatedBy?: string | null;
}

export interface BulkRemoteMachinesParseResult {
  machines: CompanyRemoteMachine[];
  skippedCount: number;
  errors: string[];
}

export function normalizeRemoteTenantId(tenantId?: string | null): string | null;
export function normalizeRemoteEmail(email?: string | null): string;

export function isRemoteAccessEnabledForCompany(company?: RemoteCompanyLike | null): boolean;
export function resolveRemoteAccessEnabled(
  primaryCompany?: RemoteCompanyLike | null,
  fallbackCompany?: RemoteCompanyLike | null
): boolean;

export function getScopedAllowedEmailsStorageKey(tenantId?: string | null): string | null;
export function getScopedVerifiedEmailStorageKey(tenantId?: string | null): string | null;

export function readScopedAllowedGoogleEmails(storage: StorageLike | null | undefined, tenantId?: string | null): string[];
export function writeScopedAllowedGoogleEmails(
  storage: StorageLike | null | undefined,
  tenantId?: string | null,
  emails?: string[]
): string[];

export function readScopedVerifiedGoogleEmail(storage: StorageLike | null | undefined, tenantId?: string | null): string | null;
export function writeScopedVerifiedGoogleEmail(
  storage: StorageLike | null | undefined,
  tenantId?: string | null,
  email?: string | null
): void;

export function clearLegacyGlobalRemoteStorage(storage: StorageLike | null | undefined): void;
export function clearScopedRemoteStorageForTenant(storage: StorageLike | null | undefined, tenantId?: string | null): void;

export function isContactOwnedByTenant(contact: { tenant_id?: string | null } | null | undefined, tenantId?: string | null): boolean;
export function filterRecordsByTenant<T extends { tenant_id?: string | null }>(records: T[], tenantId?: string | null): T[];

export function parseAllowedEmailsInput(rawInput?: string | null): string[];

export function isIpv4Address(value?: string | null): boolean;
export function normalizeRustDeskId(rawId?: string | number | null): string | null;
export function formatRustDeskId(rawId?: string | number | null): string;
export function inferMachineRoleAndGroup(
  nameOrRole?: string,
  explicitGroup?: string
): { machineRole: CompanyRemoteMachineRole; groupName: string };
export function normalizeCompanyRelayConfig(
  rawRelay?: Partial<CompanyRemoteRelayConfig> | null
): CompanyRemoteRelayConfig;
export function buildRustDeskLaunchUri(
  machine: { rustdeskId?: string | null; unattendedPassword?: string | null } | string,
  relayConfig?: Partial<CompanyRemoteRelayConfig> | null,
  options?: { action?: 'connect' | 'file-transfer'; alias?: string }
): string;
export function sanitizeCompanyRemoteMachine(
  rawMachine: Record<string, any> | null | undefined,
  activeTenantId?: string | null,
  options?: { forceAdoptTenant?: boolean; defaultGroupName?: string }
): CompanyRemoteMachine | null;
export function parseBulkRemoteMachinesInput(
  rawInput?: string | null,
  options?: { tenantId?: string | null; defaultGroupName?: string }
): BulkRemoteMachinesParseResult;
export function mergeCompanyRemoteMachines(
  existingMachines?: Partial<CompanyRemoteMachine>[],
  incomingMachines?: Partial<CompanyRemoteMachine>[],
  options?: { tenantId?: string | null; mode?: 'merge' | 'replace' }
): CompanyRemoteMachine[];
export function getScopedCompanyRemoteConfig(
  company?: RemoteCompanyLike | null,
  activeTenantId?: string | null
): CompanyRemoteMachinesConfig;
export function serializeCompanyMachinesToBulkText(
  machines?: Partial<CompanyRemoteMachine>[]
): string;
export function canManageCompanyRemoteMachines(params?: {
  userEmail?: string | null;
  userRole?: string | null;
  isSuperAdmin?: boolean;
  allowCompanyAdminManage?: boolean;
}): boolean;
