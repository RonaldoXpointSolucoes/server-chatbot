import { supabase, masterSupabase } from '../services/supabase';
import { isPostgrestUpdateConfirmed } from '../utils/globalAiPersistence.mjs';
import {
  buildEngineAuthHeaders,
  resolveEngineBaseUrl
} from '../utils/engineAuthHeaders';
import { reportTelemetryEvent } from './devTelemetryBus';

export interface CompanySettingsPersistResult {
  settings: Record<string, any>;
  previousSettings: Record<string, any>;
  via: 'supabase' | 'engine_api' | 'master_supabase';
}

/**
 * Atomically persists a shallow settings patch into `public.companies.settings`:
 * 1) Always reads the latest `companies.settings` from DB first so concurrent keys
 *    (`ticket_auto_resolve`, `inbox_ai_overrides`, `contactGroups`, etc.) are NEVER overwritten
 *    by stale in-memory Zustand state;
 * 2) Chains `.select('id, settings').maybeSingle()` on `supabase.from('companies').update(...)`
 *    to verify `1` row was actually updated (never trusting silent HTTP 204 0-row RLS drops);
 * 3) Falls back to `PUT ${engineUrl}/api/v1/companies/${tenantId}/settings` (with
 *    `buildEngineAuthHeaders`) AND `masterSupabase`;
 * 4) If all write attempts fail, emits a `SUPABASE_RLS` error immediately to `DevLogger`
 *    and throws so callers NEVER display a fake "Salvo com sucesso" toast.
 */
export async function persistCompanySettingsPatch(
  tenantId: string,
  patchSettings: Record<string, any>,
  fallbackInMemorySettings?: Record<string, any> | null
): Promise<CompanySettingsPersistResult> {
  const cleanTenantId = String(tenantId || '').trim();
  if (!cleanTenantId) {
    throw new Error('ID da empresa (tenantId) não identificado para salvar configurações.');
  }

  // 1. Always fetch latest companies.settings from DB first
  let latestRow: any = null;
  try {
    const { data: primaryRow } = await supabase
      .from('companies')
      .select('id, settings')
      .eq('id', cleanTenantId)
      .maybeSingle();
    latestRow = primaryRow;
  } catch {
    // fallback below
  }

  if (!latestRow) {
    try {
      const { data: masterRow } = await masterSupabase
        .from('companies')
        .select('id, settings')
        .eq('id', cleanTenantId)
        .maybeSingle();
      latestRow = masterRow;
    } catch {
      // use fallbackInMemorySettings if DB select failed
    }
  }

  const previousSettings: Record<string, any> =
    latestRow?.settings && typeof latestRow.settings === 'object'
      ? { ...latestRow.settings }
      : fallbackInMemorySettings && typeof fallbackInMemorySettings === 'object'
        ? { ...fallbackInMemorySettings }
        : {};

  const mergedSettings: Record<string, any> = {
    ...previousSettings,
    ...(patchSettings || {})
  };

  // 2. Primary client PostgREST update with strict 1-row confirmation
  let primaryError: any = null;
  try {
    const { data: updatedRow, error: updateErr } = await supabase
      .from('companies')
      .update({ settings: mergedSettings })
      .eq('id', cleanTenantId)
      .select('id, settings')
      .maybeSingle();

    if (isPostgrestUpdateConfirmed({ updatedRow, error: updateErr })) {
      return {
        settings:
          updatedRow?.settings && typeof updatedRow.settings === 'object'
            ? updatedRow.settings
            : mergedSettings,
        previousSettings,
        via: 'supabase'
      };
    }
    primaryError = updateErr || new Error('PostgREST retornou 0 linhas afetadas (bloqueio silencioso de RLS em companies).');
  } catch (err) {
    primaryError = err;
  }

  // 3a. Fallback #1: Authenticated Backend Endpoint `PUT /api/v1/companies/:id/settings`
  let engineError: any = null;
  try {
    const engineUrl = resolveEngineBaseUrl();
    const headers = await buildEngineAuthHeaders(cleanTenantId, { isProbe: true });
    const resp = await fetch(`${engineUrl}/api/v1/companies/${encodeURIComponent(cleanTenantId)}/settings`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({ settings: patchSettings })
    });
    const body = await resp.json().catch(() => null);
    if (resp.ok && body?.ok && body?.settings && typeof body.settings === 'object') {
      return {
        settings: body.settings,
        previousSettings,
        via: 'engine_api'
      };
    }
    engineError = new Error(body?.error || `PUT /api/v1/companies/:id/settings retornou HTTP ${resp.status}`);
  } catch (err) {
    engineError = err;
  }

  // 3b. Fallback #2: Service-role masterSupabase with strict 1-row confirmation
  let masterError: any = null;
  try {
    const { data: fallbackRow, error: fallbackErr } = await masterSupabase
      .from('companies')
      .update({ settings: mergedSettings })
      .eq('id', cleanTenantId)
      .select('id, settings')
      .maybeSingle();

    if (isPostgrestUpdateConfirmed({ updatedRow: fallbackRow, error: fallbackErr })) {
      return {
        settings:
          fallbackRow?.settings && typeof fallbackRow.settings === 'object'
            ? fallbackRow.settings
            : mergedSettings,
        previousSettings,
        via: 'master_supabase'
      };
    }
    masterError = fallbackErr || new Error('masterSupabase retornou 0 linhas ao atualizar companies.settings.');
  } catch (err) {
    masterError = err;
  }

  // 4. Total failure: report immediately to DevLogger (SUPABASE_RLS) & surface real error
  const finalErr =
    masterError ||
    primaryError ||
    engineError ||
    new Error('Não foi possível confirmar a gravação de configurações em companies.settings.');

  reportTelemetryEvent({
    level: 'error',
    subsystem: 'SUPABASE_RLS',
    code: 'COMPANY_SETTINGS_RLS_ZERO_ROWS',
    source: 'Supabase RLS Guard',
    tenantId: cleanTenantId,
    severity: 'critical',
    requiresAction: true,
    message: `Falha ao persistir companies.settings para o tenant ${cleanTenantId.slice(0, 8)}: ${finalErr?.message || String(finalErr)}`,
    details: {
      tenantId: cleanTenantId,
      patchKeys: Object.keys(patchSettings || {}),
      primaryError: primaryError?.message || String(primaryError || ''),
      engineError: engineError?.message || String(engineError || ''),
      masterError: masterError?.message || String(masterError || '')
    }
  });

  throw finalErr instanceof Error ? finalErr : new Error(String(finalErr));
}

/**
 * Atomically updates top-level columns on `public.companies` (e.g. `evolution_api_instance`)
 * with `.select('id').maybeSingle()` 1-row verification + `masterSupabase` fallback + `SUPABASE_RLS` telemetry.
 */
export async function persistCompanyColumnsUpdate<T extends Record<string, any>>(
  tenantId: string,
  columnsPatch: T
): Promise<{ id: string }> {
  const cleanTenantId = String(tenantId || '').trim();
  if (!cleanTenantId) {
    throw new Error('ID da empresa (tenantId) não identificado para atualizar empresa.');
  }

  let primaryError: any = null;
  try {
    const { data: updatedRow, error: updateErr } = await supabase
      .from('companies')
      .update(columnsPatch)
      .eq('id', cleanTenantId)
      .select('id')
      .maybeSingle();

    if (isPostgrestUpdateConfirmed({ updatedRow, error: updateErr })) {
      return { id: String(updatedRow!.id) };
    }
    primaryError = updateErr || new Error('PostgREST retornou 0 linhas afetadas em companies.');
  } catch (err) {
    primaryError = err;
  }

  let masterError: any = null;
  try {
    const { data: fallbackRow, error: fallbackErr } = await masterSupabase
      .from('companies')
      .update(columnsPatch)
      .eq('id', cleanTenantId)
      .select('id')
      .maybeSingle();

    if (isPostgrestUpdateConfirmed({ updatedRow: fallbackRow, error: fallbackErr })) {
      return { id: String(fallbackRow!.id) };
    }
    masterError = fallbackErr || new Error('masterSupabase retornou 0 linhas afetadas em companies.');
  } catch (err) {
    masterError = err;
  }

  const finalErr =
    masterError ||
    primaryError ||
    new Error('Não foi possível confirmar a atualização da empresa no banco de dados.');

  reportTelemetryEvent({
    level: 'error',
    subsystem: 'SUPABASE_RLS',
    code: 'COMPANY_COLUMNS_RLS_ZERO_ROWS',
    source: 'Supabase RLS Guard',
    tenantId: cleanTenantId,
    severity: 'critical',
    requiresAction: true,
    message: `Falha ao atualizar colunas (${Object.keys(columnsPatch).join(', ')}) em companies: ${finalErr?.message || String(finalErr)}`,
    details: {
      tenantId: cleanTenantId,
      columns: Object.keys(columnsPatch),
      primaryError: primaryError?.message || String(primaryError || ''),
      masterError: masterError?.message || String(masterError || '')
    }
  });

  throw finalErr instanceof Error ? finalErr : new Error(String(finalErr));
}
