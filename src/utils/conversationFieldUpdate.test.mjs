import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildConversationsDbUpdatePayload,
  resolveValidMessageInstanceUuid,
  shouldEmitSnoozeReopenSystemMessage,
  resolveSystemMessageConversationId,
  areInstanceIdsShared,
  resolveSharedContactBotStatusSync,
  shouldIsolateRealtimeContactBotFields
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
