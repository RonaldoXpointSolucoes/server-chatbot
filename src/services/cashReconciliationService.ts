import { supabase, masterSupabase } from './supabase';
import { sendNativeMessage } from './whatsappEngine';
import {
  buildSessionPersistencePayload,
  clearActiveCashDraftFromStorage,
  extractCashErrorMessage,
  hasRemoteUpdatedAtConflict,
  isMissingCashTableError,
  loadActiveCashDraftFromStorage,
  shouldRetryWithMasterClient,
  SESSION_LIST_COLUMNS
} from '../utils/cashReconciliationServiceHelper.mjs';
import {
  FILE_PASSWORD_RULE_PREFIX,
  buildPasswordRulePattern,
  extractSavedPasswordsFromRules,
  formatSavedPasswordLabel,
  loadSavedFilePasswordsFromStorage,
  mergeSavedFilePasswordLists,
  removeSavedFilePasswordFromStorage,
  upsertSavedFilePasswordInStorage
} from '../utils/cashFilePasswordHelper.mjs';
import {
  POS_NICKNAME_RULE_PREFIX,
  buildPosNicknameRulePattern,
  formatPosTerminalDisplay,
  normalizePosTerminalCode,
  removePosNicknameFromStorage,
  upsertPosNicknameInStorage
} from '../utils/cashPosTerminalHelper.mjs';
import {
  COMPANY_ROUTINE_RULE_PATTERN,
  createEmptyRoutineProfile,
  loadRoutineProfileFromStorage,
  mergeRoutineProfiles,
  normalizeRoutineProfile,
  parseRoutineProfileFromRules,
  saveRoutineProfileToStorage
} from '../utils/cashCompanyRoutineHelper.mjs';
import {
  CASH_AGENDA_RULE_PATTERN,
  loadCashAgendaFromStorage,
  mergeCashAgendaLists,
  normalizeCashAgendaItem,
  parseCashAgendaFromRules,
  saveCashAgendaToStorage
} from '../utils/cashPendingAgendaHelper.mjs';
import {
  CASH_WHATSAPP_RULE_PATTERN,
  extractCashWhatsappNumberFromRules,
  normalizeBrazilWhatsappNumber
} from '../utils/cashReportExportHelper.mjs';
import {
  PDV_API_CONFIG_RULE_PATTERN,
  PDV_API_FILE_TYPES,
  formatCnpjMask,
  isValidCnpj,
  isValidCnpjFormat,
  normalizePdvApiConfig,
  parsePdvApiConfigFromRules,
  sanitizeCnpjDigits
} from '../utils/cashPdvApiHelper.mjs';
import { logCashReconciliationEvent, logCashUnexpectedError } from '../utils/cashDevLogger';
import {
  CashAiAnalysis,
  CashAuditInsights,
  CashManualInputs,
  CashMirrorRow,
  CashDrawerSummary,
  CashFinancialMetrics,
  CashPendingAgendaItem,
  CashReconciliationResult,
  CashReportCompleteness,
  CashResolutionAction,
  CompanyCashRoutineProfile,
  ParsedCashFileResult,
  SavedCashFilePassword
} from '../types/cashReconciliation';

export interface ReconciledSummarySnapshot {
  mirrorRows?: CashMirrorRow[];
  cashDrawerSummary?: CashDrawerSummary;
  financialMetrics?: CashFinancialMetrics;
  reportCompleteness?: CashReportCompleteness;
  auditInsights?: CashAuditInsights;
  manualInputs?: CashManualInputs;
  manualResolutions?: CashResolutionAction[];
  parsedFilesSnapshot?: ParsedCashFileResult[];
}

export interface CashSessionRow {
  id: string;
  tenant_id: string;
  reference_date: string;
  shift_label: string;
  store_name?: string | null;
  operator_name?: string | null;
  status: 'draft' | 'balanced' | 'attention' | 'shortage' | 'surplus';
  health_score: number;
  system_total_cents: number;
  real_total_cents: number;
  diff_cents: number;
  cash_drawer_counted_cents?: number | null;
  cash_sangria_cents: number;
  cash_notes?: string | null;
  reconciled_summary: ReconciledSummarySnapshot;
  ai_last_analysis?: CashAiAnalysis | null;
  created_by_email?: string | null;
  closed_at?: string | null;
  created_at?: string;
  updated_at?: string;
}

export interface CashRuleRow {
  id: string;
  tenant_id: string;
  rule_type: 'normalize_admin' | 'ignore_ofx_memo' | 'terminal_affinity' | 'engine_setting';
  pattern: string;
  target_value: string;
  source_origin: 'default' | 'user' | 'ai_suggested';
  is_active: boolean;
  notes?: string | null;
  created_at?: string;
  updated_at?: string;
}

const FOODNEXT_INSTANCE_ID = 'cc4efe36-f391-4b3d-a24c-ddcd8a293cf6';

const localSessionsKey = (tenantId: string) => `cash_recon_sessions_${tenantId}`;
const localRulesKey = (tenantId: string) => `cash_recon_rules_${tenantId}`;
const localWhatsappKey = (tenantId: string) => `cash_recon_whatsapp_${String(tenantId || '').trim()}`;

function getBrowserStorage(): Storage | null {
  if (typeof window !== 'undefined' && window.localStorage) {
    return window.localStorage;
  }
  if (typeof localStorage !== 'undefined') {
    return localStorage;
  }
  return null;
}

function readLocalJson<T>(key: string, fallback: T): T {
  try {
    const storage = getBrowserStorage();
    const raw = storage ? storage.getItem(key) : null;
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function writeLocalJson(key: string, value: unknown) {
  try {
    const storage = getBrowserStorage();
    storage?.setItem(key, JSON.stringify(value));
  } catch (err) {
    console.warn('[Conferência Caixa] Falha ao gravar cache local:', err);
  }
}

async function runWithTenantClient<T>(
  fn: (client: typeof supabase) => PromiseLike<{ data: T | null; error: { code?: string; message?: string; status?: number } | null }>,
  options: { expectRow?: boolean; fallbackOnEmptyArray?: boolean } = {}
): Promise<{ data: T | null; error: { code?: string; message?: string; status?: number } | null; usedFallback: boolean }> {
  // Evita disparo garantido de 401/403 (que polui o DevLogger) quando o app está autenticado sem JWT Supabase Auth
  const { data: sessionData } = await supabase.auth.getSession().catch(() => ({ data: { session: null } }));
  if (!sessionData?.session?.access_token) {
    const directMaster = await fn(masterSupabase);
    return { ...directMaster, usedFallback: true };
  }

  const first = await fn(supabase);
  if (
    !shouldRetryWithMasterClient({
      data: first.data,
      error: first.error,
      expectRow: options.expectRow,
      fallbackOnEmptyArray: options.fallbackOnEmptyArray
    })
  ) {
    return { ...first, usedFallback: false };
  }
  const second = await fn(masterSupabase);
  return { ...second, usedFallback: true };
}

export async function listCashReconciliationSessions(
  tenantId: string,
  limit = 30
): Promise<{ sessions: CashSessionRow[]; schemaMissing: boolean }> {
  if (!tenantId) return { sessions: [], schemaMissing: false };
  const { data, error } = await runWithTenantClient<CashSessionRow[]>(
    (client) =>
      client
        .from('cash_reconciliation_sessions')
        .select(SESSION_LIST_COLUMNS)
        .eq('tenant_id', tenantId)
        .order('reference_date', { ascending: false })
        .order('created_at', { ascending: false })
        .limit(limit),
    { fallbackOnEmptyArray: true }
  );

  if (error) {
    if (isMissingCashTableError(error)) {
      return {
        sessions: readLocalJson<CashSessionRow[]>(localSessionsKey(tenantId), []),
        schemaMissing: true
      };
    }
    throw new Error(extractCashErrorMessage(error, 'Erro ao listar conferências salvas.'));
  }
  return { sessions: data || [], schemaMissing: false };
}

export async function listCashSessionsForBi(
  tenantId: string,
  limit = 60
): Promise<{ sessions: CashSessionRow[]; schemaMissing: boolean }> {
  if (!tenantId) return { sessions: [], schemaMissing: false };
  const biColumns = `${SESSION_LIST_COLUMNS}, reconciled_summary`;
  const { data, error } = await runWithTenantClient<CashSessionRow[]>(
    (client) =>
      client
        .from('cash_reconciliation_sessions')
        .select(biColumns)
        .eq('tenant_id', tenantId)
        .order('reference_date', { ascending: false })
        .order('created_at', { ascending: false })
        .limit(limit),
    { fallbackOnEmptyArray: true }
  );

  if (error) {
    if (isMissingCashTableError(error)) {
      return {
        sessions: readLocalJson<CashSessionRow[]>(localSessionsKey(tenantId), []),
        schemaMissing: true
      };
    }
    throw new Error(extractCashErrorMessage(error, 'Erro ao carregar histórico gerencial de caixas.'));
  }
  return { sessions: data || [], schemaMissing: false };
}

export async function loadCashReconciliationSession(
  tenantId: string,
  sessionId: string
): Promise<CashSessionRow | null> {
  if (!tenantId || !sessionId) return null;
  if (sessionId.startsWith('local_')) {
    const localList = readLocalJson<CashSessionRow[]>(localSessionsKey(tenantId), []);
    return localList.find(s => s.id === sessionId) || null;
  }

  const { data, error } = await runWithTenantClient<CashSessionRow>(
    (client) =>
      client
        .from('cash_reconciliation_sessions')
        .select('*')
        .eq('tenant_id', tenantId)
        .eq('id', sessionId)
        .maybeSingle(),
    { expectRow: true }
  );
  if (error) {
    if (isMissingCashTableError(error)) {
      const localList = readLocalJson<CashSessionRow[]>(localSessionsKey(tenantId), []);
      return localList.find(s => s.id === sessionId) || null;
    }
    throw new Error(extractCashErrorMessage(error, 'Erro ao carregar sessão de conferência.'));
  }
  return data;
}

export async function saveCashReconciliationSession(params: {
  tenantId: string;
  userEmail?: string;
  sessionId?: string | null;
  parsedFiles: ParsedCashFileResult[];
  result: CashReconciliationResult;
  manualInputs: CashManualInputs;
  manualResolutions: CashResolutionAction[];
  aiAnalysis?: CashAiAnalysis | null;
  pdvApiSource?: Record<string, unknown> | null;
  markClosed?: boolean;
  preservedClosedAt?: string | null;
  expectedUpdatedAt?: string | null;
  isAutoSave?: boolean;
  skipFilesSync?: boolean;
  skipItemsSync?: boolean;
}): Promise<{
  sessionId: string;
  schemaMissing: boolean;
  savedAt: string;
  closedAt: string | null;
  conflictDetected?: boolean;
}> {
  const { sessionPayload, filePayloads, itemPayloads } = buildSessionPersistencePayload(params);
  const nowIso = new Date().toISOString();
  const isRemoteUpdate = Boolean(params.sessionId && !params.sessionId.startsWith('local_'));

  // Proteção otimista multi-PC durante auto-save em background: nunca sobrescreve sessão modificada recentemente por outro PC
  if (isRemoteUpdate && params.isAutoSave && params.expectedUpdatedAt && params.sessionId && !params.markClosed) {
    try {
      const checkRes = await runWithTenantClient<{ id: string; updated_at?: string; closed_at?: string | null }>(
        (client) =>
          client
            .from('cash_reconciliation_sessions')
            .select('id, updated_at, closed_at')
            .eq('id', params.sessionId!)
            .eq('tenant_id', params.tenantId)
            .maybeSingle(),
        { expectRow: true }
      );
      if (
        !checkRes.error &&
        checkRes.data?.updated_at &&
        hasRemoteUpdatedAtConflict(params.expectedUpdatedAt, checkRes.data.updated_at)
      ) {
        return {
          sessionId: params.sessionId,
          schemaMissing: false,
          savedAt: checkRes.data.updated_at,
          closedAt: checkRes.data.closed_at || null,
          conflictDetected: true
        };
      }
    } catch {
      // Se checagem falhar por esquema/rede transitória, segue fluxo normal de salvamento
    }
  }

  const writeSession = (client: typeof supabase) => {
    if (isRemoteUpdate && params.sessionId) {
      return client
        .from('cash_reconciliation_sessions')
        .update(sessionPayload)
        .eq('id', params.sessionId)
        .eq('tenant_id', params.tenantId)
        .select('id, updated_at')
        .maybeSingle();
    }
    return client
      .from('cash_reconciliation_sessions')
      .insert(sessionPayload)
      .select('id, updated_at')
      .maybeSingle();
  };

  let res = await runWithTenantClient<{ id: string; updated_at?: string }>(writeSession, { expectRow: true });
  let createdFreshRow = !isRemoteUpdate;

  // Se o sessionId remoto não existir mais no banco (ex.: excluído), re-insere como nova sessão em vez de falhar
  if (isRemoteUpdate && !res.error && !res.data) {
    res = await runWithTenantClient<{ id: string; updated_at?: string }>(
      (client) => client.from('cash_reconciliation_sessions').insert(sessionPayload).select('id, updated_at').maybeSingle(),
      { expectRow: true }
    );
    createdFreshRow = true;
  }

  if (res.error || !res.data) {
    if (isMissingCashTableError(res.error)) {
      const localList = readLocalJson<CashSessionRow[]>(localSessionsKey(params.tenantId), []);
      const localId = params.sessionId || `local_${Date.now()}`;
      const record: CashSessionRow = {
        id: localId,
        ...(sessionPayload as Omit<CashSessionRow, 'id'>),
        created_at: nowIso,
        updated_at: nowIso
      };
      const updated = [record, ...localList.filter(s => s.id !== localId)].slice(0, 15);
      writeLocalJson(localSessionsKey(params.tenantId), updated);
      return { sessionId: localId, schemaMissing: true, savedAt: nowIso, closedAt: sessionPayload.closed_at || null };
    }
    throw new Error(extractCashErrorMessage(res.error, 'Falha ao salvar sessão de conferência.'));
  }

  const savedSessionId = res.data.id;
  const authoritativeSavedAt = res.data.updated_at || nowIso;
  const activeClient = res.usedFallback ? masterSupabase : supabase;
  const updatingExistingRemote = isRemoteUpdate && !createdFreshRow && savedSessionId === params.sessionId;
  const shouldSyncFiles = !updatingExistingRemote || !params.skipFilesSync;
  const shouldSyncItems = !updatingExistingRemote || !params.skipItemsSync;

  if (updatingExistingRemote && shouldSyncItems) {
    const { error: delItemsErr } = await activeClient
      .from('cash_reconciliation_items')
      .delete()
      .eq('session_id', savedSessionId)
      .eq('tenant_id', params.tenantId);
    if (delItemsErr) throw new Error(extractCashErrorMessage(delItemsErr, 'Erro ao limpar itens da sessão.'));
  }

  if (updatingExistingRemote && shouldSyncFiles) {
    const { error: delFilesErr } = await activeClient
      .from('cash_reconciliation_files')
      .delete()
      .eq('session_id', savedSessionId)
      .eq('tenant_id', params.tenantId);
    if (delFilesErr) throw new Error(extractCashErrorMessage(delFilesErr, 'Erro ao limpar arquivos da sessão.'));
  }

  if (shouldSyncFiles && filePayloads.length > 0) {
    const { error: insFilesErr } = await activeClient
      .from('cash_reconciliation_files')
      .insert(filePayloads.map(f => ({ ...f, session_id: savedSessionId })));
    if (insFilesErr) throw new Error(extractCashErrorMessage(insFilesErr, 'Erro ao gravar arquivos da sessão.'));
  }

  if (shouldSyncItems && itemPayloads.length > 0) {
    for (let i = 0; i < itemPayloads.length; i += 200) {
      const chunk = itemPayloads.slice(i, i + 200).map(it => ({ ...it, session_id: savedSessionId }));
      const { error: insItemsErr } = await activeClient.from('cash_reconciliation_items').insert(chunk);
      if (insItemsErr) throw new Error(extractCashErrorMessage(insItemsErr, 'Erro ao gravar itens da conferência.'));
    }
  }

  return { sessionId: savedSessionId, schemaMissing: false, savedAt: authoritativeSavedAt, closedAt: sessionPayload.closed_at || null };
}

export async function deleteCashReconciliationSession(
  tenantId: string,
  sessionId: string
): Promise<{ deletedLocal: boolean; deletedRemote: boolean }> {
  const cleanTenantId = String(tenantId || '').trim();
  const cleanSessionId = String(sessionId || '').trim();
  if (!cleanTenantId || !cleanSessionId) {
    throw new Error('Empresa e sessão são obrigatórias para excluir o fechamento.');
  }

  const removeLocalArtifacts = (): boolean => {
    let removed = false;
    const storage = getBrowserStorage();
    if (storage) {
      const localList = readLocalJson<CashSessionRow[]>(localSessionsKey(cleanTenantId), []);
      const filtered = localList.filter((s) => s && s.id !== cleanSessionId);
      if (filtered.length !== localList.length) {
        writeLocalJson(localSessionsKey(cleanTenantId), filtered);
        removed = true;
      }
      const activeDraft = loadActiveCashDraftFromStorage(storage, cleanTenantId);
      if (activeDraft?.activeSessionId === cleanSessionId) {
        clearActiveCashDraftFromStorage(storage, cleanTenantId);
        removed = true;
      }
    }
    return removed;
  };

  if (cleanSessionId.startsWith('local_')) {
    const deletedLocal = removeLocalArtifacts();
    logCashReconciliationEvent({
      level: 'info',
      message: 'Fechamento local excluído com sucesso.',
      tenantId: cleanTenantId,
      requiresAction: false,
      details: {
        action: 'delete_session',
        sessionId: cleanSessionId,
        deletedLocal,
        deletedRemote: false
      }
    });
    return { deletedLocal, deletedRemote: false };
  }

  const { data, error } = await runWithTenantClient<{ id: string }[]>(
    (client) =>
      client
        .from('cash_reconciliation_sessions')
        .delete()
        .eq('id', cleanSessionId)
        .eq('tenant_id', cleanTenantId)
        .select('id'),
    { fallbackOnEmptyArray: true }
  );

  if (error) {
    if (isMissingCashTableError(error)) {
      const deletedLocal = removeLocalArtifacts();
      logCashReconciliationEvent({
        level: 'warn',
        message: 'Tabela de conferência ausente no banco; fechamento removido apenas do cache local.',
        tenantId: cleanTenantId,
        requiresAction: false,
        details: {
          action: 'delete_session',
          sessionId: cleanSessionId,
          deletedLocal,
          deletedRemote: false,
          schemaMissing: true
        }
      });
      return { deletedLocal, deletedRemote: false };
    }

    logCashUnexpectedError({
      action: 'excluir fechamento de caixa',
      err: error,
      tenantId: cleanTenantId,
      context: { sessionId: cleanSessionId }
    });
    throw new Error(extractCashErrorMessage(error, 'Erro ao excluir fechamento de caixa.'));
  }

  const deletedRemote = Array.isArray(data) && data.length > 0;
  const deletedLocal = removeLocalArtifacts();

  logCashReconciliationEvent({
    level: 'info',
    message: deletedRemote
      ? 'Fechamento de caixa excluído do histórico.'
      : 'Nenhum registro remoto encontrado para exclusão; cache local verificado.',
    tenantId: cleanTenantId,
    requiresAction: false,
    details: {
      action: 'delete_session',
      sessionId: cleanSessionId,
      deletedLocal,
      deletedRemote
    }
  });

  return { deletedLocal, deletedRemote };
}

export async function listCashFormulaRules(
  tenantId: string,
  skipRemote = false
): Promise<{ rules: CashRuleRow[]; schemaMissing: boolean }> {
  if (!tenantId) return { rules: [], schemaMissing: false };
  if (skipRemote) {
    return {
      rules: readLocalJson<CashRuleRow[]>(localRulesKey(tenantId), []),
      schemaMissing: true
    };
  }
  const { data, error } = await runWithTenantClient<CashRuleRow[]>(
    (client) =>
      client
        .from('cash_reconciliation_rules')
        .select('*')
        .eq('tenant_id', tenantId)
        .order('created_at', { ascending: false }),
    { fallbackOnEmptyArray: true }
  );

  if (error) {
    if (isMissingCashTableError(error)) {
      return {
        rules: readLocalJson<CashRuleRow[]>(localRulesKey(tenantId), []),
        schemaMissing: true
      };
    }
    throw new Error(extractCashErrorMessage(error, 'Erro ao listar regras da Fórmula 1.'));
  }
  return { rules: data || [], schemaMissing: false };
}

export async function saveCashFormulaRule(
  tenantId: string,
  rule: {
    rule_type: CashRuleRow['rule_type'];
    pattern: string;
    target_value: string;
    source_origin?: CashRuleRow['source_origin'];
    notes?: string;
  }
): Promise<{ rule: CashRuleRow; schemaMissing: boolean }> {
  const payload = {
    tenant_id: tenantId,
    rule_type: rule.rule_type,
    pattern: rule.pattern.trim(),
    target_value: rule.target_value.trim(),
    source_origin: rule.source_origin || 'user',
    is_active: true,
    notes: rule.notes || ''
  };

  const { data, error } = await runWithTenantClient<CashRuleRow>(
    (client) => client.from('cash_reconciliation_rules').insert(payload).select('*').maybeSingle(),
    { expectRow: true }
  );

  if (error || !data) {
    if (isMissingCashTableError(error)) {
      const localList = readLocalJson<CashRuleRow[]>(localRulesKey(tenantId), []);
      const localRule: CashRuleRow = {
        id: `local_rule_${Date.now()}`,
        ...payload,
        created_at: new Date().toISOString()
      };
      writeLocalJson(localRulesKey(tenantId), [localRule, ...localList]);
      return { rule: localRule, schemaMissing: true };
    }
    throw new Error(extractCashErrorMessage(error, 'Erro ao salvar regra da Fórmula 1.'));
  }
  return { rule: data, schemaMissing: false };
}

export async function toggleCashFormulaRule(tenantId: string, ruleId: string, isActive: boolean): Promise<void> {
  if (ruleId.startsWith('local_rule_')) {
    const localList = readLocalJson<CashRuleRow[]>(localRulesKey(tenantId), []);
    writeLocalJson(
      localRulesKey(tenantId),
      localList.map(r => (r.id === ruleId ? { ...r, is_active: isActive } : r))
    );
    return;
  }

  const { error } = await runWithTenantClient(
    (client) =>
      client
        .from('cash_reconciliation_rules')
        .update({ is_active: isActive })
        .eq('id', ruleId)
        .eq('tenant_id', tenantId)
        .select('id')
        .maybeSingle(),
    { expectRow: true }
  );
  if (error && !isMissingCashTableError(error)) {
    throw new Error(extractCashErrorMessage(error, 'Erro ao atualizar regra.'));
  }
}

export async function deleteCashFormulaRule(tenantId: string, ruleId: string): Promise<void> {
  if (ruleId.startsWith('local_rule_')) {
    const localList = readLocalJson<CashRuleRow[]>(localRulesKey(tenantId), []);
    writeLocalJson(
      localRulesKey(tenantId),
      localList.filter(r => r.id !== ruleId)
    );
    return;
  }

  const { error } = await runWithTenantClient(
    (client) =>
      client
        .from('cash_reconciliation_rules')
        .delete()
        .eq('id', ruleId)
        .eq('tenant_id', tenantId)
        .select('id')
        .maybeSingle(),
    { expectRow: true }
  );
  if (error && !isMissingCashTableError(error)) {
    throw new Error(extractCashErrorMessage(error, 'Erro ao excluir regra.'));
  }
}

async function upsertEngineSettingRule(
  tenantId: string,
  params: {
    pattern: string;
    targetValue: string;
    ruleType?: CashRuleRow['rule_type'];
    notes?: string;
    label?: string;
    throwOnError?: boolean;
  }
): Promise<{ rule: CashRuleRow | null; schemaMissing: boolean }> {
  const cleanTenantId = String(tenantId || '').trim();
  const cleanPattern = String(params.pattern || '').trim();
  const effectiveRuleType: CashRuleRow['rule_type'] = params.ruleType || 'engine_setting';
  if (!cleanTenantId || !cleanPattern || params.targetValue === '') {
    return { rule: null, schemaMissing: false };
  }

  const noteText = params.notes ?? '';
  const actionLabel = params.label || 'configuração';

  try {
    const { data: existing, error: findErr } = await runWithTenantClient<CashRuleRow>(
      (client) =>
        client
          .from('cash_reconciliation_rules')
          .select('*')
          .eq('tenant_id', cleanTenantId)
          .eq('rule_type', effectiveRuleType)
          .eq('pattern', cleanPattern)
          .order('created_at', { ascending: false })
          .limit(1)
          .maybeSingle(),
      { expectRow: true }
    );

    if (findErr) {
      if (isMissingCashTableError(findErr)) {
        return { rule: null, schemaMissing: true };
      }
      throw new Error(extractCashErrorMessage(findErr, `Erro ao consultar ${actionLabel}.`));
    }

    if (existing?.id) {
      if (existing.target_value === params.targetValue && existing.is_active !== false) {
        return { rule: existing, schemaMissing: false };
      }
      const { data: updated, error: updErr } = await runWithTenantClient<CashRuleRow>(
        (client) =>
          client
            .from('cash_reconciliation_rules')
            .update({
              target_value: params.targetValue,
              is_active: true,
              notes: noteText
            })
            .eq('id', existing.id)
            .eq('tenant_id', cleanTenantId)
            .select('*')
            .maybeSingle(),
        { expectRow: true }
      );
      if (updErr || !updated) {
        if (isMissingCashTableError(updErr)) return { rule: null, schemaMissing: true };
        throw new Error(extractCashErrorMessage(updErr, `Erro ao atualizar ${actionLabel}.`));
      }
      return { rule: updated, schemaMissing: false };
    }

    const { data: inserted, error: insErr } = await runWithTenantClient<CashRuleRow>(
      (client) =>
        client
          .from('cash_reconciliation_rules')
          .insert({
            tenant_id: cleanTenantId,
            rule_type: effectiveRuleType,
            pattern: cleanPattern,
            target_value: params.targetValue,
            source_origin: 'user',
            is_active: true,
            notes: noteText
          })
          .select('*')
          .maybeSingle(),
      { expectRow: true }
    );

    if (insErr || !inserted) {
      if (isMissingCashTableError(insErr)) return { rule: null, schemaMissing: true };
      throw new Error(extractCashErrorMessage(insErr, `Erro ao gravar ${actionLabel}.`));
    }

    return { rule: inserted, schemaMissing: false };
  } catch (err) {
    if (params.throwOnError) {
      throw err;
    }
    console.warn(`[Conferência Caixa] ${actionLabel} salva localmente; falha ao sincronizar na nuvem:`, err);
    return { rule: null, schemaMissing: false };
  }
}

export async function saveCashBusinessHoursSettings(
  tenantId: string,
  settings: {
    businessOpenHourSec: number;
    businessCloseHourSec: number;
    midnightRolloverSec: number | null;
  }
): Promise<CashRuleRow[]> {
  const rolloverVal =
    settings.midnightRolloverSec !== null && settings.midnightRolloverSec !== undefined
      ? String(Math.max(0, Math.round(settings.midnightRolloverSec)))
      : '';
  const pairs: Array<{ pattern: string; targetValue: string; label: string }> = [
    {
      pattern: 'businessOpenHourSec',
      targetValue: String(Math.max(0, Math.round(settings.businessOpenHourSec))),
      label: 'horário de abertura do estabelecimento'
    },
    {
      pattern: 'businessCloseHourSec',
      targetValue: String(Math.max(0, Math.round(settings.businessCloseHourSec))),
      label: 'horário de encerramento do estabelecimento'
    }
  ];
  if (rolloverVal !== '') {
    pairs.push({
      pattern: 'midnightRolloverSec',
      targetValue: rolloverVal,
      label: 'limite da madrugada D+1'
    });
  }
  const results = await Promise.all(
    pairs.map((p) =>
      upsertEngineSettingRule(tenantId, {
        pattern: p.pattern,
        targetValue: p.targetValue,
        notes: p.label,
        label: p.label,
        throwOnError: true
      })
    )
  );
  return results.map((r) => r.rule).filter(Boolean) as CashRuleRow[];
}

export function getMergedSavedFilePasswords(tenantId: string, rules: CashRuleRow[] = []): SavedCashFilePassword[] {
  const storage = getBrowserStorage();
  const local = loadSavedFilePasswordsFromStorage(storage, tenantId);
  const remote = extractSavedPasswordsFromRules(rules);
  return mergeSavedFilePasswordLists(local, remote) as SavedCashFilePassword[];
}

export async function upsertCashSavedFilePassword(
  tenantId: string,
  params: { fileName: string; fileType?: string; password: string }
): Promise<{ rule: CashRuleRow | null; schemaMissing: boolean }> {
  if (!tenantId || !params.password) {
    return { rule: null, schemaMissing: false };
  }

  const pattern = buildPasswordRulePattern(params.fileName, params.fileType || '');
  const label = formatSavedPasswordLabel(pattern, params.fileName);
  const storage = getBrowserStorage();

  if (storage) {
    upsertSavedFilePasswordInStorage(storage, tenantId, {
      pattern,
      label,
      fileName: params.fileName,
      fileType: params.fileType || '',
      password: params.password
    });
  }

  return upsertEngineSettingRule(tenantId, {
    pattern,
    targetValue: params.password,
    notes: label,
    label: 'Senha fixa'
  });
}

export async function deleteCashSavedFilePassword(
  tenantId: string,
  patternOrKey: string,
  ruleId?: string
): Promise<void> {
  if (!tenantId || !patternOrKey) return;
  const storage = getBrowserStorage();
  if (storage) {
    removeSavedFilePasswordFromStorage(storage, tenantId, patternOrKey);
  }
  if (ruleId) {
    await deleteCashFormulaRule(tenantId, ruleId);
    return;
  }
  const fullPattern = patternOrKey.startsWith(FILE_PASSWORD_RULE_PREFIX)
    ? patternOrKey
    : `${FILE_PASSWORD_RULE_PREFIX}${patternOrKey}`;
  const { error } = await runWithTenantClient(
    (client) =>
      client
        .from('cash_reconciliation_rules')
        .delete()
        .eq('tenant_id', tenantId)
        .eq('rule_type', 'engine_setting')
        .eq('pattern', fullPattern)
        .select('id'),
    { fallbackOnEmptyArray: true }
  );
  if (error && !isMissingCashTableError(error)) {
    throw new Error(extractCashErrorMessage(error, 'Erro ao remover senha fixa salva.'));
  }
}

export async function upsertCashPosTerminalNickname(
  tenantId: string,
  params: { code: string; nickname: string; acquirer?: string }
): Promise<{ rule: CashRuleRow | null; schemaMissing: boolean; code: string; nickname: string }> {
  const cleanCode = normalizePosTerminalCode(params.code);
  const cleanNickname = String(params.nickname || '').replace(/\s+/g, ' ').trim().slice(0, 60);
  if (!tenantId || !cleanCode || !cleanNickname) {
    return { rule: null, schemaMissing: false, code: cleanCode, nickname: cleanNickname };
  }

  const acquirer = params.acquirer === 'rede' ? 'rede' : 'c6pay';
  const pattern = buildPosNicknameRulePattern(cleanCode);
  const displayNotes = `${acquirer === 'rede' ? 'REDE' : 'C6 PAY'} • ${formatPosTerminalDisplay({
    code: cleanCode,
    nickname: cleanNickname,
    acquirer
  })}`;
  const storage = getBrowserStorage();
  if (storage) {
    upsertPosNicknameInStorage(storage, tenantId, {
      code: cleanCode,
      nickname: cleanNickname,
      acquirer
    });
  }

  const res = await upsertEngineSettingRule(tenantId, {
    ruleType: 'terminal_affinity',
    pattern,
    targetValue: cleanNickname,
    notes: displayNotes,
    label: 'apelido da maquininha (PDC/POS)'
  });

  if (res.rule?.id && storage) {
    upsertPosNicknameInStorage(storage, tenantId, {
      code: cleanCode,
      nickname: cleanNickname,
      acquirer,
      ruleId: res.rule.id,
      updatedAt: res.rule.updated_at || res.rule.created_at
    });
  }

  return { ...res, code: cleanCode, nickname: cleanNickname };
}

export async function deleteCashPosTerminalNickname(
  tenantId: string,
  code: string,
  ruleId?: string
): Promise<void> {
  const cleanCode = normalizePosTerminalCode(code);
  if (!tenantId || !cleanCode) return;
  const storage = getBrowserStorage();
  if (storage) {
    removePosNicknameFromStorage(storage, tenantId, cleanCode);
  }
  if (ruleId) {
    await deleteCashFormulaRule(tenantId, ruleId);
    return;
  }
  const fullPattern = `${POS_NICKNAME_RULE_PREFIX}${cleanCode}`;
  const { error } = await runWithTenantClient(
    (client) =>
      client
        .from('cash_reconciliation_rules')
        .delete()
        .eq('tenant_id', tenantId)
        .eq('rule_type', 'terminal_affinity')
        .eq('pattern', fullPattern)
        .select('id'),
    { fallbackOnEmptyArray: true }
  );
  if (error && !isMissingCashTableError(error)) {
    throw new Error(extractCashErrorMessage(error, 'Erro ao remover apelido da maquininha.'));
  }
}

export function getSavedCashWhatsappNumber(
  tenantId: string,
  rules: CashRuleRow[] = []
): string {
  const cleanTenantId = String(tenantId || '').trim();
  if (!cleanTenantId) return '';

  const tenantRules = Array.isArray(rules)
    ? rules
        .filter(
          (r) =>
            r &&
            (!r.tenant_id || r.tenant_id === cleanTenantId) &&
            r.rule_type === 'engine_setting' &&
            r.is_active !== false &&
            r.pattern === CASH_WHATSAPP_RULE_PATTERN &&
            String(r.target_value || '').trim().length > 0
        )
        .sort((a, b) =>
          String(b.updated_at || b.created_at || '').localeCompare(
            String(a.updated_at || a.created_at || '')
          )
        )
    : [];

  const remoteRaw = extractCashWhatsappNumberFromRules(tenantRules);
  const remoteNorm = remoteRaw ? normalizeBrazilWhatsappNumber(remoteRaw) : null;
  const remotePhone = remoteNorm?.ok ? remoteNorm.digits : '';
  const remoteUpdatedAt = String(tenantRules[0]?.updated_at || tenantRules[0]?.created_at || '');

  let localPhone = '';
  let localUpdatedAt = '';
  const storage = getBrowserStorage();
  if (storage) {
    try {
      const raw = storage.getItem(localWhatsappKey(cleanTenantId));
      if (raw) {
        const trimmed = raw.trim();
        let candidate = trimmed;
        if (trimmed.startsWith('{')) {
          const parsed = JSON.parse(trimmed) as { phone?: unknown; updatedAt?: unknown };
          candidate = String(parsed?.phone || '').trim();
          localUpdatedAt = String(parsed?.updatedAt || '');
        } else {
          candidate = trimmed.replace(/^"|"$/g, '').trim();
        }
        const localNorm = candidate ? normalizeBrazilWhatsappNumber(candidate) : null;
        if (localNorm?.ok) localPhone = localNorm.digits;
      }
    } catch {
      // ignora erro de leitura no storage local
    }
  }

  if (localPhone && remotePhone) {
    if (localUpdatedAt && (!remoteUpdatedAt || localUpdatedAt > remoteUpdatedAt)) {
      return localPhone;
    }
    return remotePhone;
  }
  return remotePhone || localPhone || '';
}

export async function upsertCashWhatsappNumber(
  tenantId: string,
  rawPhone: string
): Promise<{ phone: string; rule: CashRuleRow | null }> {
  const cleanTenantId = String(tenantId || '').trim();
  if (!cleanTenantId) {
    throw new Error('Empresa não identificada para salvar o número de WhatsApp.');
  }

  const normalized = normalizeBrazilWhatsappNumber(rawPhone);
  if (!normalized.ok) {
    throw new Error(normalized.error || 'Número de WhatsApp inválido.');
  }

  const storage = getBrowserStorage();
  if (storage) {
    writeLocalJson(localWhatsappKey(cleanTenantId), {
      phone: normalized.digits,
      updatedAt: new Date().toISOString()
    });
  }

  const { rule } = await upsertEngineSettingRule(cleanTenantId, {
    pattern: CASH_WHATSAPP_RULE_PATTERN,
    targetValue: normalized.digits,
    notes: `WhatsApp Fechamento (${normalized.display})`,
    label: 'Número WhatsApp'
  });

  return {
    phone: normalized.digits,
    rule
  };
}

export function getCompanyCashRoutine(
  tenantId: string,
  rules: CashRuleRow[] = []
): CompanyCashRoutineProfile {
  const cleanTenantId = String(tenantId || '').trim();
  if (!cleanTenantId) {
    return createEmptyRoutineProfile() as CompanyCashRoutineProfile;
  }

  const tenantRules = Array.isArray(rules)
    ? rules.filter((r) => !r?.tenant_id || r.tenant_id === cleanTenantId)
    : [];

  const storage = getBrowserStorage();
  const localProfile = loadRoutineProfileFromStorage(storage, cleanTenantId);
  const remoteProfile = parseRoutineProfileFromRules(tenantRules);
  return mergeRoutineProfiles(localProfile, remoteProfile) as CompanyCashRoutineProfile;
}

export async function saveCompanyCashRoutine(
  tenantId: string,
  profile: CompanyCashRoutineProfile
): Promise<{ rule: CashRuleRow | null }> {
  const cleanTenantId = String(tenantId || '').trim();
  if (!cleanTenantId || !profile) {
    return { rule: null };
  }

  const normalized = normalizeRoutineProfile(profile) as CompanyCashRoutineProfile;
  const toSave: CompanyCashRoutineProfile = {
    ...normalized,
    updatedAt: normalized.updatedAt || new Date().toISOString()
  };

  const storage = getBrowserStorage();
  if (storage) {
    saveRoutineProfileToStorage(storage, cleanTenantId, toSave);
  }

  const { rule } = await upsertEngineSettingRule(cleanTenantId, {
    pattern: COMPANY_ROUTINE_RULE_PATTERN,
    targetValue: JSON.stringify(toSave),
    notes: 'Rotina Financeira Aprendida (Bancos e Relatórios)',
    label: 'Rotina financeira'
  });

  return { rule };
}

export function getCompanyCashAgenda(
  tenantId: string,
  rules: CashRuleRow[] = []
): CashPendingAgendaItem[] {
  const cleanTenantId = String(tenantId || '').trim();
  if (!cleanTenantId) return [];

  const tenantRules = Array.isArray(rules)
    ? rules.filter((r) => !r?.tenant_id || r.tenant_id === cleanTenantId)
    : [];

  const storage = getBrowserStorage();
  const localItems = loadCashAgendaFromStorage(storage, cleanTenantId);
  const remoteItems = parseCashAgendaFromRules(tenantRules, cleanTenantId);
  return mergeCashAgendaLists(localItems, remoteItems) as CashPendingAgendaItem[];
}

export async function saveCompanyCashAgenda(
  tenantId: string,
  items: CashPendingAgendaItem[]
): Promise<{ items: CashPendingAgendaItem[]; rule: CashRuleRow | null }> {
  const cleanTenantId = String(tenantId || '').trim();
  if (!cleanTenantId) {
    return { items: [], rule: null };
  }

  const normalized = (Array.isArray(items) ? items : [])
    .map((it) => normalizeCashAgendaItem({ ...it, tenantId: cleanTenantId }))
    .filter(Boolean) as CashPendingAgendaItem[];

  const storage = getBrowserStorage();
  if (storage) {
    saveCashAgendaToStorage(storage, cleanTenantId, normalized);
  }

  const { rule } = await upsertEngineSettingRule(cleanTenantId, {
    pattern: CASH_AGENDA_RULE_PATTERN,
    targetValue: JSON.stringify(normalized),
    notes: 'Agenda Cross-Dias de Pendências & Notas Fiscais de Caixa',
    label: 'Agenda de pendências'
  });

  return { items: normalized, rule };
}

interface FoodNextInstanceRow {
  id: string;
  tenant_id: string;
  display_name?: string | null;
  status?: string | null;
  api_key?: string | null;
}

function extractWhatsappMessageId(response: unknown): string | undefined {
  if (!response || typeof response !== 'object') return undefined;
  const rec = response as Record<string, unknown>;
  const result = rec.result && typeof rec.result === 'object' ? (rec.result as Record<string, unknown>) : null;
  const directKey = rec.key && typeof rec.key === 'object' ? (rec.key as Record<string, unknown>) : null;
  const resultKey =
    result?.key && typeof result.key === 'object' ? (result.key as Record<string, unknown>) : null;

  const candidate = resultKey?.id ?? directKey?.id ?? rec.messageId ?? result?.messageId;
  return typeof candidate === 'string' && candidate.trim().length > 0 ? candidate.trim() : undefined;
}

export async function sendCashSummaryViaFoodNext(params: {
  tenantId: string;
  recipientPhone: string;
  summaryText: string;
  storeName?: string;
}): Promise<{ messageId?: string; sentTo: string }> {
  const cleanTenantId = String(params.tenantId || '').trim();

  const phoneNorm = normalizeBrazilWhatsappNumber(params.recipientPhone);
  if (!phoneNorm.ok) {
    throw new Error(phoneNorm.error || 'Número de WhatsApp inválido.');
  }

  const cleanSummary = String(params.summaryText || '').trim();
  if (!cleanSummary) {
    throw new Error('O resumo do fechamento está vazio e não pode ser enviado.');
  }

  const { data: byId, error: byIdErr } = await masterSupabase
    .from('whatsapp_instances')
    .select('id, tenant_id, display_name, status, api_key')
    .eq('id', FOODNEXT_INSTANCE_ID)
    .maybeSingle();

  let foodNext: FoodNextInstanceRow | null = byId as FoodNextInstanceRow | null;
  let lookupErr = byIdErr;

  if (!foodNext && !lookupErr) {
    const { data: byNameRows, error: byNameErr } = await masterSupabase
      .from('whatsapp_instances')
      .select('id, tenant_id, display_name, status, api_key')
      .ilike('display_name', '%FoodNext%')
      .limit(1);
    if (byNameErr) {
      lookupErr = byNameErr;
    } else if (Array.isArray(byNameRows) && byNameRows.length > 0) {
      foodNext = byNameRows[0] as FoodNextInstanceRow;
    }
  }

  if (lookupErr) {
    logCashReconciliationEvent({
      level: 'error',
      message: `Falha ao consultar instância FoodNext no Supabase: ${extractCashErrorMessage(lookupErr)}`,
      tenantId: cleanTenantId || null,
      requiresAction: true,
      details: {
        action: 'whatsapp_foodnext_lookup',
        instanceId: FOODNEXT_INSTANCE_ID,
        storeName: params.storeName || null
      }
    });
    throw new Error(`Erro ao localizar caixa WhatsApp FoodNext: ${extractCashErrorMessage(lookupErr)}`);
  }

  if (!foodNext) {
    logCashReconciliationEvent({
      level: 'error',
      message: 'Instância oficial FoodNext não encontrada na tabela whatsapp_instances.',
      tenantId: cleanTenantId || null,
      requiresAction: true,
      details: {
        action: 'whatsapp_foodnext_lookup',
        instanceId: FOODNEXT_INSTANCE_ID,
        storeName: params.storeName || null
      }
    });
    throw new Error('Instância oficial WhatsApp FoodNext não encontrada no cadastro.');
  }

  const isConnected = foodNext.status === 'connected' || foodNext.status === 'connected_local';
  if (!isConnected) {
    logCashReconciliationEvent({
      level: 'warn',
      message: `Caixa FoodNext (${foodNext.display_name || foodNext.id}) desconectada (status: ${foodNext.status || 'desconhecido'}).`,
      tenantId: cleanTenantId || null,
      requiresAction: true,
      details: {
        action: 'whatsapp_foodnext_send',
        instanceId: foodNext.id,
        instanceStatus: foodNext.status || 'unknown',
        sentTo: phoneNorm.digits,
        storeName: params.storeName || null
      }
    });
    throw new Error(
      `A caixa WhatsApp FoodNext está desconectada (status atual: ${foodNext.status || 'desconhecido'}). Reconecte a instância antes de enviar.`
    );
  }

  const apiKey = String(foodNext.api_key || '').trim();
  if (!apiKey) {
    logCashReconciliationEvent({
      level: 'error',
      message: 'Instância FoodNext sem chave de API configurada para envio.',
      tenantId: cleanTenantId || null,
      requiresAction: true,
      details: {
        action: 'whatsapp_foodnext_send',
        instanceId: foodNext.id,
        storeName: params.storeName || null
      }
    });
    throw new Error('A instância WhatsApp FoodNext não possui chave de API configurada.');
  }

  try {
    const response = await sendNativeMessage(
      foodNext.tenant_id,
      foodNext.id,
      phoneNorm.jid,
      cleanSummary,
      apiKey
    );
    const messageId = extractWhatsappMessageId(response);

    logCashReconciliationEvent({
      level: 'success',
      message: `Resumo de fechamento enviado via FoodNext para ${phoneNorm.display}`,
      tenantId: cleanTenantId || null,
      requiresAction: false,
      details: {
        action: 'whatsapp_foodnext_send',
        instanceId: foodNext.id,
        sentTo: phoneNorm.digits,
        displayPhone: phoneNorm.display,
        messageId: messageId || null,
        storeName: params.storeName || null
      }
    });

    return {
      ...(messageId ? { messageId } : {}),
      sentTo: phoneNorm.display
    };
  } catch (err: unknown) {
    logCashUnexpectedError({
      action: 'enviar resumo via WhatsApp FoodNext',
      err,
      tenantId: cleanTenantId || null,
      context: {
        instanceId: foodNext.id,
        sentTo: phoneNorm.digits,
        storeName: params.storeName || null
      }
    });
    throw new Error(extractCashErrorMessage(err, 'Falha ao enviar resumo pelo WhatsApp FoodNext.'));
  }
}

export interface CashPdvApiConfig {
  enabled: boolean;
  key: string;
  createdAt: string;
  lastUsedAt?: string | null;
}

export interface PdvApiIngestSessionRecord {
  sessionId: string;
  cnpj: string;
  referenceDate: string;
  shiftLabel: string;
  status: string;
  closedAt?: string | null;
  healthScore: number;
  systemTotalCents: number;
  realTotalCents: number;
  diffCents: number;
  ingestedViaApi: boolean;
  filesCountFromApi: number;
  lastIngestedAt: string;
  reportCompleteness?: CashReportCompleteness | null;
  files: Array<{
    fileName: string;
    fileType: string;
    rowCount: number;
    parseStatus: string;
    periodStart?: string;
    periodEnd?: string;
  }>;
  parsedFilesSnapshot?: ParsedCashFileResult[];
}

const localPdvApiKey = (tenantId: string) => `cash_recon_pdv_api_${String(tenantId || '').trim()}`;
const DEFAULT_BACKEND_SERVER_URL = 'https://owckk0k8w8soo40w40owc4ss.69.62.92.212.sslip.io';

export async function getCashPdvApiConfig(
  tenantId: string,
  rules?: CashRuleRow[]
): Promise<CashPdvApiConfig> {
  const cleanTenantId = String(tenantId || '').trim();
  if (!cleanTenantId) return normalizePdvApiConfig(null) as CashPdvApiConfig;

  const sourceRules = Array.isArray(rules)
    ? rules
    : ((await listCashFormulaRules(cleanTenantId)).rules || []);
  const tenantRules = sourceRules.filter((r: CashRuleRow) => !r?.tenant_id || r.tenant_id === cleanTenantId);
  const remoteConfig = parsePdvApiConfigFromRules(tenantRules) as CashPdvApiConfig;
  if (remoteConfig.key || remoteConfig.enabled) {
    writeLocalJson(localPdvApiKey(cleanTenantId), remoteConfig);
    return remoteConfig;
  }

  const localCached = readLocalJson<Partial<CashPdvApiConfig> | null>(localPdvApiKey(cleanTenantId), null);
  return normalizePdvApiConfig(localCached) as CashPdvApiConfig;
}

export async function saveCashPdvApiConfig(
  tenantId: string,
  config: CashPdvApiConfig
): Promise<{ config: CashPdvApiConfig; rule: CashRuleRow | null }> {
  const cleanTenantId = String(tenantId || '').trim();
  if (!cleanTenantId) {
    throw new Error('Empresa obrigatória para salvar configuração da API PDV.');
  }

  const normalized = normalizePdvApiConfig({
    ...config,
    createdAt: config.createdAt || new Date().toISOString()
  }) as CashPdvApiConfig;

  const { rule, schemaMissing } = await upsertEngineSettingRule(cleanTenantId, {
    pattern: PDV_API_CONFIG_RULE_PATTERN,
    targetValue: JSON.stringify(normalized),
    notes: 'Credenciais e status da API externa de ingestão do PDV por CNPJ',
    label: 'API PDV',
    throwOnError: true
  });

  if (schemaMissing || !rule) {
    throw new Error('Não foi possível salvar a chave da API PDV no banco de dados (verifique sua sessão e a tabela cash_reconciliation_rules).');
  }

  writeLocalJson(localPdvApiKey(cleanTenantId), normalized);

  return { config: normalized, rule };
}

export async function saveCompanyCnpjInSettings(
  tenantId: string,
  cnpj: string
): Promise<{ cnpj: string; formattedCnpj: string }> {
  const cleanTenantId = String(tenantId || '').trim();
  const cleanDigits = sanitizeCnpjDigits(cnpj);
  if (!cleanTenantId) {
    throw new Error('Empresa inválida para gravar CNPJ.');
  }
  if (!isValidCnpj(cleanDigits)) {
    throw new Error('CNPJ inválido. Informe os 14 dígitos numéricos válidos da loja (dígito verificador módulo 11).');
  }

  let updatedAny = false;
  let lastError: unknown = null;

  for (const tableName of ['companies', 'tenants'] as const) {
    try {
      const { data: existing, error: selErr } = await masterSupabase
        .from(tableName)
        .select('id, settings')
        .eq('id', cleanTenantId)
        .maybeSingle();

      if (selErr) {
        lastError = selErr;
        continue;
      }
      if (!existing) continue;

      const prevSettings =
        existing.settings && typeof existing.settings === 'object'
          ? (existing.settings as Record<string, unknown>)
          : {};
      const nextSettings = {
        ...prevSettings,
        cnpj: cleanDigits
      };

      const { error: updErr } = await masterSupabase
        .from(tableName)
        .update({ settings: nextSettings })
        .eq('id', cleanTenantId);

      if (updErr) {
        lastError = updErr;
      } else {
        updatedAny = true;
      }
    } catch (err) {
      lastError = err;
    }
  }

  if (!updatedAny) {
    throw new Error(
      lastError
        ? extractCashErrorMessage(lastError, 'Não foi possível salvar o CNPJ no cadastro da empresa.')
        : 'Cadastro da empresa não localizado no banco para salvar o CNPJ.'
    );
  }

  return {
    cnpj: cleanDigits,
    formattedCnpj: formatCnpjMask(cleanDigits)
  };
}

export async function fetchCashSessionsByCnpj(params: {
  tenantId: string;
  cnpj: string;
  apiKey?: string;
  date?: string;
  limit?: number;
  includeFiles?: boolean;
}): Promise<{
  source: 'backend_api' | 'supabase_fallback';
  cnpj: string;
  records: PdvApiIngestSessionRecord[];
  warning?: string;
}> {
  const cleanCnpj = sanitizeCnpjDigits(params.cnpj);
  if (!isValidCnpjFormat(cleanCnpj)) {
    throw new Error('CNPJ inválido para consulta (informe os 14 dígitos numéricos).');
  }

  const rawBackend =
    (typeof import.meta !== 'undefined' && import.meta.env?.VITE_WHATSAPP_ENGINE_URL) ||
    DEFAULT_BACKEND_SERVER_URL;
  const cleanHost = String(rawBackend).trim().replace(/\/+$/, '').replace(/\/api$/i, '');
  const limit = Math.min(50, Math.max(1, Number(params.limit || 15)));
  const qs = new URLSearchParams({
    limit: String(limit),
    include_files: params.includeFiles === false ? 'false' : 'true'
  });
  if (params.date && /^\d{4}-\d{2}-\d{2}$/.test(params.date)) {
    qs.set('date', params.date);
  }

  const resolvedApiKey = String(params.apiKey || '').trim();
  const authRes = await supabase.auth.getSession().catch(() => ({ data: { session: null } }));
  const userJwt = String(authRes?.data?.session?.access_token || '').trim();

  let httpResponse: Response | null = null;
  let parsedJson: Record<string, unknown> | null = null;

  try {
    httpResponse = await fetch(`${cleanHost}/api/v1/cash-reconciliation/by-cnpj/${cleanCnpj}?${qs.toString()}`, {
      method: 'GET',
      headers: {
        ...(resolvedApiKey ? { 'x-api-key': resolvedApiKey } : {}),
        ...(userJwt ? { Authorization: `Bearer ${userJwt}` } : {}),
        ...(params.tenantId ? { 'x-tenant-id': params.tenantId } : {})
      }
    });

    const contentType = String(httpResponse.headers.get('content-type') || '').toLowerCase();
    parsedJson = contentType.includes('application/json')
      ? ((await httpResponse.json().catch(() => null)) as Record<string, unknown> | null)
      : null;
  } catch {
    httpResponse = null;
    parsedJson = null;
  }

  if (httpResponse) {
    if (httpResponse.ok && parsedJson?.ok) {
      return {
        source: 'backend_api',
        cnpj: cleanCnpj,
        records: Array.isArray(parsedJson.records)
          ? (parsedJson.records as PdvApiIngestSessionRecord[])
          : []
      };
    }

    const errCode = String(parsedJson?.error_code || '');
    const errMsg = typeof parsedJson?.error === 'string' ? parsedJson.error : '';

    if (httpResponse.status === 401 || httpResponse.status === 403 || httpResponse.status === 400) {
      throw new Error(errMsg || 'Sem permissão ou credenciais inválidas para consultar este CNPJ.');
    }

    if (httpResponse.status === 404 && errCode === 'CNPJ_NOT_FOUND') {
      throw new Error(errMsg || `Nenhuma empresa cadastrada com o CNPJ ${formatCnpjMask(cleanCnpj)}.`);
    }

    // 404 sem error_code estruturado indica servidor ainda sem a rota publicada -> fallback Supabase direto
    if (httpResponse.status !== 404 && errMsg) {
      throw new Error(errMsg);
    }
  }

  // Fallback direto no Supabase usando tenant_id + filtro pdvApiSource.cnpj apenas quando a rota backend ainda estiver offline/em deploy
  const cleanTenantId = String(params.tenantId || '').trim();
  if (!cleanTenantId) {
    return {
      source: 'supabase_fallback',
      cnpj: cleanCnpj,
      records: [],
      warning: 'Endpoint API ainda não publicado neste servidor; faça Deploy Server para ativar a ingestão remota.'
    };
  }

  let query = masterSupabase
    .from('cash_reconciliation_sessions')
    .select('*')
    .eq('tenant_id', cleanTenantId);
  if (params.date && /^\d{4}-\d{2}-\d{2}$/.test(params.date)) {
    query = query.eq('reference_date', params.date);
  }
  const { data: rows, error: dbErr } = await query
    .order('reference_date', { ascending: false })
    .order('created_at', { ascending: false })
    .limit(limit);

  if (dbErr) {
    throw new Error(extractCashErrorMessage(dbErr, 'Erro ao consultar fechamentos pelo CNPJ.'));
  }

  const list = Array.isArray(rows) ? (rows as CashSessionRow[]) : [];
  const cnpjMatched = list.filter((s) => {
    const sum = (s.reconciled_summary || {}) as ReconciledSummarySnapshot & {
      pdvApiSource?: { cnpj?: string };
    };
    return !sum.pdvApiSource?.cnpj || sanitizeCnpjDigits(sum.pdvApiSource.cnpj) === cleanCnpj;
  });

  const records: PdvApiIngestSessionRecord[] = cnpjMatched.map((sess) => {
    const sum = (sess.reconciled_summary || {}) as ReconciledSummarySnapshot & {
      pdvApiSource?: { cnpj?: string; filesCountFromApi?: number; lastIngestedAt?: string };
    };
    const snap = Array.isArray(sum.parsedFilesSnapshot) ? sum.parsedFilesSnapshot : [];
    const pdvMeta = sum.pdvApiSource;
    return {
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
      })),
      ...(params.includeFiles !== false ? { parsedFilesSnapshot: snap } : {})
    };
  });

  return {
    source: 'supabase_fallback',
    cnpj: cleanCnpj,
    records,
    warning: 'Exibindo dados diretamente do Supabase para este CNPJ (endpoint API Node responde ao vivo após Deploy Server).'
  };
}

export interface LivePdvApiTestStep {
  id: 'health' | 'dry_run_ingest' | 'checklist_query';
  label: string;
  ok: boolean;
  httpStatus: number;
  latencyMs: number;
  detail: string;
}

export interface LivePdvApiSelfTestResult {
  allPassed: boolean;
  serverBaseUrl: string;
  cnpj: string;
  testedAt: string;
  needsServerDeploy?: boolean;
  steps: LivePdvApiTestStep[];
}

/**
 * Executa validação ponta a ponta ao vivo na API PDV (Health 24/7, POST /ingest?dry_run=true sem gravar no banco e GET /checklist/:cnpj).
 */
export async function runLivePdvApiSelfTest(params: {
  cnpj: string;
  apiKey: string;
  storeName?: string;
}): Promise<LivePdvApiSelfTestResult> {
  const cleanCnpj = sanitizeCnpjDigits(params.cnpj);
  if (!isValidCnpjFormat(cleanCnpj)) {
    throw new Error('Cadastre os 14 dígitos do CNPJ antes de testar a API ao vivo.');
  }
  const safeKey = String(params.apiKey || '').trim();
  if (!safeKey) {
    throw new Error('Gere ou ative a chave x-api-key desta loja antes de rodar o teste ao vivo.');
  }

  const rawBackend =
    (typeof import.meta !== 'undefined' && import.meta.env?.VITE_WHATSAPP_ENGINE_URL) ||
    DEFAULT_BACKEND_SERVER_URL;
  const serverBaseUrl = String(rawBackend).trim().replace(/\/+$/, '').replace(/\/api$/i, '');
  const baseUrl = `${serverBaseUrl}/api/v1/cash-reconciliation`;
  const steps: LivePdvApiTestStep[] = [];
  let needsServerDeploy = false;

  // 1. Health Check 24/7
  const t1 = Date.now();
  try {
    const res1 = await fetch(`${baseUrl}/health`, { method: 'GET' });
    const j1 = (await res1.json().catch(() => null)) as { ok?: boolean; timestamp?: string } | null;
    const ms1 = Date.now() - t1;
    steps.push({
      id: 'health',
      label: 'Disponibilidade 24/7 (GET /health)',
      ok: Boolean(res1.ok && j1?.ok),
      httpStatus: res1.status,
      latencyMs: ms1,
      detail:
        res1.ok && j1?.ok
          ? `Servidor online e respondendo em ${ms1}ms (${j1.timestamp || 'OK'}).`
          : `Falha ao consultar health check (HTTP ${res1.status}).`
    });
  } catch (err: unknown) {
    steps.push({
      id: 'health',
      label: 'Disponibilidade 24/7 (GET /health)',
      ok: false,
      httpStatus: 0,
      latencyMs: Date.now() - t1,
      detail: extractCashErrorMessage(err, 'Erro de conexão com o servidor Node.')
    });
  }

  // 2. Simulação Segura POST /ingest?dry_run=true (sem alterar caixas reais)
  const t2 = Date.now();
  const sampleTxt = [
    String(params.storeName || 'LOJA TESTE API').toUpperCase(),
    '========================================',
    'MOVIMENTO FECHADO:',
    'INICIO.: 09/12/2026 08:00:00',
    'FIM ...: 09/12/2026 23:00:00',
    'OPERADOR: TESTE_API_PDV',
    '========================================',
    'VENDAS NO GERAL.......: 100,00',
    'SAIDAS NO TOTAL                 VALOR R$',
    'SANGRIA CX. RET                    20,00',
    'SALDO DINHEIRO... R$     80,00'
  ].join('\n');

  try {
    const res2 = await fetch(`${baseUrl}/ingest?dry_run=true`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': safeKey
      },
      body: JSON.stringify({
        cnpj: cleanCnpj,
        dry_run: true,
        operator_name: 'TESTE_API_PDV',
        files: [{ fileName: 'mov_fechamento_caixa.txt', contentText: sampleTxt }]
      })
    });
    const j2 = (await res2.json().catch(() => null)) as {
      ok?: boolean;
      dry_run?: boolean;
      error?: string;
      files?: Array<{ fileName?: string; fileType?: string; status?: string }>;
    } | null;
    const ms2 = Date.now() - t2;

    if (res2.ok && j2?.ok && j2?.dry_run === true) {
      const detected = j2.files?.[0]?.fileType || 'fechamento_txt';
      steps.push({
        id: 'dry_run_ingest',
        label: 'Autenticação + Envio Dry-Run + Parser (POST /ingest?dry_run=true)',
        ok: true,
        httpStatus: res2.status,
        latencyMs: ms2,
        detail: `Chave x-api-key, CNPJ ${formatCnpjMask(cleanCnpj)} e parser ("${detected}") validados em ${ms2}ms sem gravar dados reais.`
      });
    } else if (res2.ok && j2?.ok && !j2?.dry_run) {
      needsServerDeploy = true;
      steps.push({
        id: 'dry_run_ingest',
        label: 'Autenticação + Envio Dry-Run (POST /ingest?dry_run=true)',
        ok: false,
        httpStatus: res2.status,
        latencyMs: ms2,
        detail: 'O servidor aceitou o envio, mas ainda está antes da versão com suporte a dry_run=true (execute Deploy Server).'
      });
    } else {
      steps.push({
        id: 'dry_run_ingest',
        label: 'Autenticação + Envio Dry-Run + Parser (POST /ingest?dry_run=true)',
        ok: false,
        httpStatus: res2.status,
        latencyMs: ms2,
        detail: j2?.error || `Falha no teste de envio (HTTP ${res2.status}).`
      });
    }
  } catch (err: unknown) {
    steps.push({
      id: 'dry_run_ingest',
      label: 'Autenticação + Envio Dry-Run + Parser (POST /ingest?dry_run=true)',
      ok: false,
      httpStatus: 0,
      latencyMs: Date.now() - t2,
      detail: extractCashErrorMessage(err, 'Erro de rede ao testar POST /ingest?dry_run=true.')
    });
  }

  // 3. Confirmação externa GET /checklist/:cnpj usando x-api-key
  const t3 = Date.now();
  try {
    const res3 = await fetch(`${baseUrl}/checklist/${cleanCnpj}`, {
      method: 'GET',
      headers: { 'x-api-key': safeKey }
    });
    const j3 = (await res3.json().catch(() => null)) as {
      ok?: boolean;
      found?: boolean;
      reference_date?: string;
      completed_count?: number;
      expected_count?: number;
      received_files?: Array<unknown>;
      error?: string;
    } | null;
    const ms3 = Date.now() - t3;
    const hasReceivedFilesField = Boolean(j3 && Object.prototype.hasOwnProperty.call(j3, 'received_files'));
    if (res3.ok && j3?.ok && !hasReceivedFilesField && j3?.found) {
      needsServerDeploy = true;
    }
    steps.push({
      id: 'checklist_query',
      label: 'Consulta de Confirmação Externa (GET /checklist/:cnpj)',
      ok: Boolean(res3.ok && j3?.ok),
      httpStatus: res3.status,
      latencyMs: ms3,
      detail:
        res3.ok && j3?.ok
          ? j3.found
            ? `Consulta autorizada em ${ms3}ms (${j3.reference_date || ''}: ${j3.completed_count ?? 0}/${j3.expected_count ?? 10} arquivos${hasReceivedFilesField ? ' + lista de arquivos ativa' : ''}).`
            : `Consulta autorizada em ${ms3}ms (ainda sem fechamentos salvos na loja).`
          : j3?.error || `Falha ao consultar checklist (HTTP ${res3.status}).`
    });
  } catch (err: unknown) {
    steps.push({
      id: 'checklist_query',
      label: 'Consulta de Confirmação Externa (GET /checklist/:cnpj)',
      ok: false,
      httpStatus: 0,
      latencyMs: Date.now() - t3,
      detail: extractCashErrorMessage(err, 'Erro de conexão ao consultar checklist.')
    });
  }

  return {
    allPassed: steps.every((s) => s.ok),
    serverBaseUrl,
    cnpj: cleanCnpj,
    testedAt: new Date().toISOString(),
    needsServerDeploy,
    steps
  };
}
