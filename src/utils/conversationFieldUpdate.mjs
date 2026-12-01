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
