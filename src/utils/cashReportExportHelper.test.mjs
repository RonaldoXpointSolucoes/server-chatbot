import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CASH_WHATSAPP_RULE_PATTERN,
  normalizeBrazilWhatsappNumber,
  extractCashWhatsappNumberFromRules,
  buildCashWhatsappSummaryMessage,
  buildCashPdfReportHtml
} from './cashReportExportHelper.mjs';

test('normalizeBrazilWhatsappNumber validates and normalizes BR phone formats and rejects invalid inputs', () => {
  const cases = ['(11) 94775-8860', '5511947758860', '11947758860', '+55 (11) 94775-8860', '011947758860'];
  for (const raw of cases) {
    const res = normalizeBrazilWhatsappNumber(raw);
    assert.equal(res.ok, true, `Expected ${raw} to be valid`);
    assert.equal(res.digits, '5511947758860');
    assert.equal(res.jid, '5511947758860@s.whatsapp.net');
    assert.equal(res.display, '(11) 94775-8860');
  }

  // Telefone fixo / 8 dígitos com DDD 55 (não confundir DDD 55 com DDI 55)
  const ddd55 = normalizeBrazilWhatsappNumber('(55) 3333-4444');
  assert.equal(ddd55.ok, true);
  assert.equal(ddd55.digits, '555533334444');
  assert.equal(ddd55.jid, '555533334444@s.whatsapp.net');
  assert.equal(ddd55.display, '(55) 3333-4444');

  const invalid1 = normalizeBrazilWhatsappNumber('123');
  assert.equal(invalid1.ok, false);
  assert.ok(invalid1.error && invalid1.error.length > 5);

  const invalid2 = normalizeBrazilWhatsappNumber('');
  assert.equal(invalid2.ok, false);
  assert.ok(invalid2.error && invalid2.error.length > 5);

  const invalid3 = normalizeBrazilWhatsappNumber('1194775886012345');
  assert.equal(invalid3.ok, false);
  assert.ok(invalid3.error);
});

test('extractCashWhatsappNumberFromRules returns active engine_setting phone rule only', () => {
  assert.equal(CASH_WHATSAPP_RULE_PATTERN, 'whatsapp_notify:phone');

  const rules = [
    {
      id: 'r1',
      rule_type: 'engine_setting',
      pattern: 'whatsapp_notify:phone',
      target_value: '5511999990000',
      is_active: false
    },
    {
      id: 'r2',
      rule_type: 'normalize_admin',
      pattern: 'whatsapp_notify:phone',
      target_value: '5511888887777',
      is_active: true
    },
    {
      id: 'r3',
      rule_type: 'engine_setting',
      pattern: 'whatsapp_notify:phone',
      target_value: '5511947758860',
      is_active: true
    }
  ];

  assert.equal(extractCashWhatsappNumberFromRules(rules), '5511947758860');
  assert.equal(extractCashWhatsappNumberFromRules([]), '');
  assert.equal(extractCashWhatsappNumberFromRules(null), '');
});

test('buildCashWhatsappSummaryMessage formats multi-bank PIX (C6 & Itaú), cards, drawer and metrics cleanly in pt-BR', () => {
  const result = {
    referenceDate: '2026-11-19',
    storeName: 'BURGUER PLUS',
    operatorName: 'EDILZA',
    status: 'shortage',
    healthScore: 94,
    systemTotalCents: 500000,
    realTotalCents: 495000,
    diffTotalCents: -5000,
    mirrorRows: [
      { key: 'saldo_dinheiro', label: 'Saldo em Dinheiro', systemCents: 100000, realCents: 95000, hasRealInput: true, diffCents: -5000, sourceNote: '' },
      { key: 'cartao', label: 'Crédito, Débito e Voucher', systemCents: 250000, realCents: 250000, hasRealInput: true, diffCents: 0, sourceNote: 'Rede + C6 Pay' },
      { key: 'pix', label: 'Pix', systemCents: 150000, realCents: 150000, hasRealInput: true, diffCents: 0, sourceNote: 'OFX' }
    ],
    realItems: [
      { id: 'r1', side: 'real', source: 'ofx', category: 'pix', amountCents: 90000, terminalName: 'Banco C6 ••••0726', metadata: { bankKey: 'banco_336', bankLabel: 'Banco C6' } },
      { id: 'r2', side: 'real', source: 'ofx', category: 'pix', amountCents: 40000, terminalName: 'Banco Itaú ••••8812', metadata: { bankKey: 'banco_341', bankLabel: 'Banco Itaú' } },
      { id: 'r3', side: 'real', source: 'c6pay', category: 'pix', amountCents: 20000, terminalName: 'PDC 123', metadata: {} },
      { id: 'r4', side: 'real', source: 'rede', category: 'cartao', amountCents: 180000, feeCents: 3600, netAmountCents: 176400 },
      { id: 'r5', side: 'real', source: 'c6pay', category: 'cartao', amountCents: 70000, feeCents: 1400, netAmountCents: 68600 }
    ],
    cashDrawerSummary: {
      fundoManhaCents: 20000,
      vendaDinheiroCents: 110000,
      sangriaCents: 30000,
      saidasPagamentosCents: 0,
      expectedAfterSangriaCents: 100000,
      countedCents: 95000
    },
    financialMetrics: {
      totalMdrFeeCents: 5000,
      totalNetDigitalCents: 395000,
      cancelledCount: 2,
      cancelledCents: 4500,
      internalConsumptionCents: 12000,
      discountsCents: 3500,
      pendingDebtors: [{ debtor: 'CLEITON', amountCents: 14000 }]
    },
    missingInBank: [{ id: 'm1', amountCents: 2500 }],
    extraInBank: [],
    suggestions: [{ id: 's1', amountCents: 1000 }],
    reportCompleteness: {
      warnings: ['Falta o extrato do Santander (OFX).']
    }
  };

  const msg = buildCashWhatsappSummaryMessage({
    result,
    manualInputs: { shiftLabel: 'Noite', notes: 'Diferença em conferência' }
  });

  assert.match(msg, /BURGUER PLUS/);
  assert.match(msg, /19\/11\/2026/);
  assert.match(msg, /EDILZA/);
  assert.match(msg, /94%/);
  assert.match(msg, /FALTA DETECTADA/);
  assert.match(msg, /R\$ 5\.000,00/);
  assert.match(msg, /R\$ 4\.950,00/);
  assert.match(msg, /-R\$ 50,00/);
  assert.match(msg, /Banco C6/);
  assert.match(msg, /R\$ 900,00/);
  assert.match(msg, /Banco Itaú/);
  assert.match(msg, /R\$ 400,00/);
  assert.match(msg, /Rede/);
  assert.match(msg, /C6 Pay/);
  assert.match(msg, /Gaveta|DINHEIRO/i);
  assert.match(msg, /Pendente|CLEITON/i);
  assert.match(msg, /Consumo Interno/i);
  assert.match(msg, /R\$ 120,00/);
  assert.match(msg, /Diferença em conferência/);
});

test('buildCashPdfReportHtml renders A4 print HTML, escapes XSS payloads, and handles null/partial snapshot fields safely', () => {
  const xssOperator = '<script>alert(1)</script>';
  const xssStore = 'Burguer & "Plus" <img src=x onerror=alert(2)>';
  const session = {
    id: 'sess-1',
    tenant_id: 't1',
    reference_date: '2026-11-19',
    shift_label: 'Turno <1>',
    store_name: xssStore,
    operator_name: xssOperator,
    status: 'balanced',
    health_score: 100,
    system_total_cents: 200000,
    real_total_cents: 200000,
    diff_cents: 0,
    cash_notes: '<script>steal()</script>',
    reconciled_summary: {
      mirrorRows: [
        { key: 'pix', label: 'Pix <Test>', systemCents: 200000, realCents: 200000, hasRealInput: true, diffCents: 0, sourceNote: 'Banco <Itaú>' }
      ],
      auditInsights: null,
      cashDrawerSummary: undefined,
      financialMetrics: {
        pendingDebtors: [{ debtor: '<b>João</b>', amountCents: 5000 }]
      }
    }
  };

  const html = buildCashPdfReportHtml({ session });

  assert.match(html, /<meta\s+charset=["']utf-8["']\s*\/?>/i);
  assert.match(html, /@page\s*\{[^}]*size:\s*A4/i);
  assert.match(html, /Pix &lt;Test&gt;/);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(html, /Burguer &amp; &quot;Plus&quot; &lt;img src=x onerror=alert\(2\)&gt;/);
  assert.match(html, /&lt;b&gt;João&lt;\/b&gt;/);
  assert.doesNotMatch(html, /<script>/i);
  assert.doesNotMatch(html, /NaN/);
  assert.doesNotMatch(html, /undefined/);
});

test('buildCashWhatsappSummaryMessage and buildCashPdfReportHtml handle historical sessions and rich auditInsights XSS safely', () => {
  const historicalSession = {
    id: 'sess-hist-1',
    reference_date: '2026-11-20',
    shift_label: 'Manhã',
    store_name: 'BURGUER PLUS',
    operator_name: 'MARIA',
    status: 'balanced',
    health_score: 100,
    system_total_cents: 150000,
    real_total_cents: 150000,
    diff_cents: 0,
    cash_drawer_counted_cents: null,
    cash_sangria_cents: 10000,
    closed_at: '2026-11-20T15:30:00Z',
    reconciled_summary: {
      mirrorRows: [
        { key: 'pix', label: 'Pix', systemCents: 150000, realCents: 150000, hasRealInput: true, diffCents: 0 }
      ]
    }
  };

  const whatsapp = buildCashWhatsappSummaryMessage({ session: historicalSession });
  assert.match(whatsapp, /20\/11\/2026/);
  assert.match(whatsapp, /CAIXA BATEU/);
  assert.match(whatsapp, /Não informado/);
  assert.doesNotMatch(whatsapp, /NaN|undefined/);

  const html = buildCashPdfReportHtml({
    result: {
      referenceDate: '2026-11-20',
      storeName: 'Loja Teste',
      operatorName: 'Carlos',
      status: 'attention',
      healthScore: 88,
      systemTotalCents: 100000,
      realTotalCents: 100000,
      diffTotalCents: 0,
      mirrorRows: [],
      realItems: [
        { id: 'p1', source: 'ofx', category: 'pix', amountCents: 60000, metadata: { bankKey: 'banco_336', bankLabel: 'Banco C6' } },
        { id: 'p2', source: 'ofx', category: 'pix', amountCents: 40000, metadata: { bankKey: 'banco_341', bankLabel: 'Banco Itaú' } }
      ],
      suggestions: [{ id: 's1', amountCents: 500, reasonText: '<img src=x onerror=alert(9)>' }],
      auditInsights: {
        cancelledDetails: [{ product: '<script>x()</script>', table: '12', totalCents: 1200, reason: 'Erro' }],
        discountDetails: [{ orderNumber: '44', source: 'Caixa', amountCents: 500, reason: '<b>Cortesia</b>' }],
        topProducts: [{ name: 'Combo <VIP>', qty: 5, totalCents: 25000 }]
      }
    }
  });

  assert.match(html, /Banco C6/);
  assert.match(html, /Banco Itaú/);
  assert.match(html, /&lt;script&gt;x\(\)&lt;\/script&gt;/);
  assert.match(html, /Combo &lt;VIP&gt;/);
  assert.match(html, /&lt;img src=x onerror=alert\(9\)&gt;/);
  assert.doesNotMatch(html, /<script>/i);
  assert.doesNotMatch(html, /NaN|undefined/);
});

test('buildCashPdfReportHtml hides mirror rows whose Sistema, Real and Diferença columns are all zero', () => {
  const html = buildCashPdfReportHtml({
    result: {
      referenceDate: '2026-11-20',
      storeName: 'Burguer Plus',
      operatorName: 'RONALDO',
      status: 'surplus',
      healthScore: 95,
      systemTotalCents: 600481,
      realTotalCents: 610874,
      diffTotalCents: 10393,
      mirrorRows: [
        { key: 'saldo_dinheiro', label: 'Saldo em Dinheiro', systemCents: 81372, realCents: 75030, hasRealInput: true, diffCents: -6342 },
        { key: 'cartao', label: 'Crédito, Débito e Voucher', systemCents: 345335, realCents: 344120, hasRealInput: true, diffCents: -1215 },
        { key: 'ifood', label: 'iFood', systemCents: 0, realCents: 0, hasRealInput: true, diffCents: 0 },
        { key: 'pendentes', label: 'Pendentes', systemCents: 40550, realCents: 40550, hasRealInput: true, diffCents: 0 },
        { key: 'pix', label: 'Pix', systemCents: 133224, realCents: 151174, hasRealInput: true, diffCents: 17950 },
        { key: 'pago_online', label: 'Pago Online', systemCents: 0, realCents: 0, hasRealInput: true, diffCents: 0 },
        { key: 'ticket', label: 'Ticket', systemCents: 0, realCents: 0, hasRealInput: true, diffCents: 0 },
        { key: 'sem_bandeira', label: 'Sem Bandeira*', systemCents: 0, realCents: 0, hasRealInput: true, diffCents: 0 },
        { key: 'outros', label: 'Outros', systemCents: 0, realCents: 0, hasRealInput: true, diffCents: 0 }
      ]
    }
  });

  assert.match(html, /Saldo em Dinheiro/);
  assert.match(html, /Crédito, Débito e Voucher/);
  assert.match(html, /Pendentes/);
  assert.match(html, />Pix</);
  assert.doesNotMatch(html, />iFood</);
  assert.doesNotMatch(html, />Pago Online</);
  assert.doesNotMatch(html, />Ticket</);
  assert.doesNotMatch(html, /Sem Bandeira\*/);
  assert.doesNotMatch(html, />Outros</);
});

test('buildCashWhatsappSummaryMessage and buildCashPdfReportHtml render manualCashAdjustments safely without XSS', () => {
  const result = {
    referenceDate: '2026-11-20',
    storeName: 'Burguer Plus',
    operatorName: 'EDILZA',
    status: 'balanced',
    healthScore: 99,
    systemTotalCents: 75872,
    realTotalCents: 75872,
    diffTotalCents: 0,
    mirrorRows: [
      { key: 'saldo_dinheiro', label: 'Saldo em Dinheiro', systemCents: 75872, realCents: 75872, hasRealInput: true, diffCents: 0 }
    ],
    cashDrawerSummary: {
      fundoManhaCents: 63080,
      vendaDinheiroCents: 20830,
      outrasEntradasCents: 2000,
      sangriaCents: 75030,
      saidasPagamentosCents: 2538,
      outrasSaidasCents: 5500,
      expectedAfterSangriaCents: 2842,
      countedCents: 2842,
      manualOutflowsCents: 5500,
      manualInflowsCents: 2000,
      manualCashAdjustments: [
        { id: '1', direction: 'outflow', description: 'Bolo da Marcela <script>alert(1)</script>', amountCents: 5500, operator: 'Gerente <b>X</b>' },
        { id: '2', direction: 'inflow', description: 'Troco extra', amountCents: 2000, operator: 'Caixa' }
      ],
      saidasDetalhadas: [
        { label: 'Bolo da Marcela <script>alert(1)</script> (Gerente <b>X</b>) [Justificativa]', amountCents: 5500, isSangria: false, isManualAdjustment: true, direction: 'outflow' }
      ]
    }
  };

  const whatsapp = buildCashWhatsappSummaryMessage({ result });
  assert.match(whatsapp, /Justificativas manuais/i);
  assert.match(whatsapp, /Bolo da Marcela/);
  assert.match(whatsapp, /55,00/);
  assert.match(whatsapp, /Troco extra/);
  assert.match(whatsapp, /20,00/);

  const html = buildCashPdfReportHtml({ result });
  assert.match(html, /Justificativas Manuais/i);
  assert.match(html, /Bolo da Marcela &lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(html, /Gerente &lt;b&gt;X&lt;\/b&gt;/);
  assert.match(html, /Troco extra/);
  assert.doesNotMatch(html, /<script>/i);
  assert.doesNotMatch(html, /NaN|undefined/);
});

test('buildCashWhatsappSummaryMessage and buildCashPdfReportHtml highlight forced 100% closing while preserving diffTotalCents (+R$ 9,03)', () => {
  const forcedResult = {
    referenceDate: '2026-11-25',
    storeName: 'Burguer Plus',
    operatorName: 'MARCELA',
    status: 'surplus',
    healthScore: 100,
    rawHealthScore: 73,
    isForcedBalanced: true,
    forcedBalanced: {
      enabled: true,
      reason: 'Sobra de R$ 9,03 conferida no Turno <Noite>'
    },
    systemTotalCents: 530919,
    realTotalCents: 531822,
    diffTotalCents: 903,
    mirrorRows: []
  };

  const whatsapp = buildCashWhatsappSummaryMessage({ result: forcedResult });
  assert.match(whatsapp, /100% \(FORÇADO/);
  assert.match(whatsapp, /Saúde técnica real: 73%/);
  assert.match(whatsapp, /\+R\$\s?9,03/);
  assert.match(whatsapp, /Sobra de R\$ 9,03 conferida/);

  const html = buildCashPdfReportHtml({ result: forcedResult });
  assert.match(html, /Saúde do Caixa: 100% \(FORÇADO\)/);
  assert.match(html, /Técnica real: 73%/);
  assert.match(html, /Turno &lt;Noite&gt;/);
  assert.match(html, /\+R\$\s?9,03/);
});

test('buildCashWhatsappSummaryMessage and buildCashPdfReportHtml render Visão do Dono (Fiscal, Cascata Real, Cardápio ABC e XSS-safe)', () => {
  const executiveResult = {
    referenceDate: '2026-12-05',
    storeName: 'Restaurante <Teste>',
    operatorName: 'EDILZA',
    status: 'balanced',
    healthScore: 100,
    systemTotalCents: 500000,
    realTotalCents: 500000,
    diffTotalCents: 0,
    mirrorRows: [
      { key: 'pix', label: 'Pix', systemCents: 250000, realCents: 250000, hasRealInput: true, diffCents: 0 },
      { key: 'cartao', label: 'Cartão', systemCents: 150000, realCents: 150000, hasRealInput: true, diffCents: 0 }
    ],
    cashDrawerSummary: {
      saidasPagamentosCents: 25000,
      saidasDetalhadas: [{ label: 'Hortifruti <img src=x>', amountCents: 25000, isSangria: false }]
    },
    financialMetrics: {
      totalMdrFeeCents: 10000,
      totalNetDigitalCents: 390000,
      cancelledCount: 2,
      cancelledCents: 15000,
      discountsCents: 5000,
      internalConsumptionCents: 12000,
      internalConsumptionCostCents: 6000,
      fiscalCouponsCount: 45,
      fiscalCouponsCents: 380000,
      guestCount: 80,
      averageTicketCents: 6250
    },
    auditInsights: {
      totalSoldItemsCount: 60,
      complementsCents: 35000,
      internalConsumptionCostCents: 6000,
      cancelledDetails: [],
      discountDetails: [],
      feeRemovals: [],
      reopenedTables: [],
      zeroPdvReceipts: [],
      topProducts: [{ name: 'Picanha <script>1</script>', qty: 18, totalCents: 180000 }],
      byWaiter: [{ name: 'MARIA', itemsCount: 30, totalCents: 220000, feeRemovalsCount: 0, serviceFeeCents: 22000, bonusCents: 1500 }],
      byModule: [
        { module: 'MESA', itemsCount: 40, totalCents: 320000 },
        { module: 'DELIVERY', itemsCount: 20, totalCents: 180000 }
      ],
      bySubGroup: [{ name: 'CARNES <b/>', qty: 25, totalCents: 280000 }]
    }
  };

  const whatsapp = buildCashWhatsappSummaryMessage({ result: executiveResult });
  assert.match(whatsapp, /VISÃO DO DONO/i);
  assert.match(whatsapp, /80 pessoas/);
  assert.match(whatsapp, /45 cupons/);
  assert.match(whatsapp, /76,0%/);
  assert.match(whatsapp, /Caixa Líquido Operacional/i);
  assert.match(whatsapp, /R\$ 4\.590,00/); // 500000 - 10000 - 6000 - 25000 = 459000
  assert.match(whatsapp, /350,00 adicionais/);

  const html = buildCashPdfReportHtml({ result: executiveResult });
  assert.match(html, /Visão Executiva do Dono/);
  assert.match(html, /45x/);
  assert.match(html, /Caixa Líquido Operacional/);
  assert.match(html, /4\.590,00/);
  assert.doesNotMatch(html, /<script>/i);
  assert.doesNotMatch(html, /NaN|undefined/);
});

test('buildCashWhatsappSummaryMessage e buildCashPdfReportHtml adaptam seção de dinheiro no foco Conciliar Vendas (sales_only)', () => {
  const salesOnlyResult = {
    referenceDate: '2026-12-27',
    storeName: 'ESSENCIA GRANJA',
    operatorName: 'XPOINT',
    reconciliationScope: 'sales_only',
    status: 'shortage',
    healthScore: 60,
    systemTotalCents: 3205172,
    realTotalCents: 3152042,
    diffTotalCents: -53130,
    mirrorRows: [
      {
        key: 'saldo_dinheiro',
        label: 'Saldo em Dinheiro',
        systemCents: 65589,
        realCents: 0,
        hasRealInput: false,
        diffCents: 0,
        isExcludedFromScope: true,
        sourceNote: 'Vendas em dinheiro no PDV (fora do foco Conciliar Vendas)'
      },
      {
        key: 'cartao',
        label: 'Crédito, Débito e Voucher',
        systemCents: 3205172,
        realCents: 2336644,
        hasRealInput: true,
        diffCents: -868528,
        sourceNote: 'Rede'
      },
      {
        key: 'pix',
        label: 'Pix',
        systemCents: 0,
        realCents: 815398,
        hasRealInput: true,
        diffCents: 815398,
        sourceNote: 'Rede PIX'
      }
    ],
    cashDrawerSummary: { vendaDinheiroCents: 65589, countedCents: null }
  };

  const whatsapp = buildCashWhatsappSummaryMessage({ result: salesOnlyResult });
  assert.match(whatsapp, /R\$ 32\.051,72/);
  assert.match(whatsapp, /-R\$ 531,30/);
  assert.match(whatsapp, /FORA DO FOCO VENDAS/i);
  assert.match(whatsapp, /R\$ 655,89/);

  const html = buildCashPdfReportHtml({ result: salesOnlyResult });
  assert.match(html, /Fora do escopo/);
  assert.match(html, /-R\$ 531,30/);
});
