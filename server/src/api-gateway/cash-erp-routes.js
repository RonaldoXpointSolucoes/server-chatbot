import express from 'express';
import multer from 'multer';
import crypto from 'node:crypto';
import * as XLSX from 'xlsx';
import { PDFParse } from 'pdf-parse';
import { supabase as defaultSupabase } from '../supabase.js';
import {
  PDV_API_CONFIG_RULE_PATTERN,
  sanitizeCnpjDigits,
  formatCnpjMask,
  isValidCnpjFormat,
  isValidCnpjMod11,
  extractCompanyCnpj,
  parsePdvApiConfigFromRules,
  decodeIngestedFilePayload,
  normalizeFlexibleApiDate
} from '../../../src/utils/cashPdvApiHelper.mjs';
import { extractCashErrorMessage } from '../../../src/utils/cashReconciliationServiceHelper.mjs';
import { parseNfeXmlDocument } from '../../../src/utils/cashNfeXmlParser.mjs';
import {
  normalizeCatalogUnit,
  isFractionalUnit,
  normalizeProductNameForMatch,
  seedCatalogFromPdvItems,
  matchNfeItemsAgainstCatalog,
  learnSupplierMappingRule
} from '../../../src/utils/cashProductCatalogEngine.mjs';
import {
  parseInventoryExcelBuffer,
  calculatePeriodCmvSummary
} from '../../../src/utils/cashInventoryExcelParser.mjs';
import { parseAccountingDocument } from '../../../src/utils/cashAccountingPdfParser.mjs';
import {
  normalizeEmployeeNameKey,
  mergeEmployeesFromSources,
  calculateCmoOverview
} from '../../../src/utils/cashCmoEngine.mjs';

const XLSXLib = (XLSX?.read && XLSX?.SSF && XLSX?.utils) ? XLSX : (Reflect.get(XLSX, 'default') || XLSX);

export const MAX_UPLOAD_FILES = 300;
export const MAX_FILE_SIZE_BYTES = 25 * 1024 * 1024;
const DEFAULT_CMO_TARGET_PERCENT = 28;

const erpUploadMiddleware = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_FILE_SIZE_BYTES,
    files: MAX_UPLOAD_FILES
  }
}).any();

function safeTimingEqual(a, b) {
  const bufA = Buffer.from(String(a || ''), 'utf8');
  const bufB = Buffer.from(String(b || ''), 'utf8');
  if (bufA.length === 0 || bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function extractBearerToken(req) {
  const rawAuth = String(req.headers['authorization'] || '');
  return rawAuth.startsWith('Bearer ') ? rawAuth.slice(7).trim() : '';
}

function extractApiKeyFromRequest(req) {
  const bearer = extractBearerToken(req);
  const candidate =
    req.headers['x-api-key'] ||
    req.headers['apikey'] ||
    bearer ||
    req.query?.api_key ||
    req.query?.token ||
    req.body?.api_key ||
    '';
  return String(candidate || '').trim();
}

function isMasterApiKey(apiKey) {
  const serviceKey = String(process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  if (!apiKey || !serviceKey) return false;
  return safeTimingEqual(apiKey, serviceKey);
}

async function preValidateKeyExists(dbClient, apiKey) {
  if (isMasterApiKey(apiKey)) return { ok: true, isMaster: true };
  try {
    const { data, error } = await dbClient
      .from('cash_reconciliation_rules')
      .select('tenant_id, target_value, is_active')
      .eq('pattern', PDV_API_CONFIG_RULE_PATTERN);
    if (error || !Array.isArray(data)) return { ok: true, skippedDbCheck: true };

    for (const row of data) {
      if (!row || row.is_active === false) continue;
      try {
        const parsed = JSON.parse(String(row.target_value || '{}'));
        if (parsed?.key && safeTimingEqual(parsed.key, apiKey)) {
          return {
            ok: Boolean(parsed.enabled),
            enabled: Boolean(parsed.enabled),
            tenantId: row.tenant_id
          };
        }
      } catch {
        // Ignora entrada JSON corrompida
      }
    }
    return { ok: false, reason: 'INVALID_API_KEY' };
  } catch {
    return { ok: true, skippedDbCheck: true };
  }
}

/**
 * Pré-autentica uploads multipart antes de alocar buffers em memória (aceita x-api-key OU Bearer JWT).
 */
async function handleErpUpload(req, res, next, dbClient) {
  const ct = String(req.headers['content-type'] || '').toLowerCase();
  if (!ct.includes('multipart/form-data')) {
    return next();
  }

  const bearerToken = extractBearerToken(req);
  const explicitApiKey = String(
    req.headers['x-api-key'] ||
      req.headers['apikey'] ||
      req.query?.api_key ||
      req.query?.token ||
      ''
  ).trim();
  const apiKey = extractApiKeyFromRequest(req);

  if (!apiKey && !bearerToken) {
    return res.status(401).json({
      ok: false,
      error_code: 'MISSING_API_KEY',
      error: 'Autenticação obrigatória. Envie "x-api-key: <SUA_API_KEY>" ou "Authorization: Bearer <TOKEN>".'
    });
  }

  const hasUserJwtCandidate =
    Boolean(bearerToken) &&
    !bearerToken.startsWith('xpt_cash_live_') &&
    !isMasterApiKey(bearerToken);

  let preAuthenticatedByJwt = false;
  if (hasUserJwtCandidate) {
    if (dbClient?.auth && typeof dbClient.auth.getUser === 'function') {
      try {
        const { data, error } = await dbClient.auth.getUser(bearerToken);
        const email = String(data?.user?.email || '').trim();
        if (!error && email) {
          preAuthenticatedByJwt = true;
        }
      } catch {
        // Continua para fallback de API key se houver x-api-key explícito
      }
    }
    if (!preAuthenticatedByJwt && !explicitApiKey) {
      return res.status(401).json({
        ok: false,
        error_code: 'INVALID_JWT',
        error: 'Token JWT inválido ou expirado.'
      });
    }
  }

  if (!preAuthenticatedByJwt) {
    const keyStatus = await preValidateKeyExists(dbClient, apiKey);
    if (!keyStatus.ok) {
      if (keyStatus.enabled === false) {
        return res.status(403).json({
          ok: false,
          error_code: 'API_DISABLED',
          error: 'A API PDV está desativada para a empresa dona desta chave.'
        });
      }
      return res.status(401).json({
        ok: false,
        error_code: 'INVALID_API_KEY',
        error: 'Chave de API inválida.'
      });
    }
  }

  erpUploadMiddleware(req, res, (err) => {
    if (err) {
      return res.status(400).json({
        ok: false,
        error_code: 'INVALID_MULTIPART_UPLOAD',
        error: `Falha ao ler arquivos enviados em multipart/form-data: ${err.message}`
      });
    }
    return next();
  });
}

async function findCompaniesByCnpj(dbClient, cleanCnpj) {
  const masked = formatCnpjMask(cleanCnpj);
  const orClause = [
    `settings->>cnpj.eq.${cleanCnpj}`,
    `settings->>cnpj.eq.${masked}`,
    `settings->>cpf_cnpj.eq.${cleanCnpj}`,
    `settings->>cpf_cnpj.eq.${masked}`,
    `settings->>document_number.eq.${cleanCnpj}`,
    `settings->>document_number.eq.${masked}`,
    `settings->>company_cnpj.eq.${cleanCnpj}`,
    `settings->>company_cnpj.eq.${masked}`
  ].join(',');

  const matches = [];
  const seenIds = new Set();

  for (const table of ['companies', 'tenants']) {
    try {
      const baseQuery = dbClient.from(table).select('id, name, email, settings');
      const filteredQuery = typeof baseQuery.or === 'function' ? baseQuery.or(orClause) : baseQuery;
      const { data, error } = await filteredQuery;
      let rows = !error && Array.isArray(data) ? data : null;
      if (!rows) {
        const fallback = await dbClient.from(table).select('id, name, settings');
        rows = !fallback.error && Array.isArray(fallback.data) ? fallback.data : [];
      }
      for (const row of rows) {
        if (!row || seenIds.has(row.id)) continue;
        const extracted = extractCompanyCnpj(row.settings);
        const rawSettingsCnpj = sanitizeCnpjDigits(row.settings?.cnpj || '');
        if (extracted === cleanCnpj || rawSettingsCnpj === cleanCnpj) {
          seenIds.add(row.id);
          matches.push(row);
        }
      }
    } catch {
      // Continua para tabela fallback
    }
  }
  return matches;
}

async function verifyJwtBelongsToTenant(dbClient, jwt, targetTenantId, companyRow) {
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

    if (companyRow?.email && String(companyRow.email).trim().toLowerCase() === email) {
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
        // Ignora tabela secundária
      }
    }

    try {
      const { data: tuRows } = await dbClient.from('tenant_users').select('*');
      if (Array.isArray(tuRows)) {
        const matchedUser = tuRows.find((tu) => {
          if (!tu || String(tu.email || '').trim().toLowerCase() !== email) return false;
          const role = String(tu.role || '').toLowerCase();
          if (role === 'superadmin' || role === 'super_admin' || tu.is_super_admin === true) return true;
          if (tu.tenant_id === targetTenantId) return true;
          if (Array.isArray(tu.allowed_companies) && tu.allowed_companies.includes(targetTenantId)) return true;
          return false;
        });
        if (matchedUser) {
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
        // Ignora se profiles não existir
      }
    }

    return { validJwt: true, authorizedForTenant: false, email };
  } catch {
    return { validJwt: false, authorizedForTenant: false };
  }
}

async function findRuleTenantForApiKey(dbClient, apiKey) {
  if (!apiKey) return null;
  try {
    const { data, error } = await dbClient
      .from('cash_reconciliation_rules')
      .select('tenant_id, target_value, is_active')
      .eq('pattern', PDV_API_CONFIG_RULE_PATTERN);
    if (error || !Array.isArray(data)) return null;

    for (const row of data) {
      if (!row || row.is_active === false) continue;
      try {
        const parsed = JSON.parse(String(row.target_value || '{}'));
        if (parsed?.key && safeTimingEqual(parsed.key, apiKey)) {
          return {
            tenantId: row.tenant_id,
            enabled: Boolean(parsed.enabled)
          };
        }
      } catch {
        // Ignora JSON inválido
      }
    }
  } catch {
    return null;
  }
  return null;
}

async function authorizeRequestByCnpj(req, res, dbClient, rawCnpj, { allowTenantUserJwt = true } = {}) {
  const cleanCnpj = sanitizeCnpjDigits(rawCnpj);
  if (!isValidCnpjFormat(cleanCnpj)) {
    res.status(400).json({
      ok: false,
      error_code: 'INVALID_CNPJ',
      error: 'CNPJ inválido. Informe os 14 dígitos numéricos da loja (ex.: 39768487000192).'
    });
    return null;
  }

  const bearerToken = extractBearerToken(req);
  const apiKey = extractApiKeyFromRequest(req);
  const headerTenantId = String(req.headers['x-tenant-id'] || '').trim();

  if (!apiKey && (!allowTenantUserJwt || !bearerToken)) {
    res.status(401).json({
      ok: false,
      error_code: 'MISSING_API_KEY',
      error: 'Chave de API ou JWT não fornecido. Envie "x-api-key: <SUA_API_KEY>" ou "Authorization: Bearer <TOKEN>".'
    });
    return null;
  }

  const matches = await findCompaniesByCnpj(dbClient, cleanCnpj);

  if (!isValidCnpjMod11(cleanCnpj) && matches.length === 0) {
    res.status(400).json({
      ok: false,
      error_code: 'INVALID_CNPJ',
      cnpj: cleanCnpj,
      error: 'Dígito verificador do CNPJ inválido.'
    });
    return null;
  }

  if (matches.length === 0) {
    res.status(404).json({
      ok: false,
      error_code: 'CNPJ_NOT_FOUND',
      cnpj: cleanCnpj,
      error: `Nenhuma empresa cadastrada com o CNPJ ${formatCnpjMask(cleanCnpj)} (${cleanCnpj}).`
    });
    return null;
  }

  let company = matches[0];
  let matchedByKeyOwner = null;
  if (matches.length > 1) {
    if (allowTenantUserJwt && headerTenantId) {
      const exactTenant = matches.find((m) => m.id === headerTenantId);
      if (exactTenant) company = exactTenant;
    } else if (apiKey && !isMasterApiKey(apiKey)) {
      matchedByKeyOwner = await findRuleTenantForApiKey(dbClient, apiKey);
      const exactMatch = matchedByKeyOwner
        ? matches.find((m) => m.id === matchedByKeyOwner.tenantId)
        : null;
      if (exactMatch) company = exactMatch;
    } else if (allowTenantUserJwt && bearerToken && !bearerToken.startsWith('xpt_cash_live_')) {
      for (const candidate of matches) {
        const chk = await verifyJwtBelongsToTenant(dbClient, bearerToken, candidate.id, candidate);
        if (chk.validJwt && chk.authorizedForTenant) {
          company = candidate;
          break;
        }
      }
    }
  }

  const { data: ruleRows, error: rulesErr } = await dbClient
    .from('cash_reconciliation_rules')
    .select('*')
    .eq('tenant_id', company.id);

  if (rulesErr) throw rulesErr;

  const rules = Array.isArray(ruleRows) ? ruleRows : [];
  const apiConfig = parsePdvApiConfigFromRules(rules);

  if (isMasterApiKey(apiKey)) {
    return { cleanCnpj, company, rules, apiConfig, isMaster: true };
  }

  if (allowTenantUserJwt && bearerToken && !bearerToken.startsWith('xpt_cash_live_')) {
    const jwtCheck = await verifyJwtBelongsToTenant(dbClient, bearerToken, company.id, company);
    if (jwtCheck.validJwt) {
      if (
        jwtCheck.authorizedForTenant &&
        (!headerTenantId || headerTenantId === company.id)
      ) {
        return {
          cleanCnpj,
          company,
          rules,
          apiConfig,
          isMaster: false,
          viaUserJwt: true,
          userEmail: jwtCheck.email
        };
      }
      res.status(403).json({
        ok: false,
        error_code: 'FORBIDDEN_TENANT_MISMATCH',
        cnpj: cleanCnpj,
        error: 'Usuário autenticado não possui permissão para operar o CNPJ informado.'
      });
      return null;
    }
  }

  if (apiConfig.key && safeTimingEqual(apiConfig.key, apiKey)) {
    if (!apiConfig.enabled) {
      res.status(403).json({
        ok: false,
        error_code: 'API_DISABLED',
        cnpj: cleanCnpj,
        error: `A API PDV está desativada para "${company.name}". Ative em Conferência Caixa ➔ API PDV.`
      });
      return null;
    }
    return { cleanCnpj, company, rules, apiConfig, isMaster: false };
  }

  const keyOwner = matchedByKeyOwner || (await findRuleTenantForApiKey(dbClient, apiKey));
  if (keyOwner && keyOwner.tenantId !== company.id) {
    res.status(403).json({
      ok: false,
      error_code: 'FORBIDDEN_TENANT_MISMATCH',
      cnpj: cleanCnpj,
      error: 'Esta chave de API pertence a outra empresa e não tem permissão para o CNPJ informado.'
    });
    return null;
  }

  res.status(401).json({
    ok: false,
    error_code: 'INVALID_API_KEY',
    error: 'Credencial inválida para este CNPJ.'
  });
  return null;
}

const tenantErpLocks = new Map();

async function withTenantIngestLock(tenantId, taskFn) {
  const key = String(tenantId || 'default');
  const prev = tenantErpLocks.get(key) || Promise.resolve();
  let releaseCurrent;
  const currentGate = new Promise((resolve) => {
    releaseCurrent = resolve;
  });
  const chained = prev.catch(() => {}).then(() => currentGate);
  tenantErpLocks.set(key, chained);

  await prev.catch(() => {});
  try {
    return await taskFn();
  } finally {
    releaseCurrent();
    if (tenantErpLocks.get(key) === chained) {
      tenantErpLocks.delete(key);
    }
  }
}

function parseTruthyFlag(val) {
  if (val === true || val === 1) return true;
  const clean = String(val || '').trim().toLowerCase();
  return clean === 'true' || clean === '1' || clean === 'yes' || clean === 'sim';
}

function isDryRunRequest(req) {
  return (
    parseTruthyFlag(req.query?.dry_run) ||
    parseTruthyFlag(req.body?.dry_run) ||
    parseTruthyFlag(req.headers['x-dry-run'])
  );
}

function extractRequestedCnpj(req) {
  return String(
    req.params?.cnpj ||
      req.query?.cnpj ||
      req.body?.cnpj ||
      req.headers?.['x-company-cnpj'] ||
      ''
  ).trim();
}

function collectRawInputsFromRequest(req, defaultExt = 'dat') {
  const rawInputs = [];
  const body = req.body || {};

  if (Array.isArray(req.files)) {
    for (const f of req.files) {
      rawInputs.push({
        fileName: f.originalname || f.fieldname || `arquivo.${defaultExt}`,
        buffer: f.buffer
      });
    }
  }

  if (Array.isArray(body.files)) {
    for (const f of body.files) {
      if (f && typeof f === 'object') {
        rawInputs.push({
          fileName: f.fileName || f.filename || f.file_name || f.name || `arquivo.${defaultExt}`,
          contentBase64: f.contentBase64 ?? f.base64 ?? f.content_base64 ?? f.data_base64,
          contentText: f.contentText ?? f.text ?? f.content_text ?? f.xml ?? f.xmlText
        });
      }
    }
  } else if (body.xmlText || body.xml || body.contentText || body.contentBase64) {
    rawInputs.push({
      fileName: body.fileName || body.file_name || `documento.${defaultExt}`,
      contentBase64: body.contentBase64 ?? body.base64,
      contentText: body.contentText ?? body.xmlText ?? body.xml
    });
  }

  return rawInputs;
}

function toSafePgDate(raw) {
  const s = String(raw || '').trim();
  if (!s) return null;
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) {
    const iso = s.slice(0, 10);
    return normalizeFlexibleApiDate(iso) || null;
  }
  return normalizeFlexibleApiDate(s) || null;
}

function toSafePgTimestamp(raw) {
  const s = String(raw || '').trim();
  if (!s) return null;
  const parsed = Date.parse(s);
  if (!Number.isFinite(parsed)) {
    const dateOnly = toSafePgDate(s);
    return dateOnly ? `${dateOnly}T00:00:00Z` : null;
  }
  return new Date(parsed).toISOString();
}

function toSafeIntCents(val) {
  const n = Number(val);
  if (!Number.isFinite(n)) return 0;
  return Math.round(n);
}

function toSafeNumber(val, fallback = 0, decimals = 4) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Number(n.toFixed(decimals));
}

function normalizeCompetenceKey(raw) {
  const clean = String(raw || '').trim();
  if (!clean) return '';
  const ym = clean.match(/^(\d{4})[-/](\d{1,2})$/);
  if (ym) return `${ym[1]}-${ym[2].padStart(2, '0')}`;
  const my = clean.match(/^(\d{1,2})[-/](\d{4})$/);
  if (my) return `${my[2]}-${my[1].padStart(2, '0')}`;
  return clean;
}

function sha256Hex(bytesOrText) {
  const input = typeof bytesOrText === 'string'
    ? Buffer.from(bytesOrText, 'utf8')
    : Buffer.from(bytesOrText || []);
  return crypto.createHash('sha256').update(input).digest('hex');
}

function computeWeightedAvgCostCents({ prevQty, prevAvgCostCents, addedQty, addedUnitCostCents }) {
  if (addedUnitCostCents <= 0) return prevAvgCostCents || 0;
  const safePrevQty = Math.max(0, Number(prevQty || 0));
  const safeAddedQty = Math.max(0, Number(addedQty || 0));
  const safePrevAvg = Math.max(0, toSafeIntCents(prevAvgCostCents));
  if (safePrevQty <= 0 || safePrevAvg <= 0) {
    return toSafeIntCents(addedUnitCostCents);
  }
  const totalQty = safePrevQty + safeAddedQty;
  if (totalQty <= 0) return toSafeIntCents(addedUnitCostCents);
  return Math.round(((safePrevQty * safePrevAvg) + (safeAddedQty * addedUnitCostCents)) / totalQty);
}

function extractSoldItemsFromCashSessions(sessions = []) {
  const soldItems = [];
  for (const sess of sessions) {
    const snap = Array.isArray(sess?.reconciled_summary?.parsedFilesSnapshot)
      ? sess.reconciled_summary.parsedFilesSnapshot
      : [];
    for (const file of snap) {
      if (!file || file.status === 'error') continue;
      if (file.fileType === 'pdv_itens_vendidos' && Array.isArray(file.rows)) {
        for (const row of file.rows) {
          if (!row || row.isAggregateRow || !row.product) continue;
          soldItems.push({
            code: String(row.code || '').trim(),
            name: String(row.product || '').trim(),
            unit: String(row.unit || 'UN').trim() || 'UN',
            qty: Number(row.qty || 1),
            unitCents: toSafeIntCents(row.unitCents),
            totalCents: toSafeIntCents(row.totalCents),
            group: String(row.group || '').trim(),
            subGroup: String(row.subGroup || '').trim(),
            referenceDate: sess.reference_date || '',
            source: 'pdv_itens_vendidos'
          });
        }
      } else if (file.fileType === 'fechamento_txt' && Array.isArray(file.summary?.soldProducts)) {
        for (const sp of file.summary.soldProducts) {
          if (!sp || !sp.name) continue;
          const qty = Number(sp.qty || 1) || 1;
          const totalCents = toSafeIntCents(sp.totalCents);
          soldItems.push({
            code: '',
            name: String(sp.name || '').trim(),
            unit: 'UN',
            qty,
            unitCents: qty > 0 ? Math.round(totalCents / qty) : totalCents,
            totalCents,
            group: '',
            subGroup: '',
            referenceDate: sess.reference_date || '',
            source: 'fechamento_txt'
          });
        }
      }
    }
  }
  return soldItems;
}

function resolveSessionRevenueCents(session) {
  if (!session || typeof session !== 'object') return 0;
  const sys = toSafeIntCents(session.system_total_cents);
  if (sys > 0) return sys;
  const sum = session.reconciled_summary || {};
  const fromSummary = toSafeIntCents(sum.systemTotalCents ?? sum.faturamentoLiquidoCents ?? sum.totals?.systemTotalCents);
  if (fromSummary > 0) return fromSummary;
  return Math.max(0, toSafeIntCents(session.real_total_cents));
}

function computeSessionsRevenueForPeriod(sessions = [], { periodStart, periodEnd, competence } = {}) {
  const normComp = normalizeCompetenceKey(competence);
  let matched = sessions.filter((s) => {
    const dt = String(s?.reference_date || '').slice(0, 10);
    if (!dt) return false;
    if (normComp && normComp.length === 7 && !normComp.endsWith('-13')) {
      return dt.slice(0, 7) === normComp;
    }
    if (periodStart && dt < periodStart) return false;
    if (periodEnd && dt > periodEnd) return false;
    return true;
  });

  if (matched.length === 0 && !normComp && !periodStart && !periodEnd) {
    matched = sessions;
  }

  return {
    sessionsCount: matched.length,
    revenueCents: matched.reduce((acc, s) => acc + resolveSessionRevenueCents(s), 0)
  };
}

async function applyNfeStockMovement({
  dbClient,
  tenantId,
  productRow,
  invoiceId,
  nItem,
  isBonification,
  qtyDelta,
  unitCostCents,
  totalCostCents,
  occurredAt,
  description,
  supplierCnpj,
  supplierName
}) {
  if (!productRow?.id || !Number.isFinite(qtyDelta) || qtyDelta <= 0) {
    return { created: false, product: productRow };
  }

  const sourceItemKey = String(nItem);
  const { data: existingMov } = await dbClient
    .from('cash_inventory_movements')
    .select('id')
    .eq('tenant_id', tenantId)
    .eq('source_type', 'nfe_item')
    .eq('source_ref_id', invoiceId)
    .eq('source_item_key', sourceItemKey)
    .maybeSingle();

  if (existingMov?.id) {
    return { created: false, product: productRow };
  }

  const movementPayload = {
    tenant_id: tenantId,
    product_id: productRow.id,
    movement_type: isBonification ? 'bonification_nfe' : 'purchase_nfe',
    source_type: 'nfe_item',
    source_ref_id: invoiceId,
    source_item_key: sourceItemKey,
    qty_delta: toSafeNumber(qtyDelta, 0, 4),
    unit_cost_cents: toSafeIntCents(unitCostCents),
    total_cost_cents: toSafeIntCents(totalCostCents),
    notes: description ? `NF-e item #${sourceItemKey}: ${description}` : `NF-e item #${sourceItemKey}`,
    occurred_at: toSafePgTimestamp(occurredAt) || new Date().toISOString()
  };

  const { error: movErr } = await dbClient
    .from('cash_inventory_movements')
    .insert(movementPayload);

  if (movErr) {
    if (movErr.code === '23505') {
      return { created: false, product: productRow };
    }
    throw movErr;
  }

  const prevQty = Number(productRow.current_stock_qty || 0);
  const nextQty = toSafeNumber(prevQty + qtyDelta, 0, 4);
  const updateFields = {
    current_stock_qty: nextQty
  };

  if (!isBonification && unitCostCents > 0) {
    updateFields.last_cost_cents = toSafeIntCents(unitCostCents);
    updateFields.avg_cost_cents = computeWeightedAvgCostCents({
      prevQty,
      prevAvgCostCents: productRow.avg_cost_cents,
      addedQty: qtyDelta,
      addedUnitCostCents: unitCostCents
    });
  }
  if (supplierCnpj && !productRow.default_supplier_cnpj) {
    updateFields.default_supplier_cnpj = supplierCnpj;
  }
  if (supplierName && !productRow.default_supplier_name) {
    updateFields.default_supplier_name = supplierName;
  }

  const { data: updatedProd, error: updErr } = await dbClient
    .from('cash_products_catalog')
    .update(updateFields)
    .eq('id', productRow.id)
    .eq('tenant_id', tenantId)
    .select('*')
    .maybeSingle();

  if (updErr) throw updErr;

  return {
    created: true,
    product: updatedProd || { ...productRow, ...updateFields }
  };
}

function buildEmployeeDossierSummary(movements = []) {
  let earnings_cents = 0;
  let discounts_cents = 0;
  let net_cents = 0;
  let fgts_cents = 0;
  let overtime_hours = 0;
  let overtime_cents = 0;
  let absences_count = 0;
  let vales_cents = 0;
  let vacation_cents = 0;
  let thirteenth_cents = 0;

  for (const m of movements) {
    const mType = String(m?.movement_type || '').toLowerCase();
    const desc = String(m?.description || '').toUpperCase();
    const earn = toSafeIntCents(m?.earnings_cents);
    const disc = toSafeIntCents(m?.discounts_cents);
    const net = toSafeIntCents(m?.net_cents);
    const fgts = toSafeIntCents(m?.fgts_cents);
    const hrs = Number(m?.reference_hours || 0);

    earnings_cents += earn;
    discounts_cents += disc;
    net_cents += net;
    fgts_cents += fgts;

    if (mType.includes('overtime') || desc.includes('HORA EXTRA') || desc.includes('H.E.')) {
      overtime_hours += hrs;
      overtime_cents += earn;
    }
    if (mType.includes('absence') || desc.includes('FALTA')) {
      absences_count += 1;
    }
    if (mType.includes('vale') || desc.includes('VALE')) {
      vales_cents += Math.max(disc, earn, net);
    }
    if (mType.includes('vacation') || desc.includes('FERIAS') || desc.includes('FÉRIAS')) {
      vacation_cents += Math.max(earn, net);
    }
    if (mType.includes('thirteenth') || mType.includes('13') || desc.includes('13O') || desc.includes('13º')) {
      thirteenth_cents += Math.max(earn, net);
    }
  }

  return {
    earnings_cents,
    discounts_cents,
    net_cents,
    fgts_cents,
    overtime_hours: toSafeNumber(overtime_hours, 0, 2),
    overtime_cents,
    absences_count,
    vales_cents,
    vacation_cents,
    thirteenth_cents,
    movements_count: movements.length
  };
}

function enrichCashSessionsForCmo(sessions = []) {
  return (Array.isArray(sessions) ? sessions : []).map((sess) => {
    if (!sess || typeof sess !== 'object') return sess;
    if (Array.isArray(sess.files) && sess.files.length > 0) return sess;
    const snap = Array.isArray(sess.reconciled_summary?.parsedFilesSnapshot)
      ? sess.reconciled_summary.parsedFilesSnapshot
      : [];
    return {
      ...sess,
      files: snap
    };
  });
}

function buildSpreadsheetTextAndRows(bytes) {
  const wb = XLSXLib.read(Buffer.from(bytes), { type: 'buffer', cellDates: false });
  const firstSheetName = wb.SheetNames?.[0];
  if (!firstSheetName) return { text: '', matrix: [], rows: [] };
  const sheet = wb.Sheets[firstSheetName];
  const matrix = XLSXLib.utils.sheet_to_json(sheet, { header: 1, defval: '' });
  const rows = XLSXLib.utils.sheet_to_json(sheet, { defval: '' });
  const text = matrix.map((row) => (Array.isArray(row) ? row.join(' | ') : '')).join('\n');
  return { text, matrix, rows };
}

/**
 * Factory do sub-roteador Express para o módulo ERP (NF-e, Catálogo, Estoque/CMV e DP/CMO).
 */
export function createCashErpRouter({ dbClient: injectedDbClient } = {}) {
  const router = express.Router();
  const dbClient = injectedDbClient || defaultSupabase;

  // =========================================================================
  // 1. NF-E XML: INGESTÃO MULTI-ARQUIVO ANTI-DUPLICIDADE & LISTAGEM
  // =========================================================================
  router.post('/nfe/ingest', (req, res, next) => void handleErpUpload(req, res, next, dbClient), async (req, res) => {
    try {
      const authCtx = await authorizeRequestByCnpj(req, res, dbClient, extractRequestedCnpj(req), {
        allowTenantUserJwt: true
      });
      if (!authCtx) return;

      const { cleanCnpj, company } = authCtx;
      const isDryRun = isDryRunRequest(req);
      const rawInputs = collectRawInputsFromRequest(req, 'xml');

      if (rawInputs.length === 0) {
        return res.status(400).json({
          ok: false,
          error_code: 'NO_FILES_PROVIDED',
          error: 'Nenhum XML de NF-e enviado. Anexe ao menos 1 arquivo em multipart ("files") ou JSON ("files[]").'
        });
      }
      if (rawInputs.length > MAX_UPLOAD_FILES) {
        return res.status(400).json({
          ok: false,
          error_code: 'TOO_MANY_FILES',
          error: `Limite máximo de ${MAX_UPLOAD_FILES} arquivos por requisição excedido.`
        });
      }

      const filesReport = [];
      const parsedDocs = [];

      for (const rawFile of rawInputs) {
        const decoded = decodeIngestedFilePayload(rawFile);
        if (!decoded.ok) {
          filesReport.push({
            fileName: decoded.fileName,
            status: 'error',
            errorMessage: decoded.error
          });
          continue;
        }
        const xmlText = decoded.textContent || Buffer.from(decoded.bytes).toString('utf8');
        const xmlHash = sha256Hex(decoded.bytes?.length ? decoded.bytes : xmlText);
        const parsed = parseNfeXmlDocument(xmlText, decoded.fileName);
        if (!parsed || !parsed.ok) {
          filesReport.push({
            fileName: decoded.fileName,
            status: 'error',
            errorMessage: parsed?.errorMessage || 'XML de NF-e inválido ou não reconhecido.'
          });
          continue;
        }
        parsedDocs.push({
          ...parsed,
          _fileName: decoded.fileName,
          _xmlHash: xmlHash
        });
      }

      if (parsedDocs.length === 0) {
        return res.status(422).json({
          ok: false,
          error_code: 'UNPROCESSABLE_FILES',
          cnpj: cleanCnpj,
          error: 'Nenhum dos arquivos XML enviados pôde ser processado como NF-e válida.',
          files: filesReport
        });
      }

      const result = await withTenantIngestLock(company.id, async () => {
        const { data: existingInvoices, error: invErr } = await dbClient
          .from('cash_nfe_invoices')
          .select('id, access_key, supplier_cnpj, serie, nfe_number, xml_hash, total_cents')
          .eq('tenant_id', company.id);
        if (invErr) throw invErr;

        const { data: catalogRows, error: catErr } = await dbClient
          .from('cash_products_catalog')
          .select('*')
          .eq('tenant_id', company.id);
        if (catErr) throw catErr;

        const { data: mappingRows, error: mapErr } = await dbClient
          .from('cash_supplier_product_mappings')
          .select('*')
          .eq('tenant_id', company.id)
          .eq('is_active', true);
        if (mapErr) throw mapErr;

        const seenAccessKeys = new Map();
        const seenFallbackKeys = new Map();
        for (const inv of existingInvoices || []) {
          if (inv?.access_key) seenAccessKeys.set(String(inv.access_key).trim(), inv);
          const sCnpj = sanitizeCnpjDigits(inv?.supplier_cnpj || '');
          const sNum = String(inv?.nfe_number || '').trim();
          const sSer = String(inv?.serie || '').trim();
          if (sCnpj && sNum) {
            seenFallbackKeys.set(`${sCnpj}|${sSer}|${sNum}`, inv);
          }
        }

        const workingCatalog = [...(catalogRows || [])].filter((p) => p && p.is_active !== false);
        const supplierMappings = Array.isArray(mappingRows) ? mappingRows : [];

        const createdInvoices = [];
        const allPersistedItems = [];
        const duplicates = [];
        let manualPendingCount = 0;
        let autoMatchedCount = 0;
        let movementsCreated = 0;

        for (const doc of parsedDocs) {
          const accessKey = String(doc.accessKey || '').trim();
          const supplierCnpj = sanitizeCnpjDigits(doc.supplier?.cnpj || '');
          const nfeNumber = String(doc.nfeNumber || '').trim();
          const serie = String(doc.serie || '').trim();
          const fallbackKey = supplierCnpj && nfeNumber ? `${supplierCnpj}|${serie}|${nfeNumber}` : '';

          const dupByKey = accessKey ? seenAccessKeys.get(accessKey) : null;
          const dupByComposite = !dupByKey && fallbackKey ? seenFallbackKeys.get(fallbackKey) : null;
          const dupExisting = dupByKey || dupByComposite;

          if (dupExisting) {
            duplicates.push({
              fileName: doc._fileName,
              access_key: accessKey,
              nfe_number: nfeNumber,
              serie,
              supplier_cnpj: supplierCnpj,
              supplier_name: doc.supplier?.name || '',
              existing_invoice_id: dupExisting.id || null,
              reason: dupByKey ? 'duplicate_access_key' : 'duplicate_supplier_serie_number'
            });
            filesReport.push({
              fileName: doc._fileName,
              status: 'duplicate',
              access_key: accessKey,
              nfe_number: nfeNumber,
              duplicate_reason: dupByKey ? 'access_key' : 'supplier_serie_number'
            });
            continue;
          }

          const matchResult = matchNfeItemsAgainstCatalog({
            nfeDoc: doc,
            catalogProducts: workingCatalog,
            supplierMappings
          });
          const matchedItems = Array.isArray(matchResult?.items) ? matchResult.items : [];

          const uniqueCfops = Array.from(
            new Set((doc.items || []).map((it) => String(it?.cfop || '').trim()).filter(Boolean))
          );
          const matchedCountInDoc = matchedItems.filter((m) => m.matchStatus === 'auto_matched').length;
          const pendingCountInDoc = matchedItems.filter((m) => m.matchStatus !== 'auto_matched').length;

          const invoicePayload = {
            tenant_id: company.id,
            access_key: accessKey,
            nfe_number: nfeNumber,
            serie,
            issue_date: toSafePgDate(doc.issueDate),
            issued_at: toSafePgTimestamp(doc.issuedAt || doc.issueDate),
            supplier_cnpj: supplierCnpj,
            supplier_name: String(doc.supplier?.name || '').trim(),
            recipient_cnpj: sanitizeCnpjDigits(doc.recipient?.cnpj || ''),
            cfop_summary: uniqueCfops.join(', '),
            products_total_cents: toSafeIntCents(doc.totals?.productsCents),
            discount_cents: toSafeIntCents(doc.totals?.discountCents),
            ipi_cents: toSafeIntCents(doc.totals?.ipiCents),
            st_cents: toSafeIntCents(doc.totals?.stCents),
            fcpst_cents: toSafeIntCents(doc.totals?.fcpstCents),
            freight_cents: toSafeIntCents(doc.totals?.freightCents),
            total_cents: toSafeIntCents(doc.totals?.invoiceTotalCents),
            bonification_cents: toSafeIntCents(doc.totals?.bonificationCents),
            installments_count: Array.isArray(doc.installments) ? doc.installments.length : 0,
            installments: Array.isArray(doc.installments) ? doc.installments : [],
            raw_summary: {
              model: doc.model || '55',
              supplier: doc.supplier || {},
              recipient: doc.recipient || {},
              totals: doc.totals || {}
            },
            file_name: doc._fileName,
            xml_hash: doc._xmlHash,
            stock_applied: !isDryRun && matchedCountInDoc > 0
          };

          if (isDryRun) {
            seenAccessKeys.set(accessKey, { id: null, access_key: accessKey });
            if (fallbackKey) seenFallbackKeys.set(fallbackKey, { id: null });
            autoMatchedCount += matchedCountInDoc;
            manualPendingCount += pendingCountInDoc;
            const dryInvoice = { id: null, ...invoicePayload, items: matchedItems };
            createdInvoices.push(dryInvoice);
            allPersistedItems.push(...matchedItems);
            filesReport.push({
              fileName: doc._fileName,
              status: 'ok',
              access_key: accessKey,
              nfe_number: nfeNumber,
              auto_matched: matchedCountInDoc,
              manual_pending: pendingCountInDoc
            });
            continue;
          }

          const { data: insertedInv, error: insInvErr } = await dbClient
            .from('cash_nfe_invoices')
            .insert(invoicePayload)
            .select('*')
            .single();

          if (insInvErr) {
            if (insInvErr.code === '23505') {
              duplicates.push({
                fileName: doc._fileName,
                access_key: accessKey,
                nfe_number: nfeNumber,
                serie,
                supplier_cnpj: supplierCnpj,
                supplier_name: doc.supplier?.name || '',
                existing_invoice_id: null,
                reason: 'duplicate_access_key'
              });
              filesReport.push({
                fileName: doc._fileName,
                status: 'duplicate',
                access_key: accessKey,
                nfe_number: nfeNumber
              });
              continue;
            }
            throw insInvErr;
          }

          seenAccessKeys.set(accessKey, insertedInv);
          if (fallbackKey) seenFallbackKeys.set(fallbackKey, insertedInv);

          const itemPayloads = matchedItems.map((m, idx) => {
            const orig = (doc.items || [])[idx] || m;
            const isAuto = m.matchStatus === 'auto_matched' && Boolean(m.matchedProductId);
            const convFactor = toSafeNumber(m.conversionFactor ?? orig.conversionFactor ?? 1, 1, 6);
            const stockDelta = toSafeNumber(
              m.stockQtyDelta ?? (Number(orig.qCom || 0) * convFactor),
              0,
              4
            );
            const unitCost = toSafeIntCents(
              m.unitCostInTargetCents ??
                (stockDelta > 0 ? Math.round(Number(orig.netTotalCents || 0) / stockDelta) : orig.effectiveUnitCostCents)
            );
            return {
              invoice_id: insertedInv.id,
              tenant_id: company.id,
              n_item: Number(orig.nItem || idx + 1),
              supplier_item_code: String(orig.cProd || m.cProd || '').trim(),
              ean: String(orig.cEAN || m.cEAN || '').trim(),
              ean_trib: String(orig.cEANTrib || m.cEANTrib || '').trim(),
              description: String(orig.xProd || m.xProd || 'Item NF-e').trim(),
              ncm: String(orig.ncm || '').trim(),
              cfop: String(orig.cfop || '').trim(),
              is_bonification: Boolean(orig.isBonification),
              commercial_unit: String(orig.uCom || '').trim().toUpperCase(),
              commercial_qty: toSafeNumber(orig.qCom, 0, 4),
              trib_unit: String(orig.uTrib || '').trim().toUpperCase(),
              trib_qty: toSafeNumber(orig.qTrib, 0, 4),
              gross_total_cents: toSafeIntCents(orig.vProdCents),
              discount_cents: toSafeIntCents(orig.vDescCents),
              tax_extra_cents: toSafeIntCents(
                Number(orig.vIpiCents || 0) +
                  Number(orig.vStCents || 0) +
                  Number(orig.vFcpStCents || 0) +
                  Number(orig.vFreteCents || 0) +
                  Number(orig.vOutroCents || 0)
              ),
              net_total_cents: toSafeIntCents(orig.netTotalCents),
              unit_cost_cents: unitCost,
              catalog_product_id: isAuto ? m.matchedProductId : null,
              conversion_factor: convFactor,
              stock_qty_delta: isAuto ? stockDelta : 0,
              match_status: isAuto ? 'auto_matched' : 'manual_pending',
              match_method: String(m.matchMethod || (isAuto ? 'auto' : 'unmatched')),
              match_confidence: toSafeNumber(m.matchConfidence, 0, 4),
              suggestions: Array.isArray(m.suggestions) ? m.suggestions : []
            };
          });

          let savedItems = [];
          if (itemPayloads.length > 0) {
            const { data: insertedItems, error: insItemsErr } = await dbClient
              .from('cash_nfe_items')
              .insert(itemPayloads)
              .select('*');
            if (insItemsErr) throw insItemsErr;
            savedItems = Array.isArray(insertedItems) ? insertedItems : [];
          }

          for (const itemRow of savedItems) {
            if (itemRow.match_status === 'auto_matched' && itemRow.catalog_product_id) {
              autoMatchedCount += 1;
              const prodIdx = workingCatalog.findIndex((p) => p.id === itemRow.catalog_product_id);
              const prodRow = prodIdx >= 0 ? workingCatalog[prodIdx] : null;
              if (prodRow) {
                const movRes = await applyNfeStockMovement({
                  dbClient,
                  tenantId: company.id,
                  productRow: prodRow,
                  invoiceId: insertedInv.id,
                  nItem: itemRow.n_item,
                  isBonification: itemRow.is_bonification,
                  qtyDelta: Number(itemRow.stock_qty_delta || 0),
                  unitCostCents: toSafeIntCents(itemRow.unit_cost_cents),
                  totalCostCents: toSafeIntCents(itemRow.net_total_cents),
                  occurredAt: insertedInv.issued_at || insertedInv.issue_date,
                  description: itemRow.description,
                  supplierCnpj,
                  supplierName: insertedInv.supplier_name
                });
                if (movRes.created) {
                  movementsCreated += 1;
                  workingCatalog[prodIdx] = movRes.product;
                }
              }
            } else if (itemRow.match_status === 'manual_pending') {
              manualPendingCount += 1;
            }
          }

          createdInvoices.push({ ...insertedInv, items: savedItems });
          allPersistedItems.push(...savedItems);
          filesReport.push({
            fileName: doc._fileName,
            status: 'ok',
            invoice_id: insertedInv.id,
            access_key: accessKey,
            nfe_number: nfeNumber,
            auto_matched: matchedCountInDoc,
            manual_pending: pendingCountInDoc
          });
        }

        const httpCode = !isDryRun && createdInvoices.length > 0 ? 201 : 200;
        return {
          httpCode,
          body: {
            ok: true,
            dry_run: isDryRun,
            cnpj: cleanCnpj,
            tenant_id: company.id,
            tenant_name: company.name,
            created_count: createdInvoices.length,
            duplicates_skipped: duplicates.length,
            auto_matched_count: autoMatchedCount,
            manual_pending_count: manualPendingCount,
            movements_created: movementsCreated,
            invoices: createdInvoices,
            duplicates,
            items: allPersistedItems,
            files: filesReport
          }
        };
      });

      return res.status(result.httpCode).json(result.body);
    } catch (err) {
      console.error('[CashErpApi] Erro em POST /nfe/ingest:', err);
      return res.status(500).json({
        ok: false,
        error_code: 'NFE_INGEST_ERROR',
        error: extractCashErrorMessage(err, 'Erro interno ao processar XMLs de NF-e.')
      });
    }
  });

  const handleGetNfe = async (req, res) => {
    try {
      const authCtx = await authorizeRequestByCnpj(req, res, dbClient, extractRequestedCnpj(req), {
        allowTenantUserJwt: true
      });
      if (!authCtx) return;

      const { cleanCnpj, company } = authCtx;
      const statusFilter = String(req.query?.status || 'all').trim().toLowerCase();
      const limit = Math.min(100, Math.max(1, Number(req.query?.limit || 50) || 50));
      const includeItems = String(req.query?.include_items || 'true').toLowerCase() !== 'false';

      const { data: invoiceRows, error: invErr } = await dbClient
        .from('cash_nfe_invoices')
        .select('*')
        .eq('tenant_id', company.id)
        .order('issue_date', { ascending: false })
        .order('created_at', { ascending: false })
        .limit(limit);
      if (invErr) throw invErr;

      const { data: itemRows, error: itemsErr } = await dbClient
        .from('cash_nfe_items')
        .select('*')
        .eq('tenant_id', company.id)
        .order('created_at', { ascending: false })
        .order('n_item', { ascending: true });
      if (itemsErr) throw itemsErr;

      const invoiceMap = new Map();
      for (const inv of invoiceRows || []) {
        invoiceMap.set(inv.id, inv);
      }

      const itemsByInvoiceId = new Map();
      const enrichedItems = (itemRows || []).map((it) => {
        const inv = invoiceMap.get(it.invoice_id);
        const enriched = {
          ...it,
          invoice_number: inv?.nfe_number || '',
          invoice_serie: inv?.serie || '',
          supplier_cnpj: inv?.supplier_cnpj || '',
          supplier_name: inv?.supplier_name || '',
          issue_date: inv?.issue_date || null,
          access_key: inv?.access_key || ''
        };
        if (!itemsByInvoiceId.has(it.invoice_id)) {
          itemsByInvoiceId.set(it.invoice_id, []);
        }
        itemsByInvoiceId.get(it.invoice_id).push(enriched);
        return enriched;
      });

      const invoices = (invoiceRows || []).map((inv) =>
        includeItems ? { ...inv, items: itemsByInvoiceId.get(inv.id) || [] } : inv
      );

      const pendingItems = enrichedItems.filter((it) => it.match_status === 'manual_pending');
      const filteredItems =
        statusFilter && statusFilter !== 'all'
          ? enrichedItems.filter((it) => it.match_status === statusFilter)
          : enrichedItems;

      return res.json({
        ok: true,
        cnpj: cleanCnpj,
        tenant_id: company.id,
        tenant_name: company.name,
        invoices,
        pending_items: pendingItems,
        items: filteredItems,
        stats: {
          invoices_count: invoices.length,
          total_cents: invoices.reduce((s, inv) => s + toSafeIntCents(inv.total_cents), 0),
          bonification_cents: invoices.reduce((s, inv) => s + toSafeIntCents(inv.bonification_cents), 0),
          total_items_count: enrichedItems.length,
          auto_matched_count: enrichedItems.filter((it) => it.match_status === 'auto_matched').length,
          manual_pending_count: pendingItems.length,
          manual_resolved_count: enrichedItems.filter((it) => it.match_status === 'manual_resolved').length,
          ignored_count: enrichedItems.filter((it) => it.match_status === 'ignored').length
        }
      });
    } catch (err) {
      console.error('[CashErpApi] Erro em GET /nfe/:cnpj:', err);
      return res.status(500).json({
        ok: false,
        error: extractCashErrorMessage(err, 'Erro ao consultar notas fiscais do tenant.')
      });
    }
  };

  router.get(['/nfe', '/nfe/:cnpj'], handleGetNfe);

  // =========================================================================
  // 2. CATÁLOGO UNIFICADO DE PRODUTOS, SYNC PDV & REGRAS DE DE-PARA
  // =========================================================================
  router.post('/products/sync-from-pdv', async (req, res) => {
    try {
      const authCtx = await authorizeRequestByCnpj(req, res, dbClient, extractRequestedCnpj(req), {
        allowTenantUserJwt: true
      });
      if (!authCtx) return;

      const { cleanCnpj, company } = authCtx;
      const isDryRun = isDryRunRequest(req);
      const sessionLimit = Math.min(120, Math.max(1, Number(req.body?.limit || req.query?.limit || 60) || 60));

      const responseBody = await withTenantIngestLock(company.id, async () => {
        const { data: sessions, error: sessErr } = await dbClient
          .from('cash_reconciliation_sessions')
          .select('id, reference_date, reconciled_summary, created_at')
          .eq('tenant_id', company.id)
          .order('reference_date', { ascending: false })
          .limit(sessionLimit);
        if (sessErr) throw sessErr;

        const { data: existingCatalog, error: catErr } = await dbClient
          .from('cash_products_catalog')
          .select('*')
          .eq('tenant_id', company.id);
        if (catErr) throw catErr;

        const soldItems = extractSoldItemsFromCashSessions(sessions || []);
        const seeded = seedCatalogFromPdvItems(soldItems, existingCatalog || [], {
          tenantId: company.id
        });
        const resultingCatalog = Array.isArray(seeded?.catalog) ? seeded.catalog : [];

        if (isDryRun) {
          return {
            ok: true,
            dry_run: true,
            cnpj: cleanCnpj,
            tenant_id: company.id,
            sessions_scanned: (sessions || []).length,
            sold_items_scanned: soldItems.length,
            created_count: Number(seeded?.createdCount || 0),
            updated_count: Number(seeded?.updatedCount || 0),
            products: resultingCatalog
          };
        }

        const existingById = new Map((existingCatalog || []).map((p) => [p.id, p]));
        const toInsert = [];
        const toUpdate = [];

        for (const item of resultingCatalog) {
          const baseUnit = normalizeCatalogUnit(item.base_unit || item.baseUnit || 'UN');
          const rowPayload = {
            tenant_id: company.id,
            pdv_codes: Array.isArray(item.pdv_codes || item.pdvCodes) ? (item.pdv_codes || item.pdvCodes) : [],
            ean_codes: Array.isArray(item.ean_codes || item.eanCodes) ? (item.ean_codes || item.eanCodes) : [],
            name: String(item.name || '').trim(),
            normalized_name: String(item.normalized_name || normalizeProductNameForMatch(item.name || '')).trim(),
            item_type: String(item.item_type || item.itemType || 'PRODUTO').trim(),
            category: item.category ? String(item.category).trim() : null,
            base_unit: baseUnit,
            allow_fractional:
              typeof item.allow_fractional === 'boolean'
                ? item.allow_fractional
                : isFractionalUnit(baseUnit),
            default_supplier_cnpj: item.default_supplier_cnpj || null,
            default_supplier_name: item.default_supplier_name || null,
            min_stock_qty: toSafeNumber(item.min_stock_qty, 0, 4),
            max_stock_qty: toSafeNumber(item.max_stock_qty, 0, 4),
            current_stock_qty: toSafeNumber(item.current_stock_qty, 0, 4),
            last_cost_cents: toSafeIntCents(item.last_cost_cents),
            avg_cost_cents: toSafeIntCents(item.avg_cost_cents),
            sale_price_cents: toSafeIntCents(item.sale_price_cents ?? item.salePriceCents),
            is_active: item.is_active !== false,
            metadata: item.metadata && typeof item.metadata === 'object' ? item.metadata : {}
          };

          if (item.id && existingById.has(item.id)) {
            toUpdate.push({ id: item.id, payload: rowPayload });
          } else {
            toInsert.push(rowPayload);
          }
        }

        const persistedProducts = [];
        if (toInsert.length > 0) {
          const { data: insertedRows, error: insErr } = await dbClient
            .from('cash_products_catalog')
            .insert(toInsert)
            .select('*');
          if (insErr) throw insErr;
          if (Array.isArray(insertedRows)) persistedProducts.push(...insertedRows);
        }

        for (const upd of toUpdate) {
          const { data: updatedRow, error: updErr } = await dbClient
            .from('cash_products_catalog')
            .update(upd.payload)
            .eq('id', upd.id)
            .eq('tenant_id', company.id)
            .select('*')
            .maybeSingle();
          if (updErr) throw updErr;
          if (updatedRow) persistedProducts.push(updatedRow);
        }

        return {
          ok: true,
          dry_run: false,
          cnpj: cleanCnpj,
          tenant_id: company.id,
          sessions_scanned: (sessions || []).length,
          sold_items_scanned: soldItems.length,
          created_count: Number(seeded?.createdCount || toInsert.length),
          updated_count: Number(seeded?.updatedCount || 0),
          products: persistedProducts.length > 0 ? persistedProducts : resultingCatalog
        };
      });

      return res.json(responseBody);
    } catch (err) {
      console.error('[CashErpApi] Erro em POST /products/sync-from-pdv:', err);
      return res.status(500).json({
        ok: false,
        error: extractCashErrorMessage(err, 'Erro ao sincronizar catálogo de produtos do PDV.')
      });
    }
  });

  router.post('/products/mappings', async (req, res) => {
    try {
      const authCtx = await authorizeRequestByCnpj(req, res, dbClient, extractRequestedCnpj(req), {
        allowTenantUserJwt: true
      });
      if (!authCtx) return;

      const { cleanCnpj, company } = authCtx;
      const body = req.body || {};
      const nfeItemId = String(body.nfe_item_id || '').trim();
      if (!nfeItemId) {
        return res.status(400).json({
          ok: false,
          error_code: 'MISSING_NFE_ITEM_ID',
          error: 'O campo nfe_item_id é obrigatório.'
        });
      }

      const result = await withTenantIngestLock(company.id, async () => {
        const { data: targetItem, error: itemErr } = await dbClient
          .from('cash_nfe_items')
          .select('*')
          .eq('id', nfeItemId)
          .eq('tenant_id', company.id)
          .maybeSingle();
        if (itemErr) throw itemErr;
        if (!targetItem) {
          return {
            httpCode: 404,
            body: {
              ok: false,
              error_code: 'NFE_ITEM_NOT_FOUND',
              error: 'Item de NF-e não encontrado para esta empresa.'
            }
          };
        }

        if (body.ignore === true) {
          const { data: ignoredItem, error: ignErr } = await dbClient
            .from('cash_nfe_items')
            .update({
              match_status: 'ignored',
              match_method: 'manual_ignored',
              match_confidence: 1
            })
            .eq('id', targetItem.id)
            .eq('tenant_id', company.id)
            .select('*')
            .maybeSingle();
          if (ignErr) throw ignErr;

          return {
            httpCode: 200,
            body: {
              ok: true,
              action: 'ignored',
              cnpj: cleanCnpj,
              tenant_id: company.id,
              product: null,
              rule: null,
              resolved_items_count: 1,
              movements_created: 0,
              resolved_item_ids: [targetItem.id],
              item: ignoredItem || targetItem
            }
          };
        }

        const { data: targetInvoice, error: invErr } = await dbClient
          .from('cash_nfe_invoices')
          .select('*')
          .eq('id', targetItem.invoice_id)
          .eq('tenant_id', company.id)
          .maybeSingle();
        if (invErr) throw invErr;

        let targetProduct = null;
        if (body.catalog_product_id) {
          const { data: foundProd, error: prodErr } = await dbClient
            .from('cash_products_catalog')
            .select('*')
            .eq('id', String(body.catalog_product_id).trim())
            .eq('tenant_id', company.id)
            .maybeSingle();
          if (prodErr) throw prodErr;
          if (!foundProd) {
            return {
              httpCode: 404,
              body: {
                ok: false,
                error_code: 'PRODUCT_NOT_FOUND',
                error: 'Produto informado em catalog_product_id não existe no catálogo da empresa.'
              }
            };
          }
          targetProduct = foundProd;
        } else if (body.create_product && typeof body.create_product === 'object') {
          const cp = body.create_product;
          const prodName = String(cp.name || targetItem.description || '').trim();
          if (!prodName) {
            return {
              httpCode: 400,
              body: {
                ok: false,
                error_code: 'INVALID_PRODUCT_NAME',
                error: 'Informe o nome do produto em create_product.name.'
              }
            };
          }
          const baseUnit = normalizeCatalogUnit(cp.base_unit || targetItem.trib_unit || targetItem.commercial_unit || 'UN');
          const eans = [];
          if (targetItem.ean && targetItem.ean !== 'SEM GTIN') eans.push(String(targetItem.ean).trim());
          if (targetItem.ean_trib && targetItem.ean_trib !== 'SEM GTIN' && !eans.includes(String(targetItem.ean_trib).trim())) {
            eans.push(String(targetItem.ean_trib).trim());
          }
          const { data: createdProd, error: cpErr } = await dbClient
            .from('cash_products_catalog')
            .insert({
              tenant_id: company.id,
              pdv_codes: Array.isArray(cp.pdv_codes) ? cp.pdv_codes : [],
              ean_codes: Array.isArray(cp.ean_codes) ? cp.ean_codes : eans,
              name: prodName,
              normalized_name: normalizeProductNameForMatch(prodName),
              item_type: String(cp.item_type || 'M. PRIMA').trim(),
              category: cp.category ? String(cp.category).trim() : null,
              base_unit: baseUnit,
              allow_fractional:
                typeof cp.allow_fractional === 'boolean' ? cp.allow_fractional : isFractionalUnit(baseUnit),
              default_supplier_cnpj: sanitizeCnpjDigits(targetInvoice?.supplier_cnpj || ''),
              default_supplier_name: String(targetInvoice?.supplier_name || '').trim() || null,
              min_stock_qty: toSafeNumber(cp.min_stock_qty, 0, 4),
              max_stock_qty: toSafeNumber(cp.max_stock_qty, 0, 4),
              current_stock_qty: toSafeNumber(cp.current_stock_qty, 0, 4),
              last_cost_cents: toSafeIntCents(cp.last_cost_cents),
              avg_cost_cents: toSafeIntCents(cp.avg_cost_cents),
              sale_price_cents: toSafeIntCents(cp.sale_price_cents),
              is_active: true,
              metadata: cp.metadata && typeof cp.metadata === 'object' ? cp.metadata : {}
            })
            .select('*')
            .single();
          if (cpErr) throw cpErr;
          targetProduct = createdProd;
        } else {
          return {
            httpCode: 400,
            body: {
              ok: false,
              error_code: 'MISSING_PRODUCT_TARGET',
              error: 'Informe catalog_product_id, create_product ou ignore: true.'
            }
          };
        }

        const customFactor = Number(body.conversion_factor);
        const ruleSpec = learnSupplierMappingRule({
          tenantId: company.id,
          supplierCnpj: sanitizeCnpjDigits(targetInvoice?.supplier_cnpj || ''),
          supplierName: targetInvoice?.supplier_name || '',
          nfeItem: {
            cProd: targetItem.supplier_item_code,
            cEAN: targetItem.ean,
            xProd: targetItem.description,
            uCom: targetItem.commercial_unit,
            qCom: targetItem.commercial_qty,
            uTrib: targetItem.trib_unit,
            qTrib: targetItem.trib_qty
          },
          catalogProduct: targetProduct,
          customConversionFactor: Number.isFinite(customFactor) && customFactor > 0 ? customFactor : undefined
        });

        const conversionFactor = toSafeNumber(
          Number.isFinite(customFactor) && customFactor > 0
            ? customFactor
            : (ruleSpec?.conversion_factor ?? ruleSpec?.conversionFactor ?? 1),
          1,
          6
        );
        const supplierCnpj = sanitizeCnpjDigits(targetInvoice?.supplier_cnpj || ruleSpec?.supplier_cnpj || '');
        const supplierItemCode = String(
          targetItem.supplier_item_code || ruleSpec?.supplier_item_code || targetItem.ean || normalizeProductNameForMatch(targetItem.description)
        ).trim();

        const rulePayload = {
          tenant_id: company.id,
          supplier_cnpj: supplierCnpj,
          supplier_name: String(targetInvoice?.supplier_name || '').trim() || null,
          supplier_item_code: supplierItemCode,
          supplier_ean: String(targetItem.ean || '').trim() || null,
          supplier_description: targetItem.description,
          supplier_unit: String(targetItem.commercial_unit || '').trim().toUpperCase() || null,
          catalog_product_id: targetProduct.id,
          conversion_factor: conversionFactor,
          target_unit: normalizeCatalogUnit(targetProduct.base_unit || 'UN'),
          confidence: 1,
          source_origin: 'manual',
          is_active: true
        };

        const { data: existingRule } = await dbClient
          .from('cash_supplier_product_mappings')
          .select('id')
          .eq('tenant_id', company.id)
          .eq('supplier_cnpj', supplierCnpj)
          .eq('supplier_item_code', supplierItemCode)
          .maybeSingle();

        let savedRule;
        if (existingRule?.id) {
          const { data: updRule, error: updRuleErr } = await dbClient
            .from('cash_supplier_product_mappings')
            .update(rulePayload)
            .eq('id', existingRule.id)
            .eq('tenant_id', company.id)
            .select('*')
            .single();
          if (updRuleErr) throw updRuleErr;
          savedRule = updRule;
        } else {
          const { data: insRule, error: insRuleErr } = await dbClient
            .from('cash_supplier_product_mappings')
            .insert(rulePayload)
            .select('*')
            .single();
          if (insRuleErr) throw insRuleErr;
          savedRule = insRule;
        }

        // Busca todos os itens pendentes com mesmo fornecedor + código para resolução retroativa
        const { data: allPendingItems, error: pendErr } = await dbClient
          .from('cash_nfe_items')
          .select('*')
          .eq('tenant_id', company.id)
          .eq('match_status', 'manual_pending');
        if (pendErr) throw pendErr;

        const { data: allTenantInvoices, error: allInvErr } = await dbClient
          .from('cash_nfe_invoices')
          .select('id, supplier_cnpj, supplier_name, issue_date, issued_at')
          .eq('tenant_id', company.id);
        if (allInvErr) throw allInvErr;

        const invById = new Map((allTenantInvoices || []).map((inv) => [inv.id, inv]));
        const itemsToResolve = [targetItem];

        for (const cand of allPendingItems || []) {
          if (!cand || cand.id === targetItem.id) continue;
          const candInv = invById.get(cand.invoice_id);
          const candSupplierCnpj = sanitizeCnpjDigits(candInv?.supplier_cnpj || '');
          const candCode = String(cand.supplier_item_code || '').trim();
          const sameSupplier = supplierCnpj && candSupplierCnpj === supplierCnpj;
          const sameCode = Boolean(targetItem.supplier_item_code) && candCode === String(targetItem.supplier_item_code).trim();
          const sameEan =
            Boolean(targetItem.ean) &&
            targetItem.ean !== 'SEM GTIN' &&
            String(cand.ean || '').trim() === String(targetItem.ean).trim();
          if (sameSupplier && (sameCode || sameEan)) {
            itemsToResolve.push(cand);
          }
        }

        let workingProduct = { ...targetProduct };
        let movementsCreated = 0;
        const resolvedItemIds = [];
        const touchedInvoiceIds = new Set();

        for (const it of itemsToResolve) {
          const itemInv = invById.get(it.invoice_id) || targetInvoice;
          const qCom = Number(it.commercial_qty || 0);
          const qtyDelta = toSafeNumber(qCom * conversionFactor, 0, 4);
          const netTotalCents = toSafeIntCents(it.net_total_cents);
          const unitCostCents = qtyDelta > 0 ? Math.round(netTotalCents / qtyDelta) : toSafeIntCents(it.unit_cost_cents);

          const { error: updItemErr } = await dbClient
            .from('cash_nfe_items')
            .update({
              catalog_product_id: workingProduct.id,
              conversion_factor: conversionFactor,
              stock_qty_delta: qtyDelta,
              unit_cost_cents: unitCostCents,
              match_status: 'manual_resolved',
              match_method: it.id === targetItem.id ? 'manual_mapping' : 'retroactive_supplier_mapping',
              match_confidence: 1
            })
            .eq('id', it.id)
            .eq('tenant_id', company.id);
          if (updItemErr) throw updItemErr;

          resolvedItemIds.push(it.id);
          if (it.invoice_id) touchedInvoiceIds.add(it.invoice_id);

          const movRes = await applyNfeStockMovement({
            dbClient,
            tenantId: company.id,
            productRow: workingProduct,
            invoiceId: it.invoice_id,
            nItem: it.n_item,
            isBonification: Boolean(it.is_bonification),
            qtyDelta,
            unitCostCents,
            totalCostCents: netTotalCents,
            occurredAt: itemInv?.issued_at || itemInv?.issue_date,
            description: it.description,
            supplierCnpj,
            supplierName: itemInv?.supplier_name
          });
          if (movRes.created) {
            movementsCreated += 1;
            workingProduct = movRes.product;
          }
        }

        for (const invId of touchedInvoiceIds) {
          await dbClient
            .from('cash_nfe_invoices')
            .update({ stock_applied: true })
            .eq('id', invId)
            .eq('tenant_id', company.id);
        }

        return {
          httpCode: 200,
          body: {
            ok: true,
            action: 'mapped',
            cnpj: cleanCnpj,
            tenant_id: company.id,
            product: workingProduct,
            rule: savedRule,
            resolved_items_count: resolvedItemIds.length,
            movements_created: movementsCreated,
            resolved_item_ids: resolvedItemIds
          }
        };
      });

      return res.status(result.httpCode).json(result.body);
    } catch (err) {
      console.error('[CashErpApi] Erro em POST /products/mappings:', err);
      return res.status(500).json({
        ok: false,
        error: extractCashErrorMessage(err, 'Erro ao salvar regra de associação de produto.')
      });
    }
  });

  const handleGetProducts = async (req, res) => {
    try {
      const authCtx = await authorizeRequestByCnpj(req, res, dbClient, extractRequestedCnpj(req), {
        allowTenantUserJwt: true
      });
      if (!authCtx) return;

      const { cleanCnpj, company } = authCtx;
      const search = String(req.query?.search || '').trim().toLowerCase();
      const itemType = String(req.query?.item_type || '').trim().toUpperCase();
      const includeMappings = String(req.query?.include_mappings || 'true').toLowerCase() !== 'false';
      const limit = Math.min(500, Math.max(1, Number(req.query?.limit || 250) || 250));

      const { data: prodRows, error: prodErr } = await dbClient
        .from('cash_products_catalog')
        .select('*')
        .eq('tenant_id', company.id)
        .order('name', { ascending: true });
      if (prodErr) throw prodErr;

      let filtered = (prodRows || []).filter((p) => p && p.is_active !== false);
      if (itemType && itemType !== 'ALL') {
        filtered = filtered.filter((p) => String(p.item_type || '').trim().toUpperCase() === itemType);
      }
      if (search) {
        filtered = filtered.filter((p) => {
          const hay = [
            p.name,
            p.normalized_name,
            p.category,
            p.default_supplier_name,
            ...(Array.isArray(p.pdv_codes) ? p.pdv_codes : []),
            ...(Array.isArray(p.ean_codes) ? p.ean_codes : [])
          ]
            .filter(Boolean)
            .join(' ')
            .toLowerCase();
          return hay.includes(search);
        });
      }

      const products = filtered.slice(0, limit);
      let mappings = [];
      if (includeMappings) {
        const { data: mapRows, error: mapErr } = await dbClient
          .from('cash_supplier_product_mappings')
          .select('*')
          .eq('tenant_id', company.id)
          .eq('is_active', true);
        if (mapErr) throw mapErr;
        mappings = mapRows || [];
      }

      return res.json({
        ok: true,
        cnpj: cleanCnpj,
        tenant_id: company.id,
        total_count: products.length,
        products,
        mappings,
        stats: {
          total_products: (prodRows || []).length,
          fractional_count: products.filter((p) => Boolean(p.allow_fractional)).length,
          low_stock_count: products.filter(
            (p) => Number(p.min_stock_qty || 0) > 0 && Number(p.current_stock_qty || 0) < Number(p.min_stock_qty || 0)
          ).length,
          mappings_count: mappings.length
        }
      });
    } catch (err) {
      console.error('[CashErpApi] Erro em GET /products/:cnpj:', err);
      return res.status(500).json({
        ok: false,
        error: extractCashErrorMessage(err, 'Erro ao listar produtos do catálogo.')
      });
    }
  };

  router.get(['/products', '/products/:cnpj'], handleGetProducts);

  router.post('/products/:cnpj', async (req, res) => {
    try {
      const authCtx = await authorizeRequestByCnpj(req, res, dbClient, extractRequestedCnpj(req), {
        allowTenantUserJwt: true
      });
      if (!authCtx) return;

      const { cleanCnpj, company } = authCtx;
      const body = req.body || {};
      const productId = body.id ? String(body.id).trim() : '';

      const result = await withTenantIngestLock(company.id, async () => {
        if (productId) {
          const { data: existing, error: lookupErr } = await dbClient
            .from('cash_products_catalog')
            .select('*')
            .eq('id', productId)
            .eq('tenant_id', company.id)
            .maybeSingle();
          if (lookupErr) throw lookupErr;
          if (!existing) {
            return {
              httpCode: 404,
              body: {
                ok: false,
                error_code: 'PRODUCT_NOT_FOUND',
                error: 'Produto não encontrado no catálogo desta empresa.'
              }
            };
          }

          const nextName = body.name !== undefined ? String(body.name).trim() : existing.name;
          if (!nextName) {
            return {
              httpCode: 400,
              body: { ok: false, error_code: 'INVALID_PRODUCT_NAME', error: 'Nome do produto inválido.' }
            };
          }
          const nextUnit = body.base_unit !== undefined ? normalizeCatalogUnit(body.base_unit) : existing.base_unit;
          const updates = {
            name: nextName,
            normalized_name: normalizeProductNameForMatch(nextName),
            item_type: body.item_type !== undefined ? String(body.item_type).trim() : existing.item_type,
            category: body.category !== undefined ? (body.category ? String(body.category).trim() : null) : existing.category,
            base_unit: nextUnit,
            allow_fractional:
              typeof body.allow_fractional === 'boolean'
                ? body.allow_fractional
                : (body.base_unit !== undefined ? isFractionalUnit(nextUnit) : existing.allow_fractional),
            pdv_codes: Array.isArray(body.pdv_codes) ? body.pdv_codes : existing.pdv_codes,
            ean_codes: Array.isArray(body.ean_codes) ? body.ean_codes : existing.ean_codes,
            default_supplier_cnpj:
              body.default_supplier_cnpj !== undefined
                ? sanitizeCnpjDigits(body.default_supplier_cnpj) || null
                : existing.default_supplier_cnpj,
            default_supplier_name:
              body.default_supplier_name !== undefined
                ? (body.default_supplier_name ? String(body.default_supplier_name).trim() : null)
                : existing.default_supplier_name,
            min_stock_qty:
              body.min_stock_qty !== undefined ? toSafeNumber(body.min_stock_qty, 0, 4) : existing.min_stock_qty,
            max_stock_qty:
              body.max_stock_qty !== undefined ? toSafeNumber(body.max_stock_qty, 0, 4) : existing.max_stock_qty,
            current_stock_qty:
              body.current_stock_qty !== undefined ? toSafeNumber(body.current_stock_qty, 0, 4) : existing.current_stock_qty,
            last_cost_cents:
              body.last_cost_cents !== undefined ? toSafeIntCents(body.last_cost_cents) : existing.last_cost_cents,
            avg_cost_cents:
              body.avg_cost_cents !== undefined ? toSafeIntCents(body.avg_cost_cents) : existing.avg_cost_cents,
            sale_price_cents:
              body.sale_price_cents !== undefined ? toSafeIntCents(body.sale_price_cents) : existing.sale_price_cents,
            is_active: body.is_active !== undefined ? Boolean(body.is_active) : existing.is_active,
            metadata: body.metadata && typeof body.metadata === 'object' ? body.metadata : existing.metadata
          };

          const { data: updated, error: updErr } = await dbClient
            .from('cash_products_catalog')
            .update(updates)
            .eq('id', productId)
            .eq('tenant_id', company.id)
            .select('*')
            .single();
          if (updErr) throw updErr;

          return {
            httpCode: 200,
            body: { ok: true, action: 'updated', cnpj: cleanCnpj, tenant_id: company.id, product: updated }
          };
        }

        const name = String(body.name || '').trim();
        if (!name) {
          return {
            httpCode: 400,
            body: { ok: false, error_code: 'INVALID_PRODUCT_NAME', error: 'O campo name é obrigatório.' }
          };
        }
        const baseUnit = normalizeCatalogUnit(body.base_unit || 'UN');
        const insertPayload = {
          tenant_id: company.id,
          pdv_codes: Array.isArray(body.pdv_codes) ? body.pdv_codes : [],
          ean_codes: Array.isArray(body.ean_codes) ? body.ean_codes : [],
          name,
          normalized_name: normalizeProductNameForMatch(name),
          item_type: String(body.item_type || 'PRODUTO').trim(),
          category: body.category ? String(body.category).trim() : null,
          base_unit: baseUnit,
          allow_fractional:
            typeof body.allow_fractional === 'boolean' ? body.allow_fractional : isFractionalUnit(baseUnit),
          default_supplier_cnpj: body.default_supplier_cnpj ? sanitizeCnpjDigits(body.default_supplier_cnpj) : null,
          default_supplier_name: body.default_supplier_name ? String(body.default_supplier_name).trim() : null,
          min_stock_qty: toSafeNumber(body.min_stock_qty, 0, 4),
          max_stock_qty: toSafeNumber(body.max_stock_qty, 0, 4),
          current_stock_qty: toSafeNumber(body.current_stock_qty, 0, 4),
          last_cost_cents: toSafeIntCents(body.last_cost_cents),
          avg_cost_cents: toSafeIntCents(body.avg_cost_cents),
          sale_price_cents: toSafeIntCents(body.sale_price_cents),
          is_active: body.is_active !== false,
          metadata: body.metadata && typeof body.metadata === 'object' ? body.metadata : {}
        };

        const { data: created, error: insErr } = await dbClient
          .from('cash_products_catalog')
          .insert(insertPayload)
          .select('*')
          .single();
        if (insErr) throw insErr;

        return {
          httpCode: 201,
          body: { ok: true, action: 'created', cnpj: cleanCnpj, tenant_id: company.id, product: created }
        };
      });

      return res.status(result.httpCode).json(result.body);
    } catch (err) {
      console.error('[CashErpApi] Erro em POST /products/:cnpj:', err);
      return res.status(500).json({
        ok: false,
        error: extractCashErrorMessage(err, 'Erro ao salvar produto no catálogo.')
      });
    }
  });

  // =========================================================================
  // 3. ESTOQUE SEMANAL EXCEL & CMV (LISTA CMV, LISTA COMPRAS & OUTLIERS)
  // =========================================================================
  router.post('/inventory/ingest', (req, res, next) => void handleErpUpload(req, res, next, dbClient), async (req, res) => {
    try {
      const authCtx = await authorizeRequestByCnpj(req, res, dbClient, extractRequestedCnpj(req), {
        allowTenantUserJwt: true
      });
      if (!authCtx) return;

      const { cleanCnpj, company } = authCtx;
      const body = req.body || {};
      const isDryRun = isDryRunRequest(req);
      const rawInputs = collectRawInputsFromRequest(req, 'xlsx');

      if (rawInputs.length === 0) {
        return res.status(400).json({
          ok: false,
          error_code: 'NO_FILES_PROVIDED',
          error: 'Nenhuma planilha de estoque/CMV enviada.'
        });
      }
      if (rawInputs.length > MAX_UPLOAD_FILES) {
        return res.status(400).json({
          ok: false,
          error_code: 'TOO_MANY_FILES',
          error: `Limite máximo de ${MAX_UPLOAD_FILES} arquivos por requisição excedido.`
        });
      }

      const explicitPeriodStart = toSafePgDate(body.period_start);
      const explicitPeriodEnd = toSafePgDate(body.period_end);
      const explicitRevenueCents =
        body.revenue_cents !== undefined && body.revenue_cents !== ''
          ? toSafeIntCents(body.revenue_cents)
          : null;
      const useAdjusted = body.use_adjusted === undefined ? true : parseTruthyFlag(body.use_adjusted);

      const filesReport = [];
      const parsedSnapshots = [];

      for (const rawFile of rawInputs) {
        const decoded = decodeIngestedFilePayload(rawFile);
        if (!decoded.ok || !decoded.bytes?.length) {
          filesReport.push({
            fileName: decoded.fileName,
            status: 'error',
            errorMessage: decoded.error || 'Arquivo inválido.'
          });
          continue;
        }
        const fileHash = sha256Hex(decoded.bytes);
        const parsed = parseInventoryExcelBuffer(Buffer.from(decoded.bytes), decoded.fileName);
        if (!parsed || !parsed.ok) {
          filesReport.push({
            fileName: decoded.fileName,
            status: 'error',
            errorMessage: parsed?.errorMessage || 'Planilha de estoque/CMV não reconhecida.'
          });
          continue;
        }
        parsedSnapshots.push({
          ...parsed,
          _fileName: decoded.fileName,
          _fileHash: fileHash
        });
      }

      if (parsedSnapshots.length === 0) {
        return res.status(422).json({
          ok: false,
          error_code: 'UNPROCESSABLE_FILES',
          cnpj: cleanCnpj,
          error: 'Nenhuma planilha de estoque/CMV pôde ser processada.',
          files: filesReport
        });
      }

      const result = await withTenantIngestLock(company.id, async () => {
        const { data: existingSnaps, error: snapErr } = await dbClient
          .from('cash_inventory_snapshots')
          .select('id, file_hash, snapshot_type, reference_date')
          .eq('tenant_id', company.id);
        if (snapErr) throw snapErr;

        const { data: cashSessions, error: sessErr } = await dbClient
          .from('cash_reconciliation_sessions')
          .select('id, reference_date, system_total_cents, real_total_cents, reconciled_summary')
          .eq('tenant_id', company.id);
        if (sessErr) throw sessErr;

        const { data: nfeInvoices, error: nfeErr } = await dbClient
          .from('cash_nfe_invoices')
          .select('id, issue_date, total_cents, bonification_cents')
          .eq('tenant_id', company.id);
        if (nfeErr) throw nfeErr;

        const { data: catalogRows, error: catErr } = await dbClient
          .from('cash_products_catalog')
          .select('*')
          .eq('tenant_id', company.id);
        if (catErr) throw catErr;

        const seenHashes = new Map((existingSnaps || []).map((s) => [s.file_hash, s]));
        const catalogByNormName = new Map();
        for (const p of catalogRows || []) {
          if (p?.normalized_name) catalogByNormName.set(p.normalized_name, p);
        }

        const createdSnapshots = [];
        const duplicates = [];
        const allAnomalies = [];
        let latestCmvSummary = null;

        for (const snap of parsedSnapshots) {
          const dup = seenHashes.get(snap._fileHash);
          if (dup) {
            duplicates.push({
              fileName: snap._fileName,
              file_hash: snap._fileHash,
              existing_snapshot_id: dup.id || null,
              reason: 'duplicate_file_hash'
            });
            filesReport.push({
              fileName: snap._fileName,
              status: 'duplicate',
              reportType: snap.reportType,
              file_hash: snap._fileHash
            });
            continue;
          }

          const pStart = explicitPeriodStart || toSafePgDate(snap.periodStart);
          const pEnd = explicitPeriodEnd || toSafePgDate(snap.periodEnd);
          const refDate = toSafePgDate(snap.referenceDate) || pEnd || pStart || new Date().toISOString().slice(0, 10);

          const revInfo =
            explicitRevenueCents !== null
              ? { revenueCents: explicitRevenueCents, sessionsCount: 0 }
              : computeSessionsRevenueForPeriod(cashSessions || [], { periodStart: pStart, periodEnd: pEnd });

          const nfePurchasesCents = (nfeInvoices || [])
            .filter((inv) => {
              const dt = String(inv?.issue_date || '').slice(0, 10);
              if (!dt) return !pStart && !pEnd;
              if (pStart && dt < pStart) return false;
              if (pEnd && dt > pEnd) return false;
              return true;
            })
            .reduce((acc, inv) => acc + toSafeIntCents(inv.total_cents), 0);

          const hasSheetPurchases = Number(snap.summary?.purchasesTotalCents || 0) > 0;
          const cmvCalc = calculatePeriodCmvSummary({
            inventorySnapshot: snap,
            nfePurchasesCents: hasSheetPurchases ? 0 : nfePurchasesCents,
            revenueCents: revInfo.revenueCents,
            useAdjusted
          });

          const snapAnomalies = Array.isArray(snap.anomalies) ? snap.anomalies : [];
          allAnomalies.push(
            ...snapAnomalies.map((a) => ({ ...a, fileName: snap._fileName, reportType: snap.reportType }))
          );

          const grossCents = toSafeIntCents(
            cmvCalc?.cmvGrossCents ?? snap.summary?.cmvGrossCents ?? snap.summary?.totalCmvCents
          );
          const adjustedCents = toSafeIntCents(
            cmvCalc?.cmvAdjustedCents ?? snap.summary?.cmvAdjustedCents ?? grossCents
          );
          const effectiveRevenueCents = toSafeIntCents(cmvCalc?.revenueCents ?? revInfo.revenueCents);
          const cmvPercent = toSafeNumber(cmvCalc?.cmvPercent ?? snap.summary?.cmvPercent, 0, 4);

          const snapshotPayload = {
            tenant_id: company.id,
            period_start: pStart,
            period_end: pEnd,
            reference_date: refDate,
            snapshot_type: String(snap.reportType || 'cmv'),
            file_name: snap._fileName,
            file_hash: snap._fileHash,
            cmv_gross_cents: grossCents,
            cmv_adjusted_cents: adjustedCents,
            revenue_cents: effectiveRevenueCents,
            cmv_percent: cmvPercent,
            anomalies_count: snapAnomalies.length,
            anomalies: snapAnomalies,
            items: Array.isArray(snap.items) ? snap.items : [],
            summary: {
              ...(snap.summary || {}),
              ...(cmvCalc || {}),
              sessionsCountForRevenue: revInfo.sessionsCount,
              nfePurchasesCents
            }
          };

          if (cmvCalc && (!latestCmvSummary || String(snap.reportType || '').includes('cmv'))) {
            latestCmvSummary = {
              ...snapshotPayload.summary,
              snapshot_type: snapshotPayload.snapshot_type,
              cmv_gross_cents: grossCents,
              cmv_adjusted_cents: adjustedCents,
              revenue_cents: snapshotPayload.revenue_cents,
              cmv_percent: cmvPercent,
              anomalies_count: snapAnomalies.length
            };
          }

          if (isDryRun) {
            seenHashes.set(snap._fileHash, { id: null });
            createdSnapshots.push({ id: null, ...snapshotPayload });
            filesReport.push({
              fileName: snap._fileName,
              status: 'ok',
              reportType: snap.reportType,
              items_count: snapshotPayload.items.length,
              anomalies_count: snapAnomalies.length
            });
            continue;
          }

          const { data: insertedSnap, error: insErr } = await dbClient
            .from('cash_inventory_snapshots')
            .insert(snapshotPayload)
            .select('*')
            .single();

          if (insErr) {
            if (insErr.code === '23505') {
              duplicates.push({
                fileName: snap._fileName,
                file_hash: snap._fileHash,
                reason: 'duplicate_file_hash'
              });
              filesReport.push({ fileName: snap._fileName, status: 'duplicate', reportType: snap.reportType });
              continue;
            }
            throw insErr;
          }

          seenHashes.set(snap._fileHash, insertedSnap);
          createdSnapshots.push(insertedSnap);

          // Atualiza fornecedor, min/max e estoque/custo não-anômalo no catálogo existente
          for (const item of snapshotPayload.items) {
            const normName = normalizeProductNameForMatch(item?.name || item?.normalizedName || '');
            if (!normName) continue;
            const catProd = catalogByNormName.get(normName);
            if (!catProd) continue;

            const updates = {};
            const supplierName = String(item.supplierName || '').trim();
            if (supplierName && !catProd.default_supplier_name) {
              updates.default_supplier_name = supplierName;
            }
            if (Number.isFinite(Number(item.minStockQty)) && Number(item.minStockQty) > 0) {
              updates.min_stock_qty = toSafeNumber(item.minStockQty, 0, 4);
            }
            if (Number.isFinite(Number(item.maxStockQty)) && Number(item.maxStockQty) > 0) {
              updates.max_stock_qty = toSafeNumber(item.maxStockQty, 0, 4);
            }
            if (!item.isOutlier && !item.excludeFromAdjustedCmv) {
              const stockVal = item.finalQty ?? item.countedQty;
              if (stockVal !== undefined && Number.isFinite(Number(stockVal))) {
                updates.current_stock_qty = toSafeNumber(stockVal, 0, 4);
              }
              if (Number.isFinite(Number(item.unitPriceCents)) && Number(item.unitPriceCents) > 0) {
                updates.last_cost_cents = toSafeIntCents(item.unitPriceCents);
              }
            }
            if (Object.keys(updates).length > 0) {
              const { data: updProd } = await dbClient
                .from('cash_products_catalog')
                .update(updates)
                .eq('id', catProd.id)
                .eq('tenant_id', company.id)
                .select('*')
                .maybeSingle();
              if (updProd) catalogByNormName.set(normName, updProd);
            }
          }

          filesReport.push({
            fileName: snap._fileName,
            status: 'ok',
            snapshot_id: insertedSnap.id,
            reportType: snap.reportType,
            items_count: snapshotPayload.items.length,
            anomalies_count: snapAnomalies.length
          });
        }

        const httpCode = !isDryRun && createdSnapshots.length > 0 ? 201 : 200;
        return {
          httpCode,
          body: {
            ok: true,
            dry_run: isDryRun,
            cnpj: cleanCnpj,
            tenant_id: company.id,
            created_count: createdSnapshots.length,
            duplicates_skipped: duplicates.length,
            snapshots: createdSnapshots,
            duplicates,
            latest_cmv: latestCmvSummary,
            anomalies: allAnomalies,
            files: filesReport
          }
        };
      });

      return res.status(result.httpCode).json(result.body);
    } catch (err) {
      console.error('[CashErpApi] Erro em POST /inventory/ingest:', err);
      return res.status(500).json({
        ok: false,
        error: extractCashErrorMessage(err, 'Erro ao processar planilhas de estoque e CMV.')
      });
    }
  });

  const handleGetInventory = async (req, res) => {
    try {
      const authCtx = await authorizeRequestByCnpj(req, res, dbClient, extractRequestedCnpj(req), {
        allowTenantUserJwt: true
      });
      if (!authCtx) return;

      const { cleanCnpj, company } = authCtx;
      const snapshotType = String(req.query?.snapshot_type || '').trim();
      const limit = Math.min(100, Math.max(1, Number(req.query?.limit || 20) || 20));

      let query = dbClient
        .from('cash_inventory_snapshots')
        .select('*')
        .eq('tenant_id', company.id);
      if (snapshotType) {
        query = query.eq('snapshot_type', snapshotType);
      }

      const { data: snapRows, error: snapErr } = await query
        .order('reference_date', { ascending: false })
        .order('created_at', { ascending: false })
        .limit(limit);
      if (snapErr) throw snapErr;

      const snapshots = snapRows || [];
      const cmvSnap =
        snapshots.find((s) => String(s.snapshot_type || '').includes('cmv')) || snapshots[0] || null;
      const anomalies = snapshots.flatMap((s) =>
        (Array.isArray(s.anomalies) ? s.anomalies : []).map((a) => ({
          ...a,
          snapshot_id: s.id,
          file_name: s.file_name,
          snapshot_type: s.snapshot_type
        }))
      );

      return res.json({
        ok: true,
        cnpj: cleanCnpj,
        tenant_id: company.id,
        snapshots,
        latest_cmv: cmvSnap
          ? {
              snapshot_id: cmvSnap.id,
              snapshot_type: cmvSnap.snapshot_type,
              reference_date: cmvSnap.reference_date,
              cmv_gross_cents: toSafeIntCents(cmvSnap.cmv_gross_cents),
              cmv_adjusted_cents: toSafeIntCents(cmvSnap.cmv_adjusted_cents),
              revenue_cents: toSafeIntCents(cmvSnap.revenue_cents),
              cmv_percent: Number(cmvSnap.cmv_percent || 0),
              anomalies_count: Number(cmvSnap.anomalies_count || 0),
              ...(cmvSnap.summary || {})
            }
          : null,
        anomalies
      });
    } catch (err) {
      console.error('[CashErpApi] Erro em GET /inventory/:cnpj:', err);
      return res.status(500).json({
        ok: false,
        error: extractCashErrorMessage(err, 'Erro ao consultar snapshots de estoque e CMV.')
      });
    }
  };

  router.get(['/inventory', '/inventory/:cnpj'], handleGetInventory);

  // =========================================================================
  // 4. CONTABILIDADE / DP (PDF GFD, DARF, HOLERITES, PONTO, VALES, FÉRIAS)
  // =========================================================================
  router.post('/accounting/ingest', (req, res, next) => void handleErpUpload(req, res, next, dbClient), async (req, res) => {
    try {
      const authCtx = await authorizeRequestByCnpj(req, res, dbClient, extractRequestedCnpj(req), {
        allowTenantUserJwt: true
      });
      if (!authCtx) return;

      const { cleanCnpj, company } = authCtx;
      const body = req.body || {};
      const isDryRun = isDryRunRequest(req);
      const explicitCompetence = normalizeCompetenceKey(body.competence || '');
      const rawInputs = collectRawInputsFromRequest(req, 'pdf');

      if (rawInputs.length === 0) {
        return res.status(400).json({
          ok: false,
          error_code: 'NO_FILES_PROVIDED',
          error: 'Nenhum documento contábil/DP enviado.'
        });
      }
      if (rawInputs.length > MAX_UPLOAD_FILES) {
        return res.status(400).json({
          ok: false,
          error_code: 'TOO_MANY_FILES',
          error: `Limite máximo de ${MAX_UPLOAD_FILES} arquivos por requisição excedido.`
        });
      }

      const filesReport = [];
      const parsedDocs = [];

      for (const rawFile of rawInputs) {
        const decoded = decodeIngestedFilePayload(rawFile);
        if (!decoded.ok) {
          filesReport.push({
            fileName: decoded.fileName,
            status: 'error',
            errorMessage: decoded.error
          });
          continue;
        }

        const bytes = decoded.bytes || Buffer.from(decoded.textContent || '', 'utf8');
        const contentHash = sha256Hex(bytes);
        const lowerName = decoded.fileName.toLowerCase();
        const isPdf =
          lowerName.endsWith('.pdf') ||
          (bytes.length >= 4 && bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46);
        const isSpreadsheet = lowerName.endsWith('.xlsx') || lowerName.endsWith('.xls');

        let parseInput = { fileName: decoded.fileName, text: '', pages: [], rows: [], matrix: [] };
        try {
          if (isPdf) {
            const pdfParser = new PDFParse({ data: Buffer.from(bytes) });
            try {
              const extracted = await pdfParser.getText();
              parseInput.text = String(extracted?.text || '');
              parseInput.pages = Array.isArray(extracted?.pages) ? extracted.pages : [];
            } finally {
              if (typeof pdfParser.destroy === 'function') {
                await pdfParser.destroy().catch(() => {});
              }
            }
          } else if (isSpreadsheet) {
            const spread = buildSpreadsheetTextAndRows(bytes);
            parseInput = { fileName: decoded.fileName, ...spread, pages: [] };
          } else {
            const textStr = decoded.textContent || Buffer.from(bytes).toString('utf8');
            parseInput = { fileName: decoded.fileName, text: textStr, pages: [], rows: [], matrix: [] };
          }
        } catch (extractErr) {
          filesReport.push({
            fileName: decoded.fileName,
            status: 'error',
            errorMessage: `Falha ao extrair conteúdo do arquivo: ${extractErr?.message || 'erro de leitura'}`
          });
          continue;
        }

        const parsed = parseAccountingDocument(parseInput);
        if (!parsed || !parsed.ok) {
          filesReport.push({
            fileName: decoded.fileName,
            status: 'error',
            errorMessage: parsed?.errorMessage || 'Documento contábil não reconhecido.'
          });
          continue;
        }

        parsedDocs.push({
          ...parsed,
          competence: normalizeCompetenceKey(parsed.competence || explicitCompetence),
          _fileName: decoded.fileName,
          _contentHash: contentHash
        });
      }

      if (parsedDocs.length === 0) {
        return res.status(422).json({
          ok: false,
          error_code: 'UNPROCESSABLE_FILES',
          cnpj: cleanCnpj,
          error: 'Nenhum documento contábil/DP pôde ser processado com sucesso.',
          files: filesReport
        });
      }

      const result = await withTenantIngestLock(company.id, async () => {
        const { data: existingDocs, error: docErr } = await dbClient
          .from('hr_accounting_documents')
          .select('id, content_hash, doc_type, competence, identifier_code, document_number')
          .eq('tenant_id', company.id);
        if (docErr) throw docErr;

        const { data: existingEmployees, error: empErr } = await dbClient
          .from('hr_employees')
          .select('*')
          .eq('tenant_id', company.id);
        if (empErr) throw empErr;

        const { data: cashSessions, error: sessErr } = await dbClient
          .from('cash_reconciliation_sessions')
          .select('id, reference_date, reconciled_summary')
          .eq('tenant_id', company.id);
        if (sessErr) throw sessErr;

        const { data: existingMovements, error: movErr } = await dbClient
          .from('hr_employee_movements')
          .select('id, employee_id, document_id, source_origin, competence, movement_type, description, occurred_on, metadata')
          .eq('tenant_id', company.id);
        if (movErr) throw movErr;

        const seenHashes = new Map((existingDocs || []).map((d) => [d.content_hash, d]));
        const workingEmployees = [...(existingEmployees || [])];
        const createdDocs = [];
        const duplicates = [];
        let movementsCreated = 0;
        let syncedPdvOnce = false;
        const empTouchedIds = new Set();

        const syncEmployeesIntoDb = async ({ payslips = [], dpEvents = [], pdvSessionsArg = [] }) => {
          const merged = mergeEmployeesFromSources({
            existingEmployees: workingEmployees,
            payslips,
            pdvCashSessions: enrichCashSessionsForCmo(pdvSessionsArg),
            dpEvents
          });
          const mergedList = Array.isArray(merged) ? merged : (merged?.employees || []);

          for (const emp of mergedList) {
            const fullName = String(emp.full_name || emp.fullName || emp.name || '').trim();
            if (!fullName) continue;
            const normName = String(emp.normalized_name || normalizeEmployeeNameKey(fullName)).trim();
            const existingIdx = workingEmployees.findIndex(
              (w) => (emp.id && w.id === emp.id) || w.normalized_name === normName
            );

            const payload = {
              tenant_id: company.id,
              employee_code: emp.employee_code ?? (emp.employeeCode || (existingIdx >= 0 ? workingEmployees[existingIdx].employee_code : null)),
              full_name: fullName,
              normalized_name: normName,
              cpf: emp.cpf || (existingIdx >= 0 ? workingEmployees[existingIdx].cpf : null),
              cbo: emp.cbo || (existingIdx >= 0 ? workingEmployees[existingIdx].cbo : null),
              role_title: emp.role_title ?? (emp.roleTitle || (existingIdx >= 0 ? workingEmployees[existingIdx].role_title : null)),
              department: emp.department || (existingIdx >= 0 ? workingEmployees[existingIdx].department : null),
              admission_date: toSafePgDate(emp.admission_date ?? emp.admissionDate) || (existingIdx >= 0 ? workingEmployees[existingIdx].admission_date : null),
              base_salary_cents: toSafeIntCents(
                emp.base_salary_cents ?? emp.baseSalaryCents ?? (existingIdx >= 0 ? workingEmployees[existingIdx].base_salary_cents : 0)
              ),
              pdv_aliases: Array.isArray(emp.pdv_aliases || emp.pdvAliases) ? (emp.pdv_aliases || emp.pdvAliases) : [],
              status: String(emp.status || 'active'),
              metadata: emp.metadata && typeof emp.metadata === 'object' ? emp.metadata : {}
            };

            if (existingIdx >= 0) {
              const cur = workingEmployees[existingIdx];
              const targetId = cur.id;
              const aliasesChanged =
                JSON.stringify(payload.pdv_aliases || []) !== JSON.stringify(Array.isArray(cur.pdv_aliases) ? cur.pdv_aliases : []);
              const hasChanges =
                payload.employee_code !== (cur.employee_code ?? null) ||
                payload.full_name !== (cur.full_name ?? '') ||
                payload.normalized_name !== (cur.normalized_name ?? '') ||
                payload.cpf !== (cur.cpf ?? null) ||
                payload.cbo !== (cur.cbo ?? null) ||
                payload.role_title !== (cur.role_title ?? null) ||
                payload.department !== (cur.department ?? null) ||
                payload.admission_date !== (cur.admission_date ?? null) ||
                payload.base_salary_cents !== toSafeIntCents(cur.base_salary_cents) ||
                payload.status !== String(cur.status || 'active') ||
                aliasesChanged;

              if (hasChanges) {
                const { data: updEmp, error: updErr } = await dbClient
                  .from('hr_employees')
                  .update(payload)
                  .eq('id', targetId)
                  .eq('tenant_id', company.id)
                  .select('*')
                  .single();
                if (updErr) throw updErr;
                workingEmployees[existingIdx] = updEmp;
                empTouchedIds.add(updEmp.id);
              }
            } else {
              const { data: insEmp, error: insErr } = await dbClient
                .from('hr_employees')
                .insert(payload)
                .select('*')
                .single();
              if (insErr) throw insErr;
              workingEmployees.push(insEmp);
              empTouchedIds.add(insEmp.id);
            }
          }

          return merged;
        };

        const findWorkingEmployee = ({ employeeCode = '', fullName = '' }) => {
          const code = String(employeeCode || '').trim();
          const norm = normalizeEmployeeNameKey(fullName);
          if (code) {
            const byCode = workingEmployees.find((e) => String(e.employee_code || '').trim() === code);
            if (byCode) return byCode;
          }
          if (!norm) return null;
          const exact = workingEmployees.find((e) => e.normalized_name === norm);
          if (exact) return exact;
          const aliasHit = workingEmployees.find(
            (e) => Array.isArray(e.pdv_aliases) && e.pdv_aliases.some((a) => normalizeEmployeeNameKey(a) === norm)
          );
          if (aliasHit) return aliasHit;
          return (
            workingEmployees.find(
              (e) => e.normalized_name && (e.normalized_name.startsWith(norm) || norm.startsWith(e.normalized_name))
            ) || null
          );
        };

        for (const doc of parsedDocs) {
          const dup = seenHashes.get(doc._contentHash);
          if (dup) {
            duplicates.push({
              fileName: doc._fileName,
              content_hash: doc._contentHash,
              doc_type: doc.docType,
              competence: doc.competence,
              existing_document_id: dup.id || null,
              reason: 'duplicate_content_hash'
            });
            filesReport.push({
              fileName: doc._fileName,
              doc_type: doc.docType,
              competence: doc.competence,
              status: 'duplicate'
            });
            continue;
          }

          const docPayload = {
            tenant_id: company.id,
            doc_type: String(doc.docType || 'unknown'),
            competence: doc.competence || explicitCompetence || '',
            due_date: toSafePgDate(doc.dueDate),
            cnpj: sanitizeCnpjDigits(doc.cnpj || cleanCnpj),
            document_number: doc.documentNumber ? String(doc.documentNumber).trim() : null,
            identifier_code: doc.identifierCode ? String(doc.identifierCode).trim() : null,
            total_cents: toSafeIntCents(doc.totalCents),
            workers_count: Math.max(0, Math.round(Number(doc.workersCount || (doc.payslips || []).length || 0))),
            file_name: doc._fileName,
            content_hash: doc._contentHash,
            parsed_payload: {
              companyName: doc.companyName || '',
              taxBreakdown: doc.taxBreakdown || {},
              payslipsCount: Array.isArray(doc.payslips) ? doc.payslips.length : 0,
              eventsCount: Array.isArray(doc.events) ? doc.events.length : 0,
              payslips: Array.isArray(doc.payslips) ? doc.payslips : [],
              events: Array.isArray(doc.events) ? doc.events : [],
              warnings: Array.isArray(doc.warnings) ? doc.warnings : []
            }
          };

          if (isDryRun) {
            seenHashes.set(doc._contentHash, { id: null });
            createdDocs.push({ id: null, ...docPayload });
            filesReport.push({
              fileName: doc._fileName,
              doc_type: docPayload.doc_type,
              competence: docPayload.competence,
              status: 'ok'
            });
            continue;
          }

          const { data: insertedDoc, error: insDocErr } = await dbClient
            .from('hr_accounting_documents')
            .insert(docPayload)
            .select('*')
            .single();

          if (insDocErr) {
            if (insDocErr.code === '23505') {
              duplicates.push({
                fileName: doc._fileName,
                content_hash: doc._contentHash,
                doc_type: doc.docType,
                competence: doc.competence,
                reason: 'duplicate_content_hash'
              });
              filesReport.push({
                fileName: doc._fileName,
                doc_type: doc.docType,
                competence: doc.competence,
                status: 'duplicate'
              });
              continue;
            }
            throw insDocErr;
          }

          seenHashes.set(doc._contentHash, insertedDoc);
          createdDocs.push(insertedDoc);

          const hasEmployeePayload =
            (Array.isArray(doc.payslips) && doc.payslips.length > 0) ||
            (Array.isArray(doc.events) && doc.events.length > 0);
          if (hasEmployeePayload) {
            await syncEmployeesIntoDb({
              payslips: Array.isArray(doc.payslips) ? doc.payslips : [],
              dpEvents: Array.isArray(doc.events) ? doc.events : [],
              pdvSessionsArg: []
            });
          }

          const movBatch = [];
          for (const ps of doc.payslips || []) {
            const empName = String(ps?.fullName || ps?.employeeName || ps?.name || '').trim();
            const empRow = findWorkingEmployee({ employeeCode: ps.employeeCode, fullName: empName });
            if (!empRow) continue;

            const psCompetence = normalizeCompetenceKey(ps.competence || docPayload.competence);
            const rubrics = Array.isArray(ps.rubrics) ? ps.rubrics : [];
            const overtimeHoursFromRubrics = rubrics
              .filter((r) => r && r.kind === 'earning' && /HORA\s*EXTRA|H\.?E\.?|EXTRA\s*\d+/i.test(String(r.description || '')))
              .reduce((acc, r) => acc + (Number(r.reference || 0) || 0), 0);
            movBatch.push({
              tenant_id: company.id,
              employee_id: empRow.id,
              document_id: insertedDoc.id,
              competence: psCompetence,
              movement_type: String(ps.payrollSubtype || ps.movementType || docPayload.doc_type || 'holerite_mensal'),
              description: String(ps.description || `Holerite ${psCompetence || docPayload.doc_type}`).trim(),
              code: ps.employeeCode ? String(ps.employeeCode).trim() : null,
              reference_hours: toSafeNumber(ps.overtimeHours ?? ps.referenceHours ?? overtimeHoursFromRubrics, 0, 2),
              earnings_cents: toSafeIntCents(ps.earningsCents ?? ps.grossEarningsCents),
              discounts_cents: toSafeIntCents(ps.discountsCents ?? ps.totalDiscountsCents),
              net_cents: toSafeIntCents(ps.netCents),
              fgts_cents: toSafeIntCents(ps.fgtsCents),
              inss_base_cents: toSafeIntCents(ps.inssBaseCents),
              irrf_base_cents: toSafeIntCents(ps.irrfBaseCents),
              source_origin: 'holerite',
              occurred_on: docPayload.due_date || null,
              metadata: {
                payrollSubtype: ps.payrollSubtype || docPayload.doc_type,
                overtimeCents: toSafeIntCents(ps.overtimeCents),
                advancePaidCents: toSafeIntCents(ps.advancePaidCents),
                advanceDiscountedCents: toSafeIntCents(ps.advanceDiscountedCents),
                inssWithheldCents: toSafeIntCents(ps.inssWithheldCents),
                irrfWithheldCents: toSafeIntCents(ps.irrfWithheldCents),
                rubrics
              }
            });
          }

          for (const ev of doc.events || []) {
            const empName = String(ev?.employeeName || ev?.fullName || ev?.name || '').trim();
            const empRow = findWorkingEmployee({ employeeCode: ev.employeeCode, fullName: empName });
            if (!empRow) continue;

            movBatch.push({
              tenant_id: company.id,
              employee_id: empRow.id,
              document_id: insertedDoc.id,
              competence: normalizeCompetenceKey(ev.competence || docPayload.competence),
              movement_type: String(ev.eventType || ev.movementType || ev.type || docPayload.doc_type || 'dp_event'),
              description: String(ev.description || ev.label || docPayload.doc_type).trim(),
              code: ev.code || ev.employeeCode ? String(ev.code || ev.employeeCode).trim() : null,
              reference_hours: toSafeNumber(ev.referenceHours ?? ev.hours, 0, 2),
              earnings_cents: toSafeIntCents(ev.earningsCents ?? ev.amountCents),
              discounts_cents: toSafeIntCents(ev.discountsCents),
              net_cents: toSafeIntCents(ev.netCents ?? ev.amountCents),
              fgts_cents: toSafeIntCents(ev.fgtsCents),
              inss_base_cents: toSafeIntCents(ev.inssBaseCents),
              irrf_base_cents: toSafeIntCents(ev.irrfBaseCents),
              source_origin: String(ev.eventType || 'dp_event'),
              occurred_on: toSafePgDate(ev.occurredOn || ev.date) || docPayload.due_date || null,
              metadata: ev.metadata && typeof ev.metadata === 'object' ? ev.metadata : {}
            });
          }

          if (movBatch.length > 0) {
            const { data: insertedMovs, error: insMovErr } = await dbClient
              .from('hr_employee_movements')
              .insert(movBatch)
              .select('*');
            if (insMovErr) throw insMovErr;
            movementsCreated += Array.isArray(insertedMovs) ? insertedMovs.length : movBatch.length;
          }

          filesReport.push({
            fileName: doc._fileName,
            document_id: insertedDoc.id,
            doc_type: docPayload.doc_type,
            competence: docPayload.competence,
            status: 'ok',
            total_cents: docPayload.total_cents
          });
        }

        // Após processar holerites e guias do lote, correlaciona vales/garçons do PDV sem criar duplicidade
        if (!isDryRun && !syncedPdvOnce && Array.isArray(cashSessions) && cashSessions.length > 0) {
          syncedPdvOnce = true;
          const pdvMerge = await syncEmployeesIntoDb({
            payslips: [],
            dpEvents: [],
            pdvSessionsArg: cashSessions
          });
          const pdvMovs = (Array.isArray(pdvMerge?.movements) ? pdvMerge.movements : []).filter((m) =>
            ['pdv_vale', 'pdv_waiter', 'pdv_pending'].includes(String(m?.sourceOrigin || ''))
          );
          const pdvMovBatch = [];
          for (const pm of pdvMovs) {
            const empRow = findWorkingEmployee({ employeeCode: pm.code, fullName: pm.employeeName || pm.employeeKey || '' });
            if (!empRow) continue;
            const sourceKey = `${pm.sourceOrigin}|${pm.occurredOn || ''}|${pm.description || ''}|${pm.earningsCents}|${pm.discountsCents}`;
            const alreadySaved = (existingMovements || []).some(
              (em) =>
                em.employee_id === empRow.id &&
                em.source_origin === pm.sourceOrigin &&
                em.metadata?.sourceKey === sourceKey
            );
            if (alreadySaved) continue;
            const newMov = {
              tenant_id: company.id,
              employee_id: empRow.id,
              document_id: null,
              competence: normalizeCompetenceKey(pm.competence || String(pm.occurredOn || '').slice(0, 7)),
              movement_type: String(pm.movementType || 'vale_caixa_pdv'),
              description: String(pm.description || 'Vale Caixa PDV').trim(),
              code: null,
              reference_hours: 0,
              earnings_cents: toSafeIntCents(pm.earningsCents),
              discounts_cents: toSafeIntCents(pm.discountsCents),
              net_cents: toSafeIntCents(pm.netCents),
              fgts_cents: 0,
              inss_base_cents: 0,
              irrf_base_cents: 0,
              source_origin: String(pm.sourceOrigin || 'pdv_vale'),
              occurred_on: toSafePgDate(pm.occurredOn),
              metadata: { sourceKey, sessionId: pm.sessionId || null }
            };
            pdvMovBatch.push(newMov);
            existingMovements.push(newMov);
          }
          if (pdvMovBatch.length > 0) {
            const { data: insertedPdvMovs, error: insPdvErr } = await dbClient
              .from('hr_employee_movements')
              .insert(pdvMovBatch)
              .select('*');
            if (insPdvErr) throw insPdvErr;
            movementsCreated += Array.isArray(insertedPdvMovs) ? insertedPdvMovs.length : pdvMovBatch.length;
          }
        }

        const httpCode = !isDryRun && createdDocs.length > 0 ? 201 : 200;
        return {
          httpCode,
          body: {
            ok: true,
            dry_run: isDryRun,
            cnpj: cleanCnpj,
            tenant_id: company.id,
            created_count: createdDocs.length,
            duplicates_skipped: duplicates.length,
            employees_synced: empTouchedIds.size,
            movements_created: movementsCreated,
            documents: createdDocs,
            duplicates,
            files: filesReport
          }
        };
      });

      return res.status(result.httpCode).json(result.body);
    } catch (err) {
      console.error('[CashErpApi] Erro em POST /accounting/ingest:', err);
      return res.status(500).json({
        ok: false,
        error: extractCashErrorMessage(err, 'Erro ao processar documentos contábeis/DP.')
      });
    }
  });

  const handleGetAccounting = async (req, res) => {
    try {
      const authCtx = await authorizeRequestByCnpj(req, res, dbClient, extractRequestedCnpj(req), {
        allowTenantUserJwt: true
      });
      if (!authCtx) return;

      const { cleanCnpj, company } = authCtx;
      const filterComp = normalizeCompetenceKey(req.query?.competence || '');
      const filterType = String(req.query?.doc_type || '').trim();
      const limit = Math.min(100, Math.max(1, Number(req.query?.limit || 50) || 50));

      const { data: docRows, error: docErr } = await dbClient
        .from('hr_accounting_documents')
        .select('*')
        .eq('tenant_id', company.id)
        .order('competence', { ascending: false })
        .order('created_at', { ascending: false });
      if (docErr) throw docErr;

      let docs = docRows || [];
      if (filterComp) {
        docs = docs.filter((d) => normalizeCompetenceKey(d.competence) === filterComp);
      }
      if (filterType) {
        docs = docs.filter((d) => String(d.doc_type || '') === filterType);
      }
      docs = docs.slice(0, limit);

      const byDocType = {};
      for (const d of docs) {
        const dt = String(d.doc_type || 'unknown');
        byDocType[dt] = (byDocType[dt] || 0) + toSafeIntCents(d.total_cents);
      }

      return res.json({
        ok: true,
        cnpj: cleanCnpj,
        tenant_id: company.id,
        documents: docs,
        stats: {
          documents_count: docs.length,
          total_cents: docs.reduce((s, d) => s + toSafeIntCents(d.total_cents), 0),
          by_doc_type: byDocType
        }
      });
    } catch (err) {
      console.error('[CashErpApi] Erro em GET /accounting/:cnpj:', err);
      return res.status(500).json({
        ok: false,
        error: extractCashErrorMessage(err, 'Erro ao consultar documentos contábeis.')
      });
    }
  };

  router.get(['/accounting', '/accounting/:cnpj'], handleGetAccounting);

  // =========================================================================
  // 5. COLABORADORES & DOSSIÊ + PAINEL CMO / PRIME COST
  // =========================================================================
  const handleGetEmployees = async (req, res) => {
    try {
      const authCtx = await authorizeRequestByCnpj(req, res, dbClient, extractRequestedCnpj(req), {
        allowTenantUserJwt: true
      });
      if (!authCtx) return;

      const { cleanCnpj, company } = authCtx;
      const filterComp = normalizeCompetenceKey(req.query?.competence || '');
      const search = String(req.query?.search || '').trim().toLowerCase();
      const statusFilter = String(req.query?.status || 'all').trim().toLowerCase();
      const includeMovements = String(req.query?.include_movements || 'true').toLowerCase() !== 'false';

      const { data: empRows, error: empErr } = await dbClient
        .from('hr_employees')
        .select('*')
        .eq('tenant_id', company.id)
        .order('full_name', { ascending: true });
      if (empErr) throw empErr;

      const { data: movRows, error: movErr } = await dbClient
        .from('hr_employee_movements')
        .select('*')
        .eq('tenant_id', company.id)
        .order('created_at', { ascending: false });
      if (movErr) throw movErr;

      const movsByEmpId = new Map();
      for (const m of movRows || []) {
        if (filterComp && normalizeCompetenceKey(m.competence) !== filterComp) continue;
        if (!movsByEmpId.has(m.employee_id)) movsByEmpId.set(m.employee_id, []);
        movsByEmpId.get(m.employee_id).push(m);
      }

      let employees = (empRows || []).map((emp) => {
        const movs = movsByEmpId.get(emp.id) || [];
        return {
          ...emp,
          summary: buildEmployeeDossierSummary(movs),
          ...(includeMovements ? { movements: movs } : {})
        };
      });

      if (statusFilter && statusFilter !== 'all') {
        employees = employees.filter((e) => String(e.status || 'active').toLowerCase() === statusFilter);
      }
      if (search) {
        employees = employees.filter((e) => {
          const hay = [
            e.full_name,
            e.employee_code,
            e.cpf,
            e.cbo,
            e.role_title,
            e.department,
            ...(Array.isArray(e.pdv_aliases) ? e.pdv_aliases : [])
          ]
            .filter(Boolean)
            .join(' ')
            .toLowerCase();
          return hay.includes(search);
        });
      }

      return res.json({
        ok: true,
        cnpj: cleanCnpj,
        tenant_id: company.id,
        competence: filterComp || null,
        total_count: employees.length,
        employees
      });
    } catch (err) {
      console.error('[CashErpApi] Erro em GET /employees/:cnpj:', err);
      return res.status(500).json({
        ok: false,
        error: extractCashErrorMessage(err, 'Erro ao consultar colaboradores.')
      });
    }
  };

  router.get(['/employees', '/employees/:cnpj'], handleGetEmployees);

  router.patch('/employees/:cnpj/:employeeId', async (req, res) => {
    try {
      const authCtx = await authorizeRequestByCnpj(req, res, dbClient, extractRequestedCnpj(req), {
        allowTenantUserJwt: true
      });
      if (!authCtx) return;

      const { cleanCnpj, company } = authCtx;
      const employeeId = String(req.params?.employeeId || '').trim();
      const body = req.body || {};

      const result = await withTenantIngestLock(company.id, async () => {
        const { data: existing, error: findErr } = await dbClient
          .from('hr_employees')
          .select('*')
          .eq('id', employeeId)
          .eq('tenant_id', company.id)
          .maybeSingle();
        if (findErr) throw findErr;
        if (!existing) {
          return {
            httpCode: 404,
            body: {
              ok: false,
              error_code: 'EMPLOYEE_NOT_FOUND',
              error: 'Colaborador não encontrado nesta empresa.'
            }
          };
        }

        const updates = {};
        if (body.employee_code !== undefined) updates.employee_code = body.employee_code ? String(body.employee_code).trim() : null;
        if (body.full_name !== undefined) {
          const fullName = String(body.full_name).trim();
          if (!fullName) {
            return {
              httpCode: 400,
              body: { ok: false, error_code: 'INVALID_FULL_NAME', error: 'Nome completo inválido.' }
            };
          }
          updates.full_name = fullName;
          updates.normalized_name = normalizeEmployeeNameKey(fullName);
        }
        if (body.cpf !== undefined) updates.cpf = body.cpf ? String(body.cpf).trim() : null;
        if (body.cbo !== undefined) updates.cbo = body.cbo ? String(body.cbo).trim() : null;
        if (body.role_title !== undefined) updates.role_title = body.role_title ? String(body.role_title).trim() : null;
        if (body.department !== undefined) updates.department = body.department ? String(body.department).trim() : null;
        if (body.admission_date !== undefined) updates.admission_date = toSafePgDate(body.admission_date);
        if (body.base_salary_cents !== undefined) updates.base_salary_cents = toSafeIntCents(body.base_salary_cents);
        if (Array.isArray(body.pdv_aliases)) {
          updates.pdv_aliases = Array.from(
            new Set(body.pdv_aliases.map((a) => String(a || '').trim()).filter(Boolean))
          );
        }
        if (body.status !== undefined) updates.status = String(body.status || 'active').trim();
        if (body.metadata && typeof body.metadata === 'object') updates.metadata = body.metadata;

        if (Object.keys(updates).length === 0) {
          return {
            httpCode: 200,
            body: {
              ok: true,
              cnpj: cleanCnpj,
              tenant_id: company.id,
              employee: existing
            }
          };
        }

        const { data: updated, error: updErr } = await dbClient
          .from('hr_employees')
          .update(updates)
          .eq('id', employeeId)
          .eq('tenant_id', company.id)
          .select('*')
          .single();
        if (updErr) throw updErr;

        return {
          httpCode: 200,
          body: {
            ok: true,
            cnpj: cleanCnpj,
            tenant_id: company.id,
            employee: updated
          }
        };
      });

      return res.status(result.httpCode).json(result.body);
    } catch (err) {
      console.error('[CashErpApi] Erro em PATCH /employees/:cnpj/:employeeId:', err);
      return res.status(500).json({
        ok: false,
        error: extractCashErrorMessage(err, 'Erro ao atualizar dados do colaborador.')
      });
    }
  });

  const handleGetCmo = async (req, res) => {
    try {
      const authCtx = await authorizeRequestByCnpj(req, res, dbClient, extractRequestedCnpj(req), {
        allowTenantUserJwt: true
      });
      if (!authCtx) return;

      const { cleanCnpj, company } = authCtx;
      const requestedCompetence = normalizeCompetenceKey(req.query?.competence || '');
      const targetCmoPercent = Number.isFinite(Number(req.query?.target_cmo_percent)) && Number(req.query?.target_cmo_percent) > 0
        ? Number(req.query.target_cmo_percent)
        : DEFAULT_CMO_TARGET_PERCENT;

      const [docsRes, movsRes, empRes, sessRes, snapRes] = await Promise.all([
        dbClient.from('hr_accounting_documents').select('*').eq('tenant_id', company.id),
        dbClient.from('hr_employee_movements').select('*').eq('tenant_id', company.id),
        dbClient.from('hr_employees').select('*').eq('tenant_id', company.id),
        dbClient.from('cash_reconciliation_sessions').select('id, reference_date, system_total_cents, real_total_cents, reconciled_summary').eq('tenant_id', company.id),
        dbClient.from('cash_inventory_snapshots').select('*').eq('tenant_id', company.id).order('reference_date', { ascending: false })
      ]);

      if (docsRes.error) throw docsRes.error;
      if (movsRes.error) throw movsRes.error;
      if (empRes.error) throw empRes.error;
      if (sessRes.error) throw sessRes.error;
      if (snapRes.error) throw snapRes.error;

      const accountingDocs = docsRes.data || [];
      const employeeMovements = movsRes.data || [];
      const employees = empRes.data || [];
      const pdvCashSessions = sessRes.data || [];
      const snapshots = snapRes.data || [];

      let resolvedCompetence = requestedCompetence;
      if (!resolvedCompetence) {
        const docComps = accountingDocs
          .map((d) => normalizeCompetenceKey(d.competence))
          .filter((c) => /^\d{4}-\d{2}$/.test(c) && !c.endsWith('-13'))
          .sort()
          .reverse();
        resolvedCompetence = docComps[0] || new Date().toISOString().slice(0, 7);
      }

      const revInfo =
        req.query?.revenue_cents !== undefined && req.query?.revenue_cents !== ''
          ? { revenueCents: toSafeIntCents(req.query.revenue_cents), sessionsCount: 0 }
          : computeSessionsRevenueForPeriod(pdvCashSessions, { competence: resolvedCompetence });

      const latestCmvSnap =
        snapshots.find((s) => String(s.snapshot_type || '').includes('cmv')) || snapshots[0] || null;
      const cmvPercent =
        req.query?.cmv_percent !== undefined && req.query?.cmv_percent !== ''
          ? Number(req.query.cmv_percent)
          : Number(latestCmvSnap?.cmv_percent || 0);

      const empById = new Map(employees.map((e) => [e.id, e]));
      const enrichedMovements = employeeMovements.map((m) => {
        const emp = empById.get(m.employee_id);
        return {
          ...m,
          employeeName: emp?.full_name || '',
          employeeKey: emp?.normalized_name || '',
          inssWithheldCents: toSafeIntCents(m.metadata?.inssWithheldCents),
          irrfWithheldCents: toSafeIntCents(m.metadata?.irrfWithheldCents),
          overtimeCents: toSafeIntCents(m.metadata?.overtimeCents)
        };
      });

      const effectiveCmvPercent = Number.isFinite(cmvPercent) ? cmvPercent : 0;
      const cmoOverview = calculateCmoOverview({
        competence: resolvedCompetence,
        revenueCents: revInfo.revenueCents,
        cmvPercent: effectiveCmvPercent,
        targetCmoPercent,
        accountingDocs,
        employeeMovements: enrichedMovements,
        pdvCashSessions: enrichCashSessionsForCmo(pdvCashSessions),
        employees
      });

      return res.json({
        ok: true,
        cnpj: cleanCnpj,
        tenant_id: company.id,
        tenant_name: company.name,
        cmo_overview: {
          ...cmoOverview,
          cmvPercent: effectiveCmvPercent
        },
        revenue_sources: {
          sessions_count: revInfo.sessionsCount,
          sessions_revenue_cents: revInfo.revenueCents,
          cmv_snapshot_id: latestCmvSnap?.id || null,
          cmv_percent: effectiveCmvPercent
        }
      });
    } catch (err) {
      console.error('[CashErpApi] Erro em GET /cmo/:cnpj:', err);
      return res.status(500).json({
        ok: false,
        error: extractCashErrorMessage(err, 'Erro ao calcular CMO e Prime Cost.')
      });
    }
  };

  router.get(['/cmo', '/cmo/:cnpj'], handleGetCmo);

  return router;
}

export default createCashErpRouter;
