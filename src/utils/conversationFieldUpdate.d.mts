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
