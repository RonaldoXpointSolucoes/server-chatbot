/**
 * GET /api/auth/google-start
 * 1-Click Google OAuth2 Initiator (3-Provider Cascade):
 *   1. Direct Google OAuth2 (`GOOGLE_CLIENT_ID` + `GOOGLE_CLIENT_SECRET`) -> 302 `accounts.google.com`
 *   2. Appwrite OAuth2 Token Flow (`APPWRITE_ENDPOINT` + `APPWRITE_PROJECT_ID`) -> 302 `accounts.google.com`
 *   3. Supabase GoTrue OAuth2 (`external.google === true` on `/auth/v1/settings`) -> 302 `/auth/v1/authorize`
 *   4. Branded Diagnostic Card (zero manual email input, zero raw JSON error dump)
 */

import {
  buildSetupDiagnosticHtml,
  resolveOAuthSigningSecret,
  resolvePublicOrigin,
  sanitizeReturnToPath,
  serializeStateCookie,
  signOAuthStateHmac
} from '../../src/utils/googleOAuthServerCore.mjs';

function cleanEnv(val) {
  return typeof val === 'string' ? val.trim() : '';
}

export default async function handler(req, res) {
  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    return res.end();
  }

  if (req.method !== 'GET') {
    res.statusCode = 405;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    return res.end(JSON.stringify({ error: 'Method Not Allowed' }));
  }

  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');

  const origin = resolvePublicOrigin(req.headers);
  const isSecure = origin.startsWith('https://');
  const reqUrl = new URL(req.url || '/api/auth/google-start', origin);

  const rawMode = reqUrl.searchParams.get('mode') || 'popup';
  const deliveryMode =
    rawMode === 'redirect' || reqUrl.searchParams.get('delivery') === 'redirect'
      ? 'redirect'
      : 'popup';

  const rawIntent =
    rawMode === 'login' || rawMode === 'link_user' || rawMode === 'link_self'
      ? rawMode
      : reqUrl.searchParams.get('intent') || reqUrl.searchParams.get('oauth_mode') || 'login';

  const intentMode =
    rawIntent === 'link_user' || rawIntent === 'link_self' ? rawIntent : 'login';

  const defaultReturnPath =
    intentMode === 'link_user'
      ? '/settings/agents'
      : intentMode === 'link_self'
        ? '/settings/account'
        : '/login';

  const returnTo = sanitizeReturnToPath(
    reqUrl.searchParams.get('returnTo') || reqUrl.searchParams.get('return_to'),
    defaultReturnPath
  );
  const tenantId =
    reqUrl.searchParams.get('tenantId') || reqUrl.searchParams.get('tenant_id') || null;
  const targetUserId =
    reqUrl.searchParams.get('targetUserId') || reqUrl.searchParams.get('target_user_id') || null;

  const secret = resolveOAuthSigningSecret(process.env);
  const callbackUrl = `${origin}/api/auth/google-callback`;

  // --------------------------------------------------------------------------
  // (a) Direct Google OAuth2 (`GOOGLE_CLIENT_ID` & `GOOGLE_CLIENT_SECRET`)
  // --------------------------------------------------------------------------
  const googleClientId = cleanEnv(process.env.GOOGLE_CLIENT_ID);
  const googleClientSecret = cleanEnv(process.env.GOOGLE_CLIENT_SECRET);

  if (googleClientId && googleClientSecret) {
    const stateToken = signOAuthStateHmac(
      {
        provider: 'google_direct',
        deliveryMode,
        mode: intentMode,
        tenantId,
        targetUserId,
        returnTo,
        origin
      },
      secret
    );

    const googleAuthUrl = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    googleAuthUrl.searchParams.set('client_id', googleClientId);
    googleAuthUrl.searchParams.set('redirect_uri', callbackUrl);
    googleAuthUrl.searchParams.set('response_type', 'code');
    googleAuthUrl.searchParams.set('scope', 'openid email profile');
    googleAuthUrl.searchParams.set('prompt', 'select_account');
    googleAuthUrl.searchParams.set('access_type', 'offline');
    googleAuthUrl.searchParams.set('state', stateToken);

    res.setHeader('Set-Cookie', serializeStateCookie(stateToken, isSecure));
    res.statusCode = 302;
    res.setHeader('Location', googleAuthUrl.toString());
    return res.end();
  }

  // --------------------------------------------------------------------------
  // (b) Appwrite OAuth2 Token Flow (`APPWRITE_ENDPOINT` & `APPWRITE_PROJECT_ID`)
  // --------------------------------------------------------------------------
  const appwriteEndpoint = cleanEnv(
    process.env.APPWRITE_ENDPOINT || process.env.VITE_APPWRITE_ENDPOINT
  ).replace(/\/+$/, '');
  const appwriteProjectId = cleanEnv(
    process.env.APPWRITE_PROJECT_ID || process.env.VITE_APPWRITE_PROJECT_ID
  );

  if (appwriteEndpoint && appwriteProjectId) {
    const stateToken = signOAuthStateHmac(
      {
        provider: 'appwrite',
        deliveryMode,
        mode: intentMode,
        tenantId,
        targetUserId,
        returnTo,
        origin
      },
      secret
    );

    // Clean successUrl without `?state=` query param (CSRF state stays in HttpOnly SameSite=Lax cookie)
    const tokenInitUrl =
      `${appwriteEndpoint}/account/tokens/oauth2/google` +
      `?project=${encodeURIComponent(appwriteProjectId)}` +
      `&success=${encodeURIComponent(callbackUrl)}` +
      `&failure=${encodeURIComponent(`${callbackUrl}?oauth_error=1`)}`;

    try {
      const awRes = await fetch(tokenInitUrl, { redirect: 'manual' });
      const redirectLocation = awRes.headers.get('location');
      if (awRes.status >= 300 && awRes.status < 400 && redirectLocation) {
        res.setHeader('Set-Cookie', serializeStateCookie(stateToken, isSecure));
        res.statusCode = 302;
        res.setHeader('Location', redirectLocation);
        return res.end();
      }

      if (awRes.status === 400) {
        const hostname = new URL(origin).hostname;
        res.statusCode = 200;
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        return res.end(
          buildSetupDiagnosticHtml({
            origin,
            deliveryMode,
            returnTo,
            reason: `O Appwrite rejeitou o domínio "${hostname}" (HTTP 400 Invalid success param). Cadastre "${hostname}" em Appwrite Console ➔ Project ➔ Overview ➔ Platforms ➔ Web App.`
          })
        );
      }
    } catch {
      // fall through to Supabase check
    }
  }

  // --------------------------------------------------------------------------
  // (c) Supabase Auth Google Provider (`external.google === true`)
  // --------------------------------------------------------------------------
  const supabaseUrl = cleanEnv(
    process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL
  ).replace(/\/+$/, '');
  const supabaseAnonKey = cleanEnv(
    process.env.VITE_SUPABASE_ANON_KEY || process.env.SUPABASE_ANON_KEY
  );

  if (supabaseUrl) {
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 3500);
      const settingsRes = await fetch(`${supabaseUrl}/auth/v1/settings`, {
        method: 'GET',
        headers: supabaseAnonKey ? { apikey: supabaseAnonKey } : {},
        signal: controller.signal
      }).finally(() => clearTimeout(timeout));

      if (settingsRes.ok) {
        const settingsData = await settingsRes.json().catch(() => null);
        if (settingsData?.external?.google === true) {
          const clientCb = new URL(returnTo, origin);
          clientCb.searchParams.set('tenant_oauth', '1');
          clientCb.searchParams.set('oauth_mode', intentMode);
          if (tenantId) clientCb.searchParams.set('tenant_id', tenantId);
          if (targetUserId) clientCb.searchParams.set('target_user_id', targetUserId);

          const supaAuthorize =
            `${supabaseUrl}/auth/v1/authorize?provider=google` +
            `&redirect_to=${encodeURIComponent(clientCb.toString())}` +
            `&prompt=select_account` +
            `&access_type=offline`;

          res.statusCode = 302;
          res.setHeader('Location', supaAuthorize);
          return res.end();
        }
      }
    } catch {
      // fall through to clean setup diagnostic card
    }
  }

  // --------------------------------------------------------------------------
  // (d) Clean Branded Diagnostic / Relay Page (Zero manual email input!)
  // --------------------------------------------------------------------------
  res.statusCode = 200;
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  return res.end(
    buildSetupDiagnosticHtml({
      origin,
      deliveryMode,
      returnTo
    })
  );
}
