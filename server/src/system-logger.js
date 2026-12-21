import express from 'express';
import { supabase as defaultSupabase } from './supabase.js';
import {
  SUBSYSTEMS,
  isSignalSessionDumpFastPath,
  isExternalClientPollingFault,
  shouldSuppressLogNoise,
  inferSubsystem,
  inferErrorCode,
  sanitizeTelemetryDetails
} from './telemetry/noisePolicy.js';
import { verifyTenantOrAdminRequest } from './api-gateway/auth-guard.js';

const MAX_LOGS = 200;
const MAX_ERRORS = 120;
const MAX_GASTROFOOD_LOGS = 100;
export const RECENT_LOG_DEDUP_MS = 15000;

export const logBuffer = [];
export const errorBuffer = [];
const gastrofoodBuffer = [];
const recentPersistedLogCache = new Map();
const recentErrorFingerprintMap = new Map();

let clients = [];

const APP_ENV = (process.env.APP_ENV || 'production').toUpperCase();
const APP_NODE = process.env.APP_NODE || (APP_ENV === 'ALPHA' ? 'ALFA-A' : 'PROD-C');
const ORIGINAL_SUPABASE_FROM = defaultSupabase?.from;
const IS_NODE_TEST_RUNNER =
  Boolean(process.env.NODE_TEST_CONTEXT) ||
  (Array.isArray(process.execArgv) && process.execArgv.includes('--test'));

const rawConsole = {
  log: console.log.bind(console),
  info: console.info.bind(console),
  warn: console.warn.bind(console),
  error: console.error.bind(console)
};

function broadcast(logEntry) {
  const entryTenant = logEntry?.tenantId || logEntry?.tenant_id || logEntry?.company_id || null;
  for (const client of clients) {
    if (client.tenantId && entryTenant && entryTenant !== client.tenantId) {
      continue;
    }
    try {
      client.res.write(`data: ${JSON.stringify(logEntry)}\n\n`);
    } catch (_) {}
  }
}

function normalizeMessageForFingerprint(msg = '') {
  return String(msg || '')
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '<UUID>')
    .replace(/\b\d{10,15}\b/g, '<NUM>')
    .slice(0, 180);
}

function extractContextIdsFromText(text = '') {
  const str = String(text || '');
  const tenantMatch =
    str.match(/tenantId[:\s="']+([a-f0-9-]{36})/i) ||
    str.match(/tenant[:\s="']+([a-f0-9-]{36})/i) ||
    str.match(/company[:\s="']+([a-f0-9-]{36})/i);
  const instanceMatch =
    str.match(/instanceId[:\s="']+([a-zA-Z0-9_-]{4,64})/i) ||
    str.match(/instância\s+([a-zA-Z0-9_-]{4,64})(?:\s+presa|\s+desconectada|\s+offline|:|\.|,|$)/i) ||
    str.match(/instance[:\s="']+([a-zA-Z0-9_-]{4,64})/i);
  const convMatch =
    str.match(/conversationId[:\s="']+([a-f0-9-]{36})/i) ||
    str.match(/convId[:\s="']+([a-f0-9-]{36})/i);

  return {
    tenantId: tenantMatch ? tenantMatch[1] : null,
    instanceId: instanceMatch ? instanceMatch[1].trim() : null,
    conversationId: convMatch ? convMatch[1] : null
  };
}

let isPersistingInternal = false;

/**
 * Persiste erros e avisos acionáveis de forma não-bloqueante no Supabase (`system_logs`)
 * com deduplicação por fingerprint em janela de 15s.
 */
export async function persistSystemLog({
  type = 'Backend Error',
  message,
  level = 'error',
  payload = null,
  company_id = null,
  tenant_id = null,
  supabaseClient = defaultSupabase
} = {}) {
  try {
    if (!supabaseClient || isPersistingInternal) return;
    // Evita que suítes `node --test` sem mock gravem erros simulados no banco real
    if (
      IS_NODE_TEST_RUNNER &&
      supabaseClient === defaultSupabase &&
      defaultSupabase?.from === ORIGINAL_SUPABASE_FROM
    ) {
      return;
    }

    const msgStr = typeof message === 'string' ? message : JSON.stringify(message ?? '');
    if (!msgStr) return;

    // Previne apenas auto-recursão da própria tabela `system_logs` (NUNCA bloquear erros reais do Supabase/PostgREST!)
    const lowerMsg = msgStr.toLowerCase();
    if (lowerMsg.includes('system_logs')) {
      return;
    }

    const subsystem = payload?.subsystem || inferSubsystem(msgStr);
    const code = payload?.code || inferErrorCode(msgStr);
    const effectiveTenant = tenant_id || company_id || payload?.tenantId || null;

    const normalizedKey = `${level}:${subsystem}:${code || ''}:${effectiveTenant || ''}:${normalizeMessageForFingerprint(msgStr)}`;
    const now = Date.now();
    const prevEntry = recentPersistedLogCache.get(normalizedKey);
    if (prevEntry && now - prevEntry.ts < RECENT_LOG_DEDUP_MS) {
      prevEntry.count += 1;
      return;
    }
    recentPersistedLogCache.set(normalizedKey, { ts: now, count: 1 });
    if (recentPersistedLogCache.size > 500) {
      for (const [k, entry] of recentPersistedLogCache.entries()) {
        if (now - entry.ts > RECENT_LOG_DEDUP_MS * 2) {
          recentPersistedLogCache.delete(k);
        }
      }
    }

    const logPayload = {
      ...(payload && typeof payload === 'object' ? sanitizeTelemetryDetails(payload) : {}),
      subsystem,
      ...(code ? { code } : {}),
      environment: payload?.environment || APP_ENV,
      node: payload?.node || payload?.nodeId || APP_NODE
    };

    isPersistingInternal = true;
    Promise.resolve(
      supabaseClient.from('system_logs').insert([
        {
          type: type || (level === 'warn' ? 'Backend Warning' : 'Backend Error'),
          message: msgStr,
          level: level || 'error',
          payload: logPayload,
          company_id: effectiveTenant,
          tenant_id: effectiveTenant,
          created_at: new Date().toISOString()
        }
      ])
    )
      .catch(() => {})
      .finally(() => {
        isPersistingInternal = false;
      });
  } catch (_) {
    isPersistingInternal = false;
  }
}

/**
 * Registra um evento estruturado 360° em `logBuffer`, `errorBuffer` (com dedup 15s + contador `count`),
 * SSE em tempo real e `system_logs`.
 */
export function recordStructuredSystemEvent({
  level = 'error',
  subsystem = '',
  code = null,
  message = '',
  tenantId = null,
  instanceId = null,
  conversationId = null,
  traceId = null,
  httpStatus = null,
  details = null,
  requiresAction = null,
  source = 'backend',
  emitToConsole = false,
  supabaseClient = defaultSupabase
} = {}) {
  const rawMessage = typeof message === 'string' ? message : JSON.stringify(message ?? '');
  if (!rawMessage) return null;

  if (
    shouldSuppressLogNoise({
      level,
      message: rawMessage,
      code,
      subsystem
    })
  ) {
    if (emitToConsole) {
      const fn = rawConsole[level] || rawConsole.log;
      fn(rawMessage);
    }
    return null;
  }

  const now = Date.now();
  const nowIso = new Date(now).toISOString();
  const extracted = extractContextIdsFromText(rawMessage);
  const resolvedTenantId = tenantId || extracted.tenantId || null;
  const resolvedInstanceId = instanceId || extracted.instanceId || null;
  const resolvedConversationId = conversationId || extracted.conversationId || null;
  const resolvedSubsystem = inferSubsystem(rawMessage, subsystem);
  const resolvedCode = inferErrorCode(rawMessage, code);
  const sanitizedDetails = details ? sanitizeTelemetryDetails(details) : null;

  const formattedMessage = rawMessage.startsWith('[')
    ? rawMessage
    : `[${APP_ENV}][${APP_NODE}][${resolvedSubsystem}] ${rawMessage}`;

  const lowerText = formattedMessage.toLowerCase();
  const isTimeout =
    lowerText.includes('timeout') ||
    lowerText.includes('3 minutos') ||
    (resolvedCode && String(resolvedCode).includes('TIMEOUT'));
  const computedRequiresAction =
    requiresAction !== null
      ? Boolean(requiresAction)
      : Boolean(
          isTimeout ||
            lowerText.includes('watchdog') ||
            lowerText.includes("presa em status 'connecting'") ||
            lowerText.includes('gateway http lento ou inacessível') ||
            lowerText.includes('ação requerida') ||
            lowerText.includes('requires_action') ||
            resolvedCode === 'WABIZ_FORBIDDEN_NON_BUSINESS' ||
            resolvedCode === 'GEMINI_API_KEY_INVALID'
        );

  const entryId = `${now}-${Math.random().toString(36).slice(2, 7)}`;
  const entry = {
    type: 'log',
    id: entryId,
    timestamp: nowIso,
    firstSeen: nowIso,
    lastSeen: nowIso,
    level,
    subsystem: resolvedSubsystem,
    code: resolvedCode,
    message: formattedMessage,
    tenantId: resolvedTenantId,
    tenant_id: resolvedTenantId,
    company_id: resolvedTenantId,
    instanceId: resolvedInstanceId,
    instance_id: resolvedInstanceId,
    conversationId: resolvedConversationId,
    conversation_id: resolvedConversationId,
    nodeId: APP_NODE,
    environment: APP_ENV,
    traceId: traceId || null,
    httpStatus: httpStatus ?? null,
    requiresAction: computedRequiresAction,
    requires_action: computedRequiresAction,
    source,
    details: sanitizedDetails,
    count: 1,
    occurrences: 1
  };

  logBuffer.push(entry);
  if (logBuffer.length > MAX_LOGS) {
    logBuffer.shift();
  }

  let broadcastEntry = entry;

  if ((level === 'error' || level === 'warn') && !isExternalClientPollingFault(formattedMessage)) {
    const fingerprint = `${level}:${resolvedSubsystem}:${resolvedCode || ''}:${resolvedTenantId || ''}:${resolvedInstanceId || ''}:${normalizeMessageForFingerprint(rawMessage)}`;
    const existing = recentErrorFingerprintMap.get(fingerprint);

    if (existing && now - existing.lastSeenMs < RECENT_LOG_DEDUP_MS && errorBuffer.includes(existing.entry)) {
      existing.entry.count = (existing.entry.count || 1) + 1;
      existing.entry.occurrences = existing.entry.count;
      existing.entry.timestamp = nowIso;
      existing.entry.lastSeen = nowIso;
      if (sanitizedDetails) {
        existing.entry.details = sanitizedDetails;
      }
      existing.lastSeenMs = now;
      broadcastEntry = existing.entry;
    } else {
      errorBuffer.push(entry);
      if (errorBuffer.length > MAX_ERRORS) {
        errorBuffer.shift();
      }
      recentErrorFingerprintMap.set(fingerprint, { entry, lastSeenMs: now });
      if (recentErrorFingerprintMap.size > 400) {
        for (const [fpKey, fpVal] of recentErrorFingerprintMap.entries()) {
          if (now - fpVal.lastSeenMs > RECENT_LOG_DEDUP_MS * 2) {
            recentErrorFingerprintMap.delete(fpKey);
          }
        }
      }
    }

    persistSystemLog({
      type: computedRequiresAction
        ? 'Action Required Error'
        : level === 'warn'
        ? 'Backend Warning'
        : 'Backend Error',
      message: formattedMessage,
      level,
      company_id: resolvedTenantId,
      tenant_id: resolvedTenantId,
      supabaseClient,
      payload: {
        subsystem: resolvedSubsystem,
        code: resolvedCode,
        environment: APP_ENV,
        node: APP_NODE,
        nodeId: APP_NODE,
        tenantId: resolvedTenantId,
        instanceId: resolvedInstanceId,
        instance_id: resolvedInstanceId,
        conversationId: resolvedConversationId,
        traceId: traceId || null,
        httpStatus: httpStatus ?? null,
        requiresAction: computedRequiresAction,
        requires_action: computedRequiresAction,
        is_timeout: isTimeout,
        count: broadcastEntry.count || 1,
        occurrences: broadcastEntry.occurrences || broadcastEntry.count || 1,
        details: sanitizedDetails
      }
    });
  }

  broadcast(broadcastEntry);

  if (emitToConsole) {
    const fn =
      level === 'error'
        ? rawConsole.error
        : level === 'warn'
        ? rawConsole.warn
        : level === 'info'
        ? rawConsole.info
        : rawConsole.log;
    fn(formattedMessage);
  }

  return broadcastEntry;
}

function interceptConsole() {
  function capture(level, originalFn, args) {
    const firstArg = args && args.length > 0 && typeof args[0] === 'string' ? args[0] : '';
    if (isSignalSessionDumpFastPath(firstArg)) {
      return;
    }

    let text = '';
    try {
      text = args
        .map((a) => {
          if (a instanceof Error) return a.stack || a.message;
          if (typeof a === 'object' && a !== null) {
            if (Buffer.isBuffer(a)) return `<Buffer ${a.length} bytes>`;
            try {
              const str = JSON.stringify(a);
              return str.length > 2500 ? `${str.substring(0, 2500)}... [truncated]` : str;
            } catch (_) {
              return '[Unserializable Object]';
            }
          }
          return String(a);
        })
        .join(' ');
    } catch (_) {
      text = '[Non-serializable Object]';
    }

    if (shouldSuppressLogNoise({ level, message: text })) {
      originalFn(...args);
      return;
    }

    const formattedText = text.startsWith('[') ? text : `[${APP_ENV}][${APP_NODE}] ${text}`;

    if (formattedText.includes('[Gastrofood API]')) {
      const ts = new Date().toISOString();
      try {
        const prefix = '[Gastrofood API]';
        const jsonStr = formattedText.substring(formattedText.indexOf(prefix) + prefix.length).trim();
        const parsed = JSON.parse(jsonStr);
        gastrofoodBuffer.push({
          id: parsed.id || Math.random().toString(36).substring(2, 9),
          timestamp: ts,
          ...parsed
        });
      } catch (_) {
        const isErrorMsg =
          formattedText.includes('"direction":"error"') ||
          formattedText.includes('FAILED') ||
          formattedText.includes(' 500 ') ||
          formattedText.includes(' 400 ');
        gastrofoodBuffer.push({
          id: Math.random().toString(36).substring(2, 9),
          timestamp: ts,
          type: 'gastrofood_api',
          direction: isErrorMsg ? 'error' : 'info',
          action: 'Gastrofood Call',
          error: formattedText
        });
      }
      if (gastrofoodBuffer.length > MAX_GASTROFOOD_LOGS) {
        gastrofoodBuffer.shift();
      }
    }

    const errorObj = args.find((a) => a instanceof Error);
    recordStructuredSystemEvent({
      level,
      message: formattedText,
      details: errorObj ? { stack_trace: errorObj.stack, errorName: errorObj.name } : null,
      emitToConsole: false
    });

    originalFn(...args);
  }

  console.log = (...args) => capture('log', rawConsole.log, args);
  console.info = (...args) => capture('info', rawConsole.info, args);
  console.warn = (...args) => capture('warn', rawConsole.warn, args);
  console.error = (...args) => capture('error', rawConsole.error, args);
}

export function addLog(level, message) {
  const msgStr = typeof message === 'string' ? message : JSON.stringify(message ?? '');
  if (shouldSuppressLogNoise({ level, message: msgStr })) {
    return null;
  }
  return recordStructuredSystemEvent({
    level,
    message: msgStr,
    emitToConsole: false
  });
}

export function resetSystemLoggerForTests() {
  logBuffer.length = 0;
  errorBuffer.length = 0;
  gastrofoodBuffer.length = 0;
  recentPersistedLogCache.clear();
  recentErrorFingerprintMap.clear();
}

interceptConsole();

function normalizeCanonicalNodeId(rawNode = '', rawUrl = '', rawMessage = '') {
  const n = String(rawNode || '').trim();
  if (n === 'PROD-C' || n === 'production-worker') return 'PROD-C';
  if (n === 'ALFA-A' || n === 'alpha-worker') return 'ALFA-A';
  if (n) return n;

  const u = String(rawUrl || '');
  if (u.includes('wh1ss8sy848ufj6zh8t492y7') || u.includes('api-alpha')) return 'ALFA-A';
  if (u.includes('owckk0k8w8soo40w40owc4ss')) return 'PROD-C';

  const m = String(rawMessage || '');
  if (m.includes('[ALFA-A]') || m.includes('[ALPHA]')) return 'ALFA-A';
  if (m.includes('[PROD-C]') || m.includes('[PRODUCTION]')) return 'PROD-C';

  return null;
}

export function formatDbSystemLogRow(row = {}) {
  const payload = row.payload && typeof row.payload === 'object' ? row.payload : {};
  const nestedDetails =
    payload.details && typeof payload.details === 'object' && !Array.isArray(payload.details)
      ? payload.details
      : null;

  const rawTenant =
    row.tenant_id ||
    row.company_id ||
    payload.tenantId ||
    payload.tenant_id ||
    payload.company_id ||
    null;
  const tenantId =
    rawTenant && rawTenant !== '00000000-0000-0000-0000-000000000000' ? rawTenant : null;

  const instanceId =
    payload.instanceId ||
    payload.instance_id ||
    nestedDetails?.instanceId ||
    nestedDetails?.instance_id ||
    null;
  const conversationId =
    payload.conversationId ||
    payload.conversation_id ||
    nestedDetails?.conversationId ||
    null;

  const msgStr = String(row.message || '');
  const endpoint =
    payload.endpoint ||
    payload.url ||
    nestedDetails?.url ||
    nestedDetails?.endpoint ||
    null;
  const method =
    payload.method ||
    nestedDetails?.method ||
    msgStr.match(/\b(?:em|\()\s*(GET|POST|PUT|PATCH|DELETE)\b/i)?.[1]?.toUpperCase() ||
    null;

  const rawStatus =
    payload.httpStatus ??
    payload.http_status ??
    payload.status ??
    nestedDetails?.status ??
    nestedDetails?.httpStatus ??
    null;
  const parsedStatus =
    rawStatus !== null && rawStatus !== undefined && rawStatus !== ''
      ? Number(rawStatus)
      : msgStr.match(/\bHTTP(?: Error)?\s+(\d{3})\b/i)?.[1]
      ? Number(msgStr.match(/\bHTTP(?: Error)?\s+(\d{3})\b/i)[1])
      : null;
  const httpStatus = Number.isFinite(parsedStatus) ? parsedStatus : null;

  const waPlatform =
    payload.waPlatform ||
    payload.wa_platform ||
    nestedDetails?.waPlatform ||
    null;

  const isFrontendRow =
    payload.source === 'frontend' ||
    /^frontend/i.test(String(row.type || '')) ||
    Boolean(
      payload.log_source &&
        !String(payload.log_source).toLowerCase().includes('servidor node')
    );

  const detectedNodeId = normalizeCanonicalNodeId(
    payload.nodeId || payload.node || payload.node_id || nestedDetails?.nodeId || nestedDetails?.node,
    endpoint || '',
    msgStr
  );
  const nodeId = isFrontendRow ? detectedNodeId : detectedNodeId || APP_NODE;
  const environment = isFrontendRow
    ? nodeId === 'ALFA-A'
      ? 'ALPHA'
      : 'PRODUCTION'
    : payload.environment || (nodeId === 'ALFA-A' ? 'ALPHA' : APP_ENV);

  const originSource = isFrontendRow
    ? String(payload.log_source || row.type || 'Frontend (App Web)')
    : `Servidor Node.js (${nodeId || APP_NODE})`;

  const explicitSub =
    payload.subsystem === 'BACKEND_CORE' && (endpoint || isFrontendRow)
      ? ''
      : payload.subsystem || '';
  const inferredSub = inferSubsystem(`${msgStr} ${endpoint || ''}`, explicitSub);
  const subsystem =
    isFrontendRow && inferredSub === SUBSYSTEMS.BACKEND_CORE
      ? SUBSYSTEMS.REACT_UI
      : inferredSub;
  const code = inferErrorCode(msgStr, payload.code || '');

  const isResolved = Boolean(
    payload.resolved === true ||
      payload.acknowledged === true ||
      row.type === 'Archived Log'
  );
  const resolvedRequiresAction = isResolved
    ? false
    : Boolean(payload.requiresAction ?? payload.requires_action);
  const resolvedCount = Number(payload.occurrences ?? payload.count) || 1;

  return {
    type: 'log',
    id: String(row.id || `${row.created_at}-${Math.random().toString(36).slice(2, 6)}`),
    dbLogId: row.id ? String(row.id) : null,
    timestamp: row.created_at || new Date().toISOString(),
    level: row.level || 'error',
    subsystem,
    code,
    message: msgStr,
    tenantId,
    tenant_id: tenantId,
    company_id: tenantId,
    instanceId,
    instance_id: instanceId,
    conversationId,
    conversation_id: conversationId,
    nodeId,
    environment,
    endpoint,
    method,
    httpStatus,
    waPlatform,
    originSource,
    isFrontend: isFrontendRow,
    resolved: isResolved,
    requiresAction: resolvedRequiresAction,
    requires_action: resolvedRequiresAction,
    details: payload.details || payload,
    count: resolvedCount,
    occurrences: resolvedCount,
    source: 'system_logs'
  };
}

export function createSystemLoggerRouter({ supabaseClient = defaultSupabase } = {}) {
  const router = express.Router();

  // Ponto de Entrada SSE para o Frontend Ouvir em Tempo Real (com isolamento opcional por ?tenantId=)
  router.get('/stream', (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', '*');
    res.setHeader('X-Accel-Buffering', 'no');
    if (res.flushHeaders) res.flushHeaders();

    const tenantFilter = String(req.query?.tenantId || '').trim() || null;
    const clientId = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    clients.push({ id: clientId, res, tenantId: tenantFilter });

    const initLogs = tenantFilter
      ? logBuffer.filter((e) => {
          const entryTenant = e.tenantId || e.tenant_id || e.company_id || null;
          return !entryTenant || entryTenant === tenantFilter;
        })
      : logBuffer;

    res.write(`data: ${JSON.stringify({ type: 'init', nodeId: APP_NODE, logs: initLogs })}\n\n`);

    const keepAliveTimer = setInterval(() => {
      try {
        res.write(': keepalive\n\n');
      } catch (_) {
        clearInterval(keepAliveTimer);
      }
    }, 15000);
    keepAliveTimer.unref?.();

    req.on('close', () => {
      clearInterval(keepAliveTimer);
      clients = clients.filter((c) => c.id !== clientId);
    });
  });

  // Endpoint para alterar o nível de debug do Baileys dinamicamente
  router.post('/level', async (req, res) => {
    try {
      const { level } = req.body || {};
      if (level === 'trace' || level === 'info') {
        const sm = await import('./session-manager/index.js');
        if (sm.default?.logger) {
          sm.default.logger.level = level;
        }
        return res.json({ success: true, level });
      }
      return res.status(400).json({ error: 'Nível inválido. Use "info" ou "trace".' });
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  });

  // Endpoint leve para polling contínuo de erros/avisos acionáveis (Frontend DevLogger)
  router.get('/recent-errors', (req, res) => {
    try {
      const since = req.query.since;
      const tenantFilter = String(req.query.tenantId || '').trim();
      const limit = Math.min(200, Math.max(1, parseInt(String(req.query.limit || MAX_ERRORS), 10) || MAX_ERRORS));

      let items = errorBuffer.filter((e) => !e.resolved);
      if (since) {
        const sinceTime = parseInt(String(since), 10);
        if (Number.isFinite(sinceTime) && sinceTime > 0) {
          items = items.filter((e) => new Date(e.timestamp).getTime() > sinceTime);
        }
      }
      if (tenantFilter) {
        const includeGlobal = req.query.includeGlobal === 'true';
        items = items.filter((e) => {
          const entryTenant = e.tenantId || e.tenant_id || e.company_id || null;
          return includeGlobal ? !entryTenant || entryTenant === tenantFilter : entryTenant === tenantFilter;
        });
      }

      return res.json({
        ok: true,
        success: true,
        nodeId: APP_NODE,
        environment: APP_ENV,
        errors: items.slice(-limit)
      });
    } catch (err) {
      return res.status(500).json({ ok: false, error: err.message });
    }
  });

  /**
   * Endpoint autenticado 360° (`GET /api/v1/system/logs/recent?tenantId=...&limit=100`):
   * Lê `system_logs` via service-role (contornando ausência de JWT Supabase no cliente) e mescla com `errorBuffer`.
   */
  router.get('/recent', async (req, res) => {
    try {
      const requestedTenantId = String(
        req.query.tenantId || req.headers['x-tenant-id'] || ''
      ).trim();
      const safeLimit = Math.min(250, Math.max(1, parseInt(String(req.query.limit || '100'), 10) || 100));
      const rawSince = req.query.since ? parseInt(String(req.query.since), 10) : 0;
      const sinceMs = Number.isFinite(rawSince) && rawSince > 0 ? rawSince : 0;
      const lookbackMinutes = Math.min(
        10080,
        Math.max(5, parseInt(String(req.query.lookbackMinutes || '60'), 10) || 60)
      );
      const allHistory = req.query.allHistory === 'true';
      const cutoffMs =
        sinceMs <= 0 && !allHistory ? Date.now() - lookbackMinutes * 60 * 1000 : 0;

      const auth = await verifyTenantOrAdminRequest({
        req,
        targetTenantId: requestedTenantId,
        supabaseClient,
        allowAdminWithoutTenant: true
      });

      const effectiveTenantId = requestedTenantId || auth.tenantId || '';
      const isGlobalSuperAdmin = Boolean(auth.isSuperAdmin);
      const includeResolved = req.query.includeResolved === 'true';
      const includeGlobal = req.query.includeGlobal === 'true' && isGlobalSuperAdmin;

      // 1) In-memory `errorBuffer` filtered strictly by workspace tenant scope & lookback window
      const memEntries = errorBuffer.filter((e) => {
        if (!includeResolved && e.resolved) return false;
        const entryTs = new Date(e.timestamp).getTime();
        if (sinceMs > 0 && !(entryTs > sinceMs)) return false;
        if (cutoffMs > 0 && !(entryTs >= cutoffMs)) return false;
        const entryTenant = e.tenantId || e.tenant_id || e.company_id || null;
        if (!effectiveTenantId && isGlobalSuperAdmin) return true;
        if (includeGlobal) {
          return !entryTenant || entryTenant === effectiveTenantId;
        }
        return entryTenant === effectiveTenantId;
      });

      // 2) Service-role `system_logs` fetch (only warn/error/fatal, bounded by operational lookback window)
      let dbEntries = [];
      if (supabaseClient?.from) {
        try {
          let query = supabaseClient
            .from('system_logs')
            .select('id, type, message, level, payload, tenant_id, company_id, created_at')
            .in('level', ['error', 'warn', 'fatal']);

          if (cutoffMs > 0 && typeof query.gte === 'function') {
            query = query.gte('created_at', new Date(cutoffMs).toISOString());
          }

          if (effectiveTenantId && !includeGlobal) {
            query = query.or(`tenant_id.eq.${effectiveTenantId},company_id.eq.${effectiveTenantId}`);
          } else if (effectiveTenantId && includeGlobal) {
            query = query.or(
              `tenant_id.eq.${effectiveTenantId},company_id.eq.${effectiveTenantId},tenant_id.is.null`
            );
          }

          query = query.order('created_at', { ascending: false }).limit(safeLimit);

          const { data: rows } = await query;
          if (Array.isArray(rows)) {
            dbEntries = rows
              .map(formatDbSystemLogRow)
              .filter((item) => (includeResolved ? true : !item.resolved))
              .filter((item) => !shouldSuppressLogNoise(item))
              .filter((item) => {
                const itemTs = new Date(item.timestamp).getTime();
                if (sinceMs > 0 && !(itemTs > sinceMs)) return false;
                if (cutoffMs > 0 && !(itemTs >= cutoffMs)) return false;
                return true;
              });
          }
        } catch (_) {}
      }

      // 3) Deduplicated & cross-layer coalesced merge (newest first)
      const mergedMap = new Map();
      for (const item of [...memEntries, ...dbEntries]) {
        const hasStructuredCode =
          item.code &&
          !/^HTTP_\d{3}$/i.test(String(item.code)) &&
          item.code !== 'API_LOGICAL_ERROR';
        const dedupKey = hasStructuredCode
          ? `code:${item.subsystem || ''}:${item.code}:${item.tenantId || ''}:${item.instanceId || ''}`
          : `${item.level}:${item.subsystem || ''}:${item.code || ''}:${item.tenantId || ''}:${normalizeMessageForFingerprint(item.message)}`;
        const prev = mergedMap.get(dedupKey);
        if (!prev) {
          mergedMap.set(dedupKey, { ...item });
        } else {
          const itemTime = new Date(item.timestamp).getTime() || 0;
          const prevTime = new Date(prev.timestamp).getTime() || 0;
          const deltaMs = Math.abs(itemTime - prevTime);
          if (deltaMs <= RECENT_LOG_DEDUP_MS) {
            const isCrossLayerEcho =
              deltaMs <= 3000 &&
              (Boolean(item.isFrontend) !== Boolean(prev.isFrontend) ||
                item.originSource !== prev.originSource);
            const mergedCount = isCrossLayerEcho
              ? Math.max(item.count || 1, prev.count || 1)
              : Math.max(item.count || 1, prev.count || 1);
            if (item.source !== 'system_logs' && prev.source === 'system_logs') {
              mergedMap.set(dedupKey, {
                ...prev,
                ...item,
                dbLogId: prev.dbLogId || item.dbLogId || null,
                endpoint: item.endpoint || prev.endpoint || null,
                httpStatus: item.httpStatus ?? prev.httpStatus ?? null,
                waPlatform: item.waPlatform || prev.waPlatform || null,
                count: mergedCount,
                occurrences: mergedCount
              });
            } else {
              prev.count = mergedCount;
              prev.occurrences = mergedCount;
              prev.endpoint = prev.endpoint || item.endpoint || null;
              prev.httpStatus = prev.httpStatus ?? item.httpStatus ?? null;
              prev.waPlatform = prev.waPlatform || item.waPlatform || null;
            }
          } else {
            mergedMap.set(`${dedupKey}:${item.id}`, { ...item });
          }
        }
      }

      const merged = Array.from(mergedMap.values())
        .sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime())
        .slice(0, safeLimit);

      return res.json({
        ok: true,
        success: true,
        nodeId: APP_NODE,
        environment: APP_ENV,
        tenantId: effectiveTenantId || null,
        logs: merged,
        errors: merged
      });
    } catch (err) {
      const status = Number(err?.status) || 500;
      return res.status(status).json({
        ok: false,
        error: err?.message || 'Falha ao consultar logs recentes do sistema.'
      });
    }
  });

  // Endpoint para polling de logs da API Gastrofood
  router.get('/gastrofood', (req, res) => {
    try {
      const since = req.query.since;
      let logs = gastrofoodBuffer;
      if (since && since !== '0') {
        const sinceTime = parseInt(String(since), 10);
        logs = gastrofoodBuffer.filter((e) => new Date(e.timestamp).getTime() > sinceTime);
      }
      return res.json({ success: true, logs });
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  });

  router.delete('/gastrofood', (req, res) => {
    try {
      gastrofoodBuffer.length = 0;
      for (let i = logBuffer.length - 1; i >= 0; i--) {
        if (logBuffer[i]?.message?.includes('[Gastrofood API]')) {
          logBuffer.splice(i, 1);
        }
      }
      for (let i = errorBuffer.length - 1; i >= 0; i--) {
        if (errorBuffer[i]?.message?.includes('[Gastrofood API]')) {
          errorBuffer.splice(i, 1);
        }
      }
      return res.json({ success: true, message: 'Logs excluídos de forma definitiva.' });
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  });

  // Endpoint para obter todos os logs recentes (ServerLogsTerminal / InstanceLogsModal)
  router.get('/all', async (req, res) => {
    try {
      if (logBuffer.length >= 25) {
        return res.json({ success: true, logs: logBuffer });
      }
      if (supabaseClient?.from) {
        try {
          const { data: dbLogs } = await supabaseClient
            .from('system_logs')
            .select('id, created_at, level, message, type, payload, tenant_id, company_id')
            .order('created_at', { ascending: false })
            .limit(80);

          if (dbLogs && dbLogs.length > 0) {
            const dbFormatted = dbLogs.reverse().map(formatDbSystemLogRow);
            const existingSigs = new Set(logBuffer.map((b) => `${b.level}:${b.message}`));
            const merged = [
              ...dbFormatted.filter((d) => !existingSigs.has(`${d.level}:${d.message}`)),
              ...logBuffer
            ];
            return res.json({ success: true, logs: merged.slice(-200) });
          }
        } catch (_) {}
      }
      return res.json({ success: true, logs: logBuffer });
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  });

  // Endpoint para recepção e centralização de erros do Frontend e Serviços Externos
  router.post('/error', async (req, res) => {
    try {
      const {
        message,
        stack_trace,
        context,
        level = 'error',
        source = 'frontend',
        subsystem,
        code,
        company_id,
        tenant_id,
        instance_id
      } = req.body || {};

      if (!message) {
        return res.status(400).json({ error: 'Mensagem de erro obrigatória.' });
      }

      const resolvedTenant = company_id || tenant_id || context?.tenantId || null;
      const resolvedInstance = instance_id || context?.instanceId || null;
      const normalizedLevel = level === 'warn' ? 'warn' : 'error';

      recordStructuredSystemEvent({
        level: normalizedLevel,
        subsystem: subsystem || (source === 'frontend' ? SUBSYSTEMS.REACT_UI : ''),
        code: code || context?.code || null,
        message: `[${String(source || 'FRONTEND').toUpperCase()}] ${message}`,
        tenantId: resolvedTenant,
        instanceId: resolvedInstance,
        conversationId: context?.conversationId || null,
        httpStatus: context?.httpStatus ?? null,
        source: source || 'frontend',
        supabaseClient,
        details: {
          stack_trace: stack_trace || null,
          context: context || {}
        }
      });

      return res.status(200).json({
        ok: true,
        success: true,
        message: 'Erro registrado com sucesso no sistema centralizado.'
      });
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  });

  /**
   * Endpoint autenticado para arquivar / marcar como resolvidos logs ativos (`POST /api/v1/system/logs/ack`),
   * limpando tanto o `errorBuffer` em RAM do nó quanto marcando `payload.resolved = true` em `public.system_logs`
   * para que logs históricos limpos pelo operador nunca voltem como zumbis ao recarregar a página.
   */
  router.post('/ack', express.json({ limit: '512kb' }), async (req, res) => {
    try {
      const body = req.body || {};
      const requestedTenantId = String(
        body.tenantId || req.query.tenantId || req.headers['x-tenant-id'] || ''
      ).trim();

      const auth = await verifyTenantOrAdminRequest({
        req,
        targetTenantId: requestedTenantId,
        supabaseClient,
        allowAdminWithoutTenant: true
      });

      const effectiveTenantId = requestedTenantId || auth.tenantId || '';
      const isGlobalSuperAdmin = Boolean(auth.isSuperAdmin);
      const explicitIds = Array.isArray(body.ids)
        ? body.ids.map((id) => String(id || '').trim()).filter(Boolean)
        : [];
      const clearAllForScope = Boolean(body.clearAllForScope) || explicitIds.length === 0;
      const includeGlobal = Boolean(body.includeGlobal) && isGlobalSuperAdmin;
      const nowIso = new Date().toISOString();

      // 1) Clear matching items from in-memory `errorBuffer`
      let clearedMemory = 0;
      for (let i = errorBuffer.length - 1; i >= 0; i--) {
        const entry = errorBuffer[i];
        const entryTenant = entry.tenantId || entry.tenant_id || entry.company_id || null;
        const matchesId = explicitIds.length > 0 && explicitIds.includes(String(entry.id));
        const matchesScope =
          clearAllForScope &&
          (!effectiveTenantId && isGlobalSuperAdmin
            ? true
            : includeGlobal
            ? !entryTenant || entryTenant === effectiveTenantId
            : entryTenant === effectiveTenantId);

        if (matchesId || matchesScope) {
          entry.resolved = true;
          errorBuffer.splice(i, 1);
          clearedMemory++;
        }
      }
      if (clearAllForScope && (!effectiveTenantId || clearedMemory > 0)) {
        recentErrorFingerprintMap.clear();
      }

      // 2) Mark matching rows in `public.system_logs` as `resolved: true, requires_action: false`
      let archivedDb = 0;
      if (supabaseClient?.from) {
        try {
          let fetchQuery = supabaseClient
            .from('system_logs')
            .select('id, payload, tenant_id, company_id')
            .in('level', ['error', 'warn', 'fatal'])
            .order('created_at', { ascending: false })
            .limit(200);

          if (explicitIds.length > 0 && !clearAllForScope) {
            fetchQuery = fetchQuery.in('id', explicitIds);
          }

          if (effectiveTenantId && !includeGlobal) {
            fetchQuery = fetchQuery.or(
              `tenant_id.eq.${effectiveTenantId},company_id.eq.${effectiveTenantId}`
            );
          } else if (effectiveTenantId && includeGlobal) {
            fetchQuery = fetchQuery.or(
              `tenant_id.eq.${effectiveTenantId},company_id.eq.${effectiveTenantId},tenant_id.is.null`
            );
          }

          const { data: rowsToAck } = await fetchQuery;
          if (Array.isArray(rowsToAck) && rowsToAck.length > 0) {
            const unresolvedRows = rowsToAck.filter(
              (r) => !(r?.payload && (r.payload.resolved === true || r.payload.acknowledged === true))
            );
            await Promise.all(
              unresolvedRows.map(async (row) => {
                const nextPayload = {
                  ...(row.payload && typeof row.payload === 'object' ? row.payload : {}),
                  resolved: true,
                  acknowledged: true,
                  requires_action: false,
                  requiresAction: false,
                  resolved_at: nowIso
                };
                const { error: upErr } = await supabaseClient
                  .from('system_logs')
                  .update({ payload: nextPayload })
                  .eq('id', row.id);
                if (!upErr) archivedDb++;
              })
            );
          }
        } catch (_) {}
      }

      return res.json({
        ok: true,
        success: true,
        nodeId: APP_NODE,
        tenantId: effectiveTenantId || null,
        clearedMemory,
        archivedDb,
        resolvedAt: nowIso
      });
    } catch (err) {
      const status = Number(err?.status) || 500;
      return res.status(status).json({
        ok: false,
        error: err?.message || 'Falha ao arquivar logs do sistema.'
      });
    }
  });

  return router;
}

const defaultRouter = createSystemLoggerRouter();
export default defaultRouter;
