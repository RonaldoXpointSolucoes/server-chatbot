import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import AutomationWorker from '../src/automation-worker/agent.js';
import {
  shouldAutoExpireTemporaryPause,
  resolveExpiredTemporaryPauseTargetStatus
} from '../src/automation-worker/human-pause.js';
import { createMessagesRouter } from '../src/api-gateway/messages.js';

const NOW_MS = Date.UTC(2026, 11, 10, 19, 30, 0);

test('shouldAutoExpireTemporaryPause reactivates expired bot_paused_until even when ai_paused_manually=true unless definitively paused or humanGuard blocked', () => {
  const baseConv = { id: 'conv-1', status: 'open', ai_paused: true, ai_paused_manually: true };

  // Gabriella Paula scenario: human replied days ago -> bot_paused_until expired, ai_paused_manually=true, bot_status='active'
  assert.equal(
    shouldAutoExpireTemporaryPause({
      conversation: baseConv,
      contact: { id: 'c1', bot_status: 'active', bot_paused_until: new Date(NOW_MS - 3600000).toISOString() },
      humanGuard: { blocked: false },
      nowMs: NOW_MS
    }),
    true
  );

  // Definitive pause on contact (bot_status='paused') must NEVER auto-expire
  assert.equal(
    shouldAutoExpireTemporaryPause({
      conversation: baseConv,
      contact: { id: 'c2', bot_status: 'paused', bot_paused_until: new Date(NOW_MS - 3600000).toISOString() },
      humanGuard: { blocked: false },
      nowMs: NOW_MS
    }),
    false
  );

  // Definitive pause without timer (bot_paused_until: null) must NEVER auto-expire
  assert.equal(
    shouldAutoExpireTemporaryPause({
      conversation: baseConv,
      contact: { id: 'c3', bot_status: 'active', bot_paused_until: null },
      humanGuard: { blocked: false },
      nowMs: NOW_MS
    }),
    false
  );

  // Future temporary pause must NOT expire early
  assert.equal(
    shouldAutoExpireTemporaryPause({
      conversation: baseConv,
      contact: { id: 'c4', bot_status: 'active', bot_paused_until: new Date(NOW_MS + 600000).toISOString() },
      humanGuard: { blocked: false },
      nowMs: NOW_MS
    }),
    false
  );

  // Active 30m human message cooldown must still hold until window passes
  assert.equal(
    shouldAutoExpireTemporaryPause({
      conversation: baseConv,
      contact: { id: 'c5', bot_status: 'active', bot_paused_until: new Date(NOW_MS - 60000).toISOString() },
      humanGuard: { blocked: true },
      nowMs: NOW_MS
    }),
    false
  );

  assert.equal(resolveExpiredTemporaryPauseTargetStatus('open'), 'bot');
  assert.equal(resolveExpiredTemporaryPauseTargetStatus('resolved'), 'resolved');
  assert.equal(resolveExpiredTemporaryPauseTargetStatus('snoozed'), 'snoozed');
});

test('AutomationWorker.clearHumanPauseOverrideBulk clears targeted conversation/contact locks without touching unrelated tenants or instances', () => {
  AutomationWorker.recentHumanPauseMap = new Map();

  AutomationWorker.markHumanPause({
    conversationId: 'conv-target-1',
    instanceId: 'inst-1',
    contactId: 'contact-1',
    jid: '5511999990001@s.whatsapp.net',
    phone: '5511999990001',
    ttlMs: 30 * 60000
  });
  AutomationWorker.markHumanPause({
    conversationId: 'conv-target-2',
    instanceId: 'inst-1',
    contactId: 'contact-2',
    jid: '5511999990002@s.whatsapp.net',
    phone: '5511999990002',
    ttlMs: 30 * 60000
  });
  AutomationWorker.markHumanPause({
    conversationId: 'conv-other-inst',
    instanceId: 'inst-2',
    contactId: 'contact-1', // Same person on another WhatsApp box!
    jid: '5511999990001@s.whatsapp.net',
    phone: '5511999990001',
    ttlMs: 30 * 60000
  });

  const cleared = AutomationWorker.clearHumanPauseOverrideBulk({
    targets: [
      { conversationId: 'conv-target-1', contactId: 'contact-1', instanceId: 'inst-1' },
      { conversationId: 'conv-target-2', contactId: 'contact-2', instanceId: 'inst-1' }
    ]
  });

  assert.ok(cleared.clearedKeys >= 2);
  assert.equal(
    AutomationWorker.isRecentlyHumanPaused({ conversationId: 'conv-target-1', instanceId: 'inst-1', contactId: 'contact-1' }),
    null
  );
  assert.equal(
    AutomationWorker.isRecentlyHumanPaused({ conversationId: 'conv-target-2', instanceId: 'inst-1', contactId: 'contact-2' }),
    null
  );
  // Shared contact on inst-2 MUST remain protected
  assert.ok(
    AutomationWorker.isRecentlyHumanPaused({ conversationId: 'conv-other-inst', instanceId: 'inst-2', contactId: 'contact-1' })
  );
});

test('POST /api/v1/messages/resume-ai-bulk clears RAM pause locks via single HTTP request', async (t) => {
  const mockWorker = {
    calls: [],
    clearHumanPauseOverrideBulk(payload) {
      this.calls.push(payload);
      return { clearedKeys: (payload?.targets?.length || 0) * 2 };
    }
  };

  const app = express();
  app.use(express.json());
  app.use('/api/v1/messages', createMessagesRouter({ automationWorker: mockWorker }));

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    server.closeAllConnections();
    return new Promise((resolve) => server.close(resolve));
  });

  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const resp = await fetch(`${baseUrl}/api/v1/messages/resume-ai-bulk`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-tenant-id': 'tenant-abc' },
    body: JSON.stringify({
      targets: [
        { conversationId: 'conv-1', contactId: 'c-1', instanceId: 'inst-1' },
        { conversationId: 'conv-2', contactId: 'c-2', instanceId: 'inst-1' }
      ]
    })
  });

  assert.equal(resp.status, 200);
  const body = await resp.json();
  assert.equal(body.ok, true);
  assert.equal(body.clearedCount, 2);
  assert.equal(mockWorker.calls.length, 1);
  assert.equal(mockWorker.calls[0].targets.length, 2);
});
