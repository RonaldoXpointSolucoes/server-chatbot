import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computePendingChecklistState,
  markPendingItemOk,
  unmarkPendingItemOk,
  undoLastPendingOk,
  markMultiplePendingItemsOk
} from './cashPendingChecklistHelper.mjs';
import { buildMirrorExpressValidation } from './cashReconciliationServiceHelper.mjs';

test('computePendingChecklistState gerencia fila A Conferir, limpa itens com OK, preserva ordem de undo e detecta item sem cliente no TXT (caso real 12/12 R$ 565,19 vs TXT R$ 454,19)', () => {
  const pendingItems = [
    {
      id: 'sys_deliv_5',
      category: 'pendente',
      amountCents: 11100,
      description: 'DELIVERY 5 • NOTA PENDENTE',
      metadata: { modulo: 'DELIVERY' }
    },
    {
      id: 'sys_mesa_095',
      category: 'pendente',
      amountCents: 10800,
      description: 'MESA 095 • NOTA PENDENTE',
      metadata: { modulo: 'MESA', debtorName: 'DANIELA BURGUERPLUS' }
    },
    {
      id: 'sys_mesa_090',
      category: 'pendente',
      amountCents: 34619,
      description: 'MESA 090 • NOTA PENDENTE',
      metadata: { modulo: 'MESA', debtorName: 'ALMOCO BURGUER PLU' }
    }
  ];

  const pendingDebtors = [
    { debtor: 'DANIELA BURGUERPLUS', amountCents: 10800 },
    { debtor: 'ALMOCO BURGUER PLU', amountCents: 34619 }
  ];

  // Estado inicial: 3 a conferir (R$ 565,19), 1 sem cliente no TXT (DELIVERY 5 R$ 111,00)
  const st0 = computePendingChecklistState({
    pendingItems,
    verifiedPendingIds: [],
    pendingDebtors
  });
  assert.equal(st0.totalCount, 3);
  assert.equal(st0.remainingCount, 3);
  assert.equal(st0.verifiedCount, 0);
  assert.equal(st0.totalCents, 56519);
  assert.equal(st0.remainingCents, 56519);
  assert.equal(st0.unmatchedTxtItems.length, 1);
  assert.equal(st0.unmatchedTxtItems[0].id, 'sys_deliv_5');
  assert.deepEqual(st0.txtMatchedUnverifiedIds, ['sys_mesa_095', 'sys_mesa_090']);
  assert.equal(st0.isFullyVerified, false);

  // Clicou OK em MESA 095 -> ela limpa de toVerifyItems!
  let ids = markPendingItemOk([], 'sys_mesa_095');
  const st1 = computePendingChecklistState({
    pendingItems,
    verifiedPendingIds: ids,
    pendingDebtors
  });
  assert.equal(st1.remainingCount, 2);
  assert.equal(st1.verifiedCount, 1);
  assert.equal(st1.verifiedCents, 10800);
  assert.equal(st1.remainingCents, 45719);
  assert.equal(st1.toVerifyItems.some((x) => x.id === 'sys_mesa_095'), false);

  // Clicou "OK nos que batem c/ TXT" -> sobra apenas DELIVERY 5 na tela!
  ids = markMultiplePendingItemsOk(ids, st1.txtMatchedUnverifiedIds);
  const st2 = computePendingChecklistState({
    pendingItems,
    verifiedPendingIds: ids,
    pendingDebtors
  });
  assert.equal(st2.remainingCount, 1);
  assert.equal(st2.toVerifyItems[0].id, 'sys_deliv_5');
  assert.equal(st2.remainingCents, 11100);

  // Undo desfaz o último OK clicado (sys_mesa_090)
  const afterUndo = undoLastPendingOk(ids);
  assert.deepEqual(afterUndo, ['sys_mesa_095']);

  // Marcar todos como OK -> fila limpa 100% (isFullyVerified = true)
  const allOk = markMultiplePendingItemsOk(afterUndo, ['sys_mesa_090', 'sys_deliv_5']);
  const st3 = computePendingChecklistState({
    pendingItems,
    verifiedPendingIds: allOk,
    pendingDebtors
  });
  assert.equal(st3.remainingCount, 0);
  assert.equal(st3.verifiedCount, 3);
  assert.equal(st3.progressPct, 100);
  assert.equal(st3.isFullyVerified, true);

  // Desmarcar item individual devolve à fila A Conferir
  const unmarked = unmarkPendingItemOk(allOk, 'sys_deliv_5');
  assert.equal(unmarked.includes('sys_deliv_5'), false);
});


test('buildMirrorExpressValidation evolui o selo da linha Pendentes de Igual ao Sistema -> Conferindo X/Y -> ✓ Y/Y Conferidos OK', () => {
  const mockResult = {
    referenceDate: '2026-12-12',
    mirrorRows: [
      {
        key: 'pendentes',
        label: 'Pendentes',
        systemCents: 56519,
        realCents: 56519,
        diffCents: 0,
        hasRealInput: true,
        isAuto: false
      }
    ],
    systemItems: [
      { id: 'sys_1', category: 'pendente', amountCents: 11100, metadata: {} },
      { id: 'sys_2', category: 'pendente', amountCents: 10800, metadata: { debtorName: 'DANIELA' } },
      { id: 'sys_3', category: 'pendente', amountCents: 34619, metadata: { debtorName: 'ALMOCO' } }
    ],
    financialMetrics: {
      pendingDebtors: [
        { debtor: 'DANIELA', amountCents: 10800 },
        { debtor: 'ALMOCO', amountCents: 34619 }
      ]
    },
    periodDiagnostics: {
      integrityChecks: {
        txtDebtorsSumCents: 45419,
        pendentesMatchAcrossReports: false
      }
    }
  };

  const v0 = buildMirrorExpressValidation(mockResult, [], { verifiedPendingIds: [] });
  assert.equal(v0.rowValidations.pendentes.badgeLabel, 'Igual ao Sistema');

  const v1 = buildMirrorExpressValidation(mockResult, [], { verifiedPendingIds: ['sys_2'] });
  assert.equal(v1.rowValidations.pendentes.badgeLabel, 'Conferindo 1/3');
  assert.match(v1.rowValidations.pendentes.hint, /Conferidos 1\/3/);

  const vAll = buildMirrorExpressValidation(mockResult, [], {
    verifiedPendingIds: ['sys_2', 'sys_3', 'sys_1']
  });
  assert.equal(vAll.rowValidations.pendentes.badgeLabel, '✓ 3/3 Conferidos OK');
  const pendCheck = vAll.confidenceChecks.find((c) => c.id === 'pendentes_txt');
  assert.equal(pendCheck.status, 'ok');
  assert.match(pendCheck.detail, /3\/3 conferidos OK/);
});
