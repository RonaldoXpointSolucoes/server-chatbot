/**
 * Multi-Tenant RBAC (Role-Based Access Control) Schema & Types
 * Pure client-side + Supabase multi-tenant authorization contract for ChatBoot SaaS.
 */

export type RbacModuleKey =
  | 'chat'
  | 'contacts'
  | 'crm'
  | 'checklists'
  | 'hr'
  | 'cash_bi'
  | 'vouchers'
  | 'automation_ai'
  | 'instances'
  | 'users_rbac'
  | 'audit_logs';

export type RbacBaseCapabilityKey =
  | 'view'
  | 'create_edit'
  | 'delete_manage'
  | 'export_sensitive';

export type RbacChatExtraCapabilityKey =
  | 'view_all_conversations'
  | 'control_ai';

export type RbacCapabilityKey =
  | RbacBaseCapabilityKey
  | RbacChatExtraCapabilityKey;

export interface ChatModulePermissions {
  view: boolean;
  create_edit: boolean;
  delete_manage: boolean;
  view_all_conversations: boolean;
  control_ai: boolean;
}

export interface ContactsModulePermissions {
  view: boolean;
  create_edit: boolean;
  delete_manage: boolean;
  export_sensitive: boolean;
}

export interface CrmModulePermissions {
  view: boolean;
  create_edit: boolean;
  delete_manage: boolean;
  export_sensitive: boolean;
}

export interface ChecklistsModulePermissions {
  view: boolean;
  create_edit: boolean;
  delete_manage: boolean;
}

export interface HrModulePermissions {
  view: boolean;
  create_edit: boolean;
  delete_manage: boolean;
  /** Permite visualizar, editar e exportar Salários, Folha Contábil, Férias, 13º e Rescisão TRCT */
  export_sensitive: boolean;
}

export interface CashBiModulePermissions {
  view: boolean;
  create_edit: boolean;
  delete_manage: boolean;
  export_sensitive: boolean;
}

export interface VouchersModulePermissions {
  view: boolean;
  create_edit: boolean;
  delete_manage: boolean;
  export_sensitive: boolean;
}

export interface AutomationAiModulePermissions {
  view: boolean;
  create_edit: boolean;
  delete_manage: boolean;
}

export interface InstancesModulePermissions {
  view: boolean;
  create_edit: boolean;
  delete_manage: boolean;
}

export interface UsersRbacModulePermissions {
  view: boolean;
  create_edit: boolean;
  delete_manage: boolean;
}

export interface AuditLogsModulePermissions {
  view: boolean;
  /** Permite desfazer/reverter operações auditadas (Undo) */
  delete_manage: boolean;
  export_sensitive: boolean;
}

export interface RbacPermissionsMatrix {
  chat: ChatModulePermissions;
  contacts: ContactsModulePermissions;
  crm: CrmModulePermissions;
  checklists: ChecklistsModulePermissions;
  hr: HrModulePermissions;
  cash_bi: CashBiModulePermissions;
  vouchers: VouchersModulePermissions;
  automation_ai: AutomationAiModulePermissions;
  instances: InstancesModulePermissions;
  users_rbac: UsersRbacModulePermissions;
  audit_logs: AuditLogsModulePermissions;
}

export type PartialRbacPermissionsMatrix = {
  [K in keyof RbacPermissionsMatrix]?: Partial<RbacPermissionsMatrix[K]>;
};

export type SystemRbacProfileId =
  | 'system_admin'
  | 'system_manager'
  | 'system_finance_hr'
  | 'system_agent';

export type PresetRbacTemplateId =
  | SystemRbacProfileId
  | 'supervisor_atendimento';

export type RbacBadgeColor =
  | 'emerald'
  | 'blue'
  | 'amber'
  | 'slate'
  | 'indigo'
  | 'purple'
  | 'rose'
  | 'cyan';

export interface RbacCapabilityDescriptor {
  key: RbacCapabilityKey;
  label: string;
  shortLabel: string;
  description: string;
  isSensitive?: boolean;
}

export interface RbacModuleDefinition {
  key: RbacModuleKey;
  label: string;
  shortLabel: string;
  description: string;
  category: 'operacao' | 'gestao_rh_financas' | 'automacao_canais' | 'governanca_seguranca';
  capabilities: ReadonlyArray<RbacCapabilityDescriptor>;
}

export interface RbacProfile {
  id: string;
  uuid?: string;
  slug?: string;
  name: string;
  description: string;
  badgeColor: RbacBadgeColor;
  isSystem: boolean;
  isTemplate?: boolean;
  tenantId?: string | null;
  basedOnProfileId?: string | null;
  permissions: RbacPermissionsMatrix;
  createdAt?: string | null;
  updatedAt?: string | null;
  createdBy?: string | null;
}

export interface ResolveEffectivePermissionsInput {
  legacyRole?: string | null;
  rbacProfile?: RbacProfile | string | null;
  rbacProfileId?: string | null;
  customProfiles?: ReadonlyArray<RbacProfile> | null;
  customOverrides?: PartialRbacPermissionsMatrix | Record<string, unknown> | null;
  isCompanyOwner?: boolean;
  isMasterAdmin?: boolean;
}

export interface ResolvedRbacContext {
  profileId: string;
  profileName: string;
  badgeColor: RbacBadgeColor;
  isSystemProfile: boolean;
  isCompanyOwner: boolean;
  isMasterAdmin: boolean;
  legacyRoleNormalized: 'admin' | 'agent';
  permissions: RbacPermissionsMatrix;
  summary: {
    grantedModulesCount: number;
    totalModulesCount: number;
    hasFullCompanyAccess: boolean;
    hasSensitiveHrAccess: boolean;
    hasFinancialBiAccess: boolean;
  };
}

export interface RoutePermissionRequirement {
  normalizedPath: string;
  module: RbacModuleKey | null;
  capability: RbacCapabilityKey | null;
  requiresMasterAdmin: boolean;
  isPublicRoute: boolean;
  allowAnyAuthenticated: boolean;
  labelPtBr: string;
}

export interface CanAccessPathOptions {
  userEmail?: string | null;
  userRole?: string | null;
  isMasterAdmin?: boolean;
  isCompanyOwner?: boolean;
}

export interface MasterAdminCheckOptions {
  additionalMasterEmails?: ReadonlyArray<string> | null;
}

export interface CreateCustomRbacProfileParams {
  id?: string;
  tenantId?: string | null;
  name: string;
  description?: string;
  badgeColor?: RbacBadgeColor;
  baseProfileId?: string | null;
  permissions?: PartialRbacPermissionsMatrix | Record<string, unknown> | null;
  createdBy?: string | null;
  nowIso?: string;
}

export interface ExtractedUserRbacBinding {
  legacyRole: string | null;
  rbacProfileId: string | null;
  customOverrides: PartialRbacPermissionsMatrix | null;
  isActive: boolean;
}

export interface TenantUserAuditFieldChange {
  field: string;
  label: string;
  changeType: 'added' | 'removed' | 'modified';
  beforeValue: unknown;
  afterValue: unknown;
  beforeFormatted: string;
  afterFormatted: string;
  summaryPtBr: string;
  isSecurityCritical: boolean;
}

export interface ComputeTenantUserAuditDiffOptions {
  customProfiles?: ReadonlyArray<RbacProfile> | null;
  instanceLabelsById?: Record<string, string> | null;
  companyLabelsById?: Record<string, string> | null;
}

export interface TenantUserAuditDiffResult {
  operation: 'INSERT' | 'UPDATE' | 'DELETE' | 'NOOP';
  hasChanges: boolean;
  changeCount: number;
  securityCriticalCount: number;
  changes: TenantUserAuditFieldChange[];
  summaryLinesPtBr: string[];
  headlinePtBr: string;
}
