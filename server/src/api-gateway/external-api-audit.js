import crypto from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { supabase as defaultSupabase } from '../supabase.js';
import { persistSystemLog as defaultPersistSystemLog } from '../system-logger.js';
import { extractPublicApiKey, extractTargetNumber, isSafeExternalMediaUrl } from './public-rest-helpers.js';
import { BoundedMap } from '../utils/boundedCache.js';

export const RONALDO_INSTANCE_ID = '5c78d358-d449-41c4-b396-a04ab20a39e4';
export const SUPORTE_XPOINT_NUMBER = '551141351987';
export const DEFAULT_ALPHA_API_URL = 'https://wh1ss8sy848ufj6zh8t492y7.69.62.92.212.sslip.io';
const SLOW_CLIENT_TRANSFER_MS = 8000;
const DEFAULT_ALERT_COOLDOWN_MS = 10 * 60 * 1000;
const DEFAULT_FAULT_LOG_COOLDOWN_MS = 60 * 60 * 1000;
export const DEFAULT_ALERT_TIMEZONE = 'America/Sao_Paulo';
export const DEFAULT_ALERT_START_HOUR_BRT = 8;
export const DEFAULT_ALERT_END_HOUR_BRT = 20;
export const DEFAULT_MAX_ALERTS_PER_CLIENT_PER_DAY = 2;
export const DEFAULT_SYSTEMIC_INSTANCE_THRESHOLD = 3;
export const DEFAULT_SYSTEMIC_WINDOW_MS = 3 * 60 * 1000;
export const DEFAULT_SYSTEMIC_COOLDOWN_MS = 30 * 60 * 1000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const POLLING_FAULT_LOG_CODES = new Set([
    'INSTANCE_DISCONNECTED',
    'INSTANCE_NOT_FOUND',
    'ROUTE_NOT_FOUND',
    'INVALID_APIKEY',
    'APIKEY_STRIPPED_OR_MISSING',
    'WHATSAPP_NUMBER_NOT_REGISTERED',
    'INVALID_TARGET_NUMBER'
]);
const SYSTEMIC_CANDIDATE_CODES = new Set([
    'WHATSAPP_SOCKET_UNAVAILABLE',
    'INTERNAL_SERVER_ERROR',
    'INSTANCE_DISCONNECTED',
    'CLIENT_UPLOAD_ABORTED',
    'CLIENT_NETWORK_SLOW'
]);

/**
 * Calcula backoff progressivo de cooldown para clientes externos que fazem polling
 * contínuo com credencial antiga, instância desconectada ou slug inexistente:
 * 1ª janela: 1x base (1h) | 2ª janela: 4x base (4h) | 3ª..5ª: 12x base (12h) | 6ª+: 24x base (24h).
 */
export function computePollingFaultCooldownMs(baseCooldownMs = DEFAULT_FAULT_LOG_COOLDOWN_MS, consecutiveHits = 1) {
    const safeBase = Math.max(0, Number(baseCooldownMs) || 0);
    if (safeBase === 0) return 0;
    const streak = Math.max(1, Number(consecutiveHits) || 1);
    if (streak === 1) return safeBase;
    if (streak === 2) return safeBase * 4;
    if (streak <= 5) return safeBase * 12;
    return safeBase * 24;
}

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
    if (req.body?.instanceName) return String(req.body.instanceName);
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
        level: 'info',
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
        isSystemicCandidate: true,
        supportDiagnosis: 'Sistema externo tentou enviar mensagem, mas o WhatsApp da caixa está desconectado.',
        supportRecommendation: 'Enviar o link do ReconectaZap para o cliente ler o QR Code e reconectar o aparelho.'
    },
    WHATSAPP_NUMBER_NOT_REGISTERED: {
        level: 'info',
        isClientIsolatedIssue: false,
        isRecipientDataIssue: true,
        supportDiagnosis: 'O número de telefone do destinatário final não possui conta ativa no WhatsApp (ex.: telefone fixo sem WhatsApp, número sem DDD ou inexistente). A instância do cliente está conectada e saudável.',
        supportRecommendation: 'Nenhuma ação técnica necessária na instância. Orientar o cliente apenas a revisar o telefone do consumidor final no pedido/cadastro.'
    },
    INVALID_TARGET_NUMBER: {
        level: 'info',
        isClientIsolatedIssue: false,
        isRecipientDataIssue: true,
        supportDiagnosis: 'O telefone de destino informado pelo sistema externo está vazio, incompleto ou fora do padrão numérico.',
        supportRecommendation: 'Nenhuma ação técnica na instância. Orientar o cliente a corrigir o número do destinatário no ERP/PDV.'
    },
    WHATSAPP_SOCKET_UNAVAILABLE: {
        level: 'error',
        isClientIsolatedIssue: false,
        isServiceTechnicalIssue: true,
        isSystemicCandidate: true,
        supportDiagnosis: 'Socket Baileys temporariamente indisponível no servidor durante tentativa de envio externo.',
        supportRecommendation: 'Verificar estabilidade global do motor Baileys/Meta no DevLogger antes de solicitar ação ao cliente.'
    },
    INTERNAL_SERVER_ERROR: {
        level: 'error',
        isClientIsolatedIssue: false,
        isServiceTechnicalIssue: true,
        isSystemicCandidate: true,
        supportDiagnosis: 'Falha técnica interna (HTTP 5xx) ao processar requisição no motor.',
        supportRecommendation: 'Auditar logs do servidor pelo trace_id no DevLogger.'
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
        },
        WHATSAPP_NUMBER_NOT_REGISTERED: {
            code: 'WHATSAPP_NUMBER_NOT_REGISTERED',
            clientMessage: 'Este número de telefone não possui conta ativa no WhatsApp.',
            actionableHint: 'Verifique se o telefone do destinatário final possui WhatsApp ativo e inclui DDD válido (ex.: 5511999999999).'
        },
        INVALID_TARGET_NUMBER: {
            code: 'INVALID_TARGET_NUMBER',
            clientMessage: 'Número de telefone de destino inválido.',
            actionableHint: 'Informe o telefone completo com DDI/DDD (ex.: 5511999999999).'
        },
        WHATSAPP_SOCKET_UNAVAILABLE: {
            code: 'WHATSAPP_SOCKET_UNAVAILABLE',
            clientMessage: 'Conexão com o WhatsApp temporariamente indisponível no servidor.',
            actionableHint: 'Tente novamente em alguns instantes; se persistir, verifique o status do serviço.'
        },
        INTERNAL_SERVER_ERROR: {
            code: 'INTERNAL_SERVER_ERROR',
            clientMessage: 'Erro interno temporário no servidor ao processar o envio.',
            actionableHint: 'Consulte o trace_id nos logs do servidor.'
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
        isClientIsolatedIssue: statusCode > 0 && statusCode < 500 && statusCode !== 422,
        isServiceTechnicalIssue: statusCode >= 500,
        isSystemicCandidate: statusCode >= 500,
        clientMessage: err?.message || `Falha HTTP ${statusCode || 500} ao processar requisição.`,
        actionableHint: 'Consulte o trace_id nos logs da instância para diagnóstico detalhado.',
        supportDiagnosis: redactDiagnosticSecrets(err?.message || `Erro HTTP ${statusCode} na API externa.`),
        supportRecommendation: 'Verificar os logs da instância pelo trace_id para orientar o cliente.'
    };
}

export function formatSystemicIncidentWhatsapp({
    affectedInstances = [],
    primaryCode = 'WHATSAPP_SOCKET_UNAVAILABLE',
    totalEvents = 0,
    windowMinutes = 3,
    sampleTraceId = ''
} = {}) {
    const names = affectedInstances.map((item) => item.displayName || item.instanceId?.slice(0, 8) || 'instância');
    const preview = names.slice(0, 4).join(', ');
    const extra = names.length > 4 ? ` +${names.length - 4}` : '';

    return [
        `🛟 *ALERTA SISTÊMICO DO SERVIÇO / META*`,
        `⚠️ *Status:* Instabilidade técnica correlacionada detectada (alerta único consolidado — alertas individuais por instância foram silenciados)`,
        `📊 *Instâncias Afetadas (últimos ${windowMinutes} min):* ${names.length} (${preview}${extra})`,
        `🏷️ *Código Principal:* \`${primaryCode}\``,
        `⚡ *Ocorrências na Janela:* ${totalEvents} falhas registradas`,
        `🧠 *Diagnóstico:* Falha técnica simultânea em múltiplas instâncias (possível oscilação global da Meta/WhatsApp, banco ou rede do servidor — NÃO é problema individual dos clientes).`,
        `🎯 *Ação Recomendada:* Verificar saúde global do servidor e conectividade Meta no DevLogger antes de acionar clientes individualmente.`,
        sampleTraceId ? `🆔 *Trace ID Amostra:* ${sampleTraceId}` : ''
    ].filter(Boolean).join('\n');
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
        `🏷️ *Código:* \`${diagnosisCode}\``,
        `🔎 *Origem:* ${sourceLabel}`,
        `🌐 *IP Cliente:* ${clientIp || 'N/A'}`,
        `⏱️ *Rede Cliente:* ${clientMs}`,
        `⚡ *Servidor:* ${serverMs}`,
        `🧠 *Diagnóstico:* ${cleanSummary}`,
        `🎯 *Como Orientar o Cliente:* ${cleanRec}${cleanExtra}`,
        traceId ? `🆔 *Trace ID:* ${traceId}` : ''
    ].filter(Boolean).join('\n');
}

const alertTimeFormatters = new Map();

function getZonedDateTimeFormatter(timeZone = DEFAULT_ALERT_TIMEZONE) {
    if (!alertTimeFormatters.has(timeZone)) {
        alertTimeFormatters.set(
            timeZone,
            new Intl.DateTimeFormat('en-CA', {
                timeZone,
                year: 'numeric',
                month: '2-digit',
                day: '2-digit',
                hour: '2-digit',
                minute: '2-digit',
                second: '2-digit',
                hourCycle: 'h23'
            })
        );
    }
    return alertTimeFormatters.get(timeZone);
}

/**
 * Extrai data local, hora (0-23) e início do dia em UTC para o fuso configurado (padrão BRT).
 */
export function getAlertTimeContext(nowMs = Date.now(), timeZone = DEFAULT_ALERT_TIMEZONE) {
    const safeNowMs = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
    const parts = getZonedDateTimeFormatter(timeZone).formatToParts(new Date(safeNowMs));
    const readPart = (type) => parts.find((p) => p.type === type)?.value || '00';
    const year = Number(readPart('year'));
    const month = Number(readPart('month'));
    const day = Number(readPart('day'));
    const hour = Number(readPart('hour')) % 24;
    const minute = Number(readPart('minute')) % 60;
    const second = Number(readPart('second')) % 60;
    const dateKey = `${readPart('year')}-${readPart('month')}-${readPart('day')}`;

    const truncatedNowMs = Math.floor(safeNowMs / 1000) * 1000;
    const localAsUtcMs = Date.UTC(year, month - 1, day, hour, minute, second);
    const offsetMs = localAsUtcMs - truncatedNowMs;
    const startOfDayUtcIso = new Date(Date.UTC(year, month - 1, day, 0, 0, 0) - offsetMs).toISOString();

    return { dateKey, hour, startOfDayUtcIso };
}

export function isWithinAlertWindow({
    hour,
    startHour = DEFAULT_ALERT_START_HOUR_BRT,
    endHour = DEFAULT_ALERT_END_HOUR_BRT
} = {}) {
    if (!Number.isFinite(Number(hour))) return true;
    return Number(hour) >= startHour && Number(hour) < endHour;
}

/**
 * Normaliza o identificador único do cliente para cota diária de alertas.
 * Prioriza instanceId, mas preserva slug/nome (ex.: jmrfood em INVALID_APIKEY) antes de tenant/IP.
 */
export function resolveSupportAlertClientKey(report = {}) {
    if (report.isSystemicAlert) return 'systemic:global_service';
    const instId = String(report.instanceId || '').trim().toLowerCase();
    if (instId) return `inst:${instId}`;

    const normName = String(report.instanceDisplayName || '').trim().toLowerCase();
    if (normName && normName !== 'não identificada' && normName !== 'nao identificada') {
        return `name:${normName}`;
    }

    const tenantId = String(report.tenantId || '').trim().toLowerCase();
    if (tenantId && tenantId !== '00000000-0000-0000-0000-000000000000') {
        return `tenant:${tenantId}`;
    }

    const clientIp = String(report.clientIp || '').trim();
    if (clientIp && clientIp !== 'N/A') return `ip:${clientIp}`;

    return 'unknown';
}

function doesAlertMessageMatchClient(textContent = '', report = {}) {
    const text = String(textContent || '');
    const lowerText = text.toLowerCase();
    const instId = String(report.instanceId || '').trim().toLowerCase();
    const normName = String(report.instanceDisplayName || '').trim().toLowerCase();
    const hasSpecificName = Boolean(normName && normName !== 'não identificada' && normName !== 'nao identificada');

    if (instId) {
        if (lowerText.includes(instId) || lowerText.includes(`(${instId.slice(0, 8)}...)`)) {
            return true;
        }
        const rowPrefixMatch = text.match(/📱\s*\*?Instância:\*?\s*[^\n]*\(([0-9a-f]{8})\.\.\.\)/i);
        if (rowPrefixMatch?.[1] && rowPrefixMatch[1].toLowerCase() !== instId.slice(0, 8)) {
            return false;
        }
    }

    if (hasSpecificName) {
        const instLineMatch = text.match(/📱\s*\*?Instância:\*?\s*([^\n]+)/i);
        const lineValue = String(instLineMatch?.[1] || '').trim().toLowerCase();
        if (lineValue === normName || lineValue.startsWith(`${normName} (`)) {
            return true;
        }
    }

    if (!instId && !hasSpecificName) {
        const ip = String(report.clientIp || '').trim();
        if (ip && ip !== 'N/A') {
            const ipMatch = text.match(/🌐\s*\*?IP Cliente:\*?\s*([^\n]+)/i);
            if (String(ipMatch?.[1] || '').trim() === ip) return true;
        }
    }

    return false;
}

async function countSentAlertsTodayFromDb({ supabase, startOfDayUtcIso, report }) {
    try {
        const tableBuilder = supabase?.from?.('messages');
        if (!tableBuilder || typeof tableBuilder.select !== 'function') return 0;

        let query = tableBuilder
            .select('id, text_content')
            .eq('instance_id', RONALDO_INSTANCE_ID)
            .eq('direction', 'outbound')
            .ilike('text_content', '%ALERTA DE CONEXÃO API EXTERNA%');

        if (typeof query?.gte === 'function' && startOfDayUtcIso) {
            query = query.gte('timestamp', startOfDayUtcIso);
        }
        if (typeof query?.limit === 'function') {
            query = query.limit(200);
        }

        const { data, error } = await query;
        if (error || !Array.isArray(data)) return 0;
        return data.filter((row) => doesAlertMessageMatchClient(row?.text_content, report)).length;
    } catch {
        return 0;
    }
}

export function createWhatsappSupportNotifier({
    supabase = defaultSupabase,
    sessionManager = null,
    nodeId = process.env.NODE_ID || '',
    alphaUrl = process.env.ALPHA_API_URL || DEFAULT_ALPHA_API_URL,
    fetchImpl = fetch,
    cooldownMs = DEFAULT_ALERT_COOLDOWN_MS,
    nowFn = () => Date.now(),
    timeZone = DEFAULT_ALERT_TIMEZONE,
    startHour = DEFAULT_ALERT_START_HOUR_BRT,
    endHour = DEFAULT_ALERT_END_HOUR_BRT,
    maxPerClientPerDay = DEFAULT_MAX_ALERTS_PER_CLIENT_PER_DAY
} = {}) {
    const alertCooldowns = new BoundedMap(2000);
    const dailyAlertCounts = new BoundedMap(2000);
    const pendingHydrations = new Map();
    let cachedRonaldoKey = null;
    let cachedKeyAt = 0;

    async function getRonaldoApiKey() {
        const now = nowFn();
        if (cachedRonaldoKey && (now - cachedKeyAt) < 60000) return cachedRonaldoKey;
        const { data } = await supabase
            .from('whatsapp_instances')
            .select('api_key')
            .eq('id', RONALDO_INSTANCE_ID)
            .maybeSingle();
        if (data?.api_key) {
            cachedRonaldoKey = data.api_key;
            cachedKeyAt = now;
        }
        return cachedRonaldoKey;
    }

    return async function notifySupport(report = {}) {
        const now = nowFn();
        const { dateKey, hour, startOfDayUtcIso } = getAlertTimeContext(now, timeZone);

        if (!report.bypassScheduleQuota && !isWithinAlertWindow({ hour, startHour, endHour })) {
            return { sent: false, reason: 'outside_business_hours', hour, dateKey };
        }

        const clientKey = resolveSupportAlertClientKey(report);
        const dailyKey = `${dateKey}:${clientKey}`;
        let sentToday = dailyAlertCounts.get(dailyKey);
        if (sentToday === undefined) {
            if (!pendingHydrations.has(dailyKey)) {
                pendingHydrations.set(
                    dailyKey,
                    countSentAlertsTodayFromDb({ supabase, startOfDayUtcIso, report })
                        .finally(() => pendingHydrations.delete(dailyKey))
                );
            }
            const dbCount = await pendingHydrations.get(dailyKey);
            const existingInMemory = dailyAlertCounts.get(dailyKey);
            if (existingInMemory === undefined) {
                sentToday = dbCount;
                dailyAlertCounts.set(dailyKey, dbCount);
            } else {
                sentToday = existingInMemory;
            }
        }

        if (!report.bypassScheduleQuota && sentToday >= maxPerClientPerDay) {
            return {
                sent: false,
                reason: 'daily_client_limit_reached',
                count: sentToday,
                limit: maxPerClientPerDay,
                clientKey
            };
        }

        const dedupKey = `${report.instanceId || report.instanceDisplayName || 'unknown'}:${report.diagnosisCode || 'UNKNOWN'}:${report.clientIp || 'N/A'}`;
        const prev = alertCooldowns.get(dedupKey);
        if (!report.bypassCooldown && prev && (now - prev) < cooldownMs) {
            return { sent: false, reason: 'cooldown' };
        }

        // Reserva otimista antes dos awaits para impedir rajadas concorrentes de furarem o limite diário
        dailyAlertCounts.set(dailyKey, sentToday + 1);
        alertCooldowns.set(dedupKey, now);

        const rollbackReservation = () => {
            const currentCount = dailyAlertCounts.get(dailyKey);
            if (typeof currentCount === 'number') {
                dailyAlertCounts.set(dailyKey, Math.max(0, currentCount - 1));
            }
            if (alertCooldowns.get(dedupKey) === now) {
                if (prev !== undefined) {
                    alertCooldowns.set(dedupKey, prev);
                } else {
                    alertCooldowns.delete(dedupKey);
                }
            }
        };

        try {
            const text = report.customWhatsappText
                ? String(report.customWhatsappText)
                : formatSupportDiagnosticWhatsapp(report);

            // Se a instância Ronaldo-Web estiver aberta localmente na RAM (alpha-worker), envia direto sem hop HTTP extra.
            const localSock = sessionManager?.sessions?.get?.(RONALDO_INSTANCE_ID)?.sock;
            if (localSock?.user?.id && typeof localSock.sendMessage === 'function') {
                try {
                    await localSock.sendMessage(`${SUPORTE_XPOINT_NUMBER}@s.whatsapp.net`, { text }, { isAutomation: true, skipDelay: true });
                    return { sent: true, via: 'local_socket' };
                } catch (err) {
                    console.warn('[ExternalApiAudit] Fallback HTTP ao enviar alerta via Ronaldo-Web:', err?.message);
                }
            }

            const apiKey = await getRonaldoApiKey();
            if (!apiKey) {
                rollbackReservation();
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
                rollbackReservation();
                return { sent: false, reason: `http_${response.status}` };
            }
            return { sent: true, via: 'alpha_http' };
        } catch (err) {
            rollbackReservation();
            throw err;
        }
    };
}

export function buildClientFallbackGuideUrl(instanceId) {
    if (!instanceId) return null;
    return `https://reconecta-zap.vercel.app/${encodeURIComponent(instanceId)}`;
}

function doesSystemLogMatchPollingFault(row, diagnosisCode, normalizedTarget, normalizedRecipient = '') {
    if (!row || !normalizedTarget) return false;
    const rowCode = String(row?.payload?.diagnosis_code || '').trim();
    const rowMsg = String(row?.message || '');
    const codeMatches = rowCode ? rowCode === diagnosisCode : rowMsg.includes(`[${diagnosisCode}]`);
    if (!codeMatches) return false;

    if (normalizedRecipient) {
        const rowRecipient = String(row?.payload?.target_number || '').trim().toLowerCase();
        if (rowRecipient && rowRecipient !== normalizedRecipient) return false;
    }

    const rowInstId = String(row?.payload?.instance_id || '').trim().toLowerCase();
    const rowInstName = String(row?.payload?.instance_name || '').trim().toLowerCase();
    const rowIp = String(row?.payload?.client_ip || '').trim().toLowerCase();
    const lowerMsg = rowMsg.toLowerCase();

    if (rowInstId && rowInstId === normalizedTarget) return true;
    if (rowInstName && rowInstName === normalizedTarget) return true;
    if (!rowInstId && !rowInstName && rowIp && rowIp === normalizedTarget) return true;
    return lowerMsg.includes(`| instância: ${normalizedTarget} |`);
}

async function hydratePollingFaultCooldownFromDb({ supabase, diagnosisCode, faultTarget, targetRecipient = '', nowMs, baseCooldownMs }) {
    try {
        const normalizedTarget = String(faultTarget || '').trim().toLowerCase();
        const normalizedRecipient = String(targetRecipient || '').trim().toLowerCase();
        if (!normalizedTarget || normalizedTarget === 'n/a' || !(baseCooldownMs > 0)) return null;

        const tableBuilder = supabase?.from?.('system_logs');
        if (!tableBuilder || typeof tableBuilder.select !== 'function') return null;

        const lookbackMs = Math.max(baseCooldownMs, baseCooldownMs * 24);
        const sinceIso = new Date(nowMs - lookbackMs).toISOString();

        let query = tableBuilder.select('created_at, message, payload');
        if (typeof query?.eq === 'function') {
            query = query.eq('type', 'External API Diagnostic');
        }
        if (typeof query?.gte === 'function') {
            query = query.gte('created_at', sinceIso);
        }
        if (typeof query?.order === 'function') {
            query = query.order('created_at', { ascending: false });
        }
        if (typeof query?.limit === 'function') {
            query = query.limit(100);
        }

        const result = await query;
        const rows = Array.isArray(result?.data) ? result.data : [];
        if (rows.length === 0) return null;

        const matchingTimestamps = [];
        for (const row of rows) {
            if (!doesSystemLogMatchPollingFault(row, diagnosisCode, normalizedTarget, normalizedRecipient)) continue;
            const ts = Date.parse(row?.created_at || row?.timestamp || '');
            if (Number.isFinite(ts) && ts > 0 && ts >= (nowMs - lookbackMs)) {
                matchingTimestamps.push(ts);
            }
        }
        if (matchingTimestamps.length === 0) return null;

        matchingTimestamps.sort((a, b) => b - a);
        return {
            lastLoggedAt: matchingTimestamps[0],
            streak: matchingTimestamps.length,
            suppressed: 0
        };
    } catch {
        return null;
    }
}

export function createExternalApiAudit({
    supabase = defaultSupabase,
    persistSystemLog = defaultPersistSystemLog,
    whatsappNotifier = null,
    sessionManager = null,
    logCooldownMs = DEFAULT_FAULT_LOG_COOLDOWN_MS,
    nowFn = () => Date.now(),
    systemicInstanceThreshold = DEFAULT_SYSTEMIC_INSTANCE_THRESHOLD,
    systemicWindowMs = DEFAULT_SYSTEMIC_WINDOW_MS,
    systemicCooldownMs = DEFAULT_SYSTEMIC_COOLDOWN_MS
} = {}) {
    const notifySupport = whatsappNotifier || createWhatsappSupportNotifier({ supabase, sessionManager, nowFn });
    const apiKeyInstanceCache = new BoundedMap(2000);
    const instanceIdCache = new BoundedMap(2000);
    const pendingApiKeyLookups = new Map();
    const pendingInstanceIdLookups = new Map();
    const faultLogCooldowns = new BoundedMap(2000);
    const pendingFaultHydrations = new Map();
    const CONTEXT_CACHE_TTL_MS = 60 * 1000;
    const recentSystemicEvents = [];
    let activeSystemicIncidentUntil = 0;

    async function resolveInstanceContext(req) {
        if (req.instanceData?.id) return req.instanceData;
        const apiKey = extractPublicApiKey(req.headers || {}, req.query || {});
        const now = nowFn();

        if (apiKey) {
            const cachedKeyEntry = apiKeyInstanceCache.get(apiKey);
            if (cachedKeyEntry && cachedKeyEntry.expiresAt > now) {
                if (cachedKeyEntry.data?.id) return cachedKeyEntry.data;
            } else {
                if (!pendingApiKeyLookups.has(apiKey)) {
                    pendingApiKeyLookups.set(
                        apiKey,
                        Promise.resolve(
                            supabase
                                .from('whatsapp_instances')
                                .select('id, tenant_id, display_name, status')
                                .eq('api_key', apiKey)
                                .maybeSingle()
                        )
                            .then(({ data }) => {
                                const found = data?.id ? data : null;
                                apiKeyInstanceCache.set(apiKey, { data: found, expiresAt: nowFn() + CONTEXT_CACHE_TTL_MS });
                                return found;
                            })
                            .catch(() => null)
                            .finally(() => pendingApiKeyLookups.delete(apiKey))
                    );
                }
                const foundByKey = await pendingApiKeyLookups.get(apiKey);
                if (foundByKey?.id) return foundByKey;
            }
        }

        const candidate = extractCandidateInstanceIdentifier(req);
        if (candidate && UUID_RE.test(candidate)) {
            const normCandidate = candidate.toLowerCase();
            const cachedIdEntry = instanceIdCache.get(normCandidate);
            if (cachedIdEntry && cachedIdEntry.expiresAt > nowFn()) {
                if (cachedIdEntry.data?.id) return cachedIdEntry.data;
            } else {
                if (!pendingInstanceIdLookups.has(normCandidate)) {
                    pendingInstanceIdLookups.set(
                        normCandidate,
                        Promise.resolve(
                            supabase
                                .from('whatsapp_instances')
                                .select('id, tenant_id, display_name, status')
                                .eq('id', candidate)
                                .maybeSingle()
                        )
                            .then(({ data }) => {
                                const found = data?.id ? data : null;
                                instanceIdCache.set(normCandidate, { data: found, expiresAt: nowFn() + CONTEXT_CACHE_TTL_MS });
                                return found;
                            })
                            .catch(() => null)
                            .finally(() => pendingInstanceIdLookups.delete(normCandidate))
                    );
                }
                const foundById = await pendingInstanceIdLookups.get(normCandidate);
                if (foundById?.id) return foundById;
            }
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
        const rawTargetNumber = req.res?.locals?.externalTargetNumber || extractTargetNumber(req.body || {}) || '';
        const targetNumber = rawTargetNumber ? String(rawTargetNumber).replace(/[^\d+@a-z._-]/gi, '').slice(0, 40) : null;
        const targetHintSuffix = targetNumber && diagnosis.isRecipientDataIssue ? ` | Destino: ${targetNumber}` : '';

        const sanitizedMessage = redactDiagnosticSecrets(
            `[API Gateway] [ClientFault] [${diagnosis.code}] ${req.method} ${route} | Instância: ${inst?.id || inst?.display_name || 'N/A'}${targetHintSuffix} | IP: ${clientIp} | Cliente: ${clientTransferMs}ms • Servidor: ${serverProcessMs}ms | ${diagnosis.clientMessage}`,
            [extractPublicApiKey(req.headers || {}, req.query || {})]
        );

        const isPollingFault = POLLING_FAULT_LOG_CODES.has(diagnosis.code);
        const faultTarget = inst?.id || inst?.display_name || extractCandidateInstanceIdentifier(req) || clientIp || 'N/A';
        const faultLogKey = diagnosis.isRecipientDataIssue && targetNumber
            ? `${diagnosis.code}:${String(faultTarget).trim().toLowerCase()}:${targetNumber.toLowerCase()}`
            : `${diagnosis.code}:${String(faultTarget).trim().toLowerCase()}`;

        if (!bypassCooldown && isPollingFault && !faultLogCooldowns.has(faultLogKey)) {
            if (!pendingFaultHydrations.has(faultLogKey)) {
                pendingFaultHydrations.set(
                    faultLogKey,
                    hydratePollingFaultCooldownFromDb({
                        supabase,
                        diagnosisCode: diagnosis.code,
                        faultTarget,
                        targetRecipient: diagnosis.isRecipientDataIssue && targetNumber ? targetNumber : '',
                        nowMs: nowFn(),
                        baseCooldownMs: logCooldownMs
                    }).finally(() => pendingFaultHydrations.delete(faultLogKey))
                );
            }
            const hydratedEntry = await pendingFaultHydrations.get(faultLogKey);
            if (hydratedEntry && !faultLogCooldowns.has(faultLogKey)) {
                faultLogCooldowns.set(faultLogKey, hydratedEntry);
            }
        }

        const logNowMs = nowFn();
        const prevEntry = faultLogCooldowns.get(faultLogKey);
        const prevLoggedAt = typeof prevEntry === 'number' ? prevEntry : (prevEntry?.lastLoggedAt || 0);
        const prevStreak = typeof prevEntry === 'object' && prevEntry ? (prevEntry.streak || 1) : (prevLoggedAt > 0 ? 1 : 0);
        const prevSuppressed = typeof prevEntry === 'object' && prevEntry ? (prevEntry.suppressed || 0) : 0;
        const activeCooldownWindowMs = prevStreak > 0 ? computePollingFaultCooldownMs(logCooldownMs, prevStreak) : logCooldownMs;

        if (!bypassCooldown && isPollingFault && prevLoggedAt > 0 && (logNowMs - prevLoggedAt) < activeCooldownWindowMs) {
            faultLogCooldowns.set(faultLogKey, {
                lastLoggedAt: prevLoggedAt,
                streak: prevStreak,
                suppressed: prevSuppressed + 1
            });
            console.info(`${sanitizedMessage} [polling repetido em cooldown]`);
            return { diagnosis, traceId, clientTransferMs, serverProcessMs, deduplicated: true };
        }
        const nextStreak = (prevLoggedAt > 0 && (logNowMs - prevLoggedAt) < activeCooldownWindowMs * 3)
            ? prevStreak + 1
            : 1;
        if (isPollingFault) {
            faultLogCooldowns.set(faultLogKey, {
                lastLoggedAt: logNowMs,
                streak: nextStreak,
                suppressed: 0
            });
        }
        const messageWithSuppressedCount = prevSuppressed > 0
            ? `${sanitizedMessage} (+${prevSuppressed} tentativas idênticas suprimidas no período)`
            : sanitizedMessage;

        const consoleMethod = diagnosis.level === 'error' ? 'error' : (diagnosis.level === 'info' ? 'info' : 'warn');
        console[consoleMethod](messageWithSuppressedCount);

        await persistSystemLog({
            type: 'External API Diagnostic',
            message: messageWithSuppressedCount,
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
                target_number: targetNumber,
                body_hint: bodySnapshot ? redactDiagnosticSecrets(JSON.stringify(bodySnapshot)).slice(0, 200) : null
            }
        });

        // 1. Erros de dado do destinatário final (ex: 422 WHATSAPP_NUMBER_NOT_REGISTERED) NUNCA disparam alerta no WhatsApp do Suporte
        if (diagnosis.isRecipientDataIssue || diagnosis.code === 'ROUTE_NOT_FOUND' || diagnosis.code === 'INSTANCE_NOT_FOUND') {
            return { diagnosis, traceId, clientTransferMs, serverProcessMs };
        }

        const evalNow = nowFn();

        // 2. Agregador e Detector Automático de Incidente Sistêmico (Servidor / Rede / Meta Outage):
        // Quando >= 3 instâncias distintas sofrem falhas técnicas ou de conectividade na mesma janela curta,
        // silencia alertas individuais por instância e envia 1 ÚNICO Alerta Sistêmico Consolidado.
        const isSystemicTrackable =
            Boolean(inst?.id && UUID_RE.test(String(inst.id))) &&
            (Boolean(diagnosis.isServiceTechnicalIssue) ||
                Boolean(diagnosis.isSystemicCandidate) ||
                SYSTEMIC_CANDIDATE_CODES.has(diagnosis.code));

        if (isSystemicTrackable) {
            const cutoff = evalNow - systemicWindowMs;
            while (recentSystemicEvents.length > 0 && recentSystemicEvents[0].ts < cutoff) {
                recentSystemicEvents.shift();
            }
            recentSystemicEvents.push({
                ts: evalNow,
                instanceId: String(inst.id).toLowerCase(),
                displayName: inst.display_name || String(inst.id).slice(0, 8),
                code: diagnosis.code,
                traceId
            });

            if (evalNow < activeSystemicIncidentUntil) {
                return { diagnosis, traceId, clientTransferMs, serverProcessMs, suppressedBySystemicIncident: true };
            }

            const distinctMap = new Map();
            const codeCounts = new Map();
            for (const ev of recentSystemicEvents) {
                if (!distinctMap.has(ev.instanceId)) {
                    distinctMap.set(ev.instanceId, { instanceId: ev.instanceId, displayName: ev.displayName });
                }
                codeCounts.set(ev.code, (codeCounts.get(ev.code) || 0) + 1);
            }

            if (distinctMap.size >= systemicInstanceThreshold) {
                activeSystemicIncidentUntil = evalNow + systemicCooldownMs;
                let primaryCode = diagnosis.code;
                let topCount = 0;
                for (const [c, cnt] of codeCounts.entries()) {
                    if (cnt > topCount) {
                        topCount = cnt;
                        primaryCode = c;
                    }
                }
                const systemicText = formatSystemicIncidentWhatsapp({
                    affectedInstances: Array.from(distinctMap.values()),
                    primaryCode,
                    totalEvents: recentSystemicEvents.length,
                    windowMinutes: Math.max(1, Math.round(systemicWindowMs / 60000)),
                    sampleTraceId: traceId
                });

                await notifySupport({
                    isSystemicAlert: true,
                    customWhatsappText: systemicText,
                    diagnosisCode: primaryCode,
                    bypassCooldown: true
                }).catch((notifyErr) => {
                    console.warn('[ExternalApiAudit] Falha não bloqueante ao enviar Alerta Sistêmico via WhatsApp:', notifyErr?.message);
                });

                return { diagnosis, traceId, clientTransferMs, serverProcessMs, systemicAlertTriggered: true };
            }
        }

        // Se já houver um incidente sistêmico ativo em andamento, suprime alertas individuais por instância para evitar bombardeio
        if (evalNow < activeSystemicIncidentUntil) {
            return { diagnosis, traceId, clientTransferMs, serverProcessMs, suppressedBySystemicIncident: true };
        }

        // 3. Falha isolada real na estação/integração de 1 único cliente específico
        if (diagnosis.isClientIsolatedIssue) {
            await notifySupport({
                instanceDisplayName: inst?.display_name || 'Não identificada',
                instanceId: inst?.id || '',
                tenantId: inst?.tenant_id || null,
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
            tenantId: inst.tenant_id || null,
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
