import express from 'express';
import instanceRoutes from './instances.js';
import messageRoutes from './messages.js';
import knowledgeRoutes from './knowledge.js';
import wacallsRoutes from './wacalls.js';
import voucherRoutes from './vouchers.js';
import pixPublicRoutes from './pix-public.js';
import diagnosticsRoutes from './diagnostics.js';
import crmApiRoutes from './crm-api.js';
import crmCopilotRoutes from './crm-copilot.js';
import cashReconciliationRoutes from './cash-reconciliation.js';
import ticketAutoResolveRoutes from './ticket-auto-resolve.js';
import { backfillTenantContactAutoLabels } from '../automation-worker/contact-auto-labels.js';
import systemLogger from '../system-logger.js';
import { supabase } from '../supabase.js';
import { getUrlInfo } from '@whiskeysockets/baileys';
import { ensureResilientUrlInfo } from '../flow-runtime/url-helper.js';
import { GoogleGenerativeAI } from '@google/generative-ai';
import AutomationWorker from '../automation-worker/agent.js';
import { syncAndPersistContactProfile } from '../automation-worker/contact-profile-memory.js';
import { buildBotRoutingPrompt } from '../automation-worker/domain-capabilities.js';
import pushService from '../push-service/index.js';
import { resolveServerOrTenantGeminiKey, decryptGeminiKey } from '../utils/geminiVault.js';
import { createAnalyzeLogsHandler } from './analyze-logs-handler.js';

const router = express.Router();

// Rota pública não-autenticada de Checkout Pix em 1 Clique (/api/v1/pix/public/:code)
router.use('/v1/pix', pixPublicRoutes);
router.use('/pix', pixPublicRoutes);

// Rotas de logs e diagnóstico em tempo real do sistema (SSE e REST)
router.use('/v1/system/logs', systemLogger);
router.use('/system/logs', systemLogger);

// Motor Multi-Tenant de Auto-Resolução Inteligente de Tickets (/api/v1/tickets/auto-resolve & /api/tickets/auto-resolve)
router.use('/v1/tickets/auto-resolve', ticketAutoResolveRoutes);
router.use('/tickets/auto-resolve', ticketAutoResolveRoutes);

router.use('/v1', instanceRoutes);
router.use('/v1', messageRoutes);
router.use('/v1/messages', messageRoutes);
router.use('/messages', messageRoutes);
router.use('/', messageRoutes);
router.use('/v1/knowledge', knowledgeRoutes);
router.use('/v1', wacallsRoutes);
router.use('/v1/vouchers', voucherRoutes);
router.use('/v1', diagnosticsRoutes);
router.use('/v1/crm', crmApiRoutes);
router.use('/crm', crmApiRoutes);
router.use('/v1/crm-copilot', crmCopilotRoutes);
router.use('/crm-copilot', crmCopilotRoutes);
router.use('/v1/cash-reconciliation', cashReconciliationRoutes);
router.use('/cash-reconciliation', cashReconciliationRoutes);

// Sincronização 360º do Perfil de Compra, Histórico de Pedidos e Múltiplos Endereços na Ficha do Contato
const handleSyncContactProfile = async (req, res) => {
    try {
        const contactId = String(req.params.contactId || '').trim();
        const tenantId = String(req.body?.tenantId || req.headers['x-tenant-id'] || '').trim();
        if (!contactId || !tenantId) {
            return res.status(400).json({ success: false, error: 'contactId e tenantId são obrigatórios.' });
        }

        const [{ data: contact, error: cErr }, { data: company }] = await Promise.all([
            supabase.from('contacts').select('*').eq('id', contactId).eq('tenant_id', tenantId).maybeSingle(),
            supabase.from('companies').select('id, settings').eq('id', tenantId).maybeSingle()
        ]);

        if (cErr || !contact) {
            return res.status(404).json({ success: false, error: 'Contato não localizado para este tenant.' });
        }

        const enriched = await syncAndPersistContactProfile({
            supabase,
            tenantId,
            contactInfo: contact,
            companySettings: company?.settings || {},
            forceGastrofoodFetch: true
        });

        return res.json({
            success: true,
            contact: enriched,
            customer_profile: enriched?.customer_profile || {}
        });
    } catch (err) {
        console.error('[ContactProfileSync] Erro ao sincronizar perfil 360º do contato:', err?.message || err);
        return res.status(500).json({ success: false, error: err?.message || 'Erro interno ao sincronizar ficha do cliente.' });
    }
};

router.post('/v1/contacts/:contactId/sync-profile', handleSyncContactProfile);
router.post('/contacts/:contactId/sync-profile', handleSyncContactProfile);

// Sincronização automática retroativa de etiquetas inteligentes (Super Cliente, N Pedidos, Cliente VIP, Alto Ticket, Delivery/Retirada)
const handleBackfillAutoLabels = async (req, res) => {
    try {
        const tenantId = String(req.body?.tenantId || req.headers['x-tenant-id'] || '').trim();
        if (!tenantId) {
            return res.status(400).json({ success: false, error: 'tenantId é obrigatório.' });
        }
        const summary = await backfillTenantContactAutoLabels({
            supabase,
            tenantId,
            limit: Math.min(1000, Math.max(50, Number(req.body?.limit || 500)))
        });
        return res.json({ success: true, ...summary });
    } catch (err) {
        console.error('[ContactAutoLabels] Erro no backfill do tenant:', err?.message || err);
        return res.status(500).json({ success: false, error: err?.message || 'Erro ao sincronizar etiquetas automáticas.' });
    }
};
router.post('/v1/contacts/auto-labels/sync', handleBackfillAutoLabels);
router.post('/contacts/auto-labels/sync', handleBackfillAutoLabels);

// Rota de link preview para contornar CORS no frontend e expor o resolvedor do Baileys
router.get('/v1/utils/link-preview', async (req, res) => {
    try {
        const { url } = req.query;
        if (!url) return res.status(400).json({ error: 'Missing url parameter' });

        let rawInfo;
        try {
            rawInfo = await getUrlInfo(String(url));
        } catch {
            rawInfo = undefined;
        }
        const info = ensureResilientUrlInfo(String(url), rawInfo);

        res.json({
            title: info.title || null,
            description: info.description || null,
            url: info['canonical-url'] || url,
            image: info.originalThumbnailUrl || null,
            jpegThumbnail: info.jpegThumbnail ? info.jpegThumbnail.toString('base64') : null
        });
    } catch (e) {
        console.error('[link-preview] Erro ao obter visualização da URL:', e.message);
        res.status(500).json({ error: e.message });
    }
});

// Cache inteligente em memória para consultas de cardápio da API Gastrofood
const gastrofoodApiCache = new Map();
const GASTROFOOD_CACHE_TTL_MS = (parseInt(process.env.GASTROFOOD_CACHE_TTL_SECONDS || '300', 10)) * 1000;

// Proxy para testar a requisição de Cardápio JSON Online sem bloqueios de CORS e com cache inteligente
router.post('/v1/utils/test-cardapio', async (req, res) => {
    let action = 'Teste de API';
    let { url, token, payload, method = 'POST', forceFresh = false } = req.body;
    let bodyObj = null;

    try {
        if (!url) {
            return res.status(400).json({ error: 'A URL do endpoint é obrigatória.' });
        }

        if (url.includes('ValidaTelefone')) action = 'Validar Cliente';
        else if (url.includes('FinalizeOrder')) action = 'Enviar Pedido';
        else if (url.includes('BnPedido')) action = 'Consultar Status';
        else if (url.includes('IniciarTransacao')) action = 'Iniciar Pix';
        else if (url.includes('CreateUserWithAuthentication')) action = 'Cadastrar Cliente';
        else if (url.includes('GetCardapioCompleto')) action = 'Buscar Cardapio';
        else if (url.includes('ConsultaCepService')) action = 'Consultar CEP';

        if (payload && method !== 'GET') {
            try {
                bodyObj = typeof payload === 'string' ? JSON.parse(payload) : payload;
            } catch (e) {
                return res.status(400).json({ error: 'O payload enviado não é um JSON válido.' });
            }
        }

        // Cache Inteligente para consultas do GetCardapioCompleto da Gastrofood
        const isCardapioReq = url.includes('GetCardapioCompleto');
        const storeId = bodyObj?.AGuidEstab || bodyObj?.AIdStore || bodyObj?.GuidEstab || 'default';
        const cacheKey = `gastrofood_cardapio_${storeId}`;

        if (isCardapioReq && !forceFresh && gastrofoodApiCache.has(cacheKey)) {
            const cached = gastrofoodApiCache.get(cacheKey);
            const isExpired = (Date.now() - cached.timestamp) > GASTROFOOD_CACHE_TTL_MS;
            if (!isExpired) {
                console.log(`[GASTROFOOD_API] Cardápio recuperado do cache inteligente (${cacheKey}).`);
                return res.json({
                    status: cached.status || 200,
                    data: cached.data,
                    cached: true,
                    cachedAt: new Date(cached.timestamp).toISOString()
                });
            }
        }

        const headers = {
            'Content-Type': 'application/json'
        };
        if (token) {
            headers['Authorization'] = token.startsWith('Bearer ') ? token : `Bearer ${token}`;
        }

        // Função local para enviar o log ao Dev Logger
        const logTestCall = (direction, statusVal, responseData, errDetail) => {
            try {
                const parsedResponse = typeof responseData === 'object' ? responseData : (responseData ? JSON.parse(responseData) : null);
                const hasLogicalError = direction === 'response' && parsedResponse && (
                    parsedResponse.result === false || 
                    parsedResponse.success === false || 
                    parsedResponse.sucesso === false || 
                    parsedResponse.error
                );

                let responseForLog = parsedResponse;
                if ((action === 'Consultar Cardápio' || action === 'Buscar Cardapio') && parsedResponse) {
                    const gCount = parsedResponse.grupos?.length || 0;
                    const pCount = parsedResponse.produtos?.length || 0;
                    responseForLog = {
                        summary: pCount > 0 
                            ? `Cardápio consultado com sucesso: ${gCount} grupos, ${pCount} produtos.` 
                            : `Cardápio consultado (0 produtos cadastrados no PDV/Gastrofood deste tenant).`,
                        gruposCount: gCount,
                        produtosCount: pCount
                    };
                }

                const entry = {
                    type: 'gastrofood_api',
                    direction: hasLogicalError ? 'error' : direction,
                    action,
                    method,
                    url,
                    payload: bodyObj,
                    status: hasLogicalError ? `${statusVal} FAILED` : (statusVal || ''),
                    response: responseForLog,
                    error: errDetail || (hasLogicalError ? parsedResponse : null)
                };
                console.log(`[Gastrofood API] ${JSON.stringify(entry)}`);
            } catch (e) {}
        };

        console.log(`[test-cardapio] Fazendo requisição ${method} para ${url}`);
        logTestCall('request');
        
        const fetchOptions = {
            method,
            headers,
            signal: AbortSignal.timeout(isCardapioReq ? 15000 : 25000)
        };

        if (method !== 'GET' && bodyObj) {
            fetchOptions.body = JSON.stringify(bodyObj);
        }

        const response = await fetch(url, fetchOptions);

        const status = response.status;
        let data;
        const contentType = response.headers.get('content-type') || '';
        if (contentType.includes('application/json')) {
            data = await response.json();
        } else {
            data = await response.text();
        }

        logTestCall('response', status, data);

        // Se consulta bem-sucedida de cardápio, armazena no cache inteligente com proteção contra retornos vazios
        if (isCardapioReq && status === 200 && data) {
            const hasProducts = Array.isArray(data?.produtos) && data.produtos.length > 0;
            const hasGroups = Array.isArray(data?.grupos) && data.grupos.length > 0;

            if (hasProducts || hasGroups) {
                gastrofoodApiCache.set(cacheKey, {
                    status,
                    data,
                    timestamp: Date.now()
                });
            } else {
                // API retornou 200 com payload vazio (0 produtos/grupos)
                if (gastrofoodApiCache.has(cacheKey)) {
                    const validCache = gastrofoodApiCache.get(cacheKey);
                    console.warn(`[GASTROFOOD_API] ⚠️ Cardápio retornou vazio (0 produtos/grupos) da API externa. Servindo última versão válida do cache (${cacheKey}) para resiliência.`);
                    return res.json({
                        status: 200,
                        data: validCache.data,
                        cached: true,
                        stale: true,
                        warning: 'A API externa retornou 0 produtos. Servindo último cardápio válido em cache para proteger a experiência do usuário.',
                        cachedAt: new Date(validCache.timestamp).toISOString()
                    });
                } else {
                    console.warn(`[GASTROFOOD_API] ⚠️ Cardápio retornou vazio (0 produtos) e não há cache anterior válido para ${cacheKey}.`);
                }
            }
        }

        return res.json({
            status,
            data
        });
    } catch (e) {
        console.error('[test-cardapio] Erro ao testar requisição:', e.message);

        // Stale-While-Revalidate Fallback se a API externa oscilar ou falhar
        const isCardapioReq = url && url.includes('GetCardapioCompleto');
        const storeId = bodyObj?.AGuidEstab || bodyObj?.AIdStore || bodyObj?.GuidEstab || 'default';
        const cacheKey = `gastrofood_cardapio_${storeId}`;
        if (isCardapioReq && gastrofoodApiCache.has(cacheKey)) {
            const stale = gastrofoodApiCache.get(cacheKey);
            console.warn(`[GASTROFOOD_API] Erro de rede ao consultar API externa (${e.message}). Retornando cache stale-while-revalidate.`);
            return res.json({
                status: 200,
                data: stale.data,
                cached: true,
                stale: true,
                warning: 'API externa temporariamente indisponível. Servindo último cardápio válido em cache.'
            });
        }
        
        try {
            const entry = {
                type: 'gastrofood_api',
                direction: 'error',
                action,
                method,
                url,
                payload: bodyObj,
                status: '500 ERROR',
                error: e.message
            };
            console.log(`[Gastrofood API] ${JSON.stringify(entry)}`);
        } catch (err) {}

        return res.status(500).json({ error: e.message });
    }
});

// Invalida o cache em memória do cardápio de uma empresa específica ou de todas
router.post('/v1/utils/clear-cardapio-cache', async (req, res) => {
    try {
        const { tenantId } = req.body;
        AutomationWorker.clearCardapioCache(tenantId);
        gastrofoodApiCache.clear();
        
        // Se for um tenant específico, remove a data de sincronização no banco de dados
        // para que a próxima verificação force uma requisição limpa para a API externa.
        if (tenantId) {
            const { data: company } = await supabase
                .from('companies')
                .select('settings')
                .eq('id', tenantId)
                .single();
                
            if (company) {
                const settings = company.settings || {};
                delete settings.last_cardapio_sync_time;
                await supabase
                    .from('companies')
                    .update({ settings })
                    .eq('id', tenantId);

                // Também limpa do banco local os passos e opcionais sincronizados anteriormente
                // para que a próxima sincronização possa recarregá-los do zero
                await supabase
                    .from('cardapio_passos')
                    .delete()
                    .eq('tenant_id', tenantId);
                    
                await supabase
                    .from('cardapio_opcoes')
                    .delete()
                    .eq('tenant_id', tenantId);
            }
        }
        
        return res.json({ success: true, message: `Cache do cardápio limpo para o tenant ${tenantId || 'todos'}` });
    } catch (e) {
        return res.status(500).json({ error: e.message });
    }
});

// Fallback bypass endpoint para carregar detalhes da Company via Admin Role
router.get('/v1/companies/:id', async (req, res) => {
    try {
        const { id } = req.params;
        if (!id) return res.status(400).json({ error: 'Missing company ID' });
        
        const { data, error } = await supabase
            .from('companies')
            .select('*')
            .eq('id', id)
            .single();
            
        if (error) throw error;
        res.json(data);
    } catch (e) {
        console.error('Error fetching company (admin bypass):', e.message);
        res.status(500).json({ error: e.message });
    }
});

// Admin Master Routes (Bypass RLS)
router.get('/v1/admin/companies', async (req, res) => {
    try {
        const { data, error } = await supabase.from('companies').select('*, plans(name)');
        if (error) throw error;
        res.json(data);
    } catch (e) { res.status(500).json({ error: e.message }); }
});

async function migrateInstanceDataToCompany(selectedInst, companyId) {
    if (!selectedInst || !companyId) return;
    try {
        const { data: instData } = await supabase.from('whatsapp_instances')
            .select('id')
            .or(`id.eq.${selectedInst},display_name.eq.${selectedInst}`)
            .maybeSingle();

        const instUuid = instData?.id || selectedInst;

        await supabase.from('whatsapp_instances').update({ tenant_id: companyId }).eq('id', instUuid);

        const { data: orphanConvs } = await supabase.from('conversations').select('*').eq('instance_id', instUuid).neq('tenant_id', companyId);
        for (const oc of orphanConvs || []) {
            if (oc.contact_id) {
                const { data: cRow } = await supabase.from('contacts').select('id, phone, tenant_id').eq('id', oc.contact_id).maybeSingle();
                if (cRow && cRow.tenant_id !== companyId) {
                    const { data: existingTargetContact } = await supabase.from('contacts').select('id').eq('tenant_id', companyId).eq('phone', cRow.phone).neq('id', cRow.id).maybeSingle();
                    if (existingTargetContact) {
                        oc.contact_id = existingTargetContact.id;
                        await supabase.from('conversations').update({ contact_id: existingTargetContact.id }).eq('id', oc.id);
                    } else {
                        await supabase.from('contacts').update({ tenant_id: companyId, instance_id: instUuid }).eq('id', cRow.id);
                    }
                }
            }
            const { data: canonical } = oc.contact_id
                ? await supabase.from('conversations').select('*').eq('instance_id', instUuid).eq('tenant_id', companyId).eq('contact_id', oc.contact_id).neq('id', oc.id).maybeSingle()
                : { data: null };
            if (canonical) {
                await supabase.from('messages').update({ conversation_id: canonical.id, tenant_id: companyId }).eq('conversation_id', oc.id);
                await supabase.from('conversations').delete().eq('id', oc.id);
            } else {
                await supabase.from('conversations').update({ tenant_id: companyId }).eq('id', oc.id);
            }
        }

        await supabase.from('contacts').update({ tenant_id: companyId }).eq('instance_id', instUuid).neq('tenant_id', companyId);
        await supabase.from('messages').update({ tenant_id: companyId }).eq('instance_id', instUuid).neq('tenant_id', companyId);

        try {
            const { default: sessionManager } = await import('../session-manager/index.js');
            const liveSession = sessionManager?.sessions?.get(instUuid);
            if (liveSession) liveSession.tenantId = companyId;
            const { default: eventProcessor } = await import('../event-processor/index.js');
            eventProcessor?.instanceConfigs?.delete(instUuid);
        } catch (memErr) {}
    } catch (ignoreErr) {
        console.warn('[migrateInstanceDataToCompany] Aviso:', ignoreErr.message);
    }
}

router.post('/v1/admin/companies', async (req, res) => {
    try {
        const { data, error } = await supabase.from('companies').insert(req.body).select();
        if (error) throw error;
        const created = Array.isArray(data) ? data[0] : data;
        if (created?.id && req.body?.evolution_api_instance) {
            await migrateInstanceDataToCompany(req.body.evolution_api_instance, created.id);
        }
        res.json(created || data);
    } catch (e) { res.status(500).json({ error: e.message }); }
});

router.put('/v1/admin/companies/:id', async (req, res) => {
    try {
        const companyId = req.params.id;
        const { data, error } = await supabase.from('companies').update(req.body).eq('id', companyId).select();
        if (error) throw error;

        if (req.body && req.body.evolution_api_instance) {
            await migrateInstanceDataToCompany(req.body.evolution_api_instance, companyId);
        }

        res.json(data);
    } catch (e) { res.status(500).json({ error: e.message }); }
});

router.get('/v1/admin/plans', async (req, res) => {
    try {
        const { data, error } = await supabase.from('plans').select('*');
        if (error) throw error;
        res.json(data);
    } catch (e) { res.status(500).json({ error: e.message }); }
});

router.post('/v1/admin/plans', async (req, res) => {
    try {
        const { data, error } = await supabase.from('plans').insert(req.body).select();
        if (error) throw error;
        res.json(data);
    } catch (e) { res.status(500).json({ error: e.message }); }
});

router.delete('/v1/admin/companies/:id', async (req, res) => {
    const companyId = req.params.id;
    try {
        // 1. Desassociar whatsapp_instances que pertenciam a este tenant
        await supabase.from('whatsapp_instances')
            .update({ tenant_id: '00000000-0000-0000-0000-000000000000' })
            .eq('tenant_id', companyId)
            .then(r => r, () => null);

        // 2. Deletar usuarios do tenant
        const { error: errUsers } = await supabase.from('tenant_users').delete().eq('tenant_id', companyId);
        if (errUsers) console.warn('Aviso deletando tenant_users:', errUsers.message);

        // 3. Deletar mensagens do tenant
        const { error: errMessages } = await supabase.from('messages').delete().eq('tenant_id', companyId);
        if (errMessages) console.warn('Aviso deletando mensagens:', errMessages.message);

        // 4. Deletar conversas do tenant
        const { error: errConvs } = await supabase.from('conversations').delete().eq('tenant_id', companyId);
        if (errConvs) console.warn('Aviso deletando conversas:', errConvs.message);

        // 5. Deletar contatos do tenant
        const { error: errContacts } = await supabase.from('contacts').delete().eq('tenant_id', companyId);
        if (errContacts) console.warn('Aviso deletando contatos:', errContacts.message);

        // 6. Deletar a empresa
        const { error } = await supabase.from('companies').delete().eq('id', companyId);
        if (error) throw error;

        res.json({ success: true });
    } catch (e) {
        console.error('Erro ao deletar empresa:', e);
        res.status(500).json({ error: e.message });
    }
});

router.get('/v1/admin/economic-groups', async (req, res) => {
    try {
        const { data, error } = await supabase.from('economic_groups').select('*');
        if (error) throw error;
        res.json(data);
    } catch (e) { res.status(500).json({ error: e.message }); }
});

router.post('/v1/admin/economic-groups', async (req, res) => {
    try {
        const { data, error } = await supabase.from('economic_groups').insert(req.body).select();
        if (error) throw error;
        res.json(data);
    } catch (e) { res.status(500).json({ error: e.message }); }
});

router.put('/v1/admin/economic-groups/:id', async (req, res) => {
    try {
        const { data, error } = await supabase.from('economic_groups').update(req.body).eq('id', req.params.id).select();
        if (error) throw error;
        res.json(data);
    } catch (e) { res.status(500).json({ error: e.message }); }
});

router.delete('/v1/admin/economic-groups/:id', async (req, res) => {
    try {
        const { error } = await supabase.from('economic_groups').delete().eq('id', req.params.id);
        if (error) throw error;
        res.json({ success: true });
    } catch (e) { res.status(500).json({ error: e.message }); }
});

// Helper de orquestração na simulação
async function orchestrateSimulate(eligibleBots, textMessage, { companySettings = null, orchestratorInstructions = '' } = {}) {
    const safeBots = Array.isArray(eligibleBots) ? eligibleBots : [];
    try {
        const rawKey = process.env.GEMINI_API_KEY || process.env.VITE_GEMINI_API_KEY;
        const apiKey = rawKey ? decryptGeminiKey(rawKey) : '';
        if (!apiKey || apiKey.length < 20) {
            console.warn("[SimulateOrchestrator] Chave Gemini ausente ou incompatível. Usando fallback do primeiro robô.");
            return {
                intent: 'fallback',
                agentId: safeBots[0]?.id,
                reasoning: 'Roteamento padrão aplicado devido a ausência ou formato incompatível da chave Gemini.'
            };
        }
        const genAI = new GoogleGenerativeAI(apiKey);
        const model = genAI.getGenerativeModel({
            model: 'gemini-2.5-flash',
            generationConfig: { responseMimeType: 'application/json' }
        });

        const prompt = buildBotRoutingPrompt({
            candidates: safeBots,
            textMessage,
            orchestratorInstructions,
            companySettings,
            outputMode: 'json'
        });

        const result = await model.generateContent(prompt);
        const responseText = result.response.text().trim();
        
        try {
            return JSON.parse(responseText);
        } catch (e) {
            console.warn("[SimulateOrchestrator] Falha ao parsear JSON retornado, aplicando higienização:", responseText);
            let cleanText = responseText;
            if (cleanText.includes('```json')) {
                cleanText = cleanText.split('```json')[1].split('```')[0].trim();
            } else if (cleanText.includes('```')) {
                cleanText = cleanText.split('```')[1].split('```')[0].trim();
            }
            return JSON.parse(cleanText);
        }
    } catch (err) {
        console.warn("[SimulateOrchestrator] Falha na chamada da API Gemini:", err?.message);
        return {
            intent: 'fallback',
            agentId: safeBots[0]?.id,
            reasoning: `Roteamento padrão aplicado após erro na IA: ${err?.message || 'Falha de comunicação'}`
        };
    }
}

// Rota do simulador de RAG e bots inteligentes
router.post('/v1/bots/simulate', async (req, res) => {
    try {
        const tenantId = req.headers['x-tenant-id'] || req.body.tenantId;
        const { textMessage, history, contactId } = req.body;

        if (!tenantId) {
            return res.status(400).json({ error: 'O cabeçalho x-tenant-id ou tenantId é obrigatório.' });
        }
        if (!textMessage) {
            return res.status(400).json({ error: 'A mensagem do cliente (textMessage) é obrigatória.' });
        }

        // 1. Buscar robôs ativos do tenant
        const { data: botsData, error: botsError } = await supabase
            .from('bots')
            .select('*')
            .eq('tenant_id', tenantId)
            .eq('status', 'active');

        if (botsError) {
            console.error('[SimulationRoute] Erro ao carregar robôs:', botsError);
            return res.status(500).json({ error: botsError.message });
        }

        if (!botsData || botsData.length === 0) {
            return res.status(404).json({ error: 'Nenhum robô ativo encontrado para este cliente. Ative ao menos um especialista.' });
        }

        // 2. Orquestração / Escolha do Bot Especialista
        const isOrchestrator = (b) => {
            const name = String(b.name || '').toLowerCase();
            const role = String(b.role || '').toLowerCase();
            const cat = String(b.category || '').toLowerCase();
            return name.includes('(orquestrador)') || name.includes('orquestrador') || role === 'orquestrador' || cat === 'orquestrador';
        };

        const orchestratorBot = botsData.find(b => isOrchestrator(b));
        const specialistBots = botsData.filter(b => !isOrchestrator(b));
        const candidateBots = specialistBots.length > 0 ? specialistBots : botsData;

        let companySettings = null;
        try {
            const { data: comp } = await supabase.from('companies').select('settings').eq('id', tenantId).maybeSingle();
            companySettings = comp?.settings || null;
        } catch {}

        let intent = 'atendimento_geral';
        let chosenBotId = candidateBots[0].id;
        let reasoning = 'Apenas um especialista ativo disponível.';
        let targetBot = candidateBots[0];

        if (candidateBots.length > 1) {
            try {
                const orchResult = await orchestrateSimulate(candidateBots, textMessage, {
                    companySettings,
                    orchestratorInstructions: orchestratorBot?.system_prompt || orchestratorBot?.systemPrompt || ''
                });
                if (orchResult && orchResult.agentId) {
                    const matchedBot = candidateBots.find(b => b.id === orchResult.agentId);
                    if (matchedBot) {
                        intent = orchResult.intent || 'indefinida';
                        chosenBotId = matchedBot.id;
                        reasoning = orchResult.reasoning || 'Roteado pelo Orquestrador.';
                        targetBot = matchedBot;
                    }
                }
            } catch (orchErr) {
                console.error('[SimulationRoute] Falha ao orquestrar mensagem:', orchErr);
                targetBot = candidateBots[0];
                chosenBotId = targetBot.id;
                reasoning = `Falha na orquestração: ${orchErr.message}. Usando primeiro especialista ativo.`;
            }
        }

        // 3. Executar o robô no AutomationWorker (generateResponse) com o histórico recebido
        console.log(`[SimulationRoute] Executando simulação usando o bot "${targetBot.name}" (${targetBot.id}) para tenant ${tenantId}`);
        
        let attribution = null;
        const reply = await AutomationWorker.generateResponse({
            tenantId,
            instanceId: 'simulador',
            conversationId: `sim_${contactId || 'default'}`,
            contactId,
            jid: null,
            textMessage,
            botId: targetBot.id,
            botSettings: targetBot,
            sock: null,
            botDelay: 0,
            botInstructions: targetBot.systemPrompt || targetBot.system_prompt || '',
            history: history || [],
            onAttribution: (attr) => { attribution = attr; }
        });

        return res.json({
            intent,
            agentId: chosenBotId,
            reasoning,
            reply: reply || "Desculpe, o robô não gerou uma resposta.",
            attribution
        });

    } catch (e) {
        console.error('[SimulationRoute] Erro na simulação do bot:', e);
        return res.status(500).json({ error: e.message });
    }
});

// Diagnostic route to check server IP and geolocation (to verify proxy)
router.get('/v1/utils/my-ip', async (req, res) => {
    let geo = null;
    let supabasePing = null;
    let dbTest = null;
    
    try {
        const response = await fetch('https://ipinfo.io/json');
        if (response.ok) {
            geo = await response.json();
        } else {
            geo = { error: `HTTP ${response.status}` };
        }
    } catch (e) {
        geo = { error: e.message };
    }

    try {
        const startTime = Date.now();
        const response = await fetch('https://yzbxsxabzncdzuxvlppt.supabase.co/rest/v1/', {
            headers: { 'apikey': process.env.SUPABASE_SERVICE_ROLE_KEY || '' }
        });
        const duration = Date.now() - startTime;
        supabasePing = {
            status: response.status,
            ok: response.ok,
            durationMs: duration
        };
    } catch (e) {
        supabasePing = { error: e.message };
    }

    try {
        const startTime = Date.now();
        const { data, error } = await supabase.from('tenants').select('id').limit(1);
        const duration = Date.now() - startTime;
        if (error) {
            dbTest = { error: error.message, durationMs: duration };
        } else {
            dbTest = { success: true, count: data?.length, durationMs: duration };
        }
    } catch (e) {
        dbTest = { error: e.message };
    }

    res.json({
        status: 'success',
        geo,
        supabasePing,
        dbTest
    });
});

// Endpoint oficial de análise de logs com IA & Multimodalidade para DevLogger & CRM
router.post('/v1/ai/analyze-logs', createAnalyzeLogsHandler({ supabase }));

// Endpoint robusto para localizar/garantir o quadro ChatBot CRM e inserir o card de IA via Service Role
router.post('/v1/crm/cards/create-ai-card', async (req, res) => {
    try {
        const { leadPayload, boardId, tenantId } = req.body;
        const XPOINT_PLATFORM_TENANT_ID = '8b1e427b-2321-4ea7-9d7e-90f7d5cbad21';
        const CHATBOT_CRM_BOARD_ID = '95be1dee-9d28-47d9-8ccf-d51a337f1572';

        const targetTenantId = tenantId || leadPayload?.tenant_id || XPOINT_PLATFORM_TENANT_ID;
        const targetBoardId = boardId || leadPayload?.board_id || CHATBOT_CRM_BOARD_ID;

        let targetBoard = null;

        // 1. Busca pelo ID fixo do quadro
        if (targetBoardId) {
            const { data: bById } = await supabase
                .from('crm_boards')
                .select('*')
                .eq('id', targetBoardId)
                .maybeSingle();
            if (bById) targetBoard = bById;
        }

        // 2. Fallback: busca por nome no tenant X-Point
        if (!targetBoard) {
            const { data: bByName } = await supabase
                .from('crm_boards')
                .select('*')
                .eq('tenant_id', targetTenantId)
                .or('name.ilike.%ChatBot%,name.ilike.%Desenvolvimento%,name.ilike.%Roadmap%')
                .limit(1);
            if (bByName && bByName.length > 0) targetBoard = bByName[0];
        }

        // 3. Fallback: qualquer board existente no tenant
        if (!targetBoard) {
            const { data: anyBoard } = await supabase
                .from('crm_boards')
                .select('*')
                .eq('tenant_id', targetTenantId)
                .limit(1);
            if (anyBoard && anyBoard.length > 0) targetBoard = anyBoard[0];
        }

        // 4. Se ainda assim não existir, cria o quadro automaticamente
        if (!targetBoard) {
            const newBoardData = {
                id: CHATBOT_CRM_BOARD_ID,
                tenant_id: targetTenantId,
                name: 'ChatBot CRM da X-Point Soluções',
                type: 'kanban',
                config: {
                    stages: [
                        { id: 'backlog', label: 'Backlog / Ideias', color: '#64748b' },
                        { id: 'analysis', label: 'Em Análise', color: '#a855f7' },
                        { id: 'development', label: 'Em Desenvolvimento', color: '#3b82f6' },
                        { id: 'testing', label: 'Em Testes & QA', color: '#eab308' },
                        { id: 'done', label: 'Concluído / Produção', color: '#22c55e' }
                    ]
                }
            };
            const { data: createdBoard, error: bCreateErr } = await supabase
                .from('crm_boards')
                .upsert([newBoardData])
                .select()
                .single();
            if (!bCreateErr && createdBoard) {
                targetBoard = createdBoard;
            } else {
                console.error('[API Gateway] Falha ao criar quadro automaticamente:', bCreateErr);
            }
        }

        if (!targetBoard) {
            return res.status(404).json({ error: 'Quadro Kanban ChatBot CRM não pôde ser localizado ou inicializado no banco.' });
        }

        // Resolvendo estágio 'analysis'
        let targetStageId = 'analysis';
        if (targetBoard.config?.stages && Array.isArray(targetBoard.config.stages)) {
            const foundStage = targetBoard.config.stages.find(s => 
                s.id === 'analysis' || 
                s.label?.toLowerCase().includes('análise') || 
                s.label?.toLowerCase().includes('analise')
            );
            if (foundStage) targetStageId = foundStage.id;
            else if (targetBoard.config.stages.length > 1) targetStageId = targetBoard.config.stages[1].id;
            else if (targetBoard.config.stages[0]) targetStageId = targetBoard.config.stages[0].id;
        }

        // Inserir card via Service Role
        const finalLeadPayload = {
            ...leadPayload,
            tenant_id: targetBoard.tenant_id,
            board_id: targetBoard.id,
            status: targetStageId
        };

        const { data: insertedLead, error: leadErr } = await supabase
            .from('crm_leads')
            .insert([finalLeadPayload])
            .select()
            .single();

        if (leadErr) throw leadErr;

        return res.json({
            success: true,
            lead: insertedLead,
            board: targetBoard
        });
    } catch (err) {
        console.error('[API Gateway] Erro ao criar card de IA no CRM:', err);
        return res.status(500).json({ error: err.message || 'Erro ao persistir card no CRM.' });
    }
});

/**
 * POST /chat/analyze-screen e POST /v1/chat/analyze-screen
 * Análise visual de UI/UX baseada em Screenshots via IA Multimodal (Gemini Vision)
 * Gera a Análise Prática de 10 Pontos de UI/UX, Recomendações Mobile-First e Tailwind CSS
 * Opcionalmente cria o card estruturado no CRM Kanban (coluna 'Em Análise')
 */
const handleAnalyzeScreen = async (req, res) => {
    try {
        const tenantIdHeader = req.headers['x-tenant-id'] || req.body?.tenantId;
        const rawKey = req.body?.geminiApiKey || req.headers['x-gemini-api-key'];
        const apiKey = await resolveServerOrTenantGeminiKey(supabase, tenantIdHeader, rawKey);
        if (!apiKey || apiKey.length < 20 || (!apiKey.startsWith('AIza') && !apiKey.startsWith('AQ.'))) {
            return res.status(400).json({ ok: false, error: 'GEMINI_API_KEY ausente ou no formato incorreto (deve ser uma chave válida do Google iniciando com AIza... ou AQ....).' });
        }

        const {
            screenshotBase64,
            screenshotUrl,
            command = 'melhore esta tela',
            userNotes = '',
            contextInfo = {},
            createCrmCard = false,
            boardName = 'Desenvolvimento & Roadmap'
        } = req.body;

        if (!screenshotBase64 && !screenshotUrl) {
            return res.status(400).json({ ok: false, error: 'screenshotBase64 ou screenshotUrl é obrigatório para análise visual.' });
        }

        const genAI = new GoogleGenerativeAI(apiKey);
        const model = genAI.getGenerativeModel({
            model: 'gemini-2.5-flash',
            generationConfig: {
                responseMimeType: 'application/json',
                responseSchema: {
                    type: 'object',
                    properties: {
                        screenTitle: {
                            type: 'string',
                            description: 'Título representativo da tela analisada (ex: Painel de Atendimento ao Vivo, CRM Kanban, Configurações de Conta)'
                        },
                        generalAnalysis: {
                            type: 'string',
                            description: 'Diagnóstico geral da interface e primeiras impressões visuais'
                        },
                        tenPointsAnalysis: {
                            type: 'array',
                            description: 'Lista obrigatória e completa dos 10 Pontos de UI/UX estruturados',
                            items: {
                                type: 'object',
                                properties: {
                                    pointNumber: { type: 'integer' },
                                    title: { type: 'string' },
                                    diagnosis: { type: 'string' },
                                    recommendation: { type: 'string' },
                                    priority: { type: 'string', enum: ['alta', 'media', 'baixa'] }
                                },
                                required: ['pointNumber', 'title', 'diagnosis', 'recommendation', 'priority']
                            }
                        },
                        mobileFirstRecommendations: {
                            type: 'array',
                            description: 'Recomendações específicas para dispositivos móveis (alvo 48px, zero overflow-x, bottom sheets, toque háptico)',
                            items: { type: 'string' }
                        },
                        tailwindClassesRecommended: {
                            type: 'array',
                            description: 'Classes Tailwind CSS sugeridas para aplicação imediata nos elementos',
                            items: { type: 'string' }
                        },
                        markdownReport: {
                            type: 'string',
                            description: 'Relatório executivo completo em Markdown formatado para exibição direta em chats ou cartões do CRM'
                        }
                    },
                    required: ['screenTitle', 'generalAnalysis', 'tenPointsAnalysis', 'mobileFirstRecommendations', 'tailwindClassesRecommended', 'markdownReport']
                }
            }
        });

        const promptText = `Você é um Especialista Sênior em UI/UX, Design System SaaS Premium e Mobile-First com 25+ anos de experiência em interfaces React e Tailwind CSS.

O usuário enviou uma captura de tela (screenshot) com a solicitação: "${command}".
${userNotes ? `Contexto adicional do usuário: "${userNotes}"` : ''}
${contextInfo?.currentRoute ? `Rota da tela: "${contextInfo.currentRoute}"` : ''}

SUA MISSÃO:
Analise a imagem da interface em detalhes e produza a Análise Prática de 10 Pontos de UI/UX de acordo com as seguintes diretrizes estritas:

1. Melhorias Gerais na Tela: Avaliação do visual geral, harmonia e primeiro impacto.
2. Principais Problemas de UI/UX Identificados: Falhas de alinhamento, sobreposição, contraste ou poluição visual.
3. Melhorias Recomendadas Preservando a Lógica: Sugestões que mantêm 100% das regras de negócio e botões funcionais.
4. Ajustes Específicos para Mobile (Celular): Área de toque mínima de 48x48px, eliminação total de rolagem horizontal (overflow-x-hidden), bottom sheets para modais e active:scale-95.
5. Ajustes Específicos para Tablet: Disposição em 2 colunas e navegação híbrida.
6. Ajustes Específicos para Desktop & Notebook: Layout amplo (3+ colunas), menus estendidos, tooltips e espaçamento harmonioso.
7. Refinamento Visual (Cores, Tipografia & Gradientes): Glassmorphism (bg-white/80 dark:bg-[#111b21]/80 backdrop-blur-md), paleta equilibrada e hierarquia tipográfica.
8. Melhoria nos Componentes Existentes: Refinamento de inputs, cartões, botões e tabelas/kanban.
9. Cuidados de Usabilidade & Fluxo: Estados de loading (skeletons), empty states informativos e feedback em tempo real.
10. Resultado Esperado: O ganho real de conversão, engajamento e satisfação do usuário.

REQUISITO:
Gere todas as propriedades em Português do Brasil (pt-BR). No "markdownReport", formate com títulos, ícones e bullet points elegantes prontos para leitura.`;

        const promptParts = [promptText];

        let imageBase64Payload = screenshotBase64;
        if (!imageBase64Payload && screenshotUrl) {
            try {
                const imgRes = await fetch(screenshotUrl);
                if (imgRes.ok) {
                    const buf = await imgRes.arrayBuffer();
                    imageBase64Payload = Buffer.from(buf).toString('base64');
                }
            } catch (fetchErr) {
                console.warn('[AnalyzeScreen] Erro ao baixar screenshotUrl:', fetchErr.message);
            }
        }

        if (imageBase64Payload) {
            promptParts.push({
                inlineData: {
                    mimeType: 'image/jpeg',
                    data: imageBase64Payload.replace(/^data:image\/[a-z]+;base64,/, '')
                }
            });
        }

        const result = await model.generateContent(promptParts);
        const responseText = result.response.text();
        const parsedReport = JSON.parse(responseText);

        let crmCardCreated = null;

        // Se solicitado, criar o card automaticamente no CRM Kanban
        if (createCrmCard) {
            try {
                let { data: targetBoard } = await supabase
                    .from('crm_boards')
                    .select('*')
                    .ilike('name', `%${boardName}%`)
                    .maybeSingle();

                if (!targetBoard) {
                    const { data: bAny } = await supabase.from('crm_boards').select('*').limit(1).maybeSingle();
                    targetBoard = bAny;
                }

                if (targetBoard) {
                    let targetStageId = 'analysis';
                    if (targetBoard.config?.stages && Array.isArray(targetBoard.config.stages)) {
                        const foundStage = targetBoard.config.stages.find(s =>
                            s.id === 'analysis' || s.label?.toLowerCase().includes('análise') || s.label?.toLowerCase().includes('analise')
                        );
                        if (foundStage) targetStageId = foundStage.id;
                    }

                    let storedImageUrl = screenshotUrl || null;
                    if (!storedImageUrl && imageBase64Payload) {
                        try {
                            const buffer = Buffer.from(imageBase64Payload.replace(/^data:image\/[a-z]+;base64,/, ''), 'base64');
                            const fileName = `crm_cards/ui_analysis_${Date.now()}.jpg`;
                            const { error: upErr } = await supabase.storage.from('chat_media').upload(fileName, buffer, { contentType: 'image/jpeg' });
                            if (!upErr) {
                                const { data: pubData } = supabase.storage.from('chat_media').getPublicUrl(fileName);
                                storedImageUrl = pubData?.publicUrl || null;
                            }
                        } catch (sErr) {}
                    }

                    const notesContent = `![📸 Screenshot Analisada](${storedImageUrl || 'N/A'})\n\n${parsedReport.markdownReport}`;

                    const { data: newCard } = await supabase
                        .from('crm_leads')
                        .insert({
                            board_id: targetBoard.id,
                            tenant_id: targetBoard.tenant_id,
                            title: `[UI/UX] Otimização: ${parsedReport.screenTitle}`,
                            notes: notesContent,
                            priority: 2,
                            status: targetStageId,
                            tags: ['UI/UX', 'MOBILE-FIRST', 'DESIGN-SYSTEM', 'IA-ANÁLISE', 'TAILWIND'],
                            position: 0,
                            history: [{
                                at: new Date().toISOString(),
                                by: 'Antigravity AI (UI/UX Engine)',
                                to: targetStageId,
                                from: null,
                                action: 'created_via_ui_analysis'
                            }]
                        })
                        .select()
                        .maybeSingle();

                    crmCardCreated = newCard;
                }
            } catch (cardErr) {
                console.warn('[AnalyzeScreen] Aviso ao criar card no CRM:', cardErr.message);
            }
        }

        return res.json({
            ok: true,
            analysis: parsedReport,
            crmCard: crmCardCreated
        });

    } catch (err) {
        console.error('[AnalyzeScreen] Erro na análise de UI/UX:', err);
        return res.status(500).json({ ok: false, error: err.message || 'Erro ao processar análise visual de tela.' });
    }
};

router.post('/chat/analyze-screen', handleAnalyzeScreen);
router.post('/v1/chat/analyze-screen', handleAnalyzeScreen);

// ============================================================================
// ROTAS DE WEB PUSH & ALARMES DE CHECKLIST POR SETOR (TOTEM COZINHA PWA)
// ============================================================================
router.get(['/v1/push/public-key', '/push/public-key'], (req, res) => {
    return res.json({ publicKey: pushService.getPublicKey() });
});

router.post(['/v1/push/subscribe', '/push/subscribe'], async (req, res) => {
    try {
        const tenantId = req.headers['x-tenant-id'] || req.body.tenantId;
        const { subscription, userAgent, email, sectorId, sectorName } = req.body;
        if (!tenantId || !subscription) {
            return res.status(400).json({ error: 'tenantId e subscription são obrigatórios.' });
        }
        const saved = await pushService.saveSubscription({
            tenantId,
            subscription,
            userAgent: userAgent || req.headers['user-agent'] || '',
            email,
            sectorId,
            sectorName
        });
        return res.json({ ok: true, subscription: saved });
    } catch (err) {
        console.error('[PushAPI] Erro ao salvar subscription:', err);
        return res.status(500).json({ ok: false, error: err.message });
    }
});

router.post(['/v1/push/unsubscribe', '/push/unsubscribe'], async (req, res) => {
    try {
        const { endpoint } = req.body;
        await pushService.removeSubscription(endpoint);
        return res.json({ ok: true });
    } catch (err) {
        return res.status(500).json({ ok: false, error: err.message });
    }
});

router.post(['/v1/push/checklist-alarm-test', '/push/checklist-alarm-test'], async (req, res) => {
    try {
        const tenantId = req.headers['x-tenant-id'] || req.body.tenantId;
        const { sectorId, sectorName, checklistId, delaySeconds = 0, endpoint } = req.body;

        if (!tenantId) {
            return res.status(400).json({ ok: false, error: 'tenantId é obrigatório.' });
        }

        // Buscar checklist real do setor ou o checklistId informado
        let targetChecklist = null;
        if (checklistId) {
            const { data: chkData } = await supabase
                .from('checklists')
                .select('*, sectors(id, name), checklist_items(id, title, description, is_required, is_critical, sort_order)')
                .eq('id', checklistId)
                .maybeSingle();
            targetChecklist = chkData;
        }

        if (!targetChecklist) {
            const { data: allChks } = await supabase
                .from('checklists')
                .select('*, sectors(id, name), checklist_items(id, title, description, is_required, is_critical, sort_order)')
                .eq('tenant_id', tenantId)
                .eq('is_active', true);

            if (allChks && allChks.length > 0) {
                targetChecklist = allChks.find(c =>
                    pushService.doesChecklistMatchSector(c, sectorId, sectorName)
                ) || allChks[0];
            }
        }

        if (!targetChecklist) {
            targetChecklist = {
                id: 'test-kitchen-alarm',
                title: `Rotina Operacional - ${sectorName || 'Cozinha'}`,
                category: 'Abertura / Operação',
                sector_id: sectorId || 'ALL',
                sector_name: sectorName || 'Cozinha',
                checklist_items: [
                    { id: '1', title: 'Higienização das bancadas e equipamentos do setor', is_required: true, sort_order: 0 },
                    { id: '2', title: 'Conferência de temperatura de câmaras frias e freezers', is_required: true, sort_order: 1 },
                    { id: '3', title: 'Mise en place e validade dos insumos do turno', is_required: true, sort_order: 2 }
                ]
            };
        }

        const fireAlarm = async () => {
            return await pushService.sendChecklistSectorAlarm({
                tenantId,
                sectorId: sectorId || targetChecklist.sector_id,
                sectorName: sectorName || targetChecklist.sectors?.name || 'Cozinha',
                checklist: targetChecklist,
                scheduleTime: new Date().toLocaleTimeString('pt-BR', { timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit' }),
                items: targetChecklist.checklist_items || [],
                isTest: true,
                targetEndpoint: endpoint || null
            });
        };

        const waitSec = Math.min(Math.max(Number(delaySeconds) || 0, 0), 120);
        if (waitSec > 0) {
            setTimeout(() => {
                fireAlarm().catch(e => console.error('[PushAPI] Erro no disparo agendado:', e));
            }, waitSec * 1000);
            return res.json({
                ok: true,
                scheduledInSeconds: waitSec,
                checklistTitle: targetChecklist.title,
                message: `Alarme agendado para daqui a ${waitSec} segundos! Você já pode fechar o aplicativo ou bloquear a tela do tablet para testar.`
            });
        }

        const result = await fireAlarm();
        return res.json({
            ok: true,
            ...result,
            checklistTitle: targetChecklist.title
        });
    } catch (err) {
        console.error('[PushAPI] Erro no teste de alarme:', err);
        return res.status(500).json({ ok: false, error: err.message });
    }
});

router.post(['/v1/push/checklist-alarm-snooze', '/push/checklist-alarm-snooze'], async (req, res) => {
    try {
        const tenantId = req.headers['x-tenant-id'] || req.body.tenantId;
        const { sectorId, sectorName, checklistId, delayMinutes = 5, endpoint } = req.body;
        if (!tenantId) return res.status(400).json({ ok: false, error: 'tenantId obrigatório' });

        const waitMs = Math.min(Math.max(Number(delayMinutes) || 5, 1), 60) * 60 * 1000;
        setTimeout(async () => {
            try {
                let targetChecklist = null;
                if (checklistId && checklistId !== 'test-kitchen-alarm') {
                    const { data } = await supabase
                        .from('checklists')
                        .select('*, sectors(id, name), checklist_items(id, title, description, is_required, is_critical, sort_order)')
                        .eq('id', checklistId)
                        .maybeSingle();
                    targetChecklist = data;
                }
                if (targetChecklist) {
                    await pushService.sendChecklistSectorAlarm({
                        tenantId,
                        sectorId: sectorId || targetChecklist.sector_id,
                        sectorName: sectorName || targetChecklist.sectors?.name || 'Cozinha',
                        checklist: targetChecklist,
                        scheduleTime: new Date().toLocaleTimeString('pt-BR', { timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit' }),
                        items: targetChecklist.checklist_items || [],
                        isTest: true,
                        targetEndpoint: endpoint || null
                    });
                }
            } catch (e) {
                console.error('[PushAPI] Erro ao disparar snooze de checklist:', e);
            }
        }, waitMs);

        return res.json({ ok: true, snoozedMinutes: delayMinutes });
    } catch (err) {
        return res.status(500).json({ ok: false, error: err.message });
    }
});

export default router;

