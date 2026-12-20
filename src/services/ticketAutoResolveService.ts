import { supabase, masterSupabase } from './supabase';
import { getActiveEngineUrl } from './environmentService';
import { useChatStore } from '../store/chatStore';
import {
  getActiveTenantIdFromStorage,
  isPostgrestUpdateConfirmed
} from '../utils/globalAiPersistence.mjs';
import {
  mergeTicketAutoResolveIntoCompanySettings,
  normalizeTicketAutoResolveConfig
} from '../utils/ticketAutoResolveConfig';
import type {
  TicketAutoResolveConfig,
  TicketAutoResolveSweepResponse
} from '../types/ticketAutoResolve';

export interface TenantWhatsAppInboxSummary {
  id: string;
  display_name: string;
  phone_number?: string | null;
  status?: string | null;
  ticket_mode?: boolean | null;
}

export interface LoadedTicketAutoResolveContext {
  tenantId: string;
  companyName: string;
  config: TicketAutoResolveConfig;
  hasExplicitSavedConfig: boolean;
  inboxes: TenantWhatsAppInboxSummary[];
}

export function resolveActiveTenantId(): string | null {
  const fromStore = useChatStore.getState().tenantInfo?.id;
  if (fromStore) return fromStore;
  const fromStorage = getActiveTenantIdFromStorage?.();
  if (fromStorage) return fromStorage;
  if (typeof window !== 'undefined') {
    return (
      localStorage.getItem('current_tenant_id') ||
      sessionStorage.getItem('current_tenant_id') ||
      null
    );
  }
  return null;
}

const tenantApiKeyCache = new Map<string, string>();

function resolveEngineBaseUrl(): string {
  const envUrl = import.meta.env.VITE_WHATSAPP_ENGINE_URL?.trim();
  const activeUrl = getActiveEngineUrl()?.trim();
  return (envUrl || activeUrl || 'http://localhost:9000').replace(/\/+$/, '');
}

async function resolveTenantGlobalApiKey(tenantId: string): Promise<string | null> {
  if (!tenantId) return null;

  const storeTenant = useChatStore.getState().tenantInfo as any;
  if (storeTenant?.id === tenantId && typeof storeTenant?.global_api_key === 'string') {
    const key = storeTenant.global_api_key.trim();
    if (key) {
      tenantApiKeyCache.set(tenantId, key);
      return key;
    }
  }

  const cached = tenantApiKeyCache.get(tenantId);
  if (cached) return cached;

  try {
    const { data: compPrimary } = await supabase
      .from('companies')
      .select('global_api_key')
      .eq('id', tenantId)
      .maybeSingle();
    const primaryKey =
      typeof compPrimary?.global_api_key === 'string' ? compPrimary.global_api_key.trim() : '';
    if (primaryKey) {
      tenantApiKeyCache.set(tenantId, primaryKey);
      return primaryKey;
    }
  } catch {
    // fallback to masterSupabase below
  }

  try {
    const { data: compFallback } = await masterSupabase
      .from('companies')
      .select('global_api_key')
      .eq('id', tenantId)
      .maybeSingle();
    const fallbackKey =
      typeof compFallback?.global_api_key === 'string' ? compFallback.global_api_key.trim() : '';
    if (fallbackKey) {
      tenantApiKeyCache.set(tenantId, fallbackKey);
      return fallbackKey;
    }
  } catch {
    // ignore transient lookup failure
  }

  return null;
}

async function buildEngineAuthHeaders(tenantId: string): Promise<Record<string, string>> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'x-tenant-id': tenantId
  };
  let token: string | null = null;
  try {
    const { data } = await supabase.auth.getSession();
    token = data?.session?.access_token || null;
    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
    }
  } catch {
    // fallback relies on x-api-key + x-tenant-id when Supabase Auth JWT is absent
  }

  if (!token) {
    const tenantApiKey = await resolveTenantGlobalApiKey(tenantId);
    if (tenantApiKey) {
      headers['x-api-key'] = tenantApiKey;
    }
  }

  return headers;
}

export async function loadTicketAutoResolveContext(
  explicitTenantId?: string | null
): Promise<LoadedTicketAutoResolveContext> {
  const tenantId = explicitTenantId || resolveActiveTenantId();
  if (!tenantId) {
    throw new Error('Empresa ativa não identificada. Selecione um workspace e tente novamente.');
  }

  const storeState = useChatStore.getState();

  const [{ data: compPrimary }, { data: instRowsPrimary }] = await Promise.all([
    supabase
      .from('companies')
      .select('id, name, settings, global_api_key')
      .eq('id', tenantId)
      .maybeSingle(),
    supabase
      .from('whatsapp_instances')
      .select('id, display_name, phone_number, status, ticket_mode')
      .eq('tenant_id', tenantId)
      .order('created_at', { ascending: true })
  ]);

  let companyRow: any = compPrimary;
  if (!companyRow) {
    const { data: compFallback } = await masterSupabase
      .from('companies')
      .select('id, name, settings, global_api_key')
      .eq('id', tenantId)
      .maybeSingle();
    companyRow = compFallback;
  }

  if (typeof companyRow?.global_api_key === 'string' && companyRow.global_api_key.trim()) {
    tenantApiKeyCache.set(tenantId, companyRow.global_api_key.trim());
  }

  let inboxRows: any[] | null = instRowsPrimary;
  if (!inboxRows || inboxRows.length === 0) {
    const { data: instFallback } = await masterSupabase
      .from('whatsapp_instances')
      .select('id, display_name, phone_number, status, ticket_mode')
      .eq('tenant_id', tenantId)
      .order('created_at', { ascending: true });
    if (instFallback && instFallback.length > 0) {
      inboxRows = instFallback;
    } else if (Array.isArray(storeState.rawInstances) && storeState.rawInstances.length > 0) {
      inboxRows = storeState.rawInstances.filter(
        (inst: any) => !inst?.tenant_id || inst.tenant_id === tenantId
      );
    }
  }

  const companyName =
    companyRow?.name ||
    (storeState.tenantInfo?.id === tenantId ? storeState.tenantInfo?.name : '') ||
    'Empresa';

  const rawSettings =
    companyRow?.settings && typeof companyRow.settings === 'object'
      ? companyRow.settings
      : storeState.tenantInfo?.id === tenantId &&
          storeState.tenantInfo?.settings &&
          typeof storeState.tenantInfo.settings === 'object'
        ? storeState.tenantInfo.settings
        : {};

  const hasExplicitSavedConfig = Boolean(
    rawSettings &&
      typeof rawSettings === 'object' &&
      rawSettings.ticket_auto_resolve &&
      typeof rawSettings.ticket_auto_resolve === 'object'
  );

  const config = normalizeTicketAutoResolveConfig(rawSettings?.ticket_auto_resolve, {
    name: companyName,
    settings: rawSettings
  });

  const inboxes: TenantWhatsAppInboxSummary[] = (inboxRows || []).map((row: any) => ({
    id: String(row.id),
    display_name: String(row.display_name || row.name || 'Caixa WhatsApp'),
    phone_number: row.phone_number || null,
    status: row.status || null,
    ticket_mode: typeof row.ticket_mode === 'boolean' ? row.ticket_mode : null
  }));

  return {
    tenantId,
    companyName,
    config,
    hasExplicitSavedConfig,
    inboxes
  };
}

export async function reloadTicketAutoResolveBackendCache(tenantId: string): Promise<boolean> {
  if (!tenantId) return false;
  try {
    const baseUrl = resolveEngineBaseUrl();
    const headers = await buildEngineAuthHeaders(tenantId);
    const resp = await fetch(`${baseUrl}/api/v1/tickets/auto-resolve/reload-cache`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ tenantId })
    });
    return resp.ok;
  } catch (err) {
    console.warn('[TicketAutoResolve] Aviso ao sincronizar cache com motor backend:', err);
    return false;
  }
}

export async function saveTicketAutoResolveSettings(params: {
  tenantId: string;
  config: TicketAutoResolveConfig;
  companyName?: string;
}): Promise<{
  savedConfig: TicketAutoResolveConfig;
  cacheReloaded: boolean;
}> {
  const { tenantId, config, companyName } = params;
  if (!tenantId) {
    throw new Error('Tenant ID inválido para salvar configurações.');
  }

  // 1. Busca SEMPRE o `companies.settings` mais recente do banco antes de salvar para nunca sobrescrever chaves concorrentes
  let { data: latestRow } = await supabase
    .from('companies')
    .select('id, name, settings')
    .eq('id', tenantId)
    .maybeSingle();

  if (!latestRow) {
    const { data: fallbackLatest } = await masterSupabase
      .from('companies')
      .select('id, name, settings')
      .eq('id', tenantId)
      .maybeSingle();
    latestRow = fallbackLatest;
  }

  const storeTenant = useChatStore.getState().tenantInfo;
  const baseSettings =
    latestRow?.settings && typeof latestRow.settings === 'object'
      ? latestRow.settings
      : storeTenant?.id === tenantId &&
          storeTenant?.settings &&
          typeof storeTenant.settings === 'object'
        ? storeTenant.settings
        : {};

  const effectiveCompanyName = latestRow?.name || companyName || storeTenant?.name || 'Empresa';
  const mergedSettings = mergeTicketAutoResolveIntoCompanySettings(baseSettings, config, {
    name: effectiveCompanyName,
    settings: baseSettings as Record<string, unknown>
  });

  // 2. Persiste em `companies.settings` com confirmação estrita PostgREST e fallback seguro
  const { data: updatedRow, error: updateErr } = await supabase
    .from('companies')
    .update({ settings: mergedSettings })
    .eq('id', tenantId)
    .select('id, settings')
    .maybeSingle();

  let confirmedSettings: Record<string, any> = mergedSettings;

  if (isPostgrestUpdateConfirmed({ updatedRow, error: updateErr })) {
    confirmedSettings = (updatedRow?.settings as Record<string, any>) || mergedSettings;
  } else {
    const { data: fallbackRow, error: fallbackErr } = await masterSupabase
      .from('companies')
      .update({ settings: mergedSettings })
      .eq('id', tenantId)
      .select('id, settings')
      .maybeSingle();

    if (!isPostgrestUpdateConfirmed({ updatedRow: fallbackRow, error: fallbackErr })) {
      throw (
        fallbackErr ||
        updateErr ||
        new Error('Não foi possível confirmar a gravação de ticket_auto_resolve no Supabase.')
      );
    }
    confirmedSettings = (fallbackRow?.settings as Record<string, any>) || mergedSettings;
  }

  const savedConfig = normalizeTicketAutoResolveConfig(confirmedSettings.ticket_auto_resolve, {
    name: effectiveCompanyName,
    settings: confirmedSettings
  });

  // 3. Atualiza Zustand imediatamente para refletir status badge em tempo real no ChatDashboard
  useChatStore.setState((state) => {
    if (!state.tenantInfo || state.tenantInfo.id !== tenantId) return state;
    return {
      tenantInfo: {
        ...state.tenantInfo,
        settings: confirmedSettings
      }
    };
  });

  // 4. Registra auditoria de operação sem bloquear a UI
  try {
    useChatStore
      .getState()
      .logOperation?.(
        'UPDATE',
        'companies',
        tenantId,
        { ticket_auto_resolve: (baseSettings as any)?.ticket_auto_resolve ?? null },
        { ticket_auto_resolve: savedConfig }
      )
      ?.catch?.(() => {});
  } catch {
    // non-fatal audit log
  }

  // 5. Notifica o motor backend em nuvem para invalidar cache em memória
  const cacheReloaded = await reloadTicketAutoResolveBackendCache(tenantId);

  return {
    savedConfig,
    cacheReloaded
  };
}

export async function runTicketAutoResolveSweep(params: {
  tenantId: string;
  instanceId?: string | null;
  dryRun: boolean;
  lookbackHours?: number;
}): Promise<TicketAutoResolveSweepResponse> {
  const { tenantId, instanceId, dryRun, lookbackHours = 72 } = params;
  if (!tenantId) {
    throw new Error('Empresa ativa não identificada para varredura de tickets.');
  }

  const baseUrl = resolveEngineBaseUrl();
  const headers = await buildEngineAuthHeaders(tenantId);

  const payload: Record<string, unknown> = {
    tenantId,
    dryRun,
    lookbackHours
  };
  if (instanceId && instanceId !== 'all') {
    payload.instanceId = instanceId;
  }

  const resp = await fetch(`${baseUrl}/api/v1/tickets/auto-resolve/sweep-now`, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload)
  });

  const body = await resp.json().catch(() => null);
  if (!resp.ok || !body) {
    const errText =
      body?.error ||
      body?.message ||
      (resp.status === 404
        ? 'Endpoint de varredura ainda não publicado no motor backend em nuvem.'
        : `Falha ao consultar motor de auto-resolução (HTTP ${resp.status}).`);
    throw new Error(errText);
  }

  const normalizedResponse: TicketAutoResolveSweepResponse = {
    ok: Boolean(body.ok ?? true),
    dryRun: Boolean(body.dryRun ?? dryRun),
    scannedCount: Number(body.scannedCount ?? 0),
    eligibleCount: Number(body.eligibleCount ?? (Array.isArray(body.items) ? body.items.length : 0)),
    resolvedCount: Number(body.resolvedCount ?? 0),
    items: Array.isArray(body.items)
      ? body.items.map((item: any) => ({
          conversationId: String(item.conversationId || item.conversation_id || ''),
          contactId: String(item.contactId || item.contact_id || ''),
          contactName: String(item.contactName || item.contact_name || 'Contato'),
          instanceId: item.instanceId || item.instance_id || null,
          rule: String(item.rule || 'inactivity'),
          reasonLabel: String(item.reasonLabel || item.reason_label || 'Inatividade após resposta'),
          idleMinutes: Math.max(0, Math.round(Number(item.idleMinutes ?? item.idle_minutes ?? 0)))
        }))
      : []
  };

  // Reconciliação otimista imediata na store local ao executar limpeza real (dryRun: false)
  if (!dryRun && normalizedResponse.resolvedCount > 0 && normalizedResponse.items.length > 0) {
    const resolvedConvIds = new Set(
      normalizedResponse.items.map((i) => i.conversationId).filter(Boolean)
    );
    const resolvedContactKeys = new Set(
      normalizedResponse.items
        .filter((i) => i.contactId)
        .map((i) => (i.instanceId ? `${i.contactId}_${i.instanceId}` : i.contactId))
    );

    useChatStore.setState((state) => {
      let changed = false;
      const nextContacts = state.contacts.map((c: any) => {
        const cRealId = typeof c.id === 'string' && c.id.includes('_') ? c.id.split('_')[0] : c.id;
        const cKeyWithInst = c.instance_id ? `${cRealId}_${c.instance_id}` : cRealId;
        const hit =
          (c.conv_id && resolvedConvIds.has(c.conv_id)) ||
          resolvedContactKeys.has(c.id) ||
          resolvedContactKeys.has(cKeyWithInst) ||
          (!c.instance_id && resolvedContactKeys.has(cRealId));

        if (!hit || c.conv_status === 'resolved') return c;
        changed = true;
        return {
          ...c,
          conv_status: 'resolved',
          unread: 0,
          lastClientMsgAt: 0,
          assigned_to: null,
          snoozed_until: null,
          snoozed_at: null,
          snoozed_by: null
        };
      });

      return changed ? { contacts: nextContacts } : state;
    });
  }

  return normalizedResponse;
}
