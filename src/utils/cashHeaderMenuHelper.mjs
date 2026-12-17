export const CASH_HEADER_MENU_SECTIONS = Object.freeze([
  Object.freeze({
    id: 'integrations',
    title: 'Conciliação & Integrações Auto',
    items: Object.freeze([
      Object.freeze({
        key: 'bank_settlements',
        label: 'Recebimentos Banco (OFX)',
        description: 'Auditoria OFX × PDV, lotes D+1 e chargebacks',
        scope: 'global'
      }),
      Object.freeze({
        key: 'erp_management',
        label: 'Compras, Estoque & CMO',
        description: 'NF-e XML, catálogo PDV, CMV semanal e painel DP/CMO',
        scope: 'global'
      }),
      Object.freeze({
        key: 'agenda',
        label: 'Agenda',
        description: 'Pendências cross-dias de clientes e notas fiscais',
        scope: 'global'
      }),
      Object.freeze({
        key: 'api_pdv',
        label: 'API PDV',
        description: 'Integração automática por CNPJ e docs para dev',
        scope: 'global'
      }),
      Object.freeze({
        key: 'c6_rel',
        label: 'C6-Rel',
        description: 'Captura 1-clique OFX/C6 Pay e config mTLS / EDI PayGo',
        scope: 'global'
      })
    ])
  }),
  Object.freeze({
    id: 'cash_actions',
    title: 'Caixa Atual & Exportação',
    items: Object.freeze([
      Object.freeze({
        key: 'recalculate',
        label: 'Recalcular',
        description: 'Reprocessa arquivos já carregados com as regras atuais',
        scope: 'workspace_result'
      }),
      Object.freeze({
        key: 'whatsapp',
        label: 'WhatsApp',
        description: 'Envia o resumo executivo do caixa via FoodNext',
        scope: 'workspace_result'
      }),
      Object.freeze({
        key: 'pdf',
        label: 'PDF',
        description: 'Gera e imprime relatório executivo em folha A4',
        scope: 'workspace_result'
      }),
      Object.freeze({
        key: 'new_conference',
        label: 'Nova Conferência',
        description: 'Inicia uma nova conferência zerada',
        scope: 'global'
      })
    ])
  }),
  Object.freeze({
    id: 'support_session',
    title: 'Suporte & Sessão',
    items: Object.freeze([
      Object.freeze({
        key: 'training',
        label: 'Treinamento',
        description: 'Academia interativa passo a passo',
        scope: 'global'
      }),
      Object.freeze({
        key: 'delete_session',
        label: 'Excluir',
        description: 'Remove este fechamento ou rascunho salvo',
        scope: 'saved_session',
        tone: 'danger'
      })
    ])
  })
]);

export const CASH_HEADER_MENU_ITEM_KEYS = Object.freeze(
  CASH_HEADER_MENU_SECTIONS.flatMap((section) => section.items.map((item) => item.key))
);

/**
 * Normaliza urgência da Agenda para valores reconhecidos.
 * @param {unknown} rawUrgency
 * @param {number} openCount
 * @returns {'urgent' | 'active' | 'clear'}
 */
function normalizeUrgency(rawUrgency, openCount) {
  const clean = String(rawUrgency ?? '').trim().toLowerCase();
  if (clean === 'urgent' && openCount > 0) return 'urgent';
  if (clean === 'active' || openCount > 0) return 'active';
  return 'clear';
}

/**
 * Calcula o estado visual de badges, urgência e spinner no botão trigger do menu suspenso.
 * @param {{
 *   agendaOpenCount?: number;
 *   agendaUrgency?: 'urgent' | 'active' | 'clear' | string;
 *   activeViewMode?: 'dashboard' | 'workspace' | 'settlements' | 'erp' | string;
 *   isBusy?: boolean;
 * }} [params]
 */
export function computeHeaderMenuBadgeState({
  agendaOpenCount,
  agendaUrgency = 'clear',
  activeViewMode = 'dashboard',
  isBusy = false
} = {}) {
  const numericCount = Number(agendaOpenCount);
  const openCount = Number.isFinite(numericCount) && numericCount > 0 ? Math.trunc(numericCount) : 0;
  const hasExplicitZero = agendaOpenCount !== undefined && openCount === 0;
  const rawUrgent = String(agendaUrgency ?? '').trim().toLowerCase() === 'urgent';
  const urgency = rawUrgent && !hasExplicitZero ? 'urgent' : normalizeUrgency(agendaUrgency, openCount);
  const hasUrgentAgenda = urgency === 'urgent';
  const hasOpenAgenda = openCount > 0;
  const isBusyFlag = Boolean(isBusy);
  const isSettlementsActive = activeViewMode === 'settlements';
  const isErpActive = activeViewMode === 'erp';
  const showBadge = hasOpenAgenda;
  const badgeLabel = openCount > 99 ? '99+' : openCount > 0 ? String(openCount) : null;
  const pulse = hasUrgentAgenda && !isBusyFlag;

  let tone = 'idle';
  if (hasUrgentAgenda) {
    tone = 'urgent';
  } else if (isBusyFlag) {
    tone = 'busy';
  } else if (hasOpenAgenda) {
    tone = 'active';
  } else if (isSettlementsActive) {
    tone = 'settlements';
  } else if (isErpActive) {
    tone = 'erp';
  }

  let ariaLabel = 'Menu e ações';
  if (isBusyFlag) {
    ariaLabel = 'Menu e ações (processando ação em segundo plano)';
  } else if (hasUrgentAgenda) {
    ariaLabel = `Menu e ações (${openCount} pendência(s) urgente(s) na Agenda)`;
  } else if (hasOpenAgenda) {
    ariaLabel = `Menu e ações (${openCount} pendência(s) aberta(s) na Agenda)`;
  } else if (isSettlementsActive) {
    ariaLabel = 'Menu e ações (Recebimentos Banco OFX ativo)';
  } else if (isErpActive) {
    ariaLabel = 'Menu e ações (Compras, Estoque & CMO ativo)';
  }

  return {
    openCount,
    urgency,
    hasOpenAgenda,
    hasUrgentAgenda,
    isBusy: isBusyFlag,
    showSpinner: isBusyFlag,
    isSettlementsActive,
    isErpActive,
    showBadge,
    badgeLabel,
    pulse,
    tone,
    ariaLabel
  };
}

/**
 * Resolve disponibilidade, badges de status e motivos de bloqueio de todos os 11 itens do menu.
 * @param {{
 *   viewMode?: 'dashboard' | 'workspace' | 'settlements' | 'erp' | string;
 *   hasReconciliationResult?: boolean;
 *   hasSavedSession?: boolean;
 *   isSaving?: boolean;
 *   isActionLocked?: boolean;
 *   isSyncingC6?: boolean;
 *   isRecalculating?: boolean;
 *   isSendingWhatsapp?: boolean;
 *   isExportingPdf?: boolean;
 *   isDeletingSession?: boolean;
 *   pdvApiEnabled?: boolean;
 *   c6ReadyForOneClick?: boolean;
 * }} [params]
 */
export function resolveCashHeaderMenuItemStates({
  viewMode = 'dashboard',
  hasReconciliationResult = false,
  hasSavedSession = false,
  isSaving = false,
  isActionLocked = false,
  isSyncingC6 = false,
  isRecalculating = false,
  isSendingWhatsapp = false,
  isExportingPdf = false,
  isDeletingSession = false,
  pdvApiEnabled = false,
  c6ReadyForOneClick = false
} = {}) {
  const inWorkspaceWithResult = viewMode === 'workspace' && Boolean(hasReconciliationResult);
  const canDeleteSession = inWorkspaceWithResult && Boolean(hasSavedSession);
  const lockedOrSaving = Boolean(isSaving) || Boolean(isActionLocked);

  const missingWorkspaceReason = 'Abra ou carregue um caixa para usar';

  const resolveWorkspaceAction = (isOwnBusy, ownBusyReason) => {
    if (!inWorkspaceWithResult) {
      return {
        disabled: true,
        busy: false,
        disabledReason: missingWorkspaceReason
      };
    }
    if (isOwnBusy) {
      return {
        disabled: true,
        busy: true,
        disabledReason: ownBusyReason
      };
    }
    if (lockedOrSaving) {
      return {
        disabled: true,
        busy: false,
        disabledReason: 'Aguarde a operação atual terminar'
      };
    }
    return {
      disabled: false,
      busy: false,
      disabledReason: null
    };
  };

  let deleteState;
  if (!inWorkspaceWithResult) {
    deleteState = {
      disabled: true,
      busy: false,
      disabledReason: 'Abra um fechamento salvo para excluir'
    };
  } else if (!canDeleteSession) {
    deleteState = {
      disabled: true,
      busy: false,
      disabledReason: 'Salve a conferência antes de excluir'
    };
  } else if (isDeletingSession) {
    deleteState = {
      disabled: true,
      busy: true,
      disabledReason: 'Excluindo fechamento...'
    };
  } else if (lockedOrSaving) {
    deleteState = {
      disabled: true,
      busy: false,
      disabledReason: 'Aguarde a operação atual terminar'
    };
  } else {
    deleteState = {
      disabled: false,
      busy: false,
      disabledReason: null
    };
  }

  return {
    bank_settlements: {
      disabled: false,
      busy: false,
      active: viewMode === 'settlements',
      statusLabel: viewMode === 'settlements' ? 'Ativo na tela' : null,
      disabledReason: null
    },
    erp_management: {
      disabled: false,
      busy: false,
      active: viewMode === 'erp',
      statusLabel: viewMode === 'erp' ? 'Ativo na tela' : null,
      disabledReason: null
    },
    agenda: {
      disabled: false,
      busy: false,
      disabledReason: null
    },
    api_pdv: {
      disabled: false,
      busy: false,
      active: Boolean(pdvApiEnabled),
      statusLabel: pdvApiEnabled ? 'Ativa' : 'Configurar',
      disabledReason: null
    },
    c6_rel: {
      disabled: Boolean(isSyncingC6),
      busy: Boolean(isSyncingC6),
      ready: Boolean(c6ReadyForOneClick),
      settingsDisabled: false,
      statusLabel: isSyncingC6 ? 'Sincronizando...' : c6ReadyForOneClick ? '1-Clique' : 'Configurar',
      disabledReason: isSyncingC6 ? 'Sincronização C6-Rel em andamento...' : null
    },
    recalculate: resolveWorkspaceAction(Boolean(isRecalculating), 'Recalculando caixa...'),
    whatsapp: resolveWorkspaceAction(Boolean(isSendingWhatsapp), 'Enviando resumo no WhatsApp...'),
    pdf: resolveWorkspaceAction(Boolean(isExportingPdf), 'Gerando PDF executivo...'),
    new_conference: {
      disabled: false,
      busy: false,
      disabledReason: null
    },
    training: {
      disabled: false,
      busy: false,
      disabledReason: null
    },
    delete_session: deleteState
  };
}

/**
 * Resolve horizontal anchor ('right' | 'left') for the desktop/tablet popover
 * so it never overflows the left or right viewport edge when wrapped.
 * @param {{
 *   triggerLeft?: number;
 *   triggerRight?: number;
 *   viewportWidth?: number;
 *   popoverWidth?: number;
 *   margin?: number;
 * }} [params]
 * @returns {'right' | 'left'}
 */
export function resolvePopoverHorizontalAlign({
  triggerLeft = 0,
  triggerRight = 0,
  viewportWidth = 1024,
  popoverWidth = 370,
  margin = 16
} = {}) {
  const requiredSpace = Number(popoverWidth) + Number(margin);
  const spaceWhenRightAligned = Number(triggerRight);
  const spaceWhenLeftAligned = Number(viewportWidth) - Number(triggerLeft);

  if (spaceWhenRightAligned >= requiredSpace) {
    return 'right';
  }
  if (spaceWhenLeftAligned >= requiredSpace) {
    return 'left';
  }
  return spaceWhenLeftAligned > spaceWhenRightAligned ? 'left' : 'right';
}
