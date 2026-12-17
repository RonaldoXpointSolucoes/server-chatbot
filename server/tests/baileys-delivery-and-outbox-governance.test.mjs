import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

process.env.NODE_TEST_CONTEXT = '1';
process.env.SUPABASE_URL = process.env.SUPABASE_URL || 'https://example.supabase.co';
process.env.SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || 'test-service-role-key';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '../..');

const { extractDeviceJids } = await import('../../baileys-core/lib/Utils/signal.js');
const { EventProcessor } = await import('../src/event-processor/index.js');
const queueProcessorModule = await import('../src/session-manager/queue-processor.js');
const queueProcessor = queueProcessorModule.default;
const {
  OUTBOX_TTL_MS,
  MAX_OUTBOX_BACKLOG_PER_INSTANCE,
  MAX_SOCKET_WAIT_ATTEMPTS,
  computeOutboxRetryDelayMs
} = queueProcessorModule;

test('Baileys assertSessions wireJids keeps unmapped PN JIDs and forces primary :0 device inclusion', () => {
  const sendSrc = fs.readFileSync(
    path.join(repoRoot, 'baileys-core/lib/Socket/messages-send.js'),
    'utf8'
  );
  assert.match(
    sendSrc,
    /pnJids\.map\(pnJid\s*=>\s*pnToLidMap\.get\(pnJid\)\s*\|\|\s*pnJid\)/,
    'assertSessions must fall back to original PN JID when not mapped in lidMapping'
  );
  assert.match(
    sendSrc,
    /Retrying failed recipient encryptions with forced session refresh/,
    'createParticipantNodes must self-heal missing/corrupt Signal sessions instead of silently dropping devices'
  );
  assert.match(
    sendSrc,
    /hasOwnPrimary/,
    'relayMessage must guarantee own primary :0 device for DSM synchronization'
  );
});

test('extractDeviceJids decodes myLid user properly and preserves own primary :0 while excluding exact sender companion', () => {
  const usyncResult = [
    {
      id: '130154873544915@lid',
      devices: {
        deviceList: [
          { id: 0, keyIndex: 0 },
          { id: 22, keyIndex: 1 },
          { id: 46, keyIndex: 2 }
        ]
      }
    }
  ];

  const extracted = extractDeviceJids(
    usyncResult,
    '5511975960999:22@s.whatsapp.net',
    '130154873544915:22@lid',
    false
  );

  const deviceIds = extracted.map((d) => d.device);
  assert.deepEqual(deviceIds, [0, 46], 'Should include primary :0 and other companion :46, excluding exact sender :22');
});

test('EventProcessor never promotes outbound message to delivered/read on read-self or own-device DSM receipts', async () => {
  const ep = new EventProcessor();
  ep.resolveInstanceTenantId = async (_instId, tId) => tId;
  ep.getInstanceConfig = async () => ({});

  const applied = [];
  ep.applyOutboundStatusUpdate = (_tenantId, _instanceId, msgId, status) => {
    applied.push({ msgId, status });
    return true;
  };

  const fakeSock = {
    user: {
      id: '5511975960999:22@s.whatsapp.net',
      lid: '130154873544915:22@lid'
    },
    authState: {
      creds: {
        me: {
          id: '5511975960999:22@s.whatsapp.net',
          lid: '130154873544915:22@lid'
        }
      }
    }
  };

  // 1. read-self receipt must be completely ignored for outbound customer status
  await ep.handleMessageReceiptUpdate('tenant-1', 'inst-1', fakeSock, [
    {
      key: { id: 'MSG_SELF_READ', remoteJid: '5511977440164@s.whatsapp.net', fromMe: true },
      receipt: { type: 'read-self' }
    }
  ]);
  assert.equal(applied.length, 0);

  // 2. Own companion (:46@lid) receipt in messages.update must cap at SERVER_ACK (✓), never fake delivered (✓✓)
  await ep.handleMessagesUpdate('tenant-1', 'inst-1', fakeSock, [
    {
      key: { id: 'MSG_OWN_COMPANION', remoteJid: '130154873544915:46@lid', fromMe: true },
      update: { status: 3 } // DELIVERY_ACK from own companion
    }
  ]);
  assert.deepEqual(applied, [{ msgId: 'MSG_OWN_COMPANION', status: 'SERVER_ACK' }]);

  // 3. Inbound message read sync (fromMe: false) must not touch outbound statuses
  await ep.handleMessagesUpdate('tenant-1', 'inst-1', fakeSock, [
    {
      key: { id: 'MSG_INBOUND', remoteJid: '5511977440164@s.whatsapp.net', fromMe: false },
      update: { status: 4 }
    }
  ]);
  assert.equal(applied.length, 1);

  // 4. Genuine customer device receipt promotes to delivered (✓✓)
  await ep.handleMessagesUpdate('tenant-1', 'inst-1', fakeSock, [
    {
      key: { id: 'MSG_REAL_CUSTOMER', remoteJid: '5511977440164@s.whatsapp.net', fromMe: true },
      update: { status: 3 }
    }
  ]);
  assert.deepEqual(applied[1], { msgId: 'MSG_REAL_CUSTOMER', status: 'delivered' });
});

test('QueueProcessor enforces <= 30min TTL (20min), backlog cap, smart retry backoff and DevLogger system_logs emission', async () => {
  assert.ok(OUTBOX_TTL_MS <= 30 * 60 * 1000, 'OUTBOX_TTL_MS must never exceed 30 minutes');
  assert.equal(OUTBOX_TTL_MS, 20 * 60 * 1000);
  assert.equal(MAX_OUTBOX_BACKLOG_PER_INSTANCE, 80);
  assert.ok(MAX_SOCKET_WAIT_ATTEMPTS >= 8, 'Must survive brief 15-60s socket reconnections without dropping messages');

  const d0 = computeOutboxRetryDelayMs({ attempts: 0, isOperator: true, isSocketWait: true });
  const d4 = computeOutboxRetryDelayMs({ attempts: 4, isOperator: true, isSocketWait: true });
  assert.ok(d0 >= 1000 && d0 <= 2500);
  assert.ok(d4 > d0 && d4 <= 20000);

  const insertedLogs = [];
  const mockSupabase = {
    from(table) {
      assert.equal(table, 'system_logs');
      return {
        async insert(rows) {
          insertedLogs.push(...rows);
          return { error: null };
        }
      };
    }
  };

  await queueProcessor.logOutboxIssueToDevLogger({
    tenantId: '77777777-7777-7777-7777-777777777777',
    instanceId: '5c78d358-d449-41c4-b396-a04ab20a39e4',
    outboxId: 'outbox-test-1',
    chatJid: '5511977440164@s.whatsapp.net',
    level: 'error',
    errorCode: 'OUTBOX_TTL_EXPIRED',
    reason: 'Expirada por tempo limite máximo de fila (> 20min)',
    attempts: 12,
    ageSeconds: 1205,
    supabaseClient: mockSupabase
  });

  assert.equal(insertedLogs.length, 1);
  assert.equal(insertedLogs[0].type, 'WhatsApp Outbox');
  assert.equal(insertedLogs[0].level, 'error');
  assert.equal(insertedLogs[0].payload.error_code, 'OUTBOX_TTL_EXPIRED');
  assert.equal(insertedLogs[0].payload.outbox_id, 'outbox-test-1');
});
