export type CashHeaderMenuItemKey =
  | 'bank_settlements'
  | 'erp_management'
  | 'agenda'
  | 'api_pdv'
  | 'c6_rel'
  | 'recalculate'
  | 'whatsapp'
  | 'pdf'
  | 'new_conference'
  | 'training'
  | 'delete_session';

export interface CashHeaderMenuItemSpec {
  readonly key: CashHeaderMenuItemKey;
  readonly label: string;
  readonly description: string;
  readonly scope: 'global' | 'workspace_result' | 'saved_session';
  readonly tone?: 'danger';
}

export interface CashHeaderMenuSectionSpec {
  readonly id: 'integrations' | 'cash_actions' | 'support_session';
  readonly title: string;
  readonly items: readonly CashHeaderMenuItemSpec[];
}

export declare const CASH_HEADER_MENU_SECTIONS: readonly CashHeaderMenuSectionSpec[];
export declare const CASH_HEADER_MENU_ITEM_KEYS: readonly CashHeaderMenuItemKey[];

export interface HeaderMenuBadgeState {
  openCount: number;
  urgency: 'urgent' | 'active' | 'clear';
  hasOpenAgenda: boolean;
  hasUrgentAgenda: boolean;
  isBusy: boolean;
  showSpinner: boolean;
  isSettlementsActive: boolean;
  isErpActive: boolean;
  showBadge: boolean;
  badgeLabel: string | null;
  pulse: boolean;
  tone: 'urgent' | 'active' | 'busy' | 'settlements' | 'erp' | 'idle';
  ariaLabel: string;
}

export function computeHeaderMenuBadgeState(params?: {
  agendaOpenCount?: number;
  agendaUrgency?: 'urgent' | 'active' | 'clear' | string;
  activeViewMode?: 'dashboard' | 'workspace' | 'settlements' | 'erp' | string;
  isBusy?: boolean;
}): HeaderMenuBadgeState;

export interface CashHeaderMenuItemState {
  disabled: boolean;
  busy: boolean;
  disabledReason: string | null;
  active?: boolean;
  ready?: boolean;
  settingsDisabled?: boolean;
  statusLabel?: string | null;
}

export type CashHeaderMenuItemStatesMap = Record<CashHeaderMenuItemKey, CashHeaderMenuItemState>;

export function resolveCashHeaderMenuItemStates(params?: {
  viewMode?: 'dashboard' | 'workspace' | 'settlements' | 'erp' | string;
  hasReconciliationResult?: boolean;
  hasSavedSession?: boolean;
  isSaving?: boolean;
  isActionLocked?: boolean;
  isSyncingC6?: boolean;
  isRecalculating?: boolean;
  isSendingWhatsapp?: boolean;
  isExportingPdf?: boolean;
  isDeletingSession?: boolean;
  pdvApiEnabled?: boolean;
  c6ReadyForOneClick?: boolean;
}): CashHeaderMenuItemStatesMap;

export function resolvePopoverHorizontalAlign(params?: {
  triggerLeft?: number;
  triggerRight?: number;
  viewportWidth?: number;
  popoverWidth?: number;
  margin?: number;
}): 'right' | 'left';
