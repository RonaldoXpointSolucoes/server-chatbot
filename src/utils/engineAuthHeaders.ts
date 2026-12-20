import { supabase, masterSupabase } from '../services/supabase';
import { getActiveEngineUrl, ENVIRONMENTS } from '../services/environmentService';

export const XPOINT_PLATFORM_ADMIN_TENANT_ID = '8b1e427b-2321-4ea7-9d7e-90f7d5cbad21';

export interface RegisteredTenantContext {
  id?: string | null;
  name?: string | null;
  global_api_key?: string | null;
  evolution_api_key?: string | null;
  rawInstances?: any[];
}

type TenantContextProvider = () => RegisteredTenantContext | null;

let tenantContextProvider: TenantContextProvider | null = null;
const tenantApiKeyCache = new Map<string, string>();

/**
 * Allows chatStore to register a zero-circular-dependency live getter for tenantInfo & rawInstances.
 */
export function registerTenantContextProvider(provider: TenantContextProvider): void {
  tenantContextProvider = provider;
}

export function getRegisteredTenantContext(): RegisteredTenantContext | null {
  try {
    return tenantContextProvider ? tenantContextProvider() : null;
  } catch {
    return null;
  }
}

export function primeTenantApiKeyCache(tenantId?: string | null, apiKey?: string | null): void {
  if (!tenantId || typeof apiKey !== 'string') return;
  const trimmed = apiKey.trim();
  if (trimmed) {
    tenantApiKeyCache.set(tenantId.trim(), trimmed);
  }
}

export function clearTenantApiKeyCache(): void {
  tenantApiKeyCache.clear();
}

export function isPlatformAdminSession(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const email = (
      sessionStorage.getItem('current_user_email') ||
      localStorage.getItem('current_user_email') ||
      ''
    )
      .trim()
      .toLowerCase();
    if (email === 'ronaldo.xpointsolucoes@gmail.com') return true;
    return (
      sessionStorage.getItem('admin_token') === 'true' ||
      sessionStorage.getItem('saas_admin') === 'true' ||
      localStorage.getItem('admin_token') === 'true'
    );
  } catch {
    return false;
  }
}

export function resolveActiveTenantId(explicitTenantId?: string | null): string | null {
  const cleanExplicit = typeof explicitTenantId === 'string' ? explicitTenantId.trim() : '';
  if (cleanExplicit && cleanExplicit !== 'undefined' && cleanExplicit !== 'null') {
    return cleanExplicit;
  }

  const fromProvider = getRegisteredTenantContext()?.id;
  if (fromProvider && typeof fromProvider === 'string' && fromProvider.trim()) {
    return fromProvider.trim();
  }

  if (typeof window !== 'undefined') {
    try {
      const stored =
        localStorage.getItem('current_tenant_id') ||
        sessionStorage.getItem('current_tenant_id') ||
        localStorage.getItem('tenantId');
      if (stored && stored !== 'undefined' && stored !== 'null') {
        return stored.trim();
      }
      if (isPlatformAdminSession()) {
        return XPOINT_PLATFORM_ADMIN_TENANT_ID;
      }
    } catch {
      // ignore storage restrictions
    }
  }

  return null;
}

export function resolveEngineBaseUrl(): string {
  const viteEnv = (import.meta as any)?.env;
  const envUrl = typeof viteEnv?.VITE_WHATSAPP_ENGINE_URL === 'string'
    ? viteEnv.VITE_WHATSAPP_ENGINE_URL.trim()
    : '';
  let activeUrl = '';
  try {
    activeUrl = getActiveEngineUrl()?.trim() || '';
  } catch {
    activeUrl = ENVIRONMENTS?.production?.url || '';
  }
  return (
    envUrl ||
    activeUrl ||
    'https://owckk0k8w8soo40w40owc4ss.69.62.92.212.sslip.io'
  ).replace(/\/+$/, '');
}

export async function resolveTenantGlobalApiKey(tenantId?: string | null): Promise<string | null> {
  const resolvedId = resolveActiveTenantId(tenantId);
  if (!resolvedId) return null;

  const storeCtx = getRegisteredTenantContext();
  if (storeCtx?.id === resolvedId) {
    const storeKey =
      (typeof storeCtx.global_api_key === 'string' && storeCtx.global_api_key.trim()) ||
      (typeof storeCtx.evolution_api_key === 'string' && storeCtx.evolution_api_key.trim()) ||
      '';
    if (storeKey) {
      tenantApiKeyCache.set(resolvedId, storeKey);
      return storeKey;
    }
  }

  const cached = tenantApiKeyCache.get(resolvedId);
  if (cached) return cached;

  try {
    const { data: compPrimary } = await supabase
      .from('companies')
      .select('global_api_key, evolution_api_key')
      .eq('id', resolvedId)
      .maybeSingle();
    const primaryKey =
      (typeof compPrimary?.global_api_key === 'string' && compPrimary.global_api_key.trim()) ||
      (typeof (compPrimary as any)?.evolution_api_key === 'string' &&
        String((compPrimary as any).evolution_api_key).trim()) ||
      '';
    if (primaryKey) {
      tenantApiKeyCache.set(resolvedId, primaryKey);
      return primaryKey;
    }
  } catch {
    // fallback to masterSupabase below
  }

  try {
    const { data: compFallback } = await masterSupabase
      .from('companies')
      .select('id, global_api_key, evolution_api_key')
      .eq('id', resolvedId)
      .maybeSingle();
    const fallbackKey =
      (typeof compFallback?.global_api_key === 'string' && compFallback.global_api_key.trim()) ||
      (typeof (compFallback as any)?.evolution_api_key === 'string' &&
        String((compFallback as any).evolution_api_key).trim()) ||
      '';
    if (fallbackKey) {
      tenantApiKeyCache.set(resolvedId, fallbackKey);
      return fallbackKey;
    }

    // Auto-heal legacy company rows that have NULL/empty global_api_key & evolution_api_key
    if (compFallback && resolvedId !== '00000000-0000-0000-0000-000000000000') {
      const generatedKey = crypto.randomUUID();
      let persistedKey = '';

      if (compFallback.global_api_key === null || compFallback.global_api_key === undefined) {
        const { data: healedRow } = await masterSupabase
          .from('companies')
          .update({ global_api_key: generatedKey })
          .eq('id', resolvedId)
          .is('global_api_key', null)
          .select('global_api_key')
          .maybeSingle();
        persistedKey =
          typeof healedRow?.global_api_key === 'string' ? healedRow.global_api_key.trim() : '';
      } else if (typeof compFallback.global_api_key === 'string') {
        const { data: healedEmptyRow } = await masterSupabase
          .from('companies')
          .update({ global_api_key: generatedKey })
          .eq('id', resolvedId)
          .eq('global_api_key', compFallback.global_api_key)
          .select('global_api_key')
          .maybeSingle();
        persistedKey =
          typeof healedEmptyRow?.global_api_key === 'string'
            ? healedEmptyRow.global_api_key.trim()
            : '';
      }

      if (!persistedKey) {
        const { data: racedRow } = await masterSupabase
          .from('companies')
          .select('global_api_key')
          .eq('id', resolvedId)
          .maybeSingle();
        persistedKey =
          typeof racedRow?.global_api_key === 'string' ? racedRow.global_api_key.trim() : '';
      }

      if (persistedKey) {
        tenantApiKeyCache.set(resolvedId, persistedKey);
        return persistedKey;
      }
    }
  } catch {
    // ignore transient lookup failure
  }

  return null;
}

export interface BuildEngineAuthHeadersOptions {
  includeContentType?: boolean;
  explicitApiKey?: string | null;
  isProbe?: boolean;
  extraHeaders?: Record<string, string>;
}

/**
 * Builds authenticated headers for Backend Node.js API Gateway requests:
 * - `Authorization: Bearer <jwt>` from `supabase.auth.getSession()` (when active)
 * - `x-api-key: <global_api_key>` (from tenantInfo / cached `companies` lookup / auto-healed per-tenant key)
 * - `x-tenant-id: <tenantId>`
 */
export async function buildEngineAuthHeaders(
  tenantId?: string | null,
  options: BuildEngineAuthHeadersOptions = {}
): Promise<Record<string, string>> {
  const { includeContentType = true, explicitApiKey, isProbe = false, extraHeaders } = options;
  const effectiveTenantId = resolveActiveTenantId(tenantId);

  const headers: Record<string, string> = {};
  if (includeContentType) {
    headers['Content-Type'] = 'application/json';
  }
  if (effectiveTenantId) {
    headers['x-tenant-id'] = effectiveTenantId;
  }

  try {
    const { data } = await supabase.auth.getSession();
    const token = data?.session?.access_token || null;
    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
    }
  } catch {
    // continue with x-api-key
  }

  const publicBundleKey =
    typeof (import.meta as any)?.env?.VITE_EVOLUTION_GLOBAL_API_KEY === 'string'
      ? (import.meta as any).env.VITE_EVOLUTION_GLOBAL_API_KEY.trim()
      : '';
  const trimmedExplicit = typeof explicitApiKey === 'string' ? explicitApiKey.trim() : '';
  const cleanExplicitKey =
    trimmedExplicit &&
    trimmedExplicit !== 'INTERNAL_KEY' &&
    trimmedExplicit !== '356c087d9-4073-4ceb-986a-09083992518c' &&
    (!publicBundleKey || trimmedExplicit !== publicBundleKey)
      ? trimmedExplicit
      : null;

  const resolvedApiKey =
    (effectiveTenantId ? await resolveTenantGlobalApiKey(effectiveTenantId) : null) ||
    cleanExplicitKey;

  if (resolvedApiKey) {
    headers['x-api-key'] = resolvedApiKey;
    headers['apikey'] = resolvedApiKey;
  }

  if (isProbe) {
    headers['x-devlogger-probe'] = '1';
  }

  if (extraHeaders) {
    Object.assign(headers, extraHeaders);
  }

  return headers;
}
