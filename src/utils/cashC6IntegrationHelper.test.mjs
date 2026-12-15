import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as XLSX from 'xlsx';
import {
  resolveC6RelSyncDateWindow,
  resolveC6BankSettlementRange,
  nextBusinessDayIso,
  isPaygoEdiText,
  parsePaygoEdiContent,
  convertC6SyncPayloadToUploadedItems,
  mergeC6UploadedItemsIntoSessionFiles,
  extractC6ChargebacksFromSnapshots,
  convertC6ChargebacksToSettlementResolutions,
  validateC6ClientIdInput,
  inspectC6PemUploadClientSide,
  C6_CREDENTIAL_FIELD_GUIDES
} from './cashC6IntegrationHelper.mjs';
import { parseUploadedCashFile } from './cashFileParsers.mjs';

const XLSXLib = XLSX?.utils ? XLSX : Reflect.get(XLSX, 'default') || XLSX;

test('resolveC6RelSyncDateWindow calcula D+0..D+1 útil rolando fins de semana e feriados nacionais', () => {
  // Quarta-feira comum -> Quinta-feira
  const wed = resolveC6RelSyncDateWindow('2026-07-01');
  assert.equal(wed.startDate, '2026-07-01');
  assert.equal(wed.endDate, '2026-07-02');

  // Sexta-feira -> Segunda-feira (pega lote PAYGO consolidado de segunda)
  const fri = resolveC6RelSyncDateWindow('2026-07-03');
  assert.equal(fri.startDate, '2026-07-03');
  assert.equal(fri.endDate, '2026-07-06');

  // Quinta 19/11/2026 -> Sexta 20/11 é feriado (Consciência Negra) -> rola p/ Segunda 23/11/2026!
  const preHoliday = resolveC6RelSyncDateWindow('2026-11-19');
  assert.equal(preHoliday.startDate, '2026-11-19');
  assert.equal(preHoliday.endDate, '2026-11-23');
  assert.equal(nextBusinessDayIso('2026-11-19'), '2026-11-23');

  // Intervalo invertido ou vazio no filtro de Recebimentos Banco
  const swapped = resolveC6BankSettlementRange('2026-07-10', '2026-07-01');
  assert.deepEqual(swapped, { startDate: '2026-07-01', endDate: '2026-07-10' });
  const fallback30 = resolveC6BankSettlementRange('', '', '2026-07-30');
  assert.deepEqual(fallback30, { startDate: '2026-07-01', endDate: '2026-07-30' });
});

test('parseUploadedCashFile detecta e faz parse de JSON EDI V2 PayGo/C6 Pay com vendas, chargebacks, refunds e ajustes', async () => {
  const paygoV2Json = JSON.stringify({
    'c6-pay': {
      sales: [
        {
          id: 'sale-001',
          'authorization-code': '112233',
          tid: 'TID-001',
          nsu: '900111',
          'merchant-code': '57798242000190',
          'terminal-id': 'POSC601',
          'brand-name': 'MASTER',
          'card-number': '543210******1234',
          'transaction-date': '2026-07-02',
          'transaction-hour': '14:45:20',
          'payment-type': 'DEBIT',
          'amount-signal': '+',
          'gross-amount': 200.0,
          'net-amount': 198.5,
          mdr: 1.5,
          'expected-date': '2026-07-03'
        },
        {
          id: 'sale-002',
          'authorization-code': '445566',
          tid: 'TID-002',
          nsu: '900222',
          'terminal-id': 'POSC601',
          'brand-name': 'PIX',
          'transaction-date': '2026-07-02',
          'transaction-hour': '19:10:05',
          'payment-type': 'PIX',
          'amount-signal': '+',
          'gross-amount': 85.4,
          'net-amount': 85.4,
          mdr: 0
        }
      ],
      settlements: {
        // Mesma venda repetida em settlements.sales não deve duplicar
        sales: [
          {
            id: 'sale-001',
            'authorization-code': '112233',
            tid: 'TID-001',
            nsu: '900111',
            'terminal-id': 'POSC601',
            'brand-name': 'MASTER',
            'transaction-date': '2026-07-02',
            'transaction-hour': '14:45:20',
            'payment-type': 'DEBIT',
            'amount-signal': '+',
            'gross-amount': 200.0,
            'net-amount': 198.5,
            mdr: 1.5,
            'settlement-date': '2026-07-03'
          }
        ],
        chargebacks: [
          {
            id: 'cb-777',
            'authorization-code': '778899',
            tid: 'TID-777',
            nsu: '888777',
            'terminal-id': 'POSC601',
            'brand-name': 'VISA',
            'card-number': '411111******1111',
            'transaction-date': '2026-06-28',
            'chargeback-solicitation-date': '2026-07-04',
            'chargeback-solicitation-hour': '11:26:30',
            'payment-type': 'CREDIT',
            'amount-signal': '-',
            'gross-amount': 150.0,
            'net-amount': 145.5,
            mdr: 4.5,
            'reason-code': '10.4',
            'settlement-date': '2026-07-05'
          }
        ],
        refunds: [
          {
            id: 'ref-888',
            'authorization-code': '334455',
            nsu: '555444',
            'brand-name': 'ELO',
            'refund-solicitation-date': '2026-07-03',
            'amount-signal': '-',
            'gross-amount': 49.9,
            'net-amount': 48.9,
            mdr: 1.0
          }
        ],
        adjusts: [
          {
            id: 'adj-999',
            'settlement-date': '2026-07-05',
            type: 'Débito',
            'amount-signal': '-',
            amount: 35.0,
            'reason-transaction': 'Ajuste Chargeback / Aluguel POS'
          }
        ]
      }
    }
  });

  const parsed = await parseUploadedCashFile({
    fileName: 'paygo_edi_v2.json',
    textContent: paygoV2Json
  });

  assert.equal(parsed.status, 'ok');
  assert.equal(parsed.fileType, 'adquirente_c6pay');
  assert.equal(parsed.rows.length, 2, 'Não deve duplicar sale-001 presente em sales e settlements.sales');
  assert.equal(parsed.rows[0].amountCents, 20000);
  assert.equal(parsed.rows[0].feeCents, 150);
  assert.equal(parsed.rows[0].netCents, 19850);
  assert.equal(parsed.rows[0].subType, 'debito');
  assert.equal(parsed.rows[0].nsu, '900111');
  assert.equal(parsed.rows[1].category, 'pix');
  assert.equal(parsed.rows[1].amountCents, 8540);

  const cbs = parsed.summary.ediChargebacks;
  assert.equal(Array.isArray(cbs), true);
  assert.equal(cbs.length, 3);
  assert.equal(cbs[0].kind, 'chargeback');
  assert.equal(cbs[0].amountCents, 15000);
  assert.equal(cbs[0].nsu, '888777');
  assert.equal(cbs[0].originalSaleDate, '2026-06-28');
  assert.ok(cbs[0].reasonLabel.includes('Fraude'));
  assert.equal(cbs[1].kind, 'refund');
  assert.equal(cbs[1].amountCents, 4990);
  assert.equal(cbs[2].kind, 'debit_adjust');
  assert.equal(cbs[2].amountCents, 3500);
});

test('parseUploadedCashFile detecta arquivos EDI posicionais e delimitados (A0, CV, CB, CC, AJ, T9) sem afetar fechamento_txt', async () => {
  // 1. EDI Delimitado (;)
  const delimitedEdi = [
    'A0;PAYGO_C6PAY;20260702;57798242000190;0001',
    'L0;001;20260702',
    'CV;2026-07-02;13:20:10;771122;918273;VISA;CREDITO;120,00;3,60;116,40;POS09;2026-07-03',
    'CB;2026-07-04;2026-06-25;95,50;661100;112200;MASTER;4837;CONTESTACAO PORTADOR;POS09',
    'CC;2026-07-03;2026-07-02;30,00;771199;998811;ELO;CANCEL;ESTORNO LOJISTA;POS09',
    'AJ;2026-07-04;-;25,00;AJ01;TARIFA CONTESTACAO',
    'T9;000007'
  ].join('\n');

  const resDelim = await parseUploadedCashFile({
    fileName: 'conciliacao_paygo.edi',
    textContent: delimitedEdi
  });
  assert.equal(resDelim.status, 'ok');
  assert.equal(resDelim.fileType, 'adquirente_c6pay');
  assert.equal(resDelim.rows.length, 1);
  assert.equal(resDelim.rows[0].amountCents, 12000);
  assert.equal(resDelim.rows[0].feeCents, 360);
  assert.equal(resDelim.rows[0].netCents, 11640);
  assert.equal(resDelim.rows[0].nsu, '771122');
  assert.equal(resDelim.summary.ediChargebacks.length, 3);
  assert.equal(resDelim.summary.ediChargebacks[0].amountCents, 9550);
  assert.equal(resDelim.summary.ediChargebacks[0].nsu, '661100');
  assert.equal(resDelim.summary.ediChargebacks[1].kind, 'refund');
  assert.equal(resDelim.summary.ediChargebacks[2].kind, 'debit_adjust');

  // 2. EDI Posicional de largura fixa
  const fixedCv =
    'CV' +
    '57798242000190' +
    '20260702' +
    '181500' +
    '000000543210' +
    '654321' +
    'CR' +
    'VISA      ' +
    '000000025000' +
    '000000000500' +
    '000000024500' +
    '20260703' +
    'TERM00000001';
  const fixedCb =
    'CB' +
    '57798242000190' +
    '20260704' +
    '20260620' +
    '000000444333' +
    '123123' +
    'MASTER    ' +
    '000000018000' +
    '4837  ' +
    'FRAUDE CARTAO NAO PRESENTE';
  const fixedEdi = [
    'A02026070257798242000190PAYGOC6PAY000001',
    fixedCv,
    fixedCb,
    'T9000000000004'
  ].join('\n');

  const resFixed = parsePaygoEdiContent(fixedEdi, { fileName: 'EDI_C6PAY_20260702.txt' });
  assert.equal(resFixed.status, 'ok');
  assert.equal(resFixed.fileType, 'adquirente_c6pay');
  assert.equal(resFixed.rows.length, 1);
  assert.equal(resFixed.rows[0].amountCents, 25000);
  assert.equal(resFixed.rows[0].netCents, 24500);
  assert.equal(resFixed.rows[0].nsu, '543210');
  assert.equal(resFixed.summary.ediChargebacks.length, 1);
  assert.equal(resFixed.summary.ediChargebacks[0].amountCents, 18000);
  assert.equal(resFixed.summary.ediChargebacks[0].nsu, '444333');

  // 3. Fitas do PDV e OFX jamais são confundidos com EDI PayGo
  assert.equal(
    isPaygoEdiText('BURGUER PLUS\nMOVIMENTO FECHADO:\nINICIO.: 19/11/2026 08:00:00\nSALDO DINHEIRO... R$ 100,00'),
    false
  );
  assert.equal(isPaygoEdiText('OFXHEADER:100\n<OFX><STMTTRN><TRNAMT>50.00</STMTTRN></OFX>'), false);
});

test('parseUploadedCashFile detecta planilha Excel/CSV de Chargebacks PayGo/C6 Pay preservando summary.ediChargebacks', async () => {
  const wb = XLSXLib.utils.book_new();
  const ws = XLSXLib.utils.aoa_to_sheet([
    [
      'chargeback-solicitation-date',
      'transaction-date',
      'nsu',
      'authorization-code',
      'brand-name',
      'payment-type',
      'gross-amount',
      'net-amount',
      'mdr',
      'reason-code',
      'reason-transaction'
    ],
    ['2026-07-04', '2026-06-29', '991188', '774411', 'VISA', 'CREDIT', '139,90', '135,70', '4,20', '10.4', 'Contestacao do portador']
  ]);
  XLSXLib.utils.book_append_sheet(wb, ws, 'Chargebacks');
  const buf = XLSXLib.write(wb, { type: 'buffer', bookType: 'xlsx' });

  const parsed = await parseUploadedCashFile({
    fileName: 'Relatorio_Chargebacks_C6Pay.xlsx',
    arrayBuffer: buf
  });
  assert.equal(parsed.status, 'ok');
  assert.equal(parsed.fileType, 'adquirente_c6pay');
  assert.equal(parsed.summary.ediChargebacks.length, 1);
  assert.equal(parsed.summary.ediChargebacks[0].amountCents, 13990);
  assert.equal(parsed.summary.ediChargebacks[0].nsu, '991188');
  assert.equal(parsed.periodStart, '2026-07-04');
});

test('convertC6SyncPayloadToUploadedItems e mergeC6UploadedItemsIntoSessionFiles convertem e mesclam sem duplicatas', () => {
  const virtualOfx = [
    'OFXHEADER:100',
    '<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS>',
    '<BANKACCTFROM><BANKID>336<ACCTID>12345678</BANKACCTFROM>',
    '<BANKTRANLIST><DTSTART>20260701000000<DTEND>20260702235959',
    '<STMTTRN><TRNTYPE>CREDIT<DTPOSTED>20260701143000<TRNAMT>150.00<FITID>E336PIX001<MEMO>PIX RECEBIDO JOAO</STMTTRN>',
    '<STMTTRN><TRNTYPE>CREDIT<DTPOSTED>20260702081500<TRNAMT>485.00<FITID>PAYGO001<MEMO>LIQUIDACAO PAYGO C6PAY</STMTTRN>',
    '</BANKTRANLIST></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>'
  ].join('\n');

  const converted = convertC6SyncPayloadToUploadedItems({
    startDate: '2026-07-01',
    endDate: '2026-07-02',
    syncedAt: '2026-07-02T12:00:00.000Z',
    virtualOfxText: virtualOfx,
    chargebacks: [
      {
        id: 'cb-live-1',
        kind: 'chargeback',
        dateStr: '2026-07-02',
        originalSaleDate: '2026-07-01',
        amountCents: 7500,
        nsu: '321654',
        bandeira: 'VISA',
        reasonCode: '10.4'
      }
    ]
  });

  assert.equal(converted.uploadedItems.length, 1);
  assert.equal(converted.uploadedItems[0].parsed.fileType, 'extrato_ofx');
  assert.equal(converted.uploadedItems[0].parsed.rows.length, 2);
  assert.equal(converted.extraOfxFile?.summary.bankKey, 'banco_336');
  assert.equal(converted.chargebacks.length, 1);
  assert.equal(converted.stats.statementRows, 2);
  assert.equal(converted.stats.pixRows, 1);
  assert.equal(converted.stats.chargebacksCount, 1);

  const existingFiles = [
    {
      id: 'pdv_1',
      fileName: 'PlanilhaRecebimento.xlsx',
      fileSizeBytes: 1024,
      parsed: { fileName: 'PlanilhaRecebimento.xlsx', fileType: 'pdv_vendas', status: 'ok', periodStart: '2026-07-01', periodEnd: '2026-07-01', warnings: [], rows: [], summary: {} }
    },
    {
      id: 'old_c6_ofx',
      fileName: 'C6Bank_API_Extrato_2026-07-01_a_2026-07-02.ofx',
      fileSizeBytes: 512,
      parsed: { fileName: 'C6Bank_API_Extrato_2026-07-01_a_2026-07-02.ofx', fileType: 'extrato_ofx', status: 'ok', periodStart: '2026-07-01', periodEnd: '2026-07-02', warnings: [], rows: [], summary: { c6ApiSync: true } }
    }
  ];

  const merged = mergeC6UploadedItemsIntoSessionFiles(existingFiles, converted.uploadedItems);
  assert.equal(merged.files.length, 2);
  assert.equal(merged.replacedCount, 1);
  assert.equal(merged.addedCount, 0);
  assert.equal(merged.files[0].fileName, 'PlanilhaRecebimento.xlsx');
  assert.equal(merged.files[1].parsed.rows.length, 2);
});

test('convertC6ChargebacksToSettlementResolutions vincula venda por NSU e gera alertas para o Radar sem sobrescrever decisão manual', () => {
  const snapshots = [
    {
      sessionId: 'sess-1',
      referenceDate: '2026-07-01',
      parsedFilesSnapshot: [
        {
          fileName: 'C6Pay_EDI.json',
          fileType: 'adquirente_c6pay',
          status: 'ok',
          summary: {
            ediChargebacks: [
              {
                id: 'cb-nsu-1',
                kind: 'chargeback',
                dateStr: '2026-07-04',
                originalSaleDate: '2026-07-01',
                amountCents: 11900,
                nsu: '0098765',
                bandeira: 'MASTER',
                reasonCode: '4837'
              },
              {
                id: 'cb-orphan-2',
                kind: 'debit_adjust',
                dateStr: '2026-07-05',
                amountCents: 4500,
                reasonLabel: 'Ajuste Aluguel POS'
              }
            ]
          }
        }
      ]
    }
  ];

  const extracted = extractC6ChargebacksFromSnapshots(snapshots);
  assert.equal(extracted.length, 2);

  const saleItems = [
    {
      saleId: 'sale:sess-1:1',
      sessionId: 'sess-1',
      referenceDate: '2026-07-01',
      channel: 'c6pay',
      nsu: '98765',
      bandeira: 'MASTER',
      grossCents: 11900,
      expectedNetCents: 11543,
      expectedSettlementDate: '2026-07-02',
      batchKey: 'batch:c6pay:2026-07-02'
    }
  ];

  const res = convertC6ChargebacksToSettlementResolutions(extracted, saleItems, {});
  assert.equal(res.matchedResolutions.length, 1);
  assert.equal(res.matchedResolutions[0].targetKey, 'sale:sess-1:1');
  assert.equal(res.matchedResolutions[0].status, 'chargeback');
  assert.equal(res.unmatchedChargebacks.length, 1);
  assert.equal(res.radarAlerts.length, 2);
  assert.equal(res.radarAlerts[0].matchedSaleId, 'sale:sess-1:1');
  assert.equal(res.radarAlerts[0].isResolved, true);
  assert.equal(res.radarAlerts[1].isResolved, false);

  // Respeita se o usuário já marcou a venda manualmente como settled_manual
  const preserved = convertC6ChargebacksToSettlementResolutions(extracted, saleItems, {
    'sale:sess-1:1': {
      targetKey: 'sale:sess-1:1',
      targetKind: 'sale',
      status: 'settled_manual',
      updatedAt: '2026-07-05T10:00:00.000Z'
    }
  });
  assert.equal(preserved.matchedResolutions.length, 0);
  assert.equal(preserved.nextManualSettlementMap['sale:sess-1:1'].status, 'settled_manual');
});

test('validateC6ClientIdInput detecta autofill de e-mail do navegador, valida UUID padrão e aceita custom_id válido', () => {
  const emptyRes = validateC6ClientIdInput('   ');
  assert.equal(emptyRes.valid, false);
  assert.equal(emptyRes.status, 'empty');
  assert.equal(emptyRes.warningMessage, '');

  const emailRes = validateC6ClientIdInput('usuario.teste@empresa.com.br');
  assert.equal(emailRes.valid, false);
  assert.equal(emailRes.status, 'looks_like_email');
  assert.ok(emailRes.warningMessage.includes('e-mail'));
  assert.ok(emailRes.warningMessage.includes('UUID'));

  const uuidRes = validateC6ClientIdInput('  a1b2c3d4-e5f6-7890-abcd-ef1234567890  ');
  assert.equal(uuidRes.valid, true);
  assert.equal(uuidRes.status, 'looks_like_uuid');
  assert.equal(uuidRes.warningMessage, '');

  const customRes = validateC6ClientIdInput('c6_baas_client_prod_2026');
  assert.equal(customRes.valid, true);
  assert.equal(customRes.status, 'custom_id');
  assert.ok(customRes.warningMessage.length > 10);

  const tooShortRes = validateC6ClientIdInput('abc12');
  assert.equal(tooShortRes.valid, false);

  const withSpacesRes = validateC6ClientIdInput('codigo invalido com espacos');
  assert.equal(withSpacesRes.valid, false);
});

test('inspectC6PemUploadClientSide bloqueia .pfx binário A1, detecta troca .crt vs .key e identifica dica sandbox', () => {
  const fakePfxBinary = '\u0030\u0082\u0009\u00c5PKCS12_BINARY_A1_CERT_NOTA_FISCAL';
  const pfxCertCheck = inspectC6PemUploadClientSide(fakePfxBinary, 'cert');
  assert.equal(pfxCertCheck.ok, false);
  assert.equal(pfxCertCheck.code, 'NOT_PEM_OR_PFX');
  assert.ok(pfxCertCheck.message.includes('.pfx'));

  const pfxKeyCheck = inspectC6PemUploadClientSide('texto comum sem cabecalho pem', 'key');
  assert.equal(pfxKeyCheck.ok, false);
  assert.equal(pfxKeyCheck.code, 'NOT_PEM_OR_PFX');

  const sampleKeyPem = '-----BEGIN RSA PRIVATE KEY-----\nMIIEpAIBAAKCAQEA000000000000\n-----END RSA PRIVATE KEY-----';
  const samplePkcs8KeyPem = '-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEF\n-----END PRIVATE KEY-----';
  const sampleCertPem = '-----BEGIN CERTIFICATE-----\nMIIDXTCCAkWgAwIBAgIJAL000000\n-----END CERTIFICATE-----';
  const sampleSandboxCertPem =
    'Bag Attributes\n  subject=CN=baas-api-sandbox.c6bank.info\n-----BEGIN CERTIFICATE-----\nMIIDXTCCAkWgAwIBAgIJAL000000\n-----END CERTIFICATE-----';

  const swappedKeyInCert = inspectC6PemUploadClientSide(sampleKeyPem, 'cert');
  assert.equal(swappedKeyInCert.ok, false);
  assert.equal(swappedKeyInCert.code, 'SWAPPED_KEY_IN_CERT');
  assert.ok(swappedKeyInCert.message.includes('Chave Privada'));

  const swappedPkcs8InCert = inspectC6PemUploadClientSide(samplePkcs8KeyPem, 'cert');
  assert.equal(swappedPkcs8InCert.ok, false);
  assert.equal(swappedPkcs8InCert.code, 'SWAPPED_KEY_IN_CERT');

  const swappedCertInKey = inspectC6PemUploadClientSide(sampleCertPem, 'key');
  assert.equal(swappedCertInKey.ok, false);
  assert.equal(swappedCertInKey.code, 'SWAPPED_CERT_IN_KEY');
  assert.ok(swappedCertInKey.message.includes('Certificado Público'));

  const validCert = inspectC6PemUploadClientSide(sampleCertPem, 'cert');
  assert.equal(validCert.ok, true);
  assert.equal(validCert.code, 'VALID_PEM');
  assert.equal(validCert.detectedEnvironmentHint, null);

  const validSandboxCert = inspectC6PemUploadClientSide(sampleSandboxCertPem, 'cert');
  assert.equal(validSandboxCert.ok, true);
  assert.equal(validSandboxCert.code, 'VALID_PEM');
  assert.equal(validSandboxCert.detectedEnvironmentHint, 'sandbox');

  const validKey = inspectC6PemUploadClientSide(samplePkcs8KeyPem, 'key');
  assert.equal(validKey.ok, true);
  assert.equal(validKey.code, 'VALID_PEM');
});

test('C6_CREDENTIAL_FIELD_GUIDES é congelado e fornece orientação completa em pt-BR para todas as 11 seções e campos', () => {
  assert.equal(Object.isFrozen(C6_CREDENTIAL_FIELD_GUIDES), true);
  const expectedKeys = [
    'quickSteps',
    'environment',
    'oneClickToggle',
    'clientId',
    'clientSecret',
    'mtlsPairOverview',
    'publicCertCrt',
    'privateKeyRsa',
    'cnpj',
    'accountId',
    'paygoOptional'
  ];

  for (const key of expectedKeys) {
    const entry = C6_CREDENTIAL_FIELD_GUIDES[key];
    assert.ok(entry, `Guia ausente para chave "${key}"`);
    assert.equal(Object.isFrozen(entry), true, `Guia "${key}" deve estar congelado com Object.freeze`);
    assert.equal(typeof entry.whereToFind, 'string', `${key}.whereToFind deve ser string`);
    assert.ok(entry.whereToFind.trim().length > 10, `${key}.whereToFind não pode ser vazio`);
    assert.equal(typeof entry.howToFill, 'string', `${key}.howToFill deve ser string`);
    assert.ok(entry.howToFill.trim().length > 10, `${key}.howToFill não pode ser vazio`);
    assert.equal(typeof entry.formatExample, 'string', `${key}.formatExample deve ser string`);
    assert.ok(entry.formatExample.trim().length > 3, `${key}.formatExample não pode ser vazio`);
    assert.equal(typeof entry.importantNote, 'string', `${key}.importantNote deve ser string`);
    assert.ok(entry.importantNote.trim().length > 10, `${key}.importantNote não pode ser vazio`);
  }

  assert.equal(Array.isArray(C6_CREDENTIAL_FIELD_GUIDES.quickSteps.steps), true);
  assert.equal(C6_CREDENTIAL_FIELD_GUIDES.quickSteps.steps.length, 3);
  assert.equal(Object.isFrozen(C6_CREDENTIAL_FIELD_GUIDES.quickSteps.steps), true);
});

test('CashC6RelModal.tsx aplica blindagem anti-autofill do Chrome e consome guias campo a campo sem type=password/email', () => {
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const modalPath = path.resolve(__dirname, '../components/cash-reconciliation/CashC6RelModal.tsx');
  const modalSource = fs.readFileSync(modalPath, 'utf8');

  assert.equal(/type=["']password["']/.test(modalSource), false, 'Não deve usar type="password" vulnerável ao autofill do Chrome');
  assert.equal(/type=\{[^}]*password[^}]*\}/.test(modalSource), false, 'Não deve alternar para type="password" dinâmico');
  assert.equal(/type=["']email["']/.test(modalSource), false, 'Não deve usar type="email" na aba de credenciais técnicas');

  for (const requiredAttr of [
    'WebkitTextSecurity',
    'c6_baas_oauth_client_uuid',
    'c6_baas_oauth_secret_key',
    'c6_paygo_bearer_token',
    'c6_paygo_portal_login',
    'c6_paygo_portal_secret',
    'data-lpignore="true"',
    'data-1p-ignore="true"',
    'data-form-type="other"',
    'validateC6ClientIdInput',
    'inspectC6PemUploadClientSide',
    'C6_CREDENTIAL_FIELD_GUIDES',
    'Limpar e-mail preenchido pelo navegador',
    'Como conseguir esses dados no C6 Bank?'
  ]) {
    assert.ok(modalSource.includes(requiredAttr), `CashC6RelModal.tsx deve conter "${requiredAttr}"`);
  }
});
