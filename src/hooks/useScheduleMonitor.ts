import { useEffect, useRef } from 'react';
import { useChatStore } from '../store/chatStore';
import { supabase } from '../services/supabase';
import { sendTextMessage } from '../services/whatsappEngine';

export function useScheduleMonitor() {
  const notifiedSet = useRef<Set<string>>(new Set());
  const isDispatchingScheduledRef = useRef<boolean>(false);

  // Motor de disparo automático de Mensagens Agendadas do WhatsApp (public.scheduled_messages)
  useEffect(() => {
    const processDueScheduledMessages = async () => {
      if (isDispatchingScheduledRef.current) return;
      const tenantId = useChatStore.getState().tenantInfo?.id;
      if (!tenantId) return;

      isDispatchingScheduledRef.current = true;
      try {
        const nowIso = new Date().toISOString();
        const { data: dueRows, error } = await supabase
          .from('scheduled_messages')
          .select('*')
          .eq('tenant_id', tenantId)
          .eq('status', 'pending')
          .lte('scheduled_at', nowIso)
          .order('scheduled_at', { ascending: true })
          .limit(10);

        if (error || !dueRows || dueRows.length === 0) return;

        for (const row of dueRows) {
          const { data: claimed } = await supabase
            .from('scheduled_messages')
            .update({
              status: 'sending',
              updated_at: new Date().toISOString()
            })
            .eq('id', row.id)
            .eq('status', 'pending')
            .select('*')
            .maybeSingle();

          if (!claimed) continue;

          try {
            const store = useChatStore.getState();
            const targetConvId = claimed.conversation_id || claimed.contact_id || '';
            const matchingContact = store.contacts.find(
              (c) =>
                c.id === targetConvId ||
                c.contact_id === claimed.contact_id ||
                (claimed.contact_phone && c.phone?.replace(/\D/g, '') === String(claimed.contact_phone).replace(/\D/g, ''))
            );

            if (matchingContact) {
              if (claimed.media_url && claimed.media_type) {
                await store.sendMediaFromUrl(
                  matchingContact.id,
                  claimed.media_url,
                  claimed.media_type,
                  claimed.instance_name || claimed.instance_id || store.activeChannelFilter || store.connectedInstanceName || '',
                  claimed.message_text,
                  claimed.media_name || 'Anexo agendado'
                );
              } else {
                await store.sendHumanMessage(
                  matchingContact.id,
                  claimed.message_text,
                  claimed.instance_name || claimed.instance_id || store.activeChannelFilter || store.connectedInstanceName || ''
                );
              }
            } else {
              let resolvedInstanceId = claimed.instance_id;
              if (!resolvedInstanceId) {
                const { data: inst } = await supabase
                  .from('whatsapp_instances')
                  .select('id')
                  .eq('tenant_id', tenantId)
                  .eq('status', 'connected')
                  .limit(1)
                  .maybeSingle();
                resolvedInstanceId = inst?.id || null;
              }
              if (!resolvedInstanceId) {
                throw new Error('Nenhuma caixa de entrada WhatsApp conectada para realizar o disparo agendado.');
              }

              try {
                await sendTextMessage(
                  tenantId,
                  resolvedInstanceId,
                  claimed.chat_jid,
                  claimed.message_text,
                  '',
                  12000
                );
              } catch {
                const dispatchNow = new Date().toISOString();
                const hasMedia = Boolean(claimed.media_url);
                const normalizedMediaType = claimed.media_type ? String(claimed.media_type).trim().toLowerCase() : null;
                const { error: outErr } = await supabase
                  .from('wa_outgoing_messages')
                  .insert([{
                    tenant_id: tenantId,
                    instance_id: resolvedInstanceId,
                    chat_jid: claimed.chat_jid,
                    message_type: hasMedia ? 'media' : 'text',
                    body: claimed.message_text ?? '',
                    media_url: claimed.media_url || null,
                    response_type: 'STANDARD',
                    options: {
                      scheduledMessageId: claimed.id,
                      ...(hasMedia && normalizedMediaType ? { messageType: normalizedMediaType } : {}),
                      ...(hasMedia && claimed.media_name ? { fileName: claimed.media_name } : {})
                    },
                    status: 'pending',
                    priority: 5,
                    attempts: 0,
                    scheduled_at: dispatchNow,
                    created_at: dispatchNow
                  }]);
                if (outErr) throw outErr;
              }
            }

            const sentIso = new Date().toISOString();
            await supabase
              .from('scheduled_messages')
              .update({
                status: 'sent',
                sent_at: sentIso,
                updated_at: sentIso
              })
              .eq('id', claimed.id);

            if (claimed.appointment_id) {
              await supabase
                .from('appointments')
                .update({ status: 'completed' })
                .eq('id', claimed.appointment_id);
              store.fetchAppointments();
            }

            window.dispatchEvent(new CustomEvent('scheduled-messages-updated'));
            window.dispatchEvent(
              new CustomEvent('toast', {
                detail: {
                  message: `⏰ Mensagem agendada enviada para ${claimed.contact_name || claimed.contact_phone || 'o contato'}!`,
                  type: 'success',
                  duration: 5000
                }
              })
            );
          } catch (sendErr: any) {
            console.error('[useScheduleMonitor] Erro ao disparar mensagem agendada:', sendErr);
            await supabase
              .from('scheduled_messages')
              .update({
                status: 'failed',
                error_message: sendErr?.message || 'Falha no disparo automático',
                updated_at: new Date().toISOString()
              })
              .eq('id', claimed.id);
            window.dispatchEvent(new CustomEvent('scheduled-messages-updated'));
          }
        }
      } catch (err) {
        console.warn('[useScheduleMonitor] Aviso ao verificar fila de mensagens agendadas:', err);
      } finally {
        isDispatchingScheduledRef.current = false;
      }
    };

    const timer = setInterval(processDueScheduledMessages, 15000);
    const initialTimeout = setTimeout(processDueScheduledMessages, 2500);
    const handleTrigger = () => {
      processDueScheduledMessages();
    };
    window.addEventListener('scheduled-messages-trigger-check', handleTrigger);
    return () => {
      clearInterval(timer);
      clearTimeout(initialTimeout);
      window.removeEventListener('scheduled-messages-trigger-check', handleTrigger);
    };
  }, []);

  useEffect(() => {
    // Roda a cada 1 minuto (60000 ms)
    const interval = setInterval(() => {
      const state = useChatStore.getState();
      const contacts = state.contacts;
      const now = new Date().getTime();

      contacts.forEach(async (c) => {
        if (c.conv_status === 'snoozed' && c.snoozed_until) {
          const snoozeTime = new Date(c.snoozed_until).getTime();
          
          // Reabrir conversa
          if (now >= snoozeTime) {
            console.log(`[Schedule] Reabrindo conversa do contato: ${c.name}`);
            
            // Remove do Set de notificados
            notifiedSet.current.delete(c.id);

            // Reabrir
            await state.updateConversationField(c.id, { 
              status: 'open', 
              snoozed_until: null,
              snoozed_by_system: true
            } as any);

            // Dispara um som/alerta no browser (Opcional, apenas visual via API de Notification)
            if (Notification.permission === 'granted') {
              new Notification('Atendimento Agendado', {
                body: `A conversa com ${c.name || c.phone} foi reaberta agora.`,
                icon: c.avatar
              });
            }

            // Injeta uma mensagem de sistema no histórico da conversa (simulado no frontend, ou via DB dependendo de como messages funciona)
            // Se o chatStore tiver addSystemMessage ou similar... Vamos improvisar:
            // Isso irá disparar se a pessoa estiver na janela, ou ela vai ver ao entrar. 
            // Para ser robusto, é melhor usar o window.alert ou a própria lista do chatDashboard.
          } 
          // Notificar 15 minutos antes (Janela de 15 a 14 mins)
          else if (snoozeTime - now <= 15 * 60 * 1000 && snoozeTime - now > 14 * 60 * 1000) {
            if (!notifiedSet.current.has(c.id)) {
              console.log(`[Schedule] Alerta 15 minutos: ${c.name}`);
              notifiedSet.current.add(c.id);
              
              if (Notification.permission === 'granted') {
                new Notification('Retorno em Breve', {
                  body: `O retorno agendado com ${c.name || c.phone} ocorrerá em 15 minutos.`,
                  icon: c.avatar
                });
              } else {
                 // Fallback para alerta no navegador
                 // toast(`Retorno agendado com ${c.name || c.phone} em 15 minutos.`);
              }
            }
          }
        }
      });

    }, 60000);

    // Pedir permissão de notificação se não tiver
    if ('Notification' in window && Notification.permission === 'default') {
      Notification.requestPermission();
    }

    // Roda uma vez na montagem também para pegar atrasados
    setTimeout(() => {
      const state = useChatStore.getState();
      const now = new Date().getTime();
      state.contacts.forEach(async (c) => {
        if (c.conv_status === 'snoozed' && c.snoozed_until && now >= new Date(c.snoozed_until).getTime()) {
           await state.updateConversationField(c.id, { 
             status: 'open', 
             snoozed_until: null,
             snoozed_by_system: true
           } as any);
        }
      });
    }, 5000);

    return () => clearInterval(interval);
  }, []);
}
