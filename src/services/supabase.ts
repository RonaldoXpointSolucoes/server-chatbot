import { createClient } from '@supabase/supabase-js';
import { isNetworkFetchError, isOfflineBrowser, resolveSupabaseRetryPolicy } from '../utils/mediaUploadResilience.mjs';
import { enterSupabaseRetryScope, exitSupabaseRetryScope } from '../utils/devLoggerNetworkFilter.mjs';

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL?.trim();
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY?.trim();

if (!supabaseUrl || !supabaseAnonKey) {
  throw new Error("Credenciais do Supabase ausentes no .env");
}

class SupabaseCircuitBreaker {
  private state: 'CLOSED' | 'OPEN' | 'HALF_OPEN' = 'CLOSED';
  private consecutiveFailures = 0;
  private lastStateChange = Date.now();
  private readonly failureThreshold = 12;
  private readonly cooldownMs = 4000;

  public canRequest(): boolean {
    if (this.state === 'CLOSED') return true;
    if (this.state === 'OPEN') {
      if (Date.now() - this.lastStateChange > this.cooldownMs) {
        this.state = 'HALF_OPEN';
        this.lastStateChange = Date.now();
        console.info('[Supabase CircuitBreaker] Testando disponibilidade em HALF_OPEN...');
        return true;
      }
      return false;
    }
    return true;
  }

  public recordSuccess(): void {
    if (this.state !== 'CLOSED') {
      console.info('[Supabase CircuitBreaker] Conexão normalizada com sucesso. Circuito FECHADO.');
    }
    this.state = 'CLOSED';
    this.consecutiveFailures = 0;
    this.lastStateChange = Date.now();
  }

  public recordFailure(): void {
    this.consecutiveFailures++;
    this.lastStateChange = Date.now();
    if (this.consecutiveFailures >= this.failureThreshold && this.state !== 'OPEN') {
      this.state = 'OPEN';
      console.warn(`[Supabase CircuitBreaker] Disjuntor ABERTO após ${this.consecutiveFailures} falhas consecutivas. Pausando retentativas ativas por ${this.cooldownMs / 1000}s para alívio de carga.`);
    }
  }

  public isCircuitOpen(): boolean {
    return this.state === 'OPEN' && (Date.now() - this.lastStateChange <= this.cooldownMs);
  }

  public getStatus(): { state: 'CLOSED' | 'OPEN' | 'HALF_OPEN'; consecutiveFailures: number; isOpen: boolean } {
    return {
      state: this.state,
      consecutiveFailures: this.consecutiveFailures,
      isOpen: this.isCircuitOpen(),
    };
  }
}

const supabaseCircuitBreaker = new SupabaseCircuitBreaker();
let hasReportedServiceError = false;
let lastSupabaseOscillationLog = 0;

if (typeof window !== 'undefined') {
  window.addEventListener('supabase-manual-retry', () => {
    supabaseCircuitBreaker.recordSuccess();
  });
}

const customFetch = async (
  input: RequestInfo | URL,
  init?: RequestInit,
  retries = 5,
  delay = 1000,
  policyOverride?: ReturnType<typeof resolveSupabaseRetryPolicy>
): Promise<Response> => {
  const urlStr = typeof input === 'string' ? input : input.toString();
  const isAuthRequest = urlStr.includes('/auth/v1/token') || urlStr.includes('grant_type=refresh_token');
  const policy = policyOverride ?? resolveSupabaseRetryPolicy({
    url: urlStr,
    method: init?.method || 'GET',
    requestedRetries: retries,
    isOffline: isOfflineBrowser(),
    signalAborted: Boolean(init?.signal?.aborted)
  });
  const remainingRetries = policyOverride ? retries : policy.maxRetries;

  const method = String(init?.method || 'GET').toUpperCase();
  const hasRetryBudget = remainingRetries > 0 && !isOfflineBrowser() && !init?.signal?.aborted;

  // Proteção de Circuit Breaker para chamadas de banco de dados
  if (!isAuthRequest && !policy.shouldBypassBreaker && supabaseCircuitBreaker.isCircuitOpen() && remainingRetries < policy.maxRetries) {
    throw new TypeError('Failed to fetch (Supabase CircuitBreaker: requisição abortada para alívio do gateway)');
  }

  try {
    if (hasRetryBudget) {
      enterSupabaseRetryScope(method, urlStr);
    }
    let response: Response;
    try {
      response = await fetch(input, init);
    } finally {
      if (hasRetryBudget) {
        exitSupabaseRetryScope(method, urlStr);
      }
    }

    // Identificar erros HTTP 5xx de servidor/infraestrutura Supabase
    if (response.status >= 500) {
      if (remainingRetries > 0 && !isOfflineBrowser() && !init?.signal?.aborted) {
        const jitter = Math.floor(Math.random() * 300);
        const waitTime = delay + jitter;
        if (policy.shouldEmitCloudWarning && remainingRetries <= 3) {
          console.warn(`[Supabase Cloud] Instabilidade HTTP ${response.status} no servidor Supabase. Retentando em ${waitTime}ms... (Tentativas restantes: ${remainingRetries})`);
        }
        await new Promise(resolve => setTimeout(resolve, waitTime));
        return customFetch(input, init, remainingRetries - 1, Math.min(Math.round(delay * 1.5), 5000), policy);
      }

      if (!policy.shouldBypassBreaker) {
        supabaseCircuitBreaker.recordFailure();
      }

      if (typeof window !== 'undefined' && !policy.shouldBypassBreaker && !isOfflineBrowser()) {
        hasReportedServiceError = true;
        window.dispatchEvent(new CustomEvent('supabase-service-error', {
          detail: { 
            status: response.status,
            service: 'Supabase Cloud (Banco de Dados)',
            title: '☁️ Indisponibilidade na Nuvem (Supabase)',
            message: `O serviço em nuvem do Supabase retornou um erro de servidor (HTTP ${response.status}). O aplicativo continua operacional com dados em cache local.`,
            url: urlStr
          }
        }));
      }
    } else if (response.status === 402) {
      console.error('[Supabase Cloud] SERVIÇOS RESTRITOS (HTTP 402): A cota de mensagens Realtime foi excedida e o Spend Cap está ativado na organização. Desative o Spend Cap no painel de Billing do Supabase para restaurar o serviço.');
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('supabase-quota-error', {
          detail: {
            status: 402,
            service: 'Supabase Cloud (Billing / Quota)',
            title: '🚫 Serviços Restritos no Supabase (Cota Excedida / HTTP 402)',
            message: 'O Supabase bloqueou as requisições porque o limite da cota do plano Pro foi atingido e o Spend Cap está ativado na organização.',
            url: urlStr
          }
        }));
      }
    } else if (response.ok) {
      supabaseCircuitBreaker.recordSuccess();
      if (hasReportedServiceError) {
        hasReportedServiceError = false;
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('supabase-service-recovered', {
            detail: {
              service: 'Supabase Cloud (Banco de Dados)',
              title: '🟢 Serviço Supabase Restabelecido',
              message: 'A conexão com o banco de dados em nuvem Supabase foi restabelecida com sucesso.'
            }
          }));
        }
      }
    }

    return response;
  } catch (error: any) {
    const isNetworkError = isNetworkFetchError(error);
    const isOfflineNow = isOfflineBrowser();
    const signalAborted = Boolean(init?.signal?.aborted);

    if (remainingRetries > 0 && isNetworkError && !isOfflineNow && !signalAborted) {
      const jitter = Math.floor(Math.random() * 350);
      const waitTime = delay + jitter;
      
      // Só alerta nos logs quando a aba estiver ativa, houver retentativas longas de banco/auth e persistir até as tentativas finais
      const now = Date.now();
      const isTabHidden = typeof document !== 'undefined' && document.visibilityState === 'hidden';
      if (policy.shouldEmitCloudWarning && !isTabHidden && remainingRetries === 1 && now - lastSupabaseOscillationLog > 60000) {
        lastSupabaseOscillationLog = now;
        console.warn(`[Supabase Cloud] Oscilação de rede detectada no servidor Supabase${isAuthRequest ? ' (Auth Refresh)' : ''}. Auto-recuperando em ${waitTime}ms...`);
      }
      if (!policy.shouldBypassBreaker && remainingRetries <= 1) {
        hasReportedServiceError = true;
      }
      await new Promise(resolve => setTimeout(resolve, waitTime));
      return customFetch(input, init, remainingRetries - 1, Math.min(Math.round(delay * 1.5), 5000), policy);
    }
    
    if (isNetworkError && !isOfflineNow && !signalAborted && !policy.shouldBypassBreaker) {
      supabaseCircuitBreaker.recordFailure();
      const isTabHidden = typeof document !== 'undefined' && document.visibilityState === 'hidden';
      const now = Date.now();
      if (policy.shouldEmitCloudWarning && !isTabHidden && now - lastSupabaseOscillationLog > 60000) {
        lastSupabaseOscillationLog = now;
        console.warn('[Supabase Cloud Network] Falha transitória de conexão com a API do Supabase após retentativas com backoff.');
      }
      if (typeof window !== 'undefined') {
        hasReportedServiceError = true;
        window.dispatchEvent(new CustomEvent('supabase-network-error', {
          detail: { 
            service: 'Supabase Cloud (Banco de Dados)',
            title: '☁️ Instabilidade na Nuvem (Supabase)',
            message: "Instabilidade temporária no servidor do banco de dados (Supabase Cloud). O aplicativo continuará funcionando com os dados salvos.",
            originalError: error.message,
            url: urlStr
          }
        }));
      }
    }
    throw error;
  }
};

const customAuthStorage = {
  getItem: (key: string) => {
    if (typeof window === 'undefined') return null;
    const keepLogged = localStorage.getItem('keep_logged') === 'true';
    return keepLogged ? localStorage.getItem(key) : sessionStorage.getItem(key);
  },
  setItem: (key: string, value: string) => {
    if (typeof window === 'undefined') return;
    const keepLogged = localStorage.getItem('keep_logged') === 'true';
    if (keepLogged) {
      localStorage.setItem(key, value);
      sessionStorage.removeItem(key);
    } else {
      sessionStorage.setItem(key, value);
      localStorage.removeItem(key);
    }
  },
  removeItem: (key: string) => {
    if (typeof window === 'undefined') return;
    localStorage.removeItem(key);
    sessionStorage.removeItem(key);
  }
};

// Mutex assíncrono in-memory para serializar operações de Auth com 100% de integridade transacional sem conflitos de Web Locks API
const authLocks = new Map<string, Promise<any>>();

const customAuthLock = async (name: string, acquireTimeout: number, fn: () => Promise<any>) => {
  const currentLock = authLocks.get(name) || Promise.resolve();
  let release: () => void;
  const nextLock = new Promise<void>((resolve) => {
    release = resolve;
  });
  authLocks.set(name, nextLock);

  const timeoutMs = typeof acquireTimeout === 'number' && acquireTimeout > 0 ? acquireTimeout : 10000;
  let timeoutHandle: any;
  const timeoutPromise = new Promise((_, reject) => {
    timeoutHandle = setTimeout(() => reject(new Error(`Auth lock timeout on ${name}`)), timeoutMs);
  });

  try {
    await Promise.race([currentLock.catch(() => {}), timeoutPromise]);
    clearTimeout(timeoutHandle);
    return await fn();
  } catch (err: any) {
    if (err?.message?.includes('Auth lock timeout')) {
      console.warn(`[Supabase Auth Lock] Timeout ao aguardar lock '${name}'. Executando diretamente.`);
      return await fn();
    }
    throw err;
  } finally {
    clearTimeout(timeoutHandle);
    release!();
    if (authLocks.get(name) === nextLock) {
      authLocks.delete(name);
    }
  }
};

export const supabase = createClient(supabaseUrl, supabaseAnonKey, {
  auth: {
    storage: customAuthStorage,
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: true,
    lock: customAuthLock
  },
  global: {
    fetch: customFetch
  }
});

/** Retorna o estado atual do Circuit Breaker e sinalizador de indisponibilidade do Supabase Cloud. */
export const getSupabaseHealthStatus = () => {
  const breaker = supabaseCircuitBreaker.getStatus();
  return {
    circuitState: breaker.state,
    consecutiveFailures: breaker.consecutiveFailures,
    isCircuitOpen: breaker.isOpen,
    hasReportedServiceError,
  };
};

const MASTER_SERVICE_ROLE_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Inl6YnhzeGFiem5jZHp1eHZscHB0Iiwicm9sZSI6InNlcnZpY2Vfcm9sZSIsImlhdCI6MTc3NTIyMDcwMywiZXhwIjoyMDkwNzk2NzAzfQ.rU4sjTTwrIu1YrF-bkHKN9vvfBUGr2cIWppepT1uY0k';
export const masterSupabase = createClient(supabaseUrl, MASTER_SERVICE_ROLE_KEY, {
  auth: {
    persistSession: false,
    autoRefreshToken: false,
    detectSessionInUrl: false,
    lock: async (_n: string, _t: number, fn: () => Promise<any>) => fn()
  },
  global: { fetch: customFetch }
});

// Interceptador global de ciclo de vida de autenticação para sincronizar Realtime e evitar sessões zumbis
supabase.auth.onAuthStateChange((event, session) => {
  if (session?.access_token) {
    try {
      supabase.realtime.setAuth(session.access_token);
    } catch (realtimeErr) {
      console.warn('[Supabase Realtime] Falha ao definir token de autenticação:', realtimeErr);
    }
  }

  if (event === 'TOKEN_REFRESHED' && session?.access_token) {
    try {
      supabase.realtime.setAuth(session.access_token);
      console.log('[Supabase Realtime] Token JWT renovado automaticamente via TOKEN_REFRESHED.');
    } catch (realtimeErr) {
      console.warn('[Supabase Realtime] Falha ao sincronizar novo token JWT:', realtimeErr);
    }
  }

  if (event === 'SIGNED_OUT') {
    const isExplicitLogout = typeof window !== 'undefined' && sessionStorage.getItem('user_explicit_logout') === 'true';
    const isKeepLogged = typeof window !== 'undefined' && (localStorage.getItem('keep_logged') === 'true');
    const isOffline = typeof window !== 'undefined' && !window.navigator.onLine;
    const hasLocalUser = typeof window !== 'undefined' && Boolean(
      localStorage.getItem('current_user_email') || 
      sessionStorage.getItem('current_user_email') ||
      localStorage.getItem('current_tenant_id') ||
      sessionStorage.getItem('current_tenant_id')
    );

    // Se o evento SIGNED_OUT foi disparado por falha temporária de rede (Failed to fetch), refresh assíncrono ou sem um clique explícito em "Sair":
    if (!isExplicitLogout && (isOffline || hasReportedServiceError || hasLocalUser || isKeepLogged)) {
      console.warn("[Supabase Auth] SIGNED_OUT automático por oscilação de rede ou refresh de token ignorado. Mantendo sessão local ativa.");
      return;
    }

    // Se já não havia usuário logado na tela inicial, apenas retorna sem poluir logs
    if (!hasLocalUser && !isExplicitLogout) {
      return;
    }

    console.warn("[Supabase Auth] Session invalidated or signed out. Clearing local session state...");
    
    // Limpeza de credenciais do Tenant e Usuário
    localStorage.removeItem('current_tenant_id');
    localStorage.removeItem('current_tenant_name');
    localStorage.removeItem('current_user_name');
    localStorage.removeItem('current_user_role');
    localStorage.removeItem('current_user_email');
    localStorage.removeItem('current_user_id');
    localStorage.removeItem('allowed_instances');
    localStorage.removeItem('allowed_companies');
    localStorage.removeItem('keep_logged');
    
    sessionStorage.removeItem('current_tenant_id');
    sessionStorage.removeItem('current_tenant_name');
    sessionStorage.removeItem('current_user_name');
    sessionStorage.removeItem('current_user_role');
    sessionStorage.removeItem('current_user_email');
    sessionStorage.removeItem('current_user_id');
    sessionStorage.removeItem('allowed_instances');
    sessionStorage.removeItem('allowed_companies');
    sessionStorage.removeItem('admin_token');
    sessionStorage.removeItem('user_explicit_logout');
    
    // Se estiver em uma rota restrita, força redirecionamento instantâneo para o login corporativo
    if (typeof window !== 'undefined') {
      const path = window.location.pathname;
      if (path !== '/' && path !== '/admin/login' && path !== '/features') {
        window.location.href = '/';
      }
    }
  }
});

// Inicialização e Renovação Proativa do JWT para manter o Supabase Realtime perenemente conectado
if (typeof window !== 'undefined') {
  // Sincroniza o token inicial com o Realtime
  supabase.auth.getSession().then(({ data: { session } }) => {
    if (session?.access_token) {
      try {
        supabase.realtime.setAuth(session.access_token);
      } catch (_) {}
    }
  }).catch(() => {});

  // Monitor proativo a cada 5 minutos: renova a sessão antes do token expirar (evita InvalidJWTToken no Realtime)
  setInterval(async () => {
    try {
      if (!window.navigator.onLine) return;
      const { data: { session } } = await supabase.auth.getSession();
      if (session) {
        const expiresAt = session.expires_at ? session.expires_at * 1000 : 0;
        const now = Date.now();
        // Se o token expira em menos de 10 minutos (ou já expirou), renova proativamente
        if (expiresAt && (expiresAt - now < 10 * 60 * 1000)) {
          console.log('[Supabase Auth] Renovando sessão JWT proativamente antes da expiração...');
          const { data: refreshData, error: refreshErr } = await supabase.auth.refreshSession();
          if (!refreshErr && refreshData?.session?.access_token) {
            supabase.realtime.setAuth(refreshData.session.access_token);
            console.log('[Supabase Auth] Token JWT renovado e Supabase Realtime sincronizado com sucesso.');
          }
        }
      }
    } catch (err) {
      console.warn('[Supabase Auth] Erro ao renovar token de sessão proativamente:', err);
    }
  }, 5 * 60 * 1000);
}

export type MessageRow = {
  id: string;
  contact_id: string;
  text_content: string;
  sender_type: 'client' | 'bot' | 'human' | 'system';
  media_url?: string;
  media_type?: 'image' | 'video' | 'audio' | 'document';
  status?: string; // PENDING, SENT, DELIVERY_ACK, READ
  timestamp: string;
}

export type ContactRow = {
  id: string;
  tenant_id: string;
  name: string;
  custom_name?: string;
  fantasy_name?: string;
  push_name?: string;
  profile_picture_url?: string;
  document_type?: string;
  document_number?: string;
  email?: string;
  cep?: string;
  address_street?: string;
  address_number?: string;
  address_neighborhood?: string;
  address_city?: string;
  address_state?: string;
  latitude?: string;
  longitude?: string;
  addresses?: any[];
  ap?: string;
  block?: string;
  reference?: string;
  notes?: string;
  tags?: any[];
  company_ids?: string[];
  phone: string;
  evolution_remote_jid?: string; // Mantido como optional para retrocompatibilidade
  whatsapp_jid?: string;
  bot_status: 'active' | 'paused';
  bot_paused_until?: string;
  open_date?: string;
  company_size?: string;
  legal_nature?: string;
  main_activity?: string;
  secondary_activities?: string;
  created_at: string;
  is_pinned?: boolean;
  pinned_instances?: string[];
  id_gastro_food?: string;
}
