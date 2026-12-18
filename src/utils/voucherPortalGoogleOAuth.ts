import { createClient, SupabaseClient } from '@supabase/supabase-js';

const SUPABASE_URL = String(import.meta.env.VITE_SUPABASE_URL || '').trim();
const SUPABASE_ANON_KEY = String(import.meta.env.VITE_SUPABASE_ANON_KEY || '').trim();

export const VOUCHER_B2B_OAUTH_PENDING_KEY = 'voucher_b2b_oauth_pending';
export const VOUCHER_B2B_OAUTH_RESULT_KEY = 'voucher_b2b_oauth_result';
export const VOUCHER_B2B_OAUTH_STORAGE_KEY = 'sb-voucher-b2b-google-oauth';
const VOUCHER_B2B_CHANNEL_NAME = 'xpoint_voucher_b2b_google_channel';
const PENDING_TTL_MS = 5 * 60 * 1000;

export interface VoucherB2bOAuthPendingState {
  mode: 'login' | 'link';
  tenantId?: string | null;
  startedAt: number;
  nonce: string;
}

export interface VoucherB2bOAuthCallbackPayload {
  accessToken: string;
  refreshToken?: string | null;
  mode: 'login' | 'link';
  tenantId?: string | null;
  fromPopup: boolean;
}

let isolatedClient: SupabaseClient | null = null;

/**
 * Cliente Supabase Auth 100% isolado (storageKey dedicada) para o Portal B2B de Empresas Parceiras.
 * Nunca sobrescreve nem interfere na sessão principal do CRM do restaurante.
 */
export function getVoucherB2bGoogleSupabase(): SupabaseClient {
  if (!isolatedClient) {
    isolatedClient = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      auth: {
        storageKey: VOUCHER_B2B_OAUTH_STORAGE_KEY,
        persistSession: true,
        autoRefreshToken: false,
        detectSessionInUrl: false,
        flowType: 'implicit'
      }
    });
  }
  return isolatedClient;
}

export function readPendingVoucherB2bOAuth(): VoucherB2bOAuthPendingState | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = localStorage.getItem(VOUCHER_B2B_OAUTH_PENDING_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as VoucherB2bOAuthPendingState;
    if (!parsed?.startedAt || Date.now() - parsed.startedAt > PENDING_TTL_MS) {
      localStorage.removeItem(VOUCHER_B2B_OAUTH_PENDING_KEY);
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

/**
 * Indica se a URL atual é um retorno de callback OAuth destinado ao Portal B2B de Vouchers.
 */
export function isVoucherB2bOAuthCallbackLocation(): boolean {
  if (typeof window === 'undefined') return false;
  const hash = window.location.hash || '';
  const search = window.location.search || '';
  const path = window.location.pathname || '';
  const hasOAuthParams =
    hash.includes('access_token=') || hash.includes('error_description=') || search.includes('b2b_oauth=1');

  if (path.startsWith('/voucher-empresa') || path.startsWith('/portal-empresa') || path.startsWith('/voucher-b2b')) {
    return true;
  }

  if (hasOAuthParams && readPendingVoucherB2bOAuth() !== null) {
    return true;
  }

  return false;
}

function extractHashTokens(hashStr: string): {
  accessToken: string | null;
  refreshToken: string | null;
  errorDescription: string | null;
} {
  const clean = hashStr.startsWith('#') ? hashStr.slice(1) : hashStr;
  if (!clean) return { accessToken: null, refreshToken: null, errorDescription: null };
  const params = new URLSearchParams(clean);
  return {
    accessToken: params.get('access_token'),
    refreshToken: params.get('refresh_token'),
    errorDescription: params.get('error_description') || params.get('error')
  };
}

/**
 * Sincroniza o par access_token/refresh_token no cliente Supabase isolado do Portal B2B
 */
export async function hydrateIsolatedGoogleSession(
  accessToken: string,
  refreshToken?: string | null
): Promise<void> {
  if (!accessToken) return;
  try {
    const client = getVoucherB2bGoogleSupabase();
    if (refreshToken) {
      await client.auth.setSession({
        access_token: accessToken,
        refresh_token: refreshToken
      });
    }
  } catch {
    // Caso refresh_token não venha no implicit grant, chamadas com header Authorization: Bearer ainda funcionam
  }
}

/**
 * Verifica na montagem da página (/voucher-empresa/login) se o navegador acabou de retornar do Google OAuth.
 * Se estiver em popup, transmite o token imediatamente para a janela mãe (postMessage + BroadcastChannel + localStorage) e fecha o popup.
 * Se estiver na mesma aba (fallback mobile/PWA), devolve o payload para conclusão imediata.
 */
export async function consumeVoucherPortalGoogleCallback(): Promise<{
  payload: VoucherB2bOAuthCallbackPayload | null;
  error: string | null;
  handledInPopup: boolean;
}> {
  if (typeof window === 'undefined') {
    return { payload: null, error: null, handledInPopup: false };
  }

  const { accessToken, refreshToken, errorDescription } = extractHashTokens(window.location.hash || '');
  if (!accessToken && !errorDescription) {
    return { payload: null, error: null, handledInPopup: false };
  }

  const pending = readPendingVoucherB2bOAuth();
  const searchParams = new URLSearchParams(window.location.search || '');
  const mode: 'login' | 'link' =
    (searchParams.get('b2b_mode') as 'login' | 'link') || pending?.mode || 'login';
  const tenantId =
    searchParams.get('empresa') || searchParams.get('tenant') || pending?.tenantId || null;

  const isPopup =
    Boolean(window.opener && window.opener !== window) ||
    window.name === 'xpoint_voucher_b2b_google_oauth';

  // Limpa o hash da URL imediatamente para não reprocessar nem expor o JWT na barra de endereços
  try {
    window.history.replaceState({}, document.title, `${window.location.pathname}${window.location.search}`);
  } catch {}

  if (errorDescription) {
    localStorage.removeItem(VOUCHER_B2B_OAUTH_PENDING_KEY);
    const decodedErr = decodeURIComponent(errorDescription.replace(/\+/g, ' '));
    if (isPopup) {
      const errMsg = { type: 'XPOINT_VOUCHER_B2B_GOOGLE_AUTH_ERROR', error: decodedErr };
      try {
        window.opener?.postMessage(errMsg, window.location.origin);
      } catch {}
      try {
        const bc = new BroadcastChannel(VOUCHER_B2B_CHANNEL_NAME);
        bc.postMessage(errMsg);
        bc.close();
      } catch {}
      try {
        localStorage.setItem(VOUCHER_B2B_OAUTH_RESULT_KEY, JSON.stringify({ ...errMsg, ts: Date.now() }));
      } catch {}
      setTimeout(() => window.close(), 150);
      return { payload: null, error: decodedErr, handledInPopup: true };
    }
    return { payload: null, error: decodedErr, handledInPopup: false };
  }

  if (!accessToken) {
    return { payload: null, error: null, handledInPopup: false };
  }

  await hydrateIsolatedGoogleSession(accessToken, refreshToken);
  localStorage.removeItem(VOUCHER_B2B_OAUTH_PENDING_KEY);

  const callbackPayload: VoucherB2bOAuthCallbackPayload = {
    accessToken,
    refreshToken,
    mode,
    tenantId,
    fromPopup: isPopup
  };

  if (isPopup) {
    const msg = {
      type: 'XPOINT_VOUCHER_B2B_GOOGLE_AUTH_SUCCESS',
      payload: callbackPayload,
      ts: Date.now()
    };
    try {
      window.opener?.postMessage(msg, window.location.origin);
    } catch {}
    try {
      const bc = new BroadcastChannel(VOUCHER_B2B_CHANNEL_NAME);
      bc.postMessage(msg);
      bc.close();
    } catch {}
    try {
      localStorage.setItem(VOUCHER_B2B_OAUTH_RESULT_KEY, JSON.stringify(msg));
    } catch {}
    setTimeout(() => {
      try {
        window.close();
      } catch {}
    }, 120);
    return { payload: callbackPayload, error: null, handledInPopup: true };
  }

  return { payload: callbackPayload, error: null, handledInPopup: false };
}

/**
 * Inicia a autenticação oficial Google OAuth em 1 clique (ZERO input manual de e-mail).
 * Abre popup oficial `accounts.google.com` de forma SÍNCRONA no evento de clique com fallback automático na mesma aba.
 */
export function startVoucherPortalGoogleOAuth(options: {
  mode: 'login' | 'link';
  tenantId?: string | null;
}): Promise<VoucherB2bOAuthCallbackPayload | null> {
  if (!SUPABASE_URL) {
    return Promise.reject(new Error('Configuração VITE_SUPABASE_URL ausente.'));
  }

  const nonce = Math.random().toString(36).slice(2, 12);
  const pendingState: VoucherB2bOAuthPendingState = {
    mode: options.mode,
    tenantId: options.tenantId || null,
    startedAt: Date.now(),
    nonce
  };

  try {
    localStorage.removeItem(VOUCHER_B2B_OAUTH_RESULT_KEY);
    localStorage.setItem(VOUCHER_B2B_OAUTH_PENDING_KEY, JSON.stringify(pendingState));
  } catch {}

  const cbUrl = new URL('/voucher-empresa/login', window.location.origin);
  cbUrl.searchParams.set('b2b_oauth', '1');
  cbUrl.searchParams.set('b2b_mode', options.mode);
  if (options.tenantId) {
    cbUrl.searchParams.set('empresa', options.tenantId);
  }

  const authorizeUrl =
    `${SUPABASE_URL}/auth/v1/authorize?provider=google` +
    `&redirect_to=${encodeURIComponent(cbUrl.toString())}` +
    `&prompt=select_account` +
    `&access_type=offline`;

  const width = 520;
  const height = 660;
  const left = Math.max(0, Math.round(window.screenX + (window.outerWidth - width) / 2));
  const top = Math.max(0, Math.round(window.screenY + (window.outerHeight - height) / 2));

  // Chamada 100% síncrona na pilha do clique do usuário para evitar bloqueio de popup no Chrome/Safari
  const popup = window.open(
    authorizeUrl,
    'xpoint_voucher_b2b_google_oauth',
    `width=${width},height=${height},left=${left},top=${top},menubar=no,toolbar=no,location=yes,status=no,resizable=yes,scrollbars=yes`
  );

  // Fallback instantâneo para redirecionamento na mesma aba em WebViews/PWAs ou bloqueadores estritos
  if (!popup || popup.closed || typeof popup.closed === 'undefined') {
    window.location.assign(authorizeUrl);
    return Promise.resolve(null);
  }

  try {
    popup.focus();
  } catch {}

  return new Promise<VoucherB2bOAuthCallbackPayload | null>((resolve, reject) => {
    let settled = false;
    let bc: BroadcastChannel | null = null;

    const cleanup = () => {
      window.removeEventListener('message', onWindowMessage);
      window.removeEventListener('storage', onStorageEvent);
      clearInterval(closeWatchTimer);
      clearTimeout(globalTimeout);
      if (bc) {
        try {
          bc.close();
        } catch {}
      }
    };

    const handleEnvelope = (envelope: any) => {
      if (settled || !envelope || typeof envelope !== 'object') return;
      if (envelope.type === 'XPOINT_VOUCHER_B2B_GOOGLE_AUTH_SUCCESS' && envelope.payload?.accessToken) {
        settled = true;
        cleanup();
        try {
          localStorage.removeItem(VOUCHER_B2B_OAUTH_RESULT_KEY);
          localStorage.removeItem(VOUCHER_B2B_OAUTH_PENDING_KEY);
        } catch {}
        hydrateIsolatedGoogleSession(envelope.payload.accessToken, envelope.payload.refreshToken)
          .catch(() => {})
          .finally(() => resolve(envelope.payload as VoucherB2bOAuthCallbackPayload));
      } else if (envelope.type === 'XPOINT_VOUCHER_B2B_GOOGLE_AUTH_ERROR') {
        settled = true;
        cleanup();
        reject(new Error(envelope.error || 'Falha ao autenticar com Conta Google.'));
      }
    };

    const onWindowMessage = (ev: MessageEvent) => {
      if (ev.origin !== window.location.origin) return;
      handleEnvelope(ev.data);
    };

    const onStorageEvent = (ev: StorageEvent) => {
      if (ev.key === VOUCHER_B2B_OAUTH_RESULT_KEY && ev.newValue) {
        try {
          handleEnvelope(JSON.parse(ev.newValue));
        } catch {}
      }
    };

    window.addEventListener('message', onWindowMessage);
    window.addEventListener('storage', onStorageEvent);

    try {
      bc = new BroadcastChannel(VOUCHER_B2B_CHANNEL_NAME);
      bc.onmessage = (ev) => handleEnvelope(ev.data);
    } catch {}

    const closeWatchTimer = setInterval(() => {
      try {
        const storedRaw = localStorage.getItem(VOUCHER_B2B_OAUTH_RESULT_KEY);
        if (storedRaw) {
          handleEnvelope(JSON.parse(storedRaw));
          return;
        }
      } catch {}

      if (popup.closed && !settled) {
        // Aguarda 500ms extras para mensagens tardias de BroadcastChannel/storage antes de encerrar
        setTimeout(() => {
          if (settled) return;
          try {
            const lateRaw = localStorage.getItem(VOUCHER_B2B_OAUTH_RESULT_KEY);
            if (lateRaw) {
              handleEnvelope(JSON.parse(lateRaw));
              return;
            }
          } catch {}
          settled = true;
          cleanup();
          localStorage.removeItem(VOUCHER_B2B_OAUTH_PENDING_KEY);
          reject(new Error('Janela de login Google fechada antes de concluir a autenticação.'));
        }, 500);
      }
    }, 450);

    const globalTimeout = setTimeout(() => {
      if (!settled) {
        settled = true;
        cleanup();
        localStorage.removeItem(VOUCHER_B2B_OAUTH_PENDING_KEY);
        reject(new Error('Tempo limite excedido para autenticação com o Google. Tente novamente.'));
      }
    }, PENDING_TTL_MS);
  });
}
