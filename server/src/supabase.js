import { config } from 'dotenv';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const envServer = path.resolve(__dirname, '../.env');
const envRoot = path.resolve(__dirname, '../../.env');

if (fs.existsSync(envServer)) {
  config({ path: envServer });
} else if (fs.existsSync(envRoot)) {
  config({ path: envRoot });
} else {
  config();
}

import { createClient } from '@supabase/supabase-js';
import WebSocket from 'ws';
import dns from 'dns';
import { isSpecialWhatsappJid, isValidBrDdd, parseBrPhone, selectBestOnWhatsAppResult } from './utils/brPhone.js';
import { isNonIdempotentMessageRestInsert } from './session-manager/outbound-dedup-guard.js';

try {
  dns.setDefaultResultOrder('ipv4first');
} catch (e) {}

const isNodeTestContext = Boolean(process.env.NODE_TEST_CONTEXT || process.env.NODE_ENV === 'test');
const supabaseUrl = (process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || 'https://yzbxsxabzncdzuxvlppt.supabase.co').trim();
const supabaseKey = (
  process.env.SUPABASE_SERVICE_ROLE_KEY ||
  process.env.VITE_SUPABASE_SERVICE_ROLE_KEY ||
  (isNodeTestContext ? 'test-offline-service-role-key' : '')
).trim();

if (!supabaseUrl || !supabaseKey) {
  console.error("ERRO: SUPABASE_URL ou SUPABASE_SERVICE_ROLE_KEY não definidos no .env");
}

class NodeSupabaseCircuitBreaker {
  constructor() {
    this.state = 'CLOSED'; // 'CLOSED' | 'OPEN' | 'HALF_OPEN'
    this.consecutiveFailures = 0;
    this.lastStateChange = Date.now();
    this.failureThreshold = 15;
    this.cooldownMs = 5000;
    this.coalesceWindowMs = 400;
    this.lastFailureTime = 0;
  }

  canRequest() {
    if (this.state === 'CLOSED') return true;
    if (this.state === 'OPEN') {
      if (Date.now() - this.lastStateChange > this.cooldownMs) {
        this.state = 'HALF_OPEN';
        this.consecutiveFailures = Math.floor(this.failureThreshold / 2);
        this.lastStateChange = Date.now();
        return true;
      }
      return false;
    }
    return true;
  }

  canExecute() {
    return this.canRequest();
  }

  recordSuccess() {
    if (this.state !== 'CLOSED') {
      console.info('[Supabase Node CircuitBreaker] Conexão normalizada com sucesso. Circuito FECHADO.');
    }
    this.state = 'CLOSED';
    this.consecutiveFailures = 0;
    this.lastStateChange = Date.now();
  }

  recordFailure() {
    // Se o disjuntor já está ABERTO, requisições bloqueadas não devem empurrar o cooldown para o futuro
    if (this.state === 'OPEN') {
      return;
    }

    const now = Date.now();
    if (this.lastFailureTime && (now - this.lastFailureTime < this.coalesceWindowMs)) {
      return;
    }
    if (this.lastFailureTime && (now - this.lastFailureTime > 20000)) {
      this.consecutiveFailures = 0;
    }
    this.lastFailureTime = now;
    this.consecutiveFailures++;
    if (this.consecutiveFailures >= this.failureThreshold) {
      this.state = 'OPEN';
      this.lastStateChange = Date.now();
      console.info(`[Supabase Node CircuitBreaker] ⚡ Disjuntor ABERTO após ${this.consecutiveFailures} janelas de falha consecutivas. Pausando retentativas ativas por ${this.cooldownMs / 1000}s para alívio do gateway.`);
    }
  }

  isCircuitOpen() {
    if (this.state === 'OPEN') {
      if (Date.now() - this.lastStateChange > this.cooldownMs) {
        this.state = 'HALF_OPEN';
        this.consecutiveFailures = Math.floor(this.failureThreshold / 2);
        this.lastStateChange = Date.now();
        console.info('[Supabase Node CircuitBreaker] Período de cooldown expirado. Transicionando para HALF_OPEN (permitindo requisições piloto)...');
        return false;
      }
      return true;
    }
    return false;
  }
}

export const nodeSupabaseCircuitBreaker = new NodeSupabaseCircuitBreaker();

export function isTransientSupabaseError(err) {
  if (!err) return false;
  const msg = String(err?.message || err?.details || err || '');
  const lowerMsg = msg.toLowerCase();
  const code = String(err?.code || '');
  const name = String(err?.name || '');
  return (
    msg.includes('CircuitBreaker') ||
    lowerMsg.includes('fetch failed') ||
    lowerMsg.includes('timeout') ||
    lowerMsg.includes('aborted due to timeout') ||
    msg.includes('ECONNRESET') ||
    msg.includes('ETIMEDOUT') ||
    msg.includes('EPIPE') ||
    msg.includes('ENOTFOUND') ||
    msg.includes('EAI_AGAIN') ||
    msg.includes('ECONNREFUSED') ||
    msg.includes('ConnectTimeoutError') ||
    msg.includes('SocketError') ||
    msg.includes('Connection closed') ||
    msg.includes('database connection') ||
    msg.includes('schema cache') ||
    msg.includes('Could not query the database') ||
    msg.includes('could not translate host name') ||
    msg.includes('connection pool') ||
    code === 'UND_ERR_CONNECT_TIMEOUT' ||
    code === 'UND_ERR_SOCKET' ||
    code === 'UND_ERR_BODY_TIMEOUT' ||
    code === 'UND_ERR_HEADERS_TIMEOUT' ||
    code === 'PGRST000' ||
    code === 'PGRST001' ||
    code === 'PGRST002' ||
    code === '57P01' ||
    code === '57P02' ||
    code === '57P03' ||
    code === '53300' ||
    name === 'AbortError' ||
    name === 'TimeoutError'
  );
}

/**
 * Classifica (case-insensitive) se uma falha de fetch para o Supabase é transitória e pode ser retentada,
 * incluindo os aborts internos `SUPABASE_FETCH_TIMEOUT_<ms>MS`, `SUPABASE_WALL_TIMEOUT` e `SUPABASE_BODY_TIMEOUT`.
 */
export function isRetryableSupabaseFetchError(error) {
  if (!error) return false;
  const errorMsg = String(error?.message || error || '');
  if (errorMsg.includes('CircuitBreaker')) return false;
  const lowerMsg = errorMsg.toLowerCase();
  const errorCode = String(error?.code || error?.cause?.code || '');
  const errorName = String(error?.name || '');
  return (
    lowerMsg.includes('fetch failed') ||
    lowerMsg.includes('timeout') ||
    lowerMsg.includes('econnreset') ||
    lowerMsg.includes('etimedout') ||
    lowerMsg.includes('epipe') ||
    lowerMsg.includes('enotfound') ||
    lowerMsg.includes('eai_again') ||
    lowerMsg.includes('econnrefused') ||
    lowerMsg.includes('connecttimeouterror') ||
    lowerMsg.includes('socketerror') ||
    lowerMsg.includes('connection closed') ||
    lowerMsg.includes('database connection') ||
    errorCode === 'UND_ERR_CONNECT_TIMEOUT' ||
    errorCode === 'UND_ERR_SOCKET' ||
    errorCode === 'UND_ERR_BODY_TIMEOUT' ||
    errorCode === 'UND_ERR_HEADERS_TIMEOUT' ||
    errorCode === 'ECONNRESET' ||
    errorCode === 'ETIMEDOUT' ||
    errorName === 'AbortError' ||
    errorName === 'TimeoutError'
  );
}

/**
 * Requisição segura para repetir após timeout: leituras (GET/HEAD/OPTIONS), RPCs do PostgREST e upserts
 * idempotentes (`Prefer: resolution=merge-duplicates|ignore-duplicates`).
 */
export function isIdempotentSupabaseRequest(url, options = {}) {
  const method = String(options?.method || 'GET').toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return true;
  const urlStr = typeof url === 'string' ? url : String(url || '');
  if (urlStr.includes('/rest/v1/rpc/')) return true;
  const headers = options?.headers;
  let prefer = '';
  if (headers && typeof headers.get === 'function') {
    prefer = String(headers.get('Prefer') || headers.get('prefer') || '');
  } else if (headers && typeof headers === 'object') {
    prefer = String(headers.Prefer || headers.prefer || '');
  }
  return /resolution=(?:merge|ignore)-duplicates/i.test(prefer);
}

/**
 * Timeout ocorrido DEPOIS que a requisição pode ter chegado ao servidor (aguardando headers/corpo).
 * Timeouts de CONEXÃO (`UND_ERR_CONNECT_TIMEOUT` / `ConnectTimeoutError`) não entram aqui.
 */
export function isPostSendTimeoutError(error) {
  if (!error) return false;
  const msg = String(error?.message || error || '');
  const lower = msg.toLowerCase();
  const code = String(error?.code || error?.cause?.code || '');
  if (code === 'UND_ERR_CONNECT_TIMEOUT' || lower.includes('connecttimeouterror')) return false;
  return (
    lower.includes('timeout') ||
    code === 'UND_ERR_BODY_TIMEOUT' ||
    code === 'UND_ERR_HEADERS_TIMEOUT' ||
    error?.name === 'AbortError' ||
    error?.name === 'TimeoutError'
  );
}

/**
 * Fetch resiliente com retry, jitter exponencial e tratamento de falhas de conexão / 5xx
 * para comunicação transparente e ininterrupta do Node.js com a API Supabase Cloud.
 */
async function resilientFetch(url, options = {}, retries = 2, delay = 600) {
  if (nodeSupabaseCircuitBreaker.isCircuitOpen()) {
    throw new Error('Supabase Node CircuitBreaker: Requisição pausada temporariamente para recuperação do gateway Supabase');
  }

  const urlStr = typeof url === 'string' ? url : String(url || '');
  const isStorageRequest = urlStr.includes('/storage/v1/');
  const isNonCriticalTelemetry = urlStr.includes('/rest/v1/system_logs') || urlStr.includes('/rest/v1/wa_incoming_messages');
  const isNonIdempotentInsert = isNonIdempotentMessageRestInsert(urlStr, options?.method);
  const timeoutMs = isStorageRequest ? 60000 : 15000;
  const effectiveRetries = isNonIdempotentInsert
    ? 0
    : ((isStorageRequest || isNonCriticalTelemetry) ? Math.min(retries, 1) : retries);

  const fetchOptions = (() => {
    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort(new Error(`SUPABASE_FETCH_TIMEOUT_${timeoutMs}MS`));
    }, timeoutMs);
    if (options.signal) {
      if (options.signal.aborted) {
        clearTimeout(timer);
        controller.abort(options.signal.reason);
      } else {
        options.signal.addEventListener('abort', () => {
          clearTimeout(timer);
          controller.abort(options.signal.reason);
        }, { once: true });
      }
    }
    return { merged: { ...options, signal: controller.signal }, timer, controller };
  })();

  let raceTimer = null;
  try {
    const response = await Promise.race([
      fetch(url, fetchOptions.merged),
      new Promise((_, reject) => {
        raceTimer = setTimeout(() => {
          try { fetchOptions.controller.abort(new Error('SUPABASE_WALL_TIMEOUT')); } catch {}
          reject(new Error(`Timeout ao conectar ao Supabase (${timeoutMs}ms)`));
        }, timeoutMs + 500);
      })
    ]);
    if (raceTimer) { clearTimeout(raceTimer); raceTimer = null; }
    
    // Tratamento de instabilidade HTTP 5xx do gateway / servidor Supabase Cloud (500, 502, 503, 504, 520-524)
    if (response.status >= 500 && effectiveRetries > 0) {
      clearTimeout(fetchOptions.timer);
      const jitter = Math.floor(Math.random() * 300);
      const waitTime = delay + jitter;
      if (effectiveRetries <= 1) {
        console.info(`[Supabase/HTTP] Instabilidade HTTP ${response.status} na API Supabase. Retentando em ${waitTime}ms... (${effectiveRetries} retentativas restantes)`);
      }
      await new Promise(resolve => setTimeout(resolve, waitTime));
      return resilientFetch(url, options, effectiveRetries - 1, Math.min(Math.round(delay * 1.5), 4000));
    }

    // Para chamadas REST/Auth/RPC (não-Storage), consome o body dentro da janela de timeout estrita
    // prevenindo travamento perpétuo de Promises caso o stream TCP/TLS congele após os headers (Node Undici GC bug)
    let safeResponse = response;
    if (!isStorageRequest) {
      const methodUpper = String(options.method || 'GET').toUpperCase();
      const isNullBodyStatus = response.status === 204 || response.status === 205 || response.status === 304 || methodUpper === 'HEAD';
      if (isNullBodyStatus) {
        clearTimeout(fetchOptions.timer);
        safeResponse = new Response(null, {
          status: response.status,
          statusText: response.statusText,
          headers: response.headers
        });
      } else {
        let bodyTimer = null;
        try {
          const bodyBuffer = await Promise.race([
            response.arrayBuffer(),
            new Promise((_, reject) => {
              bodyTimer = setTimeout(() => {
                try { fetchOptions.controller.abort(new Error('SUPABASE_BODY_TIMEOUT')); } catch {}
                reject(new Error(`Timeout na leitura de resposta do Supabase (${timeoutMs}ms)`));
              }, timeoutMs);
            })
          ]);
          safeResponse = new Response(bodyBuffer, {
            status: response.status,
            statusText: response.statusText,
            headers: response.headers
          });
        } finally {
          if (bodyTimer) clearTimeout(bodyTimer);
          clearTimeout(fetchOptions.timer);
        }
      }
    } else {
      clearTimeout(fetchOptions.timer);
    }
    
    if (safeResponse.ok) {
      nodeSupabaseCircuitBreaker.recordSuccess();
    } else if (safeResponse.status >= 500 && effectiveRetries === 0 && !isStorageRequest && !isNonCriticalTelemetry) {
      nodeSupabaseCircuitBreaker.recordFailure();
    }

    return safeResponse;
  } catch (error) {
    if (raceTimer) clearTimeout(raceTimer);
    clearTimeout(fetchOptions.timer);
    const errorMsg = error?.message || String(error);
    const errorCode = error?.code || '';
    
    // Se o erro foi gerado pelo próprio CircuitBreaker, NÃO grava como nova falha da rede Supabase!
    if (errorMsg.includes('CircuitBreaker')) {
      throw error;
    }

    // Caso Mayara (19/12/2026): o abort interno usa `SUPABASE_FETCH_TIMEOUT_15000MS` (MAIÚSCULO, name='Error'),
    // que o antigo teste case-sensitive (`Timeout`/`timeout`) nunca reconhecia -> ZERO retentativas em timeout.
    // Cancelamentos explícitos do chamador (options.signal abortado) NUNCA são retentados.
    const callerAborted = Boolean(options?.signal?.aborted);
    // Escritas não-idempotentes (POST/PATCH/PUT/DELETE fora de upsert/RPC) NÃO são retentadas após timeout de
    // leitura/resposta, pois o servidor pode já ter gravado (evita duplicidade). Falhas de CONEXÃO (requisição
    // nunca enviada) seguem retentáveis para qualquer método.
    const blockedUnsafeTimeoutRetry =
      !isIdempotentSupabaseRequest(urlStr, options) && isPostSendTimeoutError(error);
    const isTransientNetworkError = !callerAborted && !blockedUnsafeTimeoutRetry && isRetryableSupabaseFetchError(error);

    if (isTransientNetworkError && effectiveRetries > 0 && !nodeSupabaseCircuitBreaker.isCircuitOpen()) {
      const jitter = Math.floor(Math.random() * 350);
      const waitTime = delay + jitter;
      if (effectiveRetries <= 1) {
        console.info(`[Supabase/Network] Auto-recuperando conexão (${errorMsg || errorCode}) em ${waitTime}ms... (${effectiveRetries} retentativas restantes)`);
      }
      await new Promise(resolve => setTimeout(resolve, waitTime));
      return resilientFetch(url, options, effectiveRetries - 1, Math.min(Math.round(delay * 1.5), 4000));
    }
    
    if (effectiveRetries === 0 && !isStorageRequest && !isNonCriticalTelemetry) {
      nodeSupabaseCircuitBreaker.recordFailure();
    }
    throw error;
  }
}

// Para prevenir o TypeError: connToClose.close is not a function do realtime-js
// Injetamos um transport WebSocket válido globalmente/locamente e fetch resiliente com retentativas
export const supabase = createClient(supabaseUrl, supabaseKey, {
  auth: {
    persistSession: false,
    autoRefreshToken: false,
    detectSessionInUrl: false
  },
  global: {
    fetch: resilientFetch
  },
  realtime: {
    transport: WebSocket
  }
});

export const NODE_ID = (process.env.NODE_ID || `worker-local-${Math.random().toString(36).substring(7)}`).trim();
console.log(`[Worker Boot] Inicializado com NODE_ID: ${NODE_ID}`);

export async function retryWithBackoff(fn, retries = 1, delay = 600, maxWallMs = 20000) {
  let opTimer = null;
  try {
    const res = await Promise.race([
      Promise.resolve().then(() => fn()),
      new Promise((_, reject) => {
        opTimer = setTimeout(() => reject(new Error(`Timeout em operação retryWithBackoff (${maxWallMs}ms)`)), maxWallMs);
      })
    ]);
    if (opTimer) { clearTimeout(opTimer); opTimer = null; }
    if (res && typeof res === 'object' && res.error && retries > 0) {
      if (isTransientSupabaseError(res.error) && !nodeSupabaseCircuitBreaker.isCircuitOpen()) {
        const jitter = Math.floor(Math.random() * 300);
        const nextDelay = delay + jitter;
        await new Promise(resolve => setTimeout(resolve, nextDelay));
        return retryWithBackoff(fn, retries - 1, Math.min(Math.round(delay * 1.5), 4000), maxWallMs);
      }
    }
    return res;
  } catch (error) {
    if (opTimer) { clearTimeout(opTimer); opTimer = null; }
    const errorMsg = error?.message || String(error);
    if (errorMsg.includes('CircuitBreaker') || nodeSupabaseCircuitBreaker.isCircuitOpen()) {
      throw error;
    }
    const errorCode = error?.code || '';
    const errorName = error?.name || '';
    const status = error?.status || error?.statusCode;

    const isNetworkError = 
      isTransientSupabaseError(error) ||
      errorMsg.includes('fetch failed') ||
      errorMsg.includes('Timeout') ||
      errorMsg.includes('timeout') ||
      errorCode === 'UND_ERR_CONNECT_TIMEOUT' ||
      errorCode === 'UND_ERR_SOCKET' ||
      errorCode === 'UND_ERR_BODY_TIMEOUT' ||
      errorCode === 'UND_ERR_HEADERS_TIMEOUT' ||
      errorMsg.includes('ConnectTimeoutError') ||
      errorMsg.includes('SocketError') ||
      errorMsg.includes('Connection closed') ||
      errorMsg.includes('database connection') ||
      errorMsg.includes('schema cache') ||
      errorMsg.includes('Could not query the database') ||
      errorMsg.includes('ECONNRESET') ||
      errorMsg.includes('ETIMEDOUT') ||
      errorMsg.includes('EPIPE') ||
      errorMsg.includes('ENOTFOUND') ||
      errorMsg.includes('EAI_AGAIN') ||
      errorMsg.includes('ECONNREFUSED') ||
      errorName === 'AbortError' ||
      errorName === 'TimeoutError' ||
      (typeof status === 'number' && status >= 500);
        
    if (retries > 0 && isNetworkError) {
      const jitter = Math.floor(Math.random() * 300);
      const nextDelay = delay + jitter;
      console.info(`[Supabase/Network] Recuperando oscilação temporária (${errorMsg || errorCode}) em ${nextDelay}ms... (${retries} retentativas restantes)`);
      await new Promise(resolve => setTimeout(resolve, nextDelay));
      return retryWithBackoff(fn, retries - 1, Math.min(Math.round(delay * 1.5), 4000), maxWallMs);
    }
    throw error;
  }
}

// Cache em memória para JIDs já verificados via onWhatsApp ou fixos (evita roundtrips redundantes)
const resolvedJidCache = new Map();
const JID_CACHE_TTL_MS = 60 * 60 * 1000; // 1 hora

/**
 * Limpa o cache de JIDs resolvidos (útil em testes unitários ou reset administrativo).
 */
export function clearResolvedJidCache() {
  resolvedJidCache.clear();
}

const NON_USER_SPECIAL_SUFFIXES = ['@g.us', '@broadcast', '@newsletter'];

function isObviouslyInvalidTargetDigits(digits) {
  if (!digits || typeof digits !== 'string') return true;
  if (digits.length < 7 || digits.length > 16) return true;
  if (/^(\d)\1+$/.test(digits)) return true;
  if (/^550{6,}$/.test(digits)) return true;
  if (digits.startsWith('55') && (digits.length === 12 || digits.length === 13)) {
    const dddStr = digits.slice(2, 4);
    const subscriber = digits.slice(4);
    if (dddStr === '00' || /^0+$/.test(subscriber)) return true;
  }
  return false;
}

function isNonUserSpecialJid(jid) {
  if (!jid || typeof jid !== 'string') return false;
  const lower = jid.trim().toLowerCase();
  return lower.includes('@broadcast') || NON_USER_SPECIAL_SUFFIXES.some((s) => lower.endsWith(s));
}

function repairDuplicateBrDdi(rawDigits) {
  if (!rawDigits || typeof rawDigits !== 'string') return null;
  // Caso 1: 14 ou 15 dígitos com DDI 55 duplicado antes de número BR completo (ex: 555511987654321 -> 5511987654321)
  const fullDupMatch = rawDigits.match(/^55(55([1-9]{2})9?\d{8})$/);
  if (fullDupMatch && isValidBrDdd(Number(fullDupMatch[2]))) {
    return { repairedPhone: fullDupMatch[1], skipBrRePrepend: false };
  }
  // Caso 2: 13 dígitos iniciados por 5555 onde o 5º dígito é 0 ou 1 (impossível ser assinante do DDD 55/RS; ex: 5555119247616 -> 55119247616)
  const shortDupMatch = rawDigits.match(/^55(55(1[1-9])\d{7})$/);
  if (shortDupMatch && isValidBrDdd(Number(shortDupMatch[2]))) {
    return { repairedPhone: shortDupMatch[1], skipBrRePrepend: true };
  }
  return null;
}

async function lookupReversePhoneFromLid(sock, lidDigits) {
  if (!sock || !lidDigits) return null;
  try {
    const getKeyFn = sock?.authState?.keys?.get;
    if (typeof getKeyFn === 'function') {
      const reverseKey = `${lidDigits}_reverse`;
      const res = await getKeyFn.call(sock.authState.keys, 'lid-mapping', [reverseKey]);
      const mapped = res?.[reverseKey];
      if (mapped) {
        const cleanPn = String(mapped).split('@')[0].split(':')[0].replace(/\D/g, '');
        if (cleanPn && cleanPn !== lidDigits && cleanPn.length >= 10 && cleanPn.length <= 15) {
          return cleanPn;
        }
      }
    }
  } catch {}

  try {
    const getPnFn = sock?.signalRepository?.lidMapping?.getPNForLID;
    if (typeof getPnFn === 'function') {
      const pnJid = await getPnFn.call(sock.signalRepository.lidMapping, `${lidDigits}@lid`);
      if (pnJid) {
        const cleanPn = String(pnJid).split('@')[0].split(':')[0].replace(/\D/g, '');
        if (cleanPn && cleanPn !== lidDigits && cleanPn.length >= 10 && cleanPn.length <= 15) {
          return cleanPn;
        }
      }
    }
  } catch {}

  return null;
}

async function queryOnWhatsAppWithTimeout(sock, candidates, timeoutMs) {
  if (!sock || typeof sock.onWhatsApp !== 'function') {
    return { attempted: false, failed: false, results: null };
  }
  try {
    const onWhatsAppPromise = sock.onWhatsApp(...candidates);
    Promise.resolve(onWhatsAppPromise).catch(() => {});
    let waTimer;
    const timeoutPromise = new Promise((_, reject) => {
      waTimer = setTimeout(() => reject(new Error('TIMEOUT_ONWHATSAPP')), timeoutMs);
    });
    const results = await Promise.race([onWhatsAppPromise, timeoutPromise]).finally(() => clearTimeout(waTimer));
    return {
      attempted: true,
      failed: false,
      results: Array.isArray(results) ? results : []
    };
  } catch {
    return { attempted: true, failed: true, results: null };
  }
}

function storeVerifiedJidCache(keys, jid) {
  if (!jid) return;
  const now = Date.now();
  for (const k of keys) {
    if (k) {
      resolvedJidCache.set(k, { result: jid, timestamp: now });
    }
  }
  while (resolvedJidCache.size > 5000) {
    const oldestKey = resolvedJidCache.keys().next().value;
    if (oldestKey === undefined) break;
    resolvedJidCache.delete(oldestKey);
  }
}

/**
 * Resolve, repara e valida a existência do destinatário no WhatsApp:
 * - Repara DDI duplicado 5555... (ex: 5555119247616 -> 55119247616);
 * - Preserva/traduz @lid nativo e converte LIDs de 14-16 dígitos disfarçados de @s.whatsapp.net em @lid;
 * - Detecta números convencionais/fixos sem conta ativa no WhatsApp (exists: false), mantendo fail-open em erro de rede.
 */
export async function resolveAndValidateTargetJid(sock, rawTarget, tenantId, options = {}) {
  if (!rawTarget || typeof rawTarget !== 'string') {
    return { jid: rawTarget, exists: false, isLid: false };
  }

  const trimmed = rawTarget.trim();
  if (!trimmed) {
    return { jid: rawTarget, exists: false, isLid: false };
  }

  if (isNonUserSpecialJid(trimmed)) {
    return { jid: trimmed, exists: true, isLid: false };
  }

  const lower = trimmed.toLowerCase();
  const onWhatsAppTimeoutMs = Math.min(Math.max(Number(options?.onWhatsAppTimeoutMs) || 2500, 300), 8000);

  // 1) Suporte nativo a @lid (Click-to-WhatsApp Ads / privacidade de número da Meta)
  if (lower.endsWith('@lid') || lower.includes('@lid')) {
    const lidDigits = trimmed.split('@')[0].split(':')[0].replace(/\D/g, '');
    if (!lidDigits) {
      return { jid: trimmed, exists: false, isLid: true };
    }
    if (!options?._depth) {
      const mappedPn = await lookupReversePhoneFromLid(sock, lidDigits);
      if (mappedPn) {
        return resolveAndValidateTargetJid(sock, mappedPn, tenantId, { ...options, _depth: 1 });
      }
    }
    return { jid: `${lidDigits}@lid`, exists: true, isLid: true };
  }

  // 2) Reparo de DDI duplicado 5555... (69 contatos em produção)
  const rawUserDigits = trimmed.split('@')[0].split(':')[0].replace(/\D/g, '');
  const dupRepair = repairDuplicateBrDdi(rawUserDigits);
  const repairedPhone = dupRepair?.repairedPhone;

  const tPrefix = `${tenantId || 'global'}_`;
  const cacheKey = `${tPrefix}${repairedPhone || trimmed}`;

  if (dupRepair?.skipBrRePrepend && repairedPhone) {
    const cachedShort = resolvedJidCache.get(cacheKey);
    if (cachedShort && (Date.now() - cachedShort.timestamp < JID_CACHE_TTL_MS)) {
      return {
        jid: cachedShort.result,
        exists: true,
        isLid: String(cachedShort.result).endsWith('@lid'),
        repairedPhone
      };
    }
    const check = await queryOnWhatsAppWithTimeout(sock, [repairedPhone], onWhatsAppTimeoutMs);
    if (check.attempted && !check.failed) {
      const verifiedJid = selectBestOnWhatsAppResult(check.results, [repairedPhone]);
      if (verifiedJid) {
        storeVerifiedJidCache([cacheKey, `${tPrefix}${trimmed}`], verifiedJid);
        return {
          jid: verifiedJid,
          exists: true,
          isLid: verifiedJid.endsWith('@lid'),
          repairedPhone
        };
      }
      return {
        jid: `${repairedPhone}@s.whatsapp.net`,
        exists: false,
        isLid: false,
        repairedPhone
      };
    }
    return {
      jid: `${repairedPhone}@s.whatsapp.net`,
      exists: true,
      isLid: false,
      repairedPhone
    };
  }

  const cached = resolvedJidCache.get(cacheKey);
  if (cached && (Date.now() - cached.timestamp < JID_CACHE_TTL_MS)) {
    return {
      jid: cached.result,
      exists: true,
      isLid: String(cached.result).endsWith('@lid'),
      ...(repairedPhone ? { repairedPhone } : {})
    };
  }

  const parsed = parseBrPhone(repairedPhone || trimmed);
  if (!parsed || !parsed.clean) {
    return { jid: trimmed, exists: false, isLid: false };
  }
  if (parsed.preserveAsIs) {
    const isLidTarget = parsed.clean.toLowerCase().endsWith('@lid');
    return { jid: parsed.clean, exists: true, isLid: isLidTarget };
  }

  const clean = parsed.clean;
  if (isObviouslyInvalidTargetDigits(clean)) {
    return {
      jid: `${clean}@s.whatsapp.net`,
      exists: false,
      isLid: false,
      ...(repairedPhone ? { repairedPhone } : {})
    };
  }
  const normalizedCache = resolvedJidCache.get(`${tPrefix}${clean}`);
  if (normalizedCache && (Date.now() - normalizedCache.timestamp < JID_CACHE_TTL_MS)) {
    return {
      jid: normalizedCache.result,
      exists: true,
      isLid: String(normalizedCache.result).endsWith('@lid'),
      ...(repairedPhone ? { repairedPhone } : {})
    };
  }

  // 3) Detecção dos 208 LIDs disfarçados de <14-16_digitos>@s.whatsapp.net
  if (!parsed.isBrazilian && clean.length >= 14 && clean.length <= 16) {
    if (!options?._depth) {
      const mappedPn = await lookupReversePhoneFromLid(sock, clean);
      if (mappedPn) {
        return resolveAndValidateTargetJid(sock, mappedPn, tenantId, { ...options, _depth: 1 });
      }
    }

    const check = await queryOnWhatsAppWithTimeout(sock, [`${clean}@s.whatsapp.net`], onWhatsAppTimeoutMs);
    if (check.attempted && !check.failed) {
      const verifiedJid = selectBestOnWhatsAppResult(check.results, [clean]);
      if (verifiedJid) {
        storeVerifiedJidCache([cacheKey, `${tPrefix}${clean}`], verifiedJid);
        return {
          jid: verifiedJid,
          exists: true,
          isLid: verifiedJid.endsWith('@lid'),
          ...(repairedPhone ? { repairedPhone } : {})
        };
      }
      // onWhatsApp confirmou sem erro de rede que não existe como @s.whatsapp.net -> LID disfarçado!
      return {
        jid: `${clean}@lid`,
        exists: true,
        isLid: true
      };
    }

    return {
      jid: `${clean}@s.whatsapp.net`,
      exists: true,
      isLid: false,
      ...(repairedPhone ? { repairedPhone } : {})
    };
  }

  // 4) Telefones brasileiros (+55 em todos os DDDs 11..99: fixos, estritamente 9 dígitos e variação 8/9 dígitos)
  if (parsed.isBrazilian) {
    const { isLandline, phone8, phone9, candidates, fallbackPhone, hasEquivalent8And9 } = parsed;
    const fallbackNumber = isLandline ? phone8 : (!hasEquivalent8And9 ? clean : fallbackPhone);
    const fallbackJid = `${fallbackNumber}@s.whatsapp.net`;

    const check = await queryOnWhatsAppWithTimeout(sock, candidates, onWhatsAppTimeoutMs);
    if (check.attempted && !check.failed) {
      const verifiedJid = selectBestOnWhatsAppResult(check.results, candidates);
      if (verifiedJid) {
        storeVerifiedJidCache(
          [cacheKey, `${tPrefix}${clean}`, phone8 ? `${tPrefix}${phone8}` : null, phone9 ? `${tPrefix}${phone9}` : null],
          verifiedJid
        );
        return {
          jid: verifiedJid,
          exists: true,
          isLid: verifiedJid.endsWith('@lid'),
          ...(repairedPhone ? { repairedPhone } : {})
        };
      }
      // onWhatsApp executou com sucesso e confirmou que nenhuma variante existe no WhatsApp
      return {
        jid: fallbackJid,
        exists: false,
        isLid: false,
        ...(repairedPhone ? { repairedPhone } : {})
      };
    }

    // Fail-open defensivo quando socket está offline ou onWhatsApp oscilou/expirou
    if (hasEquivalent8And9 && tenantId) {
      try {
        const { data: contact } = await supabase
          .from('contacts')
          .select('whatsapp_jid, phone')
          .eq('tenant_id', tenantId)
          .in('phone', candidates)
          .limit(1)
          .maybeSingle();

        if (contact?.whatsapp_jid && contact.whatsapp_jid.includes('@s.whatsapp.net')) {
          const contactDigits = contact.whatsapp_jid.split('@')[0].split(':')[0].replace(/\D/g, '');
          if (candidates.includes(contactDigits)) {
            return {
              jid: contact.whatsapp_jid,
              exists: true,
              isLid: false,
              ...(repairedPhone ? { repairedPhone } : {})
            };
          }
        }
      } catch {}
    }

    return {
      jid: fallbackJid,
      exists: true,
      isLid: false,
      ...(repairedPhone ? { repairedPhone } : {})
    };
  }

  // 5) Outros telefones convencionais (internacionais 10-13 dígitos)
  const fallbackIntlJid = `${clean}@s.whatsapp.net`;
  const checkIntl = await queryOnWhatsAppWithTimeout(sock, [fallbackIntlJid], onWhatsAppTimeoutMs);
  if (checkIntl.attempted && !checkIntl.failed) {
    const verifiedJid = selectBestOnWhatsAppResult(checkIntl.results, [clean]);
    if (verifiedJid) {
      storeVerifiedJidCache([cacheKey, `${tPrefix}${clean}`], verifiedJid);
      return {
        jid: verifiedJid,
        exists: true,
        isLid: verifiedJid.endsWith('@lid'),
        ...(repairedPhone ? { repairedPhone } : {})
      };
    }
    return {
      jid: fallbackIntlJid,
      exists: false,
      isLid: false,
      ...(repairedPhone ? { repairedPhone } : {})
    };
  }

  return {
    jid: fallbackIntlJid,
    exists: true,
    isLid: false,
    ...(repairedPhone ? { repairedPhone } : {})
  };
}

/**
 * Resolve e normaliza o JID real do destinatário WhatsApp para o Brasil (+55) em todos os DDDs (11..99).
 * Mantém assinatura 100% retrocompatível retornando Promise<string>.
 */
export async function resolveTargetJid(sock, jid, tenantId, options = {}) {
  if (!jid || typeof jid !== 'string') return jid;
  const resolved = await resolveAndValidateTargetJid(sock, jid, tenantId, options);
  return resolved?.jid || jid;
}


