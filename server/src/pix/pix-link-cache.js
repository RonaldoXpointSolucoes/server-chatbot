/**
 * Pure zero-dependency LRU in-memory cache for `/pix/:shortCode` charges (up to 2,000 recent links).
 * Shared between `pix-link-service.js` and `flow-runtime/url-helper.js` so WhatsApp link previews
 * and public checkout lookups stay ultra-fast (<0.1ms) and work even before DB migrations run.
 */

const MAX_PIX_LINK_CACHE_ENTRIES = 2000;
const pixLinkCache = new Map();

function normalizeCleanOrderId(rawOrderId) {
  return String(rawOrderId || '').replace(/[{}#\s]/g, '').trim().toUpperCase();
}

function normalizeCleanOrderNumber(rawOrderNumber) {
  return String(rawOrderNumber || '').replace(/^#/, '').trim();
}

export function cachePixPaymentLink(shortCode, record) {
  const key = String(shortCode || '').trim();
  if (!key || !record || typeof record !== 'object') return null;

  if (pixLinkCache.has(key)) {
    pixLinkCache.delete(key);
  } else if (pixLinkCache.size >= MAX_PIX_LINK_CACHE_ENTRIES) {
    const oldestKey = pixLinkCache.keys().next().value;
    if (oldestKey !== undefined) {
      pixLinkCache.delete(oldestKey);
    }
  }

  const copy = { ...record, shortCode: key };
  pixLinkCache.set(key, copy);
  return copy;
}

export function getCachedPixPaymentLink(shortCode) {
  const key = String(shortCode || '').trim();
  if (!key || !pixLinkCache.has(key)) return null;

  const entry = pixLinkCache.get(key);
  pixLinkCache.delete(key);
  pixLinkCache.set(key, entry);
  return { ...entry };
}

export function markCachedPixPaymentLinksStatus({
  shortCode = null,
  conversationId = null,
  orderId = null,
  orderNumber = null,
  status = 'CONVERTED',
  convertedOrderId = null,
  convertedOrderNumber = null,
  followupSentAt = null
} = {}) {
  const cleanCode = String(shortCode || '').trim();
  const cleanConv = String(conversationId || '').trim();
  const cleanOrderId = normalizeCleanOrderId(orderId);
  const cleanOrderNumber = normalizeCleanOrderNumber(orderNumber);
  const targetStatus = String(status || 'CONVERTED').trim().toUpperCase() || 'CONVERTED';

  const cleanConvertedOrderId =
    convertedOrderId !== null && convertedOrderId !== undefined
      ? (String(convertedOrderId).replace(/[{}#\s]/g, '').trim() || null)
      : undefined;
  const cleanConvertedOrderNumber =
    convertedOrderNumber !== null && convertedOrderNumber !== undefined
      ? (normalizeCleanOrderNumber(convertedOrderNumber) || null)
      : undefined;

  let updatedCount = 0;
  const nowIso = new Date().toISOString();

  for (const [code, entry] of pixLinkCache.entries()) {
    let matched = false;
    let broadConversationMatchOnly = false;

    if (cleanCode && code === cleanCode) {
      matched = true;
    } else {
      const entryConv = String(entry.conversationId || '').trim();
      const entryOrderId = normalizeCleanOrderId(entry.orderId);
      const entryOrderNum = normalizeCleanOrderNumber(entry.orderNumber);

      if (cleanOrderId && entryOrderId && cleanOrderId === entryOrderId) {
        matched = !cleanConv || !entryConv || cleanConv === entryConv;
      } else if (cleanConv && entryConv && cleanConv === entryConv) {
        if (cleanOrderNumber && entryOrderNum) {
          matched = cleanOrderNumber === entryOrderNum;
        } else if (!cleanOrderId && !cleanOrderNumber) {
          matched = true;
          broadConversationMatchOnly = true;
        }
      } else if (!cleanConv && cleanOrderNumber && entryOrderNum && cleanOrderNumber === entryOrderNum) {
        matched = true;
      }
    }

    if (!matched) continue;

    const currentStatus = String(entry.status || 'PENDING').trim().toUpperCase();
    // Never downgrade an already PAID link when matching broadly by conversationId alone
    if (broadConversationMatchOnly && currentStatus === 'PAID' && targetStatus !== 'PAID') {
      continue;
    }

    const statusChanged = currentStatus !== targetStatus;
    const metaChanged =
      (cleanConvertedOrderId !== undefined && entry.convertedOrderId !== cleanConvertedOrderId) ||
      (cleanConvertedOrderNumber !== undefined && entry.convertedOrderNumber !== cleanConvertedOrderNumber) ||
      (followupSentAt !== null && followupSentAt !== undefined && entry.followupSentAt !== followupSentAt);

    if (statusChanged || metaChanged) {
      pixLinkCache.set(code, {
        ...entry,
        status: targetStatus,
        updatedAt: nowIso,
        ...(cleanConvertedOrderId !== undefined ? { convertedOrderId: cleanConvertedOrderId } : {}),
        ...(cleanConvertedOrderNumber !== undefined ? { convertedOrderNumber: cleanConvertedOrderNumber } : {}),
        ...(followupSentAt !== null && followupSentAt !== undefined ? { followupSentAt } : {})
      });
      updatedCount++;
    }
  }

  return updatedCount;
}

export function markCachedPixPaymentLinksPaid({ shortCode, conversationId, orderId, orderNumber } = {}) {
  return markCachedPixPaymentLinksStatus({
    shortCode,
    conversationId,
    orderId,
    orderNumber,
    status: 'PAID'
  });
}

export function findCachedPendingPixLinks({
  tenantId = null,
  conversationId = null,
  orderId = null,
  orderNumber = null
} = {}) {
  const cleanTenant = String(tenantId || '').trim();
  const cleanConv = String(conversationId || '').trim();
  const cleanOrderId = normalizeCleanOrderId(orderId);
  const cleanOrderNumber = normalizeCleanOrderNumber(orderNumber);

  if (!cleanConv && !cleanOrderId && !cleanOrderNumber) {
    return [];
  }

  const results = [];
  for (const entry of pixLinkCache.values()) {
    if (!entry || typeof entry !== 'object') continue;
    const entryStatus = String(entry.status || 'PENDING').trim().toUpperCase();
    if (entryStatus !== 'PENDING') continue;

    if (cleanTenant && entry.tenantId && String(entry.tenantId).trim() !== cleanTenant) {
      continue;
    }

    const entryConv = String(entry.conversationId || '').trim();
    const entryOrderId = normalizeCleanOrderId(entry.orderId);
    const entryOrderNum = normalizeCleanOrderNumber(entry.orderNumber);

    if (cleanConv && entryConv !== cleanConv) continue;
    if (cleanOrderId && entryOrderId !== cleanOrderId) continue;
    if (cleanOrderNumber && entryOrderNum !== cleanOrderNumber) continue;

    results.push({ ...entry });
  }

  results.sort((a, b) => {
    const aMs = a.createdAt ? new Date(a.createdAt).getTime() : 0;
    const bMs = b.createdAt ? new Date(b.createdAt).getTime() : 0;
    return (Number.isFinite(bMs) ? bMs : 0) - (Number.isFinite(aMs) ? aMs : 0);
  });

  return results;
}

export function clearPixPaymentLinkCache() {
  pixLinkCache.clear();
}

export function getPixPaymentLinkCacheSize() {
  return pixLinkCache.size;
}
