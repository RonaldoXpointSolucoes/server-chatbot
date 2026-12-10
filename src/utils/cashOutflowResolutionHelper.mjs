/**
 * Helper puro e compartilhado para identificação única, resolução operacional
 * e diagnóstico de compatibilidade com sobras das saídas da gaveta.
 */

export const OUTFLOW_RESOLUTION_ACTIONS = {
  ignore_operational_error: {
    action: 'ignore_operational_error',
    label: 'Ignorar Saída (Erro Operacional)',
    shortLabel: 'Ignorado • Erro Op.',
    description: 'O lançamento não saiu fisicamente em dinheiro da gaveta (digitado/lançado por engano).',
    badgeClass:
      'border-emerald-500/40 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
  },
  paid_via_bank: {
    action: 'paid_via_bank',
    label: 'Pago via Banco / PIX / Transferência',
    shortLabel: 'Pago via Banco (OFX)',
    description: 'Quitado pela conta bancária ou PIX — não saiu em dinheiro vivo da gaveta.',
    badgeClass:
      'border-cyan-500/40 bg-cyan-500/15 text-cyan-700 dark:text-cyan-300'
  },
  partial_reversal: {
    action: 'partial_reversal',
    label: 'Estorno Parcial na Gaveta',
    shortLabel: 'Estorno Parcial',
    description: 'Apenas parte do valor saiu em dinheiro; devolve a diferença não paga para a gaveta.',
    badgeClass:
      'border-amber-500/40 bg-amber-500/15 text-amber-700 dark:text-amber-300'
  },
  duplicate_entry: {
    action: 'duplicate_entry',
    label: 'Lançamento em Duplicidade',
    shortLabel: 'Duplicado • Ignorado',
    description: 'Saída contabilizada em duplicidade em outro lançamento/fechamento.',
    badgeClass:
      'border-violet-500/40 bg-violet-500/15 text-violet-700 dark:text-violet-300'
  }
};

export function normalizeOutflowKeyLabel(label) {
  return String(label || '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ');
}

/**
 * Chave legada (sem índice) mantida para retrocompatibilidade das notas livres (`outflowNotesByKey`).
 */
export function buildOutflowNoteKey(label, amountCents) {
  return `${String(label || '').trim()}|${Math.abs(Math.round(Number(amountCents || 0)))}`;
}

/**
 * Chave determinística por ocorrência para identificar exatamente cada saída/vale do turno,
 * permitindo resolver itens individualmente mesmo se houver dois lançamentos com mesma descrição e valor.
 */
export function buildOutflowItemKey(label, amountCents, occurrenceIndex = 0) {
  const norm = normalizeOutflowKeyLabel(label);
  const absCents = Math.abs(Math.round(Number(amountCents || 0)));
  const occ = Math.max(0, Math.round(Number(occurrenceIndex || 0)));
  return `${norm}|${absCents}|${occ}`;
}

/**
 * Resolve qual é a chave canônica de um item de saída detalhada.
 */
export function getOutflowItemKey(item = {}) {
  if (item && typeof item.outflowKey === 'string' && item.outflowKey.trim()) {
    return item.outflowKey.trim();
  }
  return buildOutflowItemKey(item?.label, item?.amountCents, item?.occurrenceIndex ?? 0);
}

/**
 * Busca uma resolução operacional salva no mapa `outflowResolutionsByKey` para o item fornecido.
 */
export function findOutflowResolution(resolutionsByKey = {}, item = {}) {
  if (!resolutionsByKey || typeof resolutionsByKey !== 'object') return null;
  const exactKey = getOutflowItemKey(item);
  if (resolutionsByKey[exactKey]) return resolutionsByKey[exactKey];

  if (!item?.outflowKey) {
    const occ0Key = buildOutflowItemKey(item?.label, item?.amountCents, 0);
    if (resolutionsByKey[occ0Key]) return resolutionsByKey[occ0Key];
  }

  return null;
}

/**
 * Retorna metadados visuais e rótulos humanos para uma resolução de saída.
 */
export function getOutflowResolutionMeta(resolution) {
  if (!resolution || !resolution.action) return null;
  const base = OUTFLOW_RESOLUTION_ACTIONS[resolution.action] || OUTFLOW_RESOLUTION_ACTIONS.ignore_operational_error;
  return {
    ...base,
    reversedCents: Math.max(0, Math.round(Number(resolution.reversedCents || 0))),
    originalAmountCents: Math.max(0, Math.round(Number(resolution.originalAmountCents || 0))),
    reason: String(resolution.reason || '').trim(),
    linkedOfxDebitId: resolution.linkedOfxDebitId ? String(resolution.linkedOfxDebitId) : '',
    linkedOfxDescription: resolution.linkedOfxDescription ? String(resolution.linkedOfxDescription) : ''
  };
}

/**
 * Indica se a saída pode ser estornada diretamente no cálculo da gaveta.
 * (`sangria_fechamento` compõe o Real Contado/Retirada Final e não é abatida do Saldo Sistema;
 * ajustes manuais são removidos pelo próprio painel de justificativas.)
 */
export function isResolvableOutflowItem(item = {}) {
  if (!item || typeof item !== 'object') return false;
  if (item.isManualAdjustment) return false;
  if (item.kind === 'sangria_fechamento') return false;
  if (!item.kind && item.isSangria && /\b(CX\.?\s*RET|RETIRADA|FECHAMENTO)\b/i.test(String(item.label || ''))) {
    return false;
  }
  return Math.abs(Math.round(Number(item.amountCents || 0))) > 0;
}

/**
 * Calcula se existe compatibilidade forte entre uma sobra detectada na gaveta (+R$)
 * e uma saída registrada no turno (-R$), ex.: Sobra +R$ 19,98 vs VALE -R$ 20,00 (99.9%).
 */
export function computeOutflowDrawerSurplusMatch(item, cashDrawerDiffCents, existingResolution = null) {
  if (existingResolution) return null;
  if (!isResolvableOutflowItem(item)) return null;
  const surplusCents = Math.round(Number(cashDrawerDiffCents || 0));
  const itemCents = Math.abs(Math.round(Number(item?.amountCents || 0)));
  if (surplusCents < 100 || itemCents < 100) return null;

  const absResidual = Math.abs(surplusCents - itemCents);
  const maxAllowedDiff = Math.max(500, Math.round(Math.max(surplusCents, itemCents) * 0.25));
  if (absResidual > maxAllowedDiff) return null;

  const similarityPct = Number(
    ((1 - absResidual / Math.max(surplusCents, itemCents, 1)) * 100).toFixed(1)
  );
  if (similarityPct < 75) return null;

  return {
    isMatch: true,
    surplusCents,
    itemCents,
    residualAfterCents: surplusCents - itemCents,
    absResidualCents: absResidual,
    similarityPct
  };
}
