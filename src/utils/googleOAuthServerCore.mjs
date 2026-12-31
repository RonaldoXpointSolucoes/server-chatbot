/**
 * Pure Node ESM Server Core for 1-Click Google OAuth2 (`/api/auth/google-*`).
 * Implements reverse-proxy origin validation, anti-open-redirect path sanitization,
 * timing-safe HMAC-SHA256 CSRF state & short-lived verified identity tickets,
 * and `\u003c`-escaped XSS-proof popup relay HTML.
 */

import crypto from 'node:crypto';

export const GOOGLE_OAUTH_STATE_COOKIE = 'xpoint_google_oauth_state';
export const TENANT_GOOGLE_OAUTH_CHANNEL_NAME = 'xpoint_tenant_google_oauth_channel';
export const TENANT_GOOGLE_OAUTH_RESULT_KEY = 'tenant_google_oauth_result';
export const VERIFIED_GOOGLE_TICKET_PREFIX = 'xpgt_v1.';
export const DEFAULT_STATE_TTL_MS = 10 * 60 * 1000;
export const DEFAULT_TICKET_TTL_MS = 5 * 60 * 1000;

const VALID_HOST_REGEX = /^[a-zA-Z0-9.-]+(?::\d{1,5})?$/;
const VALID_PROTO_REGEX = /^(https|http)$/i;

function firstHeaderToken(rawHeaderVal) {
  if (Array.isArray(rawHeaderVal)) {
    return firstHeaderToken(rawHeaderVal[0]);
  }
  if (typeof rawHeaderVal !== 'string') return '';
  return rawHeaderVal.split(',')[0].trim();
}

function isValidHostToken(host) {
  if (!host || typeof host !== 'string') return false;
  if (host.length > 255) return false;
  if (host.includes('..') || host.startsWith('.') || host.startsWith('-')) return false;
  return VALID_HOST_REGEX.test(host);
}

function isLoopbackHost(host) {
  const hostnameOnly = String(host || '').split(':')[0].toLowerCase();
  return hostnameOnly === 'localhost' || hostnameOnly === '127.0.0.1';
}

/**
 * Resolves the canonical public origin behind reverse proxies (Vercel, Coolify, Traefik, Nginx).
 * Validates `x-forwarded-host` / `host` and `x-forwarded-proto` strictly by regex to block
 * Host-Header Injection and prevent `localhost` leaks in production `redirect_uri`.
 */
export function resolvePublicOrigin(headers = {}, fallbackOrigin = 'http://localhost:5173') {
  const hdrs = headers && typeof headers === 'object' ? headers : {};

  let safeFallback = 'http://localhost:5173';
  if (typeof fallbackOrigin === 'string' && fallbackOrigin.trim()) {
    try {
      const parsedFb = new URL(fallbackOrigin.trim());
      if (
        (parsedFb.protocol === 'https:' || parsedFb.protocol === 'http:') &&
        isValidHostToken(parsedFb.host)
      ) {
        safeFallback = `${parsedFb.protocol}//${parsedFb.host}`;
      }
    } catch {
      // keep default safeFallback
    }
  }

  const forwardedHost = firstHeaderToken(
    hdrs['x-forwarded-host'] ?? hdrs['X-Forwarded-Host']
  );
  const directHost = firstHeaderToken(hdrs.host ?? hdrs.Host);
  const candidateHost = isValidHostToken(forwardedHost)
    ? forwardedHost
    : isValidHostToken(directHost)
      ? directHost
      : '';

  if (!candidateHost) {
    return safeFallback;
  }

  const rawProto = firstHeaderToken(
    hdrs['x-forwarded-proto'] ?? hdrs['X-Forwarded-Proto']
  );
  let proto = '';
  if (VALID_PROTO_REGEX.test(rawProto)) {
    proto = rawProto.toLowerCase();
  } else {
    proto = isLoopbackHost(candidateHost) ? 'http' : 'https';
  }

  // Upgrade non-loopback hosts to https when behind TLS-terminating edge proxies
  if (!isLoopbackHost(candidateHost) && proto !== 'https' && !rawProto) {
    proto = 'https';
  }

  return `${proto}://${candidateHost}`;
}

/**
 * Sanitizes `returnTo` paths against Open Redirects and URI scheme injection.
 * Accepts ONLY single-leading-slash relative paths (`/...`) and rejects `//`, `/\`,
 * `http:`, `https:`, `javascript:`, `data:`, and control characters.
 */
export function sanitizeReturnToPath(rawPath, fallbackPath = '/') {
  const safeFallback =
    typeof fallbackPath === 'string' &&
    fallbackPath.startsWith('/') &&
    !fallbackPath.startsWith('//') &&
    !fallbackPath.startsWith('/\\') &&
    !/[\u0000-\u001F\u007F\\]/.test(fallbackPath)
      ? fallbackPath
      : '/';

  if (typeof rawPath !== 'string') {
    return safeFallback;
  }

  const trimmed = rawPath.trim();
  if (!trimmed) {
    return safeFallback;
  }

  if (/[\u0000-\u001F\u007F\\]/.test(trimmed)) {
    return safeFallback;
  }

  if (!trimmed.startsWith('/') || trimmed.startsWith('//')) {
    return safeFallback;
  }

  const pathPart = trimmed.split(/[?#]/)[0] || '/';
  if (/^\/+[a-zA-Z][a-zA-Z0-9+.-]*:/.test(pathPart)) {
    return safeFallback;
  }

  return trimmed;
}

/**
 * Resolves the server-side HMAC signing secret from environment variables.
 */
export function resolveOAuthSigningSecret(env = process.env) {
  const source = env && typeof env === 'object' ? env : {};
  const secret = String(
    source.GOOGLE_OAUTH_STATE_SECRET ||
      source.SUPABASE_SERVICE_ROLE_KEY ||
      source.VITE_SUPABASE_SERVICE_ROLE_KEY ||
      source.GOOGLE_CLIENT_SECRET ||
      ''
  ).trim();

  if (secret) return secret;

  // Deterministic per-process fallback only when no env secret exists in local dev
  return 'xpoint-local-dev-oauth-hmac-fallback-secret-do-not-use-in-prod';
}

function computeHmacBase64Url(payloadB64, secret) {
  return crypto.createHmac('sha256', secret).update(payloadB64, 'utf8').digest('base64url');
}

function timingSafeCompareStrings(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) {
    return false;
  }
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) {
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Signs an OAuth CSRF `state` payload with HMAC-SHA256 (`<payloadBase64Url>.<hmacBase64Url>`).
 */
export function signOAuthStateHmac(payload, secret, options = {}) {
  if (!secret || typeof secret !== 'string' || !secret.trim()) {
    throw new Error('Segredo HMAC ausente para assinar state OAuth.');
  }
  const nowMs = typeof options.nowMs === 'number' ? options.nowMs : Date.now();
  const ttlMs = typeof options.ttlMs === 'number' && options.ttlMs > 0
    ? options.ttlMs
    : DEFAULT_STATE_TTL_MS;

  const cleanPayload = {
    nonce:
      typeof payload?.nonce === 'string' && payload.nonce.trim()
        ? payload.nonce.trim()
        : crypto.randomBytes(16).toString('hex'),
    provider: String(payload?.provider || 'google_direct'),
    deliveryMode: payload?.deliveryMode === 'redirect' ? 'redirect' : 'popup',
    mode:
      payload?.mode === 'link_user' || payload?.mode === 'link_self'
        ? payload.mode
        : 'login',
    tenantId: payload?.tenantId ? String(payload.tenantId).trim() : null,
    targetUserId: payload?.targetUserId ? String(payload.targetUserId).trim() : null,
    returnTo: sanitizeReturnToPath(payload?.returnTo, '/'),
    origin: typeof payload?.origin === 'string' ? payload.origin : '',
    iat: nowMs,
    exp: typeof payload?.exp === 'number' ? payload.exp : nowMs + ttlMs
  };

  const payloadB64 = Buffer.from(JSON.stringify(cleanPayload), 'utf8').toString('base64url');
  const sigB64 = computeHmacBase64Url(payloadB64, secret);
  return `${payloadB64}.${sigB64}`;
}

/**
 * Verifies an HMAC-SHA256 OAuth `state` token using `crypto.timingSafeEqual` and checks expiration.
 */
export function verifyOAuthStateHmac(token, secret, options = {}) {
  if (!secret || typeof secret !== 'string' || !secret.trim()) {
    return { valid: false, error: 'Segredo HMAC ausente no servidor.', payload: null };
  }
  if (typeof token !== 'string' || !token.includes('.')) {
    return { valid: false, error: 'Parâmetro state OAuth ausente ou malformado.', payload: null };
  }

  const parts = token.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    return { valid: false, error: 'Formato inválido de token state OAuth.', payload: null };
  }

  const [payloadB64, providedSig] = parts;
  const expectedSig = computeHmacBase64Url(payloadB64, secret);
  if (!timingSafeCompareStrings(providedSig, expectedSig)) {
    return { valid: false, error: 'Assinatura CSRF state inválida.', payload: null };
  }

  let parsed;
  try {
    parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
  } catch {
    return { valid: false, error: 'Carga JSON do state OAuth corrompida.', payload: null };
  }

  if (!parsed || typeof parsed !== 'object') {
    return { valid: false, error: 'Estrutura de state OAuth inválida.', payload: null };
  }

  const nowMs = typeof options.nowMs === 'number' ? options.nowMs : Date.now();
  if (typeof parsed.exp === 'number' && nowMs > parsed.exp) {
    return { valid: false, error: 'Sessão de login Google expirada. Tente novamente.', payload: null };
  }

  return {
    valid: true,
    error: null,
    payload: {
      ...parsed,
      returnTo: sanitizeReturnToPath(parsed.returnTo, '/')
    }
  };
}

/**
 * Mints a short-lived (5-minute) HMAC-SHA256 signed identity ticket (`xpgt_v1.<payload>.<sig>`)
 * after server-side Google or Appwrite OAuth2 verification.
 */
export function signVerifiedGoogleTicket(identity, secret, options = {}) {
  if (!secret || typeof secret !== 'string' || !secret.trim()) {
    throw new Error('Segredo HMAC ausente para emitir ticket Google verificado.');
  }
  const email = String(identity?.email || '').trim().toLowerCase();
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error('E-mail Google inválido ao assinar ticket verificado.');
  }
  if (identity?.emailVerified === false) {
    throw new Error('Conta Google com e-mail não verificado.');
  }

  const nowMs = typeof options.nowMs === 'number' ? options.nowMs : Date.now();
  const ttlMs = typeof options.ttlMs === 'number' && options.ttlMs > 0
    ? options.ttlMs
    : DEFAULT_TICKET_TTL_MS;

  const googleSub =
    identity?.googleSub !== null &&
    identity?.googleSub !== undefined &&
    String(identity.googleSub).trim()
      ? String(identity.googleSub).trim()
      : null;

  const claims = {
    typ: 'xpoint_verified_google_ticket_v1',
    authUserId:
      typeof identity?.authUserId === 'string' && identity.authUserId.trim()
        ? identity.authUserId.trim()
        : `google:${googleSub || email}`,
    email,
    emailVerified: true,
    googleSub,
    fullName:
      identity?.fullName && String(identity.fullName).trim()
        ? String(identity.fullName).trim()
        : null,
    avatarUrl:
      identity?.avatarUrl && String(identity.avatarUrl).trim()
        ? String(identity.avatarUrl).trim()
        : null,
    mode:
      identity?.mode === 'link_user' || identity?.mode === 'link_self'
        ? identity.mode
        : 'login',
    tenantId: identity?.tenantId ? String(identity.tenantId).trim() : null,
    targetUserId: identity?.targetUserId ? String(identity.targetUserId).trim() : null,
    returnTo: sanitizeReturnToPath(identity?.returnTo, '/'),
    iat: nowMs,
    exp: typeof identity?.exp === 'number' ? identity.exp : nowMs + ttlMs
  };

  const payloadB64 = Buffer.from(JSON.stringify(claims), 'utf8').toString('base64url');
  const sigB64 = computeHmacBase64Url(payloadB64, secret);
  return `${VERIFIED_GOOGLE_TICKET_PREFIX}${payloadB64}.${sigB64}`;
}

/**
 * Verifies a `xpgt_v1.<payload>.<sig>` Google identity ticket using `crypto.timingSafeEqual`.
 */
export function verifyGoogleTicket(ticket, secret, options = {}) {
  if (!secret || typeof secret !== 'string' || !secret.trim()) {
    return { valid: false, error: 'Segredo de verificação ausente no servidor.', identity: null };
  }
  if (typeof ticket !== 'string' || !ticket.startsWith(VERIFIED_GOOGLE_TICKET_PREFIX)) {
    return { valid: false, error: 'Ticket Google OAuth inválido ou malformado.', identity: null };
  }

  const rawBody = ticket.slice(VERIFIED_GOOGLE_TICKET_PREFIX.length);
  const parts = rawBody.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    return { valid: false, error: 'Estrutura de ticket Google inválida.', identity: null };
  }

  const [payloadB64, providedSig] = parts;
  const expectedSig = computeHmacBase64Url(payloadB64, secret);
  if (!timingSafeCompareStrings(providedSig, expectedSig)) {
    return { valid: false, error: 'Assinatura criptográfica do ticket Google inválida.', identity: null };
  }

  let claims;
  try {
    claims = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
  } catch {
    return { valid: false, error: 'Dados do ticket Google corrompidos.', identity: null };
  }

  if (
    !claims ||
    claims.typ !== 'xpoint_verified_google_ticket_v1' ||
    claims.emailVerified !== true ||
    typeof claims.email !== 'string' ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(claims.email)
  ) {
    return { valid: false, error: 'Identidade Google ausente ou não verificada no ticket.', identity: null };
  }

  const nowMs = typeof options.nowMs === 'number' ? options.nowMs : Date.now();
  if (typeof claims.exp !== 'number' || nowMs > claims.exp) {
    return { valid: false, error: 'Ticket de autenticação Google expirado.', identity: null };
  }

  return {
    valid: true,
    error: null,
    identity: {
      authUserId: String(claims.authUserId),
      email: claims.email.trim().toLowerCase(),
      emailVerified: true,
      googleSub: claims.googleSub ?? null,
      fullName: claims.fullName ?? null,
      avatarUrl: claims.avatarUrl ?? null,
      mode: claims.mode || 'login',
      tenantId: claims.tenantId ?? null,
      targetUserId: claims.targetUserId ?? null,
      returnTo: sanitizeReturnToPath(claims.returnTo, '/')
    }
  };
}

export function parseCookieHeader(cookieHeader) {
  const out = {};
  if (typeof cookieHeader !== 'string' || !cookieHeader.trim()) return out;
  for (const pair of cookieHeader.split(';')) {
    const idx = pair.indexOf('=');
    if (idx === -1) continue;
    const key = pair.slice(0, idx).trim();
    const val = pair.slice(idx + 1).trim();
    if (!key) continue;
    try {
      out[key] = decodeURIComponent(val);
    } catch {
      out[key] = val;
    }
  }
  return out;
}

export function serializeStateCookie(stateToken, isSecure = true) {
  const attrs = [
    `${GOOGLE_OAUTH_STATE_COOKIE}=${encodeURIComponent(stateToken)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=600'
  ];
  if (isSecure) attrs.push('Secure');
  return attrs.join('; ');
}

export function clearStateCookie(isSecure = true) {
  const attrs = [
    `${GOOGLE_OAUTH_STATE_COOKIE}=`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=0'
  ];
  if (isSecure) attrs.push('Secure');
  return attrs.join('; ');
}

/**
 * Escapes `<`, `>`, `&`, U+2028, and U+2029 inside serialized JSON for safe embedding in `<script>`.
 */
export function escapeJsonForInlineScript(value) {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function escapeHtmlText(raw) {
  return String(raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Builds the XSS-hardened popup callback HTML (`\u003c` escaped JSON) that broadcasts
 * the OAuth envelope via `postMessage`, `BroadcastChannel`, and `localStorage`, then closes the popup.
 */
export function buildPopupRelayHtml(envelope) {
  const safeJson = escapeJsonForInlineScript(envelope);
  const isError = envelope?.type === 'XPOINT_TENANT_GOOGLE_OAUTH_ERROR';
  const titleText = isError
    ? 'Não foi possível concluir o login Google'
    : 'Conta Google verificada com sucesso!';
  const subtitleText = isError
    ? String(envelope?.error || 'Retornando para o aplicativo...')
    : 'Retornando automaticamente para sua sessão segura...';

  return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtmlText(titleText)}</title>
  <style>
    body { margin: 0; min-height: 100vh; display: flex; align-items: center; justify-content: center; background: #0f172a; color: #f8fafc; font-family: system-ui, -apple-system, sans-serif; padding: 24px; box-sizing: border-box; }
    .card { max-width: 400px; width: 100%; background: #1e293b; border: 1px solid rgba(255,255,255,0.1); border-radius: 20px; padding: 28px; text-align: center; box-shadow: 0 25px 50px -12px rgba(0,0,0,0.5); }
    h1 { font-size: 18px; margin: 0 0 8px; }
    p { font-size: 13px; color: #94a3b8; margin: 0 0 20px; line-height: 1.5; }
    button { background: #10b981; color: #fff; border: 0; border-radius: 12px; padding: 10px 20px; font-size: 13px; font-weight: 600; cursor: pointer; }
  </style>
</head>
<body>
  <div class="card">
    <h1>${escapeHtmlText(titleText)}</h1>
    <p>${escapeHtmlText(subtitleText)}</p>
    <button type="button" onclick="window.close()">Concluído • Fechar janela</button>
  </div>
  <script>
    (function () {
      var envelope = ${safeJson};
      try {
        if (window.opener && window.opener !== window) {
          window.opener.postMessage(envelope, window.location.origin);
        }
      } catch (e) {}
      try {
        if (typeof BroadcastChannel !== 'undefined') {
          var bc = new BroadcastChannel('${TENANT_GOOGLE_OAUTH_CHANNEL_NAME}');
          bc.postMessage(envelope);
          bc.close();
        }
      } catch (e) {}
      try {
        localStorage.setItem('${TENANT_GOOGLE_OAUTH_RESULT_KEY}', JSON.stringify(envelope));
      } catch (e) {}
      setTimeout(function () {
        try { window.close(); } catch (e) {}
      }, 80);
    })();
  </script>
</body>
</html>`;
}

/**
 * Branded setup diagnostic page when cloud Google OAuth credentials are not yet enabled.
 * Strictly zero manual email input and zero raw JSON dumps.
 */
export function buildSetupDiagnosticHtml({
  origin,
  deliveryMode = 'popup',
  returnTo = '/login',
  reason = ''
}) {
  const safeReturn = sanitizeReturnToPath(returnTo, '/login');
  const callbackUrl = `${origin}/api/auth/google-callback`;
  const errorEnvelope = {
    type: 'XPOINT_TENANT_GOOGLE_OAUTH_ERROR',
    error:
      reason ||
      `Provedor Google OAuth pendente de ativação no ambiente (${callbackUrl}). Habilite Google em Supabase Auth > Providers ou configure GOOGLE_CLIENT_ID e GOOGLE_CLIENT_SECRET.`,
    ts: Date.now()
  };
  const safeJson = escapeJsonForInlineScript(errorEnvelope);

  return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Configuração Google OAuth 1-Clique</title>
  <style>
    body { margin: 0; min-height: 100vh; display: flex; align-items: center; justify-content: center; background: #0f172a; color: #f8fafc; font-family: system-ui, -apple-system, sans-serif; padding: 20px; box-sizing: border-box; }
    .card { max-width: 470px; width: 100%; background: #1e293b; border: 1px solid rgba(255,255,255,0.12); border-radius: 20px; padding: 26px; box-shadow: 0 25px 50px -12px rgba(0,0,0,0.5); }
    .tag { display: inline-block; background: rgba(245,158,11,0.15); color: #fbbf24; border: 1px solid rgba(245,158,11,0.35); border-radius: 999px; font-size: 11px; font-weight: 700; padding: 4px 10px; margin-bottom: 12px; }
    h1 { font-size: 18px; margin: 0 0 10px; }
    p, li { font-size: 13px; color: #cbd5e1; line-height: 1.55; }
    ol { padding-left: 18px; margin: 12px 0 18px; }
    code { display: block; margin-top: 6px; padding: 8px 10px; background: #0f172a; border-radius: 10px; color: #38bdf8; font-size: 12px; word-break: break-all; }
    .actions { display: flex; justify-content: flex-end; gap: 10px; margin-top: 18px; }
    button, a.btn { background: #3b82f6; color: #fff; text-decoration: none; border: 0; border-radius: 12px; padding: 10px 18px; font-size: 13px; font-weight: 600; cursor: pointer; }
  </style>
</head>
<body>
  <div class="card">
    <span class="tag">Ativação OAuth2 Pendente no Ambiente</span>
    <h1>Conectar Provedor Oficial Google OAuth</h1>
    <p>${escapeHtmlText(
      reason ||
        'Para abrir o seletor oficial de contas do Google em 1 clique, ative uma das opções abaixo no painel de infraestrutura:'
    )}</p>
    <ol>
      <li><strong>Opção A (Vercel Direto):</strong> defina <b>GOOGLE_CLIENT_ID</b> e <b>GOOGLE_CLIENT_SECRET</b> nas variáveis da Vercel com Redirect URI:
        <code>${escapeHtmlText(callbackUrl)}</code>
      </li>
      <li><strong>Opção B (Supabase Auth):</strong> ative <b>Authentication ➔ Providers ➔ Google</b> no painel do Supabase.</li>
    </ol>
    <div class="actions">
      ${
        deliveryMode === 'popup'
          ? '<button type="button" id="closeBtn">Fechar janela</button>'
          : `<a class="btn" href="${escapeHtmlText(safeReturn)}">Voltar ao Login</a>`
      }
    </div>
  </div>
  <script>
    (function () {
      var envelope = ${safeJson};
      var btn = document.getElementById('closeBtn');
      function notifyAndClose() {
        try {
          if (window.opener && window.opener !== window) {
            window.opener.postMessage(envelope, window.location.origin);
          }
        } catch (e) {}
        try {
          if (typeof BroadcastChannel !== 'undefined') {
            var bc = new BroadcastChannel('${TENANT_GOOGLE_OAUTH_CHANNEL_NAME}');
            bc.postMessage(envelope);
            bc.close();
          }
        } catch (e) {}
        try {
          localStorage.setItem('${TENANT_GOOGLE_OAUTH_RESULT_KEY}', JSON.stringify(envelope));
        } catch (e) {}
        try { window.close(); } catch (e) {}
      }
      if (btn) btn.addEventListener('click', notifyAndClose);
    })();
  </script>
</body>
</html>`;
}
