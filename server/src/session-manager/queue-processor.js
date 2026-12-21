import { supabase, NODE_ID, retryWithBackoff, resolveTargetJid, resolveAndValidateTargetJid, isTransientSupabaseError } from '../supabase.js';
import { buildWhatsAppMessage, resolveOutboxSendTimeoutMs } from './message-builder.js';
import { classifyOutboxMessage, resolveOutboxMediaSpec } from './outbox-classifier.js';
import { runOutgoingReconciliation } from './reconciler.js';
import AutomationWorker from '../automation-worker/agent.js';
import { pauseAiImmediatelyForHumanOperator } from '../automation-worker/human-pause.js';
import { EventProcessor } from '../event-processor/index.js';
import { shouldAcceptStatusTransition } from '../event-processor/helpers.js';
import { getBrPhoneVariants } from '../utils/brPhone.js';
import {
    registerDispatchCacheEntry,
    generateSafeMessageId,
    DEFAULT_DISPATCH_CACHE_TTL_MS
} from './outbound-dispatch-registry.js';
import outboundDedupGuard, {
    checkDatabaseOutboundDuplicate,
    normalizeClientMessageId
} from './outbound-dedup-guard.js';
import { recordStructuredEvent } from '../diagnostics/telemetry.js';

export const OUTBOX_TTL_MS = 20 * 60 * 1000; // TTL estrito de 20 minutos (< 30min): impede acúmulo de horas/dias na fila
export const MAX_OUTBOX_BACKLOG_PER_INSTANCE = 80; // Teto estrito por instância: impede centenas de mensagens enfileiradas
export const MAX_SOCKET_WAIT_ATTEMPTS = 12; // Resiliência controlada a reconexões breves dentro da janela de 20 minutos
export const MAX_SEND_ATTEMPTS = 5; // Retentativas inteligentes de envio dentro da janela de 20 minutos

export function computeOutboxRetryDelayMs({
    attempts = 0,
    isOperator = false,
    isCryptoErr = false,
    isSocketWait = false
} = {}) {
    const safeAttempts = Math.max(0, Number(attempts) || 0);
    if (isCryptoErr) {
        return Math.min(Math.round(1000 * Math.pow(1.6, safeAttempts)), 8000);
    }
    if (isSocketWait) {
        return isOperator
            ? Math.min(Math.round(1500 * Math.pow(1.45, safeAttempts)), 20000)
            : Math.min(Math.round(3000 * Math.pow(1.45, safeAttempts)), 30000);
    }
    return isOperator
        ? Math.min(Math.round(1500 * Math.pow(1.5, safeAttempts)), 15000)
        : Math.min(Math.round(3500 * Math.pow(1.5, safeAttempts)), 25000);
}

class QueueProcessor {
    constructor() {
        this.activeProcessors = new Set();
        this.pendingTriggers = new Set();
        this.running = false;
        this.timer = null;
        this.socketStallAlertAt = new Map();
    }

    async logOutboxIssueToDevLogger({
        tenantId = null,
        instanceId = null,
        outboxId = null,
        chatJid = null,
        level = 'error',
        errorCode = 'OUTBOX_FAILED',
        reason = 'Falha no envio da fila WhatsApp',
        attempts = 0,
        ageSeconds = null,
        supabaseClient = supabase
    } = {}) {
        const nowIso = new Date().toISOString();
        const resolvedTenant = tenantId || '00000000-0000-0000-0000-000000000000';
        const logMsg = `[Outbox Baileys • ${errorCode}] ${reason}${chatJid ? ` (Destino: ${chatJid})` : ''}`;

        try {
            recordStructuredEvent({
                event: level === 'warn' ? 'OUTBOX_QUEUE_WARNING' : 'OUTBOX_DELIVERY_FAILURE',
                instanceId,
                direction: 'outbound',
                details: {
                    outboxId,
                    chatJid,
                    errorCode,
                    reason,
                    attempts,
                    ageSeconds
                }
            });
        } catch {}

        try {
            await supabaseClient.from('system_logs').insert([{
                type: 'WhatsApp Outbox',
                level,
                message: logMsg,
                payload: {
                    source: 'wa_outbox_queue_processor',
                    instance_id: instanceId,
                    outbox_id: outboxId,
                    chat_jid: chatJid,
                    error_code: errorCode,
                    reason,
                    attempts,
                    age_seconds: ageSeconds,
                    ttl_minutes: Math.round(OUTBOX_TTL_MS / 60000),
                    node_id: NODE_ID
                },
                company_id: resolvedTenant,
                tenant_id: resolvedTenant,
                created_at: nowIso
            }]);
        } catch {}
    }

    registerDispatchCache(instanceId, whatsappMessageId, classification, epClass = EventProcessor) {
        registerDispatchCacheEntry({
            instanceId,
            whatsappMessageId,
            classification,
            EventProcessor: epClass,
            ttlMs: DEFAULT_DISPATCH_CACHE_TTL_MS
        });
    }

    start() {
        if (this.running) return;
        this.running = true;
        console.log(`[QueueProcessor] Iniciado processador de filas de outbox para o NODE_ID: ${NODE_ID} (TTL estrito: 20min | Cap: ${MAX_OUTBOX_BACKLOG_PER_INSTANCE}/instância)`);
        
        // Limpeza de contingência inicial: expira mensagens com mais de 20 minutos e aplica teto anti-acúmulo
        this.cleanupExpiredMessages().catch(() => {});

        // Auto-recuperação inicial de mensagens presas
        this.reconcileStuckProcessingMessages().catch(() => {});

        // Inicia o loop de processamento
        this.loop();

        // Limpeza periódica de contingência (TTL 20min) e reconciliação a cada 35 segundos
        this.maintenanceInterval = setInterval(() => {
            if (this.running && !process.env.NODE_TEST_CONTEXT) {
                this.cleanupExpiredMessages().catch(() => {});
                this.reconcileStuckProcessingMessages().catch(() => {});
                runOutgoingReconciliation().catch(() => {});
            }
        }, 35000);
        this.maintenanceInterval.unref?.();
    }

    /**
     * Limpa e expira automaticamente mensagens acumuladas na fila há mais de 20 minutos (< 30min)
     * e impede acúmulo de centenas de itens por instância.
     */
    async cleanupExpiredMessages() {
        try {
            const ttlCutoffIso = new Date(Date.now() - OUTBOX_TTL_MS).toISOString();
            const ttlMinutes = Math.round(OUTBOX_TTL_MS / 60000);
            const ttlErrorReason = `Expirada por tempo limite máximo de fila (> ${ttlMinutes}min) - Envio tardio cancelado`;
            const { data: expired } = await supabase
                .from('wa_outgoing_messages')
                .update({
                    status: 'failed',
                    last_error: ttlErrorReason
                })
                .in('status', ['pending', 'processing'])
                .lte('created_at', ttlCutoffIso)
                .lte('scheduled_at', ttlCutoffIso)
                .select('id, tenant_id, instance_id, chat_jid, message_type, body, options, attempts, created_at');

            if (expired && expired.length > 0) {
                console.warn(`[QueueProcessor/TTL] ⏱️ Expiradas e canceladas ${expired.length} mensagens antigas (> ${ttlMinutes}min) da fila de outbox.`);
                for (const expRow of expired) {
                    await this.markOutboxFailureInMessages(expRow, ttlErrorReason, 'OUTBOX_TTL_EXPIRED');
                }
            }

            // Proteção Anti-Acúmulo: impede que qualquer instância empilhe centenas de mensagens pendentes
            await this.enforceBacklogCapPerInstance().catch(() => {});

            // Limpeza preventiva de mensagens antigas finalizadas (> 7 dias) para manter a tabela leve
            const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
            await supabase
                .from('wa_outgoing_messages')
                .delete()
                .in('status', ['sent', 'failed'])
                .lte('created_at', sevenDaysAgo);

            // Housekeeping automático a cada 6 horas para impedir acúmulo em wa_incoming_messages e logs técnicos
            const nowMs = Date.now();
            if (!this.lastTelemetryPruneAt || (nowMs - this.lastTelemetryPruneAt) > 6 * 60 * 60 * 1000) {
                this.lastTelemetryPruneAt = nowMs;
                const threeDaysAgo = new Date(nowMs - 3 * 24 * 60 * 60 * 1000).toISOString();
                await Promise.allSettled([
                    supabase.from('wa_incoming_messages').delete().lte('created_at', threeDaysAgo),
                    supabase.from('system_logs').delete().lte('created_at', sevenDaysAgo),
                    supabase.from('wa_instance_monitoring_logs').delete().lte('created_at', sevenDaysAgo),
                    supabase.from('wa_connection_events').delete().lte('created_at', sevenDaysAgo)
                ]);
            }
        } catch (err) {
            if (!isTransientSupabaseError(err)) {
                console.warn(`[QueueProcessor/TTL] Aviso ao limpar mensagens expiradas:`, err.message);
            }
        }
    }

    async enforceBacklogCapPerInstance(supabaseClient = supabase) {
        const ttlCutoffIso = new Date(Date.now() - OUTBOX_TTL_MS).toISOString();
        const { data: pendingRows, error } = await supabaseClient
            .from('wa_outgoing_messages')
            .select('id, tenant_id, instance_id, chat_jid, message_type, body, options, priority, attempts, created_at')
            .eq('status', 'pending')
            .gt('created_at', ttlCutoffIso)
            .order('priority', { ascending: true })
            .order('created_at', { ascending: false })
            .limit(600);

        if (error || !Array.isArray(pendingRows) || pendingRows.length <= MAX_OUTBOX_BACKLOG_PER_INSTANCE) {
            return 0;
        }

        const byInstance = new Map();
        for (const row of pendingRows) {
            if (!row.instance_id) continue;
            const list = byInstance.get(row.instance_id) || [];
            list.push(row);
            byInstance.set(row.instance_id, list);
        }

        let prunedTotal = 0;
        for (const [instId, rows] of byInstance.entries()) {
            if (rows.length <= MAX_OUTBOX_BACKLOG_PER_INSTANCE) continue;
            const overflowRows = rows.slice(MAX_OUTBOX_BACKLOG_PER_INSTANCE);
            const overflowIds = overflowRows.map((r) => r.id);
            const overflowReason = `Fila da instância excedeu o limite de segurança (${MAX_OUTBOX_BACKLOG_PER_INSTANCE} itens). Mensagem mais antiga cancelada para impedir represamento.`;
            await supabaseClient
                .from('wa_outgoing_messages')
                .update({
                    status: 'failed',
                    last_error: overflowReason
                })
                .in('id', overflowIds)
                .eq('status', 'pending');

            for (const ovRow of overflowRows) {
                prunedTotal++;
                await this.markOutboxFailureInMessages(ovRow, overflowReason, 'OUTBOX_BACKLOG_OVERFLOW');
            }
            console.error(`[QueueProcessor/BacklogCap] 🚨 Instância ${instId} excedeu ${MAX_OUTBOX_BACKLOG_PER_INSTANCE} itens pendentes. ${overflowRows.length} mensagens antigas canceladas e reportadas ao DevLogger.`);
        }
        return prunedTotal;
    }

    /**
     * Auto-cura para mensagens que ficaram presas em status 'processing'
     * (ex: após reboot do servidor ou falha silenciosa de processo anterior)
     */
    async reconcileStuckProcessingMessages() {
        try {
            const ttlCutoffIso = new Date(Date.now() - OUTBOX_TTL_MS).toISOString();
            const twoMinutesAgo = new Date(Date.now() - 2 * 60 * 1000).toISOString();
            const ttlMinutes = Math.round(OUTBOX_TTL_MS / 60000);

            // Mensagens presas em processing com mais de 20 minutos expiram imediatamente
            const orphanReason = `Expirada em processamento órfão (> ${ttlMinutes}min)`;
            const { data: orphanExpired } = await supabase
                .from('wa_outgoing_messages')
                .update({
                    status: 'failed',
                    last_error: orphanReason
                })
                .eq('status', 'processing')
                .lte('created_at', ttlCutoffIso)
                .select('id, tenant_id, instance_id, chat_jid, message_type, body, options, attempts, created_at');

            if (Array.isArray(orphanExpired) && orphanExpired.length > 0) {
                for (const orphRow of orphanExpired) {
                    await this.markOutboxFailureInMessages(orphRow, orphanReason, 'OUTBOX_ORPHAN_EXPIRED');
                }
            }

            // Mensagens recentes entre 2 e 20 minutos são recuperadas se attempts < MAX_SEND_ATTEMPTS
            const { data: stuckMsgs, error } = await supabase
                .from('wa_outgoing_messages')
                .select('id, tenant_id, instance_id, chat_jid, message_type, body, options, attempts, last_error, created_at')
                .eq('status', 'processing')
                .gt('created_at', ttlCutoffIso)
                .lte('created_at', twoMinutesAgo)
                .limit(50);

            if (error || !stuckMsgs || stuckMsgs.length === 0) return;

            console.log(`[QueueProcessor/SelfHealing] 🩹 Auto-recuperando ${stuckMsgs.length} mensagens presas em status 'processing'...`);
            for (const s of stuckMsgs) {
                const currentAttempts = s.attempts || 0;
                const newStatus = currentAttempts >= MAX_SEND_ATTEMPTS ? 'failed' : 'pending';
                const stuckReason = currentAttempts >= MAX_SEND_ATTEMPTS
                    ? (s.last_error || 'Limite de tentativas atingido (Presa em processing)')
                    : 'Recuperado de processamento órfão por auto-cura';
                await supabase
                    .from('wa_outgoing_messages')
                    .update({
                        status: newStatus,
                        scheduled_at: new Date().toISOString(),
                        last_error: stuckReason
                    })
                    .eq('id', s.id)
                    .eq('status', 'processing');
                if (newStatus === 'failed') {
                    await this.markOutboxFailureInMessages(s, stuckReason, 'OUTBOX_MAX_ATTEMPTS');
                }
            }
        } catch (e) {
            if (!isTransientSupabaseError(e)) {
                console.warn(`[QueueProcessor/SelfHealing] Aviso na recuperação de mensagens presas:`, e.message);
            }
        }
    }

    stop() {
        this.running = false;
        if (this.timer) {
            clearTimeout(this.timer);
            this.timer = null;
        }
    }

    /**
     * Dispara o processamento imediato da fila para uma instância específica (Fast-Trigger)
     */
    trigger(tenantId, instanceId) {
        if (!instanceId || !this.running) return;
        if (this.activeProcessors.has(instanceId)) {
            this.pendingTriggers.add(instanceId);
            return;
        }

        this.activeProcessors.add(instanceId);
        this.processInstanceQueue(tenantId, instanceId)
            .catch(err => {
                console.warn(`[QueueProcessor/Trigger] Aviso ao processar trigger imediato para ${instanceId}:`, err.message);
            })
            .finally(() => {
                this.activeProcessors.delete(instanceId);
                if (this.pendingTriggers.has(instanceId)) {
                    this.pendingTriggers.delete(instanceId);
                    this.trigger(tenantId, instanceId);
                }
            });
    }

    async loop() {
        if (!this.running) return;

        let hadPendingWork = false;
        try {
            const currentNodeId = String(NODE_ID).trim();
            const { default: sessionManager, isInstanceAllowedForNode } = await import('./index.js');

            // 1. Consulta leve e cirúrgica: verifica apenas se existem mensagens prontas para envio no outbox
            const tenMinutesAgo = new Date(Date.now() - OUTBOX_TTL_MS).toISOString();
            const nowIso = new Date().toISOString();
            const pendingOutboxRes = await retryWithBackoff(async () => {
                const { data, error } = await supabase
                    .from('wa_outgoing_messages')
                    .select('instance_id, tenant_id')
                    .eq('status', 'pending')
                    .gte('created_at', tenMinutesAgo)
                    .lte('scheduled_at', nowIso)
                    .limit(60);
                if (error) throw error;
                return data || [];
            });

            if (pendingOutboxRes && pendingOutboxRes.length > 0) {
                // Filtra apenas instâncias permitidas para este nó que realmente têm mensagens pendentes
                const candidateRowsByInst = new Map();
                for (const row of pendingOutboxRes) {
                    if (!row.instance_id) continue;
                    if (!isInstanceAllowedForNode(row.instance_id, row.tenant_id)) continue;
                    if (!candidateRowsByInst.has(row.instance_id)) {
                        candidateRowsByInst.set(row.instance_id, row);
                    }
                }

                if (candidateRowsByInst.size > 0) {
                    hadPendingWork = true;
                    const targetInstanceIds = Array.from(candidateRowsByInst.keys());
                    const instancesRes = await retryWithBackoff(async () => {
                        const { data, error } = await supabase
                            .from('whatsapp_instances')
                            .select('id, tenant_id, status, assigned_node_id, lease_until')
                            .in('id', targetInstanceIds);
                        if (error) throw error;
                        return data || [];
                    });

                    const instMap = new Map();
                    for (const inst of (instancesRes || [])) {
                        instMap.set(inst.id, inst);
                    }

                    const now = new Date();
                    for (const [instanceId, row] of candidateRowsByInst.entries()) {
                        const inst = instMap.get(instanceId) || {
                            id: instanceId,
                            tenant_id: row.tenant_id,
                            assigned_node_id: null,
                            lease_until: null
                        };
                        const tenantId = inst.tenant_id || row.tenant_id;

                        const assignedNodeId = inst.assigned_node_id ? String(inst.assigned_node_id).trim() : null;
                        const isLockedByOther = assignedNodeId && assignedNodeId !== currentNodeId && inst.lease_until && new Date(inst.lease_until) > now;

                        // Se a instância está sob lease ativo de outro worker, este nó não deve processá-la
                        if (isLockedByOther) continue;

                        // Se já houver um processador rodando para esta instância, pula para não enviar em paralelo
                        if (this.activeProcessors.has(instanceId)) continue;

                        this.activeProcessors.add(instanceId);
                        this.processInstanceQueue(tenantId, instanceId).finally(() => {
                            this.activeProcessors.delete(instanceId);
                        });
                    }
                }
            }
        } catch (err) {
            if (isTransientSupabaseError(err) || (err.message && (err.message.includes('fetch failed') || err.message.includes('timeout') || err.message.includes('Timeout') || err.message.includes('Network') || err.message.includes('CircuitBreaker') || err.message.includes('schema cache')))) {
                console.info(`[QueueProcessor/Loop] Oscilação temporária de rede/schema no loop de outbox. Auto-recuperando...`);
            } else {
                console.error(`[QueueProcessor/Loop] Erro no loop de outbox:`, err.message || err);
            }
        }

        // Agenda a próxima execução com intervalo adaptativo ágil (900ms se havia trabalho ativo, 2.0s em repouso)
        const nextDelay = hadPendingWork ? 900 : 2000;
        this.timer = setTimeout(() => this.loop(), nextDelay);
    }

    async processInstanceQueue(tenantId, instanceId) {
        const { default: sessionManager } = await import('./index.js');
        const currentNodeId = String(NODE_ID).trim();
        const hasLocalSession = sessionManager.sessions.has(instanceId);

        // Se este nó não possui a sessão em RAM local, verifica no banco se ela pertence a outro nó ativo
        if (!hasLocalSession) {
            const { data: instCheck } = await supabase
                .from('whatsapp_instances')
                .select('assigned_node_id, lease_until, status')
                .eq('id', instanceId)
                .maybeSingle();

            const assignedNodeId = instCheck?.assigned_node_id ? String(instCheck.assigned_node_id).trim() : null;
            const now = new Date();
            const isLockedByOther = assignedNodeId && assignedNodeId !== currentNodeId && instCheck?.lease_until && new Date(instCheck.lease_until) > now;

            // Se outro nó ativo detém a posse da instância com lease válido, não interceptar a fila neste nó
            if (isLockedByOther) {
                console.log(`[QueueProcessor] Instância ${instanceId} está sob lock ativo do nó '${assignedNodeId}'. O envio do outbox será realizado pelo nó proprietário.`);
                return;
            }
        }

        while (this.running) {
            let msg = null;
            try {
                // Busca a próxima mensagem pendente da fila para esta instância (com TTL estrito de 10 minutos)
                const tenMinutesAgo = new Date(Date.now() - OUTBOX_TTL_MS).toISOString();
                const messages = await retryWithBackoff(async () => {
                    const { data, error } = await supabase
                        .from('wa_outgoing_messages')
                        .select('*')
                        .eq('instance_id', instanceId)
                        .eq('status', 'pending')
                        .gte('created_at', tenMinutesAgo) // TTL estrito de 10 minutos: mensagens mais antigas nunca são processadas
                        .lte('scheduled_at', new Date().toISOString())
                        .order('priority', { ascending: true })
                        .order('created_at', { ascending: true })
                        .limit(1);
                    if (error) throw error;
                    return data;
                });
                if (!messages || messages.length === 0) {
                    break; // Fila vazia, sai do loop de processamento contínuo
                }

                msg = messages[0];

                // Contingência: validação defensiva de idade da mensagem (> 20 minutos é descartada imediatamente)
                const msgAgeMs = Date.now() - new Date(msg.created_at).getTime();
                const ttlMinutes = Math.round(OUTBOX_TTL_MS / 60000);
                if (msgAgeMs > OUTBOX_TTL_MS) {
                    const expiredReason = `Expirada por tempo limite máximo de fila (> ${ttlMinutes}min)`;
                    console.warn(`[QueueProcessor/TTL] Mensagem ${msg.id} expirou na fila (${Math.round(msgAgeMs / 1000)}s > ${Math.round(OUTBOX_TTL_MS / 1000)}s). Descartando envio para não entregar mensagem tardia.`);
                    await supabase
                        .from('wa_outgoing_messages')
                        .update({ 
                            status: 'failed',
                            last_error: expiredReason
                        })
                        .eq('id', msg.id);
                    await this.markOutboxFailureInMessages(msg, expiredReason, 'OUTBOX_TTL_EXPIRED');
                    continue;
                }

                // 1. Marca a mensagem como em processamento
                const { data: updatedMsg, error: updateErr } = await supabase
                    .from('wa_outgoing_messages')
                    .update({ 
                        status: 'processing',
                        attempts: msg.attempts + 1
                    })
                    .eq('id', msg.id)
                    .eq('status', 'pending') // Garante que nenhum outro worker tomou a mensagem
                    .select()
                    .single();

                if (updateErr || !updatedMsg) {
                    continue; // Outro processo assumiu, tenta a próxima do loop
                }

                console.log(`[QueueProcessor] Processando mensagem ${msg.id} para ${msg.chat_jid} via instância ${instanceId}`);

                const { default: sessionManager } = await import('./index.js');
                sessionManager.logMonitoringEvent(instanceId, 'message_processing', { 
                    msg_id: msg.id, 
                    chat_jid: msg.chat_jid, 
                    message_type: msg.message_type,
                    attempts: msg.attempts 
                }).catch(()=>{});

                // 2. Obtém o socket da instância ativa ou desperta a sessão se necessário (com timeout defensivo de 3.5s para não travar outras instâncias)
                let sock = null;
                try {
                    const wakePromise = sessionManager.getSocketOrWake(tenantId, instanceId);
                    wakePromise.catch(() => {});
                    let wakeTimer;
                    const timeoutPromise = new Promise((_, reject) => {
                        wakeTimer = setTimeout(() => reject(new Error('TIMEOUT_QUEUE_WAKE')), 3500);
                    });
                    sock = await Promise.race([wakePromise, timeoutPromise]).finally(() => clearTimeout(wakeTimer));
                } catch (wErr) {
                    console.warn(`[QueueProcessor] Timeout ou falha rápida ao obter socket para ${instanceId}:`, wErr.message);
                }
                const outboxMeta = classifyOutboxMessage(msg);
                const isOperator = outboxMeta.isOperator;

                let isSocketReady = sock && (!sock.ws || sock.ws.readyState === 1 || sock.ws.isOpen);
                let meId = sock?.user?.id || sock?.authState?.creds?.me?.id;

                // Se o socket estiver em processo de abertura/handshake, aguarda até 2.5s antes de postergar
                if (sock && (!isSocketReady || !meId)) {
                    try {
                        await new Promise((res) => {
                            if (!sock.ws) return res(true);
                            if (sock.ws.isOpen || sock.ws.readyState === 1) return res(true);
                            
                            let isDone = false;
                            let timer = null;
                            const cleanup = () => {
                                if (isDone) return;
                                isDone = true;
                                if (timer) clearTimeout(timer);
                                try {
                                    if (sock.ev && typeof sock.ev.off === 'function') {
                                        sock.ev.off('connection.update', onUpdate);
                                    }
                                } catch (e) {}
                            };

                            const onUpdate = (u) => {
                                if (u.connection === 'open') {
                                    cleanup();
                                    res(true);
                                } else if (u.connection === 'close') {
                                    cleanup();
                                    res(false);
                                }
                            };

                            timer = setTimeout(() => {
                                cleanup();
                                res(false);
                            }, 2500);

                            if (sock.ev && typeof sock.ev.on === 'function') {
                                sock.ev.on('connection.update', onUpdate);
                            } else {
                                cleanup();
                                res(false);
                            }
                        });
                        isSocketReady = sock && (!sock.ws || sock.ws.readyState === 1 || sock.ws.isOpen);
                        meId = sock?.user?.id || sock?.authState?.creds?.me?.id;
                    } catch (e) {}
                }

                if (!sock || !isSocketReady || !meId) {
                    const currentAttempts = (msg.attempts || 0);
                    
                    if (currentAttempts >= MAX_SOCKET_WAIT_ATTEMPTS || msgAgeMs >= OUTBOX_TTL_MS) {
                        const offlineReason = `Instância do WhatsApp desconectada após ${currentAttempts + 1} tentativas (${Math.round(msgAgeMs / 1000)}s em fila).`;
                        console.warn(`[QueueProcessor] [MSG_TRACE:OUTBOX_FAIL] Mensagem ${msg.id} atingiu limite de espera de socket (${currentAttempts}/${MAX_SOCKET_WAIT_ATTEMPTS}) na instância ${instanceId}. Marcando como failed.`);
                        await supabase
                            .from('wa_outgoing_messages')
                            .update({ 
                                status: 'failed',
                                last_error: offlineReason
                            })
                            .eq('id', msg.id);
                        await this.markOutboxFailureInMessages(msg, offlineReason, 'INSTANCE_DISCONNECTED');
                        break; // Sai do processamento desta instância no momento para não travar outras instâncias
                    }

                    const retryDelayMs = computeOutboxRetryDelayMs({
                        attempts: currentAttempts,
                        isOperator,
                        isSocketWait: true
                    });
                    if (currentAttempts >= 2) {
                        const lastStallLog = this.socketStallAlertAt.get(instanceId) || 0;
                        if (Date.now() - lastStallLog > 3 * 60 * 1000) {
                            this.socketStallAlertAt.set(instanceId, Date.now());
                            this.logOutboxIssueToDevLogger({
                                tenantId,
                                instanceId,
                                outboxId: msg.id,
                                chatJid: msg.chat_jid,
                                level: 'warn',
                                errorCode: 'OUTBOX_SOCKET_RECONNECTING',
                                reason: `Mensagem aguardando reconexão do socket WhatsApp (tentativa ${currentAttempts + 1}/${MAX_SOCKET_WAIT_ATTEMPTS}, próximo retry em ${Math.round(retryDelayMs / 1000)}s).`,
                                attempts: currentAttempts + 1,
                                ageSeconds: Math.round(msgAgeMs / 1000)
                            }).catch(() => {});
                        }
                    }
                    console.log(`[QueueProcessor] [MSG_TRACE:OUTBOX_RETRY] Socket da instância ${instanceId} indisponível/reconectando (tentativa ${currentAttempts + 1}/${MAX_SOCKET_WAIT_ATTEMPTS}). Reagendando mensagem ${msg.id} em ${Math.round(retryDelayMs / 1000)}s...`);
                    await supabase
                        .from('wa_outgoing_messages')
                        .update({ 
                            status: 'pending',
                            scheduled_at: new Date(Date.now() + retryDelayMs).toISOString(),
                            last_error: 'Socket em reconexão ou temporariamente indisponível'
                        })
                        .eq('id', msg.id);
                    break; // Não tenta enviar outras mensagens desta mesma instância enquanto o socket estiver offline
                }

                // 3. Rate Limit / Delay Anti-Ban:
                // Campanhas com priority >= 5 sofrem delay anti-ban (salvo skipDelay: true).
                // Operadores humanos e disparos transacionais de API externa (priority < 5) saem imediatamente.
                if (outboxMeta.shouldApplyAntiBanDelay) {
                    const delay = Math.floor(Math.random() * (6000 - 3500 + 1)) + 3500;
                    console.log(`[QueueProcessor] [Anti-Ban] Aplicando delay de automação de ${delay / 1000}s antes do envio...`);
                    await new Promise(resolve => setTimeout(resolve, delay));
                } else {
                    await new Promise(resolve => setImmediate(resolve));
                }

                // 4. Dispara o envio real usando a fila sequencial do SessionManager (sock.sendMessage) com fallback seguro
                const sendFn = typeof sock.sendMessage === 'function' ? sock.sendMessage.bind(sock) : sock.originalSendMessage;
                if (typeof sendFn !== 'function') {
                    throw new Error('Função de envio de mensagens indisponível no socket.');
                }

                let targetJid = msg.chat_jid;
                const isGroup = targetJid.endsWith('@g.us');
                if (!isGroup) {
                    try {
                        const resolvedTarget = await resolveAndValidateTargetJid(sock, targetJid, msg.tenant_id);
                        targetJid = resolvedTarget.jid;
                        if (resolvedTarget.exists === false) {
                            const notRegisteredReason = 'Este número de telefone não possui conta ativa no WhatsApp.';
                            console.info(`[QueueProcessor] Destinatário sem WhatsApp (${msg.chat_jid} -> ${targetJid}). Cancelando item ${msg.id} sem retentativa.`);
                            await supabase
                                .from('wa_outgoing_messages')
                                .update({
                                    status: 'failed',
                                    last_error: notRegisteredReason
                                })
                                .eq('id', msg.id);
                            await this.markOutboxFailureInMessages(msg, notRegisteredReason, 'WHATSAPP_NUMBER_NOT_REGISTERED');
                            continue;
                        }
                    } catch (err) {
                        console.warn(`[QueueProcessor] Erro na formatação do JID para ${targetJid}:`, err.message);
                    }
                }

                // Trava Anti-Duplicação no Outbox: impede que retries de fallback / POSTs duplicados disparem a mesma mensagem mais de 1 vez
                const clientMessageId = normalizeClientMessageId(msg.options?.clientMessageId);
                const skipDedupGuard = Boolean(msg.options?.allowDuplicate === true || msg.options?.scheduledMessageId);
                if (!skipDedupGuard) {
                    const ramDup = outboundDedupGuard.checkDuplicate({
                        instanceId,
                        chatJid: targetJid,
                        messageType: msg.message_type,
                        body: msg.body,
                        mediaUrl: msg.media_url,
                        clientMessageId
                    });
                    const dupCheck = ramDup.duplicate
                        ? ramDup
                        : await checkDatabaseOutboundDuplicate({
                            supabase,
                            instanceId,
                            chatJid: targetJid,
                            messageType: msg.message_type,
                            body: msg.body,
                            mediaUrl: msg.media_url,
                            clientMessageId,
                            currentOutboxId: msg.id
                        });

                    if (dupCheck.duplicate) {
                        console.warn(`[QueueProcessor/Dedup] 🛡️ Duplicata suprimida antes do envio no WhatsApp | msg=${msg.id} | reason=${dupCheck.reason} | originalWaId=${dupCheck.whatsappMessageId || 'N/A'}`);
                        await supabase.from('wa_outgoing_messages').delete().eq('id', msg.id);

                        const dupMockId = `EDGE_${msg.id.replace(/-/g, '')}`;
                        if (dupCheck.whatsappMessageId) {
                            try {
                                const { data: existingOrig } = await supabase
                                    .from('messages')
                                    .select('id')
                                    .eq('instance_id', instanceId)
                                    .eq('whatsapp_message_id', dupCheck.whatsappMessageId)
                                    .limit(1);
                                if (existingOrig && existingOrig.length > 0) {
                                    await supabase.from('messages').delete().eq('whatsapp_message_id', dupMockId);
                                } else {
                                    await supabase
                                        .from('messages')
                                        .update({ whatsapp_message_id: dupCheck.whatsappMessageId, status: 'sent' })
                                        .eq('whatsapp_message_id', dupMockId);
                                }
                            } catch {}

                            try {
                                const { default: realtime } = await import('../realtime-publisher/index.js');
                                if (realtime && typeof realtime.publishInboxEvent === 'function') {
                                    realtime.publishInboxEvent(tenantId, 'message.update', {
                                        mock_id: dupMockId,
                                        whatsapp_message_id: dupCheck.whatsappMessageId,
                                        status: 'sent',
                                        chat_jid: targetJid
                                    }).catch(() => {});
                                }
                            } catch {}
                        }
                        continue;
                    }
                }

                let result;
                const responseType = msg.response_type || msg.options?.responseType || 'STANDARD';

                const preMessageId = generateSafeMessageId(sock);
                const sendOptions = {
                    priority: outboxMeta.priority,
                    isAutomation: outboxMeta.isAutomation,
                    ...(outboxMeta.isBot ? {
                        isBot: true,
                        botName: outboxMeta.options?.botName,
                        botId: outboxMeta.options?.botId
                    } : {}),
                    ...(msg.options?.quoted ? { quoted: msg.options.quoted } : {}),
                    skipDelay: true,
                    skipResolveJid: true,
                    maxAttempts: 1,
                    messageId: preMessageId
                };
                // Registra imediatamente ANTES do envio no Baileys para evitar race condition com echo/append
                this.registerDispatchCache(instanceId, preMessageId, outboxMeta, EventProcessor);
                if (outboxMeta.shouldPauseAi) {
                    pauseAiImmediatelyForHumanOperator({
                        supabase,
                        AutomationWorker,
                        tenantId,
                        instanceId,
                        jid: targetJid,
                        reason: 'envio_operador_outbox'
                    }).catch(() => {});
                }
                const mediaSpec = resolveOutboxMediaSpec(msg);
                const sendTimeoutMs = resolveOutboxSendTimeoutMs(msg);
                const sendWithTimeout = (jid, payload, opts) => {
                    let timer;
                    return Promise.race([
                        sendFn(jid, payload, opts),
                        new Promise((_, reject) => {
                            timer = setTimeout(() => reject(new Error('TIMEOUT_OUTBOX_SEND')), sendTimeoutMs);
                        })
                    ]).finally(() => clearTimeout(timer));
                };

                if (msg.message_type === 'text') {
                    result = await sendWithTimeout(targetJid, { text: msg.body }, sendOptions);
                } else if (mediaSpec.isMedia) {
                    // Se for TUTORIAL, garante validação estrita e envio com gifPlayback: true
                    if (responseType === 'TUTORIAL') {
                        console.log(`[QueueProcessor] Enviando resposta pronta TUTORIAL para ${targetJid} com gifPlayback: true`);
                        const tutorialPayload = buildWhatsAppMessage({
                            messageType: 'video',
                            mediaUrl: msg.media_url,
                            caption: msg.body || '',
                            mimetype: msg.options?.mimetype || 'video/mp4',
                            responseType: 'TUTORIAL'
                        });
                        result = await sendWithTimeout(targetJid, tutorialPayload, sendOptions);
                    } else {
                        // Envio de mídia por URL convencional (STANDARD)
                        let pathname = '';
                        try {
                            pathname = new URL(msg.media_url).pathname;
                        } catch (e) {
                            pathname = msg.media_url || '';
                        }

                        const isImage = pathname.match(/\.(jpeg|jpg|gif|png|webp)$/i);
                        const isVideo = pathname.match(/\.(mp4|3gp|mov|webm|avi|m4v|mkv)$/i);
                        const isAudio = pathname.match(/\.(mp3|ogg|wav|m4a|aac)$/i) || msg.media_url.includes('audio');

                        let forceDocument = false;
                        let fileSize = 0;
                        try {
                            const controller = new AbortController();
                            const timeoutId = setTimeout(() => controller.abort(), 5000);
                            const headRes = await fetch(msg.media_url, { method: 'HEAD', signal: controller.signal });
                            clearTimeout(timeoutId);
                            
                            if (headRes.ok) {
                                const len = headRes.headers.get('content-length');
                                if (len) {
                                    fileSize = parseInt(len, 10);
                                    // Aumentado limite para permitir que vídeos grandes de demonstração (até 150MB) sejam exibidos abertos no WhatsApp
                                    const sizeLimit = isVideo ? 150 * 1024 * 1024 : 15 * 1024 * 1024;
                                    if (fileSize > sizeLimit) {
                                        console.log(`[QueueProcessor] Arquivo de mídia é muito grande (${(fileSize / (1024 * 1024)).toFixed(2)}MB). Forçando envio como documento.`);
                                        forceDocument = true;
                                    }
                                }
                            }
                        } catch (headErr) {
                            console.warn(`[QueueProcessor] Falha ao consultar cabeçalho da mídia por URL (HEAD):`, headErr.message);
                        }

                        let rawFileName = msg.media_url.split('/').pop()?.split('?')[0] || '';
                        let cleanFileName = rawFileName;
                        if (cleanFileName.includes('_')) {
                            const parts = cleanFileName.split('_');
                            if (parts.length > 1 && /^\d+$/.test(parts[0])) {
                                cleanFileName = parts.slice(1).join('_');
                            }
                        }

                        const mediaOptions = buildWhatsAppMessage({
                            messageType: mediaSpec.explicitMessageType || (isImage ? 'image' : isVideo ? 'video' : isAudio ? 'audio' : 'document'),
                            mediaUrl: msg.media_url,
                            caption: msg.body,
                            mimetype: msg.options?.mimetype,
                            fileName: msg.options?.fileName || cleanFileName,
                            responseType: 'STANDARD',
                            ptt: msg.options?.ptt || msg.media_url.includes('ptt') || msg.media_url.includes('audio'),
                            ptv: Boolean(msg.options?.ptv),
                            viewOnce: Boolean(msg.options?.viewOnce),
                            forceDocument
                        });

                        result = await sendWithTimeout(targetJid, mediaOptions, sendOptions);
                    }
                } else {
                    throw new Error(`Tipo de mensagem não suportado: ${msg.message_type}`);
                }

                if (result?.key?.id) {
                    outboundDedupGuard.markSent({
                        instanceId,
                        chatJid: targetJid,
                        messageType: msg.message_type,
                        body: msg.body,
                        mediaUrl: msg.media_url,
                        clientMessageId,
                        whatsappMessageId: result.key.id,
                        result
                    });
                }

                if (result && targetJid !== msg.chat_jid && !targetJid.endsWith('@lid')) {
                    supabase.from('contacts')
                        .update({ whatsapp_jid: targetJid })
                        .eq('phone', msg.chat_jid.split('@')[0])
                        .eq('tenant_id', tenantId)
                        .then(({ error }) => {
                            if (error) console.error(`[QueueProcessor] Erro ao atualizar JID do contato no banco:`, error.message);
                            else console.log(`[QueueProcessor] JID de contato atualizado com sucesso no banco para: ${targetJid}`);
                        }).catch(() => {});
                }

                // 5. Sucesso: Atualiza a fila
                await supabase
                    .from('wa_outgoing_messages')
                    .update({ 
                        status: 'sent',
                        sent_at: new Date().toISOString(),
                        options: { ...(typeof msg.options === 'object' && msg.options !== null ? msg.options : {}), messageId: result?.key?.id },
                        last_error: null
                    })
                    .eq('id', msg.id);

                // Converte qualquer mensagem temporária mockId em messages para o ID definitivo do WhatsApp
                const mockId = `EDGE_${msg.id.replace(/-/g, '')}`;
                if (result?.key?.id) {
                    supabase.from('messages')
                        .update({ 
                            whatsapp_message_id: result.key.id,
                            status: 'sent'
                        })
                        .eq('whatsapp_message_id', mockId)
                        .then(() => {})
                        .catch(() => {});
                }

                // Notifica imediatamente o Frontend via Broadcast de baixa latência (<30ms)
                try {
                    const { default: realtime } = await import('../realtime-publisher/index.js');
                    if (realtime && typeof realtime.publishInboxEvent === 'function') {
                        realtime.publishInboxEvent(tenantId, 'message.update', {
                            mock_id: mockId,
                            whatsapp_message_id: result?.key?.id,
                            status: 'sent',
                            chat_jid: targetJid
                        }).catch(() => {});
                    }
                } catch (rtErr) {}

                // 6. Sincroniza a mensagem enviada com a tabela clássica de mensagens para o Frontend refletir
                try {
                    const { EventProcessor, default: eventProcessor } = await import('../event-processor/index.js');
                    const processor = eventProcessor || (EventProcessor?.instance) || (typeof EventProcessor === 'function' ? new EventProcessor() : EventProcessor);
                    const epClass = EventProcessor || processor?.constructor;

                    if (processor && result && result.key) {
                        this.registerDispatchCache(instanceId, result.key.id, outboxMeta, epClass);
                        if (msg.media_url && epClass) {
                            if (!epClass.pendingMediaCache) epClass.pendingMediaCache = new Map();
                            epClass.pendingMediaCache.set(result.key.id, msg.media_url);
                            setTimeout(() => epClass.pendingMediaCache && epClass.pendingMediaCache.delete(result.key.id), 60000);
                        }
                        const mockUpsert = {
                            messages: [result],
                            type: 'notify'
                        };
                        if (typeof processor.handleMessageUpsert === 'function') {
                            await processor.handleMessageUpsert(tenantId, instanceId, sock, mockUpsert);
                        }
                    }
                } catch (compatErr) {
                    console.error(`[QueueProcessor/Compatibility] Erro ao sincronizar mensagem enviada com as tabelas legadas:`, compatErr.message);
                }

                console.log(`[QueueProcessor] [MSG_TRACE:OUTBOX_SENT] Mensagem ${msg.id} enviada com sucesso para ${msg.chat_jid}. WhatsAppMsgId: ${result?.key?.id}`);
                sessionManager.logMonitoringEvent(instanceId, 'message_sent_success', { 
                    msg_id: msg.id, 
                    chat_jid: msg.chat_jid,
                    result: result ? { key: result.key } : null
                }).catch(()=>{});
            } catch (err) {
                if (msg) {
                    const errMsg = err?.message || err?.error || (typeof err === 'object' ? JSON.stringify(err) : String(err));
                    const isTransient = errMsg.includes('Connection Closed') || errMsg.includes('WebSocket') || errMsg.includes('restartRequired') || errMsg.includes('TIMEOUT_OUTBOX_SEND');
                    if (errMsg.includes('TIMEOUT_OUTBOX_SEND') || errMsg.includes('TX_MUTEX_TIMEOUT')) {
                        console.warn(`[QueueProcessor] Auto-reciclando socket de ${instanceId} após ${errMsg} para destravar fila de envio...`);
                        try {
                            const sessionObj = sessionManager.sessions.get(instanceId);
                            if (sessionObj?.sock && typeof sessionObj.sock.end === 'function') {
                                sessionObj.sock.end({ message: 'connection closed', output: { statusCode: 428 } });
                            }
                        } catch (recycleErr) {}
                    }
                    
                    if (isTransient) {
                        console.warn(`[QueueProcessor] [MSG_TRACE:OUTBOX_TRANSIENT] Oscilação temporária ao enviar mensagem ${msg.id}: ${errMsg}. Reagendando...`);
                    } else {
                        console.error(`[QueueProcessor] [MSG_TRACE:OUTBOX_ERROR] Falha ao enviar mensagem ${msg.id}:`, errMsg);
                    }

                    const isCryptoErr = 
                        errMsg.includes('All encryptions failed') || 
                        errMsg.includes('No sessions') || 
                        errMsg.includes('SessionError') || 
                        errMsg.includes('PreKey') || 
                        errMsg.includes('Bad MAC');

                    if (isCryptoErr) {
                        console.warn(`[QueueProcessor] Erro criptográfico de sessão (${errMsg}) para ${msg.chat_jid} via instância ${instanceId}. Limpando chaves e device-list para forçar renovação de pre-keys...`);
                        try {
                            const { clearRecipientSession } = await import('./auth.js');
                            clearRecipientSession(instanceId, msg.chat_jid);
                            const cleanPhone = String(msg.chat_jid).replace(/\D/g, '');
                            if (cleanPhone && cleanPhone.length >= 8) {
                                supabase.from('wa_auth_keys')
                                    .delete()
                                    .eq('instance_id', instanceId)
                                    .or(`key_name.eq.device-list-${cleanPhone},key_name.ilike.%${cleanPhone}%`)
                                    .then(() => {})
                                    .catch(() => {});
                            }
                        } catch (e) {}
                    }

                    const newAttempts = (msg.attempts || 0) + 1;
                    const maxAttempts = isTransient ? (MAX_SEND_ATTEMPTS + 1) : MAX_SEND_ATTEMPTS;
                    const isExpired = (Date.now() - new Date(msg.created_at).getTime()) > OUTBOX_TTL_MS;
                    const newStatus = (newAttempts >= maxAttempts || isExpired) ? 'failed' : 'pending';
                    const outboxMeta = classifyOutboxMessage(msg);
                    const isOperator = outboxMeta.isOperator;
                    const retryDelayMs = computeOutboxRetryDelayMs({
                        attempts: newAttempts,
                        isOperator,
                        isCryptoErr,
                        isSocketWait: false
                    });

                    try {
                        const { default: sManager } = await import('./index.js');
                        sManager.logMonitoringEvent(instanceId, 'message_sent_failed', { 
                            msg_id: msg.id, 
                            chat_jid: msg.chat_jid, 
                            error: errMsg,
                            attempts: newAttempts,
                            expired: isExpired
                        }).catch(()=>{});
                    } catch (logErr) {}

                    const ttlMinutes = Math.round(OUTBOX_TTL_MS / 60000);
                    const finalError = isExpired 
                        ? `Expirada por tempo limite máximo de fila (> ${ttlMinutes}min): ${errMsg || 'Tentativa cancelada'}`
                        : (errMsg || 'Erro de conexão/envio');

                    await supabase
                        .from('wa_outgoing_messages')
                        .update({ 
                            status: newStatus,
                            attempts: newAttempts,
                            last_error: finalError,
                            scheduled_at: new Date(Date.now() + retryDelayMs).toISOString()
                        })
                        .eq('id', msg.id);

                    // PREVENÇÃO DE SUMIÇO DE MENSAGEM: Se a mensagem falhar definitivamente,
                    // atualiza ou persiste na tabela 'messages' com status 'error' e publica broadcast Realtime imediato.
                    if (newStatus === 'failed') {
                        await this.markOutboxFailureInMessages(msg, finalError, 'OUTBOX_SEND_FAILED');
                    }
                } else {
                    if (err.message && (err.message.includes('fetch failed') || err.message.includes('timeout') || err.message.includes('Network'))) {
                        console.warn(`[QueueProcessor] Falha de rede temporária ao carregar fila de mensagens:`, err.message);
                    } else {
                        console.error(`[QueueProcessor] Falha ao carregar fila de mensagens:`, err.message);
                    }
                    break;
                }
            }
        }
    }

    /**
     * Propaga qualquer falha definitiva de wa_outgoing_messages para a tabela 'messages' (status = 'error')
     * buscando por whatsapp_message_id / EDGE_... / client_message_id ou contato (8/9 dígitos e @lid),
     * invalida o outboundDedupGuard e publica message.update com errorMessage para o operador ver na hora.
     */
    async markOutboxFailureInMessages(outboxRow, errorReason, errorCode = 'OUTBOX_FAILED') {
        if (!outboxRow || !outboxRow.id) return;
        const instanceId = outboxRow.instance_id || null;
        const tenantId = outboxRow.tenant_id || null;
        const reason = String(errorReason || outboxRow.last_error || 'Falha no envio da mensagem.');
        const clientMessageId = normalizeClientMessageId(outboxRow.options?.clientMessageId);
        const optWaId = outboxRow.options?.whatsapp_message_id || outboxRow.options?.messageId || null;
        const mockId = `EDGE_${String(outboxRow.id).replace(/-/g, '')}`;

        try {
            outboundDedupGuard?.invalidate?.({
                instanceId,
                messageId: optWaId || mockId,
                clientMessageId
            });
        } catch {}

        const failedAt = new Date().toISOString();
        const ageSeconds = outboxRow.created_at
            ? Math.max(0, Math.round((Date.now() - new Date(outboxRow.created_at).getTime()) / 1000))
            : null;

        await this.logOutboxIssueToDevLogger({
            tenantId,
            instanceId,
            outboxId: outboxRow.id,
            chatJid: outboxRow.chat_jid,
            level: 'error',
            errorCode,
            reason,
            attempts: outboxRow.attempts || 0,
            ageSeconds
        });

        const errorMeta = {
            delivery_error_code: String(errorCode),
            error_message: reason,
            failed_at: failedAt,
            outbox_id: outboxRow.id
        };

        try {
            const candidateWaIds = Array.from(new Set([
                mockId,
                optWaId,
                clientMessageId,
                clientMessageId ? `optimistic-${clientMessageId}` : null
            ].filter(Boolean)));

            let existingMsg = null;
            if (candidateWaIds.length > 0) {
                let query = supabase
                    .from('messages')
                    .select('id, tenant_id, instance_id, whatsapp_message_id, status, raw_payload')
                    .in('whatsapp_message_id', candidateWaIds);
                if (instanceId) query = query.eq('instance_id', instanceId);
                const { data: matchedRows } = await query.limit(5);
                if (Array.isArray(matchedRows) && matchedRows.length > 0) {
                    existingMsg = matchedRows[0];
                }
            }

            const { default: realtime } = await import('../realtime-publisher/index.js');

            if (existingMsg) {
                if (!shouldAcceptStatusTransition(existingMsg.status, 'error')) {
                    return;
                }
                const updatedPayload = {
                    ...(existingMsg.raw_payload && typeof existingMsg.raw_payload === 'object' ? existingMsg.raw_payload : {}),
                    error: reason,
                    ...errorMeta,
                    metadata: {
                        ...((existingMsg.raw_payload?.metadata && typeof existingMsg.raw_payload.metadata === 'object') ? existingMsg.raw_payload.metadata : {}),
                        ...errorMeta
                    }
                };

                await supabase
                    .from('messages')
                    .update({
                        status: 'error',
                        raw_payload: updatedPayload,
                        updated_at: failedAt
                    })
                    .eq('id', existingMsg.id);

                const targetTenant = existingMsg.tenant_id || tenantId;
                if (targetTenant && realtime && typeof realtime.publishInboxEvent === 'function') {
                    await realtime.publishInboxEvent(targetTenant, 'message.update', {
                        id: existingMsg.id,
                        mock_id: mockId,
                        whatsapp_message_id: existingMsg.whatsapp_message_id || mockId,
                        ...(clientMessageId ? { client_message_id: clientMessageId } : {}),
                        status: 'error',
                        errorMessage: reason,
                        error_message: reason,
                        delivery_error_code: String(errorCode),
                        metadata: errorMeta,
                        raw_payload: updatedPayload
                    }).catch(() => {});
                }
                return;
            }

            // Se ainda não havia linha em 'messages', localiza contato (suportando 8/9 dígitos e @lid) e conversa para persistir a falha
            if (tenantId && outboxRow.chat_jid) {
                const phoneVariants = getBrPhoneVariants(outboxRow.chat_jid);
                const rawDigits = String(outboxRow.chat_jid).split('@')[0].split(':')[0].replace(/\D/g, '');
                if (rawDigits && !phoneVariants.includes(rawDigits)) phoneVariants.push(rawDigits);

                let contactId = null;
                const { data: jidContacts } = await supabase
                    .from('contacts')
                    .select('id')
                    .eq('tenant_id', tenantId)
                    .eq('whatsapp_jid', outboxRow.chat_jid)
                    .limit(1);
                if (Array.isArray(jidContacts) && jidContacts.length > 0) {
                    contactId = jidContacts[0].id;
                } else if (phoneVariants.length > 0) {
                    const { data: phoneContacts } = await supabase
                        .from('contacts')
                        .select('id')
                        .eq('tenant_id', tenantId)
                        .in('phone', phoneVariants)
                        .limit(1);
                    if (Array.isArray(phoneContacts) && phoneContacts.length > 0) {
                        contactId = phoneContacts[0].id;
                    }
                }

                let convId = null;
                if (contactId) {
                    const { data: convs } = await supabase
                        .from('conversations')
                        .select('id, instance_id')
                        .eq('contact_id', contactId)
                        .eq('tenant_id', tenantId)
                        .order('updated_at', { ascending: false })
                        .limit(5);
                    if (Array.isArray(convs) && convs.length > 0) {
                        const exactInstConv = instanceId ? convs.find((c) => c.instance_id === instanceId) : null;
                        convId = (exactInstConv || convs[0]).id;
                    }
                }

                const finalWaId = optWaId || mockId;
                const rawPayload = {
                    error: reason,
                    ...errorMeta,
                    metadata: errorMeta
                };

                if (convId) {
                    await supabase.from('messages').upsert({
                        conversation_id: convId,
                        tenant_id: tenantId,
                        instance_id: instanceId,
                        direction: 'outbound',
                        message_type: outboxRow.message_type || 'text',
                        text_content: outboxRow.body || '',
                        sender_type: classifyOutboxMessage(outboxRow).senderType,
                        status: 'error',
                        whatsapp_message_id: finalWaId,
                        raw_payload: rawPayload,
                        timestamp: outboxRow.created_at || failedAt
                    }, { onConflict: 'whatsapp_message_id' });
                }

                if (realtime && typeof realtime.publishInboxEvent === 'function') {
                    await realtime.publishInboxEvent(tenantId, 'message.update', {
                        mock_id: mockId,
                        whatsapp_message_id: finalWaId,
                        ...(clientMessageId ? { client_message_id: clientMessageId } : {}),
                        status: 'error',
                        errorMessage: reason,
                        error_message: reason,
                        delivery_error_code: String(errorCode),
                        metadata: errorMeta,
                        raw_payload: rawPayload
                    }).catch(() => {});
                }
            }
        } catch (persistErr) {
            console.warn('[QueueProcessor] Falha ao propagar erro de outbox para messages:', persistErr?.message || persistErr);
        }
    }
}

const queueProcessor = new QueueProcessor();
export default queueProcessor;
