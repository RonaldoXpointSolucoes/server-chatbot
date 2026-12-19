export function buildConversationsDbUpdatePayload(payload?: Record<string, any>): Record<string, any>;

export function resolveValidMessageInstanceUuid(params?: {
  cachedUuid?: string | null;
  instId?: string | null;
  contactInstanceId?: string | null;
}): string | null;

export function shouldEmitSnoozeReopenSystemMessage(params?: {
  prevStatus?: string | null;
  payload?: Record<string, any>;
}): boolean;

export function resolveSystemMessageConversationId(params?: {
  knownConvId?: string | null;
  queriedConvId?: string | null;
}): string | null;

export function areInstanceIdsShared(params?: {
  knownInstanceIds?: Array<string | null | undefined>;
  currentInstanceId?: string | null;
}): boolean;

export function resolveSharedContactBotStatusSync(params?: {
  aiPaused?: boolean;
  aiPausedUntil?: string | null;
  isSharedAcrossInstances?: boolean;
  prevBotStatus?: string | null;
  prevBotPausedUntil?: string | null;
}): {
  shouldUpdateContact: boolean;
  botStatusPayload: {
    bot_status: 'active' | 'paused';
    bot_paused_until: string | null;
  } | null;
};

export function shouldIsolateRealtimeContactBotFields(params?: {
  isCompositePayload?: boolean;
  isSharedAcrossInstances?: boolean;
  incomingContact?: Record<string, any> | null;
}): boolean;

export function resolveInitialDataMergeFields(params?: {
  existing?: Record<string, any>;
  dbContact?: Record<string, any>;
  conv?: Record<string, any>;
  ts?: number;
  recentResolvedAt?: number;
  nowMs?: number;
}): {
  keepExistingMetadata: boolean;
  unread: number;
  lastMsgTimestamp: number;
  conv_status: string;
  snoozed_until: string | null;
  snoozed_at: string | null;
  snoozed_by: string | null;
  priority: any;
  assigned_to: string | null;
  conv_id: string | null;
  is_pinned: boolean;
  is_favorite: boolean;
  ai_paused: boolean;
  ai_paused_manually: boolean;
};

export function shouldIgnoreRapidStatusAction(params?: {
  inFlight?: boolean;
  cooldownUntil?: number;
  nowMs?: number;
}): boolean;

export function resolveRealtimeMessageInitialConvStatus(params?: {
  dbConvStatus?: string | null;
  dbConvAiPaused?: boolean;
  contactBotStatus?: string | null;
  senderType?: string | null;
  direction?: string | null;
  fromMe?: boolean;
  isHistorical?: boolean;
}): string;

export function reconcileStaleLocalOpenTickets<T extends Record<string, any>>(params?: {
  contacts?: T[];
  authoritativeOpenConvIds?: Set<string> | Iterable<string>;
  isAuthoritativeComplete?: boolean;
  nowMs?: number;
  recentGraceMs?: number;
}): T[];
