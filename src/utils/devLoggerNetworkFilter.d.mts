export function isTransientNetworkFetchMessage(message?: string): boolean;

export function shouldSuppressConsoleNetworkError(options?: {
    message?: string;
    rawDetails?: string;
    navigatorOnline?: boolean;
    lastNetworkLogAt?: number;
    nowMs?: number;
    windowMs?: number;
}): boolean;

export function enterSupabaseRetryScope(method?: string, url?: string): void;
export function exitSupabaseRetryScope(method?: string, url?: string): void;
export function isSupabaseRetryScopeActive(method?: string, url?: string): boolean;

export function isExternalClientPollingFaultNoise(message?: string): boolean;
export function extractServerLogEntryId(entryOrDetails?: unknown): string | null;
export function shouldSkipDuplicateServerLog(options?: {
    existingLogs?: ReadonlyArray<{ source?: string; details?: unknown }>;
    seenIds?: Set<string> | null;
    source?: string;
    details?: unknown;
    candidateId?: string | null;
    maxSeenIds?: number;
}): boolean;
