import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isBusinessDayIso,
  resolveExpectedSettlementDate,
  deduplicateAndConcatenateOfxPool,
  buildBankSettlementReconciliation
} from './cashBankSettlementEngine.mjs';

function deepFreeze(obj) {
  if (!obj || typeof obj !== 'object' || Object.isFrozen(obj)) return obj;
  Object.freeze(obj);
  for (const val of Object.values(obj)) {
    deepFreeze(val);
  }
  return obj;
}

test('resolveExpectedSettlementDate: D+0 para pix_conta e D+1 útil rolando fins de semana e feriados fixos', () => {
  // PIX Conta sempre D+0, inclusive em sábado ou feriado
  assert.equal(resolveExpectedSettlementDate('2026-05-16', 'pix_conta'), '2026-05-16');
  assert.equal(resolveExpectedSettlementDate('2026-12-25', 'pix_conta'), '2026-12-25');

  // Quarta normal -> Quinta (D+1)
  assert.equal(resolveExpectedSettlementDate('2026-05-13', 'c6pay'), '2026-05-14');
  assert.equal(resolveExpectedSettlementDate('2026-05-13', 'rede'), '2026-05-14');
  assert.equal(resolveExpectedSettlementDate('2026-05-13', 'pix_maquininha'), '2026-05-14');
  assert.equal(resolveExpectedSettlementDate('2026-05-13', 'cartao_outros'), '2026-05-14');

  // Fim de semana: Sex (15/05), Sáb (16/05) e Dom (17/05) liquidam todos na Segunda (18/05)
  assert.equal(resolveExpectedSettlementDate('2026-05-15', 'c6pay'), '2026-05-18');
  assert.equal(resolveExpectedSettlementDate('2026-05-16', 'c6pay'), '2026-05-18');
  assert.equal(resolveExpectedSettlementDate('2026-05-17', 'c6pay'), '2026-05-18');

  // Feriados nacionais fixos:
  // Tiradentes 2026-04-21 (terça) -> venda de segunda 20/04 cai na quarta 22/04
  assert.equal(isBusinessDayIso('2026-04-21'), false);
  assert.equal(resolveExpectedSettlementDate('2026-04-20', 'c6pay'), '2026-04-22');

  // Dia do Trabalhador 2026-05-01 (sexta) -> venda de quinta 30/04 rola sex(feriado)+sáb+dom -> seg 04/05
  assert.equal(resolveExpectedSettlementDate('2026-04-30', 'rede'), '2026-05-04');

  // Consciência Negra 2026-11-20 (sexta) e Natal 2026-12-25 (sexta)
  assert.equal(resolveExpectedSettlementDate('2026-11-19', 'c6pay'), '2026-11-23');
  assert.equal(resolveExpectedSettlementDate('2026-12-24', 'c6pay'), '2026-12-28');
});

test('deduplicateAndConcatenateOfxPool: deduplica FITIDs sobrepostos (7d vs 30d) e classifica entryKind/acquirerHint', () => {
  const sessionSnapshots = [
    {
      sessionId: 'sess-14',
      referenceDate: '2026-05-14',
      shiftLabel: 'Diário',
      status: 'closed',
      parsedFilesSnapshot: [
        {
          fileName: 'c6_7dias.ofx',
          fileType: 'extrato_ofx',
          periodStart: '2026-05-10',
          periodEnd: '2026-05-15',
          summary: { bankKey: 'banco_336', bankLabel: 'Banco C6', acctLast4: '9988' },
          rows: [
            {
              dateStr: '2026-05-14',
              timeStr: '20:15:00',
              amountCents: 12500,
              trnType: 'CREDIT',
              isCredit: true,
              ofxClass: 'pix_cliente',
              memo: 'PIX RECEBIDO DE MARIA SILVA',
              fitid: 'FIT-PIX-001'
            },
            {
              dateStr: '2026-05-15',
              timeStr: '07:10:00',
              amountCents: 48500,
              trnType: 'CREDIT',
              isCredit: true,
              ofxClass: 'liquidacao_maquininha',
              memo: 'PAYGO ADMINISTRADORA LTDA',
              fitid: 'FIT-PAYGO-001'
            }
          ]
        }
      ]
    }
  ];

  const extraOfxFiles = [
    {
      id: 'extra-30d',
      fileName: 'c6_30dias.ofx',
      fileType: 'extrato_ofx',
      periodStart: '2026-05-01',
      periodEnd: '2026-05-30',
      summary: { bankKey: 'banco_336', bankLabel: 'Banco C6', acctLast4: '9988' },
      rows: [
        // Mesmos 2 FITIDs já presentes no extrato de 7 dias da sessão -> NÃO podem duplicar!
        {
          dateStr: '2026-05-14',
          timeStr: '20:15:00',
          amountCents: 12500,
          trnType: 'CREDIT',
          isCredit: true,
          ofxClass: 'pix_cliente',
          memo: 'PIX RECEBIDO DE MARIA SILVA',
          fitid: 'FIT-PIX-001'
        },
        {
          dateStr: '2026-05-15',
          timeStr: '07:10:00',
          amountCents: 48500,
          trnType: 'CREDIT',
          isCredit: true,
          ofxClass: 'liquidacao_maquininha',
          memo: 'PAYGO ADMINISTRADORA LTDA',
          fitid: 'FIT-PAYGO-001'
        },
        // Novo estorno presente apenas no extrato de 30 dias
        {
          dateStr: '2026-05-19',
          timeStr: '11:00:00',
          amountCents: -12500,
          trnType: 'DEBIT',
          isCredit: false,
          memo: 'DEVOLUCAO PIX CONTESTACAO',
          fitid: 'FIT-REV-001'
        }
      ]
    },
    {
      id: 'extra-itau',
      fileName: 'itau_rede.ofx',
      fileType: 'extrato_ofx',
      periodStart: '2026-05-14',
      periodEnd: '2026-05-20',
      summary: { bankKey: 'banco_341', bankLabel: 'Banco Itaú', acctLast4: '4321' },
      rows: [
        {
          dateStr: '2026-05-15',
          timeStr: '08:00:00',
          amountCents: 31000,
          trnType: 'CREDIT',
          isCredit: true,
          memo: 'REDE MASTERCARD D+1',
          fitid: 'ITAU-REDE-01'
        }
      ]
    }
  ];

  const pool = deduplicateAndConcatenateOfxPool({ sessionSnapshots, extraOfxFiles });

  assert.equal(pool.totalRawRows, 6);
  assert.equal(pool.duplicateCount, 2);
  assert.equal(pool.entries.length, 4);

  const c6Cov = pool.banksCoverage.find((b) => b.bankKey === 'banco_336');
  assert.ok(c6Cov);
  assert.equal(c6Cov.minDate, '2026-05-01');
  assert.equal(c6Cov.maxDate, '2026-05-30');
  assert.equal(c6Cov.creditsCount, 2);
  assert.equal(c6Cov.creditsCents, 12500 + 48500);
  assert.equal(c6Cov.debitsCount, 1);
  assert.equal(c6Cov.debitsCents, 12500);
  assert.equal(c6Cov.sourceFilesCount, 2);

  const byFitid = new Map(pool.entries.map((e) => [e.fitid, e]));
  assert.equal(byFitid.get('FIT-PIX-001')?.entryKind, 'pix_credit');
  assert.equal(byFitid.get('FIT-PAYGO-001')?.entryKind, 'acquirer_settlement');
  assert.equal(byFitid.get('FIT-PAYGO-001')?.acquirerHint, 'c6pay');
  assert.equal(byFitid.get('ITAU-REDE-01')?.entryKind, 'acquirer_settlement');
  assert.equal(byFitid.get('ITAU-REDE-01')?.acquirerHint, 'rede');
  assert.equal(byFitid.get('FIT-REV-001')?.entryKind, 'chargeback_or_reversal');
});

test('buildBankSettlementReconciliation: PIX D+0 + PIX atrasado na madrugada D+1 (00:00..04:59 < 05:00) + C6 Pay D+1 PAYGO líquido', () => {
  const sessionSnapshots = deepFreeze([
    {
      sessionId: 'sess-2026-05-13',
      referenceDate: '2026-05-13',
      shiftLabel: 'Diário',
      status: 'closed',
      closedAt: '2026-05-13T23:59:00Z',
      parsedFilesSnapshot: [
        {
          fileName: 'pdv_13_05.xlsx',
          fileType: 'pdv_vendas',
          rows: [
            {
              rowIndex: 1,
              numero: '101',
              modulo: 'MESA',
              amountCents: 6000,
              formaPagto: 'DINHEIRO',
              administradora: '',
              category: 'dinheiro',
              dateStr: '2026-05-13',
              timeStr: '19:00:00'
            },
            {
              rowIndex: 2,
              numero: '102',
              modulo: 'MESA',
              amountCents: 4500,
              formaPagto: 'PENDENTE',
              administradora: 'NOTA PENDENTE',
              category: 'pendente',
              dateStr: '2026-05-13',
              timeStr: '19:30:00'
            },
            {
              rowIndex: 3,
              numero: '103',
              modulo: 'BALCAO',
              amountCents: 8500,
              formaPagto: 'PIX',
              administradora: 'PIX CONTA',
              category: 'pix',
              dateStr: '2026-05-13',
              timeStr: '20:10:00'
            },
            {
              rowIndex: 4,
              numero: '104',
              modulo: 'DELIVERY',
              amountCents: 11900,
              formaPagto: 'PIX',
              administradora: 'PIX CONTA',
              category: 'pix',
              dateStr: '2026-05-13',
              timeStr: '23:54:00'
            },
            {
              rowIndex: 5,
              numero: '105',
              modulo: 'MESA',
              amountCents: 20000,
              formaPagto: 'CARTAO',
              administradora: 'C6 CREDITO',
              category: 'cartao',
              dateStr: '2026-05-13',
              timeStr: '21:15:00'
            }
          ]
        },
        {
          fileName: 'c6pay_13_05.xlsx',
          fileType: 'adquirente_c6pay',
          rows: [
            {
              rowIndex: 1,
              source: 'c6pay',
              isApproved: true,
              category: 'cartao',
              subType: 'credito',
              bandeira: 'Mastercard',
              amountCents: 20000,
              feeCents: 620,
              netCents: 19380,
              nsu: '998877',
              dateStr: '2026-05-13',
              timeStr: '21:15:12'
            }
          ]
        }
      ]
    }
  ]);

  const extraOfxFiles = deepFreeze([
    {
      id: 'ofx-c6',
      fileName: 'c6_13_14.ofx',
      fileType: 'extrato_ofx',
      periodStart: '2026-05-13',
      periodEnd: '2026-05-14',
      summary: { bankKey: 'banco_336', bankLabel: 'Banco C6', acctLast4: '1122' },
      rows: [
        // PIX D+0
        {
          dateStr: '2026-05-13',
          timeStr: '20:10:05',
          amountCents: 8500,
          trnType: 'CREDIT',
          isCredit: true,
          ofxClass: 'pix_cliente',
          memo: 'PIX RECEBIDO DE JOAO',
          fitid: 'PIX-103'
        },
        // PIX da venda 23:54 creditado pelo banco na madrugada de D+1 (00:14 < 05:00)
        {
          dateStr: '2026-05-14',
          timeStr: '00:14:22',
          amountCents: 11900,
          trnType: 'CREDIT',
          isCredit: true,
          ofxClass: 'pix_cliente',
          memo: 'PIX RECEBIDO DE ANA',
          fitid: 'PIX-104-MADRUGADA'
        },
        // PIX de D+1 às 05:05:00 (>= 05:00): pertence a 14/05, não deve entrar na madrugada de 13/05
        {
          dateStr: '2026-05-14',
          timeStr: '05:05:00',
          amountCents: 9900,
          trnType: 'CREDIT',
          isCredit: true,
          ofxClass: 'pix_cliente',
          memo: 'PIX RECEBIDO MANHA 14/05',
          fitid: 'PIX-DAY14-0505'
        },
        // Liquidação C6 Pay PAYGO líquida em D+1 (14/05)
        {
          dateStr: '2026-05-14',
          timeStr: '07:30:00',
          amountCents: 19380,
          trnType: 'CREDIT',
          isCredit: true,
          ofxClass: 'liquidacao_maquininha',
          memo: 'PAYGO ADMINISTRADORA',
          fitid: 'PAYGO-1405'
        }
      ]
    }
  ]);

  const res = buildBankSettlementReconciliation({
    sessionSnapshots,
    extraOfxFiles,
    todayIso: '2026-05-15'
  });

  // Resumo não-bancário
  assert.deepEqual(res.nonBankSummary, {
    cashSalesCents: 6000,
    cashSalesCount: 1,
    pendingSalesCents: 4500,
    pendingSalesCount: 1
  });

  // 3 vendas digitais 100% liquidadas
  assert.equal(res.kpis.totalSalesCount, 3);
  assert.equal(res.kpis.digitalGrossCents, 8500 + 11900 + 20000);
  assert.equal(res.kpis.digitalMdrFeeCents, 620);
  assert.equal(res.kpis.expectedNetCents, 8500 + 11900 + 19380);
  assert.equal(res.kpis.confirmedBankCents, 8500 + 11900 + 19380);
  assert.equal(res.kpis.settledPct, 100);
  assert.equal(res.kpis.shortageAndChargebackCents, 0);
  assert.equal(res.kpis.chargebackAlertsCount, 0);

  const saleMadrugada = res.saleItems.find((s) => s.orderNumber === '104');
  assert.ok(saleMadrugada);
  assert.equal(saleMadrugada.settlementStatus, 'settled');
  assert.equal(saleMadrugada.settledDate, '2026-05-14');
  assert.match(saleMadrugada.bankProofText, /Madrugada D\+1/);

  const saleC6 = res.saleItems.find((s) => s.orderNumber === '105');
  assert.ok(saleC6);
  assert.equal(saleC6.channel, 'c6pay');
  assert.equal(saleC6.nsu, '998877');
  assert.equal(saleC6.bandeira, 'Mastercard');
  assert.equal(saleC6.expectedSettlementDate, '2026-05-14');
  assert.equal(saleC6.settlementStatus, 'settled');
});

test('buildBankSettlementReconciliation: Sex + Sáb consolidados na Segunda + linhas PAYGO Débito + Crédito separadas no mesmo dia', () => {
  const sessionSnapshots = [
    {
      sessionId: 'sess-fri',
      referenceDate: '2026-05-15', // Sexta
      shiftLabel: 'Diário',
      status: 'closed',
      closedAt: '2026-05-15T23:50:00Z',
      parsedFilesSnapshot: [
        {
          fileType: 'adquirente_c6pay',
          rows: [
            {
              rowIndex: 1,
              source: 'c6pay',
              isApproved: true,
              category: 'cartao',
              subType: 'debito',
              bandeira: 'Visa',
              amountCents: 30000,
              feeCents: 300,
              netCents: 29700,
              nsu: 'F1',
              dateStr: '2026-05-15',
              timeStr: '20:00:00'
            }
          ]
        }
      ]
    },
    {
      sessionId: 'sess-sat',
      referenceDate: '2026-05-16', // Sábado
      shiftLabel: 'Diário',
      status: 'closed',
      closedAt: '2026-05-16T23:50:00Z',
      parsedFilesSnapshot: [
        {
          fileType: 'adquirente_c6pay',
          rows: [
            {
              rowIndex: 1,
              source: 'c6pay',
              isApproved: true,
              category: 'cartao',
              subType: 'credito',
              bandeira: 'Mastercard',
              amountCents: 50000,
              feeCents: 1500,
              netCents: 48500,
              nsu: 'S1',
              dateStr: '2026-05-16',
              timeStr: '21:00:00'
            }
          ]
        }
      ]
    }
  ];

  // Na segunda-feira (18/05), o banco deposita o lote consolidado dividido em 2 linhas PAYGO (Débito 297,00 + Crédito 485,00)
  const extraOfxFiles = [
    {
      id: 'ofx-mon',
      fileName: 'c6_segunda.ofx',
      fileType: 'extrato_ofx',
      periodStart: '2026-05-15',
      periodEnd: '2026-05-19',
      summary: { bankKey: 'banco_336', bankLabel: 'Banco C6', acctLast4: '7777' },
      rows: [
        {
          dateStr: '2026-05-18',
          timeStr: '07:05:00',
          amountCents: 29700,
          trnType: 'CREDIT',
          isCredit: true,
          memo: 'PAYGO ADMINISTR DEBITO',
          fitid: 'PG-DEB-1805'
        },
        {
          dateStr: '2026-05-18',
          timeStr: '07:05:05',
          amountCents: 48500,
          trnType: 'CREDIT',
          isCredit: true,
          memo: 'PAYGO ADMINISTR CREDITO',
          fitid: 'PG-CRED-1805'
        }
      ]
    }
  ];

  const res = buildBankSettlementReconciliation({
    sessionSnapshots,
    extraOfxFiles,
    todayIso: '2026-05-19'
  });

  assert.equal(res.dailyBatches.length, 1);
  const batch = res.dailyBatches[0];
  assert.equal(batch.isWeekendConsolidated, true);
  assert.deepEqual(batch.saleDates, ['2026-05-15', '2026-05-16']);
  assert.equal(batch.expectedSettlementDate, '2026-05-18');
  assert.equal(batch.expectedNetCents, 29700 + 48500);
  assert.equal(batch.observedBankCents, 29700 + 48500);
  assert.equal(batch.status, 'settled_consolidated');
  assert.equal(batch.matchedOfxItems.length, 2);
  assert.equal(res.kpis.settledPct, 100);
  assert.ok(res.saleItems.every((s) => s.settlementStatus === 'settled_consolidated'));
});

test('buildBankSettlementReconciliation: partial_shortage aponta venda suspeita exata + OFX DEVOLUCAO PIX vincula venda anterior + overrides manuais', () => {
  const sessionSnapshots = [
    {
      sessionId: 'sess-11',
      referenceDate: '2026-05-11', // Segunda -> liquida Terça 12/05
      shiftLabel: 'Diário',
      status: 'closed',
      closedAt: '2026-05-11T23:55:00Z',
      parsedFilesSnapshot: [
        {
          fileType: 'pdv_vendas',
          rows: [
            {
              rowIndex: 1,
              numero: '501',
              modulo: 'MESA',
              amountCents: 30000,
              formaPagto: 'CARTAO',
              administradora: 'C6 CREDITO',
              category: 'cartao',
              dateStr: '2026-05-11',
              timeStr: '19:10:00'
            },
            {
              rowIndex: 2,
              numero: '502',
              modulo: 'MESA',
              amountCents: 15000,
              formaPagto: 'CARTAO',
              administradora: 'C6 CREDITO',
              category: 'cartao',
              dateStr: '2026-05-11',
              timeStr: '20:20:00'
            },
            {
              rowIndex: 3,
              numero: '503',
              modulo: 'DELIVERY',
              amountCents: 8990,
              formaPagto: 'PIX',
              administradora: 'PIX CONTA',
              category: 'pix',
              dateStr: '2026-05-11',
              timeStr: '21:00:00'
            }
          ]
        },
        {
          fileType: 'adquirente_c6pay',
          rows: [
            {
              rowIndex: 1,
              source: 'c6pay',
              isApproved: true,
              category: 'cartao',
              amountCents: 30000,
              feeCents: 900,
              netCents: 29100,
              nsu: 'N501',
              dateStr: '2026-05-11',
              timeStr: '19:10:05'
            },
            {
              rowIndex: 2,
              source: 'c6pay',
              isApproved: true,
              category: 'cartao',
              amountCents: 15000,
              feeCents: 450,
              netCents: 14550,
              nsu: 'N502',
              dateStr: '2026-05-11',
              timeStr: '20:20:05'
            }
          ]
        }
      ]
    }
  ];

  // Lote esperado em 12/05 = 29100 + 14550 = 43650. Banco deposita apenas 29100 (faltam 14550 = Pedido #502!).
  // PIX #503 (8990) entrou em 11/05, mas sofreu DEVOLUCAO PIX (-8990) em 18/05!
  const extraOfxFiles = [
    {
      id: 'ofx-shortage-rev',
      fileName: 'c6_maio.ofx',
      fileType: 'extrato_ofx',
      periodStart: '2026-05-10',
      periodEnd: '2026-05-20',
      summary: { bankKey: 'banco_336', bankLabel: 'Banco C6', acctLast4: '3344' },
      rows: [
        {
          dateStr: '2026-05-11',
          timeStr: '21:00:10',
          amountCents: 8990,
          trnType: 'CREDIT',
          isCredit: true,
          ofxClass: 'pix_cliente',
          memo: 'PIX RECEBIDO PEDIDO 503',
          fitid: 'PIX-503'
        },
        {
          dateStr: '2026-05-12',
          timeStr: '07:20:00',
          amountCents: 29100,
          trnType: 'CREDIT',
          isCredit: true,
          memo: 'PAYGO ADMINISTRADORA',
          fitid: 'PAYGO-1205-PARTIAL'
        },
        {
          dateStr: '2026-05-18',
          timeStr: '14:10:00',
          amountCents: -8990,
          trnType: 'DEBIT',
          isCredit: false,
          memo: 'DEVOLUCAO PIX MED CONTESTACAO',
          fitid: 'REV-PIX-503'
        }
      ]
    }
  ];

  const baseRes = buildBankSettlementReconciliation({
    sessionSnapshots,
    extraOfxFiles,
    todayIso: '2026-05-20'
  });

  assert.equal(baseRes.dailyBatches.length, 1);
  const batch = baseRes.dailyBatches[0];
  assert.equal(batch.status, 'partial_shortage');
  assert.equal(batch.shortageCents, 14550);

  const sale501 = baseRes.saleItems.find((s) => s.orderNumber === '501');
  const sale502 = baseRes.saleItems.find((s) => s.orderNumber === '502');
  const sale503 = baseRes.saleItems.find((s) => s.orderNumber === '503');

  assert.deepEqual(batch.suspectSaleIds, [sale502.saleId]);
  assert.equal(sale502.isSuspectShortageMatch, true);
  assert.equal(sale501.isSuspectShortageMatch, false);

  // Alerta de estorno OFX deve apontar para sale503
  const revAlert = baseRes.chargebackAlerts.find((a) => a.kind === 'ofx_reversal_debit');
  assert.ok(revAlert);
  assert.equal(revAlert.matchedSaleId, sale503.saleId);
  assert.equal(revAlert.amountCents, 8990);
  assert.equal(revAlert.isResolved, false);

  // Alerta de falta parcial no lote deve apontar para sale502
  const shortageAlert = baseRes.chargebackAlerts.find((a) => a.kind === 'batch_shortage');
  assert.ok(shortageAlert);
  assert.equal(shortageAlert.matchedSaleId, sale502.saleId);
  assert.equal(shortageAlert.amountCents, 14550);

  assert.equal(baseRes.kpis.chargebackAlertsCount, 2);
  assert.equal(baseRes.kpis.shortageAndChargebackCents, 14550 + 8990);

  // Agora testa overrides manuais:
  // 1) Confirma chargeback na venda #502 (explica toda a falta de 14550 do lote -> venda #501 fica settled e shortageAlert resolve!)
  // 2) Ignora o alerta de devolução PIX (ex.: estorno de transferência avulsa)
  const manualSettlementMap = {
    [sale502.saleId]: {
      targetKey: sale502.saleId,
      targetKind: 'sale',
      status: 'chargeback',
      note: 'Contestação cartão confirmada no portal C6 Pay',
      updatedAt: '2026-05-20T15:00:00Z'
    },
    [revAlert.alertId]: {
      targetKey: revAlert.alertId,
      targetKind: 'alert',
      status: 'ignored',
      note: 'Devolução operacional acordada',
      updatedAt: '2026-05-20T15:05:00Z'
    }
  };

  const afterManual = buildBankSettlementReconciliation({
    sessionSnapshots,
    extraOfxFiles,
    manualSettlementMap,
    todayIso: '2026-05-20'
  });

  const mSale501 = afterManual.saleItems.find((s) => s.orderNumber === '501');
  const mSale502 = afterManual.saleItems.find((s) => s.orderNumber === '502');
  assert.equal(mSale502.settlementStatus, 'chargeback');
  assert.equal(mSale501.settlementStatus, 'settled');
  // Sem dupla contagem: apenas os 14550 do chargeback confirmado permanecem ativos
  assert.equal(afterManual.kpis.shortageAndChargebackCents, 14550);
  assert.equal(afterManual.kpis.chargebackAlertsCount, 1);
  assert.equal(afterManual.chargebackAlerts.find((a) => !a.isResolved)?.kind, 'manual_chargeback');
});

test('buildBankSettlementReconciliation: deduplicação de sessões (prefere fechada), in_transit vs awaiting_ofx vs overdue_unpaid e settled_manual', () => {
  const sessionSnapshots = [
    // Rascunho antigo duplicado do mesmo dia/turno (deve ser preterido pela sessão fechada)
    {
      sessionId: 'sess-draft-dup',
      referenceDate: '2026-05-14',
      shiftLabel: 'Diário',
      status: 'draft',
      updatedAt: '2026-05-14T22:00:00Z',
      parsedFilesSnapshot: [
        {
          fileType: 'pdv_vendas',
          rows: [
            {
              rowIndex: 1,
              numero: '999',
              amountCents: 99999,
              formaPagto: 'CARTAO',
              administradora: 'C6 CREDITO',
              category: 'cartao',
              dateStr: '2026-05-14'
            }
          ]
        }
      ]
    },
    {
      sessionId: 'sess-closed-14',
      referenceDate: '2026-05-14', // Quinta -> liquida Sexta 15/05
      shiftLabel: 'Diário',
      status: 'closed',
      closedAt: '2026-05-14T23:59:00Z',
      updatedAt: '2026-05-14T23:59:00Z',
      parsedFilesSnapshot: [
        {
          fileType: 'pdv_vendas',
          rows: [
            {
              rowIndex: 1,
              numero: '201',
              amountCents: 18000,
              formaPagto: 'CARTAO',
              administradora: 'C6 CREDITO',
              category: 'cartao',
              dateStr: '2026-05-14'
            },
            {
              rowIndex: 2,
              numero: '202',
              amountCents: 22000,
              formaPagto: 'CARTAO',
              administradora: 'REDE CREDITO',
              category: 'cartao',
              dateStr: '2026-05-14'
            }
          ]
        }
      ]
    },
    {
      sessionId: 'sess-closed-15',
      referenceDate: '2026-05-15', // Sexta -> liquida Segunda 18/05
      shiftLabel: 'Diário',
      status: 'closed',
      closedAt: '2026-05-15T23:59:00Z',
      parsedFilesSnapshot: [
        {
          fileType: 'pdv_vendas',
          rows: [
            {
              rowIndex: 1,
              numero: '301',
              amountCents: 14000,
              formaPagto: 'CARTAO',
              administradora: 'C6 DEBITO',
              category: 'cartao',
              dateStr: '2026-05-15'
            }
          ]
        }
      ]
    }
  ];

  // OFX apenas do C6 Bank cobrindo até 15/05, sem crédito PAYGO em 15/05
  const extraOfxFiles = [
    {
      id: 'ofx-c6-15',
      fileName: 'c6_ate_15.ofx',
      fileType: 'extrato_ofx',
      periodStart: '2026-05-14',
      periodEnd: '2026-05-15',
      summary: { bankKey: 'banco_336', bankLabel: 'Banco C6', acctLast4: '0001' },
      rows: [
        {
          dateStr: '2026-05-14',
          timeStr: '10:00:00',
          amountCents: 5000,
          trnType: 'CREDIT',
          isCredit: true,
          memo: 'TRANSFERENCIA RECEBIDA',
          fitid: 'TR-01'
        }
      ]
    }
  ];

  // Hoje é Sexta 15/05:
  // - Lote C6 Pay de 14/05 (esperado 15/05): OFX C6 cobre 15/05 e depositou 0 -> 'overdue_unpaid'
  // - Lote Rede de 14/05 (esperado 15/05): apenas OFX C6 enviado (sem banco domicílio Rede) -> 'awaiting_ofx'
  // - Lote C6 Pay de 15/05 (esperado 18/05 > todayIso 15/05): dentro do prazo D+1 -> 'in_transit'
  const res = buildBankSettlementReconciliation({
    sessionSnapshots,
    extraOfxFiles,
    todayIso: '2026-05-15'
  });

  assert.equal(res.saleItems.some((s) => s.orderNumber === '999'), false);
  assert.equal(res.kpis.totalSalesCount, 3);
  assert.equal(res.kpis.overdueUnpaidNetCents, 18000);
  assert.equal(res.kpis.awaitingOfxNetCents, 22000);
  assert.equal(res.kpis.inTransitNetCents, 14000);

  // Quitação manual do lote C6 Pay de 14/05
  const c6Batch15 = res.dailyBatches.find(
    (b) => b.acquirer === 'c6pay' && b.expectedSettlementDate === '2026-05-15'
  );
  assert.ok(c6Batch15);

  const resAfterManual = buildBankSettlementReconciliation({
    sessionSnapshots,
    extraOfxFiles,
    manualSettlementMap: {
      [c6Batch15.batchKey]: {
        targetKey: c6Batch15.batchKey,
        targetKind: 'batch',
        status: 'settled_manual',
        note: 'Recebido em conta secundária',
        updatedAt: '2026-05-15T18:00:00Z'
      }
    },
    todayIso: '2026-05-15'
  });

  assert.equal(resAfterManual.kpis.overdueUnpaidNetCents, 0);
  assert.equal(resAfterManual.kpis.confirmedBankCents, 18000);
});

test('buildBankSettlementReconciliation: aponta par de 2 vendas suspeitas cuja soma bate com shortageCents (<= 50c)', () => {
  const sessionSnapshots = [
    {
      sessionId: 'sess-pair',
      referenceDate: '2026-05-12',
      shiftLabel: 'Diário',
      status: 'closed',
      closedAt: '2026-05-12T23:55:00Z',
      parsedFilesSnapshot: [
        {
          fileType: 'adquirente_rede',
          rows: [
            { rowIndex: 1, source: 'rede', isApproved: true, category: 'cartao', amountCents: 40000, feeCents: 800, netCents: 39200, nsu: 'R1', dateStr: '2026-05-12' },
            { rowIndex: 2, source: 'rede', isApproved: true, category: 'cartao', amountCents: 11000, feeCents: 200, netCents: 10800, nsu: 'R2', dateStr: '2026-05-12' },
            { rowIndex: 3, source: 'rede', isApproved: true, category: 'cartao', amountCents: 14500, feeCents: 300, netCents: 14200, nsu: 'R3', dateStr: '2026-05-12' }
          ]
        }
      ]
    }
  ];

  // Esperado líquido = 39200 + 10800 + 14200 = 64200.
  // Banco deposita 39200 -> falta 25000 (= R2 10800 + R3 14200!)
  const extraOfxFiles = [
    {
      id: 'ofx-itau-pair',
      fileName: 'itau.ofx',
      fileType: 'extrato_ofx',
      periodStart: '2026-05-12',
      periodEnd: '2026-05-14',
      summary: { bankKey: 'banco_341', bankLabel: 'Banco Itaú', acctLast4: '5566' },
      rows: [
        {
          dateStr: '2026-05-13',
          timeStr: '08:15:00',
          amountCents: 39200,
          trnType: 'CREDIT',
          isCredit: true,
          memo: 'REDE CREDITO LIQUIDACAO',
          fitid: 'REDE-1305'
        }
      ]
    }
  ];

  const res = buildBankSettlementReconciliation({
    sessionSnapshots,
    extraOfxFiles,
    todayIso: '2026-05-14'
  });

  const batch = res.dailyBatches[0];
  assert.equal(batch.status, 'partial_shortage');
  assert.equal(batch.shortageCents, 25000);

  const r1 = res.saleItems.find((s) => s.nsu === 'R1');
  const r2 = res.saleItems.find((s) => s.nsu === 'R2');
  const r3 = res.saleItems.find((s) => s.nsu === 'R3');

  assert.equal(r1.isSuspectShortageMatch, false);
  assert.equal(r2.isSuspectShortageMatch, true);
  assert.equal(r3.isSuspectShortageMatch, true);
  assert.equal(batch.suspectSaleIds.length, 2);
});

test('deduplicateAndConcatenateOfxPool & PIX Maquininha: preserva 2 PIX idênticos sem FITID no mesmo CSV e concilia C6 Pay PIX D+0 sem distorcer lote PAYGO', () => {
  const csvRowsDay13 = [
    { dateStr: '2026-05-13', timeStr: '', amountCents: 5000, memo: 'PIX RECEBIDO', ofxClass: 'pix_cliente' },
    { dateStr: '2026-05-13', timeStr: '', amountCents: 5000, memo: 'PIX RECEBIDO', ofxClass: 'pix_cliente' },
    { dateStr: '2026-05-14', timeStr: '', amountCents: 9700, memo: 'PAYGO ADMINISTR', ofxClass: 'liquidacao_maquininha' }
  ];

  const sessionSnapshots = [
    {
      sessionId: 'sess-csv-13',
      referenceDate: '2026-05-13',
      shiftLabel: 'Diário',
      status: 'closed',
      closedAt: '2026-05-13T23:55:00Z',
      parsedFilesSnapshot: [
        {
          fileType: 'pdv_vendas',
          rows: [
            { rowIndex: 1, numero: '1', amountCents: 5000, formaPagto: 'PIX', administradora: 'PIX C6', category: 'pix', dateStr: '2026-05-13' },
            { rowIndex: 2, numero: '2', amountCents: 5000, formaPagto: 'PIX', administradora: 'PIX CONTA', category: 'pix', dateStr: '2026-05-13' },
            { rowIndex: 3, numero: '3', amountCents: 10000, formaPagto: 'CARTAO', administradora: 'C6 CREDITO', category: 'cartao', dateStr: '2026-05-13' }
          ]
        },
        {
          fileType: 'adquirente_c6pay',
          rows: [
            { rowIndex: 1, source: 'c6pay', isApproved: true, category: 'pix', amountCents: 5000, feeCents: 0, netCents: 5000, nsu: 'P1', dateStr: '2026-05-13' },
            { rowIndex: 2, source: 'c6pay', isApproved: true, category: 'cartao', amountCents: 10000, feeCents: 300, netCents: 9700, nsu: 'C1', dateStr: '2026-05-13' }
          ]
        },
        {
          fileName: 'c6_7d.csv',
          fileType: 'extrato_generico',
          periodStart: '2026-05-13',
          periodEnd: '2026-05-14',
          summary: { bankKey: 'banco_336', bankLabel: 'Banco C6', acctLast4: '1234' },
          rows: csvRowsDay13
        }
      ]
    }
  ];

  // Reenvio do mesmo CSV no pool extra não deve duplicar nenhuma das 3 linhas
  const extraOfxFiles = [
    {
      id: 'extra-csv-30d',
      fileName: 'c6_30d.csv',
      fileType: 'extrato_generico',
      periodStart: '2026-05-01',
      periodEnd: '2026-05-30',
      summary: { bankKey: 'banco_336', bankLabel: 'Banco C6', acctLast4: '1234' },
      rows: csvRowsDay13
    }
  ];

  const res = buildBankSettlementReconciliation({
    sessionSnapshots,
    extraOfxFiles,
    todayIso: '2026-05-15'
  });

  assert.equal(res.ofxTimeline.length, 3);
  assert.equal(res.kpis.totalSalesCount, 3);
  assert.equal(res.kpis.settledPct, 100);
  assert.equal(res.kpis.confirmedBankCents, 5000 + 5000 + 9700);
  assert.equal(res.kpis.shortageAndChargebackCents, 0);
});

