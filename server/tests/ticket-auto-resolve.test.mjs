import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';

import {
  ALLOWED_CONVERSATION_COLUMNS,
  TicketAutoResolveManager,
  ticketAutoResolveManager,
  resolveEffectiveTicketAutoResolveConfig,
  stripAiTopicCompletedTag,
  detectDeterministicTopicCompletion,
  evaluateAutoResolveEligibility,
  resolveConversationAutomatically
} from '../src/automation-worker/ticket-auto-resolve-manager.js';

import {
  createTicketAutoResolveRouter,
  verifyTicketAutoResolveTenantAccess
} from '../src/api-gateway/ticket-auto-resolve.js';

import {
  sanitizeCustomerOutreachReply,
  executeCrmCopilotInteraction
} from '../src/api-gateway/crm-copilot.js';

import {
  processPdvKdsLifecycleEvent,
  resetPdvKdsLifecycleCacheForTests
} from '../src/automation-worker/pdv-kds-lifecycle.js';

import {
  recordPendingGastrofoodPixOrder,
  resetGastrofoodFirewallStateForTests
} from '../src/automation-worker/gastrofood-order-firewall.js';

import {
  resetCourierCustomerBridgeCacheForTests
} from '../src/automation-worker/courier-customer-bridge.js';

import {
  resetCourierRosterCacheForTests
} from '../src/automation-worker/courier-roster-service.js';

import AutomationWorker from '../src/automation-worker/agent.js';

/**
 * Strict schema-enforcing in-memory Supabase mock:
 * Throws an explicit PostgREST PGRST204 error if `conversations.update(...)`
 * ever receives `resolved_at`, `metadata`, or any non-existent column!
 */
function createStrictMockSupabase(initial = {}) {
  const db = {
    companies: [...(initial.companies || [])],
    tenants: [...(initial.tenants || [])],
    tenant_users: [...(initial.tenant_users || [])],
    agents: [...(initial.agents || [])],
    whatsapp_instances: [...(initial.whatsapp_instances || [])],
    contacts: [...(initial.contacts || [])],
    conversations: [...(initial.conversations || [])],
    messages: [...(initial.messages || [])],
    chat_tickets: [...(initial.chat_tickets || [])],
    contact_notes: [...(initial.contact_notes || [])],
    wa_outgoing_messages: []
  };

  const authUsersByToken = new Map(Object.entries(initial.authTokens || {}));
  const conversationUpdatePayloads = [];
  let seq = 1;
  let simulateConcurrentCasLossOnce = false;

  function makeBuilder(tableName) {
    let op = 'select';
    let patchData = null;
    const filters = [];
    let orderCol = null;
    let orderAsc = true;
    let limitNum = null;

    const matchRows = (rows) => rows.filter((r) => filters.every((fn) => fn(r)));

    const execute = async () => {
      const table = db[tableName] || (db[tableName] = []);

      if (op === 'insert') {
        const items = Array.isArray(patchData) ? patchData : [patchData];
        const inserted = items.map((it) => {
          if (tableName === 'conversations') {
            for (const col of Object.keys(it || {})) {
              if (!ALLOWED_CONVERSATION_COLUMNS.has(col)) {
                throw new Error(`PGRST204: Could not find the '${col}' column of 'conversations' in the schema cache`);
              }
            }
          }
          const row = {
            id: it.id || `${tableName}-${seq++}`,
            ...(tableName === 'messages' && !it.timestamp ? { timestamp: new Date().toISOString() } : {}),
            ...it
          };
          table.push(row);
          return row;
        });
        return { data: inserted, error: null };
      }

      if (op === 'update') {
        if (tableName === 'conversations') {
          conversationUpdatePayloads.push({ ...patchData });
          for (const col of Object.keys(patchData || {})) {
            if (!ALLOWED_CONVERSATION_COLUMNS.has(col)) {
              return {
                data: null,
                error: {
                  code: 'PGRST204',
                  message: `Could not find the '${col}' column of 'conversations' in the schema cache`
                }
              };
            }
          }
          if (simulateConcurrentCasLossOnce) {
            simulateConcurrentCasLossOnce = false;
            return { data: [], error: null };
          }
        }

        const matched = matchRows(table);
        for (const row of matched) {
          Object.assign(row, patchData);
        }
        return { data: matched, error: null };
      }

      if (op === 'delete') {
        const matched = new Set(matchRows(table));
        db[tableName] = table.filter((r) => !matched.has(r));
        return { data: [...matched], error: null };
      }

      let rows = [...matchRows(table)];
      if (orderCol) {
        rows.sort((a, b) => {
          const va = String(a?.[orderCol] ?? '');
          const vb = String(b?.[orderCol] ?? '');
          return orderAsc ? va.localeCompare(vb) : vb.localeCompare(va);
        });
      }
      if (typeof limitNum === 'number') {
        rows = rows.slice(0, limitNum);
      }
      return { data: rows, error: null };
    };

    const builder = {
      select() {
        return builder;
      },
      insert(rows) {
        op = 'insert';
        patchData = rows;
        return builder;
      },
      update(patch) {
        op = 'update';
        patchData = patch;
        return builder;
      },
      delete() {
        op = 'delete';
        return builder;
      },
      eq(col, val) {
        filters.push((r) => r?.[col] === val);
        return builder;
      },
      neq(col, val) {
        filters.push((r) => r?.[col] !== val);
        return builder;
      },
      in(col, vals) {
        const set = new Set(Array.isArray(vals) ? vals : []);
        filters.push((r) => set.has(r?.[col]));
        return builder;
      },
      gte(col, val) {
        filters.push((r) => String(r?.[col] ?? '') >= String(val));
        return builder;
      },
      lte(col, val) {
        filters.push((r) => String(r?.[col] ?? '') <= String(val));
        return builder;
      },
      order(col, { ascending = true } = {}) {
        orderCol = col;
        orderAsc = ascending;
        return builder;
      },
      limit(n) {
        limitNum = n;
        return builder;
      },
      async single() {
        const res = await execute();
        if (res.error) return res;
        const first = Array.isArray(res.data) ? res.data[0] || null : res.data;
        if (!first) return { data: null, error: { message: 'No rows found' } };
        return { data: first, error: null };
      },
      async maybeSingle() {
        const res = await execute();
        if (res.error) return res;
        const first = Array.isArray(res.data) ? res.data[0] || null : res.data;
        return { data: first || null, error: null };
      },
      then(onFulfilled, onRejected) {
        return execute().then(onFulfilled, onRejected);
      }
    };

    return builder;
  }

  return {
    db,
    conversationUpdatePayloads,
    forceNextCasConflict() {
      simulateConcurrentCasLossOnce = true;
    },
    auth: {
      async getUser(token) {
        const user = authUsersByToken.get(token);
        if (!user) return { data: { user: null }, error: { message: 'Invalid JWT' } };
        return { data: { user }, error: null };
      }
    },
    from(tableName) {
      return makeBuilder(tableName);
    }
  };
}

test('1. Terezinha Sunday forensics sequence: closed-store ack ("Ok OBRIGADA") AND closing sticker ("🎫 Figurinha") resolve deterministically without resolving initial inquiry', async () => {
  const tenantId = '9057ca36-0b29-4fe5-89fb-be5e13387030'; // Burguer Plus
  const instanceId = 'bbf0e8d4-d9e5-4eb9-934a-dd76f09e29aa'; // iPhone
  const contactId = '28824f57-6d63-43c2-badd-7ee6ed089775';
  const convId = 'a02488a3-93b0-4474-bb17-db1f991697e2';

  const msg1 = {
    id: 'm1',
    conversation_id: convId,
    sender_type: 'client',
    direction: 'inbound',
    message_type: 'text',
    text_content: 'ESTÃO  ATENDENDO  HOJE  ???   BOM-DIA',
    timestamp: '2026-12-20T12:30:28.000Z'
  };
  const msg2 = {
    id: 'm2',
    conversation_id: convId,
    sender_type: 'bot',
    direction: 'outbound',
    message_type: 'text',
    text_content:
      'Bom dia, Terezinha! No momento estamos fora do nosso horário de atendimento. Aos domingos nós não abrimos, e a nossa próxima abertura será nesta segunda-feira, a partir das 07:30!',
    timestamp: '2026-12-20T12:30:50.000Z'
  };

  // Turn 1: Customer asked an opening question ("ESTÃO ATENDENDO HOJE ???") -> MUST NOT resolve immediately via Rule A
  const turn1Det = detectDeterministicTopicCompletion({
    inboundText: msg1.text_content,
    inboundMessageType: 'text',
    outboundText: msg2.text_content,
    isClosed: true,
    recentMessages: [msg1]
  });
  assert.equal(turn1Det.matched, false, 'Initial opening question must not auto-close immediately on Turn 1');

  // Turn 2 (09:36-09:37 BRT): "Ok OBRIGADA" -> "Por nada, Terezinha! 😊\n\nTenha um excelente domingo e, precisando, conte com a gente!"
  const msg3 = {
    id: 'm3',
    conversation_id: convId,
    sender_type: 'client',
    direction: 'inbound',
    message_type: 'text',
    text_content: 'Ok OBRIGADA',
    timestamp: '2026-12-20T12:36:52.000Z'
  };
  const msg4 = {
    id: 'm4',
    conversation_id: convId,
    sender_type: 'bot',
    direction: 'outbound',
    message_type: 'text',
    text_content: 'Por nada, Terezinha! 😊\n\nTenha um excelente domingo e, precisando, conte com a gente!',
    timestamp: '2026-12-20T12:37:10.000Z'
  };

  const turn2Det = detectDeterministicTopicCompletion({
    inboundText: msg3.text_content,
    inboundMessageType: 'text',
    outboundText: msg4.text_content,
    isClosed: true,
    recentMessages: [msg1, msg2, msg3]
  });
  assert.equal(turn2Det.matched, true);
  assert.equal(turn2Det.subRule, 'closed_store_ack');

  // Turn 3 (11:40-11:41 BRT): "🎫 Figurinha" (sticker) -> "Tenha um ótimo domingo!\n\nQualquer coisa, é só chamar por aqui. 😊"
  const msg5 = {
    id: 'm5',
    conversation_id: convId,
    sender_type: 'client',
    direction: 'inbound',
    message_type: 'sticker',
    text_content: '🎫 Figurinha',
    timestamp: '2026-12-20T14:40:53.000Z'
  };
  const msg6 = {
    id: 'm6',
    conversation_id: convId,
    sender_type: 'bot',
    direction: 'outbound',
    message_type: 'text',
    text_content: 'Tenha um ótimo domingo!\n\nQualquer coisa, é só chamar por aqui. 😊',
    timestamp: '2026-12-20T14:41:11.383Z'
  };

  const turn3ClosedDet = detectDeterministicTopicCompletion({
    inboundText: msg5.text_content,
    inboundMessageType: 'sticker',
    outboundText: msg6.text_content,
    isClosed: false, // Even if isClosed flag wasn't passed, prior bot message m2 had closed-store notice!
    recentMessages: [msg1, msg2, msg3, msg4, msg5]
  });
  assert.equal(turn3ClosedDet.matched, true);
  assert.equal(turn3ClosedDet.subRule, 'closed_store_ack');

  // Also test sticker farewell during normal open hours after an answered question
  const turn3OpenDet = detectDeterministicTopicCompletion({
    inboundText: '🎫 Figurinha',
    inboundMessageType: 'sticker',
    outboundText: msg6.text_content,
    isClosed: false,
    recentMessages: [
      { sender_type: 'client', direction: 'inbound', text_content: 'Aceitam VR?' },
      { sender_type: 'bot', direction: 'outbound', text_content: 'Aceitamos sim! VR, Sodexo e Alelo.' }
    ]
  });
  assert.equal(turn3OpenDet.matched, true);
  assert.equal(turn3OpenDet.subRule, 'farewell_and_thanks');

  // Execute atomic resolution on Terezinha's conversation + open chat_tickets row #10491
  const mockSupabase = createStrictMockSupabase({
    companies: [{ id: tenantId, name: 'Burguer Plus', settings: { selectedCategory: 'gastronomia' } }],
    contacts: [
      {
        id: contactId,
        tenant_id: tenantId,
        instance_id: instanceId,
        name: 'Terezinha 😄',
        phone: '5511999874692',
        bot_status: 'active',
        bot_paused_until: null,
        is_blocked: false,
        customer_profile: { total_orders_count: 0 }
      }
    ],
    conversations: [
      {
        id: convId,
        tenant_id: tenantId,
        contact_id: contactId,
        instance_id: instanceId,
        status: 'bot',
        ai_paused: false,
        ai_paused_manually: false,
        unread_count: 1, // Unread count from inbound must reset to 0 on resolve
        assigned_to: 'agent-1',
        last_message_at: '2026-12-20T14:41:11.383Z',
        last_message_preview: 'Tenha um ótimo domingo!'
      }
    ],
    chat_tickets: [
      {
        id: 10491,
        tenant_id: tenantId,
        contact_id: contactId,
        opened_at: '2026-12-20T12:30:28.000Z',
        closed_at: null,
        status: 'open'
      }
    ],
    messages: [msg1, msg2, msg3, msg4, msg5, msg6]
  });

  const broadcasts = [];
  const mockRealtime = {
    async publishInboxEvent(tId, event, payload) {
      broadcasts.push({ tId, event, payload });
      return true;
    }
  };

  const eligibility = evaluateAutoResolveEligibility({
    rule: 'topic_completion',
    subRule: turn3ClosedDet.subRule,
    companySettings: { selectedCategory: 'gastronomia' },
    conversation: mockSupabase.db.conversations[0],
    contact: mockSupabase.db.contacts[0],
    recentMessages: mockSupabase.db.messages,
    outgoingBotReply: msg6.text_content,
    tenantId,
    now: new Date('2026-12-20T14:41:13.000Z')
  });
  assert.equal(eligibility.eligible, true);

  const execRes = await resolveConversationAutomatically({
    supabase: mockSupabase,
    realtime: mockRealtime,
    conversation: mockSupabase.db.conversations[0],
    contact: mockSupabase.db.contacts[0],
    config: eligibility.effectiveConfig,
    rule: 'topic_completion',
    subRule: turn3ClosedDet.subRule,
    reasonLabel: turn3ClosedDet.reasonLabel,
    now: new Date('2026-12-20T14:41:13.000Z')
  });

  assert.equal(execRes.resolved, true);
  assert.equal(mockSupabase.db.conversations[0].status, 'resolved');
  assert.equal(mockSupabase.db.conversations[0].unread_count, 0);
  assert.equal(mockSupabase.db.conversations[0].assigned_to, null);

  // Verify ZERO `resolved_at` or `metadata` sent to `conversations`
  assert.equal(mockSupabase.conversationUpdatePayloads.length, 1);
  assert.equal('resolved_at' in mockSupabase.conversationUpdatePayloads[0], false);
  assert.equal('metadata' in mockSupabase.conversationUpdatePayloads[0], false);

  // Verify open `chat_tickets` #10491 was resolved
  assert.equal(mockSupabase.db.chat_tickets[0].status, 'resolved');
  assert.equal(mockSupabase.db.chat_tickets[0].closed_at, '2026-12-20T14:41:13.000Z');

  // Verify system audit message convention (`^✅ Resolvido por ... dia dd/mm/yyyy, hh:mm:ss`)
  const sysMsg = mockSupabase.db.messages.find((m) => m.sender_type === 'system');
  assert.ok(sysMsg, 'System resolution audit message must be inserted');
  assert.match(
    sysMsg.text_content,
    /^✅ Resolvido por Luna IA \(Aviso de loja fechada confirmado\) dia \d{2}\/\d{2}\/\d{4}, \d{2}:\d{2}:\d{2}$/
  );
  assert.equal(sysMsg.direction, 'outgoing');
  assert.equal(sysMsg.status, 'sent');
  assert.equal(sysMsg.instance_id, instanceId);

  // Verify fast-path Realtime broadcast `'conversation.resolved'`
  assert.equal(broadcasts.length, 1);
  assert.equal(broadcasts[0].tId, tenantId);
  assert.equal(broadcasts[0].event, 'conversation.resolved');
  assert.equal(broadcasts[0].payload.conversationId, convId);
  assert.equal(broadcasts[0].payload.contactId, contactId);
  assert.equal(broadcasts[0].payload.status, 'resolved');
  assert.ok(broadcasts[0].payload.systemMessage?.text_content?.startsWith('✅ Resolvido por '));
});

test('2. [[TICKET_CONCLUIDO]] tag stripping (0% leak to customer/DB) + post-reply resolution & inbound race cancellation', async () => {
  // 2A. Unit tag stripping variations
  const s1 = stripAiTopicCompletedTag('Por nada, Terezinha! 😊\n\nTenha um ótimo domingo! [[TICKET_CONCLUIDO]]');
  assert.equal(s1.hasTopicCompletedTag, true);
  assert.equal(s1.cleanText, 'Por nada, Terezinha! 😊\n\nTenha um ótimo domingo!');
  assert.equal(s1.cleanText.includes('TICKET_CONCLUIDO'), false);

  const s2 = stripAiTopicCompletedTag('Qualquer dúvida estamos por aqui!\n[[TICKET_CONCLUÍDO]]\n');
  assert.equal(s2.hasTopicCompletedTag, true);
  assert.equal(s2.cleanText, 'Qualquer dúvida estamos por aqui!');

  const s3 = stripAiTopicCompletedTag('Olá [[TICKET_CONCLUIDO]] tudo certo!');
  assert.equal(s3.hasTopicCompletedTag, true);
  assert.equal(s3.cleanText, 'Olá tudo certo!');

  // 2B. Verify `AutomationWorker.sendFinalResponse` strips `[[TICKET_CONCLUIDO]]` before WhatsApp send & DB save
  const tenantId = 'tenant-tag-test';
  const instanceId = '11111111-2222-4333-8444-555555555555';
  const contactId = '22222222-2222-4333-8444-555555555555';
  const convId = '33333333-2222-4333-8444-555555555555';

  const mockSupabase = createStrictMockSupabase({
    contacts: [
      {
        id: contactId,
        tenant_id: tenantId,
        instance_id: instanceId,
        name: 'Cliente Tag',
        phone: '5511988887777',
        whatsapp_jid: '5511988887777@s.whatsapp.net',
        bot_status: 'active',
        is_blocked: false
      }
    ],
    conversations: [
      {
        id: convId,
        tenant_id: tenantId,
        contact_id: contactId,
        instance_id: instanceId,
        status: 'bot',
        ai_paused: false,
        unread_count: 0,
        last_message_at: new Date().toISOString()
      }
    ],
    messages: [
      {
        id: 'm-in-1',
        conversation_id: convId,
        sender_type: 'client',
        direction: 'inbound',
        text_content: 'Valeu pela informação, era só isso mesmo!',
        timestamp: new Date(Date.now() - 5000).toISOString()
      }
    ]
  });

  const sentWhatsAppPayloads = [];
  const mockSock = {
    ws: { isOpen: true, readyState: 1 },
    user: { id: '5511947758860:1@s.whatsapp.net' },
    async sendPresenceUpdate() {},
    async sendMessage(jid, content, opts) {
      sentWhatsAppPayloads.push({ jid, content, opts });
      return { key: { id: 'WA-MSG-TAG-1', fromMe: true, remoteJid: jid } };
    }
  };

  const sendRes = await AutomationWorker.sendFinalResponse(
    {
      tenantId,
      instanceId,
      conversationId: convId,
      contactId,
      jid: '5511988887777@s.whatsapp.net',
      botSettings: { id: 'bot-1', name: 'Luna IA' },
      sock: mockSock,
      botDelay: 0,
      supabaseClient: mockSupabase
    },
    'Imagina! Precisando, estamos sempre à disposição. 😊 [[TICKET_CONCLUIDO]]',
    { allowShortDelay: true, skipLiveRealtime: true }
  );

  assert.equal(sendRes.sent, true);
  assert.equal(sendRes.hadTopicCompletedTag, true);
  assert.equal(sentWhatsAppPayloads.length, 1);
  assert.equal(
    sentWhatsAppPayloads[0].content.text.includes('TICKET_CONCLUIDO'),
    false,
    'Customer WhatsApp message MUST NEVER contain [[TICKET_CONCLUIDO]]'
  );
  const savedBotMsg = mockSupabase.db.messages.find((m) => m.whatsapp_message_id === 'WA-MSG-TAG-1');
  assert.ok(savedBotMsg);
  assert.equal(savedBotMsg.text_content.includes('TICKET_CONCLUIDO'), false);
  assert.equal(
    mockSupabase.db.conversations[0].last_message_preview.includes('TICKET_CONCLUIDO'),
    false
  );
  assert.equal(savedBotMsg.raw_payload.topic_completed_tag, true);

  // 2C. Post-reply resolution executes cleanly when quiet, AND aborts on inbound race!
  const mgr = new TicketAutoResolveManager({
    supabase: mockSupabase,
    realtime: { publishInboxEvent: async () => true }
  });

  let fakeInboundSeq = 10;
  const fakeCoordinator = {
    getInboundSeq: () => fakeInboundSeq
  };

  // Race 1: Customer sends a new message BEFORE the post-reply timer fires -> MUST ABORT!
  const racePromise = mgr.schedulePostReplyResolve({
    tenantId,
    instanceId,
    conversationId: convId,
    contactId,
    key: convId,
    expectedInboundSeq: 10,
    outgoingBotReply: sendRes.cleanText,
    subRule: 'farewell_and_thanks',
    reasonLabel: 'Assunto finalizado',
    turnCoordinator: fakeCoordinator,
    supabaseClient: mockSupabase,
    delayMs: 40
  });
  fakeInboundSeq = 11; // Simulate new inbound message arriving 5ms later!
  const raceOutcome = await racePromise;
  assert.equal(raceOutcome.resolved, false);
  assert.equal(raceOutcome.reason, 'aborted_new_inbound_seq');
  assert.equal(mockSupabase.db.conversations[0].status, 'bot', 'Conversation must stay open on inbound race');

  // Quiet turn: No new inbound message arrives -> resolves cleanly!
  const quietOutcome = await mgr.schedulePostReplyResolve({
    tenantId,
    instanceId,
    conversationId: convId,
    contactId,
    key: convId,
    expectedInboundSeq: 11,
    outgoingBotReply: sendRes.cleanText,
    subRule: 'farewell_and_thanks',
    reasonLabel: 'Assunto finalizado',
    turnCoordinator: fakeCoordinator,
    supabaseClient: mockSupabase,
    delayMs: 25
  });
  assert.equal(quietOutcome.resolved, true);
  assert.equal(mockSupabase.db.conversations[0].status, 'resolved');
  mgr.stop();
});

test('3. Rule B Inactivity Sweep: Food 15m default vs B2B 60m default vs per-inbox overrides & multi-node lease ownership', async () => {
  const now = new Date('2026-12-20T18:00:00.000Z');
  const minsAgoIso = (m) => new Date(now.getTime() - m * 60 * 1000).toISOString();

  // Verify domain-aware pure config defaults
  const foodCfg = resolveEffectiveTicketAutoResolveConfig({ selectedCategory: 'gastronomia' }, 'inst-food-1');
  assert.equal(foodCfg.preset, 'fast_food');
  assert.equal(foodCfg.inactivity_minutes, 15);

  const b2bCfg = resolveEffectiveTicketAutoResolveConfig(
    { selectedCategory: 'tecnologia', siteUrl: 'https://xpointsolucoes.com.br' },
    'inst-b2b-1'
  );
  assert.equal(b2bCfg.preset, 'b2b_commercial');
  assert.equal(b2bCfg.inactivity_minutes, 60);

  const overrideCustomCfg = resolveEffectiveTicketAutoResolveConfig(
    {
      selectedCategory: 'gastronomia',
      ticket_auto_resolve: {
        enabled: true,
        inactivity_minutes: 15,
        inbox_overrides: {
          'inst-fast': { mode: 'custom', inactivity_minutes: 5 },
          'inst-off': { mode: 'disabled' }
        }
      }
    },
    'inst-fast'
  );
  assert.equal(overrideCustomCfg.inactivity_minutes, 5);

  const overrideOffCfg = resolveEffectiveTicketAutoResolveConfig(
    {
      selectedCategory: 'gastronomia',
      ticket_auto_resolve: {
        enabled: true,
        inbox_overrides: { 'inst-off': { mode: 'disabled' } }
      }
    },
    'inst-off'
  );
  assert.equal(overrideOffCfg.enabled, false);

  // Full background sweep across Food (15m), B2B (60m), Disabled inbox, and Other-Node leased inbox
  const mockSupabase = createStrictMockSupabase({
    companies: [
      { id: 'tenant-food', name: 'Burguer Plus', settings: { selectedCategory: 'gastronomia' } },
      {
        id: 'tenant-b2b',
        name: 'X-Point Soluções',
        settings: {
          selectedCategory: 'tecnologia',
          ticket_auto_resolve: {
            enabled: true,
            preset: 'b2b_commercial',
            inactivity_minutes: 60,
            inbox_overrides: {
              'inst-b2b-support-disabled': { mode: 'disabled' }
            }
          }
        }
      }
    ],
    contacts: [
      { id: 'c-food-10m', tenant_id: 'tenant-food', name: 'João 10m', is_blocked: false },
      { id: 'c-food-18m', tenant_id: 'tenant-food', name: 'Maria 18m', is_blocked: false },
      { id: 'c-b2b-25m', tenant_id: 'tenant-b2b', name: 'Lead B2B 25m', is_blocked: false },
      { id: 'c-b2b-65m', tenant_id: 'tenant-b2b', name: 'Lead B2B 65m', is_blocked: false },
      { id: 'c-b2b-off', tenant_id: 'tenant-b2b', name: 'Suporte Off 90m', is_blocked: false },
      { id: 'c-other-node', tenant_id: 'tenant-food', name: 'Outro Node 40m', is_blocked: false }
    ],
    conversations: [
      {
        id: 'conv-food-10m',
        tenant_id: 'tenant-food',
        contact_id: 'c-food-10m',
        instance_id: 'inst-leased',
        status: 'bot',
        ai_paused: false,
        last_message_at: minsAgoIso(10)
      },
      {
        id: 'conv-food-18m',
        tenant_id: 'tenant-food',
        contact_id: 'c-food-18m',
        instance_id: 'inst-leased',
        status: 'bot',
        ai_paused: false,
        last_message_at: minsAgoIso(18)
      },
      {
        id: 'conv-b2b-25m',
        tenant_id: 'tenant-b2b',
        contact_id: 'c-b2b-25m',
        instance_id: 'inst-leased',
        status: 'bot',
        ai_paused: false,
        last_message_at: minsAgoIso(25)
      },
      {
        id: 'conv-b2b-65m',
        tenant_id: 'tenant-b2b',
        contact_id: 'c-b2b-65m',
        instance_id: 'inst-leased',
        status: 'bot',
        ai_paused: false,
        last_message_at: minsAgoIso(65)
      },
      {
        id: 'conv-b2b-off',
        tenant_id: 'tenant-b2b',
        contact_id: 'c-b2b-off',
        instance_id: 'inst-b2b-support-disabled',
        status: 'bot',
        ai_paused: false,
        last_message_at: minsAgoIso(90)
      },
      {
        id: 'conv-other-node',
        tenant_id: 'tenant-food',
        contact_id: 'c-other-node',
        instance_id: 'inst-foreign-node',
        status: 'bot',
        ai_paused: false,
        last_message_at: minsAgoIso(40)
      }
    ],
    messages: [
      { conversation_id: 'conv-food-10m', sender_type: 'bot', direction: 'outbound', text_content: 'Segue o cardápio!', timestamp: minsAgoIso(10) },
      { conversation_id: 'conv-food-18m', sender_type: 'bot', direction: 'outbound', text_content: 'Segue o cardápio!', timestamp: minsAgoIso(18) },
      { conversation_id: 'conv-b2b-25m', sender_type: 'bot', direction: 'outbound', text_content: 'Qual o segmento do seu restaurante?', timestamp: minsAgoIso(25) },
      { conversation_id: 'conv-b2b-65m', sender_type: 'bot', direction: 'outbound', text_content: 'Qual o segmento do seu restaurante?', timestamp: minsAgoIso(65) },
      { conversation_id: 'conv-b2b-off', sender_type: 'bot', direction: 'outbound', text_content: 'Ticket em análise.', timestamp: minsAgoIso(90) },
      { conversation_id: 'conv-other-node', sender_type: 'bot', direction: 'outbound', text_content: 'Olá!', timestamp: minsAgoIso(40) }
    ]
  });

  const prevLocalDev = process.env.IS_LOCAL_DEV;
  const prevDisable = process.env.DISABLE_AUTO_START_SESSIONS;
  const prevAppEnv = process.env.APP_ENV;
  process.env.IS_LOCAL_DEV = 'false';
  process.env.DISABLE_AUTO_START_SESSIONS = 'false';
  process.env.APP_ENV = 'production';

  try {
    const mgr = new TicketAutoResolveManager({
      supabase: mockSupabase,
      realtime: { publishInboxEvent: async () => true },
      hasActiveSessionLeaseFn: async ({ instanceId }) => instanceId !== 'inst-foreign-node'
    });

    const sweepRes = await mgr.runSweep({ now });
    assert.equal(sweepRes.resolved, 2);
    const resolvedIds = sweepRes.items.map((i) => i.conversationId).sort();
    assert.deepEqual(resolvedIds, ['conv-b2b-65m', 'conv-food-18m']);

    // Verify untouched conversations stayed 'bot'
    const byId = Object.fromEntries(mockSupabase.db.conversations.map((c) => [c.id, c.status]));
    assert.equal(byId['conv-food-10m'], 'bot');
    assert.equal(byId['conv-food-18m'], 'resolved');
    assert.equal(byId['conv-b2b-25m'], 'bot');
    assert.equal(byId['conv-b2b-65m'], 'resolved');
    assert.equal(byId['conv-b2b-off'], 'bot');
    assert.equal(byId['conv-other-node'], 'bot');

    mgr.stop();
  } finally {
    if (prevLocalDev === undefined) delete process.env.IS_LOCAL_DEV;
    else process.env.IS_LOCAL_DEV = prevLocalDev;
    if (prevDisable === undefined) delete process.env.DISABLE_AUTO_START_SESSIONS;
    else process.env.DISABLE_AUTO_START_SESSIONS = prevDisable;
    if (prevAppEnv === undefined) delete process.env.APP_ENV;
    else process.env.APP_ENV = prevAppEnv;
  }
});

test('4. All 8 Safety Gates, IS_LOCAL_DEV suspension, and Atomic CAS idempotency', async () => {
  resetGastrofoodFirewallStateForTests();
  resetCourierCustomerBridgeCacheForTests();
  resetCourierRosterCacheForTests();
  resetPdvKdsLifecycleCacheForTests();

  const now = new Date('2026-12-20T18:00:00.000Z');
  const minsAgoIso = (m) => new Date(now.getTime() - m * 60 * 1000).toISOString();
  const baseConv = {
    id: 'conv-gate',
    tenant_id: 'tenant-bp',
    contact_id: 'contact-gate',
    instance_id: 'inst-bp',
    status: 'bot',
    ai_paused: false,
    unread_count: 0,
    last_message_at: minsAgoIso(25)
  };
  const baseContact = {
    id: 'contact-gate',
    tenant_id: 'tenant-bp',
    phone: '5511977776666',
    bot_status: 'active',
    bot_paused_until: null,
    is_blocked: false,
    customer_profile: {}
  };
  const botMsg25mAgo = {
    sender_type: 'bot',
    direction: 'outbound',
    text_content: 'Por nada! Tenha uma ótima noite!',
    timestamp: minsAgoIso(25)
  };

  // Gate 4 HARD INVARIANT: Client is last speaker (even 180 minutes ago!) -> NEVER RESOLVE!
  const g4Client = evaluateAutoResolveEligibility({
    rule: 'inactivity',
    conversation: baseConv,
    contact: baseContact,
    recentMessages: [
      botMsg25mAgo,
      {
        sender_type: 'client',
        direction: 'inbound',
        text_content: 'Vocês têm bacon extra?',
        timestamp: minsAgoIso(20)
      }
    ],
    now
  });
  assert.equal(g4Client.eligible, false);
  assert.equal(g4Client.gate, 4);
  assert.equal(g4Client.reason, 'client_is_last_speaker');

  // Gate 2: Snoozed conversation & Blocked contact
  const g2Snoozed = evaluateAutoResolveEligibility({
    rule: 'inactivity',
    conversation: { ...baseConv, snoozed_until: new Date(now.getTime() + 3600000).toISOString() },
    contact: baseContact,
    recentMessages: [botMsg25mAgo],
    now
  });
  assert.equal(g2Snoozed.eligible, false);
  assert.equal(g2Snoozed.gate, 2);

  const g2Blocked = evaluateAutoResolveEligibility({
    rule: 'inactivity',
    conversation: baseConv,
    contact: { ...baseContact, is_blocked: true },
    recentMessages: [botMsg25mAgo],
    now
  });
  assert.equal(g2Blocked.eligible, false);
  assert.equal(g2Blocked.gate, 2);

  // Gate 3: In-flight AutomationWorker job
  const fakeWorker = {
    pendingJobs: new Map([['inst-bp:5511977776666@s.whatsapp.net', { cancelled: false, params: { conversationId: 'conv-gate' } }]]),
    pendingHandoffConvs: new Set()
  };
  const g3InFlight = evaluateAutoResolveEligibility({
    rule: 'inactivity',
    conversation: baseConv,
    contact: baseContact,
    recentMessages: [botMsg25mAgo],
    AutomationWorkerRef: fakeWorker,
    now
  });
  assert.equal(g3InFlight.eligible, false);
  assert.equal(g3InFlight.gate, 3);

  // Gate 5: Human pause / handoff announcement ("vou chamar um atendente")
  const g5Paused = evaluateAutoResolveEligibility({
    rule: 'inactivity',
    conversation: { ...baseConv, ai_paused: true, status: 'open' },
    contact: baseContact,
    recentMessages: [botMsg25mAgo],
    now
  });
  assert.equal(g5Paused.eligible, false);
  assert.equal(g5Paused.gate, 5);

  const g5HandoffMsg = evaluateAutoResolveEligibility({
    rule: 'inactivity',
    conversation: baseConv,
    contact: baseContact,
    recentMessages: [
      {
        sender_type: 'bot',
        direction: 'outbound',
        text_content: 'Entendi! Vou chamar um atendente humano para te ajudar agora.',
        timestamp: minsAgoIso(25)
      }
    ],
    now
  });
  assert.equal(g5HandoffMsg.eligible, false);
  assert.equal(g5HandoffMsg.gate, 5);

  // Gate 5 + Gate 4 Opt-in: Human operator replied 50m ago with `apply_inactivity_to_human_replies: true` (`human_inactivity_minutes: 45`) -> ALLOWED & unpauses AI!
  const g5HumanOptIn = evaluateAutoResolveEligibility({
    rule: 'inactivity',
    companySettings: {
      ticket_auto_resolve: {
        enabled: true,
        inactivity_enabled: true,
        apply_inactivity_to_human_replies: true,
        human_inactivity_minutes: 45
      }
    },
    conversation: { ...baseConv, status: 'open', ai_paused: true },
    contact: baseContact,
    recentMessages: [
      {
        sender_type: 'human',
        direction: 'outbound',
        text_content: '*Ronaldo:* Segue o boleto atualizado, qualquer dúvida me avise!',
        timestamp: minsAgoIso(50)
      }
    ],
    now
  });
  assert.equal(g5HumanOptIn.eligible, true);

  // Gate 6: Pending PIX within 35m grace window (chat link / EMV AND GastroFood in-memory pending Pix)
  const g6PixChat = evaluateAutoResolveEligibility({
    rule: 'inactivity',
    conversation: baseConv,
    contact: baseContact,
    recentMessages: [
      {
        sender_type: 'bot',
        direction: 'outbound',
        text_content: 'Pague via Pix Copia e Cola: 00020126580014br.gov.bcb.pix0136abcdef1234567890 — aguardando pagamento!',
        timestamp: minsAgoIso(20)
      }
    ],
    now
  });
  assert.equal(g6PixChat.eligible, false);
  assert.equal(g6PixChat.gate, 6);

  // Once PDV prep confirmation arrives AFTER Pix prompt, Gate 6 unblocks!
  const g6PixPaid = evaluateAutoResolveEligibility({
    rule: 'inactivity',
    conversation: baseConv,
    contact: baseContact,
    recentMessages: [
      {
        sender_type: 'bot',
        direction: 'outbound',
        text_content: 'Pague via Pix: https://chat-boot-theta.vercel.app/pix/ABC1234',
        timestamp: minsAgoIso(30)
      },
      {
        sender_type: 'automation',
        direction: 'outbound',
        text_content: '✨ *SEU PEDIDO ESTÁ SENDO PREPARADO!* ✨',
        timestamp: minsAgoIso(20)
      }
    ],
    now
  });
  assert.equal(g6PixPaid.eligible, true);

  recordPendingGastrofoodPixOrder({
    tenantId: 'tenant-bp',
    conversationId: 'conv-gate',
    phone: '5511977776666',
    cdPedido: '99123',
    status: 1
  });
  const g6PixMem = evaluateAutoResolveEligibility({
    rule: 'inactivity',
    conversation: baseConv,
    contact: baseContact,
    recentMessages: [botMsg25mAgo],
    now: new Date()
  });
  assert.equal(g6PixMem.eligible, false);
  assert.equal(g6PixMem.gate, 6);
  resetGastrofoodFirewallStateForTests();

  // Gate 7: Active Motoboy-Customer GPS bridge & Active Shift Courier with active_deliveries_count > 0
  const g7Bridge = evaluateAutoResolveEligibility({
    rule: 'inactivity',
    conversation: baseConv,
    contact: {
      ...baseContact,
      customer_profile: {
        active_order: { stage: 'SAIU_PARA_ENTREGA' },
        active_delivery_bridge: {
          bridge_id: 'br-1',
          status: 'AWAITING_CUSTOMER',
          role: 'customer',
          expires_at: new Date(now.getTime() + 15 * 60000).toISOString()
        }
      }
    },
    recentMessages: [botMsg25mAgo],
    now
  });
  assert.equal(g7Bridge.eligible, false);
  assert.equal(g7Bridge.gate, 7);

  const g7Courier = evaluateAutoResolveEligibility({
    rule: 'inactivity',
    conversation: baseConv,
    contact: {
      ...baseContact,
      customer_profile: {
        courier_profile: {
          is_courier: true,
          last_kds_ping_at: minsAgoIso(30),
          active_deliveries_count: 2
        }
      }
    },
    recentMessages: [botMsg25mAgo],
    now
  });
  assert.equal(g7Courier.eligible, false);
  assert.equal(g7Courier.gate, 7);

  // Gate 8: Post-delivery complaint (`has_post_delivery_issue: true`) & Rule A open question `?`
  const g8Complaint = evaluateAutoResolveEligibility({
    rule: 'inactivity',
    conversation: baseConv,
    contact: {
      ...baseContact,
      customer_profile: {
        active_order: {
          stage: 'CONCLUIDO',
          has_post_delivery_issue: true,
          updated_at: minsAgoIso(20)
        }
      }
    },
    recentMessages: [botMsg25mAgo],
    now
  });
  assert.equal(g8Complaint.eligible, false);
  assert.equal(g8Complaint.gate, 8);

  const g8OpenQuestion = evaluateAutoResolveEligibility({
    rule: 'topic_completion',
    subRule: 'farewell_and_thanks',
    conversation: baseConv,
    contact: baseContact,
    recentMessages: [botMsg25mAgo],
    outgoingBotReply: 'Por nada! Gostaria de adicionar uma bebida gelada ao pedido?',
    now
  });
  assert.equal(g8OpenQuestion.eligible, false);
  assert.equal(g8OpenQuestion.gate, 8);

  // IS_LOCAL_DEV suspension check
  const prevLocal = process.env.IS_LOCAL_DEV;
  process.env.IS_LOCAL_DEV = 'true';
  try {
    const localMgr = new TicketAutoResolveManager();
    assert.equal(localMgr.start(), false);
    const localSweep = await localMgr.runSweep();
    assert.equal(localSweep.suspended, true);
    assert.equal(localSweep.swept, 0);
  } finally {
    if (prevLocal === undefined) delete process.env.IS_LOCAL_DEV;
    else process.env.IS_LOCAL_DEV = prevLocal;
  }

  // Atomic CAS idempotency: second call on already-resolved conversation (or lost CAS race) inserts ZERO duplicate system messages!
  const casSupabase = createStrictMockSupabase({
    conversations: [{ ...baseConv, ai_paused: true }],
    messages: [botMsg25mAgo]
  });

  casSupabase.forceNextCasConflict();
  const lostCasRes = await resolveConversationAutomatically({
    supabase: casSupabase,
    realtime: { publishInboxEvent: async () => true },
    conversation: casSupabase.db.conversations[0],
    contact: baseContact,
    rule: 'inactivity',
    idleMinutes: 25,
    now
  });
  assert.equal(lostCasRes.resolved, false);
  assert.equal(lostCasRes.reason, 'cas_conflict_already_transitioned');
  assert.equal(
    casSupabase.db.messages.filter((m) => m.sender_type === 'system').length,
    0,
    'Lost CAS race must NOT insert orphan system message'
  );

  // First real CAS wins, second call sees status='resolved' and loses CAS cleanly
  const firstWin = await resolveConversationAutomatically({
    supabase: casSupabase,
    realtime: { publishInboxEvent: async () => true },
    conversation: casSupabase.db.conversations[0],
    contact: baseContact,
    rule: 'inactivity',
    idleMinutes: 25,
    now
  });
  assert.equal(firstWin.resolved, true);
  assert.equal(casSupabase.db.conversations[0].ai_paused, false, 'unpause_ai_on_resolve must unpause AI');

  const secondDuplicate = await resolveConversationAutomatically({
    supabase: casSupabase,
    realtime: { publishInboxEvent: async () => true },
    conversation: { ...baseConv, status: 'bot' }, // Stale caller snapshot still says 'bot', DB is already 'resolved'
    contact: baseContact,
    rule: 'inactivity',
    idleMinutes: 25,
    now
  });
  assert.equal(secondDuplicate.resolved, false);
  assert.equal(
    casSupabase.db.messages.filter((m) => m.sender_type === 'system').length,
    1,
    'Must never double-insert system messages'
  );
});

test('5. HTTP API Gateway `/v1/tickets/auto-resolve` (auth guard, dryRun preview vs live sweep-now, reload-cache) & PDV_ORDER_COMPLETED hook', async () => {
  const tenantBp = '9057ca36-0b29-4fe5-89fb-be5e13387030';
  const tenantOther = '88888888-8888-4888-8888-888888888888';
  const instBp = 'bbf0e8d4-d9e5-4eb9-934a-dd76f09e29aa';

  const thirtyMinsAgo = new Date(Date.now() - 30 * 60 * 1000).toISOString();

  const mockSupabase = createStrictMockSupabase({
    authTokens: {
      'jwt-bp-owner': { id: 'user-bp', email: 'gestor@burguerplus.com.br' },
      'jwt-intruder': { id: 'user-other', email: 'intruder@othercompany.com' }
    },
    companies: [
      {
        id: tenantBp,
        name: 'Burguer Plus',
        email: 'gestor@burguerplus.com.br',
        settings: { selectedCategory: 'gastronomia' }
      },
      {
        id: tenantOther,
        name: 'Outra Empresa',
        email: 'intruder@othercompany.com',
        settings: {}
      }
    ],
    contacts: [
      {
        id: 'c-terezinha',
        tenant_id: tenantBp,
        instance_id: instBp,
        name: 'Terezinha 😄',
        phone: '5511999874692',
        is_blocked: false
      },
      {
        id: 'c-waiting-client',
        tenant_id: tenantBp,
        instance_id: instBp,
        name: 'Cliente Aguardando',
        phone: '5511911112222',
        is_blocked: false
      },
      {
        id: 'c-pdv-done',
        tenant_id: tenantBp,
        instance_id: instBp,
        name: 'Carlos Pedido Concluído',
        phone: '5511933334444',
        is_blocked: false,
        customer_profile: {}
      }
    ],
    conversations: [
      {
        id: 'conv-terezinha',
        tenant_id: tenantBp,
        contact_id: 'c-terezinha',
        instance_id: instBp,
        status: 'bot',
        ai_paused: false,
        unread_count: 0,
        last_message_at: thirtyMinsAgo
      },
      {
        id: 'conv-waiting',
        tenant_id: tenantBp,
        contact_id: 'c-waiting-client',
        instance_id: instBp,
        status: 'bot',
        ai_paused: false,
        unread_count: 1,
        last_message_at: thirtyMinsAgo
      },
      {
        id: 'conv-pdv-done',
        tenant_id: tenantBp,
        contact_id: 'c-pdv-done',
        instance_id: instBp,
        status: 'bot',
        ai_paused: false,
        unread_count: 0,
        last_message_at: new Date().toISOString()
      }
    ],
    chat_tickets: [
      { id: 10491, tenant_id: tenantBp, contact_id: 'c-terezinha', status: 'open', closed_at: null },
      { id: 10492, tenant_id: tenantBp, contact_id: 'c-pdv-done', status: 'open', closed_at: null }
    ],
    messages: [
      {
        id: 'm-t1',
        conversation_id: 'conv-terezinha',
        sender_type: 'bot',
        direction: 'outbound',
        text_content: 'Tenha um ótimo domingo! Qualquer coisa, é só chamar por aqui. 😊',
        timestamp: thirtyMinsAgo
      },
      {
        id: 'm-w1',
        conversation_id: 'conv-waiting',
        sender_type: 'client',
        direction: 'inbound',
        text_content: 'Oi, ainda estão abertos?',
        timestamp: thirtyMinsAgo
      }
    ]
  });

  const broadcasts = [];
  const mockRealtime = {
    async publishInboxEvent(tId, event, payload) {
      broadcasts.push({ tId, event, payload });
      return true;
    }
  };

  const mgr = new TicketAutoResolveManager({
    supabase: mockSupabase,
    realtime: mockRealtime
  });

  const app = express();
  app.use(express.json());
  const router = createTicketAutoResolveRouter({
    supabaseClient: mockSupabase,
    realtimeClient: mockRealtime,
    manager: mgr
  });
  app.use('/api/v1/tickets/auto-resolve', router);
  app.use('/api/tickets/auto-resolve', router);

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // 5A. Missing auth -> 401
    const unauthRes = await fetch(`${baseUrl}/api/v1/tickets/auto-resolve/sweep-now`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tenantId: tenantBp, dryRun: true })
    });
    assert.equal(unauthRes.status, 401);

    // 5B. Cross-tenant intruder JWT -> 403
    const crossTenantRes = await fetch(`${baseUrl}/api/v1/tickets/auto-resolve/sweep-now`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer jwt-intruder'
      },
      body: JSON.stringify({ tenantId: tenantBp, dryRun: true })
    });
    assert.equal(crossTenantRes.status, 403);

    // 5C. Reload cache -> 200 `{ ok: true, tenantId }`
    const reloadRes = await fetch(`${baseUrl}/api/v1/tickets/auto-resolve/reload-cache`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer jwt-bp-owner'
      },
      body: JSON.stringify({ tenantId: tenantBp })
    });
    assert.equal(reloadRes.status, 200);
    const reloadJson = await reloadRes.json();
    assert.deepEqual(reloadJson, { ok: true, tenantId: tenantBp });

    // 5D. `sweep-now` with `dryRun: true` -> previews ONLY Terezinha (excludes client-last-speaker!), 0 DB mutations
    const dryRes = await fetch(`${baseUrl}/api/v1/tickets/auto-resolve/sweep-now`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer jwt-bp-owner'
      },
      body: JSON.stringify({ tenantId: tenantBp, dryRun: true, lookbackHours: 72 })
    });
    assert.equal(dryRes.status, 200);
    const dryJson = await dryRes.json();
    assert.equal(dryJson.ok, true);
    assert.equal(dryJson.dryRun, true);
    assert.equal(dryJson.scannedCount, 3);
    assert.equal(dryJson.eligibleCount, 1);
    assert.equal(dryJson.resolvedCount, 0);
    assert.equal(dryJson.items.length, 1);
    assert.equal(dryJson.items[0].conversationId, 'conv-terezinha');
    assert.equal(dryJson.items[0].contactName, 'Terezinha 😄');
    assert.equal(
      mockSupabase.db.conversations.find((c) => c.id === 'conv-terezinha').status,
      'bot',
      'dryRun: true must NOT mutate conversation status'
    );

    // 5E. `sweep-now` with `dryRun: false` -> resolves Terezinha immediately, keeps waiting client untouched
    const liveRes = await fetch(`${baseUrl}/api/tickets/auto-resolve/sweep-now`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer jwt-bp-owner'
      },
      body: JSON.stringify({ tenantId: tenantBp, dryRun: false })
    });
    assert.equal(liveRes.status, 200);
    const liveJson = await liveRes.json();
    assert.equal(liveJson.ok, true);
    assert.equal(liveJson.dryRun, false);
    assert.equal(liveJson.eligibleCount, 1);
    assert.equal(liveJson.resolvedCount, 1);
    assert.equal(
      mockSupabase.db.conversations.find((c) => c.id === 'conv-terezinha').status,
      'resolved'
    );
    assert.equal(
      mockSupabase.db.conversations.find((c) => c.id === 'conv-waiting').status,
      'bot'
    );
    assert.equal(
      mockSupabase.db.chat_tickets.find((t) => t.id === 10491).status,
      'resolved'
    );

    // 5F. `PDV_ORDER_COMPLETED` (`🎉 *SEU PEDIDO FOI CONCLUÍDO* 🎉`) via `processPdvKdsLifecycleEvent`
    ticketAutoResolveManager.configure({
      supabase: mockSupabase,
      realtime: mockRealtime
    });
    ticketAutoResolveManager.invalidateTenantCache(tenantBp);

    const pdvLifecycleRes = await processPdvKdsLifecycleEvent({
      supabase: mockSupabase,
      realtime: mockRealtime,
      tenantId: tenantBp,
      instanceId: instBp,
      conversationId: 'conv-pdv-done',
      contactId: 'c-pdv-done',
      text: '🎉 *SEU PEDIDO FOI CONCLUÍDO* 🎉\n*Pedido N°:* 14500\n🖊️ *Avalie sua experiência*\nObrigado pela preferência!',
      timestamp: new Date()
    });

    assert.equal(pdvLifecycleRes.handled, true);
    assert.equal(pdvLifecycleRes.kind, 'PDV_ORDER_COMPLETED');
    assert.equal(pdvLifecycleRes.autoResolveResult?.resolved, true);
    assert.equal(
      mockSupabase.db.conversations.find((c) => c.id === 'conv-pdv-done').status,
      'resolved'
    );
    assert.equal(
      mockSupabase.db.chat_tickets.find((t) => t.id === 10492).status,
      'resolved'
    );
    assert.ok(
      broadcasts.some(
        (b) => b.event === 'conversation.resolved' && b.payload.conversationId === 'conv-pdv-done'
      )
    );
  } finally {
    mgr.stop();
    ticketAutoResolveManager.resetForTests();
    await new Promise((resolve) => server.close(resolve));
  }
});

test('6. AutomationWorker.generateResponse E2E: injects [[TICKET_CONCLUIDO]] directive for customers (omits in Courier Mode) and strips tag 100% from returned reply while flagging sessionCtx/attribution', async (t) => {
  const originalGetGenAI = AutomationWorker.getGenAI;
  const capturedSystemPrompts = [];

  AutomationWorker.getGenAI = () => ({
    getGenerativeModel(modelOpts = {}) {
      const sys =
        typeof modelOpts.systemInstruction === 'string'
          ? modelOpts.systemInstruction
          : modelOpts.systemInstruction?.parts?.[0]?.text || '';
      capturedSystemPrompts.push(sys);

      const mockReplyObj = {
        response: {
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: 'Ficamos à disposição! Tenha uma excelente semana! 😊 [[TICKET_CONCLUIDO]]'
                  }
                ]
              }
            }
          ],
          functionCalls: () => [],
          text: () => 'Ficamos à disposição! Tenha uma excelente semana! 😊 [[TICKET_CONCLUIDO]]'
        }
      };

      return {
        async generateContent() {
          return mockReplyObj;
        },
        startChat() {
          return {
            async sendMessage() {
              return mockReplyObj;
            }
          };
        }
      };
    }
  });

  t.after(() => {
    AutomationWorker.getGenAI = originalGetGenAI;
  });

  const todayKey = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(new Date());

  const mockSupabase = createStrictMockSupabase({
    companies: [
      { id: 'tenant-e2e', name: 'Burguer Plus', settings: { selectedCategory: 'gastronomia' } }
    ],
    contacts: [
      {
        id: 'cust-e2e',
        tenant_id: 'tenant-e2e',
        name: 'Terezinha 😄',
        phone: '5511999874692',
        whatsapp_jid: '5511999874692@s.whatsapp.net',
        bot_status: 'active',
        customer_profile: {}
      },
      {
        id: 'courier-e2e',
        tenant_id: 'tenant-e2e',
        name: 'Leo Boy',
        phone: '5511987690289',
        whatsapp_jid: '5511987690289@s.whatsapp.net',
        customer_profile: {
          courier_profile: {
            is_courier: true,
            active_shift_date: todayKey,
            last_kds_ping_at: new Date().toISOString(),
            active_deliveries_count: 0
          }
        }
      }
    ],
    conversations: [
      {
        id: 'conv-cust-e2e',
        tenant_id: 'tenant-e2e',
        contact_id: 'cust-e2e',
        instance_id: 'inst-e2e',
        status: 'bot',
        ai_paused: false
      },
      {
        id: 'conv-courier-e2e',
        tenant_id: 'tenant-e2e',
        contact_id: 'courier-e2e',
        instance_id: 'inst-e2e',
        status: 'bot',
        ai_paused: false
      }
    ]
  });

  let capturedAttr = null;
  let capturedCtx = null;

  const customerReply = await AutomationWorker.generateResponse({
    tenantId: 'tenant-e2e',
    instanceId: 'inst-e2e',
    conversationId: 'conv-cust-e2e',
    contactId: 'cust-e2e',
    jid: '5511999874692@s.whatsapp.net',
    textMessage: 'Muito obrigada pela atenção!',
    botSettings: { id: 'bot-1', name: 'Luna Recepção' },
    supabaseClient: mockSupabase,
    realtimeClient: { publishInboxEvent: async () => true },
    onAttribution: (attr) => {
      capturedAttr = attr;
    },
    onSessionContext: (ctx) => {
      capturedCtx = ctx;
    }
  });

  assert.equal(
    customerReply.includes('TICKET_CONCLUIDO'),
    false,
    'generateResponse output must NEVER expose [[TICKET_CONCLUIDO]]'
  );
  assert.match(customerReply, /excelente semana/i);
  assert.equal(capturedAttr?.topic_completed_tag, true);
  assert.equal(capturedCtx?.topicCompletedByAi, true);
  assert.ok(
    capturedSystemPrompts[0]?.includes('[[TICKET_CONCLUIDO]]'),
    'Customer systemPrompt must include [[TICKET_CONCLUIDO]] instruction'
  );

  // Courier Mode check: systemPrompt MUST NOT include [[TICKET_CONCLUIDO]] and topicCompletedByAi MUST be false!
  capturedSystemPrompts.length = 0;
  let courierCtx = null;
  const courierReply = await AutomationWorker.generateResponse({
    tenantId: 'tenant-e2e',
    instanceId: 'inst-e2e',
    conversationId: 'conv-courier-e2e',
    contactId: 'courier-e2e',
    jid: '5511987690289@s.whatsapp.net',
    textMessage: 'Beleza Luna, valeu!',
    botSettings: { id: 'bot-1', name: 'Luna Recepção' },
    supabaseClient: mockSupabase,
    realtimeClient: { publishInboxEvent: async () => true },
    onSessionContext: (ctx) => {
      courierCtx = ctx;
    }
  });

  assert.equal(courierReply.includes('TICKET_CONCLUIDO'), false);
  assert.equal(courierCtx?.topicCompletedByAi, false);
  if (capturedSystemPrompts.length > 0) {
    assert.equal(
      capturedSystemPrompts[0].includes('[[TICKET_CONCLUIDO]]'),
      false,
      'Courier Mode systemPrompt must omit [[TICKET_CONCLUIDO]] instruction'
    );
  }
});

test('7. Adversarial Regressions (#91): Enviar_texto_separado tag stripping, CRM Copilot outreach tag stripping, pix_grace_minutes 1..1440, B2B companyName inference & tenant_users.settings.google_email auth', async (t) => {
  // 7A. `Enviar_texto_separado` tool call inside `generateResponse` must NEVER send `[[TICKET_CONCLUIDO]]` over sock.sendMessage
  // and must skip empty-after-strip tool sends while preserving `topicCompletedByAi`!
  const originalGetGenAI = AutomationWorker.getGenAI;
  let chatStep = 0;

  AutomationWorker.getGenAI = () => ({
    getGenerativeModel() {
      const nextStepResponse = async () => {
        chatStep += 1;
        if (chatStep === 1) {
          return {
            response: {
              candidates: [{ content: { role: 'model', parts: [{ functionCall: { name: 'Enviar_texto_separado', args: { texto: 'Segue o link da nota fiscal! [[TICKET_CONCLUIDO]]' } } }] } }],
              functionCalls: () => [
                {
                  name: 'Enviar_texto_separado',
                  args: { texto: 'Segue o link da nota fiscal! [[TICKET_CONCLUIDO]]' }
                },
                {
                  name: 'Enviar_texto_separado',
                  args: { texto: '   [[TICKET_CONCLUÍDO]]   ' }
                }
              ],
              text: () => ''
            }
          };
        }
        return {
          response: {
            candidates: [{ content: { role: 'model', parts: [{ text: 'Qualquer dúvida, conte conosco!' }] } }],
            functionCalls: () => [],
            text: () => 'Qualquer dúvida, conte conosco!'
          }
        };
      };

      return {
        generateContent: nextStepResponse,
        startChat() {
          return {
            sendMessage: nextStepResponse
          };
        }
      };
    }
  });

  t.after(() => {
    AutomationWorker.getGenAI = originalGetGenAI;
  });

  const sentSeparateTexts = [];
  const mockSock = {
    ws: { isOpen: true, readyState: 1 },
    user: { id: '5511947758860:1@s.whatsapp.net' },
    async sendMessage(jid, payload) {
      sentSeparateTexts.push({ jid, text: payload?.text });
      return { key: { id: `SEP_${sentSeparateTexts.length}`, fromMe: true, remoteJid: jid } };
    }
  };

  const mockSupabase = createStrictMockSupabase({
    authTokens: {
      'jwt-google-linked-operator': {
        id: 'supa-google-uid-99',
        email: 'operador.google1click@gmail.com'
      }
    },
    companies: [
      {
        id: 'tenant-xpoint-unconfigured',
        name: 'X-Point Soluções',
        settings: {} // selectedCategory unset — must infer B2B from comp.name!
      }
    ],
    tenant_users: [
      {
        id: 'tu-1',
        tenant_id: 'tenant-xpoint-unconfigured',
        user_id: 'legacy-uid-1',
        email: 'operador@xpoint.com.br',
        allowed_companies: ['tenant-xpoint-unconfigured'],
        settings: {
          google_email: 'Operador.Google1Click@gmail.com'
        }
      }
    ],
    contacts: [
      {
        id: 'cust-sep',
        tenant_id: 'tenant-xpoint-unconfigured',
        name: 'Cliente Fiscal',
        phone: '5511966665555',
        whatsapp_jid: '5511966665555@s.whatsapp.net',
        bot_status: 'active',
        customer_profile: {}
      }
    ],
    conversations: [
      {
        id: 'conv-sep',
        tenant_id: 'tenant-xpoint-unconfigured',
        contact_id: 'cust-sep',
        instance_id: 'inst-xp',
        status: 'bot',
        ai_paused: false
      }
    ]
  });

  let sepSessionCtx = null;
  const finalReply = await AutomationWorker.generateResponse({
    tenantId: 'tenant-xpoint-unconfigured',
    instanceId: 'inst-xp',
    conversationId: 'conv-sep',
    contactId: 'cust-sep',
    jid: '5511966665555@s.whatsapp.net',
    textMessage: 'Obrigado pelo envio!',
    botSettings: { id: 'bot-xp', name: 'Luna Comercial' },
    sock: mockSock,
    supabaseClient: mockSupabase,
    realtimeClient: { publishInboxEvent: async () => true },
    onSessionContext: (ctx) => {
      sepSessionCtx = ctx;
    }
  });

  assert.equal(
    sentSeparateTexts.length,
    1,
    'Empty-after-strip Enviar_texto_separado call must be skipped cleanly'
  );
  assert.equal(sentSeparateTexts[0].text, 'Segue o link da nota fiscal!');
  assert.equal(sentSeparateTexts[0].text.includes('TICKET_CONCLU'), false);
  assert.equal(finalReply.includes('TICKET_CONCLU'), false);
  assert.equal(
    sepSessionCtx?.topicCompletedByAi,
    true,
    'Tag emitted in Enviar_texto_separado on valid customer turn must still signal topicCompletedByAi'
  );

  // 7B. CRM Copilot `sanitizeCustomerOutreachReply` & `executeCrmCopilotInteraction` tag stripping
  assert.equal(
    sanitizeCustomerOutreachReply('"[COPILOTO] Olá! Seu pedido já saiu 😊 [[TICKET_CONCLUIDO]]"'),
    'Olá! Seu pedido já saiu 😊'
  );
  assert.equal(
    sanitizeCustomerOutreachReply('Perfeito, encerramos por aqui! [[TICKET_CONCLUÍDO]]'),
    'Perfeito, encerramos por aqui!'
  );

  const copilotSentTexts = [];
  const copilotRes = await executeCrmCopilotInteraction({
    supabase: mockSupabase,
    tenantId: 'tenant-xpoint-unconfigured',
    conversationId: 'conv-sep',
    contactId: 'cust-sep',
    instanceId: 'inst-xp',
    operatorName: 'Ronaldo',
    instructionText: 'Continue o atendimento avisando que está tudo certo',
    deps: {
      generateResponse: async () => 'Tudo certo por aqui, conte conosco! [[TICKET_CONCLUIDO]]',
      sendFinalResponse: async (_params, text) => {
        const stripped = stripAiTopicCompletedTag(text);
        copilotSentTexts.push(stripped.cleanText);
        return { sent: true, cleanText: stripped.cleanText };
      }
    }
  });
  assert.equal(copilotRes.ok, true);
  assert.equal(copilotSentTexts.some((txt) => txt.includes('TICKET_CONCLU')), false);
  const copilotNotesJson = JSON.stringify(copilotRes);
  assert.equal(
    copilotNotesJson.includes('TICKET_CONCLU'),
    false,
    'CRM Copilot response/preview/notes must never quote raw [[TICKET_CONCLUIDO]]'
  );

  // 7C. Config Parity: `pix_grace_minutes` clamps 1..1440, B2B companyName ("X-Point Soluções") infers `b2b_commercial` (`60m` + `resolve_on_pdv_order_completed: false`)
  const pixGrace720 = resolveEffectiveTicketAutoResolveConfig({
    ticket_auto_resolve: { pix_grace_minutes: 720 }
  });
  assert.equal(pixGrace720.pix_grace_minutes, 720);

  const pixGraceOver = resolveEffectiveTicketAutoResolveConfig({
    ticket_auto_resolve: { pix_grace_minutes: 2500 }
  });
  assert.equal(pixGraceOver.pix_grace_minutes, 1440);

  const xpointByNameCfg = resolveEffectiveTicketAutoResolveConfig(
    {},
    'inst-xp',
    null,
    'X-Point Soluções'
  );
  assert.equal(xpointByNameCfg.preset, 'b2b_commercial');
  assert.equal(xpointByNameCfg.inactivity_minutes, 60);
  assert.equal(xpointByNameCfg.resolve_on_pdv_order_completed, false);

  const mgr = new TicketAutoResolveManager({ supabase: mockSupabase });
  const fetchedCtx = await mgr._getTenantContext('tenant-xpoint-unconfigured', {
    supabaseClient: mockSupabase,
    forceRefresh: true
  });
  assert.equal(fetchedCtx.companyName, 'X-Point Soluções');
  const resolvedFromDbCtx = resolveEffectiveTicketAutoResolveConfig(
    fetchedCtx.companySettings,
    'inst-xp',
    fetchedCtx.domainCaps,
    fetchedCtx.companyName
  );
  assert.equal(resolvedFromDbCtx.preset, 'b2b_commercial');
  assert.equal(resolvedFromDbCtx.inactivity_minutes, 60);
  assert.equal(resolvedFromDbCtx.resolve_on_pdv_order_completed, false);
  mgr.stop();

  // 7D. 1-Click Google-linked `tenant_users.settings.google_email` authorization
  const authCheck = await verifyTicketAutoResolveTenantAccess({
    req: {
      headers: {
        authorization: 'Bearer jwt-google-linked-operator'
      }
    },
    targetTenantId: 'tenant-xpoint-unconfigured',
    supabaseClient: mockSupabase
  });
  assert.equal(authCheck.ok, true);
  assert.equal(authCheck.authMethod, 'jwt-tenant-user');
});


