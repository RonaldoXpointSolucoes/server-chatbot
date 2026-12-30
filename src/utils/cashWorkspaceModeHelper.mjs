export const CASH_WORKSPACE_DISPLAY_MODE_STORAGE_KEY = 'cash_recon_workspace_display_mode_v1';

/**
 * Normaliza o modo de visualização da Conferência de Caixa ('summary' | 'detailed').
 * Adota 'summary' (Modo Resumido) como padrão inicial para leitura executiva limpa.
 * @param {unknown} value
 * @returns {'summary' | 'detailed'}
 */
export function normalizeCashWorkspaceDisplayMode(value) {
  const normalized = String(value ?? '').trim().toLowerCase();
  return normalized === 'detailed' ? 'detailed' : 'summary';
}

/**
 * Carrega o último modo de visualização salvo pelo usuário no navegador.
 * @param {Pick<Storage, 'getItem'> | null | undefined} storage
 * @returns {'summary' | 'detailed'}
 */
export function loadCashWorkspaceDisplayMode(storage) {
  try {
    if (!storage || typeof storage.getItem !== 'function') return 'summary';
    return normalizeCashWorkspaceDisplayMode(storage.getItem(CASH_WORKSPACE_DISPLAY_MODE_STORAGE_KEY));
  } catch {
    return 'summary';
  }
}

/**
 * Persiste o modo de visualização escolhido para sempre reabrir na última preferência salva.
 * @param {Pick<Storage, 'setItem'> | null | undefined} storage
 * @param {'summary' | 'detailed' | string} mode
 * @returns {'summary' | 'detailed'}
 */
export function saveCashWorkspaceDisplayMode(storage, mode) {
  const normalized = normalizeCashWorkspaceDisplayMode(mode);
  try {
    if (storage && typeof storage.setItem === 'function') {
      storage.setItem(CASH_WORKSPACE_DISPLAY_MODE_STORAGE_KEY, normalized);
    }
  } catch {
    // Silencioso em ambientes restritos de storage
  }
  return normalized;
}

/**
 * Define se a barra de arquivos deve aparecer em formato compacto (1 linha discreta)
 * no Modo Resumido, mantendo-se recolhida mesmo quando há avisos de data ou duplicidade
 * (que ficam visíveis em chips discretos clicáveis).
 * @param {{
 *   displayMode: 'summary' | 'detailed';
 *   filesCount: number;
 *   isChecklistComplete: boolean;
 *   pendingActionCount: number;
 *   wrongDayAlertCount?: number;
 *   duplicateAlertCount?: number;
 * }} params
 * @returns {boolean}
 */
export function shouldUseCompactUploadBar({
  displayMode,
  filesCount,
  isChecklistComplete,
  pendingActionCount = 0
}) {
  if (displayMode !== 'summary') return false;
  if (Number(filesCount || 0) <= 0) return false;
  if (!isChecklistComplete) return false;
  if (Number(pendingActionCount || 0) > 0) return false;
  return true;
}

/**
 * Consolida os sinais estritamente urgentes da conciliação para alimentar
 * o painel executivo do Modo Resumido sem duplicar regras do motor.
 * @param {any} result
 * @param {any} validation
 * @param {{ crossDaySuggestions?: any[] }} [options]
 */
export function buildCashUrgencySummaryState(result = {}, validation = {}, options = {}) {
  const validationWarnings = Array.isArray(result?.periodDiagnostics?.validationWarnings)
    ? result.periodDiagnostics.validationWarnings
    : [];
  const criticalWarnings = validationWarnings.filter(
    (w) =>
      w?.severity === 'error' ||
      w?.code === 'wrong_day_real_file' ||
      w?.code === 'wrong_day_system_file' ||
      w?.code === 'bank_system_surplus_anomaly' ||
      w?.code === 'summary_acquirer_file'
  );

  const mirrorRows = Array.isArray(result?.mirrorRows) ? result.mirrorRows : [];
  const cashRow = mirrorRows.find((r) => r?.key === 'saldo_dinheiro') || null;
  const isSalesOnly =
    result?.reconciliationScope === 'sales_only' || Boolean(cashRow?.isExcludedFromScope);
  const cashDiffCents = isSalesOnly ? 0 : Number(cashRow?.diffCents || 0);
  const diffTotalCents = Number(result?.diffTotalCents || 0);

  const missingSources = validation?.missingSources || {};
  const needsDrawerInput = isSalesOnly ? false : Boolean(missingSources.missingDrawerInput);
  const needsDrawerResolution = isSalesOnly ? false : (needsDrawerInput || Math.abs(cashDiffCents) > 100);
  const needsPendentesConfirm = Boolean(missingSources.missingPendentesConfirm);
  const hasMissingRealSources = Boolean(missingSources.missingAcquirers || missingSources.missingOfx);

  const suspectedNonPdvPix = validation?.suspectedNonPdvPix?.hasSuspects ? validation.suspectedNonPdvPix : null;
  const nonPdvSuspectCount = Number(suspectedNonPdvPix?.suspectCount || 0);

  const suggestions = Array.isArray(result?.suggestions) ? result.suggestions : [];
  const crossDaySuggestions = Array.isArray(options?.crossDaySuggestions) ? options.crossDaySuggestions : [];
  const missingInBank = Array.isArray(result?.missingInBank) ? result.missingInBank : [];
  const extraInBank = Array.isArray(result?.extraInBank) ? result.extraInBank : [];

  const suggestionsCount = suggestions.length;
  const crossDayCount = crossDaySuggestions.length;
  const missingInBankCount = missingInBank.length;
  const extraInBankCount = extraInBank.length;
  const unmatchedCount = missingInBankCount + extraInBankCount;

  const paygoStatus = validation?.paygoSettlementProof?.status;
  const paygoNeedsAttention = paygoStatus === 'mismatch' || paygoStatus === 'awaiting_business_day';

  const urgencyCount =
    (criticalWarnings.length > 0 ? 1 : 0) +
    (hasMissingRealSources ? 1 : 0) +
    (needsDrawerResolution ? 1 : 0) +
    (needsPendentesConfirm ? 1 : 0) +
    (nonPdvSuspectCount > 0 ? 1 : 0) +
    (suggestionsCount + crossDayCount > 0 ? 1 : 0) +
    (unmatchedCount > 0 ? 1 : 0) +
    (paygoNeedsAttention ? 1 : 0);

  const isCleanAndBalanced =
    urgencyCount === 0 &&
    Math.abs(diffTotalCents) <= 100 &&
    validation?.status === 'balanced';

  return {
    criticalWarnings,
    hasMissingRealSources,
    needsDrawerInput,
    needsDrawerResolution,
    cashDiffCents,
    needsPendentesConfirm,
    nonPdvSuspects: suspectedNonPdvPix,
    nonPdvSuspectCount,
    suggestionsCount,
    crossDayCount,
    missingInBankCount,
    extraInBankCount,
    unmatchedCount,
    paygoNeedsAttention,
    hasUrgencies: urgencyCount > 0 || Math.abs(diffTotalCents) > 100,
    urgencyCount,
    isCleanAndBalanced
  };
}

/**
 * Gera o patch de `manualInputs` para confirmar Pendentes (= Sistema) em 1 clique.
 * @param {any} manualInputs
 * @param {number} systemCents
 */
export function buildConfirmPendentesSystemPatch(manualInputs = {}, systemCents = 0) {
  const nextOverrides = { ...(manualInputs?.categoryRealOverrides || {}) };
  nextOverrides.pendentes = Number(systemCents || 0);
  return {
    categoryRealOverrides: nextOverrides,
    pendentesTouched: true,
    pendentesAutoSynced: false
  };
}

/**
 * Gera o patch de `manualInputs` para confirmar gaveta = R$ 0,00 (somente sangria).
 * @param {any} manualInputs
 */
export function buildConfirmCashZeroSangriaPatch(manualInputs = {}) {
  const nextOverrides = { ...(manualInputs?.categoryRealOverrides || {}) };
  if (nextOverrides.saldo_dinheiro !== undefined) {
    delete nextOverrides.saldo_dinheiro;
  }
  return {
    cashCountedCents: 0,
    cashDrawerZeroConfirmed: true,
    categoryRealOverrides: nextOverrides
  };
}
