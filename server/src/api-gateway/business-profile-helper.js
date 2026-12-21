import { supabase as defaultSupabase } from '../supabase.js';
import StructuredLogger, { SUBSYSTEMS } from '../telemetry/StructuredLogger.js';

const BUSINESS_PLATFORMS = new Set(['smba', 'smbi', 'business']);
const PERSONAL_PLATFORMS = new Set(['android', 'iphone', 'ios', 'web', 'desktop', 'macos', 'windows']);

export function classifyWhatsAppPlatform(rawPlatform = '') {
  const waPlatform = String(rawPlatform || '').trim().toLowerCase() || 'unknown';
  if (BUSINESS_PLATFORMS.has(waPlatform) || waPlatform.includes('smb')) {
    return { waPlatform, isBusinessAccount: true };
  }
  if (PERSONAL_PLATFORMS.has(waPlatform)) {
    return { waPlatform, isBusinessAccount: false };
  }
  return { waPlatform, isBusinessAccount: false };
}

export function isXmppBusinessForbiddenError(err) {
  if (!err) return false;
  const msg = String(err?.message || err || '').toLowerCase();
  const status = Number(err?.data ?? err?.output?.statusCode ?? err?.statusCode ?? 0);
  return (
    status === 403 ||
    status === 401 ||
    msg.includes('forbidden') ||
    msg.includes('not-authorized') ||
    msg.includes('not authorized')
  );
}

export async function detectInstanceWaPlatform({
  instanceId,
  sock = null,
  supabaseClient = defaultSupabase
} = {}) {
  const sockCredsPlatform = sock?.authState?.creds?.platform || sock?.user?.platform || '';
  let dbPlatform = '';

  if (instanceId && supabaseClient?.from) {
    const credsRes = await Promise.resolve(
      supabaseClient
        .from('wa_auth_credentials')
        .select('creds_data')
        .eq('instance_id', instanceId)
        .maybeSingle()
    ).catch(() => ({ data: null }));

    const credsData = credsRes?.data?.creds_data;
    if (credsData && typeof credsData === 'object') {
      dbPlatform = String(credsData.platform || '').trim();
    } else if (typeof credsData === 'string') {
      try {
        const parsed = JSON.parse(credsData);
        dbPlatform = String(parsed?.platform || '').trim();
      } catch (_) {}
    }
  }

  const effectiveRawPlatform = dbPlatform || sockCredsPlatform || '';
  return classifyWhatsAppPlatform(effectiveRawPlatform);
}

export function isXmppCatalogEmptyOrForbiddenError(err) {
  if (!err) return false;
  if (isXmppBusinessForbiddenError(err)) return true;
  const msg = String(err?.message || err || '').toLowerCase();
  const status = Number(err?.data ?? err?.output?.statusCode ?? err?.statusCode ?? 0);
  return (
    status === 403 ||
    status === 404 ||
    msg.includes('403') ||
    msg.includes('forbidden') ||
    msg.includes('item-not-found') ||
    msg.includes('item_not_found') ||
    msg.includes('not-found')
  );
}

export const WABIZ_CATALOG_METHODS = new Set([
  'getCatalog',
  'getCollections',
  'productCreate',
  'productUpdate',
  'productDelete'
]);

export async function resolveInstancePlatformAndSavedProfile({
  instanceId,
  sock = null,
  supabaseClient = defaultSupabase
} = {}) {
  let instanceSettings = {};

  const [platformInfo, instRes] = await Promise.all([
    detectInstanceWaPlatform({ instanceId, sock, supabaseClient }),
    instanceId && supabaseClient?.from
      ? Promise.resolve(
          supabaseClient
            .from('whatsapp_instances')
            .select('id, settings')
            .eq('id', instanceId)
            .maybeSingle()
        ).catch(() => ({ data: null }))
      : Promise.resolve({ data: null })
  ]);

  if (instRes?.data?.settings && typeof instRes.data.settings === 'object' && !Array.isArray(instRes.data.settings)) {
    instanceSettings = instRes.data.settings;
  }

  const { waPlatform, isBusinessAccount } = platformInfo;
  const savedProfile =
    instanceSettings.business_profile && typeof instanceSettings.business_profile === 'object'
      ? instanceSettings.business_profile
      : null;

  return {
    waPlatform,
    isBusinessAccount,
    instanceSettings,
    savedProfile
  };
}

function defaultWithTimeout(promiseOrFn, timeoutMs = 12000, opLabel = 'BaileysOp') {
  let timer = null;
  const targetPromise = typeof promiseOrFn === 'function' ? promiseOrFn() : promiseOrFn;
  return Promise.race([
    targetPromise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`TIMEOUT_${opLabel} (${timeoutMs}ms)`)), timeoutMs);
      timer.unref?.();
    })
  ]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

/**
 * Handles `getBusinessProfile` on `/api/v1/instances/:instanceId/invoke`:
 * - Detects `waPlatform` (`'smba'|'smbi'` => `isBusinessAccount: true`; `'android'|'iphone'|'web'` => `false`)
 * - Always returns `savedProfile` from `whatsapp_instances.settings.business_profile` so Personal chips
 *   still load their saved ChatBoot commercial data even when Meta returns `null` or `forbidden`.
 */
export async function handleGetBusinessProfileInvoke({
  instanceId,
  tenantId = null,
  sock = null,
  macroArg = {},
  supabaseClient = defaultSupabase,
  withTimeoutFn = defaultWithTimeout
} = {}) {
  const { waPlatform, isBusinessAccount, savedProfile } = await resolveInstancePlatformAndSavedProfile({
    instanceId,
    sock,
    supabaseClient
  });

  if (!sock || typeof sock.getBusinessProfile !== 'function') {
    return {
      ok: true,
      socketOffline: !sock,
      result: null,
      savedProfile,
      waPlatform,
      isBusinessAccount
    };
  }

  const rawTargetJid =
    typeof macroArg === 'string' ? macroArg : macroArg?.jid || sock?.user?.id || '';
  const basePart = String(rawTargetJid || '').split(':')[0].split('@')[0];
  const finalJid = basePart ? `${basePart}@s.whatsapp.net` : '';

  let profile = null;
  if (finalJid) {
    try {
      profile = await withTimeoutFn(sock.getBusinessProfile(finalJid), 10000, 'GET_BUSINESS_PROFILE');
    } catch (_) {
      profile = null;
    }
  }

  const inferredIsBusiness =
    waPlatform === 'unknown' && profile && (profile.wid || profile.description || profile.address)
      ? true
      : isBusinessAccount;

  return {
    ok: true,
    result: profile || null,
    savedProfile,
    waPlatform,
    isBusinessAccount: inferredIsBusiness
  };
}

/**
 * Handles `updateBusinessProfile` on `/api/v1/instances/:instanceId/invoke`:
 * 1) ALWAYS persists `{ description, address, email, website, websites, coverUrl, updatedAt }` into
 *    `whatsapp_instances.settings.business_profile` first (preserving all existing instance settings).
 * 2) Isolates `sock.updateBussinesProfile(...)` from `sock.updateCoverPhoto(...)` so a companion-device
 *    cover photo `forbidden` never rolls back text profile fields.
 * 3) On XMPP `403` / `forbidden` / `not-authorized`, logs `WABIZ_FORBIDDEN_NON_BUSINESS` via `StructuredLogger`
 *    (`subsystem: 'BAILEYS_XMPP'`) so it appears immediately in `DevLogger` (`/recent-errors`, SSE, `system_logs`),
 *    and returns an actionable Portuguese message distinguishing Personal Messenger vs Business companion device.
 */
export async function handleUpdateBusinessProfileInvoke({
  instanceId,
  tenantId = null,
  sock = null,
  macroArg = {},
  supabaseClient = defaultSupabase,
  logger = StructuredLogger,
  withTimeoutFn = defaultWithTimeout
} = {}) {
  const { waPlatform, isBusinessAccount, instanceSettings, savedProfile: prevBiz } =
    await resolveInstancePlatformAndSavedProfile({
      instanceId,
      sock,
      supabaseClient
    });

  const prev = prevBiz && typeof prevBiz === 'object' ? prevBiz : {};
  const rawWebsites = Array.isArray(macroArg?.websites)
    ? macroArg.websites.map((w) => String(w || '').trim()).filter(Boolean)
    : macroArg?.websites
    ? [String(macroArg.websites).trim()].filter(Boolean)
    : macroArg?.website
    ? [String(macroArg.website).trim()].filter(Boolean)
    : [];

  const nextDescription =
    macroArg?.description !== undefined ? String(macroArg.description ?? '') : String(prev.description ?? '');
  const nextAddress =
    macroArg?.address !== undefined && String(macroArg.address).trim() !== ''
      ? String(macroArg.address).trim()
      : macroArg?.address === ''
      ? String(prev.address ?? '')
      : String(prev.address ?? '');
  const nextEmail =
    macroArg?.email !== undefined && String(macroArg.email).trim() !== ''
      ? String(macroArg.email).trim()
      : macroArg?.email === ''
      ? String(prev.email ?? '')
      : String(prev.email ?? '');
  const nextWebsite = rawWebsites[0] || String(prev.website ?? '');
  const nextCoverUrl =
    macroArg?.coverPhotoUrl || macroArg?.coverUrl
      ? String(macroArg.coverPhotoUrl || macroArg.coverUrl).trim()
      : String(prev.coverUrl ?? '');
  const updatedAt = new Date().toISOString();

  const savedProfile = {
    ...prev,
    description: nextDescription,
    address: nextAddress,
    email: nextEmail,
    website: nextWebsite,
    websites: rawWebsites.length > 0 ? rawWebsites : nextWebsite ? [nextWebsite] : [],
    coverUrl: nextCoverUrl,
    updatedAt
  };

  // 1) Always persist locally in `whatsapp_instances.settings.business_profile` without clobbering existing settings
  if (instanceId && supabaseClient?.from) {
    const mergedInstanceSettings = {
      ...instanceSettings,
      business_profile: savedProfile
    };
    await Promise.resolve(
      supabaseClient
        .from('whatsapp_instances')
        .update({ settings: mergedInstanceSettings })
        .eq('id', instanceId)
    ).catch((dbErr) => {
      logger.warn({
        subsystem: SUBSYSTEMS.SUPABASE_RLS,
        code: 'INSTANCE_BUSINESS_PROFILE_SAVE_WARN',
        message: `[Invoke/updateBusinessProfile] Falha ao persistir business_profile local da instância ${instanceId}: ${dbErr?.message || dbErr}`,
        tenantId,
        instanceId,
        details: { rawError: dbErr?.message || String(dbErr) }
      });
    });

    // Optional non-destructive sync of non-empty address/website/email into companies.settings when requested
    if (
      macroArg?.syncCompanySettings &&
      tenantId &&
      tenantId !== '00000000-0000-0000-0000-000000000000'
    ) {
      try {
        const { data: comp } = await supabaseClient
          .from('companies')
          .select('id, settings')
          .eq('id', tenantId)
          .maybeSingle();
        if (comp) {
          const compSettings =
            comp.settings && typeof comp.settings === 'object' && !Array.isArray(comp.settings)
              ? comp.settings
              : {};
          const patch = {};
          if (nextAddress && !compSettings.address) patch.address = nextAddress;
          if (nextWebsite && !compSettings.website) patch.website = nextWebsite;
          if (nextEmail && !compSettings.contact_email) patch.contact_email = nextEmail;
          if (Object.keys(patch).length > 0) {
            await supabaseClient
              .from('companies')
              .update({ settings: { ...compSettings, ...patch } })
              .eq('id', tenantId);
          }
        }
      } catch (_) {}
    }
  }

  if (!sock) {
    logger.warn({
      subsystem: SUBSYSTEMS.BAILEYS_XMPP,
      code: 'WABIZ_SOCKET_OFFLINE_SAVED_LOCALLY',
      message: `[Invoke/updateBusinessProfile] Perfil comercial salvo no ChatBoot, mas o socket da instância ${instanceId} está offline.`,
      tenantId,
      instanceId,
      details: { waPlatform, isBusinessAccount, method: 'updateBusinessProfile' }
    });
    return {
      ok: false,
      savedLocally: true,
      savedProfile,
      waPlatform,
      isBusinessAccount,
      code: 'WABIZ_SOCKET_OFFLINE_SAVED_LOCALLY',
      subsystem: SUBSYSTEMS.BAILEYS_XMPP,
      error: 'Dados salvos no ChatBoot, porém a instância WhatsApp está desconectada no momento.'
    };
  }

  let profileErr = null;
  let coverErr = null;
  let profileUpdatedOnMeta = false;
  let coverUpdatedOnMeta = false;

  // 2a) Isolate text profile mutation
  if (typeof sock.updateBussinesProfile === 'function') {
    try {
      await withTimeoutFn(
        sock.updateBussinesProfile({
          address: String(macroArg?.address ?? ''),
          email: String(macroArg?.email ?? ''),
          description: String(macroArg?.description ?? ''),
          websites: rawWebsites,
          hours: macroArg?.hours || undefined
        }),
        12000,
        'UPDATE_BUSINESS_PROFILE'
      );
      profileUpdatedOnMeta = true;
    } catch (err) {
      profileErr = err;
    }
  }

  // 2b) Isolate cover photo mutation so a companion-device cover rejection doesn't roll back text profile fields
  const requestedCoverUrl = String(macroArg?.coverPhotoUrl || '').trim();
  if (requestedCoverUrl && requestedCoverUrl.startsWith('http') && typeof sock.updateCoverPhoto === 'function') {
    try {
      await withTimeoutFn(
        sock.updateCoverPhoto({ url: requestedCoverUrl }),
        15000,
        'UPDATE_COVER_PHOTO'
      );
      coverUpdatedOnMeta = true;
    } catch (err) {
      coverErr = err;
    }
  }

  const firstErr = profileErr || coverErr;
  if (firstErr) {
    const failedStep = profileErr ? 'updateBussinesProfile' : 'updateCoverPhoto';
    const rawError = String(firstErr?.message || firstErr || 'unknown');

    if (isXmppBusinessForbiddenError(firstErr)) {
      const friendlyError = !isBusinessAccount
        ? 'Dados salvos no ChatBoot, porém o WhatsApp recusou atualizar o Perfil Comercial na Meta (forbidden): este chip está conectado no WhatsApp Pessoal (Messenger) e não no aplicativo WhatsApp Business.'
        : 'Dados salvos no ChatBoot, porém a Meta recusou alterar o Perfil Comercial/Capa a partir de um aparelho conectado (forbidden). Edite direto no celular principal do WhatsApp Business.';

      logger.error({
        subsystem: SUBSYSTEMS.BAILEYS_XMPP,
        code: 'WABIZ_FORBIDDEN_NON_BUSINESS',
        message: `[Baileys/w:biz] ${friendlyError} (instância: ${instanceId}, plataforma: ${waPlatform}, etapa: ${failedStep})`,
        tenantId,
        instanceId,
        httpStatus: 403,
        details: {
          waPlatform,
          isBusinessAccount,
          method: 'updateBusinessProfile',
          failedStep,
          profileUpdatedOnMeta,
          coverUpdatedOnMeta,
          rawError
        }
      });

      return {
        ok: false,
        savedLocally: true,
        savedProfile,
        code: 'WABIZ_FORBIDDEN_NON_BUSINESS',
        subsystem: SUBSYSTEMS.BAILEYS_XMPP,
        waPlatform,
        isBusinessAccount,
        profileUpdatedOnMeta,
        coverUpdatedOnMeta,
        error: friendlyError
      };
    }

    logger.error({
      subsystem: SUBSYSTEMS.BAILEYS_XMPP,
      code: 'WABIZ_UPDATE_FAILED',
      message: `[Invoke/updateBusinessProfile] Erro ao atualizar perfil comercial na instância ${instanceId}: ${rawError}`,
      tenantId,
      instanceId,
      details: {
        waPlatform,
        isBusinessAccount,
        method: 'updateBusinessProfile',
        failedStep,
        profileUpdatedOnMeta,
        coverUpdatedOnMeta,
        rawError
      }
    });

    return {
      ok: false,
      savedLocally: true,
      savedProfile,
      code: 'WABIZ_UPDATE_FAILED',
      subsystem: SUBSYSTEMS.BAILEYS_XMPP,
      waPlatform,
      isBusinessAccount,
      profileUpdatedOnMeta,
      coverUpdatedOnMeta,
      error: `Dados salvos no ChatBoot, porém houve falha ao sincronizar com o WhatsApp: ${rawError}`
    };
  }

  return {
    ok: true,
    savedLocally: true,
    savedProfile,
    waPlatform,
    isBusinessAccount,
    profileUpdatedOnMeta,
    coverUpdatedOnMeta,
    message: 'Perfil comercial WhatsApp Business atualizado com sucesso!'
  };
}

/**
 * Handles WhatsApp Business native catalog operations (`getCatalog`, `getCollections`,
 * `productCreate`, `productUpdate`, `productDelete`) on `/api/v1/instances/:instanceId/invoke`:
 * - Fast-returns (`<10ms`) on WhatsApp Personal (`iphone` / `android`, `isBusinessAccount === false`)
 *   so Meta's XMPP server never drops `w:biz:catalog` stanzas and hangs 12,000ms.
 * - On WhatsApp Business accounts (`smba` / `smbi`), degrades `403` / `forbidden` / `item-not-found`
 *   on `getCatalog` / `getCollections` to an empty `{ ok: true, result: { products: [] } }` response.
 */
export async function handleWabizCatalogInvoke({
  instanceId,
  tenantId = null,
  method,
  args = [],
  macroArg = {},
  sock = null,
  platformInfo = null,
  supabaseClient = defaultSupabase,
  logger = StructuredLogger,
  withTimeoutFn = defaultWithTimeout
} = {}) {
  const { waPlatform, isBusinessAccount } =
    platformInfo && typeof platformInfo.isBusinessAccount === 'boolean'
      ? platformInfo
      : await detectInstanceWaPlatform({ instanceId, sock, supabaseClient });

  const isReadMethod = method === 'getCatalog' || method === 'getCollections';

  if (!isBusinessAccount) {
    if (isReadMethod) {
      return {
        ok: true,
        skipped: true,
        isBusinessAccount: false,
        waPlatform,
        result: { products: [], collections: [] },
        notice: 'Chip conectado no WhatsApp Pessoal (sem catálogo nativo na Meta).'
      };
    }

    return {
      ok: false,
      skipped: false,
      code: 'WABIZ_FORBIDDEN_NON_BUSINESS',
      subsystem: SUBSYSTEMS.BAILEYS_XMPP,
      waPlatform,
      isBusinessAccount: false,
      error: 'Catálogo nativo exclusivo do aplicativo WhatsApp Business. Este chip usa WhatsApp Pessoal.'
    };
  }

  if (!sock) {
    return {
      ok: false,
      isBusinessAccount: true,
      waPlatform,
      error: 'Socket offline'
    };
  }

  if (method === 'getCatalog') {
    if (typeof sock.getCatalog !== 'function') {
      return {
        ok: false,
        isBusinessAccount: true,
        waPlatform,
        result: { products: [] },
        error: 'Method getCatalog not found on Baileys socket'
      };
    }
    const { jid, limit = 50, cursor } = macroArg || {};
    const safeLimit = Math.max(1, Math.min(100, Number(limit || 50)));
    try {
      const catalog = await withTimeoutFn(
        sock.getCatalog({
          jid: jid || sock.user?.id,
          limit: safeLimit,
          ...(cursor ? { cursor } : {})
        }),
        12000,
        'GET_CATALOG'
      );
      return {
        ok: true,
        isBusinessAccount: true,
        waPlatform,
        result: catalog || { products: [] }
      };
    } catch (catErr) {
      if (isXmppCatalogEmptyOrForbiddenError(catErr)) {
        return {
          ok: true,
          isBusinessAccount: true,
          waPlatform,
          result: { products: [] }
        };
      }
      return {
        ok: false,
        isBusinessAccount: true,
        waPlatform,
        result: { products: [] },
        error: catErr?.message || String(catErr)
      };
    }
  }

  if (method === 'getCollections') {
    if (typeof sock.getCollections !== 'function') {
      return {
        ok: false,
        isBusinessAccount: true,
        waPlatform,
        result: { collections: [] },
        error: 'Method getCollections not found on Baileys socket'
      };
    }
    try {
      const hasPositionalJid =
        Array.isArray(args) &&
        args.length > 0 &&
        (typeof args[0] === 'string' || args[0] === null || args[0] === undefined);
      const targetJid = hasPositionalJid
        ? args[0] || sock.user?.id
        : macroArg?.jid || sock.user?.id;
      const rawLimit = hasPositionalJid ? args[1] : macroArg?.limit;
      const safeLimit = Math.max(1, Math.min(100, Number(rawLimit || 51)));

      const collectionsRes = await withTimeoutFn(
        sock.getCollections(targetJid, safeLimit),
        12000,
        'GET_COLLECTIONS'
      );
      const normalized =
        collectionsRes && typeof collectionsRes === 'object' && !Array.isArray(collectionsRes)
          ? collectionsRes
          : { collections: Array.isArray(collectionsRes) ? collectionsRes : [] };
      return {
        ok: true,
        isBusinessAccount: true,
        waPlatform,
        result: normalized
      };
    } catch (colErr) {
      if (isXmppCatalogEmptyOrForbiddenError(colErr)) {
        return {
          ok: true,
          isBusinessAccount: true,
          waPlatform,
          result: { collections: [] }
        };
      }
      return {
        ok: false,
        isBusinessAccount: true,
        waPlatform,
        result: { collections: [] },
        error: colErr?.message || String(colErr)
      };
    }
  }

  if (typeof sock[method] !== 'function') {
    return {
      httpStatus: 400,
      ok: false,
      error: `Method ${method} not found on Baileys socket`
    };
  }

  try {
    const result = await withTimeoutFn(
      sock[method](...(Array.isArray(args) ? args : [])),
      12000,
      `RAW_${method}`
    );
    return {
      ok: true,
      isBusinessAccount: true,
      waPlatform,
      result
    };
  } catch (sockError) {
    const errorMsg =
      sockError?.message ||
      (typeof sockError === 'string' ? sockError : 'Engine instruction failed');
    const isForbidden = isXmppBusinessForbiddenError(sockError);
    const code = isForbidden ? 'WABIZ_XMPP_FORBIDDEN' : 'BAILEYS_SOCKET_INVOKE_ERROR';
    logger?.error?.({
      subsystem: SUBSYSTEMS.BAILEYS_XMPP,
      code,
      message: `[API Gateway / Invoke] Erro no método socket "${method}" para instância ${instanceId}: ${errorMsg}`,
      tenantId,
      instanceId,
      httpStatus: isForbidden ? 403 : 500,
      details: { method, waPlatform, isBusinessAccount: true, rawError: errorMsg }
    });
    return {
      ok: false,
      code,
      subsystem: SUBSYSTEMS.BAILEYS_XMPP,
      waPlatform,
      isBusinessAccount: true,
      error: errorMsg,
      method
    };
  }
}

export const READONLY_CONTACT_INVOKE_METHODS = new Set([
  'profilePictureUrl',
  'fetchStatus',
  'onWhatsApp'
]);

/**
 * Classifies expected WhatsApp contact privacy / missing-avatar / unlinked-LID XMPP rejections
 * (`not-authorized` 401/403, `item-not-found` 404, `forbidden` 403, `bad-request` 400,
 * `no-profile-picture`, or remote avatar IQ timeout 408) while never masking JS programming bugs.
 */
export function isBenignContactLookupError(err) {
  if (!err) return false;
  if (
    err instanceof TypeError ||
    err instanceof ReferenceError ||
    err instanceof SyntaxError
  ) {
    return false;
  }

  const status = Number(
    err?.data ?? err?.output?.statusCode ?? err?.statusCode ?? err?.status ?? 0
  );
  if ([400, 401, 403, 404, 408, 410].includes(status)) {
    return true;
  }

  const msg = [
    err?.message,
    err?.output?.payload?.error,
    err?.output?.payload?.message,
    typeof err === 'string' ? err : ''
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();

  return /\b(?:not-authorized|not authorized|item-not-found|item_not_found|not-found|forbidden|bad-request|bad request|no-profile-picture|no profile picture|timed?\s*out|timeout_[a-z0-9_]+|401|403|404)\b/i.test(
    msg
  );
}

/**
 * Executes a raw Baileys socket method on `/api/v1/instances/:instanceId/invoke`:
 * - Degrades normal contact privacy / missing-avatar / remote timeout outcomes on
 *   `profilePictureUrl` & `fetchStatus` cleanly to HTTP 200
 *   `{ ok: true, result: null, skipped: true, reason: 'privacy_or_no_photo' }`
 *   with ZERO `StructuredLogger.error` or `warn` emission.
 * - Degrades benign contact lookup rejections on `onWhatsApp` cleanly to HTTP 200
 *   `{ ok: true, result: [], skipped: true, reason: 'contact_lookup_unavailable' }`.
 * - Preserves full `WABIZ_XMPP_FORBIDDEN` / `BAILEYS_SOCKET_INVOKE_ERROR` logging for all
 *   other methods and genuine unexpected errors.
 */
export async function handleBaileysSocketMethodInvoke({
  instanceId,
  tenantId = null,
  method,
  args = [],
  sock = null,
  logger = StructuredLogger,
  withTimeoutFn = defaultWithTimeout
} = {}) {
  const isAvatarOrStatusLookup = method === 'profilePictureUrl' || method === 'fetchStatus';
  const isOnWhatsAppLookup = method === 'onWhatsApp';

  if (!sock) {
    if (isAvatarOrStatusLookup) {
      return {
        httpStatus: 200,
        body: {
          ok: true,
          result: null,
          skipped: true,
          socketOffline: true,
          reason: 'privacy_or_no_photo'
        }
      };
    }
    return {
      httpStatus: 200,
      body: { ok: false, error: 'Socket offline' }
    };
  }

  if (typeof sock[method] !== 'function') {
    return {
      httpStatus: 400,
      body: { error: `Method ${method} not found on Baileys socket` }
    };
  }

  let normalizedArgs = Array.isArray(args) ? args : [];
  if (
    isAvatarOrStatusLookup &&
    normalizedArgs.length === 1 &&
    normalizedArgs[0] &&
    typeof normalizedArgs[0] === 'object' &&
    !Array.isArray(normalizedArgs[0]) &&
    typeof normalizedArgs[0].jid === 'string'
  ) {
    normalizedArgs =
      method === 'profilePictureUrl'
        ? [normalizedArgs[0].jid, normalizedArgs[0].type || 'image']
        : [normalizedArgs[0].jid];
  }

  const timeoutMs = isAvatarOrStatusLookup || isOnWhatsAppLookup ? 6000 : 12000;

  try {
    const invocationPromise = Promise.resolve().then(() => sock[method](...normalizedArgs));
    invocationPromise.catch(() => {});
    const result = await withTimeoutFn(invocationPromise, timeoutMs, `RAW_${method}`);

    if (isAvatarOrStatusLookup && (result === undefined || result === null || result === '')) {
      return {
        httpStatus: 200,
        body: {
          ok: true,
          result: null,
          skipped: true,
          reason: 'privacy_or_no_photo'
        }
      };
    }

    return {
      httpStatus: 200,
      body: { ok: true, result }
    };
  } catch (sockError) {
    if (isAvatarOrStatusLookup && isBenignContactLookupError(sockError)) {
      return {
        httpStatus: 200,
        body: {
          ok: true,
          result: null,
          skipped: true,
          reason: 'privacy_or_no_photo'
        }
      };
    }

    if (isOnWhatsAppLookup && isBenignContactLookupError(sockError)) {
      return {
        httpStatus: 200,
        body: {
          ok: true,
          result: [],
          skipped: true,
          reason: 'contact_lookup_unavailable'
        }
      };
    }

    const errorMsg =
      sockError?.message ||
      (typeof sockError === 'string' ? sockError : 'Engine instruction failed');
    const isForbidden = isXmppBusinessForbiddenError(sockError);
    const code = isForbidden ? 'WABIZ_XMPP_FORBIDDEN' : 'BAILEYS_SOCKET_INVOKE_ERROR';
    logger?.error?.({
      subsystem: SUBSYSTEMS.BAILEYS_XMPP,
      code,
      message: `[API Gateway / Invoke] Erro no método socket "${method}" para instância ${instanceId}: ${errorMsg}`,
      tenantId,
      instanceId,
      httpStatus: isForbidden ? 403 : 500,
      details: { method, rawError: errorMsg }
    });
    return {
      httpStatus: 200,
      body: {
        ok: false,
        code,
        subsystem: SUBSYSTEMS.BAILEYS_XMPP,
        error: errorMsg,
        method
      }
    };
  }
}
