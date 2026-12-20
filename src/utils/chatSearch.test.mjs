import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  normalizeSearchText,
  buildLocalSearchCriteria,
  evaluateContactSearchMatch,
  isSystemAuditMessage,
  buildMatchedMessageBannerKey,
  buildMatchedMessageBannerDismissKeys,
  resolveActiveMatchedMessageBanner
} from './chatSearch.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '../..');

test('isSystemAuditMessage identifies internal system audit logs while preserving real client/agent/bot messages', () => {
  assert.equal(
    isSystemAuditMessage({
      sender_type: 'system',
      text_content: '▶️ IA Luna Retomada por Ronaldo Clemente'
    }),
    true
  );
  assert.equal(
    isSystemAuditMessage({
      sender: 'system',
      text: '⏸️ IA Luna Pausada (30m) por Marcela'
    }),
    true
  );
  assert.equal(
    isSystemAuditMessage({
      text: '▶️ IA Luna Retomada por Ronaldo Clemente'
    }),
    true
  );
  assert.equal(
    isSystemAuditMessage({
      text: '✅ Resolvido por Ronaldo Clemente'
    }),
    true
  );
  assert.equal(
    isSystemAuditMessage({
      text: '🎫 Atribuído para Ronaldo Clemente dia 19/12/2026, 21:33:00'
    }),
    true
  );
  assert.equal(
    isSystemAuditMessage({
      text: '🔄 Esta conversa foi reagendada dia 18/12/2026 e reaberta hoje, 19/12/2026 por Sistema'
    }),
    true
  );

  // Real client/human/bot messages mentioning operator or bot name must NOT be treated as system audit logs
  assert.equal(
    isSystemAuditMessage({
      sender: 'client',
      text: 'Oi Ronaldo, gostaria de pedir 2 hambúrgueres'
    }),
    false
  );
  assert.equal(
    isSystemAuditMessage({
      sender_type: 'human',
      text_content: '*Ronaldo Clemente:*\n\nSegue o comprovante do pedido!'
    }),
    false
  );
  assert.equal(
    isSystemAuditMessage({
      sender_type: 'bot',
      text_content: 'Olá! Sou a Luna, assistente virtual.'
    }),
    false
  );
});

test('evaluateContactSearchMatch ignores system audit messages in messages, preview, and stale searchMatchMeta', () => {
  const criteria = buildLocalSearchCriteria('Ronaldo', 'all');
  assert.ok(criteria);

  const ettoreContact = {
    id: 'ettore-uuid_inst-1',
    name: 'Ettore Cliente',
    phone: '5511988887777',
    last_message_sender_type: 'system',
    last_message_preview: '▶️ IA Luna Retomada por Ronaldo Clemente',
    messages: [
      {
        id: 'msg-1',
        sender: 'client',
        text: 'Boa noite, quero fazer um pedido'
      },
      {
        id: 'msg-sys-2',
        sender: 'system',
        text: '▶️ IA Luna Retomada por Ronaldo Clemente'
      }
    ],
    searchMatchMeta: {
      normalizedTerm: 'ronaldo',
      rawTerm: 'Ronaldo',
      source: 'message',
      matchedMessageId: 'msg-sys-2',
      matchedText: '▶️ IA Luna Retomada por Ronaldo Clemente',
      matchedSenderType: 'system'
    }
  };

  const evalAll = evaluateContactSearchMatch({ contact: ettoreContact, criteria });
  assert.equal(evalAll.matched, false);

  const criteriaMsgs = buildLocalSearchCriteria('Ronaldo', 'messages');
  const evalMsgs = evaluateContactSearchMatch({ contact: ettoreContact, criteria: criteriaMsgs });
  assert.equal(evalMsgs.matched, false);

  // Real client message mentioning Ronaldo DOES match
  const realMatchContact = {
    ...ettoreContact,
    searchMatchMeta: undefined,
    messages: [
      ...ettoreContact.messages,
      {
        id: 'msg-real-3',
        sender: 'client',
        text: 'Falei com o Ronaldo ontem sobre o orçamento'
      }
    ]
  };
  const evalReal = evaluateContactSearchMatch({ contact: realMatchContact, criteria });
  assert.equal(evalReal.matched, true);
  assert.equal(evalReal.matchSource, 'message');
});

test('resolveActiveMatchedMessageBanner immediately returns null when searchTerm is empty or < 2 chars', () => {
  const activeChatWithStaleMeta = {
    id: 'maria-id_inst-1',
    conv_id: 'conv-maria-1',
    name: 'Maria',
    phone: '5511977776666',
    searchMatchMeta: {
      normalizedTerm: 'boleto',
      rawTerm: 'boleto',
      source: 'message',
      matchedMessageId: 'msg-99',
      matchedConversationId: 'conv-maria-1',
      matchedText: 'Preciso da segunda via do boleto',
      matchedTimestamp: '2026-12-19T21:33:00.000Z',
      matchedSenderType: 'client'
    }
  };

  assert.equal(
    resolveActiveMatchedMessageBanner({
      activeChat: activeChatWithStaleMeta,
      searchTerm: '',
      searchScope: 'all',
      dismissedKeys: new Set()
    }),
    null
  );

  assert.equal(
    resolveActiveMatchedMessageBanner({
      activeChat: activeChatWithStaleMeta,
      searchTerm: '   ',
      searchScope: 'all',
      dismissedKeys: new Set()
    }),
    null
  );

  assert.equal(
    resolveActiveMatchedMessageBanner({
      activeChat: activeChatWithStaleMeta,
      searchTerm: 'b',
      searchScope: 'all',
      dismissedKeys: new Set()
    }),
    null
  );

  // Also null if current active query differs from stale meta normalizedTerm
  assert.equal(
    resolveActiveMatchedMessageBanner({
      activeChat: activeChatWithStaleMeta,
      searchTerm: 'cardapio',
      searchScope: 'all',
      dismissedKeys: new Set()
    }),
    null
  );
});

test('resolveActiveMatchedMessageBanner blocks system audit messages and respects dismissed keys permanently across chat switches', () => {
  const systemAuditChat = {
    id: 'ettore-id_inst-1',
    conv_id: 'conv-ettore-1',
    name: 'Ettore',
    phone: '5511999991111',
    searchMatchMeta: {
      normalizedTerm: 'ronaldo',
      rawTerm: 'Ronaldo',
      source: 'message',
      matchedMessageId: 'msg-audit-1',
      matchedConversationId: 'conv-ettore-1',
      matchedText: '▶️ IA Luna Retomada por Ronaldo Clemente',
      matchedTimestamp: '2026-12-19T21:33:00.000Z',
      matchedSenderType: 'system'
    }
  };

  assert.equal(
    resolveActiveMatchedMessageBanner({
      activeChat: systemAuditChat,
      searchTerm: 'Ronaldo',
      searchScope: 'all',
      dismissedKeys: new Set()
    }),
    null
  );

  const realMatchedChat = {
    id: 'maria-id_inst-1',
    conv_id: 'conv-maria-1',
    name: 'Maria Silva',
    phone: '5511977776666',
    searchMatchMeta: {
      normalizedTerm: normalizeSearchText('boleto'),
      rawTerm: 'boleto',
      source: 'message',
      matchedMessageId: 'msg-boleto-42',
      matchedConversationId: 'conv-maria-1',
      matchedText: 'Pode me enviar o boleto atualizado?',
      matchedTimestamp: '2026-12-19T21:33:00.000Z',
      matchedSenderType: 'client'
    }
  };

  const activeBanner = resolveActiveMatchedMessageBanner({
    activeChat: realMatchedChat,
    searchTerm: 'boleto',
    searchScope: 'all',
    dismissedKeys: new Set()
  });
  assert.ok(activeBanner, 'Real client message match with active searchTerm >= 2 chars must resolve banner');
  assert.equal(
    activeBanner.primaryDismissKey,
    buildMatchedMessageBannerKey('conv-maria-1', 'msg-boleto-42', 'boleto')
  );

  // Dismissing via `${conversationId}:${messageId}:${normalizedQuery}` permanently blocks resurrection
  const dismissed = new Set(
    buildMatchedMessageBannerDismissKeys({
      chatId: realMatchedChat.id,
      conversationId: realMatchedChat.conv_id,
      matchedConversationId: realMatchedChat.searchMatchMeta.matchedConversationId,
      messageId: realMatchedChat.searchMatchMeta.matchedMessageId,
      normalizedQuery: 'boleto'
    })
  );
  assert.ok(dismissed.has('conv-maria-1:msg-boleto-42:boleto'));

  assert.equal(
    resolveActiveMatchedMessageBanner({
      activeChat: realMatchedChat,
      searchTerm: 'boleto',
      searchScope: 'all',
      dismissedKeys: dismissed
    }),
    null
  );

  // Even if Realtime or re-fetch produces another message ID in the same conversation for the same query, it stays dismissed
  const sameConvAnotherMsg = {
    ...realMatchedChat,
    searchMatchMeta: {
      ...realMatchedChat.searchMatchMeta,
      matchedMessageId: 'msg-boleto-43'
    }
  };
  assert.equal(
    resolveActiveMatchedMessageBanner({
      activeChat: sameConvAnotherMsg,
      searchTerm: 'boleto',
      searchScope: 'all',
      dismissedKeys: dismissed
    }),
    null
  );
});

test('resolveActiveMatchedMessageBanner suppresses message banner in scope=all when contact name already matches directly, unless scope=messages', () => {
  const mariaChat = {
    id: 'maria-id_inst-1',
    conv_id: 'conv-maria-1',
    name: 'Maria Oliveira',
    phone: '5511977776666',
    searchMatchMeta: {
      normalizedTerm: 'maria',
      rawTerm: 'Maria',
      source: 'message',
      matchedMessageId: 'msg-greeting-1',
      matchedConversationId: 'conv-maria-1',
      matchedText: 'Bom dia Maria, tudo bem?',
      matchedTimestamp: '2026-12-19T18:00:00.000Z',
      matchedSenderType: 'bot'
    }
  };

  // In 'all' scope, searching "Maria" matched the contact's own name — should NOT show message banner
  assert.equal(
    resolveActiveMatchedMessageBanner({
      activeChat: mariaChat,
      searchTerm: 'Maria',
      searchScope: 'all',
      dismissedKeys: new Set()
    }),
    null
  );

  // In 'messages' scope, operator explicitly searched messages for "Maria" — SHOULD show message banner
  const explicitMsgBanner = resolveActiveMatchedMessageBanner({
    activeChat: mariaChat,
    searchTerm: 'Maria',
    searchScope: 'messages',
    dismissedKeys: new Set()
  });
  assert.ok(explicitMsgBanner);
});

test('chatStore and ChatDashboard enforce permanent dismissal, system-audit exclusion, and localStorage hygiene', () => {
  const storeSource = fs.readFileSync(path.join(repoRoot, 'src/store/chatStore.ts'), 'utf8');
  const dashboardSource = fs.readFileSync(path.join(repoRoot, 'src/pages/ChatDashboard.tsx'), 'utf8');

  // 1. chatStore Phase 2 message queries exclude sender_type === 'system'
  assert.match(storeSource, /\.neq\('sender_type',\s*'system'\)/);
  assert.ok(
    storeSource.includes('isSystemAuditMessage'),
    'chatStore must filter out system audit messages via isSystemAuditMessage'
  );
  assert.ok(
    storeSource.includes('dismissContactSearchMatchMeta'),
    'chatStore must expose dismissContactSearchMatchMeta to permanently clear dismissed message match metadata'
  );

  // 2. ChatDashboard uses Set-based dismissedSearchBannerKeys (never resetting on activeChatId switch)
  assert.ok(
    dashboardSource.includes('dismissedSearchBannerKeys'),
    'ChatDashboard must track dismissedSearchBannerKeys in a Set'
  );
  assert.ok(
    !dashboardSource.includes('setDismissedSearchJumpKey(null)'),
    'ChatDashboard must NOT wipe dismissed banner keys on activeChatId change'
  );
  assert.ok(
    dashboardSource.includes('resolveActiveMatchedMessageBanner'),
    'ChatDashboard must gate banner rendering through resolveActiveMatchedMessageBanner'
  );
  assert.ok(
    dashboardSource.includes('handleDismissMatchedMessageBanner'),
    'ChatDashboard must dismiss banner both on X click, Escape key, and after Ver na conversa'
  );
});
