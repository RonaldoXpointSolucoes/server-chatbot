import { supabase as defaultSupabase, NODE_ID, retryWithBackoff, resolveTargetJid, nodeSupabaseCircuitBreaker, isTransientSupabaseError } from '../supabase.js';
const supabase = defaultSupabase;
import outboundDedupGuard from '../session-manager/outbound-dedup-guard.js';
import { reviveAuthData, sessionCaches } from '../session-manager/auth.js';
import realtime from '../realtime-publisher/index.js';
import qrcode from 'qrcode';
import { downloadContentFromMessage, decryptPollVote, jidNormalizedUser, areJidsSameUser } from '@whiskeysockets/baileys';
import fs from 'fs';
import os from 'os';
import path from 'path';
import * as tus from 'tus-js-client';
import FlowEngine from '../flow-runtime/index.js';
import AutomationWorker from '../automation-worker/agent.js';
import {
    formatAudioTranscriptForAi,
    transcribeAndPersistAudioMessage,
    resolveSpeakerRoleFromMessageRow,
    extractQuotedMessageContext,
    formatQuotedReplyForAi
} from '../automation-worker/audio-transcriber.js';
import {
    analyzeAndPersistImageMessage,
    formatImageAnalysisForAi
} from '../automation-worker/image-analyzer.js';
import {
    analyzeAndPersistDocumentMessage,
    formatDocumentAnalysisForAi
} from '../automation-worker/document-analyzer.js';
import {
    resolveEffectiveInboxAiEnabled,
    resolveEffectiveConversationAiActive,
    isInternalSystemNotificationMessage,
    isTechnicalSupportContext,
    isPureTechnicalSupportClosingAckText,
    isCandidateTechnicalSupportClosingAckOrWishEcho,
    shouldSuppressTechnicalSupportClosingAck,
    extractRecentOutboundContextForSilentAck,
    interceptSilentClosureToken
} from '../automation-worker/domain-capabilities.js';
import autoRagTrainer from '../automation-worker/auto-rag-trainer.js';
import {
    learnFromHumanTechnicianChatAudio
} from '../automation-worker/reusable-rag-media.js';
import {
    pauseAiImmediatelyForHumanOperator,
    evaluateRecentHumanConversationGuard,
    DEFAULT_HUMAN_CONVERSATION_WINDOW_MS
} from '../automation-worker/human-pause.js';
import PushService from '../push-service/index.js';
import crypto from 'crypto';
import { logAndNotifyConnectionEvent } from './connection-notifier.js';
import { recordStructuredEvent } from '../diagnostics/telemetry.js';
import {
    isBroadcast,
    isGroup,
    isLid,
    extractMessageContent,
    extractTextFromMessage,
    extractMediaMeta,
    extractTypeFromMessage,
    getCanonicalBrPhone,
    getBrPhoneVariations,
    isPlaceholderContactName,
    isPhoneOnlyContactName,
    sanitizeIncomingContactName,
    resolveBatchContactName,
    resolveStatusPriority,
    shouldAcceptStatusTransition,
    isDefaultMediaPlaceholderText,
    formatWhatsappNackReasonPtBr,
    parseWhatsAppTimestamp,
    isHistoricalUpsert,
    isRecentHumanOperatorMessage,
    resolveBatchConversationTransition
} from './helpers.js';
import { createFlushLockGuard, createInstanceConfigLoader, createOrderDetailsFetcher } from './resilience.js';
import {
    classifyNonHumanOutboundPacket,
    resolveAutomatedSenderFromDb
} from '../session-manager/outbound-dispatch-registry.js';
import {
    extractCustomerNameFromAutomationText,
    isContactNameMissingOrNumeric,
    peekPendingExtractedContactName,
    resolveAndHydrateContactName
} from '../automation-worker/contact-name-memory.js';
import {
    classifyPdvKdsAutomationMessage,
    processPdvKdsLifecycleEvent
} from '../automation-worker/pdv-kds-lifecycle.js';
import {
    isActiveShiftCourier,
    evaluateCourierOperationalRouting,
    COURIER_HUMAN_TAKEOVER_WINDOW_MS
} from '../automation-worker/courier-roster-service.js';
import {
    hasActiveCustomerDeliveryBridge
} from '../automation-worker/courier-customer-bridge.js';

class EventProcessor {
    constructor(options = {}) {
        const startBackgroundLoops = options.startBackgroundLoops !== false;
        this.db = options.supabase || defaultSupabase;
        this.realtimeClient = options.realtime || realtime;
        this.autoFlushOnEnqueue = options.autoFlushOnEnqueue !== false;
        this.messageQueue = [];
        this.isFlushing = false;
        this.flushPending = false;
        this.batchFlushLock = createFlushLockGuard({
            watchdogLabel: 'BatchProcessor/Watchdog',
            staleAfterMs: 35000
        });
        this.tenantInstancesCache = new Map();
        
        // Loop de processamento em lote de segurança a cada 500ms
        if (startBackgroundLoops) {
            setInterval(() => this.flushQueue(), 500).unref?.();
        }
        
        this.tenantConfigs = new Map();
        this.instanceConfigs = new Map();
        this.instanceConfigInFlight = new Map();
        this.validInstancesCache = new Map();
        this.instanceConfigLoader = createInstanceConfigLoader({
            cacheMap: this.instanceConfigs,
            inFlightMap: this.instanceConfigInFlight,
            isCircuitOpen: () => nodeSupabaseCircuitBreaker.isCircuitOpen(),
            isTransientError: isTransientSupabaseError,
            onResolvedTenantId: (instanceId) => this.validInstancesCache?.set(instanceId, Date.now()),
            fetchFn: (instanceId) =>
                retryWithBackoff(
                    () => (this.db || defaultSupabase).from('whatsapp_instances').select('settings, tenant_id').eq('id', instanceId).single(),
                    0,
                    400,
                    4000
                )
        });
        this.orderDetailsFetcher = createOrderDetailsFetcher();
        this.lastGlobalMessageTimestamp = 0;
        
        this.pendingStatuses = new Map();
        this.processedMessagesCache = new Map(); // Cache de deduplicação de mensagens recentes
        this.reconciliationAttempts = new Set(); // Cache de IDs já reconciliados/salvos no banco
        this.profilePicCache = new Map(); // Cache de fotos de perfil por JID (TTL 6h)
        this.statusUpdateQueue = new Map(); // Fila assíncrona para status atrasados
        this.aiSendRateLimiter = new Map(); // Rastreio de taxa de disparos automáticos por conversa para anti-spam
        this.ack463RetryDelayMs = 2200; // Aguarda issuePrivacyTokens assíncrono do Baileys concluir antes do retry 463
        this.ack463RetriedIds = new Set();
        this.ack463IsRetryId = new Set();
        this.ack463RetryParentMap = new Map();
        this.editTargetMap = new Map();
        this.isFlushingStatus = false;
        this.statusFlushLock = createFlushLockGuard({
            watchdogLabel: 'EventProcessor/Watchdog',
            staleAfterMs: 30000
        });
        
        // Loop de reconciliation assíncrono para status (a cada 1s)
        if (startBackgroundLoops) {
            setInterval(() => this.flushStatusQueue(), 1000).unref?.();

            // Loop de auto-recuperação de mensagens não sincronizadas (Self-Healing a cada 60s)
            setInterval(() => this.reconcileMissingMessages(), 60000).unref?.();
            
            // Cleanup loop para evitar memory leaks nos status pendentes e cache de mensagens processadas
            setInterval(() => {
                const now = Date.now();
                for (const [key, value] of this.pendingStatuses.entries()) {
                    if (now - value.timestamp > 300000) { // 5 minutos de TTL
                        this.pendingStatuses.delete(key);
                    }
                }
                if (this.processedMessagesCache) {
                    for (const [key, timestamp] of this.processedMessagesCache.entries()) {
                        if (now - timestamp > 120000) { // 2 minutos de TTL
                            this.processedMessagesCache.delete(key);
                        }
                    }
                }
                if (this.profilePicCache && this.profilePicCache.size > 0) {
                    for (const [key, timestamp] of this.profilePicCache.entries()) {
                        if (now - timestamp > 6 * 60 * 60 * 1000) { // 6 horas de TTL
                            this.profilePicCache.delete(key);
                        }
                    }
                }
            }, 60000).unref?.();
        }
    }

    async reconcileMissingMessages() {
        try {
            if (process.env.NODE_TEST_CONTEXT || process.env.IS_LOCAL_DEV === 'true' || process.env.DISABLE_AUTO_START_SESSIONS === 'true') return;
            if (nodeSupabaseCircuitBreaker.isCircuitOpen()) return;
            if (!this.reconciliationAttempts) {
                this.reconciliationAttempts = new Set();
            }
            // Evicção FIFO suave se ultrapassar 5000 entradas (mantém os IDs recentes em memória sem zerar todo o cache)
            if (this.reconciliationAttempts.size > 5000) {
                let removed = 0;
                for (const oldKey of this.reconciliationAttempts) {
                    this.reconciliationAttempts.delete(oldKey);
                    if (++removed >= 1500) break;
                }
            }

            const { isInstanceAllowedForNode } = await import('../session-manager/index.js');

            // 1. Consulta leve SEM raw_payload (evita transferir megabytes de JSONB a cada ciclo)
            const fifteenMinutesAgo = new Date(Date.now() - 15 * 60000).toISOString();
            const { data: rawMessages, error } = await supabase
                .from('wa_incoming_messages')
                .select('instance_id, tenant_id, message_id, from_me, chat_jid, message_type')
                .gte('received_at', fifteenMinutesAgo)
                .eq('from_me', false)
                .order('received_at', { ascending: true })
                .limit(100);

            if (error || !rawMessages || rawMessages.length === 0) return;

            // Filtra mensagens pertencentes a este nó, que não são de broadcast, não são protocolMessages e ainda não foram verificadas
            const candidateMessages = rawMessages.filter(r => {
                if (!r.message_id || this.reconciliationAttempts.has(r.message_id)) return false;
                if (r.instance_id && !isInstanceAllowedForNode(r.instance_id, r.tenant_id)) {
                    this.reconciliationAttempts.add(r.message_id);
                    return false;
                }
                if (this.isBroadcast(r.chat_jid)) {
                    this.reconciliationAttempts.add(r.message_id);
                    return false;
                }
                if (r.chat_jid && (r.chat_jid.endsWith('@newsletter') || r.chat_jid.includes('newsletter'))) {
                    this.reconciliationAttempts.add(r.message_id);
                    return false;
                }
                return r.message_type !== 'protocolMessage' && 
                       r.message_type !== 'senderKeyDistributionMessage';
            });

            if (candidateMessages.length === 0) return;

            const messageIds = candidateMessages.map(r => r.message_id);
            const { data: existingMessages } = await supabase
                .from('messages')
                .select('whatsapp_message_id')
                .in('whatsapp_message_id', messageIds);

            const existingSet = new Set((existingMessages || []).map(m => m.whatsapp_message_id));
            const missingRaw = candidateMessages.filter(r => !existingSet.has(r.message_id));

            // Marca os candidatos no cache de verificação para não gerar loops
            for (const r of candidateMessages) {
                this.reconciliationAttempts.add(r.message_id);
            }

            // Filtra mensagens de grupos desabilitados que intencionalmente não vão para a tabela messages
            const actionableMissing = [];
            for (const r of missingRaw) {
                if (this.isGroup(r.chat_jid)) {
                    const cfg = await this.getInstanceConfig(r.instance_id);
                    const allowedGroups = cfg.enabled_groups || cfg.allowed_groups || cfg.enabledGroups || cfg.allowedGroups || [];
                    if (!allowedGroups.includes(r.chat_jid)) {
                        continue;
                    }
                }
                actionableMissing.push(r);
            }

            // 2. Busca o raw_payload SOMENTE para as mensagens genuinamente ausentes em 'messages'
            if (actionableMissing.length > 0) {
                const missingIds = actionableMissing.map(r => r.message_id);
                const { data: fullPayloads } = await supabase
                    .from('wa_incoming_messages')
                    .select('instance_id, tenant_id, message_id, raw_payload')
                    .in('message_id', missingIds);

                if (fullPayloads && fullPayloads.length > 0) {
                    console.log(`[EventProcessor] Self-Healing: Re-processando ${fullPayloads.length} mensagens reais pendentes...`);
                    for (const r of fullPayloads) {
                        if (r.raw_payload) {
                            await this.handleMessageUpsert(r.tenant_id, r.instance_id, null, { messages: [r.raw_payload], type: 'reconcile' });
                        }
                    }
                }
            }
        } catch (e) {
            console.error('[EventProcessor] Erro no reconcileMissingMessages:', e);
        }
    }
    
    registerEditMessageAlias(editStanzaId, targetMsgId) {
        if (!editStanzaId || !targetMsgId || editStanzaId === targetMsgId) return;
        if (!this.editTargetMap) this.editTargetMap = new Map();
        this.editTargetMap.set(editStanzaId, targetMsgId);
        if (this.editTargetMap.size > 2000) {
            const oldest = this.editTargetMap.keys().next().value;
            if (oldest !== undefined) this.editTargetMap.delete(oldest);
        }
    }

    updatePendingStatus(msgId, newStatus, extra = null) {
        if (!this.pendingStatuses) return false;
        const existing = this.pendingStatuses.get(msgId);
        if (!shouldAcceptStatusTransition(existing?.status, newStatus)) {
            return false; // Block equal or regressive status updates (e.g. late SERVER_ACK or error after delivered)
        }
        this.pendingStatuses.set(msgId, {
            status: newStatus,
            ...(extra && typeof extra === 'object' ? extra : {}),
            timestamp: Date.now()
        });
        return true;
    }

    queueStatusUpdate(tenantId, instanceId, messageId, status, extra = null) {
        if (resolveStatusPriority(status) < 0) return false;
        const queued = this.statusUpdateQueue.get(messageId);
        if (queued && !shouldAcceptStatusTransition(queued.status, status)) {
            return false; // Never overwrite a queued higher/equal status with a stale lower ack
        }
        const pending = this.pendingStatuses?.get(messageId);
        if (!queued && pending && resolveStatusPriority(status) < resolveStatusPriority(pending.status)) {
            return false;
        }
        // Enfileira para reconciliation assíncrono caso o banco sofra delay (Race Condition Mitigation)
        this.statusUpdateQueue.set(messageId, {
            tenantId,
            instanceId,
            status,
            ...(extra && typeof extra === 'object' ? extra : {}),
            timestamp: Date.now()
        });
        return true;
    }

    async flushStatusQueue() {
        if (this.statusUpdateQueue.size === 0 || nodeSupabaseCircuitBreaker.isCircuitOpen()) return;
        const statusToken = this.statusFlushLock.acquire({ batchSize: this.statusUpdateQueue.size });
        if (!statusToken) return;
        const statusStartedAt = Date.now();
        this.isFlushingStatus = true;
        this.flushingStatusStartedAt = statusStartedAt;

        try {
            const now = Date.now();
            const toProcess = [];
            const MAX_STATUS_PER_TICK = 350;
            
            for (const [msgId, data] of this.statusUpdateQueue.entries()) {
                 // Espera pelo menos 400ms antes de bater no banco para dar tempo da flushQueue salvar a msg
                 if (now - data.timestamp > 400 && toProcess.length < MAX_STATUS_PER_TICK) { 
                     toProcess.push({ msgId, ...data });
                 }
                 // Expira após 45 segundos (Não gera logs de aviso, apenas descarta pacificamente)
                 if (now - data.timestamp > 45000) {
                     this.statusUpdateQueue.delete(msgId);
                 }
            }

            if (toProcess.length === 0) return;

            // Agrupa as atualizações pendentes por status para fazer bulk update (aplica do menor para o maior)
            const statusGroups = {
                'SERVER_ACK': [],
                'error': [],
                'delivered': [],
                'read': []
            };
            const itemByMsgId = new Map();

            for (const item of toProcess) {
                itemByMsgId.set(item.msgId, item);
                if (statusGroups[item.status]) {
                    statusGroups[item.status].push(item.msgId);
                }
            }

            this.statusFlushLock.setPhase(statusToken, 'bulk_status_update');
            for (const [status, ids] of Object.entries(statusGroups)) {
                if (ids.length > 0) {
                     // Quebra em lotes de 200 IDs para evitar queries gigantes
                     for (let i = 0; i < ids.length; i += 200) {
                         if (nodeSupabaseCircuitBreaker.isCircuitOpen() || (Date.now() - statusStartedAt > 20000)) {
                             break;
                         }
                         const chunk = ids.slice(i, i + 200);
                         
                         const { data: existing } = await supabase.from('messages')
                             .select('id, whatsapp_message_id, instance_id, direction, status, tenant_id, raw_payload')
                             .in('whatsapp_message_id', chunk);

                         if (existing && existing.length > 0) {
                             // Filtra por (instance_id, whatsapp_message_id) independente de JID/@lid em contacts, ignorando espelhos inbound
                             const outboundRows = existing.filter((e) => {
                                 if (e.direction === 'inbound') return false;
                                 const queuedItem = itemByMsgId.get(e.whatsapp_message_id);
                                 if (queuedItem?.instanceId && e.instance_id && e.instance_id !== queuedItem.instanceId) {
                                     return false;
                                 }
                                 return true;
                             });

                             const rowsToUpdate = outboundRows.filter(e => shouldAcceptStatusTransition(e.status, status));

                             if (rowsToUpdate.length > 0) {
                                 if (status === 'error') {
                                     for (const e of rowsToUpdate) {
                                         const qItem = itemByMsgId.get(e.whatsapp_message_id);
                                         const errorMeta = qItem?.errorMeta || {
                                             delivery_error_code: '0',
                                             error_message: formatWhatsappNackReasonPtBr('0'),
                                             failed_at: new Date().toISOString()
                                         };
                                         const updatedRawPayload = {
                                             ...(e.raw_payload && typeof e.raw_payload === 'object' ? e.raw_payload : {}),
                                             ...errorMeta,
                                             metadata: {
                                                 ...((e.raw_payload?.metadata && typeof e.raw_payload.metadata === 'object') ? e.raw_payload.metadata : {}),
                                                 ...errorMeta
                                             }
                                         };
                                         await this._safeUpdateMessageWithMetadata(e.id, {
                                             status: 'error',
                                             raw_payload: updatedRawPayload,
                                             updated_at: new Date().toISOString()
                                         }, errorMeta);
                                         const targetTenant = e.tenant_id || qItem?.tenantId || this.tenantId;
                                         if (targetTenant) {
                                             realtime.publishInboxEvent(targetTenant, 'message.update', {
                                                 id: e.id,
                                                 whatsapp_message_id: e.whatsapp_message_id,
                                                 status: 'error',
                                                 errorMessage: errorMeta.error_message,
                                                 error_message: errorMeta.error_message,
                                                 delivery_error_code: errorMeta.delivery_error_code,
                                                 metadata: errorMeta,
                                                 raw_payload: updatedRawPayload
                                             }).catch(() => {});
                                         }
                                     }
                                 } else {
                                     const idsToUpdate = rowsToUpdate.map(e => e.id);
                                     await supabase.from('messages').update({ status }).in('id', idsToUpdate);
                                     for (const e of rowsToUpdate) {
                                         const targetTenant = e.tenant_id || this.tenantId;
                                         if (targetTenant) {
                                             realtime.publishInboxEvent(targetTenant, 'message.update', {
                                                 id: e.id,
                                                 whatsapp_message_id: e.whatsapp_message_id,
                                                 status
                                             }).catch(() => {});
                                         }
                                     }
                                 }
                             }

                             // Remove da fila as mensagens que foram encontradas no banco
                             for (const e of outboundRows) {
                                 this.statusUpdateQueue.delete(e.whatsapp_message_id);
                             }
                         }
                     }
                }
            }
        } catch (e) {
            console.error('[EventProcessor] Erro no flushStatusQueue:', e);
        } finally {
            if (this.statusFlushLock.release(statusToken)) {
                this.isFlushingStatus = false;
                this.flushingStatusStartedAt = 0;
            }
        }
    }
    
    async getTenantConfig(tenantId) {
        const cached = this.tenantConfigs.get(tenantId);
        // Cache por 60 segundos
        if (cached && (Date.now() - cached.timestamp < 60000)) {
            return cached.config;
        }

        let timer = null;
        try {
            const { data } = await Promise.race([
                retryWithBackoff(() => 
                    supabase.from('companies').select('ignore_groups').eq('tenant_id', tenantId).single(),
                    1, 400, 5000
                ),
                new Promise((_, reject) => {
                    timer = setTimeout(() => reject(new Error('TENANT_CONFIG_TIMEOUT')), 5000);
                })
            ]);
            // Default é true (ignorar grupos) para retrocompatibilidade
            const config = { ignore_groups: data && data.ignore_groups !== null ? data.ignore_groups : true };
            this.tenantConfigs.set(tenantId, { config, timestamp: Date.now() });
            return config;
        } catch (e) {
            return cached?.config || { ignore_groups: true }; 
        } finally {
            if (timer) clearTimeout(timer);
        }
    }

    async _shouldSuppressTechnicalSupportSilentAck({
        tenantId = null,
        instanceId = null,
        conversationId = null,
        instanceConfig = null,
        botSettings = null,
        inboundText = '',
        msgType = 'text',
        resolvedMediaUrl = null,
        resolvedMediaItems = [],
        currentMessageId = null,
        currentWhatsappMessageId = null
    } = {}) {
        try {
            if (interceptSilentClosureToken(inboundText).silentAck) {
                return true;
            }

            const isTechSupport = isTechnicalSupportContext({
                botSettings,
                instanceConfig,
                instanceId: instanceId || '',
                instanceName: instanceConfig?.display_name || instanceConfig?.name || ''
            });
            if (!isTechSupport) return false;

            const hasMedia = Boolean(
                (msgType && msgType !== 'text') ||
                resolvedMediaUrl ||
                (Array.isArray(resolvedMediaItems) &&
                    resolvedMediaItems.some(
                        (it) => it && (it.mediaUrl || (it.messageType && it.messageType !== 'text'))
                    ))
            );
            if (hasMedia) return false;

            if (!isCandidateTechnicalSupportClosingAckOrWishEcho(inboundText)) {
                return false;
            }

            if (!conversationId) return false;

            // Se já houver mensagens não-ack acumuladas no debounce ativo do AutomationWorker para esta conversa, não descarta isoladamente
            const pendingJob = AutomationWorker.pendingJobs?.get(conversationId);
            if (pendingJob && !pendingJob.cancelled && Array.isArray(pendingJob.textMessages)) {
                const hasSubstantivePending = pendingJob.textMessages.some(
                    (txt) => txt && !isCandidateTechnicalSupportClosingAckOrWishEcho(txt)
                );
                if (hasSubstantivePending) {
                    return false;
                }
            }

            const db = this.db || defaultSupabase;
            const { data: recentRows, error } = await db
                .from('messages')
                .select('id, whatsapp_message_id, sender_type, direction, message_type, media_url, text_content, transcription, timestamp')
                .eq('tenant_id', tenantId)
                .eq('conversation_id', conversationId)
                .neq('sender_type', 'system')
                .order('timestamp', { ascending: false })
                .limit(10);

            if (error || !Array.isArray(recentRows) || recentRows.length === 0) {
                return false;
            }

            const outboundCtx = extractRecentOutboundContextForSilentAck(recentRows, {
                currentInboundMessageId: currentMessageId,
                currentInboundWhatsappId: currentWhatsappMessageId
            });
            if (outboundCtx.hasPendingSubstantiveInbound) {
                return false;
            }

            const shouldSuppress = shouldSuppressTechnicalSupportClosingAck({
                isTechnicalSupport: true,
                inboundText,
                hasMedia: false,
                lastOutboundText: outboundCtx.lastOutboundText,
                lastOutboundTimestamp: outboundCtx.lastOutboundTimestamp
            });

            if (shouldSuppress) {
                console.info(
                    '[SupportSilentAck] Confirmação curta de encerramento silenciada no suporte técnico',
                    {
                        conversationId,
                        instanceId,
                        inboundText: String(inboundText || '').trim()
                    }
                );
                return true;
            }
            return false;
        } catch (err) {
            console.warn('[EventProcessor] Aviso não-bloqueante ao validar SupportSilentAck:', err?.message || err);
            return false;
        }
    }

    async getInstanceConfig(instanceId) {
        return this.instanceConfigLoader.getConfig(instanceId);
    }

    async resolveInstanceTenantId(instanceId, fallbackTenantId) {
        if (!instanceId) return fallbackTenantId;
        const cfg = await this.getInstanceConfig(instanceId);
        if (cfg && cfg._resolvedTenantId && cfg._resolvedTenantId !== '00000000-0000-0000-0000-000000000000') {
            return cfg._resolvedTenantId;
        }
        return fallbackTenantId || cfg?._resolvedTenantId || '00000000-0000-0000-0000-000000000000';
    }

    // Auxiliar: Filtra se é um grupo
    isGroup(jid) {
        return jid && jid.endsWith('@g.us');
    }

    // Auxiliar: Filtra se é um status, broadcast ou newsletter
    isBroadcast(jid) {
        return isBroadcast(jid);
    }

    // Auxiliar: Filtra se é um LID (Linked Device ID)
    isLid(jid) {
        return jid && jid.endsWith('@lid');
    }

    async resolveLidToPhone(instanceId, jid, sock, allowDbQuery = true) {
        if (!jid || !jid.includes('@lid')) return null;
        
        const cleanLid = jid.split('@')[0].split(':')[0].replace(/\D/g, '');
        const isRealResolvedPhone = (candidate) => {
            if (!candidate) return false;
            const digits = String(candidate).split('@')[0].split(':')[0].replace(/\D/g, '');
            if (!digits || digits === cleanLid) return false;
            return digits.length >= 10 && digits.length <= 13;
        };

        // 1. Try socket repository RAM
        if (sock?.signalRepository?.lidMapping) {
            try {
                const resolvedPn = await sock.signalRepository.lidMapping.getPNForLID(jid);
                if (resolvedPn && resolvedPn.includes('@s.whatsapp.net') && isRealResolvedPhone(resolvedPn)) {
                    const digits = resolvedPn.split('@')[0].split(':')[0].replace(/\D/g, '');
                    return `${digits}@s.whatsapp.net`;
                }
            } catch (err) {
                console.error('[EventProcessor] Erro resolveLidToPhone (SignalRepository):', err);
            }
        }
        
        // 2. Try memory cache RAM / sock.authState.keys
        try {
            if (typeof sock?.authState?.keys?.get === 'function') {
                const keyMap = await sock.authState.keys.get('lid-mapping', [`${cleanLid}_reverse`]);
                const mappedFromAuth = keyMap?.[`${cleanLid}_reverse`];
                if (isRealResolvedPhone(mappedFromAuth)) {
                    const digits = String(mappedFromAuth).split('@')[0].split(':')[0].replace(/\D/g, '');
                    return `${digits}@s.whatsapp.net`;
                }
            }
            const memCache = sessionCaches.get(instanceId);
            if (memCache) {
                const mappedPhone = memCache.get(`lid-mapping-${cleanLid}_reverse`);
                if (isRealResolvedPhone(mappedPhone)) {
                    const digits = String(mappedPhone).split('@')[0].split(':')[0].replace(/\D/g, '');
                    return `${digits}@s.whatsapp.net`;
                }
            }
        } catch (e) {
            // Silenciado
        }

        if (!allowDbQuery) return null;
        
        // 3. Try global wa_auth_keys query (LID mappings are globally constant)
        try {
            const { data: dbKeys } = await supabase
                .from('wa_auth_keys')
                .select('key_data')
                .eq('key_name', `lid-mapping-${cleanLid}_reverse`)
                .limit(1);
            if (dbKeys && dbKeys.length > 0 && isRealResolvedPhone(dbKeys[0].key_data)) {
                const digits = String(dbKeys[0].key_data).split('@')[0].split(':')[0].replace(/\D/g, '');
                return `${digits}@s.whatsapp.net`;
            }
        } catch (e) {
            // Silenciado
        }
        
        // 4. Try global contacts query (somente se o phone gravado for um telefone real e NÃO o próprio LID!)
        try {
            const { data: dbContact } = await supabase
                .from('contacts')
                .select('phone')
                .eq('whatsapp_jid', `${cleanLid}@lid`)
                .limit(1);
            if (dbContact && dbContact.length > 0 && isRealResolvedPhone(dbContact[0].phone)) {
                const digits = String(dbContact[0].phone).replace(/\D/g, '');
                return `${digits}@s.whatsapp.net`;
            }
        } catch (e) {
            // Silenciado
        }

        // 5. Try historical messages where raw_payload contains remoteJid = jid and has remoteJidAlt
        try {
            const { data: dbMsg } = await supabase
                .from('messages')
                .select('raw_payload')
                .filter('raw_payload->key->>remoteJid', 'eq', jid)
                .not('raw_payload->key->>remoteJidAlt', 'is', null)
                .limit(1);
            if (dbMsg && dbMsg.length > 0 && dbMsg[0].raw_payload?.key?.remoteJidAlt) {
                const foundPn = dbMsg[0].raw_payload.key.remoteJidAlt;
                if (foundPn && foundPn.includes('@s.whatsapp.net')) {
                    try {
                        const cleanPhone = foundPn.split('@')[0];
                        await supabase.from('wa_auth_keys').upsert({
                            instance_id: instanceId,
                            key_name: `lid-mapping-${cleanLid}_reverse`,
                            key_data: cleanPhone
                        }, { onConflict: 'instance_id, key_name' });
                    } catch (_) {}
                    return foundPn;
                }
            }
        } catch (e) {
            // Silenciado
        }
        
        return null;
    }

    async handleMessageUpsert(tenantId, instanceId, sock, m) {
        const supabase = this.db || defaultSupabase;
        const realtime = this.realtimeClient;
        if (!m || !m.messages || !Array.isArray(m.messages) || m.messages.length === 0) return;
        const instanceConfig = await this.getInstanceConfig(instanceId);
        if (instanceConfig?._resolvedTenantId && instanceConfig._resolvedTenantId !== '00000000-0000-0000-0000-000000000000') {
            tenantId = instanceConfig._resolvedTenantId;
        } else {
            tenantId = tenantId || instanceConfig?._resolvedTenantId || '00000000-0000-0000-0000-000000000000';
        }
        const allowedGroups = instanceConfig.enabled_groups || instanceConfig.allowed_groups || instanceConfig.enabledGroups || instanceConfig.allowedGroups || [];
 
        for (const msg of m.messages) {
            if (!msg || !msg.key) continue;
            const msgId = msg.key?.id;
            if (msgId) {
                const safeInstanceId = instanceId || 'null_instance';
                const cacheKey = `${safeInstanceId}_${msgId}`;
                
                // Ignora stubs de falha de descriptografia (ex: Message absent from node) na validação do cache,
                // permitindo que o retry natural do WhatsApp/Baileys seja processado com sucesso.
                const isDecryptionFailureStub = msg.messageStubType && !msg.message;
                const isBulkHistoryDump = m.isHistorySyncDump === true;

                // Calcula a idade da mensagem para NUNCA descartar mensagens offline reais atrasadas (pós-reconexão).
                // O Baileys usa m.type = 'append' tanto para offline catch-up quanto para histórico; apenas dumps de
                // messaging-history.set (>4h) devem respeitar sync_history=false / is_api_only=true.
                const rawTimestamp = typeof msg.messageTimestamp === 'number'
                    ? msg.messageTimestamp
                    : (msg.messageTimestamp?.low || Math.floor(Date.now() / 1000));
                const msgAgeSecs = Math.floor(Date.now() / 1000) - rawTimestamp;
                const isAncientHistory = msgAgeSecs > 4 * 3600; // Mais de 4 horas

                if ((instanceConfig.sync_history === false || instanceConfig.is_api_only === true) && isBulkHistoryDump && isAncientHistory && !msg.key?.fromMe) {
                    console.log(`[EventProcessor] Ignorando payload de histórico antigo/legado (${Math.round(msgAgeSecs / 3600)}h atrás) para instância ${instanceId}. ID: ${msgId}`);
                    continue;
                }
                
                if (!isDecryptionFailureStub && this.processedMessagesCache.has(cacheKey)) {
                    // Mensagem já processada recentemente no worker local. Descarte limpo e silencioso.
                    continue;
                }
            }

            if (process.env.DEBUG_RAW_EVENTS === 'true') {
                try {
                    fs.appendFileSync('event_debug.log', new Date().toISOString() + ' QUEUED RAW PAYLOAD: ' + JSON.stringify(msg) + '\n');
                } catch(e){}
            }

            // Rastreabilidade E2E com Trace ID
            const msgText = extractTextFromMessage(msg);
            const traceMatch = (msgText || '').match(/E2E-[A-Za-z0-9-_]+/);
            const traceId = traceMatch ? traceMatch[0] : null;

            if (traceId) {
                recordStructuredEvent({
                    event: 'BAILEYS_MESSAGES_UPSERT',
                    traceId,
                    instanceId,
                    direction: msg.key?.fromMe ? 'outbound' : 'inbound',
                    whatsappMessageId: msgId,
                    details: { remoteJid: msg.key?.remoteJid, fromMe: msg.key?.fromMe, type: m.type }
                });
            }

            let jid = msg.key.remoteJid;
            let originalLidJid = null;
            if (jid && jid.includes('@lid')) {
                const lidDigits = jid.split('@')[0].split(':')[0].replace(/\D/g, '');
                if (lidDigits) originalLidJid = `${lidDigits}@lid`;
            } else if (msg.key.remoteJidAlt && msg.key.remoteJidAlt.includes('@lid')) {
                const lidDigits = msg.key.remoteJidAlt.split('@')[0].split(':')[0].replace(/\D/g, '');
                if (lidDigits) originalLidJid = `${lidDigits}@lid`;
            }

            // [LID Sync Override]
            // Multi-device connections (WhatsApp Web/Desktop or linked phones) send outgoing 'fromMe' 
            // messages tagged with '@lid' in remoteJid, but they include the actual target phone in remoteJidAlt.
            // By extracting it here, we rescue the sync message and map it perfectly to the real contact.
            if (jid && jid.includes('@lid')) {
                if (msg.key.remoteJidAlt && msg.key.remoteJidAlt.includes('@s.whatsapp.net')) {
                    jid = msg.key.remoteJidAlt;
                } else {
                    let lidTimer = null;
                    try {
                        const resolvedPn = await Promise.race([
                            this.resolveLidToPhone(instanceId, jid, sock),
                            new Promise((resolve) => {
                                lidTimer = setTimeout(() => resolve(null), 4000);
                            })
                        ]);
                        if (resolvedPn) {
                            jid = resolvedPn;
                        }
                    } catch (_) {
                    } finally {
                        if (lidTimer) clearTimeout(lidTimer);
                    }
                }
            }

            if (!jid) continue;

            // Ignora status e LIDs isolados sem conteúdo de mensagem antes de qualquer I/O no banco
            if (this.isBroadcast(jid) || (this.isLid(jid) && !msg.message)) {
                continue;
            }
            
            // Ignora grupos se não estiverem na lista de permitidos antes de qualquer I/O no banco
            if (this.isGroup(jid)) {
                if (!allowedGroups.includes(jid)) {
                    continue;
                }
            }

            // [LID Sync / Ciphertext Error Override]
            // Ignora stubs de falha de descriptografia (ex: Message absent from node)
            // Se salvarmos isso como mensagem vazia, o retry natural da Baileys será descartado por duplicidade de ID.
            if (msg.messageStubType && !msg.message) {
                continue;
            }

            if (!msg.key?.fromMe && m.type === 'notify') {
                outboundDedupGuard.recordInboundActivity(instanceId, jid);
            }

            // Grava a mensagem na tabela wa_incoming_messages (logs do Edge) de forma assíncrona (não bloqueia o enfileiramento)
            if (!nodeSupabaseCircuitBreaker.isCircuitOpen()) {
                const fromMe = msg.key.fromMe || false;
                const pushName = msg.pushName || (fromMe ? 'Me' : null);
                let bodyText = '';
                let mType = 'text';
                
                const content = msg.message;
                if (content) {
                    const keys = Object.keys(content);
                    if (keys.length > 0) {
                        mType = keys[0];
                        const mTypeObj = content[mType];
                        bodyText = content.conversation || mTypeObj?.text || mTypeObj?.caption || '';
                    }
                }

                supabase.from('wa_incoming_messages').upsert({
                    instance_id: instanceId,
                    tenant_id: tenantId,
                    chat_jid: jid,
                    message_id: msg.key.id,
                    from_me: fromMe,
                    push_name: pushName,
                    body: bodyText,
                    message_type: mType,
                    raw_payload: msg
                }, { onConflict: 'instance_id, message_id' }).then(({ error: incErr }) => {
                    if (incErr && !isTransientSupabaseError(incErr)) {
                        console.warn('[EventProcessor] Aviso ao gravar wa_incoming_messages:', incErr.message);
                    }
                }, (err) => {
                    if (!isTransientSupabaseError(err)) {
                        console.warn('[EventProcessor] Falha de conexão ao gravar wa_incoming_messages (não impeditivo):', err.message);
                    }
                });
            }

            try {
                const ownerJid = sock?.user?.id;
                let ownerPhone = null;
                if (ownerJid) {
                     ownerPhone = ownerJid.split('@')[0].split(':')[0];
                }



                const phone = jid.split('@')[0].split(':')[0];
                const cleanJid = phone + '@' + jid.split('@')[1];
                jid = cleanJid; // Sobrescreve jid com o JID limpo sem o sufixo de device
                
                // Evita auto-respostas bot-loop, mas não deve bloquear a inserção da mensagem no BD
                // para que a interface (CRM) possa mostrar conversas de 'self-chat' (testes do próprio usuário).
                const isSelfChat = (ownerPhone && phone === ownerPhone);

                // Trata data da mensagem e classificação histórica antes de rotular a origem do envio fromMe
                const tsDate = parseWhatsAppTimestamp(msg.messageTimestamp);
                const isHistory = isHistoricalUpsert(m.type, tsDate);

                let content = this.extractMessageContent(msg);
                let textMessage = this.extractTextFromMessage(msg);
                const msgType = this.extractTypeFromMessage(msg);
                const controlPacket = classifyNonHumanOutboundPacket(msg, content);

                const humanCacheEntry = EventProcessor.humanMessagesCache && EventProcessor.humanMessagesCache.get(`${instanceId}_${msg.key.id}`);
                let isHuman = Boolean(humanCacheEntry);
                const botCacheEntry = EventProcessor.botMessagesCache && EventProcessor.botMessagesCache.get(`${instanceId}_${msg.key.id}`);
                let isBot = Boolean(botCacheEntry || msg.bot_name);
                let isAutomation = Boolean(EventProcessor.automationMessagesCache && EventProcessor.automationMessagesCache.has(`${instanceId}_${msg.key.id}`));

                // Escudo Anti-Falsa-Pausa de PDV/KDS (Companion Devices & Ecos Atrasados >60s):
                // Reconhece assinaturas reais de automação DataDivas/GastroFood/KDS ANTES de avaliar isLiveHumanOutbound.
                const pdvKdsAutoCheck = msg.key.fromMe
                    ? classifyPdvKdsAutomationMessage(textMessage)
                    : { isAutomation: false };
                if (msg.key.fromMe && pdvKdsAutoCheck.isAutomation && !isBot) {
                    isAutomation = true;
                    isHuman = false;
                }

                // Se for isSelfChat (enviado para si mesmo), apenas processe o evento "fromMe: true" para evitar duplicar a mensagem recebida e enviada
                if (isSelfChat && !msg.key.fromMe) {
                     console.info(`[Message Tracker] ℹ️ Ignorando evento fromMe:false em self-chat (evita duplicidade). JID: ${jid}`);
                     continue;
                }

                // Fallback multi-worker / restart: antes de classificar uma mensagem fromMe ao vivo como intervenção humana,
                // confirma se não existe registro em messages ou wa_outgoing_messages como bot/automation.
                const provisionalSenderType = msg.key.fromMe
                    ? (isBot ? 'bot' : ((isAutomation || controlPacket.skipHumanPause) ? 'automation' : 'human'))
                    : 'client';
                if (
                    msg.key.fromMe &&
                    !controlPacket.skipHumanPause &&
                    !isBot &&
                    !isAutomation &&
                    !isHuman &&
                    isRecentHumanOperatorMessage({ senderType: provisionalSenderType, isHistory, tsDate })
                ) {
                    const dbOrigin = await resolveAutomatedSenderFromDb({ supabase, instanceId, messageId: msg.key.id });
                    if (dbOrigin.senderType === 'bot') {
                        isBot = true;
                        if (dbOrigin.botName && !msg.bot_name) msg.bot_name = dbOrigin.botName;
                        if (dbOrigin.botId && !msg.bot_id) msg.bot_id = dbOrigin.botId;
                    } else if (dbOrigin.senderType === 'automation') {
                        isAutomation = true;
                    } else if (dbOrigin.senderType === 'human') {
                        isHuman = true;
                    }
                }

                // Pacotes de controle (pinInChatMessage, protocolMessage, pollUpdateMessage, senderKeyDistributionMessage)
                // nunca devem pausar a IA ou o Typebot como intervenção humana.
                const senderType = msg.key.fromMe
                    ? (isBot ? 'bot' : ((isAutomation || controlPacket.skipHumanPause) ? 'automation' : 'human'))
                    : 'client';
                const direction = msg.key.fromMe ? 'outbound' : 'inbound';
                const isLiveHumanOutbound = Boolean(
                    msg.key.fromMe &&
                    !isAutomation &&
                    !controlPacket.skipHumanPause &&
                    isRecentHumanOperatorMessage({ senderType, isHistory, tsDate })
                );

                if (msg.key.fromMe) {
                    if (botCacheEntry && typeof botCacheEntry === 'object') {
                        if (botCacheEntry.bot_name && !msg.bot_name) msg.bot_name = botCacheEntry.bot_name;
                        if (botCacheEntry.bot_id && !msg.bot_id) msg.bot_id = botCacheEntry.bot_id;
                    } else if (!isAutomation && humanCacheEntry && typeof humanCacheEntry === 'object') {
                        if (humanCacheEntry.operator_name && !msg.operator_name) msg.operator_name = humanCacheEntry.operator_name;
                        if (humanCacheEntry.operator_id && !msg.operator_id) msg.operator_id = humanCacheEntry.operator_id;
                    } else if (!isBot && !isAutomation && !isHuman && isLiveHumanOutbound && !msg.operator_name) {
                        msg.operator_source = 'whatsapp_device';
                    }

                    // Intervenção humana imediata (Web CRM ou aparelho WhatsApp/Desktop, incluindo companion append recente)
                    if (isLiveHumanOutbound) {
                        pauseAiImmediatelyForHumanOperator({
                            supabase,
                            AutomationWorker,
                            tenantId,
                            instanceId,
                            jid,
                            phone,
                            reason: msg.operator_source === 'whatsapp_device' ? 'envio_operador_whatsapp' : 'envio_operador_crm'
                        }).catch(() => {});
                    }
                }
                
                // Se for outbound (fromMe), o msg.pushName é o nome do PRÓPRIO aparelho (ex: Burguer Plus).
                // Não devemos atribuir ao nome do cliente (jid); e se o pushName vier vazio/genérico, mantemos o telefone.
                const pushName = (msg.key.fromMe && !isSelfChat)
                    ? phone
                    : sanitizeIncomingContactName(msg.pushName, phone);

                // Detecta e preserva flags nativas (ViewOnce e PTV - Vídeo Redondo)
                const rawRootMsg = msg?.message || {};
                if (rawRootMsg.viewOnceMessage || rawRootMsg.viewOnceMessageV2 || rawRootMsg.viewOnceMessageV2Extension || content?.imageMessage?.viewOnce || content?.videoMessage?.viewOnce || content?.audioMessage?.viewOnce) {
                    msg.viewOnce = true;
                }
                if (rawRootMsg.ptvMessage || content?.ptvMessage || content?.videoMessage?.ptv) {
                    msg.ptv = true;
                }

                // 1. Tratamento de Fixar / Desafixar Mensagem (pinInChatMessage)
                if (content && content.pinInChatMessage) {
                    const pinData = content.pinInChatMessage;
                    const targetMsgId = pinData.key?.id;
                    const isPinned = pinData.type === 1 || pinData.type === 'PIN_FOR_ALL';
                    if (targetMsgId) {
                        supabase.from('messages')
                            .select('id, raw_payload')
                            .eq('whatsapp_message_id', targetMsgId)
                            .maybeSingle()
                            .then(async ({ data: existingMsg }) => {
                                if (existingMsg) {
                                    const updatedPayload = {
                                        ...(existingMsg.raw_payload || {}),
                                        pinned: isPinned,
                                        pinned_at: isPinned ? new Date().toISOString() : null
                                    };
                                    await supabase.from('messages')
                                        .update({ raw_payload: updatedPayload, updated_at: new Date().toISOString() })
                                        .eq('id', existingMsg.id);
                                    realtime.publishInboxEvent(tenantId, 'message.update', {
                                        id: existingMsg.id,
                                        whatsapp_message_id: targetMsgId,
                                        raw_payload: updatedPayload
                                    }).catch(() => {});
                                }
                            }).catch(() => {});
                    }
                    continue;
                }

                // 2. Tratamento de Voto em Enquete Nativa (pollUpdateMessage) -> Decifra voto e alimenta Typebot/Chat
                if (content && content.pollUpdateMessage) {
                    try {
                        const pollUpdate = content.pollUpdateMessage;
                        const pollKey = pollUpdate.pollCreationMessageKey;
                        const pollMsgId = pollKey?.id;
                        let pollCreationMsg = null;

                        if (pollMsgId) {
                            const { data: dbPollMsg } = await supabase
                                .from('messages')
                                .select('id, text_content, raw_payload')
                                .eq('whatsapp_message_id', pollMsgId)
                                .maybeSingle();
                            if (dbPollMsg?.raw_payload) {
                                pollCreationMsg = dbPollMsg.raw_payload.message || dbPollMsg.raw_payload;
                            }
                        }

                        const pollContent = pollCreationMsg?.pollCreationMessage || pollCreationMsg?.pollCreationMessageV2 || pollCreationMsg?.pollCreationMessageV3;
                        const pollOptions = (pollContent?.options || []).map(o => o.optionName || o);
                        let selectedOptions = [];

                        if (pollUpdate.vote && pollCreationMsg?.messageContextInfo?.messageSecret && typeof decryptPollVote === 'function') {
                            try {
                                const toBufferSafe = (val) => {
                                    if (!val) return null;
                                    if (Buffer.isBuffer(val)) return val;
                                    if (val instanceof Uint8Array) return Buffer.from(val);
                                    if (typeof val === 'string') return Buffer.from(val, 'base64');
                                    if (val.type === 'Buffer' && Array.isArray(val.data)) return Buffer.from(val.data);
                                    if (typeof val === 'object') return Buffer.from(Object.values(val));
                                    return null;
                                };
                                const meId = jidNormalizedUser(sock?.user?.id || sock?.authState?.creds?.me?.id || '');
                                const pollCreatorJid = pollKey?.fromMe ? meId : jidNormalizedUser(pollKey?.participant || pollKey?.remoteJid || jid);
                                const voterJid = msg.key.fromMe ? meId : jidNormalizedUser(msg.key.participant || msg.key.remoteJid || jid);
                                const pollEncKey = toBufferSafe(pollCreationMsg.messageContextInfo.messageSecret);
                                const encPayload = toBufferSafe(pollUpdate.vote.encPayload);
                                const encIv = toBufferSafe(pollUpdate.vote.encIv);

                                if (pollEncKey && encPayload && encIv) {
                                    const decryptedVote = decryptPollVote({ encPayload, encIv }, {
                                        pollCreatorJid,
                                        pollMsgId,
                                        pollEncKey,
                                        voterJid
                                    });
                                    const selectedHashes = (decryptedVote?.selectedOptions || []).map(h => Buffer.from(h).toString('hex').toLowerCase());
                                    for (const optName of pollOptions) {
                                        const optHash = crypto.createHash('sha256').update(String(optName)).digest('hex').toLowerCase();
                                        if (selectedHashes.includes(optHash)) {
                                            selectedOptions.push(optName);
                                        }
                                    }
                                }
                            } catch (decErr) {
                                console.warn('[EventProcessor] Aviso ao decifrar voto de enquete via decryptPollVote:', decErr.message);
                            }
                        }

                        if (selectedOptions.length > 0) {
                            textMessage = selectedOptions.join(', ');
                            msg.pollVote = { pollMsgId, selectedOptions };
                        } else if (pollOptions.length > 0) {
                            textMessage = `🗳️ Voto em Enquete: ${pollContent?.name || ''}`;
                            msg.pollVote = { pollMsgId, selectedOptions: [] };
                        }
                    } catch (pollErr) {
                        console.warn('[EventProcessor] Erro ao processar pollUpdateMessage:', pollErr.message);
                    }
                }

                // 3. Tratamento de Carrinho / Pedido do Catálogo WhatsApp (orderMessage -> sock.getOrderDetails)
                if (content && content.orderMessage) {
                    const om = content.orderMessage;
                    let orderDetails = {
                        orderId: om.orderId,
                        token: om.token,
                        title: om.orderTitle || 'Pedido do Catálogo',
                        message: om.message || '',
                        itemCount: om.itemCount || 1,
                        totalAmount: om.totalAmount1000 ? Number(om.totalAmount1000) / 1000 : null,
                        currency: om.totalCurrencyCode || 'BRL',
                        products: []
                    };
                    orderDetails = await this.orderDetailsFetcher.enrich(instanceId, sock, om, orderDetails);
                    msg.orderDetails = orderDetails;
                    if (orderDetails.products && orderDetails.products.length > 0) {
                        const itemsLines = orderDetails.products.map(p => `• ${p.quantity}x *${p.name}* — R$ ${(p.price * p.quantity).toFixed(2)}`).join('\n');
                        const totalLine = orderDetails.totalAmount ? `\n💰 *Total do Carrinho:* R$ ${Number(orderDetails.totalAmount).toFixed(2)}` : '';
                        const obsLine = orderDetails.message ? `\n💬 *Obs:* ${orderDetails.message}` : '';
                        textMessage = `🛒 *CARRINHO RECEBIDO DO CATÁLOGO*\n\n${itemsLines}${totalLine}${obsLine}`;
                    }
                }

                if (content && content.protocolMessage) {
                    const p = content.protocolMessage;
                    
                    // Verifica se é uma edição de mensagem (MESSAGE_EDIT = 14)
                    // Ou se possui explicitamente a propriedade "editedMessage"
                    if (p.type === 14 || p.type === 'MESSAGE_EDIT' || p.editedMessage || content.editedMessage) {
                        const targetMsgId = p.key?.id || msg.key?.id;
                        if (msg.key?.id && targetMsgId && msg.key.id !== targetMsgId) {
                            this.registerEditMessageAlias(msg.key.id, targetMsgId);
                        }
                        if (targetMsgId) {
                             let newText = this.extractTextFromMessage({ message: p.editedMessage || content.editedMessage });
                             if (newText) {
                                 // Busca a mensagem original no banco preservando original_text e o status de entrega real (sem congelar em 'edited')
                                 supabase.from('messages')
                                     .select('id, text_content, raw_payload, status')
                                     .eq('whatsapp_message_id', targetMsgId)
                                     .maybeSingle()
                                     .then(async ({ data: existingMsg }) => {
                                         if (existingMsg) {
                                             const originalText = existingMsg.raw_payload?.original_text || existingMsg.text_content || '';
                                             const updatedPayload = {
                                                 ...(existingMsg.raw_payload || {}),
                                                 is_edited: true,
                                                 original_text: originalText,
                                                 edited_text: newText,
                                                 edited_at: new Date().toISOString(),
                                                 ...(msg.key?.id && msg.key.id !== targetMsgId ? { last_edit_message_id: msg.key.id } : {})
                                             };

                                             const baseStatus = (existingMsg.status && existingMsg.status !== 'edited')
                                                 ? existingMsg.status
                                                 : 'SERVER_ACK';
                                             const pendingSt = this.pendingStatuses?.get(targetMsgId)?.status || (msg.key?.id ? this.pendingStatuses?.get(msg.key.id)?.status : null);
                                             const preservedStatus = (pendingSt && shouldAcceptStatusTransition(baseStatus, pendingSt))
                                                 ? pendingSt
                                                 : baseStatus;

                                             await supabase.from('messages')
                                                 .update({
                                                     text_content: newText,
                                                     status: preservedStatus,
                                                     raw_payload: updatedPayload,
                                                     updated_at: new Date().toISOString()
                                                 })
                                                 .eq('id', existingMsg.id);

                                             console.log(`[EventProcessor] Mensagem editada atualizada com sucesso! ID: ${targetMsgId} | Status: ${preservedStatus} | Texto Original: "${originalText}" -> Novo: "${newText}"`);

                                             realtime.publishInboxEvent(tenantId, 'message.update', {
                                                 id: existingMsg.id,
                                                 whatsapp_message_id: targetMsgId,
                                                 text_content: newText,
                                                 status: preservedStatus,
                                                 raw_payload: updatedPayload
                                             }).catch(() => {});
                                         }
                                     })
                                     .catch(err => console.error('[EventProcessor] Erro ao atualizar mensagem editada:', err));
                             }
                        }
                        // Sempre pula o enfileiramento de protocolMessage de edição para evitar mensagens duplicadas fantasma na UI
                        continue; 
                    } 
                    
                    // Verifica se é uma mensagem apagada (REVOKE = 0)
                    else if (p.type === 0 || p.type === 'REVOKE') {
                        if (p.key && p.key.id) {
                            supabase.from('messages')
                                .update({ status: 'deleted' })
                                .eq('whatsapp_message_id', p.key.id)
                                .then(({ error }) => {
                                    if (error) console.error('[EventProcessor] Erro ao deletar mensagem:', error);
                                    else console.log('[EventProcessor] Mensagem apagada processada no banco:', p.key.id);
                                });

                            realtime.publishInboxEvent(tenantId, 'message.update', {
                                whatsapp_message_id: p.key.id,
                                status: 'deleted'
                            }).catch(() => {});
                        }
                        // Sempre pula o enfileiramento de protocolMessage de revoke
                        continue; 
                    }
                    
                    // Ignora silenciosamente outros protocolMessages (HISTORY_SYNC_NOTIFICATION, APP_STATE_SYNC_KEY_SHARE, etc)
                    continue; 
                }

                // Ignora silenciosamente pacotes de protocolo/chave/keepInChat sem carga útil conversacional
                if (controlPacket.shouldSkipQueue) {
                    continue;
                }

                // Marca no cache apenas quando a mensagem é válida e efetivamente enfileirada
                if (msg.key?.id) {
                    const safeInstanceId = instanceId || 'null_instance';
                    this.processedMessagesCache.set(`${safeInstanceId}_${msg.key.id}`, Date.now());
                    this.reconciliationAttempts?.add(msg.key.id);
                }

                // Em memória: empurra pra fila invés de dar AWAIT no BD cru.
                let resolvedBatchPushName = pushName;
                if (!isGroup(jid) && !isSelfChat) {
                    const extractedOrderName = textMessage
                        ? extractCustomerNameFromAutomationText(textMessage, { phone })
                        : null;
                    if (extractedOrderName) {
                        resolvedBatchPushName = extractedOrderName;
                    } else if (
                        !resolvedBatchPushName ||
                        resolvedBatchPushName === phone ||
                        isPlaceholderContactName(resolvedBatchPushName) ||
                        isPhoneOnlyContactName(resolvedBatchPushName, phone)
                    ) {
                        const pendingApiName = peekPendingExtractedContactName(tenantId, phone);
                        if (pendingApiName) {
                            resolvedBatchPushName = pendingApiName;
                        }
                    }
                }

                this.messageQueue.push({
                    tenantId,
                    instanceId,
                    sock,
                    rawMsg: msg,
                    phone,
                    pushName: resolvedBatchPushName,
                    jid,
                    originalLidJid,
                    timestamp: tsDate,
                    senderType,
                    direction,
                    msgType,
                    textMessage,
                    isSelfChat,
                    isHistory,
                    isLiveHumanOutbound
                });

                // Otimização de Baixa Latência (<1s): Força flush imediato da fila para mensagens em tempo real
                // (tanto mensagens do cliente no WhatsApp quanto do atendente no CRM ou aparelho)
                const isLiveRealtime = !isHistory || isLiveHumanOutbound;
                console.log(`[EventProcessor] [MSG_TRACE:INBOUND_ENQUEUED] Instância: ${instanceId} | MsgId: ${msg.key?.id} | De: ${phone} | Direção: ${direction} | Live: ${isLiveRealtime}`);

                if (this.autoFlushOnEnqueue !== false && (senderType === 'human' || isLiveRealtime)) {
                    if (this.isFlushing) {
                        this.flushPending = true;
                    } else {
                        setImmediate(() => this.flushQueue());
                    }
                }

            } catch (e) {
                console.error(`[EventProcessor] Erro ao engatilhar mensagem na Queue:`, e);
            }
        }
    }

    async flushQueue() {
        const supabase = this.db || defaultSupabase;
        const realtime = this.realtimeClient;
        if (this.messageQueue.length === 0 || nodeSupabaseCircuitBreaker.isCircuitOpen()) return;
        const batchToken = this.batchFlushLock.acquire({ batchSize: this.messageQueue.length });
        if (!batchToken) return;
        this.isFlushing = true;
        this.flushingStartedAt = Date.now();
        try {
        let hadTransientRetry = false;
        
        // Puxa até 1000 mensagens do buffer (Batch limit)
        let batch = this.messageQueue.splice(0, 1000);
        console.log(`[BatchProcessor] Drenando lote de ${batch.length} novas interações...`);

        // Filtra elementos pertencentes a instâncias deletadas para evitar violações de FK no banco (usando cache de 60s em RAM)
        const nowValidMs = Date.now();
        const uniqueInstanceIds = Array.from(new Set(batch.map(b => b.instanceId).filter(Boolean)));
        const uncachedInstanceIds = uniqueInstanceIds.filter(id => {
            const cachedAt = this.validInstancesCache?.get(id);
            return !cachedAt || (nowValidMs - cachedAt > 60000);
        });

        if (uncachedInstanceIds.length > 0) {
            try {
                const { data: existingInstances, error: instError } = await supabase
                    .from('whatsapp_instances')
                    .select('id')
                    .in('id', uncachedInstanceIds);
                
                if (instError) {
                    if (isTransientSupabaseError(instError) || nodeSupabaseCircuitBreaker.isCircuitOpen()) {
                        for (let i = batch.length - 1; i >= 0; i--) {
                            this.messageQueue.unshift(batch[i]);
                        }
                        this.isFlushing = false;
                        return;
                    }
                    console.warn('[BatchProcessor] Aviso ao buscar instâncias válidas:', instError.message || instError);
                } else {
                    const validInstanceSet = new Set((existingInstances || []).map(i => i.id));
                    for (const validId of validInstanceSet) {
                        this.validInstancesCache?.set(validId, nowValidMs);
                    }
                    const allValidSet = new Set([
                        ...uniqueInstanceIds.filter(id => !uncachedInstanceIds.includes(id)),
                        ...validInstanceSet
                    ]);
                    const filteredBatch = batch.filter(b => !b.instanceId || allValidSet.has(b.instanceId));
                    if (filteredBatch.length < batch.length) {
                        console.log(`[BatchProcessor] Ignoradas ${batch.length - filteredBatch.length} interações de instâncias deletadas/inválidas.`);
                        batch = filteredBatch;
                    }
                }
            } catch (err) {
                if (isTransientSupabaseError(err) || nodeSupabaseCircuitBreaker.isCircuitOpen()) {
                    for (let i = batch.length - 1; i >= 0; i--) {
                        this.messageQueue.unshift(batch[i]);
                    }
                    this.isFlushing = false;
                    return;
                }
                console.warn('[BatchProcessor] Aviso ao validar instâncias no banco:', err?.message || err);
            }
        }

        if (batch.length === 0) {
            this.isFlushing = false;
            return;
        }

        // Helper para variação de telefones brasileiros (8 vs 9 dígitos em DDDs BR 55+11..29)
        const getBrPhoneVariations = (phoneStr) => {
            if (!phoneStr) return [];
            const clean = String(phoneStr).replace(/\D/g, '');
            if (!clean) return [];
            const res = [clean];
            if (clean.startsWith('55') && clean.length === 13 && clean.charAt(4) === '9') {
                res.push(clean.substring(0, 4) + clean.substring(5));
            } else if (clean.startsWith('55') && clean.length === 12) {
                res.push(clean.substring(0, 4) + '9' + clean.substring(4));
            } else if (!clean.startsWith('55')) {
                res.push('55' + clean);
                if (clean.length === 11 && clean.charAt(2) === '9') {
                    res.push('55' + clean.substring(0, 2) + clean.substring(3));
                } else if (clean.length === 10) {
                    res.push('55' + clean.substring(0, 2) + '9' + clean.substring(2));
                }
            }
            return Array.from(new Set(res));
        };

        // DUAL-ROUTING MULTI-INSTÂNCIA INTERNA
        // Só executa se houver ao menos uma mensagem outbound no lote
        const hasOutbound = batch.some(b => b.direction === 'outbound');
        if (hasOutbound) {
            try {
                const tenantIds = Array.from(new Set(batch.map(b => b.tenantId).filter(Boolean)));
                if (tenantIds.length > 0) {
                    const now = Date.now();
                    let allTenantInstances = [];
                    const cacheKey = tenantIds.sort().join('_');
                    const cached = this.tenantInstancesCache?.get(cacheKey);

                    if (cached && (now - cached.timestamp < 60000)) {
                        allTenantInstances = cached.instances;
                    } else {
                        const { data: fetchedInstances } = await supabase
                            .from('whatsapp_instances')
                            .select('id, tenant_id, phone_number, display_name, status, assigned_node_id')
                            .in('tenant_id', tenantIds);

                        allTenantInstances = fetchedInstances || [];
                        if (this.tenantInstancesCache) {
                            this.tenantInstancesCache.set(cacheKey, { instances: allTenantInstances, timestamp: now });
                        }
                    }

                if (allTenantInstances && allTenantInstances.length > 1) {
                    const instByPhone = new Map();
                    for (const inst of allTenantInstances) {
                        if (inst.phone_number) {
                            for (const v of getBrPhoneVariations(inst.phone_number)) {
                                instByPhone.set(`${inst.tenant_id}_${v}`, inst);
                            }
                        }
                    }

                    const extraClones = [];
                    for (const b of batch) {
                        if (b.direction === 'outbound' && b.tenantId && b.instanceId) {
                            const targetInst = instByPhone.get(`${b.tenantId}_${b.phone}`);
                            // Só espelhar manualmente se a caixa destino NÃO estiver conectada nem em outro nó;
                            // quando conectada/ativa, o socket oficial recebe o messages.upsert real e aciona a IA normalmente.
                            const isTargetActiveSocket = targetInst?.status === 'connected';
                            const isTargetDifferentNode = Boolean(targetInst?.assigned_node_id && targetInst.assigned_node_id !== NODE_ID);
                            if (targetInst && targetInst.id !== b.instanceId && !isTargetActiveSocket && !isTargetDifferentNode) {
                                const senderInst = allTenantInstances.find(i => i.id === b.instanceId);
                                const senderPhone = senderInst?.phone_number || 'desconhecido';
                                
                                const alreadyInBatch = batch.some(x => x.instanceId === targetInst.id && x.direction === 'inbound' && (x.phone === senderPhone || x.textMessage === b.textMessage));
                                if (!alreadyInBatch) {
                                    extraClones.push({
                                        ...b,
                                        instanceId: targetInst.id,
                                        phone: senderPhone,
                                        jid: `${senderPhone}@s.whatsapp.net`,
                                        pushName: senderInst?.display_name || senderPhone,
                                        direction: 'inbound',
                                        senderType: 'client',
                                        isLiveHumanOutbound: false,
                                        isHistory: false,
                                        rawMsg: b.rawMsg ? {
                                            ...b.rawMsg,
                                            key: { ...(b.rawMsg.key || {}), fromMe: false },
                                            mirrored_internal: true
                                        } : b.rawMsg
                                    });
                                }
                            }
                        }
                    }
                    if (extraClones.length > 0) {
                        console.log(`[BatchProcessor] Dual-Routing: Adicionadas ${extraClones.length} mensagens de inbound espelhadas entre instâncias internas.`);
                        batch.push(...extraClones);
                    }
                }
            }
        } catch (dualErr) {
            console.warn('[BatchProcessor] Aviso no Dual-Routing de instâncias internas:', dualErr.message);
        }
        }
        
        try {
             this.batchFlushLock.setPhase(batchToken, 'contacts');
             // 1. Processa e Dedulplica Contatos (com preservação de @lid puro e auto-cura de LIDs disfarçados)
             const contactsMap = new Map();
             for(const b of batch) {
                 const key = `${b.tenantId}_${b.phone}`;
                 const lidJidForEntry = b.originalLidJid || (b.jid && b.jid.endsWith('@lid') ? b.jid : null);
                 if(!contactsMap.has(key)) {
                     contactsMap.set(key, {
                         tenant_id: b.tenantId,
                         instance_id: b.instanceId,
                         phone: b.phone,
                         name: b.pushName,
                         whatsapp_jid: b.jid,
                         original_lid_jid: lidJidForEntry
                     });
                 } else {
                     const existingEntry = contactsMap.get(key);
                     if (!existingEntry.original_lid_jid && lidJidForEntry) {
                         existingEntry.original_lid_jid = lidJidForEntry;
                     }
                     const currentWeak = !existingEntry.name || existingEntry.name === b.phone || isPlaceholderContactName(existingEntry.name) || isPhoneOnlyContactName(existingEntry.name, b.phone);
                     const incomingStrong = b.pushName && b.pushName !== b.phone && !isPlaceholderContactName(b.pushName) && !isPhoneOnlyContactName(b.pushName, b.phone);
                     if (currentWeak && incomingStrong) {
                         existingEntry.name = b.pushName;
                     }
                 }
             }

              // BULK UPSERT CONTACTS
              const contactsArray = Array.from(contactsMap.values());
              
              // Busca variações com 8 e 9 dígitos + chaves LID legadas para permitir auto-cura de contatos corrompidos com LID
              const phonesToSeek = Array.from(new Set(contactsArray.flatMap(c => {
                  const phone = c.phone || (c.whatsapp_jid ? c.whatsapp_jid.split('@')[0] : null);
                  const vars = phone ? getBrPhoneVariations(phone) : [];
                  if (c.original_lid_jid) {
                      const lidDigits = c.original_lid_jid.split('@')[0].replace(/\D/g, '');
                      if (lidDigits) vars.push(lidDigits);
                  }
                  return vars;
              })));
              const jidsToSeek = Array.from(new Set(contactsArray.flatMap(c => {
                  const list = [];
                  if (c.whatsapp_jid) list.push(c.whatsapp_jid);
                  if (c.original_lid_jid) {
                      const lidDigits = c.original_lid_jid.split('@')[0].replace(/\D/g, '');
                      list.push(c.original_lid_jid);
                      if (lidDigits) list.push(`${lidDigits}@s.whatsapp.net`);
                  }
                  return list;
              })));
              const tenantIdsToSeek = Array.from(new Set(contactsArray.map(c => c.tenant_id).filter(Boolean)));
              
              let existingMap = new Map();
              const contactBotStatusMap = new Map();
              const contactRowByIdMap = new Map();
              if (tenantIdsToSeek.length > 0 && (phonesToSeek.length > 0 || jidsToSeek.length > 0)) {
                  const [phonesRes, jidsRes] = await Promise.all([
                      phonesToSeek.length > 0 ? supabase.from('contacts').select('*').in('tenant_id', tenantIdsToSeek).in('phone', phonesToSeek) : Promise.resolve({ data: [] }),
                      jidsToSeek.length > 0 ? supabase.from('contacts').select('*').in('tenant_id', tenantIdsToSeek).in('whatsapp_jid', jidsToSeek) : Promise.resolve({ data: [] })
                  ]);
                  if (isTransientSupabaseError(phonesRes?.error) || isTransientSupabaseError(jidsRes?.error) || nodeSupabaseCircuitBreaker.isCircuitOpen()) {
                      const deferErr = new Error('TRANSIENT_SUPABASE_BATCH_DEFER: ' + (phonesRes?.error?.message || jidsRes?.error?.message || 'CircuitBreaker'));
                      deferErr.isTransientDefer = true;
                      throw deferErr;
                  }
                  const seenExistingIds = new Set();
                  const existingDbContacts = [];
                  for (const row of [...(phonesRes.data || []), ...(jidsRes.data || [])]) {
                      if (row?.id && seenExistingIds.has(row.id)) continue;
                      if (row?.id) seenExistingIds.add(row.id);
                      existingDbContacts.push(row);
                  }
                      
                  if (existingDbContacts.length > 0) {
                      for (const e of existingDbContacts) {
                          const mainKey = `${e.tenant_id}_${e.phone}`;
                          existingMap.set(mainKey, e);
                          if (e.whatsapp_jid) {
                              existingMap.set(`${e.tenant_id}_${e.whatsapp_jid}`, e);
                          }
                          const vars = getBrPhoneVariations(e.phone);
                          for (const v of vars) {
                              const varKey = `${e.tenant_id}_${v}`;
                              if (!existingMap.has(varKey)) {
                                  existingMap.set(varKey, e);
                              }
                          }
                          const isTempPaused = e.bot_paused_until && new Date(e.bot_paused_until) > new Date();
                          contactBotStatusMap.set(e.id, (e.bot_status === 'paused' || isTempPaused) ? 'paused' : 'active');
                          contactRowByIdMap.set(e.id, e);
                      }
                  }
              }

              const isDisguisedLidDigits = (digitsStr) => {
                  const d = String(digitsStr || '').replace(/\D/g, '');
                  return d.length >= 14 && d.length <= 16;
              };

              const uniqueContactsMap = new Map();
              for (const c of contactsArray) {
                  if (!c.phone && !c.whatsapp_jid) continue;
                  const rawPhone = c.phone || (c.whatsapp_jid ? c.whatsapp_jid.split('@')[0] : null);
                  if (!rawPhone) continue;

                  const currentTenant = c.tenant_id || '00000000-0000-0000-0000-000000000000';
                  const isIncomingPureLid = Boolean(c.whatsapp_jid && c.whatsapp_jid.endsWith('@lid'));
                  const lidDigits = c.original_lid_jid ? c.original_lid_jid.split('@')[0].replace(/\D/g, '') : (isIncomingPureLid ? rawPhone.replace(/\D/g, '') : '');
                  const lidJidCanonical = lidDigits ? `${lidDigits}@lid` : null;

                  let exByPhone = existingMap.get(`${currentTenant}_${rawPhone}`) || (c.whatsapp_jid ? existingMap.get(`${currentTenant}_${c.whatsapp_jid}`) : null);
                  if (!exByPhone && !isIncomingPureLid) {
                      const vars = getBrPhoneVariations(rawPhone);
                      for (const v of vars) {
                          exByPhone = existingMap.get(`${currentTenant}_${v}`);
                          if (exByPhone) break;
                      }
                  }

                  let exByLid = null;
                  if (lidDigits) {
                      exByLid =
                          existingMap.get(`${currentTenant}_${lidDigits}`) ||
                          existingMap.get(`${currentTenant}_${lidDigits}@lid`) ||
                          existingMap.get(`${currentTenant}_${lidDigits}@s.whatsapp.net`) ||
                          null;
                  }

                  // Auto-cura de contato existente que tinha LID de 14-16 dígitos gravado em phone/whatsapp_jid e agora descobriu telefone real
                  let ex = exByPhone;
                  let shouldHealLidContactToRealPhone = false;
                  if (!isIncomingPureLid && !exByPhone && exByLid && !isDisguisedLidDigits(rawPhone)) {
                      const oldWasLid =
                          exByLid.phone === lidDigits ||
                          isDisguisedLidDigits(exByLid.phone) ||
                          String(exByLid.whatsapp_jid || '').endsWith('@lid') ||
                          exByLid.whatsapp_jid === `${lidDigits}@s.whatsapp.net`;
                      if (oldWasLid) {
                          ex = exByLid;
                          shouldHealLidContactToRealPhone = true;
                      }
                  } else if (isIncomingPureLid && !ex && exByLid) {
                      ex = exByLid;
                  }

                  let targetPhone = rawPhone;
                  if (ex?.phone) {
                      if (shouldHealLidContactToRealPhone) {
                          targetPhone = rawPhone;
                      } else if (isIncomingPureLid && !isDisguisedLidDigits(ex.phone) && ex.phone !== lidDigits) {
                          // Se o contato no banco já possuía telefone real conhecido, preserva o telefone real (Seção 6.C)
                          targetPhone = ex.phone;
                      } else {
                          targetPhone = ex.phone;
                      }
                  }

                  const key = `${currentTenant}_${targetPhone}`;

                  if (!uniqueContactsMap.has(key)) {
                      const isGroupContact = (c.whatsapp_jid && c.whatsapp_jid.endsWith('@g.us')) || targetPhone.endsWith('@g.us');
                      let finalName;
                      if (isGroupContact) {
                          finalName = ex?.custom_name || ex?.name || (c.name && !c.name.includes('@g.us') && c.name !== targetPhone ? c.name : 'Grupo de WhatsApp');
                      } else {
                          finalName = resolveBatchContactName(ex, c.name, targetPhone);
                      }

                      let finalJid = c.whatsapp_jid;
                      if (isGroupContact) {
                          finalJid = finalJid || `${targetPhone}@g.us`;
                      } else if (isIncomingPureLid) {
                          // Se já conhecíamos um telefone real no contato existente, preserva @s.whatsapp.net (Seção 6.C);
                          // caso contrário (cliente @lid puro com número oculto pela Meta), mantém @lid sem fabricar @s.whatsapp.net falso!
                          if (ex?.phone && !isDisguisedLidDigits(ex.phone) && ex.phone !== lidDigits) {
                              finalJid = `${ex.phone}@s.whatsapp.net`;
                          } else {
                              finalJid = lidJidCanonical || `${targetPhone}@lid`;
                          }
                      } else if (!finalJid || finalJid.endsWith('@lid')) {
                          finalJid = `${targetPhone}@s.whatsapp.net`;
                      }

                      const validUuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
                      const rawId = ex?.id || (c.id && typeof c.id === 'string' && !c.id.includes('_') && c.id.length > 20 ? c.id : null);
                      const strId = rawId ? String(rawId).trim() : '';
                      const contactId = (strId && strId !== 'null' && strId !== 'undefined' && validUuidRegex.test(strId)) ? strId : crypto.randomUUID();

                      const existingMeta = (ex?.metadata && typeof ex.metadata === 'object') ? ex.metadata : null;
                      const contactMetadata = lidJidCanonical
                          ? { ...(existingMeta || {}), lid_jid: lidJidCanonical }
                          : existingMeta;

                      uniqueContactsMap.set(key, {
                          id: contactId,
                          tenant_id: currentTenant,
                          phone: targetPhone,
                          name: finalName,
                          whatsapp_jid: finalJid,
                          instance_id: c.instance_id || ex?.instance_id || null,
                          is_existing: Boolean(ex && ex.id),
                          _healed_from_lid: shouldHealLidContactToRealPhone ? lidDigits : null,
                          ...(contactMetadata && EventProcessor._contactsSupportsMetadata !== false ? { metadata: contactMetadata } : {}),
                          ...(ex ? {
                              custom_name: ex.custom_name || null,
                              company_ids: ex.company_ids || [],
                              tags: ex.tags || [],
                              notes: ex.notes || null,
                              email: ex.email || null,
                              document_number: ex.document_number || null,
                              document_type: ex.document_type || null,
                              fantasy_name: ex.fantasy_name || null
                          } : {})
                      });
                  }
              }

              const allContactsToProcess = Array.from(uniqueContactsMap.values());
              const contactsToUpdate = [];
              const contactsToInsert = [];

              const stripUnsupportedContactMetadata = (rows) => rows.map(({ metadata, ...rest }) => rest);
              const isMissingMetadataColumnErr = (err) => Boolean(
                  err && (
                      err.code === 'PGRST204' ||
                      String(err.message || '').includes("'metadata'") ||
                      String(err.message || '').includes('column "metadata"')
                  )
              );

              for (const item of allContactsToProcess) {
                  const { is_existing, _healed_from_lid, ...contactPayload } = item;
                  if (is_existing) {
                      if (_healed_from_lid) {
                          // Garante que não há outro contato no mesmo tenant com aquele phone antes de curar (evita 23505 unique constraint)
                          const { data: colliding } = await supabase
                              .from('contacts')
                              .select('id')
                              .eq('tenant_id', contactPayload.tenant_id)
                              .eq('phone', contactPayload.phone)
                              .neq('id', contactPayload.id)
                              .limit(1);
                          if (Array.isArray(colliding) && colliding.length > 0) {
                              contactPayload.phone = _healed_from_lid;
                          }
                      }
                      contactsToUpdate.push(contactPayload);
                  } else {
                      contactsToInsert.push(contactPayload);
                  }
              }
              
              let upsertedContacts = [];

              // 1. Atualizar contatos que já existem (onConflict por 'id' garante que NUNCA altera a primary key e evita erro 23503)
              if (contactsToUpdate.length > 0) {
                  let payloadUp = EventProcessor._contactsSupportsMetadata === false
                      ? stripUnsupportedContactMetadata(contactsToUpdate)
                      : contactsToUpdate;
                  let { data: resUp, error: errUp } = await supabase.from('contacts')
                      .upsert(payloadUp, { onConflict: 'id' })
                      .select('id, tenant_id, phone, whatsapp_jid');
                  if (errUp && isMissingMetadataColumnErr(errUp)) {
                      EventProcessor._contactsSupportsMetadata = false;
                      payloadUp = stripUnsupportedContactMetadata(contactsToUpdate);
                      ({ data: resUp, error: errUp } = await supabase.from('contacts')
                          .upsert(payloadUp, { onConflict: 'id' })
                          .select('id, tenant_id, phone, whatsapp_jid'));
                  }
                  if (!errUp && resUp) {
                      upsertedContacts.push(...resUp);
                  } else {
                      // Se falhar em lote, preserva referências conhecidas
                      upsertedContacts.push(...payloadUp);
                  }
              }

              // 2. Inserir novos contatos (onConflict por 'tenant_id, phone' cria ou ignora sem colidir)
              if (contactsToInsert.length > 0) {
                  let payloadIns = EventProcessor._contactsSupportsMetadata === false
                      ? stripUnsupportedContactMetadata(contactsToInsert)
                      : contactsToInsert;
                  let { data: resIns, error: errIns } = await supabase.from('contacts')
                      .upsert(payloadIns, { onConflict: 'tenant_id, phone', ignoreDuplicates: false })
                      .select('id, tenant_id, phone, whatsapp_jid');
                  if (errIns && isMissingMetadataColumnErr(errIns)) {
                      EventProcessor._contactsSupportsMetadata = false;
                      payloadIns = stripUnsupportedContactMetadata(contactsToInsert);
                      ({ data: resIns, error: errIns } = await supabase.from('contacts')
                          .upsert(payloadIns, { onConflict: 'tenant_id, phone', ignoreDuplicates: false })
                          .select('id, tenant_id, phone, whatsapp_jid'));
                  }
                  
                  if (!errIns && resIns) {
                      upsertedContacts.push(...resIns);
                  } else if (errIns) {
                      if (isTransientSupabaseError(errIns) || nodeSupabaseCircuitBreaker.isCircuitOpen()) {
                          const deferErr = new Error('TRANSIENT_SUPABASE_BATCH_DEFER: ' + (errIns.message || 'CircuitBreaker'));
                          deferErr.isTransientDefer = true;
                          throw deferErr;
                      }
                      console.info('[BatchProcessor] Inserção de novos contatos em lote encontrou conflito (código ' + (errIns.code || 'N/A') + '). Aplicando resolução resiliente...');
                      
                      // Busca contatos no DB para garantir recuperação de IDs reais em caso de concorrência
                      const [fbPhones, fbJids] = await Promise.all([
                          phonesToSeek.length > 0 ? supabase.from('contacts').select('id, tenant_id, phone, whatsapp_jid').in('tenant_id', tenantIdsToSeek.length > 0 ? tenantIdsToSeek : ['00000000-0000-0000-0000-000000000000']).in('phone', phonesToSeek) : Promise.resolve({ data: [] }),
                          jidsToSeek.length > 0 ? supabase.from('contacts').select('id, tenant_id, phone, whatsapp_jid').in('tenant_id', tenantIdsToSeek.length > 0 ? tenantIdsToSeek : ['00000000-0000-0000-0000-000000000000']).in('whatsapp_jid', jidsToSeek) : Promise.resolve({ data: [] })
                      ]);
                      const fallbackContacts = [...(fbPhones.data || []), ...(fbJids.data || [])];

                      const fallbackIdMap = new Map();
                      if (fallbackContacts) {
                          for (const fb of fallbackContacts) {
                              fallbackIdMap.set(`${fb.tenant_id}_${fb.phone}`, fb);
                              for (const v of getBrPhoneVariations(fb.phone)) {
                                  fallbackIdMap.set(`${fb.tenant_id}_${v}`, fb);
                              }
                              if (fb.whatsapp_jid) {
                                  fallbackIdMap.set(`${fb.tenant_id}_${fb.whatsapp_jid}`, fb);
                              }
                          }
                      }

                      for (const item of contactsToInsert) {
                          const existingFb = fallbackIdMap.get(`${item.tenant_id}_${item.phone}`) || (item.whatsapp_jid ? fallbackIdMap.get(`${item.tenant_id}_${item.whatsapp_jid}`) : null);
                          if (existingFb) {
                              upsertedContacts.push(existingFb);
                          } else {
                              try {
                                  const { data: singleRes, error: singleErr } = await supabase.from('contacts')
                                      .upsert(item, { onConflict: 'tenant_id, phone' })
                                      .select('id, tenant_id, phone, whatsapp_jid');
                                  if (!singleErr && singleRes && singleRes.length > 0) {
                                      upsertedContacts.push(...singleRes);
                                  } else {
                                      if (isTransientSupabaseError(singleErr) || nodeSupabaseCircuitBreaker.isCircuitOpen()) {
                                          const deferErr = new Error('TRANSIENT_SUPABASE_BATCH_DEFER: ' + (singleErr?.message || 'CircuitBreaker'));
                                          deferErr.isTransientDefer = true;
                                          throw deferErr;
                                      }
                                      // Se falhou, busca no banco pelo telefone ou JID existente
                                      const { data: found } = await supabase.from('contacts')
                                          .select('id, tenant_id, phone, whatsapp_jid')
                                          .eq('tenant_id', item.tenant_id)
                                          .or(`phone.eq.${item.phone}${item.whatsapp_jid ? `,whatsapp_jid.eq.${item.whatsapp_jid}` : ''}`)
                                          .limit(1)
                                          .maybeSingle();
                                      if (found) {
                                          upsertedContacts.push(found);
                                      } else {
                                          console.info('[BatchProcessor] Contato não pôde ser inserido nem recuperado:', singleErr?.message || 'Falha na inserção individual');
                                      }
                                  }
                              } catch (sErr) {
                                  if (sErr?.isTransientDefer || isTransientSupabaseError(sErr)) {
                                      throw sErr;
                                  }
                                  console.info('[BatchProcessor] Aviso na inserção individual de contato:', sErr?.message || sErr);
                              }
                          }
                      }
                  }
              }
             
             const contactIdMap = new Map(); // phone+tenant -> contact_id (mapeia variações 8 e 9 dígitos)
             for (const c of upsertedContacts) {
                 if (!c || !c.id) continue;
                 contactIdMap.set(`${c.tenant_id}_${c.phone}`, c.id);
                 if (c.whatsapp_jid) {
                     contactIdMap.set(`${c.tenant_id}_${c.whatsapp_jid}`, c.id);
                 }
                 const vars = getBrPhoneVariations(c.phone);
                 for (const v of vars) {
                     contactIdMap.set(`${c.tenant_id}_${v}`, c.id);
                 }
             }
             for (const item of allContactsToProcess) {
                 if (item._healed_from_lid && item.id) {
                     contactIdMap.set(`${item.tenant_id}_${item._healed_from_lid}`, item.id);
                     contactIdMap.set(`${item.tenant_id}_${item._healed_from_lid}@lid`, item.id);
                 }
             }

             // Auto-hidrata assincronamente contatos sem nome (ou apenas número) a partir do histórico de automação/PDV
             for (const item of allContactsToProcess) {
                 if (String(item.whatsapp_jid || '').endsWith('@g.us') || String(item.phone || '').endsWith('@g.us')) continue;
                 const persistedId = contactIdMap.get(`${item.tenant_id}_${item.phone}`) || item.id;
                 if (persistedId && isContactNameMissingOrNumeric(item, item.phone)) {
                     resolveAndHydrateContactName({
                         supabase,
                         tenantId: item.tenant_id,
                         contactInfo: {
                             id: persistedId,
                             tenant_id: item.tenant_id,
                             phone: item.phone,
                             name: item.name,
                             custom_name: item.custom_name || null,
                             whatsapp_jid: item.whatsapp_jid
                         }
                     }).catch(() => {});
                 }
             }
             
              this.batchFlushLock.setPhase(batchToken, 'messages_dedup');
              // 1.5 Resolve Duplicatas de Mensagens ANTES de mutar conversas ou processar mídias
              const allMessageIds = batch.map(b => b.rawMsg.key.id).filter(Boolean);
              const existingIdsSet = new Set();
              if (allMessageIds.length > 0) {
                  for (let i = 0; i < allMessageIds.length; i += 500) {
                      const chunk = allMessageIds.slice(i, i + 500);
                      const uniqueTenantIds = Array.from(new Set(batch.map(b => b.tenantId).filter(Boolean)));
                      const { data: existingMessages } = await supabase.from('messages')
                          .select('whatsapp_message_id, instance_id')
                          .in('tenant_id', uniqueTenantIds)
                          .in('whatsapp_message_id', chunk);
                      if (existingMessages) {
                          for (const m of existingMessages) {
                              const safeInstanceId = m.instance_id || 'null_instance';
                              existingIdsSet.add(`${safeInstanceId}_${m.whatsapp_message_id}`);
                          }
                      }
                  }
              }

              const uniqueBatchMap = new Map();
              for (const b of batch) {
                  const safeInstanceId = b.instanceId || 'null_instance';
                  const dedupKey = `${safeInstanceId}_${b.rawMsg.key.id}`;
                  if (!existingIdsSet.has(dedupKey)) {
                      uniqueBatchMap.set(dedupKey, b);
                  }
              }
              const activeBatch = Array.from(uniqueBatchMap.values());

              if (activeBatch.length === 0) {
                  console.log(`[BatchProcessor] Lote concluído sem novas requisições (todas as ${batch.length} mensagens já existiam).`);
                  return;
              }

              const convMap = new Map();
              for(const b of activeBatch) {
                  let cid = contactIdMap.get(`${b.tenantId}_${b.phone}`) || (b.jid ? contactIdMap.get(`${b.tenantId}_${b.jid}`) : null);
                  if (!cid) {
                      const targetPhone = getCanonicalBrPhone(b.phone) || b.phone;
                      const fallbackContact = upsertedContacts.find(sc => sc.tenant_id === b.tenantId && (sc.phone === targetPhone || sc.phone === b.phone || sc.whatsapp_jid === b.jid));
                      cid = fallbackContact?.id;
                  }

                  if (!cid) {
                      console.warn(`[BatchProcessor] Aviso: Contato não validado no banco para ${b.phone} (${b.jid}). Conversa ignorada para evitar violação de FK.`);
                      continue;
                  }
                  contactIdMap.set(`${b.tenantId}_${b.phone}`, cid);
                  if (b.jid) contactIdMap.set(`${b.tenantId}_${b.jid}`, cid);

                  const key = `${b.tenantId}_${b.instanceId || 'null_instance'}_${cid}`;
                  if (!convMap.has(key)) {
                      convMap.set(key, {
                          tenant_id: b.tenantId,
                          instance_id: b.instanceId,
                          contact_id: cid,
                          unread_count: 0,
                          last_message_preview: b.textMessage,
                          last_message_at: b.timestamp,
                          status: 'resolved',
                          has_inbound: false,
                          has_human_outbound: false,
                          has_automation_outbound: false,
                          only_automation_outbound: true
                      });
                  }
                  
                  const conv = convMap.get(key);
                  if (b.timestamp >= conv.last_message_at) {
                      conv.last_message_preview = b.textMessage;
                      conv.last_message_at = b.timestamp;
                  }
                  if (!b.isHistory || b.isLiveHumanOutbound) {
                      if (b.direction === 'inbound') {
                          conv.unread_count += 1;
                          conv.has_inbound = true;
                          conv.only_automation_outbound = false;
                      }
                      if (b.direction === 'outbound') {
                          if (b.senderType === 'automation') {
                              conv.has_automation_outbound = true;
                          } else if (b.senderType === 'human') {
                              conv.has_human_outbound = true;
                              conv.only_automation_outbound = false;
                              AutomationWorker.markHumanPause?.({ instanceId: b.instanceId, jid: b.jid, phone: b.phone, reason: 'envio_operador_lote' });
                              AutomationWorker.cancelPendingMessage?.(b.jid, 'envio_operador_lote', b.instanceId);
                              AutomationWorker.cancelPendingMessage?.(b.phone, 'envio_operador_lote', b.instanceId);
                          } else {
                              conv.only_automation_outbound = false;
                          }
                      }
                  }
              }
             
             // Verifica quais conversas já existem no banco
             const contactIds = Array.from(new Set(Array.from(convMap.values()).map(c => c.contact_id)));
             const { data: existingConvs, error: existError } = await supabase.from('conversations')
                  .select('id, tenant_id, instance_id, contact_id, unread_count, status, ai_paused, ai_paused_manually, snoozed_until, updated_at')
                  .in('contact_id', contactIds);
                  
             if(existError) throw new Error("Conversation Select Error: " + existError.message);
             
             const existingConvMap = new Map();
             for(const e of existingConvs) {
                 const instanceKey = e.instance_id || 'null_instance';
                 existingConvMap.set(`${e.tenant_id}_${instanceKey}_${e.contact_id}`, e);
             }
             
             const toInsertConvs = [];
             const toUpdateConvs = []; 
             
             const updatedStatusMap = new Map();
             const updatedAiPausedMap = new Map();
             const recentHumanGuardMap = new Map();
             const recentConvMsgsByConv = new Map();
             const courierOperationalAllowedConvKeySet = new Set();

             // Verifica no banco se um operador humano enviou mensagem recentemente (últimos 30 min para clientes / 20 min para entregadores)
             // antes de reabrir qualquer conversa para o robô (protege casos de Pix/atendimento humano ou pós-Resolver rápido).
             const candidateGuardConvIds = [];
             for (const [key, data] of convMap.entries()) {
                 const exist = existingConvMap.get(key);
                 const contactBotStatus = contactBotStatusMap.get(data.contact_id) || 'active';
                 const knownContactRow = contactRowByIdMap.get(data.contact_id) || null;
                 const isCourierCandidate = isActiveShiftCourier(knownContactRow);
                 const hasBridgeCandidate = hasActiveCustomerDeliveryBridge(knownContactRow, {
                     tenantId: data.tenant_id,
                     contactId: data.contact_id
                 });
                 if (
                     exist?.id &&
                     data.has_inbound &&
                     !data.has_human_outbound &&
                     (contactBotStatus !== 'paused' || isCourierCandidate || hasBridgeCandidate)
                 ) {
                     candidateGuardConvIds.push(exist.id);
                 }
             }
             if (candidateGuardConvIds.length > 0) {
                 try {
                     const sinceIso = new Date(Date.now() - DEFAULT_HUMAN_CONVERSATION_WINDOW_MS).toISOString();
                     const { data: recentConvMsgs } = await supabase
                         .from('messages')
                         .select('conversation_id, sender_type, direction, text_content, timestamp, raw_payload')
                         .in('conversation_id', candidateGuardConvIds)
                         .gte('timestamp', sinceIso)
                         .order('timestamp', { ascending: false })
                         .limit(Math.min(candidateGuardConvIds.length * 10, 100));

                     if (Array.isArray(recentConvMsgs) && recentConvMsgs.length > 0) {
                         for (const m of recentConvMsgs) {
                             if (!recentConvMsgsByConv.has(m.conversation_id)) recentConvMsgsByConv.set(m.conversation_id, []);
                             recentConvMsgsByConv.get(m.conversation_id).push(m);
                         }
                         for (const [convIdKey, msgsList] of recentConvMsgsByConv.entries()) {
                             const convRow = existingConvs.find((c) => c.id === convIdKey);
                             const cRow = convRow ? contactRowByIdMap.get(convRow.contact_id) : null;
                             const windowMs = isActiveShiftCourier(cRow)
                                 ? COURIER_HUMAN_TAKEOVER_WINDOW_MS
                                 : DEFAULT_HUMAN_CONVERSATION_WINDOW_MS;
                             const guard = evaluateRecentHumanConversationGuard(msgsList, { windowMs });
                             if (guard.blocked) {
                                 recentHumanGuardMap.set(convIdKey, guard);
                             }
                         }
                     }
                 } catch (guardErr) {
                     console.warn('[BatchProcessor] Aviso ao verificar histórico humano recente:', guardErr?.message || guardErr);
                 }
             }
             
             for(const [key, data] of convMap.entries()) {
                 const exist = existingConvMap.get(key);
                 const knownContactRow = contactRowByIdMap.get(data.contact_id) || null;
                 const contactBotStatus = contactBotStatusMap.get(data.contact_id) || 'active';
                 const isMemHumanPaused = Boolean(AutomationWorker.isRecentlyHumanPaused?.({
                     conversationId: exist?.id,
                     instanceId: data.instance_id,
                     contactId: data.contact_id
                 }));
                 const isDbHumanGuarded = Boolean(exist?.id && recentHumanGuardMap.has(exist.id));

                 const courierRouting = evaluateCourierOperationalRouting({
                     contact: knownContactRow,
                     conversation: exist,
                     recentMessages: (exist?.id && recentConvMsgsByConv.get(exist.id)) || [],
                     isMemHumanPaused: isMemHumanPaused || Boolean(data.has_human_outbound),
                     nowMs: Date.now()
                 });
                 const bypassLegacyPauseForCourier = Boolean(
                     courierRouting.isCourierMode &&
                     courierRouting.allowed &&
                     data.has_inbound &&
                     !data.has_human_outbound &&
                     !isDbHumanGuarded
                 );
                 if (bypassLegacyPauseForCourier) {
                     courierOperationalAllowedConvKeySet.add(key);
                 }

                 const effectiveExistForTransition = (bypassLegacyPauseForCourier && exist?.ai_paused)
                     ? { ...exist, ai_paused: false, ai_paused_manually: false }
                     : exist;
                 const isContactPaused = bypassLegacyPauseForCourier
                     ? false
                     : (contactBotStatus === 'paused' || isMemHumanPaused || isDbHumanGuarded);
                 const transition = resolveBatchConversationTransition(effectiveExistForTransition, data, isContactPaused);

                 const finalStatus = transition.status;
                 const finalAiPaused = transition.ai_paused;

                 if(exist) {
                      const updatePayload = {
                          id: exist.id,
                          tenant_id: exist.tenant_id || data.tenant_id,
                          instance_id: data.instance_id || exist.instance_id,
                          contact_id: exist.contact_id || data.contact_id,
                          unread_count: Number(exist.unread_count || 0) + Number(data.unread_count || 0),
                          last_message_preview: Array.from(String(data.last_message_preview || '')).slice(0, 500).join(''),
                          last_message_at: new Date(data.last_message_at).toISOString(),
                          updated_at: new Date().toISOString(),
                          status: finalStatus,
                          ai_paused: finalAiPaused,
                          ai_paused_manually: Boolean(transition.ai_paused_manually)
                      };

                      if (exist.status === 'snoozed' && finalStatus !== 'snoozed') {
                          updatePayload.snoozed_until = null;
                          updatePayload.snoozed_at = null;
                          updatePayload.snoozed_by = null;
                      }

                      toUpdateConvs.push(updatePayload);
                 } else {
                     toInsertConvs.push({
                         id: crypto.randomUUID(),
                         tenant_id: data.tenant_id,
                         instance_id: data.instance_id,
                         contact_id: data.contact_id,
                         status: finalStatus,
                         unread_count: data.unread_count,
                         last_message_preview: Array.from(String(data.last_message_preview || '')).slice(0, 500).join(''),
                         last_message_at: data.last_message_at.toISOString(),
                         ai_paused: finalAiPaused,
                         ai_paused_manually: Boolean(transition.ai_paused_manually)
                     });
                 }
                 
                 updatedStatusMap.set(key, finalStatus);
                 updatedAiPausedMap.set(key, finalAiPaused);
             }
             
             const insertedConvs = [];
              if(toInsertConvs.length > 0) {
                  const { data: res, error: errInst } = await supabase.from('conversations')
                      .insert(toInsertConvs)
                      .select('id, tenant_id, contact_id, instance_id');
                      
                  if(errInst) {
                        console.warn('[BatchProcessor] Insert conversas em lote falhou, tentando individualmente:', errInst.message);
                        for (const item of toInsertConvs) {
                            try {
                                const { data: itemRes } = await supabase.from('conversations')
                                    .insert([item])
                                    .select('id, tenant_id, contact_id, instance_id');
                                if (itemRes && itemRes.length > 0) insertedConvs.push(...itemRes);
                            } catch (sErr) {
                                console.error('[BatchProcessor] Erro na inserção individual de conversa:', sErr);
                            }
                        }
                  } else if (res) {
                        insertedConvs.push(...res);
                  }
              }
              
              if(toUpdateConvs.length > 0) {
                  const { data: res, error: errUp } = await supabase.from('conversations').upsert(toUpdateConvs, { onConflict: 'id' }).select('id, tenant_id, contact_id, instance_id');
                  if(errUp) console.warn('[BatchProcessor] Aviso: falha atualizando unread batch.', errUp.message);
              }
              
              // Agrupa os IDs das conversas finais no MAPA ESTRITO POR INSTÂNCIA (apenas conversas confirmadas no banco)
              const finalConvIdMap = new Map();
              for(const e of existingConvs) finalConvIdMap.set(`${e.tenant_id}_${e.instance_id || 'null_instance'}_${e.contact_id}`, e.id);
              for(const e of insertedConvs) finalConvIdMap.set(`${e.tenant_id}_${e.instance_id || 'null_instance'}_${e.contact_id}`, e.id);

             this.batchFlushLock.setPhase(batchToken, 'media_upload');
             // 3. Processa Mídias em Paralelo Segura (evitando Memory leaks)
             const humanOutboundConvIds = new Set();
             await Promise.all(activeBatch.map(async b => {
                 let cid = contactIdMap.get(`${b.tenantId}_${b.phone}`) || (b.jid ? contactIdMap.get(`${b.tenantId}_${b.jid}`) : null);
                 if (!cid) {
                     const targetPhone = getCanonicalBrPhone(b.phone) || b.phone;
                     const fallbackContact = upsertedContacts.find(sc => sc.tenant_id === b.tenantId && (sc.phone === targetPhone || sc.phone === b.phone || sc.whatsapp_jid === b.jid));
                     cid = fallbackContact?.id;
                 }

                 if (!cid) {
                     b.conversationId = null;
                     return;
                 }

                 const mapKey = `${b.tenantId}_${b.instanceId || 'null_instance'}_${cid}`;
                 b.conversationId = finalConvIdMap.get(mapKey) || finalConvIdMap.get(`${b.tenantId}_null_instance_${cid}`);

                 // Fallback isolado e seguro: se não tiver conversa mapeada, cria e aguarda confirmação real do banco
                 if (!b.conversationId) {
                     try {
                         const fallbackConvId = crypto.randomUUID();
                         const { data: convCreated, error: convErr } = await supabase.from('conversations').insert([{
                             id: fallbackConvId,
                             tenant_id: b.tenantId,
                             instance_id: b.instanceId,
                             contact_id: cid,
                             status: 'bot',
                             unread_count: 1,
                             last_message_preview: Array.from(String(b.textMessage || '')).slice(0, 500).join(''),
                             last_message_at: new Date(b.timestamp).toISOString()
                         }]).select('id').maybeSingle();

                         if (!convErr && convCreated) {
                             finalConvIdMap.set(mapKey, convCreated.id);
                             b.conversationId = convCreated.id;
                         } else {
                             const { data: convFound } = await supabase.from('conversations')
                                 .select('id')
                                 .eq('tenant_id', b.tenantId)
                                 .eq('contact_id', cid)
                                 .limit(1)
                                 .maybeSingle();
                             if (convFound) {
                                 finalConvIdMap.set(mapKey, convFound.id);
                                 b.conversationId = convFound.id;
                             } else {
                                 console.warn('[BatchProcessor] Falha ao criar conversa em fallback:', convErr?.message || 'Erro desconhecido');
                             }
                         }
                     } catch (fbErr) {
                         console.error('[BatchProcessor] Exceção no fallback de conversa:', fbErr?.message || fbErr);
                     }
                 }
                 
                 b.contactId = cid;
                 const matchedConvRow = existingConvMap.get(`${b.tenantId}_${b.instanceId}_${cid}`) || existingConvMap.get(`${b.tenantId}_null_instance_${cid}`);
                 b.convStatus = updatedStatusMap.get(mapKey) || matchedConvRow?.status || 'bot';
                 const isConvPaused = updatedAiPausedMap.has(mapKey) ? updatedAiPausedMap.get(mapKey) : (matchedConvRow?.ai_paused || false);
                 const contactBotStatus = contactBotStatusMap.get(cid) || 'active';
                 const isContactPaused = contactBotStatus === 'paused';
                 const isMemHumanPausedItem = Boolean(AutomationWorker.isRecentlyHumanPaused?.({
                     conversationId: b.conversationId,
                     instanceId: b.instanceId,
                     contactId: cid,
                     jid: b.jid,
                     phone: b.phone
                 }));
                 const isDbHumanGuardedItem = Boolean(b.conversationId && recentHumanGuardMap.has(b.conversationId));
                 const knownContactForBatchItem = contactRowByIdMap.get(cid) || null;
                 const isCourierOperationalAllowed = courierOperationalAllowedConvKeySet.has(mapKey);
                 const hasCustomerBridgeOverride = Boolean(
                     b.direction === 'inbound' &&
                     !isMemHumanPausedItem &&
                     !isDbHumanGuardedItem &&
                     hasActiveCustomerDeliveryBridge(knownContactForBatchItem, {
                         tenantId: b.tenantId,
                         contactId: cid,
                         rawPayload: b.rawMsg,
                         messageType: b.msgType,
                         textMessage: b.textMessage
                     })
                 );
                 b.isCourierOperationalAllowed = isCourierOperationalAllowed;
                 b.hasActiveDeliveryBridge = hasCustomerBridgeOverride;
                 b.convAiPaused = Boolean(isConvPaused);
                 b.contactPaused = Boolean(isContactPaused);
                 b.convSnoozedUntil = matchedConvRow?.snoozed_until || null;
                 b.isMemHumanPaused = isMemHumanPausedItem;
                 b.isDbHumanGuarded = isDbHumanGuardedItem;
                 b.aiPaused = (isCourierOperationalAllowed || hasCustomerBridgeOverride)
                     ? false
                     : (isConvPaused || isContactPaused || isMemHumanPausedItem || isDbHumanGuardedItem);
                 
                 if (!b.conversationId) return; // ignora falha bruta

                 if (b.senderType === 'human' && (!b.isHistory || b.isLiveHumanOutbound)) {
                     humanOutboundConvIds.add(b.conversationId);
                     pauseAiImmediatelyForHumanOperator({
                         supabase,
                         AutomationWorker,
                         tenantId: b.tenantId,
                         instanceId: b.instanceId,
                         conversationId: b.conversationId,
                         contactId: cid,
                         jid: b.jid,
                         phone: b.phone,
                         reason: b.rawMsg?.operator_source === 'whatsapp_device' ? 'envio_operador_whatsapp' : 'envio_operador_lote'
                     }).catch(() => {});
                 }
                 
                 // Tenta recuperar a URL/buffers do cache de mídias pendentes (outbound / Fast-Path)
                 if (!b.mediaUrl && b.rawMsg?.key?.id && EventProcessor.pendingMediaCache) {
                     const cachedUrl = EventProcessor.pendingMediaCache.get(b.rawMsg.key.id);
                     if (cachedUrl) {
                         b.mediaUrl = cachedUrl;
                     }
                 }
                 if (!b._audioBuffer && b.rawMsg?.key?.id && EventProcessor.pendingAudioBufferCache) {
                     const cachedAudio = EventProcessor.pendingAudioBufferCache.get(b.rawMsg.key.id);
                     if (cachedAudio?.buffer) {
                         b._audioBuffer = cachedAudio.buffer;
                         if (cachedAudio.mimeType && !b.mediaMetadata) {
                             b.mediaMetadata = { mime_type: cachedAudio.mimeType };
                         }
                     }
                 }
                 
                 if (!b.mediaUrl && ['image', 'video', 'audio', 'document'].includes(b.msgType)) {
                     // Pula canais de transmissão / newsletters do WhatsApp (não possuem chaves E2E padrão)
                     if (b.jid && (b.jid.endsWith('@newsletter') || b.jid.includes('newsletter'))) {
                         return;
                     }

                     try {
                         const mediaMeta = this.extractMediaMeta(b.rawMsg, b.msgType) || {};
                         
                         // Validação preventiva de integridade da chave de mídia (evita "Cannot derive from empty media key")
                         const rawMediaKey = mediaMeta.mediaKey;
                         const hasValidMediaKey = rawMediaKey && (
                             (Buffer.isBuffer(rawMediaKey) && rawMediaKey.length > 0) ||
                             (typeof rawMediaKey === 'string' && rawMediaKey.trim() !== '') ||
                             (Array.isArray(rawMediaKey) && rawMediaKey.length > 0) ||
                             (rawMediaKey instanceof Uint8Array && rawMediaKey.byteLength > 0)
                         );

                         if (!hasValidMediaKey) {
                             // Mídias sem chave criptográfica válida (ex: WhatsApp Newsletters/Canais ou mídias revogadas)
                             return;
                         }
                         
                         const doUpload = async () => {
                             let stream;
                             try {
                                 stream = await downloadContentFromMessage(mediaMeta, b.msgType.replace('Message', ''));
                             } catch (dlErr) {
                                 const dlMsg = dlErr?.message || String(dlErr || '');
                                 if (dlMsg.includes('Failed to fetch stream') && typeof b.sock?.updateMediaMessage === 'function' && b.rawMsg?.key) {
                                     try {
                                         const updatedMsg = await b.sock.updateMediaMessage(b.rawMsg);
                                         const refreshedMeta = this.extractMediaMeta(updatedMsg || b.rawMsg, b.msgType) || mediaMeta;
                                         stream = await downloadContentFromMessage(refreshedMeta, b.msgType.replace('Message', ''));
                                     } catch (refreshErr) {
                                         throw dlErr;
                                     }
                                 } else {
                                     throw dlErr;
                                 }
                             }
                             const mimeType = mediaMeta.mimetype || 'application/octet-stream';
                             const fileName = mediaMeta.fileName || 'media_' + Date.now();
                             const safeName = fileName.replace(/[^a-zA-Z0-9.\-]/g, '_');
                             const uniqueSuffix = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
                             const storagePath = `tenant_${b.tenantId}/instance_${b.instanceId}/${b.conversationId}/${uniqueSuffix}_${safeName}`;
                             
                             const tmpFilePath = path.join(os.tmpdir(), `${uniqueSuffix}_${safeName}`);
                             const writeStream = fs.createWriteStream(tmpFilePath);
                             let writeErr = null;
                             writeStream.on('error', (err) => { writeErr = err; });
                             for await(const chunk of stream) {
                                 if (writeErr) throw writeErr;
                                 writeStream.write(chunk);
                             }
                             writeStream.end();
                             await new Promise((resolve, reject) => {
                                 if (writeErr) return reject(writeErr);
                                 writeStream.on('finish', resolve);
                                 writeStream.on('error', reject);
                             });

                             if (!fs.existsSync(tmpFilePath)) {
                                 throw new Error('Temporary media file missing after write finish');
                             }
                             const stats = fs.statSync(tmpFilePath);
                             const fileSize = stats.size;
                             const supabaseUrl = process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL;
                             const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

                             // Otimização de Performance: Para arquivos comuns (<6MB como imagens, áudios e vídeos leves),
                             // realiza upload direto buffer/multipart (<200ms) sem o overhead do protocolo TUS resumable.
                             let directUploadSuccess = false;
                             let cachedAudioBuffer = null;
                             let cachedImageBuffer = null;
                             let cachedDocumentBuffer = null;
                             if (fileSize < 6 * 1024 * 1024) {
                                 try {
                                     const fileBuffer = fs.readFileSync(tmpFilePath);
                                     if (b.msgType === 'audio' && !b.isHistory) {
                                         cachedAudioBuffer = fileBuffer;
                                     } else if (b.msgType === 'image' && !b.isHistory) {
                                         cachedImageBuffer = fileBuffer;
                                     } else if (b.msgType === 'document' && !b.isHistory) {
                                         cachedDocumentBuffer = fileBuffer;
                                     }
                                     const { error: directErr } = await supabase.storage
                                         .from('chat_media')
                                         .upload(storagePath, fileBuffer, {
                                             contentType: mimeType,
                                             upsert: true
                                         });
                                     if (!directErr) {
                                         directUploadSuccess = true;
                                     }
                                 } catch (directExc) {
                                     console.log('[BatchProcessor] Upload direto falhou, usando TUS resumable fallback:', directExc.message);
                                 }
                             }

                             if (!directUploadSuccess) {
                                 await new Promise((resolve, reject) => {
                                     if (!fs.existsSync(tmpFilePath)) {
                                         return reject(new Error('Temporary media file missing before TUS upload'));
                                     }
                                     const fileStream = fs.createReadStream(tmpFilePath);
                                     fileStream.on('error', (streamErr) => reject(streamErr));
                                     const upload = new tus.Upload(fileStream, {
                                         endpoint: `${supabaseUrl}/storage/v1/upload/resumable`,
                                         retryDelays: [0, 1000, 3000],
                                         headers: {
                                             Authorization: `Bearer ${supabaseKey}`,
                                             'x-upsert': 'true'
                                         },
                                         uploadDataDuringCreation: true,
                                         metadata: {
                                             bucketName: 'chat_media',
                                             objectName: storagePath,
                                             contentType: mimeType
                                         },
                                         chunkSize: 6 * 1024 * 1024,
                                         uploadSize: fileSize,
                                         onError: (error) => reject(error),
                                         onSuccess: () => resolve()
                                     });
                                     upload.start();
                                 });
                             }

                             const audioBuffer = cachedAudioBuffer || (
                                 (b.msgType === 'audio' && !b.isHistory && fileSize <= 12 * 1024 * 1024)
                                     ? (() => { try { return fs.readFileSync(tmpFilePath); } catch (_) { return null; } })()
                                     : null
                             );
                             const imageBuffer = cachedImageBuffer || (
                                 (b.msgType === 'image' && !b.isHistory && fileSize <= 8 * 1024 * 1024)
                                     ? (() => { try { return fs.readFileSync(tmpFilePath); } catch (_) { return null; } })()
                                     : null
                             );
                             const documentBuffer = cachedDocumentBuffer || (
                                 (b.msgType === 'document' && !b.isHistory && fileSize <= 12 * 1024 * 1024)
                                     ? (() => { try { return fs.readFileSync(tmpFilePath); } catch (_) { return null; } })()
                                     : null
                             );

                             try { fs.unlinkSync(tmpFilePath); } catch(e){}

                             const { data: publicUrlData } = supabase.storage.from('chat_media').getPublicUrl(storagePath);
                             const mediaUrl = publicUrlData.publicUrl;
                             const metadata = {
                                 mime_type: mimeType, file_name: fileName,
                                 file_size: fileSize,
                                 duration: mediaMeta.seconds, width: mediaMeta.width, height: mediaMeta.height,
                                 page_count: mediaMeta.pageCount, is_voice_note: mediaMeta.ptt || false
                             };
                             return { mediaUrl, metadata, audioBuffer, imageBuffer, documentBuffer };
                         };

                         // Inicia a promise de upload UMA ÚNICA VEZ para evitar colisões de stream
                         const uploadPromise = doUpload();
                         if (!b.isHistory && (b.msgType === 'audio' || b.msgType === 'image' || b.msgType === 'document')) {
                             b._uploadPromise = uploadPromise;
                         }

                         // Janela síncrona ágil de 1.2s: imagens, áudios e vídeos leves concluem instantaneamente (<200ms)
                         let mediaDeferTimer;
                         const timeoutPromise = new Promise((_, reject) => {
                             mediaDeferTimer = setTimeout(() => reject(new Error('MEDIA_BACKGROUND_DEFER')), 1200);
                         });
                         try {
                             const res = await Promise.race([uploadPromise, timeoutPromise]).finally(() => clearTimeout(mediaDeferTimer));
                             b.mediaUrl = res.mediaUrl;
                             b.mediaMetadata = res.metadata;
                             if (res.audioBuffer) b._audioBuffer = res.audioBuffer;
                             if (res.imageBuffer) b._imageBuffer = res.imageBuffer;
                             if (res.documentBuffer) b._documentBuffer = res.documentBuffer;
                         } catch (raceErr) {
                             if (raceErr.message === 'MEDIA_BACKGROUND_DEFER') {
                                 console.log(`[BatchProcessor] Upload de mídia diferido para background para não bloquear entrega imediata da mensagem. MsgId: ${b.rawMsg?.key?.id}`);
                                 // Conclui em background assíncrono REAPROVEITANDO A MESMA PROMISE ativa sem re-executar doUpload()
                                 uploadPromise.then(async (bgRes) => {
                                     if (bgRes?.mediaUrl) {
                                         const msgId = b.rawMsg?.key?.id;
                                         if (msgId) {
                                             const { data: updRows } = await supabase.from('messages')
                                                 .update({ media_url: bgRes.mediaUrl, media_metadata: bgRes.metadata })
                                                 .eq('whatsapp_message_id', msgId)
                                                 .select('*');

                                             realtime.publishInboxEvent(b.tenantId, 'message.update', {
                                                 whatsapp_message_id: msgId,
                                                 media_url: bgRes.mediaUrl,
                                                 media_metadata: bgRes.metadata
                                             }).catch(() => {});

                                             const dbRow = Array.isArray(updRows) ? updRows[0] : null;
                                             if (!b.isHistory && dbRow && (b.msgType === 'audio' || b.msgType === 'image' || b.msgType === 'document')) {
                                                 b.mediaUrl = bgRes.mediaUrl;
                                                 b.mediaMetadata = bgRes.metadata;
                                                 if (bgRes.audioBuffer) b._audioBuffer = bgRes.audioBuffer;
                                                 if (bgRes.imageBuffer) b._imageBuffer = bgRes.imageBuffer;
                                                 if (bgRes.documentBuffer) b._documentBuffer = bgRes.documentBuffer;
                                                 if (b.msgType === 'image' || b.msgType === 'document') {
                                                     const visionAccess = await this._isConversationAiActiveForVision(b).catch(() => ({ active: false }));
                                                     if (visionAccess.active) {
                                                         this._triggerMediaEnrichment(dbRow, b).catch(() => {});
                                                     } else {
                                                         b._imageBuffer = null;
                                                         b._documentBuffer = null;
                                                     }
                                                 } else {
                                                     this._triggerMediaEnrichment(dbRow, b).catch(() => {});
                                                 }
                                             }
                                         }
                                     }
                                 }).catch(bgErr => console.log('[BatchProcessor] Aviso: Mídia expirada/inacessível no upload background:', bgErr?.message || bgErr));
                             } else {
                                 const isMutedMediaErr = raceErr.message?.includes('empty media key') || raceErr.message?.includes('Bad MAC');
                                 if (isMutedMediaErr) {
                                     console.log(`[BatchProcessor] Aviso: Mídia ignorada sem chave de descriptografia para ${b.jid} (${raceErr.message}).`);
                                 } else {
                                     console.log(`[BatchProcessor] Aviso: Falha ao baixar mídia (${b.jid}): ${raceErr.message}`);
                                 }
                             }
                         }
                     } catch(err) {
                         console.log(`[BatchProcessor] Aviso: Mídia expirada/inacessível para JID ${b.jid}. (Normal em History Sync) -> ${err.message}`);
                     }
                 }
             }));
             
             // 4. INSERE TODAS AS MENSAGENS NUM CHUTE SÓ (COM DEDUPLICAÇÃO INTRA-LOTE E PRÉ-FILTRAGEM DE IDEMPOTÊNCIA)
             const mapRawProtoStatus = (rawSt) => {
                 if (rawSt === 4 || rawSt === 5 || rawSt === 'READ' || rawSt === 'PLAYED') return 'read';
                 if (rawSt === 3 || rawSt === 'DELIVERY_ACK') return 'delivered';
                 if (rawSt === 0 || rawSt === 'ERROR') return 'error';
                 if (rawSt === 2 || rawSt === 'SERVER_ACK') return 'SERVER_ACK';
                 return null;
             };
             const mappedMessages = activeBatch.map(b => {
                 const pendingEntry = this.pendingStatuses?.get(b.rawMsg.key.id);
                 const pendingStatus = pendingEntry?.status;
                 let finalOutboundStatus = 'SERVER_ACK';
                 if (b.direction !== 'inbound') {
                     const rawProtoSt = mapRawProtoStatus(b.rawMsg?.status);
                     if (rawProtoSt && shouldAcceptStatusTransition(finalOutboundStatus, rawProtoSt)) {
                         finalOutboundStatus = rawProtoSt;
                     }
                     if (pendingStatus && shouldAcceptStatusTransition(finalOutboundStatus, pendingStatus)) {
                         finalOutboundStatus = pendingStatus;
                     }
                 }
                 const finalRowStatus = b.direction === 'inbound' ? 'received' : finalOutboundStatus;
                 const enrichedRawPayload = (finalRowStatus === 'error' && pendingEntry?.errorMeta && b.rawMsg && typeof b.rawMsg === 'object')
                     ? { ...b.rawMsg, ...pendingEntry.errorMeta, metadata: { ...(b.rawMsg.metadata || {}), ...pendingEntry.errorMeta } }
                     : b.rawMsg;
                 
                 return {
                     tenant_id: b.tenantId,
                     instance_id: b.instanceId,
                     conversation_id: b.conversationId,
                     direction: b.direction,
                     message_type: b.msgType,
                     status: finalRowStatus,
                     text_content: b.textMessage,
                     whatsapp_message_id: b.rawMsg.key.id,
                     sender_type: b.senderType,
                     timestamp: b.timestamp.toISOString(),
                     raw_payload: enrichedRawPayload,
                     media_url: b.mediaUrl || null,
                     media_metadata: b.mediaMetadata || null
                 };
             }).filter(m => m.conversation_id);

             // 4.1 Deduplicação em memória dentro do próprio lote (evita colisão intra-lote de unique_whatsapp_message_id: tenant_id + instance_id + whatsapp_message_id)
             const seenInBatch = new Set();
             const messagesToInsert = [];
             for (const m of mappedMessages) {
                 const safeInstanceId = m.instance_id || 'null_instance';
                 const dedupeKey = `${m.tenant_id}_${safeInstanceId}_${m.whatsapp_message_id}`;
                 if (m.whatsapp_message_id) {
                     if (!seenInBatch.has(dedupeKey)) {
                         seenInBatch.add(dedupeKey);
                         messagesToInsert.push(m);
                     }
                 } else {
                     messagesToInsert.push(m);
                 }
             }
             
             let realInserted = [];
             const reconciledMessagesForMedia = [];
             
             if (messagesToInsert.length > 0) {
                  // 4.2 Pré-checagem silenciosa de mensagens que já existem no banco (evita disparar erro 23505 no Postgres)
                  const wIds = messagesToInsert.map(m => m.whatsapp_message_id).filter(Boolean);
                  const existingSet = new Set();
                  if (wIds.length > 0) {
                      try {
                          const { data: existingRows } = await supabase.from('messages')
                              .select('whatsapp_message_id, tenant_id, instance_id')
                              .in('whatsapp_message_id', wIds);
                          if (existingRows) {
                              existingRows.forEach(r => {
                                  const safeInst = r.instance_id || 'null_instance';
                                  existingSet.add(`${r.tenant_id}_${safeInst}_${r.whatsapp_message_id}`);
                              });
                          }
                      } catch (checkErr) {
                          // Falha silenciosa de checagem
                      }
                  }

                  this.batchFlushLock.setPhase(batchToken, 'outbound_reconcile');
                  // 4.2.1 Reconciliação atômica de placeholders outbound temporários (OUT_, EDGE_, optimistic-)
                  const outboundMessages = messagesToInsert.filter(m => m.direction === 'outbound' && m.whatsapp_message_id && m.text_content);
                  const placeholdersReconciled = new Set();
                  const usedPlaceholderIds = new Set();

                  if (outboundMessages.length > 0) {
                      for (let oi = 0; oi < outboundMessages.length; oi += 5) {
                          if (nodeSupabaseCircuitBreaker.isCircuitOpen()) break;
                          const outboundChunk = outboundMessages.slice(oi, oi + 5);
                          await Promise.allSettled(outboundChunk.map(async (m) => {
                              try {
                                  const mTime = new Date(m.timestamp).getTime();
                                  const { data: placeholders } = await supabase
                                      .from('messages')
                                      .select('id, whatsapp_message_id')
                                      .eq('conversation_id', m.conversation_id)
                                      .eq('direction', 'outbound')
                                      .eq('text_content', m.text_content)
                                      .or('whatsapp_message_id.like.OUT_%,whatsapp_message_id.like.EDGE_%,whatsapp_message_id.like.optimistic-%')
                                      .gte('timestamp', new Date(mTime - 90000).toISOString())
                                      .lte('timestamp', new Date(mTime + 90000).toISOString())
                                      .limit(5);

                                  const placeholder = (placeholders || []).find(p => 
                                      !usedPlaceholderIds.has(p.id) && (
                                          p.whatsapp_message_id?.startsWith('OUT_') || 
                                          p.whatsapp_message_id?.startsWith('EDGE_') || 
                                          p.whatsapp_message_id?.startsWith('optimistic-')
                                      )
                                  );

                                  if (placeholder) {
                                      usedPlaceholderIds.add(placeholder.id);
                                      await supabase
                                          .from('messages')
                                          .update({
                                              whatsapp_message_id: m.whatsapp_message_id,
                                              raw_payload: m.raw_payload,
                                              status: m.status || 'SERVER_ACK'
                                          })
                                          .eq('id', placeholder.id);
                                      placeholdersReconciled.add(m.whatsapp_message_id);
                                      reconciledMessagesForMedia.push({ ...m, id: placeholder.id });
                                      console.log(`[BatchProcessor] 🔄 Mensagem temporária ${placeholder.whatsapp_message_id} reconciliada para ID oficial do WhatsApp ${m.whatsapp_message_id}`);
                                  }
                              } catch (phErr) {}
                          }));
                      }
                  }

                  this.batchFlushLock.setPhase(batchToken, 'messages_insert');

                  // 4.3 Filtra somente as mensagens genuinamente inéditas
                  const trulyNewMessages = messagesToInsert.filter(m => {
                      const safeInst = m.instance_id || 'null_instance';
                      if (placeholdersReconciled.has(m.whatsapp_message_id)) return false;
                      return !existingSet.has(`${m.tenant_id}_${safeInst}_${m.whatsapp_message_id}`);
                  });

                  if (trulyNewMessages.length > 0) {
                      let { data: insertedMessages, error: msgErr } = await supabase.from('messages')
                         .insert(trulyNewMessages)
                         .select('*');
                         
                      if (!msgErr && insertedMessages) {
                          realInserted = insertedMessages;
                          console.log(`[BatchProcessor] [MSG_TRACE:DB_SAVED] ${realInserted.length} mensagens salvas com sucesso no Supabase!`);
                      } else if (msgErr) {
                          // Fallback resiliente 1 a 1 sem poluir console se for apenas duplicata residual
                          for (const m of trulyNewMessages) {
                              const { data: sData, error: sErr } = await supabase.from('messages')
                                  .insert([m])
                                  .select('*');
                              if (sData && sData.length > 0) {
                                  realInserted.push(sData[0]);
                              } else if (sErr && sErr.code !== '23505') {
                                  console.error(`[BatchProcessor] Erro na inserção individual para ID ${m.whatsapp_message_id}:`, sErr.message || sErr);
                              }
                          }
                          console.log(`[BatchProcessor] [MSG_TRACE:DB_SAVED] Resolução individual concluída. ${realInserted.length} mensagens salvas no Supabase.`);
                      }

                      // Registra telemetria de inserção no Supabase para mensagens E2E e marca como reconciliada
                      for (const ins of realInserted) {
                          if (ins.whatsapp_message_id) {
                              this.reconciliationAttempts?.add(ins.whatsapp_message_id);
                          }
                          const insText = ins.text || ins.body || '';
                          const insTraceMatch = insText.match(/E2E-[A-Za-z0-9-_]+/);
                          if (insTraceMatch) {
                              recordStructuredEvent({
                                  event: 'SUPABASE_INSERT_SUCCESS',
                                  traceId: insTraceMatch[0],
                                  instanceId: ins.instance_id,
                                  whatsappMessageId: ins.whatsapp_message_id,
                                  direction: ins.sender_type === 'client' ? 'inbound' : 'outbound'
                              });
                          }
                      }
                  } else {
                      console.log(`[BatchProcessor] Lote idempotente: todas as ${messagesToInsert.length} mensagens já existiam no banco.`);
                  }
             };
             
             // 4.9 Atualiza em tempo real o ciclo de vida PDV/KDS (active_order, courier_profile, etiquetas e realtime contact.updated)
             // para todas as mensagens de automação inseridas ou reconciliadas no lote (API /message/sendText, /api/messages ou companion devices).
             const automationLifecycleCandidates = [...realInserted, ...reconciledMessagesForMedia];
             for (const autoMsg of automationLifecycleCandidates) {
                 const bAuto = activeBatch.find(x => x.rawMsg.key.id === autoMsg.whatsapp_message_id && x.instanceId === autoMsg.instance_id);
                 if (!bAuto || bAuto.senderType !== 'automation') continue;
                 const autoAgeMs = Date.now() - new Date(bAuto.timestamp).getTime();
                 if (bAuto.isHistory && Number.isFinite(autoAgeMs) && autoAgeMs > 24 * 60 * 60 * 1000) continue;
                 processPdvKdsLifecycleEvent({
                     supabase,
                     realtime,
                     tenantId: bAuto.tenantId,
                     instanceId: bAuto.instanceId,
                     conversationId: bAuto.conversationId,
                     contactId: bAuto.contactId,
                     phone: bAuto.phone,
                     jid: bAuto.jid,
                     text: bAuto.textMessage,
                     timestamp: bAuto.timestamp
                 }).catch((errLc) => console.warn('[BatchProcessor] Aviso ao processar ciclo de vida PDV/KDS:', errLc?.message || errLc));
             }

             this.batchFlushLock.setPhase(batchToken, 'realtime_and_ai');
             // 5. Fire socket events para realtime no painel (FrontEnd)
             const fetchedPictures = new Set();
             const aiTriggerMap = new Map();

             for(const msg of realInserted) {
                 const b = activeBatch.find(x => x.rawMsg.key.id === msg.whatsapp_message_id && x.instanceId === msg.instance_id);
                 if (!b) continue;

                 if (!b.isHistory || b.isLiveHumanOutbound) {
                     realtime.publishInboxEvent(b.tenantId, 'message.new', {
                         message: msg,
                         contact_phone: b.phone,
                         conversation_id: b.conversationId
                     }).catch(() => {});

                     if (b.direction === 'inbound') {
                         const messageAgeSecs = (Date.now() - new Date(msg.timestamp).getTime()) / 1000;
                         if (messageAgeSecs < 120) {
                             PushService.sendNotification(b.tenantId, msg, b.phone, b.conversationId);
                         } else {
                             console.log(`[BatchProcessor] Push abortado para mensagem atrasada/offline (${Math.round(messageAgeSecs)}s atrás)`);
                         }

                         // Disparar Webhook Triggers para nova mensagem recebida
                         const cid = contactIdMap.get(`${b.tenantId}_${b.phone}`);
                         dispatchWebhookTriggers(b.tenantId, 'message_received', {
                             phone: b.phone,
                             message: b.textMessage,
                             conversation_id: b.conversationId,
                             contact_id: cid
                         }).catch(err => console.error('[WebhookTrigger] Falha ao despachar gatilho message_received:', err));

                         // Responde apenas se a conversa estiver sob os cuidados do bot ('bot' ou 'teste_robo')
                         // E não seja um self-chat nem conversa onde humano acabou de enviar mensagem no lote
                         if (
                             !b.isSelfChat &&
                             !b.aiPaused &&
                             !humanOutboundConvIds.has(b.conversationId) &&
                             !AutomationWorker.isRecentlyHumanPaused?.({
                                 conversationId: b.conversationId,
                                 instanceId: b.instanceId,
                                 contactId: cid,
                                 jid: b.jid,
                                 phone: b.phone
                             }) &&
                             (b.convStatus === 'bot' || b.convStatus === 'teste_robo' || b.convStatus === 'open')
                         ) {
                             const existingTrigger = aiTriggerMap.get(b.conversationId);
                             if (!existingTrigger) {
                                 aiTriggerMap.set(b.conversationId, { msg, b, items: [{ msg, b }] });
                             } else {
                                 existingTrigger.items.push({ msg, b });
                                 if (new Date(msg.timestamp) >= new Date(existingTrigger.msg.timestamp)) {
                                     existingTrigger.msg = msg;
                                     existingTrigger.b = b;
                                 }
                             }
                         }
                     }
                 }
                 
                 // Puxa a foto do perfil assincronamente com cache de 6h em RAM (evita roundtrips na Meta e no Supabase a cada mensagem)
                 if(b.sock && typeof b.sock.profilePictureUrl === 'function' && b.jid && !b.jid.includes('@g.us')) {
                     const picKey = `${b.tenantId}_${b.jid}`;
                     const lastPicFetch = this.profilePicCache?.get(picKey) || 0;
                     if (!fetchedPictures.has(picKey) && (Date.now() - lastPicFetch > 6 * 60 * 60 * 1000)) {
                         fetchedPictures.add(picKey);
                         if (this.profilePicCache) {
                             if (this.profilePicCache.size > 5000) {
                                 const oldestPicKey = this.profilePicCache.keys().next().value;
                                 if (oldestPicKey) this.profilePicCache.delete(oldestPicKey);
                             }
                             this.profilePicCache.set(picKey, Date.now());
                         }
                         b.sock.profilePictureUrl(b.jid, 'image')
                             .then(async (url) => {
                                 const cid = contactIdMap.get(`${b.tenantId}_${b.phone}`);
                                 if(cid && url) { 
                                     await supabase.from('contacts').update({ profile_picture_url: url }).eq('id', cid); 
                                 }
                             })
                             .catch(() => {});
                     }
                 }
             }

             // Executa os disparos da IA Luna consolidados (apenas a última mensagem de cada conversa no lote)
             for (const [convId, triggerData] of aiTriggerMap.entries()) {
                 const { msg, b } = triggerData;
                 
                 // SISTEMA ANTI-SPAM / RATE-LIMITER DE DISPAROS DE BOT
                 const now = Date.now();
                 let rateData = this.aiSendRateLimiter.get(convId);
                 if (!rateData) {
                     rateData = { timestamps: [] };
                 }
                 
                 // Filtra timestamps mais velhos que 60 segundos
                 rateData.timestamps = rateData.timestamps.filter(ts => now - ts < 60000);
                 
                 if (rateData.timestamps.length >= 15) { // Limite de 15 respostas de bot por minuto
                     console.log(`[EventProcessor] Anti-Spam Ativado para convId ${convId}. Excesso de disparos de bot detectados (${rateData.timestamps.length} em 60s). Pausando IA.`);
                     
                     try {
                         // Pausa a IA e define como status 'open' para operador humano
                         await supabase.from('conversations').update({ ai_paused: true, status: 'open' }).eq('id', convId);
                         
                         // Registra uma mensagem de aviso de sistema na conversa para avisar o Atendente
                         const alertMsgText = `⚠️ Atendimento automático pausado: Taxa limite de respostas da IA excedida (limite contra bloqueio ativado).`;
                         const { data: insertedMsg } = await supabase.from('messages').insert({
                             tenant_id: b.tenantId,
                             instance_id: b.instanceId,
                             conversation_id: convId,
                             direction: 'outgoing',
                             message_type: 'text',
                             status: 'sent',
                             text_content: alertMsgText,
                             sender_type: 'system',
                             raw_payload: { system_alert: true }
                         }).select().single();
                         
                         if (insertedMsg) {
                             realtime.publishInboxEvent(b.tenantId, 'message.new', {
                                 message: insertedMsg,
                                 contact_phone: b.phone,
                                 conversation_id: convId
                             }).catch(() => {});
                         }
                     } catch (dbErr) {
                         console.error(`[EventProcessor] Erro ao pausar IA por spam no banco:`, dbErr);
                     }
                     
                     // Limpa os timestamps para evitar loops de escrita repetidos
                     this.aiSendRateLimiter.delete(convId);
                     continue; // Ignora o disparo
                 }
                 
                 // Registra o novo disparo
                 rateData.timestamps.push(now);
                 this.aiSendRateLimiter.set(convId, rateData);
                 
                 this.getInstanceConfig(b.instanceId).then(async (instanceConfig) => {
                      // 1. Verifica se o robô está ativo para esta caixa de entrada (padrão true se undefined).
                      // Se `chat_enabled === true`, a caixa foi habilitada no Chat e não deve ser silenciada por resíduo legado de `is_api_only: true`.
                      const isExclusivelyApiOnly = instanceConfig.is_api_only === true && instanceConfig.chat_enabled !== true;
                      const botActive = instanceConfig.bot_active !== false && !isExclusivelyApiOnly;
                      if (!botActive) {
                          console.log(`[EventProcessor] Robô desativado nas configurações da caixa de entrada (${b.instanceId}). Silenciando robô.`);
                          return;
                      }

                      // 2. Verifica Whitelist de números de teste (Ambiente de Teste Real)
                      const hasTestNumbers = instanceConfig.bot_test_numbers && String(instanceConfig.bot_test_numbers).trim().length > 0;
                      let isTestAllowed = false;
                      let testNumbers = [];

                      if (hasTestNumbers) {
                          testNumbers = String(instanceConfig.bot_test_numbers)
                              .split(',')
                              .map(n => n.replace(/\D/g, ''))
                              .filter(n => n.length > 0);
                          
                          if (testNumbers.length > 0) {
                              const clientPhoneClean = String(b.phone || '').replace(/\D/g, '');
                              isTestAllowed = testNumbers.some(tn => {
                                  return clientPhoneClean.endsWith(tn) || tn.endsWith(clientPhoneClean);
                              });
                          }
                      }

                      const releaseTriggerBuffers = () => {
                          const cleanupItems = Array.isArray(triggerData.items) ? triggerData.items : [{ b }];
                          for (const it of cleanupItems) {
                              if (it?.b) {
                                  it.b._audioBuffer = null;
                                  it.b._imageBuffer = null;
                                  it.b._uploadPromise = null;
                              }
                          }
                      };

                      // 0. Se a IA estiver pausada (ai_paused: true), aborta imediatamente (prioridade absoluta do atendente humano)
                      // Exceção controlada: telefone homologado no Modo Sandbox (bot_test_numbers) sem intervenção humana nos últimos 30m
                      const isSandboxForceAllowed = hasTestNumbers && isTestAllowed && !b.isMemHumanPaused && !b.isDbHumanGuarded;
                      if (b.aiPaused && !isSandboxForceAllowed) {
                          console.log(`[EventProcessor] IA está pausada para a conversa ${b.conversationId} (contato: ${b.phone}). Silenciando robô.`);
                          releaseTriggerBuffers();
                          return;
                      }

                      // Se a conversa for 'open' (operador humano), o robô não deve atropelar o atendimento humano
                      // Exceção: Entregador ativo em Modo Logística ou Cliente respondendo à Ponte Motoboy ↔ Cliente (sem intervenção humana nos últimos 20-30 min)
                      if (b.convStatus === 'open' && !b.isCourierOperationalAllowed && !b.hasActiveDeliveryBridge) {
                          if (!isTestAllowed) {
                              console.log(`[EventProcessor] Conversa está aberta (operador humano) para o contato ${b.phone}. Silenciando robô.`);
                              releaseTriggerBuffers();
                              return;
                          }
                          console.log(`[EventProcessor] Sandbox Ativo: Forçando resposta da IA em chat 'open' para o celular homologado (${b.phone}).`);
                      } else if (testNumbers.length > 0 && !isTestAllowed) {
                          // Se houver whitelist de testes configurada na instância (Sandbox), todo celular precisa estar nela
                          console.log(`[EventProcessor] Sandbox da Instância Ativo: Mensagem do celular (${b.phone}) não está na whitelist de testes da instância. Silenciando robô.`);
                          releaseTriggerBuffers();
                          return;
                      }

                      try {
                          const {
                              resolvedText: effectiveAiText,
                              resolvedTranscription,
                              resolvedMediaUrl,
                              resolvedMediaItems
                          } = await this._resolveTriggerBatchText(triggerData);

                          if (isInternalSystemNotificationMessage(effectiveAiText)) {
                              console.log(`[EventProcessor] Notificação interna automatizada detectada na caixa ${b.instanceId} (${b.phone || b.jid}). Silenciando IA para evitar auto-resposta a alerta de sistema.`);
                              return;
                          }

                          if (!EventProcessor.tenantAiConfigCache) EventProcessor.tenantAiConfigCache = new Map();
                          const tenantCacheKey = String(b.tenantId || 'default');
                          let cachedTenantAi = EventProcessor.tenantAiConfigCache.get(tenantCacheKey);
                          if (!cachedTenantAi || (Date.now() - cachedTenantAi.timestamp > 4000)) {
                              const [{ data: companyData }, { data: allBotsData }] = await Promise.all([
                                  b.tenantId && b.tenantId !== '00000000-0000-0000-0000-000000000000'
                                      ? supabase.from('companies').select('global_ai_enabled, settings').eq('id', b.tenantId).maybeSingle()
                                      : Promise.resolve({ data: null }),
                                  supabase.from('bots').select('*').eq('tenant_id', b.tenantId)
                              ]);
                              cachedTenantAi = {
                                  companyData,
                                  botsData: allBotsData || [],
                                  timestamp: Date.now()
                              };
                              EventProcessor.tenantAiConfigCache.set(tenantCacheKey, cachedTenantAi);
                          }
                          const { companyData, botsData } = cachedTenantAi;

                          // 1. Prioridade do Flow Engine (Typebot Visual): executa independentemente do toggle de IA Generativa (`global_ai_enabled`),
                          // exceto em Modo Logística do Entregador ou Ponte Motoboy ↔ Cliente (evita disparar menu comercial ao motoboy ou engolir retorno da ponte!).
                          if (
                              b.tenantId &&
                              b.tenantId !== '00000000-0000-0000-0000-000000000000' &&
                              !b.isCourierOperationalAllowed &&
                              !b.hasActiveDeliveryBridge
                          ) {
                              try {
                                  const handledByFlow = await FlowEngine.processIncomingMessage({
                                      tenantId: b.tenantId,
                                      instanceId: b.instanceId,
                                      conversationId: b.conversationId,
                                      jid: b.jid,
                                      textMessage: effectiveAiText,
                                      mediaUrl: resolvedMediaUrl,
                                      messageType: b.msgType || 'text',
                                      transcription: resolvedTranscription,
                                      rawPayload: b.rawMsg,
                                      sock: b.sock
                                  });
                                  if (handledByFlow) {
                                      console.log(`[EventProcessor] Mensagem de ${b.phone || b.jid} tratada com sucesso pelo FlowEngine. Silenciando IA para evitar double-talk.`);
                                      return;
                                  }
                              } catch (flowErr) {
                                  console.error("[EventProcessor] Erro ao executar FlowEngine:", flowErr);
                              }
                          }

                          // 2. Verifica ativação da IA Generativa (respeitando override individual da caixa `inbox_ai_overrides` mesmo quando a IA Global está pausada).
                          const inboxOverrides = companyData?.settings?.inbox_ai_overrides;
                          const hasInboxOverride = b.instanceId && inboxOverrides && typeof inboxOverrides === 'object' && typeof inboxOverrides[b.instanceId] === 'boolean';
                          const effectiveAiEnabled = hasInboxOverride
                              ? inboxOverrides[b.instanceId]
                              : (!companyData || companyData.global_ai_enabled !== false);

                          if (!effectiveAiEnabled && b.convStatus !== 'teste_robo') {
                              console.log(`[BatchProcessor] IA Generativa está DESATIVADA para a caixa ${b.instanceId} (tenant ${b.tenantId})`);
                              return;
                          }

                          // Helper para identificar robôs com papel de Orquestrador/Maestro (não respondem diretamente)
                          const isOrchestratorBot = (bot) => {
                              if (!bot) return false;
                              const name = String(bot.name || '').toLowerCase();
                              const role = String(bot.role || '').toLowerCase();
                              const cat = String(bot.category || '').toLowerCase();
                              return name.includes('(orquestrador)') || name.includes('orquestrador') || role === 'orquestrador' || cat === 'orquestrador';
                          };

                          // Identifica se há um robô Orquestrador ativo para extrair diretrizes de roteamento
                          const orchestratorBot = botsData.find(bot => isOrchestratorBot(bot) && bot.status === 'active');

                          // Filtra APENAS os robôs especialistas elegíveis para responder ao cliente (exclui o Orquestrador)
                          const eligibleSpecialists = botsData.filter(bot => 
                              !isOrchestratorBot(bot) && 
                              bot.status === 'active' && 
                              bot.autoReply !== false && 
                              bot.channels && 
                              bot.channels.includes(b.instanceId)
                          );

                          let botData = null;
                          if (eligibleSpecialists.length > 0) {
                              if (eligibleSpecialists.length > 1) {
                                  console.log(`[EventProcessor] Múltiplos especialistas ativos (${eligibleSpecialists.length}) elegíveis. Iniciando roteamento por assunto...`);
                                  botData = await AutomationWorker.routeMessageToBot(
                                      eligibleSpecialists, 
                                      effectiveAiText, 
                                      b.tenantId, 
                                      b.conversationId,
                                      orchestratorBot?.systemPrompt
                                  );
                              } else {
                                  botData = eligibleSpecialists[0];
                              }
                          } else if (orchestratorBot && orchestratorBot.channels && orchestratorBot.channels.includes(b.instanceId) && orchestratorBot.autoReply !== false) {
                              // Fallback inteligente: Se o único robô ativo vinculado à caixa for o próprio bot (mesmo com orquestrador no nome)
                              // e não existirem especialistas adicionais para rotear, utiliza o robô ativo em vez de silenciar e ignorar o cliente!
                              console.log(`[EventProcessor] Apenas o robô "${orchestratorBot.name}" está ativo para a instância ${b.instanceId}. Assumindo atendimento direto unificado.`);
                              botData = orchestratorBot;
                          } else if (orchestratorBot) {
                              const warnKey = String(b.instanceId || 'default');
                              const lastWarn = EventProcessor.orchestratorWarnMap?.get(warnKey) || 0;
                              const now = Date.now();
                              if (now - lastWarn > 30 * 60 * 1000) {
                                  if (!EventProcessor.orchestratorWarnMap) EventProcessor.orchestratorWarnMap = new Map();
                                  EventProcessor.orchestratorWarnMap.set(warnKey, now);
                                  console.info(`[EventProcessor] Atenção: Apenas o Orquestrador (${orchestratorBot.name}) está ativo para a instância ${b.instanceId}. O Orquestrador é apenas roteador e NÃO envia mensagens diretamente aos clientes. Ative ao menos um especialista (ex: Luna Recepção).`);
                              }
                          }

                          // Se for teste_robo ou se ainda não achou botData, busca robô ativo de contingência
                          if (!botData) {
                              botData = botsData.find(bot => bot.status === 'active' && bot.autoReply !== false && bot.channels && bot.channels.includes(b.instanceId))
                                  || botsData.find(bot => bot.status === 'active' && bot.autoReply !== false)
                                  || null;
                              if (botData) {
                                  console.log(`[EventProcessor] Ativando robô de contingência "${botData.name}" para a caixa ${b.instanceId}.`);
                              }
                          }

                          if (!botData) {
                              console.log(`[EventProcessor] Nenhum especialista ativo ou elegível encontrado para a caixa de entrada ${b.instanceId}. Silenciando robô.`);
                          }

                          if (botData) {
                              // --- MODO SANDBOX / FILTRO DE TELEFONE DE TESTE ---
                              // Se o bot estiver em modo de teste (test_mode), ele responde estritamente
                              // apenas ao número de telefone definido em test_phone.
                              if (botData.test_mode === true) {
                                  const testPhoneClean = String(botData.test_phone || '').replace(/\D/g, '');
                                  const clientPhoneClean = String(b.phone || '').replace(/\D/g, '');
                                  
                                  if (clientPhoneClean !== testPhoneClean) {
                                      console.warn(`[EventProcessor] Sandbox Ativo: O bot ${botData.name} está em Modo de Teste e o celular recebido (${clientPhoneClean}) é diferente do celular sandbox (${testPhoneClean}). Silenciando robô.`);
                                      return;
                                  }
                                  console.log(`[EventProcessor] Sandbox Ativo: Mensagem do celular homologado (${clientPhoneClean}) autorizada para o bot ${botData.name}.`);
                              }

                              if (
                                  await this._shouldSuppressTechnicalSupportSilentAck({
                                      tenantId: b.tenantId,
                                      instanceId: b.instanceId,
                                      conversationId: b.conversationId,
                                      instanceConfig,
                                      botSettings: botData,
                                      inboundText: effectiveAiText,
                                      msgType: b.msgType || 'text',
                                      resolvedMediaUrl,
                                      resolvedMediaItems,
                                      currentMessageId: msg?.id || null,
                                      currentWhatsappMessageId: msg?.whatsapp_message_id || b.rawMsg?.key?.id || null
                                  })
                              ) {
                                  return;
                              }

                              // Roteia para a Luna (AI Agent)
                              AutomationWorker.processMessage({
                                  tenantId: b.tenantId,
                                  instanceId: b.instanceId,
                                  conversationId: b.conversationId,
                                  contactId: contactIdMap.get(`${b.tenantId}_${b.phone}`),
                                  jid: b.jid,
                                  textMessage: effectiveAiText,
                                  messageId: msg.id,
                                  whatsappMessageId: msg.whatsapp_message_id || b.rawMsg?.key?.id || null,
                                  messageType: b.msgType || 'text',
                                  mediaUrl: resolvedMediaUrl,
                                  transcription: resolvedTranscription,
                                  rawPayload: b.rawMsg || null,
                                  mediaItems: resolvedMediaItems || [],
                                  botId: botData.id,
                                  botSettings: botData,
                                  sock: b.sock,
                                  botDelay: instanceConfig.bot_delay,
                                  botInstructions: instanceConfig.bot_instructions
                              });
                          }
                      } catch (err) {
                          console.error("[EventProcessor] Erro ao buscar dados do banco ou no roteamento inteligente:", err);
                      } finally {
                          releaseTriggerBuffers();
                      }
                  }).catch(e => console.error("[BatchProcessor] Erro ao buscar config da instância:", e));
             }

             // Inicia enriquecimento multimodal automático (Áudios Cliente/Humano + Imagens) para TODAS as mensagens
             // não-históricas inseridas ou reconciliadas no lote, inclusive em chats pausados/abertos ou enviados por humanos (fromMe).
             const enrichCandidates = [...realInserted, ...reconciledMessagesForMedia];
             for (const msg of enrichCandidates) {
                 const b = activeBatch.find(x => x.rawMsg.key.id === msg.whatsapp_message_id && x.instanceId === msg.instance_id);
                 if (!b || (b.isHistory && !b.isLiveHumanOutbound)) continue;
                 const needsAudioEnrich = b.msgType === 'audio' && (b.mediaUrl || b._audioBuffer || b._uploadPromise);
                 const needsImageEnrich = b.msgType === 'image' && (b.mediaUrl || b._imageBuffer || b._uploadPromise);
                 const needsDocEnrich = b.msgType === 'document' && (b.mediaUrl || b._documentBuffer || b._uploadPromise);
                 if (needsAudioEnrich) {
                     this._triggerMediaEnrichment(msg, b).catch(() => {});
                 } else if (needsImageEnrich || needsDocEnrich) {
                     this._isConversationAiActiveForVision(b)
                         .then((visionAccess) => {
                             if (visionAccess.active) {
                                 return this._triggerMediaEnrichment(msg, b);
                             }
                             b._imageBuffer = null;
                             b._documentBuffer = null;
                             return null;
                         })
                         .catch(() => {
                             b._imageBuffer = null;
                             b._documentBuffer = null;
                         });
                 }
                 if (b.senderType === 'human' && b.msgType !== 'audio' && String(b.textMessage || '').trim().length >= 12) {
                     autoRagTrainer.scheduleHumanLearningPass?.(b.tenantId, b.conversationId);
                 }
             }

             for (const item of activeBatch) {
                 if (!aiTriggerMap.has(item.conversationId)) {
                     item._audioBuffer = null;
                     item._imageBuffer = null;
                     item._documentBuffer = null;
                     item._uploadPromise = null;
                 }
             }
             
             // Emitir trigger de recarregamento se houver mensagens de history no lote (pra interface atualizar em massa)
             if (realInserted.length > 0 && batch.some(b => b.isHistory)) {
                 const firstTenant = batch[0].tenantId;
                 realtime.publishInboxEvent(firstTenant, 'history.sync.completed', {
                     count: realInserted.length
                 }).catch(() => {});
             }
             
        } catch (e) {
             hadTransientRetry = true;
             const isTransient = Boolean(e?.isTransientDefer || isTransientSupabaseError(e) || nodeSupabaseCircuitBreaker.isCircuitOpen());
             if (isTransient) {
                 console.info(`[BatchProcessor] Pausando lote temporariamente para recuperação de conexão Supabase (${batch?.length || 0} mensagens preservadas na fila).`);
             } else {
                 console.error("[BatchProcessor] Flush Error Critico:", e);
             }
             // Re-enfileira os itens do lote mantendo a ordem cronológica para evitar perda de dados
             if (batch && batch.length > 0) {
                 for (let i = batch.length - 1; i >= 0; i--) {
                     const b = batch[i];
                     if (!isTransient) {
                         b.retryCount = (b.retryCount || 0) + 1;
                     }
                     if ((b.retryCount || 0) < 5) {
                         this.messageQueue.unshift(b);
                     } else {
                         const msgId = b.rawMsg?.key?.id || 'unknown';
                         console.error(`[BatchProcessor] EXCEÇÃO CRÍTICA: Mensagem ID ${msgId} descartada definitivamente após 5 tentativas de lote falhas.`);
                         if (process.env.DEBUG_RAW_EVENTS === 'true') {
                             try {
                                 fs.appendFileSync('discarded_messages.log', `${new Date().toISOString()} [LOTE FAILED] MsgId: ${msgId} - Payload: ${JSON.stringify(b.rawMsg)}\n`);
                             } catch (logErr) {}
                         }
                     }
                 }
             }
        } finally {
             if (this.batchFlushLock.release(batchToken)) {
                 this.isFlushing = false;
                 this.flushingStartedAt = 0;
             }
             if (!hadTransientRetry && !nodeSupabaseCircuitBreaker.isCircuitOpen() && (this.flushPending || this.messageQueue.length > 0)) {
                 this.flushPending = false;
                 setImmediate(() => this.flushQueue());
             }
        }
        } finally {
            if (this.batchFlushLock.release(batchToken)) {
                this.isFlushing = false;
                this.flushingStartedAt = 0;
            }
        }
    }

    async handleMessagingHistorySet(tenantId, instanceId, sock, payload) {
        if (!instanceId) return;

        // Processa o histórico de forma assíncrona fora da pilha do evento do socket para NÃO bloquear o event loop e prevenir disconects (Code 428/408)
        setImmediate(async () => {
            try {
                const { data: instCheck } = await supabase.from('whatsapp_instances').select('id, tenant_id').eq('id', instanceId).limit(1);
                if (!instCheck || instCheck.length === 0) {
                    console.warn(`[EventProcessor] Instância ${instanceId} não existe mais no banco de dados. Encerrando sessão de memória residual.`);
                    import('../session-manager/index.js')
                        .then(({ default: sessionManager }) => sessionManager?.closeSession?.(instanceId))
                        .catch(() => {});
                    return;
                }
                if (instCheck[0].tenant_id && instCheck[0].tenant_id !== '00000000-0000-0000-0000-000000000000') {
                    tenantId = instCheck[0].tenant_id;
                }

                const chats = payload.chats || [];
                const contacts = payload.contacts || [];
                const messages = payload.messages || [];
                
                console.log(`[EventProcessor] Histórico de Conexão/Reconexão Recebido em Background: ${chats.length} chats, ${contacts.length} contatos, ${messages.length} mensagens.`);

                const ownerJid = sock?.user?.id;
                let ownerPhone = null;
                if (ownerJid) {
                     ownerPhone = ownerJid.split('@')[0].split(':')[0];
                }

                // 1. Sincronização de Contatos do Histórico
                const mappedContactsToHistory = {};
                for (const c of contacts) {
                    let jid = c.id;
                    if (!jid || this.isBroadcast(jid) || this.isGroup(jid)) continue;
                    
                    if (this.isLid(jid)) {
                        const resolvedPn = await this.resolveLidToPhone(instanceId, jid, sock, false);
                        if (resolvedPn) jid = resolvedPn;
                        else continue;
                    }
                    
                    const phone = jid.split('@')[0].split(':')[0];
                    if (!phone || phone.length < 5) continue;
                    const cleanJid = phone + '@' + (jid.split('@')[1] || 's.whatsapp.net');
                    jid = cleanJid;
                    
                    if (ownerPhone && phone === ownerPhone) continue;

                    const pushName = sanitizeIncomingContactName(c.notify || c.name, phone);
                    mappedContactsToHistory[`${tenantId}_${phone}`] = { tenant_id: tenantId, phone: phone, name: pushName, whatsapp_jid: jid, instance_id: instanceId };
                }
                const histContacts = Object.values(mappedContactsToHistory);
                if (histContacts.length > 0) {
                     const chunkLimit = 500;
                     for (let i = 0; i < histContacts.length; i += chunkLimit) {
                         const chunk = histContacts.slice(i, i + chunkLimit);
                         try {
                             await supabase.from('contacts').upsert(chunk, { onConflict: 'tenant_id, phone', ignoreDuplicates: true });
                         } catch (e) {}
                     }
                }

                // 2. Sincronização de Mensagens (Prevenção Total de Perda de Mensagens Offline/Reconexão)
                if (messages && messages.length > 0) {
                    console.log(`[EventProcessor] Processando ${messages.length} mensagens do histórico em segundo plano...`);
                    const chronologicMessages = [...messages].reverse();
                    
                    // Processa em lotes de 100 mensagens por vez para alta performance sem travar a CPU
                    for (let i = 0; i < chronologicMessages.length; i += 100) {
                        const chunk = chronologicMessages.slice(i, i + 100);
                        await this.handleMessageUpsert(tenantId, instanceId, sock, { messages: chunk, type: 'append', isHistorySyncDump: true });
                        await new Promise(r => setTimeout(r, 50));
                    }

                    await realtime.publishInboxEvent(tenantId, 'history.sync.completed', {
                        count: chronologicMessages.length
                    }).catch(() => {});
                }
                
                console.log(`[EventProcessor] Sync de histórico concluído com sucesso para instância ${instanceId}.`);
            } catch (err) {
                console.error(`[EventProcessor] Erro na sincronização de histórico da instância ${instanceId}:`, err.message);
            }
        });
    }

    async handleChatsUpsert(tenantId, instanceId, sock, chats) {
        console.log(`[EventProcessor] Novas chats (upsert): ${chats?.length}`);
    }

    async handleChatsUpdate(tenantId, instanceId, sock, updates) {
        tenantId = await this.resolveInstanceTenantId(instanceId, tenantId);
        // Envia para o banco numa bala se houver atualização.
        const phones = updates.map(u => u.id?.split('@')[0]?.split(':')[0]).filter(Boolean);
        if(phones.length === 0) return;
        
        const { data: contacts } = await supabase.from('contacts').select('id, phone').eq('tenant_id', tenantId).in('phone', phones);
        if(!contacts || contacts.length === 0) return;
        
        const contactIds = contacts.map(c => c.id);
        const { data: convs } = await supabase.from('conversations').select('id, contact_id').eq('tenant_id', tenantId).in('contact_id', contactIds);
        
        for (const update of updates) {
            const phone = update.id?.split('@')[0]?.split(':')[0];
            const contact = contacts.find(c => c.phone === phone);
            if(contact) {
                const conv = convs?.find(c => c.contact_id === contact.id);
                if(conv && update.unreadCount === 0) {
                      // Fire and forget - atualiza apenas em zeramento explícito
                      supabase.from('conversations').update({ unread_count: 0 }).eq('id', conv.id).then(()=>{});
                }
            }
        }
    }

    isBroadcast(jid) {
        return isBroadcast(jid);
    }

    isGroup(jid) {
        return isGroup(jid);
    }

    isLid(jid) {
        return isLid(jid);
    }

    extractMessageContent(msg) {
        return extractMessageContent(msg);
    }

    extractTextFromMessage(msg) {
        return extractTextFromMessage(msg);
    }

    /**
     * Resolve de forma fail-closed se a caixa (`instanceId`) e a conversa (`itemB`) estão com IA ATIVA
     * para leitura visual automática (exclui pausa temporária, pausa definitiva, humano/'open', adiada/resolvida e fora do sandbox).
     */
    async _getVisionTenantAndInstanceConfig(tenantId, instanceId, knownCompanyData = null, knownInstanceConfig = null) {
        if (!tenantId || tenantId === '00000000-0000-0000-0000-000000000000' || !instanceId) {
            return { failed: true, companyData: null, instanceConfig: null };
        }

        let instanceConfig = knownInstanceConfig;
        if (!instanceConfig) {
            try {
                instanceConfig = await this.getInstanceConfig(instanceId);
            } catch (_) {
                instanceConfig = null;
            }
        }

        let companyData = knownCompanyData;
        if (!companyData) {
            if (!EventProcessor.visionCompanyCache) EventProcessor.visionCompanyCache = new Map();
            const tenantCacheKey = String(tenantId);
            const cachedTenantAi = EventProcessor.tenantAiConfigCache?.get(tenantCacheKey);
            const cachedVisionCo = EventProcessor.visionCompanyCache.get(tenantCacheKey);

            if (cachedTenantAi && (Date.now() - cachedTenantAi.timestamp <= 4000)) {
                companyData = cachedTenantAi.companyData || null;
            } else if (cachedVisionCo && (Date.now() - cachedVisionCo.timestamp <= 4000)) {
                companyData = cachedVisionCo.companyData || null;
            } else {
                try {
                    const { data, error } = await supabase
                        .from('companies')
                        .select('global_ai_enabled, settings')
                        .eq('id', tenantId)
                        .maybeSingle();
                    if (error) return { failed: true, companyData: null, instanceConfig };
                    companyData = data || null;
                    EventProcessor.visionCompanyCache.set(tenantCacheKey, {
                        companyData,
                        timestamp: Date.now()
                    });
                } catch (_) {
                    return { failed: true, companyData: null, instanceConfig };
                }
            }
        }

        return { failed: false, companyData, instanceConfig };
    }

    async _isInboxAiEnabledForVision(tenantId, instanceId, knownCompanyData = null, knownInstanceConfig = null) {
        const { failed, companyData, instanceConfig } = await this._getVisionTenantAndInstanceConfig(
            tenantId,
            instanceId,
            knownCompanyData,
            knownInstanceConfig
        );
        if (failed) return false;

        return resolveEffectiveInboxAiEnabled({
            tenantId,
            instanceId,
            companyData,
            instanceConfig,
            requireExplicitCompanyGlobal: true
        });
    }

    async _isConversationAiActiveForVision(itemB, { knownCompanyData = null, knownInstanceConfig = null } = {}) {
        if (!itemB || !itemB.tenantId || !itemB.instanceId) {
            return { active: false, reason: 'missing_context' };
        }
        if (itemB.isSelfChat || itemB.senderType === 'human') {
            return { active: false, reason: 'human_or_self_sender' };
        }

        const liveMemHumanPaused = Boolean(
            itemB.isMemHumanPaused ||
            AutomationWorker.isRecentlyHumanPaused?.({
                conversationId: itemB.conversationId,
                instanceId: itemB.instanceId,
                contactId: itemB.contactId,
                jid: itemB.jid,
                phone: itemB.phone
            })
        );
        if (itemB.aiPaused || liveMemHumanPaused || itemB.isDbHumanGuarded) {
            return { active: false, reason: 'conversation_paused_or_human_guard' };
        }

        const { failed, companyData, instanceConfig } = await this._getVisionTenantAndInstanceConfig(
            itemB.tenantId,
            itemB.instanceId,
            knownCompanyData,
            knownInstanceConfig
        );
        if (failed) {
            return { active: false, reason: 'company_lookup_failed' };
        }

        const conversationData = itemB.convStatus !== undefined
            ? {
                id: itemB.conversationId || null,
                status: itemB.convStatus,
                ai_paused: Boolean(itemB.convAiPaused || itemB.aiPaused),
                snoozed_until: itemB.convSnoozedUntil || null
            }
            : null;
        const contactData = (itemB.contactId || itemB.contactPaused !== undefined)
            ? {
                id: itemB.contactId || null,
                phone: itemB.phone || null,
                whatsapp_jid: itemB.jid || null,
                bot_status: itemB.contactPaused ? 'paused' : 'active',
                bot_paused_until: null
            }
            : null;

        if (!conversationData && itemB.conversationId) {
            // Se não temos snapshot do lote, delega ao analyzer consultar Supabase de forma fail-closed
            const inboxActive = resolveEffectiveInboxAiEnabled({
                tenantId: itemB.tenantId,
                instanceId: itemB.instanceId,
                companyData,
                instanceConfig,
                requireExplicitCompanyGlobal: true
            });
            if (!inboxActive) {
                return { active: false, reason: 'inbox_ai_disabled', companyData, instanceConfig };
            }
            return {
                active: true,
                reason: 'requires_db_conversation_check',
                companyData,
                instanceConfig,
                conversationData: null,
                contactData,
                isMemHumanPaused: liveMemHumanPaused,
                isDbHumanGuarded: Boolean(itemB.isDbHumanGuarded)
            };
        }

        const convCheck = resolveEffectiveConversationAiActive({
            tenantId: itemB.tenantId,
            instanceId: itemB.instanceId,
            companyData,
            instanceConfig,
            conversationId: itemB.conversationId || null,
            conversationData,
            contactData,
            phone: itemB.phone || null,
            jid: itemB.jid || null,
            isMemHumanPaused: liveMemHumanPaused,
            isDbHumanGuarded: Boolean(itemB.isDbHumanGuarded),
            requireConversationRecord: true
        });

        return {
            ...convCheck,
            companyData,
            instanceConfig,
            conversationData,
            contactData,
            isMemHumanPaused: liveMemHumanPaused,
            isDbHumanGuarded: Boolean(itemB.isDbHumanGuarded)
        };
    }

    /**
     * Garante transcrição automática de áudio (cliente ou atendente humano) e análise visual de imagem
     * de forma idempotente (deduplicada por mensagem), alimentando histórico, UI e RAG.
     */
    _triggerMediaEnrichment(itemMsg, itemB) {
        if (!itemMsg || !itemB) return Promise.resolve(null);
        const dedupKey = String(itemMsg.id || itemMsg.whatsapp_message_id || `${itemB.instanceId}_${itemB.rawMsg?.key?.id || ''}`);
        if (!EventProcessor._mediaEnrichInFlight) EventProcessor._mediaEnrichInFlight = new Map();
        if (dedupKey && EventProcessor._mediaEnrichInFlight.has(dedupKey)) {
            return EventProcessor._mediaEnrichInFlight.get(dedupKey);
        }

        const speakerRole = resolveSpeakerRoleFromMessageRow({
            sender_type: itemB.senderType || itemMsg.sender_type,
            direction: itemB.direction || itemMsg.direction
        });
        const capturedAudioBuffer = itemB._audioBuffer || null;
        const capturedImageBuffer = itemB._imageBuffer || null;
        const capturedDocumentBuffer = itemB._documentBuffer || null;
        const capturedUploadPromise = itemB._uploadPromise || null;

        const taskPromise = (async () => {
            try {
                let effectiveMediaUrl = itemB.mediaUrl || itemMsg.media_url || '';
                let effectiveMime = itemB.mediaMetadata?.mime_type || itemMsg.media_metadata?.mime_type || '';
                let audioBuf = capturedAudioBuffer;
                let imageBuf = capturedImageBuffer;
                let docBuf = capturedDocumentBuffer;
                let mediaMetaObj = itemMsg.media_metadata || itemB.mediaMetadata || null;

                if ((itemB.msgType === 'audio' || itemB.msgType === 'image' || itemB.msgType === 'document') && !effectiveMediaUrl && !audioBuf && !imageBuf && !docBuf && capturedUploadPromise) {
                    let waitTimer;
                    try {
                        const uploadRes = await Promise.race([
                            capturedUploadPromise,
                            new Promise((_, reject) => {
                                waitTimer = setTimeout(() => reject(new Error('MEDIA_UPLOAD_WAIT_TIMEOUT')), 6000);
                            })
                        ]).finally(() => clearTimeout(waitTimer));
                        if (uploadRes?.mediaUrl) {
                            effectiveMediaUrl = uploadRes.mediaUrl;
                            itemB.mediaUrl = uploadRes.mediaUrl;
                        }
                        if (uploadRes?.metadata) {
                            mediaMetaObj = mediaMetaObj || uploadRes.metadata;
                            itemB.mediaMetadata = itemB.mediaMetadata || uploadRes.metadata;
                            if (!effectiveMime) effectiveMime = uploadRes.metadata.mime_type || '';
                        }
                        if (uploadRes?.audioBuffer && !audioBuf) audioBuf = uploadRes.audioBuffer;
                        if (uploadRes?.imageBuffer && !imageBuf) imageBuf = uploadRes.imageBuffer;
                        if (uploadRes?.documentBuffer && !docBuf) docBuf = uploadRes.documentBuffer;
                    } catch (_) {}
                }

                if (itemB.msgType === 'audio') {
                    const activeDb = this.db || supabase;
                    const tr = await transcribeAndPersistAudioMessage({
                        supabase: activeDb,
                        realtime,
                        tenantId: itemB.tenantId,
                        instanceId: itemB.instanceId,
                        conversationId: itemB.conversationId,
                        messageId: itemMsg.id,
                        whatsappMessageId: itemMsg.whatsapp_message_id || itemB.rawMsg?.key?.id,
                        mediaUrl: effectiveMediaUrl,
                        audioBuffer: audioBuf,
                        mimeType: effectiveMime,
                        messageType: itemB.msgType,
                        textMessage: itemB.textMessage,
                        transcription: itemMsg.transcription || itemB.transcription || null,
                        speakerRole
                    });

                    if (tr?.transcription) {
                        itemB.transcription = tr.transcription;
                        itemMsg.transcription = tr.transcription;
                        if (speakerRole === 'human' && itemB.tenantId && itemB.conversationId) {
                            autoRagTrainer.scheduleHumanLearningPass?.(itemB.tenantId, itemB.conversationId);
                            const learnFn =
                                EventProcessor._humanAudioRagLearnOverride ||
                                this._humanAudioRagLearnOverride ||
                                learnFromHumanTechnicianChatAudio;
                            Promise.resolve()
                                .then(() =>
                                    learnFn({
                                        supabase: activeDb,
                                        tenantId: itemB.tenantId,
                                        instanceId: itemB.instanceId || null,
                                        conversationId: itemB.conversationId,
                                        messageId: itemMsg.id || null,
                                        transcription: tr.transcription,
                                        audioBuffer: audioBuf,
                                        mediaUrl: effectiveMediaUrl,
                                        mimeType: effectiveMime,
                                        durationSeconds: mediaMetaObj?.duration ?? null
                                    })
                                )
                                .catch((learnErr) => {
                                    console.warn(
                                        `[EventProcessor] Aviso não-bloqueante ao aprender áudio técnico humano (${itemB.conversationId}):`,
                                        learnErr?.message || learnErr
                                    );
                                });
                        }
                    }
                    return { kind: 'audio', ...tr };
                }

                if (itemB.msgType === 'image') {
                    const visionAccess = await this._isConversationAiActiveForVision(itemB);
                    if (!visionAccess.active) {
                        itemB._imageBuffer = null;
                        return {
                            kind: 'image',
                            analysis: null,
                            aiText: formatImageAnalysisForAi('', { caption: itemB.textMessage, speakerRole }),
                            reusedExisting: false,
                            skippedReason: visionAccess.reason || 'conversation_ai_paused'
                        };
                    }

                    const imgRes = await analyzeAndPersistImageMessage({
                        supabase,
                        realtime,
                        tenantId: itemB.tenantId,
                        instanceId: itemB.instanceId,
                        conversationId: itemB.conversationId,
                        contactId: itemB.contactId || null,
                        phone: itemB.phone || null,
                        jid: itemB.jid || null,
                        messageId: itemMsg.id,
                        whatsappMessageId: itemMsg.whatsapp_message_id || itemB.rawMsg?.key?.id,
                        mediaUrl: effectiveMediaUrl,
                        imageBuffer: imageBuf,
                        mimeType: effectiveMime,
                        messageType: itemB.msgType,
                        textMessage: itemB.textMessage,
                        mediaMetadata: mediaMetaObj,
                        caption: itemB.textMessage,
                        speakerRole,
                        companyData: visionAccess.companyData || null,
                        instanceConfig: visionAccess.instanceConfig || null,
                        conversationData: visionAccess.conversationData || null,
                        contactData: visionAccess.contactData || null,
                        isMemHumanPaused: Boolean(visionAccess.isMemHumanPaused),
                        isDbHumanGuarded: Boolean(visionAccess.isDbHumanGuarded)
                    });

                    if (imgRes?.analysis) {
                        itemB.imageAnalysis = imgRes.analysis;
                        itemB.mediaMetadata = imgRes.mediaMetadata || itemB.mediaMetadata;
                        itemMsg.media_metadata = imgRes.mediaMetadata || itemMsg.media_metadata;
                    }
                    return { kind: 'image', ...imgRes };
                }

                if (itemB.msgType === 'document') {
                    const visionAccess = await this._isConversationAiActiveForVision(itemB);
                    const fileName = mediaMetaObj?.file_name || itemB.mediaMetadata?.file_name || '';
                    if (!visionAccess.active) {
                        itemB._documentBuffer = null;
                        return {
                            kind: 'document',
                            analysis: null,
                            aiText: formatDocumentAnalysisForAi('', { fileName, caption: itemB.textMessage, speakerRole }),
                            reusedExisting: false,
                            skippedReason: visionAccess.reason || 'conversation_ai_paused'
                        };
                    }

                    const docRes = await analyzeAndPersistDocumentMessage({
                        supabase,
                        realtime,
                        tenantId: itemB.tenantId,
                        instanceId: itemB.instanceId,
                        conversationId: itemB.conversationId,
                        contactId: itemB.contactId || null,
                        phone: itemB.phone || null,
                        jid: itemB.jid || null,
                        messageId: itemMsg.id,
                        whatsappMessageId: itemMsg.whatsapp_message_id || itemB.rawMsg?.key?.id,
                        mediaUrl: effectiveMediaUrl,
                        documentBuffer: docBuf,
                        mimeType: effectiveMime,
                        fileName,
                        messageType: itemB.msgType,
                        textMessage: itemB.textMessage,
                        mediaMetadata: mediaMetaObj,
                        caption: itemB.textMessage,
                        speakerRole,
                        companyData: visionAccess.companyData || null,
                        instanceConfig: visionAccess.instanceConfig || null,
                        conversationData: visionAccess.conversationData || null,
                        contactData: visionAccess.contactData || null,
                        isMemHumanPaused: Boolean(visionAccess.isMemHumanPaused),
                        isDbHumanGuarded: Boolean(visionAccess.isDbHumanGuarded)
                    });

                    if (docRes?.analysis) {
                        itemB.documentAnalysis = docRes.analysis;
                        itemB.mediaMetadata = docRes.mediaMetadata || itemB.mediaMetadata;
                        itemMsg.media_metadata = docRes.mediaMetadata || itemMsg.media_metadata;
                    }
                    return { kind: 'document', ...docRes };
                }

                return null;
            } finally {
                if (dedupKey) EventProcessor._mediaEnrichInFlight.delete(dedupKey);
                itemB._audioBuffer = null;
                itemB._imageBuffer = null;
                itemB._documentBuffer = null;
                itemB._uploadPromise = null;
            }
        })();

        if (dedupKey) {
            EventProcessor._mediaEnrichInFlight.set(dedupKey, taskPromise);
        }
        return taskPromise;
    }

    /**
     * Resolve e consolida o texto e os anexos multimodais efetivos de um lote para a IA,
     * transcrevendo áudios e analisando imagens via Gemini Vision antes de acionar FlowEngine ou Luna.
     */
    async _resolveTriggerBatchText(triggerData) {
        const { msg, b } = triggerData;
        const items = Array.isArray(triggerData.items) && triggerData.items.length > 0
            ? [...triggerData.items].sort((x, y) => new Date(x.msg.timestamp) - new Date(y.msg.timestamp))
            : [{ msg, b }];

        const resolvedParts = [];
        const resolvedMediaItems = [];

        for (const item of items) {
            const itemB = item.b;
            const itemMsg = item.msg;
            if (!itemB || !itemMsg) continue;

            // Resposta citada (quoted reply do WhatsApp): carrega o trecho citado junto ao texto do cliente
            // para que roteador e LLM saibam exatamente a qual mensagem anterior o cliente está respondendo.
            const quotedCtx = extractQuotedMessageContext(itemB.rawMsg || itemMsg.raw_payload);
            const partsBefore = resolvedParts.length;

            try {
                if (itemB.msgType === 'audio') {
                    const tr = await this._triggerMediaEnrichment(itemMsg, itemB);
                    resolvedParts.push(tr?.aiText || itemB.textMessage);
                    resolvedMediaItems.push({
                        messageId: itemMsg.id || null,
                        whatsappMessageId: itemMsg.whatsapp_message_id || itemB.rawMsg?.key?.id || null,
                        messageType: 'audio',
                        mediaUrl: itemB.mediaUrl || itemMsg.media_url || null,
                        transcription: tr?.transcription || itemMsg.transcription || null,
                        textMessage: tr?.aiText || itemB.textMessage
                    });
                } else if (itemB.msgType === 'image') {
                    const imgRes = await this._triggerMediaEnrichment(itemMsg, itemB);
                    resolvedParts.push(imgRes?.aiText || itemB.textMessage);
                    resolvedMediaItems.push({
                        messageId: itemMsg.id || null,
                        whatsappMessageId: itemMsg.whatsapp_message_id || itemB.rawMsg?.key?.id || null,
                        messageType: 'image',
                        mediaUrl: itemB.mediaUrl || itemMsg.media_url || null,
                        mimeType: imgRes?.mimeType || itemB.mediaMetadata?.mime_type || itemMsg.media_metadata?.mime_type || 'image/jpeg',
                        base64Image: imgRes?.base64Image || null,
                        imageAnalysis: imgRes?.analysis || itemB.imageAnalysis || null,
                        mediaMetadata: imgRes?.mediaMetadata || itemMsg.media_metadata || null,
                        textMessage: imgRes?.aiText || itemB.textMessage
                    });
                } else if (itemB.msgType === 'document') {
                    const docRes = await this._triggerMediaEnrichment(itemMsg, itemB);
                    resolvedParts.push(docRes?.aiText || itemB.textMessage);
                    resolvedMediaItems.push({
                        messageId: itemMsg.id || null,
                        whatsappMessageId: itemMsg.whatsapp_message_id || itemB.rawMsg?.key?.id || null,
                        messageType: 'document',
                        mediaUrl: itemB.mediaUrl || itemMsg.media_url || null,
                        mimeType: docRes?.mimeType || itemB.mediaMetadata?.mime_type || itemMsg.media_metadata?.mime_type || 'application/pdf',
                        fileName: docRes?.fileName || itemB.mediaMetadata?.file_name || itemMsg.media_metadata?.file_name || '',
                        documentAnalysis: docRes?.analysis || itemB.documentAnalysis || null,
                        mediaMetadata: docRes?.mediaMetadata || itemMsg.media_metadata || null,
                        textMessage: docRes?.aiText || itemB.textMessage
                    });
                } else {
                    const fallbackText = itemMsg.transcription
                        ? formatAudioTranscriptForAi(itemMsg.transcription)
                        : (itemMsg.media_metadata?.image_analysis
                            ? formatImageAnalysisForAi(itemMsg.media_metadata.image_analysis, { caption: itemB.textMessage })
                            : (itemMsg.media_metadata?.document_analysis
                                ? formatDocumentAnalysisForAi(itemMsg.media_metadata.document_analysis, {
                                    fileName: itemMsg.media_metadata?.file_name || '',
                                    caption: itemB.textMessage
                                })
                                : itemB.textMessage));
                    if (itemB.msgType === 'location') {
                        resolvedMediaItems.push({
                            messageId: itemMsg.id || null,
                            whatsappMessageId: itemMsg.whatsapp_message_id || itemB.rawMsg?.key?.id || null,
                            messageType: 'location',
                            rawPayload: itemB.rawMsg || itemMsg.raw_payload || null,
                            textMessage: itemB.textMessage
                        });
                    }
                    if (fallbackText) resolvedParts.push(fallbackText);
                }
                if (quotedCtx?.text && resolvedParts.length > partsBefore) {
                    resolvedParts[resolvedParts.length - 1] = formatQuotedReplyForAi(quotedCtx.text, resolvedParts[resolvedParts.length - 1]);
                }
            } catch (trErr) {
                console.warn(`[EventProcessor] Aviso ao resolver mídia/transcrição (${itemMsg?.whatsapp_message_id || 'sem_id'}):`, trErr?.message || trErr);
                if (itemB.textMessage) resolvedParts.push(itemB.textMessage);
            }
        }

        return {
            resolvedText: resolvedParts.filter(t => String(t || '').trim() !== '').join('\n') || b.textMessage,
            resolvedTranscription: b.transcription || msg.transcription || null,
            resolvedMediaUrl: b.mediaUrl || msg.media_url || null,
            resolvedMediaItems
        };
    }

    extractMediaMeta(rawMsg, msgType) {
        return extractMediaMeta(rawMsg, msgType);
    }

    extractTypeFromMessage(msg) {
        return extractTypeFromMessage(msg);
    }

    async _safeUpdateMessageWithMetadata(rowId, baseUpdatePayload, metadataObj) {
        if (!rowId) return;
        if (metadataObj && EventProcessor._messagesSupportsMetadata !== false) {
            const { error } = await supabase
                .from('messages')
                .update({ ...baseUpdatePayload, metadata: metadataObj })
                .eq('id', rowId);
            if (!error) return;
            if (
                error.code === 'PGRST204' ||
                String(error.message || '').includes("'metadata'") ||
                String(error.message || '').includes('column "metadata"')
            ) {
                EventProcessor._messagesSupportsMetadata = false;
            } else {
                return;
            }
        }
        await supabase.from('messages').update(baseUpdatePayload).eq('id', rowId);
    }

    applyOutboundStatusUpdate(tenantId, instanceId, messageId, newStatus) {
        if (!messageId || !newStatus) return false;
        const effectiveMsgId = this.editTargetMap?.get(messageId) || messageId;
        // Only advance forward; rejects delayed SERVER_ACK / duplicate receipts cleanly
        if (!this.updatePendingStatus(effectiveMsgId, newStatus)) {
            return false;
        }
        this.queueStatusUpdate(tenantId, instanceId, effectiveMsgId, newStatus);
        realtime.publishInboxEvent(tenantId, 'message.update', {
            whatsapp_message_id: effectiveMsgId,
            status: newStatus
        }).catch(() => {});
        return true;
    }

    _isOwnSessionJid(sock, candidateJid) {
        if (!candidateJid || typeof candidateJid !== 'string') return false;
        const meCandidates = [
            sock?.user?.id,
            sock?.user?.lid,
            sock?.authState?.creds?.me?.id,
            sock?.authState?.creds?.me?.lid
        ].filter(Boolean);
        for (const meJid of meCandidates) {
            try {
                if (areJidsSameUser(candidateJid, meJid)) return true;
            } catch {}
        }
        return false;
    }

    async handleMessageReceiptUpdate(tenantId, instanceId, sock, updates) {
        if (!updates || updates.length === 0) return;
        tenantId = await this.resolveInstanceTenantId(instanceId, tenantId);

        try {
            const instanceConfig = await this.getInstanceConfig(instanceId);
            const allowedGroups = instanceConfig.enabled_groups || instanceConfig.allowed_groups || instanceConfig.enabledGroups || instanceConfig.allowedGroups || [];

            for (const update of updates) {
                if (!update.key || !update.key.id) continue;
                
                const jid = update.key.remoteJid;
                const receiptType = update.receipt?.type;
                
                if (jid && this.isBroadcast(jid)) {
                    continue;
                }
                
                if (jid && this.isGroup(jid) && !allowedGroups.includes(jid)) {
                    continue;
                }

                // read-self / sender são recibos internos de sincronização dos nossos próprios aparelhos (DSM/companion),
                // nunca confirmação de entrega/leitura do cliente destinatário.
                if (receiptType === 'read-self' || receiptType === 'sender' || receiptType === 'retry') {
                    continue;
                }

                const receiptActor = update.receipt?.userJid || update.key.participant || jid;
                if (receiptActor && this._isOwnSessionJid(sock, receiptActor)) {
                    this.applyOutboundStatusUpdate(tenantId, instanceId, update.key.id, 'SERVER_ACK');
                    continue;
                }

                // Type mapeia para read/played, se não for, consideramos delivered.
                let newStatus = 'delivered';
                if (receiptType === 'read' || receiptType === 'played') {
                    newStatus = 'read';
                }

                recordStructuredEvent({
                    event: 'BAILEYS_MESSAGE_RECEIPT', instanceId,
                    whatsappMessageId: update.key.id, direction: 'outbound',
                    details: { status: newStatus, source: 'message-receipt.update', remoteJid: jid }
                });

                this.applyOutboundStatusUpdate(tenantId, instanceId, update.key.id, newStatus);
            }

        } catch (e) {
             console.error(`[EventProcessor] Erro processando recibo (message-receipt.update):`, e);
        }
    }

    async handleMessagesUpdate(tenantId, instanceId, sock, updates) {
        if (!updates || updates.length === 0) return;
        tenantId = await this.resolveInstanceTenantId(instanceId, tenantId);

        try {
            for (const item of updates) {
                const { key, update } = item;
                if (!key || !key.id || update.status === undefined || update.status === null) continue;

                // Ignora atualizações de leitura de mensagens INBOUND (ex: read-self de mensagem recebida do cliente)
                if (key.fromMe === false) {
                    continue;
                }

                // WAMessageStatus enum: 
                // 0 = ERROR, 2 = SERVER_ACK, 3 = DELIVERY_ACK, 4 = READ, 5 = PLAYED
                const isNackError = update.status === 0 || update.status === 'ERROR' || Boolean(update.error);
                if (isNackError) {
                    const rawStubCode = Array.isArray(update.messageStubParameters) ? update.messageStubParameters[0] : null;
                    const errCode = String(rawStubCode || update.error || '0').trim();
                    const friendlyPtBrReason = formatWhatsappNackReasonPtBr(errCode);

                    try {
                        outboundDedupGuard?.invalidate?.({ instanceId, messageId: key.id });
                    } catch {}

                    recordStructuredEvent({
                        event: 'BAILEYS_MESSAGE_NACK',
                        instanceId,
                        whatsappMessageId: key.id,
                        direction: 'outbound',
                        details: { errCode, remoteJid: key.remoteJid }
                    });

                    if (!this.ack463RetriedIds) this.ack463RetriedIds = new Set();
                    if (!this.ack463IsRetryId) this.ack463IsRetryId = new Set();

                    const alreadyRetried463 = this.ack463RetriedIds.has(key.id) || this.ack463IsRetryId.has(key.id);
                    if (errCode === '463' && !alreadyRetried463) {
                        this.ack463RetriedIds.add(key.id);
                        setTimeout(() => this.ack463RetriedIds?.delete(key.id), 5 * 60 * 1000).unref?.();
                        console.warn(`[EventProcessor] NACK 463 detectado para mensagem ${key.id} (JID: ${key.remoteJid}). Iniciando retry inteligente único...`);
                        this.handleAckError463Retry(tenantId, instanceId, sock, key, friendlyPtBrReason)
                            .then(async (recovered) => {
                                if (!recovered) {
                                    await this.markOutboundMessageAsError(tenantId, instanceId, key, '463', friendlyPtBrReason);
                                }
                            })
                            .catch(async (retryErr) => {
                                console.error(`[EventProcessor] Exceção no retry 463 para ${key.id}:`, retryErr?.message || retryErr);
                                await this.markOutboundMessageAsError(tenantId, instanceId, key, '463', friendlyPtBrReason);
                            });
                    } else {
                        console.warn(`[EventProcessor] NACK definitivo (${errCode}) para mensagem ${key.id} (JID: ${key.remoteJid}). Marcando status='error'.`);
                        await this.markOutboundMessageAsError(tenantId, instanceId, key, errCode, friendlyPtBrReason);
                    }
                    continue;
                }

                let newStatus = null;
                if (update.status === 2 || update.status === 'SERVER_ACK') newStatus = 'SERVER_ACK';
                if (update.status === 3 || update.status === 'DELIVERY_ACK') newStatus = 'delivered';
                if (update.status === 4 || update.status === 5 || update.status === 'READ' || update.status === 'PLAYED') newStatus = 'read';

                // Se o recibo partiu de um dispositivo próprio (companion/celular próprio via DSM), limita a SERVER_ACK (✓)
                // para jamais exibir falso entregue (✓✓) antes do destinatário real receber no aparelho dele.
                const isOwnParticipantOrRemote =
                    (key.participant && this._isOwnSessionJid(sock, key.participant)) ||
                    (key.remoteJid && this._isOwnSessionJid(sock, key.remoteJid));
                if (isOwnParticipantOrRemote && (newStatus === 'delivered' || newStatus === 'read')) {
                    newStatus = 'SERVER_ACK';
                }

                if (newStatus) {
                    recordStructuredEvent({
                        event: 'BAILEYS_MESSAGE_RECEIPT', instanceId,
                        whatsappMessageId: key.id, direction: 'outbound',
                        details: { status: newStatus, source: 'messages.update', remoteJid: key.remoteJid }
                    });
                    this.applyOutboundStatusUpdate(tenantId, instanceId, key.id, newStatus);
                }
            }
        } catch (e) {
             console.error(`[EventProcessor] Erro processando status (messages.update):`, e);
        }
    }

    async markOutboundMessageAsError(tenantId, instanceId, key, errCode, friendlyPtBrReason) {
        if (!key?.id) return false;
        const targetWaId = this.editTargetMap?.get(key.id) || key.id;
        const parentDbId = this.ack463RetryParentMap?.get(key.id) || null;
        const existingPending = this.pendingStatuses?.get(targetWaId);
        if (existingPending && !shouldAcceptStatusTransition(existingPending.status, 'error')) {
            return false; // Nunca rebaixa mensagem já entregue ou lida
        }

        const failedAt = new Date().toISOString();
        const resolvedReason = friendlyPtBrReason || formatWhatsappNackReasonPtBr(errCode);
        const errorMeta = {
            delivery_error_code: String(errCode || '0'),
            error_message: resolvedReason,
            failed_at: failedAt
        };

        try {
            const sysLogsTable = supabase?.from?.('system_logs');
            if (typeof sysLogsTable?.insert === 'function') {
                Promise.resolve(sysLogsTable.insert([{
                    type: 'WhatsApp Outbox',
                    level: 'error',
                    message: `[Baileys NACK ${errCode}] Falha de entrega no WhatsApp (${key?.remoteJid || 'destino'}): ${resolvedReason}`,
                    payload: {
                        source: 'event_processor_nack',
                        instance_id: instanceId,
                        whatsapp_message_id: targetWaId,
                        remote_jid: key?.remoteJid || null,
                        delivery_error_code: String(errCode || '0'),
                        reason: resolvedReason,
                        node_id: NODE_ID
                    },
                    company_id: tenantId || '00000000-0000-0000-0000-000000000000',
                    tenant_id: tenantId || '00000000-0000-0000-0000-000000000000',
                    created_at: failedAt
                }])).catch(() => {});
            }
        } catch {}

        let dbMsg = null;
        try {
            let query = supabase
                .from('messages')
                .select('id, tenant_id, instance_id, whatsapp_message_id, direction, status, raw_payload')
                .eq('whatsapp_message_id', targetWaId);
            if (instanceId) query = query.eq('instance_id', instanceId);
            const { data: rows } = await query.limit(5);
            if (Array.isArray(rows) && rows.length > 0) {
                dbMsg = rows.find((r) => r.direction !== 'inbound') || rows[0];
            } else if (parentDbId) {
                const { data: parentRow } = await supabase
                    .from('messages')
                    .select('id, tenant_id, instance_id, whatsapp_message_id, direction, status, raw_payload')
                    .eq('id', parentDbId)
                    .maybeSingle();
                if (parentRow) dbMsg = parentRow;
            }
        } catch (lookupErr) {
            console.warn(`[EventProcessor] Aviso ao buscar mensagem ${targetWaId} para marcar NACK:`, lookupErr?.message || lookupErr);
        }

        if (dbMsg) {
            if (!shouldAcceptStatusTransition(dbMsg.status, 'error')) {
                return false; // Proteção absoluta: nunca rebaixa delivered/read para error
            }
            this.updatePendingStatus(targetWaId, 'error', { errorMeta });
            this.statusUpdateQueue.delete(targetWaId);

            const updatedRawPayload = {
                ...(dbMsg.raw_payload && typeof dbMsg.raw_payload === 'object' ? dbMsg.raw_payload : {}),
                ...errorMeta,
                metadata: {
                    ...((dbMsg.raw_payload?.metadata && typeof dbMsg.raw_payload.metadata === 'object') ? dbMsg.raw_payload.metadata : {}),
                    ...errorMeta
                }
            };

            await this._safeUpdateMessageWithMetadata(dbMsg.id, {
                status: 'error',
                raw_payload: updatedRawPayload,
                updated_at: failedAt
            }, errorMeta);

            const effectiveTenant = dbMsg.tenant_id || tenantId;
            if (effectiveTenant) {
                await realtime.publishInboxEvent(effectiveTenant, 'message.update', {
                    id: dbMsg.id,
                    whatsapp_message_id: dbMsg.whatsapp_message_id || targetWaId,
                    status: 'error',
                    errorMessage: errorMeta.error_message,
                    error_message: errorMeta.error_message,
                    delivery_error_code: errorMeta.delivery_error_code,
                    metadata: errorMeta,
                    raw_payload: updatedRawPayload
                }).catch(() => {});
            }
            return true;
        }

        // Mensagem ainda na fila de inserção (race condition): registra em pendingStatuses + statusUpdateQueue e emite broadcast imediato
        this.updatePendingStatus(targetWaId, 'error', { errorMeta });
        this.queueStatusUpdate(tenantId, instanceId, targetWaId, 'error', { errorMeta });
        if (tenantId) {
            await realtime.publishInboxEvent(tenantId, 'message.update', {
                whatsapp_message_id: targetWaId,
                status: 'error',
                errorMessage: errorMeta.error_message,
                error_message: errorMeta.error_message,
                delivery_error_code: errorMeta.delivery_error_code,
                metadata: errorMeta
            }).catch(() => {});
        }
        return true;
    }

    async _resolveLidAndPnForRetry(instanceId, sock, rawJid) {
        const cleanUser = String(rawJid || '').split('@')[0].split(':')[0].replace(/\D/g, '');
        const isIncomingLid = String(rawJid || '').includes('@lid');
        let lidDigits = isIncomingLid ? cleanUser : null;
        let pnDigits = !isIncomingLid && cleanUser.length >= 10 && cleanUser.length <= 13 ? cleanUser : null;

        if (isIncomingLid && lidDigits) {
            const resolvedPnJid = await this.resolveLidToPhone(instanceId, `${lidDigits}@lid`, sock, true).catch(() => null);
            if (resolvedPnJid) {
                pnDigits = resolvedPnJid.split('@')[0].split(':')[0].replace(/\D/g, '');
            }
        } else if (pnDigits) {
            try {
                if (typeof sock?.authState?.keys?.get === 'function') {
                    const variants = getBrPhoneVariations(pnDigits);
                    const mapRes = await sock.authState.keys.get('lid-mapping', variants);
                    for (const v of variants) {
                        if (mapRes?.[v]) {
                            lidDigits = String(mapRes[v]).split('@')[0].split(':')[0].replace(/\D/g, '');
                            if (lidDigits) break;
                        }
                    }
                }
            } catch {}
            if (!lidDigits) {
                const memCache = sessionCaches.get(instanceId);
                if (memCache) {
                    for (const v of getBrPhoneVariations(pnDigits)) {
                        const mapped = memCache.get(`lid-mapping-${v}`);
                        if (mapped) {
                            lidDigits = String(mapped).split('@')[0].split(':')[0].replace(/\D/g, '');
                            if (lidDigits) break;
                        }
                    }
                }
            }
            if (!lidDigits && typeof sock?.signalRepository?.lidMapping?.getLIDForPN === 'function') {
                try {
                    const lidJid = await sock.signalRepository.lidMapping.getLIDForPN(`${pnDigits}@s.whatsapp.net`);
                    if (lidJid) {
                        lidDigits = String(lidJid).split('@')[0].split(':')[0].replace(/\D/g, '');
                    }
                } catch {}
            }
        }

        return {
            pnDigits,
            pnJid: pnDigits ? `${pnDigits}@s.whatsapp.net` : null,
            lidDigits,
            lidJid: lidDigits ? `${lidDigits}@lid` : null
        };
    }

    async handleAckError463Retry(tenantId, instanceId, sock, key) {
        if (!key || !key.id || !key.remoteJid || key.remoteJid.endsWith('@g.us')) return false;

        const rawJid = key.remoteJid;
        let { pnDigits, pnJid, lidDigits, lidJid } = await this._resolveLidAndPnForRetry(instanceId, sock, rawJid);
        const cooldownKey = lidDigits || pnDigits || rawJid.split('@')[0].split(':')[0];

        // 1. Cooldown defensivo APENAS para expurgo de chaves Signal (NUNCA aborta o retry da mensagem!)
        if (!this.ack463PhoneCooldown) this.ack463PhoneCooldown = new Map();
        const now = Date.now();
        const lastPurge = this.ack463PhoneCooldown.get(cooldownKey) || 0;
        if (now - lastPurge >= 30000 && sock?.authState?.keys && typeof sock.authState.keys.set === 'function') {
            this.ack463PhoneCooldown.set(cooldownKey, now);
            const sessionPurgeObj = { [rawJid]: null };
            if (pnDigits) {
                for (const v of getBrPhoneVariations(pnDigits)) {
                    sessionPurgeObj[`${v}@s.whatsapp.net`] = null;
                    sessionPurgeObj[`${v}:0@s.whatsapp.net`] = null;
                }
            }
            if (lidDigits) {
                sessionPurgeObj[`${lidDigits}@lid`] = null;
                sessionPurgeObj[`${lidDigits}:0@lid`] = null;
            }
            try {
                await sock.authState.keys.set({ session: sessionPurgeObj });
                console.log(`[EventProcessor] ACK 463: Chaves de sessão Signal obsoletas purgadas para ${cooldownKey}.`);
            } catch (pErr) {
                console.warn(`[EventProcessor] Aviso ao purgar chaves 463:`, pErr.message);
            }
        }

        // 2. Aguarda 2200ms para o issuePrivacyTokens assíncrono do Baileys concluir e gravar o tctoken + hidrata via onWhatsApp(pnJid)
        const waitMs = Number.isFinite(Number(this.ack463RetryDelayMs)) ? Math.max(0, Number(this.ack463RetryDelayMs)) : 2200;
        if (waitMs > 0) {
            await new Promise((resolve) => setTimeout(resolve, waitMs));
        }

        if (pnJid && typeof sock?.onWhatsApp === 'function') {
            try {
                let waTimer;
                await Promise.race([
                    sock.onWhatsApp(pnJid),
                    new Promise((resolve) => { waTimer = setTimeout(resolve, 2500); })
                ]).finally(() => clearTimeout(waTimer));
                if (!lidJid) {
                    const refreshed = await this._resolveLidAndPnForRetry(instanceId, sock, pnJid);
                    if (refreshed.lidJid) {
                        lidDigits = refreshed.lidDigits;
                        lidJid = refreshed.lidJid;
                    }
                }
            } catch {}
        }

        // 3. Localiza a mensagem original e reconstrói o payload REAL (texto ou mídia/áudio/PDF — JAMAIS envia "🎵 Áudio" / "📄 Documento"!)
        const isUuidKey = typeof key.id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(key.id);
        let msgLookupQuery = supabase
            .from('messages')
            .select('id, tenant_id, message_type, text_content, media_url, media_metadata, sender_type, status, raw_payload')
            .eq('instance_id', instanceId);
        msgLookupQuery = isUuidKey
            ? msgLookupQuery.or(`whatsapp_message_id.eq.${key.id},id.eq.${key.id}`)
            : msgLookupQuery.eq('whatsapp_message_id', key.id);
        const { data: dbMsg } = await msgLookupQuery.maybeSingle();

        if (dbMsg && !shouldAcceptStatusTransition(dbMsg.status, 'error')) {
            // Se enquanto aguardávamos 2.2s a mensagem já foi confirmada como delivered/read, não reenvia
            return true;
        }

        let retrySendOptions = { isAutomation: true, skipDelay: true, skipResolveJid: true, maxAttempts: 1 };
        if (dbMsg?.sender_type === 'bot') {
            retrySendOptions = {
                isBot: true,
                botName: dbMsg.raw_payload?.bot_name || 'Luna IA',
                botId: dbMsg.raw_payload?.bot_id || null,
                skipDelay: true,
                skipResolveJid: true,
                maxAttempts: 1
            };
        } else if (dbMsg?.sender_type === 'human') {
            retrySendOptions = {
                isHuman: true,
                operatorName: dbMsg.raw_payload?.operator_name || null,
                operatorId: dbMsg.raw_payload?.operator_id || null,
                skipDelay: true,
                skipResolveJid: true,
                maxAttempts: 1
            };
        }

        let protoMsg = null;
        try {
            const { default: sessionManager } = await import('../session-manager/index.js');
            if (typeof sessionManager?.getMessage === 'function') {
                protoMsg = await sessionManager.getMessage({ ...key, instanceId });
            }
        } catch {}
        if (!protoMsg && dbMsg?.raw_payload?.message) {
            protoMsg = reviveAuthData(dbMsg.raw_payload.message);
        }

        let outMsg = null;
        if (!dbMsg) {
            const cleanLookupPhone = pnDigits || lidDigits || rawJid.split('@')[0].split(':')[0];
            const { data: foundOut } = await supabase
                .from('wa_outgoing_messages')
                .select('message_type, body, media_url, priority, options')
                .eq('instance_id', instanceId)
                .or(`chat_jid.eq.${rawJid},chat_jid.like.%${cleanLookupPhone}%`)
                .order('created_at', { ascending: false })
                .limit(1)
                .maybeSingle();
            outMsg = foundOut || null;
            if (outMsg?.options?.isBot || outMsg?.options?.senderType === 'bot') {
                retrySendOptions = {
                    isBot: true,
                    botName: outMsg.options?.botName || 'Luna IA',
                    botId: outMsg.options?.botId || null,
                    skipDelay: true,
                    skipResolveJid: true,
                    maxAttempts: 1
                };
            }
        }

        const msgType = dbMsg?.message_type ||
            outMsg?.options?.messageType ||
            (outMsg?.message_type && outMsg.message_type !== 'media' ? outMsg.message_type : null) ||
            (protoMsg ? extractTypeFromMessage({ message: protoMsg }) : 'text');
        const isMediaMessage = ['audio', 'image', 'video', 'document', 'sticker'].includes(msgType) ||
            isDefaultMediaPlaceholderText(dbMsg?.text_content);

        let retryPayload = null;
        let canRelayProtoDirectly = false;

        if (isMediaMessage) {
            const cachedAudio = EventProcessor.pendingAudioBufferCache?.get(key.id);
            const mediaUrl = dbMsg?.media_url || EventProcessor.pendingMediaCache?.get(key.id) || outMsg?.media_url || null;
            const rawCaption = dbMsg?.text_content || outMsg?.body || '';
            const safeCaption = isDefaultMediaPlaceholderText(rawCaption) ? '' : rawCaption;
            const mime = dbMsg?.media_metadata?.mime_type || outMsg?.options?.mimetype || undefined;
            const fileName = dbMsg?.media_metadata?.file_name || outMsg?.options?.fileName || 'documento';

            if (msgType === 'audio' && (cachedAudio?.buffer || mediaUrl)) {
                retryPayload = {
                    audio: cachedAudio?.buffer ? cachedAudio.buffer : { url: mediaUrl },
                    mimetype: mime || 'audio/ogg; codecs=opus',
                    ptt: dbMsg?.media_metadata?.is_voice_note !== false
                };
            } else if (msgType === 'image' && mediaUrl) {
                retryPayload = {
                    image: { url: mediaUrl },
                    caption: safeCaption,
                    ...(mime ? { mimetype: mime } : {})
                };
            } else if (msgType === 'video' && mediaUrl) {
                retryPayload = {
                    video: { url: mediaUrl },
                    caption: dbMsg?.raw_payload?.ptv ? undefined : safeCaption,
                    ...(mime ? { mimetype: mime } : {}),
                    ...(dbMsg?.raw_payload?.ptv ? { ptv: true } : {})
                };
            } else if ((msgType === 'document' || (mediaUrl && msgType !== 'sticker')) && mediaUrl) {
                retryPayload = {
                    document: { url: mediaUrl },
                    fileName,
                    caption: safeCaption,
                    mimetype: mime || 'application/pdf'
                };
            } else if (protoMsg && typeof sock?.relayMessage === 'function') {
                const mediaSub = protoMsg.audioMessage || protoMsg.imageMessage || protoMsg.videoMessage || protoMsg.documentMessage || protoMsg.stickerMessage || protoMsg.ptvMessage;
                if (mediaSub && (mediaSub.url || mediaSub.directPath) && mediaSub.mediaKey) {
                    canRelayProtoDirectly = true;
                }
            }
        } else {
            const candidateText = protoMsg?.conversation ||
                protoMsg?.extendedTextMessage?.text ||
                (!isDefaultMediaPlaceholderText(dbMsg?.text_content) ? dbMsg?.text_content : '') ||
                (!isDefaultMediaPlaceholderText(outMsg?.body) ? outMsg?.body : '');
            if (candidateText && String(candidateText).trim()) {
                retryPayload = { text: String(candidateText) };
            }
        }

        if (!retryPayload && !canRelayProtoDirectly) {
            console.warn(`[EventProcessor] ACK 463: Payload real da mensagem ${key.id} (tipo=${msgType}) não pôde ser reconstruído com segurança. Marcando erro.`);
            return false;
        }

        // 4. Se a instância possuir lid-mapping para o contato, envia o retry para ${lid}@lid!
        let targetJid = lidJid;
        if (!targetJid) {
            try {
                targetJid = await resolveTargetJid(sock, pnJid || rawJid, tenantId);
            } catch {
                targetJid = pnJid || rawJid;
            }
        }

        const sendFn = typeof sock?.sendMessage === 'function'
            ? sock.sendMessage.bind(sock)
            : sock?.originalSendMessage;

        try {
            const { preRegisterOutboundMessage } = await import('../session-manager/outbound-dispatch-registry.js');
            const retryDispatch = preRegisterOutboundMessage({
                sock,
                instanceId,
                options: retrySendOptions,
                content: retryPayload || {},
                EventProcessor
            });

            // Pré-registra ID do retry para impedir bolha duplicada no /chat e bloquear 2º retry caso tome novo 463
            if (retryDispatch.messageId) {
                this.ack463IsRetryId.add(retryDispatch.messageId);
                setTimeout(() => this.ack463IsRetryId?.delete(retryDispatch.messageId), 5 * 60 * 1000).unref?.();
                if (dbMsg?.id) {
                    this.ack463RetryParentMap.set(retryDispatch.messageId, dbMsg.id);
                    setTimeout(() => this.ack463RetryParentMap?.delete(retryDispatch.messageId), 5 * 60 * 1000).unref?.();
                }
                const safeInst = instanceId || 'null_instance';
                this.processedMessagesCache.set(`${safeInst}_${retryDispatch.messageId}`, Date.now());
            }

            let newRetryWaId = retryDispatch.messageId;
            if (canRelayProtoDirectly && !retryPayload) {
                await sock.relayMessage(targetJid, protoMsg, { messageId: retryDispatch.messageId });
            } else {
                if (typeof sendFn !== 'function') return false;
                const retryRes = await sendFn(targetJid, retryPayload, retryDispatch.options);
                if (retryRes?.key?.id) {
                    newRetryWaId = retryRes.key.id;
                    this.ack463IsRetryId.add(newRetryWaId);
                    if (dbMsg?.id) {
                        this.ack463RetryParentMap.set(newRetryWaId, dbMsg.id);
                    }
                    const safeInst = instanceId || 'null_instance';
                    this.processedMessagesCache.set(`${safeInst}_${newRetryWaId}`, Date.now());
                }
            }

            if (dbMsg?.id && newRetryWaId) {
                await supabase
                    .from('messages')
                    .update({
                        whatsapp_message_id: newRetryWaId,
                        status: 'SERVER_ACK',
                        updated_at: new Date().toISOString()
                    })
                    .eq('id', dbMsg.id);
            }

            console.log(`[EventProcessor] ACK 463: Retry inteligente enviado com SUCESSO para ${targetJid}! Original: ${key.id} -> Novo ID: ${newRetryWaId}`);
            return true;
        } catch (retryErr) {
            console.error(`[EventProcessor] Falha no re-envio ACK 463 para ${targetJid || rawJid}:`, retryErr?.message || retryErr);
            return false;
        }
    }

    async handleConnectionUpdate(tenantId, instanceId, update) {
        const { connection, lastDisconnect, qr } = update;
        const payload = {};
        let eventName = 'instance.status';

        try {
            if (update.passkeyRequired) {
                const errMsg = "Chave de Acesso (Passkey) Ativa: A conexão falhou porque há uma Chave de Acesso ativa nesta conta. Por segurança do WhatsApp, vinculações automatizadas não funcionam com chaves de acesso ativas. Se o aplicativo do celular forçar a criação de uma chave para conectar dispositivos (Catch-22), as soluções recomendadas são: 1) Migrar a conta para o WhatsApp Business; 2) Deixar a conta sem tentativas por 48h a 72h (Período de Resfriamento) para reduzir o score de risco; ou 3) Limpar o cache/reinstalar o WhatsApp no celular principal.";
                await supabase.from('whatsapp_instances')
                    .update({ status: 'offline', last_error: errMsg })
                    .eq('id', instanceId);
                
                await supabase.from('whatsapp_instance_runtime')
                    .update({ pairing_code: 'PASSKEY_BLOCKED', last_error: errMsg })
                    .eq('instance_id', instanceId);

                payload.status = 'offline';
                payload.last_error = errMsg;
                payload.passkeyBlocked = true;

                // Log e notificação de falha de conexão
                logAndNotifyConnectionEvent({
                    tenantId,
                    instanceId,
                    eventType: 'connection_error',
                    status: 'offline',
                    error: errMsg,
                    details: { passkeyBlocked: true }
                });

                await realtime.publishInstanceEvent(tenantId, instanceId, 'instance.status', payload);
                return;
            }

            // Verifica se a instância já possui credenciais AUTENTICADAS salvas em wa_auth_credentials E status conectado
            const { data: currentInst } = await supabase.from('whatsapp_instances')
                .select('status, phone_number, display_name')
                .eq('id', instanceId)
                .maybeSingle();

            const { data: authCreds } = await supabase.from('wa_auth_credentials')
                .select('instance_id, creds_data')
                .eq('instance_id', instanceId)
                .maybeSingle();

            const hasValidMe = Boolean(authCreds?.creds_data?.me?.id || authCreds?.creds_data?.me?.jid);
            const isConnStatus = currentInst && ['connected', 'connected_local'].includes(currentInst.status);
            // Considera conectada/autenticada APENAS se possuir usuário autenticado nos creds e status conectado
            const isAlreadyConnected = hasValidMe && isConnStatus;

            if (qr) {
                // Se a instância já possui autenticação válida com o WhatsApp, ignora a emissão de QR code para não poluir o frontend
                if (isAlreadyConnected) {
                    console.log(`[EventProcessor] Ignorando evento de QR Code parasita para instância ${instanceId} que já possui credenciais autenticadas salvas.`);
                    return;
                }

                try {
                    const toDataURL = qrcode.toDataURL || (qrcode.default && qrcode.default.toDataURL) || qrcode;
                    const qrBase64 = await toDataURL(qr);
                    payload.qr_code = qrBase64;
                    payload.status = 'qr_ready';
                    payload.step = 4;
                    payload.ttl = 30;
                    payload.message = 'QR Code gerado e pronto para leitura no celular (30s de validade)';
                    eventName = 'instance.qr_updated';

                    await retryWithBackoff(() =>
                        supabase.from('whatsapp_instances')
                            .update({ status: 'connecting', last_error: null })
                            .eq('id', instanceId)
                    );

                    await retryWithBackoff(() =>
                        supabase.from('whatsapp_instance_runtime')
                            .upsert({
                                instance_id: instanceId,
                                tenant_id: tenantId,
                                qr_code: qrBase64,
                                updated_at: new Date().toISOString()
                            }, { onConflict: 'instance_id' })
                    );

                    // Registra log da emissão do QR Code
                    logAndNotifyConnectionEvent({
                        tenantId,
                        instanceId,
                        eventType: 'qr_ready',
                        status: 'connecting',
                        details: { instanceName: currentInst?.display_name }
                    });

                    await realtime.publishInstanceEvent(tenantId, instanceId, 'instance.qr_updated', payload);
                } catch(e) {
                    console.error('[EventProcessor] Erro ao salvar QR code no banco:', e);
                }
            }

            if (connection === 'close') {
                const reason = lastDisconnect?.error?.output?.statusCode;
                const errMsgRaw = lastDisconnect?.error?.message || 'Conexão encerrada';
                const errMsgLower = errMsgRaw.toLowerCase();
                const isConflict = reason === 440 || reason === 409 || errMsgLower.includes('conflict') || errMsgLower.includes('replaced');
                const isTransient401 = reason === 401 && (
                    isConflict ||
                    errMsgLower.includes('ack') ||
                    errMsgLower.includes('bad session') ||
                    errMsgLower.includes('decrypt') ||
                    errMsgLower.includes('closed session') ||
                    errMsgLower.includes('stream errored')
                );
                const loggedOut = reason === 401 && !isTransient401;
                logAndNotifyConnectionEvent({ tenantId, instanceId, eventType: 'connection_closed', status: 'connecting', error: errMsgRaw, details: { reason, instanceName: currentInst?.display_name, source: 'baileys.connection.update' } }).catch(() => {});

                const isPausedOrBlocked = currentInst && ['paused', 'blocked_12h', 'forbidden', 'bad_session'].includes(currentInst.status);

                if (isPausedOrBlocked) {
                    console.log(`[EventProcessor] Mantendo status persistente '${currentInst.status}' para a instância ${instanceId}. Ignorando update de connection close.`);
                    payload.status = currentInst.status;
                    payload.reason = reason;
                    if (loggedOut) payload.loggedOut = true;
                    await realtime.publishInstanceEvent(tenantId, instanceId, 'instance.status', payload);
                    return;
                }

                // Se o chamador (ex: Watchdog) forneceu explicitamente status 'disconnected' ou 'offline'
                if (update.status === 'disconnected' || update.status === 'offline') {
                    payload.status = update.status;
                    payload.reason = reason;
                    await supabase.from('whatsapp_instances')
                        .update({
                            status: update.status,
                            last_error: update.lastDisconnect?.error?.message || 'Desconectado',
                            assigned_node_id: null,
                            lease_until: null,
                            updated_at: new Date().toISOString()
                        })
                        .eq('id', instanceId);
                    await realtime.publishInstanceEvent(tenantId, instanceId, 'instance.status', payload);
                    return;
                }

                // Se a instância já estava disconnected ou offline no banco, não revive para connecting em connection: close
                if (currentInst && ['disconnected', 'offline', 'logged_out'].includes(currentInst.status)) {
                    console.log(`[EventProcessor] Instância ${instanceId} já está em '${currentInst.status}'. Mantendo status no close.`);
                    payload.status = currentInst.status;
                    payload.reason = reason;
                    await realtime.publishInstanceEvent(tenantId, instanceId, 'instance.status', payload);
                    return;
                }

                // Verifica se há pareamento pendente de sincronização para tratar o close como transiente
                const { data: runtime } = await supabase.from('whatsapp_instance_runtime')
                    .select('pairing_code')
                    .eq('instance_id', instanceId)
                    .maybeSingle();
                const isPairingPendingSync = runtime?.pairing_code === 'CONNECTED_PENDING_SYNC';
                const reconnectAttempts = currentInst?.reconnect_attempts || 0;

                // Trata como transiente se não for encerramento definitivo nem logout e não tiver excedido o limite de 5 tentativas
                const isTransient = ((![401, 403, 409, 410, 440].includes(reason) || isTransient401 || isPairingPendingSync) && !isConflict) && reconnectAttempts < 5;

                if (isTransient) {
                    await supabase.from('whatsapp_instances')
                        .update({ 
                            status: 'connecting', 
                            last_error: `Reconectando (Código: ${reason || 'Oscilação'})...`,
                            updated_at: new Date().toISOString()
                        })
                        .eq('id', instanceId);
                    payload.status = 'connecting';
                    payload.reason = reason;
                } else {
                    const errMsg = (reason === 409 || reason === 440 || isConflict)
                        ? 'Desconectado por conflito: Outro dispositivo se conectou a esta conta de WhatsApp. O sistema suspendeu reconexões automáticas.'
                        : loggedOut
                        ? 'Sessão encerrada (Logout realizado pelo WhatsApp no celular).'
                        : reconnectAttempts >= 5
                        ? 'Limite de reconexões automáticas atingido. Clique em Reconectar para vincular novamente.'
                        : (lastDisconnect?.error?.message || `Falha de conexão com o WhatsApp (Código: ${reason || 'N/A'})`);

                    const finalStatus = (loggedOut || reason === 409 || reason === 440 || isConflict || reconnectAttempts >= 5) ? 'disconnected' : 'offline';

                    await supabase.from('whatsapp_instances')
                        .update({ 
                            status: finalStatus, 
                            last_error: errMsg,
                            assigned_node_id: null,
                            lease_until: null,
                            updated_at: new Date().toISOString()
                        })
                        .eq('id', instanceId);
                    payload.status = finalStatus;
                    payload.reason = reason;
                    payload.statusCode = reason;
                    payload.last_error = errMsg;
                    payload.error = errMsg;
                    if(loggedOut) payload.loggedOut = true;
                    if(reason === 408) payload.isQrTimeout = true;
                    if(reason === 409 || reason === 440 || isConflict) payload.isConflict = true;

                    // Log e disparo de alerta via FoodNext para erros definitivos
                    logAndNotifyConnectionEvent({
                        tenantId,
                        instanceId,
                        eventType: 'connection_error',
                        status: finalStatus,
                        error: errMsg,
                        details: { reason, loggedOut, instanceName: currentInst?.display_name }
                    });
                }
            }
            if (connection === 'connecting') {
                await supabase.from('whatsapp_instances')
                    .update({ status: 'connecting', last_error: null, updated_at: new Date().toISOString() })
                    .eq('id', instanceId);
                payload.status = 'connecting';

                if (update.scanningDetected || update.isNewLogin) {
                    payload.scanningDetected = true;
                    payload.isNewLogin = true;
                    payload.step = 5;
                    payload.message = '📲 Celular detectado! Escaneamento realizado com sucesso. Negociando chaves...';

                    logAndNotifyConnectionEvent({
                        tenantId,
                        instanceId,
                        eventType: 'scanning_detected',
                        status: 'connecting',
                        details: { instanceName: currentInst?.display_name }
                    });
                } else if (update.syncingKeys) {
                    payload.syncingKeys = true;
                    payload.step = 6;
                    if (update.phone) payload.phone = update.phone;
                    payload.message = '🔐 Sincronizando chaves e credenciais criptográficas (Noise Protocol)...';

                    logAndNotifyConnectionEvent({
                        tenantId,
                        instanceId,
                        eventType: 'syncing_keys',
                        status: 'connecting',
                        phone: update.phone,
                        details: { instanceName: currentInst?.display_name }
                    });
                } else if (update.pairingSuccess) {
                    payload.pairingSuccess = true;
                    payload.phone = update.phone;
                    payload.step = 6;
                    payload.message = '🔐 Código aceito pelo celular! Vinculando dispositivo...';

                    logAndNotifyConnectionEvent({
                        tenantId,
                        instanceId,
                        eventType: 'handshake_start',
                        status: 'connecting',
                        phone: update.phone,
                        details: { instanceName: currentInst?.display_name }
                    });
                }
            }

            if (connection === 'open') {
                const isLocalDev = process.env.DISABLE_AUTO_START_SESSIONS === 'true';
                const statusVal = isLocalDev ? 'connected_local' : 'connected';
                await supabase.from('whatsapp_instances')
                    .update({ status: statusVal, assigned_node_id: NODE_ID, last_error: null })
                    .eq('id', instanceId);
                const { data: existing } = await supabase.from('whatsapp_instance_runtime')
                    .select('instance_id')
                    .eq('instance_id', instanceId)
                    .maybeSingle();
                    
                if (existing) {
                    await supabase.from('whatsapp_instance_runtime')
                        .update({ qr_code: null, pairing_code: null })
                        .eq('instance_id', instanceId);
                } else {
                    await supabase.from('whatsapp_instance_runtime')
                        .insert({ instance_id: instanceId, tenant_id: tenantId, qr_code: null, pairing_code: null });
                }
                payload.status = statusVal;
                payload.authenticated = true;
                payload.is_authenticated = true;
                payload.step = 7;
                payload.message = '🎉 Instância conectada e autenticada com sucesso!';

                // Log e disparo de notificação de SUCESSO via própria caixa conectada
                const connectedPhone = currentInst?.phone_number || update?.phone || (authCreds?.creds_data?.me?.id ? authCreds.creds_data.me.id.split(':')[0].split('@')[0] : null);
                if (connectedPhone) payload.phone = connectedPhone;

                logAndNotifyConnectionEvent({
                    tenantId,
                    instanceId,
                    eventType: 'connection_success',
                    status: statusVal,
                    phone: connectedPhone,
                    details: { instanceName: currentInst?.display_name, nodeId: NODE_ID }
                });
            }

            if (Object.keys(payload).length > 0) {
               await realtime.publishInstanceEvent(tenantId, instanceId, eventName, payload);
               if (payload.scanningDetected) {
                   await realtime.publishInstanceEvent(tenantId, instanceId, 'instance.scanning_detected', payload);
               } else if (payload.syncingKeys) {
                   await realtime.publishInstanceEvent(tenantId, instanceId, 'instance.syncing_keys', payload);
               }
            }
        } catch (err) {
            console.error("Erro no event connectionHandler:", err);
        }
    }
}

const defaultEventProcessor = new EventProcessor({
    startBackgroundLoops: !process.env.NODE_TEST_CONTEXT
});

// Pontes estáticas na classe EventProcessor para garantir compatibilidade polimórfica total
// (evita quebra se módulos importarem EventProcessor como classe ou default como instância)
EventProcessor.instance = defaultEventProcessor;
EventProcessor.getInstance = () => defaultEventProcessor;
EventProcessor.handleMessageUpsert = (...args) => defaultEventProcessor.handleMessageUpsert(...args);
EventProcessor.handleMessagesUpdate = (...args) => defaultEventProcessor.handleMessagesUpdate(...args);
EventProcessor.handleMessageReceiptUpdate = (...args) => defaultEventProcessor.handleMessageReceiptUpdate(...args);
EventProcessor.handleChatsUpsert = (...args) => defaultEventProcessor.handleChatsUpsert(...args);
EventProcessor.handleChatsUpdate = (...args) => defaultEventProcessor.handleChatsUpdate(...args);
EventProcessor.handleConnectionUpdate = (...args) => defaultEventProcessor.handleConnectionUpdate(...args);

EventProcessor.pendingMediaCache = new Map();
EventProcessor.pendingAudioBufferCache = new Map();
EventProcessor._mediaEnrichInFlight = new Map();
EventProcessor.humanMessagesCache = new Map();
EventProcessor.botMessagesCache = new Map();
EventProcessor.automationMessagesCache = new Map();

export { EventProcessor };
export default defaultEventProcessor;

export async function dispatchWebhookTriggers(tenantId, eventType, data) {
    try {
        const triggers = await retryWithBackoff(async () => {
            const { data, error } = await supabase
                .from('webhook_triggers')
                .select('*')
                .eq('tenant_id', tenantId)
                .eq('event_type', eventType)
                .eq('is_active', true);
            if (error) throw error;
            return data;
        });

        if (!triggers || triggers.length === 0) return;

        for (const trigger of triggers) {
            let processedUrl = trigger.url;
            let processedBody = trigger.body_template || '{}';

            // Substituir tokens simples
            const tokens = {
                '{{event}}': eventType || '',
                '{{tenant_id}}': tenantId || '',
                '{{phone}}': data.phone || '',
                '{{message}}': data.message || '',
                '{{conversation_id}}': data.conversation_id || '',
                '{{contact_id}}': data.contact_id || ''
            };

            for (const [token, value] of Object.entries(tokens)) {
                processedUrl = processedUrl.replaceAll(token, value);
                processedBody = processedBody.replaceAll(token, value);
            }

            const fetchOptions = {
                method: trigger.action_type === 'webhook_get' ? 'GET' : 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    ...(trigger.headers || {})
                },
                signal: AbortSignal.timeout(5000)
            };

            if (trigger.action_type === 'webhook_post') {
                fetchOptions.body = processedBody;
            }

            console.log(`[WebhookTrigger] Disparando gatilho '${trigger.name}' (${trigger.action_type}) para: ${processedUrl}`);
            fetch(processedUrl, fetchOptions)
                .then(async (res) => {
                    console.log(`[WebhookTrigger] Gatilho '${trigger.name}' respondeu com status ${res.status}`);
                })
                .catch((err) => {
                    console.warn(`[WebhookTrigger] Falha no disparo do gatilho '${trigger.name}' (${processedUrl}): ${err.message}`);
                });
        }
    } catch (e) {
        console.error('[WebhookTrigger] Falha ao consultar gatilhos no banco:', e?.message || e);
    }
}
