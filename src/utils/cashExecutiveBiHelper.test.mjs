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
