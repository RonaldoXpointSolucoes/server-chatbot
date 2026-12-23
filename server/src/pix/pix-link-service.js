import crypto from 'node:crypto';
import QRCode from 'qrcode';
import {
  verifyPixEmvCrc16,
  sanitizePixEmvPayload,
  parsePixEmvMetadata,
  normalizeStaticPixKey,
  buildStaticPixBrCode
} from '../automation-worker/pix-payment-helper.js';
import {
  cachePixPaymentLink,
  getCachedPixPaymentLink,
  markCachedPixPaymentLinksPaid,
  markCachedPixPaymentLinksStatus,
  findCachedPendingPixLinks,
  clearPixPaymentLinkCache,
  getPixPaymentLinkCacheSize
} from './pix-link-cache.js';

const BASE62_ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

export {
  getCachedPixPaymentLink,
  markCachedPixPaymentLinksStatus,
  clearPixPaymentLinkCache,
  getPixPaymentLinkCacheSize
};

/**
 * Generates a cryptographically random Base62 `short_code` (`[A-Za-z0-9]`, zero hyphens or underscores)
 * so WhatsApp mobile never splits the URL as a phone number or EVP UUID.
 */
export function generatePixShortCode(length = 10) {
  const safeLen = Math.max(6, Math.min(24, Number(length) || 10));
  let out = '';
  for (let i = 0; i < safeLen; i++) {
    out += BASE62_ALPHABET[crypto.randomInt(0, BASE62_ALPHABET.length)];
  }
  return out;
}

/**
 * Formats a number as deterministic BRL currency with regular ASCII space (e.g. "R$ 136,00").
 */
export function formatBrlCurrency(value) {
  const num = Number(value);
  const safe = Number.isFinite(num) ? Math.max(0, num) : 0;
  const [intPart, decPart] = safe.toFixed(2).split('.');
  const intWithDots = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return `R$ ${intWithDots},${decPart}`;
}

/**
 * Resolves the public frontend base URL for `/pix/:shortCode` links.
 */
export function resolvePixPublicBaseUrl(env = process.env) {
  const explicit = env?.APP_PUBLIC_URL;
  if (explicit && String(explicit).trim()) {
    return String(explicit).trim().replace(/\/+$/, '');
  }
  if (String(env?.APP_ENV || '').toLowerCase() === 'alpha') {
    return 'https://chat-boot-staging.vercel.app';
  }
  return 'https://chat-boot-theta.vercel.app';
}

function normalizeStoreWhatsapp(rawPhone) {
  const digits = String(rawPhone || '').split(':')[0].split('@')[0].replace(/\D/g, '');
  if (!digits) return null;
  if ((digits.length === 10 || digits.length === 11) && !digits.startsWith('55')) {
    return `55${digits}`;
  }
  return digits.length >= 10 ? digits : null;
}

function normalizeOrderNumber(rawOrderNumber) {
  const cleaned = String(rawOrderNumber ?? '').replace(/^#/, '').trim();
  return cleaned || null;
}

function normalizeIsoTimestamp(rawDate, fallbackIso = null) {
  if (!rawDate) return fallbackIso;
  const parsed = new Date(rawDate);
  if (Number.isNaN(parsed.getTime())) return fallbackIso;
  return parsed.toISOString();
}

function cloneOrderPayloadSafe(rawPayload) {
  if (!rawPayload || typeof rawPayload !== 'object') return null;
  try {
    return JSON.parse(JSON.stringify(rawPayload));
  } catch {
    return null;
  }
}

function isMissingColumnError(dbErr) {
  if (!dbErr) return false;
  const code = String(dbErr.code || '').trim().toUpperCase();
  const msg = String(dbErr.message || dbErr.details || '');
  return (
    code === 'PGRST204' ||
    code === '42703' ||
    /column .* does not exist|could not find the .* column|schema cache/i.test(msg)
  );
}

async function resolveDefaultSupabaseClient(explicitClient) {
  if (explicitClient !== undefined) return explicitClient;
  try {
    const mod = await import('../supabase.js');
    return mod.supabase || null;
  } catch {
    return null;
  }
}

async function generateQrDataUrlSafe(emvString) {
  if (!emvString || typeof emvString !== 'string') return null;
  try {
    return await QRCode.toDataURL(emvString, {
      errorCorrectionLevel: 'M',
      margin: 2,
      width: 360
    });
  } catch {
    return null;
  }
}

export function computeEffectivePixStatus(record, nowMs = Date.now()) {
  const rawStatus = String(record?.status || 'PENDING').trim().toUpperCase();
  if (rawStatus === 'PAID') return 'PAID';
  if (
    rawStatus === 'EXPIRED' ||
    rawStatus === 'CONVERTED' ||
    rawStatus === 'SUPERSEDED' ||
    rawStatus === 'CANCELLED'
  ) {
    return 'EXPIRED';
  }

  if (record?.pixMode === 'dynamic' && record?.expiresAt) {
    const expMs = new Date(record.expiresAt).getTime();
    if (Number.isFinite(expMs) && expMs < nowMs) {
      return 'EXPIRED';
    }
  }
  return 'PENDING';
}

/**
 * Formats an internal cache/DB record into the exact public JSON contract shared with `/pix/:code`.
 * Maps `'CONVERTED'`, `'SUPERSEDED'`, `'CANCELLED'` to `status: 'EXPIRED'` so `PixPaymentPage.tsx`
 * safely closes the QR code against late double payment without crashing, while exposing optional
 * `rawStatus` and `convertedOrderNumber` when present.
 */
export async function toPublicPixChargeContract(record) {
  if (!record || typeof record !== 'object') return null;

  const amountNum = Number.isFinite(Number(record.amount))
    ? Number(Number(record.amount).toFixed(2))
    : 0;

  const primaryEmv = record.emvPayload ? String(record.emvPayload) : null;
  const staticEmv = record.staticEmvPayload ? String(record.staticEmvPayload) : null;
  const activeEmv = primaryEmv || staticEmv || null;
  const emvCrcValid = Boolean(activeEmv && verifyPixEmvCrc16(activeEmv));

  let qrDataUrl = record.qrDataUrl || null;
  if (!qrDataUrl && activeEmv) {
    qrDataUrl = await generateQrDataUrlSafe(activeEmv);
  }

  let staticPixKey = record.staticPixKey || null;
  let staticPixKeyRaw = record.staticPixKeyRaw || null;
  let staticPixKeyType = record.staticPixKeyType || null;

  if (staticPixKey && (!staticPixKeyRaw || !staticPixKeyType)) {
    const parsedKey = normalizeStaticPixKey(staticPixKey, staticPixKeyType || '');
    if (parsedKey.valid) {
      staticPixKey = parsedKey.formatted;
      staticPixKeyRaw = parsedKey.rawForCopy;
      staticPixKeyType = parsedKey.keyType;
    } else {
      staticPixKeyRaw = staticPixKeyRaw || staticPixKey;
    }
  }

  const rawStatus = String(record.status || 'PENDING').trim().toUpperCase();
  const effectiveStatus = computeEffectivePixStatus(record);
  const exposeRawStatus =
    rawStatus === 'CONVERTED' ||
    rawStatus === 'SUPERSEDED' ||
    rawStatus === 'CANCELLED';
  const convertedOrderNumber = normalizeOrderNumber(record.convertedOrderNumber);

  return {
    shortCode: String(record.shortCode),
    status: effectiveStatus,
    amount: amountNum,
    amountFormatted: formatBrlCurrency(amountNum),
    orderNumber: normalizeOrderNumber(record.orderNumber),
    storeName: String(record.storeName || 'Loja'),
    storeLogoUrl: record.storeLogoUrl || null,
    storeWhatsapp: record.storeWhatsapp || null,
    beneficiaryName: record.beneficiaryName || null,
    pixMode: record.pixMode === 'static' ? 'static' : 'dynamic',
    emvPayload: primaryEmv,
    emvCrcValid,
    qrDataUrl,
    staticPixKey,
    staticPixKeyRaw,
    staticPixKeyType,
    staticEmvPayload: staticEmv,
    expiresAt: record.expiresAt || null,
    createdAt: record.createdAt || null,
    ...(exposeRawStatus ? { rawStatus } : {}),
    ...(convertedOrderNumber ? { convertedOrderNumber } : {})
  };
}

function hydrateRecordFromDbRow(row) {
  if (!row || typeof row !== 'object') return null;

  let staticPixKey = row.static_pix_key || null;
  let staticPixKeyRaw = null;
  let staticPixKeyType = row.static_pix_key_type || null;

  if (staticPixKey) {
    const parsedKey = normalizeStaticPixKey(staticPixKey, staticPixKeyType || '');
    if (parsedKey.valid) {
      staticPixKey = parsedKey.formatted;
      staticPixKeyRaw = parsedKey.rawForCopy;
      staticPixKeyType = parsedKey.keyType;
    } else {
      staticPixKeyRaw = staticPixKey;
    }
  }

  const amountNum = Number.isFinite(Number(row.amount))
    ? Number(Number(row.amount).toFixed(2))
    : 0;

  return {
    shortCode: row.short_code,
    tenantId: row.tenant_id || null,
    conversationId: row.conversation_id || null,
    orderId: row.order_id || null,
    orderNumber: normalizeOrderNumber(row.order_number),
    amount: amountNum,
    amountFormatted: formatBrlCurrency(amountNum),
    emvPayload: row.emv_payload || null,
    pixMode: row.pix_mode === 'static' ? 'static' : 'dynamic',
    staticPixKey,
    staticPixKeyRaw,
    staticPixKeyType,
    staticEmvPayload: row.static_emv_payload || null,
    beneficiaryName: row.beneficiary_name || null,
    storeName: row.store_name || 'Loja',
    storeLogoUrl: row.store_logo_url || null,
    storeWhatsapp: row.store_whatsapp || null,
    status: row.status || 'PENDING',
    orderPayload: (row.order_payload && typeof row.order_payload === 'object') ? row.order_payload : null,
    followupSentAt: normalizeIsoTimestamp(row.followup_sent_at, null),
    convertedOrderId: row.converted_order_id ? String(row.converted_order_id).trim() : null,
    convertedOrderNumber: normalizeOrderNumber(row.converted_order_number),
    expiresAt: normalizeIsoTimestamp(row.expires_at, null),
    createdAt: normalizeIsoTimestamp(row.created_at, null),
    updatedAt: normalizeIsoTimestamp(row.updated_at, null)
  };
}

/**
 * Creates a Short-Link Pix Checkout entry (`/pix/:shortCode`), caches it in the 2,000-entry LRU Map,
 * persists it asynchronously/resiliently to Supabase `pix_payment_links`, and returns `{ ok, shortCode, publicUrl, charge }`.
 *
 * CRITICAL SECURITY RULE: NEVER reads `companySettings.cnpj` as a Pix key!
 * Only reads explicit `companySettings.chave_pix || companySettings.pix_chave || companySettings.pix_key`.
 */
export async function createPixPaymentLink({
  tenantId = null,
  conversationId = null,
  orderId = null,
  orderNumber = null,
  amount = 0,
  dynamicEmvPayload = null,
  expiresAt = null,
  companyName = '',
  companyLogoUrl = null,
  companySettings = {},
  storeWhatsapp = null,
  orderPayload = null,
  shortCode: explicitShortCode = null,
  env = process.env,
  supabaseClient = undefined
} = {}) {
  const settings = (companySettings && typeof companySettings === 'object') ? companySettings : {};

  // 1. Validate & parse dynamic EMV (if provided by C6/MercadoPago/GastroFood)
  const cleanDynamicEmv = dynamicEmvPayload ? sanitizePixEmvPayload(dynamicEmvPayload) : '';
  const dynamicMeta = cleanDynamicEmv ? parsePixEmvMetadata(cleanDynamicEmv) : null;

  // 2. Resolve exact order amount
  const candidateAmount = Number(amount) > 0 ? Number(amount) : Number(dynamicMeta?.amount || 0);
  const resolvedAmount = Number.isFinite(candidateAmount) && candidateAmount > 0
    ? Number(candidateAmount.toFixed(2))
    : 0;

  // 3. Resolve store identity & WhatsApp return phone
  const resolvedStoreName = String(
    companyName ||
    settings.nome_fantasia ||
    settings.nome_ia ||
    settings.corporateName ||
    'Loja'
  ).trim() || 'Loja';

  const resolvedStoreLogoUrl =
    companyLogoUrl ||
    settings.logo_url ||
    settings.logoUrl ||
    settings.avatar_url ||
    null;

  const resolvedStoreWhatsapp = normalizeStoreWhatsapp(
    storeWhatsapp ||
    settings.whatsapp ||
    settings.telefone_whatsapp ||
    settings.phone ||
    settings.telefone ||
    ''
  );

  // 4. Resolve explicit static Pix key ONLY (NEVER settings.cnpj!)
  const explicitRawPixKey =
    settings.chave_pix ||
    settings.pix_chave ||
    settings.pix_key ||
    '';
  const explicitPixKeyType =
    settings.tipo_chave_pix ||
    settings.pix_key_type ||
    '';

  const parsedStaticKey = explicitRawPixKey
    ? normalizeStaticPixKey(explicitRawPixKey, explicitPixKeyType)
    : { valid: false, key: '', keyType: null, formatted: '', rawForCopy: '' };

  // 5. Resolve beneficiary name (explicit setting -> dynamic EMV Tag 59 -> corporate/store name if static key exists)
  const explicitTitular = String(
    settings.pix_titular ||
    settings.nome_titular_pix ||
    ''
  ).trim();

  const resolvedBeneficiaryName =
    explicitTitular ||
    dynamicMeta?.merchantName ||
    (parsedStaticKey.valid ? String(settings.corporateName || resolvedStoreName).trim() : null) ||
    null;

  const resolvedMerchantCity =
    dynamicMeta?.merchantCity ||
    settings.cidade ||
    settings.city ||
    'SAO PAULO';

  // 6. Generate BCB Static EMV whenever an explicit static Pix key is configured
  const staticEmvPayload = parsedStaticKey.valid
    ? buildStaticPixBrCode({
        pixKey: parsedStaticKey.key,
        keyType: parsedStaticKey.keyType,
        amount: resolvedAmount > 0 ? resolvedAmount : undefined,
        merchantName: resolvedBeneficiaryName || resolvedStoreName,
        merchantCity: resolvedMerchantCity,
        txid: '***'
      })
    : null;

  // 7. Determine mode (dynamic primary vs automatic static fallback when dynamic failed/unconfigured)
  let pixMode = 'dynamic';
  let primaryEmvPayload = null;

  if (cleanDynamicEmv) {
    pixMode = 'dynamic';
    primaryEmvPayload = cleanDynamicEmv;
  } else if (staticEmvPayload) {
    pixMode = 'static';
    primaryEmvPayload = staticEmvPayload;
  } else {
    return {
      ok: false,
      error: 'NO_VALID_PIX_PAYLOAD',
      message: 'Nenhum payload EMV dinâmico válido ou chave_pix explícita disponível para gerar link Pix.'
    };
  }

  let shortCode = explicitShortCode && /^[A-Za-z0-9]{6,24}$/.test(String(explicitShortCode))
    ? String(explicitShortCode)
    : generatePixShortCode(10);

  if (!explicitShortCode) {
    let attempts = 0;
    while (getCachedPixPaymentLink(shortCode) && attempts < 5) {
      shortCode = generatePixShortCode(10);
      attempts++;
    }
  }

  const createdAtIso = new Date().toISOString();
  const defaultExpiryIso = pixMode === 'dynamic'
    ? new Date(Date.now() + 60 * 60 * 1000).toISOString()
    : null;
  const resolvedExpiresAt = normalizeIsoTimestamp(expiresAt, defaultExpiryIso);

  const qrDataUrl = await generateQrDataUrlSafe(primaryEmvPayload || staticEmvPayload);
  const safeOrderPayload = cloneOrderPayloadSafe(orderPayload);

  const internalRecord = {
    shortCode,
    tenantId: tenantId || null,
    conversationId: conversationId || null,
    orderId: orderId ? String(orderId).trim() : null,
    orderNumber: normalizeOrderNumber(orderNumber),
    amount: resolvedAmount,
    amountFormatted: formatBrlCurrency(resolvedAmount),
    emvPayload: primaryEmvPayload,
    pixMode,
    staticPixKey: parsedStaticKey.valid ? parsedStaticKey.formatted : null,
    staticPixKeyRaw: parsedStaticKey.valid ? parsedStaticKey.rawForCopy : null,
    staticPixKeyType: parsedStaticKey.valid ? parsedStaticKey.keyType : null,
    staticEmvPayload: staticEmvPayload || null,
    beneficiaryName: resolvedBeneficiaryName,
    storeName: resolvedStoreName,
    storeLogoUrl: resolvedStoreLogoUrl,
    storeWhatsapp: resolvedStoreWhatsapp,
    qrDataUrl,
    status: 'PENDING',
    orderPayload: safeOrderPayload,
    followupSentAt: null,
    convertedOrderId: null,
    convertedOrderNumber: null,
    expiresAt: resolvedExpiresAt,
    createdAt: createdAtIso,
    updatedAt: createdAtIso
  };

  // Cache immediately in LRU memory so link previews and instant clicks work with zero DB wait
  cachePixPaymentLink(shortCode, internalRecord);

  // Persist resiliently to Supabase `pix_payment_links` (gracefully tolerating pre-migration state)
  const sb = await resolveDefaultSupabaseClient(supabaseClient);
  if (sb && typeof sb.from === 'function') {
    try {
      const baseDbRow = {
        short_code: shortCode,
        tenant_id: internalRecord.tenantId,
        conversation_id: internalRecord.conversationId,
        order_id: internalRecord.orderId,
        order_number: internalRecord.orderNumber,
        amount: internalRecord.amount,
        emv_payload: internalRecord.emvPayload,
        pix_mode: internalRecord.pixMode,
        static_pix_key: internalRecord.staticPixKey,
        static_pix_key_type: internalRecord.staticPixKeyType,
        static_emv_payload: internalRecord.staticEmvPayload,
        beneficiary_name: internalRecord.beneficiaryName,
        store_name: internalRecord.storeName,
        store_logo_url: internalRecord.storeLogoUrl,
        store_whatsapp: internalRecord.storeWhatsapp,
        status: internalRecord.status,
        expires_at: internalRecord.expiresAt,
        created_at: internalRecord.createdAt
      };
      const dbRow = safeOrderPayload
        ? { ...baseDbRow, order_payload: safeOrderPayload }
        : baseDbRow;

      let { error: dbErr } = await sb.from('pix_payment_links').insert([dbRow]);
      if (dbErr && safeOrderPayload && isMissingColumnError(dbErr)) {
        // Automatic fallback retry omitting `order_payload` when DB column is not migrated yet
        const retryRes = await sb.from('pix_payment_links').insert([baseDbRow]);
        dbErr = retryRes.error;
      }
      if (dbErr) {
        const msg = String(dbErr.message || '');
        const isPreMigration = dbErr.code === '42P01' || dbErr.code === 'PGRST205' || msg.includes('pix_payment_links');
        if (!isPreMigration) {
          console.warn(`[PixLinkService] Aviso ao persistir link Pix ${shortCode} no banco:`, msg);
        }
      }
    } catch (errPersist) {
      console.warn(`[PixLinkService] Fallback em memória ativo para link Pix ${shortCode}:`, errPersist?.message || errPersist);
    }
  }

  const charge = await toPublicPixChargeContract(internalRecord);
  const publicBaseUrl = resolvePixPublicBaseUrl(env);
  const publicUrl = `${publicBaseUrl}/pix/${shortCode}`;

  return {
    ok: true,
    shortCode,
    publicUrl,
    charge
  };
}

/**
 * Fetches a public Pix checkout charge by `shortCode` from LRU memory and/or Supabase `pix_payment_links`.
 */
export async function getPublicPixChargeByCode(shortCode, { supabaseClient = undefined } = {}) {
  const code = String(shortCode || '').trim();
  if (!/^[A-Za-z0-9]{6,24}$/.test(code)) {
    return null;
  }

  const cached = getCachedPixPaymentLink(code);
  const sb = await resolveDefaultSupabaseClient(supabaseClient);

  if (sb && typeof sb.from === 'function') {
    try {
      const { data: row, error } = await sb
        .from('pix_payment_links')
        .select('*')
        .eq('short_code', code)
        .maybeSingle();

      if (!error && row) {
        const hydrated = hydrateRecordFromDbRow(row);
        const cachedUpper = String(cached?.status || '').trim().toUpperCase();
        const hydratedUpper = String(hydrated.status || 'PENDING').trim().toUpperCase();
        if (cachedUpper === 'PAID') {
          hydrated.status = 'PAID';
        } else if (
          hydratedUpper === 'PENDING' &&
          ['CONVERTED', 'SUPERSEDED', 'CANCELLED', 'EXPIRED'].includes(cachedUpper)
        ) {
          hydrated.status = cachedUpper;
        }
        if (cached?.orderPayload && !hydrated.orderPayload) {
          hydrated.orderPayload = cached.orderPayload;
        }
        if (cached?.convertedOrderId && !hydrated.convertedOrderId) {
          hydrated.convertedOrderId = cached.convertedOrderId;
        }
        if (cached?.convertedOrderNumber && !hydrated.convertedOrderNumber) {
          hydrated.convertedOrderNumber = cached.convertedOrderNumber;
        }
        if (cached?.qrDataUrl && !hydrated.qrDataUrl) {
          hydrated.qrDataUrl = cached.qrDataUrl;
        }
        const contract = await toPublicPixChargeContract(hydrated);
        cachePixPaymentLink(code, { ...hydrated, qrDataUrl: contract.qrDataUrl });
        return contract;
      }
    } catch {
      // Fallback to in-memory cache
    }
  }

  if (!cached) return null;

  const contract = await toPublicPixChargeContract(cached);
  if (!cached.qrDataUrl && contract.qrDataUrl) {
    cachePixPaymentLink(code, { ...cached, qrDataUrl: contract.qrDataUrl });
  }
  return contract;
}

/**
 * Updates matching Pix payment links' status (`'PAID'`, `'CONVERTED'`, `'SUPERSEDED'`, `'CANCELLED'`, `'EXPIRED'`)
 * and optional conversion/follow-up metadata in both LRU memory cache and Supabase `pix_payment_links`,
 * falling back gracefully to `{ status }` when extended columns are not migrated yet.
 */
export async function markPixPaymentLinksStatus({
  shortCode = null,
  conversationId = null,
  orderId = null,
  orderNumber = null,
  status = 'CONVERTED',
  convertedOrderId = null,
  convertedOrderNumber = null,
  followupSentAt = null,
  supabaseClient = undefined
} = {}) {
  const targetStatus = String(status || 'CONVERTED').trim().toUpperCase() || 'CONVERTED';
  const cleanCode = String(shortCode || '').trim();
  const cleanConv = String(conversationId || '').trim();
  const cleanOrderId = String(orderId || '').replace(/[{}#\s]/g, '').trim();
  const cleanOrderNumber = normalizeOrderNumber(orderNumber);
  const cleanConvertedId =
    convertedOrderId !== null && convertedOrderId !== undefined
      ? (String(convertedOrderId).replace(/[{}#\s]/g, '').trim() || null)
      : undefined;
  const cleanConvertedNumber =
    convertedOrderNumber !== null && convertedOrderNumber !== undefined
      ? normalizeOrderNumber(convertedOrderNumber)
      : undefined;
  const cleanFollowupSentAt =
    followupSentAt !== null && followupSentAt !== undefined
      ? normalizeIsoTimestamp(followupSentAt, new Date().toISOString())
      : undefined;

  const memoryUpdated = markCachedPixPaymentLinksStatus({
    shortCode: cleanCode || null,
    conversationId: cleanConv || null,
    orderId: cleanOrderId || null,
    orderNumber: cleanOrderNumber || null,
    status: targetStatus,
    convertedOrderId: cleanConvertedId,
    convertedOrderNumber: cleanConvertedNumber,
    followupSentAt: cleanFollowupSentAt
  });

  let dbUpdated = false;
  const sb = await resolveDefaultSupabaseClient(supabaseClient);
  if (sb && typeof sb.from === 'function' && (cleanCode || cleanConv || cleanOrderId || cleanOrderNumber)) {
    const richPatch = {
      status: targetStatus,
      updated_at: new Date().toISOString(),
      ...(cleanConvertedId !== undefined ? { converted_order_id: cleanConvertedId } : {}),
      ...(cleanConvertedNumber !== undefined ? { converted_order_number: cleanConvertedNumber } : {}),
      ...(cleanFollowupSentAt !== undefined ? { followup_sent_at: cleanFollowupSentAt } : {})
    };
    const minimalPatch = { status: targetStatus };

    const executeUpdate = async (patchPayload) => {
      let query = sb.from('pix_payment_links').update(patchPayload);
      if (cleanCode) {
        query = query.eq('short_code', cleanCode);
      } else if (cleanOrderId && cleanConv) {
        query = query.eq('conversation_id', cleanConv).eq('order_id', cleanOrderId);
      } else if (cleanOrderId) {
        query = query.eq('order_id', cleanOrderId);
      } else if (cleanOrderNumber && cleanConv) {
        query = query.eq('conversation_id', cleanConv).eq('order_number', cleanOrderNumber);
      } else if (cleanConv) {
        query = query.eq('conversation_id', cleanConv).eq('status', 'PENDING');
      } else {
        query = query.eq('order_number', cleanOrderNumber);
      }
      return await query;
    };

    try {
      let { error } = await executeUpdate(richPatch);
      if (error && isMissingColumnError(error)) {
        const retryRes = await executeUpdate(minimalPatch);
        error = retryRes.error;
      }
      if (!error) {
        dbUpdated = true;
      }
    } catch {
      // Ignore pre-migration or offline DB errors
    }
  }

  return { memoryUpdated, dbUpdated, status: targetStatus };
}

/**
 * Marks matching Pix payment links as `PAID` in both LRU memory cache and Supabase `pix_payment_links`.
 */
export async function markPixPaymentLinksPaid({
  shortCode = null,
  conversationId = null,
  orderId = null,
  orderNumber = null,
  supabaseClient = undefined
} = {}) {
  const { memoryUpdated, dbUpdated } = await markPixPaymentLinksStatus({
    shortCode,
    conversationId,
    orderId,
    orderNumber,
    status: 'PAID',
    supabaseClient
  });
  return { memoryUpdated, dbUpdated };
}

/**
 * Returns an array of hydrated `PENDING` Pix link records for a conversation/order,
 * merging Supabase `pix_payment_links` rows with the in-memory LRU cache fallback,
 * sorted newest `createdAt` first.
 */
export async function findPendingPixLinksForConversation({
  tenantId = null,
  conversationId = null,
  orderId = null,
  orderNumber = null,
  supabaseClient = undefined
} = {}) {
  const cleanTenant = String(tenantId || '').trim();
  const cleanConv = String(conversationId || '').trim();
  const cleanOrderId = String(orderId || '').replace(/[{}#\s]/g, '').trim();
  const cleanOrderIdUpper = cleanOrderId.toUpperCase();
  const cleanOrderNumber = normalizeOrderNumber(orderNumber);

  if (!cleanConv && !cleanOrderId && !cleanOrderNumber) {
    return [];
  }

  const mergedByCode = new Map();
  const nonPendingCodesInDb = new Set();
  const sb = await resolveDefaultSupabaseClient(supabaseClient);

  if (sb && typeof sb.from === 'function') {
    try {
      let query = sb.from('pix_payment_links').select('*');
      if (cleanTenant) {
        query = query.eq('tenant_id', cleanTenant);
      }
      if (cleanConv) {
        query = query.eq('conversation_id', cleanConv);
      } else if (cleanOrderId) {
        query = query.eq('order_id', cleanOrderId);
      } else if (cleanOrderNumber) {
        query = query.eq('order_number', cleanOrderNumber);
      }
      if (typeof query.order === 'function') {
        query = query.order('created_at', { ascending: false });
      }
      if (typeof query.limit === 'function') {
        query = query.limit(20);
      }

      const { data: rows, error } = await query;
      if (!error && Array.isArray(rows)) {
        for (const row of rows) {
          const hydrated = hydrateRecordFromDbRow(row);
          if (!hydrated || !hydrated.shortCode) continue;

          const rowStatus = String(hydrated.status || 'PENDING').trim().toUpperCase();
          if (rowStatus !== 'PENDING') {
            nonPendingCodesInDb.add(hydrated.shortCode);
            markCachedPixPaymentLinksStatus({
              shortCode: hydrated.shortCode,
              status: rowStatus,
              convertedOrderId: hydrated.convertedOrderId,
              convertedOrderNumber: hydrated.convertedOrderNumber,
              followupSentAt: hydrated.followupSentAt
            });
            continue;
          }

          if (cleanOrderIdUpper) {
            const rowOrderIdUpper = String(hydrated.orderId || '').replace(/[{}#\s]/g, '').trim().toUpperCase();
            if (rowOrderIdUpper && rowOrderIdUpper !== cleanOrderIdUpper) continue;
          }
          if (cleanOrderNumber && hydrated.orderNumber && hydrated.orderNumber !== cleanOrderNumber) {
            continue;
          }

          const cached = getCachedPixPaymentLink(hydrated.shortCode);
          if (cached) {
            const cachedStatus = String(cached.status || 'PENDING').trim().toUpperCase();
            if (cachedStatus !== 'PENDING') {
              // Link was already marked PAID / CONVERTED / SUPERSEDED in memory
              continue;
            }
            if (cached.orderPayload && !hydrated.orderPayload) {
              hydrated.orderPayload = cached.orderPayload;
            }
          }

          mergedByCode.set(hydrated.shortCode, hydrated);
        }
      }
    } catch {
      // Fallback gracefully to LRU cache
    }
  }

  const cachedPending = findCachedPendingPixLinks({
    tenantId: cleanTenant || null,
    conversationId: cleanConv || null,
    orderId: cleanOrderId || null,
    orderNumber: cleanOrderNumber || null
  });

  for (const cachedEntry of cachedPending) {
    if (!cachedEntry?.shortCode) continue;
    if (nonPendingCodesInDb.has(cachedEntry.shortCode)) continue;
    if (!mergedByCode.has(cachedEntry.shortCode)) {
      mergedByCode.set(cachedEntry.shortCode, { ...cachedEntry });
    } else {
      const existing = mergedByCode.get(cachedEntry.shortCode);
      if (!existing.orderPayload && cachedEntry.orderPayload) {
        existing.orderPayload = cachedEntry.orderPayload;
      }
    }
  }

  const list = [...mergedByCode.values()].filter(
    (rec) => String(rec?.status || 'PENDING').trim().toUpperCase() === 'PENDING'
  );

  list.sort((a, b) => {
    const aMs = a.createdAt ? new Date(a.createdAt).getTime() : 0;
    const bMs = b.createdAt ? new Date(b.createdAt).getTime() : 0;
    return (Number.isFinite(bMs) ? bMs : 0) - (Number.isFinite(aMs) ? aMs : 0);
  });

  return list;
}

/**
 * Boot DDL SQL for `pix_payment_links` table (including safe idempotent column additions for
 * `order_payload`, `followup_sent_at`, `converted_order_id`, `converted_order_number`, and `updated_at`).
 */
export function buildPixPaymentLinksMigrationSql() {
  return `
    -- =========================================================================
    -- CHECKOUT PIX 1-CLIQUE (/pix/:code) — TABELA DE SHORT-LINKS PIX
    -- =========================================================================
    CREATE TABLE IF NOT EXISTS public.pix_payment_links (
      short_code text PRIMARY KEY,
      tenant_id uuid,
      conversation_id uuid,
      order_id text,
      order_number text,
      amount numeric(12,2),
      emv_payload text,
      pix_mode text,
      static_pix_key text,
      static_pix_key_type text,
      static_emv_payload text,
      beneficiary_name text,
      store_name text,
      store_logo_url text,
      store_whatsapp text,
      status text DEFAULT 'PENDING',
      expires_at timestamptz,
      created_at timestamptz DEFAULT now()
    );

    ALTER TABLE public.pix_payment_links ADD COLUMN IF NOT EXISTS order_payload jsonb;
    ALTER TABLE public.pix_payment_links ADD COLUMN IF NOT EXISTS followup_sent_at timestamptz;
    ALTER TABLE public.pix_payment_links ADD COLUMN IF NOT EXISTS converted_order_id text;
    ALTER TABLE public.pix_payment_links ADD COLUMN IF NOT EXISTS converted_order_number text;
    ALTER TABLE public.pix_payment_links ADD COLUMN IF NOT EXISTS updated_at timestamptz DEFAULT now();

    CREATE INDEX IF NOT EXISTS idx_pix_payment_links_conv_order
      ON public.pix_payment_links (conversation_id, order_id);

    CREATE INDEX IF NOT EXISTS idx_pix_payment_links_tenant_created
      ON public.pix_payment_links (tenant_id, created_at DESC);

    CREATE INDEX IF NOT EXISTS idx_pix_payment_links_status_created
      ON public.pix_payment_links (status, created_at DESC);

    ALTER TABLE public.pix_payment_links ENABLE ROW LEVEL SECURITY;
    REVOKE ALL ON public.pix_payment_links FROM anon;
  `;
}
