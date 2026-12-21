/**
 * Canonical Backend Noise Policy & Subsystem Classifier (`server/src/telemetry/noisePolicy.js`)
 *
 * Uses strict anchored/scoped regular expressions ONLY for genuine harmless protocol chatter
 * (Baileys XMPP ACK 475/479 retry receipts, libsignal ratchet/session dumps, keep-alive WS idle pings,
 * disabled local WaCalls Go daemon probes, and expected 3rd-party ERP `[ClientFault]` polling).
 *
 * NEVER suppresses bare numbers ('479', '475'), JS TypeErrors ('.catch is not a function'),
 * GastroFood errors, Outbox/QueueProcessor failures ('wa_outgoing_messages', '[QueueProcessor]', 'Fast-Path'),
 * PostgREST schema errors ('schema cache', 'could not query the database'), filesystem errors ('/tmp/'),
 * Realtime failures ('[RealtimePublisher/Supabase]'), or WhatsApp Business XMPP forbidden errors.
 */

export const SUBSYSTEMS = Object.freeze({
  AUTOMATION_AI: 'AUTOMATION_AI',
  GASTROFOOD: 'GASTROFOOD',
  PIX: 'PIX',
  PDV_BRIDGE: 'PDV_BRIDGE',
  TICKET_AUTORESOLVE: 'TICKET_AUTORESOLVE',
  BAILEYS_XMPP: 'BAILEYS_XMPP',
  OUTBOX_QUEUE: 'OUTBOX_QUEUE',
  API_GATEWAY: 'API_GATEWAY',
  SUPABASE_RLS: 'SUPABASE_RLS',
  REALTIME: 'REALTIME',
  REACT_UI: 'REACT_UI',
  BACKEND_CORE: 'BACKEND_CORE'
});

const EXTERNAL_CLIENT_POLLING_FAULT_TAGS = [
  '[INSTANCE_DISCONNECTED]',
  '[INSTANCE_NOT_FOUND]',
  '[ROUTE_NOT_FOUND]',
  '[INVALID_APIKEY]',
  '[APIKEY_STRIPPED_OR_MISSING]',
  '[WHATSAPP_NUMBER_NOT_REGISTERED]',
  '[INVALID_TARGET_NUMBER]'
];

const SIGNAL_FAST_PATH_PREFIX_RE =
  /^(?:\[[A-Z0-9_-]+\])*\s*(?:Closing session:|Removing old closed session:|Opening session:|Closing open session in favor of incoming prekey bundle)/i;

const SIGNAL_RATCHET_JSON_DUMP_RE =
  /"_chains"\s*:[\s\S]{0,4000}"currentRatchet"\s*:|"currentRatchet"\s*:[\s\S]{0,4000}"pendingPreKey"\s*:/;

const HARMLESS_CONTACT_PRIVACY_INVOKE_NOISE_RE =
  /\bErro no método socket "(?:profilePictureUrl|fetchStatus)"[\s\S]*\b(?:not-authorized|not authorized|item-not-found|item_not_found|forbidden|bad-request|no-profile-picture)\b/i;

/**
 * Strict protocol-only noise rules. Every pattern is anchored to the specific protocol phrase
 * so real application errors containing numbers like 475/479 or subsystem tags are NEVER dropped.
 */
const HARMLESS_PROTOCOL_NOISE_PATTERNS = [
  // Baileys XMPP delivery ACK 475 / 479 transient stanza chatter
  /\b(?:received\s+)?error\s+in\s+ack\b[^\n]*\b(?:475|479)\b/i,
  // Libsignal session lifecycle & routine Bad MAC prekey rotation chatter
  SIGNAL_FAST_PATH_PREFIX_RE,
  SIGNAL_RATCHET_JSON_DUMP_RE,
  /\b(?:Session error:\s*Error:\s*Bad MAC|Failed to decrypt message with any known session|Decrypted message with closed session|Own LID session created successfully|USync fetch yielded no results)\b/i,
  // Harmless Baileys WS keep-alive / retry receipt routine protocol chatter
  /\b(?:keep alive called when WS not open|error in sending keep alive|sent retry receipt)\b/i,
  // Disabled VoIP WaCalls sidecar localhost connection refused chatter
  /^(?:\[[A-Z0-9_ -]+\])*\[WaCalls (?:SSE Proxy Error|Background Listener Error|Background Listener|REST Proxy Error)\][^\n]*(?:ECONNREFUSED|fetch failed|Connection refused)/i,
  // Routine frontend multi-tenant workspace-switch filter resets & self-healed auth/aux logs persisted by older clients
  /\[ChatDashboard\]\s*(?:activeChannelFilter|selectedChannelFilters)\b[\s\S]*Resetando filtros/i,
  /\[chatStore\]\s*Filtro de canal órfão de outro tenant detectado/i,
  /\[Supabase Cloud\]\s*Oscilação de rede detectada no servidor Supabase \(Auth Refresh\)\. Auto-recuperando/i,
  /\[Realtime Aux Channel\]\s*Canal secundário[\s\S]*permanece 100% ativo/i,
  // Legacy persisted WhatsApp contact privacy / missing-avatar responses on profilePictureUrl & fetchStatus
  HARMLESS_CONTACT_PRIVACY_INVOKE_NOISE_RE
];

export function isSignalSessionDumpFastPath(firstArg) {
  if (typeof firstArg !== 'string' || firstArg.length === 0) return false;
  return SIGNAL_FAST_PATH_PREFIX_RE.test(firstArg);
}

export function isExternalClientPollingFault(text = '') {
  const str = String(text || '');
  if (!str.includes('[API Gateway] [ClientFault]')) return false;
  return EXTERNAL_CLIENT_POLLING_FAULT_TAGS.some((tag) => str.includes(tag));
}

function isHarmlessContactPrivacyInvokeNoise(text = '', details = null) {
  if (HARMLESS_CONTACT_PRIVACY_INVOKE_NOISE_RE.test(text)) {
    return true;
  }
  if (!details || typeof details !== 'object') {
    return false;
  }
  const candidateMethods = [
    details?.method,
    details?.payload?.method,
    details?.response?.method,
    details?.details?.method
  ].map((m) => String(m || '').trim());
  const isContactPrivacyLookupMethod = candidateMethods.some(
    (m) => m === 'profilePictureUrl' || m === 'fetchStatus'
  );
  if (!isContactPrivacyLookupMethod) {
    return false;
  }
  const combinedErr = `${text} ${details?.rawError || ''} ${details?.response?.error || ''}`;
  return /\b(?:not-authorized|not authorized|item-not-found|item_not_found|forbidden|bad-request|no-profile-picture)\b/i.test(
    combinedErr
  );
}

/**
 * Determines whether a log event is genuine harmless protocol chatter that should be suppressed
 * from `errorBuffer`, SSE error alerts, and `system_logs`.
 */
export function shouldSuppressLogNoise({
  level = 'error',
  message = '',
  code = '',
  subsystem = '',
  details = null
} = {}) {
  const cleanCode = String(code || '').trim().toUpperCase();
  const text = typeof message === 'string' ? message : JSON.stringify(message ?? '');
  if (!text) {
    return cleanCode && cleanCode !== 'UNKNOWN' ? false : true;
  }

  // Legacy persisted `profilePictureUrl` / `fetchStatus` contact-privacy rows carried
  // `WABIZ_XMPP_FORBIDDEN`, `BAILEYS_SOCKET_INVOKE_ERROR`, or `API_LOGICAL_ERROR`; never allow
  // `WABIZ_FORBIDDEN_NON_BUSINESS` or non-contact-privacy `WABIZ_XMPP_FORBIDDEN` errors to be suppressed.
  if (
    (cleanCode === 'WABIZ_XMPP_FORBIDDEN' ||
      cleanCode === 'BAILEYS_SOCKET_INVOKE_ERROR' ||
      cleanCode === 'API_LOGICAL_ERROR') &&
    isHarmlessContactPrivacyInvokeNoise(text, details)
  ) {
    return true;
  }

  // Explicit business/application error codes are NEVER suppressed
  if (cleanCode && cleanCode !== 'UNKNOWN') {
    return false;
  }

  if (isExternalClientPollingFault(text)) {
    return true;
  }

  for (const pattern of HARMLESS_PROTOCOL_NOISE_PATTERNS) {
    if (pattern.test(text)) {
      return true;
    }
  }

  return false;
}

/**
 * Classifies an unstructured or structured log into a canonical DevLogger 360° subsystem.
 */
export function inferSubsystem(message = '', explicitSubsystem = '') {
  const explicit = String(explicitSubsystem || '').trim().toUpperCase();
  if (explicit && SUBSYSTEMS[explicit]) {
    return SUBSYSTEMS[explicit];
  }
  if (explicit) {
    return explicit;
  }

  const lower = String(message || '').toLowerCase();

  if (lower.includes('[frontend]') || lower.includes('react') || lower.includes('errorboundary')) {
    return SUBSYSTEMS.REACT_UI;
  }
  if (lower.includes('pix') || lower.includes('brcode') || lower.includes('iniciartransacao')) {
    return SUBSYSTEMS.PIX;
  }
  if (
    lower.includes('gastrofood') ||
    lower.includes('cardapio') ||
    lower.includes('cardápio') ||
    lower.includes('finalizeorder') ||
    lower.includes('bngrupo') ||
    lower.includes('bnproduto') ||
    lower.includes('gettaxaentrega')
  ) {
    return SUBSYSTEMS.GASTROFOOD;
  }
  if (
    lower.includes('ticketautoresolve') ||
    lower.includes('auto-resolve') ||
    lower.includes('chat_tickets')
  ) {
    return SUBSYSTEMS.TICKET_AUTORESOLVE;
  }
  if (
    lower.includes('courier') ||
    lower.includes('motoboy') ||
    lower.includes('pdv') ||
    lower.includes('kds')
  ) {
    return SUBSYSTEMS.PDV_BRIDGE;
  }
  if (
    lower.includes('queueprocessor') ||
    lower.includes('wa_outgoing_messages') ||
    lower.includes('outbox') ||
    lower.includes('fast-path')
  ) {
    return SUBSYSTEMS.OUTBOX_QUEUE;
  }
  if (
    lower.includes('realtimepublisher') ||
    lower.includes('realtime') ||
    lower.includes('channel_error')
  ) {
    return SUBSYSTEMS.REALTIME;
  }
  if (
    lower.includes('pgrst') ||
    lower.includes('schema cache') ||
    lower.includes('row-level security') ||
    lower.includes('rls') ||
    lower.includes('postgres') ||
    lower.includes('could not query the database')
  ) {
    return SUBSYSTEMS.SUPABASE_RLS;
  }
  if (
    lower.includes('wabiz') ||
    lower.includes('businessprofile') ||
    lower.includes('bussinesprofile') ||
    lower.includes('baileys') ||
    lower.includes('sessionmanager') ||
    lower.includes('xmpp') ||
    lower.includes('/invoke')
  ) {
    return SUBSYSTEMS.BAILEYS_XMPP;
  }
  if (
    lower.includes('gemini') ||
    lower.includes('autoragtrainer') ||
    lower.includes('crmcopilot') ||
    lower.includes('crm-copilot') ||
    lower.includes('copilot') ||
    lower.includes('automationworker') ||
    lower.includes('/api/v1/knowledge/') ||
    lower.includes('/api/v1/bots/') ||
    lower.includes('totem') ||
    lower.includes('audiotranscriber') ||
    lower.includes('imageanalyzer') ||
    lower.includes('hybridrag')
  ) {
    return SUBSYSTEMS.AUTOMATION_AI;
  }
  if (
    lower.includes('api gateway') ||
    lower.includes('ssrf') ||
    lower.includes('[http ') ||
    lower.includes('http error ') ||
    lower.includes('/api/v1/')
  ) {
    return SUBSYSTEMS.API_GATEWAY;
  }

  return SUBSYSTEMS.BACKEND_CORE;
}

export function inferErrorCode(message = '', explicitCode = '') {
  const clean = String(explicitCode || '').trim();
  if (clean) return clean;

  const text = String(message || '');
  const pgrstMatch = text.match(/\b(PGRST\d{3})\b/i);
  if (pgrstMatch) return pgrstMatch[1].toUpperCase();

  const pgCodeMatch = text.match(/\b(42703|42P01|42501|23503|23505)\b/);
  if (pgCodeMatch) return `PG_${pgCodeMatch[1]}`;

  if (/API_KEY_INVALID|API key not valid/i.test(text)) return 'GEMINI_API_KEY_INVALID';
  if (/\bENAMETOOLONG\b/.test(text)) return 'FS_ENAMETOOLONG';
  if (/\bENOENT\b/.test(text)) return 'FS_ENOENT';
  if (/\.catch is not a function|\bis not a function\b/i.test(text)) return 'JS_TYPE_ERROR';
  if (/\bTIMEOUT_[A-Z0-9_]+\b/.test(text)) return text.match(/\b(TIMEOUT_[A-Z0-9_]+)\b/)[1];

  return null;
}

const SENSITIVE_KEY_RE = /(?:password|senha|secret|token|apikey|api_key|authorization|jwt|service_role)/i;

export function sanitizeTelemetryDetails(value, depth = 0) {
  if (value === null || value === undefined) return value;
  if (depth > 5) return '[MaxDepth]';
  if (value instanceof Error) {
    return {
      name: value.name,
      message: value.message,
      code: value.code || value.data || null,
      stack: value.stack || null
    };
  }
  if (Buffer.isBuffer(value)) {
    return `<Buffer ${value.length} bytes>`;
  }
  if (Array.isArray(value)) {
    return value.slice(0, 30).map((item) => sanitizeTelemetryDetails(item, depth + 1));
  }
  if (typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (SENSITIVE_KEY_RE.test(k)) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = sanitizeTelemetryDetails(v, depth + 1);
      }
    }
    return out;
  }
  if (typeof value === 'string' && value.length > 3000) {
    return `${value.slice(0, 3000)}... [truncated]`;
  }
  return value;
}
