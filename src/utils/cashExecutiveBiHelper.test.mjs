import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeFiscalHealthSummary,
  computeCashWaterfallSummary,
  classifyAbcRanking,
  categorizeDrawerOutflows,
  buildSessionOwnerIntelligence,
  aggregateMultiSessionCashBi,
  filterBiSessionsByPeriod
} from './cashExecutiveBiHelper.mjs';
import { runCashReconciliation } from './cashReconciliationEngine.mjs';
import { DEFAULT_FORMULA_CONFIG } from './cashFormulaRules.mjs';

test('computeFiscalHealthSummary evaluates NFC-e coverage and digital exposure accurately', () => {
  const unavailable = computeFiscalHealthSummary({ hasTxtReport: false });
  assert.equal(unavailable.hasFiscalData, false);
  assert.equal(unavailable.status, 'unavailable');

  const okFiscal = computeFiscalHealthSummary({
    hasTxtReport: true,
    couponsCount: 80,
    couponsCents: 460000,
    salesBaseCents: 500000,
    digitalMandatoryCents: 350000
  });
  assert.equal(okFiscal.status, 'ok');
  assert.equal(okFiscal.fiscalCoveragePct, 92);
  assert.equal(okFiscal.unissuedEstimateCents, 40000);
  assert.equal(okFiscal.digitalExposureCents, 0);
  assert.equal(okFiscal.avgCouponCents, 5750);

  const criticalFiscal = computeFiscalHealthSummary({
    hasTxtReport: true,
    couponsCount: 15,
    couponsCents: 120000,
    salesBaseCents: 500000,
    digitalMandatoryCents: 380000
  });
  assert.equal(criticalFiscal.status, 'critical');
  assert.equal(criticalFiscal.digitalExposureCents, 260000);
});

test('computeCashWaterfallSummary and categorizeDrawerOutflows separate sangrias from supplier expenses', () => {
  const outflows = categorizeDrawerOutflows([
    { label: 'Compra Gelo e Água', amountCents: 4500, isSangria: false },
    { label: 'Hortifruti Tomate Cebola', amountCents: 11500, isSangria: false },
    { label: 'Motoboy extra', amountCents: 6000, isSangria: false },
    { label: 'SANGRIA CX. RET', amountCents: 80000, isSangria: true }
  ]);

  assert.equal(outflows.totalOperationalOutflowsCents, 22000);
  assert.equal(outflows.totalSangriaOutflowsCents, 80000);
  assert.equal(outflows.byCategory.length, 3);
  assert.equal(outflows.byCategory[0].key, 'hortifruti_insumos');

  const waterfall = computeCashWaterfallSummary({
    receiptsTotalCents: 500000,
    discountsCents: 15000,
    cancelledCents: 10000,
    mdrFeeCents: 12000,
    internalConsumptionCents: 18000,
    internalConsumptionCostCents: 7500,
    supplierOutflowsCents: outflows.totalOperationalOutflowsCents
  });

  assert.equal(waterfall.potentialGrossCents, 525000);
  assert.equal(waterfall.hasRealCmvCost, true);
  assert.equal(waterfall.effectiveInternalCostCents, 7500);
  // 500000 - 12000 - 7500 - 22000 = 458500
  assert.equal(waterfall.netOperationalCashCents, 458500);
  assert.equal(waterfall.steps.length, 8);
});

test('classifyAbcRanking assigns Pareto A, B and C classes cumulatively', () => {
  const ranked = classifyAbcRanking([
    { name: 'CHURRASCO', qty: 20, totalCents: 70000 },
    { name: 'BEBIDAS', qty: 30, totalCents: 20000 },
    { name: 'SOBREMESAS', qty: 5, totalCents: 10000 }
  ]);
  assert.equal(ranked[0].abcClass, 'A');
  assert.equal(ranked[1].abcClass, 'A'); // cumulative before item 1 was 70% < 80%
  assert.equal(ranked[2].abcClass, 'B'); // cumulative before item 2 was 90% < 95%
});

test('buildSessionOwnerIntelligence and runCashReconciliation extract fiscal, team bonus, proportional risk and hourly heatmap cleanly', () => {
  const pdvFile = {
    fileType: 'pdv_vendas',
    status: 'ok',
    periodStart: '2026-12-05',
    periodEnd: '2026-12-05',
    rows: [
      { rowIndex: 1, numero: '001', modulo: 'MESA', origem: 'MESA', amountCents: 100000, receivedCents: 100000, recebidoEmBranco: false, changeCents: 0, formaPagto: 'CARTAO', administradora: 'CREDITO', category: 'cartao', subType: 'credito', dateStr: '2026-12-05', timeStr: '12:30:00', secondsOfDay: 12 * 3600 + 1800, operador: 'ANA', nomeMaquina: 'CX1', turno: 'MANHA' },
      { rowIndex: 2, numero: '002', modulo: 'MESA', origem: 'MESA', amountCents: 40000, receivedCents: null, recebidoEmBranco: true, changeCents: 0, formaPagto: 'PIX', administradora: 'PIX', category: 'pix', subType: 'pix', dateStr: '2026-12-05', timeStr: '23:15:00', secondsOfDay: 23 * 3600 + 900, operador: 'CARLOS', nomeMaquina: 'CX2', turno: 'NOITE' },
      { rowIndex: 3, numero: '003', modulo: 'DELIVERY', origem: 'DELIVERY', amountCents: 0, receivedCents: 0, recebidoEmBranco: false, changeCents: 0, formaPagto: 'DINHEIRO', administradora: '', category: 'dinheiro', subType: 'dinheiro', dateStr: '2026-12-05', timeStr: '23:30:00', secondsOfDay: 23 * 3600 + 1800, operador: 'CARLOS', nomeMaquina: 'CX2', turno: 'NOITE' },
      { rowIndex: 4, numero: '004', modulo: 'TOTEM', origem: 'TOTEM', amountCents: 35000, receivedCents: null, recebidoEmBranco: true, changeCents: 0, formaPagto: 'DINHEIRO', administradora: '', category: 'dinheiro', subType: 'dinheiro', dateStr: '2026-12-05', timeStr: '23:40:00', secondsOfDay: 23 * 3600 + 2400, operador: 'CARLOS', nomeMaquina: 'CX2', turno: 'NOITE' }
    ]
  };
  const soldItemsFile = {
    fileType: 'pdv_itens_vendidos',
    status: 'ok',
    periodStart: '2026-12-05',
    periodEnd: '2026-12-05',
    rows: [
      { code: '101', product: 'PICANHA NA CHAPA', qty: 10, unitCents: 10000, totalCents: 100000, serviceFeeCents: 10000, bonusCents: 1200, discountCents: 0, group: 'PRATOS', subGroup: 'CARNES', orderNumber: '001', module: 'MESA', timeStr: '12:20:00', secondsOfDay: 12 * 3600 + 1200, waiter: 'ANA', operator: 'ANA', machineName: 'CX1', turn: 'MANHA', isAggregateRow: false },
      { code: '102', product: 'CHOPP 500ML', qty: 4, unitCents: 10000, totalCents: 40000, serviceFeeCents: 0, bonusCents: 0, discountCents: 0, group: 'BEBIDAS', subGroup: 'CHOPP', orderNumber: '002', module: 'MESA', timeStr: '23:10:00', secondsOfDay: 23 * 3600 + 600, waiter: 'CARLOS', operator: 'CARLOS', machineName: 'CX2', turn: 'NOITE', feeRemovalReason: 'PEDIDO ERRADO', feeRemovalDetails: 'sem 10%', feeRemovalOperator: 'CARLOS', isAggregateRow: false },
      { code: '000000', product: 'COMPLEMENTOS COM PRECO', qty: 0, totalCents: 25000, isAggregateRow: true }
    ]
  };
  const cancelledFile = {
    fileType: 'pdv_cancelamentos',
    status: 'ok',
    periodStart: '2026-12-05',
    periodEnd: '2026-12-05',
    rows: [
      { code: '102', product: 'CHOPP 500ML', qty: 1, totalCents: 12000, orderNumber: '002', dateStr: '2026-12-05', timeStr: '23:25:00', waiter: 'CARLOS', operator: 'CARLOS', machineName: 'CX2', turn: 'NOITE', reason: 'DESISTENCIA' }
    ],
    summary: { totalCancelledCents: 12000 }
  };
  const txtFile = {
    fileType: 'fechamento_txt',
    status: 'ok',
    periodStart: '2026-12-05',
    periodEnd: '2026-12-05',
    summary: {
      startDate: '2026-12-05',
      endDate: '2026-12-05',
      cuponsQtd: 20,
      cuponsCents: 150000,
      guestCount: 25,
      taxaCasaCents: 10000,
      saidasPagamentosCents: 5000,
      saidasDetalhadas: [{ label: 'Gelo Festa', amountCents: 5000, isSangria: false }],
      pendingDebtors: [{ debtor: 'JOAO SILVA (', amountCents: 8000 }]
    }
  };
  const summaryTxtFile = {
    fileType: 'fechamento_resumo_txt',
    status: 'ok',
    periodStart: '2026-12-05',
    periodEnd: '2026-12-05',
    summary: {
      consumoInternoCustoCents: 4000,
      consumoInternoCents: 9000,
      pagamentoFornecedoresCents: 5000
    }
  };

  const result = runCashReconciliation({
    parsedFiles: [pdvFile, soldItemsFile, cancelledFile, txtFile, summaryTxtFile],
    formulaConfig: DEFAULT_FORMULA_CONFIG,
    manualInputs: { cashCountedCents: 30000 }
  });

  assert.equal(result.financialMetrics.fiscalCouponsCount, 20);
  assert.equal(result.financialMetrics.fiscalCouponsCents, 150000);
  assert.equal(result.financialMetrics.internalConsumptionCostCents, 4000);
  assert.equal(result.auditInsights.byWaiter[0].serviceFeeCents, 10000);
  assert.equal(result.auditInsights.byWaiter[0].bonusCents, 1200);

  const intel = buildSessionOwnerIntelligence({
    result,
    parsedFiles: [pdvFile, soldItemsFile, cancelledFile, txtFile, summaryTxtFile]
  });

  assert.equal(intel.fiscalHealth.hasFiscalData, true);
  assert.equal(intel.fiscalHealth.couponsCents, 150000);
  assert.equal(intel.menuEngineering.complementsCents, 25000);
  assert.equal(intel.menuEngineering.subGroups[0].name, 'CARNES');
  assert.equal(intel.menuEngineering.subGroups[0].abcClass, 'A');
  assert.equal(intel.hourlyHeatmap.peakHour.hour, 12);
  assert.equal(intel.hourlyHeatmap.lateNightCancelsCount, 1);

  const carlos = intel.fraudRadar.employees.find((e) => e.key === 'CARLOS');
  const ana = intel.fraudRadar.employees.find((e) => e.key === 'ANA');
  assert.ok(carlos && ana);
  assert.ok(carlos.riskScore > ana.riskScore);
  assert.equal(carlos.riskLevel, 'critico');
  assert.equal(ana.riskLevel, 'normal');
  assert.equal(ana.bonusCents, 1200);
  assert.equal(ana.serviceFeeCents, 10000);
  assert.equal(intel.fraudRadar.terminals[0].name, 'CX1');
});

test('aggregateMultiSessionCashBi aggregates period KPIs, weekday heatmap, recurring debtors and acquirer savings accurately', () => {
  const session1 = {
    id: 's1',
    reference_date: '2026-12-04', // sexta
    shift_label: 'Noite',
    status: 'balanced',
    health_score: 100,
    system_total_cents: 200000,
    real_total_cents: 200000,
    diff_cents: 0,
    cash_sangria_cents: 20000,
    reconciled_summary: {
      mirrorRows: [
        { key: 'pix', systemCents: 100000 },
        { key: 'cartao', systemCents: 80000 }
      ],
      cashDrawerSummary: {
        saidasDetalhadas: [{ label: 'Hortifruti Central', amountCents: 8000, isSangria: false }]
      },
      financialMetrics: {
        totalMdrFeeCents: 4000,
        totalNetDigitalCents: 176000,
        cancelledCents: 5000,
        cancelledCount: 1,
        discountsCents: 3000,
        internalConsumptionCents: 6000,
        internalConsumptionCostCents: 2500,
        fiscalCouponsCount: 25,
        fiscalCouponsCents: 180000,
        guestCount: 30,
        pendingDebtors: [{ debtor: 'JOAO SILVA (', amountCents: 7500 }]
      },
      auditInsights: {
        complementsCents: 12000,
        bySubGroup: [{ name: 'BURGERS', qty: 20, totalCents: 120000 }],
        topProducts: [{ name: 'X-TUDO', qty: 20, totalCents: 120000 }],
        byModule: [{ module: 'MESA', itemsCount: 20, totalCents: 120000 }],
        byWaiter: [{ name: 'MARIA', itemsCount: 20, totalCents: 120000, feeRemovalsCount: 0, serviceFeeCents: 12000, bonusCents: 1500 }],
        cancelledDetails: [{ product: 'SUCO', qty: 1, totalCents: 5000, timeStr: '20:10:00', operator: 'MARIA' }],
        discountDetails: [],
        feeRemovals: []
      },
      parsedFilesSnapshot: [
        {
          fileType: 'adquirente_rede',
          status: 'ok',
          rows: [{ source: 'rede', isApproved: true, category: 'cartao', subType: 'credito', bandeira: 'VISA', amountCents: 40000, feeCents: 1600, netCents: 38400, dateStr: '2026-12-04' }]
        },
        {
          fileType: 'adquirente_c6pay',
          status: 'ok',
          rows: [{ source: 'c6pay', isApproved: true, category: 'cartao', subType: 'credito', bandeira: 'VISA', amountCents: 40000, feeCents: 800, netCents: 39200, dateStr: '2026-12-04' }]
        }
      ]
    }
  };

  const session2 = {
    id: 's2',
    reference_date: '2026-12-05', // sabado
    shift_label: 'Noite',
    status: 'balanced',
    health_score: 100,
    system_total_cents: 300000,
    real_total_cents: 300000,
    diff_cents: 0,
    cash_sangria_cents: 30000,
    reconciled_summary: {
      mirrorRows: [
        { key: 'pix', systemCents: 150000 },
        { key: 'cartao', systemCents: 120000 }
      ],
      cashDrawerSummary: {
        saidasDetalhadas: [{ label: 'Hortifruti Central', amountCents: 12000, isSangria: false }]
      },
      financialMetrics: {
        totalMdrFeeCents: 6000,
        totalNetDigitalCents: 264000,
        cancelledCents: 10000,
        cancelledCount: 2,
        discountsCents: 2000,
        internalConsumptionCents: 4000,
        internalConsumptionCostCents: 1500,
        fiscalCouponsCount: 40,
        fiscalCouponsCents: 270000,
        guestCount: 45,
        pendingDebtors: [{ debtor: 'JOAO SILVA', amountCents: 9500 }]
      },
      auditInsights: {
        complementsCents: 18000,
        bySubGroup: [{ name: 'BURGERS', qty: 30, totalCents: 200000 }],
        topProducts: [{ name: 'X-TUDO', qty: 30, totalCents: 200000 }],
        byModule: [{ module: 'DELIVERY', itemsCount: 30, totalCents: 200000 }],
        byWaiter: [{ name: 'MARIA', itemsCount: 30, totalCents: 200000, feeRemovalsCount: 0, serviceFeeCents: 20000, bonusCents: 2500 }],
        cancelledDetails: [{ product: 'COMBO', qty: 2, totalCents: 10000, timeStr: '21:15:00', operator: 'MARIA' }],
        discountDetails: [],
        feeRemovals: []
      },
      parsedFilesSnapshot: [
        {
          fileType: 'adquirente_rede',
          status: 'ok',
          rows: [{ source: 'rede', isApproved: true, category: 'cartao', subType: 'credito', bandeira: 'VISA', amountCents: 60000, feeCents: 2400, netCents: 57600, dateStr: '2026-12-05' }]
        },
        {
          fileType: 'adquirente_c6pay',
          status: 'ok',
          rows: [{ source: 'c6pay', isApproved: true, category: 'cartao', subType: 'credito', bandeira: 'VISA', amountCents: 60000, feeCents: 1200, netCents: 58800, dateStr: '2026-12-05' }]
        }
      ]
    }
  };

  const bi = aggregateMultiSessionCashBi({ sessions: [session1, session2], periodKey: '7d' });

  assert.equal(bi.totals.sessionsCount, 2);
  assert.equal(bi.totals.distinctDaysCount, 2);
  assert.equal(bi.totals.totalSystemCents, 500000);
  assert.equal(bi.totals.totalBonusCents, 4000);
  assert.equal(bi.totals.totalItemServiceFeeCents, 32000);
  assert.equal(bi.totals.avgTicketPerGuestCents, Math.round(500000 / 75));
  assert.equal(bi.fiscalHealth.couponsCount, 65);
  assert.equal(bi.fiscalHealth.couponsCents, 450000);
  assert.equal(bi.recurringDebtors.length, 1);
  assert.equal(bi.recurringDebtors[0].occurrencesCount, 2);
  assert.equal(bi.recurringDebtors[0].totalCents, 17000);
  assert.equal(bi.acquirerSavings.hasMultipleSources, true);
  // Economia do período = (1600-800) + (2400-1200) = 2000; média/dia = 1000; 30d = 30000
  assert.equal(bi.acquirerSavings.periodSavingsCents, 2000);
  assert.equal(bi.acquirerSavings.projectedMonthlySavingsCents, 30000);
  assert.equal(bi.outflows.topOutflows[0].totalCents, 20000);
  assert.equal(bi.heatmap.weekdays[5].sessionsCount, 1); // sexta
  assert.equal(bi.heatmap.weekdays[6].sessionsCount, 1); // sabado

  const onlyFirst = filterBiSessionsByPeriod(
    [{ reference_date: '2026-10-01' }, { reference_date: '2026-12-05' }],
    '7d'
  );
  assert.equal(onlyFirst.filtered.length, 1);
});

test('Frente 1B: BI contabiliza sessões reutilizadas de mesma mesa (>20m), preserva splits (<20m) e separa GastroFood/Delivery/Taxa', () => {
  const pdvFile = {
    fileType: 'pdv_vendas',
    status: 'ok',
    periodStart: '2026-11-28',
    periodEnd: '2026-11-28',
    rows: [
      // Mesa 001 turno almoço no TOTEM
      { rowIndex: 1, numero: '001', modulo: 'MESA', origem: 'MESA', amountCents: 4600, formaPagto: 'CARTÃO', administradora: 'CREDITO', category: 'cartao', subType: 'credito', dateStr: '2026-11-28', timeStr: '11:50:19', secondsOfDay: 11 * 3600 + 50 * 60 + 19, operador: 'TOTEM AUTOATENDIMENTO', nomeMaquina: 'DESKTOP-S7VUVBE', turno: '1' },
      // Mesa 001 novo grupo no almoço com split de 2s no SERVIDOR
      { rowIndex: 2, numero: '001', modulo: 'MESA', origem: 'MESA', amountCents: 6700, formaPagto: 'CARTÃO', administradora: 'PIX', category: 'pix', subType: 'pix', dateStr: '2026-11-28', timeStr: '12:46:37', secondsOfDay: 12 * 3600 + 46 * 60 + 37, operador: 'Julinha Gerente', nomeMaquina: 'SERVIDOR', turno: '1' },
      { rowIndex: 3, numero: '001', modulo: 'MESA', origem: 'MESA', amountCents: 6700, formaPagto: 'CARTÃO', administradora: 'PIX', category: 'pix', subType: 'pix', dateStr: '2026-11-28', timeStr: '12:46:39', secondsOfDay: 12 * 3600 + 46 * 60 + 39, operador: 'Julinha Gerente', nomeMaquina: 'SERVIDOR', turno: '1' },
      // Mesa 001 turno noite na POS-REDE (operador vazio!)
      { rowIndex: 4, numero: '001', modulo: 'MESA', origem: 'MESA', amountCents: 15180, formaPagto: 'CARTÃO', administradora: 'PIX', category: 'pix', subType: 'pix', dateStr: '2026-11-28', timeStr: '22:52:16', secondsOfDay: 22 * 3600 + 52 * 60 + 16, operador: '', nomeMaquina: 'POS-REDE - qti - N960K/N960K', turno: '1' },
      // Mesa 002 almoço na POS-REDE e noite na POS-REDE
      { rowIndex: 5, numero: '002', modulo: 'MESA', origem: 'MESA', amountCents: 10800, formaPagto: 'CARTÃO', administradora: 'DEBITO', category: 'cartao', subType: 'debito', dateStr: '2026-11-28', timeStr: '13:17:17', secondsOfDay: 13 * 3600 + 17 * 60 + 17, operador: '', nomeMaquina: 'POS-REDE - qti - N960K/N960K', turno: '1' },
      { rowIndex: 6, numero: '002', modulo: 'MESA', origem: 'MESA', amountCents: 15510, formaPagto: 'CARTÃO', administradora: 'DEBITO', category: 'cartao', subType: 'debito', dateStr: '2026-11-28', timeStr: '22:51:12', secondsOfDay: 22 * 3600 + 51 * 60 + 12, operador: '', nomeMaquina: 'POS-REDE - qti - N960K/N960K', turno: '1' }
    ]
  };
  const soldItemsFile = {
    fileType: 'pdv_itens_vendidos',
    status: 'ok',
    periodStart: '2026-11-28',
    periodEnd: '2026-11-28',
    rows: [
      { code: '1', product: 'FEIJOADA', qty: 1, totalCents: 7800, serviceFeeCents: 1380, bonusCents: 0, orderNumber: '001', module: 'MESA', origin: 'MESA', timeStr: '12:40:00', secondsOfDay: 12 * 3600 + 2400, waiter: 'KARINA JESSICA', subGroup: 'ALMOCO', isAggregateRow: false },
      { code: '2', product: 'COCA', qty: 1, totalCents: 1500, serviceFeeCents: 1380, bonusCents: 0, orderNumber: '001', module: 'MESA', origin: 'MESA', timeStr: '12:41:00', secondsOfDay: 12 * 3600 + 2460, waiter: 'KARINA JESSICA', subGroup: 'REFRIGERANTES', isAggregateRow: false },
      { code: '3', product: 'BURGER', qty: 1, totalCents: 5000, serviceFeeCents: 700, bonusCents: 0, orderNumber: '10', module: 'DELIVERY', origin: 'GastroFood', timeStr: '20:10:00', secondsOfDay: 20 * 3600 + 600, waiter: 'PEDIDO DELIVERY', subGroup: 'LANCHES', isAggregateRow: false },
      { code: '4', product: 'FRITA', qty: 1, totalCents: 1700, serviceFeeCents: 700, bonusCents: 0, orderNumber: '10', module: 'DELIVERY', origin: 'GastroFood', timeStr: '20:10:00', secondsOfDay: 20 * 3600 + 600, waiter: 'PEDIDO DELIVERY', subGroup: 'PORCOES', isAggregateRow: false }
    ]
  };

  const result = runCashReconciliation({ parsedFiles: [pdvFile, soldItemsFile], formulaConfig: DEFAULT_FORMULA_CONFIG });
  const intel = buildSessionOwnerIntelligence({ result, parsedFiles: [pdvFile, soldItemsFile] });

  const posRede = intel.fraudRadar.terminals.find((t) => t.name.includes('POS-REDE'));
  assert.ok(posRede);
  assert.equal(posRede.ordersCount, 3, 'POS-REDE deve contar os 3 atendimentos distintos mesmo repetindo Mesas 001/002');
  const mesaChannel = intel.menuEngineering.channels.find((c) => c.module === 'MESA');
  assert.equal(mesaChannel.ordersCount, 5, 'Mesa 001 (3 rodadas distintas, sendo 1 split em 2s) + Mesa 002 (2 rodadas) = 5 sessões');
  const delWaiter = intel.fraudRadar.employees.find((e) => e.name === 'PEDIDO DELIVERY');
  assert.equal(delWaiter.serviceFeeCents, 0, 'Delivery não deve atribuir Taxa de Entrega como 10% do garçom');
  const karina = intel.fraudRadar.employees.find((e) => e.key === 'KARINA JESSICA');
  assert.equal(karina.serviceFeeCents, 1380, 'Mesa 001 deve contar R$ 13,80 apenas 1 vez, sem multiplicar por item');
});

test('Frente 2: BI não penaliza equipe por isenção 10% de consumo interno/pendente nem por AVISO R$ 0,00, e não duplica desconto 10% na Cascata', () => {
  const pdvFile = {
    fileType: 'pdv_vendas',
    status: 'ok',
    periodStart: '2026-11-28',
    periodEnd: '2026-11-28',
    rows: [
      { rowIndex: 1, numero: '090', modulo: 'MESA', origem: 'MESA', amountCents: 6000, receivedCents: 6000, changeCents: 0, formaPagto: 'CONSUMO INTERNO', category: 'consumo_interno', subType: 'consumo_interno', dateStr: '2026-11-28', timeStr: '12:15:00', secondsOfDay: 12 * 3600 + 900, operador: 'JULINHA', nomeMaquina: 'SERVIDOR', turno: '1' },
      { rowIndex: 2, numero: '2', modulo: 'DELIVERY', origem: 'DataDivas', amountCents: 0, receivedCents: 0, changeCents: 0, formaPagto: 'DINHEIRO', category: 'dinheiro', subType: 'dinheiro', dateStr: '2026-11-28', timeStr: '19:01:00', secondsOfDay: 19 * 3600 + 60, operador: 'JULINHA', nomeMaquina: 'SERVIDOR', turno: '1' },
      { rowIndex: 3, numero: '005', modulo: 'MESA', origem: 'MESA', amountCents: 50000, receivedCents: 50000, changeCents: 0, formaPagto: 'PIX', category: 'pix', subType: 'pix', dateStr: '2026-11-28', timeStr: '20:00:00', secondsOfDay: 20 * 3600, operador: 'JULINHA', nomeMaquina: 'SERVIDOR', turno: '1' }
    ]
  };
  const soldItemsFile = {
    fileType: 'pdv_itens_vendidos',
    status: 'ok',
    periodStart: '2026-11-28',
    periodEnd: '2026-11-28',
    rows: [
      { code: '1', product: 'OMELETE - FUNCIONARIO', qty: 4, totalCents: 6000, serviceFeeCents: 0, discountCents: 0, bonusCents: 0, orderNumber: '090', module: 'MESA', origin: 'MESA', timeStr: '12:00:00', secondsOfDay: 12 * 3600, waiter: 'KARINA JESSICA', operator: 'JULINHA', feeRemovalReason: 'ATRASO NOS PRATOS', feeRemovalOperator: 'JULINHA', subGroup: 'ALMOCO', isAggregateRow: false },
      { code: '2', product: 'AVISO', qty: 2, totalCents: 0, serviceFeeCents: 0, discountCents: 0, bonusCents: 0, orderNumber: '2', module: 'DELIVERY', origin: 'DataDivas', timeStr: '19:00:00', secondsOfDay: 19 * 3600, waiter: 'PEDIDO DELIVERY', operator: 'JULINHA', subGroup: 'DIVERSOS', isAggregateRow: false },
      { code: '3', product: 'PARMEGIANA', qty: 5, totalCents: 45450, serviceFeeCents: 4550, discountCents: 0, bonusCents: 0, orderNumber: '005', module: 'MESA', origin: 'MESA', timeStr: '19:45:00', secondsOfDay: 19 * 3600 + 2700, waiter: 'KARINA JESSICA', operator: 'JULINHA', subGroup: 'ALMOCO', isAggregateRow: false }
    ]
  };
  const discountsFile = { fileType: 'pdv_descontos', status: 'ok', rows: [] };
  const txtFile = {
    fileType: 'fechamento_txt',
    status: 'ok',
    periodStart: '2026-11-28',
    periodEnd: '2026-11-28',
    summary: { descontoCents: 600, consumoInternoCents: 6000, guestCount: 5, taxaCasaCents: 4550 }
  };
  const summaryTxtFile = {
    fileType: 'fechamento_resumo_txt',
    status: 'ok',
    periodStart: '2026-11-28',
    periodEnd: '2026-11-28',
    summary: {
      desconto10Cents: 600,
      consumoInternoCents: 6000,
      consumoInternoCustoCents: 3000,
      caixaDescontos: [{ pedido: '278260', mod: 'M090', hora: '12:15:00', discountCents: 600 }]
    }
  };

  const result = runCashReconciliation({
    parsedFiles: [pdvFile, soldItemsFile, discountsFile, txtFile, summaryTxtFile],
    formulaConfig: DEFAULT_FORMULA_CONFIG
  });
  const intel = buildSessionOwnerIntelligence({
    result,
    parsedFiles: [pdvFile, soldItemsFile, discountsFile, txtFile, summaryTxtFile]
  });

  assert.equal(intel.cashWaterfall.discountsRepresentFeeRemovalsOnly, true);
  assert.equal(intel.cashWaterfall.phantomDiscountCents, 600);
  assert.equal(intel.cashWaterfall.discountsCents, 0);

  const karina = intel.fraudRadar.employees.find((e) => e.key === 'KARINA JESSICA');
  const julinha = intel.fraudRadar.employees.find((e) => e.key === 'JULINHA');
  assert.equal(karina.feeRemovalsInternalCount, 1);
  assert.equal(karina.feeRemovalsCustomerCount, 0);
  assert.equal(karina.riskLevel, 'normal');
  assert.equal(julinha.zeroReceiptsCount, 0, 'AVISO R$ 0,00 não deve punir operadora no radar');
  assert.equal(julinha.feeRemovalsInternalCount, 1);
  assert.equal(julinha.riskScore, 0);
});

test('Frente 3A: gera comboIntelligence, realChannels (GastroFood/Delivery/Totem/PagtoNP), terminais ricos com paymentMix e staffAccountLedger na sessão e no período', () => {
  const pdvFile = {
    fileType: 'pdv_vendas',
    status: 'ok',
    periodStart: '2026-11-28',
    periodEnd: '2026-11-28',
    rows: [
      { rowIndex: 1, numero: '001', modulo: 'MESA', origem: 'MESA', amountCents: 12000, formaPagto: 'CARTÃO', administradora: 'CREDITO', category: 'cartao', subType: 'credito', dateStr: '2026-11-28', timeStr: '12:10:00', secondsOfDay: 12 * 3600 + 600, operador: 'TOTEM AUTOATENDIMENTO', nomeMaquina: 'DESKTOP-S7VUVBE', turno: '1' },
      { rowIndex: 2, numero: '002', modulo: 'MESA', origem: 'MESA', amountCents: 10800, formaPagto: 'CARTÃO', administradora: 'DEBITO', category: 'cartao', subType: 'debito', dateStr: '2026-11-28', timeStr: '13:17:00', secondsOfDay: 13 * 3600 + 1020, operador: '', nomeMaquina: 'POS-REDE - qti - N960K/N960K', turno: '1' },
      { rowIndex: 3, numero: '10', modulo: 'DELIVERY', origem: 'GastroFood', amountCents: 8000, formaPagto: 'PAGO ONLINE', administradora: 'PIX', category: 'pix', subType: 'pix', dateStr: '2026-11-28', timeStr: '20:00:00', secondsOfDay: 20 * 3600, operador: 'JULINHA', nomeMaquina: 'SERVIDOR', turno: '1' },
      { rowIndex: 4, numero: '11', modulo: 'DELIVERY', origem: 'DataDivas', amountCents: 5000, formaPagto: 'PIX', administradora: 'PIX', category: 'pix', subType: 'pix', dateStr: '2026-11-28', timeStr: '20:30:00', secondsOfDay: 20 * 3600 + 1800, operador: 'JULINHA', nomeMaquina: 'SERVIDOR', turno: '1' },
      { rowIndex: 5, numero: '90', modulo: 'PAGTO NP', origem: 'PAGTO NP', amountCents: 1300, formaPagto: 'PIX', administradora: 'PIX', category: 'pix', subType: 'pix', dateStr: '2026-11-28', timeStr: '21:00:00', secondsOfDay: 21 * 3600, operador: 'JULINHA', nomeMaquina: 'SERVIDOR', turno: '1' }
    ]
  };
  const soldItemsFile = {
    fileType: 'pdv_itens_vendidos',
    status: 'ok',
    periodStart: '2026-11-28',
    periodEnd: '2026-11-28',
    rows: [
      { code: '1', product: 'COMBO|(1,000)PLUS CHURRASCO|(1,000)BATATA FRITA FINA|(1,000)FANTA UVA|(1,000)MAIONESE VERDE|(1,000)AO PONTO', qty: 2, totalCents: 12000, group: 'DIVERSOS', subGroup: 'LANCHES', orderNumber: '001', module: 'MESA', origin: 'MESA', timeStr: '12:00:00', secondsOfDay: 12 * 3600, waiter: 'KARINA', isAggregateRow: false },
      { code: '2', product: 'COMBO|(1,000)PLUS BACON|(1,000)BATATA FRITA FINA|(1,000)COCA LATA 350|(1,000)MOLHO BARBECUE|(1,000)BEM PASSADO', qty: 1, totalCents: 6000, group: 'DIVERSOS', subGroup: 'LANCHES', orderNumber: '10', module: 'DELIVERY', origin: 'GastroFood', timeStr: '19:50:00', secondsOfDay: 19 * 3600 + 3000, waiter: 'PEDIDO DELIVERY', isAggregateRow: false },
      { code: '3', product: 'FEIJOADA', qty: 1, totalCents: 4800, group: 'DIVERSOS', subGroup: 'ALMOCO', orderNumber: '002', module: 'MESA', origin: 'MESA', timeStr: '13:00:00', secondsOfDay: 13 * 3600, waiter: 'KARINA', isAggregateRow: false },
      { code: '4', product: 'COCA COLA', qty: 1, totalCents: 900, group: 'DIVERSOS', subGroup: 'REFRIGERANTES', orderNumber: '11', module: 'DELIVERY', origin: 'DataDivas', timeStr: '20:20:00', secondsOfDay: 20 * 3600 + 1200, waiter: 'PEDIDO DELIVERY', isAggregateRow: false }
    ]
  };
  const txtFile = {
    fileType: 'fechamento_txt',
    status: 'ok',
    periodStart: '2026-11-28',
    periodEnd: '2026-11-28',
    summary: {
      consumoInternoCents: 7500,
      saidasPagamentosCents: 2000,
      saidasDetalhadas: [{ label: '** VALE FUNC. - ISAAC', amountCents: 2000, isSangria: false }],
      pendingDebtors: [
        { debtor: 'DAVID BURGUERPLUS', amountCents: 15300 },
        { debtor: 'CLIENTE EXTERNO', amountCents: 5000 }
      ],
      receivedPendingPayments: [
        { debtor: 'LEONARDO BURGUER', method: 'CARTÃO', amountCents: 1300 }
      ],
      receivedPendingTotalCents: 1300
    }
  };
  const summaryTxtFile = {
    fileType: 'fechamento_resumo_txt',
    status: 'ok',
    periodStart: '2026-11-28',
    periodEnd: '2026-11-28',
    summary: { consumoInternoCents: 7500, consumoInternoCustoCents: 3750 }
  };

  const result = runCashReconciliation({
    parsedFiles: [pdvFile, soldItemsFile, txtFile, summaryTxtFile],
    formulaConfig: DEFAULT_FORMULA_CONFIG
  });
  const intel = buildSessionOwnerIntelligence({
    result,
    parsedFiles: [pdvFile, soldItemsFile, txtFile, summaryTxtFile]
  });

  // 1. Combo Intelligence
  assert.ok(intel.menuEngineering.comboIntelligence);
  assert.equal(intel.menuEngineering.comboIntelligence.totalCombosQty, 3);
  assert.equal(intel.menuEngineering.comboIntelligence.hasGenericGroupWarning, true);
  assert.equal(intel.menuEngineering.comboIntelligence.burgers[0].name, 'PLUS CHURRASCO');
  assert.equal(intel.menuEngineering.comboIntelligence.sides[0].qty, 3);
  assert.equal(intel.menuEngineering.comboIntelligence.drinks.length, 2);
  assert.equal(intel.menuEngineering.comboIntelligence.sauces.length, 2);
  assert.equal(intel.menuEngineering.comboIntelligence.doneness.length, 2);

  // 2. Real Channels & Rich Terminals
  const realChannels = intel.menuEngineering.realChannels;
  assert.ok(Array.isArray(realChannels));
  assert.ok(realChannels.find((c) => c.channel === 'GASTROFOOD' && c.totalCents === 8000));
  assert.ok(realChannels.find((c) => c.channel === 'DELIVERY_PROPRIO' && c.totalCents === 5000));
  assert.ok(realChannels.find((c) => c.channel === 'TOTEM' && c.totalCents === 12000));
  assert.ok(realChannels.find((c) => c.channel === 'PAGTO_NP' && c.totalCents === 1300));
  assert.ok(intel.menuEngineering.selfServiceSharePct > 30);

  const posRede = intel.fraudRadar.terminals.find((t) => t.name.includes('POS-REDE'));
  assert.equal(posRede.deviceRole, 'POS Mobile / Rede');
  assert.equal(posRede.blankOperatorCount, 1);
  assert.equal(posRede.blankOperatorCents, 10800);
  assert.equal(posRede.paymentMix.debitoCents, 10800);

  // 3. Staff Account Ledger
  assert.ok(intel.staffAccountLedger);
  assert.equal(intel.staffAccountLedger.totalPendingCents, 20300);
  assert.equal(intel.staffAccountLedger.staffPendingCents, 15300);
  assert.equal(intel.staffAccountLedger.receivedPendingTotalCents, 1300);
  assert.equal(intel.staffAccountLedger.staffValesCents, 2000);
  assert.equal(intel.staffAccountLedger.internalConsumptionCostCents, 3750);

  // 4. Multi-session Aggregation
  const bi = aggregateMultiSessionCashBi({
    sessions: [
      {
        id: 's1',
        reference_date: '2026-11-28',
        shift_label: 'Dia',
        status: 'balanced',
        system_total_cents: 37100,
        real_total_cents: 37100,
        diff_cents: 0,
        reconciled_summary: { ...result, parsedFilesSnapshot: [pdvFile, soldItemsFile, txtFile, summaryTxtFile] }
      }
    ],
    periodKey: '30d'
  });
  assert.equal(bi.menuEngineering.comboIntelligence.totalCombosQty, 3);
  assert.ok(bi.menuEngineering.realChannels.find((c) => c.channel === 'GASTROFOOD'));
  assert.equal(bi.staffAccountLedger.totalPendingCents, 20300);
  assert.equal(bi.fraudRadar.terminals.find((t) => t.name.includes('POS-REDE')).blankOperatorCount, 1);

  // 5. Saída / Vale marcado como ignorado (erro operacional) zera saída no BI e não cobra na Conta da Equipe
  const ignoredOutflowBi = categorizeDrawerOutflows(
    [
      {
        label: 'VALE FUNC. - DAVID',
        amountCents: 2000,
        effectiveAmountCents: 0,
        reversedCents: 2000,
        isSangria: false,
        kind: 'pagamento_vale'
      }
    ],
    2000
  );
  assert.equal(ignoredOutflowBi.totalOperationalOutflowsCents, 0);
  assert.equal(ignoredOutflowBi.topOutflows.length, 0);
});
