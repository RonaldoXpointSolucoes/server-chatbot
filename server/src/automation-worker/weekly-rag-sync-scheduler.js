import { supabase as defaultSupabase, nodeSupabaseCircuitBreaker } from '../supabase.js';
import { startInboxDeepAnalysis as defaultStartInboxDeepAnalysis } from '../api-gateway/inbox-knowledge-analyzer.js';
import { invalidateInboxBehaviorCache as defaultInvalidateBehaviorCache } from './inbox-behavior-cache.js';

export const DEFAULT_WEEKLY_INTERVAL_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NIL_UUID = '00000000-0000-0000-0000-000000000000';

function isValidNonNilUuid(value) {
    const clean = String(value || '').trim();
    return Boolean(clean && clean !== NIL_UUID && UUID_REGEX.test(clean));
}

export function computeNextWeeklyRagSyncIso(
    fromIso = new Date().toISOString(),
    intervalDays = DEFAULT_WEEKLY_INTERVAL_DAYS
) {
    const safeDays = Math.max(1, Math.min(30, Number(intervalDays) || DEFAULT_WEEKLY_INTERVAL_DAYS));
    const baseMs = Date.parse(fromIso);
    const effectiveBaseMs = Number.isFinite(baseMs) ? baseMs : Date.now();
    return new Date(effectiveBaseMs + safeDays * DAY_MS).toISOString();
}

export function isInstanceDueForWeeklyRagSync(instance, nowMs = Date.now()) {
    if (!instance || !isValidNonNilUuid(instance.id) || !isValidNonNilUuid(instance.tenant_id)) return false;
    if (instance.auto_rag_sync_enabled === false) return false;

    const hasPreviousRagHistory = Boolean(
        instance.last_knowledge_analyzed_at ||
        instance.last_knowledge_document_id ||
        instance.next_auto_rag_sync_at ||
        instance.last_auto_rag_sync_at
    );
    const isCommercialInbox = /comercial/i.test(String(instance.display_name || ''));

    if (!hasPreviousRagHistory && !isCommercialInbox) {
        return false;
    }

    const safeDays = Math.max(1, Math.min(30, Number(instance.auto_rag_sync_interval_days) || DEFAULT_WEEKLY_INTERVAL_DAYS));
    const intervalMs = safeDays * DAY_MS;

    if (instance.next_auto_rag_sync_at) {
        const nextMs = Date.parse(instance.next_auto_rag_sync_at);
        if (Number.isFinite(nextMs)) {
            return nowMs >= nextMs;
        }
    }

    const refIso = instance.last_auto_rag_sync_at || instance.last_knowledge_analyzed_at;
    if (refIso) {
        const refMs = Date.parse(refIso);
        if (Number.isFinite(refMs)) {
            return (nowMs - refMs) >= intervalMs;
        }
    }

    return true;
}

export class WeeklyInboxRagScheduler {
    constructor(deps = {}) {
        this.supabase = deps.supabase || defaultSupabase;
        this.startInboxDeepAnalysis = deps.startInboxDeepAnalysis || defaultStartInboxDeepAnalysis;
        this.invalidateCache = deps.invalidateCache || defaultInvalidateBehaviorCache;
        this.checkIntervalMs = deps.checkIntervalMs || 60 * 60 * 1000; // Checagem horária leve
        this.initialDelayMs = deps.initialDelayMs ?? 90 * 1000;
        this.interInboxDelayMs = deps.interInboxDelayMs ?? 0;
        this._intervalTimer = null;
        this._initialTimer = null;
        this._isRunningCycle = false;
    }

    start() {
        if (this._intervalTimer || this._initialTimer) return;
        console.log('[WeeklyRagScheduler] Agendador semanal automático de RAG 3.0 ativado (ciclo de 7 dias por caixa).');

        this._initialTimer = setTimeout(() => {
            this._initialTimer = null;
            this.runWeeklySyncCycle().catch((err) => {
                console.warn('[WeeklyRagScheduler] Aviso no ciclo inicial:', err?.message || err);
            });
        }, this.initialDelayMs);
        this._initialTimer.unref?.();

        this._intervalTimer = setInterval(() => {
            this.runWeeklySyncCycle().catch((err) => {
                console.warn('[WeeklyRagScheduler] Aviso no ciclo periódico:', err?.message || err);
            });
        }, this.checkIntervalMs);
        this._intervalTimer.unref?.();
    }

    stop() {
        if (this._initialTimer) {
            clearTimeout(this._initialTimer);
            this._initialTimer = null;
        }
        if (this._intervalTimer) {
            clearInterval(this._intervalTimer);
            this._intervalTimer = null;
        }
    }

    async runWeeklySyncCycle(nowIso = new Date().toISOString()) {
        if (this._isRunningCycle) {
            return { checkedCount: 0, dueCount: 0, syncedCount: 0, skippedConflicts: 0, alreadyRunning: true };
        }
        if (
            nodeSupabaseCircuitBreaker &&
            typeof nodeSupabaseCircuitBreaker.isCircuitOpen === 'function' &&
            nodeSupabaseCircuitBreaker.isCircuitOpen()
        ) {
            return { checkedCount: 0, dueCount: 0, syncedCount: 0, skippedConflicts: 0, circuitOpen: true };
        }

        this._isRunningCycle = true;
        try {
            const nowMs = Date.parse(nowIso) || Date.now();
            let { data: instances, error } = await this.supabase
                .from('whatsapp_instances')
                .select(
                    'id, tenant_id, display_name, status, auto_rag_sync_enabled, auto_rag_sync_scope, auto_rag_sync_interval_days, last_knowledge_analyzed_at, last_knowledge_document_id, last_auto_rag_sync_at, next_auto_rag_sync_at'
                );

            if (error && /column/i.test(String(error.message || ''))) {
                const fallback = await this.supabase
                    .from('whatsapp_instances')
                    .select('id, tenant_id, display_name, status, last_knowledge_analyzed_at, last_knowledge_document_id');
                instances = fallback.data;
                error = fallback.error;
            }

            if (error) {
                console.warn('[WeeklyRagScheduler] Aviso ao consultar caixas para sincronização semanal:', error.message);
                return { checkedCount: 0, dueCount: 0, syncedCount: 0, skippedConflicts: 0 };
            }

            const list = Array.isArray(instances) ? instances : [];
            const dueInstances = list.filter((inst) => isInstanceDueForWeeklyRagSync(inst, nowMs));

            let syncedCount = 0;
            let skippedConflicts = 0;

            for (const inst of dueInstances) {
                const targetScope = inst.auto_rag_sync_scope === 'global' ? 'global' : 'inbox';
                const intervalDays = Math.max(1, Number(inst.auto_rag_sync_interval_days || DEFAULT_WEEKLY_INTERVAL_DAYS));
                try {
                    console.log(
                        `[WeeklyRagScheduler] Iniciando atualização semanal automática do RAG 3.0 para caixa "${inst.display_name || inst.id}" (escopo=${targetScope})...`
                    );
                    const res = await this.startInboxDeepAnalysis({
                        supabase: this.supabase,
                        tenantId: inst.tenant_id,
                        instanceId: inst.id,
                        mode: 'incremental',
                        targetScope,
                        trigger: 'weekly_auto_scheduler',
                        nowIso,
                        deps: {
                            invalidateCache: this.invalidateCache
                        }
                    });

                    if (res?.conflict) {
                        skippedConflicts++;
                        continue;
                    }

                    if (res?.completionPromise) {
                        await res.completionPromise;
                    }

                    const nextSyncIso = computeNextWeeklyRagSyncIso(nowIso, intervalDays);
                    await this.supabase
                        .from('whatsapp_instances')
                        .update({
                            last_auto_rag_sync_at: nowIso,
                            next_auto_rag_sync_at: nextSyncIso
                        })
                        .eq('id', inst.id)
                        .eq('tenant_id', inst.tenant_id);

                    syncedCount++;
                    if (this.interInboxDelayMs > 0) {
                        await new Promise((r) => setTimeout(r, this.interInboxDelayMs));
                    }
                } catch (instErr) {
                    console.warn(
                        `[WeeklyRagScheduler] Falha ao sincronizar caixa "${inst.display_name || inst.id}":`,
                        instErr?.message || instErr
                    );
                }
            }

            return {
                checkedCount: list.length,
                dueCount: dueInstances.length,
                syncedCount,
                skippedConflicts
            };
        } finally {
            this._isRunningCycle = false;
        }
    }
}

const weeklyRagSyncScheduler = new WeeklyInboxRagScheduler({ interInboxDelayMs: 3000 });
export default weeklyRagSyncScheduler;
