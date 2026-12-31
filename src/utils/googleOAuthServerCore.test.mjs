import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';

import {
  GOOGLE_OAUTH_STATE_COOKIE,
  TENANT_GOOGLE_OAUTH_CHANNEL_NAME,
  TENANT_GOOGLE_OAUTH_RESULT_KEY,
  VERIFIED_GOOGLE_TICKET_PREFIX,
  buildPopupRelayHtml,
  buildSetupDiagnosticHtml,
  clearStateCookie,
  escapeJsonForInlineScript,
  parseCookieHeader,
  resolvePublicOrigin,
  sanitizeReturnToPath,
  serializeStateCookie,
  signOAuthStateHmac,
  signVerifiedGoogleTicket,
  verifyGoogleTicket,
  verifyOAuthStateHmac
} from './googleOAuthServerCore.mjs';

import googleStartHandler from '../../api/auth/google-start.js';
import googleCallbackHandler from '../../api/auth/google-callback.js';
import googleTicketHandler from '../../api/auth/google-ticket.js';

function createMockRes() {
  const headers = new Map();
  let body = '';
  return {
    statusCode: 200,
    setHeader(k, v) {
      headers.set(String(k).toLowerCase(), v);
    },
    getHeader(k) {
      return headers.get(String(k).toLowerCase());
    },
    end(chunk = '') {
      body += String(chunk || '');
      return this;
    },
    getBody() {
      return body;
    }
  };
}

test('resolvePublicOrigin validates x-forwarded-host & x-forwarded-proto and blocks host-header injection', () => {
  assert.equal(
    resolvePublicOrigin({
      'x-forwarded-host': 'chat-boot-theta.vercel.app',
      'x-forwarded-proto': 'https'
    }),
    'https://chat-boot-theta.vercel.app'
  );

  // Proxy chain comma-separated headers
  assert.equal(
    resolvePublicOrigin({
      'x-forwarded-host': 'app.xpointsolucoes.com.br, internal-proxy.local',
      'x-forwarded-proto': 'https, http'
    }),
    'https://app.xpointsolucoes.com.br'
  );

  // Localhost preserves http
  assert.equal(
    resolvePublicOrigin({ host: 'localhost:5173' }),
    'http://localhost:5173'
  );

  // Malicious host headers are rejected and fall back safely
  assert.equal(
    resolvePublicOrigin(
      {
        'x-forwarded-host': 'evil.com/phish@trusted.com',
        'x-forwarded-proto': 'javascript'
      },
      'https://chat-boot-theta.vercel.app'
    ),
    'https://chat-boot-theta.vercel.app'
  );
  assert.equal(
    resolvePublicOrigin(
      { 'x-forwarded-host': '..evil..com' },
      'https://chat-boot-theta.vercel.app'
    ),
    'https://chat-boot-theta.vercel.app'
  );
});

test('sanitizeReturnToPath enforces strict single-slash relative paths', () => {
  assert.equal(sanitizeReturnToPath('/chat'), '/chat');
  assert.equal(sanitizeReturnToPath('/settings/agents?tab=profiles'), '/settings/agents?tab=profiles');
  assert.equal(sanitizeReturnToPath('//evil.com'), '/');
  assert.equal(sanitizeReturnToPath('/\\evil.com'), '/');
  assert.equal(sanitizeReturnToPath('https://evil.com/login'), '/');
  assert.equal(sanitizeReturnToPath('javascript:alert(1)'), '/');
  assert.equal(sanitizeReturnToPath('/javascript:alert(1)'), '/');
  assert.equal(sanitizeReturnToPath('/chat\r\nX-Injected: 1'), '/');
});

test('signOAuthStateHmac & verifyOAuthStateHmac enforce timingSafeEqual signature & TTL', () => {
  const secret = 'test-super-secret-hmac-key-2026';
  const nowMs = 1_700_000_000_000;

  const token = signOAuthStateHmac(
    {
      nonce: 'nonce-123',
      provider: 'google_direct',
      deliveryMode: 'popup',
      mode: 'link_user',
      tenantId: 'tenant-9057',
      targetUserId: 'user-88',
      returnTo: '//evil.com', // must be sanitized inside state!
      origin: 'https://chat-boot-theta.vercel.app'
    },
    secret,
    { nowMs, ttlMs: 60_000 }
  );

  const verified = verifyOAuthStateHmac(token, secret, { nowMs: nowMs + 5_000 });
  assert.equal(verified.valid, true);
  assert.equal(verified.payload.nonce, 'nonce-123');
  assert.equal(verified.payload.mode, 'link_user');
  assert.equal(verified.payload.tenantId, 'tenant-9057');
  assert.equal(verified.payload.returnTo, '/');

  // Wrong secret rejected
  assert.equal(verifyOAuthStateHmac(token, 'wrong-secret', { nowMs }).valid, false);

  // Tampered payload rejected
  const [p, s] = token.split('.');
  const tamperedPayload = Buffer.from(
    JSON.stringify({ ...verified.payload, mode: 'login', tenantId: 'hacked' })
  ).toString('base64url');
  assert.equal(verifyOAuthStateHmac(`${tamperedPayload}.${s}`, secret, { nowMs }).valid, false);
  assert.equal(verifyOAuthStateHmac(`${p}.tampered`, secret, { nowMs }).valid, false);

  // Expired state rejected
  const expired = verifyOAuthStateHmac(token, secret, { nowMs: nowMs + 120_000 });
  assert.equal(expired.valid, false);
  assert.match(expired.error, /expirada/i);
});

test('signVerifiedGoogleTicket & verifyGoogleTicket enforce HMAC integrity, verified email & 5m expiration', () => {
  const secret = 'ticket-hmac-secret-999';
  const nowMs = 1_700_000_000_000;

  const ticket = signVerifiedGoogleTicket(
    {
      email: 'Ronaldo.XPointSolucoes@Gmail.com',
      emailVerified: true,
      googleSub: '10987654321',
      fullName: 'Ronaldo Clemente',
      avatarUrl: 'https://lh3.googleusercontent.com/a/photo',
      mode: 'login',
      returnTo: '/chat'
    },
    secret,
    { nowMs, ttlMs: 300_000 }
  );

  assert.ok(ticket.startsWith(VERIFIED_GOOGLE_TICKET_PREFIX));

  const ok = verifyGoogleTicket(ticket, secret, { nowMs: nowMs + 10_000 });
  assert.equal(ok.valid, true);
  assert.equal(ok.identity.email, 'ronaldo.xpointsolucoes@gmail.com');
  assert.equal(ok.identity.emailVerified, true);
  assert.equal(ok.identity.googleSub, '10987654321');
  assert.equal(ok.identity.fullName, 'Ronaldo Clemente');

  // Expired ticket rejected
  const expired = verifyGoogleTicket(ticket, secret, { nowMs: nowMs + 301_000 });
  assert.equal(expired.valid, false);

  // Wrong secret rejected
  assert.equal(verifyGoogleTicket(ticket, 'other-secret', { nowMs }).valid, false);

  // Cookie helpers round-trip
  const cookieHeader = serializeStateCookie('tok.sig', true);
  assert.match(cookieHeader, /HttpOnly/);
  assert.match(cookieHeader, /SameSite=Lax/);
  assert.match(cookieHeader, /Secure/);
  assert.equal(parseCookieHeader(cookieHeader)[GOOGLE_OAUTH_STATE_COOKIE], 'tok.sig');
  assert.match(clearStateCookie(true), /Max-Age=0/);
});

test('buildPopupRelayHtml & buildSetupDiagnosticHtml escape \\u003c against XSS and contain zero email inputs', () => {
  const maliciousEnvelope = {
    type: 'XPOINT_TENANT_GOOGLE_OAUTH_SUCCESS',
    payload: {
      verifiedTicket: 'xpgt_v1.abc.def',
      fullName: '</script><script>alert("xss")</script>'
    }
  };

  const escapedJson = escapeJsonForInlineScript(maliciousEnvelope);
  assert.equal(escapedJson.includes('</script>'), false);
  assert.equal(escapedJson.includes('\\u003c/script\\u003e'), true);

  const html = buildPopupRelayHtml(maliciousEnvelope);
  assert.equal(html.includes('</script><script>alert'), false);
  assert.ok(html.includes('\\u003c/script\\u003e'));
  assert.ok(html.includes(TENANT_GOOGLE_OAUTH_CHANNEL_NAME));
  assert.ok(html.includes(TENANT_GOOGLE_OAUTH_RESULT_KEY));
  assert.equal(/<input\b/i.test(html), false);

  const diagHtml = buildSetupDiagnosticHtml({
    origin: 'https://chat-boot-theta.vercel.app',
    deliveryMode: 'popup',
    returnTo: '/login'
  });
  assert.equal(/<input\b/i.test(diagHtml), false);
  assert.ok(diagHtml.includes('https://chat-boot-theta.vercel.app/api/auth/google-callback'));
});

test('/api/auth/google-start, /api/auth/google-callback & /api/auth/google-ticket end-to-end serverless flow', async () => {
  const prevId = process.env.GOOGLE_CLIENT_ID;
  const prevSecret = process.env.GOOGLE_CLIENT_SECRET;
  const prevStateSecret = process.env.GOOGLE_OAUTH_STATE_SECRET;
  const origFetch = globalThis.fetch;

  process.env.GOOGLE_CLIENT_ID = 'mock-google-client-id.apps.googleusercontent.com';
  process.env.GOOGLE_CLIENT_SECRET = 'mock-google-client-secret';
  process.env.GOOGLE_OAUTH_STATE_SECRET = 'mock-hmac-state-secret-key-2026';

  try {
    // 1) GET /api/auth/google-start -> 302 straight to accounts.google.com with HttpOnly state cookie
    const startReq = {
      method: 'GET',
      url: '/api/auth/google-start?mode=popup&intent=link_user&tenantId=t-99&targetUserId=u-55&returnTo=/settings/agents',
      headers: {
        'x-forwarded-host': 'chat-boot-theta.vercel.app',
        'x-forwarded-proto': 'https'
      }
    };
    const startRes = createMockRes();
    await googleStartHandler(startReq, startRes);

    assert.equal(startRes.statusCode, 302);
    const location = startRes.getHeader('location');
    assert.ok(location.startsWith('https://accounts.google.com/o/oauth2/v2/auth?'));
    const parsedGoogleUrl = new URL(location);
    assert.equal(parsedGoogleUrl.searchParams.get('prompt'), 'select_account');
    assert.equal(
      parsedGoogleUrl.searchParams.get('redirect_uri'),
      'https://chat-boot-theta.vercel.app/api/auth/google-callback'
    );

    const setCookie = startRes.getHeader('set-cookie');
    assert.ok(setCookie);
    const stateVal = parseCookieHeader(setCookie.split(';')[0])[GOOGLE_OAUTH_STATE_COOKIE];
    assert.equal(parsedGoogleUrl.searchParams.get('state'), stateVal);

    // 2) Mock Google token + userinfo endpoints and invoke GET /api/auth/google-callback
    globalThis.fetch = async (url) => {
      if (String(url).includes('oauth2.googleapis.com/token')) {
        return new Response(JSON.stringify({ access_token: 'ya29.mock_access_token' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      if (String(url).includes('openidconnect.googleapis.com/v1/userinfo')) {
        return new Response(
          JSON.stringify({
            sub: 'google-sub-777',
            email: 'julinha@burguerplus.com.br',
            email_verified: true,
            name: 'Julinha</script>',
            picture: 'https://lh3.googleusercontent.com/a/julinha'
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    };

    const cbReq = {
      method: 'GET',
      url: `/api/auth/google-callback?code=auth_code_123&state=${encodeURIComponent(stateVal)}`,
      headers: {
        'x-forwarded-host': 'chat-boot-theta.vercel.app',
        'x-forwarded-proto': 'https',
        cookie: `${GOOGLE_OAUTH_STATE_COOKIE}=${encodeURIComponent(stateVal)}`
      }
    };
    const cbRes = createMockRes();
    await googleCallbackHandler(cbReq, cbRes);

    assert.equal(cbRes.statusCode, 200);
    const popupHtml = cbRes.getBody();
    // Raw unescaped </script> from user profile name NEVER leaks into popup HTML
    assert.equal(popupHtml.includes('Julinha</script>'), false);

    const ticketMatch = popupHtml.match(/xpgt_v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/);
    assert.ok(ticketMatch, 'Popup HTML must embed signed verifiedTicket');
    const mintedTicket = ticketMatch[0];

    // 2b) Also test XSS in provider error_description on /api/auth/google-callback -> escaped with \u003c
    const xssErrReq = {
      method: 'GET',
      url: `/api/auth/google-callback?error_description=${encodeURIComponent('Falha</script><script>alert(1)</script>')}&state=${encodeURIComponent(stateVal)}`,
      headers: {
        'x-forwarded-host': 'chat-boot-theta.vercel.app',
        'x-forwarded-proto': 'https',
        cookie: `${GOOGLE_OAUTH_STATE_COOKIE}=${encodeURIComponent(stateVal)}`
      }
    };
    const xssErrRes = createMockRes();
    await googleCallbackHandler(xssErrReq, xssErrRes);
    const xssErrHtml = xssErrRes.getBody();
    assert.equal(xssErrHtml.includes('</script><script>alert(1)'), false);
    assert.ok(xssErrHtml.includes('\\u003c/script\\u003e'));

    // 3) POST /api/auth/google-ticket verifies the minted ticket
    const ticketReq = Readable.from([JSON.stringify({ ticket: mintedTicket })]);
    ticketReq.method = 'POST';
    ticketReq.headers = { 'content-type': 'application/json' };
    const ticketRes = createMockRes();
    await googleTicketHandler(ticketReq, ticketRes);

    assert.equal(ticketRes.statusCode, 200);
    const verifiedBody = JSON.parse(ticketRes.getBody());
    assert.equal(verifiedBody.valid, true);
    assert.equal(verifiedBody.identity.email, 'julinha@burguerplus.com.br');
    assert.equal(verifiedBody.identity.emailVerified, true);
    assert.equal(verifiedBody.identity.mode, 'link_user');
    assert.equal(verifiedBody.identity.tenantId, 't-99');
    assert.equal(verifiedBody.identity.targetUserId, 'u-55');
  } finally {
    globalThis.fetch = origFetch;
    if (prevId === undefined) delete process.env.GOOGLE_CLIENT_ID;
    else process.env.GOOGLE_CLIENT_ID = prevId;
    if (prevSecret === undefined) delete process.env.GOOGLE_CLIENT_SECRET;
    else process.env.GOOGLE_CLIENT_SECRET = prevSecret;
    if (prevStateSecret === undefined) delete process.env.GOOGLE_OAUTH_STATE_SECRET;
    else process.env.GOOGLE_OAUTH_STATE_SECRET = prevStateSecret;
  }
});
