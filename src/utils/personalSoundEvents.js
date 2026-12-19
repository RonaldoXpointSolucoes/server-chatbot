/**
 * Classificador de Eventos Sonoros & Perfil Acústico Pessoal por Usuário (`personalSoundEvents.js`)
 *
 * Permite que cada usuário logado configure individualmente:
 * - Ativação/desativação rápida do sinal sonoro apenas no seu login;
 * - Nível de volume com ganho extra (Suave 0.5x, Normal 1.0x, Alto 1.75x, Turbo / Extra Alto 2.5x);
 * - Sons acústicos distintos por tipo de evento de negócio para identificação imediata mesmo trabalhando
 *   em outras janelas/telas do computador:
 *   1. `new_client_arrival`     -> Novo cliente / novo atendimento aberto na fila
 *   2. `active_chat_reply`      -> Mensagem de cliente que JÁ está em atendimento ativo
 *   3. `human_attention_urgent` -> Ticket atribuído a você, menção @você ou IA pausada pedindo humano
 *   4. `new_order_confirmed`    -> Novo pedido recebido / cupom confirmado ("⭐ Segue seu pedido ⭐")
 */

export const VOLUME_BOOST_PRESETS = {
  soft: { id: 'soft', label: 'Suave (50%)', shortLabel: '50%', gain: 0.5 },
  normal: { id: 'normal', label: 'Normal (100%)', shortLabel: '100%', gain: 1.0 },
  loud: { id: 'loud', label: 'Alto (+75% Ganho)', shortLabel: 'Alto +75%', gain: 1.75 },
  turbo: { id: 'turbo', label: 'Turbo / Extra Alto (+150%)', shortLabel: 'Turbo +150%', gain: 2.5 }
};

export const DEFAULT_PERSONAL_SOUND_PROFILE = {
  version: 2,
  master_sound_enabled: true,
  volume_boost_mode: 'loud',
  volume_gain: 1.75,
  only_when_unfocused_or_other_chat: false,
  event_sounds: {
    new_client_arrival: {
      enabled: true,
      sound_id: 'arrival_chime',
      label: 'Novo Cliente / Novo Atendimento',
      description: 'Toca quando entra um cliente novo ou inicia um novo ticket do dia'
    },
    active_chat_reply: {
      enabled: true,
      sound_id: 'active_double_pop',
      label: 'Cliente Já em Atendimento',
      description: 'Toque curto e distinto para respostas de conversas já abertas'
    },
    human_attention_urgent: {
      enabled: true,
      sound_id: 'urgent_beacon',
      label: 'Atenção Humana / Meus Tickets',
      description: 'Alerta prioritário para tickets atribuídos a você, @menções ou pausa da IA'
    },
    new_order_confirmed: {
      enabled: true,
      sound_id: 'cashier_register',
      label: 'Novo Pedido Confirmado',
      description: 'Acorde de venda quando entra um novo pedido confirmado no sistema'
    }
  }
};

export function normalizePersonalSoundProfile(raw = null) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const mode = VOLUME_BOOST_PRESETS[src.volume_boost_mode] ? src.volume_boost_mode : DEFAULT_PERSONAL_SOUND_PROFILE.volume_boost_mode;
  const presetGain = VOLUME_BOOST_PRESETS[mode].gain;
  const explicitGain = Number(src.volume_gain);
  const resolvedGain =
    src.volume_boost_mode && VOLUME_BOOST_PRESETS[src.volume_boost_mode] && (!Number.isFinite(explicitGain) || explicitGain === DEFAULT_PERSONAL_SOUND_PROFILE.volume_gain && mode !== 'loud')
      ? presetGain
      : (Number.isFinite(explicitGain) && explicitGain >= 0.1 && explicitGain <= 3.0 ? explicitGain : presetGain);

  const rawEvents = src.event_sounds && typeof src.event_sounds === 'object' ? src.event_sounds : {};

  const buildEvent = (key) => {
    const def = DEFAULT_PERSONAL_SOUND_PROFILE.event_sounds[key];
    const cur = rawEvents[key] && typeof rawEvents[key] === 'object' ? rawEvents[key] : {};
    return {
      enabled: cur.enabled !== undefined ? Boolean(cur.enabled) : def.enabled,
      sound_id: typeof cur.sound_id === 'string' && cur.sound_id.trim() ? cur.sound_id.trim() : def.sound_id,
      label: def.label,
      description: def.description
    };
  };

  return {
    version: 2,
    master_sound_enabled: src.master_sound_enabled !== undefined ? Boolean(src.master_sound_enabled) : true,
    volume_boost_mode: mode,
    volume_gain: resolvedGain,
    only_when_unfocused_or_other_chat: Boolean(src.only_when_unfocused_or_other_chat),
    event_sounds: {
      new_client_arrival: buildEvent('new_client_arrival'),
      active_chat_reply: buildEvent('active_chat_reply'),
      human_attention_urgent: buildEvent('human_attention_urgent'),
      new_order_confirmed: buildEvent('new_order_confirmed')
    }
  };
}

/**
 * Classifica deterministicamente qual evento sonoro deve ser acionado ao chegar uma mensagem em tempo real.
 * Retorna `'new_client_arrival' | 'active_chat_reply' | 'human_attention_urgent' | 'new_order_confirmed' | null`.
 */
export function classifyIncomingRealtimeSoundEvent({
  isClient = false,
  senderType = '',
  textContent = '',
  wasAbsentLocally = false,
  prevConvStatus = null,
  hadActiveClientMsgToday = false,
  isAssignedToMe = false,
  isMention = false,
  isAiPaused = false
} = {}) {
  const txt = String(textContent || '');
  const normSender = String(senderType || '').toLowerCase();

  // 1. Cupom automático de novo pedido confirmado ("⭐ Segue seu pedido ⭐")
  if (!isClient && normSender === 'automation' && /Segue\s+seu\s+pedido/i.test(txt)) {
    return 'new_order_confirmed';
  }

  if (!isClient) {
    return null;
  }

  // 2. Prioridade máxima: menção, ticket atribuído ao próprio usuário ou conversa com IA pausada aguardando humano
  if (isMention || isAssignedToMe || isAiPaused) {
    return 'human_attention_urgent';
  }

  // 3. Novo cliente / novo atendimento iniciado (contato inédito localmente, conversa estava resolvida/fechada/adiada ou sem interação hoje)
  const normStatus = String(prevConvStatus || '').toLowerCase();
  const wasInactiveTicket =
    wasAbsentLocally ||
    !normStatus ||
    normStatus === 'resolved' ||
    normStatus === 'closed' ||
    normStatus === 'snoozed' ||
    !hadActiveClientMsgToday;

  if (wasInactiveTicket) {
    return 'new_client_arrival';
  }

  // 4. Cliente que já está em atendimento ativo enviando nova mensagem
  return 'active_chat_reply';
}
