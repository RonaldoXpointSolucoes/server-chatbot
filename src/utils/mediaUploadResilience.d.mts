export interface SupabaseRetryPolicy {
  maxRetries: number;
  isStorageObjectWrite: boolean;
  shouldBypassBreaker: boolean;
  shouldEmitCloudWarning: boolean;
}

export interface SupabaseCircuitPolicy extends SupabaseRetryPolicy {
  isAuthRequest: boolean;
  timeoutMs: number;
}

export interface SupabaseCircuitBreakerInstance {
  canRequest: () => boolean;
  canAttemptRequest: () => boolean;
  recordSuccess: () => void;
  recordFailure: () => void;
  isCircuitOpen: () => boolean;
  getStatus: () => {
    state: 'CLOSED' | 'OPEN' | 'HALF_OPEN';
    consecutiveFailures: number;
    isOpen: boolean;
  };
}

export interface UploadFailureClassification {
  kind: 'offline' | 'file_unreadable' | 'timeout' | 'network' | 'server';
  logLevel: 'warn' | 'error';
  userMessage: string;
}

export function isOfflineBrowser(): boolean;
export function isAbortOrTimeoutError(err: unknown): boolean;
export function isNetworkFetchError(err: unknown): boolean;
export function isAuthTokenRefreshUrl(url?: string): boolean;
export function resolveSupabaseRequestTimeoutMs(params?: { url?: string; method?: string }): number;

export function resolveSupabaseRetryPolicy(params: {
  url: string;
  method?: string;
  requestedRetries?: number;
  isOffline?: boolean;
  signalAborted?: boolean;
}): SupabaseRetryPolicy;

export function resolveSupabaseCircuitPolicy(params: {
  url?: string;
  method?: string;
  requestedRetries?: number;
  isOffline?: boolean;
  signalAborted?: boolean;
}): SupabaseCircuitPolicy;

export function createSupabaseCircuitBreaker(options?: {
  failureThreshold?: number;
  cooldownMs?: number;
  nowFn?: () => number;
  logger?: Pick<Console, 'info' | 'warn'> | null;
}): SupabaseCircuitBreakerInstance;

export function fetchWithTimeoutSignal(
  input: RequestInfo | URL,
  init?: RequestInit,
  timeoutMs?: number,
  fetchFn?: typeof fetch
): Promise<Response>;

export function classifyUploadFailure(
  err: unknown,
  options?: { isOffline?: boolean }
): UploadFailureClassification;

export function probeFileReadable(file: Blob | File): Promise<void>;

export function sendMultipartWithRetry(params: {
  url: string;
  headers: Record<string, string>;
  buildFormData: () => FormData;
  timeoutMs?: number;
  maxRetries?: number;
  retryDelayMs?: number;
  fetchFn?: typeof fetch;
  isOfflineFn?: () => boolean;
  waitFn?: (ms: number) => Promise<void>;
}): Promise<Response>;

export function runFileUploadQueue<T = File>(
  files: ArrayLike<T> | Iterable<T> | null | undefined,
  handler: (file: T, index: number) => Promise<void>,
  options?: {
    onError?: (err: unknown, file: T, index: number) => void;
    onFinally?: () => void;
  }
): Promise<void>;
