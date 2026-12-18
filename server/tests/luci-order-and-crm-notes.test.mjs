import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildOfficialGastrofoodFinalizePayload,
  sanitizeOfficialGastrofoodFinalizePayload,
  compactGastrofoodPayloadForVarcharRetry
} from '../src/automation-worker/gastrofood-menu-helper.js';

import {
  buildOrderFailurePrinterMessage
} from '../src/automation-worker/aviso-impressao-helper.js';

import {
  recordAiCrmInternalNote,
  formatAiCrmDiagnosticNote,
  resetCrmNoteDedupCacheForTests
} from '../src/automation-worker/crm-internal-note-helper.js';

// Realistic BurguerPlus catalog fixture reproducing Luci Justino's exact scenario:
// - "SALMÃO GRELHADO" (R$ 54,00, codigo "596") has 3 steps (ponto, acompanhamentos, descartáveis) and NO "Molhos" step.
// - "Porcao De Salame" (R$ 24,00, codigo "207") has a "Molhos" step containing "Molho verde" (R$ 3,50, codigo "1840", opcao_id UUID).
// - There is NO standalone top-level "Molho Verde" product in cardapio_produtos.
function buildBurguerPlusFixture() {
  const grupos = [
    { id: '95B4EA39-1393-4356-91DB-68B2400D007E', descricao: 'Refeições', ativo: true, TipoGrupo: 1, MostrarDelivery: true, TemProduto: true, Status: 1 },
    { id: '60466601-DFA7-495A-A08F-653AC38AF122', descricao: 'Porções', ativo: true, TipoGrupo: 1, MostrarDelivery: true, TemProduto: true, Status: 1 },
    { id: '552D1563-9154-4587-8747-FEB57690AB33', descricao: 'Bebidas', ativo: true, TipoGrupo: 1, MostrarDelivery: true, TemProduto: true, Status: 1 }
  ];

  const produtos = [
    {
      id: 'BBBCD268-11E7-4D31-A3B3-4085B0EF6FAF',
      grupo_id: '95B4EA39-1393-4356-91DB-68B2400D007E',
      name: 'SALMÃO GRELHADO',
      price: 54,
      ativo: true,
      codigo: '596',
      codigo_pdv: '01004',
      tem_passos: true,
      Status: 1,
      MostrarDelivery: true
    },
    {
      id: '50E8493B-39CB-4692-99BE-3038E85DBE27',
      grupo_id: '60466601-DFA7-495A-A08F-653AC38AF122',
      name: 'Porcao De Salame',
      price: 24,
      ativo: true,
      codigo: '207',
      codigo_pdv: '41',
      tem_passos: true,
      Status: 1,
      MostrarDelivery: true
    },
    {
      id: '9D6049BE-16B3-4562-82EC-999D51567FEB',
      grupo_id: '552D1563-9154-4587-8747-FEB57690AB33',
      name: 'Refrigerante 600 ml',
      price: 0,
      ativo: true,
      codigo: '1102',
      codigo_pdv: '91',
      tem_passos: true,
      Status: 1,
      MostrarDelivery: true
    }
  ];

  const passosByProduto = new Map([
    [
      'BBBCD268-11E7-4D31-A3B3-4085B0EF6FAF',
      [
        {
          id: '0637A901-A0C5-4A89-89B9-D88759D03308_BBBCD268-11E7-4D31-A3B3-4085B0EF6FAF',
          produto_id: 'BBBCD268-11E7-4D31-A3B3-4085B0EF6FAF',
          pergunta: 'Escolha o ponto da carne',
          qtd_min: 1,
          qtd_max: 1,
          qtd_free: 0,
          numero_passo: 1,
          tipo_calc_custom: 0,
          obrigatorio: false,
          ativo: true,
          opcoes: [
            {
              id: '84515970-2A6E-4319-AFB9-8EE346648BCC_0637A901-A0C5-4A89-89B9-D88759D03308_BBBCD268-11E7-4D31-A3B3-4085B0EF6FAF',
              produto_opcao_id: '84515970-2A6E-4319-AFB9-8EE346648BCC',
              descricao: 'Ao ponto',
              preco: 0,
              codigo: '1065',
              codigo_pdv: 'C31',
              ativo: true
            }
          ]
        },
        {
          id: '26F692D4-CEFB-4F70-8CA9-66E34A7659F1_BBBCD268-11E7-4D31-A3B3-4085B0EF6FAF',
          produto_id: 'BBBCD268-11E7-4D31-A3B3-4085B0EF6FAF',
          pergunta: 'Escolha até 3 acompanhamentos',
          qtd_min: 0,
          qtd_max: 8,
          qtd_free: 3,
          numero_passo: 2,
          tipo_calc_custom: 0,
          obrigatorio: false,
          ativo: true,
          opcoes: [
            {
              id: '1085_opt',
              produto_opcao_id: 'B1111111-1111-4111-8111-111111111111',
              descricao: 'Arroz Branco',
              preco: 8,
              codigo: '1085',
              codigo_pdv: 'C021',
              ativo: true
            },
            {
              id: '1088_opt',
              produto_opcao_id: 'B2222222-2222-4222-8222-222222222222',
              descricao: 'Farofa',
              preco: 6,
              codigo: '1088',
              codigo_pdv: 'C024',
              ativo: true
            },
            {
              id: '1109_opt',
              produto_opcao_id: '0FE0B847-BAF4-4FF5-9BE4-CB6535427710',
              descricao: 'Fritas',
              preco: 10,
              codigo: '1109',
              codigo_pdv: 'C025',
              ativo: true
            }
          ]
        },
        {
          id: '18E617CB-053A-47E7-AEA5-E5866B74FDEA_BBBCD268-11E7-4D31-A3B3-4085B0EF6FAF',
          produto_id: 'BBBCD268-11E7-4D31-A3B3-4085B0EF6FAF',
          pergunta: 'Deseja descartáveis?',
          qtd_min: 1,
          qtd_max: 1,
          qtd_free: 0,
          numero_passo: 3,
          tipo_calc_custom: 0,
          obrigatorio: true,
          ativo: true,
          opcoes: [
            {
              id: '20E8C5D3-C9A2-48E7-80D6-FECDA5ABE171_passo3',
              produto_opcao_id: '20E8C5D3-C9A2-48E7-80D6-FECDA5ABE171',
              descricao: 'Não.',
              preco: 0,
              codigo: '1885',
              codigo_pdv: 'C',
              ativo: true
            }
          ]
        }
      ]
    ],
    [
      '50E8493B-39CB-4692-99BE-3038E85DBE27',
      [
        {
          id: 'C0ABACAD-12BD-4C16-868A-54137A6BE5F9_50E8493B-39CB-4692-99BE-3038E85DBE27',
          produto_id: '50E8493B-39CB-4692-99BE-3038E85DBE27',
          pergunta: 'Molhos',
          qtd_min: 0,
          qtd_max: 5,
          qtd_free: 0,
          numero_passo: 1,
          tipo_calc_custom: 0,
          obrigatorio: false,
          ativo: true,
          opcoes: [
            {
              id: 'EDDF8526-6C1C-499F-99BD-315278BCC0E7_C0ABACAD-12BD-4C16-868A-54137A6BE5F9_50E8493B-39CB-4692-99BE-3038E85DBE27',
              produto_opcao_id: 'EDDF8526-6C1C-499F-99BD-315278BCC0E7',
              descricao: 'Molho verde',
              preco: 3.5,
              codigo: '1840',
              codigo_pdv: 'C',
              ativo: true
            }
          ]
        }
      ]
    ],
    [
      '9D6049BE-16B3-4562-82EC-999D51567FEB',
      [
        {
          id: 'D1111111-1111-4111-8111-111111111111_9D6049BE-16B3-4562-82EC-999D51567FEB',
          produto_id: '9D6049BE-16B3-4562-82EC-999D51567FEB',
          pergunta: 'Escolha o sabor',
          qtd_min: 1,
          qtd_max: 1,
          qtd_free: 0,
          numero_passo: 1,
          tipo_calc_custom: 0,
          obrigatorio: true,
          ativo: true,
          opcoes: [
            {
              id: 'E1111111-1111-4111-8111-111111111111_step',
              produto_opcao_id: 'E1111111-1111-4111-8111-111111111111',
              descricao: 'Coca-Cola 600ml',
              preco: 12,
              codigo: '1201',
              codigo_pdv: 'C600',
              ativo: true
            }
          ]
        }
      ]
    ]
  ]);

  return { grupos, produtos, passosByProduto };
}

function assertAllGastrofoodVarcharConstraints(jsOrder) {
  assert.ok(jsOrder, 'jsOrder must exist');
  assert.ok(String(jsOrder.cpf || '').length <= 20, `cpf > 20: ${jsOrder.cpf}`);
  assert.ok(String(jsOrder.estimatedDeliveryInMinutes || '').length <= 20, `estimatedDeliveryInMinutes > 20`);
  assert.ok(String(jsOrder.custumer?.Ddi || '').length <= 5, `Ddi > 5`);
  assert.ok(String(jsOrder.custumer?.Telefone || '').length <= 20, `Telefone > 20`);
  assert.ok(String(jsOrder.custumer?.CpfCnpj || '').length <= 20, `CpfCnpj > 20`);

  if (jsOrder.address) {
    assert.ok(String(jsOrder.address.Cep || '').length <= 8, `Cep > 8: ${jsOrder.address.Cep}`);
    assert.ok(String(jsOrder.address.Numero || '').length <= 10, `Numero > 10: ${jsOrder.address.Numero}`);
    assert.ok(String(jsOrder.address.Bairro || '').length <= 50, `Bairro > 50`);
    assert.ok(String(jsOrder.address.Cidade || '').length <= 50, `Cidade > 50`);
    assert.ok(String(jsOrder.address.Complemento || '').length <= 50, `Complemento > 50`);
    assert.ok(String(jsOrder.address.Uf || '').length <= 2, `Uf > 2`);
    assert.ok(String(jsOrder.address.Distancia || '').length <= 20, `Distancia > 20`);
    assert.ok(String(jsOrder.address.Tempo || '').length <= 20, `Tempo > 20`);
    assert.ok(String(jsOrder.address.Latitude || '').length <= 20, `Latitude > 20: ${jsOrder.address.Latitude}`);
    assert.ok(String(jsOrder.address.Longitude || '').length <= 20, `Longitude > 20: ${jsOrder.address.Longitude}`);
  }

  const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  for (const [i, it] of (jsOrder.items || []).entries()) {
    assert.ok(String(it.code || '').length > 0 && String(it.code).length <= 20, `items[${i}].code length invalid: "${it.code}"`);
    assert.ok(!uuidRe.test(String(it.code)), `items[${i}].code MUST NOT be a UUID: "${it.code}"`);
    assert.ok(String(it.codePdv || '').length <= 20, `items[${i}].codePdv > 20: "${it.codePdv}"`);
    assert.ok(!uuidRe.test(String(it.codePdv)), `items[${i}].codePdv MUST NOT be a UUID: "${it.codePdv}"`);
    assert.ok(String(it.unitary || '').length <= 2, `items[${i}].unitary > 2: "${it.unitary}"`);

    for (const [j, c] of (it.itemsCuston || []).entries()) {
      assert.ok(String(c.code || '').length > 0 && String(c.code).length <= 20, `items[${i}].itemsCuston[${j}].code length invalid: "${c.code}"`);
      assert.ok(!uuidRe.test(String(c.code)), `items[${i}].itemsCuston[${j}].code MUST NOT be a UUID: "${c.code}"`);
      assert.ok(String(c.codePdv || '').length <= 20, `items[${i}].itemsCuston[${j}].codePdv > 20: "${c.codePdv}"`);
      assert.ok(!uuidRe.test(String(c.codePdv)), `items[${i}].itemsCuston[${j}].codePdv MUST NOT be a UUID: "${c.codePdv}"`);
      assert.ok(uuidRe.test(String(c.fkPasso || '')), `items[${i}].itemsCuston[${j}].fkPasso MUST be a valid 36-char GUID: "${c.fkPasso}"`);
    }
  }
}

test('Luci Justino Case 1: cross-step Molho Verde UUID inside Salmão Grelhado itemsCuston resolves short code "1840" (never 36-char UUID > VARCHAR(20))', () => {
  const catalog = buildBurguerPlusFixture();
  const res = buildOfficialGastrofoodFinalizePayload({
    jsOrder: {
      module: 1,
      pagto: 'Pix',
      txDelivery: 5,
      address: {
        Cep: '06755175',
        Logradouro: 'Av. Vilobaldo Barros De Macedo',
        Numero: '145 - Bloco B Ap 12',
        Bairro: 'Jardim Santa Rosa',
        Cidade: 'Taboão Da Serra',
        Uf: 'SP',
        Latitude: '-23.5998422198765432199',
        Longitude: '-46.7648291987654321999',
        Distancia: '0,687',
        Tempo: '1 min'
      },
      custumer: {
        IdUsuario: '1144FF58-F9C1-4D8A-AD61-B55DEBC9A98E',
        NomeRazao: 'Luci Justino',
        Telefone: '5511992014260'
      },
      items: [
        {
          id: 'BBBCD268-11E7-4D31-A3B3-4085B0EF6FAF',
          name: 'Salmão Grelhado',
          amount: 1,
          price: 54,
          unitary: 'UNIDADE',
          itemsCuston: [
            { name: 'Ao ponto', amount: 1 },
            { name: 'Arroz Branco', amount: 1 },
            { name: 'Farofa', amount: 1 },
            { name: 'Fritas', amount: 1 },
            { name: 'Não', amount: 1 },
            {
              id: 'EDDF8526-6C1C-499F-99BD-315278BCC0E7',
              code: 'EDDF8526-6C1C-499F-99BD-315278BCC0E7',
              name: 'Molho Verde',
              amount: 1,
              price: 3.5
            }
          ]
        }
      ]
    }
  }, {
    defaultStoreId: '6D0187D9-E905-4479-AB15-B908F0222607',
    catalog,
    isPixOnline: true
  });

  const { jsOrder } = res.payload;
  assertAllGastrofoodVarcharConstraints(jsOrder);
  assert.equal(jsOrder.subTotal, 57.5);
  assert.equal(jsOrder.txDelivery, 5);
  assert.equal(jsOrder.received, 62.5);
  assert.equal(jsOrder.items.length, 1);

  const molho = jsOrder.items[0].itemsCuston.find(c => /molho verde/i.test(c.name));
  assert.ok(molho, 'Molho verde must be preserved in itemsCuston');
  assert.equal(molho.code, '1840');
  assert.equal(molho.codePdv, 'C');
  assert.equal(molho.price, 3.5);
  assert.equal(molho.fkPasso, 'C0ABACAD-12BD-4C16-868A-54137A6BE5F9');

  // Post-firewall idempotent pass WITHOUT catalog must also preserve all <=20 char invariants!
  const sanitizedAfterFirewall = sanitizeOfficialGastrofoodFinalizePayload(res.payload);
  assertAllGastrofoodVarcharConstraints(sanitizedAfterFirewall.jsOrder);
  assert.equal(sanitizedAfterFirewall.jsOrder.subTotal, 57.5);
  assert.equal(sanitizedAfterFirewall.jsOrder.received, 62.5);
});

test('Luci Justino Case 2: standalone "Molho Verde" item (R$ 3,50) is NEVER promoted into paid "Porcao De Salame" (R$ 27,50) and keeps exact R$ 57,50 subtotal', () => {
  const catalog = buildBurguerPlusFixture();
  const res = buildOfficialGastrofoodFinalizePayload({
    jsOrder: {
      module: 1,
      pagto: 'Pix Online',
      txDelivery: 5,
      address: {
        Cep: '06755175',
        Logradouro: 'Av. Vilobaldo Barros De Macedo',
        Numero: '145',
        Bairro: 'Jardim Santa Rosa',
        Cidade: 'Taboão Da Serra',
        Uf: 'SP',
        Distancia: '0,687',
        Tempo: '1 min'
      },
      custumer: {
        IdUsuario: '1144FF58-F9C1-4D8A-AD61-B55DEBC9A98E',
        NomeRazao: 'Luci Justino',
        Telefone: '11992014260'
      },
      items: [
        {
          name: 'Salmão Grelhado',
          amount: 1,
          price: 54,
          itemsCuston: [
            { name: 'Ao ponto', amount: 1 },
            { name: 'Arroz Branco', amount: 1 },
            { name: 'Farofa', amount: 1 },
            { name: 'Fritas', amount: 1 },
            { name: 'Não.', amount: 1 }
          ]
        },
        {
          id: 'EDDF8526-6C1C-499F-99BD-315278BCC0E7',
          code: 'EDDF8526-6C1C-499F-99BD-315278BCC0E7',
          name: 'Molho Verde',
          amount: 1,
          price: 3.5
        }
      ]
    }
  }, {
    defaultStoreId: '6D0187D9-E905-4479-AB15-B908F0222607',
    catalog,
    isPixOnline: true
  });

  const { jsOrder } = res.payload;
  assertAllGastrofoodVarcharConstraints(jsOrder);
  assert.ok(!jsOrder.items.some(i => /salame/i.test(i.name)), 'Must NEVER promote Molho Verde into Porcao De Salame');
  assert.equal(jsOrder.subTotal, 57.5);
  assert.equal(jsOrder.received, 62.5);

  // Zero-price container promotion ("Coca-Cola 600ml" -> "Refrigerante 600 ml" price=0) MUST still work!
  const drinkRes = buildOfficialGastrofoodFinalizePayload({
    jsOrder: {
      module: 2,
      pagto: 'Pix',
      items: [{ name: 'Coca-Cola 600ml', amount: 1, price: 12 }]
    }
  }, {
    defaultStoreId: '6D0187D9-E905-4479-AB15-B908F0222607',
    catalog
  });
  assert.equal(drinkRes.payload.jsOrder.items[0].code, '1102');
  assert.equal(drinkRes.payload.jsOrder.subTotal, 12);
  assertAllGastrofoodVarcharConstraints(drinkRes.payload.jsOrder);
});

test('compactGastrofoodPayloadForVarcharRetry strips any accidental >20 char fields cleanly for emergency retry', () => {
  const dirty = {
    jsOrder: {
      fkStore: '6D0187D9-E905-4479-AB15-B908F0222607',
      fkCustomer: '1144FF58-F9C1-4D8A-AD61-B55DEBC9A98E',
      origin: 13,
      module: 1,
      subTotal: 57.5,
      txDelivery: 5,
      discount: 0,
      pagto: 'Pix Online',
      received: 62.5,
      cpf: '123.456.789-01 / extra text',
      estimatedDeliveryInMinutes: 'Previsao de 15 a 20 minutinhos aproximadamente',
      custumer: {
        IdUsuario: '1144FF58-F9C1-4D8A-AD61-B55DEBC9A98E',
        NomeRazao: 'Luci Justino',
        Ddi: '+55 (Brasil)',
        Telefone: '+55 (11) 99201-4260 ramal 1234',
        CpfCnpj: '123.456.789-01000000000'
      },
      address: {
        IdEndereco: 'B4E20297-5927-4AAF-B71B-CD8E887D94CA',
        Cep: '06755-175000',
        Logradouro: 'Av. Vilobaldo Barros De Macedo',
        Numero: '145 Bloco C Apto 42',
        Bairro: 'Jardim Santa Rosa'.repeat(5),
        Cidade: 'Taboão Da Serra'.repeat(5),
        Uf: 'SP-BR',
        Complemento: 'Portaria principal'.repeat(5),
        Distancia: '0,6871234567890123456789',
        Tempo: '15 a 20 minutinhos estimados',
        Latitude: '-23.5998422123456789012345',
        Longitude: '-46.7648291123456789012345'
      },
      items: [
        {
          id: 'BBBCD268-11E7-4D31-A3B3-4085B0EF6FAF',
          code: 'BBBCD268-11E7-4D31-A3B3-4085B0EF6FAF',
          codePdv: 'BBBCD268-11E7-4D31-A3B3-4085B0EF6FAF',
          name: 'SALMÃO GRELHADO',
          amount: 1,
          unitary: 'UNIDADE',
          price: 57.5,
          itemsCuston: [
            {
              id: 'EDDF8526-6C1C-499F-99BD-315278BCC0E7',
              code: 'EDDF8526-6C1C-499F-99BD-315278BCC0E7',
              codePdv: 'EDDF8526-6C1C-499F-99BD-315278BCC0E7',
              name: 'Molho verde',
              amount: 1,
              price: 3.5,
              fkPasso: ''
            }
          ]
        }
      ]
    }
  };

  const compacted = compactGastrofoodPayloadForVarcharRetry(dirty);
  assertAllGastrofoodVarcharConstraints(compacted.jsOrder);
});

test('Internal Anotação CRM (contact_notes) writes structured diagnostics strictly to contact_notes and never touches messages/WhatsApp', async () => {
  resetCrmNoteDedupCacheForTests();
  const insertedByTable = {};
  const mockSupabase = {
    from(table) {
      return {
        insert(row) {
          if (!insertedByTable[table]) insertedByTable[table] = [];
          insertedByTable[table].push(row);
          return {
            select() {
              return {
                single: async () => ({ data: { id: 'note-uuid-1', ...row }, error: null })
              };
            }
          };
        }
      };
    }
  };

  const printerMsg = buildOrderFailurePrinterMessage({
    finalPayload: {
      jsOrder: {
        subTotal: 57.5,
        txDelivery: 5,
        received: 62.5,
        pagto: 'Pix Online',
        custumer: { NomeRazao: 'Luci Justino' }
      }
    },
    contactInfo: { name: 'Luci Justino', phone: '5511992014260' },
    errorReason: 'value too long for type character varying(20)'
  });
  assert.ok(printerMsg.includes('ALERTA IA'), `Unexpected printerMsg: ${printerMsg}`);
  assert.ok(printerMsg.length <= 145);

  const res = await recordAiCrmInternalNote({
    supabase: mockSupabase,
    tenantId: '9057ca36-0b29-4fe5-89fb-be5e13387030',
    contactId: 'a8df66f9-dee1-426e-8ec2-9df11c6fc45f',
    conversationId: 'bc405494-c1e8-4b27-9063-de99c33eb5f4',
    category: 'order_finalize_failure',
    title: 'Falha ao finalizar pedido automático no GastroFood',
    difficulty: 'O ERP GastroFood recusou a gravação do pedido na tentativa final.',
    technicalReason: '[FireDAC][Phys][PG][libpq] ERROR: value too long for type character varying(20)',
    escalationReason: 'Acionado time para conferência/lançamento manual e envio do código PIX.',
    printerAlertDispatched: true,
    orderPayload: {
      jsOrder: {
        module: 1,
        subTotal: 57.5,
        txDelivery: 5,
        received: 62.5,
        pagto: 'Pix Online',
        address: { Logradouro: 'Av. Vilobaldo Barros De Macedo', Numero: '145', Bairro: 'Jardim Santa Rosa' },
        items: [
          {
            name: 'SALMÃO GRELHADO',
            amount: 1,
            price: 57.5,
            itemsCuston: [{ name: 'Ao ponto', amount: 1 }, { name: 'Molho verde', amount: 1, price: 3.5 }]
          }
        ]
      }
    }
  });

  assert.equal(res.recorded, true);
  assert.equal((insertedByTable.contact_notes || []).length, 1);
  assert.equal(insertedByTable.messages, undefined, 'MUST NEVER insert into messages table');
  assert.equal(insertedByTable.outbound_queue, undefined, 'MUST NEVER insert into outbound_queue table');

  const note = insertedByTable.contact_notes[0];
  assert.equal(note.tenant_id, '9057ca36-0b29-4fe5-89fb-be5e13387030');
  assert.equal(note.contact_id, 'a8df66f9-dee1-426e-8ec2-9df11c6fc45f');
  assert.ok(note.content.includes('SALMÃO GRELHADO'));
  assert.ok(note.content.includes('character varying(20)'));
  assert.ok(note.content.includes('Aviso impresso no caixa'));

  // Second identical call within dedup window is suppressed
  const dup = await recordAiCrmInternalNote({
    supabase: mockSupabase,
    tenantId: '9057ca36-0b29-4fe5-89fb-be5e13387030',
    contactId: 'a8df66f9-dee1-426e-8ec2-9df11c6fc45f',
    conversationId: 'bc405494-c1e8-4b27-9063-de99c33eb5f4',
    category: 'order_finalize_failure',
    title: 'Falha ao finalizar pedido automático no GastroFood',
    difficulty: 'O ERP GastroFood recusou a gravação do pedido na tentativa final.',
    technicalReason: '[FireDAC][Phys][PG][libpq] ERROR: value too long for type character varying(20)'
  });
  assert.equal(dup.recorded, false);
  assert.equal(dup.deduplicated, true);
  assert.equal(insertedByTable.contact_notes.length, 1);
});
