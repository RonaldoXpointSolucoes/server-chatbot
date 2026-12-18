import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runCashReconciliation } from './cashReconciliationEngine.mjs';
import { classifyDayPeriodBySeconds } from './cashOperationItemsHelper.mjs';
import {
  DAY_PERIODS_META,
  buildSectorAndPeriodAnalytics,
  resolveCanonicalSectorInfo
} from './cashSectorPeriodMapHelper.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

test('resolveCanonicalSectorInfo classifica fielmente os 3 grandes setores (Mesa, Delivery, Balcão) preservando sub-canal Totem e Apps', () => {
  const mesaTotem = resolveCanonicalSectorInfo({
    modulo: 'MESA',
    origem: 'MESA',
    operador: 'TOTEM AUTOATENDIMENTO',
    terminalName: 'DESKTOP-S7VUVBE'
  });
  assert.equal(mesaTotem.sectorKey, 'MESA');
  assert.equal(mesaTotem.isSelfService, true);
  assert.match(mesaTotem.subChannelLabel, /Autoatendimento|Totem/i);

  const delivGastro = resolveCanonicalSectorInfo({
    modulo: 'DELIVERY',
    origem: 'GastroFood',
    operador: 'Julinha Gerente',
    terminalName: 'SERVIDOR'
  });
  assert.equal(delivGastro.sectorKey, 'DELIVERY');
  assert.equal(delivGastro.subChannelLabel, 'GastroFood');

  const balcao = resolveCanonicalSectorInfo({
    modulo: 'BALCAO',
    origem: 'BALCÃO',
    operador: 'TOTEM AUTOATENDIMENTO',
    terminalName: 'DESKTOP-S7VUVBE'
  });
  assert.equal(balcao.sectorKey, 'BALCAO');
});

test('buildSectorAndPeriodAnalytics separa Café (07-11h), Almoço (11-17h) e Jantar (17-23h) e cruza com Mesa, Delivery e Balcão', () => {
  const pdvFile = {
    fileName: 'vendas_do_dia.xlsx',
    fileType: 'pdv_vendas',
    status: 'ok',
    periodStart: '2026-12-11',
    periodEnd: '2026-12-11',
    rows: [
      // Café da Manhã (07:00 - 11:00)
      { rowIndex: 1, numero: '016', modulo: 'MESA', origem: 'MESA', amountCents: 2100, receivedCents: 2100, formaPagto: 'CARTÃO', administradora: 'DEBITO', category: 'cartao', subType: 'debito', dateStr: '2026-12-11', timeStr: '08:15:00', secondsOfDay: 8 * 3600 + 900, operador: 'Julinha Gerente', nomeMaquina: 'SERVIDOR' },
      { rowIndex: 2, numero: '101', modulo: 'BALCAO', origem: 'BALCÃO', amountCents: 1400, receivedCents: 1400, formaPagto: 'DINHEIRO', administradora: 'DINHEIRO', category: 'dinheiro', subType: 'dinheiro', dateStr: '2026-12-11', timeStr: '09:40:00', secondsOfDay: 9 * 3600 + 2400, operador: 'TOTEM AUTOATENDIMENTO', nomeMaquina: 'DESKTOP-S7VUVBE' },
      // Almoço (11:00 - 17:00)
      { rowIndex: 3, numero: '005', modulo: 'MESA', origem: 'MESA', amountCents: 10500, receivedCents: 10500, formaPagto: 'CARTÃO', administradora: 'PIX', category: 'pix', subType: 'pix_pdv', dateStr: '2026-12-11', timeStr: '12:45:00', secondsOfDay: 12 * 3600 + 2700, operador: 'Julinha Gerente', nomeMaquina: 'SERVIDOR' },
      { rowIndex: 4, numero: '1', modulo: 'DELIVERY', origem: 'GastroFood', amountCents: 6800, receivedCents: 6800, formaPagto: 'CARTÃO', administradora: 'PAGO ONLINE PIX', category: 'pix', subType: 'pago_online_pix', dateStr: '2026-12-11', timeStr: '13:20:00', secondsOfDay: 13 * 3600 + 1200, operador: 'Julinha Gerente', nomeMaquina: 'SERVIDOR' },
      // Jantar (17:00 - 23:00)
      { rowIndex: 5, numero: '2', modulo: 'DELIVERY', origem: 'ChatBot-CRM', amountCents: 9200, receivedCents: 9200, formaPagto: 'CARTÃO', administradora: 'PIX', category: 'pix', subType: 'pix_pdv', dateStr: '2026-12-11', timeStr: '19:30:00', secondsOfDay: 19 * 3600 + 1800, operador: 'Julinha Gerente', nomeMaquina: 'SERVIDOR' },
      { rowIndex: 6, numero: '005', modulo: 'MESA', origem: 'MESA', amountCents: 15000, receivedCents: 15000, formaPagto: 'CARTÃO', administradora: 'CREDITO', category: 'cartao', subType: 'credito', dateStr: '2026-12-11', timeStr: '21:10:00', secondsOfDay: 21 * 3600 + 600, operador: 'Julinha Gerente', nomeMaquina: 'SERVIDOR' }
    ]
  };

  const soldFile = {
    fileName: 'produtos_vendidos.xlsx',
    fileType: 'pdv_itens_vendidos',
    status: 'ok',
    periodStart: '2026-12-11',
    periodEnd: '2026-12-11',
    rows: [
      { code: '000179', product: 'MISTO QUENTE', qty: 1, unitCents: 1300, totalCents: 1300, group: 'DIVERSOS', subGroup: 'PAES', orderNumber: '016', module: 'MESA', origin: 'MESA', dateStr: '2026-12-11', timeStr: '08:04:34', secondsOfDay: 8 * 3600 + 274, waiter: 'RONALDO', operator: 'PEDIDO WEB' },
      { code: '000180', product: 'CAFE COM LEITE', qty: 1, unitCents: 800, totalCents: 800, group: 'DIVERSOS', subGroup: 'CAFE', orderNumber: '016', module: 'MESA', origin: 'MESA', dateStr: '2026-12-11', timeStr: '08:05:10', secondsOfDay: 8 * 3600 + 310, waiter: 'RONALDO', operator: 'PEDIDO WEB' },
      { code: '000181', product: 'PAO NA CHAPA', qty: 2, unitCents: 700, totalCents: 1400, group: 'DIVERSOS', subGroup: 'PAES', orderNumber: '101', module: 'BALCAO', origin: 'BALCÃO', dateStr: '2026-12-11', timeStr: '09:38:00', secondsOfDay: 9 * 3600 + 2280, waiter: '', operator: 'TOTEM AUTOATENDIMENTO' },
      { code: '001573', product: 'FEIJOADA MEDIA 2P', qty: 1, unitCents: 9900, totalCents: 9900, group: 'DIVERSOS', subGroup: 'ALMOCO', orderNumber: '005', module: 'MESA', origin: 'MESA', dateStr: '2026-12-11', timeStr: '12:15:00', secondsOfDay: 12 * 3600 + 900, waiter: 'KARINA JESSICA', operator: 'PEDIDO WEB' },
      { code: '001660', product: 'ADICIONAL GUARNICAO', qty: 1, unitCents: 600, totalCents: 600, group: 'DIVERSOS', subGroup: 'ALMOCO A PARTE', orderNumber: '005', module: 'MESA', origin: 'MESA', dateStr: '2026-12-11', timeStr: '12:16:00', secondsOfDay: 12 * 3600 + 960, waiter: 'KARINA JESSICA', operator: 'PEDIDO WEB' },
      { code: '001100', product: 'MARMITEX PARMEGIANA', qty: 1, unitCents: 6000, totalCents: 6000, serviceFeeCents: 800, group: 'DIVERSOS', subGroup: 'ALMOCO', orderNumber: '1', module: 'DELIVERY', origin: 'GastroFood', dateStr: '2026-12-11', timeStr: '13:05:00', secondsOfDay: 13 * 3600 + 300, waiter: 'PEDIDO DELIVERY', operator: 'Julinha Gerente' },
      { code: '001660', product: 'ADICIONAL GUARNICAO', qty: 1, unitCents: 0, totalCents: 0, group: 'DIVERSOS', subGroup: 'ALMOCO A PARTE', orderNumber: '005', module: 'MESA', origin: 'MESA', dateStr: '2026-12-11', timeStr: '15:03:40', secondsOfDay: 15 * 3600 + 220, waiter: 'KARINA JESSICA', operator: 'PEDIDO WEB' },
      { code: '001801', product: 'COMBO|(1,000)PLUS BACON|(1,000)BATATA', qty: 2, unitCents: 4600, totalCents: 9200, group: 'DIVERSOS', subGroup: 'LANCHES', orderNumber: '2', module: 'DELIVERY', origin: 'ChatBot-CRM', dateStr: '2026-12-11', timeStr: '19:15:00', secondsOfDay: 19 * 3600 + 900, waiter: 'PEDIDO DELIVERY', operator: 'Julinha Gerente' },
      { code: '001280', product: 'PORCAO CONTRA FILE', qty: 2, unitCents: 7500, totalCents: 15000, group: 'DIVERSOS', subGroup: 'PORCOES', orderNumber: '005', module: 'MESA', origin: 'MESA', dateStr: '2026-12-11', timeStr: '20:30:00', secondsOfDay: 20 * 3600 + 1800, waiter: 'TIAGO BURGUER', operator: 'PEDIDO WEB' }
    ]
  };

  const cancFile = {
    fileName: 'produtos_cancelados.xlsx',
    fileType: 'pdv_cancelamentos',
    status: 'ok',
    periodStart: '2026-12-11',
    periodEnd: '2026-12-11',
    rows: [
      { code: '001280', product: 'PORCAO CONTRA FILE ACEBOLADO', qty: 1, unitCents: 6500, totalCents: 6500, group: 'DIVERSOS', subGroup: 'PORCOES', orderNumber: '005', dateStr: '2026-12-11', timeStr: '20:37:52', secondsOfDay: 20 * 3600 + 37 * 60 + 52, waiter: 'karina', operator: '', machineName: 'SERVIDOR', turn: '1', reason: '', reasonDetails: 'EXCLUIDO PELO APP GARÇOM. MOTIVO: Acabou' }
    ]
  };

  const result = runCashReconciliation({ parsedFiles: [pdvFile, soldFile, cancFile] });

  // 1. Dia completo, todos os setores
  const full = buildSectorAndPeriodAnalytics({ result, parsedFiles: [pdvFile, soldFile, cancFile] });
  const secMesa = full.sectors.find((s) => s.key === 'MESA');
  const secDeliv = full.sectors.find((s) => s.key === 'DELIVERY');
  const secBalc = full.sectors.find((s) => s.key === 'BALCAO');

  assert.equal(secMesa.totalCents, 2100 + 10500 + 15000);
  assert.equal(secMesa.ordersCount, 3);
  assert.equal(secDeliv.totalCents, 6800 + 9200);
  assert.equal(secDeliv.ordersCount, 2);
  assert.equal(secDeliv.subChannels.length, 2); // GastroFood + ChatBot-CRM
  assert.equal(secBalc.totalCents, 1400);
  assert.equal(secBalc.ordersCount, 1);

  const perCafe = full.periods.find((p) => p.key === 'CAFE');
  const perAlmoco = full.periods.find((p) => p.key === 'ALMOCO');
  const perJantar = full.periods.find((p) => p.key === 'JANTAR');

  assert.equal(perCafe.totalCents, 3500);
  assert.equal(perCafe.ordersCount, 2);
  assert.equal(perAlmoco.totalCents, 17300);
  assert.equal(perAlmoco.ordersCount, 2);
  assert.equal(perJantar.totalCents, 24200);
  assert.equal(perJantar.ordersCount, 2);

  // 2. Drill-down: Café da Manhã (07:00 - 11:00) mostra Misto Quente, Café c/ Leite e Pão na Chapa
  const cafeSlice = buildSectorAndPeriodAnalytics({
    result,
    parsedFiles: [pdvFile, soldFile, cancFile],
    activeSector: 'ALL',
    activePeriod: 'CAFE'
  });
  assert.equal(cafeSlice.activeSlice.ordersCount, 2);
  assert.equal(cafeSlice.activeSlice.totalCents, 3500);
  assert.ok(cafeSlice.activeSlice.topProducts.some((p) => p.name === 'PAO NA CHAPA' && p.totalCents === 1400));
  assert.ok(cafeSlice.activeSlice.topProducts.some((p) => p.name === 'MISTO QUENTE' && p.totalCents === 1300));

  // 3. Drill-down: Almoço + Mesa captura o item zerado ADICIONAL GUARNICAO R$ 0,00 (habitual R$ 6,00)
  const almocoMesa = buildSectorAndPeriodAnalytics({
    result,
    parsedFiles: [pdvFile, soldFile, cancFile],
    activeSector: 'MESA',
    activePeriod: 'ALMOCO'
  });
  assert.equal(almocoMesa.activeSlice.ordersCount, 1);
  assert.equal(almocoMesa.activeSlice.zeroPricedItems.length, 1);
  assert.equal(almocoMesa.activeSlice.zeroPricedItems[0].product, 'ADICIONAL GUARNICAO');
  assert.equal(almocoMesa.activeSlice.zeroPricedItems[0].referenceUnitCents, 600);

  // 4. Drill-down: Jantar + Mesa captura o cancelamento de 20:37:52 com quem lançou e quem cancelou
  const jantarMesa = buildSectorAndPeriodAnalytics({
    result,
    parsedFiles: [pdvFile, soldFile, cancFile],
    activeSector: 'MESA',
    activePeriod: 'JANTAR'
  });
  assert.equal(jantarMesa.activeSlice.cancellations.length, 1);
  assert.equal(jantarMesa.activeSlice.cancellations[0].effectiveReason, 'Acabou');
  assert.equal(jantarMesa.activeSlice.cancellations[0].launchedBy, 'karina');
  assert.equal(jantarMesa.activeSlice.cancellations[0].cancelChannel, 'app_garcom');
});

test('unifica todas as vendas até 23:59:59 ao Jantar e classifica 00:00 às 07:00 como Madrugada', () => {
  // Limites exatos em classifyDayPeriodBySeconds
  assert.deepEqual(classifyDayPeriodBySeconds(23 * 3600, '23:00:00'), {
    periodKey: 'JANTAR',
    periodLabel: 'Jantar',
    rangeLabel: '17:00 às 23:59'
  });
  assert.deepEqual(classifyDayPeriodBySeconds(23 * 3600 + 35 * 60, '23:35:00'), {
    periodKey: 'JANTAR',
    periodLabel: 'Jantar',
    rangeLabel: '17:00 às 23:59'
  });
  assert.deepEqual(classifyDayPeriodBySeconds(23 * 3600 + 59 * 60 + 59, '23:59:59'), {
    periodKey: 'JANTAR',
    periodLabel: 'Jantar',
    rangeLabel: '17:00 às 23:59'
  });

  // Madrugada (00:00:00 até 06:59:59 e virada D+1 >= 86400s)
  assert.deepEqual(classifyDayPeriodBySeconds(0, '00:00:00'), {
    periodKey: 'OUTROS',
    periodLabel: 'Madrugada',
    rangeLabel: '00:00 às 07:00'
  });
  assert.deepEqual(classifyDayPeriodBySeconds(2 * 3600 + 15 * 60, '02:15:00'), {
    periodKey: 'OUTROS',
    periodLabel: 'Madrugada',
    rangeLabel: '00:00 às 07:00'
  });
  assert.deepEqual(classifyDayPeriodBySeconds(6 * 3600 + 59 * 60 + 59, '06:59:59'), {
    periodKey: 'OUTROS',
    periodLabel: 'Madrugada',
    rangeLabel: '00:00 às 07:00'
  });
  assert.deepEqual(classifyDayPeriodBySeconds(86400 + 1800, '00:30:00'), {
    periodKey: 'OUTROS',
    periodLabel: 'Madrugada',
    rangeLabel: '00:00 às 07:00'
  });

  // Metadados dos períodos (sem "Fora de Faixa")
  const jantarMeta = DAY_PERIODS_META.find((p) => p.key === 'JANTAR');
  const madrugadaMeta = DAY_PERIODS_META.find((p) => p.key === 'OUTROS');
  assert.equal(jantarMeta.rangeLabel, '17:00 – 23:59');
  assert.equal(madrugadaMeta.label, 'Madrugada');
  assert.equal(madrugadaMeta.rangeLabel, '00:00 – 07:00');
  assert.ok(!DAY_PERIODS_META.some((p) => /fora de faixa/i.test(`${p.label} ${p.shortLabel}`)));

  // Agregação completa em buildSectorAndPeriodAnalytics
  const pdvFile = {
    fileName: 'vendas_noite_madrugada.xlsx',
    fileType: 'pdv_vendas',
    status: 'ok',
    periodStart: '2026-12-17',
    periodEnd: '2026-12-17',
    rows: [
      {
        rowIndex: 1,
        numero: '040',
        modulo: 'MESA',
        origem: 'MESA',
        amountCents: 286149,
        receivedCents: 286149,
        formaPagto: 'CARTÃO',
        administradora: 'CREDITO',
        category: 'cartao',
        subType: 'credito',
        dateStr: '2026-12-17',
        timeStr: '21:45:00',
        secondsOfDay: 21 * 3600 + 45 * 60,
        operador: 'Julinha Gerente',
        nomeMaquina: 'SERVIDOR'
      },
      {
        rowIndex: 2,
        numero: '041',
        modulo: 'MESA',
        origem: 'MESA',
        amountCents: 53443,
        receivedCents: 53443,
        formaPagto: 'CARTÃO',
        administradora: 'PIX',
        category: 'pix',
        subType: 'pix_pdv',
        dateStr: '2026-12-17',
        timeStr: '23:42:10',
        secondsOfDay: 23 * 3600 + 42 * 60 + 10,
        operador: 'Julinha Gerente',
        nomeMaquina: 'SERVIDOR'
      },
      {
        rowIndex: 3,
        numero: '042',
        modulo: 'DELIVERY',
        origem: 'GastroFood',
        amountCents: 8900,
        receivedCents: 8900,
        formaPagto: 'CARTÃO',
        administradora: 'PIX',
        category: 'pix',
        subType: 'pix_pdv',
        dateStr: '2026-12-17',
        timeStr: '01:12:00',
        secondsOfDay: 1 * 3600 + 12 * 60,
        operador: 'Julinha Gerente',
        nomeMaquina: 'SERVIDOR'
      }
    ]
  };

  const result = runCashReconciliation({ parsedFiles: [pdvFile] });
  const analytics = buildSectorAndPeriodAnalytics({ result, parsedFiles: [pdvFile] });
  const perJantar = analytics.periods.find((p) => p.key === 'JANTAR');
  const perMadrugada = analytics.periods.find((p) => p.key === 'OUTROS');

  // Venda das 23:42:10 foi unificada ao Jantar (286149 + 53443 = 339592)
  assert.equal(perJantar.ordersCount, 2);
  assert.equal(perJantar.totalCents, 286149 + 53443);

  // Venda das 01:12:00 aparece em Madrugada
  assert.equal(perMadrugada.label, 'Madrugada');
  assert.equal(perMadrugada.ordersCount, 1);
  assert.equal(perMadrugada.totalCents, 8900);

  // Alias 'MADRUGADA' funciona no drill-down
  const madrugadaSlice = buildSectorAndPeriodAnalytics({
    result,
    parsedFiles: [pdvFile],
    activeSector: 'ALL',
    activePeriod: 'MADRUGADA'
  });
  assert.equal(madrugadaSlice.activeSlice.ordersCount, 1);
  assert.equal(madrugadaSlice.activeSlice.totalCents, 8900);
});

test('CashHealthDashboard conecta todos os 11 cards executivos e de setores/períodos ao modal CashDashboardDrilldownModal sem duplicações', () => {
  const dashboardPath = path.resolve(
    __dirname,
    '../components/cash-reconciliation/CashHealthDashboard.tsx'
  );
  const modalPath = path.resolve(
    __dirname,
    '../components/cash-reconciliation/CashDashboardDrilldownModal.tsx'
  );
  const dashboardSrc = fs.readFileSync(dashboardPath, 'utf8');
  const modalSrc = fs.readFileSync(modalPath, 'utf8');

  assert.ok(modalSrc.includes('createPortal('), 'Modal deve usar createPortal para abrir na viewport');
  assert.ok(dashboardSrc.includes('<CashDashboardDrilldownModal'));
  assert.ok(dashboardSrc.includes("openOwnerDrilldown('fiscal')"));
  assert.ok(dashboardSrc.includes("openOwnerDrilldown('cascata')"));
  assert.ok(dashboardSrc.includes("openOwnerDrilldown('cardapio')"));
  assert.ok(dashboardSrc.includes("openSectorPeriodDrilldown('ALL', per.key)"));
  assert.ok(dashboardSrc.includes("openSectorPeriodDrilldown(sec.key, 'ALL')"));

  // Garante que não restou bloco duplicado nem chamadas diretas sem modal nos 11 cards
  const fiscalOccurrences = dashboardSrc.split('Saúde Fiscal (NFC-e)').length - 1;
  const sectorHeaderOccurrences = dashboardSrc.split('Setores da Operação & Períodos do Dia').length - 1;
  assert.equal(fiscalOccurrences, 1, 'Card Saúde Fiscal não deve estar duplicado');
  assert.equal(sectorHeaderOccurrences, 1, 'Bloco Setores da Operação não deve estar duplicado');
});
