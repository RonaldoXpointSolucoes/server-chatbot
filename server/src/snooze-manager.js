import { supabase, isTransientSupabaseError, nodeSupabaseCircuitBreaker, retryWithBackoff } from './supabase.js';
import { buildOutboxRowFromScheduled } from './session-manager/outbox-classifier.js';
import {
  fetchRecentHumanConversationGuard,
  shouldAutoExpireTemporaryPause,
  resolveExpiredTemporaryPauseTargetStatus
} from './automation-worker/human-pause.js';
import {
  evaluateAiPeriodNotice,
  autoExpireCompanyPeriodNoticeInDb
} from './automation-worker/ai-period-notice.js';

export const ACTIVE_PAUSE_MAX_CONVERSATION_AGE_MS = 12 * 60 * 60 * 1000; // 12 horas

export class SnoozeManager {
  constructor(deps = {}) {
    this.db = deps.supabase || supabase;
    this.intervalId = null;
    this.wasOffline = false;
  }

  start() {
    console.log('[SnoozeManager] Inicializando monitor de conversas adiadas...');
    // Roda a checagem a cada 30 segundos
    this.intervalId = setInterval(() => this.checkSnoozedConversations(), 30000);
    this.intervalId.unref?.();
    // Roda uma checagem imediata no boot
    this.checkSnoozedConversations();
  }

  stop() {
    if (this.intervalId) {
      clearInterval(this.intervalId);
      this.intervalId = null;
    }
  }

  async checkSnoozedConversations() {
    try {
      if (nodeSupabaseCircuitBreaker && typeof nodeSupabaseCircuitBreaker.isCircuitOpen === 'function' && nodeSupabaseCircuitBreaker.isCircuitOpen()) return;
      const db = this.db || supabase;
      const now = new Date().toISOString();
      
      // Buscar todas as conversas cujo snooze expirou (com retry automático para oscilações de schema cache / rede)
      const { data: expiredConvs, error: selectError } = await retryWithBackoff(() =>
        db
          .from('conversations')
          .select('id, tenant_id, instance_id')
          .eq('status', 'snoozed')
          .lte('snoozed_until', now)
      );

      if (selectError) {
        const isFetchError = selectError.message && (
          selectError.message.includes('fetch failed') ||
          selectError.message.includes('getaddrinfo') ||
          selectError.message.includes('ENOTFOUND') ||
          selectError.message.includes('ETIMEDOUT') ||
          selectError.message.includes('ECONNRESET') ||
          selectError.message.includes('ECONNREFUSED') ||
          selectError.message.includes('request to') || selectError.message.includes('TimeoutError') || selectError.message.includes('AbortError') || selectError.message.toLowerCase().includes('aborted') || selectError.message.toLowerCase().includes('timeout') || isTransientSupabaseError(selectError)
        );

        if (isFetchError) {
          if (!this.wasOffline) {
            console.log('[SnoozeManager] Oscilação transitória na consulta ao Supabase (timeout/rede). O loop do Snooze tentará novamente em 30s.');
            this.wasOffline = true;
          }
        } else {
          console.warn('[SnoozeManager] Aviso ao buscar conversas expiradas:', selectError.message);
        }
        return;
      }

      if (this.wasOffline) {
        console.log('[SnoozeManager] Conexão com o Supabase restabelecida com sucesso!');
        this.wasOffline = false;
      }

      // Processar também mensagens agendadas, expiração de pausas temporárias vencidas da IA e recados programados por período
      await this.checkDueScheduledMessages(now);
      await this.checkExpiredTemporaryAiPauses(now);
      await this.checkExpiredCompanyPeriodNotices(now);

      if (!expiredConvs || expiredConvs.length === 0) {
        return;
      }

      console.log(`[SnoozeManager] Encontradas ${expiredConvs.length} conversas com adiamento expirado. Reabrindo...`);

      for (const conv of expiredConvs) {
        // 1. Atualizar o status da conversa para 'open' de forma atômica (apenas se ainda estiver 'snoozed')
        const { data: reopenedConv, error: updateError } = await supabase
          .from('conversations')
          .update({
            status: 'open',
            snoozed_until: null,
            updated_at: new Date().toISOString()
          })
          .eq('id', conv.id)
          .eq('status', 'snoozed')
          .select('id')
          .maybeSingle();

        if (updateError) {
          console.error(`[SnoozeManager] Erro ao reabrir conversa ${conv.id}:`, updateError.message);
          continue;
        }

        if (!reopenedConv) {
          continue;
        }

        // 2. Inserir uma mensagem de sistema de reabertura permanente na conversa
        const systemMsgText = `⏰ Esta conversa foi reaberta de forma automática porque estava reagendada para hoje.`;
        const dbMsg = {
          conversation_id: conv.id,
          tenant_id: conv.tenant_id,
          text_content: systemMsgText,
          sender_type: 'system',
          direction: 'outgoing',
          status: 'sent',
          timestamp: new Date().toISOString(),
          instance_id: conv.instance_id
        };

        const { error: msgInsertError } = await supabase
          .from('messages')
          .insert([dbMsg]);

        if (msgInsertError) {
          console.error(`[SnoozeManager] Falha ao registrar mensagem de sistema para conversa ${conv.id}:`, msgInsertError.message);
        } else {
          console.log(`[SnoozeManager] Conversa ${conv.id} reaberta e mensagem do sistema inserida com sucesso.`);
        }
      }
    } catch (err) {
      if (!isTransientSupabaseError(err)) console.warn('[SnoozeManager] Aviso no loop do snooze:', err?.message || err);
    }
  }

  async checkDueScheduledMessages(nowIso = new Date().toISOString()) {
    try {
      const db = this.db || supabase;
      const { data: dueList, error } = await db
        .from('scheduled_messages')
        .select('*')
        .eq('status', 'pending')
        .lte('scheduled_at', nowIso)
        .order('scheduled_at', { ascending: true })
        .limit(20);

      if (error || !dueList || dueList.length === 0) return;

      for (const item of dueList) {
        const { data: claimed } = await supabase
          .from('scheduled_messages')
          .update({
            status: 'sending',
            updated_at: new Date().toISOString()
          })
          .eq('id', item.id)
          .eq('status', 'pending')
          .select('*')
          .maybeSingle();

        if (!claimed) continue;

        try {
          let targetInstanceId = claimed.instance_id;
          if (!targetInstanceId && claimed.tenant_id) {
            const { data: instRow } = await supabase
              .from('whatsapp_instances')
              .select('id')
              .eq('tenant_id', claimed.tenant_id)
              .eq('status', 'connected')
              .limit(1)
              .maybeSingle();
            targetInstanceId = instRow?.id || null;
          }

          if (!targetInstanceId) {
            throw new Error('Nenhuma instância WhatsApp conectada disponível para disparo agendado.');
          }

          const dispatchNow = new Date().toISOString();
          const outboxRow = buildOutboxRowFromScheduled(claimed, targetInstanceId, dispatchNow);
          const { error: outboxErr } = await supabase
            .from('wa_outgoing_messages')
            .insert([outboxRow]);

          if (outboxErr) throw outboxErr;

          await supabase
            .from('scheduled_messages')
            .update({
              status: 'sent',
              sent_at: dispatchNow,
              updated_at: dispatchNow
            })
            .eq('id', claimed.id);

          if (claimed.appointment_id) {
            await supabase
              .from('appointments')
              .update({ status: 'completed' })
              .eq('id', claimed.appointment_id);
          }

          console.log(`[SnoozeManager/ScheduledMsg] ⏰ Mensagem agendada ${claimed.id} enfileirada para disparo imediato (${claimed.chat_jid}).`);
        } catch (sendErr) {
          console.error(`[SnoozeManager/ScheduledMsg] Falha ao disparar mensagem agendada ${claimed.id}:`, sendErr?.message || sendErr);
          await supabase
            .from('scheduled_messages')
            .update({
              status: 'failed',
              error_message: sendErr?.message || 'Erro ao enfileirar disparo agendado',
              updated_at: new Date().toISOString()
            })
            .eq('id', claimed.id);
        }
      }
    } catch (err) {
      if (!isTransientSupabaseError(err)) {
        console.warn('[SnoozeManager/ScheduledMsg] Aviso ao checar mensagens agendadas:', err?.message || err);
      }
    }
  }

  /**
   * Varre pausas temporárias (`contacts.bot_paused_until <= now`) que já venceram,
   * liberando as conversas vinculadas (quando fora da janela de 30m humana) para que a UI e a IA reflitam o retorno no horário exato.
   */
  async checkExpiredTemporaryAiPauses(nowIso = new Date().toISOString()) {
    try {
      const db = this.db || supabase;
      const nowMs = new Date(nowIso).getTime();
      const activeCutoffIso = new Date(nowMs - ACTIVE_PAUSE_MAX_CONVERSATION_AGE_MS).toISOString();

      const { data: expiredContacts, error } = await db
        .from('contacts')
        .select('id, tenant_id, bot_status, bot_paused_until')
        .not('bot_paused_until', 'is', null)
        .neq('bot_status', 'paused')
        .lte('bot_paused_until', nowIso)
        .limit(50);

      if (error || !expiredContacts || expiredContacts.length === 0) return;

      const contactIds = expiredContacts.map((c) => c.id).filter(Boolean);
      const contactById = new Map(expiredContacts.map((c) => [c.id, c]));

      // Somente reativa conversas genuinamente ativas nas últimas 12h e que NÃO estejam resolvidas/fechadas/adiadas.
      // Conversas antigas/históricas (ex: semanas ou meses atrás) NUNCA devem ser reabertas para 'bot' nem ter updated_at alterado.
      const { data: pausedConvs } = await db
        .from('conversations')
        .select('id, tenant_id, instance_id, contact_id, status, ai_paused, ai_paused_manually, last_message_at')
        .in('contact_id', contactIds)
        .eq('ai_paused', true)
        .not('status', 'in', '("resolved","closed","snoozed")')
        .gte('last_message_at', activeCutoffIso);

      const contactsStillBlocked = new Set();

      for (const conv of pausedConvs || []) {
        const contact = contactById.get(conv.contact_id);
        if (!contact) continue;

        const normStatus = String(conv.status || '').trim().toLowerCase();
        if (normStatus === 'resolved' || normStatus === 'closed' || normStatus === 'snoozed') {
          continue;
        }

        const lastMsgMs = conv.last_message_at ? new Date(conv.last_message_at).getTime() : 0;
        if (!Number.isFinite(lastMsgMs) || (nowMs - lastMsgMs) > ACTIVE_PAUSE_MAX_CONVERSATION_AGE_MS) {
          continue;
        }

        // Verifica se a última mensagem da conversa já foi um encerramento de ticket ("Resolvido por...")
        const { data: recentMsgs } = await db
          .from('messages')
          .select('sender_type, direction, text_content, timestamp, raw_payload')
          .eq('conversation_id', conv.id)
          .order('timestamp', { ascending: false })
          .limit(20);

        const orderedRecent = [...(recentMsgs || [])].sort(
          (a, b) => new Date(b?.timestamp || 0).getTime() - new Date(a?.timestamp || 0).getTime()
        );
        const latestMsg = orderedRecent[0] || null;
        const latestTxt = String(latestMsg?.text_content || '');
        const wasAlreadyResolved =
          latestMsg?.sender_type === 'system' &&
          (latestTxt.includes('Resolvido por') || latestTxt.includes('Resolvido em lote'));

        if (wasAlreadyResolved) {
          await db
            .from('conversations')
            .update({
              status: 'resolved',
              ai_paused: false,
              ai_paused_manually: false
            })
            .eq('id', conv.id);
          continue;
        }

        const humanGuard = await fetchRecentHumanConversationGuard({
          supabase: db,
          conversationId: conv.id,
          nowMs
        });
        if (!shouldAutoExpireTemporaryPause({ conversation: conv, contact, humanGuard, nowMs })) {
          contactsStillBlocked.add(conv.contact_id);
          continue;
        }
        const nextStatus = resolveExpiredTemporaryPauseTargetStatus(conv.status);
        await db
          .from('conversations')
          .update({
            ai_paused: false,
            ai_paused_manually: false,
            status: nextStatus,
            updated_at: nowIso
          })
          .eq('id', conv.id);
      }

      const contactIdsToClear = contactIds.filter((id) => !contactsStillBlocked.has(id));
      if (contactIdsToClear.length > 0) {
        await db
          .from('contacts')
          .update({ bot_paused_until: null })
          .in('id', contactIdsToClear);
      }
    } catch (err) {
      if (!isTransientSupabaseError(err)) {
        console.warn('[SnoozeManager/TempAiPause] Aviso ao expirar pausas temporárias:', err?.message || err);
      }
    }
  }

  /**
   * Varre empresas com `settings.ai_period_notice.enabled === true` cujo `end_at <= now`
   * e realiza o auto-unpause no banco (`enabled: false, auto_unpaused_at: nowIso`),
   * disparando o evento Realtime de `companies` para limpar o badge ativo nas abas abertas em <= 30s.
   */
  async checkExpiredCompanyPeriodNotices(nowIso = new Date().toISOString()) {
    try {
      const db = this.db || supabase;
      const nowDate = nowIso instanceof Date ? nowIso : new Date(nowIso);
      const nowMs = nowDate.getTime();
      if (!Number.isFinite(nowMs)) return { checked: 0, expired: 0 };

      let rows = null;
      let queryError = null;

      try {
        const baseQuery = db.from('companies').select('id, settings');
        if (typeof baseQuery.contains === 'function') {
          const res = await baseQuery.contains('settings', {
            ai_period_notice: { enabled: true }
          });
          rows = res?.data || null;
          queryError = res?.error || null;
        } else {
          const res = await baseQuery;
          rows = res?.data || null;
          queryError = res?.error || null;
        }
      } catch (errContains) {
        queryError = errContains;
      }

      // Fallback seguro caso o adapter/mock não suporte JSONB .contains
      if (queryError || !Array.isArray(rows)) {
        const fallbackQuery = db.from('companies').select('id, settings');
        const fallbackRes = typeof fallbackQuery.not === 'function'
          ? await fallbackQuery.not('settings', 'is', null)
          : await fallbackQuery;
        if (fallbackRes?.error || !Array.isArray(fallbackRes?.data)) {
          return { checked: 0, expired: 0 };
        }
        rows = fallbackRes.data;
      }

      let checked = 0;
      let expiredCount = 0;

      for (const company of rows) {
        if (!company?.id) continue;
        const rawNotice = company?.settings?.ai_period_notice;
        if (!rawNotice || rawNotice.enabled !== true) continue;
        checked += 1;

        const evaluation = evaluateAiPeriodNotice(rawNotice, nowMs);
        if (evaluation.isExpired || (Number.isFinite(evaluation.endMs) && nowMs >= evaluation.endMs)) {
          const expireRes = await autoExpireCompanyPeriodNoticeInDb({
            supabaseClient: db,
            tenantId: company.id,
            now: nowDate
          });
          if (expireRes?.expired) {
            expiredCount += 1;
            console.log(
              `[SnoozeManager/PeriodNotice] 🏖️➡️✅ Pausa/recado por período encerrado automaticamente para tenant ${company.id} (end_at=${rawNotice.end_at}).`
            );
          }
        }
      }

      return { checked, expired: expiredCount };
    } catch (err) {
      if (!isTransientSupabaseError(err)) {
        console.warn('[SnoozeManager/PeriodNotice] Aviso ao expirar recados por período:', err?.message || err);
      }
      return { checked: 0, expired: 0 };
    }
  }
}

const snoozeManager = new SnoozeManager();
export default snoozeManager;
