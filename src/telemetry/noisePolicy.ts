/**
 * Canonical 360° Telemetry Noise Policy, Subsystem Classification & Fingerprint Deduplication.
 *
 * INVARIANT:
 * Uses ONLY strict anchored / contextual regexes for genuine protocol or dev-server chatter.
 * NEVER blocks bare substrings like '479', '475', '.catch is not a function', 'gastrofood',
 * 'wa_outgoing_messages', '[QueueProcessor]', 'schema cache', 'could not query',
 * 'http error 404 em post', 'supabase', or '[realtimepublisher/supabase]'.
 */

export type TelemetrySubsystem =
  | 'AUTOMATION_AI'
  | 'GASTROFOOD'
  | 'PIX'
  | 'PDV_BRIDGE'
  | 'TICKET_AUTORESOLVE'
  | 'BAILEYS_XMPP'
  | 'OUTBOX_QUEUE'
  | 'API_GATEWAY'
  | 'SUPABASE_RLS'
  | 'REALTIME'
  | 'REACT_UI';

export type SubsystemFilterGroup =
  | 'all'
  | 'automation_ai'
  | 'gastrofood_pix'
  | 'pdv_delivery'
  | 'whatsapp_baileys'
  | 'supabase_db'
  | 'ui_api';

export interface SubsystemMeta {
  id: TelemetrySubsystem;
  label: string;
  shortLabel: string;
  icon: string;
  group: Exclude<SubsystemFilterGroup, 'all'>;
  badgeClass: string;
}

export const SUBSYSTEM_META: Record<TelemetrySubsystem, SubsystemMeta> = {
  AUTOMATION_AI: {
    id: 'AUTOMATION_AI',
    label: 'Automação & IA',
    shortLabel: 'IA / Bot',
    icon: '🤖',
    group: 'automation_ai',
    badgeClass: 'bg-purple-500/20 border-purple-500/40 text-purple-200'
  },
  TICKET_AUTORESOLVE: {
    id: 'TICKET_AUTORESOLVE',
    label: 'Auto-Resolução Tickets',
    shortLabel: 'Auto-Resolve',
    icon: '🤖',
    group: 'automation_ai',
    badgeClass: 'bg-fuchsia-500/20 border-fuchsia-500/40 text-fuchsia-200'
  },
  GASTROFOOD: {
    id: 'GASTROFOOD',
    label: 'GastroFood ERP',
    shortLabel: 'GastroFood',
    icon: '🍔',
    group: 'gastrofood_pix',
    badgeClass: 'bg-orange-500/20 border-orange-500/40 text-orange-200'
  },
  PIX: {
    id: 'PIX',
    label: 'Pagamentos Pix',
    shortLabel: 'Pix',
    icon: '💳',
    group: 'gastrofood_pix',
    badgeClass: 'bg-teal-500/20 border-teal-500/40 text-teal-200'
  },
  PDV_BRIDGE: {
    id: 'PDV_BRIDGE',
    label: 'PDV, KDS & Entregas',
    shortLabel: 'PDV / Entregas',
    icon: '🛵',
    group: 'pdv_delivery',
    badgeClass: 'bg-amber-500/20 border-amber-500/40 text-amber-200'
  },
  BAILEYS_XMPP: {
    id: 'BAILEYS_XMPP',
    label: 'WhatsApp / Baileys XMPP',
    shortLabel: 'Baileys XMPP',
    icon: '📱',
    group: 'whatsapp_baileys',
    badgeClass: 'bg-emerald-500/20 border-emerald-500/40 text-emerald-200'
  },
  OUTBOX_QUEUE: {
    id: 'OUTBOX_QUEUE',
    label: 'Fila Outbox WhatsApp',
    shortLabel: 'Outbox Queue',
    icon: '📨',
    group: 'whatsapp_baileys',
    badgeClass: 'bg-lime-500/20 border-lime-500/40 text-lime-200'
  },
  SUPABASE_RLS: {
    id: 'SUPABASE_RLS',
    label: 'Supabase / Banco & RLS',
    shortLabel: 'Supabase / RLS',
    icon: '🗄️',
    group: 'supabase_db',
    badgeClass: 'bg-cyan-500/20 border-cyan-500/40 text-cyan-200'
  },
  REALTIME: {
    id: 'REALTIME',
    label: 'WebSocket Realtime',
    shortLabel: 'Realtime WSS',
    icon: '📡',
    group: 'supabase_db',
    badgeClass: 'bg-sky-500/20 border-sky-500/40 text-sky-200'
  },
  API_GATEWAY: {
    id: 'API_GATEWAY',
    label: 'API Gateway & HTTP',
    shortLabel: 'API Gateway',
    icon: '🌐',
    group: 'ui_api',
    badgeClass: 'bg-indigo-500/20 border-indigo-500/40 text-indigo-200'
  },
  REACT_UI: {
    id: 'REACT_UI',
    label: 'Interface React & App',
    shortLabel: 'Interface UI',
    icon: '🖥️',
    group: 'ui_api',
    badgeClass: 'bg-slate-500/25 border-slate-400/40 text-slate-200'
  }
};

export interface SubsystemFilterPill {
  id: SubsystemFilterGroup;
  label: string;
  subsystems: TelemetrySubsystem[] | null;
}

export const SUBSYSTEM_FILTER_PILLS: readonly SubsystemFilterPill[] = [
  { id: 'all', label: 'Todos', subsystems: null },
  {
    id: 'automation_ai',
    label: '🤖 Automação & IA',
    subsystems: ['AUTOMATION_AI', 'TICKET_AUTORESOLVE']
  },
  {
    id: 'gastrofood_pix',
    label: '🍔 GastroFood & Pix',
    subsystems: ['GASTROFOOD', 'PIX']
  },
  {
    id: 'pdv_delivery',
    label: '🛵 PDV & Entregas',
    subsystems: ['PDV_BRIDGE']
  },
  {
    id: 'whatsapp_baileys',
    label: '📱 WhatsApp / Baileys',
    subsystems: ['BAILEYS_XMPP', 'OUTBOX_QUEUE']
  },
  {
    id: 'supabase_db',
    label: '🗄️ Supabase / Banco',
    subsystems: ['SUPABASE_RLS', 'REALTIME']
  },
  {
    id: 'ui_api',
    label: '🖥️ Interface & API',
    subsystems: ['REACT_UI', 'API_GATEWAY']
  }
] as const;

const VALID_SUBSYSTEMS = new Set<string>(Object.keys(SUBSYSTEM_META));

export function isValidSubsystem(value?: string | null): value is TelemetrySubsystem {
  return Boolean(value && VALID_SUBSYSTEMS.has(value));
}

export function matchesSubsystemGroup(
  subsystem: TelemetrySubsystem | undefined,
  group: SubsystemFilterGroup
): boolean {
  if (group === 'all') return true;
  const resolved = subsystem || 'REACT_UI';
  const pill = SUBSYSTEM_FILTER_PILLS.find((p) => p.id === group);
  if (!pill || !pill.subsystems) return true;
  return pill.subsystems.includes(resolved);
}

/**
 * Anchored / strictly scoped regex rules for harmless protocol & dev-environment chatter ONLY.
 */
const HARMLESS_NOISE_PATTERNS: readonly RegExp[] = [
  // 1. Genuine WhatsApp XMPP ACK 475/479 protocol chatter (must explicitly say "received error in ack")
  /\breceived error in ack\b[\s\S]*\b(?:475|479)\b/i,

  // 2. Libsignal routine session key rotation dumps
  /(?:^|\[Baileys\]\s*)(?:Closing session:|Closing open session in favor of incoming prekey bundle|Decrypted message with closed session\b)/i,

  // 3. Routine Baileys History Sync disabled / empty USync / expired media in old history sync
  /\b(?:History sync is disabled|USync fetch yielded no results)\b/i,
  /Mídia expirada\/inacessível para JID\b[\s\S]*\bNormal em History Sync/i,

  // 4. Vite dev-server HMR WebSocket & headless Push API unavailable warnings
  /\[vite\]\s*failed to connect to websocket/i,
  /\bvite-plugin-react\b/i,
  /\bpush service not available\b/i,
  /failed to construct ['"]websocket['"][\s\S]*(?:localhost:undefined|@vite\/client)/i,

  // 5. Local browser tab lock contention info from @supabase/gotrue-js
  /@supabase\/gotrue-js[\s\S]*\b(?:orphaned lock|lock:sb-)/i,

  // 6. External legacy ERP zombie client polling faults (strictly tagged [API Gateway] + [ClientFault] + specific external tag)
  /\[API Gateway\][\s\S]*\[ClientFault\][\s\S]*\[(?:INSTANCE_NOT_FOUND|ROUTE_NOT_FOUND|APIKEY_STRIPPED_OR_MISSING|INVALID_APIKEY|INSTANCE_DISCONNECTED)\]/i,

  // 7. DevLogger internal telemetry wait status & iOS WebKit EmptyRanges polyfill notice
  /^\[DevLogger\]\s*Telemetria (?:temporariamente|em espera)/i,
  /\bEmptyRanges\b/,

  // 8. Routine React dev warning on controlled/uncontrolled input hydration & WaCalls local UI debug store
  /^Warning:\s*A component is changing an uncontrolled input/i,
  /^\[useWaCallsStore\]/i,

  // 9. Routine self-healing workspace channel filters & background Auth-Refresh / Aux-Channel recovery notices
  /\[ChatDashboard\]\s*(?:activeChannelFilter|selectedChannelFilters)\b[\s\S]*Resetando filtros/i,
  /\[chatStore\]\s*Filtro de canal órfão de outro tenant detectado/i,
  /\[Supabase Cloud\]\s*Oscilação de rede detectada no servidor Supabase \(Auth Refresh\)\. Auto-recuperando/i,
  /\[Realtime Aux Channel\]\s*Canal secundário[\s\S]*permanece 100% ativo/i,

  // 10. Normal WhatsApp contact avatar/status privacy rejections (legacy persisted rows) & single-blip Realtime auto-reconnect notices
  /Erro no método socket ["'](?:profilePictureUrl|fetchStatus)["'][\s\S]*\b(?:not-authorized|not authorized|item-not-found|item_not_found|forbidden|bad-request|no-profile-picture)\b/i,
  /\[Realtime (?:Labels Channel|Inbox Broadcast|Main Channel)\][\s\S]*(?:CHANNEL_ERROR|TIMED_OUT)[\s\S]*(?:Reconectando em|Auto-reparo iniciado|permanecem 100% ativos)/i
];

const PROFILE_PICTURE_PRIVACY_NOISE_RE =
  /Erro no método socket ["'](?:profilePictureUrl|fetchStatus)["'][\s\S]*\b(?:not-authorized|not authorized|item-not-found|item_not_found|forbidden|bad-request|no-profile-picture)\b/i;

export interface NoiseCheckInput {
  message?: string | null;
  stackOrSource?: string | null;
  level?: string | null;
  subsystem?: string | null;
  code?: string | null;
  url?: string | null;
}

/**
 * Determines whether a log/event is purely harmless protocol or dev-environment noise.
 */
export function shouldSuppressTelemetryNoise(input: NoiseCheckInput | string): boolean {
  const normalized: NoiseCheckInput =
    typeof input === 'string' ? { message: input } : (input || {});

  const msg = String(normalized.message || '').trim();
  const stackOrSource = String(normalized.stackOrSource || '').trim();
  const code = String(normalized.code || '').trim();

  if (!msg && !code) return true;

  const upperCode = code.toUpperCase();

  // Allow legacy persisted profilePictureUrl privacy rows (even when tagged WABIZ_XMPP_FORBIDDEN)
  // to be suppressed without EVER suppressing WABIZ_FORBIDDEN_NON_BUSINESS or other WABIZ_* errors.
  if (
    upperCode !== 'WABIZ_FORBIDDEN_NON_BUSINESS' &&
    PROFILE_PICTURE_PRIVACY_NOISE_RE.test(msg)
  ) {
    return true;
  }

  // Never suppress explicit structured business/security/schema error codes
  // (allow REALTIME_AUX_* and legacy single-blip REALTIME_{LABELS,INBOX,MAIN}_{CHANNEL_ERROR,TIMED_OUT}
  // to be evaluated against the strict anchored auto-repair patterns in HARMLESS_NOISE_PATTERNS,
  // while REALTIME_PERSISTENT_* and all other REALTIME_* codes immediately return false)
  if (
    code &&
    /^(?:WABIZ_|PGRST(?:204|301|[45]\d\d)|42703|42501|23503|23505|HTTP_TIMEOUT|SUPABASE_RLS|COMPANY_SETTINGS|BAILEYS_|GASTROFOOD_|PIX_|PDV_|REALTIME_(?!AUX_|(?:LABELS|INBOX|MAIN)_(?:CHANNEL_ERROR|TIMED_OUT)$))/.test(
      upperCode
    )
  ) {
    return false;
  }

  // Vite client HMR stack frames without real app frames
  if (/\/@vite\/client\b/i.test(stackOrSource) && /websocket|hmr/i.test(msg)) {
    return true;
  }

  for (const pattern of HARMLESS_NOISE_PATTERNS) {
    if (pattern.test(msg)) {
      return true;
    }
  }

  return false;
}

/**
 * Backwards-compatible helper for Vite dev HMR checks.
 */
export function isDevHmrNoise(message = '', stackOrSource = ''): boolean {
  const m = String(message || '');
  const s = String(stackOrSource || '');
  return (
    /\[vite\]\s*failed to connect to websocket/i.test(m) ||
    /\bvite-plugin-react\b/i.test(m) ||
    /\bpush service not available\b/i.test(m) ||
    /\/@vite\/client\b/i.test(s) ||
    (/failed to construct ['"]websocket['"]/i.test(m) &&
      (/localhost:undefined/i.test(m) || /@vite/i.test(s)))
  );
}

export interface InferSubsystemInput {
  explicitSubsystem?: string | null;
  message?: string | null;
  source?: string | null;
  url?: string | null;
  code?: string | null;
}

/**
 * Classifies any frontend or backend event into one of the 11 first-class 360° subsystems.
 */
export function inferSubsystem(input: InferSubsystemInput): TelemetrySubsystem {
  if (isValidSubsystem(input.explicitSubsystem)) {
    return input.explicitSubsystem;
  }

  const combined = [
    input.code || '',
    input.url || '',
    input.source || '',
    input.message || ''
  ]
    .join(' ')
    .toLowerCase();

  if (
    /\bticket[_-]?auto[_-]?resolve\b|\/tickets\/auto-resolve|autoresolve/.test(combined)
  ) {
    return 'TICKET_AUTORESOLVE';
  }

  if (/\bpix_payment_links\b|\/api\/v1\/pix\/|\bpix\b.*(?:emv|qrcode|brcode|txid|payload|checkout)/.test(combined)) {
    return 'PIX';
  }

  if (
    /\bgastrofood\b|cardapio|test-cardapio|clear-cardapio-cache|produtopdvservice|produtocardapioservice|nuvem\/produto/.test(
      combined
    )
  ) {
    return 'GASTROFOOD';
  }

  if (
    /\bpdv\b|\bkds\b|courier|motoboy|entregador|cash-reconciliation|cash_reconciliation|confer[êe]ncia caixa/.test(
      combined
    )
  ) {
    return 'PDV_BRIDGE';
  }

  if (
    /\bwa_outgoing_messages\b|queueprocessor|outbox|fast-path|falha de envio whatsapp|sendhumanmessage/.test(
      combined
    )
  ) {
    return 'OUTBOX_QUEUE';
  }

  if (
    /\bwabiz_|updatebusinessprofile|getbusinessprofile|\/api\/v1\/instances\/|baileys|xmpp|w:biz|qrcode|pairing-code|sessionmanager|sock\.|whatsapp/.test(
      combined
    )
  ) {
    return 'BAILEYS_XMPP';
  }

  if (
    /\brealtime\b|channel_error|supabase_realtime|realtimepublisher|websocket/.test(combined)
  ) {
    return 'REALTIME';
  }

  if (
    /\bpgrst\d*\b|\b(?:42703|42501|23503|23505)\b|supabase\.co\/rest\/v1|schema cache|could not query the database|row-level security|\brls\b|supabase rest|companies_tenant_isolation/.test(
      combined
    )
  ) {
    return 'SUPABASE_RLS';
  }

  if (
    /\bcrm-copilot\b|copilot|automationworker|gemini|generativelanguage|\/api\/v1\/knowledge\/|\/api\/v1\/bots\/|rag\b|flowengine|typebot|prompt|totem/.test(
      combined
    )
  ) {
    return 'AUTOMATION_AI';
  }

  if (
    /\/api\/v1\/|http error \d{3}|http_timeout|fetch \(|api gateway|status http \d{3}/.test(
      combined
    )
  ) {
    return 'API_GATEWAY';
  }

  return 'REACT_UI';
}

export interface FingerprintInput {
  subsystem?: string | null;
  level?: string | null;
  method?: string | null;
  url?: string | null;
  httpStatus?: number | string | null;
  code?: string | null;
  message?: string | null;
  source?: string | null;
}

/**
 * Normalizes URLs and dynamic timestamps/IDs to build a stable per-error deduplication fingerprint.
 */
export function normalizeEndpointForFingerprint(rawUrl?: string | null): string {
  if (!rawUrl) return '';
  try {
    const parsed = rawUrl.startsWith('http://') || rawUrl.startsWith('https://')
      ? new URL(rawUrl)
      : new URL(rawUrl, 'http://local.chatboot');
    // Strip volatile cache-busting query params while preserving PostgREST table path
    return parsed.pathname.replace(/\/+$/, '');
  } catch {
    return String(rawUrl).split('?')[0].replace(/\/+$/, '');
  }
}

export function buildTelemetryFingerprint(input: FingerprintInput): string {
  const sub = String(input.subsystem || '').toUpperCase() || 'GENERIC';
  const lvl = String(input.level || 'error').toLowerCase();
  const code = String(input.code || '').toUpperCase();

  // Domain-specific business codes coalesce cleanly across fetch_interceptor, ui_handler, and backend_sync
  const isDomainSpecificBusinessCode =
    Boolean(code) &&
    /^(?:WABIZ_|COMPANY_SETTINGS_|GASTROFOOD_|PIX_|WA_CONNECTION_EVENT_|DEVLOGGER_AI_)/.test(code);

  if (isDomainSpecificBusinessCode) {
    return [sub, 'DOMAIN_CODE', code].join('|');
  }

  const method = String(input.method || '').toUpperCase();
  const path = normalizeEndpointForFingerprint(input.url);
  const status = input.httpStatus !== undefined && input.httpStatus !== null ? String(input.httpStatus) : '';

  const cleanMsg = String(input.message || '')
    .trim()
    // Strip ISO timestamps
    .replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?/g, '<TS>')
    // Strip HH:MM:SS timestamps
    .replace(/\b\d{2}:\d{2}:\d{2}\b/g, '<TIME>')
    // Strip volatile latency numbers like "(342ms)" or "RTT: 128ms" while keeping status codes
    .replace(/\b\d+\s*ms\b/gi, '<MS>')
    .slice(0, 240);

  return [sub, lvl, method, path, status, code, cleanMsg].join('|');
}
