import { supabase, masterSupabase } from './supabase';
import type { CashRuleRow, CashSessionRow, ReconciledSummarySnapshot } from './cashReconciliationService';
import type { ParsedCashFileResult } from '../types/cashReconciliation';
import type {
  BankSettlementManualResolution,
  SessionSettlementSnapshot,
  StoredSettlementOfxFile
} from '../types/cashBankSettlement';
import {
  extractCashErrorMessage,
  isMissingCashTableError,
  shouldRetryWithMasterClient
} from '../utils/cashReconciliationServiceHelper.mjs';
import { parseUploadedCashFile } from '../utils/cashFileParsers.mjs';
import {
  BANK_SETTLEMENT_OFX_RULE_PREFIX,
  BANK_SETTLEMENT_RES_RULE_PATTERN,
  applyManualResolutionMutation,
  loadExtraOfxPoolEnvelopeFromStorage,
  loadSettlementResolutionEnvelopeFromStorage,
  mergeSettlementResolutionEnvelopes,
  mergeStoredOfxFiles,
  parseOfxPoolEnvelopeFromRules,
  parseSettlementResolutionEnvelopeFromRules,
  saveExtraOfxFilesToStorage,
  saveSettlementResolutionEnvelopeToStorage,
  selectCanonicalSessionsForRange,
  serializeOfxPoolToRuleChunks,
  serializeSettlementResolutionEnvelope
} from '../utils/cashBankSettlementStorageHelper.mjs';

const HYDRATION_BATCH_SIZE = 15;
const MAX_MEMORY_SNAPSHOT_CACHE = 180;

const hydratedSessionMemoryCache = new Map<
  string,
  { updatedAt: string; parsedFilesSnapshot: ParsedCashFileResult[] }
>();

const localSessionsKey = (tenantId: string) => `cash_recon_sessions_${tenantId}`;

const NON_BANK_FILE_LABELS: Record<string, string> = {
  pdv_vendas: 'Relatório de Vendas do PDV',
  pdv_itens_vendidos: 'Relatório de Itens Vendidos do PDV',
  pdv_cancelamentos: 'Relatório de Cancelamentos do PDV',
  pdv_descontos: 'Relatório de Descontos do PDV',
  rel_conferencia: 'Planilha de Conferência do Caixa',
  fechamento_txt: 'Fechamento de Caixa TXT',
  fechamento_resumo_txt: 'Resumo de Fechamento TXT',
  adquirente_c6pay: 'Relatório da Maquininha C6 Pay',
  adquirente_rede: 'Relatório da Maquininha Rede'
};

function getBrowserStorage(): Storage | null {
  if (typeof window !== 'undefined' && window.localStorage) {
    return window.localStorage;
  }
  if (typeof localStorage !== 'undefined') {
    return localStorage;
  }
  return null;
}

function readLocalSessionsCache(tenantId: string): CashSessionRow[] {
  const cleanTenant = String(tenantId || '').trim();
  if (!cleanTenant) return [];
  try {
    const storage = getBrowserStorage();
    const raw = storage ? storage.getItem(localSessionsKey(cleanTenant)) : null;
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (s): s is CashSessionRow =>
        Boolean(s && typeof s === 'object' && (!s.tenant_id || s.tenant_id === cleanTenant))
    );
  } catch {
    return [];
  }
}

function cacheHydratedSnapshotInMemory(
  tenantId: string,
  sessionId: string,
  updatedAt: string,
  parsedFilesSnapshot: ParsedCashFileResult[]
) {
  const cacheKey = `${tenantId}|${sessionId}`;
  if (hydratedSessionMemoryCache.has(cacheKey)) {
    hydratedSessionMemoryCache.delete(cacheKey);
  } else if (hydratedSessionMemoryCache.size >= MAX_MEMORY_SNAPSHOT_CACHE) {
    const firstKey = hydratedSessionMemoryCache.keys().next().value;
    if (firstKey) hydratedSessionMemoryCache.delete(firstKey);
  }
  hydratedSessionMemoryCache.set(cacheKey, { updatedAt, parsedFilesSnapshot });
}

type DbErrorLike = { code?: string; message?: string; status?: number } | null;

async function runWithTenantClient<T>(
  fn: (
    client: typeof supabase
  ) => PromiseLike<{ data: T | null; error: DbErrorLike }>,
  options: { expectRow?: boolean; fallbackOnEmptyArray?: boolean } = {}
): Promise<{ data: T | null; error: DbErrorLike; usedFallback: boolean }> {
  try {
    const { data: sessionData } = await supabase.auth
      .getSession()
      .catch(() => ({ data: { session: null } }));
    if (!sessionData?.session?.access_token) {
      const directMaster = await fn(masterSupabase);
      return { data: directMaster.data, error: directMaster.error, usedFallback: true };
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
      return { data: first.data, error: first.error, usedFallback: false };
    }

    const second = await fn(masterSupabase);
    return { data: second.data, error: second.error, usedFallback: true };
  } catch (err) {
    return {
      data: null,
      error: { message: extractCashErrorMessage(err, 'Falha de comunicação com o banco de dados.') },
      usedFallback: false
    };
  }
}

function extractSnapshotFilesFromSession(session: Partial<CashSessionRow> | null | undefined): ParsedCashFileResult[] | null {
  if (!session || typeof session !== 'object') return null;
  const summary = session.reconciled_summary as ReconciledSummarySnapshot | undefined;
  if (summary && Array.isArray(summary.parsedFilesSnapshot)) {
    return summary.parsedFilesSnapshot;
  }
  return null;
}

function toSessionSettlementSnapshot(
  session: CashSessionRow,
  parsedFilesSnapshot: ParsedCashFileResult[]
): SessionSettlementSnapshot {
  return {
    sessionId: session.id,
    referenceDate: session.reference_date,
    shiftLabel: session.shift_label || 'Diário',
    ...(session.store_name ? { storeName: session.store_name } : {}),
    ...(session.operator_name ? { operatorName: session.operator_name } : {}),
    status: session.status || 'draft',
    closedAt: session.closed_at ?? null,
    ...(session.updated_at || session.created_at
      ? { updatedAt: session.updated_at || session.created_at }
      : {}),
    parsedFilesSnapshot
  };
}

/**
 * Seleciona as sessões canônicas do período `[startDateIso, endDateIso]` e hidrata `parsedFilesSnapshot`
 * aproveitando memória, cache local e consultas em lotes de 15 IDs no Supabase.
 */
export async function hydrateSessionsForSettlementPeriod(
  tenantId: string,
  sessionsList: CashSessionRow[],
  startDateIso?: string,
  endDateIso?: string
): Promise<SessionSettlementSnapshot[]> {
  const cleanTenantId = String(tenantId || '').trim();
  if (!cleanTenantId) return [];

  const cleanStart = startDateIso && /^\d{4}-\d{2}-\d{2}$/.test(startDateIso.trim()) ? startDateIso.trim() : '';
  const cleanEnd = endDateIso && /^\d{4}-\d{2}-\d{2}$/.test(endDateIso.trim()) ? endDateIso.trim() : '';

  const inMemoryTenantSessions = (Array.isArray(sessionsList) ? sessionsList : []).filter(
    (s) => Boolean(s && s.id && (!s.tenant_id || s.tenant_id === cleanTenantId))
  );

  const localCachedSessions = readLocalSessionsCache(cleanTenantId);
  const localById = new Map<string, CashSessionRow>();
  for (const loc of localCachedSessions) {
    if (loc?.id) localById.set(loc.id, loc);
  }

  const candidateById = new Map<string, CashSessionRow>();
  for (const loc of localCachedSessions) {
    if (loc?.id) candidateById.set(loc.id, loc);
  }
  for (const mem of inMemoryTenantSessions) {
    const prev = candidateById.get(mem.id);
    if (prev && !extractSnapshotFilesFromSession(mem) && extractSnapshotFilesFromSession(prev)) {
      const prevUpdated = String(prev.updated_at || prev.created_at || '');
      const memUpdated = String(mem.updated_at || mem.created_at || '');
      if (!memUpdated || prevUpdated >= memUpdated) {
        candidateById.set(mem.id, { ...mem, reconciled_summary: prev.reconciled_summary });
        continue;
      }
    }
    candidateById.set(mem.id, mem);
  }

  // Se a lista em memória estiver vazia ou limitada às 30 mais recentes enquanto o filtro pede janela maior (ex.: 60 dias / Tudo), busca cabeçalhos leves do período
  const oldestInMemoryDate = inMemoryTenantSessions.reduce((min, s) => {
    const d = String(s.reference_date || '').slice(0, 10);
    if (!d) return min;
    return !min || d < min ? d : min;
  }, '');
  const mayNeedExtendedRangeHeaders =
    inMemoryTenantSessions.length === 0 ||
    (inMemoryTenantSessions.length >= 25 && (!cleanStart || (oldestInMemoryDate && cleanStart < oldestInMemoryDate)));

  if (mayNeedExtendedRangeHeaders) {
    const { data: headerRows, error: headerErr } = await runWithTenantClient<CashSessionRow[]>(
      (client) => {
        let q = client
          .from('cash_reconciliation_sessions')
          .select('id, tenant_id, reference_date, shift_label, store_name, operator_name, status, closed_at, updated_at')
          .eq('tenant_id', cleanTenantId);
        if (cleanStart && cleanEnd) {
          const minD = cleanStart <= cleanEnd ? cleanStart : cleanEnd;
          const maxD = cleanStart <= cleanEnd ? cleanEnd : cleanStart;
          q = q.gte('reference_date', minD).lte('reference_date', maxD);
        } else if (cleanStart) {
          q = q.gte('reference_date', cleanStart);
        } else if (cleanEnd) {
          q = q.lte('reference_date', cleanEnd);
        }
        return q.order('reference_date', { ascending: false }).limit(366) as unknown as PromiseLike<{
          data: CashSessionRow[] | null;
          error: DbErrorLike;
        }>;
      },
      { fallbackOnEmptyArray: true }
    );

    if (!headerErr && Array.isArray(headerRows)) {
      for (const hdr of headerRows) {
        if (!hdr?.id || (hdr.tenant_id && hdr.tenant_id !== cleanTenantId)) continue;
        if (!candidateById.has(hdr.id)) {
          candidateById.set(hdr.id, hdr);
        }
      }
    }
  }

  const canonicalSessions = selectCanonicalSessionsForRange(
    Array.from(candidateById.values()) as unknown as Array<Record<string, unknown>>,
    cleanStart,
    cleanEnd
  ) as unknown as CashSessionRow[];

  if (canonicalSessions.length === 0) {
    return [];
  }

  const resolvedFilesById = new Map<string, ParsedCashFileResult[]>();
  const resolvedRowsById = new Map<string, CashSessionRow>();
  const missingIds: string[] = [];

  for (const sess of canonicalSessions) {
    resolvedRowsById.set(sess.id, sess);
    const sessUpdated = String(sess.updated_at || sess.created_at || '');

    const directSnap = extractSnapshotFilesFromSession(sess);
    if (directSnap) {
      resolvedFilesById.set(sess.id, directSnap);
      cacheHydratedSnapshotInMemory(cleanTenantId, sess.id, sessUpdated, directSnap);
      continue;
    }

    const memCached = hydratedSessionMemoryCache.get(`${cleanTenantId}|${sess.id}`);
    if (memCached && (!sessUpdated || memCached.updatedAt === sessUpdated)) {
      resolvedFilesById.set(sess.id, memCached.parsedFilesSnapshot);
      continue;
    }

    const localRow = localById.get(sess.id);
    const localSnap = extractSnapshotFilesFromSession(localRow);
    const localUpdated = String(localRow?.updated_at || localRow?.created_at || '');
    if (localSnap && (sess.id.startsWith('local_') || !sessUpdated || (localUpdated && localUpdated >= sessUpdated))) {
      resolvedFilesById.set(sess.id, localSnap);
      cacheHydratedSnapshotInMemory(cleanTenantId, sess.id, localUpdated || sessUpdated, localSnap);
      continue;
    }

    if (!sess.id.startsWith('local_')) {
      missingIds.push(sess.id);
    } else {
      resolvedFilesById.set(sess.id, localSnap || []);
    }
  }

  if (missingIds.length > 0) {
    const idChunks: string[][] = [];
    for (let i = 0; i < missingIds.length; i += HYDRATION_BATCH_SIZE) {
      idChunks.push(missingIds.slice(i, i + HYDRATION_BATCH_SIZE));
    }

    await Promise.all(
      idChunks.map(async (chunkIds) => {
        const { data, error } = await runWithTenantClient<CashSessionRow[]>(
          (client) =>
            client
              .from('cash_reconciliation_sessions')
              .select(
                'id, tenant_id, reference_date, shift_label, store_name, operator_name, status, closed_at, updated_at, reconciled_summary'
              )
              .eq('tenant_id', cleanTenantId)
              .in('id', chunkIds) as unknown as PromiseLike<{
              data: CashSessionRow[] | null;
              error: DbErrorLike;
            }>,
          { fallbackOnEmptyArray: true }
        );

        if (error || !Array.isArray(data)) {
          return;
        }

        for (const row of data) {
          if (!row?.id || (row.tenant_id && row.tenant_id !== cleanTenantId)) continue;
          const snap = extractSnapshotFilesFromSession(row) || [];
          resolvedRowsById.set(row.id, { ...resolvedRowsById.get(row.id), ...row });
          resolvedFilesById.set(row.id, snap);
          cacheHydratedSnapshotInMemory(
            cleanTenantId,
            row.id,
            String(row.updated_at || row.created_at || ''),
            snap
          );
        }
      })
    );
  }

  return canonicalSessions.map((sess) => {
    const latestRow = resolvedRowsById.get(sess.id) || sess;
    const files = resolvedFilesById.get(sess.id) || extractSnapshotFilesFromSession(localById.get(sess.id)) || [];
    return toSessionSettlementSnapshot(latestRow, files);
  });
}

async function fetchTenantBankSettlementRules(
  cleanTenantId: string
): Promise<{ rules: CashRuleRow[]; schemaMissing: boolean; failed: boolean }> {
  const { data, error } = await runWithTenantClient<CashRuleRow[]>(
    (client) =>
      client
        .from('cash_reconciliation_rules')
        .select('*')
        .eq('tenant_id', cleanTenantId)
        .eq('rule_type', 'engine_setting')
        .like('pattern', '__BANK_SETTLEMENT_%')
        .order('created_at', { ascending: false }) as unknown as PromiseLike<{
        data: CashRuleRow[] | null;
        error: DbErrorLike;
      }>,
    { fallbackOnEmptyArray: true }
  );

  if (error) {
    return {
      rules: [],
      schemaMissing: isMissingCashTableError(error),
      failed: true
    };
  }

  const safeRules = (Array.isArray(data) ? data : []).filter(
    (r) => Boolean(r && (!r.tenant_id || r.tenant_id === cleanTenantId))
  );
  return { rules: safeRules, schemaMissing: false, failed: false };
}

interface SerializedOfxRuleChunk {
  pattern: string;
  targetValue: string;
  chunkIndex: number;
  totalChunks: number;
}

async function syncOfxPoolChunksToSupabase(
  cleanTenantId: string,
  extraOfxFiles: StoredSettlementOfxFile[],
  updatedAt: string
): Promise<void> {
  const chunks = serializeOfxPoolToRuleChunks(extraOfxFiles, {
    updatedAt
  }) as SerializedOfxRuleChunk[];
  const { data: existingRows, error: listErr } = await runWithTenantClient<CashRuleRow[]>(
    (client) =>
      client
        .from('cash_reconciliation_rules')
        .select('id, tenant_id, pattern, target_value, is_active, created_at, updated_at')
        .eq('tenant_id', cleanTenantId)
        .eq('rule_type', 'engine_setting')
        .like('pattern', `${BANK_SETTLEMENT_OFX_RULE_PREFIX}%`)
        .order('created_at', { ascending: false }) as unknown as PromiseLike<{
        data: CashRuleRow[] | null;
        error: DbErrorLike;
      }>,
    { fallbackOnEmptyArray: true }
  );

  if (listErr) {
    if (!isMissingCashTableError(listErr)) {
      console.warn('[Conciliação Bancária] Pool OFX salvo localmente; falha ao listar chunks remotos:', listErr);
    }
    return;
  }

  const primaryByPattern = new Map<string, CashRuleRow>();
  const duplicateRuleIdsToDelete: string[] = [];

  for (const row of Array.isArray(existingRows) ? existingRows : []) {
    if (!row?.id || (row.tenant_id && row.tenant_id !== cleanTenantId)) continue;
    const pat = String(row.pattern || '').trim();
    if (!pat.startsWith(BANK_SETTLEMENT_OFX_RULE_PREFIX)) continue;
    if (!primaryByPattern.has(pat)) {
      primaryByPattern.set(pat, row);
    } else {
      duplicateRuleIdsToDelete.push(row.id);
    }
  }

  const activePatterns = new Set(chunks.map((c) => c.pattern));

  await Promise.all(
    chunks.map(async (chunk) => {
      const noteText = `Pool Extratos OFX Conciliação Bancária (${chunk.chunkIndex + 1}/${chunk.totalChunks})`;
      const existing = primaryByPattern.get(chunk.pattern);
      if (existing?.id) {
        if (existing.target_value === chunk.targetValue && existing.is_active !== false) {
          return;
        }
        await runWithTenantClient<CashRuleRow>(
          (client) =>
            client
              .from('cash_reconciliation_rules')
              .update({
                target_value: chunk.targetValue,
                is_active: true,
                notes: noteText
              })
              .eq('id', existing.id)
              .eq('tenant_id', cleanTenantId)
              .select('id')
              .maybeSingle() as unknown as PromiseLike<{ data: CashRuleRow | null; error: DbErrorLike }>,
          { expectRow: true }
        );
      } else {
        await runWithTenantClient<CashRuleRow>(
          (client) =>
            client
              .from('cash_reconciliation_rules')
              .insert({
                tenant_id: cleanTenantId,
                rule_type: 'engine_setting',
                pattern: chunk.pattern,
                target_value: chunk.targetValue,
                source_origin: 'user',
                is_active: true,
                notes: noteText
              })
              .select('id')
              .maybeSingle() as unknown as PromiseLike<{ data: CashRuleRow | null; error: DbErrorLike }>,
          { expectRow: true }
        );
      }
    })
  );

  const staleIds = [...duplicateRuleIdsToDelete];
  for (const [pat, row] of primaryByPattern.entries()) {
    if (!activePatterns.has(pat) && row.id) {
      staleIds.push(row.id);
    }
  }

  if (staleIds.length > 0) {
    await runWithTenantClient(
      (client) =>
        client
          .from('cash_reconciliation_rules')
          .delete()
          .eq('tenant_id', cleanTenantId)
          .in('id', staleIds)
          .select('id') as unknown as PromiseLike<{ data: unknown; error: DbErrorLike }>,
      { fallbackOnEmptyArray: true }
    );
  }
}

async function syncResolutionsEnvelopeToSupabase(
  cleanTenantId: string,
  serializedEnvelope: string
): Promise<void> {
  const noteText = 'Resoluções Manuais de Conciliação Bancária & Chargebacks';
  const { data: existing, error: findErr } = await runWithTenantClient<CashRuleRow>(
    (client) =>
      client
        .from('cash_reconciliation_rules')
        .select('id, tenant_id, target_value, is_active')
        .eq('tenant_id', cleanTenantId)
        .eq('rule_type', 'engine_setting')
        .eq('pattern', BANK_SETTLEMENT_RES_RULE_PATTERN)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle() as unknown as PromiseLike<{ data: CashRuleRow | null; error: DbErrorLike }>,
    { expectRow: true }
  );

  if (findErr) {
    if (!isMissingCashTableError(findErr)) {
      console.warn('[Conciliação Bancária] Resolução salva localmente; falha ao sincronizar na nuvem:', findErr);
    }
    return;
  }

  if (existing?.id) {
    if (existing.target_value === serializedEnvelope && existing.is_active !== false) {
      return;
    }
    await runWithTenantClient<CashRuleRow>(
      (client) =>
        client
          .from('cash_reconciliation_rules')
          .update({
            target_value: serializedEnvelope,
            is_active: true,
            notes: noteText
          })
          .eq('id', existing.id)
          .eq('tenant_id', cleanTenantId)
          .select('id')
          .maybeSingle() as unknown as PromiseLike<{ data: CashRuleRow | null; error: DbErrorLike }>,
      { expectRow: true }
    );
    return;
  }

  await runWithTenantClient<CashRuleRow>(
    (client) =>
      client
        .from('cash_reconciliation_rules')
        .insert({
          tenant_id: cleanTenantId,
          rule_type: 'engine_setting',
          pattern: BANK_SETTLEMENT_RES_RULE_PATTERN,
          target_value: serializedEnvelope,
          source_origin: 'user',
          is_active: true,
          notes: noteText
        })
        .select('id')
        .maybeSingle() as unknown as PromiseLike<{ data: CashRuleRow | null; error: DbErrorLike }>,
    { expectRow: true }
  );
}

/**
 * Carrega simultaneamente snapshots das sessões do período, pool de extratos OFX extras
 * e mapa de resoluções manuais (com merge resiliente Supabase + localStorage isolado por tenant).
 */
export async function loadBankSettlementWorkspaceData(
  tenantId: string,
  sessionsList: CashSessionRow[],
  startDateIso?: string,
  endDateIso?: string
): Promise<{
  sessionSnapshots: SessionSettlementSnapshot[];
  extraOfxFiles: StoredSettlementOfxFile[];
  manualSettlementMap: Record<string, BankSettlementManualResolution>;
}> {
  const cleanTenantId = String(tenantId || '').trim();
  if (!cleanTenantId) {
    return {
      sessionSnapshots: [],
      extraOfxFiles: [],
      manualSettlementMap: {}
    };
  }

  const [sessionSnapshots, rulesFetch] = await Promise.all([
    hydrateSessionsForSettlementPeriod(cleanTenantId, sessionsList, startDateIso, endDateIso),
    fetchTenantBankSettlementRules(cleanTenantId)
  ]);

  const storage = getBrowserStorage();
  const ruleRecords = rulesFetch.rules as unknown as Array<Record<string, unknown>>;

  const localOfxEnv = loadExtraOfxPoolEnvelopeFromStorage(storage, cleanTenantId);
  const remoteOfxEnv = parseOfxPoolEnvelopeFromRules(ruleRecords, cleanTenantId);

  let extraOfxFiles: StoredSettlementOfxFile[] = localOfxEnv.files;
  if (remoteOfxEnv.hasRemoteRules) {
    const remoteWins =
      !localOfxEnv.updatedAt ||
      (Boolean(remoteOfxEnv.updatedAt) && remoteOfxEnv.updatedAt >= localOfxEnv.updatedAt);
    if (remoteWins) {
      extraOfxFiles = remoteOfxEnv.files;
      saveExtraOfxFilesToStorage(
        storage,
        cleanTenantId,
        extraOfxFiles,
        remoteOfxEnv.updatedAt || new Date().toISOString()
      );
    }
  }

  const localResEnv = loadSettlementResolutionEnvelopeFromStorage(storage, cleanTenantId);
  const remoteResEnv = parseSettlementResolutionEnvelopeFromRules(ruleRecords, cleanTenantId);
  const mergedResEnv = mergeSettlementResolutionEnvelopes(localResEnv, remoteResEnv);

  if (remoteResEnv.hasRemoteRule || Object.keys(mergedResEnv.resolutions).length > 0 || Object.keys(mergedResEnv.tombstones).length > 0) {
    saveSettlementResolutionEnvelopeToStorage(storage, cleanTenantId, mergedResEnv);
  }

  return {
    sessionSnapshots,
    extraOfxFiles,
    manualSettlementMap: mergedResEnv.resolutions
  };
}

function decodeSmartTextBuffer(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const utf8 = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  if (utf8.includes('\uFFFD')) {
    try {
      return new TextDecoder('windows-1252').decode(bytes);
    } catch {
      return utf8;
    }
  }
  return utf8;
}

async function readBrowserFileForSettlementParser(
  file: File
): Promise<{ textContent?: string; arrayBuffer?: ArrayBuffer }> {
  const lowerName = String(file.name || '').trim().toLowerCase();
  const isOfxTextFile = lowerName.endsWith('.ofx') || lowerName.endsWith('.qfx') || lowerName.endsWith('.txt');

  if (isOfxTextFile) {
    if (typeof file.arrayBuffer === 'function') {
      const buf = await file.arrayBuffer();
      return { textContent: decodeSmartTextBuffer(buf) };
    }
    const textContent = await file.text();
    return { textContent };
  }

  if (typeof file.arrayBuffer === 'function') {
    const arrayBuffer = await file.arrayBuffer();
    return { arrayBuffer };
  }

  const fallbackText = await file.text();
  return { textContent: fallbackText };
}

/**
 * Lê múltiplos arquivos (.ofx, .csv, .xlsx, .xls), valida se são extratos bancários,
 * compacta, deduplica contra o pool existente e persiste no localStorage e Supabase (em chunks de ~120KB).
 */
export async function uploadAndPersistExtraOfxFiles(
  tenantId: string,
  files: FileList | File[],
  existingExtraFiles: StoredSettlementOfxFile[],
  rulesConfig?: Record<string, unknown>
): Promise<{
  addedCount: number;
  duplicateTxSkipped: number;
  extraOfxFiles: StoredSettlementOfxFile[];
  errors: string[];
}> {
  const cleanTenantId = String(tenantId || '').trim();
  const safeExisting = Array.isArray(existingExtraFiles) ? existingExtraFiles : [];

  if (!cleanTenantId) {
    return {
      addedCount: 0,
      duplicateTxSkipped: 0,
      extraOfxFiles: safeExisting,
      errors: ['Selecione uma empresa válida antes de importar extratos bancários OFX.']
    };
  }

  const fileArray = Array.from(files || []);
  if (fileArray.length === 0) {
    return {
      addedCount: 0,
      duplicateTxSkipped: 0,
      extraOfxFiles: safeExisting,
      errors: []
    };
  }

  const validBankFiles: ParsedCashFileResult[] = [];
  const errors: string[] = [];

  for (const file of fileArray) {
    if (!file) continue;
    const fileName = String(file.name || 'extrato').trim();
    try {
      const content = await readBrowserFileForSettlementParser(file);
      const parsed = (await parseUploadedCashFile({
        fileName,
        ...(content.textContent !== undefined ? { textContent: content.textContent } : {}),
        ...(content.arrayBuffer !== undefined ? { arrayBuffer: content.arrayBuffer } : {}),
        ...(rulesConfig ? { rulesConfig } : {})
      })) as ParsedCashFileResult;

      if (parsed.status === 'password_required') {
        errors.push(
          `${fileName}: planilha protegida por senha. Exporte o extrato bancário sem senha ou em formato .OFX / .CSV.`
        );
        continue;
      }

      if (parsed.status !== 'ok') {
        errors.push(
          `${fileName}: ${parsed.errorMessage || 'formato não reconhecido como extrato bancário (.OFX, .CSV ou .XLSX).'}`
        );
        continue;
      }

      if (parsed.fileType !== 'extrato_ofx' && parsed.fileType !== 'extrato_generico') {
        const detectedLabel = NON_BANK_FILE_LABELS[parsed.fileType] || `relatório (${parsed.fileType})`;
        errors.push(
          `${fileName}: identificado como ${detectedLabel}. Aqui envie apenas extratos da conta bancária (.OFX, .CSV ou .XLSX do banco).`
        );
        continue;
      }

      validBankFiles.push(parsed);
    } catch (err) {
      errors.push(`${fileName}: ${extractCashErrorMessage(err, 'falha inesperada ao processar o arquivo.')}`);
    }
  }

  if (validBankFiles.length === 0) {
    return {
      addedCount: 0,
      duplicateTxSkipped: 0,
      extraOfxFiles: safeExisting,
      errors
    };
  }

  const merged = mergeStoredOfxFiles(safeExisting, validBankFiles);

  if (merged.addedCount > 0) {
    const nowIso = new Date().toISOString();
    const storage = getBrowserStorage();
    saveExtraOfxFilesToStorage(storage, cleanTenantId, merged.extraOfxFiles, nowIso);
    await syncOfxPoolChunksToSupabase(cleanTenantId, merged.extraOfxFiles, nowIso);
  }

  return {
    addedCount: merged.addedCount,
    duplicateTxSkipped: merged.duplicateTxSkipped,
    extraOfxFiles: merged.extraOfxFiles,
    errors
  };
}

/**
 * Remove um extrato OFX avulso do pool da empresa e sincroniza a remoção em todos os chunks remotos.
 */
export async function removeExtraOfxFile(
  tenantId: string,
  fileId: string,
  existingExtraFiles: StoredSettlementOfxFile[]
): Promise<StoredSettlementOfxFile[]> {
  const cleanTenantId = String(tenantId || '').trim();
  const safeExisting = Array.isArray(existingExtraFiles) ? existingExtraFiles : [];
  const cleanFileId = String(fileId || '').trim();

  if (!cleanTenantId || !cleanFileId) {
    return [...safeExisting];
  }

  const nextFiles = safeExisting.filter((f) => f && f.id !== cleanFileId);
  const nowIso = new Date().toISOString();
  const storage = getBrowserStorage();

  saveExtraOfxFilesToStorage(storage, cleanTenantId, nextFiles, nowIso);
  await syncOfxPoolChunksToSupabase(cleanTenantId, nextFiles, nowIso);

  return nextFiles;
}

/**
 * Grava ou remove (`resolution === null`) uma resolução manual de liquidação/chargeback/alerta,
 * preservando tombstones para impedir ressurreição por cache antigo em outro dispositivo.
 */
export async function saveBankSettlementManualResolution(
  tenantId: string,
  resolution: BankSettlementManualResolution | null,
  targetKey: string,
  existingMap: Record<string, BankSettlementManualResolution>
): Promise<Record<string, BankSettlementManualResolution>> {
  const cleanTenantId = String(tenantId || '').trim();
  const cleanTargetKey = String(targetKey || resolution?.targetKey || '').trim();
  const safeExisting = existingMap && typeof existingMap === 'object' ? existingMap : {};

  if (!cleanTenantId || !cleanTargetKey) {
    return { ...safeExisting };
  }

  const storage = getBrowserStorage();
  const storedEnv = loadSettlementResolutionEnvelopeFromStorage(storage, cleanTenantId);
  const baseEnv = mergeSettlementResolutionEnvelopes(storedEnv, {
    resolutions: safeExisting,
    tombstones: storedEnv.tombstones,
    updatedAt: storedEnv.updatedAt
  });

  const nowIso = new Date().toISOString();
  const nextEnv = applyManualResolutionMutation(
    baseEnv,
    cleanTargetKey,
    resolution ? { ...resolution, targetKey: cleanTargetKey, updatedAt: nowIso } : null,
    nowIso
  );

  saveSettlementResolutionEnvelopeToStorage(storage, cleanTenantId, nextEnv);
  const serialized = serializeSettlementResolutionEnvelope(nextEnv);
  await syncResolutionsEnvelopeToSupabase(cleanTenantId, serialized);

  return nextEnv.resolutions;
}
