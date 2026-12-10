/**
 * Helpers puros para diagnóstico, filtragem por escopo, planejamento em lotes,
 * atualização otimista local e Undo da ação de "Despausar I.A em Lote".
 */

const DEFAULT_RECENT_HUMAN_RAM_WINDOW_MS = 35 * 60 * 1000;

export function getRealContactIdFromCard(compositeOrRawId) {
  if (!compositeOrRawId || typeof compositeOrRawId !== 'string') return '';
  return compositeOrRawId.includes('_') ? compositeOrRawId.split('_')[0] : compositeOrRawId;
}

function unwrapJoinedContact(contactsRelation) {
  if (!contactsRelation) return null;
  return Array.isArray(contactsRelation) ? contactsRelation[0] || null : contactsRelation;
}

/**
 * Classifica uma linha de `conversations` (+ join `contacts`) segundo o tipo de trava ativa da IA.
 */
export function classifyPausedConversationRow(row, nowMs = Date.now()) {
  if (!row || typeof row !== 'object') {
    return null;
  }

  const contact = unwrapJoinedContact(row.contacts);
  const contactId = row.contact_id || contact?.id || null;
  const convStatus = String(row.status || '').trim().toLowerCase();
  const contactBotStatus = String(contact?.bot_status || '').trim().toLowerCase();
  const botPausedUntil = contact?.bot_paused_until || null;
  const pauseUntilMs = botPausedUntil ? new Date(botPausedUntil).getTime() : NaN;
  const hasBotPausedUntil = Boolean(botPausedUntil && Number.isFinite(pauseUntilMs));
  const isTempExpired = Boolean(hasBotPausedUntil && pauseUntilMs <= nowMs);
  const isTempActive = Boolean(hasBotPausedUntil && pauseUntilMs > nowMs);
  const isBlockedContact = Boolean(contact?.is_blocked);
  const isConvAiPaused = row.ai_paused === true;
  const isContactDefinitive = contactBotStatus === 'paused';
  const hasAssignedAgent = Boolean(row.assigned_to && String(row.assigned_to).trim());

  let pauseCategory = 'none';
  if (!isBlockedContact) {
    if (isContactDefinitive || (isConvAiPaused && !hasBotPausedUntil)) {
      pauseCategory = 'definitive';
    } else if (hasBotPausedUntil && (isConvAiPaused || isTempActive)) {
      pauseCategory = 'temporary';
    } else if (convStatus === 'open') {
      pauseCategory = 'open_human';
    }
  }

  return {
    conversationId: row.id,
    tenantId: row.tenant_id || null,
    instanceId: row.instance_id || null,
    contactId,
    convStatus,
    prevAiPaused: isConvAiPaused,
    prevAiPausedManually: Boolean(row.ai_paused_manually),
    prevBotStatus: contact?.bot_status || 'active',
    prevBotPausedUntil: botPausedUntil,
    prevAssignedTo: row.assigned_to ?? null,
    lastMessageAt: row.last_message_at || null,
    updatedAt: row.updated_at || null,
    contactName: contact?.custom_name || contact?.name || contact?.phone || 'Contato',
    contactPhone: contact?.phone || null,
    contactJid: contact?.whatsapp_jid || null,
    pauseCategory,
    isExpiredTemporary: pauseCategory === 'temporary' && isTempExpired,
    isActiveTemporary: pauseCategory === 'temporary' && isTempActive,
    hasAssignedAgent,
    isBlockedContact
  };
}

/**
 * Filtra itens classificados conforme o escopo escolhido pelo usuário no modal.
 */
export function filterPausedConversationsForBulkResume(
  classifiedRows = [],
  {
    scope = 'all',
    instanceIds = null,
    includeOpenHuman = false,
    includeAssignedConversations = true
  } = {}
) {
  if (!Array.isArray(classifiedRows) || classifiedRows.length === 0) return [];

  const normalizedInstances = Array.isArray(instanceIds)
    ? instanceIds.map((id) => String(id || '').trim()).filter(Boolean)
    : [];
  const instanceSet = normalizedInstances.length > 0 ? new Set(normalizedInstances) : null;

  return classifiedRows.filter((item) => {
    if (!item || item.isBlockedContact || item.pauseCategory === 'none') {
      return false;
    }

    if (instanceSet && !instanceSet.has(String(item.instanceId || '').trim())) {
      return false;
    }

    if (!includeAssignedConversations && item.hasAssignedAgent) {
      return false;
    }

    if (item.pauseCategory === 'open_human') {
      return Boolean(includeOpenHuman);
    }

    if (scope === 'temporary') {
      return item.pauseCategory === 'temporary';
    }

    if (scope === 'definitive') {
      return item.pauseCategory === 'definitive';
    }

    // 'all': ambas pausas explícitas (temporárias + definitivas)
    return item.pauseCategory === 'temporary' || item.pauseCategory === 'definitive';
  });
}

/**
 * Calcula contadores reais por categoria antes de confirmar o lote.
 */
export function summarizePausedConversations(
  classifiedRows = [],
  {
    scope = 'all',
    instanceIds = null,
    includeOpenHuman = false,
    includeAssignedConversations = true
  } = {}
) {
  const normalizedInstances = Array.isArray(instanceIds)
    ? instanceIds.map((id) => String(id || '').trim()).filter(Boolean)
    : [];
  const instanceSet = normalizedInstances.length > 0 ? new Set(normalizedInstances) : null;

  let temporaryCount = 0;
  let expiredTemporaryCount = 0;
  let activeTemporaryCount = 0;
  let definitiveCount = 0;
  let openHumanCount = 0;
  let assignedPausedCount = 0;
  let totalWithBlockIgnored = 0;

  for (const item of classifiedRows || []) {
    if (!item) continue;
    if (instanceSet && !instanceSet.has(String(item.instanceId || '').trim())) continue;
    if (item.isBlockedContact) {
      totalWithBlockIgnored++;
      continue;
    }

    if (item.pauseCategory === 'temporary') {
      temporaryCount++;
      if (item.isExpiredTemporary) expiredTemporaryCount++;
      if (item.isActiveTemporary) activeTemporaryCount++;
      if (item.hasAssignedAgent) assignedPausedCount++;
    } else if (item.pauseCategory === 'definitive') {
      definitiveCount++;
      if (item.hasAssignedAgent) assignedPausedCount++;
    } else if (item.pauseCategory === 'open_human') {
      openHumanCount++;
    }
  }

  const selectedItems = filterPausedConversationsForBulkResume(classifiedRows, {
    scope,
    instanceIds,
    includeOpenHuman,
    includeAssignedConversations
  });

  return {
    temporaryCount,
    expiredTemporaryCount,
    activeTemporaryCount,
    definitiveCount,
    allPausedCount: temporaryCount + definitiveCount,
    openHumanCount,
    assignedPausedCount,
    blockedIgnoredCount: totalWithBlockIgnored,
    selectedCount: selectedItems.length
  };
}

/**
 * Constrói o plano idempotente de atualização no Supabase, mensagens de auditoria/guarda,
 * alvos de limpeza em RAM no Node.js e snapshot de Undo.
 */
export function buildBulkAiResumePlan({
  targetItems = [],
  allPausedRowsInTenant = [],
  tenantId = null,
  operatorName = 'Atendente',
  fallbackInstanceId = null,
  clearAssignedTo = false,
  nowMs = Date.now(),
  recentHumanWindowMs = DEFAULT_RECENT_HUMAN_RAM_WINDOW_MS
} = {}) {
  const nowIso = new Date(nowMs).toISOString();
  const targetConvIds = new Set();
  const conversationIdsToBot = [];
  const conversationIdsKeepStatus = [];
  const keepStatusBuckets = new Map();
  const systemMessages = [];
  const undoItems = [];
  const recentRamConversationIds = [];
  const ramTargets = [];
  const candidateContactIds = new Set();

  // Identifica contatos que ainda manterão alguma pausa em OUTRA caixa/conversa fora deste lote
  for (const item of targetItems || []) {
    if (item?.conversationId) targetConvIds.add(item.conversationId);
  }

  const excludedPausedContactIds = new Set();
  for (const row of allPausedRowsInTenant || []) {
    if (!row || row.isBlockedContact) continue;
    if (row.pauseCategory !== 'temporary' && row.pauseCategory !== 'definitive') continue;
    if (row.contactId && !targetConvIds.has(row.conversationId)) {
      excludedPausedContactIds.add(row.contactId);
    }
  }

  const contactIdsToResetBotStatusSet = new Set();
  const systemText = `▶️ IA Luna Retomada em Lote por ${operatorName}`;

  for (const item of targetItems || []) {
    if (!item?.conversationId) continue;

    const shouldPreserveStatus =
      item.convStatus === 'resolved' ||
      item.convStatus === 'closed' ||
      item.convStatus === 'snoozed';

    if (shouldPreserveStatus) {
      conversationIdsKeepStatus.push(item.conversationId);
      const bucket = keepStatusBuckets.get(item.convStatus) || [];
      bucket.push(item.conversationId);
      keepStatusBuckets.set(item.convStatus, bucket);
    } else {
      conversationIdsToBot.push(item.conversationId);
    }

    if (item.contactId) {
      candidateContactIds.add(item.contactId);
      if (!excludedPausedContactIds.has(item.contactId)) {
        contactIdsToResetBotStatusSet.add(item.contactId);
      }
    }

    const msgInstanceId = item.instanceId || fallbackInstanceId || null;
    if (tenantId) {
      systemMessages.push({
        conversation_id: item.conversationId,
        tenant_id: tenantId,
        instance_id: msgInstanceId,
        direction: 'outgoing',
        sender_type: 'system',
        status: 'sent',
        text_content: systemText,
        timestamp: nowIso,
        raw_payload: { ai_resumed: true, source: 'bulk_ai_resume' }
      });
    }

    const lastMsgMs = item.lastMessageAt ? new Date(item.lastMessageAt).getTime() : 0;
    const isRecentActivity = Number.isFinite(lastMsgMs) && lastMsgMs > 0 && (nowMs - lastMsgMs) <= recentHumanWindowMs;
    const tempUntilMs = item.prevBotPausedUntil ? new Date(item.prevBotPausedUntil).getTime() : 0;
    const hasFutureTempLock = Number.isFinite(tempUntilMs) && tempUntilMs > nowMs;

    if (isRecentActivity || hasFutureTempLock) {
      recentRamConversationIds.push(item.conversationId);
    }

    ramTargets.push({
      conversationId: item.conversationId,
      contactId: item.contactId || null,
      instanceId: item.instanceId || null,
      jid: item.contactJid || null,
      phone: item.contactPhone || null
    });

    undoItems.push({
      conversationId: item.conversationId,
      contactId: item.contactId || null,
      instanceId: item.instanceId || null,
      previousStatus: item.convStatus || 'open',
      previousAiPaused: Boolean(item.prevAiPaused),
      previousAiPausedManually: Boolean(item.prevAiPausedManually),
      previousAssignedTo: item.prevAssignedTo ?? null,
      previousBotStatus: item.prevBotStatus || 'active',
      previousBotPausedUntil: item.prevBotPausedUntil || null
    });
  }

  return {
    nowIso,
    systemText,
    clearAssignedTo: Boolean(clearAssignedTo),
    conversationIdsToBot,
    conversationIdsKeepStatus,
    keepStatusBuckets: Object.fromEntries(keepStatusBuckets),
    contactIdsToResetBotStatus: Array.from(contactIdsToResetBotStatusSet),
    allAffectedContactIds: Array.from(candidateContactIds),
    systemMessages,
    recentRamConversationIds,
    ramTargets,
    undoItems
  };
}

/**
 * Agrupa o snapshot de Undo por combinação idêntica de campos para restaurar em poucos updates em lote.
 */
export function buildConversationsBulkUndoGroups(undoItems = []) {
  const groups = new Map();
  for (const item of undoItems || []) {
    if (!item?.conversationId) continue;
    const payload = {
      status: item.previousStatus || 'open',
      ai_paused: Boolean(item.previousAiPaused),
      ai_paused_manually: Boolean(item.previousAiPausedManually),
      assigned_to: item.previousAssignedTo ?? null
    };
    const key = `${payload.status}|${payload.ai_paused}|${payload.ai_paused_manually}|${payload.assigned_to ?? ''}`;
    let entry = groups.get(key);
    if (!entry) {
      entry = { payload, ids: [] };
      groups.set(key, entry);
    }
    entry.ids.push(item.conversationId);
  }
  return Array.from(groups.values());
}

/**
 * Verifica se um card de contato na sidebar está atualmente bloqueado por pausa da I.A.
 */
export function isLocalContactAiPaused(contact, nowMs = Date.now()) {
  if (!contact || typeof contact !== 'object' || contact.is_blocked) return false;
  if (contact.ai_paused === true || String(contact.bot_status || '').toLowerCase() === 'paused') {
    return true;
  }
  if (contact.bot_paused_until) {
    const untilMs = new Date(contact.bot_paused_until).getTime();
    return Number.isFinite(untilMs) && untilMs > nowMs;
  }
  return false;
}

export function isTemporaryPauseUiExpired(contact, nowMs = Date.now()) {
  if (!contact || !contact.ai_paused || !contact.bot_paused_until) return false;
  const untilMs = new Date(contact.bot_paused_until).getTime();
  return Number.isFinite(untilMs) && untilMs <= nowMs;
}

function indexItemsByConversationAndContact(items = []) {
  const byConvId = new Map();
  const byContactInstance = new Map();
  const byContactFallback = new Map();

  for (const item of items) {
    if (!item) continue;
    if (item.conversationId) byConvId.set(item.conversationId, item);
    if (item.contactId && item.instanceId) {
      byContactInstance.set(`${item.contactId}_${item.instanceId}`, item);
    } else if (item.contactId) {
      byContactFallback.set(item.contactId, item);
    }
  }

  return { byConvId, byContactInstance, byContactFallback };
}

function findMatchedPlanItem(contact, indexes) {
  const realId = getRealContactIdFromCard(contact?.id);
  return (
    (contact?.conv_id && indexes.byConvId.get(contact.conv_id)) ||
    (contact?.instance_id && realId && indexes.byContactInstance.get(`${realId}_${contact.instance_id}`)) ||
    (realId && indexes.byContactFallback.get(realId)) ||
    null
  );
}

/**
 * Atualiza otimisticamente o array `contacts` do Zustand após despausar em lote.
 */
export function applyBulkResumeToLocalContacts(contacts = [], plan, nowMs = Date.now()) {
  if (!Array.isArray(contacts) || !plan || !Array.isArray(plan.undoItems) || plan.undoItems.length === 0) {
    return contacts;
  }

  const indexes = indexItemsByConversationAndContact(plan.undoItems);
  const resetBotContactSet = new Set(plan.contactIdsToResetBotStatus || []);
  const sysTimestamp = new Date(nowMs);

  return contacts.map((c) => {
    const matched = findMatchedPlanItem(c, indexes);
    if (!matched) return c;

    const realId = getRealContactIdFromCard(c.id);
    const shouldPreserveConvStatus =
      matched.previousStatus === 'resolved' ||
      matched.previousStatus === 'closed' ||
      matched.previousStatus === 'snoozed';

    const nextStatus = shouldPreserveConvStatus ? matched.previousStatus : 'bot';
    const nextSysMsg = {
      id: `bulk-resume-${matched.conversationId}-${nowMs}`,
      text: plan.systemText || '▶️ IA Luna Retomada em Lote',
      sender: 'system',
      timestamp: sysTimestamp
    };

    const existingMsgs = Array.isArray(c.messages) ? c.messages : [];
    return {
      ...c,
      ai_paused: false,
      ai_paused_manually: false,
      conv_status: nextStatus,
      assigned_to: plan.clearAssignedTo ? null : c.assigned_to,
      bot_status: resetBotContactSet.has(realId) ? 'active' : c.bot_status,
      bot_paused_until: resetBotContactSet.has(realId) ? null : c.bot_paused_until,
      messages: [...existingMsgs, nextSysMsg]
    };
  });
}

/**
 * Reverte otimisticamente o array `contacts` do Zustand quando o usuário clica em "Desfazer".
 */
export function applyBulkUndoToLocalContacts(contacts = [], undoItems = [], nowMs = Date.now()) {
  if (!Array.isArray(contacts) || !Array.isArray(undoItems) || undoItems.length === 0) {
    return contacts;
  }

  const indexes = indexItemsByConversationAndContact(undoItems);
  const undoTimestamp = new Date(nowMs);

  return contacts.map((c) => {
    const matched = findMatchedPlanItem(c, indexes);
    if (!matched) return c;

    const existingMsgs = Array.isArray(c.messages) ? c.messages : [];
    const undoMsg = {
      id: `bulk-undo-ai-${matched.conversationId}-${nowMs}`,
      text: '🔄 Retomada em lote da I.A desfeita. Pausa anterior restaurada.',
      sender: 'system',
      timestamp: undoTimestamp
    };

    return {
      ...c,
      conv_status: matched.previousStatus,
      ai_paused: matched.previousAiPaused,
      ai_paused_manually: matched.previousAiPausedManually,
      assigned_to: matched.previousAssignedTo,
      bot_status: matched.previousBotStatus,
      bot_paused_until: matched.previousBotPausedUntil,
      messages: [...existingMsgs, undoMsg]
    };
  });
}
