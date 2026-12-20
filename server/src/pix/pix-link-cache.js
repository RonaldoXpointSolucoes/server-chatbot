/**
 * Pure zero-dependency LRU in-memory cache for `/pix/:shortCode` charges (up to 2,000 recent links).
 * Shared between `pix-link-service.js` and `flow-runtime/url-helper.js` so WhatsApp link previews
 * and public checkout lookups stay ultra-fast (<0.1ms) and work even before DB migrations run.
 */

const MAX_PIX_LINK_CACHE_ENTRIES = 2000;
const pixLinkCache = new Map();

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

export function markCachedPixPaymentLinksPaid({ shortCode, conversationId, orderId, orderNumber } = {}) {
  const cleanCode = String(shortCode || '').trim();
  const cleanConv = String(conversationId || '').trim();
  const cleanOrderId = String(orderId || '').replace(/[{}#\s]/g, '').trim().toUpperCase();
  const cleanOrderNumber = String(orderNumber || '').replace(/^#/, '').trim();

  let updatedCount = 0;
  for (const [code, entry] of pixLinkCache.entries()) {
    let matched = false;
    if (cleanCode && code === cleanCode) {
      matched = true;
    } else {
      const entryConv = String(entry.conversationId || '').trim();
      const entryOrderId = String(entry.orderId || '').replace(/[{}#\s]/g, '').trim().toUpperCase();
      const entryOrderNum = String(entry.orderNumber || '').replace(/^#/, '').trim();

      if (cleanOrderId && entryOrderId && cleanOrderId === entryOrderId) {
        matched = !cleanConv || !entryConv || cleanConv === entryConv;
      } else if (cleanConv && entryConv && cleanConv === entryConv) {
        if (cleanOrderNumber && entryOrderNum) {
          matched = cleanOrderNumber === entryOrderNum;
        } else if (!cleanOrderId && !cleanOrderNumber) {
          matched = true;
        }
      }
    }

    if (matched && entry.status !== 'PAID') {
      pixLinkCache.set(code, { ...entry, status: 'PAID' });
      updatedCount++;
    }
  }

  return updatedCount;
}

export function clearPixPaymentLinkCache() {
  pixLinkCache.clear();
}

export function getPixPaymentLinkCacheSize() {
  return pixLinkCache.size;
}
