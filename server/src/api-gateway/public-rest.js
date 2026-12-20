import express from 'express';
import { supabase as defaultSupabase, resolveTargetJid as defaultResolveTargetJid, resolveAndValidateTargetJid as defaultResolveAndValidateTargetJid, NODE_ID } from '../supabase.js';
import defaultSessionManager, { isInstanceAllowedForNode, isSocketOpen as defaultIsSocketOpen } from '../session-manager/index.js';
import defaultQueueProcessor from '../session-manager/queue-processor.js';
import { buildWhatsAppMessage } from '../session-manager/message-builder.js';
import { createExternalMessageRouting } from './external-message-routing.js';
import { persistSystemLog as defaultPersistSystemLog } from '../system-logger.js';
import {
    buildClientFallbackGuideUrl,
    createExternalApiAudit,
    redactDiagnosticSecrets
} from './external-api-audit.js';
import {
    extractPublicApiKey,
    extractSendTextPayload,
    extractTargetNumber,
    isHealthySocket,
    isSafeExternalMediaUrl,
    isUuidString,
    matchesInstanceIdentifier,
    normalizeAudioUploadMeta,
    normalizeInstanceSlug,
    parseCoordinate
} from './public-rest-helpers.js';
import { getBrPhoneVariants } from '../utils/brPhone.js';
import { BoundedMap } from '../utils/boundedCache.js';
import { syncContactNameIfMissing } from '../automation-worker/contact-name-memory.js';
import multer from 'multer';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import os from 'os';
import ffmpeg from 'fluent-ffmpeg';

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 500 * 1024 * 1024 } }); // 500MB

export function createPublicRestRouter({
    supabase = defaultSupabase,
    sessionManager = defaultSessionManager,
    queueProcessor = defaultQueueProcessor,
    resolveTargetJid = defaultResolveTargetJid,
    resolveAndValidateTargetJid = null,
    nodeId = NODE_ID,
    isInstanceAllowed = isInstanceAllowedForNode,
    alphaUrl = process.env.BAILEYS_ALPHA_API_URL || process.env.ALPHA_API_URL,
    isSocketOpenFn = defaultIsSocketOpen,
    persistSystemLog = defaultPersistSystemLog,
    externalAudit = null
} = {}) {
const router = express.Router();
const routeExternalMessage = createExternalMessageRouting({ nodeId, isInstanceAllowed, alphaUrl });
const audit = externalAudit || createExternalApiAudit({ supabase, sessionManager, persistSystemLog });
const clientReportRateLimit = new BoundedMap(2000);
const resolveExternalTarget = async (sockArg, targetNumber, tenantId) => {
    const validator = resolveAndValidateTargetJid || (resolveTargetJid === defaultResolveTargetJid ? defaultResolveAndValidateTargetJid : null);
    if (typeof validator === 'function') {
        const resTarget = await validator(sockArg, String(targetNumber), tenantId, { onWhatsAppTimeoutMs: 2500 });
        return {
            jid: resTarget?.jid || String(targetNumber),
            exists: resTarget?.exists !== false
        };
    }
    const jid = await resolveTargetJid(sockArg, String(targetNumber), tenantId);
    return { jid, exists: true };
};
const buildUnregisteredTargetPayload = () => ({
    error: 'Este número de telefone não possui conta ativa no WhatsApp.',
    code: 'WHATSAPP_NUMBER_NOT_REGISTERED',
    existsOnWhatsApp: false
});
const queueContactNameSyncFromAutomation = ({ tenantId, instanceId, phone, text, displayName }) => {
    if (!tenantId || !phone || !text || typeof supabase?.from !== 'function') return;
    syncContactNameIfMissing({
        supabase,
        tenantId,
        instanceId,
        phone,
        text,
        blockedNames: displayName ? [displayName] : []
    }).catch(() => {});
};

// Helper de obtenção de socket com retry, auto-reconnect e backoff inteligente
async function getSocketWithRetry(tenantId, instanceId, maxRetries = 1) {
    // 1. Fast-Path: Verifica se o socket já está ativo e autenticado na RAM (latência < 1ms, zero queries no DB)
    const localSession = sessionManager.sessions.get(instanceId);
    const localSock = localSession?.sock;
    const hasCreds = Boolean(localSock?.authState?.creds?.me?.id || localSock?.user?.id);
    if (localSock && isSocketOpenFn(localSock) && hasCreds) {
        return localSock;
    }

    // 2. Verificação de fast-fail no banco de dados e credenciais autenticadas para evitar loops em instâncias desconectadas
    try {
        const [{ data: inst }, hasValidSavedCreds] = await Promise.all([
            supabase
                .from('whatsapp_instances')
                .select('status, last_error, display_name')
                .eq('id', instanceId)
                .maybeSingle(),
            typeof sessionManager.hasValidSavedCredentials === 'function'
                ? sessionManager.hasValidSavedCredentials(instanceId)
                : Promise.resolve(true)
        ]);

        const isDisconnected = !inst ||
            ['offline', 'logged_out', 'blocked_12h', 'disconnected', 'paused', 'close', 'closed', 'qr_ready'].includes(inst.status) ||
            !hasValidSavedCreds;

        if (isDisconnected) {
            const err = new Error(`Instância WhatsApp "${inst?.display_name || instanceId}" está desconectada (${inst?.last_error || 'requer leitura de QR Code / pareamento'}).`);
            err.isDefinitive = true;
            err.instanceStatus = inst?.status || 'disconnected';
            throw err;
        }
    } catch (checkErr) {
        if (checkErr.isDefinitive) throw checkErr;
    }

    // 3. Tentativa única de obtenção com timeout defensivo adequado (4000ms para permitir handshake suave)
    let wakeTimer = null;
    try {
        const wakePromise = sessionManager.getSocketOrWake(tenantId, instanceId, false, true);
        const timeoutPromise = new Promise((_, reject) => {
            wakeTimer = setTimeout(() => reject(new Error('TIMEOUT_SOCKET_WAKE_FASTFAIL')), 4000);
            wakeTimer.unref?.();
        });
        const sock = await Promise.race([wakePromise, timeoutPromise]);
        if (sock && isSocketOpenFn(sock)) return sock;
    } catch (e) {
        console.log(`[API Gateway] getSocketOrWake rápido para ${instanceId}: ${e.message}. Delegando para outbox resiliente.`);
    } finally {
        if (wakeTimer) clearTimeout(wakeTimer);
    }

    return null;
}

const API_FAST_SEND_OPTIONS = {
    isAutomation: true,
    skipDelay: true,
    skipResolveJid: true,
    maxAttempts: 1,
    sendTimeoutMs: 10000
};

// Cache em memória para instâncias resolvidas (TTL 60s, teto 2000 entradas)
const instanceResolutionCache = new BoundedMap(2000);
const INSTANCE_CACHE_TTL_MS = 60000;

function sendDisconnectedResponse(res, req, routeTag, id, displayName, sockErr) {
    console.log(`[API Gateway] [${routeTag}] Fast-Fail 400 (instância inativa/desconectada): ${sockErr.message} | Instância: ${id} ("${displayName}")`);
    return res.status(400).json({
        error: sockErr.message,
        code: 'INSTANCE_DISCONNECTED',
        instance_id: id,
        status: sockErr.instanceStatus,
        actionable_hint: 'Abra o link ReconectaZap da sua instância e leia o QR Code para reconectar o aparelho.',
        reconnect_url: buildClientFallbackGuideUrl(id),
        trace_id: req.traceId || null
    });
}

async function markAutomationSent(instanceId, msgResult) {
    try {
        const { EventProcessor } = await import('../event-processor/index.js');
        if (EventProcessor?.automationMessagesCache && msgResult?.key?.id) {
            EventProcessor.automationMessagesCache.set(`${instanceId}_${msgResult.key.id}`, true);
            setTimeout(() => EventProcessor.automationMessagesCache?.delete(`${instanceId}_${msgResult.key.id}`), 300000).unref?.();
        }
    } catch (e) {}
}

async function resolveInstanceSmart(instanceName, preferredTenantId = null) {
    if (!instanceName || typeof instanceName !== 'string') return null;
    const cleanParam = instanceName.trim();
    const cacheKey = `${preferredTenantId || 'any'}:${cleanParam.toLowerCase()}`;
    
    // 1. Checa cache em memória
    const cached = instanceResolutionCache.get(cacheKey);
    if (cached && (Date.now() - cached.timestamp < INSTANCE_CACHE_TTL_MS)) {
        return cached.data;
    }

    const isUuid = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(cleanParam);
    const selectFields = 'id, tenant_id, display_name, phone_number, status, api_key';
    const applyTenant = (q) => (preferredTenantId ? q.eq('tenant_id', preferredTenantId) : q);

    // 2. Se for UUID, busca direta por id
    if (isUuid) {
        const { data } = await applyTenant(supabase.from('whatsapp_instances').select(selectFields).eq('id', cleanParam)).maybeSingle();
        if (data) {
            instanceResolutionCache.set(cacheKey, { data, timestamp: Date.now() });
            return data;
        }
    }

    // 3. Busca exata por display_name
    let { data } = await applyTenant(supabase.from('whatsapp_instances').select(selectFields).eq('display_name', cleanParam)).maybeSingle();
    if (data) {
        instanceResolutionCache.set(cacheKey, { data, timestamp: Date.now() });
        return data;
    }

    // 4. Busca case-insensitive por display_name (ilike)
    const { data: ilikeMatches } = await applyTenant(supabase.from('whatsapp_instances').select(selectFields).ilike('display_name', cleanParam)).limit(1);
    if (ilikeMatches && ilikeMatches.length > 0) {
        data = ilikeMatches[0];
        instanceResolutionCache.set(cacheKey, { data, timestamp: Date.now() });
        return data;
    }

    // 5. Busca por telefone se cleanParam contiver dígitos de telefone (suporta variações de DDI 55 e 8/9 dígitos em todo Brasil)
    const digitsOnly = cleanParam.replace(/\D/g, '');
    if (digitsOnly.length >= 8) {
        const phoneVariants = getBrPhoneVariants(cleanParam);
        const orFilter = (phoneVariants.length > 0 ? phoneVariants : [digitsOnly, `55${digitsOnly}`])
            .map((v) => `phone_number.eq.${v}`)
            .join(',');
        const { data: phoneMatches } = await applyTenant(supabase.from('whatsapp_instances').select(selectFields))
            .or(orFilter)
            .limit(1);
        if (phoneMatches && phoneMatches.length > 0) {
            data = phoneMatches[0];
            instanceResolutionCache.set(cacheKey, { data, timestamp: Date.now() });
            return data;
        }
    }

    // 6. Resolução por Slug Inteligente (Fuzzy / Normalized Matching)
    const targetSlug = normalizeInstanceSlug(cleanParam);
    if (targetSlug) {
        const { data: allInstances } = await applyTenant(supabase.from('whatsapp_instances').select(selectFields)).limit(1000);
        if (allInstances && allInstances.length > 0) {
            const matched = allInstances.find(inst => normalizeInstanceSlug(inst.display_name) === targetSlug);
            if (matched) {
                console.log(`[API Gateway] [Auth] 🎯 Instância resolvida via matching inteligente de slug: "${cleanParam}" ➔ "${matched.display_name}" (${matched.id})`);
                instanceResolutionCache.set(cacheKey, { data: matched, timestamp: Date.now() });
                return matched;
            }
        }
    }

    return null;
}

// Middleware de autenticação genérica para rotas de instância já existente
const requireApiKey = async (req, res, next) => {
    const apiKey = extractPublicApiKey(req.headers, req.query);
    const originIp = req.headers['x-forwarded-for'] || req.socket?.remoteAddress || req.ip || 'N/A';

    if (!apiKey) {
        console.info(`[API Gateway] [Auth] Falha 401: Header 'apikey' ausente | Rota: ${req.method} ${req.originalUrl} | IP: ${originIp}`);
        return res.status(401).json({
            error: 'ApiKey header is missing.',
            code: 'APIKEY_HEADER_MISSING',
            actionable_hint: 'Envie o cabeçalho "apikey: <SUA_CHAVE>" (ou "Authorization: Bearer <SUA_CHAVE>" caso um proxy corporativo esteja removendo cabeçalhos customizados).',
            trace_id: req.traceId || null
        });
    }

    // Se for rota de criação de instância, identificamos o inquilino por x-tenant-id
    if (req.path === '/instance/create') {
        const tenantId = req.headers['x-tenant-id'];
        if (!tenantId) {
            console.warn(`[API Gateway] [InstanceCreate] ❌ Falha 400: x-tenant-id ausente | IP: ${originIp}`);
            return res.status(400).json({ error: 'x-tenant-id header is required for instance creation.' });
        }

        const { data: comp } = await supabase
            .from('companies')
            .select('global_api_key')
            .eq('id', tenantId)
            .single();

        const globalKey = comp ? comp.global_api_key : process.env.GLOBAL_API_KEY;

        if (globalKey && apiKey !== globalKey) {
            console.info(`[API Gateway] [Auth] Falha 401: Global ApiKey inválida para tenant ${tenantId} | IP: ${originIp}`);
            return res.status(401).json({ error: 'Unauthorized Global ApiKey.' });
        }
        return next();
    }

    const instanceName = req.params.instance || req.params.name || req.body?.instance;
    const apiKeyCacheKey = `apikey:${apiKey}`;
    let keyedInstance = instanceResolutionCache.get(apiKeyCacheKey)?.data || null;
    if (!keyedInstance) {
        const { data: foundByKey } = await supabase
            .from('whatsapp_instances')
            .select('id, tenant_id, display_name, phone_number, status, api_key')
            .eq('api_key', apiKey)
            .maybeSingle();
        if (foundByKey) {
            keyedInstance = foundByKey;
            instanceResolutionCache.set(apiKeyCacheKey, { data: foundByKey, timestamp: Date.now() });
        }
    }

    let data = null;
    if (!instanceName) {
        data = keyedInstance;
        if (!data && String(req.headers['content-type'] || '').startsWith('multipart/form-data') && !req.readableEnded) {
            const { data: company } = await supabase.from('companies')
                .select('id').eq('global_api_key', apiKey).maybeSingle();
            if (company) {
                req.authenticatedGlobalTenant = company.id;
                return next();
            }
            return res.status(401).json({ error: 'Unauthorized ApiKey.' });
        }
    } else if (keyedInstance && matchesInstanceIdentifier(keyedInstance, instanceName)) {
        // Evita colisão quando duas empresas usam o mesmo display_name (ex: "Comercial").
        data = keyedInstance;
    }

    if (!instanceName && !data) {
        console.info(`[API Gateway] [Auth] Falha 400: Nome da instância ausente no path ou body ("instance") | Rota: ${req.method} ${req.originalUrl} | IP: ${originIp}`);
        return res.status(400).json({ error: 'Instance name is missing in URL path or body ("instance").' });
    }

    let globalTenantScope = req.authenticatedGlobalTenant || null;
    if (!data && !keyedInstance && !globalTenantScope) {
        const { data: compByKey } = await supabase.from('companies').select('id').eq('global_api_key', apiKey).maybeSingle();
        if (compByKey?.id) globalTenantScope = compByKey.id;
    }

    data = data || await resolveInstanceSmart(instanceName, globalTenantScope);
    if (!data && globalTenantScope) {
        data = await resolveInstanceSmart(instanceName, null);
    }

    // Se a ApiKey única já identificou exatamente uma instância e o integrador enviou um apelido/slug legado
    // (ex: instância renomeada de "hbipizza" para "hbipizza2") que não colide com nenhuma outra caixa, mantém o envio ativo.
    if (!data && keyedInstance && instanceName && !isUuidString(instanceName)) {
        console.info(`[API Gateway] [Auth] Identificador "${instanceName}" divergiu do nome atual "${keyedInstance.display_name}", mas a ApiKey pertence à instância ${keyedInstance.id}. Mantendo roteamento pela chave autenticada.`);
        data = keyedInstance;
    }

    if (!data) {
        const targetSlug = normalizeInstanceSlug(instanceName);
        console.info(`[API Gateway] [Auth] Falha 404: Instância "${instanceName}" (slug normalizado: "${targetSlug}") não encontrada no banco | Rota: ${req.method} ${req.originalUrl} | IP: ${originIp}`);
        return res.status(404).json({ 
            error: 'Instance not found.', 
            code: 'INSTANCE_NOT_FOUND',
            message: `Instância "${instanceName}" não foi localizada no sistema. Verifique o identificador ou nome cadastrado.`,
            actionable_hint: 'Use exatamente o UUID da instância exibido no painel ReconectaZap ou ConectaZap.',
            trace_id: req.traceId || null
        });
    }

    // Fast-path: se a ApiKey bate diretamente com a api_key da instância, autoriza sem consultar companies
    if (data.api_key && data.api_key === apiKey) {
        req.instanceData = data;
        req.apiKeyMasked = apiKey ? `${apiKey.slice(0, 6)}...${apiKey.slice(-4)}` : 'N/A';
        req.originIp = originIp;
        return next();
    }

    if (req.authenticatedGlobalTenant && data.tenant_id !== req.authenticatedGlobalTenant) {
        console.info(`[API Gateway] [Auth] Falha 401: Global ApiKey de outro tenant para instância ${data.id} ("${instanceName}") | IP: ${originIp}`);
        return res.status(401).json({
            error: 'Unauthorized ApiKey.',
            code: 'UNAUTHORIZED_APIKEY',
            actionable_hint: 'Utilize a Chave de API específica desta instância (exibida no ReconectaZap).',
            trace_id: req.traceId || null
        });
    }

    // Busca a Global Api Key da empresa associada a esta instância específica
    let globalKey = process.env.GLOBAL_API_KEY;
    if (data.tenant_id && data.tenant_id !== '00000000-0000-0000-0000-000000000000') {
        const { data: comp } = await supabase
            .from('companies')
            .select('global_api_key')
            .eq('id', data.tenant_id)
            .maybeSingle();
        if (comp?.global_api_key) {
            globalKey = comp.global_api_key;
        }
    }

    // Autoriza se for a ApiKey da Instância OU a Global Api Key da Empresa
    if (data.api_key !== apiKey && globalKey !== apiKey) {
        console.info(`[API Gateway] [Auth] Falha 401: ApiKey inválida para instância ${data.id} ("${instanceName}") | IP: ${originIp}`);
        return res.status(401).json({
            error: 'Unauthorized ApiKey.',
            code: 'UNAUTHORIZED_APIKEY',
            actionable_hint: 'Confira e copie novamente a Chave de API da instância no ReconectaZap.',
            trace_id: req.traceId || null
        });
    }

    req.instanceData = data;
    req.apiKeyMasked = apiKey ? `${apiKey.slice(0, 6)}...${apiKey.slice(-4)}` : 'N/A';
    req.originIp = originIp;
    next();
};

// Middleware global removido para não inferir em sub-rotas
// router.use(requireApiKey);

/**
 * @swagger
 * /instance/create:
 *   post:
 *     tags: [Instance]
 *     summary: Criar ou Inicializar uma instância WhatsApp
 *     description: Cria uma nova instância atrelada ao tenant ou inicializa uma se usar o mesmo nome.
 *     parameters:
 *       - in: header
 *         name: apikey
 *         required: true
 *         description: Pode ser a "GLOBAL_API_KEY".
 *         schema:
 *           type: string
 *           example: "sk_cd31511433a155678ade719569eaa0ff"
 *       - in: header
 *         name: x-tenant-id
 *         required: true
 *         description: O UUID do Tenant no banco de dados.
 *         schema:
 *           type: string
 *           example: "8b1e427b-2321-4ea7-9d7e-90f7d5cbad21"
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               instanceName:
 *                 type: string
 *                 example: "Teste"
 *     responses:
 *       200:
 *         description: Info da Instância e ApiKey Gerada
 *       400:
 *         description: Parâmetros ou headers faltando
 *       401:
 *         description: ApiKey Inválida
 *       500:
 *         description: Violação de Constraints (ex. x-tenant-id não existe)
 */
router.post('/instance/create', requireApiKey, async (req, res) => {
    try {
        const { instanceName } = req.body;
        const tenantId = req.headers['x-tenant-id'];
        
        if (!instanceName || !tenantId) return res.status(400).json({ error: 'instanceName body and x-tenant-id header required.' });

        // Checar se já existe
        const { data: existing } = await supabase.from('whatsapp_instances')
             .select('*').eq('display_name', instanceName).eq('tenant_id', tenantId).single();
             
        if (existing) {
             // Inicia se não estiver rodando (opcional, só p/ não dar erro de já existe)
             if (existing.status === 'offline') {
                 await supabase.from('whatsapp_instances').update({ status: 'connecting' }).eq('id', existing.id);
                 sessionManager.createSession(tenantId, existing.id, true).catch(console.error);
             }
             return res.json({ instance: existing });
        }

        const apiKey = crypto.randomBytes(32).toString('hex');

        // Cria nova
        const { data: newInstance, error } = await supabase.from('whatsapp_instances').insert({
            tenant_id: tenantId,
            display_name: instanceName,
            status: 'connecting',
            api_key: apiKey
        }).select('*').single();

        if (error) throw error;

        // Tenta bootar
        sessionManager.createSession(tenantId, newInstance.id, true).catch(console.error);

        res.json({
            instance: {
                instanceName: newInstance.display_name,
                instanceId: newInstance.id,
                status: newInstance.status
            },
            hash: {
                apikey: apiKey
            }
        });
    } catch(e) {
        res.status(500).json({ error: e.message });
    }
});

/**
 * @swagger
 * /instance/{name}/qrcode:
 *   get:
 *     tags: [Instance]
 *     summary: Pegar QR Code
 *     parameters:
 *       - in: path
 *         name: name
 *         required: true
 *         schema:
 *           type: string
 *       - in: header
 *         name: apikey
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Base64 do QR Code da instância no estado "connecting/qr_ready".
 */
router.get('/instance/:name/qrcode', requireApiKey, async (req, res) => {
    try {
        const { id, status } = req.instanceData;
        if (status === 'connected') return res.status(400).json({ error: 'Instance already connected.' });

        const { data, error } = await supabase.from('whatsapp_instance_runtime')
            .select('qr_code')
            .eq('instance_id', id)
            .single();

        if (error || !data || !data.qr_code) return res.status(404).json({ error: 'QR Code not available yet. Try again in a few seconds.' });

        return res.json({
            instance: req.params.name,
            qrcode: {
                base64: data.qr_code
            }
        });
    } catch(e) {
        res.status(500).json({ error: e.message });
    }
});

/**
 * @swagger
 * /instance/{name}/status:
 *   get:
 *     tags: [Instance]
 *     summary: Pegar o status da conexão da instância (online, offline, qr_ready)
 *     parameters:
 *       - in: path
 *         name: name
 *         required: true
 *         schema:
 *           type: string
 *       - in: header
 *         name: apikey
 *         required: true
 *         schema:
 *           type: string
 */
router.get(['/instance/:name/status', '/instance/connectionState/:name', '/instance/:name/connectionState'], requireApiKey, async (req, res) => {
    const rawStatus = req.instanceData.status;
    const evoState = rawStatus === 'connected' ? 'open' : (rawStatus === 'connecting' ? 'connecting' : 'close');
    res.json({
        instance: {
            instanceName: req.instanceData.display_name || req.params.name,
            state: evoState,
            status: rawStatus
        },
        state: rawStatus
    });
});

/**
 * @swagger
 * /instance/{name}:
 *   delete:
 *     tags: [Instance]
 *     summary: Excluir a instância (Realiza Logout e remove do DB)
 *     parameters:
 *       - in: path
 *         name: name
 *         required: true
 *         schema:
 *           type: string
 *       - in: header
 *         name: apikey
 *         required: true
 *         schema:
 *           type: string
 */
router.delete('/instance/:name', requireApiKey, async (req, res) => {
    try {
        const { id, tenant_id } = req.instanceData;
        const sock = sessionManager.getSocket(id);
        if (sock) {
            try { await sock.logout(); } catch(e){}
        }
        await supabase.from('whatsapp_instances').delete().eq('id', id);
        sessionManager.sessions.delete(id);
        res.json({ status: 'SUCCESS', message: 'Instance deleted' });
    } catch(e) {
        res.status(500).json({ error: e.message });
    }
});
/**
 * @swagger
 * /message/sendText:
 *   post:
 *     tags: [Message]
 *     summary: Enviar mensagem de texto simples
 *     description: Envia uma mensagem de texto via WhatsApp através da instância autenticada. Compatível com o ecossistema Evolution API.
 *     parameters:
 *       - in: header
 *         name: apikey
 *         required: true
 *         schema:
 *           type: string
 *           example: "sk_cd31511433a155678ade719569eaa0ff"
 *         description: A ApiKey da instância ou a Global ApiKey da Empresa
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - number
 *               - text
 *             properties:
 *               number:
 *                 type: string
 *                 description: O número de destino com DDD e DDI (ex 5511975960999 ou 11975960999)
 *                 example: "5511975960999"
 *               text:
 *                 type: string
 *                 description: A mensagem de texto a ser enviada
 *                 example: "Olá! Esta é uma mensagem de teste enviada diretamente pelo Swagger UI da Antigravity 🚀"
 */
router.post([
    '/message/sendText', 
    '/message/sendText/:instance', 
    '/message/send-text', 
    '/message/send-text/:instance', 
    '/messages/sendText', 
    '/messages/sendText/:instance', 
    '/messages/send-text', 
    '/messages/send-text/:instance', 
    '/message/send', 
    '/message/send/:instance', 
    '/messages/send', 
    '/messages/send/:instance', 
    '/api/messages', 
    '/api/messages/:instance',
    '/api/message/sendText',
    '/api/message/sendText/:instance'
], requireApiKey, routeExternalMessage, async (req, res) => {
    const { number, text } = extractSendTextPayload(req.body);
    if (number && res?.locals) {
        res.locals.externalTargetNumber = String(number).slice(0, 40);
    }
    const { id, tenant_id, display_name } = req.instanceData;
    const originIp = req.originIp || 'N/A';

    console.log(`[API Gateway] [sendText] 📨 Disparo Externo Recebido | Instância: ${id} ("${display_name}") | Destino: ${number} | Caracteres: ${text?.length || 0} | IP: ${originIp}`);

    try {
        if (!number || !text) {
            console.warn(`[API Gateway] [sendText] ❌ Falha 400: 'number' ou 'text' ausentes no body | Instância: ${id} ("${display_name}") | IP: ${originIp}`);
            return res.status(400).json({ error: 'number and text are required in body' });
        }

        let sock;
        try {
            sock = await getSocketWithRetry(tenant_id, id, 3);
        } catch (sockErr) {
            if (sockErr.isDefinitive) {
                return sendDisconnectedResponse(res, req, 'sendText', id, display_name, sockErr);
            }
            throw sockErr;
        }

        const isHealthy = isHealthySocket(sock, isSocketOpenFn);

        if (!isHealthy) {
            const offlineTarget = await resolveExternalTarget(null, number, tenant_id);
            if (!offlineTarget.exists) {
                return res.status(422).json(buildUnregisteredTargetPayload());
            }
            console.log(`[API Gateway] [sendText] 🔄 Socket em reconexão na RAM para ${id} ("${display_name}"). Enfileirando no outbox resiliente (wa_outgoing_messages)...`);
            try {
                const targetJid = offlineTarget.jid;
                const queued = await sessionManager.enqueueMessage(id, {
                    targetJid,
                    type: 'text',
                    content: { text },
                    options: { isAutomation: true, senderType: 'automation', isFallback: true, forceQueue: true, tenantId: tenant_id, rawNumber: String(number) }
                });
                queueContactNameSyncFromAutomation({ tenantId: tenant_id, instanceId: id, phone: number, text, displayName: display_name });
                if (queued?.key?.id) {
                    await markAutomationSent(id, queued);
                    return res.json({
                        key: queued.key,
                        message: queued.message,
                        messageTimestamp: queued.messageTimestamp,
                        status: 'PENDING'
                    });
                }
                return res.status(202).json({
                    message: "Mensagem enfileirada no outbox resiliente com sucesso (socket em reconexão).",
                    code: 'MESSAGE_QUEUED',
                    instance_id: id,
                    status: 'PENDING',
                    queue_id: queued?.id || null
                });
            } catch (qErr) {
                console.error('[API Gateway] [sendText] Falha ao enfileirar no outbox:', qErr.message);
            }

            return res.status(503).json({
                error: 'WhatsApp socket offline or not authenticated for this instance.',
                code: 'WHATSAPP_SOCKET_UNAVAILABLE',
                instance_id: id,
                status: 'offline'
            });
        }
        
        const validatedTarget = await resolveExternalTarget(sock, number, tenant_id);
        if (!validatedTarget.exists) {
            return res.status(422).json(buildUnregisteredTargetPayload());
        }
        const remoteJid = validatedTarget.jid;
        const msgResult = await sock.sendMessage(remoteJid, { text }, API_FAST_SEND_OPTIONS);

        await markAutomationSent(id, msgResult);
        queueContactNameSyncFromAutomation({ tenantId: tenant_id, instanceId: id, phone: number, text, displayName: display_name });

        console.log(`[API Gateway] [sendText] ✅ Sucesso no Envio | Instância: ${id} ("${display_name}") | Destino: ${remoteJid} | MsgID: ${msgResult?.key?.id}`);

        res.json({
            key: msgResult.key,
            message: msgResult.message,
            messageTimestamp: msgResult.messageTimestamp,
            status: "PENDING"
        });
    } catch (e) {
        const errMessage = e?.message || (typeof e === 'string' ? e : (e ? JSON.stringify(e) : 'Erro interno desconhecido ao processar envio'));
        const statusCodeNum = Number(e?.output?.statusCode || e?.statusCode || 0);
        const isConnClosed = errMessage.includes('Connection Closed') || 
            errMessage.includes('Connection Terminated') ||
            errMessage.includes('Connection lost') ||
            errMessage.includes('Stream Errored') ||
            errMessage.includes('stream errored') ||
            errMessage.includes('1006') ||
            errMessage.includes('428') ||
            errMessage.includes('515') ||
            errMessage.includes('408') ||
            errMessage.includes('WebSocket') || 
            errMessage.includes('not open') ||
            errMessage.includes('desconectada') || 
            errMessage.includes('offline') || 
            errMessage.includes('socket indisponível') ||
            errMessage.includes('reading \'id\'') ||
            errMessage.includes('reading "id"') ||
            errMessage.includes('TIMEOUT_BAILEYS_SOCKET_SEND') ||
            errMessage.includes('TIMEOUT_FASTPATH_SEND') ||
            errMessage.includes('timeout') ||
            errMessage.includes('timed out') ||
            errMessage.includes('ETIMEDOUT') ||
            errMessage.includes('ECONNRESET') ||
            [1006, 408, 428, 500, 503, 515].includes(statusCodeNum);

        const isDefinitiveTargetError =
            /WHATSAPP_NUMBER_NOT_REGISTERED|bad[- ]?request|no registered WhatsApp devices/i.test(errMessage) ||
            statusCodeNum === 400 ||
            statusCodeNum === 422;

        if (isDefinitiveTargetError) {
            return res.status(422).json(buildUnregisteredTargetPayload());
        }

        // Sempre que id, number e text existirem, preserva o envio no outbox resiliente em vez de perder a mensagem com erro 500
        if ((isConnClosed || !e?.isDefinitive) && id && number && text) {
            try {
                const targetJid = await resolveTargetJid(null, number, tenant_id);
                console.log(`[API Gateway] [sendText] 🔄 Enfileirando mensagem via outbox resiliente após oscilação de socket (${errMessage.substring(0, 60)}) | Instância: ${id} | Destino: ${targetJid}...`);
                const queued = await sessionManager.enqueueMessage(id, {
                    targetJid,
                    type: 'text',
                    content: { text },
                    options: { isAutomation: true, senderType: 'automation', forceQueue: true, isFallback: true, tenantId: tenant_id }
                });
                queueContactNameSyncFromAutomation({ tenantId: tenant_id, instanceId: id, phone: number, text, displayName: display_name });
                return res.status(202).json({
                    message: "Conexão com WhatsApp oscilou durante o envio. A mensagem foi salva no outbox resiliente e será disparada automaticamente assim que a reconexão for restabelecida.",
                    code: 'MESSAGE_QUEUED_RECONNECTING',
                    instance_id: id,
                    status: 'PENDING',
                    queue_id: queued?.id || null
                });
            } catch (qErr) {
                console.warn('[API Gateway] [sendText] Aviso no fallback primário para outbox:', qErr?.message || qErr);
                // Fallback emergencial direto no banco se o SessionManager falhar
                try {
                    const targetJid = await resolveTargetJid(null, number, tenant_id);
                    const { data: directSaved } = await supabase.from('wa_outgoing_messages').insert({
                        tenant_id: tenant_id,
                        instance_id: id,
                        chat_jid: targetJid,
                        message_type: 'text',
                        body: text,
                        options: { isAutomation: true, senderType: 'automation', isFallback: true },
                        status: 'pending',
                        priority: 2
                    }).select('id').maybeSingle();
                    if (directSaved?.id) {
                        queueProcessor?.trigger?.(tenant_id, id);
                        return res.status(202).json({
                            message: "Conexão com WhatsApp oscilou. Mensagem preservada com sucesso no outbox resiliente.",
                            code: 'MESSAGE_QUEUED_RECONNECTING',
                            instance_id: id,
                            status: 'PENDING',
                            queue_id: directSaved.id
                        });
                    }
                } catch (dbErr) {
                    console.error('[API Gateway] [sendText] Falha no fallback emergencial direto no banco:', dbErr.message);
                }
            }
        }

        const statusCode = isConnClosed ? 503 : 500;
        console.error(`[API Gateway] [sendText] ❌ Falha ${statusCode} ao Enviar Mensagem: ${errMessage} | Instância: ${id} ("${display_name}") | Destino: ${number}`);
        res.status(statusCode).json({
            error: errMessage,
            code: isConnClosed ? 'WHATSAPP_SOCKET_UNAVAILABLE' : 'INTERNAL_SERVER_ERROR',
            instance_id: id,
            status: isConnClosed ? 'offline_or_reconnecting' : 'error'
        });
    }
});

/**
 * @swagger
 * /message/sendMedia:
 *   post:
 *     tags: [Message]
 *     summary: Enviar mídia por arquivo (Multipart)
 *     description: Aceita document, audio, video ou image. Converte áudios .webm para .ogg compatível com celular e hospeda no Supabase antes de disparar.
 *     parameters:
 *       - in: header
 *         name: apikey
 *         required: true
 *         schema:
 *           type: string
 *           example: "sk_cd31511433a155678ade719569eaa0ff"
 *     requestBody:
 *       required: true
 *       content:
 *         multipart/form-data:
 *           schema:
 *             type: object
 *             properties:
 *               number:
 *                 type: string
 *                 example: "5511975960999"
 *               mediatype:
 *                 type: string
 *                 description: audio, video, image, document
 *                 example: "image"
 *               instance:
 *                 type: string
 *                 example: "Teste"
 *               file:
 *                 type: string
 *                 format: binary
 *     responses:
 *       200:
 *         description: Mídia enviada e hospedada com sucesso. Retorna URL Supabase.
 *       400:
 *         description: Arquivo ou Socket faltando/offline.
 *       401:
 *         description: Autenticação inválida.
 *       500:
 *         description: Erros de armazenamento ou ffmpeg.
 */
const handleMediaUpload = (req, res, next) => {
    if (!String(req.headers['content-type'] || '').startsWith('multipart/form-data')) {
        return next();
    }
    upload.fields([{ name: 'file', maxCount: 1 }, { name: 'media', maxCount: 1 }])(req, res, (err) => {
        if (err) {
            return res.status(400).json({ error: err.message || 'Failed to parse multipart media upload' });
        }
        req.file = req.file || req.files?.file?.[0] || req.files?.media?.[0] || null;
        next();
    });
};

async function enqueueMediaOutbox(tenantId, instanceId, remoteJid, { mediatype, caption, mediaUrl, mimetype, fileName, ptt }) {
    const { data: queuedMedia, error } = await supabase.from('wa_outgoing_messages').insert({
        tenant_id: tenantId,
        instance_id: instanceId,
        chat_jid: remoteJid,
        message_type: 'media',
        body: caption || '',
        media_url: mediaUrl,
        options: {
            isAutomation: true,
            senderType: 'automation',
            isFallback: true,
            messageType: mediatype,
            mimetype,
            fileName,
            ptt: Boolean(ptt),
            responseType: 'STANDARD'
        },
        status: 'pending',
        priority: 2
    }).select('id').maybeSingle();
    if (error) {
        console.error('[API Gateway] [sendMedia] Erro ao enfileirar mídia no outbox:', error.message);
    }
    if (queuedMedia?.id) {
        queueProcessor?.trigger?.(tenantId, instanceId);
    }
    return queuedMedia;
}

async function handleSendMedia(req, res, forcedMediatype = null) {
    const number = extractTargetNumber(req.body);
    if (number && res?.locals) {
        res.locals.externalTargetNumber = String(number).slice(0, 40);
    }
    const mediatype = forcedMediatype || req.body?.mediatype;
    const rawMediaUrl = req.body?.media || req.body?.mediaUrl || req.body?.url || req.body?.audio;
    const instance = req.params.instance || req.body?.instance || req.instanceData?.display_name || req.instanceData?.id;
    const { id, tenant_id, display_name } = req.instanceData;
    const file = req.file;
    const originIp = req.originIp || 'N/A';

    console.log(`[API Gateway] [sendMedia] 📨 Disparo de Mídia Recebido | Instância: ${id} ("${display_name}") | Tipo: ${mediatype} | Destino: ${number} | Arquivo: ${file?.originalname || rawMediaUrl || 'N/A'} | IP: ${originIp}`);

    try {
        if ((!file && !rawMediaUrl) || !number || !mediatype || !instance) {
            console.warn(`[API Gateway] [sendMedia] ❌ Falha 400: Parâmetros obrigatórios ausentes | Instância: ${id} ("${display_name}") | IP: ${originIp}`);
            return res.status(400).json({ error: 'Missing file or media URL, number, mediatype or instance' });
        }

        if (!['image', 'video', 'audio', 'document'].includes(mediatype)) {
            return res.status(400).json({ error: `Unsupported mediatype: ${mediatype}` });
        }

        let validatedExternalUrl = null;
        if (!file && rawMediaUrl) {
            const urlCheck = isSafeExternalMediaUrl(rawMediaUrl);
            if (!urlCheck.ok) {
                return res.status(400).json({ error: urlCheck.reason, code: 'INVALID_MEDIA_URL' });
            }
            validatedExternalUrl = urlCheck.url;
        }

        let sock;
        try {
            sock = await getSocketWithRetry(tenant_id, id, 3);
        } catch (sockErr) {
            if (sockErr.isDefinitive) {
                return sendDisconnectedResponse(res, req, 'sendMedia', id, display_name, sockErr);
            }
            throw sockErr;
        }

        const isPtt = req.body?.ptt === true || req.body?.ptt === 'true' || mediatype === 'audio';
        const caption = req.body?.caption || '';
        const timestamp = Date.now();
        let mediaUrl = validatedExternalUrl;
        let finalMeta = {
            ext: '',
            fileName: req.body?.fileName || (mediatype === 'audio' ? 'audio.ogg' : 'document'),
            mimetype: req.body?.mimetype || null
        };
        let messagePayload = {};

        if (file) {
            let convertedToOgg = false;
            if (mediatype === 'audio' && (file.mimetype?.includes('webm') || file.originalname?.endsWith('.webm'))) {
                try {
                    const tempInput = path.join(os.tmpdir(), `in_${timestamp}.webm`);
                    const tempOutput = path.join(os.tmpdir(), `out_${timestamp}.ogg`);
                    fs.writeFileSync(tempInput, file.buffer);

                    await new Promise((resolve, reject) => {
                        ffmpeg(tempInput)
                            .audioCodec('libopus')
                            .audioChannels(1)
                            .audioFrequency(16000)
                            .outputOptions([
                                '-avoid_negative_ts make_zero',
                                '-map_metadata -1',
                                '-b:a 24k',
                                '-vbr on',
                                '-compression_level 10',
                                '-application voip'
                            ])
                            .format('ogg')
                            .on('end', resolve)
                            .on('error', reject)
                            .save(tempOutput);
                    });

                    file.buffer = fs.readFileSync(tempOutput);
                    convertedToOgg = true;
                    fs.unlinkSync(tempInput);
                    fs.unlinkSync(tempOutput);
                } catch (e) {
                    console.error('[API Gateway] Erro na conversão de audio ffmpeg:', e);
                }
            }

            finalMeta = normalizeAudioUploadMeta(file, mediatype, convertedToOgg);
            const storageKey = `${tenant_id}/${id}/${timestamp}_${crypto.randomBytes(4).toString('hex')}.${finalMeta.ext}`;

            const { error: uploadError } = await supabase.storage
                .from('chat_media')
                .upload(storageKey, file.buffer, {
                    contentType: finalMeta.mimetype,
                    upsert: true
                });

            if (uploadError) {
                console.error('[API Gateway] Erro no upload Supabase Storage:', uploadError);
                return res.status(500).json({ error: 'Failed to upload media to storage', details: uploadError.message });
            }

            const { data: publicUrlData } = supabase.storage.from('chat_media').getPublicUrl(storageKey);
            mediaUrl = publicUrlData.publicUrl;

            if (mediatype === 'image') {
                messagePayload = { image: file.buffer, caption };
            } else if (mediatype === 'video') {
                messagePayload = { video: file.buffer, caption };
            } else if (mediatype === 'audio') {
                messagePayload = { audio: file.buffer, mimetype: 'audio/ogg; codecs=opus', ptt: isPtt };
            } else {
                messagePayload = {
                    document: file.buffer,
                    mimetype: finalMeta.mimetype || 'application/octet-stream',
                    fileName: finalMeta.fileName || 'document',
                    caption
                };
            }
        } else {
            messagePayload = buildWhatsAppMessage({
                messageType: mediatype,
                mediaUrl,
                caption,
                mimetype: finalMeta.mimetype,
                fileName: finalMeta.fileName,
                ptt: isPtt
            });
        }

        const isHealthy = isHealthySocket(sock, isSocketOpenFn);
        const validatedMediaTarget = await resolveExternalTarget(isHealthy ? sock : null, number, tenant_id);
        if (!validatedMediaTarget.exists) {
            return res.status(422).json(buildUnregisteredTargetPayload());
        }
        const remoteJid = validatedMediaTarget.jid;

        if (!isHealthy) {
            console.log(`[API Gateway] [sendMedia] 🔄 Socket em reconexão na RAM para ${id} ("${display_name}"). Enfileirando mídia no outbox resiliente...`);
            const queuedMedia = await enqueueMediaOutbox(tenant_id, id, remoteJid, {
                mediatype,
                caption,
                mediaUrl,
                mimetype: finalMeta.mimetype,
                fileName: finalMeta.fileName,
                ptt: isPtt
            });
            if (queuedMedia?.id) {
                return res.status(202).json({
                    message: 'Mídia preservada com sucesso no outbox resiliente (socket em reconexão).',
                    code: 'MEDIA_QUEUED_RECONNECTING',
                    instance_id: id,
                    mediaUrl,
                    status: 'PENDING',
                    queue_id: queuedMedia.id
                });
            }
            return res.status(503).json({
                error: 'WhatsApp socket offline or not authenticated for this instance.',
                code: 'WHATSAPP_SOCKET_UNAVAILABLE',
                instance_id: id,
                status: 'offline'
            });
        }

        let msgResult;
        try {
            msgResult = await sock.sendMessage(remoteJid, messagePayload, { ...API_FAST_SEND_OPTIONS, sendTimeoutMs: 12000 });
        } catch (sendErr) {
            console.warn(`[API Gateway] [sendMedia] Aviso na 1ª tentativa (${sendErr.message}). Retentando com socket renovado...`);
            const retrySock = await getSocketWithRetry(tenant_id, id, 2);
            if (isHealthySocket(retrySock, isSocketOpenFn)) {
                try {
                    msgResult = await retrySock.sendMessage(remoteJid, messagePayload, { ...API_FAST_SEND_OPTIONS, sendTimeoutMs: 8000 });
                } catch (retryErr) {
                    console.warn(`[API Gateway] [sendMedia] 🔄 Enfileirando mídia no Outbox Resiliente após oscilação (${retryErr.message})...`);
                    const queuedMedia = await enqueueMediaOutbox(tenant_id, id, remoteJid, {
                        mediatype,
                        caption,
                        mediaUrl,
                        mimetype: finalMeta.mimetype,
                        fileName: finalMeta.fileName,
                        ptt: isPtt
                    });
                    if (queuedMedia?.id) {
                        return res.status(202).json({
                            message: 'Conexão oscilou durante o envio da mídia. Preservada no outbox resiliente.',
                            code: 'MEDIA_QUEUED_RECONNECTING',
                            instance_id: id,
                            mediaUrl,
                            status: 'PENDING',
                            queue_id: queuedMedia.id
                        });
                    }
                    throw retryErr;
                }
            } else {
                const queuedMedia = await enqueueMediaOutbox(tenant_id, id, remoteJid, {
                    mediatype,
                    caption,
                    mediaUrl,
                    mimetype: finalMeta.mimetype,
                    fileName: finalMeta.fileName,
                    ptt: isPtt
                });
                if (queuedMedia?.id) {
                    return res.status(202).json({
                        message: 'Conexão oscilou durante o envio da mídia. Preservada no outbox resiliente.',
                        code: 'MEDIA_QUEUED_RECONNECTING',
                        instance_id: id,
                        mediaUrl,
                        status: 'PENDING',
                        queue_id: queuedMedia.id
                    });
                }
                throw sendErr;
            }
        }

        await markAutomationSent(id, msgResult);

        console.log(`[API Gateway] [sendMedia] ✅ Sucesso no Envio | Instância: ${id} ("${display_name}") | Destino: ${remoteJid} | MsgID: ${msgResult?.key?.id} | URL: ${mediaUrl}`);

        res.json({
            key: msgResult.key,
            message: msgResult.message,
            messageTimestamp: msgResult.messageTimestamp,
            mediaUrl,
            status: 'PENDING'
        });
    } catch (e) {
        console.error(`[API Gateway] [sendMedia] ❌ Exceção 500: ${e.message} | Instância: ${id} ("${display_name}") | Destino: ${number}`);
        res.status(500).json({ error: e.message });
    }
}

router.post([
    '/message/sendMedia',
    '/message/sendMedia/:instance',
    '/messages/sendMedia',
    '/messages/sendMedia/:instance',
    '/api/message/sendMedia',
    '/api/message/sendMedia/:instance'
], requireApiKey, routeExternalMessage, handleMediaUpload, requireApiKey, routeExternalMessage, (req, res) => {
    return handleSendMedia(req, res, null);
});

router.post([
    '/message/sendWhatsAppAudio',
    '/message/sendWhatsAppAudio/:instance'
], requireApiKey, routeExternalMessage, handleMediaUpload, requireApiKey, routeExternalMessage, (req, res) => {
    return handleSendMedia(req, res, 'audio');
});

/**
 * @swagger
 * /message/sendLocation:
 *   post:
 *     tags: [Message]
 *     summary: Enviar Localização (Coordenadas)
 *     parameters:
 *       - in: header
 *         name: apikey
 *         required: true
 *         schema:
 *           type: string
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               number:
 *                 type: string
 *               instance:
 *                 type: string
 *               latitude:
 *                 type: number
 *               longitude:
 *                 type: number
 *               name:
 *                 type: string
 *               address:
 *                 type: string
 *     responses:
 *       200:
 *         description: Localização enviada com sucesso
 *  */
router.post(['/message/sendLocation', '/message/sendLocation/:instance'], requireApiKey, routeExternalMessage, async (req, res) => {
    const number = extractTargetNumber(req.body);
    if (number && res?.locals) {
        res.locals.externalTargetNumber = String(number).slice(0, 40);
    }
    const latitude = parseCoordinate(req.body?.latitude);
    const longitude = parseCoordinate(req.body?.longitude);
    const { name, address } = req.body;
    const { id, tenant_id, display_name } = req.instanceData;
    const originIp = req.originIp || 'N/A';

    console.log(`[API Gateway] [sendLocation] 📨 Disparo de Localização Recebido | Instância: ${id} ("${display_name}") | Destino: ${number} | IP: ${originIp}`);

    try {
        if (!number || latitude === null || longitude === null) {
            console.warn(`[API Gateway] [sendLocation] ❌ Falha 400: Parâmetros obrigatórios ausentes | Instância: ${id}`);
            return res.status(400).json({ error: 'number, latitude and longitude required' });
        }

        let sock;
        try {
            sock = await getSocketWithRetry(tenant_id, id, 3);
        } catch (sockErr) {
            if (sockErr.isDefinitive) {
                return sendDisconnectedResponse(res, req, 'sendLocation', id, display_name, sockErr);
            }
            throw sockErr;
        }

        if (!isHealthySocket(sock, isSocketOpenFn)) {
            console.error(`[API Gateway] [sendLocation] ❌ Falha 503: Socket Offline/Reconectando na RAM | Instância: ${id} ("${display_name}") | Destino: ${number}`);
            return res.status(503).json({
                error: 'WhatsApp socket offline or reconnecting for this instance.',
                code: 'WHATSAPP_SOCKET_UNAVAILABLE',
                instance_id: id,
                status: 'reconnecting'
            });
        }

        const validatedLocTarget = await resolveExternalTarget(sock, number, tenant_id);
        if (!validatedLocTarget.exists) {
            return res.status(422).json(buildUnregisteredTargetPayload());
        }
        const remoteJid = validatedLocTarget.jid;
        const msgResult = await sock.sendMessage(remoteJid, {
            location: { degreesLatitude: latitude, degreesLongitude: longitude, name, address }
        }, API_FAST_SEND_OPTIONS);

        await markAutomationSent(id, msgResult);

        console.log(`[API Gateway] [sendLocation] ✅ Sucesso no Envio | Instância: ${id} | Destino: ${remoteJid} | MsgID: ${msgResult?.key?.id}`);

        res.json({ key: msgResult.key, status: "PENDING" });
    } catch (e) {
        console.error(`[API Gateway] [sendLocation] ❌ Exceção 500: ${e.message} | Instância: ${id} | Destino: ${number}`);
        res.status(500).json({ error: e.message });
    }
});

/**
 * @swagger
 * /message/sendContact:
 *   post:
 *     tags: [Message]
 *     summary: Enviar Contato (vCard)
 *     parameters:
 *       - in: header
 *         name: apikey
 *         required: true
 *         schema:
 *           type: string
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               number:
 *                 type: string
 *               instance:
 *                 type: string
 *               contactName:
 *                 type: string
 *               contactNumber:
 *                 type: string
 *     responses:
 *       200:
 *         description: Contato enviado com sucesso
 *  */
router.post(['/message/sendContact', '/message/sendContact/:instance'], requireApiKey, routeExternalMessage, async (req, res) => {
    const number = extractTargetNumber(req.body);
    if (number && res?.locals) {
        res.locals.externalTargetNumber = String(number).slice(0, 40);
    }
    const { contactName, contactNumber } = req.body;
    const { id, tenant_id, display_name } = req.instanceData;
    const originIp = req.originIp || 'N/A';

    console.log(`[API Gateway] [sendContact] 📨 Disparo de Contato Recebido | Instância: ${id} ("${display_name}") | Destino: ${number} | Contato: ${contactName} (${contactNumber}) | IP: ${originIp}`);

    try {
        if (!number || !contactName || !contactNumber) {
            console.warn(`[API Gateway] [sendContact] ❌ Falha 400: Parâmetros ausentes | Instância: ${id}`);
            return res.status(400).json({ error: 'number, contactName and contactNumber required' });
        }

        let sock;
        try {
            sock = await getSocketWithRetry(tenant_id, id, 3);
        } catch (sockErr) {
            if (sockErr.isDefinitive) {
                return sendDisconnectedResponse(res, req, 'sendContact', id, display_name, sockErr);
            }
            throw sockErr;
        }

        if (!isHealthySocket(sock, isSocketOpenFn)) {
            console.error(`[API Gateway] [sendContact] ❌ Falha 503: Socket Offline/Reconectando na RAM | Instância: ${id} ("${display_name}") | Destino: ${number}`);
            return res.status(503).json({
                error: 'WhatsApp socket offline or reconnecting for this instance.',
                code: 'WHATSAPP_SOCKET_UNAVAILABLE',
                instance_id: id,
                status: 'reconnecting'
            });
        }

        const validatedContactTarget = await resolveExternalTarget(sock, number, tenant_id);
        if (!validatedContactTarget.exists) {
            return res.status(422).json(buildUnregisteredTargetPayload());
        }
        const remoteJid = validatedContactTarget.jid;
        
        // Formatar o vCard no padrão WhatsApp
        const formattedNumber = String(contactNumber).replace(/\D/g, '');
        const vcard = `BEGIN:VCARD\nVERSION:3.0\nFN:${contactName}\nTEL;type=CELL;type=VOICE;waid=${formattedNumber}:+${formattedNumber}\nEND:VCARD`;
        
        const msgResult = await sock.sendMessage(remoteJid, {
            contacts: {
                displayName: contactName,
                contacts: [{ vcard }]
            }
        }, API_FAST_SEND_OPTIONS);

        await markAutomationSent(id, msgResult);

        console.log(`[API Gateway] [sendContact] ✅ Sucesso no Envio | Instância: ${id} | Destino: ${remoteJid} | MsgID: ${msgResult?.key?.id}`);

        res.json({ key: msgResult.key, status: "PENDING" });
    } catch (e) {
        console.error(`[API Gateway] [sendContact] ❌ Exceção 500: ${e.message} | Instância: ${id} | Destino: ${number}`);
        res.status(500).json({ error: e.message });
    }
});

/**
 * @swagger
 * /message/sendReaction:
 *   post:
 *     tags: [Message]
 *     summary: Reagir a uma mensagem
 *     parameters:
 *       - in: header
 *         name: apikey
 *         required: true
 *         schema:
 *           type: string
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               number:
 *                 type: string
 *               instance:
 *                 type: string
 *               messageId:
 *                 type: string
 *                 description: O ID da mensagem que será reagida
 *               reaction:
 *                 type: string
 *                 description: O emoji da reação
 *                 example: "❤️"
 *               fromMe:
 *                 type: boolean
 *                 description: Informe "true" se a mensagem original foi enviada pela sua própria instância (você). Padrão é false (recebida do contato).
 *     responses:
 *       200:
 *         description: Reação enviada com sucesso
 *  */
router.post(['/message/sendReaction', '/message/sendReaction/:instance'], requireApiKey, routeExternalMessage, async (req, res) => {
    const number = extractTargetNumber(req.body);
    if (number && res?.locals) {
        res.locals.externalTargetNumber = String(number).slice(0, 40);
    }
    const { messageId, reaction, fromMe = false } = req.body;
    const { id, tenant_id, display_name } = req.instanceData;
    const originIp = req.originIp || 'N/A';

    console.log(`[API Gateway] [sendReaction] 📨 Disparo de Reação Recebido | Instância: ${id} ("${display_name}") | Emoji: ${reaction} | Destino: ${number} | IP: ${originIp}`);

    try {
        if (!number || !messageId || !reaction) {
            console.warn(`[API Gateway] [sendReaction] ❌ Falha 400: Parâmetros ausentes | Instância: ${id}`);
            return res.status(400).json({ error: 'number, messageId and reaction required' });
        }

        let sock;
        try {
            sock = await getSocketWithRetry(tenant_id, id, 3);
        } catch (sockErr) {
            if (sockErr.isDefinitive) {
                return sendDisconnectedResponse(res, req, 'sendReaction', id, display_name, sockErr);
            }
            throw sockErr;
        }

        if (!isHealthySocket(sock, isSocketOpenFn)) {
            console.error(`[API Gateway] [sendReaction] ❌ Falha 503: Socket Offline/Reconectando na RAM | Instância: ${id} ("${display_name}") | Destino: ${number}`);
            return res.status(503).json({
                error: 'WhatsApp socket offline or reconnecting for this instance.',
                code: 'WHATSAPP_SOCKET_UNAVAILABLE',
                instance_id: id,
                status: 'reconnecting'
            });
        }

        const validatedReactTarget = await resolveExternalTarget(sock, number, tenant_id);
        if (!validatedReactTarget.exists) {
            return res.status(422).json(buildUnregisteredTargetPayload());
        }
        const remoteJid = validatedReactTarget.jid;
        
        const msgResult = await sock.sendMessage(remoteJid, {
            react: {
                text: reaction,
                key: { id: messageId, remoteJid, fromMe }
            }
        }, API_FAST_SEND_OPTIONS);

        await markAutomationSent(id, msgResult);

        console.log(`[API Gateway] [sendReaction] ✅ Sucesso no Envio | Instância: ${id} | Destino: ${remoteJid} | MsgID: ${msgResult?.key?.id}`);

        res.json({ key: msgResult.key, status: "PENDING" });
    } catch (e) {
        console.error(`[API Gateway] [sendReaction] ❌ Exceção 500: ${e.message} | Instância: ${id} | Destino: ${number}`);
        res.status(500).json({ error: e.message });
    }
});

/**
 * @swagger
 * /instance/{name}/restart:
 *   put:
 *     tags: [Instance]
 *     summary: Reiniciar a Instância
 *     description: Derruba o socket atual e reconecta automaticamente sem precisar ler o QR Code novamente (se já estiver logado).
 *     parameters:
 *       - in: path
 *         name: name
 *         required: true
 *         schema:
 *           type: string
 *       - in: header
 *         name: apikey
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Instância reiniciada
 */
router.put('/instance/:name/restart', requireApiKey, routeExternalMessage, async (req, res) => {
    try {
        const { id, tenant_id } = req.instanceData;
        const sock = await sessionManager.getSocketOrWake(tenant_id, id);
        
        if (sock) {
            sock.ws.close();
            await new Promise(r => setTimeout(r, 1000));
        }
        
        // Chama a inicialização
        sessionManager.createSession(tenant_id, id, true).catch(console.error);

        res.json({ status: 'SUCCESS', error: false, message: 'Instance restarting' });
    } catch(e) {
        res.status(500).json({ error: e.message });
    }
});

/**
 * @swagger
 * /instance/{name}/chats:
 *   get:
 *     tags: [Instance]
 *     summary: Obter a lista de conversas da instância
 *     parameters:
 *       - in: path
 *         name: name
 *         required: true
 *         schema:
 *           type: string
 *           example: "Teste"
 *       - in: header
 *         name: apikey
 *         required: true
 *         schema:
 *           type: string
 *           example: "sk_cd31511433a155678ade719569eaa0ff"
 *     responses:
 *       200:
 *         description: Lista de conversas com dados do contato
 *       400:
 *         description: Parâmetros Ausentes
 *       401:
 *         description: ApiKey Inválida
 *       500:
 *         description: Erro interno de processamento
 */
router.get('/instance/:name/chats', requireApiKey, async (req, res) => {
    try {
        const { id } = req.instanceData;
        
        const { data, error } = await supabase
            .from('conversations')
            .select(`
                *,
                contact:contacts(*)
            `)
            .eq('instance_id', id)
            .order('last_message_at', { ascending: false });

        if (error) throw error;
        res.json({ chats: data });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

/**
 * @swagger
 * /instance/{name}/contacts:
 *   get:
 *     tags: [Instance]
 *     summary: Obter a lista de contatos da instância
 *     parameters:
 *       - in: path
 *         name: name
 *         required: true
 *         schema:
 *           type: string
 *           example: "Teste"
 *       - in: header
 *         name: apikey
 *         required: true
 *         schema:
 *           type: string
 *           example: "sk_cd31511433a155678ade719569eaa0ff"
 *     responses:
 *       200:
 *         description: Lista de contatos da instância
 *       400:
 *         description: Parâmetros Ausentes
 *       401:
 *         description: ApiKey Inválida
 *       500:
 *         description: Erro interno de processamento
 */
router.get('/instance/:name/contacts', requireApiKey, async (req, res) => {
    try {
        const { id } = req.instanceData;
        
        const { data, error } = await supabase
            .from('contacts')
            .select('*')
            .eq('instance_id', id)
            .order('name', { ascending: true, nullsFirst: false });

        if (error) throw error;
        res.json({ contacts: data });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

const CLIENT_REPORT_ADVICE = {
    NODE_UNREACHABLE_CLIENT_BLOCKED: {
        severity: 'warn',
        treated: 'Esta estação não conseguiu acessar o servidor da API, embora o servidor principal esteja online. Provável bloqueio de DNS (.sslip.io), firewall corporativo ou proxy local.',
        action: 'Orientar o cliente/TI a liberar o domínio da API na porta 443 (HTTPS) e testar DNS público (1.1.1.1 ou 8.8.8.8).'
    },
    CLIENT_CONNECTION_UNSTABLE_OR_SLOW: {
        severity: 'warn',
        treated: 'Conexão local do cliente apresentou alta latência ou perda de pacotes ao tentar alcançar a API.',
        action: 'Orientar o cliente a verificar a estabilidade da internet na máquina de origem e aumentar o timeout HTTP do sistema externo para no mínimo 20-30s.'
    },
    PROXY_STRIPPED_APIKEY_HEADER: {
        severity: 'warn',
        treated: 'Proxy ou antivírus da rede do cliente bloqueou ou removeu o cabeçalho "apikey" da requisição.',
        action: 'Orientar o integrador a enviar também no cabeçalho "Authorization: Bearer <CHAVE>" ou criar exceção para o header "apikey" no firewall/proxy.'
    },
    CLIENT_TLS_HANDSHAKE_FAILED: {
        severity: 'warn',
        treated: 'O sistema ou biblioteca HTTP da máquina do cliente falhou na negociação SSL/TLS 1.2+.',
        action: 'Orientar a TI/integrador do cliente a habilitar TLS 1.2/1.3 no Windows/ERP (.NET/Java/cURL) e atualizar certificados raiz.'
    },
    CLIENT_OFFLINE: {
        severity: 'warn',
        treated: 'A estação do cliente está sem conectividade de internet no momento do teste.',
        action: 'Orientar o cliente a verificar cabo de rede/Wi-Fi e acesso à internet na máquina onde roda a integração.'
    },
    EXTERNAL_API_HEALTHY_CHECK_ERP: {
        severity: 'info',
        treated: 'Servidor e rede desta estação responderam normalmente à sonda. O bloqueio está apenas na configuração interna do sistema externo.',
        action: 'Conferir no sistema de terceiros do cliente: URL exata (/message/sendText/{ID}), método POST, Content-Type: application/json, chave de API e JSON válido.'
    }
};

router.get(['/api/v1/public/network-probe', '/public/network-probe'], (req, res) => {
    const rawIp = req.headers['x-forwarded-for'] || req.socket?.remoteAddress || req.ip || 'N/A';
    const seenIp = String(rawIp).split(',')[0].trim();
    const receivedKey = extractPublicApiKey(req.headers, req.query);
    res.locals.externalAuditSkipStatus = true;
    res.json({
        ok: true,
        serverOnline: true,
        node: nodeId,
        trace_id: req.traceId || null,
        seen_ip: seenIp,
        timestamp: new Date().toISOString(),
        headers_received: {
            apikey: Boolean(receivedKey),
            authorization: Boolean(req.headers.authorization),
            content_type: req.headers['content-type'] || null
        }
    });
});

router.post(['/message/probe', '/message/probe/:instance'], requireApiKey, routeExternalMessage, async (req, res) => {
    const { id, tenant_id, display_name, status } = req.instanceData;
    const localSession = sessionManager.sessions.get(id);
    const localSock = localSession?.sock;
    const hasCreds = Boolean(localSock?.authState?.creds?.me?.id || localSock?.user?.id);
    const socketReady = Boolean(localSock && isSocketOpenFn(localSock) && hasCreds);
    const receivedKey = extractPublicApiKey(req.headers, req.query);
    res.locals.externalAuditSkipStatus = true;

    return res.json({
        ok: true,
        dry_run: true,
        instance_id: id,
        tenant_id,
        display_name,
        db_status: status,
        socket_ready: socketReady,
        trace_id: req.traceId || null,
        headers_received: {
            apikey: Boolean(receivedKey),
            authorization: Boolean(req.headers.authorization),
            content_type: req.headers['content-type'] || null
        },
        message: socketReady
            ? 'Conexão autenticada, payload válido e WhatsApp pronto para envio (teste seco sem disparo real).'
            : `Autenticação OK, mas a instância "${display_name}" está "${status}" (WhatsApp não conectado no socket).`
    });
});

router.post(['/api/v1/public/client-report', '/public/client-report'], async (req, res) => {
    try {
        res.locals.externalAuditSkipStatus = true;
        const rawIp = req.headers['x-forwarded-for'] || req.socket?.remoteAddress || req.ip || 'N/A';
        const clientIp = String(rawIp).split(',')[0].trim();
        const rateKey = `cr:${clientIp}`;
        const now = Date.now();
        const prevRate = clientReportRateLimit.get(rateKey) || [];
        const recentRate = prevRate.filter((ts) => (now - ts) < 60000);
        if (recentRate.length >= 15) {
            return res.status(429).json({
                error: 'Limite de envios de diagnóstico por minuto atingido.',
                code: 'CLIENT_REPORT_RATE_LIMIT'
            });
        }
        recentRate.push(now);
        clientReportRateLimit.set(rateKey, recentRate);

        const apiKey = extractPublicApiKey(req.headers, req.query) || String(req.body?.api_key || '').trim();
        const instanceRef = String(req.body?.instance_id || req.body?.instance || req.params?.instance || '').trim();
        if (!apiKey || !instanceRef) {
            return res.status(401).json({
                error: 'Unauthorized client diagnostic report.',
                code: 'UNAUTHORIZED_CLIENT_REPORT'
            });
        }

        const inst = await resolveInstanceSmart(instanceRef);
        let authorized = Boolean(inst?.id && inst.api_key && inst.api_key === apiKey);
        if (!authorized && inst?.tenant_id) {
            const { data: comp } = await supabase
                .from('companies')
                .select('global_api_key')
                .eq('id', inst.tenant_id)
                .maybeSingle();
            authorized = Boolean(comp?.global_api_key && comp.global_api_key === apiKey);
        }

        if (!authorized || !inst?.id) {
            return res.status(401).json({
                error: 'Unauthorized client diagnostic report.',
                code: 'UNAUTHORIZED_CLIENT_REPORT'
            });
        }

        const diagnosisCode = String(req.body?.diagnosis_code || 'CLIENT_EXTERNAL_FAULT').slice(0, 64).toUpperCase();
        const advice = CLIENT_REPORT_ADVICE[diagnosisCode] || {
            severity: 'warn',
            treated: redactDiagnosticSecrets(req.body?.client_message || 'Falha isolada reportada pela máquina do cliente ao tentar comunicar com a API.', [apiKey]).slice(0, 400),
            action: 'Analisar as métricas de DNS, TLS, proxy e timeout registradas no laudo da estação do cliente.'
        };

        const source = String(req.body?.source || 'external_station_probe').slice(0, 80);
        const reportedVia = String(req.body?.reported_via || 'direct_node').slice(0, 40);
        const clientSummary = redactDiagnosticSecrets(req.body?.client_message || advice.treated, [apiKey]).slice(0, 400);
        const metrics = req.body?.metrics && typeof req.body.metrics === 'object' ? req.body.metrics : {};
        const traceId = String(req.traceId || req.body?.trace_id || `PROBE-${Date.now().toString(36).toUpperCase()}`);

        const { whatsappDelivery } = await audit.persistClientReport({
            inst,
            diagnosisCode,
            severity: advice.severity,
            clientSummary,
            recommendedAction: advice.action,
            treatedMessage: advice.treated,
            source,
            reportedVia,
            clientIp: String(req.body?.client_ip || clientIp),
            userAgent: String(req.headers['user-agent'] || '').slice(0, 180),
            metrics,
            checks: Array.isArray(req.body?.checks) ? req.body.checks.slice(0, 12) : [],
            traceId,
            rawExtra: req.body?.extra_detail ? String(req.body.extra_detail) : ''
        });

        return res.json({
            ok: true,
            trace_id: traceId,
            instance_id: inst.id,
            display_name: inst.display_name,
            diagnosis_code: diagnosisCode,
            treated_message: advice.treated,
            recommended_action: advice.action,
            notified_support: Boolean(whatsappDelivery?.sent),
            whatsapp_delivery: whatsappDelivery
        });
    } catch (err) {
        console.error('[API Gateway] [/public/client-report] Erro inesperado:', err?.message || err);
        return res.status(500).json({
            ok: false,
            error: 'Erro interno ao processar diagnóstico do cliente.'
        });
    }
});

// Rotas de compatibilidade para integradores de Bots (Typebot, EvolutionBot, Dify, Flowise, n8n, etc.)
router.all([
    '/typebot/changeStatus/:name?',
    '/typebot/:action?/:name?',
    '/evolutionBot/changeStatus/:name?',
    '/evolutionBot/:action?/:name?',
    '/openai/changeStatus/:name?',
    '/openai/:action?/:name?',
    '/dify/changeStatus/:name?',
    '/dify/:action?/:name?',
    '/flowise/changeStatus/:name?',
    '/flowise/:action?/:name?',
    '/n8n/changeStatus/:name?',
    '/n8n/:action?/:name?',
    '/evoai/changeStatus/:name?',
    '/evoai/:action?/:name?'
], (req, res) => {
    res.status(200).json({ status: 'SUCCESS', message: 'Bot status handled successfully' });
});

return router;
}

export default createPublicRestRouter();
