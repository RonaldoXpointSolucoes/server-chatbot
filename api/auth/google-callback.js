/**
 * GET /api/auth/google-callback
 * Validates the `HttpOnly` HMAC `state` cookie (`timingSafeEqual`), exchanges OAuth2 credentials
 * for a server-verified Google identity (Direct Google `code` OR Appwrite `userId` + `secret`),
 * mints a short-lived signed `verifiedTicket`, and either relays via XSS-safe popup HTML
 * or 302-redirects to the sanitized `returnTo` path.
 */

import crypto from 'node:crypto';
import {
  GOOGLE_OAUTH_STATE_COOKIE,
  buildPopupRelayHtml,
  clearStateCookie,
  parseCookieHeader,
  resolveOAuthSigningSecret,
  resolvePublicOrigin,
  sanitizeReturnToPath,
  signVerifiedGoogleTicket,
  verifyOAuthStateHmac
} from '../../src/utils/googleOAuthServerCore.mjs';

function cleanEnv(val) {
  return typeof val === 'string' ? val.trim() : '';
}

function timingSafeEqualStr(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function respondError(res, message, deliveryMode = 'popup', origin = '', returnTo = '/login') {
  if (deliveryMode === 'redirect' && origin) {
    const target = new URL(sanitizeReturnToPath(returnTo, '/login'), origin);
    target.searchParams.set('tenant_oauth', '1');
    target.searchParams.set('error_description', message);
    res.statusCode = 302;
    res.setHeader('Location', target.toString());
    return res.end();
  }

  res.statusCode = 200;
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  return res.end(
    buildPopupRelayHtml({
      type: 'XPOINT_TENANT_GOOGLE_OAUTH_ERROR',
      error: message,
      ts: Date.now()
    })
  );
}

async function exchangeDirectGoogleCode({ code, callbackUrl, clientId, clientSecret }) {
  const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code,
      client_id: clientId,
      client_secret: clientSecret,
      redirect_uri: callbackUrl,
      grant_type: 'authorization_code'
    }).toString()
  });

  if (!tokenRes.ok) {
    throw new Error('Falha ao trocar código de autorização junto ao Google OAuth2.');
  }

  const tokenData = await tokenRes.json();
  const accessToken = String(tokenData?.access_token || '').trim();
  if (!accessToken) {
    throw new Error('Google OAuth2 não retornou um access_token válido.');
  }

  const userRes = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
    method: 'GET',
    headers: { Authorization: `Bearer ${accessToken}` }
  });

  if (!userRes.ok) {
    throw new Error('Falha ao consultar perfil verificado no Google UserInfo.');
  }

  const profile = await userRes.json();
  const email = String(profile?.email || '').trim().toLowerCase();
  if (!email || profile?.email_verified !== true) {
    throw new Error('A Conta Google selecionada não possui e-mail verificado.');
  }

  return {
    authUserId: `google:${profile.sub || email}`,
    email,
    emailVerified: true,
    googleSub: profile.sub ? String(profile.sub) : null,
    fullName: profile.name ? String(profile.name) : null,
    avatarUrl: profile.picture ? String(profile.picture) : null
  };
}

async function exchangeAppwriteToken({ userId, secret, endpoint, projectId }) {
  // Client-scoped token exchange WITHOUT `X-Appwrite-Key` (per google-oauth-one-click spec)
  const sessionRes = await fetch(`${endpoint}/account/sessions/token`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Appwrite-Project': projectId
    },
    body: JSON.stringify({ userId, secret })
  });

  if (!sessionRes.ok) {
    throw new Error('Falha ao validar sessão OAuth2 junto ao Appwrite.');
  }

  const sessionData = await sessionRes.json().catch(() => ({}));
  const setCookies =
    typeof sessionRes.headers.getSetCookie === 'function'
      ? sessionRes.headers.getSetCookie()
      : [];
  const cookieHeader = setCookies
    .map((raw) => String(raw).split(';')[0].trim())
    .filter(Boolean)
    .join('; ');
  const fallbackCookies = sessionRes.headers.get('x-fallback-cookies') || '';

  const accountHeaders = {
    'X-Appwrite-Project': projectId
  };
  if (cookieHeader) {
    accountHeaders.Cookie = cookieHeader;
  } else if (sessionData?.secret) {
    accountHeaders.Cookie = `a_session_${projectId}=${sessionData.secret}`;
  }
  if (fallbackCookies) {
    accountHeaders['X-Fallback-Cookies'] = fallbackCookies;
  }

  try {
    const accRes = await fetch(`${endpoint}/account`, {
      method: 'GET',
      headers: accountHeaders
    });

    if (!accRes.ok) {
      throw new Error('Não foi possível obter a conta Google autenticada no Appwrite.');
    }

    const acc = await accRes.json();
    const email = String(acc?.email || '').trim().toLowerCase();
    if (!email) {
      throw new Error('Conta Appwrite OAuth não retornou um e-mail válido.');
    }

    return {
      authUserId: `appwrite:${acc.$id || userId}`,
      email,
      emailVerified: true,
      googleSub: acc.$id ? String(acc.$id) : String(userId),
      fullName: acc.name ? String(acc.name) : null,
      avatarUrl: null
    };
  } finally {
    // Best-effort cleanup of ephemeral Appwrite session
    fetch(`${endpoint}/account/sessions/current`, {
      method: 'DELETE',
      headers: accountHeaders
    }).catch(() => {});
  }
}

export default async function handler(req, res) {
  if (req.method !== 'GET') {
    res.statusCode = 405;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    return res.end(JSON.stringify({ error: 'Method Not Allowed' }));
  }

  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');

  const origin = resolvePublicOrigin(req.headers);
  const isSecure = origin.startsWith('https://');
  const reqUrl = new URL(req.url || '/api/auth/google-callback', origin);
  const secret = resolveOAuthSigningSecret(process.env);

  const cookies = parseCookieHeader(req.headers.cookie || '');
  const stateCookie = cookies[GOOGLE_OAUTH_STATE_COOKIE] || '';
  res.setHeader('Set-Cookie', clearStateCookie(isSecure));

  const stateVerification = verifyOAuthStateHmac(stateCookie, secret);
  if (!stateVerification.valid || !stateVerification.payload) {
    return respondError(
      res,
      stateVerification.error || 'Sessão OAuth inválida ou expirada (CSRF state).'
    );
  }

  const statePayload = stateVerification.payload;
  const deliveryMode = statePayload.deliveryMode === 'redirect' ? 'redirect' : 'popup';
  const returnTo = sanitizeReturnToPath(statePayload.returnTo, '/login');

  const queryState = reqUrl.searchParams.get('state');
  if (queryState && !timingSafeEqualStr(queryState, stateCookie)) {
    return respondError(
      res,
      'Divergência de estado CSRF na resposta do Google OAuth.',
      deliveryMode,
      origin,
      returnTo
    );
  }

  const providerError =
    reqUrl.searchParams.get('error_description') ||
    reqUrl.searchParams.get('error') ||
    (reqUrl.searchParams.get('oauth_error') ? 'Autenticação Google cancelada ou negada.' : '');

  if (providerError) {
    return respondError(res, providerError, deliveryMode, origin, returnTo);
  }

  try {
    let verifiedProfile = null;
    const code = reqUrl.searchParams.get('code');
    const awUserId = reqUrl.searchParams.get('userId');
    const awSecret = reqUrl.searchParams.get('secret');

    if (code) {
      const googleClientId = cleanEnv(process.env.GOOGLE_CLIENT_ID);
      const googleClientSecret = cleanEnv(process.env.GOOGLE_CLIENT_SECRET);
      if (!googleClientId || !googleClientSecret) {
        throw new Error('Credenciais GOOGLE_CLIENT_ID / SECRET ausentes no servidor.');
      }
      verifiedProfile = await exchangeDirectGoogleCode({
        code,
        callbackUrl: `${origin}/api/auth/google-callback`,
        clientId: googleClientId,
        clientSecret: googleClientSecret
      });
    } else if (awUserId && awSecret) {
      const appwriteEndpoint = cleanEnv(
        process.env.APPWRITE_ENDPOINT || process.env.VITE_APPWRITE_ENDPOINT
      ).replace(/\/+$/, '');
      const appwriteProjectId = cleanEnv(
        process.env.APPWRITE_PROJECT_ID || process.env.VITE_APPWRITE_PROJECT_ID
      );
      if (!appwriteEndpoint || !appwriteProjectId) {
        throw new Error('Configuração Appwrite ausente no servidor.');
      }
      verifiedProfile = await exchangeAppwriteToken({
        userId: awUserId,
        secret: awSecret,
        endpoint: appwriteEndpoint,
        projectId: appwriteProjectId
      });
    } else {
      throw new Error('Parâmetros de retorno OAuth2 ausentes.');
    }

    const verifiedTicket = signVerifiedGoogleTicket(
      {
        ...verifiedProfile,
        mode: statePayload.mode,
        tenantId: statePayload.tenantId,
        targetUserId: statePayload.targetUserId,
        returnTo
      },
      secret
    );

    if (deliveryMode === 'redirect') {
      const redirectTarget = new URL(returnTo, origin);
      redirectTarget.searchParams.set('tenant_oauth', '1');
      redirectTarget.searchParams.set('oauth_mode', statePayload.mode || 'login');
      if (statePayload.tenantId) {
        redirectTarget.searchParams.set('tenant_id', statePayload.tenantId);
      }
      if (statePayload.targetUserId) {
        redirectTarget.searchParams.set('target_user_id', statePayload.targetUserId);
      }
      redirectTarget.searchParams.set('google_ticket', verifiedTicket);

      res.statusCode = 302;
      res.setHeader('Location', redirectTarget.toString());
      return res.end();
    }

    const callbackPayload = {
      // Exposed as both `verifiedTicket` and `accessToken` so all callers pass it seamlessly to `verifyGoogleOAuthIdentity`
      accessToken: verifiedTicket,
      verifiedTicket,
      refreshToken: null,
      mode: statePayload.mode || 'login',
      tenantId: statePayload.tenantId || null,
      targetUserId: statePayload.targetUserId || null,
      returnPath: returnTo,
      fromPopup: true
    };

    res.statusCode = 200;
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    return res.end(
      buildPopupRelayHtml({
        type: 'XPOINT_TENANT_GOOGLE_OAUTH_SUCCESS',
        payload: callbackPayload,
        ts: Date.now()
      })
    );
  } catch (err) {
    return respondError(
      res,
      err?.message || 'Erro ao validar credenciais Google OAuth2 no servidor.',
      deliveryMode,
      origin,
      returnTo
    );
  }
}
