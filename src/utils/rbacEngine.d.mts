import type {
  CanAccessPathOptions,
  ComputeTenantUserAuditDiffOptions,
  CreateCustomRbacProfileParams,
  ExtractedUserRbacBinding,
  MasterAdminCheckOptions,
  PartialRbacPermissionsMatrix,
  PresetRbacTemplateId,
  RbacCapabilityKey,
  RbacModuleDefinition,
  RbacModuleKey,
  RbacPermissionsMatrix,
  RbacProfile,
  ResolveEffectivePermissionsInput,
  ResolvedRbacContext,
  RoutePermissionRequirement,
  SystemRbacProfileId,
  TenantUserAuditDiffResult
} from '../types/rbac';

export type * from '../types/rbac';

export declare const RBAC_MODULE_KEYS: readonly RbacModuleKey[];
export declare const MASTER_PLATFORM_ADMIN_EMAILS: readonly string[];
export declare const RBAC_MODULES_CATALOG: readonly RbacModuleDefinition[];
export declare const RBAC_MODULES_BY_KEY: Readonly<Record<RbacModuleKey, RbacModuleDefinition>>;

export declare const FULL_ADMIN_PERMISSIONS: Readonly<RbacPermissionsMatrix>;
export declare const DEFAULT_AGENT_PERMISSIONS: Readonly<RbacPermissionsMatrix>;

export declare const SYSTEM_RBAC_PROFILE_UUIDS: Readonly<
  Record<PresetRbacTemplateId, string>
>;
export declare const SYSTEM_RBAC_PROFILES: readonly RbacProfile[];
export declare const SUPERVISOR_ATENDIMENTO_TEMPLATE: Readonly<RbacProfile>;
export declare const RBAC_PRESET_TEMPLATES: readonly RbacProfile[];
export declare const ALL_BUILT_IN_RBAC_PROFILES: readonly RbacProfile[];
export declare const SYSTEM_RBAC_PROFILES_BY_ID: Readonly<Record<SystemRbacProfileId, RbacProfile>>;

export declare function normalizePermissionsMatrix(
  rawMatrix?: PartialRbacPermissionsMatrix | Record<string, unknown> | null,
  fallbackMatrix?: RbacPermissionsMatrix | null
): RbacPermissionsMatrix;

export declare function mapLegacyRoleToSystemProfileId(
  legacyRole?: string | null
): PresetRbacTemplateId;

export declare function resolveRbacProfileById(
  profileId?: string | null,
  customProfiles?: ReadonlyArray<RbacProfile> | null
): RbacProfile | null;

export declare function cloneProfilePermissions(
  sourceProfileOrMatrix?:
    | RbacProfile
    | PartialRbacPermissionsMatrix
    | Record<string, unknown>
    | string
    | null,
  customProfiles?: ReadonlyArray<RbacProfile> | null
): RbacPermissionsMatrix;

export declare function setModuleCapability(
  matrix: PartialRbacPermissionsMatrix | Record<string, unknown> | null | undefined,
  moduleKey: RbacModuleKey,
  capabilityKey: RbacCapabilityKey | string,
  enabled: boolean
): RbacPermissionsMatrix;

export declare function toggleAllModuleCapabilities(
  matrix: PartialRbacPermissionsMatrix | Record<string, unknown> | null | undefined,
  moduleKey: RbacModuleKey,
  enabled: boolean
): RbacPermissionsMatrix;

export declare function createCustomRbacProfile(
  params: CreateCustomRbacProfileParams
): RbacProfile;

export declare function sanitizeTenantCustomProfiles(
  rawProfiles: unknown,
  activeTenantId?: string | null
): RbacProfile[];

export declare function resolveEffectivePermissions(
  input?: ResolveEffectivePermissionsInput
): RbacPermissionsMatrix;

export declare function resolveEffectiveRbacContext(
  input?: ResolveEffectivePermissionsInput
): ResolvedRbacContext;

export declare function extractUserRbacBinding(
  userRecord: Record<string, unknown> | null | undefined
): ExtractedUserRbacBinding;

export declare function resolveUserEffectivePermissions(
  userRecord: Record<string, unknown> | null | undefined,
  options?: {
    customProfiles?: ReadonlyArray<RbacProfile> | null;
    companyOwnerEmail?: string | null;
    isCompanyOwner?: boolean;
    isMasterAdmin?: boolean;
    ignoreInactiveFlag?: boolean;
  }
): RbacPermissionsMatrix;

export declare function hasModulePermission(
  permissions:
    | RbacPermissionsMatrix
    | PartialRbacPermissionsMatrix
    | ResolvedRbacContext
    | RbacProfile
    | null
    | undefined,
  moduleKey: RbacModuleKey,
  capabilityKey?: RbacCapabilityKey | string
): boolean;

export declare function normalizeRoutePathname(rawPathname: unknown): string;

export declare function describeRouteActivityPtBr(pathname: string | null | undefined): string;

export declare function getRequiredModuleForPath(
  pathname: string | null | undefined
): RoutePermissionRequirement;

export declare function canAccessPath(
  pathname: string | null | undefined,
  permissions:
    | RbacPermissionsMatrix
    | PartialRbacPermissionsMatrix
    | ResolvedRbacContext
    | RbacProfile
    | null
    | undefined,
  options?: CanAccessPathOptions
): boolean;

export declare function resolveDefaultLandingPath(
  permissions:
    | RbacPermissionsMatrix
    | PartialRbacPermissionsMatrix
    | ResolvedRbacContext
    | RbacProfile
    | null
    | undefined
): string;

export declare function filterTenantScopedUsers<T extends Record<string, any>>(
  users: ReadonlyArray<T> | null | undefined,
  activeTenantId?: string | null
): T[];

export declare function isMasterPlatformAdmin(
  userEmail?: string | null,
  userRole?: string | null,
  options?: MasterAdminCheckOptions
): boolean;

export declare const isMasterSuperAdmin: typeof isMasterPlatformAdmin;

export declare function computeTenantUserAuditDiff(
  before: Record<string, any> | null | undefined,
  after: Record<string, any> | null | undefined,
  options?: ComputeTenantUserAuditDiffOptions
): TenantUserAuditDiffResult;
