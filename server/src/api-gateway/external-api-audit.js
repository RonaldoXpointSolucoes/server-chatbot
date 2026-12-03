import crypto from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { supabase as defaultSupabase } from '../supabase.js';
import { persistSystemLog as defaultPersistSystemLog } from '../system-logger.js';
import { extractPublicApiKey, isSafeExternalMediaUrl } from './public-rest-helpers.js';
import { BoundedMap } from '../utils/boundedCache.js';

export const RONALDO_INSTANCE_ID = '5c78d358-d449-41c4-b396-a04ab20a39e4';
export const SUPORTE_XPOINT_NUMBER = '551141351987';
export const DEFAULT_ALPHA_API_URL = 'https://wh1ss8sy848ufj6zh8t492y7.69.62.92.212.sslip.io';
const SLOW_CLIENT_TRANSFER_MS = 8000;
const DEFAULT_ALERT_COOLDOWN_MS = 10 * 60 * 1000;
const DEFAULT_FAULT_LOG_COOLDOWN_MS = 10 * 60 * 1000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const POLLING_FAULT_LOG_CODES = new Set([
    'INSTANCE_DISCONNECTED',
    'INSTANCE_NOT_FOUND',
    'ROUTE_NOT_FOUND',
    'INVALID_APIKEY',
    'APIKEY_STRIPPED_OR_MISSING'
]);

const EXTERNAL_PATH_PREFIXES = [
    '/message/',
    '/messages/',
    '/instance/',
    '/api/message/',
    '/api/messages/',
    '/api/v1/public/',
    '/public/',
    '/api/v1/crm/',
    '/crm/'
];

export function isExternalPublicApiPath(rawUrl = '') {
    const cleanPath = String(rawUrl || '').split('?')[0].toLowerCase();
    return EXTERNAL_PATH_PREFIXES.some((prefix) => cleanPath.startsWith(prefix));
}

export function redactDiagnosticSecrets(text = '', extraSecrets = []) {
    let out = String(text ?? '');
    for (const secret of extraSecrets) {
        if (secret && typeof secret === 'string' && secret.length >= 6) {
            out = out.split(secret).join('[oculto]');
        }
    }
    return out
        .replace(/\bsk_[a-zA-Z0-9_-]{6,}\b/g, 'sk_[oculto]')
        .replace(/(apikey|api_key|authorization|bearer)\s*[:=]\s*[^\s,;]+/gi, '$1=[oculto]');
}

export function extractCandidateInstanceIdentifier(req = {}) {
    const cleanPath = String(req.originalUrl || req.url || req.path || '').split('?')[0];
    const parts = cleanPath.split('/').filter(Boolean);
    const tail = parts[parts.length - 1] || '';
    const prev = parts[parts.length - 2] || '';

    if (['sendtext', 'send-text', 'sendmedia', 'send-media', 'sendaudio', 'sendptt', 'sendlocation', 'sendcontact', 'sendreaction', 'probe', 'send', 'messages'].includes(prev.toLowerCase())) {
        return decodeURIComponent(tail);
    }
    if (parts[0] === 'instance' && parts.length >= 3) {
        return decodeURIComponent(parts[parts.length - 1]);
    }
    if (req.params?.instance || req.params?.name || req.params?.instanceId) {
        return String(req.params.instance || req.params.name || req.params.instanceId);
    }
    if (req.query?.instance) return String(req.query.instance);
    if (req.body?.instance_id) return String(req.body.instance_id);
    if (req.body?.instance) return String(req.body.instance);
    return UUID_RE.test(tail) ? tail : '';
}

const FAILURE_CATALOG = {
    CLIENT_UPLOAD_ABORTED: {
        level: 'warn',
        isClientIsolatedIssue: true,
        supportDiagnosis: 'Conexão abortada pela estação/sistema cliente durante o envio (possível internet lenta, queda de pacote ou timeout curto no cliente).',
        supportRecommendation: 'Orientar o cliente a verificar a estabilidade da internet na máquina de origem, testar via ReconectaZap (Sonda de Rede) e aumentar o timeout HTTP do sistema externo para pelo menos 15s-30s.'
    },
    CLIENT_NETWORK_SLOW: {
        level: 'warn',
        isClientIsolatedIssue: true,
        supportDiagnosis: 'Transferência muito lenta a partir da máquina do cliente (gargalo no upload/rede local; servidor processou rapidamente).',
        supportRecommendation: 'Orientar o cliente que nosso servidor está saudável e a lentidão ocorreu no envio pela rede local do cliente (ou arquivos de mídia muito pesados).'
    },
    INVALID_JSON_PAYLOAD: {
        level: 'warn',
        isClientIsolatedIssue: true,
        supportDiagnosis: 'O sistema externo enviou um JSON malformado ou com caracteres inválidos sem escapar aspas/quebras de linha.',
        supportRecommendation: 'Orientar o integrador do cliente a validar o JSON antes de enviar (usar serializador JSON nativo em vez de concatenar texto) e conferir o cabeçalho Content-Type: application/json.'
    },
    PAYLOAD_TOO_LARGE: {
        level: 'warn',
        isClientIsolatedIssue: true,
        supportDiagnosis: 'Arquivo ou corpo enviado pelo sistema do cliente ultrapassou o limite máximo permitido.',
        supportRecommendation: 'Orientar o cliente a reduzir o tamanho do arquivo antes do envio.'
    },
    APIKEY_STRIPPED_OR_MISSING: {
        level: 'warn',
        isClientIsolatedIssue: true,
        supportDiagnosis: 'Requisição externa chegou ao servidor sem o cabeçalho de autenticação apikey (comum quando proxy/antivírus corporativo remove headers customizados).',
        supportRecommendation: 'Orientar o cliente a verificar se a chave está preenchida no sistema e, se houver proxy/firewall, liberar o header apikey ou enviar via Authorization: Bearer <CHAVE>.'
    },
    INVALID_APIKEY: {
        level: 'warn',
        isClientIsolatedIssue: true,
        supportDiagnosis: 'Sistema externo tentou autenticar com uma chave de API incorreta ou desatualizada.',
        supportRecommendation: 'Orientar o cliente a copiar novamente a Chave de API atualizada no painel ConectaZap / ReconectaZap.'
    },
    INSTANCE_NOT_FOUND: {
        level: 'warn',
        isClientIsolatedIssue: true,
        supportDiagnosis: 'O sistema externo informou um ID ou nome de instância que não existe no banco.',
        supportRecommendation: 'Orientar o cliente a utilizar exatamente o UUID da instância exibido no ConectaZap.'
    },
    ROUTE_NOT_FOUND: {
        level: 'info',
        isClientIsolatedIssue: true,
        supportDiagnosis: 'Sistema externo bateu em uma URL inexistente no servidor.',
        supportRecommendation: 'Orientar o cliente a corrigir o endpoint para POST /message/sendText/{ID_DA_INSTANCIA}.'
    },
    INSTANCE_DISCONNECTED: {
        level: 'warn',
        isClientIsolatedIssue: false,
        supportDiagnosis: 'Sistema externo tentou enviar mensagem, mas o WhatsApp da caixa está desconectado.',
        supportRecommendation: 'Enviar o link do ReconectaZap para o cliente ler o QR Code e reconectar o aparelho.'
    }
};

export function classifyExternalFailure({
    statusCode = 0,
    err = null,
    clientAborted = false,
    bytesReceived = 0,
    expectedBytes = 0,
    bodyTransferMs = 0,
    serverProcessMs = 0,
    existingCode = ''
} = {}) {
    const errMsg = String(err?.message || '').toLowerCase();
    const isAborted = Boolean(
        clientAborted ||
        errMsg.includes('request aborted') ||
        errMsg.includes('aborted') ||
        err?.code === 'ECONNABORTED' ||
        err?.code === 'ECONNRESET'
    );

    if (isAborted) {
        const pct = expectedBytes > 0 ? ` (${Math.min(100, Math.round((bytesReceived / expectedBytes) * 100))}% de ${expectedBytes} bytes)` : '';
        const meta = FAILURE_CATALOG.CLIENT_UPLOAD_ABORTED;
        return {
            code: 'CLIENT_UPLOAD_ABORTED',
            httpStatus: 400,
            clientMessage: `Conexão interrompida pela máquina cliente antes da conclusão do envio${pct} após ${Math.round(bodyTransferMs)}ms.`,
            actionableHint: 'Verifique a estabilidade da internet na máquina de origem ou aumente o timeout HTTP do seu sistema para no mínimo 15-30 segundos.',
            ...meta
        };
    }

    if (err?.type === 'entity.parse.failed' || (err instanceof SyntaxError && (err.status === 400 || err.statusCode === 400))) {
        const meta = FAILURE_CATALOG.INVALID_JSON_PAYLOAD;
        return {
            code: 'INVALID_JSON_PAYLOAD',
            httpStatus: 400,
            clientMessage: 'O corpo JSON enviado pelo seu sistema está malformado ou inválido.',
            actionableHint: 'Garanta o cabeçalho "Content-Type: application/json" e envie um JSON válido no formato {"number":"5511999999999","text":"Olá"}.',
            ...meta
        };
    }

    if (err?.code === 'LIMIT_FILE_SIZE' || err?.type === 'entity.too.large' || statusCode === 413) {
        const meta = FAILURE_CATALOG.PAYLOAD_TOO_LARGE;
        return {
            code: 'PAYLOAD_TOO_LARGE',
            httpStatus: 413,
            clientMessage: 'O arquivo ou payload enviado excede o limite permitido pela API.',
            actionableHint: 'Comprima ou divida o arquivo antes de enviar pela API.',
            ...meta
        };
    }

    const codeMap = {
        APIKEY_HEADER_MISSING: {
            code: 'APIKEY_STRIPPED_OR_MISSING',
            clientMessage: 'Cabeçalho de autenticação "apikey" não chegou ao servidor.',
            actionableHint: 'Envie "apikey: <SUA_CHAVE>" no header (ou "Authorization: Bearer <SUA_CHAVE>" caso um proxy bloqueie headers customizados).'
        },
        UNAUTHORIZED_APIKEY: {
            code: 'INVALID_APIKEY',
            clientMessage: 'Chave de API inválida para esta instância.',
            actionableHint: 'Confira o ID da Instância e a Chave de API no painel do ReconectaZap.'
        },
        INSTANCE_NOT_FOUND: {
            code: 'INSTANCE_NOT_FOUND',
            clientMessage: 'Instância não encontrada no servidor.',
            actionableHint: 'Copie o ID UUID exato da sua instância no painel ReconectaZap.'
        },
        INSTANCE_DISCONNECTED: {
            code: 'INSTANCE_DISCONNECTED',
            clientMessage: 'A caixa do WhatsApp está desconectada no momento.',
            actionableHint: 'Abra o link ReconectaZap da sua instância e leia o QR Code para reconectar.'
        },
        ROUTE_NOT_FOUND: {
            code: 'ROUTE_NOT_FOUND',
            clientMessage: 'Rota da API inexistente.',
            actionableHint: 'Use POST /message/sendText/{ID_DA_INSTANCIA} com JSON {"number":"...","text":"..."}.'
        }
    };

    if (existingCode && codeMap[existingCode]) {
        const mapped = codeMap[existingCode];
        return {
            ...FAILURE_CATALOG[mapped.code],
            ...mapped,
            httpStatus: statusCode || 400
        };
    }

    if (bodyTransferMs >= SLOW_CLIENT_TRANSFER_MS && serverProcessMs < 1500) {
        const meta = FAILURE_CATALOG.CLIENT_NETWORK_SLOW;
        return {
            code: 'CLIENT_NETWORK_SLOW',
            httpStatus: statusCode || 200,
            clientMessage: `Envio lento na rede do cliente (${Math.round(bodyTransferMs)}ms na transmissão vs ${Math.round(serverProcessMs)}ms no servidor).`,
            actionableHint: 'Conexão local do cliente apresentou alta latência durante o upload.',
            ...meta
        };
    }

    return {
        code: existingCode || (statusCode >= 500 ? 'INTERNAL_SERVER_ERROR' : 'EXTERNAL_API_ERROR'),
        httpStatus: statusCode || 500,
        level: statusCode >= 500 ? 'error' : 'warn',
        isClientIsolatedIssue: statusCode > 0 && statusCode < 500,
        clientMessage: err?.message || `Falha HTTP ${statusCode || 500} ao processar requisição.`,
        actionableHint: 'Consulte o trace_id nos logs da instância para diagnóstico detalhado.',
        supportDiagnosis: redactDiagnosticSecrets(err?.message || `Erro HTTP ${statusCode} na API externa.`),
        supportRecommendation: 'Verificar os logs da instância pelo trace_id para orientar o cliente.'
    };
}

export function formatSupportDiagnosticWhatsapp({
    instanceDisplayName = 'Não identificada',
    instanceId = '',
    diagnosisCode = 'EXTERNAL_API_FAULT',
    diagnosisSummary = '',
    recommendation = '',
    clientIp = 'N/A',
    timings = {},
    sourceLabel = 'API Externa (Borda)',
    traceId = '',
    rawExtra = ''
} = {}) {
    const cleanSummary = redactDiagnosticSecrets(diagnosisSummary || 'Falha detectada na comunicação de cliente externo.');
    const cleanRec = redactDiagnosticSecrets(recommendation || 'Pedir ao cliente para rodar o diagnóstico no ReconectaZap.');
    const cleanExtra = rawExtra ? `\n🧾 *Detalhe:* ${redactDiagnosticSecrets(rawExtra).slice(0, 220)}` : '';
    const clientMs = Number.isFinite(Number(timings.clientTransferMs)) ? `${Math.round(Number(timings.clientTransferMs))}ms` : 'N/D';
    const serverMs = Number.isFinite(Number(timings.serverProcessMs)) ? `${Math.round(Number(timings.serverProcessMs))}ms` : 'N/D';

    return [
        `🚨 *ALERTA DE CONEXÃO API EXTERNA*`,
        `📱 *Instância:* ${instanceDisplayName || 'Não identificada'}${instanceId ? ` (${instanceId.slice(0, 8)}...)` : ''}`,
        `🏷️ *Código:* ${diagnosisCode}`,
        `🔎 *Origem:* ${sourceLabel}`,
        `🌐 *IP Cliente:* ${clientIp || 'N/A'}`,
        `⏱️ *Rede Cliente:* ${clientMs}`,
        `⚡ *Servidor:* ${serverMs}`,
        `🧠 *Diagnóstico:* ${cleanSummary}`,
        `🎯 *Como Orientar o Cliente:* ${cleanRec}${cleanExtra}`,
        traceId ? `🆔 *Trace ID:* ${traceId}` : ''
    ].filter(Boolean).join('\n');
}

export function createWhatsappSupportNotifier({
    supabase = defaultSupabase,
    sessionManager = null,
    nodeId = process.env.NODE_ID || '',
    alphaUrl = process.env.ALPHA_API_URL || DEFAULT_ALPHA_API_URL,
    fetchImpl = fetch,
    cooldownMs = DEFAULT_ALERT_COOLDOWN_MS
} = {}) {
    const alertCooldowns = new BoundedMap(2000);
    let cachedRonaldoKey = null;
    let cachedKeyAt = 0;

    async function getRonaldoApiKey() {
        if (cachedRonaldoKey && (Date.now() - cachedKeyAt) < 60000) return cachedRonaldoKey;
        const { data } = await supabase
            .from('whatsapp_instances')
            .select('api_key')
            .eq('id', RONALDO_INSTANCE_ID)
            .maybeSingle();
        if (data?.api_key) {
            cachedRonaldoKey = data.api_key;
            cachedKeyAt = Date.now();
        }
        return cachedRonaldoKey;
    }

    return async function notifySupport(report = {}) {
        const dedupKey = `${report.instanceId || 'unknown'}:${report.diagnosisCode || 'UNKNOWN'}:${report.clientIp || 'N/A'}`;
        const now = Date.now();
        const prev = alertCooldowns.get(dedupKey);
        if (!report.bypassCooldown && prev && (now - prev) < cooldownMs) {
            return { sent: false, reason: 'cooldown' };
        }

        const text = formatSupportDiagnosticWhatsapp(report);

        // Se a instância Ronaldo-Web estiver aberta localmente na RAM (alpha-worker), envia direto sem hop HTTP extra.
        const localSock = sessionManager?.sessions?.get?.(RONALDO_INSTANCE_ID)?.sock;
        if (localSock?.user?.id && typeof localSock.sendMessage === 'function') {
            try {
                await localSock.sendMessage(`${SUPORTE_XPOINT_NUMBER}@s.whatsapp.net`, { text }, { isAutomation: true, skipDelay: true });
                alertCooldowns.set(dedupKey, now);
                return { sent: true, via: 'local_socket' };
            } catch (err) {
                console.warn('[ExternalApiAudit] Fallback HTTP ao enviar alerta via Ronaldo-Web:', err?.message);
            }
        }

        const apiKey = await getRonaldoApiKey();
        if (!apiKey) {
            return { sent: false, reason: 'missing_ronaldo_apikey' };
        }

        const cleanAlpha = String(alphaUrl || DEFAULT_ALPHA_API_URL).replace(/\/+$/, '');
        const response = await fetchImpl(`${cleanAlpha}/message/sendText/${RONALDO_INSTANCE_ID}`, {
            method: 'POST',
            signal: AbortSignal.timeout(12000),
            headers: {
                'Content-Type': 'application/json',
                apikey: apiKey,
                'x-diagnostic-alert': '1'
            },
            body: JSON.stringify({
                number: SUPORTE_XPOINT_NUMBER,
                text
            })
        });

        if (!response.ok) {
            return { sent: false, reason: `http_${response.status}` };
        }
        alertCooldowns.set(dedupKey, now);
        return { sent: true, via: 'alpha_http' };
    };
}

export function buildClientFallbackGuideUrl(instanceId) {
    if (!instanceId) return null;
    return `https://reconecta-zap.vercel.app/${encodeURIComponent(instanceId)}`;
}

export function createExternalApiAudit({
    supabase = defaultSupabase,
    persistSystemLog = defaultPersistSystemLog,
    whatsappNotifier = null,
    sessionManager = null,
    logCooldownMs = DEFAULT_FAULT_LOG_COOLDOWN_MS
} = {}) {
    const notifySupport = whatsappNotifier || createWhatsappSupportNotifier({ supabase, sessionManager });
    const apiKeyInstanceCache = new Map();
    const faultLogCooldowns = new BoundedMap(2000);

    async function resolveInstanceContext(req) {
        if (req.instanceData?.id) return req.instanceData;
        const apiKey = extractPublicApiKey(req.headers || {}, req.query || {});
        if (apiKey && apiKeyInstanceCache.has(apiKey)) {
            return apiKeyInstanceCache.get(apiKey);
        }

        const candidate = extractCandidateInstanceIdentifier(req);
        if (apiKey) {
            const { data } = await supabase
                .from('whatsapp_instances')
                .select('id, tenant_id, display_name, status')
                .eq('api_key', apiKey)
                .maybeSingle();
            if (data?.id) {
                apiKeyInstanceCache.set(apiKey, data);
                if (apiKeyInstanceCache.size > 200) apiKeyInstanceCache.clear();
                return data;
            }
        }

        if (candidate && UUID_RE.test(candidate)) {
            const { data } = await supabase
                .from('whatsapp_instances')
                .select('id, tenant_id, display_name, status')
                .eq('id', candidate)
                .maybeSingle();
            if (data?.id) return data;
        }
        return candidate ? { id: UUID_RE.test(candidate) ? candidate : null, display_name: candidate, tenant_id: null } : null;
    }

    async function recordAndAlert({ req, statusCode = 0, err = null, clientAborted = false, existingCode = '', bodySnapshot = null, bypassCooldown = false }) {
        if (!req || req._externalAuditRecorded || req.headers?.['x-diagnostic-alert'] === '1') return;
        req._externalAuditRecorded = true;

        const nowMs = performance.now();
        const startedAt = req._auditStartedAt || nowMs;
        const bodyEndedAt = req._auditBodyEndedAt || nowMs;
        const clientTransferMs = Math.max(0, Math.round(bodyEndedAt - startedAt));
        const serverProcessMs = req._auditBodyEndedAt ? Math.max(0, Math.round(nowMs - req._auditBodyEndedAt)) : 0;
        const expectedBytes = Number(req.headers?.['content-length'] || 0) || 0;
        const bytesReceived = Math.max(0, Number((req.socket?.bytesRead || 0) - (req._auditStartSocketBytes || 0)));

        const diagnosis = classifyExternalFailure({
            statusCode,
            err,
            clientAborted,
            bytesReceived,
            expectedBytes,
            bodyTransferMs: clientTransferMs,
            serverProcessMs,
            existingCode
        });

        const inst = await resolveInstanceContext(req).catch(() => null);
        const rawIp = req.headers?.['x-forwarded-for'] || req.socket?.remoteAddress || req.ip || 'N/A';
        const clientIp = String(rawIp).split(',')[0].trim();
        const route = req.originalUrl || req.url || '/';
        const traceId = req.traceId || `API-${crypto.randomUUID().slice(0, 8)}`;

        const sanitizedMessage = redactDiagnosticSecrets(
            `[API Gateway] [ClientFault] [${diagnosis.code}] ${req.method} ${route} | Instância: ${inst?.id || inst?.display_name || 'N/A'} | IP: ${clientIp} | Cliente: ${clientTransferMs}ms • Servidor: ${serverProcessMs}ms | ${diagnosis.clientMessage}`,
            [extractPublicApiKey(req.headers || {}, req.query || {})]
        );

        const logNowMs = Date.now();
        const isPollingFault = POLLING_FAULT_LOG_CODES.has(diagnosis.code);
        const faultLogKey = `${diagnosis.code}:${inst?.id || inst?.display_name || 'N/A'}:${clientIp}`;
        const prevLoggedAt = faultLogCooldowns.get(faultLogKey) || 0;
        if (!bypassCooldown && isPollingFault && prevLoggedAt > 0 && (logNowMs - prevLoggedAt) < logCooldownMs) {
            console.info(`${sanitizedMessage} [polling repetido em cooldown]`);
            return { diagnosis, traceId, clientTransferMs, serverProcessMs, deduplicated: true };
        }
        if (isPollingFault) {
            faultLogCooldowns.set(faultLogKey, logNowMs);
        }

        console[diagnosis.level === 'error' ? 'error' : 'warn'](sanitizedMessage);

        await persistSystemLog({
            type: 'External API Diagnostic',
            message: sanitizedMessage,
            level: diagnosis.level,
            company_id: inst?.tenant_id || null,
            tenant_id: inst?.tenant_id || null,
            payload: {
                instance_id: inst?.id || null,
                instance_name: inst?.display_name || null,
                trace_id: traceId,
                diagnosis_code: diagnosis.code,
                is_client_isolated_issue: diagnosis.isClientIsolatedIssue,
                method: req.method,
                route,
                http_status: diagnosis.httpStatus,
                client_ip: clientIp,
                user_agent: String(req.headers?.['user-agent'] || '').slice(0, 180),
                timings: {
                    clientTransferMs,
                    serverProcessMs,
                    bytesReceived,
                    expectedBytes
                },
                diagnosis_summary: diagnosis.supportDiagnosis,
                recommended_action: diagnosis.supportRecommendation,
                client_message: diagnosis.clientMessage,
                body_hint: bodySnapshot ? redactDiagnosticSecrets(JSON.stringify(bodySnapshot)).slice(0, 200) : null
            }
        });

        if (diagnosis.isClientIsolatedIssue && diagnosis.code !== 'ROUTE_NOT_FOUND') {
            await notifySupport({
                instanceDisplayName: inst?.display_name || 'Não identificada',
                instanceId: inst?.id || '',
                diagnosisCode: diagnosis.code,
                diagnosisSummary: diagnosis.supportDiagnosis,
                recommendation: diagnosis.supportRecommendation,
                clientIp,
                timings: { clientTransferMs, serverProcessMs },
                sourceLabel: `${req.method} ${route}`,
                traceId,
                bypassCooldown
            }).catch((notifyErr) => {
                console.warn('[ExternalApiAudit] Falha não bloqueante ao notificar suporte via WhatsApp:', notifyErr?.message);
            });
        }

        return { diagnosis, traceId, clientTransferMs, serverProcessMs };
    }

    const auditMiddleware = (req, res, next) => {
        if (!isExternalPublicApiPath(req.originalUrl || req.url)) {
            return next();
        }

        const traceId = String(req.headers['x-trace-id'] || `API-${crypto.randomUUID().slice(0, 8)}`);
        req.traceId = traceId;
        req._auditStartedAt = performance.now();
        req._auditStartSocketBytes = Number(req.socket?.bytesRead || 0);

        res.setHeader('X-Trace-Id', traceId);

        req.once('end', () => {
            req._auditBodyEndedAt = performance.now();
        });

        const onAborted = () => {
            if (!res.writableFinished) {
                void recordAndAlert({ req, statusCode: 400, clientAborted: true });
            }
        };

        req.once('aborted', onAborted);
        res.once('close', () => {
            if (!res.writableFinished && req.aborted) {
                onAborted();
            }
            if (res.writableFinished && !req._externalAuditRecorded) {
                const ended = req._auditBodyEndedAt || performance.now();
                const transferMs = Math.round(ended - req._auditStartedAt);
                const serverMs = Math.round(performance.now() - ended);
                if (res.statusCode >= 400 && !res.locals?.externalAuditSkipStatus) {
                    void recordAndAlert({
                        req,
                        statusCode: res.statusCode,
                        existingCode: res.locals?.externalFailureCode || ''
                    });
                } else if (transferMs >= SLOW_CLIENT_TRANSFER_MS && serverMs < 1500) {
                    void recordAndAlert({
                        req,
                        statusCode: res.statusCode,
                        existingCode: 'CLIENT_NETWORK_SLOW'
                    });
                }
            }
        });

        const origJson = res.json.bind(res);
        res.json = (body) => {
            const ended = req._auditBodyEndedAt || performance.now();
            const transferMs = Math.max(0, Math.round(ended - req._auditStartedAt));
            const serverMs = Math.max(0, Math.round(performance.now() - ended));
            if (!res.headersSent) {
                res.setHeader('Server-Timing', `client_transfer;dur=${transferMs}, server_process;dur=${serverMs}`);
            }
            if (body && typeof body === 'object' && body.code) {
                res.locals.externalFailureCode = body.code;
            }
            return origJson(body);
        };

        next();
    };

    const handleExternalApiError = (err, req, res, next) => {
        if (!isExternalPublicApiPath(req.originalUrl || req.url)) {
            return next(err);
        }

        const isAborted = Boolean(
            err?.code === 'ECONNABORTED' ||
            err?.code === 'ECONNRESET' ||
            String(err?.message || '').toLowerCase().includes('aborted') ||
            req.aborted
        );
        const diagnosis = classifyExternalFailure({
            statusCode: err?.status || err?.statusCode || 500,
            err,
            clientAborted: isAborted
        });

        void recordAndAlert({
            req,
            statusCode: diagnosis.httpStatus,
            err,
            clientAborted: isAborted,
            existingCode: diagnosis.code
        });

        if (res.headersSent) return;
        return res.status(diagnosis.httpStatus).json({
            error: diagnosis.clientMessage,
            code: diagnosis.code,
            actionable_hint: diagnosis.actionableHint,
            trace_id: req.traceId || null
        });
    };

    const persistClientReport = async ({
        inst,
        diagnosisCode,
        severity = 'warn',
        clientSummary,
        recommendedAction,
        treatedMessage,
        source,
        reportedVia,
        clientIp,
        userAgent,
        metrics,
        checks,
        traceId,
        rawExtra = ''
    }) => {
        const logText = `[API Gateway] [ClientReport] [${diagnosisCode}] Origem: ${source} (${reportedVia}) | Instância: ${inst.id} ("${inst.display_name}") | IP: ${clientIp} | ${clientSummary}`;
        console.warn(logText);

        await persistSystemLog({
            type: 'External API Client Report',
            message: logText,
            level: severity,
            company_id: inst.tenant_id || null,
            tenant_id: inst.tenant_id || null,
            payload: {
                instance_id: inst.id,
                instance_name: inst.display_name,
                trace_id: traceId,
                diagnosis_code: diagnosisCode,
                is_client_isolated_issue: diagnosisCode !== 'EXTERNAL_API_HEALTHY_CHECK_ERP',
                source,
                reported_via: reportedVia,
                client_ip: clientIp,
                user_agent: userAgent,
                metrics,
                checks,
                diagnosis_summary: clientSummary,
                recommended_action: recommendedAction,
                client_message: treatedMessage
            }
        });

        const whatsappDelivery = await notifySupport({
            instanceDisplayName: inst.display_name,
            instanceId: inst.id,
            diagnosisCode,
            diagnosisSummary: clientSummary,
            recommendation: recommendedAction,
            clientIp,
            timings: {
                clientTransferMs: metrics?.clientTransferMs ?? metrics?.avgRttMs ?? null,
                serverProcessMs: metrics?.serverProcessMs ?? null
            },
            sourceLabel: `${source} (${reportedVia})`,
            traceId,
            rawExtra
        }).catch(() => ({ sent: false, reason: 'dispatch_error' }));

        return { logText, whatsappDelivery };
    };

    return {
        auditMiddleware,
        handleExternalApiError,
        notifySupport,
        recordAndAlert,
        persistClientReport
    };
}
