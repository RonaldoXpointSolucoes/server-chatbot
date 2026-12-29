import crypto from 'node:crypto';
import express from 'express';
import { supabase as defaultSupabase } from '../supabase.js';
import { getUrlInfo } from '@whiskeysockets/baileys';
import { ensureResilientUrlInfo } from '../flow-runtime/url-helper.js';
import { isSafeExternalMediaUrl } from './public-rest-helpers.js';
import {
  verifyTenantOrAdminRequest,
  createAdminAuthMiddleware,
  redactCompanyRecordForClient
} from './auth-guard.js';
import defaultTicketAutoResolveManager from '../automation-worker/ticket-auto-resolve-manager.js';
import StructuredLogger, { SUBSYSTEMS } from '../telemetry/StructuredLogger.js';

const gastrofoodApiCache = new Map();
const GASTROFOOD_CACHE_TTL_MS =
  parseInt(process.env.GASTROFOOD_CACHE_TTL_SECONDS || '300', 10) * 1000;

export function buildSafeTenantSlug(name = '', id = '') {
  const base = String(name || 'tenant')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  const shortId = String(id || '')
    .replace(/[^a-zA-Z0-9]/g, '')
    .toLowerCase()
    .slice(0, 8);
  return shortId ? `${base || 'tenant'}-${shortId}` : base || 'tenant';
}

export async function ensureTenantRowForCompany({ supabaseClient, company } = {}) {
  if (!supabaseClient?.from || !company?.id) return;
  const tenantPayload = {
    id: company.id,
    name: String(company.name || '').trim() || `Empresa ${String(company.id).slice(0, 8)}`,
    slug: buildSafeTenantSlug(company.name, company.id)
  };

  try {
    const q = supabaseClient.from('tenants');
    if (typeof q.upsert === 'function') {
      await q.upsert(tenantPayload, { onConflict: 'id', ignoreDuplicates: true });
      return;
    }
    const { data: existing } = await supabaseClient
      .from('tenants')
      .select('id')
      .eq('id', company.id)
      .maybeSingle();
    if (!existing) {
      await supabaseClient.from('tenants').insert(tenantPayload);
    }
  } catch (err) {
    StructuredLogger.warn({
      subsystem: SUBSYSTEMS.SUPABASE_RLS,
      code: 'TENANT_MIRROR_SYNC_WARN',
      message: `[Admin/Companies] Aviso ao sincronizar empresa ${company.id} em public.tenants: ${err?.message || err}`,
      tenantId: company.id
    });
  }
}

async function safeExternalFetch(rawUrl, options = {}, fetchImpl = fetch, maxRedirects = 3) {
  let currentUrl = rawUrl;
  for (let hop = 0; hop <= maxRedirects; hop++) {
    const check = isSafeExternalMediaUrl(currentUrl);
    if (!check.ok) {
      throw Object.assign(new Error(`URL bloqueada por política SSRF: ${check.reason}`), {
        status: 403,
        code: 'SSRF_BLOCKED_URL'
      });
    }
    const res = await fetchImpl(check.url, {
      ...options,
      redirect: 'manual'
    });
    if ([301, 302, 303, 307, 308].includes(res.status)) {
      const location = res.headers?.get?.('location');
      if (!location) return res;
      currentUrl = new URL(location, check.url).toString();
      if (res.status === 303) {
        options = { ...options, method: 'GET', body: undefined };
      }
      continue;
    }
    return res;
  }
  throw Object.assign(new Error('Número máximo de redirecionamentos excedido.'), {
    status: 400
  });
}

function extractPatchSettingsFromBody(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return null;
  }
  if (
    body.settings &&
    typeof body.settings === 'object' &&
    !Array.isArray(body.settings) &&
    Object.keys(body).every((k) =>
      ['settings', 'tenantId', 'companyId', 'id', 'companyFields'].includes(k)
    )
  ) {
    return body.settings;
  }
  return body;
}

export function createCompanyAndCardapioRouter({
  supabaseClient = defaultSupabase,
  fetchImpl = fetch,
  ticketAutoResolveMgr = defaultTicketAutoResolveManager,
  eventProcessorClass = null,
  clearCardapioCacheFn = null,
  migrateInstanceDataFn = null
} = {}) {
  const router = express.Router();
  const requireAdminAuth = createAdminAuthMiddleware({ supabaseClient });

  // Rota de link preview com proteção contra SSRF
  router.get('/v1/utils/link-preview', async (req, res) => {
    try {
      const { url } = req.query;
      if (!url) return res.status(400).json({ error: 'Missing url parameter' });

      const safety = isSafeExternalMediaUrl(String(url));
      if (!safety.ok) {
        return res.status(403).json({ ok: false, code: 'SSRF_BLOCKED_URL', error: safety.reason });
      }

      let rawInfo;
      try {
        rawInfo = await getUrlInfo(safety.url);
      } catch {
        rawInfo = undefined;
      }
      const info = ensureResilientUrlInfo(safety.url, rawInfo);

      return res.json({
        title: info.title || null,
        description: info.description || null,
        url: info['canonical-url'] || safety.url,
        image: info.originalThumbnailUrl || null,
        jpegThumbnail: info.jpegThumbnail ? info.jpegThumbnail.toString('base64') : null
      });
    } catch (e) {
      StructuredLogger.warn({
        subsystem: SUBSYSTEMS.API_GATEWAY,
        code: 'LINK_PREVIEW_FAILED',
        message: `[link-preview] Erro ao obter visualização da URL: ${e.message}`
      });
      return res.status(500).json({ error: e.message });
    }
  });

  // Proxy seguro para testar Cardápio JSON Online (autenticado + guard SSRF estrito)
  router.post('/v1/utils/test-cardapio', async (req, res) => {
    let action = 'Teste de API';
    const { url, token, payload, method = 'POST', forceFresh = false } = req.body || {};
    let bodyObj = null;

    try {
      const auth = await verifyTenantOrAdminRequest({
        req,
        supabaseClient,
        allowAnyTenantAuth: true
      });

      if (!url || typeof url !== 'string' || !url.trim()) {
        return res.status(400).json({ ok: false, error: 'A URL do endpoint é obrigatória.' });
      }

      const safety = isSafeExternalMediaUrl(url);
      if (!safety.ok) {
        StructuredLogger.warn({
          subsystem: SUBSYSTEMS.API_GATEWAY,
          code: 'SSRF_BLOCKED_URL',
          message: `[test-cardapio] Destino bloqueado por política SSRF: ${url} (${safety.reason})`,
          tenantId: auth.tenantId || null,
          httpStatus: 403,
          details: { targetUrl: String(url).slice(0, 300), reason: safety.reason }
        });
        return res.status(403).json({
          ok: false,
          code: 'SSRF_BLOCKED_URL',
          error: safety.reason
        });
      }

      const targetUrl = safety.url;
      if (targetUrl.includes('ValidaTelefone')) action = 'Validar Cliente';
      else if (targetUrl.includes('FinalizeOrder')) action = 'Enviar Pedido';
      else if (targetUrl.includes('BnPedido')) action = 'Consultar Status';
      else if (targetUrl.includes('IniciarTransacao')) action = 'Iniciar Pix';
      else if (targetUrl.includes('CreateUserWithAuthentication')) action = 'Cadastrar Cliente';
      else if (targetUrl.includes('GetCardapioCompleto')) action = 'Buscar Cardapio';
      else if (targetUrl.includes('ConsultaCepService')) action = 'Consultar CEP';

      if (payload && method !== 'GET') {
        try {
          bodyObj = typeof payload === 'string' ? JSON.parse(payload) : payload;
        } catch {
          return res.status(400).json({ error: 'O payload enviado não é um JSON válido.' });
        }
      }

      const isCardapioReq = targetUrl.includes('GetCardapioCompleto');
      const storeId =
        bodyObj?.AGuidEstab || bodyObj?.AIdStore || bodyObj?.GuidEstab || 'default';
      const cacheKey = `gastrofood_cardapio_${storeId}`;

      if (isCardapioReq && !forceFresh && gastrofoodApiCache.has(cacheKey)) {
        const cached = gastrofoodApiCache.get(cacheKey);
        const isExpired = Date.now() - cached.timestamp > GASTROFOOD_CACHE_TTL_MS;
        if (!isExpired) {
          return res.json({
            status: cached.status || 200,
            data: cached.data,
            cached: true,
            cachedAt: new Date(cached.timestamp).toISOString()
          });
        }
      }

      const headers = { 'Content-Type': 'application/json' };
      if (token) {
        headers.Authorization = token.startsWith('Bearer ') ? token : `Bearer ${token}`;
      }

      const logTestCall = (direction, statusVal, responseData, errDetail) => {
        try {
          const parsedResponse =
            typeof responseData === 'object'
              ? responseData
              : responseData
              ? JSON.parse(responseData)
              : null;
          const hasLogicalError =
            direction === 'response' &&
            parsedResponse &&
            (parsedResponse.result === false ||
              parsedResponse.success === false ||
              parsedResponse.sucesso === false ||
              parsedResponse.error);

          let responseForLog = parsedResponse;
          if (
            (action === 'Consultar Cardápio' || action === 'Buscar Cardapio') &&
            parsedResponse
          ) {
            const gCount = parsedResponse.grupos?.length || 0;
            const pCount = parsedResponse.produtos?.length || 0;
            responseForLog = {
              summary:
                pCount > 0
                  ? `Cardápio consultado com sucesso: ${gCount} grupos, ${pCount} produtos.`
                  : 'Cardápio consultado (0 produtos cadastrados no PDV/Gastrofood deste tenant).',
              gruposCount: gCount,
              produtosCount: pCount
            };
          }

          const entry = {
            type: 'gastrofood_api',
            direction: hasLogicalError ? 'error' : direction,
            action,
            method,
            url: targetUrl,
            payload: bodyObj,
            status: hasLogicalError ? `${statusVal} FAILED` : statusVal || '',
            response: responseForLog,
            error: errDetail || (hasLogicalError ? parsedResponse : null)
          };
          console.log(`[Gastrofood API] ${JSON.stringify(entry)}`);
        } catch (_) {}
      };

      logTestCall('request');

      const fetchOptions = {
        method,
        headers,
        signal: AbortSignal.timeout(isCardapioReq ? 15000 : 25000)
      };

      if (method !== 'GET' && bodyObj) {
        fetchOptions.body = JSON.stringify(bodyObj);
      }

      const response = await safeExternalFetch(targetUrl, fetchOptions, fetchImpl);
      const status = response.status;
      const contentType = response.headers?.get?.('content-type') || '';
      const data = contentType.includes('application/json')
        ? await response.json()
        : await response.text();

      logTestCall('response', status, data);

      if (isCardapioReq && status === 200 && data) {
        const hasProducts = Array.isArray(data?.produtos) && data.produtos.length > 0;
        const hasGroups = Array.isArray(data?.grupos) && data.grupos.length > 0;

        if (hasProducts || hasGroups) {
          gastrofoodApiCache.set(cacheKey, {
            status,
            data,
            timestamp: Date.now()
          });
        } else if (gastrofoodApiCache.has(cacheKey)) {
          const validCache = gastrofoodApiCache.get(cacheKey);
          return res.json({
            status: 200,
            data: validCache.data,
            cached: true,
            stale: true,
            warning:
              'A API externa retornou 0 produtos. Servindo último cardápio válido em cache para proteger a experiência do usuário.',
            cachedAt: new Date(validCache.timestamp).toISOString()
          });
        }
      }

      return res.json({ status, data });
    } catch (e) {
      if (e?.status === 401 || e?.status === 403 || e?.status === 400) {
        return res.status(e.status).json({
          ok: false,
          ...(e.code ? { code: e.code } : {}),
          error: e.message
        });
      }

      StructuredLogger.error({
        subsystem: SUBSYSTEMS.GASTROFOOD,
        code: 'TEST_CARDAPIO_PROXY_ERROR',
        message: `[test-cardapio] Erro ao executar requisição proxy: ${e.message}`,
        details: { url: String(url || '').slice(0, 300), method, action }
      });

      const isCardapioReq = url && String(url).includes('GetCardapioCompleto');
      const storeId =
        bodyObj?.AGuidEstab || bodyObj?.AIdStore || bodyObj?.GuidEstab || 'default';
      const cacheKey = `gastrofood_cardapio_${storeId}`;
      if (isCardapioReq && gastrofoodApiCache.has(cacheKey)) {
        const stale = gastrofoodApiCache.get(cacheKey);
        return res.json({
          status: 200,
          data: stale.data,
          cached: true,
          stale: true,
          warning:
            'API externa temporariamente indisponível. Servindo último cardápio válido em cache.'
        });
      }

      return res.status(500).json({ error: e.message });
    }
  });

  // Invalida o cache em memória do cardápio de uma empresa específica (autenticado)
  router.post('/v1/utils/clear-cardapio-cache', async (req, res) => {
    try {
      const tenantId = String(req.body?.tenantId || req.headers['x-tenant-id'] || '').trim();
      await verifyTenantOrAdminRequest({
        req,
        targetTenantId: tenantId,
        supabaseClient,
        allowAdminWithoutTenant: true
      });

      if (typeof clearCardapioCacheFn === 'function') {
        clearCardapioCacheFn(tenantId || undefined);
      }
      gastrofoodApiCache.clear();

      if (tenantId) {
        const { data: company } = await supabaseClient
          .from('companies')
          .select('settings')
          .eq('id', tenantId)
          .maybeSingle();

        if (company) {
          const settings = { ...(company.settings || {}) };
          delete settings.last_cardapio_sync_time;
          await supabaseClient.from('companies').update({ settings }).eq('id', tenantId);
          await supabaseClient.from('cardapio_passos').delete().eq('tenant_id', tenantId);
          await supabaseClient.from('cardapio_opcoes').delete().eq('tenant_id', tenantId);
        }
      }

      return res.json({
        ok: true,
        success: true,
        message: `Cache do cardápio limpo para o tenant ${tenantId || 'todos'}`
      });
    } catch (e) {
      const status = Number(e?.status) || 500;
      return res.status(status).json({ ok: false, error: e.message });
    }
  });

  // GET /v1/companies/:id — autenticado por tenant/admin e com redação estrita de password
  const handleGetCompanyById = async (req, res) => {
    try {
      const id = String(req.params.id || '').trim();
      if (!id) return res.status(400).json({ ok: false, error: 'Missing company ID' });

      await verifyTenantOrAdminRequest({
        req,
        targetTenantId: id,
        supabaseClient
      });

      const { data, error } = await supabaseClient
        .from('companies')
        .select('*')
        .eq('id', id)
        .maybeSingle();

      if (error) throw error;
      if (!data) {
        return res.status(404).json({ ok: false, error: 'Empresa não encontrada.' });
      }

      return res.json(redactCompanyRecordForClient(data));
    } catch (e) {
      const status = Number(e?.status) || 500;
      if (status >= 500) {
        StructuredLogger.error({
          subsystem: SUBSYSTEMS.SUPABASE_RLS,
          code: 'COMPANY_FETCH_FAILED',
          message: `[Companies API] Erro ao carregar empresa ${req.params.id}: ${e.message}`,
          tenantId: req.params.id
        });
      }
      return res.status(status).json({ ok: false, error: e.message });
    }
  };

  router.get('/v1/companies/:id', handleGetCompanyById);
  router.get('/companies/:id', handleGetCompanyById);

  // PUT /v1/companies/:id/settings — persistência atômica segura via service-role (contorna 0-row silent drops de RLS)
  const handleUpdateCompanySettings = async (req, res) => {
    try {
      const id = String(req.params.id || '').trim();
      if (!id) return res.status(400).json({ ok: false, error: 'Missing company ID' });

      await verifyTenantOrAdminRequest({
        req,
        targetTenantId: id,
        supabaseClient
      });

      const patchSettings = extractPatchSettingsFromBody(req.body);
      if (!patchSettings || typeof patchSettings !== 'object' || Array.isArray(patchSettings)) {
        return res.status(400).json({
          ok: false,
          error: 'Payload de configurações inválido (objeto JSON obrigatório).'
        });
      }

      const { data: currentCompany, error: fetchErr } = await supabaseClient
        .from('companies')
        .select('id, name, settings')
        .eq('id', id)
        .maybeSingle();

      if (fetchErr) throw fetchErr;
      if (!currentCompany) {
        return res.status(404).json({ ok: false, error: 'Empresa não encontrada.' });
      }

      const latestSettings =
        currentCompany.settings &&
        typeof currentCompany.settings === 'object' &&
        !Array.isArray(currentCompany.settings)
          ? currentCompany.settings
          : {};

      const merged = {
        ...latestSettings,
        ...patchSettings
      };

      const allowedCompanyFields = {};
      if (req.body?.companyFields && typeof req.body.companyFields === 'object') {
        for (const key of [
          'name',
          'evolution_api_url',
          'evolution_api_key',
          'evolution_api_instance',
          'global_ai_enabled'
        ]) {
          if (req.body.companyFields[key] !== undefined) {
            allowedCompanyFields[key] = req.body.companyFields[key];
          }
        }
      }

      const { data: updatedRow, error: updateErr } = await supabaseClient
        .from('companies')
        .update({
          ...allowedCompanyFields,
          settings: merged
        })
        .eq('id', id)
        .select('id, settings')
        .maybeSingle();

      if (updateErr) throw updateErr;
      if (!updatedRow) {
        throw new Error('Nenhuma linha atualizada ao persistir configurações da empresa.');
      }

      // Garante sincronia com public.tenants para evitar split-brain de FKs
      await ensureTenantRowForCompany({
        supabaseClient,
        company: { id, name: allowedCompanyFields.name || currentCompany.name }
      });

      // Invalida caches multi-tenant dependentes de companies.settings
      try {
        ticketAutoResolveMgr?.invalidateTenantCache?.(id);
      } catch (_) {}

      try {
        const epTarget =
          eventProcessorClass ||
          (await import('../event-processor/index.js').catch(() => null))?.EventProcessor;
        epTarget?.tenantAiConfigCache?.delete?.(String(id));
      } catch (_) {}

      if (
        typeof clearCardapioCacheFn === 'function' &&
        ('cardapio_json_url' in patchSettings ||
          'cardapio_json_token' in patchSettings ||
          'link_cardapio' in patchSettings)
      ) {
        try {
          clearCardapioCacheFn(id);
        } catch (_) {}
      }

      return res.json({
        ok: true,
        id,
        settings: updatedRow.settings || merged
      });
    } catch (e) {
      const status = Number(e?.status) || 500;
      if (status >= 500) {
        StructuredLogger.error({
          subsystem: SUBSYSTEMS.SUPABASE_RLS,
          code: 'COMPANY_SETTINGS_SAVE_FAILED',
          message: `[Companies API] Falha ao salvar configurações da empresa ${req.params.id}: ${e.message}`,
          tenantId: req.params.id
        });
      }
      return res.status(status).json({ ok: false, error: e.message });
    }
  };

  router.put('/v1/companies/:id/settings', handleUpdateCompanySettings);
  router.patch('/v1/companies/:id/settings', handleUpdateCompanySettings);
  router.put('/companies/:id/settings', handleUpdateCompanySettings);
  router.patch('/companies/:id/settings', handleUpdateCompanySettings);

  // =========================================================================
  // Admin Master Routes (/v1/admin/*) — Autenticadas via requireAdminAuth
  // =========================================================================
  router.get('/v1/admin/companies', requireAdminAuth, async (req, res) => {
    try {
      const { data, error } = await supabaseClient.from('companies').select('*, plans(name)');
      if (error) throw error;
      return res.json(data);
    } catch (e) {
      return res.status(500).json({ error: e.message });
    }
  });

  router.post('/v1/admin/companies', requireAdminAuth, async (req, res) => {
    try {
      const insertPayload = {
        ...(req.body || {}),
        global_api_key: String(req.body?.global_api_key || '').trim() || crypto.randomUUID()
      };
      const { data, error } = await supabaseClient.from('companies').insert(insertPayload).select();
      if (error) throw error;
      const created = Array.isArray(data) ? data[0] : data;

      if (created?.id) {
        await ensureTenantRowForCompany({ supabaseClient, company: created });
        if (req.body?.evolution_api_instance && typeof migrateInstanceDataFn === 'function') {
          await migrateInstanceDataFn(req.body.evolution_api_instance, created.id);
        }
      }

      return res.json(created || data);
    } catch (e) {
      return res.status(500).json({ error: e.message });
    }
  });

  router.put('/v1/admin/companies/:id', requireAdminAuth, async (req, res) => {
    try {
      const companyId = req.params.id;
      const updatePayload = { ...(req.body || {}) };
      if (updatePayload.password === '[REDACTED]') {
        delete updatePayload.password;
      }

      const { data, error } = await supabaseClient
        .from('companies')
        .update(updatePayload)
        .eq('id', companyId)
        .select();
      if (error) throw error;

      const updated = Array.isArray(data) ? data[0] : data;
      await ensureTenantRowForCompany({
        supabaseClient,
        company: { id: companyId, name: updated?.name || updatePayload?.name }
      });

      if (req.body?.evolution_api_instance && typeof migrateInstanceDataFn === 'function') {
        await migrateInstanceDataFn(req.body.evolution_api_instance, companyId);
      }

      try {
        ticketAutoResolveMgr?.invalidateTenantCache?.(companyId);
      } catch (_) {}

      return res.json(data);
    } catch (e) {
      return res.status(500).json({ error: e.message });
    }
  });

  router.delete('/v1/admin/companies/:id', requireAdminAuth, async (req, res) => {
    const companyId = req.params.id;
    try {
      await supabaseClient
        .from('whatsapp_instances')
        .update({ tenant_id: '00000000-0000-0000-0000-000000000000' })
        .eq('tenant_id', companyId)
        .then(
          (r) => r,
          () => null
        );

      const { error: errUsers } = await supabaseClient
        .from('tenant_users')
        .delete()
        .eq('tenant_id', companyId);
      if (errUsers) console.warn('Aviso deletando tenant_users:', errUsers.message);

      const { error: errMessages } = await supabaseClient
        .from('messages')
        .delete()
        .eq('tenant_id', companyId);
      if (errMessages) console.warn('Aviso deletando mensagens:', errMessages.message);

      const { error: errConvs } = await supabaseClient
        .from('conversations')
        .delete()
        .eq('tenant_id', companyId);
      if (errConvs) console.warn('Aviso deletando conversas:', errConvs.message);

      const { error: errContacts } = await supabaseClient
        .from('contacts')
        .delete()
        .eq('tenant_id', companyId);
      if (errContacts) console.warn('Aviso deletando contatos:', errContacts.message);

      const { error } = await supabaseClient.from('companies').delete().eq('id', companyId);
      if (error) throw error;

      return res.json({ success: true });
    } catch (e) {
      StructuredLogger.error({
        subsystem: SUBSYSTEMS.API_GATEWAY,
        code: 'ADMIN_COMPANY_DELETE_FAILED',
        message: `[Admin/Companies] Erro ao deletar empresa ${companyId}: ${e.message}`,
        tenantId: companyId
      });
      return res.status(500).json({ error: e.message });
    }
  });

  router.get('/v1/admin/plans', requireAdminAuth, async (req, res) => {
    try {
      const { data, error } = await supabaseClient.from('plans').select('*');
      if (error) throw error;
      return res.json(data);
    } catch (e) {
      return res.status(500).json({ error: e.message });
    }
  });

  router.post('/v1/admin/plans', requireAdminAuth, async (req, res) => {
    try {
      const { data, error } = await supabaseClient.from('plans').insert(req.body).select();
      if (error) throw error;
      return res.json(data);
    } catch (e) {
      return res.status(500).json({ error: e.message });
    }
  });

  router.get('/v1/admin/economic-groups', requireAdminAuth, async (req, res) => {
    try {
      const { data, error } = await supabaseClient.from('economic_groups').select('*');
      if (error) throw error;
      return res.json(data);
    } catch (e) {
      return res.status(500).json({ error: e.message });
    }
  });

  router.post('/v1/admin/economic-groups', requireAdminAuth, async (req, res) => {
    try {
      const { data, error } = await supabaseClient
        .from('economic_groups')
        .insert(req.body)
        .select();
      if (error) throw error;
      return res.json(data);
    } catch (e) {
      return res.status(500).json({ error: e.message });
    }
  });

  router.put('/v1/admin/economic-groups/:id', requireAdminAuth, async (req, res) => {
    try {
      const { data, error } = await supabaseClient
        .from('economic_groups')
        .update(req.body)
        .eq('id', req.params.id)
        .select();
      if (error) throw error;
      return res.json(data);
    } catch (e) {
      return res.status(500).json({ error: e.message });
    }
  });

  router.delete('/v1/admin/economic-groups/:id', requireAdminAuth, async (req, res) => {
    try {
      const { error } = await supabaseClient
        .from('economic_groups')
        .delete()
        .eq('id', req.params.id);
      if (error) throw error;
      return res.json({ success: true });
    } catch (e) {
      return res.status(500).json({ error: e.message });
    }
  });

  return router;
}
