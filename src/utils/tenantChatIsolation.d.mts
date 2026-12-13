export interface TenantIsolationContext {
  activeTenantId?: string | null;
  validTenantInstanceTokens?: Set<string> | null;
  resolveCachedId?: ((identifier: string) => string | null) | null;
}

export interface NotificationTenantValidationParams extends TenantIsolationContext {
  payloadTenantId?: string | null;
  conversationTenantId?: string | null;
  contactTenantId?: string | null;
  targetInstanceId?: string | null;
}

export function isTemporaryContactId(rawId: unknown): boolean;
export function buildTenantInstanceTokenSet(instances?: Array<Record<string, any>> | null): Set<string>;
export function extractExplicitContactInstanceId(contact: Record<string, any> | null | undefined): string | null;
export function isInstanceOwnedByTenantTokens(
  instanceIdentifier: string | null | undefined,
  validTenantInstanceTokens?: Set<string> | null,
  resolveCachedId?: ((identifier: string) => string | null) | null
): boolean;
export function isContactValidForActiveTenant(
  contact: Record<string, any> | null | undefined,
  context?: TenantIsolationContext
): boolean;
export function canAcceptIncomingContactForTenant(
  incomingContact: Record<string, any> | null | undefined,
  context?: TenantIsolationContext
): boolean;
export function canMergeExistingWithIncomingContact(
  existingContact: Record<string, any> | null | undefined,
  incomingContact: Record<string, any> | null | undefined,
  activeTenantId?: string | null
): boolean;
export function shouldAcceptNotificationForActiveTenant(
  params?: NotificationTenantValidationParams
): boolean;
export function filterInstancesForActiveTenant<T extends Record<string, any>>(
  instances: T[] | null | undefined,
  activeTenantId?: string | null,
  companyPrimaryInstanceId?: string | null
): T[];
export function sanitizeContactsForActiveTenant<T extends Record<string, any>>(
  contacts: T[] | null | undefined,
  context?: TenantIsolationContext
): T[];
