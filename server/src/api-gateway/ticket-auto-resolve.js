import express from 'express';
import crypto from 'crypto';
import { supabase as defaultSupabase } from '../supabase.js';
import defaultRealtime from '../realtime-publisher/index.js';
import defaultTicketAutoResolveManager from '../automation-worker/ticket-auto-resolve-manager.js';
import StructuredLogger, { SUBSYSTEMS } from '../telemetry/StructuredLogger.js';

const SUPER_ADMIN_EMAILS = new Set([
  'ronaldo.xpointsolucoes@gmail.com',
  'xpointsolucoes@gmail.com'
]);

function safeTimingEqual(a, b) {
  const bufA = Buffer.from(String(a || ''), 'utf8');
  const bufB = Buffer.from(String(b || ''), 'utf8');
  if (bufA.length === 0 || bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function isMasterServerKey(candidate) {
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

export async function verifyTicketAutoResolveTenantAccess({
  req,
  targetTenantId,
  supabaseClient = defaultSupabase
} = {}) {
  const tenantId = String(targetTenantId || '').trim();
  if (!tenantId) {
    throw Object.assign(new Error('tenantId é obrigatório.'), { status: 400 });
  }

  const rawAuth = String(req?.headers?.authorization || '').trim();
  const bearerToken = rawAuth.startsWith('Bearer ') ? rawAuth.slice(7).trim() : '';
  const headerApiKey = String(req?.headers?.['x-api-key'] || req?.headers?.apikey || '').trim();

  if (isMasterServerKey(bearerToken) || isMasterServerKey(headerApiKey)) {
    return { ok: true, authMethod: 'master-key', tenantId };
  }

  if (bearerToken) {
    if (!supabaseClient?.auth || typeof supabaseClient.auth.getUser !== 'function') {
      throw Object.assign(new Error('Serviço de autenticação indisponível.'), { status: 500 });
    }

    const { data, error } = await supabaseClient.auth.getUser(bearerToken);
    if (error || !data?.user) {
      throw Object.assign(new Error('Sessão expirada ou token inválido.'), { status: 401 });
    }

    const user = data.user;
    const userId = String(user.id || '').trim();
    const userEmail = String(user.email || '').trim().toLowerCase();

    if (userEmail && SUPER_ADMIN_EMAILS.has(userEmail)) {
      return { ok: true, user, authMethod: 'jwt-superadmin', tenantId };
    }

    // 1. Check `companies` ownership, allowed Google emails, and economic group
    try {
      const { data: comp } = await supabaseClient
        .from('companies')
        .select('id, email, economic_group_id, settings')
        .eq('id', tenantId)
        .maybeSingle();

      if (comp) {
        const allowedGoogle = Array.isArray(comp.settings?.allowed_google_emails)
          ? comp.settings.allowed_google_emails.map((e) => String(e || '').trim().toLowerCase())
          : [];

        if (
          (userId && comp.id === userId) ||
          (userEmail && String(comp.email || '').trim().toLowerCase() === userEmail) ||
          (userEmail && allowedGoogle.includes(userEmail))
        ) {
          return { ok: true, user, authMethod: 'jwt-company', tenantId };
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
            return { ok: true, user, authMethod: 'jwt-economic-group', tenantId };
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
        return { ok: true, user, authMethod: 'jwt-tenant', tenantId };
      }
    } catch (_) {}

    // 3. Check `tenant_users` membership / `allowed_companies` (including 1-Click Google-linked `settings.google_email`)
    try {
      const { data: tuRows } = await supabaseClient
        .from('tenant_users')
        .select('tenant_id, allowed_companies, user_id, email, settings');

      const hasTuAccess = (tuRows || []).some((tu) => {
        if (!tu) return false;
        const tuGoogleEmail = String(tu.settings?.google_email || '').trim().toLowerCase();
        const matchesUser =
          (userId && tu.user_id === userId) ||
          (userEmail && String(tu.email || '').trim().toLowerCase() === userEmail) ||
          (userEmail && tuGoogleEmail && tuGoogleEmail === userEmail);
        if (!matchesUser) return false;
        if (tu.tenant_id === tenantId) return true;
        return Array.isArray(tu.allowed_companies) && tu.allowed_companies.includes(tenantId);
      });

      if (hasTuAccess) {
        return { ok: true, user, authMethod: 'jwt-tenant-user', tenantId };
      }
    } catch (_) {}

    // 4. Check `agents` membership for the target tenant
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
        return { ok: true, user, authMethod: 'jwt-agent', tenantId };
      }
    } catch (_) {}

    throw Object.assign(
      new Error('Você não tem permissão para operar neste estabelecimento.'),
      { status: 403 }
    );
  }

  if (headerApiKey) {
    try {
      const { data: comp } = await supabaseClient
        .from('companies')
        .select('id, global_api_key, evolution_api_key')
        .eq('id', tenantId)
        .maybeSingle();

      if (
        (comp?.global_api_key && safeTimingEqual(headerApiKey, comp.global_api_key)) ||
        (comp?.evolution_api_key && safeTimingEqual(headerApiKey, comp.evolution_api_key))
      ) {
        return { ok: true, authMethod: 'tenant-api-key', tenantId };
      }
    } catch (_) {}

    throw Object.assign(new Error('Chave de API inválida para este estabelecimento.'), {
      status: 403
    });
  }

  throw Object.assign(new Error('Autenticação obrigatória para esta operação.'), { status: 401 });
}

export function createTicketAutoResolveRouter({
  supabaseClient = defaultSupabase,
  realtimeClient = defaultRealtime,
  manager = defaultTicketAutoResolveManager
} = {}) {
  const router = express.Router();

  router.post('/reload-cache', async (req, res) => {
    try {
      const tenantId = String(
        req.body?.tenantId || req.headers['x-tenant-id'] || ''
      ).trim();

      await verifyTicketAutoResolveTenantAccess({
        req,
        targetTenantId: tenantId,
        supabaseClient
      });

      manager.invalidateTenantCache(tenantId);
      return res.json({ ok: true, tenantId });
    } catch (err) {
      const status = Number(err?.status) || 500;
      if (status >= 500) {
        StructuredLogger.error({
          subsystem: SUBSYSTEMS.TICKET_AUTORESOLVE,
          code: 'TICKET_AUTORESOLVE_RELOAD_CACHE_ERROR',
          message: `[TicketAutoResolve API] Falha em /reload-cache: ${err?.message || err}`,
          tenantId: req.body?.tenantId || req.headers['x-tenant-id'] || null,
          httpStatus: status
        });
      }
      return res.status(status).json({
        ok: false,
        error: err?.message || 'Falha ao recarregar cache de auto-resolução.'
      });
    }
  });

  router.post('/sweep-now', async (req, res) => {
    try {
      const tenantId = String(
        req.body?.tenantId || req.headers['x-tenant-id'] || ''
      ).trim();

      await verifyTicketAutoResolveTenantAccess({
        req,
        targetTenantId: tenantId,
        supabaseClient
      });

      const instanceId = req.body?.instanceId
        ? String(req.body.instanceId).trim()
        : null;
      const dryRun = Boolean(req.body?.dryRun);
      const lookbackHours =
        req.body?.lookbackHours !== undefined ? req.body.lookbackHours : 72;

      const summary = await manager.runManualTenantSweep({
        tenantId,
        instanceId,
        dryRun,
        lookbackHours,
        supabaseClient,
        realtimeClient
      });

      return res.json(summary);
    } catch (err) {
      const status = Number(err?.status) || 500;
      if (status >= 500) {
        StructuredLogger.error({
          subsystem: SUBSYSTEMS.TICKET_AUTORESOLVE,
          code: 'TICKET_AUTORESOLVE_SWEEP_ERROR',
          message: `[TicketAutoResolve API] Falha em /sweep-now: ${err?.message || err}`,
          tenantId: req.body?.tenantId || req.headers['x-tenant-id'] || null,
          httpStatus: status
        });
      }
      return res.status(status).json({
        ok: false,
        error: err?.message || 'Falha ao executar varredura de auto-resolução.'
      });
    }
  });

  return router;
}

const ticketAutoResolveRoutes = createTicketAutoResolveRouter();
export default ticketAutoResolveRoutes;
