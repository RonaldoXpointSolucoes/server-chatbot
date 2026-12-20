import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  extractTextFromMessage,
  extractTypeFromMessage,
  extractLocationCoordsFromRawPayload
} from '../src/event-processor/helpers.js';

import {
  classifyPdvKdsAutomationMessage,
  processPdvKdsLifecycleEvent,
  detectPostDeliveryComplaint,
  handlePostDeliveryComplaintEscalation,
  resetPdvKdsLifecycleCacheForTests
} from '../src/automation-worker/pdv-kds-lifecycle.js';

import {
  matchCourierFromRoster,
  enrollOrUpdateCourierFromKdsPing,
  correlateCourierForDispatch,
  isActiveShiftCourier,
  evaluateCourierOperationalRouting,
  resetCourierRosterCacheForTests
} from '../src/automation-worker/courier-roster-service.js';

import {
  handleCourierInboundOperationalTurn,
  handleCustomerToCourierBridgeLegB,
  buildCourierOperationalSystemPrompt,
  resetCourierCustomerBridgeCacheForTests
} from '../src/automation-worker/courier-customer-bridge.js';

import {
  extractSameDayOrdersFromMessages,
  buildSameDayOrderContextPromptSection
} from '../src/automation-worker/same-day-order-context.js';

import {
  computeDesiredContactAutoLabels,
  extractPdvOrderStatsFromMessages
} from '../src/automation-worker/contact-auto-labels.js';

import {
  resetCrmNoteDedupCacheForTests
} from '../src/automation-worker/crm-internal-note-helper.js';

import { EventProcessor } from '../src/event-processor/index.js';
import AutomationWorker from '../src/automation-worker/agent.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

/**
 * In-memory relational Supabase mock supporting contacts, conversations, messages,
 * tenant_labels, conversation_labels, contact_notes, whatsapp_instances, and wa_incoming_messages.
 */
function createInMemorySupabase(initial = {}) {
  const db = {
    contacts: [...(initial.contacts || [])],
    conversations: [...(initial.conversations || [])],
    messages: [...(initial.messages || [])],
    tenant_labels: [...(initial.tenant_labels || [])],
    conversation_labels: [...(initial.conversation_labels || [])],
    contact_notes: [...(initial.contact_notes || [])],
    whatsapp_instances: [...(initial.whatsapp_instances || [{ id: 'inst-bp', tenant_id: 'tenant-bp', settings: {} }])],
    wa_incoming_messages: [],
    wa_outgoing_messages: []
  };

  let idSeq = 1;

  function makeQuery(tableName) {
    let op = 'select';
    let payloadData = null;
    let upsertOpts = {};
    const filters = [];
    let orderCol = null;
    let orderAsc = true;
    let limitCount = null;

    const applyFilters = (rows) =>
      rows.filter((row) => filters.every((fn) => fn(row)));

    const execute = async () => {
      const table = db[tableName] || (db[tableName] = []);

      if (op === 'insert') {
        const arr = Array.isArray(payloadData) ? payloadData : [payloadData];
        const inserted = arr.map((item) => {
          const clone = {
            id: item.id || `${tableName}-${idSeq++}`,
            ...item
          };
          table.push(clone);
          return clone;
        });
        return { data: inserted, error: null };
      }

      if (op === 'upsert') {
        const arr = Array.isArray(payloadData) ? payloadData : [payloadData];
        const conflictCols = String(upsertOpts.onConflict || 'id')
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
        const upserted = arr.map((item) => {
          const idx = table.findIndex((r) =>
            conflictCols.every((col) => r[col] !== undefined && r[col] === item[col])
          );
          if (idx >= 0) {
            table[idx] = { ...table[idx], ...item };
            return table[idx];
          }
          const created = { id: item.id || `${tableName}-${idSeq++}`, ...item };
          table.push(created);
          return created;
        });
        return { data: upserted, error: null };
      }

      if (op === 'update') {
        const matched = applyFilters(table);
        for (const row of matched) {
          Object.assign(row, payloadData);
        }
        return { data: matched, error: null };
      }

      if (op === 'delete') {
        const toRemove = new Set(applyFilters(table));
        db[tableName] = table.filter((r) => !toRemove.has(r));
        return { data: [...toRemove], error: null };
      }

      // select
      let res = [...applyFilters(table)];
      if (orderCol) {
        res.sort((a, b) => {
          const va = String(a?.[orderCol] ?? '');
          const vb = String(b?.[orderCol] ?? '');
          return orderAsc ? va.localeCompare(vb) : vb.localeCompare(va);
        });
      }
      if (typeof limitCount === 'number') {
        res = res.slice(0, limitCount);
      }
      return { data: res, error: null };
    };

    const builder = {
      select() {
        return builder;
      },
      insert(rows) {
        op = 'insert';
        payloadData = rows;
        return builder;
      },
      upsert(rows, opts = {}) {
        op = 'upsert';
        payloadData = rows;
        upsertOpts = opts;
        return builder;
      },
      update(patch) {
        op = 'update';
        payloadData = patch;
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
      not(col, operator, val) {
        if (operator === 'is' && val === null) {
          filters.push((r) => r?.[col] !== null && r?.[col] !== undefined);
        }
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
      ilike(col, pattern) {
        const regexStr = String(pattern || '')
          .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
          .replace(/%/g, '.*');
        const re = new RegExp(`^${regexStr}$`, 'is');
        filters.push((r) => re.test(String(r?.[col] || '')));
        return builder;
      },
      or(expr) {
        // Basic support for ilike/eq/like clauses used in tests (dotAll 's' flag for multiline coupons)
        const parts = String(expr || '').split(',');
        filters.push((r) =>
          parts.some((p) => {
            const ilikeM = p.match(/^([^.]+)\.ilike\.(.+)$/);
            if (ilikeM) {
              const reStr = ilikeM[2].replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/%/g, '.*');
              return new RegExp(`^${reStr}$`, 'is').test(String(r?.[ilikeM[1]] || ''));
            }
            const likeM = p.match(/^([^.]+)\.like\.(.+)$/);
            if (likeM) {
              const reStr = likeM[2].replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/%/g, '.*');
              return new RegExp(`^${reStr}$`, 's').test(String(r?.[likeM[1]] || ''));
            }
            const eqM = p.match(/^([^.]+)\.eq\.(.+)$/);
            if (eqM) return String(r?.[eqM[1]] ?? '') === eqM[2];
            return false;
          })
        );
        return builder;
      },
      order(col, { ascending = true } = {}) {
        orderCol = col;
        orderAsc = ascending;
        return builder;
      },
      limit(n) {
        limitCount = n;
        return builder;
      },
      async maybeSingle() {
        const { data, error } = await execute();
        return { data: Array.isArray(data) ? (data[0] ?? null) : data, error };
      },
      async single() {
        const { data, error } = await execute();
        const item = Array.isArray(data) ? (data[0] ?? null) : data;
        return item ? { data: item, error } : { data: null, error: { message: 'Not found' } };
      },
      then(onFulfilled, onRejected) {
        return execute().then(onFulfilled, onRejected);
      }
    };

    return builder;
  }

  return {
    db,
    from(table) {
      return makeQuery(table);
    }
  };
}

test('1. classifyPdvKdsAutomationMessage recognizes ALL 7 real production templates + GastroFood OTP + colon-inside-asterisks (*Pedido N°:* 14453)', () => {
  // Template 1: Delivery / Online Pickup Coupon (`⭐*Segue seu pedido*⭐`)
  const tpl1Delivery = [
    '⭐*Segue seu pedido*⭐',
    '--------------------------------------------------',
    '*Pedido N°*: 14453',
    '*Nome*: Maria Aparecida',
    '*End*: Rua Das Magnólias, 193',
    '*Complemento*: Casa 09',
    '*Ponto de referencia*: Digitar 1939 no Interfone',
    '*Bairro*: Parque Assunção',
    '*Cidade*: Taboão Da Serra - SP',
    '--------------------------------------------------',
    '1    Plus Mega                  R$ 39,00',
    '--> Ao Ponto Rosado',
    '1    Coca-Cola 2L               R$ 15,00',
    '--------------------------------------------------',
    '*Subtotal: R$ 54,00',
    '*Taxa de entrega: R$ 6,00',
    '*Total: R$ 60,00',
    '*Pagamento: Pix R$ 60,00',
    '📌*Estamos preparando seu pedido*',
    'Pedido recebido pelo sistema',
    '-DataDivas'
  ].join('\r\n');

  const c1 = classifyPdvKdsAutomationMessage(tpl1Delivery);
  assert.equal(c1.isAutomation, true);
  assert.equal(c1.kind, 'PDV_ORDER_COUPON');
  assert.equal(c1.orderNumber, '14453');
  assert.equal(c1.modality, 'delivery');
  assert.equal(c1.stage, 'EM_PREPARO');
  assert.equal(c1.customerName, 'Maria Aparecida');
  assert.equal(c1.complement, 'Casa 09');
  assert.equal(c1.reference, 'Digitar 1939 no Interfone');
  assert.equal(c1.totalFormatted, 'R$ 60,00');
  assert.match(c1.itemsSummary, /1x Plus Mega \(R\$ 39,00\) \[Ao Ponto Rosado\]/);

  // Template 2: Totem / Counter Self-Service (`Senha N°: 5`)
  const tpl2Totem = [
    '⭐ *Segue seu pedido* ⭐',
    '*Senha N°:* 5',
    '*RETIRADA NO BALCAO*',
    '*Total:* 176,50',
    '*Recebido:* 176,50',
    '*Pagamento: Cartão Crédito',
    '-DataDivas'
  ].join('\r\n');

  const c2 = classifyPdvKdsAutomationMessage(tpl2Totem);
  assert.equal(c2.isAutomation, true);
  assert.equal(c2.kind, 'PDV_TOTEM_ORDER_COUPON');
  assert.equal(c2.senhaNumber, '5');
  assert.equal(c2.orderNumber, null);
  assert.equal(c2.modality, 'totem');
  assert.equal(c2.stage, 'EM_PREPARO');
  assert.equal(c2.totalFormatted, 'R$ 176,50');

  // Template 3: Newly discovered Local Desktop PDV Preparation Confirmation (`✨ *SEU PEDIDO ESTÁ SENDO PREPARADO!* ✨` without Pedido N°)
  const tpl3Prep = [
    '✨ *SEU PEDIDO ESTÁ SENDO PREPARADO!* ✨',
    '',
    '📌 *Informações do Cliente:*',
    '*Nome:* Guilherme',
    '*Endereço:* Rua Pedro Gonçalves, 88',
    '*Bairro:* Centro',
    '*Cidade:* Taboão Da Serra',
    '',
    '🍔 *Itens do Pedido:*',
    '- *2x Plus Mega - R$ 78,00*',
    '  🟢 Ao Ponto Rosado',
    '',
    '💰 *Resumo Financeiro:*',
    '*Subtotal:* R$ 78,00',
    '*Taxa de Entrega:* R$ 8,00',
    '🌟 *Total:* R$ 86,00',
    '',
    '🛎 Pedido gerado pelo sistema DataDivas.',
    'Por favor, confirme se os itens do pedido e endereço estão corretos?'
  ].join('\n');

  const c3 = classifyPdvKdsAutomationMessage(tpl3Prep);
  assert.equal(c3.isAutomation, true);
  assert.equal(c3.kind, 'PDV_PREP_CONFIRMATION');
  assert.equal(c3.orderNumber, null);
  assert.equal(c3.stage, 'EM_PREPARO');
  assert.equal(c3.customerName, 'Guilherme');
  assert.equal(c3.totalFormatted, 'R$ 86,00');
  assert.match(c3.itemsSummary, /2x Plus Mega \(R\$ 78,00\) \[Ao Ponto Rosado\]/);

  // Template 4: Expedition Out-for-Delivery (`🛵 *SEU PEDIDO ESTÁ A CAMINHO!* 🛵`) — COLON INSIDE ASTERISKS!
  const tpl4Dispatch = [
    '🛵 *SEU PEDIDO ESTÁ A CAMINHO!* 🛵',
    '',
    '📌 *Informações da Entrega:*',
    '*Pedido N°:* 14453',
    '*End:* Rua Das Magnólias, 193',
    '*Complemento:* Casa 09',
    '*Ponto de referencia:* Digitar 1939 no Interfone',
    '*Bairro:* Parque Assunção',
    '*Cidade:* Taboão Da Serra',
    '',
    '🛵 *Informações do Entregador:*',
    '*Nome:* Leonardo De Jesus Rocha',
    '',
    '*Seu pedido chegará em* 4 minutos'
  ].join('\n');

  const c4 = classifyPdvKdsAutomationMessage(tpl4Dispatch);
  assert.equal(c4.isAutomation, true);
  assert.equal(c4.kind, 'PDV_OUT_FOR_DELIVERY');
  assert.equal(c4.stage, 'SAIU_PARA_ENTREGA');
  assert.equal(c4.orderNumber, '14453');
  assert.equal(c4.courierName, 'Leonardo De Jesus Rocha');
  assert.equal(c4.courierShortName, 'Leonardo');
  assert.equal(c4.etaMinutes, 4);
  assert.equal(c4.customerName, null); // Must NOT confuse courier Nome with customer Nome!

  // Template 4b: Out-for-delivery WITHOUT ETA (e.g. Tupaciguara-MG)
  const tpl4NoEta = '🛵 *SEU PEDIDO ESTÁ A CAMINHO!* 🛵\n*Pedido N°:* 15\nInformações do Entregador\n*Nome:* Marcella Burguer';
  const c4b = classifyPdvKdsAutomationMessage(tpl4NoEta);
  assert.equal(c4b.isAutomation, true);
  assert.equal(c4b.orderNumber, '15');
  assert.equal(c4b.courierName, 'Marcella Burguer');
  assert.equal(c4b.etaMinutes, null);

  // Template 5: Order Completed + Google Review (`🎉 *SEU PEDIDO FOI CONCLUÍDO* 🎉`)
  const tpl5Completed = [
    '🎉 *SEU PEDIDO FOI CONCLUÍDO* 🎉',
    '🖊️ *Avalie sua experiência*',
    'Nos avalie pelo link: https://g.page/r/CZ_55N8YBcItEBM/review',
    '🌟 Obrigado pela preferência e volte sempre!'
  ].join('\n');

  const c5 = classifyPdvKdsAutomationMessage(tpl5Completed);
  assert.equal(c5.isAutomation, true);
  assert.equal(c5.kind, 'PDV_ORDER_COMPLETED');
  assert.equal(c5.stage, 'CONCLUIDO');
  assert.equal(c5.reviewUrl, 'https://g.page/r/CZ_55N8YBcItEBM/review');

  // Template 6: KDS Kitchen-Ready Broadcast to Couriers (`Pedido 20 aguardando retirada!`)
  const c6 = classifyPdvKdsAutomationMessage('Pedido 20 aguardando retirada!');
  assert.equal(c6.isAutomation, true);
  assert.equal(c6.kind, 'KDS_COURIER_PICKUP_ALERT');
  assert.equal(c6.isCourierBroadcast, true);
  assert.equal(c6.isCustomerOrderEvent, false);
  assert.equal(c6.kdsSeq, '20');

  // Template 7: Totem / Counter Order Ready (`Atenção, 🥳...` + short variant `O seu pedido está pronto`)
  const tpl7Ready = 'Atenção, 🥳🥳🥳\nHellen_Cris!\nSeu pedido está pronto e aguardando retirada!\nNos avalie: https://g.page/r/CZ_55N8YBcItEBM/review';
  const c7 = classifyPdvKdsAutomationMessage(tpl7Ready);
  assert.equal(c7.isAutomation, true);
  assert.equal(c7.kind, 'KDS_CUSTOMER_READY_PICKUP');
  assert.equal(c7.stage, 'PRONTO_RETIRADA');
  assert.equal(c7.reviewUrl, 'https://g.page/r/CZ_55N8YBcItEBM/review');

  const c7Short = classifyPdvKdsAutomationMessage('O seu pedido está pronto!');
  assert.equal(c7Short.isAutomation, true);
  assert.equal(c7Short.kind, 'KDS_CUSTOMER_READY_PICKUP');
  assert.equal(c7Short.stage, 'PRONTO_RETIRADA');

  // GastroFood App OTP
  const cOtp = classifyPdvKdsAutomationMessage('Seu codigo de confirmação para o app GastroFood é: 4829');
  assert.equal(cOtp.isAutomation, true);
  assert.equal(cOtp.kind, 'GASTROFOOD_OTP');
  assert.equal(cOtp.isCustomerOrderEvent, false);

  // Regular human message must NOT be classified as automation
  const cHuman = classifyPdvKdsAutomationMessage('Oi Maria, já vou verificar com a cozinha um segundo!');
  assert.equal(cHuman.isAutomation, false);
});

test('2. public-rest.js TTL fix (300000ms) & Companion-Device fromMe:true Anti-False-Pause Shield in EventProcessor', async () => {
  resetPdvKdsLifecycleCacheForTests();
  resetCourierRosterCacheForTests();

  // Verify public-rest.js markAutomationSent TTL was upgraded from 60000 to 300000
  const publicRestSrc = fs.readFileSync(
    path.join(__dirname, '../src/api-gateway/public-rest.js'),
    'utf8'
  );
  const markFnBlock = publicRestSrc.slice(
    publicRestSrc.indexOf('async function markAutomationSent'),
    publicRestSrc.indexOf('async function markAutomationSent') + 450
  );
  assert.match(markFnBlock, /300000/, 'markAutomationSent must use 300000ms TTL');
  assert.doesNotMatch(markFnBlock, /60000/, 'markAutomationSent must not overwrite with 60000ms TTL');

  const mariaContactId = '11111111-1111-4111-8111-111111111111';
  const mariaConvId = '22222222-2222-4222-8222-222222222222';
  const instUuid = '33333333-3333-4333-8333-333333333333';

  // Simulate companion-device outbound message (`fromMe: true`, cache MISS, DB MISS)
  const mockSupabase = createInMemorySupabase({
    whatsapp_instances: [{ id: instUuid, tenant_id: 'tenant-bp', settings: {} }],
    contacts: [
      {
        id: mariaContactId,
        tenant_id: 'tenant-bp',
        instance_id: instUuid,
        phone: '5511998887766',
        name: 'Maria Aparecida',
        whatsapp_jid: '5511998887766@s.whatsapp.net',
        bot_status: 'active',
        tags: [],
        customer_profile: {}
      }
    ],
    conversations: [
      {
        id: mariaConvId,
        tenant_id: 'tenant-bp',
        instance_id: instUuid,
        contact_id: mariaContactId,
        status: 'bot',
        unread_count: 0,
        ai_paused: false,
        ai_paused_manually: false
      }
    ]
  });

  const realtimeEvents = [];
  const mockRealtime = {
    async publishInboxEvent(tenantId, event, payload) {
      realtimeEvents.push({ tenantId, event, payload });
    }
  };

  const ep = new EventProcessor({
    startBackgroundLoops: false,
    autoFlushOnEnqueue: false,
    supabase: mockSupabase,
    realtime: mockRealtime
  });
  ep.validInstancesCache.set(instUuid, Date.now());

  const nowSec = Math.floor(Date.now() / 1000);
  await ep.handleMessageUpsert(
    'tenant-bp',
    instUuid,
    { user: { id: '5511947758860:1@s.whatsapp.net' } },
    {
      type: 'notify',
      messages: [
        {
          key: {
            id: '2AA6F6769D3F858CADFB', // Companion device WA ID (not in automationMessagesCache!)
            fromMe: true,
            remoteJid: '5511998887766@s.whatsapp.net'
          },
          messageTimestamp: nowSec,
          message: {
            conversation:
              '🛵 *SEU PEDIDO ESTÁ A CAMINHO!* 🛵\n*Pedido N°:* 14453\n*End:* Rua Das Magnólias, 193\nInformações do Entregador\n*Nome:* Leonardo De Jesus Rocha\n*Seu pedido chegará em* 4 minutos'
          }
        }
      ]
    }
  );

  assert.equal(ep.messageQueue.length, 1);
  assert.equal(ep.messageQueue[0].senderType, 'automation', 'Companion PDV message must be classified as automation');
  assert.equal(ep.messageQueue[0].isLiveHumanOutbound, false, 'Companion PDV message must NOT be treated as live human outbound');

  await ep.flushQueue();
  // Allow async lifecycle promise in flushQueue to settle
  await new Promise((r) => setTimeout(r, 50));

  const convAfter = mockSupabase.db.conversations.find((c) => c.id === mariaConvId);
  assert.equal(convAfter.ai_paused, false, 'Conversation ai_paused MUST remain false after companion PDV dispatch');
  assert.equal(convAfter.ai_paused_manually, false);

  const savedMsg = mockSupabase.db.messages.find((m) => m.whatsapp_message_id === '2AA6F6769D3F858CADFB');
  assert.equal(savedMsg.sender_type, 'automation');

  const contactAfter = mockSupabase.db.contacts.find((c) => c.id === mariaContactId);
  assert.equal(contactAfter.customer_profile?.active_order?.order_number, '14453');
  assert.equal(contactAfter.customer_profile?.active_order?.stage, 'SAIU_PARA_ENTREGA');
  assert.equal(contactAfter.customer_profile?.active_order?.courier_name, 'Leonardo De Jesus Rocha');
  assert.ok(realtimeEvents.some((e) => e.event === 'contact.updated'), 'Must emit realtime contact.updated');

  // Contrast check: A genuine human message from a companion device MUST still pause AI as usual!
  await ep.handleMessageUpsert(
    'tenant-bp',
    instUuid,
    { user: { id: '5511947758860:1@s.whatsapp.net' } },
    {
      type: 'notify',
      messages: [
        {
          key: {
            id: 'HUMAN_COMPANION_MSG_999',
            fromMe: true,
            remoteJid: '5511998887766@s.whatsapp.net'
          },
          messageTimestamp: nowSec + 5,
          message: {
            conversation: 'Oi Maria, aqui é a Edilza do caixa! Só confirmando seu troco.'
          }
        }
      ]
    }
  );
  assert.equal(ep.messageQueue[0].senderType, 'human');
  assert.equal(ep.messageQueue[0].isLiveHumanOutbound, true);
  await ep.flushQueue();
  const convAfterHuman = mockSupabase.db.conversations.find((c) => c.id === mariaConvId);
  assert.equal(convAfterHuman.ai_paused, true, 'Real human operator message from companion device MUST pause AI');
});

test('3. helpers.js extracts full coordinates & metadata for BOTH locationMessage and liveLocationMessage', () => {
  const locMsg = {
    message: {
      locationMessage: {
        degreesLatitude: -23.600974,
        degreesLongitude: -46.765252,
        name: 'Condomínio Magnólias',
        address: 'Rua Das Magnólias, 193 - Taboão da Serra'
      }
    }
  };
  assert.equal(extractTypeFromMessage(locMsg), 'location');
  const locText = extractTextFromMessage(locMsg);
  assert.match(locText, /📍 Localização \(-23\.600974, -46\.765252\)/);
  assert.match(locText, /Condomínio Magnólias/);

  const liveLocMsg = {
    message: {
      liveLocationMessage: {
        degreesLatitude: -23.446479,
        degreesLongitude: -46.451393,
        caption: 'Estou aqui no portão cinza',
        sequenceNumber: 12
      }
    }
  };
  assert.equal(extractTypeFromMessage(liveLocMsg), 'location');
  const liveLocText = extractTextFromMessage(liveLocMsg);
  assert.match(liveLocText, /📍 Localização \(-23\.446479, -46\.451393\)/);
  assert.match(liveLocText, /Estou aqui no portão cinza/);

  const coords = extractLocationCoordsFromRawPayload(liveLocMsg);
  assert.deepEqual(coords, {
    latitude: -23.446479,
    longitude: -46.451393,
    name: null,
    address: null,
    caption: 'Estou aqui no portão cinza',
    url: null,
    isLive: true,
    mapsUrl: 'https://www.google.com/maps?q=-23.446479,-46.451393'
  });
});

test('4. 4-Tier Courier Matching (Leo Boy Burguer / Leo🙃 ↔ Leonardo De Jesus Rocha, Marcela BurguerPlus ↔ Marcella Burguer, 🏴🏴 shift elimination) & Courier Label Shield', async () => {
  resetCourierRosterCacheForTests();
  resetPdvKdsLifecycleCacheForTests();

  const todayIso = '2026-12-20T22:00:00.000Z';
  const mockSupabase = createInMemorySupabase({
    tenant_labels: [
      { id: 'lbl-1p', tenant_id: 'tenant-bp', name: '1 Pedido', color: 'bg-sky-500' },
      { id: 'lbl-manual', tenant_id: 'tenant-bp', name: 'Equipe Fixa', color: 'bg-slate-500' }
    ],
    contacts: [
      {
        id: 'courier-leo',
        tenant_id: 'tenant-bp',
        phone: '5511987690289',
        name: 'Leo🙃',
        custom_name: 'Leo Boy Burguer',
        whatsapp_jid: '5511987690289@s.whatsapp.net',
        bot_status: 'paused', // Legacy pause set by Ronaldo to stop hamburger menus!
        tags: ['lbl-1p', 'lbl-manual'],
        customer_profile: { total_orders_count: 1 }
      },
      {
        id: 'courier-marcela',
        tenant_id: 'tenant-bp',
        phone: '556692545851',
        name: 'Marcela',
        custom_name: 'Marcela BurguerPlus',
        whatsapp_jid: '556692545851@s.whatsapp.net',
        bot_status: 'active',
        tags: [],
        customer_profile: {}
      }
    ],
    conversations: [
      { id: 'conv-leo', tenant_id: 'tenant-bp', contact_id: 'courier-leo', status: 'open', ai_paused: true, ai_paused_manually: true, updated_at: '2026-12-18T10:00:00.000Z' },
      { id: 'conv-marcela', tenant_id: 'tenant-bp', contact_id: 'courier-marcela', status: 'bot', ai_paused: false, ai_paused_manually: false }
    ]
  });

  // Enroll both couriers via KDS broadcast "Pedido 20 aguardando retirada!"
  await processPdvKdsLifecycleEvent({
    supabase: mockSupabase,
    tenantId: 'tenant-bp',
    conversationId: 'conv-leo',
    contactId: 'courier-leo',
    text: 'Pedido 20 aguardando retirada!',
    timestamp: todayIso
  });
  await processPdvKdsLifecycleEvent({
    supabase: mockSupabase,
    tenantId: 'tenant-bp',
    conversationId: 'conv-marcela',
    contactId: 'courier-marcela',
    text: 'Pedido 20 aguardando retirada!',
    timestamp: todayIso
  });

  const leoAfterEnroll = mockSupabase.db.contacts.find((c) => c.id === 'courier-leo');
  assert.equal(leoAfterEnroll.customer_profile.courier_profile.is_courier, true);
  assert.equal(leoAfterEnroll.customer_profile.courier_profile.last_kds_seq, '20');

  // Verify courier gets "🛵 Entregador" (bg-orange-500), keeps manual "Equipe Fixa", and purges fake "1 Pedido" tag!
  const leoTagNames = leoAfterEnroll.tags.map(
    (tid) => mockSupabase.db.tenant_labels.find((l) => l.id === tid)?.name
  );
  assert.ok(leoTagNames.includes('🛵 Entregador'), 'Must receive 🛵 Entregador label');
  assert.ok(leoTagNames.includes('Equipe Fixa'), 'Must preserve manual label');
  assert.ok(!leoTagNames.includes('1 Pedido'), 'Must purge fake customer sales label from courier');

  // Tier 2 -> Tier 4 learned alias: "Leonardo De Jesus Rocha" -> Leo Boy Burguer
  const matchLeo1 = await correlateCourierForDispatch({
    supabase: mockSupabase,
    tenantId: 'tenant-bp',
    courierName: 'Leonardo De Jesus Rocha',
    timestamp: todayIso
  });
  assert.equal(matchLeo1.id, 'courier-leo');
  assert.equal(matchLeo1.tier, 2);
  assert.equal(matchLeo1.learnedAlias, true);

  // Subsequent dispatch hits Tier 1 learned alias directly!
  const matchLeo2 = await correlateCourierForDispatch({
    supabase: mockSupabase,
    tenantId: 'tenant-bp',
    courierName: 'Leonardo De Jesus Rocha',
    timestamp: todayIso
  });
  assert.equal(matchLeo2.id, 'courier-leo');
  assert.equal(matchLeo2.tier, 1);

  // Twin-consonant collapse: "Marcella Burguer" -> "Marcela BurguerPlus"
  const matchMarcela = await correlateCourierForDispatch({
    supabase: mockSupabase,
    tenantId: 'tenant-bp',
    courierName: 'Marcella Burguer',
    timestamp: todayIso
  });
  assert.equal(matchMarcela.id, 'courier-marcela');
  assert.equal(matchMarcela.tier, 2);

  // Tier 3: Shift-courier elimination for emoji-only pushName "🏴🏴"
  const retboxRoster = [
    { id: 'c-miguel', name: 'Miguel 🪽', customer_profile: { courier_profile: { is_courier: true, active_shift_date: '2026-12-20', datadivas_aliases: ['Miguel Ferreira Da Silva Dutra'] } } },
    { id: 'c-jessica', name: 'Jessica', customer_profile: { courier_profile: { is_courier: true, active_shift_date: '2026-12-20', datadivas_aliases: ['Jessica Vieira De Araújo'] } } },
    { id: 'c-thacio', name: 'Thacio Castro', customer_profile: { courier_profile: { is_courier: true, active_shift_date: '2026-12-20', datadivas_aliases: ['Thacio'] } } },
    { id: 'c-flags', name: '🏴🏴', customer_profile: { courier_profile: { is_courier: true, active_shift_date: '2026-12-20', datadivas_aliases: [] } } }
  ];
  const tier3Match = matchCourierFromRoster('Carlos Eduardo Silva', retboxRoster, { todayDateKey: '2026-12-20' });
  assert.equal(tier3Match?.courier?.id, 'c-flags');
  assert.equal(tier3Match?.tier, 3);

  // Routing guard: bypasses legacy bot_status === 'paused' on Leo, UNTIL human operator intervenes within 20m or pauses during shift!
  const convLeoRow = mockSupabase.db.conversations.find((c) => c.id === 'conv-leo');
  const routeAllowed = evaluateCourierOperationalRouting({
    contact: leoAfterEnroll,
    conversation: convLeoRow,
    recentMessages: [],
    nowMs: new Date('2026-12-20T22:10:00.000Z').getTime()
  });
  assert.equal(routeAllowed.isCourierMode, true);
  assert.equal(routeAllowed.allowed, true, 'Must bypass legacy bot_status=paused');

  const checkAllowed = await AutomationWorker.checkCanSendAiResponse(
    'conv-leo',
    'courier-leo',
    '5511987690289@s.whatsapp.net',
    mockSupabase,
    'inst-bp'
  );
  assert.equal(checkAllowed.allowed, true);
  assert.equal(checkAllowed.isCourierMode, true);

  // Human operator speaks 8 minutes ago -> MUST block (< 20 min takeover window)
  const routeBlockedByHuman = evaluateCourierOperationalRouting({
    contact: leoAfterEnroll,
    conversation: convLeoRow,
    recentMessages: [
      {
        sender_type: 'human',
        direction: 'outbound',
        text_content: 'Leo, espera aí no caixa',
        timestamp: '2026-12-20T22:05:00.000Z'
      }
    ],
    nowMs: new Date('2026-12-20T22:13:00.000Z').getTime()
  });
  assert.equal(routeBlockedByHuman.allowed, false);
  assert.equal(routeBlockedByHuman.reason, 'recent_human_operator_20m');

  // 2nd KDS ping of the shift bumps conversations.updated_at while preserving legacy ai_paused/bot_status='paused' -> MUST STAY ALLOWED!
  const routeStillAllowedAfter2ndKdsPing = evaluateCourierOperationalRouting({
    contact: leoAfterEnroll,
    conversation: {
      ...convLeoRow,
      ai_paused: true,
      ai_paused_manually: true,
      updated_at: '2026-12-20T22:15:00.000Z'
    },
    recentMessages: [],
    nowMs: new Date('2026-12-20T22:16:00.000Z').getTime()
  });
  assert.equal(routeStillAllowedAfter2ndKdsPing.allowed, true, '2nd KDS ping bumping updated_at must NEVER silence Leo Boy Burguer');

  // Real UI manual pause during current shift ("IA Luna Pausada" system message or explicit manual_paused_at) -> MUST block!
  const routeBlockedByShiftSystemPause = evaluateCourierOperationalRouting({
    contact: leoAfterEnroll,
    conversation: {
      ...convLeoRow,
      ai_paused: true,
      ai_paused_manually: true,
      updated_at: '2026-12-20T22:15:00.000Z'
    },
    recentMessages: [
      {
        sender_type: 'system',
        direction: 'outbound',
        text_content: '⏸️ IA Luna Pausada manualmente por Ronaldo Clemente',
        timestamp: '2026-12-20T22:15:00.000Z'
      }
    ],
    nowMs: new Date('2026-12-20T22:16:00.000Z').getTime()
  });
  assert.equal(routeBlockedByShiftSystemPause.allowed, false);
  assert.equal(routeBlockedByShiftSystemPause.reason, 'manual_system_pause_during_shift');
});

test('5. Totem Senha N°: 5 -> Pronto lifecycle, Salão / Totem auto-label, and Same-Day Order Context enrichment', async () => {
  resetPdvKdsLifecycleCacheForTests();
  const nowRef = new Date('2026-12-20T20:50:00.000Z');

  const mockSupabase = createInMemorySupabase({
    contacts: [
      {
        id: 'c-hellen',
        tenant_id: 'tenant-bp',
        phone: '5511977771111',
        name: 'Hellen Cris',
        whatsapp_jid: '5511977771111@s.whatsapp.net',
        tags: [],
        customer_profile: {}
      }
    ],
    conversations: [
      { id: 'conv-hellen', tenant_id: 'tenant-bp', contact_id: 'c-hellen', status: 'resolved', ai_paused: false }
    ],
    messages: [
      {
        id: 'm-totem-1',
        tenant_id: 'tenant-bp',
        conversation_id: 'conv-hellen',
        sender_type: 'automation',
        direction: 'outbound',
        timestamp: '2026-12-20T20:25:13.000Z',
        text_content: '⭐ *Segue seu pedido* ⭐\n*Senha N°:* 5\n*Total:* 64,00\n*Pagamento: Pix\n-DataDivas'
      }
    ]
  });

  // Step 1: Totem Senha N° 5 coupon arrives
  const ev1 = await processPdvKdsLifecycleEvent({
    supabase: mockSupabase,
    tenantId: 'tenant-bp',
    conversationId: 'conv-hellen',
    contactId: 'c-hellen',
    text: mockSupabase.db.messages[0].text_content,
    timestamp: '2026-12-20T20:25:13.000Z'
  });
  assert.equal(ev1.activeOrder.senha_number, '5');
  assert.equal(ev1.activeOrder.modality, 'totem');
  assert.equal(ev1.activeOrder.stage, 'EM_PREPARO');

  const hellenAfterCoupon = mockSupabase.db.contacts.find((c) => c.id === 'c-hellen');
  const hellenLabels = hellenAfterCoupon.tags.map(
    (id) => mockSupabase.db.tenant_labels.find((l) => l.id === id)?.name
  );
  assert.ok(hellenLabels.includes('Salão / Totem'), 'Totem Senha N° customer must get Salão / Totem label');
  assert.ok(hellenLabels.includes('1 Pedido'));

  // Step 2: Ready notification arrives
  const readyText = 'Atenção, 🥳🥳🥳\nHellen_Cris!\nSeu pedido está pronto e aguardando retirada!';
  mockSupabase.db.messages.push({
    id: 'm-totem-2',
    tenant_id: 'tenant-bp',
    conversation_id: 'conv-hellen',
    sender_type: 'automation',
    direction: 'outbound',
    timestamp: '2026-12-20T20:48:45.000Z',
    text_content: readyText
  });

  const ev2 = await processPdvKdsLifecycleEvent({
    supabase: mockSupabase,
    tenantId: 'tenant-bp',
    conversationId: 'conv-hellen',
    contactId: 'c-hellen',
    text: readyText,
    timestamp: '2026-12-20T20:48:45.000Z'
  });
  assert.equal(ev2.activeOrder.stage, 'PRONTO_RETIRADA');
  assert.equal(ev2.activeOrder.senha_number, '5');
  assert.equal(ev2.activeOrder.modality, 'totem');

  // Verify buildSameDayOrderContextPromptSection reflects PRONTO_RETIRADA + Senha #5 AND SAIU_PARA_ENTREGA courier details
  const totemPrompt = buildSameDayOrderContextPromptSection(mockSupabase.db.messages, { now: nowRef });
  assert.match(totemPrompt, /PRONTO_RETIRADA/);
  assert.match(totemPrompt, /Senha #5/);

  const deliveryMsgs = [
    {
      id: 'd1',
      sender_type: 'automation',
      timestamp: '2026-12-20T20:00:00.000Z',
      text_content: '✨ *SEU PEDIDO ESTÁ SENDO PREPARADO!* ✨\n*Nome:* Guilherme\n🍔 *Itens do Pedido:*\n- *2x Plus Mega - R$ 78,00*\n🌟 *Total:* R$ 86,00\nPedido gerado pelo sistema DataDivas.'
    },
    {
      id: 'd2',
      sender_type: 'automation',
      timestamp: '2026-12-20T20:22:00.000Z',
      text_content: '🛵 *SEU PEDIDO ESTÁ A CAMINHO!* 🛵\n*Pedido N°:* 15\nInformações do Entregador\n*Nome:* Leonardo De Jesus Rocha\n*Seu pedido chegará em* 8 minutos'
    }
  ];
  const sameDayOrders = extractSameDayOrdersFromMessages(deliveryMsgs, { now: nowRef });
  assert.equal(sameDayOrders.length, 1);
  assert.equal(sameDayOrders[0].orderNumber, '15', 'Binds Pedido N° 15 onto Desktop PDV unnumbered prep order');
  assert.equal(sameDayOrders[0].stage, 'SAIU_PARA_ENTREGA');
  assert.equal(sameDayOrders[0].courierName, 'Leonardo De Jesus Rocha');
  assert.equal(sameDayOrders[0].etaMinutes, 8);

  const deliveryPrompt = buildSameDayOrderContextPromptSection(deliveryMsgs, { now: nowRef });
  assert.match(deliveryPrompt, /Leonardo De Jesus Rocha/);
  assert.match(deliveryPrompt, /já saiu da loja com o Pedido Nº 15/i);
});

test('6. Two-Way Motoboy ↔ Luna IA ↔ Customer Bridge: Internal Store Filter, 2-Order Dobradinha Disambiguation, Leg A & Leg B (Text, Audio Transcript, locationMessage & liveLocationMessage GPS Pin + CRM Notes)', async () => {
  resetPdvKdsLifecycleCacheForTests();
  resetCourierRosterCacheForTests();
  resetCourierCustomerBridgeCacheForTests();
  resetCrmNoteDedupCacheForTests();

  const nowDate = new Date('2026-12-20T23:10:00.000Z');
  const sentWhatsAppMessages = [];
  const mockSock = {
    async sendMessage(targetJid, payload, options) {
      const msgResult = {
        key: { id: `WA_OUT_${sentWhatsAppMessages.length + 1}`, fromMe: true, remoteJid: targetJid }
      };
      sentWhatsAppMessages.push({ targetJid, payload, options, msgResult });
      return msgResult;
    }
  };

  const mockSupabase = createInMemorySupabase({
    contacts: [
      {
        id: 'courier-leo',
        tenant_id: 'tenant-bp',
        phone: '5511987690289',
        name: 'Leo🙃',
        custom_name: 'Leo Boy Burguer',
        whatsapp_jid: '5511987690289@s.whatsapp.net',
        bot_status: 'paused',
        customer_profile: {
          courier_profile: {
            is_courier: true,
            active_shift_date: '2026-12-20',
            last_kds_ping_at: '2026-12-20T22:50:00.000Z',
            datadivas_aliases: ['Leonardo De Jesus Rocha'],
            active_deliveries_count: 2
          }
        }
      },
      {
        id: 'cust-adriano',
        tenant_id: 'tenant-bp',
        phone: '5511911112222',
        name: 'Adriano Silva',
        whatsapp_jid: '5511911112222@s.whatsapp.net',
        customer_profile: {
          active_order: {
            order_key: 'order:14446:2026-12-20',
            order_number: '14446',
            modality: 'delivery',
            stage: 'SAIU_PARA_ENTREGA',
            date_key: '2026-12-20',
            dispatched_at: '2026-12-20T23:03:52.000Z',
            courier_name: 'Leonardo De Jesus Rocha',
            courier_short_name: 'Leonardo',
            courier_contact_id: 'courier-leo',
            courier_phone: '5511987690289',
            address_summary: 'Rua Das Magnólias, 193 - Parque Assunção',
            complement: 'Casa 09',
            reference: 'Digitar 1939 no Interfone'
          }
        }
      },
      {
        id: 'cust-bruna',
        tenant_id: 'tenant-bp',
        phone: '5511933334444',
        name: 'Bruna Costa',
        whatsapp_jid: '5511933334444@s.whatsapp.net',
        customer_profile: {
          active_order: {
            order_key: 'order:14447:2026-12-20',
            order_number: '14447',
            modality: 'delivery',
            stage: 'SAIU_PARA_ENTREGA',
            date_key: '2026-12-20',
            dispatched_at: '2026-12-20T23:03:54.000Z',
            courier_name: 'Leonardo De Jesus Rocha',
            courier_short_name: 'Leonardo',
            courier_contact_id: 'courier-leo',
            courier_phone: '5511987690289',
            address_summary: 'Av. Brasil, 45 - Centro',
            complement: 'Apto 32',
            reference: 'Portão preto ao lado da padaria'
          }
        }
      }
    ],
    conversations: [
      { id: 'conv-leo', tenant_id: 'tenant-bp', instance_id: 'inst-bp', contact_id: 'courier-leo', status: 'bot', ai_paused: false },
      { id: 'conv-adriano', tenant_id: 'tenant-bp', instance_id: 'inst-bp', contact_id: 'cust-adriano', status: 'bot', ai_paused: false },
      { id: 'conv-bruna', tenant_id: 'tenant-bp', instance_id: 'inst-bp', contact_id: 'cust-bruna', status: 'bot', ai_paused: false }
    ]
  });

  const courierLeo = mockSupabase.db.contacts.find((c) => c.id === 'courier-leo');

  // Verify Anti-Menu Courier System Prompt contains ZERO sales menu instructions
  const courierSysPrompt = buildCourierOperationalSystemPrompt({
    courierContact: courierLeo,
    courierDeliveries: [],
    storeDeliveries: [],
    companyName: 'Burguer Plus'
  });
  assert.match(courierSysPrompt, /MODO LOGÍSTICA \/ APOIO AO ENTREGADOR/);
  assert.match(courierSysPrompt, /PROIBIÇÃO ABSOLUTA DE CARDÁPIO E VENDAS/);

  // A. Internal Store Message Filter: NEVER contacts any customer!
  const internalTurn = await handleCourierInboundOperationalTurn({
    supabase: mockSupabase,
    sock: mockSock,
    tenantId: 'tenant-bp',
    instanceId: 'inst-bp',
    courierContact: courierLeo,
    courierConvId: 'conv-leo',
    courierJid: '5511987690289@s.whatsapp.net',
    textMessage: 'Oww liga pra Edilza por favor, tô aguardando aqui no caixa pro acerto',
    now: nowDate
  });
  assert.equal(internalTurn.handled, true);
  assert.equal(internalTurn.intent, 'INTERNAL_STORE_CHAT');
  assert.equal(sentWhatsAppMessages.length, 0, 'Internal store chat MUST NOT send any message to customers!');
  assert.ok(
    mockSupabase.db.contact_notes.some(
      (n) => n.contact_id === 'courier-leo' && n.content.includes('🛵 [RECADO DO ENTREGADOR P/ LOJA — ANOTAÇÃO CRM]')
    ),
    'Must log urgent internal store CRM note'
  );

  // B. 2-Order "Dobradinha" Disambiguation: generic "Não atende o interfone"
  const ambigTurn = await handleCourierInboundOperationalTurn({
    supabase: mockSupabase,
    sock: mockSock,
    tenantId: 'tenant-bp',
    instanceId: 'inst-bp',
    courierContact: courierLeo,
    courierConvId: 'conv-leo',
    courierJid: '5511987690289@s.whatsapp.net',
    textMessage: 'Não tá atendendo no interfone aqui',
    now: nowDate
  });
  assert.equal(ambigTurn.handled, true);
  assert.equal(ambigTurn.intent, 'DELIVERY_OBSTACLE_DISAMBIGUATION_ASKED');
  assert.match(ambigTurn.replyText, /1️⃣ \*#14446 Adriano Silva\*/);
  assert.match(ambigTurn.replyText, /2️⃣ \*#14447 Bruna Costa\*/);
  assert.equal(sentWhatsAppMessages.length, 0, 'Must not guess customer blindly on ambiguous 2-order dobradinha');

  // C. Courier replies "1" -> binds #14446 Adriano and executes Leg A!
  const pick1Turn = await handleCourierInboundOperationalTurn({
    supabase: mockSupabase,
    sock: mockSock,
    tenantId: 'tenant-bp',
    instanceId: 'inst-bp',
    courierContact: mockSupabase.db.contacts.find((c) => c.id === 'courier-leo'),
    courierConvId: 'conv-leo',
    courierJid: '5511987690289@s.whatsapp.net',
    textMessage: '1',
    now: new Date('2026-12-20T23:10:20.000Z')
  });
  assert.equal(pick1Turn.handled, true);
  assert.equal(pick1Turn.intent, 'DISAMBIGUATION_SELECTION');
  assert.match(pick1Turn.replyText, /Adriano Silva/);
  assert.match(pick1Turn.replyText, /Digitar 1939 no Interfone/);

  // Verify Leg A message sent to Adriano (`isBot: true`, customer `ai_paused` stays `false`)
  assert.equal(sentWhatsAppMessages.length, 1);
  assert.equal(sentWhatsAppMessages[0].targetJid, '5511911112222@s.whatsapp.net');
  assert.equal(sentWhatsAppMessages[0].options.isBot, true);
  assert.match(sentWhatsAppMessages[0].payload.text, /Olá, \*Adriano\*/);
  assert.match(sentWhatsAppMessages[0].payload.text, /Pedido #14446/);

  const adrianoConv = mockSupabase.db.conversations.find((c) => c.id === 'conv-adriano');
  assert.equal(adrianoConv.ai_paused, false, 'Customer ai_paused MUST remain false so Leg B receives reply');

  const adrianoAfterLegA = mockSupabase.db.contacts.find((c) => c.id === 'cust-adriano');
  assert.equal(adrianoAfterLegA.customer_profile.active_delivery_bridge.status, 'AWAITING_CUSTOMER');
  assert.equal(adrianoAfterLegA.customer_profile.active_delivery_bridge.role, 'customer');

  // Verify CRM notes recorded on BOTH conversations for Leg A
  const bridgeNotesLegA = mockSupabase.db.contact_notes.filter((n) =>
    n.content.includes('🛵 [PONTE MOTOBOY ↔ CLIENTE — ANOTAÇÃO CRM]')
  );
  assert.ok(bridgeNotesLegA.some((n) => n.contact_id === 'cust-adriano'));
  assert.ok(bridgeNotesLegA.some((n) => n.contact_id === 'courier-leo'));

  // D. Leg B (1) — Customer replies with TEXT
  const legBText = await handleCustomerToCourierBridgeLegB({
    supabase: mockSupabase,
    sock: mockSock,
    tenantId: 'tenant-bp',
    instanceId: 'inst-bp',
    customerContact: adrianoAfterLegA,
    customerConvId: 'conv-adriano',
    customerJid: '5511911112222@s.whatsapp.net',
    textMessage: 'Já estou descendo! O interfone está mudo, pode me esperar no portão branco.',
    messageType: 'text',
    now: new Date('2026-12-20T23:11:00.000Z')
  });
  assert.equal(legBText.handled, true);
  assert.equal(legBText.relayType, 'text');
  assert.match(legBText.customerReassuranceText, /Prontinho, Adriano! Já repassei agora mesmo para o nosso entregador Leonardo! 🛵/);
  assert.equal(sentWhatsAppMessages.length, 2);
  assert.equal(sentWhatsAppMessages[1].targetJid, '5511987690289@s.whatsapp.net');
  assert.match(sentWhatsAppMessages[1].payload.text, /🛵 \*Retorno do Cliente — Pedido #14446 \(Adriano Silva\):\*/);
  assert.match(sentWhatsAppMessages[1].payload.text, /portão branco/);

  // E. Leg B (2) — Customer sends follow-up AUDIO (within 15m follow-up window!)
  const adrianoAfterText = mockSupabase.db.contacts.find((c) => c.id === 'cust-adriano');
  assert.equal(adrianoAfterText.customer_profile.active_delivery_bridge.status, 'RELAYED');

  const legBAudio = await handleCustomerToCourierBridgeLegB({
    supabase: mockSupabase,
    sock: mockSock,
    tenantId: 'tenant-bp',
    instanceId: 'inst-bp',
    customerContact: adrianoAfterText,
    customerConvId: 'conv-adriano',
    customerJid: '5511911112222@s.whatsapp.net',
    textMessage: '🎵 Áudio',
    transcription: 'Tô com camisa azul abrindo o portão da garagem aqui do lado',
    messageType: 'audio',
    now: new Date('2026-12-20T23:11:30.000Z')
  });
  assert.equal(legBAudio.handled, true);
  assert.equal(legBAudio.relayType, 'audio');
  assert.equal(sentWhatsAppMessages.length, 3);
  assert.equal(sentWhatsAppMessages[2].targetJid, '5511987690289@s.whatsapp.net');
  assert.match(sentWhatsAppMessages[2].payload.text, /Áudio transcrito:.*camisa azul/);

  // F. Leg B (3) — Customer sends GPS PIN (`locationMessage` AND `liveLocationMessage`)!
  const legBLocation = await handleCustomerToCourierBridgeLegB({
    supabase: mockSupabase,
    sock: mockSock,
    tenantId: 'tenant-bp',
    instanceId: 'inst-bp',
    customerContact: mockSupabase.db.contacts.find((c) => c.id === 'cust-adriano'),
    customerConvId: 'conv-adriano',
    customerJid: '5511911112222@s.whatsapp.net',
    textMessage: '📍 Localização (-23.600974, -46.765252)',
    messageType: 'location',
    rawPayload: {
      message: {
        locationMessage: {
          degreesLatitude: -23.600974,
          degreesLongitude: -46.765252,
          name: 'Casa 09 - Adriano',
          address: 'Rua Das Magnólias, 193'
        }
      }
    },
    now: new Date('2026-12-20T23:12:00.000Z')
  });
  assert.equal(legBLocation.handled, true);
  assert.equal(legBLocation.locationPinRelayed, true);
  // Sends BOTH summary text with Google Maps link AND native Baileys `{ location }` message!
  assert.equal(sentWhatsAppMessages.length, 5);
  assert.equal(sentWhatsAppMessages[3].targetJid, '5511987690289@s.whatsapp.net');
  assert.match(sentWhatsAppMessages[3].payload.text, /https:\/\/www\.google\.com\/maps\?q=-23\.600974,-46\.765252/);
  assert.equal(sentWhatsAppMessages[4].targetJid, '5511987690289@s.whatsapp.net');
  assert.deepEqual(sentWhatsAppMessages[4].payload.location, {
    degreesLatitude: -23.600974,
    degreesLongitude: -46.765252,
    name: 'Casa 09 - Adriano',
    address: 'Rua Das Magnólias, 193'
  });

  // Also test proactive `liveLocationMessage` from Bruna (#14447, in `SAIU_PARA_ENTREGA`, even BEFORE Leo asked for Bruna!)
  const legBLivePinProactive = await handleCustomerToCourierBridgeLegB({
    supabase: mockSupabase,
    sock: mockSock,
    tenantId: 'tenant-bp',
    instanceId: 'inst-bp',
    customerContact: mockSupabase.db.contacts.find((c) => c.id === 'cust-bruna'),
    customerConvId: 'conv-bruna',
    customerJid: '5511933334444@s.whatsapp.net',
    textMessage: '📍 Localização (-23.609111, -46.755222)',
    messageType: 'location',
    rawPayload: {
      message: {
        liveLocationMessage: {
          degreesLatitude: -23.609111,
          degreesLongitude: -46.755222,
          caption: 'Minha localização em tempo real no portão preto'
        }
      }
    },
    now: new Date('2026-12-20T23:12:30.000Z')
  });
  assert.equal(legBLivePinProactive.handled, true);
  assert.equal(legBLivePinProactive.relayType, 'live_location');
  assert.equal(legBLivePinProactive.locationPinRelayed, true);
  assert.equal(sentWhatsAppMessages[6].payload.location.degreesLatitude, -23.609111);
  assert.equal(sentWhatsAppMessages[6].payload.location.degreesLongitude, -46.755222);
});

test('7. Post-Delivery Complaint Escalation detects missing/wrong/cold items, marks has_post_delivery_issue, records 🚨 [OCORRÊNCIA PÓS-ENTREGA — ANOTAÇÃO CRM], and suppresses sales menus', async () => {
  resetCrmNoteDedupCacheForTests();
  const nowRef = new Date('2026-12-20T23:40:00.000Z');

  const mockSupabase = createInMemorySupabase({
    contacts: [
      {
        id: 'cust-maria',
        tenant_id: 'tenant-bp',
        phone: '5511998887766',
        name: 'Maria Aparecida',
        whatsapp_jid: '5511998887766@s.whatsapp.net',
        customer_profile: {
          active_order: {
            order_key: 'order:14453:2026-12-20',
            order_number: '14453',
            modality: 'delivery',
            stage: 'CONCLUIDO',
            date_key: '2026-12-20',
            completed_at: '2026-12-20T23:25:00.000Z',
            courier_name: 'Leonardo De Jesus Rocha',
            items_summary: '1x Plus Mega (R$ 39,00); 1x Coca-Cola 2L (R$ 15,00)',
            has_post_delivery_issue: false
          }
        }
      }
    ],
    conversations: [
      { id: 'conv-maria', tenant_id: 'tenant-bp', contact_id: 'cust-maria', status: 'bot', ai_paused: false }
    ]
  });

  // Positive feedback must NOT trigger complaint escalation
  const happyCheck = detectPostDeliveryComplaint(
    'Muito obrigada! Chegou certinho e estava uma delícia!',
    mockSupabase.db.contacts[0].customer_profile.active_order,
    { now: nowRef }
  );
  assert.equal(happyCheck.isComplaint, false);

  // Real complaint: missing drink + cold burger
  const complaintText = 'Oi, meu pedido acabou de chegar mas o lanche veio frio e faltou a Coca-Cola 2L!';
  const escalation = await handlePostDeliveryComplaintEscalation({
    supabase: mockSupabase,
    tenantId: 'tenant-bp',
    contactId: 'cust-maria',
    conversationId: 'conv-maria',
    contactInfo: mockSupabase.db.contacts[0],
    inboundText: complaintText,
    now: nowRef
  });

  assert.equal(escalation.escalated, true);
  assert.equal(escalation.noteRecorded, true);
  assert.ok(escalation.detection.categories.includes('missing_item'));
  assert.ok(escalation.detection.categories.includes('cold_or_spilled_or_quality'));
  assert.match(escalation.detection.promptDirective, /PROIBIÇÃO ABSOLUTA DE CARDÁPIO \/ VENDAS/);

  const mariaUpdated = mockSupabase.db.contacts.find((c) => c.id === 'cust-maria');
  assert.equal(mariaUpdated.customer_profile.active_order.has_post_delivery_issue, true);

  const postDeliveryNotes = mockSupabase.db.contact_notes.filter(
    (n) => n.contact_id === 'cust-maria' && n.content.includes('🚨 [OCORRÊNCIA PÓS-ENTREGA — ANOTAÇÃO CRM]')
  );
  assert.equal(postDeliveryNotes.length, 1);
  assert.match(postDeliveryNotes[0].content, /#14453/);
});

test('8. AutomationWorker.generateResponse E2E integration: Courier Mode Leg A, Customer GPS Pin Leg B, and Post-Delivery Recovery without sales menus (both !activeGenAI and throwing activeGenAI outage paths)', async (t) => {
  resetPdvKdsLifecycleCacheForTests();
  resetCourierRosterCacheForTests();
  resetCourierCustomerBridgeCacheForTests();
  resetCrmNoteDedupCacheForTests();

  // Deterministic stub of AutomationWorker.getGenAI so tests never hit live Gemini network even when .env has GEMINI_API_KEY
  const originalGetGenAI = AutomationWorker.getGenAI.bind(AutomationWorker);
  let genAIMode = 'none'; // 'none' | 'throwing' | 'empty'
  AutomationWorker.getGenAI = () => {
    if (genAIMode === 'none') return null;
    if (genAIMode === 'empty') {
      return {
        getGenerativeModel() {
          return {
            async generateContent() {
              return { response: { candidates: [], functionCalls: () => [], text: () => '' } };
            }
          };
        }
      };
    }
    return {
      getGenerativeModel() {
        return {
          async generateContent() {
            throw new Error('Simulated Gemini Fatal Outage');
          }
        };
      }
    };
  };
  t.after(() => {
    AutomationWorker.getGenAI = originalGetGenAI;
  });

  const todayKey = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(new Date());
  const recentIso = new Date(Date.now() - 5 * 60 * 1000).toISOString();

  const sentPackets = [];
  const mockSock = {
    async sendMessage(targetJid, payload, options) {
      const msgResult = { key: { id: `AGENT_WA_${sentPackets.length + 1}`, fromMe: true, remoteJid: targetJid } };
      sentPackets.push({ targetJid, payload, options });
      return msgResult;
    }
  };

  const mockSupabase = createInMemorySupabase({
    contacts: [
      {
        id: 'aaaa1111-1111-4111-8111-111111111111',
        tenant_id: 'tenant-bp',
        phone: '5511987690289',
        name: 'Leo🙃',
        custom_name: 'Leo Boy Burguer',
        whatsapp_jid: '5511987690289@s.whatsapp.net',
        bot_status: 'paused',
        customer_profile: {
          courier_profile: {
            is_courier: true,
            active_shift_date: todayKey,
            last_kds_ping_at: recentIso,
            datadivas_aliases: ['Leonardo De Jesus Rocha'],
            active_deliveries_count: 1
          }
        }
      },
      {
        id: 'bbbb2222-2222-4222-8222-222222222222',
        tenant_id: 'tenant-bp',
        phone: '5511998887766',
        name: 'Maria Aparecida',
        whatsapp_jid: '5511998887766@s.whatsapp.net',
        customer_profile: {
          active_order: {
            order_key: `order:14453:${todayKey}`,
            order_number: '14453',
            modality: 'delivery',
            stage: 'SAIU_PARA_ENTREGA',
            date_key: todayKey,
            dispatched_at: recentIso,
            courier_name: 'Leonardo De Jesus Rocha',
            courier_short_name: 'Leonardo',
            courier_contact_id: 'aaaa1111-1111-4111-8111-111111111111',
            courier_phone: '5511987690289',
            address_summary: 'Rua Das Magnólias, 193 - Parque Assunção',
            complement: 'Casa 09',
            reference: 'Digitar 1939 no Interfone'
          }
        }
      }
    ],
    conversations: [
      { id: 'cccc3333-3333-4333-8333-333333333333', tenant_id: 'tenant-bp', instance_id: 'inst-bp', contact_id: 'aaaa1111-1111-4111-8111-111111111111', status: 'bot', ai_paused: false },
      { id: 'dddd4444-4444-4444-8444-444444444444', tenant_id: 'tenant-bp', instance_id: 'inst-bp', contact_id: 'bbbb2222-2222-4222-8222-222222222222', status: 'bot', ai_paused: false }
    ]
  });

  const mockRealtime = { publishInboxEvent: async () => {} };

  // 1. Courier Leo messages AutomationWorker.generateResponse -> triggers Leg A to Maria, NO menus!
  const leoReply = await AutomationWorker.generateResponse({
    tenantId: 'tenant-bp',
    instanceId: 'inst-bp',
    conversationId: 'cccc3333-3333-4333-8333-333333333333',
    contactId: 'aaaa1111-1111-4111-8111-111111111111',
    jid: '5511987690289@s.whatsapp.net',
    textMessage: 'Ela não tá atendendo no interfone aqui na rua',
    botSettings: { id: 'bot-1', name: 'Luna Recepção' },
    sock: mockSock,
    supabaseClient: mockSupabase,
    realtimeClient: mockRealtime
  });

  assert.match(leoReply, /Maria Aparecida/);
  assert.match(leoReply, /Digitar 1939 no Interfone/);
  assert.doesNotMatch(leoReply, /cardápio/i);
  assert.equal(sentPackets.length, 1);
  assert.equal(sentPackets[0].targetJid, '5511998887766@s.whatsapp.net');

  // 2. Customer Maria replies with GPS pin through AutomationWorker.generateResponse -> instant Leg B relay to Leo!
  const mariaReply = await AutomationWorker.generateResponse({
    tenantId: 'tenant-bp',
    instanceId: 'inst-bp',
    conversationId: 'dddd4444-4444-4444-8444-444444444444',
    contactId: 'bbbb2222-2222-4222-8222-222222222222',
    jid: '5511998887766@s.whatsapp.net',
    textMessage: '📍 Localização (-23.600974, -46.765252)',
    messageType: 'location',
    rawPayload: {
      message: {
        locationMessage: {
          degreesLatitude: -23.600974,
          degreesLongitude: -46.765252,
          name: 'Casa Maria 09'
        }
      }
    },
    botSettings: { id: 'bot-1', name: 'Luna Recepção' },
    sock: mockSock,
    supabaseClient: mockSupabase,
    realtimeClient: mockRealtime
  });

  assert.match(mariaReply, /Prontinho, Maria! Já repassei agora mesmo para o nosso entregador Leonardo! 🛵/);
  assert.equal(sentPackets.length, 3);
  assert.equal(sentPackets[1].targetJid, '5511987690289@s.whatsapp.net');
  assert.match(sentPackets[1].payload.text, /https:\/\/www\.google\.com\/maps\?q=-23\.600974,-46\.765252/);
  assert.equal(sentPackets[2].targetJid, '5511987690289@s.whatsapp.net');
  assert.equal(sentPackets[2].payload.location.degreesLatitude, -23.600974);

  // 3. Adversarial Regression #2: Order completes (`🎉 SEU PEDIDO FOI CONCLUÍDO 🎉`) ->
  // MUST resolve bridge in RAM + DB on BOTH customer and courier, AND subsequent complaint ("Faltou a batata frita!")
  // MUST NOT be hijacked by Leg B (zero messages to Leo) and MUST trigger post-delivery complaint escalation!
  const completedAtIso = new Date(Date.now() - 2 * 60 * 1000).toISOString();
  const realtimeUpdates = [];
  const trackingRealtime = {
    async publishInboxEvent(tId, ev, payload) {
      realtimeUpdates.push({ tId, ev, payload });
    }
  };

  await processPdvKdsLifecycleEvent({
    supabase: mockSupabase,
    realtime: trackingRealtime,
    tenantId: 'tenant-bp',
    instanceId: 'inst-bp',
    conversationId: 'dddd4444-4444-4444-8444-444444444444',
    contactId: 'bbbb2222-2222-4222-8222-222222222222',
    text: '🎉 *SEU PEDIDO FOI CONCLUÍDO* 🎉\n🖊️ *Avalie sua experiência*\nObrigado pela preferência!',
    timestamp: completedAtIso
  });

  const mariaAfterClose = mockSupabase.db.contacts.find((c) => c.id === 'bbbb2222-2222-4222-8222-222222222222');
  const leoAfterClose = mockSupabase.db.contacts.find((c) => c.id === 'aaaa1111-1111-4111-8111-111111111111');
  assert.equal(mariaAfterClose.customer_profile.active_order.stage, 'CONCLUIDO');
  assert.equal(mariaAfterClose.customer_profile.active_delivery_bridge.status, 'RESOLVED', 'Customer bridge must be RESOLVED');
  assert.equal(leoAfterClose.customer_profile.active_delivery_bridge.status, 'RESOLVED', 'Courier bridge must ALSO be RESOLVED');
  assert.ok(
    realtimeUpdates.some((u) => u.ev === 'contact.updated' && u.payload.contact_id === 'aaaa1111-1111-4111-8111-111111111111'),
    'Must emit contact.updated for courier when order closes active bridge'
  );

  const packetsBeforeComplaint = sentPackets.length;
  const complaintReply = await AutomationWorker.generateResponse({
    tenantId: 'tenant-bp',
    instanceId: 'inst-bp',
    conversationId: 'dddd4444-4444-4444-8444-444444444444',
    contactId: 'bbbb2222-2222-4222-8222-222222222222',
    jid: '5511998887766@s.whatsapp.net',
    textMessage: 'Oi, faltou a batata frita no meu pedido!',
    botSettings: { id: 'bot-1', name: 'Luna Recepção' },
    sock: mockSock,
    supabaseClient: mockSupabase,
    realtimeClient: trackingRealtime
  });

  assert.equal(sentPackets.length, packetsBeforeComplaint, 'Post-delivery complaint after CONCLUIDO must NOT be forwarded to motoboy via Leg B!');
  assert.match(complaintReply, /sinto muito/i);
  assert.match(complaintReply, /#14453/);
  const mariaAfterComplaint = mockSupabase.db.contacts.find((c) => c.id === 'bbbb2222-2222-4222-8222-222222222222');
  assert.equal(mariaAfterComplaint.customer_profile.active_order.has_post_delivery_issue, true);
  assert.ok(
    mockSupabase.db.contact_notes.some(
      (n) => n.contact_id === 'bbbb2222-2222-4222-8222-222222222222' && n.content.includes('🚨 [OCORRÊNCIA PÓS-ENTREGA — ANOTAÇÃO CRM]')
    ),
    'Must record post-delivery CRM internal note after CONCLUIDO'
  );

  // 4. Adversarial Outage Check (`activeGenAI` truthy as on `main` with GEMINI_API_KEY, throwing 503 AND returning empty):
  // BOTH post-delivery complaints AND active shift courier chats MUST remain 100% shielded from sales welcome greetings!
  genAIMode = 'throwing';
  const complaintDuringOutage = await AutomationWorker.generateResponse({
    tenantId: 'tenant-bp',
    instanceId: 'inst-bp',
    conversationId: 'dddd4444-4444-4444-8444-444444444444',
    contactId: 'bbbb2222-2222-4222-8222-222222222222',
    jid: '5511998887766@s.whatsapp.net',
    textMessage: 'E o lanche também chegou todo frio!',
    botSettings: { id: 'bot-1', name: 'Luna Recepção' },
    sock: mockSock,
    supabaseClient: mockSupabase,
    realtimeClient: trackingRealtime
  });
  assert.match(complaintDuringOutage, /sinto muito/i, 'Throwing activeGenAI catch path must still apologize empathetically');
  assert.match(complaintDuringOutage, /#14453/);
  assert.doesNotMatch(complaintDuringOutage, /fazer um pedido|cardápio|bem-vindo/i);

  const courierGreetingDuringOutage = await AutomationWorker.generateResponse({
    tenantId: 'tenant-bp',
    instanceId: 'inst-bp',
    conversationId: 'cccc3333-3333-4333-8333-333333333333',
    contactId: 'aaaa1111-1111-4111-8111-111111111111',
    jid: '5511987690289@s.whatsapp.net',
    textMessage: 'Boa noite Luna, beleza?',
    botSettings: { id: 'bot-1', name: 'Luna Recepção' },
    sock: mockSock,
    supabaseClient: mockSupabase,
    realtimeClient: trackingRealtime
  });
  assert.match(courierGreetingDuringOutage, /apoio de logística/i, 'Throwing activeGenAI catch path must reply in logistics mode to courier');
  assert.doesNotMatch(courierGreetingDuringOutage, /fazer um pedido|cardápio|bem-vindo/i);

  genAIMode = 'empty';
  const complaintOnEmptyModel = await AutomationWorker.generateResponse({
    tenantId: 'tenant-bp',
    instanceId: 'inst-bp',
    conversationId: 'dddd4444-4444-4444-8444-444444444444',
    contactId: 'bbbb2222-2222-4222-8222-222222222222',
    jid: '5511998887766@s.whatsapp.net',
    textMessage: 'O refrigerante veio errado também!',
    botSettings: { id: 'bot-1', name: 'Luna Recepção' },
    sock: mockSock,
    supabaseClient: mockSupabase,
    realtimeClient: trackingRealtime
  });
  assert.match(complaintOnEmptyModel, /sinto muito/i, 'Empty Gemini response fallback must still apologize empathetically');
  assert.doesNotMatch(complaintOnEmptyModel, /fazer um pedido|cardápio|bem-vindo/i);
});

test('9. Adversarial Regressions #1 & #3: Leo Boy Burguer survives 2nd KDS ping in EventProcessor, checkCanSendAiResponse honors UI "IA Luna Pausada" system msg, and proactive GPS pin passes checkCanSendAiResponse on open chats', async () => {
  resetPdvKdsLifecycleCacheForTests();
  resetCourierRosterCacheForTests();
  resetCourierCustomerBridgeCacheForTests();

  const instId = '99990000-0000-4000-8000-000000000001';
  const leoId = '99990000-0000-4000-8000-000000000002';
  const leoConvId = '99990000-0000-4000-8000-000000000003';
  const custId = '99990000-0000-4000-8000-000000000004';
  const custConvId = '99990000-0000-4000-8000-000000000005';

  const t1Sec = Math.floor(Date.now() / 1000) - 600; // 10m ago
  const t2Sec = Math.floor(Date.now() / 1000) - 300; // 5m ago
  const todayKey = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(new Date());

  const mockSupabase = createInMemorySupabase({
    whatsapp_instances: [{ id: instId, tenant_id: 'tenant-bp', settings: {} }],
    contacts: [
      {
        id: leoId,
        tenant_id: 'tenant-bp',
        instance_id: instId,
        phone: '5511987690289',
        name: 'Leo🙃',
        custom_name: 'Leo Boy Burguer',
        whatsapp_jid: '5511987690289@s.whatsapp.net',
        bot_status: 'paused', // Legacy contact pause
        tags: [],
        customer_profile: {}
      },
      {
        id: custId,
        tenant_id: 'tenant-bp',
        instance_id: instId,
        phone: '5511966665555',
        name: 'Carlos Mendes',
        whatsapp_jid: '5511966665555@s.whatsapp.net',
        bot_status: 'active',
        tags: [],
        customer_profile: {
          active_order: {
            order_key: `order:14499:${todayKey}`,
            order_number: '14499',
            modality: 'delivery',
            stage: 'SAIU_PARA_ENTREGA',
            date_key: todayKey,
            dispatched_at: new Date().toISOString(),
            courier_name: 'Leonardo De Jesus Rocha',
            courier_contact_id: leoId,
            courier_phone: '5511987690289',
            address_summary: 'Rua X, 50'
          }
        }
      }
    ],
    conversations: [
      {
        id: leoConvId,
        tenant_id: 'tenant-bp',
        instance_id: instId,
        contact_id: leoId,
        status: 'open',
        ai_paused: true,
        ai_paused_manually: true,
        updated_at: new Date(Date.now() - 86400000).toISOString()
      },
      {
        id: custConvId,
        tenant_id: 'tenant-bp',
        instance_id: instId,
        contact_id: custId,
        status: 'open',
        ai_paused: true,
        ai_paused_manually: false,
        updated_at: new Date().toISOString()
      }
    ]
  });

  const ep = new EventProcessor({
    startBackgroundLoops: false,
    autoFlushOnEnqueue: false,
    supabase: mockSupabase,
    realtime: { publishInboxEvent: async () => {} }
  });
  ep.validInstancesCache.set(instId, Date.now());

  // 1st KDS ping ("Pedido 1 aguardando retirada!") enrolls Leo at T-10m
  await ep.handleMessageUpsert(
    'tenant-bp',
    instId,
    { user: { id: '5511947758860:1@s.whatsapp.net' } },
    {
      type: 'notify',
      messages: [
        {
          key: { id: 'KDS_PING_1', fromMe: true, remoteJid: '5511987690289@s.whatsapp.net' },
          messageTimestamp: t1Sec,
          message: { conversation: 'Pedido 1 aguardando retirada!' }
        }
      ]
    }
  );
  await ep.flushQueue();
  await new Promise((r) => setTimeout(r, 40));

  // 2nd KDS ping ("Pedido 2 aguardando retirada!") arrives 5 minutes later, bumping conversations.updated_at!
  await ep.handleMessageUpsert(
    'tenant-bp',
    instId,
    { user: { id: '5511947758860:1@s.whatsapp.net' } },
    {
      type: 'notify',
      messages: [
        {
          key: { id: 'KDS_PING_2', fromMe: true, remoteJid: '5511987690289@s.whatsapp.net' },
          messageTimestamp: t2Sec,
          message: { conversation: 'Pedido 2 aguardando retirada!' }
        }
      ]
    }
  );
  await ep.flushQueue();
  await new Promise((r) => setTimeout(r, 40));

  // Regression #1a: checkCanSendAiResponse MUST still allow Leo after 2nd KDS ping!
  const leoCheckAfter2ndPing = await AutomationWorker.checkCanSendAiResponse(
    leoConvId,
    leoId,
    '5511987690289@s.whatsapp.net',
    mockSupabase,
    instId
  );
  assert.equal(leoCheckAfter2ndPing.allowed, true, 'Leo MUST NOT be blocked after 2nd KDS ping bumps updated_at');
  assert.equal(leoCheckAfter2ndPing.isCourierMode, true);

  // Regression #1b: Operator clicks UI Pause -> inserts system message "⏸️ IA Luna Pausada..." during current shift
  mockSupabase.db.messages.push({
    id: 'sys-pause-1',
    conversation_id: leoConvId,
    sender_type: 'system',
    direction: 'outbound',
    text_content: '⏸️ IA Luna Pausada manualmente por Ronaldo',
    timestamp: new Date().toISOString()
  });
  const leoCheckAfterUiPause = await AutomationWorker.checkCanSendAiResponse(
    leoConvId,
    leoId,
    '5511987690289@s.whatsapp.net',
    mockSupabase,
    instId
  );
  assert.equal(leoCheckAfterUiPause.allowed, false, 'checkCanSendAiResponse must see UI system pause message via humanGuard.messages');
  assert.match(leoCheckAfterUiPause.reason, /manual_system_pause_during_shift/);

  // Regression #3: Customer on `open` chat (`SAIU_PARA_ENTREGA`, no prior Leg A) sends proactive GPS pin -> checkCanSendAiResponse allows!
  const gpsPayload = {
    message: {
      locationMessage: {
        degreesLatitude: -23.605,
        degreesLongitude: -46.761,
        name: 'Portão Casa 50'
      }
    }
  };
  const proactiveGpsCheck = await AutomationWorker.checkCanSendAiResponse(
    custConvId,
    custId,
    '5511966665555@s.whatsapp.net',
    mockSupabase,
    instId,
    {
      tenantId: 'tenant-bp',
      messageType: 'location',
      rawPayload: gpsPayload,
      textMessage: '📍 Localização (-23.605, -46.761)'
    }
  );
  assert.equal(proactiveGpsCheck.allowed, true, 'Proactive GPS pin on SAIU_PARA_ENTREGA must pass checkCanSendAiResponse on open chat');
  assert.equal(proactiveGpsCheck.isDeliveryBridgeMode, true);
});
