import {
  isTransientNetworkFetchMessage,
  isSupabaseRetryScopeActive
} from '../utils/devLoggerNetworkFilter.mjs';
import {
  shouldSuppressTelemetryNoise,
  inferSubsystem,
  buildTelemetryFingerprint
} from './noisePolicy.ts';
import type { TelemetrySubsystem } from './noisePolicy.ts';

export interface CoreTelemetryEvent {
  level?: 'error' | 'warn' | 'info' | 'success';
  subsystem?: TelemetrySubsystem;
  code?: string;
  message: string;
  source?: string;
  tenantId?: string | null;
  instanceId?: string | null;
  httpStatus?: number;
  endpoint?: string;
  method?: string;
  nodeId?: string;
  waPlatform?: string;
  traceId?: string;
  origin?: 'fetch_interceptor' | 'ui_handler' | 'backend_sync' | 'global_trap' | 'error_boundary';
  severity?: 'critical' | 'high' | 'medium' | 'low';
  requiresAction?: boolean;
  timestamp?: string;
  firstSeen?: string;
  lastSeen?: string;
  occurrences?: number;
  skipPersist?: boolean;
  details?: any;
}

export function extractHeaderValue(
  headersInit: HeadersInit | undefined | null,
  headerName: string
): string | null {
  if (!headersInit) return null;
  const target = headerName.toLowerCase();
  try {
    if (typeof Headers !== 'undefined' && headersInit instanceof Headers) {
      return headersInit.get(headerName) || headersInit.get(target);
    }
    if (typeof (headersInit as any).get === 'function') {
      return (headersInit as any).get(headerName) || (headersInit as any).get(target);
    }
    if (Array.isArray(headersInit)) {
      const found = headersInit.find(([k]) => String(k).toLowerCase() === target);
      return found ? String(found[1]) : null;
    }
    if (typeof headersInit === 'object') {
      for (const [k, v] of Object.entries(headersInit)) {
        if (k.toLowerCase() === target && v !== undefined && v !== null) {
          return String(v);
        }
      }
    }
  } catch {
    return null;
  }
  return null;
}

export function isDevLoggerProbeRequest(input: any, init?: RequestInit): boolean {
  const fromReq =
    input && typeof input === 'object' && input.headers
      ? extractHeaderValue(input.headers, 'x-devlogger-probe') ||
        extractHeaderValue(input.headers, 'x-asts-test')
      : null;
  if (fromReq === '1' || fromReq === 'true') return true;

  const fromInit = init?.headers
    ? extractHeaderValue(init.headers, 'x-devlogger-probe') ||
      extractHeaderValue(init.headers, 'x-asts-test')
    : null;
  return fromInit === '1' || fromInit === 'true';
}

export interface ClassifyFetchAbortInput {
  error: any;
  signal?: AbortSignal | null;
  elapsedMs: number;
  method?: string;
  url?: string;
  configuredTimeoutMs?: number;
}

/**
 * Distinguishes real HTTP timeouts (AbortSignal.timeout or AbortController setTimeout)
 * from genuine rapid user navigation / component unmount aborts.
 */
export function classifyFetchAbort(input: ClassifyFetchAbortInput): {
  isAbort: boolean;
  isTimeout: boolean;
} {
  const { error, signal, elapsedMs, method = 'GET', configuredTimeoutMs } = input;
  const errName = String(error?.name || '');
  const errMsg = String(error?.message || '');
  const reason = (signal as any)?.reason;
  const reasonName = String(reason?.name || '');
  const reasonMsg = typeof reason === 'string' ? reason : String(reason?.message || '');

  const explicitTimeout =
    errName === 'TimeoutError' ||
    reasonName === 'TimeoutError' ||
    /\b(?:timeout|timed?\s*out|tempo limite)\b/i.test(`${errMsg} ${reasonMsg}`);

  if (explicitTimeout) {
    return { isAbort: true, isTimeout: true };
  }

  const isAbortSignal =
    errName === 'AbortError' ||
    Boolean(signal?.aborted) ||
    /\bsignal is aborted\b|\boperation was aborted\b|\baborted\b/i.test(errMsg);

  if (!isAbortSignal) {
    return { isAbort: false, isTimeout: false };
  }

  if (/\b(?:unmount|navigation|cancel|cleanup|user)\b/i.test(reasonMsg)) {
    return { isAbort: true, isTimeout: false };
  }

  if (typeof configuredTimeoutMs === 'number' && configuredTimeoutMs > 0) {
    return { isAbort: true, isTimeout: elapsedMs >= Math.max(50, configuredTimeoutMs - 80) };
  }

  const upperMethod = String(method || 'GET').toUpperCase();
  const thresholdMs = upperMethod === 'GET' ? 1500 : 1000;
  return {
    isAbort: true,
    isTimeout: elapsedMs >= thresholdMs
  };
}

export interface InspectApiJsonResult {
  isLogicalError: boolean;
  errorMessage?: string;
  code?: string;
  subsystem?: TelemetrySubsystem;
  httpStatus?: number;
  waPlatform?: string;
  savedLocally?: boolean;
}

/**
 * Inspects parsed JSON bodies from HTTP 200 `/api/*` responses to catch logical errors
 * (`{ ok: false }`, `{ success: false }`, or proxy `{ status: >= 400 }`) while skipping
 * benign `{ skipped: true }` presence no-ops.
 */
export function inspectLogicalApiJsonBody(url: string, body: any): InspectApiJsonResult {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { isLogicalError: false };
  }

  if (body.skipped === true) {
    return { isLogicalError: false };
  }

  const isApiRoute =
    /\/api\/v\d+\//i.test(url) || /^\/api\//i.test(url) || url.includes('/api/');
  if (!isApiRoute) {
    return { isLogicalError: false };
  }

  const explicitOkFalse = body.ok === false || body.success === false;
  const proxyBadStatus =
    typeof body.status === 'number' && body.status >= 400 && !('ok' in body && body.ok === true);

  if (!explicitOkFalse && !proxyBadStatus) {
    return { isLogicalError: false };
  }

  const rawErr =
    (typeof body.error === 'string' && body.error) ||
    (typeof body.message === 'string' && body.message) ||
    (body.error && typeof body.error === 'object'
      ? body.error.message || body.error.error || JSON.stringify(body.error)
      : '') ||
    (proxyBadStatus ? `Proxy retornou status HTTP ${body.status}` : 'Falha lógica na API');

  const subsystem = inferSubsystem({
    explicitSubsystem: body.subsystem,
    message: rawErr,
    url,
    code: body.code
  });

  return {
    isLogicalError: true,
    errorMessage: rawErr,
    code: typeof body.code === 'string' ? body.code : undefined,
    subsystem,
    httpStatus: typeof body.status === 'number' ? body.status : 200,
    waPlatform: typeof body.waPlatform === 'string' ? body.waPlatform : undefined,
    savedLocally: Boolean(body.savedLocally)
  };
}

function isSelfTelemetryWriteUrl(url: string, method: string): boolean {
  const upper = method.toUpperCase();
  if (url.includes('/rest/v1/system_logs') && upper !== 'GET') return true;
  if (url.includes('/api/v1/system/logs/error')) return true;
  if (url.includes('/api/v1/ai/analyze-logs')) return true;
  return false;
}

function sanitizeRequestPayloadPreview(rawBody: any): any {
  if (!rawBody) return undefined;
  if (typeof rawBody === 'string') {
    if (rawBody.includes('data:image') || rawBody.length > 600) {
      return `${rawBody.slice(0, 240)}... [Payload truncado]`;
    }
    try {
      return JSON.parse(rawBody);
    } catch {
      return rawBody;
    }
  }
  return undefined;
}

function summarizePath(rawUrl: string): string {
  try {
    if (rawUrl.startsWith('http://') || rawUrl.startsWith('https://')) {
      const parsed = new URL(rawUrl);
      return parsed.pathname;
    }
  } catch {
    // fallback below
  }
  return rawUrl.split('?')[0];
}

export interface InstrumentedFetchOptions {
  onTransientNetworkAnomaly?: (ts: number) => void;
  now?: () => number;
}

/**
 * Wraps any `fetch` implementation to capture `!response.ok` (including `/invoke` 4xx/5xx and
 * relative `/api/*`), HTTP 200 logical API errors (`{ ok: false }` / `{ success: false }` / proxy `{ status >= 400 }`),
 * and real `AbortController` HTTP timeouts, while skipping explicit `x-devlogger-probe: 1` health probes.
 */
export function createInstrumentedFetch(
  baseFetch: typeof fetch,
  emit: (event: CoreTelemetryEvent) => void,
  options: InstrumentedFetchOptions = {}
): typeof fetch {
  const nowFn = options.now || Date.now;

  return async (...args: Parameters<typeof fetch>): Promise<Response> => {
    const firstArg = args[0] as any;
    const requestOptions = (args[1] || {}) as RequestInit;
    const url =
      typeof firstArg === 'string'
        ? firstArg
        : typeof firstArg?.url === 'string'
          ? firstArg.url
          : '';
    const method = String(
      requestOptions.method || (typeof firstArg?.method === 'string' ? firstArg.method : 'GET')
    ).toUpperCase();

    if (
      !url ||
      isDevLoggerProbeRequest(firstArg, requestOptions) ||
      isSelfTelemetryWriteUrl(url, method)
    ) {
      return baseFetch(...args);
    }

    const signal: AbortSignal | null =
      requestOptions.signal ||
      (firstArg && typeof firstArg === 'object' ? firstArg.signal : null) ||
      null;
    const startMs = nowFn();

    try {
      const response = await baseFetch(...args);
      const durationMs = Math.max(0, nowFn() - startMs);

      if (!response.ok) {
        if (
          url.includes('supabase.co') &&
          response.status >= 500 &&
          isSupabaseRetryScopeActive(method, url)
        ) {
          return response;
        }
        if (url.includes('/wacalls/') || url.includes('/realtime/v1')) {
          return response;
        }

        let detailsText = '';
        let parsedJson: any = null;
        try {
          const rawText = await response.clone().text();
          detailsText =
            rawText.length > 700 ? `${rawText.slice(0, 700)}... [Truncado]` : rawText;
          if (rawText.trim().startsWith('{')) {
            parsedJson = JSON.parse(rawText);
          }
        } catch {
          // ignore body clone failure
        }

        if (response.status === 406 && detailsText.includes('PGRST116')) {
          return response;
        }
        if (
          response.status === 404 &&
          detailsText.includes('PGRST205') &&
          url.includes('/cash_reconciliation_')
        ) {
          return response;
        }

        const errCode =
          parsedJson?.code ||
          detailsText.match(/\b(PGRST\d+|42703|42501|23503|23505|WABIZ_[A-Z_]+)\b/)?.[1] ||
          `HTTP_${response.status}`;

        const errDetailMsg =
          parsedJson?.error ||
          parsedJson?.message ||
          (detailsText ? detailsText.slice(0, 220) : '');

        const subsystem = inferSubsystem({
          explicitSubsystem: parsedJson?.subsystem,
          message: `${errCode} ${errDetailMsg}`,
          url,
          code: errCode
        });

        const sourceLabel = url.includes('supabase.co')
          ? 'Supabase REST'
          : url.includes('/api/')
            ? 'API Gateway'
            : 'Fetch HTTP';

        emit({
          level: 'error',
          subsystem,
          code: errCode,
          httpStatus: response.status,
          endpoint: url,
          method,
          origin: 'fetch_interceptor',
          source: sourceLabel,
          waPlatform: parsedJson?.waPlatform,
          severity: response.status >= 500 ? 'critical' : 'high',
          requiresAction:
            response.status >= 500 || response.status === 401 || response.status === 403,
          message: `HTTP ${response.status} (${method} ${summarizePath(url)})${
            errDetailMsg ? `: ${errDetailMsg}` : ''
          }`,
          details: {
            url,
            method,
            status: response.status,
            durationMs,
            code: errCode,
            route: typeof window !== 'undefined' ? window.location.pathname : undefined,
            payload: sanitizeRequestPayloadPreview(requestOptions.body),
            response: parsedJson || detailsText
          }
        });

        return response;
      }

      const contentType = response.headers?.get?.('content-type') || '';
      if (
        (url.includes('/api/') || url.startsWith('/api/')) &&
        !url.includes('/system/logs/') &&
        !url.includes('/diagnostics/') &&
        (contentType.includes('application/json') || !contentType)
      ) {
        try {
          const clonedJson = await response.clone().json();
          const inspection = inspectLogicalApiJsonBody(url, clonedJson);
          if (inspection.isLogicalError) {
            emit({
              level: inspection.savedLocally ? 'warn' : 'error',
              subsystem: inspection.subsystem,
              code: inspection.code || 'API_LOGICAL_ERROR',
              httpStatus: inspection.httpStatus || response.status,
              endpoint: url,
              method,
              origin: 'fetch_interceptor',
              source: 'API Gateway (Logical)',
              waPlatform: inspection.waPlatform,
              severity: inspection.savedLocally ? 'medium' : 'high',
              requiresAction: !inspection.savedLocally,
              message: `[${inspection.code || 'API_ERROR'}] ${method} ${summarizePath(url)}: ${
                inspection.errorMessage
              }`,
              details: {
                url,
                method,
                status: inspection.httpStatus || response.status,
                durationMs,
                waPlatform: inspection.waPlatform,
                savedLocally: inspection.savedLocally,
                route: typeof window !== 'undefined' ? window.location.pathname : undefined,
                payload: sanitizeRequestPayloadPreview(requestOptions.body),
                response: clonedJson
              }
            });
          }
        } catch {
          // Non-JSON body
        }
      }

      return response;
    } catch (err: any) {
      const elapsedMs = Math.max(0, nowFn() - startMs);
      if (url.includes('/wacalls/') || url.includes('/realtime/v1')) {
        throw err;
      }

      const abortClass = classifyFetchAbort({
        error: err,
        signal,
        elapsedMs,
        method,
        url
      });

      if (abortClass.isAbort && !abortClass.isTimeout) {
        throw err;
      }

      if (abortClass.isTimeout) {
        const subsystem = inferSubsystem({
          message: `HTTP_TIMEOUT ${err?.message || ''}`,
          url,
          code: 'HTTP_TIMEOUT'
        });
        emit({
          level: 'error',
          subsystem,
          code: 'HTTP_TIMEOUT',
          endpoint: url,
          method,
          origin: 'fetch_interceptor',
          source: 'Fetch Timeout',
          severity: 'high',
          requiresAction: true,
          message: `Timeout HTTP (${elapsedMs}ms) em ${method} ${summarizePath(url)}`,
          details: {
            url,
            method,
            durationMs: elapsedMs,
            errorName: err?.name,
            errorMessage: err?.message,
            route: typeof window !== 'undefined' ? window.location.pathname : undefined,
            payload: sanitizeRequestPayloadPreview(requestOptions.body)
          }
        });
        throw err;
      }

      const isTransientNet =
        isTransientNetworkFetchMessage(err?.message) ||
        (typeof navigator !== 'undefined' && navigator.onLine === false);
      if (isTransientNet) {
        options.onTransientNetworkAnomaly?.(nowFn());
      }

      const subsystem = inferSubsystem({
        message: err?.message || 'Network Fetch Failed',
        url
      });

      emit({
        level: isTransientNet ? 'warn' : 'error',
        subsystem,
        code: isTransientNet ? 'NETWORK_UNREACHABLE' : 'FETCH_EXCEPTION',
        endpoint: url,
        method,
        origin: 'fetch_interceptor',
        source: isTransientNet ? `Rede Instável (${method})` : `Fetch Critical (${method})`,
        severity: isTransientNet ? 'medium' : 'high',
        requiresAction: !isTransientNet,
        message: isTransientNet
          ? `Falha de conexão com ${summarizePath(url)} (${err?.message || 'Failed to fetch'})`
          : `Exceção HTTP em ${method} ${summarizePath(url)}: ${err?.message || 'Network error'}`,
        details: {
          url,
          method,
          durationMs: elapsedMs,
          errorName: err?.name,
          errorMessage: err?.message,
          route: typeof window !== 'undefined' ? window.location.pathname : undefined
        }
      });

      throw err;
    }
  };
}

export interface FingerprintedRecord {
  id: string;
  fingerprint?: string;
  message: string;
  timestamp: string;
  firstSeen: string;
  lastSeen: string;
  occurrences: number;
  origin?: string;
  subsystem: TelemetrySubsystem;
  level: string;
  code?: string;
  httpStatus?: number;
  endpoint?: string;
  method?: string;
  details?: any;
}

/**
 * Pure per-fingerprint deduplicator maintaining `occurrences` + `firstSeen`/`lastSeen`
 * (replaces the legacy 5s global Supabase mute so distinct errors never mask each other).
 */
export function upsertFingerprintedEvent(
  existing: FingerprintedRecord[],
  event: CoreTelemetryEvent & { id?: string }
): FingerprintedRecord[] {
  const nowIso = event.timestamp || new Date().toISOString();
  const level = event.level || 'error';
  const subsystem = inferSubsystem({
    explicitSubsystem: event.subsystem,
    message: event.message,
    source: event.source,
    url: event.endpoint,
    code: event.code
  });
  const fingerprint = buildTelemetryFingerprint({
    subsystem,
    level,
    method: event.method,
    url: event.endpoint,
    httpStatus: event.httpStatus,
    code: event.code,
    message: event.message,
    source: event.source
  });

  const idx = existing.findIndex((r) => r.fingerprint === fingerprint);
  if (idx !== -1) {
    const prev = existing[idx];
    const prevMs = new Date(prev.lastSeen || prev.timestamp).getTime();
    const nextMs = new Date(nowIso).getTime();
    const isCrossLayerSameClick =
      Boolean(prev.origin && event.origin && prev.origin !== event.origin) &&
      Math.abs(nextMs - prevMs) < 500;

    const addCount = Math.max(1, Number(event.occurrences || 1));
    const occurrences = isCrossLayerSameClick
      ? Math.max(prev.occurrences, addCount)
      : prev.occurrences + addCount;

    const firstSeen = prev.firstSeen <= nowIso ? prev.firstSeen : nowIso;
    const lastSeen = prev.lastSeen >= nowIso ? prev.lastSeen : nowIso;

    const updated: FingerprintedRecord = {
      ...prev,
      timestamp: lastSeen,
      firstSeen,
      lastSeen,
      occurrences,
      code: event.code || prev.code,
      httpStatus: event.httpStatus ?? prev.httpStatus,
      details:
        prev.details &&
        typeof prev.details === 'object' &&
        event.details &&
        typeof event.details === 'object'
          ? { ...prev.details, ...event.details }
          : event.details ?? prev.details
    };

    const rest = existing.filter((_, i) => i !== idx);
    return [updated, ...rest];
  }

  const created: FingerprintedRecord = {
    id: event.id || `ev_${existing.length + 1}`,
    fingerprint,
    message: event.message,
    timestamp: nowIso,
    firstSeen: event.firstSeen || nowIso,
    lastSeen: event.lastSeen || nowIso,
    occurrences: Math.max(1, Number(event.occurrences || 1)),
    origin: event.origin,
    subsystem,
    level,
    code: event.code,
    httpStatus: event.httpStatus,
    endpoint: event.endpoint,
    method: event.method,
    details: event.details
  };

  return [created, ...existing];
}

// ============================================================================
// 5. BACKEND RECENT ERRORS & HISTORICAL `system_logs` HYDRATION CORE
// ============================================================================

export interface BackendSyncNodeSpec {
  nodeId: 'PROD-C' | 'ALFA-A';
  label: string;
  baseUrl: string;
}

export interface BackendErrorSyncParams {
  activeTenantId: string | null;
  includeFullRecent?: boolean;
  nodes: BackendSyncNodeSpec[];
  headers: Record<string, string>;
  isPlatformAdmin?: boolean;
  fetchImpl?: typeof fetch;
  onEvent: (event: Record<string, any>) => void;
}

const nodeLastSyncCursor: Record<string, string> = {};
const nodeFullRecentHydrated: Record<string, boolean> = {};

export function resetBackendSyncCursors(): void {
  for (const key of Object.keys(nodeLastSyncCursor)) {
    delete nodeLastSyncCursor[key];
  }
  for (const key of Object.keys(nodeFullRecentHydrated)) {
    delete nodeFullRecentHydrated[key];
  }
}

export function extractLogItemTenantId(item: any): string | null {
  const raw =
    item?.tenantId ||
    item?.tenant_id ||
    item?.company_id ||
    item?.details?.tenantId ||
    item?.details?.tenant_id ||
    item?.details?.company_id ||
    null;
  return typeof raw === 'string' && raw.trim() ? raw.trim() : null;
}

export function isLogItemAllowedForTenant(
  item: any,
  activeTenantId: string | null | undefined,
  isPlatformAdmin: boolean
): boolean {
  if (isPlatformAdmin) return true;
  if (!activeTenantId) return true;
  const itemTenant = extractLogItemTenantId(item);
  if (!itemTenant) return true;
  return itemTenant === activeTenantId;
}

/**
 * Separates company-scoped `x-api-key` (`companies.global_api_key`) from instance-scoped `apikey`
 * (`whatsapp_instances.api_key`). NEVER copies `companies.global_api_key` into `apikey` when
 * `explicitApiKey` is omitted/placeholder, preventing `401 Invalid API Key provided for this instance`
 * on `/api/v1/instances/:instanceId/*`.
 */
export function resolveEngineApiKeyHeaderPair(params: {
  tenantGlobalApiKey?: string | null;
  explicitApiKey?: string | null;
  publicBundleKey?: string | null;
}): { xApiKey: string | null; instanceApiKey: string | null } {
  const cleanPublicKey =
    typeof params.publicBundleKey === 'string' ? params.publicBundleKey.trim() : '';
  const trimmedExplicit =
    typeof params.explicitApiKey === 'string' ? params.explicitApiKey.trim() : '';
  const cleanExplicitKey =
    trimmedExplicit &&
    trimmedExplicit !== 'INTERNAL_KEY' &&
    trimmedExplicit !== '356c087d9-4073-4ceb-986a-09083992518c' &&
    (!cleanPublicKey || trimmedExplicit !== cleanPublicKey)
      ? trimmedExplicit
      : null;

  const cleanTenantGlobalKey =
    typeof params.tenantGlobalApiKey === 'string' && params.tenantGlobalApiKey.trim()
      ? params.tenantGlobalApiKey.trim()
      : null;

  return {
    xApiKey: cleanTenantGlobalKey || cleanExplicitKey,
    instanceApiKey: cleanExplicitKey
  };
}

export async function runBackendErrorSync(params: BackendErrorSyncParams): Promise<number> {
  const {
    activeTenantId,
    includeFullRecent = false,
    nodes,
    headers,
    isPlatformAdmin = false,
    fetchImpl = fetch,
    onEvent
  } = params;

  let ingestedCount = 0;

  await Promise.all(
    nodes.map(async (node) => {
      const cursorKey = `${node.nodeId}:${activeTenantId || 'global'}`;
      const since = nodeLastSyncCursor[cursorKey] || '0';
      const fullRecentHydrated = Boolean(nodeFullRecentHydrated[cursorKey]);

      const endpointsToTry: Array<{ url: string; isFullRecent: boolean }> = [];
      if (includeFullRecent) {
        const qs = new URLSearchParams({ limit: '60' });
        if (activeTenantId) qs.set('tenantId', activeTenantId);
        // Only attach `since` AFTER the first full historical `/recent` hydration succeeds for this cursorKey!
        if (fullRecentHydrated && since !== '0') {
          qs.set('since', since);
        }
        endpointsToTry.push({
          url: `${node.baseUrl}/api/v1/system/logs/recent?${qs.toString()}`,
          isFullRecent: true
        });
      }

      endpointsToTry.push({
        url: `${node.baseUrl}/api/v1/system/logs/recent-errors?since=${encodeURIComponent(since)}${
          activeTenantId ? `&tenantId=${encodeURIComponent(activeTenantId)}` : ''
        }`,
        isFullRecent: false
      });

      for (const candidate of endpointsToTry) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 5000);
        try {
          const resp = await fetchImpl(candidate.url, {
            method: 'GET',
            headers,
            signal: controller.signal
          });
          clearTimeout(timer);
          if (!resp.ok) continue;

          const data = await resp.json().catch(() => null);
          const rawItems: any[] = Array.isArray(data?.logs)
            ? data.logs
            : Array.isArray(data?.errors)
              ? data.errors
              : [];

          let maxTs = Number(since) || 0;

          for (const item of rawItems) {
            const rawLevel = String(item?.level || 'error').toLowerCase();
            if (rawLevel !== 'error' && rawLevel !== 'warn' && rawLevel !== 'fatal') {
              continue;
            }
            const msg = String(item?.message || '').trim();
            if (!msg) continue;

            if (!isLogItemAllowedForTenant(item, activeTenantId, isPlatformAdmin)) {
              continue;
            }

            if (
              shouldSuppressTelemetryNoise({
                message: msg,
                level: rawLevel,
                subsystem: item?.subsystem,
                code: item?.code
              })
            ) {
              continue;
            }

            const itemTimeMs = new Date(item?.timestamp || item?.created_at || Date.now()).getTime();
            if (Number.isFinite(itemTimeMs) && itemTimeMs > maxTs) {
              maxTs = itemTimeMs;
            }

            const itemTenant = extractLogItemTenantId(item);
            onEvent({
              level: rawLevel === 'warn' ? 'warn' : 'error',
              subsystem: item?.subsystem,
              code: item?.code,
              message: msg,
              source: `Servidor Node.js (${node.nodeId})`,
              nodeId: item?.nodeId || node.nodeId,
              tenantId: itemTenant || activeTenantId,
              instanceId: item?.instanceId || item?.instance_id || item?.details?.instanceId,
              waPlatform: item?.waPlatform || item?.details?.waPlatform,
              httpStatus: item?.httpStatus,
              traceId: item?.traceId,
              origin: 'backend_sync',
              requiresAction: Boolean(
                item?.requiresAction ??
                  item?.requires_action ??
                  (rawLevel === 'error' || rawLevel === 'fatal')
              ),
              severity:
                item?.severity ||
                (rawLevel === 'fatal' ? 'critical' : rawLevel === 'error' ? 'high' : 'medium'),
              timestamp: item?.timestamp || item?.created_at,
              firstSeen: item?.firstSeen,
              lastSeen: item?.lastSeen,
              occurrences: item?.occurrences || item?.count || 1,
              skipPersist: true,
              details: item
            });
            ingestedCount++;
          }

          if (candidate.isFullRecent) {
            nodeFullRecentHydrated[cursorKey] = true;
          }

          if (maxTs > 0) {
            nodeLastSyncCursor[cursorKey] = String(maxTs);
          } else if (!nodeLastSyncCursor[cursorKey]) {
            nodeLastSyncCursor[cursorKey] = String(Date.now());
          }
          break; // Succeeded on primary endpoint for this node
        } catch {
          clearTimeout(timer);
        }
      }
    })
  );

  return ingestedCount;
}
