import test from 'node:test';
import assert from 'node:assert/strict';

import {
  extractSameDayOrdersFromMessages,
  buildSameDayOrderContextPromptSection,
  preserveLeadingStoreContextInHistory
} from '../src/automation-worker/same-day-order-context.js';

import {
  classifyIncomingRealtimeSoundEvent,
  normalizePersonalSoundProfile
} from '../../src/utils/personalSoundEvents.js';

test('Request 2 — extractSameDayOrdersFromMessages & buildSameDayOrderContextPromptSection preserve Bruno Godinho Order #14440 even after ticket is marked Resolvido', () => {
  // Simula exatamente o histórico real de hoje (19/12/2026 12:41 - 12:43 BRT) do cliente Bruno Godinho
  const nowRef = new Date('2026-12-19T15:43:00.000Z'); // 12:43 BRT

  const todayMessages = [
    {
      id: 'msg-1',
      sender_type: 'automation',
      direction: 'outbound',
      timestamp: '2026-12-19T15:41:10.000Z',
      text_content: [
        '⭐Segue seu pedido⭐',
        '--------------------------------------------------',
        'Pedido N°: 14440',
        'Nome: Bruno Godinho',
        'End: R. Das Camélias, 190',
        'Bairro: Parque Assuncao',
        'Cidade: Taboão Da Serra - SP',
        '--------------------------------------------------',
        '1    Feijoada Media             R$ 78,00',
        '--------------------------------------------------',
        '*Subtotal: R$ 78,00',
        '*Taxa de entrega: R$ 5,00',
        '*Total: R$ 83,00',
        '*Pagamento: Cartão - Debito R$ 83,00',
        '--------------------------------------------------',
        '📌Estamos preparando seu pedido ',
        'Pedido recebido pelo sistema',
        '-DataDivas'
      ].join('\r\n')
    },
    {
      id: 'msg-2',
      sender_type: 'bot',
      direction: 'outbound',
      timestamp: '2026-12-19T15:42:02.000Z',
      text_content: 'Se precisar de qualquer coisa ou tiver alguma dúvida sobre o seu pedido, é só me chamar por aqui, Bruno!'
    },
    {
      id: 'msg-3',
      sender_type: 'client',
      direction: 'inbound',
      timestamp: '2026-12-19T15:42:15.000Z',
      text_content: 'Obrigado'
    },
    {
      id: 'msg-4-resolved',
      sender_type: 'system',
      direction: 'outbound',
      timestamp: '2026-12-19T15:42:22.000Z',
      text_content: '✅ Resolvido por Ronaldo Clemente dia 19/12/2026, 12:42:22'
    },
    {
      id: 'msg-5-question',
      sender_type: 'client',
      direction: 'inbound',
      timestamp: '2026-12-19T15:42:48.000Z',
      text_content: 'A média serve bem duas pessoas?'
    }
  ];

  const orders = extractSameDayOrdersFromMessages(todayMessages, { now: nowRef });
  assert.equal(orders.length, 1);
  assert.equal(orders[0].orderNumber, '14440');
  assert.equal(orders[0].fulfillment, 'delivery');
  assert.equal(orders[0].statusLabel, 'EM PREPARO');
  assert.match(orders[0].itemsSummary, /1x Feijoada Media/i);
  assert.equal(orders[0].totalFormatted, 'R$ 83,00');
  assert.match(orders[0].payment, /Debito/i);

  const promptBlock = buildSameDayOrderContextPromptSection(todayMessages, { now: nowRef });
  assert.match(promptBlock, /PEDIDO\(S\) DO CLIENTE JÁ REALIZADO\(S\) HOJE/i);
  assert.match(promptBlock, /14440/);
  assert.match(promptBlock, /Feijoada Media/i);
  assert.match(promptBlock, /EM PREPARO/i);
  assert.match(promptBlock, /NUNCA aja como se o cliente ainda não tivesse feito pedido/i);
});

test('Request 2b — extractSameDayOrdersFromMessages updates status to SAIU PARA ENTREGA when delivery dispatch message arrives later today', () => {
  const nowRef = new Date('2026-12-19T16:20:00.000Z');
  const msgs = [
    {
      id: 'm1',
      sender_type: 'automation',
      timestamp: '2026-12-19T15:41:10.000Z',
      text_content: '⭐Segue seu pedido⭐\n*Pedido N°*: 14440\n1    Feijoada Media             R$ 78,00\n*Total: R$ 83,00\n📌Estamos preparando seu pedido'
    },
    {
      id: 'm2',
      sender_type: 'automation',
      timestamp: '2026-12-19T16:10:00.000Z',
      text_content: '🛵 SEU PEDIDO ESTÁ A CAMINHO! 🛵\nPedido N°: 14440\nEnd: R. Das Camélias, 190'
    }
  ];

  const orders = extractSameDayOrdersFromMessages(msgs, { now: nowRef });
  assert.equal(orders.length, 1);
  assert.equal(orders[0].statusLabel, 'SAIU PARA ENTREGA');
});

test('Request 2c — preserveLeadingStoreContextInHistory keeps leading automation order coupon valid for Gemini alternating user/model roles', () => {
  const rawHistory = [
    { role: 'model', parts: [{ text: '⭐Segue seu pedido⭐ Pedido N°: 14440 — 1x Feijoada Media R$ 78,00' }] },
    { role: 'user', parts: [{ text: 'A média serve bem duas pessoas?' }] }
  ];

  const sanitized = preserveLeadingStoreContextInHistory(rawHistory);
  // Gemini contract: must start with 'user' and strictly alternate roles WITHOUT losing the leading automation message!
  assert.equal(sanitized[0].role, 'user');
  assert.equal(sanitized[1].role, 'model');
  assert.match(sanitized[1].parts[0].text, /14440/);
  assert.equal(sanitized[2].role, 'user');
  assert.equal(sanitized[2].parts[0].text, 'A média serve bem duas pessoas?');
});

test('Request 1 — classifyIncomingRealtimeSoundEvent distinguishes new client arrival, active chat reply, urgent human attention, and new order coupon', () => {
  // 1. Cliente novo / conversa estava resolvida -> new_client_arrival
  assert.equal(
    classifyIncomingRealtimeSoundEvent({
      isClient: true,
      senderType: 'client',
      textContent: 'Boa tarde, queria fazer um pedido',
      wasAbsentLocally: false,
      prevConvStatus: 'resolved',
      hadActiveClientMsgToday: false,
      isAssignedToMe: false,
      isMention: false,
      isAiPaused: false
    }),
    'new_client_arrival'
  );

  // 2. Contato inédito que não estava na memória local -> new_client_arrival
  assert.equal(
    classifyIncomingRealtimeSoundEvent({
      isClient: true,
      senderType: 'client',
      textContent: 'Oi',
      wasAbsentLocally: true,
      prevConvStatus: null,
      hadActiveClientMsgToday: false,
      isAssignedToMe: false,
      isMention: false,
      isAiPaused: false
    }),
    'new_client_arrival'
  );

  // 3. Cliente que JÁ está em atendimento aberto hoje -> active_chat_reply
  assert.equal(
    classifyIncomingRealtimeSoundEvent({
      isClient: true,
      senderType: 'client',
      textContent: 'Pode ser Coca Zero',
      wasAbsentLocally: false,
      prevConvStatus: 'bot',
      hadActiveClientMsgToday: true,
      isAssignedToMe: false,
      isMention: false,
      isAiPaused: false
    }),
    'active_chat_reply'
  );

  // 4. Conversa atribuída ao operador logado ou com IA pausada aguardando humano -> human_attention_urgent
  assert.equal(
    classifyIncomingRealtimeSoundEvent({
      isClient: true,
      senderType: 'client',
      textContent: 'Tem alguém aí?',
      wasAbsentLocally: false,
      prevConvStatus: 'open',
      hadActiveClientMsgToday: true,
      isAssignedToMe: true,
      isMention: false,
      isAiPaused: true
    }),
    'human_attention_urgent'
  );

  // 5. Cupom automático de novo pedido confirmado -> new_order_confirmed
  assert.equal(
    classifyIncomingRealtimeSoundEvent({
      isClient: false,
      senderType: 'automation',
      textContent: '⭐Segue seu pedido⭐\nPedido N°: 14440',
      wasAbsentLocally: false,
      prevConvStatus: 'bot',
      hadActiveClientMsgToday: true,
      isAssignedToMe: false,
      isMention: false,
      isAiPaused: false
    }),
    'new_order_confirmed'
  );

  // 6. Normalização de perfil sonoro pessoal com ganho extra (Turbo 2.5x)
  const prof = normalizePersonalSoundProfile({
    master_sound_enabled: true,
    volume_boost_mode: 'turbo'
  });
  assert.equal(prof.master_sound_enabled, true);
  assert.equal(prof.volume_gain, 2.5);
  assert.equal(prof.event_sounds.new_client_arrival.sound_id, 'arrival_chime');
  assert.equal(prof.event_sounds.active_chat_reply.sound_id, 'active_double_pop');
  assert.equal(prof.event_sounds.human_attention_urgent.sound_id, 'urgent_beacon');
  assert.equal(prof.event_sounds.new_order_confirmed.sound_id, 'cashier_register');
});
