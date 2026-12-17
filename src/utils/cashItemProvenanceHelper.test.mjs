import test from 'node:test';
import assert from 'node:assert/strict';
import {
  describeItemReportProvenance,
  resolveRawReportInspectionTarget
} from './cashItemProvenanceHelper.mjs';

test('describeItemReportProvenance extrai arquivo, linha, NSU, PDC->POS e alertas de virada/período errado', () => {
  const item = {
    id: 'real_c6_1',
    side: 'real',
    source: 'c6pay',
    category: 'cartao',
    amountCents: 5800,
    netAmountCents: 5690,
    feeCents: 110,
    dateStr: '2026-12-16',
    timeStr: '22:25:59',
    referenceCode: '516445172',
    description: 'C6 Pay CREDITO MASTERCARD',
    metadata: {
      sourceFileId: 'file_10',
      sourceFileName: 'Relatorio-Vendas-C6Pay_Detalhado (1).xlsx',
      sourceFileType: 'adquirente_c6pay',
      sourceRowIndex: 47,
      nsu: '516445172',
      idPdc: '6553598',
      terminalCode: '6553598',
      terminalNickname: 'POS 01 Totem',
      rawDateStr: '2026-12-16',
      rawTimeStr: '22:25:59',
      sourceOriginalPeriodStart: '2026-12-15',
      sourceOriginalPeriodEnd: '2026-12-15',
      bandeira: 'MASTERCARD',
      statusRaw: 'Aprovada'
    }
  };

  const prov = describeItemReportProvenance(item, '2026-12-16');
  assert.equal(prov.fileName, 'Relatorio-Vendas-C6Pay_Detalhado (1).xlsx');
  assert.equal(prov.shortFileLabel, 'C6 Pay Detalhado');
  assert.equal(prov.rowNumber, 47);
  assert.equal(prov.rowBadgeText, 'Linha #47');
  assert.equal(prov.uniqueDocRef, 'NSU 516445172');
  assert.equal(prov.terminalCode, '6553598');
  assert.equal(prov.terminalNickname, 'POS 01 Totem');
  assert.equal(prov.terminalBadgeText, 'POS 01 Totem (PDC 6553598)');
  assert.match(prov.wrongPeriodFileWarning, /15\/12\/2026/);
  assert.match(prov.financialDetailText, /Bruto R\$ 58,00/);
  assert.match(prov.financialDetailText, /Taxa R\$ 1,10/);
  assert.match(prov.financialDetailText, /Líquido R\$ 56,90/);
});

test('describeItemReportProvenance exibe aviso de virada UTC quando rawDateStr difere de dateStr ajustado', () => {
  const adjusted = describeItemReportProvenance(
    {
      id: 'real_c6_adj',
      side: 'real',
      source: 'c6pay',
      amountCents: 6100,
      dateStr: '2026-12-15',
      timeStr: '22:26:37',
      metadata: {
        sourceFileType: 'adquirente_c6pay',
        sourceRowIndex: 48,
        rawDateStr: '2026-12-16',
        rawTimeStr: '22:26:37',
        sourceOriginalPeriodStart: '2026-12-15',
        sourceOriginalPeriodEnd: '2026-12-15'
      }
    },
    '2026-12-15'
  );
  assert.match(adjusted.rawDateNotice, /16\/12.*22:26:37/);
  assert.equal(adjusted.wrongPeriodFileWarning, '');
});

test('resolveRawReportInspectionTarget distingue dois arquivos C6 Pay pelo sourceFileId ou por conteúdo exato da linha', () => {
  const file16 = {
    id: 'file_7_dia16',
    fileName: 'Relatorio-Vendas-C6Pay_Detalhado.xlsx',
    parsed: {
      status: 'ok',
      fileType: 'adquirente_c6pay',
      rows: [
        { rowIndex: 10, amountCents: 4500, nsu: '111111', timeStr: '12:00:00', dateStr: '2026-12-16' }
      ]
    }
  };
  const file15 = {
    id: 'file_10_dia15',
    fileName: 'Relatorio-Vendas-C6Pay_Detalhado.xlsx',
    parsed: {
      status: 'ok',
      fileType: 'adquirente_c6pay',
      rows: [
        { rowIndex: 47, amountCents: 5800, nsu: '516445172', idPdc: '6553598', timeStr: '22:25:59', dateStr: '2026-12-16' }
      ]
    }
  };

  // Com sourceFileId explícito
  const targetById = resolveRawReportInspectionTarget(
    [file16, file15],
    {
      id: 'c6_1',
      source: 'c6pay',
      amountCents: 5800,
      dateStr: '2026-12-16',
      timeStr: '22:25:59',
      metadata: {
        sourceFileId: 'file_10_dia15',
        sourceFileName: 'Relatorio-Vendas-C6Pay_Detalhado.xlsx',
        sourceFileType: 'adquirente_c6pay',
        sourceRowIndex: 47,
        nsu: '516445172',
        idPdc: '6553598'
      }
    },
    '2026-12-16'
  );
  assert.equal(targetById.fileId, 'file_10_dia15');
  assert.equal(targetById.sourceRowIndex, 47);
  assert.equal(targetById.nsu, '516445172');

  // Sem sourceFileId (ex.: sessão antiga): desempata pelo score de NSU + linha + valor
  const targetByScore = resolveRawReportInspectionTarget(
    [file16, file15],
    {
      id: 'c6_legacy',
      source: 'c6pay',
      amountCents: 5800,
      dateStr: '2026-12-16',
      timeStr: '22:25:59',
      referenceCode: '516445172',
      metadata: {
        sourceFileName: 'Relatorio-Vendas-C6Pay_Detalhado.xlsx',
        sourceFileType: 'adquirente_c6pay',
        sourceRowIndex: 47,
        nsu: '516445172'
      }
    },
    '2026-12-16'
  );
  assert.equal(targetByScore.fileId, 'file_10_dia15');
  assert.equal(targetByScore.sourceRowIndex, 47);
  assert.equal(targetByScore.nsu, '516445172');
});
