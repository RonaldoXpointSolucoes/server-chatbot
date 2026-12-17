import test from 'node:test';
import assert from 'node:assert/strict';
import { parseUploadedCashFile } from './cashFileParsers.mjs';
import { buildRawReportViewModel, isRawReportRowHighlighted } from './cashRawReportViewerHelper.mjs';

test('parseUploadedCashFile preserva PRODUTOS VENDIDOS, complementos e rawText na fita fechamento_txt e rawText em fechamento_resumo_txt', async () => {
  const movTxt = `INICIO.: 28/11/2026 07:35:13
FIM ...: 28/11/2026 23:03:28
========================================
DADOS DA IMPRESSÃO: 
OPERADOR: JULINHA GERENTE
DATA....: 28/11/2026
HORA....: 23:03:29
=======================================
Mov.Caixa - 28/11/2026 a 28/11/2026
========================================
DINHEIRO..............: 178,00
PIX...................: 641,25
========================================
VENDAS NO GERAL.......: 819,25

PRODUTOS VENDIDOS               
----------------------------------------
DESCRICAO                 QTD.  TOTAL R$
----------------------------------------
A MILANESA FILE D         2,00     68,00
CAIPIRINHA  FEIJO         5,00      0,00
SORVETE COOKS CON         1,00      9,90
COMPLEMENTOS ---------->          280,00
----------------------------------------
                      TOTAL QUANT... 8
                 TOTAL PRECO R$ 357,90
`;

  const parsed = await parseUploadedCashFile({
    fileName: 'mov_fechamento_caixa.txt',
    textContent: movTxt
  });
  assert.equal(parsed.status, 'ok');
  assert.equal(parsed.fileType, 'fechamento_txt');
  assert.equal(parsed.summary.rawText, movTxt.trim());
  assert.equal(Array.isArray(parsed.summary.soldProducts), true);
  assert.equal(parsed.summary.soldProducts.length, 3);
  assert.deepEqual(parsed.summary.soldProducts[0], {
    name: 'A MILANESA FILE D',
    qty: 2,
    totalCents: 6800
  });
  assert.deepEqual(parsed.summary.soldProducts[1], {
    name: 'CAIPIRINHA  FEIJO',
    qty: 5,
    totalCents: 0
  });
  assert.equal(parsed.summary.soldProductsComplementsCents, 28000);
  assert.equal(parsed.summary.soldProductsTotalQty, 8);
  assert.equal(parsed.summary.soldProductsTotalCents, 35790);

  const resumoTxt = `FECHAMENTO DE CAIXA - 28.11.2026
---------------------------------------
OPERADOR: JULINHA GERENTE
TURNO: 001
MAQUINA: SERVIDOR
INICIO DO MOVIMENTO: 07:35:13
DATA: 28/11/2026 - HORA: 23:03:09
---------------------------------------
1. FATURAMENTO........:        4.466,63
2. FATURAMENTO BRUTO..:        4.466,63
3. FATURAMENTO LIQUIDO:        3.953,33
 Saldo final..........:        4.307,60
`;
  const parsedResumo = await parseUploadedCashFile({
    fileName: 'fechamento_cego.txt',
    textContent: resumoTxt
  });
  assert.equal(parsedResumo.status, 'ok');
  assert.equal(parsedResumo.fileType, 'fechamento_resumo_txt');
  assert.equal(parsedResumo.summary.rawText, resumoTxt.trim());
});

test('buildRawReportViewModel preserva 100% dos centavos e registros originais sem mutação para planilhas tabulares, maquininhas e OFX', () => {
  const pdvVendasItem = {
    id: 'f_vendas',
    fileName: 'vendas_do_dia.xlsx',
    fileSizeBytes: 18240,
    parsed: {
      fileName: 'vendas_do_dia.xlsx',
      fileType: 'pdv_vendas',
      status: 'ok',
      periodStart: '2026-12-12',
      periodEnd: '2026-12-12',
      warnings: [],
      rows: [
        {
          rowIndex: 2,
          numero: '95',
          modulo: 'MESA',
          origem: 'MESA 095',
          amountCents: 10800,
          receivedCents: 10800,
          changeCents: 0,
          formaPagto: 'NOTA PENDENTE',
          administradora: '',
          category: 'pendente',
          dateStr: '2026-12-12',
          timeStr: '22:07:11',
          secondsOfDay: 79631,
          operador: 'karina',
          nomeMaquina: 'SERVIDOR',
          turno: '1',
          descontoCasaCents: 0
        },
        {
          rowIndex: 3,
          numero: '101',
          modulo: 'DELIVERY',
          origem: 'GASTROFOOD',
          amountCents: 6590,
          receivedCents: 10000,
          changeCents: 3410,
          formaPagto: 'DINHEIRO',
          administradora: '',
          category: 'dinheiro',
          dateStr: '2026-12-12',
          timeStr: '19:30:00',
          secondsOfDay: 70200,
          operador: 'karina',
          nomeMaquina: 'CAIXA02',
          turno: '1',
          descontoCasaCents: 500
        }
      ],
      summary: { totalRows: 2 }
    }
  };

  const snapshotBefore = JSON.stringify(pdvVendasItem);
  const vmAll = buildRawReportViewModel(pdvVendasItem);
  assert.equal(vmAll.kind, 'tabular');
  assert.equal(vmAll.totalRowsCount, 2);
  assert.equal(vmAll.filteredRowsCount, 2);
  const somaValorKpi = vmAll.kpis.find((k) => k.id === 'total_amount');
  assert.equal(somaValorKpi.amountCents, 17390);
  const somaTrocoKpi = vmAll.kpis.find((k) => k.id === 'total_change');
  assert.equal(somaTrocoKpi.amountCents, 3410);

  // Filtrando por DELIVERY -> soma atualiza sem mutar o objeto original
  const vmDeliv = buildRawReportViewModel(pdvVendasItem, {
    activeFilterValue: 'DELIVERY',
    activeFilterFacet: 'modulo'
  });
  assert.equal(vmDeliv.filteredRowsCount, 1);
  assert.equal(vmDeliv.kpis.find((k) => k.id === 'total_amount').amountCents, 6590);
  assert.equal(JSON.stringify(pdvVendasItem), snapshotBefore, 'Jamais deve mutar o arquivo original');

  // Extrato OFX com lançamentos de 2 datas (12/12 e 13/12) + crédito e débito
  const ofxItem = {
    id: 'f_ofx',
    fileName: 'Extrato_Conta_Corrente_C6Bank_13_12_2026.ofx',
    fileSizeBytes: 8400,
    parsed: {
      fileName: 'Extrato_Conta_Corrente_C6Bank_13_12_2026.ofx',
      fileType: 'extrato_ofx',
      status: 'ok',
      periodStart: '2026-12-12',
      periodEnd: '2026-12-13',
      warnings: [],
      rows: [
        {
          fitid: 'FIT1',
          trnType: 'CREDIT',
          isCredit: true,
          ofxClass: 'pix_cliente',
          memo: 'PIX RECEBIDO JOAO',
          amountCents: 4500,
          dateStr: '2026-12-12',
          timeStr: '20:10:00'
        },
        {
          fitid: 'FIT2',
          trnType: 'DEBIT',
          isCredit: false,
          ofxClass: 'debito_saida',
          memo: 'PAGAMENTO FORNECEDOR',
          amountCents: -15000,
          dateStr: '2026-12-13',
          timeStr: '09:00:00'
        }
      ],
      summary: {
        bankLabel: 'Banco C6',
        bankCode: '336',
        acctLast4: '0726'
      }
    }
  };

  const vmOfx = buildRawReportViewModel(ofxItem);
  assert.equal(vmOfx.kind, 'tabular');
  assert.equal(vmOfx.totalRowsCount, 2);
  assert.equal(vmOfx.kpis.find((k) => k.id === 'credits').amountCents, 4500);
  assert.equal(vmOfx.kpis.find((k) => k.id === 'debits').amountCents, -15000);

  const vmOfxDay12 = buildRawReportViewModel(ofxItem, {
    dateFilter: '2026-12-12'
  });
  assert.equal(vmOfxDay12.filteredRowsCount, 1);
  assert.equal(vmOfxDay12.tableRows[0].cells.find((c) => c.key === 'memo').text, 'PIX RECEBIDO JOAO');
});

test('buildRawReportViewModel organiza seções reais de rel_conferencia, fechamento_resumo_txt e fechamento_txt sem alterar valores', () => {
  const relConfItem = {
    id: 'f_rel',
    fileName: 'planilha_conferencia.xlsx',
    fileSizeBytes: 12000,
    parsed: {
      fileName: 'planilha_conferencia.xlsx',
      fileType: 'rel_conferencia',
      status: 'ok',
      periodStart: '12 Dez',
      periodEnd: '12 Dez',
      warnings: [],
      rows: [],
      summary: {
        headerLabel: '12 Dez',
        cashBlock: {
          fundoManhaCents: 50000,
          vendaDinheiroCents: 95713,
          sangriaManhaCents: 50000,
          saidasPagamentosCents: 0
        },
        systemRows: {
          saldo_dinheiro: 95713,
          cartao: 385010,
          pendentes: 56519,
          pix: 130840,
          total: 668082
        },
        realRows: {
          saldo_dinheiro: 95710,
          cartao: 385010,
          pendentes: 56519,
          pix: 130840,
          total: 668079
        }
      }
    }
  };

  const vmRel = buildRawReportViewModel(relConfItem);
  assert.equal(vmRel.kind, 'structured');
  assert.ok(vmRel.sections.some((s) => s.id === 'rel_cash_block'));
  assert.ok(vmRel.sections.some((s) => s.id === 'rel_comparison'));
  const compSec = vmRel.sections.find((s) => s.id === 'rel_comparison');
  const pendLine = compSec.comparisonRows.find((r) => r.key === 'pendentes');
  assert.equal(pendLine.systemCents, 56519);
  assert.equal(pendLine.realCents, 56519);

  const cegoItem = {
    id: 'f_cego',
    fileName: 'fechamento_cego_T1.txt',
    fileSizeBytes: 3100,
    parsed: {
      fileName: 'fechamento_cego_T1.txt',
      fileType: 'fechamento_resumo_txt',
      status: 'ok',
      periodStart: '2026-12-12',
      periodEnd: '2026-12-12',
      warnings: [],
      rows: [],
      summary: {
        storeName: 'BURGUER PLUS',
        operatorName: 'JULINHA GERENTE',
        turnLabel: '001',
        machineName: 'SERVIDOR',
        startTime: '07:35:13',
        endTime: '23:03:09',
        faturamentoBrutoCents: 632000,
        faturamentoLiquidoCents: 572140,
        saldoFinalCents: 557477,
        controleRows: [
          { method: 'DINHEIRO', sistemaCents: 95713, informadoCents: 95710, diffCents: -3 }
        ],
        caixaDescontos: [
          { pedido: '278260', mod: 'M090', hora: '21:26:06', discountCents: 750 }
        ],
        rawText: 'FECHAMENTO DE CAIXA - 12.12.2026'
      }
    }
  };

  const vmCego = buildRawReportViewModel(cegoItem);
  assert.equal(vmCego.kind, 'structured');
  assert.equal(vmCego.rawText, 'FECHAMENTO DE CAIXA - 12.12.2026');
  assert.ok(vmCego.sections.some((s) => s.id === 'cego_cascade'));
  assert.ok(vmCego.sections.some((s) => s.id === 'cego_controle'));
});

test('buildRawReportViewModel formata apelidos POS (PDC) na coluna Maquininha e isRawReportRowHighlighted destaca linha exata', () => {
  const c6Item = {
    id: 'f_c6_15',
    fileName: 'Relatorio-Vendas-C6Pay_Detalhado.xlsx',
    fileSizeBytes: 29696,
    parsed: {
      fileName: 'Relatorio-Vendas-C6Pay_Detalhado.xlsx',
      fileType: 'adquirente_c6pay',
      status: 'ok',
      periodStart: '2026-12-15',
      periodEnd: '2026-12-15',
      warnings: [],
      rows: [
        {
          rowIndex: 47,
          dateStr: '2026-12-16',
          timeStr: '22:25:59',
          statusRaw: 'Aprovada',
          isApproved: true,
          subType: 'CREDITO',
          category: 'cartao',
          bandeira: 'MASTERCARD',
          nsu: '516445172',
          idPdc: '6553598',
          terminalCode: '6553598',
          amountCents: 5800,
          feeCents: 110,
          netCents: 5690
        },
        {
          rowIndex: 48,
          dateStr: '2026-12-16',
          timeStr: '22:26:37',
          statusRaw: 'Aprovada',
          isApproved: true,
          subType: 'DEBITO',
          category: 'cartao',
          bandeira: 'MASTERCARD',
          nsu: '516303438',
          idPdc: '6553598',
          terminalCode: '6553598',
          amountCents: 6100,
          feeCents: 80,
          netCents: 6020
        },
        {
          rowIndex: 49,
          dateStr: '2026-12-16',
          timeStr: '22:36:24',
          statusRaw: 'Aprovada',
          isApproved: true,
          subType: 'CREDITO',
          category: 'cartao',
          bandeira: 'VISA',
          nsu: '349328132',
          idPdc: '6553606',
          terminalCode: '6553606',
          amountCents: 3000,
          feeCents: 55,
          netCents: 2945
        }
      ],
      summary: {}
    }
  };

  const vm = buildRawReportViewModel(c6Item, {
    posNicknames: {
      '6553598': 'POS 01 Totem'
    }
  });
  assert.equal(vm.kind, 'tabular');
  assert.equal(vm.tableRows.length, 3);

  const row47 = vm.tableRows[0];
  const row48 = vm.tableRows[1];
  const row49 = vm.tableRows[2];
  assert.equal(row47.rawRowIndex, 47);
  assert.equal(row47.rawTerminalCode, '6553598');
  assert.equal(row47.cells.find((c) => c.key === 'terminal').text, 'POS 01 Totem (PDC 6553598)');
  assert.equal(row49.cells.find((c) => c.key === 'terminal').text, 'PDC 6553606');

  const target = {
    sourceRowIndex: 48,
    amountCents: 6100,
    nsu: '516303438',
    timeStr: '22:26:37'
  };
  assert.equal(isRawReportRowHighlighted(row47, target), false);
  assert.equal(isRawReportRowHighlighted(row48, target), true);
  assert.equal(isRawReportRowHighlighted(row49, target), false);
});
