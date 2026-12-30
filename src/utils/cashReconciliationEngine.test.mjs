import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { parseUploadedCashFile } from './cashFileParsers.mjs';
import { DEFAULT_FORMULA_CONFIG, mergeCompanyFormulaRules } from './cashFormulaRules.mjs';
import { runCashReconciliation } from './cashReconciliationEngine.mjs';
import {
  buildOutflowItemKey,
  computeOutflowDrawerSurplusMatch
} from './cashOutflowResolutionHelper.mjs';
import { buildAcquirerFeeComparison } from './cashReconciliationServiceHelper.mjs';

const UPLOAD_DIR = 'C:/Users/NOTE-(FORM)02JUL26/.gemini/antigravity/brain/15c2c45d-2e4f-4867-9efb-2507905522dd/.user_uploaded';

async function load19NovParsedFiles() {
  const pdv = await parseUploadedCashFile({
    fileName: 'PlanilhaRecebimento.xlsx',
    arrayBuffer: fs.readFileSync(`${UPLOAD_DIR}/media_1795378712225_e4f6a83a.xlsx`)
  });
  const conf = await parseUploadedCashFile({
    fileName: 'RelConferencia.xlsx',
    arrayBuffer: fs.readFileSync(`${UPLOAD_DIR}/media_1795379540236_1b7010c2.xlsx`)
  });
  const rede = await parseUploadedCashFile({
    fileName: 'Rede_Rel_Vendas.xlsx',
    arrayBuffer: fs.readFileSync(`${UPLOAD_DIR}/media_1795378748853_11a72afc.xlsx`)
  });
  const c6p = await parseUploadedCashFile({
    fileName: 'Relatorio-Vendas-C6Pay_Detalhado.xlsx',
    arrayBuffer: fs.readFileSync(`${UPLOAD_DIR}/media_1795379472661_df33ee0b.xlsx`)
  });
  const ofx = await parseUploadedCashFile({
    fileName: 'Extrato_C6.ofx',
    textContent: fs.readFileSync(`${UPLOAD_DIR}/media_1795378631614_64afeb10.ofx`, 'utf8')
  });
  const txt = await parseUploadedCashFile({
    fileName: 'fechamento.txt',
    textContent: `BURGUER PLUS\nMOVIMENTO FECHADO:\nINICIO.: 19/11/2026 07:29:06\nFIM ...: 19/11/2026 23:01:14\nOPERADOR: EDILZA\nOUTROS TOTAIS\nCONSUMO INTERNO.........: 355,00\nTAXA ENTREGA DELIVERY...: 57,00\nNOTA PENDENTE...........: 409,00\nDESCONTO.10%............: 54,80\nTAXA S. CASA............: 114,35\nQUANTIDADE PESSOAS MESA.: 62\nPRODUTOS CANCELADOS\n005     Costela Prime 12h              1\n                        TOTAL QUANT... 3\n                    VALOR TOTAL... 69,00\nVENDAS PENDENTES\nCLEITON FERREIRA (  NOTA PENDE    140,00*\nRONALDO BURGUERPLUS NOTA PENDE     10,00*\nCUPONS FISCAIS\nEMITIDOS                3         347,00\nENTRADAS NO TOTAL\nFUNDO DE CAIXA AUTO DIA ANTERIOR TURNO 1: 610,55\nSAIDAS NO TOTAL\n** VALE FUNC. - ISAAC              50,00*\n** Baixa em Contas a Pagar Ref.     9,60*\n** Baixa em Contas a Pagar Ref.     7,98*\nSANGRIA CX. RET                   630,80\nTOTAL GERAL.........: 698,38\nSALDO DINHEIRO... R$    257,27`
  });
  return [pdv, conf, rede, c6p, ofx, txt];
}

test('runCashReconciliation reproduces exact 19/11 totals, deduplicates C6Pay PIX, and catches swapped Dinheiro payments', async () => {
  const parsedFiles = await load19NovParsedFiles();
  const result = runCashReconciliation({
    parsedFiles,
    rulesConfig: DEFAULT_FORMULA_CONFIG,
    manualInputs: { cashCountedCents: 25727 }
  });

  assert.equal(result.referenceDate, '2026-11-19');
  assert.equal(result.storeName, 'BURGUER PLUS');
  assert.equal(result.operatorName, 'EDILZA');

  const getRow = (k) => result.mirrorRows.find(r => r.key === k);
  assert.equal(getRow('pix').systemCents, 132564);
  assert.equal(getRow('cartao').systemCents, 311510);
  assert.equal(getRow('pendentes').systemCents, 40900);
  assert.equal(getRow('saldo_dinheiro').systemCents, 88807);

  // Deduplicação C6 Pay PIX vs OFX C6: exatamente os 5 PIX até 21:43
  assert.equal(result.deduplicatedItems.length, 5);
  assert.equal(result.notAuthorizedItems.length, 4);
  assert.ok(result.nonPdvItems.some(i => i.amountCents === 790000));

  // Detecção das 3 trocas de forma de pagamento (102, 8, 147.40 -> soma 25740)
  const swapped = result.suggestions.filter(s => s.reasonType === 'swapped_method');
  const swappedAmounts = swapped.map(s => s.amountCents).sort((a, b) => a - b);
  assert.deepEqual(swappedAmounts, [800, 10200, 14740]);

  // Confirmando as 3 sugestões de troca, o Real digital incorpora os 3 valores e o caixa de dinheiro explica 25740 trocados
  const resolved = runCashReconciliation({
    parsedFiles,
    rulesConfig: DEFAULT_FORMULA_CONFIG,
    manualInputs: { cashCountedCents: 25727 },
    manualResolutions: swapped.map(s => ({ action: 'confirm_suggestion', suggestionId: s.id }))
  });
  assert.equal(resolved.suggestions.filter(s => s.reasonType === 'swapped_method').length, 0);
  assert.equal(resolved.cashDrawerSummary.swappedToDigitalCents, 25740);
  assert.equal(resolved.financialMetrics.cancelledCents, 6900);
  assert.equal(resolved.financialMetrics.internalConsumptionCents, 35500);

  // Sobras na C6Pay sem par no PDV: 3300 e 2500 + 2500
  const extraAmounts = resolved.extraInBank.map(i => i.amountCents).sort((a, b) => a - b);
  assert.deepEqual(extraAmounts, [2500, 2500, 3300]);
  // Faltas no banco sem par: 400, 2800, 2900
  const missingAmounts = resolved.missingInBank.map(i => i.amountCents).sort((a, b) => a - b);
  assert.deepEqual(missingAmounts, [400, 2800, 2900]);
});

test('runCashReconciliation detects 1:N split payments and N:1 grouped payments in turn window', () => {
  const parsedFiles = [
    {
      fileType: 'pdv_vendas',
      status: 'ok',
      periodStart: '2026-11-19',
      periodEnd: '2026-11-19',
      rows: [
        { rowIndex: 1, numero: '010', modulo: 'MESA', origem: 'MESA', amountCents: 5000, receivedCents: 5000, recebidoEmBranco: false, changeCents: 0, formaPagto: 'CARTÃO', administradora: 'CREDITO', category: 'cartao', subType: 'credito', dateStr: '2026-11-19', timeStr: '22:50:00', secondsOfDay: 82200, operador: 'Op1', nomeMaquina: 'SERVIDOR' },
        { rowIndex: 2, numero: '011', modulo: 'MESA', origem: 'MESA', amountCents: 1800, receivedCents: 1800, recebidoEmBranco: false, changeCents: 0, formaPagto: 'CARTÃO', administradora: 'PIX', category: 'pix', subType: 'pix_pdv', dateStr: '2026-11-19', timeStr: '12:00:00', secondsOfDay: 43200, operador: 'Op1', nomeMaquina: 'SERVIDOR' },
        { rowIndex: 3, numero: '012', modulo: 'MESA', origem: 'MESA', amountCents: 2200, receivedCents: 2200, recebidoEmBranco: false, changeCents: 0, formaPagto: 'CARTÃO', administradora: 'PIX', category: 'pix', subType: 'pix_pdv', dateStr: '2026-11-19', timeStr: '12:02:00', secondsOfDay: 43320, operador: 'Op1', nomeMaquina: 'SERVIDOR' }
      ]
    },
    {
      fileType: 'adquirente_c6pay',
      status: 'ok',
      periodStart: '2026-11-19',
      periodEnd: '2026-11-19',
      rows: [
        { rowIndex: 1, source: 'c6pay', isApproved: true, category: 'cartao', subType: 'credito', amountCents: 2500, feeCents: 70, netCents: 2430, dateStr: '2026-11-19', timeStr: '22:51:03', secondsOfDay: 82263 },
        { rowIndex: 2, source: 'c6pay', isApproved: true, category: 'cartao', subType: 'credito', amountCents: 2500, feeCents: 70, netCents: 2430, dateStr: '2026-11-19', timeStr: '22:51:20', secondsOfDay: 82280 }
      ]
    },
    {
      fileType: 'extrato_ofx',
      status: 'ok',
      periodStart: '2026-11-19',
      periodEnd: '2026-11-19',
      rows: [
        { source: 'ofx', ofxClass: 'pix_cliente', category: 'pix', amountCents: 4000, dateStr: '2026-11-19', timeStr: '12:03:00', secondsOfDay: 43380, memo: 'PIX CLIENTE' }
      ]
    }
  ];

  const res = runCashReconciliation({ parsedFiles });
  assert.ok(res.suggestions.some(s => s.reasonType === 'split_1_to_n' && s.amountCents === 5000 && s.realIds.length === 2));
  assert.ok(res.suggestions.some(s => s.reasonType === 'grouped_n_to_1' && s.amountCents === 4000 && s.systemIds.length === 2));
  assert.ok(!Number.isNaN(res.healthScore));
});

test('runCashReconciliation computes clean mirrorRows without NaN when RelConferencia and TXT are omitted', () => {
  const partialFiles = [
    {
      fileType: 'pdv_vendas',
      status: 'ok',
      periodStart: '2026-11-19',
      periodEnd: '2026-11-19',
      rows: [
        { rowIndex: 1, numero: '001', modulo: 'MESA', origem: 'MESA', amountCents: 4200, receivedCents: 4200, recebidoEmBranco: false, changeCents: 0, formaPagto: 'CARTÃO', administradora: 'PIX', category: 'pix', subType: 'pix_pdv', dateStr: '2026-11-19', timeStr: '12:00:00', secondsOfDay: 43200, operador: 'Op1', nomeMaquina: 'SERVIDOR' },
        { rowIndex: 2, numero: '002', modulo: 'MESA', origem: 'MESA', amountCents: 3000, receivedCents: 3000, recebidoEmBranco: false, changeCents: 0, formaPagto: 'DINHEIRO', administradora: 'DINHEIRO', category: 'dinheiro', subType: 'dinheiro', dateStr: '2026-11-19', timeStr: '12:15:00', secondsOfDay: 44100, operador: 'Op1', nomeMaquina: 'SERVIDOR' }
      ]
    },
    {
      fileType: 'extrato_ofx',
      status: 'ok',
      periodStart: '2026-11-19',
      periodEnd: '2026-11-19',
      rows: [
        { source: 'ofx', ofxClass: 'pix_cliente', category: 'pix', amountCents: 4200, dateStr: '2026-11-19', timeStr: '12:00:10', secondsOfDay: 43210, memo: 'PIX CLIENTE' }
      ]
    }
  ];

  const res = runCashReconciliation({ parsedFiles: partialFiles, manualInputs: { cashCountedCents: 3000 } });
  const pixRow = res.mirrorRows.find(r => r.key === 'pix');
  const cashRow = res.mirrorRows.find(r => r.key === 'saldo_dinheiro');
  assert.equal(pixRow.systemCents, 4200);
  assert.equal(pixRow.realCents, 4200);
  assert.equal(pixRow.diffCents, 0);
  assert.equal(cashRow.systemCents, 3000);
  assert.equal(cashRow.realCents, 3000);
  assert.equal(res.status, 'balanced');
  assert.ok(Number.isFinite(res.healthScore));
});

test('runCashReconciliation does not double-count confirmed swapped Dinheiro->Digital into realTotalCents and respects ignored items and multi-day dates', async () => {
  const parsedFiles = await load19NovParsedFiles();

  // Sem confirmar trocas ainda, apura baseline
  const initial = runCashReconciliation({
    parsedFiles,
    rulesConfig: DEFAULT_FORMULA_CONFIG,
    manualInputs: { cashCountedCents: 0 } // zero físico se 25740 foi pro digital + 63080 sangria -> vamos testar gaveta real de 0 vs 25727-25740
  });
  const digitalPixBefore = initial.mirrorRows.find(r => r.key === 'pix').realCents;
  const digitalCardBefore = initial.mirrorRows.find(r => r.key === 'cartao').realCents;

  // Cenário exato: gaveta física teve R$ 0,00 porque R$ 257,40 foram no digital e R$ 630,67/630,80 na sangria
  const swapped = initial.suggestions.filter(s => s.reasonType === 'swapped_method');
  const confirmed = runCashReconciliation({
    parsedFiles,
    rulesConfig: DEFAULT_FORMULA_CONFIG,
    manualInputs: { cashCountedCents: -13 },
    manualResolutions: swapped.map(s => ({ action: 'confirm_suggestion', suggestionId: s.id }))
  });

  // 1. Confirmar trocas NÃO deve inflar saldo_dinheiro.realCents nem duplicar realTotalCents!
  assert.equal(confirmed.mirrorRows.find(r => r.key === 'pix').realCents, digitalPixBefore);
  assert.equal(confirmed.mirrorRows.find(r => r.key === 'cartao').realCents, digitalCardBefore);
  assert.equal(confirmed.mirrorRows.find(r => r.key === 'saldo_dinheiro').realCents, 63080 - 13);
  assert.equal(confirmed.cashDrawerSummary.adjustedCashExpectedCents, 25727 - 25740);

  // 2. Ignorar um item extra no banco deve descontá-lo do realPixCents / realCartaoCents
  const extraCard = confirmed.extraInBank.find(e => e.category === 'cartao');
  const afterIgnore = runCashReconciliation({
    parsedFiles,
    rulesConfig: DEFAULT_FORMULA_CONFIG,
    manualInputs: { cashCountedCents: -13 },
    manualResolutions: [
      ...swapped.map(s => ({ action: 'confirm_suggestion', suggestionId: s.id })),
      { action: 'ignore_item', realIds: [extraCard.id] }
    ]
  });
  assert.equal(
    afterIgnore.mirrorRows.find(r => r.key === 'cartao').realCents,
    digitalCardBefore - extraCard.amountCents
  );

  // 3. Pendentes sem input REAL manual não devem forçar status 'shortage' quando caixa + digital batem
  const cleanDay = runCashReconciliation({
    parsedFiles: [
      {
        fileType: 'pdv_vendas',
        status: 'ok',
        periodStart: '2026-11-19',
        periodEnd: '2026-11-19',
        rows: [
          { rowIndex: 1, numero: '001', modulo: 'MESA', origem: 'MESA', amountCents: 5000, receivedCents: 5000, recebidoEmBranco: false, changeCents: 0, formaPagto: 'CARTÃO', administradora: 'PIX', category: 'pix', subType: 'pix_pdv', dateStr: '2026-11-19', timeStr: '12:00:00', secondsOfDay: 43200, operador: 'Op1', nomeMaquina: 'SERVIDOR' },
          { rowIndex: 2, numero: '002', modulo: 'MESA', origem: 'MESA', amountCents: 10000, receivedCents: 10000, recebidoEmBranco: false, changeCents: 0, formaPagto: 'NOTA PENDENTE', administradora: 'NOTA PENDENTE', category: 'pendente', subType: 'nota_pendente', dateStr: '2026-11-19', timeStr: '12:10:00', secondsOfDay: 43800, operador: 'Op1', nomeMaquina: 'SERVIDOR' }
        ]
      },
      {
        fileType: 'extrato_ofx',
        status: 'ok',
        periodStart: '2026-11-19',
        periodEnd: '2026-11-19',
        rows: [
          { source: 'ofx', ofxClass: 'pix_cliente', category: 'pix', amountCents: 5000, dateStr: '2026-11-19', timeStr: '12:00:10', secondsOfDay: 43210, memo: 'PIX CLIENTE' }
        ]
      }
    ],
    manualInputs: { cashCountedCents: 0 }
  });
  assert.equal(cleanDay.status, 'balanced');

  // 4. Multi-dia OFX não deve casar dias diferentes; virada meia-noite (23:55 vs 00:02 D+1) deve casar
  const multiDay = runCashReconciliation({
    parsedFiles: [
      {
        fileType: 'pdv_vendas',
        status: 'ok',
        periodStart: '2026-11-19',
        periodEnd: '2026-11-19',
        rows: [
          { rowIndex: 1, numero: '001', modulo: 'MESA', origem: 'MESA', amountCents: 5000, receivedCents: 5000, recebidoEmBranco: false, changeCents: 0, formaPagto: 'CARTÃO', administradora: 'PIX', category: 'pix', subType: 'pix_pdv', dateStr: '2026-11-19', timeStr: '12:00:00', secondsOfDay: 43200, operador: 'Op1', nomeMaquina: 'SERVIDOR' },
          { rowIndex: 2, numero: '002', modulo: 'MESA', origem: 'MESA', amountCents: 7500, receivedCents: 7500, recebidoEmBranco: false, changeCents: 0, formaPagto: 'CARTÃO', administradora: 'PIX', category: 'pix', subType: 'pix_pdv', dateStr: '2026-11-19', timeStr: '23:55:00', secondsOfDay: 86100, operador: 'Op1', nomeMaquina: 'SERVIDOR' }
        ]
      },
      {
        fileType: 'extrato_ofx',
        status: 'ok',
        periodStart: '2026-11-18',
        periodEnd: '2026-11-20',
        rows: [
          { source: 'ofx', ofxClass: 'pix_cliente', category: 'pix', amountCents: 5000, dateStr: '2026-11-18', timeStr: '12:00:05', secondsOfDay: 43205, memo: 'PIX DIA ANTERIOR' },
          { source: 'ofx', ofxClass: 'pix_cliente', category: 'pix', amountCents: 7500, dateStr: '2026-11-20', timeStr: '00:02:00', secondsOfDay: 120, memo: 'PIX VIRADA MEIA NOITE' }
        ]
      }
    ]
  });
  assert.equal(multiDay.matchedPairs.length, 1);
  assert.equal(multiDay.matchedPairs[0].amountCents, 7500);
  assert.equal(multiDay.missingInBank.length, 1);
  assert.equal(multiDay.missingInBank[0].amountCents, 5000);
  assert.equal(multiDay.extraInBank.length, 0);
  assert.equal(multiDay.outOfPeriodItems.length, 1);
  assert.equal(multiDay.outOfPeriodItems[0].dateStr, '2026-11-18');
  assert.equal(multiDay.mirrorRows.find(r => r.key === 'pix').realCents, 7500);

  // 5. manual_link com IDs inexistentes não deve criar par fantasma
  const ghostCheck = runCashReconciliation({
    parsedFiles: [],
    manualResolutions: [{ action: 'manual_link', systemIds: ['nao_existe'], realIds: ['nao_existe_2'] }]
  });
  assert.equal(ghostCheck.matchedPairs.length, 0);
});

test('runCashReconciliation supports reclassify_system (Dinheiro->Cartao) and saldo_dinheiro override', () => {
  const sampleFiles = [
    {
      fileType: 'pdv_vendas',
      status: 'ok',
      periodStart: '2026-11-19',
      periodEnd: '2026-11-19',
      rows: [
        { rowIndex: 1, numero: '001', modulo: 'MESA', origem: 'MESA', amountCents: 10000, receivedCents: 10000, recebidoEmBranco: false, changeCents: 0, formaPagto: 'CARTÃO', administradora: 'CREDITO', category: 'cartao', subType: 'credito', dateStr: '2026-11-19', timeStr: '12:00:00', secondsOfDay: 43200, operador: 'Op1', nomeMaquina: 'SERVIDOR' },
        { rowIndex: 2, numero: '002', modulo: 'MESA', origem: 'MESA', amountCents: 3500, receivedCents: 3500, recebidoEmBranco: false, changeCents: 0, formaPagto: 'DINHEIRO', administradora: 'DINHEIRO', category: 'dinheiro', subType: 'dinheiro', dateStr: '2026-11-19', timeStr: '12:15:00', secondsOfDay: 44100, operador: 'Op1', nomeMaquina: 'SERVIDOR' },
        { rowIndex: 3, numero: '003', modulo: 'MESA', origem: 'MESA', amountCents: 2000, receivedCents: 2000, recebidoEmBranco: false, changeCents: 0, formaPagto: 'DINHEIRO', administradora: 'DINHEIRO', category: 'dinheiro', subType: 'dinheiro', dateStr: '2026-11-19', timeStr: '12:20:00', secondsOfDay: 44400, operador: 'Op1', nomeMaquina: 'SERVIDOR' }
      ]
    },
    {
      fileType: 'adquirente_rede',
      status: 'ok',
      periodStart: '2026-11-19',
      periodEnd: '2026-11-19',
      rows: [
        { rowIndex: 1, source: 'rede', isApproved: true, category: 'cartao', subType: 'credito', amountCents: 10000, feeCents: 200, netCents: 9800, dateStr: '2026-11-19', timeStr: '12:00:10', secondsOfDay: 43210 },
        { rowIndex: 2, source: 'rede', isApproved: true, category: 'cartao', subType: 'debito', amountCents: 3500, feeCents: 50, netCents: 3450, dateStr: '2026-11-19', timeStr: '12:15:20', secondsOfDay: 44120 }
      ]
    }
  ];

  const before = runCashReconciliation({
    parsedFiles: sampleFiles,
    manualInputs: { categoryRealOverrides: { saldo_dinheiro: 2000 } }
  });

  // Override direto no campo Real de Saldo em Dinheiro
  const cashRowBefore = before.mirrorRows.find(r => r.key === 'saldo_dinheiro');
  assert.equal(cashRowBefore.realCents, 2000);
  assert.equal(cashRowBefore.hasRealInput, true);

  // Usuário ajusta venda de R$ 35,00 que estava em DINHEIRO -> foi para CARTÃO
  const dinheiro35 = before.systemItems.find(s => s.category === 'dinheiro' && s.amountCents === 3500);
  assert.ok(dinheiro35);

  const after = runCashReconciliation({
    parsedFiles: sampleFiles,
    manualInputs: { categoryRealOverrides: { saldo_dinheiro: 2000 } },
    manualResolutions: [{ action: 'reclassify_system', systemIds: [dinheiro35.id], targetCategory: 'cartao' }]
  });

  const cashRowAfter = after.mirrorRows.find(r => r.key === 'saldo_dinheiro');
  const cardRowAfter = after.mirrorRows.find(r => r.key === 'cartao');
  assert.equal(cashRowAfter.systemCents, 2000);
  assert.equal(cashRowAfter.diffCents, 0);
  assert.equal(cardRowAfter.systemCents, 13500);
  assert.equal(cardRowAfter.realCents, 13500);
  assert.equal(cardRowAfter.diffCents, 0);
  assert.equal(after.systemTotalCents, before.systemTotalCents);
  assert.equal(after.matchedPairs.length, 2);
  assert.equal(after.extraInBank.length, 0);
  assert.equal(after.status, 'balanced');
  const adjustedItem = after.systemItems.find(s => s.id === dinheiro35.id);
  assert.equal(adjustedItem.category, 'cartao');
  assert.equal(adjustedItem.metadata.reclassifiedFrom, 'dinheiro');
});

test('runCashReconciliation integrates all 7 DataDivas reports of 20/11 and links items to operations', async () => {
  const parsedFiles = [
    await parseUploadedCashFile({
      fileName: 'PlanilhaRecebimento_20_11.xlsx',
      arrayBuffer: fs.readFileSync(`${UPLOAD_DIR}/media_1795399920235_e1d6e50f.xlsx`)
    }),
    await parseUploadedCashFile({
      fileName: 'RelConferencia_20_11.xlsx',
      arrayBuffer: fs.readFileSync(`${UPLOAD_DIR}/media_1795399920234_13d9ee40.xlsx`)
    }),
    await parseUploadedCashFile({
      fileName: 'MovCaixa_20_11.txt',
      textContent: fs.readFileSync(`${UPLOAD_DIR}/media_1795399920234_f94b9187.txt`, 'latin1')
    }),
    await parseUploadedCashFile({
      fileName: 'Fechamento_Resumo_20_11.txt',
      textContent: fs.readFileSync(`${UPLOAD_DIR}/media_1795399920234_cf61cab7.txt`, 'latin1')
    }),
    await parseUploadedCashFile({
      fileName: 'ItensVendidos_20_11.xlsx',
      arrayBuffer: fs.readFileSync(`${UPLOAD_DIR}/media_1795399840914_32008acd.xlsx`)
    }),
    await parseUploadedCashFile({
      fileName: 'Cancelamentos_20_11.xlsx',
      arrayBuffer: fs.readFileSync(`${UPLOAD_DIR}/media_1795399840914_2d8e87b4.xlsx`)
    }),
    await parseUploadedCashFile({
      fileName: 'Descontos_20_11.xlsx',
      arrayBuffer: fs.readFileSync(`${UPLOAD_DIR}/media_1795399840914_dc0c6dc9.xlsx`)
    })
  ];

  const result = runCashReconciliation({ parsedFiles });
  assert.equal(result.reportCompleteness.system.presentCount, 7);
  assert.equal(result.reportCompleteness.system.totalExpected, 7);
  assert.equal(result.reportCompleteness.bank.presentCount, 0);
  assert.equal(result.reportCompleteness.warnings.length, 1);

  const mesa2Credit = result.systemItems.find(
    (s) => s.referenceCode === '002' && s.amountCents === 4800 && s.timeStr === '12:23:05'
  );
  assert.ok(mesa2Credit?.metadata?.orderDetail);
  assert.equal(mesa2Credit.metadata.orderDetail.items.length, 2);
  assert.equal(mesa2Credit.metadata.orderDetail.itemsSubtotalCents, 4800);

  assert.equal(result.auditInsights.complementsCents, 57400);
  assert.equal(result.auditInsights.internalConsumptionCostCents, 8809);
  assert.equal(result.auditInsights.reopenedTables.length, 2);
  assert.equal(result.auditInsights.cancelledDetails.length, 2);
  assert.ok(result.auditInsights.feeRemovals.length > 0);
  assert.ok(result.auditInsights.topProducts.length > 0);
});

test('runCashReconciliation propagates bankKey, bankCode, bankLabel and acctLast4 into OFX realItems terminalName and metadata', () => {
  const result = runCashReconciliation({
    parsedFiles: [
      {
        fileType: 'extrato_ofx',
        status: 'ok',
        periodStart: '2026-11-19',
        periodEnd: '2026-11-19',
        summary: {
          bankKey: 'banco_341',
          bankCode: '341',
          bankLabel: 'Banco Itaú',
          acctLast4: '8812'
        },
        rows: [
          {
            source: 'ofx',
            ofxClass: 'pix_cliente',
            category: 'pix',
            amountCents: 4200,
            dateStr: '2026-11-19',
            timeStr: '12:00:10',
            secondsOfDay: 43210,
            memo: 'PIX RECEBIDO'
          }
        ]
      }
    ]
  });

  assert.equal(result.realItems.length, 1);
  const item = result.realItems[0];
  assert.equal(item.terminalName, 'Banco Itaú ••••8812');
  assert.equal(item.metadata.bankKey, 'banco_341');
  assert.equal(item.metadata.bankCode, '341');
  assert.equal(item.metadata.bankLabel, 'Banco Itaú');
  assert.equal(item.metadata.acctLast4, '8812');
});

test('runCashReconciliation isolates 20/11 target date from 07/11–22/11 multi-day OFX and flags missing acquirers & drawer hint', async () => {
  const pdv20 = await parseUploadedCashFile({
    fileName: 'PlanilhaRecebimento_20_11.xlsx',
    arrayBuffer: fs.readFileSync(`${UPLOAD_DIR}/media_1795399920235_e1d6e50f.xlsx`)
  });
  const conf20 = await parseUploadedCashFile({
    fileName: 'RelConferencia_20_11.xlsx',
    arrayBuffer: fs.readFileSync(`${UPLOAD_DIR}/media_1795399920234_13d9ee40.xlsx`)
  });
  const txt20 = await parseUploadedCashFile({
    fileName: 'final.txt',
    textContent: fs.readFileSync(`${UPLOAD_DIR}/media_1795399920234_f94b9187.txt`, 'latin1')
  });

  // Simula extrato OFX multi-dias (07/11 a 22/11) contendo PIX de outros dias e apenas 2 PIX de 20/11 (R$ 15,00 e R$ 13,00)
  const multiDayOfxText = `<OFX>
    <BANKMSGSRSV1><STMTTRNRS><STMTRS>
      <BANKACCTFROM><BANKID>336</BANKID><ACCTID>372910726</ACCTID></BANKACCTFROM>
      <BANKTRANLIST>
        <DTSTART>20261107000000</DTSTART><DTEND>20261122235959</DTEND>
        <STMTTRN><FITID>d07_1</FITID><TRNAMT>9000.00</TRNAMT><DTPOSTED>20261107150000</DTPOSTED><TRNTYPE>CREDIT</TRNTYPE><MEMO>Pix qr code recebido CLIENTE DIA 07</MEMO></STMTTRN>
        <STMTTRN><FITID>d19_1</FITID><TRNAMT>4392.83</TRNAMT><DTPOSTED>20261119190000</DTPOSTED><TRNTYPE>CREDIT</TRNTYPE><MEMO>Pix qr code recebido CLIENTE DIA 19</MEMO></STMTTRN>
        <STMTTRN><FITID>d20_1</FITID><TRNAMT>15.00</TRNAMT><DTPOSTED>20261120103435</DTPOSTED><TRNTYPE>CREDIT</TRNTYPE><MEMO>Pix qr code recebido CLIENTE A</MEMO></STMTTRN>
        <STMTTRN><FITID>d20_2</FITID><TRNAMT>13.00</TRNAMT><DTPOSTED>20261120115925</DTPOSTED><TRNTYPE>CREDIT</TRNTYPE><MEMO>Pix recebido c6 qr CLIENTE B</MEMO></STMTTRN>
        <STMTTRN><FITID>d21_late</FITID><TRNAMT>500.00</TRNAMT><DTPOSTED>20261121140000</DTPOSTED><TRNTYPE>CREDIT</TRNTYPE><MEMO>Pix qr code recebido CLIENTE DIA 21</MEMO></STMTTRN>
        <STMTTRN><FITID>d22_1</FITID><TRNAMT>250.00</TRNAMT><DTPOSTED>20261122120000</DTPOSTED><TRNTYPE>CREDIT</TRNTYPE><MEMO>Pix qr code recebido CLIENTE DIA 22</MEMO></STMTTRN>
      </BANKTRANLIST>
    </STMTRS></STMTTRNRS></BANKMSGSRSV1>
  </OFX>`;
  const multiOfx = await parseUploadedCashFile({
    fileName: 'Extrato_Conta_Corrente_C6Bank_22_11_2026.ofx',
    textContent: multiDayOfxText
  });
  assert.equal(multiOfx.periodStart, '2026-11-07');
  assert.equal(multiOfx.periodEnd, '2026-11-22');
  assert.equal(multiOfx.warnings.some((w) => /múltiplos dias/i.test(w)), false);

  const res = runCashReconciliation({
    parsedFiles: [txt20, pdv20, conf20, multiOfx],
    manualInputs: { cashCountedCents: 0, categoryRealOverrides: { pendentes: 40550 } }
  });

  assert.equal(res.referenceDate, '2026-11-20');
  assert.equal(res.systemTotalCents, 600481);

  // Somente os R$ 28,00 (1500 + 1300) de 20/11 entram em realPixCents — os R$ 14.142,83 de outros dias são isolados
  const pixRow = res.mirrorRows.find((r) => r.key === 'pix');
  assert.equal(pixRow.realCents, 2800);
  assert.equal(res.extraInBank.length, 0);
  assert.equal(res.outOfPeriodItems.length, 4);
  assert.equal(res.periodDiagnostics.totalOutOfPeriodCount, 4);
  assert.equal(res.periodDiagnostics.outOfPeriodPixCount, 4);
  assert.equal(res.periodDiagnostics.outOfPeriodPixCents, 1414283);

  const warningCodes = res.periodDiagnostics.validationWarnings.map((w) => w.code);
  assert.equal(warningCodes.includes('multi_day_filtered'), false, 'Relatórios multi-dias com dados do dia não devem gerar alerta');
  assert.ok(warningCodes.includes('missing_card_acquirers'));
  assert.ok(warningCodes.includes('cash_drawer_txt_hint'));
});

test('runCashReconciliation flags wrong-day real file and prevents multi-day C6Pay from collapsing into one day', async () => {
  const pdv20 = {
    fileType: 'pdv_vendas',
    fileName: 'PDV_20_11.xlsx',
    status: 'ok',
    periodStart: '2026-11-20',
    periodEnd: '2026-11-20',
    rows: [
      { rowIndex: 1, numero: '001', modulo: 'MESA', origem: 'MESA', amountCents: 5000, receivedCents: 5000, recebidoEmBranco: false, changeCents: 0, formaPagto: 'CARTÃO', administradora: 'CREDITO', category: 'cartao', subType: 'credito', dateStr: '2026-11-20', timeStr: '12:00:00', secondsOfDay: 43200, operador: 'Op1', nomeMaquina: 'SERVIDOR' }
    ]
  };
  const wrongDayRede = {
    fileType: 'adquirente_rede',
    fileName: 'Rede_19_11.xlsx',
    status: 'ok',
    periodStart: '2026-11-19',
    periodEnd: '2026-11-19',
    rows: [
      { rowIndex: 1, source: 'rede', isApproved: true, category: 'cartao', subType: 'credito', amountCents: 5000, feeCents: 100, netCents: 4900, dateStr: '2026-11-19', timeStr: '12:00:05', secondsOfDay: 43205 }
    ]
  };

  const resWrong = runCashReconciliation({ parsedFiles: [pdv20, wrongDayRede] });
  assert.equal(resWrong.realItems.length, 0);
  assert.equal(resWrong.outOfPeriodItems.length, 1);
  assert.ok(resWrong.periodDiagnostics.validationWarnings.some((w) => w.code === 'wrong_day_real_file' && w.severity === 'error'));
});

test('runCashReconciliation matches Rede 12h AM/PM timestamps (+12h) and excludes pre-opening OFX madrugada entries (< 05:30)', () => {
  const pdv20 = {
    fileType: 'pdv_vendas',
    fileName: 'PlanilhaRecebimento_20_11.xlsx',
    status: 'ok',
    periodStart: '2026-11-20',
    periodEnd: '2026-11-20',
    rows: [
      { rowIndex: 1, numero: '001', modulo: 'CAIXA', origem: 'CAIXA', amountCents: 5000, receivedCents: 5000, recebidoEmBranco: false, changeCents: 0, formaPagto: 'CARTÃO', administradora: 'DEBITO', category: 'cartao', subType: 'debito', dateStr: '2026-11-20', timeStr: '08:00:00', secondsOfDay: 8 * 3600, operador: 'Op1', nomeMaquina: 'SERVIDOR' },
      { rowIndex: 2, numero: '002', modulo: 'MESA', origem: 'MESA 002', amountCents: 7755, receivedCents: 7755, recebidoEmBranco: false, changeCents: 0, formaPagto: 'PIX', administradora: 'PIX', category: 'pix', subType: 'pix', dateStr: '2026-11-20', timeStr: '20:45:52', secondsOfDay: 20 * 3600 + 45 * 60 + 52, operador: 'Op1', nomeMaquina: 'SERVIDOR' },
      { rowIndex: 3, numero: '003', modulo: 'BALCÃO', origem: 'BALCÃO', amountCents: 400, receivedCents: 400, recebidoEmBranco: false, changeCents: 0, formaPagto: 'PIX', administradora: 'PIX', category: 'pix', subType: 'pix', dateStr: '2026-11-20', timeStr: '22:16:07', secondsOfDay: 22 * 3600 + 16 * 60 + 7, operador: 'Op1', nomeMaquina: 'SERVIDOR' }
    ]
  };

  const rede20 = {
    fileType: 'adquirente_rede',
    fileName: 'Rede_20_11.xlsx',
    status: 'ok',
    periodStart: '2026-11-20',
    periodEnd: '2026-11-20',
    rows: [
      { rowIndex: 1, source: 'rede', isApproved: true, category: 'cartao', subType: 'debito', amountCents: 5000, feeCents: 50, netCents: 4950, dateStr: '2026-11-20', timeStr: '08:00:10', secondsOfDay: 8 * 3600 + 10 },
      { rowIndex: 2, source: 'rede', isApproved: true, category: 'pix', subType: 'pix', amountCents: 7755, feeCents: 0, netCents: 7755, dateStr: '2026-11-20', timeStr: '08:45:29', secondsOfDay: 8 * 3600 + 45 * 60 + 29 },
      { rowIndex: 3, source: 'rede', isApproved: true, category: 'pix', subType: 'pix', amountCents: 400, feeCents: 0, netCents: 400, dateStr: '2026-11-20', timeStr: '10:15:40', secondsOfDay: 10 * 3600 + 15 * 60 + 40 }
    ]
  };

  const ofx20 = {
    fileType: 'extrato_ofx',
    fileName: 'Extrato_C6Bank.ofx',
    status: 'ok',
    periodStart: '2026-11-20',
    periodEnd: '2026-11-20',
    rows: [
      { rowIndex: 1, source: 'ofx', trnType: 'CREDIT', isCredit: true, category: 'pix', subType: 'pix', amountCents: 14740, description: 'Pix qr code recebido de ANA CAROLINY', dateStr: '2026-11-20', timeStr: '04:42:10', secondsOfDay: 4 * 3600 + 42 * 60 + 10 },
      { rowIndex: 2, source: 'ofx', trnType: 'CREDIT', isCredit: true, category: 'pix', subType: 'pix', amountCents: 2100, description: 'LEONARDODEJES', dateStr: '2026-11-20', timeStr: '04:41:23', secondsOfDay: 4 * 3600 + 41 * 60 + 23 }
    ]
  };

  const res = runCashReconciliation({ parsedFiles: [pdv20, rede20, ofx20] });
  const pixRow = res.mirrorRows.find((r) => r.key === 'pix');
  assert.ok(pixRow);
  assert.equal(pixRow.systemCents, 8155);
  assert.equal(pixRow.realCents, 8155);
  assert.equal(pixRow.diffCents, 0);
  assert.equal(res.extraInBank.filter((r) => r.category === 'pix').length, 0);
  assert.equal(res.missingInBank.filter((s) => s.category === 'pix').length, 0);
  assert.equal(res.matchedPairs.filter((p) => (p.reasonText || '').includes('12h')).length, 2);
  assert.equal(res.outOfPeriodItems.length, 2);
});

test('runCashReconciliation attaches orderDetail to missingInBank items (e.g. MESA 050 split)', async () => {
  const pdv20 = await parseUploadedCashFile({
    fileName: 'PlanilhaRecebimento_20_11.xlsx',
    arrayBuffer: fs.readFileSync(`${UPLOAD_DIR}/media_1795399920235_e1d6e50f.xlsx`)
  });
  const sold20 = await parseUploadedCashFile({
    fileName: 'ItensVendidos_20_11.xlsx',
    arrayBuffer: fs.readFileSync(`${UPLOAD_DIR}/media_1795399840914_32008acd.xlsx`)
  });
  const summary20 = await parseUploadedCashFile({
    fileName: 'Fechamento_Resumo_20_11.txt',
    textContent: fs.readFileSync(`${UPLOAD_DIR}/media_1795399920234_cf61cab7.txt`, 'latin1')
  });

  // Sem extratos bancários, os lançamentos digitais caem em missingInBank — e devem preservar orderDetail!
  const res = runCashReconciliation({ parsedFiles: [pdv20, sold20, summary20] });
  const mesa50Missing = res.missingInBank.find(
    (s) => s.referenceCode === '050' && s.amountCents === 2500 && s.timeStr === '12:03:39'
  );
  assert.ok(mesa50Missing, 'MESA 050 • R$ 25,00 (12:03:39) deve estar em missingInBank');
  assert.ok(mesa50Missing.metadata?.orderDetail, 'missingInBank deve preservar orderDetail para Ver Itens');
  assert.equal(mesa50Missing.metadata.orderDetail.items.length, 1);
  assert.equal(mesa50Missing.metadata.orderDetail.items[0].product, 'BALDE ORIGINAL');
  assert.equal(mesa50Missing.metadata.orderDetail.itemsSubtotalCents, 5000);
  assert.equal(mesa50Missing.metadata.orderDetail.splitCount, 2);

  const reopened50 = res.auditInsights.reopenedTables.find((r) => r.table === '050');
  assert.equal(reopened50?.orderNumber, '277702');
  assert.equal(reopened50?.actionTitle, 'Mesa 050 reaberta após fechamento');
  assert.equal(reopened50?.eventTag, 'Recebimento excluído');
});

test('runCashReconciliation matches 08h-23h overnight bank delays D->D+1, widens Rede 12h matching and rejects D+1 false positives', () => {
  const pdv = {
    fileType: 'pdv_vendas',
    fileName: 'PlanilhaRecebimento_19_11.xlsx',
    status: 'ok',
    periodStart: '2026-11-19',
    periodEnd: '2026-11-19',
    rows: [
      { rowIndex: 1, numero: '001', modulo: 'CAIXA', origem: 'CAIXA', amountCents: 3000, receivedCents: 3000, recebidoEmBranco: false, changeCents: 0, formaPagto: 'DINHEIRO', administradora: 'DINHEIRO', category: 'dinheiro', subType: 'dinheiro', dateStr: '2026-11-19', timeStr: '08:05:00', secondsOfDay: 8 * 3600 + 300, operador: 'Op1', nomeMaquina: 'SERVIDOR' },
      { rowIndex: 2, numero: '004', modulo: 'DELIVERY', origem: 'DELIVERY 4', amountCents: 5400, receivedCents: 5400, recebidoEmBranco: false, changeCents: 0, formaPagto: 'CARTÃO', administradora: 'DEBITO', category: 'cartao', subType: 'debito', dateStr: '2026-11-19', timeStr: '13:25:21', secondsOfDay: 13 * 3600 + 25 * 60 + 21, operador: 'Op1', nomeMaquina: 'SERVIDOR' },
      { rowIndex: 3, numero: '020', modulo: 'MESA', origem: 'MESA 020', amountCents: 8500, receivedCents: 8500, recebidoEmBranco: false, changeCents: 0, formaPagto: 'PIX', administradora: 'PIX', category: 'pix', subType: 'pix', dateStr: '2026-11-19', timeStr: '22:45:00', secondsOfDay: 22 * 3600 + 45 * 60, operador: 'Op1', nomeMaquina: 'SERVIDOR' }
    ]
  };

  const rede = {
    fileType: 'adquirente_rede',
    fileName: 'Rede_19_a_20_11.xlsx',
    status: 'ok',
    periodStart: '2026-11-19',
    periodEnd: '2026-11-20',
    rows: [
      // 19/11 02:19:45 em formato 12h = 14:19:45 (54m após venda das 13:25:21 -> deve casar via Pass 3B!)
      { rowIndex: 1, source: 'rede', isApproved: true, category: 'cartao', subType: 'debito', amountCents: 5400, feeCents: 80, netCents: 5320, dateStr: '2026-11-19', timeStr: '02:19:45', secondsOfDay: 2 * 3600 + 19 * 60 + 45 },
      // 20/11 01:59..02:58 sem venda compatível à noite em 19/11 (transações 12h da tarde de 20/11) -> NÃO podem virar sobras!
      { rowIndex: 2, source: 'rede', isApproved: true, category: 'cartao', subType: 'debito', amountCents: 5700, feeCents: 85, netCents: 5615, dateStr: '2026-11-20', timeStr: '02:58:58', secondsOfDay: 2 * 3600 + 58 * 60 + 58 },
      { rowIndex: 3, source: 'rede', isApproved: true, category: 'cartao', subType: 'debito', amountCents: 6950, feeCents: 100, netCents: 6850, dateStr: '2026-11-20', timeStr: '01:59:47', secondsOfDay: 1 * 3600 + 59 * 60 + 47 }
    ]
  };

  const ofx = {
    fileType: 'extrato_ofx',
    fileName: 'Extrato_18_a_20_11.ofx',
    status: 'ok',
    periodStart: '2026-11-19',
    periodEnd: '2026-11-20',
    rows: [
      // Venda de 19/11 22:45 caiu com delay no banco em 20/11 02:00 -> deve conciliar automaticamente com 19/11!
      { rowIndex: 1, source: 'ofx', ofxClass: 'pix_cliente', category: 'pix', amountCents: 8500, dateStr: '2026-11-20', timeStr: '02:00:00', secondsOfDay: 2 * 3600, memo: 'PIX CLIENTE ATRASO BANCARIO' }
    ]
  };

  const c6p = {
    fileType: 'adquirente_c6pay',
    fileName: 'C6Pay_19_11.xlsx',
    status: 'ok',
    periodStart: '2026-11-19',
    periodEnd: '2026-11-19',
    rows: [
      // C6 Pay 19/11 03:10 antes da abertura às 08h pertence à virada de 18/11 -> deve ficar fora de 19/11
      { rowIndex: 1, source: 'c6pay', isApproved: true, category: 'cartao', subType: 'credito', amountCents: 12000, feeCents: 300, netCents: 11700, dateStr: '2026-11-19', timeStr: '03:10:00', secondsOfDay: 3 * 3600 + 600 }
    ]
  };

  const res = runCashReconciliation({
    parsedFiles: [pdv, rede, ofx, c6p],
    manualInputs: { cashCountedCents: 3000 }
  });

  assert.equal(res.matchedPairs.length, 2);
  assert.ok(res.matchedPairs.some((p) => (p.reasonText || '').includes('12h') && p.amountCents === 5400));
  assert.ok(res.matchedPairs.some((p) => (p.reasonText || '').includes('pós-expediente D+1') && p.amountCents === 8500));
  assert.equal(res.missingInBank.length, 0);
  assert.equal(res.extraInBank.length, 0, 'Nenhum falso positivo de D+1 ou pré-abertura deve sobrar em extraInBank');
  assert.equal(res.outOfPeriodItems.length, 3, 'Os 2 itens Rede 20/11 sem venda noturna e 1 item C6Pay 03:10 devem ficar fora do período');
  assert.equal(res.status, 'balanced');
});

test('runCashReconciliation recovers multi-day C6Pay evening D+1 accounting-date shift (R$ 34,65), catches small_diff (-R$ 1,00), applies drawer overrides (R$ 55,00), annotates reopened tables and reports channel breakdown', () => {
  const pdv20 = {
    fileType: 'pdv_vendas',
    fileName: 'PlanilhaRecebimento.xlsx',
    status: 'ok',
    periodStart: '2026-11-20',
    periodEnd: '2026-11-20',
    rows: [
      { rowIndex: 1, numero: '050', modulo: 'MESA', origem: 'MESA', amountCents: 2500, receivedCents: 2500, recebidoEmBranco: false, changeCents: 0, formaPagto: 'CARTÃO', administradora: 'CREDITO', category: 'cartao', subType: 'credito', dateStr: '2026-11-20', timeStr: '12:03:39', secondsOfDay: 12 * 3600 + 219, operador: 'Op1', nomeMaquina: 'SERVIDOR' },
      { rowIndex: 2, numero: '050', modulo: 'MESA', origem: 'MESA', amountCents: 2500, receivedCents: 2500, recebidoEmBranco: false, changeCents: 0, formaPagto: 'CARTÃO', administradora: 'CREDITO', category: 'cartao', subType: 'credito', dateStr: '2026-11-20', timeStr: '12:03:43', secondsOfDay: 12 * 3600 + 223, operador: 'Op1', nomeMaquina: 'SERVIDOR' },
      { rowIndex: 3, numero: '2', modulo: 'DELIVERY', origem: 'DELIVERY 2', amountCents: 9450, receivedCents: 9450, recebidoEmBranco: false, changeCents: 0, formaPagto: 'CARTÃO', administradora: 'PIX', category: 'pix', subType: 'pix_pdv', dateStr: '2026-11-20', timeStr: '13:47:18', secondsOfDay: 13 * 3600 + 47 * 60 + 18, operador: 'Op1', nomeMaquina: 'SERVIDOR' },
      { rowIndex: 4, numero: '001', modulo: 'MESA', origem: 'MESA', amountCents: 9949, receivedCents: 9949, recebidoEmBranco: false, changeCents: 0, formaPagto: 'CARTÃO', administradora: 'PIX', category: 'pix', subType: 'pix_pdv', dateStr: '2026-11-20', timeStr: '14:21:29', secondsOfDay: 14 * 3600 + 21 * 60 + 29, operador: 'Op1', nomeMaquina: 'SERVIDOR' },
      { rowIndex: 5, numero: '002', modulo: 'MESA', origem: 'MESA', amountCents: 3465, receivedCents: 3465, recebidoEmBranco: false, changeCents: 0, formaPagto: 'CARTÃO', administradora: 'MASTERCARD CREDITO', category: 'cartao', subType: 'credito', dateStr: '2026-11-20', timeStr: '21:36:38', secondsOfDay: 21 * 3600 + 36 * 60 + 38, operador: 'Op1', nomeMaquina: 'SERVIDOR' },
      { rowIndex: 6, numero: '010', modulo: 'MESA', origem: 'MESA', amountCents: 20830, receivedCents: 20830, recebidoEmBranco: false, changeCents: 0, formaPagto: 'DINHEIRO', administradora: 'DINHEIRO', category: 'dinheiro', subType: 'dinheiro', dateStr: '2026-11-20', timeStr: '19:35:45', secondsOfDay: 19 * 3600 + 35 * 60 + 45, operador: 'Op1', nomeMaquina: 'SERVIDOR' }
    ]
  };

  const relConf20 = {
    fileType: 'rel_conferencia',
    fileName: 'RelConferencia.xlsx',
    status: 'ok',
    periodStart: '20 Nov',
    periodEnd: '20 Nov',
    rows: [],
    summary: {
      cashBlock: {
        fundoManhaCents: 63080,
        vendaDinheiroCents: 20830,
        fundoNoiteCents: 0,
        outrasEntradasCents: 0,
        sangriaManhaCents: 0,
        sangriaNoiteCents: 0,
        saidasPagamentosCents: 2538,
        outrasSaidasCents: 0
      },
      systemRows: {
        saldo_dinheiro: 81372,
        cartao: 8465,
        pix: 19399,
        pendentes: 0
      },
      realRows: {}
    }
  };

  const summary20 = {
    fileType: 'fechamento_resumo_txt',
    fileName: 'CAIXA_CEGO.txt',
    status: 'ok',
    periodStart: '2026-11-20',
    periodEnd: '2026-11-20',
    rows: [],
    summary: {
      mesasTransferidas: [
        { table: '050', orderNumber: '277702', rawText: 'Mesa 050 reaberta | Recebimento excluido 2.0 | Codigo: 277702' }
      ]
    }
  };

  const c6MultiDay = {
    fileType: 'adquirente_c6pay',
    fileName: 'Relatorio-Vendas-C6Pay_Detalhado - 20 e 21.xlsx',
    status: 'ok',
    periodStart: '2026-11-20',
    periodEnd: '2026-11-21',
    summary: { isSingleDayVirada: false, distinctDatesCount: 2 },
    rows: [
      // MESA 002 vendida em 20/11 às 21:36:38 mas carimbada com data contábil 21/11 às 21:36:33 na C6 Pay
      { rowIndex: 1, source: 'c6pay', isApproved: true, category: 'cartao', subType: 'credito', amountCents: 3465, feeCents: 80, netCents: 3385, dateStr: '2026-11-21', timeStr: '21:36:33', secondsOfDay: 21 * 3600 + 36 * 60 + 33 },
      // Venda legítima do dia seguinte (21/11) que não existe em 20/11 -> deve continuar em outOfPeriodItems!
      { rowIndex: 2, source: 'c6pay', isApproved: true, category: 'cartao', subType: 'debito', amountCents: 9100, feeCents: 100, netCents: 9000, dateStr: '2026-11-21', timeStr: '14:16:31', secondsOfDay: 14 * 3600 + 16 * 60 + 31 }
    ]
  };

  const rede20 = {
    fileType: 'adquirente_rede',
    fileName: 'Rede_20_11.csv',
    status: 'ok',
    periodStart: '2026-11-20',
    periodEnd: '2026-11-20',
    rows: [
      { rowIndex: 1, source: 'rede', isApproved: true, category: 'pix', subType: 'pix', amountCents: 9949, feeCents: 0, netCents: 9949, dateStr: '2026-11-20', timeStr: '02:20:55', secondsOfDay: 2 * 3600 + 20 * 60 + 55 }
    ]
  };

  const ofx20 = {
    fileType: 'extrato_ofx',
    fileName: 'Extrato_C6Bank.ofx',
    status: 'ok',
    periodStart: '2026-11-20',
    periodEnd: '2026-11-20',
    summary: { bankKey: 'banco_336', bankCode: '336', bankLabel: 'Banco C6', acctLast4: '0726' },
    rows: [
      { source: 'ofx', ofxClass: 'pix_cliente', category: 'pix', amountCents: 9350, dateStr: '2026-11-20', timeStr: '13:35:42', secondsOfDay: 13 * 3600 + 35 * 60 + 42, memo: 'Pix recebido de Amanda Silva', bankKey: 'banco_336', bankLabel: 'Banco C6', acctLast4: '0726' }
    ]
  };

  const res = runCashReconciliation({
    parsedFiles: [pdv20, relConf20, summary20, c6MultiDay, rede20, ofx20],
    manualInputs: {
      cashCountedCents: 0,
      sangriaOverrideCents: 75030,
      outrasSaidasOverrideCents: 5500
    }
  });

  // 1. C6 Pay D+1 evening accounting-date shift (34,65 às 21:36:33) recuperado! 91,00 continua isolado!
  const cardRow = res.mirrorRows.find(r => r.key === 'cartao');
  assert.equal(cardRow.realCents, 3465);
  assert.ok(res.matchedPairs.some(p => p.amountCents === 3465 && /contábil D\+1/i.test(p.reasonText)));
  assert.equal(res.outOfPeriodItems.length, 1);
  assert.equal(res.outOfPeriodItems[0].amountCents, 9100);

  // 2. Override manual de Outras Saídas (R$ 55,00) reduz saldo esperado para 758,72 e pós-sangria para 8,42 (-8,42 dif)
  const cashRow = res.mirrorRows.find(r => r.key === 'saldo_dinheiro');
  assert.equal(res.cashDrawerSummary.outrasSaidasCents, 5500);
  assert.equal(res.cashDrawerSummary.expectedAfterSangriaCents, 842);
  assert.equal(cashRow.systemCents, 75872);
  assert.equal(cashRow.diffCents, -842);

  // 3. Sugestão small_diff para Delivery 94,50 vs OFX 93,50 (-R$ 1,00)
  const smallDiffSug = res.suggestions.find(s => s.reasonType === 'small_diff');
  assert.ok(smallDiffSug, 'Deve sugerir vínculo de pequena diferença entre 94,50 e 93,50');
  assert.equal(smallDiffSug.diffCents, -100);

  // Confirmar small_diff mantém Real = 9350 (preserva -R$ 1,00 no fechamento!) e remove de Faltam/Sobram
  const afterSmallDiff = runCashReconciliation({
    parsedFiles: [pdv20, relConf20, summary20, c6MultiDay, rede20, ofx20],
    manualInputs: { cashCountedCents: 0, sangriaOverrideCents: 75030, outrasSaidasOverrideCents: 5500 },
    manualResolutions: [{ action: 'confirm_suggestion', suggestionId: smallDiffSug.id }]
  });
  assert.equal(afterSmallDiff.mirrorRows.find(r => r.key === 'pix').realCents, 9350 + 9949);
  assert.equal(afterSmallDiff.extraInBank.length, 0);

  // 4. Faltas da Mesa 050 anotadas automaticamente com reabertura + duplicidade em 4s
  const missing50 = afterSmallDiff.missingInBank.filter(m => m.referenceCode === '050');
  assert.equal(missing50.length, 2);
  assert.ok(missing50[0].metadata.operationalAlerts.some(a => a.code === 'reopened_table'));
  assert.ok(missing50[0].metadata.operationalAlerts.some(a => a.code === 'rapid_duplicate'));

  // 5. Breakdown transparente de PIX e Cartões
  assert.equal(afterSmallDiff.financialMetrics.pixBreakdown.ofxCents, 9350);
  assert.equal(afterSmallDiff.financialMetrics.pixBreakdown.redePixCents, 9949);
  assert.equal(afterSmallDiff.financialMetrics.cardBreakdown.c6PayCardCents, 3465);

  // 6. Health score refletindo pendências/faltas abaixo de 90%
  assert.ok(res.healthScore < 90, `Esperava healthScore < 90 com falta + pendências, obteve ${res.healthScore}`);
});

test('runCashReconciliation applies itemized manualCashAdjustments (ex.: Bolo da Marcela) to drawer, mirror row, and saidasDetalhadas', () => {
  const relConf20 = {
    fileType: 'rel_conferencia',
    fileName: 'RelConferencia_20.xlsx',
    status: 'ok',
    periodStart: '2026-11-20',
    periodEnd: '2026-11-20',
    summary: {
      cashBlock: {
        fundoManhaCents: 63080,
        vendaDinheiroCents: 20830,
        fundoNoiteCents: 0,
        outrasEntradasCents: 0,
        sangriaManhaCents: 0,
        sangriaNoiteCents: 0,
        saidasPagamentosCents: 2538,
        outrasSaidasCents: 0
      },
      systemRows: {
        saldo_dinheiro: 81372,
        pix: 0,
        cartao: 0,
        ifood: 0,
        pendentes: 0
      },
      realRows: {}
    },
    rows: []
  };

  const res = runCashReconciliation({
    parsedFiles: [relConf20],
    manualInputs: {
      cashCountedCents: 0,
      sangriaOverrideCents: 75030,
      manualCashAdjustments: [
        { id: 'adj-1', direction: 'outflow', description: 'Bolo da Marcela', amountCents: 5500, operator: 'Gerência' },
        { id: 'adj-2', direction: 'inflow', description: 'Reforço de Troco', amountCents: 1000, operator: 'Caixa' },
        { id: 'adj-invalid', direction: 'outflow', description: 'Sem valor', amountCents: 0 }
      ]
    }
  });

  // Saldo esperado base era 813,72 - 55,00 (saída justificada) + 10,00 (entrada justificada) = 768,72
  // Pós-sangria = 768,72 - 750,30 = 18,42
  assert.equal(res.cashDrawerSummary.manualOutflowsCents, 5500);
  assert.equal(res.cashDrawerSummary.manualInflowsCents, 1000);
  assert.equal(res.cashDrawerSummary.outrasSaidasCents, 5500);
  assert.equal(res.cashDrawerSummary.outrasEntradasCents, 1000);
  assert.equal(res.cashDrawerSummary.manualCashAdjustments.length, 2);
  assert.equal(res.cashDrawerSummary.expectedAfterSangriaCents, 1842);
  assert.equal(res.cashDrawerSummary.adjustedCashExpectedCents, 1842);

  const cashRow = res.mirrorRows.find(r => r.key === 'saldo_dinheiro');
  assert.equal(cashRow.systemCents, 76872);
  assert.equal(cashRow.diffCents, -1842);

  const boloDetail = res.cashDrawerSummary.saidasDetalhadas.find(d => d.label.includes('Bolo da Marcela'));
  assert.ok(boloDetail, 'Deve incluir saída justificada em saidasDetalhadas');
  assert.equal(boloDetail.amountCents, 5500);
  assert.equal(boloDetail.isManualAdjustment, true);
  assert.equal(boloDetail.direction, 'outflow');
  assert.ok(
    !res.cashDrawerSummary.saidasDetalhadas.some(d => d.label.includes('Reforço de Troco')),
    'Entrada justificada não deve ser listada em saidasDetalhadas como saída negativa'
  );
});

test('classifyTxtDrawerOutflows separa sangria intermediaria (R$ 100) da Sangria CX. RET sem subtrair em duplicidade', async () => {
  const { classifyTxtDrawerOutflows, runCashReconciliation } = await import('./cashReconciliationEngine.mjs');
  const { DEFAULT_FORMULA_CONFIG } = await import('./cashFormulaRules.mjs');
  assert.equal(typeof classifyTxtDrawerOutflows, 'function');

  // Caso 23/11: RelConferencia incluiu SANGRIA (R$ 100) dentro de Saídas Pagamentos (R$ 344,29 = 244,29 + 100,00)
  // enquanto TXT listou SANGRIA (R$ 100) e SANGRIA CX. RET (R$ 724,45) somando R$ 824,45.
  const nov23Outflows = classifyTxtDrawerOutflows({
    txtSum: {
      saidasPagamentosCents: 24429,
      sangriaCents: 82445,
      saidasDetalhadas: [
        { label: 'SANGRIA', amountCents: 10000, isSangria: true },
        { label: 'Baixa em Contas a Pagar Ref. 1938 - Pao', amountCents: 1980, isSangria: false },
        { label: 'Baixa em Contas a Pagar Ref. 1939 - Bebidas', amountCents: 125, isSangria: false },
        { label: 'Baixa em Contas a Pagar Ref. 1940 - Mercadinho', amountCents: 9386, isSangria: false },
        { label: 'Baixa em Contas a Pagar Ref. 1941 - Carnes', amountCents: 12938, isSangria: false },
        { label: 'SANGRIA CX. RET', amountCents: 72445, isSangria: true }
      ]
    },
    relCash: { saidasPagamentosCents: 34429 },
    summaryTxtFile: {
      summary: {
        controleRows: [
          { method: 'DINHEIRO', sistemaCents: 77526, informadoCents: 72445, diffCents: -5081 },
          { method: 'SANGRIA', sistemaCents: 10000, informadoCents: 10000, diffCents: 0 }
        ]
      }
    }
  });

  assert.equal(nov23Outflows.saidasPagamentosCents, 24429);
  assert.equal(nov23Outflows.sangriaIntermediariaCents, 10000);
  assert.equal(nov23Outflows.sangriaFechamentoCents, 72445);
  assert.equal(nov23Outflows.sangriaTotalTxtCents, 82445);
  assert.equal(nov23Outflows.relConfIncludesIntermediateSangria, true);
  assert.equal(nov23Outflows.caixaCegoDinheiro?.informadoCents, 72445);
  assert.equal(nov23Outflows.caixaCegoSangria?.sistemaCents, 10000);

  // Caso 20/11 (sem sangria intermediaria): não altera nada
  const nov20Outflows = classifyTxtDrawerOutflows({
    txtSum: {
      saidasPagamentosCents: 2538,
      sangriaCents: 75030,
      saidasDetalhadas: [
        { label: 'Baixa em Contas a Pagar Ref. 1920', amountCents: 2538, isSangria: false },
        { label: 'SANGRIA CX. RET', amountCents: 75030, isSangria: true }
      ]
    },
    relCash: { saidasPagamentosCents: 2538 }
  });
  assert.equal(nov20Outflows.saidasPagamentosCents, 2538);
  assert.equal(nov20Outflows.sangriaIntermediariaCents, 0);
  assert.equal(nov20Outflows.sangriaFechamentoCents, 75030);
  assert.equal(nov20Outflows.relConfIncludesIntermediateSangria, false);

  // Integração E2E 23/11: saldo em dinheiro real deve refletir 724,45 (-50,81) em vez de 824,45 (+49,19) e pendentes recebem devedor
  const result23 = runCashReconciliation({
    parsedFiles: [
      {
        fileType: 'pdv_vendas',
        status: 'ok',
        periodStart: '2026-11-23',
        periodEnd: '2026-11-23',
        rows: [
          { dateStr: '2026-11-23', timeStr: '12:00:00', category: 'dinheiro', paymentMethodRaw: 'DINHEIRO', amountCents: 42230, tableOrOrder: '001' },
          { dateStr: '2026-11-23', timeStr: '13:50:59', category: 'pendente', paymentMethodRaw: 'NOTA PENDENTE', amountCents: 18900, tableOrOrder: '007' },
          { dateStr: '2026-11-23', timeStr: '21:58:21', category: 'pendente', paymentMethodRaw: 'NOTA PENDENTE', amountCents: 450, tableOrOrder: '071' },
          { dateStr: '2026-11-23', timeStr: '22:01:00', category: 'pendente', paymentMethodRaw: 'NOTA PENDENTE', amountCents: 450, tableOrOrder: '068' }
        ],
        summary: {}
      },
      {
        fileType: 'rel_conferencia',
        status: 'ok',
        summary: {
          cashBlock: {
            fundoManhaCents: 69725,
            vendaDinheiroCents: 42230,
            fundoNoiteCents: 0,
            outrasEntradasCents: 0,
            sangriaManhaCents: 0,
            sangriaNoiteCents: 0,
            saidasPagamentosCents: 34429,
            outrasSaidasCents: 0
          },
          systemRows: { saldo_dinheiro: 77526, pendentes: 19800, pix: 0, cartao: 0 },
          realRows: {}
        }
      },
      {
        fileType: 'fechamento_txt',
        status: 'ok',
        summary: {
          referenceDate: '2026-11-23',
          fundoCaixaCents: 69725,
          saidasPagamentosCents: 24429,
          sangriaCents: 82445,
          saidasDetalhadas: [
            { label: 'SANGRIA', amountCents: 10000, isSangria: true },
            { label: 'Baixa em Contas a Pagar Ref. 1938 - Pao', amountCents: 1980, isSangria: false },
            { label: 'Baixa em Contas a Pagar Ref. 1939 - Bebidas', amountCents: 125, isSangria: false },
            { label: 'Baixa em Contas a Pagar Ref. 1940 - Mercadinho', amountCents: 9386, isSangria: false },
            { label: 'Baixa em Contas a Pagar Ref. 1941 - Carnes', amountCents: 12938, isSangria: false },
            { label: 'SANGRIA CX. RET', amountCents: 72445, isSangria: true }
          ],
          pendingDebtors: [
            { debtor: 'CLEITON FERREIRA (', amountCents: 18900 },
            { debtor: 'ALESSANDRO BURGUER', amountCents: 450 },
            { debtor: 'RONALDO BURGUERPLUS', amountCents: 450 }
          ]
        }
      },
      {
        fileType: 'fechamento_resumo_txt',
        status: 'ok',
        summary: {
          controleRows: [
            { method: 'DINHEIRO', sistemaCents: 77526, informadoCents: 72445, diffCents: -5081 },
            { method: 'SANGRIA', sistemaCents: 10000, informadoCents: 10000, diffCents: 0 }
          ]
        }
      }
    ],
    manualInputs: { cashCountedCents: 0 },
    formulaConfig: DEFAULT_FORMULA_CONFIG
  });

  const cashRow = result23.mirrorRows.find((r) => r.key === 'saldo_dinheiro');
  assert.equal(cashRow.systemCents, 77526);
  assert.equal(cashRow.realCents, 72445);
  assert.equal(cashRow.diffCents, -5081);

  assert.equal(result23.cashDrawerSummary.saidasPagamentosCents, 24429);
  assert.equal(result23.cashDrawerSummary.sangriaIntermediariaCents, 10000);
  assert.equal(result23.cashDrawerSummary.sangriaCents, 72445);
  assert.equal(result23.cashDrawerSummary.sangriaTotalTxtCents, 82445);
  assert.equal(result23.cashDrawerSummary.expectedTotalCents, 77526);
  assert.equal(result23.cashDrawerSummary.expectedAfterSangriaCents, 5081);

  const p189 = result23.systemItems.find((i) => i.category === 'pendente' && i.amountCents === 18900);
  const p450 = result23.systemItems.find((i) => i.category === 'pendente' && i.amountCents === 450);
  assert.equal(p189.metadata.debtorName, 'CLEITON FERREIRA (');
  assert.deepEqual(p450.metadata.debtorCandidates, ['ALESSANDRO BURGUER', 'RONALDO BURGUERPLUS']);
});

test('runCashReconciliation nunca inclui NOTA PENDENTE (fiado) em sugestões agrupadas N:1 ou trocas swapped_method', () => {
  const parsedFiles = [
    {
      fileType: 'pdv_vendas',
      status: 'ok',
      periodStart: '2026-11-26',
      periodEnd: '2026-11-26',
      rows: [
        // Reproduz exatamente o print: MESA 015 DEBITO (7,00) + MESA 030 NOTA PENDENTE (38,00) vs C6 Pay (45,00)
        { rowIndex: 1, numero: '015', modulo: 'MESA', origem: 'MESA', amountCents: 700, receivedCents: 700, recebidoEmBranco: false, changeCents: 0, formaPagto: 'CARTÃO', administradora: 'DEBITO', category: 'cartao', subType: 'debito', dateStr: '2026-11-26', timeStr: '13:38:00', secondsOfDay: 13 * 3600 + 38 * 60, operador: 'Op1', nomeMaquina: 'SERVIDOR' },
        { rowIndex: 2, numero: '030', modulo: 'MESA', origem: 'MESA', amountCents: 3800, receivedCents: 3800, recebidoEmBranco: false, changeCents: 0, formaPagto: 'NOTA PENDENTE', administradora: 'NOTA PENDENTE', category: 'pendente', subType: 'nota_pendente', dateStr: '2026-11-26', timeStr: '13:33:33', secondsOfDay: 13 * 3600 + 33 * 60 + 33, operador: 'Op1', nomeMaquina: 'SERVIDOR' },
        // Reproduz falso swapped_method 1:1 (25/11): MESA 075 NOTA PENDENTE (13,00) vs C6 Pay DEBITO (13,00)
        { rowIndex: 3, numero: '075', modulo: 'MESA', origem: 'MESA', amountCents: 1300, receivedCents: 1300, recebidoEmBranco: false, changeCents: 0, formaPagto: 'NOTA PENDENTE', administradora: 'NOTA PENDENTE', category: 'pendente', subType: 'nota_pendente', dateStr: '2026-11-26', timeStr: '22:07:38', secondsOfDay: 22 * 3600 + 7 * 60 + 38, operador: 'Op1', nomeMaquina: 'SERVIDOR' }
      ]
    },
    {
      fileType: 'adquirente_c6pay',
      status: 'ok',
      periodStart: '2026-11-26',
      periodEnd: '2026-11-26',
      rows: [
        { rowIndex: 1, source: 'c6pay', isApproved: true, category: 'cartao', subType: 'debito', description: 'C6 Pay DEBITO VISA', amountCents: 4500, feeCents: 0, netCents: 4500, dateStr: '2026-11-26', timeStr: '13:37:07', secondsOfDay: 13 * 3600 + 37 * 60 + 7 },
        { rowIndex: 2, source: 'c6pay', isApproved: true, category: 'cartao', subType: 'debito', description: 'C6 Pay DEBITO MASTERCARD', amountCents: 1300, feeCents: 0, netCents: 1300, dateStr: '2026-11-26', timeStr: '21:05:30', secondsOfDay: 21 * 3600 + 5 * 60 + 30 }
      ]
    }
  ];

  const res = runCashReconciliation({ parsedFiles, formulaConfig: DEFAULT_FORMULA_CONFIG });

  const anyPendenteInSuggestions = res.suggestions.some((s) =>
    (s.systemItems || []).some((it) => it.category === 'pendente')
  );
  assert.equal(anyPendenteInSuggestions, false);
  assert.equal(res.suggestions.some((s) => s.reasonType === 'grouped_n_to_1' && s.amountCents === 4500), false);
  assert.equal(res.suggestions.some((s) => s.reasonType === 'swapped_method' && s.amountCents === 1300), false);

  // Pendentes continuam contabilizados no espelho e nunca vão para Faltas digitais
  assert.equal(res.mirrorRows.find((r) => r.key === 'pendentes')?.systemCents, 5100);
  assert.equal(res.missingInBank.some((m) => m.category === 'pendente'), false);

  // Caso raro de erro operacional: se o usuário mover manualmente o pendente para Cartão, ele passa a conciliar normalmente
  const pend13 = res.systemItems.find((s) => s.category === 'pendente' && s.amountCents === 1300);
  const reclassified = runCashReconciliation({
    parsedFiles,
    formulaConfig: DEFAULT_FORMULA_CONFIG,
    manualResolutions: [{ action: 'reclassify_system', systemIds: [pend13.id], targetCategory: 'cartao' }]
  });
  assert.equal(reclassified.matchedPairs.some((m) => m.amountCents === 1300), true);
  assert.equal(reclassified.mirrorRows.find((r) => r.key === 'pendentes')?.systemCents, 3800);
});

test('runCashReconciliation isola final.txt de outra data (24/11 R$ 423,28) no caixa de 25/11 (R$ 336,38), preserva Dinheiro do Caixa Cego (R$ 330,10) e valida divergências cruzadas', () => {
  // Cenário real de 25/11/2026 onde final.txt de 24/11/2026 foi anexado por engano
  const result25 = runCashReconciliation({
    parsedFiles: [
      {
        fileType: 'pdv_vendas',
        fileName: 'PlanilhaRecebimento.xlsx',
        status: 'ok',
        periodStart: '2026-11-25',
        periodEnd: '2026-11-25',
        rows: [
          { rowIndex: 1, numero: '001', modulo: 'MESA', origem: 'MESA', amountCents: 1700, receivedCents: 1700, formaPagto: 'NOTA PENDENTE', administradora: 'NOTA PENDENTE', category: 'pendente', subType: 'nota_pendente', dateStr: '2026-11-25', timeStr: '11:33:08', secondsOfDay: 41588 },
          { rowIndex: 2, numero: '007', modulo: 'MESA', origem: 'MESA', amountCents: 31938, receivedCents: 31938, formaPagto: 'NOTA PENDENTE', administradora: 'NOTA PENDENTE', category: 'pendente', subType: 'nota_pendente', dateStr: '2026-11-25', timeStr: '14:05:45', secondsOfDay: 50745 },
          { rowIndex: 3, numero: '010', modulo: 'MESA', origem: 'MESA', amountCents: 22807, receivedCents: 22807, formaPagto: 'DINHEIRO', administradora: 'DINHEIRO', category: 'dinheiro', subType: 'dinheiro', dateStr: '2026-11-25', timeStr: '15:00:00', secondsOfDay: 54000 }
        ],
        summary: {}
      },
      {
        fileType: 'rel_conferencia',
        fileName: 'RelConferencia.xlsx',
        status: 'ok',
        periodStart: '25 Nov',
        periodEnd: '25 Nov',
        summary: {
          headerLabel: '25 Nov',
          parsedCategoryCount: 10,
          cashBlock: {
            fundoManhaCents: 21585,
            vendaDinheiroCents: 22807,
            fundoNoiteCents: 0,
            outrasEntradasCents: 10000,
            sangriaManhaCents: 0,
            sangriaNoiteCents: 0,
            saidasPagamentosCents: 11673,
            outrasSaidasCents: 0
          },
          systemRows: {
            saldo_dinheiro: 42719,
            cartao: 329010,
            pix: 125552,
            pendentes: 33638,
            ifood: 0,
            ticket: 0,
            pago_online: 0,
            sem_bandeira: 0,
            outros: 0
          },
          realRows: {}
        }
      },
      {
        fileType: 'fechamento_resumo_txt',
        fileName: 'CAIXA_CEGO_25-11-2026_230638000.txt',
        status: 'ok',
        periodStart: '2026-11-25',
        periodEnd: '2026-11-25',
        summary: {
          storeName: 'BURGUER PLUS',
          operatorName: 'MARCELA',
          pendentesCents: 33638,
          descontosCents: 7566,
          consumoInternoCents: 39200,
          pagamentoFornecedoresCents: 11673,
          controleRows: [
            { method: 'DINHEIRO', sistemaCents: 42719, informadoCents: 33010, diffCents: -9709 },
            { method: 'PENDENTE', sistemaCents: 33638, informadoCents: 33638, diffCents: 0 }
          ]
        }
      },
      {
        fileType: 'fechamento_txt',
        fileName: 'final.txt',
        status: 'ok',
        periodStart: '2026-11-24',
        periodEnd: '2026-11-24',
        summary: {
          startDate: '2026-11-24',
          endDate: '2026-11-24',
          operatorName: 'RONALDO',
          fundoCaixaCents: 72445,
          saidasPagamentosCents: 16662,
          sangriaCents: 66585,
          notaPendenteCents: 42328,
          pendingDebtors: [
            { debtor: 'ALESSANDRO BURGUER', amountCents: 200 },
            { debtor: 'CLEITON FERREIRA (', amountCents: 27200 },
            { debtor: 'DAVID BURGUERPLUS', amountCents: 1290 },
            { debtor: 'JULIA GERENTE BURGU', amountCents: 800 },
            { debtor: 'KARINA BURGUER', amountCents: 1500 },
            { debtor: 'KARYN BURGUER', amountCents: 4900 },
            { debtor: 'MARCIO (AMIGO DO JO', amountCents: 4790 },
            { debtor: 'RONALDO BURGUERPLUS', amountCents: 1648 }
          ],
          saidasDetalhadas: [
            { label: 'SANGRIA', amountCents: 45000, isSangria: true },
            { label: 'SANGRIA CX. RET', amountCents: 21585, isSangria: true }
          ]
        }
      }
    ],
    manualInputs: { cashCountedCents: 0, categoryRealOverrides: { pendentes: 33638 } },
    formulaConfig: DEFAULT_FORMULA_CONFIG
  });

  assert.equal(result25.referenceDate, '2026-11-25');
  assert.equal(result25.operatorName, 'MARCELA');
  assert.equal(result25.financialMetrics.pendingDebtors.length, 0);
  assert.equal(result25.periodDiagnostics.quarantinedSystemFiles?.length, 1);
  assert.equal(result25.periodDiagnostics.quarantinedSystemFiles[0].fileName, 'final.txt');
  assert.equal(result25.periodDiagnostics.quarantinedSystemFiles[0].pendingCents, 42328);

  const wrongSysWarn = result25.periodDiagnostics.validationWarnings.find((w) => w.code === 'wrong_day_system_file');
  assert.ok(wrongSysWarn);
  assert.equal(wrongSysWarn.severity, 'error');
  assert.match(wrongSysWarn.message, /24\/11\/2026/);
  assert.match(wrongSysWarn.message, /423,28/);

  // Dinheiro deve usar os R$ 330,10 do CAIXA_CEGO de 25/11 em vez dos R$ 215,85 do final.txt de 24/11
  const cashRow = result25.mirrorRows.find((r) => r.key === 'saldo_dinheiro');
  assert.equal(cashRow.systemCents, 42719);
  assert.equal(cashRow.realCents, 33010);
  assert.equal(cashRow.diffCents, -9709);

  // Caso um TXT do MESMO dia tenha soma de devedores pendentes divergente do PDV, deve alertar pending_totals_mismatch
  const sameDayMismatch = runCashReconciliation({
    parsedFiles: [
      {
        fileType: 'pdv_vendas',
        fileName: 'PlanilhaRecebimento.xlsx',
        status: 'ok',
        periodStart: '2026-11-25',
        periodEnd: '2026-11-25',
        rows: [
          { rowIndex: 1, numero: '001', modulo: 'MESA', origem: 'MESA', amountCents: 33638, receivedCents: 33638, formaPagto: 'NOTA PENDENTE', administradora: 'NOTA PENDENTE', category: 'pendente', subType: 'nota_pendente', dateStr: '2026-11-25', timeStr: '11:33:08', secondsOfDay: 41588 }
        ],
        summary: {}
      },
      {
        fileType: 'fechamento_txt',
        fileName: 'final_25.txt',
        status: 'ok',
        periodStart: '2026-11-25',
        periodEnd: '2026-11-25',
        summary: {
          startDate: '2026-11-25',
          endDate: '2026-11-25',
          notaPendenteCents: 42328,
          pendingDebtors: [{ debtor: 'CLIENTE TESTE', amountCents: 42328 }]
        }
      }
    ],
    formulaConfig: DEFAULT_FORMULA_CONFIG
  });
  const pendWarn = sameDayMismatch.periodDiagnostics.validationWarnings.find((w) => w.code === 'pending_totals_mismatch');
  assert.ok(pendWarn);
  assert.equal(pendWarn.severity, 'error');
});

test('runCashReconciliation silently normalizes multi-day PDV/acquirer/OFX exports (days 01..10) to day 05 and preserves timestamp-less C6Pay/OFX rows', () => {
  const multiDayPdv = {
    fileType: 'pdv_vendas',
    fileName: 'PlanilhaRecebimento_01_a_10.xlsx',
    status: 'ok',
    periodStart: '2026-11-01',
    periodEnd: '2026-11-10',
    rows: [
      { rowIndex: 1, numero: '100', modulo: 'MESA', origem: 'MESA', amountCents: 9900, receivedCents: 9900, formaPagto: 'CARTAO', administradora: 'CREDITO', category: 'cartao', subType: 'credito', dateStr: '2026-11-01', timeStr: '12:00:00', secondsOfDay: 43200 },
      { rowIndex: 2, numero: '105', modulo: 'MESA', origem: 'MESA', amountCents: 8500, receivedCents: 8500, formaPagto: 'CARTAO', administradora: 'CREDITO', category: 'cartao', subType: 'credito', dateStr: '2026-11-05', timeStr: '12:30:00', secondsOfDay: 45000 },
      { rowIndex: 3, numero: '106', modulo: 'DELIVERY', origem: 'DELIVERY', amountCents: 4500, receivedCents: 4500, formaPagto: 'PIX', administradora: 'PIX', category: 'pix', subType: 'pix', dateStr: '2026-11-05', timeStr: '13:00:00', secondsOfDay: 46800 },
      { rowIndex: 4, numero: '110', modulo: 'MESA', origem: 'MESA', amountCents: 7700, receivedCents: 7700, formaPagto: 'PIX', administradora: 'PIX', category: 'pix', subType: 'pix', dateStr: '2026-11-10', timeStr: '19:00:00', secondsOfDay: 68400 }
    ]
  };
  const relConf05 = {
    fileType: 'rel_conferencia',
    fileName: 'RelConferencia_05_11.xlsx',
    status: 'ok',
    periodStart: '05/11/2026',
    periodEnd: '05/11/2026',
    summary: {
      headerLabel: '05/11/2026',
      parsedCategoryCount: 2,
      cashBlock: {},
      systemRows: { cartao: 8500, pix: 4500 },
      realRows: {}
    }
  };
  // Simula C6Pay Resumido e OFX sem granularidade de horário (timeStr vazio ou 00:00:00 em todo arquivo)
  const c6ResumidoRange = {
    fileType: 'adquirente_c6pay',
    fileName: 'Relatorio-Vendas-C6Pay_Resumido.xlsx',
    status: 'ok',
    periodStart: '2026-11-01',
    periodEnd: '2026-11-10',
    rows: [
      { rowIndex: 1, source: 'c6pay', isApproved: true, category: 'cartao', subType: 'credito', amountCents: 9900, netCents: 9700, feeCents: 200, dateStr: '2026-11-01', timeStr: '', secondsOfDay: 0, hasTime: false },
      { rowIndex: 2, source: 'c6pay', isApproved: true, category: 'cartao', subType: 'credito', amountCents: 8500, netCents: 8300, feeCents: 200, dateStr: '2026-11-05', timeStr: '00:00:00', secondsOfDay: 0, hasTime: true },
      { rowIndex: 3, source: 'c6pay', isApproved: true, category: 'cartao', subType: 'debito', amountCents: 3000, netCents: 2950, feeCents: 50, dateStr: '2026-11-10', timeStr: '00:00:00', secondsOfDay: 0, hasTime: true }
    ]
  };
  const ofxRangeNoTime = {
    fileType: 'extrato_ofx',
    fileName: 'Extrato_01_a_10.ofx',
    status: 'ok',
    periodStart: '2026-11-01',
    periodEnd: '2026-11-10',
    rows: [
      { source: 'ofx', ofxClass: 'pix_cliente', category: 'pix', amountCents: 4500, dateStr: '2026-11-05', timeStr: '00:00:00', secondsOfDay: 0, hasTime: false },
      { source: 'ofx', ofxClass: 'pix_cliente', category: 'pix', amountCents: 7700, dateStr: '2026-11-10', timeStr: '00:00:00', secondsOfDay: 0, hasTime: false }
    ]
  };

  const res = runCashReconciliation({
    parsedFiles: [multiDayPdv, relConf05, c6ResumidoRange, ofxRangeNoTime],
    formulaConfig: DEFAULT_FORMULA_CONFIG
  });

  assert.equal(res.referenceDate, '2026-11-05');
  assert.equal(res.systemTotalCents, 13000, 'PDV multi-dias deve ser normalizado apenas para a competência 05/11 (8500 + 4500)');
  assert.equal(res.realTotalCents, 13000, 'C6Pay Resumido e OFX sem horário intra-dia de 05/11 NÃO devem ser descartados por preOpeningCutoffSec');
  assert.equal(res.diffTotalCents, 0);
  const codes = res.periodDiagnostics.validationWarnings.map((w) => w.code);
  assert.equal(codes.includes('multi_day_filtered'), false);
  assert.equal(codes.includes('wrong_day_real_file'), false);
  assert.equal(codes.includes('wrong_day_system_file'), false);

  // Arquivo realmente sem nenhum dado do dia 05/11 deve continuar avisando
  const emptyDayRede = {
    fileType: 'adquirente_rede',
    fileName: 'Rede_01_a_03.xlsx',
    status: 'ok',
    periodStart: '2026-11-01',
    periodEnd: '2026-11-03',
    rows: [
      { rowIndex: 1, source: 'rede', isApproved: true, category: 'cartao', subType: 'credito', amountCents: 5000, netCents: 4900, dateStr: '2026-11-02', timeStr: '12:00:00', secondsOfDay: 43200 }
    ]
  };
  const resMissingDay = runCashReconciliation({
    parsedFiles: [multiDayPdv, relConf05, c6ResumidoRange, ofxRangeNoTime, emptyDayRede],
    formulaConfig: DEFAULT_FORMULA_CONFIG
  });
  assert.ok(
    resMissingDay.periodDiagnostics.validationWarnings.some((w) => w.code === 'wrong_day_real_file' && w.fileName !== '' && w.message.includes('Rede_01_a_03.xlsx')),
    'Arquivo sem nenhum lançamento do dia de competência deve gerar alerta wrong_day_real_file'
  );
});

test('auditoria de rotina esperada alerta falta de relatório salvo (2 C6 + 1 Rede), arquivo com R$ 0,00 na data e C6Pay Resumido', () => {
  const routineProfile = {
    version: 1,
    updatedAt: '2026-11-26T16:00:00Z',
    banks: {
      banco_336: {
        bankKey: 'banco_336',
        bankCode: '336',
        bankLabel: 'Banco C6',
        acctLast4: '0726',
        seenCount: 5,
        lastSeenDate: '2026-11-25',
        enabled: true
      }
    },
    reports: {
      adquirente_rede: { fileType: 'adquirente_rede', seenCount: 5, lastSeenDate: '2026-11-25', enabled: true },
      adquirente_c6pay: { fileType: 'adquirente_c6pay', seenCount: 4, lastSeenDate: '2026-11-25', enabled: true }
    }
  };

  const pdvFile = {
    fileType: 'pdv_vendas',
    fileName: 'PlanilhaRecebimento.xlsx',
    status: 'ok',
    periodStart: '2026-11-24',
    periodEnd: '2026-11-24',
    rows: [
      { category: 'cartao', methodRaw: 'CREDITO', dateStr: '2026-11-24', timeStr: '11:00:00', secondsOfDay: 39600, amountCents: 10000 },
      { category: 'cartao', methodRaw: 'DEBITO', dateStr: '2026-11-24', timeStr: '12:00:00', secondsOfDay: 43200, amountCents: 97519 },
      { category: 'pix', methodRaw: 'PIX', dateStr: '2026-11-24', timeStr: '13:00:00', secondsOfDay: 46800, amountCents: 5000 }
    ]
  };
  const ofxC6 = {
    fileType: 'extrato_ofx',
    fileName: 'Extrato_C6_24.ofx',
    status: 'ok',
    periodStart: '2026-11-24',
    periodEnd: '2026-11-24',
    summary: { bankKey: 'banco_336', bankCode: '336', bankLabel: 'Banco C6', acctLast4: '0726' },
    rows: [
      { source: 'ofx', ofxClass: 'pix_cliente', category: 'pix', bankKey: 'banco_336', bankCode: '336', bankLabel: 'Banco C6', acctLast4: '0726', dateStr: '2026-11-24', timeStr: '13:00:00', secondsOfDay: 46800, amountCents: 5000, hasTime: true }
    ]
  };
  const redeFile = {
    fileType: 'adquirente_rede',
    fileName: 'Rede_24.csv',
    status: 'ok',
    periodStart: '2026-11-24',
    periodEnd: '2026-11-24',
    rows: [
      { rowIndex: 1, source: 'rede', isApproved: true, category: 'cartao', subType: 'credito', amountCents: 10000, netCents: 9700, dateStr: '2026-11-24', timeStr: '11:00:00', secondsOfDay: 39600 }
    ]
  };

  // Cenário 1: Mandou Rede + Banco C6, mas faltou Maquininha C6 Pay esperada na rotina
  const missingC6pRes = runCashReconciliation({
    parsedFiles: [pdvFile, ofxC6, redeFile],
    formulaConfig: DEFAULT_FORMULA_CONFIG,
    companyRoutineProfile: routineProfile
  });
  const missingC6pWarn = missingC6pRes.periodDiagnostics.validationWarnings.find((w) => w.code === 'missing_routine_report');
  assert.ok(missingC6pWarn, 'Deve alertar quando C6 Pay salva na rotina não for enviada mesmo tendo Rede');
  assert.match(missingC6pWarn.title + ' ' + missingC6pWarn.message, /C6 Pay/i);
  assert.equal(missingC6pWarn.severity, 'error');

  // Cenário 2: Arquivo C6 Pay enviado no dia mas sem NENHUM valor válido aprovado (R$ 0,00 em 24/11)
  const zeroC6PayFile = {
    fileType: 'adquirente_c6pay',
    fileName: 'C6Pay_Negadas.xlsx',
    status: 'ok',
    periodStart: '2026-11-24',
    periodEnd: '2026-11-24',
    rows: [
      { rowIndex: 1, source: 'c6pay', isApproved: false, statusRaw: 'Negada', category: 'cartao', subType: 'credito', amountCents: 97519, netCents: 0, dateStr: '2026-11-24', timeStr: '12:00:00', secondsOfDay: 43200, hasTime: true }
    ]
  };
  const zeroRes = runCashReconciliation({
    parsedFiles: [pdvFile, ofxC6, redeFile, zeroC6PayFile],
    formulaConfig: DEFAULT_FORMULA_CONFIG,
    companyRoutineProfile: routineProfile
  });
  const zeroWarn = zeroRes.periodDiagnostics.validationWarnings.find((w) => w.code === 'zero_value_date_file');
  assert.ok(zeroWarn, 'Arquivo com linhas na data porém R$ 0,00 em vendas aprovadas/recebimentos deve emitir zero_value_date_file');
  assert.equal(zeroWarn.severity, 'error');
  assert.match(zeroWarn.message, /C6Pay_Negadas\.xlsx/);

  // Cenário 3: Mandou C6Pay_Resumido agrupado com R$ 975,19 em cartões e R$ 182,50 de PIX agrupado (já coberto pelo OFX)
  const resumidoC6PayFile = {
    fileType: 'adquirente_c6pay',
    fileName: 'Relatorio-Vendas-C6Pay_Resumido.xlsx',
    status: 'ok',
    periodStart: '2026-11-24',
    periodEnd: '2026-11-24',
    summary: { isSummaryReport: true },
    rows: [
      { rowIndex: 1, source: 'c6pay', isApproved: true, category: 'cartao', subType: 'debito', amountCents: 97519, netCents: 96000, dateStr: '2026-11-24', timeStr: '', secondsOfDay: 0, hasTime: false },
      { rowIndex: 2, source: 'c6pay', isApproved: true, category: 'pix', subType: 'pix', amountCents: 18250, netCents: 18250, dateStr: '2026-11-24', timeStr: '', secondsOfDay: 0, hasTime: false }
    ]
  };
  const resumidoRes = runCashReconciliation({
    parsedFiles: [pdvFile, ofxC6, redeFile, resumidoC6PayFile],
    formulaConfig: DEFAULT_FORMULA_CONFIG,
    companyRoutineProfile: routineProfile
  });
  const cartaoRow = resumidoRes.mirrorRows.find((r) => r.key === 'cartao');
  const pixRow = resumidoRes.mirrorRows.find((r) => r.key === 'pix');
  assert.equal(cartaoRow.realCents, 107519, 'Cartões devem somar Rede + C6Pay Resumido');
  assert.equal(pixRow.realCents, 5000, 'PIX agrupado do C6Pay Resumido não deve duplicar sobre o extrato OFX presente');
  assert.ok(
    resumidoRes.periodDiagnostics.validationWarnings.some((w) => w.code === 'summary_acquirer_file'),
    'C6Pay Resumido deve alertar operador para enviar o modelo Detalhado'
  );
});

test('runCashReconciliation detects Delivery Dinheiro orders matching drawer shortage and applies Dinheiro -> Pendente reclassification', () => {
  const pdvFile = {
    fileType: 'pdv_vendas',
    status: 'ok',
    periodStart: '2026-11-25',
    periodEnd: '2026-11-25',
    rows: [
      { rowIndex: 1, numero: '42', modulo: 'DELIVERY', origem: 'DELIVERY', amountCents: 9709, receivedCents: 9709, recebidoEmBranco: false, changeCents: 0, formaPagto: 'DINHEIRO', administradora: '', category: 'dinheiro', subType: 'dinheiro', dateStr: '2026-11-25', timeStr: '20:15:00', secondsOfDay: 72900, operador: 'MARCELA', nomeMaquina: 'CAIXA' },
      { rowIndex: 2, numero: '10', modulo: 'MESA', origem: 'MESA', amountCents: 5000, receivedCents: 5000, recebidoEmBranco: false, changeCents: 0, formaPagto: 'DINHEIRO', administradora: '', category: 'dinheiro', subType: 'dinheiro', dateStr: '2026-11-25', timeStr: '19:10:00', secondsOfDay: 69000, operador: 'MARCELA', nomeMaquina: 'CAIXA' },
      { rowIndex: 3, numero: '15', modulo: 'DELIVERY', origem: 'DELIVERY', amountCents: 33638, receivedCents: 33638, recebidoEmBranco: false, changeCents: 0, formaPagto: 'NOTA PENDENTE', administradora: '', category: 'pendente', subType: 'pendente', dateStr: '2026-11-25', timeStr: '21:00:00', secondsOfDay: 75600, operador: 'MARCELA', nomeMaquina: 'CAIXA' }
    ]
  };
  const relConf = {
    fileType: 'rel_conferencia',
    status: 'ok',
    periodStart: '2026-11-25',
    periodEnd: '2026-11-25',
    summary: {
      systemRows: {
        saldo_dinheiro: 42719,
        cartao: 0,
        pendentes: 33638,
        pix: 0
      },
      realRows: {
        saldo_dinheiro: 33010
      },
      cashBlock: {
        fundoManhaCents: 28010,
        vendaDinheiroCents: 14709,
        saidasPagamentosCents: 0,
        sangriaManhaCents: 0,
        sangriaNoiteCents: 0,
        outrasSaidasCents: 0,
        outrasEntradasCents: 0,
        fundoNoiteCents: 0
      }
    }
  };

  // Falta física na gaveta: 330,10 - 427,19 = -97,09 (-9709 cents), idêntica ao Delivery #42 em Dinheiro
  const before = runCashReconciliation({
    parsedFiles: [pdvFile, relConf],
    formulaConfig: DEFAULT_FORMULA_CONFIG,
    manualInputs: {
      cashCountedCents: 33010,
      cashDrawerZeroConfirmed: false,
      categoryRealOverrides: { pendentes: 33638 },
      pendentesAutoSynced: true
    }
  });

  const deliveryItem = before.systemItems.find((s) => s.referenceCode === '42');
  assert.ok(deliveryItem);

  const cashToPending = before.suggestions.find((s) => s.reasonType === 'cash_to_pending');
  assert.ok(cashToPending, 'Deve sugerir pedido Delivery em Dinheiro como provável Nota Pendente quando bate com falta na gaveta');
  assert.equal(cashToPending.suggestedTargetCategory, 'pendente');
  assert.equal(cashToPending.similarityPct, 100);
  assert.deepEqual(cashToPending.systemIds, [deliveryItem.id]);

  // Ao reclassificar o pedido #42 de dinheiro -> pendente, a falta no dinheiro zera (-97,09 -> 0) e pendentes sobe +97,09
  const after = runCashReconciliation({
    parsedFiles: [pdvFile, relConf],
    formulaConfig: DEFAULT_FORMULA_CONFIG,
    manualInputs: {
      cashCountedCents: 33010,
      cashDrawerZeroConfirmed: false,
      categoryRealOverrides: { pendentes: 33638 },
      pendentesAutoSynced: true
    },
    manualResolutions: [{ action: 'reclassify_system', systemIds: [deliveryItem.id], targetCategory: 'pendente' }]
  });

  const rowDin = after.mirrorRows.find((r) => r.key === 'saldo_dinheiro');
  const rowPend = after.mirrorRows.find((r) => r.key === 'pendentes');
  assert.equal(rowDin.systemCents, 33010);
  assert.equal(rowDin.diffCents, 0);
  assert.equal(rowPend.systemCents, 43347);
  assert.equal(after.suggestions.filter((s) => s.reasonType === 'cash_to_pending').length, 0);
});

test('runCashReconciliation suggests high-similarity Dinheiro candidates for shortages, 2-order Delivery sums, surpluses, and extraInBank', () => {
  // 1) Alta semelhança aproximada com falta na gaveta (-100,00 vs Delivery 95,00) e soma de 2 Delivery (52,09 + 45,00 = 97,09)
  const pdvApprox = {
    fileType: 'pdv_vendas',
    status: 'ok',
    periodStart: '2026-11-25',
    periodEnd: '2026-11-25',
    rows: [
      { rowIndex: 1, numero: '101', modulo: 'DELIVERY', origem: 'DELIVERY', amountCents: 9500, receivedCents: 9500, recebidoEmBranco: false, changeCents: 0, formaPagto: 'DINHEIRO', administradora: '', category: 'dinheiro', subType: 'dinheiro', dateStr: '2026-11-25', timeStr: '19:30:00', secondsOfDay: 70200, operador: 'Op1', nomeMaquina: 'CX1' },
      { rowIndex: 2, numero: '102', modulo: 'MESA', origem: 'MESA', amountCents: 2000, receivedCents: 2000, recebidoEmBranco: false, changeCents: 0, formaPagto: 'DINHEIRO', administradora: '', category: 'dinheiro', subType: 'dinheiro', dateStr: '2026-11-25', timeStr: '18:00:00', secondsOfDay: 64800, operador: 'Op1', nomeMaquina: 'CX1' }
    ]
  };
  const approxRes = runCashReconciliation({
    parsedFiles: [pdvApprox],
    formulaConfig: DEFAULT_FORMULA_CONFIG,
    manualInputs: { cashCountedCents: 1500, cashDrawerZeroConfirmed: false }
  });
  const approxItem = approxRes.systemItems.find((s) => s.referenceCode === '101');
  const approxSug = approxRes.suggestions.find(
    (s) => s.reasonType === 'cash_to_pending' && s.systemIds.includes(approxItem?.id)
  );
  assert.ok(approxSug, 'Deve sugerir Delivery R$ 95,00 por alta semelhança (95%) contra falta de -R$ 100,00');
  assert.ok(approxSug.similarityPct >= 90);

  // 1B) Soma de 2 pedidos Delivery em Dinheiro (52,09 + 45,00 = 97,09) explicando falta de -97,09
  const pdvPair = {
    fileType: 'pdv_vendas',
    status: 'ok',
    periodStart: '2026-11-25',
    periodEnd: '2026-11-25',
    rows: [
      { rowIndex: 1, numero: '111', modulo: 'DELIVERY', origem: 'DELIVERY', amountCents: 5209, receivedCents: 5209, recebidoEmBranco: false, changeCents: 0, formaPagto: 'DINHEIRO', administradora: '', category: 'dinheiro', subType: 'dinheiro', dateStr: '2026-11-25', timeStr: '19:40:00', secondsOfDay: 70800, operador: 'Op1', nomeMaquina: 'CX1' },
      { rowIndex: 2, numero: '112', modulo: 'DELIVERY', origem: 'DELIVERY', amountCents: 4500, receivedCents: 4500, recebidoEmBranco: false, changeCents: 0, formaPagto: 'DINHEIRO', administradora: '', category: 'dinheiro', subType: 'dinheiro', dateStr: '2026-11-25', timeStr: '20:05:00', secondsOfDay: 72300, operador: 'Op1', nomeMaquina: 'CX1' },
      { rowIndex: 3, numero: '113', modulo: 'MESA', origem: 'MESA', amountCents: 3000, receivedCents: 3000, recebidoEmBranco: false, changeCents: 0, formaPagto: 'DINHEIRO', administradora: '', category: 'dinheiro', subType: 'dinheiro', dateStr: '2026-11-25', timeStr: '18:30:00', secondsOfDay: 66600, operador: 'Op1', nomeMaquina: 'CX1' }
    ]
  };
  const pairRes = runCashReconciliation({
    parsedFiles: [pdvPair],
    formulaConfig: DEFAULT_FORMULA_CONFIG,
    manualInputs: { cashCountedCents: 3000, cashDrawerZeroConfirmed: false }
  });
  const pairSug = pairRes.suggestions.find((s) => s.reasonType === 'cash_to_pending' && s.systemIds.length === 2);
  assert.ok(pairSug, 'Deve sugerir soma de 2 pedidos Delivery (52,09 + 45,00) quando explica 100% a falta de -R$ 97,09');
  assert.equal(pairSug.amountCents, 9709);
  assert.equal(pairSug.similarityPct, 100);

  // 2) Sobra no banco (PIX R$ 73,50) com alta semelhança contra venda Delivery em Dinheiro (R$ 75,00) + sobra física +60,00 vs Pendente 60,00
  const pdvSimilarity = {
    fileType: 'pdv_vendas',
    status: 'ok',
    periodStart: '2026-11-25',
    periodEnd: '2026-11-25',
    rows: [
      { rowIndex: 1, numero: '201', modulo: 'DELIVERY', origem: 'DELIVERY', amountCents: 7500, receivedCents: 7500, recebidoEmBranco: false, changeCents: 0, formaPagto: 'DINHEIRO', administradora: '', category: 'dinheiro', subType: 'dinheiro', dateStr: '2026-11-25', timeStr: '20:00:00', secondsOfDay: 72000, operador: 'Op1', nomeMaquina: 'CX1' },
      { rowIndex: 2, numero: '202', modulo: 'DELIVERY', origem: 'DELIVERY', amountCents: 6000, receivedCents: 6000, recebidoEmBranco: false, changeCents: 0, formaPagto: 'NOTA PENDENTE', administradora: '', category: 'pendente', subType: 'pendente', dateStr: '2026-11-25', timeStr: '20:10:00', secondsOfDay: 72600, operador: 'Op1', nomeMaquina: 'CX1' }
    ]
  };
  const ofxExtra = {
    fileType: 'extrato_ofx',
    status: 'ok',
    periodStart: '2026-11-25',
    periodEnd: '2026-11-25',
    rows: [
      { rowIndex: 1, source: 'ofx', ofxClass: 'pix_cliente', isCredit: true, isPdvEligible: true, category: 'pix', subType: 'pix', amountCents: 7350, description: 'PIX CLIENTE', dateStr: '2026-11-25', timeStr: '20:02:00', secondsOfDay: 72120, hasTime: true }
    ]
  };
  // Gaveta tem R$ 135,00 contra R$ 75,00 em Dinheiro esperado (+R$ 60,00 de sobra!) -> bate com Pendente R$ 60,00
  const simRes = runCashReconciliation({
    parsedFiles: [pdvSimilarity, ofxExtra],
    formulaConfig: DEFAULT_FORMULA_CONFIG,
    manualInputs: { cashCountedCents: 13500, cashDrawerZeroConfirmed: false }
  });
  const cashSim = simRes.suggestions.find((s) => s.reasonType === 'cash_similarity');
  assert.ok(cashSim, 'Deve sugerir vínculo de alta semelhança entre venda Dinheiro (R$ 75,00) e sobra PIX (R$ 73,50)');
  assert.equal(cashSim.suggestedTargetCategory, 'pix');
  assert.ok(cashSim.similarityPct >= 95);

  const surplusCash = simRes.suggestions.find((s) => s.reasonType === 'surplus_to_cash');
  assert.ok(surplusCash, 'Deve sugerir pedido Pendente R$ 60,00 como possível Dinheiro quando há sobra física de +R$ 60,00');
  assert.equal(surplusCash.suggestedTargetCategory, 'dinheiro');
});

test('25/11 lessons: suppresses false cash_drawer_txt_hint when Sangria covers TXT, avoids Pendentes error after reclassify_system, flags Delivery+Mesa mix on N:1 and surfaces high_similarity digital matches (84,64 vs 74,71 & 38 vs 45)', () => {
  const pdv25 = {
    fileType: 'pdv_vendas',
    fileName: 'PlanilhaRecebimento_25_11.xlsx',
    status: 'ok',
    periodStart: '2026-11-25',
    periodEnd: '2026-11-25',
    rows: [
      { rowIndex: 1, numero: '1', modulo: 'DELIVERY', origem: 'DELIVERY', amountCents: 9700, receivedCents: 9700, recebidoEmBranco: false, changeCents: 0, formaPagto: 'DINHEIRO', administradora: '', category: 'dinheiro', subType: 'dinheiro', dateStr: '2026-11-25', timeStr: '12:15:00', secondsOfDay: 44100, operador: 'MARCELA', nomeMaquina: 'CX1' },
      { rowIndex: 2, numero: '10', modulo: 'MESA', origem: 'MESA', amountCents: 33019 - 9700 + 11673 - 21585 - 10000, receivedCents: 33019 - 9700 + 11673 - 21585 - 10000, recebidoEmBranco: false, changeCents: 0, formaPagto: 'DINHEIRO', administradora: '', category: 'dinheiro', subType: 'dinheiro', dateStr: '2026-11-25', timeStr: '14:00:00', secondsOfDay: 50400, operador: 'MARCELA', nomeMaquina: 'CX1' },
      { rowIndex: 3, numero: '99', modulo: 'MESA', origem: 'MESA', amountCents: 33638, receivedCents: 33638, recebidoEmBranco: false, changeCents: 0, formaPagto: 'NOTA PENDENTE', administradora: 'NOTA PENDENTE', category: 'pendente', subType: 'pendente', dateStr: '2026-11-25', timeStr: '11:30:00', secondsOfDay: 41400, operador: 'MARCELA', nomeMaquina: 'CX1' },
      { rowIndex: 4, numero: '9', modulo: 'DELIVERY', origem: 'DELIVERY', amountCents: 3800, receivedCents: 3800, recebidoEmBranco: false, changeCents: 0, formaPagto: 'CARTÃO', administradora: 'DEBITO', category: 'cartao', subType: 'debito', dateStr: '2026-11-25', timeStr: '13:16:47', secondsOfDay: 13 * 3600 + 16 * 60 + 47, operador: 'MARCELA', nomeMaquina: 'CX1' },
      { rowIndex: 5, numero: '015', modulo: 'MESA', origem: 'MESA', amountCents: 700, receivedCents: 700, recebidoEmBranco: false, changeCents: 0, formaPagto: 'CARTÃO', administradora: 'DEBITO', category: 'cartao', subType: 'debito', dateStr: '2026-11-25', timeStr: '13:38:00', secondsOfDay: 13 * 3600 + 38 * 60, operador: 'MARCELA', nomeMaquina: 'CX1' },
      { rowIndex: 6, numero: '015', modulo: 'MESA', origem: 'MESA', amountCents: 8464, receivedCents: 8464, recebidoEmBranco: false, changeCents: 0, formaPagto: 'CARTÃO', administradora: 'PIX', category: 'pix', subType: 'pix', dateStr: '2026-11-25', timeStr: '21:47:42', secondsOfDay: 21 * 3600 + 47 * 60 + 42, operador: 'MARCELA', nomeMaquina: 'CX1' }
    ]
  };
  const txt25 = {
    fileType: 'fechamento_txt',
    fileName: 'Mov.Caixa_25_11.txt',
    status: 'ok',
    periodStart: '2026-11-25',
    periodEnd: '2026-11-25',
    summary: {
      startDate: '2026-11-25',
      endDate: '2026-11-25',
      fundoCaixaCents: 21585,
      saidasTotalCents: 11673,
      saldoDinheiroCents: 33010,
      sangriaTotalCents: 33010,
      notaPendenteCents: 33638,
      pendingDebtors: [{ debtor: 'CLIENTE PENDENTE', amountCents: 33638 }],
      saidasItens: [
        { label: '** Baixa em Contas a Pagar Ref. 64,74', amountCents: 6474, isSangria: false },
        { label: 'Vale / Despesa Diversa', amountCents: 5199, isSangria: false },
        { label: 'SANGRIA CX. RET', amountCents: 33010, isSangria: true }
      ]
    }
  };
  const rel25 = {
    fileType: 'rel_conferencia',
    fileName: 'RelConferencia_25_11.xlsx',
    status: 'ok',
    periodStart: '2026-11-25',
    periodEnd: '2026-11-25',
    summary: {
      parsedCategoryCount: 4,
      cashBlock: {
        fundoManhaCents: 21585,
        vendaDinheiroCents: 22807,
        fundoNoiteCents: 0,
        outrasEntradasCents: 10000,
        sangriaManhaCents: 0,
        sangriaNoiteCents: 33010,
        saidasPagamentosCents: 11673,
        outrasSaidasCents: 0
      },
      systemRows: {
        saldo_dinheiro: 42719,
        pendentes: 33638
      },
      realRows: {
        pendentes: 43338
      }
    }
  };
  const c6Pay25 = {
    fileType: 'adquirente_c6pay',
    fileName: 'Relatorio_C6Pay_25_11.xlsx',
    status: 'ok',
    periodStart: '2026-11-25',
    periodEnd: '2026-11-25',
    rows: [
      { rowIndex: 1, source: 'c6pay', isApproved: true, category: 'cartao', subType: 'debito', brand: 'VISA', amountCents: 4500, feeCents: 50, netCents: 4450, dateStr: '2026-11-25', timeStr: '13:37:07', secondsOfDay: 13 * 3600 + 37 * 60 + 7, hasTime: true }
    ]
  };
  const rede25 = {
    fileType: 'adquirente_rede',
    fileName: 'Rede_25_11.csv',
    status: 'ok',
    periodStart: '2026-11-25',
    periodEnd: '2026-11-25',
    rows: [
      { rowIndex: 1, source: 'rede', isApproved: true, category: 'pix', subType: 'pix', brand: 'PIX', amountCents: 7471, feeCents: 0, netCents: 7471, dateStr: '2026-11-25', timeStr: '21:34:00', secondsOfDay: 21 * 3600 + 34 * 60, hasTime: true }
    ]
  };

  const delivery1ItemId = runCashReconciliation({ parsedFiles: [pdv25] }).systemItems.find((i) => i.referenceCode === '1' && i.amountCents === 9700)?.id;
  assert.ok(delivery1ItemId);

  const res = runCashReconciliation({
    parsedFiles: [pdv25, txt25, rel25, c6Pay25, rede25],
    formulaConfig: DEFAULT_FORMULA_CONFIG,
    manualInputs: {
      cashCountedCents: 0,
      cashDrawerZeroConfirmed: false,
      categoryRealOverrides: { pendentes: 43338 }
    },
    manualResolutions: [
      { action: 'reclassify_system', systemIds: [delivery1ItemId], targetCategory: 'pendente' }
    ]
  });

  // 1) Não deve emitir cash_drawer_txt_hint (-R$ 330,10) pois a Sangria (R$ 330,10) já cobre a Fita TXT e resta só R$ 0,09
  assert.equal(
    res.periodDiagnostics.validationWarnings.some((w) => w.code === 'cash_drawer_txt_hint'),
    false,
    'Não deve alertar Saldo em dinheiro na gaveta zerado quando Sangria já cobre TXT'
  );

  // 2) Após reclassificar Delivery 1 (97,00) para Pendente, PDV original (336,38) bate com TXT: sem erro vermelho!
  assert.equal(
    res.periodDiagnostics.validationWarnings.some((w) => w.code === 'pending_totals_mismatch'),
    false,
    'Não deve disparar erro pending_totals_mismatch quando divergência decorre de ajuste manual p/ Pendente'
  );
  const adjustedWarn = res.periodDiagnostics.validationWarnings.find((w) => w.code === 'pending_totals_adjusted');
  assert.ok(adjustedWarn, 'Deve informar ajuste manual de Notas Pendentes sem alarme de erro');
  assert.equal(adjustedWarn.severity, 'info');
  assert.equal(res.periodDiagnostics.integrityChecks.pendentesMatchAcrossReports, true);

  // 3) N:1 que mistura DELIVERY 9 + MESA 015 deve sinalizar cautela de taxa de entrega no Delivery
  const groupedDelivery = res.suggestions.find((s) => s.reasonType === 'grouped_n_to_1');
  assert.ok(groupedDelivery);
  assert.equal(groupedDelivery.isDelivery, true);
  assert.match(groupedDelivery.reasonText, /Delivery.*Mesa|taxa de entrega/i);

  // 4) PIX MESA 015 (84,64) vs Rede PIX (74,71) -> alta semelhança (88%, dif -R$ 9,93 em 14 min)
  const pixSimSug = res.suggestions.find(
    (s) => s.reasonType === 'high_similarity' && s.systemItems?.[0]?.amountCents === 8464 && s.realItems?.[0]?.amountCents === 7471
  );
  assert.ok(pixSimSug, 'Deve sugerir vínculo de alta semelhança entre MESA 015 PIX (84,64) e Rede PIX (74,71)');
  assert.equal(pixSimSug.similarityPct, 88);
  assert.equal(pixSimSug.diffCents, -993);

  // 5) Se o usuário rejeitar o agrupamento N:1 (DELIVERY 9 + MESA 015), deve emergir sugestão de Delivery + taxa (38,00 -> 45,00, +7,00)
  const resAfterReject = runCashReconciliation({
    parsedFiles: [pdv25, txt25, rel25, c6Pay25, rede25],
    formulaConfig: DEFAULT_FORMULA_CONFIG,
    manualInputs: { cashCountedCents: 0, cashDrawerZeroConfirmed: false, categoryRealOverrides: { pendentes: 43338 } },
    manualResolutions: [
      { action: 'reclassify_system', systemIds: [delivery1ItemId], targetCategory: 'pendente' },
      { action: 'reject_suggestion', suggestionId: groupedDelivery.id }
    ]
  });
  const deliveryFeeSim = resAfterReject.suggestions.find(
    (s) => s.reasonType === 'high_similarity' && s.systemItems?.[0]?.amountCents === 3800 && s.realItems?.[0]?.amountCents === 4500
  );
  assert.ok(deliveryFeeSim, 'Ao rejeitar N:1, deve sugerir DELIVERY 9 (38,00) vs C6 Pay (45,00) como possível taxa de entrega (+7,00)');
  assert.equal(deliveryFeeSim.isDelivery, true);
  assert.equal(deliveryFeeSim.similarityPct, 84);
  assert.equal(deliveryFeeSim.diffCents, 700);

  // 6) Decomposição detalhada de healthBreakdown + Forçamento a 100% preservando Sobra (+R$ 9,03) e score real
  assert.ok(res.healthBreakdown, 'Motor deve retornar healthBreakdown detalhando pontos perdidos');
  assert.equal(res.healthBreakdown.rawHealthScore, res.healthScore);
  assert.equal(res.isForcedBalanced, false);

  const forcedRes = runCashReconciliation({
    parsedFiles: [pdv25, txt25, rel25, c6Pay25, rede25],
    formulaConfig: DEFAULT_FORMULA_CONFIG,
    manualInputs: {
      cashCountedCents: 0,
      cashDrawerZeroConfirmed: false,
      categoryRealOverrides: { pendentes: 43338 },
      forcedBalanced: {
        enabled: true,
        reason: 'Sobra de R$ 9,03 conferida no Turno Noite'
      }
    },
    manualResolutions: [
      { action: 'reclassify_system', systemIds: [delivery1ItemId], targetCategory: 'pendente' }
    ]
  });
  assert.equal(forcedRes.healthScore, 100);
  assert.equal(forcedRes.isForcedBalanced, true);
  assert.equal(forcedRes.rawHealthScore, res.healthScore);
  assert.equal(forcedRes.forcedBalanced.reason, 'Sobra de R$ 9,03 conferida no Turno Noite');
  assert.equal(forcedRes.diffTotalCents, res.diffTotalCents, 'Forçar 100% nunca pode apagar a Sobra/Falta real');
  assert.equal(forcedRes.status, res.status, 'Status financeiro real (sobra/falta) deve permanecer intacto');
});

test('Regressão 27/11: bloqueia arquivos duplicados idênticos (C6 Pay / OFX), isola Rede 7 dias e detecta sobreposição + anomalia', () => {
  const pdv27 = {
    fileName: 'vendas_do_dia.xlsx',
    fileType: 'pdv_vendas',
    status: 'ok',
    periodStart: '2026-11-27',
    periodEnd: '2026-11-27',
    rows: [
      { category: 'cartao', subType: 'credito', amountCents: 281294, dateStr: '2026-11-27', timeStr: '12:00:00', secondsOfDay: 43200, numero: 'MESA 10' },
      { category: 'cartao', subType: 'debito', amountCents: 134380, dateStr: '2026-11-27', timeStr: '13:00:00', secondsOfDay: 46800, numero: 'MESA 11' },
      { category: 'pix', subType: 'pix_pdv', amountCents: 147125, dateStr: '2026-11-27', timeStr: '14:00:00', secondsOfDay: 50400, numero: 'DEL 12' }
    ],
    summary: { totalRows: 3 }
  };

  const c6PayCopyA = {
    fileName: 'Relatorio-Vendas-C6Pay_Detalhado.xlsx',
    fileType: 'adquirente_c6pay',
    status: 'ok',
    periodStart: '2026-11-27',
    periodEnd: '2026-11-27',
    rows: [
      { category: 'cartao', subType: 'credito', isApproved: true, statusRaw: 'Aprovada', bandeira: 'VISA', amountCents: 281294, netCents: 275000, feeCents: 6294, nsu: 'C6-101', idPdc: '99', dateStr: '2026-11-27', timeStr: '12:00:10', secondsOfDay: 43210, hasTime: true }
    ],
    summary: { totalRows: 1, approvedRows: 1 }
  };
  const c6PayCopyB = {
    ...c6PayCopyA,
    rows: [...c6PayCopyA.rows]
  };

  const ofxCopyA = {
    fileName: 'Extrato_Conta_Corrente_C6Bank_29_11_2026.ofx',
    fileType: 'extrato_ofx',
    status: 'ok',
    periodStart: '2026-11-27',
    periodEnd: '2026-11-27',
    rows: [
      { source: 'ofx', ofxClass: 'pix_cliente', isCredit: true, amountCents: 147125, dateStr: '2026-11-27', timeStr: '14:00:05', secondsOfDay: 50405, hasTime: true, fitid: 'FIT-27-1', memo: 'PIX CLIENTE DEL 12', bankKey: 'c6', bankCode: '336', bankLabel: 'Banco C6', acctLast4: '0726' }
    ],
    summary: { totalRows: 1, bankKey: 'c6', bankCode: '336', bankLabel: 'Banco C6', acctLast4: '0726' }
  };
  const ofxCopyB = {
    ...ofxCopyA,
    rows: [...ofxCopyA.rows]
  };

  const rede7Dias = {
    fileName: 'Rede_Rel_Vendas_23_11_2026-30_11_2026.csv',
    fileType: 'adquirente_rede',
    status: 'ok',
    periodStart: '2026-11-23',
    periodEnd: '2026-11-30',
    rows: [
      { category: 'cartao', subType: 'credito', isApproved: true, statusRaw: 'aprovada', bandeira: 'MASTERCARD', amountCents: 99900, netCents: 97000, feeCents: 2900, nsu: 'RD-24', dateStr: '2026-11-24', timeStr: '19:00:00', secondsOfDay: 68400 },
      { category: 'cartao', subType: 'debito', isApproved: true, statusRaw: 'aprovada', bandeira: 'VISA', amountCents: 134380, netCents: 132000, feeCents: 2380, nsu: 'RD-27', dateStr: '2026-11-27', timeStr: '13:00:05', secondsOfDay: 46805 },
      { category: 'cartao', subType: 'credito', isApproved: true, statusRaw: 'aprovada', bandeira: 'ELO', amountCents: 88800, netCents: 86000, feeCents: 2800, nsu: 'RD-29', dateStr: '2026-11-29', timeStr: '20:00:00', secondsOfDay: 72000 }
    ],
    summary: { totalRows: 3, approvedRows: 3 }
  };

  const resDup = runCashReconciliation({
    parsedFiles: [pdv27, c6PayCopyA, ofxCopyA, c6PayCopyB, ofxCopyB, rede7Dias],
    formulaConfig: DEFAULT_FORMULA_CONFIG,
    manualInputs: { cashCountedCents: 0, cashDrawerZeroConfirmed: true }
  });

  // 1) Nunca dobrar C6 Pay nem OFX: diferença total deve ser R$ 0,00
  assert.equal(resDup.diffTotalCents, 0, 'Cópias idênticas de C6 Pay e OFX não podem somar 2x');
  assert.equal(resDup.periodDiagnostics.duplicateFiles.length, 2);
  const dupWarnings = resDup.periodDiagnostics.validationWarnings.filter((w) => w.code === 'duplicate_file_ignored');
  assert.equal(dupWarnings.length, 2, 'Deve alertar exatamente os 2 arquivos duplicados ignorados');
  assert.ok(dupWarnings.every((w) => w.severity === 'error'));

  // 2) Rede 7 dias isola estritamente 27/11 preservando origem 23/11 a 30/11
  const redeStat = resDup.periodDiagnostics.sourcePeriodStats.find((s) => s.fileType === 'adquirente_rede');
  assert.ok(redeStat);
  assert.equal(redeStat.keptRows, 1);
  assert.equal(redeStat.ignoredRows, 2);
  assert.equal(redeStat.originalPeriodStart, '2026-11-23');
  assert.equal(redeStat.originalPeriodEnd, '2026-11-30');
  assert.equal(redeStat.originalTotalRows, 3);
  assert.equal(
    resDup.periodDiagnostics.validationWarnings.some((w) => w.code === 'multi_day_filtered'),
    false
  );

  // 3) Sobreposição parcial entre OFX diário e OFX 7 dias (mesma conta C6): deduplica apenas transações repetidas entre arquivos
  const ofxDailyC6 = {
    fileName: 'C6_Diario_27_11.ofx',
    fileType: 'extrato_ofx',
    status: 'ok',
    periodStart: '2026-11-27',
    periodEnd: '2026-11-27',
    rows: [
      { source: 'ofx', ofxClass: 'pix_cliente', isCredit: true, amountCents: 5000, dateStr: '2026-11-27', timeStr: '14:00:00', secondsOfDay: 50400, hasTime: true, fitid: 'PIX-A', memo: 'PIX A', bankKey: 'c6', bankCode: '336', acctLast4: '0726' },
      { source: 'ofx', ofxClass: 'pix_cliente', isCredit: true, amountCents: 5000, dateStr: '2026-11-27', timeStr: '14:01:00', secondsOfDay: 50460, hasTime: true, fitid: 'PIX-B', memo: 'PIX B', bankKey: 'c6', bankCode: '336', acctLast4: '0726' }
    ],
    summary: { totalRows: 2, bankKey: 'c6', bankCode: '336', acctLast4: '0726' }
  };
  const ofxWeeklyC6 = {
    fileName: 'C6_7dias_23_a_30.ofx',
    fileType: 'extrato_ofx',
    status: 'ok',
    periodStart: '2026-11-23',
    periodEnd: '2026-11-30',
    rows: [
      { source: 'ofx', ofxClass: 'pix_cliente', isCredit: true, amountCents: 12000, dateStr: '2026-11-24', timeStr: '10:00:00', secondsOfDay: 36000, hasTime: true, fitid: 'PIX-OLD', memo: 'PIX DIA 24', bankKey: 'c6', bankCode: '336', acctLast4: '0726' },
      { source: 'ofx', ofxClass: 'pix_cliente', isCredit: true, amountCents: 5000, dateStr: '2026-11-27', timeStr: '14:00:00', secondsOfDay: 50400, hasTime: true, fitid: 'PIX-A', memo: 'PIX A', bankKey: 'c6', bankCode: '336', acctLast4: '0726' },
      { source: 'ofx', ofxClass: 'pix_cliente', isCredit: true, amountCents: 5000, dateStr: '2026-11-27', timeStr: '14:01:00', secondsOfDay: 50460, hasTime: true, fitid: 'PIX-B', memo: 'PIX B', bankKey: 'c6', bankCode: '336', acctLast4: '0726' },
      { source: 'ofx', ofxClass: 'pix_cliente', isCredit: true, amountCents: 140000, dateStr: '2026-11-27', timeStr: '15:00:00', secondsOfDay: 54000, hasTime: true, fitid: 'PIX-EXTRA-BIG', memo: 'PIX EXTRA ANOMALO', bankKey: 'c6', bankCode: '336', acctLast4: '0726' }
    ],
    summary: { totalRows: 4, bankKey: 'c6', bankCode: '336', acctLast4: '0726' }
  };

  const resOverlap = runCashReconciliation({
    parsedFiles: [
      {
        ...pdv27,
        rows: [{ category: 'pix', subType: 'pix_pdv', amountCents: 10000, dateStr: '2026-11-27', timeStr: '14:00:00', secondsOfDay: 50400, numero: 'PDV 1' }]
      },
      ofxDailyC6,
      ofxWeeklyC6
    ],
    formulaConfig: DEFAULT_FORMULA_CONFIG,
    manualInputs: { cashCountedCents: 0, cashDrawerZeroConfirmed: true }
  });

  const pixRow = resOverlap.mirrorRows.find((r) => r.key === 'pix');
  // PIX-A (50,00) + PIX-B (50,00) + PIX-EXTRA-BIG (1.400,00) = 1.500,00 (sem dobrar A e B e sem somar dia 24)
  assert.equal(pixRow.realCents, 150000);
  assert.equal(resOverlap.periodDiagnostics.overlappingIgnoredCount, 2);
  assert.equal(resOverlap.periodDiagnostics.overlappingIgnoredCents, 10000);
  assert.ok(
    resOverlap.periodDiagnostics.validationWarnings.some((w) => w.code === 'overlapping_transactions_ignored')
  );
  assert.ok(
    resOverlap.periodDiagnostics.validationWarnings.some((w) => w.code === 'bank_system_surplus_anomaly'),
    'Deve disparar alerta de sobra digital atípica quando Banco supera PDV em >35% e >R$ 500'
  );
});

test('Regressão 27/11 e 28/11: isola corte UTC 21h C6 Pay (PDC 6553598), bloqueia N:1 Dinheiro sem falta na gaveta, soma swappedToDigitalCents em vínculo manual/N:1 e aplica partial_agenda_deduction', () => {
  // PDV de Sexta 27/11: MESA 009 DEBITO R$ 36,00, 2 vendas locais à noite C6 Pay PDC 10638172 (190,30 & 65,00),
  // 1 venda noturna C6 Pay PDC 6553598 (63,80 às 21:28:50), e 3 vendas em DINHEIRO sem falta na gaveta (+R$ 0,86 sobra)
  const pdv27 = {
    fileName: 'vendas_do_dia_27.xlsx',
    fileType: 'pdv_vendas',
    status: 'ok',
    periodStart: '2026-11-27',
    periodEnd: '2026-11-27',
    rows: [
      { category: 'cartao', subType: 'debito', amountCents: 3600, dateStr: '2026-11-27', timeStr: '13:37:50', secondsOfDay: 13 * 3600 + 37 * 60 + 50, numero: 'MESA 009', modulo: 'MESA' },
      { category: 'cartao', subType: 'credito', amountCents: 10000, dateStr: '2026-11-27', timeStr: '12:00:00', secondsOfDay: 12 * 3600, numero: 'MESA 001', modulo: 'MESA' },
      { category: 'cartao', subType: 'debito', amountCents: 6380, dateStr: '2026-11-27', timeStr: '21:28:50', secondsOfDay: 21 * 3600 + 28 * 60 + 50, numero: 'MESA 014', modulo: 'MESA' },
      { category: 'cartao', subType: 'credito', amountCents: 19030, dateStr: '2026-11-27', timeStr: '22:50:00', secondsOfDay: 22 * 3600 + 50 * 60, numero: 'DEL 50', modulo: 'DELIVERY' },
      { category: 'cartao', subType: 'debito', amountCents: 6500, dateStr: '2026-11-27', timeStr: '22:57:50', secondsOfDay: 22 * 3600 + 57 * 60 + 50, numero: 'MESA 020', modulo: 'MESA' },
      { category: 'dinheiro', subType: 'dinheiro', amountCents: 4900, dateStr: '2026-11-27', timeStr: '19:37:37', secondsOfDay: 19 * 3600 + 37 * 60 + 37, numero: 'MESA 002', modulo: 'MESA' },
      { category: 'dinheiro', subType: 'dinheiro', amountCents: 8700, dateStr: '2026-11-27', timeStr: '19:10:57', secondsOfDay: 19 * 3600 + 10 * 60 + 57, numero: '18', modulo: 'DELIVERY', origem: 'DELIVERY' },
      { category: 'dinheiro', subType: 'dinheiro', amountCents: 8390, dateStr: '2026-11-27', timeStr: '22:55:41', secondsOfDay: 22 * 3600 + 55 * 60 + 41, numero: 'MESA 006', modulo: 'MESA' }
    ],
    summary: { totalRows: 8 }
  };

  const rel27 = {
    fileName: 'RelConferencia_27.xlsx',
    fileType: 'rel_conferencia',
    status: 'ok',
    periodStart: '2026-11-27',
    periodEnd: '2026-11-27',
    summary: {
      parsedCategoryCount: 4,
      cashBlock: {
        fundoManhaCents: 42695,
        vendaDinheiroCents: 21990,
        fundoNoiteCents: 0,
        outrasEntradasCents: 0,
        sangriaManhaCents: 0,
        sangriaNoiteCents: 50090,
        saidasPagamentosCents: 25381,
        outrasSaidasCents: 0
      },
      systemRows: {
        saldo_dinheiro: 50004,
        cartao: 45510,
        pendentes: 0,
        pix: 0
      },
      realRows: {
        saldo_dinheiro: 50090
      }
    }
  };

  // Multi-dia C6 Pay (26..28): PDC 6553598 muda data p/ D+1 às 21:00h UTC; PDC 10638172 usa hora local BRT
  const c6PayMulti = {
    fileName: 'Relatorio-Vendas-C6Pay_Detalhado.xlsx',
    fileType: 'adquirente_c6pay',
    status: 'ok',
    periodStart: '2026-11-26',
    periodEnd: '2026-11-28',
    rows: [
      // Dia 27 diurno PDC 6553598
      { category: 'cartao', subType: 'credito', isApproved: true, statusRaw: 'Aprovada', bandeira: 'VISA', amountCents: 10000, netCents: 9800, feeCents: 200, nsu: 'C6-D27', idPdc: '6553598', dateStr: '2026-11-27', timeStr: '12:00:10', secondsOfDay: 12 * 3600 + 10, hasTime: true },
      // Vazamento de Quinta 26/11 >= 21h carimbado como 27/11 pela PDC 6553598 (219,89 + 99,00)
      { category: 'cartao', subType: 'credito', isApproved: true, statusRaw: 'Aprovada', bandeira: 'MASTERCARD', amountCents: 21989, netCents: 21500, feeCents: 489, nsu: 'C6-LEAK-1', idPdc: '6553598', dateStr: '2026-11-27', timeStr: '21:08:11', secondsOfDay: 21 * 3600 + 8 * 60 + 11, hasTime: true },
      { category: 'cartao', subType: 'debito', isApproved: true, statusRaw: 'Aprovada', bandeira: 'ELO', amountCents: 9900, netCents: 9700, feeCents: 200, nsu: 'C6-LEAK-2', idPdc: '6553598', dateStr: '2026-11-27', timeStr: '21:32:20', secondsOfDay: 21 * 3600 + 32 * 60 + 20, hasTime: true },
      // Venda real de Sexta 27/11 >= 21h carimbada como 28/11 pela PDC 6553598 (prova o corte UTC 21h!)
      { category: 'cartao', subType: 'debito', isApproved: true, statusRaw: 'Aprovada', bandeira: 'VISA', amountCents: 6380, netCents: 6250, feeCents: 130, nsu: 'C6-FRI-UTC', idPdc: '6553598', dateStr: '2026-11-28', timeStr: '21:28:55', secondsOfDay: 21 * 3600 + 28 * 60 + 55, hasTime: true },
      // Terminal local PDC 10638172 mantem data local BRT até 23:59 (não deve ser removido!)
      { category: 'cartao', subType: 'credito', isApproved: true, statusRaw: 'Aprovada', bandeira: 'VISA', amountCents: 19030, netCents: 18600, feeCents: 430, nsu: 'C6-LOC-1', idPdc: '10638172', dateStr: '2026-11-27', timeStr: '22:49:55', secondsOfDay: 22 * 3600 + 49 * 60 + 55, hasTime: true },
      { category: 'cartao', subType: 'debito', isApproved: true, statusRaw: 'Aprovada', bandeira: 'VISA', amountCents: 6500, netCents: 6370, feeCents: 130, nsu: 'C6-LOC-2', idPdc: '10638172', dateStr: '2026-11-27', timeStr: '22:57:49', secondsOfDay: 22 * 3600 + 57 * 60 + 49, hasTime: true }
    ],
    summary: { totalRows: 6, approvedRows: 6 }
  };

  // Rede tem R$ 108,00 (R$ 36,00 da MESA 009 + R$ 72,00 da Agenda do Prof. Ramos de 23/11)
  const rede27 = {
    fileName: 'Rede_27_11.csv',
    fileType: 'adquirente_rede',
    status: 'ok',
    periodStart: '2026-11-27',
    periodEnd: '2026-11-27',
    rows: [
      { category: 'cartao', subType: 'debito', isApproved: true, statusRaw: 'aprovada', bandeira: 'VISA', amountCents: 10800, netCents: 10584, feeCents: 216, nsu: 'RD-108', dateStr: '2026-11-27', timeStr: '13:37:39', secondsOfDay: 13 * 3600 + 37 * 60 + 39, hasTime: true }
    ],
    summary: { totalRows: 1, approvedRows: 1 }
  };

  const baseRes = runCashReconciliation({
    parsedFiles: [pdv27, rel27, c6PayMulti, rede27],
    formulaConfig: DEFAULT_FORMULA_CONFIG,
    manualInputs: {}
  });

  // 1) Isolou 219,89 e 99,00 da PDC 6553598 de ontem (>= 21h), manteve local 190,30 e 65,00, e resgatou 63,80
  const utcIsolated = baseRes.outOfPeriodItems.filter((it) => it.metadata?.outOfPeriodReason === 'previous_day_utc_cutoff');
  assert.deepEqual(
    utcIsolated.map((it) => it.amountCents).sort((a, b) => a - b),
    [9900, 21989],
    'Deve isolar apenas as vendas >= 21h da maquininha com corte UTC vindas de ontem'
  );
  assert.ok(baseRes.detectedUtcCutoffTerminals?.includes('6553598'));
  assert.equal(
    baseRes.matchedPairs.some((p) => p.realItems.some((r) => r.amountCents === 19030)) &&
      baseRes.matchedPairs.some((p) => p.realItems.some((r) => r.amountCents === 6500)) &&
      baseRes.matchedPairs.some((p) => p.realItems.some((r) => r.amountCents === 6380)),
    true,
    'Vendas noturnas locais e venda resgatada D+1 devem permanecer conciliadas 1:1'
  );

  // Sem os R$ 318,89 vazados de ontem: C6 Pay = 100,00 + 63,80 + 190,30 + 65,00 = R$ 419,10; Rede = R$ 108,00 -> Total Cartão = R$ 527,10 (exato PDV 455,10 + R$ 72,00 Prof Ramos!)
  const cardRowBefore = baseRes.mirrorRows.find((r) => r.key === 'cartao');
  assert.equal(cardRowBefore.realCents, 52710);
  assert.equal(cardRowBefore.diffCents, 7200);
  assert.equal(
    baseRes.suggestions.some((s) => s.reasonType === 'grouped_n_to_1' && s.systemItems.some((si) => si.category === 'dinheiro')),
    false,
    'Nunca deve sugerir agrupar DINHEIRO para cartões quando a gaveta fechou sem falta (+R$ 0,86)'
  );

  // Mesmo se existir um cartão avulso não-pareado de R$ 219,89 às 21:08:11, gaveta (+R$ 0,86) + causalidade (>45min após swipe) bloqueiam falso N:1
  const resWithStrayCard = runCashReconciliation({
    parsedFiles: [
      pdv27,
      rel27,
      {
        ...c6PayMulti,
        rows: [
          ...c6PayMulti.rows,
          { category: 'cartao', subType: 'credito', isApproved: true, statusRaw: 'Aprovada', bandeira: 'VISA', amountCents: 21989, netCents: 21500, feeCents: 489, nsu: 'C6-STRAY', idPdc: '10638172', dateStr: '2026-11-27', timeStr: '21:08:11', secondsOfDay: 21 * 3600 + 8 * 60 + 11, hasTime: true }
        ]
      },
      rede27
    ],
    formulaConfig: DEFAULT_FORMULA_CONFIG,
    manualInputs: {}
  });
  assert.equal(
    resWithStrayCard.suggestions.some((s) => s.reasonType === 'grouped_n_to_1' && s.systemItems.some((si) => si.category === 'dinheiro')),
    false,
    'Bloqueia falso N:1 combinando MESA 002 + DEL 18 + MESA 006 quando gaveta não tem falta e MESA 006 fecha 1h47 depois'
  );

  // 2) Dedução parcial de Agenda (R$ 72,00 dentro dos R$ 108,00 da Rede -> deixa R$ 36,00 para MESA 009 bater 1:1 no Passe 3)
  const rede108 = baseRes.realItems.find((r) => r.source === 'rede' && r.amountCents === 10800);
  assert.ok(rede108);
  const afterPartial = runCashReconciliation({
    parsedFiles: [pdv27, rel27, c6PayMulti, rede27],
    formulaConfig: DEFAULT_FORMULA_CONFIG,
    manualInputs: {},
    manualResolutions: [
      {
        action: 'partial_agenda_deduction',
        realIds: [rede108.id],
        deductAmountCents: 7200,
        agendaItemId: 'ag_ramos_72',
        note: 'Quitação parcial Agenda Cross-Dias: Professor Ramos (R$ 72,00 de R$ 108,00)'
      }
    ]
  });

  const cardRowAfter = afterPartial.mirrorRows.find((r) => r.key === 'cartao');
  assert.equal(cardRowAfter.realCents, 45510);
  assert.equal(cardRowAfter.diffCents, 0, 'Após abater R$ 72,00, MESA 009 R$ 36,00 bate 1:1 com Rede R$ 36,00 e Cartão zera');
  assert.equal(afterPartial.diffTotalCents, 86, 'Diferença geral final reflete apenas a sobra de +R$ 0,86 na gaveta');
  assert.equal(afterPartial.crossDayDeductedByCat?.cartao, 7200);
  assert.equal(
    afterPartial.matchedPairs.some(
      (p) => p.systemItems.some((s) => s.amountCents === 3600) && p.realItems.some((r) => r.amountCents === 3600)
    ),
    true
  );

  // 3) Consistência de rodapé Rede + C6 Pay usando activeRealItems (após ignorar ou deduzir parcialmente)
  const feeComp = buildAcquirerFeeComparison(afterPartial.activeRealItems.filter((it) => it.category === 'cartao'));
  const sumAcquirersGross = feeComp.sources.reduce((s, src) => s + src.grossCents, 0);
  assert.equal(sumAcquirersGross, cardRowAfter.realCents, 'Soma Rede + C6 Pay do rodapé deve bater 100% com Real Bruto Cartões');

  // 4) Dia final da exportação (Sábado 28/11) onde 29/11 não existe: profile com utcCutoffTerminals isola PDC 6553598 de Sexta 27/11 >= 21h
  const pdv28 = {
    fileName: 'vendas_do_dia_28.xlsx',
    fileType: 'pdv_vendas',
    status: 'ok',
    periodStart: '2026-11-28',
    periodEnd: '2026-11-28',
    rows: [
      { category: 'cartao', subType: 'debito', amountCents: 5000, dateStr: '2026-11-28', timeStr: '14:00:00', secondsOfDay: 14 * 3600, numero: 'MESA 003' },
      { category: 'cartao', subType: 'credito', amountCents: 20570, dateStr: '2026-11-28', timeStr: '22:08:30', secondsOfDay: 22 * 3600 + 8 * 60 + 30, numero: 'MESA 030' }
    ]
  };
  const c6PayEnding28 = {
    fileName: 'Relatorio-Vendas-C6Pay_Detalhado.xlsx',
    fileType: 'adquirente_c6pay',
    status: 'ok',
    periodStart: '2026-11-26',
    periodEnd: '2026-11-28',
    rows: [
      { category: 'cartao', subType: 'debito', isApproved: true, statusRaw: 'Aprovada', bandeira: 'VISA', amountCents: 5000, netCents: 4900, feeCents: 100, nsu: 'C6-28-1', idPdc: '6553598', dateStr: '2026-11-28', timeStr: '14:00:05', secondsOfDay: 14 * 3600 + 5, hasTime: true },
      // Sexta 27/11 21:28:55 e 22:01:12 carimbadas como 28/11 pela PDC 6553598
      { category: 'cartao', subType: 'debito', isApproved: true, statusRaw: 'Aprovada', bandeira: 'VISA', amountCents: 6380, netCents: 6250, feeCents: 130, nsu: 'C6-27-LEAK1', idPdc: '6553598', dateStr: '2026-11-28', timeStr: '21:28:55', secondsOfDay: 21 * 3600 + 28 * 60 + 55, hasTime: true },
      { category: 'cartao', subType: 'debito', isApproved: true, statusRaw: 'Aprovada', bandeira: 'VISA', amountCents: 11440, netCents: 11200, feeCents: 240, nsu: 'C6-27-LEAK2', idPdc: '6553598', dateStr: '2026-11-28', timeStr: '22:01:12', secondsOfDay: 22 * 3600 + 1 * 60 + 12, hasTime: true },
      // Terminal local no Sábado 28/11 à noite permanece conciliado
      { category: 'cartao', subType: 'credito', isApproved: true, statusRaw: 'Aprovada', bandeira: 'VISA', amountCents: 20570, netCents: 20100, feeCents: 470, nsu: 'C6-28-LOC', idPdc: '10638172', dateStr: '2026-11-28', timeStr: '22:08:38', secondsOfDay: 22 * 3600 + 8 * 60 + 38, hasTime: true }
    ]
  };
  const sat28WithProfile = runCashReconciliation({
    parsedFiles: [pdv28, c6PayEnding28],
    formulaConfig: DEFAULT_FORMULA_CONFIG,
    companyRoutineProfile: { version: 1, updatedAt: '', banks: {}, reports: {}, utcCutoffTerminals: ['6553598'] }
  });
  assert.equal(sat28WithProfile.mirrorRows.find((r) => r.key === 'cartao').realCents, 25570);
  assert.equal(sat28WithProfile.extraInBank.length, 0);

  // 5) swappedToDigitalCents deve contabilizar vendas Dinheiro vinculadas também via manual_link / grouped_n_to_1
  const c6OnlyId = runCashReconciliation({
    parsedFiles: [
      { ...pdv27, rows: [pdv27.rows[5]] },
      { fileName: 'c6_manual.xlsx', fileType: 'adquirente_c6pay', status: 'ok', periodStart: '2026-11-27', periodEnd: '2026-11-27', rows: [{ category: 'cartao', subType: 'debito', isApproved: true, amountCents: 4900, dateStr: '2026-11-27', timeStr: '20:50:00', secondsOfDay: 20 * 3600 + 50 * 60, hasTime: true }] }
    ]
  });
  const linkedCashRes = runCashReconciliation({
    parsedFiles: [
      { ...pdv27, rows: [pdv27.rows[5]] },
      { fileName: 'c6_manual.xlsx', fileType: 'adquirente_c6pay', status: 'ok', periodStart: '2026-11-27', periodEnd: '2026-11-27', rows: [{ category: 'cartao', subType: 'debito', isApproved: true, amountCents: 4900, dateStr: '2026-11-27', timeStr: '20:50:00', secondsOfDay: 20 * 3600 + 50 * 60, hasTime: true }] }
    ],
    manualResolutions: [
      {
        action: 'manual_link',
        systemIds: [c6OnlyId.systemItems[0].id],
        realIds: [c6OnlyId.realItems[0].id]
      }
    ]
  });
  assert.equal(linkedCashRes.cashDrawerSummary.swappedToDigitalCents, 4900);
});

test('Regras ignore_ofx_memo reavaliam OFX já carregado em tempo real e ignore_item remove de sugestões e exibe em nonPdvItems', () => {
  const pdv07 = {
    fileName: 'vendas_07_12.xlsx',
    fileType: 'pdv_vendas',
    status: 'ok',
    periodStart: '2026-12-07',
    periodEnd: '2026-12-07',
    rows: [
      { category: 'pix', subType: 'pix', amountCents: 14000, dateStr: '2026-12-07', timeStr: '17:10:00', secondsOfDay: 17 * 3600 + 600, hasTime: true, doc: 'MESA 010', description: 'MESA 010 • PIX' },
      { category: 'pix', subType: 'pix', amountCents: 14000, dateStr: '2026-12-07', timeStr: '17:25:00', secondsOfDay: 17 * 3600 + 1500, hasTime: true, doc: 'MESA 011', description: 'MESA 011 • PIX' }
    ]
  };
  // OFX já parseado anteriormente com ofxClass congelado como pix_cliente (sem a regra ainda existir!)
  const ofxPreParsed = {
    fileName: 'Extrato_C6_07_12.ofx',
    fileType: 'extrato_ofx',
    status: 'ok',
    periodStart: '2026-12-07',
    periodEnd: '2026-12-07',
    rows: [
      { source: 'ofx', isCredit: true, ofxClass: 'pix_cliente', category: 'pix', memo: 'Pix recebido de X POINT ST', refnum: '01a25245-04c3-dc1c-166f-ad0b671d89c9', fitid: 'fit-xpoint', amountCents: 28000, dateStr: '2026-12-07', timeStr: '17:49:46', secondsOfDay: 17 * 3600 + 49 * 60 + 46, hasTime: true },
      { source: 'ofx', isCredit: true, ofxClass: 'pix_cliente', category: 'pix', memo: 'Pix recebido de COMPLEXA CONSTRUCOES LTDA', refnum: '01a25102-0292-353e-11e1-d6faa315e7f4', fitid: 'fit-complexa', amountCents: 85500, dateStr: '2026-12-07', timeStr: '11:56:57', secondsOfDay: 11 * 3600 + 56 * 60 + 57, hasTime: true }
    ]
  };

  // Sem regra e sem ignore_item: 280,00 captura MESA 010 + MESA 011 numa falsa sugestão grouped_n_to_1
  const baseline = runCashReconciliation({
    parsedFiles: [pdv07, ofxPreParsed],
    rulesConfig: DEFAULT_FORMULA_CONFIG
  });
  assert.equal(baseline.mirrorRows.find((r) => r.key === 'pix').realCents, 113500);
  assert.equal(baseline.suggestions.some((s) => s.reasonType === 'grouped_n_to_1'), true);

  // 1) Aplicando ignore_item em X POINT ST e COMPLEXA: falsa sugestão some, PIX Real zera e aparecem em nonPdvItems
  const ignoredRes = runCashReconciliation({
    parsedFiles: [pdv07, ofxPreParsed],
    rulesConfig: DEFAULT_FORMULA_CONFIG,
    manualResolutions: [
      { action: 'ignore_item', systemIds: [], realIds: baseline.realItems.map((r) => r.id) }
    ]
  });
  assert.equal(ignoredRes.mirrorRows.find((r) => r.key === 'pix').realCents, 0);
  assert.equal(ignoredRes.suggestions.length, 0);
  assert.equal(ignoredRes.extraInBank.length, 0);
  assert.equal(ignoredRes.missingInBank.length, 2);
  assert.equal(ignoredRes.nonPdvItems.some((n) => n.isManualIgnore === true && n.description.includes('X POINT ST')), true);

  // 2) Aplicando regra permanente ignore_ofx_memo no MESMO ofxPreParsed (sem re-upload!) -> reclassifica na hora
  const customCfg = mergeCompanyFormulaRules([
    { rule_type: 'ignore_ofx_memo', pattern: 'X POINT ST', target_value: 'credito_nao_pdv', is_active: true },
    { rule_type: 'ignore_ofx_memo', pattern: 'COMPLEXA CONSTRUCOES LTDA', target_value: 'credito_nao_pdv', is_active: true }
  ]);
  const ruleRes = runCashReconciliation({
    parsedFiles: [pdv07, ofxPreParsed],
    rulesConfig: customCfg
  });
  assert.equal(ruleRes.mirrorRows.find((r) => r.key === 'pix').realCents, 0);
  assert.equal(ruleRes.suggestions.length, 0);
  assert.equal(ruleRes.extraInBank.length, 0);
  assert.equal(ruleRes.nonPdvItems.length, 2);
});

test('Cenário 08/12: preserva Saldo em Dinheiro negativo (-R$ 159,23), diagnostica ausência de Fundo de Caixa e simula carry-over de D-1 (R$ 645,75)', () => {
  const relConf08 = {
    fileName: 'planilha_conferencia.xlsx',
    fileType: 'rel_conferencia',
    status: 'ok',
    periodStart: '08 Dez',
    periodEnd: '08 Dez',
    rows: [],
    summary: {
      cashBlock: {
        fundoManhaCents: 0,
        fundoNoiteCents: 0,
        vendaDinheiroCents: 26290,
        saidasPagamentosCents: 42213,
        sangriaManhaCents: 0,
        sangriaNoiteCents: 0,
        outrasEntradasCents: 0,
        outrasSaidasCents: 0
      },
      systemRows: {
        saldo_dinheiro: -15923,
        cartao: 0,
        pix: 0,
        pendentes: 0
      },
      realRows: {}
    }
  };

  const movTxt08 = {
    fileName: 'mov_fechamento_caixa.txt',
    fileType: 'fechamento_txt',
    status: 'ok',
    periodStart: '2026-12-08',
    periodEnd: '2026-12-08',
    rows: [],
    summary: {
      fundoCaixaCents: 0,
      saldoDinheiroCents: -159436,
      saidasPagamentosCents: 22213,
      sangriaCents: 70650,
      saidasDetalhadas: [
        { label: 'SANGRIA', amountCents: 20000, isSangria: true },
        { label: 'VALE FUNC. - DAVID', amountCents: 2000, isSangria: false },
        { label: 'Baixa em Contas a Pagar Ref.', amountCents: 15213, isSangria: false },
        { label: 'VALE FUNC. - TIAGO BURGUER', amountCents: 5000, isSangria: false },
        { label: 'SANGRIA CX. RET', amountCents: 50650, isSangria: true }
      ]
    }
  };

  const pdv08 = {
    fileName: 'vendas_do_dia.xlsx',
    fileType: 'pdv_vendas',
    status: 'ok',
    periodStart: '2026-12-08',
    periodEnd: '2026-12-08',
    rows: [
      {
        numero: '001',
        modulo: 'MESA',
        origem: 'MESA',
        amountCents: 26290,
        category: 'dinheiro',
        subType: 'dinheiro',
        formaPagto: 'DINHEIRO',
        administradora: 'DINHEIRO',
        dateStr: '2026-12-08',
        timeStr: '12:00:00',
        secondsOfDay: 43200
      }
    ]
  };

  const previousSessions = [
    { reference_date: '2026-12-07', cash_sangria_cents: 64575, operator_name: 'MARCELA', status: 'balanced' },
    { reference_date: '2026-12-05', cash_sangria_cents: 153100, operator_name: 'MARCELA', status: 'shortage' }
  ];

  const res = runCashReconciliation({
    parsedFiles: [pdv08, relConf08, movTxt08],
    manualInputs: { cashCountedCents: 0, cashDrawerZeroConfirmed: true },
    previousSessions
  });

  const cashRow = res.mirrorRows.find((r) => r.key === 'saldo_dinheiro');
  assert.equal(cashRow.systemCents, -15923, 'Saldo negativo de -R$ 159,23 não pode ser mascarado como R$ 0,00');
  assert.equal(cashRow.realCents, 50650);
  assert.equal(cashRow.diffCents, 66573, '506,50 - (-159,23) = +R$ 665,73');

  const diag = res.cashDrawerSummary.drawerDiagnosis;
  assert.ok(diag);
  assert.equal(diag.isSystemNegative, true);
  assert.equal(diag.missingInitialFund, true);
  assert.equal(diag.txtSaldoDinheiroCents, -159436);
  assert.equal(diag.previousSession.referenceDate, '2026-12-07');
  assert.equal(diag.previousSession.cashSangriaCents, 64575);
  assert.equal(diag.previousSession.simulatedSystemCents, 48652);
  assert.equal(diag.previousSession.simulatedDiffCents, 1998);
  assert.ok(res.periodDiagnostics.validationWarnings.some((w) => w.code === 'cash_drawer_negative_balance'));

  // Aplicar fundoManhaOverrideCents = 64575 em 1 clique resolve o saldo negativo e deixa dif residual em +19,98
  const withFund = runCashReconciliation({
    parsedFiles: [pdv08, relConf08, movTxt08],
    manualInputs: { cashCountedCents: 0, cashDrawerZeroConfirmed: true, fundoManhaOverrideCents: 64575 },
    previousSessions
  });
  const cashWithFund = withFund.mirrorRows.find((r) => r.key === 'saldo_dinheiro');
  assert.equal(cashWithFund.systemCents, 48652);
  assert.equal(cashWithFund.diffCents, 1998);
  assert.equal(withFund.cashDrawerSummary.drawerDiagnosis.isSystemNegative, false);
});

test('Frente 1C: separa PAGTO NP, PAGO ONLINE PIX embutido na RelConferencia, ticket salão MESAS PESSOAS e divergência CONTROLE', () => {
  const pdvFile = {
    fileName: 'vendas_28_11.xlsx',
    fileType: 'pdv_vendas',
    status: 'ok',
    periodStart: '2026-11-28',
    periodEnd: '2026-11-28',
    rows: [
      { rowIndex: 1, numero: '1', modulo: 'DELIVERY', origem: 'GastroFood', amountCents: 32500, receivedCents: 32500, formaPagto: 'CARTÃO', administradora: 'PAGO ONLINE PIX', category: 'pix', subType: 'pago_online_pix', dateStr: '2026-11-28', timeStr: '11:30:00', secondsOfDay: 41400 },
      { rowIndex: 2, numero: '0', modulo: 'PAGTO NP', origem: 'BALCÃO', amountCents: 1300, receivedCents: 1300, formaPagto: 'CARTÃO', administradora: 'PIX', category: 'pix', subType: 'pix_pdv', dateStr: '2026-11-28', timeStr: '11:40:21', secondsOfDay: 42021 },
      { rowIndex: 3, numero: '001', modulo: 'MESA', origem: 'MESA', amountCents: 64125, receivedCents: 64125, formaPagto: 'CARTÃO', administradora: 'PIX', category: 'pix', subType: 'pix_pdv', dateStr: '2026-11-28', timeStr: '14:00:00', secondsOfDay: 50400 },
      { rowIndex: 4, numero: '002', modulo: 'MESA', origem: 'MESA', amountCents: 279608, receivedCents: 279608, formaPagto: 'CARTÃO', administradora: 'CREDITO', category: 'cartao', subType: 'credito', dateStr: '2026-11-28', timeStr: '18:00:00', secondsOfDay: 64800 }
    ]
  };
  const relConf = {
    fileName: 'planilha_conferencia.xlsx',
    fileType: 'rel_conferencia',
    status: 'ok',
    summary: {
      systemRows: { saldo_dinheiro: 53227, cartao: 279608, pendentes: 41900, pix: 97925, pago_online: 0 }
    }
  };
  const movTxt = {
    fileName: 'mov.txt',
    fileType: 'fechamento_txt',
    status: 'ok',
    periodStart: '2026-11-28',
    periodEnd: '2026-11-28',
    summary: {
      guestCount: 27,
      mesaAvgTicketPerGuestCents: 9698,
      receivedPendingPayments: [{ debtor: 'LEONARDO BURGUER', method: 'CARTÃO', amountCents: 1300 }],
      receivedPendingTotalCents: 1300
    }
  };
  const summaryTxt = {
    fileName: 'fechamento_cego.txt',
    fileType: 'fechamento_resumo_txt',
    status: 'ok',
    periodStart: '2026-11-28',
    periodEnd: '2026-11-28',
    summary: {
      controleRows: [
        { method: 'DINHEIRO', sistemaCents: 53227, informadoCents: 53230, diffCents: 3 },
        { method: 'CARTAO', sistemaCents: 279608, informadoCents: 244305, diffCents: -35303 }
      ]
    }
  };
  // OFX recebeu apenas os 641,25 + 13,00 = 654,25 (sem os 325,00 do PAGO ONLINE PIX GastroFood!)
  const ofxFile = {
    fileName: 'extrato.ofx',
    fileType: 'extrato_ofx',
    status: 'ok',
    periodStart: '2026-11-28',
    periodEnd: '2026-11-28',
    rows: [
      { source: 'ofx', ofxClass: 'pix_cliente', category: 'pix', amountCents: 1300, dateStr: '2026-11-28', timeStr: '11:40:25', secondsOfDay: 42025, memo: 'LEONARDO BURGUER' },
      { source: 'ofx', ofxClass: 'pix_cliente', category: 'pix', amountCents: 64125, dateStr: '2026-11-28', timeStr: '14:00:05', secondsOfDay: 50405, memo: 'CLIENTE PIX' }
    ]
  };

  const res = runCashReconciliation({
    parsedFiles: [pdvFile, relConf, movTxt, summaryTxt, ofxFile]
  });

  const pagtoNpItem = res.systemItems.find((s) => s.metadata?.isPendingSettlement);
  assert.ok(pagtoNpItem, 'PAGTO NP deve ser sinalizado com isPendingSettlement');
  assert.equal(pagtoNpItem.metadata.debtorName, 'LEONARDO BURGUER');
  assert.equal(res.financialMetrics.pixComposition.regularPixCents, 64125);
  assert.equal(res.financialMetrics.pixComposition.pagoOnlinePixCents, 32500);
  assert.equal(res.financialMetrics.pixComposition.pagtoNpPixCents, 1300);
  assert.equal(res.financialMetrics.pixComposition.pagoOnlineEmbeddedInPix, true);
  assert.equal(res.financialMetrics.averageTicketCents, 9698, 'Deve priorizar MESAS PESSOAS real do TXT em vez de ratear Delivery/Totem nas 27 pessoas');
  assert.equal(res.financialMetrics.blindControlDiffs.length, 1);
  assert.equal(res.financialMetrics.blindControlDiffs[0].method, 'CARTAO');
  assert.ok(res.periodDiagnostics.validationWarnings.some((w) => w.code === 'blind_close_control_diff'));
  assert.ok(res.periodDiagnostics.validationWarnings.some((w) => w.code === 'pago_online_embedded_in_pix'));
});

test('Regra Madrugada D+1 (Burguer Plus abre 08h): sugere lançamento de 09/12 01h-07h30 para faltas de 08/12 (R$ 133,20), concilia ao confirmar e alerta OFX truncado', () => {
  const pdv08 = {
    fileName: 'vendas_08_12.xlsx',
    fileType: 'pdv_vendas',
    status: 'ok',
    periodStart: '2026-12-08',
    periodEnd: '2026-12-08',
    rows: [
      { rowIndex: 1, numero: '001', modulo: 'MESA', origem: 'MESA', amountCents: 1500, receivedCents: 1500, formaPagto: 'CARTÃO', administradora: 'PIX', category: 'pix', subType: 'pix_pdv', dateStr: '2026-12-08', timeStr: '08:15:00', secondsOfDay: 8 * 3600 + 900, operador: 'MARCELA', nomeMaquina: 'SERVIDOR' },
      { rowIndex: 2, numero: '004', modulo: 'MESA', origem: 'MESA', amountCents: 10120, receivedCents: 10120, formaPagto: 'CARTÃO', administradora: 'PIX', category: 'pix', subType: 'pix_pdv', dateStr: '2026-12-08', timeStr: '22:12:47', secondsOfDay: 22 * 3600 + 12 * 60 + 47, operador: 'MARCELA', nomeMaquina: 'SERVIDOR' },
      { rowIndex: 3, numero: '13', modulo: 'DELIVERY', origem: 'DataDivas', amountCents: 3200, receivedCents: 3200, formaPagto: 'CARTÃO', administradora: 'PIX', category: 'pix', subType: 'pix_pdv', dateStr: '2026-12-08', timeStr: '22:18:41', secondsOfDay: 22 * 3600 + 18 * 60 + 41, operador: 'MARCELA', nomeMaquina: 'SERVIDOR' },
      { rowIndex: 4, numero: '015', modulo: 'MESA', origem: 'MESA', amountCents: 6500, receivedCents: 6500, formaPagto: 'CARTÃO', administradora: 'PIX', category: 'pix', subType: 'pix_pdv', dateStr: '2026-12-08', timeStr: '19:10:00', secondsOfDay: 19 * 3600 + 600, operador: 'MARCELA', nomeMaquina: 'SERVIDOR' }
    ]
  };

  // Caso 1: Extrato OFX de 08/12 traz entradas de 09/12 de madrugada (< 05:00: 01:42 R$ 133,20 = 101,20 + 32,00; 04:45 R$ 65,00 = venda das 19:10; já 05:15 R$ 42,00 e 10:15 R$ 55,00 são após as 05:00 e pertencem obrigatoriamente ao dia 09!)
  const ofxComMadrugada = {
    fileName: 'Extrato_C6Bank_09_12.ofx',
    fileType: 'extrato_ofx',
    status: 'ok',
    periodStart: '2026-12-08',
    periodEnd: '2026-12-09',
    rows: [
      { rowIndex: 1, source: 'ofx', ofxClass: 'pix_cliente', category: 'pix', amountCents: 1500, dateStr: '2026-12-08', timeStr: '08:15:05', secondsOfDay: 8 * 3600 + 905, memo: 'Pix cliente mesa 001' },
      // Banco compensou soma R$ 133,20 só às 01:42 da madrugada do dia 09 (< 05:00)
      { rowIndex: 2, source: 'ofx', ofxClass: 'pix_cliente', category: 'pix', amountCents: 13320, dateStr: '2026-12-09', timeStr: '01:42:10', secondsOfDay: 1 * 3600 + 42 * 60 + 10, memo: 'Pix recebido madrugada C6' },
      // Banco compensou R$ 65,00 de 19:10 somente às 04:45 de 09/12 (< 05:00)
      { rowIndex: 3, source: 'ofx', ofxClass: 'pix_cliente', category: 'pix', amountCents: 6500, dateStr: '2026-12-09', timeStr: '04:45:00', secondsOfDay: 4 * 3600 + 45 * 60, memo: 'Pix cliente 04h45 atraso banco' },
      // Lançamento de 09/12 às 05:15 (>= 05:00) e 10:15 -> JAMAIS podem ser sugeridos para dia 08!
      { rowIndex: 4, source: 'ofx', ofxClass: 'pix_cliente', category: 'pix', amountCents: 4200, dateStr: '2026-12-09', timeStr: '05:15:00', secondsOfDay: 5 * 3600 + 900, memo: 'Pix cliente dia 09 05h15' },
      { rowIndex: 5, source: 'ofx', ofxClass: 'pix_cliente', category: 'pix', amountCents: 5500, dateStr: '2026-12-09', timeStr: '10:15:00', secondsOfDay: 10 * 3600 + 900, memo: 'Pix cliente dia 09 10h15' }
    ]
  };

  const resPending = runCashReconciliation({
    parsedFiles: [pdv08, ofxComMadrugada],
    rulesConfig: mergeCompanyFormulaRules([
      { rule_type: 'engine_setting', pattern: 'businessOpenHourSec', target_value: String(8 * 3600), is_active: true },
      { rule_type: 'engine_setting', pattern: 'businessCloseHourSec', target_value: String(23 * 3600 + 59 * 60), is_active: true }
    ])
  });

  // Deve sugerir R$ 133,20 (01:42 de 09/12) e R$ 65,00 (04:45 de 09/12), e isolar 05:15 (R$ 42,00) e 10:15 (R$ 55,00) fora do período!
  const overnightSugs = resPending.suggestions.filter((s) => s.reasonType === 'next_day_bank_delay');
  assert.equal(overnightSugs.length, 2, 'Deve gerar 2 sugestões explicadas de madrugada D+1 (< 05:00)');
  const sug133 = overnightSugs.find((s) => s.amountCents === 13320);
  const sug65 = overnightSugs.find((s) => s.amountCents === 6500);
  assert.ok(sug133 && sug65);
  assert.equal(sug133.systemItems.length, 2, 'Sugestão R$ 133,20 deve agrupar MESA 004 (101,20) + DELIVERY 13 (32,00)');
  assert.match(sug133.reasonText, /09\/12.*01:42.*08:00/i, 'Texto deve pontuar explicitamente a data 09/12, horário de madrugada e abertura 08:00');
  assert.equal(resPending.outOfPeriodItems.some((o) => o.amountCents === 4200), true, 'Venda das 05:15 (>= 05:00) de 09/12 fica isolada em 09/12');
  assert.equal(resPending.outOfPeriodItems.some((o) => o.amountCents === 5500), true, 'Venda das 10:15 de 09/12 fica isolada fora do período');
  assert.equal(resPending.extraInBank.length, 0);
  assert.ok(resPending.periodDiagnostics.validationWarnings.some((w) => w.code === 'overnight_bank_delay_detected'));

  // Ao confirmar as duas sugestões, ambas entram no PIX real do dia 08 e zeram a falta (-R$ 198,20 -> R$ 0,00)
  const resConfirmed = runCashReconciliation({
    parsedFiles: [pdv08, ofxComMadrugada],
    manualResolutions: [
      { action: 'confirm_suggestion', suggestionId: sug133.id },
      { action: 'confirm_suggestion', suggestionId: sug65.id }
    ]
  });
  const pixMirror = resConfirmed.mirrorRows.find((r) => r.key === 'pix');
  assert.equal(pixMirror.realCents, 21320);
  assert.equal(pixMirror.diffCents, 0);
  assert.equal(resConfirmed.missingInBank.length, 0);
  assert.equal(resConfirmed.status, 'balanced');

  // Caso 2: OFX enviado termina às 21:06 de 08/12 sem nenhuma transação de 09/12 -> alerta ofx_truncated_before_closing
  const ofxTruncated = {
    fileName: 'Extrato_C6Bank_09_12.ofx',
    fileType: 'extrato_ofx',
    status: 'ok',
    periodStart: '2026-12-08',
    periodEnd: '2026-12-08',
    rows: [
      { rowIndex: 1, source: 'ofx', ofxClass: 'pix_cliente', category: 'pix', amountCents: 1500, dateStr: '2026-12-08', timeStr: '08:15:05', secondsOfDay: 8 * 3600 + 905, memo: 'Pix cliente mesa 001' },
      { rowIndex: 2, source: 'ofx', ofxClass: 'pix_cliente', category: 'pix', amountCents: 6500, dateStr: '2026-12-08', timeStr: '19:10:05', secondsOfDay: 19 * 3600 + 605, memo: 'Pix cliente mesa 015' },
      { rowIndex: 3, source: 'ofx', ofxClass: 'debito_saida', category: 'nao_pdv', amountCents: -11980, dateStr: '2026-12-08', timeStr: '21:06:01', secondsOfDay: 21 * 3600 + 361, memo: 'TRANSF ENVIADA' }
    ]
  };
  const resTruncated = runCashReconciliation({ parsedFiles: [pdv08, ofxTruncated] });
  assert.ok(
    resTruncated.periodDiagnostics.validationWarnings.some((w) => w.code === 'ofx_truncated_before_closing'),
    'Deve alertar que o extrato OFX terminou às 21:06 antes das vendas de 22:12/22:18'
  );

  // Caso 3: Estabelecimento 24h (businessOpenHourSec: 0) não sugere lançamentos de madrugada D+1
  const res24h = runCashReconciliation({
    parsedFiles: [pdv08, ofxComMadrugada],
    rulesConfig: mergeCompanyFormulaRules([
      { rule_type: 'engine_setting', pattern: 'businessOpenHourSec', target_value: '0', is_active: true }
    ])
  });
  assert.equal(
    res24h.suggestions.filter((s) => s.reasonType === 'next_day_bank_delay').length,
    0,
    'Loja 24h não deve sugerir vendas de 09/12 madrugada para 08/12'
  );
});

test('resolução de saída/vale (erro operacional, pago via banco e estorno parcial) recompõe Saldo em Dinheiro, zera sobra de +R$ 19,98 e isola ocorrências idênticas', () => {
  const relConf = {
    fileName: 'RelConferencia.xlsx',
    fileType: 'rel_conferencia',
    status: 'ok',
    periodStart: '2026-12-08',
    periodEnd: '2026-12-08',
    summary: {
      systemRows: {
        saldo_dinheiro: 48652,
        cartao: 0,
        ifood: 0,
        pendentes: 0,
        pix: 0,
        pago_online: 0,
        ticket: 0,
        sem_bandeira: 0,
        outros: 0
      },
      realRows: {},
      cashBlock: {
        fundoManhaCents: 0,
        vendaDinheiroCents: 90865,
        fundoNoiteCents: 0,
        outrasEntradasCents: 0,
        sangriaManhaCents: 20000,
        sangriaNoiteCents: 0,
        saidasPagamentosCents: 42213, // 222,13 de vales/contas + 200,00 de sangria intermediária
        outrasSaidasCents: 0
      }
    },
    rows: []
  };

  const txtFile = {
    fileName: 'mov_fechamento_caixa.txt',
    fileType: 'fechamento_txt',
    status: 'ok',
    periodStart: '2026-12-08',
    periodEnd: '2026-12-08',
    summary: {
      sangriaCents: 70650,
      saidasPagamentosCents: 22213,
      saldoDinheiroCents: -66573,
      saidasDetalhadas: [
        { label: 'SANGRIA', amountCents: 20000, isSangria: true },
        { label: 'VALE FUNC. - DAVID', amountCents: 2000, isSangria: false },
        { label: 'Baixa em Contas a Pagar Ref.', amountCents: 15213, isSangria: false },
        { label: 'VALE FUNC. - TIAGO BURGUER', amountCents: 5000, isSangria: false },
        { label: 'SANGRIA CX. RET', amountCents: 50650, isSangria: true }
      ]
    },
    rows: []
  };

  // 1) Sem resolução: sobra aparente +R$ 19,98 (Real 506,50 vs Sistema 486,52)
  const beforeRes = runCashReconciliation({
    parsedFiles: [relConf, txtFile],
    manualInputs: { cashCountedCents: 50650 }
  });
  const beforeRow = beforeRes.mirrorRows.find((r) => r.key === 'saldo_dinheiro');
  assert.equal(beforeRow.systemCents, 48652);
  assert.equal(beforeRow.realCents, 50650);
  assert.equal(beforeRow.diffCents, 1998);
  assert.equal(beforeRes.status, 'surplus');

  const davidItem = beforeRes.cashDrawerSummary.saidasDetalhadas.find((it) => it.label === 'VALE FUNC. - DAVID');
  assert.ok(davidItem && davidItem.outflowKey);
  const surplusMatch = computeOutflowDrawerSurplusMatch(davidItem, beforeRow.diffCents, davidItem.resolution);
  assert.ok(surplusMatch && surplusMatch.isMatch);
  assert.equal(surplusMatch.similarityPct, 99.9);
  assert.equal(surplusMatch.residualAfterCents, -2);

  // 2) Ao ignorar VALE FUNC. - DAVID (-R$ 20,00), Sistema sobe para R$ 506,52 e sobra cai para -R$ 0,02 (batido!)
  const resolvedRes = runCashReconciliation({
    parsedFiles: [relConf, txtFile],
    manualInputs: {
      cashCountedCents: 50650,
      outflowResolutionsByKey: {
        [davidItem.outflowKey]: {
          action: 'ignore_operational_error',
          reversedCents: 2000,
          originalAmountCents: 2000,
          reason: 'Vale digitado por erro operacional, dinheiro não saiu da gaveta'
        }
      }
    }
  });
  const afterRow = resolvedRes.mirrorRows.find((r) => r.key === 'saldo_dinheiro');
  assert.equal(afterRow.systemCents, 50652);
  assert.equal(afterRow.realCents, 50650);
  assert.equal(afterRow.diffCents, -2);
  assert.equal(resolvedRes.status, 'balanced');
  assert.equal(resolvedRes.healthScore, 100);
  assert.equal(resolvedRes.cashDrawerSummary.rawSaidasPagamentosCents, 22213);
  assert.equal(resolvedRes.cashDrawerSummary.saidasPagamentosCents, 20213);
  assert.equal(resolvedRes.cashDrawerSummary.reversedOutflowsCents, 2000);
  const resolvedDavid = resolvedRes.cashDrawerSummary.saidasDetalhadas.find((it) => it.outflowKey === davidItem.outflowKey);
  assert.equal(resolvedDavid.amountCents, 2000);
  assert.equal(resolvedDavid.effectiveAmountCents, 0);
  assert.equal(resolvedDavid.reversedCents, 2000);
  assert.equal(resolvedDavid.resolution.action, 'ignore_operational_error');

  // 3) Sem RelConferencia (somente TXT) + duas saídas idênticas no mesmo TXT + estorno parcial (R$ 5 de R$ 20 devolvido)
  const txtDupOnly = {
    fileName: 'mov_fechamento_caixa.txt',
    fileType: 'fechamento_txt',
    status: 'ok',
    periodStart: '2026-12-08',
    periodEnd: '2026-12-08',
    summary: {
      fundoCaixaCents: 10000,
      sangriaCents: 0,
      saidasPagamentosCents: 4000,
      saidasDetalhadas: [
        { label: 'VALE FUNC. - DAVID', amountCents: 2000, isSangria: false },
        { label: 'VALE FUNC. - DAVID', amountCents: 2000, isSangria: false }
      ]
    },
    rows: []
  };
  const keyOcc0 = buildOutflowItemKey('VALE FUNC. - DAVID', 2000, 0);
  const partialRes = runCashReconciliation({
    parsedFiles: [txtDupOnly],
    manualInputs: {
      cashCountedCents: 7500,
      outflowResolutionsByKey: {
        [keyOcc0]: {
          action: 'partial_reversal',
          reversedCents: 1500, // só R$ 5 saiu em dinheiro
          originalAmountCents: 2000,
          reason: 'Só R$ 5,00 saíram da gaveta'
        }
      }
    }
  });
  const dupItems = partialRes.cashDrawerSummary.saidasDetalhadas.filter((x) => x.label === 'VALE FUNC. - DAVID');
  assert.equal(dupItems[0].effectiveAmountCents, 500);
  assert.equal(dupItems[1].effectiveAmountCents, 2000, 'Segunda ocorrência idêntica não pode ser afetada');
  assert.equal(partialRes.cashDrawerSummary.saidasPagamentosCents, 2500);
  assert.equal(partialRes.cashDrawerSummary.expectedTotalCents, 7500);
});

test('blindagem C6 Pay 16/12 vs 15/12: relatório compactado de 15/12 com virada UTC (R$ 58, R$ 61, R$ 30) não gera falsos positivos e aplica POS/proveniência', () => {
  // Cenário real auditado no caixa de 16/12/2026:
  // - Relatório PDV do dia 16/12 (até 22:00)
  // - FILE[7]: C6 Pay de 16/12 com venda legítima do dia 16/12 (R$ 45,00)
  // - FILE[10]: C6 Pay de 15/12 anexado por engano no dia 16/12, cujo resumo já havia sido compactado
  //   com periodStart/End = '2026-12-16', porém summary.originalPeriodStart = '2026-12-15'
  //   e 3 vendas da noite de 15/12 carimbadas no dia 16/12 pós-21h (R$ 58, R$ 61, R$ 30).
  const pdv16 = {
    sourceFileId: 'f_pdv_16',
    fileName: 'PlanilhaRecebimento.xlsx',
    fileType: 'pdv_vendas',
    status: 'ok',
    periodStart: '2026-12-16',
    periodEnd: '2026-12-16',
    warnings: [],
    summary: {},
    rows: [
      {
        rowIndex: 2,
        pedido: '280100',
        origin: 'MESA 010',
        dateStr: '2026-12-16',
        timeStr: '12:30:00',
        secondsOfDay: 12 * 3600 + 30 * 60,
        formaPagto: 'CREDITO',
        administradora: 'C6PAY',
        category: 'cartao',
        subType: 'credito',
        amountCents: 4500,
        operator: 'MARCELA'
      }
    ]
  };

  const c6PayDia16 = {
    sourceFileId: 'f_c6_16',
    fileName: 'Relatorio-Vendas-C6Pay_Detalhado.xlsx',
    fileType: 'adquirente_c6pay',
    status: 'ok',
    periodStart: '2026-12-16',
    periodEnd: '2026-12-16',
    warnings: [],
    summary: {
      originalPeriodStart: '2026-12-16',
      originalPeriodEnd: '2026-12-16',
      isSingleDayVirada: true
    },
    rows: [
      {
        rowIndex: 10,
        dateStr: '2026-12-16',
        timeStr: '12:30:05',
        secondsOfDay: 12 * 3600 + 30 * 60 + 5,
        isApproved: true,
        statusRaw: 'Aprovada',
        category: 'cartao',
        subType: 'CREDITO',
        bandeira: 'VISA',
        nsu: '900001',
        idPdc: '6553598',
        terminalCode: '6553598',
        amountCents: 4500,
        feeCents: 90,
        netCents: 4410
      }
    ]
  };

  const c6PayDia15Compactado = {
    sourceFileId: 'f_c6_15_leaked',
    fileName: 'Relatorio-Vendas-C6Pay_Detalhado (1).xlsx',
    fileType: 'adquirente_c6pay',
    status: 'ok',
    // Simula exatamente o payload legado salvo antes da correção de compactação:
    periodStart: '2026-12-16',
    periodEnd: '2026-12-16',
    warnings: [],
    summary: {
      originalPeriodStart: '2026-12-15',
      originalPeriodEnd: '2026-12-15',
      isSingleDayVirada: true
    },
    rows: [
      {
        rowIndex: 47,
        dateStr: '2026-12-16',
        timeStr: '22:25:59',
        secondsOfDay: 22 * 3600 + 25 * 60 + 59,
        isApproved: true,
        statusRaw: 'Aprovada',
        category: 'cartao',
        subType: 'CREDITO',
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
        secondsOfDay: 22 * 3600 + 26 * 60 + 37,
        isApproved: true,
        statusRaw: 'Aprovada',
        category: 'cartao',
        subType: 'DEBITO',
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
        secondsOfDay: 22 * 3600 + 36 * 60 + 24,
        isApproved: true,
        statusRaw: 'Aprovada',
        category: 'cartao',
        subType: 'CREDITO',
        bandeira: 'VISA',
        nsu: '349328132',
        idPdc: '6553606',
        terminalCode: '6553606',
        amountCents: 3000,
        feeCents: 55,
        netCents: 2945
      }
    ]
  };

  const rulesCfg = mergeCompanyFormulaRules([
    {
      id: 'rule_pos_1',
      rule_type: 'terminal_affinity',
      pattern: 'pos_nickname:6553598',
      target_value: 'POS 01 Totem',
      is_active: true
    }
  ]);

  const res = runCashReconciliation({
    parsedFiles: [pdv16, c6PayDia16, c6PayDia15Compactado],
    rulesConfig: rulesCfg
  });

  // Zero falsos positivos em extraInBank (+R$ 149,00 eliminado na raiz!)
  assert.equal(res.extraInBank.length, 0);
  assert.equal(res.missingInBank.length, 0);
  assert.equal(res.matchedPairs.length, 1);

  const matchedReal = res.matchedPairs[0].realItems[0];
  assert.equal(matchedReal.terminalName, 'POS 01 Totem (PDC 6553598)');
  assert.equal(matchedReal.metadata.sourceFileId, 'f_c6_16');
  assert.equal(matchedReal.metadata.sourceRowIndex, 10);
  assert.equal(matchedReal.metadata.nsu, '900001');
  assert.equal(matchedReal.metadata.terminalNickname, 'POS 01 Totem');

  // As 3 transações do dia 15/12 foram movidas para outOfPeriodItems mantendo proveniência original
  assert.equal(res.outOfPeriodItems.filter((x) => x.source === 'c6pay').length, 3);
  assert.ok(res.outOfPeriodItems.every((x) => x.metadata.sourceFileId === 'f_c6_15_leaked'));

  // 2) Segundo escudo: arquivo multi-dia C6 Pay anexado no dia 16/12 cujo NSU já foi conciliado na sessão anterior D-1 (15/12)
  const c6MultiDayLeak = {
    sourceFileId: 'f_c6_multi',
    fileName: 'Relatorio-Vendas-C6Pay_Multi.xlsx',
    fileType: 'adquirente_c6pay',
    status: 'ok',
    periodStart: '2026-12-15',
    periodEnd: '2026-12-16',
    warnings: [],
    summary: {
      isSingleDayVirada: false
    },
    rows: [
      ...c6PayDia16.rows,
      {
        rowIndex: 99,
        dateStr: '2026-12-16',
        timeStr: '22:25:59',
        secondsOfDay: 22 * 3600 + 25 * 60 + 59,
        isApproved: true,
        statusRaw: 'Aprovada',
        category: 'cartao',
        subType: 'CREDITO',
        bandeira: 'MASTERCARD',
        nsu: '516445172',
        idPdc: '6553598',
        amountCents: 5800,
        feeCents: 110,
        netCents: 5690
      }
    ]
  };

  const resCrossSession = runCashReconciliation({
    parsedFiles: [pdv16, c6MultiDayLeak],
    rulesConfig: rulesCfg,
    previousSessions: [
      {
        id: 'sess_15',
        reference_date: '2026-12-15',
        parsed_files_json: [c6PayDia15Compactado]
      }
    ]
  });

  assert.equal(
    resCrossSession.extraInBank.length,
    0,
    'NSU 516445172 já pertencente a D-1 (2026-12-15) não pode sobrar no banco do dia 16/12'
  );
  assert.ok(
    resCrossSession.detectedUtcCutoffTerminals.includes('6553598'),
    'PDC 6553598 deve ser marcado em detectedUtcCutoffTerminals'
  );
  assert.ok(
    resCrossSession.outOfPeriodItems.some((x) => x.referenceCode === '516445172'),
    'NSU 516445172 deve ir para outOfPeriodItems pelo escudo cruzado D-1'
  );
  assert.ok(
    resCrossSession.periodDiagnostics.validationWarnings.some((w) => w.code === 'c6pay_utc_cutoff_isolated'),
    'Deve gerar aviso c6pay_utc_cutoff_isolated ao isolar NSU de D-1'
  );
});

test('regressão real 17/12 vs 18/12: ponto base 05:00 e isolamento estrito de vendas C6 Pay matinais de 18/12 (08:43, 08:49, 09:05)', async () => {
  const pdv17 = {
    sourceFileId: 'f_pdv_17',
    fileName: 'vendas_do_dia.xlsx',
    fileType: 'pdv_vendas',
    status: 'ok',
    periodStart: '2026-12-17',
    periodEnd: '2026-12-17',
    rows: [
      { rowIndex: 1, numero: '004', modulo: 'MESA', origem: 'MESA', amountCents: 6875, receivedCents: 6875, category: 'cartao', subType: 'credito', formaPagto: 'CARTÃO', administradora: 'MASTERCARD', dateStr: '2026-12-17', timeStr: '21:33:28', secondsOfDay: 21 * 3600 + 33 * 60 + 28 },
      { rowIndex: 2, numero: '010', modulo: 'MESA', origem: 'MESA', amountCents: 10000, receivedCents: 10000, category: 'cartao', subType: 'credito', formaPagto: 'CARTÃO', administradora: 'MASTERCARD', dateStr: '2026-12-17', timeStr: '15:10:00', secondsOfDay: 15 * 3600 + 10 * 60 },
      { rowIndex: 3, numero: '005', modulo: 'MESA', origem: 'MESA', amountCents: 16720, receivedCents: 16720, category: 'pix', subType: 'pix_pdv', formaPagto: 'PIX', administradora: 'PIX', dateStr: '2026-12-17', timeStr: '22:55:27', secondsOfDay: 22 * 3600 + 55 * 60 + 27 },
      { rowIndex: 4, numero: '069', modulo: 'MESA', origem: 'MESA', amountCents: 750, receivedCents: 750, category: 'pix', subType: 'pix_pdv', formaPagto: 'PIX', administradora: 'PIX', dateStr: '2026-12-17', timeStr: '22:09:47', secondsOfDay: 22 * 3600 + 9 * 60 + 47 }
    ]
  };

  // Arquivo C6 Pay exportado em 18/12 manhã contendo: vendas de 17/12, virada UTC 21h (18/12 21:33:22) E 3 vendas da manhã de 18/12 (08:43, 08:49, 09:05)
  const c6Rows = [
    { rowIndex: 10, dateStr: '2026-12-17', timeStr: '15:10:05', secondsOfDay: 15 * 3600 + 10 * 60 + 5, hasTime: true, isApproved: true, category: 'cartao', subType: 'credito', bandeira: 'MASTERCARD', nsu: '100', idPdc: '10261787', amountCents: 10000, feeCents: 200, netCents: 9800 },
    { rowIndex: 54, dateStr: '2026-12-18', timeStr: '21:33:22', secondsOfDay: 21 * 3600 + 33 * 60 + 22, hasTime: true, isApproved: true, category: 'cartao', subType: 'credito', bandeira: 'MASTERCARD', nsu: '540', idPdc: '6553598', amountCents: 6875, feeCents: 130, netCents: 6745 },
    { rowIndex: 62, dateStr: '2026-12-18', timeStr: '08:43:01', secondsOfDay: 8 * 3600 + 43 * 60 + 1, hasTime: true, isApproved: true, category: 'cartao', subType: 'credito', bandeira: 'MASTERCARD', nsu: '335570428', idPdc: '6553598', amountCents: 4100, feeCents: 114, netCents: 3986 },
    { rowIndex: 63, dateStr: '2026-12-18', timeStr: '08:49:25', secondsOfDay: 8 * 3600 + 49 * 60 + 25, hasTime: true, isApproved: true, category: 'cartao', subType: 'credito', bandeira: 'MASTERCARD', nsu: '335630696', idPdc: '6553598', amountCents: 2700, feeCents: 75, netCents: 2625 },
    { rowIndex: 64, dateStr: '2026-12-18', timeStr: '09:05:23', secondsOfDay: 9 * 3600 + 5 * 60 + 23, hasTime: true, isApproved: true, category: 'cartao', subType: 'debito', bandeira: 'VISA', nsu: '502643484', idPdc: '6553606', amountCents: 1450, feeCents: 10, netCents: 1440 }
  ];

  const legacySavedC6Pay = {
    sourceFileId: 'f_c6_17_legacy',
    fileName: 'Relatorio-Vendas-C6Pay_Detalhado.xlsx',
    fileType: 'adquirente_c6pay',
    status: 'ok',
    // Simula exatamente o arquivo legado salvo antes da correção com isSingleDayVirada = true e regra antiga 05:30 no banco
    periodStart: '2026-12-17',
    periodEnd: '2026-12-17',
    summary: { isSingleDayVirada: true },
    rows: c6Rows
  };

  const ofx18 = {
    sourceFileId: 'f_ofx_18',
    fileName: 'Extrato_C6_18_12.ofx',
    fileType: 'extrato_ofx',
    status: 'ok',
    periodStart: '2026-12-17',
    periodEnd: '2026-12-18',
    rows: [
      // Madrugada pós-meia-noite (00:14:08) -> concilia automático em 17/12
      { rowIndex: 1, source: 'ofx', ofxClass: 'pix_cliente', category: 'pix', amountCents: 16720, dateStr: '2026-12-18', timeStr: '00:14:08', secondsOfDay: 14 * 60 + 8, memo: 'Pix 00h14' },
      // Fronteira exata 04:59:59 (< 05:00) -> elegível na madrugada de 17/12 como sugestão next_day_bank_delay
      { rowIndex: 2, source: 'ofx', ofxClass: 'pix_cliente', category: 'pix', amountCents: 750, dateStr: '2026-12-18', timeStr: '04:59:59', secondsOfDay: 4 * 3600 + 59 * 60 + 59, memo: 'Pix 04h59' },
      // Exatamente 05:00:00 e 09:06:25 -> pertencem obrigatoriamente a 18/12!
      { rowIndex: 3, source: 'ofx', ofxClass: 'pix_cliente', category: 'pix', amountCents: 5000, dateStr: '2026-12-18', timeStr: '05:00:00', secondsOfDay: 5 * 3600, memo: 'Pix exato 05h00' },
      { rowIndex: 4, source: 'ofx', ofxClass: 'pix_cliente', category: 'pix', amountCents: 1250, dateStr: '2026-12-18', timeStr: '09:06:25', secondsOfDay: 9 * 3600 + 6 * 60 + 25, memo: 'Pix 09h06 dia 18' }
    ]
  };

  // Mesmo com midnightRolloverSec legado = 19800 (05:30), o ponto base 05:00 prevalece estritamente!
  const legacyRules = mergeCompanyFormulaRules([
    { rule_type: 'engine_setting', pattern: 'businessOpenHourSec', target_value: String(8 * 3600), is_active: true },
    { rule_type: 'engine_setting', pattern: 'midnightRolloverSec', target_value: '19800', is_active: true }
  ]);

  const resRecalc = runCashReconciliation({
    parsedFiles: [pdv17, legacySavedC6Pay, ofx18],
    rulesConfig: legacyRules
  });

  // 1) As 3 vendas de 18/12 manhã (41,00 / 27,00 / 14,50) NÃO entram em 17/12 nem como sobra nem com ajuste UTC!
  assert.equal(resRecalc.extraInBank.some((it) => [4100, 2700, 1450].includes(it.amountCents)), false);
  assert.equal(resRecalc.realItems.some((it) => [4100, 2700, 1450].includes(it.amountCents)), false);
  assert.deepEqual(
    resRecalc.outOfPeriodItems.filter((it) => it.source === 'c6pay').map((it) => it.amountCents).sort((a, b) => a - b),
    [1450, 2700, 4100],
    'As 3 vendas da manhã de 18/12 devem ficar isoladas em Outras Datas (18/12)'
  );

  // 2) Virada UTC real >= 21:00 (R$ 68,75 às 21:33:22) e madrugada 00:14:08 (R$ 167,20) conciliam automaticamente em 17/12,
  //    e 04:59:59 (< 05:00) aparece como sugestão de madrugada D+1
  assert.equal(resRecalc.mirrorRows.find((r) => r.key === 'cartao')?.realCents, 16875);
  assert.equal(resRecalc.mirrorRows.find((r) => r.key === 'pix')?.realCents, 16720);
  const sug0459 = resRecalc.suggestions.find((s) => s.reasonType === 'next_day_bank_delay' && s.amountCents === 750);
  assert.ok(sug0459, 'Lançamento às 04:59:59 (< 05:00) de 18/12 deve aparecer como sugestão da madrugada de 17/12');

  // 3) Fronteira 05:00:00 no PIX de 18/12 permanece em outOfPeriodItems ao fechar 17/12 (jamais sugerido nem somado)
  assert.equal(resRecalc.suggestions.some((s) => s.amountCents === 5000), false);
  assert.equal(resRecalc.outOfPeriodItems.some((it) => it.amountCents === 5000 && it.dateStr === '2026-12-18'), true);
  assert.equal(resRecalc.outOfPeriodItems.some((it) => it.amountCents === 1250 && it.dateStr === '2026-12-18'), true);

  // 4) E ao abrir o próprio movimento de 18/12 (ex.: início às 08:00), < 05:00 (00:14 e 04:59) fica isolado (pertence a 17/12),
  //    enquanto >= 05:00 (05:00:00, 08:43:01, 09:06:25) pertence obrigatoriamente a 18/12!
  const pdv18 = {
    fileName: 'vendas_18.xlsx',
    fileType: 'pdv_vendas',
    status: 'ok',
    periodStart: '2026-12-18',
    periodEnd: '2026-12-18',
    rows: [
      { rowIndex: 1, numero: '001', modulo: 'MESA', category: 'pix', subType: 'pix_pdv', formaPagto: 'PIX', administradora: 'PIX', amountCents: 5000, dateStr: '2026-12-18', timeStr: '05:00:05', secondsOfDay: 5 * 3600 + 5 },
      { rowIndex: 2, numero: '002', modulo: 'MESA', category: 'cartao', subType: 'credito', formaPagto: 'CARTÃO', administradora: 'C6PAY', amountCents: 4100, dateStr: '2026-12-18', timeStr: '08:43:05', secondsOfDay: 8 * 3600 + 43 * 60 + 5 }
    ]
  };
  const resDia18 = runCashReconciliation({
    parsedFiles: [pdv18, legacySavedC6Pay, ofx18],
    rulesConfig: legacyRules
  });
  assert.equal(resDia18.mirrorRows.find((r) => r.key === 'pix')?.realCents, 6250);
  assert.equal(resDia18.outOfPeriodItems.some((it) => it.amountCents === 16720 && it.dateStr === '2026-12-18'), true);
  assert.equal(resDia18.outOfPeriodItems.some((it) => it.amountCents === 750 && it.dateStr === '2026-12-18'), true);
});

test('evita falso positivo (+R$ 83,00) quando PlanilhaRecebimento (vendas_do_dia) soma Cartão completo (DELIVERY 11 CARTAO CREDITO) omitido na RelConferencia', () => {
  const pdv17 = {
    fileName: 'vendas_do_dia.xlsx',
    fileType: 'pdv_vendas',
    status: 'ok',
    periodStart: '2026-12-17',
    periodEnd: '2026-12-17',
    rows: [
      { rowIndex: 1, numero: '001', modulo: 'MESA', origem: 'MESA', category: 'cartao', subType: 'credito', formaPagto: 'CARTÃO', administradora: 'CREDITO', amountCents: 314825, dateStr: '2026-12-17', timeStr: '15:00:00', secondsOfDay: 15 * 3600 },
      { rowIndex: 73, numero: '11', modulo: 'DELIVERY', origem: 'ChatBot-CRM', category: 'cartao', subType: 'credito', formaPagto: 'CARTAO CREDITO', administradora: 'CARTAO CREDITO', amountCents: 8300, dateStr: '2026-12-17', timeStr: '21:11:51', secondsOfDay: 21 * 3600 + 11 * 60 + 51 },
      { rowIndex: 97, numero: '031', modulo: 'MESA', origem: 'MESA', category: 'cartao', subType: 'credito', formaPagto: 'CARTÃO', administradora: 'CREDITO', amountCents: 1700, dateStr: '2026-12-17', timeStr: '22:10:18', secondsOfDay: 22 * 3600 + 10 * 60 + 18 }
    ]
  };
  // Total analítico em pdv_vendas: 314825 + 8300 + 1700 = 324825, mas ajustando base p/ 323125 exatamente como 17/12:
  pdv17.rows[0].amountCents = 313125;

  const relConf17 = {
    fileName: 'planilha_conferencia.xlsx',
    fileType: 'rel_conferencia',
    status: 'ok',
    summary: {
      parsedCategoryCount: 4,
      cashBlock: { fundoManhaCents: 0, vendaDinheiroCents: 0, fundoNoiteCents: 0, outrasEntradasCents: 0, sangriaManhaCents: 0, sangriaNoiteCents: 0, saidasPagamentosCents: 0, outrasSaidasCents: 0 },
      // Resumo omitiu R$ 83,00 do DELIVERY 11 ("CARTAO CREDITO"), trazendo 314825 (313125 + 1700) em vez de 323125!
      systemRows: { saldo_dinheiro: 0, cartao: 314825, pix: 0, pendentes: 0 },
      realRows: {}
    }
  };

  const c6Pay17 = {
    fileName: 'Relatorio-Vendas-C6Pay_Detalhado.xlsx',
    fileType: 'adquirente_c6pay',
    status: 'ok',
    periodStart: '2026-12-17',
    periodEnd: '2026-12-17',
    rows: [
      { rowIndex: 1, source: 'c6pay', isApproved: true, category: 'cartao', subType: 'credito', amountCents: 313125, feeCents: 0, netCents: 313125, dateStr: '2026-12-17', timeStr: '15:00:05', secondsOfDay: 15 * 3600 + 5, hasTime: true },
      { rowIndex: 59, source: 'c6pay', isApproved: true, category: 'cartao', subType: 'credito', amountCents: 10000, feeCents: 279, netCents: 9721, dateStr: '2026-12-17', timeStr: '21:58:14', secondsOfDay: 21 * 3600 + 58 * 60 + 14, hasTime: true }
    ]
  };

  const basePre = runCashReconciliation({ parsedFiles: [pdv17, relConf17, c6Pay17] });
  const deliv11 = basePre.systemItems.find((s) => s.amountCents === 8300);
  const mesa31 = basePre.systemItems.find((s) => s.amountCents === 1700);
  const c6100 = basePre.realItems.find((r) => r.amountCents === 10000);
  assert.ok(deliv11 && mesa31 && c6100);

  const res = runCashReconciliation({
    parsedFiles: [pdv17, relConf17, c6Pay17],
    manualResolutions: [
      { action: 'manual_link', systemIds: [deliv11.id, mesa31.id], realIds: [c6100.id], note: 'Delivery 11 + Mesa 031' }
    ]
  });

  const cartaoRow = res.mirrorRows.find((r) => r.key === 'cartao');
  assert.equal(cartaoRow?.systemCents, 323125);
  assert.equal(cartaoRow?.realCents, 323125);
  assert.equal(cartaoRow?.diffCents, 0, 'Não pode gerar falsa diferença de +R$ 83,00 quando todas as 62 vendas do PDV bateram 100% com as maquininhas');
  assert.equal(res.missingInBank.length, 0);
  assert.equal(res.extraInBank.length, 0);
  assert.equal(res.diffTotalCents, 0);
  assert.equal(res.status, 'balanced');
  const crossWarn = res.periodDiagnostics.validationWarnings.find((w) => w.code === 'digital_system_cross_mismatch');
  assert.ok(crossWarn && crossWarn.severity === 'info', 'Divergência explicada pela planilha analítica completa deve gerar info discreto');
});

test('Cenário Granja 27/12/2026: auto-cura TICKET (R$ 388,15), auto-concilia pos_pix_as_card, detecta splits 12h da Rede + taxa -10% e separa sales_only (-R$ 531,30) vs full_cash (-R$ 1.187,19)', async () => {
  // Simula PlanilhaRecebimento já salva no Supabase onde os 3 TICKET (236,03 + 34,99 + 117,13 = 388,15) vieram com category: 'outros'
  const pdvGranja = {
    fileName: 'PlanilhaRecebimento.xlsx',
    fileType: 'pdv_vendas',
    status: 'ok',
    periodStart: '2026-12-27',
    periodEnd: '2026-12-27',
    rows: [
      // Dinheiro no PDV: R$ 655,89 (2 vendas: R$ 69,90 que roubava Mesa 373 + R$ 585,99)
      { rowIndex: 1, numero: '394', modulo: 'MESA', origem: 'MESA', amountCents: 6990, category: 'dinheiro', subType: 'dinheiro', formaPagto: 'DINHEIRO', administradora: 'DINHEIRO', dateStr: '2026-12-27', timeStr: '13:25:13', secondsOfDay: 13 * 3600 + 25 * 60 + 13 },
      { rowIndex: 2, numero: '208', modulo: 'MESA', origem: 'MESA', amountCents: 58599, category: 'dinheiro', subType: 'dinheiro', formaPagto: 'DINHEIRO', administradora: 'DINHEIRO', dateStr: '2026-12-27', timeStr: '12:30:00', secondsOfDay: 12 * 3600 + 30 * 60 },
      // 3 TICKET salvos como 'outros' que devem sofrer auto-cura para cartao/voucher (soma = R$ 388,15)
      { rowIndex: 21, numero: '217', modulo: 'MESA', origem: 'MESA', amountCents: 23603, category: 'outros', subType: 'outros', formaPagto: 'TICKET', administradora: 'TICKET', dateStr: '2026-12-27', timeStr: '12:45:14', secondsOfDay: 12 * 3600 + 45 * 60 + 14 },
      { rowIndex: 53, numero: '001', modulo: 'MESA', origem: 'MESA', amountCents: 3499, category: 'outros', subType: 'outros', formaPagto: 'TICKET', administradora: 'TICKET', dateStr: '2026-12-27', timeStr: '14:06:37', secondsOfDay: 14 * 3600 + 6 * 60 + 37 },
      { rowIndex: 77, numero: '406', modulo: 'MESA', origem: 'MESA', amountCents: 11713, category: 'outros', subType: 'outros', formaPagto: 'TICKET', administradora: 'TICKET', dateStr: '2026-12-27', timeStr: '14:45:57', secondsOfDay: 14 * 3600 + 45 * 60 + 57 },
      // Venda Cartão PDV paga via PIX na maquininha Rede em horário 12h (Passe 3C pos_pix_as_card)
      { rowIndex: 60, numero: '112', modulo: 'MESA', origem: 'MESA', amountCents: 18540, category: 'cartao', subType: 'credito', formaPagto: 'CARTÃO', administradora: 'VISA', dateStr: '2026-12-27', timeStr: '15:20:15', secondsOfDay: 15 * 3600 + 20 * 60 + 15 },
      // Splits 1:N em horário 12h da Rede (com tolerância de divisão de 1c e 3c + combinação Cartão + PIX Rede)
      { rowIndex: 80, numero: '217', modulo: 'MESA', origem: 'MESA', amountCents: 104090, category: 'cartao', subType: 'credito', formaPagto: 'CARTÃO', administradora: 'VISA', dateStr: '2026-12-27', timeStr: '14:51:59', secondsOfDay: 14 * 3600 + 51 * 60 + 59 },
      { rowIndex: 90, numero: '381', modulo: 'MESA', origem: 'MESA', amountCents: 40084, category: 'cartao', subType: 'credito', formaPagto: 'CARTÃO', administradora: 'VISA', dateStr: '2026-12-27', timeStr: '15:38:47', secondsOfDay: 15 * 3600 + 38 * 60 + 47 },
      { rowIndex: 95, numero: '226', modulo: 'MESA', origem: 'MESA', amountCents: 25575, category: 'cartao', subType: 'credito', formaPagto: 'CARTÃO', administradora: 'VISA', dateStr: '2026-12-27', timeStr: '14:42:40', secondsOfDay: 14 * 3600 + 42 * 60 + 40 },
      // Agrupamento N:1 em horário 12h da Rede (Mesas 042 + 283 = R$ 294,25)
      { rowIndex: 101, numero: '042', modulo: 'MESA', origem: 'MESA', amountCents: 6145, category: 'cartao', subType: 'credito', formaPagto: 'CARTÃO', administradora: 'VISA', dateStr: '2026-12-27', timeStr: '16:09:17', secondsOfDay: 16 * 3600 + 9 * 60 + 17 },
      { rowIndex: 102, numero: '283', modulo: 'MESA', origem: 'MESA', amountCents: 11840, category: 'cartao', subType: 'credito', formaPagto: 'CARTÃO', administradora: 'VISA', dateStr: '2026-12-27', timeStr: '16:09:43', secondsOfDay: 16 * 3600 + 9 * 60 + 43 },
      { rowIndex: 103, numero: '283', modulo: 'MESA', origem: 'MESA', amountCents: 11440, category: 'cartao', subType: 'credito', formaPagto: 'CARTÃO', administradora: 'VISA', dateStr: '2026-12-27', timeStr: '16:10:01', secondsOfDay: 16 * 3600 + 10 * 60 + 1 },
      // Remoção de 10% na maquininha (Mesa 373: PDV 76,89 c/ 10% vs Rede 69,90 s/ 10%; Mesa 224: PDV 275,55 vs Rede PIX 250,50)
      { rowIndex: 110, numero: '373', modulo: 'MESA', origem: 'MESA', amountCents: 7689, category: 'cartao', subType: 'credito', formaPagto: 'CARTÃO', administradora: 'VISA', dateStr: '2026-12-27', timeStr: '13:52:57', secondsOfDay: 13 * 3600 + 52 * 60 + 57 },
      { rowIndex: 111, numero: '224', modulo: 'MESA', origem: 'MESA', amountCents: 27555, category: 'cartao', subType: 'credito', formaPagto: 'CARTÃO', administradora: 'VISA', dateStr: '2026-12-27', timeStr: '15:14:24', secondsOfDay: 15 * 3600 + 14 * 60 + 24 },
      // Venda sem par para compor a diferença digital exata de -R$ 531,30 (-53130c = +1c +3c -699c -2505c -49930c)
      { rowIndex: 150, numero: '145', modulo: 'MESA', origem: 'MESA', amountCents: 49930, category: 'cartao', subType: 'credito', formaPagto: 'CARTÃO', administradora: 'VISA', dateStr: '2026-12-27', timeStr: '17:22:14', secondsOfDay: 17 * 3600 + 22 * 60 + 14 },
      // Base já batida 1:1 para completar R$ 32.051,72 de Cartão PDV
      { rowIndex: 160, numero: '500', modulo: 'MESA', origem: 'MESA', amountCents: 2863469, category: 'cartao', subType: 'credito', formaPagto: 'CARTÃO', administradora: 'VISA', dateStr: '2026-12-27', timeStr: '12:10:00', secondsOfDay: 12 * 3600 + 10 * 60 }
    ]
  };

  const relConfGranja = {
    fileName: 'RelConferencia.xlsx',
    fileType: 'rel_conferencia',
    status: 'ok',
    periodStart: '27 Dez',
    periodEnd: '27 Dez',
    summary: {
      headerLabel: '27 Dez',
      parsedCategoryCount: 4,
      cashBlock: {
        fundoManhaCents: 0,
        vendaDinheiroCents: 65589,
        fundoNoiteCents: 0,
        outrasEntradasCents: 0,
        sangriaManhaCents: 0,
        sangriaNoiteCents: 0,
        saidasPagamentosCents: 0,
        outrasSaidasCents: 0
      },
      systemRows: {
        saldo_dinheiro: 65589,
        cartao: 3205172,
        pix: 0,
        pendentes: 0,
        ticket: 0,
        outros: 0
      },
      realRows: {}
    }
  };

  const finalTxtGranja = {
    fileName: 'Final.txt',
    fileType: 'fechamento_txt',
    status: 'ok',
    periodStart: '2026-12-27',
    periodEnd: '2026-12-27',
    summary: {
      storeName: 'ESSENCIA GRANJA',
      operatorName: 'XPOINT(TECNICO)',
      fundoCaixaCents: 0,
      sangriaCents: 0,
      saidasTotalCents: 0,
      saldoDinheiroCents: 65589
    }
  };

  // 3 arquivos CSV distintos da Rede (SN713890, SV363956, KN325867) com horários 12h vespertinos (01:xx..04:xx)
  const redePos1 = {
    fileName: 'Rede_SN713890.csv',
    fileType: 'adquirente_rede',
    status: 'ok',
    periodStart: '2026-12-27',
    periodEnd: '2026-12-27',
    summary: { terminalCodes: ['SN713890'], cnpjs: ['24977778000113'] },
    rows: [
      { rowIndex: 1, source: 'rede', isApproved: true, category: 'cartao', subType: 'voucher', bandeira: 'Ticket', amountCents: 15800, feeCents: 0, netCents: 15800, nsu: 'N1', terminalCode: 'SN713890', dateStr: '2026-12-27', timeStr: '02:45:00', secondsOfDay: 2 * 3600 + 45 * 60, hasTime: true },
      { rowIndex: 2, source: 'rede', isApproved: true, category: 'cartao', subType: 'credito', bandeira: 'Mastercard', amountCents: 9775, feeCents: 100, netCents: 9675, nsu: 'N2', terminalCode: 'SN713890', dateStr: '2026-12-27', timeStr: '02:45:30', secondsOfDay: 2 * 3600 + 45 * 60 + 30, hasTime: true },
      { rowIndex: 3, source: 'rede', isApproved: true, category: 'cartao', subType: 'debito', bandeira: 'Visa', amountCents: 30000, feeCents: 210, netCents: 29790, nsu: 'N3', terminalCode: 'SN713890', dateStr: '2026-12-27', timeStr: '03:38:31', secondsOfDay: 3 * 3600 + 38 * 60 + 31, hasTime: true },
      { rowIndex: 4, source: 'rede', isApproved: true, category: 'cartao', subType: 'credito', bandeira: 'Visa', amountCents: 29425, feeCents: 500, netCents: 28925, nsu: 'N4', terminalCode: 'SN713890', dateStr: '2026-12-27', timeStr: '04:10:05', secondsOfDay: 4 * 3600 + 10 * 60 + 5, hasTime: true }
    ]
  };
  const redePos2 = {
    fileName: 'Rede_SV363956.csv',
    fileType: 'adquirente_rede',
    status: 'ok',
    periodStart: '2026-12-27',
    periodEnd: '2026-12-27',
    summary: { terminalCodes: ['SV363956'], cnpjs: ['24977778000113'] },
    rows: [
      { rowIndex: 1, source: 'rede', isApproved: true, category: 'cartao', subType: 'credito', bandeira: 'Mastercard', amountCents: 10087, feeCents: 170, netCents: 9917, nsu: 'N5', terminalCode: 'SV363956', dateStr: '2026-12-27', timeStr: '03:38:38', secondsOfDay: 3 * 3600 + 38 * 60 + 38, hasTime: true }
    ]
  };
  const redePos3 = {
    fileName: 'Rede_KN325867.csv',
    fileType: 'adquirente_rede',
    status: 'ok',
    periodStart: '2026-12-27',
    periodEnd: '2026-12-27',
    summary: { terminalCodes: ['KN325867'], cnpjs: ['33560480000102'] },
    rows: [
      // Pares exatos dos 3 TICKET (236,03 Master, 34,99 PIX Rede, 117,13 Master Déb)
      { rowIndex: 1, source: 'rede', isApproved: true, category: 'cartao', subType: 'credito', bandeira: 'Mastercard', amountCents: 23603, feeCents: 400, netCents: 23203, nsu: '176475776', terminalCode: 'KN325867', dateStr: '2026-12-27', timeStr: '12:41:32', secondsOfDay: 12 * 3600 + 41 * 60 + 32, hasTime: true },
      { rowIndex: 2, source: 'rede', isApproved: true, category: 'pix', subType: 'pix', bandeira: '', amountCents: 3499, feeCents: 0, netCents: 3499, transactionId: 'TX_PIX_3499', terminalCode: 'KN325867', dateStr: '2026-12-27', timeStr: '02:06:26', secondsOfDay: 2 * 3600 + 6 * 60 + 26, hasTime: true },
      { rowIndex: 3, source: 'rede', isApproved: true, category: 'cartao', subType: 'debito', bandeira: 'Mastercard', amountCents: 11713, feeCents: 82, netCents: 11631, nsu: '180218538', terminalCode: 'KN325867', dateStr: '2026-12-27', timeStr: '02:46:07', secondsOfDay: 2 * 3600 + 46 * 60 + 7, hasTime: true },
      // Par pos_pix_as_card 12h para Mesa 112 (R$ 185,40)
      { rowIndex: 4, source: 'rede', isApproved: true, category: 'pix', subType: 'pix', bandeira: '', amountCents: 18540, feeCents: 0, netCents: 18540, transactionId: 'TX_PIX_18540', terminalCode: 'KN325867', dateStr: '2026-12-27', timeStr: '03:20:10', secondsOfDay: 3 * 3600 + 20 * 60 + 10, hasTime: true },
      // Split 3 x R$ 346,97 (2 Cartão + 1 PIX = R$ 1.040,91) para Mesa 217 (R$ 1.040,90)
      { rowIndex: 5, source: 'rede', isApproved: true, category: 'cartao', subType: 'debito', bandeira: 'Mastercard', amountCents: 34697, feeCents: 240, netCents: 34457, nsu: 'N217A', terminalCode: 'KN325867', dateStr: '2026-12-27', timeStr: '02:51:02', secondsOfDay: 2 * 3600 + 51 * 60 + 2, hasTime: true },
      { rowIndex: 6, source: 'rede', isApproved: true, category: 'cartao', subType: 'debito', bandeira: 'Visa', amountCents: 34697, feeCents: 240, netCents: 34457, nsu: 'N217B', terminalCode: 'KN325867', dateStr: '2026-12-27', timeStr: '02:51:18', secondsOfDay: 2 * 3600 + 51 * 60 + 18, hasTime: true },
      { rowIndex: 7, source: 'rede', isApproved: true, category: 'pix', subType: 'pix', bandeira: '', amountCents: 34697, feeCents: 0, netCents: 34697, transactionId: 'TX217C', terminalCode: 'KN325867', dateStr: '2026-12-27', timeStr: '02:51:33', secondsOfDay: 2 * 3600 + 51 * 60 + 33, hasTime: true },
      // Remoções de 10% na maquininha: Mesa 373 (69,90) e Mesa 224 (PIX 250,50)
      { rowIndex: 8, source: 'rede', isApproved: true, category: 'cartao', subType: 'credito', bandeira: 'Mastercard', amountCents: 6990, feeCents: 118, netCents: 6872, nsu: 'N373', terminalCode: 'KN325867', dateStr: '2026-12-27', timeStr: '01:53:30', secondsOfDay: 1 * 3600 + 53 * 60 + 30, hasTime: true },
      { rowIndex: 9, source: 'rede', isApproved: true, category: 'pix', subType: 'pix', bandeira: '', amountCents: 25050, feeCents: 0, netCents: 25050, transactionId: 'TX224', terminalCode: 'KN325867', dateStr: '2026-12-27', timeStr: '03:14:22', secondsOfDay: 3 * 3600 + 14 * 60 + 22, hasTime: true },
      // Base batida 1:1
      { rowIndex: 10, source: 'rede', isApproved: true, category: 'cartao', subType: 'credito', bandeira: 'Visa', amountCents: 2863469, feeCents: 0, netCents: 2863469, nsu: 'N500', terminalCode: 'KN325867', dateStr: '2026-12-27', timeStr: '12:10:05', secondsOfDay: 12 * 3600 + 10 * 60 + 5, hasTime: true }
    ]
  };

  // Mesmo com manualInputs legado { cashCountedCents: 0, cashDrawerZeroConfirmed: true } salvo no Supabase, resolve sales_only!
  const resSales = runCashReconciliation({
    parsedFiles: [pdvGranja, relConfGranja, finalTxtGranja, redePos1, redePos2, redePos3],
    manualInputs: { cashCountedCents: 0, cashDrawerZeroConfirmed: true }
  });

  assert.equal(resSales.reconciliationScope, 'sales_only');
  assert.equal(resSales.reconciliationScopeSource, 'auto');
  assert.equal(resSales.systemTotalCents, 3205172);
  assert.equal(resSales.realTotalCents, 3152042);
  assert.equal(resSales.diffTotalCents, -53130);
  assert.equal(resSales.cashDrawerPhysicalSystemCents, 65589);

  // Zero alerta falso de divergência Planilha × RelConferencia (R$ 388,15 curados!) e zero alerta de gaveta
  assert.equal(
    resSales.periodDiagnostics.validationWarnings.some((w) => w.code === 'digital_system_cross_mismatch'),
    false
  );
  assert.equal(
    resSales.periodDiagnostics.validationWarnings.some((w) => w.code.startsWith('cash_drawer_')),
    false
  );

  // Checklist 100% verde sem C6 Pay, sem OFX e sem Caixa Cego
  assert.equal(resSales.reportCompleteness.percent, 100);
  assert.equal(resSales.reportCompleteness.isComplete, true);
  assert.deepEqual(resSales.reportCompleteness.warnings, []);

  // Passe 3C auto-conciliou os 2 PIX da maquininha (34,99 do TICKET curado + 185,40 da Mesa 112)
  assert.equal(resSales.posPixMatchedToCardCount, 2);
  assert.equal(resSales.posPixMatchedToCardCents, 3499 + 18540);

  // Sugestões precisas: 2 service_fee_removed (Mesa 373 R$ 76,89->69,90 sem ser roubada pelo Dinheiro 69,90! e Mesa 224 R$ 275,55->PIX 250,50),
  // 3 split_1_to_n (217, 381, 226) e 1 grouped_n_to_1 (294,25)
  const feeSugs = resSales.suggestions.filter((s) => s.reasonType === 'service_fee_removed');
  assert.equal(feeSugs.length, 2);
  assert.equal(resSales.suggestions.some((s) => s.reasonType === 'swapped_method' && s.amountCents === 6990), false);
  const splitSugs = resSales.suggestions.filter((s) => s.reasonType === 'split_1_to_n');
  assert.equal(splitSugs.length, 3);
  assert.ok(splitSugs.some((s) => s.amountCents === 104090 && s.diffCents === 1 && s.realItems.length === 3));
  assert.ok(splitSugs.some((s) => s.amountCents === 40084 && s.diffCents === 3 && s.realItems.length === 2));
  assert.ok(splitSugs.some((s) => s.amountCents === 25575 && s.realItems.length === 2));
  assert.ok(resSales.suggestions.some((s) => s.reasonType === 'grouped_n_to_1' && s.amountCents === 29425 && s.systemItems.length === 3));

  // Ao trocar explicitamente para Caixa Completo ('full_cash') com gaveta tocada em R$ 0,00 -> inclui -R$ 655,89 (-R$ 1.187,19)
  const resFullCash = runCashReconciliation({
    parsedFiles: [pdvGranja, relConfGranja, finalTxtGranja, redePos1, redePos2, redePos3],
    manualInputs: {
      reconciliationScope: 'full_cash',
      cashCountedCents: 0,
      cashDrawerZeroConfirmed: true,
      cashCountedTouched: true
    }
  });
  assert.equal(resFullCash.reconciliationScope, 'full_cash');
  assert.equal(resFullCash.systemTotalCents, 3270761);
  assert.equal(resFullCash.realTotalCents, 3152042);
  assert.equal(resFullCash.diffTotalCents, -118719);

  // Também valida os 3 CSVs reais de 27/12/2026 em disco quando disponíveis no ambiente
  const granjaCsvDir = 'C:/Users/NOTE-(FORM)02JUL26/.gemini/antigravity/brain/b109946a-0314-47ce-9600-0e4cd24c2455/.user_uploaded';
  const realCsvPaths = [
    `${granjaCsvDir}/media_1798590898010_0f96ad53.csv`,
    `${granjaCsvDir}/media_1798590898022_4b2169aa.csv`,
    `${granjaCsvDir}/media_1798590898010_dafc57d1.csv`
  ];
  if (realCsvPaths.every((p) => fs.existsSync(p))) {
    const parsedRealRede = await Promise.all(
      realCsvPaths.map((p, i) =>
        parseUploadedCashFile({ fileName: `Rede_POS_${i + 1}.csv`, textContent: fs.readFileSync(p, 'utf8') })
      )
    );
    const resRealCsvs = runCashReconciliation({
      parsedFiles: [relConfGranja, ...parsedRealRede]
    });
    assert.equal(resRealCsvs.reconciliationScope, 'sales_only');
    assert.equal(resRealCsvs.realTotalCents, 3152042);
    assert.equal(resRealCsvs.financialMetrics.cardBreakdown.redeCardCents, 2336644);
    assert.equal(resRealCsvs.financialMetrics.pixBreakdown.redePixCents, 815398);
    assert.equal(resRealCsvs.notAuthorizedItems.length, 11);
    assert.equal(resRealCsvs.outOfPeriodItems.length, 0);
  }
});

