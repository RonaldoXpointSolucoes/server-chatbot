import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PDV_API_CONFIG_RULE_PATTERN,
  PDV_API_FILE_TYPES,
  sanitizeCnpjDigits,
  formatCnpjMask,
  isValidCnpj,
  isValidCnpjFormat,
  isValidCnpjMod11,
  isValidCalendarIsoDate,
  normalizeFlexibleApiDate,
  extractCompanyCnpj,
  normalizePdvApiConfig,
  parsePdvApiConfigFromRules,
  generatePdvApiKeyString,
  decodeIngestedFilePayload,
  resolveBatchReferenceDate,
  mergePdvApiParsedFiles,
  resolvePdvApiTargetSessionAction
} from './cashPdvApiHelper.mjs';
import { buildSessionPersistencePayload } from './cashReconciliationServiceHelper.mjs';

test('sanitizeCnpjDigits, formatCnpjMask, isValidCnpj, isValidCnpjFormat, isValidCnpjMod11 e extractCompanyCnpj validam CNPJs e rejeitam dígitos inválidos', () => {
  assert.equal(sanitizeCnpjDigits('39.768.487/0001-92 '), '39768487000192');
  assert.equal(formatCnpjMask('39768487000192'), '39.768.487/0001-92');
  assert.equal(isValidCnpj('39768487000192'), true);
  assert.equal(isValidCnpj('11222333000181'), true);
  assert.equal(isValidCnpj('39768487000177'), false);
  assert.equal(isValidCnpjFormat('39768487000177'), true);
  assert.equal(isValidCnpjMod11('11222333000181'), true);
  assert.equal(isValidCnpjMod11('39768487000177'), false);

  assert.equal(isValidCnpj('00000000000000'), false);
  assert.equal(isValidCnpj('11111111111111'), false);
  assert.equal(isValidCnpj('397684870001'), false);

  assert.equal(extractCompanyCnpj({ cnpj: '39.768.487/0001-92' }), '39768487000192');
  assert.equal(extractCompanyCnpj({ fiscal: { cnpj: '39768487000177' } }), '39768487000177');
  assert.equal(extractCompanyCnpj({ cnpj: '123' }), '');
});

test('PDV_API_FILE_TYPES reflete os 7 relatórios PDV do parser e config API isola chaves por padrão seguro', () => {
  assert.deepEqual(
    Array.from(PDV_API_FILE_TYPES).sort(),
    [
      'fechamento_resumo_txt',
      'fechamento_txt',
      'pdv_cancelamentos',
      'pdv_descontos',
      'pdv_itens_vendidos',
      'pdv_vendas',
      'rel_conferencia'
    ]
  );

  const key = generatePdvApiKeyString(() => 'abcdef0123456789');
  assert.equal(key, 'xpt_cash_live_abcdef0123456789');

  const cfg = parsePdvApiConfigFromRules([
    {
      rule_type: 'engine_setting',
      pattern: PDV_API_CONFIG_RULE_PATTERN,
      target_value: JSON.stringify({ enabled: true, key, createdAt: '2026-12-09T10:00:00Z' }),
      is_active: true
    }
  ]);
  assert.equal(cfg.enabled, true);
  assert.equal(cfg.key, key);
  assert.equal(normalizePdvApiConfig(null).enabled, false);
});

test('decodeIngestedFilePayload sanitiza nome contra path traversal, decodifica Data URI base64 e texto puro', () => {
  const txt = decodeIngestedFilePayload({
    fileName: '../../Fechamento_08_12.txt',
    contentText: 'MOVIMENTO FECHADO: 08/12/2026'
  });
  assert.equal(txt.ok, true);
  assert.equal(txt.fileName, 'Fechamento_08_12.txt');
  assert.equal(txt.textContent, 'MOVIMENTO FECHADO: 08/12/2026');
  assert.ok(txt.bytes instanceof Uint8Array);

  const sampleB64 = Buffer.from('HELLO_XLSX', 'utf8').toString('base64');
  const b64 = decodeIngestedFilePayload({
    fileName: 'Relatorio.xlsx',
    contentBase64: `data:application/vnd.openxmlformats-officedocument.spreadsheetml.sheet;charset=utf-8;base64,${sampleB64}`
  });
  assert.equal(b64.ok, true);
  assert.equal(Buffer.from(b64.bytes).toString('utf8'), 'HELLO_XLSX');

  const invalidB64 = decodeIngestedFilePayload({
    fileName: 'Corrupt.xlsx',
    contentBase64: 'not!@#base64==='
  });
  assert.equal(invalidB64.ok, false);

  const empty = decodeIngestedFilePayload({ fileName: 'vazio.xlsx' });
  assert.equal(empty.ok, false);
});

test('isValidCalendarIsoDate rejeita datas impossíveis como 2026-02-31', () => {
  assert.equal(isValidCalendarIsoDate('2026-12-08'), true);
  assert.equal(isValidCalendarIsoDate('2024-02-29'), true);
  assert.equal(isValidCalendarIsoDate('2026-02-29'), false);
  assert.equal(isValidCalendarIsoDate('2026-02-31'), false);
  assert.equal(isValidCalendarIsoDate('2026-13-01'), false);
  assert.equal(normalizeFlexibleApiDate('09/12/2026'), '2026-12-09');
  assert.equal(normalizeFlexibleApiDate('2026-12-09'), '2026-12-09');
  assert.equal(normalizeFlexibleApiDate('31/02/2026'), '');
});

test('resolveBatchReferenceDate prioriza data explícita e fallback majoritário nos arquivos válidos', () => {
  const parsed = [
    { status: 'ok', periodStart: '2026-12-07' },
    { status: 'ok', periodStart: '2026-12-08' },
    { status: 'ok', periodStart: '2026-12-08' },
    { status: 'error', periodStart: '2026-12-01' }
  ];
  assert.equal(resolveBatchReferenceDate(parsed), '2026-12-08');
  assert.equal(resolveBatchReferenceDate(parsed, '2026-12-09'), '2026-12-09');
});

test('mergePdvApiParsedFiles substitui apenas relatórios PDV atualizados e preserva OFX/maquininhas manuais', () => {
  const existing = [
    { fileName: 'vendas_man.xlsx', fileType: 'pdv_vendas', status: 'ok', rowCount: 10 },
    { fileName: 'Extrato_C6.ofx', fileType: 'extrato_ofx', status: 'ok', rowCount: 25 },
    { fileName: 'C6Pay.xlsx', fileType: 'adquirente_c6pay', status: 'ok', rowCount: 15 }
  ];
  const incoming = [
    { fileName: 'vendas_api.xlsx', fileType: 'pdv_vendas', status: 'ok', rowCount: 40 },
    { fileName: 'itens_api.xlsx', fileType: 'pdv_itens_vendidos', status: 'ok', rowCount: 80 }
  ];

  const merged = mergePdvApiParsedFiles(existing, incoming);
  assert.equal(merged.replacedCount, 1);
  assert.equal(merged.addedCount, 1);
  assert.equal(merged.preservedBankCount, 2);
  assert.equal(merged.mergedFiles.length, 4);
  assert.ok(merged.mergedFiles.some((f) => f.fileType === 'extrato_ofx'));
  assert.ok(merged.mergedFiles.some((f) => f.fileType === 'adquirente_c6pay'));
  assert.equal(
    merged.mergedFiles.find((f) => f.fileType === 'pdv_vendas')?.rowCount,
    40
  );
});

test('resolvePdvApiTargetSessionAction mescla em rascunho aberto e cria rascunho paralelo quando só há caixa fechado', () => {
  const openRes = resolvePdvApiTargetSessionAction({
    referenceDate: '2026-12-08',
    shiftLabel: 'Diário',
    existingSessions: [
      { id: 'sess-closed', reference_date: '2026-12-08', shift_label: 'Diário', status: 'balanced', closed_at: '2026-12-08T23:00:00Z' },
      { id: 'sess-draft', reference_date: '2026-12-08', shift_label: 'Diário', status: 'draft', closed_at: null }
    ]
  });
  assert.equal(openRes.action, 'merge_draft');
  assert.equal(openRes.targetDraftSession?.id, 'sess-draft');

  const closedOnlyRes = resolvePdvApiTargetSessionAction({
    referenceDate: '2026-12-08',
    shiftLabel: 'Diário',
    existingSessions: [
      { id: 'sess-closed', reference_date: '2026-12-08', shift_label: 'Diário', status: 'balanced', closed_at: '2026-12-08T23:00:00Z' }
    ]
  });
  assert.equal(closedOnlyRes.action, 'create_alongside_closed');
  assert.equal(closedOnlyRes.targetDraftSession, null);

  const freshRes = resolvePdvApiTargetSessionAction({
    referenceDate: '2026-12-09',
    shiftLabel: 'Diário',
    existingSessions: [
      { id: 'sess-other', reference_date: '2026-12-08', shift_label: 'Diário', status: 'draft', closed_at: null }
    ]
  });
  assert.equal(freshRes.action, 'create_fresh');
  assert.equal(freshRes.targetDraftSession, null);

  // Não pode misturar turno "Manhã" (já fechado) dentro de rascunho "Noite" aberto
  const crossShiftRes = resolvePdvApiTargetSessionAction({
    referenceDate: '2026-12-08',
    shiftLabel: 'Manhã',
    existingSessions: [
      { id: 'sess-manha-closed', reference_date: '2026-12-08', shift_label: 'Manhã', status: 'balanced', closed_at: '2026-12-08T14:00:00Z' },
      { id: 'sess-noite-draft', reference_date: '2026-12-08', shift_label: 'Noite', status: 'draft', closed_at: null }
    ]
  });
  assert.equal(crossShiftRes.action, 'create_alongside_closed');
  assert.equal(crossShiftRes.targetDraftSession, null);

  // Rascunho salvo pelo navegador antes da API (status='surplus'/'shortage', mas closed_at=null) DEVE ser mesclado!
  const browserSavedOpenRes = resolvePdvApiTargetSessionAction({
    referenceDate: '2026-12-08',
    shiftLabel: 'Diário',
    existingSessions: [
      { id: 'sess-browser-open', reference_date: '2026-12-08', shift_label: 'Diário', status: 'surplus', closed_at: null }
    ]
  });
  assert.equal(browserSavedOpenRes.action, 'merge_draft');
  assert.equal(browserSavedOpenRes.targetDraftSession?.id, 'sess-browser-open');
});

test('buildSessionPersistencePayload preserva reconciled_summary.pdvApiSource durante auto-save do frontend', () => {
  const { sessionPayload } = buildSessionPersistencePayload({
    tenantId: 'tenant-1',
    userEmail: 'op@loja.com',
    parsedFiles: [],
    result: { referenceDate: '2026-12-08', status: 'draft' },
    pdvApiSource: { cnpj: '39768487000192', batchId: 'pdv_123', filesCountFromApi: 7 }
  });
  assert.deepEqual(sessionPayload.reconciled_summary.pdvApiSource, {
    cnpj: '39768487000192',
    batchId: 'pdv_123',
    filesCountFromApi: 7
  });
});
