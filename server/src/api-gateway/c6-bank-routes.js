import express from 'express';
import crypto from 'node:crypto';
import { supabase as defaultSupabase } from '../supabase.js';
import {
  PDV_API_CONFIG_RULE_PATTERN,
  sanitizeCnpjDigits,
  normalizeFlexibleApiDate
} from '../../../src/utils/cashPdvApiHelper.mjs';
import { extractCashErrorMessage } from '../../../src/utils/cashReconciliationServiceHelper.mjs';
import {
  C6_BANK_CONFIG_RULE_PATTERN,
  normalizeC6Environment,
  inspectCertificatePair,
  encryptC6Credentials,
  decryptC6Credentials,
  testC6BankHomologation,
  fetchC6BankReports
} from './c6-bank-client.js';

function safeTimingEqual(a, b) {
  const bufA = Buffer.from(String(a || ''), 'utf8');
  const bufB = Buffer.from(String(b || ''), 'utf8');
  if (bufA.length === 0 || bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function isMasterServiceKey(candidateKey) {
  const serviceKey = String(process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  if (!candidateKey || !serviceKey) return false;
  return safeTimingEqual(candidateKey, serviceKey);
}

export function maskC6ClientId(clientId) {
  const clean = String(clientId || '').trim();
  if (!clean) return '';
  if (clean.length <= 8) return `${clean.slice(0, 2)}••••${clean.slice(-2)}`;
  return `${clean.slice(0, 8)}••••••••${clean.slice(-4)}`;
}

function sanitizeCertInfoForClient(certInfo) {
  if (!certInfo || typeof certInfo !== 'object') return null;
  return {
    subject: String(certInfo.subject || ''),
    issuer: String(certInfo.issuer || ''),
    validFrom: String(certInfo.validFrom || ''),
    validTo: String(certInfo.validTo || ''),
    serialNumber: String(certInfo.serialNumber || ''),
    detectedEnvironment: certInfo.detectedEnvironment === 'production' ? 'production' : 'sandbox',
    embeddedCnpj: String(certInfo.embeddedCnpj || '')
  };
}

/**
 * Monta visão segura para o cliente frontend — JAMAIS expõe `clientSecret`, `keyPem`, `certPem` ou tokens/senhas PayGo.
 */
export function buildRedactedC6Config(stored = null) {
  const src = stored && typeof stored === 'object' ? stored : {};
  const clientId = String(src.clientId || '').trim();
  const hasClientSecret = Boolean(src.clientSecret && String(src.clientSecret).trim());
  const hasCertificate = Boolean(
    src.certPem && String(src.certPem).trim() && src.keyPem && String(src.keyPem).trim()
  );
  const certInfo = sanitizeCertInfoForClient(src.certInfo);
  const environment = normalizeC6Environment(
    src.environment,
    certInfo?.detectedEnvironment || 'sandbox'
  );
  const paygoCfg = src.paygoConfig && typeof src.paygoConfig === 'object' ? src.paygoConfig : {};
  const hasPaygoToken = Boolean(
    (paygoCfg.token && String(paygoCfg.token).trim()) ||
      (paygoCfg.email && String(paygoCfg.email).trim() && paygoCfg.password && String(paygoCfg.password).trim())
  );

  return {
    configured: Boolean(clientId && hasClientSecret && hasCertificate),
    enabled: src.enabled !== undefined ? Boolean(src.enabled) : true,
    environment,
    clientId,
    clientIdMasked: maskC6ClientId(clientId),
    hasClientSecret,
    hasCertificate,
    certInfo,
    accountId: String(src.accountId || '').trim(),
    cnpj: String(src.cnpj || certInfo?.embeddedCnpj || '').trim(),
    hasPaygoToken,
    paygoEnvironment: normalizeC6Environment(paygoCfg.environment, environment),
    lastSyncAt: src.lastSyncAt || null,
    lastTestAt: src.lastTestAt || null,
    lastTestOk: typeof src.lastTestOk === 'boolean' ? src.lastTestOk : null
  };
}

async function verifyUserJwtBelongsToTenant(dbClient, jwt, targetTenantId) {
  if (!jwt || !dbClient?.auth || typeof dbClient.auth.getUser !== 'function') {
    return { validJwt: false, authorizedForTenant: false };
  }

  try {
    const { data, error } = await dbClient.auth.getUser(jwt);
    const user = data?.user;
    const email = String(user?.email || '').trim().toLowerCase();
    if (error || !user || !email) {
      return { validJwt: false, authorizedForTenant: false };
    }

    const metaRole = String(user.app_metadata?.role || user.user_metadata?.role || '').toLowerCase();
    if (metaRole === 'superadmin' || metaRole === 'super_admin') {
      return { validJwt: true, authorizedForTenant: true, email };
    }

    for (const tbl of ['companies', 'tenants']) {
      try {
        const { data: cRow } = await dbClient
          .from(tbl)
          .select('id, email')
          .eq('id', targetTenantId)
          .maybeSingle();
        if (cRow?.email && String(cRow.email).trim().toLowerCase() === email) {
          return { validJwt: true, authorizedForTenant: true, email };
        }
      } catch {
        // Continua verificação em tabelas secundárias
      }
    }

    try {
      const { data: tuRows } = await dbClient.from('tenant_users').select('*');
      if (Array.isArray(tuRows)) {
        const matched = tuRows.find((tu) => {
          if (!tu || String(tu.email || '').trim().toLowerCase() !== email) return false;
          const role = String(tu.role || '').toLowerCase();
          if (role === 'superadmin' || role === 'super_admin' || tu.is_super_admin === true) return true;
          if (tu.tenant_id === targetTenantId) return true;
          if (Array.isArray(tu.allowed_companies) && tu.allowed_companies.includes(targetTenantId)) return true;
          return false;
        });
        if (matched) {
          return { validJwt: true, authorizedForTenant: true, email };
        }
      }
    } catch {
      // Continua
    }

    if (user.id) {
      try {
        const { data: prof } = await dbClient
          .from('profiles')
          .select('id, role, is_super_admin')
          .eq('id', user.id)
          .maybeSingle();
        const pRole = String(prof?.role || '').toLowerCase();
        if (pRole === 'superadmin' || pRole === 'super_admin' || prof?.is_super_admin === true) {
          return { validJwt: true, authorizedForTenant: true, email };
        }
      } catch {
        // Ignora se tabela profiles não existir no mock
      }
    }

    return { validJwt: true, authorizedForTenant: false, email };
  } catch {
    return { validJwt: false, authorizedForTenant: false };
  }
}

async function authorizeC6TenantRequest(req, res, dbClient) {
  const queryTenantId = String(req.query?.tenantId || req.query?.tenant_id || '').trim();
  const bodyTenantId = String(req.body?.tenantId || req.body?.tenant_id || '').trim();
  const headerTenantId = String(req.headers['x-tenant-id'] || '').trim();

  const tenantId = bodyTenantId || queryTenantId || headerTenantId;
  if (!tenantId) {
    res.status(400).json({
      ok: false,
      error_code: 'MISSING_TENANT_ID',
      error: 'O parâmetro tenantId é obrigatório para operações mTLS do C6 Bank.'
    });
    return null;
  }

  if (headerTenantId && headerTenantId !== tenantId) {
    res.status(403).json({
      ok: false,
      error_code: 'FORBIDDEN_TENANT_MISMATCH',
      error: 'Conflito entre o cabeçalho x-tenant-id e o tenantId informado.'
    });
    return null;
  }

  if (bodyTenantId && queryTenantId && bodyTenantId !== queryTenantId) {
    res.status(403).json({
      ok: false,
      error_code: 'FORBIDDEN_TENANT_MISMATCH',
      error: 'Conflito entre tenantId da URL e tenantId do corpo da requisição.'
    });
    return null;
  }

  const rawAuth = String(req.headers['authorization'] || '');
  const bearerToken = rawAuth.startsWith('Bearer ') ? rawAuth.slice(7).trim() : '';
  const headerApiKey = String(
    req.headers['x-api-key'] || req.headers['apikey'] || req.query?.api_key || req.body?.api_key || ''
  ).trim();

  if (!bearerToken && !headerApiKey) {
    res.status(401).json({
      ok: false,
      error_code: 'MISSING_AUTH',
      error: 'Autenticação obrigatória. Envie Authorization: Bearer <JWT> ou x-api-key da empresa.'
    });
    return null;
  }

  // 1. Master Service Role Key (nunca aceita VITE_EVOLUTION_GLOBAL_API_KEY)
  if (isMasterServiceKey(bearerToken) || isMasterServiceKey(headerApiKey)) {
    return { tenantId, via: 'master' };
  }

  // 2. Supabase User Bearer JWT
  let sawValidUnauthorizedJwt = false;
  if (bearerToken && !bearerToken.startsWith('xpt_cash_live_')) {
    const jwtCheck = await verifyUserJwtBelongsToTenant(dbClient, bearerToken, tenantId);
    if (jwtCheck.validJwt) {
      if (jwtCheck.authorizedForTenant) {
        return { tenantId, via: 'jwt', email: jwtCheck.email };
      }
      sawValidUnauthorizedJwt = true;
    }
  }

  // 3. Chave de API do Tenant (PDV_API_CONFIG_RULE_PATTERN)
  const candidateApiKey = headerApiKey || bearerToken;
  if (candidateApiKey) {
    const { data: tenantKeyRows, error: tkErr } = await dbClient
      .from('cash_reconciliation_rules')
      .select('id, tenant_id, target_value, is_active')
      .eq('tenant_id', tenantId)
      .eq('pattern', PDV_API_CONFIG_RULE_PATTERN);

    if (!tkErr && Array.isArray(tenantKeyRows)) {
      for (const row of tenantKeyRows) {
        if (!row || row.is_active === false) continue;
        try {
          const parsed = JSON.parse(String(row.target_value || '{}'));
          if (parsed?.key && safeTimingEqual(parsed.key, candidateApiKey)) {
            if (parsed.enabled === false) {
              res.status(403).json({
                ok: false,
                error_code: 'API_DISABLED',
                error: 'A chave de API PDV desta empresa está desativada.'
              });
              return null;
            }
            return { tenantId, via: 'api_key' };
          }
        } catch {
          // Ignora JSON inválido
        }
      }
    }

    // Verifica se a chave pertence a outro tenant para devolver 403 explícito
    try {
      const { data: allKeyRows } = await dbClient
        .from('cash_reconciliation_rules')
        .select('tenant_id, target_value, is_active')
        .eq('pattern', PDV_API_CONFIG_RULE_PATTERN);
      if (Array.isArray(allKeyRows)) {
        for (const row of allKeyRows) {
          if (!row || row.is_active === false || row.tenant_id === tenantId) continue;
          try {
            const parsed = JSON.parse(String(row.target_value || '{}'));
            if (parsed?.key && safeTimingEqual(parsed.key, candidateApiKey)) {
              res.status(403).json({
                ok: false,
                error_code: 'FORBIDDEN_TENANT_MISMATCH',
                error: 'Esta chave de API pertence a outra empresa e não tem permissão para este tenantId.'
              });
              return null;
            }
          } catch {
            // Ignora
          }
        }
      }
    } catch {
      // Ignora erro secundário
    }
  }

  if (sawValidUnauthorizedJwt) {
    res.status(403).json({
      ok: false,
      error_code: 'FORBIDDEN_TENANT_MISMATCH',
      error: 'Usuário autenticado não possui permissão para acessar as credenciais C6 Bank desta empresa.'
    });
    return null;
  }

  res.status(401).json({
    ok: false,
    error_code: 'UNAUTHORIZED',
    error: 'Credencial de autenticação inválida.'
  });
  return null;
}

async function loadTenantC6ConfigFromDb(dbClient, tenantId) {
  const { data: rows, error } = await dbClient
    .from('cash_reconciliation_rules')
    .select('id, tenant_id, rule_type, pattern, target_value, is_active, created_at, updated_at')
    .eq('tenant_id', tenantId)
    .eq('pattern', C6_BANK_CONFIG_RULE_PATTERN)
    .order('created_at', { ascending: false })
    .limit(5);

  if (error) throw error;

  const activeRow = Array.isArray(rows)
    ? rows.find((r) => r && r.tenant_id === tenantId && r.is_active !== false) || rows.find((r) => r && r.tenant_id === tenantId) || null
    : null;

  if (!activeRow || !activeRow.target_value) {
    return { ruleRow: activeRow, storedConfig: null };
  }

  const decrypted = decryptC6Credentials(activeRow.target_value);
  return { ruleRow: activeRow, storedConfig: decrypted };
}

async function saveTenantC6ConfigToDb(dbClient, tenantId, existingRuleRow, configPayload) {
  const encryptedValue = encryptC6Credentials(configPayload);
  const noteText = 'Configuração Criptografada C6 Bank mTLS (AES-256-GCM)';

  if (existingRuleRow?.id) {
    const { error: updErr } = await dbClient
      .from('cash_reconciliation_rules')
      .update({
        target_value: encryptedValue,
        is_active: true,
        notes: noteText
      })
      .eq('id', existingRuleRow.id)
      .eq('tenant_id', tenantId);
    if (updErr) throw updErr;
    return existingRuleRow.id;
  }

  const { data: inserted, error: insErr } = await dbClient
    .from('cash_reconciliation_rules')
    .insert({
      tenant_id: tenantId,
      rule_type: 'engine_setting',
      pattern: C6_BANK_CONFIG_RULE_PATTERN,
      target_value: encryptedValue,
      source_origin: 'user',
      is_active: true,
      notes: noteText
    })
    .select('id')
    .single();

  if (insErr) throw insErr;
  return inserted?.id || null;
}

function mergePaygoSubConfig(existingPaygo = null, incomingPaygo = null) {
  const prev = existingPaygo && typeof existingPaygo === 'object' ? existingPaygo : {};
  if (!incomingPaygo || typeof incomingPaygo !== 'object') {
    return { ...prev };
  }
  if (incomingPaygo.clear === true) {
    return {};
  }
  return {
    environment: incomingPaygo.environment
      ? normalizeC6Environment(incomingPaygo.environment, prev.environment || 'sandbox')
      : prev.environment || 'sandbox',
    token:
      incomingPaygo.token !== undefined && String(incomingPaygo.token).trim() !== ''
        ? String(incomingPaygo.token).trim()
        : prev.token || '',
    email:
      incomingPaygo.email !== undefined
        ? String(incomingPaygo.email).trim()
        : prev.email || '',
    password:
      incomingPaygo.password !== undefined && String(incomingPaygo.password).trim() !== ''
        ? String(incomingPaygo.password).trim()
        : prev.password || '',
    merchantCnpj:
      incomingPaygo.merchantCnpj !== undefined
        ? sanitizeCnpjDigits(incomingPaygo.merchantCnpj)
        : prev.merchantCnpj || ''
  };
}

function resolveEffectiveCredentials(savedConfig, inlineSource = {}) {
  const saved = savedConfig && typeof savedConfig === 'object' ? savedConfig : {};
  const inline = inlineSource && typeof inlineSource === 'object' ? inlineSource : {};

  const pickNonEmpty = (inlineVal, savedVal) => {
    if (inlineVal !== undefined && inlineVal !== null && String(inlineVal).trim() !== '') {
      return String(inlineVal).trim();
    }
    return String(savedVal || '').trim();
  };

  const certPem = pickNonEmpty(inline.certPem, saved.certPem);
  const keyPem = pickNonEmpty(inline.keyPem, saved.keyPem);
  const clientId = pickNonEmpty(inline.clientId, saved.clientId);
  const clientSecret = pickNonEmpty(inline.clientSecret, saved.clientSecret);
  const accountId = inline.accountId !== undefined ? String(inline.accountId || '').trim() : String(saved.accountId || '').trim();
  const cnpj = inline.cnpj !== undefined && String(inline.cnpj).trim() !== ''
    ? sanitizeCnpjDigits(inline.cnpj)
    : sanitizeCnpjDigits(saved.cnpj || saved.certInfo?.embeddedCnpj || '');
  const environment = inline.environment
    ? normalizeC6Environment(inline.environment, saved.environment || 'sandbox')
    : normalizeC6Environment(saved.environment, saved.certInfo?.detectedEnvironment || 'sandbox');
  const paygoConfig = mergePaygoSubConfig(saved.paygoConfig, inline.paygoConfig);

  return {
    environment,
    clientId,
    clientSecret,
    certPem,
    keyPem,
    accountId,
    cnpj,
    paygoConfig
  };
}

export function createC6BankRouter({ dbClient: injectedDbClient, c6ClientOptions = {} } = {}) {
  const router = express.Router();
  const dbClient = injectedDbClient || defaultSupabase;

  const safeUpstreamOpts = {
    ...(c6ClientOptions.baseUrlOverride ? { baseUrlOverride: c6ClientOptions.baseUrlOverride } : {}),
    ...(c6ClientOptions.paygoBaseUrlOverride ? { paygoBaseUrlOverride: c6ClientOptions.paygoBaseUrlOverride } : {}),
    ...(c6ClientOptions.ca !== undefined ? { ca: c6ClientOptions.ca } : {}),
    ...(c6ClientOptions.rejectUnauthorized !== undefined
      ? { rejectUnauthorized: c6ClientOptions.rejectUnauthorized }
      : {})
  };

  /**
   * GET /api/v1/cash-reconciliation/c6/config?tenantId=...
   */
  router.get('/config', async (req, res) => {
    try {
      const authCtx = await authorizeC6TenantRequest(req, res, dbClient);
      if (!authCtx) return;

      const { storedConfig } = await loadTenantC6ConfigFromDb(dbClient, authCtx.tenantId);
      return res.json({
        ok: true,
        config: buildRedactedC6Config(storedConfig)
      });
    } catch (err) {
      console.error('[C6BankRoutes] Erro em GET /c6/config:', err?.message || err);
      return res.status(500).json({
        ok: false,
        error_code: 'C6_CONFIG_READ_ERROR',
        error: extractCashErrorMessage(err, 'Erro ao carregar configuração mTLS do C6 Bank.')
      });
    }
  });

  /**
   * POST /api/v1/cash-reconciliation/c6/config
   */
  router.post('/config', async (req, res) => {
    try {
      const authCtx = await authorizeC6TenantRequest(req, res, dbClient);
      if (!authCtx) return;

      const body = req.body || {};
      const { ruleRow, storedConfig } = await loadTenantC6ConfigFromDb(dbClient, authCtx.tenantId);
      const prev = storedConfig && typeof storedConfig === 'object' ? storedConfig : {};

      const nextCertPem =
        body.clearCertificate === true
          ? ''
          : body.certPem !== undefined && String(body.certPem).trim() !== ''
            ? String(body.certPem).trim()
            : String(prev.certPem || '');

      const nextKeyPem =
        body.clearCertificate === true
          ? ''
          : body.keyPem !== undefined && String(body.keyPem).trim() !== ''
            ? String(body.keyPem).trim()
            : String(prev.keyPem || '');

      let certInfo = prev.certInfo || null;
      if ((nextCertPem && !nextKeyPem) || (!nextCertPem && nextKeyPem)) {
        return res.status(400).json({
          ok: false,
          error_code: 'INCOMPLETE_CERTIFICATE_PAIR',
          error: 'Envie simultaneamente o certificado (.crt) e a chave privada (.key) correspondente.'
        });
      }

      if (nextCertPem && nextKeyPem) {
        try {
          certInfo = inspectCertificatePair(nextCertPem, nextKeyPem);
        } catch (certErr) {
          return res.status(400).json({
            ok: false,
            error_code: 'INVALID_CERTIFICATE_PAIR',
            error: certErr?.message || 'Certificado .crt ou chave privada .key inválidos.'
          });
        }
      } else if (body.clearCertificate === true) {
        certInfo = null;
      }

      const nextClientSecret =
        body.clearClientSecret === true
          ? ''
          : body.clientSecret !== undefined && String(body.clientSecret).trim() !== ''
            ? String(body.clientSecret).trim()
            : String(prev.clientSecret || '');

      const nextEnvironment = body.environment
        ? normalizeC6Environment(body.environment, certInfo?.detectedEnvironment || prev.environment || 'sandbox')
        : normalizeC6Environment(prev.environment, certInfo?.detectedEnvironment || 'sandbox');

      const nextCnpj =
        body.cnpj !== undefined
          ? sanitizeCnpjDigits(body.cnpj) || certInfo?.embeddedCnpj || ''
          : sanitizeCnpjDigits(prev.cnpj || certInfo?.embeddedCnpj || '');

      const mergedConfig = {
        enabled: body.enabled !== undefined ? Boolean(body.enabled) : prev.enabled !== undefined ? Boolean(prev.enabled) : true,
        environment: nextEnvironment,
        clientId: body.clientId !== undefined ? String(body.clientId || '').trim() : String(prev.clientId || ''),
        clientSecret: nextClientSecret,
        certPem: nextCertPem,
        keyPem: nextKeyPem,
        certInfo,
        accountId: body.accountId !== undefined ? String(body.accountId || '').trim() : String(prev.accountId || ''),
        cnpj: nextCnpj,
        paygoConfig: mergePaygoSubConfig(prev.paygoConfig, body.paygoConfig),
        lastSyncAt: prev.lastSyncAt || null,
        lastTestAt: prev.lastTestAt || null,
        lastTestOk: typeof prev.lastTestOk === 'boolean' ? prev.lastTestOk : null,
        updatedAt: new Date().toISOString()
      };

      await saveTenantC6ConfigToDb(dbClient, authCtx.tenantId, ruleRow, mergedConfig);

      return res.json({
        ok: true,
        config: buildRedactedC6Config(mergedConfig)
      });
    } catch (err) {
      console.error('[C6BankRoutes] Erro em POST /c6/config:', err?.message || err);
      return res.status(500).json({
        ok: false,
        error_code: 'C6_CONFIG_SAVE_ERROR',
        error: extractCashErrorMessage(err, 'Erro ao salvar configuração criptografada do C6 Bank.')
      });
    }
  });

  /**
   * POST /api/v1/cash-reconciliation/c6/test
   */
  router.post('/test', async (req, res) => {
    try {
      const authCtx = await authorizeC6TenantRequest(req, res, dbClient);
      if (!authCtx) return;

      const body = req.body || {};
      const inlinePart =
        body.inlineCredentials && typeof body.inlineCredentials === 'object'
          ? { ...body, ...body.inlineCredentials }
          : body;

      const { ruleRow, storedConfig } = await loadTenantC6ConfigFromDb(dbClient, authCtx.tenantId);
      const effective = resolveEffectiveCredentials(storedConfig, inlinePart);

      const testOutcome = await testC6BankHomologation({
        ...effective,
        ...safeUpstreamOpts
      });

      if (storedConfig && ruleRow?.id) {
        try {
          const updatedStored = {
            ...storedConfig,
            lastTestAt: new Date().toISOString(),
            lastTestOk: Boolean(testOutcome.ok)
          };
          await saveTenantC6ConfigToDb(dbClient, authCtx.tenantId, ruleRow, updatedStored);
        } catch {
          // Telemetria de teste não bloqueia retorno do diagnóstico
        }
      }

      return res.json({
        ok: Boolean(testOutcome.ok),
        environment: testOutcome.environment,
        certInfo: sanitizeCertInfoForClient(testOutcome.certInfo),
        steps: testOutcome.steps,
        message: testOutcome.message
      });
    } catch (err) {
      console.error('[C6BankRoutes] Erro em POST /c6/test:', err?.message || err);
      return res.status(500).json({
        ok: false,
        error_code: 'C6_TEST_INTERNAL_ERROR',
        error: extractCashErrorMessage(err, 'Erro interno ao testar conexão mTLS com o C6 Bank.')
      });
    }
  });

  /**
   * POST /api/v1/cash-reconciliation/c6/sync
   */
  router.post('/sync', async (req, res) => {
    try {
      const authCtx = await authorizeC6TenantRequest(req, res, dbClient);
      if (!authCtx) return;

      const body = req.body || {};
      const rawStart = String(body.startDate || body.start_date || body.referenceDate || '').trim();
      const rawEnd = String(body.endDate || body.end_date || rawStart).trim();

      const normStart = rawStart ? normalizeFlexibleApiDate(rawStart) : '';
      const normEnd = rawEnd ? normalizeFlexibleApiDate(rawEnd) : '';
      if (!normStart || !normEnd) {
        return res.status(400).json({
          ok: false,
          error_code: 'INVALID_DATE_RANGE',
          error: 'Informe startDate e endDate válidos (YYYY-MM-DD ou DD/MM/YYYY) para capturar relatórios C6-Rel.'
        });
      }

      const inlinePart =
        body.inlineCredentials && typeof body.inlineCredentials === 'object'
          ? { ...body, ...body.inlineCredentials }
          : body;

      const { ruleRow, storedConfig } = await loadTenantC6ConfigFromDb(dbClient, authCtx.tenantId);
      const effective = resolveEffectiveCredentials(storedConfig, inlinePart);

      if (!effective.clientId || !effective.clientSecret || !effective.certPem || !effective.keyPem) {
        return res.status(400).json({
          ok: false,
          error_code: 'C6_NOT_CONFIGURED',
          error:
            'Credenciais mTLS do C6 Bank incompletas. Configure Client ID, Client Secret, Certificado (.crt) e Chave Privada (.key) em C6-Rel.'
        });
      }

      const report = await fetchC6BankReports({
        ...effective,
        startDate: normStart,
        endDate: normEnd,
        ...safeUpstreamOpts
      });

      if (storedConfig && ruleRow?.id) {
        try {
          const updatedStored = {
            ...storedConfig,
            lastSyncAt: report.syncedAt
          };
          await saveTenantC6ConfigToDb(dbClient, authCtx.tenantId, ruleRow, updatedStored);
        } catch {
          // Telemetria de sync não bloqueia entrega dos arquivos capturados
        }
      }

      return res.json({
        ok: true,
        environment: report.environment,
        syncedAt: report.syncedAt,
        startDate: report.startDate,
        endDate: report.endDate,
        virtualOfxText: report.virtualOfxText,
        files: report.files,
        chargebacks: report.chargebacks,
        stats: report.stats,
        moduleStatuses: report.moduleStatuses
      });
    } catch (err) {
      console.error('[C6BankRoutes] Erro em POST /c6/sync:', err?.message || err);
      const status = Number(err?.httpStatus) === 401 || Number(err?.httpStatus) === 403 ? 502 : 500;
      return res.status(status).json({
        ok: false,
        error_code: 'C6_SYNC_ERROR',
        error: extractCashErrorMessage(err, 'Falha ao capturar relatórios C6-Rel via mTLS no C6 Bank.')
      });
    }
  });

  return router;
}

export default createC6BankRouter;
