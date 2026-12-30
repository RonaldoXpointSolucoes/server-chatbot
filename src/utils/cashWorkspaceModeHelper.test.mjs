import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CASH_WORKSPACE_DISPLAY_MODE_STORAGE_KEY,
  normalizeCashWorkspaceDisplayMode,
  loadCashWorkspaceDisplayMode,
  saveCashWorkspaceDisplayMode,
  shouldUseCompactUploadBar,
  buildCashUrgencySummaryState,
  buildConfirmPendentesSystemPatch,
  buildConfirmCashZeroSangriaPatch
} from './cashWorkspaceModeHelper.mjs';

function createMemoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem(k) {
      return map.has(k) ? map.get(k) : null;
    },
    setItem(k, v) {
      map.set(k, String(v));
    }
  };
}

test('normalizeCashWorkspaceDisplayMode sempre normaliza e adota summary como padrão inicial', () => {
  assert.equal(normalizeCashWorkspaceDisplayMode(undefined), 'summary');
  assert.equal(normalizeCashWorkspaceDisplayMode(null), 'summary');
  assert.equal(normalizeCashWorkspaceDisplayMode(''), 'summary');
  assert.equal(normalizeCashWorkspaceDisplayMode('foo'), 'summary');
  assert.equal(normalizeCashWorkspaceDisplayMode('summary'), 'summary');
  assert.equal(normalizeCashWorkspaceDisplayMode('detailed'), 'detailed');
  assert.equal(normalizeCashWorkspaceDisplayMode(' DETAILED '), 'detailed');
});

test('loadCashWorkspaceDisplayMode e saveCashWorkspaceDisplayMode sempre restauram o último modo salvo', () => {
  const storage = createMemoryStorage();
  assert.equal(loadCashWorkspaceDisplayMode(storage), 'summary');

  const savedDetailed = saveCashWorkspaceDisplayMode(storage, 'detailed');
  assert.equal(savedDetailed, 'detailed');
  assert.equal(storage.getItem(CASH_WORKSPACE_DISPLAY_MODE_STORAGE_KEY), 'detailed');
  assert.equal(loadCashWorkspaceDisplayMode(storage), 'detailed');

  const savedSummary = saveCashWorkspaceDisplayMode(storage, 'summary');
  assert.equal(savedSummary, 'summary');
  assert.equal(loadCashWorkspaceDisplayMode(storage), 'summary');

  assert.equal(loadCashWorkspaceDisplayMode(undefined), 'summary');
  assert.equal(saveCashWorkspaceDisplayMode(undefined, 'detailed'), 'detailed');
});

test('shouldUseCompactUploadBar mantém barra compacta no Modo Resumido mesmo com alertas discretos de data', () => {
  assert.equal(
    shouldUseCompactUploadBar({
      displayMode: 'summary',
      filesCount: 10,
      isChecklistComplete: true,
      pendingActionCount: 0,
      wrongDayAlertCount: 0,
      duplicateAlertCount: 0
    }),
    true
  );

  assert.equal(
    shouldUseCompactUploadBar({
      displayMode: 'detailed',
      filesCount: 10,
      isChecklistComplete: true,
      pendingActionCount: 0,
      wrongDayAlertCount: 0,
      duplicateAlertCount: 0
    }),
    false
  );

  assert.equal(
    shouldUseCompactUploadBar({
      displayMode: 'summary',
      filesCount: 10,
      isChecklistComplete: false,
      pendingActionCount: 0,
      wrongDayAlertCount: 0,
      duplicateAlertCount: 0
    }),
    false
  );

  assert.equal(
    shouldUseCompactUploadBar({
      displayMode: 'summary',
      filesCount: 10,
      isChecklistComplete: true,
      pendingActionCount: 0,
      wrongDayAlertCount: 1,
      duplicateAlertCount: 0
    }),
    true
  );
});

test('buildCashUrgencySummaryState detecta gaveta pendente, suspeitos Não-PDV, sugestões e estado totalmente batido', () => {
  const blockedState = buildCashUrgencySummaryState(
    {
      diffTotalCents: 113508,
      mirrorRows: [
        { key: 'saldo_dinheiro', diffCents: 8 },
        { key: 'cartao', diffCents: 2000 },
        { key: 'pix', diffCents: 111500 },
        { key: 'pendentes', diffCents: 0 }
      ],
      suggestions: [{ id: 'sug-1' }, { id: 'sug-2' }],
      missingInBank: [{ id: 'sys-1' }],
      extraInBank: [{ id: 'real-1' }, { id: 'real-2' }],
      periodDiagnostics: {
        validationWarnings: [
          { code: 'wrong_day_real_file', severity: 'error', title: 'OFX fora do dia' },
          { code: 'info_only', severity: 'info', title: 'Informativo' }
        ]
      }
    },
    {
      status: 'surplus',
      missingSources: {
        missingDrawerInput: true,
        missingPendentesConfirm: false,
        missingAcquirers: false,
        missingOfx: false
      },
      suspectedNonPdvPix: {
        hasSuspects: true,
        suspectCount: 2,
        suspectTotalCents: 113500,
        remainingDigitalDiffAfterExcludeCents: 0,
        items: [{ id: 'real-1' }, { id: 'real-2' }]
      },
      paygoSettlementProof: { status: 'awaiting_business_day' },
      channelCompensation: { hasCompensation: true }
    },
    { crossDaySuggestions: [{ agendaItem: { id: 'ag-1' } }] }
  );

  assert.equal(blockedState.isCleanAndBalanced, false);
  assert.equal(blockedState.criticalWarnings.length, 1);
  assert.equal(blockedState.needsDrawerInput, true);
  assert.equal(blockedState.needsDrawerResolution, true);
  assert.equal(blockedState.nonPdvSuspectCount, 2);
  assert.equal(blockedState.suggestionsCount, 2);
  assert.equal(blockedState.crossDayCount, 1);
  assert.equal(blockedState.unmatchedCount, 3);
  assert.equal(blockedState.paygoNeedsAttention, true);
  assert.equal(blockedState.hasUrgencies, true);

  const balancedState = buildCashUrgencySummaryState(
    {
      diffTotalCents: 0,
      mirrorRows: [
        { key: 'saldo_dinheiro', diffCents: 0 },
        { key: 'cartao', diffCents: 0 },
        { key: 'pix', diffCents: 0 },
        { key: 'pendentes', diffCents: 0 }
      ],
      suggestions: [],
      missingInBank: [],
      extraInBank: [],
      periodDiagnostics: { validationWarnings: [] }
    },
    {
      status: 'balanced',
      missingSources: {
        missingDrawerInput: false,
        missingPendentesConfirm: false,
        missingAcquirers: false,
        missingOfx: false
      },
      paygoSettlementProof: { status: 'matched' },
      channelCompensation: { hasCompensation: false }
    },
    { crossDaySuggestions: [] }
  );

  assert.equal(balancedState.hasUrgencies, false);
  assert.equal(balancedState.isCleanAndBalanced, true);
  assert.equal(balancedState.urgencyCount, 0);
});

test('buildConfirmPendentesSystemPatch e buildConfirmCashZeroSangriaPatch geram patches limpos preservando outros overrides', () => {
  const pendPatch = buildConfirmPendentesSystemPatch(
    { categoryRealOverrides: { outros: 500 } },
    91899
  );
  assert.deepEqual(pendPatch, {
    categoryRealOverrides: { outros: 500, pendentes: 91899 },
    pendentesTouched: true,
    pendentesAutoSynced: false
  });

  const cashPatch = buildConfirmCashZeroSangriaPatch({
    categoryRealOverrides: { outros: 500, saldo_dinheiro: 1200 }
  });
  assert.deepEqual(cashPatch, {
    cashCountedCents: 0,
    cashDrawerZeroConfirmed: true,
    categoryRealOverrides: { outros: 500 }
  });
});

test('buildCashUrgencySummaryState suprime pendências de gaveta quando reconciliationScope === sales_only', () => {
  const salesOnlyBalanced = buildCashUrgencySummaryState(
    {
      reconciliationScope: 'sales_only',
      diffTotalCents: 0,
      mirrorRows: [
        { key: 'saldo_dinheiro', systemCents: 65589, realCents: 0, diffCents: 0, hasRealInput: false, isExcludedFromScope: true },
        { key: 'cartao', systemCents: 3205172, realCents: 3205172, diffCents: 0, hasRealInput: true }
      ],
      suggestions: [],
      missingInBank: [],
      extraInBank: [],
      periodDiagnostics: { validationWarnings: [] }
    },
    {
      status: 'balanced',
      missingSources: { missingDrawerInput: true, missingPendentesConfirm: false, missingAcquirers: false, missingOfx: false },
      paygoSettlementProof: { isApplicable: false, status: 'not_applicable' }
    }
  );

  assert.equal(salesOnlyBalanced.needsDrawerInput, false);
  assert.equal(salesOnlyBalanced.needsDrawerResolution, false);
  assert.equal(salesOnlyBalanced.cashDiffCents, 0);
  assert.equal(salesOnlyBalanced.isCleanAndBalanced, true);
});
