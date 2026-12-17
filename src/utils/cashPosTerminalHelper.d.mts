export const POS_NICKNAME_RULE_PREFIX: string;

export interface PosTerminalNicknameEntry {
  code: string;
  nickname: string;
  acquirer: 'c6pay' | 'rede';
  pattern: string;
  ruleId?: string;
  updatedAt?: string;
}

export interface DetectedPosTerminalSummary {
  code: string;
  acquirer: 'c6pay' | 'rede';
  acquirerLabel: string;
  nickname: string;
  displayLabel: string;
  txCount: number;
  approvedCount: number;
  totalAmountCents: number;
  firstTimeStr: string;
  lastTimeStr: string;
  dates: string[];
}

export function normalizePosTerminalCode(rawCode: unknown): string;
export function buildPosNicknameRulePattern(rawCode: unknown): string;
export function extractPosNicknamesFromRules(rules?: Array<Record<string, unknown>>): {
  list: PosTerminalNicknameEntry[];
  map: Record<string, PosTerminalNicknameEntry>;
};
export function buildPosNicknameStorageKey(tenantId: string): string;
export function loadPosNicknamesFromStorage(
  storage: Pick<Storage, 'getItem'> | null | undefined,
  tenantId: string
): Record<string, PosTerminalNicknameEntry>;
export function upsertPosNicknameInStorage(
  storage: Pick<Storage, 'getItem' | 'setItem'> | null | undefined,
  tenantId: string,
  entry: { code: string; nickname: string; acquirer?: 'c6pay' | 'rede'; ruleId?: string; updatedAt?: string }
): Record<string, PosTerminalNicknameEntry>;
export function removePosNicknameFromStorage(
  storage: Pick<Storage, 'getItem' | 'setItem'> | null | undefined,
  tenantId: string,
  rawCode: unknown
): Record<string, PosTerminalNicknameEntry>;
export function mergePosNicknameMaps(
  cloudEntries?: Record<string, PosTerminalNicknameEntry | string> | PosTerminalNicknameEntry[],
  localEntries?: Record<string, PosTerminalNicknameEntry | string> | PosTerminalNicknameEntry[]
): Record<string, PosTerminalNicknameEntry>;
export function toPosNicknameLookupMap(
  posNicknamesMap?: Record<string, PosTerminalNicknameEntry | string> | PosTerminalNicknameEntry[]
): Record<string, string>;
export function resolvePosNicknameFromMap(
  posNicknamesMap: Record<string, PosTerminalNicknameEntry | string> | undefined | null,
  rawCode: unknown
): string;
export function formatPosTerminalDisplay(params?: {
  code?: string;
  nickname?: string;
  acquirer?: string;
  fallback?: string;
}): string;
export function collectDetectedPosTerminals(
  parsedFiles?: Array<Record<string, unknown>>,
  posNicknamesMap?: Record<string, PosTerminalNicknameEntry | string>
): DetectedPosTerminalSummary[];
