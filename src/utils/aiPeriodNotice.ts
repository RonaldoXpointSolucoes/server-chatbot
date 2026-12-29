export type AiPeriodNoticePreset =
  | 'recesso'
  | 'ferias'
  | 'feriado'
  | 'manutencao'
  | 'personalizado';

export interface AiPeriodNoticeConfig {
  enabled: boolean;
  preset: AiPeriodNoticePreset;
  title: string;                  // ex: "Recesso de Fim de Ano"
  start_at: string;               // ISO 8601 with -03:00 (ex: "2026-12-28T21:00:00-03:00")
  end_at: string;                 // ISO 8601 with -03:00 (ex: "2027-01-04T11:00:00-03:00")
  message: string;                // Custom message entered by the user
  block_orders: boolean;          // default true
  keep_contextual_ai: boolean;    // default true
  updated_by?: string | null;
  updated_at?: string | null;
  auto_unpaused_at?: string | null;
}

export type AiPeriodNoticeStatus = 'disabled' | 'scheduled' | 'active' | 'expired';

export interface AiPeriodNoticeEvaluation {
  status: AiPeriodNoticeStatus;
  isActive: boolean;
  isScheduled: boolean;
  isExpired: boolean;
  config: AiPeriodNoticeConfig;
  startMs: number | null;
  endMs: number | null;
  remainingMs: number | null;
  startsInMs: number | null;
  returnLabel: string;       // ex: "04/01/2027 às 11:00"
  shortReturnLabel: string;  // ex: "04/01 11:00"
  shortDateLabel: string;    // ex: "04/01"
  startShortLabel: string;   // ex: "28/12 às 21:00"
  endShortLabel: string;     // ex: "04/01 às 11:00"
}

export interface AiPeriodNoticePresetMeta {
  id: AiPeriodNoticePreset;
  emoji: string;
  chipLabel: string;
  label: string;
  defaultTitle: string;
  defaultMessage: string;
  suggestEndAt: (nowMs?: number) => string;
}

export interface FormatPeriodNoticeLabelOptions {
  includeYear?: boolean;
  compact?: boolean;
  dateOnly?: boolean;
}

export interface AiPeriodNoticeValidationResult {
  valid: boolean;
  error?: string;
}

// America/Sao_Paulo fixed offset (UTC-03:00; Brazil has no DST)
const SAO_PAULO_OFFSET_HOURS = -3;
const SAO_PAULO_OFFSET_MS = SAO_PAULO_OFFSET_HOURS * 60 * 60 * 1000;
const SAO_PAULO_OFFSET_SUFFIX = '-03:00';

const VALID_PRESETS: ReadonlySet<AiPeriodNoticePreset> = new Set<AiPeriodNoticePreset>([
  'recesso',
  'ferias',
  'feriado',
  'manutencao',
  'personalizado'
]);

const DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

const BARE_LOCAL_DATETIME_RE =
  /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?$/;

const OFFSET_DATETIME_RE =
  /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?(Z|[+-]\d{2}:\d{2})$/i;

function safeTrim(val: unknown): string {
  return typeof val === 'string' ? val.trim() : '';
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function pad4(n: number): string {
  return String(n).padStart(4, '0');
}

interface SaoPauloParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

function isValidCalendarParts(p: SaoPauloParts): boolean {
  if (
    p.month < 1 ||
    p.month > 12 ||
    p.day < 1 ||
    p.day > 31 ||
    p.hour < 0 ||
    p.hour > 23 ||
    p.minute < 0 ||
    p.minute > 59 ||
    p.second < 0 ||
    p.second > 59
  ) {
    return false;
  }
  const probe = new Date(Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second));
  return (
    probe.getUTCFullYear() === p.year &&
    probe.getUTCMonth() === p.month - 1 &&
    probe.getUTCDate() === p.day &&
    probe.getUTCHours() === p.hour &&
    probe.getUTCMinutes() === p.minute &&
    probe.getUTCSeconds() === p.second
  );
}

function epochMsToSaoPauloParts(epochMs: number): SaoPauloParts | null {
  if (!Number.isFinite(epochMs)) return null;
  const shifted = new Date(epochMs + SAO_PAULO_OFFSET_MS);
  if (Number.isNaN(shifted.getTime())) return null;
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth() + 1,
    day: shifted.getUTCDate(),
    hour: shifted.getUTCHours(),
    minute: shifted.getUTCMinutes(),
    second: shifted.getUTCSeconds()
  };
}

function formatPartsAsSaoPauloIso(p: SaoPauloParts): string {
  return `${pad4(p.year)}-${pad2(p.month)}-${pad2(p.day)}T${pad2(p.hour)}:${pad2(p.minute)}:${pad2(p.second)}${SAO_PAULO_OFFSET_SUFFIX}`;
}

function parseToSaoPauloParts(
  input: unknown,
  options: { isEndOfDayIfDateOnly?: boolean } = {}
): SaoPauloParts | null {
  const raw = safeTrim(input);
  if (!raw) return null;

  const dateOnlyMatch = DATE_ONLY_RE.exec(raw);
  if (dateOnlyMatch) {
    const parts: SaoPauloParts = {
      year: Number(dateOnlyMatch[1]),
      month: Number(dateOnlyMatch[2]),
      day: Number(dateOnlyMatch[3]),
      hour: options.isEndOfDayIfDateOnly ? 23 : 0,
      minute: options.isEndOfDayIfDateOnly ? 59 : 0,
      second: options.isEndOfDayIfDateOnly ? 59 : 0
    };
    return isValidCalendarParts(parts) ? parts : null;
  }

  const bareMatch = BARE_LOCAL_DATETIME_RE.exec(raw);
  if (bareMatch) {
    const parts: SaoPauloParts = {
      year: Number(bareMatch[1]),
      month: Number(bareMatch[2]),
      day: Number(bareMatch[3]),
      hour: Number(bareMatch[4]),
      minute: Number(bareMatch[5]),
      second: bareMatch[6] ? Number(bareMatch[6]) : 0
    };
    return isValidCalendarParts(parts) ? parts : null;
  }

  const offsetMatch = OFFSET_DATETIME_RE.exec(raw);
  if (offsetMatch) {
    const rawParts: SaoPauloParts = {
      year: Number(offsetMatch[1]),
      month: Number(offsetMatch[2]),
      day: Number(offsetMatch[3]),
      hour: Number(offsetMatch[4]),
      minute: Number(offsetMatch[5]),
      second: offsetMatch[6] ? Number(offsetMatch[6]) : 0
    };
    if (!isValidCalendarParts(rawParts)) return null;

    const tzSuffix = offsetMatch[7].toUpperCase();
    if (tzSuffix === '-03:00') {
      return rawParts;
    }

    const normalizedForParse = `${pad4(rawParts.year)}-${pad2(rawParts.month)}-${pad2(rawParts.day)}T${pad2(rawParts.hour)}:${pad2(rawParts.minute)}:${pad2(rawParts.second)}${tzSuffix}`;
    const parsedMs = Date.parse(normalizedForParse);
    return epochMsToSaoPauloParts(parsedMs);
  }

  const fallbackMs = Date.parse(raw);
  if (!Number.isFinite(fallbackMs)) return null;
  return epochMsToSaoPauloParts(fallbackMs);
}

/**
 * Converts a `datetime-local` value (`YYYY-MM-DDTHH:mm`) or ISO string into a canonical
 * `-03:00` (`America/Sao_Paulo`) ISO 8601 string, strictly independent of browser timezone.
 */
export function saoPauloDatetimeLocalInputToIso(
  localVal: unknown,
  options: { isEndOfDayIfDateOnly?: boolean } = {}
): string {
  const parts = parseToSaoPauloParts(localVal, options);
  if (!parts) return '';
  return formatPartsAsSaoPauloIso(parts);
}

/**
 * Converts an ISO 8601 timestamp into `YYYY-MM-DDTHH:mm` in `America/Sao_Paulo` (`-03:00`)
 * wall-clock time for `<input type="datetime-local" />`, independent of browser timezone.
 */
export function isoToSaoPauloDatetimeLocalInput(iso: unknown): string {
  const parts = parseToSaoPauloParts(iso);
  if (!parts) return '';
  return `${pad4(parts.year)}-${pad2(parts.month)}-${pad2(parts.day)}T${pad2(parts.hour)}:${pad2(parts.minute)}`;
}

/**
 * Parses an ISO or `datetime-local` string (treating bare local strings as `-03:00`) into epoch ms.
 */
export function parsePeriodNoticeEpochMs(isoOrLocal: unknown): number {
  const normalizedIso = saoPauloDatetimeLocalInputToIso(isoOrLocal);
  if (!normalizedIso) return NaN;
  return Date.parse(normalizedIso);
}

/**
 * Returns the current wall-clock timestamp rounded down to the minute in `-03:00` ISO format.
 */
export function nowAsSaoPauloIso(nowMs: number = Date.now()): string {
  const sp = epochMsToSaoPauloParts(nowMs);
  if (!sp) return '';
  return formatPartsAsSaoPauloIso({ ...sp, second: 0 });
}

/**
 * Resolves the upcoming `04/01` at `hour:minute` in `America/Sao_Paulo` (`-03:00`).
 */
export function resolveNextJanuaryFourthIso(
  hour: number = 11,
  minute: number = 0,
  nowMs: number = Date.now()
): string {
  const sp = epochMsToSaoPauloParts(nowMs) || {
    year: new Date().getUTCFullYear(),
    month: 12,
    day: 28,
    hour: 12,
    minute: 0,
    second: 0
  };
  const h = Math.max(0, Math.min(23, Math.floor(hour)));
  const m = Math.max(0, Math.min(59, Math.floor(minute)));

  const sameYearCandidate = formatPartsAsSaoPauloIso({
    year: sp.year,
    month: 1,
    day: 4,
    hour: h,
    minute: m,
    second: 0
  });
  if (Date.parse(sameYearCandidate) > nowMs) {
    return sameYearCandidate;
  }
  return formatPartsAsSaoPauloIso({
    year: sp.year + 1,
    month: 1,
    day: 4,
    hour: h,
    minute: m,
    second: 0
  });
}

/**
 * Adds `days` calendar days to a São Paulo ISO timestamp (falling back to `nowMs` if empty),
 * preserving the exact wall-clock hour/minute in `-03:00`.
 */
export function addDaysToSaoPauloIso(
  baseIso: unknown,
  days: number = 1,
  fallbackNowMs: number = Date.now()
): string {
  const baseParts =
    parseToSaoPauloParts(baseIso) ||
    epochMsToSaoPauloParts(fallbackNowMs);
  if (!baseParts) return '';
  const utcProbe = new Date(
    Date.UTC(
      baseParts.year,
      baseParts.month - 1,
      baseParts.day + Math.trunc(days),
      baseParts.hour,
      baseParts.minute,
      0
    )
  );
  return formatPartsAsSaoPauloIso({
    year: utcProbe.getUTCFullYear(),
    month: utcProbe.getUTCMonth() + 1,
    day: utcProbe.getUTCDate(),
    hour: utcProbe.getUTCHours(),
    minute: utcProbe.getUTCMinutes(),
    second: 0
  });
}

function addDaysAtFixedHourSaoPauloIso(
  nowMs: number,
  daysToAdd: number,
  targetHour: number,
  targetMinute: number = 0
): string {
  const sp = epochMsToSaoPauloParts(nowMs);
  if (!sp) return '';
  const utcProbe = new Date(
    Date.UTC(sp.year, sp.month - 1, sp.day + Math.trunc(daysToAdd), targetHour, targetMinute, 0)
  );
  return formatPartsAsSaoPauloIso({
    year: utcProbe.getUTCFullYear(),
    month: utcProbe.getUTCMonth() + 1,
    day: utcProbe.getUTCDate(),
    hour: utcProbe.getUTCHours(),
    minute: utcProbe.getUTCMinutes(),
    second: 0
  });
}

/**
 * Formats an ISO string into a human-friendly Brazilian Portuguese return date/time
 * strictly in `America/Sao_Paulo` (`-03:00`).
 */
export function formatPeriodNoticeReturnLabel(
  iso: unknown,
  options: FormatPeriodNoticeLabelOptions = {}
): string {
  const parts = parseToSaoPauloParts(iso);
  if (!parts) return '';

  const dd = pad2(parts.day);
  const mm = pad2(parts.month);
  const yyyy = pad4(parts.year);
  const hh = pad2(parts.hour);
  const mi = pad2(parts.minute);

  if (options.dateOnly) {
    return options.includeYear ? `${dd}/${mm}/${yyyy}` : `${dd}/${mm}`;
  }
  if (options.compact) {
    return options.includeYear
      ? `${dd}/${mm}/${yyyy} ${hh}:${mi}`
      : `${dd}/${mm} ${hh}:${mi}`;
  }
  const includeYear = options.includeYear !== undefined ? options.includeYear : true;
  return includeYear
    ? `${dd}/${mm}/${yyyy} às ${hh}:${mi}`
    : `${dd}/${mm} às ${hh}:${mi}`;
}

export const AI_PERIOD_NOTICE_PRESETS: Record<AiPeriodNoticePreset, AiPeriodNoticePresetMeta> = {
  recesso: {
    id: 'recesso',
    emoji: '🎆',
    chipLabel: 'Recesso (Retorno 04/01)',
    label: '🎆 Recesso / Fim de Ano',
    defaultTitle: 'Recesso de Fim de Ano',
    defaultMessage:
      'Olá! Estamos em recesso e retornaremos nossas atividades normais no dia 04/01. Agradecemos muito o carinho e desejamos boas festas! ✨ Se tiver qualquer dúvida, posso conversar com você por aqui!',
    suggestEndAt: (nowMs: number = Date.now()) => {
      const sp = epochMsToSaoPauloParts(nowMs);
      if (sp && (sp.month === 12 || sp.month === 1)) {
        const jan4Candidate = resolveNextJanuaryFourthIso(11, 0, nowMs);
        // If we are in Dec or early Jan (before Jan 4 11:00), return upcoming 04/01 at 11:00
        if (sp.month === 12 || Date.parse(jan4Candidate) - nowMs <= 10 * 24 * 3600_000) {
          return jan4Candidate;
        }
      }
      return resolveNextJanuaryFourthIso(11, 0, nowMs);
    }
  },
  ferias: {
    id: 'ferias',
    emoji: '🏖️',
    chipLabel: 'Férias',
    label: '🏖️ Férias Coletivas',
    defaultTitle: 'Férias Coletivas',
    defaultMessage:
      'Olá! Nossa equipe está em período de férias coletivas e os novos pedidos estão temporariamente pausados. 🏖️ Agradecemos a compreensão! Se tiver qualquer dúvida sobre nosso cardápio ou funcionamento, posso conversar com você por aqui!',
    suggestEndAt: (nowMs: number = Date.now()) => addDaysAtFixedHourSaoPauloIso(nowMs, 15, 11, 0)
  },
  feriado: {
    id: 'feriado',
    emoji: '🎉',
    chipLabel: 'Feriado',
    label: '🎉 Feriado',
    defaultTitle: 'Pausa de Feriado',
    defaultMessage:
      'Olá! Hoje estamos em pausa devido ao feriado e não estamos lançando novos pedidos no momento. 🎉 Retornaremos em nosso próximo horário normal! Se precisar tirar alguma dúvida, estou à disposição por aqui.',
    suggestEndAt: (nowMs: number = Date.now()) => addDaysAtFixedHourSaoPauloIso(nowMs, 1, 11, 0)
  },
  manutencao: {
    id: 'manutencao',
    emoji: '🔧',
    chipLabel: 'Manutenção',
    label: '🔧 Pausa / Manutenção',
    defaultTitle: 'Pausa Operacional / Manutenção',
    defaultMessage:
      'Olá! Estamos realizando uma breve pausa operacional / manutenção neste momento e o lançamento de pedidos está temporariamente suspenso. 🔧 Logo estaremos de volta! Posso ajudar com alguma informação enquanto isso?',
    suggestEndAt: (nowMs: number = Date.now()) => {
      const plusFourHours = epochMsToSaoPauloParts(nowMs + 4 * 3600_000);
      return plusFourHours
        ? formatPartsAsSaoPauloIso({ ...plusFourHours, second: 0 })
        : addDaysAtFixedHourSaoPauloIso(nowMs, 1, 11, 0);
    }
  },
  personalizado: {
    id: 'personalizado',
    emoji: '✏️',
    chipLabel: 'Personalizado',
    label: '✏️ Recado Personalizado',
    defaultTitle: 'Aviso por Período',
    defaultMessage:
      'Olá! Neste período estamos com o lançamento de pedidos temporariamente pausado, retornando automaticamente ao final do período programado. Se tiver qualquer dúvida, pode conversar comigo por aqui!',
    suggestEndAt: (nowMs: number = Date.now()) => addDaysAtFixedHourSaoPauloIso(nowMs, 1, 11, 0)
  }
};

export const AI_PERIOD_NOTICE_PRESET_LIST: AiPeriodNoticePresetMeta[] = [
  AI_PERIOD_NOTICE_PRESETS.recesso,
  AI_PERIOD_NOTICE_PRESETS.ferias,
  AI_PERIOD_NOTICE_PRESETS.feriado,
  AI_PERIOD_NOTICE_PRESETS.manutencao,
  AI_PERIOD_NOTICE_PRESETS.personalizado
];

export function isPresetStarterMessage(msg: unknown): boolean {
  const clean = safeTrim(msg);
  if (!clean) return true;
  return AI_PERIOD_NOTICE_PRESET_LIST.some((p) => p.defaultMessage.trim() === clean);
}

export function isPresetStarterTitle(title: unknown): boolean {
  const clean = safeTrim(title);
  if (!clean) return true;
  return AI_PERIOD_NOTICE_PRESET_LIST.some((p) => p.defaultTitle.trim() === clean);
}

/**
 * Builds a complete, editable `AiPeriodNoticeConfig` draft from a preset.
 */
export function buildPresetPeriodNoticeDraft(
  preset: AiPeriodNoticePreset,
  currentConfig?: Partial<AiPeriodNoticeConfig> | null,
  nowMs: number = Date.now()
): AiPeriodNoticeConfig {
  const safePreset: AiPeriodNoticePreset = VALID_PRESETS.has(preset) ? preset : 'recesso';
  const meta = AI_PERIOD_NOTICE_PRESETS[safePreset];
  const current = currentConfig ? normalizeAiPeriodNoticeConfig(currentConfig) : null;

  const existingStartMs = current?.start_at ? parsePeriodNoticeEpochMs(current.start_at) : NaN;
  const startAt =
    Number.isFinite(existingStartMs) && current!.start_at
      ? current!.start_at
      : nowAsSaoPauloIso(nowMs);

  const endAt = meta.suggestEndAt(nowMs);

  return {
    enabled: current ? current.enabled : true,
    preset: safePreset,
    title: meta.defaultTitle,
    start_at: startAt,
    end_at: endAt,
    message:
      current && current.message && !isPresetStarterMessage(current.message) && safePreset === 'personalizado'
        ? current.message
        : meta.defaultMessage,
    block_orders: current ? current.block_orders : true,
    keep_contextual_ai: current ? current.keep_contextual_ai : true,
    updated_by: current?.updated_by ?? null,
    updated_at: current?.updated_at ?? null,
    auto_unpaused_at: current?.auto_unpaused_at ?? null
  };
}

/**
 * Defensively normalizes any raw `companies.settings.ai_period_notice` payload.
 * Never throws even on corrupt or non-string fields.
 */
export function normalizeAiPeriodNoticeConfig(rawConfig: unknown): AiPeriodNoticeConfig {
  const obj =
    rawConfig && typeof rawConfig === 'object' && !Array.isArray(rawConfig)
      ? (rawConfig as Record<string, unknown>)
      : {};

  const rawPreset = safeTrim(obj.preset).toLowerCase() as AiPeriodNoticePreset;
  const preset: AiPeriodNoticePreset = VALID_PRESETS.has(rawPreset) ? rawPreset : 'recesso';

  const title = safeTrim(obj.title);
  const start_at = saoPauloDatetimeLocalInputToIso(obj.start_at, { isEndOfDayIfDateOnly: false });
  const end_at = saoPauloDatetimeLocalInputToIso(obj.end_at, { isEndOfDayIfDateOnly: true });
  const message = safeTrim(obj.message);

  const updated_by = safeTrim(obj.updated_by) || null;
  const updated_at = safeTrim(obj.updated_at) || null;
  const auto_unpaused_at = safeTrim(obj.auto_unpaused_at) || null;

  return {
    enabled: obj.enabled === true,
    preset,
    title,
    start_at,
    end_at,
    message,
    block_orders: typeof obj.block_orders === 'boolean' ? obj.block_orders : true,
    keep_contextual_ai: typeof obj.keep_contextual_ai === 'boolean' ? obj.keep_contextual_ai : true,
    updated_by,
    updated_at,
    auto_unpaused_at
  };
}

/**
 * Deterministically evaluates the current status of `ai_period_notice` at `nowMs`:
 * - `'disabled'` when `!enabled` or dates are missing/invalid (`endMs <= startMs`)
 * - `'scheduled'` when `enabled && nowMs < startMs`
 * - `'active'` when `enabled && nowMs >= startMs && nowMs < endMs`
 * - `'expired'` when `enabled && nowMs >= endMs` (`isActive = false` immediately at `end_at`)
 */
export function evaluateAiPeriodNotice(
  rawConfig: unknown,
  nowMs: number = Date.now()
): AiPeriodNoticeEvaluation {
  const config = normalizeAiPeriodNoticeConfig(rawConfig);
  const rawObj =
    rawConfig && typeof rawConfig === 'object' && !Array.isArray(rawConfig)
      ? (rawConfig as Record<string, unknown>)
      : null;
  const rawEndStr = rawObj ? safeTrim(rawObj.end_at) : '';
  const isDateOnlyEnd = Boolean(rawEndStr && DATE_ONLY_RE.test(rawEndStr));

  const startMs = config.start_at ? Date.parse(config.start_at) : NaN;
  const parsedEndMs = config.end_at ? Date.parse(config.end_at) : NaN;
  const endMs =
    Number.isFinite(parsedEndMs) && isDateOnlyEnd ? parsedEndMs + 999 : parsedEndMs;
  const hasValidRange =
    Number.isFinite(startMs) && Number.isFinite(endMs) && endMs > startMs;

  const returnLabel = config.end_at ? formatPeriodNoticeReturnLabel(config.end_at) : '';
  const shortReturnLabel = config.end_at
    ? formatPeriodNoticeReturnLabel(config.end_at, { compact: true })
    : '';
  const shortDateLabel = config.end_at
    ? formatPeriodNoticeReturnLabel(config.end_at, { dateOnly: true })
    : '';
  const startShortLabel = config.start_at
    ? formatPeriodNoticeReturnLabel(config.start_at, { includeYear: false })
    : '';
  const endShortLabel = config.end_at
    ? formatPeriodNoticeReturnLabel(config.end_at, { includeYear: false })
    : '';

  if (!config.enabled || !config.message || !hasValidRange) {
    return {
      status: 'disabled',
      isActive: false,
      isScheduled: false,
      isExpired: false,
      config,
      startMs: Number.isFinite(startMs) ? startMs : null,
      endMs: Number.isFinite(endMs) ? endMs : null,
      remainingMs: null,
      startsInMs: null,
      returnLabel,
      shortReturnLabel,
      shortDateLabel,
      startShortLabel,
      endShortLabel
    };
  }

  if (nowMs >= endMs) {
    return {
      status: 'expired',
      isActive: false,
      isScheduled: false,
      isExpired: true,
      config,
      startMs,
      endMs,
      remainingMs: 0,
      startsInMs: 0,
      returnLabel,
      shortReturnLabel,
      shortDateLabel,
      startShortLabel,
      endShortLabel
    };
  }

  if (nowMs < startMs) {
    return {
      status: 'scheduled',
      isActive: false,
      isScheduled: true,
      isExpired: false,
      config,
      startMs,
      endMs,
      remainingMs: endMs - nowMs,
      startsInMs: startMs - nowMs,
      returnLabel,
      shortReturnLabel,
      shortDateLabel,
      startShortLabel,
      endShortLabel
    };
  }

  return {
    status: 'active',
    isActive: true,
    isScheduled: false,
    isExpired: false,
    config,
    startMs,
    endMs,
    remainingMs: endMs - nowMs,
    startsInMs: 0,
    returnLabel,
    shortReturnLabel,
    shortDateLabel,
    startShortLabel,
    endShortLabel
  };
}

/**
 * Validates a configuration draft before persisting.
 * Enforces date range and message completeness whenever `enabled === true`,
 * while always permitting `enabled === false` (instant manual turn-off).
 */
export function validateAiPeriodNoticeConfig(
  rawDraft: unknown,
  nowMs: number = Date.now()
): AiPeriodNoticeValidationResult {
  const cfg = normalizeAiPeriodNoticeConfig(rawDraft);
  if (!cfg.enabled) {
    return { valid: true };
  }

  if (!cfg.start_at) {
    return { valid: false, error: 'Informe a data e horário de início do período.' };
  }
  if (!cfg.end_at) {
    return { valid: false, error: 'Informe a data e horário de fim (despausa automática).' };
  }

  const startMs = Date.parse(cfg.start_at);
  const endMs = Date.parse(cfg.end_at);

  if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) {
    return { valid: false, error: 'Datas do período inválidas. Verifique o início e o fim.' };
  }
  if (endMs <= startMs) {
    return {
      valid: false,
      error: 'O horário de encerramento (despausa automática) deve ser posterior ao horário de início.'
    };
  }
  if (endMs <= nowMs) {
    return {
      valid: false,
      error: 'O horário de encerramento (despausa automática) precisa estar no futuro para ativar o recado.'
    };
  }
  if (!cfg.message || cfg.message.length < 3) {
    return {
      valid: false,
      error: 'Digite a mensagem/recado que a IA usará para informar os clientes durante o período.'
    };
  }

  return { valid: true };
}
