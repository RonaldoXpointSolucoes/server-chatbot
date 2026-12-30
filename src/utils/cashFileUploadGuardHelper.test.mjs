import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateIncomingCashFileDuplicate,
  filterIncomingCashFilesAgainstExisting,
  getUploadedCashFileDisplayOrder,
  getUploadedCashFileGroup,
  resolveUploadedFileInstitutionMeta,
  sanitizeDuplicateUploadedCashFiles,
  sortUploadedCashFilesBankFirst
} from './cashFileUploadGuardHelper.mjs';

test('sortUploadedCashFilesBankFirst posiciona Bancos/Maquininhas primeiro e identifica logos institucionais corretamente', () => {
  const mixed = [
    {
      id: 'pdv_1',
      fileName: 'fechamento_cego_T1.txt',
      parsed: { fileType: 'fechamento_resumo_txt', status: 'ok', rows: [] }
    },
    {
      id: 'pdv_2',
      fileName: 'vendas_do_dia.xlsx',
      parsed: { fileType: 'pdv_vendas', status: 'ok', rows: [] }
    },
    {
      id: 'rede_1',
      fileName: 'Rede_Rel_Vendas.xlsx',
      parsed: { fileType: 'adquirente_rede', status: 'ok', rows: [] }
    },
    {
      id: 'ofx_c6',
      fileName: 'Extrato_Conta_Corrente_C6Bank_17_12_2026.ofx',
      parsed: {
        fileType: 'extrato_ofx',
        status: 'ok',
        rows: [],
        summary: { bankCode: '336', bankKey: 'banco_336', bankLabel: 'Banco C6', acctLast4: '0726' }
      }
    },
    {
      id: 'c6pay_1',
      fileName: 'Relatorio-Vendas-C6Pay_Detalhado.xlsx',
      parsed: { fileType: 'adquirente_c6pay', status: 'ok', rows: [] }
    }
  ];

  const sorted = sortUploadedCashFilesBankFirst(mixed);
  assert.deepEqual(
    sorted.map((f) => f.id),
    ['ofx_c6', 'c6pay_1', 'rede_1', 'pdv_2', 'pdv_1']
  );

  assert.equal(getUploadedCashFileGroup(sorted[0]), 'bank');
  assert.equal(getUploadedCashFileGroup(sorted[1]), 'bank');
  assert.equal(getUploadedCashFileGroup(sorted[2]), 'bank');
  assert.equal(getUploadedCashFileGroup(sorted[3]), 'pdv');
  assert.ok(getUploadedCashFileDisplayOrder(sorted[0]) < getUploadedCashFileDisplayOrder(sorted[3]));

  const ofxMeta = resolveUploadedFileInstitutionMeta(sorted[0]);
  assert.equal(ofxMeta.group, 'bank');
  assert.equal(ofxMeta.badgeKind, 'ofx');
  assert.equal(ofxMeta.bankLabel, 'C6 Bank');
  assert.equal(ofxMeta.acctLast4, '0726');

  const c6PayMeta = resolveUploadedFileInstitutionMeta(sorted[1]);
  assert.equal(c6PayMeta.badgeKind, 'c6pay');
  assert.equal(c6PayMeta.bankLabel, 'C6 Pay');

  const redeMeta = resolveUploadedFileInstitutionMeta(sorted[2]);
  assert.equal(redeMeta.badgeKind, 'rede');
  assert.equal(redeMeta.bankLabel, 'Rede');

  const pdvMeta = resolveUploadedFileInstitutionMeta(sorted[3]);
  assert.equal(pdvMeta.group, 'pdv');
  assert.equal(pdvMeta.badgeKind, 'pdv');
});

test('filterIncomingCashFilesAgainstExisting recusa cópias duplicadas, reenvio pós-compactação e subconjunto 100% coberto', () => {
  const existingC6PayCompacted = {
    id: 'c6_comp',
    fileName: 'Relatorio-Vendas-C6Pay_Detalhado.xlsx',
    fileSizeBytes: 29696,
    parsed: {
      fileType: 'adquirente_c6pay',
      status: 'ok',
      periodStart: '2026-12-15',
      periodEnd: '2026-12-15',
      rows: [],
      summary: {
        originalPeriodStart: '2026-12-15',
        originalPeriodEnd: '2026-12-15',
        originalTotalRows: 47
      }
    }
  };

  const reuploadedSameC6Pay = {
    id: 'c6_reup',
    fileName: 'Relatorio-Vendas-C6Pay_Detalhado (1).xlsx',
    fileSizeBytes: 29696,
    parsed: {
      fileType: 'adquirente_c6pay',
      status: 'ok',
      periodStart: '2026-12-15',
      periodEnd: '2026-12-15',
      rows: Array.from({ length: 47 }, (_, i) => ({
        dateStr: '2026-12-15',
        timeStr: '12:00:00',
        amountCents: 3500 + i,
        nsu: `NSU${i}`
      })),
      summary: {
        originalPeriodStart: '2026-12-15',
        originalPeriodEnd: '2026-12-15',
        originalTotalRows: 47
      }
    }
  };

  // Mesmo dia (15/12) reenviado do PC mesmo renomeado com (1): RECUSA!
  const dupCheckSameDay = evaluateIncomingCashFileDuplicate([existingC6PayCompacted], reuploadedSameC6Pay);
  assert.equal(dupCheckSameDay.isDuplicate, true);

  // Arquivo legítimo de OUTRO dia (16/12) mesmo tendo o mesmo nome e mesmo tamanho: NÃO RECUSA!
  const otherDayC6Pay = {
    id: 'c6_day16',
    fileName: 'Relatorio-Vendas-C6Pay_Detalhado.xlsx',
    fileSizeBytes: 29696,
    parsed: {
      fileType: 'adquirente_c6pay',
      status: 'ok',
      periodStart: '2026-12-16',
      periodEnd: '2026-12-16',
      rows: [
        { dateStr: '2026-12-16', timeStr: '13:10:00', amountCents: 4500, nsu: '999001' }
      ],
      summary: {
        originalPeriodStart: '2026-12-16',
        originalPeriodEnd: '2026-12-16',
        originalTotalRows: 1
      }
    }
  };
  const distinctDayCheck = evaluateIncomingCashFileDuplicate([existingC6PayCompacted], otherDayC6Pay);
  assert.equal(distinctDayCheck.isDuplicate, false);

  // OFX maior (dia 16 e 17) já carregado -> OFX menor (só dia 16) é subconjunto 100% coberto: RECUSA!
  const bigOfx = {
    id: 'ofx_17',
    fileName: 'Extrato_C6_17_12.ofx',
    fileSizeBytes: 12000,
    parsed: {
      fileType: 'extrato_ofx',
      status: 'ok',
      periodStart: '2026-12-16',
      periodEnd: '2026-12-17',
      summary: { bankKey: 'banco_336', acctLast4: '0726' },
      rows: [
        { dateStr: '2026-12-16', timeStr: '10:00:00', amountCents: 5000, fitid: 'F1', memo: 'PIX A' },
        { dateStr: '2026-12-17', timeStr: '11:00:00', amountCents: 7500, fitid: 'F2', memo: 'PIX B' }
      ]
    }
  };
  const subsetOfx = {
    id: 'ofx_16',
    fileName: 'Extrato_C6_16_12.ofx',
    fileSizeBytes: 6000,
    parsed: {
      fileType: 'extrato_ofx',
      status: 'ok',
      periodStart: '2026-12-16',
      periodEnd: '2026-12-16',
      summary: { bankKey: 'banco_336', acctLast4: '0726' },
      rows: [
        { dateStr: '2026-12-16', timeStr: '10:00:00', amountCents: 5000, fitid: 'F1', memo: 'PIX A' }
      ]
    }
  };
  const pdvTxt = {
    id: 'pdv_txt',
    fileName: 'fechamento_cego_T1.txt',
    fileSizeBytes: 2100,
    textContent: 'FECHAMENTO CAIXA...',
    parsed: {
      fileType: 'fechamento_resumo_txt',
      status: 'ok',
      periodStart: '2026-12-16',
      periodEnd: '2026-12-16',
      rows: [],
      summary: { rawText: 'FECHAMENTO CAIXA...' }
    }
  };

  const batch = filterIncomingCashFilesAgainstExisting(
    [pdvTxt, bigOfx],
    [subsetOfx, { ...pdvTxt, id: 'pdv_txt_dup' }]
  );
  assert.equal(batch.acceptedItems.length, 0);
  assert.equal(batch.rejectedDuplicates.length, 2);
  assert.equal(batch.nextFiles.length, 2);
  // Ordem garantida: banco (bigOfx) antes de PDV (pdvTxt)!
  assert.deepEqual(batch.nextFiles.map((f) => f.id), ['ofx_17', 'pdv_txt']);

  // Higienização de lista legada já salva com duplicata idêntica:
  const cleaned = sanitizeDuplicateUploadedCashFiles([pdvTxt, bigOfx, subsetOfx]);
  assert.equal(cleaned.files.length, 2);
  assert.equal(cleaned.removedDuplicates.length, 1);
  assert.deepEqual(cleaned.files.map((f) => f.id), ['ofx_17', 'pdv_txt']);
});

test('getBankScopeToken diferencia múltiplas maquininhas Rede (SN713890, SV363956, KN325867) na mesma data sem colisão de escopo', () => {
  const posA = {
    id: 'rede_sn',
    fileName: 'Rede_27_12.csv',
    fileSizeBytes: 4200,
    parsed: {
      fileType: 'adquirente_rede',
      status: 'ok',
      periodStart: '2026-12-27',
      periodEnd: '2026-12-27',
      summary: { terminalCodes: ['SN713890'], cnpjs: ['24977778000113'] },
      rows: [
        { dateStr: '2026-12-27', timeStr: '03:50:00', amountCents: 11000, subType: 'credito', bandeira: 'Mastercard', terminalCode: 'SN713890' }
      ]
    }
  };
  const posBDifferentTerminalSameSaleShape = {
    id: 'rede_sv',
    fileName: 'Rede_27_12 (1).csv',
    fileSizeBytes: 4200,
    parsed: {
      fileType: 'adquirente_rede',
      status: 'ok',
      periodStart: '2026-12-27',
      periodEnd: '2026-12-27',
      summary: { terminalCodes: ['SV363956'], cnpjs: ['24977778000113'] },
      rows: [
        { dateStr: '2026-12-27', timeStr: '03:50:00', amountCents: 11000, subType: 'credito', bandeira: 'Mastercard', terminalCode: 'SV363956' }
      ]
    }
  };
  const posADuplicate = {
    ...posA,
    id: 'rede_sn_dup',
    fileName: 'Rede_27_12 (2).csv'
  };

  const batch = filterIncomingCashFilesAgainstExisting([posA], [posBDifferentTerminalSameSaleShape, posADuplicate]);
  assert.equal(batch.acceptedItems.length, 1);
  assert.equal(batch.acceptedItems[0].id, 'rede_sv');
  assert.equal(batch.rejectedDuplicates.length, 1);
  assert.equal(batch.rejectedDuplicates[0].fileName, 'Rede_27_12 (2).csv');
});
