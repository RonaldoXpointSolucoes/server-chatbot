export const SUPPORT_WHATSAPP_NUMBER: string;
export const DEFAULT_VERCEL_RELAY_URL: string;
export const SECONDARY_VERCEL_RELAY_URL: string;

export interface ClientProbeOutcome {
  diagnosisCode: string;
  severity: 'warn' | 'info' | 'error';
  treatedTitle: string;
  treatedMessage: string;
  customerActionSteps: string[];
  supportSummary: string;
  metrics: {
    baselineOk: boolean;
    totalPings: number;
    okPings: number;
    failedPings: number;
    avgRttMs: number | null;
    maxRttMs: number | null;
    probeHttpStatus: number | null;
    socketReady: boolean | null;
  };
}

export interface ClientProbeReportResult {
  diagnosis: ClientProbeOutcome;
  reportDelivery: {
    delivered: boolean;
    via: string;
    traceId: string | null;
    notifiedSupport: boolean;
    fallbackWhatsappUrl: string;
  };
  checks: any[];
}

export function buildSupportWhatsappUrl(summary?: string): string;
export function classifyClientProbeOutcome(input?: any): ClientProbeOutcome;
export function runClientNetworkProbe(options?: {
  engineBaseUrl?: string;
  fallbackRelayUrls?: string[];
  baselineUrl?: string | null;
  instance?: { id?: string; display_name?: string; api_key?: string | null };
  fetchImpl?: typeof fetch;
  onStep?: (stepText: string) => void;
}): Promise<ClientProbeReportResult>;
export function buildStationProbeCommand(options?: {
  engineBaseUrl?: string;
  fallbackRelayUrl?: string;
  instance?: { id?: string; display_name?: string };
  apiKey?: string;
  platform?: 'powershell' | 'node';
}): string;
