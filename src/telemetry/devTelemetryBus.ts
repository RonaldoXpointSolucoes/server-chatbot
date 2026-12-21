import { useDevStore } from '../store/devStore';
import {
  isTransientNetworkFetchMessage,
  shouldSuppressConsoleNetworkError
} from '../utils/devLoggerNetworkFilter';
import {
  shouldSuppressTelemetryNoise,
  inferSubsystem,
  isDevHmrNoise
} from './noisePolicy.ts';
import type { TelemetrySubsystem } from './noisePolicy.ts';
import {
  extractHeaderValue,
  isDevLoggerProbeRequest,
  classifyFetchAbort,
  inspectLogicalApiJsonBody,
  createInstrumentedFetch,
  runBackendErrorSync,
  resetBackendSyncCursors,
  setBackendClearedWatermark,
  getBackendClearedWatermark,
  formatConsoleTelemetryArgs,
  extractLogItemTenantId,
  isLogItemAllowedForTenant,
  isActiveBeaconErrorLog,
  DEFAULT_LIVE_LOOKBACK_MINUTES,
  createWakeAndNetworkTransitionTracker,
  createRealtimeChannelErrorTracker,
  createProfilePictureNegativeCache,
  buildProfilePictureCacheKey,
  DEFAULT_PROFILE_PICTURE_NEGATIVE_TTL_MS
} from './fetchInterceptorCore.ts';
import type {
  ClassifyFetchAbortInput,
  InspectApiJsonResult,
  WakeAndNetworkTransitionTracker,
  WakeTransitionTrackerOptions,
  WakeTransitionReason,
  RealtimeChannelErrorTracker,
  RealtimeFailureCheckInput,
  RealtimeFailureDecision,
  ProfilePictureNegativeCache
} from './fetchInterceptorCore.ts';
import {
  buildEngineAuthHeaders,
  getRegisteredTenantContext,
  isPlatformAdminSession,
  resolveActiveTenantId,
  resolveEngineBaseUrl,
  XPOINT_PLATFORM_ADMIN_TENANT_ID
} from '../utils/engineAuthHeaders';
import { ENVIRONMENTS } from '../services/environmentService';

export {
  extractHeaderValue,
  isDevLoggerProbeRequest,
  classifyFetchAbort,
  inspectLogicalApiJsonBody,
  createInstrumentedFetch,
  runBackendErrorSync,
  resetBackendSyncCursors,
  setBackendClearedWatermark,
  getBackendClearedWatermark,
  formatConsoleTelemetryArgs,
  extractLogItemTenantId,
  isLogItemAllowedForTenant,
  isActiveBeaconErrorLog,
  DEFAULT_LIVE_LOOKBACK_MINUTES,
  createWakeAndNetworkTransitionTracker,
  createRealtimeChannelErrorTracker,
  createProfilePictureNegativeCache,
  buildProfilePictureCacheKey,
  DEFAULT_PROFILE_PICTURE_NEGATIVE_TTL_MS
};
export type {
  ClassifyFetchAbortInput,
  InspectApiJsonResult,
  WakeAndNetworkTransitionTracker,
  WakeTransitionTrackerOptions,
  WakeTransitionReason,
  RealtimeChannelErrorTracker,
  RealtimeFailureCheckInput,
  RealtimeFailureDecision,
  ProfilePictureNegativeCache
};

export const globalWakeTransitionTracker = createWakeAndNetworkTransitionTracker();
export const globalRealtimeChannelErrorTracker = createRealtimeChannelErrorTracker(3);
export const globalProfilePictureNegativeCache = createProfilePictureNegativeCache();

export function isInWakeOrNetworkGraceWindow(nowMs?: number): boolean {
  return globalWakeTransitionTracker.isInGraceWindow(nowMs);
}

export const ALPHA_HOMOLOG_INSTANCES = new Set([
  'cc4efe36-f391-4b3d-a24c-ddcd8a293cf6', // FoodNext
  '5c78d358-d449-41c4-b396-a04ab20a39e4' // Ronaldo-Web
]);

export interface TelemetryEventInput {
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

/**
 * Emits a structured 360° telemetry event into DevLogger with canonical noise filtering & deduplication.
 */
export function reportTelemetryEvent(event: TelemetryEventInput): void {
  try {
    const level = event.level || 'error';
    const subsystem = inferSubsystem({
      explicitSubsystem: event.subsystem,
      message: event.message,
      source: event.source,
      url: event.endpoint,
      code: event.code
    });

    useDevStore.getState().addLog({
      type: level,
      subsystem,
      code: event.code,
      message: event.message,
      source: event.source || subsystem,
      tenantId: event.tenantId || undefined,
      instanceId: event.instanceId || undefined,
      httpStatus: event.httpStatus,
      endpoint: event.endpoint,
      method: event.method,
      nodeId: event.nodeId,
      waPlatform: event.waPlatform,
      traceId: event.traceId,
      origin: event.origin,
      severity: event.severity,
      requiresAction: event.requiresAction,
      timestamp: event.timestamp,
      firstSeen: event.firstSeen,
      lastSeen: event.lastSeen,
      occurrences: event.occurrences,
      skipPersist: event.skipPersist,
      details: event.details
    });
  } catch {
    // Non-blocking telemetry safeguard
  }
}

let isBusInitialized = false;
let lastNetworkAnomalyAt = 0;
let lastFetchErrorSnapshot: { text: string; at: number } | null = null;

/**
 * Initializes global frontend 360° telemetry hooks ONCE (window.fetch, window.onerror,
 * unhandledrejection, console.error, console.warn). Safe & idempotent if called multiple times.
 */
export function initDevTelemetryBus(): void {
  if (typeof window === 'undefined' || isBusInitialized) return;
  isBusInitialized = true;

  // 0. Start global OS wake-from-sleep & network-transition tracker (2s heartbeat + 10s grace)
  globalWakeTransitionTracker.start(
    window,
    typeof document !== 'undefined' ? document : undefined
  );

  // 1. Unified Fetch Interceptor
  if (typeof window.fetch === 'function') {
    const nativeFetch = window.fetch.bind(window);
    window.fetch = createInstrumentedFetch(
      nativeFetch,
      (ev) => {
        lastFetchErrorSnapshot = { text: String(ev.message || '').toLowerCase(), at: Date.now() };
        reportTelemetryEvent(ev);
      },
      {
        wakeTracker: globalWakeTransitionTracker,
        onTransientNetworkAnomaly: (ts) => {
          lastNetworkAnomalyAt = ts;
        }
      }
    );
  }

  // 2. Unified window.onerror listener (single registration across the entire app)
  window.addEventListener('error', (event: ErrorEvent) => {
    if (!event || event.message === 'Script error.') return;
    if ((event.error as any)?.__reportedByDevTelemetry) return;

    const msg = String(event.message || event.error?.message || 'Uncaught Window Error');
    const stack = String(event.error?.stack || '');
    if (
      isDevHmrNoise(msg, `${event.filename || ''} ${stack}`) ||
      shouldSuppressTelemetryNoise({ message: msg, stackOrSource: stack })
    ) {
      return;
    }
    if (event.error && typeof event.error === 'object') {
      try {
        (event.error as any).__reportedByDevTelemetry = true;
      } catch {
        // frozen error object
      }
    }

    reportTelemetryEvent({
      level: 'error',
      code: event.error?.name || 'WINDOW_ONERROR',
      origin: 'global_trap',
      source: 'Window Error',
      severity: 'high',
      requiresAction: true,
      message: msg,
      details: {
        filename: event.filename,
        lineno: event.lineno,
        colno: event.colno,
        stack,
        route: window.location.pathname
      }
    });
  });

  // 3. Unified unhandledrejection listener (single registration across the entire app)
  window.addEventListener('unhandledrejection', (event: PromiseRejectionEvent) => {
    const reason = event?.reason;
    if (reason && typeof reason === 'object' && (reason as any).__reportedByDevTelemetry) {
      return;
    }
    const reasonMsg =
      reason instanceof Error
        ? reason.message
        : typeof reason === 'string'
          ? reason
          : JSON.stringify(reason || 'Unhandled Promise Rejection');
    const reasonStack = reason instanceof Error ? reason.stack || '' : '';

    if (
      isDevHmrNoise(reasonMsg, reasonStack) ||
      shouldSuppressTelemetryNoise({ message: reasonMsg, stackOrSource: reasonStack })
    ) {
      return;
    }
    if (
      shouldSuppressConsoleNetworkError({
        message: reasonMsg,
        rawDetails: reasonStack,
        navigatorOnline: typeof navigator !== 'undefined' ? navigator.onLine : true,
        lastNetworkLogAt: lastNetworkAnomalyAt,
        nowMs: Date.now()
      })
    ) {
      return;
    }

    const isNetNoise = isTransientNetworkFetchMessage(reasonMsg);
    reportTelemetryEvent({
      level: isNetNoise ? 'warn' : 'error',
      code: isNetNoise ? 'PROMISE_NETWORK_FLAP' : 'UNHANDLED_REJECTION',
      origin: 'global_trap',
      source: 'Promise Rejection',
      severity: isNetNoise ? 'low' : 'high',
      requiresAction: !isNetNoise,
      message: reasonMsg || 'Unhandled Promise Rejection',
      details: {
        stack: reasonStack,
        route: window.location.pathname
      }
    });
  });

  // 4. Unified console.error & console.warn interceptors
  const originalConsoleError = console.error.bind(console);
  const originalConsoleWarn = console.warn.bind(console);

  console.error = (...args: any[]) => {
    originalConsoleError(...args);
    try {
      if (args.some((a) => a && typeof a === 'object' && a.__reportedByDevTelemetry)) {
        return;
      }
      const { message: resolvedMsg, serializedArgs, extractedCode } =
        formatConsoleTelemetryArgs(args);
      if (resolvedMsg.includes('[Conferência Caixa]')) return;

      const joined = serializedArgs
        .map((a) =>
          typeof a === 'string'
            ? a
            : a?.stack || a?.message || JSON.stringify(a)
        )
        .join(' ');

      if (
        isDevHmrNoise(resolvedMsg, joined) ||
        shouldSuppressTelemetryNoise({
          message: resolvedMsg,
          stackOrSource: joined,
          code: extractedCode
        })
      ) {
        return;
      }
      if (
        shouldSuppressConsoleNetworkError({
          message: resolvedMsg,
          rawDetails: joined,
          navigatorOnline: typeof navigator !== 'undefined' ? navigator.onLine : true,
          lastNetworkLogAt: lastNetworkAnomalyAt,
          nowMs: Date.now()
        })
      ) {
        return;
      }

      // Skip redundant `console.error('Erro na interação:', err)` wrapper when `fetch_interceptor`
      // already captured the exact same underlying HTTP/API error `< 1500ms` ago
      if (
        lastFetchErrorSnapshot &&
        Date.now() - lastFetchErrorSnapshot.at < 1500 &&
        args.some((a) => {
          const errText =
            a instanceof Error
              ? a.message
              : a && typeof a === 'object' && typeof a.message === 'string'
                ? a.message
                : '';
          return (
            Boolean(errText && errText.length >= 6) &&
            lastFetchErrorSnapshot!.text.includes(errText.toLowerCase())
          );
        })
      ) {
        return;
      }

      const isNet = isTransientNetworkFetchMessage(resolvedMsg);

      reportTelemetryEvent({
        level: isNet ? 'warn' : 'error',
        code: extractedCode,
        origin: 'global_trap',
        source: 'Console (Frontend)',
        severity: isNet ? 'low' : 'high',
        message: resolvedMsg,
        details: { args: serializedArgs, route: window.location.pathname }
      });
    } catch {
      // ignore console hook errors
    }
  };

  console.warn = (...args: any[]) => {
    originalConsoleWarn(...args);
    try {
      const { message: resolvedWarnMsg, serializedArgs, extractedCode } =
        formatConsoleTelemetryArgs(args);
      if (
        !resolvedWarnMsg ||
        resolvedWarnMsg.includes('[Conferência Caixa]') ||
        resolvedWarnMsg.includes('[DevLogger]')
      ) {
        return;
      }
      const joined = serializedArgs
        .map((a) => (typeof a === 'string' ? a : a?.message || JSON.stringify(a)))
        .join(' ');
      if (
        shouldSuppressTelemetryNoise({
          message: resolvedWarnMsg,
          stackOrSource: joined,
          code: extractedCode
        })
      ) {
        return;
      }

      reportTelemetryEvent({
        level: 'warn',
        code: extractedCode,
        origin: 'global_trap',
        source: 'Console (Frontend)',
        severity: 'medium',
        message: resolvedWarnMsg,
        details: { args: serializedArgs, route: window.location.pathname }
      });
    } catch {
      // ignore console hook errors
    }
  };
}

export interface MonitoredEngineNode {
  nodeId: 'PROD-C' | 'ALFA-A';
  label: string;
  baseUrl: string;
}

/**
 * Determines whether the current workspace/operator should also monitor ALFA-A (`alpha-worker`),
 * e.g. when X-Point Soluções or any tenant with alpha instances is active, or for platform admins.
 */
export function shouldMonitorAlphaNode(explicitTenantId?: string | null): boolean {
  const tenantId = resolveActiveTenantId(explicitTenantId);
  if (tenantId === XPOINT_PLATFORM_ADMIN_TENANT_ID) return true;
  if (isPlatformAdminSession()) return true;

  const ctx = getRegisteredTenantContext();
  if (Array.isArray(ctx?.rawInstances)) {
    const ownsAlpha = ctx!.rawInstances.some(
      (inst: any) =>
        ALPHA_HOMOLOG_INSTANCES.has(String(inst?.id || '')) ||
        String(inst?.assigned_node_id || '')
          .toLowerCase()
          .includes('alpha')
    );
    if (ownsAlpha) return true;
  }

  try {
    if (typeof window !== 'undefined' && localStorage.getItem('chatboot.environment') === 'alpha') {
      return true;
    }
  } catch {
    // ignore
  }

  return false;
}

export function getMonitoredEngineNodes(explicitTenantId?: string | null): MonitoredEngineNode[] {
  const prodUrl = (
    ENVIRONMENTS?.production?.url ||
    resolveEngineBaseUrl() ||
    'https://owckk0k8w8soo40w40owc4ss.69.62.92.212.sslip.io'
  ).replace(/\/+$/, '');

  const alphaUrl = (
    ENVIRONMENTS?.alpha?.url ||
    'https://wh1ss8sy848ufj6zh8t492y7.69.62.92.212.sslip.io'
  ).replace(/\/+$/, '');

  const nodes: MonitoredEngineNode[] = [
    { nodeId: 'PROD-C', label: 'Produção (PROD-C)', baseUrl: prodUrl }
  ];

  if (alphaUrl && alphaUrl !== prodUrl && shouldMonitorAlphaNode(explicitTenantId)) {
    nodes.push({ nodeId: 'ALFA-A', label: 'Homologação (ALFA-A)', baseUrl: alphaUrl });
  }

  return nodes;
}

/**
 * Polls `/api/v1/system/logs/recent-errors` (and `/api/v1/system/logs/recent` when drawer is open)
 * across `PROD-C` AND `ALFA-A` using `x-devlogger-probe: 1` so probe errors never self-loop.
 * Tracks `nodeFullRecentHydrated` separately from `nodeLastSyncCursor` so the first drawer-open
 * hydration always loads historical `system_logs` without skipping rows older than boot timestamp.
 */
export async function syncBackendRecentErrors(options: {
  tenantId?: string | null;
  includeFullRecent?: boolean;
  includeGlobal?: boolean;
  lookbackMinutes?: number;
  fetchImpl?: typeof fetch;
} = {}): Promise<number> {
  const activeTenantId =
    options.tenantId === null ? null : resolveActiveTenantId(options.tenantId);
  const nodes = getMonitoredEngineNodes(activeTenantId);
  const headers = await buildEngineAuthHeaders(activeTenantId, {
    includeContentType: false,
    isProbe: true
  });

  return runBackendErrorSync({
    activeTenantId,
    includeFullRecent: Boolean(options.includeFullRecent),
    includeGlobal: Boolean(options.includeGlobal),
    lookbackMinutes: options.lookbackMinutes ?? DEFAULT_LIVE_LOOKBACK_MINUTES,
    nodes,
    headers,
    isPlatformAdmin: isPlatformAdminSession(),
    fetchImpl: options.fetchImpl || fetch,
    onEvent: (event) => reportTelemetryEvent(event as TelemetryEventInput)
  });
}

/**
 * Permanently acknowledges / resolves logs in both `PROD-C` + `ALFA-A` RAM `errorBuffer`
 * and Supabase `public.system_logs` (`payload.resolved = true`), plus records a local
 * cleared-at watermark so cleared historical DB logs never resurrect on page reload.
 */
export async function acknowledgeBackendLogs(options: {
  tenantId?: string | null;
  ids?: string[];
  clearAllForScope?: boolean;
  includeGlobal?: boolean;
  fetchImpl?: typeof fetch;
} = {}): Promise<void> {
  const activeTenantId =
    options.tenantId === null ? null : resolveActiveTenantId(options.tenantId);
  const clearAllForScope =
    Boolean(options.clearAllForScope) || !options.ids || options.ids.length === 0;

  if (clearAllForScope) {
    setBackendClearedWatermark(activeTenantId, Date.now());
  }

  const nodes = getMonitoredEngineNodes(activeTenantId);
  const headers = await buildEngineAuthHeaders(activeTenantId, {
    includeContentType: true,
    isProbe: true
  });
  const fetchFn = options.fetchImpl || fetch;

  await Promise.allSettled(
    nodes.map((node) =>
      fetchFn(`${node.baseUrl}/api/v1/system/logs/ack`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          tenantId: activeTenantId,
          ids: options.ids || [],
          clearAllForScope,
          includeGlobal: Boolean(options.includeGlobal)
        })
      })
    )
  );
}
