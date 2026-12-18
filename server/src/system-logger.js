import express from 'express';
import { supabase } from './supabase.js';

const MAX_LOGS = 200;
const MAX_ERRORS = 100;
const logBuffer = [];
export const errorBuffer = [];
const gastrofoodBuffer = [];
const MAX_GASTROFOOD_LOGS = 100;
const RECENT_LOG_DEDUP_MS = 15000;
const recentPersistedLogCache = new Map();
const EXTERNAL_CLIENT_POLLING_FAULT_TAGS = [
  '[INSTANCE_DISCONNECTED]',
  '[INSTANCE_NOT_FOUND]',
  '[ROUTE_NOT_FOUND]',
  '[INVALID_APIKEY]',
  '[APIKEY_STRIPPED_OR_MISSING]',
  '[WHATSAPP_NUMBER_NOT_REGISTERED]',
  '[INVALID_TARGET_NUMBER]'
];

function isExternalClientPollingFault(text = '') {
  if (!text.includes('[API Gateway] [ClientFault]')) return false;
  return EXTERNAL_CLIENT_POLLING_FAULT_TAGS.some((tag) => text.includes(tag));
}
let clients = [];

const router = express.Router();

function broadcast(logEntry) {
  clients.forEach(client => {
    // Escreve os eventos no padrao SSE
    client.res.write(`data: ${JSON.stringify(logEntry)}\n\n`);
  });
}

const APP_ENV = (process.env.APP_ENV || 'production').toUpperCase();
const APP_NODE = process.env.APP_NODE || (APP_ENV === 'ALPHA' ? 'ALFA-A' : 'PROD-C');
const ORIGINAL_SUPABASE_FROM = supabase?.from;
const IS_NODE_TEST_RUNNER = Boolean(process.env.NODE_TEST_CONTEXT) || (Array.isArray(process.execArgv) && process.execArgv.includes('--test'));

/**
 * Persiste erros de forma não-bloqueante no Supabase (system_logs) com proteção anti-flood.
 */
export async function persistSystemLog({ type = 'Backend Error', message, level = 'error', payload = null, company_id = null, tenant_id = null }) {
  try {
    if (!supabase) return;
    // Impede que execuções locais de suítes `node --test` sem mock gravem erros simulados ("Simulated DB outage") no Supabase de produção
    if (IS_NODE_TEST_RUNNER && supabase.from === ORIGINAL_SUPABASE_FROM) return;
    const msgStr = typeof message === 'string' ? message : JSON.stringify(message);
    
    // Evita loops infinitos de recursão com o próprio Supabase
    if (
      msgStr.toLowerCase().includes('supabase') || 
      msgStr.toLowerCase().includes('system_logs') || 
      msgStr.toLowerCase().includes('db.yzbxsxabzncdzuxvlppt')
    ) {
      return;
    }

    // Deduplicação em janela curta para impedir tempestades de INSERTs idênticos em system_logs
    const normalizedKey = `${level}:${type}:${msgStr.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '<UUID>').slice(0, 140)}`;
    const now = Date.now();
    const lastInsertedAt = recentPersistedLogCache.get(normalizedKey);
    if (lastInsertedAt && (now - lastInsertedAt < RECENT_LOG_DEDUP_MS)) {
      return;
    }
    recentPersistedLogCache.set(normalizedKey, now);
    if (recentPersistedLogCache.size > 500) {
      for (const [k, ts] of recentPersistedLogCache.entries()) {
        if (now - ts > RECENT_LOG_DEDUP_MS * 2) {
          recentPersistedLogCache.delete(k);
        }
      }
    }

    const logPayload = payload || {};
    if (!logPayload.environment) {
      logPayload.environment = APP_ENV;
    }
    if (!logPayload.node) {
      logPayload.node = APP_NODE;
    }

    supabase.from('system_logs').insert([{
      type: type || 'Backend Error',
      message: msgStr,
      level: level || 'error',
      payload: logPayload,
      company_id: company_id || tenant_id || null,
      tenant_id: tenant_id || company_id || null,
      created_at: new Date().toISOString()
    }]).then(({ error }) => {
      if (error && !error.message?.includes('schema cache')) {
        // Silêncio para evitar loop
      }
    }).catch(() => {
      // Ignora falhas de rede silenciosamente
    });
  } catch (err) {
    // Não-bloqueante
  }
}

function interceptConsole() {
  const originalLog = console.log;
  const originalError = console.error;
  const originalWarn = console.warn;
  const originalInfo = console.info;

  function capture(level, originalFn, args) {
    // Fast-path: Descarta dumps verbosos de chaves criptográficas do libsignal ANTES de JSON.stringify ou util.inspect no Event Loop
    const firstArg = args && args.length > 0 && typeof args[0] === 'string' ? args[0] : '';
    if (
        firstArg.includes('Closing session:') ||
        firstArg.includes('Removing old closed session:') ||
        firstArg.includes('Closing open session in favor of incoming prekey bundle') ||
        firstArg.includes('Opening session:')
    ) {
        return;
    }

    let text = '';
    try {
        text = args.map(a => {
            if (a instanceof Error) return a.stack || a.message;
            if (typeof a === 'object' && a !== null) {
                if (Buffer.isBuffer(a)) return `<Buffer ${a.length} bytes>`;
                try {
                    const str = JSON.stringify(a);
                    return str.length > 2500 ? str.substring(0, 2500) + '... [truncated]' : str;
                } catch (e) {
                    return '[Unserializable Object]';
                }
            }
            return String(a);
        }).join(' ');
    } catch(e) {
        text = '[Non-serializable Object Object]';
    }

    if (!text.startsWith('[')) {
        text = `[${APP_ENV}][${APP_NODE}] ${text}`;
    }

    // Filtro de ruído residual: Ignora estruturas internas do libsignal
    const isSignalKeyDump = text.includes('Closing session:') ||
                            text.includes('Removing old closed session:') ||
                            text.includes('_chains') ||
                            text.includes('currentRatchet') ||
                            text.includes('pendingPreKey');
    if (isSignalKeyDump) {
        return;
    }

    if (level === 'warn' && (
        text.includes('Closing open session in favor of incoming prekey bundle') ||
        text.includes('socket zumbi') ||
        text.includes('[History Sync] O WhatsApp não retornou') ||
        text.includes('[QueueProcessor] Falha de rede temporária ao carregar fila de mensagens') ||
        text.includes('[QueueProcessor/TTL]') ||
        text.includes('[Process Safe Guard]') ||
        text.includes('[AutoRagTrainer]') ||
        text.includes('[InternalRouting]') ||
        text.includes('Aviso no upload background de mídia') ||
        text.includes('mmg.whatsapp.net') ||
        text.includes('Handshake transitório') ||
        text.includes('TIMEOUT_SOCKET_WAKE_FASTFAIL') ||
        text.includes('[SnoozeManager] Conexão com o Supabase indisponível temporariamente') ||
        text.includes('USync fetch yielded no results') ||
        text.includes('pending PNs') ||
        text.includes('Erro de entrega/ack detectado') ||
        text.includes('Resetando chaves de sessão') ||
        text.includes('Fast-Path') ||
        text.includes('SessionManager - Antiban') ||
        text.includes('Caixa FoodNext não está conectada') ||
        text.includes('Falha 404: Instância') ||
        text.includes('Chave de API Gemini personalizada ignorada') || text.includes('[SessionManager/AuthQueue]') || text.includes('Aviso no DB Fallback') || text.includes('Aviso transitório no DB Fallback') || text.includes('Oscilação no DB Fallback') || text.includes('failed to sync regular_') || text.includes('invalid wire type') || text.includes('[Supabase Node CircuitBreaker]') || text.includes('Aviso ao gravar wa_incoming_messages') || text.includes('Contato não validado no banco') || text.includes('Inserção de novos contatos em lote') ||
        (text.includes('[WaCalls Listener]') && (text.includes('Contato não encontrado') || text.includes('mapeamento LID')))
    )) {
        originalFn.apply(console, args);
        return;
    }

    // Silencia erros transitórios de CircuitBreaker do gateway Supabase durante janela de 5s de auto-recuperação e aborts de upload pelo cliente
    const isTransientCircuitBreakerNoise = text.includes('Supabase Node CircuitBreaker') ||
                                           text.includes('Request aborted') ||
                                           text.includes('request aborted') ||
                                           text.includes('make-middleware.js') ||
                                           text.includes('schema cache') ||
                                           text.includes('Could not query the database') ||
                                           text.includes('[QueueProcessor/Loop] Oscilação temporária') ||
                                           (text.includes('[EventProcessor] Erro ao buscar config da instância') && text.includes('TimeoutError')) ||
                                           text.includes('Contato não pôde ser inserido nem recuperado: Error: Supabase Node CircuitBreaker') ||
                                           text.includes('[BatchProcessor] Erro ao buscar instâncias válidas') ||
                                           text.includes("constava como 'connected' no banco mas está sem") ||
                                           text.includes('Timeout ao inicializar sessão Baileys para') ||
                                           text.includes('[SnoozeManager] Erro ao buscar conversas expiradas: TimeoutError') ||
                                           text.includes('Anti-Spam Ativado para convId') ||
                                           text.includes('[PushService/ChecklistAlarm] Falha no envio push (400)');
    if (isTransientCircuitBreakerNoise) {
        originalFn.apply(console, args);
        return;
    }

    // Silencia erros rotineiros de reconexão / descriptografia do protocolo Signal (Baileys Bad MAC) e oscilações keep-alive do DevLogger UI
    const isBaileysDecryptError = text.includes('Bad MAC') ||
                                  text.includes('Failed to decrypt message with any known session') ||
                                  text.includes('Session error:Error: Bad MAC') ||
                                  text.includes('verifyMAC') ||
                                  text.includes('Decrypted message with closed session') ||
                                  text.includes('received error in ack') ||
                                  text.includes('479') ||
                                  text.includes('475') ||
                                  text.includes('USync fetch yielded no results') ||
                                  text.includes('Own LID session created successfully') ||
                                  text.includes('sent retry receipt') ||
                                  text.includes('blocked on missing key') ||
                                  text.includes('failed to find key') ||
                                  text.includes('decodeSyncd') ||
                                  text.includes('Connection Terminated') ||
                                  text.includes('Connection Closed') ||
                                  text.includes('Connection was lost') ||
                                  text.includes('status 428') ||
                                  text.includes('[QueueProcessor]') ||
                                  text.includes('error in sending keep alive') ||
                                  text.includes('keep alive called when WS not open') ||
                                  (text.includes('[Baileys]') && text.includes('connection errored')) ||
                                  (text.includes('libsignal') && text.includes('session_cipher'));
    if (isBaileysDecryptError) {
        originalFn.apply(console, args);
        return;
    }

    // Silencia completamente erros de comunicação com o WaCalls do buffer de erros e da UI (reduz ruído)
    const isWaCallsConnectionError = text.includes('[WaCalls SSE Proxy Error]') || 
                                     text.includes('[WaCalls Background Listener Error]') ||
                                     text.includes('[WaCalls Background Listener]') ||
                                     text.includes('[WaCalls REST Proxy Error]');
    if (isWaCallsConnectionError && (text.includes('fetch failed') || text.includes('ECONNREFUSED') || text.includes('Connection refused'))) {
        // Envia apenas para o stdout do servidor (console Node.js/Docker) sem poluir o painel administrativo da Web
        originalFn.apply(console, args);
        return;
    }

    const logEntry = {
      type: 'log',
      id: Date.now().toString() + Math.random().toString(36).substr(2, 5),
      timestamp: new Date().toISOString(),
      level,
      message: text
    };
    
    logBuffer.push(logEntry);
    if (logBuffer.length > MAX_LOGS) {
      logBuffer.shift(); // Mantem o buffer num tamanho aceitavel (Custo de RAM)
    }

    const lowerText = text.toLowerCase();
    const isExternalAiMediaWarn =
      level === 'warn' &&
      (lowerText.includes('[audiotranscriber]') ||
        lowerText.includes('[imageanalyzer]') ||
        lowerText.includes('[documentanalyzer]') ||
        lowerText.includes('[hybridrag] fallback') ||
        lowerText.includes('gemini_transcription_timeout'));
    const isTimeout =
      !isExternalAiMediaWarn &&
      (lowerText.includes('timeout') || lowerText.includes('3 minutos') || lowerText.includes('migalha erro timeout'));
    const isActionRequired = isTimeout ||
      lowerText.includes('watchdog') ||
      lowerText.includes('presa em status \'connecting\'') ||
      lowerText.includes('gateway http lento ou inacessível') ||
      lowerText.includes('erro ao editar mensagem') ||
      lowerText.includes('ação requerida') ||
      lowerText.includes('requires_action');

    // Extração automática de tenantId e instanceId para rastreamento
    const tenantMatch = text.match(/tenant[:\s=]+([a-f0-9\-]{36})/i) || text.match(/company[:\s=]+([a-f0-9\-]{36})/i);
    const instanceMatch = text.match(/instância\s+([a-zA-Z0-9_\-\s]+?)(?:\s+presa|\s+desconectada|\s+offline|\:|\.|\,|$)/i) ||
                          text.match(/instanceId[:\s=]+([a-zA-Z0-9_\-]+)/i) ||
                          text.match(/instance[:\s=]+([a-zA-Z0-9_\-]+)/i);
    const extractedTenant = tenantMatch ? tenantMatch[1] : null;
    const extractedInstance = instanceMatch ? instanceMatch[1].trim() : null;

    if ((level === 'error' || level === 'warn') && !isExternalClientPollingFault(text)) {
      errorBuffer.push({
        ...logEntry,
        tenant_id: extractedTenant,
        instance_id: extractedInstance,
        requires_action: isActionRequired
      });
      if (errorBuffer.length > MAX_ERRORS) errorBuffer.shift();

      if (level === 'error' || isActionRequired) {
        const errorObj = args.find(a => a instanceof Error);
        persistSystemLog({
          type: isActionRequired ? 'Action Required Error' : 'Backend Error',
          message: text,
          level: isTimeout ? 'error' : level,
          company_id: extractedTenant,
          tenant_id: extractedTenant,
          payload: {
            stack_trace: errorObj ? errorObj.stack : null,
            environment: APP_ENV,
            node: APP_NODE,
            requires_action: isActionRequired,
            instance_id: extractedInstance,
            is_timeout: isTimeout
          }
        });
      }
    }
    
    if (text.includes('[Gastrofood API]')) {
      try {
        const prefix = '[Gastrofood API]';
        const jsonStr = text.substring(text.indexOf(prefix) + prefix.length).trim();
        const parsed = JSON.parse(jsonStr);
        const gastroEntry = {
          id: parsed.id || Math.random().toString(36).substring(2, 9),
          timestamp: logEntry.timestamp,
          ...parsed
        };
        gastrofoodBuffer.push(gastroEntry);
        if (gastrofoodBuffer.length > MAX_GASTROFOOD_LOGS) {
          gastrofoodBuffer.shift();
        }
      } catch (e) {
        const isErrorMsg = text.includes('"direction":"error"') || text.includes('FAILED') || text.includes(' 500 ') || text.includes(' 400 ');
        const gastroEntry = {
          id: Math.random().toString(36).substring(2, 9),
          timestamp: logEntry.timestamp,
          type: 'gastrofood_api',
          direction: isErrorMsg ? 'error' : 'info',
          action: 'Gastrofood Call',
          error: text
        };
        gastrofoodBuffer.push(gastroEntry);
        if (gastrofoodBuffer.length > MAX_GASTROFOOD_LOGS) {
          gastrofoodBuffer.shift();
        }
      }
    }
    
    broadcast(logEntry);
    originalFn.apply(console, args);
  }

  console.log = (...args) => capture('log', originalLog, args);
  console.info = (...args) => capture('info', originalInfo, args);
  console.warn = (...args) => capture('warn', originalWarn, args);
  console.error = (...args) => capture('error', originalError, args);
}

export function addLog(level, message) {
  const msgStr = typeof message === 'string' ? message : JSON.stringify(message);

  // Filtra ruídos inofensivos do protocolo Baileys / Signal para evitar alarmes falsos no DevLogger
  const isRoutineNoise = 
    msgStr.includes('received error in ack') ||
    msgStr.includes('error in ack') ||
    msgStr.includes('479') ||
    msgStr.includes('475') ||
    msgStr.includes('Bad MAC') ||
    msgStr.includes('Closing session:') ||
    msgStr.includes('Closing session in favor of incoming prekey bundle') ||
    msgStr.includes('Decrypted message with closed session') ||
    msgStr.includes('USync fetch yielded no results') ||
    msgStr.includes('Own LID session created successfully') ||
    msgStr.includes('sent retry receipt') ||
    msgStr.includes('PreKeyError') ||
    msgStr.includes('SessionError') ||
    msgStr.includes('verifyMAC') ||
    msgStr.includes('Connection Terminated') ||
    msgStr.includes('connection errored') ||
    msgStr.includes('Stream Errored (unknown)') ||
    msgStr.includes('Caixa FoodNext não está conectada') ||
    msgStr.includes('Falha 404: Instância') ||
    msgStr.includes('Chave de API Gemini personalizada ignorada') || msgStr.includes('failed to sync regular_') || msgStr.includes('invalid wire type') || msgStr.includes('[SessionManager/AuthQueue]');

  if (isRoutineNoise) {
    return;
  }
  const sanitizedLevel = level;

  const logEntry = {
    type: 'log',
    id: Date.now().toString() + Math.random().toString(36).substr(2, 5),
    timestamp: new Date().toISOString(),
    level: sanitizedLevel,
    message: msgStr
  };
  logBuffer.push(logEntry);
  if (logBuffer.length > MAX_LOGS) logBuffer.shift();
  broadcast(logEntry);
}

// Inicializamos a interceptação global
interceptConsole();

// Ponto de Entrada para o Frontend Ouvir em Tempo Real
router.get('/stream', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', '*');
  // Necessario para funcionar atras de um nginx/proxy sem bufferizar
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders && res.flushHeaders(); 

  const clientId = Date.now() + Math.random().toString(36).substr(2, 5);
  const newClient = { id: clientId, res };
  clients.push(newClient);

  // Envia logs velhos logo na conexão
  res.write(`data: ${JSON.stringify({ type: 'init', logs: logBuffer })}\n\n`);

  // Heartbeat periódico (a cada 15 segundos) para manter conexão SSE viva atrás de proxies reversos (Traefik/Cloudflare/Nginx)
  const keepAliveTimer = setInterval(() => {
    try {
      res.write(': keepalive\n\n');
    } catch (e) {
      clearInterval(keepAliveTimer);
    }
  }, 15000);

  req.on('close', () => {
    clearInterval(keepAliveTimer);
    clients = clients.filter(c => c.id !== clientId);
  });
});

// Endpoint para alterar o nível de debug do Baileys dinamicamente
router.post('/level', async (req, res) => {
  try {
    const { level } = req.body;
    if (level === 'trace' || level === 'info') {
      const sm = await import('./session-manager/index.js');
      if (sm.default && sm.default.logger) {
        sm.default.logger.level = level;
      }
      res.json({ success: true, level });
    } else {
      res.status(400).json({ error: 'Nível inválido. Use "info" ou "trace".' });
    }
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Endpoint para polling de erros (Frontend DevLogger)
router.get('/recent-errors', (req, res) => {
  try {
    const since = req.query.since;
    let newErrors = errorBuffer;
    if (since) {
      const sinceTime = parseInt(since, 10);
      newErrors = errorBuffer.filter(e => new Date(e.timestamp).getTime() > sinceTime);
    }
    res.json({ success: true, errors: newErrors });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Endpoint para polling de logs da API Gastrofood
router.get('/gastrofood', (req, res) => {
  try {
    const since = req.query.since;
    let logs = gastrofoodBuffer;
    if (since && since !== '0') {
      const sinceTime = parseInt(since, 10);
      logs = gastrofoodBuffer.filter(e => new Date(e.timestamp).getTime() > sinceTime);
    }
    res.json({ success: true, logs });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Endpoint para limpar os logs da API Gastrofood de forma definitiva
router.delete('/gastrofood', (req, res) => {
  try {
    gastrofoodBuffer.length = 0;
    
    // Filtra e remove os logs do Gastrofood de logBuffer e errorBuffer
    for (let i = logBuffer.length - 1; i >= 0; i--) {
      if (logBuffer[i] && logBuffer[i].message && logBuffer[i].message.includes('[Gastrofood API]')) {
        logBuffer.splice(i, 1);
      }
    }
    for (let i = errorBuffer.length - 1; i >= 0; i--) {
      if (errorBuffer[i] && errorBuffer[i].message && errorBuffer[i].message.includes('[Gastrofood API]')) {
        errorBuffer.splice(i, 1);
      }
    }

    res.json({ success: true, message: 'Logs excluídos de forma definitiva.' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Endpoint para obter todos os logs recentes (diagnóstico avançado)
router.get('/all', async (req, res) => {
  try {
    if (logBuffer.length >= 25) {
      return res.json({ success: true, logs: logBuffer });
    }
    // Se o buffer local tiver poucos logs (ex: após reboot recente), complementa com logs do Supabase
    if (supabase) {
      try {
        const { data: dbLogs } = await supabase
          .from('system_logs')
          .select('id, created_at, level, message, type')
          .order('created_at', { ascending: false })
          .limit(80);

        if (dbLogs && dbLogs.length > 0) {
          const dbFormatted = dbLogs.reverse().map(l => ({
            id: String(l.id),
            timestamp: l.created_at,
            level: l.level || 'info',
            message: l.type && l.type !== 'Backend Error' ? `[${l.type}] ${l.message}` : l.message,
            source: 'supabase'
          }));
          const existingSigs = new Set(logBuffer.map(b => `${b.level}:${b.message}`));
          const merged = [...dbFormatted.filter(d => !existingSigs.has(`${d.level}:${d.message}`)), ...logBuffer];
          return res.json({ success: true, logs: merged.slice(-200) });
        }
      } catch (dbErr) {
        // Fallback silencioso para logBuffer
      }
    }
    res.json({ success: true, logs: logBuffer });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Endpoint para recepção e centralização de erros do Frontend e Serviços Externos
router.post('/error', async (req, res) => {
  try {
    const { message, stack_trace, context, level = 'error', source = 'frontend', company_id, tenant_id } = req.body;
    if (!message) {
      return res.status(400).json({ error: 'Mensagem de erro obrigatória.' });
    }

    const payload = {
      stack_trace: stack_trace || null,
      context: context || {},
      source: source || 'frontend',
      environment: APP_ENV,
      node: APP_NODE
    };

    const logEntry = {
      type: 'log',
      id: Date.now().toString() + Math.random().toString(36).substr(2, 5),
      timestamp: new Date().toISOString(),
      level: level === 'warn' ? 'warn' : 'error',
      message: `[${(source || 'FRONTEND').toUpperCase()}] ${message}`
    };
    logBuffer.push(logEntry);
    if (logBuffer.length > MAX_LOGS) logBuffer.shift();
    if ((level === 'error' || level === 'warn') && !isExternalClientPollingFault(logEntry.message)) {
      errorBuffer.push(logEntry);
      if (errorBuffer.length > MAX_ERRORS) errorBuffer.shift();
    }
    broadcast(logEntry);

    persistSystemLog({
      type: `${source === 'frontend' ? 'Frontend' : 'Backend'} Error`,
      message,
      level,
      payload,
      company_id: company_id || tenant_id || context?.tenantId || null
    });

    res.status(200).json({ success: true, message: 'Erro registrado com sucesso no sistema centralizado.' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

export default router;
