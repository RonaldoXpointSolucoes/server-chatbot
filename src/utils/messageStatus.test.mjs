import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import * as messageStatusMod from './messageStatus.mjs';
import {
  buildTenantInstanceTokenSet,
  isInstanceOwnedByTenantTokens
} from './tenantChatIsolation.mjs';

const require = createRequire(import.meta.url);
const ts = require('typescript');

const {
  pickHigherMessageStatus,
  resolveMessageStatusPriority,
  shouldReconcileMessageStatus,
  normalizeMessageStatus
} = messageStatusMod;

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..');
const CHAT_STORE_PATH = path.join(REPO_ROOT, 'src', 'store', 'chatStore.ts');
const CHAT_DASHBOARD_PATH = path.join(REPO_ROOT, 'src', 'pages', 'ChatDashboard.tsx');

/**
 * Extracts and compiles real exported helper functions from src/store/chatStore.ts
 * using the TypeScript AST so unit tests run directly against production code.
 */
function loadChatStoreHelpers({ rawInstances = [], cachedIds = {} } = {}) {
  const sourceText = fs.readFileSync(CHAT_STORE_PATH, 'utf8');
  const sf = ts.createSourceFile('chatStore.ts', sourceText, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);

  const targetNames = new Set([
    'getRealContactId',
    'getInstanceIdFromContact',
    'getContactJid',
    'resolveStrictOutboundInstance',
    'isWhatsAppNumberNotRegisteredError'
  ]);

  const extractedSnippets = [];
  for (const stmt of sf.statements) {
    if (ts.isVariableStatement(stmt)) {
      for (const decl of stmt.declarationList.declarations) {
        if (ts.isIdentifier(decl.name) && targetNames.has(decl.name.text)) {
          extractedSnippets.push(stmt.getText(sf));
        }
      }
    } else if (ts.isFunctionDeclaration(stmt) && stmt.name && targetNames.has(stmt.name.text)) {
      extractedSnippets.push(stmt.getText(sf));
    }
  }

  const tsBundle = extractedSnippets.join('\n\n');
  const jsBundle = ts.transpileModule(tsBundle, {
    compilerOptions: {
      target: ts.ScriptTarget.ES2020,
      module: ts.ModuleKind.CommonJS
    }
  }).outputText;

  const exportsObj = {};
  const sandbox = {
    exports: exportsObj,
    module: { exports: exportsObj },
    buildTenantInstanceTokenSet,
    isInstanceOwnedByTenantTokens,
    instanceCache: {
      getId: (name) => cachedIds[name] || null
    },
    useChatStore: {
      getState: () => ({ rawInstances })
    }
  };
  vm.runInNewContext(jsBundle, sandbox);
  return sandbox.module.exports;
}

// ============================================================================
// 1. P0.2 - messageStatus.mjs State Machine & Error Transitions
// ============================================================================

test('normalizeMessageStatus normalizes error/failed and pending/sending consistently', () => {
  assert.equal(typeof normalizeMessageStatus, 'function');
  assert.equal(normalizeMessageStatus('error'), 'error');
  assert.equal(normalizeMessageStatus('ERROR'), 'error');
  assert.equal(normalizeMessageStatus('failed'), 'error');
  assert.equal(normalizeMessageStatus('  FAILED '), 'error');
  assert.equal(normalizeMessageStatus('pending'), 'pending');
  assert.equal(normalizeMessageStatus('sending'), 'pending');
  assert.equal(normalizeMessageStatus(''), '');
  assert.equal(normalizeMessageStatus(null), '');
  assert.equal(normalizeMessageStatus(undefined), '');
});

test('pickHigherMessageStatus never downgrades delivered or read back to SERVER_ACK or sent', () => {
  assert.equal(pickHigherMessageStatus('delivered', 'SERVER_ACK'), 'delivered');
  assert.equal(pickHigherMessageStatus('DELIVERY_ACK', 'sent'), 'DELIVERY_ACK');
  assert.equal(pickHigherMessageStatus('read', 'delivered'), 'read');
  assert.equal(pickHigherMessageStatus('played', 'SERVER_ACK'), 'played');
});

test('pickHigherMessageStatus advances lower statuses forward', () => {
  assert.equal(pickHigherMessageStatus('pending', 'sent'), 'sent');
  assert.equal(pickHigherMessageStatus('sent', 'delivered'), 'delivered');
  assert.equal(pickHigherMessageStatus('SERVER_ACK', 'delivered'), 'delivered');
  assert.equal(pickHigherMessageStatus('delivered', 'read'), 'read');
});

test('pickHigherMessageStatus allows error/failed from empty, pending, sending, sent and SERVER_ACK', () => {
  assert.equal(pickHigherMessageStatus('', 'error'), 'error');
  assert.equal(pickHigherMessageStatus(undefined, 'failed'), 'error');
  assert.equal(pickHigherMessageStatus('pending', 'error'), 'error');
  assert.equal(pickHigherMessageStatus('sending', 'failed'), 'error');
  assert.equal(pickHigherMessageStatus('sent', 'error'), 'error');
  assert.equal(pickHigherMessageStatus('SERVER_ACK', 'error'), 'error');
  assert.equal(pickHigherMessageStatus('SERVER_ACK', 'failed'), 'error');
});

test('pickHigherMessageStatus blocks error/failed when message is already delivered or read', () => {
  assert.equal(pickHigherMessageStatus('delivered', 'error'), 'delivered');
  assert.equal(pickHigherMessageStatus('DELIVERY_ACK', 'failed'), 'DELIVERY_ACK');
  assert.equal(pickHigherMessageStatus('read', 'error'), 'read');
  assert.equal(pickHigherMessageStatus('READ', 'failed'), 'READ');
  assert.equal(pickHigherMessageStatus('played', 'error'), 'played');
});

test('pickHigherMessageStatus allows exiting error/failed when operator resends', () => {
  assert.equal(pickHigherMessageStatus('error', 'pending'), 'pending');
  assert.equal(pickHigherMessageStatus('failed', 'pending'), 'pending');
  assert.equal(pickHigherMessageStatus('error', 'sent'), 'sent');
  assert.equal(pickHigherMessageStatus('error', 'SERVER_ACK'), 'SERVER_ACK');
  assert.equal(pickHigherMessageStatus('error', 'delivered'), 'delivered');
  assert.equal(pickHigherMessageStatus('failed', 'read'), 'read');
});

test('shouldReconcileMessageStatus reconciles pending, sending, sent and SERVER_ACK only', () => {
  assert.equal(shouldReconcileMessageStatus('pending'), true);
  assert.equal(shouldReconcileMessageStatus('sending'), true);
  assert.equal(shouldReconcileMessageStatus('sent'), true);
  assert.equal(shouldReconcileMessageStatus('SERVER_ACK'), true);
  assert.equal(shouldReconcileMessageStatus('server_ack'), true);
  assert.equal(shouldReconcileMessageStatus('error'), false);
  assert.equal(shouldReconcileMessageStatus('failed'), false);
  assert.equal(shouldReconcileMessageStatus('delivered'), false);
  assert.equal(shouldReconcileMessageStatus('read'), false);
});

test('resolveMessageStatusPriority returns 0 for unknown statuses and >0 for error/failed', () => {
  assert.equal(resolveMessageStatusPriority(undefined), 0);
  assert.equal(resolveMessageStatusPriority('unknown_custom_status'), 0);
  assert.ok(resolveMessageStatusPriority('error') > 0);
  assert.ok(resolveMessageStatusPriority('failed') > 0);
});

// ============================================================================
// 2. P0.1 - getContactJid (@lid support, metadata.lid_jid, 5555 dedup, no UUID digits)
// ============================================================================

test('getContactJid preserves @lid whatsapp_jid and uses metadata.lid_jid instead of UUID digits', () => {
  const { getContactJid } = loadChatStoreHelpers();

  // Direct @lid whatsapp_jid
  assert.equal(
    getContactJid({
      id: 'a1b2c3d4-e5f6-4789-8012-345678901234',
      whatsapp_jid: '37082898640992@lid',
      phone: null
    }),
    '37082898640992@lid'
  );

  // metadata.lid_jid when phone is empty (must NEVER extract digits from UUID contact.id!)
  assert.equal(
    getContactJid({
      id: 'a1b2c3d4-e5f6-4789-8012-345678901234',
      whatsapp_jid: null,
      phone: '',
      metadata: { lid_jid: '94511158055023@lid' }
    }),
    '94511158055023@lid'
  );

  // metadata.lid_jid when phone has >= 14 LID digits without valid BR 55
  assert.equal(
    getContactJid({
      id: 'a1b2c3d4-e5f6-4789-8012-345678901234',
      whatsapp_jid: '94511158055023@s.whatsapp.net',
      phone: '94511158055023',
      metadata: { lid_jid: '94511158055023@lid' }
    }),
    '94511158055023@lid'
  );

  // Contact with only UUID id and no phone/jid returns empty string rather than random UUID digits
  assert.equal(
    getContactJid({
      id: 'a1b2c3d4-e5f6-4789-8012-345678901234_cc4efe36-f391-4b3d-a24c-ddcd8a293cf6',
      whatsapp_jid: null,
      phone: null
    }),
    ''
  );
});

test('getContactJid removes duplicated DDI 55 without corrupting legitimate DDD 55 numbers', () => {
  const { getContactJid } = loadChatStoreHelpers();

  // Duplicated 55 on 11-digit mobile (55 + 5511980672856)
  assert.equal(
    getContactJid({
      id: 'a1b2c3d4-e5f6-4789-8012-345678901234',
      whatsapp_jid: null,
      phone: '555511980672856'
    }),
    '5511980672856@s.whatsapp.net'
  );

  // Duplicated 55 on 10-digit landline/legacy (55 + 551138954854)
  assert.equal(
    getContactJid({
      id: 'a1b2c3d4-e5f6-4789-8012-345678901234',
      whatsapp_jid: '55551138954854@s.whatsapp.net',
      phone: '55551138954854'
    }),
    '551138954854@s.whatsapp.net'
  );

  // Legitimate Rio Grande do Sul DDD 55 number (55 + 55 + 991234567 = 13 digits) stays intact
  assert.equal(
    getContactJid({
      id: 'a1b2c3d4-e5f6-4789-8012-345678901234',
      whatsapp_jid: null,
      phone: '5555991234567'
    }),
    '5555991234567@s.whatsapp.net'
  );
});

// ============================================================================
// 3. P1.3 - resolveStrictOutboundInstance (conversation instance_id precedence)
// ============================================================================

test('resolveStrictOutboundInstance prioritizes valid contact.instance_id over global activeChannelFilter', () => {
  const androidUuid = '11111111-1111-4111-8111-111111111111';
  const iphoneUuid = '22222222-2222-4222-8222-222222222222';
  const { resolveStrictOutboundInstance } = loadChatStoreHelpers({
    rawInstances: [
      { id: androidUuid, display_name: 'Android' },
      { id: iphoneUuid, display_name: 'iPhone' }
    ]
  });

  // Proof #1 (Paulo on Android while global filter is iPhone, plain contactId without composite suffix)
  const res1 = resolveStrictOutboundInstance(
    'c8a10000-0000-4000-8000-000000000001',
    null,
    iphoneUuid,
    { id: 'c8a10000-0000-4000-8000-000000000001', instance_id: androidUuid },
    iphoneUuid
  );
  assert.equal(res1.expectedInstance, androidUuid);
  assert.equal(res1.finalTargetInstance, androidUuid);

  // Explicit composite contactId targeting iPhone overrides contact.instance_id
  const res2 = resolveStrictOutboundInstance(
    `c8a10000-0000-4000-8000-000000000001_${iphoneUuid}`,
    null,
    iphoneUuid,
    { id: `c8a10000-0000-4000-8000-000000000001_${androidUuid}`, instance_id: androidUuid },
    androidUuid
  );
  assert.equal(res2.expectedInstance, iphoneUuid);
  assert.equal(res2.finalTargetInstance, iphoneUuid);

  // Contact without instance_id falls back to activeChannelFilter
  const res3 = resolveStrictOutboundInstance(
    'c8a10000-0000-4000-8000-000000000001',
    null,
    iphoneUuid,
    { id: 'c8a10000-0000-4000-8000-000000000001', instance_id: null },
    androidUuid
  );
  assert.equal(res3.expectedInstance, iphoneUuid);
  assert.equal(res3.finalTargetInstance, iphoneUuid);

  // Contact with foreign/stale instance_id not owned by tenant falls back safely to activeChannelFilter
  const res4 = resolveStrictOutboundInstance(
    'c8a10000-0000-4000-8000-000000000001',
    null,
    iphoneUuid,
    { id: 'c8a10000-0000-4000-8000-000000000001', instance_id: '99999999-9999-4999-8999-999999999999' },
    androidUuid
  );
  assert.equal(res4.expectedInstance, iphoneUuid);
  assert.equal(res4.finalTargetInstance, iphoneUuid);
});

// ============================================================================
// 4. P0.2 - Outbox pending honesty, HTTP 422 WHATSAPP_NUMBER_NOT_REGISTERED & Sidebar AlertCircle
// ============================================================================

test('isWhatsAppNumberNotRegisteredError detects HTTP 422 and WHATSAPP_NUMBER_NOT_REGISTERED payloads', () => {
  const { isWhatsAppNumberNotRegisteredError } = loadChatStoreHelpers();
  assert.equal(typeof isWhatsAppNumberNotRegisteredError, 'function');

  assert.equal(isWhatsAppNumberNotRegisteredError({ code: 'WHATSAPP_NUMBER_NOT_REGISTERED' }), true);
  assert.equal(isWhatsAppNumberNotRegisteredError({ diagnostic: { status: 422, code: 'GATEWAY_ERROR' } }), true);
  assert.equal(isWhatsAppNumberNotRegisteredError({ status: 422, message: 'HTTP 422' }), true);
  assert.equal(isWhatsAppNumberNotRegisteredError(new Error('Este número de telefone não possui conta ativa no WhatsApp.')), true);
  assert.equal(isWhatsAppNumberNotRegisteredError({ diagnostic: { status: 503, code: 'SERVER_ERROR' } }), false);
  assert.equal(isWhatsAppNumberNotRegisteredError({ diagnostic: { code: 'TIMEOUT' } }), false);
});

test('chatStore keeps Outbox EDGE_ fallback as pending and propagates Realtime errorMessage', () => {
  const storeSource = fs.readFileSync(CHAT_STORE_PATH, 'utf8');

  // Outbox fallback in sendHumanMessage must set 'pending' when !alreadySentWaId (never hardcode status: 'sent' on EDGE_)
  assert.match(storeSource, /status:\s*alreadySentWaId\s*\?\s*'sent'\s*:\s*'pending'/);

  // HTTP 422 / WHATSAPP_NUMBER_NOT_REGISTERED sets exact operator-facing errorMessage
  assert.ok(
    storeSource.includes('Este número não possui conta ativa no WhatsApp.'),
    'chatStore must surface "Este número não possui conta ativa no WhatsApp." on HTTP 422'
  );

  // Realtime message.update propagates data.errorMessage || data.error_message and metadata.error_message
  assert.match(storeSource, /data\.errorMessage\s*\|\|\s*data\.error_message/);
  assert.match(storeSource, /error_message:\s*/);
});

test('ChatDashboard sidebar renders rose AlertCircle instead of gray Check when lastMsg status is error or failed', () => {
  const dashboardSource = fs.readFileSync(CHAT_DASHBOARD_PATH, 'utf8');
  const sidebarStart = dashboardSource.indexOf('{/* Segunda linha: Preview da mensagem encontrada na busca');
  assert.ok(sidebarStart !== -1, 'Sidebar message preview block must exist');
  const sidebarBlock = dashboardSource.slice(sidebarStart, sidebarStart + 2500);

  assert.ok(
    sidebarBlock.includes("lastMsg.status === 'error'") && sidebarBlock.includes("lastMsg.status === 'failed'"),
    'Sidebar must check lastMsg.status for error and failed'
  );
  assert.ok(
    sidebarBlock.includes('<AlertCircle') && sidebarBlock.includes('text-rose-500'),
    'Sidebar must render <AlertCircle ... className="text-rose-500 shrink-0" /> for failed outbound messages'
  );
});
