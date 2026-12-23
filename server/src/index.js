import { config } from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';
import dns from 'dns';

try {
  dns.setDefaultResultOrder('ipv4first');
} catch (e) {}

import { EventEmitter } from 'events';
try {
  EventEmitter.defaultMaxListeners = 100;
} catch (e) {}

const __dirname_env = path.dirname(fileURLToPath(import.meta.url));
config({ path: path.resolve(__dirname_env, '../../.env') });

import pg from 'pg';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import morgan from 'morgan';
import apiGateway from './api-gateway/index.js';
import pixPublicRoutes from './api-gateway/pix-public.js';
import publicRestRoutes from './api-gateway/public-rest.js';
import { createExternalApiAudit } from './api-gateway/external-api-audit.js';
import crmApiRoutes from './api-gateway/crm-api.js';
import { setupSwagger } from './api-gateway/swagger.js';
import systemLogger, { errorBuffer, persistSystemLog } from './system-logger.js';
import { supabase, NODE_ID } from './supabase.js';
import sessionManager, { HOMOLOG_ALLOWED_INSTANCES, isInstanceAllowedForNode } from './session-manager/index.js';
import { shouldRecoverInstanceOnBoot } from './session-manager/wa-version.js';
import snoozeManager from './snooze-manager.js';
import pushService from './push-service/index.js';
import queueProcessor from './session-manager/queue-processor.js';
import autoRagTrainer from './automation-worker/auto-rag-trainer.js';
import weeklyRagSyncScheduler from './automation-worker/weekly-rag-sync-scheduler.js';
import AutomationWorker from './automation-worker/agent.js';
import { closingSoonNudgeManager } from './automation-worker/store-closing-guard.js';
import { ticketAutoResolveManager } from './automation-worker/ticket-auto-resolve-manager.js';
import { pixFollowUpManager } from './automation-worker/pix-followup-manager.js';
import { orderConfirmationFollowUpManager } from './automation-worker/order-confirmation-followup-manager.js';
import { startWaCallsListener } from './wacalls-listener.js';
import { buildInboxKnowledgeMigrationSql } from './db/inboxKnowledgeMigrationsSql.js';
import { loadVoucherV3MigrationSql } from './db/voucherV3MigrationsSql.js';
import { loadCustomerProfileMigrationSql } from './db/customerProfileMigrationsSql.js';
import { buildPixPaymentLinksMigrationSql } from './pix/pix-link-service.js';
import { buildCashErpMigrationSql } from '../../src/utils/cashErpSchema.mjs';
import { startWaCallsProcess } from './wacalls-process.js';
import { dispatchWebhookTriggers } from './event-processor/index.js';
import voucherEngine from './voucher-engine/index.js';
import fs from 'fs';
import pidusage from 'pidusage';
import ffmpegInstaller from '@ffmpeg-installer/ffmpeg';
import ffprobeInstaller from '@ffprobe-installer/ffprobe';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const packageJson = JSON.parse(fs.readFileSync(path.join(__dirname, '../package.json'), 'utf8'));

// Injeta os caminhos do ffmpeg e ffprobe instalados via npm no PATH global do processo para o Baileys
try {
   const ffmpegDir = path.dirname(ffmpegInstaller.path);
   const ffprobeDir = path.dirname(ffprobeInstaller.path);
   process.env.PATH = `${ffmpegDir}${path.delimiter}${ffprobeDir}${path.delimiter}${process.env.PATH}`;
   console.log(`[Antigravity Boot] Sincronização de Executáveis do Sistema concluída!`);
   console.log(`[Antigravity Boot] FFmpeg PATH: ${ffmpegDir}`);
   console.log(`[Antigravity Boot] FFprobe PATH: ${ffprobeDir}`);
} catch (pathErr) {
   console.error("[Antigravity Boot] Falha ao injetar caminhos ffmpeg/ffprobe no PATH:", pathErr.message);
}

let serverChangelog = [];
try {
   const clPath = path.join(__dirname, '../changelog.json');
   if (fs.existsSync(clPath)) {
      const cls = JSON.parse(fs.readFileSync(clPath, 'utf8'));
      if(cls.changelog && Array.isArray(cls.changelog)) {
          serverChangelog = cls.changelog;
      }
   }
} catch(e) {
   console.warn("Changelog notice:", e.message);
}

const ENGINE_VERSION = packageJson.version;
const COMPILE_DATE = new Date().toISOString();

const app = express();
const PORT = process.env.PORT || 9000;

process.on('uncaughtException', (err) => {
    // Silencia erros inofensivos do undici/fetch, WebSockets ou requisições abortadas pelo cliente
    if (err && (
        err.message === 'terminated' ||
        err.message === 'fetch failed' ||
        err.message?.includes('WebSocket was closed before') ||
        err.message?.includes('Request aborted') ||
        err.message?.includes('request aborted') ||
        err.stack?.includes('onAborted') ||
        err.stack?.includes('undici')
    )) {
        return;
    }
    console.error('Uncaught Exception:', err);
});
process.on('unhandledRejection', (reason, promise) => {
    if (reason && (
        reason.message === 'terminated' ||
        reason.message === 'fetch failed' ||
        reason.message?.includes('WebSocket was closed before') ||
        reason.message?.includes('Request aborted') ||
        reason.message?.includes('request aborted') ||
        reason.stack?.includes('onAborted') ||
        reason.stack?.includes('undici')
    )) {
        return;
    }
    console.error('Unhandled Rejection at:', promise, 'reason:', reason);
});

const externalAudit = createExternalApiAudit({ supabase, sessionManager, persistSystemLog });

app.use(cors({
    origin: '*',
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    exposedHeaders: ['X-Trace-Id', 'Server-Timing'],
    allowedHeaders: [
        'Content-Type',
        'Authorization',
        'x-tenant-id',
        'x-agent-id',
        'apikey',
        'globalapikey',
        'x-trace-id',
        'x-client-probe',
        'X-Client-Probe',
        'x-diagnostic-alert',
        'x-asts-test',
        'X-Asts-Test',
        'x-chatboot-shield',
        'X-Chatboot-Shield',
        'x-gemini-api-key',
        'x-e2e-source',
        'X-E2E-Source',
        'x-portal-token',
        'X-Portal-Token',
        'x-api-key',
        'X-Api-Key',
        'x-voucher-api-key',
        'X-Voucher-Api-Key',
        'x-devlogger-probe',
        'X-Devlogger-Probe',
        'x-admin-token',
        'X-Admin-Token',
        'x-saas-admin',
        'X-Saas-Admin',
        'idempotency-key',
        'Idempotency-Key'
    ]
}));
app.use(helmet());
app.use(externalAudit.auditMiddleware);
app.use(express.json({ limit: '100mb' }));
app.use(express.urlencoded({ limit: '100mb', extended: true }));
app.use(morgan('dev', {
    skip: (req) => {
        const u = req.originalUrl || req.url || '';
        return u.startsWith('/debug/') || u.startsWith('/health') || u.startsWith('/ready') || u.startsWith('/api/v1/system/logs/');
    }
}));

const APP_ENV = (process.env.APP_ENV || 'production').toLowerCase();
const APP_NODE = process.env.APP_NODE || (APP_ENV === 'alpha' ? 'ALFA-A' : 'PROD-C');
const APP_VERSION = process.env.APP_VERSION || ENGINE_VERSION;
const GIT_COMMIT_SHA = process.env.GIT_COMMIT_SHA || process.env.VITE_PACKAGE_BUILD_DATE || 'dev-head';

// Endpoint da Rota Raiz (GET /) - Retorna status online do servidor
app.get('/', (req, res) => {
    res.status(200).json({
        status: 'online',
        service: 'ChatBoot Server Engine (Baileys + AI)',
        version: APP_VERSION,
        environment: APP_ENV,
        node: APP_NODE,
        time: new Date().toISOString()
    });
});

// Endpoint de Saúde do Servidor (/health)
app.get('/health', (req, res) => {
    res.json({ 
        status: 'ok', 
        environment: APP_ENV,
        node: APP_NODE,
        version: APP_VERSION,
        time: new Date().toISOString() 
    });
});

// Endpoint padrão robots.txt para evitar erros 404 com bots e crawlers
app.get('/robots.txt', (req, res) => {
    res.type('text/plain');
    res.send('User-agent: *\nDisallow: /\n');
});

// Endpoint favicon.ico
app.get('/favicon.ico', (req, res) => {
    res.status(204).end();
});

// Endpoint de Prontidão (/ready) - Usado pelo Coolify Health Check
app.get('/ready', async (req, res) => {
    try {
        const { error } = await supabase.from('tenants').select('id').limit(1);
        const isDbReady = !error;
        const isBaileysReady = Boolean(sessionManager);

        if (!isDbReady) {
            return res.status(503).json({ 
                status: 'error', 
                environment: APP_ENV,
                node: APP_NODE,
                database: false,
                baileys: isBaileysReady,
                error: error.message 
            });
        }

        return res.json({ 
            status: 'ready', 
            environment: APP_ENV,
            node: APP_NODE,
            database: true, 
            baileys: isBaileysReady 
        });
    } catch(err) {
        return res.status(503).json({ status: 'error', environment: APP_ENV, error: err.message });
    }
});

// Endpoint de Informação do Sistema (/api/v1/system/info)
app.get('/api/v1/system/info', (req, res) => {
    res.json({
        environment: APP_ENV,
        node: APP_NODE,
        version: APP_VERSION,
        commit: GIT_COMMIT_SHA,
        timestamp: new Date().toISOString()
    });
});

// Endpoint de Diagnóstico Avançado para Admins (/api/v1/admin/diagnostics)
app.get('/api/v1/admin/diagnostics', async (req, res) => {
    try {
        const { error: dbErr } = await supabase.from('tenants').select('id').limit(1);
        const activeSessions = sessionManager ? sessionManager.sessions.size : 0;

        return res.json({
            environment: APP_ENV,
            node: APP_NODE,
            version: APP_VERSION,
            commit: GIT_COMMIT_SHA,
            uptimeSeconds: process.uptime(),
            database: dbErr ? `error: ${dbErr.message}` : 'ok',
            baileys: {
                activeSessionsCount: activeSessions
            },
            timestamp: new Date().toISOString()
        });
    } catch(err) {
        return res.status(500).json({ status: 'error', detail: err.message });
    }
});

// Metadata da Versão do Baileys rodando no servidor
let baileysVersion = '7.0.0-rc14';
let baileysDate = '09/10/2026';
try {
    const bPkgPath = path.join(__dirname, '../../baileys-core/package.json');
    if (fs.existsSync(bPkgPath)) {
        const bPkg = JSON.parse(fs.readFileSync(bPkgPath, 'utf8'));
        if (bPkg.version) {
            baileysVersion = bPkg.version;
        }
    }
} catch (e) {}

const baileysHistory = [
    {
        tag: 'v7.0.0-rc14',
        version: '7.0.0-rc14',
        name: 'v7.0.0-rc14 (Latest)',
        date: '2026-10-09',
        isLatest: true,
        isCurrent: true,
        repoUrl: 'https://github.com/WhiskeySockets/Baileys/releases/tag/v7.0.0-rc14',
        commit: '7e7b075',
        highlights: [
            'ACK Obrigatório em Stanzas <status> de Topo: previne encerramento de WebSocket pela Meta após ~50 minutos (PR #2883)',
            'Orçamento Real de Retry Resend: corrige contagem dupla em acceptRetryIds para respeitar integralmente maxMsgRetryCount (PR #2892)',
            'Preservação de Timestamp de Envio no EventBuffer: impede que recibos de entrega/leitura sobrescrevam messageTimestamp original (PR #2896)',
            'Integridade de Sender-Key em Grupos: grava senderKeyMap apenas para dispositivos que receberam SKDM encriptado com sucesso (PR #2891)',
            'Desbloqueio Crítico da Fila Offline: ack sem NACK para status@broadcast undecryptable, eliminando o congelamento da fila do WhatsApp (PR #2779)',
            'Classificação Realtime Online vs Offline: isOfflineNode trata offline="0" como online, eliminando atrasos e enfileiramento indevido no offlineNodeProcessor (PR #2840)',
            'Prevenção de Dupla Criptografia no Retry Resend: eliminação do erro 479 (smax-invalid) em 1:1 LID retries (PR #2839)',
            'Captura Proativa de TC-Token: extração oportunista do nó tctoken em mensagens recebidas, mitigando erro 463 e delays de handshake (PR #2752)',
            'Compatibilidade Nativa WIN_HYBRID: substitui WIN32 aposentado pela Meta prevenindo erro 428 (Commit 0af2386 / PR #2741)',
            'Versão Estável WhatsApp Web: atualização para 2.3000.1053614044 e fallback resiliente no fetchLatestBaileysVersion (PR #2890)'
        ]
    },
    {
        tag: 'v6.7.24',
        version: '6.7.24',
        name: 'v6.7.24 (2026-07-29)',
        date: '2026-07-29',
        isLatest: false,
        isCurrent: false,
        repoUrl: 'https://github.com/WhiskeySockets/Baileys/releases/tag/v6.7.24',
        commit: 'e062994',
        highlights: [
            'Reverts: Revert "chore(release): v6.7.24 (c7a17f5)"',
            'Estabilização de sinalização de chamadas de voz e vídeo (WaCalls)',
            'Suporte a vCards interativos e múltiplos contatos (ContactMessage)',
            'Tratamento aprimorado de tokens de segurança E2E (tctoken)'
        ]
    },
    {
        tag: 'v7.0.0-rc.12',
        version: '7.0.0-rc.12',
        name: 'v7.0.0-rc.12',
        date: '2026-07-20',
        isLatest: false,
        isCurrent: false,
        repoUrl: 'https://github.com/WhiskeySockets/Baileys',
        commit: 'a12b34c',
        highlights: [
            'feat: Add support for pastParticipants in history sync (#2426)',
            'Novo compilador estático Protobuf (WAProto/GenerateStatics.sh)',
            'Otimização de memória RAM para instâncias multi-tenant'
        ]
    },
    {
        tag: 'v6.7.21',
        version: '6.7.21',
        name: 'v6.7.21',
        date: '2026-07-10',
        isLatest: false,
        isCurrent: false,
        repoUrl: 'https://github.com/WhiskeySockets/Baileys',
        commit: 'f98e721',
        highlights: [
            'Correções de heartbeat e presenciais (composing/recording)',
            'Mitigação de desconexões 408 (QR Code timeout)'
        ]
    }
];

app.get('/debug/healthz', async (req, res) => {
    // Tenta ler o historico de releases para o front (data e hora reais do banco se possível)
    let releaseHistory = [];
    try {
        const { data: dbReleases, error: relErr } = await supabase.from('server_releases')
            .select('*')
            .order('compile_date', { ascending: false })
            .limit(10);
        if (!relErr && Array.isArray(dbReleases)) {
            releaseHistory = dbReleases;
        }
    } catch(err) { /* ignore */ }

    return res.json({ 
        status: 'ok', 
        uptime: process.uptime(),
        engineVersion: ENGINE_VERSION,
        compileDate: COMPILE_DATE,
        changelog: serverChangelog, // Retornando as novidades!
        history: releaseHistory,
        baileysVersion,
        baileysDate,
        baileysHistory
    });
});
app.get('/debug/readyz', async (req, res) => {
    const { error } = await supabase.from('tenants').select('id').limit(1);
    if (error) return res.status(503).json({ status: 'error_db', detail: error.message });
    return res.json({ status: 'ready' });
});

app.get('/debug/metrics', async (req, res) => {
    try {
        const stats = await pidusage(process.pid);
        const memObj = process.memoryUsage();
        return res.json({
            status: 'ok',
            cpuPercent: stats.cpu,
            memoryMB: memObj.rss / 1024 / 1024,
            rssMB: Math.round((memObj.rss / 1024 / 1024) * 100) / 100,
            heapUsedMB: Math.round((memObj.heapUsed / 1024 / 1024) * 100) / 100,
            heapTotalMB: Math.round((memObj.heapTotal / 1024 / 1024) * 100) / 100,
            externalMB: Math.round((memObj.external / 1024 / 1024) * 100) / 100,
            activeSessions: sessionManager?.sessions?.size || 0,
            uptime: process.uptime()
        });
    } catch(err) {
        return res.status(500).json({ status: 'error', detail: err.message });
    }
});

// Endpoint de Auditoria e Rastreamento de Mensagens (/debug/messages-health)
app.get('/debug/messages-health', async (req, res) => {
    try {
        const fiveMinutesAgo = new Date(Date.now() - 5 * 60 * 1000).toISOString();
        const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000).toISOString();

        // 1. Contagem no Outbox
        const [pRes, procRes, fRes, sRes, stuckRes] = await Promise.all([
            supabase.from('wa_outgoing_messages').select('*', { count: 'exact', head: true }).eq('status', 'pending'),
            supabase.from('wa_outgoing_messages').select('*', { count: 'exact', head: true }).eq('status', 'processing'),
            supabase.from('wa_outgoing_messages').select('*', { count: 'exact', head: true }).eq('status', 'failed'),
            supabase.from('wa_outgoing_messages').select('*', { count: 'exact', head: true }).eq('status', 'sent').gte('created_at', oneHourAgo),
            supabase.from('wa_outgoing_messages').select('id, instance_id, chat_jid, attempts, created_at').eq('status', 'processing').lte('created_at', fiveMinutesAgo).limit(10)
        ]);

        // 2. Inbound recente
        const { count: inboundCount } = await supabase
            .from('messages')
            .select('*', { count: 'exact', head: true })
            .eq('direction', 'inbound')
            .gte('timestamp', oneHourAgo);

        const stuckCount = stuckRes.data?.length || 0;

        return res.json({
            status: stuckCount > 0 ? 'warning' : 'healthy',
            outbox: {
                pending: pRes.count || 0,
                processing: procRes.count || 0,
                failed: fRes.count || 0,
                sentLastHour: sRes.count || 0,
                stuckInProcessing: stuckCount,
                stuckSamples: stuckRes.data || []
            },
            inboundLastHour: inboundCount || 0,
            activeSessions: sessionManager?.sessions?.size || 0,
            serverUptimeSecs: Math.round(process.uptime()),
            timestamp: new Date().toISOString()
        });
    } catch (err) {
        return res.status(500).json({ status: 'error', detail: err.message });
    }
});

app.get('/debug/recent-errors', async (req, res) => {
    try {
        const since = req.query.since;
        let newErrors = errorBuffer;
        if (since) {
            const sinceTime = parseInt(since, 10);
            newErrors = errorBuffer.filter(e => new Date(e.timestamp).getTime() > sinceTime);
        }
        return res.json({ success: true, errors: newErrors });
    } catch (err) {
        return res.status(500).json({ success: false, error: err.message });
    }
});

// Setup Swagger UI (/swagger/teste.html)
setupSwagger(app);

// Rota pública não-autenticada de Checkout Pix em 1 Clique (GET /api/v1/pix/public/:code e /v1/pix/public/:code)
app.use('/api/v1/pix', pixPublicRoutes);
app.use('/v1/pix', pixPublicRoutes);

// Rotas públicas formato REST (Evolution API style)
app.use('/', publicRestRoutes);

// Rotas da API Externa de CRM para IAs e Integrações
app.use('/v1/crm', crmApiRoutes);
app.use('/crm', crmApiRoutes);

// Rotas de logs e diagnóstico em tempo real do sistema (SSE e REST para ServerLogsTerminal)
app.use('/api/v1/system/logs', systemLogger);
app.use('/api/logs', systemLogger);

app.use('/api', apiGateway);

// Middleware explícito de captura e auditoria de rotas não encontradas (404 Handler)
app.use((req, res, next) => {
    const originIp = req.headers['x-forwarded-for'] || req.socket?.remoteAddress || req.ip || 'N/A';
    const reqPath = (req.originalUrl || req.path || '').toLowerCase();
    
    // Filtro abrangente de varreduras automatizadas conhecidas ou rotas vazias/raiz residuais
    const isBotScannerProbe = 
        reqPath === '/' ||
        reqPath === '' ||
        reqPath.includes('robots.txt') ||
        reqPath.includes('favicon.ico') ||
        reqPath.includes('feed') ||
        reqPath.includes('wlwmanifest') ||
        reqPath.includes('xmlrpc') ||
        reqPath.includes('wordpress') ||
        reqPath.includes('wp-') ||
        reqPath.includes('wp_') ||
        reqPath.includes('wp') ||
        reqPath.includes('rest_route') ||
        reqPath.includes('phpmyadmin') ||
        reqPath.includes('blog') ||
        reqPath.includes('.env') ||
        reqPath.includes('.git') ||
        reqPath.includes('.php') ||
        reqPath.includes('actuator') ||
        reqPath.includes('solr') ||
        reqPath.includes('autodiscover') ||
        reqPath.includes('aws') ||
        reqPath.includes('config') ||
        reqPath.includes('setup') ||
        reqPath.includes('boaform') ||
        reqPath.includes('shell') ||
        reqPath.includes('cgi-bin') ||
        reqPath.includes('sitemap') ||
        reqPath.includes('.well-known') ||
        reqPath.includes('vendor') ||
        /^\/(20\d\d)\//.test(reqPath);

    if (!isBotScannerProbe) {
        console.log(`[HTTP 404] Rota inexistente: ${req.method} ${req.originalUrl || req.path} | IP: ${originIp}`);
    }

    res.status(404).json({
        error: 'Route not found',
        code: 'ROUTE_NOT_FOUND',
        actionable_hint: reqPath.includes('message') ? 'Confira o endpoint oficial: POST /message/sendText/{ID_DA_INSTANCIA}.' : undefined,
        trace_id: req.traceId || null,
        method: req.method,
        path: req.originalUrl || req.path,
        timestamp: new Date().toISOString()
    });
});

// Middleware global de tratamento de erros (ex: Multer LIMIT_FILE_SIZE, Client Abort, JSON malformado)
app.use((err, req, res, next) => {
    if (err && typeof externalAudit?.handleExternalApiError === 'function') {
        let delegated = true;
        externalAudit.handleExternalApiError(err, req, res, () => {
            delegated = false;
        });
        if (delegated || res.headersSent) {
            return;
        }
    }

    // 1) Erro de tamanho de upload do Multer
    if (err.name === 'MulterError' || err.code === 'LIMIT_FILE_SIZE') {
        const isKnowledge = req.originalUrl && req.originalUrl.includes('/knowledge');
        const limitMB = isKnowledge ? '100MB' : '500MB';
        return res.status(413).json({
            error: `O arquivo enviado é muito grande. O limite máximo permitido para este recurso é de ${limitMB}.`
        });
    }

    // 2) Erro de requisição abortada prematuramente pelo cliente (ex: Multer 'Request aborted' ou raw-body 'request aborted')
    const errMsgLower = String(err?.message || '').toLowerCase();
    if (
        errMsgLower.includes('request aborted') ||
        errMsgLower.includes('aborted') ||
        err?.code === 'ECONNABORTED' ||
        err?.code === 'ECONNRESET' ||
        req.aborted ||
        (err?.status === 400 && errMsgLower.includes('abort'))
    ) {
        console.info(`[Network] Upload/Requisição interrompida pelo cliente (${req.method} ${req.originalUrl || req.path}): ${err.message}`);
        if (!res.headersSent) {
            return res.status(400).json({ error: 'Conexão interrompida pelo cliente antes da conclusão da requisição' });
        }
        return;
    }

    // 3) Erros de limite de tamanho do body-parser (Entity too large)
    if (err.status === 413 || err.type === 'entity.too.large') {
        return res.status(413).json({ error: 'O tamanho da requisição excede o limite máximo permitido.' });
    }

    console.error('Erro interno do servidor:', err);

    if (typeof persistSystemLog === 'function') {
        persistSystemLog({
            type: 'Express Global Error',
            message: err.message || 'Erro interno do servidor',
            level: 'error',
            payload: {
                path: req.originalUrl || req.path,
                method: req.method,
                ip: req.ip,
                query: req.query,
                stack_trace: err.stack
            }
        });
    }

    return res.status(500).json({ error: err.message || 'Erro interno no servidor' });
});

async function runMigrations() {
    console.log("[Migration] Iniciando verificação de migrações DDL...");
    const connectionString = process.env.DATABASE_URL;
    if (!connectionString) {
        console.warn("[Migration] DATABASE_URL não configurada no .env. Ignorando migração.");
        return;
    }

    let client = new pg.Client({
        connectionString,
        ssl: connectionString.includes('supabase') ? { rejectUnauthorized: false } : false
    });

    try {
        try {
            await client.connect();
            console.log("[Migration] Conectado ao banco de dados via pg client.");
        } catch (connErr) {
            if (connErr.message && (connErr.message.includes('ENOTFOUND') || connErr.message.includes('EHOSTUNREACH') || connErr.message.includes('ENETUNREACH') || connErr.message.includes('ETIMEDOUT')) && connectionString.includes('db.')) {
                console.log("[Migration] Tentando fallback para pooler IPv4 do Supabase...");
                try {
                    const match = connectionString.match(/postgres(?:ql)?:\/\/([^:]+):([^@]+)@db\.([a-z0-9]+)\.supabase\.co:5432\/(.+)/);
                    if (match) {
                        const [, user, pass, projectRef, dbName] = match;
                        let connectedPooler = false;
                        for (const poolerHost of ['aws-1-sa-east-1.pooler.supabase.com', 'aws-0-sa-east-1.pooler.supabase.com']) {
                            try {
                                const poolerUrl = `postgresql://${user}.${projectRef}:${pass}@${poolerHost}:6543/${dbName}`;
                                client = new pg.Client({
                                    connectionString: poolerUrl,
                                    ssl: { rejectUnauthorized: false },
                                    connectionTimeoutMillis: 5000
                                });
                                await client.connect();
                                console.log(`[Migration] Conectado com sucesso via Pooler IPv4 (${poolerHost})!`);
                                connectedPooler = true;
                                break;
                            } catch (ePool) {}
                        }
                        if (!connectedPooler) throw connErr;
                    } else {
                        throw connErr;
                    }
                } catch (poolerErr) {
                    console.warn("[Migration] Conexão direta de migração DDL indisponível nesta rede (operações normais seguem 100% ativas via Supabase JS SDK).");
                    return;
                }
            } else {
                console.warn("[Migration] Conexão DDL de migração ignorada:", connErr.message);
                return;
            }
        }

        const migrationSQL = `
          DROP FUNCTION IF EXISTS match_ai_reasoning_adjustments(vector, double precision, integer, uuid);
          DROP FUNCTION IF EXISTS match_ai_reasoning_adjustments(vector, float, int, uuid);
          DROP FUNCTION IF EXISTS match_ai_reasoning_adjustments(vector(384), float, int, uuid);
          ALTER TABLE ai_reasoning_adjustments ADD COLUMN IF NOT EXISTS context_summary text;
          CREATE OR REPLACE FUNCTION match_ai_reasoning_adjustments(
            query_embedding vector(384),
            match_threshold float,
            match_count int,
            p_tenant_id uuid
          )
          RETURNS TABLE (
            id uuid,
            user_query text,
            original_response text,
            corrected_response text,
            context_summary text,
            similarity float
          )
          LANGUAGE plpgsql
          AS $$
          BEGIN
            RETURN QUERY
            SELECT
              ara.id,
              ara.user_query,
              ara.original_response,
              ara.corrected_response,
              ara.context_summary,
              1 - (ara.embedding <=> query_embedding) AS similarity
            FROM ai_reasoning_adjustments ara
            WHERE ara.tenant_id = p_tenant_id
              AND 1 - (ara.embedding <=> query_embedding) > match_threshold
            ORDER BY ara.embedding <=> query_embedding
            LIMIT match_count;
          END;
          $$;

          CREATE TABLE IF NOT EXISTS webhook_triggers (
            id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
            tenant_id uuid NOT NULL,
            name text NOT NULL,
            event_type text NOT NULL,
            action_type text NOT NULL,
            url text NOT NULL,
            headers jsonb DEFAULT '{}'::jsonb,
            body_template text,
            is_active boolean DEFAULT true,
            created_at timestamp with time zone DEFAULT now()
          );

          -- Tabelas do Cardápio (Gastrofood)
          CREATE TABLE IF NOT EXISTS cardapio_grupos (
            id text,
            tenant_id uuid NOT NULL,
            ordem integer DEFAULT 0,
            descricao text NOT NULL,
            ativo boolean DEFAULT true,
            created_at timestamp with time zone DEFAULT now(),
            PRIMARY KEY (tenant_id, id)
          );
          ALTER TABLE cardapio_grupos ENABLE ROW LEVEL SECURITY;
          DROP POLICY IF EXISTS "Permitir tudo em cardapio_grupos" ON cardapio_grupos;
          CREATE POLICY "Permitir tudo em cardapio_grupos" ON cardapio_grupos FOR ALL USING (true) WITH CHECK (true);

          CREATE TABLE IF NOT EXISTS cardapio_produtos (
            id text,
            tenant_id uuid NOT NULL,
            grupo_id text,
            codigo text,
            codigo_pdv text,
            name text NOT NULL,
            description text,
            price numeric(10,2) NOT NULL DEFAULT 0.00,
            image text,
            ativo boolean DEFAULT true,
            tem_passos boolean DEFAULT false,
            created_at timestamp with time zone DEFAULT now(),
            PRIMARY KEY (tenant_id, id),
            FOREIGN KEY (tenant_id, grupo_id) REFERENCES cardapio_grupos(tenant_id, id) ON DELETE CASCADE
          );
          ALTER TABLE cardapio_produtos ADD COLUMN IF NOT EXISTS codigo text;
          ALTER TABLE cardapio_produtos ADD COLUMN IF NOT EXISTS codigo_pdv text;
          ALTER TABLE cardapio_produtos ADD COLUMN IF NOT EXISTS tem_passos boolean DEFAULT false;
          -- Promoções GastroFood (BnProduto.PrecoPromocao): "price" continua sendo o preço BASE (preco_original)
          ALTER TABLE cardapio_produtos ADD COLUMN IF NOT EXISTS preco_original numeric;
          ALTER TABLE cardapio_produtos ADD COLUMN IF NOT EXISTS preco_promocional numeric;
          ALTER TABLE cardapio_produtos ADD COLUMN IF NOT EXISTS promo_sync_at timestamp with time zone;
          ALTER TABLE cardapio_produtos ENABLE ROW LEVEL SECURITY;
          DROP POLICY IF EXISTS "Permitir tudo em cardapio_produtos" ON cardapio_produtos;
          CREATE POLICY "Permitir tudo em cardapio_produtos" ON cardapio_produtos FOR ALL USING (true) WITH CHECK (true);

          CREATE TABLE IF NOT EXISTS cardapio_passos (
            id text,
            tenant_id uuid NOT NULL,
            produto_id text,
            pergunta text NOT NULL,
            sub_titulo text,
            qtd_min integer DEFAULT 0,
            qtd_max integer DEFAULT 1,
            qtd_free integer DEFAULT 0,
            numero_passo integer DEFAULT 1,
            tipo_calc_custom integer DEFAULT 0,
            obrigatorio boolean DEFAULT false,
            passo_adicionais boolean DEFAULT false,
            ordem integer DEFAULT 0,
            ativo boolean DEFAULT true,
            created_at timestamp with time zone DEFAULT now(),
            PRIMARY KEY (tenant_id, id),
            FOREIGN KEY (tenant_id, produto_id) REFERENCES cardapio_produtos(tenant_id, id) ON DELETE CASCADE
          );
          ALTER TABLE cardapio_passos ADD COLUMN IF NOT EXISTS qtd_free integer DEFAULT 0;
          ALTER TABLE cardapio_passos ADD COLUMN IF NOT EXISTS numero_passo integer DEFAULT 1;
          ALTER TABLE cardapio_passos ADD COLUMN IF NOT EXISTS tipo_calc_custom integer DEFAULT 0;
          ALTER TABLE cardapio_passos ADD COLUMN IF NOT EXISTS obrigatorio boolean DEFAULT false;
          ALTER TABLE cardapio_passos ADD COLUMN IF NOT EXISTS passo_adicionais boolean DEFAULT false;
          ALTER TABLE cardapio_passos ENABLE ROW LEVEL SECURITY;
          DROP POLICY IF EXISTS "Permitir tudo em cardapio_passos" ON cardapio_passos;
          CREATE POLICY "Permitir tudo em cardapio_passos" ON cardapio_passos FOR ALL USING (true) WITH CHECK (true);

          CREATE TABLE IF NOT EXISTS cardapio_opcoes (
            id text,
            tenant_id uuid NOT NULL,
            passo_id text,
            produto_opcao_id text,
            codigo text,
            codigo_pdv text,
            descricao text NOT NULL,
            preco numeric(10,2) NOT NULL DEFAULT 0.00,
            imagem text,
            ordem integer DEFAULT 0,
            ativo boolean DEFAULT true,
            created_at timestamp with time zone DEFAULT now(),
            PRIMARY KEY (tenant_id, id),
            FOREIGN KEY (tenant_id, passo_id) REFERENCES cardapio_passos(tenant_id, id) ON DELETE CASCADE
          );
          ALTER TABLE cardapio_opcoes ADD COLUMN IF NOT EXISTS produto_opcao_id text;
          ALTER TABLE cardapio_opcoes ADD COLUMN IF NOT EXISTS codigo text;
          ALTER TABLE cardapio_opcoes ADD COLUMN IF NOT EXISTS codigo_pdv text;
          ALTER TABLE cardapio_opcoes ADD COLUMN IF NOT EXISTS ordem integer DEFAULT 0;
          ALTER TABLE cardapio_opcoes ENABLE ROW LEVEL SECURITY;
          DROP POLICY IF EXISTS "Permitir tudo em cardapio_opcoes" ON cardapio_opcoes;
          CREATE POLICY "Permitir tudo em cardapio_opcoes" ON cardapio_opcoes FOR ALL USING (true) WITH CHECK (true);

          ALTER TABLE bots ADD COLUMN IF NOT EXISTS enabled_endpoints text[] DEFAULT ARRAY['cardapio', 'adicionais', 'cep', 'cliente', 'cadastro', 'pix', 'pedido', 'status'];

          -- Suporte a Respostas Prontas do tipo TUTORIAL
          ALTER TABLE quick_replies ADD COLUMN IF NOT EXISTS type text DEFAULT 'STANDARD';
          ALTER TABLE wa_outgoing_messages ADD COLUMN IF NOT EXISTS response_type text DEFAULT 'STANDARD';
          ALTER TABLE wa_outgoing_messages ADD COLUMN IF NOT EXISTS options jsonb DEFAULT '{}'::jsonb;
          ALTER TABLE wa_outgoing_messages ADD COLUMN IF NOT EXISTS recipient text;

          -- Retrocompatibilidade e Segurança Supabase Advisor
          ALTER TABLE IF EXISTS wa_incoming_messages ADD COLUMN IF NOT EXISTS created_at timestamp with time zone DEFAULT now();
          ALTER TABLE IF EXISTS public.webhook_triggers ENABLE ROW LEVEL SECURITY;
          ALTER TABLE IF EXISTS public.face_auth ENABLE ROW LEVEL SECURITY;
          ALTER TABLE IF EXISTS public.app_versions ENABLE ROW LEVEL SECURITY;
          
          -- Recriação segura de v_checklist_operators sem expor auth.users e com acesso garantido
          DROP VIEW IF EXISTS public.v_checklist_operators CASCADE;
          CREATE OR REPLACE VIEW public.v_checklist_operators AS
          SELECT 
              p.id,
              p.tenant_id,
              p.name,
              p.email,
              p.role,
              p.pin,
              p.cargo_id,
              p.is_active,
              p.created_at,
              c.name as cargo_name
          FROM public.users_profiles p
          LEFT JOIN public.cargos c ON c.id = p.cargo_id;

          GRANT SELECT ON public.v_checklist_operators TO authenticated, anon, service_role;
          ALTER VIEW public.v_checklist_operators SET (security_invoker = false);

          -- =========================================================================
          -- TABELAS DO MÓDULO DE VOUCHERS CORPORATIVOS (Enterprise Multi-Tenant v2)
          -- Políticas RLS e RPCs de segurança são governadas por 20261114_voucher_v2_enterprise.sql
          -- =========================================================================
          CREATE TABLE IF NOT EXISTS public.voucher_empresas_parceiras (
            id text PRIMARY KEY,
            tenant_id uuid NOT NULL,
            razao_social text NOT NULL,
            nome_fantasia text,
            cnpj text,
            contato_nome text,
            contato_whatsapp text,
            email_empresa text,
            login_usuario text,
            login_senha text,
            senha_hash text,
            saldo_global numeric(10,2) DEFAULT 0.00,
            saldo_credito numeric(10,2) DEFAULT 0.00,
            credito_total_concedido numeric(10,2) DEFAULT 0.00,
            credito_inicio timestamp with time zone DEFAULT now(),
            credito_fim timestamp with time zone,
            ativo boolean DEFAULT true,
            limite_vouchers integer DEFAULT 0,
            credito_mensal_ativo boolean NOT NULL DEFAULT false,
            valor_credito_mensal numeric(10,2) NOT NULL DEFAULT 0.00,
            dia_renovacao_mensal integer NOT NULL DEFAULT 1,
            modo_renovacao_mensal text NOT NULL DEFAULT 'RENOVAR_TETO',
            ultima_renovacao_competencia text,
            permitir_compra_creditos boolean NOT NULL DEFAULT true,
            desconto_compra_percent numeric(5,2) NOT NULL DEFAULT 0.00,
            created_at timestamp with time zone DEFAULT now(),
            updated_at timestamp with time zone DEFAULT now()
          );
          ALTER TABLE public.voucher_empresas_parceiras ENABLE ROW LEVEL SECURITY;
          ALTER TABLE public.voucher_empresas_parceiras ADD COLUMN IF NOT EXISTS senha_hash text;
          ALTER TABLE public.voucher_empresas_parceiras ADD COLUMN IF NOT EXISTS credito_mensal_ativo boolean NOT NULL DEFAULT false;
          ALTER TABLE public.voucher_empresas_parceiras ADD COLUMN IF NOT EXISTS valor_credito_mensal numeric(10,2) NOT NULL DEFAULT 0.00;
          ALTER TABLE public.voucher_empresas_parceiras ADD COLUMN IF NOT EXISTS dia_renovacao_mensal integer NOT NULL DEFAULT 1;
          ALTER TABLE public.voucher_empresas_parceiras ADD COLUMN IF NOT EXISTS modo_renovacao_mensal text NOT NULL DEFAULT 'RENOVAR_TETO';
          ALTER TABLE public.voucher_empresas_parceiras ADD COLUMN IF NOT EXISTS ultima_renovacao_competencia text;
          ALTER TABLE public.voucher_empresas_parceiras ADD COLUMN IF NOT EXISTS permitir_compra_creditos boolean NOT NULL DEFAULT true;
          ALTER TABLE public.voucher_empresas_parceiras ADD COLUMN IF NOT EXISTS desconto_compra_percent numeric(5,2) NOT NULL DEFAULT 0.00;
          REVOKE ALL ON public.voucher_empresas_parceiras FROM anon;

          CREATE TABLE IF NOT EXISTS public.voucher_campanhas (
            id text PRIMARY KEY,
            tenant_id uuid NOT NULL,
            empresa_id text,
            empresa_nome text,
            nome text NOT NULL,
            descricao text,
            valor_voucher numeric(10,2) DEFAULT 0.00,
            tipo_desconto text NOT NULL DEFAULT 'VALOR_FIXO',
            valor_desconto numeric(10,2) NOT NULL DEFAULT 0.00,
            quantidade_total integer DEFAULT 0,
            ativo boolean DEFAULT true,
            validade_fim timestamp with time zone,
            horarios_permitidos jsonb NOT NULL DEFAULT '{"dias":[0,1,2,3,4,5,6],"inicio":"00:00","fim":"23:59"}'::jsonb,
            restaurante_instance_id uuid,
            created_at timestamp with time zone DEFAULT now(),
            updated_at timestamp with time zone DEFAULT now()
          );
          ALTER TABLE public.voucher_campanhas ENABLE ROW LEVEL SECURITY;
          ALTER TABLE public.voucher_campanhas ADD COLUMN IF NOT EXISTS empresa_nome text;
          ALTER TABLE public.voucher_campanhas ADD COLUMN IF NOT EXISTS tipo_desconto text NOT NULL DEFAULT 'VALOR_FIXO';
          ALTER TABLE public.voucher_campanhas ADD COLUMN IF NOT EXISTS valor_desconto numeric(10,2) NOT NULL DEFAULT 0.00;
          ALTER TABLE public.voucher_campanhas ADD COLUMN IF NOT EXISTS horarios_permitidos jsonb NOT NULL DEFAULT '{"dias":[0,1,2,3,4,5,6],"inicio":"00:00","fim":"23:59"}'::jsonb;
          ALTER TABLE public.voucher_campanhas ADD COLUMN IF NOT EXISTS restaurante_instance_id uuid;
          ALTER TABLE public.voucher_campanhas ADD COLUMN IF NOT EXISTS updated_at timestamp with time zone DEFAULT now();
          REVOKE ALL ON public.voucher_campanhas FROM anon;

          CREATE TABLE IF NOT EXISTS public.voucher_colaboradores (
            id text PRIMARY KEY,
            tenant_id uuid NOT NULL,
            empresa_id text,
            nome text NOT NULL,
            cpf text,
            whatsapp text,
            email text,
            cargo text,
            departamento text,
            observacoes text,
            ativo boolean DEFAULT true,
            created_at timestamp with time zone DEFAULT now(),
            updated_at timestamp with time zone DEFAULT now()
          );
          ALTER TABLE public.voucher_colaboradores ENABLE ROW LEVEL SECURITY;
          ALTER TABLE public.voucher_colaboradores ADD COLUMN IF NOT EXISTS cargo text;
          ALTER TABLE public.voucher_colaboradores ADD COLUMN IF NOT EXISTS departamento text;
          ALTER TABLE public.voucher_colaboradores ADD COLUMN IF NOT EXISTS observacoes text;
          ALTER TABLE public.voucher_colaboradores ADD COLUMN IF NOT EXISTS updated_at timestamp with time zone DEFAULT now();
          REVOKE ALL ON public.voucher_colaboradores FROM anon;

          CREATE TABLE IF NOT EXISTS public.vouchers (
            id text PRIMARY KEY,
            tenant_id uuid NOT NULL,
            empresa_id text,
            campanha_id text,
            campanha_nome text,
            colaborador_id text,
            public_token text UNIQUE NOT NULL,
            qr_secret text,
            valor numeric(10,2) NOT NULL DEFAULT 0.00,
            status text NOT NULL DEFAULT 'CRIADO',
            beneficiario_nome text,
            beneficiario_whatsapp text,
            empresa_nome text,
            empresa_razao_social text,
            observacoes text,
            validade_fim timestamp with time zone NOT NULL,
            lock_until timestamp with time zone,
            mensagem_envio_status text DEFAULT 'PENDENTE',
            mensagem_envio_erro text,
            mensagem_enviada_em timestamp with time zone,
            data_cancelamento timestamp with time zone,
            data_resgate timestamp with time zone,
            atendente_id text,
            created_at timestamp with time zone DEFAULT now(),
            updated_at timestamp with time zone DEFAULT now()
          );
          ALTER TABLE public.vouchers ENABLE ROW LEVEL SECURITY;
          ALTER TABLE public.vouchers ADD COLUMN IF NOT EXISTS campanha_nome text;
          ALTER TABLE public.vouchers ADD COLUMN IF NOT EXISTS lock_until timestamp with time zone;
          ALTER TABLE public.vouchers ADD COLUMN IF NOT EXISTS mensagem_envio_status text DEFAULT 'PENDENTE';
          ALTER TABLE public.vouchers ADD COLUMN IF NOT EXISTS mensagem_envio_erro text;
          ALTER TABLE public.vouchers ADD COLUMN IF NOT EXISTS mensagem_enviada_em timestamp with time zone;
          ALTER TABLE public.vouchers ADD COLUMN IF NOT EXISTS data_cancelamento timestamp with time zone;
          REVOKE ALL ON public.vouchers FROM anon;

          CREATE TABLE IF NOT EXISTS public.voucher_events (
            id text PRIMARY KEY,
            tenant_id text,
            voucher_id text,
            voucher_token text,
            empresa_id text,
            tipo_operacao text,
            valor numeric(10,2) DEFAULT 0.00,
            beneficiario_nome text,
            empresa_origem text,
            status_anterior text,
            status_novo text,
            data_hora timestamp with time zone DEFAULT now(),
            usuario_responsavel text,
            hash_transacao text,
            motivo text,
            ip text,
            dispositivo text,
            payload jsonb DEFAULT '{}'::jsonb,
            created_at timestamp with time zone DEFAULT now()
          );
          ALTER TABLE public.voucher_events ENABLE ROW LEVEL SECURITY;
          ALTER TABLE public.voucher_events ADD COLUMN IF NOT EXISTS empresa_id text;
          ALTER TABLE public.voucher_events ADD COLUMN IF NOT EXISTS ip text;
          ALTER TABLE public.voucher_events ADD COLUMN IF NOT EXISTS dispositivo text;
          ALTER TABLE public.voucher_events ADD COLUMN IF NOT EXISTS payload jsonb DEFAULT '{}'::jsonb;
          REVOKE ALL ON public.voucher_events FROM anon;

          CREATE TABLE IF NOT EXISTS public.voucher_portal_sessions (
            token_hash text PRIMARY KEY,
            empresa_id text NOT NULL REFERENCES public.voucher_empresas_parceiras(id) ON DELETE CASCADE,
            tenant_id uuid NOT NULL,
            expires_at timestamp with time zone NOT NULL,
            last_seen_at timestamp with time zone DEFAULT now(),
            created_at timestamp with time zone DEFAULT now()
          );
          ALTER TABLE public.voucher_portal_sessions ENABLE ROW LEVEL SECURITY;
          REVOKE ALL ON public.voucher_portal_sessions FROM anon, authenticated;

          CREATE TABLE IF NOT EXISTS public.voucher_credit_orders (
            id text PRIMARY KEY,
            tenant_id uuid NOT NULL,
            empresa_id text NOT NULL REFERENCES public.voucher_empresas_parceiras(id) ON DELETE CASCADE,
            valor_credito numeric(10,2) NOT NULL,
            desconto_percent numeric(5,2) NOT NULL DEFAULT 0.00,
            valor_desconto numeric(10,2) NOT NULL DEFAULT 0.00,
            valor_pago numeric(10,2) NOT NULL,
            forma_pagamento text NOT NULL DEFAULT 'PIX',
            origem text NOT NULL DEFAULT 'PORTAL',
            status text NOT NULL DEFAULT 'PENDENTE',
            solicitado_por text,
            aprovado_por text,
            observacoes text,
            aprovado_em timestamp with time zone,
            created_at timestamp with time zone NOT NULL DEFAULT now(),
            updated_at timestamp with time zone NOT NULL DEFAULT now()
          );
          ALTER TABLE public.voucher_credit_orders ENABLE ROW LEVEL SECURITY;
          REVOKE ALL ON public.voucher_credit_orders FROM anon;

          -- =========================================================================
          -- AJUSTE DE RLS EM CRM_BOARDS E CRM_LEADS (Evita erro 403 no Supabase)
          -- =========================================================================
          ALTER TABLE IF EXISTS public.crm_boards ENABLE ROW LEVEL SECURITY;
          DROP POLICY IF EXISTS "Permitir tudo em crm_boards" ON public.crm_boards;
          CREATE POLICY "Permitir tudo em crm_boards" ON public.crm_boards FOR ALL USING (true) WITH CHECK (true);
          GRANT ALL ON public.crm_boards TO authenticated, anon, service_role;

          ALTER TABLE IF EXISTS public.crm_leads ENABLE ROW LEVEL SECURITY;
          DROP POLICY IF EXISTS "Permitir tudo em crm_leads" ON public.crm_leads;
          CREATE POLICY "Permitir tudo em crm_leads" ON public.crm_leads FOR ALL USING (true) WITH CHECK (true);
          GRANT ALL ON public.crm_leads TO authenticated, anon, service_role;

          -- =========================================================================
          -- ÍNDICES DE ALTA PERFORMANCE PARA OUTBOX, RECONCILIAÇÃO E RECEBIMENTO
          -- =========================================================================
          CREATE INDEX IF NOT EXISTS idx_wa_incoming_messages_received_at
            ON public.wa_incoming_messages (received_at DESC);

          CREATE INDEX IF NOT EXISTS idx_wa_incoming_messages_instance_msg
            ON public.wa_incoming_messages (instance_id, message_id);

          CREATE INDEX IF NOT EXISTS idx_wa_outgoing_messages_status_scheduled
            ON public.wa_outgoing_messages (status, scheduled_at, created_at);

          CREATE INDEX IF NOT EXISTS idx_wa_outgoing_messages_sent_at
            ON public.wa_outgoing_messages (status, sent_at);

          CREATE INDEX IF NOT EXISTS idx_messages_instance_timestamp
            ON public.messages (instance_id, "timestamp" DESC);

          CREATE INDEX IF NOT EXISTS idx_messages_tenant_timestamp
            ON public.messages (tenant_id, "timestamp" DESC);

          CREATE INDEX IF NOT EXISTS idx_messages_direction_timestamp
            ON public.messages (direction, "timestamp" DESC);

          CREATE INDEX IF NOT EXISTS idx_contacts_instance_id
            ON public.contacts (instance_id);

          CREATE INDEX IF NOT EXISTS idx_system_logs_created_at
            ON public.system_logs (created_at DESC);

          CREATE INDEX IF NOT EXISTS idx_system_logs_level_created_at
            ON public.system_logs (level, created_at DESC);

          -- =========================================================================
          -- RAG 2.0: ÍNDICES, DEDUPLICAÇÃO E BUSCA HÍBRIDA SEM AMBIGUIDADE (PGRST203 FIX)
          -- =========================================================================
          ALTER TABLE IF EXISTS public.knowledge_documents ADD COLUMN IF NOT EXISTS content_hash text;

          CREATE INDEX IF NOT EXISTS knowledge_documents_tenant_created_idx
            ON public.knowledge_documents (tenant_id, created_at DESC);

          CREATE INDEX IF NOT EXISTS knowledge_documents_tenant_hash_idx
            ON public.knowledge_documents (tenant_id, content_hash);

          CREATE INDEX IF NOT EXISTS knowledge_chunks_document_id_idx
            ON public.knowledge_chunks (document_id);

          CREATE INDEX IF NOT EXISTS knowledge_chunks_fts_pt_idx
            ON public.knowledge_chunks USING gin (to_tsvector('portuguese', coalesce(content, '')));

          ${buildInboxKnowledgeMigrationSql()}

          ${buildCashErpMigrationSql()}

          ${buildPixPaymentLinksMigrationSql()}

          -- =========================================================================
          -- AUDITORIA DE RELEASES DO MOTOR NODE.JS (server_releases)
          -- =========================================================================
          CREATE TABLE IF NOT EXISTS public.server_releases (
            id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
            version text NOT NULL,
            compile_date timestamp with time zone NOT NULL DEFAULT now(),
            environment text NOT NULL DEFAULT 'production',
            changelog_notes text,
            created_at timestamp with time zone NOT NULL DEFAULT now()
          );
          ALTER TABLE public.server_releases ENABLE ROW LEVEL SECURITY;
          DROP POLICY IF EXISTS "server_releases_read_authenticated" ON public.server_releases;
          CREATE POLICY "server_releases_read_authenticated"
            ON public.server_releases
            FOR SELECT
            TO authenticated
            USING (true);

          -- =========================================================================
          -- REALTIME PUBLICATION: public.tenant_labels (Evita CHANNEL_ERROR no canal auxiliar)
          -- =========================================================================
          DO $$
          BEGIN
            IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime')
               AND EXISTS (
                 SELECT 1 FROM information_schema.tables
                 WHERE table_schema = 'public' AND table_name = 'tenant_labels'
               )
               AND NOT EXISTS (
                 SELECT 1 FROM pg_publication_tables
                 WHERE pubname = 'supabase_realtime'
                   AND schemaname = 'public'
                   AND tablename = 'tenant_labels'
               )
            THEN
              ALTER PUBLICATION supabase_realtime ADD TABLE public.tenant_labels;
            END IF;
          END $$;

          -- =========================================================================
          -- BACKFILL E DEFAULT DE global_api_key ÚNICA POR TENANT EM public.companies
          -- =========================================================================
          ALTER TABLE public.companies ALTER COLUMN global_api_key SET DEFAULT gen_random_uuid()::text;
          UPDATE public.companies
          SET global_api_key = gen_random_uuid()::text
          WHERE (global_api_key IS NULL OR btrim(global_api_key) = '')
            AND id <> '00000000-0000-0000-0000-000000000000';

          -- =========================================================================
          -- SINCRONIZAÇÃO DE INTEGRIDADE FK ENTRE public.companies E public.tenants
          -- =========================================================================
          INSERT INTO public.tenants (id, name, slug)
          SELECT
            c.id,
            COALESCE(NULLIF(trim(c.name), ''), 'Empresa ' || substr(c.id::text, 1, 8)),
            lower(regexp_replace(COALESCE(NULLIF(trim(c.name), ''), 'tenant'), '[^a-zA-Z0-9]+', '-', 'g')) || '-' || substr(c.id::text, 1, 8)
          FROM public.companies c
          WHERE NOT EXISTS (SELECT 1 FROM public.tenants t WHERE t.id = c.id)
          ON CONFLICT (id) DO NOTHING;

          -- =========================================================================
          -- SANEAMENTO IDEMPOTENTE DE chat_tickets ÓRFÃOS ('open' SEM CONVERSA ABERTA) E LEGADOS ('closed' -> 'resolved')
          -- =========================================================================
          UPDATE public.chat_tickets
          SET status = 'resolved', updated_at = now()
          WHERE status = 'closed';

          UPDATE public.chat_tickets ct
          SET
            status = 'resolved',
            closed_at = COALESCE(ct.closed_at, now()),
            updated_at = now()
          WHERE ct.status = 'open'
            AND ct.contact_id IS NOT NULL
            AND EXISTS (
              SELECT 1 FROM public.conversations c_any
              WHERE c_any.tenant_id = ct.tenant_id
                AND c_any.contact_id = ct.contact_id
            )
            AND NOT EXISTS (
              SELECT 1 FROM public.conversations c_open
              WHERE c_open.tenant_id = ct.tenant_id
                AND c_open.contact_id = ct.contact_id
                AND COALESCE(c_open.status, '') <> 'resolved'
            );

          -- =========================================================================
          -- CORREÇÃO RLS DE public.system_logs (system_logs_tenant_isolation)
          -- =========================================================================
          ALTER TABLE IF EXISTS public.system_logs ENABLE ROW LEVEL SECURITY;
          DROP POLICY IF EXISTS "system_logs_tenant_isolation" ON public.system_logs;
          CREATE POLICY "system_logs_tenant_isolation"
            ON public.system_logs
            FOR SELECT
            TO authenticated
            USING (
              lower(coalesce(auth.jwt() ->> 'email', '')) IN ('ronaldo.xpointsolucoes@gmail.com', 'xpointsolucoes@gmail.com')
              OR tenant_id = auth.uid()
              OR company_id = auth.uid()
              OR EXISTS (
                SELECT 1 FROM public.companies c
                WHERE (c.id = system_logs.tenant_id OR c.id = system_logs.company_id)
                  AND (
                    c.id = auth.uid()
                    OR lower(coalesce(c.email, '')) = lower(coalesce(auth.jwt() ->> 'email', ''))
                    OR lower(coalesce(c.settings ->> 'google_email', '')) = lower(coalesce(auth.jwt() ->> 'email', ''))
                    OR EXISTS (
                      SELECT 1
                      FROM jsonb_array_elements_text(
                        CASE
                          WHEN jsonb_typeof(c.settings -> 'allowed_google_emails') = 'array'
                          THEN c.settings -> 'allowed_google_emails'
                          ELSE '[]'::jsonb
                        END
                      ) AS ge(val)
                      WHERE lower(trim(ge.val)) = lower(coalesce(auth.jwt() ->> 'email', ''))
                    )
                  )
              )
              OR EXISTS (
                SELECT 1 FROM public.tenant_users tu
                WHERE (
                  tu.user_id = auth.uid()
                  OR lower(coalesce(tu.email, '')) = lower(coalesce(auth.jwt() ->> 'email', ''))
                  OR lower(coalesce(tu.settings ->> 'google_email', '')) = lower(coalesce(auth.jwt() ->> 'email', ''))
                )
                AND (
                  tu.tenant_id = coalesce(system_logs.tenant_id, system_logs.company_id)
                  OR coalesce(system_logs.tenant_id, system_logs.company_id)::text = ANY(
                    ARRAY(
                      SELECT jsonb_array_elements_text(
                        CASE
                          WHEN jsonb_typeof(to_jsonb(tu.allowed_companies)) = 'array'
                          THEN to_jsonb(tu.allowed_companies)
                          ELSE '[]'::jsonb
                        END
                      )
                    )
                  )
                )
              )
            );
        `;
        // Evita timeout curto do Postgres ao criar índices em tabelas grandes (ex: messages)
        await client.query("SET statement_timeout = '120000'");
        await client.query(migrationSQL);
        await client.query(loadVoucherV3MigrationSql());
        await client.query(loadCustomerProfileMigrationSql());
        await client.query("NOTIFY pgrst, 'reload schema';");
        console.log("[Migration] Migração DDL, RLS, Voucher Core Bancário v3 e Customer Profile 360 executada com sucesso!");
    } catch (err) {
        console.warn("[Migration] Aviso durante migração DDL:", err.message);
    } finally {
        try {
            await client.end();
        } catch(e) {}
    }
}

// Endpoint de Acionamento Manual de Migrações Administrativas
app.post('/api/v1/admin/run-migrations', async (req, res) => {
    try {
        const apiKey = req.headers['x-api-key'] || req.headers['apikey'] || req.headers['authorization'];
        const allowedAdminKeys = [
            process.env.SUPABASE_SERVICE_ROLE_KEY,
            process.env.VITE_EVOLUTION_GLOBAL_API_KEY,
            process.env.INTERNAL_MASTER_API_KEY
        ].filter(Boolean);
        const rawToken = String(apiKey || '').replace(/^Bearer\s+/i, '').trim();
        if (!rawToken || !allowedAdminKeys.includes(rawToken)) {
            return res.status(401).json({ error: 'Chave administrativa inválida' });
        }
        await runMigrations();
        return res.json({ success: true, message: 'Migrações executadas com sucesso!' });
    } catch (err) {
        return res.status(500).json({ success: false, error: err.message });
    }
});

const server = app.listen(PORT, '0.0.0.0', async () => {
    console.log(`[Antigravity V2] Node.js Server online na porta ${PORT}`);
    
    const isLocalDev = process.env.IS_LOCAL_DEV === 'true' || process.env.DISABLE_AUTO_START_SESSIONS === 'true';
    if (isLocalDev) {
        console.log("[Worker Boot] Ambiente de Desenvolvimento Local Detectado (IS_LOCAL_DEV/DISABLE_AUTO_START_SESSIONS = true).");
        console.log("[Worker Boot] Registro de release, auto-start de instâncias e todos os serviços de background/realtime foram SUSPENSOS localmente para evitar conflitos de concorrência com o servidor online do Coolify.");
        return;
    }
    
    try {
        await runMigrations();
    } catch(migErr) {
        console.error("[Migration] Erro não impeditivo ao rodar migrações:", migErr.message);
    }
    
    // Registrar o deploy no banco Supabase (opcional caso server_releases exista)
    try {
        const { error: err1 } = await supabase.from('server_releases').insert([{
            version: ENGINE_VERSION,
            compile_date: COMPILE_DATE,
            environment: process.env.APP_ENV || 'production',
            changelog_notes: JSON.stringify(serverChangelog)
        }]);

        const isMissingTable = err1 && (err1.code === 'PGRST205' || err1.code === '42P01' || String(err1.message || '').includes('schema cache'));
        if (err1 && !isMissingTable && String(err1.message || '').includes('column')) {
            const { error: err2 } = await supabase.from('server_releases').insert([{
                version: ENGINE_VERSION,
                compile_date: COMPILE_DATE,
                environment: process.env.APP_ENV || 'production'
            }]);
            if (!err2) {
                console.log(`[Auditoria] Deploy registrado: ${ENGINE_VERSION} e População Novidades Executada!`);
            }
        } else if (!err1) {
            console.log(`[Auditoria] Deploy registrado: ${ENGINE_VERSION} e População Novidades Executada!`);
        }
    } catch(err) {
        console.warn("[Auditoria] Aviso ao registrar deploy:", err.message);
    }

    try {
        if (process.env.DISABLE_AUTO_START_SESSIONS === 'true') {
            console.log("[Worker Boot] Auto-start de instâncias desabilitado via configuração (DISABLE_AUTO_START_SESSIONS=true).");
        } else {
            const currentNodeId = process.env.WORKER_NODE_ID || 'standalone';
            const isAlphaWorker = currentNodeId.includes('alpha') || (process.env.APP_ENV || '').toLowerCase() === 'alpha';

            if (isAlphaWorker && process.env.AUTO_START_ALPHA_ALL !== 'true') {
                console.log("[Worker Boot/Alpha] Nó de Homologação/Alpha detectado. Auto-start restrito exclusivamente a instâncias de teste homologadas (FoodNext / Ronaldo-Web)...");
                const testInstanceIds = HOMOLOG_ALLOWED_INSTANCES;
                const { data: rawTestLeases } = await supabase
                    .from('whatsapp_instances')
                    .select('id, tenant_id, status, last_error, assigned_node_id, updated_at')
                    .in('id', testInstanceIds)
                    .in('status', ['connected', 'connecting', 'qr_ready', 'reconnecting', 'reconnecting_local', 'disconnected']);

                const testLeases = (rawTestLeases || []).filter(shouldRecoverInstanceOnBoot);

                if (testLeases.length > 0) {
                    for (const instance of testLeases) {
                        const isProdActive = instance.assigned_node_id && 
                            (instance.assigned_node_id === 'production-worker' || instance.assigned_node_id.includes('prod')) &&
                            instance.updated_at && (Date.now() - new Date(instance.updated_at).getTime() < 30000);

                        if (isProdActive) {
                            console.log(`[Worker Boot/Alpha] Instância ${instance.id} já está ativa sob o nó de Produção (${instance.assigned_node_id}). Preservando produção.`);
                            continue;
                        }

                        sessionManager.createSession(instance.tenant_id, instance.id, false).catch(e => {
                            console.warn(`[Worker Boot/Alpha] Aviso ao iniciar socket de teste ${instance.id}: ${e.message}`);
                        });
                        await new Promise(r => setTimeout(r, 1000));
                    }
                }
            } else {
                console.log("[Worker Boot/Produção] Buscando instâncias ativas e recuperáveis para retomada de sockets...");
                const { data: rawActiveLeases } = await supabase
                    .from('whatsapp_instances')
                    .select('id, tenant_id, status, last_error')
                    .in('status', ['connected', 'connecting', 'qr_ready', 'reconnecting', 'reconnecting_local', 'disconnected']);

                const activeLeases = (rawActiveLeases || []).filter(shouldRecoverInstanceOnBoot);
                    
                if (activeLeases.length > 0) {
                    console.log(`[Worker Boot/Produção] Retomando ${activeLeases.length} sockets em produção com throttling sequencial (1500ms)...`);
                    for (const instance of activeLeases) {
                        const isHomolog = HOMOLOG_ALLOWED_INSTANCES.includes(instance.id);
                        if (isHomolog) {
                            console.log(`[Worker Boot/Produção] Instância de homologação ${instance.id} reservada para nó Alpha. Ignorando.`);
                            continue;
                        }
                        const startSessionWithRetry = (attempt = 1) => {
                            // Nunca forçar takeover arbitrário se outro nó tiver heartbeat ativo (< 30s)
                            const forceTakeover = false;
                            sessionManager.createSession(instance.tenant_id, instance.id, forceTakeover).catch(e => {
                                 const isLockError = e.message && (e.message.includes('lock ativo') || e.message.includes('Lock negado') || e.message.includes('Conexão negada') || e.message.includes('ambiente de testes'));
                                 if (isLockError && attempt < 3 && !isHomolog) {
                                     console.log(`[Worker Boot] Instância ${instance.id} sob lease de outro nó ativo. Agendando verificação pacífica (${attempt}/3) em 35s...`);
                                     setTimeout(() => startSessionWithRetry(attempt + 1), 35000);
                                 } else if (isLockError) {
                                     console.log(`[Worker Boot] Instância ${instance.id} permanece sob responsabilidade de outro nó ativo.`);
                                 } else {
                                     console.error(`Falha Auto-Restart (Tentativa ${attempt}): ${instance.id} - ${e.message}`);
                                 }
                            });
                        };
                        startSessionWithRetry();
                        // Throttling sequencial para distribuir carga de CPU, PreKeys e tráfego de rede:
                        await new Promise(r => setTimeout(r, 1500));
                    }
                }
            }
        }
    } catch(err) {
        console.error("Erro no worker boot", err);
    }

    try {
        if (APP_ENV !== 'alpha') {
            console.log("[Worker Boot] Inicializando SnoozeManager...");
            snoozeManager.start();
        }
    } catch(err) {
        console.error("[Worker Boot] Erro ao iniciar SnoozeManager:", err.message);
    }

    try {
        if (APP_ENV !== 'alpha') {
            console.log("[Worker Boot] Inicializando Monitor de Alarmes de Horário Exato (Totem Cozinha PWA)...");
            pushService.startChecklistAlarmScheduler();
        }
    } catch(err) {
        console.error("[Worker Boot] Erro ao iniciar ChecklistAlarmScheduler:", err.message);
    }

    try {
        console.log("[Worker Boot] Inicializando QueueProcessor de Mensagens...");
        queueProcessor.start();
    } catch(err) {
        console.error("[Worker Boot] Erro ao iniciar QueueProcessor:", err.message);
    }

    try {
        if (APP_ENV !== 'alpha') {
            console.log("[Worker Boot] Inicializando Cardapio Background Sync...");
            AutomationWorker.startCardapioBackgroundSync();
        }
    } catch(err) {
        console.error("[Worker Boot] Erro ao iniciar Cardapio Background Sync:", err.message);
    }

    try {
        if (APP_ENV !== 'alpha' && process.env.IS_LOCAL_DEV !== 'true' && process.env.DISABLE_AUTO_START_SESSIONS !== 'true') {
            console.log("[Worker Boot] Inicializando Scheduler Recorrente de Vouchers Corporativos...");
            voucherEngine.startMonthlyRenewalScheduler();
            console.log("[Worker Boot] Inicializando Agendador Automático Semanal do RAG 3.0...");
            weeklyRagSyncScheduler.start();
            const hasActiveSessionLeaseForWorker = async ({ instanceId }) => {
                if (!instanceId) return false;
                if (sessionManager?.sessions?.has(instanceId)) return true;
                try {
                    const { data: instRow } = await supabase
                        .from('whatsapp_instances')
                        .select('status, assigned_node_id')
                        .eq('id', instanceId)
                        .maybeSingle();
                    if (!instRow || instRow.status !== 'connected') return false;
                    return !instRow.assigned_node_id || instRow.assigned_node_id === NODE_ID;
                } catch {
                    return false;
                }
            };
            closingSoonNudgeManager.configure({
                supabase,
                nodeId: NODE_ID,
                isInstanceAllowedForNodeFn: isInstanceAllowedForNode,
                hasActiveSessionLeaseFn: hasActiveSessionLeaseForWorker
            });
            closingSoonNudgeManager.start();
            pixFollowUpManager.configure({
                supabase,
                nodeId: NODE_ID,
                isInstanceAllowedForNodeFn: isInstanceAllowedForNode,
                hasActiveSessionLeaseFn: hasActiveSessionLeaseForWorker
            });
            pixFollowUpManager.start();
            orderConfirmationFollowUpManager.configure({
                supabase,
                nodeId: NODE_ID,
                isInstanceAllowedForNodeFn: isInstanceAllowedForNode,
                hasActiveSessionLeaseFn: hasActiveSessionLeaseForWorker,
                automationWorker: AutomationWorker
            });
            orderConfirmationFollowUpManager.start();
            ticketAutoResolveManager.configure({
                supabase,
                nodeId: NODE_ID,
                isInstanceAllowedForNodeFn: isInstanceAllowedForNode,
                hasActiveSessionLeaseFn: hasActiveSessionLeaseForWorker,
                automationWorker: AutomationWorker
            });
            ticketAutoResolveManager.start();
        }
    } catch(err) {
        console.error("[Worker Boot] Erro ao iniciar Schedulers Recorrentes (Vouchers/RAG/ClosingGuard/TicketAutoResolve):", err.message);
    }

    try {
        if (process.env.ENABLE_WACALLS === 'true') {
            console.log("[Worker Boot] Inicializando WaCalls Background Process...");
            startWaCallsProcess();
        } else {
            console.log("[Worker Boot] Módulo WaCalls (VoIP Go) está ISOLADO/DESATIVADO (ENABLE_WACALLS != true).");
        }
    } catch(err) {
        console.error("[Worker Boot] Erro ao iniciar WaCalls Process:", err.message);
    }

    try {
        if (process.env.ENABLE_WACALLS === 'true') {
            console.log("[Worker Boot] Inicializando WaCalls Background Listener...");
            startWaCallsListener();
        }
    } catch(err) {
        console.error("[Worker Boot] Erro ao iniciar WaCalls Listener:", err.message);
    }

    try {
        console.log("[Worker Boot] Inicializando Realtime Auto-RAG Trainer...");
        const notifiedResolvedConvs = new Set();
        const notifiedAiPausedConvs = new Set();
        let ragChannel = null;
        let ragReconnectTimer = null;

        const setupAutoRagRealtimeChannel = () => {
            if (ragReconnectTimer) {
                clearTimeout(ragReconnectTimer);
                ragReconnectTimer = null;
            }
            if (ragChannel) {
                try { supabase.removeChannel(ragChannel); } catch (e) {}
                ragChannel = null;
            }

            ragChannel = supabase.channel(`backend_conversations_changes_${Date.now()}`)
                .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'conversations' }, async (payload) => {
                    const oldConv = payload.old;
                    const newConv = payload.new;

                    if (newConv && newConv.instance_id && !isInstanceAllowedForNode(newConv.instance_id, newConv.tenant_id)) {
                        return;
                    } else if (newConv && !newConv.instance_id && APP_ENV === 'alpha') {
                        return;
                    }

                    if (newConv && newConv.status === 'resolved') {
                        closingSoonNudgeManager.clearCandidate({ tenantId: newConv.tenant_id, conversationId: newConv.id });
                        orderConfirmationFollowUpManager.clearCandidate({ tenantId: newConv.tenant_id, conversationId: newConv.id, reason: 'conversation_resolved' });
                        if (oldConv && oldConv.status !== 'resolved' && !notifiedResolvedConvs.has(newConv.id)) {
                            notifiedResolvedConvs.add(newConv.id);
                            console.log(`[AutoRagTrainer] Conversa ${newConv.id} marcada como RESOLVIDA. Iniciando auto-aprendizado multimodal (áudios, imagens e texto) para o RAG 2.0.`);
                            autoRagTrainer.trainFromResolvedConversation(newConv.tenant_id, newConv.id).catch(err => {
                                console.error(`[AutoRagTrainer] Erro ao treinar conversa resolvida ${newConv.id}:`, err?.message || err);
                            });

                            (async () => {
                                try {
                                    let phone = '';
                                    if (newConv.contact_id) {
                                        const { data: contact } = await supabase.from('contacts').select('phone').eq('id', newConv.contact_id).single();
                                        if (contact) phone = contact.phone || '';
                                    }
                                    await dispatchWebhookTriggers(newConv.tenant_id, 'ticket_resolved', {
                                        phone,
                                        message: 'Ticket resolved',
                                        conversation_id: newConv.id,
                                        contact_id: newConv.contact_id || ''
                                    });
                                } catch (err) {
                                    console.error('[WebhookTrigger] Erro ao processar webhook ticket_resolved:', err);
                                }
                            })();
                        }
                    } else if (newConv && newConv.status !== 'resolved') {
                        notifiedResolvedConvs.delete(newConv.id);
                    }

                    if (newConv && newConv.ai_paused === true) {
                        closingSoonNudgeManager.clearCandidate({ tenantId: newConv.tenant_id, conversationId: newConv.id });
                        orderConfirmationFollowUpManager.clearCandidate({ tenantId: newConv.tenant_id, conversationId: newConv.id, reason: 'conversation_ai_paused' });
                        if (oldConv && oldConv.ai_paused === false && !notifiedAiPausedConvs.has(newConv.id)) {
                            notifiedAiPausedConvs.add(newConv.id);
                            console.log(`[WebhookTrigger] Conversa ${newConv.id} teve a IA pausada. Iniciando disparo de webhook.`);
                            (async () => {
                                try {
                                    let phone = '';
                                    if (newConv.contact_id) {
                                        const { data: contact } = await supabase.from('contacts').select('phone').eq('id', newConv.contact_id).single();
                                        if (contact) phone = contact.phone || '';
                                    }
                                    await dispatchWebhookTriggers(newConv.tenant_id, 'ai_paused', {
                                        phone,
                                        message: 'AI Paused',
                                        conversation_id: newConv.id,
                                        contact_id: newConv.contact_id || ''
                                    });
                                } catch (err) {
                                    console.error('[WebhookTrigger] Erro ao processar webhook ai_paused:', err);
                                }
                            })();
                        }
                    } else if (newConv && newConv.ai_paused === false) {
                        notifiedAiPausedConvs.delete(newConv.id);
                    }
                })
                .subscribe((status, err) => {
                    if (status === 'SUBSCRIBED') {
                        console.log(`[AutoRagTrainer] Assinatura Realtime de conversas resolvidas ativa: ${status}`);
                    } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
                        console.log(`[AutoRagTrainer] Reconectando assinatura Realtime em background (${status})...`);
                        if (!ragReconnectTimer) {
                            ragReconnectTimer = setTimeout(() => {
                                setupAutoRagRealtimeChannel();
                            }, 15000);
                        }
                    }
                });
        };

        setupAutoRagRealtimeChannel();
    } catch(err) {
        console.error("[Worker Boot] Erro ao assinar realtime conversations:", err.message);
    }
});

// Configuração robusta de timeouts HTTP (prevenindo 'Request aborted' prematuro em uploads grandes e instabilidade de rede)
server.keepAliveTimeout = 65000;
server.headersTimeout = 66000;
server.requestTimeout = 300000; // 5 minutos para streams de mídia/arquivos grandes

// Desligamento gracioso: encerra sockets, libera locks distribuídos e sincroniza chaves Signal
const gracefulShutdown = async (signal) => {
    console.log(`[Antigravity Boot] Recebido sinal ${signal}. Iniciando desligamento gracioso...`);
    try {
        console.log(`[Antigravity Boot] Encerrando sessões ativas e liberando locks para o NODE_ID: ${NODE_ID}`);
        if (sessionManager && typeof sessionManager.closeAllSessions === 'function') {
            await sessionManager.closeAllSessions();
        } else {
            await supabase.from('whatsapp_instances')
                .update({
                    assigned_node_id: null,
                    lease_until: null,
                    updated_at: new Date().toISOString()
                })
                .eq('assigned_node_id', NODE_ID);
        }
            
        const { flushAllPendingWrites } = await import('./session-manager/auth.js');
        await flushAllPendingWrites();
        weeklyRagSyncScheduler.stop();
        closingSoonNudgeManager.stop();
        pixFollowUpManager.stop();
        orderConfirmationFollowUpManager.stop();
        ticketAutoResolveManager.stop();
        const { stopEmbeddingWorker } = await import('./embeddings/pipeline.js');
        await stopEmbeddingWorker();
        console.log(`[Antigravity Boot] Sincronização de chaves e encerramento de sockets concluídos com sucesso.`);
    } catch (err) {
        console.error(`[Antigravity Boot] Erro durante o desligamento gracioso:`, err.message || err);
    }
    process.exit(0);
};

process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));
