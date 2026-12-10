export type BulkAiPauseCategory = 'temporary' | 'definitive' | 'open_human' | 'none';
export type BulkAiResumeScope = 'all' | 'temporary' | 'definitive';

export interface ClassifiedPausedConversation {
  conversationId: string;
  tenantId: string | null;
  instanceId: string | null;
  contactId: string | null;
  convStatus: string;
  prevAiPaused: boolean;
  prevAiPausedManually: boolean;
  prevBotStatus: string;
  prevBotPausedUntil: string | null;
  prevAssignedTo: string | null;
  lastMessageAt: string | null;
  updatedAt: string | null;
  contactName: string;
  contactPhone: string | null;
  contactJid: string | null;
  pauseCategory: BulkAiPauseCategory;
  isExpiredTemporary: boolean;
  isActiveTemporary: boolean;
  hasAssignedAgent: boolean;
  isBlockedContact: boolean;
}

export interface BulkAiResumeFilterOptions {
  tenantId?: string | null;
  scope?: BulkAiResumeScope;
  instanceIds?: string[] | null;
  includeOpenHuman?: boolean;
  includeAssignedConversations?: boolean;
}

export interface PausedConversationsSummary {
  temporaryCount: number;
  expiredTemporaryCount: number;
  activeTemporaryCount: number;
  definitiveCount: number;
  allPausedCount: number;
  openHumanCount: number;
  assignedPausedCount: number;
  blockedIgnoredCount: number;
  selectedCount: number;
}

export interface BulkAiResumeUndoItem {
  conversationId: string;
  contactId: string | null;
  instanceId: string | null;
  previousStatus: string;
  previousAiPaused: boolean;
  previousAiPausedManually: boolean;
  previousAssignedTo: string | null;
  previousBotStatus: string;
  previousBotPausedUntil: string | null;
}

export interface BulkAiResumePlan {
  nowIso: string;
  systemText: string;
  clearAssignedTo: boolean;
  conversationIdsToBot: string[];
  conversationIdsKeepStatus: string[];
  keepStatusBuckets: Record<string, string[]>;
  contactIdsToResetBotStatus: string[];
  allAffectedContactIds: string[];
  systemMessages: Array<{
    conversation_id: string;
    tenant_id: string;
    instance_id: string | null;
    direction: string;
    sender_type: string;
    status: string;
    text_content: string;
    timestamp: string;
    raw_payload: { ai_resumed: boolean; source: string };
  }>;
  recentRamConversationIds: string[];
  ramTargets: Array<{
    conversationId: string;
    contactId: string | null;
    instanceId: string | null;
    jid: string | null;
    phone: string | null;
  }>;
  undoItems: BulkAiResumeUndoItem[];
}

export function getRealContactIdFromCard(compositeOrRawId?: string | null): string;
export function isLocalContactAiPaused(contact: any, nowMs?: number): boolean;
export function isTemporaryPauseUiExpired(contact: any, nowMs?: number): boolean;
export function classifyPausedConversationRow(row: any, nowMs?: number): ClassifiedPausedConversation | null;
export function filterPausedConversationsForBulkResume(
  classifiedRows?: ClassifiedPausedConversation[],
  options?: BulkAiResumeFilterOptions
): ClassifiedPausedConversation[];
export function summarizePausedConversations(
  classifiedRows?: ClassifiedPausedConversation[],
  options?: BulkAiResumeFilterOptions
): PausedConversationsSummary;
export function buildBulkAiResumePlan(params: {
  targetItems?: ClassifiedPausedConversation[];
  allPausedRowsInTenant?: ClassifiedPausedConversation[];
  tenantId?: string | null;
  operatorName?: string;
  fallbackInstanceId?: string | null;
  clearAssignedTo?: boolean;
  nowMs?: number;
  recentHumanWindowMs?: number;
}): BulkAiResumePlan;
export function buildConversationsBulkUndoGroups(undoItems?: BulkAiResumeUndoItem[]): Array<{
  payload: {
    status: string;
    ai_paused: boolean;
    ai_paused_manually: boolean;
    assigned_to: string | null;
  };
  ids: string[];
}>;
export function applyBulkResumeToLocalContacts(contacts: any[], plan: BulkAiResumePlan, nowMs?: number): any[];
export function applyBulkUndoToLocalContacts(contacts: any[], undoItems: BulkAiResumeUndoItem[], nowMs?: number): any[];
