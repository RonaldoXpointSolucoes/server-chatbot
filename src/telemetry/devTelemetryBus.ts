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
  createInstrumentedFetch
} from './fetchInterceptorCore.ts';
import type { ClassifyFetchAbortInput, InspectApiJsonResult } from './fetchInterceptorCore.ts';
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
  createInstrumentedFetch
};
export type { ClassifyFetchAbortInput, InspectApiJsonResult };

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

/**
 * Initializes global frontend 360° telemetry hooks ONCE (window.fetch, window.onerror,
 * unhandledrejection, console.error, console.warn). Safe & idempotent if called multiple times.
 */
export function initDevTelemetryBus(): void {
  if (typeof window === 'undefined' || isBusInitialized) return;
  isBusInitialized = true;

  // 1. Unified Fetch Interceptor
  if (typeof window.fetch === 'function') {
    const nativeFetch = window.fetch.bind(window);
    window.fetch = createInstrumentedFetch(nativeFetch, reportTelemetryEvent, {
      onTransientNetworkAnomaly: (ts) => {
        lastNetworkAnomalyAt = ts;
      }
    });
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
      const firstStr = typeof args[0] === 'string' ? args[0] : args[0]?.message || '';
      if (firstStr.includes('[Conferência Caixa]')) return;

      const joined = args
        .map((a) => (typeof a === 'string' ? a : a?.message || a?.stack || ''))
        .join(' ');

      if (
        isDevHmrNoise(firstStr, joined) ||
        shouldSuppressTelemetryNoise({ message: firstStr || joined, stackOrSource: joined })
      ) {
        return;
      }
      if (
        shouldSuppressConsoleNetworkError({
          message: firstStr || joined,
          rawDetails: joined,
          navigatorOnline: typeof navigator !== 'undefined' ? navigator.onLine : true,
          lastNetworkLogAt: lastNetworkAnomalyAt,
          nowMs: Date.now()
        })
      ) {
        return;
      }

      const serialized = args.map((arg) =>
        arg instanceof Error ? { name: arg.name, message: arg.message, stack: arg.stack } : arg
      );
      const resolvedMsg = firstStr || 'Erro App Frontend (Console)';
      const isNet = isTransientNetworkFetchMessage(resolvedMsg);

      reportTelemetryEvent({
        level: isNet ? 'warn' : 'error',
        origin: 'global_trap',
        source: 'Console (Frontend)',
        severity: isNet ? 'low' : 'high',
        message: resolvedMsg,
        details: { args: serialized, route: window.location.pathname }
      });
    } catch {
      // ignore console hook errors
    }
  };

  console.warn = (...args: any[]) => {
    originalConsoleWarn(...args);
    try {
      const firstStr = typeof args[0] === 'string' ? args[0] : args[0]?.message || '';
      if (!firstStr || firstStr.includes('[Conferência Caixa]') || firstStr.includes('[DevLogger]')) {
        return;
      }
      const joined = args
        .map((a) => (typeof a === 'string' ? a : a?.message || ''))
        .join(' ');
      if (shouldSuppressTelemetryNoise({ message: firstStr || joined, stackOrSource: joined })) {
        return;
      }

      reportTelemetryEvent({
        level: 'warn',
        origin: 'global_trap',
        source: 'Console (Frontend)',
        severity: 'medium',
        message: firstStr,
        details: { args, route: window.location.pathname }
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

const nodeLastSyncCursor: Record<string, string> = {};

/**
 * Polls `/api/v1/system/logs/recent-errors` (and `/api/v1/system/logs/recent` when drawer is open)
 * across `PROD-C` AND `ALFA-A` using `x-devlogger-probe: 1` so probe errors never self-loop.
 */
export async function syncBackendRecentErrors(options: {
  tenantId?: string | null;
  includeFullRecent?: boolean;
} = {}): Promise<number> {
  const activeTenantId = resolveActiveTenantId(options.tenantId);
  const nodes = getMonitoredEngineNodes(activeTenantId);
  let ingestedCount = 0;

  const headers = await buildEngineAuthHeaders(activeTenantId, {
    includeContentType: false,
    isProbe: true
  });

  await Promise.all(
    nodes.map(async (node) => {
      const cursorKey = `${node.nodeId}:${activeTenantId || 'global'}`;
      const since = nodeLastSyncCursor[cursorKey] || '0';

      const endpointsToTry: string[] = [];
      if (options.includeFullRecent) {
        const qs = new URLSearchParams({ limit: '60' });
        if (activeTenantId) qs.set('tenantId', activeTenantId);
        if (since !== '0') qs.set('since', since);
        endpointsToTry.push(`${node.baseUrl}/api/v1/system/logs/recent?${qs.toString()}`);
      }
      endpointsToTry.push(
        `${node.baseUrl}/api/v1/system/logs/recent-errors?since=${encodeURIComponent(since)}${
          activeTenantId ? `&tenantId=${encodeURIComponent(activeTenantId)}` : ''
        }`
      );

      for (const endpointUrl of endpointsToTry) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 5000);
        try {
          const resp = await fetch(endpointUrl, {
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

            // Enforce strict tenant isolation if item carries an explicit tenantId different from active workspace (unless platform admin)
            const itemTenant =
              item?.tenantId || item?.tenant_id || item?.company_id || item?.details?.tenantId || null;
            if (
              activeTenantId &&
              itemTenant &&
              itemTenant !== activeTenantId &&
              !isPlatformAdminSession()
            ) {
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

            reportTelemetryEvent({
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
              requiresAction: Boolean(item?.requiresAction || rawLevel === 'error' || rawLevel === 'fatal'),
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
