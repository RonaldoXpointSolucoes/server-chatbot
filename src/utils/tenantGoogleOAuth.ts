import { createClient, SupabaseClient } from '@supabase/supabase-js';

export const TENANT_GOOGLE_OAUTH_STORAGE_KEY = 'sb-tenant-rbac-google-oauth';
export const TENANT_GOOGLE_OAUTH_PENDING_KEY = 'tenant_rbac_google_oauth_pending';
export const TENANT_GOOGLE_OAUTH_RESULT_KEY = 'tenant_google_oauth_result';
export const TENANT_GOOGLE_OAUTH_CHANNEL_NAME = 'xpoint_tenant_google_oauth_channel';
export const TENANT_GOOGLE_OAUTH_WINDOW_NAME = 'xpoint_tenant_google_oauth';
export const TENANT_GOOGLE_OAUTH_PENDING_TTL_MS = 5 * 60 * 1000;
export const VERIFIED_GOOGLE_TICKET_PREFIX = 'xpgt_v1.';

export type TenantGoogleOAuthMode = 'login' | 'link_user' | 'link_self';

export interface TenantGoogleOAuthPendingState {
  mode: TenantGoogleOAuthMode;
  tenantId: string | null;
  targetUserId: string | null;
  returnPath: string;
  startedAt: number;
  nonce: string;
}

export interface TenantGoogleOAuthCallbackPayload {
  /** Holds either a Supabase OAuth `access_token` JWT or a signed server `verifiedTicket` (`xpgt_v1...`) */
  accessToken: string;
  verifiedTicket?: string | null;
  refreshToken: string | null;
  mode: TenantGoogleOAuthMode;
  tenantId: string | null;
  targetUserId: string | null;
  returnPath: string;
  fromPopup: boolean;
}

export interface VerifiedGoogleOAuthIdentity {
  authUserId: string;
  email: string;
  emailVerified: true;
  googleSub: string | null;
  fullName: string | null;
  avatarUrl: string | null;
}

export interface StartTenantGoogleOAuthOptions {
  mode: TenantGoogleOAuthMode;
  tenantId?: string | null;
  targetUserId?: string | null;
  returnPath?: string | null;
  supabaseUrl?: string;
  /** Force `/api/auth/google-start` (`true`) or direct Supabase `/auth/v1/authorize` (`false`) */
  useApiEndpoint?: boolean;
  windowRef?: Window;
  storageRef?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
  timeoutMs?: number;
}

export interface ConsumeTenantGoogleOAuthOptions {
  windowRef?: Window;
  storageRef?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
  hydrateSession?: boolean;
}

export interface VerifyGoogleIdentityOptions {
  authClient?: Pick<SupabaseClient, 'auth'>;
  supabaseUrl?: string;
  supabaseAnonKey?: string;
  apiOrigin?: string;
  fetchImpl?: typeof fetch;
}

function resolveEnvConfig(overrides?: {
  supabaseUrl?: string;
  supabaseAnonKey?: string;
}): {
  supabaseUrl: string;
  supabaseAnonKey: string;
  useApiGoogleOAuthEnv: string;
} {
  const metaEnv =
    typeof import.meta !== 'undefined' &&
    (import.meta as unknown as { env?: Record<string, unknown> }).env
      ? (import.meta as unknown as { env: Record<string, unknown> }).env
      : undefined;
  const nodeEnv =
    typeof globalThis !== 'undefined' &&
    (globalThis as unknown as { process?: { env?: Record<string, unknown> } }).process?.env
      ? (globalThis as unknown as { process: { env: Record<string, unknown> } }).process.env
      : undefined;

  const supabaseUrl = String(
    overrides?.supabaseUrl ?? metaEnv?.VITE_SUPABASE_URL ?? nodeEnv?.VITE_SUPABASE_URL ?? ''
  )
    .trim()
    .replace(/\/+$/, '');

  const supabaseAnonKey = String(
    overrides?.supabaseAnonKey ??
      metaEnv?.VITE_SUPABASE_ANON_KEY ??
      nodeEnv?.VITE_SUPABASE_ANON_KEY ??
      ''
  ).trim();

  const useApiGoogleOAuthEnv = String(
    metaEnv?.VITE_USE_API_GOOGLE_OAUTH ?? nodeEnv?.VITE_USE_API_GOOGLE_OAUTH ?? ''
  )
    .trim()
    .toLowerCase();

  return { supabaseUrl, supabaseAnonKey, useApiGoogleOAuthEnv };
}

function isValidMode(value: unknown): value is TenantGoogleOAuthMode {
  return value === 'login' || value === 'link_user' || value === 'link_self';
}

/**
 * Sanitizes a post-OAuth return path to prevent Open Redirect and script-URI injection.
 * Accepts ONLY single-leading-slash relative paths (`/...`) and rejects `//`, `/\`,
 * `http:`, `https:`, `javascript:`, `data:`, control characters, or non-string values.
 */
export function sanitizeReturnToPath(rawPath: unknown, fallbackPath = '/'): string {
  const safeFallback =
    typeof fallbackPath === 'string' &&
    fallbackPath.startsWith('/') &&
    !fallbackPath.startsWith('//') &&
    !fallbackPath.startsWith('/\\') &&
    !/[\u0000-\u001F\u007F]/.test(fallbackPath)
      ? fallbackPath
      : '/';

  if (typeof rawPath !== 'string') {
    return safeFallback;
  }

  const trimmed = rawPath.trim();
  if (!trimmed) {
    return safeFallback;
  }

  if (/[\u0000-\u001F\u007F\\]/.test(trimmed)) {
    return safeFallback;
  }

  if (!trimmed.startsWith('/') || trimmed.startsWith('//')) {
    return safeFallback;
  }

  const pathBeforeQueryOrHash = trimmed.split(/[?#]/)[0] || '/';
  if (/^\/+[a-zA-Z][a-zA-Z0-9+.-]*:/.test(pathBeforeQueryOrHash)) {
    return safeFallback;
  }

  return trimmed;
}

const memoryAuthStorage = new Map<string, string>();

const isolatedMemoryAwareStorage = {
  getItem(key: string): string | null {
    if (typeof window !== 'undefined' && window.localStorage) {
      try {
        return window.localStorage.getItem(key);
      } catch {
        // fallback to in-memory map
      }
    }
    return memoryAuthStorage.get(key) ?? null;
  },
  setItem(key: string, value: string): void {
    if (typeof window !== 'undefined' && window.localStorage) {
      try {
        window.localStorage.setItem(key, value);
        return;
      } catch {
        // fallback to in-memory map
      }
    }
    memoryAuthStorage.set(key, value);
  },
  removeItem(key: string): void {
    if (typeof window !== 'undefined' && window.localStorage) {
      try {
        window.localStorage.removeItem(key);
        return;
      } catch {
        // fallback to in-memory map
      }
    }
    memoryAuthStorage.delete(key);
  }
};

let isolatedTenantOAuthClient: SupabaseClient | null = null;
let isolatedClientUrlCache = '';

/**
 * Isolated Supabase Auth client (`storageKey: 'sb-tenant-rbac-google-oauth'`, `detectSessionInUrl: false`).
 * Linking a Google account inside `/settings/agents` or `/settings/account` NEVER overwrites
 * or signs out the administrator's active CRM session.
 */
export function getTenantGoogleOAuthSupabase(overrides?: {
  supabaseUrl?: string;
  supabaseAnonKey?: string;
}): SupabaseClient {
  const { supabaseUrl, supabaseAnonKey } = resolveEnvConfig(overrides);
  if (!supabaseUrl || !supabaseAnonKey) {
    throw new Error('Configuração VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY ausente.');
  }

  if (!isolatedTenantOAuthClient || isolatedClientUrlCache !== supabaseUrl) {
    isolatedClientUrlCache = supabaseUrl;
    isolatedTenantOAuthClient = createClient(supabaseUrl, supabaseAnonKey, {
      auth: {
        storageKey: TENANT_GOOGLE_OAUTH_STORAGE_KEY,
        storage: isolatedMemoryAwareStorage,
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
        flowType: 'implicit'
      }
    });
  }

  return isolatedTenantOAuthClient;
}

function resolveBrowserStorage(
  customStorage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>
): Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null {
  if (customStorage) return customStorage;
  if (typeof window !== 'undefined' && window.localStorage) {
    return window.localStorage;
  }
  return null;
}

export function readPendingTenantGoogleOAuth(
  customStorage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>,
  nowMs = Date.now()
): TenantGoogleOAuthPendingState | null {
  const storage = resolveBrowserStorage(customStorage);
  if (!storage) return null;

  try {
    const raw = storage.getItem(TENANT_GOOGLE_OAUTH_PENDING_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<TenantGoogleOAuthPendingState>;
    if (
      !parsed ||
      typeof parsed.startedAt !== 'number' ||
      nowMs - parsed.startedAt > TENANT_GOOGLE_OAUTH_PENDING_TTL_MS ||
      !isValidMode(parsed.mode)
    ) {
      storage.removeItem(TENANT_GOOGLE_OAUTH_PENDING_KEY);
      return null;
    }

    return {
      mode: parsed.mode,
      tenantId: parsed.tenantId ? String(parsed.tenantId).trim() : null,
      targetUserId: parsed.targetUserId ? String(parsed.targetUserId).trim() : null,
      returnPath: sanitizeReturnToPath(parsed.returnPath, '/'),
      startedAt: parsed.startedAt,
      nonce: typeof parsed.nonce === 'string' ? parsed.nonce : ''
    };
  } catch {
    return null;
  }
}

/**
 * Pure URL builder for `/api/auth/google-start` (Vercel Serverless 3-Provider OAuth Cascade).
 */
export function buildTenantApiGoogleStartUrl(params: {
  origin: string;
  deliveryMode: 'popup' | 'redirect';
  mode: TenantGoogleOAuthMode;
  tenantId?: string | null;
  targetUserId?: string | null;
  returnPath?: string | null;
}): { startUrl: string; safeReturnPath: string } {
  const defaultPath = params.mode === 'login' ? '/login' : '/settings/agents';
  const safeReturnPath = sanitizeReturnToPath(params.returnPath, defaultPath);

  const url = new URL('/api/auth/google-start', params.origin);
  url.searchParams.set('mode', params.deliveryMode);
  url.searchParams.set('intent', params.mode);
  url.searchParams.set('returnTo', safeReturnPath);
  if (params.tenantId && String(params.tenantId).trim()) {
    url.searchParams.set('tenantId', String(params.tenantId).trim());
  }
  if (params.targetUserId && String(params.targetUserId).trim()) {
    url.searchParams.set('targetUserId', String(params.targetUserId).trim());
  }

  return { startUrl: url.toString(), safeReturnPath };
}

/**
 * Pure URL builder for the direct Supabase GoTrue Google OAuth2 authorization endpoint.
 * Always includes `provider=google`, `prompt=select_account`, and `access_type=offline`.
 */
export function buildTenantGoogleAuthorizeUrl(params: {
  supabaseUrl: string;
  origin: string;
  mode: TenantGoogleOAuthMode;
  tenantId?: string | null;
  targetUserId?: string | null;
  returnPath?: string | null;
}): { authorizeUrl: string; callbackUrl: string; safeReturnPath: string } {
  const cleanSupabaseUrl = String(params.supabaseUrl || '').trim().replace(/\/+$/, '');
  if (!cleanSupabaseUrl) {
    throw new Error('Configuração VITE_SUPABASE_URL ausente para iniciar Google OAuth.');
  }

  const defaultPath = params.mode === 'login' ? '/login' : '/settings/agents';
  const safeReturnPath = sanitizeReturnToPath(params.returnPath, defaultPath);

  const cbUrl = new URL(safeReturnPath, params.origin);
  cbUrl.searchParams.set('tenant_oauth', '1');
  cbUrl.searchParams.set('oauth_mode', params.mode);
  if (params.tenantId && String(params.tenantId).trim()) {
    cbUrl.searchParams.set('tenant_id', String(params.tenantId).trim());
  }
  if (params.targetUserId && String(params.targetUserId).trim()) {
    cbUrl.searchParams.set('target_user_id', String(params.targetUserId).trim());
  }

  const callbackUrl = cbUrl.toString();
  const authorizeUrl =
    `${cleanSupabaseUrl}/auth/v1/authorize?provider=google` +
    `&redirect_to=${encodeURIComponent(callbackUrl)}` +
    `&prompt=select_account` +
    `&access_type=offline`;

  return { authorizeUrl, callbackUrl, safeReturnPath };
}

function shouldUseServerApiEndpoint(
  win: Pick<Window, 'location'>,
  explicitOption?: boolean,
  envFlag?: string
): boolean {
  if (typeof explicitOption === 'boolean') {
    return explicitOption;
  }
  if (envFlag === 'false') return false;
  if (envFlag === 'true') return true;

  let hostname = String(win.location?.hostname || '').trim().toLowerCase();
  if (!hostname && win.location?.origin) {
    try {
      hostname = new URL(win.location.origin).hostname.toLowerCase();
    } catch {
      hostname = '';
    }
  }

  return Boolean(hostname && hostname !== 'localhost' && hostname !== '127.0.0.1');
}

export function extractTenantGoogleOAuthTokens(
  hashStr: string,
  searchStr = ''
): {
  accessToken: string | null;
  verifiedTicket: string | null;
  refreshToken: string | null;
  errorDescription: string | null;
} {
  const cleanHash =
    typeof hashStr === 'string' && hashStr.startsWith('#')
      ? hashStr.slice(1)
      : String(hashStr || '');
  const hashParams = new URLSearchParams(cleanHash);

  const cleanSearch =
    typeof searchStr === 'string' && searchStr.startsWith('?')
      ? searchStr.slice(1)
      : String(searchStr || '');
  const searchParams = new URLSearchParams(cleanSearch);

  const rawAccess = hashParams.get('access_token');
  const rawTicket =
    searchParams.get('google_ticket') || hashParams.get('google_ticket');
  const refreshToken = hashParams.get('refresh_token');
  const rawErr =
    hashParams.get('error_description') ||
    hashParams.get('error') ||
    searchParams.get('error_description') ||
    searchParams.get('error');

  let errorDescription: string | null = null;
  if (rawErr) {
    try {
      errorDescription = decodeURIComponent(rawErr.replace(/\+/g, ' '));
    } catch {
      errorDescription = rawErr;
    }
  }

  const verifiedTicket = rawTicket && rawTicket.trim() ? rawTicket.trim() : null;
  const accessToken =
    rawAccess && rawAccess.trim() ? rawAccess.trim() : verifiedTicket;

  return {
    accessToken,
    verifiedTicket,
    refreshToken: refreshToken && refreshToken.trim() ? refreshToken.trim() : null,
    errorDescription
  };
}

/**
 * Checks whether the current location is a returning Tenant Google OAuth callback.
 */
export function isTenantGoogleOAuthCallbackLocation(
  loc?: Pick<Location, 'hash' | 'search' | 'pathname'> | null,
  customStorage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>
): boolean {
  const targetLoc = loc ?? (typeof window !== 'undefined' ? window.location : null);
  if (!targetLoc) return false;

  const hash = targetLoc.hash || '';
  const search = targetLoc.search || '';
  const hasOAuthTokensOrError =
    hash.includes('access_token=') ||
    hash.includes('error_description=') ||
    hash.includes('error=') ||
    search.includes('google_ticket=') ||
    search.includes('error_description=');
  const hasExplicitMarker =
    search.includes('tenant_oauth=1') || search.includes('google_ticket=');

  if (
    hasExplicitMarker &&
    (hasOAuthTokensOrError || readPendingTenantGoogleOAuth(customStorage) !== null)
  ) {
    return true;
  }

  if (hasOAuthTokensOrError && readPendingTenantGoogleOAuth(customStorage) !== null) {
    return true;
  }

  return false;
}

function buildScrubbedLocationUrl(loc: Pick<Location, 'pathname' | 'search'>): string {
  const pathname = sanitizeReturnToPath(loc.pathname || '/', '/');
  const rawSearch = loc.search || '';
  if (!rawSearch) return pathname;

  const params = new URLSearchParams(
    rawSearch.startsWith('?') ? rawSearch.slice(1) : rawSearch
  );
  params.delete('tenant_oauth');
  params.delete('oauth_mode');
  params.delete('tenant_id');
  params.delete('target_user_id');
  params.delete('google_ticket');
  params.delete('error');
  params.delete('error_code');
  params.delete('error_description');

  const remaining = params.toString();
  return remaining ? `${pathname}?${remaining}` : pathname;
}

/**
 * Consumes a returning Google OAuth callback (`#access_token` OR `?google_ticket=xpgt_v1...`):
 * - Immediately scrubs URL hash and transient OAuth query params via `history.replaceState`
 * - Relays via `postMessage` + `BroadcastChannel` + `localStorage` and closes popup when `isPopup`
 * - Or returns the payload directly in same-tab mode.
 */
export async function consumeTenantGoogleOAuthCallback(
  options?: ConsumeTenantGoogleOAuthOptions
): Promise<{
  payload: TenantGoogleOAuthCallbackPayload | null;
  error: string | null;
  handledInPopup: boolean;
}> {
  const win = options?.windowRef ?? (typeof window !== 'undefined' ? window : undefined);
  if (!win || !win.location) {
    return { payload: null, error: null, handledInPopup: false };
  }

  const storage = resolveBrowserStorage(options?.storageRef ?? win.localStorage);
  const { accessToken, verifiedTicket, refreshToken, errorDescription } =
    extractTenantGoogleOAuthTokens(win.location.hash || '', win.location.search || '');

  if (!accessToken && !errorDescription) {
    return { payload: null, error: null, handledInPopup: false };
  }

  const pending = readPendingTenantGoogleOAuth(storage ?? undefined);
  const searchParams = new URLSearchParams(
    (win.location.search || '').startsWith('?')
      ? win.location.search.slice(1)
      : win.location.search || ''
  );

  const rawMode = searchParams.get('oauth_mode') || pending?.mode || 'login';
  const mode: TenantGoogleOAuthMode = isValidMode(rawMode) ? rawMode : 'login';
  const tenantId = searchParams.get('tenant_id') || pending?.tenantId || null;
  const targetUserId = searchParams.get('target_user_id') || pending?.targetUserId || null;
  const returnPath = sanitizeReturnToPath(
    pending?.returnPath || win.location.pathname || '/',
    '/'
  );

  const isPopup =
    Boolean(win.opener && win.opener !== win) ||
    win.name === TENANT_GOOGLE_OAUTH_WINDOW_NAME;

  try {
    const cleanUrl = buildScrubbedLocationUrl(win.location);
    const docTitle = typeof document !== 'undefined' ? document.title : '';
    win.history?.replaceState?.({}, docTitle, cleanUrl);
  } catch {
    // ignore history errors
  }

  try {
    storage?.removeItem(TENANT_GOOGLE_OAUTH_PENDING_KEY);
  } catch {
    // ignore storage errors
  }

  const relayToParent = (envelope: Record<string, unknown>) => {
    try {
      win.opener?.postMessage(envelope, win.location.origin);
    } catch {
      // ignore cross-window errors
    }
    try {
      if (typeof BroadcastChannel !== 'undefined') {
        const bc = new BroadcastChannel(TENANT_GOOGLE_OAUTH_CHANNEL_NAME);
        bc.postMessage(envelope);
        bc.close();
      }
    } catch {
      // ignore BroadcastChannel unsupported
    }
    try {
      storage?.setItem(TENANT_GOOGLE_OAUTH_RESULT_KEY, JSON.stringify(envelope));
    } catch {
      // ignore storage quota errors
    }
  };

  if (errorDescription) {
    if (isPopup) {
      relayToParent({
        type: 'XPOINT_TENANT_GOOGLE_OAUTH_ERROR',
        error: errorDescription,
        ts: Date.now()
      });
      setTimeout(() => {
        try {
          win.close();
        } catch {
          // ignore
        }
      }, 120);
      return { payload: null, error: errorDescription, handledInPopup: true };
    }
    return { payload: null, error: errorDescription, handledInPopup: false };
  }

  if (!accessToken) {
    return { payload: null, error: null, handledInPopup: false };
  }

  if (
    options?.hydrateSession !== false &&
    refreshToken &&
    !accessToken.startsWith(VERIFIED_GOOGLE_TICKET_PREFIX)
  ) {
    try {
      const client = getTenantGoogleOAuthSupabase();
      await client.auth.setSession({
        access_token: accessToken,
        refresh_token: refreshToken
      });
    } catch {
      // Isolated client verification works directly via `getUser(accessToken)`
    }
  }

  const callbackPayload: TenantGoogleOAuthCallbackPayload = {
    accessToken,
    verifiedTicket,
    refreshToken,
    mode,
    tenantId,
    targetUserId,
    returnPath,
    fromPopup: isPopup
  };

  if (isPopup) {
    relayToParent({
      type: 'XPOINT_TENANT_GOOGLE_OAUTH_SUCCESS',
      payload: callbackPayload,
      ts: Date.now()
    });
    setTimeout(() => {
      try {
        win.close();
      } catch {
        // ignore
      }
    }, 100);
    return { payload: callbackPayload, error: null, handledInPopup: true };
  }

  return { payload: callbackPayload, error: null, handledInPopup: false };
}

/**
 * Initiates 1-Click Google OAuth2 authentication or account linking (ZERO manual email input).
 * - On production / Vercel domains: navigates popup synchronously to `/api/auth/google-start?mode=popup...`
 *   (with automatic same-tab fallback to `?mode=redirect...` when popups are blocked).
 * - On localhost Vite dev (unless `useApiEndpoint: true`): navigates popup synchronously to
 *   `${SUPABASE_URL}/auth/v1/authorize?provider=google&prompt=select_account&access_type=offline`.
 */
export function startTenantGoogleOAuth(
  options: StartTenantGoogleOAuthOptions
): Promise<TenantGoogleOAuthCallbackPayload | null> {
  if (!options || !isValidMode(options.mode)) {
    return Promise.reject(new Error('Modo de autenticação Google OAuth inválido.'));
  }

  const win = options.windowRef ?? (typeof window !== 'undefined' ? window : undefined);
  if (!win || !win.location) {
    return Promise.reject(
      new Error('Ambiente de navegador indisponível para abrir Google OAuth.')
    );
  }

  const { supabaseUrl, useApiGoogleOAuthEnv } = resolveEnvConfig({
    supabaseUrl: options.supabaseUrl
  });

  const defaultReturnPath = sanitizeReturnToPath(
    win.location.pathname
      ? `${win.location.pathname}${win.location.search || ''}`
      : '/',
    options.mode === 'login' ? '/login' : '/settings/agents'
  );

  const useServerApi = shouldUseServerApiEndpoint(
    win,
    options.useApiEndpoint,
    useApiGoogleOAuthEnv
  );

  let popupUrl = '';
  let redirectFallbackUrl = '';
  let safeReturnPath = defaultReturnPath;

  if (useServerApi) {
    const popupBuilt = buildTenantApiGoogleStartUrl({
      origin: win.location.origin,
      deliveryMode: 'popup',
      mode: options.mode,
      tenantId: options.tenantId ?? null,
      targetUserId: options.targetUserId ?? null,
      returnPath: options.returnPath ?? defaultReturnPath
    });
    const redirectBuilt = buildTenantApiGoogleStartUrl({
      origin: win.location.origin,
      deliveryMode: 'redirect',
      mode: options.mode,
      tenantId: options.tenantId ?? null,
      targetUserId: options.targetUserId ?? null,
      returnPath: options.returnPath ?? defaultReturnPath
    });
    popupUrl = popupBuilt.startUrl;
    redirectFallbackUrl = redirectBuilt.startUrl;
    safeReturnPath = popupBuilt.safeReturnPath;
  } else {
    if (!supabaseUrl) {
      return Promise.reject(new Error('Configuração VITE_SUPABASE_URL ausente.'));
    }
    const supaBuilt = buildTenantGoogleAuthorizeUrl({
      supabaseUrl,
      origin: win.location.origin,
      mode: options.mode,
      tenantId: options.tenantId ?? null,
      targetUserId: options.targetUserId ?? null,
      returnPath: options.returnPath ?? defaultReturnPath
    });
    popupUrl = supaBuilt.authorizeUrl;
    redirectFallbackUrl = supaBuilt.authorizeUrl;
    safeReturnPath = supaBuilt.safeReturnPath;
  }

  const storage = resolveBrowserStorage(options.storageRef ?? win.localStorage);
  const nonce = Math.random().toString(36).slice(2, 12);
  const pendingState: TenantGoogleOAuthPendingState = {
    mode: options.mode,
    tenantId: options.tenantId ? String(options.tenantId).trim() : null,
    targetUserId: options.targetUserId ? String(options.targetUserId).trim() : null,
    returnPath: safeReturnPath,
    startedAt: Date.now(),
    nonce
  };

  try {
    storage?.removeItem(TENANT_GOOGLE_OAUTH_RESULT_KEY);
    storage?.setItem(TENANT_GOOGLE_OAUTH_PENDING_KEY, JSON.stringify(pendingState));
  } catch {
    // proceed even if storage is restricted
  }

  const width = 520;
  const height = 660;
  const screenX = typeof win.screenX === 'number' ? win.screenX : 0;
  const screenY = typeof win.screenY === 'number' ? win.screenY : 0;
  const outerW =
    typeof win.outerWidth === 'number' && win.outerWidth > 0 ? win.outerWidth : 1280;
  const outerH =
    typeof win.outerHeight === 'number' && win.outerHeight > 0 ? win.outerHeight : 800;
  const left = Math.max(0, Math.round(screenX + (outerW - width) / 2));
  const top = Math.max(0, Math.round(screenY + (outerH - height) / 2));

  // 100% SYNCHRONOUS popup invocation in the click handler call stack
  const popup = win.open(
    popupUrl,
    TENANT_GOOGLE_OAUTH_WINDOW_NAME,
    `width=${width},height=${height},left=${left},top=${top},menubar=no,toolbar=no,location=yes,status=no,resizable=yes,scrollbars=yes`
  );

  // Instant same-tab redirect fallback (`?mode=redirect...`) for mobile PWAs, WebViews, or strict popup blockers
  if (!popup || popup.closed || typeof popup.closed === 'undefined') {
    win.location.assign(redirectFallbackUrl);
    return Promise.resolve(null);
  }

  try {
    popup.focus();
  } catch {
    // ignore
  }

  const ttlMs =
    typeof options.timeoutMs === 'number' && options.timeoutMs > 0
      ? options.timeoutMs
      : TENANT_GOOGLE_OAUTH_PENDING_TTL_MS;

  return new Promise<TenantGoogleOAuthCallbackPayload | null>((resolve, reject) => {
    let settled = false;
    let bc: BroadcastChannel | null = null;

    const cleanup = () => {
      win.removeEventListener?.('message', onWindowMessage);
      win.removeEventListener?.('storage', onStorageEvent);
      clearInterval(closeWatchTimer);
      clearTimeout(globalTimeout);
      if (bc) {
        try {
          bc.close();
        } catch {
          // ignore
        }
      }
    };

    const handleEnvelope = (rawEnvelope: unknown) => {
      if (settled || !rawEnvelope || typeof rawEnvelope !== 'object') return;
      const envelope = rawEnvelope as {
        type?: string;
        payload?: Partial<TenantGoogleOAuthCallbackPayload>;
        error?: string;
      };

      const resolvedToken =
        envelope.payload?.accessToken || envelope.payload?.verifiedTicket || '';

      if (envelope.type === 'XPOINT_TENANT_GOOGLE_OAUTH_SUCCESS' && resolvedToken) {
        settled = true;
        cleanup();
        try {
          storage?.removeItem(TENANT_GOOGLE_OAUTH_RESULT_KEY);
          storage?.removeItem(TENANT_GOOGLE_OAUTH_PENDING_KEY);
        } catch {
          // ignore
        }
        resolve({
          accessToken: resolvedToken,
          verifiedTicket: envelope.payload?.verifiedTicket ?? null,
          refreshToken: envelope.payload?.refreshToken ?? null,
          mode: isValidMode(envelope.payload?.mode) ? envelope.payload!.mode : options.mode,
          tenantId: envelope.payload?.tenantId ?? pendingState.tenantId,
          targetUserId: envelope.payload?.targetUserId ?? pendingState.targetUserId,
          returnPath: sanitizeReturnToPath(
            envelope.payload?.returnPath ?? safeReturnPath,
            safeReturnPath
          ),
          fromPopup: true
        });
      } else if (envelope.type === 'XPOINT_TENANT_GOOGLE_OAUTH_ERROR') {
        settled = true;
        cleanup();
        try {
          storage?.removeItem(TENANT_GOOGLE_OAUTH_RESULT_KEY);
          storage?.removeItem(TENANT_GOOGLE_OAUTH_PENDING_KEY);
        } catch {
          // ignore
        }
        reject(new Error(envelope.error || 'Falha ao autenticar com Conta Google.'));
      }
    };

    const onWindowMessage = (ev: MessageEvent) => {
      if (ev.origin !== win.location.origin) return;
      handleEnvelope(ev.data);
    };

    const onStorageEvent = (ev: StorageEvent) => {
      if (ev.key === TENANT_GOOGLE_OAUTH_RESULT_KEY && ev.newValue) {
        try {
          handleEnvelope(JSON.parse(ev.newValue));
        } catch {
          // ignore malformed JSON
        }
      }
    };

    win.addEventListener?.('message', onWindowMessage);
    win.addEventListener?.('storage', onStorageEvent);

    try {
      if (typeof BroadcastChannel !== 'undefined') {
        bc = new BroadcastChannel(TENANT_GOOGLE_OAUTH_CHANNEL_NAME);
        bc.onmessage = (ev) => handleEnvelope(ev.data);
      }
    } catch {
      // ignore if BroadcastChannel unavailable
    }

    const closeWatchTimer = setInterval(() => {
      try {
        const storedRaw = storage?.getItem(TENANT_GOOGLE_OAUTH_RESULT_KEY);
        if (storedRaw) {
          handleEnvelope(JSON.parse(storedRaw));
          return;
        }
      } catch {
        // ignore
      }

      if (popup.closed && !settled) {
        setTimeout(() => {
          if (settled) return;
          try {
            const lateRaw = storage?.getItem(TENANT_GOOGLE_OAUTH_RESULT_KEY);
            if (lateRaw) {
              handleEnvelope(JSON.parse(lateRaw));
              return;
            }
          } catch {
            // ignore
          }
          settled = true;
          cleanup();
          try {
            storage?.removeItem(TENANT_GOOGLE_OAUTH_PENDING_KEY);
          } catch {
            // ignore
          }
          reject(
            new Error('Janela de login Google fechada antes de concluir a autenticação.')
          );
        }, 450);
      }
    }, 400);

    const globalTimeout = setTimeout(() => {
      if (!settled) {
        settled = true;
        cleanup();
        try {
          storage?.removeItem(TENANT_GOOGLE_OAUTH_PENDING_KEY);
        } catch {
          // ignore
        }
        reject(
          new Error(
            'Tempo limite excedido para autenticação com Conta Google. Tente novamente.'
          )
        );
      }
    }, ttlMs);
  });
}

/**
 * Verifies EITHER:
 * 1. A server-signed `verifiedTicket` (`xpgt_v1.<payload>.<sig>`) against `POST /api/auth/google-ticket`
 * 2. A Supabase OAuth `accessToken` JWT against Supabase Auth (`auth.getUser(accessToken)`)
 * Rejects forged, expired, non-Google, or unverified tokens.
 */
export async function verifyGoogleOAuthIdentity(
  accessTokenOrTicket: string,
  options?: VerifyGoogleIdentityOptions
): Promise<VerifiedGoogleOAuthIdentity> {
  const token = typeof accessTokenOrTicket === 'string' ? accessTokenOrTicket.trim() : '';
  if (!token) {
    throw new Error('Token de acesso Google OAuth ausente ou inválido.');
  }

  // Branch 1: Server-signed HMAC ticket minted by `/api/auth/google-callback`
  if (token.startsWith(VERIFIED_GOOGLE_TICKET_PREFIX)) {
    const fetchFn = options?.fetchImpl ?? globalThis.fetch;
    if (typeof fetchFn !== 'function') {
      throw new Error('Cliente HTTP indisponível para verificar ticket Google OAuth.');
    }
    const baseOrigin =
      options?.apiOrigin ??
      (typeof window !== 'undefined' && window.location?.origin
        ? window.location.origin
        : '');
    const verifyUrl = baseOrigin
      ? `${baseOrigin.replace(/\/+$/, '')}/api/auth/google-ticket`
      : '/api/auth/google-ticket';

    const res = await fetchFn(verifyUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ticket: token })
    });

    const body = await res.json().catch(() => null);
    if (!res.ok || !body?.valid || !body?.identity) {
      throw new Error(
        body?.error || 'Ticket Google OAuth inválido ou expirado na verificação do servidor.'
      );
    }

    const idData = body.identity;
    const email = String(idData.email || '').trim().toLowerCase();
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || idData.emailVerified !== true) {
      throw new Error('A Conta Google autenticada não possui e-mail verificado válido.');
    }

    return {
      authUserId: String(idData.authUserId || `google:${idData.googleSub || email}`),
      email,
      emailVerified: true,
      googleSub: idData.googleSub ? String(idData.googleSub) : null,
      fullName: idData.fullName ? String(idData.fullName) : null,
      avatarUrl: idData.avatarUrl ? String(idData.avatarUrl) : null
    };
  }

  // Branch 2: Supabase Auth JWT (`accessToken`)
  const client =
    options?.authClient ??
    getTenantGoogleOAuthSupabase({
      supabaseUrl: options?.supabaseUrl,
      supabaseAnonKey: options?.supabaseAnonKey
    });

  const { data, error } = await client.auth.getUser(token);
  if (error || !data?.user) {
    throw new Error(
      error?.message
        ? `Token Google inválido ou expirado: ${error.message}`
        : 'Não foi possível verificar a identidade Google no servidor.'
    );
  }

  const user = data.user;
  const identities = Array.isArray(user.identities) ? user.identities : [];
  const googleIdentity = identities.find(
    (id) => String(id?.provider || '').toLowerCase() === 'google'
  );

  const appProvider = String(user.app_metadata?.provider || '').toLowerCase();
  const appProviders = Array.isArray(user.app_metadata?.providers)
    ? user.app_metadata.providers.map((p: unknown) => String(p || '').toLowerCase())
    : [];

  const hasGoogleProviderEvidence =
    Boolean(googleIdentity) || appProvider === 'google' || appProviders.includes('google');

  if (!hasGoogleProviderEvidence) {
    throw new Error('A sessão autenticada não corresponde a uma Conta Google verificada.');
  }

  const identityData =
    googleIdentity?.identity_data && typeof googleIdentity.identity_data === 'object'
      ? (googleIdentity.identity_data as Record<string, unknown>)
      : {};
  const userMeta =
    user.user_metadata && typeof user.user_metadata === 'object'
      ? (user.user_metadata as Record<string, unknown>)
      : {};

  const email = String(identityData.email ?? user.email ?? userMeta.email ?? '')
    .trim()
    .toLowerCase();

  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error('A Conta Google autenticada não retornou um endereço de e-mail válido.');
  }

  const explicitlyUnverified =
    identityData.email_verified === false || userMeta.email_verified === false;

  const isVerified =
    !explicitlyUnverified &&
    (identityData.email_verified === true ||
      userMeta.email_verified === true ||
      Boolean(user.email_confirmed_at));

  if (!isVerified) {
    throw new Error('A Conta Google informada não possui e-mail verificado pelo Google.');
  }

  const rawSub =
    identityData.sub ??
    identityData.provider_id ??
    googleIdentity?.id ??
    userMeta.sub ??
    userMeta.provider_id ??
    null;
  const googleSub =
    rawSub !== null && rawSub !== undefined && String(rawSub).trim()
      ? String(rawSub).trim()
      : null;

  const rawFullName =
    identityData.full_name ??
    identityData.name ??
    userMeta.full_name ??
    userMeta.name ??
    null;
  const fullName =
    rawFullName !== null && rawFullName !== undefined && String(rawFullName).trim()
      ? String(rawFullName).trim()
      : null;

  const rawAvatar =
    identityData.avatar_url ??
    identityData.picture ??
    userMeta.avatar_url ??
    userMeta.picture ??
    null;
  const avatarUrl =
    rawAvatar !== null && rawAvatar !== undefined && String(rawAvatar).trim()
      ? String(rawAvatar).trim()
      : null;

  return {
    authUserId: String(user.id),
    email,
    emailVerified: true,
    googleSub,
    fullName,
    avatarUrl
  };
}
