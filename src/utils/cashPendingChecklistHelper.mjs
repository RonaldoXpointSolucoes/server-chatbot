/**
 * Motor de Checklist Interativo de Notas Pendentes / Fiado ("OK" item a item com limpeza de tela).
 * Mantém a fila "A Conferir", barra de progresso financeira, histórico de Undo na ordem de clique
 * e detecção de lançamentos sem devedor correspondente na fita de Fechamento TXT.
 */

export function hasPendingItemTxtDebtor(item) {
  if (!item || typeof item !== 'object') return false;
  const meta = item.metadata && typeof item.metadata === 'object' ? item.metadata : {};
  if (typeof meta.debtorName === 'string' && meta.debtorName.trim().length > 0) {
    return true;
  }
  if (Array.isArray(meta.debtorCandidates) && meta.debtorCandidates.length > 0) {
    return true;
  }
  return false;
}

export function markPendingItemOk(verifiedIds = [], itemId) {
  const base = Array.isArray(verifiedIds) ? verifiedIds.map((id) => String(id || '').trim()).filter(Boolean) : [];
  const target = String(itemId || '').trim();
  if (!target) return base;
  if (base.includes(target)) return base;
  return [...base, target];
}

export function markMultiplePendingItemsOk(verifiedIds = [], itemIds = []) {
  const base = Array.isArray(verifiedIds) ? verifiedIds.map((id) => String(id || '').trim()).filter(Boolean) : [];
  const seen = new Set(base);
  const next = [...base];
  if (Array.isArray(itemIds)) {
    for (const rawId of itemIds) {
      const id = String(rawId || '').trim();
      if (id && !seen.has(id)) {
        seen.add(id);
        next.push(id);
      }
    }
  }
  return next;
}

export function unmarkPendingItemOk(verifiedIds = [], itemId) {
  const base = Array.isArray(verifiedIds) ? verifiedIds.map((id) => String(id || '').trim()).filter(Boolean) : [];
  const target = String(itemId || '').trim();
  if (!target) return base;
  return base.filter((id) => id !== target);
}

export function undoLastPendingOk(verifiedIds = []) {
  const base = Array.isArray(verifiedIds) ? verifiedIds.map((id) => String(id || '').trim()).filter(Boolean) : [];
  if (base.length === 0) return [];
  return base.slice(0, -1);
}

export function computePendingChecklistState({
  pendingItems = [],
  verifiedPendingIds = [],
  pendingDebtors = []
} = {}) {
  const items = Array.isArray(pendingItems)
    ? pendingItems.filter((it) => it && typeof it === 'object' && it.id)
    : [];

  const validIds = new Set(items.map((it) => String(it.id)));
  const orderedVerifiedIds = [];
  const verifiedIdSet = new Set();

  if (Array.isArray(verifiedPendingIds)) {
    for (const rawId of verifiedPendingIds) {
      const id = String(rawId || '').trim();
      if (id && validIds.has(id) && !verifiedIdSet.has(id)) {
        verifiedIdSet.add(id);
        orderedVerifiedIds.push(id);
      }
    }
  }

  const toVerifyItems = [];
  const verifiedItems = [];
  let totalCents = 0;
  let verifiedCents = 0;
  let remainingCents = 0;

  for (const it of items) {
    const cents = Math.round(Number(it.amountCents || 0));
    totalCents += cents;
    if (verifiedIdSet.has(String(it.id))) {
      verifiedItems.push(it);
      verifiedCents += cents;
    } else {
      toVerifyItems.push(it);
      remainingCents += cents;
    }
  }

  const totalCount = items.length;
  const verifiedCount = verifiedItems.length;
  const remainingCount = toVerifyItems.length;
  const progressPct = totalCount > 0 ? Math.round((verifiedCount / totalCount) * 100) : 0;
  const isFullyVerified = totalCount > 0 && remainingCount === 0;

  const debtors = Array.isArray(pendingDebtors) ? pendingDebtors : [];
  const hasTxtDebtorsReport = debtors.length > 0;
  const txtDebtorsTotalCents = debtors.reduce((acc, d) => acc + Math.round(Number(d?.amountCents || 0)), 0);
  const hasTxtDivergence = hasTxtDebtorsReport && Math.abs(totalCents - txtDebtorsTotalCents) > 5;

  const unmatchedTxtItems = hasTxtDebtorsReport
    ? items.filter((it) => !hasPendingItemTxtDebtor(it))
    : [];
  const unmatchedTxtIdSet = new Set(unmatchedTxtItems.map((it) => String(it.id)));

  const txtMatchedUnverifiedIds = hasTxtDebtorsReport
    ? toVerifyItems.filter((it) => hasPendingItemTxtDebtor(it)).map((it) => String(it.id))
    : [];

  const lastVerifiedId = orderedVerifiedIds.length > 0 ? orderedVerifiedIds[orderedVerifiedIds.length - 1] : null;
  const lastVerifiedItem = lastVerifiedId
    ? items.find((it) => String(it.id) === lastVerifiedId) || null
    : null;

  return {
    totalCount,
    verifiedCount,
    remainingCount,
    totalCents,
    verifiedCents,
    remainingCents,
    progressPct,
    isFullyVerified,
    orderedVerifiedIds,
    verifiedIdSet,
    toVerifyItems,
    verifiedItems,
    hasTxtDebtorsReport,
    txtDebtorsTotalCents,
    hasTxtDivergence,
    unmatchedTxtItems,
    unmatchedTxtIdSet,
    txtMatchedUnverifiedIds,
    lastVerifiedItem
  };
}
