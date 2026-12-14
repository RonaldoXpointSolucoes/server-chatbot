import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeOrderNumber,
  normalizeOrderModule,
  buildOrderScopeKey,
  formatSoldProductName,
  formatReopenedTableAudit,
  linkSoldItemsToPdvOperations,
  buildAuditInsights,
  annotateMissingItemsWithOperationalHints,
  linkPendingDebtorsToSystemItems,
  buildPdvOrdersCatalog,
  filterPdvOrdersCatalog,
  resolvePdvOrderModuleMeta,
  deduplicateDiscountEvents,
  isAuditEventMatchingOrderScope,
  computeOrderServiceAndDeliveryFees,
  classifyFeeRemovalsAndPhantomDiscounts,
  enrichCancellationRecord,
  classifyOrderCancellationsByRound
} from './cashOperationItemsHelper.mjs';

test('formatSoldProductName parses pipe-delimited DataDivas combos into readable names', () => {
  const combo = formatSoldProductName(
    'COMBO|(1,000)PLUS CHURRASCO|(1,000)BATATA FRITA FINA|(1,000)FANTA UVA'
  );
  assert.equal(combo.displayName, 'COMBO: PLUS CHURRASCO');
  assert.deepEqual(combo.comboParts, ['PLUS CHURRASCO', 'BATATA FRITA FINA', 'FANTA UVA']);

  const simple = formatSoldProductName('COSTELA PRIME 12H');
  assert.equal(simple.displayName, 'COSTELA PRIME 12H');
  assert.deepEqual(simple.comboParts, []);
});

test('linkSoldItemsToPdvOperations groups multiple table rounds and split payments accurately', () => {
  assert.equal(normalizeOrderNumber('002'), '2');
  assert.equal(normalizeOrderModule('MESA'), 'MESA');
  assert.equal(buildOrderScopeKey('002', 'MESA'), 'MESA#2');

  const systemItems = [
    {
      id: 'pay_r1',
      referenceCode: '002',
      amountCents: 4800,
      secondsOfDay: 12 * 3600 + 23 * 60,
      operatorName: 'EDILZA',
      metadata: { module: 'MESA', origin: 'MESA' }
    },
    {
      id: 'pay_r2_pix',
      referenceCode: '002',
      amountCents: 6150,
      secondsOfDay: 16 * 3600 + 19 * 60 + 13,
      operatorName: 'EDILZA',
      metadata: { module: 'MESA', origin: 'MESA' }
    },
    {
      id: 'pay_r2_card',
      referenceCode: '002',
      amountCents: 6150,
      secondsOfDay: 16 * 3600 + 19 * 60 + 45,
      operatorName: 'EDILZA',
      metadata: { module: 'MESA', origin: 'MESA' }
    }
  ];

  const soldItems = [
    {
      code: '001071',
      product: 'PARMEGIANA FILE DE FRANGO',
      qty: 1,
      unitCents: 3900,
      totalCents: 3900,
      serviceFeeCents: 0,
      discountCents: 0,
      orderNumber: '002',
      module: 'MESA',
      origin: 'MESA',
      secondsOfDay: 11 * 3600 + 51 * 60,
      waiter: 'KARINA'
    },
    {
      code: '000091',
      product: 'COCA COLA 600 ML',
      qty: 1,
      unitCents: 900,
      totalCents: 900,
      serviceFeeCents: 0,
      discountCents: 0,
      orderNumber: '002',
      module: 'MESA',
      origin: 'MESA',
      secondsOfDay: 11 * 3600 + 51 * 60,
      waiter: 'KARINA'
    },
    {
      code: '000087',
      product: 'FILE DE FRANGO',
      qty: 1,
      unitCents: 12300,
      totalCents: 12300,
      serviceFeeCents: 0,
      discountCents: 0,
      orderNumber: '002',
      module: 'MESA',
      origin: 'MESA',
      secondsOfDay: 15 * 3600 + 38 * 60,
      waiter: 'YASMIN'
    }
  ];

  const linked = linkSoldItemsToPdvOperations({ systemItems, soldItems });
  assert.equal(linked.pay_r1.items.length, 2);
  assert.equal(linked.pay_r1.itemsSubtotalCents, 4800);
  assert.deepEqual(linked.pay_r1.waiters, ['KARINA']);

  // Os dois pagamentos divididos na 2ª rodada apontam para a mesma comanda (splitCount: 2)
  assert.equal(linked.pay_r2_pix.items.length, 1);
  assert.equal(linked.pay_r2_pix.splitCount, 2);
  assert.equal(linked.pay_r2_card.itemsSubtotalCents, 12300);
  assert.equal(linked.pay_r2_card.totalPaidCents, 12300);
});

test('buildAuditInsights combines cancellations, discounts, fee removals, reopened tables and CMV', () => {
  const insights = buildAuditInsights({
    soldItemsFile: {
      rows: [
        {
          product: 'COSTELA PRIME 12H',
          qty: 2,
          totalCents: 7800,
          group: 'DIVERSOS',
          subGroup: 'ALMOCO',
          orderNumber: '075',
          module: 'MESA',
          waiter: 'JULINHA',
          feeRemovalReason: 'ATRASO NOS PRATOS',
          feeRemovalDetails: 'sem taxa',
          feeRemovalOperator: 'CAIXA'
        },
        {
          product: 'COMPLEMENTOS COM PREÇO',
          qty: 0,
          totalCents: 57400,
          isAggregateRow: true
        }
      ]
    },
    cancelledFile: {
      rows: [
        {
          product: 'CAIPIRINHA SABORES',
          qty: 1,
          totalCents: 1600,
          orderNumber: '002',
          reason: 'ATRASO NOS PRATOS',
          reasonDetails: 'lançamento errado'
        }
      ]
    },
    summaryTxtFile: {
      summary: {
        consumoInternoCustoCents: 8809,
        caixaDescontos: [{ pedido: '277680', mod: 'M084', hora: '21:22:21', discountCents: 150 }],
        mesasTransferidas: [{ rawText: 'Mesa 075 reaberta | Recebimento excluido 2.0', table: '075' }]
      }
    }
  });

  assert.equal(insights.complementsCents, 57400);
  assert.equal(insights.internalConsumptionCostCents, 8809);
  assert.equal(insights.feeRemovals.length, 1);
  assert.equal(insights.cancelledDetails[0].reasonDetails, 'lançamento errado');
  assert.equal(insights.discountDetails.length, 1);
  assert.equal(insights.reopenedTables.length, 1);
  assert.equal(insights.topProducts[0].name, 'COSTELA PRIME 12H');
  assert.equal(insights.byWaiter[0].feeRemovalsCount, 1);
  assert.equal(insights.reopenedTables[0].tableLabel, 'Mesa 075');
  assert.equal(insights.reopenedTables[0].eventTag, 'Recebimento excluído');
});

test('formatReopenedTableAudit turns DataDivas pipe strings into clear pt-BR audit metadata', () => {
  const formatted = formatReopenedTableAudit({
    rawText: 'Mesa 050 reaberta | Recebimento excluido 2.0 | Codigo: 277702',
    table: '050',
    orderNumber: '277702'
  });
  assert.equal(formatted.tableLabel, 'Mesa 050');
  assert.equal(formatted.orderNumber, '277702');
  assert.equal(formatted.actionTitle, 'Mesa 050 reaberta após fechamento');
  assert.equal(formatted.eventTag, 'Recebimento excluído');
  assert.ok(formatted.eventDetail.includes('2.0'));
  assert.ok(formatted.auditHint.includes('forma de pagamento'));
});

test('annotateMissingItemsWithOperationalHints correlates reopened tables, rapid duplicates and zero receipts', () => {
  const missingItems = [
    {
      id: 'sys_m50_1',
      referenceCode: '050',
      category: 'cartao',
      amountCents: 2500,
      secondsOfDay: 12 * 3600 + 3 * 60 + 39,
      timeStr: '12:03:39',
      metadata: { modulo: 'MESA' }
    },
    {
      id: 'sys_m50_2',
      referenceCode: '050',
      category: 'cartao',
      amountCents: 2500,
      secondsOfDay: 12 * 3600 + 3 * 60 + 43,
      timeStr: '12:03:43',
      metadata: { modulo: 'MESA' }
    },
    {
      id: 'sys_m002',
      referenceCode: '002',
      category: 'cartao',
      amountCents: 3465,
      secondsOfDay: 21 * 3600 + 36 * 60 + 38,
      timeStr: '21:36:38',
      metadata: { modulo: 'MESA' }
    }
  ];

  const annotated = annotateMissingItemsWithOperationalHints({
    missingItems,
    reopenedTables: [
      { table: '050', orderNumber: '277702', actionTitle: 'Mesa 050 reaberta após fechamento', eventTag: 'Recebimento excluído' }
    ],
    zeroPdvReceipts: [
      { table: '002', timeStr: '19:10:42', rawText: 'Lançamento R$ 0,00 em MESA 002' }
    ]
  });

  const m50 = annotated[0];
  assert.equal(m50.metadata.operationalAlerts.length, 2);
  assert.ok(m50.metadata.operationalAlerts.some((a) => a.code === 'reopened_table' && /Mesa 050/i.test(a.label)));
  assert.ok(m50.metadata.operationalAlerts.some((a) => a.code === 'rapid_duplicate' && /4s/.test(a.detail)));

  const m002 = annotated[2];
  assert.equal(m002.metadata.operationalAlerts.length, 1);
  assert.equal(m002.metadata.operationalAlerts[0].code, 'zero_receipt_on_table');
});

test('linkPendingDebtorsToSystemItems associa nomes inequívocos (inclusive repetidos) e lista candidatos quando distinto no mesmo valor', () => {
  const systemItems = [
    { id: 'p_189', category: 'pendente', amountCents: 18900, referenceCode: '007', description: 'MESA 007 • NOTA PENDENTE' },
    { id: 'p_83_a', category: 'pendente', amountCents: 8300, referenceCode: '1', description: 'DELIVERY 1 • NOTA PENDENTE' },
    { id: 'p_83_b', category: 'pendente', amountCents: 8300, referenceCode: '080', description: 'MESA 080 • NOTA PENDENTE' },
    { id: 'p_450_a', category: 'pendente', amountCents: 450, referenceCode: '071', description: 'MESA 071 • NOTA PENDENTE' },
    { id: 'p_450_b', category: 'pendente', amountCents: 450, referenceCode: '068', description: 'MESA 068 • NOTA PENDENTE' },
    { id: 'p_pix', category: 'pix', amountCents: 18900, referenceCode: '010', description: 'MESA 010 • PIX' }
  ];
  const pendingDebtors = [
    { debtor: 'CLEITON FERREIRA (', amountCents: 18900 },
    { debtor: 'MARCENARIA XPOINT', amountCents: 8300 },
    { debtor: 'MARCENARIA XPOINT', amountCents: 8300 },
    { debtor: 'ALESSANDRO BURGUER', amountCents: 450 },
    { debtor: 'RONALDO BURGUERPLUS', amountCents: 450 }
  ];

  const byId = linkPendingDebtorsToSystemItems({ systemItems, pendingDebtors });
  assert.equal(byId.p_189.debtorName, 'CLEITON FERREIRA (');
  assert.equal(byId.p_189.debtorMatchType, 'exact_amount');

  // Mesmo valor repetido pertencendo ao mesmo devedor continua inequívoco
  assert.equal(byId.p_83_a.debtorName, 'MARCENARIA XPOINT');
  assert.equal(byId.p_83_b.debtorName, 'MARCENARIA XPOINT');

  // Valores idênticos de devedores distintos viram lista transparente de candidatos sem chute silencioso
  assert.equal(byId.p_450_a.debtorName, '');
  assert.equal(byId.p_450_a.debtorMatchType, 'ambiguous_same_amount');
  assert.deepEqual(byId.p_450_a.debtorCandidates, ['ALESSANDRO BURGUER', 'RONALDO BURGUERPLUS']);
  assert.deepEqual(byId.p_450_b.debtorCandidates, ['ALESSANDRO BURGUER', 'RONALDO BURGUERPLUS']);

  // Lançamentos não pendentes não são vinculados
  assert.equal(byId.p_pix, undefined);
});

test('normalizeOrderModule, buildPdvOrdersCatalog e filterPdvOrdersCatalog organizam Delivery, Mesa, Balcão, Totem e Pendente com filtros', () => {
  assert.equal(normalizeOrderModule('TOTEM'), 'TOTEM');
  assert.equal(normalizeOrderModule('BALCAO', 'AUTOATENDIMENTO TOTEM'), 'TOTEM');
  assert.equal(normalizeOrderModule('AUTOATENDIMENTO'), 'TOTEM');
  assert.equal(normalizeOrderModule('BALCAO', 'RETIRADA BALCAO'), 'BALCAO');
  assert.equal(normalizeOrderModule('DELIVERY', 'IFOOD'), 'DELIVERY');

  const mockResult = {
    systemItems: [
      {
        id: 'sys_del_9',
        category: 'cartao',
        amountCents: 3800,
        dateStr: '2026-11-25',
        timeStr: '13:16:47',
        secondsOfDay: 13 * 3600 + 16 * 60 + 47,
        referenceCode: '9',
        description: 'DELIVERY 9 • DEBITO',
        operatorName: 'MARCELA',
        metadata: {
          modulo: 'DELIVERY',
          origem: 'DELIVERY',
          formaPagto: 'CARTAO',
          administradora: 'DEBITO',
          orderDetail: {
            scopeKey: 'DELIVERY#9',
            orderNumber: '9',
            module: 'DELIVERY',
            waiters: [],
            operators: ['MARCELA'],
            splitCount: 1,
            totalPaidCents: 3800,
            itemsSubtotalCents: 3300,
            serviceFeeCents: 500,
            itemDiscountsCents: 0,
            hasFeeRemoval: false,
            hasDiscount: false,
            items: [{ displayName: 'OMELETE ESPECIAL', comboParts: [], qty: 1, unitCents: 3300, totalCents: 3300 }]
          }
        }
      },
      {
        id: 'sys_mesa_15_a',
        category: 'pix',
        amountCents: 3000,
        dateStr: '2026-11-25',
        timeStr: '13:38:00',
        secondsOfDay: 13 * 3600 + 38 * 60,
        referenceCode: '15',
        description: 'MESA 015 • PIX',
        operatorName: 'MARCELA',
        metadata: { modulo: 'MESA', origem: 'MESA', formaPagto: 'PIX', administradora: 'PIX' }
      },
      {
        id: 'sys_mesa_15_b',
        category: 'cartao',
        amountCents: 2000,
        dateStr: '2026-11-25',
        timeStr: '13:38:20',
        secondsOfDay: 13 * 3600 + 38 * 60 + 20,
        referenceCode: '15',
        description: 'MESA 015 • DEBITO',
        operatorName: 'MARCELA',
        metadata: { modulo: 'MESA', origem: 'MESA', formaPagto: 'CARTAO', administradora: 'DEBITO' }
      },
      {
        id: 'sys_balcao_sem_num_1',
        category: 'dinheiro',
        amountCents: 1500,
        dateStr: '2026-11-25',
        timeStr: '10:05:00',
        secondsOfDay: 10 * 3600 + 5 * 60,
        referenceCode: '',
        description: 'BALCAO • DINHEIRO',
        operatorName: 'EDILZA',
        metadata: { modulo: 'BALCAO', origem: 'BALCAO', formaPagto: 'DINHEIRO', administradora: 'DINHEIRO' }
      },
      {
        id: 'sys_balcao_sem_num_2',
        category: 'dinheiro',
        amountCents: 1800,
        dateStr: '2026-11-25',
        timeStr: '10:15:00',
        secondsOfDay: 10 * 3600 + 15 * 60,
        referenceCode: '',
        description: 'BALCAO • DINHEIRO',
        operatorName: 'EDILZA',
        metadata: { modulo: 'BALCAO', origem: 'BALCAO', formaPagto: 'DINHEIRO', administradora: 'DINHEIRO' }
      },
      {
        id: 'sys_totem_41',
        category: 'cartao',
        amountCents: 4400,
        dateStr: '2026-11-25',
        timeStr: '19:40:00',
        secondsOfDay: 19 * 3600 + 40 * 60,
        referenceCode: '41',
        description: 'TOTEM 41 • CREDITO',
        operatorName: 'TOTEM 01',
        terminalName: 'TOTEM 01',
        metadata: { modulo: 'TOTEM', origem: 'TOTEM', formaPagto: 'CARTAO', administradora: 'CREDITO' }
      },
      {
        id: 'sys_pend_7',
        category: 'pendente',
        amountCents: 8900,
        dateStr: '2026-11-25',
        timeStr: '20:10:00',
        secondsOfDay: 20 * 3600 + 10 * 60,
        referenceCode: '007',
        description: 'MESA 007 • NOTA PENDENTE',
        operatorName: 'MARCELA',
        metadata: { modulo: 'MESA', origem: 'MESA', formaPagto: 'NOTA PENDENTE', debtorName: 'CLEITON FERREIRA' }
      }
    ],
    matchedPairs: [
      {
        id: 'match_totem',
        systemItems: [{ id: 'sys_totem_41', amountCents: 4400 }],
        realItems: [{ id: 'real_totem_41', side: 'real', source: 'rede', amountCents: 4400 }]
      }
    ],
    suggestions: [
      { id: 'sug_del', systemItems: [{ id: 'sys_del_9' }], realItems: [{ id: 'real_del_9', side: 'real' }] }
    ],
    missingInBank: [{ id: 'sys_mesa_15_b', amountCents: 2000 }],
    auditInsights: { cancelledDetails: [], feeRemovals: [], discountDetails: [], reopenedTables: [] }
  };

  const catalog = buildPdvOrdersCatalog(mockResult);
  // Mesa 15 com 2 pagamentos no mesmo turno vira 1 pedido; Balcão sem número vira 2 pedidos separados
  assert.equal(catalog.orders.length, 6);
  assert.equal(catalog.moduleSummaries.DELIVERY.count, 1);
  assert.equal(catalog.moduleSummaries.MESA.count, 2);
  assert.equal(catalog.moduleSummaries.BALCAO.count, 2);
  assert.equal(catalog.moduleSummaries.TOTEM.count, 1);
  assert.equal(catalog.moduleSummaries.PENDENTE.count, 1);

  const mesa15 = catalog.orders.find((o) => o.orderNumber === '15');
  assert.equal(mesa15?.totalCents, 5000);
  assert.equal(mesa15?.reconcilStatus, 'em_falta');

  const del9 = catalog.orders.find((o) => o.moduleKey === 'DELIVERY');
  assert.equal(del9?.reconcilStatus, 'sugestao');
  assert.equal(del9?.itemsCount, 1);

  const totem41 = catalog.orders.find((o) => o.moduleKey === 'TOTEM');
  assert.equal(totem41?.reconcilStatus, 'conciliado');
  assert.equal(totem41?.pairedItems.length, 1);

  // Filtros
  assert.equal(filterPdvOrdersCatalog(catalog.orders, { moduleFilter: 'TOTEM' }).length, 1);
  assert.equal(filterPdvOrdersCatalog(catalog.orders, { moduleFilter: 'PENDENTE' }).length, 1);
  assert.equal(filterPdvOrdersCatalog(catalog.orders, { query: 'omelete' }).length, 1);
  assert.equal(filterPdvOrdersCatalog(catalog.orders, { query: 'cleiton' }).length, 1);
  assert.equal(filterPdvOrdersCatalog(catalog.orders, { statusFilter: 'em_falta' }).length, 1);
  assert.equal(filterPdvOrdersCatalog(catalog.orders, { paymentFilter: 'dinheiro' }).length, 2);
});

test('resolvePdvOrderModuleMeta identifica Delivery, Mesa, Balcão e Totem em metadados e fallback de descrição', () => {
  assert.deepEqual(
    resolvePdvOrderModuleMeta({
      side: 'system',
      source: 'pdv',
      description: 'MESA 003 • PIX C6 BANK',
      metadata: { modulo: 'MESA', origem: 'MESA' }
    }),
    { key: 'MESA', label: 'Mesa' }
  );

  assert.deepEqual(
    resolvePdvOrderModuleMeta({
      side: 'system',
      source: 'pdv',
      description: 'DELIVERY 009 • PIX',
      metadata: { modulo: 'DELIVERY' }
    }),
    { key: 'DELIVERY', label: 'Delivery' }
  );

  assert.deepEqual(
    resolvePdvOrderModuleMeta({
      side: 'system',
      source: 'pdv',
      description: '012 • PIX',
      metadata: { modulo: '', origem: 'PEDIDO BALCÃO' }
    }),
    { key: 'BALCAO', label: 'Balcão' }
  );

  assert.deepEqual(
    resolvePdvOrderModuleMeta({
      side: 'system',
      source: 'pdv',
      description: 'MESA 007 • PIX'
    }),
    { key: 'MESA', label: 'Mesa' }
  );
});

test('buildAuditInsights e deduplicateDiscountEvents eliminam repetição de desconto por item mantendo descontos distintos e módulos separados', () => {
  const repeatedRows = Array.from({ length: 6 }, (_, i) => ({
    orderNumber: '9',
    product: `Item ${i + 1}`,
    qty: 1,
    totalCents: 3000,
    discountCents: 1000,
    discountReason: 'ATRASO NOS PRATOS',
    discountDetails: 'desconto que ficou de dar da marmita vitada',
    discountOperator: 'CAIXA',
    module: 'DELIVERY',
    origin: 'DELIVERY'
  }));

  const insights = buildAuditInsights({
    discountsFile: {
      rows: [
        {
          orderNumber: '9',
          origin: 'PEDIDO DELIVERY',
          discountCents: 1000,
          reason: 'ATRASO NOS PRATOS',
          details: 'desconto que ficou de dar da marmita vitada',
          employee: 'CAIXA',
          timeStr: '15:19:55'
        }
      ]
    },
    soldItemsFile: {
      rows: [
        ...repeatedRows,
        // Desconto genuinamente distinto no mesmo pedido deve permanecer
        {
          orderNumber: '9',
          product: 'Suco Natural',
          qty: 1,
          totalCents: 1200,
          discountCents: 500,
          discountReason: 'CORTESIA BEBIDA',
          discountDetails: 'brinde',
          discountOperator: 'CAIXA',
          module: 'DELIVERY'
        },
        // Mesmo número #9 em MESA separada não pode colidir com DELIVERY #9
        {
          orderNumber: '9',
          product: 'Chopp',
          qty: 1,
          totalCents: 1500,
          discountCents: 1000,
          discountReason: 'ATRASO NOS PRATOS',
          discountDetails: 'desconto mesa 9',
          discountOperator: 'CAIXA',
          module: 'MESA'
        }
      ]
    },
    summaryTxtFile: {
      summary: {
        caixaDescontos: [{ pedido: '9', mod: 'DELIVERY', hora: '15:19:55', discountCents: 1000 }]
      }
    }
  });

  // 7 duplicações do desconto de R$ 10,00 em Delivery #9 viram 1 único registro!
  const deliveryAtDelay = insights.discountDetails.filter(
    (d) =>
      normalizeOrderNumber(d.orderNumber) === '9' &&
      normalizeOrderModule(d.module) === 'DELIVERY' &&
      d.amountCents === 1000
  );
  assert.equal(deliveryAtDelay.length, 1);
  assert.equal(insights.discountDetails.length, 3);

  // Filtro por escopo (pedido + módulo) não mistura Mesa #9 com Delivery #9
  const matchedDeliveryOnly = insights.discountDetails.filter((d) =>
    isAuditEventMatchingOrderScope(
      { orderNumber: d.orderNumber, module: d.module },
      '9',
      'DELIVERY'
    )
  );
  assert.equal(matchedDeliveryOnly.length, 2);
});

test('deduplicateDiscountEvents consolida registros duplicados vindos de cache/sessão salva', () => {
  const deduped = deduplicateDiscountEvents([
    {
      source: 'Planilha Descontos',
      orderNumber: '9',
      module: 'DELIVERY',
      amountCents: 1000,
      reason: 'ATRASO NOS PRATOS',
      details: 'desconto que ficou de dar da marmita vitada',
      employee: 'CAIXA'
    },
    {
      source: 'Item Vendido',
      orderNumber: '09',
      module: 'DELIVERY',
      amountCents: 1000,
      reason: 'ATRASO NOS PRATOS',
      details: 'desconto que ficou de dar da marmita vitada',
      employee: 'CAIXA'
    },
    {
      source: 'Item Vendido',
      orderNumber: '9',
      module: 'DELIVERY',
      amountCents: 1000,
      reason: 'ATRASO NOS PRATOS',
      details: 'desconto que ficou de dar da marmita vitada',
      employee: 'CAIXA'
    }
  ]);

  assert.equal(deduped.length, 1);
  assert.equal(deduped[0].amountCents, 1000);
});

test('deduplicateDiscountEvents consolida Desc. Casa com details de formaPagto e Item Vendido sem details', () => {
  const deduped = deduplicateDiscountEvents([
    {
      source: 'Planilha Descontos',
      orderNumber: '12',
      module: 'MESA',
      amountCents: 1500,
      reason: 'CORTESIA',
      details: 'cliente vip',
      employee: 'CAIXA'
    },
    {
      source: 'Item Vendido',
      orderNumber: '12',
      module: 'MESA',
      amountCents: 1500,
      reason: 'CORTESIA',
      details: '',
      employee: 'CAIXA'
    },
    {
      source: 'Planilha PDV (Desc. Casa)',
      orderNumber: '12',
      module: 'MESA',
      amountCents: 1500,
      reason: 'Desconto Casa',
      details: 'PIX',
      employee: 'CAIXA'
    }
  ]);

  assert.equal(deduped.length, 1);
  assert.equal(deduped[0].reason, 'CORTESIA');
  assert.equal(deduped[0].details, 'cliente vip');
});

test('isAuditEventMatchingOrderScope casa mesa reaberta tanto por table (050) quanto por orderNumber (277702)', () => {
  assert.equal(
    isAuditEventMatchingOrderScope(
      { table: '050', orderNumber: '277702', module: 'MESA' },
      '50',
      'MESA'
    ),
    true
  );
  assert.equal(
    isAuditEventMatchingOrderScope(
      { table: '050', orderNumber: '277702', module: 'MESA' },
      '50',
      'DELIVERY'
    ),
    false
  );
});

test('resolvePdvOrderModuleMeta não atribui módulo de PDV a lançamentos do banco (side=real)', () => {
  assert.deepEqual(
    resolvePdvOrderModuleMeta({
      side: 'real',
      source: 'ofx',
      description: 'PIX RECEBIDO ENTREGA RAPIDA LTDA'
    }),
    { key: 'OUTROS', label: 'PDV' }
  );
});

test('Frente 1B: computeOrderServiceAndDeliveryFees deduplica Taxa 10% multi-itens/garçons e separa Taxa de Entrega Delivery', () => {
  const soldRows = [
    // Mesa 004: 3 itens Karina + 1 item Marcella compartilhando a MESMA Taxa Serviço R$ 13,95 (total consumo R$ 139,50)
    { code: '1', product: 'PRATO A', qty: 1, totalCents: 4000, serviceFeeCents: 1395, orderNumber: '004', module: 'MESA', origin: 'MESA', timeStr: '13:10:00', secondsOfDay: 13 * 3600 + 600, waiter: 'KARINA JESSICA' },
    { code: '2', product: 'PRATO B', qty: 1, totalCents: 3000, serviceFeeCents: 1395, orderNumber: '004', module: 'MESA', origin: 'MESA', timeStr: '13:10:00', secondsOfDay: 13 * 3600 + 600, waiter: 'KARINA JESSICA' },
    { code: '3', product: 'BEBIDA', qty: 1, totalCents: 2950, serviceFeeCents: 1395, orderNumber: '004', module: 'MESA', origin: 'MESA', timeStr: '13:12:00', secondsOfDay: 13 * 3600 + 720, waiter: 'KARINA JESSICA' },
    { code: '4', product: 'SOBREMESA', qty: 1, totalCents: 4000, serviceFeeCents: 1395, orderNumber: '004', module: 'MESA', origin: 'MESA', timeStr: '13:15:00', secondsOfDay: 13 * 3600 + 900, waiter: 'MARCELLA BURGUER' },
    // Delivery #7 GastroFood: 3 itens repetindo Taxa Serviço = R$ 8,00 (Taxa de Entrega, NUNCA 10% do garçom!)
    { code: '5', product: 'BURGER 1', qty: 1, totalCents: 5000, serviceFeeCents: 800, orderNumber: '7', module: 'DELIVERY', origin: 'GastroFood', timeStr: '20:00:00', secondsOfDay: 20 * 3600, waiter: 'PEDIDO DELIVERY' },
    { code: '6', product: 'BATATA', qty: 1, totalCents: 2000, serviceFeeCents: 800, orderNumber: '7', module: 'DELIVERY', origin: 'GastroFood', timeStr: '20:00:00', secondsOfDay: 20 * 3600, waiter: 'PEDIDO DELIVERY' },
    { code: '7', product: 'REFRI', qty: 1, totalCents: 1000, serviceFeeCents: 800, orderNumber: '7', module: 'DELIVERY', origin: 'GastroFood', timeStr: '20:00:00', secondsOfDay: 20 * 3600, waiter: 'PEDIDO DELIVERY' }
  ];

  const fees = computeOrderServiceAndDeliveryFees(soldRows);
  assert.equal(fees.mesaServiceFeeTotalCents, 1395);
  assert.equal(fees.deliveryFeeTotalCents, 800);
  const delWaiterCents = fees.serviceFeeByWaiter.get('PEDIDO DELIVERY') || 0;
  assert.equal(delWaiterCents, 0);
  const karinaCents = fees.serviceFeeByWaiter.get('KARINA JESSICA') || 0;
  const marcellaCents = fees.serviceFeeByWaiter.get('MARCELLA BURGUER') || 0;
  assert.equal(karinaCents + marcellaCents, 1395);
  assert.ok(karinaCents > marcellaCents);

  const insights = buildAuditInsights({
    soldItemsFile: { rows: soldRows },
    txtFile: {
      summary: {
        taxaCasaCents: 1395,
        taxaEntregaCents: 800,
        waiterSummary: [
          { waiter: 'KARINA JES', salesCents: 9950, discountCents: 0, commissionCents: 0 },
          { waiter: 'MARCELLA B', salesCents: 4000, discountCents: 0, commissionCents: 0 }
        ]
      }
    }
  });
  const delWaiterRow = insights.byWaiter.find((w) => w.name === 'PEDIDO DELIVERY');
  assert.equal(delWaiterRow.serviceFeeCents, 0);
  const mesaWaitersSum = insights.byWaiter
    .filter((w) => w.name !== 'PEDIDO DELIVERY')
    .reduce((s, w) => s + w.serviceFeeCents, 0);
  assert.equal(mesaWaitersSum, 1395);
  assert.equal(insights.serviceFeeTotalCents, 1395);
  assert.equal(insights.deliveryFeeTotalCents, 800);
});

test('Frente 2: classifica isenções de 10% (interno/equipe/ajuste/atraso real), detecta desconto fantasma, filtra AVISO R$ 0,00 e gera alertas críticos', () => {
  const soldRows = [
    { code: '1', product: 'OMELETE - FUNCIONARIO', qty: 4, totalCents: 6000, serviceFeeCents: 0, discountCents: 0, orderNumber: '090', module: 'MESA', origin: 'MESA', timeStr: '12:00:00', secondsOfDay: 12 * 3600, waiter: 'KARINA', operator: 'JULINHA', feeRemovalReason: 'ATRASO NOS PRATOS', feeRemovalOperator: 'JULINHA' },
    { code: '2', product: 'SUCO FUNC', qty: 1, totalCents: 1500, serviceFeeCents: 0, discountCents: 0, orderNumber: '090', module: 'MESA', origin: 'MESA', timeStr: '12:00:00', secondsOfDay: 12 * 3600, waiter: 'KARINA', operator: 'JULINHA', feeRemovalReason: 'ATRASO NOS PRATOS', feeRemovalOperator: 'JULINHA' },
    { code: '3', product: 'PARMEGIANA', qty: 1, totalCents: 3700, serviceFeeCents: 0, discountCents: 0, orderNumber: '075', module: 'MESA', origin: 'MESA', timeStr: '13:00:00', secondsOfDay: 13 * 3600, waiter: 'KARINA', operator: 'JULINHA', feeRemovalReason: 'ATRASO NOS PRATOS', feeRemovalOperator: 'JULINHA' },
    { code: '4', product: 'ACERTAR O VALOR DO PEDIDO NO TOTEN', qty: 1, totalCents: 400, serviceFeeCents: 0, discountCents: 0, orderNumber: '050', module: 'MESA', origin: 'MESA', timeStr: '14:00:00', secondsOfDay: 14 * 3600, waiter: 'RONALDO', operator: 'TOTEM', feeRemovalReason: 'ATRASO NOS PRATOS', feeRemovalOperator: 'TOTEM' },
    { code: '5', product: 'PICANHA', qty: 1, totalCents: 10000, serviceFeeCents: 0, discountCents: 0, orderNumber: '010', module: 'MESA', origin: 'MESA', timeStr: '20:00:00', secondsOfDay: 20 * 3600, waiter: 'MARCELLA', operator: 'JULINHA', feeRemovalReason: 'ATRASO NOS PRATOS', feeRemovalOperator: 'JULINHA' },
    { code: '6', product: 'AVISO', qty: 2, totalCents: 0, serviceFeeCents: 0, discountCents: 0, orderNumber: '2', module: 'DELIVERY', origin: 'DataDivas', timeStr: '19:00:00', secondsOfDay: 19 * 3600, waiter: 'PEDIDO DELIVERY', operator: 'JULINHA' }
  ];
  const pdvRows = [
    { rowIndex: 1, numero: '090', modulo: 'MESA', origem: 'MESA', amountCents: 7500, receivedCents: 7500, changeCents: 0, formaPagto: 'CONSUMO INTERNO', category: 'consumo_interno', timeStr: '12:15:00', secondsOfDay: 12 * 3600 + 900, operador: 'JULINHA', nomeMaquina: 'SERVIDOR' },
    { rowIndex: 2, numero: '075', modulo: 'MESA', origem: 'MESA', amountCents: 3700, receivedCents: 3700, changeCents: 0, formaPagto: 'NOTA PENDENTE', category: 'pendente', timeStr: '13:15:00', secondsOfDay: 13 * 3600 + 900, operador: 'JULINHA', nomeMaquina: 'SERVIDOR' },
    { rowIndex: 3, numero: '050', modulo: 'MESA', origem: 'MESA', amountCents: 400, receivedCents: 400, changeCents: 0, formaPagto: 'PIX', category: 'pix', timeStr: '14:15:00', secondsOfDay: 14 * 3600 + 900, operador: 'TOTEM', nomeMaquina: 'TOTEM-01' },
    { rowIndex: 4, numero: '010', modulo: 'MESA', origem: 'MESA', amountCents: 10000, receivedCents: 10000, changeCents: 0, formaPagto: 'PIX', category: 'pix', timeStr: '20:30:00', secondsOfDay: 20 * 3600 + 1800, operador: 'JULINHA', nomeMaquina: 'SERVIDOR' },
    { rowIndex: 5, numero: '2', modulo: 'DELIVERY', origem: 'DataDivas', amountCents: 0, receivedCents: 0, changeCents: 0, formaPagto: 'DINHEIRO', category: 'dinheiro', timeStr: '19:01:00', secondsOfDay: 19 * 3600 + 60, operador: 'JULINHA', nomeMaquina: 'SERVIDOR' },
    { rowIndex: 6, numero: '9', modulo: 'DELIVERY', origem: 'DataDivas', amountCents: 0, receivedCents: 0, changeCents: 0, formaPagto: 'DINHEIRO', category: 'dinheiro', timeStr: '21:00:00', secondsOfDay: 21 * 3600, operador: 'JULINHA', nomeMaquina: 'SERVIDOR' },
    { rowIndex: 7, numero: '001', modulo: 'MESA', origem: 'MESA', amountCents: 6700, receivedCents: 6700, changeCents: 0, formaPagto: 'PIX', category: 'pix', timeStr: '12:46:37', secondsOfDay: 12 * 3600 + 46 * 60 + 37, operador: 'JULINHA', nomeMaquina: 'SERVIDOR' },
    { rowIndex: 8, numero: '001', modulo: 'MESA', origem: 'MESA', amountCents: 6700, receivedCents: 6700, changeCents: 0, formaPagto: 'PIX', category: 'pix', timeStr: '12:46:39', secondsOfDay: 12 * 3600 + 46 * 60 + 39, operador: 'JULINHA', nomeMaquina: 'SERVIDOR' },
    { rowIndex: 9, numero: '002', modulo: 'MESA', origem: 'MESA', amountCents: 10800, receivedCents: 10800, changeCents: 0, formaPagto: 'DEBITO', category: 'cartao', timeStr: '13:17:17', secondsOfDay: 13 * 3600 + 17 * 60 + 17, operador: '', nomeMaquina: 'POS-REDE - qti - N960K/N960K' },
    { rowIndex: 10, numero: '030', modulo: 'MESA', origem: 'MESA', amountCents: 7800, receivedCents: 10000, changeCents: 2200, formaPagto: 'DINHEIRO', category: 'dinheiro', timeStr: '20:15:02', secondsOfDay: 20 * 3600 + 902, operador: 'JULINHA', nomeMaquina: 'SERVIDOR' }
  ];

  const txtFile = { summary: { descontoCents: 2160 } };
  const summaryTxtFile = {
    summary: {
      desconto10Cents: 2160,
      caixaDescontos: [
        { pedido: '278260', mod: 'M090', hora: '12:15:00', discountCents: 750 },
        { pedido: '278288', mod: 'M075', hora: '13:15:00', discountCents: 370 },
        { pedido: '278315', mod: 'M050', hora: '14:15:00', discountCents: 40 },
        { pedido: '278399', mod: 'M010', hora: '20:30:00', discountCents: 1000 }
      ]
    }
  };

  assert.equal(typeof classifyFeeRemovalsAndPhantomDiscounts, 'function');

  const insights = buildAuditInsights({
    soldItemsFile: { rows: soldRows },
    discountsFile: { rows: [] },
    txtFile,
    summaryTxtFile,
    pdvFile: { rows: pdvRows }
  });

  const rem90 = insights.feeRemovals.find((f) => f.orderNumber === '090');
  const rem75 = insights.feeRemovals.find((f) => f.orderNumber === '075');
  const rem50 = insights.feeRemovals.find((f) => f.orderNumber === '050');
  const rem10 = insights.feeRemovals.find((f) => f.orderNumber === '010');

  assert.equal(rem90.removalCategory, 'internal_staff');
  assert.equal(rem90.isOperationalOrInternal, true);
  assert.equal(rem75.removalCategory, 'pending_staff');
  assert.equal(rem75.isOperationalOrInternal, true);
  assert.equal(rem50.removalCategory, 'operational_adjustment');
  assert.equal(rem50.isOperationalOrInternal, true);
  assert.equal(rem10.removalCategory, 'customer_delay');
  assert.equal(rem10.isOperationalOrInternal, false);

  assert.equal(insights.discountsRepresentFeeRemovalsOnly, true);
  assert.equal(insights.phantomDiscountCents, 2160);
  assert.equal(insights.effectiveProductDiscountsCents, 0);

  const zeroAviso = insights.zeroPdvReceipts.find((z) => z.table === '2');
  const zeroSuspect = insights.zeroPdvReceipts.find((z) => z.table === '9');
  assert.equal(zeroAviso.isOperationalNoteOnly, true);
  assert.equal(zeroSuspect.isOperationalNoteOnly, false);
  assert.equal(insights.suspiciousZeroReceiptsCount, 1);

  assert.equal(insights.criticalAlerts.blankOperatorBatches.length, 1);
  assert.equal(insights.criticalAlerts.blankOperatorBatches[0].totalCents, 10800);
  assert.equal(insights.criticalAlerts.rapidPdvDuplicates.length, 1);
  assert.equal(insights.criticalAlerts.rapidPdvDuplicates[0].gapSeconds, 2);
  assert.equal(insights.criticalAlerts.manualAdjustmentItems.length, 1);
  assert.equal(insights.criticalAlerts.changeAnomalies.length, 1);
  assert.equal(insights.criticalAlerts.changeAnomalies[0].changeCents, 2200);
});

test('enrichCancellationRecord, classifyOrderCancellationsByRound e detecção de ADICIONAL GUARNICAO R$ 0,00 (caso real 11/12 Mesa #5)', () => {
  const appCanc = enrichCancellationRecord({
    code: '001280',
    product: 'PORCAO CONTRA FILE ACEBOLADO',
    qty: 1,
    totalCents: 6500,
    table: '005',
    dateStr: '2026-12-11',
    timeStr: '20:37:52',
    waiter: 'karina',
    operator: '',
    machineName: 'SERVIDOR',
    turn: '1',
    reason: '',
    reasonDetails: 'EXCLUIDO PELO APP GARÇOM. MOTIVO: Acabou',
    group: 'DIVERSOS',
    subGroup: 'PORCOES'
  });

  assert.equal(appCanc.launchedBy, 'karina');
  assert.equal(appCanc.cancelledBy, 'karina');
  assert.equal(appCanc.cancelChannel, 'app_garcom');
  assert.equal(appCanc.cancelChannelLabel, 'App Garçom');
  assert.equal(appCanc.effectiveReason, 'Acabou');
  assert.equal(appCanc.unitCents, 6500);
  assert.equal(appCanc.periodKey, 'JANTAR');
  assert.equal(appCanc.secondsOfDay, 20 * 3600 + 37 * 60 + 52);

  const boxCanc = enrichCancellationRecord({
    code: '001800',
    product: 'COMBO|(1,000)PLUS CHURRASCO|(1,000)BATATA FRITA FINA|(1,000)COCA COLA',
    qty: 2,
    totalCents: 11200,
    table: '004',
    timeStr: '12:30:00',
    waiter: 'JULINHA GERENTE',
    operator: 'CAIXA',
    machineName: 'SERVIDOR',
    reason: 'ATRASO NOS PRATOS',
    reasonDetails: 'demorou muito'
  });
  assert.equal(boxCanc.launchedBy, 'JULINHA GERENTE');
  assert.equal(boxCanc.cancelledBy, 'CAIXA');
  assert.equal(boxCanc.cancelChannel, 'terminal_caixa');
  assert.equal(boxCanc.displayName, 'COMBO: PLUS CHURRASCO');
  assert.deepEqual(boxCanc.comboParts, ['PLUS CHURRASCO', 'BATATA FRITA FINA', 'COCA COLA']);
  assert.equal(boxCanc.unitCents, 5600);
  assert.equal(boxCanc.periodKey, 'ALMOCO');

  // Cenário real 11/12 Mesa 005: ocupação 14:24 (R$ 38), baixa R$ 0,00 às 15:03:46 c/ ADICIONAL GUARNICAO R$ 0,00 (15:03:40),
  // ocupação tarde 15:42 (Sorvete 19,80 + Água 4,00), ocupação jantar 21:22 (Chopp + cancelamento 20:37:52)
  const soldItems = [
    { code: '001660', product: 'ADICIONAL GUARNICAO', qty: 1, unitCents: 600, totalCents: 600, orderNumber: '085', module: 'MESA', origin: 'MESA', timeStr: '10:52:44', secondsOfDay: 39164, waiter: 'TIAGO BURGUER', operator: 'PEDIDO WEB', group: 'DIVERSOS', subGroup: 'ALMOCO A PARTE' },
    { code: '001660', product: 'ADICIONAL GUARNICAO', qty: 1, unitCents: 600, totalCents: 600, orderNumber: '050', module: 'MESA', origin: 'MESA', timeStr: '14:49:41', secondsOfDay: 53381, waiter: 'KARINA JESSICA', operator: 'PEDIDO WEB', group: 'DIVERSOS', subGroup: 'ALMOCO A PARTE' },
    { code: '000084', product: 'CONTRA FILE PREMIUM', qty: 1, unitCents: 3800, totalCents: 3800, orderNumber: '005', module: 'MESA', origin: 'MESA', timeStr: '14:03:43', secondsOfDay: 50623, waiter: 'TIAGO BURGUER', operator: 'PEDIDO WEB', group: 'DIVERSOS', subGroup: 'ALMOCO' },
    { code: '001275', product: 'GELATINA', qty: 1, unitCents: 0, totalCents: 0, orderNumber: '005', module: 'MESA', origin: 'MESA', timeStr: '14:17:28', secondsOfDay: 51448, waiter: 'TIAGO BURGUER', operator: 'PEDIDO WEB', group: 'DIVERSOS', subGroup: 'SOBREMESA' },
    { code: '001660', product: 'ADICIONAL GUARNICAO', qty: 1, unitCents: 0, totalCents: 0, orderNumber: '005', module: 'MESA', origin: 'MESA', timeStr: '15:03:40', secondsOfDay: 54220, waiter: 'KARINA JESSICA', operator: 'PEDIDO WEB', group: 'DIVERSOS', subGroup: 'ALMOCO A PARTE' },
    { code: '001501', product: 'SORVETE COOKS CONE BINGO', qty: 2, unitCents: 990, totalCents: 1980, orderNumber: '005', module: 'MESA', origin: 'MESA', timeStr: '15:42:22', secondsOfDay: 56542, waiter: 'TIAGO BURGUER', operator: 'Julinha Gerente', group: 'DIVERSOS', subGroup: 'SORVETES' },
    { code: '000010', product: 'AGUA 500ML', qty: 1, unitCents: 400, totalCents: 400, orderNumber: '005', module: 'MESA', origin: 'MESA', timeStr: '15:43:22', secondsOfDay: 56602, waiter: 'RONALDO', operator: 'Julinha Gerente', group: 'DIVERSOS', subGroup: 'REFRIGERANTES' },
    { code: '001450', product: 'CHOPP BRAHMA 300ML', qty: 2, unitCents: 800, totalCents: 1600, orderNumber: '005', module: 'MESA', origin: 'MESA', timeStr: '20:48:48', secondsOfDay: 74928, waiter: 'KARINA JESSICA', operator: 'PEDIDO WEB', group: 'DIVERSOS', subGroup: 'CERVEJAS' }
  ];

  const pdvRows = [
    { numero: '005', modulo: 'MESA', origem: 'MESA', amountCents: 3800, timeStr: '14:24:20', secondsOfDay: 51860, operador: 'TOTEM AUTOATENDIMENTO', nomeMaquina: 'DESKTOP-S7VUVBE', formaPagto: 'CARTÃO', administradora: 'CREDITO' },
    { numero: '005', modulo: 'MESA', origem: 'MESA', amountCents: 0, timeStr: '15:03:46', secondsOfDay: 54226, operador: 'karina', nomeMaquina: 'MOBILE - Apple - iPhone 13/iPhone', formaPagto: 'CARTÃO', administradora: 'DEBITO' },
    { numero: '005', modulo: 'MESA', origem: 'MESA', amountCents: 1980, timeStr: '15:42:48', secondsOfDay: 56568, operador: 'Julinha Gerente', nomeMaquina: 'SERVIDOR', formaPagto: 'CARTÃO', administradora: 'DEBITO' },
    { numero: '005', modulo: 'MESA', origem: 'MESA', amountCents: 400, timeStr: '15:43:45', secondsOfDay: 56625, operador: 'Julinha Gerente', nomeMaquina: 'SERVIDOR', formaPagto: 'CARTÃO', administradora: 'VISA ELECTRON' },
    { numero: '005', modulo: 'MESA', origem: 'MESA', amountCents: 1600, timeStr: '21:22:54', secondsOfDay: 76974, operador: '', nomeMaquina: 'POS-REDE - qti - N960K/N960K', formaPagto: 'CARTÃO', administradora: 'DEBITO' }
  ];

  const systemItems = pdvRows
    .filter((r) => r.amountCents > 0)
    .map((r, idx) => ({
      id: `sys_${idx}`,
      side: 'system',
      source: 'pdv',
      referenceCode: r.numero,
      amountCents: r.amountCents,
      timeStr: r.timeStr,
      secondsOfDay: r.secondsOfDay,
      operatorName: r.operador,
      terminalName: r.nomeMaquina,
      metadata: { modulo: r.modulo, origem: r.origem }
    }));

  const linked = linkSoldItemsToPdvOperations({ systemItems, soldItems, pdvRows });
  const lunch14 = linked.sys_0;
  const afternoon15 = linked.sys_1;
  const dinner21 = linked.sys_3;

  // Na conta das 14:24, GELATINA R$ 0,00 é cortesia padrão da ocupação
  const gelatina = lunch14.items.find((i) => i.product === 'GELATINA');
  assert.ok(gelatina);
  assert.equal(gelatina.isZeroPriced, true);
  assert.equal(gelatina.zeroPriceKind, 'courtesy_or_kitchen_note');

  // Na conta das 15:42, os itens pagos da ocupação são Sorvete + Água (2 itens, R$ 23,80),
  // enquanto ADICIONAL GUARNICAO R$ 0,00 (15:03:40 + baixa R$ 0,00 às 15:03:46) fica documentado em priorZeroClosureItems com preço habitual R$ 6,00!
  assert.equal(afternoon15.items.length, 2);
  assert.equal(afternoon15.itemsSubtotalCents, 2380);
  assert.equal(afternoon15.priorZeroClosureItems.length, 1);
  const adic = afternoon15.priorZeroClosureItems[0];
  assert.equal(adic.product, 'ADICIONAL GUARNICAO');
  assert.equal(adic.zeroPriceKind, 'normally_paid_zeroed');
  assert.equal(adic.referenceUnitCents, 600);
  assert.equal(adic.referencePaidCount, 2);
  assert.equal(adic.linkedZeroClosure.timeStr, '15:03:46');
  assert.equal(adic.linkedZeroClosure.operator, 'karina');
  assert.match(adic.linkedZeroClosure.machineName, /iPhone 13/i);

  // O cancelamento das 20:37:52 deve ser classificado como otherRounds na conta das 15:42 e sameRound na conta das 21:22!
  const split15 = classifyOrderCancellationsByRound([appCanc], afternoon15, systemItems[1]);
  assert.equal(split15.sameRound.length, 0);
  assert.equal(split15.otherRounds.length, 1);

  const split21 = classifyOrderCancellationsByRound([appCanc], dinner21, systemItems[3]);
  assert.equal(split21.sameRound.length, 1);
  assert.equal(split21.otherRounds.length, 0);
});
