import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_FORMULA_CONFIG,
  mergeCompanyFormulaRules,
  normalizePdvPayment,
  normalizeRede12hRows,
  classifyOfxCredit,
  extractOfxOriginPattern,
  extractOfxRulePattern,
  evaluateNonPdvTransferCandidate
} from './cashFormulaRules.mjs';

test('normalizePdvPayment maps DataDivas payment methods and irregular administradoras consistently', () => {
  const cfg = DEFAULT_FORMULA_CONFIG;
  assert.equal(normalizePdvPayment('CARTÃO', 'PIX C6 BANK', cfg).category, 'pix');
  assert.equal(normalizePdvPayment('CARTÃO', 'PAGO ONLINE PIX', cfg).category, 'pix');
  assert.equal(normalizePdvPayment('CARTÃO', 'PIX', cfg).category, 'pix');

  assert.deepEqual(
    { category: normalizePdvPayment('CARTÃO', 'ANTONIO ALBERTO CREDITO', cfg).category, subType: normalizePdvPayment('CARTÃO', 'ANTONIO ALBERTO CREDITO', cfg).subType },
    { category: 'cartao', subType: 'credito' }
  );
  assert.deepEqual(
    { category: normalizePdvPayment('CARTÃO', '/ CREDITO', cfg).category, subType: normalizePdvPayment('CARTÃO', '/ CREDITO', cfg).subType },
    { category: 'cartao', subType: 'credito' }
  );
  assert.deepEqual(
    { category: normalizePdvPayment('CARTÃO', 'VISA ELECTRON', cfg).category, subType: normalizePdvPayment('CARTÃO', 'VISA ELECTRON', cfg).subType },
    { category: 'cartao', subType: 'debito' }
  );

  assert.equal(normalizePdvPayment('DINHEIRO', 'DINHEIRO', cfg).category, 'dinheiro');
  assert.equal(normalizePdvPayment('NOTA PENDENTE', 'NOTA PENDENTE', cfg).category, 'pendente');
  assert.equal(normalizePdvPayment('CONSUMO INTERNO', 'CONSUMO INTERNO', cfg).category, 'outros');
  assert.equal(normalizePdvPayment('CONSUMO INTERNO', 'CONSUMO INTERNO', cfg).subType, 'consumo_interno');
  assert.equal(normalizePdvPayment('SEM BANDEIRA', 'SEM BANDEIRA', cfg).subType, 'sem_bandeira');
});

test('mergeCompanyFormulaRules applies custom company rules with precedence over defaults', () => {
  const cfg = mergeCompanyFormulaRules([
    { rule_type: 'normalize_admin', pattern: 'VR ALIM', target_value: 'ticket', is_active: true },
    { rule_type: 'ignore_ofx_memo', pattern: 'FORNECEDOR XYZ', target_value: 'credito_nao_pdv', is_active: true },
    { rule_type: 'normalize_admin', pattern: 'INATIVA', target_value: 'outros', is_active: false },
    { rule_type: 'engine_setting', pattern: 'amountToleranceCents', target_value: '5', is_active: true }
  ]);

  assert.equal(normalizePdvPayment('CARTÃO', 'VR ALIM REFEICAO', cfg).category, 'ticket');
  assert.equal(cfg.amountToleranceCents, 5);
  assert.equal(classifyOfxCredit('PIX RECEBIDO FORNECEDOR XYZ', '01a1f443-9631-0ebe-d222-1b4905cf6ace', 15000, cfg), 'credito_nao_pdv');

  // Engine setting não pode sobrescrever arrays de configuração como nonPdvOfxKeywords
  const safeCfg = mergeCompanyFormulaRules([
    { rule_type: 'engine_setting', pattern: 'nonPdvOfxKeywords', target_value: '999', is_active: true },
    { rule_type: 'engine_setting', pattern: 'adminRules', target_value: '1', is_active: true }
  ]);
  assert.ok(Array.isArray(safeCfg.nonPdvOfxKeywords));
  assert.ok(Array.isArray(safeCfg.adminRules));
});

test('classifyOfxCredit recognizes UUID-backed Pix without "Pix" prefix, PAYGO settlements and non-PDV transfers', () => {
  const cfg = DEFAULT_FORMULA_CONFIG;
  assert.equal(classifyOfxCredit('DJALMAOLIVEIR', '01a1f52b-0b71-7f89-ec0a-3a722738f0a3', 9300, cfg), 'pix_cliente');
  assert.equal(classifyOfxCredit('Pix qr code recebido de JOSE LUIZ DA SILVA', '01a1f668-c742-db2b-e8a5-41bf9f6e0b62', 9955, cfg), 'pix_cliente');
  assert.equal(classifyOfxCredit('ANTECIP. - PAYGO ADMINISTR - Elo Crédito', '202611190000290119179', 7142, cfg), 'liquidacao_maquininha');
  assert.equal(classifyOfxCredit('CART. DEBIT - PAYGO ADMINISTR - Maestro ', '202611190000279490031', 92044, cfg), 'liquidacao_maquininha');
  assert.equal(classifyOfxCredit('Pix recebido de LOCASERV MARKETING E SERVICOS LTDA', '01a1f443-9631-0ebe-d222-1b4905cf6ace', 790000, cfg), 'credito_nao_pdv');
});

test('extractOfxOriginPattern e evaluateNonPdvTransferCandidate detectam transferências PJ/grupo como Não-PDV (caso 07/12)', () => {
  assert.equal(extractOfxOriginPattern('Pix recebido de COMPLEXA CONSTRUCOES LTDA'), 'COMPLEXA CONSTRUCOES LTDA');
  assert.equal(extractOfxOriginPattern('Pix recebido de X POINT ST (Confirmado C6 Pay)'), 'X POINT ST');
  assert.equal(extractOfxOriginPattern('Pix qr code recebido de MARIA DA SILVA'), 'MARIA DA SILVA');

  const complexa = evaluateNonPdvTransferCandidate(
    { source: 'ofx', description: 'Pix recebido de COMPLEXA CONSTRUCOES LTDA', amountCents: 85500 },
    { openSystemAmounts: [2000, 3900], avgTicketCents: 5500 }
  );
  assert.equal(complexa.isLikelyTransfer, true);
  assert.equal(complexa.suggestedPattern, 'COMPLEXA CONSTRUCOES LTDA');

  const xpoint = evaluateNonPdvTransferCandidate(
    { source: 'ofx', description: 'Pix recebido de X POINT ST', amountCents: 28000 },
    { openSystemAmounts: [2000, 3900], avgTicketCents: 5500 }
  );
  assert.equal(xpoint.isLikelyTransfer, true);
  assert.equal(xpoint.suggestedPattern, 'X POINT ST');

  const clienteComum = evaluateNonPdvTransferCandidate(
    { source: 'ofx', description: 'Pix recebido de JOAO PEDRO', amountCents: 4200 },
    { openSystemAmounts: [4200], avgTicketCents: 5500 }
  );
  assert.equal(clienteComum.isLikelyTransfer, false);

  // Regra gerada para transferência direta "Pix recebido de X POINT ST" NÃO pode bloquear compra "Pix qr code recebido de X POINT ST"
  const rulePattern = extractOfxRulePattern('Pix recebido de X POINT ST');
  assert.equal(rulePattern, 'PIX RECEBIDO DE X POINT ST');
  const ruleCfg = mergeCompanyFormulaRules([
    { rule_type: 'ignore_ofx_memo', pattern: rulePattern, target_value: 'credito_nao_pdv', is_active: true }
  ]);
  assert.equal(classifyOfxCredit('Pix recebido de X POINT ST', '01a25245-04c3-dc1c-166f-ad0b671d89c9', 28000, ruleCfg), 'credito_nao_pdv');
  assert.equal(classifyOfxCredit('Pix qr code recebido de X POINT ST', '01a2507a-a2ff-9a96-bf6e-6e92d6ae884b', 5950, ruleCfg), 'pix_cliente');
});

test('mergeCompanyFormulaRules suporta horário de abertura/fechamento e janela de madrugada D+1 por estabelecimento', () => {
  assert.equal(DEFAULT_FORMULA_CONFIG.businessOpenHourSec, 8 * 3600);
  assert.equal(DEFAULT_FORMULA_CONFIG.businessCloseHourSec, 23 * 3600 + 59 * 60);

  const customHours = mergeCompanyFormulaRules([
    { rule_type: 'engine_setting', pattern: 'businessOpenHourSec', target_value: String(9 * 3600), is_active: true },
    { rule_type: 'engine_setting', pattern: 'businessCloseHourSec', target_value: String(22 * 3600 + 30 * 60), is_active: true },
    { rule_type: 'engine_setting', pattern: 'midnightRolloverSec', target_value: String(8 * 3600), is_active: true }
  ]);
  assert.equal(customHours.businessOpenHourSec, 9 * 3600);
  assert.equal(customHours.businessCloseHourSec, 22 * 3600 + 30 * 60);
  assert.equal(customHours.midnightRolloverSec, 8 * 3600);
});

test('normalizePdvPayment reconhece TICKET, VOUCHER, VR exato, BEN, VEROCARD, ALELO, SODEXO, PLUXEE e bandeiras CABAL/HIPER/AMEX/DINERS', () => {
  const cfg = DEFAULT_FORMULA_CONFIG;

  for (const [forma, admin] of [
    ['TICKET', 'TICKET'],
    ['VOUCHER', 'VOUCHER'],
    ['CARTÃO', 'VR'],
    ['VR', 'VR'],
    ['BEN', 'BEN VISA VALE'],
    ['VEROCARD', 'VEROCARD'],
    ['ALELO', 'ALELO REFEICAO'],
    ['SODEXO', 'ALIMENTACAO'],
    ['PLUXEE', 'PLUXEE']
  ]) {
    const res = normalizePdvPayment(forma, admin, cfg);
    assert.deepEqual(
      { category: res.category, subType: res.subType },
      { category: 'cartao', subType: 'voucher' },
      `Esperava cartao/voucher para ${forma} | ${admin}`
    );
  }

  for (const [forma, admin] of [
    ['CABAL', 'CABAL CREDITO'],
    ['HIPER', 'HIPERCARD'],
    ['AMEX', 'AMEX'],
    ['DINERS', 'DINERS']
  ]) {
    const res = normalizePdvPayment(forma, admin, cfg);
    assert.deepEqual(
      { category: res.category, subType: res.subType },
      { category: 'cartao', subType: 'credito' },
      `Esperava cartao/credito para ${forma} | ${admin}`
    );
  }
});

test('normalizeRede12hRows converte relógio 12h da Rede (01:xx..04:xx PM -> 13:xx..16:xx) preservando manhã 11:xx, meio-dia 12:xx e arquivos 24h nativos', () => {
  // 1) CSV decrescente da Rede (mais recente no topo: 03:50 PM -> 01:02 PM -> 12:54 PM -> 11:31 AM)
  const sv363956Sample = [
    { rowIndex: 2, dateStr: '2026-12-27', timeStr: '03:50:38', secondsOfDay: 3 * 3600 + 50 * 60 + 38, nsu: '181408410', amountCents: 11000 },
    { rowIndex: 22, dateStr: '2026-12-27', timeStr: '01:02:11', secondsOfDay: 1 * 3600 + 2 * 60 + 11, nsu: '178100000', amountCents: 9108 },
    { rowIndex: 23, dateStr: '2026-12-27', timeStr: '12:54:14', secondsOfDay: 12 * 3600 + 54 * 60 + 14, nsu: '178036140', amountCents: 3533 },
    { rowIndex: 29, dateStr: '2026-12-27', timeStr: '11:31:30', secondsOfDay: 11 * 3600 + 31 * 60 + 30, nsu: '174351770', amountCents: 3999 }
  ];
  const normSv = normalizeRede12hRows(sv363956Sample);
  assert.equal(normSv[0].timeStr, '15:50:38');
  assert.equal(normSv[0].rawTimeStr, '03:50:38');
  assert.equal(normSv[0].rede12hNormalized, true);
  assert.equal(normSv[1].timeStr, '13:02:11');
  assert.equal(normSv[2].timeStr, '12:54:14');
  assert.equal(normSv[3].timeStr, '11:31:30');

  // 2) Maquininha ligada apenas à tarde (ex.: SN713890 02:45:00 e 02:45:30 da Mesa 226) -> 14:45:00 e 14:45:30
  const sn713890Sample = [
    { rowIndex: 19, dateStr: '2026-12-27', timeStr: '02:45:30', secondsOfDay: 2 * 3600 + 45 * 60 + 30, amountCents: 9775 },
    { rowIndex: 20, dateStr: '2026-12-27', timeStr: '02:45:00', secondsOfDay: 2 * 3600 + 45 * 60, amountCents: 15800 }
  ];
  const normSn = normalizeRede12hRows(sn713890Sample);
  assert.equal(normSn[0].timeStr, '14:45:30');
  assert.equal(normSn[1].timeStr, '14:45:00');
  assert.equal(normSn[1].rawTimeStr, '02:45:00');

  // 3) Arquivo já em formato 24h (contém hora >= 13 ou 00) nunca é deslocado
  const native24h = [
    { rowIndex: 1, dateStr: '2026-12-27', timeStr: '02:15:00', secondsOfDay: 2 * 3600 + 15 * 60, amountCents: 4000 },
    { rowIndex: 2, dateStr: '2026-12-27', timeStr: '14:30:00', secondsOfDay: 14 * 3600 + 30 * 60, amountCents: 8000 }
  ];
  const norm24 = normalizeRede12hRows(native24h);
  assert.equal(norm24[0].timeStr, '02:15:00');
  assert.equal(norm24[1].timeStr, '14:30:00');
});
