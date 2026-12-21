import { supabase, masterSupabase } from './supabase';
import { isValidCnpjFormat, sanitizeCnpjDigits } from '../utils/cashPdvApiHelper.mjs';
import { calculateCmoOverview } from '../utils/cashCmoEngine.mjs';
import {
  extractCashErrorMessage,
  isMissingCashTableError
} from '../utils/cashReconciliationServiceHelper.mjs';
import type {
  CashAccountingIngestResponse,
  CashAccountingListResponse,
  CashCmoResponse,
  CashEmployeesListResponse,
  CashInventoryIngestResponse,
  CashInventoryListResponse,
  CashNfeIngestResponse,
  CashNfeInvoiceRow,
  CashNfeItemRow,
  CashNfeListResponse,
  CashProductCatalogRow,
  CashProductMappingRequest,
  CashProductMappingResponse,
  CashProductsListResponse,
  CashProductsSyncResponse,
  CashProductUpsertPayload,
  CashSupplierProductMappingRow,
  HrAccountingDocumentRow,
  HrEmployeeDossierSummary,
  HrEmployeeMovementRow,
  HrEmployeePatchPayload,
  HrEmployeeRow
} from '../types/cashErp';

const DEFAULT_BACKEND_SERVER_URL = 'https://owckk0k8w8soo40w40owc4ss.69.62.92.212.sslip.io';

export const ERP_NEEDS_DEPLOY_SERVER_MESSAGE =
  "O servidor backend em produção ainda precisa receber 'Deploy Server' para ativar as novas rotas ERP (NF-e, Estoque/CMV, DP & CMO).";

export class CashErpServiceError extends Error {
  status: number;
  errorCode: string;
  needsServerDeploy: boolean;
  needsApiKeyOrLogin: boolean;

  constructor(
    message: string,
    opts: {
      status?: number;
      errorCode?: string;
      needsServerDeploy?: boolean;
      needsApiKeyOrLogin?: boolean;
    } = {}
  ) {
    super(message);
    this.name = 'CashErpServiceError';
    this.status = opts.status ?? 0;
    this.errorCode = opts.errorCode ?? '';
    this.needsServerDeploy = Boolean(opts.needsServerDeploy);
    this.needsApiKeyOrLogin = Boolean(opts.needsApiKeyOrLogin);
  }
}

export function resolveErpEngineBaseUrl(): string {
  const rawBackend =
    (typeof import.meta !== 'undefined' && import.meta.env?.VITE_WHATSAPP_ENGINE_URL) ||
    DEFAULT_BACKEND_SERVER_URL;
  return String(rawBackend).trim().replace(/\/+$/, '').replace(/\/api$/i, '');
}

function resolveErpBaseApiUrl(): string {
  return `${resolveErpEngineBaseUrl()}/api/v1/cash-reconciliation`;
}

function isRouteNotDeployed404(status: number, parsedJson: Record<string, unknown> | null): boolean {
  if (status !== 404) return false;
  const errCode = String(parsedJson?.error_code || parsedJson?.code || '').trim();
  return !errCode;
}

function normalizeValidCnpj(rawCnpj: string): string {
  const clean = sanitizeCnpjDigits(rawCnpj);
  if (!isValidCnpjFormat(clean)) {
    throw new CashErpServiceError(
      'Cadastre os 14 dígitos válidos do CNPJ da loja (em Menu & Ações ➔ API PDV) antes de sincronizar o módulo ERP.',
      { status: 400, errorCode: 'INVALID_CNPJ' }
    );
  }
  return clean;
}

async function buildErpAuthContext(
  tenantId: string,
  apiKey?: string
): Promise<{
  headers: Record<string, string>;
  hasAuthCredential: boolean;
}> {
  const headers: Record<string, string> = {
    Accept: 'application/json'
  };
  const cleanTenant = String(tenantId || '').trim();
  if (cleanTenant) {
    headers['x-tenant-id'] = cleanTenant;
  }
  const cleanApiKey = String(apiKey || '').trim();
  if (cleanApiKey) {
    headers['x-api-key'] = cleanApiKey;
  }
  const authRes = await supabase.auth.getSession().catch(() => ({ data: { session: null } }));
  const userJwt = String(authRes?.data?.session?.access_token || '').trim();
  if (userJwt) {
    headers.Authorization = `Bearer ${userJwt}`;
  }
  return {
    headers,
    hasAuthCredential: Boolean(cleanApiKey || userJwt)
  };
}

async function requestErpJson<T>(
  path: string,
  init: RequestInit,
  authParams: { tenantId: string; apiKey?: string; allowUnauthenticated?: boolean }
): Promise<{ ok: true; data: T } | { ok: false; routeNotDeployed: boolean; error: CashErpServiceError }> {
  const { headers: authHeaders, hasAuthCredential } = await buildErpAuthContext(
    authParams.tenantId,
    authParams.apiKey
  );

  if (!hasAuthCredential && !authParams.allowUnauthenticated) {
    return {
      ok: false,
      routeNotDeployed: false,
      error: new CashErpServiceError(
        'Para enviar ou gravar dados no servidor ERP, ative a chave em "Menu & Ações ➔ API PDV" ou entre com sua conta autenticada.',
        { status: 401, errorCode: 'MISSING_API_KEY', needsApiKeyOrLogin: true }
      )
    };
  }

  const mergedHeaders: Record<string, string> = {
    ...authHeaders,
    ...((init.headers as Record<string, string> | undefined) || {})
  };

  let res: Response;
  try {
    res = await fetch(`${resolveErpBaseApiUrl()}${path}`, {
      ...init,
      headers: mergedHeaders
    });
  } catch (err: unknown) {
    return {
      ok: false,
      routeNotDeployed: true,
      error: new CashErpServiceError(
        extractCashErrorMessage(err, 'Falha de conexão com o servidor backend ERP.'),
        { status: 0, errorCode: 'NETWORK_ERROR' }
      )
    };
  }

  const contentType = String(res.headers.get('content-type') || '').toLowerCase();
  const parsedJson = contentType.includes('application/json')
    ? ((await res.json().catch(() => null)) as Record<string, unknown> | null)
    : null;

  if (isRouteNotDeployed404(res.status, parsedJson)) {
    return {
      ok: false,
      routeNotDeployed: true,
      error: new CashErpServiceError(ERP_NEEDS_DEPLOY_SERVER_MESSAGE, {
        status: 404,
        errorCode: 'ROUTE_NOT_DEPLOYED',
        needsServerDeploy: true
      })
    };
  }

  if (!res.ok || !parsedJson?.ok) {
    const errCode = String(parsedJson?.error_code || '');
    const errMsg =
      typeof parsedJson?.error === 'string'
        ? parsedJson.error
        : typeof parsedJson?.message === 'string'
          ? parsedJson.message
          : `Erro HTTP ${res.status} na API ERP.`;
    return {
      ok: false,
      routeNotDeployed: false,
      error: new CashErpServiceError(errMsg, {
        status: res.status,
        errorCode: errCode,
        needsApiKeyOrLogin: res.status === 401 || errCode === 'MISSING_API_KEY'
      })
    };
  }

  return { ok: true, data: parsedJson as unknown as T };
}

function toSafeEmployeeSummary(movements: HrEmployeeMovementRow[]): HrEmployeeDossierSummary {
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
    const mType = String(m.movement_type || '').toLowerCase();
    const desc = String(m.description || '').toUpperCase();
    const earn = Math.round(Number(m.earnings_cents || 0));
    const disc = Math.round(Number(m.discounts_cents || 0));
    const net = Math.round(Number(m.net_cents || 0));
    const fgts = Math.round(Number(m.fgts_cents || 0));
    const hrs = Number(m.reference_hours || 0);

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
    overtime_hours: Number(overtime_hours.toFixed(2)),
    overtime_cents,
    absences_count,
    vales_cents,
    vacation_cents,
    thirteenth_cents,
    movements_count: movements.length
  };
}

// ============================================================================
// 1. NF-E XML & FILA MANUAL
// ============================================================================

export const NFE_UPLOAD_BATCH_SIZE = 40;

export function chunkNfeUploadFiles<T>(files: readonly T[], maxBatchSize = NFE_UPLOAD_BATCH_SIZE): T[][] {
  const safeBatchSize = Math.max(1, Math.min(NFE_UPLOAD_BATCH_SIZE, Math.floor(maxBatchSize || NFE_UPLOAD_BATCH_SIZE)));
  const chunks: T[][] = [];
  for (let i = 0; i < files.length; i += safeBatchSize) {
    chunks.push(files.slice(i, i + safeBatchSize));
  }
  return chunks;
}

export async function ingestNfeXmlFiles(params: {
  tenantId: string;
  cnpj: string;
  apiKey?: string;
  files: File[];
  dryRun?: boolean;
  batchSize?: number;
  onBatchProgress?: (progress: {
    currentBatch: number;
    totalBatches: number;
    processedFiles: number;
    totalFiles: number;
  }) => void;
}): Promise<CashNfeIngestResponse> {
  const cleanCnpj = normalizeValidCnpj(params.cnpj);
  if (!params.files || params.files.length === 0) {
    throw new CashErpServiceError('Selecione ao menos 1 arquivo XML de NF-e para enviar.', {
      status: 400,
      errorCode: 'NO_FILES_PROVIDED'
    });
  }

  const chunks = chunkNfeUploadFiles(params.files, params.batchSize ?? NFE_UPLOAD_BATCH_SIZE);
  const totalFiles = params.files.length;
  const totalBatches = chunks.length;

  const merged: CashNfeIngestResponse = {
    ok: true,
    dry_run: Boolean(params.dryRun),
    cnpj: cleanCnpj,
    tenant_id: String(params.tenantId || '').trim(),
    tenant_name: undefined,
    created_count: 0,
    duplicates_skipped: 0,
    manual_pending_count: 0,
    auto_matched_count: 0,
    movements_created: 0,
    invoices: [],
    duplicates: [],
    items: [],
    files: []
  };

  let processedFiles = 0;

  for (let idx = 0; idx < chunks.length; idx++) {
    const batchFiles = chunks[idx];
    params.onBatchProgress?.({
      currentBatch: idx + 1,
      totalBatches,
      processedFiles,
      totalFiles
    });

    const form = new FormData();
    form.append('cnpj', cleanCnpj);
    if (params.dryRun) form.append('dry_run', 'true');
    for (const f of batchFiles) {
      form.append('files', f, f.name);
    }

    const res = await requestErpJson<CashNfeIngestResponse>(
      '/nfe/ingest',
      { method: 'POST', body: form },
      { tenantId: params.tenantId, apiKey: params.apiKey }
    );

    if (!res.ok) {
      if (idx > 0 && (merged.created_count > 0 || merged.duplicates_skipped > 0)) {
        throw new CashErpServiceError(
          `Lote ${idx + 1}/${totalBatches} falhou após processar ${processedFiles}/${totalFiles} arquivo(s) (${merged.created_count} NF-e importada(s)): ${res.error.message}`,
          {
            status: res.error.status,
            errorCode: res.error.errorCode,
            needsServerDeploy: res.error.needsServerDeploy,
            needsApiKeyOrLogin: res.error.needsApiKeyOrLogin
          }
        );
      }
      throw res.error;
    }

    const batch = res.data;
    processedFiles += batchFiles.length;

    merged.dry_run = Boolean(batch.dry_run ?? merged.dry_run);
    merged.cnpj = batch.cnpj || merged.cnpj;
    merged.tenant_id = batch.tenant_id || merged.tenant_id;
    if (batch.tenant_name) merged.tenant_name = batch.tenant_name;
    merged.created_count += Number(batch.created_count || 0);
    merged.duplicates_skipped += Number(batch.duplicates_skipped || 0);
    merged.manual_pending_count += Number(batch.manual_pending_count || 0);
    merged.auto_matched_count += Number(batch.auto_matched_count || 0);
    merged.movements_created += Number(batch.movements_created || 0);
    if (Array.isArray(batch.invoices)) merged.invoices.push(...batch.invoices);
    if (Array.isArray(batch.duplicates)) merged.duplicates.push(...batch.duplicates);
    if (Array.isArray(batch.items)) merged.items.push(...batch.items);
    if (Array.isArray(batch.files)) merged.files.push(...batch.files);

    params.onBatchProgress?.({
      currentBatch: idx + 1,
      totalBatches,
      processedFiles,
      totalFiles
    });
  }

  return merged;
}

export async function fetchNfeInvoices(params: {
  tenantId: string;
  cnpj: string;
  apiKey?: string;
  status?: 'all' | 'manual_pending' | 'auto_matched' | 'manual_resolved' | 'ignored';
  limit?: number;
  includeItems?: boolean;
}): Promise<CashNfeListResponse> {
  const cleanCnpj = normalizeValidCnpj(params.cnpj);
  const qs = new URLSearchParams({
    status: params.status || 'all',
    limit: String(params.limit || 50),
    include_items: params.includeItems === false ? 'false' : 'true'
  });

  const apiRes = await requestErpJson<CashNfeListResponse>(
    `/nfe/${cleanCnpj}?${qs.toString()}`,
    { method: 'GET' },
    { tenantId: params.tenantId, apiKey: params.apiKey }
  );

  if (apiRes.ok) {
    return { ...apiRes.data, source: 'backend_api' };
  }

  if (!apiRes.routeNotDeployed && !apiRes.error.needsApiKeyOrLogin) {
    throw apiRes.error;
  }

  const cleanTenant = String(params.tenantId || '').trim();
  if (!cleanTenant) throw apiRes.error;

  const [invRes, itemsRes] = await Promise.all([
    masterSupabase
      .from('cash_nfe_invoices')
      .select('*')
      .eq('tenant_id', cleanTenant)
      .order('issue_date', { ascending: false })
      .order('created_at', { ascending: false })
      .limit(params.limit || 50),
    masterSupabase
      .from('cash_nfe_items')
      .select('*')
      .eq('tenant_id', cleanTenant)
      .order('created_at', { ascending: false })
      .order('n_item', { ascending: true })
  ]);

  if (invRes.error || itemsRes.error) {
    const err = invRes.error || itemsRes.error;
    if (isMissingCashTableError(err)) {
      return {
        ok: true,
        cnpj: cleanCnpj,
        tenant_id: cleanTenant,
        invoices: [],
        pending_items: [],
        items: [],
        stats: {},
        source: 'supabase_fallback',
        needsServerDeploy: apiRes.error.needsServerDeploy,
        warning: apiRes.error.message
      };
    }
    throw new Error(extractCashErrorMessage(err, 'Erro ao listar notas fiscais no Supabase.'));
  }

  const invoices = (invRes.data || []) as CashNfeInvoiceRow[];
  const invMap = new Map(invoices.map((i) => [i.id, i]));
  const items = ((itemsRes.data || []) as CashNfeItemRow[]).map((it) => {
    const inv = invMap.get(it.invoice_id);
    return {
      ...it,
      invoice_number: inv?.nfe_number || '',
      invoice_serie: inv?.serie || '',
      supplier_cnpj: inv?.supplier_cnpj || null,
      supplier_name: inv?.supplier_name || null,
      issue_date: inv?.issue_date || null,
      access_key: inv?.access_key || ''
    };
  });
  const pendingItems = items.filter((it) => it.match_status === 'manual_pending');

  return {
    ok: true,
    cnpj: cleanCnpj,
    tenant_id: cleanTenant,
    invoices: invoices.map((inv) => ({
      ...inv,
      items: items.filter((it) => it.invoice_id === inv.id)
    })),
    pending_items: pendingItems,
    items: params.status && params.status !== 'all' ? items.filter((it) => it.match_status === params.status) : items,
    stats: {
      invoices_count: invoices.length,
      total_cents: invoices.reduce((s, inv) => s + Number(inv.total_cents || 0), 0),
      bonification_cents: invoices.reduce((s, inv) => s + Number(inv.bonification_cents || 0), 0),
      manual_pending_count: pendingItems.length,
      auto_matched_count: items.filter((it) => it.match_status === 'auto_matched').length,
      manual_resolved_count: items.filter((it) => it.match_status === 'manual_resolved').length
    },
    source: 'supabase_fallback',
    needsServerDeploy: apiRes.error.needsServerDeploy,
    warning: apiRes.error.message
  };
}

// ============================================================================
// 2. CATÁLOGO PDV & REGRAS DE DE-PARA
// ============================================================================

export async function syncProductsFromPdv(params: {
  tenantId: string;
  cnpj: string;
  apiKey?: string;
  limit?: number;
  dryRun?: boolean;
}): Promise<CashProductsSyncResponse> {
  const cleanCnpj = normalizeValidCnpj(params.cnpj);
  const res = await requestErpJson<CashProductsSyncResponse>(
    '/products/sync-from-pdv',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        cnpj: cleanCnpj,
        ...(params.limit ? { limit: params.limit } : {}),
        ...(params.dryRun ? { dry_run: true } : {})
      })
    },
    { tenantId: params.tenantId, apiKey: params.apiKey }
  );

  if (!res.ok) throw res.error;
  return res.data;
}

export async function fetchProductsCatalog(params: {
  tenantId: string;
  cnpj: string;
  apiKey?: string;
  search?: string;
  itemType?: string;
  includeMappings?: boolean;
  limit?: number;
}): Promise<CashProductsListResponse> {
  const cleanCnpj = normalizeValidCnpj(params.cnpj);
  const qs = new URLSearchParams({
    include_mappings: params.includeMappings === false ? 'false' : 'true',
    limit: String(params.limit || 250)
  });
  if (params.search) qs.set('search', params.search);
  if (params.itemType && params.itemType !== 'ALL') qs.set('item_type', params.itemType);

  const apiRes = await requestErpJson<CashProductsListResponse>(
    `/products/${cleanCnpj}?${qs.toString()}`,
    { method: 'GET' },
    { tenantId: params.tenantId, apiKey: params.apiKey }
  );

  if (apiRes.ok) {
    return { ...apiRes.data, source: 'backend_api' };
  }
  if (!apiRes.routeNotDeployed && !apiRes.error.needsApiKeyOrLogin) {
    throw apiRes.error;
  }

  const cleanTenant = String(params.tenantId || '').trim();
  const [prodRes, mapRes] = await Promise.all([
    masterSupabase
      .from('cash_products_catalog')
      .select('*')
      .eq('tenant_id', cleanTenant)
      .order('name', { ascending: true }),
    masterSupabase
      .from('cash_supplier_product_mappings')
      .select('*')
      .eq('tenant_id', cleanTenant)
      .eq('is_active', true)
  ]);

  if (prodRes.error || mapRes.error) {
    const err = prodRes.error || mapRes.error;
    if (isMissingCashTableError(err)) {
      return {
        ok: true,
        cnpj: cleanCnpj,
        tenant_id: cleanTenant,
        total_count: 0,
        products: [],
        mappings: [],
        stats: {},
        source: 'supabase_fallback',
        needsServerDeploy: apiRes.error.needsServerDeploy,
        warning: apiRes.error.message
      };
    }
    throw new Error(extractCashErrorMessage(err, 'Erro ao listar catálogo no Supabase.'));
  }

  const products = ((prodRes.data || []) as CashProductCatalogRow[]).filter((p) => p.is_active !== false);
  const mappings = (mapRes.data || []) as CashSupplierProductMappingRow[];

  return {
    ok: true,
    cnpj: cleanCnpj,
    tenant_id: cleanTenant,
    total_count: products.length,
    products,
    mappings,
    stats: {
      total_products: products.length,
      fractional_count: products.filter((p) => p.allow_fractional).length,
      mappings_count: mappings.length
    },
    source: 'supabase_fallback',
    needsServerDeploy: apiRes.error.needsServerDeploy,
    warning: apiRes.error.message
  };
}

export async function upsertCatalogProduct(params: {
  tenantId: string;
  cnpj: string;
  apiKey?: string;
  product: CashProductUpsertPayload;
}): Promise<{ ok: boolean; action: 'created' | 'updated'; product: CashProductCatalogRow }> {
  const cleanCnpj = normalizeValidCnpj(params.cnpj);
  const res = await requestErpJson<{ ok: boolean; action: 'created' | 'updated'; product: CashProductCatalogRow }>(
    `/products/${cleanCnpj}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params.product)
    },
    { tenantId: params.tenantId, apiKey: params.apiKey }
  );
  if (!res.ok) throw res.error;
  return res.data;
}

export async function saveProductMapping(params: {
  tenantId: string;
  cnpj: string;
  apiKey?: string;
  payload: Omit<CashProductMappingRequest, 'cnpj'>;
}): Promise<CashProductMappingResponse> {
  const cleanCnpj = normalizeValidCnpj(params.cnpj);
  const res = await requestErpJson<CashProductMappingResponse>(
    '/products/mappings',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        cnpj: cleanCnpj,
        ...params.payload
      })
    },
    { tenantId: params.tenantId, apiKey: params.apiKey }
  );
  if (!res.ok) throw res.error;
  return res.data;
}

// ============================================================================
// 3. ESTOQUE SEMANAL EXCEL & CMV
// ============================================================================

export async function ingestInventoryExcelFiles(params: {
  tenantId: string;
  cnpj: string;
  apiKey?: string;
  files: File[];
  revenueCents?: number | null;
  periodStart?: string;
  periodEnd?: string;
  useAdjusted?: boolean;
  dryRun?: boolean;
}): Promise<CashInventoryIngestResponse> {
  const cleanCnpj = normalizeValidCnpj(params.cnpj);
  if (!params.files || params.files.length === 0) {
    throw new CashErpServiceError('Selecione ao menos 1 planilha Excel (.xlsx/.xls) de estoque/CMV.', {
      status: 400,
      errorCode: 'NO_FILES_PROVIDED'
    });
  }

  const form = new FormData();
  form.append('cnpj', cleanCnpj);
  if (params.revenueCents !== undefined && params.revenueCents !== null) {
    form.append('revenue_cents', String(Math.round(params.revenueCents)));
  }
  if (params.periodStart) form.append('period_start', params.periodStart);
  if (params.periodEnd) form.append('period_end', params.periodEnd);
  form.append('use_adjusted', params.useAdjusted === false ? 'false' : 'true');
  if (params.dryRun) form.append('dry_run', 'true');
  for (const f of params.files) {
    form.append('files', f, f.name);
  }

  const res = await requestErpJson<CashInventoryIngestResponse>(
    '/inventory/ingest',
    { method: 'POST', body: form },
    { tenantId: params.tenantId, apiKey: params.apiKey }
  );
  if (!res.ok) throw res.error;
  return res.data;
}

export async function fetchInventorySnapshots(params: {
  tenantId: string;
  cnpj: string;
  apiKey?: string;
  snapshotType?: string;
  limit?: number;
}): Promise<CashInventoryListResponse> {
  const cleanCnpj = normalizeValidCnpj(params.cnpj);
  const qs = new URLSearchParams({ limit: String(params.limit || 20) });
  if (params.snapshotType) qs.set('snapshot_type', params.snapshotType);

  const apiRes = await requestErpJson<CashInventoryListResponse>(
    `/inventory/${cleanCnpj}?${qs.toString()}`,
    { method: 'GET' },
    { tenantId: params.tenantId, apiKey: params.apiKey }
  );
  if (apiRes.ok) {
    return { ...apiRes.data, source: 'backend_api' };
  }
  if (!apiRes.routeNotDeployed && !apiRes.error.needsApiKeyOrLogin) {
    throw apiRes.error;
  }

  const cleanTenant = String(params.tenantId || '').trim();
  const { data, error } = await masterSupabase
    .from('cash_inventory_snapshots')
    .select('*')
    .eq('tenant_id', cleanTenant)
    .order('reference_date', { ascending: false })
    .order('created_at', { ascending: false })
    .limit(params.limit || 20);

  if (error) {
    if (isMissingCashTableError(error)) {
      return {
        ok: true,
        cnpj: cleanCnpj,
        tenant_id: cleanTenant,
        snapshots: [],
        latest_cmv: null,
        anomalies: [],
        source: 'supabase_fallback',
        needsServerDeploy: apiRes.error.needsServerDeploy,
        warning: apiRes.error.message
      };
    }
    throw new Error(extractCashErrorMessage(error, 'Erro ao consultar snapshots de estoque/CMV.'));
  }

  const snapshots = (data || []) as CashInventoryListResponse['snapshots'];
  const cmvSnap = snapshots.find((s) => String(s.snapshot_type || '').includes('cmv')) || snapshots[0] || null;
  const anomalies = snapshots.flatMap((s) =>
    (Array.isArray(s.anomalies) ? s.anomalies : []).map((a) => ({
      ...a,
      snapshot_id: s.id,
      file_name: s.file_name || '',
      snapshot_type: s.snapshot_type
    }))
  );

  return {
    ok: true,
    cnpj: cleanCnpj,
    tenant_id: cleanTenant,
    snapshots,
    latest_cmv: cmvSnap
      ? {
          snapshot_id: cmvSnap.id,
          snapshot_type: cmvSnap.snapshot_type,
          reference_date: cmvSnap.reference_date,
          cmv_gross_cents: Number(cmvSnap.cmv_gross_cents || 0),
          cmv_adjusted_cents: Number(cmvSnap.cmv_adjusted_cents || 0),
          revenue_cents: Number(cmvSnap.revenue_cents || 0),
          cmv_percent: Number(cmvSnap.cmv_percent || 0),
          anomalies_count: Number(cmvSnap.anomalies_count || 0),
          ...(cmvSnap.summary || {})
        }
      : null,
    anomalies,
    source: 'supabase_fallback',
    needsServerDeploy: apiRes.error.needsServerDeploy,
    warning: apiRes.error.message
  };
}

// ============================================================================
// 4. CONTABILIDADE / DP, COLABORADORES & CMO / PRIME COST
// ============================================================================

export async function ingestAccountingFiles(params: {
  tenantId: string;
  cnpj: string;
  apiKey?: string;
  files: File[];
  competence?: string;
  dryRun?: boolean;
}): Promise<CashAccountingIngestResponse> {
  const cleanCnpj = normalizeValidCnpj(params.cnpj);
  if (!params.files || params.files.length === 0) {
    throw new CashErpServiceError('Selecione ao menos 1 arquivo de DP/Contabilidade (PDF, CSV ou XLSX).', {
      status: 400,
      errorCode: 'NO_FILES_PROVIDED'
    });
  }

  const form = new FormData();
  form.append('cnpj', cleanCnpj);
  if (params.competence) form.append('competence', params.competence);
  if (params.dryRun) form.append('dry_run', 'true');
  for (const f of params.files) {
    form.append('files', f, f.name);
  }

  const res = await requestErpJson<CashAccountingIngestResponse>(
    '/accounting/ingest',
    { method: 'POST', body: form },
    { tenantId: params.tenantId, apiKey: params.apiKey }
  );
  if (!res.ok) throw res.error;
  return res.data;
}

export async function fetchAccountingDocuments(params: {
  tenantId: string;
  cnpj: string;
  apiKey?: string;
  competence?: string;
  docType?: string;
  limit?: number;
}): Promise<CashAccountingListResponse> {
  const cleanCnpj = normalizeValidCnpj(params.cnpj);
  const qs = new URLSearchParams({ limit: String(params.limit || 50) });
  if (params.competence) qs.set('competence', params.competence);
  if (params.docType) qs.set('doc_type', params.docType);

  const apiRes = await requestErpJson<CashAccountingListResponse>(
    `/accounting/${cleanCnpj}?${qs.toString()}`,
    { method: 'GET' },
    { tenantId: params.tenantId, apiKey: params.apiKey }
  );
  if (apiRes.ok) {
    return { ...apiRes.data, source: 'backend_api' };
  }
  if (!apiRes.routeNotDeployed && !apiRes.error.needsApiKeyOrLogin) {
    throw apiRes.error;
  }

  const cleanTenant = String(params.tenantId || '').trim();
  const { data, error } = await masterSupabase
    .from('hr_accounting_documents')
    .select('*')
    .eq('tenant_id', cleanTenant)
    .order('competence', { ascending: false })
    .order('created_at', { ascending: false })
    .limit(params.limit || 50);

  if (error) {
    if (isMissingCashTableError(error)) {
      return {
        ok: true,
        cnpj: cleanCnpj,
        tenant_id: cleanTenant,
        documents: [],
        stats: {},
        source: 'supabase_fallback',
        needsServerDeploy: apiRes.error.needsServerDeploy,
        warning: apiRes.error.message
      };
    }
    throw new Error(extractCashErrorMessage(error, 'Erro ao consultar documentos contábeis.'));
  }

  const docs = (data || []) as HrAccountingDocumentRow[];
  return {
    ok: true,
    cnpj: cleanCnpj,
    tenant_id: cleanTenant,
    documents: docs,
    stats: {
      documents_count: docs.length,
      total_cents: docs.reduce((s, d) => s + Number(d.total_cents || 0), 0)
    },
    source: 'supabase_fallback',
    needsServerDeploy: apiRes.error.needsServerDeploy,
    warning: apiRes.error.message
  };
}

export async function fetchEmployeesDossier(params: {
  tenantId: string;
  cnpj: string;
  apiKey?: string;
  competence?: string;
  search?: string;
  status?: string;
  includeMovements?: boolean;
}): Promise<CashEmployeesListResponse> {
  const cleanCnpj = normalizeValidCnpj(params.cnpj);
  const qs = new URLSearchParams({
    include_movements: params.includeMovements === false ? 'false' : 'true'
  });
  if (params.competence) qs.set('competence', params.competence);
  if (params.search) qs.set('search', params.search);
  if (params.status && params.status !== 'all') qs.set('status', params.status);

  const apiRes = await requestErpJson<CashEmployeesListResponse>(
    `/employees/${cleanCnpj}?${qs.toString()}`,
    { method: 'GET' },
    { tenantId: params.tenantId, apiKey: params.apiKey }
  );
  if (apiRes.ok) {
    return { ...apiRes.data, source: 'backend_api' };
  }
  if (!apiRes.routeNotDeployed && !apiRes.error.needsApiKeyOrLogin) {
    throw apiRes.error;
  }

  const cleanTenant = String(params.tenantId || '').trim();
  const [empRes, movRes] = await Promise.all([
    masterSupabase.from('hr_employees').select('*').eq('tenant_id', cleanTenant).order('full_name', { ascending: true }),
    masterSupabase.from('hr_employee_movements').select('*').eq('tenant_id', cleanTenant).order('created_at', { ascending: false })
  ]);

  if (empRes.error || movRes.error) {
    const err = empRes.error || movRes.error;
    if (isMissingCashTableError(err)) {
      return {
        ok: true,
        cnpj: cleanCnpj,
        tenant_id: cleanTenant,
        competence: params.competence || null,
        total_count: 0,
        employees: [],
        source: 'supabase_fallback',
        needsServerDeploy: apiRes.error.needsServerDeploy,
        warning: apiRes.error.message
      };
    }
    throw new Error(extractCashErrorMessage(err, 'Erro ao consultar colaboradores.'));
  }

  const movs = (movRes.data || []) as HrEmployeeMovementRow[];
  const employees = ((empRes.data || []) as HrEmployeeRow[]).map((emp) => {
    const empMovs = movs.filter(
      (m) => m.employee_id === emp.id && (!params.competence || m.competence === params.competence)
    );
    return {
      ...emp,
      summary: toSafeEmployeeSummary(empMovs),
      ...(params.includeMovements !== false ? { movements: empMovs } : {})
    };
  });

  return {
    ok: true,
    cnpj: cleanCnpj,
    tenant_id: cleanTenant,
    competence: params.competence || null,
    total_count: employees.length,
    employees,
    source: 'supabase_fallback',
    needsServerDeploy: apiRes.error.needsServerDeploy,
    warning: apiRes.error.message
  };
}

export async function updateEmployeeDossier(params: {
  tenantId: string;
  cnpj: string;
  apiKey?: string;
  employeeId: string;
  patch: HrEmployeePatchPayload;
}): Promise<{ ok: boolean; employee: HrEmployeeRow }> {
  const cleanCnpj = normalizeValidCnpj(params.cnpj);
  const res = await requestErpJson<{ ok: boolean; employee: HrEmployeeRow }>(
    `/employees/${cleanCnpj}/${encodeURIComponent(params.employeeId)}`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params.patch)
    },
    { tenantId: params.tenantId, apiKey: params.apiKey }
  );
  if (!res.ok) throw res.error;
  return res.data;
}

export async function fetchCmoOverview(params: {
  tenantId: string;
  cnpj: string;
  apiKey?: string;
  competence?: string;
  targetCmoPercent?: number;
  revenueCents?: number;
  cmvPercent?: number;
}): Promise<CashCmoResponse> {
  const cleanCnpj = normalizeValidCnpj(params.cnpj);
  const qs = new URLSearchParams();
  if (params.competence) qs.set('competence', params.competence);
  if (params.targetCmoPercent !== undefined && Number.isFinite(params.targetCmoPercent)) {
    qs.set('target_cmo_percent', String(params.targetCmoPercent));
  }
  if (params.revenueCents !== undefined && Number.isFinite(params.revenueCents)) {
    qs.set('revenue_cents', String(Math.round(params.revenueCents)));
  }
  if (params.cmvPercent !== undefined && Number.isFinite(params.cmvPercent)) {
    qs.set('cmv_percent', String(params.cmvPercent));
  }
  const queryStr = qs.toString();

  const apiRes = await requestErpJson<CashCmoResponse>(
    `/cmo/${cleanCnpj}${queryStr ? `?${queryStr}` : ''}`,
    { method: 'GET' },
    { tenantId: params.tenantId, apiKey: params.apiKey }
  );

  if (apiRes.ok) {
    return { ...apiRes.data, source: 'backend_api' };
  }

  if (!apiRes.routeNotDeployed && !apiRes.error.needsApiKeyOrLogin) {
    throw apiRes.error;
  }

  const targetPct = params.targetCmoPercent ?? 28;
  const cleanTenant = String(params.tenantId || '').trim();

  if (cleanTenant) {
    try {
      const [docsRes, movsRes, empRes, sessRes, snapRes] = await Promise.all([
        masterSupabase.from('hr_accounting_documents').select('*').eq('tenant_id', cleanTenant),
        masterSupabase.from('hr_employee_movements').select('*').eq('tenant_id', cleanTenant),
        masterSupabase.from('hr_employees').select('*').eq('tenant_id', cleanTenant),
        masterSupabase
          .from('cash_reconciliation_sessions')
          .select('id, reference_date, system_total_cents, real_total_cents, reconciled_summary')
          .eq('tenant_id', cleanTenant),
        masterSupabase
          .from('cash_inventory_snapshots')
          .select('*')
          .eq('tenant_id', cleanTenant)
          .order('reference_date', { ascending: false })
      ]);

      const err = docsRes.error || movsRes.error || empRes.error || sessRes.error || snapRes.error;
      if (!err) {
        const accountingDocs = (docsRes.data || []) as Array<Record<string, unknown>>;
        const employeeMovements = (movsRes.data || []) as Array<Record<string, unknown>>;
        const employees = (empRes.data || []) as Array<Record<string, unknown>>;
        const rawPdvCashSessions = (sessRes.data || []) as Array<Record<string, unknown>>;
        const pdvCashSessions = rawPdvCashSessions.map((sess) => {
          if (!sess || typeof sess !== 'object') return sess;
          if (Array.isArray(sess.files) && sess.files.length > 0) return sess;
          const summary = sess.reconciled_summary as { parsedFilesSnapshot?: unknown } | null | undefined;
          const snap = Array.isArray(summary?.parsedFilesSnapshot) ? summary.parsedFilesSnapshot : [];
          return {
            ...sess,
            files: snap
          };
        });
        const snapshots = (snapRes.data || []) as Array<Record<string, unknown>>;

        let resolvedCompetence = String(params.competence || '').trim();
        if (!resolvedCompetence) {
          const docComps = accountingDocs
            .map((d) => String(d.competence || '').slice(0, 7))
            .filter((c) => /^\d{4}-\d{2}$/.test(c) && !c.endsWith('-13'))
            .sort()
            .reverse();
          resolvedCompetence = docComps[0] || new Date().toISOString().slice(0, 7);
        }

        const compSessions = pdvCashSessions.filter(
          (s) => String(s.reference_date || '').slice(0, 7) === resolvedCompetence
        );
        const revPool = compSessions.length > 0 ? compSessions : pdvCashSessions;
        const sessionsRevenueCents = revPool.reduce(
          (acc, s) => acc + Math.max(0, Math.round(Number(s.system_total_cents || s.real_total_cents || 0))),
          0
        );
        const effectiveRev =
          params.revenueCents !== undefined && Number.isFinite(params.revenueCents)
            ? Math.round(params.revenueCents)
            : sessionsRevenueCents;
        const latestCmvSnap =
          snapshots.find((s) => String(s.snapshot_type || '').includes('cmv')) || snapshots[0] || null;
        const cmvPercent =
          params.cmvPercent !== undefined && Number.isFinite(params.cmvPercent)
            ? params.cmvPercent
            : Number(latestCmvSnap?.cmv_percent || 0);

        const cmoOverview = calculateCmoOverview({
          competence: resolvedCompetence,
          revenueCents: effectiveRev,
          cmvPercent,
          targetCmoPercent: targetPct,
          accountingDocs,
          employeeMovements,
          pdvCashSessions,
          employees
        }) as unknown as CashCmoResponse['cmo_overview'];

        return {
          ok: true,
          cnpj: cleanCnpj,
          tenant_id: cleanTenant,
          cmo_overview: cmoOverview,
          revenue_sources: {
            sessions_count: compSessions.length,
            sessions_revenue_cents: sessionsRevenueCents,
            cmv_snapshot_id: (latestCmvSnap?.id as string) || null,
            cmv_percent: cmvPercent
          },
          source: 'supabase_fallback',
          needsServerDeploy: apiRes.error.needsServerDeploy,
          warning: apiRes.error.message
        };
      }
    } catch {
      // Continua para fallback mínimo
    }
  }

  return {
    ok: true,
    cnpj: cleanCnpj,
    tenant_id: params.tenantId,
    cmo_overview: {
      competence: params.competence || new Date().toISOString().slice(0, 7),
      revenueCents: 0,
      totalCmoCents: 0,
      cmoPercent: 0,
      targetCmoPercent: targetPct,
      variancePercent: -targetPct,
      status: 'no_revenue',
      primeCostPercent: 0,
      breakdown: {
        salariesGrossCents: 0,
        salariesNetCents: 0,
        advancesCents: 0,
        thirteenthGrossCents: 0,
        thirteenthNetCents: 0,
        fgtsGfdCents: 0,
        fgtsFromPayslipsFallbackCents: 0,
        effectiveFgtsCents: 0,
        darfInssCents: 0,
        darfIrrfCents: 0,
        darfPatronalCents: 0,
        darfTotalCents: 0,
        darfAddedToCmoCents: 0,
        pdvValesCents: 0,
        overtimeCents: 0,
        vacationCents: 0,
        commissionsCents: 0
      },
      byEmployee: [],
      documentsIncluded: [],
      alerts: []
    },
    source: 'supabase_fallback',
    needsServerDeploy: apiRes.error.needsServerDeploy,
    warning: apiRes.error.message
  };
}
