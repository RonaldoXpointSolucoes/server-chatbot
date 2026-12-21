import { useEffect, useRef, useState, useMemo, useCallback } from 'react';
import { useDevStore, LogEntry } from '../store/devStore';
import {
  Terminal, AlertTriangle, Bug, Info, CheckCircle2, ChevronDown, ChevronUp, Trash2,
  Copy, Activity, Layers, Calendar, Rocket, Database, Smartphone, AppWindow,
  ExternalLink, Network, Cpu, RefreshCw, ShieldAlert, Sparkles, BrainCircuit,
  Loader2, FileCode, X, Zap, Mic, Image as ImageIcon, Paperclip, Volume2,
  UploadCloud, Square, Plus, Gauge, Server, Clock, Search, SlidersHorizontal,
  ChevronRight, Maximize2, Minimize2, Wrench, ClipboardCheck
} from 'lucide-react';
import { supabase, masterSupabase, getSupabaseHealthStatus } from '../services/supabase';
import { ServerLogsTerminal } from './ServerLogsTerminal';
import { useChatStore } from '../store/chatStore';
import { geminiService } from '../services/geminiService';
import {
  runPreventiveAudit,
  runControlledCaptureProbe,
  fetchRecentRealLogs,
  getContactBoxPhoneKey,
  PreventiveAuditReport,
  CaptureProbeKind
} from '../utils/preventiveDiagnostics';
import { DevLoggerModalShell } from './devlogger/DevLoggerModalShell';
import { DevLoggerMetaModals } from './devlogger/DevLoggerMetaModals';
import { DevLoggerGastrofoodTab } from './devlogger/DevLoggerGastrofoodTab';
import { APP_RELEASES } from '../data/releaseNotes';
import {
  SUBSYSTEM_META,
  SUBSYSTEM_FILTER_PILLS,
  SubsystemFilterGroup,
  matchesSubsystemGroup,
  shouldSuppressTelemetryNoise,
  isValidSubsystem
} from '../telemetry/noisePolicy.ts';
import {
  formatSingleDiagnosticBlock,
  formatBulkDiagnosticReport
} from '../telemetry/diagnosticFormatter.ts';
import {
  initDevTelemetryBus,
  reportTelemetryEvent,
  syncBackendRecentErrors,
  acknowledgeBackendLogs,
  getBackendClearedWatermark,
  getMonitoredEngineNodes,
  extractLogItemTenantId,
  isLogItemAllowedForTenant,
  isActiveBeaconErrorLog,
  DEFAULT_LIVE_LOOKBACK_MINUTES
} from '../telemetry/devTelemetryBus';
import {
  buildEngineAuthHeaders,
  isPlatformAdminSession,
  resolveActiveTenantId,
  resolveEngineBaseUrl
} from '../utils/engineAuthHeaders';

const XPOINT_PLATFORM_TENANT_ID = '8b1e427b-2321-4ea7-9d7e-90f7d5cbad21';
const CHATBOT_CRM_BOARD_ID = '95be1dee-9d28-47d9-8ccf-d51a337f1572';

interface PendingKanbanDraft {
  aiPlan: any;
  leadPayload: Record<string, any>;
  boardId: string;
  boardName: string;
  screenshotUrl: string | null;
  userMediaCount: number;
}

export default function DevLogger() {
  const {
    logs,
    isVisible,
    isEnabled,
    toggleVisibility,
    addLog,
    clearLogs,
    removeLog,
    showServerLogs,
    setShowServerLogs
  } = useDevStore();
  const tenantInfo = useChatStore((s) => s.tenantInfo);

  const bottomRef = useRef<HTMLDivElement>(null);
  const logsScrollRef = useRef<HTMLDivElement>(null);
  const devLoggerModalRef = useRef<HTMLDivElement>(null);

  const appVersion = APP_RELEASES[0]?.version || '9.0.0';
  const appReleaseDate = APP_RELEASES[0]?.date || '';
  const engineUrl = resolveEngineBaseUrl();

  const [engineStatus, setEngineStatus] = useState<'online' | 'offline' | 'checking'>('checking');
  const [lastPing, setLastPing] = useState<Date | null>(null);
  const [serverMeta, setServerMeta] = useState<any>(null);
  const [serverTelemetry, setServerTelemetry] = useState<any>(null);
  const [telemetry, setTelemetry] = useState<{ cpu: number; memory: number; uptime: number } | null>(
    null
  );

  const [showChangelog, setShowChangelog] = useState(false);
  const [showBaileysModal, setShowBaileysModal] = useState(false);
  const [showEndpoints, setShowEndpoints] = useState(false);
  const [copyFeedback, setCopyFeedback] = useState<string | null>(null);
  const [isMaximized, setIsMaximized] = useState(false);
  const [showMobileTools, setShowMobileTools] = useState(false);
  const [showTelemetryBar, setShowTelemetryBar] = useState(false);
  const [showConsoleFilters, setShowConsoleFilters] = useState(false);

  // 3 Clean Tabs: 360° Console, GastroFood Transactions, and Live Health & Preventive Audit
  const [activeTab, setActiveTab] = useState<'console' | 'gastrofood' | 'health'>('console');
  const [healthSubTab, setHealthSubTab] = useState<'preventive' | 'sandbox'>('preventive');

  const [auditTenantOverride, setAuditTenantOverride] = useState<string>('');
  const [preventiveReport, setPreventiveReport] = useState<PreventiveAuditReport | null>(null);
  const [isRunningPreventive, setIsRunningPreventive] = useState(false);
  const [runningProbe, setRunningProbe] = useState<CaptureProbeKind | null>(null);
  const [probeResult, setProbeResult] = useState<{
    kind: CaptureProbeKind;
    ok: boolean;
    summary: string;
  } | null>(null);

  const [gastrofoodLogs, setGastrofoodLogs] = useState<any[]>([]);
  const [companies, setCompanies] = useState<any[]>([]);
  const [expandedLogs, setExpandedLogs] = useState<Record<string, boolean>>({});

  // 360° Filtering & View Mode
  const [viewMode, setViewMode] = useState<'grouped' | 'timeline'>('grouped');
  const [subsystemFilter, setSubsystemFilter] = useState<SubsystemFilterGroup>('all');
  const [logFilter, setLogFilter] = useState<
    'all' | 'action' | 'error' | 'breadcrumbs' | 'node' | 'warn'
  >('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [timeFilter, setTimeFilter] = useState<'all' | '15m' | '1h' | 'today'>('all');
  const [consoleGlobalScope, setConsoleGlobalScope] = useState<boolean>(false);
  const hydratedTodayScopeRef = useRef<string | null>(null);

  // AI Diagnosis & Safe 2-Step Kanban Card Creation (never wipes logs before user confirmation!)
  const [isAnalyzingAiLogs, setIsAnalyzingAiLogs] = useState(false);
  const [isPublishingKanbanCard, setIsPublishingKanbanCard] = useState(false);
  const [aiAnalysisStep, setAiAnalysisStep] = useState<string>('');
  const [pendingKanbanDraft, setPendingKanbanDraft] = useState<PendingKanbanDraft | null>(null);
  const [publishedCardId, setPublishedCardId] = useState<string | null>(null);
  const [clearLogsOnCardConfirm, setClearLogsOnCardConfirm] = useState<boolean>(true);

  const [showAiMediaPromptModal, setShowAiMediaPromptModal] = useState(false);
  const [aiPromptTab, setAiPromptTab] = useState<'quick' | 'enriched'>('enriched');
  const [userPromptNotes, setUserPromptNotes] = useState('');
  const [attachedImagesList, setAttachedImagesList] = useState<
    Array<{ id: string; name: string; dataUrl: string; file: File }>
  >([]);
  const [attachedAudioItem, setAttachedAudioItem] = useState<{
    id: string;
    name: string;
    blob: Blob;
    url: string;
    duration: number;
  } | null>(null);
  const [isRecordingAudio, setIsRecordingAudio] = useState(false);
  const [recordingSeconds, setRecordingSeconds] = useState(0);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const recordingTimerRef = useRef<any>(null);

  const showToastFeedback = useCallback((msg: string, durationMs = 2800) => {
    setCopyFeedback(msg);
    setTimeout(() => setCopyFeedback(null), durationMs);
  }, []);

  // Ensure singleton telemetry bus is active
  useEffect(() => {
    initDevTelemetryBus();
  }, []);

  // Draggable Floating Button
  const [position, setPosition] = useState<{ x: number; y: number }>(() => {
    try {
      const saved = localStorage.getItem('devlogger_position');
      if (saved) return JSON.parse(saved);
    } catch {
      // ignore
    }
    return { x: -1, y: -1 };
  });

  const buttonRef = useRef<HTMLButtonElement>(null);
  const isDraggingRef = useRef(false);
  const dragStartPosRef = useRef({ x: 0, y: 0 });
  const elementStartPosRef = useRef({ x: 0, y: 0 });

  const handleMouseDown = (e: React.MouseEvent<HTMLButtonElement>) => {
    if (e.button !== 0) return;
    isDraggingRef.current = false;
    dragStartPosRef.current = { x: e.clientX, y: e.clientY };
    const rect = buttonRef.current?.getBoundingClientRect();
    elementStartPosRef.current = {
      x: rect ? rect.left : 0,
      y: rect ? rect.top : 0
    };

    const handleMouseMove = (moveEvent: MouseEvent) => {
      const dx = moveEvent.clientX - dragStartPosRef.current.x;
      const dy = moveEvent.clientY - dragStartPosRef.current.y;
      if (Math.abs(dx) > 3 || Math.abs(dy) > 3) {
        isDraggingRef.current = true;
      }
      if (isDraggingRef.current) {
        const btnWidth = rect ? rect.width : 36;
        const btnHeight = rect ? rect.height : 36;
        const newX = Math.max(8, Math.min(elementStartPosRef.current.x + dx, window.innerWidth - btnWidth - 8));
        const newY = Math.max(8, Math.min(elementStartPosRef.current.y + dy, window.innerHeight - btnHeight - 8));
        setPosition({ x: newX, y: newY });
      }
    };

    const handleMouseUp = () => {
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
      if (isDraggingRef.current && buttonRef.current) {
        const finalRect = buttonRef.current.getBoundingClientRect();
        localStorage.setItem(
          'devlogger_position',
          JSON.stringify({ x: finalRect.left, y: finalRect.top })
        );
      }
    };

    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('mouseup', handleMouseUp);
  };

  const handleTouchStart = (e: React.TouchEvent<HTMLButtonElement>) => {
    const touch = e.touches[0];
    isDraggingRef.current = false;
    dragStartPosRef.current = { x: touch.clientX, y: touch.clientY };
    const rect = buttonRef.current?.getBoundingClientRect();
    elementStartPosRef.current = {
      x: rect ? rect.left : 0,
      y: rect ? rect.top : 0
    };

    const handleTouchMove = (moveEvent: TouchEvent) => {
      const touchMove = moveEvent.touches[0];
      const dx = touchMove.clientX - dragStartPosRef.current.x;
      const dy = touchMove.clientY - dragStartPosRef.current.y;
      if (Math.abs(dx) > 3 || Math.abs(dy) > 3) {
        isDraggingRef.current = true;
      }
      if (isDraggingRef.current) {
        if (moveEvent.cancelable) moveEvent.preventDefault();
        const btnWidth = rect ? rect.width : 36;
        const btnHeight = rect ? rect.height : 36;
        const newX = Math.max(8, Math.min(elementStartPosRef.current.x + dx, window.innerWidth - btnWidth - 8));
        const newY = Math.max(8, Math.min(elementStartPosRef.current.y + dy, window.innerHeight - btnHeight - 8));
        setPosition({ x: newX, y: newY });
      }
    };

    const handleTouchEnd = () => {
      window.removeEventListener('touchmove', handleTouchMove);
      window.removeEventListener('touchend', handleTouchEnd);
      if (isDraggingRef.current && buttonRef.current) {
        const finalRect = buttonRef.current.getBoundingClientRect();
        localStorage.setItem(
          'devlogger_position',
          JSON.stringify({ x: finalRect.left, y: finalRect.top })
        );
      }
    };

    window.addEventListener('touchmove', handleTouchMove, { passive: false });
    window.addEventListener('touchend', handleTouchEnd);
  };

  const [windowSize, setWindowSize] = useState({
    width: typeof window !== 'undefined' ? window.innerWidth : 0,
    height: typeof window !== 'undefined' ? window.innerHeight : 0
  });

  useEffect(() => {
    const handleResize = () => {
      setWindowSize({ width: window.innerWidth, height: window.innerHeight });
      if (position.x !== -1 && position.y !== -1 && buttonRef.current) {
        const rect = buttonRef.current.getBoundingClientRect();
        const minTopSafe = window.innerWidth < 640 ? 68 : 8;
        const newX = Math.max(8, Math.min(position.x, window.innerWidth - rect.width - 8));
        const newY = Math.max(minTopSafe, Math.min(position.y, window.innerHeight - rect.height - 8));
        if (newX !== position.x || newY !== position.y) {
          setPosition({ x: newX, y: newY });
        }
      }
    };
    handleResize();
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, [position]);

  useEffect(() => {
    if (!isVisible) return;
    supabase
      .from('companies')
      .select('id, name')
      .then(({ data }) => {
        if (data) setCompanies(data);
      });
  }, [isVisible]);

  const resolveAuditTenantId = useCallback(
    (override?: string): string | null => {
      const manual = typeof override === 'string' ? override : auditTenantOverride;
      if (manual && manual !== '__all__') return manual;
      if (manual === '__all__') return null;
      if (tenantInfo?.id) return tenantInfo.id;
      return (
        sessionStorage.getItem('current_tenant_id') ||
        localStorage.getItem('current_tenant_id') ||
        null
      );
    },
    [auditTenantOverride, tenantInfo?.id]
  );

  const checkEngineStatus = useCallback(async () => {
    try {
      setEngineStatus('checking');
      const headers = await buildEngineAuthHeaders(tenantInfo?.id, {
        includeContentType: false,
        isProbe: true
      });
      const response = await fetch(`${engineUrl}/debug/healthz`, { headers });
      if (response.ok) {
        const data = await response.json();
        setServerMeta(data);
        setEngineStatus('online');
        setLastPing(new Date());
        return data;
      }
      setEngineStatus('offline');
      return null;
    } catch {
      setEngineStatus('offline');
      return null;
    }
  }, [engineUrl, tenantInfo?.id]);

  // =========================================================================
  // ALWAYS-ON BACKGROUND BACKEND ERROR SYNC (25s — EVEN WHEN DRAWER IS CLOSED!)
  // Polls PROD-C AND ALFA-A (when tenant owns alpha instances or user is admin)
  // =========================================================================
  const isCustomerPixCheckout =
    typeof window !== 'undefined' && window.location.pathname.toLowerCase().startsWith('/pix/');

  useEffect(() => {
    if (!isEnabled || isCustomerPixCheckout) return;

    // Immediate sync on boot/enable or workspace change (bounded to last 60 minutes so multi-day historical DB logs never light up the red beacon)
    syncBackendRecentErrors({
      tenantId: consoleGlobalScope ? null : tenantInfo?.id,
      includeFullRecent: isVisible,
      includeGlobal: consoleGlobalScope,
      lookbackMinutes: DEFAULT_LIVE_LOOKBACK_MINUTES
    }).catch(() => {});

    const intervalId = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden' && !isVisible) {
        return;
      }
      syncBackendRecentErrors({
        tenantId: consoleGlobalScope ? null : tenantInfo?.id,
        includeFullRecent: false,
        includeGlobal: consoleGlobalScope,
        lookbackMinutes: DEFAULT_LIVE_LOOKBACK_MINUTES
      }).catch(() => {});
    }, 25000);

    return () => clearInterval(intervalId);
  }, [isEnabled, isCustomerPixCheckout, tenantInfo?.id, isVisible, consoleGlobalScope]);

  // Live SSE & Node Telemetry when Cockpit Drawer is OPEN (across PROD-C & ALFA-A)
  useEffect(() => {
    if (!isVisible || !isEnabled) return;

    checkEngineStatus();
    const nodes = getMonitoredEngineNodes(tenantInfo?.id);
    const sseList: EventSource[] = [];

    const parseGastrofoodMsg = (messageText: string, timestamp: string) => {
      const prefix = '[Gastrofood API]';
      if (messageText && messageText.includes(prefix)) {
        try {
          const jsonStr = messageText
            .substring(messageText.indexOf(prefix) + prefix.length)
            .trim();
          const parsed = JSON.parse(jsonStr);
          return {
            id: parsed.id || Math.random().toString(36).substring(2, 9),
            timestamp: timestamp || new Date().toISOString(),
            ...parsed
          };
        } catch {
          const isErrorMsg =
            messageText.includes('"direction":"error"') ||
            messageText.includes('FAILED') ||
            messageText.includes(' 500 ') ||
            messageText.includes(' 400 ');
          return {
            id: Math.random().toString(36).substring(2, 9),
            timestamp: timestamp || new Date().toISOString(),
            type: 'gastrofood_api',
            direction: isErrorMsg ? 'error' : 'info',
            action: 'Gastrofood Call',
            error: messageText
          };
        }
      }
      return null;
    };

    const activeSseTenantId = resolveActiveTenantId(tenantInfo?.id);
    const streamTenantQuery =
      !consoleGlobalScope && activeSseTenantId
        ? `?tenantId=${encodeURIComponent(activeSseTenantId)}`
        : '';

    for (const node of nodes) {
      try {
        const sse = new EventSource(`${node.baseUrl}/api/v1/system/logs/stream${streamTenantQuery}`);
        sse.onmessage = (event) => {
          try {
            const data = JSON.parse(event.data);
            const sseInitCutoffMs =
              Date.now() - DEFAULT_LIVE_LOOKBACK_MINUTES * 60 * 1000;
            const sseClearedWatermark = getBackendClearedWatermark(
              consoleGlobalScope ? null : activeSseTenantId
            );
            const processItem = (logItem: any, isInitReplay = false) => {
              if (
                logItem?.resolved === true ||
                logItem?.details?.resolved === true ||
                logItem?.details?.acknowledged === true ||
                logItem?.skipped === true ||
                logItem?.details?.skipped === true ||
                logItem?.details?.response?.skipped === true
              ) {
                return;
              }
              if (isInitReplay) {
                const rawTs = logItem?.lastSeen || logItem?.timestamp || logItem?.created_at;
                const itemTs = rawTs ? new Date(rawTs).getTime() : Date.now();
                if (Number.isFinite(itemTs)) {
                  if (itemTs < sseInitCutoffMs) return;
                  if (sseClearedWatermark > 0 && itemTs <= sseClearedWatermark) return;
                }
              }
              const isAdminNow = isPlatformAdminSession();
              if (
                !isLogItemAllowedForTenant(
                  logItem,
                  consoleGlobalScope ? null : activeSseTenantId,
                  isAdminNow,
                  consoleGlobalScope
                )
              ) {
                return;
              }
              const itemTenantId = extractLogItemTenantId(logItem);

              const msg = String(logItem?.message || '');
              const parsedGf = parseGastrofoodMsg(msg, logItem?.timestamp);
              if (parsedGf) {
                if (!isLogItemAllowedForTenant(parsedGf, activeSseTenantId, isAdminNow)) {
                  return;
                }
                const gfTenantId = extractLogItemTenantId(parsedGf) || itemTenantId;
                setGastrofoodLogs((prev) => {
                  if (
                    prev.some(
                      (l) =>
                        l.id === parsedGf.id ||
                        (l.timestamp === parsedGf.timestamp &&
                          l.action === parsedGf.action &&
                          l.direction === parsedGf.direction)
                    )
                  ) {
                    return prev;
                  }
                  return [...prev, parsedGf].slice(-200);
                });
                if (parsedGf.direction === 'error') {
                  reportTelemetryEvent({
                    level: 'error',
                    subsystem: 'GASTROFOOD',
                    code: parsedGf.status ? `GASTROFOOD_${parsedGf.status}` : 'GASTROFOOD_API_ERROR',
                    nodeId: node.nodeId,
                    source: `Servidor Node.js (${node.nodeId})`,
                    tenantId: gfTenantId || activeSseTenantId || undefined,
                    origin: 'backend_sync',
                    skipPersist: true,
                    timestamp: logItem?.timestamp,
                    message: `[Gastrofood API] Falha em ${parsedGf.action || 'Call'} (${parsedGf.status || 'Erro'})`,
                    details: { ...parsedGf, id: logItem?.id, nodeId: node.nodeId }
                  });
                }
                return;
              }

              const lvl = String(logItem?.level || '').toLowerCase();
              if (
                (lvl === 'error' || lvl === 'warn' || lvl === 'fatal') &&
                !shouldSuppressTelemetryNoise({
                  message: msg,
                  level: lvl,
                  subsystem: logItem?.subsystem,
                  code: logItem?.code
                })
              ) {
                const resolvedNode = logItem?.nodeId || node.nodeId;
                const resolvedSource =
                  logItem?.originSource ||
                  (logItem?.isFrontend || logItem?.details?.source === 'frontend'
                    ? String(logItem?.details?.log_source || 'Frontend (App Web)')
                    : `Servidor Node.js (${resolvedNode})`);

                const codeUpper = String(logItem?.code || logItem?.details?.code || '').toUpperCase();
                const isSavedLocallyWabiz =
                  codeUpper === 'WABIZ_FORBIDDEN_NON_BUSINESS' &&
                  Boolean(
                    logItem?.savedLocally ||
                      logItem?.details?.savedLocally ||
                      logItem?.details?.saved_locally ||
                      logItem?.details?.response?.savedLocally
                  );
                const effectiveLevel =
                  lvl === 'warn' || isSavedLocallyWabiz ? 'warn' : 'error';

                reportTelemetryEvent({
                  level: effectiveLevel,
                  subsystem: logItem?.subsystem,
                  code: logItem?.code,
                  nodeId: logItem?.isFrontend ? logItem?.nodeId : resolvedNode,
                  source: resolvedSource,
                  tenantId: itemTenantId || undefined,
                  instanceId:
                    logItem?.instanceId ||
                    logItem?.instance_id ||
                    logItem?.details?.instanceId,
                  waPlatform: logItem?.waPlatform || logItem?.details?.waPlatform,
                  endpoint: logItem?.endpoint || logItem?.details?.url || undefined,
                  method: logItem?.method || logItem?.details?.method || undefined,
                  traceId: logItem?.traceId,
                  httpStatus: logItem?.httpStatus,
                  requiresAction: isSavedLocallyWabiz
                    ? false
                    : Boolean(
                        logItem?.requiresAction ??
                          logItem?.requires_action ??
                          (effectiveLevel === 'error' && (lvl === 'error' || lvl === 'fatal'))
                      ),
                  occurrences: logItem?.occurrences || logItem?.count || 1,
                  firstSeen: logItem?.firstSeen,
                  lastSeen: logItem?.lastSeen,
                  origin: 'backend_sync',
                  skipPersist: true,
                  timestamp: logItem?.timestamp,
                  message: msg || 'Exceção/Alerta no Servidor Node.js',
                  details: { ...logItem, nodeId: resolvedNode }
                });
              }
            };

            if (data.type === 'init' && Array.isArray(data.logs)) {
              data.logs.forEach((item: any) => processItem(item, true));
            } else if (data.message || data.level) {
              processItem(data, false);
            }
          } catch {
            // ignore malformed SSE chunk
          }
        };
        sseList.push(sse);
      } catch {
        // ignore SSE connection error
      }
    }

    let lastGastrofoodCheck = '0';
    const pollOpenMetrics = async () => {
      try {
        const probeHeaders = await buildEngineAuthHeaders(tenantInfo?.id, {
          includeContentType: false,
          isProbe: true
        });
        const [metricsRes, gfRes, telRes] = await Promise.all([
          fetch(`${engineUrl}/debug/metrics`, { headers: probeHeaders }).catch(() => null),
          fetch(`${engineUrl}/api/v1/system/logs/gastrofood?since=${lastGastrofoodCheck}`, {
            headers: probeHeaders
          }).catch(() => null),
          activeTab === 'health'
            ? fetch(`${engineUrl}/api/v1/diagnostics/telemetry`, { headers: probeHeaders }).catch(
                () => null
              )
            : Promise.resolve(null)
        ]);

        if (metricsRes?.ok) {
          const mData = await metricsRes.json().catch(() => null);
          if (mData?.status === 'ok') {
            setTelemetry({
              cpu: Number(mData.cpuPercent || 0),
              memory: Number(mData.memoryMB || 0),
              uptime: Number(mData.uptime || 0)
            });
          }
        }

        if (gfRes?.ok) {
          const gfData = await gfRes.json().catch(() => null);
          if (gfData?.success && Array.isArray(gfData.logs) && gfData.logs.length > 0) {
            setGastrofoodLogs((prev) => {
              const next = [...prev];
              gfData.logs.forEach((l: any) => {
                if (!next.some((x) => x.id === l.id)) next.push(l);
              });
              next.sort(
                (a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime()
              );
              return next.slice(-200);
            });
            const maxTs = Math.max(
              ...gfData.logs.map((l: any) => new Date(l.timestamp).getTime()).filter(Number.isFinite)
            );
            if (maxTs > 0) lastGastrofoodCheck = String(maxTs);
          }
        }

        if (telRes?.ok) {
          const tData = await telRes.json().catch(() => null);
          if (tData?.ok && tData.telemetry) {
            setServerTelemetry(tData.telemetry);
          }
        }
      } catch {
        // silent probe catch
      }
    };

    pollOpenMetrics();
    const metricsTimer = setInterval(() => {
      if (document.visibilityState === 'visible') {
        checkEngineStatus();
        pollOpenMetrics();
      }
    }, 12000);

    return () => {
      sseList.forEach((s) => s.close());
      clearInterval(metricsTimer);
    };
  }, [isVisible, isEnabled, engineUrl, tenantInfo?.id, activeTab, checkEngineStatus, consoleGlobalScope]);

  useEffect(() => {
    const resetModalScroll = () => {
      if (devLoggerModalRef.current) {
        devLoggerModalRef.current.scrollTop = 0;
        devLoggerModalRef.current.scrollLeft = 0;
      }
    };
    resetModalScroll();
    const rafId = requestAnimationFrame(resetModalScroll);
    return () => cancelAnimationFrame(rafId);
  }, [isVisible, isMaximized, activeTab, windowSize.width, windowSize.height]);

  // Subsystem pill counts
  const subsystemCounts = useMemo(() => {
    const counts: Record<SubsystemFilterGroup, number> = {
      all: logs.length,
      automation_ai: 0,
      gastrofood_pix: 0,
      pdv_delivery: 0,
      whatsapp_baileys: 0,
      supabase_db: 0,
      ui_api: 0
    };
    logs.forEach((l) => {
      const sub = isValidSubsystem(l.subsystem) ? l.subsystem : 'REACT_UI';
      const group = SUBSYSTEM_META[sub].group;
      counts[group] = (counts[group] || 0) + 1;
    });
    return counts;
  }, [logs]);

  const groupedAndFilteredLogs = useMemo(() => {
    let filtered = logs;

    // 1. Subsystem 360° Filter
    if (subsystemFilter !== 'all') {
      filtered = filtered.filter((l) => matchesSubsystemGroup(l.subsystem, subsystemFilter));
    }

    // 2. Severity / Level Filter
    if (logFilter === 'action') {
      filtered = filtered.filter((l) => l.requiresAction);
    } else if (logFilter === 'breadcrumbs') {
      filtered = filtered.filter((l) => l.step || (l.message || '').includes('[MIGALHA'));
    } else if (logFilter === 'node') {
      filtered = filtered.filter(
        (l) =>
          Boolean(l.nodeId) ||
          l.source.toLowerCase().includes('server') ||
          l.source.toLowerCase().includes('node') ||
          l.source.toLowerCase().includes('backend')
      );
    } else if (logFilter === 'error') {
      filtered = filtered.filter((l) => l.type === 'error');
    } else if (logFilter === 'warn') {
      filtered = filtered.filter((l) => l.type === 'warn');
    }

    // 3. Temporal Filter
    if (timeFilter !== 'all') {
      const now = Date.now();
      filtered = filtered.filter((l) => {
        const logTime = new Date(l.lastSeen || l.timestamp).getTime();
        if (timeFilter === '15m') return now - logTime <= 15 * 60 * 1000;
        if (timeFilter === '1h') return now - logTime <= 60 * 60 * 1000;
        if (timeFilter === 'today') {
          return new Date(l.lastSeen || l.timestamp).toDateString() === new Date().toDateString();
        }
        return true;
      });
    }

    // 4. Free-text Search
    if (searchQuery.trim() !== '') {
      const q = searchQuery.toLowerCase().trim();
      filtered = filtered.filter((l) => {
        const msgMatch = (l.message || '').toLowerCase().includes(q);
        const srcMatch = (l.source || '').toLowerCase().includes(q);
        const codeMatch = (l.code || '').toLowerCase().includes(q);
        const subMatch = (l.subsystem || '').toLowerCase().includes(q);
        const detailsMatch = l.details ? JSON.stringify(l.details).toLowerCase().includes(q) : false;
        const tenantMatch = (l.tenantId || '').toLowerCase().includes(q);
        const instanceMatch = (l.instanceId || '').toLowerCase().includes(q);
        return (
          msgMatch ||
          srcMatch ||
          codeMatch ||
          subMatch ||
          detailsMatch ||
          tenantMatch ||
          instanceMatch
        );
      });
    }

    if (viewMode === 'timeline') {
      return filtered.map((l) => ({
        ...l,
        count: Math.max(1, Number(l.occurrences || 1)),
        latestTimestamp: l.lastSeen || l.timestamp,
        firstTimestamp: l.firstSeen || l.timestamp,
        isServerNode:
          Boolean(l.nodeId) ||
          l.source.toLowerCase().includes('server') ||
          l.source.toLowerCase().includes('node')
      }));
    }

    // Store already deduplicates by fingerprint; group any remaining identical entries cleanly
    const groupsMap = new Map<string, any>();
    filtered.forEach((log) => {
      const key =
        log.fingerprint ||
        `${log.subsystem || ''}_${log.source}_${log.type}_${(log.message || '').trim()}`;
      const logCount = Math.max(1, Number(log.occurrences || 1));

      if (groupsMap.has(key)) {
        const group = groupsMap.get(key);
        group.count += logCount;
        if (new Date(log.lastSeen || log.timestamp) > new Date(group.latestTimestamp)) {
          group.latestTimestamp = log.lastSeen || log.timestamp;
          group.details = log.details || group.details;
        }
        if (new Date(log.firstSeen || log.timestamp) < new Date(group.firstTimestamp)) {
          group.firstTimestamp = log.firstSeen || log.timestamp;
        }
        if (log.requiresAction) group.requiresAction = true;
        if (log.severity === 'critical') group.severity = 'critical';
      } else {
        groupsMap.set(key, {
          ...log,
          latestTimestamp: log.lastSeen || log.timestamp,
          firstTimestamp: log.firstSeen || log.timestamp,
          count: logCount,
          occurrences: logCount,
          isServerNode:
            Boolean(log.nodeId) ||
            log.source.toLowerCase().includes('server') ||
            log.source.toLowerCase().includes('node')
        });
      }
    });

    return Array.from(groupsMap.values());
  }, [logs, subsystemFilter, logFilter, timeFilter, searchQuery, viewMode]);

  const actionLogsCount = useMemo(() => logs.filter((l) => l.requiresAction).length, [logs]);
  const breadcrumbLogsCount = useMemo(
    () => logs.filter((l) => l.step || (l.message || '').includes('[MIGALHA')).length,
    [logs]
  );
  const nodeLogsCount = useMemo(
    () =>
      logs.filter(
        (l) =>
          Boolean(l.nodeId) ||
          l.source.toLowerCase().includes('server') ||
          l.source.toLowerCase().includes('node')
      ).length,
    [logs]
  );
  const activeClearedWatermark = getBackendClearedWatermark(
    consoleGlobalScope ? null : tenantInfo?.id
  );
  const activeErrorLogs = useMemo(
    () => logs.filter((l) => isActiveBeaconErrorLog(l, activeClearedWatermark)),
    [logs, activeClearedWatermark]
  );
  const errorLogsCount = useMemo(
    () => activeErrorLogs.reduce((acc, l) => acc + Math.max(1, l.occurrences || 1), 0),
    [activeErrorLogs]
  );
  const warnLogsCount = useMemo(() => logs.filter((l) => l.type === 'warn').length, [logs]);

  const groupedGastrofoodLogs = useMemo(() => {
    const grouped: any[] = [];
    const requestMap = new Map<string, any>();

    gastrofoodLogs.forEach((log) => {
      if (log.direction === 'request') {
        const key = `${log.action || ''}_${log.url || ''}_${log.method || ''}`;
        if (!requestMap.has(key)) requestMap.set(key, []);
        const requestLog = {
          ...log,
          response: null,
          status: null,
          error: null,
          responseTimestamp: null,
          isPending: true
        };
        requestMap.get(key).push(requestLog);
        grouped.push(requestLog);
      } else if (log.direction === 'response' || log.direction === 'error') {
        const key = `${log.action || ''}_${log.url || ''}_${log.method || ''}`;
        const pendingList = requestMap.get(key);
        if (pendingList && pendingList.length > 0) {
          const pairedRequest = pendingList.shift();
          pairedRequest.response = log.response;
          pairedRequest.status = log.status;
          pairedRequest.error = log.error;
          pairedRequest.responseTimestamp = log.timestamp;
          pairedRequest.isPending = false;
          pairedRequest.direction = log.direction;
        } else {
          grouped.push({ ...log, isPending: false });
        }
      } else {
        grouped.push({ ...log, isPending: false });
      }
    });
    return grouped;
  }, [gastrofoodLogs]);

  const buildDiagnosticEnvContext = useCallback(() => {
    const breadcrumbs = logs
      .filter((l) => l.step || (l.message || '').includes('[MIGALHA'))
      .slice(0, 8)
      .map((b) => ({ timestamp: b.timestamp, message: b.message }));

    const companiesById: Record<string, string> = {};
    companies.forEach((c: any) => {
      if (c?.id && c?.name) companiesById[String(c.id)] = String(c.name);
    });
    if (tenantInfo?.id && tenantInfo?.name) {
      companiesById[String(tenantInfo.id)] = String(tenantInfo.name);
    }

    return {
      appVersion,
      serverVersion: serverMeta?.engineVersion || serverMeta?.version || undefined,
      nodeId: serverMeta?.node || 'PROD-C',
      route: typeof window !== 'undefined' ? window.location.pathname : '/',
      tenantId: tenantInfo?.id || resolveAuditTenantId(),
      companyName: tenantInfo?.name || null,
      companiesById,
      recentBreadcrumbs: breadcrumbs
    };
  }, [appVersion, serverMeta, tenantInfo, logs, companies, resolveAuditTenantId]);

  const handleCopySingleDiagnostic = (log: any) => {
    const formatted = formatSingleDiagnosticBlock(
      {
        ...log,
        occurrences: log.count || log.occurrences || 1,
        firstSeen: log.firstTimestamp || log.firstSeen || log.timestamp,
        lastSeen: log.latestTimestamp || log.lastSeen || log.timestamp
      },
      buildDiagnosticEnvContext()
    );
    navigator.clipboard.writeText(formatted);
    showToastFeedback('📋 Diagnóstico 360° copiado!');
  };

  const handleCopyAllDiagnostics = () => {
    const targets =
      groupedAndFilteredLogs.length > 0
        ? groupedAndFilteredLogs
        : logs;
    const formatted = formatBulkDiagnosticReport(
      targets.map((l: any) => ({
        ...l,
        occurrences: l.count || l.occurrences || 1,
        firstSeen: l.firstTimestamp || l.firstSeen || l.timestamp,
        lastSeen: l.latestTimestamp || l.lastSeen || l.timestamp
      })),
      buildDiagnosticEnvContext()
    );
    navigator.clipboard.writeText(formatted);
    showToastFeedback(
      targets.length > 0
        ? `📋 Relatório Diagnóstico 360° copiado (${targets.length} evento(s))!`
        : 'Nenhum erro ativo para copiar'
    );
  };

  const copyGastrofoodLogs = () => {
    if (groupedGastrofoodLogs.length === 0) {
      navigator.clipboard.writeText('Nenhum log do Gastrofood para copiar.');
      showToastFeedback('Nenhum log GastroFood para copiar');
      return;
    }

    const formatted = groupedGastrofoodLogs
      .map((log) => {
        const timeStr = new Date(log.timestamp).toLocaleString('pt-BR');
        const isError = log.direction === 'error';
        const directionText = isError ? 'ERROR' : log.isPending ? 'PENDING' : 'SUCCESS';
        const statusText = log.status ? ` (Status: ${log.status})` : '';
        let header = `[${timeStr}] ${log.action || 'API Gastrofood'} - ${log.method || 'POST'} - ${directionText}${statusText}\nURL: ${log.url || 'N/A'}`;
        if (log.tenant_id) {
          const company = companies.find((c) => c.id === log.tenant_id);
          header += `\nEmpresa: ${company ? company.name : log.tenant_id}`;
        }
        const parts = [header];
        if (log.payload) {
          parts.push(
            `Payload:\n${typeof log.payload === 'object' ? JSON.stringify(log.payload, null, 2) : String(log.payload)}`
          );
        }
        if (isError && log.error) {
          parts.push(
            `Erro:\n${typeof log.error === 'object' ? JSON.stringify(log.error, null, 2) : String(log.error)}`
          );
        } else if (log.response) {
          parts.push(
            `Response:\n${typeof log.response === 'object' ? JSON.stringify(log.response, null, 2) : String(log.response)}`
          );
        }
        return parts.join('\n\n');
      })
      .join('\n\n' + '='.repeat(60) + '\n\n');

    navigator.clipboard.writeText(formatted);
    showToastFeedback('📋 Logs GastroFood copiados!');
  };

  // Non-destructive Preventive Audit & Sync
  const hydrateRealLogsIntoStore = (
    pulledLogs: Awaited<ReturnType<typeof fetchRecentRealLogs>>,
    lookbackMinutes: number = DEFAULT_LIVE_LOOKBACK_MINUTES
  ): number => {
    let added = 0;
    const cutoffMs = Date.now() - lookbackMinutes * 60 * 1000;
    const watermarkMs = getBackendClearedWatermark(
      consoleGlobalScope ? null : resolveAuditTenantId()
    );
    pulledLogs.forEach((item) => {
      if (
        item?.payload?.resolved === true ||
        item?.payload?.acknowledged === true ||
        item?.payload?.skipped === true
      ) {
        return;
      }
      const itemTs = item.created_at ? new Date(item.created_at).getTime() : Date.now();
      if (Number.isFinite(itemTs)) {
        if (itemTs < cutoffMs) return;
        if (watermarkMs > 0 && itemTs <= watermarkMs) return;
      }
      const itemCode = String(item?.payload?.code || '').toUpperCase();
      if (
        shouldSuppressTelemetryNoise({
          message: item.message,
          level: item.level,
          code: itemCode || undefined
        })
      ) {
        return;
      }
      const isSavedLocallyWabiz =
        itemCode === 'WABIZ_FORBIDDEN_NON_BUSINESS' &&
        Boolean(item?.payload?.savedLocally || item?.payload?.saved_locally);
      const effectiveLevel =
        item.level === 'warn' || isSavedLocallyWabiz ? 'warn' : 'error';

      added++;
      reportTelemetryEvent({
        level: effectiveLevel,
        code: item?.payload?.code,
        message: item.message,
        source: item.source,
        timestamp: item.created_at,
        details: item.payload,
        tenantId: item.company_id || undefined,
        origin: 'backend_sync',
        requiresAction: isSavedLocallyWabiz
          ? false
          : Boolean(
              item.payload?.requiresAction ??
                item.payload?.requires_action ??
                (effectiveLevel === 'error' &&
                  (item.level === 'error' || item.level === 'fatal'))
            ),
        severity: effectiveLevel === 'error' ? 'high' : 'medium',
        skipPersist: true
      });
    });
    return added;
  };

  const handleRunPreventiveAudit = async (tenantOverride?: string) => {
    if (isRunningPreventive) return;
    setIsRunningPreventive(true);
    try {
      const targetTenant = resolveAuditTenantId(tenantOverride);
      const report = await runPreventiveAudit(targetTenant, engineUrl);
      setPreventiveReport(report);
      hydrateRealLogsIntoStore(report.pulledLogs);

      const actionable = report.findings.filter(
        (f) => f.severity === 'critical' || f.severity === 'warn'
      );
      if (actionable.length === 0) {
        addLog({
          type: 'success',
          subsystem: 'REACT_UI',
          message: `Varredura Preventiva Concluída (Saúde ${report.score}% em ${report.durationMs}ms): todas as ${report.findings.length} camadas auditadas estão saudáveis.`,
          source: 'Auditoria Preventiva',
          skipPersist: true
        });
      } else {
        actionable.forEach((item) => {
          addLog({
            type: item.severity === 'critical' ? 'error' : 'warn',
            message: `[PREVENTIVO • ${item.title}] ${item.summary} — Ação: ${item.recommendation}`,
            source: 'Auditoria Preventiva',
            details: item.detail
              ? { detalhe: item.detail, raw: item.rawPayload }
              : item.rawPayload,
            tenantId: targetTenant || undefined,
            requiresAction: item.severity === 'critical',
            severity: item.severity === 'critical' ? 'critical' : 'medium',
            skipPersist: true
          });
        });
      }
    } catch (err: any) {
      addLog({
        type: 'error',
        message: `Falha ao executar Varredura Preventiva: ${err?.message || String(err)}`,
        source: 'Auditoria Preventiva',
        skipPersist: true
      });
    } finally {
      setIsRunningPreventive(false);
    }
  };

  const handleSyncHistoricalLogs = async () => {
    if (isRunningPreventive) return;
    setIsRunningPreventive(true);
    try {
      const manualLookbackMinutes =
        timeFilter === '15m' ? 15 : timeFilter === '1h' ? 60 : 1440;
      const targetTenant = consoleGlobalScope ? null : resolveAuditTenantId();
      const [synced, pulled] = await Promise.all([
        syncBackendRecentErrors({
          tenantId: targetTenant,
          includeFullRecent: true,
          includeGlobal: consoleGlobalScope,
          lookbackMinutes: manualLookbackMinutes
        }),
        fetchRecentRealLogs(targetTenant, engineUrl)
      ]);
      const added = hydrateRealLogsIntoStore(pulled, manualLookbackMinutes);
      showToastFeedback(`Sincronizados ${synced + added} evento(s) recentes!`);
    } finally {
      setIsRunningPreventive(false);
    }
  };

  const handleRunCaptureProbe = async (kind: CaptureProbeKind) => {
    if (runningProbe) return;
    setRunningProbe(kind);
    setProbeResult(null);
    try {
      const res = await runControlledCaptureProbe(kind, engineUrl, resolveAuditTenantId());
      setProbeResult({ kind, ...res });
      if (kind === 'node_logs_sync') {
        await syncBackendRecentErrors({ tenantId: resolveAuditTenantId(), includeFullRecent: true });
      }
    } catch (err: any) {
      setProbeResult({ kind, ok: false, summary: err?.message || 'Erro ao executar sonda.' });
    } finally {
      setRunningProbe(null);
    }
  };

  const handleQuickLocalHealthCheck = () => {
    const sbHealth = getSupabaseHealthStatus();
    const storeState = useChatStore.getState() as any;
    const contactsList: any[] = Array.isArray(storeState?.contacts) ? storeState.contacts : [];
    const realtimeState = storeState?.realtimeStatus || 'desconhecido';
    const requiredMethods = [
      'sendHumanMessage',
      'fetchInitialData',
      'setActiveChat',
      'upsertContactLocally'
    ];
    const missingMethods = storeState
      ? requiredMethods.filter((fn) => typeof storeState[fn] !== 'function')
      : requiredMethods;

    const phoneSet = new Set<string>();
    let duplicatePhones = 0;
    contactsList.forEach((c) => {
      if (c?.phone && c?.tenant_id) {
        const key = getContactBoxPhoneKey(c);
        if (phoneSet.has(key)) duplicatePhones++;
        else phoneSet.add(key);
      }
    });

    const hasProblem =
      sbHealth.isCircuitOpen ||
      missingMethods.length > 0 ||
      realtimeState === 'disconnected' ||
      !navigator.onLine;

    addLog({
      type: hasProblem ? 'error' : duplicatePhones > 0 ? 'warn' : 'success',
      subsystem: 'REACT_UI',
      message: [
        `Diagnóstico Local App v${appVersion} (${window.location.pathname})`,
        `• Rede: ${navigator.onLine ? 'Online' : 'OFFLINE'} | Disjuntor Supabase: ${sbHealth.circuitState} (${sbHealth.consecutiveFailures} falhas)`,
        `• Realtime WSS: ${realtimeState} | Contatos em Cache: ${contactsList.length} (${duplicatePhones} duplicados na mesma caixa)`,
        missingMethods.length > 0
          ? `• CRÍTICO Métodos ausentes no ChatStore: ${missingMethods.join(', ')}`
          : '• Assinaturas críticas do ChatStore: OK'
      ].join('\n'),
      source: 'Diagnóstico Local',
      requiresAction: hasProblem,
      skipPersist: true
    });
    setActiveTab('console');
  };

  // Multimedia Recording & Attachments for AI Card Prompt
  const startAudioRecording = async () => {
    try {
      if (!navigator.mediaDevices?.getUserMedia) {
        alert('Seu navegador não suporta gravação de áudio direta.');
        return;
      }
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const recorder = new MediaRecorder(stream);
      mediaRecorderRef.current = recorder;
      audioChunksRef.current = [];

      recorder.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) audioChunksRef.current.push(e.data);
      };

      recorder.onstop = () => {
        const audioBlob = new Blob(audioChunksRef.current, { type: 'audio/webm' });
        const audioUrl = URL.createObjectURL(audioBlob);
        setAttachedAudioItem({
          id: `audio_${Date.now()}`,
          name: `audio_gravado_${new Date().toLocaleTimeString('pt-BR').replace(/:/g, '-')}.webm`,
          blob: audioBlob,
          url: audioUrl,
          duration: recordingSeconds
        });
        stream.getTracks().forEach((t) => t.stop());
      };

      recorder.start();
      setIsRecordingAudio(true);
      setRecordingSeconds(0);
      if (recordingTimerRef.current) clearInterval(recordingTimerRef.current);
      recordingTimerRef.current = setInterval(() => {
        setRecordingSeconds((prev) => prev + 1);
      }, 1000);
    } catch (err: any) {
      alert('Não foi possível acessar o microfone: ' + (err.message || 'Permissão negada.'));
    }
  };

  const stopAudioRecording = () => {
    if (mediaRecorderRef.current && isRecordingAudio) {
      mediaRecorderRef.current.stop();
      setIsRecordingAudio(false);
      if (recordingTimerRef.current) {
        clearInterval(recordingTimerRef.current);
        recordingTimerRef.current = null;
      }
    }
  };

  const handleImageFilesSelected = (files: FileList | null) => {
    if (!files) return;
    Array.from(files).forEach((file) => {
      if (!file.type.startsWith('image/')) return;
      const reader = new FileReader();
      reader.onload = (e) => {
        const dataUrl = e.target?.result as string;
        setAttachedImagesList((prev) => [
          ...prev,
          {
            id: `img_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
            name: file.name,
            dataUrl,
            file
          }
        ]);
      };
      reader.readAsDataURL(file);
    });
  };

  const handleAudioFileSelected = (files: FileList | null) => {
    if (!files || !files[0]) return;
    const file = files[0];
    const url = URL.createObjectURL(file);
    setAttachedAudioItem({
      id: `audio_${Date.now()}`,
      name: file.name,
      blob: file,
      url,
      duration: 0
    });
  };

  // STEP 1 OF KANBAN FLOW: Analyze with AI & open preview WITHOUT mutating DB or wiping logs!
  const handlePrepareAiKanbanDraft = async (options?: {
    userNotes?: string;
    images?: Array<{ name: string; file: File; dataUrl: string }>;
    audio?: { name: string; blob: Blob; url: string; duration: number } | null;
  }) => {
    if (isAnalyzingAiLogs) return;

    try {
      setShowAiMediaPromptModal(false);
      setIsAnalyzingAiLogs(true);
      setPublishedCardId(null);
      setAiAnalysisStep('1/3 📸 Capturando evidências visuais & logs 360°...');

      let uploadedScreenshotUrl: string | null = null;
      let screenshotBase64: string | undefined = undefined;

      if (devLoggerModalRef.current) {
        try {
          const { default: html2canvas } = await import('html2canvas');
          const capturePromise = html2canvas(devLoggerModalRef.current, {
            backgroundColor: '#070c10',
            scale: 1.0,
            logging: false,
            useCORS: true,
            allowTaint: true
          });
          const timeoutPromise = new Promise<null>((resolve) =>
            setTimeout(() => resolve(null), 1500)
          );
          const canvas: any = await Promise.race([capturePromise, timeoutPromise]);

          if (canvas && typeof canvas.toDataURL === 'function') {
            const base64Full = canvas.toDataURL('image/jpeg', 0.7);
            screenshotBase64 = base64Full.replace(/^data:image\/jpeg;base64,/, '');
            const blob = await new Promise<Blob | null>((res) =>
              canvas.toBlob(res, 'image/jpeg', 0.7)
            );
            if (blob) {
              const filePath = `crm_cards/devlogger_capture_${Date.now()}.jpg`;
              const { error: upErr } = await supabase.storage
                .from('chat_media')
                .upload(filePath, blob, { contentType: 'image/jpeg', upsert: true });
              if (!upErr) {
                const {
                  data: { publicUrl }
                } = supabase.storage.from('chat_media').getPublicUrl(filePath);
                uploadedScreenshotUrl = publicUrl;
              }
            }
          }
        } catch {
          // optional screenshot
        }
      }

      const uploadedUserMediaUrls: Array<{ name: string; url: string; type: 'image' | 'audio' }> =
        [];
      const userImagesBase64: string[] = [];

      if (options?.images && options.images.length > 0) {
        for (const imgItem of options.images) {
          try {
            userImagesBase64.push(imgItem.dataUrl);
            const safeName = imgItem.name.replace(/[^a-zA-Z0-9._-]/g, '_');
            const filePath = `crm_cards/${Date.now()}_${safeName}`;
            const { error: upImgErr } = await supabase.storage
              .from('chat_media')
              .upload(filePath, imgItem.file, {
                contentType: imgItem.file.type || 'image/jpeg',
                upsert: true
              });
            if (!upImgErr) {
              const {
                data: { publicUrl }
              } = supabase.storage.from('chat_media').getPublicUrl(filePath);
              uploadedUserMediaUrls.push({ name: imgItem.name, url: publicUrl, type: 'image' });
            }
          } catch {
            // ignore attachment upload error
          }
        }
      }

      if (options?.audio?.blob) {
        try {
          const safeName = options.audio.name.replace(/[^a-zA-Z0-9._-]/g, '_');
          const filePath = `crm_cards/${Date.now()}_${safeName}`;
          const { error: upAudErr } = await supabase.storage
            .from('chat_media')
            .upload(filePath, options.audio.blob, {
              contentType: options.audio.blob.type || 'audio/webm',
              upsert: true
            });
          if (!upAudErr) {
            const {
              data: { publicUrl }
            } = supabase.storage.from('chat_media').getPublicUrl(filePath);
            uploadedUserMediaUrls.push({ name: options.audio.name, url: publicUrl, type: 'audio' });
          }
        } catch {
          // ignore
        }
      }

      setAiAnalysisStep('2/3 🧠 Diagnosticando causa raiz 360° com Gemini...');
      await syncBackendRecentErrors({ tenantId: tenantInfo?.id, includeFullRecent: true }).catch(
        () => {}
      );

      const currentLogs: LogEntry[] = useDevStore.getState().logs || [];
      const errorAndWarnLogs = currentLogs.filter(
        (l) => l.type === 'error' || l.type === 'warn' || Boolean(l.nodeId)
      );
      const activeLogsToAnalyze = errorAndWarnLogs.length > 0 ? errorAndWarnLogs : currentLogs;
      const serverLogsSubset = activeLogsToAnalyze.filter(
        (l) => Boolean(l.nodeId) || l.source.toLowerCase().includes('node')
      );

      let aiPlan: any = null;
      try {
        const timeoutPromise = new Promise((_, reject) =>
          setTimeout(() => reject(new Error('TIMEOUT_AI_ANALYSIS')), 12000)
        );
        aiPlan = await Promise.race([
          geminiService.analyzeLogsAndGenerateFixPlan({
            consoleLogs: activeLogsToAnalyze,
            serverErrors: serverLogsSubset,
            gastrofoodLogs,
            astsErrors: [],
            screenshotBase64,
            userNotes: options?.userNotes,
            attachedImages: userImagesBase64,
            boardName: 'Desenvolvimento & Roadmap'
          }),
          timeoutPromise
        ]);
      } catch {
        aiPlan = geminiService.synthesizeHeuristicDiagnosticPlan({
          consoleLogs: activeLogsToAnalyze,
          serverErrors: serverLogsSubset,
          gastrofoodLogs,
          astsErrors: [],
          userNotes: options?.userNotes,
          boardName: 'Desenvolvimento & Roadmap'
        });
      }

      if (!aiPlan) {
        aiPlan = geminiService.synthesizeHeuristicDiagnosticPlan({
          consoleLogs: activeLogsToAnalyze,
          serverErrors: serverLogsSubset,
          gastrofoodLogs,
          astsErrors: [],
          userNotes: options?.userNotes,
          boardName: 'Desenvolvimento & Roadmap'
        });
      }

      setAiAnalysisStep('3/3 📋 Preparando rascunho para sua revisão e confirmação...');

      let targetBoard: any = null;
      try {
        const { data: bMaster } = await masterSupabase
          .from('crm_boards')
          .select('*')
          .eq('id', CHATBOT_CRM_BOARD_ID)
          .maybeSingle();
        if (bMaster) targetBoard = bMaster;
      } catch {}

      if (!targetBoard) {
        try {
          const { data: bSub } = await supabase
            .from('crm_boards')
            .select('*')
            .eq('id', CHATBOT_CRM_BOARD_ID)
            .maybeSingle();
          if (bSub) targetBoard = bSub;
        } catch {}
      }

      let targetStageId = 'analysis';
      if (Array.isArray(targetBoard?.config?.stages)) {
        const foundStage = targetBoard.config.stages.find(
          (s: any) =>
            s.id === 'analysis' ||
            s.label?.toLowerCase().includes('análise') ||
            s.label?.toLowerCase().includes('analise')
        );
        if (foundStage) targetStageId = foundStage.id;
      }

      let mediaHeader = uploadedScreenshotUrl
        ? `![📸 Evidência Visual DevLogger](${uploadedScreenshotUrl})\n\n`
        : '';
      if (uploadedUserMediaUrls.length > 0) {
        mediaHeader += `### 📎 Mídias & Evidências Anexadas\n`;
        uploadedUserMediaUrls.forEach((m) => {
          mediaHeader +=
            m.type === 'image'
              ? `![${m.name}](${m.url})\n\n`
              : `🔊 [Ouvir Áudio: ${m.name}](${m.url})\n\n`;
        });
      }
      const userNotesSection = options?.userNotes
        ? `### 📝 Observações do Desenvolvedor\n${options.userNotes}\n\n`
        : '';

      const leadPayload = {
        tenant_id: targetBoard?.tenant_id || XPOINT_PLATFORM_TENANT_ID,
        board_id: targetBoard?.id || CHATBOT_CRM_BOARD_ID,
        title: aiPlan.title,
        status: targetStageId,
        position: 0,
        estimated_revenue: 0,
        probability: 80,
        priority: aiPlan.priority || 3,
        customer_id: null,
        agent_id: null,
        due_date: null,
        tags: Array.from(
          new Set([...(aiPlan.tags || []), aiPlan.category || 'Correção', 'IA-PLANO', 'DEVLOGGER'])
        ),
        notes: `${mediaHeader}${userNotesSection}${aiPlan.summary}\n\n${aiPlan.technical_plan}`
      };

      // Opens preview modal — logs are preserved until user explicitly confirms card creation!
      setPendingKanbanDraft({
        aiPlan,
        leadPayload,
        boardId: targetBoard?.id || CHATBOT_CRM_BOARD_ID,
        boardName: targetBoard?.name || 'Desenvolvimento & Roadmap',
        screenshotUrl: uploadedScreenshotUrl,
        userMediaCount: uploadedUserMediaUrls.length
      });
    } catch (err: any) {
      reportTelemetryEvent({
        level: 'error',
        subsystem: 'AUTOMATION_AI',
        code: 'DEVLOGGER_AI_ANALYSIS_ERROR',
        source: 'Gemini AI (SRE)',
        message: `Falha na Análise de Logs com I.A: ${err?.message || String(err)}`
      });
    } finally {
      setIsAnalyzingAiLogs(false);
      setAiAnalysisStep('');
    }
  };

  // STEP 2 OF KANBAN FLOW: User explicitly confirms creation -> persists card, THEN clears logs if opted-in!
  const handleConfirmPublishKanbanCard = async () => {
    if (!pendingKanbanDraft || isPublishingKanbanCard) return;
    setIsPublishingKanbanCard(true);

    try {
      const { leadPayload, boardId, boardName, aiPlan } = pendingKanbanDraft;
      let insertedLead: any = null;

      try {
        const { data: insData, error: insErr } = await masterSupabase
          .from('crm_leads')
          .insert([leadPayload])
          .select()
          .single();
        if (!insErr && insData) insertedLead = insData;
        else throw insErr || new Error('masterSupabase insert failed');
      } catch {
        try {
          const { data: subData, error: subErr } = await supabase
            .from('crm_leads')
            .insert([leadPayload])
            .select()
            .single();
          if (!subErr && subData) insertedLead = subData;
          else throw subErr || new Error('supabase insert failed');
        } catch {
          const headers = await buildEngineAuthHeaders(XPOINT_PLATFORM_TENANT_ID, {
            isProbe: true
          });
          const response = await fetch(`${engineUrl}/api/v1/crm/cards/create-ai-card`, {
            method: 'POST',
            headers,
            body: JSON.stringify({
              leadPayload,
              boardId,
              tenantId: XPOINT_PLATFORM_TENANT_ID
            })
          });
          const result = await response.json().catch(() => ({}));
          if (result?.success && result?.lead) {
            insertedLead = result.lead;
          } else {
            throw new Error(result?.error || 'Falha ao persistir card no CRM Kanban.');
          }
        }
      }

      if (!insertedLead) {
        throw new Error('Não foi possível confirmar a criação do card no banco de dados.');
      }

      setPublishedCardId(insertedLead.id);
      setUserPromptNotes('');
      setAttachedImagesList([]);
      setAttachedAudioItem(null);

      if (clearLogsOnCardConfirm) {
        clearLogs();
        acknowledgeBackendLogs({
          tenantId: consoleGlobalScope ? null : tenantInfo?.id,
          clearAllForScope: true,
          includeGlobal: consoleGlobalScope
        }).catch(() => {});
      }

      addLog({
        type: 'success',
        subsystem: 'AUTOMATION_AI',
        message: `✨ Card publicado no quadro "${boardName}" (Coluna: Em Análise): ${aiPlan.title}`,
        source: 'Gemini AI (SRE)',
        skipPersist: true,
        details: { leadId: insertedLead.id, boardId, title: aiPlan.title }
      });

      setPendingKanbanDraft(null);
      showToastFeedback('✨ Card confirmado e publicado no CRM Kanban!', 3500);
    } catch (err: any) {
      showToastFeedback(`❌ Erro ao criar card: ${err?.message || 'Falha no banco'}`, 4000);
    } finally {
      setIsPublishingKanbanCard(false);
    }
  };

  if (!isEnabled || isCustomerPixCheckout) {
    return null;
  }

  return (
    <>
      {/* Floating Indicator when closed (Driven by Always-On Background PROD-C + ALFA-A Poller) */}
      {!isVisible &&
        (() => {
          const hasErrors = errorLogsCount > 0;
          const isCriticalAlert = hasErrors || engineStatus === 'offline';
          return (
            <>
              <style>{`
                @keyframes devloggerErrorBeacon {
                  0%, 100% {
                    transform: scale(1) rotate(0deg);
                    box-shadow: 0 0 14px rgba(244, 63, 94, 0.8), 0 0 28px rgba(251, 146, 60, 0.45);
                  }
                  18% {
                    transform: scale(1.1) rotate(-6deg);
                    box-shadow: 0 0 24px rgba(244, 63, 94, 1), 0 0 42px rgba(251, 191, 36, 0.75);
                  }
                  32% { transform: scale(1.06) rotate(6deg); }
                  46% { transform: scale(1.12) rotate(-3deg); }
                  62% { transform: scale(1) rotate(0deg); }
                }
                .devlogger-error-beacon {
                  animation: devloggerErrorBeacon 2.1s cubic-bezier(0.34, 1.56, 0.64, 1) infinite;
                }
                @media (prefers-reduced-motion: reduce) {
                  .devlogger-error-beacon { animation: none; }
                }
              `}</style>
              <button
                ref={buttonRef}
                onMouseDown={handleMouseDown}
                onTouchStart={handleTouchStart}
                onClick={(e) => {
                  e.stopPropagation();
                  if (isDraggingRef.current) return;
                  toggleVisibility();
                }}
                style={
                  position.x !== -1 && position.y !== -1
                    ? {
                        left: `${position.x}px`,
                        top: `${position.y}px`,
                        bottom: 'auto',
                        right: 'auto'
                      }
                    : undefined
                }
                className={`group/devbtn fixed z-[9999] w-9 h-9 rounded-xl flex items-center justify-center shadow-[0_8px_20px_rgba(0,0,0,0.55)] border backdrop-blur-xl transition-all duration-200 active:scale-95 ${
                  position.x === -1 ? 'bottom-24 right-4' : ''
                } ${
                  hasErrors
                    ? 'devlogger-error-beacon bg-gradient-to-tr from-rose-700 via-red-600 to-amber-500 border-amber-300/90 text-white'
                    : engineStatus === 'offline'
                      ? 'bg-gradient-to-tr from-rose-600 to-red-500 border-rose-300/70 text-white animate-pulse'
                      : 'bg-gradient-to-tr from-emerald-600/90 via-emerald-500/90 to-teal-400/90 border-emerald-300/50 text-slate-950 hover:shadow-emerald-500/35 opacity-85 hover:opacity-100'
                } cursor-grab active:cursor-grabbing select-none`}
                title={
                  hasErrors
                    ? `🚨 ${errorLogsCount} ocorrência(s) de erro capturadas! Clique para abrir o DevLogger 360°`
                    : `Abrir Antigravity DevLogger 360° (App v${appVersion})`
                }
                aria-label="Abrir Antigravity DevLogger 360°"
              >
                {isCriticalAlert && (
                  <>
                    <span
                      className="pointer-events-none absolute -inset-1.5 rounded-2xl bg-rose-500/45 blur-md animate-pulse"
                      aria-hidden="true"
                    />
                    <span
                      className="pointer-events-none absolute -inset-1 rounded-xl border-2 border-rose-400/80 animate-ping"
                      aria-hidden="true"
                    />
                  </>
                )}

                {hasErrors ? (
                  <AlertTriangle size={15} className="relative z-10 stroke-[2.5]" />
                ) : (
                  <Terminal size={15} className="relative z-10 stroke-[2.5]" />
                )}

                {hasErrors && (
                  <span className="absolute -top-1.5 -right-1.5 z-20 bg-amber-400 min-w-[17px] h-[17px] px-1 rounded-full text-[9px] leading-none flex items-center justify-center font-black font-mono text-slate-950 shadow-[0_0_10px_rgba(251,191,36,0.95)] border border-[#070c10]">
                    {errorLogsCount > 99 ? '99+' : errorLogsCount}
                  </span>
                )}
              </button>
            </>
          );
        })()}

      {isVisible && (
        <div
          onClick={toggleVisibility}
          className="fixed inset-0 z-[9998] bg-black/70 backdrop-blur-sm sm:hidden animate-in fade-in duration-200"
          aria-hidden="true"
        />
      )}

      <div
        className={`fixed z-[9999] transition-all duration-300 ease-out ${
          isVisible
            ? isMaximized
              ? 'inset-x-0 bottom-0 top-[6dvh] sm:inset-3 lg:inset-5 flex flex-col pointer-events-auto opacity-100 translate-y-0 visible'
              : 'inset-x-0 bottom-0 top-[7dvh] sm:top-3 sm:bottom-3 sm:left-auto sm:right-4 lg:right-6 flex flex-col pointer-events-auto opacity-100 translate-y-0 visible'
            : 'inset-x-0 bottom-0 sm:top-3 sm:bottom-3 sm:left-auto sm:right-4 lg:right-6 translate-y-[110%] sm:translate-y-4 pointer-events-none opacity-0 invisible'
        }`}
      >
        <div
          ref={devLoggerModalRef}
          onScroll={(e) => {
            if (e.currentTarget.scrollTop !== 0) e.currentTarget.scrollTop = 0;
            if (e.currentTarget.scrollLeft !== 0) e.currentTarget.scrollLeft = 0;
          }}
          className={`bg-[#070c10]/95 backdrop-blur-3xl border border-white/15 border-t-white/25 shadow-[0_25px_75px_rgba(0,0,0,0.95)] flex flex-col h-full max-h-full overflow-hidden text-[#e2e8f0] transition-all duration-300 relative ${
            isMaximized
              ? 'w-full rounded-t-[28px] sm:rounded-[28px]'
              : 'w-full sm:w-[720px] md:w-[860px] lg:w-[940px] xl:w-[1000px] sm:max-w-[95vw] rounded-t-[28px] sm:rounded-[28px]'
          }`}
        >
          <div
            className="absolute inset-0 overflow-hidden pointer-events-none rounded-t-[28px] sm:rounded-[28px]"
            aria-hidden="true"
          >
            <div className="absolute -top-24 -left-24 w-72 h-72 bg-emerald-500/10 rounded-full blur-3xl" />
            <div className="absolute -bottom-24 -right-24 w-72 h-72 bg-indigo-500/10 rounded-full blur-3xl" />
          </div>

          <div className="sm:hidden flex justify-center pt-2 pb-1 bg-[#070c10] shrink-0">
            <span className="w-11 h-1.5 rounded-full bg-white/20" />
          </div>

          {/* Top Header */}
          <div className="border-b border-white/10 bg-[#070c10]/95 bg-gradient-to-r from-emerald-500/10 via-teal-500/5 to-indigo-500/10 select-none relative z-30 shrink-0">
            <div className="flex items-center justify-between px-3.5 sm:px-5 py-2.5 sm:py-3 gap-2">
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="relative flex items-center justify-center shrink-0">
                  <div className="w-9 h-9 rounded-2xl bg-gradient-to-tr from-emerald-500 via-teal-400 to-emerald-300 flex items-center justify-center shadow-lg shadow-emerald-500/30">
                    <Terminal size={18} className="text-slate-950 stroke-[2.5]" />
                  </div>
                  <div
                    className={`absolute -bottom-0.5 -right-0.5 w-3 h-3 rounded-full border-2 border-[#070c10] ${
                      engineStatus === 'online'
                        ? 'bg-emerald-400 animate-pulse'
                        : engineStatus === 'checking'
                          ? 'bg-blue-400 animate-pulse'
                          : 'bg-rose-400 animate-ping'
                    }`}
                  />
                </div>

                <div className="text-left min-w-0">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <h3 className="text-sm font-black text-white tracking-tight leading-none font-mono truncate">
                      DevLogger 360°
                    </h3>
                    <span className="text-[9px] bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 px-1.5 py-0.5 rounded-md font-extrabold uppercase tracking-widest font-mono">
                      APP v{appVersion}
                    </span>
                    <div
                      className={`flex items-center gap-1 px-2 py-0.5 rounded-full text-[9px] font-black border font-mono shrink-0 ${
                        engineStatus === 'online'
                          ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                          : engineStatus === 'checking'
                            ? 'bg-blue-500/15 border-blue-500/40 text-blue-300'
                            : 'bg-rose-500/15 border-rose-500/40 text-rose-300'
                      }`}
                    >
                      <Activity size={10} />
                      <span>{engineStatus.toUpperCase()}</span>
                    </div>
                    {errorLogsCount > 0 && (
                      <span className="flex items-center gap-1 bg-rose-500/20 border border-rose-500/40 text-rose-300 px-2 py-0.5 rounded-full text-[9px] font-black font-mono animate-pulse shrink-0">
                        <Bug size={10} /> {errorLogsCount}
                      </span>
                    )}
                  </div>
                  <span className="text-[9px] text-emerald-400/80 font-bold tracking-widest block uppercase font-mono leading-none mt-1 truncate">
                    ENGINE {serverMeta?.engineVersion ? `v${serverMeta.engineVersion}` : 'SYNC'} •{' '}
                    {getMonitoredEngineNodes(tenantInfo?.id)
                      .map((n) => n.nodeId)
                      .join(' + ')}
                  </span>
                </div>
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    handleCopyAllDiagnostics();
                  }}
                  className="min-h-[40px] px-2.5 sm:px-3 rounded-xl bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/35 text-emerald-200 font-mono text-[10px] sm:text-[11px] font-black flex items-center gap-1.5 transition-all cursor-pointer active:scale-95"
                  title="Copiar Diagnóstico 360° estruturado (Markdown + JSON) de todos os eventos filtrados"
                >
                  <ClipboardCheck size={14} className="text-emerald-300" />
                  <span className="hidden sm:inline">📋 Copiar Diagnóstico</span>
                </button>

                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setShowAiMediaPromptModal(true);
                  }}
                  disabled={isAnalyzingAiLogs}
                  className={`min-h-[40px] px-2.5 sm:px-3 rounded-xl transition-all cursor-pointer active:scale-95 border flex items-center gap-1.5 font-mono text-[10px] sm:text-[11px] font-black ${
                    isAnalyzingAiLogs
                      ? 'bg-purple-500/20 text-purple-300 border-purple-500/50 animate-pulse'
                      : 'bg-gradient-to-r from-purple-500/30 via-indigo-500/25 to-pink-500/30 hover:from-purple-500/45 hover:to-pink-500/45 text-purple-100 border-purple-400/50'
                  }`}
                  title="Diagnosticar com Gemini IA e revisar Card para o CRM Kanban"
                >
                  {isAnalyzingAiLogs ? (
                    <Loader2 size={14} className="animate-spin text-purple-300" />
                  ) : (
                    <Sparkles size={14} className="text-purple-300" />
                  )}
                  <span className="hidden xs:inline sm:inline">I.A CRM</span>
                </button>

                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    hydratedTodayScopeRef.current = null;
                    clearLogs();
                    acknowledgeBackendLogs({
                      tenantId: consoleGlobalScope ? null : tenantInfo?.id,
                      clearAllForScope: true,
                      includeGlobal: consoleGlobalScope
                    }).catch(() => {});
                    showToastFeedback('Histórico limpo e arquivado no banco!');
                  }}
                  className="min-w-[40px] min-h-[40px] flex items-center justify-center text-[#94a3b8] hover:text-rose-300 bg-white/5 hover:bg-rose-500/15 border border-white/10 hover:border-rose-500/30 rounded-xl transition-all cursor-pointer active:scale-95"
                  title="Limpar & Arquivar Histórico de Logs (RAM + Banco)"
                >
                  <Trash2 size={15} />
                </button>

                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setShowMobileTools((prev) => !prev);
                  }}
                  className={`sm:hidden min-w-[40px] min-h-[40px] flex items-center justify-center rounded-xl border transition-all cursor-pointer active:scale-95 ${
                    showMobileTools
                      ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
                      : 'bg-white/5 text-[#94a3b8] border-white/10 hover:text-white'
                  }`}
                  title="Ferramentas Rápidas"
                >
                  <Wrench size={15} />
                </button>

                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setIsMaximized((prev) => !prev);
                  }}
                  className="hidden sm:flex min-w-[40px] min-h-[40px] items-center justify-center text-[#94a3b8] hover:text-white bg-white/5 hover:bg-white/10 border border-white/10 rounded-xl transition-all cursor-pointer active:scale-95"
                  title={isMaximized ? 'Restaurar Janela' : 'Expandir Tela Cheia'}
                >
                  {isMaximized ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
                </button>

                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    toggleVisibility();
                  }}
                  className="min-w-[40px] min-h-[40px] flex items-center justify-center text-[#94a3b8] hover:text-white bg-white/5 hover:bg-rose-500/20 border border-white/10 hover:border-rose-500/40 rounded-xl transition-all cursor-pointer active:scale-95"
                  title="Minimizar Cockpit"
                >
                  <X size={16} />
                </button>
              </div>
            </div>

            {/* Quick Action Ribbon */}
            <div
              className={`${
                showMobileTools ? 'flex' : 'hidden sm:flex'
              } items-center gap-1.5 px-3.5 sm:px-5 pb-2.5 pt-0.5 flex-wrap`}
            >
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setShowServerLogs(true);
                  useDevStore.setState({ isVisible: false });
                }}
                className="min-h-[32px] px-2.5 py-1 flex items-center gap-1.5 text-[10px] font-bold font-mono text-emerald-300 bg-emerald-500/10 hover:bg-emerald-500/20 border border-emerald-500/25 rounded-xl transition-all cursor-pointer active:scale-95"
              >
                <Terminal size={12} /> <span>Server SSE</span>
              </button>

              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  handleSyncHistoricalLogs();
                }}
                className="min-h-[32px] px-2.5 py-1 flex items-center gap-1.5 text-[10px] font-bold font-mono text-purple-300 bg-purple-500/10 hover:bg-purple-500/20 border border-purple-500/25 rounded-xl transition-all cursor-pointer active:scale-95"
              >
                <RefreshCw size={12} className={isRunningPreventive ? 'animate-spin' : ''} />{' '}
                <span>Sincronizar Nós</span>
              </button>

              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  handleQuickLocalHealthCheck();
                }}
                className="min-h-[32px] px-2.5 py-1 flex items-center gap-1.5 text-[10px] font-bold font-mono text-cyan-300 bg-cyan-500/10 hover:bg-cyan-500/20 border border-cyan-500/25 rounded-xl transition-all cursor-pointer active:scale-95"
              >
                <AppWindow size={12} /> <span>Check Store/WSS</span>
              </button>

              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setActiveTab('health');
                  handleRunPreventiveAudit();
                }}
                className="min-h-[32px] px-2.5 py-1 flex items-center gap-1.5 text-[10px] font-bold font-mono text-amber-300 bg-amber-500/10 hover:bg-amber-500/20 border border-amber-500/25 rounded-xl transition-all cursor-pointer active:scale-95"
              >
                <ShieldAlert size={12} /> <span>Varredura Preventiva</span>
              </button>

              <a
                href={`${engineUrl}/swagger/teste.html`}
                target="_blank"
                rel="noopener noreferrer"
                onClick={(e) => e.stopPropagation()}
                className="min-h-[32px] px-2.5 py-1 flex items-center gap-1.5 text-[10px] font-bold font-mono text-teal-200 bg-teal-500/15 hover:bg-teal-500/25 border border-teal-400/30 rounded-xl transition-all active:scale-95 ml-auto"
              >
                <span>API Docs</span>
                <ExternalLink size={11} />
              </a>
            </div>
          </div>

          {/* Telemetry & Metadata Strip */}
          {isVisible && (
            <div className="bg-[#0b1319]/95 border-b border-white/10 px-3.5 sm:px-5 py-2 text-xs font-mono relative z-10 shrink-0">
              <div className="sm:hidden flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-[10px] text-[#94a3b8] min-w-0 truncate">
                  <span className="text-purple-300 font-bold truncate">
                    App v{appVersion} • Engine {serverMeta?.engineVersion || 'online'}
                  </span>
                  {telemetry && (
                    <span className="text-cyan-300 shrink-0">• {telemetry.memory.toFixed(0)}MB</span>
                  )}
                </div>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setShowTelemetryBar((prev) => !prev);
                  }}
                  className="px-2.5 py-1 rounded-lg bg-white/5 hover:bg-white/10 border border-white/10 text-[10px] font-bold text-slate-300 flex items-center gap-1 shrink-0"
                >
                  <span>Telemetria</span>
                  <ChevronDown
                    size={11}
                    className={`transition-transform ${showTelemetryBar ? 'rotate-180' : ''}`}
                  />
                </button>
              </div>

              <div
                className={`${
                  showTelemetryBar ? 'flex mt-2 pt-2 border-t border-white/10' : 'hidden sm:flex'
                } flex-col lg:flex-row lg:items-center justify-between gap-2`}
              >
                <div className="flex items-center gap-1.5 flex-wrap">
                  <div className="flex items-center gap-1.5 text-indigo-300 bg-indigo-500/10 px-2 py-1 rounded-lg border border-indigo-500/20 text-[10px] font-bold">
                    <Layers size={11} className="text-indigo-400" />
                    <span>
                      App v{appVersion}
                      {serverMeta?.engineVersion ? ` • Engine v${serverMeta.engineVersion}` : ''}
                    </span>
                  </div>

                  {(serverMeta?.compileDate || appReleaseDate) && (
                    <div className="flex items-center gap-1.5 text-amber-300 bg-amber-500/10 px-2 py-1 rounded-lg border border-amber-500/20 text-[10px] font-bold">
                      <Calendar size={11} className="text-amber-400" />
                      <span>
                        {serverMeta?.compileDate
                          ? new Date(serverMeta.compileDate).toLocaleString('pt-BR')
                          : appReleaseDate}
                      </span>
                    </div>
                  )}

                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setShowBaileysModal(true);
                    }}
                    className="flex items-center gap-1.5 text-purple-200 bg-purple-500/15 hover:bg-purple-500/25 px-2.5 py-1 rounded-lg border border-purple-500/30 text-[10px] font-bold transition-all cursor-pointer active:scale-95"
                  >
                    <Smartphone size={11} className="text-purple-400" />
                    <span>Baileys {serverMeta?.baileysVersion || 'v7'}</span>
                    <ChevronRight size={11} />
                  </button>

                  {lastPing && (
                    <div className="flex items-center gap-1 text-slate-300 bg-white/5 px-2 py-1 rounded-lg border border-white/10 text-[10px] font-bold">
                      <Clock size={11} className="text-emerald-400" />
                      <span>{lastPing.toLocaleTimeString('pt-BR')}</span>
                    </div>
                  )}

                  {telemetry && (
                    <>
                      <div className="flex items-center gap-1 text-emerald-300 bg-emerald-500/10 px-2 py-1 rounded-lg border border-emerald-500/20 text-[10px] font-bold">
                        <Cpu size={11} />
                        <span>{telemetry.cpu.toFixed(1)}%</span>
                      </div>
                      <div className="flex items-center gap-1 text-cyan-300 bg-cyan-500/10 px-2 py-1 rounded-lg border border-cyan-500/20 text-[10px] font-bold">
                        <Activity size={11} />
                        <span>{telemetry.memory.toFixed(0)} MB</span>
                      </div>
                    </>
                  )}
                </div>

                <div className="flex items-center gap-1.5 flex-wrap shrink-0">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      if ((window as any).__openReleaseNotesHub) {
                        (window as any).__openReleaseNotesHub('mindmap', true);
                      } else {
                        window.dispatchEvent(
                          new CustomEvent('open-release-notes-hub', {
                            detail: { tab: 'mindmap', expand: true }
                          })
                        );
                      }
                    }}
                    className="flex items-center gap-1 text-slate-950 bg-gradient-to-r from-emerald-400 to-teal-400 hover:from-emerald-300 hover:to-teal-300 px-2.5 py-1 rounded-lg text-[10px] font-black cursor-pointer active:scale-95"
                  >
                    <Rocket size={11} /> <span>Mapa Mental</span>
                  </button>

                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setShowChangelog(true);
                    }}
                    className="flex items-center gap-1 text-emerald-300 hover:text-white bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/30 px-2.5 py-1 rounded-lg text-[10px] font-bold cursor-pointer active:scale-95"
                  >
                    <Rocket size={11} /> <span>Novidades</span>
                  </button>

                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setShowEndpoints(true);
                    }}
                    className="flex items-center gap-1 text-indigo-300 hover:text-white bg-indigo-500/15 hover:bg-indigo-500/25 border border-indigo-500/30 px-2.5 py-1 rounded-lg text-[10px] font-bold cursor-pointer active:scale-95"
                  >
                    <Network size={11} /> <span>Endpoints</span>
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* 3 Clean Primary Navigation Tabs */}
          {isVisible && (
            <div className="p-2 sm:px-5 sm:py-2.5 bg-[#080e13]/95 border-b border-white/10 grid grid-cols-3 gap-1.5 sm:gap-2 shrink-0 select-none relative z-10 backdrop-blur-2xl">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setActiveTab('console');
                }}
                className={`min-h-[42px] px-2.5 sm:px-3 py-2 font-mono text-[10px] sm:text-xs font-black uppercase tracking-wider flex items-center justify-center gap-1.5 rounded-xl transition-all cursor-pointer border active:scale-95 ${
                  activeTab === 'console'
                    ? 'bg-gradient-to-r from-emerald-500 via-teal-400 to-emerald-400 text-slate-950 border-emerald-300/70 shadow-lg shadow-emerald-500/20'
                    : 'bg-[#101920]/75 text-[#94a3b8] border-white/5 hover:text-white hover:bg-white/10'
                }`}
              >
                <Terminal size={13} className="shrink-0" />
                <span className="truncate">🚨 Central 360°</span>
                <span
                  className={`px-1.5 py-0.5 rounded-full text-[9px] font-black shrink-0 ${
                    activeTab === 'console'
                      ? 'bg-black/20 text-slate-950'
                      : 'bg-white/10 text-white/80'
                  }`}
                >
                  {logs.length}
                </span>
              </button>

              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setActiveTab('gastrofood');
                }}
                className={`min-h-[42px] px-2.5 sm:px-3 py-2 font-mono text-[10px] sm:text-xs font-black uppercase tracking-wider flex items-center justify-center gap-1.5 rounded-xl transition-all cursor-pointer border active:scale-95 ${
                  activeTab === 'gastrofood'
                    ? 'bg-gradient-to-r from-blue-500 via-indigo-500 to-purple-500 text-white border-blue-400/70 shadow-lg shadow-blue-500/25'
                    : 'bg-[#101920]/75 text-[#94a3b8] border-white/5 hover:text-white hover:bg-white/10'
                }`}
              >
                <Network size={13} className="shrink-0" />
                <span className="truncate">🍔 GastroFood</span>
                <span
                  className={`px-1.5 py-0.5 rounded-full text-[9px] font-black shrink-0 ${
                    activeTab === 'gastrofood'
                      ? 'bg-white/25 text-white'
                      : 'bg-white/10 text-white/80'
                  }`}
                >
                  {groupedGastrofoodLogs.length}
                </span>
              </button>

              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setActiveTab('health');
                }}
                className={`min-h-[42px] px-2.5 sm:px-3 py-2 font-mono text-[10px] sm:text-xs font-black uppercase tracking-wider flex items-center justify-center gap-1.5 rounded-xl transition-all cursor-pointer border active:scale-95 ${
                  activeTab === 'health'
                    ? 'bg-gradient-to-r from-cyan-400 via-teal-400 to-indigo-400 text-slate-950 border-cyan-300/70 shadow-lg shadow-cyan-500/20'
                    : 'bg-[#101920]/75 text-[#94a3b8] border-white/5 hover:text-white hover:bg-white/10'
                }`}
              >
                <ShieldAlert size={13} className="shrink-0" />
                <span className="truncate">🩺 Saúde & Varredura</span>
                {preventiveReport && (
                  <span
                    className={`px-1.5 py-0.5 rounded-full text-[9px] font-black shrink-0 ${
                      activeTab === 'health'
                        ? 'bg-black/20 text-slate-950'
                        : 'bg-cyan-500/20 text-cyan-300'
                    }`}
                  >
                    {preventiveReport.score}%
                  </span>
                )}
              </button>
            </div>
          )}

          {/* Tab Body */}
          {isVisible &&
            (activeTab === 'gastrofood' ? (
              <DevLoggerGastrofoodTab
                logs={groupedGastrofoodLogs}
                companies={companies}
                expandedLogs={expandedLogs}
                onToggleExpand={(id) =>
                  setExpandedLogs((prev) => ({ ...prev, [id]: !prev[id] }))
                }
                onCopyAll={copyGastrofoodLogs}
                onClearAll={() => {
                  setGastrofoodLogs([]);
                  showToastFeedback('Logs GastroFood limpos!');
                }}
                onCopyJson={(text, label) => {
                  navigator.clipboard.writeText(text);
                  showToastFeedback(label);
                }}
              />
            ) : activeTab === 'health' ? (
              /* TAB 3: SAÚDE DO ECOSSISTEMA, VARREDURA PREVENTIVA REAL & SANDBOX DE CAPTURA */
              <div className="flex-1 overflow-y-auto p-3.5 sm:p-4 flex flex-col gap-3.5 text-xs font-mono custom-scrollbar min-h-0 bg-[#070c10]">
                {/* Live Node Telemetry Cards */}
                {serverTelemetry && (
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 shrink-0">
                    <div className="p-3 rounded-2xl border bg-[#0c141b] border-white/10 flex flex-col gap-1">
                      <span className="text-[10px] uppercase font-bold text-[#94a3b8] flex items-center gap-1">
                        <Gauge size={12} className="text-cyan-400" /> Event Loop Lag
                      </span>
                      <div className="text-lg font-black text-white">
                        {serverTelemetry.eventLoop?.p50Ms ?? 0}ms{' '}
                        <span className="text-[10px] font-normal text-slate-400">
                          (P95: {serverTelemetry.eventLoop?.p95Ms ?? 0}ms)
                        </span>
                      </div>
                    </div>
                    <div className="p-3 rounded-2xl border bg-[#0c141b] border-white/10 flex flex-col gap-1">
                      <span className="text-[10px] uppercase font-bold text-[#94a3b8] flex items-center gap-1">
                        <Cpu size={12} className="text-indigo-400" /> Heap Node.js
                      </span>
                      <div className="text-lg font-black text-white">
                        {serverTelemetry.memory?.heapUsedMb ?? 0} MB{' '}
                        <span className="text-[10px] font-normal text-slate-400">
                          / RSS {serverTelemetry.memory?.rssMb ?? 0} MB
                        </span>
                      </div>
                    </div>
                    <div className="p-3 rounded-2xl border bg-[#0c141b] border-white/10 flex flex-col gap-1">
                      <span className="text-[10px] uppercase font-bold text-[#94a3b8] flex items-center gap-1">
                        <Smartphone size={12} className="text-emerald-400" /> Sessões Baileys
                      </span>
                      <div className="text-lg font-black text-white">
                        {serverTelemetry.baileys?.totalSessions ??
                          serverTelemetry.baileys?.activeSessionsCount ??
                          0}{' '}
                        ativas{' '}
                        <span className="text-[10px] font-normal text-slate-400">
                          ({serverTelemetry.baileys?.totalListeners ?? 0} listeners)
                        </span>
                      </div>
                    </div>
                  </div>
                )}

                {/* Sub-bar: Preventive Scan vs Sandbox Probes */}
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 bg-[#0c141b] p-3 rounded-2xl border border-white/10 shrink-0">
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setHealthSubTab('preventive')}
                      className={`px-3 py-1.5 rounded-xl text-[11px] font-bold transition-all cursor-pointer ${
                        healthSubTab === 'preventive'
                          ? 'bg-emerald-500 text-slate-950 font-black'
                          : 'bg-white/5 text-slate-300 hover:text-white'
                      }`}
                    >
                      🩺 Varredura Real Multi-Camada
                    </button>
                    <button
                      type="button"
                      onClick={() => setHealthSubTab('sandbox')}
                      className={`px-3 py-1.5 rounded-xl text-[11px] font-bold transition-all cursor-pointer ${
                        healthSubTab === 'sandbox'
                          ? 'bg-indigo-500 text-white font-black'
                          : 'bg-white/5 text-slate-300 hover:text-white'
                      }`}
                    >
                      🧪 Sondas de Captura
                    </button>
                  </div>

                  <div className="flex items-center gap-2 flex-wrap">
                    <select
                      value={auditTenantOverride}
                      onChange={(e) => {
                        const val = e.target.value;
                        setAuditTenantOverride(val);
                        handleRunPreventiveAudit(val);
                      }}
                      className="bg-[#060a0e] border border-white/15 rounded-xl px-2.5 py-1.5 text-[11px] text-slate-200"
                    >
                      <option value="">🏢 Empresa Ativa (Auto)</option>
                      <option value="__all__">🌐 Visão Global</option>
                      {companies.map((comp: any) => (
                        <option key={comp.id} value={comp.id}>
                          🏢 {comp.name || comp.id.slice(0, 8)}
                        </option>
                      ))}
                    </select>

                    <button
                      type="button"
                      onClick={() => handleRunPreventiveAudit()}
                      disabled={isRunningPreventive}
                      className="px-3.5 py-1.5 min-h-[36px] rounded-xl bg-gradient-to-r from-emerald-500 to-teal-400 text-slate-950 text-[11px] font-black flex items-center gap-1.5 cursor-pointer active:scale-95 disabled:opacity-50"
                    >
                      <RefreshCw size={12} className={isRunningPreventive ? 'animate-spin' : ''} />
                      <span>{isRunningPreventive ? 'Auditando...' : 'Executar Varredura'}</span>
                    </button>
                  </div>
                </div>

                {healthSubTab === 'preventive' ? (
                  preventiveReport ? (
                    <div className="flex flex-col gap-2.5">
                      <div className="p-3.5 rounded-2xl bg-[#0d151d] border border-white/10 flex items-center justify-between flex-wrap gap-2">
                        <div className="flex items-center gap-3">
                          <span
                            className={`px-3 py-1 rounded-xl text-sm font-black border ${
                              preventiveReport.status === 'healthy'
                                ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                                : preventiveReport.status === 'degraded'
                                  ? 'bg-amber-500/15 border-amber-500/40 text-amber-300'
                                  : 'bg-rose-500/15 border-rose-500/40 text-rose-300'
                            }`}
                          >
                            {preventiveReport.score}%
                          </span>
                          <div className="text-xs">
                            <div className="font-bold text-white">
                              {preventiveReport.counts.critical} críticos •{' '}
                              {preventiveReport.counts.warn} alertas • {preventiveReport.counts.ok}{' '}
                              camadas OK
                            </div>
                            <div className="text-[10px] text-slate-400">
                              Concluído em {preventiveReport.durationMs}ms (100% somente-leitura,
                              zero mutação em produção)
                            </div>
                          </div>
                        </div>
                      </div>

                      {preventiveReport.findings.map((item) => {
                        const isCrit = item.severity === 'critical';
                        const isWarn = item.severity === 'warn';
                        return (
                          <div
                            key={item.id}
                            className={`p-3.5 rounded-2xl border flex flex-col gap-1.5 ${
                              isCrit
                                ? 'bg-rose-950/25 border-rose-500/40'
                                : isWarn
                                  ? 'bg-amber-950/20 border-amber-500/35'
                                  : 'bg-emerald-950/10 border-emerald-500/20'
                            }`}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-bold text-white text-xs">{item.title}</span>
                              <span
                                className={`px-2 py-0.5 rounded-lg text-[10px] font-black uppercase ${
                                  isCrit
                                    ? 'bg-rose-500/25 text-rose-200'
                                    : isWarn
                                      ? 'bg-amber-500/20 text-amber-200'
                                      : 'bg-emerald-500/15 text-emerald-300'
                                }`}
                              >
                                {isCrit ? 'Crítico' : isWarn ? 'Alerta' : 'OK'}
                              </span>
                            </div>
                            <p className="text-xs text-slate-200 font-sans">{item.summary}</p>
                            {(isCrit || isWarn) && (
                              <p className="text-[11px] text-amber-200/90 bg-amber-500/10 border border-amber-500/20 rounded-xl px-2.5 py-1.5 font-sans">
                                💡 {item.recommendation}
                              </p>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    <div className="m-auto py-10 text-center space-y-3">
                      <p className="text-xs text-slate-300">
                        Clique em <b>Executar Varredura</b> para auditar Banco/RLS, Caixas WhatsApp,
                        Fila Outbox, Cofre Gemini, Event Loop Node e Store Realtime sem alterar
                        dados de produção.
                      </p>
                    </div>
                  )
                ) : (
                  <div className="flex flex-col gap-2.5">
                    {probeResult && (
                      <div
                        className={`p-3 rounded-2xl border text-xs flex items-start gap-2 ${
                          probeResult.ok
                            ? 'bg-emerald-500/10 border-emerald-500/35 text-emerald-200'
                            : 'bg-rose-500/15 border-rose-500/40 text-rose-200'
                        }`}
                      >
                        <span>{probeResult.summary}</span>
                      </div>
                    )}
                    {[
                      {
                        kind: 'node_logs_sync' as CaptureProbeKind,
                        title: 'Sincronizar Buffer Live dos Nós (PROD-C + ALFA-A)',
                        desc: 'Consulta /recent-errors nos nós monitorados sem injetar erros artificiais.',
                        icon: <Server size={16} className="text-purple-400" />
                      },
                      {
                        kind: 'http_404' as CaptureProbeKind,
                        title: 'Testar Interceptador HTTP Real (GET 404)',
                        desc: 'Dispara requisição real em rota de sonda para validar captura HTTP no DevTelemetryBus.',
                        icon: <Network size={16} className="text-amber-400" />
                      },
                      {
                        kind: 'report_error' as CaptureProbeKind,
                        title: 'Testar Pipeline reportError() -> DevLogger',
                        desc: 'Emite erro controlado rotulado [SANDBOX-VALIDAÇÃO] para provar captura.',
                        icon: <Bug size={16} className="text-rose-400" />
                      },
                      {
                        kind: 'promise_rejection' as CaptureProbeKind,
                        title: 'Testar Trap Unhandled Promise Rejection',
                        desc: 'Emite rejeição assíncrona controlada para validar listener unificado.',
                        icon: <Zap size={16} className="text-cyan-400" />
                      }
                    ].map((probe) => (
                      <button
                        key={probe.kind}
                        type="button"
                        onClick={() => handleRunCaptureProbe(probe.kind)}
                        disabled={runningProbe !== null}
                        className="w-full p-3.5 rounded-2xl bg-[#0c141b] hover:bg-white/5 border border-white/10 text-left flex items-center justify-between gap-3 cursor-pointer transition-all"
                      >
                        <div className="flex items-center gap-3">
                          {probe.icon}
                          <div>
                            <div className="font-bold text-white text-xs">{probe.title}</div>
                            <div className="text-[11px] text-slate-400 font-sans">{probe.desc}</div>
                          </div>
                        </div>
                        <ChevronRight size={15} className="text-slate-500" />
                      </button>
                    ))}
                  </div>
                )}
              </div>
            ) : (
              /* TAB 1 (DEFAULT): CENTRAL DE ERROS & AUTOMAÇÃO 360° */
              <div className="flex-1 flex flex-col min-h-0 font-mono text-xs bg-[#070c10] overflow-hidden">
                {/* Fixed Controls & 360° Subsystem Filter Pills */}
                <div className="px-3 sm:px-4 py-2.5 bg-[#091017]/95 border-b border-white/10 select-none flex flex-col gap-2 shrink-0 relative z-20">
                  {/* Row 1: Search + View Mode + Filter Toggle */}
                  <div className="flex items-center gap-2 flex-wrap justify-between">
                    <div className="relative flex items-center flex-1 min-w-[160px]">
                      <Search
                        size={13}
                        className="absolute left-3 text-[#94a3b8] pointer-events-none"
                      />
                      <input
                        type="text"
                        placeholder="Filtrar por mensagem, código, subsistema, instância ou rota..."
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                        className="w-full min-h-[36px] pl-8 pr-8 py-1.5 bg-[#0e161d] border border-white/10 rounded-xl text-[11px] text-white placeholder-[#64748b] focus:outline-none focus:border-emerald-500/50"
                      />
                      {searchQuery && (
                        <button
                          type="button"
                          onClick={() => setSearchQuery('')}
                          className="absolute right-2.5 w-6 h-6 flex items-center justify-center rounded-md text-[#94a3b8] hover:text-white cursor-pointer"
                        >
                          <X size={12} />
                        </button>
                      )}
                    </div>

                    <div className="flex items-center gap-0.5 bg-[#0e161d] p-0.5 rounded-xl border border-white/10 shrink-0">
                      <button
                        type="button"
                        onClick={() => setViewMode('grouped')}
                        className={`min-h-[32px] px-2.5 py-1 rounded-lg text-[10px] font-black uppercase transition-all cursor-pointer flex items-center gap-1 ${
                          viewMode === 'grouped'
                            ? 'bg-gradient-to-r from-emerald-500 to-teal-400 text-slate-950'
                            : 'text-[#94a3b8] hover:text-white'
                        }`}
                      >
                        <span>📦 Agrupado</span>
                        <span className="px-1.5 py-0.2 rounded-full text-[9px] bg-black/20">
                          {groupedAndFilteredLogs.length}
                        </span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setViewMode('timeline')}
                        className={`min-h-[32px] px-2.5 py-1 rounded-lg text-[10px] font-black uppercase transition-all cursor-pointer ${
                          viewMode === 'timeline'
                            ? 'bg-gradient-to-r from-emerald-500 to-teal-400 text-slate-950'
                            : 'text-[#94a3b8] hover:text-white'
                        }`}
                      >
                        🕒 Timeline
                      </button>
                    </div>

                    <button
                      type="button"
                      onClick={() => setShowConsoleFilters((prev) => !prev)}
                      className={`sm:hidden min-h-[36px] px-2.5 rounded-xl border text-[10px] font-bold flex items-center gap-1.5 cursor-pointer ${
                        showConsoleFilters ||
                        subsystemFilter !== 'all' ||
                        logFilter !== 'all' ||
                        timeFilter !== 'all'
                          ? 'bg-indigo-500/20 text-indigo-200 border-indigo-400/40'
                          : 'bg-[#0e161d] text-[#94a3b8] border-white/10'
                      }`}
                    >
                      <SlidersHorizontal size={12} />
                      <span>Filtros</span>
                    </button>
                  </div>

                  {/* Row 2: 360° Subsystem Filter Pills (Always scrollable horizontally) */}
                  <div className="flex items-center gap-1.5 overflow-x-auto scrollbar-none pb-0.5">
                    {SUBSYSTEM_FILTER_PILLS.map((pill) => {
                      const isActive = subsystemFilter === pill.id;
                      const count = subsystemCounts[pill.id] || 0;
                      return (
                        <button
                          key={pill.id}
                          type="button"
                          onClick={() => setSubsystemFilter(pill.id)}
                          className={`min-h-[28px] px-2.5 py-1 rounded-lg text-[10px] font-bold border transition-all cursor-pointer whitespace-nowrap flex items-center gap-1.5 shrink-0 ${
                            isActive
                              ? 'bg-emerald-500/20 text-emerald-200 border-emerald-400/60 font-black shadow-sm'
                              : 'bg-[#0e161d] text-[#94a3b8] border-white/10 hover:text-white hover:bg-white/5'
                          }`}
                        >
                          <span>{pill.label}</span>
                          <span
                            className={`px-1.5 rounded-full text-[9px] font-black ${
                              isActive ? 'bg-emerald-400/25 text-emerald-100' : 'bg-white/5 text-slate-400'
                            }`}
                          >
                            {count}
                          </span>
                        </button>
                      );
                    })}
                  </div>

                  {/* Row 3: Level & Temporal Chips */}
                  <div
                    className={`${
                      showConsoleFilters ? 'flex' : 'hidden sm:flex'
                    } items-center justify-between gap-2 flex-wrap`}
                  >
                    <div className="flex items-center gap-1.5 flex-wrap">
                      {[
                        {
                          id: 'all',
                          label: 'Todos Níveis',
                          count: logs.length,
                          activeCls: 'bg-white/15 text-white border-white/30'
                        },
                        {
                          id: 'action',
                          label: '🚨 Ação',
                          count: actionLogsCount,
                          activeCls: 'bg-rose-500/25 text-rose-200 border-rose-400/60'
                        },
                        {
                          id: 'error',
                          label: '🔴 Erros',
                          count: activeErrorLogs.length,
                          activeCls: 'bg-rose-500/20 text-rose-300 border-rose-500/50'
                        },
                        {
                          id: 'warn',
                          label: '🟡 Alertas',
                          count: warnLogsCount,
                          activeCls: 'bg-amber-500/20 text-amber-200 border-amber-500/50'
                        },
                        {
                          id: 'breadcrumbs',
                          label: '📍 Migalhas',
                          count: breadcrumbLogsCount,
                          activeCls: 'bg-cyan-500/20 text-cyan-200 border-cyan-500/50'
                        },
                        {
                          id: 'node',
                          label: '🖥️ Backend',
                          count: nodeLogsCount,
                          activeCls: 'bg-purple-500/20 text-purple-200 border-purple-500/50'
                        }
                      ].map((chip) => {
                        const isActive = logFilter === chip.id;
                        return (
                          <button
                            key={chip.id}
                            type="button"
                            onClick={() => setLogFilter(chip.id as any)}
                            className={`min-h-[26px] px-2 py-0.5 rounded-lg text-[10px] font-bold border transition-all cursor-pointer flex items-center gap-1 ${
                              isActive
                                ? `${chip.activeCls} font-black`
                                : 'bg-[#0e161d] text-[#94a3b8] border-white/10 hover:text-white'
                            }`}
                          >
                            <span>{chip.label}</span>
                            <span className="text-[9px] opacity-80">({chip.count})</span>
                          </button>
                        );
                      })}
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      {isPlatformAdminSession() && (
                        <button
                          type="button"
                          onClick={() => {
                            const nextScope = !consoleGlobalScope;
                            hydratedTodayScopeRef.current = null;
                            clearLogs();
                            setConsoleGlobalScope(nextScope);
                          }}
                          className={`min-h-[24px] px-2.5 py-0.5 rounded-xl text-[10px] font-black border transition-all cursor-pointer ${
                            consoleGlobalScope
                              ? 'bg-amber-500/20 text-amber-200 border-amber-400/50'
                              : 'bg-[#0e161d] text-emerald-300 border-emerald-500/30 hover:bg-emerald-500/10'
                          }`}
                          title={
                            consoleGlobalScope
                              ? 'Mostrando todos os tenants + infraestrutura global. Clique para isolar apenas a empresa atual.'
                              : 'Isolado estritamente na empresa atual. Clique para visão Global + Infraestrutura.'
                          }
                        >
                          {consoleGlobalScope ? '🌐 Global + Infra' : '🏢 Empresa Atual'}
                        </button>
                      )}

                      <div className="flex items-center gap-0.5 bg-[#0e161d] p-0.5 rounded-xl border border-white/10 shrink-0">
                        {[
                          { id: 'all', label: 'Tudo' },
                          { id: '15m', label: '15m' },
                          { id: '1h', label: '1h' },
                          { id: 'today', label: 'Hoje' }
                        ].map((tf) => (
                          <button
                            key={tf.id}
                            type="button"
                            onClick={() => {
                              setTimeFilter(tf.id as any);
                              if (tf.id === 'today') {
                                const scopeKey = `${consoleGlobalScope ? 'global' : tenantInfo?.id || 'default'}`;
                                if (hydratedTodayScopeRef.current !== scopeKey) {
                                  hydratedTodayScopeRef.current = scopeKey;
                                  syncBackendRecentErrors({
                                    tenantId: consoleGlobalScope ? null : tenantInfo?.id,
                                    includeFullRecent: true,
                                    includeGlobal: consoleGlobalScope,
                                    lookbackMinutes: 1440
                                  }).catch(() => {});
                                }
                              }
                            }}
                            className={`min-h-[24px] px-2 py-0.5 rounded-lg text-[10px] font-black uppercase cursor-pointer ${
                              timeFilter === tf.id
                                ? 'bg-indigo-500 text-white'
                                : 'text-[#94a3b8] hover:text-white'
                            }`}
                          >
                            {tf.label}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                </div>

                {isAnalyzingAiLogs && (
                  <div className="bg-gradient-to-r from-purple-950/90 via-indigo-950/90 to-purple-950/90 border-b border-purple-500/35 px-4 py-2.5 flex items-center justify-between gap-3 text-xs text-purple-200 shrink-0">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <BrainCircuit size={15} className="text-purple-300 animate-pulse shrink-0" />
                      <span className="font-bold text-white text-[11px] truncate">
                        {aiAnalysisStep || 'Analisando logs 360° com Gemini...'}
                      </span>
                    </div>
                    <Loader2 size={13} className="animate-spin text-purple-200 shrink-0" />
                  </div>
                )}

                {/* Log Cards List */}
                <div
                  ref={logsScrollRef}
                  className="flex-1 overflow-y-auto p-3.5 sm:p-4 flex flex-col gap-3 custom-scrollbar min-h-0"
                >
                  {groupedAndFilteredLogs.length === 0 ? (
                    <div className="m-auto py-10 px-6 flex flex-col items-center justify-center text-center space-y-4 select-none">
                      <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-emerald-500/10 border border-emerald-500/30 text-[10px] font-bold text-emerald-300">
                        <span className="w-2 h-2 rounded-full bg-emerald-400 animate-ping" />
                        <span>ECOSSISTEMA 360° MONITORADO • 0 ANOMALIAS NOS FILTROS</span>
                      </div>
                      <div className="w-16 h-16 rounded-3xl bg-[#0c141a]/90 border border-emerald-500/40 flex items-center justify-center text-emerald-400 shadow-xl">
                        <Terminal size={28} />
                      </div>
                      <p className="text-xs text-[#94a3b8] max-w-md leading-relaxed font-sans">
                        {searchQuery ||
                        subsystemFilter !== 'all' ||
                        logFilter !== 'all' ||
                        timeFilter !== 'all'
                          ? 'Nenhum evento corresponde aos filtros selecionados.'
                          : 'Monitoramento 360° ativo em segundo plano (Frontend, Fetch/Timeouts, Supabase RLS, Realtime, Baileys XMPP, GastroFood/Pix, Automação IA, PROD-C e ALFA-A).'}
                      </p>
                      {(searchQuery ||
                        subsystemFilter !== 'all' ||
                        logFilter !== 'all' ||
                        timeFilter !== 'all') && (
                        <button
                          type="button"
                          onClick={() => {
                            setSearchQuery('');
                            setSubsystemFilter('all');
                            setLogFilter('all');
                            setTimeFilter('all');
                          }}
                          className="px-4 py-1.5 rounded-xl bg-indigo-500/20 hover:bg-indigo-500/30 text-indigo-200 border border-indigo-400/40 text-[11px] font-bold cursor-pointer"
                        >
                          Limpar Filtros
                        </button>
                      )}
                    </div>
                  ) : (
                    groupedAndFilteredLogs.map((log: any) => {
                      const isErr = log.type === 'error';
                      const isWrn = log.type === 'warn';
                      const isSucc = log.type === 'success';
                      const isInf = log.type === 'info';
                      const isAction = log.requiresAction || log.severity === 'critical';
                      const isExpanded = !!expandedLogs[log.id];
                      const hasExtra = Boolean(log.details || log.count > 1);
                      const subKey = isValidSubsystem(log.subsystem) ? log.subsystem : 'REACT_UI';
                      const subMeta = SUBSYSTEM_META[subKey];
                      const sevLabel =
                        log.severity === 'critical'
                          ? 'CRÍTICO'
                          : log.severity === 'high'
                            ? 'ALTA'
                            : log.severity === 'medium'
                              ? 'MÉDIA'
                              : 'BAIXA';

                      return (
                        <div
                          key={log.id}
                          className={`p-3.5 sm:p-4 rounded-2xl border transition-all flex flex-col gap-2 shadow-lg ${
                            isAction
                              ? 'bg-gradient-to-br from-rose-950/45 via-[#0e151c] to-[#121c24] border-l-4 border-l-rose-500 border-rose-500/45 text-rose-50'
                              : isErr
                                ? 'bg-gradient-to-br from-rose-950/25 via-[#0e151c] to-[#121c24] border-l-4 border-l-rose-500 border-rose-500/30 text-rose-50'
                                : isWrn
                                  ? 'bg-gradient-to-br from-amber-950/20 via-[#0e151c] to-[#121c24] border-l-4 border-l-amber-400 border-amber-500/30 text-amber-50'
                                  : isSucc
                                    ? 'bg-gradient-to-br from-emerald-950/20 via-[#0e151c] to-[#121c24] border-l-4 border-l-emerald-400 border-emerald-500/30 text-emerald-50'
                                    : isInf
                                      ? 'bg-gradient-to-br from-blue-950/20 via-[#0e151c] to-[#121c24] border-l-4 border-l-blue-400 border-blue-500/30 text-blue-50'
                                      : 'bg-[#0f171e] border-white/10 text-[#e2e8f0]'
                          }`}
                        >
                          {/* Card Header: Subsystem + Node + Severity + Occurrences + 1-Click Copy Diagnostic */}
                          <div className="flex justify-between items-start gap-2 flex-wrap">
                            <div className="flex items-center gap-1.5 text-[10px] font-black uppercase tracking-wider min-w-0 flex-wrap flex-1">
                              <span
                                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-lg text-[9px] border font-bold ${subMeta.badgeClass}`}
                              >
                                <span>{subMeta.icon}</span>
                                <span>{subMeta.shortLabel}</span>
                              </span>

                              {log.nodeId && (
                                <span
                                  className={`px-2 py-0.5 rounded-lg text-[9px] font-black border ${
                                    log.nodeId === 'ALFA-A'
                                      ? 'bg-amber-500/20 border-amber-400/50 text-amber-200'
                                      : 'bg-purple-500/20 border-purple-400/40 text-purple-200'
                                  }`}
                                >
                                  🖥️ {log.nodeId}
                                </span>
                              )}

                              {(isErr || isWrn || isAction) && (
                                <span
                                  className={`px-2 py-0.5 rounded-lg text-[9px] font-black border ${
                                    log.severity === 'critical'
                                      ? 'bg-rose-500/30 border-rose-400/60 text-rose-100 animate-pulse'
                                      : isErr
                                        ? 'bg-rose-500/20 border-rose-500/40 text-rose-300'
                                        : 'bg-amber-500/20 border-amber-500/40 text-amber-300'
                                  }`}
                                >
                                  {sevLabel}
                                </span>
                              )}

                              {log.code && (
                                <span className="px-2 py-0.5 rounded-lg text-[9px] bg-white/10 border border-white/15 text-cyan-200 font-mono">
                                  {log.code}
                                </span>
                              )}

                              {log.httpStatus && (
                                <span className="px-1.5 py-0.5 rounded text-[9px] bg-rose-500/15 border border-rose-500/30 text-rose-200">
                                  HTTP {log.httpStatus}
                                </span>
                              )}

                              {log.waPlatform && (
                                <span className="px-1.5 py-0.5 rounded text-[9px] bg-amber-500/15 border border-amber-500/30 text-amber-200">
                                  WA: {log.waPlatform}
                                </span>
                              )}

                              {log.tenantId && (
                                <span
                                  className="text-[9px] bg-white/5 border border-white/10 text-[#94a3b8] px-1.5 py-0.5 rounded"
                                  title={`Tenant ID: ${log.tenantId}`}
                                >
                                  🏢 {log.tenantId.substring(0, 8)}
                                </span>
                              )}

                              {log.instanceId && (
                                <span
                                  className="text-[9px] bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 px-1.5 py-0.5 rounded font-bold"
                                  title={`Instância ID: ${log.instanceId}`}
                                >
                                  📱 {String(log.instanceId).slice(0, 8)}
                                </span>
                              )}

                              {log.count > 1 && (
                                <span className="px-2 py-0.5 rounded-full text-[9px] font-black bg-gradient-to-r from-amber-500/30 to-orange-500/30 text-amber-200 border border-amber-400/60">
                                  x{log.count}
                                </span>
                              )}
                            </div>

                            <div className="flex items-center gap-1.5 shrink-0">
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  const dbId =
                                    log.details?.dbLogId ||
                                    (log.details?.source === 'system_logs' ? log.details?.id : null);
                                  removeLog(log.id, log.fingerprint);
                                  if (dbId) {
                                    acknowledgeBackendLogs({
                                      tenantId: log.tenantId || tenantInfo?.id || null,
                                      ids: [String(dbId)],
                                      clearAllForScope: false,
                                      includeGlobal: consoleGlobalScope
                                    }).catch(() => {});
                                  }
                                  showToastFeedback('Evento arquivado como resolvido!');
                                }}
                                className="min-h-[28px] px-2 py-1 rounded-lg bg-white/5 hover:bg-emerald-500/20 border border-white/10 hover:border-emerald-500/35 text-[10px] font-bold text-slate-300 hover:text-emerald-200 flex items-center gap-1 cursor-pointer active:scale-95"
                                title="Marcar este evento como resolvido e arquivá-lo no banco"
                              >
                                <CheckCircle2 size={11} />
                                <span className="hidden sm:inline">Arquivar</span>
                              </button>

                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleCopySingleDiagnostic(log);
                                }}
                                className="min-h-[28px] px-2 py-1 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/30 border border-emerald-500/35 text-[10px] font-bold text-emerald-200 flex items-center gap-1 cursor-pointer active:scale-95"
                                title="Copiar Diagnóstico completo deste evento (1 clique)"
                              >
                                <Copy size={11} />
                                <span>📋 Copiar Diagnóstico</span>
                              </button>

                              <span className="text-[10px] font-bold text-[#94a3b8] bg-white/5 px-2 py-1 rounded-lg border border-white/10">
                                {new Date(log.latestTimestamp).toLocaleTimeString('pt-BR', {
                                  hour12: false
                                })}
                              </span>

                              {hasExtra && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setExpandedLogs((prev) => ({
                                      ...prev,
                                      [log.id]: !prev[log.id]
                                    }))
                                  }
                                  className="min-w-[30px] min-h-[28px] flex items-center justify-center text-[#94a3b8] hover:text-white rounded-lg bg-white/5 hover:bg-white/10 border border-white/10 cursor-pointer"
                                >
                                  {isExpanded ? (
                                    <ChevronUp size={14} />
                                  ) : (
                                    <ChevronDown size={14} />
                                  )}
                                </button>
                              )}
                            </div>
                          </div>

                          {/* Primary Message */}
                          <p className="break-words whitespace-pre-wrap leading-relaxed font-semibold text-xs text-[#f8fafc] select-text">
                            {log.message}
                          </p>

                          {/* Expanded Details & Occurrence Timestamps */}
                          {isExpanded && hasExtra && (
                            <div className="flex flex-col gap-2 mt-1 pt-2 border-t border-white/10">
                              {log.count > 1 && (
                                <div className="p-2 bg-[#060b0f] border border-white/10 rounded-xl text-[10px] text-amber-200 flex items-center justify-between flex-wrap gap-2">
                                  <span>
                                    ⏱️ <strong>Primeira:</strong>{' '}
                                    {new Date(log.firstTimestamp).toLocaleTimeString('pt-BR')}{' '}
                                    &bull; <strong>Última:</strong>{' '}
                                    {new Date(log.latestTimestamp).toLocaleTimeString('pt-BR')}
                                  </span>
                                  <span className="text-[9px] uppercase font-bold bg-white/5 px-2 py-0.5 rounded">
                                    Deduplicado (x{log.count})
                                  </span>
                                </div>
                              )}
                              {log.details && (
                                <pre className="p-3 bg-[#03070b] border border-white/10 rounded-xl text-[10px] text-cyan-300 overflow-x-auto max-h-[240px] custom-scrollbar leading-relaxed select-all">
                                  {typeof log.details === 'object'
                                    ? JSON.stringify(log.details, null, 2)
                                    : String(log.details)}
                                </pre>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })
                  )}
                  <div ref={bottomRef} />
                </div>
              </div>
            ))}
        </div>
      </div>

      {/* Modal 1: Multimedia Input before AI Diagnosis */}
      <DevLoggerModalShell
        isOpen={showAiMediaPromptModal}
        onClose={() => {
          stopAudioRecording();
          setShowAiMediaPromptModal(false);
        }}
        title="Diagnosticar com I.A & Preparar Card CRM"
        badge="Gemini Vision"
        subtitle={
          <>
            Os logs permanecem intactos até você revisar e confirmar a criação do card em{' '}
            <strong className="text-emerald-400">Em Análise</strong>
          </>
        }
        icon={<Sparkles size={20} className="text-amber-300" />}
        accent="purple"
        headerExtra={
          <div className="grid grid-cols-2 sm:inline-flex items-center gap-1.5 bg-[#060a0e] p-1 rounded-2xl border border-white/10 w-full sm:w-auto">
            <button
              type="button"
              onClick={() => setAiPromptTab('enriched')}
              className={`min-h-[38px] px-3 py-1.5 rounded-xl text-[11px] font-bold font-mono transition-all flex items-center justify-center gap-1.5 cursor-pointer ${
                aiPromptTab === 'enriched'
                  ? 'bg-purple-500/25 border border-purple-400/50 text-purple-100'
                  : 'text-[#94a3b8] hover:text-white border border-transparent'
              }`}
            >
              <Paperclip size={13} />
              <span>Observações & Mídia</span>
            </button>
            <button
              type="button"
              onClick={() => setAiPromptTab('quick')}
              className={`min-h-[38px] px-3 py-1.5 rounded-xl text-[11px] font-bold font-mono transition-all flex items-center justify-center gap-1.5 cursor-pointer ${
                aiPromptTab === 'quick'
                  ? 'bg-indigo-500/25 border border-indigo-400/50 text-indigo-100'
                  : 'text-[#94a3b8] hover:text-white border border-transparent'
              }`}
            >
              <Zap size={13} className="text-amber-300" />
              <span>Diagnóstico Rápido</span>
            </button>
          </div>
        }
        footer={
          <div className="flex flex-col-reverse sm:flex-row sm:items-center justify-between gap-2.5 w-full">
            <button
              type="button"
              onClick={() => {
                stopAudioRecording();
                setShowAiMediaPromptModal(false);
              }}
              className="min-h-[42px] bg-white/5 hover:bg-white/10 border border-white/10 text-[#94a3b8] hover:text-white px-4 py-2 rounded-xl text-xs font-bold cursor-pointer"
            >
              Cancelar
            </button>
            <button
              type="button"
              onClick={() =>
                handlePrepareAiKanbanDraft({
                  userNotes: userPromptNotes,
                  images: attachedImagesList,
                  audio: attachedAudioItem
                })
              }
              disabled={isAnalyzingAiLogs}
              className="min-h-[42px] bg-gradient-to-r from-purple-600 via-indigo-600 to-pink-600 hover:from-purple-500 hover:to-pink-500 text-white font-black px-5 py-2 rounded-xl text-xs flex items-center justify-center gap-2 shadow-lg cursor-pointer disabled:opacity-50"
            >
              {isAnalyzingAiLogs ? (
                <Loader2 size={14} className="animate-spin" />
              ) : (
                <Sparkles size={14} className="text-amber-300" />
              )}
              <span>Gerar Diagnóstico & Revisar Card</span>
            </button>
          </div>
        }
      >
        <div className="space-y-4 font-mono text-xs">
          {aiPromptTab === 'quick' ? (
            <div className="bg-[#0e161d] border border-white/10 rounded-2xl p-5 space-y-3 text-center">
              <h4 className="text-sm font-black text-white">Diagnóstico 360° com Revisão Prévia</h4>
              <p className="text-xs text-[#94a3b8] leading-relaxed font-sans">
                A IA analisará os {logs.length} eventos capturados (Frontend + PROD-C + ALFA-A) e
                mostrará o plano técnico completo antes de publicar o card ou limpar seus logs.
              </p>
            </div>
          ) : (
            <div className="space-y-4">
              <div className="bg-[#0e161d] border border-white/10 rounded-2xl p-3.5 space-y-2">
                <span className="text-[10px] text-[#94a3b8] uppercase font-bold flex items-center gap-1.5">
                  <FileCode size={12} className="text-purple-400" /> Observações do Desenvolvedor
                </span>
                <textarea
                  value={userPromptNotes}
                  onChange={(e) => setUserPromptNotes(e.target.value)}
                  placeholder="Descreva o que estava testando quando o problema ocorreu..."
                  rows={3}
                  className="w-full bg-[#070c10] border border-white/10 rounded-xl p-3 text-xs text-slate-100 placeholder-[#64748b] focus:outline-none focus:border-purple-500/60 resize-none font-sans"
                />
              </div>

              <div className="bg-[#0e161d] border border-white/10 rounded-2xl p-3.5 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-[10px] text-[#94a3b8] uppercase font-bold flex items-center gap-1.5">
                    <ImageIcon size={12} className="text-cyan-400" /> Prints Anexados (
                    {attachedImagesList.length})
                  </span>
                  <label className="min-h-[32px] bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-500/35 text-cyan-200 px-3 py-1 rounded-xl text-[10px] font-bold cursor-pointer flex items-center gap-1">
                    <Plus size={12} /> Adicionar Print
                    <input
                      type="file"
                      accept="image/*"
                      multiple
                      onChange={(e) => handleImageFilesSelected(e.target.files)}
                      className="hidden"
                    />
                  </label>
                </div>

                {attachedImagesList.length === 0 ? (
                  <label className="border border-dashed border-white/15 rounded-xl p-4 flex flex-col items-center justify-center text-center cursor-pointer bg-[#070c10]/60">
                    <UploadCloud size={22} className="text-cyan-400/80 mb-1" />
                    <span className="text-xs text-slate-200 font-bold font-sans">
                      Selecionar imagens ou prints
                    </span>
                    <input
                      type="file"
                      accept="image/*"
                      multiple
                      onChange={(e) => handleImageFilesSelected(e.target.files)}
                      className="hidden"
                    />
                  </label>
                ) : (
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                    {attachedImagesList.map((img) => (
                      <div
                        key={img.id}
                        className="relative bg-[#070c10] border border-white/10 rounded-xl p-1.5"
                      >
                        <img
                          src={img.dataUrl}
                          alt={img.name}
                          className="w-full h-20 object-cover rounded-lg"
                        />
                        <div className="mt-1 flex items-center justify-between text-[10px] text-[#94a3b8] px-1">
                          <span className="truncate">{img.name}</span>
                          <button
                            type="button"
                            onClick={() =>
                              setAttachedImagesList((prev) => prev.filter((x) => x.id !== img.id))
                            }
                            className="p-1 text-rose-400 hover:bg-rose-500/20 rounded cursor-pointer"
                          >
                            <Trash2 size={11} />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="bg-[#0e161d] border border-white/10 rounded-2xl p-3.5 space-y-2.5">
                <span className="text-[10px] text-[#94a3b8] uppercase font-bold flex items-center gap-1.5">
                  <Volume2 size={12} className="text-emerald-400" /> Áudio / Voz
                </span>
                {isRecordingAudio ? (
                  <div className="bg-rose-950/35 border border-rose-500/45 rounded-xl p-3 flex items-center justify-between gap-3">
                    <span className="text-rose-200 text-xs font-bold">
                      Gravando... 00:
                      {recordingSeconds < 10 ? `0${recordingSeconds}` : recordingSeconds}
                    </span>
                    <button
                      type="button"
                      onClick={stopAudioRecording}
                      className="bg-rose-600 hover:bg-rose-500 text-white font-bold px-3 py-1.5 rounded-xl text-xs flex items-center gap-1.5 cursor-pointer"
                    >
                      <Square size={11} /> Parar
                    </button>
                  </div>
                ) : attachedAudioItem ? (
                  <div className="bg-[#070c10] border border-emerald-500/35 rounded-xl p-3 flex items-center justify-between gap-3">
                    <audio src={attachedAudioItem.url} controls className="h-8 flex-1" />
                    <button
                      type="button"
                      onClick={() => {
                        if (attachedAudioItem?.url) URL.revokeObjectURL(attachedAudioItem.url);
                        setAttachedAudioItem(null);
                      }}
                      className="p-2 text-rose-300 bg-rose-500/15 rounded-xl cursor-pointer"
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                ) : (
                  <div className="flex flex-col sm:flex-row gap-2">
                    <button
                      type="button"
                      onClick={startAudioRecording}
                      className="min-h-[40px] flex-1 bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/35 text-emerald-200 py-2 px-3 rounded-xl text-xs font-bold flex items-center justify-center gap-2 cursor-pointer"
                    >
                      <Mic size={14} /> Gravar Microfone
                    </button>
                    <label className="min-h-[40px] bg-white/5 hover:bg-white/10 border border-white/10 text-slate-200 py-2 px-4 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer">
                      <Paperclip size={13} /> Anexar Áudio
                      <input
                        type="file"
                        accept="audio/*"
                        onChange={(e) => handleAudioFileSelected(e.target.files)}
                        className="hidden"
                      />
                    </label>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </DevLoggerModalShell>

      {/* Modal 2: Safe Kanban Card Review & Explicit Confirmation (Logs NEVER wiped before confirmation!) */}
      <DevLoggerModalShell
        isOpen={Boolean(pendingKanbanDraft)}
        onClose={() => setPendingKanbanDraft(null)}
        title="Revisar & Confirmar Card no CRM Kanban"
        badge="Revisão Prévia"
        subtitle={
          pendingKanbanDraft && (
            <>
              Quadro: <strong className="text-white">{pendingKanbanDraft.boardName}</strong> &bull;
              Coluna: <strong className="text-emerald-400">Em Análise</strong>
            </>
          )
        }
        icon={<Sparkles size={20} className="text-amber-300" />}
        accent="purple"
        footer={
          pendingKanbanDraft && (
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 w-full">
              <div className="flex items-center gap-3 flex-wrap">
                <button
                  type="button"
                  onClick={() => {
                    const plan = pendingKanbanDraft.aiPlan;
                    navigator.clipboard.writeText(
                      `# ${plan.title}\n\n**Resumo:**\n${plan.summary}\n\n${plan.technical_plan}`
                    );
                    showToastFeedback('Plano técnico copiado!');
                  }}
                  className="min-h-[40px] bg-white/5 hover:bg-white/10 border border-white/15 text-[#e2e8f0] px-3.5 py-2 rounded-xl text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                >
                  <Copy size={13} /> Copiar Plano
                </button>

                <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={clearLogsOnCardConfirm}
                    onChange={(e) => setClearLogsOnCardConfirm(e.target.checked)}
                    className="w-4 h-4 rounded accent-emerald-500"
                  />
                  <span>Arquivar/limpar logs após confirmar</span>
                </label>
              </div>

              <div className="flex items-center gap-2 justify-end">
                <button
                  type="button"
                  onClick={() => setPendingKanbanDraft(null)}
                  disabled={isPublishingKanbanCard}
                  className="min-h-[42px] bg-white/5 hover:bg-white/10 border border-white/10 text-[#94a3b8] hover:text-white px-4 py-2 rounded-xl text-xs font-bold cursor-pointer"
                >
                  Cancelar (Manter Logs)
                </button>

                <button
                  type="button"
                  onClick={handleConfirmPublishKanbanCard}
                  disabled={isPublishingKanbanCard}
                  className="min-h-[42px] bg-gradient-to-r from-purple-600 via-indigo-600 to-pink-600 hover:from-purple-500 hover:to-pink-500 text-white font-black px-5 py-2 rounded-xl text-xs flex items-center gap-2 shadow-lg cursor-pointer disabled:opacity-50"
                >
                  {isPublishingKanbanCard ? (
                    <Loader2 size={14} className="animate-spin" />
                  ) : (
                    <Sparkles size={14} className="text-amber-300" />
                  )}
                  <span>
                    {isPublishingKanbanCard
                      ? 'Publicando Card...'
                      : '✨ Confirmar & Criar Card no CRM'}
                  </span>
                </button>
              </div>
            </div>
          )
        }
      >
        {pendingKanbanDraft && (
          <div className="space-y-4 font-mono text-xs">
            <div className="bg-[#0e161d] border border-white/10 rounded-2xl p-3.5 space-y-2">
              <span className="text-[10px] text-[#94a3b8] uppercase font-bold block">
                Título Proposto pela IA
              </span>
              <h4 className="text-sm sm:text-base font-bold text-white leading-snug">
                {pendingKanbanDraft.aiPlan.title}
              </h4>
              <div className="flex items-center gap-1.5 flex-wrap pt-1">
                {(pendingKanbanDraft.aiPlan.tags || []).map((tag: string, idx: number) => (
                  <span
                    key={idx}
                    className="bg-white/5 text-[#e2e8f0] border border-white/10 px-2 py-0.5 rounded-lg text-[9px] font-bold"
                  >
                    #{tag}
                  </span>
                ))}
              </div>
            </div>

            <div className="bg-gradient-to-r from-purple-950/35 via-[#121c24] to-[#0e161d] border border-purple-500/35 rounded-2xl p-4 space-y-1.5">
              <div className="flex items-center gap-1.5 text-purple-300 font-bold text-[11px]">
                <BrainCircuit size={14} /> Resumo Diagnóstico
              </div>
              <p className="text-xs text-purple-100/95 leading-relaxed font-sans">
                {pendingKanbanDraft.aiPlan.summary}
              </p>
            </div>

            <div className="space-y-1.5">
              <span className="text-[10px] text-[#94a3b8] uppercase font-bold flex items-center gap-1">
                <FileCode size={13} /> Plano Técnico & Causa Raiz
              </span>
              <pre className="p-4 bg-[#050a0e] border border-white/10 rounded-2xl text-[11px] text-cyan-200 overflow-x-auto max-h-[260px] custom-scrollbar leading-relaxed whitespace-pre-wrap select-all">
                {pendingKanbanDraft.aiPlan.technical_plan}
              </pre>
            </div>
          </div>
        )}
      </DevLoggerModalShell>

      <DevLoggerMetaModals
        serverMeta={serverMeta}
        engineUrl={engineUrl}
        showBaileysModal={showBaileysModal}
        onCloseBaileysModal={() => setShowBaileysModal(false)}
        showChangelog={showChangelog}
        onCloseChangelog={() => setShowChangelog(false)}
        showEndpoints={showEndpoints}
        onCloseEndpoints={() => setShowEndpoints(false)}
        onCopyText={(text, label) => {
          navigator.clipboard.writeText(text);
          showToastFeedback(label);
        }}
      />

      {copyFeedback && (
        <div className="fixed bottom-5 sm:bottom-7 left-1/2 -translate-x-1/2 z-[100020] bg-gradient-to-r from-emerald-500 to-teal-400 text-slate-950 font-black text-xs px-4 py-2.5 rounded-2xl shadow-[0_12px_35px_rgba(16,185,129,0.45)] border border-emerald-200/70 animate-in fade-in slide-in-from-bottom-3 font-mono flex items-center gap-2 pointer-events-none">
          <CheckCircle2 size={15} className="shrink-0 stroke-[2.5]" />
          <span>{copyFeedback}</span>
        </div>
      )}

      {publishedCardId && !isVisible && (
        <span className="sr-only" data-published-card-id={publishedCardId} />
      )}

      <ServerLogsTerminal isOpen={showServerLogs} onClose={() => setShowServerLogs(false)} />
    </>
  );
}
