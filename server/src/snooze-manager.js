import { supabase, isTransientSupabaseError, nodeSupabaseCircuitBreaker, retryWithBackoff } from './supabase.js';

class SnoozeManager {
  constructor() {
    this.intervalId = null;
    this.wasOffline = false;
  }

  start() {
    console.log('[SnoozeManager] Inicializando monitor de conversas adiadas...');
    // Roda a checagem a cada 30 segundos
    this.intervalId = setInterval(() => this.checkSnoozedConversations(), 30000);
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
      const now = new Date().toISOString();
      
      // Buscar todas as conversas cujo snooze expirou (com retry automático para oscilações de schema cache / rede)
      const { data: expiredConvs, error: selectError } = await retryWithBackoff(() =>
        supabase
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

      // Processar também mensagens agendadas do WhatsApp (public.scheduled_messages)
      await this.checkDueScheduledMessages(now);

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
      const { data: dueList, error } = await supabase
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
          const { error: outboxErr } = await supabase
            .from('wa_outgoing_messages')
            .insert([{
              tenant_id: claimed.tenant_id,
              instance_id: targetInstanceId,
              chat_jid: claimed.chat_jid,
              content: claimed.message_text,
              media_url: claimed.media_url || null,
              media_type: claimed.media_type || null,
              status: 'pending',
              priority: 5,
              attempts: 0,
              max_attempts: 3,
              scheduled_at: dispatchNow,
              created_at: dispatchNow
            }]);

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
}

const snoozeManager = new SnoozeManager();
export default snoozeManager;
