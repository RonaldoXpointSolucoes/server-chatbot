import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CASH_HEADER_MENU_ITEM_KEYS,
  CASH_HEADER_MENU_SECTIONS,
  computeHeaderMenuBadgeState,
  resolveCashHeaderMenuItemStates,
  resolvePopoverHorizontalAlign
} from './cashHeaderMenuHelper.mjs';

test('CASH_HEADER_MENU_SECTIONS agrupa exatamente os 11 itens solicitados em 3 seções sem duplicidades', () => {
  assert.equal(CASH_HEADER_MENU_SECTIONS.length, 3);
  const allKeys = CASH_HEADER_MENU_SECTIONS.flatMap((section) => section.items.map((item) => item.key));
  assert.equal(allKeys.length, 11);
  assert.equal(new Set(allKeys).size, 11);
  assert.deepEqual(
    [...allKeys].sort(),
    [
      'agenda',
      'api_pdv',
      'bank_settlements',
      'c6_rel',
      'delete_session',
      'erp_management',
      'new_conference',
      'pdf',
      'recalculate',
      'training',
      'whatsapp'
    ]
  );
  assert.deepEqual(CASH_HEADER_MENU_ITEM_KEYS, allKeys);
});

test('computeHeaderMenuBadgeState retorna estado neutro quando agenda está zerada e nada em execução', () => {
  const state = computeHeaderMenuBadgeState({
    agendaOpenCount: 0,
    agendaUrgency: 'clear',
    activeViewMode: 'dashboard',
    isBusy: false
  });

  assert.equal(state.openCount, 0);
  assert.equal(state.urgency, 'clear');
  assert.equal(state.hasOpenAgenda, false);
  assert.equal(state.hasUrgentAgenda, false);
  assert.equal(state.isBusy, false);
  assert.equal(state.isSettlementsActive, false);
  assert.equal(state.isErpActive, false);
  assert.equal(state.showBadge, false);
  assert.equal(state.badgeLabel, null);
  assert.equal(state.pulse, false);
  assert.equal(state.tone, 'idle');
});

test('computeHeaderMenuBadgeState destaca alerta urgente quando agendaUrgency === urgent e openCount > 0', () => {
  const state = computeHeaderMenuBadgeState({
    agendaOpenCount: 3,
    agendaUrgency: 'urgent',
    activeViewMode: 'workspace',
    isBusy: false
  });

  assert.equal(state.openCount, 3);
  assert.equal(state.urgency, 'urgent');
  assert.equal(state.hasOpenAgenda, true);
  assert.equal(state.hasUrgentAgenda, true);
  assert.equal(state.showBadge, true);
  assert.equal(state.badgeLabel, '3');
  assert.equal(state.pulse, true);
  assert.equal(state.tone, 'urgent');
});

test('computeHeaderMenuBadgeState destaca pendência ativa não-urgente e limita rótulo em 99+', () => {
  const state = computeHeaderMenuBadgeState({
    agendaOpenCount: 120,
    agendaUrgency: 'active',
    activeViewMode: 'workspace',
    isBusy: false
  });

  assert.equal(state.openCount, 120);
  assert.equal(state.hasOpenAgenda, true);
  assert.equal(state.hasUrgentAgenda, false);
  assert.equal(state.showBadge, true);
  assert.equal(state.badgeLabel, '99+');
  assert.equal(state.pulse, false);
  assert.equal(state.tone, 'active');
});

test('computeHeaderMenuBadgeState sinaliza isBusy e activeViewMode === settlements corretamente', () => {
  const busyState = computeHeaderMenuBadgeState({
    agendaOpenCount: 2,
    agendaUrgency: 'urgent',
    activeViewMode: 'workspace',
    isBusy: true
  });
  assert.equal(busyState.isBusy, true);
  assert.equal(busyState.showSpinner, true);
  assert.equal(busyState.hasUrgentAgenda, true);
  assert.equal(busyState.pulse, false);
  assert.equal(busyState.tone, 'urgent');

  const settlementsState = computeHeaderMenuBadgeState({
    agendaOpenCount: 0,
    agendaUrgency: 'clear',
    activeViewMode: 'settlements',
    isBusy: false
  });
  assert.equal(settlementsState.isSettlementsActive, true);
  assert.equal(settlementsState.isErpActive, false);
  assert.equal(settlementsState.showBadge, false);
  assert.equal(settlementsState.tone, 'settlements');

  const erpState = computeHeaderMenuBadgeState({
    agendaOpenCount: 0,
    agendaUrgency: 'clear',
    activeViewMode: 'erp',
    isBusy: false
  });
  assert.equal(erpState.isErpActive, true);
  assert.equal(erpState.isSettlementsActive, false);
  assert.equal(erpState.showBadge, false);
  assert.equal(erpState.tone, 'erp');
});

test('resolveCashHeaderMenuItemStates mantém 7 itens globais ativos fora do workspace e bloqueia ações de caixa carregado', () => {
  const states = resolveCashHeaderMenuItemStates({
    viewMode: 'dashboard',
    hasReconciliationResult: true,
    hasSavedSession: true,
    isSaving: false,
    isActionLocked: false,
    isSyncingC6: false,
    isRecalculating: false,
    isSendingWhatsapp: false,
    isExportingPdf: false,
    isDeletingSession: false,
    pdvApiEnabled: true,
    c6ReadyForOneClick: true
  });

  for (const key of ['api_pdv', 'c6_rel', 'training', 'agenda', 'bank_settlements', 'erp_management', 'new_conference']) {
    assert.equal(states[key].disabled, false, `${key} deve ficar habilitado no dashboard`);
  }
  assert.equal(states.api_pdv.active, true);
  assert.equal(states.c6_rel.ready, true);
  assert.equal(states.bank_settlements.active, false);
  assert.equal(states.erp_management.active, false);

  for (const key of ['recalculate', 'whatsapp', 'pdf']) {
    assert.equal(states[key].disabled, true, `${key} deve ficar desabilitado no dashboard`);
    assert.equal(states[key].disabledReason, 'Abra ou carregue um caixa para usar');
  }

  assert.equal(states.delete_session.disabled, true);
  assert.ok(states.delete_session.disabledReason && states.delete_session.disabledReason.length > 0);
});

test('resolveCashHeaderMenuItemStates bloqueia ações de caixa quando workspace ainda não possui resultado', () => {
  const states = resolveCashHeaderMenuItemStates({
    viewMode: 'workspace',
    hasReconciliationResult: false,
    hasSavedSession: false
  });

  for (const key of ['api_pdv', 'c6_rel', 'training', 'agenda', 'bank_settlements', 'erp_management', 'new_conference']) {
    assert.equal(states[key].disabled, false);
  }
  for (const key of ['recalculate', 'whatsapp', 'pdf']) {
    assert.equal(states[key].disabled, true);
    assert.equal(states[key].disabledReason, 'Abra ou carregue um caixa para usar');
  }
  assert.equal(states.delete_session.disabled, true);
  assert.ok(states.delete_session.disabledReason);
});

test('resolveCashHeaderMenuItemStates habilita ações de caixa em workspace com resultado e bloqueia delete_session sem sessão salva', () => {
  const unsavedStates = resolveCashHeaderMenuItemStates({
    viewMode: 'workspace',
    hasReconciliationResult: true,
    hasSavedSession: false
  });

  assert.equal(unsavedStates.recalculate.disabled, false);
  assert.equal(unsavedStates.whatsapp.disabled, false);
  assert.equal(unsavedStates.pdf.disabled, false);
  assert.equal(unsavedStates.delete_session.disabled, true);
  assert.ok(unsavedStates.delete_session.disabledReason?.toLowerCase().includes('salv'));

  const savedStates = resolveCashHeaderMenuItemStates({
    viewMode: 'workspace',
    hasReconciliationResult: true,
    hasSavedSession: true
  });
  assert.equal(savedStates.delete_session.disabled, false);
  assert.equal(savedStates.delete_session.disabledReason, null);
});

test('resolveCashHeaderMenuItemStates respeita flags de execução e trava apenas o que está ocupado', () => {
  const syncingC6States = resolveCashHeaderMenuItemStates({
    viewMode: 'workspace',
    hasReconciliationResult: true,
    hasSavedSession: true,
    isSyncingC6: true
  });
  assert.equal(syncingC6States.c6_rel.disabled, true);
  assert.equal(syncingC6States.c6_rel.busy, true);
  assert.equal(syncingC6States.c6_rel.settingsDisabled, false);
  assert.equal(syncingC6States.api_pdv.disabled, false);
  assert.equal(syncingC6States.recalculate.disabled, false);

  const lockedStates = resolveCashHeaderMenuItemStates({
    viewMode: 'workspace',
    hasReconciliationResult: true,
    hasSavedSession: true,
    isSaving: true,
    isActionLocked: true,
    isRecalculating: true,
    isSendingWhatsapp: true,
    isExportingPdf: true,
    isDeletingSession: true
  });
  assert.equal(lockedStates.recalculate.disabled, true);
  assert.equal(lockedStates.recalculate.busy, true);
  assert.equal(lockedStates.whatsapp.disabled, true);
  assert.equal(lockedStates.whatsapp.busy, true);
  assert.equal(lockedStates.pdf.disabled, true);
  assert.equal(lockedStates.pdf.busy, true);
  assert.equal(lockedStates.delete_session.disabled, true);
  assert.equal(lockedStates.delete_session.busy, true);
  assert.equal(lockedStates.new_conference.disabled, false);
  assert.equal(lockedStates.agenda.disabled, false);
  assert.equal(lockedStates.training.disabled, false);
});

test('resolveCashHeaderMenuItemStates marca bank_settlements como ativo quando viewMode === settlements', () => {
  const states = resolveCashHeaderMenuItemStates({
    viewMode: 'settlements',
    hasReconciliationResult: false,
    hasSavedSession: false
  });
  assert.equal(states.bank_settlements.disabled, false);
  assert.equal(states.bank_settlements.active, true);
  assert.equal(states.recalculate.disabled, true);
  assert.equal(states.recalculate.disabledReason, 'Abra ou carregue um caixa para usar');
});

test('resolveCashHeaderMenuItemStates marca erp_management como ativo quando viewMode === erp', () => {
  const states = resolveCashHeaderMenuItemStates({
    viewMode: 'erp',
    hasReconciliationResult: false,
    hasSavedSession: false
  });
  assert.equal(states.erp_management.disabled, false);
  assert.equal(states.erp_management.active, true);
  assert.equal(states.erp_management.statusLabel, 'Ativo na tela');
  assert.equal(states.bank_settlements.active, false);
  assert.equal(states.recalculate.disabled, true);
  assert.equal(states.recalculate.disabledReason, 'Abra ou carregue um caixa para usar');
});

test('resolvePopoverHorizontalAlign escolhe right quando há espaço à esquerda do trigger e left quando trigger está próximo da margem esquerda', () => {
  assert.equal(
    resolvePopoverHorizontalAlign({
      triggerLeft: 480,
      triggerRight: 620,
      viewportWidth: 640
    }),
    'right'
  );

  assert.equal(
    resolvePopoverHorizontalAlign({
      triggerLeft: 24,
      triggerRight: 164,
      viewportWidth: 640
    }),
    'left'
  );

  assert.equal(
    resolvePopoverHorizontalAlign({
      triggerLeft: 60,
      triggerRight: 180,
      viewportWidth: 500
    }),
    'left'
  );
});
