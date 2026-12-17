export interface InboxAnalysisStageSpec {
  stage: number;
  title: string;
  desc: string;
}

export const INBOX_ANALYSIS_STAGES: InboxAnalysisStageSpec[];

export function isActiveRunStatus(status?: string | null): boolean;

export function formatElapsedSeconds(totalSec?: number): string;

export function computeLiveRunTelemetry(params?: {
  rawPct?: number;
  currentStage?: number;
  status?: string;
  stepLabel?: string;
  stageElapsedSec?: number;
  totalElapsedSec?: number;
  lastUpdatedAgoSec?: number;
}): {
  displayPct: number;
  displayStage: number;
  displayStepLabel: string;
  subSteps: Array<{ id: string; label: string; state: string }>;
  isStalledWarning: boolean;
  isHardStalled: boolean;
  activityPulseText: string;
};

export function formatInboxCheckpointSummary(params?: {
  lastKnowledgeAnalyzedAt?: string | null;
  pendingEligibleCount?: number;
  timeZone?: string;
}): {
  hasPreviousRun: boolean;
  headline: string;
  detail: string;
  primaryButtonLabel: string;
};

export interface NormalizedInboxRunStats {
  rawMessagesRead: number;
  keptAuthoredMessages: number;
  droppedProtocolNoise: number;
  totalConversations: number;
  keptSubstantiveConversations: number;
  humanOverrideConversations: number;
  multiAgentConsensusClusters: number;
  supersededFactsDetected: number;
  supersededChunksRemoved: number;
  duplicateChunksRemoved: number;
  legacyDocsPurged: number;
  droppedLowEntropyTurns: number;
  droppedEmptyConversations: number;
  deduplicatedPatternsCount: number;
  selectedConversationsForLlm: number;
  maskedPiiCount: number;
  mapBatchesTotal: number;
  mapBatchesCompleted: number;
  mapExtractedFactsCount: number;
  deduplicatedAgainstExistingRag: number;
  postLlmRejectedItems: number;
  finalChunksCount: number;
  skippedDuplicateChunks: number;
  totalNoiseBlocked: number;
  totalAutoHealedAndDeduplicated: number;
}

export function normalizeRunStats(raw?: Record<string, unknown> | null): NormalizedInboxRunStats;

export interface InboxWeeklyScheduleSpec {
  enabled?: boolean;
  scope?: 'inbox' | 'global' | string;
  intervalDays?: number;
  lastAutoSyncAt?: string | null;
  nextAutoSyncAt?: string | null;
}

export function formatWeeklyScheduleSummary(
  schedule?: InboxWeeklyScheduleSpec | null,
  timeZone?: string
): {
  enabled: boolean;
  scope: 'inbox' | 'global';
  intervalDays: number;
  statusText: string;
  nextSyncText: string;
  lastAutoSyncText: string | null;
};
