import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { useOutletContext } from 'react-router-dom';
import {
  Scale,
  PanelLeftClose,
  PanelLeftOpen,
  Save,
  CheckCheck,
  Copy,
  Database,
  History,
  FileCheck2,
  ArrowLeft,
  Loader2,
  Cloud,
  AlertCircle,
  RefreshCw,
  Calendar,
  ChevronDown,
  Zap,
  Microscope,
  CheckCircle2
} from 'lucide-react';
import { useChatStore } from '../store/chatStore';
import { parseUploadedCashFile } from '../utils/cashFileParsers.mjs';
import {
  logCashFileParseResult,
  logCashReconciliationEvent,
  logCashUnexpectedError
} from '../utils/cashDevLogger';
import {
  extractOfxRulePattern,
  mergeCompanyFormulaRules,
  normalizeAsciiUpper
} from '../utils/cashFormulaRules.mjs';
import { runCashReconciliation } from '../utils/cashReconciliationEngine.mjs';
import { assessCashReportCompleteness } from '../utils/cashReportCompleteness.mjs';
import { buildCashReconciliationMigrationSql } from '../utils/cashReconciliationSchema.mjs';
import {
  bootstrapRoutineFromSessions,
  learnRoutineFromParsedFiles,
  mergeRoutineProfiles,
  setRoutineReconciliationScope,
  toggleRoutineBankExpected,
  toggleRoutineReportExpected
} from '../utils/cashCompanyRoutineHelper.mjs';
import {
  buildCashPdfReportHtml,
  buildCashWhatsappSummaryMessage
} from '../utils/cashReportExportHelper.mjs';
import {
  buildCashFileDedupKey,
  buildDefaultManualInputsPatch,
  composeCashNotesWithForcedTag,
  computeHistoricalHealthStats,
  extractCashErrorMessage,
  loadActiveCashDraftFromStorage,
  saveActiveCashDraftToStorage,
  clearActiveCashDraftFromStorage,
  savePendingClosedPatchToStorage,
  loadPendingClosedPatchFromStorage,
  clearPendingClosedPatchFromStorage,
  buildCashDraftSyncSignature,
  shouldPreferLocalDraftOverSession,
  resolveSessionRecoveryCandidate,
  hasCloudSessionNewerVersion,
  reprocessParsedFilesForRecalculation,
  formatDateBr,
  formatDateHeaderBadge,
  parseForcedCashMetaFromSession,
  stripForcedCashMarkerTag
} from '../utils/cashReconciliationServiceHelper.mjs';
import { geminiService } from '../services/geminiService';
import {
  CashRuleRow,
  CashSessionRow,
  listCashReconciliationSessions,
  listCashSessionsForBi,
  loadCashReconciliationSession,
  saveCashReconciliationSession,
  deleteCashReconciliationSession,
  listCashFormulaRules,
  saveCashFormulaRule,
  saveCashBusinessHoursSettings,
  toggleCashFormulaRule,
  deleteCashFormulaRule,
  getMergedSavedFilePasswords,
  upsertCashSavedFilePassword,
  deleteCashSavedFilePassword,
  getSavedCashWhatsappNumber,
  upsertCashWhatsappNumber,
  getCompanyCashRoutine,
  saveCompanyCashRoutine,
  getCompanyCashAgenda,
  saveCompanyCashAgenda,
  sendCashSummaryViaFoodNext,
  CashPdvApiConfig,
  PdvApiIngestSessionRecord,
  fetchCashSessionsByCnpj,
  upsertCashPosTerminalNickname,
  deleteCashPosTerminalNickname
} from '../services/cashReconciliationService';
import {
  extractCompanyCnpj,
  formatCnpjMask,
  mergePdvApiParsedFiles,
  parsePdvApiConfigFromRules
} from '../utils/cashPdvApiHelper.mjs';
import {
  buildAgendaSettlementManualResolution,
  buildSettlementAdjustmentFromReceipt,
  evaluateAgendaNotifications,
  findCrossDayAgendaSuggestions,
  findExistingWaitingAgendaItem,
  getTodayLocalIsoDate,
  settleCashAgendaItem
} from '../utils/cashPendingAgendaHelper.mjs';
import { CrossDayAgendaSuggestion } from '../components/cash-reconciliation/CrossDayAgendaSuggestionCard';
import {
  extractSavedPasswordsFromRules,
  loadSavedFilePasswordsFromStorage,
  mergeSavedFilePasswordLists
} from '../utils/cashFilePasswordHelper.mjs';
import {
  collectDetectedPosTerminals,
  extractPosNicknamesFromRules,
  loadPosNicknamesFromStorage,
  mergePosNicknameMaps,
  toPosNicknameLookupMap,
  type DetectedPosTerminalSummary,
  type PosTerminalNicknameEntry
} from '../utils/cashPosTerminalHelper.mjs';
import {
  filterIncomingCashFilesAgainstExisting,
  sanitizeDuplicateUploadedCashFiles
} from '../utils/cashFileUploadGuardHelper.mjs';
import {
  resolveRawReportInspectionTarget,
  type RawReportHighlightTarget
} from '../utils/cashItemProvenanceHelper.mjs';
import { CashRawReportViewerModal } from '../components/cash-reconciliation/CashRawReportViewerModal';
import { CashPosNicknameModal } from '../components/cash-reconciliation/CashPosNicknameModal';
import { CashUploadDropzone, UploadedCashFileItem } from '../components/cash-reconciliation/CashUploadDropzone';
import { CashHeaderActionsMenu } from '../components/cash-reconciliation/CashHeaderActionsMenu';
import { CashPasswordPromptModal } from '../components/cash-reconciliation/CashPasswordPromptModal';
import { CashHealthDashboard } from '../components/cash-reconciliation/CashHealthDashboard';
import { CashGeneralDiffModal, GeneralDiffTabKey } from '../components/cash-reconciliation/CashGeneralDiffModal';
import { CashHealthRoadmapModal } from '../components/cash-reconciliation/CashHealthRoadmapModal';
import { CashReconciliationWorkbench, type CashWorkbenchTabKey } from '../components/cash-reconciliation/CashReconciliationWorkbench';
import type { OwnerIntelSectionKey } from '../components/cash-reconciliation/CashOwnerIntelligencePanel';
import { CashSummaryUrgencyPanel } from '../components/cash-reconciliation/CashSummaryUrgencyPanel';
import { CashTrainingModal } from '../components/cash-reconciliation/CashTrainingModal';
import { CashTrainingLessonSpec } from '../components/cash-reconciliation/CashTrainingStage';
import { getTrainingCatalogOverview } from '../utils/cashTrainingCatalog.mjs';
import {
  computeTrainingCompletionStats,
  loadCashTrainingProgress,
  mergeTrainingProgressBadge
} from '../utils/cashTrainingProgressHelper.mjs';
import {
  loadCashWorkspaceDisplayMode,
  saveCashWorkspaceDisplayMode,
  shouldUseCompactUploadBar
} from '../utils/cashWorkspaceModeHelper.mjs';
import { CashDashboardOverview } from '../components/cash-reconciliation/CashDashboardOverview';
import { CashWhatsappSendModal } from '../components/cash-reconciliation/CashWhatsappSendModal';
import { CashDeleteConfirmModal } from '../components/cash-reconciliation/CashDeleteConfirmModal';
import { CashPdvApiModal } from '../components/cash-reconciliation/CashPdvApiModal';
import { CashC6RelModal, CashC6RelModalTab } from '../components/cash-reconciliation/CashC6RelModal';
import {
  C6BankRedactedConfig,
  C6RelSyncResponse,
  fetchC6BankConfig,
  isC6ReadyForOneClickSync,
  syncC6BankReports
} from '../services/cashC6BankService';
import {
  convertC6SyncPayloadToUploadedItems,
  mergeC6UploadedItemsIntoSessionFiles,
  resolveC6RelSyncDateWindow
} from '../utils/cashC6IntegrationHelper.mjs';
import { CashPendingAgendaBanner } from '../components/cash-reconciliation/CashPendingAgendaBanner';
import { CashAgendaInitialDraft, CashPendingAgendaModal } from '../components/cash-reconciliation/CashPendingAgendaModal';
import { CashBankSettlementView } from '../components/cash-reconciliation/CashBankSettlementView';
import { CashErpManagementView } from '../components/cash-reconciliation/CashErpManagementView';
import {
  CashAiAnalysis,
  CashManualInputs,
  CashPendingAgendaItem,
  CashReconciliationItem,
  CashReconciliationResult,
  CashReconciliationScope,
  CashReportCompleteness,
  CashResolutionAction,
  CompanyCashRoutineProfile,
  ParsedCashFileResult,
  SavedCashFilePassword,
  formatCents
} from '../types/cashReconciliation';

type CashViewMode = 'dashboard' | 'workspace' | 'settlements' | 'erp';
type CashWorkspaceDisplayMode = 'summary' | 'detailed';

interface WhatsappModalState {
  targetLabel: string;
  summaryText: string;
  storeName: string;
  sessionId: string | null;
  allowEditNumber: boolean;
  saveOnly?: boolean;
}

interface ResolvedExportPayload {
  session: CashSessionRow | null;
  result: CashReconciliationResult | null;
  parsedFiles?: ParsedCashFileResult[];
  storeName: string;
  manualInputs: CashManualInputs;
  referenceDate: string;
  operatorName: string;
  shiftLabel: string;
}

function notifyToast(message: string, type: 'success' | 'info' | 'warning' | 'error' = 'info') {
  window.dispatchEvent(new CustomEvent('toast', { detail: { message, type, duration: 4000 } }));
}

function formatCreatedTimeHm(rawTimestamp?: string | null): string {
  if (!rawTimestamp) return '';
  const str = String(rawTimestamp).trim();
  if (!str) return '';
  const parsed = new Date(str);
  if (!Number.isNaN(parsed.getTime())) {
    return `${String(parsed.getHours()).padStart(2, '0')}:${String(parsed.getMinutes()).padStart(2, '0')}`;
  }
  const match = str.match(/T(\d{2}:\d{2})/);
  return match ? match[1] : '';
}

export default function CashReconciliationPage() {
  const outlet = (useOutletContext() as { showMainSidebar?: boolean; setShowMainSidebar?: (v: boolean) => void }) || {};
  const setMainSidebarRef = useRef(outlet.setShowMainSidebar);
  setMainSidebarRef.current = outlet.setShowMainSidebar;

  // Ao entrar na Conferência de Caixa, recolhe o menu lateral para liberar 100% da área de conciliação
  useEffect(() => {
    setMainSidebarRef.current?.(false);
  }, []);

  const storeTenantId = useChatStore((s) => s.tenantInfo?.id);
  const storeTenantName = useChatStore((s) => s.tenantInfo?.name);
  const storeTenantSettings = useChatStore((s) => s.tenantInfo?.settings);
  const currentUserEmail =
    typeof window !== 'undefined'
      ? sessionStorage.getItem('current_user_email') || localStorage.getItem('current_user_email') || ''
      : '';
  const tenantId = storeTenantId || localStorage.getItem('current_tenant_id') || sessionStorage.getItem('current_tenant_id') || '';

  const [viewMode, setViewMode] = useState<CashViewMode>('dashboard');
  const [workspaceDisplayMode, setWorkspaceDisplayMode] = useState<CashWorkspaceDisplayMode>(() =>
    loadCashWorkspaceDisplayMode(typeof window !== 'undefined' ? window.localStorage : undefined) as CashWorkspaceDisplayMode
  );
  const [requestedWorkbenchTab, setRequestedWorkbenchTab] = useState<{
    tab: CashWorkbenchTabKey;
    nonce: number;
  } | null>(null);
  const [requestedOwnerSection, setRequestedOwnerSection] = useState<{
    section: OwnerIntelSectionKey;
    nonce: number;
  } | null>(null);
  const [requestedSectorPeriod, setRequestedSectorPeriod] = useState<{
    sector: 'ALL' | 'MESA' | 'DELIVERY' | 'BALCAO';
    period: 'ALL' | 'CAFE' | 'ALMOCO' | 'JANTAR' | 'OUTROS';
    nonce: number;
  } | null>(null);
  const [biSessions, setBiSessions] = useState<CashSessionRow[]>([]);
  const [isLoadingBiSessions, setIsLoadingBiSessions] = useState(false);
  const [biSessionsError, setBiSessionsError] = useState<string | null>(null);
  const biSessionsLoadedRef = useRef(false);
  const [trainingOpen, setTrainingOpen] = useState(false);
  const [pdvApiModalOpen, setPdvApiModalOpen] = useState(false);
  const [isPullingFromPdv, setIsPullingFromPdv] = useState(false);
  const [c6Config, setC6Config] = useState<C6BankRedactedConfig | null>(null);
  const [isSyncingC6, setIsSyncingC6] = useState(false);
  const [c6ModalState, setC6ModalState] = useState<{
    isOpen: boolean;
    initialTab: CashC6RelModalTab;
  }>({ isOpen: false, initialTab: 'credentials' });
  const [customCompanyCnpj, setCustomCompanyCnpj] = useState<string>('');
  const [pdvApiSourceMeta, setPdvApiSourceMeta] = useState<Record<string, unknown> | null>(null);
  const pdvApiSourceMetaRef = useRef<Record<string, unknown> | null>(null);
  pdvApiSourceMetaRef.current = pdvApiSourceMeta;
  const [trainingProgressBadge, setTrainingProgressBadge] = useState<{ completed: number; total: number }>(() => {
    const overview = getTrainingCatalogOverview();
    const initial = loadCashTrainingProgress(
      typeof window !== 'undefined' ? window.localStorage : undefined,
      tenantId,
      currentUserEmail
    );
    const stats = computeTrainingCompletionStats(overview.lessons, initial.completedLessonIds);
    return {
      completed: stats.completedCount,
      total: stats.totalCount
    };
  });
  const [hydratedTenantId, setHydratedTenantId] = useState<string>('');

  const [files, setFiles] = useState<UploadedCashFileItem[]>([]);
  const [isProcessingFiles, setIsProcessingFiles] = useState(false);
  const [passwordModalFileId, setPasswordModalFileId] = useState<string | null>(null);

  const [sessions, setSessions] = useState<CashSessionRow[]>([]);
  const sessionsRef = useRef<CashSessionRow[]>(sessions);
  sessionsRef.current = sessions;
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [rules, setRules] = useState<CashRuleRow[]>([]);
  const pdvApiConfig = useMemo(
    () => parsePdvApiConfigFromRules(rules) as CashPdvApiConfig,
    [rules]
  );
  const companyCnpj = useMemo(
    () => customCompanyCnpj || extractCompanyCnpj(storeTenantSettings) || '',
    [customCompanyCnpj, storeTenantSettings]
  );
  useEffect(() => {
    setCustomCompanyCnpj('');
    setC6Config(null);
  }, [tenantId]);

  useEffect(() => {
    if (!tenantId) return;
    let cancelled = false;
    void fetchC6BankConfig({ tenantId, apiKey: pdvApiConfig.key }).then((res) => {
      if (!cancelled) {
        setC6Config(res.config);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [tenantId, pdvApiConfig.key]);

  const c6ReadyForOneClick = useMemo(
    () => isC6ReadyForOneClickSync(c6Config, tenantId),
    [c6Config, tenantId]
  );
  const [localSavedPasswords, setLocalSavedPasswords] = useState<SavedCashFilePassword[]>([]);
  const [localPosNicknames, setLocalPosNicknames] = useState<Record<string, PosTerminalNicknameEntry>>({});
  const [rawReportInspection, setRawReportInspection] = useState<{
    fileId: string;
    highlightTarget: RawReportHighlightTarget | null;
  } | null>(null);
  const [posNicknameModalState, setPosNicknameModalState] = useState<{
    isOpen: boolean;
    code?: string;
    acquirer?: 'c6pay' | 'rede';
  }>({ isOpen: false });
  const [localRoutineOverride, setLocalRoutineOverride] = useState<CompanyCashRoutineProfile | null>(null);
  const [openChecklistNonce, setOpenChecklistNonce] = useState<number>(0);
  const dropzoneContainerRef = useRef<HTMLDivElement>(null);
  const [localSavedWhatsapp, setLocalSavedWhatsapp] = useState<string>('');
  const [schemaMissing, setSchemaMissing] = useState(false);

  const [manualInputs, setManualInputs] = useState<CashManualInputs>({});
  const [manualResolutions, setManualResolutions] = useState<CashResolutionAction[]>([]);

  const [aiAnalysis, setAiAnalysis] = useState<CashAiAnalysis | null>(null);
  const [isAnalyzingAi, setIsAnalyzingAi] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [isRecalculating, setIsRecalculating] = useState(false);
  const [recalculationNonce, setRecalculationNonce] = useState(0);
  const [busySessionId, setBusySessionId] = useState<string | null>(null);
  const [isSendingWhatsapp, setIsSendingWhatsapp] = useState(false);
  const [isExportingPdf, setIsExportingPdf] = useState(false);
  const isActionLocked = Boolean(busySessionId) || isExportingPdf || isSendingWhatsapp;
  const [whatsappModalState, setWhatsappModalState] = useState<WhatsappModalState | null>(null);
  const [deleteTargetSession, setDeleteTargetSession] = useState<CashSessionRow | null>(null);
  const [isDeletingSession, setIsDeletingSession] = useState(false);
  const [selectedMirrorKey, setSelectedMirrorKey] = useState<string | null>(null);
  const [generalDiffTab, setGeneralDiffTab] = useState<GeneralDiffTabKey | null>(null);
  const [healthRoadmapOpen, setHealthRoadmapOpen] = useState(false);
  const [localAgendaOverride, setLocalAgendaOverride] = useState<CashPendingAgendaItem[] | null>(null);
  const [agendaModalState, setAgendaModalState] = useState<{
    isOpen: boolean;
    draft?: CashAgendaInitialDraft | null;
    focusItemId?: string | null;
    quickSettle?: boolean;
    preferredBankIds?: string[];
  }>({ isOpen: false });
  const [rejectedCrossDaySugIds, setRejectedCrossDaySugIds] = useState<string[]>([]);
  const remindedAgendaTenantRef = useRef<string>('');
  const [workbenchResetKey, setWorkbenchResetKey] = useState(0);
  const [autoSaveState, setAutoSaveState] = useState<{
    status: 'idle' | 'pending' | 'saving' | 'saved' | 'local_only' | 'error';
    lastSavedAt?: string | null;
    errorMessage?: string;
  }>({ status: 'idle', lastSavedAt: null });

  const activeTenantRef = useRef<string>('');
  activeTenantRef.current = tenantId;
  const viewModeRef = useRef<CashViewMode>(viewMode);
  viewModeRef.current = viewMode;
  const isProcessingFilesRef = useRef<boolean>(false);
  isProcessingFilesRef.current = isProcessingFiles;
  const filesRef = useRef<UploadedCashFileItem[]>([]);
  filesRef.current = files;
  const activeSessionIdRef = useRef<string | null>(null);
  activeSessionIdRef.current = activeSessionId;
  const manualInputsRef = useRef<CashManualInputs>({});
  manualInputsRef.current = manualInputs;
  const manualResolutionsRef = useRef<CashResolutionAction[]>([]);
  manualResolutionsRef.current = manualResolutions;
  const aiAnalysisRef = useRef<CashAiAnalysis | null>(null);
  aiAnalysisRef.current = aiAnalysis;
  const currentUserEmailRef = useRef<string>('');
  currentUserEmailRef.current = currentUserEmail || '';
  const rulesRef = useRef<CashRuleRow[]>([]);
  rulesRef.current = rules;
  const closedSessionIdsRef = useRef<Set<string>>(new Set());
  const pdfCleanupRef = useRef<(() => void) | null>(null);
  const lastSyncedCloudSigRef = useRef<{
    sessionId: string | null;
    filesSig: string;
    resolutionsSig: string;
    stateSig: string;
  }>({ sessionId: null, filesSig: '', resolutionsSig: '', stateSig: '' });
  const autoSaveTimerRef = useRef<number | null>(null);
  const autoSaveInFlightRef = useRef<boolean>(false);
  const autoSaveQueuedRef = useRef<boolean>(false);
  const autoSaveDirtyRef = useRef<boolean>(false);
  const baseCloudUpdatedAtRef = useRef<string | null>(null);
  const localDraftEditedAtRef = useRef<string | null>(null);
  const lastCloudFreshnessCheckRef = useRef<number>(0);
  const applyLoadedSessionRef = useRef<((session: CashSessionRow) => void) | null>(null);
  const workbenchContainerRef = useRef<HTMLDivElement | null>(null);

  const posNicknamesMap = useMemo<Record<string, PosTerminalNicknameEntry>>(
    () =>
      mergePosNicknameMaps(
        extractPosNicknamesFromRules(rules).map,
        localPosNicknames
      ) as Record<string, PosTerminalNicknameEntry>,
    [rules, localPosNicknames]
  );
  const posNicknamesLookup = useMemo<Record<string, string>>(
    () => toPosNicknameLookupMap(posNicknamesMap) as Record<string, string>,
    [posNicknamesMap]
  );
  const rulesConfig = useMemo(() => {
    const base = mergeCompanyFormulaRules(rules);
    return {
      ...base,
      terminalNicknames: {
        ...(base.terminalNicknames || {}),
        ...posNicknamesLookup
      }
    };
  }, [rules, posNicknamesLookup]);
  const savedFilePasswords = useMemo(
    () => mergeSavedFilePasswordLists(localSavedPasswords, extractSavedPasswordsFromRules(rules)) as SavedCashFilePassword[],
    [localSavedPasswords, rules]
  );

  const routineProfile = useMemo<CompanyCashRoutineProfile>(() => {
    const baseProfile = getCompanyCashRoutine(tenantId, rules);
    if (!localRoutineOverride) return baseProfile;
    return mergeRoutineProfiles(localRoutineOverride, baseProfile) as CompanyCashRoutineProfile;
  }, [tenantId, rules, localRoutineOverride]);

  const savedWhatsappPhone = useMemo(
    () => localSavedWhatsapp || getSavedCashWhatsappNumber(tenantId, rules),
    [tenantId, rules, localSavedWhatsapp]
  );

  const agendaItems = useMemo<CashPendingAgendaItem[]>(() => {
    if (localAgendaOverride !== null) return localAgendaOverride;
    return getCompanyCashAgenda(tenantId, rules);
  }, [localAgendaOverride, tenantId, rules]);

  const agendaSummary = useMemo(() => evaluateAgendaNotifications(agendaItems), [agendaItems]);

  useEffect(() => {
    if (!tenantId || hydratedTenantId !== tenantId) return;
    if (remindedAgendaTenantRef.current === tenantId) return;
    const dueCount = agendaSummary.overdueCount + agendaSummary.dueTodayCount;
    if (dueCount > 0) {
      remindedAgendaTenantRef.current = tenantId;
      notifyToast(
        `🔔 Agenda Financeira: ${dueCount} pendência(s) vencida(s) ou para hoje (${formatCents(
          agendaSummary.totalOverdueOrTodayCents
        )}) aguardando resolução!`,
        'warning'
      );
    }
  }, [tenantId, hydratedTenantId, agendaSummary.overdueCount, agendaSummary.dueTodayCount, agendaSummary.totalOverdueOrTodayCents]);

  const validParsedFiles = useMemo<ParsedCashFileResult[]>(
    () =>
      files.flatMap((f) =>
        f?.parsed && f.parsed.status === 'ok'
          ? [{ ...f.parsed, sourceFileId: f.id }]
          : []
      ),
    [files]
  );

  const detectedPosTerminals = useMemo<DetectedPosTerminalSummary[]>(
    () => collectDetectedPosTerminals(validParsedFiles, posNicknamesMap) as DetectedPosTerminalSummary[],
    [validParsedFiles, posNicknamesMap]
  );

  const reconciliationResult = useMemo<CashReconciliationResult | null>(() => {
    if (validParsedFiles.length === 0) return null;
    void recalculationNonce;
    return runCashReconciliation({
      parsedFiles: validParsedFiles,
      rulesConfig,
      manualInputs,
      manualResolutions,
      companyRoutineProfile: routineProfile,
      previousSessions: sessions
    }) as CashReconciliationResult;
  }, [validParsedFiles, rulesConfig, manualInputs, manualResolutions, routineProfile, recalculationNonce, sessions]);

  const handleSaveOutflowNote = useCallback((noteKey: string, note: string) => {
    if (!noteKey) return;
    setManualInputs((prev) => {
      const nextNotes = { ...(prev.outflowNotesByKey || {}) };
      if (note && note.trim()) {
        nextNotes[noteKey] = note.trim();
      } else {
        delete nextNotes[noteKey];
      }
      return { ...prev, outflowNotesByKey: nextNotes };
    });
  }, []);

  const crossDayAgendaSuggestions = useMemo<CrossDayAgendaSuggestion[]>(() => {
    if (!reconciliationResult) return [];
    return findCrossDayAgendaSuggestions({
      extraInBank: reconciliationResult.extraInBank || [],
      matchedPairs: reconciliationResult.matchedPairs || [],
      missingInBank: reconciliationResult.missingInBank || [],
      agendaItems,
      currentReferenceDate: reconciliationResult.referenceDate || '',
      rejectedIds: rejectedCrossDaySugIds
    }) as CrossDayAgendaSuggestion[];
  }, [reconciliationResult, agendaItems, rejectedCrossDaySugIds]);

  const historicalStats = useMemo(() => computeHistoricalHealthStats(sessions), [sessions]);

  const sessionDateCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const s of sessions) {
      counts.set(s.reference_date, (counts.get(s.reference_date) || 0) + 1);
    }
    return counts;
  }, [sessions]);

  const activeSessionRow = useMemo(
    () => (activeSessionId ? sessions.find((s) => s.id === activeSessionId) || null : null),
    [sessions, activeSessionId]
  );

  const isActiveSessionClosed = useMemo(
    () =>
      Boolean(
        activeSessionId &&
          (closedSessionIdsRef.current.has(activeSessionId) ||
            sessions.some((s) => s.id === activeSessionId && Boolean(s.closed_at)))
      ),
    [activeSessionId, sessions]
  );

  const reconciliationResultRef = useRef<CashReconciliationResult | null>(null);
  reconciliationResultRef.current = reconciliationResult;
  const isActiveSessionClosedRef = useRef<boolean>(false);
  isActiveSessionClosedRef.current = isActiveSessionClosed;
  const activeSessionClosedAtRef = useRef<string | null>(null);
  activeSessionClosedAtRef.current = activeSessionRow?.closed_at || null;

  const activeDraftDate = useMemo(
    () =>
      reconciliationResult?.referenceDate ||
      files.find((f) => f.parsed?.periodStart)?.parsed?.periodStart ||
      '',
    [reconciliationResult?.referenceDate, files]
  );

  const reportCompleteness = useMemo<CashReportCompleteness | null>(() => {
    if (reconciliationResult?.reportCompleteness) {
      return reconciliationResult.reportCompleteness;
    }
    if (files.length > 0) {
      return assessCashReportCompleteness(files, routineProfile) as CashReportCompleteness;
    }
    return null;
  }, [reconciliationResult?.reportCompleteness, files, routineProfile]);

  const isCompactUploadBar = useMemo(() => {
    const pendingActionCount = files.filter(
      (f) => f.parsed?.status === 'password_required' || f.parsed?.status === 'error'
    ).length;
    const wrongDayWarningsCount = (reconciliationResult?.periodDiagnostics?.validationWarnings || []).filter(
      (w) => w.code === 'wrong_day_real_file' || w.code === 'wrong_day_system_file'
    ).length;
    const quarantinedCount = reconciliationResult?.periodDiagnostics?.quarantinedSystemFiles?.length || 0;
    const duplicateCount = reconciliationResult?.periodDiagnostics?.duplicateFiles?.length || 0;
    return shouldUseCompactUploadBar({
      displayMode: workspaceDisplayMode,
      filesCount: files.length,
      isChecklistComplete: Boolean(reportCompleteness?.isComplete),
      pendingActionCount,
      wrongDayAlertCount: Math.max(wrongDayWarningsCount, quarantinedCount),
      duplicateAlertCount: duplicateCount
    });
  }, [workspaceDisplayMode, files, reportCompleteness?.isComplete, reconciliationResult]);

  const handleChangeWorkspaceDisplayMode = useCallback((nextMode: CashWorkspaceDisplayMode) => {
    const normalized = saveCashWorkspaceDisplayMode(
      typeof window !== 'undefined' ? window.localStorage : undefined,
      nextMode
    ) as CashWorkspaceDisplayMode;
    setWorkspaceDisplayMode(normalized);
  }, []);

  const openDetailedAt = useCallback(
    (tab: CashWorkbenchTabKey = 'espelho', mirrorKey?: string | null) => {
      if (mirrorKey !== undefined) {
        setSelectedMirrorKey(mirrorKey);
      }
      setRequestedWorkbenchTab((prev) => ({ tab, nonce: (prev?.nonce || 0) + 1 }));
      handleChangeWorkspaceDisplayMode('detailed');
      if (typeof window !== 'undefined' && !mirrorKey) {
        window.requestAnimationFrame(() => {
          workbenchContainerRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        });
      }
    },
    [handleChangeWorkspaceDisplayMode]
  );

  const handleTrainingProgressChange = useCallback((completed: number, total: number) => {
    setTrainingProgressBadge((prev) => mergeTrainingProgressBadge(prev, completed, total));
  }, []);

  const handleInspectItemInRawReport = useCallback((item: CashReconciliationItem) => {
    const target = resolveRawReportInspectionTarget(
      filesRef.current as unknown as Array<Record<string, unknown>>,
      item as unknown as Record<string, unknown>,
      reconciliationResultRef.current?.referenceDate || ''
    );
    if (target?.fileId) {
      setRawReportInspection({
        fileId: target.fileId,
        highlightTarget: target
      });
      return;
    }
    const fallbackFile = filesRef.current.find((f) => f?.parsed?.status === 'ok');
    if (fallbackFile) {
      setRawReportInspection({
        fileId: fallbackFile.id,
        highlightTarget: target || null
      });
      notifyToast('Arquivo exato não foi encontrado pelo ID; abrindo relatório carregado mais próximo.', 'info');
      return;
    }
    notifyToast('Nenhum relatório importado disponível para inspecionar este item.', 'warning');
  }, []);

  const handleOpenPosNicknameModal = useCallback((code?: string, acquirerRaw?: string) => {
    const normalizedAcq: 'c6pay' | 'rede' = String(acquirerRaw || '').toLowerCase().includes('rede')
      ? 'rede'
      : 'c6pay';
    setPosNicknameModalState({
      isOpen: true,
      code: code || '',
      acquirer: normalizedAcq
    });
  }, []);

  const handleSavePosNickname = useCallback(
    async ({ code, nickname, acquirer }: { code: string; nickname: string; acquirer: 'c6pay' | 'rede' }) => {
      const reqTenantId = activeTenantRef.current;
      if (!reqTenantId) return;
      const saved = await upsertCashPosTerminalNickname(reqTenantId, { code, nickname, acquirer });
      if (activeTenantRef.current !== reqTenantId) return;
      if (typeof window !== 'undefined') {
        setLocalPosNicknames(
          loadPosNicknamesFromStorage(window.localStorage, reqTenantId) as Record<string, PosTerminalNicknameEntry>
        );
      } else {
        setLocalPosNicknames((prev) => ({
          ...prev,
          [saved.code]: {
            code: saved.code,
            nickname: saved.nickname,
            acquirer,
            pattern: `pos_nickname:${saved.code}`,
            ruleId: saved.rule?.id
          }
        }));
      }
      if (saved.rule) {
        const savedRule = saved.rule;
        setRules((prev) => {
          const idx = prev.findIndex((r) => r.id === savedRule.id || r.pattern === savedRule.pattern);
          if (idx >= 0) {
            const next = [...prev];
            next[idx] = savedRule;
            return next;
          }
          return [savedRule, ...prev];
        });
      }
      notifyToast(`Maquininha PDC ${saved.code} identificada como "${saved.nickname}"!`, 'success');
    },
    []
  );

  const handleDeletePosNickname = useCallback(async (code: string, ruleId?: string) => {
    const reqTenantId = activeTenantRef.current;
    if (!reqTenantId) return;
    await deleteCashPosTerminalNickname(reqTenantId, code, ruleId);
    if (activeTenantRef.current !== reqTenantId) return;
    if (typeof window !== 'undefined') {
      setLocalPosNicknames(
        loadPosNicknamesFromStorage(window.localStorage, reqTenantId) as Record<string, PosTerminalNicknameEntry>
      );
    } else {
      setLocalPosNicknames((prev) => {
        const next = { ...prev };
        delete next[code];
        return next;
      });
    }
    setRules((prev) =>
      prev.filter((r) => {
        if (ruleId && r.id === ruleId) return false;
        if (r.rule_type === 'terminal_affinity' && (r.pattern === code || r.pattern === `pos_nickname:${code}`)) {
          return false;
        }
        return true;
      })
    );
    notifyToast(`Apelido da maquininha ${code} removido.`, 'info');
  }, []);

  const handleNavigateFromTraining = useCallback(
    (target: CashTrainingLessonSpec['navigateTarget']) => {
      setTrainingOpen(false);
      setGeneralDiffTab(null);
      setHealthRoadmapOpen(false);
      setSelectedMirrorKey(target.mirrorKey ?? null);

      if (target.area === 'dashboard') {
        setViewMode('dashboard');
        return;
      }
      if (target.area === 'agenda') {
        setAgendaModalState({ isOpen: true });
        return;
      }
      if (target.requiresLoadedSession && !reconciliationResultRef.current) {
        setViewMode('workspace');
        notifyToast(
          'Suba os arquivos do dia ou escolha um fechamento em "Trocar Caixa" para praticar esta área na tela real.',
          'info'
        );
        return;
      }
      setViewMode('workspace');
      if (target.displayMode) {
        handleChangeWorkspaceDisplayMode(target.displayMode);
      }
      if (target.tab) {
        openDetailedAt(target.tab, target.mirrorKey ?? null);
      }
      if (target.actionModal === 'checklist') {
        if (filesRef.current.length > 0) {
          setOpenChecklistNonce((n) => n + 1);
        } else {
          notifyToast(
            'Área de importação pronta! Suba ao menos 1 arquivo para abrir o Checklist 100% ou configure os relatórios na barra do dropzone.',
            'info'
          );
        }
        window.setTimeout(() => {
          dropzoneContainerRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }, 60);
      } else if (target.actionModal === 'roadmap') {
        setHealthRoadmapOpen(true);
      }
    },
    [handleChangeWorkspaceDisplayMode, openDetailedAt]
  );

  useEffect(() => {
    const overview = getTrainingCatalogOverview();
    const saved = loadCashTrainingProgress(
      typeof window !== 'undefined' ? window.localStorage : undefined,
      tenantId,
      currentUserEmail
    );
    const stats = computeTrainingCompletionStats(overview.lessons, saved.completedLessonIds);
    setTrainingProgressBadge((prev) =>
      mergeTrainingProgressBadge(prev, stats.completedCount, stats.totalCount)
    );
  }, [tenantId, currentUserEmail, trainingOpen]);

  const routineProfileRef = useRef<CompanyCashRoutineProfile>(routineProfile);
  routineProfileRef.current = routineProfile;
  const rulesConfigRef = useRef(rulesConfig);
  rulesConfigRef.current = rulesConfig;

  useEffect(() => {
    return () => {
      pdfCleanupRef.current?.();
    };
  }, []);

  const resetAutoSaveTracking = useCallback(() => {
    if (autoSaveTimerRef.current !== null && typeof window !== 'undefined') {
      window.clearTimeout(autoSaveTimerRef.current);
      autoSaveTimerRef.current = null;
    }
    autoSaveQueuedRef.current = false;
    autoSaveDirtyRef.current = false;
    baseCloudUpdatedAtRef.current = null;
    localDraftEditedAtRef.current = null;
    lastSyncedCloudSigRef.current = { sessionId: null, filesSig: '', resolutionsSig: '', stateSig: '' };
  }, []);

  const persistLocalSafetySnapshot = useCallback((pendingCloudSync: boolean) => {
    const reqTenantId = activeTenantRef.current;
    if (!reqTenantId || typeof window === 'undefined') return;
    if (pendingCloudSync) {
      localDraftEditedAtRef.current = new Date().toISOString();
    }
    const resolvedUpdatedAt = pendingCloudSync
      ? localDraftEditedAtRef.current || new Date().toISOString()
      : localDraftEditedAtRef.current || baseCloudUpdatedAtRef.current || new Date().toISOString();

    const payload = {
      activeSessionId: activeSessionIdRef.current,
      baseCloudUpdatedAt: baseCloudUpdatedAtRef.current,
      updatedAt: resolvedUpdatedAt,
      files: filesRef.current,
      manualInputs: manualInputsRef.current,
      manualResolutions: manualResolutionsRef.current,
      aiAnalysis: aiAnalysisRef.current,
      pendingCloudSync
    };
    if (isActiveSessionClosedRef.current && activeSessionIdRef.current) {
      clearActiveCashDraftFromStorage(window.localStorage, reqTenantId);
      if (pendingCloudSync) {
        savePendingClosedPatchToStorage(window.localStorage, reqTenantId, activeSessionIdRef.current, payload);
      } else {
        clearPendingClosedPatchFromStorage(window.localStorage, reqTenantId, activeSessionIdRef.current);
      }
      return;
    }
    saveActiveCashDraftToStorage(window.localStorage, reqTenantId, payload);
  }, []);

  const buildSummaryRowFromResult = useCallback(
    (
      sessionId: string,
      reqTenantId: string,
      resObj: CashReconciliationResult,
      inputsObj: CashManualInputs,
      closedAt: string | null,
      savedAt: string
    ): CashSessionRow => ({
      id: sessionId,
      tenant_id: reqTenantId,
      reference_date: resObj.referenceDate || new Date().toISOString().slice(0, 10),
      shift_label: inputsObj.shiftLabel || 'Diário',
      store_name: resObj.storeName || storeTenantName || null,
      operator_name: resObj.operatorName || null,
      status: resObj.status || 'draft',
      health_score: Number(resObj.healthScore ?? 0),
      system_total_cents: Math.round(Number(resObj.systemTotalCents || 0)),
      real_total_cents: Math.round(Number(resObj.realTotalCents || 0)),
      diff_cents: Math.round(Number(resObj.diffTotalCents || 0)),
      cash_drawer_counted_cents: inputsObj.cashCountedCents ?? null,
      cash_sangria_cents: Math.round(Number(resObj.cashDrawerSummary?.sangriaCents || 0)),
      cash_notes: composeCashNotesWithForcedTag(
        inputsObj.notes || '',
        inputsObj.forcedBalanced,
        Number(resObj.rawHealthScore ?? resObj.healthScore ?? 0),
        Number(resObj.diffTotalCents || 0)
      ),
      reconciled_summary: {},
      closed_at: closedAt,
      created_at: savedAt,
      updated_at: savedAt
    }),
    [storeTenantName]
  );

  const runBackgroundCloudSync = useCallback(async () => {
    if (autoSaveTimerRef.current !== null && typeof window !== 'undefined') {
      window.clearTimeout(autoSaveTimerRef.current);
      autoSaveTimerRef.current = null;
    }
    if (autoSaveInFlightRef.current) {
      autoSaveQueuedRef.current = true;
      return;
    }
    autoSaveInFlightRef.current = true;
    try {
      do {
        autoSaveQueuedRef.current = false;
        const reqTenantId = activeTenantRef.current;
        const currentResult = reconciliationResultRef.current;
        const currentFiles = filesRef.current;
        const currentInputs = manualInputsRef.current;
        const currentResolutions = manualResolutionsRef.current;
        const currentAi = aiAnalysisRef.current;
        const targetSessionId = activeSessionIdRef.current;
        const wasClosed = isActiveSessionClosedRef.current;
        const preservedClosedAt = wasClosed ? (activeSessionClosedAtRef.current || new Date().toISOString()) : null;

        if (!reqTenantId || !currentResult) {
          autoSaveDirtyRef.current = false;
          break;
        }

        const sig = buildCashDraftSyncSignature({
          activeSessionId: targetSessionId,
          files: currentFiles,
          manualInputs: currentInputs,
          manualResolutions: currentResolutions,
          aiAnalysis: currentAi
        });
        if (!sig.hasValidFiles) {
          autoSaveDirtyRef.current = false;
          break;
        }
        if (
          targetSessionId &&
          lastSyncedCloudSigRef.current.sessionId === targetSessionId &&
          lastSyncedCloudSigRef.current.stateSig === sig.stateSignature
        ) {
          autoSaveDirtyRef.current = false;
          persistLocalSafetySnapshot(false);
          break;
        }

        const canSkipFiles = Boolean(
          targetSessionId &&
            !targetSessionId.startsWith('local_') &&
            lastSyncedCloudSigRef.current.sessionId === targetSessionId &&
            lastSyncedCloudSigRef.current.filesSig === sig.filesSignature
        );
        const canSkipItems = Boolean(
          canSkipFiles && lastSyncedCloudSigRef.current.resolutionsSig === sig.resolutionsSignature
        );

        setAutoSaveState((prev) => ({ ...prev, status: 'saving', errorMessage: undefined }));

        const res = await saveCashReconciliationSession({
          tenantId: reqTenantId,
          userEmail: currentUserEmailRef.current || '',
          sessionId: targetSessionId,
          parsedFiles: currentFiles.map((f) => ({ ...f.parsed, fileSizeBytes: f.fileSizeBytes })),
          result: currentResult,
          manualInputs: currentInputs,
          manualResolutions: currentResolutions,
          aiAnalysis: currentAi,
          pdvApiSource: pdvApiSourceMetaRef.current,
          markClosed: wasClosed,
          preservedClosedAt,
          expectedUpdatedAt: baseCloudUpdatedAtRef.current,
          isAutoSave: true,
          skipFilesSync: canSkipFiles,
          skipItemsSync: canSkipItems
        });

        if (activeTenantRef.current !== reqTenantId) break;

        if (res.conflictDetected && targetSessionId) {
          autoSaveQueuedRef.current = false;
          persistLocalSafetySnapshot(true);
          try {
            const freshSession = await loadCashReconciliationSession(reqTenantId, targetSessionId);
            if (activeTenantRef.current !== reqTenantId) break;
            if (freshSession && applyLoadedSessionRef.current) {
              applyLoadedSessionRef.current(freshSession);
              notifyToast(
                'Outro computador atualizou esta conferência na nuvem; os arquivos foram sincronizados sem perda.',
                'info'
              );
            }
          } catch {
            // Mantém rascunho local como segurança em caso de falha momentânea ao recarregar
          }
          break;
        }

        if (wasClosed) {
          closedSessionIdsRef.current.add(res.sessionId);
        } else {
          closedSessionIdsRef.current.delete(res.sessionId);
        }

        baseCloudUpdatedAtRef.current = res.savedAt || baseCloudUpdatedAtRef.current;
        localDraftEditedAtRef.current = res.savedAt || localDraftEditedAtRef.current;

        const syncedSigForSavedState = buildCashDraftSyncSignature({
          activeSessionId: res.sessionId,
          files: currentFiles,
          manualInputs: currentInputs,
          manualResolutions: currentResolutions,
          aiAnalysis: currentAi
        });
        const postSig = buildCashDraftSyncSignature({
          activeSessionId: res.sessionId,
          files: filesRef.current,
          manualInputs: manualInputsRef.current,
          manualResolutions: manualResolutionsRef.current,
          aiAnalysis: aiAnalysisRef.current
        });
        lastSyncedCloudSigRef.current = {
          sessionId: res.sessionId,
          filesSig: sig.filesSignature,
          resolutionsSig: sig.resolutionsSignature,
          stateSig: syncedSigForSavedState.stateSignature
        };

        activeSessionIdRef.current = res.sessionId;
        setActiveSessionId(res.sessionId);
        setSchemaMissing(res.schemaMissing);

        const summaryRow = buildSummaryRowFromResult(
          res.sessionId,
          reqTenantId,
          currentResult,
          currentInputs,
          res.closedAt ?? null,
          res.savedAt
        );
        setSessions((prev) => {
          const existing = prev.find((s) => s.id === res.sessionId);
          const merged = existing
            ? { ...existing, ...summaryRow, created_at: existing.created_at || res.savedAt }
            : summaryRow;
          return [merged, ...prev.filter((s) => s.id !== res.sessionId)];
        });
        biSessionsLoadedRef.current = false;

        if (postSig.stateSignature === syncedSigForSavedState.stateSignature) {
          autoSaveDirtyRef.current = false;
          persistLocalSafetySnapshot(false);
          setAutoSaveState({
            status: res.schemaMissing ? 'local_only' : 'saved',
            lastSavedAt: res.savedAt
          });
        } else {
          autoSaveQueuedRef.current = true;
        }
      } while (autoSaveQueuedRef.current);
    } catch (err: unknown) {
      const errMsg = extractCashErrorMessage(err, 'Falha na sincronização automática.');
      if (activeTenantRef.current) {
        persistLocalSafetySnapshot(true);
        setAutoSaveState((prev) => ({
          status: 'error',
          lastSavedAt: prev.lastSavedAt,
          errorMessage: errMsg
        }));
      }
    } finally {
      autoSaveInFlightRef.current = false;
      if (autoSaveQueuedRef.current) {
        void runBackgroundCloudSync();
      }
    }
  }, [buildSummaryRowFromResult, persistLocalSafetySnapshot]);

  // Ao trocar de empresa: reseta para Dashboard, limpa modais/flags transitórios e hidrata rascunho/senhas locais sem auto-abrir workspace
  useEffect(() => {
    resetAutoSaveTracking();
    closedSessionIdsRef.current.clear();
    setAutoSaveState({ status: 'idle', lastSavedAt: null });
    setViewMode('dashboard');
    setPasswordModalFileId(null);
    setWhatsappModalState(null);
    setDeleteTargetSession(null);
    setBusySessionId(null);
    setIsProcessingFiles(false);
    setIsSaving(false);
    setIsSendingWhatsapp(false);
    setIsExportingPdf(false);
    setIsAnalyzingAi(false);
    setIsDeletingSession(false);
    setLocalRoutineOverride(null);
    setLocalAgendaOverride(null);
    setLocalSavedWhatsapp('');
    setSessions([]);
    setBiSessions([]);
    setBiSessionsError(null);
    biSessionsLoadedRef.current = false;
    setRules([]);
    setSchemaMissing(false);
    setSelectedMirrorKey(null);
    setGeneralDiffTab(null);

    if (!tenantId || typeof window === 'undefined') {
      setLocalSavedPasswords([]);
      setLocalPosNicknames({});
      setRawReportInspection(null);
      setPosNicknameModalState({ isOpen: false });
      setFiles([]);
      setActiveSessionId(null);
      setManualInputs({});
      setManualResolutions([]);
      setAiAnalysis(null);
      setWorkbenchResetKey((k) => k + 1);
      setHydratedTenantId(tenantId);
      return;
    }

    setLocalSavedPasswords(loadSavedFilePasswordsFromStorage(window.localStorage, tenantId) as SavedCashFilePassword[]);
    setLocalPosNicknames(
      loadPosNicknamesFromStorage(window.localStorage, tenantId) as Record<string, PosTerminalNicknameEntry>
    );

    const draft = loadActiveCashDraftFromStorage(window.localStorage, tenantId);
    if (draft && Array.isArray(draft.files) && draft.files.length > 0) {
      const cleanedDraftFiles = sanitizeDuplicateUploadedCashFiles(draft.files).files;
      baseCloudUpdatedAtRef.current = draft.baseCloudUpdatedAt || null;
      localDraftEditedAtRef.current = draft.updatedAt || null;
      setFiles(cleanedDraftFiles);
      setActiveSessionId(draft.activeSessionId || null);
      setManualInputs(draft.manualInputs || {});
      setManualResolutions(draft.manualResolutions || []);
      setAiAnalysis(draft.aiAnalysis || null);
      if (draft.activeSessionId && !draft.pendingCloudSync) {
        const synced = buildCashDraftSyncSignature({
          activeSessionId: draft.activeSessionId,
          files: draft.files,
          manualInputs: draft.manualInputs || {},
          manualResolutions: draft.manualResolutions || [],
          aiAnalysis: draft.aiAnalysis || null
        });
        lastSyncedCloudSigRef.current = {
          sessionId: draft.activeSessionId,
          filesSig: synced.filesSignature,
          resolutionsSig: synced.resolutionsSignature,
          stateSig: synced.stateSignature
        };
        setAutoSaveState({ status: 'saved', lastSavedAt: draft.baseCloudUpdatedAt || draft.updatedAt || null });
      } else {
        setAutoSaveState({ status: 'pending', lastSavedAt: draft.baseCloudUpdatedAt || draft.updatedAt || null });
      }
    } else {
      setFiles([]);
      setActiveSessionId(null);
      setPdvApiSourceMeta(null);
      setManualInputs({});
      setManualResolutions([]);
      setAiAnalysis(null);
    }
    setRejectedCrossDaySugIds([]);
    setWorkbenchResetKey((k) => k + 1);
    setHydratedTenantId(tenantId);
  }, [tenantId, resetAutoSaveTracking]);

  // Preenche por padrão Só Sangria (R$ 0,00) na gaveta e Pendentes REAL = SISTEMA apenas quando o workspace está aberto em edição
  useEffect(() => {
    if (!tenantId || hydratedTenantId !== tenantId) return;
    if (viewMode !== 'workspace') return;
    if (!reconciliationResult || isActiveSessionClosed) return;
    const defaultPatch = buildDefaultManualInputsPatch(manualInputs, reconciliationResult, {
      isClosedSession: isActiveSessionClosed
    });
    if (!defaultPatch) return;
    setManualInputs((prev) => {
      const nextPatch = buildDefaultManualInputsPatch(prev, reconciliationResult, {
        isClosedSession: isActiveSessionClosed
      });
      return nextPatch ? { ...prev, ...nextPatch } : prev;
    });
  }, [tenantId, hydratedTenantId, viewMode, isActiveSessionClosed, reconciliationResult, manualInputs]);

  // Auto-save contínuo (local imediato com fallback + nuvem Supabase com debounce) sempre que qualquer dado muda
  useEffect(() => {
    if (!tenantId || typeof window === 'undefined') return;
    if (hydratedTenantId !== tenantId) return;

    const sig = buildCashDraftSyncSignature({
      activeSessionId,
      files,
      manualInputs,
      manualResolutions,
      aiAnalysis
    });

    if (!sig.hasValidFiles || !reconciliationResult) {
      if (autoSaveTimerRef.current !== null) {
        window.clearTimeout(autoSaveTimerRef.current);
        autoSaveTimerRef.current = null;
      }
      autoSaveDirtyRef.current = false;
      if (!isActiveSessionClosed) {
        clearActiveCashDraftFromStorage(window.localStorage, tenantId);
      }
      setAutoSaveState((prev) => (prev.status === 'idle' ? prev : { status: 'idle', lastSavedAt: null }));
      return;
    }

    const alreadySynced = Boolean(
      activeSessionId &&
        lastSyncedCloudSigRef.current.sessionId === activeSessionId &&
        lastSyncedCloudSigRef.current.stateSig === sig.stateSignature
    );

    if (alreadySynced) {
      autoSaveDirtyRef.current = false;
      persistLocalSafetySnapshot(false);
      return;
    }

    // No Dashboard, não dispara re-sync nem sobrescreve updatedAt de sessão remota em cache até que a conferência seja aberta/validada com a nuvem
    if (viewMode !== 'workspace' && activeSessionId && !activeSessionId.startsWith('local_')) {
      return;
    }

    autoSaveDirtyRef.current = true;
    persistLocalSafetySnapshot(true);
    setAutoSaveState((prev) => (prev.status === 'saving' ? prev : { ...prev, status: 'pending' }));

    const filesChanged =
      !activeSessionId ||
      lastSyncedCloudSigRef.current.sessionId !== activeSessionId ||
      lastSyncedCloudSigRef.current.filesSig !== sig.filesSignature;

    if (autoSaveTimerRef.current !== null) {
      window.clearTimeout(autoSaveTimerRef.current);
    }
    autoSaveTimerRef.current = window.setTimeout(() => {
      autoSaveTimerRef.current = null;
      void runBackgroundCloudSync();
    }, filesChanged ? 350 : 1100);
  }, [
    tenantId,
    hydratedTenantId,
    viewMode,
    isActiveSessionClosed,
    activeSessionId,
    files,
    manualInputs,
    manualResolutions,
    aiAnalysis,
    reconciliationResult,
    persistLocalSafetySnapshot,
    runBackgroundCloudSync
  ]);

  // Garante flush local imediato e disparo na nuvem caso o usuário feche a aba, navegue ou alterne a janela
  useEffect(() => {
    if (typeof window === 'undefined' || typeof document === 'undefined') return;
    const flushPendingChanges = () => {
      if (!activeTenantRef.current || !reconciliationResultRef.current) return;
      if (!autoSaveDirtyRef.current) return;
      persistLocalSafetySnapshot(true);
      if (!autoSaveInFlightRef.current) {
        void runBackgroundCloudSync();
      }
    };
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') flushPendingChanges();
    };
    const handlePageHide = () => flushPendingChanges();
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      if (!activeTenantRef.current || !reconciliationResultRef.current) return;
      if (autoSaveDirtyRef.current) {
        persistLocalSafetySnapshot(true);
      }
      if (autoSaveDirtyRef.current || autoSaveInFlightRef.current) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('pagehide', handlePageHide);
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('pagehide', handlePageHide);
      window.removeEventListener('beforeunload', handleBeforeUnload);
    };
  }, [persistLocalSafetySnapshot, runBackgroundCloudSync]);

  const applyLoadedSession = useCallback((session: CashSessionRow) => {
    if (autoSaveTimerRef.current !== null && typeof window !== 'undefined') {
      window.clearTimeout(autoSaveTimerRef.current);
      autoSaveTimerRef.current = null;
    }
    autoSaveDirtyRef.current = false;

    if (session.closed_at) {
      closedSessionIdsRef.current.add(session.id);
    } else {
      closedSessionIdsRef.current.delete(session.id);
    }
    setActiveSessionId(session.id);
    const snap = session.reconciled_summary || {};
    const rawMeta = (snap as { pdvApiSource?: Record<string, unknown> | null }).pdvApiSource;
    setPdvApiSourceMeta(rawMeta && typeof rawMeta === 'object' ? rawMeta : null);
    const restoredFiles: UploadedCashFileItem[] = (snap.parsedFilesSnapshot || []).map((pf: ParsedCashFileResult, idx: number) => ({
      id: `saved_${session.id}_${idx}`,
      fileName: pf.fileName,
      fileSizeBytes: 0,
      parsed: pf
    }));
    const restoredInputs: CashManualInputs =
      snap.manualInputs || {
        cashCountedCents: session.cash_drawer_counted_cents,
        notes: stripForcedCashMarkerTag(session.cash_notes || '')
      };
    const restoredResolutions: CashResolutionAction[] = snap.manualResolutions || [];
    const restoredAi: CashAiAnalysis | null = session.ai_last_analysis || null;

    let effectiveFiles = restoredFiles;
    let effectiveInputs = restoredInputs;
    let effectiveResolutions = restoredResolutions;
    let effectiveAi = restoredAi;
    let recoveredPending = false;
    let multiPcMerged = false;
    let staleLocalDiscarded = false;

    const cloudAuthoritativeTs = session.updated_at || session.closed_at || session.created_at || null;
    baseCloudUpdatedAtRef.current = cloudAuthoritativeTs;

    if (typeof window !== 'undefined' && tenantId) {
      const localActive = loadActiveCashDraftFromStorage(window.localStorage, tenantId);
      const localClosedPatch = loadPendingClosedPatchFromStorage(window.localStorage, tenantId, session.id);
      const preferredDraft = shouldPreferLocalDraftOverSession(localClosedPatch, session)
        ? localClosedPatch
        : localActive;

      const resolved = resolveSessionRecoveryCandidate(preferredDraft, session);
      effectiveFiles = resolved.files as UploadedCashFileItem[];
      effectiveInputs = resolved.manualInputs as CashManualInputs;
      effectiveResolutions = resolved.manualResolutions as CashResolutionAction[];
      effectiveAi = resolved.aiAnalysis as CashAiAnalysis | null;
      recoveredPending = Boolean(resolved.recoveredPending);
      multiPcMerged = Boolean(resolved.multiPcMerged);
      staleLocalDiscarded = Boolean(resolved.staleLocalDiscarded);

      if (staleLocalDiscarded && localActive?.activeSessionId === session.id) {
        clearActiveCashDraftFromStorage(window.localStorage, tenantId);
      }
      if (!recoveredPending && localClosedPatch?.activeSessionId === session.id) {
        clearPendingClosedPatchFromStorage(window.localStorage, tenantId, session.id);
      }
    }

    const dedupLoaded = sanitizeDuplicateUploadedCashFiles(effectiveFiles);
    const cleanedEffectiveFiles = dedupLoaded.files;

    if (recoveredPending || dedupLoaded.removedCount > 0) {
      localDraftEditedAtRef.current = new Date().toISOString();
      lastSyncedCloudSigRef.current = { sessionId: null, filesSig: '', resolutionsSig: '', stateSig: '' };
      setAutoSaveState({ status: 'pending', lastSavedAt: cloudAuthoritativeTs });
      if (recoveredPending) {
        notifyToast(
          multiPcMerged
            ? 'Outro computador atualizou esta conferência na nuvem; os arquivos mais recentes foram preservados junto às suas alterações.'
            : 'Alterações locais pendentes desta conferência foram recuperadas e estão sincronizando.',
          'info'
        );
      }
    } else {
      localDraftEditedAtRef.current = cloudAuthoritativeTs;
      const synced = buildCashDraftSyncSignature({
        activeSessionId: session.id,
        files: cleanedEffectiveFiles,
        manualInputs: effectiveInputs,
        manualResolutions: effectiveResolutions,
        aiAnalysis: effectiveAi
      });
      lastSyncedCloudSigRef.current = {
        sessionId: session.id,
        filesSig: synced.filesSignature,
        resolutionsSig: synced.resolutionsSignature,
        stateSig: synced.stateSignature
      };
      setAutoSaveState({
        status: 'saved',
        lastSavedAt: cloudAuthoritativeTs
      });
      if (typeof window !== 'undefined' && tenantId && !session.closed_at) {
        saveActiveCashDraftToStorage(window.localStorage, tenantId, {
          activeSessionId: session.id,
          baseCloudUpdatedAt: cloudAuthoritativeTs,
          updatedAt: cloudAuthoritativeTs,
          files: cleanedEffectiveFiles,
          manualInputs: effectiveInputs,
          manualResolutions: effectiveResolutions,
          aiAnalysis: effectiveAi,
          pendingCloudSync: false
        });
      }
    }

    setFiles(cleanedEffectiveFiles);
    filesRef.current = cleanedEffectiveFiles;
    setManualInputs(effectiveInputs);
    setManualResolutions(effectiveResolutions);
    setAiAnalysis(effectiveAi);
    setSelectedMirrorKey(null);
    setGeneralDiffTab(null);
    setRejectedCrossDaySugIds([]);
    setWorkbenchResetKey((k) => k + 1);
  }, [tenantId]);
  applyLoadedSessionRef.current = applyLoadedSession;

  const loadTenantData = useCallback(async () => {
    if (!tenantId) return;
    const reqTenantId = tenantId;
    try {
      const sessRes = await listCashReconciliationSessions(reqTenantId, 30);
      if (activeTenantRef.current !== reqTenantId) return;
      const rulesRes = await listCashFormulaRules(reqTenantId, sessRes.schemaMissing);
      if (activeTenantRef.current !== reqTenantId) return;

      setSessions(sessRes.sessions);
      setRules(rulesRes.rules);
      setSchemaMissing(sessRes.schemaMissing || rulesRes.schemaMissing);

      // Sincronização multi-PC: invalida cache velho no Dashboard ou atualiza workspace se outro PC salvou versão mais nova na nuvem
      if (typeof window !== 'undefined' && !sessRes.schemaMissing && sessRes.sessions.length > 0) {
        const localDraft = loadActiveCashDraftFromStorage(window.localStorage, reqTenantId);
        const targetSessionId = activeSessionIdRef.current || localDraft?.activeSessionId || null;
        const matchedCloud = targetSessionId
          ? sessRes.sessions.find((s) => s.id === targetSessionId) || null
          : null;

        if (matchedCloud) {
          if (viewModeRef.current === 'dashboard' && localDraft && localDraft.activeSessionId === matchedCloud.id) {
            if (hasCloudSessionNewerVersion(localDraft, matchedCloud) && !shouldPreferLocalDraftOverSession(localDraft, matchedCloud)) {
              clearActiveCashDraftFromStorage(window.localStorage, reqTenantId);
              if (activeSessionIdRef.current === matchedCloud.id) {
                resetAutoSaveTracking();
                setActiveSessionId(null);
                setPdvApiSourceMeta(null);
                setFiles([]);
                setManualInputs({});
                setManualResolutions([]);
                setAiAnalysis(null);
              }
            }
          } else if (
            viewModeRef.current === 'workspace' &&
            activeSessionIdRef.current === matchedCloud.id &&
            !autoSaveDirtyRef.current &&
            !autoSaveInFlightRef.current &&
            !isProcessingFilesRef.current
          ) {
            const knownBase =
              baseCloudUpdatedAtRef.current || localDraft?.baseCloudUpdatedAt || localDraft?.updatedAt || '';
            if (knownBase && hasCloudSessionNewerVersion(knownBase, matchedCloud)) {
              try {
                const freshFull = await loadCashReconciliationSession(reqTenantId, matchedCloud.id);
                if (
                  activeTenantRef.current === reqTenantId &&
                  freshFull &&
                  viewModeRef.current === 'workspace' &&
                  activeSessionIdRef.current === matchedCloud.id &&
                  !autoSaveDirtyRef.current
                ) {
                  applyLoadedSession(freshFull);
                  notifyToast(
                    'Atualização detectada de outro computador — arquivos desta conferência sincronizados com a nuvem.',
                    'info'
                  );
                }
              } catch {
                // Silencioso no refresh em background
              }
            }
          }
        }
      }

      // Aprende rotina inicial a partir de até 4 sessões recentes quando a empresa ainda não possui bancos aprendidos
      const loadedProfile = getCompanyCashRoutine(reqTenantId, rulesRes.rules);
      if (Object.keys(loadedProfile.banks).length === 0 && sessRes.sessions.length > 0) {
        try {
          const recentTargets = sessRes.sessions.slice(0, 4);
          const loadedFull = await Promise.all(
            recentTargets.map((s) =>
              loadCashReconciliationSession(reqTenantId, s.id).catch(() => null)
            )
          );
          if (activeTenantRef.current !== reqTenantId) return;
          const validFullSessions = loadedFull.filter((s): s is CashSessionRow => Boolean(s));
          if (validFullSessions.length > 0) {
            const { profile: bootstrapped, changed } = bootstrapRoutineFromSessions(
              loadedProfile,
              validFullSessions
            ) as { profile: CompanyCashRoutineProfile; changed: boolean };

            if (changed) {
              setLocalRoutineOverride(bootstrapped);
              const savedRoutine = await saveCompanyCashRoutine(reqTenantId, bootstrapped);
              if (activeTenantRef.current !== reqTenantId) return;
              if (savedRoutine.rule) {
                setRules((prev) => [
                  savedRoutine.rule!,
                  ...prev.filter((r) => r.id !== savedRoutine.rule!.id)
                ]);
              }
              const learnedNames = Object.values(bootstrapped.banks || {}).map((b) => b.bankLabel);
              if (learnedNames.length > 0) {
                logCashReconciliationEvent({
                  level: 'info',
                  message: `Rotina bancária aprendida do histórico: ${learnedNames.join(', ')}`,
                  tenantId: reqTenantId,
                  requiresAction: false,
                  details: {
                    action: 'routine_bootstrap',
                    banks: Object.keys(bootstrapped.banks),
                    sessionsInspected: validFullSessions.length
                  }
                });
              }
            }
          }
        } catch (bootstrapErr) {
          console.warn('[Conferência Caixa] Falha ao inicializar rotina bancária do histórico:', bootstrapErr);
        }
      }
    } catch (err: unknown) {
      if (activeTenantRef.current !== reqTenantId) return;
      logCashUnexpectedError({
        action: 'carregar histórico',
        err,
        tenantId: reqTenantId
      });
    }
  }, [tenantId, applyLoadedSession, resetAutoSaveTracking]);

  useEffect(() => {
    void loadTenantData();
  }, [loadTenantData]);

  // Verifica atualizações da nuvem ao retornar para a aba/janela (evita cache obsoleto entre múltiplos PCs)
  useEffect(() => {
    if (!tenantId || typeof window === 'undefined' || typeof document === 'undefined') return;
    const checkCloudFreshness = () => {
      if (document.visibilityState === 'hidden') return;
      const now = Date.now();
      if (now - lastCloudFreshnessCheckRef.current < 8000) return;
      lastCloudFreshnessCheckRef.current = now;
      void loadTenantData();
    };
    window.addEventListener('focus', checkCloudFreshness);
    document.addEventListener('visibilitychange', checkCloudFreshness);
    return () => {
      window.removeEventListener('focus', checkCloudFreshness);
      document.removeEventListener('visibilitychange', checkCloudFreshness);
    };
  }, [tenantId, loadTenantData]);

  const applyRoutineLearning = useCallback(
    async (
      validParsedFiles: ParsedCashFileResult[],
      inferredDate = '',
      targetTenantId = tenantId,
      utcCutoffTerminals: string[] = []
    ) => {
      const reqTenantId = targetTenantId;
      if (!reqTenantId || (validParsedFiles.length === 0 && utcCutoffTerminals.length === 0)) return;
      if (activeTenantRef.current !== reqTenantId) return;

      const currentProfile = routineProfileRef.current || getCompanyCashRoutine(reqTenantId, rulesRef.current);
      const prevBankKeys = new Set(Object.keys(currentProfile.banks || {}));

      const { profile: nextProfile, changed } = learnRoutineFromParsedFiles(
        currentProfile,
        validParsedFiles,
        inferredDate,
        { utcCutoffTerminals }
      ) as { profile: CompanyCashRoutineProfile; changed: boolean };

      if (!changed) return;

      const newlyLearnedBanks = Object.values(nextProfile.banks || {}).filter(
        (b) => b && !prevBankKeys.has(b.bankKey)
      );

      setLocalRoutineOverride(nextProfile);
      const savedRes = await saveCompanyCashRoutine(reqTenantId, nextProfile);
      if (activeTenantRef.current !== reqTenantId) return;

      if (savedRes.rule) {
        setRules((prev) => [
          savedRes.rule!,
          ...prev.filter((r) => r.id !== savedRes.rule!.id)
        ]);
      }

      if (newlyLearnedBanks.length > 0) {
        logCashReconciliationEvent({
          level: 'info',
          message: `Novo(s) banco(s) aprendido(s) na rotina da empresa: ${newlyLearnedBanks.map((b) => b.bankLabel).join(', ')}`,
          tenantId: reqTenantId,
          requiresAction: false,
          details: {
            action: 'routine_learn_bank',
            banks: newlyLearnedBanks.map((b) => ({
              bankKey: b.bankKey,
              bankLabel: b.bankLabel,
              acctLast4: b.acctLast4 || ''
            }))
          }
        });
      }
    },
    [tenantId]
  );

  useEffect(() => {
    const detectedTerminals = reconciliationResult?.detectedUtcCutoffTerminals || [];
    if (!tenantId || detectedTerminals.length === 0) return;
    const known = new Set(routineProfile?.utcCutoffTerminals || []);
    const unseen = detectedTerminals.filter((t) => !known.has(t));
    if (unseen.length === 0) return;
    const validParsed = files.map((f) => f.parsed).filter((p): p is ParsedCashFileResult => Boolean(p && p.status === 'ok'));
    void applyRoutineLearning(validParsed, reconciliationResult?.referenceDate || '', tenantId, unseen).catch(() => {});
  }, [
    tenantId,
    reconciliationResult?.detectedUtcCutoffTerminals,
    reconciliationResult?.referenceDate,
    routineProfile?.utcCutoffTerminals,
    files,
    applyRoutineLearning
  ]);

  const handleAddFiles = async (fileList: FileList | File[]) => {
    const reqTenantId = tenantId;
    setIsProcessingFiles(true);
    try {
      const incoming = Array.from(fileList);
      const parsedItems: UploadedCashFileItem[] = [];
      const currentSavedPasswords = reqTenantId ? getMergedSavedFilePasswords(reqTenantId, rules) : savedFilePasswords;
      let autoUnlockedCount = 0;

      for (const file of incoming) {
        const arrayBuffer = await file.arrayBuffer();
        if (activeTenantRef.current !== reqTenantId) return;

        let matchedAutoPassword = '';
        const parsed = await parseUploadedCashFile({
          fileName: file.name,
          arrayBuffer,
          rulesConfig,
          savedPasswords: currentSavedPasswords,
          tenantSettings: storeTenantSettings,
          onPasswordMatched: (pwd: string) => {
            matchedAutoPassword = pwd;
          }
        });
        if (activeTenantRef.current !== reqTenantId) return;

        logCashFileParseResult({
          stage: 'upload',
          fileName: file.name,
          fileSizeBytes: file.size,
          parsed,
          tenantId: reqTenantId
        });
        if (parsed.status === 'ok' && parsed.summary?.autoUnlocked) {
          autoUnlockedCount += 1;
          if (reqTenantId && matchedAutoPassword && !currentSavedPasswords.some(sp => sp.password === matchedAutoPassword)) {
            void upsertCashSavedFilePassword(reqTenantId, {
              fileName: file.name,
              fileType: parsed.fileType,
              password: matchedAutoPassword
            }).then((savedRes) => {
              if (activeTenantRef.current !== reqTenantId) return;
              if (typeof window !== 'undefined') {
                setLocalSavedPasswords(loadSavedFilePasswordsFromStorage(window.localStorage, reqTenantId) as SavedCashFilePassword[]);
              }
              if (savedRes.rule) {
                setRules(prev => [savedRes.rule!, ...prev.filter(r => r.id !== savedRes.rule!.id)]);
              }
            });
          }
        }
        parsedItems.push({
          id: `${file.name}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          fileName: file.name,
          fileSizeBytes: file.size,
          arrayBuffer,
          parsed
        });
      }

      if (activeTenantRef.current !== reqTenantId) return;

      const filterRes = filterIncomingCashFilesAgainstExisting(filesRef.current, parsedItems);
      setFiles(filterRes.nextFiles);
      filesRef.current = filterRes.nextFiles;

      if (filterRes.rejectedDuplicates.length > 0) {
        const dupNames = filterRes.rejectedDuplicates.map((d) => d.fileName).join(', ');
        notifyToast(
          `🚫 Relatório duplicado recusado (${filterRes.rejectedDuplicates.length}): ${dupNames} já está(ão) importado(s) neste fechamento.`,
          'warning'
        );
      } else if (filterRes.replacedCount > 0) {
        notifyToast(
          `${filterRes.replacedCount} relatório(s) atualizado(s) com versão mais completa sem duplicar valores.`,
          'info'
        );
      }

      const okParsed = filterRes.acceptedItems.map((it) => it.parsed).filter((p) => p && p.status === 'ok');
      if (okParsed.length > 0) {
        const inferredDate = okParsed.map(p => p.periodStart || p.periodEnd).find(Boolean) || '';
        void applyRoutineLearning(okParsed, inferredDate, reqTenantId).catch((learnErr) => {
          console.warn('[Conferência Caixa] Falha ao atualizar rotina no upload:', learnErr);
        });
      }

      const firstLocked = filterRes.acceptedItems.find((it) => it.parsed?.status === 'password_required');
      if (firstLocked) {
        setPasswordModalFileId(firstLocked.id);
      }
      const failedCount = filterRes.acceptedItems.filter((it) => it.parsed?.status === 'error').length;
      if (failedCount > 0) {
        const firstErr = filterRes.acceptedItems.find((it) => it.parsed?.status === 'error');
        notifyToast(firstErr?.parsed?.errorMessage || 'Alguns arquivos não foram reconhecidos.', 'error');
      }
      const acceptedUnlockedCount = filterRes.acceptedItems.filter(
        (it) => it.parsed?.status === 'ok' && Boolean(it.parsed?.summary?.autoUnlocked)
      ).length;
      if (acceptedUnlockedCount > 0) {
        notifyToast(
          `${acceptedUnlockedCount} planilha(s) protegida(s) aberta(s) automaticamente com a senha fixa salva!`,
          'success'
        );
      }
    } catch (err: unknown) {
      if (activeTenantRef.current !== reqTenantId) return;
      logCashUnexpectedError({
        action: 'processar arquivos enviados',
        err,
        tenantId: reqTenantId
      });
      notifyToast(extractCashErrorMessage(err, 'Erro inesperado ao processar arquivo.'), 'error');
    } finally {
      if (activeTenantRef.current === reqTenantId) {
        setIsProcessingFiles(false);
      }
    }
  };

  const handleUnlockPasswordFile = async (fileId: string, password: string, saveFixed = true): Promise<boolean> => {
    const reqTenantId = tenantId;
    const target = filesRef.current.find(f => f.id === fileId);
    if (!target) return false;
    setIsProcessingFiles(true);
    try {
      let matchedPassword = '';
      const parsed = await parseUploadedCashFile({
        fileName: target.fileName,
        arrayBuffer: target.arrayBuffer,
        password,
        rulesConfig,
        onPasswordMatched: (pwd: string) => {
          matchedPassword = pwd;
        }
      });
      if (activeTenantRef.current !== reqTenantId) return false;

      logCashFileParseResult({
        stage: 'password_unlock',
        fileName: target.fileName,
        fileSizeBytes: target.fileSizeBytes,
        parsed,
        tenantId: reqTenantId,
        passwordLength: password.trim().length
      });

      const effectivePassword = matchedPassword || (parsed.status !== 'password_required' ? password : '');
      if (saveFixed && effectivePassword && reqTenantId && parsed.status !== 'password_required') {
        const savedRes = await upsertCashSavedFilePassword(reqTenantId, {
          fileName: target.fileName,
          fileType: parsed.fileType,
          password: effectivePassword
        });
        if (activeTenantRef.current !== reqTenantId) return false;
        if (typeof window !== 'undefined') {
          setLocalSavedPasswords(loadSavedFilePasswordsFromStorage(window.localStorage, reqTenantId) as SavedCashFilePassword[]);
        }
        if (savedRes.rule) {
          setRules(prev => [savedRes.rule!, ...prev.filter(r => r.id !== savedRes.rule!.id)]);
        }
      }

      if (parsed.status !== 'ok') {
        let nextRemainingLockedId: string | null = parsed.status === 'password_required' ? fileId : null;
        setFiles(prev => {
          const nextFiles = prev.map(f => (f.id === fileId ? { ...f, parsed } : f));
          if (parsed.status !== 'password_required') {
            nextRemainingLockedId = nextFiles.find(f => f.parsed?.status === 'password_required')?.id || null;
          }
          return nextFiles;
        });
        setPasswordModalFileId(nextRemainingLockedId);
        notifyToast(parsed.errorMessage || 'Senha inválida.', 'error');
        return false;
      }

      const unlockedPeers = new Map<string, ParsedCashFileResult>([[fileId, parsed]]);

      for (const peer of filesRef.current) {
        if (peer.id === fileId || peer.parsed?.status !== 'password_required' || !peer.arrayBuffer) continue;
        const peerParsed = await parseUploadedCashFile({
          fileName: peer.fileName,
          arrayBuffer: peer.arrayBuffer,
          password: effectivePassword,
          rulesConfig
        });
        if (activeTenantRef.current !== reqTenantId) return false;
        logCashFileParseResult({
          stage: 'password_unlock',
          fileName: peer.fileName,
          fileSizeBytes: peer.fileSizeBytes,
          parsed: peerParsed,
          tenantId: reqTenantId,
          passwordLength: effectivePassword.length
        });
        if (peerParsed.status === 'ok') {
          unlockedPeers.set(peer.id, peerParsed);
        }
      }

      const unlockedItems = filesRef.current
        .filter((f) => unlockedPeers.has(f.id))
        .map((f) => ({ ...f, parsed: unlockedPeers.get(f.id)! }));
      const remainingBase = filesRef.current.filter((f) => !unlockedPeers.has(f.id));
      const unlockFilter = filterIncomingCashFilesAgainstExisting(remainingBase, unlockedItems);

      setFiles(unlockFilter.nextFiles);
      filesRef.current = unlockFilter.nextFiles;
      const nextRemainingLockedId =
        unlockFilter.nextFiles.find((f) => f.parsed?.status === 'password_required')?.id || null;
      setPasswordModalFileId(nextRemainingLockedId);

      if (unlockFilter.rejectedDuplicates.length > 0) {
        notifyToast(
          `🚫 Arquivo duplicado recusado após desbloqueio: ${unlockFilter.rejectedDuplicates.map((d) => d.fileName).join(', ')} já existia na conferência.`,
          'warning'
        );
      }

      const unlockedList = unlockFilter.acceptedItems.map((it) => it.parsed).filter(Boolean);
      const inferredDate = unlockedList.map(p => p.periodStart || p.periodEnd).find(Boolean) || '';
      void applyRoutineLearning(unlockedList, inferredDate, reqTenantId).catch((learnErr) => {
        console.warn('[Conferência Caixa] Falha ao atualizar rotina após desbloqueio:', learnErr);
      });

      notifyToast(
        saveFixed
          ? `Arquivo "${target.fileName}" desbloqueado e senha fixa salva para os próximos envios!`
          : `Arquivo "${target.fileName}" desbloqueado com sucesso!`,
        'success'
      );
      return true;
    } catch (err: unknown) {
      if (activeTenantRef.current !== reqTenantId) return false;
      logCashUnexpectedError({
        action: 'desbloquear planilha protegida',
        err,
        tenantId: reqTenantId,
        context: { fileId, fileName: target.fileName, fileSizeBytes: target.fileSizeBytes }
      });
      notifyToast(extractCashErrorMessage(err, 'Erro inesperado ao desbloquear planilha.'), 'error');
      return false;
    } finally {
      if (activeTenantRef.current === reqTenantId) {
        setIsProcessingFiles(false);
      }
    }
  };

  const handleRemoveFile = (fileId: string) => {
    setFiles(prev => prev.filter(f => f.id !== fileId));
  };

  const handleResetNew = () => {
    resetAutoSaveTracking();
    if (tenantId && typeof window !== 'undefined') {
      if (activeSessionId) {
        clearPendingClosedPatchFromStorage(window.localStorage, tenantId, activeSessionId);
      }
      clearActiveCashDraftFromStorage(window.localStorage, tenantId);
    }
    setPasswordModalFileId(null);
    setActiveSessionId(null);
    setPdvApiSourceMeta(null);
    setFiles([]);
    setManualInputs({});
    setManualResolutions([]);
    setAiAnalysis(null);
    setSelectedMirrorKey(null);
    setGeneralDiffTab(null);
    setHealthRoadmapOpen(false);
    setAgendaModalState({ isOpen: false, draft: null, focusItemId: null, quickSettle: false, preferredBankIds: [] });
    setRejectedCrossDaySugIds([]);
    setAutoSaveState({ status: 'idle', lastSavedAt: null });
    setWorkbenchResetKey((k) => k + 1);
  };

  const handleLoadSession = async (sessionId: string) => {
    const reqTenantId = tenantId;
    if (!reqTenantId || isActionLocked) return;
    setBusySessionId(sessionId);
    try {
      const fullSession = await loadCashReconciliationSession(reqTenantId, sessionId);
      if (activeTenantRef.current !== reqTenantId) return;
      if (!fullSession) {
        notifyToast('Não foi possível carregar os detalhes completos deste fechamento.', 'error');
        return;
      }
      applyLoadedSession(fullSession);
      setViewMode('workspace');
    } catch (err: unknown) {
      if (activeTenantRef.current !== reqTenantId) return;
      logCashUnexpectedError({
        action: 'abrir sessão salva',
        err,
        tenantId: reqTenantId,
        context: { sessionId }
      });
      notifyToast(extractCashErrorMessage(err, 'Erro ao abrir sessão salva.'), 'error');
    } finally {
      if (activeTenantRef.current === reqTenantId) {
        setBusySessionId((prev) => (prev === sessionId ? null : prev));
      }
    }
  };

  const handleLoadSessionFromApi = async (
    record: PdvApiIngestSessionRecord,
    mode: 'open' | 'merge'
  ) => {
    if (mode === 'merge' && Array.isArray(record.parsedFilesSnapshot) && record.parsedFilesSnapshot.length > 0) {
      if (isActiveSessionClosedRef.current) {
        notifyToast(
          'O caixa aberto na tela já está fechado e protegido contra alterações. Clique em "Abrir Caixa" para visualizar os dados da API sem alterar este fechamento.',
          'error'
        );
        return;
      }

      const mergedRes = mergePdvApiParsedFiles(
        filesRef.current.map((f) => f.parsed),
        record.parsedFilesSnapshot
      );
      const nextItems: UploadedCashFileItem[] = (mergedRes.mergedFiles as ParsedCashFileResult[]).map((pf, idx) => {
        const existing = filesRef.current.find(
          (ex) => ex.fileName === pf.fileName && ex.parsed?.fileType === pf.fileType
        );
        return {
          id: existing?.id || `api_${Date.now()}_${idx}`,
          fileName: pf.fileName,
          fileSizeBytes: Number(pf.fileSizeBytes || existing?.fileSizeBytes || 0),
          parsed: pf
        };
      });
      if (!activeSessionIdRef.current && record.status === 'draft' && !record.closedAt) {
        setActiveSessionId(record.sessionId);
      }
      if (record.ingestedViaApi) {
        setPdvApiSourceMeta({
          cnpj: record.cnpj,
          filesCountFromApi: record.filesCountFromApi,
          lastIngestedAt: record.lastIngestedAt,
          mergedIntoDraftAt: new Date().toISOString()
        });
      }
      setFiles(nextItems);
      setViewMode('workspace');
      setPdvApiModalOpen(false);
      notifyToast(
        `Relatórios PDV do CNPJ ${formatCnpjMask(record.cnpj)} mesclados (+${mergedRes.addedCount} novo(s), ${mergedRes.replacedCount} atualizado(s), ${mergedRes.preservedBankCount} arquivo(s) bancário(s) preservado(s))!`,
        'success'
      );
      return;
    }

    setPdvApiModalOpen(false);
    await handleLoadSession(record.sessionId);
  };

  const handlePullPdvByCnpj = async () => {
    const reqTenantId = tenantId;
    if (!reqTenantId || isPullingFromPdv) return;

    if (!companyCnpj) {
      setPdvApiModalOpen(true);
      notifyToast(
        'Cadastre os 14 dígitos do CNPJ da loja na janela API PDV para consultar os arquivos automaticamente.',
        'info'
      );
      return;
    }

    setIsPullingFromPdv(true);
    try {
      const result = await fetchCashSessionsByCnpj({
        tenantId: reqTenantId,
        cnpj: companyCnpj,
        apiKey: pdvApiConfig.key,
        includeFiles: true
      });
      if (activeTenantRef.current !== reqTenantId) return;

      if (!result.records || result.records.length === 0) {
        setPdvApiModalOpen(true);
        notifyToast(
          `Nenhum envio localizado ainda para o CNPJ ${formatCnpjMask(companyCnpj)}. Confira a chave e exemplos em API PDV.`,
          'info'
        );
        return;
      }

      const activeDate = reconciliationResult?.referenceDate || '';
      const activeIsClosed = isActiveSessionClosedRef.current;
      const sameDayRecord =
        activeDate && !activeIsClosed
          ? result.records.find((r) => r.referenceDate === activeDate && Array.isArray(r.parsedFilesSnapshot) && r.parsedFilesSnapshot.length > 0)
          : null;
      const preferredDraft = result.records.find((r) => !r.closedAt && r.status === 'draft');
      const targetRecord = sameDayRecord || preferredDraft || result.records[0];

      if (!activeIsClosed && filesRef.current.length > 0 && sameDayRecord) {
        await handleLoadSessionFromApi(targetRecord, 'merge');
      } else {
        await handleLoadSessionFromApi(targetRecord, 'open');
        notifyToast(
          `Fechamento ${formatDateBr(targetRecord.referenceDate)} carregado pelo CNPJ ${formatCnpjMask(companyCnpj)}!`,
          'success'
        );
      }
    } catch (err: unknown) {
      if (activeTenantRef.current !== reqTenantId) return;
      notifyToast(extractCashErrorMessage(err, 'Erro ao consultar relatórios do PDV pelo CNPJ.'), 'error');
    } finally {
      if (activeTenantRef.current === reqTenantId) {
        setIsPullingFromPdv(false);
      }
    }
  };

  const handleApplyC6SyncToWorkspace = async (syncRes: C6RelSyncResponse) => {
    const reqTenantId = tenantId;
    if (!reqTenantId) return;
    if (isActiveSessionClosedRef.current) {
      notifyToast(
        'O caixa aberto na tela já está fechado e protegido. Clique em "Nova Conferência" para importar novos relatórios C6-Rel.',
        'warning'
      );
      return;
    }

    const converted = convertC6SyncPayloadToUploadedItems(syncRes, { rulesConfig }) as {
      uploadedItems: UploadedCashFileItem[];
      stats: {
        statementRows: number;
        pixRows: number;
        c6PayRows: number;
        chargebacksCount: number;
      };
    };

    const merged = mergeC6UploadedItemsIntoSessionFiles(
      filesRef.current,
      converted.uploadedItems
    ) as {
      files: UploadedCashFileItem[];
      addedCount: number;
      replacedCount: number;
    };

    setFiles(merged.files);
    filesRef.current = merged.files;
    if (viewModeRef.current === 'dashboard') {
      setViewMode('workspace');
    }

    const validIncoming = converted.uploadedItems
      .map((it) => it.parsed)
      .filter((pf) => pf && pf.status === 'ok');
    if (validIncoming.length > 0) {
      void applyRoutineLearning(validIncoming, syncRes.startDate, reqTenantId).catch(() => {});
    }

    const cbNotice =
      converted.stats.chargebacksCount > 0
        ? ` • 🚨 ${converted.stats.chargebacksCount} Chargeback(s)/Estorno(s) detectado(s)!`
        : '';
    notifyToast(
      `⚡ C6-Rel (${formatDateBr(syncRes.startDate)} → ${formatDateBr(syncRes.endDate)}): Extrato OFX (${converted.stats.statementRows} lanç., ${converted.stats.pixRows} PIX) + C6 Pay (${converted.stats.c6PayRows} vendas)${cbNotice}`,
      converted.stats.chargebacksCount > 0 ? 'warning' : 'success'
    );
  };

  const handleApplyC6EdiParsedToWorkspace = async (parsedFile: ParsedCashFileResult) => {
    if (isActiveSessionClosedRef.current) {
      notifyToast(
        'O caixa atual está fechado. Abra um rascunho ou clique em "Nova Conferência" antes de importar o arquivo EDI.',
        'warning'
      );
      return;
    }
    const incomingItem: UploadedCashFileItem = {
      id: `c6edi_${Date.now()}`,
      fileName: parsedFile.fileName,
      fileSizeBytes: Number(parsedFile.fileSizeBytes || JSON.stringify(parsedFile.rows || []).length),
      parsed: parsedFile
    };
    const dupCheck = filterIncomingCashFilesAgainstExisting(filesRef.current, [incomingItem]);
    if (dupCheck.rejectedDuplicates.length > 0) {
      notifyToast(
        `🚫 Relatório EDI duplicado recusado: "${parsedFile.fileName}" já está importado neste fechamento.`,
        'warning'
      );
      return;
    }
    const merged = mergeC6UploadedItemsIntoSessionFiles(filesRef.current, [incomingItem]) as {
      files: UploadedCashFileItem[];
    };
    const nextEdiFiles = sanitizeDuplicateUploadedCashFiles(merged.files).files;
    setFiles(nextEdiFiles);
    filesRef.current = nextEdiFiles;
    if (viewModeRef.current === 'dashboard') {
      setViewMode('workspace');
    }
    const cbCount = Array.isArray(parsedFile.summary?.ediChargebacks)
      ? parsedFile.summary.ediChargebacks.length
      : 0;
    notifyToast(
      `EDI PayGo/C6 Pay "${parsedFile.fileName}" adicionado ao caixa (${parsedFile.rows.length} vendas${cbCount > 0 ? ` e ${cbCount} chargeback(s)` : ''})!`,
      cbCount > 0 ? 'warning' : 'success'
    );
  };

  const handleTriggerC6Rel = async () => {
    const reqTenantId = tenantId;
    if (!reqTenantId || isSyncingC6) return;

    if (isActiveSessionClosedRef.current && viewModeRef.current === 'workspace') {
      notifyToast(
        'Este caixa já está fechado. Inicie uma "Nova Conferência" ou abra um rascunho para capturar relatórios C6-Rel.',
        'warning'
      );
      return;
    }

    if (!c6ReadyForOneClick) {
      setC6ModalState({ isOpen: true, initialTab: 'credentials' });
      notifyToast(
        'Configure o Certificado mTLS e Client ID do C6 Bank para capturar os relatórios em 1 clique!',
        'info'
      );
      return;
    }

    const refIso =
      reconciliationResultRef.current?.referenceDate ||
      activeDraftDate ||
      getTodayLocalIsoDate();
    const win = resolveC6RelSyncDateWindow(refIso) as { startDate: string; endDate: string };

    setIsSyncingC6(true);
    try {
      const syncRes = await syncC6BankReports({
        tenantId: reqTenantId,
        startDate: win.startDate,
        endDate: win.endDate,
        apiKey: pdvApiConfig.key
      });
      if (activeTenantRef.current !== reqTenantId) return;
      await handleApplyC6SyncToWorkspace(syncRes);
    } catch (err: unknown) {
      if (activeTenantRef.current !== reqTenantId) return;
      const errMsg = extractCashErrorMessage(err, 'Erro ao capturar relatórios C6-Rel.');
      notifyToast(errMsg, 'error');
      if (errMsg.includes('Deploy Server') || errMsg.toLowerCase().includes('credencia')) {
        setC6ModalState({ isOpen: true, initialTab: 'credentials' });
      }
    } finally {
      if (activeTenantRef.current === reqTenantId) {
        setIsSyncingC6(false);
      }
    }
  };

  const handleSaveSession = async (markClosed = false) => {
    const reqTenantId = tenantId;
    if (!reqTenantId || !reconciliationResult) return;
    if (autoSaveTimerRef.current !== null && typeof window !== 'undefined') {
      window.clearTimeout(autoSaveTimerRef.current);
      autoSaveTimerRef.current = null;
    }
    setIsSaving(true);
    try {
      const validParsed = files.map(f => f.parsed).filter(p => p && p.status === 'ok');
      const res = await saveCashReconciliationSession({
        tenantId: reqTenantId,
        userEmail: currentUserEmail || '',
        sessionId: activeSessionId,
        parsedFiles: files.map(f => ({ ...f.parsed, fileSizeBytes: f.fileSizeBytes })),
        result: reconciliationResult,
        manualInputs,
        manualResolutions,
        aiAnalysis,
        pdvApiSource: pdvApiSourceMetaRef.current,
        markClosed
      });
      if (activeTenantRef.current !== reqTenantId) return;

      if (markClosed) {
        closedSessionIdsRef.current.add(res.sessionId);
        setSessions((prev) =>
          prev.map((s) => (s.id === res.sessionId ? { ...s, closed_at: res.savedAt } : s))
        );
      } else {
        closedSessionIdsRef.current.delete(res.sessionId);
        setSessions((prev) =>
          prev.map((s) => (s.id === res.sessionId ? { ...s, closed_at: null } : s))
        );
      }
      biSessionsLoadedRef.current = false;

      const synced = buildCashDraftSyncSignature({
        activeSessionId: res.sessionId,
        files,
        manualInputs,
        manualResolutions,
        aiAnalysis
      });
      lastSyncedCloudSigRef.current = {
        sessionId: res.sessionId,
        filesSig: synced.filesSignature,
        resolutionsSig: synced.resolutionsSignature,
        stateSig: synced.stateSignature
      };
      autoSaveDirtyRef.current = false;
      baseCloudUpdatedAtRef.current = res.savedAt;
      localDraftEditedAtRef.current = res.savedAt;

      setActiveSessionId(res.sessionId);
      setSchemaMissing(res.schemaMissing);
      setAutoSaveState({
        status: res.schemaMissing ? 'local_only' : 'saved',
        lastSavedAt: res.savedAt
      });
      if (typeof window !== 'undefined') {
        clearPendingClosedPatchFromStorage(window.localStorage, reqTenantId, res.sessionId);
        if (markClosed) {
          clearActiveCashDraftFromStorage(window.localStorage, reqTenantId);
        } else {
          saveActiveCashDraftToStorage(window.localStorage, reqTenantId, {
            activeSessionId: res.sessionId,
            baseCloudUpdatedAt: res.savedAt,
            updatedAt: res.savedAt,
            files,
            manualInputs,
            manualResolutions,
            aiAnalysis,
            pendingCloudSync: false
          });
        }
      }
      await applyRoutineLearning(validParsed, reconciliationResult.referenceDate || '', reqTenantId);
      if (activeTenantRef.current !== reqTenantId) return;
      await loadTenantData();
      if (activeTenantRef.current !== reqTenantId) return;

      notifyToast(
        markClosed
          ? 'Conferência fechada e salva no histórico!'
          : res.schemaMissing
            ? 'Rascunho salvo localmente (execute DB_SETUP_CASH_RECONCILIATION.sql para sincronizar no Supabase).'
            : 'Rascunho salvo! Você pode sair da tela e continuar depois.',
        res.schemaMissing ? 'warning' : 'success'
      );
    } catch (err: unknown) {
      if (activeTenantRef.current !== reqTenantId) return;
      logCashUnexpectedError({
        action: markClosed ? 'fechar caixa' : 'salvar rascunho',
        err,
        tenantId: reqTenantId,
        context: { activeSessionId, filesCount: files.length }
      });
      notifyToast(`Erro ao salvar: ${extractCashErrorMessage(err)}`, 'error');
    } finally {
      if (activeTenantRef.current === reqTenantId) {
        setIsSaving(false);
      }
    }
  };

  const handleRecalculateCash = async () => {
    const reqTenantId = tenantId;
    if (!reqTenantId || isRecalculating) return;
    setIsRecalculating(true);
    try {
      let sourceFiles = filesRef.current;
      let validSourceParsed = sourceFiles
        .map((f) => f.parsed)
        .filter((p) => p && p.status === 'ok');

      if (validSourceParsed.length === 0 && activeSessionIdRef.current) {
        const fullSession = await loadCashReconciliationSession(reqTenantId, activeSessionIdRef.current);
        if (activeTenantRef.current !== reqTenantId) return;
        const snapFiles = Array.isArray(fullSession?.reconciled_summary?.parsedFilesSnapshot)
          ? (fullSession!.reconciled_summary!.parsedFilesSnapshot as ParsedCashFileResult[]).filter(
              (pf) => pf && pf.status === 'ok'
            )
          : [];
        if (snapFiles.length > 0) {
          sourceFiles = snapFiles.map((pf, idx) => ({
            id: `recalc_${Date.now()}_${idx}`,
            fileName: pf.fileName,
            fileSizeBytes: pf.fileSizeBytes,
            parsed: pf
          }));
          validSourceParsed = snapFiles;
        }
      }

      if (validSourceParsed.length === 0) {
        notifyToast('Nenhum relatório carregado para recalcular nesta conferência.', 'warning');
        return;
      }

      const prevHealth = reconciliationResult?.healthScore ?? null;
      const prevDiff = reconciliationResult?.diffTotalCents ?? null;

      const reprocessedParsed = reprocessParsedFilesForRecalculation(
        validSourceParsed,
        rulesConfig
      ) as ParsedCashFileResult[];

      let reIdx = 0;
      const nextFiles: UploadedCashFileItem[] = sourceFiles.map((f) => {
        if (f.parsed?.status === 'ok' && reprocessedParsed[reIdx]) {
          return { ...f, parsed: reprocessedParsed[reIdx++] };
        }
        return f;
      });

      const nextResult = runCashReconciliation({
        parsedFiles: reprocessedParsed,
        rulesConfig,
        manualInputs: manualInputsRef.current,
        manualResolutions: manualResolutionsRef.current,
        companyRoutineProfile: routineProfile,
        previousSessions: sessionsRef.current
      }) as CashReconciliationResult;

      setFiles(nextFiles);
      filesRef.current = nextFiles;
      setRecalculationNonce((n) => n + 1);

      const targetSessionId = activeSessionIdRef.current;
      if (targetSessionId) {
        setSessions((prev) =>
          prev.map((s) =>
            s.id === targetSessionId
              ? {
                  ...s,
                  health_score: nextResult.healthScore,
                  system_total_cents: nextResult.systemTotalCents,
                  real_total_cents: nextResult.realTotalCents,
                  diff_cents: nextResult.diffTotalCents
                }
              : s
          )
        );
      }

      await applyRoutineLearning(reprocessedParsed, nextResult.referenceDate || '', reqTenantId);
      if (activeTenantRef.current !== reqTenantId) return;

      autoSaveDirtyRef.current = true;
      persistLocalSafetySnapshot(true);
      void runBackgroundCloudSync();

      const signedNextDiff = `${nextResult.diffTotalCents > 0 ? '+' : ''}${formatCents(nextResult.diffTotalCents)}`;
      const changed =
        prevHealth !== null &&
        prevDiff !== null &&
        (prevHealth !== nextResult.healthScore || prevDiff !== nextResult.diffTotalCents);

      notifyToast(
        changed
          ? `Caixa recalculado sem reenviar arquivos! Saúde: ${prevHealth}% → ${nextResult.healthScore}% • Dif.: ${signedNextDiff}`
          : `Caixa recalculado com o motor atual (${reprocessedParsed.length} arquivo(s)): Saúde ${nextResult.healthScore}% • Dif.: ${signedNextDiff}`,
        'success'
      );
    } catch (err: unknown) {
      if (activeTenantRef.current !== reqTenantId) return;
      logCashUnexpectedError({
        action: 'recalcular caixa',
        err,
        tenantId: reqTenantId,
        context: { activeSessionId, filesCount: files.length }
      });
      notifyToast(extractCashErrorMessage(err, 'Erro ao recalcular caixa.'), 'error');
    } finally {
      if (activeTenantRef.current === reqTenantId) {
        setIsRecalculating(false);
      }
    }
  };

  const persistRoutineProfileChange = async (
    nextProfile: CompanyCashRoutineProfile,
    context: Record<string, unknown>,
    actionLabel: string,
    successMessage = 'Rotina da empresa atualizada!'
  ) => {
    const reqTenantId = tenantId;
    if (!reqTenantId) return;
    setLocalRoutineOverride(nextProfile);
    try {
      const savedRes = await saveCompanyCashRoutine(reqTenantId, nextProfile);
      if (activeTenantRef.current !== reqTenantId) return;
      if (savedRes.rule) {
        setRules((prev) => [savedRes.rule!, ...prev.filter((r) => r.id !== savedRes.rule!.id)]);
      }
      notifyToast(successMessage, 'success');
    } catch (err: unknown) {
      if (activeTenantRef.current !== reqTenantId) return;
      logCashUnexpectedError({
        action: actionLabel,
        err,
        tenantId: reqTenantId,
        context
      });
      notifyToast(extractCashErrorMessage(err, 'Erro ao atualizar rotina da empresa.'), 'error');
    }
  };

  const handleToggleRoutineBank = async (bankKey: string, enabled: boolean) => {
    const nextProfile = toggleRoutineBankExpected(routineProfile, bankKey, enabled) as CompanyCashRoutineProfile;
    await persistRoutineProfileChange(nextProfile, { bankKey, enabled }, 'atualizar rotina bancária da empresa');
  };

  const handleToggleRoutineReport = async (fileType: string, enabled: boolean) => {
    const nextProfile = toggleRoutineReportExpected(routineProfile, fileType, enabled) as CompanyCashRoutineProfile;
    await persistRoutineProfileChange(nextProfile, { fileType, enabled }, 'atualizar rotina de relatórios da empresa');
  };

  const effectiveReconciliationScope: CashReconciliationScope =
    reconciliationResult?.reconciliationScope ||
    manualInputs.reconciliationScope ||
    (routineProfile?.reconciliationScope === 'sales_only' || routineProfile?.reconciliationScope === 'full_cash'
      ? routineProfile.reconciliationScope
      : 'full_cash');

  const handleChangeReconciliationScope = useCallback(
    (nextScope: CashReconciliationScope) => {
      setManualInputs((prev) => ({
        ...prev,
        reconciliationScope: nextScope
      }));
      const nextProfile = setRoutineReconciliationScope(
        routineProfileRef.current,
        nextScope
      ) as CompanyCashRoutineProfile;
      void persistRoutineProfileChange(
        nextProfile,
        { reconciliationScope: nextScope },
        'atualizar foco de conciliação da empresa',
        nextScope === 'sales_only'
          ? 'Foco alterado para Conciliar Vendas (gaveta física opcional)!'
          : 'Foco alterado para Caixa Completo (incluindo gaveta física)!'
      );
    },
    []
  );

  const handleUpdateManualInputs = useCallback(
    (patch: Partial<CashManualInputs>) => {
      const touchesDrawerCount =
        patch.cashCountedCents !== undefined ||
        patch.cashDrawerZeroConfirmed !== undefined ||
        (patch.categoryRealOverrides !== undefined &&
          patch.categoryRealOverrides.saldo_dinheiro !==
            manualInputsRef.current.categoryRealOverrides?.saldo_dinheiro);

      setManualInputs((prev) => {
        const currentScope =
          reconciliationResultRef.current?.reconciliationScope ||
          prev.reconciliationScope ||
          (routineProfileRef.current?.reconciliationScope === 'sales_only' ? 'sales_only' : 'full_cash');
        const shouldPromoteToFullCash =
          touchesDrawerCount && currentScope === 'sales_only' && patch.reconciliationScope === undefined;

        return {
          ...prev,
          ...patch,
          ...(touchesDrawerCount ? { cashCountedTouched: true } : {}),
          ...(shouldPromoteToFullCash ? { reconciliationScope: 'full_cash' as CashReconciliationScope } : {})
        };
      });
    },
    []
  );

  const handleAddRoutineBank = async (bank: { bankCode: string; bankLabel: string; acctLast4?: string }) => {
    const bankCode = String(bank.bankCode || '').trim();
    const bankKey = bankCode ? `banco_${bankCode}` : `banco_${String(bank.bankLabel || 'ofx').toLowerCase().replace(/[^a-z0-9]+/g, '_')}`;
    const nextProfile = toggleRoutineBankExpected(routineProfile, bankKey, true, {
      bankCode,
      bankLabel: bank.bankLabel,
      acctLast4: bank.acctLast4 || ''
    }) as CompanyCashRoutineProfile;
    await persistRoutineProfileChange(
      nextProfile,
      { bankKey, acctLast4: bank.acctLast4 || '' },
      'salvar banco esperado na rotina da empresa',
      `${bank.bankLabel} salvo na rotina esperada da empresa!`
    );
  };

  const handleConfirmDeleteSession = async (sessionId: string) => {
    const reqTenantId = tenantId;
    if (!reqTenantId) return;
    setIsDeletingSession(true);
    try {
      await deleteCashReconciliationSession(reqTenantId, sessionId);
      if (activeTenantRef.current !== reqTenantId) return;
      closedSessionIdsRef.current.delete(sessionId);
      if (typeof window !== 'undefined') {
        clearPendingClosedPatchFromStorage(window.localStorage, reqTenantId, sessionId);
      }
      setSessions((prev) => prev.filter((s) => s.id !== sessionId));
      setBiSessions((prev) => prev.filter((s) => s.id !== sessionId));
      biSessionsLoadedRef.current = false;
      if (activeSessionId === sessionId) {
        handleResetNew();
        setViewMode('dashboard');
      }
      setDeleteTargetSession(null);
      logCashReconciliationEvent({
        level: 'info',
        message: 'Fechamento de caixa removido pela interface.',
        tenantId: reqTenantId,
        requiresAction: false,
        details: { action: 'ui_delete_session', sessionId }
      });
      notifyToast('Fechamento excluído com sucesso!', 'success');
    } catch (err: unknown) {
      if (activeTenantRef.current !== reqTenantId) return;
      logCashUnexpectedError({
        action: 'excluir fechamento de caixa',
        err,
        tenantId: reqTenantId,
        context: { sessionId }
      });
      notifyToast(extractCashErrorMessage(err, 'Erro ao excluir fechamento.'), 'error');
    } finally {
      if (activeTenantRef.current === reqTenantId) {
        setIsDeletingSession(false);
      }
    }
  };

  const buildWorkspaceSessionRow = (): CashSessionRow | null => {
    if (!activeSessionId) return null;
    if (activeSessionRow) return activeSessionRow;
    if (!reconciliationResult) return null;
    return {
      id: activeSessionId,
      tenant_id: tenantId,
      reference_date: reconciliationResult.referenceDate || new Date().toISOString().slice(0, 10),
      shift_label: manualInputs.shiftLabel || 'Diário',
      store_name: reconciliationResult.storeName || storeTenantName || null,
      operator_name: reconciliationResult.operatorName || null,
      status: reconciliationResult.status || 'draft',
      health_score: reconciliationResult.healthScore ?? 0,
      system_total_cents: reconciliationResult.systemTotalCents ?? 0,
      real_total_cents: reconciliationResult.realTotalCents ?? 0,
      diff_cents: reconciliationResult.diffTotalCents ?? 0,
      cash_drawer_counted_cents: manualInputs.cashCountedCents ?? null,
      cash_sangria_cents: reconciliationResult.cashDrawerSummary?.sangriaCents ?? 0,
      cash_notes: composeCashNotesWithForcedTag(
        manualInputs.notes || '',
        manualInputs.forcedBalanced,
        Number(reconciliationResult.rawHealthScore ?? reconciliationResult.healthScore ?? 0),
        Number(reconciliationResult.diffTotalCents || 0)
      ),
      reconciled_summary: {},
      closed_at: isActiveSessionClosed ? new Date().toISOString() : null
    };
  };

  const resolveExportPayload = async (sessionRow?: CashSessionRow | null): Promise<ResolvedExportPayload | null> => {
    const reqTenantId = tenantId;
    if (!sessionRow || (sessionRow.id === activeSessionId && reconciliationResult)) {
      if (!reconciliationResult) {
        notifyToast('Carregue os arquivos da conferência antes de exportar.', 'warning');
        return null;
      }
      const effectiveSession =
        activeSessionRow || sessionRow || (activeSessionId ? buildWorkspaceSessionRow() : null);
      const effectiveStoreName =
        reconciliationResult.storeName || effectiveSession?.store_name || storeTenantName || 'Empresa';
      return {
        session: effectiveSession,
        result: reconciliationResult,
        parsedFiles: validParsedFiles,
        storeName: effectiveStoreName,
        manualInputs,
        referenceDate: reconciliationResult.referenceDate || effectiveSession?.reference_date || '',
        operatorName: reconciliationResult.operatorName || effectiveSession?.operator_name || '',
        shiftLabel: manualInputs.shiftLabel || effectiveSession?.shift_label || 'Diário'
      };
    }

    if (!reqTenantId) return null;
    setBusySessionId(sessionRow.id);
    try {
      const fullSession = await loadCashReconciliationSession(reqTenantId, sessionRow.id);
      if (activeTenantRef.current !== reqTenantId) return null;
      if (!fullSession) {
        notifyToast('Não foi possível carregar os detalhes completos deste fechamento.', 'error');
        return null;
      }
      const snap = fullSession.reconciled_summary || {};
      const snapManualInputs: CashManualInputs = snap.manualInputs || {
        cashCountedCents: fullSession.cash_drawer_counted_cents,
        notes: fullSession.cash_notes || '',
        shiftLabel: fullSession.shift_label || 'Diário'
      };
      const snapResolutions: CashResolutionAction[] = Array.isArray(snap.manualResolutions)
        ? snap.manualResolutions
        : [];
      const validSnapshotFiles = Array.isArray(snap.parsedFilesSnapshot)
        ? snap.parsedFilesSnapshot.filter((pf) => pf && pf.status === 'ok')
        : [];

      const reconstructedResult =
        validSnapshotFiles.length > 0
          ? (runCashReconciliation({
              parsedFiles: validSnapshotFiles,
              rulesConfig: rulesConfigRef.current,
              manualInputs: snapManualInputs,
              manualResolutions: snapResolutions,
              companyRoutineProfile: routineProfileRef.current,
              previousSessions: sessionsRef.current
            }) as CashReconciliationResult)
          : null;

      const effectiveStoreName =
        reconstructedResult?.storeName || fullSession.store_name || storeTenantName || 'Empresa';

      return {
        session: fullSession,
        result: reconstructedResult,
        parsedFiles: validSnapshotFiles,
        storeName: effectiveStoreName,
        manualInputs: snapManualInputs,
        referenceDate: reconstructedResult?.referenceDate || fullSession.reference_date || '',
        operatorName: reconstructedResult?.operatorName || fullSession.operator_name || '',
        shiftLabel: snapManualInputs.shiftLabel || fullSession.shift_label || 'Diário'
      };
    } catch (err: unknown) {
      if (activeTenantRef.current !== reqTenantId) return null;
      logCashUnexpectedError({
        action: 'carregar dados para exportação',
        err,
        tenantId: reqTenantId,
        context: { sessionId: sessionRow.id }
      });
      notifyToast(extractCashErrorMessage(err, 'Erro ao carregar dados do fechamento.'), 'error');
      return null;
    } finally {
      if (activeTenantRef.current === reqTenantId) {
        setBusySessionId((prev) => (prev === sessionRow.id ? null : prev));
      }
    }
  };

  const persistWhatsappPhoneIfRequested = async (reqTenantId: string, phone: string) => {
    const saved = await upsertCashWhatsappNumber(reqTenantId, phone);
    if (activeTenantRef.current !== reqTenantId) return saved;
    setLocalSavedWhatsapp(saved.phone);
    if (saved.rule) {
      setRules((prev) => [saved.rule!, ...prev.filter((r) => r.id !== saved.rule!.id)]);
    }
    return saved;
  };

  const handleRequestBiSessions = useCallback(
    async (forceRefresh = false) => {
      const reqTenantId = tenantId;
      if (!reqTenantId) return;
      if (biSessionsLoadedRef.current && !forceRefresh) return;
      setIsLoadingBiSessions(true);
      setBiSessionsError(null);
      try {
        const res = await listCashSessionsForBi(reqTenantId, 60);
        if (activeTenantRef.current !== reqTenantId) return;
        setBiSessions(res.sessions);
        biSessionsLoadedRef.current = true;
      } catch (err: unknown) {
        if (activeTenantRef.current !== reqTenantId) return;
        setBiSessionsError(extractCashErrorMessage(err, 'Erro ao carregar histórico BI de caixas.'));
      } finally {
        if (activeTenantRef.current === reqTenantId) {
          setIsLoadingBiSessions(false);
        }
      }
    },
    [tenantId]
  );

  const handleTriggerWhatsappSend = async (sessionRow?: CashSessionRow | null, forceEditNumber = false) => {
    const reqTenantId = tenantId;
    if (!reqTenantId || isActionLocked) return;
    const payload = await resolveExportPayload(sessionRow);
    if (activeTenantRef.current !== reqTenantId || !payload) return;

    const summaryText = buildCashWhatsappSummaryMessage({
      result: payload.result,
      session: payload.session,
      parsedFiles: payload.parsedFiles,
      storeName: payload.storeName,
      manualInputs: payload.manualInputs
    }) as string;

    const dateBr = formatDateBr(payload.referenceDate) || 'Fechamento';
    const targetLabel = [dateBr, payload.operatorName, payload.shiftLabel].filter(Boolean).join(' • ');

    if (savedWhatsappPhone && !forceEditNumber) {
      setIsSendingWhatsapp(true);
      if (sessionRow?.id) setBusySessionId(sessionRow.id);
      try {
        const sent = await sendCashSummaryViaFoodNext({
          tenantId: reqTenantId,
          recipientPhone: savedWhatsappPhone,
          summaryText,
          storeName: payload.storeName
        });
        if (activeTenantRef.current !== reqTenantId) return;
        notifyToast(`Resumo enviado por WhatsApp (FoodNext) para ${sent.sentTo}!`, 'success');
      } catch (err: unknown) {
        if (activeTenantRef.current !== reqTenantId) return;
        notifyToast(extractCashErrorMessage(err, 'Erro ao enviar resumo pelo WhatsApp FoodNext.'), 'error');
      } finally {
        if (activeTenantRef.current === reqTenantId) {
          setIsSendingWhatsapp(false);
          if (sessionRow?.id) setBusySessionId((prev) => (prev === sessionRow.id ? null : prev));
        }
      }
      return;
    }

    setWhatsappModalState({
      targetLabel,
      summaryText,
      storeName: payload.storeName,
      sessionId: payload.session?.id || activeSessionId || null,
      allowEditNumber: true,
      saveOnly: false
    });
  };

  const handleOpenWhatsappNumberEditor = () => {
    if (!tenantId) return;
    setWhatsappModalState({
      targetLabel: 'Número WhatsApp padrão desta empresa',
      summaryText: '',
      storeName: storeTenantName || 'Empresa',
      sessionId: null,
      allowEditNumber: true,
      saveOnly: true
    });
  };

  const handleSubmitWhatsappModal = async (phone: string, saveFixed: boolean) => {
    const reqTenantId = tenantId;
    const modalSnapshot = whatsappModalState;
    if (!reqTenantId || !modalSnapshot) return;
    setIsSendingWhatsapp(true);
    try {
      if (modalSnapshot.saveOnly || !modalSnapshot.summaryText.trim()) {
        const saved = await persistWhatsappPhoneIfRequested(reqTenantId, phone);
        if (activeTenantRef.current !== reqTenantId) return;
        logCashReconciliationEvent({
          level: 'info',
          message: 'Número padrão de WhatsApp salvo para futuros envios de fechamento.',
          tenantId: reqTenantId,
          requiresAction: false,
          details: { action: 'whatsapp_number_saved', phone: saved.phone }
        });
        setWhatsappModalState(null);
        notifyToast('Número padrão de WhatsApp salvo com sucesso!', 'success');
        return;
      }

      const sent = await sendCashSummaryViaFoodNext({
        tenantId: reqTenantId,
        recipientPhone: phone,
        summaryText: modalSnapshot.summaryText,
        storeName: modalSnapshot.storeName
      });
      if (activeTenantRef.current !== reqTenantId) return;

      if (saveFixed) {
        await persistWhatsappPhoneIfRequested(reqTenantId, phone);
        if (activeTenantRef.current !== reqTenantId) return;
      }

      setWhatsappModalState(null);
      notifyToast(
        saveFixed
          ? `Resumo enviado por WhatsApp (FoodNext) para ${sent.sentTo} e número salvo!`
          : `Resumo enviado por WhatsApp (FoodNext) para ${sent.sentTo}!`,
        'success'
      );
    } catch (err: unknown) {
      if (activeTenantRef.current !== reqTenantId) return;
      notifyToast(extractCashErrorMessage(err, 'Erro ao enviar resumo pelo WhatsApp FoodNext.'), 'error');
    } finally {
      if (activeTenantRef.current === reqTenantId) {
        setIsSendingWhatsapp(false);
      }
    }
  };

  const handleExportPdf = async (sessionRow?: CashSessionRow | null) => {
    if (typeof document === 'undefined' || isActionLocked) return;
    const reqTenantId = tenantId;
    setIsExportingPdf(true);
    try {
      const payload = await resolveExportPayload(sessionRow);
      if (activeTenantRef.current !== reqTenantId || !payload) return;

      const html = buildCashPdfReportHtml({
        result: payload.result,
        session: payload.session,
        parsedFiles: payload.parsedFiles,
        storeName: payload.storeName,
        manualInputs: payload.manualInputs
      }) as string;

      pdfCleanupRef.current?.();

      const iframe = document.createElement('iframe');
      iframe.setAttribute('aria-hidden', 'true');
      iframe.style.position = 'fixed';
      iframe.style.right = '0';
      iframe.style.bottom = '0';
      iframe.style.width = '0';
      iframe.style.height = '0';
      iframe.style.border = '0';
      iframe.style.opacity = '0';
      iframe.style.pointerEvents = 'none';

      let cleaned = false;
      let fallbackTimer = 0;
      const cleanup = () => {
        if (cleaned) return;
        cleaned = true;
        window.clearTimeout(fallbackTimer);
        if (pdfCleanupRef.current === cleanup) {
          pdfCleanupRef.current = null;
        }
        iframe.remove();
      };
      pdfCleanupRef.current = cleanup;
      fallbackTimer = window.setTimeout(cleanup, 60_000);

      iframe.onerror = cleanup;
      iframe.onload = () => {
        try {
          const win = iframe.contentWindow;
          if (!win) {
            cleanup();
            return;
          }
          win.addEventListener('afterprint', cleanup, { once: true });
          window.setTimeout(() => {
            if (cleaned) return;
            try {
              win.focus();
              win.print();
            } catch (printErr: unknown) {
              if (activeTenantRef.current === reqTenantId) {
                logCashUnexpectedError({
                  action: 'imprimir relatório PDF A4',
                  err: printErr,
                  tenantId: reqTenantId,
                  context: { sessionId: payload.session?.id || activeSessionId || null }
                });
                notifyToast('Não foi possível abrir a janela de impressão do PDF.', 'error');
              }
              cleanup();
            }
          }, 120);
        } catch (onloadErr: unknown) {
          if (activeTenantRef.current === reqTenantId) {
            logCashUnexpectedError({
              action: 'preparar impressão do relatório PDF A4',
              err: onloadErr,
              tenantId: reqTenantId,
              context: { sessionId: payload.session?.id || activeSessionId || null }
            });
          }
          cleanup();
        }
      };

      iframe.srcdoc = html;
      document.body.appendChild(iframe);

      logCashReconciliationEvent({
        level: 'info',
        message: `Relatório PDF A4 preparado para impressão (${formatDateBr(payload.referenceDate) || 'atual'}).`,
        tenantId: reqTenantId,
        requiresAction: false,
        details: {
          action: 'export_pdf',
          sessionId: payload.session?.id || activeSessionId || null,
          referenceDate: payload.referenceDate || null
        }
      });
    } catch (err: unknown) {
      if (activeTenantRef.current !== reqTenantId) return;
      logCashUnexpectedError({
        action: 'gerar relatório PDF A4',
        err,
        tenantId: reqTenantId,
        context: { sessionId: sessionRow?.id || activeSessionId || null }
      });
      notifyToast(extractCashErrorMessage(err, 'Erro ao gerar relatório PDF.'), 'error');
    } finally {
      if (activeTenantRef.current === reqTenantId) {
        setIsExportingPdf(false);
      }
    }
  };

  const handleRunAiAnalysis = async (question?: string) => {
    const reqTenantId = tenantId;
    if (!reconciliationResult) return;
    setIsAnalyzingAi(true);
    try {
      const parseErrors = files.map(f => f.parsed).filter(p => p && p.status !== 'ok');
      const analysis = await geminiService.analyzeCashReconciliationIssues({
        reconciliation: reconciliationResult,
        parseErrors,
        rulesConfig,
        userQuestion: question
      });
      if (activeTenantRef.current !== reqTenantId) return;
      setAiAnalysis(analysis);
      notifyToast('Auditoria com IA concluída!', 'success');
    } catch (err: unknown) {
      if (activeTenantRef.current !== reqTenantId) return;
      logCashUnexpectedError({
        action: 'consultar Auditor IA',
        err,
        tenantId: reqTenantId,
        context: { questionLength: question?.length || 0 }
      });
      notifyToast(extractCashErrorMessage(err, 'Erro ao consultar IA.'), 'error');
    } finally {
      if (activeTenantRef.current === reqTenantId) {
        setIsAnalyzingAi(false);
      }
    }
  };

  const hasActiveDraft = files.length > 0 && !isActiveSessionClosed;

  return (
    <div className="flex-1 h-full overflow-y-auto overflow-x-hidden bg-[#f0f2f5] dark:bg-[#111b21] text-slate-900 dark:text-[#e9edef]">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 py-4 sm:py-6 space-y-5">
        {/* Header */}
        <div className="space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3 shrink-0 max-w-full">
              {outlet.setShowMainSidebar && (
                <button
                  type="button"
                  onClick={() => outlet.setShowMainSidebar?.(!outlet.showMainSidebar)}
                  className={`px-2.5 py-2 min-h-[40px] rounded-xl border text-xs font-bold inline-flex items-center gap-1.5 active:scale-95 transition-all shrink-0 ${
                    outlet.showMainSidebar
                      ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-700 dark:text-emerald-300'
                      : 'bg-white dark:bg-[#202c33] border-slate-200 dark:border-[#2a3942] text-slate-700 dark:text-[#e9edef] hover:border-[#00a884]'
                  }`}
                  title={outlet.showMainSidebar ? 'Fechar menu lateral' : 'Abrir menu lateral'}
                >
                  {outlet.showMainSidebar ? <PanelLeftClose size={16} /> : <PanelLeftOpen size={16} />}
                  <span className="hidden sm:inline">{outlet.showMainSidebar ? 'Fechar Menu' : 'Abrir Menu'}</span>
                </button>
              )}
              <div className="w-10 h-10 rounded-2xl bg-gradient-to-br from-[#00a884] to-emerald-600 text-white flex items-center justify-center shadow-md shrink-0">
                <Scale size={20} />
              </div>
              <div className="shrink-0 max-w-full">
                <div className="flex flex-wrap items-center gap-2">
                  <h1 className="text-lg sm:text-xl font-black tracking-tight whitespace-nowrap shrink-0">
                    Conferência Caixa
                  </h1>
                  {!reconciliationResult && activeDraftDate && viewMode === 'workspace' && (
                    <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-[#00a884]/15 border border-[#00a884]/40 text-xs font-black text-[#008f6f] dark:text-[#00e5a8] whitespace-nowrap shrink-0">
                      <Calendar size={12} />
                      Rascunho: {formatDateHeaderBadge(activeDraftDate, activeDraftDate)}
                    </span>
                  )}
                </div>
                {(viewMode === 'dashboard' || !reconciliationResult) && (
                  <p className="text-xs text-slate-500 dark:text-[#8696a0] max-w-[calc(100vw-9.5rem)] sm:max-w-md leading-snug">
                    Conciliação automática PDV × Bancos × Maquininhas com Fórmula 1 e Auditor IA
                  </p>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2 ml-auto">
              {viewMode === 'workspace' && (
                <>
                  <div
                    role="group"
                    aria-label="Foco da conciliação"
                    className="inline-flex items-center p-1 rounded-xl border border-slate-200 dark:border-[#2a3942] bg-white/90 dark:bg-[#202c33]/90 shadow-sm shrink-0"
                  >
                    <button
                      type="button"
                      onClick={() => handleChangeReconciliationScope('sales_only')}
                      className={`px-2.5 sm:px-3 py-1.5 min-h-[32px] rounded-lg text-xs font-black inline-flex items-center gap-1.5 transition-all active:scale-95 ${
                        effectiveReconciliationScope === 'sales_only'
                          ? 'bg-indigo-600 text-white shadow-sm'
                          : 'text-slate-600 dark:text-[#aebac1] hover:text-slate-900 dark:hover:text-white'
                      }`}
                      title="Conciliar apenas as vendas (PDV × Maquininhas/PIX), sem exigir contagem física da gaveta"
                    >
                      <span>💳 Conciliar Vendas</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleChangeReconciliationScope('full_cash')}
                      className={`px-2.5 sm:px-3 py-1.5 min-h-[32px] rounded-lg text-xs font-black inline-flex items-center gap-1.5 transition-all active:scale-95 ${
                        effectiveReconciliationScope === 'full_cash'
                          ? 'bg-emerald-600 text-white shadow-sm'
                          : 'text-slate-600 dark:text-[#aebac1] hover:text-slate-900 dark:hover:text-white'
                      }`}
                      title="Fechamento completo incluindo contagem física de dinheiro na gaveta, fundo e sangrias"
                    >
                      <span>💵 Caixa Completo</span>
                    </button>
                  </div>

                  <div
                    role="group"
                    aria-label="Modo de visualização da conferência"
                    className="inline-flex items-center p-1 rounded-xl border border-slate-200 dark:border-[#2a3942] bg-white/90 dark:bg-[#202c33]/90 shadow-sm shrink-0"
                  >
                    <button
                      type="button"
                      onClick={() => handleChangeWorkspaceDisplayMode('summary')}
                      className={`px-3 py-1.5 min-h-[32px] rounded-lg text-xs font-black inline-flex items-center gap-1.5 transition-all active:scale-95 ${
                        workspaceDisplayMode === 'summary'
                          ? 'bg-[#00a884] text-white shadow-sm'
                          : 'text-slate-600 dark:text-[#aebac1] hover:text-slate-900 dark:hover:text-white'
                      }`}
                      title="Tela limpa focada em ver se o caixa bateu e o que precisa resolver agora"
                    >
                      <Zap size={13} />
                      Resumido
                    </button>
                    <button
                      type="button"
                      onClick={() => handleChangeWorkspaceDisplayMode('detailed')}
                      className={`px-3 py-1.5 min-h-[32px] rounded-lg text-xs font-black inline-flex items-center gap-1.5 transition-all active:scale-95 ${
                        workspaceDisplayMode === 'detailed'
                          ? 'bg-[#00a884] text-white shadow-sm'
                          : 'text-slate-600 dark:text-[#aebac1] hover:text-slate-900 dark:hover:text-white'
                      }`}
                      title="Análise minuciosa completa com pedidos PDV, espelho, taxas e Fórmula 1"
                    >
                      <Microscope size={13} />
                      Detalhado
                    </button>
                  </div>
                </>
              )}

              {sessions.length > 0 && (
                <div
                  className={`relative inline-flex items-center gap-1.5 bg-white dark:bg-[#202c33] border border-slate-200 dark:border-[#2a3942] hover:border-[#00a884] rounded-xl px-3 py-2 min-h-[44px] sm:min-h-[40px] text-xs font-bold text-slate-700 dark:text-[#e9edef] transition-all shrink-0 ${
                    isActionLocked ? 'opacity-50 pointer-events-none' : ''
                  }`}
                  title="Trocar para outro fechamento ou rascunho salvo"
                >
                  <History size={14} className="text-[#00a884] shrink-0" />
                  <span className="whitespace-nowrap">Trocar Caixa ({sessions.length})</span>
                  <ChevronDown size={13} className="text-slate-400 shrink-0" />
                  <select
                    value={activeSessionId || ''}
                    disabled={isActionLocked}
                    aria-label="Histórico de fechamentos"
                    onChange={(e) => {
                      if (e.target.value) void handleLoadSession(e.target.value);
                      else handleResetNew();
                    }}
                    className="absolute inset-0 w-full h-full opacity-0 cursor-pointer disabled:cursor-not-allowed bg-white dark:bg-[#202c33] text-slate-900 dark:text-[#e9edef]"
                  >
                    <option value="" className="dark:bg-[#202c33]">Histórico ({sessions.length})...</option>
                    {sessions.map((s) => {
                      const isSameDayDuplicate = (sessionDateCounts.get(s.reference_date) || 0) > 1;
                      const timeHm = isSameDayDuplicate ? formatCreatedTimeHm(s.created_at) : '';
                      const operatorOrShift = isSameDayDuplicate
                        ? [s.operator_name?.trim(), s.shift_label?.trim()].filter(Boolean).join(' / ')
                        : '';
                      const duplicateMeta = [timeHm, operatorOrShift].filter(Boolean).join(' • ');
                      const isForced = parseForcedCashMetaFromSession(s).isForced;
                      return (
                        <option key={s.id} value={s.id} className="dark:bg-[#202c33]">
                          {formatDateBr(s.reference_date)}
                          {duplicateMeta ? ` (${duplicateMeta})` : ''} • {s.health_score}%{isForced ? ' ⚡FORÇADO' : ''} • {formatCents(s.diff_cents)}
                          {!s.closed_at ? ' (Rascunho)' : ''}
                        </option>
                      );
                    })}
                  </select>
                </div>
              )}

              <CashHeaderActionsMenu
                viewMode={viewMode}
                hasReconciliationResult={Boolean(reconciliationResult)}
                hasSavedSession={Boolean(activeSessionId)}
                isSaving={isSaving}
                isActionLocked={isActionLocked}
                isSyncingC6={isSyncingC6}
                isRecalculating={isRecalculating}
                isSendingWhatsapp={isSendingWhatsapp}
                isExportingPdf={isExportingPdf}
                isDeletingSession={isDeletingSession}
                pdvApiEnabled={pdvApiConfig.enabled}
                c6ReadyForOneClick={c6ReadyForOneClick}
                trainingProgress={trainingProgressBadge}
                agendaSummary={{
                  openCount: agendaSummary.openCount,
                  urgency: agendaSummary.urgency
                }}
                closeSignal={`${workspaceDisplayMode}:${viewMode}`}
                onOpenPdvApiModal={() => setPdvApiModalOpen(true)}
                onTriggerC6Rel={() => void handleTriggerC6Rel()}
                onOpenC6RelSettings={() => setC6ModalState({ isOpen: true, initialTab: 'credentials' })}
                onOpenTraining={() => setTrainingOpen(true)}
                onOpenAgenda={() => setAgendaModalState({ isOpen: true })}
                onToggleBankSettlements={() =>
                  setViewMode((prev) =>
                    prev === 'settlements'
                      ? reconciliationResult
                        ? 'workspace'
                        : 'dashboard'
                      : 'settlements'
                  )
                }
                onToggleErpView={() =>
                  setViewMode((prev) =>
                    prev === 'erp'
                      ? reconciliationResult
                        ? 'workspace'
                        : 'dashboard'
                      : 'erp'
                  )
                }
                onRecalculate={() => void handleRecalculateCash()}
                onSendWhatsapp={() => void handleTriggerWhatsappSend(activeSessionRow)}
                onExportPdf={() => void handleExportPdf(activeSessionRow)}
                onNewConference={() => {
                  handleResetNew();
                  setViewMode('workspace');
                }}
                onDeleteSession={() => {
                  const target = buildWorkspaceSessionRow();
                  if (target) setDeleteTargetSession(target);
                }}
              />

              {viewMode === 'workspace' && (
                <button
                  type="button"
                  onClick={() => setViewMode('dashboard')}
                  className="px-3 py-2 min-h-[44px] sm:min-h-[40px] rounded-xl bg-white dark:bg-[#202c33] border border-slate-200 dark:border-[#2a3942] hover:border-[#00a884] text-xs font-bold flex items-center gap-1.5 active:scale-95 transition-all shrink-0"
                  title="Voltar ao Painel Executivo"
                >
                  <ArrowLeft size={14} />
                  <span className="hidden sm:inline">Voltar ao Dashboard</span>
                  <span className="sm:hidden">Dashboard</span>
                </button>
              )}
            </div>
          </div>

          {viewMode === 'workspace' && reconciliationResult && (
            <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
              <div className="flex flex-wrap items-center gap-2">
                <span
                  className={`px-2.5 py-1 rounded-xl border text-[11px] font-bold ${
                    !activeSessionId
                      ? 'border-amber-500/35 bg-amber-500/10 text-amber-700 dark:text-amber-300'
                      : !isActiveSessionClosed
                        ? 'border-cyan-500/35 bg-cyan-500/10 text-cyan-700 dark:text-cyan-300'
                        : 'border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                  }`}
                  title={
                    !activeSessionId
                      ? 'Este rascunho já está protegido localmente e será enviado automaticamente para a nuvem'
                      : !isActiveSessionClosed
                        ? 'Sessão em rascunho sincronizada automaticamente no banco de dados'
                        : 'Conferência fechada no banco de dados (ajustes também são salvos automaticamente)'
                  }
                >
                  {!activeSessionId
                    ? 'Rascunho Local'
                    : !isActiveSessionClosed
                      ? 'Rascunho na Nuvem'
                      : 'Fechado'}
                </span>
                {autoSaveState.status === 'error' ? (
                  <button
                    type="button"
                    onClick={() => void runBackgroundCloudSync()}
                    title={autoSaveState.errorMessage || 'Falha ao enviar para a nuvem (dados protegidos localmente). Clique para tentar novamente.'}
                    className="px-2.5 py-1 rounded-xl border border-rose-500/40 bg-rose-500/10 hover:bg-rose-500/20 text-rose-700 dark:text-rose-300 text-[11px] font-bold flex items-center gap-1.5 transition-all"
                  >
                    <AlertCircle size={12} />
                    <span>Salvo Local • Reenviar</span>
                    <RefreshCw size={11} />
                  </button>
                ) : autoSaveState.status === 'saving' || autoSaveState.status === 'pending' ? (
                  <span
                    className="px-2.5 py-1 rounded-xl border border-amber-500/35 bg-amber-500/10 text-amber-700 dark:text-amber-300 text-[11px] font-bold flex items-center gap-1.5"
                    title="Suas alterações já estão gravadas localmente e sendo sincronizadas na nuvem automaticamente"
                  >
                    <Loader2 size={12} className="animate-spin" />
                    Salvando automático...
                  </span>
                ) : autoSaveState.status === 'local_only' ? (
                  <span
                    className="px-2.5 py-1 rounded-xl border border-amber-500/35 bg-amber-500/10 text-amber-700 dark:text-amber-300 text-[11px] font-bold flex items-center gap-1.5"
                    title="Auto-save ativo no armazenamento local"
                  >
                    <Cloud size={12} />
                    Salvo local
                  </span>
                ) : autoSaveState.status === 'saved' ? (
                  <span
                    className="px-2.5 py-1 rounded-xl border border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 text-[11px] font-bold flex items-center gap-1.5"
                    title="Sincronização automática ativa no navegador e na nuvem"
                  >
                    <Cloud size={12} />
                    Salvo automático{formatCreatedTimeHm(autoSaveState.lastSavedAt) ? ` às ${formatCreatedTimeHm(autoSaveState.lastSavedAt)}` : ''}
                  </span>
                ) : null}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {(detectedPosTerminals.length > 0 || Object.keys(posNicknamesMap).length > 0) && (
                  <button
                    type="button"
                    onClick={() => handleOpenPosNicknameModal(detectedPosTerminals[0]?.code || '')}
                    title="Identificar maquininhas por código PDC (ex.: POS 01, POS 02)"
                    className="px-3 py-2 min-h-[38px] rounded-xl border border-cyan-500/35 bg-cyan-500/10 hover:bg-cyan-500/20 text-cyan-700 dark:text-cyan-300 text-xs font-black flex items-center gap-1.5 active:scale-95 transition-all"
                  >
                    🏷️ Maquininhas PDC ({detectedPosTerminals.length || Object.keys(posNicknamesMap).length})
                  </button>
                )}
                <button
                  type="button"
                  disabled={isSaving}
                  onClick={() => void handleSaveSession(false)}
                  title="Salvar rascunho no banco de dados (Supabase)"
                  className="px-3 py-2 min-h-[38px] rounded-xl bg-slate-800 dark:bg-[#2a3942] hover:opacity-90 disabled:opacity-50 text-white text-xs font-bold flex items-center gap-1.5 active:scale-95 transition-all"
                >
                  <Save size={14} /> Salvar Rascunho
                </button>
                <button
                  type="button"
                  disabled={isSaving}
                  onClick={() => void handleSaveSession(true)}
                  className="px-3.5 py-2 min-h-[38px] rounded-xl bg-[#00a884] hover:bg-[#008f6f] disabled:opacity-50 text-white text-xs font-bold flex items-center gap-1.5 shadow-sm active:scale-95 transition-all"
                >
                  <CheckCheck size={14} /> Fechar Caixa
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Banner caso o SQL ainda não tenha sido aplicado no Supabase */}
        {schemaMissing && (
          <div className="rounded-2xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-2 text-amber-800 dark:text-amber-300">
              <Database size={16} className="shrink-0" />
              <span>
                As tabelas do módulo ainda não foram criadas no Supabase remoto — suas conferências estão funcionando e sendo salvas localmente. Execute <code>DB_SETUP_CASH_RECONCILIATION.sql</code> no SQL Editor do Supabase para ativar o histórico na nuvem.
              </span>
            </div>
            <button
              type="button"
              onClick={() => {
                navigator.clipboard.writeText(buildCashReconciliationMigrationSql());
                notifyToast('SQL de criação das tabelas copiado para a área de transferência!', 'success');
              }}
              className="px-3 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-600 text-white font-bold flex items-center gap-1.5 shrink-0"
            >
              <Copy size={13} /> Copiar SQL
            </button>
          </div>
        )}

        {(() => {
          const handleSaveAgendaItems = async (nextItems: CashPendingAgendaItem[]) => {
            const reqTenantId = tenantId;
            if (!reqTenantId) return;
            setLocalAgendaOverride(nextItems);
            const saved = await saveCompanyCashAgenda(reqTenantId, nextItems);
            if (activeTenantRef.current !== reqTenantId) return;
            setLocalAgendaOverride(saved.items);
            if (saved.rule) {
              setRules((prev) => [saved.rule!, ...prev.filter((r) => r.id !== saved.rule!.id)]);
            }
            notifyToast('Agenda de pendências atualizada!', 'success');
          };

          const handleScheduleAgendaFromItem = (item: CashReconciliationItem) => {
            const existing = findExistingWaitingAgendaItem(agendaItems, {
              tenantId,
              kind: 'payment_awaiting',
              sourceItemId: item.id,
              originDate: item.dateStr || reconciliationResult?.referenceDate || '',
              amountCents: Number(item.amountCents || 0),
              title: item.description || `${String(item.category || '').toUpperCase()} ${item.referenceCode || ''}`
            }) as CashPendingAgendaItem | null;

            if (existing) {
              setAgendaModalState({
                isOpen: true,
                draft: null,
                focusItemId: existing.id,
                quickSettle: false
              });
              notifyToast('Esta venda já está na Agenda Financeira! Abrindo o registro existente.', 'info');
              return;
            }

            setAgendaModalState({
              isOpen: true,
              draft: {
                kind: 'payment_awaiting',
                amountCents: Number(item.amountCents || 0),
                originDate: item.dateStr || reconciliationResult?.referenceDate || '',
                title: item.description || `${String(item.category || '').toUpperCase()} ${item.referenceCode || ''}`,
                description: `Falha no pagamento (${String(item.category || '').toUpperCase()} às ${item.timeStr || '-'}) — venda deixada em espera até o cliente realizar o pagamento.`,
                customerOrSupplier: item.metadata?.debtorName || '',
                operatorName: item.operatorName || reconciliationResult?.operatorName || '',
                sourceSessionId: activeSessionId,
                sourceItemId: item.id,
                sourceCategory: item.category
              },
              focusItemId: null,
              quickSettle: false
            });
          };

          const handleSettleCrossDayAgendaMatch = (agendaItem: CashPendingAgendaItem, bankItem?: CashReconciliationItem) => {
            setAgendaModalState({
              isOpen: true,
              draft: null,
              focusItemId: agendaItem.id,
              quickSettle: true,
              preferredBankIds: bankItem?.id ? [bankItem.id] : []
            });
          };

          const openAgendaAt = (focusItemId?: string, quickSettle?: boolean, preferredBankIds?: string[]) => {
            setAgendaModalState({
              isOpen: true,
              draft: null,
              focusItemId: focusItemId || null,
              quickSettle: Boolean(quickSettle),
              preferredBankIds: preferredBankIds || []
            });
          };

          const handleConfirmCrossDaySuggestion = (sug: CrossDayAgendaSuggestion) => {
            const targetIds = sug.realItems.map((r) => r.id).filter(Boolean);
            const firstMethod = sug.realItems[0]?.category === 'cartao' ? 'cartao' : 'pix';
            const refDate = reconciliationResult?.referenceDate || getTodayLocalIsoDate();
            const isPartial = sug.matchType === 'partial_cross_day';
            const settled = settleCashAgendaItem(sug.agendaItem, {
              resolvedDate: refDate,
              resolvedMethod: firstMethod,
              resolvedSessionId: activeSessionId || null,
              resolvedBankItemId: targetIds[0] || null,
              resolvedBankItemIds: targetIds,
              resolvedReceiptNumber: sug.realItems[0]?.referenceCode || '',
              resolvedNotes: isPartial
                ? `Abatimento parcial (${formatCents(sug.deductAmountCents ?? sug.agendaItem.amountCents)}) em ${sug.realItems.map((r) => `${r.source.toUpperCase()} ${formatCents(sug.fullReceiptAmountCents ?? r.amountCents)}`).join(' + ')}`
                : `Conciliado com ${sug.realItems.map((r) => `${r.source.toUpperCase()} ${formatCents(r.amountCents)}`).join(' + ')}`
            }) as CashPendingAgendaItem;

            void handleSaveAgendaItems(agendaItems.map((it) => (it.id === settled.id ? settled : it)));
            if (targetIds.length > 0) {
              const resolutionAction = buildAgendaSettlementManualResolution({
                agendaItem: sug.agendaItem,
                settledItem: settled,
                selectedRealItems: sug.realItems,
                deductMode: isPartial ? 'partial' : 'full',
                deductAmountCents: sug.deductAmountCents ?? sug.agendaItem.amountCents
              }) as CashResolutionAction;

              setManualResolutions((prev) => [
                ...prev.filter((r) => !(r.agendaItemId && r.agendaItemId === settled.id)),
                resolutionAction
              ]);
            }
            notifyToast(
              isPartial
                ? `Abatimento parcial (${formatCents(sug.deductAmountCents ?? sug.agendaItem.amountCents)}) aplicado! A venda de hoje foi preservada no caixa.`
                : `Quitação confirmada! "${sug.agendaItem.title}" baixada da Agenda e recebimento abatido das sobras.`,
              'success'
            );
          };

          const handleEditCrossDaySuggestion = (sug: CrossDayAgendaSuggestion) => {
            openAgendaAt(
              sug.agendaItem.id,
              true,
              sug.realItems.map((r) => r.id)
            );
          };

          const handleRejectCrossDaySuggestion = (sugId: string) => {
            setRejectedCrossDaySugIds((prev) => (prev.includes(sugId) ? prev : [...prev, sugId]));
            notifyToast('Sugestão cross-dias ocultada nesta sessão (pendência mantida na Agenda).', 'info');
          };

          return (
            <>
              {viewMode === 'erp' ? (
                <CashErpManagementView
                  tenantId={tenantId}
                  companyName={reconciliationResult?.storeName || storeTenantName || undefined}
                  companyCnpj={companyCnpj}
                  pdvApiKey={pdvApiConfig.key}
                  sessions={sessions}
                  onBack={() => setViewMode(reconciliationResult ? 'workspace' : 'dashboard')}
                  onOpenPdvApiModal={() => setPdvApiModalOpen(true)}
                  notifyToast={(msg, type) => notifyToast(msg, type || 'info')}
                />
              ) : viewMode === 'settlements' ? (
                <CashBankSettlementView
                  tenantId={tenantId}
                  companyName={reconciliationResult?.storeName || storeTenantName || undefined}
                  companyCnpj={companyCnpj}
                  pdvApiKey={pdvApiConfig.key}
                  c6Config={c6Config}
                  sessions={sessions}
                  rulesConfig={rulesConfig as Record<string, unknown>}
                  onBack={() => setViewMode(reconciliationResult ? 'workspace' : 'dashboard')}
                  onOpenSession={(sid) => {
                    void handleLoadSession(sid);
                  }}
                  onC6ConfigUpdated={(nextCfg) => setC6Config(nextCfg)}
                  notifyToast={(msg, type) => notifyToast(msg, type || 'info')}
                />
              ) : viewMode === 'dashboard' ? (
                <CashDashboardOverview
                  sessions={sessions}
                  historicalStats={historicalStats}
                  routineProfile={routineProfile}
                  savedWhatsappPhone={savedWhatsappPhone}
                  hasActiveDraft={hasActiveDraft}
                  activeDraftFilesCount={files.length}
                  activeDraftDate={activeDraftDate}
                  busySessionId={busySessionId}
                  isActionLocked={isActionLocked}
                  agendaItems={agendaItems}
                  onOpenAgenda={openAgendaAt}
                  onNewConference={() => {
                    handleResetNew();
                    setViewMode('workspace');
                  }}
                  onContinueDraft={() => {
                    const cloudMatch = activeSessionId ? sessions.find((s) => s.id === activeSessionId) : null;
                    if (
                      activeSessionId &&
                      cloudMatch &&
                      hasCloudSessionNewerVersion(
                        {
                          activeSessionId,
                          baseCloudUpdatedAt: baseCloudUpdatedAtRef.current,
                          updatedAt: localDraftEditedAtRef.current
                        },
                        cloudMatch
                      )
                    ) {
                      void handleLoadSession(activeSessionId);
                      return;
                    }
                    setViewMode('workspace');
                  }}
                  onDiscardDraft={() => {
                    handleResetNew();
                    setViewMode('dashboard');
                  }}
                  onOpenSession={(sessionId) => void handleLoadSession(sessionId)}
                  onSendWhatsapp={(session) => void handleTriggerWhatsappSend(session, false)}
                  onChangeWhatsappNumber={() => void handleOpenWhatsappNumberEditor()}
                  onExportPdf={(session) => void handleExportPdf(session)}
                  onDeleteSession={(session) => setDeleteTargetSession(session)}
                  onToggleRoutineBank={(bankKey, enabled) => void handleToggleRoutineBank(bankKey, enabled)}
                  onToggleRoutineReport={(fileType, enabled) => void handleToggleRoutineReport(fileType, enabled)}
                  onAddRoutineBank={(bank) => void handleAddRoutineBank(bank)}
                  biSessions={biSessions}
                  isLoadingBiSessions={isLoadingBiSessions}
                  biSessionsError={biSessionsError}
                  onRequestBiSessions={handleRequestBiSessions}
                />
              ) : (
                <>
                  <CashPendingAgendaBanner
                    items={agendaItems}
                    extraInBank={reconciliationResult?.extraInBank || []}
                    matchedPairs={reconciliationResult?.matchedPairs || []}
                    missingInBank={reconciliationResult?.missingInBank || []}
                    crossDaySuggestions={crossDayAgendaSuggestions}
                    currentReferenceDate={reconciliationResult?.referenceDate || ''}
                    onOpenAgenda={openAgendaAt}
                    onQuickConfirmCrossDaySuggestion={handleConfirmCrossDaySuggestion}
                  />

                  {/* Área de Upload */}
                  <div ref={dropzoneContainerRef} className="space-y-2">
                    <CashUploadDropzone
                      files={files}
                      isProcessing={isProcessingFiles}
                      savedPasswordsCount={savedFilePasswords.length}
                      reportCompleteness={reportCompleteness}
                      routineProfile={routineProfile}
                      sourcePeriodStats={reconciliationResult?.periodDiagnostics?.sourcePeriodStats}
                      wrongDayWarnings={reconciliationResult?.periodDiagnostics?.validationWarnings?.filter(
                        (w) => w.code === 'wrong_day_real_file' || w.code === 'wrong_day_system_file'
                      )}
                      quarantinedSystemFiles={reconciliationResult?.periodDiagnostics?.quarantinedSystemFiles}
                      duplicateFiles={reconciliationResult?.periodDiagnostics?.duplicateFiles}
                      openChecklistNonce={openChecklistNonce}
                      sessionResetSignal={`${tenantId}:${activeSessionId || 'new'}:${workbenchResetKey}`}
                      compactSummary={isCompactUploadBar}
                      companyCnpj={companyCnpj}
                      pdvApiEnabled={pdvApiConfig.enabled}
                      isPullingFromPdv={isPullingFromPdv}
                      c6Configured={c6ReadyForOneClick}
                      isSyncingC6={isSyncingC6}
                      showIntegrationButtonsInBar={false}
                      onAddFiles={handleAddFiles}
                      onUnlockPasswordFile={handleUnlockPasswordFile}
                      onOpenPasswordModal={(id) => setPasswordModalFileId(id)}
                      onRemoveFile={(id) => {
                        if (passwordModalFileId === id) setPasswordModalFileId(null);
                        handleRemoveFile(id);
                      }}
                      onToggleRoutineBank={(bankKey, enabled) => void handleToggleRoutineBank(bankKey, enabled)}
                      onToggleRoutineReport={(fileType, enabled) => void handleToggleRoutineReport(fileType, enabled)}
                      onAddRoutineBank={(bank) => void handleAddRoutineBank(bank)}
                      onOpenPdvApiModal={() => setPdvApiModalOpen(true)}
                      onPullPdvByCnpj={() => void handlePullPdvByCnpj()}
                      onTriggerC6Rel={() => void handleTriggerC6Rel()}
                      onOpenC6RelModal={() => setC6ModalState({ isOpen: true, initialTab: 'credentials' })}
                      posNicknames={posNicknamesLookup}
                      onOpenPosNicknameModal={handleOpenPosNicknameModal}
                    />

                    {files.length > 0 &&
                      reportCompleteness &&
                      (reportCompleteness.isComplete || (reportCompleteness.optionalAvailableItems?.length || 0) > 0) && (
                        <div className="flex flex-wrap items-center gap-1.5 px-2.5 py-1.5 rounded-xl border border-slate-200/80 dark:border-[#2a3942] bg-white/75 dark:bg-[#202c33]/75 text-[11px]">
                          {reportCompleteness.isComplete && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/35 text-emerald-700 dark:text-emerald-300 font-black">
                              <CheckCircle2 size={11} className="shrink-0" />
                              Checklist 100%
                            </span>
                          )}
                          {(reportCompleteness.optionalAvailableItems?.length || 0) > 0 && (
                            <div className="flex flex-wrap items-center gap-1 text-slate-500 dark:text-[#8696a0]">
                              <span className="font-semibold">Opcionais (não exigidos):</span>
                              {reportCompleteness.optionalAvailableItems!.map((opt) => {
                                const shortOpt =
                                  opt.fileType === 'fechamento_resumo_txt'
                                    ? 'Caixa Cego'
                                    : opt.fileType === 'adquirente_c6pay'
                                      ? 'C6 Pay'
                                      : opt.fileType === 'adquirente_rede'
                                        ? 'Rede'
                                        : opt.fileType === 'extrato_ofx' || opt.fileType === 'extrato_generico'
                                          ? 'OFX'
                                          : opt.shortLabel || opt.label;
                                return (
                                  <span
                                    key={`page_opt_${opt.fileType}`}
                                    title={opt.hint}
                                    className="px-2 py-0.5 rounded-full bg-slate-100 dark:bg-[#111b21] border border-slate-200/80 dark:border-[#2a3942] text-[10px] font-semibold text-slate-600 dark:text-[#aebac1]"
                                  >
                                    {shortOpt}
                                  </span>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      )}
                  </div>

                  {/* Conteúdo Principal vs Empty State */}
                  {!reconciliationResult ? (
                    <div className="space-y-5">
                      <div className="rounded-3xl border border-slate-200/80 dark:border-[#2a3942] bg-white/80 dark:bg-[#202c33]/80 backdrop-blur-md p-6 sm:p-10 text-center space-y-4">
                        <div className="w-16 h-16 mx-auto rounded-3xl bg-[#00a884]/10 border border-[#00a884]/25 text-[#00a884] flex items-center justify-center">
                          <FileCheck2 size={30} />
                        </div>
                        <div className="max-w-lg mx-auto space-y-1.5">
                          <h2 className="text-base sm:text-lg font-black text-slate-800 dark:text-white">
                            Suba os arquivos do dia para iniciar a auditoria automática
                          </h2>
                          <p className="text-xs sm:text-sm text-slate-500 dark:text-[#8696a0]">
                            Carregue os relatórios do PDV (<strong>PlanilhaRecebimento</strong> / <strong>RelConferencia</strong>) e das maquininhas ou extratos que sua empresa utiliza (ex.: <strong>Rede</strong>, <strong>C6 Pay</strong> ou <strong>OFX</strong>). O checklist se adapta automaticamente à rotina da sua operação.
                          </p>
                        </div>
                      </div>
                    </div>
                  ) : (
                    <div className="space-y-5">
                      {(() => {
                        const onConfirmSuggestionAction = (suggestionId: string) => {
                          setManualResolutions((prev) => [...prev, { action: 'confirm_suggestion', suggestionId }]);
                          notifyToast('Dica confirmada! Transações e diferença atualizadas.', 'success');
                        };
                        const onRejectSuggestionAction = (suggestionId: string) => {
                          setManualResolutions((prev) => [...prev, { action: 'reject_suggestion', suggestionId }]);
                          notifyToast('Dica rejeitada e removida das sugestões.', 'info');
                        };
                        const onManualLinkAction = (systemIds: string[], realIds: string[], note?: string) => {
                          const cleanNote = typeof note === 'string' && note.trim() ? note.trim() : undefined;
                          setManualResolutions((prev) => [
                            ...prev,
                            { action: 'manual_link', systemIds, realIds, ...(cleanNote ? { note: cleanNote } : {}) }
                          ]);
                          notifyToast('Vínculo confirmado! Tela e saldo atualizados.', 'success');
                        };
                        const onIgnoreItemAction = (side: 'system' | 'real', id: string) => {
                          setManualResolutions((prev) => [
                            ...prev,
                            {
                              action: 'ignore_item',
                              systemIds: side === 'system' ? [id] : [],
                              realIds: side === 'real' ? [id] : []
                            }
                          ]);
                          notifyToast(
                            side === 'real' ? 'Recebimento marcado como Não-PDV e desconsiderado dos totais e sugestões.' : 'Venda justificada. Totais atualizados.',
                            'info'
                          );
                        };
                        const onIgnoreRealItemsAction = (realIds: string[]) => {
                          const uniqueIds = Array.from(new Set(realIds.filter(Boolean)));
                          if (uniqueIds.length === 0) return;
                          setManualResolutions((prev) => [
                            ...prev,
                            {
                              action: 'ignore_item',
                              systemIds: [],
                              realIds: uniqueIds
                            }
                          ]);
                          notifyToast(
                            `${uniqueIds.length} recebimento(s) marcado(s) como Não-PDV e desconsiderados dos totais e sugestões.`,
                            'success'
                          );
                        };
                        const onUnignoreItemAction = (side: 'system' | 'real', id: string) => {
                          setManualResolutions((prev) =>
                            prev
                              .map((r) => {
                                if (r.action !== 'ignore_item') return r;
                                return {
                                  ...r,
                                  systemIds: side === 'system' ? (r.systemIds || []).filter((sid) => sid !== id) : (r.systemIds || []),
                                  realIds: side === 'real' ? (r.realIds || []).filter((rid) => rid !== id) : (r.realIds || [])
                                };
                              })
                              .filter(
                                (r) =>
                                  r.action !== 'ignore_item' ||
                                  (r.systemIds?.length || 0) > 0 ||
                                  (r.realIds?.length || 0) > 0
                              )
                          );
                          notifyToast('Item restaurado ao fechamento atual.', 'info');
                        };
                        const onAlwaysIgnoreOfxOriginAction = async (item: {
                          id?: string;
                          description?: string;
                          source?: string;
                        }) => {
                          const reqTenantId = tenantId;
                          if (!reqTenantId) return;
                          const pattern = extractOfxRulePattern(item.description || '');
                          if (!pattern) {
                            if (item.id) onIgnoreItemAction('real', item.id);
                            return;
                          }
                          const patternUpper = normalizeAsciiUpper(pattern);
                          const existing = rules.find(
                            (r) => r.rule_type === 'ignore_ofx_memo' && normalizeAsciiUpper(r.pattern) === patternUpper
                          );
                          if (existing) {
                            if (!existing.is_active) {
                              await toggleCashFormulaRule(reqTenantId, existing.id, true);
                              if (activeTenantRef.current !== reqTenantId) return;
                              setRules((prev) => prev.map((r) => (r.id === existing.id ? { ...r, is_active: true } : r)));
                            }
                          } else {
                            const saved = await saveCashFormulaRule(reqTenantId, {
                              rule_type: 'ignore_ofx_memo',
                              pattern,
                              target_value: 'credito_nao_pdv',
                              source_origin: 'user',
                              notes: 'Ignorado como Não-PDV (transferência / crédito externo)'
                            });
                            if (activeTenantRef.current !== reqTenantId) return;
                            setRules((prev) => [saved.rule, ...prev]);
                          }
                          if (item.id) {
                            setManualResolutions((prev) =>
                              prev
                                .map((r) =>
                                  r.action !== 'ignore_item'
                                    ? r
                                    : { ...r, realIds: (r.realIds || []).filter((rid) => rid !== item.id) }
                                )
                                .filter(
                                  (r) =>
                                    r.action !== 'ignore_item' ||
                                    (r.systemIds?.length || 0) > 0 ||
                                    (r.realIds?.length || 0) > 0
                                )
                            );
                          }
                          notifyToast(
                            `Regra permanente salva! "${pattern}" sempre será ignorado como Não-PDV nos caixas.`,
                            'success'
                          );
                        };
                        const onReclassifySystemItemAction = (
                          systemId: string,
                          targetCategory: 'dinheiro' | 'cartao' | 'pix' | 'pendente' | null
                        ) => {
                          setManualResolutions((prev) => {
                            const withoutPrior = prev.filter(
                              (r) => !(r.action === 'reclassify_system' && r.systemIds?.includes(systemId))
                            );
                            if (!targetCategory) return withoutPrior;
                            return [
                              ...withoutPrior,
                              { action: 'reclassify_system', systemIds: [systemId], targetCategory }
                            ];
                          });
                          notifyToast(
                            targetCategory ? `Forma ajustada para ${targetCategory.toUpperCase()}. Totais atualizados.` : 'Ajuste desfeito.',
                            'success'
                          );
                        };
                        const onReclassifySystemItemsAction = (
                          systemIds: string[],
                          targetCategory: 'dinheiro' | 'cartao' | 'pix' | 'pendente'
                        ) => {
                          const idSet = new Set(systemIds);
                          if (idSet.size === 0) return;
                          setManualResolutions((prev) => {
                            const withoutPrior = prev.filter(
                              (r) => !(r.action === 'reclassify_system' && (r.systemIds || []).some((sid) => idSet.has(sid)))
                            );
                            return [
                              ...withoutPrior,
                              { action: 'reclassify_system', systemIds, targetCategory }
                            ];
                          });
                          notifyToast(
                            `${systemIds.length} lançamento(s) ajustado(s) para ${targetCategory.toUpperCase()}. Totais atualizados.`,
                            'success'
                          );
                        };
                        const onUndoLastResolutionAction = () => {
                          setManualResolutions((prev) => {
                            if (prev.length === 0) return prev;
                            notifyToast('Último ajuste desfeito! Tela restaurada.', 'info');
                            return prev.slice(0, -1);
                          });
                        };

                        return (
                          <>
                            <CashHealthDashboard
                              result={reconciliationResult}
                              parsedFiles={validParsedFiles}
                              displayMode={workspaceDisplayMode}
                              crossDaySuggestionsCount={crossDayAgendaSuggestions.length}
                              outflowNotesByKey={manualInputs.outflowNotesByKey || {}}
                              outflowResolutionsByKey={manualInputs.outflowResolutionsByKey || {}}
                              onSaveOutflowNote={handleSaveOutflowNote}
                              agendaItems={agendaItems}
                              onReclassifySystemItem={onReclassifySystemItemAction}
                              onScheduleAgendaFromItem={handleScheduleAgendaFromItem}
                              onOpenAgendaItem={(itemId, quickSettle) => openAgendaAt(itemId, quickSettle)}
                              onInspectInRawReport={handleInspectItemInRawReport}
                              onEditPosNickname={handleOpenPosNicknameModal}
                              historicalSessions={sessions}
                              onUpdateManualInputs={handleUpdateManualInputs}
                              onChangeReconciliationScope={handleChangeReconciliationScope}
                              onOpenDetailedAt={openDetailedAt}
                              onOpenMirrorCategory={(mirrorKey) => {
                                if (workspaceDisplayMode === 'summary') {
                                  openDetailedAt('espelho', mirrorKey);
                                } else {
                                  setSelectedMirrorKey(mirrorKey);
                                }
                              }}
                              onOpenGeneralDiff={(tab) => setGeneralDiffTab(tab || 'tabela')}
                              onOpenHealthRoadmap={() => setHealthRoadmapOpen(true)}
                              onOpenChecklist={() => {
                                setOpenChecklistNonce((n) => n + 1);
                                dropzoneContainerRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                              }}
                              onOpenOwnerSection={(sec) => {
                                setRequestedOwnerSection({ section: sec, nonce: Date.now() });
                                openDetailedAt('inteligencia');
                              }}
                              onOpenSectorPeriod={(sector, period) => {
                                setRequestedSectorPeriod({ sector, period, nonce: Date.now() });
                                openDetailedAt('pedidos');
                              }}
                            />

                            {workspaceDisplayMode === 'summary' ? (
                              <CashSummaryUrgencyPanel
                                result={reconciliationResult}
                                manualInputs={manualInputs}
                                parsedFiles={validParsedFiles}
                                historicalSessions={sessions}
                                onSaveOutflowNote={handleSaveOutflowNote}
                                agendaItems={agendaItems}
                                crossDaySuggestions={crossDayAgendaSuggestions}
                                isActiveSessionClosed={isActiveSessionClosed}
                                isSaving={isSaving}
                                isSendingWhatsapp={isSendingWhatsapp}
                                onUpdateManualInputs={handleUpdateManualInputs}
                                onConfirmSuggestion={onConfirmSuggestionAction}
                                onRejectSuggestion={onRejectSuggestionAction}
                                onIgnoreItem={onIgnoreItemAction}
                                onIgnoreRealItems={onIgnoreRealItemsAction}
                                onAlwaysIgnoreOfxOrigin={onAlwaysIgnoreOfxOriginAction}
                                onReclassifySystemItem={onReclassifySystemItemAction}
                                onReclassifySystemItems={onReclassifySystemItemsAction}
                                onConfirmCrossDaySuggestion={handleConfirmCrossDaySuggestion}
                                onEditCrossDaySuggestion={handleEditCrossDaySuggestion}
                                onRejectCrossDaySuggestion={handleRejectCrossDaySuggestion}
                                onScheduleAgendaFromItem={handleScheduleAgendaFromItem}
                                onOpenAgendaItem={(itemId, quickSettle, bankIds) => openAgendaAt(itemId, quickSettle, bankIds)}
                                onOpenChecklist={() => {
                                  setOpenChecklistNonce((n) => n + 1);
                                  dropzoneContainerRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                                }}
                                onOpenGeneralDiff={(tab) => setGeneralDiffTab(tab || 'tabela')}
                                onOpenHealthRoadmap={() => setHealthRoadmapOpen(true)}
                                onOpenDetailedAt={openDetailedAt}
                                onCloseCash={() => void handleSaveSession(true)}
                                onSendWhatsapp={() => void handleTriggerWhatsappSend(activeSessionRow)}
                                onInspectInRawReport={handleInspectItemInRawReport}
                                onEditPosNickname={handleOpenPosNicknameModal}
                              />
                            ) : (
                              <div ref={workbenchContainerRef}>
                              <CashReconciliationWorkbench
                                key={workbenchResetKey}
                                result={reconciliationResult}
                                manualInputs={manualInputs}
                                parsedFiles={validParsedFiles}
                                historicalSessions={sessions}
                                onSaveOutflowNote={handleSaveOutflowNote}
                                initialTabRequest={requestedWorkbenchTab}
                                initialOwnerSectionRequest={requestedOwnerSection}
                                initialSectorPeriodRequest={requestedSectorPeriod}
                                onOpenChecklist={() => {
                                  setOpenChecklistNonce((n) => n + 1);
                                  dropzoneContainerRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                                }}
                                selectedMirrorKey={selectedMirrorKey}
                                onSelectMirrorKey={setSelectedMirrorKey}
                                onUpdateManualInputs={handleUpdateManualInputs}
                                onChangeReconciliationScope={handleChangeReconciliationScope}
                                onConfirmSuggestion={onConfirmSuggestionAction}
                                onRejectSuggestion={onRejectSuggestionAction}
                                onManualLink={onManualLinkAction}
                                onIgnoreItem={onIgnoreItemAction}
                                onIgnoreRealItems={onIgnoreRealItemsAction}
                                onUnignoreItem={onUnignoreItemAction}
                                onAlwaysIgnoreOfxOrigin={onAlwaysIgnoreOfxOriginAction}
                                onReclassifySystemItem={onReclassifySystemItemAction}
                                onReclassifySystemItems={onReclassifySystemItemsAction}
                                onInspectInRawReport={handleInspectItemInRawReport}
                                onEditPosNickname={handleOpenPosNicknameModal}
                                posNicknames={posNicknamesMap}
                                detectedPosTerminals={detectedPosTerminals}
                                onDeletePosNickname={handleDeletePosNickname}
                                agendaItems={agendaItems}
                                crossDaySuggestions={crossDayAgendaSuggestions}
                                onOpenScheduleAgenda={(draft) => {
                                  if (draft) {
                                    const existing = findExistingWaitingAgendaItem(agendaItems, {
                                      tenantId,
                                      kind: draft.kind,
                                      sourceItemId: draft.sourceItemId,
                                      originDate: draft.originDate,
                                      amountCents: draft.amountCents,
                                      title: draft.title
                                    }) as CashPendingAgendaItem | null;
                                    if (existing) {
                                      setAgendaModalState({
                                        isOpen: true,
                                        draft: null,
                                        focusItemId: existing.id,
                                        quickSettle: false
                                      });
                                      notifyToast('Já existe pendência ativa para este item na Agenda.', 'info');
                                      return;
                                    }
                                  }
                                  setAgendaModalState({ isOpen: true, draft: draft || null, focusItemId: null, quickSettle: false });
                                }}
                                onScheduleAgendaFromItem={handleScheduleAgendaFromItem}
                                onSettleCrossDayAgendaMatch={handleSettleCrossDayAgendaMatch}
                                onConfirmCrossDaySuggestion={handleConfirmCrossDaySuggestion}
                                onEditCrossDaySuggestion={handleEditCrossDaySuggestion}
                                onRejectCrossDaySuggestion={handleRejectCrossDaySuggestion}
                                onOpenAgendaItem={(itemId, quickSettle, bankIds) => openAgendaAt(itemId, quickSettle, bankIds)}
                                manualResolutionsCount={manualResolutions.length}
                                onUndoLastResolution={onUndoLastResolutionAction}
                                rules={rules}
                                savedPasswords={savedFilePasswords}
                                onDeleteSavedPassword={async (patternKey, ruleId) => {
                                  const reqTenantId = tenantId;
                                  if (!reqTenantId) return;
                                  await deleteCashSavedFilePassword(reqTenantId, patternKey, ruleId);
                                  if (activeTenantRef.current !== reqTenantId) return;
                                  if (typeof window !== 'undefined') {
                                    setLocalSavedPasswords(loadSavedFilePasswordsFromStorage(window.localStorage, reqTenantId) as SavedCashFilePassword[]);
                                  }
                                  if (ruleId) {
                                    setRules(prev => prev.filter(r => r.id !== ruleId));
                                  } else {
                                    setRules(prev => prev.filter(r => r.pattern !== patternKey && r.pattern !== `file_password:${patternKey}`));
                                  }
                                  notifyToast('Senha fixa removida. Será solicitada no próximo envio protegido.', 'info');
                                }}
                                onCreateRule={async (rule) => {
                                  const reqTenantId = tenantId;
                                  if (!reqTenantId) return;
                                  const saved = await saveCashFormulaRule(reqTenantId, rule);
                                  if (activeTenantRef.current !== reqTenantId) return;
                                  setRules(prev => [saved.rule, ...prev]);
                                  notifyToast('Regra salva na Fórmula 1 e aplicada!', 'success');
                                }}
                                rulesConfig={rulesConfig}
                                onSaveBusinessHours={async (settings) => {
                                  const reqTenantId = tenantId;
                                  if (!reqTenantId) return;
                                  const savedRows = await saveCashBusinessHoursSettings(reqTenantId, settings);
                                  if (activeTenantRef.current !== reqTenantId) return;
                                  const savedPatterns = new Set(['businessOpenHourSec', 'businessCloseHourSec', ...(settings.midnightRolloverSec != null ? ['midnightRolloverSec'] : [])]);
                                  setRules(prev => [
                                    ...savedRows,
                                    ...prev.filter((r) => !(r.rule_type === 'engine_setting' && savedPatterns.has(r.pattern)))
                                  ]);
                                  notifyToast('Horário de funcionamento e regra de madrugada D+1 atualizados!', 'success');
                                }}
                                onToggleRule={async (ruleId, isActive) => {
                                  const reqTenantId = tenantId;
                                  if (!reqTenantId) return;
                                  await toggleCashFormulaRule(reqTenantId, ruleId, isActive);
                                  if (activeTenantRef.current !== reqTenantId) return;
                                  setRules(prev => prev.map(r => (r.id === ruleId ? { ...r, is_active: isActive } : r)));
                                }}
                                onDeleteRule={async (ruleId) => {
                                  const reqTenantId = tenantId;
                                  if (!reqTenantId) return;
                                  await deleteCashFormulaRule(reqTenantId, ruleId);
                                  if (activeTenantRef.current !== reqTenantId) return;
                                  setRules(prev => prev.filter(r => r.id !== ruleId));
                                }}
                                aiAnalysis={aiAnalysis}
                                isAnalyzingAi={isAnalyzingAi}
                                onRunAiAnalysis={handleRunAiAnalysis}
                              />
                              </div>
                            )}

                            {generalDiffTab !== null && (
                              <CashGeneralDiffModal
                                result={reconciliationResult}
                                manualResolutions={manualResolutions}
                                agendaItems={agendaItems}
                                crossDaySuggestions={crossDayAgendaSuggestions}
                                initialTab={generalDiffTab}
                                onConfirmSuggestion={onConfirmSuggestionAction}
                                onRejectSuggestion={onRejectSuggestionAction}
                                onManualLink={onManualLinkAction}
                                onIgnoreItem={onIgnoreItemAction}
                                onIgnoreRealItems={onIgnoreRealItemsAction}
                                onAlwaysIgnoreOfxOrigin={onAlwaysIgnoreOfxOriginAction}
                                onReclassifySystemItem={onReclassifySystemItemAction}
                                onReclassifySystemItems={onReclassifySystemItemsAction}
                                onScheduleAgendaFromItem={handleScheduleAgendaFromItem}
                                onSettleCrossDayAgendaMatch={handleSettleCrossDayAgendaMatch}
                                onConfirmCrossDaySuggestion={handleConfirmCrossDaySuggestion}
                                onEditCrossDaySuggestion={handleEditCrossDaySuggestion}
                                onRejectCrossDaySuggestion={handleRejectCrossDaySuggestion}
                                onUndoLastResolution={onUndoLastResolutionAction}
                                onOpenMirrorCategory={(mirrorKey) => openDetailedAt('espelho', mirrorKey)}
                                onInspectInRawReport={handleInspectItemInRawReport}
                                onEditPosNickname={handleOpenPosNicknameModal}
                                onClose={() => setGeneralDiffTab(null)}
                              />
                            )}

                            {healthRoadmapOpen && (
                              <CashHealthRoadmapModal
                                result={reconciliationResult}
                                manualInputs={manualInputs}
                                manualResolutions={manualResolutions}
                                agendaItems={agendaItems}
                                crossDaySuggestions={crossDayAgendaSuggestions}
                                onUpdateManualInputs={(patch) => {
                                  handleUpdateManualInputs(patch);
                                  if (patch.forcedBalanced !== undefined) {
                                    notifyToast(
                                      patch.forcedBalanced?.enabled
                                        ? 'Caixa marcado como 100% Forçado! Sobra/Falta real preservada com aviso pulsante.'
                                        : 'Forçamento a 100% revertido para a saúde técnica real.',
                                      patch.forcedBalanced?.enabled ? 'warning' : 'info'
                                    );
                                  }
                                }}
                                onConfirmSuggestion={onConfirmSuggestionAction}
                                onRejectSuggestion={onRejectSuggestionAction}
                                onManualLink={onManualLinkAction}
                                onIgnoreItem={onIgnoreItemAction}
                                onIgnoreRealItems={onIgnoreRealItemsAction}
                                onAlwaysIgnoreOfxOrigin={onAlwaysIgnoreOfxOriginAction}
                                onReclassifySystemItem={onReclassifySystemItemAction}
                                onReclassifySystemItems={onReclassifySystemItemsAction}
                                onScheduleAgendaFromItem={handleScheduleAgendaFromItem}
                                onSettleCrossDayAgendaMatch={handleSettleCrossDayAgendaMatch}
                                onConfirmCrossDaySuggestion={handleConfirmCrossDaySuggestion}
                                onEditCrossDaySuggestion={handleEditCrossDaySuggestion}
                                onRejectCrossDaySuggestion={handleRejectCrossDaySuggestion}
                                onOpenAgenda={() => {
                                  const firstPayWait = agendaItems.find(
                                    (a) => a.status === 'waiting' && a.kind === 'payment_awaiting'
                                  );
                                  openAgendaAt(firstPayWait?.id, Boolean(firstPayWait));
                                }}
                                onUndoLastResolution={onUndoLastResolutionAction}
                                onOpenMirrorCategory={(mirrorKey) => openDetailedAt('espelho', mirrorKey)}
                                onOpenChecklist={() => {
                                  setOpenChecklistNonce((n) => n + 1);
                                  dropzoneContainerRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                                }}
                                onInspectInRawReport={handleInspectItemInRawReport}
                                onEditPosNickname={handleOpenPosNicknameModal}
                                onClose={() => setHealthRoadmapOpen(false)}
                              />
                            )}
                          </>
                        );
                      })()}
                    </div>
                  )}
                </>
              )}

              <CashPendingAgendaModal
                isOpen={agendaModalState.isOpen}
                tenantId={tenantId}
                items={agendaItems}
                initialDraft={agendaModalState.draft}
                initialFocusItemId={agendaModalState.focusItemId}
                initialQuickSettle={agendaModalState.quickSettle}
                initialPreferredBankIds={agendaModalState.preferredBankIds}
                currentReferenceDate={reconciliationResult?.referenceDate || ''}
                currentSessionId={activeSessionId}
                extraInBank={reconciliationResult?.extraInBank || []}
                matchedPairs={reconciliationResult?.matchedPairs || []}
                missingInBank={reconciliationResult?.missingInBank || []}
                nonPdvItems={reconciliationResult?.nonPdvItems || []}
                outOfPeriodItems={reconciliationResult?.outOfPeriodItems || []}
                onSaveAgendaItems={handleSaveAgendaItems}
                onAfterCreateFromSale={({ sourceItemId, mode }) => {
                  if (mode === 'move_to_pending') {
                    setManualResolutions((prev) => {
                      const withoutPrior = prev.filter(
                        (r) => !(r.action === 'reclassify_system' && r.systemIds?.includes(sourceItemId))
                      );
                      return [
                        ...withoutPrior,
                        { action: 'reclassify_system', systemIds: [sourceItemId], targetCategory: 'pendente' }
                      ];
                    });
                    notifyToast('Venda documentada na Agenda e movida para Nota Pendente neste caixa!', 'success');
                  } else {
                    notifyToast('Pendência salva e agendada! Ela continuará notificando até ser paga.', 'warning');
                  }
                }}
                onAfterSettleItem={(settledItem, extraOpts) => {
                  const bankIdsToClear =
                    extraOpts.linkBankItemIds && extraOpts.linkBankItemIds.length > 0
                      ? extraOpts.linkBankItemIds
                      : extraOpts.linkBankItemId
                        ? [extraOpts.linkBankItemId]
                        : [];

                  if (extraOpts.resolutionAction || bankIdsToClear.length > 0) {
                    const actionObj: CashResolutionAction = extraOpts.resolutionAction || {
                      action: 'ignore_item',
                      systemIds: [],
                      realIds: bankIdsToClear,
                      agendaItemId: settledItem.id,
                      note: `Quitação Agenda Cross-Dias: ${settledItem.title}`
                    };
                    setManualResolutions((prev) => [
                      ...prev.filter((r) => !(r.agendaItemId && r.agendaItemId === settledItem.id)),
                      actionObj
                    ]);
                    notifyToast(
                      actionObj.action === 'partial_agenda_deduction'
                        ? `Pagamento confirmado e ${formatCents(actionObj.deductAmountCents || settledItem.amountCents)} abatido parcialmente (restante preservado neste caixa)!`
                        : `Pagamento confirmado na Agenda e ${bankIdsToClear.length} recebimento(s) abatido(s) das sobras deste caixa!`,
                      'success'
                    );
                  }
                  if (extraOpts.addDrawerJustification && settledItem.kind === 'missing_receipt') {
                    const adj = buildSettlementAdjustmentFromReceipt(settledItem);
                    setManualInputs((prev) => ({
                      ...prev,
                      manualCashAdjustments: [...(prev.manualCashAdjustments || []), adj]
                    }));
                    notifyToast('Nota/Cupom fiscal registrado e lançado automaticamente na gaveta!', 'success');
                  }
                }}
                onAfterReopenItem={(prevItem) => {
                  const prevIds = new Set(
                    prevItem.resolvedBankItemIds?.length
                      ? prevItem.resolvedBankItemIds
                      : prevItem.resolvedBankItemId
                        ? [prevItem.resolvedBankItemId]
                        : []
                  );
                  if (prevIds.size === 0) return;
                  setManualResolutions((prev) =>
                    prev.filter(
                      (r) =>
                        !(
                          (r.action === 'ignore_item' || r.action === 'partial_agenda_deduction') &&
                          ((r.agendaItemId && r.agendaItemId === prevItem.id) ||
                            (r.realIds || []).some((id) => prevIds.has(id)))
                        )
                    )
                  );
                  notifyToast('Pendência reaberta e recebimento(s) vinculado(s) devolvido(s) ao caixa atual.', 'info');
                }}
                onClose={() =>
                  setAgendaModalState({
                    isOpen: false,
                    draft: null,
                    focusItemId: null,
                    quickSettle: false,
                    preferredBankIds: []
                  })
                }
              />
            </>
          );
        })()}
      </div>

      <CashPasswordPromptModal
        file={files.find(f => f.id === passwordModalFileId) || null}
        pendingCount={files.filter(f => f.parsed?.status === 'password_required').length}
        isProcessing={isProcessingFiles}
        onUnlock={handleUnlockPasswordFile}
        onClose={() => setPasswordModalFileId(null)}
      />

      <CashWhatsappSendModal
        isOpen={Boolean(whatsappModalState)}
        targetLabel={whatsappModalState?.targetLabel || ''}
        initialPhone={savedWhatsappPhone}
        previewText={whatsappModalState?.summaryText || ''}
        isSending={isSendingWhatsapp}
        allowEditNumber={whatsappModalState?.allowEditNumber ?? true}
        saveOnly={Boolean(whatsappModalState?.saveOnly)}
        onSend={handleSubmitWhatsappModal}
        onClose={() => {
          if (!isSendingWhatsapp) setWhatsappModalState(null);
        }}
      />

      <CashDeleteConfirmModal
        session={deleteTargetSession}
        isDeleting={isDeletingSession}
        onConfirm={handleConfirmDeleteSession}
        onClose={() => {
          if (!isDeletingSession) setDeleteTargetSession(null);
        }}
      />

      <CashTrainingModal
        isOpen={trainingOpen}
        tenantId={tenantId}
        userEmail={currentUserEmail}
        hasLoadedSession={Boolean(reconciliationResult)}
        onClose={() => setTrainingOpen(false)}
        onNavigateRealTarget={handleNavigateFromTraining}
        onProgressChange={handleTrainingProgressChange}
      />

      <CashPdvApiModal
        isOpen={pdvApiModalOpen}
        tenantId={tenantId}
        tenantName={storeTenantName || 'Empresa Atual'}
        companyCnpj={companyCnpj}
        rules={rules}
        hasCurrentOpenFiles={files.length > 0}
        isCurrentSessionClosed={isActiveSessionClosed}
        onClose={() => setPdvApiModalOpen(false)}
        onConfigSaved={(_nextConfig, savedRule) => {
          if (savedRule) {
            setRules((prev) => {
              const idx = prev.findIndex((r) => r.id === savedRule.id || r.pattern === savedRule.pattern);
              if (idx >= 0) {
                const clone = [...prev];
                clone[idx] = savedRule;
                return clone;
              }
              return [...prev, savedRule];
            });
          }
        }}
        onCnpjSaved={(cleanCnpj) => setCustomCompanyCnpj(cleanCnpj)}
        onLoadSessionFromApi={handleLoadSessionFromApi}
      />

      <CashC6RelModal
        isOpen={c6ModalState.isOpen}
        tenantId={tenantId}
        tenantName={storeTenantName || 'Empresa Atual'}
        companyCnpj={companyCnpj}
        pdvApiKey={pdvApiConfig.key}
        referenceDateIso={reconciliationResult?.referenceDate || activeDraftDate || ''}
        initialTab={c6ModalState.initialTab}
        initialConfig={c6Config}
        rulesConfig={rulesConfig as Record<string, unknown>}
        onClose={() => setC6ModalState((prev) => ({ ...prev, isOpen: false }))}
        onConfigUpdated={(nextCfg) => setC6Config(nextCfg)}
        onApplySyncResult={handleApplyC6SyncToWorkspace}
        onApplyEdiParsedFile={handleApplyC6EdiParsedToWorkspace}
      />

      <CashRawReportViewerModal
        files={files}
        selectedFileId={rawReportInspection?.fileId || null}
        highlightTarget={rawReportInspection?.highlightTarget || null}
        posNicknames={posNicknamesLookup}
        onSelectFileId={(fid) =>
          setRawReportInspection((prev) => (prev ? { ...prev, fileId: fid } : { fileId: fid, highlightTarget: null }))
        }
        onClearHighlight={() =>
          setRawReportInspection((prev) => (prev ? { ...prev, highlightTarget: null } : null))
        }
        onOpenPosNicknameModal={handleOpenPosNicknameModal}
        onClose={() => setRawReportInspection(null)}
      />

      <CashPosNicknameModal
        isOpen={posNicknameModalState.isOpen}
        initialCode={posNicknameModalState.code}
        initialAcquirer={posNicknameModalState.acquirer}
        detectedTerminals={detectedPosTerminals}
        posNicknames={posNicknamesMap}
        onSaveNickname={handleSavePosNickname}
        onDeleteNickname={handleDeletePosNickname}
        onClose={() => setPosNicknameModalState({ isOpen: false })}
      />
    </div>
  );
}
