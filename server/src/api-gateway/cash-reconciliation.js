import express from 'express';
import multer from 'multer';
import crypto from 'crypto';
import { supabase as defaultSupabase } from '../supabase.js';
import {
  PDV_API_CONFIG_RULE_PATTERN,
  PDV_API_FILE_TYPES,
  sanitizeCnpjDigits,
  formatCnpjMask,
  isValidCnpjFormat,
  isValidCnpjMod11,
  isValidCalendarIsoDate,
  normalizeFlexibleApiDate,
  extractCompanyCnpj,
  parsePdvApiConfigFromRules,
  decodeIngestedFilePayload,
  resolveBatchReferenceDate,
  mergePdvApiParsedFiles,
  resolvePdvApiTargetSessionAction
} from '../../../src/utils/cashPdvApiHelper.mjs';
import { parseUploadedCashFile } from '../../../src/utils/cashFileParsers.mjs';
import { runCashReconciliation } from '../../../src/utils/cashReconciliationEngine.mjs';
import {
  buildSessionPersistencePayload,
  extractCashErrorMessage
} from '../../../src/utils/cashReconciliationServiceHelper.mjs';
import {
  DEFAULT_FORMULA_CONFIG,
  mergeCompanyFormulaRules
} from '../../../src/utils/cashFormulaRules.mjs';
import { extractSavedPasswordsFromRules } from '../../../src/utils/cashFilePasswordHelper.mjs';
import { parseRoutineProfileFromRules } from '../../../src/utils/cashCompanyRoutineHelper.mjs';
import { createC6BankRouter } from './c6-bank-routes.js';
import { createCashErpRouter } from './cash-erp-routes.js';

const MAX_UPLOAD_FILES = 15;
const MAX_FILE_SIZE_BYTES = 30 * 1024 * 1024;

const uploadMiddleware = multer({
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

function extractApiKeyFromRequest(req) {
  const rawAuth = String(req.headers['authorization'] || '');
  const bearer = rawAuth.startsWith('Bearer ') ? rawAuth.slice(7).trim() : '';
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
        // Ignora entrada corrompida
      }
    }
    return { ok: false, reason: 'INVALID_API_KEY' };
  } catch {
    return { ok: true, skippedDbCheck: true };
  }
}

/**
 * Autentica cabeçalho de API ANTES de alocar buffer multipart em memória (evita 450MB unauthenticated DoS).
 */
async function handleIngestUpload(req, res, next, dbClient) {
  const ct = String(req.headers['content-type'] || '').toLowerCase();
  if (ct.includes('multipart/form-data')) {
    const apiKey = extractApiKeyFromRequest(req);
    if (!apiKey) {
      return res.status(401).json({
        ok: false,
        error_code: 'MISSING_API_KEY',
        error: 'Chave de API não fornecida. Envie no header "x-api-key: <SUA_API_KEY>" ou "Authorization: Bearer <SUA_API_KEY>".'
      });
    }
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

    uploadMiddleware(req, res, (err) => {
      if (err) {
        return res.status(400).json({
          ok: false,
          error_code: 'INVALID_MULTIPART_UPLOAD',
          error: `Falha ao ler arquivos enviados em multipart/form-data: ${err.message}`
        });
      }
      return next();
    });
    return;
  }
  return next();
}

function parseFilePasswordsInput(raw) {
  if (!raw) return {};
  if (typeof raw === 'object') return raw;
  try {
    const parsed = JSON.parse(String(raw));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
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
    const email = String(data?.user?.email || '').trim().toLowerCase();
    if (error || !email) {
      return { validJwt: false, authorizedForTenant: false };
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
        // Ignora erro de coluna/tabela secundária
      }
    }

    try {
      const { data: tuRows } = await dbClient.from('tenant_users').select('*');
      if (Array.isArray(tuRows)) {
        const matchedUser = tuRows.find((tu) => {
          if (!tu || String(tu.email || '').trim().toLowerCase() !== email) return false;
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

async function authorizeRequestByCnpj(req, res, dbClient, rawCnpj, { allowTenantUserJwt = false } = {}) {
  const cleanCnpj = sanitizeCnpjDigits(rawCnpj);
  if (!isValidCnpjFormat(cleanCnpj)) {
    res.status(400).json({
      ok: false,
      error_code: 'INVALID_CNPJ',
      error: 'CNPJ inválido. Informe os 14 dígitos numéricos da loja (ex.: 39768487000191).'
    });
    return null;
  }

  const rawAuth = String(req.headers['authorization'] || '');
  const bearerToken = rawAuth.startsWith('Bearer ') ? rawAuth.slice(7).trim() : '';
  const apiKey = extractApiKeyFromRequest(req);
  const headerTenantId = String(req.headers['x-tenant-id'] || '').trim();

  if (!apiKey && (!allowTenantUserJwt || !bearerToken)) {
    res.status(401).json({
      ok: false,
      error_code: 'MISSING_API_KEY',
      error: 'Chave de API não fornecida. Envie no header "x-api-key: <SUA_API_KEY>" ou "Authorization: Bearer <SUA_API_KEY>".'
    });
    return null;
  }

  const matches = await findCompaniesByCnpj(dbClient, cleanCnpj);

  // Dígito verificador mod-11 inválido que NÃO existe salvo no banco retorna 400 INVALID_CNPJ (nunca 404)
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
      error: `Nenhuma empresa cadastrada com o CNPJ ${formatCnpjMask(cleanCnpj)} (${cleanCnpj}). Cadastre o CNPJ na Conferência Caixa ➔ API PDV.`
    });
    return null;
  }

  // Seleciona o tenant correspondente (tratando eventual CNPJ compartilhado entre testes/prod via key ou x-tenant-id)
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
    }
  }

  const { data: ruleRows, error: rulesErr } = await dbClient
    .from('cash_reconciliation_rules')
    .select('*')
    .eq('tenant_id', company.id);

  if (rulesErr) throw rulesErr;

  const rules = Array.isArray(ruleRows) ? ruleRows : [];
  const apiConfig = parsePdvApiConfigFromRules(rules);
  const master = isMasterApiKey(apiKey);

  if (master) {
    return { cleanCnpj, company, rules, apiConfig, isMaster: true };
  }

  // Suporte autenticado para frontend via JWT Supabase + x-tenant-id em rotas de leitura (mesmo com API externa pausada)
  if (allowTenantUserJwt && bearerToken && !bearerToken.startsWith('xpt_cash_live_')) {
    const jwtCheck = await verifyJwtBelongsToTenant(dbClient, bearerToken, company.id, company);
    if (jwtCheck.validJwt) {
      if (
        jwtCheck.authorizedForTenant &&
        (!headerTenantId || headerTenantId === company.id)
      ) {
        return { cleanCnpj, company, rules, apiConfig, isMaster: false, viaUserJwt: true };
      }
      res.status(403).json({
        ok: false,
        error_code: 'FORBIDDEN_TENANT_MISMATCH',
        cnpj: cleanCnpj,
        error: 'Usuário autenticado não possui permissão para consultar o CNPJ informado.'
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
    error: 'Chave de API inválida para este CNPJ.'
  });
  return null;
}

function formatChecklistSummary(comp) {
  if (!comp || typeof comp !== 'object') {
    return {
      score: 0,
      completedCount: 0,
      expectedCount: 0,
      missingReports: []
    };
  }
  const missingSystem = Array.isArray(comp.system?.missing) ? comp.system.missing : [];
  const missingBank = Array.isArray(comp.bank?.missing) ? comp.bank.missing : [];
  const missingReports = [...missingSystem, ...missingBank]
    .map((m) => m?.shortLabel || m?.label || '')
    .filter(Boolean);

  return {
    score: Number(comp.percent ?? comp.score ?? 0),
    completedCount: Number(comp.totalPresent ?? comp.completedCount ?? 0),
    expectedCount: Number(comp.totalExpected ?? comp.expectedCount ?? 0),
    missingReports
  };
}

async function touchPdvApiLastUsed(dbClient, tenantId, rules, apiConfig) {
  try {
    const existingRule = (rules || []).find(
      (r) => r && r.is_active !== false && String(r.pattern || '').trim() === PDV_API_CONFIG_RULE_PATTERN
    );
    if (!existingRule || !apiConfig?.key) return;
    const nextConfig = {
      ...apiConfig,
      lastUsedAt: new Date().toISOString()
    };
    await dbClient
      .from('cash_reconciliation_rules')
      .update({ target_value: JSON.stringify(nextConfig), is_active: true })
      .eq('id', existingRule.id)
      .eq('tenant_id', tenantId);
  } catch {
    // Registro de telemetria não deve falhar o envio principal
  }
}

// Serializa operações de leitura+mesclagem+gravação por empresa evitando lost update em envios paralelos do PDV
const tenantIngestLocks = new Map();

async function withTenantIngestLock(tenantId, taskFn) {
  const key = String(tenantId || 'default');
  const prev = tenantIngestLocks.get(key) || Promise.resolve();
  let releaseCurrent;
  const currentGate = new Promise((resolve) => {
    releaseCurrent = resolve;
  });
  const chained = prev.catch(() => {}).then(() => currentGate);
  tenantIngestLocks.set(key, chained);

  await prev.catch(() => {});
  try {
    return await taskFn();
  } finally {
    releaseCurrent();
    if (tenantIngestLocks.get(key) === chained) {
      tenantIngestLocks.delete(key);
    }
  }
}

function parseTruthyFlag(val) {
  if (val === true || val === 1) return true;
  const clean = String(val || '').trim().toLowerCase();
  return clean === 'true' || clean === '1' || clean === 'yes' || clean === 'sim';
}

function extractRequestedCnpj(req) {
  return String(
    req.params?.cnpj ||
      req.params?.[0] ||
      req.query?.cnpj ||
      req.body?.cnpj ||
      req.headers?.['x-company-cnpj'] ||
      ''
  ).trim();
}

function parseOptionalDateFilter(rawDate, res) {
  const raw = String(rawDate || '').trim();
  if (!raw) return { ok: true, isoDate: '' };
  const normalized = normalizeFlexibleApiDate(raw);
  if (!normalized) {
    res.status(400).json({
      ok: false,
      error_code: 'INVALID_REFERENCE_DATE',
      error: 'Parâmetro date inválido. Informe data real no formato YYYY-MM-DD ou DD/MM/YYYY (ex.: 2026-12-09).'
    });
    return { ok: false, isoDate: '' };
  }
  return { ok: true, isoDate: normalized };
}

/**
 * Factory para rotas da API de Conferência Caixa (com injeção de Supabase para testes HTTP reais).
 */
export function createCashReconciliationRouter({ supabaseClient, c6ClientOptions } = {}) {
  const router = express.Router();
  const dbClient = supabaseClient || defaultSupabase;

  /**
   * @openapi
   * /api/v1/cash-reconciliation/health:
   *   get:
   *     summary: Verifica disponibilidade da API de ingestão do PDV para Conferência Caixa
   *     tags: [CashReconciliation]
   *     responses:
   *       200:
   *         description: Serviço online
   */
  router.get('/health', (_req, res) => {
    res.json({
      ok: true,
      service: 'cash-reconciliation-pdv-api',
      timestamp: new Date().toISOString()
    });
  });

  /**
   * @openapi
   * /api/v1/cash-reconciliation/ingest:
   *   post:
   *     summary: Recebe os 7 relatórios do PDV (lote ou parcial) via multipart/form-data ou JSON base64 usando CNPJ
   *     tags: [CashReconciliation]
   *     responses:
   *       200:
   *         description: Rascunho do dia mesclado e recalculado
   *       201:
   *         description: Novo rascunho de conferência criado automaticamente
   */
  router.post('/ingest', (req, res, next) => void handleIngestUpload(req, res, next, dbClient), async (req, res) => {
    try {
      const rawCnpj = req.body?.cnpj || req.query?.cnpj || req.headers['x-company-cnpj'] || '';
      const authCtx = await authorizeRequestByCnpj(req, res, dbClient, rawCnpj);
      if (!authCtx) return;

      const body = req.body || {};
      const isDryRun =
        parseTruthyFlag(req.query?.dry_run) ||
        parseTruthyFlag(body.dry_run) ||
        parseTruthyFlag(req.headers['x-dry-run']);

      const rawDateInput = body.reference_date !== undefined ? String(body.reference_date).trim() : '';
      const explicitDateRaw = rawDateInput ? normalizeFlexibleApiDate(rawDateInput) : '';
      if (rawDateInput && !explicitDateRaw) {
        return res.status(400).json({
          ok: false,
          error_code: 'INVALID_REFERENCE_DATE',
          error: 'Data reference_date inválida. Utilize YYYY-MM-DD ou DD/MM/YYYY válido (ex.: 2026-12-09).'
        });
      }

      const { cleanCnpj, company, rules, apiConfig } = authCtx;

      // Coleta arquivos tanto de multipart (.any()) quanto de JSON body.files[]
      const rawInputs = [];
      if (Array.isArray(req.files)) {
        for (const f of req.files) {
          rawInputs.push({
            fileName: f.originalname || f.fieldname || 'relatorio.dat',
            buffer: f.buffer
          });
        }
      }
      if (Array.isArray(body.files)) {
        for (const f of body.files) {
          if (f && typeof f === 'object') {
            rawInputs.push({
              fileName: f.fileName || f.filename || f.file_name || f.name || 'relatorio.dat',
              contentBase64: f.contentBase64 ?? f.base64 ?? f.content_base64 ?? f.data_base64,
              contentText: f.contentText ?? f.text ?? f.content_text,
              password: f.password
            });
          }
        }
      }

      if (rawInputs.length === 0) {
        return res.status(400).json({
          ok: false,
          error_code: 'NO_FILES_PROVIDED',
          error: 'Nenhum arquivo enviado. Anexe ao menos 1 relatório em multipart ("files") ou JSON ("files[]").'
        });
      }

      if (rawInputs.length > MAX_UPLOAD_FILES) {
        return res.status(400).json({
          ok: false,
          error_code: 'TOO_MANY_FILES',
          error: `Limite máximo de ${MAX_UPLOAD_FILES} arquivos por requisição excedido.`
        });
      }

      const rulesConfig = mergeCompanyFormulaRules(rules);
      const savedPasswords = extractSavedPasswordsFromRules(rules);
      const companyRoutineProfile = parseRoutineProfileFromRules(rules);
      const filePasswordsMap = parseFilePasswordsInput(body.file_passwords);

      const parsedFilesReport = [];
      const allParsedResults = [];

      for (const rawFile of rawInputs) {
        const decoded = decodeIngestedFilePayload(rawFile);
        if (!decoded.ok) {
          const errObj = {
            fileName: decoded.fileName,
            fileType: 'unknown',
            status: 'error',
            errorMessage: decoded.error,
            rowCount: 0,
            periodStart: '',
            periodEnd: '',
            warnings: []
          };
          parsedFilesReport.push(errObj);
          allParsedResults.push(errObj);
          continue;
        }

        const explicitPassword =
          rawFile.password ||
          filePasswordsMap[decoded.fileName] ||
          (Array.isArray(filePasswordsMap) ? filePasswordsMap[0] : undefined) ||
          (typeof filePasswordsMap.default === 'string' ? filePasswordsMap.default : undefined);

        const parsed = await parseUploadedCashFile({
          fileName: decoded.fileName,
          arrayBuffer: decoded.bytes,
          textContent: decoded.textContent,
          password: explicitPassword,
          savedPasswords,
          rulesConfig: rulesConfig || DEFAULT_FORMULA_CONFIG,
          tenantSettings: company.settings || {}
        });

        const enriched = {
          ...parsed,
          fileSizeBytes: decoded.bytes?.length || 0
        };
        allParsedResults.push(enriched);
        parsedFilesReport.push({
          fileName: enriched.fileName,
          fileType: enriched.fileType || 'unknown',
          status: enriched.status || 'error',
          rowCount: Array.isArray(enriched.rows) ? enriched.rows.length : 0,
          periodStart: enriched.periodStart || '',
          periodEnd: enriched.periodEnd || '',
          errorMessage: enriched.errorMessage || undefined,
          warnings: enriched.warnings || []
        });
      }

      const validIncoming = allParsedResults.filter((r) => r && r.status === 'ok');
      if (validIncoming.length === 0) {
        return res.status(422).json({
          ok: false,
          error_code: 'UNPROCESSABLE_FILES',
          cnpj: cleanCnpj,
          error: 'Nenhum dos arquivos enviados pôde ser processado com sucesso.',
          files: parsedFilesReport
        });
      }

      const referenceDate = resolveBatchReferenceDate(validIncoming, explicitDateRaw);
      const explicitShiftRaw = body.shift_label !== undefined ? String(body.shift_label).trim() : '';

      const responsePayload = await withTenantIngestLock(company.id, async () => {
        const { data: sameDateSessions, error: sessLookupErr } = await dbClient
          .from('cash_reconciliation_sessions')
          .select('*')
          .eq('tenant_id', company.id)
          .eq('reference_date', referenceDate)
          .order('created_at', { ascending: false });

        if (sessLookupErr) throw sessLookupErr;

        let targetDecision = resolvePdvApiTargetSessionAction({
          existingSessions: sameDateSessions || [],
          referenceDate,
          shiftLabel: explicitShiftRaw
        });

        const resolvedShiftLabel =
          explicitShiftRaw ||
          targetDecision.targetDraftSession?.shift_label ||
          'Diário';

        let finalParsedFiles = validIncoming;
        let mergeStats = { replacedCount: 0, addedCount: validIncoming.length, preservedBankCount: 0 };
        let baseManualInputs = {
          shiftLabel: resolvedShiftLabel,
          notes: ''
        };
        let baseManualResolutions = [];
        let existingAiAnalysis = null;
        let existingOperator = '';

        if (targetDecision.action === 'merge_draft' && targetDecision.targetDraftSession) {
          const draft = targetDecision.targetDraftSession;
          const summaryObj = draft.reconciled_summary || {};
          const existingSnap = Array.isArray(summaryObj.parsedFilesSnapshot)
            ? summaryObj.parsedFilesSnapshot
            : [];
          const mergeRes = mergePdvApiParsedFiles(existingSnap, validIncoming);
          finalParsedFiles = mergeRes.mergedFiles;
          mergeStats = {
            replacedCount: mergeRes.replacedCount,
            addedCount: mergeRes.addedCount,
            preservedBankCount: mergeRes.preservedBankCount
          };
          if (summaryObj.manualInputs && typeof summaryObj.manualInputs === 'object') {
            baseManualInputs = { ...summaryObj.manualInputs };
          }
          if (Array.isArray(summaryObj.manualResolutions)) {
            baseManualResolutions = summaryObj.manualResolutions;
          }
          existingAiAnalysis = draft.ai_last_analysis || null;
          existingOperator = draft.operator_name || '';
        } else {
          const initMerge = mergePdvApiParsedFiles([], validIncoming);
          finalParsedFiles = initMerge.mergedFiles;
        }

        if (body.cash_drawer_counted_cents !== undefined && body.cash_drawer_counted_cents !== '') {
          const countedCents = Math.round(Number(body.cash_drawer_counted_cents));
          if (Number.isFinite(countedCents)) {
            baseManualInputs.cashCountedCents = countedCents;
          }
        } else if (body.cash_drawer_counted !== undefined && body.cash_drawer_counted !== '') {
          const countedReais = Number(String(body.cash_drawer_counted).replace(',', '.'));
          if (Number.isFinite(countedReais)) {
            baseManualInputs.cashCountedCents = Math.round(countedReais * 100);
          }
        }

        if (body.notes && String(body.notes).trim()) {
          baseManualInputs.notes = String(body.notes).trim();
        }
        baseManualInputs.shiftLabel = resolvedShiftLabel;

        const reconResult = runCashReconciliation({
          parsedFiles: finalParsedFiles,
          rulesConfig: rulesConfig || DEFAULT_FORMULA_CONFIG,
          manualInputs: baseManualInputs,
          manualResolutions: baseManualResolutions,
          companyRoutineProfile
        });

        if (explicitDateRaw && reconResult.referenceDate && reconResult.referenceDate !== explicitDateRaw) {
          const prevWarn = Array.isArray(reconResult.periodDiagnostics?.validationWarnings)
            ? reconResult.periodDiagnostics.validationWarnings
            : [];
          reconResult.periodDiagnostics = {
            ...(reconResult.periodDiagnostics || {}),
            explicitDateOverride: explicitDateRaw,
            validationWarnings: [
              ...prevWarn,
              {
                code: 'explicit_reference_date_override',
                severity: 'warning',
                message: `Competência fixada em ${explicitDateRaw} pela requisição da API PDV (arquivos internos apontavam ${reconResult.referenceDate}).`
              }
            ]
          };
        }
        if (explicitDateRaw) {
          reconResult.referenceDate = explicitDateRaw;
        }

        const explicitOperator = String(body.operator_name || '').trim();
        if (explicitOperator) {
          reconResult.operatorName = explicitOperator;
        } else if (!reconResult.operatorName && existingOperator) {
          reconResult.operatorName = existingOperator;
        }
        reconResult.storeName = company.name || reconResult.storeName || '';
        reconResult.status = 'draft';

        const batchId = `pdv_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
        const nowIso = new Date().toISOString();
        const pdvApiSource = {
          cnpj: cleanCnpj,
          lastIngestedAt: nowIso,
          batchId,
          shiftLabel: resolvedShiftLabel,
          sourceChannel: 'pdv_api',
          filesCountFromApi: finalParsedFiles.filter((f) => PDV_API_FILE_TYPES.has(f.fileType)).length,
          totalFilesInSession: finalParsedFiles.length,
          lastFileTypes: validIncoming.map((f) => f.fileType)
        };

        const { sessionPayload, filePayloads, itemPayloads } = buildSessionPersistencePayload({
          tenantId: company.id,
          userEmail: `pdv-api:${cleanCnpj}`,
          parsedFiles: finalParsedFiles,
          result: reconResult,
          manualInputs: baseManualInputs,
          manualResolutions: baseManualResolutions,
          aiAnalysis: existingAiAnalysis,
          pdvApiSource,
          markClosed: false,
          preservedClosedAt: null
        });

        const checklistSummary = formatChecklistSummary(reconResult.reportCompleteness);

        if (isDryRun) {
          return {
            httpCode: 200,
            body: {
              ok: true,
              dry_run: true,
              ready_for_production: true,
              action: 'dry_run_validated',
              would_action: targetDecision.action,
              cnpj: cleanCnpj,
              tenant_id: company.id,
              tenant_name: company.name,
              session_id: null,
              batch_id: null,
              reference_date: reconResult.referenceDate,
              shift_label: resolvedShiftLabel,
              status: 'dry_run',
              health_score: sessionPayload.health_score,
              totals: {
                system_total_cents: sessionPayload.system_total_cents,
                real_total_cents: sessionPayload.real_total_cents,
                diff_cents: sessionPayload.diff_cents
              },
              merge_stats: mergeStats,
              checklist: checklistSummary,
              files: parsedFilesReport
            }
          };
        }

        let savedSessionId = '';
        let actualAction = targetDecision.action;

        if (actualAction === 'merge_draft' && targetDecision.targetDraftSession?.id) {
          const draftId = targetDecision.targetDraftSession.id;
          const { data: updatedSess, error: updErr } = await dbClient
            .from('cash_reconciliation_sessions')
            .update(sessionPayload)
            .eq('id', draftId)
            .eq('tenant_id', company.id)
            .is('closed_at', null)
            .neq('status', 'closed')
            .select('id')
            .maybeSingle();
          if (updErr) throw updErr;

          if (updatedSess?.id) {
            savedSessionId = updatedSess.id;
            const { error: delItemsErr } = await dbClient
              .from('cash_reconciliation_items')
              .delete()
              .eq('session_id', savedSessionId)
              .eq('tenant_id', company.id);
            if (delItemsErr) throw delItemsErr;

            const { error: delFilesErr } = await dbClient
              .from('cash_reconciliation_files')
              .delete()
              .eq('session_id', savedSessionId)
              .eq('tenant_id', company.id);
            if (delFilesErr) throw delFilesErr;
          } else {
            // Proteção contábil contra corrida: sessão foi fechada concorrentemente entre SELECT e UPDATE
            actualAction = 'create_alongside_closed';
          }
        }

        if (actualAction !== 'merge_draft') {
          const { data: insertedSess, error: insErr } = await dbClient
            .from('cash_reconciliation_sessions')
            .insert(sessionPayload)
            .select('id')
            .single();
          if (insErr) throw insErr;
          savedSessionId = insertedSess.id;
        }

        if (filePayloads.length > 0) {
          const { error: insFilesErr } = await dbClient
            .from('cash_reconciliation_files')
            .insert(filePayloads.map((f) => ({ ...f, session_id: savedSessionId })));
          if (insFilesErr) throw insFilesErr;
        }

        if (itemPayloads.length > 0) {
          for (let i = 0; i < itemPayloads.length; i += 200) {
            const chunk = itemPayloads.slice(i, i + 200).map((it) => ({ ...it, session_id: savedSessionId }));
            const { error: insItemsErr } = await dbClient.from('cash_reconciliation_items').insert(chunk);
            if (insItemsErr) throw insItemsErr;
          }
        }

        await touchPdvApiLastUsed(dbClient, company.id, rules, apiConfig);

        const responseAction =
          actualAction === 'merge_draft'
            ? 'merged'
            : actualAction === 'create_alongside_closed'
              ? 'created_new_draft_alongside_closed'
              : 'created';

        return {
          httpCode: responseAction === 'merged' ? 200 : 201,
          body: {
            ok: true,
            action: responseAction,
            cnpj: cleanCnpj,
            tenant_id: company.id,
            tenant_name: company.name,
            session_id: savedSessionId,
            batch_id: batchId,
            reference_date: reconResult.referenceDate,
            shift_label: resolvedShiftLabel,
            status: sessionPayload.status,
            health_score: sessionPayload.health_score,
            totals: {
              system_total_cents: sessionPayload.system_total_cents,
              real_total_cents: sessionPayload.real_total_cents,
              diff_cents: sessionPayload.diff_cents
            },
            merge_stats: mergeStats,
            checklist: checklistSummary,
            files: parsedFilesReport
          }
        };
      });

      return res.status(responsePayload.httpCode).json(responsePayload.body);
    } catch (err) {
      console.error('[CashPDVApi] Erro em POST /ingest:', err);
      return res.status(500).json({
        ok: false,
        error_code: 'INGEST_INTERNAL_ERROR',
        error: extractCashErrorMessage(err, 'Erro interno ao processar relatórios do PDV.')
      });
    }
  });

  /**
   * @openapi
   * /api/v1/cash-reconciliation/by-cnpj/{cnpj}:
   *   get:
   *     summary: Consulta sessões e arquivos recebidos para o CNPJ da empresa
   *     tags: [CashReconciliation]
   *     responses:
   *       200:
   *         description: Sessões e snapshots encontrados para o CNPJ
   */
  const handleByCnpj = async (req, res) => {
    try {
      const authCtx = await authorizeRequestByCnpj(req, res, dbClient, extractRequestedCnpj(req), {
        allowTenantUserJwt: true
      });
      if (!authCtx) return;

      const dateCheck = parseOptionalDateFilter(req.query?.date, res);
      if (!dateCheck.ok) return;

      const { cleanCnpj, company } = authCtx;
      const filterDate = dateCheck.isoDate;
      const limit = Math.min(50, Math.max(1, Number(req.query?.limit || 15) || 15));
      const includeFiles = String(req.query?.include_files || '').toLowerCase() === 'true';

      let query = dbClient
        .from('cash_reconciliation_sessions')
        .select('*')
        .eq('tenant_id', company.id);

      if (filterDate) {
        query = query.eq('reference_date', filterDate);
      }

      const { data: sessionRows, error: sessErr } = await query
        .order('reference_date', { ascending: false })
        .order('created_at', { ascending: false })
        .limit(limit);

      if (sessErr) throw sessErr;

      const list = Array.isArray(sessionRows) ? sessionRows : [];
      const records = list.map((sess) => {
        const sum = sess.reconciled_summary || {};
        const pdvMeta = sum.pdvApiSource || null;
        const snap = Array.isArray(sum.parsedFilesSnapshot) ? sum.parsedFilesSnapshot : [];
        const baseRecord = {
          sessionId: sess.id,
          cnpj: pdvMeta?.cnpj || cleanCnpj,
          referenceDate: sess.reference_date,
          shiftLabel: sess.shift_label || 'Diário',
          status: sess.status,
          closedAt: sess.closed_at || null,
          healthScore: Number(sess.health_score ?? 0),
          systemTotalCents: Number(sess.system_total_cents || 0),
          realTotalCents: Number(sess.real_total_cents || 0),
          diffCents: Number(sess.diff_cents || 0),
          ingestedViaApi: Boolean(pdvMeta),
          batchId: pdvMeta?.batchId || null,
          filesCountFromApi: Number(
            pdvMeta?.filesCountFromApi ?? snap.filter((f) => PDV_API_FILE_TYPES.has(f.fileType)).length
          ),
          lastIngestedAt: pdvMeta?.lastIngestedAt || sess.updated_at || sess.created_at || '',
          reportCompleteness: sum.reportCompleteness || null,
          files: snap.map((f) => ({
            fileName: f.fileName,
            fileType: f.fileType,
            rowCount: Array.isArray(f.rows) ? f.rows.length : 0,
            parseStatus: f.status || 'ok',
            periodStart: f.periodStart || '',
            periodEnd: f.periodEnd || ''
          }))
        };
        if (includeFiles) {
          baseRecord.parsedFilesSnapshot = snap;
        }
        return baseRecord;
      });

      return res.json({
        ok: true,
        cnpj: cleanCnpj,
        formatted_cnpj: formatCnpjMask(cleanCnpj),
        tenant_id: company.id,
        tenant_name: company.name,
        total_records: records.length,
        records
      });
    } catch (err) {
      console.error('[CashPDVApi] Erro em GET /by-cnpj/:cnpj:', err);
      return res.status(500).json({
        ok: false,
        error: extractCashErrorMessage(err, 'Erro ao consultar conferências pelo CNPJ.')
      });
    }
  };

  router.get(['/by-cnpj', '/by-cnpj/:cnpj', '/by-cnpj/*'], handleByCnpj);

  /**
   * @openapi
   * /api/v1/cash-reconciliation/checklist/{cnpj}:
   *   get:
   *     summary: Retorna status detalhado e arquivos confirmados para o CNPJ na data/turno informado
   *     tags: [CashReconciliation]
   *     responses:
   *       200:
   *         description: Resumo do checklist e lista dos arquivos recebidos no dia
   */
  const handleChecklist = async (req, res) => {
    try {
      const authCtx = await authorizeRequestByCnpj(req, res, dbClient, extractRequestedCnpj(req), {
        allowTenantUserJwt: true
      });
      if (!authCtx) return;

      const dateCheck = parseOptionalDateFilter(req.query?.date, res);
      if (!dateCheck.ok) return;

      const { cleanCnpj, company } = authCtx;
      const filterDate = dateCheck.isoDate;
      const filterShift = String(req.query?.shift_label || '').trim().toLowerCase();
      const filterSessionId = String(req.query?.session_id || '').trim();

      let query = dbClient
        .from('cash_reconciliation_sessions')
        .select('id, reference_date, shift_label, status, closed_at, health_score, reconciled_summary, created_at, updated_at')
        .eq('tenant_id', company.id);

      if (filterDate) {
        query = query.eq('reference_date', filterDate);
      }
      if (filterSessionId) {
        query = query.eq('id', filterSessionId);
      }

      const { data: sessions, error } = await query
        .order('reference_date', { ascending: false })
        .order('created_at', { ascending: false })
        .limit(10);

      if (error) throw error;

      const rows = Array.isArray(sessions) ? sessions : [];
      const matchedRows = filterShift
        ? rows.filter((s) => String(s?.shift_label || 'Diário').trim().toLowerCase() === filterShift)
        : rows;
      const latest = matchedRows[0] || null;

      if (!latest) {
        return res.json({
          ok: true,
          cnpj: cleanCnpj,
          tenant_id: company.id,
          found: false,
          reference_date: filterDate || null,
          received_pdv_types: [],
          received_files: [],
          missing_reports: [],
          sessions_on_date_count: 0
        });
      }

      const sum = latest.reconciled_summary || {};
      const pdvMeta = sum.pdvApiSource || null;
      const snap = Array.isArray(sum.parsedFilesSnapshot) ? sum.parsedFilesSnapshot : [];
      const checklistSummary = formatChecklistSummary(sum.reportCompleteness);
      const receivedFiles = snap.map((f) => ({
        fileName: f.fileName,
        fileType: f.fileType,
        rowCount: Array.isArray(f.rows) ? f.rows.length : 0,
        parseStatus: f.status || 'ok',
        periodStart: f.periodStart || '',
        periodEnd: f.periodEnd || ''
      }));

      return res.json({
        ok: true,
        cnpj: cleanCnpj,
        tenant_id: company.id,
        found: true,
        session_id: latest.id,
        reference_date: latest.reference_date,
        shift_label: latest.shift_label || 'Diário',
        status: latest.status,
        closed_at: latest.closed_at || null,
        batch_id: pdvMeta?.batchId || null,
        last_ingested_at: pdvMeta?.lastIngestedAt || latest.updated_at || latest.created_at || null,
        health_score: Number(latest.health_score ?? 0),
        checklist_score: checklistSummary.score,
        completed_count: checklistSummary.completedCount,
        expected_count: checklistSummary.expectedCount,
        received_pdv_types: snap.filter((f) => PDV_API_FILE_TYPES.has(f.fileType)).map((f) => f.fileType),
        received_files: receivedFiles,
        missing_reports: checklistSummary.missingReports,
        sessions_on_date_count: matchedRows.length
      });
    } catch (err) {
      console.error('[CashPDVApi] Erro em GET /checklist/:cnpj:', err);
      return res.status(500).json({
        ok: false,
        error: extractCashErrorMessage(err, 'Erro ao consultar checklist do PDV pelo CNPJ.')
      });
    }
  };

  router.get(['/checklist', '/checklist/:cnpj', '/checklist/*'], handleChecklist);

  router.use('/c6', createC6BankRouter({ dbClient, c6ClientOptions }));
  router.use('/', createCashErpRouter({ dbClient }));

  return router;
}

export default createCashReconciliationRouter();
