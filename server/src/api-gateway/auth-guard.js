import crypto from 'node:crypto';
import { supabase as defaultSupabase } from '../supabase.js';

export const XPOINT_MASTER_TENANT_ID = '8b1e427b-2321-4ea7-9d7e-90f7d5cbad21';

export const SUPER_ADMIN_EMAILS = new Set([
  'ronaldo.xpointsolucoes@gmail.com',
  'xpointsolucoes@gmail.com',
  'admin'
]);

export function safeTimingEqual(a, b) {
  const strA = String(a || '').trim();
  const strB = String(b || '').trim();
  if (!strA || !strB) return false;
  const bufA = Buffer.from(strA, 'utf8');
  const bufB = Buffer.from(strB, 'utf8');
  if (bufA.length === 0 || bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function isMasterServerKey(candidate) {
  const clean = String(candidate || '').trim();
  if (!clean) return false;
  const masterKeys = [
    process.env.SUPABASE_SERVICE_ROLE_KEY,
    process.env.INTERNAL_MASTER_API_KEY,
    process.env.GLOBAL_API_KEY,
    process.env.MASTER_API_KEY,
    process.env.CHATBOOT_API_KEY
  ]
    .map((k) => String(k || '').trim())
    .filter(Boolean);

  return masterKeys.some((mk) => safeTimingEqual(clean, mk));
}

function extractRequestAuthCredentials(req = {}) {
  const headers = req?.headers || {};
  const rawAuth = String(headers.authorization || headers.Authorization || '').trim();
  const bearerToken = /^bearer\s+/i.test(rawAuth) ? rawAuth.replace(/^bearer\s+/i, '').trim() : '';
  const headerApiKey = String(
    headers['x-api-key'] ||
      headers['X-Api-Key'] ||
      headers.apikey ||
      headers.globalapikey ||
      ''
  ).trim();

  return {
    bearerToken,
    headerApiKey
  };
}

function matchesSuperAdminUser(user = {}) {
  const userEmail = String(user?.email || '').trim().toLowerCase();
  if (userEmail && SUPER_ADMIN_EMAILS.has(userEmail)) return true;
  const appRole = String(user?.app_metadata?.role || '').trim().toLowerCase();
  const metaRole = String(user?.user_metadata?.role || '').trim().toLowerCase();
  return appRole === 'superadmin' || metaRole === 'superadmin';
}

async function checkJwtTenantMembership({ supabaseClient, user, tenantId }) {
  const userId = String(user?.id || '').trim();
  const userEmail = String(user?.email || '').trim().toLowerCase();

  // 1. Check `companies` ownership, Google email, allowed_google_emails, and economic_group_id
  try {
    const { data: comp } = await supabaseClient
      .from('companies')
      .select('id, email, economic_group_id, settings')
      .eq('id', tenantId)
      .maybeSingle();

    if (comp) {
      const compEmail = String(comp.email || '').trim().toLowerCase();
      const compGoogleEmail = String(comp.settings?.google_email || '').trim().toLowerCase();
      const allowedGoogle = Array.isArray(comp.settings?.allowed_google_emails)
        ? comp.settings.allowed_google_emails.map((e) => String(e || '').trim().toLowerCase())
        : [];

      if (
        (userId && comp.id === userId) ||
        (userEmail && compEmail === userEmail) ||
        (userEmail && compGoogleEmail && compGoogleEmail === userEmail) ||
        (userEmail && allowedGoogle.includes(userEmail))
      ) {
        return { ok: true, authMethod: 'jwt-company' };
      }

      if (comp.economic_group_id) {
        const { data: groupRows } = await supabaseClient
          .from('companies')
          .select('id, email')
          .eq('economic_group_id', comp.economic_group_id);

        const hasGroupMatch = (groupRows || []).some(
          (g) =>
            (userId && g.id === userId) ||
            (userEmail && String(g.email || '').trim().toLowerCase() === userEmail)
        );
        if (hasGroupMatch) {
          return { ok: true, authMethod: 'jwt-economic-group' };
        }
      }
    }
  } catch (_) {}

  // 2. Check `tenants` table fallback
  try {
    const { data: tRow } = await supabaseClient
      .from('tenants')
      .select('id, email')
      .eq('id', tenantId)
      .maybeSingle();

    if (
      tRow &&
      ((userId && tRow.id === userId) ||
        (userEmail && String(tRow.email || '').trim().toLowerCase() === userEmail))
    ) {
      return { ok: true, authMethod: 'jwt-tenant' };
    }
  } catch (_) {}

  // 3. Check `tenant_users` (`user_id`, `email`, or `settings.google_email`) + `tenant_id` / `allowed_companies`
  try {
    const { data: tuRows } = await supabaseClient
      .from('tenant_users')
      .select('tenant_id, allowed_companies, user_id, email, role, settings');

    let isPlatformSuperAdmin = false;
    const hasTuAccess = (tuRows || []).some((tu) => {
      if (!tu) return false;
      const tuEmail = String(tu.email || '').trim().toLowerCase();
      const tuGoogleEmail = String(tu.settings?.google_email || '').trim().toLowerCase();
      const matchesUser =
        (userId && tu.user_id === userId) ||
        (userEmail && tuEmail === userEmail) ||
        (userEmail && tuGoogleEmail && tuGoogleEmail === userEmail);
      if (!matchesUser) return false;
      if (String(tu.role || '').trim().toLowerCase() === 'superadmin') {
        isPlatformSuperAdmin = true;
        return true;
      }
      if (tu.tenant_id === tenantId) return true;
      return Array.isArray(tu.allowed_companies) && tu.allowed_companies.includes(tenantId);
    });

    if (hasTuAccess) {
      return {
        ok: true,
        isSuperAdmin: isPlatformSuperAdmin,
        authMethod: isPlatformSuperAdmin ? 'jwt-superadmin-role' : 'jwt-tenant-user'
      };
    }
  } catch (_) {}

  // 4. Check `agents` membership for target tenant
  try {
    const { data: agentRows } = await supabaseClient
      .from('agents')
      .select('id, tenant_id, email')
      .eq('tenant_id', tenantId);

    const hasAgentAccess = (agentRows || []).some(
      (ag) =>
        (userId && ag.id === userId) ||
        (userEmail && String(ag.email || '').trim().toLowerCase() === userEmail)
    );
    if (hasAgentAccess) {
      return { ok: true, authMethod: 'jwt-agent' };
    }
  } catch (_) {}

  return { ok: false };
}

function companyMatchesApiKey(comp, candidateKey) {
  if (!comp || !candidateKey) return false;
  if (comp.global_api_key && safeTimingEqual(candidateKey, comp.global_api_key)) return true;
  if (comp.evolution_api_key && safeTimingEqual(candidateKey, comp.evolution_api_key)) return true;
  return false;
}

function isXPointAdminCompany(comp) {
  if (!comp) return false;
  if (comp.id === XPOINT_MASTER_TENANT_ID) return true;
  const email = String(comp.email || '').trim().toLowerCase();
  if (email && SUPER_ADMIN_EMAILS.has(email)) return true;
  const googleEmail = String(comp.settings?.google_email || '').trim().toLowerCase();
  return Boolean(googleEmail && SUPER_ADMIN_EMAILS.has(googleEmail));
}

/**
 * Shared authentication & tenant-authorization helper across ChatBoot API Gateway.
 *
 * Accepts ANY of:
 *  a) Master/Server API key (`SUPABASE_SERVICE_ROLE_KEY`, `INTERNAL_MASTER_API_KEY`, `GLOBAL_API_KEY`, `MASTER_API_KEY`, `CHATBOOT_API_KEY`, `VITE_EVOLUTION_GLOBAL_API_KEY`)
 *  b) Valid Supabase Auth Bearer JWT matching `companies.id/email/settings.google_email/allowed_google_emails`,
 *     `tenant_users` (`user_id`, `email`, or `settings.google_email`), `agents`, OR superadmin email (`ronaldo.xpointsolucoes@gmail.com` / `admin`)
 *  c) Valid `x-api-key` / `apikey` header matching `companies.global_api_key` or `companies.evolution_api_key` for `targetTenantId`
 *     (or any valid company API key when `allowAnyTenantAuth` is true and no `targetTenantId` was supplied).
 */
export async function verifyTenantOrAdminRequest({
  req,
  targetTenantId = '',
  supabaseClient = defaultSupabase,
  requireSuperAdmin = false,
  allowAdminWithoutTenant = false,
  allowAnyTenantAuth = false
} = {}) {
  const resolvedTenantId = String(
    targetTenantId ||
      req?.headers?.['x-tenant-id'] ||
      req?.query?.tenantId ||
      req?.body?.tenantId ||
      ''
  ).trim();

  if (!resolvedTenantId && !requireSuperAdmin && !allowAdminWithoutTenant && !allowAnyTenantAuth) {
    throw Object.assign(new Error('tenantId é obrigatório.'), { status: 400 });
  }

  const { bearerToken, headerApiKey } = extractRequestAuthCredentials(req);

  // 1. Master / Server API Key
  if (isMasterServerKey(bearerToken) || isMasterServerKey(headerApiKey)) {
    return {
      ok: true,
      isSuperAdmin: true,
      authMethod: 'master-key',
      tenantId: resolvedTenantId || null
    };
  }

  let jwtFailure = null;

  // 2. Supabase Auth Bearer JWT
  if (bearerToken) {
    if (supabaseClient?.auth && typeof supabaseClient.auth.getUser === 'function') {
      try {
        const { data, error } = await supabaseClient.auth.getUser(bearerToken);
        if (!error && data?.user) {
          const user = data.user;
          if (matchesSuperAdminUser(user)) {
            return {
              ok: true,
              isSuperAdmin: true,
              user,
              authMethod: 'jwt-superadmin',
              tenantId: resolvedTenantId || null
            };
          }

          if (!requireSuperAdmin) {
            if (!resolvedTenantId && (allowAnyTenantAuth || allowAdminWithoutTenant)) {
              return {
                ok: true,
                isSuperAdmin: false,
                user,
                authMethod: 'jwt-authenticated',
                tenantId: null
              };
            }

            if (resolvedTenantId) {
              const membership = await checkJwtTenantMembership({
                supabaseClient,
                user,
                tenantId: resolvedTenantId
              });
              if (membership.ok) {
                return {
                  ok: true,
                  isSuperAdmin: Boolean(membership.isSuperAdmin),
                  user,
                  authMethod: membership.authMethod,
                  tenantId: resolvedTenantId
                };
              }
              jwtFailure = Object.assign(
                new Error('Você não tem permissão para operar neste estabelecimento.'),
                { status: 403 }
              );
            }
          } else {
            // Check if user has `role === 'superadmin'` in `tenant_users`
            const membership = await checkJwtTenantMembership({
              supabaseClient,
              user,
              tenantId: XPOINT_MASTER_TENANT_ID
            });
            if (membership.isSuperAdmin) {
              return {
                ok: true,
                isSuperAdmin: true,
                user,
                authMethod: 'jwt-superadmin-role',
                tenantId: resolvedTenantId || null
              };
            }
            jwtFailure = Object.assign(
              new Error('Acesso restrito ao superadministrador da plataforma.'),
              { status: 403 }
            );
          }
        } else {
          jwtFailure = Object.assign(new Error('Sessão expirada ou token inválido.'), {
            status: 401
          });
        }
      } catch (_) {
        jwtFailure = Object.assign(new Error('Sessão expirada ou token inválido.'), {
          status: 401
        });
      }
    } else if (!headerApiKey) {
      // Fallback: check if non-JWT bearerToken was actually a company API key
      jwtFailure = Object.assign(new Error('Sessão expirada ou token inválido.'), {
        status: 401
      });
    }
  }

  // 3. `x-api-key` / `apikey` (or API key sent as Bearer token)
  const candidateApiKey = headerApiKey || (!bearerToken.includes('.') ? bearerToken : '');
  if (candidateApiKey && supabaseClient?.from) {
    if (requireSuperAdmin) {
      try {
        const { data: allCompanies } = await supabaseClient
          .from('companies')
          .select('id, email, global_api_key, evolution_api_key, settings');

        const matchedCompany = (allCompanies || []).find((c) =>
          companyMatchesApiKey(c, candidateApiKey)
        );

        if (matchedCompany && isXPointAdminCompany(matchedCompany)) {
          return {
            ok: true,
            isSuperAdmin: true,
            authMethod: 'xpoint-admin-api-key',
            tenantId: resolvedTenantId || matchedCompany.id
          };
        }

        if (matchedCompany) {
          throw Object.assign(
            new Error('Acesso restrito ao superadministrador da plataforma.'),
            { status: 403 }
          );
        }
      } catch (err) {
        if (err?.status) throw err;
      }

      throw jwtFailure ||
        Object.assign(new Error('Chave administrativa inválida ou não autorizada.'), {
          status: 401
        });
    }

    // Tenant-scoped or any-tenant API key check
    if (resolvedTenantId) {
      try {
        const { data: comp } = await supabaseClient
          .from('companies')
          .select('id, email, global_api_key, evolution_api_key, settings')
          .eq('id', resolvedTenantId)
          .maybeSingle();

        if (companyMatchesApiKey(comp, candidateApiKey)) {
          return {
            ok: true,
            isSuperAdmin: isXPointAdminCompany(comp),
            authMethod: 'tenant-api-key',
            tenantId: resolvedTenantId
          };
        }

        // Also allow X-Point Master Admin API key to access any client tenant
        const { data: masterComp } = await supabaseClient
          .from('companies')
          .select('id, email, global_api_key, evolution_api_key, settings')
          .eq('id', XPOINT_MASTER_TENANT_ID)
          .maybeSingle();

        if (masterComp && companyMatchesApiKey(masterComp, candidateApiKey)) {
          return {
            ok: true,
            isSuperAdmin: true,
            authMethod: 'xpoint-admin-api-key',
            tenantId: resolvedTenantId
          };
        }
      } catch (_) {}

      throw jwtFailure ||
        Object.assign(new Error('Chave de API inválida para este estabelecimento.'), {
          status: 403
        });
    }

    if (allowAnyTenantAuth || allowAdminWithoutTenant) {
      try {
        const { data: companies } = await supabaseClient
          .from('companies')
          .select('id, email, global_api_key, evolution_api_key, settings');

        const matched = (companies || []).find((c) => companyMatchesApiKey(c, candidateApiKey));
        if (matched) {
          const superAdmin = isXPointAdminCompany(matched);
          if (allowAdminWithoutTenant && !allowAnyTenantAuth && !superAdmin) {
            throw Object.assign(
              new Error('tenantId é obrigatório para chaves de escopo de empresa.'),
              { status: 403 }
            );
          }
          return {
            ok: true,
            isSuperAdmin: superAdmin,
            authMethod: superAdmin ? 'xpoint-admin-api-key' : 'tenant-api-key',
            tenantId: matched.id
          };
        }
      } catch (err) {
        if (err?.status) throw err;
      }

      throw jwtFailure ||
        Object.assign(new Error('Chave de API inválida ou não autorizada.'), {
          status: 401
        });
    }
  }

  if (jwtFailure) {
    throw jwtFailure;
  }

  throw Object.assign(new Error('Autenticação obrigatória para esta operação.'), { status: 401 });
}

/**
 * Express middleware enforcing platform superadmin authentication (`/v1/admin/*`).
 */
export function createAdminAuthMiddleware({ supabaseClient = defaultSupabase } = {}) {
  return async function requireAdminAuth(req, res, next) {
    try {
      const auth = await verifyTenantOrAdminRequest({
        req,
        supabaseClient,
        requireSuperAdmin: true
      });
      req.authContext = auth;
      return next();
    } catch (err) {
      const status = Number(err?.status) || 401;
      return res.status(status).json({
        ok: false,
        error: err?.message || 'Não autorizado.'
      });
    }
  };
}

/**
 * Redacts sensitive password hash/plaintext fields from a `companies` row before returning via `GET /v1/companies/:id`.
 */
export function redactCompanyRecordForClient(company) {
  if (!company || typeof company !== 'object') return company;
  const { password, password_hash, senha, senha_hash, ...safeCompany } = company;
  if (safeCompany.settings && typeof safeCompany.settings === 'object' && !Array.isArray(safeCompany.settings)) {
    const { password: _sp, password_hash: _sph, ...safeSettings } = safeCompany.settings;
    safeCompany.settings = safeSettings;
  }
  return safeCompany;
}

/**
 * Factory for `instances.js` `requireTenant` middleware with defense-in-depth support for both
 * per-instance `whatsapp_instances.api_key` AND tenant/superadmin credentials (`verifyTenantOrAdminRequest`)
 * when callers send `companies.global_api_key` / `evolution_api_key` in `apikey` or `x-api-key`.
 */
export function createRequireTenantMiddleware({
  supabaseClient = defaultSupabase,
  cache = new Map(),
  cacheTtlMs = 120 * 1000
} = {}) {
  return async function requireTenant(req, res, next) {
    const tenantId = req.headers['x-tenant-id'];
    const apiKey = req.headers['apikey'];
    const isMasterKey = isMasterServerKey(apiKey);
    const isLegacyTenantKey =
      apiKey === 'chatboot-secret-key' ||
      apiKey === '356c087d9-4073-4ceb-986a-09083992518c' ||
      Boolean(
        process.env.VITE_EVOLUTION_GLOBAL_API_KEY &&
          apiKey === process.env.VITE_EVOLUTION_GLOBAL_API_KEY
      );

    const instanceId = req.params.instanceId;
    if (instanceId) {
      const now = Date.now();
      const cachedEntry = cache.get(instanceId);
      let data = cachedEntry && now - cachedEntry.ts < cacheTtlMs ? cachedEntry.data : null;
      let error = null;

      if (!data) {
        const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
          instanceId
        );
        let query = supabaseClient
          .from('whatsapp_instances')
          .select('id, api_key, tenant_id, display_name');

        if (isUuid) {
          query = query.eq('id', instanceId);
        } else {
          query = query.or(`display_name.eq.${instanceId},whatsapp_name.eq.${instanceId}`);
        }

        const queryRes = await query.limit(1).maybeSingle();
        data = queryRes.data;
        error = queryRes.error;

        if (data && !error) {
          const entry = { data, ts: now };
          cache.set(instanceId, entry);
          if (data.id) cache.set(data.id, entry);
          if (data.display_name) cache.set(data.display_name, entry);
        }
      }

      if (error || !data) {
        if (req.body?.method === 'sendPresenceUpdate') {
          return res
            .status(200)
            .json({ ok: false, skipped: true, message: 'Instance not active for presence update' });
        }
        return res.status(404).json({ error: 'Instance not found or unauthorized' });
      }

      const isStandalone =
        !data.tenant_id || data.tenant_id === '00000000-0000-0000-0000-000000000000';
      const hasValidInstanceApiKey = Boolean(apiKey && data.api_key && data.api_key === apiKey);
      const matchesTenant = Boolean(tenantId && data.tenant_id === tenantId);

      let verifiedByTenantAuth = false;
      const checkTenantOrAdminAuth = async () => {
        if (verifiedByTenantAuth) return true;
        if (isStandalone || !data.tenant_id) return false;
        try {
          await verifyTenantOrAdminRequest({
            req,
            targetTenantId: data.tenant_id,
            supabaseClient
          });
          verifiedByTenantAuth = true;
          return true;
        } catch (_) {
          return false;
        }
      };

      if (!isMasterKey && !hasValidInstanceApiKey && !isStandalone && !matchesTenant) {
        const authorizedByTenantKeyOrJwt = await checkTenantOrAdminAuth();
        if (!authorizedByTenantKeyOrJwt) {
          if (req.body?.method === 'sendPresenceUpdate') {
            return res.status(200).json({
              ok: false,
              skipped: true,
              message: 'Presence update ignored across tenant boundary'
            });
          }
          return res.status(404).json({ error: 'Instance not found or unauthorized' });
        }
      }

      req.params.instanceId = data.id;
      req.tenantId =
        data.tenant_id ||
        tenantId ||
        (isStandalone
          ? '00000000-0000-0000-0000-000000000000'
          : XPOINT_MASTER_TENANT_ID);

      // Se a chamada enviar `apikey`, aceita `whatsapp_instances.api_key` OU credencial autenticada do tenant dono (`companies.global_api_key` / `evolution_api_key` / JWT).
      if (apiKey && data.api_key) {
        const allowLegacyScoped = isLegacyTenantKey && (matchesTenant || isStandalone);
        if (data.api_key !== apiKey && !isMasterKey && !allowLegacyScoped) {
          const authorizedByTenantKeyOrJwt = await checkTenantOrAdminAuth();
          if (!authorizedByTenantKeyOrJwt) {
            return res.status(401).json({ error: 'Invalid API Key provided for this instance' });
          }
        }
      }
    } else {
      if (!tenantId && !isMasterKey) {
        return res.status(400).json({ error: 'x-tenant-id header missing' });
      }
      req.tenantId = tenantId || XPOINT_MASTER_TENANT_ID;
    }

    return next();
  };
}
