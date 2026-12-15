import test from 'node:test';
import assert from 'node:assert/strict';

import {
  BANK_SETTLEMENT_OFX_RULE_PREFIX,
  BANK_SETTLEMENT_RES_RULE_PATTERN,
  DEFAULT_OFX_RULE_CHUNK_MAX_CHARS,
  applyManualResolutionMutation,
  buildBankSettlementOfxStorageKey,
  buildBankSettlementResStorageKey,
  compactOfxFileForSettlementStorage,
  loadExtraOfxFilesFromStorage,
  loadSettlementResolutionsFromStorage,
  mergeSettlementResolutionEnvelopes,
  mergeSettlementResolutionMaps,
  mergeStoredOfxFiles,
  parseOfxPoolFromRules,
  parseSettlementResolutionsFromRules,
  saveExtraOfxFilesToStorage,
  saveSettlementResolutionEnvelopeToStorage,
  saveSettlementResolutionsToStorage,
  selectCanonicalSessionsForRange,
  serializeOfxPoolToRuleChunks,
  serializeSettlementResolutionEnvelope
} from './cashBankSettlementStorageHelper.mjs';

function createMemoryStorage() {
  const store = new Map();
  return {
    store,
    getItem(key) {
      return store.has(key) ? store.get(key) : null;
    },
    setItem(key, value) {
      store.set(String(key), String(value));
    },
    removeItem(key) {
      store.delete(key);
    }
  };
}

function makeSampleParsedOfx({
  fileName = 'extrato_c6_nov.ofx',
  fileType = 'extrato_ofx',
  bankKey = 'banco_336',
  bankLabel = 'Banco C6',
  bankCode = '336',
  acctId = '000123459876',
  acctLast4 = '9876',
  periodStart = '2026-11-01',
  periodEnd = '2026-11-07',
  rows = []
} = {}) {
  return {
    fileName,
    fileType,
    status: 'ok',
    periodStart,
    periodEnd,
    warnings: ['Aviso pesado que deve ser removido na compactação'],
    diagnostics: { byteSignatureHex: 'deadbeef', rawDump: 'x'.repeat(2000) },
    summary: {
      bankKey,
      bankLabel,
      bankCode,
      bankName: bankLabel,
      acctId,
      acctLast4,
      dtEndTime: '23:59:59',
      hugeExtraSummaryField: 'bloat_'.repeat(100)
    },
    rows
  };
}

test('tenant-scoped localStorage keys strictly reject empty tenantId and isolate tenants', () => {
  assert.equal(buildBankSettlementOfxStorageKey('tenant_alpha'), 'cash_bank_settlement_ofx_tenant_alpha');
  assert.equal(buildBankSettlementResStorageKey('tenant_alpha'), 'cash_bank_settlement_res_tenant_alpha');

  assert.throws(() => buildBankSettlementOfxStorageKey(''), /tenantId/i);
  assert.throws(() => buildBankSettlementOfxStorageKey('   '), /tenantId/i);
  assert.throws(() => buildBankSettlementResStorageKey(null), /tenantId/i);
  assert.throws(() => buildBankSettlementResStorageKey(undefined), /tenantId/i);

  const storage = createMemoryStorage();

  // Tentativas com tenantId vazio nunca podem gravar chaves default/globais
  assert.equal(saveExtraOfxFilesToStorage(storage, '', []), false);
  assert.equal(saveSettlementResolutionsToStorage(storage, '   ', {}), false);
  assert.equal(storage.store.size, 0);
  assert.deepEqual(loadExtraOfxFilesFromStorage(storage, ''), []);
  assert.deepEqual(loadSettlementResolutionsFromStorage(storage, ''), {});

  const fileTenantA = makeSampleParsedOfx({
    fileName: 'c6_loja_a.ofx',
    rows: [
      {
        dateStr: '2026-11-10',
        timeStr: '08:30:00',
        secondsOfDay: 30600,
        amountCents: 45200,
        trnType: 'CREDIT',
        isCredit: true,
        ofxClass: 'nao_pdv',
        memo: 'LIQUIDACAO PAYGO C6PAY',
        fitid: 'FIT_A_01',
        refnum: 'REF_A'
      }
    ]
  });

  const fileTenantB = makeSampleParsedOfx({
    fileName: 'itau_loja_b.ofx',
    bankKey: 'banco_341',
    bankLabel: 'Banco Itaú',
    bankCode: '341',
    acctLast4: '4321',
    rows: [
      {
        dateStr: '2026-11-10',
        timeStr: '09:15:00',
        secondsOfDay: 33300,
        amountCents: 99800,
        trnType: 'CREDIT',
        isCredit: true,
        ofxClass: 'nao_pdv',
        memo: 'REDECARD LIQUIDACAO',
        fitid: 'FIT_B_01',
        refnum: 'REF_B'
      }
    ]
  });

  assert.equal(saveExtraOfxFilesToStorage(storage, 'tenant_a', [fileTenantA]), true);
  assert.equal(saveExtraOfxFilesToStorage(storage, 'tenant_b', [fileTenantB]), true);

  assert.equal(saveSettlementResolutionsToStorage(storage, 'tenant_a', {
    sale_a1: {
      targetKey: 'sale_a1',
      targetKind: 'sale',
      status: 'settled_manual',
      note: 'Pago na conta A',
      updatedAt: '2026-11-11T10:00:00.000Z'
    }
  }), true);

  const loadedOfxA = loadExtraOfxFilesFromStorage(storage, 'tenant_a');
  const loadedOfxB = loadExtraOfxFilesFromStorage(storage, 'tenant_b');
  assert.equal(loadedOfxA.length, 1);
  assert.equal(loadedOfxA[0].fileName, 'c6_loja_a.ofx');
  assert.equal(loadedOfxB.length, 1);
  assert.equal(loadedOfxB[0].fileName, 'itau_loja_b.ofx');

  assert.ok(loadSettlementResolutionsFromStorage(storage, 'tenant_a').sale_a1);
  assert.deepEqual(loadSettlementResolutionsFromStorage(storage, 'tenant_b'), {});
});

test('compactOfxFileForSettlementStorage strips bloat, keeps required fields, and rejects non-bank files', () => {
  assert.equal(
    compactOfxFileForSettlementStorage({
      fileName: 'vendas_pdv.xlsx',
      fileType: 'pdv_vendas',
      status: 'ok',
      rows: [{ amountCents: 5000 }]
    }),
    null
  );

  const rawOfx = makeSampleParsedOfx({
    rows: [
      {
        dateStr: '2026-11-24',
        timeStr: '07:40:00',
        amountCents: 128450,
        trnType: 'CREDIT',
        isCredit: true,
        ofxClass: 'nao_pdv',
        memo: 'LIQUIDACAO PAYGO C6PAY',
        fitid: '20261124991',
        refnum: '0012',
        unneededRawHtml: '<div>bloat</div>',
        extraDebugArray: [1, 2, 3, 4]
      },
      {
        dateStr: '2026-11-25',
        timeStr: '14:10:00',
        secondsOfDay: 51000,
        amountCents: -7200,
        trnType: 'DEBIT',
        isCredit: false,
        ofxClass: 'debito_saida',
        memo: 'DEVOLUCAO PIX ESTORNO',
        fitid: '20261125002',
        refnum: ''
      }
    ]
  });

  const compacted = compactOfxFileForSettlementStorage(rawOfx, 'ofx_fixed_1', '2026-11-26T12:00:00.000Z');
  assert.ok(compacted);
  assert.equal(compacted.id, 'ofx_fixed_1');
  assert.equal(compacted.uploadedAt, '2026-11-26T12:00:00.000Z');
  assert.equal('diagnostics' in compacted, false);
  assert.equal('warnings' in compacted, false);
  assert.deepEqual(Object.keys(compacted.summary).sort(), [
    'acctId',
    'acctLast4',
    'bankCode',
    'bankKey',
    'bankLabel',
    'bankName',
    'dtEndTime'
  ]);

  assert.equal(compacted.rows.length, 2);
  assert.deepEqual(Object.keys(compacted.rows[0]).sort(), [
    'acctLast4',
    'amountCents',
    'bankKey',
    'bankLabel',
    'dateStr',
    'fitid',
    'isCredit',
    'memo',
    'ofxClass',
    'refnum',
    'secondsOfDay',
    'timeStr',
    'trnType'
  ]);
  assert.equal(compacted.rows[0].secondsOfDay, 7 * 3600 + 40 * 60);
  assert.equal(compacted.rows[1].isCredit, false);
  assert.equal(compacted.rows[1].amountCents, -7200);
});

test('mergeStoredOfxFiles skips identical/subset files and accepts overlapping extended OFX statements', () => {
  const tx1 = {
    dateStr: '2026-11-01',
    timeStr: '08:00:00',
    amountCents: 15000,
    trnType: 'CREDIT',
    isCredit: true,
    ofxClass: 'pix_cliente',
    memo: 'PIX RECEBIDO CLIENTE 1',
    fitid: 'FIT_001'
  };
  const tx2 = {
    dateStr: '2026-11-02',
    timeStr: '09:00:00',
    amountCents: 28000,
    trnType: 'CREDIT',
    isCredit: true,
    ofxClass: 'nao_pdv',
    memo: 'LIQUIDACAO PAYGO',
    fitid: 'FIT_002'
  };
  const tx3 = {
    dateStr: '2026-11-15',
    timeStr: '10:30:00',
    amountCents: 64500,
    trnType: 'CREDIT',
    isCredit: true,
    ofxClass: 'nao_pdv',
    memo: 'LIQUIDACAO PAYGO SEMANA 3',
    fitid: 'FIT_003'
  };

  const week1File = compactOfxFileForSettlementStorage(
    makeSampleParsedOfx({
      fileName: 'c6_7dias.ofx',
      periodStart: '2026-11-01',
      periodEnd: '2026-11-07',
      rows: [tx1, tx2]
    }),
    'id_week1',
    '2026-11-08T10:00:00.000Z'
  );

  // 1. Reenvio do mesmo arquivo renomeado pelo navegador ("c6_7dias (1).ofx") -> 0 adicionados
  const dupAttempt = mergeStoredOfxFiles([week1File], [
    makeSampleParsedOfx({
      fileName: 'c6_7dias (1).ofx',
      periodStart: '2026-11-01',
      periodEnd: '2026-11-07',
      rows: [tx1, tx2]
    })
  ]);
  assert.equal(dupAttempt.addedCount, 0);
  assert.equal(dupAttempt.duplicateTxSkipped, 2);
  assert.equal(dupAttempt.extraOfxFiles.length, 1);

  // 2. Upload de extrato mensal de 30 dias que contém tx1, tx2 (sobrepostos) + tx3 (inédito)
  const monthAttempt = mergeStoredOfxFiles([week1File], [
    makeSampleParsedOfx({
      fileName: 'c6_30dias_completo.ofx',
      periodStart: '2026-11-01',
      periodEnd: '2026-11-30',
      rows: [tx1, tx2, tx3]
    })
  ]);
  assert.equal(monthAttempt.addedCount, 1);
  assert.equal(monthAttempt.duplicateTxSkipped, 2);
  assert.equal(monthAttempt.extraOfxFiles.length, 2);
});

test('serializeOfxPoolToRuleChunks and parseOfxPoolFromRules split >120KB 12-month OFX pool into multiple chunks and reassemble losslessly', () => {
  const bigAnnualRows = [];
  for (let i = 0; i < 1350; i++) {
    const month = String((i % 12) + 1).padStart(2, '0');
    const day = String((i % 28) + 1).padStart(2, '0');
    bigAnnualRows.push({
      dateStr: `2026-${month}-${day}`,
      timeStr: '08:15:00',
      secondsOfDay: 29700,
      amountCents: 10000 + i * 37,
      trnType: i % 25 === 0 ? 'DEBIT' : 'CREDIT',
      isCredit: i % 25 !== 0,
      ofxClass: i % 25 === 0 ? 'debito_saida' : i % 3 === 0 ? 'pix_cliente' : 'nao_pdv',
      memo:
        i % 25 === 0
          ? `DEVOLUCAO PIX CONTESTACAO LOTE ${i}`
          : `LIQUIDACAO ADQUIRENCIA PAYGO C6PAY PARCELA ${i} REF CONTRATO LOJA MATRIZ`,
      fitid: `2026${month}${day}_FITID_${String(i).padStart(6, '0')}`,
      refnum: `REF${i}`
    });
  }

  const secondaryRows = [];
  for (let j = 0; j < 450; j++) {
    const day = String((j % 28) + 1).padStart(2, '0');
    secondaryRows.push({
      dateStr: `2026-10-${day}`,
      timeStr: '09:45:00',
      secondsOfDay: 35100,
      amountCents: 54000 + j * 19,
      trnType: 'CREDIT',
      isCredit: true,
      ofxClass: 'nao_pdv',
      memo: `REDECARD CR LIQUIDACAO CREDITO D+1 LOTE ${j}`,
      fitid: `ITAU_REDE_${String(j).padStart(6, '0')}`,
      refnum: `RD${j}`
    });
  }

  const annualC6 = compactOfxFileForSettlementStorage(
    makeSampleParsedOfx({
      fileName: 'c6_anual_12meses.ofx',
      periodStart: '2026-01-01',
      periodEnd: '2026-12-28',
      rows: bigAnnualRows
    }),
    'ofx_c6_12m',
    '2026-12-29T10:00:00.000Z'
  );

  const octItau = compactOfxFileForSettlementStorage(
    makeSampleParsedOfx({
      fileName: 'itau_rede_outubro.ofx',
      bankKey: 'banco_341',
      bankLabel: 'Banco Itaú',
      bankCode: '341',
      acctLast4: '7788',
      periodStart: '2026-10-01',
      periodEnd: '2026-10-28',
      rows: secondaryRows
    }),
    'ofx_itau_oct',
    '2026-11-01T10:00:00.000Z'
  );

  const chunks = serializeOfxPoolToRuleChunks([annualC6, octItau], {
    maxChunkChars: DEFAULT_OFX_RULE_CHUNK_MAX_CHARS,
    updatedAt: '2026-12-29T12:00:00.000Z'
  });

  // 1.800 transações (~450KB JSON) devem gerar múltiplos chunks <= 120KB cada
  assert.ok(chunks.length >= 3, `Esperava >= 3 chunks para payload >350KB, gerou ${chunks.length}`);
  chunks.forEach((chunk, idx) => {
    assert.equal(chunk.pattern, `${BANK_SETTLEMENT_OFX_RULE_PREFIX}${idx}`);
    assert.ok(
      chunk.targetValue.length <= DEFAULT_OFX_RULE_CHUNK_MAX_CHARS,
      `Chunk ${idx} excedeu 120KB: ${chunk.targetValue.length} chars`
    );
  });

  // Simula linhas vindas do Supabase fora de ordem + uma linha órfã antiga de outro tenant e de geração antiga
  const ruleRows = [
    ...chunks
      .slice()
      .reverse()
      .map((c) => ({
        tenant_id: 'tenant_matriz',
        rule_type: 'engine_setting',
        pattern: c.pattern,
        target_value: c.targetValue,
        is_active: true,
        updated_at: '2026-12-29T12:00:00.000Z'
      })),
    {
      tenant_id: 'tenant_matriz',
      rule_type: 'engine_setting',
      pattern: `${BANK_SETTLEMENT_OFX_RULE_PREFIX}99`,
      target_value: JSON.stringify({
        v: 1,
        gen: 'stale_old_gen',
        chunkIndex: 99,
        totalChunks: 100,
        entries: [{ kind: 'file', file: octItau }]
      }),
      is_active: true,
      updated_at: '2026-10-01T00:00:00.000Z'
    },
    {
      tenant_id: 'outro_tenant_invasor',
      rule_type: 'engine_setting',
      pattern: `${BANK_SETTLEMENT_OFX_RULE_PREFIX}0`,
      target_value: JSON.stringify([octItau]),
      is_active: true,
      updated_at: '2026-12-30T23:59:59.000Z'
    }
  ];

  const reassembled = parseOfxPoolFromRules(ruleRows, 'tenant_matriz');
  assert.equal(reassembled.length, 2);
  assert.equal(reassembled[0].id, 'ofx_c6_12m');
  assert.equal(reassembled[0].rows.length, 1350);
  assert.equal(reassembled[0].rows[0].fitid, '20260101_FITID_000000');
  assert.equal(reassembled[0].rows[1349].fitid, bigAnnualRows[1349].fitid);
  assert.equal(reassembled[1].id, 'ofx_itau_oct');
  assert.equal(reassembled[1].rows.length, 450);
});

test('selectCanonicalSessionsForRange filters date range and prefers closed sessions then latest updated_at', () => {
  const sessions = [
    // Fora do range (antes)
    {
      id: 'sess_oct_31',
      reference_date: '2026-10-31',
      shift_label: 'Diário',
      closed_at: '2026-10-31T23:50:00.000Z',
      updated_at: '2026-10-31T23:50:00.000Z'
    },
    // Duplicata em 2026-11-05 Diário: rascunho atualizado mais tarde vs caixa fechado oficial (fechado deve vencer!)
    {
      id: 'sess_nov05_draft_newer',
      reference_date: '2026-11-05',
      shift_label: 'Diário',
      status: 'draft',
      closed_at: null,
      updated_at: '2026-11-06T15:00:00.000Z'
    },
    {
      id: 'sess_nov05_closed_official',
      reference_date: '2026-11-05',
      shift_label: 'diário',
      status: 'balanced',
      closed_at: '2026-11-05T23:45:00.000Z',
      updated_at: '2026-11-05T23:45:00.000Z'
    },
    // Duplicata em 2026-11-06 Diário: ambos fechados -> mais recente por updated_at deve vencer!
    {
      id: 'sess_nov06_closed_old',
      reference_date: '2026-11-06',
      shift_label: 'Diário',
      closed_at: '2026-11-06T22:00:00.000Z',
      updated_at: '2026-11-06T22:00:00.000Z'
    },
    {
      id: 'sess_nov06_closed_new',
      reference_date: '2026-11-06',
      shift_label: 'Diário',
      closed_at: '2026-11-06T23:30:00.000Z',
      updated_at: '2026-11-07T09:10:00.000Z'
    },
    // Turnos distintos no mesmo dia (Manhã e Noite) -> ambos devem ser preservados!
    {
      id: 'sess_nov07_manha',
      reference_date: '2026-11-07',
      shift_label: 'Manhã',
      closed_at: '2026-11-07T15:00:00.000Z',
      updated_at: '2026-11-07T15:00:00.000Z'
    },
    {
      id: 'sess_nov07_noite',
      reference_date: '2026-11-07',
      shift_label: 'Noite',
      closed_at: '2026-11-07T23:55:00.000Z',
      updated_at: '2026-11-07T23:55:00.000Z'
    },
    // Fora do range (depois)
    {
      id: 'sess_nov15_after',
      reference_date: '2026-11-15',
      shift_label: 'Diário',
      closed_at: '2026-11-15T23:00:00.000Z',
      updated_at: '2026-11-15T23:00:00.000Z'
    }
  ];

  const selected = selectCanonicalSessionsForRange(sessions, '2026-11-01', '2026-11-10');
  assert.deepEqual(
    selected.map((s) => s.id),
    [
      'sess_nov05_closed_official',
      'sess_nov06_closed_new',
      'sess_nov07_manha',
      'sess_nov07_noite'
    ]
  );
});

test('settlement resolution maps support last-write-wins by updatedAt, tombstone deletion, and rule parsing', () => {
  const remoteMap = {
    batch_1: {
      targetKey: 'batch_1',
      targetKind: 'batch',
      status: 'settled_manual',
      note: 'Confirmado gerente manhã',
      updatedAt: '2026-11-20T10:00:00.000Z'
    },
    sale_cb: {
      targetKey: 'sale_cb',
      targetKind: 'sale',
      status: 'settled_manual',
      updatedAt: '2026-11-20T09:00:00.000Z'
    },
    sale_to_clear: {
      targetKey: 'sale_to_clear',
      targetKind: 'sale',
      status: 'chargeback',
      updatedAt: '2026-11-20T08:00:00.000Z'
    }
  };

  const localMap = {
    // Mais antigo que o remoto -> remoto deve vencer
    batch_1: {
      targetKey: 'batch_1',
      targetKind: 'batch',
      status: 'chargeback',
      note: 'Rascunho antigo',
      updatedAt: '2026-11-19T10:00:00.000Z'
    },
    // Mais novo que o remoto -> local deve vencer
    sale_cb: {
      targetKey: 'sale_cb',
      targetKind: 'sale',
      status: 'chargeback',
      note: 'Estorno confirmado no extrato C6',
      updatedAt: '2026-11-21T14:00:00.000Z'
    },
    // Tombstone mais recente -> deve remover sale_to_clear
    sale_to_clear: {
      targetKey: 'sale_to_clear',
      deleted: true,
      updatedAt: '2026-11-21T16:00:00.000Z'
    }
  };

  const merged = mergeSettlementResolutionMaps(localMap, remoteMap);
  assert.equal(merged.batch_1.status, 'settled_manual');
  assert.equal(merged.sale_cb.status, 'chargeback');
  assert.equal(merged.sale_cb.note, 'Estorno confirmado no extrato C6');
  assert.equal('sale_to_clear' in merged, false);

  // Ciclo completo via envelope + mutação (criar -> remover com tombstone -> sincronizar com regra antiga -> não ressuscita)
  let env = applyManualResolutionMutation(
    null,
    'alert_99',
    {
      targetKey: 'alert_99',
      targetKind: 'alert',
      status: 'ignored',
      note: 'Transferência entre contas próprias',
      updatedAt: '2026-11-22T10:00:00.000Z'
    },
    '2026-11-22T10:00:00.000Z'
  );
  assert.equal(env.resolutions.alert_99.status, 'ignored');

  // Remove marcação em T=12:00
  const afterDeleteEnv = applyManualResolutionMutation(
    env,
    'alert_99',
    null,
    '2026-11-22T12:00:00.000Z'
  );
  assert.equal('alert_99' in afterDeleteEnv.resolutions, false);
  assert.equal(afterDeleteEnv.tombstones.alert_99, '2026-11-22T12:00:00.000Z');

  // Merge contra cache antigo (T=10:00) preserva exclusão graças ao tombstone (T=12:00)
  const mergedEnv = mergeSettlementResolutionEnvelopes(afterDeleteEnv, env);
  assert.equal('alert_99' in mergedEnv.resolutions, false);

  // Serializa para regra do Supabase e valida parse com isolamento por tenant
  const storage = createMemoryStorage();
  const activeEnv = applyManualResolutionMutation(
    mergedEnv,
    'sale_55',
    {
      targetKey: 'sale_55',
      targetKind: 'sale',
      status: 'settled_manual',
      settledDate: '2026-11-24',
      settledAmountCents: 18900,
      updatedAt: '2026-11-24T11:30:00.000Z'
    },
    '2026-11-24T11:30:00.000Z'
  );
  saveSettlementResolutionEnvelopeToStorage(storage, 'tenant_real', activeEnv);

  const serializedRuleValue = serializeSettlementResolutionEnvelope(activeEnv);
  const parsedFromRules = parseSettlementResolutionsFromRules(
    [
      {
        tenant_id: 'outro_tenant',
        rule_type: 'engine_setting',
        pattern: BANK_SETTLEMENT_RES_RULE_PATTERN,
        target_value: JSON.stringify({
          sale_55: {
            targetKey: 'sale_55',
            targetKind: 'sale',
            status: 'chargeback',
            updatedAt: '2026-12-30T00:00:00.000Z'
          }
        }),
        is_active: true,
        updated_at: '2026-12-30T00:00:00.000Z'
      },
      {
        tenant_id: 'tenant_real',
        rule_type: 'engine_setting',
        pattern: BANK_SETTLEMENT_RES_RULE_PATTERN,
        target_value: serializedRuleValue,
        is_active: true,
        updated_at: '2026-11-24T11:30:00.000Z'
      }
    ],
    'tenant_real'
  );

  assert.deepEqual(Object.keys(parsedFromRules), ['sale_55']);
  assert.equal(parsedFromRules.sale_55.status, 'settled_manual');
  assert.equal(parsedFromRules.sale_55.settledAmountCents, 18900);
});
