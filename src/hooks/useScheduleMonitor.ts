import { useEffect, useRef } from 'react';
import { useChatStore } from '../store/chatStore';
import { supabase, formatDetailedSupabaseError } from '../services/supabase';
import { sendTextMessage } from '../services/whatsappEngine';
import { isPttVoiceSchedule } from '../utils/scheduledAudioUtils.mjs';

const SCHEDULED_MESSAGES_POLL_SELECT =
  'id, tenant_id, instance_id, instance_name, conversation_id, contact_id, contact_name, contact_phone, chat_jid, message_text, media_url, media_type, media_name, scheduled_at, status, appointment_id';

export function useScheduleMonitor() {
  const notifiedSet = useRef<Set<string>>(new Set());
  const isPollingRef = useRef<boolean>(false);
  const isDispatchingScheduledRef = useRef<boolean>(false);

  // Motor de disparo automático de Mensagens Agendadas do WhatsApp (public.scheduled_messages)
  useEffect(() => {
    let resumeTimeout: ReturnType<typeof setTimeout> | null = null;

    const processDueScheduledMessages = async () => {
      if (isPollingRef.current || isDispatchingScheduledRef.current) return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;

      const tenantId = useChatStore.getState().tenantInfo?.id;
      if (!tenantId) return;

      isPollingRef.current = true;
      isDispatchingScheduledRef.current = true;
      try {
        const nowIso = new Date().toISOString();
        const { data: dueRows, error } = await supabase
          .from('scheduled_messages')
          .select(SCHEDULED_MESSAGES_POLL_SELECT)
          .eq('tenant_id', tenantId)
          .eq('status', 'pending')
          .lte('scheduled_at', nowIso)
          .order('scheduled_at', { ascending: true })
          .limit(10);

        if (error) {
          const parsedErr = formatDetailedSupabaseError(error);
          if (!parsedErr.shouldSkip) {
            console.warn('[useScheduleMonitor] Erro PostgREST ao consultar fila agendada:', parsedErr.formatted);
          } else {
            console.debug('[useScheduleMonitor] Oscilação transitória ignorada na consulta de agendamentos:', parsedErr.formatted);
          }
          return;
        }
        if (!dueRows || dueRows.length === 0) return;

        for (const row of dueRows) {
          const { data: claimed } = await supabase
            .from('scheduled_messages')
            .update({
              status: 'sending',
              updated_at: new Date().toISOString()
            })
            .eq('id', row.id)
            .eq('status', 'pending')
            .select(SCHEDULED_MESSAGES_POLL_SELECT)
            .maybeSingle();

          if (!claimed) continue;

          try {
            const store = useChatStore.getState();
            const targetConvId = claimed.conversation_id || claimed.contact_id || '';
            const matchingContact = store.contacts.find(
              (c) =>
                c.id === targetConvId ||
                (c as any).contact_id === claimed.contact_id ||
                (claimed.contact_phone && c.phone?.replace(/\D/g, '') === String(claimed.contact_phone).replace(/\D/g, ''))
            );

            const hasMedia = Boolean(claimed.media_url && claimed.media_type);
            const rawMediaType = hasMedia ? String(claimed.media_type).trim().toLowerCase() : null;
            const normalizedMediaType = (rawMediaType === 'ptt' ? 'audio' : rawMediaType) as 'image' | 'video' | 'audio' | 'document' | null;
            const isVoicePtt = hasMedia && isPttVoiceSchedule({
              mediaType: claimed.media_type,
              mediaName: claimed.media_name,
              mediaUrl: claimed.media_url
            });
            const cleanText = String(claimed.message_text || '').trim();
            const targetInstHint = claimed.instance_name || claimed.instance_id || store.activeChannelFilter || store.connectedInstanceName || '';

            if (matchingContact) {
              if (hasMedia && normalizedMediaType) {
                // Se for nota de voz PTT E também houver texto na mesma linha (ex: item editado),
                // envia o texto antes para que o WhatsApp não descarte o texto (AudioMessage não exibe caption).
                if (isVoicePtt && cleanText.length > 0) {
                  await store.sendHumanMessage(matchingContact.id, cleanText, targetInstHint);
                }
                await store.sendMediaFromUrl(
                  matchingContact.id,
                  claimed.media_url,
                  normalizedMediaType,
                  targetInstHint,
                  isVoicePtt ? '' : cleanText,
                  claimed.media_name || (isVoicePtt ? 'scheduled_ptt_audio.ogg' : 'Anexo agendado'),
                  undefined,
                  isVoicePtt
                );
              } else if (cleanText.length > 0) {
                await store.sendHumanMessage(
                  matchingContact.id,
                  cleanText,
                  targetInstHint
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

              const dispatchNow = new Date().toISOString();

              if (hasMedia && normalizedMediaType) {
                // Caso haja texto junto de nota de voz PTT para contato fora do cache local
                if (isVoicePtt && cleanText.length > 0) {
                  try {
                    await sendTextMessage(tenantId, resolvedInstanceId, claimed.chat_jid, cleanText, '', 12000);
                  } catch {
                    await supabase.from('wa_outgoing_messages').insert([{
                      tenant_id: tenantId,
                      instance_id: resolvedInstanceId,
                      chat_jid: claimed.chat_jid,
                      message_type: 'text',
                      body: cleanText,
                      media_url: null,
                      response_type: 'STANDARD',
                      options: { scheduledMessageId: `${claimed.id}_text` },
                      status: 'pending',
                      priority: 5,
                      attempts: 0,
                      scheduled_at: dispatchNow,
                      created_at: dispatchNow
                    }]);
                  }
                }

                const { error: mediaOutErr } = await supabase
                  .from('wa_outgoing_messages')
                  .insert([{
                    tenant_id: tenantId,
                    instance_id: resolvedInstanceId,
                    chat_jid: claimed.chat_jid,
                    message_type: 'media',
                    body: isVoicePtt ? '' : cleanText,
                    media_url: claimed.media_url,
                    response_type: 'STANDARD',
                    options: {
                      scheduledMessageId: claimed.id,
                      messageType: normalizedMediaType,
                      ...(isVoicePtt ? { ptt: true, mimetype: 'audio/ogg; codecs=opus' } : {}),
                      ...(claimed.media_name ? { fileName: claimed.media_name } : {})
                    },
                    status: 'pending',
                    priority: 5,
                    attempts: 0,
                    scheduled_at: dispatchNow,
                    created_at: dispatchNow
                  }]);
                if (mediaOutErr) throw mediaOutErr;
              } else {
                try {
                  await sendTextMessage(
                    tenantId,
                    resolvedInstanceId,
                    claimed.chat_jid,
                    cleanText,
                    '',
                    12000
                  );
                } catch {
                  const { error: outErr } = await supabase
                    .from('wa_outgoing_messages')
                    .insert([{
                      tenant_id: tenantId,
                      instance_id: resolvedInstanceId,
                      chat_jid: claimed.chat_jid,
                      message_type: 'text',
                      body: cleanText,
                      media_url: null,
                      response_type: 'STANDARD',
                      options: {
                        scheduledMessageId: claimed.id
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
        const parsedErr = formatDetailedSupabaseError(err);
        if (!parsedErr.shouldSkip) {
          console.warn('[useScheduleMonitor] Aviso ao verificar fila de mensagens agendadas:', parsedErr.formatted);
        } else {
          console.debug('[useScheduleMonitor] Retomada pós-oscilação na fila agendada:', parsedErr.formatted);
        }
      } finally {
        isPollingRef.current = false;
        isDispatchingScheduledRef.current = false;
      }
    };

    const timer = setInterval(processDueScheduledMessages, 15000);
    const initialTimeout = setTimeout(processDueScheduledMessages, 2500);
    const handleTrigger = () => {
      processDueScheduledMessages();
    };
    const scheduleResumeCheck = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      if (resumeTimeout) clearTimeout(resumeTimeout);
      resumeTimeout = setTimeout(() => {
        resumeTimeout = null;
        processDueScheduledMessages();
      }, 2500);
    };

    window.addEventListener('scheduled-messages-trigger-check', handleTrigger);
    window.addEventListener('online', scheduleResumeCheck);
    document.addEventListener('visibilitychange', scheduleResumeCheck);
    return () => {
      clearInterval(timer);
      clearTimeout(initialTimeout);
      if (resumeTimeout) clearTimeout(resumeTimeout);
      window.removeEventListener('scheduled-messages-trigger-check', handleTrigger);
      window.removeEventListener('online', scheduleResumeCheck);
      document.removeEventListener('visibilitychange', scheduleResumeCheck);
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
