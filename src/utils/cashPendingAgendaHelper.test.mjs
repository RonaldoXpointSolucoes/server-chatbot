import test from 'node:test';
import assert from 'node:assert/strict';

import {
  CASH_AGENDA_RULE_PATTERN,
  addDaysToIsoDate,
  createCashAgendaItem,
  deduplicateCashAgendaItems,
  findExistingWaitingAgendaItem,
  upsertWaitingCashAgendaItem,
  rescheduleCashAgendaItem,
  addCashAgendaNote,
  settleCashAgendaItem,
  reopenCashAgendaItem,
  evaluateAgendaNotifications,
  findCrossDayAgendaMatchesForExtras,
  findCrossDayAgendaSuggestions,
  rankExtrasForAgendaSettlement,
  extractMatchedSurplusReceipts,
  buildAgendaSettlementManualResolution,
  buildSettlementAdjustmentFromReceipt,
  mergeCashAgendaLists,
  parseCashAgendaFromRules,
  saveCashAgendaToStorage,
  loadCashAgendaFromStorage
} from './cashPendingAgendaHelper.mjs';

test('create, reschedule, annotate, settle and reopen cross-day CashPendingAgendaItem (R$ 72,00 payment failure)', () => {
  const item = createCashAgendaItem({
    tenantId: 'tenant_bp',
    kind: 'payment_awaiting',
    amountCents: 7200,
    originDate: '2026-11-23',
    dueDate: '2026-11-24',
    title: 'MESA 002 • DEBITO',
    description: 'Falha no pagamento no cartão débito — cliente vai transferir amanhã',
    customerOrSupplier: 'Carlos Mesa 02',
    contactPhone: '11999998888',
    operatorName: 'Julinha Gerente',
    sourceItemId: 'sys_mesa002_7200',
    sourceCategory: 'cartao',
    nowIso: '2026-11-23T13:25:00.000Z'
  });

  assert.equal(item.status, 'waiting');
  assert.equal(item.amountCents, 7200);
  assert.equal(item.originDate, '2026-11-23');
  assert.equal(item.dueDate, '2026-11-24');
  assert.equal(item.history.length, 1);

  const contacted = addCashAgendaNote(item, {
    action: 'contacted',
    text: 'Enviado WhatsApp cobrando PIX de R$ 72,00',
    author: 'Ronaldo',
    nowIso: '2026-11-24T10:00:00.000Z'
  });
  assert.equal(contacted.history.length, 2);

  const rescheduled = rescheduleCashAgendaItem(contacted, {
    newDueDate: '2026-11-27',
    reason: 'Cliente pediu até sexta-feira',
    author: 'Ronaldo',
    nowIso: '2026-11-24T10:05:00.000Z'
  });
  assert.equal(rescheduled.dueDate, '2026-11-27');
  assert.equal(rescheduled.history.length, 3);

  const settled = settleCashAgendaItem(rescheduled, {
    resolvedDate: '2026-11-27',
    resolvedMethod: 'pix',
    resolvedNotes: 'Pago via PIX no Itaú confirmado em 27/11',
    resolvedBankItemId: 'real_ofx_7200',
    author: 'Ronaldo',
    nowIso: '2026-11-27T16:40:00.000Z'
  });
  assert.equal(settled.status, 'resolved');
  assert.equal(settled.resolvedMethod, 'pix');
  assert.equal(settled.resolvedDate, '2026-11-27');
  assert.equal(settled.resolvedBankItemId, 'real_ofx_7200');
  assert.equal(settled.history.length, 4);

  const reopened = reopenCashAgendaItem(settled, {
    newDueDate: '2026-11-28',
    reason: 'Estorno detectado, reaberto para cobrança',
    nowIso: '2026-11-27T18:00:00.000Z'
  });
  assert.equal(reopened.status, 'waiting');
  assert.equal(reopened.resolvedAt, null);
  assert.equal(reopened.dueDate, '2026-11-28');
});

test('evaluateAgendaNotifications tracks overdue, dueToday, upcoming, payment vs missing receipt counts and cross-day bank matches', () => {
  const waiting72 = createCashAgendaItem({
    tenantId: 'tenant_bp',
    kind: 'payment_awaiting',
    amountCents: 7200,
    originDate: '2026-11-23',
    dueDate: '2026-11-24',
    title: 'MESA 002 • DEBITO',
    description: 'Falha pagamento cliente',
    customerOrSupplier: 'Cliente Mesa 02',
    nowIso: '2026-11-23T14:00:00.000Z'
  });

  const missingReceipt5081 = createCashAgendaItem({
    tenantId: 'tenant_bp',
    kind: 'missing_receipt',
    amountCents: 5081,
    originDate: '2026-11-23',
    dueDate: '2026-11-27',
    title: 'Falta na Gaveta — Cupom Pendente',
    description: 'Compra de insumos em dinheiro sem cupom fiscal ainda',
    customerOrSupplier: 'Motoboy / Mercado',
    nowIso: '2026-11-23T22:00:00.000Z'
  });

  const futureItem = createCashAgendaItem({
    tenantId: 'tenant_bp',
    kind: 'payment_awaiting',
    amountCents: 4000,
    originDate: '2026-11-27',
    dueDate: '2026-11-30',
    title: 'DELIVERY 12 • PIX',
    description: 'Agendado segunda-feira',
    customerOrSupplier: 'Maria',
    nowIso: '2026-11-27T11:00:00.000Z'
  });

  const summary = evaluateAgendaNotifications([waiting72, missingReceipt5081, futureItem], '2026-11-27');
  assert.equal(summary.openCount, 3);
  assert.equal(summary.overdueCount, 1);
  assert.equal(summary.dueTodayCount, 1);
  assert.equal(summary.upcomingCount, 1);
  assert.equal(summary.paymentAwaitingCount, 2);
  assert.equal(summary.missingReceiptCount, 1);
  assert.equal(summary.totalWaitingCents, 16281);
  assert.equal(summary.totalOverdueOrTodayCents, 12281);
  assert.equal(summary.urgency, 'urgent');

  // Em outro dia (27/11), sobra no banco PIX R$ 72,00 bate exatamente com a pendência de 23/11
  const extrasToday = [
    { id: 'ofx_27_1', category: 'pix', source: 'ofx', amountCents: 7200, dateStr: '2026-11-27', timeStr: '11:20:00', description: 'PIX RECEBIDO CARLOS' },
    { id: 'ofx_27_2', category: 'pix', source: 'ofx', amountCents: 1990, dateStr: '2026-11-27', timeStr: '14:00:00', description: 'PIX ALEATORIO' }
  ];
  const matches = findCrossDayAgendaMatchesForExtras(extrasToday, [waiting72, missingReceipt5081, futureItem], '2026-11-27');
  assert.equal(matches.length, 1);
  assert.equal(matches[0].realItem.id, 'ofx_27_1');
  assert.equal(matches[0].agendaItem.id, waiting72.id);
  assert.equal(matches[0].similarityPct, 100);

  // Baixa de Cupom Fiscal gera justificativa pronta p/ abater falta da gaveta
  const resolvedReceipt = settleCashAgendaItem(missingReceipt5081, {
    resolvedDate: '2026-11-27',
    resolvedMethod: 'nota_fiscal',
    resolvedReceiptNumber: 'NFC-e 004821',
    resolvedNotes: 'Compra de tomates e gelo',
    author: 'Marcela',
    nowIso: '2026-11-27T12:00:00.000Z'
  });
  const cashAdj = buildSettlementAdjustmentFromReceipt(resolvedReceipt);
  assert.equal(cashAdj.direction, 'outflow');
  assert.equal(cashAdj.amountCents, 5081);
  assert.match(cashAdj.description, /NFC-e 004821/);
});

test('mergeCashAgendaLists, rule serialization and localStorage roundtrip isolate per tenantId', () => {
  const mem = new Map();
  const mockStorage = {
    getItem: (k) => mem.get(k) ?? null,
    setItem: (k, v) => mem.set(k, String(v))
  };

  const a1 = createCashAgendaItem({
    id: 'ag_1',
    tenantId: 't1',
    kind: 'payment_awaiting',
    amountCents: 7200,
    originDate: '2026-11-23',
    dueDate: '2026-11-24',
    title: 'MESA 002',
    nowIso: '2026-11-23T10:00:00.000Z'
  });
  const a1Newer = settleCashAgendaItem(a1, {
    resolvedDate: '2026-11-27',
    resolvedMethod: 'pix',
    nowIso: '2026-11-27T10:00:00.000Z'
  });

  saveCashAgendaToStorage(mockStorage, 't1', [a1Newer]);
  const loadedLocal = loadCashAgendaFromStorage(mockStorage, 't1');
  assert.equal(loadedLocal.length, 1);
  assert.equal(loadedLocal[0].status, 'resolved');

  const rules = [
    {
      tenant_id: 't1',
      rule_type: 'engine_setting',
      pattern: CASH_AGENDA_RULE_PATTERN,
      is_active: true,
      target_value: JSON.stringify([a1])
    }
  ];
  const parsedFromRules = parseCashAgendaFromRules(rules, 't1');
  assert.equal(parsedFromRules.length, 1);
  assert.equal(parsedFromRules[0].status, 'waiting');

  // Merge mantém versão mais recente (updatedAt mais novo)
  const merged = mergeCashAgendaLists(loadedLocal, parsedFromRules);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].status, 'resolved');
  assert.equal(addDaysToIsoDate('2026-11-27', 1), '2026-11-28');
});

test('upsertWaitingCashAgendaItem and deduplicateCashAgendaItems prevent duplicate entries for same PDV item (MESA 002 R$ 72,00)', () => {
  const first = createCashAgendaItem({
    id: 'ag_dup_1',
    tenantId: 'tenant_bp',
    kind: 'payment_awaiting',
    amountCents: 7200,
    originDate: '2026-11-23',
    dueDate: '2026-11-24',
    title: 'MESA 002 • DEBITO',
    sourceItemId: 'sys_mesa002_7200',
    nowIso: '2026-11-27T23:52:00.000Z'
  });

  // Tentativa 2 no mesmo item deve atualizar em vez de duplicar
  const res = upsertWaitingCashAgendaItem([first], {
    tenantId: 'tenant_bp',
    kind: 'payment_awaiting',
    amountCents: 7200,
    originDate: '2026-11-23',
    dueDate: '2026-12-01',
    title: 'MESA 002 • DEBITO',
    customerOrSupplier: 'Professor',
    sourceItemId: 'sys_mesa002_7200',
    nowIso: '2026-11-27T23:54:00.000Z'
  });
  assert.equal(res.created, false);
  assert.equal(res.items.length, 1);
  assert.equal(res.item.dueDate, '2026-12-01');
  assert.equal(res.item.customerOrSupplier, 'Professor');

  // Mesmo se duas entradas duplicadas já existirem (cenário salvo antes da correção), o deduplicador colapsa
  const legacyDup = createCashAgendaItem({
    id: 'ag_dup_2',
    tenantId: 'tenant_bp',
    kind: 'payment_awaiting',
    amountCents: 7200,
    originDate: '2026-11-23',
    dueDate: '2026-12-01',
    title: 'MESA 002 • DEBITO',
    customerOrSupplier: 'Professor',
    sourceItemId: 'sys_mesa002_7200',
    nowIso: '2026-11-27T23:54:00.000Z'
  });
  const collapsed = deduplicateCashAgendaItems([first, legacyDup]);
  assert.equal(collapsed.length, 1);
  assert.equal(collapsed[0].dueDate, '2026-12-01');
  assert.equal(collapsed[0].customerOrSupplier, 'Professor');

  // Busca existente por sourceItemId ou assinatura
  assert.equal(
    findExistingWaitingAgendaItem(collapsed, { tenantId: 'tenant_bp', sourceItemId: 'sys_mesa002_7200' })?.id,
    collapsed[0].id
  );
});

test('findCrossDayAgendaSuggestions matches Professor Ramos on Friday (amount + name + split) and rankExtrasForAgendaSettlement exposes all unmatched bank receipts regardless of auto-suggestion', () => {
  const agenda72 = createCashAgendaItem({
    id: 'ag_ramos_72',
    tenantId: 'tenant_bp',
    kind: 'payment_awaiting',
    amountCents: 7200,
    originDate: '2026-11-23',
    dueDate: '2026-12-01',
    title: 'MESA 002 • DEBITO',
    customerOrSupplier: 'Professor Ramos',
    sourceItemId: 'sys_mesa002_72',
    nowIso: '2026-11-23T13:20:00.000Z'
  });

  // Sexta 27/11 com múltiplas sobras: uma com nome do cliente (mesmo com R$ 2,00 de taxa), outra aleatória
  const extrasFriday = [
    { id: 'real_noise_1', source: 'ofx', category: 'pix', amountCents: 15000, dateStr: '2026-11-27', timeStr: '10:00:00', description: 'PIX JOAO SILVA' },
    { id: 'real_ramos_74', source: 'ofx', category: 'pix', amountCents: 7400, dateStr: '2026-11-27', timeStr: '14:22:10', description: 'PIX RECEBIDO PROFESSOR RAMOS' },
    { id: 'real_card_72', source: 'c6pay', category: 'cartao', amountCents: 7200, dateStr: '2026-11-27', timeStr: '15:10:00', description: 'C6 Pay DEBITO VISA' }
  ];

  const sugs = findCrossDayAgendaSuggestions({
    extraInBank: extrasFriday,
    agendaItems: [agenda72],
    currentReferenceDate: '2026-11-27'
  });
  assert.equal(sugs.length >= 2, true);
  // Prioriza entrada que combina nome + valor próximo ou exato
  assert.equal(sugs.some((s) => s.realItems[0].id === 'real_ramos_74' && s.nameMatched === true), true);
  assert.equal(sugs.some((s) => s.realItems[0].id === 'real_card_72' && s.absDiff === 0), true);

  // Caso sem sugestão automática (ex.: cliente pagou R$ 95,00 comprando algo extra junto): ainda assim rankExtrasForAgendaSettlement lista TODOS
  const noMatchExtras = [
    { id: 'real_big_95', source: 'ofx', category: 'pix', amountCents: 9500, dateStr: '2026-11-27', timeStr: '18:05:00', description: 'PIX FULANO' },
    { id: 'real_other_30', source: 'rede', category: 'cartao', amountCents: 3000, dateStr: '2026-11-27', timeStr: '19:12:00', description: 'Rede CREDITO' }
  ];
  const emptyAuto = findCrossDayAgendaSuggestions({
    extraInBank: noMatchExtras,
    agendaItems: [agenda72],
    currentReferenceDate: '2026-11-27'
  });
  assert.equal(emptyAuto.length, 0);

  const allRanked = rankExtrasForAgendaSettlement(agenda72, noMatchExtras, '');
  assert.equal(allRanked.length, 2);
  assert.equal(allRanked[0].item.id, 'real_big_95'); // R$ 95 está mais perto de R$ 72 que R$ 30

  const filteredBySearch = rankExtrasForAgendaSettlement(agenda72, noMatchExtras, '95,00');
  assert.equal(filteredBySearch.length, 1);
  assert.equal(filteredBySearch[0].item.id, 'real_big_95');

  // Split em 2 recebimentos (R$ 50 + R$ 22)
  const splitExtras = [
    { id: 'sp_1', source: 'ofx', category: 'pix', amountCents: 5000, dateStr: '2026-11-27', timeStr: '11:00:00', description: 'PIX PARTE 1' },
    { id: 'sp_2', source: 'ofx', category: 'pix', amountCents: 2200, dateStr: '2026-11-27', timeStr: '11:02:00', description: 'PIX PARTE 2' }
  ];
  const splitSugs = findCrossDayAgendaSuggestions({
    extraInBank: splitExtras,
    agendaItems: [agenda72],
    currentReferenceDate: '2026-11-27'
  });
  assert.equal(splitSugs.length, 1);
  assert.equal(splitSugs[0].matchType, 'split_cross_day');
  assert.equal(splitSugs[0].realItems.length, 2);

  // Sobra de R$ 72,00 embutida em um recebimento misto na Rede (R$ 108,00 = MESA 009 R$ 36,00 + R$ 72,00 Prof. Ramos)
  const matchedPairMixed = {
    id: 'match_manual_mesa009',
    matchType: 'matched_manual',
    reasonType: 'manual_link',
    systemItems: [
      { id: 'sys_mesa009_36', description: 'MESA 009 • DEBITO', category: 'cartao', amountCents: 3600, dateStr: '2026-11-27', timeStr: '13:37:50', secondsOfDay: 13 * 3600 + 37 * 60 + 50 }
    ],
    realItems: [
      { id: 'real_rede_108', source: 'rede', description: 'Rede DEBITO VISA', category: 'cartao', amountCents: 10800, dateStr: '2026-11-27', timeStr: '13:37:39', secondsOfDay: 13 * 3600 + 37 * 60 + 39, referenceCode: 'NSU108' }
    ],
    amountCents: 3600,
    diffCents: 7200
  };

  const partialSugsFromMatched = findCrossDayAgendaSuggestions({
    extraInBank: [],
    matchedPairs: [matchedPairMixed],
    agendaItems: [agenda72],
    currentReferenceDate: '2026-11-27'
  });
  assert.equal(partialSugsFromMatched.length, 1);
  assert.equal(partialSugsFromMatched[0].matchType, 'partial_cross_day');
  assert.equal(partialSugsFromMatched[0].deductAmountCents, 7200);
  assert.equal(partialSugsFromMatched[0].realItems[0].id, 'real_rede_108');
  assert.equal(partialSugsFromMatched[0].companionSystemItems?.[0]?.id, 'sys_mesa009_36');

  // Mesmo antes do usuário vincular manualmente MESA 009 (36,00) + Rede (108,00), detecta o par no mesmo horário com sobra exata de 72,00
  const partialSugsBeforeLink = findCrossDayAgendaSuggestions({
    extraInBank: matchedPairMixed.realItems,
    missingInBank: matchedPairMixed.systemItems,
    matchedPairs: [],
    agendaItems: [agenda72],
    currentReferenceDate: '2026-11-27'
  });
  assert.equal(partialSugsBeforeLink.length, 1);
  assert.equal(partialSugsBeforeLink[0].matchType, 'partial_cross_day');
  assert.equal(partialSugsBeforeLink[0].deductAmountCents, 7200);

  // Modal de Baixar enxerga sobras embutidas de matchedPairs
  const surplusSources = extractMatchedSurplusReceipts([matchedPairMixed]);
  assert.equal(surplusSources.length, 1);
  assert.equal(surplusSources[0].surplusCents, 7200);

  const rankedWithMatchedSurplus = rankExtrasForAgendaSettlement(agenda72, [], '108', surplusSources);
  assert.equal(rankedWithMatchedSurplus.length, 1);
  assert.equal(rankedWithMatchedSurplus[0].isMatchedSurplus, true);
  assert.equal(rankedWithMatchedSurplus[0].isExact, true);

  // Helper de resolução emite partial_agenda_deduction (preservando os R$ 36,00) em vez de ignore_item (que apagaria 100%)
  const resActionPartial = buildAgendaSettlementManualResolution({
    agendaItem: agenda72,
    settledItem: agenda72,
    selectedRealItems: matchedPairMixed.realItems,
    deductMode: 'partial',
    deductAmountCents: 7200
  });
  assert.equal(resActionPartial.action, 'partial_agenda_deduction');
  assert.equal(resActionPartial.deductAmountCents, 7200);
  assert.deepEqual(resActionPartial.realIds, ['real_rede_108']);
  assert.equal(resActionPartial.agendaItemId, 'ag_ramos_72');

  const resActionFull = buildAgendaSettlementManualResolution({
    agendaItem: agenda72,
    settledItem: agenda72,
    selectedRealItems: [{ id: 'real_exact_72', amountCents: 7200 }],
    deductMode: 'full'
  });
  assert.equal(resActionFull.action, 'ignore_item');
  assert.deepEqual(resActionFull.realIds, ['real_exact_72']);
});
