import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildConversationsDbUpdatePayload,
  resolveValidMessageInstanceUuid,
  shouldEmitSnoozeReopenSystemMessage,
  resolveSystemMessageConversationId,
  areInstanceIdsShared,
  resolveSharedContactBotStatusSync,
  shouldIsolateRealtimeContactBotFields,
  resolveInitialDataMergeFields,
  shouldIgnoreRapidStatusAction,
  resolveRealtimeMessageInitialConvStatus,
  reconcileStaleLocalOpenTickets
} from './conversationFieldUpdate.mjs';

test('buildConversationsDbUpdatePayload strips non-schema flags and maps ai_paused status', () => {
  const dbPause = buildConversationsDbUpdatePayload({
    ai_paused: true,
    ai_paused_manually: true,
    ai_paused_until: '2026-11-22T01:00:00Z',
    bot_paused_until: '2026-11-22T01:00:00Z',
    snoozed_by_system: true
  });

  assert.deepEqual(dbPause, {
    ai_paused: true,
    ai_paused_manually: true,
    status: 'open'
  });

  const dbAssign = buildConversationsDbUpdatePayload({
    assigned_to: 'agent-123'
  });
  assert.deepEqual(dbAssign, { assigned_to: 'agent-123' });
});

test('resolveValidMessageInstanceUuid never passes display names or "default" as UUID', () => {
  const uuidA = 'bbf0e8d4-d9e5-4eb9-934a-dd76f09e29aa';
  assert.equal(resolveValidMessageInstanceUuid({ instId: 'iPhone', contactInstanceId: uuidA }), uuidA);
  assert.equal(resolveValidMessageInstanceUuid({ instId: 'default', contactInstanceId: 'iPhone' }), null);
  assert.equal(resolveValidMessageInstanceUuid({ cachedUuid: uuidA, instId: 'iPhone' }), uuidA);
});

test('shouldEmitSnoozeReopenSystemMessage checks pre-optimistic prevStatus reliably', () => {
  assert.equal(shouldEmitSnoozeReopenSystemMessage({ prevStatus: 'snoozed', payload: { status: 'open' } }), true);
  assert.equal(shouldEmitSnoozeReopenSystemMessage({ prevStatus: 'open', payload: { status: 'open' } }), false);
});

test('resolveSystemMessageConversationId uses knownConvId cleanly when DB lookup was skipped', () => {
  const cid = '3e2b301d-7557-4765-9220-40be61788e82';
  assert.equal(resolveSystemMessageConversationId({ knownConvId: cid, queriedConvId: null }), cid);
  assert.equal(resolveSystemMessageConversationId({ knownConvId: null, queriedConvId: cid }), cid);
  assert.equal(resolveSystemMessageConversationId({ knownConvId: null, queriedConvId: null }), null);
});

test('areInstanceIdsShared detects sibling instances while ignoring default and duplicates', () => {
  const instA = 'f695a096-cb11-48aa-b603-27f0d41ae97d';
  const instB = '5c78d358-d449-41c4-b396-a04ab20a39e4';

  assert.equal(areInstanceIdsShared({ knownInstanceIds: [instA, 'default', null, instA], currentInstanceId: instA }), false);
  assert.equal(areInstanceIdsShared({ knownInstanceIds: [instA, instB], currentInstanceId: instA }), true);
  assert.equal(areInstanceIdsShared({ knownInstanceIds: [instB], currentInstanceId: instA }), true);
  assert.equal(areInstanceIdsShared({ knownInstanceIds: [], currentInstanceId: instA }), false);
});

test('resolveSharedContactBotStatusSync isolates multi-inbox contacts from global pauses and clears stale legacy locks on resume', () => {
  const futureIso = '2026-11-30T22:00:00.000Z';

  // Single-instance keeps standard contacts sync
  assert.deepEqual(
    resolveSharedContactBotStatusSync({
      aiPaused: true,
      aiPausedUntil: futureIso,
      isSharedAcrossInstances: false
    }),
    {
      shouldUpdateContact: true,
      botStatusPayload: { bot_status: 'active', bot_paused_until: futureIso }
    }
  );
  assert.deepEqual(
    resolveSharedContactBotStatusSync({
      aiPaused: true,
      aiPausedUntil: null,
      isSharedAcrossInstances: false
    }),
    {
      shouldUpdateContact: true,
      botStatusPayload: { bot_status: 'paused', bot_paused_until: null }
    }
  );

  // Shared multi-inbox contact must NEVER contaminate sibling instances via contacts table
  assert.deepEqual(
    resolveSharedContactBotStatusSync({
      aiPaused: true,
      aiPausedUntil: futureIso,
      isSharedAcrossInstances: true
    }),
    { shouldUpdateContact: false, botStatusPayload: null }
  );
  assert.deepEqual(
    resolveSharedContactBotStatusSync({
      aiPaused: true,
      aiPausedUntil: null,
      isSharedAcrossInstances: true
    }),
    { shouldUpdateContact: false, botStatusPayload: null }
  );

  // Resume without legacy lock skips extra contact write
  assert.deepEqual(
    resolveSharedContactBotStatusSync({
      aiPaused: false,
      aiPausedUntil: null,
      isSharedAcrossInstances: true,
      prevBotStatus: 'active',
      prevBotPausedUntil: null
    }),
    { shouldUpdateContact: false, botStatusPayload: null }
  );

  // Resume with stale legacy lock clears contacts row safely
  assert.deepEqual(
    resolveSharedContactBotStatusSync({
      aiPaused: false,
      aiPausedUntil: null,
      isSharedAcrossInstances: true,
      prevBotStatus: 'paused',
      prevBotPausedUntil: null
    }),
    {
      shouldUpdateContact: true,
      botStatusPayload: { bot_status: 'active', bot_paused_until: null }
    }
  );
});

test('shouldIsolateRealtimeContactBotFields prevents generic contacts Realtime updates from bleeding pauses across shared sibling cards', () => {
  assert.equal(
    shouldIsolateRealtimeContactBotFields({
      isCompositePayload: false,
      isSharedAcrossInstances: true,
      incomingContact: { bot_status: 'paused', bot_paused_until: null }
    }),
    true
  );
  assert.equal(
    shouldIsolateRealtimeContactBotFields({
      isCompositePayload: false,
      isSharedAcrossInstances: true,
      incomingContact: { bot_status: 'active', bot_paused_until: '2026-11-30T22:00:00.000Z' }
    }),
    true
  );
  assert.equal(
    shouldIsolateRealtimeContactBotFields({
      isCompositePayload: false,
      isSharedAcrossInstances: false,
      incomingContact: { bot_status: 'paused', bot_paused_until: null }
    }),
    false
  );
  assert.equal(
    shouldIsolateRealtimeContactBotFields({
      isCompositePayload: true,
      isSharedAcrossInstances: true,
      incomingContact: { bot_status: 'paused', bot_paused_until: null }
    }),
    false
  );
});

test('resolveInitialDataMergeFields overwrites stale cached open/unread status with fresh DB resolved row when same conv or equal timestamp', () => {
  const ts = new Date('2026-12-04T21:14:53Z').getTime();
  const staleCachedEwerton = {
    id: 'ab67488e_5c78',
    conv_id: 'a378d9ef-8ee8-496d-9137-b6776ea8c3e6',
    conv_status: 'open',
    unread: 1,
    lastMsgTimestamp: ts,
    is_pinned: false,
    is_favorite: false,
    assigned_to: 'ronaldo',
    ai_paused: false,
    ai_paused_manually: false
  };
  const freshDbConv = {
    id: 'a378d9ef-8ee8-496d-9137-b6776ea8c3e6',
    status: 'resolved',
    unread_count: 0,
    is_pinned: false,
    is_favorite: false,
    snoozed_until: null,
    snoozed_at: null,
    snoozed_by: null,
    priority: 'medium',
    assigned_to: null,
    ai_paused: true,
    ai_paused_manually: true
  };

  const merged = resolveInitialDataMergeFields({
    existing: staleCachedEwerton,
    dbContact: { bot_status: 'active' },
    conv: freshDbConv,
    ts,
    recentResolvedAt: 0,
    nowMs: Date.now()
  });

  assert.equal(merged.keepExistingMetadata, false);
  assert.equal(merged.conv_status, 'resolved');
  assert.equal(merged.unread, 0);
  assert.equal(merged.assigned_to, null);
});

test('resolveInitialDataMergeFields keeps strictly newer different conversation and protects <6s local optimistic resolve echo', () => {
  const newerTs = new Date('2026-12-04T22:00:00Z').getTime();
  const olderTs = new Date('2026-12-04T20:00:00Z').getTime();

  const keptNewer = resolveInitialDataMergeFields({
    existing: {
      conv_id: 'conv-newer',
      conv_status: 'open',
      unread: 2,
      lastMsgTimestamp: newerTs,
      ai_paused: false,
      ai_paused_manually: false
    },
    dbContact: { bot_status: 'active' },
    conv: {
      id: 'conv-older',
      status: 'resolved',
      unread_count: 0
    },
    ts: olderTs
  });

  assert.equal(keptNewer.keepExistingMetadata, true);
  assert.equal(keptNewer.conv_id, 'conv-newer');
  assert.equal(keptNewer.conv_status, 'open');
  assert.equal(keptNewer.unread, 2);

  const nowMs = Date.now();
  const protectedOptimistic = resolveInitialDataMergeFields({
    existing: {
      conv_id: 'conv-flavia',
      conv_status: 'resolved',
      unread: 0,
      lastMsgTimestamp: olderTs
    },
    dbContact: { bot_status: 'active' },
    conv: {
      id: 'conv-flavia',
      status: 'open',
      unread_count: 1
    },
    ts: olderTs,
    recentResolvedAt: nowMs - 2000,
    nowMs
  });

  assert.equal(protectedOptimistic.conv_status, 'resolved');
  assert.equal(protectedOptimistic.unread, 0);
});

test('shouldIgnoreRapidStatusAction blocks duplicate resolve/reopen clicks during flight or auto-advance cooldown', () => {
  const now = 1_796_438_500_000;
  assert.equal(shouldIgnoreRapidStatusAction({ inFlight: true, cooldownUntil: 0, nowMs: now }), true);
  assert.equal(shouldIgnoreRapidStatusAction({ inFlight: false, cooldownUntil: now + 500, nowMs: now }), true);
  assert.equal(shouldIgnoreRapidStatusAction({ inFlight: false, cooldownUntil: now - 10, nowMs: now }), false);
});

test('resolveRealtimeMessageInitialConvStatus prevents PDV automation/system/historical messages from creating phantom open tickets on other computers', () => {
  // Reprodução exata do caso Burguer Plus (Leandro Nascimento 21:09 e 5511959593856 21:16):
  // Contato fora do lote inicial de 300 recebe "⭐ *Segue seu pedido* ⭐" (sender_type='automation') com conversa 'resolved' no banco.
  assert.equal(
    resolveRealtimeMessageInitialConvStatus({
      dbConvStatus: 'resolved',
      dbConvAiPaused: false,
      contactBotStatus: 'active',
      senderType: 'automation',
      direction: 'outbound',
      fromMe: true,
      isHistorical: false
    }),
    'resolved'
  );

  // Mesmo se contact.bot_status legado estiver 'paused', automação em conversa resolvida NÃO pode virar ticket 'open'
  assert.equal(
    resolveRealtimeMessageInitialConvStatus({
      dbConvStatus: 'resolved',
      dbConvAiPaused: true,
      contactBotStatus: 'paused',
      senderType: 'automation',
      direction: 'outbound',
      fromMe: true,
      isHistorical: false
    }),
    'resolved'
  );

  // Sem dbConvStatus carregado, automação/sistema/histórico nunca inventa ticket 'bot'/'open'
  assert.equal(
    resolveRealtimeMessageInitialConvStatus({
      dbConvStatus: null,
      senderType: 'automation',
      direction: 'outbound',
      fromMe: true,
      isHistorical: false
    }),
    'resolved'
  );
  assert.equal(
    resolveRealtimeMessageInitialConvStatus({
      dbConvStatus: 'resolved',
      senderType: 'system',
      direction: 'outgoing',
      fromMe: true,
      isHistorical: false
    }),
    'resolved'
  );
  assert.equal(
    resolveRealtimeMessageInitialConvStatus({
      dbConvStatus: null,
      senderType: 'client',
      direction: 'inbound',
      fromMe: false,
      isHistorical: true
    }),
    'resolved'
  );

  // Se a conversa JÁ estiver aberta ('bot' ou 'open') no banco e chegar uma automação, preserva o status aberto real
  assert.equal(
    resolveRealtimeMessageInitialConvStatus({
      dbConvStatus: 'bot',
      senderType: 'automation',
      direction: 'outbound',
      fromMe: true,
      isHistorical: false
    }),
    'bot'
  );
});

test('resolveRealtimeMessageInitialConvStatus promotes live client inbound and live human operator outbound accurately', () => {
  // Cliente real manda mensagem ao vivo (mesmo se messages INSERT chegar milissegundos antes do UPDATE de conversations)
  assert.equal(
    resolveRealtimeMessageInitialConvStatus({
      dbConvStatus: 'resolved',
      dbConvAiPaused: false,
      contactBotStatus: 'active',
      senderType: 'client',
      direction: 'inbound',
      fromMe: false,
      isHistorical: false
    }),
    'bot'
  );
  assert.equal(
    resolveRealtimeMessageInitialConvStatus({
      dbConvStatus: 'resolved',
      dbConvAiPaused: true,
      contactBotStatus: 'active',
      senderType: 'client',
      direction: 'inbound',
      fromMe: false,
      isHistorical: false
    }),
    'open'
  );

  // Operador humano envia mensagem ao vivo
  assert.equal(
    resolveRealtimeMessageInitialConvStatus({
      dbConvStatus: 'resolved',
      dbConvAiPaused: false,
      contactBotStatus: 'active',
      senderType: 'human',
      direction: 'outbound',
      fromMe: true,
      isHistorical: false
    }),
    'open'
  );
});

test('reconcileStaleLocalOpenTickets self-heals phantom open tickets absent from authoritative tenant open set while keeping real open tickets', () => {
  const nowMs = 1_797_640_000_000;
  const crisConvId = '204a6eb1-6484-45bf-b926-de852a9c157c';
  const leandroConvId = '4b29a78c-6932-46a6-8eb7-37c6f6b1d20e';
  const phoneConvId = '339c0530-1c16-4dd7-9ffe-91f4faccd5a1';
  const justArrivedConvId = '99999999-1111-4444-8888-aaaaaaaaaaaa';

  const contacts = [
    {
      id: '6039174e_bbf0',
      conv_id: crisConvId,
      conv_status: 'bot',
      unread: 1
    },
    {
      id: '4a7f5c3f_bbf0',
      conv_id: leandroConvId,
      conv_status: 'bot',
      unread: 0
    },
    {
      id: 'b6b0ba71_bbf0',
      conv_id: phoneConvId,
      conv_status: 'open',
      unread: 0
    },
    {
      id: '11111111_bbf0',
      conv_id: justArrivedConvId,
      conv_status: 'bot',
      unread: 1,
      lastRealClientMsgAt: nowMs - 2000 // chegou há 2s via Realtime (protegido contra corrida)
    }
  ];

  const reconciled = reconcileStaleLocalOpenTickets({
    contacts,
    authoritativeOpenConvIds: new Set([crisConvId]),
    isAuthoritativeComplete: true,
    nowMs
  });

  assert.equal(reconciled[0].conv_status, 'bot');
  assert.equal(reconciled[1].conv_status, 'resolved');
  assert.equal(reconciled[2].conv_status, 'resolved');
  assert.equal(reconciled[3].conv_status, 'bot');
});
