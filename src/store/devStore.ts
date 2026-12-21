import { create } from 'zustand';
import { v4 as uuidv4 } from 'uuid';
import { persist } from 'zustand/middleware';
import { supabase } from '../services/supabase';
import { shouldSkipDuplicateServerLog } from '../utils/devLoggerNetworkFilter';
import {
  shouldSuppressTelemetryNoise,
  inferSubsystem,
  buildTelemetryFingerprint
} from '../telemetry/noisePolicy.ts';
import type { TelemetrySubsystem } from '../telemetry/noisePolicy.ts';

const seenServerLogIds = new Set<string>();

export interface LogEntry {
  id: string;
  type: 'log' | 'info' | 'warn' | 'error' | 'success';
  message: string;
  source: string;
  timestamp: string;
  firstSeen?: string;
  lastSeen?: string;
  occurrences?: number;
  fingerprint?: string;
  subsystem?: TelemetrySubsystem;
  code?: string;
  httpStatus?: number;
  endpoint?: string;
  method?: string;
  nodeId?: string;
  waPlatform?: string;
  traceId?: string;
  origin?: string;
  details?: any;
  tenantId?: string;
  instanceId?: string;
  requiresAction?: boolean;
  severity?: 'critical' | 'high' | 'medium' | 'low';
  step?: {
    current: number;
    total: number;
    title: string;
    status?: 'active' | 'success' | 'error' | 'timeout';
  };
}

export type AddLogInput = Omit<LogEntry, 'id' | 'timestamp'> & {
  timestamp?: string;
  skipPersist?: boolean;
};

interface DevStore {
  logs: LogEntry[];
  isVisible: boolean;
  isEnabled: boolean;
  showServerLogs: boolean;
  addLog: (log: AddLogInput) => void;
  addBreadcrumb: (
    stepIndex: number,
    totalSteps: number,
    title: string,
    source?: string,
    details?: any,
    status?: 'active' | 'success' | 'error' | 'timeout'
  ) => void;
  log: (
    type: 'log' | 'info' | 'warn' | 'error' | 'success',
    message: string,
    details?: any,
    source?: string
  ) => void;
  clearLogs: () => void;
  removeLog: (logId: string, fingerprint?: string) => void;
  toggleVisibility: () => void;
  toggleEnabled: () => void;
  setShowServerLogs: (val: boolean) => void;
}

function sanitizeLogDetails(rawDetails: any): any {
  if (rawDetails === undefined || rawDetails === null) return rawDetails;
  try {
    if (typeof rawDetails === 'string') {
      if (rawDetails.includes('data:image') || rawDetails.length > 2000) {
        return rawDetails.substring(0, 600) + '... [Truncado para performance]';
      }
      return rawDetails;
    }
    if (typeof rawDetails === 'object') {
      const copy: Record<string, any> = Array.isArray(rawDetails) ? [] : {};
      for (const [k, v] of Object.entries(rawDetails)) {
        if (typeof v === 'string' && (v.includes('data:image') || v.length > 2000)) {
          copy[k] = v.substring(0, 250) + '... [Imagem/Texto Extenso Omitido]';
        } else {
          copy[k] = v;
        }
      }
      return copy;
    }
    return rawDetails;
  } catch {
    return '[Dados omitidos]';
  }
}

export const useDevStore = create<DevStore>()(
  persist(
    (set, get) => ({
      logs: [],
      isVisible: false,
      isEnabled: false,
      showServerLogs: false,

      addLog: (log) => {
        const msg = String(log.message || '').trim();
        const lowerMsg = msg.toLowerCase();
        const rawUrl = log.endpoint || log.details?.url || log.details?.endpoint || undefined;
        const rawCode = log.code || log.details?.code || log.details?.errorCode || undefined;

        // 0. Never ingest `{ skipped: true }` benign Personal WhatsApp catalog/presence responses
        if (
          log.details?.skipped === true ||
          log.details?.response?.skipped === true
        ) {
          return;
        }

        // 1. Canonical Anchored-Regex Noise Policy (single source of truth across frontend)
        if (
          shouldSuppressTelemetryNoise({
            message: msg,
            stackOrSource: `${log.source || ''} ${log.details?.stack || ''}`,
            level: log.type,
            subsystem: log.subsystem,
            code: rawCode,
            url: rawUrl
          })
        ) {
          return;
        }

        // 2. Skip exact duplicate backend/DB logEntry.id across SSE init + /recent + /recent-errors polling
        const backendCandidateId =
          log.origin === 'backend_sync'
            ? log.details?.dbLogId || log.details?.id || null
            : null;
        if (
          shouldSkipDuplicateServerLog({
            existingLogs: get().logs,
            seenIds: seenServerLogIds,
            source: log.source,
            details: log.details,
            candidateId: backendCandidateId
          })
        ) {
          return;
        }

        // 3. Classify subsystem, timeout & severity
        const isSavedLocallyWabiz =
          String(rawCode || '').toUpperCase() === 'WABIZ_FORBIDDEN_NON_BUSINESS' &&
          Boolean(
            log.details?.savedLocally ||
              log.details?.saved_locally ||
              log.details?.response?.savedLocally
          );

        const isTimeoutError =
          !isSavedLocallyWabiz &&
          (rawCode === 'HTTP_TIMEOUT' ||
            msg.includes('MIGALHA ERRO TIMEOUT') ||
            lowerMsg.includes('tempo limite excedido') ||
            lowerMsg.includes('tempo limite esgotado') ||
            lowerMsg.includes('demorou mais de 3 minutos') ||
            lowerMsg.includes('timeout de 3 minutos'));

        const baseType = isSavedLocallyWabiz ? 'warn' : log.type;
        const finalType = isTimeoutError && baseType !== 'warn' ? 'error' : baseType;
        const resolvedSubsystem = inferSubsystem({
          explicitSubsystem: log.subsystem || log.details?.subsystem,
          message: msg,
          source: log.source,
          url: rawUrl,
          code: rawCode
        });

        const isActionRequired = isSavedLocallyWabiz
          ? false
          : typeof log.requiresAction === 'boolean'
            ? log.requiresAction
            : Boolean(
                isTimeoutError ||
                  (finalType === 'error' &&
                    (resolvedSubsystem === 'SUPABASE_RLS' ||
                      resolvedSubsystem === 'BAILEYS_XMPP' ||
                      resolvedSubsystem === 'GASTROFOOD' ||
                      resolvedSubsystem === 'PIX')) ||
                  lowerMsg.includes('requires_action') ||
                  lowerMsg.includes('ação requerida') ||
                  lowerMsg.includes('acao requerida') ||
                  lowerMsg.includes('watchdog') ||
                  lowerMsg.includes("presa em status 'connecting'") ||
                  lowerMsg.includes('gateway http lento ou inacessível') ||
                  lowerMsg.includes('falha ao comunicar com motor')
              );

        const finalSeverity = isSavedLocallyWabiz
          ? 'medium'
          : isTimeoutError
            ? log.severity || 'high'
            : log.severity ||
              (finalType === 'error' ? 'high' : finalType === 'warn' ? 'medium' : 'low');

        const sanitizedDetails = sanitizeLogDetails(log.details);

        const storageTenant =
          typeof window !== 'undefined'
            ? localStorage.getItem('current_tenant_id') ||
              sessionStorage.getItem('current_tenant_id')
            : null;

        const isBackendSynced =
          log.origin === 'backend_sync' ||
          String(log.source || '').toLowerCase().includes('servidor node') ||
          sanitizedDetails?.source === 'system_logs';

        const extractedTenant =
          log.tenantId ||
          sanitizedDetails?.tenantId ||
          sanitizedDetails?.tenant_id ||
          sanitizedDetails?.company_id ||
          (isBackendSynced ? undefined : storageTenant || undefined);

        const extractedInstance =
          log.instanceId ||
          sanitizedDetails?.instanceId ||
          sanitizedDetails?.instance_id ||
          msg.match(/instância\s+([a-zA-Z0-9_-]+)/i)?.[1] ||
          (typeof rawUrl === 'string'
            ? rawUrl.match(/\/instances\/([0-9a-fA-F-]{8,})\//)?.[1]
            : undefined) ||
          undefined;

        const resolvedMethod =
          log.method ||
          sanitizedDetails?.method ||
          msg.match(/\bem\s+(GET|POST|PUT|PATCH|DELETE)\b/i)?.[1]?.toUpperCase() ||
          undefined;

        const resolvedHttpStatus =
          log.httpStatus ??
          (typeof sanitizedDetails?.status === 'number' ? sanitizedDetails.status : undefined) ??
          (typeof sanitizedDetails?.httpStatus === 'number'
            ? sanitizedDetails.httpStatus
            : undefined);

        const resolvedNodeId =
          log.nodeId ||
          sanitizedDetails?.nodeId ||
          sanitizedDetails?.node ||
          (typeof rawUrl === 'string'
            ? rawUrl.includes('wh1ss8sy848ufj6zh8t492y7') || rawUrl.includes('api-alpha')
              ? 'ALFA-A'
              : rawUrl.includes('owckk0k8w8soo40w40owc4ss')
                ? 'PROD-C'
                : undefined
            : undefined);

        const resolvedWaPlatform =
          log.waPlatform || sanitizedDetails?.waPlatform || undefined;

        const resolvedTraceId = log.traceId || sanitizedDetails?.traceId || undefined;

        const nowIso = log.timestamp || new Date().toISOString();
        const fingerprint =
          log.fingerprint ||
          (!log.step
            ? buildTelemetryFingerprint({
                subsystem: resolvedSubsystem,
                level: finalType,
                method: resolvedMethod,
                url: rawUrl,
                httpStatus: resolvedHttpStatus,
                code: rawCode,
                message: msg,
                source: log.source
              })
            : undefined);

        const state = get();

        // 4. Per-Fingerprint In-Place Deduplication (occurrences counter + firstSeen/lastSeen)
        if (fingerprint) {
          const existingIdx = state.logs.findIndex((item) => item.fingerprint === fingerprint);
          if (existingIdx !== -1) {
            const existing = state.logs[existingIdx];
            const prevLastMs = new Date(existing.lastSeen || existing.timestamp).getTime();
            const nextMs = new Date(nowIso).getTime();
            // Coalesce simultaneous fetch_interceptor + ui_handler reports of the exact same click (<500ms)
            const isCrossLayerSameEvent =
              Boolean(existing.origin && log.origin && existing.origin !== log.origin) &&
              Math.abs(nextMs - prevLastMs) < 3000;

            const incomingOccurrences = Math.max(1, Number(log.occurrences || 1));
            const nextOccurrences = isCrossLayerSameEvent
              ? Math.max(existing.occurrences || 1, incomingOccurrences)
              : (existing.occurrences || 1) + incomingOccurrences;

            const firstSeen =
              existing.firstSeen && existing.firstSeen < nowIso ? existing.firstSeen : nowIso;
            const lastSeen =
              (existing.lastSeen || existing.timestamp) > nowIso
                ? existing.lastSeen || existing.timestamp
                : nowIso;

            const mergedDetails =
              sanitizedDetails && typeof sanitizedDetails === 'object' &&
              existing.details && typeof existing.details === 'object' &&
              !Array.isArray(sanitizedDetails) && !Array.isArray(existing.details)
                ? { ...existing.details, ...sanitizedDetails }
                : sanitizedDetails ?? existing.details;

            const updatedEntry: LogEntry = {
              ...existing,
              type: isSavedLocallyWabiz ? 'warn' : existing.type,
              message: isCrossLayerSameEvent && log.origin === 'ui_handler' ? msg : existing.message,
              timestamp: lastSeen,
              firstSeen,
              lastSeen,
              occurrences: nextOccurrences,
              details: mergedDetails,
              code: rawCode || existing.code,
              httpStatus: resolvedHttpStatus ?? existing.httpStatus,
              endpoint: rawUrl || existing.endpoint,
              method: resolvedMethod || existing.method,
              nodeId: resolvedNodeId || existing.nodeId,
              waPlatform: resolvedWaPlatform || existing.waPlatform,
              traceId: resolvedTraceId || existing.traceId,
              tenantId: extractedTenant || existing.tenantId,
              instanceId: extractedInstance || existing.instanceId,
              requiresAction: isSavedLocallyWabiz
                ? false
                : Boolean(existing.requiresAction || isActionRequired),
              severity: isSavedLocallyWabiz
                ? 'medium'
                : existing.severity === 'critical' || finalSeverity === 'critical'
                  ? 'critical'
                  : existing.severity === 'high' || finalSeverity === 'high'
                    ? 'high'
                    : finalSeverity
            };

            set((curr) => {
              const remaining = curr.logs.filter((_, idx) => idx !== existingIdx);
              return { logs: [updatedEntry, ...remaining].slice(0, 250) };
            });
            return;
          }
        }

        const { skipPersist, timestamp: _customTs, ...restLog } = log;

        const newLog: LogEntry = {
          ...restLog,
          message: msg,
          type: finalType,
          subsystem: resolvedSubsystem,
          code: rawCode,
          httpStatus: resolvedHttpStatus,
          endpoint: rawUrl,
          method: resolvedMethod,
          nodeId: resolvedNodeId,
          waPlatform: resolvedWaPlatform,
          traceId: resolvedTraceId,
          fingerprint,
          occurrences: Math.max(1, Number(log.occurrences || 1)),
          firstSeen: log.firstSeen || nowIso,
          lastSeen: log.lastSeen || nowIso,
          details: sanitizedDetails,
          id: uuidv4(),
          timestamp: nowIso,
          tenantId: extractedTenant,
          instanceId: extractedInstance,
          requiresAction: isActionRequired,
          severity: finalSeverity
        };

        // 5. Async background persistence to system_logs (only warn/error, avoiding self-recursion on system_logs / backend mirrors)
        if (
          state.isEnabled &&
          !skipPersist &&
          (finalType === 'error' || finalType === 'warn')
        ) {
          const rawTenantId =
            extractedTenant ||
            (typeof window !== 'undefined' ? localStorage.getItem('tenantId') : null);
          const isValidUuid =
            typeof rawTenantId === 'string' &&
            /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(rawTenantId);
          const tenantId = isValidUuid ? rawTenantId : null;

          const lowerSrc = String(log.source || '').toLowerCase();
          const isRecursiveOrAlreadyBackendPersisted =
            lowerSrc.includes('devlogger') ||
            lowerSrc.includes('servidor node') ||
            lowerSrc.includes('auditoria preventiva') ||
            (typeof rawUrl === 'string' &&
              (rawUrl.includes('/system_logs') || rawUrl.includes('/api/v1/system/logs'))) ||
            lowerMsg.includes('system_logs') ||
            lowerMsg.includes('analyze-logs');

          if (!isRecursiveOrAlreadyBackendPersisted) {
            let safePayload: Record<string, unknown> | null = null;
            try {
              const basePayload: Record<string, unknown> = {
                source: 'frontend',
                log_source: log.source || 'Frontend',
                subsystem: resolvedSubsystem,
                code: rawCode || null,
                http_status: resolvedHttpStatus ?? null,
                endpoint: rawUrl || null,
                node_id: resolvedNodeId || null,
                wa_platform: resolvedWaPlatform || null,
                requires_action: isActionRequired,
                severity: finalSeverity,
                instance_id: extractedInstance || null
              };
              if (
                sanitizedDetails &&
                typeof sanitizedDetails === 'object' &&
                !Array.isArray(sanitizedDetails)
              ) {
                for (const [k, v] of Object.entries(sanitizedDetails)) {
                  const serializedVal = typeof v === 'string' ? v : JSON.stringify(v);
                  if (serializedVal && serializedVal.length > 600) {
                    basePayload[k] =
                      typeof v === 'string'
                        ? v.slice(0, 600) + '...'
                        : serializedVal.slice(0, 600) + '...';
                  } else if (v !== undefined) {
                    basePayload[k] = v;
                  }
                }
              } else if (sanitizedDetails !== undefined) {
                basePayload.raw_details = String(sanitizedDetails).slice(0, 800);
              }
              const checkLen = JSON.stringify(basePayload).length;
              safePayload =
                checkLen <= 3500
                  ? basePayload
                  : {
                      source: 'frontend',
                      log_source: log.source || 'Frontend',
                      subsystem: resolvedSubsystem,
                      code: rawCode || null,
                      requires_action: isActionRequired,
                      severity: finalSeverity,
                      instance_id: extractedInstance || null,
                      summary: JSON.stringify(basePayload).slice(0, 1800) + '...'
                    };
            } catch {
              safePayload = null;
            }

            supabase
              .from('system_logs')
              .insert([
                {
                  type: log.source || 'Frontend',
                  message: msg.substring(0, 1000),
                  level: finalType,
                  payload: safePayload,
                  company_id: tenantId,
                  tenant_id: tenantId
                }
              ])
              .then(() => {})
              .catch(() => {});
          }
        }

        set((curr) => ({ logs: [newLog, ...curr.logs].slice(0, 250) }));
      },

      addBreadcrumb: (
        stepIndex,
        totalSteps,
        title,
        source = 'WhatsApp Flow',
        details,
        status = 'active'
      ) => {
        const isTimeout = status === 'timeout' || title.toLowerCase().includes('timeout');
        const isError = status === 'error' || isTimeout;
        const emoji = isTimeout ? '⏰❌' : isError ? '❌' : status === 'success' ? '✅' : '📍';
        const message = `[MIGALHA ${stepIndex}/${totalSteps}] ${emoji} ${title}`;

        const extractedTenant = details?.tenantId || details?.company_id || undefined;
        const extractedInstance = details?.instanceId || details?.instance_id || undefined;

        get().addLog({
          type: isTimeout ? 'error' : isError ? 'error' : status === 'success' ? 'success' : 'info',
          message,
          source,
          details: {
            ...details,
            breadcrumb: { stepIndex, totalSteps, title, status }
          },
          tenantId: extractedTenant,
          instanceId: extractedInstance,
          requiresAction: isTimeout || isError,
          severity: isTimeout ? 'critical' : isError ? 'high' : 'low',
          step: { current: stepIndex, total: totalSteps, title, status }
        });
      },

      log: (type, message, details, source = 'Sistema') => {
        get().addLog({
          type,
          message,
          source,
          details
        });
      },

      clearLogs: () => {
        seenServerLogIds.clear();
        set({ logs: [] });
      },
      removeLog: (logId, fingerprint) => {
        set((state) => ({
          logs: state.logs.filter(
            (l) => l.id !== logId && (!fingerprint || l.fingerprint !== fingerprint)
          )
        }));
      },
      toggleVisibility: () => set((state) => ({ isVisible: !state.isVisible })),
      toggleEnabled: () => set((state) => ({ isEnabled: !state.isEnabled })),
      setShowServerLogs: (val) => set({ showServerLogs: val })
    }),
    {
      name: 'dev-logger-config',
      partialize: (state) => ({ isEnabled: state.isEnabled })
    }
  )
);
