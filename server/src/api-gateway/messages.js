import express from 'express';
import sessionManager, { isInstanceAllowedForNode } from '../session-manager/index.js';
import { supabase, resolveTargetJid } from '../supabase.js';
import realtime from '../realtime-publisher/index.js';
import AutomationWorker from '../automation-worker/agent.js';
import { pauseAiImmediatelyForHumanOperator } from '../automation-worker/human-pause.js';
import { formatAudioTranscriptForAi } from '../automation-worker/audio-transcriber.js';
import { isInternalSystemNotificationMessage } from '../automation-worker/domain-capabilities.js';
import { syncContactNameIfMissing } from '../automation-worker/contact-name-memory.js';
import { syncContactAutoLabelsFromConversationPdv } from '../automation-worker/contact-auto-labels.js';
import { classifyPdvKdsAutomationMessage, processPdvKdsLifecycleEvent } from '../automation-worker/pdv-kds-lifecycle.js';
import { forwardInternalInstanceRequest, ALPHA_INSTANCES, DEFAULT_ALPHA_URL } from './external-message-routing.js';

export function createMessagesRouter(deps = {}) {
    const worker = deps.automationWorker || AutomationWorker;
    const router = express.Router();

const requireTenant = async (req, res, next) => {
    const tenantId = req.headers['x-tenant-id'];
    if (!tenantId) return res.status(400).json({ error: 'x-tenant-id header missing' });
    req.tenantId = tenantId;
    next();
};

router.post(['/', '/send', '/messages/send', '/sendText', '/send-text'], requireTenant, async (req, res) => {
    const { instanceId, text, contactPhone, conversationId, senderType, is_automation, sender_type } = req.body;
    const tenantId = req.tenantId;
    const isAuto = senderType === 'automation' || is_automation === true || sender_type === 'automation';

    if (isAuto) {
        console.log(`[API Gateway] [messages/send] 📨 Disparo de Automação Recebido | Instância: ${instanceId} | Destino: ${contactPhone} | Conversa: ${conversationId}`);
    }

    try {
        if (!instanceId || !text || !contactPhone || !conversationId) {
            if (isAuto) console.warn(`[API Gateway] [messages/send] ❌ Falha 400: Parâmetros obrigatórios ausentes | Instância: ${instanceId}`);
            return res.status(400).json({ error: 'Missing required parameters' });
        }

        // Encaminha ao worker detentor caso a instância pertença a outro nó (alpha-worker vs production-worker)
        if (await forwardInternalInstanceRequest(req, res, instanceId)) {
            return;
        }

        const isAllowedOnThisNode = isInstanceAllowedForNode(instanceId, tenantId);
        let sock = isAllowedOnThisNode ? sessionManager.getSocket(instanceId, true) : null;
        
        // Anti-Bug: Se o socket estiver no meio do boot (deploy/restart), aguarda
        if (isAllowedOnThisNode && !sock && sessionManager.connectingState.has(instanceId)) {
            console.log(`[API Gateway] [messages/send] Segurando req de envio. Aguardando socket conectar: ${instanceId}`);
            try {
                sock = await sessionManager.connectingState.get(instanceId);
            } catch (e) {}
        }
        
        // 1. Verificação prévia de fast-fail no banco de dados para instâncias desconectadas/offline
        const { data: instCheck } = await supabase
            .from('whatsapp_instances')
            .select('status, last_error, display_name')
            .eq('id', instanceId)
            .maybeSingle();

        const isDisconnected = instCheck && 
            ['offline', 'logged_out', 'blocked_12h', 'disconnected', 'paused', 'close', 'closed'].includes(instCheck.status);

        if (isDisconnected) {
            console.log(`[API Gateway] [messages/send] Fast-Fail 400 (instância inativa/desconectada): Instância ${instanceId} ("${instCheck?.display_name || instanceId}") está desconectada no banco (status: ${instCheck?.status || 'desconhecido'}).`);
            return res.status(400).json({
                ok: false,
                error: `Instância WhatsApp "${instCheck?.display_name || instanceId}" está desconectada (${instCheck?.last_error || 'requer nova conexão/pareamento'}). Por favor, reconecte-a para enviar mensagens.`,
                code: 'INSTANCE_DISCONNECTED',
                instance_id: instanceId,
                status: instCheck?.status || 'disconnected',
                last_error: instCheck?.last_error || null
            });
        }

        // Auto-cadastra o nome do cliente se a mensagem enviada trouxer o nome e o contato ainda estiver sem nome
        if (text && contactPhone) {
            syncContactNameIfMissing({
                supabase,
                tenantId,
                instanceId,
                phone: contactPhone,
                text,
                blockedNames: instCheck?.display_name ? [instCheck.display_name] : []
            }).catch(() => {});
        }

        // Se o socket não existe na memória e pertence a este nó, tenta acordar rapidamente
        if (!sock && isAllowedOnThisNode) {
            const delays = [0, 800];
            for (let attempt = 0; attempt < delays.length; attempt++) {
                if (delays[attempt] > 0) {
                    await new Promise(r => setTimeout(r, delays[attempt]));
                }
                sock = await sessionManager.getSocketOrWake(tenantId, instanceId, true);
                if (sock) break;
            }
        }

        if (!sock) {
            // Enfileira no outbox resiliente (wa_outgoing_messages) para envio assíncrono pelo nó responsável
            const cleanPhone = String(contactPhone).replace(/\D/g, '');
            const targetJid = cleanPhone.includes('@') ? cleanPhone : `${cleanPhone}@s.whatsapp.net`;
            const queued = await sessionManager.enqueueMessage(instanceId, {
                targetJid,
                type: 'text',
                content: { text },
                options: { isAutomation: isAuto }
            });

            return res.json({
                ok: true,
                data: {
                    key: { remoteJid: targetJid, fromMe: true, id: `EDGE_${queued?.id?.replace(/-/g, '') || Date.now()}` },
                    messageTimestamp: Math.floor(Date.now() / 1000)
                },
                status: 'PENDING'
            });
        }
        
        const remoteJid = await resolveTargetJid(sock, contactPhone, tenantId);
        const dbSenderType = isAuto ? 'automation' : 'human';

        let msgResult = null;
        let queuedFallbackId = null;
        try {
            msgResult = await sock.sendMessage(
                remoteJid,
                { text },
                isAuto ? { isAutomation: true } : { isHuman: true }
            );
        } catch (sendErr) {
            console.warn(`[API Gateway] [messages/send] Aviso na 1ª tentativa (${sendErr.message}). Delegando ao Outbox Resiliente...`);
            const queued = await sessionManager.enqueueMessage(instanceId, {
                targetJid: remoteJid,
                type: 'text',
                content: { text },
                options: { isAutomation: isAuto, forceQueue: true, isFallback: true }
            });
            queuedFallbackId = `EDGE_${queued?.id?.replace(/-/g, '') || Date.now()}`;
        }

        if (isAuto && msgResult?.key?.id) {
            console.log(`[API Gateway] [messages/send] ✅ Sucesso no Envio de Automação | Instância: ${instanceId} | Destino: ${remoteJid} | MsgID: ${msgResult?.key?.id}`);
        }

        try {
            const { EventProcessor } = await import('../event-processor/index.js');
            if (EventProcessor && msgResult?.key?.id) {
                if (isAuto) {
                    if (!EventProcessor.automationMessagesCache) EventProcessor.automationMessagesCache = new Map();
                    EventProcessor.automationMessagesCache.set(`${instanceId}_${msgResult.key.id}`, true);
                    setTimeout(() => EventProcessor.automationMessagesCache.delete(`${instanceId}_${msgResult.key.id}`), 300000).unref?.();
                } else {
                    if (!EventProcessor.humanMessagesCache) EventProcessor.humanMessagesCache = new Map();
                    EventProcessor.humanMessagesCache.set(`${instanceId}_${msgResult.key.id}`, true);
                    setTimeout(() => EventProcessor.humanMessagesCache.delete(`${instanceId}_${msgResult.key.id}`), 300000).unref?.();
                }
            }
        } catch(e) {}

        const { data: savedMsg, error: dbError } = await supabase.from('messages').insert({
            tenant_id: tenantId,
            instance_id: instanceId,
            conversation_id: conversationId,
            direction: 'outbound',
            message_type: 'text',
            status: msgResult?.key?.id ? 'sent' : 'pending',
            text_content: text,
            whatsapp_message_id: msgResult?.key?.id || queuedFallbackId,
            sender_type: dbSenderType,
            raw_payload: msgResult || { fallback_outbox: true, enqueued_at: new Date().toISOString() }
        }).select('*').single();

        if (dbError) throw dbError;

        // Buscar status atual da conversa para garantir que ticket ativo é aberto se estivesse resolvido/fechado
        const { data: convData } = await supabase
            .from('conversations')
            .select('status, ai_paused')
            .eq('id', conversationId)
            .single();

        let nextStatus = convData?.status || 'open';
        if (!isAuto && (convData?.status === 'resolved' || convData?.status === 'closed' || convData?.status === 'snoozed')) {
            nextStatus = convData?.ai_paused ? 'open' : 'bot';
        }

        if (!isAuto) {
            await pauseAiImmediatelyForHumanOperator({
                supabase,
                AutomationWorker,
                tenantId,
                instanceId,
                conversationId,
                jid: remoteJid,
                reason: 'envio_humano_api'
            });

            await supabase.from('conversations').update({
                updated_at: new Date().toISOString(),
                unread_count: 0,
                status: 'open',
                ai_paused: true,
                ai_paused_manually: true
            }).eq('id', conversationId);
        } else {
            // Automação: apenas atualiza timestamp sem alterar o status da conversa (NÃO reabre ticket)
            await supabase.from('conversations').update({
                updated_at: new Date().toISOString()
            }).eq('id', conversationId);

            // Se for mensagem automática do PDV/KDS, atualiza ciclo de vida (active_order / courier_profile) e etiquetas automáticas
            if (typeof text === 'string' && classifyPdvKdsAutomationMessage(text).isAutomation) {
                processPdvKdsLifecycleEvent({
                    supabase,
                    realtime,
                    tenantId,
                    instanceId,
                    conversationId,
                    phone: contactPhone,
                    jid: remoteJid,
                    text,
                    timestamp: new Date()
                }).catch(() => {});
            } else if (typeof text === 'string' && /Segue\s+seu\s+pedido/i.test(text)) {
                syncContactAutoLabelsFromConversationPdv({
                    supabase,
                    tenantId,
                    conversationId
                }).catch(() => {});
            }
        }

        await realtime.publishInboxEvent(tenantId, 'message.new_outbound', {
            message: savedMsg,
            conversation_id: conversationId
        });

        res.json({ ok: true, messageId: savedMsg.id });
    } catch (e) {
        const errMessage = e?.message || (typeof e === 'string' ? e : (e ? JSON.stringify(e) : 'Erro interno desconhecido ao processar envio'));
        console.error("[API Gateway] [messages/send] Erro disparando msg:", errMessage);
        res.status(500).json({ error: errMessage });
    }
});

router.get('/conversations/:conversationId/messages', requireTenant, async (req, res) => {
    try {
        const { conversationId } = req.params;
        const { data, error } = await supabase
            .from('messages')
            .select('*')
            .eq('conversation_id', conversationId)
            .order('timestamp', { ascending: false })
            .limit(100);
            
        if(error) throw error;
        res.json(data.reverse());
    } catch(e) {
        res.status(500).json({ error: e.message });
    }
});

// --- SISTEMA DE RATE-LIMITING E CONTROLE DE FLOOD PARA HISTÓRICO META ---
const historyRequestCooldowns = new Map(); // Map<string, number>
const HISTORY_COOLDOWN_MS = 20 * 1000; // 20 segundos por conversa para proteger conta de banimento

router.post('/conversations/:conversationId/sync-history', requireTenant, async (req, res) => {
    try {
        const { conversationId } = req.params;
        const tenantId = req.tenantId;
        let { instanceId } = req.body;
        const isUuid = (val) => typeof val === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(val);

        if (instanceId && !isUuid(instanceId)) {
            const { data: instByName } = await supabase
                .from('whatsapp_instances')
                .select('id')
                .eq('tenant_id', tenantId)
                .eq('display_name', instanceId)
                .maybeSingle();
            if (instByName?.id) {
                instanceId = instByName.id;
                req.body.instanceId = instanceId;
            }
        }

        if (!instanceId && conversationId && isUuid(conversationId)) {
            const { data: convInst } = await supabase
                .from('conversations')
                .select('instance_id')
                .eq('id', conversationId)
                .maybeSingle();
            if (convInst?.instance_id) {
                instanceId = convInst.instance_id;
                req.body.instanceId = instanceId;
            }
        }

        if (!instanceId) return res.status(400).json({ error: 'instanceId is required' });

        // Encaminha ao worker detentor caso a instância pertença a outro nó (alpha-worker vs production-worker)
        if (await forwardInternalInstanceRequest(req, res, instanceId, { forwardAllStatuses: true, timeoutMs: 25000 })) {
            return;
        }

        let sock = sessionManager.getSocket(instanceId);
        
        // Anti-Bug: Se o socket estiver no meio do boot (deploy/restart), aguarda
        if (!sock && sessionManager.connectingState.has(instanceId)) {
            console.log(`[Sync-History API] Segurando req. Aguardando socket conectar: ${instanceId}`);
            sock = await sessionManager.connectingState.get(instanceId);
        }
        
        // Se o socket não existe na memória, tenta obter de forma resiliente
        if (!sock) {
             console.log(`[Sync-History API] Obtendo socket para sync: ${instanceId}`);
             try {
                 sock = await sessionManager.getSocketOrWake(tenantId, instanceId, true);
             } catch (e) {
                 return res.status(400).json({ error: 'WhatsApp socket offline para esta instancia.' });
             }
        }
        
        if (!sock) return res.status(400).json({ error: 'Socket offline ou não autenticado para esta instancia' });

        // Identifica a conversa / contato / JID no Supabase
        let convData = null;
        let contactUuid = null;
        let contactPhone = null;
        let contactJid = null;

        if (conversationId && conversationId !== 'undefined' && conversationId !== 'null') {
            const { data: conv } = await supabase
                .from('conversations')
                .select('id, contact_id, contacts(id, phone, whatsapp_jid)')
                .eq('id', conversationId)
                .eq('tenant_id', tenantId)
                .maybeSingle();

            if (conv) {
                convData = conv;
                contactUuid = conv.contact_id || conv.contacts?.id;
                contactPhone = conv.contacts?.phone;
                contactJid = conv.contacts?.whatsapp_jid;
            } else {
                // Fallback: conversationId pode ser contact_id UUID ou telefone
                const cleanInput = String(conversationId).replace(/\D/g, '');
                const { data: contact } = await supabase
                    .from('contacts')
                    .select('id, phone, whatsapp_jid')
                    .eq('tenant_id', tenantId)
                    .or(`id.eq.${conversationId},phone.eq.${cleanInput}`)
                    .limit(1)
                    .maybeSingle();

                if (contact) {
                    contactUuid = contact.id;
                    contactPhone = contact.phone;
                    contactJid = contact.whatsapp_jid;
                }
            }
        }

        let rawJid = contactJid || (contactPhone ? `${contactPhone.replace(/\D/g, '')}@s.whatsapp.net` : null);
        if (!rawJid) {
            return res.status(400).json({ error: 'Telefone ou JID do contato não encontrado para sincronização.' });
        }

        const jid = await resolveTargetJid(sock, rawJid, tenantId);

        // --- SISTEMA ANTI-LOOP E RATE-LIMITING SUAVE (PROTEÇÃO META/WHATSAPP) ---
        const cooldownKey = `${tenantId}_${jid}`;
        const now = Date.now();
        const lastRequestedAt = historyRequestCooldowns.get(cooldownKey) || 0;
        const timeSinceLast = now - lastRequestedAt;

        if (timeSinceLast < HISTORY_COOLDOWN_MS) {
            console.log(`[Sync-History] Rate-limit suave ativo para ${jid} (${Math.round(timeSinceLast / 1000)}s atrás). Retornando 200 para proteger a conta.`);
            return res.json({
                ok: true,
                conversationId,
                synced: true,
                cached: true,
                message: "Uma busca de histórico já foi despachada para o WhatsApp recentemente. As mensagens chegarão em instantes."
            });
        }

        // Registrar timestamp do cooldown
        historyRequestCooldowns.set(cooldownKey, now);

        // Limpeza de cache de cooldowns antigo
        if (historyRequestCooldowns.size > 1000) {
            const expireThreshold = now - (60 * 1000);
            for (const [k, t] of historyRequestCooldowns.entries()) {
                if (t < expireThreshold) historyRequestCooldowns.delete(k);
            }
        }

        // Identifica todos os IDs de conversa do contato para buscar mensagens âncora
        let allConvIds = conversationId ? [conversationId] : [];
        if (contactUuid) {
            const { data: convList } = await supabase
                .from('conversations')
                .select('id')
                .eq('tenant_id', tenantId)
                .eq('contact_id', contactUuid);
            if (convList && convList.length > 0) {
                allConvIds = Array.from(new Set([...allConvIds, ...convList.map(c => c.id)]));
            }
        }

        // Busca mensagens existentes para encontrar o ponto de ancoragem ideal
        let oldestKey = null;
        let timestampSeconds = Math.floor(Date.now() / 1000);

        if (allConvIds.length > 0) {
            const { data: msgsList } = await supabase
                .from('messages')
                .select('id, whatsapp_message_id, raw_payload, timestamp, sender_type')
                .eq('tenant_id', tenantId)
                .in('conversation_id', allConvIds)
                .order('timestamp', { ascending: true })
                .limit(50);

            if (msgsList && msgsList.length > 0) {
                // Prioridade 1: Mensagem com raw_payload.key completo
                const msgWithKey = msgsList.find(m => m.raw_payload?.key?.id);
                if (msgWithKey) {
                    oldestKey = msgWithKey.raw_payload.key;
                    timestampSeconds = msgWithKey.raw_payload.messageTimestamp 
                        ? msgWithKey.raw_payload.messageTimestamp 
                        : Math.floor(new Date(msgWithKey.timestamp).getTime() / 1000);
                } else {
                    // Prioridade 2: Mensagem com whatsapp_message_id
                    const msgWithWaId = msgsList.find(m => m.whatsapp_message_id);
                    if (msgWithWaId) {
                        oldestKey = {
                            remoteJid: jid,
                            id: msgWithWaId.whatsapp_message_id,
                            fromMe: msgWithWaId.sender_type === 'human' || msgWithWaId.sender_type === 'agent'
                        };
                        timestampSeconds = Math.floor(new Date(msgWithWaId.timestamp).getTime() / 1000);
                    } else {
                        // Prioridade 3: Primeira mensagem encontrada
                        const firstMsg = msgsList[0];
                        oldestKey = {
                            remoteJid: jid,
                            id: firstMsg.whatsapp_message_id || firstMsg.id,
                            fromMe: firstMsg.sender_type === 'human' || firstMsg.sender_type === 'agent'
                        };
                        timestampSeconds = Math.floor(new Date(firstMsg.timestamp).getTime() / 1000);
                    }
                }
            }
        }

        // Fallback Seguro (0 mensagens locais): Ancora na data atual sem ID prévio
        if (!oldestKey) {
            oldestKey = {
                remoteJid: jid,
                fromMe: false,
                id: undefined
            };
            timestampSeconds = Math.floor(Date.now() / 1000);
        }

        try {
            console.log(`[Sync-History] [Tenant: ${tenantId}] [Instance: ${instanceId}] Solicitando histórico (50 msgs) para JID: ${jid} (Anchor: ${oldestKey?.id || 'RECENT_HEAD'}).`);
            
            if (typeof sock.fetchMessageHistory === 'function') {
                await sock.fetchMessageHistory(50, oldestKey, timestampSeconds);
            } else {
                console.warn(`[Sync-History] fetchMessageHistory não disponível no socket.`);
            }
            
            console.log(`[Sync-History] Pedido despachado suavemente para o WhatsApp. JID: ${jid}.`);
            
            return res.json({
                ok: true,
                conversationId,
                synced: true,
                message: "Busca de histórico despachada com sucesso. As mensagens anteriores aparecerão no chat conforme chegarem do WhatsApp."
            });
        } catch (fetchErr) {
             console.warn(`[Sync-History] Aviso no protocolo Baileys ao solicitar histórico para JID ${jid}:`, fetchErr?.message);
             return res.json({
                 ok: true,
                 conversationId,
                 synced: false,
                 message: "A solicitação foi enviada ao WhatsApp. Se houver histórico anterior no aparelho, ele será sincronizado em instantes."
             });
        }

    } catch(e) {
        console.error("Erro no sync-history", e);
        res.status(500).json({ error: e.message });
    }
});

router.post(['/cancel-ai', '/messages/cancel-ai'], requireTenant, async (req, res) => {
    try {
        const { conversationId, instanceId, remoteJid, contactId, reason } = req.body;

        await pauseAiImmediatelyForHumanOperator({
            supabase,
            AutomationWorker,
            tenantId: req.tenantId,
            instanceId: instanceId || null,
            conversationId,
            contactId,
            jid: remoteJid,
            reason: reason || 'pausa_manual'
        });
        
        res.json({ ok: true, message: 'IA abortada e pausada com sucesso' });
    } catch (e) {
        console.error('[Messages API] Erro ao cancelar IA:', e);
        res.status(500).json({ error: e.message });
    }
});

router.post(['/resume-ai', '/messages/resume-ai'], requireTenant, async (req, res) => {
    try {
        const tenantId = req.tenantId;
        const { conversationId, clearOnly } = req.body;
        if (!conversationId) {
            return res.status(400).json({ ok: false, error: 'conversationId é obrigatório.' });
        }

        const { data: conv } = await supabase
            .from('conversations')
            .select('id, instance_id, contact_id, ai_paused, contacts(id, phone, whatsapp_jid)')
            .eq('id', conversationId)
            .eq('tenant_id', tenantId)
            .maybeSingle();

        if (!conv || !conv.instance_id) {
            return res.json({ ok: true, triggered: false, reason: 'conversation_or_instance_not_found' });
        }

        if (await forwardInternalInstanceRequest(req, res, conv.instance_id)) {
            return;
        }

        const rawTarget = conv.contacts?.whatsapp_jid || conv.contacts?.phone;
        // Sempre limpa o lock de pausa humana em memória RAM imediatamente ao retomar,
        // mesmo que a empresa opere exclusivamente com Fluxos Typebot (0 robôs de IA).
        AutomationWorker.clearHumanPauseOverride?.(conversationId, rawTarget || null, conv.contact_id, conv.instance_id);

        if (clearOnly) {
            return res.json({ ok: true, cleared: true, triggered: false });
        }

        const [{ data: companyData }, { data: botsData }, { data: instData }, { data: recentMsgs }] = await Promise.all([
            supabase.from('companies').select('global_ai_enabled, settings').eq('id', tenantId).maybeSingle(),
            supabase.from('bots').select('*').eq('tenant_id', tenantId),
            supabase.from('whatsapp_instances').select('display_name, settings').eq('id', conv.instance_id).maybeSingle(),
            supabase.from('messages')
                .select('id, text_content, transcription, message_type, media_url, whatsapp_message_id, sender_type, direction, timestamp')
                .eq('tenant_id', tenantId)
                .eq('conversation_id', conversationId)
                .neq('sender_type', 'system')
                .order('timestamp', { ascending: false })
                .limit(5)
        ]);

        const lastMsg = recentMsgs && recentMsgs.length > 0 ? recentMsgs[0] : null;
        if (!lastMsg || (lastMsg.direction !== 'inbound' && lastMsg.sender_type !== 'client') || !String(lastMsg.text_content || lastMsg.transcription || '').trim()) {
            return res.json({ ok: true, cleared: true, triggered: false, reason: 'no_pending_inbound_message' });
        }

        const msgAgeMs = Date.now() - new Date(lastMsg.timestamp).getTime();
        if (Number.isNaN(msgAgeMs) || msgAgeMs > 30 * 60 * 1000) {
            return res.json({ ok: true, cleared: true, triggered: false, reason: 'inbound_message_too_old' });
        }

        const trailingInboundBurst = [];
        for (const m of (recentMsgs || [])) {
            const isClientInbound = m && (m.direction === 'inbound' || m.sender_type === 'client');
            if (!isClientInbound) break;
            const age = Date.now() - new Date(m.timestamp).getTime();
            if (Number.isNaN(age) || age > 30 * 60 * 1000) break;
            trailingInboundBurst.push(m);
        }
        trailingInboundBurst.reverse();

        const sock = await sessionManager.getSocketOrWake(tenantId, conv.instance_id, false).catch(() => null);
        if (!rawTarget) {
            return res.json({ ok: true, cleared: true, triggered: false, reason: 'missing_contact_jid' });
        }
        const jid = await resolveTargetJid(sock, rawTarget, tenantId);
        AutomationWorker.clearHumanPauseOverride?.(conversationId, jid, conv.contact_id, conv.instance_id);

        const formatBurstPart = (m) =>
            m?.transcription ? formatAudioTranscriptForAi(m.transcription) : String(m?.text_content || '').trim();
        const effectiveLastText = trailingInboundBurst.length > 1
            ? trailingInboundBurst.map(formatBurstPart).filter(Boolean).join('\n')
            : formatBurstPart(lastMsg);

        if (isInternalSystemNotificationMessage(effectiveLastText)) {
            return res.json({ ok: true, cleared: true, triggered: false, reason: 'internal_system_notification' });
        }

        // 1. Prioridade para o FlowEngine (Fluxos Typebot ativos na empresa)
        try {
            const { default: FlowEngine } = await import('../flow-runtime/index.js');
            const handledByFlow = await FlowEngine.processIncomingMessage({
                tenantId,
                instanceId: conv.instance_id,
                conversationId,
                jid,
                textMessage: effectiveLastText,
                mediaUrl: lastMsg.media_url || null,
                messageType: lastMsg.message_type || 'text',
                sock
            });
            if (handledByFlow) {
                return res.json({ ok: true, cleared: true, triggered: true, handledByFlow: true, botName: 'FlowEngine (Typebot)' });
            }
        } catch (flowErr) {
            console.warn('[Messages API] Aviso ao acionar FlowEngine no resume-ai:', flowErr?.message || flowErr);
        }

        const inboxOverrides = companyData?.settings?.inbox_ai_overrides;
        const hasInboxOverride = conv.instance_id && inboxOverrides && typeof inboxOverrides === 'object' && typeof inboxOverrides[conv.instance_id] === 'boolean';
        const effectiveAiEnabled = hasInboxOverride
            ? inboxOverrides[conv.instance_id]
            : (!companyData || companyData.global_ai_enabled !== false);

        if (!effectiveAiEnabled) {
            return res.json({ ok: true, cleared: true, triggered: false, reason: 'global_ai_disabled' });
        }

        const isOrchestratorBot = (bot) => {
            if (!bot) return false;
            const name = String(bot.name || '').toLowerCase();
            const role = String(bot.role || '').toLowerCase();
            const cat = String(bot.category || '').toLowerCase();
            return name.includes('(orquestrador)') || name.includes('orquestrador') || role === 'orquestrador' || cat === 'orquestrador';
        };

        const allBots = botsData || [];
        const orchestratorBot = allBots.find(b => isOrchestratorBot(b) && b.status === 'active');
        const eligibleSpecialists = allBots.filter(b =>
            !isOrchestratorBot(b) &&
            b.status === 'active' &&
            b.autoReply !== false &&
            Array.isArray(b.channels) &&
            b.channels.includes(conv.instance_id)
        );

        let selectedBot = null;
        if (eligibleSpecialists.length > 1) {
            selectedBot = await AutomationWorker.routeMessageToBot(
                eligibleSpecialists,
                lastMsg.text_content,
                tenantId,
                conversationId,
                orchestratorBot?.systemPrompt
            );
        } else if (eligibleSpecialists.length === 1) {
            selectedBot = eligibleSpecialists[0];
        } else if (orchestratorBot && Array.isArray(orchestratorBot.channels) && orchestratorBot.channels.includes(conv.instance_id)) {
            selectedBot = orchestratorBot;
        }

        if (!selectedBot) {
            return res.json({ ok: true, cleared: true, triggered: false, reason: 'no_active_bot_for_instance' });
        }

        await AutomationWorker.processMessage({
            tenantId,
            instanceId: conv.instance_id,
            conversationId,
            contactId: conv.contact_id,
            jid,
            phone: conv.contacts?.phone || String(jid).split('@')[0],
            textMessage: effectiveLastText,
            messageId: lastMsg.id,
            whatsappMessageId: lastMsg.whatsapp_message_id || null,
            messageType: lastMsg.message_type || 'text',
            mediaUrl: lastMsg.media_url || null,
            transcription: lastMsg.transcription || null,
            botId: selectedBot.id,
            botSettings: selectedBot,
            sock,
            botDelay: instData?.settings?.bot_delay ?? 5,
            botInstructions: instData?.settings?.bot_instructions || ''
        });

        return res.json({ ok: true, triggered: true, botName: selectedBot.name });
    } catch (e) {
        console.error('[Messages API] Erro ao retomar IA ativamente:', e);
        return res.status(500).json({ error: e.message });
    }
});

    router.post(['/resume-ai-bulk', '/messages/resume-ai-bulk'], requireTenant, async (req, res) => {
        try {
            const tenantId = req.tenantId;
            const body = req.body || {};
            const rawTargets = Array.isArray(body.targets) ? body.targets : [];
            const rawConvIds = Array.isArray(body.conversationIds) ? body.conversationIds : [];
            const rawInstIds = Array.isArray(body.instanceIds) ? body.instanceIds : [];

            const normalizedTargets = rawTargets.length > 0
                ? rawTargets
                : rawConvIds.map((id) => ({ conversationId: id }));

            const result = worker.clearHumanPauseOverrideBulk?.({ targets: normalizedTargets }) || { clearedKeys: 0 };

            // Repasse seguro entre Production Worker <-> Alpha Worker apenas 1 hop caso o lote toque instâncias remotas
            let remoteCleared = 0;
            if (!req.headers['x-api-owner-hop'] && normalizedTargets.length > 0) {
                const appEnv = String(process.env.APP_ENV || '').toLowerCase();
                const currentNodeId = String(process.env.NODE_ID || process.env.WORKER_NODE_ID || process.env.COOLIFY_CONTAINER_NAME || 'production-worker').toLowerCase();
                const isAlphaNode = appEnv === 'alpha' || appEnv === 'staging' || appEnv === 'homolog' || currentNodeId.includes('alpha') || currentNodeId.includes('homolog') || currentNodeId.includes('staging');
                const allInstIds = Array.from(new Set([
                    ...rawInstIds.filter(Boolean).map(String),
                    ...normalizedTargets.map((t) => t?.instanceId).filter(Boolean).map(String)
                ]));

                const needsAlphaHop = !isAlphaNode && (allInstIds.length === 0 || allInstIds.some((id) => ALPHA_INSTANCES.has(id)));
                const needsProdHop = isAlphaNode && (allInstIds.length === 0 || allInstIds.some((id) => !ALPHA_INSTANCES.has(id)));

                const targetOrigin = needsAlphaHop
                    ? new URL(process.env.ALPHA_API_URL || DEFAULT_ALPHA_URL).origin
                    : needsProdHop
                        ? new URL(process.env.PROD_API_URL || 'https://owckk0k8w8soo40w40owc4ss.69.62.92.212.sslip.io').origin
                        : null;

                if (targetOrigin) {
                    const controller = new AbortController();
                    const timeout = setTimeout(() => controller.abort(), 3500);
                    try {
                        const hopRes = await fetch(`${targetOrigin}${req.originalUrl || '/api/v1/messages/resume-ai-bulk'}`, {
                            method: 'POST',
                            headers: {
                                'content-type': 'application/json',
                                'x-tenant-id': tenantId,
                                'x-api-owner-hop': '1'
                            },
                            body: JSON.stringify({ targets: normalizedTargets, instanceIds: allInstIds }),
                            signal: controller.signal
                        });
                        if (hopRes.ok) {
                            const hopData = await hopRes.json().catch(() => null);
                            remoteCleared = Number(hopData?.clearedKeys || 0);
                        }
                    } catch (_) {}
                    finally {
                        clearTimeout(timeout);
                    }
                }
            }

            return res.json({
                ok: true,
                cleared: true,
                clearedCount: normalizedTargets.length,
                clearedKeys: Number(result.clearedKeys || 0) + remoteCleared
            });
        } catch (e) {
            console.error('[Messages API] Erro ao limpar travas em lote da IA:', e);
            return res.status(500).json({ ok: false, error: e.message });
        }
    });

    return router;
}

export default createMessagesRouter();
