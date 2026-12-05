const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const ALLOWED_CONVERSATION_COLUMNS = new Set([
  'status',
  'assigned_to',
  'unread_count',
  'snoozed_until',
  'snoozed_at',
  'snoozed_by',
  'priority',
  'ai_paused',
  'ai_paused_manually',
  'is_pinned',
  'is_favorite',
  'updated_at'
]);

/**
 * Filtra apenas colunas reais da tabela `conversations`, descartando flags de UI
 * ou colunas pertencentes à tabela `contacts` (evitando erro HTTP 400 PostgREST).
 */
export function buildConversationsDbUpdatePayload(payload = {}) {
  const dbPayload = {};
  if (!payload || typeof payload !== 'object') return dbPayload;

  for (const [key, value] of Object.entries(payload)) {
    if (ALLOWED_CONVERSATION_COLUMNS.has(key) && value !== undefined) {
      dbPayload[key] = value;
    }
  }

  if ('ai_paused' in payload && !('status' in payload)) {
    dbPayload.status = payload.ai_paused ? 'open' : 'bot';
  }

  return dbPayload;
}

/**
 * Garante um UUID válido de instância para inserções em `messages.instance_id`
 * sem jamais enviar nomes amigáveis (ex: "iPhone") nem "default".
 */
export function resolveValidMessageInstanceUuid({
  cachedUuid = null,
  instId = null,
  contactInstanceId = null
} = {}) {
  for (const candidate of [cachedUuid, instId, contactInstanceId]) {
    if (typeof candidate === 'string' && UUID_REGEX.test(candidate.trim())) {
      return candidate.trim();
    }
  }
  return null;
}

export function shouldEmitSnoozeReopenSystemMessage({ prevStatus = null, payload = {} } = {}) {
  return Boolean(prevStatus === 'snoozed' && payload?.status === 'open');
}

export function resolveSystemMessageConversationId({ knownConvId = null, queriedConvId = null } = {}) {
  return knownConvId || queriedConvId || null;
}

/**
 * Normaliza identificadores de instância válidos (excluindo vazios e 'default')
 * e verifica se um contato possui conversas em mais de uma caixa WhatsApp.
 */
export function areInstanceIdsShared({ knownInstanceIds = [], currentInstanceId = null } = {}) {
  const normalizedCurrent =
    typeof currentInstanceId === 'string' && currentInstanceId.trim() && currentInstanceId.trim() !== 'default'
      ? currentInstanceId.trim()
      : null;

  const distinct = new Set();
  for (const raw of knownInstanceIds || []) {
    if (typeof raw !== 'string') continue;
    const trimmed = raw.trim();
    if (!trimmed || trimmed === 'default') continue;
    distinct.add(trimmed);
  }

  if (normalizedCurrent) {
    distinct.add(normalizedCurrent);
  }
  return distinct.size > 1;
}

/**
 * Decide se a tabela global `contacts` deve receber `bot_status`/`bot_paused_until`.
 * Em contatos compartilhados entre múltiplas caixas, pausar em uma instância NÃO deve
 * contaminar a coluna global; retomar limpa apenas eventuais travas legadas em `contacts`.
 */
export function resolveSharedContactBotStatusSync({
  aiPaused,
  aiPausedUntil = null,
  isSharedAcrossInstances = false,
  prevBotStatus = null,
  prevBotPausedUntil = null
} = {}) {
  if (!isSharedAcrossInstances) {
    return {
      shouldUpdateContact: true,
      botStatusPayload: {
        bot_status: aiPaused && !aiPausedUntil ? 'paused' : 'active',
        bot_paused_until: aiPausedUntil || null
      }
    };
  }

  if (aiPaused) {
    return {
      shouldUpdateContact: false,
      botStatusPayload: null
    };
  }

  const hasLegacyGlobalPause = prevBotStatus === 'paused' || Boolean(prevBotPausedUntil);
  if (!hasLegacyGlobalPause) {
    return {
      shouldUpdateContact: false,
      botStatusPayload: null
    };
  }

  return {
    shouldUpdateContact: true,
    botStatusPayload: {
      bot_status: 'active',
      bot_paused_until: null
    }
  };
}

/**
 * Impede que eventos Realtime genéricos da tabela `contacts` propaguem pausa global
 * (`bot_status='paused'` ou `bot_paused_until`) entre cards irmãos de outras caixas no Zustand.
 */
export function shouldIsolateRealtimeContactBotFields({
  isCompositePayload = false,
  isSharedAcrossInstances = false,
  incomingContact = null
} = {}) {
  if (isCompositePayload || !isSharedAcrossInstances || !incomingContact) {
    return false;
  }
  return Boolean(incomingContact.bot_status === 'paused' || incomingContact.bot_paused_until);
}

/**
 * Mescla uma conversa recém-buscada do Supabase (`conv`) com o card já presente em RAM/`localStorage` (`existing`).
 * Apenas preserva os metadados locais se `existing` pertencer a OUTRA conversa estritamente mais nova
 * (`existing.conv_id !== conv.id && existing.lastMsgTimestamp > ts`).
 * Para a mesma conversa (ou cache com mesmo timestamp), o banco (`conv.status`, `conv.unread_count`, etc.)
 * sempre prevalece — salvo se houver resolução otimista local nos últimos 6s (`recentResolvedAt`).
 */
export function resolveInitialDataMergeFields({
  existing = {},
  dbContact = {},
  conv = {},
  ts = 0,
  recentResolvedAt = 0,
  nowMs = Date.now()
} = {}) {
  const existingConvId = existing?.conv_id || null;
  const incomingConvId = conv?.id || null;
  const existingTs = Number(existing?.lastMsgTimestamp || 0);

  const isDifferentOlderConv = Boolean(
    existingConvId &&
    incomingConvId &&
    existingConvId !== incomingConvId &&
    existingTs > ts
  );

  if (isDifferentOlderConv) {
    return {
      keepExistingMetadata: true,
      unread: Number(existing?.unread || 0),
      lastMsgTimestamp: existingTs,
      conv_status: existing?.conv_status || conv?.status,
      snoozed_until: existing?.snoozed_until ?? null,
      snoozed_at: existing?.snoozed_at ?? null,
      snoozed_by: existing?.snoozed_by ?? null,
      priority: existing?.priority,
      assigned_to: existing?.assigned_to ?? null,
      conv_id: existingConvId,
      is_pinned: Boolean(existing?.is_pinned),
      is_favorite: Boolean(existing?.is_favorite),
      ai_paused: Boolean(existing?.ai_paused || dbContact?.bot_status === 'paused'),
      ai_paused_manually: Boolean(existing?.ai_paused_manually || dbContact?.bot_status === 'paused')
    };
  }

  const isRecentResolveStaleEcho = Boolean(
    recentResolvedAt > 0 &&
    (nowMs - recentResolvedAt) < 6000 &&
    conv?.status !== 'resolved' &&
    conv?.status !== 'closed' &&
    (!ts || ts <= recentResolvedAt + 500)
  );

  const recentRealMsgTs = Number(existing?.lastRealClientMsgAt || 0);
  const preserveRecentUnread = Boolean(
    !isRecentResolveStaleEcho &&
    recentRealMsgTs > 0 &&
    (nowMs - recentRealMsgTs) < 12000 &&
    Number(existing?.unread || 0) > Number(conv?.unread_count || 0) &&
    conv?.status !== 'resolved' &&
    conv?.status !== 'closed'
  );

  const dbPinned = conv?.is_pinned !== undefined ? Boolean(conv.is_pinned) : Boolean(dbContact?.is_pinned);
  const resolvedUnread = isRecentResolveStaleEcho
    ? 0
    : preserveRecentUnread
      ? Number(existing.unread || 0)
      : Number(conv?.unread_count ?? 0);

  return {
    keepExistingMetadata: false,
    unread: resolvedUnread,
    lastMsgTimestamp: ts || existingTs,
    conv_status: isRecentResolveStaleEcho ? 'resolved' : (conv?.status || existing?.conv_status),
    snoozed_until: isRecentResolveStaleEcho ? null : (conv?.snoozed_until ?? null),
    snoozed_at: isRecentResolveStaleEcho ? null : (conv?.snoozed_at ?? null),
    snoozed_by: isRecentResolveStaleEcho ? null : (conv?.snoozed_by ?? null),
    priority: conv?.priority ?? existing?.priority,
    assigned_to: isRecentResolveStaleEcho ? null : (conv?.assigned_to ?? null),
    conv_id: incomingConvId || existingConvId,
    is_pinned: dbPinned,
    is_favorite: Boolean(conv?.is_favorite),
    ai_paused: Boolean(dbContact?.bot_status === 'paused' || conv?.ai_paused),
    ai_paused_manually: Boolean(dbContact?.bot_status === 'paused' || conv?.ai_paused_manually)
  };
}

/**
 * Impede disparo duplo ou clique acidental no botão Resolver/Reabrir logo após a fila auto-avançar para o próximo chat.
 */
export function shouldIgnoreRapidStatusAction({
  inFlight = false,
  cooldownUntil = 0,
  nowMs = Date.now()
} = {}) {
  return Boolean(inFlight || (cooldownUntil > 0 && nowMs < cooldownUntil));
}
