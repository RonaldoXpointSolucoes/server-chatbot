import { supabase } from './supabase';
import type { ParsedCashFileResult } from '../types/cashReconciliation';
import { extractCashErrorMessage } from '../utils/cashReconciliationServiceHelper.mjs';

const DEFAULT_BACKEND_SERVER_URL = 'https://owckk0k8w8soo40w40owc4ss.69.62.92.212.sslip.io';

export const C6_NEEDS_DEPLOY_SERVER_MESSAGE =
  "O servidor backend em produção ainda precisa receber 'Deploy Server' para ativar a rota mTLS do C6 Bank";

export type C6BankEnvironment = 'sandbox' | 'production';

export interface C6CertificateInfo {
  subject: string;
  issuer: string;
  validFrom: string;
  validTo: string;
  serialNumber: string;
  detectedEnvironment: C6BankEnvironment;
  embeddedCnpj: string;
}

export interface C6PaygoConfigInput {
  environment?: C6BankEnvironment;
  token?: string;
  email?: string;
  password?: string;
  merchantCnpj?: string;
}

export interface C6BankCredentialsInput {
  enabled?: boolean;
  environment?: C6BankEnvironment;
  clientId?: string;
  clientSecret?: string;
  certPem?: string;
  keyPem?: string;
  accountId?: string;
  cnpj?: string;
  paygoConfig?: C6PaygoConfigInput;
}

export interface C6BankRedactedConfig {
  configured: boolean;
  enabled: boolean;
  environment: C6BankEnvironment;
  clientId: string;
  clientIdMasked: string;
  hasClientSecret: boolean;
  hasCertificate: boolean;
  certInfo: C6CertificateInfo | null;
  accountId: string;
  cnpj: string;
  hasPaygoToken: boolean;
  paygoEnvironment: C6BankEnvironment;
  lastSyncAt: string | null;
  lastTestAt: string | null;
  lastTestOk: boolean | null;
  sessionMemoryActive?: boolean;
}

export interface C6HomologationStepResult {
  ok: boolean;
  httpStatus?: number;
  count?: number;
  expiresIn?: number;
  scopes?: string[];
  skipped?: boolean;
  detail: string;
}

export interface C6HomologationTestResult {
  ok: boolean;
  environment: C6BankEnvironment;
  certInfo: C6CertificateInfo | null;
  steps: {
    certCheck?: C6HomologationStepResult;
    mtlsHandshake?: C6HomologationStepResult;
    oauthToken?: C6HomologationStepResult;
    statementEndpoint?: C6HomologationStepResult;
    pixEndpoint?: C6HomologationStepResult;
    c6PayEndpoint?: C6HomologationStepResult;
  };
  message: string;
  needsServerDeploy?: boolean;
}

export interface C6NormalizedChargeback {
  id: string;
  kind: 'chargeback' | 'refund' | 'debit_adjust' | 'pix_return' | (string & {});
  dateStr: string;
  settlementDate: string;
  originalSaleDate: string;
  amountCents: number;
  grossCents: number;
  netCents: number;
  mdrCents: number;
  nsu: string;
  authCode: string;
  tid: string;
  bandeira: string;
  paymentType: string;
  cardNumber: string;
  terminalId: string;
  reasonCode: string;
  reasonLabel: string;
  status: string;
  memo: string;
}

export interface C6SyncModuleStatus {
  ok: boolean;
  httpStatus?: number;
  count?: number;
  skipped?: boolean;
  detail?: string;
  error?: string;
}

export interface C6RelSyncResponse {
  ok: boolean;
  environment: C6BankEnvironment;
  syncedAt: string;
  startDate: string;
  endDate: string;
  virtualOfxText: string;
  files: ParsedCashFileResult[];
  chargebacks: C6NormalizedChargeback[];
  stats: {
    statementRows: number;
    pixRows: number;
    c6PayRows: number;
    chargebacksCount: number;
  };
  moduleStatuses?: Record<string, C6SyncModuleStatus>;
  needsServerDeploy?: boolean;
  message?: string;
}

/**
 * Fallback estritamente em memória RAM da aba atual (NUNCA persiste chaves/certificados em localStorage/sessionStorage).
 */
const sessionMemoryCredentialsByTenant = new Map<string, C6BankCredentialsInput>();
const cachedRedactedConfigByTenant = new Map<string, C6BankRedactedConfig>();

export function resolveC6EngineBaseUrl(): string {
  const rawBackend =
    (typeof import.meta !== 'undefined' && import.meta.env?.VITE_WHATSAPP_ENGINE_URL) ||
    DEFAULT_BACKEND_SERVER_URL;
  return String(rawBackend).trim().replace(/\/+$/, '').replace(/\/api$/i, '');
}

function maskClientId(rawClientId?: string): string {
  const clean = String(rawClientId || '').trim();
  if (!clean) return '';
  if (clean.length <= 10) return `${clean.slice(0, 3)}•••`;
  return `${clean.slice(0, 8)}••••${clean.slice(-4)}`;
}

export function createEmptyC6RedactedConfig(tenantId = ''): C6BankRedactedConfig {
  const mem = tenantId ? sessionMemoryCredentialsByTenant.get(tenantId) : undefined;
  const hasMemCreds = Boolean(
    mem && mem.clientId && mem.clientSecret && mem.certPem && mem.keyPem
  );
  return {
    configured: hasMemCreds,
    enabled: mem?.enabled ?? hasMemCreds,
    environment: mem?.environment || 'sandbox',
    clientId: mem?.clientId || '',
    clientIdMasked: maskClientId(mem?.clientId),
    hasClientSecret: Boolean(mem?.clientSecret),
    hasCertificate: Boolean(mem?.certPem && mem?.keyPem),
    certInfo: null,
    accountId: mem?.accountId || '',
    cnpj: mem?.cnpj || '',
    hasPaygoToken: Boolean(mem?.paygoConfig?.token || mem?.paygoConfig?.password),
    paygoEnvironment: mem?.paygoConfig?.environment || mem?.environment || 'sandbox',
    lastSyncAt: null,
    lastTestAt: null,
    lastTestOk: null,
    sessionMemoryActive: hasMemCreds
  };
}

export function setSessionMemoryC6Credentials(
  tenantId: string,
  input: C6BankCredentialsInput
): C6BankCredentialsInput {
  const cleanTenant = String(tenantId || '').trim();
  if (!cleanTenant) return input;
  const prev = sessionMemoryCredentialsByTenant.get(cleanTenant) || {};
  const merged: C6BankCredentialsInput = {
    enabled: input.enabled ?? prev.enabled ?? true,
    environment: input.environment || prev.environment || 'sandbox',
    clientId: input.clientId !== undefined ? input.clientId.trim() : prev.clientId,
    clientSecret: input.clientSecret ? input.clientSecret.trim() : prev.clientSecret,
    certPem: input.certPem ? input.certPem.trim() : prev.certPem,
    keyPem: input.keyPem ? input.keyPem.trim() : prev.keyPem,
    accountId: input.accountId !== undefined ? input.accountId.trim() : prev.accountId,
    cnpj: input.cnpj !== undefined ? input.cnpj.trim() : prev.cnpj,
    paygoConfig: input.paygoConfig
      ? { ...(prev.paygoConfig || {}), ...input.paygoConfig }
      : prev.paygoConfig
  };
  sessionMemoryCredentialsByTenant.set(cleanTenant, merged);
  return merged;
}

export function getSessionMemoryC6Credentials(tenantId: string): C6BankCredentialsInput | null {
  const cleanTenant = String(tenantId || '').trim();
  if (!cleanTenant) return null;
  return sessionMemoryCredentialsByTenant.get(cleanTenant) || null;
}

export function clearSessionMemoryC6Credentials(tenantId: string): void {
  const cleanTenant = String(tenantId || '').trim();
  if (!cleanTenant) return;
  sessionMemoryCredentialsByTenant.delete(cleanTenant);
}

export function hasSessionMemoryFullMtlsCredentials(tenantId: string): boolean {
  const mem = getSessionMemoryC6Credentials(tenantId);
  return Boolean(mem && mem.clientId && mem.clientSecret && mem.certPem && mem.keyPem);
}

export function isC6ReadyForOneClickSync(
  config: C6BankRedactedConfig | null | undefined,
  tenantId: string
): boolean {
  if (config?.configured && config.enabled !== false && config.hasCertificate && config.hasClientSecret) {
    return true;
  }
  return hasSessionMemoryFullMtlsCredentials(tenantId);
}

async function buildC6AuthHeaders(tenantId: string, apiKey?: string): Promise<Record<string, string>> {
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
  return headers;
}

function normalizeRedactedConfig(
  raw: Record<string, unknown> | null | undefined,
  tenantId: string
): C6BankRedactedConfig {
  const base = createEmptyC6RedactedConfig(tenantId);
  if (!raw || typeof raw !== 'object') return base;

  const clientId = String(raw.clientId || base.clientId || '').trim();
  const hasRemoteCert = Boolean(raw.hasCertificate);
  const hasRemoteSecret = Boolean(raw.hasClientSecret);
  const configured = Boolean(raw.configured || (clientId && hasRemoteCert && hasRemoteSecret) || base.configured);

  const normalized: C6BankRedactedConfig = {
    configured,
    enabled: typeof raw.enabled === 'boolean' ? raw.enabled : base.enabled,
    environment: raw.environment === 'production' ? 'production' : raw.environment === 'sandbox' ? 'sandbox' : base.environment,
    clientId,
    clientIdMasked: String(raw.clientIdMasked || maskClientId(clientId) || base.clientIdMasked),
    hasClientSecret: hasRemoteSecret || base.hasClientSecret,
    hasCertificate: hasRemoteCert || base.hasCertificate,
    certInfo: (raw.certInfo as C6CertificateInfo | null) || null,
    accountId: String(raw.accountId ?? base.accountId ?? ''),
    cnpj: String(raw.cnpj ?? base.cnpj ?? ''),
    hasPaygoToken: Boolean(raw.hasPaygoToken || base.hasPaygoToken),
    paygoEnvironment: raw.paygoEnvironment === 'production' ? 'production' : 'sandbox',
    lastSyncAt: typeof raw.lastSyncAt === 'string' ? raw.lastSyncAt : null,
    lastTestAt: typeof raw.lastTestAt === 'string' ? raw.lastTestAt : null,
    lastTestOk: typeof raw.lastTestOk === 'boolean' ? raw.lastTestOk : null,
    sessionMemoryActive: base.sessionMemoryActive
  };

  if (tenantId) {
    cachedRedactedConfigByTenant.set(tenantId, normalized);
  }
  return normalized;
}

function isRouteNotDeployed404(status: number, parsedJson: Record<string, unknown> | null): boolean {
  if (status !== 404) return false;
  const errCode = String(parsedJson?.error_code || parsedJson?.code || '').trim();
  return !errCode;
}

/**
 * Consulta o status da configuração mTLS do C6 Bank para a empresa atual (sem jamais trafegar chaves privadas de volta).
 */
export async function fetchC6BankConfig(params: {
  tenantId: string;
  apiKey?: string;
}): Promise<{
  ok: boolean;
  config: C6BankRedactedConfig;
  needsServerDeploy?: boolean;
  message?: string;
}> {
  const cleanTenant = String(params.tenantId || '').trim();
  if (!cleanTenant) {
    return {
      ok: false,
      config: createEmptyC6RedactedConfig(''),
      message: 'Selecione uma empresa antes de configurar o C6 Bank.'
    };
  }

  const baseUrl = resolveC6EngineBaseUrl();
  const headers = await buildC6AuthHeaders(cleanTenant, params.apiKey);

  try {
    const res = await fetch(
      `${baseUrl}/api/v1/cash-reconciliation/c6/config?tenantId=${encodeURIComponent(cleanTenant)}`,
      {
        method: 'GET',
        headers
      }
    );
    const contentType = String(res.headers.get('content-type') || '').toLowerCase();
    const json = contentType.includes('application/json')
      ? ((await res.json().catch(() => null)) as Record<string, unknown> | null)
      : null;

    if (isRouteNotDeployed404(res.status, json)) {
      return {
        ok: false,
        needsServerDeploy: true,
        config: cachedRedactedConfigByTenant.get(cleanTenant) || createEmptyC6RedactedConfig(cleanTenant),
        message: C6_NEEDS_DEPLOY_SERVER_MESSAGE
      };
    }

    if (!res.ok || !json?.ok) {
      const errMsg =
        typeof json?.error === 'string'
          ? json.error
          : typeof json?.message === 'string'
            ? json.message
            : `Falha ao consultar configuração C6 Bank (HTTP ${res.status}).`;
      return {
        ok: false,
        config: cachedRedactedConfigByTenant.get(cleanTenant) || createEmptyC6RedactedConfig(cleanTenant),
        message: errMsg
      };
    }

    const config = normalizeRedactedConfig(
      (json.config || {}) as Record<string, unknown>,
      cleanTenant
    );
    return { ok: true, config };
  } catch (err: unknown) {
    return {
      ok: false,
      config: cachedRedactedConfigByTenant.get(cleanTenant) || createEmptyC6RedactedConfig(cleanTenant),
      message: extractCashErrorMessage(err, 'Não foi possível conectar ao servidor backend do C6 Bank.')
    };
  }
}

/**
 * Salva/atualiza a configuração criptografada (AES-256-GCM no backend) e mantém fallback em memória de sessão se necessário.
 */
export async function saveC6BankConfig(params: {
  tenantId: string;
  apiKey?: string;
  credentials: C6BankCredentialsInput;
  keepInSessionMemory?: boolean;
}): Promise<{
  ok: boolean;
  config: C6BankRedactedConfig;
  needsServerDeploy?: boolean;
  savedInSessionMemoryOnly?: boolean;
  message: string;
}> {
  const cleanTenant = String(params.tenantId || '').trim();
  if (!cleanTenant) {
    throw new Error('Empresa não identificada para salvar as credenciais do C6 Bank.');
  }

  if (params.keepInSessionMemory !== false) {
    setSessionMemoryC6Credentials(cleanTenant, params.credentials);
  }

  const baseUrl = resolveC6EngineBaseUrl();
  const headers = await buildC6AuthHeaders(cleanTenant, params.apiKey);

  const res = await fetch(`${baseUrl}/api/v1/cash-reconciliation/c6/config`, {
    method: 'POST',
    headers: {
      ...headers,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      tenantId: cleanTenant,
      ...params.credentials
    })
  });

  const contentType = String(res.headers.get('content-type') || '').toLowerCase();
  const json = contentType.includes('application/json')
    ? ((await res.json().catch(() => null)) as Record<string, unknown> | null)
    : null;

  if (isRouteNotDeployed404(res.status, json)) {
    const memConfig = createEmptyC6RedactedConfig(cleanTenant);
    cachedRedactedConfigByTenant.set(cleanTenant, memConfig);
    return {
      ok: false,
      needsServerDeploy: true,
      savedInSessionMemoryOnly: true,
      config: memConfig,
      message: `${C6_NEEDS_DEPLOY_SERVER_MESSAGE}. Credenciais mantidas apenas na memória temporária desta aba.`
    };
  }

  if (!res.ok || !json?.ok) {
    const errMsg =
      typeof json?.error === 'string'
        ? json.error
        : typeof json?.message === 'string'
          ? json.message
          : `Erro ao salvar credenciais C6 Bank (HTTP ${res.status}).`;
    throw new Error(errMsg);
  }

  const config = normalizeRedactedConfig(
    (json.config || {}) as Record<string, unknown>,
    cleanTenant
  );
  return {
    ok: true,
    config,
    message: 'Configuração mTLS do C6 Bank criptografada e salva com segurança!'
  };
}

/**
 * Executa o teste ao vivo de homologação mTLS (Certificado X.509 -> Handshake mTLS -> OAuth2 -> Extrato -> PIX -> C6 Pay).
 */
export async function testC6BankHomologation(params: {
  tenantId: string;
  apiKey?: string;
  inlineCredentials?: C6BankCredentialsInput;
}): Promise<C6HomologationTestResult> {
  const cleanTenant = String(params.tenantId || '').trim();
  if (!cleanTenant) {
    throw new Error('Selecione uma empresa antes de testar a homologação C6 Bank.');
  }

  if (params.inlineCredentials) {
    setSessionMemoryC6Credentials(cleanTenant, params.inlineCredentials);
  }
  const effectiveInline = params.inlineCredentials || getSessionMemoryC6Credentials(cleanTenant) || {};

  const baseUrl = resolveC6EngineBaseUrl();
  const headers = await buildC6AuthHeaders(cleanTenant, params.apiKey);

  const res = await fetch(`${baseUrl}/api/v1/cash-reconciliation/c6/test`, {
    method: 'POST',
    headers: {
      ...headers,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      tenantId: cleanTenant,
      ...effectiveInline
    })
  });

  const contentType = String(res.headers.get('content-type') || '').toLowerCase();
  const json = contentType.includes('application/json')
    ? ((await res.json().catch(() => null)) as Record<string, unknown> | null)
    : null;

  if (isRouteNotDeployed404(res.status, json)) {
    return {
      ok: false,
      needsServerDeploy: true,
      environment: effectiveInline.environment || 'sandbox',
      certInfo: null,
      steps: {},
      message: C6_NEEDS_DEPLOY_SERVER_MESSAGE
    };
  }

  if (!json) {
    throw new Error(`Resposta inesperada ao testar homologação C6 Bank (HTTP ${res.status}).`);
  }

  if (!res.ok && !json.steps) {
    const errMsg =
      typeof json.error === 'string'
        ? json.error
        : typeof json.message === 'string'
          ? json.message
          : `Falha na homologação C6 Bank (HTTP ${res.status}).`;
    throw new Error(errMsg);
  }

  return {
    ok: Boolean(json.ok),
    environment: json.environment === 'production' ? 'production' : 'sandbox',
    certInfo: (json.certInfo as C6CertificateInfo | null) || null,
    steps: (json.steps as C6HomologationTestResult['steps']) || {},
    message:
      typeof json.message === 'string'
        ? json.message
        : typeof json.error === 'string'
          ? json.error
          : json.ok
            ? 'Homologação C6 Bank mTLS validada com sucesso!'
            : 'Teste concluído com alertas.'
  };
}

/**
 * Dispara a captura 1-clique "C6-Rel" para `[startDate, endDate]`, trazendo extrato OFX virtual,
 * PIX, vendas C6 Pay / PayGo EDI e alertas de Chargebacks.
 */
export async function syncC6BankReports(params: {
  tenantId: string;
  startDate: string;
  endDate: string;
  apiKey?: string;
  inlineCredentials?: C6BankCredentialsInput;
}): Promise<C6RelSyncResponse> {
  const cleanTenant = String(params.tenantId || '').trim();
  if (!cleanTenant) {
    throw new Error('Selecione uma empresa válida antes de capturar relatórios C6-Rel.');
  }

  if (params.inlineCredentials) {
    setSessionMemoryC6Credentials(cleanTenant, params.inlineCredentials);
  }
  const memCreds = params.inlineCredentials || getSessionMemoryC6Credentials(cleanTenant);
  const hasFullInline = Boolean(
    memCreds && (memCreds.certPem || memCreds.keyPem || memCreds.clientSecret || memCreds.paygoConfig)
  );

  const baseUrl = resolveC6EngineBaseUrl();
  const headers = await buildC6AuthHeaders(cleanTenant, params.apiKey);

  const res = await fetch(`${baseUrl}/api/v1/cash-reconciliation/c6/sync`, {
    method: 'POST',
    headers: {
      ...headers,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      tenantId: cleanTenant,
      startDate: params.startDate,
      endDate: params.endDate,
      ...(hasFullInline ? { inlineCredentials: memCreds } : {})
    })
  });

  const contentType = String(res.headers.get('content-type') || '').toLowerCase();
  const json = contentType.includes('application/json')
    ? ((await res.json().catch(() => null)) as Record<string, unknown> | null)
    : null;

  if (isRouteNotDeployed404(res.status, json)) {
    throw new Error(C6_NEEDS_DEPLOY_SERVER_MESSAGE);
  }

  if (!res.ok || !json?.ok) {
    const errMsg =
      typeof json?.error === 'string'
        ? json.error
        : typeof json?.message === 'string'
          ? json.message
          : `Falha ao capturar relatórios C6-Rel (HTTP ${res.status}).`;
    throw new Error(errMsg);
  }

  const cached = cachedRedactedConfigByTenant.get(cleanTenant);
  if (cached) {
    cachedRedactedConfigByTenant.set(cleanTenant, {
      ...cached,
      lastSyncAt: String(json.syncedAt || new Date().toISOString())
    });
  }

  return {
    ok: true,
    environment: json.environment === 'production' ? 'production' : 'sandbox',
    syncedAt: String(json.syncedAt || new Date().toISOString()),
    startDate: String(json.startDate || params.startDate),
    endDate: String(json.endDate || params.endDate),
    virtualOfxText: typeof json.virtualOfxText === 'string' ? json.virtualOfxText : '',
    files: Array.isArray(json.files) ? (json.files as ParsedCashFileResult[]) : [],
    chargebacks: Array.isArray(json.chargebacks) ? (json.chargebacks as C6NormalizedChargeback[]) : [],
    stats: {
      statementRows: Number((json.stats as Record<string, unknown> | undefined)?.statementRows || 0),
      pixRows: Number((json.stats as Record<string, unknown> | undefined)?.pixRows || 0),
      c6PayRows: Number((json.stats as Record<string, unknown> | undefined)?.c6PayRows || 0),
      chargebacksCount: Number((json.stats as Record<string, unknown> | undefined)?.chargebacksCount || 0)
    },
    ...(json.moduleStatuses
      ? { moduleStatuses: json.moduleStatuses as Record<string, C6SyncModuleStatus> }
      : {})
  };
}
