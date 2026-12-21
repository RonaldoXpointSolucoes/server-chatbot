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

  if (
    body.skipped === true ||
    body.details?.skipped === true ||
    body.data?.skipped === true
  ) {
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
    savedLocally: Boolean(
      body.savedLocally || body.details?.savedLocally || body.data?.savedLocally
    )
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

export type WakeTransitionReason =
  | 'clock_jump'
  | 'visibility_visible'
  | 'network_online'
  | 'pageshow';

export interface WakeTransitionTrackerOptions {
  now?: () => number;
  heartbeatIntervalMs?: number;
  clockJumpThresholdMs?: number;
  graceWindowMs?: number;
}

export interface WakeAndNetworkTransitionTracker {
  start: (targetWindow?: any, targetDocument?: any) => void;
  stop: () => void;
  tick: (nowMs?: number) => boolean;
  recordTransition: (reason: WakeTransitionReason, nowMs?: number) => void;
  isInGraceWindow: (nowMs?: number) => boolean;
  didRequestSpanTransition: (requestStartMs: number, nowMs?: number) => boolean;
  reset: () => void;
  getSnapshot: () => {
    isRunning: boolean;
    lastTickMs: number;
    lastClockJumpAtMs: number;
    lastTransitionAtMs: number;
    lastTransitionReason: WakeTransitionReason | null;
    graceUntilMs: number;
  };
}

/**
 * Tracks OS wake-from-sleep wall-clock jumps (`> 5000ms` drift beyond a `2000ms` heartbeat)
 * plus a `10000ms` grace window after `visibilitychange -> visible` or `online` network restoration.
 */
export function createWakeAndNetworkTransitionTracker(
  options: WakeTransitionTrackerOptions = {}
): WakeAndNetworkTransitionTracker {
  const nowFn = options.now || Date.now;
  const heartbeatIntervalMs =
    typeof options.heartbeatIntervalMs === 'number' && options.heartbeatIntervalMs > 0
      ? options.heartbeatIntervalMs
      : 2000;
  const clockJumpThresholdMs =
    typeof options.clockJumpThresholdMs === 'number' && options.clockJumpThresholdMs > 0
      ? options.clockJumpThresholdMs
      : 5000;
  const graceWindowMs =
    typeof options.graceWindowMs === 'number' && options.graceWindowMs > 0
      ? options.graceWindowMs
      : 10000;

  let isRunning = false;
  let intervalHandle: any = null;
  let cleanupListeners: (() => void) | null = null;
  let lastTickMs = 0;
  let lastClockJumpAtMs = 0;
  let lastTransitionAtMs = 0;
  let lastTransitionReason: WakeTransitionReason | null = null;
  let graceUntilMs = 0;

  const recordTransition = (reason: WakeTransitionReason, explicitNowMs?: number) => {
    const currentMs = typeof explicitNowMs === 'number' ? explicitNowMs : nowFn();
    lastTransitionAtMs = currentMs;
    lastTransitionReason = reason;
    if (reason === 'clock_jump') {
      lastClockJumpAtMs = currentMs;
    }
    graceUntilMs = Math.max(graceUntilMs, currentMs + graceWindowMs);
  };

  const tick = (explicitNowMs?: number): boolean => {
    const currentMs = typeof explicitNowMs === 'number' ? explicitNowMs : nowFn();
    if (lastTickMs <= 0) {
      lastTickMs = currentMs;
      return false;
    }
    const elapsedSinceTick = currentMs - lastTickMs;
    const wallClockJumpMs = elapsedSinceTick - heartbeatIntervalMs;
    lastTickMs = currentMs;

    if (wallClockJumpMs > clockJumpThresholdMs) {
      recordTransition('clock_jump', currentMs);
      return true;
    }
    return false;
  };

  const isInGraceWindow = (explicitNowMs?: number): boolean => {
    const currentMs = typeof explicitNowMs === 'number' ? explicitNowMs : nowFn();
    // Proactively detect wake-from-sleep clock jumps even if a fetch/WebSocket abort macrotask
    // runs in the same wake-up event-loop turn before the 2s setInterval callback fires.
    if (isRunning && lastTickMs > 0 && currentMs - lastTickMs - heartbeatIntervalMs > clockJumpThresholdMs) {
      tick(currentMs);
    }
    return graceUntilMs > 0 && currentMs <= graceUntilMs;
  };

  const didRequestSpanTransition = (requestStartMs: number, explicitNowMs?: number): boolean => {
    const currentMs = typeof explicitNowMs === 'number' ? explicitNowMs : nowFn();
    if (isInGraceWindow(currentMs)) {
      return true;
    }
    if (
      lastClockJumpAtMs > 0 &&
      Number.isFinite(requestStartMs) &&
      requestStartMs <= lastClockJumpAtMs &&
      currentMs >= lastClockJumpAtMs
    ) {
      return true;
    }
    return false;
  };

  const start = (targetWindow?: any, targetDocument?: any) => {
    if (isRunning) return;
    isRunning = true;
    lastTickMs = nowFn();

    intervalHandle = setInterval(() => {
      tick();
    }, heartbeatIntervalMs);
    if (intervalHandle && typeof intervalHandle.unref === 'function') {
      intervalHandle.unref();
    }

    const win = targetWindow ?? (typeof window !== 'undefined' ? window : null);
    const doc = targetDocument ?? (typeof document !== 'undefined' ? document : null);

    const onVisibilityChange = () => {
      if (!doc || doc.visibilityState === 'visible') {
        recordTransition('visibility_visible');
      }
    };
    const onOnline = () => {
      recordTransition('network_online');
    };
    const onPageShow = (ev: any) => {
      if (ev?.persisted) {
        recordTransition('pageshow');
      }
    };

    if (doc && typeof doc.addEventListener === 'function') {
      doc.addEventListener('visibilitychange', onVisibilityChange);
    }
    if (win && typeof win.addEventListener === 'function') {
      win.addEventListener('online', onOnline);
      win.addEventListener('pageshow', onPageShow);
    }

    cleanupListeners = () => {
      if (doc && typeof doc.removeEventListener === 'function') {
        doc.removeEventListener('visibilitychange', onVisibilityChange);
      }
      if (win && typeof win.removeEventListener === 'function') {
        win.removeEventListener('online', onOnline);
        win.removeEventListener('pageshow', onPageShow);
      }
    };
  };

  const stop = () => {
    isRunning = false;
    if (intervalHandle) {
      clearInterval(intervalHandle);
      intervalHandle = null;
    }
    if (cleanupListeners) {
      cleanupListeners();
      cleanupListeners = null;
    }
  };

  const reset = () => {
    lastTickMs = isRunning ? nowFn() : 0;
    lastClockJumpAtMs = 0;
    lastTransitionAtMs = 0;
    lastTransitionReason = null;
    graceUntilMs = 0;
  };

  return {
    start,
    stop,
    tick,
    recordTransition,
    isInGraceWindow,
    didRequestSpanTransition,
    reset,
    getSnapshot: () => ({
      isRunning,
      lastTickMs,
      lastClockJumpAtMs,
      lastTransitionAtMs,
      lastTransitionReason,
      graceUntilMs
    })
  };
}

export interface RealtimeFailureCheckInput {
  channelKey: string;
  channelLabel: string;
  topicName: string;
  status: string;
  tenantId?: string | null;
  isOnline?: boolean;
  visibilityState?: string;
  isInWakeGrace?: boolean;
  errorDetail?: string;
}

export interface RealtimeFailureDecision {
  consecutiveErrors: number;
  shouldEmit: boolean;
  telemetryEvent: CoreTelemetryEvent;
}

export interface RealtimeChannelErrorTracker {
  recordSubscribed: (channelKey: string) => void;
  recordFailure: (input: RealtimeFailureCheckInput) => RealtimeFailureDecision;
  getConsecutiveErrors: (channelKey: string) => number;
  reset: () => void;
}

/**
 * Tracks consecutive Realtime channel failures per logical channel, resetting to 0 on `SUBSCRIBED`,
 * and emitting `REALTIME_PERSISTENT_CHANNEL_ERROR` (`level: 'warn'`) ONLY when `consecutiveErrors >= 3`
 * while online, tab visible, and outside a wake-from-sleep / network-transition grace window.
 */
export function createRealtimeChannelErrorTracker(
  threshold: number = 3
): RealtimeChannelErrorTracker {
  const minThreshold = Math.max(1, Math.floor(threshold));
  const consecutiveByChannel = new Map<string, number>();

  return {
    recordSubscribed(channelKey: string) {
      if (!channelKey) return;
      consecutiveByChannel.set(channelKey, 0);
    },

    recordFailure(input: RealtimeFailureCheckInput): RealtimeFailureDecision {
      const key = String(input.channelKey || input.topicName || 'default');
      const isOnline = input.isOnline !== false;
      const visibilityState = input.visibilityState ?? 'visible';
      const isInWakeGrace = Boolean(input.isInWakeGrace);

      const prev = consecutiveByChannel.get(key) || 0;
      // Do not inflate consecutive error debt while the browser reports navigator.onLine === false
      const nextCount = isOnline ? prev + 1 : prev;
      consecutiveByChannel.set(key, nextCount);

      const shouldEmit =
        nextCount >= minThreshold &&
        isOnline &&
        visibilityState === 'visible' &&
        !isInWakeGrace;

      const suffix = input.errorDetail ? `: ${input.errorDetail}` : '';
      const telemetryEvent: CoreTelemetryEvent = {
        level: 'warn',
        subsystem: 'REALTIME',
        code: 'REALTIME_PERSISTENT_CHANNEL_ERROR',
        source: 'Supabase Realtime',
        tenantId: input.tenantId ?? null,
        requiresAction: false,
        message: `[${input.channelLabel}] Canal ${input.topicName} acumulou ${nextCount} falhas consecutivas (${input.status})${suffix}. Auto-reparo em execução...`,
        details: {
          channel: input.topicName,
          channelKey: key,
          status: input.status,
          consecutiveErrors: nextCount,
          ...(input.errorDetail ? { error: input.errorDetail } : {})
        }
      };

      return {
        consecutiveErrors: nextCount,
        shouldEmit,
        telemetryEvent
      };
    },

    getConsecutiveErrors(channelKey: string): number {
      return consecutiveByChannel.get(channelKey) || 0;
    },

    reset() {
      consecutiveByChannel.clear();
    }
  };
}

export interface ProfilePictureNegativeCache {
  isCachedEmpty: (instanceId: string, jid: string, nowMs?: number) => boolean;
  markEmpty: (instanceId: string, jid: string, nowMs?: number) => void;
  clear: (instanceId: string, jid: string) => void;
  clearAll: () => void;
  size: () => number;
}

export const DEFAULT_PROFILE_PICTURE_NEGATIVE_TTL_MS = 30 * 60 * 1000; // 30 minutes

export function buildProfilePictureCacheKey(instanceId: string, jid: string): string {
  return `${String(instanceId || '').trim()}:${String(jid || '').trim().toLowerCase()}`;
}

/**
 * In-memory negative cache (`instanceId:jid` -> expiryMs) for contacts without public WhatsApp
 * profile photos (`result: null`, `{ skipped: true }`, or privacy `not-authorized`/`item-not-found`),
 * preventing repeated `/invoke` `profilePictureUrl` queries during a session.
 */
export function createProfilePictureNegativeCache(options: {
  ttlMs?: number;
  maxEntries?: number;
  now?: () => number;
} = {}): ProfilePictureNegativeCache {
  const ttlMs =
    typeof options.ttlMs === 'number' && options.ttlMs > 0
      ? options.ttlMs
      : DEFAULT_PROFILE_PICTURE_NEGATIVE_TTL_MS;
  const maxEntries =
    typeof options.maxEntries === 'number' && options.maxEntries > 0
      ? Math.floor(options.maxEntries)
      : 5000;
  const nowFn = options.now || Date.now;
  const expiresByKey = new Map<string, number>();

  return {
    isCachedEmpty(instanceId: string, jid: string, explicitNowMs?: number): boolean {
      const key = buildProfilePictureCacheKey(instanceId, jid);
      if (!instanceId || !jid) return false;
      const expiresAt = expiresByKey.get(key);
      if (expiresAt === undefined) return false;
      const currentMs = typeof explicitNowMs === 'number' ? explicitNowMs : nowFn();
      if (currentMs >= expiresAt) {
        expiresByKey.delete(key);
        return false;
      }
      return true;
    },

    markEmpty(instanceId: string, jid: string, explicitNowMs?: number): void {
      if (!instanceId || !jid) return;
      const key = buildProfilePictureCacheKey(instanceId, jid);
      const currentMs = typeof explicitNowMs === 'number' ? explicitNowMs : nowFn();
      if (!expiresByKey.has(key) && expiresByKey.size >= maxEntries) {
        const oldestKey = expiresByKey.keys().next().value;
        if (oldestKey !== undefined) {
          expiresByKey.delete(oldestKey);
        }
      }
      expiresByKey.set(key, currentMs + ttlMs);
    },

    clear(instanceId: string, jid: string): void {
      const key = buildProfilePictureCacheKey(instanceId, jid);
      expiresByKey.delete(key);
    },

    clearAll(): void {
      expiresByKey.clear();
    },

    size(): number {
      return expiresByKey.size;
    }
  };
}

export interface InstrumentedFetchOptions {
  onTransientNetworkAnomaly?: (ts: number) => void;
  now?: () => number;
  wakeTracker?: WakeAndNetworkTransitionTracker;
  isRetryScopeActive?: (method: string, url: string) => boolean;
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
  const retryScopeCheck = options.isRetryScopeActive || isSupabaseRetryScopeActive;

  return async (...args: Parameters<typeof fetch>): Promise<Response> => {
    const firstArg = args[0] as any;
    const requestOptions = (args[1] || {}) as RequestInit;
    const url =
      typeof firstArg === 'string'
        ? firstArg
        : typeof firstArg?.url === 'string'
          ? firstArg.url
          : firstArg instanceof URL
            ? firstArg.toString()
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
          retryScopeCheck(method, url)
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

        if (parsedJson?.skipped === true) {
          return response;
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

        const isSavedLocallyFallback = Boolean(
          parsedJson?.savedLocally || parsedJson?.details?.savedLocally
        );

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
          level: isSavedLocallyFallback ? 'warn' : 'error',
          subsystem,
          code: errCode,
          httpStatus: response.status,
          endpoint: url,
          method,
          origin: 'fetch_interceptor',
          source: sourceLabel,
          waPlatform: parsedJson?.waPlatform,
          severity: isSavedLocallyFallback
            ? 'medium'
            : response.status >= 500
              ? 'critical'
              : 'high',
          requiresAction: isSavedLocallyFallback
            ? false
            : response.status >= 500 || response.status === 401 || response.status === 403,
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
      const endMs = nowFn();
      const elapsedMs = Math.max(0, endMs - startMs);
      if (url.includes('/wacalls/') || url.includes('/realtime/v1')) {
        throw err;
      }

      const retryScopeActive =
        url.includes('supabase.co') && retryScopeCheck(method, url);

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

      const isReadOnlyMethod = method === 'GET' || method === 'HEAD';
      const isBrowserOffline =
        typeof navigator !== 'undefined' && navigator.onLine === false;
      const spannedWakeOrTransition = Boolean(
        options.wakeTracker?.didRequestSpanTransition(startMs, endMs)
      );

      if (abortClass.isTimeout) {
        // 1. Intermediate Supabase retry attempt: customFetch has remaining retries and is actively retrying.
        // Never emit a premature HTTP_TIMEOUT on attempt 1/2 before customFetch exhausts its retry budget.
        if (retryScopeActive) {
          options.onTransientNetworkAnomaly?.(endMs);
          throw err;
        }

        // 2. Pre-sleep in-flight GET/HEAD request aborting upon laptop wake-from-sleep / network transition
        // or while browser is offline: suppress false HIGH HTTP_TIMEOUT crisis alert.
        if (isReadOnlyMethod && (spannedWakeOrTransition || isBrowserOffline)) {
          options.onTransientNetworkAnomaly?.(endMs);
          throw err;
        }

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
        isTransientNetworkFetchMessage(err?.message) || isBrowserOffline;
      if (isTransientNet) {
        options.onTransientNetworkAnomaly?.(endMs);
      }

      // Skip intermediate Supabase retry attempts and read-only wake/offline network transitions
      if (
        isTransientNet &&
        (retryScopeActive || (isReadOnlyMethod && (spannedWakeOrTransition || isBrowserOffline)))
      ) {
        throw err;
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
      Math.abs(nextMs - prevMs) < 3000;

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

export const DEFAULT_LIVE_LOOKBACK_MINUTES = 60;

export interface BackendErrorSyncParams {
  activeTenantId: string | null;
  includeFullRecent?: boolean;
  includeGlobal?: boolean;
  lookbackMinutes?: number;
  nowMs?: number;
  nodes: BackendSyncNodeSpec[];
  headers: Record<string, string>;
  isPlatformAdmin?: boolean;
  fetchImpl?: typeof fetch;
  onEvent: (event: Record<string, any>) => void;
}

const nodeLastSyncCursor: Record<string, string> = {};
const nodeFullRecentHydratedLookback: Record<string, number> = {};
const nodeSeenItemIds: Record<string, Set<string>> = {};
const clearedWatermarkByScope: Record<string, number> = {};

/**
 * Determines whether a stored log entry is an active, unresolved error that should
 * light up the closed-drawer floating red emergency beacon.
 * Excludes warnings, informational notices, dismissed/resolved entries, `{ skipped: true }`
 * catalog/presence responses, and `WABIZ_FORBIDDEN_NON_BUSINESS` local-save fallbacks.
 */
export function isActiveBeaconErrorLog(log: any, clearedWatermarkMs: number = 0): boolean {
  if (!log || log.type !== 'error') return false;
  if (
    log.resolved === true ||
    log.details?.resolved === true ||
    log.details?.acknowledged === true
  ) {
    return false;
  }
  if (
    log.skipped === true ||
    log.details?.skipped === true ||
    log.details?.response?.skipped === true
  ) {
    return false;
  }

  const code = String(log.code || log.details?.code || '').toUpperCase();
  const savedLocally = Boolean(
    log.savedLocally ||
      log.details?.savedLocally ||
      log.details?.saved_locally ||
      log.details?.response?.savedLocally
  );
  if (code === 'WABIZ_FORBIDDEN_NON_BUSINESS' && savedLocally) {
    return false;
  }

  if (
    shouldSuppressTelemetryNoise({
      message: log.message,
      level: log.type,
      subsystem: log.subsystem,
      code: code || undefined,
      url: log.endpoint || log.details?.url
    })
  ) {
    return false;
  }

  if (clearedWatermarkMs > 0) {
    const ts = new Date(log.lastSeen || log.timestamp || 0).getTime();
    if (Number.isFinite(ts) && ts > 0 && ts <= clearedWatermarkMs) {
      return false;
    }
  }

  return true;
}

function buildWatermarkStorageKey(tenantId?: string | null): string {
  const scope = typeof tenantId === 'string' && tenantId.trim() ? tenantId.trim() : 'global';
  return `devlogger_cleared_at:${scope}`;
}

export function setBackendClearedWatermark(
  tenantId?: string | null,
  timestampMs: number = Date.now()
): void {
  const scopeKey = typeof tenantId === 'string' && tenantId.trim() ? tenantId.trim() : 'global';
  clearedWatermarkByScope[scopeKey] = timestampMs;
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(buildWatermarkStorageKey(scopeKey), String(timestampMs));
    }
  } catch {
    // ignore storage quota errors
  }
}

export function getBackendClearedWatermark(tenantId?: string | null): number {
  const scopeKey = typeof tenantId === 'string' && tenantId.trim() ? tenantId.trim() : 'global';
  const memVal = clearedWatermarkByScope[scopeKey] || 0;
  let storedVal = 0;
  try {
    if (typeof localStorage !== 'undefined') {
      const raw =
        localStorage.getItem(buildWatermarkStorageKey(scopeKey)) ||
        localStorage.getItem('devlogger_cleared_at:global');
      if (raw) {
        const parsed = Number(raw);
        if (Number.isFinite(parsed) && parsed > 0) storedVal = parsed;
      }
    }
  } catch {
    // ignore
  }
  return Math.max(memVal, storedVal);
}

export function resetBackendSyncCursors(): void {
  for (const key of Object.keys(nodeLastSyncCursor)) {
    delete nodeLastSyncCursor[key];
  }
  for (const key of Object.keys(nodeFullRecentHydratedLookback)) {
    delete nodeFullRecentHydratedLookback[key];
  }
  for (const key of Object.keys(nodeSeenItemIds)) {
    delete nodeSeenItemIds[key];
  }
  for (const key of Object.keys(clearedWatermarkByScope)) {
    delete clearedWatermarkByScope[key];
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
  const trimmed = typeof raw === 'string' && raw.trim() ? raw.trim() : null;
  if (!trimmed || trimmed === '00000000-0000-0000-0000-000000000000') {
    return null;
  }
  return trimmed;
}

export function isLogItemAllowedForTenant(
  item: any,
  activeTenantId: string | null | undefined,
  isPlatformAdmin: boolean,
  allowGlobalUnscoped: boolean = false
): boolean {
  const cleanActive =
    typeof activeTenantId === 'string' && activeTenantId.trim() ? activeTenantId.trim() : null;
  const itemTenant = extractLogItemTenantId(item);

  if (!cleanActive) {
    return isPlatformAdmin || !itemTenant;
  }
  if (itemTenant === cleanActive) {
    return true;
  }
  if (allowGlobalUnscoped && isPlatformAdmin) {
    return true;
  }
  return false;
}

/**
 * Formats console.error / console.warn arguments so `Error` instances and `{ message, code, error }`
 * objects NEVER serialize as `[object Object]` or `{}` and trailing error messages are appended
 * to prefix labels like `"[CrmCopilot] Erro na interação:"`.
 */
export function formatConsoleTelemetryArgs(args: any[]): {
  message: string;
  serializedArgs: any[];
  extractedCode?: string;
} {
  const messageParts: string[] = [];
  let extractedCode: string | undefined;

  const serializedArgs = (args || []).map((arg) => {
    if (arg instanceof Error) {
      if ((arg as any).code && !extractedCode) {
        extractedCode = String((arg as any).code);
      }
      if (arg.message) {
        messageParts.push(arg.message);
      }
      return {
        name: arg.name || 'Error',
        message: arg.message || String(arg),
        ...((arg as any).code ? { code: (arg as any).code } : {}),
        ...(arg.stack ? { stack: arg.stack } : {})
      };
    }

    if (typeof arg === 'string') {
      const trimmed = arg.trim();
      if (trimmed) messageParts.push(trimmed);
      return arg;
    }

    if (arg && typeof arg === 'object') {
      const candidateCode = (arg as any).code || (arg as any).errorCode;
      if (typeof candidateCode === 'string' && candidateCode.trim() && !extractedCode) {
        extractedCode = candidateCode.trim();
      }
      const candidateMsg =
        (typeof (arg as any).message === 'string' && (arg as any).message.trim()) ||
        (typeof (arg as any).error === 'string' && (arg as any).error.trim()) ||
        (typeof (arg as any).details === 'string' && (arg as any).details.trim()) ||
        '';
      if (candidateMsg) {
        messageParts.push(candidateMsg);
      }
      try {
        return JSON.parse(JSON.stringify(arg));
      } catch {
        return candidateMsg || '[Unserializable Object]';
      }
    }

    if (arg !== undefined && arg !== null) {
      messageParts.push(String(arg));
    }
    return arg;
  });

  // Deduplicate adjacent identical message parts (e.g. prefix already containing err.message)
  const dedupedParts: string[] = [];
  for (const part of messageParts) {
    if (!dedupedParts.some((existing) => existing.includes(part))) {
      dedupedParts.push(part);
    }
  }

  const combined = dedupedParts.join(' ').replace(/:\s+:/g, ':').trim();
  return {
    message: combined || 'Erro App Frontend (Console)',
    serializedArgs,
    extractedCode
  };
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
    includeGlobal = false,
    lookbackMinutes = DEFAULT_LIVE_LOOKBACK_MINUTES,
    nowMs,
    nodes,
    headers,
    isPlatformAdmin = false,
    fetchImpl = fetch,
    onEvent
  } = params;

  const resolvedLookbackMinutes =
    typeof lookbackMinutes === 'number' && Number.isFinite(lookbackMinutes) && lookbackMinutes > 0
      ? Math.floor(lookbackMinutes)
      : DEFAULT_LIVE_LOOKBACK_MINUTES;
  const referenceNowMs =
    typeof nowMs === 'number' && Number.isFinite(nowMs) ? nowMs : Date.now();
  const cutoffMs = referenceNowMs - resolvedLookbackMinutes * 60 * 1000;

  let ingestedCount = 0;
  const clearedWatermark = getBackendClearedWatermark(activeTenantId);

  await Promise.all(
    nodes.map(async (node, nodeIndex) => {
      const cursorKey = `${node.nodeId}:${activeTenantId || 'global'}:${includeGlobal ? 'all' : 'scoped'}`;
      const rawSince = Number(nodeLastSyncCursor[cursorKey]) || 0;
      const effectiveSinceMs = Math.max(rawSince, clearedWatermark);
      const since = effectiveSinceMs > 0 ? String(effectiveSinceMs) : '0';
      const hydratedLookback = Number(nodeFullRecentHydratedLookback[cursorKey]) || 0;
      const fullRecentHydrated = hydratedLookback >= resolvedLookbackMinutes;

      const endpointsToTry: Array<{ url: string; isFullRecent: boolean }> = [];
      // CRITICAL: Only fetch DB-backed `/api/v1/system/logs/recent` from the primary node (`nodeIndex === 0`, PROD-C).
      // Secondary nodes (`ALFA-A`) share the exact same Supabase `public.system_logs` table, so polling `/recent`
      // on `ALFA-A` duplicated `PROD-C` & `Frontend` rows and misattributed them to `ALFA-A`!
      if (includeFullRecent && nodeIndex === 0) {
        const qs = new URLSearchParams({
          limit: '60',
          lookbackMinutes: String(resolvedLookbackMinutes)
        });
        if (activeTenantId) qs.set('tenantId', activeTenantId);
        if (includeGlobal && isPlatformAdmin) qs.set('includeGlobal', 'true');
        if (fullRecentHydrated && since !== '0') {
          qs.set('since', since);
        } else if (clearedWatermark > 0) {
          qs.set('since', String(clearedWatermark));
        }
        endpointsToTry.push({
          url: `${node.baseUrl}/api/v1/system/logs/recent?${qs.toString()}`,
          isFullRecent: true
        });
      }

      endpointsToTry.push({
        url: `${node.baseUrl}/api/v1/system/logs/recent-errors?since=${encodeURIComponent(since)}${
          activeTenantId ? `&tenantId=${encodeURIComponent(activeTenantId)}` : ''
        }${includeGlobal && isPlatformAdmin ? '&includeGlobal=true' : ''}`,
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

          let maxTs = effectiveSinceMs;

          for (const item of rawItems) {
            if (
              item?.resolved === true ||
              item?.details?.resolved === true ||
              item?.details?.acknowledged === true ||
              item?.skipped === true ||
              item?.details?.skipped === true ||
              item?.details?.response?.skipped === true
            ) {
              continue;
            }

            const rawLevel = String(item?.level || 'error').toLowerCase();
            if (rawLevel !== 'error' && rawLevel !== 'warn' && rawLevel !== 'fatal') {
              continue;
            }
            const msg = String(item?.message || '').trim();
            if (!msg) continue;

            if (!isLogItemAllowedForTenant(item, activeTenantId, isPlatformAdmin, includeGlobal)) {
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

            const rawItemTs = item?.lastSeen || item?.timestamp || item?.created_at;
            const itemTimeMs = rawItemTs ? new Date(rawItemTs).getTime() : referenceNowMs;
            if (Number.isFinite(itemTimeMs) && itemTimeMs < cutoffMs) {
              continue;
            }
            if (clearedWatermark > 0 && Number.isFinite(itemTimeMs) && itemTimeMs <= clearedWatermark) {
              continue;
            }
            if (Number.isFinite(itemTimeMs) && itemTimeMs > maxTs) {
              maxTs = itemTimeMs;
            }

            const rawUniqueId = String(item?.dbLogId || item?.id || '').trim();
            if (rawUniqueId) {
              if (!nodeSeenItemIds[cursorKey]) {
                nodeSeenItemIds[cursorKey] = new Set<string>();
              }
              if (nodeSeenItemIds[cursorKey].has(rawUniqueId)) {
                continue;
              }
              if (nodeSeenItemIds[cursorKey].size >= 1000) {
                const oldestKey = nodeSeenItemIds[cursorKey].values().next().value;
                if (oldestKey !== undefined) nodeSeenItemIds[cursorKey].delete(oldestKey);
              }
              nodeSeenItemIds[cursorKey].add(rawUniqueId);
            }

            const itemCodeUpper = String(item?.code || item?.details?.code || '').toUpperCase();
            const isSavedLocallyWabiz =
              itemCodeUpper === 'WABIZ_FORBIDDEN_NON_BUSINESS' &&
              Boolean(
                item?.savedLocally ||
                  item?.details?.savedLocally ||
                  item?.details?.saved_locally ||
                  item?.details?.response?.savedLocally
              );
            const effectiveLevel =
              rawLevel === 'warn' || isSavedLocallyWabiz ? 'warn' : 'error';
            const effectiveRequiresAction = isSavedLocallyWabiz
              ? false
              : Boolean(
                  item?.requiresAction ??
                    item?.requires_action ??
                    (effectiveLevel === 'error' && (rawLevel === 'error' || rawLevel === 'fatal'))
                );

            const itemTenant = extractLogItemTenantId(item);
            const isFrontendRow = Boolean(
              item?.isFrontend ||
                item?.details?.source === 'frontend' ||
                (item?.details?.log_source &&
                  !String(item.details.log_source).toLowerCase().includes('servidor node'))
            );

            const extractedUrl =
              item?.endpoint ||
              item?.details?.url ||
              item?.details?.endpoint ||
              item?.details?.details?.url ||
              undefined;
            const extractedMethod =
              item?.method ||
              item?.details?.method ||
              msg.match(/\b(?:em|\()\s*(GET|POST|PUT|PATCH|DELETE)\b/i)?.[1]?.toUpperCase() ||
              undefined;
            const rawHttpStatus =
              item?.httpStatus ??
              item?.details?.status ??
              item?.details?.http_status ??
              item?.details?.httpStatus ??
              (msg.match(/\bHTTP(?: Error)?\s+(\d{3})\b/i)?.[1]
                ? Number(msg.match(/\bHTTP(?: Error)?\s+(\d{3})\b/i)![1])
                : undefined);
            const extractedHttpStatus =
              typeof rawHttpStatus === 'number' && Number.isFinite(rawHttpStatus)
                ? rawHttpStatus
                : undefined;

            const rawExplicitNode =
              item?.details?.node ||
              item?.details?.nodeId ||
              item?.details?.node_id ||
              item?.details?.details?.node ||
              (!isFrontendRow ? item?.nodeId : null) ||
              null;
            const urlNode =
              typeof extractedUrl === 'string'
                ? extractedUrl.includes('wh1ss8sy848ufj6zh8t492y7') ||
                  extractedUrl.includes('api-alpha')
                  ? 'ALFA-A'
                  : extractedUrl.includes('owckk0k8w8soo40w40owc4ss')
                    ? 'PROD-C'
                    : null
                : null;
            const normalizedDetailNode =
              rawExplicitNode === 'production-worker'
                ? 'PROD-C'
                : rawExplicitNode === 'alpha-worker'
                  ? 'ALFA-A'
                  : rawExplicitNode;

            const resolvedNodeId = isFrontendRow
              ? normalizedDetailNode || urlNode || undefined
              : normalizedDetailNode || urlNode || node.nodeId;

            const resolvedSource =
              item?.originSource ||
              (isFrontendRow
                ? String(item?.details?.log_source || 'Frontend (App Web)')
                : `Servidor Node.js (${resolvedNodeId || node.nodeId})`);

            onEvent({
              level: effectiveLevel,
              subsystem: item?.subsystem,
              code: item?.code,
              message: msg,
              source: resolvedSource,
              nodeId: resolvedNodeId,
              tenantId: itemTenant,
              instanceId:
                item?.instanceId ||
                item?.instance_id ||
                item?.details?.instanceId ||
                item?.details?.instance_id,
              waPlatform:
                item?.waPlatform ||
                item?.details?.waPlatform ||
                item?.details?.wa_platform,
              endpoint: extractedUrl,
              method: extractedMethod,
              httpStatus: extractedHttpStatus,
              traceId: item?.traceId,
              origin: 'backend_sync',
              requiresAction: effectiveRequiresAction,
              severity: isSavedLocallyWabiz
                ? 'medium'
                : item?.severity ||
                  (rawLevel === 'fatal'
                    ? 'critical'
                    : effectiveLevel === 'error'
                      ? 'high'
                      : 'medium'),
              timestamp: item?.timestamp || item?.created_at,
              firstSeen: item?.firstSeen,
              lastSeen: item?.lastSeen,
              occurrences: item?.occurrences || item?.count || 1,
              skipPersist: true,
              details: {
                ...item,
                dbLogId: item?.dbLogId || (item?.source === 'system_logs' ? item?.id : undefined)
              }
            });
            ingestedCount++;
          }

          if (candidate.isFullRecent) {
            nodeFullRecentHydratedLookback[cursorKey] = Math.max(
              hydratedLookback,
              resolvedLookbackMinutes
            );
          }

          if (maxTs > 0) {
            nodeLastSyncCursor[cursorKey] = String(maxTs);
          } else if (!nodeLastSyncCursor[cursorKey]) {
            nodeLastSyncCursor[cursorKey] = String(referenceNowMs);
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
