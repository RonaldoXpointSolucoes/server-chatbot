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
import { isSpecialWhatsappJid, parseBrPhone, selectBestOnWhatsAppResult } from './utils/brPhone.js';
import { isNonIdempotentMessageRestInsert } from './session-manager/outbound-dedup-guard.js';

try {
  dns.setDefaultResultOrder('ipv4first');
} catch (e) {}

const supabaseUrl = (process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || 'https://yzbxsxabzncdzuxvlppt.supabase.co').trim();
const supabaseKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.VITE_SUPABASE_SERVICE_ROLE_KEY || '').trim();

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
    const errorName = error?.name || '';
    
    // Se o erro foi gerado pelo próprio CircuitBreaker, NÃO grava como nova falha da rede Supabase!
    if (errorMsg.includes('CircuitBreaker')) {
      throw error;
    }

    const isTransientNetworkError = 
      errorMsg.includes('fetch failed') ||
      errorMsg.includes('Timeout') ||
      errorMsg.includes('timeout') ||
      errorMsg.includes('ECONNRESET') ||
      errorMsg.includes('ETIMEDOUT') ||
      errorMsg.includes('EPIPE') ||
      errorMsg.includes('ENOTFOUND') ||
      errorMsg.includes('EAI_AGAIN') ||
      errorMsg.includes('ECONNREFUSED') ||
      errorCode === 'UND_ERR_CONNECT_TIMEOUT' ||
      errorCode === 'UND_ERR_SOCKET' ||
      errorCode === 'UND_ERR_BODY_TIMEOUT' ||
      errorCode === 'UND_ERR_HEADERS_TIMEOUT' ||
      errorMsg.includes('ConnectTimeoutError') ||
      errorMsg.includes('SocketError') ||
      errorMsg.includes('Connection closed') ||
      errorMsg.includes('database connection') ||
      errorName === 'AbortError' ||
      errorName === 'TimeoutError';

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

/**
 * Resolve e normaliza o JID real do destinatário WhatsApp para o Brasil (+55) em todos os DDDs (11..99).
 * Consulta o socket Baileys (onWhatsApp) como fonte primária para variação 8 vs 9 dígitos em qualquer estado,
 * usando 'contacts' e heurística regional apenas como fallback sem poluir o cache definitivo.
 */
export async function resolveTargetJid(sock, jid, tenantId, options = {}) {
  if (!jid || typeof jid !== 'string') return jid;
  if (isSpecialWhatsappJid(jid)) return jid;

  const tPrefix = `${tenantId || 'global'}_`;
  const cacheKey = `${tPrefix}${jid}`;
  const cached = resolvedJidCache.get(cacheKey);
  if (cached && (Date.now() - cached.timestamp < JID_CACHE_TTL_MS)) {
    return cached.result;
  }

  const parsed = parseBrPhone(jid);
  if (!parsed || !parsed.clean) return jid;
  if (parsed.preserveAsIs) return parsed.clean;

  const clean = parsed.clean;
  const normalizedCache = resolvedJidCache.get(`${tPrefix}${clean}`);
  if (normalizedCache && (Date.now() - normalizedCache.timestamp < JID_CACHE_TTL_MS)) {
    return normalizedCache.result;
  }

  if (parsed.isBrazilian) {
    const { isLandline, phone8, phone9, candidates, fallbackPhone, hasEquivalent8And9 } = parsed;

    const saveAndReturn = (finalJid) => {
      if (finalJid) {
        const now = Date.now();
        resolvedJidCache.set(cacheKey, { result: finalJid, timestamp: now });
        if (phone8) resolvedJidCache.set(`${tPrefix}${phone8}`, { result: finalJid, timestamp: now });
        if (phone9) resolvedJidCache.set(`${tPrefix}${phone9}`, { result: finalJid, timestamp: now });
        if (resolvedJidCache.size > 5000) {
          const oldestKey = resolvedJidCache.keys().next().value;
          resolvedJidCache.delete(oldestKey);
        }
      }
      return finalJid;
    };

    // A) Telefone fixo (iniciado por 2, 3, 4, 5 com 8 dígitos): nunca adiciona dígito 9.
    if (isLandline) {
      return saveAndReturn(`${phone8}@s.whatsapp.net`);
    }

    // B) Faixa móvel nascida estritamente com 9 dígitos (91xxx..95xxx): não possui equivalente válido com 8 dígitos.
    if (!hasEquivalent8And9) {
      return saveAndReturn(`${clean}@s.whatsapp.net`);
    }

    // C) Fonte primária autoritativa: consulta direta no WhatsApp via onWhatsApp para TODOS os DDDs (11..99).
    // Evita que DDD < 31 falhe silenciosamente em contas de 8 dígitos e impede que cache antigo em 'contacts'
    // sobrescreva o JID real ativo no servidor do WhatsApp.
    let onWhatsAppAttempted = false;
    let onWhatsAppFailed = false;
    const onWhatsAppTimeoutMs = Math.min(Math.max(Number(options?.onWhatsAppTimeoutMs) || 2500, 300), 8000);

    if (sock && typeof sock.onWhatsApp === 'function') {
      onWhatsAppAttempted = true;
      try {
        const onWhatsAppPromise = sock.onWhatsApp(...candidates);
        Promise.resolve(onWhatsAppPromise).catch(() => {});
        let waTimer;
        const timeoutPromise = new Promise((_, reject) => {
          waTimer = setTimeout(() => reject(new Error('TIMEOUT_ONWHATSAPP')), onWhatsAppTimeoutMs);
        });
        const results = await Promise.race([onWhatsAppPromise, timeoutPromise]).finally(() => clearTimeout(waTimer));
        const verifiedJid = selectBestOnWhatsAppResult(results, candidates);
        if (verifiedJid) {
          return saveAndReturn(verifiedJid);
        }
      } catch (e) {
        onWhatsAppFailed = true;
      }
    }

    // D) Fallback secundário em 'contacts' apenas quando o socket está indisponível ou onWhatsApp falhou/expirou.
    // Não grava no resolvedJidCache para permitir verificação oficial via onWhatsApp assim que o socket conectar.
    if ((!onWhatsAppAttempted || onWhatsAppFailed) && tenantId) {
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
            return contact.whatsapp_jid;
          }
        }
      } catch (e) {
        // Silenciado para prosseguir com heurística regional
      }
    }

    // E) Fallback heurístico regional sem poluir o cache definitivo.
    return `${fallbackPhone}@s.whatsapp.net`;
  }

  const finalJid = `${clean}@s.whatsapp.net`;
  resolvedJidCache.set(cacheKey, { result: finalJid, timestamp: Date.now() });
  return finalJid;
}


