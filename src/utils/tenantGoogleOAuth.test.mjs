import test from 'node:test';
import assert from 'node:assert/strict';

import {
  TENANT_GOOGLE_OAUTH_PENDING_KEY,
  TENANT_GOOGLE_OAUTH_RESULT_KEY,
  TENANT_GOOGLE_OAUTH_STORAGE_KEY,
  TENANT_GOOGLE_OAUTH_WINDOW_NAME,
  buildTenantApiGoogleStartUrl,
  buildTenantGoogleAuthorizeUrl,
  consumeTenantGoogleOAuthCallback,
  extractTenantGoogleOAuthTokens,
  getTenantGoogleOAuthSupabase,
  isTenantGoogleOAuthCallbackLocation,
  readPendingTenantGoogleOAuth,
  sanitizeReturnToPath,
  startTenantGoogleOAuth,
  verifyGoogleOAuthIdentity
} from './tenantGoogleOAuth.ts';

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem(k) {
      return map.has(k) ? map.get(k) : null;
    },
    setItem(k, v) {
      map.set(k, String(v));
    },
    removeItem(k) {
      map.delete(k);
    }
  };
}

test('sanitizeReturnToPath enforces strict single-leading-slash relative paths against Open Redirects', () => {
  assert.equal(sanitizeReturnToPath('/settings/agents'), '/settings/agents');
  assert.equal(
    sanitizeReturnToPath('/settings/account?tab=google#sec'),
    '/settings/account?tab=google#sec'
  );
  assert.equal(sanitizeReturnToPath('/'), '/');

  assert.equal(sanitizeReturnToPath('//evil.com/phish'), '/');
  assert.equal(sanitizeReturnToPath('   //evil.com'), '/');
  assert.equal(sanitizeReturnToPath('/\\evil.com'), '/');
  assert.equal(sanitizeReturnToPath('https://evil.com/chat'), '/');
  assert.equal(sanitizeReturnToPath('http://evil.com'), '/');
  assert.equal(sanitizeReturnToPath('javascript:alert(1)'), '/');
  assert.equal(sanitizeReturnToPath('/javascript:alert(1)'), '/');
  assert.equal(sanitizeReturnToPath('data:text/html,<script>alert(1)</script>'), '/');
  assert.equal(sanitizeReturnToPath('/chat\r\nSet-Cookie: hacked=1'), '/');
  assert.equal(sanitizeReturnToPath('settings/agents', '/login'), '/login');
  assert.equal(sanitizeReturnToPath(null, '/settings/agents'), '/settings/agents');
});

test('buildTenantGoogleAuthorizeUrl & buildTenantApiGoogleStartUrl construct clean OAuth URLs', () => {
  const { authorizeUrl, callbackUrl, safeReturnPath } = buildTenantGoogleAuthorizeUrl({
    supabaseUrl: 'https://yzbxsxabzncdzuxvlppt.supabase.co/',
    origin: 'https://chat-boot-theta.vercel.app',
    mode: 'link_user',
    tenantId: 'tenant-123',
    targetUserId: 'user-456',
    returnPath: '//attacker.example.com'
  });

  assert.equal(safeReturnPath, '/settings/agents');
  const parsedAuth = new URL(authorizeUrl);
  assert.equal(parsedAuth.origin, 'https://yzbxsxabzncdzuxvlppt.supabase.co');
  assert.equal(parsedAuth.pathname, '/auth/v1/authorize');
  assert.equal(parsedAuth.searchParams.get('provider'), 'google');
  assert.equal(parsedAuth.searchParams.get('prompt'), 'select_account');
  assert.equal(parsedAuth.searchParams.get('access_type'), 'offline');
  assert.equal(parsedAuth.searchParams.get('redirect_to'), callbackUrl);

  const apiBuilt = buildTenantApiGoogleStartUrl({
    origin: 'https://chat-boot-theta.vercel.app',
    deliveryMode: 'popup',
    mode: 'login',
    returnPath: '/chat'
  });
  const parsedApi = new URL(apiBuilt.startUrl);
  assert.equal(parsedApi.pathname, '/api/auth/google-start');
  assert.equal(parsedApi.searchParams.get('mode'), 'popup');
  assert.equal(parsedApi.searchParams.get('intent'), 'login');
  assert.equal(parsedApi.searchParams.get('returnTo'), '/chat');
});

test('getTenantGoogleOAuthSupabase creates isolated Auth client without disturbing primary session', () => {
  assert.equal(TENANT_GOOGLE_OAUTH_STORAGE_KEY, 'sb-tenant-rbac-google-oauth');
  const client = getTenantGoogleOAuthSupabase({
    supabaseUrl: 'https://yzbxsxabzncdzuxvlppt.supabase.co',
    supabaseAnonKey: 'anon-test-key'
  });
  assert.ok(client);
  assert.equal(typeof client.auth.getUser, 'function');
});

test('startTenantGoogleOAuth uses /api/auth/google-start on production domains and Supabase authorize on localhost', async () => {
  const storage = createMemoryStorage();
  let openedArgs = null;
  let assignedUrl = null;

  // 1) Production Vercel domain: opens /api/auth/google-start?mode=popup and falls back to ?mode=redirect when blocked
  const prodBlockedWin = {
    location: {
      origin: 'https://chat-boot-theta.vercel.app',
      hostname: 'chat-boot-theta.vercel.app',
      pathname: '/login',
      search: '',
      assign(url) {
        assignedUrl = url;
      }
    },
    localStorage: storage,
    open(url, target, features) {
      openedArgs = { url, target, features };
      return null;
    }
  };

  const fallbackRes = await startTenantGoogleOAuth({
    mode: 'login',
    returnPath: '/chat',
    supabaseUrl: 'https://yzbxsxabzncdzuxvlppt.supabase.co',
    windowRef: prodBlockedWin,
    storageRef: storage
  });

  assert.equal(fallbackRes, null);
  assert.ok(openedArgs);
  assert.equal(openedArgs.target, TENANT_GOOGLE_OAUTH_WINDOW_NAME);
  assert.match(openedArgs.url, /\/api\/auth\/google-start\?mode=popup/);
  assert.match(assignedUrl, /\/api\/auth\/google-start\?mode=redirect/);
  assert.ok(readPendingTenantGoogleOAuth(storage));

  // 2) Localhost Vite dev: opens Supabase /auth/v1/authorize?provider=google&prompt=select_account
  let localOpenedUrl = null;
  const listeners = new Map();
  const mockPopup = { closed: false, focus() {} };

  const localWin = {
    location: {
      origin: 'http://localhost:5182',
      hostname: 'localhost',
      pathname: '/settings/agents',
      search: '',
      assign() {
        throw new Error('Should not fallback when popup opens');
      }
    },
    localStorage: storage,
    open(url) {
      localOpenedUrl = url;
      return mockPopup;
    },
    addEventListener(type, fn) {
      listeners.set(type, fn);
    },
    removeEventListener(type) {
      listeners.delete(type);
    }
  };

  const authPromise = startTenantGoogleOAuth({
    mode: 'link_user',
    tenantId: 't-1',
    targetUserId: 'u-9',
    returnPath: '/settings/agents',
    supabaseUrl: 'https://yzbxsxabzncdzuxvlppt.supabase.co',
    windowRef: localWin,
    storageRef: storage
  });

  assert.match(localOpenedUrl, /\/auth\/v1\/authorize\?provider=google/);
  assert.match(localOpenedUrl, /prompt=select_account/);

  listeners.get('message')({
    origin: 'http://localhost:5182',
    data: {
      type: 'XPOINT_TENANT_GOOGLE_OAUTH_SUCCESS',
      payload: {
        verifiedTicket: 'xpgt_v1.payload.sig',
        mode: 'link_user',
        tenantId: 't-1',
        targetUserId: 'u-9',
        returnPath: '/settings/agents',
        fromPopup: true
      }
    }
  });

  const resolvedPayload = await authPromise;
  assert.ok(resolvedPayload);
  assert.equal(resolvedPayload.accessToken, 'xpgt_v1.payload.sig');
  assert.equal(resolvedPayload.verifiedTicket, 'xpgt_v1.payload.sig');
  assert.equal(listeners.size, 0);
});

test('extractTenantGoogleOAuthTokens, isTenantGoogleOAuthCallbackLocation & consumeTenantGoogleOAuthCallback handle both #access_token and ?google_ticket', async () => {
  const parsedTicket = extractTenantGoogleOAuthTokens(
    '',
    '?tenant_oauth=1&google_ticket=xpgt_v1.abc.def'
  );
  assert.equal(parsedTicket.verifiedTicket, 'xpgt_v1.abc.def');
  assert.equal(parsedTicket.accessToken, 'xpgt_v1.abc.def');

  const storage = createMemoryStorage();
  storage.setItem(
    TENANT_GOOGLE_OAUTH_PENDING_KEY,
    JSON.stringify({
      mode: 'link_self',
      tenantId: 'tenant-burguer',
      targetUserId: 'agent-77',
      returnPath: '/settings/account?tab=security',
      startedAt: Date.now(),
      nonce: 'n1'
    })
  );

  const popupMessages = [];
  let replacedUrl = null;

  const popupWin = {
    name: TENANT_GOOGLE_OAUTH_WINDOW_NAME,
    opener: {
      postMessage(msg, origin) {
        popupMessages.push({ msg, origin });
      }
    },
    location: {
      origin: 'https://chat-boot-theta.vercel.app',
      pathname: '/settings/account',
      search: '?tab=security&tenant_oauth=1&oauth_mode=link_self&google_ticket=xpgt_v1.p.s',
      hash: ''
    },
    history: {
      replaceState(_state, _title, url) {
        replacedUrl = url;
      }
    },
    localStorage: storage,
    close() {}
  };

  assert.equal(isTenantGoogleOAuthCallbackLocation(popupWin.location, storage), true);

  const consumed = await consumeTenantGoogleOAuthCallback({
    windowRef: popupWin,
    storageRef: storage,
    hydrateSession: false
  });

  assert.equal(consumed.handledInPopup, true);
  assert.equal(consumed.payload.accessToken, 'xpgt_v1.p.s');
  assert.equal(consumed.payload.verifiedTicket, 'xpgt_v1.p.s');
  assert.equal(replacedUrl, '/settings/account?tab=security');
  assert.equal(popupMessages.length, 1);
  assert.ok(storage.getItem(TENANT_GOOGLE_OAUTH_RESULT_KEY));
});

test('verifyGoogleOAuthIdentity verifies both server xpgt_v1 tickets and Supabase JWT accessTokens', async () => {
  // 1) Server-signed xpgt_v1 ticket via POST /api/auth/google-ticket
  const ticketIdentity = await verifyGoogleOAuthIdentity('xpgt_v1.mockPayload.mockSig', {
    apiOrigin: 'https://chat-boot-theta.vercel.app',
    fetchImpl: async (url, init) => {
      assert.equal(url, 'https://chat-boot-theta.vercel.app/api/auth/google-ticket');
      assert.equal(init.method, 'POST');
      return new Response(
        JSON.stringify({
          valid: true,
          identity: {
            authUserId: 'google:12345',
            email: 'Julinha@BurguerPlus.com.br',
            emailVerified: true,
            googleSub: '12345',
            fullName: 'Julinha',
            avatarUrl: 'https://lh3.googleusercontent.com/a/j'
          }
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
  });
  assert.equal(ticketIdentity.email, 'julinha@burguerplus.com.br');
  assert.equal(ticketIdentity.emailVerified, true);
  assert.equal(ticketIdentity.googleSub, '12345');

  // Rejects invalid server ticket
  await assert.rejects(
    () =>
      verifyGoogleOAuthIdentity('xpgt_v1.bad.sig', {
        apiOrigin: 'https://chat-boot-theta.vercel.app',
        fetchImpl: async () =>
          new Response(JSON.stringify({ valid: false, error: 'Assinatura inválida' }), {
            status: 401
          })
      }),
    /Assinatura inválida/i
  );

  // 2) Supabase Auth JWT via auth.getUser
  const validMockClient = {
    auth: {
      async getUser(jwt) {
        assert.equal(jwt, 'valid-google-jwt');
        return {
          data: {
            user: {
              id: 'auth-uid-001',
              email: 'Karina.Atendimento@Gmail.com',
              email_confirmed_at: '2026-12-31T10:00:00Z',
              app_metadata: { provider: 'google', providers: ['google'] },
              user_metadata: { full_name: 'Karina Oliveira' },
              identities: [
                {
                  id: 'google-sub-987654321',
                  provider: 'google',
                  identity_data: {
                    email: 'Karina.Atendimento@Gmail.com',
                    email_verified: true,
                    sub: '987654321',
                    full_name: 'Karina Oliveira'
                  }
                }
              ]
            }
          },
          error: null
        };
      }
    }
  };

  const supaIdentity = await verifyGoogleOAuthIdentity('valid-google-jwt', {
    authClient: validMockClient
  });
  assert.equal(supaIdentity.email, 'karina.atendimento@gmail.com');
  assert.equal(supaIdentity.emailVerified, true);
});
