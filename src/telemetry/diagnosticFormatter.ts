import { SUBSYSTEM_META, isValidSubsystem } from './noisePolicy.ts';
import type { TelemetrySubsystem } from './noisePolicy.ts';

export interface DiagnosticLogItem {
  id: string;
  type: 'log' | 'info' | 'warn' | 'error' | 'success';
  message: string;
  source: string;
  timestamp: string;
  firstSeen?: string;
  lastSeen?: string;
  occurrences?: number;
  severity?: 'critical' | 'high' | 'medium' | 'low';
  subsystem?: TelemetrySubsystem;
  code?: string;
  httpStatus?: number;
  endpoint?: string;
  method?: string;
  nodeId?: string;
  waPlatform?: string;
  traceId?: string;
  tenantId?: string;
  instanceId?: string;
  origin?: string;
  requiresAction?: boolean;
  details?: any;
}

export interface DiagnosticEnvironmentContext {
  appVersion: string;
  serverVersion?: string;
  nodeId?: string;
  route?: string;
  tenantId?: string | null;
  companyName?: string | null;
  companiesById?: Record<string, string>;
  recentBreadcrumbs?: Array<{ timestamp: string; message: string }>;
}

const SENSITIVE_KEYS_REGEX =
  /^(?:password|pass|secret|token|access_token|refresh_token|authorization|apikey|api_key|x-api-key|global_api_key|evolution_api_key|gemini_api_key)$/i;

export function redactDiagnosticValue(value: any, depth = 0): any {
  if (value === null || value === undefined) return value;
  if (depth > 5) return '[MaxDepth]';

  if (typeof value === 'string') {
    if (value.startsWith('data:image/') || value.length > 1800) {
      return `${value.slice(0, 320)}... [Truncado ${value.length} chars]`;
    }
    return value.replace(
      /(Bearer\s+)[A-Za-z0-9._~+/=-]{12,}/gi,
      '$1[REDACTED_JWT]'
    );
  }

  if (Array.isArray(value)) {
    return value.slice(0, 20).map((item) => redactDiagnosticValue(item, depth + 1));
  }

  if (typeof value === 'object') {
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(value)) {
      if (SENSITIVE_KEYS_REGEX.test(k)) {
        out[k] = v ? '[REDACTED]' : v;
      } else {
        out[k] = redactDiagnosticValue(v, depth + 1);
      }
    }
    return out;
  }

  return value;
}

export function formatSingleDiagnosticBlock(
  entry: DiagnosticLogItem,
  ctx: DiagnosticEnvironmentContext
): string {
  const subKey: TelemetrySubsystem = isValidSubsystem(entry.subsystem)
    ? entry.subsystem
    : 'REACT_UI';
  const subMeta = SUBSYSTEM_META[subKey];
  const occurrences = Math.max(1, Number(entry.occurrences || 1));
  const firstSeen = entry.firstSeen || entry.timestamp;
  const lastSeen = entry.lastSeen || entry.timestamp;
  const redactedDetails = redactDiagnosticValue(entry.details);

  const isBackendSyncedEntry =
    entry.origin === 'backend_sync' ||
    String(entry.source || '').toLowerCase().includes('servidor node') ||
    redactedDetails?.source === 'system_logs';

  const resolvedTenantId =
    entry.tenantId ||
    redactedDetails?.tenantId ||
    redactedDetails?.tenant_id ||
    redactedDetails?.company_id ||
    (isBackendSyncedEntry ? null : ctx.tenantId || null);

  const resolvedCompanyName = resolvedTenantId
    ? ctx.companiesById?.[resolvedTenantId] ||
      (resolvedTenantId === ctx.tenantId ? ctx.companyName || null : null)
    : isBackendSyncedEntry
      ? 'Global / Infraestrutura'
      : ctx.companyName || null;

  const resolvedEndpoint =
    entry.endpoint ||
    redactedDetails?.endpoint ||
    redactedDetails?.url ||
    redactedDetails?.details?.url ||
    redactedDetails?.details?.endpoint ||
    null;

  const resolvedMethod =
    entry.method ||
    redactedDetails?.method ||
    redactedDetails?.details?.method ||
    null;

  const resolvedHttpStatus =
    entry.httpStatus ??
    redactedDetails?.httpStatus ??
    redactedDetails?.status ??
    redactedDetails?.http_status ??
    redactedDetails?.details?.status ??
    null;

  const resolvedNodeId =
    entry.nodeId ||
    redactedDetails?.details?.node ||
    redactedDetails?.nodeId ||
    (isBackendSyncedEntry ? null : ctx.nodeId || null);

  const payload = {
    timestamp: lastSeen,
    firstSeen,
    lastSeen,
    occurrences,
    level: entry.type,
    severity: entry.severity || (entry.type === 'error' ? 'high' : 'medium'),
    requiresAction: Boolean(entry.requiresAction),
    subsystem: subKey,
    subsystemLabel: `${subMeta.icon} ${subMeta.label}`,
    errorCode: entry.code || redactedDetails?.code || null,
    message: entry.message,
    source: entry.source,
    appVersion: ctx.appVersion,
    serverVersion: ctx.serverVersion || redactedDetails?.serverVersion || null,
    nodeId: resolvedNodeId,
    route: redactedDetails?.route || redactedDetails?.details?.route || ctx.route || null,
    tenantId: resolvedTenantId,
    companyName: resolvedCompanyName,
    instanceId:
      entry.instanceId ||
      redactedDetails?.instanceId ||
      redactedDetails?.instance_id ||
      redactedDetails?.details?.instance_id ||
      null,
    waPlatform:
      entry.waPlatform ||
      redactedDetails?.waPlatform ||
      redactedDetails?.details?.waPlatform ||
      null,
    endpoint: resolvedEndpoint,
    method: resolvedMethod,
    httpStatus: resolvedHttpStatus,
    traceId: entry.traceId || redactedDetails?.traceId || null,
    details: redactedDetails || null,
    ...(ctx.recentBreadcrumbs && ctx.recentBreadcrumbs.length > 0
      ? { recentBreadcrumbs: ctx.recentBreadcrumbs.slice(0, 8) }
      : {})
  };

  const lines = [
    `### 🚨 Diagnóstico DevLogger 360° — ${subMeta.icon} ${subMeta.label}`,
    `- **Mensagem**: ${entry.message}`,
    `- **Severidade / Tipo**: \`${String(payload.severity).toUpperCase()}\` (\`${entry.type.toUpperCase()}\`)${occurrences > 1 ? ` • **Ocorrências**: \`x${occurrences}\` (${firstSeen} ➔ ${lastSeen})` : ` • **Horário**: ${lastSeen}`}`,
    `- **Subsistema / Código**: \`${subKey}\`${payload.errorCode ? ` • Código: \`${payload.errorCode}\`` : ''}${payload.httpStatus ? ` • HTTP \`${payload.httpStatus}\`` : ''}`,
    `- **Ambiente**: App \`v${ctx.appVersion}\`${payload.serverVersion ? ` • Engine \`v${payload.serverVersion}\`` : ''}${payload.nodeId ? ` • Nó \`${payload.nodeId}\`` : ''}${payload.route ? ` • Rota \`${payload.route}\`` : ''}`,
    ...(payload.tenantId || payload.instanceId || payload.waPlatform
      ? [
          `- **Contexto Tenant / Chip**: Tenant \`${payload.tenantId || 'N/A'}\`${payload.companyName ? ` (${payload.companyName})` : ''}${payload.instanceId ? ` • Instância \`${payload.instanceId}\`` : ''}${payload.waPlatform ? ` • Plataforma WA \`${payload.waPlatform}\`` : ''}`
        ]
      : []),
    ...(payload.endpoint
      ? [`- **Endpoint**: \`${payload.method ? `${payload.method} ` : ''}${payload.endpoint}\``]
      : []),
    '',
    '```json',
    JSON.stringify(payload, null, 2),
    '```'
  ];

  return lines.join('\n');
}

export function formatBulkDiagnosticReport(
  entries: DiagnosticLogItem[],
  ctx: DiagnosticEnvironmentContext
): string {
  if (!entries || entries.length === 0) {
    return `=== DEVLOGGER 360° (App v${ctx.appVersion}) ===\nNenhum erro ou alerta registrado no momento.`;
  }

  const header = [
    `# 📋 Relatório de Diagnóstico DevLogger 360°`,
    `- **Gerado em**: ${new Date().toISOString()}`,
    `- **Versão App / Motor**: App \`v${ctx.appVersion}\` • Engine \`v${ctx.serverVersion || 'N/A'}\` • Nó \`${ctx.nodeId || 'PROD-C'}\``,
    `- **Rota / Workspace**: \`${ctx.route || '/'}\` • Tenant \`${ctx.tenantId || 'N/A'}\`${ctx.companyName ? ` (${ctx.companyName})` : ''}`,
    `- **Total de Eventos Agrupados**: ${entries.length}`,
    ''
  ].join('\n');

  const blocks = entries
    .slice(0, 35)
    .map((entry) => formatSingleDiagnosticBlock(entry, ctx))
    .join('\n\n---\n\n');

  return `${header}\n${blocks}`;
}
