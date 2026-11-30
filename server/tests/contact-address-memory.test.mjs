import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parsePdvAddressLine,
  extractStructuredAddressFromMessages,
  mergeContactAddressKnowledge,
  evaluateContactAddressStatus
} from '../src/automation-worker/contact-address-memory.js';

test('parsePdvAddressLine extracts street, number, and apartment/complement from DataDivas/PDV lines', () => {
  const parsed = parsePdvAddressLine('Rua Das Magnolias, 193, Ap: casa 09');
  assert.equal(parsed.street, 'Rua Das Magnolias');
  assert.equal(parsed.number, '193');
  assert.equal(parsed.ap, 'casa 09');
});

test('extractStructuredAddressFromMessages harvests full address from DataDivas order and client replies (Maria Aparecida case)', () => {
  const messages = [
    {
      sender_type: 'bot',
      direction: 'outbound',
      text_content: 'Para a entrega, poderia me informar o CEP e o número da sua residência, por favor?',
      timestamp: '2026-11-29T01:36:30.540Z'
    },
    {
      sender_type: 'client',
      direction: 'inbound',
      text_content: '06754100',
      timestamp: '2026-11-29T01:37:03.000Z'
    },
    {
      sender_type: 'bot',
      direction: 'outbound',
      text_content: 'Agora, para eu conseguir finalizar o endereço, qual é o **número** da sua residência?',
      timestamp: '2026-11-29T01:37:33.382Z'
    },
    {
      sender_type: 'client',
      direction: 'inbound',
      text_content: '193 casa 9\nDigitar 1939 no interfone',
      timestamp: '2026-11-29T01:37:48.000Z'
    },
    {
      sender_type: 'automation',
      direction: 'outbound',
      text_content:
        '🛵 *SEU PEDIDO ESTÁ A CAMINHO!* 🛵\r\n📌 *Informações da Entrega:*\r\n*Pedido N°:* 19\r\n*End*: Rua Das Magnólias, 193, Ap: Casa 09\r\n*Bairro*: Parque Assunção\r\n*Cidade*: Taboão Da Serra - SP\r\n*Complemento*: Digitar 1939 No Interfone\r\n*Ponto de referencia*: Digitar 1939 No Interfone',
      timestamp: '2026-11-29T01:50:02.000Z'
    }
  ];

  const discovered = extractStructuredAddressFromMessages(messages);
  assert.ok(discovered);
  assert.equal(discovered.cep, '06754100');
  assert.equal(discovered.street, 'Rua Das Magnólias');
  assert.equal(discovered.number, '193');
  assert.equal(discovered.ap, 'Casa 09');
  assert.equal(discovered.neighborhood, 'Parque Assunção');
  assert.equal(discovered.city, 'Taboão Da Serra');
  assert.equal(discovered.state, 'SP');
  assert.equal(discovered.reference, 'Digitar 1939 No Interfone');

  const partialContact = {
    id: '3955fbba-9aec-430e-8d96-bdf0de852794',
    name: 'Maria Aparecida',
    cep: '06754100',
    address_street: 'Rua das Magnólias',
    address_number: null,
    address_neighborhood: 'Parque Assunção',
    address_city: 'Taboão da Serra',
    addresses: []
  };

  const { hydratedContact, needsDatabaseSync } = mergeContactAddressKnowledge(partialContact, discovered);
  assert.equal(needsDatabaseSync, true);
  assert.equal(hydratedContact.address_number, '193');
  assert.equal(hydratedContact.ap, 'Casa 09');
  assert.equal(hydratedContact.reference, 'Digitar 1939 No Interfone');

  const status = evaluateContactAddressStatus(hydratedContact);
  assert.equal(status.hasCompleteAddress, true);
  assert.ok(status.formattedSummary.includes('Rua das Magnólias, Nº 193'));
  assert.ok(status.formattedSummary.includes('Casa 09'));
  assert.ok(status.formattedSummary.includes('Digitar 1939 No Interfone'));
});
