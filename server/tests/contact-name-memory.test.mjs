import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isContactNameMissingOrNumeric,
  extractCustomerNameFromAutomationText,
  extractCustomerNameFromMessages,
  syncContactNameIfMissing,
  resolveAndHydrateContactName,
  consumePendingExtractedContactName,
  backfillUnnamedContactsFromAutomationMessages
} from '../src/automation-worker/contact-name-memory.js';
import { resolveBatchContactName } from '../src/event-processor/helpers.js';

function createMockSupabase({ contacts = [], conversations = [], messages = [], instances = [] } = {}) {
  const contactRows = contacts.map((c) => ({ ...c }));
  const convRows = conversations.map((c) => ({ ...c }));
  const msgRows = messages.map((m) => ({ ...m }));
  const instanceRows = instances.map((i) => ({ ...i }));
  const updates = [];

  const applyFilters = (rows, filters) =>
    rows.filter((row) =>
      filters.every((f) => {
        if (f.type === 'eq') return row[f.col] === f.val;
        if (f.type === 'in') return Array.isArray(f.val) && f.val.includes(row[f.col]);
        return true;
      })
    );

  return {
    updates,
    getContactById: (id) => contactRows.find((c) => c.id === id) || null,
    from(table) {
      const state = {
        table,
        filters: [],
        orderCol: null,
        orderAsc: true,
        limitNum: null,
        updatePayload: null
      };

      const sourceRows =
        table === 'contacts'
          ? contactRows
          : table === 'conversations'
            ? convRows
            : table === 'whatsapp_instances'
              ? instanceRows
              : msgRows;

      const execSelect = () => {
        let rows = applyFilters(sourceRows, state.filters);
        if (state.orderCol) {
          rows = [...rows].sort((a, b) => {
            const av = a[state.orderCol] ?? '';
            const bv = b[state.orderCol] ?? '';
            if (av === bv) return 0;
            return state.orderAsc ? (av < bv ? -1 : 1) : av > bv ? -1 : 1;
          });
        }
        if (typeof state.limitNum === 'number') {
          rows = rows.slice(0, state.limitNum);
        }
        return { data: rows.map((r) => ({ ...r })), error: null };
      };

      const builder = {
        select() {
          return builder;
        },
        update(payload) {
          state.updatePayload = payload;
          return builder;
        },
        eq(col, val) {
          state.filters.push({ type: 'eq', col, val });
          if (state.updatePayload && table === 'contacts') {
            const matched = applyFilters(contactRows, state.filters);
            for (const row of matched) {
              Object.assign(row, state.updatePayload);
              updates.push({ id: row.id, payload: { ...state.updatePayload } });
            }
          }
          return builder;
        },
        in(col, val) {
          state.filters.push({ type: 'in', col, val });
          return builder;
        },
        order(col, opts = {}) {
          state.orderCol = col;
          state.orderAsc = opts.ascending !== false;
          return builder;
        },
        limit(n) {
          state.limitNum = n;
          return builder;
        },
        maybeSingle() {
          if (state.updatePayload) {
            return Promise.resolve({ data: null, error: null });
          }
          const res = execSelect();
          return Promise.resolve({ data: res.data[0] || null, error: null });
        },
        then(resolve, reject) {
          if (state.updatePayload) {
            return Promise.resolve({ data: null, error: null }).then(resolve, reject);
          }
          return Promise.resolve(execSelect()).then(resolve, reject);
        }
      };
      return builder;
    }
  };
}

test('isContactNameMissingOrNumeric identifies phone-only, placeholder, JID, and empty names vs real names', () => {
  assert.equal(isContactNameMissingOrNumeric({ name: '5511986864041', phone: '5511986864041' }), true);
  assert.equal(isContactNameMissingOrNumeric({ name: '(11) 98686-4041', phone: '5511986864041' }), true);
  assert.equal(isContactNameMissingOrNumeric({ name: '5511986864041@s.whatsapp.net', phone: '5511986864041' }), true);
  assert.equal(isContactNameMissingOrNumeric({ name: 'Cliente', phone: '5511986864041' }), true);
  assert.equal(isContactNameMissingOrNumeric({ name: '', phone: '5511986864041' }), true);
  assert.equal(isContactNameMissingOrNumeric({ name: 'Burguer Plus', phone: '5511986864041' }, '5511986864041', ['Burguer Plus']), true);

  assert.equal(isContactNameMissingOrNumeric({ name: 'Vinicius Greco', phone: '5511986864041' }), false);
  assert.equal(isContactNameMissingOrNumeric({ name: '5511986864041', custom_name: 'Vini', phone: '5511986864041' }), false);
});

test('extractCustomerNameFromAutomationText extracts DataDivas order customer name and ignores delivery driver block', () => {
  const orderMsg = [
    '⭐*Segue seu pedido*⭐',
    '',
    '*Pedido N°*: 13495',
    '*Nome*: Vinicius Greco',
    '*End*: Av. José André De Moraes, 1143',
    '*Bairro*: Jardim Monte Alegre',
    '*Cidade*: Taboão Da Serra - SP',
    '*Complemento*: Apto 213a'
  ].join('\r\n');

  assert.equal(
    extractCustomerNameFromAutomationText(orderMsg, { blockedNames: ['Burguer Plus'], phone: '5511986864041' }),
    'Vinicius Greco'
  );

  const driverTrackingMsg = [
    '🛵 *SEU PEDIDO ESTÁ A CAMINHO!* 🛵',
    '',
    '📌 *Informações da Entrega:*',
    '*Pedido N°:* 13495',
    '',
    '📌 *Informações do Entregador:*',
    '*Nome:* Marcella Burguer',
    '*Telefone:* (11) 94321-6659'
  ].join('\r\n');

  assert.equal(
    extractCustomerNameFromAutomationText(driverTrackingMsg, { blockedNames: ['Burguer Plus'], phone: '5511986864041' }),
    null
  );
});

test('extractCustomerNameFromAutomationText rejects emoji-only pickup notifications and non-name greetings', () => {
  assert.equal(
    extractCustomerNameFromAutomationText('Atenção, 🥳🥳🥳\n\nSeu pedido está pronto e aguardando retirada!'),
    null
  );
  assert.equal(
    extractCustomerNameFromAutomationText('Pedido 19 aguardando retirada!'),
    null
  );
  assert.equal(
    extractCustomerNameFromAutomationText('Olá, seja bem-vindo(a) à X-Point Soluções!'),
    null
  );
  assert.equal(
    extractCustomerNameFromAutomationText('Olá, tudo bem? Como posso ajudar?'),
    null
  );
  assert.equal(
    extractCustomerNameFromAutomationText('Olá, Vinicius Greco! Seu pedido já saiu para entrega.'),
    'Vinicius Greco'
  );
  assert.equal(
    extractCustomerNameFromAutomationText('Pedido N° 35568 | *Nome*: Sabrina Vitória | *End*: Rua X, 10'),
    'Sabrina Vitória'
  );
  assert.equal(
    extractCustomerNameFromAutomationText('*Nome*: consumIdOr não identificado\n*Pedido*: 12'),
    null
  );
});

test('extractCustomerNameFromMessages handles real Vinicius Greco conversation timeline accurately', () => {
  const messages = [
    {
      sender_type: 'automation',
      direction: 'outbound',
      text_content: 'Atenção, 🥳🥳🥳\n\nSeu pedido está pronto e aguardando retirada!',
      timestamp: '2026-12-05T02:03:57.000Z'
    },
    {
      sender_type: 'automation',
      direction: 'outbound',
      text_content: '⭐ *Segue seu pedido* ⭐\r\n*Senha N°*: 10\r\n*RETIRADA NO BALCAO*',
      timestamp: '2026-12-05T01:49:51.000Z'
    },
    {
      sender_type: 'automation',
      direction: 'outbound',
      text_content:
        '🛵 *SEU PEDIDO ESTÁ A CAMINHO!* 🛵\r\n📌 *Informações do Entregador:*\r\n*Nome:* Marcella Burguer',
      timestamp: '2026-09-18T18:00:47.000Z'
    },
    {
      sender_type: 'automation',
      direction: 'outbound',
      text_content:
        '⭐*Segue seu pedido*⭐\r\n*Pedido N°*: 13495\r\n*Nome*: Vinicius Greco\r\n*End*: Av. José André De Moraes, 1143',
      timestamp: '2026-09-18T17:52:28.000Z'
    }
  ];

  assert.equal(
    extractCustomerNameFromMessages(messages, { blockedNames: ['Burguer Plus'], phone: '5511986864041' }),
    'Vinicius Greco'
  );
});

test('syncContactNameIfMissing updates phone-only contact automatically without overwriting existing human/custom names', async () => {
  const tenantId = '9057ca36-0b29-4fe5-89fb-be5e13387030';
  const unnamedContact = {
    id: '6759b888-2c98-4626-a90d-7e3d8ea66f9f',
    tenant_id: tenantId,
    phone: '5511986864041',
    name: '5511986864041',
    custom_name: null,
    whatsapp_jid: '5511986864041@s.whatsapp.net'
  };
  const namedContact = {
    id: 'aaaa1111-2c98-4626-a90d-7e3d8ea66f9f',
    tenant_id: tenantId,
    phone: '5511999990000',
    name: 'Marcos Oliveira',
    custom_name: null,
    whatsapp_jid: '5511999990000@s.whatsapp.net'
  };

  const mockDb = createMockSupabase({ contacts: [unnamedContact, namedContact] });

  const res1 = await syncContactNameIfMissing({
    supabase: mockDb,
    tenantId,
    phone: '5511986864041',
    text: '*Pedido N°*: 13495\n*Nome*: vinicius greco\n*End*: Av. Teste, 10',
    blockedNames: ['Burguer Plus']
  });

  assert.equal(res1.updated, true);
  assert.equal(res1.name, 'Vinicius Greco');
  assert.equal(mockDb.getContactById(unnamedContact.id).name, 'Vinicius Greco');

  const res2 = await syncContactNameIfMissing({
    supabase: mockDb,
    tenantId,
    phone: '5511999990000',
    text: '*Pedido N°*: 999\n*Nome*: Outro Nome\n*End*: Av. Teste, 10'
  });

  assert.equal(res2.updated, false);
  assert.equal(mockDb.getContactById(namedContact.id).name, 'Marcos Oliveira');
});

test('syncContactNameIfMissing caches extracted name in RAM when contact does not exist yet so ingestion picks it up', async () => {
  const tenantId = 'tenant-cache-test';
  const mockDb = createMockSupabase({ contacts: [] });

  const res = await syncContactNameIfMissing({
    supabase: mockDb,
    tenantId,
    phone: '5511988887777',
    text: '⭐*Segue seu pedido*⭐\n*Nome*: Camila Ferreira\n*End*: Rua Azul, 50'
  });

  assert.equal(res.updated, false);
  assert.equal(res.cached, true);
  assert.equal(res.name, 'Camila Ferreira');

  const pendingName = consumePendingExtractedContactName(tenantId, '5511988887777');
  assert.equal(pendingName, 'Camila Ferreira');
  assert.equal(consumePendingExtractedContactName(tenantId, '5511988887777'), null);
});

test('resolveAndHydrateContactName hydrates unnamed contact from conversation message history', async () => {
  const tenantId = '9057ca36-0b29-4fe5-89fb-be5e13387030';
  const contactId = '6759b888-2c98-4626-a90d-7e3d8ea66f9f';
  const convId = '7254cf8e-c351-470c-980a-5560c211e4c5';

  const mockDb = createMockSupabase({
    contacts: [
      {
        id: contactId,
        tenant_id: tenantId,
        phone: '5511986864041',
        name: '5511986864041',
        custom_name: null
      }
    ],
    conversations: [
      {
        id: convId,
        tenant_id: tenantId,
        contact_id: contactId,
        updated_at: '2026-12-05T02:03:57.000Z'
      }
    ],
    messages: [
      {
        conversation_id: convId,
        sender_type: 'automation',
        direction: 'outbound',
        text_content: 'Atenção, 🥳🥳🥳\n\nSeu pedido está pronto e aguardando retirada!',
        timestamp: '2026-12-05T02:03:57.000Z'
      },
      {
        conversation_id: convId,
        sender_type: 'automation',
        direction: 'outbound',
        text_content: '🛵 *SEU PEDIDO ESTÁ A CAMINHO!* 🛵\r\n📌 *Informações do Entregador:*\r\n*Nome:* Marcella Burguer',
        timestamp: '2026-09-18T18:00:47.000Z'
      },
      {
        conversation_id: convId,
        sender_type: 'automation',
        direction: 'outbound',
        text_content: '⭐*Segue seu pedido*⭐\r\n*Pedido N°*: 13495\r\n*Nome*: Vinicius Greco\r\n*End*: Av. José André De Moraes, 1143',
        timestamp: '2026-09-18T17:52:28.000Z'
      }
    ]
  });

  const hydrated = await resolveAndHydrateContactName({
    supabase: mockDb,
    tenantId,
    contactInfo: {
      id: contactId,
      tenant_id: tenantId,
      phone: '5511986864041',
      name: '5511986864041',
      custom_name: null
    },
    blockedNames: ['Burguer Plus'],
    force: true
  });

  assert.equal(hydrated.name, 'Vinicius Greco');
  assert.equal(mockDb.getContactById(contactId).name, 'Vinicius Greco');
});

test('resolveBatchContactName accepts extracted PDV name over numeric phone while protecting existing custom/real names', () => {
  const phone = '5511986864041';
  const extracted = extractCustomerNameFromAutomationText('*Pedido N°*: 13495\n*Nome*: Vinicius Greco\n*End*: Av. X, 1', { phone });
  assert.equal(extracted, 'Vinicius Greco');

  assert.equal(resolveBatchContactName({ name: phone, custom_name: null, phone }, extracted, phone), 'Vinicius Greco');
  assert.equal(resolveBatchContactName({ name: 'Cliente Antigo', custom_name: null, phone }, extracted, phone), 'Cliente Antigo');
  assert.equal(resolveBatchContactName({ name: phone, custom_name: 'Meu VIP', phone }, extracted, phone), 'Meu VIP');
});

test('backfillUnnamedContactsFromAutomationMessages updates unnamed individual contacts and skips groups and named contacts', async () => {
  const tenantId = 'tenant-bf';
  const mockDb = createMockSupabase({
    instances: [{ tenant_id: tenantId, display_name: 'Burguer Plus' }],
    contacts: [
      { id: 'c1', tenant_id: tenantId, phone: '5511986864041', name: '5511986864041', custom_name: null },
      { id: 'c2', tenant_id: tenantId, phone: '5511999991111', name: 'Ana Beatriz', custom_name: null },
      { id: 'c3', tenant_id: tenantId, phone: '120363000000@g.us', name: '120363000000@g.us', custom_name: null, whatsapp_jid: '120363000000@g.us' }
    ],
    conversations: [
      { id: 'v1', tenant_id: tenantId, contact_id: 'c1', updated_at: '2026-12-05T01:00:00Z' },
      { id: 'v2', tenant_id: tenantId, contact_id: 'c2', updated_at: '2026-12-05T01:00:00Z' },
      { id: 'v3', tenant_id: tenantId, contact_id: 'c3', updated_at: '2026-12-05T01:00:00Z' }
    ],
    messages: [
      { conversation_id: 'v1', sender_type: 'automation', direction: 'outbound', text_content: '*Nome*: Vinicius Greco\n*End*: Rua 1, 10', timestamp: '2026-12-05T01:00:00Z' },
      { conversation_id: 'v2', sender_type: 'automation', direction: 'outbound', text_content: '*Nome*: Outro Nome', timestamp: '2026-12-05T01:00:00Z' },
      { conversation_id: 'v3', sender_type: 'automation', direction: 'outbound', text_content: '*Nome*: Ignorar Grupo', timestamp: '2026-12-05T01:00:00Z' }
    ]
  });

  const summary = await backfillUnnamedContactsFromAutomationMessages({ supabase: mockDb, tenantId });
  assert.equal(summary.scanned, 3);
  assert.equal(summary.unnamedCount, 1);
  assert.equal(summary.updatedCount, 1);
  assert.equal(mockDb.getContactById('c1').name, 'Vinicius Greco');
  assert.equal(mockDb.getContactById('c2').name, 'Ana Beatriz');
});
