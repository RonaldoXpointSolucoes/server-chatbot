import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyPausedConversationRow,
  summarizePausedConversations,
  filterPausedConversationsForBulkResume,
  buildBulkAiResumePlan,
  applyBulkResumeToLocalContacts,
  applyBulkUndoToLocalContacts,
  buildConversationsBulkUndoGroups,
  isLocalContactAiPaused,
  isTemporaryPauseUiExpired
} from './bulkAiResume.mjs';

const NOW_MS = Date.UTC(2026, 11, 10, 19, 30, 0);
const TENANT_ID = '11111111-1111-4111-8111-111111111111';
const INST_COMERCIAL = 'aaaa1111-1111-4111-8111-111111111111';
const INST_SUPORTE = 'bbbb2222-2222-4222-8222-222222222222';

function makeRow(overrides = {}) {
  return {
    id: 'conv-1',
    tenant_id: TENANT_ID,
    instance_id: INST_COMERCIAL,
    contact_id: 'contact-1',
    status: 'open',
    ai_paused: true,
    ai_paused_manually: true,
    assigned_to: null,
    last_message_at: new Date(NOW_MS - 10 * 60000).toISOString(),
    updated_at: new Date(NOW_MS - 10 * 60000).toISOString(),
    contacts: {
      id: 'contact-1',
      bot_status: 'active',
      bot_paused_until: new Date(NOW_MS + 20 * 60000).toISOString(),
      is_blocked: false
    },
    ...overrides
  };
}

test('classifyPausedConversationRow differentiates active temporary, expired temporary, definitive, open_human, and skips blocked contacts', () => {
  const tempActive = classifyPausedConversationRow(makeRow({ id: 'c-temp-active' }), NOW_MS);
  assert.equal(tempActive.pauseCategory, 'temporary');
  assert.equal(tempActive.isExpiredTemporary, false);

  const tempExpired = classifyPausedConversationRow(
    makeRow({
      id: 'c-temp-expired',
      last_message_at: new Date(NOW_MS - 48 * 3600000).toISOString(),
      contacts: {
        id: 'contact-2',
        bot_status: 'active',
        bot_paused_until: new Date(NOW_MS - 47 * 3600000).toISOString(),
        is_blocked: false
      }
    }),
    NOW_MS
  );
  assert.equal(tempExpired.pauseCategory, 'temporary');
  assert.equal(tempExpired.isExpiredTemporary, true);

  const defByContact = classifyPausedConversationRow(
    makeRow({
      id: 'c-def-contact',
      contacts: { id: 'contact-3', bot_status: 'paused', bot_paused_until: null, is_blocked: false }
    }),
    NOW_MS
  );
  assert.equal(defByContact.pauseCategory, 'definitive');

  const defByConvOnly = classifyPausedConversationRow(
    makeRow({
      id: 'c-def-conv',
      contacts: [{ id: 'contact-4', bot_status: 'active', bot_paused_until: null, is_blocked: false }]
    }),
    NOW_MS
  );
  assert.equal(defByConvOnly.pauseCategory, 'definitive');

  const openHuman = classifyPausedConversationRow(
    makeRow({
      id: 'c-open-only',
      ai_paused: false,
      ai_paused_manually: false,
      contacts: { id: 'contact-5', bot_status: 'active', bot_paused_until: null, is_blocked: false }
    }),
    NOW_MS
  );
  assert.equal(openHuman.pauseCategory, 'open_human');

  const blocked = classifyPausedConversationRow(
    makeRow({
      id: 'c-blocked',
      contacts: { id: 'contact-6', bot_status: 'paused', bot_paused_until: null, is_blocked: true }
    }),
    NOW_MS
  );
  assert.equal(blocked.pauseCategory, 'none');
  assert.equal(blocked.isBlockedContact, true);
});

test('summarizePausedConversations & filterPausedConversationsForBulkResume honor scope (all/temporary/definitive), inbox filter, and assigned protection', () => {
  const rows = [
    makeRow({ id: 'c1', instance_id: INST_COMERCIAL, contact_id: 'k1', assigned_to: 'agent-1' }),
    makeRow({
      id: 'c2',
      instance_id: INST_COMERCIAL,
      contact_id: 'k2',
      contacts: { id: 'k2', bot_status: 'active', bot_paused_until: new Date(NOW_MS - 60000).toISOString() }
    }),
    makeRow({
      id: 'c3',
      instance_id: INST_COMERCIAL,
      contact_id: 'k3',
      contacts: { id: 'k3', bot_status: 'paused', bot_paused_until: null }
    }),
    makeRow({
      id: 'c4',
      instance_id: INST_SUPORTE,
      contact_id: 'k4',
      contacts: { id: 'k4', bot_status: 'paused', bot_paused_until: null }
    }),
    makeRow({
      id: 'c5',
      instance_id: INST_COMERCIAL,
      contact_id: 'k5',
      ai_paused: false,
      ai_paused_manually: false,
      status: 'open',
      contacts: { id: 'k5', bot_status: 'active', bot_paused_until: null }
    })
  ].map((r) => classifyPausedConversationRow(r, NOW_MS));

  const summaryAll = summarizePausedConversations(rows, { scope: 'all' });
  assert.equal(summaryAll.temporaryCount, 2);
  assert.equal(summaryAll.expiredTemporaryCount, 1);
  assert.equal(summaryAll.definitiveCount, 2);
  assert.equal(summaryAll.allPausedCount, 4);
  assert.equal(summaryAll.openHumanCount, 1);
  assert.equal(summaryAll.assignedPausedCount, 1);
  assert.equal(summaryAll.selectedCount, 4);

  const onlyTempComercial = filterPausedConversationsForBulkResume(rows, {
    scope: 'temporary',
    instanceIds: [INST_COMERCIAL],
    includeAssignedConversations: false
  });
  assert.deepEqual(onlyTempComercial.map((r) => r.conversationId), ['c2']);

  const allWithOpenHuman = filterPausedConversationsForBulkResume(rows, {
    scope: 'all',
    includeOpenHuman: true
  });
  assert.deepEqual(allWithOpenHuman.map((r) => r.conversationId), ['c1', 'c2', 'c3', 'c4', 'c5']);
});

test('buildBulkAiResumePlan preserves resolved/snoozed status, converts open->bot, protects shared contacts across boxes, and identifies recent RAM targets', () => {
  const classified = [
    classifyPausedConversationRow(
      makeRow({
        id: 'conv-open',
        instance_id: INST_COMERCIAL,
        contact_id: 'c-shared',
        status: 'open',
        last_message_at: new Date(NOW_MS - 5 * 60000).toISOString(),
        contacts: { id: 'c-shared', bot_status: 'paused', bot_paused_until: null }
      }),
      NOW_MS
    ),
    classifyPausedConversationRow(
      makeRow({
        id: 'conv-resolved-old',
        instance_id: INST_COMERCIAL,
        contact_id: 'c-old',
        status: 'resolved',
        last_message_at: new Date(NOW_MS - 3 * 3600000).toISOString(),
        contacts: { id: 'c-old', bot_status: 'active', bot_paused_until: new Date(NOW_MS - 2 * 3600000).toISOString() }
      }),
      NOW_MS
    ),
    // Sibling conversation on INST_SUPORTE still paused definitively
    classifyPausedConversationRow(
      makeRow({
        id: 'conv-sibling-suporte',
        instance_id: INST_SUPORTE,
        contact_id: 'c-shared',
        status: 'open',
        contacts: { id: 'c-shared', bot_status: 'paused', bot_paused_until: null }
      }),
      NOW_MS
    )
  ];

  const targetItems = filterPausedConversationsForBulkResume(classified, {
    scope: 'all',
    instanceIds: [INST_COMERCIAL]
  });

  const plan = buildBulkAiResumePlan({
    targetItems,
    allPausedRowsInTenant: classified,
    tenantId: TENANT_ID,
    operatorName: 'Ronaldo',
    nowMs: NOW_MS
  });

  assert.deepEqual(plan.conversationIdsToBot, ['conv-open']);
  assert.deepEqual(plan.conversationIdsKeepStatus, ['conv-resolved-old']);
  // c-shared still has conv-sibling-suporte paused on INST_SUPORTE, so only c-old should clear global contact flags
  assert.deepEqual(plan.contactIdsToResetBotStatus, ['c-old']);
  assert.deepEqual(plan.recentRamConversationIds, ['conv-open']);
  assert.equal(plan.systemMessages.length, 2);
  assert.ok(plan.systemMessages[0].text_content.includes('IA Luna Retomada em Lote'));
  assert.equal(plan.systemMessages[0].raw_payload?.ai_resumed, true);
  assert.equal(plan.undoItems.length, 2);
});

test('applyBulkResumeToLocalContacts and applyBulkUndoToLocalContacts preserve optimistic round-trip state', () => {
  const initialContacts = [
    {
      id: 'c-1_instA',
      conv_id: 'conv-1',
      instance_id: INST_COMERCIAL,
      conv_status: 'open',
      ai_paused: true,
      ai_paused_manually: true,
      bot_status: 'paused',
      bot_paused_until: null,
      assigned_to: 'agent-1',
      messages: []
    },
    {
      id: 'c-2_instB',
      conv_id: 'conv-2',
      instance_id: INST_SUPORTE,
      conv_status: 'open',
      ai_paused: true,
      ai_paused_manually: true,
      bot_status: 'paused',
      bot_paused_until: null,
      assigned_to: null,
      messages: []
    }
  ];

  const plan = buildBulkAiResumePlan({
    targetItems: [
      classifyPausedConversationRow(
        makeRow({
          id: 'conv-1',
          contact_id: 'c-1',
          instance_id: INST_COMERCIAL,
          status: 'open',
          assigned_to: 'agent-1',
          contacts: { id: 'c-1', bot_status: 'paused', bot_paused_until: null }
        }),
        NOW_MS
      )
    ],
    allPausedRowsInTenant: [],
    tenantId: TENANT_ID,
    operatorName: 'Ronaldo',
    clearAssignedTo: false,
    nowMs: NOW_MS
  });

  const resumedContacts = applyBulkResumeToLocalContacts(initialContacts, plan, NOW_MS);
  assert.equal(resumedContacts[0].ai_paused, false);
  assert.equal(resumedContacts[0].ai_paused_manually, false);
  assert.equal(resumedContacts[0].conv_status, 'bot');
  assert.equal(resumedContacts[0].bot_status, 'active');
  assert.equal(resumedContacts[0].assigned_to, 'agent-1');
  assert.equal(resumedContacts[0].messages.length, 1);
  // Untargeted inbox remains paused
  assert.equal(resumedContacts[1].ai_paused, true);

  const undoGroups = buildConversationsBulkUndoGroups(plan.undoItems);
  assert.equal(undoGroups.length, 1);
  assert.equal(undoGroups[0].payload.ai_paused, true);
  assert.equal(undoGroups[0].payload.status, 'open');

  const restoredContacts = applyBulkUndoToLocalContacts(resumedContacts, plan.undoItems, NOW_MS + 1000);
  assert.equal(restoredContacts[0].ai_paused, true);
  assert.equal(restoredContacts[0].ai_paused_manually, true);
  assert.equal(restoredContacts[0].conv_status, 'open');
  assert.equal(restoredContacts[0].bot_status, 'paused');
  assert.equal(restoredContacts[0].messages.length, 2);
});

test('isLocalContactAiPaused and isTemporaryPauseUiExpired accurately match UI pause pills', () => {
  assert.equal(isLocalContactAiPaused({ ai_paused: true, bot_status: 'active' }, NOW_MS), true);
  assert.equal(isLocalContactAiPaused({ ai_paused: false, bot_status: 'paused' }, NOW_MS), true);
  assert.equal(isLocalContactAiPaused({ ai_paused: true, is_blocked: true }, NOW_MS), false);
  assert.equal(
    isLocalContactAiPaused({ ai_paused: false, bot_status: 'active', bot_paused_until: new Date(NOW_MS - 1000).toISOString() }, NOW_MS),
    false
  );
  assert.equal(
    isTemporaryPauseUiExpired({ ai_paused: true, bot_paused_until: new Date(NOW_MS - 1000).toISOString() }, NOW_MS),
    true
  );
  assert.equal(
    isTemporaryPauseUiExpired({ ai_paused: true, bot_paused_until: new Date(NOW_MS + 60000).toISOString() }, NOW_MS),
    false
  );
});
